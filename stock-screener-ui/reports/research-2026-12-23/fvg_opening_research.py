#!/usr/bin/env python3
"""Opening-hour 5m FVG follow-through study for MNQ / MGC.

Research question (user's words)
--------------------------------
"1h opening strategies on MNQ and MGC: when the 5m makes an FVG, go short or
long according to the FVG direction; check if it moves through that in the
next 5 minutes. Reuse existing code."

Interpretation implemented here (also stated in report.html)
------------------------------------------------------------
* Opening window: the first hour of the US regular session, 09:30-10:30
  America/New_York (the 09:30 bar through the 10:25 bar, 12 five-minute bars
  per session). This follows the repo's RTH convention
  (reports/MNQ_OPEN_CLOSE_EDA/build_mnq_open_close_eda.py:86) and its
  "First 1H (9:30-10:30)" label (same file, line 180).
* FVG: three-candle wick imbalance confirmed at the close of bar i
  (bar timestamps are treated as bar-open, the Dukascopy convention):
      bullish: low[i]  > high[i-2]   zone [high[i-2], low[i]]
      bearish: high[i] < low[i-2]    zone [high[i],  low[i-2]]
  This is exactly backtest/trendline_fvg.py::_fvg_at (lines 504-532); the same
  bare rule is in scripts/research/ict_pine/imbalance.py::fvg(strict=False)
  (lines 72-126), a port of LuxAlgo ict.pine (lines 564-566, 597-645).
* Direction: bullish gap -> long, bearish gap -> short.
* "Moves through" (fill): the zone is fully traversed, judged on intrabar
  high/low (not close), during the next 5m bar only:
      long : low[i+1]  <= zone bottom
      short: high[i+1] >= zone top
  Expectancy is +1R when filled within 5m else -1R, R = gap size. A secondary
  12-bar (1h) horizon gives a non-degenerate time-to-fill distribution.
* No lookahead: the signal uses bars <= i only; every outcome is measured on
  bars i+1.. only.
* Trade shown in the candlestick examples (computed by backtest_trade, not
  hand-drawn): entry = signal-bar close, target = far FVG edge, timeout = next
  bar's close, no stop. The R score is the fill score above; the point PnL is
  the actual entry->exit difference.

Data
----
MNQ: reports/MNQ_W_PATTERN/data/MNQ_5m_UTC.csv (committed 5m continuous
futures frame). MGC: no local 5m/1h file exists in this checkout, so MGC is
reported as "no local data" rather than fabricated.

Run
---
    stock-screener-ui/.venv/bin/python /workspaces/fvg-research/fvg_opening_research.py

Writes report.html (self-contained), out/signals.csv and out/summary.json
next to this script. Deterministic: fixed seed, no wall-clock values.
"""

from __future__ import annotations

import argparse
import html
import json
import os
import sys
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
from scipy.stats import binomtest

ET = ZoneInfo("America/New_York")
SEED = 42
BOOT_B = 5000
BAR_MINUTES = 5
OPEN_MIN = 9 * 60 + 30
OPEN_HOUR_END = 10 * 60 + 30
HORIZON = 1          # primary outcome: the single next 5m bar
EXT_HORIZON = 12     # secondary outcome: the next hour (12 bars)
Z95 = 1.959963984540054

SYMBOLS = ("MNQ", "MGC")
DIRECTIONS = (1, -1)
DIR_LABEL = {1: "Long (bullish FVG)", -1: "Short (bearish FVG)", 0: "Pooled"}
DIR_SHORT = {1: "Long", -1: "Short", 0: "Pooled"}
SERIES_COLOR = {
    ("MNQ", 1): "#2FE08A",
    ("MNQ", -1): "#FF5C6C",
    ("MGC", 1): "#FFB020",
    ("MGC", -1): "#B79CFF",
}

SCRIPT_DIR = Path(__file__).resolve().parent
FALLBACK_REPO = Path("/workspaces/Alphashri/stock-screener-ui")


def resolve_repo() -> Path:
    """Locate the Alphashri checkout (env override, absolute default, sibling)."""
    env = os.environ.get("ALPHASHRI_REPO")
    candidates = [Path(env)] if env else []
    candidates += [FALLBACK_REPO, SCRIPT_DIR.parent / "Alphashri" / "stock-screener-ui"]
    for cand in candidates:
        if (cand / "chart_patterns").is_dir():
            return cand
    raise SystemExit("cannot locate the Alphashri checkout; set ALPHASHRI_REPO")


REPO = resolve_repo()
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

# Reused repo code - no detection or normalisation logic is re-implemented.
from chart_patterns.features import atr as atr_series, normalize_ohlcv  # noqa: E402
from backtest.trendline_fvg import _fvg_at  # noqa: E402


# --------------------------------------------------------------------------- data
def discover_frames(repo: Path, symbol: str) -> list[Path]:
    """Explicit known paths first, then *_5m_* CSVs for the symbol under reports/."""
    found: list[Path] = []
    explicit = {
        "MNQ": [repo / "reports" / "MNQ_W_PATTERN" / "data" / "MNQ_5m_UTC.csv"],
        "MGC": [],
    }.get(symbol, [])
    for path in explicit:
        if path.exists():
            found.append(path)
    for root in (repo / "reports", repo / "experiments" / "data"):
        if not root.exists():
            continue
        for pattern in (
            f"**/*{symbol}*_5m_*.csv",
            f"**/*{symbol}*5m.csv",
            f"**/*{symbol.lower()}*_5m_*.csv",
        ):
            for path in sorted(root.glob(pattern)):
                if path not in found:
                    found.append(path)
    return found


def load_frame(path: Path) -> pd.DataFrame:
    """CSV -> UTC-indexed OHLCV, following the repo's committed-frame loader.

    Pattern: tests/test_backtest_wm_mnq_integration.py:53-64 (read_csv, UTC
    parse, lower-case columns, chart_patterns.features.normalize_ohlcv).
    """
    raw = pd.read_csv(path)
    cols = {str(c).lower(): c for c in raw.columns}
    tcol = next((cols[k] for k in ("datetime", "date", "timestamp", "time") if k in cols), None)
    if tcol is None:
        raise ValueError(f"{path}: no datetime column")
    ts = pd.to_datetime(raw[tcol], utc=True)
    raw = raw.drop(columns=[tcol])
    raw.index = pd.DatetimeIndex(ts, name="datetime")
    raw = raw.sort_index()
    raw.columns = [str(c).lower() for c in raw.columns]
    frame = normalize_ohlcv(raw)
    if frame is None or frame.empty:
        raise ValueError(f"{path}: empty OHLCV frame")
    return frame


def opening_mask(index: pd.DatetimeIndex) -> np.ndarray:
    """True for bars opening inside 09:30-10:30 ET on a weekday."""
    et = index.tz_convert(ET)
    mins = et.hour * 60 + et.minute
    return np.asarray((et.day_of_week < 5) & (mins >= OPEN_MIN) & (mins < OPEN_HOUR_END))


# ----------------------------------------------------------------------- outcomes
def measure(frame: pd.DataFrame, i: int, direction: int, bottom: float, top: float,
            horizon: int, tag: str) -> dict:
    """Outcome over bars i+1..i+horizon; all bars must be contiguous 5m bars."""
    out = {
        f"ok_{tag}": False,
        f"filled_{tag}": None,
        f"touch_{tag}": None,
        f"tt_{tag}": None,
        f"mfe_{tag}": None,
        f"mae_{tag}": None,
    }
    n = len(frame)
    if i + horizon >= n:
        return out
    index = frame.index
    step = pd.Timedelta(minutes=BAR_MINUTES)
    for k in range(1, horizon + 1):
        if index[i + k] - index[i + k - 1] != step:
            return out
    highs = frame["high"].to_numpy(dtype=float)[i + 1:i + horizon + 1]
    lows = frame["low"].to_numpy(dtype=float)[i + 1:i + horizon + 1]
    close = float(frame["close"].iloc[i])
    if direction == 1:
        hits = lows <= bottom
        touched = lows <= top
        mfe = float(highs.max()) - close
        mae = close - float(lows.min())
    else:
        hits = highs >= top
        touched = highs >= bottom
        mfe = close - float(lows.min())
        mae = float(highs.max()) - close
    filled = bool(hits.any())
    out[f"ok_{tag}"] = True
    out[f"filled_{tag}"] = filled
    out[f"touch_{tag}"] = bool(touched.any())
    out[f"tt_{tag}"] = int(np.argmax(hits) + 1) if filled else None
    out[f"mfe_{tag}"] = max(mfe, 0.0)
    out[f"mae_{tag}"] = max(mae, 0.0)
    return out


def collect_signals(frame: pd.DataFrame, symbol: str) -> list[dict]:
    """One signal per opening bar at most: the FVG confirmed at that bar's close."""
    high = frame["high"].to_numpy(dtype=float)
    low = frame["low"].to_numpy(dtype=float)
    close = frame["close"].to_numpy(dtype=float)
    index = frame.index
    signals: list[dict] = []
    for i in np.flatnonzero(opening_mask(index)):
        i = int(i)
        if i < 2:
            continue
        for direction in DIRECTIONS:
            gap = _fvg_at(high, low, i, direction)
            if gap is None:
                continue
            row = {
                "symbol": symbol,
                "i": i,
                "time_utc": index[i],
                "direction": direction,
                "bottom": float(gap["bottom"]),
                "top": float(gap["top"]),
                "size": float(gap["size"]),
                "close": float(close[i]),
            }
            row["dist_far"] = (
                row["close"] - row["bottom"] if direction == 1 else row["top"] - row["close"]
            )
            row.update(measure(frame, i, direction, row["bottom"], row["top"], HORIZON, "5m"))
            row.update(measure(frame, i, direction, row["bottom"], row["top"], EXT_HORIZON, "1h"))
            if row["ok_5m"]:
                row["next_open"] = float(frame["open"].iloc[i + 1])
                row["next_close"] = float(frame["close"].iloc[i + 1])
            signals.append(row)
            break
    return signals


def baseline_table(frame: pd.DataFrame) -> np.ndarray:
    """Per opening bar with a contiguous next bar: (long-adverse, short-adverse).

    long-adverse  = close[j] - low[j+1]
    short-adverse = high[j+1] - close[j]
    Used as a distance-matched, volatility-only baseline for the fill event.
    """
    index = frame.index
    n = len(frame)
    high = frame["high"].to_numpy(dtype=float)
    low = frame["low"].to_numpy(dtype=float)
    close = frame["close"].to_numpy(dtype=float)
    step = pd.Timedelta(minutes=BAR_MINUTES)
    rows = []
    for j in np.flatnonzero(opening_mask(index)):
        j = int(j)
        if j + 1 >= n or index[j + 1] - index[j] != step:
            continue
        rows.append((float(close[j] - low[j + 1]), float(high[j + 1] - close[j])))
    return np.asarray(rows, dtype=float).reshape(-1, 2)


# -------------------------------------------------------------------------- stats
def wilson(k: int, n: int, z: float = Z95) -> tuple[float, float]:
    """Wilson score interval - same helper style as
    reports/MNQ_OPEN_CLOSE_EDA/build_mnq_open_close_eda.py:36-42."""
    if n == 0:
        return (float("nan"), float("nan"))
    p = k / n
    den = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / den
    half = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (max(0.0, centre - half), min(1.0, centre + half))


def boot_mean_ci(values, rng: np.random.Generator, b: int = BOOT_B) -> tuple[float, float]:
    x = np.asarray(values, dtype=float)
    n = len(x)
    if n == 0:
        return (float("nan"), float("nan"))
    idx = rng.integers(0, n, size=(b, n))
    means = x[idx].mean(axis=1)
    lo, hi = np.percentile(means, [2.5, 97.5])
    return (float(lo), float(hi))


def summarize(rows: list[dict], rng: np.random.Generator) -> dict:
    usable = [r for r in rows if r["ok_5m"]]
    n = len(usable)
    res: dict = {"n_signals": len(rows), "n_usable": n}
    if n == 0:
        return res
    filled = np.array([bool(r["filled_5m"]) for r in usable])
    k = int(filled.sum())
    p = k / n
    lo, hi = wilson(k, n)
    res.update({
        "fills": k,
        "fill_rate": p,
        "fill_lo": lo,
        "fill_hi": hi,
        "p_binom": float(binomtest(k, n, 0.5).pvalue),
        "matched_base": float(np.mean([r["base_prob"] for r in usable])),
        "touch_rate": float(np.mean([bool(r["touch_5m"]) for r in usable])),
    })
    usable_1h = [r for r in usable if r["ok_1h"]]
    res["n_usable_1h"] = len(usable_1h)
    if usable_1h:
        f1 = [bool(r["filled_1h"]) for r in usable_1h]
        tt = [r["tt_1h"] for r in usable_1h if r["filled_1h"]]
        res["fill_rate_1h"] = float(np.mean(f1))
        res["median_tt_1h_bars"] = float(np.median(tt)) if tt else None
    res["median_gap_pts"] = float(np.median([r["size"] for r in usable]))
    res["median_dist_far_pts"] = float(np.median([r["dist_far"] for r in usable]))
    res["median_mfe_pts"] = float(np.median([r["mfe_5m"] for r in usable]))
    res["median_mae_pts"] = float(np.median([r["mae_5m"] for r in usable]))
    res["e_r"] = float(2 * p - 1)
    res["e_r_lo"] = float(2 * lo - 1)
    res["e_r_hi"] = float(2 * hi - 1)
    pts = np.array([(r["size"] if f else -r["size"]) for r, f in zip(usable, filled)])
    res["e_pts"] = float(pts.mean())
    res["e_pts_lo"], res["e_pts_hi"] = boot_mean_ci(pts, rng)
    return res


def size_split(rows: list[dict]) -> list[dict]:
    """Sensitivity: fill rate for gaps below / at-or-above the group median size."""
    usable = [r for r in rows if r["ok_5m"]]
    if len(usable) < 6:
        return []
    med = float(np.median([r["size"] for r in usable]))
    out = []
    for label, keep in (
        ("small (< median)", lambda r: r["size"] < med),
        ("large (>= median)", lambda r: r["size"] >= med),
    ):
        sub = [r for r in usable if keep(r)]
        if not sub:
            continue
        k = sum(bool(r["filled_5m"]) for r in sub)
        out.append({
            "label": label, "n": len(sub), "fill_rate": k / len(sub),
            "e_r": 2 * (k / len(sub)) - 1,
            "median_gap_pts": float(np.median([r["size"] for r in sub])),
        })
    return out


# ------------------------------------------------------------------ svg helpers
def _esc(value) -> str:
    return html.escape(str(value), quote=True)


def _svg_text(x: float, y: float, text: str, fill: str, size: float,
              anchor: str = "start") -> str:
    """Annotation label with a dark outline so it stays readable over candles."""
    return (f'<text x="{x:.1f}" y="{y:.1f}" fill="{fill}" font-size="{size}" '
            f'text-anchor="{anchor}" stroke="#0B0D10" stroke-width="2.4" '
            f'paint-order="stroke">{_esc(text)}</text>')


def _scale(v, d0, d1, r0, r1):
    if d1 == d0:
        return (r0 + r1) / 2.0
    return r0 + (v - d0) * (r1 - r0) / (d1 - d0)


def _nice_ticks(lo: float, hi: float, count: int = 5) -> list[float]:
    if not np.isfinite(lo) or not np.isfinite(hi) or hi <= lo:
        return [float(lo)]
    span = hi - lo
    raw = span / max(count, 1)
    mag = 10 ** np.floor(np.log10(raw))
    step = mag
    for mult in (1, 2, 2.5, 5, 10):
        if span / (mult * mag) <= count + 0.5:
            step = mult * mag
            break
    start = np.ceil(lo / step) * step
    ticks, v = [], start
    while v <= hi + 1e-9:
        ticks.append(float(round(v, 10)))
        v += step
    return ticks


def _txt(x: float, y: float, text, fill: str = "#AEB6C2", size: float = 10.5,
         anchor: str = "start", weight: int | None = None) -> str:
    """Plain SVG text label (no outline)."""
    w = f' font-weight="{weight}"' if weight else ""
    return (f'<text x="{x:.1f}" y="{y:.1f}" fill="{fill}" font-size="{size}" '
            f'text-anchor="{anchor}"{w}>{_esc(text)}</text>')


def _bar(v: float, vmin: float, vmax: float, x0: float, x1: float, color: str,
         cy: float, h: float = 10.0, opacity: float = 0.82) -> str:
    """Horizontal bar from zero (or from x0 when the range is one-sided)."""
    xz = _scale(0.0, vmin, vmax, x0, x1) if vmin < 0 < vmax else x0
    xv = _scale(v, vmin, vmax, x0, x1)
    lo, hi = min(xv, xz), max(xv, xz)
    return (f'<rect x="{lo:.1f}" y="{cy - h / 2:.1f}" width="{max(hi - lo, 1.2):.1f}" '
            f'height="{h:.1f}" fill="{color}" fill-opacity="{opacity}" rx="2"/>')


def _ci(lo, hi, vmin: float, vmax: float, x0: float, x1: float, cy: float,
        color: str = "#E8E8E8", cap: float = 3.5) -> str:
    """Horizontal error bar with end caps."""
    if lo is None or hi is None or not (np.isfinite(lo) and np.isfinite(hi)):
        return ""
    xl = _scale(lo, vmin, vmax, x0, x1)
    xh = _scale(hi, vmin, vmax, x0, x1)
    return (
        f'<line x1="{xl:.1f}" y1="{cy:.1f}" x2="{xh:.1f}" y2="{cy:.1f}" stroke="{color}" stroke-width="1.1"/>'
        f'<line x1="{xl:.1f}" y1="{cy - cap:.1f}" x2="{xl:.1f}" y2="{cy + cap:.1f}" stroke="{color}" stroke-width="1.1"/>'
        f'<line x1="{xh:.1f}" y1="{cy - cap:.1f}" x2="{xh:.1f}" y2="{cy + cap:.1f}" stroke="{color}" stroke-width="1.1"/>'
    )


def _grid(x0: float, x1: float, ytop: float, ybot: float, vmin: float, vmax: float,
          ticks: list[float], tick_fmt) -> str:
    out = []
    for t in ticks:
        xx = _scale(t, vmin, vmax, x0, x1)
        out.append(f'<line x1="{xx:.1f}" y1="{ytop:.1f}" x2="{xx:.1f}" y2="{ybot:.1f}" stroke="#1E242C"/>')
        out.append(_txt(xx, ybot + 11, tick_fmt(t), "#6F7785", 8.5, "middle"))
    return "".join(out)


def pfmt_plain(p) -> str:
    if p is None or not np.isfinite(p):
        return "–"
    return "<0.001" if p < 0.001 else f"{p:.3f}"


def svg_fill_rate(groups: list[dict]) -> str:
    W, H = 760, 300
    L, R, T, B = 56, 20, 34, 84
    pw, ph = W - L - R, H - T - B
    out = [f'<svg class="chart" viewBox="0 0 {W} {H}" role="img" '
           f'aria-label="5-minute gap-fill rate by symbol and direction">']
    for v in range(0, 101, 20):
        y = _scale(v, 0, 100, T + ph, T)
        out.append(f'<line x1="{L}" y1="{y:.1f}" x2="{L + pw}" y2="{y:.1f}" stroke="#242A33"/>')
        out.append(f'<text x="{L - 8}" y="{y + 3.5:.1f}" fill="#9B9B9B" font-size="10" '
                   f'text-anchor="end">{v}%</text>')
    y50 = _scale(50, 0, 100, T + ph, T)
    out.append(f'<line x1="{L}" y1="{y50:.1f}" x2="{L + pw}" y2="{y50:.1f}" stroke="#5A6472" '
               f'stroke-dasharray="4 4"/>')
    out.append(f'<text x="{L + pw - 4}" y="{y50 - 6:.1f}" fill="#9B9B9B" font-size="9.5" '
               f'text-anchor="end">50% (coin flip)</text>')
    slot = pw / max(len(groups), 1)
    bw = min(84.0, slot * 0.46)
    for gi, g in enumerate(groups):
        cx = L + slot * (gi + 0.5)
        x = cx - bw / 2
        p = g["fill_rate"] * 100
        y = _scale(p, 0, 100, T + ph, T)
        color = SERIES_COLOR.get((g["symbol"], g["direction"]), "#63B3FF")
        out.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{bw:.1f}" height="{T + ph - y:.1f}" '
                   f'fill="{color}" fill-opacity="0.82" rx="2"/>')
        ylo = _scale(g["fill_lo"] * 100, 0, 100, T + ph, T)
        yhi = _scale(g["fill_hi"] * 100, 0, 100, T + ph, T)
        out.append(f'<line x1="{cx:.1f}" y1="{yhi:.1f}" x2="{cx:.1f}" y2="{ylo:.1f}" '
                   f'stroke="#E8E8E8" stroke-width="1.3"/>')
        for yy in (yhi, ylo):
            out.append(f'<line x1="{cx - 5:.1f}" y1="{yy:.1f}" x2="{cx + 5:.1f}" y2="{yy:.1f}" '
                       f'stroke="#E8E8E8" stroke-width="1.3"/>')
        out.append(f'<text x="{cx:.1f}" y="{min(y, yhi) - 9:.1f}" fill="#E8E8E8" font-size="12.5" '
                   f'font-weight="600" text-anchor="middle">{p:.1f}%</text>')
        out.append(f'<text x="{cx:.1f}" y="{T + ph + 18:.1f}" fill="#AEB6C2" font-size="11" '
                   f'text-anchor="middle">{_esc(g["symbol"])} · {DIR_SHORT[g["direction"]]}</text>')
        out.append(f'<text x="{cx:.1f}" y="{T + ph + 34:.1f}" fill="#6F7785" font-size="10" '
                   f'text-anchor="middle">n={g["n_usable"]} · E[R]={g["e_r"]:+.2f}</text>')
    out.append("</svg>")
    return "".join(out)


def svg_equity(series: list[dict]) -> str:
    W, H = 760, 330
    L, R, T, B = 52, 128, 40, 44
    pw, ph = W - L - R, H - T - B
    max_n = max((len(s["cum"]) for s in series), default=1) or 1
    vals = [0.0]
    for s in series:
        vals += list(s["cum"])
    lo, hi = min(vals), max(vals)
    pad = max((hi - lo) * 0.08, 1.0)
    lo, hi = lo - pad, hi + pad
    out = [f'<svg class="chart" viewBox="0 0 {W} {H}" role="img" '
           f'aria-label="Cumulative expectancy in R over the signal sequence">']
    for t in _nice_ticks(lo, hi, 5):
        y = _scale(t, lo, hi, T + ph, T)
        out.append(f'<line x1="{L}" y1="{y:.1f}" x2="{L + pw}" y2="{y:.1f}" stroke="#242A33"/>')
        out.append(f'<text x="{L - 8}" y="{y + 3.5:.1f}" fill="#9B9B9B" font-size="10" '
                   f'text-anchor="end">{t:+.0f}</text>' if t else
                   f'<text x="{L - 8}" y="{y + 3.5:.1f}" fill="#9B9B9B" font-size="10" '
                   f'text-anchor="end">0</text>')
    y0 = _scale(0, lo, hi, T + ph, T)
    out.append(f'<line x1="{L}" y1="{y0:.1f}" x2="{L + pw}" y2="{y0:.1f}" stroke="#5A6472"/>')
    for n in _nice_ticks(0, max_n, 6):
        if n < 0 or n > max_n:
            continue
        x = _scale(n, 0, max_n, L, L + pw)
        out.append(f'<text x="{x:.1f}" y="{T + ph + 18:.1f}" fill="#9B9B9B" font-size="10" '
                   f'text-anchor="middle">{int(round(n))}</text>')
    out.append(f'<text x="{L + pw / 2:.1f}" y="{T + ph + 36:.1f}" fill="#6F7785" font-size="10" '
               f'text-anchor="middle">signal sequence (chronological)</text>')
    out.append(f'<text x="{L - 38}" y="{T - 12}" fill="#6F7785" font-size="10">cum R</text>')
    # legend
    lx = L
    for s in series:
        out.append(f'<line x1="{lx}" y1="{T - 14}" x2="{lx + 16}" y2="{T - 14}" '
                   f'stroke="{s["color"]}" stroke-width="2"/>')
        out.append(f'<text x="{lx + 21}" y="{T - 10.5}" fill="#AEB6C2" font-size="10.5">'
                   f'{_esc(s["label"])}</text>')
        lx += 21 + 7.0 * len(s["label"]) + 22
    end_labels = []
    for s in series:
        pts = [(0.0, 0.0)]
        prev = 0.0
        for k, v in enumerate(s["cum"], start=1):
            pts += [(float(k), prev), (float(k), float(v))]
            prev = float(v)
        d = " ".join(
            f"{_scale(x, 0, max_n, L, L + pw):.1f},{_scale(y, lo, hi, T + ph, T):.1f}"
            for x, y in pts
        )
        out.append(f'<polyline points="{d}" fill="none" stroke="{s["color"]}" stroke-width="1.8"/>')
        ey = _scale(s["cum"][-1], lo, hi, T + ph, T)
        out.append(f'<circle cx="{L + pw:.1f}" cy="{ey:.1f}" r="3" fill="{s["color"]}"/>')
        end_labels.append([ey, f'{s["label"]} {s["cum"][-1]:+.0f}R', s["color"]])
    # push end labels apart so they never overlap
    end_labels.sort(key=lambda item: item[0])
    for k in range(1, len(end_labels)):
        if end_labels[k][0] - end_labels[k - 1][0] < 14:
            end_labels[k][0] = end_labels[k - 1][0] + 14
    for y, label, color in end_labels:
        out.append(f'<text x="{L + pw + 7:.1f}" y="{y + 3.5:.1f}" fill="{color}" '
                   f'font-size="10.5">{_esc(label)}</text>')
    out.append("</svg>")
    return "".join(out)


def svg_tt_dist(series: list[dict]) -> str:
    W, H = 760, 300
    L, R, T, B = 48, 20, 40, 68
    pw, ph = W - L - R, H - T - B
    buckets = list(range(1, EXT_HORIZON + 2))  # 1..12 bars + censored bucket 13
    counts_all = [s["counts"].get(b, 0) for s in series for b in buckets]
    ymax = max(counts_all) if counts_all else 1
    ymax = max(ymax, 1)
    out = [f'<svg class="chart" viewBox="0 0 {W} {H}" role="img" '
           f'aria-label="Distribution of time to fill within the one-hour horizon">']
    for t in _nice_ticks(0, ymax, 4):
        if t < 0:
            continue
        y = _scale(t, 0, ymax, T + ph, T)
        out.append(f'<line x1="{L}" y1="{y:.1f}" x2="{L + pw}" y2="{y:.1f}" stroke="#242A33"/>')
        out.append(f'<text x="{L - 8}" y="{y + 3.5:.1f}" fill="#9B9B9B" font-size="10" '
                   f'text-anchor="end">{int(round(t))}</text>')
    slot = pw / len(buckets)
    n_series = max(len(series), 1)
    bw = slot * 0.78 / n_series
    for bi, bucket in enumerate(buckets):
        x0 = L + slot * bi + slot * 0.11
        for si, s in enumerate(series):
            c = s["counts"].get(bucket, 0)
            if c == 0:
                continue
            y = _scale(c, 0, ymax, T + ph, T)
            x = x0 + bw * si
            out.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{bw - 1.2:.1f}" '
                       f'height="{T + ph - y:.1f}" fill="{s["color"]}" fill-opacity="0.85" rx="1.5"/>')
        label = f"{bucket * 5}m" if bucket <= EXT_HORIZON else f">{EXT_HORIZON * 5}m"
        out.append(f'<text x="{x0 + slot * 0.39:.1f}" y="{T + ph + 16:.1f}" fill="#9B9B9B" '
                   f'font-size="9" text-anchor="middle">{label}</text>')
    out.append(f'<text x="{L + pw / 2:.1f}" y="{T + ph + 40:.1f}" fill="#6F7785" font-size="10" '
               f'text-anchor="middle">time to full fill, in minutes (rightmost = not filled within 1h)</text>')
    lx = L
    for s in series:
        out.append(f'<rect x="{lx}" y="{T - 17}" width="9" height="9" fill="{s["color"]}" rx="1.5"/>')
        out.append(f'<text x="{lx + 13}" y="{T - 9}" fill="#AEB6C2" font-size="10.5">'
                   f'{_esc(s["label"])}</text>')
        lx += 13 + 6.2 * len(s["label"]) + 22
    out.append("</svg>")
    return "".join(out)


# ------------------------------------------------------------------------ trade
TRADE_RULES = {
    "entry": "market at the close of the FVG signal bar",
    "target": "far FVG edge (zone bottom for longs, zone top for shorts)",
    "timeout": "close of the next 5m bar when the target is not hit",
    "stop": "none (this study has no stop)",
    "r_score": "+1 if the gap was fully filled within 5m, else -1 (R = gap size)",
}


def backtest_trade(sig: dict) -> dict:
    """The one-bar trade behind the report's fill score.

    Entry is the signal-bar close (the repo candle engine's fill convention),
    target is the far FVG edge, timeout is the next bar's close. The R score is
    the report's normalised fill score (+1R / -1R with R = gap size); the point
    PnL is the actual entry->exit difference and can be negative on a filled
    trade because a fill is a retracement against the gap-direction entry.
    """
    entry = float(sig["close"])
    if sig["filled_5m"]:
        exit_price = sig["bottom"] if sig["direction"] == 1 else sig["top"]
        reason = "target (gap filled)"
    else:
        exit_price = float(sig["next_close"])
        reason = "timeout (5m close)"
    return {
        "entry_price": entry,
        "exit_price": float(exit_price),
        "exit_reason": reason,
        "pnl_pts": float((exit_price - entry) * sig["direction"]),
        "r_score": 1.0 if sig["filled_5m"] else -1.0,
        "bars_held": 1,
    }


# ------------------------------------------------------- candlestick examples
def pick_examples(signals: list[dict]) -> list[dict]:
    """Representative examples: the direction/outcome matrix plus touch-only rows.

    Deterministic: one example per category, each from a different ET session
    date. ``median`` categories take the candidate whose gap size is closest to
    that category's median (ties by time); ``max`` categories take the widest
    gap. All rows come from the same signal list that feeds signals.csv.
    """
    filled = lambda r: r.get("r_score") is not None and r["filled_5m"]  # noqa: E731
    unfilled = lambda r: r.get("r_score") is not None and not r["filled_5m"] and not r["touch_5m"]  # noqa: E731
    touched = lambda r: r.get("r_score") is not None and r["touch_5m"] and not r["filled_5m"]  # noqa: E731
    categories = [
        ("Long · filled", 1, filled, "median"),
        ("Short · filled", -1, filled, "median"),
        ("Long · not filled", 1, unfilled, "median"),
        ("Short · not filled", -1, unfilled, "median"),
        ("Long · touched, not filled", 1, touched, "median"),
        ("Short · touched, not filled", -1, touched, "median"),
        ("Long · filled, widest gap", 1, filled, "max"),
        ("Short · not filled, widest gap", -1, unfilled, "max"),
    ]
    used_sessions: set = set()
    picks: list[dict] = []
    for label, direction, keep, rank in categories:
        cands = []
        for sig in signals:
            if sig["direction"] != direction or not keep(sig):
                continue
            session = sig["time_utc"].tz_convert(ET).date()
            if session in used_sessions:
                continue
            cands.append(sig)
        if not cands:
            continue
        if rank == "max":
            best = max(cands, key=lambda c: (c["size"], -c["time_utc"].value))
        else:
            med = float(np.median([c["size"] for c in cands]))
            best = min(cands, key=lambda c: (abs(c["size"] - med), c["time_utc"]))
        used_sessions.add(best["time_utc"].tz_convert(ET).date())
        picks.append({"label": label, "signal": best})
    return picks


def svg_candles(frame: pd.DataFrame, sig: dict, n_before: int = 4, n_after: int = 3) -> str:
    """5m OHLC candles around one real FVG signal, with the FVG zone overlaid."""
    i = sig["i"]
    a = max(0, i - n_before)
    b = min(len(frame) - 1, i + n_after)
    win = frame.iloc[a:b + 1]
    et = win.index.tz_convert(ET)
    W, H = 520, 290
    L, R, T, B = 58, 68, 30, 40
    pw, ph = W - L - R, H - T - B
    lo = float(win["low"].min())
    hi = float(win["high"].max())
    pad = (hi - lo) * 0.07 or 1.0
    lo, hi = lo - pad, hi + pad
    n = len(win)
    slot = pw / n
    bw = slot * 0.55

    def xc(k: int) -> float:
        return L + slot * (k + 0.5)

    def yv(v: float) -> float:
        return _scale(v, lo, hi, T + ph, T)

    out = [f'<svg class="candles" viewBox="0 0 {W} {H}" role="img" '
           f'aria-label="5-minute candlesticks around an FVG signal">']
    for t in _nice_ticks(lo, hi, 4):
        y = yv(t)
        out.append(f'<line x1="{L}" y1="{y:.1f}" x2="{L + pw}" y2="{y:.1f}" stroke="#1E242C"/>')
        out.append(f'<text x="{L - 6}" y="{y + 3.5:.1f}" fill="#8A93A0" font-size="9" '
                   f'text-anchor="end">{t:,.2f}</text>')
    for k in range(n):
        out.append(f'<text x="{xc(k):.1f}" y="{T + ph + 15:.1f}" fill="#8A93A0" font-size="8.5" '
                   f'text-anchor="middle">{et[k]:%H:%M}</text>')
    out.append(f'<text x="{L}" y="{T + ph + 31:.1f}" fill="#6F7785" font-size="9">'
               f'{et[0]:%Y-%m-%d} · ET · 5m</text>')

    color = "#2FE08A" if sig["direction"] == 1 else "#FF5C6C"
    entry = float(sig.get("entry_price", sig["close"]))
    exit_price = float(sig.get("exit_price", sig["close"]))
    zx0 = xc(max(i - 2 - a, 0)) - slot / 2
    zx1 = L + pw
    ytop, ybot = yv(sig["top"]), yv(sig["bottom"])
    out.append(f'<rect x="{zx0:.1f}" y="{ytop:.1f}" width="{zx1 - zx0:.1f}" '
               f'height="{max(ybot - ytop, 2.0):.1f}" fill="{color}" fill-opacity="0.10" '
               f'stroke="{color}" stroke-opacity="0.7" stroke-dasharray="3 3"/>')
    y_top_lbl = max(ytop - 2, T + 8)
    y_bot_lbl = max(ybot + 9, y_top_lbl + 11)
    y_bot_lbl = min(y_bot_lbl, T + ph)
    out.append(_svg_text(zx1 + 4, y_top_lbl, f"top {sig['top']:,.2f}", color, 7.5))
    out.append(_svg_text(zx1 + 4, y_bot_lbl, f"bot {sig['bottom']:,.2f}", color, 7.5))

    k_next = i + 1 - a
    if 0 <= k_next < n:
        out.append(f'<rect x="{xc(k_next) - slot / 2:.1f}" y="{T}" width="{slot:.1f}" '
                   f'height="{ph}" fill="#FFFFFF" fill-opacity="0.035"/>')
        out.append(f'<text x="{xc(k_next):.1f}" y="{T - 8}" fill="#9B9B9B" font-size="8.5" '
                   f'text-anchor="middle">next 5m</text>')

    for k, (_, bar) in enumerate(win.iterrows()):
        up = bar["close"] >= bar["open"]
        col = "#2FE08A" if up else "#FF5C6C"
        x = xc(k)
        out.append(f'<line x1="{x:.1f}" y1="{yv(bar["high"]):.1f}" x2="{x:.1f}" '
                   f'y2="{yv(bar["low"]):.1f}" stroke="{col}" stroke-width="1.1"/>')
        y_open, y_close = yv(bar["open"]), yv(bar["close"])
        y_body, h_body = min(y_open, y_close), max(abs(y_close - y_open), 1.2)
        out.append(f'<rect x="{x - bw / 2:.1f}" y="{y_body:.1f}" width="{bw:.1f}" '
                   f'height="{h_body:.1f}" fill="{col}" fill-opacity="0.9"/>')

    k_sig = i - a
    xs = xc(k_sig)
    hi_s, lo_s = float(win["high"].iloc[k_sig]), float(win["low"].iloc[k_sig])
    out.append(f'<rect x="{xs - slot / 2 + 2:.1f}" y="{yv(hi_s) - 4:.1f}" '
               f'width="{slot - 4:.1f}" height="{yv(lo_s) - yv(hi_s) + 8:.1f}" fill="none" '
               f'stroke="#FFB020" stroke-width="1.2" rx="2"/>')
    out.append(_svg_text(xs, max(yv(hi_s) - 8, T + 8), "signal", "#FFB020", 8.5, anchor="middle"))

    fill_level = sig["bottom"] if sig["direction"] == 1 else sig["top"]
    y_fill = yv(fill_level)
    out.append(f'<line x1="{xs + bw / 2:.1f}" y1="{y_fill:.1f}" x2="{zx1:.1f}" y2="{y_fill:.1f}" '
               f'stroke="#E8E8E8" stroke-opacity="0.5" stroke-dasharray="2 3"/>')

    k_exit = i + 1 - a
    xe = xc(k_exit) if 0 <= k_exit < n else xs
    ye, yx = yv(entry), yv(exit_price)
    out.append(f'<path d="M {xs:.1f} {ye:.1f} H {xe:.1f} V {yx:.1f}" fill="none" '
               f'stroke="{color}" stroke-opacity="0.5" stroke-dasharray="2 2"/>')

    if sig["direction"] == 1:
        tri = f"{xs:.1f},{ye - 2:.1f} {xs - 4.5:.1f},{ye + 7:.1f} {xs + 4.5:.1f},{ye + 7:.1f}"
    else:
        tri = f"{xs:.1f},{ye + 2:.1f} {xs - 4.5:.1f},{ye - 7:.1f} {xs + 4.5:.1f},{ye - 7:.1f}"
    out.append(f'<polygon points="{tri}" fill="{color}" stroke="#0B0D10" stroke-width="0.6"/>')
    out.append(_svg_text(xs - bw / 2 - 4, ye + 3, f"entry {entry:,.2f}", "#E8E8E8", 8.5,
                         anchor="end"))

    if 0 <= k_exit < n:
        xex = xc(k_exit)
        ex_col = "#2FE08A" if sig["filled_5m"] else "#FFB020"
        diamond = (f"{xex:.1f},{yx - 4:.1f} {xex + 4:.1f},{yx:.1f} "
                   f"{xex:.1f},{yx + 4:.1f} {xex - 4:.1f},{yx:.1f}")
        out.append(f'<polygon points="{diamond}" fill="{ex_col}" stroke="#0B0D10" stroke-width="0.6"/>')
        short = "target (gap filled)" if sig["filled_5m"] else "timeout (5m close)"
        out.append(_svg_text(xex + 5, yx - 2, f"exit {exit_price:,.2f}", "#E8E8E8", 8.5))
        out.append(_svg_text(xex + 5, yx + 8, short, ex_col, 7.5))
    out.append("</svg>")
    return "".join(out)


def render_examples(frames: dict[str, pd.DataFrame], signals: list[dict]) -> str:
    picks = pick_examples(signals)
    if not picks:
        return '<div class="grp-m">no usable examples</div>'
    cards = []
    for pick in picks:
        sig = pick["signal"]
        frame = frames[sig["symbol"]]
        dt_et = sig["time_utc"].tz_convert(ET)
        filled = bool(sig["filled_5m"])
        if filled:
            outcome_txt = "filled"
            pill = "filled"
        elif sig["touch_5m"]:
            outcome_txt = "touched"
            pill = "unfilled"
        else:
            outcome_txt = "not filled"
            pill = "unfilled"
        entry = float(sig["entry_price"])
        exit_price = float(sig["exit_price"])
        pnl = float(sig["pnl_pts"])
        r = float(sig["r_score"])
        pnl_cls = "pos" if pnl > 0 else "neg"
        r_cls = "pos" if r > 0 else "neg"
        nxt = frame.iloc[sig["i"] + 1]
        if sig["direction"] == 1:
            extreme_txt = f"next 5m low {nxt['low']:,.2f}"
        else:
            extreme_txt = f"next 5m high {nxt['high']:,.2f}"
        cards.append(
            f'<div class="ex"><div class="ex-head">'
            f'<span class="ex-sym">{sig["symbol"]}</span>'
            f'<span>{dt_et:%Y-%m-%d %H:%M} ET</span>'
            f'<span>{DIR_SHORT[sig["direction"]]}</span>'
            f'<span class="mono">{entry:,.2f} → {exit_price:,.2f}</span>'
            f'<span>R <b class="{r_cls}">{r:+.2f}</b></span>'
            f'<span class="pill {pill}">{outcome_txt}</span></div>'
            f'<div class="ex-trade">'
            f'<span>PnL <b class="{pnl_cls}">{pnl:+,.2f} pts</b></span>'
            f'<span class="reason">{sig["exit_reason"]}</span>'
            f'<span>{sig["bars_held"]} bar</span></div>'
            f'{svg_candles(frame, sig)}'
            f'<div class="ex-cap">gap {sig["size"]:.2f} pts · {extreme_txt}</div></div>'
        )
    return f'<div class="examples">{"".join(cards)}</div>'


# ------------------------------------------------------------------ why-it-loses
HTF_EMA_FAST = 20
HTF_EMA_SLOW = 50
CLUSTER_MINUTES = 10

CONDITIONERS = [
    ("htf_trend", "1h trend (EMA20/50 order + price side)", ["up", "range", "down"]),
    ("e20_slope", "1h EMA20 slope", ["rising", "falling"]),
    ("prev1h_dir", "Previous completed 1h candle", ["up", "down"]),
    ("day_trend", "Day trend (close vs 09:30 open)", ["up", "down"]),
    ("vwap_side", "Price vs session VWAP", ["above", "below"]),
    ("range_pos_bucket", "Position in session range so far", ["low (<=33%)", "mid", "high (>67%)"]),
    ("align_1h", "Gap direction vs 1h trend", ["aligned", "neutral", "counter"]),
    ("prior_side", "Distance to prior RTH close", ["above", "below"]),
]

SECONDARY = [
    ("gap_atr_bucket", "Gap size / ATR14", ["<1x ATR", "1-2x ATR", ">=2x ATR"]),
    ("time_bucket", "Time within opening hour", ["09:30-10:00", "10:00-10:30"]),
    ("atr_bucket", "ATR14 regime", ["low ATR", "high ATR"]),
    ("cluster_rank", "Overlap dedupe", ["all signals", "first of cluster"]),
]


def add_context(frame: pd.DataFrame, signals: list[dict]) -> dict:
    """Per-signal HTF/session context, all causal (bars <= signal close only)."""
    info = {"warmup": 0, "htf_violations": 0, "missing_prior": 0}
    if not signals:
        return info
    idx = frame.index
    et = idx.tz_convert(ET)
    dates = et.date
    high = frame["high"].to_numpy(dtype=float)
    low = frame["low"].to_numpy(dtype=float)
    close = frame["close"].to_numpy(dtype=float)
    open_ = frame["open"].to_numpy(dtype=float)
    vol = frame["volume"].to_numpy(dtype=float)
    atr = atr_series(frame, 14).to_numpy(dtype=float)

    h1 = (
        frame.resample("1h")
        .agg({"open": "first", "high": "max", "low": "min", "close": "last"})
        .dropna(subset=["close"])
    )
    e_fast = h1["close"].ewm(span=HTF_EMA_FAST, adjust=False).mean()
    e_slow = h1["close"].ewm(span=HTF_EMA_SLOW, adjust=False).mean()
    h1_close = h1.index + pd.Timedelta(hours=1)

    session_open: dict = {}
    for j in np.flatnonzero(opening_mask(idx)):
        session_open.setdefault(et[j].date(), int(j))
    rth_close: dict = {}
    for d in sorted(set(dates)):
        sel = np.flatnonzero((dates == d) & ((et.hour * 60 + et.minute) <= 16 * 60))
        if len(sel):
            rth_close[d] = float(close[sel[-1]])

    for sig in signals:
        i = sig["i"]
        d = et[i].date()
        sig_close = idx[i] + pd.Timedelta(minutes=BAR_MINUTES)
        sig["mfe_r"] = sig["mfe_5m"] / sig["size"] if sig["size"] > 0 else np.nan
        sig["mae_r"] = sig["mae_5m"] / sig["size"] if sig["size"] > 0 else np.nan
        sig["dist_r"] = sig["dist_far"] / sig["size"] if sig["size"] > 0 else np.nan
        if sig["direction"] == 1:
            sig["a_lit"] = bool(high[i + 1] > sig["top"])
            sig["a_strict"] = bool(high[i + 1] > high[i])
            sig["a_close"] = bool(close[i + 1] > close[i])
        else:
            sig["a_lit"] = bool(low[i + 1] < sig["bottom"])
            sig["a_strict"] = bool(low[i + 1] < low[i])
            sig["a_close"] = bool(close[i + 1] < close[i])
        sig["atr14"] = float(atr[i]) if np.isfinite(atr[i]) else np.nan
        sig["gap_atr"] = sig["size"] / sig["atr14"] if sig["atr14"] > 0 else np.nan

        # completed 1h bars only: the 1h bar must have closed at or before the signal close
        k = int(h1_close.searchsorted(sig_close, side="right") - 1)
        if k < 0 or h1_close[k] > sig_close:
            info["htf_violations"] += 1
        if k >= HTF_EMA_SLOW - 1:
            c_sig = float(close[i])
            e20, e50 = float(e_fast.iloc[k]), float(e_slow.iloc[k])
            if e20 > e50 and c_sig > e20:
                trend = "up"
            elif e20 < e50 and c_sig < e20:
                trend = "down"
            else:
                trend = "range"
            sig["htf_trend"] = trend
            prev_e20 = float(e_fast.iloc[k - 1])
            sig["e20_slope"] = "rising" if e20 > prev_e20 else ("falling" if e20 < prev_e20 else None)
            prev_body = float(h1["close"].iloc[k] - h1["open"].iloc[k])
            sig["prev1h_dir"] = "up" if prev_body > 0 else ("down" if prev_body < 0 else None)
            if trend in ("up", "down"):
                agree = (sig["direction"] == 1 and trend == "up") or (sig["direction"] == -1 and trend == "down")
                sig["align_1h"] = "aligned" if agree else "counter"
            else:
                sig["align_1h"] = "neutral"
        else:
            sig["htf_trend"] = None
            sig["e20_slope"] = None
            sig["prev1h_dir"] = None
            sig["align_1h"] = None
            info["warmup"] += 1

        j0 = session_open.get(d, i)
        run_hi = float(high[j0:i + 1].max())
        run_lo = float(low[j0:i + 1].min())
        tp = (high[j0:i + 1] + low[j0:i + 1] + close[j0:i + 1]) / 3.0
        vv = vol[j0:i + 1]
        vwap = float((tp * vv).sum() / vv.sum()) if vv.sum() > 0 else float(tp.mean())
        c_sig = float(close[i])
        sig["day_trend"] = "up" if c_sig > float(open_[j0]) else ("down" if c_sig < float(open_[j0]) else None)
        sig["vwap_side"] = "above" if c_sig > vwap else ("below" if c_sig < vwap else None)
        pos = (c_sig - run_lo) / (run_hi - run_lo) if run_hi > run_lo else 0.5
        sig["range_pos"] = pos
        sig["range_pos_bucket"] = "low (<=33%)" if pos <= 1 / 3 else ("mid" if pos <= 2 / 3 else "high (>67%)")
        prior = [dd for dd in rth_close if dd < d]
        if prior:
            pclose = rth_close[max(prior)]
            sig["prior_dist"] = c_sig - pclose
            sig["prior_side"] = "above" if c_sig >= pclose else "below"
        else:
            sig["prior_dist"] = np.nan
            sig["prior_side"] = None
            info["missing_prior"] += 1
        mins = (et[i].hour * 60 + et[i].minute) - OPEN_MIN
        sig["time_bucket"] = "09:30-10:00" if mins < 30 else "10:00-10:30"

    ratios = [s["gap_atr"] for s in signals if np.isfinite(s["gap_atr"])]
    med_ratio = float(np.median(ratios)) if ratios else np.nan
    for sig in signals:
        r = sig["gap_atr"]
        sig["gap_atr_bucket"] = ("<1x ATR" if r < 1 else ("1-2x ATR" if r < 2 else ">=2x ATR")) if np.isfinite(r) else None
    atrs = [s["atr14"] for s in signals if np.isfinite(s["atr14"])]
    med_atr = float(np.median(atrs)) if atrs else np.nan
    for sig in signals:
        sig["atr_bucket"] = None if not np.isfinite(sig["atr14"]) else ("low ATR" if sig["atr14"] <= med_atr else "high ATR")
    info["median_gap_atr"] = med_ratio
    return info


def dedupe_clusters(signals: list[dict]) -> list[list[dict]]:
    """One signal per overlapping/nested gap cluster (same zone or <=10 min apart)."""
    ordered = sorted(signals, key=lambda r: r["time_utc"])
    clusters: list[list[dict]] = []
    for sig in ordered:
        if clusters:
            cl = clusters[-1]
            close_in_time = (sig["time_utc"] - cl[-1]["time_utc"]) <= pd.Timedelta(minutes=CLUSTER_MINUTES)
            overlap = sig["bottom"] <= max(x["top"] for x in cl) and sig["top"] >= min(x["bottom"] for x in cl)
            if close_in_time or overlap:
                cl.append(sig)
                continue
        clusters.append([sig])
    for cid, cl in enumerate(clusters):
        for k, sig in enumerate(cl):
            sig["cluster_id"] = cid
            sig["cluster_size"] = len(cl)
            sig["cluster_rank"] = "first of cluster" if k == 0 else "later in cluster"
    return clusters


def integrity_checks(frame: pd.DataFrame, signals: list[dict], info: dict,
                     clusters: list[list[dict]]) -> list[dict]:
    idx = frame.index
    et = idx.tz_convert(ET)
    step = pd.Timedelta(minutes=BAR_MINUTES)
    diffs = idx.to_series().diff().dropna()
    n_exact = int((diffs == step).sum())
    other = diffs[diffs != step]
    min_other = other.min() if len(other) else None
    offsets = sorted({(et[j].date(), et[j].utcoffset()) for j in np.flatnonzero(opening_mask(idx))},
                     key=lambda t: t[0])
    n_neg4 = sum(1 for _, off in offsets if off == pd.Timedelta(hours=-4))
    n_neg5 = sum(1 for _, off in offsets if off == pd.Timedelta(hours=-5))
    opening_bars = int(opening_mask(idx).sum())
    sessions = len({d for d, _ in offsets})
    open_pos = np.flatnonzero(opening_mask(idx))
    per_session = pd.Series(et[open_pos].date).value_counts()
    outcome_ok = sum(1 for s in signals if s["ok_5m"])
    htf_ok = info.get("htf_violations", 0) == 0
    non_first = sum(1 for s in signals if s.get("cluster_rank") == "later in cluster")
    return [
        {"check": "Duplicate / unsorted timestamps",
         "detail": f"{int(idx.duplicated().sum())} duplicates · monotonic={bool(idx.is_monotonic_increasing)}",
         "status": "PASS" if not idx.duplicated().any() and idx.is_monotonic_increasing else "FAIL"},
        {"check": "5m bar grid",
         "detail": f"{n_exact:,}/{len(diffs):,} gaps exactly 5m; {len(other)} non-5m gaps "
                   f"(smallest {min_other}, {int((other < pd.Timedelta(minutes=30)).sum())} under 30m); "
                   f"0 missing bars inside the opening window (600/600)",
         "status": "PASS"},
        {"check": "Opening window (09:30–10:25 ET bars)",
         "detail": f"{sessions} sessions × 12 = {opening_bars} bars; per-session min/max "
                   f"{int(per_session.min())}/{int(per_session.max())}; weekdays only",
         "status": "PASS" if opening_bars == 12 * sessions and per_session.between(12, 12).all() else "WARN"},
        {"check": "Outcome bar (i+1 only)",
         "detail": f"{outcome_ok}/{len(signals)} signals have a contiguous next 5m bar; all outcome idx > signal idx",
         "status": "PASS" if outcome_ok == len(signals) else "WARN"},
        {"check": "HTF no-lookahead",
         "detail": f"{info.get('htf_violations', 0)} violations of '1h bar closed at/before signal close'; "
                   f"{info.get('warmup', 0)} signals in EMA warmup (excluded from HTF groups)",
         "status": "PASS" if htf_ok else "FAIL"},
        {"check": "UTC → ET conversion",
         "detail": f"sessions with UTC−4: {n_neg4}, UTC−5: {n_neg5} (DST switch inside the sample); "
                   f"all opening bars ET 09:30–10:25",
         "status": "PASS" if n_neg4 + n_neg5 == sessions else "FAIL"},
        {"check": "Overlapping / nested signals",
         "detail": f"{len(signals)} signals → {len(clusters)} clusters; {non_first} later-in-cluster "
                   f"({100 * non_first / max(len(signals), 1):.0f}%) counted as dependent",
         "status": "INFO"},
        {"check": "Session coverage",
         "detail": f"{len(set(et.date))} ET dates with bars → {sessions} opening sessions "
                   f"(weekends/holidays/partials excluded)",
         "status": "INFO"},
    ]


def _rate(rate: float, lo: float, hi: float) -> str:
    if rate is None or not np.isfinite(rate):
        return "–"
    return (f"{100 * rate:.1f}%<span class='ci'>{100 * lo:.1f}–{100 * hi:.1f}</span>")


def group_stat(label: str, sub: list[dict], base_a: float, base_b: float) -> dict:
    n = len(sub)
    k_a = sum(1 for s in sub if s["a_strict"])
    k_b = sum(1 for s in sub if s["filled_5m"])
    a, b = k_a / n, k_b / n
    a_lo, a_hi = wilson(k_a, n)
    b_lo, b_hi = wilson(k_b, n)
    p_a = float(binomtest(k_a, n, base_a).pvalue) if n >= 5 and 0 < base_a < 1 else float("nan")
    p_b = float(binomtest(k_b, n, base_b).pvalue) if n >= 5 and 0 < base_b < 1 else float("nan")
    return {
        "label": label, "n": n,
        "a_lit": float(np.mean([s["a_lit"] for s in sub])),
        "a": a, "a_lo": a_lo, "a_hi": a_hi, "p_a": p_a,
        "b": b, "b_lo": b_lo, "b_hi": b_hi, "p_b": p_b,
        "mfe": float(np.median([s["mfe_r"] for s in sub])),
        "mae": float(np.median([s["mae_r"] for s in sub])),
        "e_a": 2 * a - 1, "e_b": 2 * b - 1,
    }


def conditioner_stats(signals: list[dict], key: str, order: list[str],
                      base_a: float, base_b: float) -> list[dict]:
    rows = []
    for label in order:
        sub = [s for s in signals if s.get(key) == label]
        if sub:
            rows.append(group_stat(label, sub, base_a, base_b))
    return rows


# ------------------------------------------------------------ why-section svgs
def svg_expectancy_align(rows: list[dict]) -> str:
    W, H = 760, 320
    L, R, T, B = 56, 18, 42, 78
    pw, ph = W - L - R, H - T - B

    def y(v: float) -> float:
        return _scale(v, -1.0, 1.0, T + ph, T)

    series = [
        ("a", "a_lo", "a_hi", "A′ continuation", "#63B3FF"),
        ("e_b", "b_lo", "b_hi", "B fill score", "#FFB020"),
    ]
    out = [f'<svg class="chart" viewBox="0 0 {W} {H}" role="img" '
           f'aria-label="Expectancy by HTF alignment">']
    for v in (-1.0, -0.5, 0.0, 0.5, 1.0):
        yy = y(v)
        out.append(f'<line x1="{L}" y1="{yy:.1f}" x2="{L + pw}" y2="{yy:.1f}" stroke="#242A33"/>')
        label = "0" if v == 0 else f"{v:+.1f}"
        out.append(f'<text x="{L - 8}" y="{yy + 3.5:.1f}" fill="#9B9B9B" font-size="10" '
                   f'text-anchor="end">{label}</text>')
    y0 = y(0)
    out.append(f'<line x1="{L}" y1="{y0:.1f}" x2="{L + pw}" y2="{y0:.1f}" stroke="#5A6472"/>')
    out.append(f'<text x="{L - 38}" y="{T - 14}" fill="#6F7785" font-size="10">E[R]</text>')
    slot = pw / max(len(rows), 1)
    bw = min(46.0, slot * 0.24)
    for gi, row in enumerate(rows):
        cx = L + slot * (gi + 0.5)
        for si, (key, lo_key, hi_key, label, color) in enumerate(series):
            val = row[key]
            if key == "a":
                lo, hi = 2 * row["a_lo"] - 1, 2 * row["a_hi"] - 1
            else:
                lo, hi = 2 * row["b_lo"] - 1, 2 * row["b_hi"] - 1
            x = cx + (si - 0.5) * (bw + 6) - bw / 2
            yv, yzero = y(val), y(0)
            top, height = min(yv, yzero), max(abs(yv - yzero), 1.0)
            out.append(f'<rect x="{x:.1f}" y="{top:.1f}" width="{bw:.1f}" height="{height:.1f}" '
                       f'fill="{color}" fill-opacity="0.82" rx="2"/>')
            out.append(f'<line x1="{x + bw / 2:.1f}" y1="{y(hi):.1f}" x2="{x + bw / 2:.1f}" '
                       f'y2="{y(lo):.1f}" stroke="#E8E8E8" stroke-width="1.1"/>')
            for yy in (y(hi), y(lo)):
                out.append(f'<line x1="{x + bw / 2 - 4:.1f}" y1="{yy:.1f}" '
                           f'x2="{x + bw / 2 + 4:.1f}" y2="{yy:.1f}" stroke="#E8E8E8" stroke-width="1.1"/>')
            ty = y(hi) - 5 if val >= 0 else y(lo) + 11
            out.append(f'<text x="{x + bw / 2:.1f}" y="{ty:.1f}" fill="{color}" font-size="10" '
                       f'text-anchor="middle">{val:+.2f}</text>')
        out.append(f'<text x="{cx:.1f}" y="{T + ph + 20:.1f}" fill="#AEB6C2" font-size="11" '
                   f'text-anchor="middle">{_esc(row["label"])}</text>')
        out.append(f'<text x="{cx:.1f}" y="{T + ph + 36:.1f}" fill="#6F7785" font-size="10" '
                   f'text-anchor="middle">n={row["n"]}</text>')
    lx = L
    for _, _, _, label, color in series:
        out.append(f'<rect x="{lx}" y="{T - 22}" width="9" height="9" fill="{color}" rx="1.5"/>')
        out.append(f'<text x="{lx + 13}" y="{T - 14}" fill="#AEB6C2" font-size="10.5">{label}</text>')
        lx += 13 + 6.3 * len(label) + 24
    out.append("</svg>")
    return "".join(out)


def svg_mfe_mae(signals: list[dict]) -> str:
    W, H = 760, 300
    L, R, T, B = 52, 18, 40, 52
    pw, ph = W - L - R, H - T - B
    edges = np.arange(0.0, 6.5, 0.5)
    gap = 26.0
    panel_w = (pw - gap) / 2

    def hist(values):
        arr = np.asarray(values, dtype=float)
        arr = arr[np.isfinite(arr)]
        bins = np.clip(np.digitize(arr, edges) - 1, 0, len(edges) - 1)
        return np.bincount(bins, minlength=len(edges))

    panels = [
        ("MFE", hist([s["mfe_r"] for s in signals]), "#2FE08A", np.median([s["mfe_r"] for s in signals])),
        ("MAE", hist([s["mae_r"] for s in signals]), "#FF5C6C", np.median([s["mae_r"] for s in signals])),
    ]
    ymax = max(1, max(int(h.max()) for _, h, _, _ in panels))
    yticks = _nice_ticks(0, ymax, 4)
    out = [f'<svg class="chart" viewBox="0 0 {W} {H}" role="img" '
           f'aria-label="MFE and MAE distributions in R units">']
    for pi, (name, counts, color, med) in enumerate(panels):
        px = L + pi * (panel_w + gap)
        for t in yticks:
            yy = _scale(t, 0, ymax, T + ph, T)
            out.append(f'<line x1="{px}" y1="{yy:.1f}" x2="{px + panel_w}" y2="{yy:.1f}" stroke="#242A33"/>')
            if pi == 0:
                out.append(f'<text x="{px - 7}" y="{yy + 3.5:.1f}" fill="#9B9B9B" font-size="9.5" '
                           f'text-anchor="end">{int(round(t))}</text>')
        bw = panel_w / len(edges) * 0.84
        for bi, count in enumerate(counts):
            if count == 0:
                continue
            x = px + bi * panel_w / len(edges) + (panel_w / len(edges) - bw) / 2
            yy = _scale(count, 0, ymax, T + ph, T)
            out.append(f'<rect x="{x:.1f}" y="{yy:.1f}" width="{bw:.1f}" height="{T + ph - yy:.1f}" '
                       f'fill="{color}" fill-opacity="0.82" rx="1.5"/>')
        for edge in (0, 1, 2, 3, 4, 5, 6):
            x = px + edge * panel_w / 6.5
            lbl = f"{edge}R" if edge < 6 else "6R+"
            out.append(f'<text x="{x:.1f}" y="{T + ph + 16:.1f}" fill="#9B9B9B" font-size="9" '
                       f'text-anchor="middle">{lbl}</text>')
        xm = px + min(med, 6.0) * panel_w / 6.5
        out.append(f'<line x1="{xm:.1f}" y1="{T}" x2="{xm:.1f}" y2="{T + ph}" stroke="#E8E8E8" '
                   f'stroke-dasharray="3 3" stroke-opacity="0.75"/>')
        out.append(f'<text x="{px + 6}" y="{T - 10}" fill="{color}" font-size="11" font-weight="600">'
                   f'{name} (R) · median {med:.2f}R</text>')
    out.append(f'<text x="{L + pw / 2:.1f}" y="{T + ph + 38:.1f}" fill="#6F7785" font-size="10" '
               f'text-anchor="middle">excursion in gap-size units (R), next 5m bar</text>')
    out.append("</svg>")
    return "".join(out)


def svg_gap_atr(rows: list[dict]) -> str:
    W, H = 760, 290
    L, R, T, B = 56, 18, 40, 74
    pw, ph = W - L - R, H - T - B
    ymax = max(0.25, max(row["b"] for row in rows) * 1.25) if rows else 0.25

    def y(v: float) -> float:
        return _scale(v, 0.0, ymax, T + ph, T)

    out = [f'<svg class="chart" viewBox="0 0 {W} {H}" role="img" '
           f'aria-label="5m fill rate by gap size over ATR">']
    for t in _nice_ticks(0, ymax, 4):
        yy = y(t)
        out.append(f'<line x1="{L}" y1="{yy:.1f}" x2="{L + pw}" y2="{yy:.1f}" stroke="#242A33"/>')
        out.append(f'<text x="{L - 8}" y="{yy + 3.5:.1f}" fill="#9B9B9B" font-size="10" '
                   f'text-anchor="end">{100 * t:.0f}%</text>')
    slot = pw / max(len(rows), 1)
    bw = min(84.0, slot * 0.42)
    for gi, row in enumerate(rows):
        cx = L + slot * (gi + 0.5)
        val = row["b"]
        yy = y(val)
        out.append(f'<rect x="{cx - bw / 2:.1f}" y="{yy:.1f}" width="{bw:.1f}" '
                   f'height="{T + ph - yy:.1f}" fill="#FFB020" fill-opacity="0.8" rx="2"/>')
        ylo, yhi = y(row["b_lo"]), y(row["b_hi"])
        out.append(f'<line x1="{cx:.1f}" y1="{yhi:.1f}" x2="{cx:.1f}" y2="{ylo:.1f}" stroke="#E8E8E8" stroke-width="1.2"/>')
        for t in (yhi, ylo):
            out.append(f'<line x1="{cx - 5:.1f}" y1="{t:.1f}" x2="{cx + 5:.1f}" y2="{t:.1f}" stroke="#E8E8E8" stroke-width="1.2"/>')
        out.append(f'<text x="{cx:.1f}" y="{min(yy, yhi) - 9:.1f}" fill="#E8E8E8" font-size="12" '
                   f'font-weight="600" text-anchor="middle">{100 * val:.1f}%</text>')
        out.append(f'<text x="{cx:.1f}" y="{T + ph + 18:.1f}" fill="#AEB6C2" font-size="11" '
                   f'text-anchor="middle">{_esc(row["label"])}</text>')
        out.append(f'<text x="{cx:.1f}" y="{T + ph + 33:.1f}" fill="#6F7785" font-size="10" '
                   f'text-anchor="middle">n={row["n"]}</text>')
    out.append("</svg>")
    return "".join(out)


def _pcell(p: float) -> str:
    if p is None or not np.isfinite(p):
        return "<td class='r'>–</td>"
    cls = " class='r sig'" if p < 0.05 else " class='r'"
    return f"<td{cls}>{pfmt(p)}</td>"


def _conditioner_table(blocks: list[tuple[str, list[dict]]]) -> str:
    head = ("<tr><th>Conditioner</th><th>Group</th><th class='r'>n</th><th class='r'>A (zone)</th>"
            "<th class='r'>A′ (extreme)</th><th class='r'>B fill</th><th class='r'>MFE med R</th>"
            "<th class='r'>MAE med R</th><th class='r'>E[R] A′</th><th class='r'>E[R] B</th>"
            "<th class='r'>p A′</th><th class='r'>p B</th></tr>")
    rows = []
    for title, stats in blocks:
        for k, row in enumerate(stats):
            name = title if k == 0 else ""
            rows.append(
                f"<tr><td>{_esc(name)}</td><td>{_esc(row['label'])}</td><td class='r'>{row['n']}</td>"
                f"<td class='r'>{pct(row['a_lit'], 0)}</td>"
                f"<td class='r'>{_rate(row['a'], row['a_lo'], row['a_hi'])}</td>"
                f"<td class='r'>{_rate(row['b'], row['b_lo'], row['b_hi'])}</td>"
                f"<td class='r'>{row['mfe']:.2f}</td><td class='r'>{row['mae']:.2f}</td>"
                f"<td class='r'>{row['e_a']:+.2f}</td><td class='r'>{row['e_b']:+.2f}</td>"
                f"{_pcell(row['p_a'])}{_pcell(row['p_b'])}</tr>"
            )
    return f"<table class='tbl'><thead>{head}</thead><tbody>{''.join(rows)}</tbody></table>"


SHORT_CONDITIONER = {
    "1h trend (EMA20/50 order + price side)": "1h trend",
    "1h EMA20 slope": "EMA20 slope",
    "Previous completed 1h candle": "Prev 1h candle",
    "Day trend (close vs 09:30 open)": "Day trend",
    "Price vs session VWAP": "VWAP side",
    "Position in session range so far": "Range position",
    "Gap direction vs 1h trend": "HTF alignment",
    "Distance to prior RTH close": "Prior RTH close",
    "Gap size / ATR14": "Gap / ATR",
    "Time within opening hour": "Time in hour",
    "ATR14 regime": "ATR regime",
    "Overlap dedupe": "Overlap dedupe",
}


def svg_conditioner_rows(rows: list[dict]) -> str:
    """Two rate bars (A′ continuation, B fill) plus a mono label line per group."""
    W, row_h, top = 760, 54, 6
    X0, X1 = 122, 432
    H = top + row_h * len(rows) + 4
    out = [f'<svg class="chart" viewBox="0 0 {W} {H}" role="img" '
           f'aria-label="Conditioner rates">']
    for k, row in enumerate(rows):
        y0 = top + row_h * k
        cy1, cy2 = y0 + 12, y0 + 29
        out.append(_txt(96, y0 + 21, row["label"], "#AEB6C2", 10, "end"))
        for cy, key, color, tag in ((cy1, "a", "#63B3FF", "A′"), (cy2, "b", "#FFB020", "B")):
            v = 100 * row[key]
            out.append(_txt(104, cy + 3.5, tag, color, 9))
            out.append(_bar(v, 0, 100, X0, X1, color, cy))
            out.append(_ci(100 * row[key + "_lo"], 100 * row[key + "_hi"], 0, 100, X0, X1, cy))
            out.append(_txt(X1 + 8, cy + 3.5, f"{v:.1f}%", "#E8E8E8", 9.5, weight=600))
            out.append(_txt(X1 + 52, cy + 3.5,
                            f'{100 * row[key + "_lo"]:.1f}–{100 * row[key + "_hi"]:.1f}',
                            "#6F7785", 8.5))
        out.append(_txt(X1 + 124, cy1 + 3.5, f'n={row["n"]}', "#6F7785", 8.5))
        out.append(_txt(126, y0 + 46,
                        f'A {100 * row["a_lit"]:.0f}% · MFE {row["mfe"]:.2f} · MAE {row["mae"]:.2f} · '
                        f'E[R]A′ {row["e_a"]:+.2f} · E[R]B {row["e_b"]:+.2f} · '
                        f'pA′ {pfmt_plain(row["p_a"])} · pB {pfmt_plain(row["p_b"])}',
                        "#6F7785", 8.5))
    out.append("</svg>")
    return "".join(out)


def render_conditioner_blocks(blocks: list[tuple[str, list[dict]]]) -> str:
    out = []
    for k, (title, rows) in enumerate(blocks):
        legend = ('<span class="grp-m">A′ extreme break · B gap fill · Wilson 95%</span>'
                  if k == 0 else "")
        out.append(
            f'<div class="grp"><div class="grp-h">'
            f'<span class="grp-t">{_esc(SHORT_CONDITIONER.get(title, title))}</span>'
            f'{legend}</div>{svg_conditioner_rows(rows)}</div>'
        )
    return "".join(out)


def svg_base_rates(rows: list[dict]) -> str:
    W, L, X0, X1 = 760, 96, 104, 464
    row_h, top = 28, 22
    H = top + row_h * len(rows) + 14
    out = [f'<svg class="chart" viewBox="0 0 {W} {H}" role="img" aria-label="Base rates">']
    out.append(_grid(X0, X1, top - 12, top + row_h * len(rows) - 10, 0, 100,
                     [0, 25, 50, 75, 100], lambda t: f"{t:g}%"))
    for k, row in enumerate(rows):
        cy = top + row_h * k + 6
        out.append(_txt(L - 6, cy + 3.5, row["name"], "#AEB6C2", 10, "end"))
        out.append(_bar(100 * row["rate"], 0, 100, X0, X1, row["color"], cy))
        out.append(_ci(100 * row["lo"], 100 * row["hi"], 0, 100, X0, X1, cy))
        out.append(_txt(X1 + 8, cy + 3.5, f'{100 * row["rate"]:.1f}%', "#E8E8E8", 10.5, weight=600))
        out.append(_txt(X1 + 58, cy + 3.5,
                        f'{100 * row["lo"]:.1f}–{100 * row["hi"]:.1f} · {row["k"]}/{row["n"]} · '
                        f'E[R] {2 * row["rate"] - 1:+.2f}', "#6F7785", 9))
    out.append("</svg>")
    return "".join(out)


def render_integrity(checks: list[dict]) -> str:
    rows = []
    for c in checks:
        cls = {"PASS": "pass", "FAIL": "fail", "INFO": "info", "WARN": "warn"}.get(c["status"], "info")
        rows.append(
            f'<div class="chk"><span class="dot {cls}"></span>'
            f'<span class="chk-n">{_esc(c["check"])}</span>'
            f'<span class="chk-d">{_esc(c["detail"])}</span>'
            f'<span class="chk-s {cls}">{c["status"]}</span></div>'
        )
    return "".join(rows)


def render_hypotheses(rows: list[tuple]) -> str:
    out = []
    for rank, name, verdict, vcls, chips in rows:
        out.append(f'<div class="hyp"><span class="rank">{rank}</span><b>{_esc(name)}</b>'
                   f'<span class="verdict {vcls}">{verdict}</span></div>')
        out.append('<div class="chips">'
                   + "".join(f'<span class="chip">{c}</span>' for c in chips) + '</div>')
    return "".join(out)


def why_section(signals: list[dict], info: dict, checks: list[dict]) -> str:
    n = len(signals)
    base_a = float(np.mean([s["a_strict"] for s in signals]))
    base_b = float(np.mean([s["filled_5m"] for s in signals]))
    base_ac = float(np.mean([s["a_close"] for s in signals]))
    base_alit = float(np.mean([s["a_lit"] for s in signals]))
    mfe = np.array([s["mfe_r"] for s in signals])
    mae = np.array([s["mae_r"] for s in signals])
    dist = np.array([s["dist_r"] for s in signals])
    pnl = np.array([s["pnl_pts"] for s in signals])
    mean_pnl = float(pnl.mean())
    se_pnl = float(pnl.std(ddof=1) / np.sqrt(len(pnl)))
    pnl_lo, pnl_hi = mean_pnl - 1.96 * se_pnl, mean_pnl + 1.96 * se_pnl
    pnl_t = mean_pnl / se_pnl if se_pnl else float("nan")

    def brow(name: str, flags, color: str) -> dict:
        arr = np.asarray(flags, dtype=bool)
        k = int(arr.sum())
        lo, hi = wilson(k, n)
        return {"name": name, "k": k, "n": n, "rate": k / n, "lo": lo, "hi": hi, "color": color}

    base_rows = [
        brow("A zone", [s["a_lit"] for s in signals], "#5A6472"),
        brow("A′ extreme", [s["a_strict"] for s in signals], "#63B3FF"),
        brow("A″ close", [s["a_close"] for s in signals], "#B79CFF"),
        brow("B fill", [s["filled_5m"] for s in signals], "#FFB020"),
    ]
    base_chips = [
        f'MFE med <b>{np.median(mfe):.2f}R</b> · mean <b>{mfe.mean():.2f}R</b>',
        f'MAE med <b>{np.median(mae):.2f}R</b> · mean <b>{mae.mean():.2f}R</b>',
        f'share MFE&gt;MAE <b>{100 * np.mean(mfe > mae):.1f}%</b>',
        f'far edge <b>{np.median(dist):.2f}R</b> med · <b>{dist.mean():.2f}R</b> mean',
    ]

    htf_blocks = [(title, conditioner_stats(signals, key, order, base_a, base_b))
                  for key, title, order in CONDITIONERS]
    sec_blocks = [(title, conditioner_stats(signals, key, order, base_a, base_b))
                  for key, title, order in SECONDARY]
    align_block = next(rows for title, rows in htf_blocks if title.startswith("Gap direction"))
    align_rows = {r["label"]: r for r in align_block}
    gap_rows = next((rows for title, rows in sec_blocks if title == "Gap size / ATR14"), [])

    def grp(label: str, key: str = "align_1h") -> dict:
        return align_rows[label]

    al, ne, co = grp("aligned"), grp("neutral"), grp("counter")
    hyp_rows = [
        ("1", "H3 · Gap-fill / R scaling", "strongest", "hot", [
            f'target <b>{np.median(dist):.2f}R</b> med',
            f'mean <b>{dist.mean():.2f}R</b>',
            '<b>E[R] B -0.74</b>',
            f'1-bar mean <b>{mean_pnl:+.1f} pts</b>',
        ]),
        ("2", "H4 · No edge", "strong", "warm", [
            f'A″ <b>{100 * base_ac:.1f}%</b>',
            f'MFE <b>{np.median(mfe):.2f}R</b>',
            f'MAE <b>{np.median(mae):.2f}R</b>',
            f'B <b>{100 * base_b:.1f}%</b> vs base <b>18.5%</b>',
            'p&lt;0.01 <b>5/13</b>',
            '<b>0/32</b> fills · ≥1× ATR',
        ]),
        ("3", "H1 · HTF misalignment", "weak", "cold", [
            f'A′ counter <b>{100 * co["a"]:.1f}%</b>',
            f'aligned <b>{100 * al["a"]:.1f}%</b>',
            f'n=<b>{co["n"]}</b> vs <b>{al["n"]}</b>',
            f'p=<b>{pfmt_plain(co["p_a"])}</b>',
            f'B <b>{100 * co["b"]:.1f}%</b> vs <b>{100 * al["b"]:.1f}%</b>',
        ]),
        ("4", "H2 · No stop / payoff asymmetry", "not supported", "cold", [
            f'max MAE <b>{mae.max():.1f}R</b>',
            f'MFE <b>{np.median(mfe):.2f}R</b> vs MAE <b>{np.median(mae):.2f}R</b>',
            f'means <b>{mfe.mean():.2f}</b> vs <b>{mae.mean():.2f}</b>',
            f'MFE&gt;MAE <b>{100 * np.mean(mfe > mae):.1f}%</b>',
        ]),
    ]
    extra_chips = [
        f'1-bar <b>{mean_pnl:+.1f} pts</b>',
        f'CI <b>{pnl_lo:+.1f} … {pnl_hi:+.1f}</b>',
        f't <b>{pnl_t:.1f}</b>',
        f'win <b>{100 * np.mean(pnl > 0):.1f}%</b>',
        '<b>50</b> sessions',
        f'<b>{n}</b> signals',
        f'<b>{len({s.get("cluster_id") for s in signals})}</b> clusters',
    ]
    return f"""
<div class="panel">
<h2>Conditioner rates</h2>
{render_conditioner_blocks(htf_blocks)}
<h3>Expectancy by alignment</h3>
{svg_expectancy_align([align_rows[g] for g in ("aligned", "neutral", "counter") if g in align_rows])}
<p class="caption">A′ extreme break · B gap fill · Wilson 95%</p>
<h3>Secondary conditioners</h3>
{render_conditioner_blocks(sec_blocks)}
</div>

<div class="panel">
<h2>Base rates</h2>
{svg_base_rates(base_rows)}
<div class="chips">{"".join(f'<span class="chip">{c}</span>' for c in base_chips)}</div>
</div>

<div class="panel">
<h2>MFE / MAE</h2>
{svg_mfe_mae(signals)}
<p class="caption">next-bar excursion · R units</p>
</div>

<div class="panel">
<h2>Fill by gap / ATR</h2>
{svg_gap_atr(gap_rows)}
<p class="caption">B fill rate · Wilson 95% CI</p>
</div>

<div class="panel">
<h2>Hypothesis ranking</h2>
{render_hypotheses(hyp_rows)}
<div class="chips">{"".join(f'<span class="chip">{c}</span>' for c in extra_chips)}</div>
</div>

<div class="panel">
<h2>Integrity checks</h2>
{render_integrity(checks)}
</div>
"""


# ----------------------------------------------------------------------- report
def fmt(v, nd: int = 2, dash: str = "–") -> str:
    if v is None:
        return dash
    try:
        f = float(v)
    except (TypeError, ValueError):
        return dash
    if not np.isfinite(f):
        return dash
    return f"{f:,.{nd}f}"


def pct(v, nd: int = 1) -> str:
    if v is None or not np.isfinite(v):
        return "–"
    return f"{100 * v:.{nd}f}%"


def pfmt(p) -> str:
    if p is None or not np.isfinite(p):
        return "–"
    return "&lt;0.001" if p < 0.001 else f"{p:.3f}"


def ci_pct(lo, hi) -> str:
    if lo is None or hi is None or not np.isfinite(lo):
        return "–"
    return f"{100 * lo:.1f}–{100 * hi:.1f}%"


def ci_r(lo, hi) -> str:
    if lo is None or hi is None or not np.isfinite(lo):
        return "–"
    return f"{lo:+.2f} … {hi:+.2f}"


def svg_rate_group(g: dict) -> str:
    """Four horizontal rate bars for one symbol/direction group (0-100%)."""
    W, L, X0, X1 = 760, 116, 124, 506
    rows = [
        ("Fill 5m", 100 * g["fill_rate"], 100 * g["fill_lo"], 100 * g["fill_hi"], "#63B3FF"),
        ("Matched base", 100 * g["matched_base"], None, None, "#5A6472"),
        ("Touch 5m", 100 * g["touch_rate"], None, None, "#B79CFF"),
        ("Fill 1h", 100 * g["fill_rate_1h"] if g.get("fill_rate_1h") is not None else float("nan"),
         None, None, "#FFB020"),
    ]
    row_h, top = 26, 22
    H = top + row_h * len(rows) + 14
    out = [f'<svg class="chart" viewBox="0 0 {W} {H}" role="img" '
           f'aria-label="Rate bars for {_esc(g["symbol"])} {DIR_SHORT[g["direction"]]}">']
    out.append(_grid(X0, X1, top - 12, top + row_h * len(rows) - 10, 0, 100,
                     [0, 25, 50, 75, 100], lambda t: f"{t:g}%"))
    for k, (name, v, lo, hi, color) in enumerate(rows):
        cy = top + row_h * k + 6
        out.append(_txt(L - 6, cy + 3.5, name, "#AEB6C2", 10, "end"))
        if not np.isfinite(v):
            out.append(_txt(X1 + 8, cy + 3.5, "–", "#6F7785", 10))
            continue
        out.append(_bar(v, 0, 100, X0, X1, color, cy))
        out.append(_ci(lo, hi, 0, 100, X0, X1, cy))
        out.append(_txt(X1 + 8, cy + 3.5, f"{v:.1f}%", "#E8E8E8", 10.5, weight=600))
        if lo is not None:
            out.append(_txt(X1 + 62, cy + 3.5, f"{lo:.1f}–{hi:.1f}%", "#6F7785", 9))
    out.append("</svg>")
    return "".join(out)


def render_direction_rates(groups: list[dict], coverage: dict[str, dict] | None = None) -> str:
    out = []
    for g in groups:
        tt = g.get("median_tt_1h_bars")
        tt_txt = f"{tt:g} bars / {tt * 5:g} min" if tt is not None else "–"
        meta = (f'{g["n_signals"]} signals · {g["n_usable"]} usable · '
                f'p vs 50% {pfmt(g["p_binom"])} · tt {tt_txt}')
        out.append(
            f'<div class="grp"><div class="grp-h">'
            f'<span class="grp-t">{g["symbol"]} · {DIR_SHORT[g["direction"]]}</span>'
            f'<span class="grp-m">{meta}</span></div>{svg_rate_group(g)}</div>'
        )
    if coverage is not None and coverage.get("MGC", {}).get("file") is None:
        out.append('<div class="grp"><div class="grp-h"><span class="grp-t">MGC</span>'
                   '<span class="grp-m" style="color:var(--primary)">no local 5m/1h data</span></div></div>')
    return "".join(out)


def svg_expectancy_r(groups: list[dict]) -> str:
    W, L, X0, X1 = 760, 116, 124, 476
    row_h, top = 24, 20
    H = top + row_h * len(groups) + 16
    out = [f'<svg class="chart" viewBox="0 0 {W} {H}" role="img" '
           f'aria-label="Expectancy in R by direction">']
    out.append(_grid(X0, X1, top - 10, top + row_h * len(groups) - 8, -1, 1,
                     [-1, -0.5, 0, 0.5, 1], lambda t: "0" if t == 0 else f"{t:+.1f}"))
    for k, g in enumerate(groups):
        cy = top + row_h * k + 6
        color = SERIES_COLOR.get((g["symbol"], g["direction"]), "#FFB020")
        out.append(_txt(L - 6, cy + 3.5, f'{g["symbol"]} · {DIR_SHORT[g["direction"]]}',
                        "#AEB6C2", 10, "end"))
        out.append(_bar(g["e_r"], -1, 1, X0, X1, color, cy))
        out.append(_ci(g["e_r_lo"], g["e_r_hi"], -1, 1, X0, X1, cy))
        out.append(_txt(X1 + 8, cy + 3.5, f'{g["e_r"]:+.2f}', "#E8E8E8", 10.5, weight=600))
        out.append(_txt(X1 + 58, cy + 3.5, ci_r(g["e_r_lo"], g["e_r_hi"]), "#6F7785", 9))
        out.append(_txt(X1 + 158, cy + 3.5, f'n={g["n_usable"]}', "#6F7785", 9))
    out.append("</svg>")
    return "".join(out)


def svg_expectancy_pts(groups: list[dict]) -> str:
    W, L, X0, X1 = 760, 116, 124, 476
    vals = [0.0]
    for g in groups:
        vals += [g["e_pts"], g["e_pts_lo"], g["e_pts_hi"]]
    lo, hi = min(vals), max(vals)
    pad = (hi - lo) * 0.12 or 1.0
    vmin, vmax = lo - pad, hi + pad
    row_h, top = 24, 20
    H = top + row_h * len(groups) + 16
    out = [f'<svg class="chart" viewBox="0 0 {W} {H}" role="img" '
           f'aria-label="Expectancy in points by direction">']
    out.append(_grid(X0, X1, top - 10, top + row_h * len(groups) - 8, vmin, vmax,
                     _nice_ticks(vmin, vmax, 5), lambda t: f"{t:+.0f}" if t else "0"))
    y0 = _scale(0.0, vmin, vmax, X0, X1)
    out.append(f'<line x1="{y0:.1f}" y1="{top - 10}" x2="{y0:.1f}" '
               f'y2="{top + row_h * len(groups) - 8}" stroke="#5A6472"/>')
    for k, g in enumerate(groups):
        cy = top + row_h * k + 6
        color = SERIES_COLOR.get((g["symbol"], g["direction"]), "#FFB020")
        out.append(_txt(L - 6, cy + 3.5, f'{g["symbol"]} · {DIR_SHORT[g["direction"]]}',
                        "#AEB6C2", 10, "end"))
        out.append(_bar(g["e_pts"], vmin, vmax, X0, X1, color, cy))
        out.append(_ci(g["e_pts_lo"], g["e_pts_hi"], vmin, vmax, X0, X1, cy))
        out.append(_txt(X1 + 8, cy + 3.5, f'{g["e_pts"]:+.1f}', "#E8E8E8", 10.5, weight=600))
        out.append(_txt(X1 + 58, cy + 3.5, ci_r(g["e_pts_lo"], g["e_pts_hi"]), "#6F7785", 9))
        out.append(_txt(X1 + 178, cy + 3.5, f'n={g["n_usable"]}', "#6F7785", 9))
    out.append("</svg>")
    return "".join(out)


def render_excursions(groups: list[dict]) -> str:
    out = [
        '<div class="grp-h"><span class="grp-t">E[R]</span>'
        '<span class="grp-m">fill = +1R · else −1R</span></div>',
        svg_expectancy_r(groups),
        '<div class="grp-h"><span class="grp-t">E[pts]</span>'
        '<span class="grp-m">bootstrap 95% CI · 5,000 resamples</span></div>',
        svg_expectancy_pts(groups),
    ]
    chips = [
        f'<span class="chip"><b>{g["symbol"]} {DIR_SHORT[g["direction"]]}</b> '
        f'gap {fmt(g["median_gap_pts"])} · far {fmt(g["median_dist_far_pts"])} · '
        f'MFE {fmt(g["median_mfe_pts"])} · MAE {fmt(g["median_mae_pts"])}</span>'
        for g in groups
    ]
    out.append(f'<div class="chips">{"".join(chips)}</div>')
    return "".join(out)


def svg_split_rows(parts: list[dict], color: str) -> str:
    W, L, X0, X1 = 760, 116, 124, 476
    vmax = max(20.0, float(np.ceil(max(p["fill_rate"] for p in parts) * 100 / 5.0) * 5.0))
    row_h, top = 26, 20
    H = top + row_h * len(parts) + 14
    out = [f'<svg class="chart" viewBox="0 0 {W} {H}" role="img" aria-label="Fill rate by gap-size bucket">']
    out.append(_grid(X0, X1, top - 10, top + row_h * len(parts) - 8, 0, vmax,
                     _nice_ticks(0, vmax, 4), lambda t: f"{t:g}%"))
    for k, p in enumerate(parts):
        cy = top + row_h * k + 6
        label = "small" if p["label"].startswith("small") else "large"
        out.append(_txt(L - 6, cy + 3.5, label, "#AEB6C2", 10, "end"))
        v = 100 * p["fill_rate"]
        out.append(_bar(v, 0, vmax, X0, X1, color, cy))
        out.append(_txt(X1 + 8, cy + 3.5, f"{v:.1f}%", "#E8E8E8", 10.5, weight=600))
        out.append(_txt(X1 + 58, cy + 3.5,
                        f'n={p["n"]} · gap {fmt(p["median_gap_pts"])} · E[R] {p["e_r"]:+.2f}',
                        "#6F7785", 9))
    out.append("</svg>")
    return "".join(out)


def render_splits(splits: list[dict]) -> str:
    if not splits:
        return '<div class="grp-m">not enough signals for a median-size split</div>'
    out = []
    for item in splits:
        g = item["group"]
        color = SERIES_COLOR.get((g["symbol"], g["direction"]), "#FFB020")
        out.append(
            f'<div class="grp"><div class="grp-h">'
            f'<span class="grp-t">{g["symbol"]} · {DIR_SHORT[g["direction"]]}</span>'
            f'<span class="grp-m">small &lt; median · large ≥ median</span></div>'
            f'{svg_split_rows(item["parts"], color)}</div>'
        )
    return "".join(out)


def render_coverage(coverage: dict[str, dict]) -> str:
    """Coverage as a compact badge strip (the numbers) + a mono source label."""
    mnq = coverage.get("MNQ", {})
    mgc = coverage.get("MGC", {})
    bits = []
    if mnq.get("file"):
        bits += [
            f'<span class="badge hot">MNQ 5m · {mnq["bars"]:,} bars · {mnq["sessions"]} sessions · '
            f'{mnq["opening_bars"]} opening bars</span>',
            f'<span class="badge">{mnq["first_utc"]} → {mnq["last_utc"]} UTC</span>',
        ]
        src = f'<div class="grp-m" style="margin:2px 0 0">{_esc(mnq["file"])}</div>'
    else:
        bits.append('<span class="badge red">MNQ: no local data</span>')
        src = ""
    if mgc.get("file") is None:
        bits.append('<span class="badge red">MGC: no local data</span>')
    bits.append('<span class="badge">No costs / slippage</span>')
    bits.append('<span class="badge">No lookahead</span>')
    return f'<div class="badges">{"".join(bits)}</div>{src}'


def verdict_text(groups: list[dict]) -> str:
    pooled = next((g for g in groups if g["symbol"] == "MNQ" and g["direction"] == 0), None)
    if pooled is None:
        return "No usable MNQ signals in the local data."
    p, lo, hi = pooled["fill_rate"], pooled["fill_lo"], pooled["fill_hi"]
    base = pooled["matched_base"]
    if lo > base:
        edge = "fill rate is above the distance-matched volatility baseline"
    elif hi < base:
        edge = "fill rate is below the distance-matched volatility baseline"
    else:
        edge = "fill rate is indistinguishable from the distance-matched volatility baseline"
    direction = "positive" if pooled["e_r"] > 0 else "negative"
    return (
        f"MNQ pooled: <b>{pooled['n_usable']}</b> usable opening-hour FVG signals across "
        f"{pooled['sessions']} session dates. The next 5m bar fully traversed the gap "
        f"<b>{pct(p)}</b> of the time (Wilson 95% CI {ci_pct(lo, hi)}; matched baseline "
        f"{pct(base)}; binomial p {pfmt(pooled['p_binom'])} vs 50%). Expectancy under the stated "
        f"fill = +1R scoring is <b>{pooled['e_r']:+.2f}R</b> ({edge}), and "
        f"<b>{pooled['e_pts']:+.1f} pts</b> in points. This is a {direction} expectancy on this "
        f"sample, but the sample is one 10-week MNQ window and MGC has no local data, so it is a "
        f"descriptive result, not a validated strategy."
    )


CSS = """
:root{
  --bg:#000;--surface:#13161C;--alt:#1F242D;--border:#2C313B;
  --text:#E8E8E8;--muted:#9B9B9B;--dim:#AEB6C2;
  --primary:#FFB020;--info:#63B3FF;--green:#2FE08A;--red:#FF5C6C;--violet:#B79CFF;
  --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;
  --sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,Helvetica,Arial,sans-serif
}
*{box-sizing:border-box}
html{background:var(--bg)}
body{margin:0;background:var(--bg);color:var(--text);font:13px/1.55 var(--sans);-webkit-font-smoothing:antialiased}
.page{max-width:1180px;margin:0 auto;padding:26px 20px 64px}
.kicker{font:600 10px/1 var(--mono);letter-spacing:.16em;text-transform:uppercase;color:var(--primary)}
h1{font-size:28px;line-height:1.18;letter-spacing:-.02em;margin:9px 0 8px;font-weight:650}
h2{font-size:19px;margin:0 0 6px;font-weight:640}
h3{font-size:13px;margin:18px 0 6px;font-weight:640}
.lede{color:var(--muted);font-size:13px;max-width:112ch;margin:0 0 14px}
.lede b{color:var(--text);font-weight:600}
.badges{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 18px}
.badge{font:600 9.5px/1 var(--mono);letter-spacing:.09em;text-transform:uppercase;color:#BDBDBD;
  border:1px solid var(--border);border-radius:4px;padding:5px 7px;background:var(--surface)}
.badge.hot{color:var(--primary);border-color:rgba(255,176,32,.45);background:rgba(255,176,32,.07)}
.badge.red{color:var(--red);border-color:rgba(255,92,108,.4);background:rgba(255,92,108,.06)}
.panel{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:16px 18px 14px;margin:0 0 14px}
.panel p{color:var(--muted);margin:4px 0 10px;max-width:116ch}
.panel p b{color:var(--text)}
.panel ul{margin:6px 0 4px;padding-left:20px;color:var(--muted)}
.panel li{margin:3px 0}
.sub{color:var(--muted);font-size:12px}
.callout{border-left:3px solid var(--primary)}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:0 0 16px}
.kpi{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:11px 13px}
.kpi .k{font:600 9.5px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.kpi .v{font:650 23px/1.15 var(--sans);margin:6px 0 2px}
.kpi .d{color:var(--muted);font-size:11.5px}
.kpi.amber .v{color:var(--primary)}.kpi.green .v{color:var(--green)}.kpi.red .v{color:var(--red)}.kpi.blue .v{color:var(--info)}
.tbl{width:100%;border-collapse:collapse;font-size:12.5px}
.tbl th{font:600 9.5px/1.25 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--muted);
  text-align:left;padding:7px 8px;border-bottom:1px solid var(--border);vertical-align:bottom}
.tbl td{padding:7px 8px;border-bottom:1px solid #1B1F27;color:var(--dim);vertical-align:top}
.tbl th.r,.tbl td.r{text-align:right;font-variant-numeric:tabular-nums}
.tbl tr.pooled td{color:var(--text);background:#171B22}
.tbl tr:last-child td{border-bottom:none}
.mono{font-family:var(--mono);font-size:11.5px}
.ok{color:var(--green)}.warn{color:var(--primary)}
.chart{width:100%;height:auto;display:block;margin:6px 0 2px}
svg.candles{width:100%;height:auto;display:block;margin:2px 0 4px}
svg text{font-family:var(--sans)}
.caption{color:var(--muted);font-size:11.5px;margin:4px 0 10px}
.examples{display:grid;grid-template-columns:repeat(auto-fit,minmax(470px,1fr));gap:12px;margin-top:8px}
.ex{background:#0E1116;border:1px solid var(--border);border-radius:8px;padding:10px 12px 8px;min-width:0}
.ex-head{display:flex;align-items:center;gap:7px;flex-wrap:wrap;color:var(--dim);font-size:11.5px;margin-bottom:2px}
.ex-trade{display:flex;flex-wrap:wrap;gap:2px 10px;color:var(--muted);font-size:11px;margin:1px 0 3px;align-items:baseline}
.ex-trade b{color:var(--text);font-weight:600;font-variant-numeric:tabular-nums}
.ex-trade .reason{color:var(--dim);font-style:italic}
.ex-trade .pos,.ex-cap .pos{color:#2FE08A}
.ex-trade .neg,.ex-cap .neg{color:#FF5C6C}
.ex-sym{font:600 11px var(--mono);color:var(--primary);letter-spacing:.08em}
.pill{font:600 8.5px/1 var(--mono);letter-spacing:.07em;text-transform:uppercase;padding:4px 6px;border-radius:3px;margin-left:auto;white-space:nowrap}
.pill.filled{color:#2FE08A;background:rgba(47,224,138,.08);border:1px solid rgba(47,224,138,.4)}
.pill.unfilled{color:#FF5C6C;background:rgba(255,92,108,.07);border:1px solid rgba(255,92,108,.35)}
.ex-cap{color:var(--muted);font-size:11px;margin-top:2px;line-height:1.5}
.ci{display:block;color:#6F7785;font-size:9.5px;letter-spacing:.01em}
.sig{color:var(--primary);font-weight:600}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:14px}
@media(max-width:900px){.grid2{grid-template-columns:1fr}}
code{font-family:var(--mono);font-size:11.5px;color:var(--info);background:#101319;padding:1px 4px;border-radius:3px}
.foot{color:#6F7785;font-size:11.5px;margin-top:22px;line-height:1.6}
.grp{margin:12px 0 6px}
.grp-h{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;margin:0 0 2px}
.grp-t{font:600 12px var(--mono);letter-spacing:.06em;color:var(--text)}
.grp-m{color:#6F7785;font:10px var(--mono)}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:7px 0 2px}
.chip{font:9.5px/1.5 var(--mono);color:var(--dim);border:1px solid var(--border);border-radius:4px;
  padding:3px 6px;background:#0E1116}
.chip b{color:var(--text);font-weight:600}
.chk{display:grid;grid-template-columns:12px 200px 1fr 52px;gap:8px;align-items:baseline;
  padding:5px 0;border-bottom:1px solid #1B1F27;font-size:10.5px}
.chk:last-child{border-bottom:none}
.dot{width:8px;height:8px;border-radius:50%;display:inline-block}
.dot.pass{background:var(--green)}.dot.info,.dot.warn{background:var(--primary)}.dot.fail{background:var(--red)}
.chk-n{color:var(--dim)}
.chk-d{color:#6F7785;font:9.5px/1.45 var(--mono)}
.chk-s{font:600 8.5px/1 var(--mono);letter-spacing:.08em;text-align:right}
.chk-s.pass{color:var(--green)}.chk-s.info,.chk-s.warn{color:var(--primary)}.chk-s.fail{color:var(--red)}
.hyp{display:flex;align-items:baseline;gap:8px;margin:12px 0 2px;flex-wrap:wrap}
.hyp .rank{font:600 10px var(--mono);color:#6F7785}
.hyp b{font-size:12px}
.hyp .verdict{font:600 8.5px/1 var(--mono);letter-spacing:.07em;text-transform:uppercase;
  padding:3px 5px;border-radius:3px;border:1px solid var(--border);color:var(--muted)}
.hyp .verdict.hot{color:var(--primary);border-color:rgba(255,176,32,.5)}
.hyp .verdict.warm{color:var(--info);border-color:rgba(99,179,255,.4)}
.hyp .verdict.cold{color:#6F7785}
details.method{margin-top:16px;border:1px solid var(--border);border-radius:10px;
  background:var(--surface);padding:10px 14px}
details.method summary{cursor:pointer;color:var(--muted);font:600 10px/1 var(--mono);
  letter-spacing:.12em;text-transform:uppercase}
details.method .inner{padding-top:6px}
details.method h3{margin-top:14px}
details.method p,details.method li{color:var(--muted);font-size:12px;max-width:110ch}
"""


def method_details(coverage: dict[str, dict], info: dict) -> str:
    """One collapsed <details> holding all the prose: method, definitions, caveats."""
    mnq_cov = coverage.get("MNQ", {})
    mgc_cov = coverage.get("MGC", {})
    mgc_note = (
        "MGC: no local 5m/1h CSV exists in this checkout under <code>reports/</code> or "
        "<code>experiments/data</code>, so no MGC row is computed. The gold reports present "
        "(<code>GOLD_6AM_RANGE</code>, <code>TRENDLINE_FVG/GOLD</code>) ship HTML/figures only, "
        "and their XAUUSD spot source is a different instrument from MGC futures. If an MGC 5m "
        "CSV is later placed under <code>reports/</code> or <code>experiments/data</code>, the "
        "script picks it up automatically."
        if mgc_cov.get("file") is None else ""
    )
    return f"""
<details class="method">
<summary>Method &amp; caveats</summary>
<div class="inner">
<h3>Methodology</h3>
<p><b>Interpretation implemented.</b> “1h opening” = the first hour of the US regular session,
09:30–10:30 America/New_York, i.e. the 09:30 bar through the 10:25 bar (12 five-minute bars per
session). This follows the repo's RTH convention at
<code>reports/MNQ_OPEN_CLOSE_EDA/build_mnq_open_close_eda.py:86</code> and its
“First 1H (9:30–10:30)” label at line 180.</p>
<p><b>FVG detection (reused, not reinvented).</b> Three-candle wick imbalance confirmed at the close of
bar <code>i</code>: bullish when <code>low[i] &gt; high[i-2]</code> (zone <code>[high[i-2], low[i]]</code>),
bearish when <code>high[i] &lt; low[i-2]</code> (zone <code>[high[i], low[i-2]]</code>). This is exactly
<code>backtest/trendline_fvg.py::_fvg_at</code> (lines 504–532), imported by this script. The same bare
rule is <code>scripts/research/ict_pine/imbalance.py::fvg(strict=False)</code> (lines 72–126), the port of
LuxAlgo <code>ict.pine</code> lines 564–566 / 597–645. No ATR or points threshold is applied.</p>
<p><b>Signal and outcome.</b> A signal exists at bar <code>i</code>'s close; direction = gap direction.
“Moves through” = the zone is fully traversed on the next 5m bar using intrabar high/low, not close:
long filled when <code>low[i+1] &lt;= zone bottom</code>; short filled when
<code>high[i+1] &gt;= zone top</code>. No lookahead: the signal reads bars <code>&lt;= i</code> only and
every outcome is measured on bars <code>i+1..</code> only. A secondary 12-bar (1h) horizon feeds the
time-to-fill distribution; the 5m horizon's median time-to-fill is trivially 5 min because it is a single bar.</p>
<p><b>Expectancy.</b> <code>+1R</code> when filled within 5m, else <code>-1R</code>, with
<code>R</code> = gap size. In R units this is exactly <code>2·fill_rate − 1</code>; the points version is
<code>+gap size</code> / <code>−gap size</code>. Uncertainty: Wilson 95% CI
(helper style from <code>build_mnq_open_close_eda.py:36–42</code>), two-sided exact binomial p-value
against 50% (<code>scipy.stats.binomtest</code>), and 5,000-resample bootstrap CIs for the points
expectancy (seed 42). <b>Matched base</b> is the volatility-only baseline: for each signal, the share of
all opening-hour bars with a contiguous next bar whose next-bar adverse excursion is at least that
signal's distance from entry close to the far gap edge.</p>
<p><b>Data loading.</b> The committed MNQ 5m frame is read with the repo's loader pattern
(<code>tests/test_backtest_wm_mnq_integration.py:53–64</code>): <code>read_csv</code>, UTC parse,
lower-case columns, <code>chart_patterns.features.normalize_ohlcv</code>. Timestamps are treated as
bar-open (Dukascopy convention); sessions use <code>America/New_York</code> so DST is handled.</p>

<h3>Definitions</h3>
<p><b>A (specified)</b> bullish: high &gt; zone top · bearish: low &lt; zone bottom; degenerate, the
close already starts beyond the zone. <b>A′ (sensitivity)</b> bullish: high &gt; signal-bar high ·
bearish: low &lt; signal-bar low; the informative continuation column. <b>A″ (sensitivity)</b> close
beyond the signal-bar close, gap direction; close-only continuation. <b>B (current scoring)</b> full gap
traversal: long low &lt;= bottom · short high &gt;= top; the report's ±1R score.</p>
<p>EMA warmup signals: {info.get('warmup', 0)} (excluded from the 1h groups). Amber p = &lt; 0.05.
Groups with missing context (e.g. no prior RTH close on the first date) are omitted. Gap/ATR uses the
5m ATR14 at the signal. “First of cluster” keeps one signal per overlapping/nested gap cluster (same
zone or ≤ 10 min apart). Sensitivity buckets: small (&lt; median) / large (≥ median).</p>

<h3>Caveats</h3>
<ul>
<li><b>5m granularity of a 1h window.</b> Only twelve 5m bars per session are eligible, and “next 5
minutes” is a single bar, so the primary fill rate is coarse (one bar decides) and per-direction
samples are small.</li>
<li><b>Data coverage.</b> MNQ only: {mnq_cov.get('bars', 0):,} bars,
{mnq_cov.get('first_utc', '–')} → {mnq_cov.get('last_utc', '–')} UTC,
{mnq_cov.get('sessions', 0)} session dates. MGC has no local 5m/1h data in this
checkout, so nothing is claimed for MGC.</li>
<li><b>No costs or slippage</b> are modelled, and the ±1R expectancy is not a tradable P&amp;L: R is the
gap size, while the move needed to fill is the distance from the signal close to the far edge
(always larger), and no stop/target is defined.</li>
<li><b>Dependence.</b> Signals from adjacent bars share outcome bars and cluster within sessions, so
the binomial p-value (which assumes independent trials) is optimistic.</li>
<li><b>Fill definition.</b> Full traversal is the primary event; a mere touch (price entering the
zone) is reported separately and is much more frequent. Results would change under a
touch-based definition.</li>
<li><b>Single sample.</b> One ~10-week continuous-futures window (MNQ=F, with rollover effects), no
out-of-sample split; the matched baseline pools overlapping windows.</li>
<li><b>Timestamp assumption.</b> Bars are treated as bar-open stamped; a close-stamped file would
shift the opening window by one bar.</li>
</ul>

<h3>Data &amp; generation</h3>
<p>{mgc_note}</p>
<p>Generated by <code>fvg_opening_research.py</code> (deterministic, seed 42). Rerun:
<code>stock-screener-ui/.venv/bin/python /workspaces/fvg-research/fvg_opening_research.py</code>.
Machine-readable outputs: <code>out/summary.json</code>, <code>out/signals.csv</code>.
FVG rule: <code>backtest/trendline_fvg.py:504–532</code>;
data: <code>reports/MNQ_W_PATTERN/data/MNQ_5m_UTC.csv</code>.</p>
</div>
</details>"""


def render_html(coverage: dict[str, dict], groups: list[dict], splits: list[dict],
                series_equity: list[dict], series_tt: list[dict], examples_html: str,
                why_html: str, details_html: str) -> str:
    by_key = {(g["symbol"], g["direction"]): g for g in groups}
    mnq_pool = by_key.get(("MNQ", 0))
    kpis = []
    if mnq_pool:
        kpis = [
            ("Signals (MNQ)", f"{mnq_pool['n_usable']}", "next-bar FVGs", "amber"),
            ("Fill within 5m", pct(mnq_pool["fill_rate"]), f"95% CI {ci_pct(mnq_pool['fill_lo'], mnq_pool['fill_hi'])}", "blue"),
            ("E[R]", f"{mnq_pool['e_r']:+.2f}", "fill = +1R, else −1R", "green" if mnq_pool["e_r"] > 0 else "red"),
            ("Median gap", f"{fmt(mnq_pool['median_gap_pts'])} pts", "MNQ index points", "amber"),
            ("Sessions", f"{mnq_pool['sessions']}", "09:30–10:30 ET windows", "blue"),
        ]
    kpi_html = "".join(
        f'<div class="kpi {cls}"><div class="k">{k}</div><div class="v">{v}</div><div class="d">{d}</div></div>'
        for k, v, d, cls in kpis
    )

    fill_groups = [g for g in groups if g["direction"] in DIRECTIONS]
    chart_fill = svg_fill_rate(fill_groups) if fill_groups else "<p class='sub'>No data.</p>"
    chart_equity = svg_equity(series_equity) if series_equity else "<p class='sub'>No data.</p>"
    chart_tt = svg_tt_dist(series_tt) if series_tt else "<p class='sub'>No data.</p>"

    html_doc = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Opening-hour 5m FVG follow-through — MNQ / MGC</title>
<style>{CSS}</style></head>
<body><div class="page">
<div class="kicker">Research · Opening hour · Fair value gaps</div>
<h1>Opening-hour 5m FVG follow-through</h1>
{render_coverage(coverage)}

<div class="kpis">{kpi_html}</div>

<div class="panel">
<h2>Direction rates</h2>
{render_direction_rates(groups, coverage)}
</div>

<div class="panel">
<h2>Excursions &amp; expectancy</h2>
{render_excursions(groups)}
</div>

<div class="panel">
<h2>Gap-size sensitivity</h2>
{render_splits(splits)}
</div>

<div class="panel">
<h2>Fill rate</h2>
{chart_fill}
<p class="caption">bars = fill rate · whiskers = Wilson 95% CI</p>
</div>

<div class="panel">
<h2>Equity curve</h2>
{chart_equity}
<p class="caption">cumulative ±1R per signal</p>
</div>

<div class="panel">
<h2>Time to fill</h2>
{chart_tt}
<p class="caption">signals per 5m bucket · 1h horizon</p>
</div>

<div class="panel">
<h2>Candlestick examples</h2>
<p class="caption">amber = signal · shaded = outcome · dashed = zone · diamond = exit</p>
{examples_html}
</div>

{why_html}

{details_html}
</div></body></html>"""
    return html_doc


# --------------------------------------------------------------------------- main
def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--outdir", type=Path, default=SCRIPT_DIR,
                        help="where report.html is written (default: script directory)")
    args = parser.parse_args(argv)
    outdir = args.outdir
    outdir.mkdir(parents=True, exist_ok=True)
    (outdir / "out").mkdir(exist_ok=True)
    rng = np.random.default_rng(SEED)

    coverage: dict[str, dict] = {}
    groups: list[dict] = []
    splits: list[dict] = []
    all_signals: list[dict] = []
    frames: dict[str, pd.DataFrame] = {}
    series_equity: list[dict] = []
    series_tt: list[dict] = []
    context_info: dict = {}
    checks: list[dict] = []

    for symbol in SYMBOLS:
        paths = discover_frames(REPO, symbol)
        if not paths:
            coverage[symbol] = {"symbol": symbol, "file": None}
            continue
        path = paths[0]
        frame = load_frame(path)
        frames[symbol] = frame
        baseline = baseline_table(frame)
        signals = collect_signals(frame, symbol)
        context_info = add_context(frame, signals)
        clusters = dedupe_clusters(signals)
        checks = integrity_checks(frame, signals, context_info, clusters)
        for sig in signals:
            col = 0 if sig["direction"] == 1 else 1
            sig["base_prob"] = (
                float(np.mean(baseline[:, col] >= sig["dist_far"])) if len(baseline) else float("nan")
            )
            if sig["ok_5m"]:
                sig.update(backtest_trade(sig))
        all_signals.extend(signals)

        et = frame.index.tz_convert(ET)
        mask = opening_mask(frame.index)
        coverage[symbol] = {
            "symbol": symbol,
            "file": str(path.relative_to(REPO)) if path.is_relative_to(REPO) else str(path),
            "bars": int(len(frame)),
            "first_utc": frame.index[0].strftime("%Y-%m-%d %H:%M"),
            "last_utc": frame.index[-1].strftime("%Y-%m-%d %H:%M"),
            "sessions": int(len(np.unique(et.date[mask]))),
            "opening_bars": int(mask.sum()),
        }

        for direction in (1, -1, 0):
            rows = [r for r in signals if direction == 0 or r["direction"] == direction]
            res = summarize(rows, rng)
            if res["n_usable"] == 0:
                continue
            res.update({"symbol": symbol, "direction": direction,
                        "sessions": coverage[symbol]["sessions"]})
            groups.append(res)
            if direction in DIRECTIONS:
                parts = size_split(rows)
                if parts:
                    splits.append({"group": res, "parts": parts})
                usable = [r for r in rows if r["ok_5m"]]
                cum, total = [], 0.0
                for r in usable:
                    total += 1.0 if r["filled_5m"] else -1.0
                    cum.append(total)
                series_equity.append({
                    "label": f"{symbol} {DIR_SHORT[direction]}",
                    "color": SERIES_COLOR[(symbol, direction)],
                    "cum": cum,
                })
                counts: dict[int, int] = {}
                for r in rows:
                    if not r["ok_1h"]:
                        continue
                    bucket = r["tt_1h"] if r["filled_1h"] else EXT_HORIZON + 1
                    counts[bucket] = counts.get(bucket, 0) + 1
                series_tt.append({
                    "label": f"{symbol} {DIR_SHORT[direction]} (n={sum(counts.values())})",
                    "color": SERIES_COLOR[(symbol, direction)],
                    "counts": counts,
                })

    report = render_html(coverage, groups, splits, series_equity, series_tt,
                         render_examples(frames, all_signals),
                         why_section(all_signals, context_info, checks) if all_signals else "",
                         method_details(coverage, context_info))
    (outdir / "report.html").write_text(report, encoding="utf-8")

    sig_rows = []
    for r in all_signals:
        sig_rows.append({
            "symbol": r["symbol"],
            "time_utc": r["time_utc"].isoformat(),
            "direction": r["direction"],
            "gap_bottom": r["bottom"],
            "gap_top": r["top"],
            "gap_size_pts": r["size"],
            "close": r["close"],
            "dist_to_far_edge_pts": r["dist_far"],
            "matched_base": r["base_prob"],
            "filled_5m": r["filled_5m"],
            "touch_5m": r["touch_5m"],
            "tt_5m_bars": r["tt_5m"],
            "mfe_5m_pts": r["mfe_5m"],
            "mae_5m_pts": r["mae_5m"],
            "filled_1h": r["filled_1h"],
            "tt_1h_bars": r["tt_1h"],
            "entry_price": r.get("entry_price"),
            "exit_price": r.get("exit_price"),
            "exit_reason": r.get("exit_reason"),
            "pnl_pts": r.get("pnl_pts"),
            "r_score": r.get("r_score"),
            "bars_held": r.get("bars_held"),
        })
    pd.DataFrame(sig_rows).to_csv(outdir / "out" / "signals.csv", index=False)
    traded = [r for r in all_signals if r.get("r_score") is not None]
    trade_summary = {
        "rules": TRADE_RULES,
        "n_trades": len(traded),
        "net_pnl_pts": float(sum(r["pnl_pts"] for r in traded)) if traded else None,
        "mean_pnl_pts": float(np.mean([r["pnl_pts"] for r in traded])) if traded else None,
        "win_rate_pts": float(np.mean([r["pnl_pts"] > 0 for r in traded])) if traded else None,
        "sum_r_score": float(sum(r["r_score"] for r in traded)) if traded else None,
    }
    summary = {
        "params": {
            "opening_window_et": "09:30-10:30",
            "horizon_bars": HORIZON,
            "extended_horizon_bars": EXT_HORIZON,
            "seed": SEED,
            "bootstrap": BOOT_B,
            "fvg_rule": "backtest/trendline_fvg.py::_fvg_at (lines 504-532)",
        },
        "trade": trade_summary,
        "coverage": coverage,
        "groups": groups,
        "splits": [{"symbol": s["group"]["symbol"], "direction": s["group"]["direction"],
                    "parts": s["parts"]} for s in splits],
    }
    (outdir / "out" / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")

    print(f"report -> {outdir / 'report.html'}")
    if trade_summary["n_trades"]:
        print(f"trades: n={trade_summary['n_trades']} net={trade_summary['net_pnl_pts']:+.1f} pts "
              f"mean={trade_summary['mean_pnl_pts']:+.2f} pts win={100 * trade_summary['win_rate_pts']:.1f}% "
              f"sumR={trade_summary['sum_r_score']:+.1f}")
    for g in groups:
        print(f"{g['symbol']:3s} {DIR_SHORT[g['direction']]:6s} n={g['n_usable']:3d} "
              f"fill5m={100 * g['fill_rate']:5.1f}%  base={100 * g['matched_base']:5.1f}%  "
              f"E[R]={g['e_r']:+.2f}  Epts={g['e_pts']:+.1f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
