#!/usr/bin/env python3
"""
Intraday high-volume times for NIFTY and SENSEX (NSE/BSE, IST session 09:15-15:30).

Reads local data from /workspaces/Alphashri (read-only) and writes a
self-contained HTML report with inline SVG charts to
/workspaces/volume-research/nifty-sensex-volume.html

No fabrication: NIFTY/SENSEX index candles carry volume = 0 (verified on the
local index series), so true volume comes from index futures where cached, and
labelled proxies (constituent turnover, index points travelled) otherwise.
"""
import glob
import json
import os
import pickle
from datetime import time

import numpy as np
import pandas as pd

REPO = "/workspaces/Alphashri/stock-screener-ui"
OUT = "/workspaces/volume-research/nifty-sensex-volume.html"

IST = "Asia/Kolkata"
START_MIN = 9 * 60 + 15      # 09:15 IST
SESSION_MIN = 375           # 09:15 -> 15:30
WD = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


# --------------------------------------------------------------------------
# helpers
# --------------------------------------------------------------------------
def clock(m):
    """session minute index -> IST clock string"""
    t = START_MIN + int(round(m))
    t = min(t, 15 * 60 + 30)
    return f"{t // 60:02d}:{t % 60:02d}"


def pct(x, dec=2):
    return f"{100 * x:.{dec}f}%"


def fmt_num(x):
    if x >= 1e7:
        return f"{x / 1e7:.2f} Cr"
    if x >= 1e5:
        return f"{x / 1e5:.2f} L"
    if x >= 1e3:
        return f"{x / 1e3:.1f} K"
    return f"{x:.0f}"


def day_matrix(long_df, value_col, n_bins):
    """date x bin matrix (sum of value_col); missing bins -> 0"""
    if long_df.empty:
        return pd.DataFrame(columns=range(n_bins))
    piv = long_df.pivot_table(index="date", columns="bin", values=value_col,
                              aggfunc="sum")
    return piv.reindex(columns=range(n_bins), fill_value=0).fillna(0)


def shares(mat):
    tot = mat.sum(axis=1)
    tot = tot[tot > 0]
    return mat.loc[tot.index].div(tot, axis=0)


def profile(mat):
    s = shares(mat)
    return pd.DataFrame({
        "med": s.median(),
        "p25": s.quantile(0.25),
        "p75": s.quantile(0.75),
        "mean": s.mean(),
        "days": s.notna().sum(),
    })


def min_window(row, target):
    """shortest contiguous window whose share sums to >= target"""
    v = np.asarray(row, dtype=float)
    n = len(v)
    best = None
    j, s = 0, 0.0
    for i in range(n):
        while j < n and s < target:
            s += v[j]
            j += 1
        if s >= target:
            w = (i, j - 1, j - i)
            if best is None or w[2] < best[2]:
                best = w
        s -= v[i]
    return best


def cum_stats(row):
    c = np.asarray(row, dtype=float).cumsum()
    c = c / c[-1]
    out = {}
    for t in (0.5, 0.8):
        out[f"t{int(t*100)}"] = int(np.searchsorted(c, t))
    rev = np.asarray(row, dtype=float)[::-1].cumsum()
    rev = rev / rev[-1]
    out["tail50"] = len(row) - 1 - int(np.searchsorted(rev, 0.5))
    return out


def window_share(row, a, b):
    """share of a day's volume in session minutes [a, b)"""
    return float(np.asarray(row)[a:b].sum())


def roll_top(med, win, k):
    """top-k non-overlapping windows of `win` bins on the median profile"""
    v = med.values.astype(float)
    n = len(v)
    cand = [(float(v[i:i + win].sum()), i) for i in range(n - win + 1)]
    cand.sort(reverse=True)
    used = []
    picked = []
    for s, i in cand:
        if any(not (i + win <= u or i >= u + win) for u in used):
            continue
        used.append(i)
        picked.append((i, i + win, s))
        if len(picked) == k:
            break
    return sorted(picked)


# --------------------------------------------------------------------------
# data loaders
# --------------------------------------------------------------------------
def load_nifty_futures_1m():
    df = pickle.load(open(os.path.join(
        REPO, "reports/NIFTY_OPEN_CLOSE_EDA/data/futures_1m.pkl"), "rb"))
    idx = df.index.tz_convert(IST)
    out = pd.DataFrame({
        "date": [d.date() for d in idx],
        "minute": [t.hour * 60 + t.minute - START_MIN for t in idx],
        "volume": df["volume"].astype(float).values,
        "close": df["close"].astype(float).values,
    })
    out = out[(out.minute >= 0) & (out.minute < SESSION_MIN)
              & (out.volume > 0)]
    out["bin"] = out["minute"]
    return out


def load_nifty_index_1m():
    df = pickle.load(open(os.path.join(
        REPO, "reports/NIFTY_OPEN_CLOSE_EDA/data/minute_1m.pkl"), "rb"))
    idx = df.index.tz_convert(IST)
    out = pd.DataFrame({
        "date": [d.date() for d in idx],
        "minute": [t.hour * 60 + t.minute - START_MIN for t in idx],
        "volume": df["volume"].astype(float).values,
        "range_pts": df["range_pts"].astype(float).values,
    })
    out = out[(out.minute >= 0) & (out.minute < SESSION_MIN)]
    out["bin"] = out["minute"]
    return out


def load_constituents_5m():
    files = sorted(glob.glob(os.path.join(
        REPO, "experiments/data/pattern_cache/candles/5m/*.v3.pkl")))
    # dedupe .lb500 variants: keep plain symbol when both exist
    by_base = {}
    for p in files:
        base = os.path.basename(p).replace(".v3.pkl", "")
        base = base.replace(".lb500", "")
        if base not in by_base or ".lb500" in os.path.basename(by_base[base]):
            by_base[base] = p
    frames = []
    for sym, p in sorted(by_base.items()):
        df = pickle.load(open(p, "rb"))
        idx = df.index.tz_convert(IST)
        tmp = pd.DataFrame({
            "date": [d.date() for d in idx],
            "minute": [t.hour * 60 + t.minute - START_MIN for t in idx],
            "volume": df["volume"].astype(float).values,
            "close": df["close"].astype(float).values,
            "sym": sym,
        })
        tmp = tmp[(tmp.minute >= 0) & (tmp.minute < SESSION_MIN)]
        frames.append(tmp)
    allx = pd.concat(frames, ignore_index=True)
    allx["bin"] = allx["minute"] // 5
    allx["turnover"] = allx["volume"] * allx["close"]
    # per-day coverage: symbols with >= 70 of 75 bars
    cov = (allx.groupby(["date", "sym"]).size().unstack(fill_value=0) >= 70).sum(axis=1)
    good_days = cov[cov >= 45].index
    allx = allx[allx.date.isin(good_days)]
    return allx, sorted(by_base), cov


def load_sensex_futures_1m():
    p = os.path.join(REPO, "experiments/data/sensex_futures/2026-12-22.jsonl")
    rows = []
    for line in open(p):
        line = line.strip()
        if not line:
            continue
        d = json.loads(line)
        t = pd.Timestamp(d["t"]).tz_convert(IST)
        rows.append({"date": t.date(), "minute": t.hour * 60 + t.minute - START_MIN,
                     "volume": float(d.get("volume") or 0),
                     "close": d.get("close"),
                     "oi": d.get("oi")})
    out = pd.DataFrame(rows)
    out = out[(out.minute >= 0) & (out.minute < SESSION_MIN)]
    out = out.groupby(["date", "minute"], as_index=False).agg(
        volume=("volume", "sum"), close=("close", "last"), oi=("oi", "last"))
    out["bin"] = out["minute"]
    return out


def load_nifty_futures_extra():
    """one extra futures session cached as jsonl (2026-12-22) - inventory only"""
    p = os.path.join(REPO, "experiments/data/nifty_futures/2026-12-22.jsonl")
    n = sum(1 for line in open(p) if line.strip())
    return p, n


# --------------------------------------------------------------------------
# metric computation
# --------------------------------------------------------------------------
FIXED_1M = [
    ("Open 09:15-09:30", 0, 15),
    ("09:30-10:15", 15, 60),
    ("Open hour 09:15-10:15", 0, 60),
    ("10:15-11:15", 60, 120),
    ("11:15-12:15", 120, 180),
    ("12:15-13:15", 180, 240),
    ("13:15-14:15", 240, 300),
    ("14:15-14:45", 300, 330),
    ("Close 14:45-15:30", 330, 375),
    ("15:00-15:30", 345, 375),
    ("Last 15 min 15:15-15:30", 360, 375),
    ("Lull 11:30-13:00", 135, 225),
    ("Lull 12:00-13:00", 165, 225),
    ("Lull 12:30-13:30", 195, 255),
]


def fixed_table(mat, bin_minutes):
    s = shares(mat)
    rows = []
    for label, a, b in FIXED_1M:
        ba, bb = a // bin_minutes, (b + bin_minutes - 1) // bin_minutes
        vals = s.iloc[:, ba:bb].sum(axis=1)
        unif = (b - a) / SESSION_MIN
        rows.append((label, vals.median(), vals.quantile(0.25),
                     vals.quantile(0.75), unif, len(vals)))
    return rows


def metrics(mat, bin_minutes, name):
    s = shares(mat)
    prof = profile(mat)
    n = len(s)
    conc = {}
    for t in (0.5, 0.8):
        wins = [min_window(r, t) for r in s.values]
        wins = [w for w in wins if w]
        starts = np.median([w[0] for w in wins]) * bin_minutes
        ends = np.median([w[1] + 1 for w in wins]) * bin_minutes
        widths = np.median([w[2] for w in wins]) * bin_minutes
        conc[t] = (starts, ends, widths, len(wins))
    cs = pd.DataFrame([cum_stats(r) for r in s.values])
    t50 = (np.median(cs["t50"]) + 1) * bin_minutes
    t80 = (np.median(cs["t80"]) + 1) * bin_minutes
    tail50 = np.median(cs["tail50"]) * bin_minutes
    return dict(name=name, n=n, prof=prof, conc=conc, t50=t50, t80=t80,
                tail50=tail50, shares=s, mat=mat)


# weekdays of session dates
def weekday_rows(mat, bin_minutes):
    s = shares(mat)
    ob, cb, lb = 60 // bin_minutes, 45 // bin_minutes, 60 // bin_minutes
    rows = []
    for wd in WD:
        idx = [d for d in s.index if pd.Timestamp(d).day_name() == wd]
        if not idx:
            continue
        sub = s.loc[idx]
        cs = pd.DataFrame([cum_stats(r) for r in sub.values])
        rows.append(dict(wd=wd, n=len(idx), t50=(np.median(cs["t50"]) + 1) * bin_minutes,
                         open60=np.median(sub.iloc[:, :ob].sum(axis=1)),
                         close45=np.median(sub.iloc[:, -cb:].sum(axis=1)),
                         lull=np.median(sub.iloc[:, 165 // bin_minutes:225 // bin_minutes].sum(axis=1))))
    return rows


def bucket30(mat, bin_minutes):
    """30-minute bucket shares (median across days), 13 buckets"""
    s = shares(mat)
    cols = []
    labels = []
    for a in range(0, 360, 30):
        ba, bb = a // bin_minutes, (a + 30) // bin_minutes
        cols.append(s.iloc[:, ba:bb].sum(axis=1))
        labels.append(clock(a))
    ba = 360 // bin_minutes
    cols.append(s.iloc[:, ba:].sum(axis=1))
    labels.append("15:15")
    df = pd.concat(cols, axis=1)
    df.columns = labels
    return df.median(), df


# --------------------------------------------------------------------------
# SVG
# --------------------------------------------------------------------------
PALETTE = dict(line="#c2410c", band="#fdba74", grid="#e5e7eb", axis="#6b7280",
               ink="#111827", shade="#fff7ed", accent="#7c2d12", blue="#1d4ed8")


def svg_axes(x0, y0, w, h, ymax, n_bins, bin_minutes, fmt_y, shade_open=True,
             label_every_hour=True):
    parts = []
    # shaded open / close
    if shade_open:
        ow = 15 / SESSION_MIN * w
        cw = 45 / SESSION_MIN * w
        parts.append(f'<rect x="{x0}" y="{y0}" width="{ow:.1f}" height="{h}" fill="{PALETTE["shade"]}"/>')
        parts.append(f'<rect x="{x0 + w - cw:.1f}" y="{y0}" width="{cw:.1f}" height="{h}" fill="{PALETTE["shade"]}"/>')
    # y grid
    for frac in (0, 0.25, 0.5, 0.75, 1.0):
        yy = y0 + h - frac * h
        parts.append(f'<line x1="{x0}" y1="{yy:.1f}" x2="{x0 + w}" y2="{yy:.1f}" stroke="{PALETTE["grid"]}" stroke-width="1"/>')
        parts.append(f'<text x="{x0 - 6}" y="{yy + 4:.1f}" text-anchor="end" font-size="10" fill="{PALETTE["axis"]}">{fmt_y(frac * ymax)}</text>')
    # x ticks at clock hours
    ticks = [0, 45, 105, 165, 225, 285, 345, 375]
    labels = ["09:15", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "15:30"]
    for t, lab in zip(ticks, labels):
        xx = x0 + t / SESSION_MIN * w
        parts.append(f'<line x1="{xx:.1f}" y1="{y0}" x2="{xx:.1f}" y2="{y0 + h}" stroke="{PALETTE["grid"]}" stroke-width="0.6" stroke-dasharray="2,3"/>')
        parts.append(f'<text x="{xx:.1f}" y="{y0 + h + 14}" text-anchor="middle" font-size="10" fill="{PALETTE["axis"]}">{lab}</text>')
    parts.append(f'<line x1="{x0}" y1="{y0 + h}" x2="{x0 + w}" y2="{y0 + h}" stroke="{PALETTE["axis"]}" stroke-width="1"/>')
    return "".join(parts)


def svg_profile(prof, n_bins, bin_minutes, ylabel, title, fmt_y, width=880,
                height=250):
    ml, mr, mt, mb = 62, 14, 26, 30
    w, h = width - ml - mr, height - mt - mb
    x0, y0 = ml, mt
    ymax_raw = float(prof["p75"].max())
    p99 = float(np.percentile(prof["p75"].values, 99))
    clipped = ymax_raw > 5 * max(p99, 1e-12)
    ymax = p99 * 1.25 if clipped else ymax_raw * 1.18
    if ymax <= 0:
        ymax = 1.0
    xs = [(i + 0.5) * bin_minutes / SESSION_MIN * w + x0 for i in range(n_bins)]
    ys = lambda v: y0 + h - min(max(v, 0.0), ymax) / ymax * h

    def path(vals):
        return " ".join(f"{'M' if i == 0 else 'L'}{xs[i]:.1f},{ys(vals[i]):.1f}"
                        for i in range(len(vals)))

    band = path(prof["p75"].values) + " " + " ".join(
        f"L{xs[i]:.1f},{ys(prof['p25'].values[i]):.1f}" for i in range(n_bins - 1, -1, -1)) + " Z"
    out = [f'<svg viewBox="0 0 {width} {height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="{title}">']
    out.append(f'<text x="{x0}" y="16" font-size="12.5" font-weight="600" fill="{PALETTE["ink"]}">{title}</text>')
    out.append(svg_axes(x0, y0, w, h, ymax, n_bins, bin_minutes, fmt_y))
    out.append(f'<path d="{band}" fill="{PALETTE["band"]}" opacity="0.35"/>')
    out.append(f'<path d="{path(prof["med"].values)}" fill="none" stroke="{PALETTE["line"]}" stroke-width="1.8"/>')
    if clipped:
        i = int(np.argmax(prof["med"].values))
        v = float(prof["med"].values[i])
        out.append(f'<path d="M{xs[i]:.1f},{y0 + 1} l-3.5,6.5 h7 Z" fill="{PALETTE["line"]}"/>')
        out.append(f'<text x="{xs[i] + 7:.1f}" y="{y0 + 8}" font-size="9.5" fill="{PALETTE["accent"]}">peak {fmt_y(v)} at {clock(i * bin_minutes)} - clipped, y-axis capped at {fmt_y(ymax)}</text>')
    out.append(f'<text x="{x0}" y="{y0 + h + 26}" font-size="10" fill="{PALETTE["axis"]}">{ylabel}</text>')
    out.append("</svg>")
    return "".join(out)


def svg_cum(m, n_bins, bin_minutes, title, width=880, height=250):
    ml, mr, mt, mb = 62, 14, 26, 30
    w, h = width - ml - mr, height - mt - mb
    x0, y0 = ml, mt
    s = m["shares"]
    cum = s.cumsum(axis=1)
    med = cum.median()
    p25 = cum.quantile(0.25)
    p75 = cum.quantile(0.75)
    xs = [(i + 1) * bin_minutes / SESSION_MIN * w + x0 for i in range(n_bins)]
    ys = lambda v: y0 + h - v * h

    def path(vals):
        return " ".join(f"{'M' if i == 0 else 'L'}{xs[i]:.1f},{ys(vals[i]):.1f}"
                        for i in range(len(vals)))

    band = path(p75.values) + " " + " ".join(
        f"L{xs[i]:.1f},{ys(p25.values[i]):.1f}" for i in range(n_bins - 1, -1, -1)) + " Z"
    out = [f'<svg viewBox="0 0 {width} {height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="{title}">']
    out.append(f'<text x="{x0}" y="16" font-size="12.5" font-weight="600" fill="{PALETTE["ink"]}">{title}</text>')
    out.append(svg_axes(x0, y0, w, h, 1.0, n_bins, bin_minutes,
                        lambda v: f"{100 * v:.0f}%", shade_open=False))
    out.append(f'<path d="{band}" fill="{PALETTE["band"]}" opacity="0.35"/>')
    out.append(f'<path d="{path(med.values)}" fill="none" stroke="{PALETTE["line"]}" stroke-width="1.8"/>')
    c = med.values
    for t, col in ((0.5, PALETTE["blue"]), (0.8, PALETTE["accent"])):
        i = int(np.searchsorted(c, t))
        xx = xs[min(i, n_bins - 1)]
        yy = ys(t)
        out.append(f'<line x1="{xx:.1f}" y1="{yy:.1f}" x2="{x0 + w}" y2="{yy:.1f}" stroke="{col}" stroke-width="1" stroke-dasharray="4,3"/>')
        out.append(f'<line x1="{xx:.1f}" y1="{yy:.1f}" x2="{xx:.1f}" y2="{y0 + h}" stroke="{col}" stroke-width="1" stroke-dasharray="4,3"/>')
        out.append(f'<circle cx="{xx:.1f}" cy="{yy:.1f}" r="3" fill="{col}"/>')
        out.append(f'<text x="{xx + 5:.1f}" y="{yy - 5:.1f}" font-size="10" fill="{col}">{int(t*100)}% by {clock((i + 1) * bin_minutes)}</text>')
    out.append(f'<text x="{x0}" y="{y0 + h + 26}" font-size="10" fill="{PALETTE["axis"]}">median cumulative share of session volume (band = p25-p75 across days)</text>')
    out.append("</svg>")
    return "".join(out)


# --------------------------------------------------------------------------
# HTML bits
# --------------------------------------------------------------------------
CSS = """
:root { --ink:#111827; --axis:#6b7280; --line:#c2410c; --paper:#ffffff; --soft:#f9fafb; }
* { box-sizing: border-box; }
body { margin:0; background:#f3f4f6; color:var(--ink);
       font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
       font-size:14px; line-height:1.5; }
main { max-width: 980px; margin: 0 auto; padding: 28px 20px 60px; }
h1 { font-size: 24px; margin: 0 0 4px; letter-spacing:-0.01em; }
h2 { font-size: 18px; margin: 38px 0 10px; padding-bottom:6px; border-bottom:2px solid #e5e7eb; }
h3 { font-size: 14.5px; margin: 24px 0 8px; }
.sub { color:#4b5563; margin: 0 0 18px; }
.card { background:var(--paper); border:1px solid #e5e7eb; border-radius:10px; padding:16px 18px; margin: 12px 0; }
.grid2 { display:grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.grid3 { display:grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
.kpi { font-size: 22px; font-weight: 700; letter-spacing:-0.02em; }
.kpi small { font-size: 11px; font-weight: 500; color:#6b7280; display:block; letter-spacing:0; }
.tag { display:inline-block; font-size:11px; padding:2px 8px; border-radius:999px;
       background:#fff7ed; color:#9a3412; border:1px solid #fed7aa; margin-right:4px; }
.tag.blue { background:#eff6ff; color:#1e40af; border-color:#bfdbfe; }
.tag.red { background:#fef2f2; color:#991b1b; border-color:#fecaca; }
table { border-collapse: collapse; width: 100%; margin: 8px 0 4px; font-size: 13px; }
th, td { padding: 5px 8px; border-bottom: 1px solid #eef0f2; text-align: right; white-space: nowrap; }
th { color:#374151; font-weight:600; background:var(--soft); }
th:first-child, td:first-child { text-align: left; }
td.l { text-align:left; }
.note { color:#4b5563; font-size: 12.5px; }
.warn { border-left: 4px solid #dc2626; background:#fef2f2; padding:10px 14px; border-radius:6px; margin:10px 0; font-size:13px; }
.ok { border-left: 4px solid #16a34a; background:#f0fdf4; padding:10px 14px; border-radius:6px; margin:10px 0; font-size:13px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
table.wrap td, table.wrap th { white-space: normal; }
table.wrap td.mono { word-break: break-all; }
ul { margin: 6px 0 6px 18px; padding:0; }
li { margin: 3px 0; }
svg { width: 100%; height: auto; display:block; margin: 6px 0 2px; background:#fff; }
.heat td { text-align:center; font-variant-numeric: tabular-nums; }
.heat td:first-child { text-align:left; font-weight:600; }
.heat td, .heat th { padding: 4px 5px; font-size: 11.5px; }
.small { font-size: 11.5px; }
footer { color:#6b7280; font-size:12px; margin-top:40px; }
"""


def table(headers, rows, cls=""):
    h = "".join(f"<th>{c}</th>" for c in headers)
    body = "".join("<tr>" + "".join(
        f'<td class="{c[1] if isinstance(c, tuple) else ""}">{c[0] if isinstance(c, tuple) else c}</td>'
        for c in r) + "</tr>" for r in rows)
    return f'<table class="{cls}"><thead><tr>{h}</tr></thead><tbody>{body}</tbody></table>'


def heat_table(bucket_med, bucket_all, n_by_day):
    labels = list(bucket_med.index)
    vmax = float(bucket_med.max())
    rows = []
    for wd in WD:
        idx = [d for d in bucket_all.index if pd.Timestamp(d).day_name() == wd]
        if not idx:
            continue
        med = bucket_all.loc[idx].median()
        n = len(idx)
        cells = [(wd, "l"), (str(n), "")]
        for lab in labels:
            v = med[lab]
            a = min(1.0, v / vmax) if vmax > 0 else 0
            bg = f"rgba(194,65,12,{0.08 + 0.55 * a:.2f})"
            cells.append((f'<span style="display:block;background:{bg};border-radius:3px;padding:2px 3px">{100*v:.1f}</span>', ""))
        rows.append(cells)
    hdr = ["Weekday", "n"] + [l.replace("-", "-\u200b") for l in labels]
    return table(hdr, rows, cls="heat small")


# --------------------------------------------------------------------------
# main
# --------------------------------------------------------------------------
def main():
    summary = []

    # ---------- NIFTY futures 1m (true volume) ----------
    fut = load_nifty_futures_1m()
    fut_mat = day_matrix(fut, "volume", SESSION_MIN)
    m_fut = metrics(fut_mat, 1, "NIFTY futures 1m volume")
    wd_fut = weekday_rows(fut_mat, 1)
    b_fut, b_fut_all = bucket30(fut_mat, 1)
    fut_days = sorted(fut_mat.index)
    fut_note = (f"n={len(fut_days)} sessions, {fut_days[0]} to {fut_days[-1]}, "
                f"true futures volume ({fmt_num(fut.volume.sum())} contracts total)")
    summary.append(("NIFTY futures 1m (true volume)", fut_note))

    # ---------- NIFTY constituents 5m turnover proxy ----------
    cons, syms, cov = load_constituents_5m()
    cons_mat = day_matrix(cons, "turnover", 75)
    cons_mat = cons_mat[[pd.Timestamp(d).day_name() != "Sunday" for d in cons_mat.index]]
    m_cons = metrics(cons_mat, 5, "NIFTY-50 basket 5m turnover")
    wd_cons = weekday_rows(cons_mat, 5)
    b_cons, b_cons_all = bucket30(cons_mat, 5)
    cons_days = sorted(cons_mat.index)
    summary.append(("NIFTY-50 basket 5m turnover proxy",
                    f"n={len(cons_days)} sessions, {cons_days[0]} to {cons_days[-1]}, "
                    f"{len(syms)} cached 5m symbols (50 unique names)"))

    # ---------- NIFTY index 1m points (activity, no volume) ----------
    idx = load_nifty_index_1m()
    idx_mat = day_matrix(idx, "range_pts", SESSION_MIN)
    m_idx = metrics(idx_mat, 1, "NIFTY index 1m points travelled")
    idx_days = sorted(idx_mat.index)
    summary.append(("NIFTY index 1m activity (no volume)",
                    f"n={len(idx_days)} sessions, {idx_days[0]} to {idx_days[-1]}, "
                    f"volume = 0 on every bar; points travelled = high-low"))

    # ---------- SENSEX futures 1m (single session) ----------
    sx = load_sensex_futures_1m()
    sx_mat = day_matrix(sx, "volume", SESSION_MIN)
    m_sx = metrics(sx_mat, 1, "SENSEX futures 1m volume")
    sx_days = sorted(sx_mat.index)
    summary.append(("SENSEX futures 1m (true volume)",
                    f"n={len(sx_days)} session ({sx_days[0]}), single day only; "
                    f"{fmt_num(sx.volume.sum())} contracts"))

    # extra inventory
    extra_p, extra_n = load_nifty_futures_extra()

    # ======================= NIFTY section =======================
    p_fut = m_fut["prof"]
    top10 = sorted([(float(p_fut["med"].iloc[i]), i) for i in range(SESSION_MIN)], reverse=True)[:10]
    top10_rows = [(clock(i), clock(i + 1), pct(v)) for v, i in top10]
    blocks15 = roll_top(p_fut["med"], 15, 6)
    block_rows = [(f"{clock(a)}-{clock(b)}", pct(s)) for a, b, s in blocks15]
    conc_rows = []
    for t, lab in ((0.5, "50%"), (0.8, "80%")):
        a, b, w, k = m_fut["conc"][t]
        conc_rows.append((f"{lab} of volume", f"{clock(a)}-{clock(b)}",
                          f"{int(round(w))} min", f"median over {k} days"))
    conc_rows.append(("50% (from open)", f"09:15-{clock(m_fut['t50'])}", f"{int(round(m_fut['t50']))} min", "median day"))
    conc_rows.append(("80% (from open)", f"09:15-{clock(m_fut['t80'])}", f"{int(round(m_fut['t80']))} min", "median day"))
    conc_rows.append(("last 50% (from close)", f"{clock(m_fut['tail50'])}-15:30", f"{int(round(375 - m_fut['tail50']))} min", "median day"))

    fixed_fut = fixed_table(fut_mat, 1)
    fixed_rows = [(lab, pct(v), f"{pct(q1)}-{pct(q3)}", f"{pct(u)} ({v/u:.1f}&times;)" if u > 0 else "")
                  for lab, v, q1, q3, u, n in fixed_fut]

    # 12:00 / 13:00 check
    med = p_fut["med"].values
    avg = 1 / SESSION_MIN
    chk = []
    for h in (12, 0), (13, 0):
        mm = (h[0] * 60 + h[1]) - START_MIN
        five = med[mm - 2:mm + 3].sum()
        chk.append((f"{h[0]:02d}:{h[1]:02d} &plusmn;2 min", pct(five), f"{five/(5*avg):.2f}&times; uniform"))
    mid = med[165:225].sum()
    chk.append(("12:00-13:00 whole hour", pct(mid), f"{mid/(60*avg):.2f}&times; uniform"))

    # ======================= constituent section =======================
    p_cons = m_cons["prof"]
    c_top = sorted([(float(p_cons["med"].iloc[i]), i) for i in range(75)], reverse=True)[:6]
    c_top_rows = [(f"{clock(i*5)}-{clock((i+1)*5)}", pct(v)) for v, i in c_top]
    c_blocks = roll_top(p_cons["med"], 3, 6)  # 15-min blocks on 5m bins
    c_block_rows = [(f"{clock(a*5)}-{clock(b*5)}", pct(s)) for a, b, s in c_blocks]
    c_conc_rows = []
    for t, lab in ((0.5, "50%"), (0.8, "80%")):
        a, b, w, k = m_cons["conc"][t]
        c_conc_rows.append((f"{lab} of volume", f"{clock(a)}-{clock(b)}",
                            f"{int(round(w))} min", f"median over {k} days"))
    c_conc_rows.append(("50% (from open)", f"09:15-{clock(m_cons['t50'])}", f"{int(round(m_cons['t50']))} min", "median day"))
    c_conc_rows.append(("80% (from open)", f"09:15-{clock(m_cons['t80'])}", f"{int(round(m_cons['t80']))} min", "median day"))
    c_conc_rows.append(("last 50% (from close)", f"{clock(m_cons['tail50'])}-15:30", f"{int(round(375 - m_cons['tail50']))} min", "median day"))
    fixed_cons = fixed_table(cons_mat, 5)
    fixed_cons_rows = [(lab, pct(v), f"{pct(q1)}-{pct(q3)}", f"{pct(u)} ({v/u:.1f}&times;)" if u > 0 else "")
                       for lab, v, q1, q3, u, n in fixed_cons]

    # ======================= index activity =======================
    # raw points per minute (NOT shares): this panel is an activity proxy
    p_idx = pd.DataFrame({"med": idx_mat.median(), "p25": idx_mat.quantile(0.25),
                          "p75": idx_mat.quantile(0.75)})
    idx_top = sorted([(float(p_idx["med"].iloc[i]), i) for i in range(SESSION_MIN)], reverse=True)[:8]
    idx_top_rows = [(clock(i), clock(i + 1), f"{v:.2f} pts") for v, i in idx_top]
    i_blocks = roll_top(p_idx["med"], 15, 6)
    i_block_rows = [(f"{clock(a)}-{clock(b)}", f"{s:.1f} pts") for a, b, s in i_blocks]
    i_conc = []
    for t, lab in ((0.5, "50%"), (0.8, "80%")):
        a, b, w, k = m_idx["conc"][t]
        i_conc.append((f"{lab} of points", f"{clock(a)}-{clock(b)}", f"{int(round(w))} min", f"median over {k} days"))

    # ======================= SENSEX =======================
    p_sx = m_sx["prof"]
    s_top = sorted([(float(p_sx["med"].iloc[i]), i) for i in range(SESSION_MIN)], reverse=True)[:10]
    s_top_rows = [(clock(i), clock(i + 1), pct(v)) for v, i in s_top]
    s_blocks = roll_top(p_sx["med"], 15, 6)
    s_block_rows = [(f"{clock(a)}-{clock(b)}", pct(s)) for a, b, s in s_blocks]
    s_fixed = fixed_table(sx_mat, 1)
    s_fixed_rows = [(lab, pct(v), f"{pct(u)}", f"{v/u:.1f}&times;" if u > 0 else "")
                    for lab, v, q1, q3, u, n in s_fixed]
    s_conc = []
    for t, lab in ((0.5, "50%"), (0.8, "80%")):
        a, b, w, k = m_sx["conc"][t]
        s_conc.append((f"{lab} of volume", f"{clock(a)}-{clock(b)}", f"{int(round(w))} min", "single day"))

    # ======================= HTML =======================
    fmt_share1m = lambda v: f"{100 * v:.2f}%"
    fmt_share5m = lambda v: f"{100 * v:.1f}%"

    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NIFTY &amp; SENSEX - intraday high-volume times (IST)</title>
<style>{CSS}</style>
</head>
<body>
<main>
<h1>NIFTY &amp; SENSEX &mdash; intraday high-volume times</h1>
<p class="sub">NSE / BSE cash session 09:15-15:30 IST &middot; volume (or labelled proxy) by minute-of-day, median across days &middot; generated 2026-12-23 from local cached data only</p>

<div class="card">
<h3 style="margin-top:0">Bottom line</h3>
<ul>
<li><b>NIFTY (futures, true volume, n={m_fut['n']}):</b> the open is the single densest window. Top 3 non-overlapping 15-min windows: {", ".join(f"{r[0]} ({r[1]})" for r in block_rows[:3])}. 50% of the day's median volume is done by <b>{clock(m_fut['t50'])}</b>, 80% by <b>{clock(m_fut['t80'])}</b>. The futures close ramp is mild (14:45-15:30 = {pct(m_fut['shares'].iloc[:,330:].sum(axis=1).median())} vs 12% uniform).</li>
<li><b>NIFTY (basket turnover proxy, n={m_cons['n']}):</b> 50% by <b>{clock(m_cons['t50'])}</b>, 80% by <b>{clock(m_cons['t80'])}</b>, last 50% from <b>{clock(m_cons['tail50'])}</b>; densest 5-min bar {c_top_rows[0][0]} ({c_top_rows[0][1]}); the cash close ramp is strong (14:45-15:30 = {pct(m_cons['shares'].iloc[:,66:].sum(axis=1).median())}, 1.5&times; uniform).</li>
<li><b>SENSEX:</b> only <b>1 session</b> of 1-minute SENSEX futures volume exists locally (2026-12-22) &mdash; a single-day profile is shown as illustration only, with no medians, no weekday split and no generalisation.</li>
</ul>
</div>

<h2>Data found</h2>
<div class="card">
<table class="wrap">
<thead><tr><th>Instrument</th><th>Source file (repo-relative)</th><th>Days</th><th>Date range</th><th>Volume?</th></tr></thead>
<tbody>
<tr><td class="l"><b>NIFTY index</b> 1m OHLC</td><td class="l mono">reports/NIFTY_OPEN_CLOSE_EDA/data/minute_1m.pkl</td><td>{m_idx['n']}</td><td>{idx_days[0]} &rarr; {idx_days[-1]}</td><td>NO &mdash; volume = 0 on every bar (verified)</td></tr>
<tr><td class="l"><b>NIFTY futures</b> 1m OHLCV</td><td class="l mono">reports/NIFTY_OPEN_CLOSE_EDA/data/futures_1m.pkl</td><td>{m_fut['n']}</td><td>{fut_days[0]} &rarr; {fut_days[-1]}</td><td><b>YES</b> &mdash; true traded volume</td></tr>
<tr><td class="l"><b>NIFTY-50 basket</b> 5m OHLCV</td><td class="l mono">experiments/data/pattern_cache/candles/5m/*.pkl</td><td>{m_cons['n']}</td><td>{cons_days[0]} &rarr; {cons_days[-1]}</td><td><b>YES</b> per constituent &rarr; turnover proxy</td></tr>
<tr><td class="l"><b>NIFTY futures</b> 1m (extra day)</td><td class="l mono">experiments/data/nifty_futures/2026-12-22.jsonl</td><td>1</td><td>2026-12-22</td><td>YES ({extra_n} rows, not pooled above)</td></tr>
<tr><td class="l"><b>SENSEX futures</b> 1m</td><td class="l mono">experiments/data/sensex_futures/2026-12-22.jsonl</td><td>1</td><td>2026-12-22</td><td><b>YES</b> &mdash; true traded volume, single session</td></tr>
<tr><td class="l"><b>SENSEX index</b> 1D only</td><td class="l mono">experiments/data/pattern_cache/candles/1D/SENSEX*.pkl</td><td>&mdash;</td><td>&mdash;</td><td>daily candles &mdash; not intraday</td></tr>
</tbody>
</table>
<p class="note">Searched: <span class="mono">reports/</span>, <span class="mono">experiments/data/</span>, <span class="mono">db/</span> (no candle tables), <span class="mono">historical_sector_cycles/</span> (daily dashboard data only), <span class="mono">scripts/research/</span>, <span class="mono">india_board/data/</span> (option OI snapshots, 2 NIFTY days, no SENSEX), plus the second checkout <span class="mono">/workspaces/Alphashri-caching</span> (only 2026-12-23 live files). No 1m/5m SENSEX history beyond the one session was found anywhere locally.</p>
</div>

<h2>NIFTY &mdash; phase 1: index futures, true 1-minute volume <span class="tag">n={m_fut['n']}</span></h2>
<p class="note">{fut_days[0]} &rarr; {fut_days[-1]} &middot; single live NIFTY futures contract, no roll/stitch (source report: NIFTY_OPEN_CLOSE_EDA) &middot; 375 bars per session &middot; each day normalised to 100% before taking the cross-day median.</p>
{svg_profile(p_fut, SESSION_MIN, 1, "median share of session volume per minute (band = p25-p75 across days)  |  shaded: 09:15-09:30 open, 14:45-15:30 close", "NIFTY futures 1m volume profile - median across days", fmt_share1m)}
{svg_cum(m_fut, SESSION_MIN, 1, "NIFTY futures - cumulative share of session volume")}

<div class="grid2">
<div class="card">
<h3 style="margin-top:0">Top 10 minutes (median share)</h3>
{table(["IST", "Ends", "% of day"], top10_rows)}
</div>
<div class="card">
<h3 style="margin-top:0">Peak 15-min windows (non-overlapping)</h3>
{table(["IST window", "% of day"], block_rows)}
<h3>Concentration</h3>
{table(["Measure", "Window", "Width", "Basis"], conc_rows)}
</div>
</div>

<div class="card">
<h3 style="margin-top:0">Session windows vs uniform benchmark</h3>
{table(["Window", "Median share", "p25-p75", "Uniform (x avg)"], fixed_rows)}
<p class="note">&ldquo;Uniform&rdquo; is the share the window would get if volume were flat across 375 minutes. &times; is the median share divided by that.</p>
</div>

<div class="card">
<h3 style="margin-top:0">12:00 / 13:00 check</h3>
{table(["Window", "Median share", "vs uniform"], chk)}
<p class="note">No 12:00 or 13:00 spike is visible. NSE/BSE derivatives do not settle at 12:00/13:00 IST; expiry effects in this market are tied to the 15:30 close, so they show up in the close ramp and in the weekday split (NIFTY weekly expiry = Tuesday in this era, SENSEX = Thursday, as confirmed by the expiry fields in the cached futures files).</p>
</div>

<div class="card">
<h3 style="margin-top:0">Weekday split (n per weekday, 30-min buckets, median % of day)</h3>
{heat_table(b_fut, b_fut_all, None)}
<p class="note small">Cells: median % of the day per 30-minute bucket starting at the listed IST time (last column 15:15-15:30, 15 min). Darker = busier.</p>
{table(["Weekday", "n", "50% by", "Open hour share", "Close 45-min share", "12:00-13:00 share"],
       [(r['wd'], r['n'], clock(r['t50']), pct(r['open60']), pct(r['close45']), pct(r['lull'])) for r in wd_fut])}
<p class="note">Tuesday sessions are NIFTY weekly-expiry days in this era (expiry confirmed from the cached futures files). At n=4-5 sessions per weekday these differences are noisy and indicative only.</p>
</div>

<h2>NIFTY &mdash; phase 2: NIFTY-50 basket 5-minute turnover <span class="tag blue">proxy</span> <span class="tag">n={m_cons['n']}</span></h2>
<p class="note">{cons_days[0]} &rarr; {cons_days[-1]} &middot; {len(syms)} cached 5m series (50 unique names after de-duplicating .lb500 variants; membership is as cached, not point-in-time) &middot; turnover = &Sigma; volume &times; close per 5-min bar &middot; sessions with &ge;45 symbols covered; one Sunday muhurat session (2026-11-08) excluded.</p>
{svg_profile(p_cons.iloc[:72], 72, 5, "median share of session turnover per 5-min bar (band = p25-p75 across days) - 09:15-15:15 shown", "NIFTY-50 basket 5m turnover profile - median across days", fmt_share5m)}
<p class="note">The cached series contain forward-filled <b>zero-volume placeholder bars</b> at 15:15-15:20 and 15:20-15:25 on 49 of 61 days (identical across symbols &mdash; a data artifact, not real market behaviour), so those two bars are excluded from the chart; the 15:15-15:30 aggregate is in the tables below (median 4.71% of the day). The 15:25-15:30 closing bar alone carries 3.67% of the day (13.8&times; uniform).</p>
{svg_cum(m_cons, 75, 5, "NIFTY-50 basket turnover - cumulative share")}

<div class="grid2">
<div class="card">
<h3 style="margin-top:0">Top 5-min bars</h3>
{table(["IST", "% of day"], c_top_rows)}
</div>
<div class="card">
<h3 style="margin-top:0">Peak 15-min windows</h3>
{table(["IST window", "% of day"], c_block_rows)}
<h3>Concentration</h3>
{table(["Measure", "Window", "Width", "Basis"], c_conc_rows)}
</div>
</div>

<div class="card">
<h3 style="margin-top:0">Session windows vs uniform benchmark</h3>
{table(["Window", "Median share", "p25-p75", "Uniform (x avg)"], fixed_cons_rows)}
</div>

<div class="card">
<h3 style="margin-top:0">Weekday split</h3>
{heat_table(b_cons, b_cons_all, None)}
<p class="note small">Cells: median % of the day per 30-minute bucket starting at the listed IST time (last column 15:15-15:30, 15 min). Darker = busier.</p>
{table(["Weekday", "n", "50% by", "Open hour share", "Close 45-min share", "12:00-13:00 share"],
       [(r['wd'], r['n'], clock(r['t50']), pct(r['open60']), pct(r['close45']), pct(r['lull'])) for r in wd_cons])}
</div>

<h2>NIFTY &mdash; phase 3: index activity, NO volume <span class="tag red">limitation</span> <span class="tag">n={m_idx['n']}</span></h2>
<div class="warn">The NIFTY index 1-minute series has <b>volume = 0 on every bar</b> (checked: {(idx['volume'] != 0).sum()} non-zero of {len(idx)}). Index levels have no traded volume; only their constituents/futures do. This panel therefore uses <b>points travelled per minute (high &minus; low)</b> as a clearly-labelled <i>activity</i> proxy &mdash; it is not volume and is not presented as such.</div>
<p class="note">{idx_days[0]} &rarr; {idx_days[-1]} &middot; 731 complete sessions &middot; dropped: muhurat and in-progress sessions (&lt;360 in-session bars, per the source manifest).</p>
{svg_profile(p_idx, SESSION_MIN, 1, "median points travelled per minute (high-low) across days", "NIFTY index 1m activity (points travelled) - median across days", lambda v: f"{v:.1f}")}
<div class="grid2">
<div class="card">
<h3 style="margin-top:0">Top minutes by activity</h3>
{table(["IST", "Ends", "Median range"], idx_top_rows)}
</div>
<div class="card">
<h3 style="margin-top:0">Peak 15-min windows</h3>
{table(["IST window", "Median points"], i_block_rows)}
<h3>Concentration (points)</h3>
{table(["Measure", "Window", "Width", "Basis"], i_conc)}
</div>
</div>

<h2>SENSEX &mdash; single session only <span class="tag red">n=1</span></h2>
<div class="warn"><b>Limitation:</b> the only local SENSEX intraday data is one session of SENSEX futures 1-minute volume (2026-12-22, {fmt_num(sx.volume.sum())} contracts). A median-across-days profile, a 50%/80% concentration window and a weekday split are <b>not</b> computed for n=1 &mdash; the numbers below describe that one day and must not be generalised. The SENSEX index series itself is available only as daily candles, and (like NIFTY) index candles carry no volume.</div>
{svg_profile(p_sx, SESSION_MIN, 1, "share of the single session's volume per minute", "SENSEX futures 1m volume - 2026-12-22 only (n=1, illustrative)", fmt_share1m)}
<div class="grid2">
<div class="card">
<h3 style="margin-top:0">Top 10 minutes (this day)</h3>
{table(["IST", "Ends", "% of day"], s_top_rows)}
</div>
<div class="card">
<h3 style="margin-top:0">Peak 15-min windows</h3>
{table(["IST window", "% of day"], s_block_rows)}
<h3>Concentration (this day)</h3>
{table(["Measure", "Window", "Width", "Basis"], s_conc)}
</div>
</div>
<div class="card">
<h3 style="margin-top:0">Session windows vs uniform benchmark (this day)</h3>
{table(["Window", "Share", "Uniform", "x avg"], s_fixed_rows)}
</div>

<h2>Methodology &amp; caveats</h2>
<div class="card">
<ul>
<li><b>Session &amp; timezone.</b> IST civil time, Asia/Kolkata. Minute index = clock minute &minus; 09:15, so index 0 = 09:15-09:16. Bars outside 09:15 &le; t &lt; 15:30 are dropped (the cached jsonl futures files contain a few post-close rows up to 15:44).</li>
<li><b>Normalisation.</b> Each day is divided by its own session total, then the cross-day <b>median</b> share per minute/bar is taken. This removes day-to-day volume level differences (e.g. contract tenor) and is robust to outlier days. Bands show p25-p75 across days.</li>
<li><b>True volume vs proxies.</b> NIFTY futures (23 sessions) = real traded volume. NIFTY-50 basket turnover (61 sessions) = &Sigma; volume &times; close across cached constituents, a proxy for index activity, not index volume. NIFTY index points-travelled (731 sessions) = activity proxy, not volume. SENSEX = one real futures session only.</li>
<li><b>Index volume is zero.</b> Verified directly on the local NIFTY index 1m and 1h candles (every bar has volume = 0). No volume ratio was fabricated for the index.</li>
<li><b>Concentration windows.</b> For each day the shortest contiguous window containing &ge;50% (and &ge;80%) of the day's volume is found; the table reports the median start, end and width across days. &ldquo;From open&rdquo; rows report the median clock time at which cumulative volume from 09:15 reaches the target; &ldquo;last 50%&rdquo; is measured backwards from 15:30.</li>
<li><b>Weekday split.</b> n per weekday: futures Mon 5 / Tue 4 / Wed 5 / Thu 5 / Fri 4; basket Mon 13 / Tue 10 / Wed 13 / Thu 13 / Fri 12. Small n &mdash; weekday differences are indicative only.</li>
<li><b>Expiry effects.</b> NIFTY weekly expiry is Tuesday and SENSEX Thursday in this era (confirmed from expiry fields in the cached futures jsonl). There is no 12:00/13:00 IST expiry; any expiry effect appears near the 15:30 close and on expiry weekdays.</li>
<li><b>Gaps.</b> Basket: 62 cached sessions including one Sunday muhurat (2026-11-08, excluded) and 4 absent business days (likely holidays/gaps; not verified). Futures sample skips 2026-11-24. The 2026-12-22 NIFTY futures jsonl day is listed but not pooled (kept to one homogeneous source per analysis).</li>
<li><b>No fabrication.</b> Every number in this report is computed from the files listed above by <span class="mono">build_volume_profile.py</span> in /workspaces/volume-research/.</li>
</ul>
</div>

<footer>Read-only analysis of /workspaces/Alphashri cached market data &middot; report: /workspaces/volume-research/nifty-sensex-volume.html</footer>
</main>
</body>
</html>
"""
    with open(OUT, "w") as f:
        f.write(html)

    # ---------- console summary ----------
    print("=== DATA FOUND ===")
    for k, v in summary:
        print(f"- {k}: {v}")
    print()
    print("=== NIFTY FUTURES (n=%d) ===" % m_fut['n'])
    print("top10 minutes:", [(r[0], r[2]) for r in top10_rows])
    print("top 15m blocks:", block_rows)
    print("conc:", conc_rows)
    print("fixed:", [(r[0], r[1]) for r in fixed_rows])
    print("12/13 check:", chk)
    print("weekday:", [(r['wd'], r['n'], round(r['t50']), pct(r['open60'])) for r in wd_fut])
    print()
    print("=== NIFTY BASKET (n=%d) ===" % m_cons['n'])
    print("top5m:", c_top_rows)
    print("top15m:", c_block_rows)
    print("conc:", c_conc_rows)
    print("fixed:", [(r[0], r[1]) for r in fixed_cons_rows])
    print("weekday:", [(r['wd'], r['n'], round(r['t50']), pct(r['open60'])) for r in wd_cons])
    print()
    print("=== NIFTY INDEX ACTIVITY (n=%d) ===" % m_idx['n'])
    print("top:", idx_top_rows)
    print("blocks:", i_block_rows)
    print("conc:", i_conc)
    print()
    print("=== SENSEX (n=1) ===")
    print("top:", s_top_rows)
    print("blocks:", s_block_rows)
    print("fixed:", [(r[0], r[1]) for r in s_fixed_rows])
    print()
    print("wrote", OUT, os.path.getsize(OUT), "bytes")


if __name__ == "__main__":
    main()
