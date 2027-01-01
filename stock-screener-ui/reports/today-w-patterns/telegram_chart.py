"""Causal W/M chart PNGs and Telegram photo delivery.

Shared helper for the quick-check alert lane: draws the W/M polyline over causal
candles in a dark Dhan-like theme, saves a PNG, and dispatches it with the
canonical v3 caption via ``trading.telegram_notifier.send_chart_photo``.
"""
from __future__ import annotations

import logging
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

logger = logging.getLogger(__name__)

import sys as _sys
_HERE = str(Path(__file__).resolve().parent)
if _HERE not in _sys.path:
    _sys.path.insert(0, _HERE)
from _artifact_paths import wm_artifact_root  # noqa: E402

DEFAULT_OUT_DIR = wm_artifact_root() / 'telegram_charts'
BG = '#0b0e14'
PANEL = '#13161c'
GRID = '#2c313b'
UP = '#22c55e'
DOWN = '#ef4444'
LINE = '#facc15'
TEXT = '#e8e8e8'
MUTED = '#9ba3af'
FORWARD_CONTEXT = 6
COMPACT_LOOKBACK = 100
COMPACT_MAX_SPAN = 24
COMPACT_SIM_TOL = 0.30
SWING_RADIUS = 2
MIN_PIVOT_GAP = 3
IST = ZoneInfo('Asia/Kolkata')
ET = ZoneInfo('America/New_York')
OUTCOME_ORDER = ('100%@1.0R (1:2)',)


def _num(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if np.isfinite(out) else None


def _to_zone(ts: pd.Timestamp, zone: ZoneInfo) -> pd.Timestamp:
    t = pd.Timestamp(ts)
    if t.tz is None:
        t = t.tz_localize('UTC')
    return t.tz_convert(zone)


def _clock(t: pd.Timestamp) -> str:
    hour = t.strftime('%I').lstrip('0') or '12'
    return f"{hour}:{t.strftime('%M %p')}"


def _human_dt(ts: pd.Timestamp, zone: ZoneInfo = IST) -> str:
    t = _to_zone(ts, zone)
    tag = 'IST' if zone is IST else 'ET'
    return f"{t.strftime('%d %b %Y')}, {_clock(t)} {tag}"


def _tick_label(ts: pd.Timestamp, zone: ZoneInfo | None = None) -> str:
    """Short x-axis label; always IST with an explicit zone tag."""
    t = _to_zone(ts, IST)
    return f"{t.strftime('%d %b')}, {_clock(t)} IST"


def _title_time(row: dict, frame: pd.DataFrame, dec_idx: int,
                zone: ZoneInfo | None = None) -> str:
    ts = frame.index[dec_idx]
    return f"{_human_dt(ts, IST)}  ·  ET: {_clock(_to_zone(ts, ET))} ET"


def _safe_name(value: Any) -> str:
    name = re.sub(r'[^A-Za-z0-9_-]+', '_', str(value or '')).strip('_')
    return name[:60] or 'x'


def _neck_level(row: dict) -> float | None:
    q = row.get('quality') if isinstance(row.get('quality'), dict) else {}
    st = row.get('structural') if isinstance(row.get('structural'), dict) else {}
    return _num(q.get('neck')) if _num(q.get('neck')) is not None else _num(st.get('neckline'))


def _is_confirmed(row: dict, close_dec: float | None, kind: str, neck: float | None) -> bool:
    q = row.get('quality') if isinstance(row.get('quality'), dict) else {}
    st = row.get('structural') if isinstance(row.get('structural'), dict) else {}
    conf_close = _num(q.get('conf_close'))
    if conf_close is not None and neck is not None:
        return conf_close > neck if kind == 'W' else conf_close < neck
    if conf_close is not None:
        return True
    if neck is not None and close_dec is not None and not row.get('rejection'):
        return close_dec > neck if kind == 'W' else close_dec < neck
    return bool(st.get('t_breakout')) and not row.get('rejection')


def _outcome_levels(row: dict) -> list[tuple[str, float, str, str]]:
    outcomes = row.get('outcomes') if isinstance(row.get('outcomes'), dict) else {}
    selected = outcomes.get(OUTCOME_ORDER[0])
    if not isinstance(selected, dict) or _num(selected.get('entry')) is None:
        return []
    specs = (
        ('ENTRY', 'entry', '#ffffff', '--'),
        ('STOP', 'stop', DOWN, '--'),
        ('TGT', 'target', UP, '-.'),
    )
    return [(label, val, col, ls)
            for label, key, col, ls in specs
            if (val := _num(selected.get(key))) is not None]


def _local_extrema(vals: np.ndarray, *, maxima: bool,
                   radius: int = SWING_RADIUS) -> list[int]:
    """Causal local swing indices with a minimum separation."""
    out: list[int] = []
    for i in range(radius, len(vals) - radius):
        seg = vals[i - radius:i + radius + 1]
        hit = vals[i] >= seg.max() if maxima else vals[i] <= seg.min()
        if hit and (not out or i - out[-1] >= MIN_PIVOT_GAP):
            out.append(i)
    return out


def _compact_shape(
    row: dict, frame: pd.DataFrame, dec_idx: int, kind: str, neck: float | None
) -> dict | None:
    """Most recent compact double-top (M) / double-bottom (W) within 100 causal bars.

    Returns None when no two similar outer pivots exist; callers must then avoid
    drawing a W/M polyline rather than stretching a multi-day sloping line.
    """
    start = max(0, dec_idx - COMPACT_LOOKBACK + 1)
    f = frame.iloc[start:dec_idx + 1]
    n = len(f)
    if n < 10:
        return None
    highs = f['high'].to_numpy(float)
    lows = f['low'].to_numpy(float)
    closes = f['close'].to_numpy(float)
    max_span = min(COMPACT_MAX_SPAN, n - 4)
    outer = _local_extrema(highs, maxima=True) if kind == 'M' else _local_extrema(lows, maxima=False)
    middle = _local_extrema(lows, maxima=False) if kind == 'M' else _local_extrema(highs, maxima=True)
    best = None
    for j, b2 in enumerate(outer):
        if b2 > n - 2:
            continue
        for b1 in outer[:j]:
            span = b2 - b1
            if span < MIN_PIVOT_GAP or span > max_span:
                continue
            between = [p for p in middle if b1 < p < b2]
            if not between:
                continue
            p = min(between, key=lambda i: lows[i]) if kind == 'M' else max(between, key=lambda i: highs[i])
            b1_v = float(highs[b1] if kind == 'M' else lows[b1])
            b2_v = float(highs[b2] if kind == 'M' else lows[b2])
            p_v = float(lows[p] if kind == 'M' else highs[p])
            depth = (max(b1_v, b2_v) - p_v) if kind == 'M' else (p_v - min(b1_v, b2_v))
            if depth <= 0 or abs(b1_v - b2_v) > COMPACT_SIM_TOL * depth:
                continue
            mid_ok = (min(b1_v, b2_v) - p_v >= 0.45 * depth if kind == 'M'
                      else p_v - max(b1_v, b2_v) >= 0.45 * depth)
            if not mid_ok:
                continue
            score = (b2, -abs(b1_v - b2_v) / depth, -span)
            if best is None or score > best[0]:
                best = (score, b1, p, b2, b1_v, p_v, b2_v, depth)
    if best is None:
        return None

    _, b1, p, b2, b1_v, p_v, b2_v, depth = best
    # Prior trend extreme L must be beyond the neckline P for a simple W/M
    # reversal; otherwise omit the L leg rather than drawing a misleading
    # rising-base / falling-top zigzag (display-only, detector unchanged).
    lead_tol = 0.3 * depth
    lead = [i for i in range(b1 - 1, max(-1, b1 - 7), -1)
            if (f.index[b1] - f.index[i]).total_seconds() <= 360
            and ((highs[i] >= p_v - lead_tol) if kind == 'W'
                 else (lows[i] <= p_v + lead_tol))
            and abs((highs[i] if kind == 'W' else lows[i]) - b1_v) <= 2.0 * depth]
    if lead:
        l = lead[0]
        l_v = float(highs[l] if kind == 'W' else lows[l])
    else:
        l, l_v = b1, b1_v
    q = row.get('quality') if isinstance(row.get('quality'), dict) else {}
    r_v = _num(q.get('conf_close'))
    if r_v is None:
        r_v = float(closes[-1])
    return {
        'l': start + l, 'b1': start + b1, 'p': start + p,
        'b2': start + b2, 'r': dec_idx,
        'l_y': l_v, 'b1_y': b1_v, 'p_y': p_v, 'b2_y': b2_v, 'r_y': r_v,
        'depth': depth, 'sim_pct': abs(b1_v - b2_v) / depth,
        'span_bars': b2 - b1,
    }


def _swing_reference_levels(frame: pd.DataFrame, dec_idx: int) -> list[tuple[str, float, str, str]]:
    """Subtle recent swing high/low levels used when no compact W/M exists."""
    start = max(0, dec_idx - COMPACT_LOOKBACK + 1)
    f = frame.iloc[start:dec_idx + 1]
    highs = f['high'].to_numpy(float)
    lows = f['low'].to_numpy(float)
    tops = sorted(_local_extrema(highs, maxima=True), key=lambda i: highs[i], reverse=True)[:2]
    bottoms = sorted(_local_extrema(lows, maxima=False), key=lambda i: lows[i])[:2]
    return ([('SH', float(highs[i]), MUTED, ':') for i in tops]
            + [('SL', float(lows[i]), MUTED, ':') for i in bottoms])


def render_chart(row: dict, frame: pd.DataFrame, out_path: Path) -> Path:
    """Render the causal W/M chart PNG and return its path."""
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle

    if frame.empty:
        raise ValueError('cannot render a chart from an empty frame')
    try:
        dec_idx = int(row['decision_idx'])
    except (KeyError, TypeError, ValueError, OverflowError):
        raise ValueError('invalid decision_idx') from None
    if not 0 <= dec_idx < len(frame):
        raise ValueError(f'decision_idx {dec_idx} outside {len(frame)}-bar frame')
    decision_raw = row.get('decision_ts')
    if decision_raw is not None and str(decision_raw).strip():
        try:
            expected = pd.Timestamp(decision_raw)
            actual = pd.Timestamp(frame.index[dec_idx])
            expected = (expected.tz_localize('UTC') if expected.tz is None
                        else expected.tz_convert('UTC'))
            actual = (actual.tz_localize('UTC') if actual.tz is None
                      else actual.tz_convert('UTC'))
        except (TypeError, ValueError, OverflowError):
            raise ValueError('invalid decision_ts') from None
        if pd.isna(expected) or pd.isna(actual) or expected != actual:
            raise ValueError('decision_ts does not match frame decision_idx')
    kind = 'M' if str(row.get('kind', 'W')).upper() == 'M' else 'W'
    q = row.get('quality') if isinstance(row.get('quality'), dict) else {}
    st = row.get('structural') if isinstance(row.get('structural'), dict) else {}
    neck = _neck_level(row)
    close_dec = _num(frame['close'].iloc[dec_idx])
    shape = _compact_shape(row, frame, dec_idx, kind, neck)
    override_shape = row.get('shape_override')
    if isinstance(override_shape, dict) and {'l', 'b1', 'p', 'b2', 'r',
                                             'l_y', 'b1_y', 'p_y', 'b2_y', 'r_y'} <= override_shape.keys():
        # Exact causal geometry chosen by the PRE/FORMING detector: caption and
        # drawn polyline must never disagree on B1/P/B2/neckline.
        shape = {k: override_shape[k] for k in ('l', 'b1', 'p', 'b2', 'r',
                                                'l_y', 'b1_y', 'p_y', 'b2_y', 'r_y',
                                                'depth', 'sim_pct', 'span_bars') if k in override_shape}
        neck = shape['p_y']
    confirmed = bool(shape) and _is_confirmed(row, close_dec, kind,
                                              shape['p_y'] if shape else neck)
    override = str(row.get('badge_override') or '').strip()
    badge = override or (('CONFIRMED' if confirmed else 'FORMING') if shape
                         else 'SWING STRUCTURE (non-compact)')
    badge_color = UP if (not override and shape and confirmed) else '#f59e0b'

    if shape is not None:
        # W/M formation plus 40 extra bars of context on both sides.
        vis_lo = max(0, min(shape['l'], shape['b1']) - 43)
        vis_hi = min(len(frame) - 1, max(dec_idx, shape['r']) + FORWARD_CONTEXT + 40)
    else:
        vis_lo = max(0, dec_idx - COMPACT_LOOKBACK - 40)
        vis_hi = min(len(frame) - 1, dec_idx + FORWARD_CONTEXT + 40)
    vis = frame.iloc[vis_lo:vis_hi + 1]
    xs = np.arange(len(vis))
    o, h, l, c = (vis[k].to_numpy(float) for k in ('open', 'high', 'low', 'close'))

    fig, ax = plt.subplots(figsize=(12.4, 5.4), dpi=125, facecolor=BG)
    ax.set_facecolor(PANEL)
    step = max(float(np.nanmax(h) - np.nanmin(l)) * 0.004, 1e-6)
    for i, x in enumerate(xs):
        col = UP if c[i] >= o[i] else DOWN
        ax.plot([x, x], [l[i], h[i]], color=col, lw=0.9, zorder=2)
        ax.add_patch(Rectangle((x - 0.34, min(o[i], c[i])), 0.68,
                               max(abs(c[i] - o[i]), step),
                               facecolor=col, edgecolor=col, lw=0.5, zorder=3))

    dec_x = dec_idx - vis_lo
    if vis_hi > dec_idx:
        ax.axvspan(dec_x + 0.5, len(vis) - 0.5, color='#ffffff', alpha=0.045, zorder=1)
    ax.axvline(dec_x, color=MUTED, ls=':', lw=1.0, alpha=0.8, zorder=4)
    ax.text(dec_x / max(len(vis) - 1, 1) - 0.01, 0.98, 'DECISION ',
            transform=ax.transAxes, color=MUTED, fontsize=7,
            va='top', ha='right', zorder=9)

    label_box = dict(fc=PANEL, ec='none', alpha=0.92, pad=1.0)
    py: list[float] = []
    if shape is not None:
        has_l = shape['l'] != shape['b1']
        px = ([shape['l'] - vis_lo] if has_l else []) + [
            shape['b1'] - vis_lo, shape['p'] - vis_lo,
            shape['b2'] - vis_lo, shape['r'] - vis_lo]
        py = ([shape['l_y']] if has_l else []) + [
            shape['b1_y'], shape['p_y'], shape['b2_y'], shape['r_y']]
        off = 1 if has_l else 0
        ax.plot(px, py, color=LINE, lw=2.3, zorder=7)
        # P dot on the polyline is the neckline marker; no full-width line.
        ax.scatter(px[off:off + 3], py[off:off + 3], s=60,
                   color=['#38bdf8', '#c084fc', '#fb923c'],
                   edgecolors=BG, linewidths=0.7, zorder=8)
        ax.scatter([px[off + 3]], [py[off + 3]], s=95, marker='*', color=badge_color,
                   edgecolors=BG, linewidths=0.7, zorder=8)
        up = kind == 'W'
        # Offsets keep B1/P/B2/L/R apart and entirely left of the right-hand level column.
        l_offset = (6, -14 if (up and abs(px[0] - px[2 + off]) < 8) else (10 if up else -14))
        near_dec = abs(px[off + 2] - dec_x) <= 2
        b2_xy = (-8, -14 if up else 10) if near_dec else (6, -14 if up else 10)
        b2_ha = 'right' if near_dec else 'left'
        labels = ([('L', px[0], py[0], l_offset, 'left', MUTED)] if has_l else [])
        labels += [
            ('B1', px[off], py[off], (-6, -14 if up else 10), 'right', '#38bdf8'),
            (f'P · NECK {shape["p_y"]:.2f}', px[off + 1], py[off + 1],
             (0, 12 if up else -14), 'center', '#c084fc'),
            ('B2', px[off + 2], py[off + 2], b2_xy, b2_ha, '#fb923c'),
            ('R', min(px[off + 3], dec_x), py[off + 3], (-6, 10 if up else -14), 'right', badge_color),
        ]
        for text, x, y, xytext, ha, col in labels:
            ax.annotate(text, (x, y), xytext=xytext, textcoords='offset points',
                        ha=ha, va='bottom' if xytext[1] > 0 else 'top', color=col,
                        fontsize=8.8, weight='bold', bbox=label_box, zorder=9)

    levels = _outcome_levels(row)
    if shape is None:
        levels = levels + _swing_reference_levels(frame, dec_idx)
        if neck is not None:
            levels = [('NECKLINE', neck, '#c084fc', '--')] + levels
    elif neck is not None and abs(neck - shape['p_y']) > 0.1 * max(shape['depth'], 1e-9):
        levels = [('NECKLINE', neck, '#c084fc', '--')] + levels
    # Discrete right-edge markers instead of full-width horizontal lines.
    for label, val, col, ls in levels:
        ax.scatter([len(vis) - 1], [val], s=22, marker='o', color=col,
                   edgecolors=BG, linewidths=0.5, zorder=6, clip_on=False)

    # Y-limits follow the candles + W/M polyline only: outcome markers in the
    # right margin must not squash candle height. Tight 2% vertical padding.
    y_vals = list(h) + list(l) + py
    price_span = max(max(y_vals) - min(y_vals), step * 10)
    pad = price_span * 0.02
    ylo, yhi = min(y_vals) - pad, max(y_vals) + pad
    ax.set_ylim(ylo, yhi)
    ax.set_xlim(-0.8, len(vis) - 0.2)

    # Stack right-margin level labels with a minimum gap so close levels stay legible.
    placed = sorted(
        [((val - ylo) / (yhi - ylo), label, val, col)
         for label, val, col, _ in levels],
        reverse=True,
    )
    min_gap = 0.052
    for i in range(len(placed) - 2, -1, -1):
        placed[i] = (max(placed[i][0], placed[i + 1][0] + min_gap),
                     placed[i][1], placed[i][2], placed[i][3])
    for i in range(1, len(placed)):
        placed[i] = (min(placed[i][0], placed[i - 1][0] - min_gap),
                     placed[i][1], placed[i][2], placed[i][3])
    for y_frac, label, val, col in placed:
        ax.text(1.012, max(0.02, min(0.98, y_frac)), f' {label} {val:.2f} ',
                transform=ax.transAxes, color=col, fontsize=8.0, ha='left', va='center',
                bbox=label_box, clip_on=False, zorder=9)

    ticks = np.linspace(0, len(vis) - 1, 5).round().astype(int)
    ax.set_xticks(ticks)
    ax.set_xticklabels([_tick_label(frame.index[vis_lo + int(t)]) for t in ticks],
                       rotation=12, ha='right', fontsize=7.8, color=MUTED)
    ax.tick_params(colors=MUTED, labelsize=8)
    ax.grid(color=GRID, lw=0.6, alpha=0.65)
    for spine in ax.spines.values():
        spine.set_color(GRID)

    symbol = row.get('symbol', '?')
    tf = row.get('tf', '1m')
    grade = (q.get('tier') if q.get('tier') else None) or (q.get('grade') if q.get('grade') else None)
    if grade is None:
        grade = st.get('grade') or 'n/a'
    score = q.get('score')
    _setup_display = {'PLATINUM': 'A+', 'GOLD': 'A', 'STANDARD': 'B',
                      'WEAK': 'C', 'FAILED': 'D', 'REJECT': 'D'}
    grade = _setup_display.get(str(grade), str(grade))
    qualifier = f"{grade} {score}" if score is not None else str(grade)
    title = f"{symbol} {tf} · {kind} · {qualifier} · {str(row.get('universe', '')).upper()} · IST"
    time_str = _title_time(row, frame, dec_idx)
    ax.text(0.0, 1.12, title, transform=ax.transAxes, color=TEXT,
            fontsize=11.0, weight='bold', ha='left', va='bottom')
    ax.text(0.0, 1.025, time_str, transform=ax.transAxes, color=MUTED,
            fontsize=8.5, ha='left', va='bottom')
    ax.text(1.0, 1.12, f' {badge} ', transform=ax.transAxes, color=badge_color,
            fontsize=9.5, weight='bold', ha='right', va='bottom',
            bbox=dict(fc=PANEL, ec=badge_color, lw=1.0, boxstyle='round,pad=0.3'))
    fig.subplots_adjust(left=0.08, right=0.78, top=0.80, bottom=0.15)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path, facecolor=BG, edgecolor=BG, bbox_inches='tight')
    plt.close(fig)
    return out_path


def send_for_row(
    row: dict,
    frame: pd.DataFrame,
    caption: str,
    out_dir: Path | None = None,
    *,
    wait: bool = False,
    reply_to_message_id: Any = None,
    on_message_id: Any = None,
) -> bool:
    """Render a causal W/M chart for ``row`` and send it as a Telegram photo."""
    from trading import telegram_notifier as notifier

    try:
        try:
            available = notifier._is_available()
        except TypeError:
            available = bool(notifier._BOT_TOKEN and notifier._CHAT_ID)
        if not available:
            return False

        symbol = str(row.get('symbol') or 'x')
        tf = str(row.get('tf') or '1m')
        kind = 'M' if str(row.get('kind', 'W')).upper() == 'M' else 'W'
        decision_ts = str(row.get('decision_ts') or '')
        try:
            stamp = pd.Timestamp(decision_ts).strftime('%Y%m%d_%H%M')
        except (ValueError, TypeError):
            stamp = datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')
        target_dir = Path(out_dir) if out_dir is not None else DEFAULT_OUT_DIR
        png_path = target_dir / f"{_safe_name(symbol)}_{_safe_name(tf)}_{kind}_{stamp}.png"
        render_chart(row, frame, png_path)
        return bool(notifier.send_chart_photo(
            png_path,
            caption,
            cooldown_key=f"wm_chart_{symbol}_{tf}_{kind}_{decision_ts}",
            wait=wait,
            reply_to_message_id=reply_to_message_id,
            on_message_id=on_message_id,
        ))
    except Exception as exc:
        logger.warning("telegram_chart: chart send failed (%s)", type(exc).__name__)
        return False
