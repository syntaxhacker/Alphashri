#!/usr/bin/env python3
"""Trendline + FVG strategy report generator.

Runs the pure detector in ``backtest.trendline_fvg`` over NIFTY (India index
path) and the GC=F / MNQ=F futures, simulates every signal with the candle
adapter's execution rules (next-bar-open entry, signal stop/target, intrabar
stop-first, 200-bar max hold) and writes a dark-theme HTML report with one
chart per occurrence (capped when the signal count is enormous).

Outputs (all under ``reports/TRENDLINE_FVG/``)::

    index.html
    NIFTY/NIFTY_trendline_fvg_report.html + figures/
    GOLD/GC=F_trendline_fvg_report.html  + figures/
    MNQ/MNQ=F_trendline_fvg_report.html  + figures/

Run from ``stock-screener-ui`` with the canonical venv::

    PYTHONPATH=. .venv/bin/python reports/TRENDLINE_FVG/generate_trendline_fvg_report.py

Existing report artifacts are overwritten in place, never deleted.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import math
import sys
import traceback
from pathlib import Path
from zoneinfo import ZoneInfo

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D
from matplotlib.patches import Rectangle
import numpy as np
import pandas as pd

_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from backtest.trendline_fvg import detect_signals  # noqa: E402

IST = ZoneInfo("Asia/Kolkata")
ROOT = Path(__file__).resolve().parent
CORE_PATH = _REPO_ROOT / "backtest" / "trendline_fvg.py"

#: Canonical detector parameters for this report.
PARAMS = dict(min_touches=3, side="both", max_trendline_age=180, max_hold_bars=200)

#: Per-instrument timeframe specs live in ``INSTRUMENTS``; the ordering there
#: is the display order used by the tables and day sections.

#: Hard cap on rendered charts per instrument. The tables always carry every
#: occurrence; only the gallery is capped (evenly sampled, stated in the HTML).
MAX_CHARTS_PER_INSTRUMENT = 60

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN = "#3FB950", "#F85149"
YEL, BLUE, TEAL = "#D29922", "#58A6FF", "#39D2C0"
GRID = "#21262D"

plt.rcParams.update(
    {
        "figure.facecolor": BG,
        "axes.facecolor": BG,
        "savefig.facecolor": BG,
        "text.color": FG,
        "axes.labelcolor": FG,
        "xtick.color": DIM,
        "ytick.color": DIM,
        "axes.edgecolor": "#30363D",
        "font.size": 8,
    }
)

#: ``tfs`` is the display order; ``fetch`` maps a report TF to its provider TF
#: (NIFTY's 60m is the registered ``1h``); ``derive`` builds a TF from another
#: frame; ``chart_cap`` caps that instrument's chart gallery only.
INSTRUMENTS = (
    {
        "key": "NIFTY",
        "label": "NIFTY",
        "source": "NIFTY",
        "market": "india",
        "desc": "NIFTY 50 index · Upstox V3 candles via chart_patterns.candles.fetch_for_timeframe",
        "tfs": ("1D", "4h", "60m", "5m", "15m", "30m"),
        "fetch": {"1D": "1D", "60m": "1h", "5m": "5m", "15m": "15m", "30m": "30m"},
        "derive": {"4h": "60m"},
        "chart_cap": 1000,
    },
    {
        "key": "GOLD",
        "label": "Gold futures",
        "source": "GC=F",
        "market": "futures",
        "desc": "COMEX gold futures · Yahoo Finance via market_data.futures_data.fetch_futures_frame",
        "tfs": ("1D", "4h", "60m", "5m", "15m", "30m"),
        "fetch": {"1D": "1D", "60m": "60m", "5m": "5m", "15m": "15m", "30m": "30m"},
        "derive": {"4h": "60m"},
        "chart_cap": 150,
    },
    {
        "key": "MNQ",
        "label": "Nasdaq-100 futures",
        "source": "MNQ=F",
        "market": "futures",
        "desc": "Micro E-mini Nasdaq-100 futures · Yahoo Finance via market_data.futures_data.fetch_futures_frame",
        "tfs": ("1D", "4h", "60m"),
        "fetch": {"1D": "1D", "60m": "60m"},
        "derive": {"4h": "60m"},
        "chart_cap": MAX_CHARTS_PER_INSTRUMENT,
    },
)


# ---------------------------------------------------------------------------
# formatting helpers
# ---------------------------------------------------------------------------
def _ist(ts) -> pd.Timestamp:
    t = pd.Timestamp(ts)
    if t.tzinfo is None:
        t = t.tz_localize("UTC")
    return t.tz_convert(IST)


def _fmt_dt(ts, tf: str) -> str:
    """Explicit IST date/time; daily bars show their IST session date only."""
    if ts is None:
        return "—"
    t = _ist(ts)
    if tf == "1D":
        return t.strftime("%d %b %Y")
    return t.strftime("%d %b %Y %H:%M")


def _fmt_day(ts) -> str:
    return _ist(ts).strftime("%Y-%m-%d")


def _fmt_price(value, decimals: int = 2) -> str:
    try:
        return f"{float(value):,.{decimals}f}"
    except (TypeError, ValueError):
        return "—"


def _fmt_r(value) -> str:
    if value is None:
        return "—"
    v = float(value)
    return "0.00R" if abs(v) < 1e-9 else f"{v:+.2f}R"


def _r_cls(value) -> str:
    if value is None:
        return "dim"
    v = float(value)
    return "pos" if v > 0 else ("neg" if v < 0 else "dim")


def _fmt_rr(value) -> str:
    try:
        v = float(value)
    except (TypeError, ValueError):
        return "—"
    return f"{v:.2f}" if math.isfinite(v) else "—"


def _params_text() -> str:
    return ", ".join(f"{key}={value!r}" for key, value in PARAMS.items())


def _esc(value) -> str:
    return html.escape(str(value))


def _inst_name(inst: dict) -> str:
    """Display name without repeating the symbol when label == source."""
    if str(inst["label"]).upper() == str(inst["source"]).upper():
        return str(inst["label"])
    return f"{inst['label']} · {inst['source']}"


# ---------------------------------------------------------------------------
# data loading
# ---------------------------------------------------------------------------
def _normalize(df):
    if df is None or getattr(df, "empty", True):
        return None
    try:
        from chart_patterns.features import normalize_ohlcv

        return normalize_ohlcv(df)
    except Exception:
        return None


def _resample_4h_ist(df: pd.DataFrame) -> pd.DataFrame:
    """Aggregate 60m bars into 4h bins anchored to IST midnight (00:00)."""
    if df is None or df.empty or not isinstance(df.index, pd.DatetimeIndex):
        return df
    work = df.copy()
    orig_tz = work.index.tz
    idx = work.index if orig_tz is not None else work.index.tz_localize("UTC")
    work.index = idx.tz_convert(IST)
    agg = {
        key: how
        for key, how in (
            ("open", "first"),
            ("high", "max"),
            ("low", "min"),
            ("close", "last"),
            ("volume", "sum"),
        )
        if key in work.columns
    }
    if "close" not in agg:
        return df
    out = work.resample("4h", label="left", closed="left").agg(agg)
    out = out.dropna(subset=["close"])
    if "high" in out.columns:
        out = out[out["high"].notna()]
    out.index = out.index.tz_convert(orig_tz or "UTC")
    return out


def _load_frames(inst: dict) -> tuple[dict[str, pd.DataFrame], dict[str, str]]:
    """Fetch every configured TF; a missing TF is recorded, never silently dropped."""
    frames: dict[str, pd.DataFrame] = {}
    errors: dict[str, str] = {}
    if inst["market"] == "india":
        from chart_patterns.candles import fetch_for_timeframe

        def _fetch(tf: str):
            return fetch_for_timeframe(inst["source"], inst["fetch"][tf])

    else:
        from market_data.futures_data import fetch_futures_frame

        def _fetch(tf: str):
            return fetch_futures_frame(inst["source"], inst["fetch"][tf])

    for tf in inst["tfs"]:
        if tf in inst["derive"]:
            continue
        try:
            df = _fetch(tf)
        except Exception as exc:  # noqa: BLE001 - one failed source must not abort
            errors[tf] = f"{type(exc).__name__}: {exc}"
            continue
        norm = _normalize(df)
        if norm is None:
            errors[tf] = "no data for this TF"
        else:
            frames[tf] = norm

    for tf, base in inst["derive"].items():
        if tf not in inst["tfs"]:
            continue
        if base not in frames:
            errors[tf] = f"no data for this TF (requires {base})"
            continue
        try:
            resampled = _normalize(_resample_4h_ist(frames[base]))
            if resampled is None:
                errors[tf] = "no data for this TF (resample produced no bars)"
            else:
                frames[tf] = resampled
        except Exception as exc:  # noqa: BLE001
            errors[tf] = f"resample failed: {type(exc).__name__}: {exc}"
    return frames, errors


# ---------------------------------------------------------------------------
# signal simulation (mirrors backtest/adapters/trendline_fvg.py execution)
# ---------------------------------------------------------------------------
def _simulate(df: pd.DataFrame, sig: dict, max_hold: int) -> dict:
    n = len(df)
    open_ = df["open"].to_numpy(dtype=float)
    high = df["high"].to_numpy(dtype=float)
    low = df["low"].to_numpy(dtype=float)
    close = df["close"].to_numpy(dtype=float)

    sig_idx = int(sig.get("entry_idx", -1))
    direction = int(sig.get("direction", 0) or 0)
    stop = float(sig.get("stop"))
    target = float(sig.get("target"))
    out = {
        "entry_idx": None,
        "entry_price": None,
        "outcome": "skipped",
        "exit_idx": None,
        "exit_price": None,
        "exit_reason": "skipped",
        "r": None,
        "r_mtm": None,
        "note": "",
    }
    if sig_idx < 0 or sig_idx >= n:
        out["note"] = "signal bar outside frame"
        return out
    if sig_idx + 1 >= n:
        out["note"] = "no bar after the signal"
        return out

    entry_idx = sig_idx + 1
    entry = float(open_[entry_idx])
    risk = entry - stop if direction > 0 else stop - entry
    reward = target - entry if direction > 0 else entry - target
    if not (math.isfinite(entry) and entry > 0 and risk > 0 and reward > 0):
        out["entry_idx"] = entry_idx
        out["entry_price"] = entry if math.isfinite(entry) else None
        out["note"] = "invalid bracket (stop/entry/target order)"
        return out

    out["entry_idx"] = entry_idx
    out["entry_price"] = entry
    last = min(n - 1, entry_idx + max_hold - 1)
    for i in range(entry_idx, last + 1):
        if direction > 0:
            if low[i] <= stop:
                out.update(exit_idx=i, exit_price=stop, exit_reason="SL")
                break
            if high[i] >= target:
                out.update(exit_idx=i, exit_price=target, exit_reason="TP")
                break
        else:
            if high[i] >= stop:
                out.update(exit_idx=i, exit_price=stop, exit_reason="SL")
                break
            if low[i] <= target:
                out.update(exit_idx=i, exit_price=target, exit_reason="TP")
                break
        if i - entry_idx + 1 >= max_hold:
            out.update(exit_idx=i, exit_price=float(close[i]), exit_reason="open-max-hold")
            break
        if i == n - 1:
            out.update(exit_idx=i, exit_price=float(close[i]), exit_reason="open-end")
            break

    if out["exit_idx"] is None:  # defensive: loop always sets one
        out.update(exit_idx=last, exit_price=float(close[last]), exit_reason="open-end")

    exit_price = float(out["exit_price"])
    if out["exit_reason"] == "TP":
        out["outcome"] = "TP"
        out["r"] = abs(exit_price - entry) / risk
        out["r_mtm"] = out["r"]
    elif out["exit_reason"] == "SL":
        out["outcome"] = "SL"
        out["r"] = -1.0
        out["r_mtm"] = -1.0
    else:
        out["outcome"] = "open"
        out["r"] = 0.0
        out["r_mtm"] = ((exit_price - entry) if direction > 0 else (entry - exit_price)) / risk
    return out


def _occurrences(tf: str, df: pd.DataFrame, signals: list[dict], max_hold: int) -> list[dict]:
    occs: list[dict] = []
    for sig in signals:
        if not isinstance(sig, dict):
            continue
        line = sig.get("trendline") if isinstance(sig.get("trendline"), dict) else {}
        fvg = sig.get("fvg") if isinstance(sig.get("fvg"), dict) else {}
        sim = _simulate(df, sig, max_hold)
        sig_idx = int(sig.get("entry_idx", -1))
        p1_idx = line.get("p1_idx")
        p2_idx = line.get("p2_idx")
        occs.append(
            {
                "tf": tf,
                "signal_idx": sig_idx,
                "signal_time": df.index[sig_idx] if 0 <= sig_idx < len(df) else None,
                "direction": int(sig.get("direction", 0) or 0),
                "line_kind": line.get("kind"),
                "p1_idx": int(p1_idx) if p1_idx is not None else None,
                "p1_price": line.get("p1_price"),
                "p2_idx": int(p2_idx) if p2_idx is not None else None,
                "p2_price": line.get("p2_price"),
                "slope": line.get("slope"),
                "break_close": sig.get("entry_price"),
                "fvg_index": fvg.get("index"),
                "fvg_bottom": fvg.get("bottom"),
                "fvg_top": fvg.get("top"),
                "stop": sig.get("stop"),
                "target": sig.get("target"),
                "plan_rr": sig.get("rr"),
                "htf_trend": sig.get("htf_trend"),
                "htf_tf": sig.get("htf_tf"),
                **sim,
            }
        )
    return occs


# ---------------------------------------------------------------------------
# charts
# ---------------------------------------------------------------------------
def _ann_bbox(fig, ann) -> tuple[float, float, float, float]:
    """Rendered display-space bbox of an annotation's text (plus patch padding).

    The bbox patch itself has no extent before a canvas draw, but the text
    layout is valid with the renderer alone; a few pixels of padding stand in
    for the rounded box.
    """
    renderer = fig.canvas.get_renderer()
    bb = ann.get_window_extent(renderer=renderer)
    pad = 4.0
    return (float(bb.x0) - pad, float(bb.y0) - pad, float(bb.x1) + pad, float(bb.y1) + pad)


def _bbox_overlap(a, b) -> float:
    return max(0.0, min(a[2], b[2]) - max(a[0], b[0])) * max(
        0.0, min(a[3], b[3]) - max(a[1], b[1])
    )


def _pick_chart_numbers(occs: list[dict], cap: int, tf_order: tuple[str, ...]) -> set[int]:
    """Evenly sample up to ``cap`` occurrences, allocated across TFs."""
    if cap <= 0 or not occs:
        return set()
    if len(occs) <= cap:
        return {o["num"] for o in occs}
    by_tf: dict[str, list[dict]] = {}
    for o in occs:
        by_tf.setdefault(o["tf"], []).append(o)
    tfs = [tf for tf in tf_order if tf in by_tf]
    total = len(occs)
    raw = {tf: cap * len(by_tf[tf]) / total for tf in tfs}
    quota = {tf: max(1, int(math.floor(raw[tf]))) for tf in tfs}
    while sum(quota.values()) > cap:
        tf = max((t for t in tfs if quota[t] > 1), key=lambda t: quota[t], default=None)
        if tf is None:
            break
        quota[tf] -= 1
    while sum(quota.values()) < cap:
        candidates = [t for t in tfs if quota[t] < len(by_tf[t])]
        if not candidates:
            break
        tf = max(candidates, key=lambda t: (raw[t] - quota[t], len(by_tf[t])))
        quota[tf] += 1

    picked: set[int] = set()
    for tf in tfs:
        items = by_tf[tf]
        k = min(quota[tf], len(items))
        if k >= len(items):
            idxs = list(range(len(items)))
        elif k == 1:
            idxs = [len(items) - 1]
        else:
            idxs = sorted({int(round(v)) for v in np.linspace(0, len(items) - 1, k)})
        picked.update(items[i]["num"] for i in idxs)
    return picked


def _plot_occurrence(occ: dict, df: pd.DataFrame, path: Path, inst_label: str) -> None:
    n = len(df)
    tf = occ["tf"]
    direction = int(occ["direction"])
    col = UP if direction > 0 else DN
    p1 = int(occ["p1_idx"]) if occ["p1_idx"] is not None else int(occ["signal_idx"])
    p2 = int(occ["p2_idx"]) if occ["p2_idx"] is not None else p1
    sig_i = int(occ["signal_idx"])
    entry_i = occ["entry_idx"]
    exit_i = occ["exit_idx"]
    anchor = sig_i
    start = max(0, min(p1, anchor) - 10)
    end_ref = max(anchor, exit_i if exit_i is not None else anchor)
    end = min(n - 1, end_ref + 20)
    if end - start < 20:
        end = min(n - 1, start + 20)
    sub = df.iloc[start : end + 1]
    xs = np.arange(len(sub))
    high = sub["high"].to_numpy(float)
    low = sub["low"].to_numpy(float)
    open_ = sub["open"].to_numpy(float)
    close = sub["close"].to_numpy(float)
    up = close >= open_
    colors = np.where(up, UP, DN)

    fig_h = round(min(10.5, 4.7 + 0.05 * max(0, len(sub) - 50)), 2)
    fig, ax = plt.subplots(figsize=(11.5, fig_h))
    ax.vlines(xs, low, high, color=colors, lw=0.75, alpha=0.9, zorder=2)
    body_bottom = np.minimum(open_, close)
    body_h = np.maximum(np.abs(close - open_), np.maximum((high - low) * 0.015, 0.01))
    for x, y, hgt, cc in zip(xs, body_bottom, body_h, colors):
        ax.add_patch(
            Rectangle((x - 0.32, y), 0.64, hgt, facecolor=cc, edgecolor=cc, lw=0, alpha=0.95, zorder=3)
        )

    # Trendline from the chart's left edge to the break bar only: it is a
    # pre-break structure, so it stops where price broke it and never runs
    # into post-break candles. Clipped by the axes; the extrapolated values
    # are deliberately NOT fed into the y-limits below.
    p1_price = float(occ["p1_price"]) if occ["p1_price"] is not None else float(close[0])
    slope = float(occ["slope"]) if occ["slope"] is not None else 0.0
    line_x = np.array([-0.8, float(sig_i - start)])
    line_y = [p1_price + slope * ((x + start) - p1) for x in line_x]
    ax.plot(
        line_x,
        line_y,
        color=BLUE,
        lw=1.7,
        alpha=0.95,
        zorder=6,
        clip_on=True,
        label=f"trendline ({occ['line_kind']}) P1→P2 extended",
    )
    label_points: list[tuple[float, float, str]] = []
    for idx, lab in ((p1, "P1"), (p2, "P2")):
        if start <= idx <= end:
            x = idx - start
            y = p1_price + slope * (idx - p1)
            ax.scatter([x], [y], s=36, color=BLUE, edgecolor=BG, lw=0.8, zorder=8)
            label_points.append((float(x), float(y), lab))

    # FVG zone
    fvg_i = occ.get("fvg_index")
    if (
        fvg_i is not None
        and 0 <= int(fvg_i) < n
        and occ.get("fvg_bottom") is not None
        and occ.get("fvg_top") is not None
    ):
        x0 = max(0, int(fvg_i) - 2 - start)
        bottom = min(float(occ["fvg_bottom"]), float(occ["fvg_top"]))
        top = max(float(occ["fvg_bottom"]), float(occ["fvg_top"]))
        fvg_col = TEAL if direction > 0 else DN
        ax.add_patch(
            Rectangle(
                (x0, bottom),
                len(sub) - x0,
                max(top - bottom, 1e-9),
                facecolor=fvg_col,
                alpha=0.14,
                edgecolor=fvg_col,
                lw=0.8,
                ls="--",
                zorder=1,
            )
        )
        ax.annotate(
            "FVG",
            (x0, top),
            xytext=(3, 4),
            textcoords="offset points",
            fontsize=6.4,
            color=fvg_col,
            fontweight="bold",
            zorder=12,
            bbox=dict(boxstyle="round,pad=0.18", fc=BG, ec=fvg_col, lw=0.5),
        )

    # entry / stop / target levels
    ex = max(0, (entry_i if entry_i is not None else sig_i) - start)
    x_right = len(sub) - 1
    levels = (
        (occ.get("entry_price"), FG, "--", 0.9, f"entry {_fmt_price(occ.get('entry_price'))}"),
        (occ.get("stop"), DN, "--", 0.85, f"SL {_fmt_price(occ.get('stop'))}"),
        (occ.get("target"), YEL, ":", 0.85, f"TP {_fmt_price(occ.get('target'))}"),
    )
    for value, color, ls, alpha, label in levels:
        if value is None or not math.isfinite(float(value)):
            continue
        ax.plot([ex, x_right], [float(value)] * 2, color=color, lw=1.0, ls=ls, alpha=alpha, zorder=4, label=label)

    # entry marker
    if entry_i is not None and start <= entry_i <= end and occ.get("entry_price") is not None:
        ax.scatter(
            [entry_i - start],
            [float(occ["entry_price"])],
            marker="^" if direction > 0 else "v",
            s=90,
            color=col,
            edgecolor=BG,
            lw=0.9,
            zorder=10,
        )

    # exit X (its label is placed once the layout is final)
    exit_label = None
    if exit_i is not None and start <= exit_i <= end and occ.get("exit_price") is not None:
        exx = exit_i - start
        outcome = occ["outcome"]
        exit_col = YEL if outcome == "TP" else (DN if outcome == "SL" else DIM)
        ax.scatter(
            [exx],
            [float(occ["exit_price"])],
            marker="X",
            s=95,
            color=exit_col,
            edgecolor=BG,
            lw=0.9,
            zorder=11,
        )
        if outcome == "TP":
            txt = f"TP hit {_fmt_dt(df.index[exit_i], tf)} · +{float(occ['r']):.2f}R"
        elif outcome == "SL":
            txt = f"SL hit {_fmt_dt(df.index[exit_i], tf)} · -1.00R"
        elif occ.get("r_mtm") is not None:
            txt = f"open {_fmt_dt(df.index[exit_i], tf)} · 0R (mtm {float(occ['r_mtm']):+.2f}R)"
        else:
            txt = f"open {_fmt_dt(df.index[exit_i], tf)} · 0R"
        exit_label = (float(exx), float(occ["exit_price"]), txt, exit_col)

    # limits with padding so labels stay inside
    values = [float(np.nanmin(low)), float(np.nanmax(high))]
    for key in ("target", "stop", "entry_price", "fvg_bottom", "fvg_top"):
        v = occ.get(key)
        if v is not None:
            try:
                fv = float(v)
            except (TypeError, ValueError):
                continue
            if math.isfinite(fv):
                values.append(fv)
    lo_v, hi_v = min(values), max(values)
    ypad = max((hi_v - lo_v) * 0.10, 1e-6)
    ax.set_ylim(lo_v - ypad, hi_v + ypad)
    ax.set_xlim(-0.8, len(sub) - 0.2)

    # x ticks: explicit IST dates, time only when the date repeats
    nt = min(8, len(sub))
    ticks = sorted({int(round(v)) for v in np.linspace(0, len(sub) - 1, nt)})
    labs: list[str] = []
    prev_date = None
    for t in ticks:
        ts = _ist(sub.index[t])
        day = ts.strftime("%d %b %Y")
        if tf == "1D":
            labs.append(ts.strftime("%d %b %y"))
        elif day != prev_date:
            labs.append(ts.strftime("%d %b\n%H:%M"))
        else:
            labs.append(ts.strftime("%H:%M"))
        prev_date = day
    ax.set_xticks(ticks)
    tick_labels = ax.set_xticklabels(labs, fontsize=6.6)
    if tick_labels:
        tick_labels[0].set_ha("left")
        tick_labels[-1].set_ha("right")
    span = hi_v - lo_v
    decimals = 2 if span < 10 else (1 if span < 100 else 0)
    ax.yaxis.set_major_formatter(lambda v, _: f"{v:,.{decimals}f}")
    ax.tick_params(axis="y", labelsize=6.8)
    ax.grid(color=GRID, lw=0.45, alpha=0.65, zorder=0)
    for spine in ax.spines.values():
        spine.set_color("#30363D")

    outcome = occ["outcome"]
    if outcome == "TP":
        suffix = f"TP hit · +{float(occ['r']):.2f}R"
    elif outcome == "SL":
        suffix = "SL hit · -1.00R"
    elif outcome == "open":
        suffix = "open · 0R"
    else:
        suffix = "skipped (no valid bracket)"
    side = "LONG" if direction > 0 else "SHORT"
    ax.set_title(
        f"{inst_label} · {tf} · #{int(occ['num']):04d} · {_fmt_dt(occ['signal_time'], tf)} IST · "
        f"{side} · {occ['line_kind']} break → {suffix}",
        fontsize=10.4,
        color=FG,
        loc="left",
        fontweight="bold",
        pad=30,
    )
    handles = [
        Line2D([], [], color=col, marker="^" if direction > 0 else "v", lw=0,
               markersize=7, label="entry (next open)"),
        Line2D([], [], color=BLUE, lw=1.7, label="trendline extended"),
        Line2D([], [], color=FG, lw=1.0, ls="--", label="entry level"),
        Line2D([], [], color=DN, lw=1.0, ls="--", label="SL (signal stop)"),
        Line2D([], [], color=YEL, lw=1.0, ls=":", label="TP (signal target)"),
        Line2D([], [], marker="X", color=DIM, lw=0, markersize=7, label="exit X"),
    ]
    ax.legend(
        handles=handles,
        loc="lower left",
        bbox_to_anchor=(0, 1.005),
        fontsize=6.4,
        ncol=6,
        framealpha=0.9,
        handlelength=1.5,
        columnspacing=1.0,
        borderaxespad=0,
        facecolor="#161B22",
        edgecolor="#30363D",
        labelcolor=FG,
    )
    ax.set_xlabel("bar time (IST)", fontsize=6.8, color=DIM)
    fig.subplots_adjust(left=0.06, right=0.99, top=0.80, bottom=0.11)

    # Labels last: limits and layout are final, so measured bboxes are exact.
    placed_boxes: list[tuple[float, float, float, float]] = []
    for x, y, lab in label_points:
        above = occ["line_kind"] == "resistance"
        ann = ax.annotate(
            f"{lab} {y:,.2f}",
            (x, y),
            xytext=(0, 11 if above else -11),
            textcoords="offset points",
            ha="center",
            va="bottom" if above else "top",
            fontsize=6.4,
            color=BLUE,
            fontweight="bold",
            zorder=12,
            bbox=dict(boxstyle="round,pad=0.2", fc=BG, ec="#30363D", lw=0.5),
        )
        placed_boxes.append(_ann_bbox(fig, ann))
    if exit_label is not None:
        exx, ey, txt, exit_col = exit_label
        candidates = [
            (8, 13, "left", "bottom"),
            (-8, 13, "right", "bottom"),
            (8, -13, "left", "top"),
            (-8, -13, "right", "top"),
            (8, 30, "left", "bottom"),
            (-8, 30, "right", "bottom"),
            (8, -30, "left", "top"),
            (-8, -30, "right", "top"),
        ]
        best: tuple[tuple, object] | None = None
        for dx, dy, ha, va in candidates:
            ann = ax.annotate(
                txt,
                (exx, ey),
                xytext=(dx, dy),
                textcoords="offset points",
                ha=ha,
                va=va,
                fontsize=6.5,
                color=exit_col,
                fontweight="bold",
                zorder=13,
                annotation_clip=False,
                bbox=dict(boxstyle="round,pad=0.2", fc=BG, ec=exit_col, lw=0.6),
            )
            box = _ann_bbox(fig, ann)
            overlap = sum(_bbox_overlap(box, pb) for pb in placed_boxes)
            ax0, ay0, aw, ah = ax.bbox.bounds
            inside_x = max(0.0, min(box[2], ax0 + aw) - max(box[0], ax0))
            inside_y = max(0.0, min(box[3], ay0 + ah) - max(box[1], ay0))
            outside = (box[2] - box[0]) * (box[3] - box[1]) - inside_x * inside_y
            score = (overlap > 0, round(overlap), outside > 0, outside)
            if best is None or score < best[0]:
                if best is not None:
                    best[1].remove()
                best = (score, ann)
            else:
                ann.remove()
            if score == (False, 0, False, 0):
                break

    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=105)
    plt.close(fig)


# ---------------------------------------------------------------------------
# HTML
# ---------------------------------------------------------------------------
CSS = (
    "body{background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;"
    "max-width:1280px;margin:0 auto;padding:24px;line-height:1.5}"
    "h1,h2{border-bottom:1px solid #30363D;padding-bottom:6px}"
    "h2{border-left:4px solid #1F6FEB;padding-left:10px;margin-top:30px}"
    "h3{margin:18px 0 6px;font-size:15px}"
    "a{color:#58A6FF;text-decoration:none}a:hover{text-decoration:underline}"
    "table{border-collapse:collapse;width:100%;margin:10px 0 16px;font-size:11px}"
    "th,td{border:1px solid #30363D;padding:4px 5px;text-align:right;"
    "font-variant-numeric:tabular-nums;vertical-align:top}"
    "th:first-child,td:first-child{text-align:left}th{background:#161B22;color:#E6EDF3}"
    "td:first-child{white-space:nowrap}"
    "img{max-width:100%;background:#0D1117;border:1px solid #30363D;border-radius:6px;"
    "margin:8px 0 18px;display:block}"
    ".up{color:#3FB950}.dn{color:#F85149}.dim{color:#B1BAC4}"
    ".pos{color:#3FB950;font-weight:600}.neg{color:#F85149;font-weight:600}"
    ".warn{background:#161B22;border-left:3px solid #D29922;padding:8px 12px;margin:12px 0}"
    ".good{background:#161B22;border-left:3px solid #3FB950;padding:8px 12px;margin:12px 0}"
    ".info{background:#161B22;border-left:3px solid #58A6FF;padding:8px 12px;margin:12px 0}"
    ".cards{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 14px}"
    ".card{background:#161B22;border:1px solid #30363D;border-radius:8px;padding:10px 12px;"
    "min-width:140px;flex:1}"
    ".card-lab{font-size:10px;color:#8B949E;text-transform:uppercase;letter-spacing:.04em}"
    ".card-val{font-size:20px;font-weight:700;color:#E6EDF3;line-height:1.25}"
    ".card-sub{font-size:10.5px;color:#B1BAC4}"
    "a.card{display:block;color:inherit}a.card:hover{border-color:#58A6FF;text-decoration:none}"
    ".table-scroll{overflow-x:auto}"
    ".small{font-size:11px}.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}"
    "figure{margin:16px 0 24px}figcaption{font-size:11px;color:#B1BAC4;margin-top:2px}"
    ".pill{display:inline-block;padding:1px 7px;border-radius:8px;border:1px solid #30363D;"
    "margin-right:4px;font-size:11px;color:#E6EDF3}"
    ".noev{background:#161B22;border-left:3px solid #8B949E;padding:10px 14px;margin:14px 0}"
)


def _card(label: str, value: str, sub: str = "") -> str:
    return (
        f'<div class="card"><div class="card-lab">{label}</div>'
        f'<div class="card-val">{value}</div><div class="card-sub">{sub}</div></div>'
    )


def _summary_stats(occs: list[dict]) -> dict:
    tp = sum(1 for o in occs if o["outcome"] == "TP")
    sl = sum(1 for o in occs if o["outcome"] == "SL")
    open_n = sum(1 for o in occs if o["outcome"] == "open")
    skipped = sum(1 for o in occs if o["outcome"] == "skipped")
    rs = [float(o["r"]) for o in occs if o["r"] is not None]
    mtms = [float(o["r_mtm"]) for o in occs if o["r_mtm"] is not None]
    return {
        "signals": len(occs),
        "tp": tp,
        "sl": sl,
        "open": open_n,
        "skipped": skipped,
        "closed": tp + sl,
        "win_rate": (tp / (tp + sl) * 100) if (tp + sl) else None,
        "avg_r": (float(np.mean(rs)) if rs else None),
        "avg_mtm": (float(np.mean(mtms)) if mtms else None),
        "best": (max(rs) if rs else None),
        "worst": (min(rs) if rs else None),
        "net_r": (float(sum(rs)) if rs else None),
    }


def _outcome_cell(occ: dict) -> str:
    outcome = occ["outcome"]
    if outcome == "TP":
        return '<span class="pos">TP</span>'
    if outcome == "SL":
        return '<span class="neg">SL</span>'
    if outcome == "open":
        return '<span class="dim">open</span>'
    return f'<span style="color:#D29922">skipped</span>'


def _exit_cell(occ: dict) -> str:
    if occ["exit_idx"] is None or occ["exit_time"] is None:
        return f'<span class="dim">{_esc(occ.get("note") or "no fill")}</span>'
    reason = {
        "TP": "TP",
        "SL": "SL",
        "open-max-hold": "open · max hold",
        "open-end": "open · end of data",
    }.get(occ["exit_reason"], occ["exit_reason"])
    return (
        f'<span class="dim">{_fmt_dt(occ["exit_time"], occ["tf"])}</span><br>'
        f'{_fmt_price(occ["exit_price"])} <span class="dim">({_esc(reason)})</span>'
    )


def _r_cell(occ: dict) -> str:
    if occ["r"] is None:
        return '<span class="dim">—</span>'
    if occ["outcome"] == "open":
        mtm = occ.get("r_mtm")
        mtm_txt = f' <span class="dim">mtm {float(mtm):+.2f}R</span>' if mtm is not None else ""
        return f'<span class="dim">0.00R</span>{mtm_txt}'
    return f'<span class="{_r_cls(occ["r"])}">{_fmt_r(occ["r"])}</span>'


def _trendline_cell(occ: dict) -> str:
    p1 = (
        f'<span class="dim">P1</span> {_fmt_dt(occ["p1_time"], occ["tf"])}<br>{_fmt_price(occ["p1_price"])}'
        if occ.get("p1_time") is not None
        else '<span class="dim">P1 —</span>'
    )
    p2 = (
        f'<span class="dim">P2</span> {_fmt_dt(occ["p2_time"], occ["tf"])}<br>{_fmt_price(occ["p2_price"])}'
        if occ.get("p2_time") is not None
        else '<span class="dim">P2 —</span>'
    )
    return f"{p1}<div style='height:4px'></div>{p2}"


def _fvg_cell(occ: dict) -> str:
    if occ.get("fvg_bottom") is None or occ.get("fvg_top") is None:
        return '<span class="dim">—</span>'
    col = "up" if occ["direction"] > 0 else "dn"
    arrow = "▲" if occ["direction"] > 0 else "▼"
    return (
        f'<span class="{col}">{arrow}</span> '
        f'{_fmt_price(occ["fvg_bottom"])} – {_fmt_price(occ["fvg_top"])}'
    )


def _htf_cell(occ: dict) -> str:
    trend = occ.get("htf_trend")
    if trend in (None, "", "none"):
        return '<span class="dim">—</span>'
    trend = str(trend)
    tf = occ.get("htf_tf")
    col = {"up": "up", "down": "dn"}.get(trend.lower(), "dim")
    label = f'<span class="{col}">{_esc(trend)}</span>'
    if tf:
        label += f' <span class="dim">· {_esc(tf)}</span>'
    return label


TABLE_HEAD = (
    "<tr><th>#</th><th>TF</th><th>Signal bar (IST)</th><th>Dir</th><th>HTF trend</th>"
    "<th>Trendline P1 → P2</th><th>Break close</th><th>FVG zone</th>"
    "<th>Entry (next open)</th><th>SL</th><th>TP</th><th>RR plan</th>"
    "<th>Outcome</th><th>Exit (IST)</th><th>R outcome</th></tr>"
)


def _table_row(occ: dict) -> str:
    dir_txt = (
        '<span class="up">LONG ▲</span>' if occ["direction"] > 0 else '<span class="dn">SHORT ▼</span>'
    )
    chart = occ.get("chart")
    num = f'#{int(occ["num"]):04d}'
    if chart:
        num = f'<a href="#chart-{int(occ["num"]):04d}">{num} ↓</a>'
    return (
        "<tr>"
        f"<td>{num}</td><td>{_esc(occ['tf'])}</td>"
        f"<td>{_fmt_dt(occ['signal_time'], occ['tf'])}</td>"
        f"<td>{dir_txt}</td>"
        f"<td>{_htf_cell(occ)}</td>"
        f"<td>{_trendline_cell(occ)}</td>"
        f"<td>{_fmt_price(occ['break_close'])}</td>"
        f"<td>{_fvg_cell(occ)}</td>"
        f"<td>{_fmt_price(occ['entry_price'])}</td>"
        f"<td>{_fmt_price(occ['stop'])}</td>"
        f"<td>{_fmt_price(occ['target'])}</td>"
        f"<td>{_fmt_rr(occ['plan_rr'])}</td>"
        f"<td>{_outcome_cell(occ)}</td>"
        f"<td>{_exit_cell(occ)}</td>"
        f"<td>{_r_cell(occ)}</td>"
        "</tr>"
    )


def _tf_summary_rows(
    tfs: tuple[str, ...], by_tf: dict[str, list[dict]], frames: dict[str, pd.DataFrame]
) -> str:
    rows = []
    for tf in tfs:
        occs = by_tf.get(tf) or []
        df = frames.get(tf)
        if df is None:
            # Keep the row: a configured TF with no data is a finding, not a gap.
            rows.append(
                "<tr>"
                f"<td>{_esc(tf)}</td><td>0</td>"
                "<td class=\"dim\">no data for this TF</td>"
                "<td>0</td><td class=\"pos\">0</td><td class=\"neg\">0</td>"
                "<td class=\"dim\">0</td><td class=\"dim\">0</td>"
                "<td>—</td><td class=\"dim\">—</td><td class=\"dim\">—</td><td class=\"dim\">—</td>"
                "</tr>"
            )
            continue
        stats = _summary_stats(occs)
        span = (
            f"{_fmt_dt(df.index[0], tf)} → {_fmt_dt(df.index[-1], tf)}"
            if len(df)
            else "empty frame"
        )
        win = f"{stats['win_rate']:.1f}%" if stats["win_rate"] is not None else "—"
        best = stats["best"]
        best_txt = f"+{best:.2f}R" if best is not None and best > 0 else _fmt_r(best)
        rows.append(
            "<tr>"
            f"<td>{_esc(tf)}</td><td>{len(df)}</td><td>{span}</td>"
            f"<td>{stats['signals']}</td><td class=\"pos\">{stats['tp']}</td>"
            f"<td class=\"neg\">{stats['sl']}</td><td class=\"dim\">{stats['open']}</td>"
            f"<td class=\"dim\">{stats['skipped']}</td><td>{win}</td>"
            f"<td class=\"{_r_cls(stats['avg_r'])}\">{_fmt_r(stats['avg_r'])}</td>"
            f"<td class=\"pos\">{best_txt}</td>"
            f"<td class=\"neg\">{_fmt_r(stats['worst'])}</td>"
            "</tr>"
        )
    if not rows:
        return "<tr><td colspan='12' class='dim'>No timeframe data.</td></tr>"
    return "".join(rows)


def _instrument_html(
    inst: dict,
    frames: dict[str, pd.DataFrame],
    by_tf: dict[str, list[dict]],
    occs: list[dict],
    errors: dict[str, str],
    core_hash: str,
    generated_at: str,
    max_charts: int,
) -> str:
    stats = _summary_stats(occs)
    charted = sum(1 for o in occs if o.get("chart"))
    total_bars = sum(len(df) for df in frames.values())
    density = (len(occs) / total_bars * 100) if total_bars else 0.0
    tfs = inst["tfs"]
    available = [tf for tf in tfs if tf in frames]
    unavailable = [tf for tf in tfs if tf not in frames]

    cards = "".join(
        (
            _card("Signals", str(stats["signals"]), f"{len(available)}/{len(tfs)} timeframe(s) · {total_bars:,} bars"),
            _card("TP", str(stats["tp"]), "target hit"),
            _card("SL", str(stats["sl"]), "stop hit"),
            _card("Open", str(stats["open"]), "max hold / end of data"),
            _card(
                "Win rate",
                f'{stats["win_rate"]:.1f}%' if stats["win_rate"] is not None else "—",
                f'{stats["tp"]} of {stats["closed"]} closed',
            ),
            _card(
                "Avg R",
                _fmt_r(stats["avg_r"]),
                f'mtm avg {_fmt_r(stats["avg_mtm"])}' if stats["avg_mtm"] is not None else "no trades",
            ),
            _card("Best R", _fmt_r(stats["best"]), "per occurrence"),
            _card("Worst R", _fmt_r(stats["worst"]), "per occurrence"),
        )
    )
    if stats["skipped"]:
        cards += _card("Skipped", str(stats["skipped"]), "no valid bracket / no next bar")

    error_html = ""
    if errors:
        items = "".join(f"<li><b>{_esc(tf)}</b>: {_esc(msg)}</li>" for tf, msg in errors.items())
        error_html = f'<div class="warn"><b>Some sources failed</b> (the rest of the report still ran):<ul>{items}</ul></div>'

    density_warn = ""
    if density > 25 or len(occs) > 2000:
        density_warn = (
            '<div class="warn"><b>Very high signal density:</b> '
            f"{len(occs):,} signals over {total_bars:,} bars ({density:.1f} per 100 bars). "
            "If the core over-trigger fix is still in flight, this report will be "
            "regenerated after it lands. Counts below are exactly what the current "
            f"core (sha256 {_esc(core_hash)}…) produced.</div>"
        )

    chart_note = (
        f'<div class="info"><b>Charts:</b> {charted} of {len(occs):,} occurrences are charted '
        f"(cap {max_charts} for this instrument, evenly sampled across timeframes). "
        "Every occurrence is in the tables below; nothing is hidden from the table.</div>"
        if len(occs) > charted
        else f'<div class="info"><b>Charts:</b> one chart per occurrence ({charted}).</div>'
    )

    tf_rows = _tf_summary_rows(tfs, by_tf, frames)

    # day sections
    by_day: dict[str, list[dict]] = {}
    for occ in occs:
        by_day.setdefault(_fmt_day(occ["signal_time"]), []).append(occ)
    sections = []
    for day in sorted(by_day, reverse=True):
        day_occs = by_day[day]
        weekday = pd.Timestamp(day).strftime("%A")
        rows = "".join(_table_row(o) for o in day_occs)
        figures = []
        for o in day_occs:
            if not o.get("chart"):
                continue
            htf = ""
            if o.get("htf_trend"):
                htf = f'HTF {_esc(o["htf_trend"])}'
                if o.get("htf_tf"):
                    htf += f' ({_esc(o["htf_tf"])})'
                htf += " · "
            figures.append(
                f'<figure id="chart-{int(o["num"]):04d}">'
                f'<img loading="lazy" src="{_esc(o["chart"])}" '
                f'alt="{_esc(inst["key"])} {_esc(o["tf"])} occurrence {int(o["num"]):04d} {_esc(o["outcome"])}"/>'
                f'<figcaption>#{int(o["num"]):04d} · {_esc(o["tf"])} · '
                f'{_fmt_dt(o["signal_time"], o["tf"])} IST · '
                f'{"LONG" if o["direction"] > 0 else "SHORT"} · {htf}'
                f'{_esc(o["line_kind"])} break · outcome {_esc(o["outcome"])} · '
                f'{_fmt_r(o["r"])} · exit {_fmt_dt(o["exit_time"], o["tf"])}'
                f"</figcaption></figure>"
            )
        counts = ", ".join(
            f"{tf}: {sum(1 for o in day_occs if o['tf'] == tf)}" for tf in tfs if any(o["tf"] == tf for o in day_occs)
        )
        sections.append(
            f'<section id="day-{day}"><h3>{day} · {weekday} · {len(day_occs)} occurrence(s)</h3>'
            f'<p class="small dim">{_esc(counts)}</p>'
            f'<div class="table-scroll"><table>{TABLE_HEAD}{rows}</table></div>'
            f'{"".join(figures)}</section>'
        )
    if not sections:
        sections_html = (
            '<div class="noev"><b>No occurrences.</b> The detector returned zero signals for '
            "this instrument on every available timeframe. This is a valid (empty) report: "
            "the summary, per-timeframe table and counts above are all zero, and no charts "
            "were generated.</div>"
        )
    else:
        sections_html = "".join(sections)

    tf_list = ", ".join(available) or "none"
    skipped_tf = ", ".join(unavailable) or "none"
    notes = []
    if "4h" in tfs:
        notes.append(
            "4h is resampled from 60m bars with 4-hour bins anchored to IST midnight (00:00)."
        )
    if inst["market"] == "india":
        notes.append(
            "NIFTY 60m uses the registered 1h timeframe; each TF uses the provider's cached window."
        )
    else:
        notes.append("Futures 1D covers ~1y and 60m ~3mo (provider limits).")

    return f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>{_esc(_inst_name(inst))} · Trendline + FVG report</title>
<style>{CSS}</style></head><body>
<h1>{_esc(_inst_name(inst))} · Trendline + FVG</h1>
<p class="dim">{_esc(inst['desc'])} · timeframes: {_esc(tf_list)} · generated {_esc(generated_at)} IST ·
core <span class="mono">backtest/trendline_fvg.py</span> sha256 {_esc(core_hash)}…</p>
{error_html}
{density_warn}
<div class="good"><b>Strategy:</b> trendline break (support/resistance through ≥2 swing pivots)
confirmed by a fair-value gap, detected by <span class="mono">backtest.trendline_fvg.detect_signals</span>
with <span class="mono">{_esc(_params_text())}</span>.
<b>Execution (mirrors the candle adapter):</b> entry at the <i>next bar open</i> after the break
close, SL = signal stop (FVG edge ±0.05%), TP = signal target (P1 price), intrabar checks with
<b>stop first</b> when both levels touch, max hold 200 bars or end of data. Outcome TP (+R),
SL (−1R) or open (0R, mark-to-market R shown but labelled open). Each signal is simulated
independently (the adapter's one-position-at-a-time portfolio rule is not applied), so overlapping
occurrences are all counted. No costs/slippage. R is realised from the next open; RR plan uses the
break close.</div>
<div class="cards">{cards}</div>
<h2>Per-timeframe summary</h2>
<div class="table-scroll"><table>
<tr><th>TF</th><th>Bars</th><th>Data span (IST)</th><th>Signals</th><th>TP</th><th>SL</th>
<th>Open</th><th>Skipped</th><th>Win rate</th><th>Avg R</th><th>Best R</th><th>Worst R</th></tr>
{tf_rows}</table></div>
<p class="small dim">Timeframes not available in this run: {_esc(skipped_tf)}. {' '.join(notes)}</p>
<h2>Legend</h2>
<p class="small dim"><span class="up">▲ LONG</span> · <span class="dn">▼ SHORT</span> · HTF trend = the core's
higher-timeframe trend (up → support breaks only, down → resistance breaks only, range → both) with
its timeframe · P1/P2 = trendline pivot times and prices (blue line, from the chart's left edge to the
break bar) · FVG zone = the fair-value gap shaded on the chart
(teal bullish / red bearish) · entry = next bar open (triangle) · SL / TP = horizontal lines · X = exit
(yellow TP, red SL, grey open) · R = (exit − entry)/risk for longs, mirrored for shorts; SL is exactly −1R,
TP is the realised reward/risk, open is 0R with mark-to-market in brackets. All times are IST with
explicit dates; a 1D bar is labelled by its IST session date.</p>
<h2>Day by day</h2>
<p class="small dim">Newest first. {chart_note}</p>
{sections_html}
<p class="dim small">Generated by <code>generate_trendline_fvg_report.py</code> · figures under
<code>figures/</code> · core <code>backtest/trendline_fvg.py</code> sha256 {_esc(core_hash)}… ·
detector parameters <code>{_esc(PARAMS)}</code>. Not a trade recommendation.</p>
</body></html>"""


def _index_html(entries: list[dict], generated_at: str, core_hash: str) -> str:
    cards = []
    for entry in entries:
        stats = entry["stats"]
        if entry.get("error"):
            cards.append(
                f'<a class="card" href="{_esc(entry["href"])}">'
                f'<div class="card-lab">{_esc(entry["name"])}</div>'
                f'<div class="card-val">error</div>'
                f'<div class="card-sub">{_esc(entry["error"])}</div></a>'
            )
            continue
        sub_parts = [f'{stats["tp"]} TP', f'{stats["sl"]} SL', f'{stats["open"]} open']
        if stats["skipped"]:
            sub_parts.append(f'{stats["skipped"]} skipped')
        if stats["win_rate"] is not None:
            sub_parts.append(f'win {stats["win_rate"]:.1f}%')
        sub_parts.append(f'avg {_fmt_r(stats["avg_r"])}')
        cards.append(
            f'<a class="card" href="{_esc(entry["href"])}">'
            f'<div class="card-lab">{_esc(entry["name"])}</div>'
            f'<div class="card-val">{stats["signals"]:,} signals</div>'
            f'<div class="card-sub">{_esc(" · ".join(sub_parts))}</div></a>'
        )

    caps_txt = " · ".join(f"{e['key']} {e['cap']}" for e in entries) or "none"
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8">
<title>Trendline + FVG reports</title><style>{CSS}</style></head><body>
<h1>Trendline + FVG · report index</h1>
<p class="dim">Generated {_esc(generated_at)} IST · core <span class="mono">backtest/trendline_fvg.py</span>
sha256 {_esc(core_hash)}… · params <span class="mono">{_esc(PARAMS)}</span> ·
chart caps per instrument: {_esc(caps_txt)}.</p>
<div class="cards">{''.join(cards)}</div>
<div class="info">Each instrument report contains summary cards, a per-timeframe table, every
occurrence in a day-by-day table and a capped gallery of full charts (candles, extended trendline,
shaded FVG, entry/SL/TP lines, exit X). NIFTY = India index path; GOLD = GC=F and MNQ = MNQ=F via
the futures data layer. No costs/slippage; not a trade recommendation.</div>
</body></html>"""


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------
def _core_hash() -> str:
    try:
        return hashlib.sha256(CORE_PATH.read_bytes()).hexdigest()[:12]
    except OSError:
        return "unavailable"


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--only",
        default="",
        help="comma-separated instrument keys to run (NIFTY,GOLD,MNQ); default all",
    )
    parser.add_argument(
        "--max-charts",
        type=int,
        default=None,
        help="override the chart cap for every instrument (default: per-instrument cap)",
    )
    args = parser.parse_args(argv)

    requested = [k.strip().upper() for k in args.only.split(",") if k.strip()]
    instruments = [i for i in INSTRUMENTS if not requested or i["key"] in requested]
    if not instruments:
        print(f"no matching instrument in {requested}", file=sys.stderr)
        return 2

    generated_at = pd.Timestamp.now(tz=IST).strftime("%Y-%m-%d %H:%M")
    core_hash = _core_hash()
    print(f"core sha256 {core_hash}… · params {PARAMS} · generated {generated_at} IST")

    entries: list[dict] = []
    for inst in instruments:
        print(f"\n=== {inst['key']} ({inst['source']}) ===")
        inst_dir = ROOT / inst["key"]
        report_name = f"{inst['source']}_trendline_fvg_report.html"
        report_path = inst_dir / report_name
        cap = inst["chart_cap"] if args.max_charts is None else args.max_charts
        entry = {
            "key": inst["key"],
            "label": inst["label"],
            "name": _inst_name(inst),
            "source": inst["source"],
            "href": f"{inst['key']}/{report_name}",
            "cap": cap,
        }
        try:
            frames, errors = _load_frames(inst)
            by_tf: dict[str, list[dict]] = {}
            occs: list[dict] = []
            tf_rank = {tf: i for i, tf in enumerate(inst["tfs"])}
            available = [tf for tf in inst["tfs"] if tf in frames]
            unavailable = [tf for tf in inst["tfs"] if tf not in frames]
            print(
                f"  TFs available: {', '.join(available) or 'none'} · "
                f"no data: {', '.join(unavailable) or 'none'}"
            )
            for tf in inst["tfs"]:
                df = frames.get(tf)
                if df is None:
                    by_tf[tf] = []
                    print(f"  {tf}: no data for this TF ({errors.get(tf, 'not fetched')})")
                    continue
                try:
                    signals = detect_signals(df, **PARAMS) or []
                except Exception as exc:  # noqa: BLE001 - one TF must not abort
                    errors[tf] = f"detect_signals failed: {type(exc).__name__}: {exc}"
                    by_tf[tf] = []
                    print(f"  {tf}: detect_signals FAILED {type(exc).__name__}: {exc}")
                    continue
                tf_occs = _occurrences(tf, df, signals, int(PARAMS["max_hold_bars"]))
                by_tf[tf] = tf_occs
                occs.extend(tf_occs)
                st = _summary_stats(tf_occs)
                print(
                    f"  {tf}: bars={len(df)} signals={st['signals']} TP={st['tp']} SL={st['sl']} "
                    f"open={st['open']} skipped={st['skipped']} win={st['win_rate'] if st['win_rate'] is None else round(st['win_rate'],1)} "
                    f"avgR={_fmt_r(st['avg_r'])}"
                )

            occs.sort(
                key=lambda o: (
                    pd.Timestamp(o["signal_time"]) if o["signal_time"] is not None else pd.Timestamp.min.tz_localize("UTC"),
                    tf_rank.get(o["tf"], 99),
                    o["direction"],
                    o["p1_idx"] if o["p1_idx"] is not None else -1,
                )
            )
            for num, occ in enumerate(occs, 1):
                occ["num"] = num
                occ["p1_time"] = (
                    frames[occ["tf"]].index[occ["p1_idx"]]
                    if occ["p1_idx"] is not None and 0 <= occ["p1_idx"] < len(frames[occ["tf"]])
                    else None
                )
                occ["p2_time"] = (
                    frames[occ["tf"]].index[occ["p2_idx"]]
                    if occ["p2_idx"] is not None and 0 <= occ["p2_idx"] < len(frames[occ["tf"]])
                    else None
                )
                occ["entry_time"] = (
                    frames[occ["tf"]].index[occ["entry_idx"]]
                    if occ["entry_idx"] is not None and 0 <= occ["entry_idx"] < len(frames[occ["tf"]])
                    else None
                )
                occ["exit_time"] = (
                    frames[occ["tf"]].index[occ["exit_idx"]]
                    if occ["exit_idx"] is not None and 0 <= occ["exit_idx"] < len(frames[occ["tf"]])
                    else None
                )
                occ["chart"] = None

            chart_nums = _pick_chart_numbers(occs, cap, inst["tfs"])
            figures_dir = inst_dir / "figures"
            made = 0
            for occ in occs:
                if occ["num"] not in chart_nums:
                    continue
                df = frames.get(occ["tf"])
                if df is None or occ["p1_idx"] is None:
                    continue
                fname = f"{int(occ['num']):04d}_{occ['tf']}.png"
                try:
                    _plot_occurrence(occ, df, figures_dir / fname, inst["label"])
                except Exception as exc:  # noqa: BLE001 - one bad chart must not abort
                    errors[f"chart {occ['num']}"] = f"{type(exc).__name__}: {exc}"
                    print(f"  chart #{occ['num']:04d} {occ['tf']} FAILED: {type(exc).__name__}: {exc}")
                    continue
                occ["chart"] = f"figures/{fname}"
                made += 1
            print(f"  charts: {made} of {len(occs)} occurrences (cap {cap})")

            doc = _instrument_html(
                inst, frames, by_tf, occs, errors, core_hash, generated_at, cap
            )
            _write(report_path, doc)
            entry["stats"] = _summary_stats(occs)
            entry["error"] = None
            print(f"  wrote {report_path.relative_to(_REPO_ROOT)} ({len(doc)//1024} KB)")
        except Exception as exc:  # noqa: BLE001 - one instrument must not abort the rest
            entry["error"] = f"{type(exc).__name__}: {exc}"
            entry["stats"] = _summary_stats([])
            err_doc = (
                f"<!DOCTYPE html><html><head><meta charset='utf-8'><title>{_esc(inst['key'])} error</title>"
                f"<style>{CSS}</style></head><body><h1>{_esc(inst['key'])} · report failed</h1>"
                f"<div class='warn'><b>{_esc(type(exc).__name__)}:</b> {_esc(exc)}"
                f"<pre class='small'>{_esc(traceback.format_exc())}</pre></div></body></html>"
            )
            _write(report_path, err_doc)
            print(f"  FAILED: {type(exc).__name__}: {exc}")
        entries.append(entry)

    index_doc = _index_html(entries, generated_at, core_hash)
    _write(ROOT / "index.html", index_doc)
    print(f"\nwrote {ROOT / 'index.html'} ({len(index_doc)//1024} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
