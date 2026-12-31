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

DEFAULT_OUT_DIR = Path('/workspaces/test-rag/.agent-artifacts/w-m-research/telegram_charts')
BG = '#0b0e14'
PANEL = '#13161c'
GRID = '#2c313b'
UP = '#22c55e'
DOWN = '#ef4444'
LINE = '#facc15'
TEXT = '#e8e8e8'
MUTED = '#9ba3af'
FORWARD_CONTEXT = 6
LOOKBACK_BARS = 180
IST = ZoneInfo('Asia/Kolkata')
ET = ZoneInfo('America/New_York')
OUTCOME_ORDER = ('50%@0.5R + 50%@1.5R', '0.5R/1.5R (full size)', '1:4')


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
    selected = None
    for mode in OUTCOME_ORDER:
        candidate = outcomes.get(mode)
        if isinstance(candidate, dict) and _num(candidate.get('entry')) is not None:
            selected = candidate
            break
    if selected is None:
        selected = next(
            (v for v in outcomes.values()
             if isinstance(v, dict) and _num(v.get('entry')) is not None),
            None,
        )
    if selected is None:
        return []
    specs = (
        ('ENTRY', 'entry', '#ffffff', '--'),
        ('STOP', 'stop', DOWN, '--'),
        ('TGT', 'target', UP, '-.'),
        ('0.5R', 'partial_target', '#22d3ee', ':'),
    )
    return [(label, val, col, ls)
            for label, key, col, ls in specs
            if (val := _num(selected.get(key))) is not None]


def _derive_pivots(
    row: dict, frame: pd.DataFrame, dec_idx: int, kind: str, neck: float | None
) -> tuple:
    """Derive causal L, B1, P, B2, R from bars <= decision_idx."""
    start = max(0, dec_idx - LOOKBACK_BARS)
    hi = min(max(start + 8, dec_idx), len(frame) - 1)
    f = frame.iloc[start:hi + 1]
    lows = f['low'].to_numpy(float)
    highs = f['high'].to_numpy(float)
    closes = f['close'].to_numpy(float)
    n = len(lows)
    side = 1 if kind == 'W' else -1
    ext = lows if side == 1 else -highs
    span = max(float(np.nanmax(ext) - np.nanmin(ext)), 1e-9)
    min_gap = max(3, min(8, n // 10))
    window = 2
    candidates = [i for i in range(1, n - 1)
                  if ext[i] <= ext[max(0, i - window):min(n, i + window + 1)].min()]
    if len(candidates) < 2:
        candidates = list(range(1, n - 1))
    if neck is not None:
        on_side = (lows < neck) if side == 1 else (highs > neck)
        penalty = np.where(on_side, 0.0, span * 10.0 + 1.0)
    else:
        penalty = np.zeros(n)

    best = None
    for j, b2 in enumerate(candidates):
        if b2 > n - 2 or b2 < min_gap + 1:
            continue
        for b1 in candidates[:j]:
            if b1 < 1 or b2 - b1 < min_gap:
                continue
            p_lo = b1 + 1
            if side == 1:
                p = p_lo + int(np.argmax(highs[p_lo:b2]))
                p_val = float(highs[p])
                crosses = neck is None or p_val >= neck
            else:
                p = p_lo + int(np.argmin(lows[p_lo:b2]))
                p_val = float(lows[p])
                crosses = neck is None or p_val <= neck
            cost = (ext[b1] + ext[b2] + penalty[b1] + penalty[b2]
                    + (0.0 if crosses else span * 6.0)
                    - 0.02 * span * (b2 - b1))
            if best is None or cost < best[0]:
                best = (cost, b1, p, b2, p_val)

    if best is None:
        b1 = max(1, n // 4)
        b2 = max(b1 + min_gap, n - 2)
        p = (b1 + b2) // 2
        p_val = float(highs[p] if side == 1 else lows[p])
    else:
        _, b1, p, b2, p_val = best

    if side == 1:
        l = int(np.argmax(highs[:b1]))
        l_y, b1_y, b2_y = float(highs[l]), float(lows[b1]), float(lows[b2])
        p_y = neck if neck is not None else p_val
    else:
        l = int(np.argmin(lows[:b1]))
        l_y, b1_y, b2_y = float(lows[l]), float(highs[b1]), float(highs[b2])
        p_y = neck if neck is not None else p_val

    q = row.get('quality') if isinstance(row.get('quality'), dict) else {}
    r_y = _num(q.get('conf_close'))
    if r_y is None:
        r_y = float(closes[-1])
    return (start + l, start + b1, start + p, start + b2,
            l_y, b1_y, p_y, b2_y, start + n - 1, r_y)


def render_chart(row: dict, frame: pd.DataFrame, out_path: Path) -> Path:
    """Render the causal W/M chart PNG and return its path."""
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    from matplotlib.patches import Rectangle

    dec_idx = max(0, min(int(row['decision_idx']), len(frame) - 1))
    kind = 'M' if str(row.get('kind', 'W')).upper() == 'M' else 'W'
    q = row.get('quality') if isinstance(row.get('quality'), dict) else {}
    st = row.get('structural') if isinstance(row.get('structural'), dict) else {}
    neck = _neck_level(row)
    close_dec = _num(frame['close'].iloc[dec_idx])
    confirmed = _is_confirmed(row, close_dec, kind, neck)
    badge = 'CONFIRMED' if confirmed else 'FORMING'
    badge_color = UP if confirmed else '#f59e0b'

    piv = _derive_pivots(row, frame, dec_idx, kind, neck)
    l_idx, b1, p_idx, b2, l_y, b1_y, p_y, b2_y, r_idx, r_y = piv
    vis_lo = max(0, l_idx - 4, dec_idx - LOOKBACK_BARS)
    vis_hi = min(len(frame) - 1, dec_idx + FORWARD_CONTEXT)
    vis = frame.iloc[vis_lo:vis_hi + 1]
    xs = np.arange(len(vis))
    o, h, l, c = (vis[k].to_numpy(float) for k in ('open', 'high', 'low', 'close'))

    fig, ax = plt.subplots(figsize=(13.2, 5.2), dpi=125, facecolor=BG)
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

    px = [l_idx - vis_lo, b1 - vis_lo, p_idx - vis_lo, b2 - vis_lo, r_idx - vis_lo]
    py = [l_y, b1_y, p_y, b2_y, r_y]
    ax.plot(px, py, color=LINE, lw=2.3, zorder=7)
    ax.scatter(px[1:4], py[1:4], s=55, color=['#38bdf8', '#c084fc', '#fb923c'],
               edgecolors=BG, linewidths=0.7, zorder=8)
    ax.scatter([px[4]], [py[4]], s=95, marker='*', color=badge_color,
               edgecolors=BG, linewidths=0.7, zorder=8)

    pad = max(float(np.nanmax(h) - np.nanmin(l)) * 0.04, step * 4)
    label_box = dict(fc=PANEL, ec='none', alpha=0.85, pad=0.8)
    for text, x, y, dy, col in (
        ('L', px[0], py[0], pad if kind == 'W' else -pad, MUTED),
        ('B1', px[1], py[1], -pad * 2.0 if kind == 'W' else pad * 2.0, '#38bdf8'),
        (f'P · NECK {p_y:.2f}', px[2], py[2], pad * 1.6 if kind == 'W' else -pad * 1.6, '#c084fc'),
        ('B2', px[3], py[3], -pad * 2.0 if kind == 'W' else pad * 2.0, '#fb923c'),
        ('R', px[4], py[4], pad if kind == 'W' else -pad, badge_color),
    ):
        ax.annotate(text, (x, y), xytext=(0, 8 if dy > 0 else -12),
                    textcoords='offset points', ha='center',
                    va='bottom' if dy > 0 else 'top', color=col,
                    fontsize=8.0, weight='bold', bbox=label_box, zorder=9)

    levels = _outcome_levels(row)
    if neck is not None:
        ax.axhline(neck, color='#c084fc', ls='--', lw=1.1, alpha=0.9, zorder=5)
        levels = [('NECKLINE', neck, '#c084fc', '--')] + levels
    for label, val, col, ls in levels:
        ax.axhline(val, color=col, ls=ls, lw=1.0, alpha=0.85, zorder=4)

    y_vals = list(h) + list(l) + py + [v for _, v, _, _ in levels]
    ylo, yhi = min(y_vals) - pad * 3.5, max(y_vals) + pad * 3.5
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
        ))
    except Exception as exc:
        logger.warning("telegram_chart: chart send failed (%s)", type(exc).__name__)
        return False
