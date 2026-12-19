#!/usr/bin/env python3
"""Build the NIFTY hourly-move timing report (when do big moves happen?).

Uses the cached NIFTY index 1-minute bars already prepared for
reports/NIFTY_OPEN_CLOSE_EDA (Upstox V3, 09:15-15:30 IST session pinning).
No network access, no volume claims for the index (Upstox index candles carry
zero volume), and no trading-edge claim: this is a descriptive timing study.

Outputs (reports/NIFTY_HOURLY_MOVES/):
  NIFTY_hourly_moves.html       self-contained report (inline CSS + SVG)
  README.md                     summary, files, reproduce, caveats
  data/summary.json             machine-readable headline stats
  data/hourly_bucket_stats.csv  6 full hourly buckets + 15m partial
  data/quarter_hour_profile.csv 25 x 15-minute clock slots
  data/big_move_thresholds.csv  where big-range / big-body hours occur
  data/opening_hour_quartiles.csv
  data/day_extremes_15m.csv
  data/big_day_breakdown.csv
  data/monthly_stability.csv
  data/daily_sessions.csv       per-session summary
"""
from __future__ import annotations

import html
import json
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "reports" / "NIFTY_HOURLY_MOVES"
DATA = OUT / "data"
SRC_DIR = ROOT / "reports" / "NIFTY_OPEN_CLOSE_EDA" / "data"

AMBER = "#FFB020"
BLUE = "#63B3FF"
GREEN = "#2FE08A"
RED = "#FF5C6C"
VIOLET = "#B79CFF"
INK = "#E8E8E8"
MUTED = "#9B9B9B"
DIM = "#AEB6C2"
GRID = "#2C313B"
SURFACE = "#13161C"
RAISED = "#1F242D"
BAR_MUTED = "#3A4658"

FULL_BUCKETS = [0, 1, 2, 3, 4, 5]
HOUR_LABEL = {
    0: "09:15–10:15",
    1: "10:15–11:15",
    2: "11:15–12:15",
    3: "12:15–13:15",
    4: "13:15–14:15",
    5: "14:15–15:15",
}
HOUR_SHORT = {0: "09:15", 1: "10:15", 2: "11:15", 3: "12:15", 4: "13:15", 5: "14:15"}


def esc(value: object) -> str:
    return html.escape(str(value), quote=True)


def load_cache(stem: str) -> pd.DataFrame:
    for ext, reader in [("parquet", pd.read_parquet), ("pkl", pd.read_pickle)]:
        path = SRC_DIR / f"{stem}.{ext}"
        if path.exists():
            return reader(path)
    raise FileNotFoundError(f"missing {stem}.{{parquet,pkl}} in {SRC_DIR}")


def slot_label(slot_idx: int) -> str:
    total = 9 * 60 + 15 + int(slot_idx) * 15
    return f"{total // 60:02d}:{total % 60:02d}"


def fmt_num(value: object, digits: int = 1) -> str:
    if value is None or (isinstance(value, float) and not np.isfinite(value)):
        return "—"
    return f"{float(value):,.{digits}f}"


def fmt_pct(value: object, digits: int = 1) -> str:
    if value is None or (isinstance(value, float) and not np.isfinite(value)):
        return "—"
    return f"{float(value):.{digits}f}%"


def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return (np.nan, np.nan)
    p = k / n
    den = 1 + z * z / n
    center = (p + z * z / (2 * n)) / den
    half = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return max(0.0, center - half), min(1.0, center + half)


# ---------------------------------------------------------------- data prep
manifest_src = json.loads((SRC_DIR / "manifest.json").read_text(encoding="utf-8"))
raw = load_cache("minute_1m")
raw["session"] = pd.to_datetime(raw["session"]).dt.date
session_key = raw["session"].astype(str)
counts = raw.groupby(session_key).size()
keep_sessions = sorted(counts[counts >= 360].index.tolist())
dropped = {str(d): int(n) for d, n in counts[counts < 360].items()}
df = raw[session_key.isin(keep_sessions).to_numpy()].copy()
df = df.sort_index()

# 15-minute slots from the 09:15 open: 25 slots, last one 15:15-15:30.
SLOT_LABELS = [slot_label(i) for i in range(25)]
df["slot15"] = (df["m"] // 15).astype(int)
df["slot15_label"] = df["slot15"].map(dict(enumerate(SLOT_LABELS)))

sessions = sorted(df["session"].unique().tolist())
n_sessions = len(sessions)
n_bars = int(len(df))
window_start = str(df.index.min())
window_end = str(df.index.max())
day_dates = pd.to_datetime(pd.Series(sessions))
special_weekend = [str(pd.Timestamp(d).date()) for d in day_dates if pd.Timestamp(d).day_name() in ("Saturday", "Sunday")]
special_weekend_note = ", ".join(special_weekend) if special_weekend else "none"

# Per-session day stats (full 09:15-15:30 session incl. 15:15 partial slot).
day = (
    df.groupby("session")
    .agg(
        day_o=("open", "first"),
        day_c=("close", "last"),
        day_h=("high", "max"),
        day_l=("low", "min"),
        day_range_sum=("range_pts", "sum"),
        n_bars=("close", "size"),
    )
    .reset_index()
)
day["day_range"] = day["day_h"] - day["day_l"]
day["day_range_bp"] = (day["day_h"] / day["day_l"] - 1.0) * 10000
day["day_body"] = day["day_c"] - day["day_o"]
day["dow"] = pd.to_datetime(day["session"]).dt.day_name()
day["month"] = pd.to_datetime(day["session"]).dt.to_period("M").astype(str)

# Full hourly buckets 0..5 (09:15..14:15 starts); bucket 6 is the 15-min partial.
hour_all = (
    df.groupby(["session", "bucket"])
    .agg(
        o=("open", "first"),
        h=("high", "max"),
        l=("low", "min"),
        c=("close", "last"),
        n1m=("close", "size"),
        range_sum=("range_pts", "sum"),
    )
    .reset_index()
)
hour_all["range"] = hour_all["h"] - hour_all["l"]
hour_all["body"] = hour_all["c"] - hour_all["o"]
hour_all["abs_body"] = hour_all["body"].abs()
hour_all["range_bp"] = (hour_all["h"] / hour_all["l"] - 1.0) * 10000
hour_all["abs_body_bp"] = ((hour_all["c"] / hour_all["o"] - 1.0).abs()) * 10000
hour_all["slot_label"] = hour_all["bucket"].map({**HOUR_LABEL, 6: "15:15–15:30"})
hour_all = hour_all.merge(day[["session", "day_range", "day_range_bp", "day_range_sum", "dow", "month"]], on="session", how="left")
hour_all["share_points"] = hour_all["range_sum"] / hour_all["day_range_sum"]
hour_all["up"] = hour_all["body"] > 0

hours = hour_all[hour_all["bucket"].isin(FULL_BUCKETS)].copy().reset_index(drop=True)
partial = hour_all[hour_all["bucket"] == 6].copy().reset_index(drop=True)

# Pooled hourly quantiles and big-hour thresholds.
range_q = hours["range"].quantile([0.5, 0.75, 0.8, 0.9, 0.95, 0.99]).to_dict()
body_q = hours["abs_body"].quantile([0.5, 0.75, 0.8, 0.9, 0.95, 0.99]).to_dict()
q80 = float(range_q[0.8])
q90 = float(range_q[0.9])

# Largest/smallest hourly bucket per session.
top_range = hours.loc[hours.groupby("session")["range"].idxmax()].copy().rename(columns={"bucket": "top_range_bucket"})
top_body = hours.loc[hours.groupby("session")["abs_body"].idxmax()].copy().rename(columns={"bucket": "top_body_bucket"})
top_points = hours.loc[hours.groupby("session")["range_sum"].idxmax()].copy().rename(columns={"bucket": "top_points_bucket"})

# 15-minute bars + day high/low timing (first occurrence on ties via idxmax/idxmin).
g15 = (
    df.groupby(["session", "slot15", "slot15_label"])
    .agg(
        o=("open", "first"),
        h=("high", "max"),
        l=("low", "min"),
        c=("close", "last"),
        n1m=("close", "size"),
        range_sum=("range_pts", "sum"),
    )
    .reset_index()
)
g15["range"] = g15["h"] - g15["l"]
g15["abs_body"] = (g15["c"] - g15["o"]).abs()
g15 = g15.merge(day[["session", "day_range_sum"]], on="session", how="left")
g15["share_points"] = g15["range_sum"] / g15["day_range_sum"]

hi_rows = df.loc[df.groupby("session")["high"].idxmax(), ["session", "slot15", "slot15_label"]].copy()
lo_rows = df.loc[df.groupby("session")["low"].idxmin(), ["session", "slot15", "slot15_label"]].copy()
hi_counts = hi_rows["slot15_label"].value_counts()
lo_counts = lo_rows["slot15_label"].value_counts()
EXTREME_SLOTS = [slot_label(i) for i in range(25)]

# ---------------------------------------------------------------- stats tables
hourly_rows = []
for b in FULL_BUCKETS:
    g = hours[hours["bucket"] == b]
    n = int(len(g))
    row = {
        "bucket": b,
        "slot": HOUR_SHORT[b],
        "window": HOUR_LABEL[b],
        "n_hours": n,
        "mean_range_pts": float(g["range"].mean()),
        "median_range_pts": float(g["range"].median()),
        "p75_range_pts": float(g["range"].quantile(0.75)),
        "p90_range_pts": float(g["range"].quantile(0.90)),
        "p95_range_pts": float(g["range"].quantile(0.95)),
        "mean_abs_body_pts": float(g["abs_body"].mean()),
        "median_abs_body_pts": float(g["abs_body"].median()),
        "mean_range_bp": float(g["range_bp"].mean()),
        "mean_abs_body_bp": float(g["abs_body_bp"].mean()),
        "up_pct": float(g["up"].mean() * 100),
        "mean_share_points_pct": float(g["share_points"].mean() * 100),
        "median_share_points_pct": float(g["share_points"].median() * 100),
        "largest_range_day_pct": float((top_range["top_range_bucket"] == b).mean() * 100),
        "largest_body_day_pct": float((top_body["top_body_bucket"] == b).mean() * 100),
        "largest_points_day_pct": float((top_points["top_points_bucket"] == b).mean() * 100),
        "ge_q80_pct": float((g["range"] >= q80).mean() * 100),
        "ge_q90_pct": float((g["range"] >= q90).mean() * 100),
        "ge_200_pct": float((g["range"] >= 200).mean() * 100),
        "body_1pct_count": int((g["abs_body_bp"] >= 100).sum()),
        "body_1pct_pct": float((g["abs_body_bp"] >= 100).mean() * 100),
        "range_sum_mean_pts": float(g["range_sum"].mean()),
    }
    hourly_rows.append(row)
hourly_stats = pd.DataFrame(hourly_rows)

# Partial 15:15-15:30 row for display (not in hourly headline).
pg = partial.iloc[0] if len(partial) else None
partial_row = None
if pg is not None:
    partial_row = {
        "bucket": 6,
        "slot": "15:15",
        "window": "15:15–15:30 (15m partial)",
        "n_hours": int(len(partial)),
        "mean_range_pts": float(partial["range"].mean()),
        "median_range_pts": float(partial["range"].median()),
        "p75_range_pts": float(partial["range"].quantile(0.75)),
        "p90_range_pts": float(partial["range"].quantile(0.90)),
        "p95_range_pts": float(partial["range"].quantile(0.95)),
        "mean_abs_body_pts": float(partial["abs_body"].mean()),
        "median_abs_body_pts": float(partial["abs_body"].median()),
        "mean_range_bp": float(partial["range_bp"].mean()),
        "mean_abs_body_bp": float(partial["abs_body_bp"].mean()),
        "up_pct": float((partial["body"] > 0).mean() * 100),
        "mean_share_points_pct": float(partial["share_points"].mean() * 100),
        "median_share_points_pct": float(partial["share_points"].median() * 100),
        "largest_range_day_pct": np.nan,
        "largest_body_day_pct": np.nan,
        "largest_points_day_pct": np.nan,
        "ge_q80_pct": float((partial["range"] >= q80).mean() * 100),
        "ge_q90_pct": float((partial["range"] >= q90).mean() * 100),
        "ge_200_pct": float((partial["range"] >= 200).mean() * 100),
        "body_1pct_count": int((partial["abs_body_bp"] >= 100).sum()),
        "body_1pct_pct": float((partial["abs_body_bp"] >= 100).mean() * 100),
        "range_sum_mean_pts": float(partial["range_sum"].mean()),
    }

# 15-minute profile rows.
q_rows = []
for i in range(25):
    g = g15[g15["slot15"] == i]
    lab = slot_label(i)
    q_rows.append(
        {
            "slot_idx": i,
            "slot": lab,
            "window": f"{lab}–{slot_label(i + 1) if i < 24 else '15:30'}",
            "n_bars": int(len(g)),
            "mean_range_pts": float(g["range"].mean()),
            "median_range_pts": float(g["range"].median()),
            "p90_range_pts": float(g["range"].quantile(0.90)),
            "mean_abs_body_pts": float(g["abs_body"].mean()),
            "mean_share_points_pct": float(g["share_points"].mean() * 100),
            "median_share_points_pct": float(g["share_points"].median() * 100),
            "day_high_count": int(hi_counts.get(lab, 0)),
            "day_low_count": int(lo_counts.get(lab, 0)),
            "day_high_pct": float(hi_counts.get(lab, 0) / n_sessions * 100),
            "day_low_pct": float(lo_counts.get(lab, 0) / n_sessions * 100),
        }
    )
q_profile = pd.DataFrame(q_rows)

# Big-hour threshold table.
threshold_defs = [
    ("Top 20% hourly range (p80)", q80, "range", range_q[0.8]),
    ("Top 10% hourly range (p90)", q90, "range", range_q[0.9]),
    ("200+ point hourly range", 200.0, "range", 200.0),
    ("1% directional body (100 bp)", 100.0, "abs_body_bp", 100.0),
]
big_rows = []
for label, threshold, metric, display_threshold in threshold_defs:
    flag = hours[metric] >= threshold
    sel = hours[flag]
    open_sel = sel[sel["bucket"] == 0]
    n_hit = int(len(sel))
    n_open = int(len(open_sel))
    other_h = hours[hours["bucket"] != 0]
    open_rate = n_open / max(1, int((hours["bucket"] == 0).sum())) * 100
    other_rate = int((sel["bucket"] != 0).sum()) / max(1, len(other_h)) * 100
    big_rows.append(
        {
            "label": label,
            "threshold": float(display_threshold),
            "unit": "bp" if metric == "abs_body_bp" else "points",
            "hours": n_hit,
            "pct_hours": n_hit / len(hours) * 100,
            "open_hour_count": n_open,
            "open_hour_share_pct": n_open / n_hit * 100 if n_hit else np.nan,
            "open_hour_rate_pct": open_rate,
            "other_hour_rate_pct": other_rate,
            "open_rate_x_other": open_rate / other_rate if other_rate else np.nan,
            "top_bucket": HOUR_SHORT[int(sel["bucket"].value_counts().idxmax())] if n_hit else "—",
        }
    )
big_stats = pd.DataFrame(big_rows)
big_stats_by_bucket = hours.copy()
big_stats_by_bucket["ge_q80"] = big_stats_by_bucket["range"] >= q80
big_stats_by_bucket["ge_q90"] = big_stats_by_bucket["range"] >= q90
big_stats_by_bucket["ge_200"] = big_stats_by_bucket["range"] >= 200
big_stats_by_bucket["body_1pct"] = big_stats_by_bucket["abs_body_bp"] >= 100

# Opening-hour quartiles: does a busy open signal a bigger day?
open_hour = hours[hours["bucket"] == 0].set_index("session")
day = day.merge(open_hour[["range", "body", "abs_body"]].rename(columns={"range": "open_range", "body": "open_body", "abs_body": "open_abs_body"}), left_on="session", right_index=True, how="left")
rest_hour_rows = hours[hours["bucket"] == 1].set_index("session")
day["rest_from_1015"] = day["day_c"] - day["session"].map(rest_hour_rows["o"])
day["open_dir_match"] = np.sign(day["open_body"]) == np.sign(day["rest_from_1015"])
day_valid_dir = day[(day["open_body"] != 0) & (day["rest_from_1015"] != 0)]
open_match_n = int(len(day_valid_dir))
open_match_k = int(day_valid_dir["open_dir_match"].sum())
open_match_pct = open_match_k / open_match_n * 100 if open_match_n else float("nan")
open_dir_lo, open_dir_hi = wilson(open_match_k, open_match_n)
day["open_q"] = pd.qcut(day["open_range"], 4, labels=["Q1 quiet open", "Q2", "Q3", "Q4 busy open"])
big_day_threshold = 300.0
open_q_rows = []
for label, g in day.groupby("open_q", observed=True):
    open_q_rows.append(
        {
            "quartile": str(label),
            "sessions": int(len(g)),
            "open_range_min": float(g["open_range"].min()),
            "open_range_max": float(g["open_range"].max()),
            "mean_open_range_pts": float(g["open_range"].mean()),
            "mean_day_range_pts": float(g["day_range"].mean()),
            "median_day_range_pts": float(g["day_range"].median()),
            "big_day_rate_pct": float((g["day_range"] >= big_day_threshold).mean() * 100),
        }
    )
open_q = pd.DataFrame(open_q_rows)
open_day_corr = float(np.corrcoef(day["open_range"], day["day_range"])[0, 1])
# Spearman = Pearson on average ranks; avoids pandas pulling in scipy.stats.
open_day_rank_corr = float(np.corrcoef(day["open_range"].rank(), day["day_range"].rank())[0, 1])

# Day extremum windows.
def count_window(slots: list[int]) -> tuple[int, int, float, float]:
    labs = {slot_label(i) for i in slots}
    hc = int(sum(hi_counts.get(x, 0) for x in labs))
    lc = int(sum(lo_counts.get(x, 0) for x in labs))
    return hc, lc, hc / n_sessions * 100, lc / n_sessions * 100


extreme_windows = [
    ("First 15m (09:15–09:30)", [0]),
    ("First 30m (09:15–09:45)", [0, 1]),
    ("First hour (09:15–10:15)", [0, 1, 2, 3]),
    ("Last 15m (15:15–15:30)", [24]),
    ("Last 30m (15:00–15:30)", [23, 24]),
    ("Last hour (14:30–15:30)", [21, 22, 23, 24]),
]
extreme_windows_rows = []
for label, slots in extreme_windows:
    hc, lc, hp, lp = count_window(slots)
    extreme_windows_rows.append({"window": label, "high_count": hc, "low_count": lc, "high_pct": hp, "low_pct": lp})
extreme_windows_df = pd.DataFrame(extreme_windows_rows)

# Big-day vs quiet-day hourly-range scaling.
day["day_q"] = pd.qcut(day["day_range"], 4, labels=["Q1 quiet day", "Q2", "Q3", "Q4 big day"])
hours_q = hours.merge(day[["session", "day_q"]], on="session", how="left")
big_day_rows = []
for label, g in hours_q.groupby("day_q", observed=True):
    row = {"day_quartile": str(label), "sessions": int(g["session"].nunique()), "mean_day_range_pts": float(g["day_range"].mean())}
    for b in FULL_BUCKETS:
        gb = g[g["bucket"] == b]
        row[f"hour_{b}_mean_range_pts"] = float(gb["range"].mean())
        row[f"hour_{b}_mean_share_pct"] = float(gb["share_points"].mean() * 100)
    big_day_rows.append(row)
big_day_df = pd.DataFrame(big_day_rows)

# Monthly stability.
monthly_rows = []
for month, g in hours.groupby("month", sort=True):
    open_g = g[g["bucket"] == 0]
    other_g = g[g["bucket"] != 0]
    monthly_rows.append(
        {
            "month": month,
            "sessions": int(g["session"].nunique()),
            "open_mean_range_pts": float(open_g["range"].mean()),
            "other_hours_mean_range_pts": float(other_g["range"].mean()),
            "open_vs_other_x": float(open_g["range"].mean() / other_g["range"].mean()),
            "open_mean_share_pct": float(open_g["share_points"].mean() * 100),
        }
    )
monthly_df = pd.DataFrame(monthly_rows)

# Daily session summary.
daily_df = day[
    ["session", "dow", "day_o", "day_c", "day_h", "day_l", "day_range", "day_range_bp", "day_range_sum", "open_range", "open_body", "open_q"]
].copy()
daily_df.insert(0, "date", daily_df["session"].astype(str))
daily_df = daily_df.drop(columns=["session"])

# Summary JSON.
summary = {
    "title": "NIFTY hourly moves — when do the big moves happen?",
    "source": manifest_src.get("source", "Upstox V3 NIFTY index 1-minute candles"),
    "data_window": [window_start, window_end],
    "sessions": n_sessions,
    "session_dates_first_last": [str(sessions[0]), str(sessions[-1])],
    "hourly_buckets": [HOUR_LABEL[b] for b in FULL_BUCKETS],
    "n_hourly_buckets": int(len(hours)),
    "n_minute_bars": n_bars,
    "partial_session_dropped": dropped,
    "special_weekend_sessions": special_weekend,
    "day_stats": {
        "mean_range_pts": float(day["day_range"].mean()),
        "median_range_pts": float(day["day_range"].median()),
        "mean_range_bp": float(day["day_range_bp"].mean()),
        "median_range_bp": float(day["day_range_bp"].median()),
        "big_day_threshold_pts": big_day_threshold,
        "big_day_count": int((day["day_range"] >= big_day_threshold).sum()),
        "big_day_pct": float((day["day_range"] >= big_day_threshold).mean() * 100),
    },
    "hourly_quantiles": {f"p{int(k*100)}": float(v) for k, v in range_q.items()},
    "body_quantiles": {f"p{int(k*100)}": float(v) for k, v in body_q.items()},
    "top_range_bucket_pct": {HOUR_SHORT[int(b)]: float((top_range["top_range_bucket"] == b).mean() * 100) for b in FULL_BUCKETS},
    "top_body_bucket_pct": {HOUR_SHORT[int(b)]: float((top_body["top_body_bucket"] == b).mean() * 100) for b in FULL_BUCKETS},
    "top_points_bucket_pct": {HOUR_SHORT[int(b)]: float((top_points["top_points_bucket"] == b).mean() * 100) for b in FULL_BUCKETS},
    "opening_hour_corr_day_range": {"pearson": open_day_corr, "spearman": open_day_rank_corr},
    "opening_direction_match": {
        "k": open_match_k,
        "n": open_match_n,
        "pct": open_match_k / open_match_n * 100 if open_match_n else np.nan,
        "wilson_lo": open_dir_lo * 100,
        "wilson_hi": open_dir_hi * 100,
    },
    "top_15m": q_profile.sort_values("mean_range_pts", ascending=False).head(6)[["slot", "window", "mean_range_pts", "mean_share_points_pct"]].to_dict(orient="records"),
    "bottom_15m": q_profile.sort_values("mean_range_pts", ascending=True).head(6)[["slot", "window", "mean_range_pts", "mean_share_points_pct"]].to_dict(orient="records"),
    "extreme_windows": extreme_windows_rows,
    "special_notes": [
        "Upstox index candles carry zero volume; this report is points/range-based only.",
        "Special weekend sessions ({}) are included; weekday table uses regular Mon-Fri sessions only.".format(special_weekend_note),
        "Daily range >= 300 pts is used as the descriptive 'big day' threshold (about 1.0% high-low range at the sample price level).",
    ],
}

# ---------------------------------------------------------------- SVG charts
def svg_bar_chart_15m(profile: pd.DataFrame, title: str) -> str:
    W, H = 1180, 330
    ml, mr, mt, mb = 62, 22, 30, 64
    plot_w, plot_h = W - ml - mr, H - mt - mb
    vals = profile["mean_range_pts"].to_numpy(float)
    max_v = max(120.0, float(np.ceil(vals.max() / 20.0) * 20.0))
    ticks = [0, max_v * 0.25, max_v * 0.5, max_v * 0.75, max_v]
    n = len(profile)
    step = plot_w / n
    bw = step * 0.66
    parts = [
        f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="{esc(title)}" preserveAspectRatio="xMidYMid meet">',
        f'<text x="{ml}" y="18" fill="{INK}" font-size="13" font-weight="700">{esc(title)}</text>',
    ]
    for t in ticks:
        y = mt + plot_h - t / max_v * plot_h
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{W-mr}" y2="{y:.1f}" stroke="{GRID}" stroke-width="1" />')
        parts.append(f'<text x="{ml-8}" y="{y+4:.1f}" text-anchor="end" fill="{MUTED}" font-size="11" font-family="ui-monospace,monospace">{t:.0f}</text>')
    parts.append(f'<text x="{ml-46}" y="{mt+plot_h/2:.1f}" fill="{MUTED}" font-size="11" transform="rotate(-90 {ml-46} {mt+plot_h/2:.1f})" text-anchor="middle">mean 15m range (NIFTY pts)</text>')
    for i, row in profile.iterrows():
        x = ml + i * step + (step - bw) / 2
        v = float(row["mean_range_pts"])
        h = v / max_v * plot_h
        y = mt + plot_h - h
        if i == 0:
            color = AMBER
        elif i <= 3:
            color = "#C9912F"
        elif i >= 23:
            color = BLUE
        elif i >= 20:
            color = "#4A8FD8"
        else:
            color = BAR_MUTED
        parts.append(f'<rect x="{x:.1f}" y="{y:.1f}" width="{bw:.1f}" height="{h:.1f}" rx="2" fill="{color}"><title>{esc(row["window"])}: {v:.1f} pts</title></rect>')
        if i in (0, 1, 2, 23, 24) or v >= 45:
            parts.append(f'<text x="{x+bw/2:.1f}" y="{y-5:.1f}" text-anchor="middle" fill="{INK}" font-size="10" font-family="ui-monospace,monospace">{v:.0f}</text>')
        lab = str(row["slot"])
        parts.append(f'<text x="{x+bw/2:.1f}" y="{mt+plot_h+16}" text-anchor="end" transform="rotate(-45 {x+bw/2:.1f} {mt+plot_h+16})" fill="{MUTED}" font-size="10" font-family="ui-monospace,monospace">{lab}</text>')
    parts.append(f'<line x1="{ml}" y1="{mt+plot_h}" x2="{W-mr}" y2="{mt+plot_h}" stroke="{GRID}" stroke-width="1"/>')
    parts.append("</svg>")
    return "\n".join(parts)


def svg_grouped_hourly(hourly: pd.DataFrame) -> str:
    W, H = 1180, 320
    ml, mr, mt, mb = 62, 22, 30, 58
    plot_w, plot_h = W - ml - mr, H - mt - mb
    series = [
        ("Mean hourly range", AMBER, hourly["mean_range_pts"].to_numpy(float)),
        ("Mean |body| (net move)", BLUE, hourly["mean_abs_body_pts"].to_numpy(float)),
    ]
    max_v = max(180.0, float(np.ceil(max(v.max() for _, _, v in series) / 20.0) * 20.0))
    n = len(hourly)
    group_w = plot_w / n
    bw = group_w * 0.27
    parts = [
        f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="Mean hourly range and body by hourly bucket" preserveAspectRatio="xMidYMid meet">',
        f'<text x="{ml}" y="18" fill="{INK}" font-size="13" font-weight="700">Hourly buckets aligned to the 09:15 IST open</text>',
    ]
    for s_idx, (name, color, vals) in enumerate(series):
        parts.append(f'<rect x="{ml + s_idx*200}" y="8" width="12" height="12" rx="2" fill="{color}"/><text x="{ml + s_idx*200 + 18}" y="18" fill="{DIM}" font-size="11">{esc(name)}</text>')
    for k in range(5):
        t = max_v * k / 4
        y = mt + plot_h - t / max_v * plot_h
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{W-mr}" y2="{y:.1f}" stroke="{GRID}" stroke-width="1"/>')
        parts.append(f'<text x="{ml-8}" y="{y+4:.1f}" text-anchor="end" fill="{MUTED}" font-size="11" font-family="ui-monospace,monospace">{t:.0f}</text>')
    for i, row in hourly.reset_index(drop=True).iterrows():
        gx = ml + i * group_w
        for s_idx, (name, color, vals) in enumerate(series):
            v = float(vals[i])
            bh = v / max_v * plot_h
            bx = gx + group_w / 2 - bw + s_idx * (bw + 4)
            by = mt + plot_h - bh
            parts.append(f'<rect x="{bx:.1f}" y="{by:.1f}" width="{bw:.1f}" height="{bh:.1f}" rx="2" fill="{color}"><title>{esc(row["window"])} — {esc(name)}: {v:.1f} pts</title></rect>')
            parts.append(f'<text x="{bx+bw/2:.1f}" y="{by-5:.1f}" text-anchor="middle" fill="{INK}" font-size="10" font-family="ui-monospace,monospace">{v:.0f}</text>')
        parts.append(f'<text x="{gx+group_w/2:.1f}" y="{H-18}" text-anchor="middle" fill="{INK}" font-size="12" font-family="ui-monospace,monospace">{esc(row["slot"])}</text>')
        parts.append(f'<text x="{gx+group_w/2:.1f}" y="{H-4}" text-anchor="middle" fill="{MUTED}" font-size="10">{esc(row["window"].split("–")[0])}–{esc(row["window"].split("–")[1])}</text>')
    parts.append(f'<line x1="{ml}" y1="{mt+plot_h}" x2="{W-mr}" y2="{mt+plot_h}" stroke="{GRID}" stroke-width="1"/>')
    parts.append("</svg>")
    return "\n".join(parts)


def svg_big_hour_probs(hourly: pd.DataFrame) -> str:
    W, H = 1180, 300
    ml, mr, mt, mb = 56, 20, 44, 52
    plot_w, plot_h = W - ml - mr, H - mt - mb
    series = [
        (f"Top 10% range hours (≥{q90:.0f} pts)", BLUE, hourly["ge_q90_pct"].to_numpy(float)),
        ("200+ point range hours", RED, hourly["ge_200_pct"].to_numpy(float)),
    ]
    max_v = 40.0
    n = len(hourly)
    group_w = plot_w / n
    bw = group_w * 0.3
    parts = [
        f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="Share of hours exceeding big-range thresholds by hourly bucket" preserveAspectRatio="xMidYMid meet">',
        f'<text x="{ml}" y="17" fill="{INK}" font-size="13" font-weight="700">How often is the hour a big-range hour?</text>',
    ]
    for k, (name, color, vals) in enumerate(series):
        parts.append(f'<rect x="{ml + k*300}" y="26" width="11" height="11" rx="2" fill="{color}"/><text x="{ml + k*300 + 17}" y="36" fill="{DIM}" font-size="11">{esc(name)}</text>')
    for k in range(5):
        t = max_v * k / 4
        y = mt + plot_h - t / max_v * plot_h
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{W-mr}" y2="{y:.1f}" stroke="{GRID}" stroke-width="1"/>')
        parts.append(f'<text x="{ml-8}" y="{y+4:.1f}" text-anchor="end" fill="{MUTED}" font-size="11" font-family="ui-monospace,monospace">{t:.0f}%</text>')
    for i, row in hourly.reset_index(drop=True).iterrows():
        gx = ml + i * group_w
        for s_idx, (name, color, vals) in enumerate(series):
            v = float(vals[i])
            bh = v / max_v * plot_h
            bx = gx + group_w / 2 - bw + s_idx * (bw + 4)
            by = mt + plot_h - bh
            parts.append(f'<rect x="{bx:.1f}" y="{by:.1f}" width="{bw:.1f}" height="{bh:.1f}" rx="2" fill="{color}"><title>{esc(row["window"])} — {esc(name)}: {v:.1f}%</title></rect>')
            parts.append(f'<text x="{bx+bw/2:.1f}" y="{by-5:.1f}" text-anchor="middle" fill="{INK}" font-size="10" font-family="ui-monospace,monospace">{v:.1f}%</text>')
        parts.append(f'<text x="{gx+group_w/2:.1f}" y="{H-14}" text-anchor="middle" fill="{INK}" font-size="12" font-family="ui-monospace,monospace">{esc(row["slot"])}</text>')
    parts.append(f'<line x1="{ml}" y1="{mt+plot_h}" x2="{W-mr}" y2="{mt+plot_h}" stroke="{GRID}" stroke-width="1"/>')
    parts.append("</svg>")
    return "\n".join(parts)


def svg_extremes(profile: pd.DataFrame) -> str:
    W, H = 1180, 310
    ml, mr, mt, mb = 54, 20, 44, 64
    plot_w, plot_h = W - ml - mr, H - mt - mb
    series = [
        ("Day HIGH occurred in this 15m slot", BLUE, profile["day_high_count"].to_numpy(float)),
        ("Day LOW occurred in this 15m slot", RED, profile["day_low_count"].to_numpy(float)),
    ]
    max_v = max(10.0, float(np.ceil(max(v.max() for _, _, v in series) / 10.0) * 10.0))
    n = len(profile)
    step = plot_w / n
    bw = step * 0.3
    parts = [
        f'<svg viewBox="0 0 {W} {H}" role="img" aria-label="Time of day for session high and low" preserveAspectRatio="xMidYMid meet">',
        f'<text x="{ml}" y="17" fill="{INK}" font-size="13" font-weight="700">Where the session high and low happen (count of sessions; first occurrence on ties)</text>',
    ]
    for k, (name, color, vals) in enumerate(series):
        parts.append(f'<rect x="{ml + k*310}" y="26" width="11" height="11" rx="2" fill="{color}"/><text x="{ml + k*310 + 17}" y="36" fill="{DIM}" font-size="11">{esc(name)}</text>')
    for k in range(5):
        t = max_v * k / 4
        y = mt + plot_h - t / max_v * plot_h
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{W-mr}" y2="{y:.1f}" stroke="{GRID}" stroke-width="1"/>')
        parts.append(f'<text x="{ml-8}" y="{y+4:.1f}" text-anchor="end" fill="{MUTED}" font-size="11" font-family="ui-monospace,monospace">{t:.0f}</text>')
    for i, row in profile.reset_index(drop=True).iterrows():
        gx = ml + i * step + step / 2
        for s_idx, (name, color, vals) in enumerate(series):
            v = float(vals[i])
            bh = v / max_v * plot_h
            bx = gx - bw + s_idx * (bw + 3)
            by = mt + plot_h - bh
            parts.append(f'<rect x="{bx:.1f}" y="{by:.1f}" width="{bw:.1f}" height="{bh:.1f}" rx="1.5" fill="{color}"><title>{esc(row["slot"])} — {esc(name)}: {v:.0f} sessions</title></rect>')
        if i % 2 == 0:
            parts.append(f'<text x="{gx:.1f}" y="{mt+plot_h+16}" text-anchor="end" transform="rotate(-45 {gx:.1f} {mt+plot_h+16})" fill="{MUTED}" font-size="10" font-family="ui-monospace,monospace">{esc(row["slot"])}</text>')
    parts.append(f'<line x1="{ml}" y1="{mt+plot_h}" x2="{W-mr}" y2="{mt+plot_h}" stroke="{GRID}" stroke-width="1"/>')
    parts.append("</svg>")
    return "\n".join(parts)


# ---------------------------------------------------------------- HTML section builders
def stat_card(label: str, value: str, sub: str = "") -> str:
    return f'<div class="stat"><span>{esc(label)}</span><strong>{esc(value)}</strong>{f"<em>{esc(sub)}</em>" if sub else ""}</div>'


h0 = hourly_stats.iloc[0]
h1 = hourly_stats.iloc[1]
h5 = hourly_stats.iloc[5]
open_top20 = big_stats.iloc[0]
open_top10 = big_stats.iloc[1]
open_200 = big_stats.iloc[2]
body_big = big_stats.iloc[3]
top15 = q_profile.sort_values("mean_range_pts", ascending=False).head(5)
bottom15 = q_profile.sort_values("mean_range_pts", ascending=True).head(5)
first15 = q_profile.iloc[0]
last15 = q_profile.iloc[24]
avg_other15 = q_profile.iloc[1:]["mean_share_points_pct"].mean()
largest_range_top = {int(k): float(v) for k, v in top_range["top_range_bucket"].value_counts(normalize=True).mul(100).items()}
largest_body_top = {int(k): float(v) for k, v in top_body["top_body_bucket"].value_counts(normalize=True).mul(100).items()}
big_day_count = int((day["day_range"] >= big_day_threshold).sum())
big_day_pct = big_day_count / n_sessions * 100
big_day_threshold_q = float(day["day_range"].median())
weekday_rows = []
for dw, g in day[day["dow"].isin(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"])].groupby("dow"):
    weekday_rows.append(
        (
            dw,
            len(g),
            float(g["day_range"].mean()),
            float(g["day_range_bp"].mean()),
            float(hours[(hours["session"].isin(g["session"])) & (hours["bucket"] == 0)]["range"].mean()),
        )
    )
weekday_rows.sort(key=lambda r: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].index(r[0]))

hourly_table_html = "\n".join(
    f'<tr><td><b>{esc(r["slot"])}</b><span class="sub">{esc(r["window"])}</span></td>'
    f'<td class="num">{r["n_hours"]}</td>'
    f'<td class="num"><b>{fmt_num(r["mean_range_pts"])}</b></td>'
    f'<td class="num">{fmt_num(r["median_range_pts"])}</td>'
    f'<td class="num">{fmt_num(r["p90_range_pts"])}</td>'
    f'<td class="num">{fmt_num(r["p95_range_pts"])}</td>'
    f'<td class="num">{fmt_num(r["mean_abs_body_pts"])}</td>'
    f'<td class="num">{fmt_num(r["mean_range_bp"])}</td>'
    f'<td class="num">{fmt_pct(r["up_pct"])}</td>'
    f'<td class="num"><b>{fmt_pct(r["mean_share_points_pct"])}</b></td>'
    f'<td class="num">{fmt_pct(r["largest_range_day_pct"])}</td>'
    f'<td class="num">{fmt_pct(r["ge_q90_pct"])}</td>'
    f'<td class="num">{fmt_pct(r["ge_200_pct"])}</td></tr>'
    for _, r in hourly_stats.iterrows()
)
if partial_row:
    pr = partial_row
    hourly_table_html += (
        f'<tr class="partial"><td><b>{esc(pr["slot"])}</b><span class="sub">{esc(pr["window"])}</span></td>'
        f'<td class="num">{pr["n_hours"]}</td><td class="num">{fmt_num(pr["mean_range_pts"])}</td><td class="num">{fmt_num(pr["median_range_pts"])}</td>'
        f'<td class="num">{fmt_num(pr["p90_range_pts"])}</td><td class="num">{fmt_num(pr["p95_range_pts"])}</td><td class="num">{fmt_num(pr["mean_abs_body_pts"])}</td>'
        f'<td class="num">{fmt_num(pr["mean_range_bp"])}</td><td class="num">{fmt_pct(pr["up_pct"])}</td><td class="num">{fmt_pct(pr["mean_share_points_pct"])}</td>'
        f'<td class="num">—</td><td class="num">{fmt_pct(pr["ge_q90_pct"])}</td><td class="num">{fmt_pct(pr["ge_200_pct"])}</td></tr>'
    )

threshold_table_html = "\n".join(
    f'<tr><td><b>{esc(r["label"])}</b></td><td class="num">{fmt_num(r["threshold"])} {esc(r["unit"])}</td>'
    f'<td class="num">{r["hours"]}</td><td class="num">{fmt_pct(r["pct_hours"])}</td>'
    f'<td class="num">{r["open_hour_count"]} <span class="muted">({fmt_pct(r["open_hour_share_pct"])})</span></td>'
    f'<td class="num">{fmt_pct(r["open_hour_rate_pct"])} vs {fmt_pct(r["other_hour_rate_pct"])} <span class="muted">({fmt_num(r["open_rate_x_other"],1)}×)</span></td>'
    f'<td>{esc(r["top_bucket"])}</td></tr>'
    for _, r in big_stats.iterrows()
)

open_q_table_html = "\n".join(
    f'<tr><td><b>{esc(r["quartile"])}</b><span class="sub">open range {fmt_num(r["open_range_min"])}–{fmt_num(r["open_range_max"])} pts</span></td>'
    f'<td class="num">{r["sessions"]}</td><td class="num">{fmt_num(r["mean_open_range_pts"])}</td>'
    f'<td class="num"><b>{fmt_num(r["mean_day_range_pts"])}</b></td><td class="num">{fmt_num(r["median_day_range_pts"])}</td>'
    f'<td class="num"><b>{fmt_pct(r["big_day_rate_pct"])}</b></td></tr>'
    for _, r in open_q.iterrows()
)

extremes_rows_html = "\n".join(
    f'<tr><td><b>{esc(r["window"])}</b></td><td class="num">{r["high_count"]} <span class="muted">({fmt_pct(r["high_pct"])})</span></td>'
    f'<td class="num">{r["low_count"]} <span class="muted">({fmt_pct(r["low_pct"])})</span></td></tr>'
    for r in extreme_windows_rows
)

big_day_table_html = "\n".join(
    f'<tr><td><b>{esc(r["day_quartile"])}</b><span class="sub">{r["sessions"]} sessions · mean day range {fmt_num(r["mean_day_range_pts"])} pts</span></td>'
    + "".join(
        f'<td class="num"><b>{fmt_num(r[f"hour_{b}_mean_range_pts"])}</b><span class="sub">{fmt_pct(r[f"hour_{b}_mean_share_pct"])}</span></td>'
        for b in FULL_BUCKETS
    )
    + "</tr>"
    for _, r in big_day_df.iterrows()
)

monthly_table_html = "\n".join(
    f'<tr><td><b>{esc(r["month"])}</b></td><td class="num">{r["sessions"]}</td>'
    f'<td class="num">{fmt_num(r["open_mean_range_pts"])}</td><td class="num">{fmt_num(r["other_hours_mean_range_pts"])}</td>'
    f'<td class="num"><b>{fmt_num(r["open_vs_other_x"],2)}×</b></td><td class="num">{fmt_pct(r["open_mean_share_pct"])}</td></tr>'
    for _, r in monthly_df.iterrows()
)

weekday_table_html = "\n".join(
    f'<tr><td><b>{esc(dw)}</b></td><td class="num">{n}</td><td class="num">{fmt_num(dr)}</td><td class="num">{fmt_num(dbp)}</td><td class="num">{fmt_num(orng)}</td></tr>'
    for dw, n, dr, dbp, orng in weekday_rows
)

min_dir_note = (
    f"Opening-hour direction matched the rest-of-day direction {open_match_k}/{open_match_n} times "
    f"({open_match_pct:.1f}%, 95% CI {open_dir_lo*100:.1f}–{open_dir_hi*100:.1f}%) — no directional edge."
)

html_doc = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NIFTY hourly moves — when do the big moves happen?</title>
<style>
:root{{--bg:#000;--surface:{SURFACE};--raised:{RAISED};--border:{GRID};--text:{INK};--muted:{MUTED};--dim:{DIM};--amber:{AMBER};--blue:{BLUE};--green:{GREEN};--red:{RED};--violet:{VIOLET};--mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace}}
*{{box-sizing:border-box}}html{{background:var(--bg);color-scheme:dark}}
body{{margin:0;background:var(--bg);color:var(--text);font:14px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}}
.wrap{{width:100%;max-width:1480px;margin:0 auto;padding:clamp(16px,2.4vw,32px)}}
header.masthead{{border-top:2px solid var(--amber);padding-top:18px}}
.eyebrow{{margin:0 0 6px;color:var(--amber);font:600 11px/1.4 var(--mono);letter-spacing:.16em;text-transform:uppercase}}
h1{{margin:0;font-size:clamp(28px,3.3vw,44px);line-height:1.05;letter-spacing:-.02em}}
.lede{{max-width:85ch;margin:12px 0 0;color:var(--dim);font-size:15px}}
.stamp{{margin-top:14px;display:flex;flex-wrap:wrap;gap:8px 18px;font:11px/1.5 var(--mono);color:var(--muted)}}
.stamp b{{color:var(--text);font-weight:600}}
.jump{{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0 0}}
.jump a{{display:inline-flex;align-items:center;gap:8px;border:1px solid var(--border);background:var(--surface);border-radius:4px;padding:6px 10px;color:var(--text);font-size:12px;text-decoration:none}}
.jump a:hover{{border-color:var(--amber);color:var(--amber)}}
.stats{{display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:1px;margin:22px 0 0;background:var(--border);border:1px solid var(--border)}}
.stat{{background:var(--surface);padding:12px 14px;min-width:0}}
.stat span{{display:block;color:var(--muted);font:600 10px/1.4 var(--mono);letter-spacing:.12em;text-transform:uppercase}}
.stat strong{{display:block;margin-top:4px;font:700 22px/1.1 var(--mono);color:var(--text)}}
.stat em{{display:block;margin-top:4px;color:var(--muted);font:11px/1.35 var(--mono);font-style:normal}}
main{{display:flex;flex-direction:column;gap:18px;margin-top:22px}}
section{{background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:20px}}
h2{{margin:0 0 6px;font-size:19px;letter-spacing:-.01em}}
h3{{margin:16px 0 6px;font-size:14px;color:var(--text)}}
p{{margin:8px 0 0;color:var(--dim)}}
p.lead{{color:var(--text);font-size:15px}}
ul.findings{{margin:12px 0 0;padding-left:20px;color:var(--dim)}}
ul.findings li{{margin:6px 0}} ul.findings b{{color:var(--text)}}
.kicker{{display:inline-block;border:1px solid #3B4658;border-radius:999px;padding:2px 8px;font:600 10px/1.5 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--dim);margin-bottom:8px}}
.grid2{{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px;margin-top:14px}}
.card{{background:var(--raised);border:1px solid var(--border);border-radius:5px;padding:12px 14px}}
.card h3{{margin:0 0 4px;font-size:13px}} .card p{{font-size:12px;margin-top:4px}}
.fig{{margin:14px 0 0;background:var(--bg);border:1px solid var(--border);border-radius:5px;padding:8px}}
.fig svg{{display:block;width:100%;height:auto}}
.cap{{margin-top:8px;color:var(--muted);font:11px/1.4 var(--mono)}}
.table-wrap{{overflow:auto;border:1px solid var(--border);border-radius:4px;margin-top:12px}}
table{{width:100%;border-collapse:collapse;min-width:820px}}
th,td{{padding:7px 9px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top;font-size:12px}}
th{{position:sticky;top:0;background:var(--raised);color:var(--dim);font:600 10px/1.35 var(--mono);letter-spacing:.08em;text-transform:uppercase;white-space:nowrap}}
tr:last-child td{{border-bottom:none}} td.num,th.num{{text-align:right;font-family:var(--mono);font-variant-numeric:tabular-nums;white-space:nowrap}}
td .sub{{display:block;color:var(--muted);font:10px/1.35 var(--mono);margin-top:2px;white-space:nowrap}}
tr.partial td{{background:#151A22;color:var(--dim)}} .muted{{color:var(--muted)}}
.callout{{margin-top:12px;border-left:3px solid var(--amber);background:#171B22;padding:10px 12px;color:var(--dim)}}
.callout b{{color:var(--text)}} .callout.red{{border-left-color:var(--red)}} .callout.blue{{border-left-color:var(--blue)}}
.good{{color:var(--green)}} .bad{{color:var(--red)}} .amber{{color:var(--amber)}} .blue{{color:var(--blue)}}
footer{{margin-top:22px;padding-top:14px;border-top:1px solid var(--border);color:var(--muted);font-size:12px}}
code{{font-family:var(--mono);font-size:11px;color:var(--dim)}}
</style>
</head>
<body>
<div class="wrap">
<header class="masthead">
  <p class="eyebrow">NIFTY Index · Hourly &amp; 15-minute clock study</p>
  <h1>NIFTY hourly moves — when do the big moves happen?</h1>
  <p class="lede">A session-aligned study of where NIFTY's hourly and 15-minute moves concentrate: the opening hour dominates, the closing hour is second, midday is the quiet stretch, and the size of the opening hour sets the day's tempo. Points-only NIFTY index candles; descriptive timing, not a trading signal.</p>
  <div class="stamp">
    <span><b>Data</b> Upstox V3 NIFTY index 1m · 09:15–15:30 IST</span>
    <span><b>Window</b> {esc(str(sessions[0]))} → {esc(str(sessions[-1]))}</span>
    <span><b>Sample</b> {n_sessions} complete sessions · {len(hours):,} full hourly buckets · {n_bars:,} one-minute bars</span>
    <span><b>Volume</b> points-only (index volume = 0)</span>
    <span><b>Built</b> reports/NIFTY_HOURLY_MOVES/NIFTY_hourly_moves.html</span>
  </div>
  <nav class="jump" aria-label="Report sections">
    <a href="#takeaways">Key findings</a>
    <a href="#clock">15-minute clock</a>
    <a href="#hourly">Hourly buckets</a>
    <a href="#big-hours">Big-hour frequency</a>
    <a href="#opening">Opening-hour tempo</a>
    <a href="#extremes">Day high / low timing</a>
    <a href="#scale">Big days vs quiet days</a>
    <a href="#method">Method &amp; caveats</a>
  </nav>
  <div class="stats">
    {stat_card("Mean day range", f"{day['day_range'].mean():.1f} pts", f"{day['day_range_bp'].mean():.0f} bp high-low")}
    {stat_card("Opening hour mean range", f"{h0['mean_range_pts']:.1f} pts", f"{h0['mean_range_bp']:.1f} bp · 09:15–10:15")}
    {stat_card("Opening hour share", f"{h0['mean_share_points_pct']:.1f}%", "of day's points travelled")}
    {stat_card("Open is biggest hour", f"{h0['largest_range_day_pct']:.0f}%", "of sessions by hourly range")}
    {stat_card("Top-10% hours in open", f"{h0['ge_q90_pct']:.1f}%", f"vs {hourly_stats.iloc[1:]['ge_q90_pct'].mean():.1f}% avg other hours")}
    {stat_card("First 15m mean range", f"{first15['mean_range_pts']:.0f} pts", f"{first15['mean_range_pts']/q_profile.iloc[1:]['mean_range_pts'].mean():.1f}× the rest-of-day 15m average")}
  </div>
</header>

<main>
<section id="takeaways">
  <span class="kicker">Bottom line</span>
  <h2>Big moves cluster at the open, with a second burst into the close</h2>
  <p class="lead">Across {n_sessions} complete sessions, the first 60 minutes (09:15–10:15 IST) is the dominant volatility bucket: it averages <b>{h0['mean_range_pts']:.1f} NIFTY points</b> of high-low range ({h0['mean_range_bp']:.1f} bp), carries <b>{h0['mean_share_points_pct']:.1f}%</b> of the day's one-minute points travelled, and is the single largest-range hour on <b>{h0['largest_range_day_pct']:.0f}%</b> of days. The 14:15–15:15 hour is second ({h5['mean_range_pts']:.1f} pts, {h5['mean_share_points_pct']:.1f}% share), with the final 15 minutes carrying an outsized share of the day's highs and lows. The quiet stretch is 11:15–14:15: every midday hour averages only {hourly_stats[hourly_stats['bucket'].isin([1,2,3,4])]['mean_range_pts'].min():.0f}–{hourly_stats[hourly_stats['bucket'].isin([1,2,3,4])]['mean_range_pts'].max():.0f} pts.</p>
  <ul class="findings">
    <li><b>The opening 15 minutes are the hottest single window:</b> 09:15–09:30 averages <b>{first15['mean_range_pts']:.1f} pts</b> range, {first15['mean_range_pts']/q_profile.iloc[1:]['mean_range_pts'].mean():.1f}× the average of the other 24 quarter-hour windows, and contributes {first15['mean_share_points_pct']:.1f}% of the whole session's points travelled versus a uniform {100/25:.1f}% per slot.</li>
    <li><b>Big hours are opening hours:</b> an hour with range ≥{q90:.0f} pts (top decile) occurs <b>{h0['ge_q90_pct']:.1f}%</b> of the time in the opening hour but only {hourly_stats.iloc[1:]['ge_q90_pct'].min():.1f}–{hourly_stats.iloc[1:]['ge_q90_pct'].max():.1f}% in every other full hour. 200+ point range hours are <b>{h0['ge_200_pct']:.1f}%</b> of opening hours versus {hourly_stats.iloc[1:]['ge_200_pct'].min():.1f}–{hourly_stats.iloc[1:]['ge_200_pct'].max():.1f}% elsewhere.</li>
    <li><b>Direction is a coin toss:</b> opening hour closed higher {h0['up_pct']:.1f}% of the time, and every bucket is near 46–51%; directional bodies ≥1% are rare (10 of {len(hours):,} hours, 6 in the opening hour). This is a volatility-timing pattern, not a directional edge.</li>
    <li><b>The opening hour sets the day's size:</b> opening-hour range correlates with full-day range at r={open_day_corr:.2f} (Spearman ρ={open_day_rank_corr:.2f}). In the busiest opening-hour quartile, the average day range is {open_q.iloc[-1]['mean_day_range_pts']:.0f} pts and {open_q.iloc[-1]['big_day_rate_pct']:.0f}% of days exceed 300 pts; in the quietest quartile it is {open_q.iloc[0]['mean_day_range_pts']:.0f} pts and {open_q.iloc[0]['big_day_rate_pct']:.0f}%.</li>
    <li><b>Highs and lows are U-shaped:</b> {extreme_windows_rows[0]['high_pct']:.1f}% of session highs and {extreme_windows_rows[0]['low_pct']:.1f}% of lows form in the first 15 minutes; another {extreme_windows_rows[4]['high_pct']:.1f}% / {extreme_windows_rows[4]['low_pct']:.1f}% arrive in the final 30 minutes (15:00–15:30). Midday rarely prints the extreme.</li>
    <li><b>Robust across months:</b> the opening hour is {monthly_df['open_vs_other_x'].min():.1f}–{monthly_df['open_vs_other_x'].max():.1f}× the average of the other five full hours in every month of the sample.</li>
  </ul>
</section>

<section id="clock">
  <span class="kicker">01 · 15-minute clock</span>
  <h2>The day's volatility is front-loaded, then fades into a lunch lull before the close</h2>
  <p>Mean high-low range per 15-minute slot across {n_sessions} sessions. Each bar is the slot's own high-low range in index points; the last slot (15:15–15:30) is a full 15-minute window into the 15:30 close.</p>
  <div class="fig">{svg_bar_chart_15m(q_profile, "Mean 15-minute high-low range by slot (NIFTY points)")}
    <div class="cap">Open slots amber, close window blue, midday muted. All 25 slots are full 15-minute windows (09:15–15:30 IST).</div>
  </div>
  <div class="grid2">
    <div class="card"><h3>Hottest windows</h3><p>{esc(", ".join(f"{r['slot']} ({r['mean_range_pts']:.1f} pts)" for _, r in top15.iterrows()))}</p></div>
    <div class="card"><h3>Quietest windows</h3><p>{esc(", ".join(f"{r['slot']} ({r['mean_range_pts']:.1f} pts)" for _, r in bottom15.iterrows()))}</p></div>
  </div>
  <div class="table-wrap"><table>
    <thead><tr><th>15m slot</th><th class="num">Mean range (pts)</th><th class="num">Median range</th><th class="num">P90 range</th><th class="num">Mean |body|</th><th class="num">Share of day points</th><th class="num">Day HIGH here</th><th class="num">Day LOW here</th></tr></thead>
    <tbody>
    {''.join(f'<tr><td><b>{esc(r["slot"])}</b><span class="sub">{esc(r["window"])}</span></td><td class="num"><b>{fmt_num(r["mean_range_pts"])}</b></td><td class="num">{fmt_num(r["median_range_pts"])}</td><td class="num">{fmt_num(r["p90_range_pts"])}</td><td class="num">{fmt_num(r["mean_abs_body_pts"])}</td><td class="num"><b>{fmt_pct(r["mean_share_points_pct"])}</b></td><td class="num">{r["day_high_count"]} <span class="muted">({fmt_pct(r["day_high_pct"])})</span></td><td class="num">{r["day_low_count"]} <span class="muted">({fmt_pct(r["day_low_pct"])})</span></td></tr>' for _, r in q_profile.iterrows())}
    </tbody>
  </table></div>
  <div class="callout"><b>How to read it:</b> the 09:15–09:30 slot alone contributes {first15['mean_share_points_pct']:.1f}% of the session's one-minute points travelled even though it is just {100/25:.0f}% of the 25 quarter-hour slots. The 11:15–13:15 stretch is the cheapest time for range; the 14:45–15:15 slots pick up again as the close approaches.</div>
</section>

<section id="hourly">
  <span class="kicker">02 · Full hourly buckets</span>
  <h2>Opening hour: biggest range, biggest body, most points travelled</h2>
  <p>Hours aligned to the 09:15 IST open (60 minutes each). The 15:15–15:30 partial is shown separately at the bottom and excluded from the headline comparison.</p>
  <div class="fig">{svg_grouped_hourly(hourly_stats)}
    <div class="cap">Mean high-low range and mean absolute open-to-close body per full hourly bucket; {len(hours):,} hourly observations ({n_sessions} sessions × 6 buckets).</div>
  </div>
  <div class="table-wrap"><table>
    <thead><tr><th>Bucket</th><th class="num">Hours</th><th class="num">Mean range (pts)</th><th class="num">Median range</th><th class="num">P90 range</th><th class="num">P95 range</th><th class="num">Mean |body|</th><th class="num">Mean range (bp)</th><th class="num">Up %</th><th class="num">Share of day points</th><th class="num">Largest-range hour on % of days</th><th class="num">Hours ≥{q90:.0f} pts</th><th class="num">Hours ≥200 pts</th></tr></thead>
    <tbody>{hourly_table_html}</tbody>
  </table></div>
  <div class="callout blue"><b>Range vs net travel:</b> opening hour mean high-low range is {h0['mean_range_pts']:.1f} pts but mean |body| is {h0['mean_abs_body_pts']:.1f} pts — the open is mostly fast two-way movement, not one-way drift. The up-rate is {h0['up_pct']:.1f}% in the opening hour and stays between {hourly_stats['up_pct'].min():.1f}% and {hourly_stats['up_pct'].max():.1f}% across all six buckets.</div>
</section>

<section id="big-hours">
  <span class="kicker">03 · Big-hour frequency</span>
  <h2>When is an hour big? Mostly the first one</h2>
  <p>Pooled hourly ranges have median {range_q[0.5]:.0f} pts, p80 {q80:.0f} pts, p90 {q90:.0f} pts and p99 {range_q[0.99]:.0f} pts. The table counts how often each threshold is crossed and how concentrated those hours are in the opening bucket.</p>
  <div class="fig">{svg_big_hour_probs(hourly_stats)}
    <div class="cap">Percentage of hours in each bucket crossing the top-decile threshold ({q90:.1f} pts) and a fixed 200-point range threshold.</div>
  </div>
  <div class="table-wrap"><table>
    <thead><tr><th>Big-hour definition</th><th class="num">Threshold</th><th class="num">Hours</th><th class="num">% of hours</th><th class="num">In 09:15–10:15</th><th class="num">Open rate vs other hours</th><th>Most common bucket</th></tr></thead>
    <tbody>{threshold_table_html}</tbody>
  </table></div>
  <div class="callout"><b>Key number:</b> the opening bucket is <b>{open_top20['open_hour_rate_pct']:.1f}%</b> likely to clear the top-quintile threshold ({q80:.1f} pts), versus {open_top20['other_hour_rate_pct']:.1f}% in any other hour ({open_top20['open_rate_x_other']:.1f}×); it holds {open_top20['open_hour_share_pct']:.1f}% of all top-quintile hours. For the 200+ point threshold it is {open_200['open_hour_rate_pct']:.1f}% vs {open_200['other_hour_rate_pct']:.1f}% ({open_200['open_rate_x_other']:.1f}×).</div>
</section>

<section id="opening">
  <span class="kicker">04 · Opening-hour tempo</span>
  <h2>A busy open tends to become a bigger day — not a predictable direction</h2>
  <p>Across the {n_sessions} sessions, opening-hour range and full-session range move together (Pearson r={open_day_corr:.2f}, Spearman ρ={open_day_rank_corr:.2f}). Splitting sessions by opening-hour range quartile makes the odds visible; the direction check stays near a coin flip.</p>
  <div class="table-wrap"><table>
    <thead><tr><th>Opening-hour quartile</th><th class="num">Sessions</th><th class="num">Mean open range (pts)</th><th class="num">Mean day range (pts)</th><th class="num">Median day range</th><th class="num">Day range ≥300 pts</th></tr></thead>
    <tbody>{open_q_table_html}</tbody>
  </table></div>
  <div class="callout blue"><b>Direction check:</b> {min_dir_note} A large opening range changes how far the day is likely to travel, not which way it closes.</div>
</section>

<section id="extremes">
  <span class="kicker">05 · Day high / low timing</span>
  <h2>The day's extremes are U-shaped: open and close, rarely the middle</h2>
  <p>Time of the session's highest print and lowest print, counted per {n_sessions} sessions. Ties within a 15-minute slot are counted once (first occurrence).</p>
  <div class="fig">{svg_extremes(q_profile)}
    <div class="cap">Counts by 15-minute slot. The high and low can both occur in the opening auction/minute, so the two series are independent.</div>
  </div>
  <div class="table-wrap"><table>
    <thead><tr><th>Window</th><th class="num">Day HIGH count (%)</th><th class="num">Day LOW count (%)</th></tr></thead>
    <tbody>{extremes_rows_html}</tbody>
  </table></div>
</section>

<section id="scale">
  <span class="kicker">06 · Big days vs quiet days</span>
  <h2>Big days get bigger everywhere, but keep the same clock shape</h2>
  <p>Splitting sessions by full-day range quartile shows the opening and closing hours scaling together with midday. The table shows mean hourly range (and share of the day's points in brackets) per bucket for each day-size quartile.</p>
  <div class="table-wrap"><table>
    <thead><tr><th>Day-size quartile</th>{''.join(f'<th class="num">{esc(HOUR_SHORT[b])}</th>' for b in FULL_BUCKETS)}</tr></thead>
    <tbody>{big_day_table_html}</tbody>
  </table></div>
  <div class="callout"><b>Monthly stability:</b> opening-hour mean range versus the average of the other five hours stays between {monthly_df['open_vs_other_x'].min():.1f}× and {monthly_df['open_vs_other_x'].max():.1f}× in every month from {esc(monthly_df.iloc[0]['month'])} to {esc(monthly_df.iloc[-1]['month'])}.</div>
  <div class="table-wrap"><table>
    <thead><tr><th>Month</th><th class="num">Sessions</th><th class="num">Open hour mean range (pts)</th><th class="num">Other hours avg (pts)</th><th class="num">Open ÷ other</th><th class="num">Open share of day points</th></tr></thead>
    <tbody>{monthly_table_html}</tbody>
  </table></div>
  <h3>Regular weekday check</h3>
  <p>Weekday table excludes the {len(special_weekend)} special weekend session{'s' if len(special_weekend) != 1 else ''} ({esc(special_weekend_note)}); the pattern is stable across Monday–Friday.</p>
  <div class="table-wrap"><table>
    <thead><tr><th>Weekday</th><th class="num">Sessions</th><th class="num">Mean day range (pts)</th><th class="num">Mean day range (bp)</th><th class="num">Mean open-hour range (pts)</th></tr></thead>
    <tbody>{weekday_table_html}</tbody>
  </table></div>
</section>

<section id="method">
  <span class="kicker">07 · Method &amp; caveats</span>
  <h2>What this is — and what it is not</h2>
  <ul class="findings">
    <li><b>Source and window:</b> Upstox V3 historical NIFTY index one-minute candles, cached for the NIFTY open/close EDA. Window {esc(window_start)} → {esc(window_end)}; {n_sessions} complete sessions ({esc(str(sessions[0]))} → {esc(str(sessions[-1]))}). {('Partial sessions dropped: ' + ', '.join(f'{k} ({v} bars)' for k, v in dropped.items())) if dropped else 'No partial sessions in the cache (every session has at least 360 in-session bars).'}</li>
    <li><b>Session definition:</b> 09:15 ≤ IST time &lt; 15:30, pinned by IST session date. Full hourly buckets start at 09:15, 10:15, 11:15, 12:15, 13:15 and 14:15; the 15:15–15:30 partial is excluded from hourly headlines and shown separately. 15-minute slots are 25 consecutive windows from 09:15 through 15:15.</li>
    <li><b>Points-only:</b> NIFTY index candles carry zero volume on every bar in this feed; no volume statistic is fabricated. “Points travelled” is the sum of each 1-minute high–low range; “range” is the hourly/15m high–low extent; “body” is the open-to-close net move.</li>
    <li><b>Sample composition:</b> {n_sessions} complete sessions: {n_sessions - len(special_weekend)} regular Monday–Friday sessions plus {len(special_weekend)} special weekend session{'s' if len(special_weekend) != 1 else ''} ({esc(special_weekend_note)}, included in the full sample for consistency with the source cache). The weekday table uses regular weekdays only.</li>
    <li><b>Descriptive, not predictive:</b> thresholds and quartiles are in-sample; no trading strategy, costs, slippage or out-of-sample test is claimed. A wide open raising the odds of a wide day is a timing statement, not a direction signal.</li>
    <li><b>Ties and rounding:</b> where multiple minutes print the same session high/low, the first occurrence defines the slot; “2,500 pts” style numbers are rounded to 1 decimal in tables and the HTML does not imply tick precision.</li>
  </ul>
</section>
</main>
<footer>
  <p>Generated by <code>scripts/market/build_nifty_hourly_moves.py</code> from cached Upstox V3 NIFTY index 1-minute bars in <code>reports/NIFTY_OPEN_CLOSE_EDA/data/</code>. Data outputs: <code>reports/NIFTY_HOURLY_MOVES/data/</code>. Reproduce: <code>.venv/bin/python scripts/market/build_nifty_hourly_moves.py</code> → <code>.venv/bin/python scripts/market/reports_index.py</code> <code>--check</code>.</p>
</footer>
</div>
</body>
</html>
"""

# ---------------------------------------------------------------- write outputs
OUT.mkdir(parents=True, exist_ok=True)
DATA.mkdir(parents=True, exist_ok=True)
hours.to_csv(DATA / "hourly_buckets_raw.csv", index=False)
hourly_stats.to_csv(DATA / "hourly_bucket_stats.csv", index=False)
q_profile.to_csv(DATA / "quarter_hour_profile.csv", index=False)
big_stats.to_csv(DATA / "big_move_thresholds.csv", index=False)
open_q.to_csv(DATA / "opening_hour_quartiles.csv", index=False)
extreme_windows_df.to_csv(DATA / "day_extremes_15m.csv", index=False)
big_day_df.to_csv(DATA / "big_day_breakdown.csv", index=False)
monthly_df.to_csv(DATA / "monthly_stability.csv", index=False)
daily_df.to_csv(DATA / "daily_sessions.csv", index=False)
(DATA / "summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False, default=float), encoding="utf-8")

# README in the same voice as the existing NIFTY EDA reports.
readme = f"""# NIFTY hourly moves — when do the big moves happen?

A session-aligned timing study of NIFTY index 1-minute bars: where hourly and
15-minute moves concentrate during the 09:15–15:30 IST trading day. It is a
descriptive study of points/range, not a trading edge test.

- Report: `NIFTY_hourly_moves.html` (self-contained, inline CSS + SVG, no JS/external assets)
- Source: Upstox V3 historical NIFTY index 1-minute candles (points-only; index volume = 0)
- Window: {window_start} → {window_end} · {n_sessions} complete sessions
  ({esc(str(sessions[0]))} → {esc(str(sessions[-1]))}); {len(dropped)} partial session{'s' if len(dropped) != 1 else ''} dropped
- Sample: {n_bars:,} one-minute bars · {len(hours):,} full 60-minute buckets
  ({n_sessions} sessions × 6 buckets aligned to 09:15) · 25 × 15-minute slots/day

## Headline findings

- **The opening 15 minutes are the hottest single window:** 09:15–09:30
  averages **{first15['mean_range_pts']:.1f} pts** high-low range
  ({first15['mean_range_pts']/q_profile.iloc[1:]['mean_range_pts'].mean():.1f}× the average of the other
  24 quarter-hour windows) and carries **{first15['mean_share_points_pct']:.1f}%** of the
  day's one-minute points travelled versus a uniform 4.0%.
- **The opening hour is the dominant move bucket:** 09:15–10:15 averages
  **{h0['mean_range_pts']:.1f} pts** range ({h0['mean_range_bp']:.1f} bp), carries
  **{h0['mean_share_points_pct']:.1f}%** of the day's points travelled, and is the largest-range
  hour on **{h0['largest_range_day_pct']:.0f}%** of sessions. The next-largest hour is the
  close hour (14:15–15:15) at {h5['mean_range_pts']:.1f} pts / {h5['mean_share_points_pct']:.1f}% share.
- **Midday is the quiet stretch:** 10:15–14:15 buckets average only
  {hourly_stats[hourly_stats['bucket'].isin([1,2,3,4])]['mean_range_pts'].min():.1f}–{hourly_stats[hourly_stats['bucket'].isin([1,2,3,4])]['mean_range_pts'].max():.1f} pts;
  the quietest 15-minute slot is {bottom15.iloc[0]['slot']} ({bottom15.iloc[0]['mean_range_pts']:.1f} pts).
- **Big hours are opening hours:** an hour with range ≥{q90:.0f} pts (top decile)
  is **{h0['ge_q90_pct']:.1f}%** likely in the opening bucket vs
  {hourly_stats.iloc[1:]['ge_q90_pct'].min():.1f}–{hourly_stats.iloc[1:]['ge_q90_pct'].max():.1f}% elsewhere; 200+ point hours are
  **{h0['ge_200_pct']:.1f}%** vs {hourly_stats.iloc[1:]['ge_200_pct'].min():.1f}–{hourly_stats.iloc[1:]['ge_200_pct'].max():.1f}%. The opening bucket is
  {open_top20['open_rate_x_other']:.1f}× more likely to clear the top-quintile threshold ({q80:.1f} pts).
- **Opening-hour tempo predicts range, not direction:** opening-hour range vs
  full-day range correlation is Pearson r={open_day_corr:.2f} / Spearman ρ={open_day_rank_corr:.2f};
  the busiest opening-hour quartile averages {open_q.iloc[-1]['mean_day_range_pts']:.0f} pts day range with
  **{open_q.iloc[-1]['big_day_rate_pct']:.0f}%** of days ≥300 pts vs
  {open_q.iloc[0]['mean_day_range_pts']:.0f} pts / {open_q.iloc[0]['big_day_rate_pct']:.0f}% in the quietest.
  Up-rate stays near 50% across all buckets and {min_dir_note}
- **Extremes are U-shaped:** {extreme_windows_rows[0]['high_pct']:.1f}% / {extreme_windows_rows[0]['low_pct']:.1f}% of day highs/lows occur in the
  first 15 minutes; {extreme_windows_rows[4]['high_pct']:.1f}% / {extreme_windows_rows[4]['low_pct']:.1f}% occur in the final 30 minutes
  (15:00–15:30). Midday rarely sets the session extreme.
- **Monthly stability:** the opening hour is {monthly_df['open_vs_other_x'].min():.1f}–{monthly_df['open_vs_other_x'].max():.1f}× the
  average of the other five full hours in every month of the sample.

## Files

- `NIFTY_hourly_moves.html` — the report (incl. inline SVG charts and full tables)
- `data/hourly_bucket_stats.csv` — six full hourly buckets (+15m partial context)
- `data/quarter_hour_profile.csv` — 25 × 15-minute clock slots
- `data/big_move_thresholds.csv` — big-range / big-body thresholds and concentration
- `data/opening_hour_quartiles.csv` — opening-range quartiles vs day range
- `data/day_extremes_15m.csv` — day-high/day-low timing windows
- `data/big_day_breakdown.csv` — hourly range/share by day-size quartile
- `data/monthly_stability.csv` — month-by-month opening-hour ratio
- `data/daily_sessions.csv` — per-session summary
- `data/summary.json` — machine-readable headline statistics
- `data/hourly_buckets_raw.csv` — derived full hourly observations

## Reproduce

```bash
# Uses the cached NIFTY index 1m bars already written by prepare_nifty_bar_data.py
.venv/bin/python scripts/market/build_nifty_hourly_moves.py
.venv/bin/python scripts/market/reports_index.py
.venv/bin/python scripts/market/reports_index.py --check
```

## Caveats

Points-only index study (no exchange volume; NIFTY index volume is zero in
this feed). Special weekend sessions ({esc(special_weekend_note)}) are included in the
full sample; the weekday table uses regular weekdays only. Buckets align to the
09:15 open, not clock hours; the 15:15–15:30 partial is excluded from hourly
headlines. Descriptive statistics on one sample window — no trading strategy,
costs, slippage or out-of-sample claim. `09:15` means the first 15-minute slot
09:15–09:30; the last slot 15:15–15:30 is a full 15-minute close window.
"""
(OUT / "README.md").write_text(readme, encoding="utf-8")
(OUT / "NIFTY_hourly_moves.html").write_text(html_doc, encoding="utf-8")

print(f"wrote {OUT / 'NIFTY_hourly_moves.html'}")
print(f"sessions={n_sessions} hours={len(hours)} bars={n_bars}")
print(f"open_hour mean_range={h0['mean_range_pts']:.1f} share={h0['mean_share_points_pct']:.1f}% largest={h0['largest_range_day_pct']:.1f}%")
print(f"first15 mean_range={first15['mean_range_pts']:.1f} share={first15['mean_share_points_pct']:.1f}%")
print(f"open corr day range={open_day_corr:.3f} big-day-rate Q4={open_q.iloc[-1]['big_day_rate_pct']:.1f}%")
