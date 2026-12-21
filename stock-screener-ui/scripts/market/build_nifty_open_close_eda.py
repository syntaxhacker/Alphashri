#!/usr/bin/env python3
"""Build the NIFTY open/close-minutes EDA report (static HTML, inline SVG).

Adapted from reports/MNQ_OPEN_CLOSE_EDA/build_mnq_open_close_eda.py (§H
within-hour statistics): minute-of-hour profile vs MID (minutes 15-44),
per-day paired ratios, equal-weight forest, per-candle day-clustered CIs,
within-hour direction tests and absolute block moves — all recomputed here
for IST buckets aligned to the 09:15 session open.

Inputs: reports/NIFTY_OPEN_CLOSE_EDA/data/minute_1m.{pkl,parquet} (written by
scripts/market/prepare_nifty_bar_data.py) + futures_1m supplement + manifest.
Outputs: reports/NIFTY_OPEN_CLOSE_EDA/NIFTY_open_close_EDA.html, data/*.csv.

Headline is POINTS-only: Upstox NIFTY index 1m candles carry zero volume, so
no volume ratio is fabricated for the index. Volume appears only in the
labelled live-contract futures supplement (21 sessions).
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent.parent
OUT = ROOT / "reports" / "NIFTY_OPEN_CLOSE_EDA"
DATA = OUT / "data"
rng = np.random.default_rng(42)

AMBER, BLUE, GREEN, RED, VIOLET = "#FFB020", "#63B3FF", "#2FE08A", "#FF5C6C", "#B79CFF"
INK, MUTED, DIM, GRID = "#E8E8E8", "#9B9B9B", "#AEB6C2", "#2C313B"
BUCKETS = [0, 1, 2, 3, 4, 5]
BUCKET_LABEL = {0: "09:15", 1: "10:15", 2: "11:15", 3: "12:15", 4: "13:15", 5: "14:15"}
FULL = [0, 1, 2, 3, 4, 5]
CORE = [1, 2, 3, 4]  # excludes open bucket (09:15) and close bucket (14:15)
WIN_PLAIN = {"F1": "first 1 min", "F3": "first 3 min", "F5": "first 5 min",
             "L1": "last 1 min", "L3": "last 3 min", "L5": "last 5 min"}
WIN_RANGES = {"F1": (0, 0), "F3": (0, 2), "F5": (0, 4), "MID": (15, 44),
              "L1": (59, 59), "L3": (57, 59), "L5": (55, 59)}


def load_cache(stem):
    for ext, fn in [("parquet", pd.read_parquet), ("pkl", pd.read_pickle)]:
        p = DATA / f"{stem}.{ext}"
        if p.exists():
            return fn(p)
    raise FileNotFoundError(f"missing {stem}.{{parquet,pkl}} in {DATA}")


def wilson(k, n, z=1.96):
    if n == 0:
        return (np.nan, np.nan)
    p = k / n
    den = 1 + z * z / n
    c = (p + z * z / (2 * n)) / den
    h = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (max(0.0, c - h), min(1.0, c + h))


def med_ci_rng(x, local_rng, B=2000):
    x = np.asarray(pd.Series(x).dropna(), float)
    if len(x) < 5:
        return (np.nan, np.nan)
    idx = local_rng.integers(0, len(x), (B, len(x)))
    return tuple(np.percentile(np.median(x[idx], axis=1), [2.5, 97.5]))


def ratio_summary(x, local_rng, B=2000):
    x = np.asarray(pd.Series(x).dropna(), float)
    lo, hi = med_ci_rng(x, local_rng, B)
    return dict(median=float(np.median(x)), lo=float(lo), hi=float(hi),
                mean=float(np.mean(x)), pgt=float(np.mean(x > 1)), n=int(len(x)))


def sgn(x):
    return np.sign(pd.Series(x, dtype=float))


def align_prob(a, b):
    a, b = pd.Series(a, dtype=float), pd.Series(b, dtype=float)
    m = a.notna() & b.notna() & (a != 0) & (b != 0)
    k = int((sgn(a[m]) == sgn(b[m])).sum())
    n = int(m.sum())
    lo, hi = wilson(k, n)
    return dict(n=n, k=k, p=k / n if n else np.nan, lo=lo, hi=hi)


def esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;")


# ---------------------------------------------------------------- data
manifest = json.loads((DATA / "manifest.json").read_text())
df = load_cache("minute_1m")
df["session"] = pd.to_datetime(df["session"]).dt.date
df["date_str"] = df["session"].astype(str)
counts = df.groupby("date_str").size()
keep_days = sorted(counts[counts >= 360].index.tolist())
N = len(keep_days)
D0, D1 = keep_days[0], keep_days[-1]
dropped = {d: int(counts[d]) for d in counts.index if d not in keep_days}
day = df[df["date_str"].isin(keep_days) & df["bucket"].isin(FULL)].copy()
partial1515 = df[df["date_str"].isin(keep_days) & (df["bucket"] == 6)].copy()

# hourly candles (>=58 bars), with window rates and segment moves

# hourly candles (>=58 bars): vectorized over (date_str, bucket) groups
n_bars_series = day.groupby(["date_str", "bucket"]).size()
valid_mask = n_bars_series >= 58
candles = pd.DataFrame({"n_bars": n_bars_series[valid_mask]}).reset_index()
candles["date_str"] = candles["date_str"].astype(str)
candles["bucket"] = candles["bucket"].astype(int)

for w, (lo, hi) in WIN_RANGES.items():
    sub = day[(day["minute_of_hour"] >= lo) & (day["minute_of_hour"] <= hi)]
    m = sub.groupby(["date_str", "bucket"])["range_pts"].mean().rename(w + "_rng")
    candles = candles.merge(m.reset_index(), on=["date_str", "bucket"], how="left")

_SEG_WINDOWS = {
    "mv_first1": (0, 0), "mv_rest_after1": (1, 59), "mv_first5": (0, 4),
    "mv_rest_after5": (5, 59), "mv_full": (0, 59), "mv_prior55": (0, 54),
    "mv_last5": (55, 59), "mv_prior59": (0, 58), "mv_last1": (59, 59),
}
for col, (lo, hi) in _SEG_WINDOWS.items():
    sub = day[(day["minute_of_hour"] >= lo) & (day["minute_of_hour"] <= hi)]
    fo = sub.groupby(["date_str", "bucket"])["open"].first().rename("_fo")
    lc = sub.groupby(["date_str", "bucket"])["close"].last().rename("_lc")
    tmp = pd.concat([fo, lc], axis=1)
    tmp[col] = tmp["_lc"] - tmp["_fo"]
    candles = candles.merge(tmp[[col]].reset_index(), on=["date_str", "bucket"], how="left")

candles_full = candles.copy()
candles_core = candles[candles["bucket"].isin(CORE)].copy()

# minute-of-hour pooled profile (full / core)
_full_moh = day[day["bucket"].isin(FULL)]
_core_moh = day[day["bucket"].isin(CORE)]
moh_full_mean = _full_moh.groupby("minute_of_hour")["range_pts"].mean()
moh_core_mean = _core_moh.groupby("minute_of_hour")["range_pts"].mean()
moh_full_n = _full_moh.groupby("minute_of_hour").size()
moh_core_n = _core_moh.groupby("minute_of_hour").size()
moh_rows = [dict(minute=m,
                 rng_full=float(moh_full_mean.get(m, np.nan)),
                 rng_core=float(moh_core_mean.get(m, np.nan)),
                 n_full=int(moh_full_n.get(m, 0)),
                 n_core=int(moh_core_n.get(m, 0))) for m in range(60)]
moh_prof = pd.DataFrame(moh_rows)
moh_mid = {}
for scope, rc in [("full", "rng_full"), ("core", "rng_core")]:
    mid = moh_prof[(moh_prof["minute"] >= 15) & (moh_prof["minute"] <= 44)][rc].mean()
    moh_mid[scope] = dict(rng=float(mid))
    for lab, sel in [("min0", moh_prof["minute"] == 0), ("first5", moh_prof["minute"] <= 4),
                     ("last5", moh_prof["minute"] >= 55), ("min59", moh_prof["minute"] == 59)]:
        moh_mid[scope][lab + "_rng"] = float(moh_prof.loc[sel, rc].mean())


def moh_x(scope, lab):
    return moh_mid[scope][lab + "_rng"] / moh_mid[scope]["rng"]


# per-day pooled-bar ratios (full needs all six buckets >=58; core pools core buckets)
def perday_pooled(bucket_list, require_all):
    base = candles[candles["bucket"].isin(bucket_list)].copy()
    if require_all:
        by_day = base.groupby("date_str")["bucket"].agg(lambda s: sorted(set(s)))
        days = [d for d in keep_days if list(by_day.get(d, [])) == list(bucket_list)]
    else:
        days = sorted(base["date_str"].unique().tolist())
    src = day[day["date_str"].isin(days) & day["bucket"].isin(bucket_list)]
    # precompute per-day window means
    rates_by_w = {}
    for w, (lo, hi) in WIN_RANGES.items():
        sub = src[(src["minute_of_hour"] >= lo) & (src["minute_of_hour"] <= hi)]
        rates_by_w[w] = sub.groupby("date_str")["range_pts"].mean()
    ratios = {w: [] for w in ["F1", "F3", "F5", "L5", "L3", "L1"]}
    for d in days:
        mid = float(rates_by_w["MID"].get(d, np.nan))
        for w in ratios:
            v = float(rates_by_w[w].get(d, np.nan))
            ratios[w].append(v / mid if (np.isfinite(v) and np.isfinite(mid) and mid != 0) else np.nan)
    return days, ratios


paired_h, paired_rows = {}, []
for scope, bl, req in [("full", FULL, True), ("core", CORE, False)]:
    days, ratios = perday_pooled(bl, req)
    lrng = np.random.default_rng(42)
    for w in ["F1", "F3", "F5", "L5", "L3", "L1"]:
        s = ratio_summary(ratios[w], lrng)
        paired_h[(scope, w)] = s
        paired_rows.append(dict(scope=scope, window=w, metric="rng_pts", n_days=s["n"], median=s["median"],
                                lo=s["lo"], hi=s["hi"], mean=s["mean"], p_gt=s["pgt"]))

# equal-weight forest (per-day mean of per-candle rates)
forest_h, forest_rows, forest_data = {}, [], []
rng_f = np.random.default_rng(42)
for scope, csub in [("full", candles_full), ("core", candles_core)]:
    dmean = csub.groupby("date_str").mean(numeric_only=True)
    for w in ["F1", "F5", "L1", "L5"]:
        a, b = dmean[w + "_rng"].to_numpy(float), dmean["MID_rng"].to_numpy(float)
        ok = np.isfinite(a) & np.isfinite(b) & (b > 0)
        s = ratio_summary(a[ok] / b[ok], rng_f)
        forest_h[(scope, w)] = s
        col = AMBER if w.startswith("F") else RED
        forest_rows.append((f"{scope} buckets - {WIN_PLAIN[w]} - points", s["median"], s["lo"], s["hi"], col))
        forest_data.append(dict(scope=scope, window=w, metric="rng_pts", median=s["median"], lo=s["lo"],
                                hi=s["hi"], p_gt=s["pgt"], n=s["n"]))

# per-candle ratios with day-cluster bootstrap (seed 7, B=1000)
def cluster_stats(csub, scope_name):
    wins = ["F1", "F3", "F5", "L1", "L3", "L5"]
    mat = np.vstack([(csub[w + "_rng"] / csub["MID_rng"]).to_numpy(float) for w in wins])
    days_sorted = sorted(csub["date_str"].unique().tolist())
    didx = {d: i for i, d in enumerate(days_sorted)}
    by_day = [[] for _ in days_sorted]
    for i, d in enumerate(csub["date_str"].tolist()):
        by_day[didx[d]].append(i)
    lrng = np.random.default_rng(7)
    B = 1000
    med_boot = np.empty((B, len(wins))); p_boot = np.empty((B, len(wins)))
    for rep in range(B):
        samp = lrng.integers(0, len(days_sorted), len(days_sorted))
        idx = np.concatenate([by_day[int(j)] for j in samp])
        sub = mat[:, idx]
        med_boot[rep] = np.median(sub, axis=1)
        p_boot[rep] = np.mean(sub > 1, axis=1)
    out, rows = {}, []
    for k, w in enumerate(wins):
        mp = np.percentile(med_boot[:, k], [2.5, 97.5]); pp = np.percentile(p_boot[:, k], [2.5, 97.5])
        st = dict(median=float(np.median(mat[k])), mean=float(np.mean(mat[k])), pgt=float(np.mean(mat[k] > 1)),
                  med_lo=float(mp[0]), med_hi=float(mp[1]), p_lo=float(pp[0]), p_hi=float(pp[1]),
                  n=int(mat.shape[1]), n_days=len(days_sorted))
        out[w] = st
        rows.append(dict(scope=scope_name, window=w, metric="rng_pts", **st))
    return out, rows


pc_full, pc_full_rows = cluster_stats(candles_full, "full")
pc_core, pc_core_rows = cluster_stats(candles_core, "core")

# direction tests + tertiles
def align_rows(csub):
    defs = [("first1_rest", "mv_first1", "mv_rest_after1"), ("first5_rest", "mv_first5", "mv_rest_after5"),
            ("prior55_last5", "mv_prior55", "mv_last5"), ("prior59_last1", "mv_prior59", "mv_last1"),
            ("first5_full_overlap", "mv_first5", "mv_full")]
    return {tid: align_prob(csub[a], csub[b]) for tid, a, b in defs}


htf_full, htf_core = align_rows(candles_full), align_rows(candles_core)
htf_chart_rows = [
    ("FULL - 1st min -> rest", htf_full["first1_rest"]), ("FULL - first 5 -> rest", htf_full["first5_rest"]),
    ("FULL - prior 55 -> last 5", htf_full["prior55_last5"]), ("FULL - prior 59 -> last 1", htf_full["prior59_last1"]),
    ("CORE - 1st min -> rest", htf_core["first1_rest"]), ("CORE - first 5 -> rest", htf_core["first5_rest"]),
    ("CORE - prior 55 -> last 5", htf_core["prior55_last5"]), ("CORE - prior 59 -> last 1", htf_core["prior59_last1"]),
]
htf_data = [dict(scope=s, test=t, k=r["k"], n=r["n"], p=r["p"], lo=r["lo"], hi=r["hi"])
            for s, hd in [("full", htf_full), ("core", htf_core)] for t, r in hd.items()]


def tert_align(csub, group_col, a_col, b_col):
    vals = csub[group_col].abs()
    qs = np.nanquantile(vals, [0, 1 / 3, 2 / 3, 1])
    out = []
    for i in range(3):
        m = (vals >= qs[i]) & ((vals <= qs[i + 1]) if i == 2 else (vals < qs[i + 1]))
        r = align_prob(csub.loc[m, a_col], csub.loc[m, b_col])
        out.append(dict(tertile=i + 1, n=r["n"], k=r["k"], p=float(r["p"]), lo=float(r["lo"]), hi=float(r["hi"]),
                        mean_abs_pts=float(vals[m].mean())))
    return out


tert_first5 = tert_align(candles_full, "mv_first5", "mv_first5", "mv_rest_after5")
tert_last5 = tert_align(candles_full, "mv_last5", "mv_prior55", "mv_last5")
tert_rows = ([dict(scope="full", grouping="abs_first5", **r) for r in tert_first5] +
             [dict(scope="full", grouping="abs_last5", **r) for r in tert_last5])

# absolute block moves (endpoint-complete candles)
_ABS_LOS = [0, 15, 20, 25, 30, 35, 40, 55]
_abs_bm_cache = {}
def _abs_bm(lo):
    if lo in _abs_bm_cache:
        return _abs_bm_cache[lo]
    o = day[day["minute_of_hour"] == lo].groupby(["date_str", "bucket"])["open"].first()
    c = day[day["minute_of_hour"] == lo + 4].groupby(["date_str", "bucket"])["close"].first()
    idx = o.index.intersection(c.index)
    s = (c.loc[idx] - o.loc[idx]).abs()
    _abs_bm_cache[lo] = s
    return s

def abs_stats(csub):
    keys_ds = csub["date_str"].tolist()
    keys_b = csub["bucket"].tolist()
    # validity: all required bm present
    bm_arrays = {lo: _abs_bm(lo) for lo in _ABS_LOS}
    first_arr = np.array([bm_arrays[0].get((ds, int(b)), np.nan) for ds, b in zip(keys_ds, keys_b)], dtype=float)
    last_arr = np.array([bm_arrays[55].get((ds, int(b)), np.nan) for ds, b in zip(keys_ds, keys_b)], dtype=float)
    mid_arrs = [np.array([bm_arrays[st].get((ds, int(b)), np.nan) for ds, b in zip(keys_ds, keys_b)], dtype=float)
                for st in [15, 20, 25, 30, 35, 40]]
    valid = np.isfinite(first_arr) & np.isfinite(last_arr)
    for a in mid_arrs:
        valid = valid & np.isfinite(a)
    first = first_arr[valid]
    last = last_arr[valid]
    mid_stack = np.vstack(mid_arrs)[:, valid] if valid.any() else np.empty((6, 0))
    midavg = mid_stack.mean(axis=0) if mid_stack.size else np.array([])
    kf, kl = int(np.sum(first > midavg)), int(np.sum(last > midavg))
    lof, hif = wilson(kf, len(first)); lol, hil = wilson(kl, len(last))
    return dict(n=int(len(first)), first5_mean=float(first.mean()), first5_median=float(np.median(first)),
                midavg_mean=float(midavg.mean()), midavg_median=float(np.median(midavg)),
                last5_mean=float(last.mean()), last5_median=float(np.median(last)),
                first5_diff_median=float(np.median(first - midavg)), last5_diff_median=float(np.median(last - midavg)),
                p_first_gt=float(kf / len(first)) if len(first) else np.nan, p_first_lo=float(lof), p_first_hi=float(hif),
                p_last_gt=float(kl / len(last)) if len(last) else np.nan, p_last_lo=float(lol), p_last_hi=float(hil))


abs_full, abs_core = abs_stats(candles_full), abs_stats(candles_core)
saw_mult5 = float(day[day["minute_of_hour"] % 5 == 0].query("minute_of_hour != 0")["range_pts"].mean()
                  / day[day["minute_of_hour"] % 5 != 0]["range_pts"].mean()) if len(day) else np.nan

# per-bucket pooled ratios + concentration shares (points travelled = sum range_pts)
bucket_rows = []
total_pts = float(day["range_pts"].sum())
for b in BUCKETS:
    sub = day[day["bucket"] == b]
    def pm(lo, hi, col="range_pts"):
        s = sub[(sub["minute_of_hour"] >= lo) & (sub["minute_of_hour"] <= hi)][col]
        return float(s.mean()) if len(s) else np.nan
    mid = pm(15, 44)
    seg_tot = float(sub["range_pts"].sum())
    def seg_share(lo, hi):
        return float(sub[(sub["minute_of_hour"] >= lo) & (sub["minute_of_hour"] <= hi)]["range_pts"].sum()) / seg_tot if seg_tot else np.nan
    bucket_rows.append(dict(
        bucket=b, label=BUCKET_LABEL[b], n_bars=int(len(sub)), n_candles=int((candles["bucket"] == b).sum()),
        mid_rng=mid, first5_rng_x=pm(0, 4) / mid, last5_rng_x=pm(55, 59) / mid,
        min0_rng_x=pm(0, 0) / mid, min59_rng_x=pm(59, 59) / mid,
        share_pts_total=float(sub["range_pts"].sum()) / total_pts,
        share_first5=seg_share(0, 4), share_mid=seg_share(15, 44), share_last5=seg_share(55, 59),
        share_other=1 - seg_share(0, 4) - seg_share(15, 44) - seg_share(55, 59)))
bucket_stats = pd.DataFrame(bucket_rows)
share_sorted = bucket_stats.sort_values("share_pts_total", ascending=False)
top2_share = float(share_sorted.head(2)["share_pts_total"].sum())
top_bucket = share_sorted.iloc[0]

def brow(b):
    return bucket_stats[bucket_stats["bucket"] == b].iloc[0]

# boundary cases: open sensitivity, close knock-on, 15:15 partial
def pooled_ratio(frame, wlo, whi, mlo=15, mhi=44):
    a = frame[(frame["minute_of_hour"] >= wlo) & (frame["minute_of_hour"] <= whi)]["range_pts"].mean()
    bb = frame[(frame["minute_of_hour"] >= mlo) & (frame["minute_of_hour"] <= mhi)]["range_pts"].mean()
    return float(a / bb)


f5_full_all = pooled_ratio(day, 0, 4)
no_open_frame = day[day["bucket"] != 0]
f5_full_noopen = pooled_ratio(no_open_frame, 0, 4)
open_bias_pct = (f5_full_noopen / f5_full_all - 1) * 100 if f5_full_all else np.nan
open_bucket_f5 = float(brow(0)["first5_rng_x"])
# open first-5 vs day core MID, per day
_core_mid_day = day[day["bucket"].isin(CORE) & day["minute_of_hour"].between(15, 44)].groupby("date_str")["range_pts"].mean()
_open_f5_day = day[(day["bucket"] == 0) & (day["minute_of_hour"] <= 4)].groupby("date_str")["range_pts"].mean()
open_vs_daymid = (_open_f5_day / _core_mid_day).dropna()
open_vs_daymid_s = ratio_summary(open_vs_daymid, np.random.default_rng(42))
close_bucket_l5 = float(brow(5)["last5_rng_x"])
close_bucket_min59 = float(brow(5)["min59_rng_x"])
other_l5 = [float(brow(b)["last5_rng_x"]) for b in range(5)]
partial_rng_per_min = float(partial1515["range_pts"].mean()) if len(partial1515) else np.nan
partial_vs_close_mid = partial_rng_per_min / float(brow(5)["mid_rng"]) if np.isfinite(partial_rng_per_min) else np.nan
boundary_rows = [
    dict(case="open_f5_vs_own_bucket_mid_pooled_x", value=open_bucket_f5, n=N),
    dict(case="open_f5_vs_day_core_mid_perday_median_x", value=open_vs_daymid_s["median"], n=open_vs_daymid_s["n"]),
    dict(case="pooled_f5_mid_full_all_x", value=f5_full_all, n=N),
    dict(case="pooled_f5_mid_full_excl_0915_bucket_x", value=f5_full_noopen, n=N),
    dict(case="excl_0915_bucket_bias_pct", value=float(open_bias_pct), n=N),
    dict(case="close_bucket_1415_last5_pooled_x", value=close_bucket_l5, n=N),
    dict(case="close_bucket_1415_min59_pooled_x", value=close_bucket_min59, n=N),
    dict(case="partial_1515_rng_per_min", value=partial_rng_per_min, n=int(len(partial1515))),
    dict(case="partial_vs_1415_mid_x", value=float(partial_vs_close_mid), n=int(len(partial1515))),
]

# futures volume supplement (labelled small sample; single live contract, no roll)
fut = load_cache("futures_1m") if (DATA / "futures_1m.pkl").exists() or (DATA / "futures_1m.parquet").exists() else pd.DataFrame()
fut_summary = []
fut_paired = {}
if len(fut):
    fut["session"] = pd.to_datetime(fut["session"]).dt.date
    fut["date_str"] = fut["session"].astype(str)
    fday = fut[fut["bucket"].isin(FULL)].copy()
    for w, (lo, hi) in WIN_RANGES.items():
        s = fday[(fday["minute_of_hour"] >= lo) & (fday["minute_of_hour"] <= hi)]["volume"]
        fut_summary.append(dict(window=w, vol_per_min=float(s.mean()) if len(s) else np.nan, n_bars=int(len(s))))
    ftab = {r["window"]: r["vol_per_min"] for r in fut_summary}
    for w in ["F1", "F5"]:
        s = fday[(fday["minute_of_hour"] >= WIN_RANGES[w][0]) & (fday["minute_of_hour"] <= WIN_RANGES[w][1])]
        fut_paired[w] = float(s["volume"].mean() / ftab["MID"]) if ftab.get("MID") else np.nan
    for w in ["L5", "L1"]:
        s = fday[(fday["minute_of_hour"] >= WIN_RANGES[w][0]) & (fday["minute_of_hour"] <= WIN_RANGES[w][1])]
        fut_paired[w] = float(s["volume"].mean() / ftab["MID"]) if ftab.get("MID") else np.nan
    fut_tot = float(fday["volume"].sum())
    fut_bucket_share = [(BUCKET_LABEL[b], float(fday[fday["bucket"] == b]["volume"].sum()) / fut_tot if fut_tot else np.nan) for b in BUCKETS]
else:
    fut_bucket_share = []

# ---------------------------------------------------------------- svg helpers
def svg_open(w, h, title):
    return (f'<svg viewBox="0 0 {w} {h}" role="img" aria-label="{esc(title)}" '
            f'style="width:100%;height:auto;display:block;font-family:var(--mono)">')


def txt(x, y, s, size=11, fill=DIM, anchor="middle", weight="400", halo=False):
    extra = ' style="paint-order:stroke" stroke="#13161C" stroke-width="4" stroke-linejoin="round"' if halo else ""
    return (f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" fill="{fill}" '
            f'text-anchor="{anchor}" font-weight="{weight}"{extra}>{esc(s)}</text>')


def forest_svg(rows, xmax=1.6):
    Wd = 1180
    rh, T, B, L, R = 46, 34, 30, 430, 130
    Hd = T + rh * len(rows) + B
    Lx = L
    pw = Wd - L - R
    X = lambda v: Lx + pw * min(v, xmax) / xmax
    parts = [svg_open(Wd, Hd, "Ratio forest plot")]
    ticks = [0, 0.5, 1, 1.5, 2.0, 2.5]
    for gv in [t for t in ticks if t <= xmax + 1e-9]:
        parts.append(f'<line x1="{X(gv):.0f}" y1="{T-8}" x2="{X(gv):.0f}" y2="{T+rh*len(rows)}" stroke="{GRID}"/>')
        parts.append(txt(X(gv), T + rh * len(rows) + 18, f"{gv:g}x", 10, MUTED))
    parts.append(f'<line x1="{X(1):.0f}" y1="{T-14}" x2="{X(1):.0f}" y2="{T+rh*len(rows)}" stroke="{INK}" stroke-width="1.5" stroke-dasharray="6 4"/>')
    parts.append(txt(X(1), T - 20, "1.0x = same as baseline", 10, INK, "middle"))
    for i, (label, med, lo, hi, col) in enumerate(rows):
        y = T + rh * i + rh / 2
        parts.append(txt(L - 12, y + 4, label, 11, INK, "end"))
        parts.append(f'<line x1="{X(lo):.0f}" y1="{y}" x2="{X(hi):.0f}" y2="{y}" stroke="{col}" stroke-width="3"/>')
        parts.append(f'<line x1="{X(lo):.0f}" y1="{y-6}" x2="{X(lo):.0f}" y2="{y+6}" stroke="{col}" stroke-width="2"/>')
        parts.append(f'<line x1="{X(hi):.0f}" y1="{y-6}" x2="{X(hi):.0f}" y2="{y+6}" stroke="{col}" stroke-width="2"/>')
        parts.append(f'<circle cx="{X(med):.0f}" cy="{y}" r="5.5" fill="{col}"/>')
        parts.append(txt(X(hi) + 10, y + 4, f"{med:.2f}x", 11, col, "start", "600", halo=True))
    parts.append("</svg>")
    return "".join(parts)


def prob_svg(rows):
    Wd, rh, T, B, L, R = 1180, 44, 30, 34, 470, 190
    Hd = T + rh * len(rows) + B
    lo_x, hi_x = 32, 72
    X = lambda v: L + (Wd - L - R) * (v - lo_x) / (hi_x - lo_x)
    parts = [svg_open(Wd, Hd, "HTF alignment probabilities")]
    for gv in [35, 40, 45, 50, 55, 60, 65, 70]:
        parts.append(f'<line x1="{X(gv):.0f}" y1="{T-6}" x2="{X(gv):.0f}" y2="{T+rh*len(rows)}" stroke="{GRID}"/>')
        parts.append(txt(X(gv), T + rh * len(rows) + 18, f"{gv}%", 10, MUTED))
    parts.append(f'<line x1="{X(50):.0f}" y1="{T-16}" x2="{X(50):.0f}" y2="{T+rh*len(rows)}" stroke="{INK}" stroke-width="1.5" stroke-dasharray="6 4"/>')
    parts.append(txt(X(50), T - 22, "50% = coin flip", 10, INK, "middle"))
    for i, (label, r) in enumerate(rows):
        y = T + rh * i + rh / 2
        col = GREEN if r["lo"] > 0.5 else (RED if r["hi"] < 0.5 else MUTED)
        parts.append(txt(L - 12, y + 4, label, 11, INK, "end"))
        parts.append(f'<line x1="{X(r["lo"]*100):.0f}" y1="{y}" x2="{X(r["hi"]*100):.0f}" y2="{y}" stroke="{col}" stroke-width="3"/>')
        parts.append(f'<line x1="{X(r["lo"]*100):.0f}" y1="{y-6}" x2="{X(r["lo"]*100):.0f}" y2="{y+6}" stroke="{col}" stroke-width="2"/>')
        parts.append(f'<line x1="{X(r["hi"]*100):.0f}" y1="{y-6}" x2="{X(r["hi"]*100):.0f}" y2="{y+6}" stroke="{col}" stroke-width="2"/>')
        parts.append(f'<circle cx="{X(r["p"]*100):.0f}" cy="{y}" r="5.5" fill="{col}"/>')
        parts.append(txt(X(r["hi"] * 100) + 10, y + 4, f'{r["p"]*100:.1f}%  (n={r["n"]})', 11, col, "start", "600", halo=True))
    parts.append("</svg>")
    return "".join(parts)


def minute_of_hour_svg():
    Wd, Hd = 1180, 388
    L, R, GAP, PW = 56, 18, 44, 531
    STEP = PW / 59
    R_T, R_H, R_B = 56, 100, 156
    V_T, V_H, V_B = 213, 74, 287
    ymax = float(max(moh_prof["rng_full"].max(), moh_prof["rng_core"].max())) * 1.15 or 25.0
    Yr = lambda v: R_B - R_H * v / ymax
    parts = [svg_open(Wd, Hd, "Points by minute within the hour, full buckets versus core buckets")]
    panels = [("full", L, "A - ALL DAY BUCKETS 09:15-14:15", f"IST buckets 09:15, 10:15, 11:15, 12:15, 13:15, 14:15 - {len(candles_full):,} hourly candles - {N} days", "pfN1A"),
              ("core", L + PW + GAP, "B - CORE BUCKETS (no open/close bucket)", f"IST buckets 10:15, 11:15, 12:15, 13:15 - {len(candles_core):,} hourly candles - {N} days", "pfN1B")]
    for scope, x0, title, sub, gid in panels:
        X = lambda m, x0=x0: x0 + PW * m / 59
        rng_col = "rng_full" if scope == "full" else "rng_core"
        parts.append(f'<rect x="{X(15)-STEP/2:.1f}" y="{R_T}" width="{30*STEP:.1f}" height="{V_B-R_T}" fill="{BLUE}" opacity=".08"/>')
        for gv in [0, ymax * 0.25, ymax * 0.5, ymax * 0.75, ymax]:
            y = Yr(gv)
            parts.append(f'<line x1="{x0}" y1="{y:.0f}" x2="{x0+PW}" y2="{y:.0f}" stroke="{GRID}" stroke-width="1"/>')
            parts.append(txt(x0 - 7, y + 4, f"{gv:.0f}", 10, MUTED, "end"))
        for bx in [X(15) - STEP / 2, X(44) + STEP / 2]:
            parts.append(f'<line x1="{bx:.1f}" y1="{R_T}" x2="{bx:.1f}" y2="{V_B}" stroke="{DIM}" stroke-width="1" stroke-dasharray="4 4" opacity=".35"/>')
        parts.append(f'<line x1="{x0}" y1="{V_B}" x2="{x0+PW}" y2="{V_B}" stroke="{GRID}"/>')
        parts.append(f'<defs><linearGradient id="{gid}" x1="0" y1="0" x2="0" y2="1">'
                     f'<stop offset="0" stop-color="{AMBER}" stop-opacity=".38"/>'
                     f'<stop offset="1" stop-color="{AMBER}" stop-opacity=".03"/></linearGradient></defs>')
        pts = " ".join(f"{X(int(r['minute'])):.1f},{Yr(float(r[rng_col])):.1f}" for _, r in moh_prof.iterrows())
        parts.append(f'<path d="M{X(0):.1f},{R_B} L{pts} L{X(59):.1f},{R_B} Z" fill="url(#{gid})"/>')
        parts.append(f'<path d="M{pts}" fill="none" stroke="{AMBER}" stroke-width="2.2" stroke-linejoin="round"/>')
        r0 = float(moh_prof.loc[moh_prof["minute"] == 0, rng_col].iloc[0])
        r59 = float(moh_prof.loc[moh_prof["minute"] == 59, rng_col].iloc[0])
        parts.append(f'<circle cx="{X(0):.0f}" cy="{Yr(r0):.0f}" r="4" fill="{AMBER}"/>')
        parts.append(f'<circle cx="{X(59):.0f}" cy="{Yr(r59):.0f}" r="4" fill="{AMBER}"/>')
        f5r = moh_mid[scope]["first5_rng"]; l5r = moh_mid[scope]["last5_rng"]
        parts.append(f'<circle cx="{X(2):.0f}" cy="{Yr(f5r):.0f}" r="4" fill="#13161C" stroke="{AMBER}" stroke-width="1.5"/>')
        parts.append(f'<circle cx="{X(57):.0f}" cy="{Yr(l5r):.0f}" r="4" fill="#13161C" stroke="{AMBER}" stroke-width="1.5"/>')
        parts.append(f'<line x1="{X(2):.0f}" y1="{Yr(f5r)+6:.0f}" x2="{X(2):.0f}" y2="{R_B+4}" stroke="{AMBER}" stroke-width="1" stroke-dasharray="3 3" opacity=".65"/>')
        parts.append(f'<line x1="{X(57):.0f}" y1="{Yr(l5r)+6:.0f}" x2="{X(57):.0f}" y2="{R_B+4}" stroke="{AMBER}" stroke-width="1" stroke-dasharray="3 3" opacity=".65"/>')
        parts.append(txt(x0, 18, title, 11, INK, "start", "600"))
        parts.append(txt(x0, 33, sub, 10, MUTED, "start"))
        parts.append(txt(x0, 50, "POINTS PER MINUTE (average high-low)", 11, AMBER, "start", "600"))
        parts.append(txt(x0, 207, "Index 1-minute bars carry no volume (0 on every bar) - points only. See futures supplement.", 10, BLUE, "start", "600"))
        parts.append(txt(X(29.5), R_T + 13, "middle 15-44", 10, DIM, "middle", halo=True))
        for lab, key, yy, anch, xx in [("minute 0", "min0", 173, "start", x0 + 2), ("minute 59", "min59", 173, "end", x0 + PW - 2),
                                       ("first 5", "first5", 189, "start", x0 + 2), ("last 5", "last5", 189, "end", x0 + PW - 2)]:
            rv = moh_mid[scope][key + "_rng"]
            parts.append(f'<text x="{xx:.0f}" y="{yy}" font-size="11" text-anchor="{anch}">'
                         f'<tspan fill="{AMBER}" font-weight="600">{lab} - {rv:.1f} points</tspan></text>')
        for m in [0, 10, 20, 30, 40, 50, 59]:
            anch = "start" if m == 0 else ("end" if m == 59 else "middle")
            parts.append(txt(X(m), 305, m, 10, MUTED, anch))
        parts.append(txt(x0 + PW / 2, 323, "minute within the hour (IST, bucket aligned to 09:15) ->", 10, MUTED, "middle"))
    for yy, fn in [(343, "Shaded band = the bucket's middle (minutes 15-44) - open circles = first-5 / last-5 averages."),
                   (359, "Panel A includes the 09:15 open bucket and the 14:15 close bucket; Panel B (core) excludes both."),
                   (375, "Minute 0 of the 09:15 bucket is the 09:15 session-open minute - see boundary cases.")]:
        parts.append(txt(56, yy, fn, 10, MUTED, "start"))
    parts.append("</svg>")
    return "".join(parts)


def per_bucket_svg():
    Wd, Hd = 1180, 686
    XA, WA = 252, 536
    XB, WB = 936, 168
    GY0, GH, BH = 86, 61, 13
    parts = [svg_open(Wd, Hd, "First-5 and last-5 minutes versus mid-hour by IST bucket")]
    parts.append(txt(56, 18, "First 5 / last 5 minutes vs the bucket's middle, by IST bucket", 11, INK, "start", "600"))
    parts.append(txt(56, 33, f"Averaged over all bars on {N} IST days - 1.0x = that bucket's middle rate", 10, MUTED, "start"))
    series = [("First 5 points / middle", "first5_rng_x", AMBER), ("Last 5 points / middle", "last5_rng_x", RED)]
    lx = XA
    for lab, _k, col in series:
        parts.append(f'<rect x="{lx}" y="44" width="12" height="12" fill="{col}"/>')
        parts.append(txt(lx + 16, 54, lab, 10, INK, "start"))
        lx += 252
    parts.append(txt(XA, 74, "POINTS PER MINUTE vs THE BUCKET'S MIDDLE (x)", 11, AMBER, "start", "600"))
    parts.append(txt(XB, 74, "MIDDLE POINTS/MIN (own scale)", 11, GREEN, "start", "600"))
    y_bot = 106 + 5 * 86 + GH
    midmax = float(bucket_stats["mid_rng"].max()) * 1.15 or 30.0
    for gv in [0, 0.5, 1.0, 1.5]:
        x = XA + WA * gv / 1.6
        parts.append(f'<line x1="{x:.0f}" y1="102" x2="{x:.0f}" y2="{y_bot}" stroke="{GRID}"/>')
    for gv in [0, midmax * 0.5, midmax]:
        x = XB + WB * gv / midmax
        parts.append(f'<line x1="{x:.0f}" y1="102" x2="{x:.0f}" y2="{y_bot}" stroke="{GRID}"/>')
    x1 = XA + WA * 1.0 / 1.6
    parts.append(f'<line x1="{x1:.0f}" y1="102" x2="{x1:.0f}" y2="{y_bot}" stroke="{INK}" stroke-width="1.5" stroke-dasharray="6 4"/>')
    parts.append(txt(x1, 96, "1.0x = middle rate", 10, INK, "middle", halo=True))
    xmaxv = 1.6
    for i, b in enumerate(BUCKETS):
        r = brow(b)
        gy = 106 + i * 86
        parts.append(txt(56, gy + GH / 2 + 4, f"{BUCKET_LABEL[b]} IST", 11, INK, "start", "600"))
    # bars per bucket (two series)
        for j, (_lab, key, col) in enumerate(series):
            v = float(r[key])
            y = gy + j * (BH + 3) + 10
            w = WA * min(v, xmaxv) / xmaxv
            parts.append(f'<rect x="{XA}" y="{y}" width="{w:.0f}" height="{BH}" fill="{col}" opacity=".9"/>')
            _off = 14 if 0.90 <= v <= 1.10 else 6
            parts.append(txt(XA + w + _off, y + BH - 2, f"{v:.2f}x", 10, col, "start", "600", halo=True))
        mv = float(r["mid_rng"])
        mw = WB * mv / midmax
        my = gy + GH / 2 - 13
        parts.append(f'<rect x="{XB}" y="{my:.0f}" width="{mw:.0f}" height="26" fill="{GREEN}" opacity=".85"/>')
        parts.append(txt(XB + mw + 6, my + 17, f"{mv:.1f}", 10, GREEN, "start", "600", halo=True))
    for gv in [0, 0.5, 1.0, 1.5]:
        parts.append(txt(XA + WA * gv / 1.6, y_bot + 18, f"{gv:g}", 10, MUTED))
    parts.append(txt(XA + WA / 2, y_bot + 36, "Points rate per minute vs the bucket's middle (x)", 10, MUTED, "middle"))
    parts.append(txt(XB + WB / 2, y_bot + 36, "Middle level (points/min)", 10, MUTED, "middle"))
    parts.append(txt(56, y_bot + 56, "Averages over all 1-min bars (not medians of daily ratios). Middle = minutes 15-44 of the same bucket.", 10, MUTED, "start"))
    parts.append(txt(56, y_bot + 72, "09:15 bucket's first minutes are the session open; 14:15 bucket's last minutes run into the 15:30 close.", 10, MUTED, "start"))
    parts.append("</svg>")
    return "".join(parts)


# ---------------------------------------------------------------- html
CSS = """
:root{
  --bg:#000;--surface:#13161C;--alt:#1F242D;--border:#2C313B;
  --text:#E8E8E8;--muted:#9B9B9B;--dim:#AEB6C2;
  --primary:#FFB020;--info:#63B3FF;--green:#2FE08A;--red:#FF5C6C;--violet:#B79CFF;
  --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;
  --sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,Helvetica,Arial,sans-serif
}
*{box-sizing:border-box}
html{background:var(--bg);scroll-padding-top:70px}
body{margin:0;background:var(--bg);color:var(--text);font:13px/1.55 var(--sans);-webkit-font-smoothing:antialiased}
a{color:var(--info);text-decoration:none} a:hover{text-decoration:underline}
.top{position:sticky;top:0;z-index:70;background:#050608;border-bottom:1px solid var(--border)}
.top-in{max-width:1240px;margin:0 auto;padding:0 20px;height:46px;display:flex;align-items:center;gap:14px}
.brand{color:var(--text);font:600 11px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;white-space:nowrap}
.brand span{color:var(--primary);font-weight:500;letter-spacing:.04em}
.nav{display:flex;gap:1px;flex:1;overflow-x:auto;scrollbar-width:none}
.nav::-webkit-scrollbar{display:none}
.nav a{color:var(--muted);font-size:12px;line-height:1;padding:7px 9px;border-radius:4px;white-space:nowrap}
.nav a:hover{color:var(--text);background:var(--alt);text-decoration:none}
.page{max-width:1240px;margin:0 auto;padding:22px 20px 60px}
.kicker{font:600 10px/1 var(--mono);letter-spacing:.16em;text-transform:uppercase;color:var(--primary)}
h1{font-size:28px;line-height:1.18;letter-spacing:-.02em;margin:9px 0 8px;font-weight:650}
h2{font-size:20px;margin:26px 0 6px;font-weight:640}
h3{font-size:13px;margin:0 0 4px;font-weight:640}
.lede{color:var(--muted);font-size:13px;max-width:112ch;margin:0 0 14px}
.lede b{color:var(--text);font-weight:600}
.badges{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 16px}
.badge{font:600 9.5px/1 var(--mono);letter-spacing:.09em;text-transform:uppercase;color:#BDBDBD;border:1px solid var(--border);border-radius:4px;padding:5px 7px;background:var(--surface)}
.badge.hot{color:var(--primary);border-color:rgba(255,176,32,.45);background:rgba(255,176,32,.07)}
.panel{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:14px 16px 12px;margin:0 0 14px;min-width:0}
.panel p{color:var(--muted);margin:4px 0 10px;max-width:112ch}
.panel p b{color:var(--text)}
.sub{color:var(--muted);font-size:12px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(138px,1fr));gap:10px;margin:0 0 14px}
.kpi{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:11px 13px}
.kpi .k{font:600 9.5px/1 var(--mono);letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.kpi .v{font:650 24px/1.15 var(--sans);margin:6px 0 2px}
.kpi .d{color:var(--muted);font-size:11.5px}
.kpi.amber .v{color:var(--primary)} .kpi.green .v{color:var(--green)} .kpi.red .v{color:var(--red)} .kpi.blue .v{color:var(--info)}
table{border-collapse:collapse;width:100%;font-size:12.5px}
th{font:600 9.5px/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--muted);text-align:left;padding:7px 8px;border-bottom:1px solid var(--border)}
td{padding:7px 8px;border-bottom:1px solid #1B1F27;color:var(--dim)}
td.num,th.num{text-align:right;font-family:var(--mono)}
td b{color:var(--text)}
.callout{border:1px solid rgba(255,176,32,.45);background:rgba(255,176,32,.07);border-radius:10px;padding:12px 14px;margin:0 0 14px;color:var(--dim)}
.callout b{color:var(--text)}
.callout.red{border-color:rgba(255,92,108,.45);background:rgba(255,92,108,.07)}
code{font-family:var(--mono);font-size:.94em;color:#D5D5D5}
ul{color:var(--muted);margin:6px 0 10px;padding-left:18px}
li{margin:3px 0} li b{color:var(--text)}
.foot{color:var(--muted);font-size:11.5px;border-top:1px solid var(--border);padding-top:12px;margin-top:26px}
"""

def fx(v):
    return f"{v:.2f}x" if v is not None and np.isfinite(v) else "-"

def paired_table():
    rows = ""
    for scope in ["full", "core"]:
        for w in ["F1", "F3", "F5", "L5", "L3", "L1"]:
            s = paired_h[(scope, w)]
            rows += (f"<tr><td>{scope}</td><td><b>{WIN_PLAIN[w]}</b></td><td>points</td>"
                     f"<td class='num'>{s['n']}</td><td class='num'><b>{s['median']:.2f}x</b></td>"
                     f"<td class='num'>{s['lo']:.2f}-{s['hi']:.2f}</td><td class='num'>{s['pgt']:.1%}</td></tr>")
    return rows

def bucket_table():
    rows = ""
    for b in BUCKETS:
        r = brow(b)
        rows += (f"<tr><td><b>{BUCKET_LABEL[b]} IST</b></td>"
                 f"<td class='num'><b>{fx(float(r['first5_rng_x']))}</b></td>"
                 f"<td class='num'>{fx(float(r['last5_rng_x']))}</td>"
                 f"<td class='num'>{fx(float(r['min0_rng_x']))}</td>"
                 f"<td class='num'>{fx(float(r['min59_rng_x']))}</td>"
                 f"<td class='num'>{float(r['mid_rng']):.1f}</td>"
                 f"<td class='num'>{float(r['share_pts_total'])*100:.1f}%</td></tr>")
    return rows

def share_table():
    rows = ""
    for b in BUCKETS:
        r = brow(b)
        rows += (f"<tr><td><b>{BUCKET_LABEL[b]} IST</b></td>"
                 f"<td class='num'>{float(r['share_first5'])*100:.1f}%</td>"
                 f"<td class='num'>{float(r['share_mid'])*100:.1f}%</td>"
                 f"<td class='num'>{float(r['share_last5'])*100:.1f}%</td>"
                 f"<td class='num'>{float(r['share_other'])*100:.1f}%</td>"
                 f"<td class='num'><b>{float(r['share_pts_total'])*100:.1f}%</b></td></tr>")
    return rows

dropped_str = ", ".join(f"{d} ({c} bars)" for d, c in dropped.items()) or "none"
fut_info = manifest.get("futures_supplement") or {}
fut_n = fut_info.get("sessions", 0)
fut_sym = fut_info.get("trading_symbol", "live NIFTY FUT")

html = f"""<!doctype html>
<html lang="en"><head><meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>NIFTY hourly-candle minutes EDA - first/last minutes of every IST hour (Upstox index, {N} days)</title>
<style>{CSS}</style></head><body>
<header class="top"><div class="top-in">
<span class="brand">NIFTY <span>hourly-candle minutes</span> EDA</span>
<nav class="nav">
<a href="#highlights">Highlights</a><a href="#hours">H - Hours</a><a href="#verdict">Verdict</a><a href="#method">Method</a>
</nav><span class="badge">Upstox index - {N} days</span></div></header>
<main class="page">
<div class="kicker">NIFTY (Upstox index 1-minute) - exploratory data analysis - IST</div>
<h1>Do the first and last minutes of every hour move the most?</h1>
<p class="lede">Main question: inside <b>every 1-hour candle</b> of the NSE session - buckets aligned to the
09:15 open (09:15, 10:15, 11:15, 12:15, 13:15, 14:15 IST; the 15:15-15:30 partial is reported separately) -
do the <b>first minutes</b> and <b>last minutes</b> move more than the bucket's middle (minutes 15-44, called MID below)?
Short answer, averaged over all bars: minute 0 runs {moh_x('full','min0'):.2f}x / {moh_x('core','min0'):.2f}x the middle range
(full / core), and the first 5 minutes {moh_x('full','first5'):.2f}x / {moh_x('core','first5'):.2f}x. Endings: last 5 minutes
(core, each day against itself) {paired_h[('core','L5')]['median']:.2f}x and minute 59 (core) {paired_h[('core','L1')]['median']:.2f}x.
The 09:15 open (inside the first bucket) and the 15:30 close (inside the 14:15 bucket's last minutes) are
<b>boundary cases</b> of the same pattern - covered inside the hourly test. <b>Points only:</b> Upstox index
1-minute candles carry no volume (zero on every bar), so no volume ratio is shown for the index; a small
labelled futures-volume supplement ({fut_n} sessions, single live contract) is at the end. We also ask if edge
moves point the same way as the rest of the hour - shown as chances, not certainties - on <b>{N} complete trading days ({D0} to {D1})</b>.</p>
<div class="badges">
<span class="badge hot">instrument: NIFTY index (Upstox 1-min)</span><span class="badge">1-min bars, IST</span>
<span class="badge hot">ALL IST HOURLY BUCKETS 09:15-14:15</span><span class="badge">n={N} complete days</span><span class="badge">index volume = none (futures supplement only)</span>
</div>
<div class="callout"><b>How to read times:</b> everything is IST (<code>Asia/Kolkata</code>). Buckets align to the 09:15 session open, so bucket starts are 09:15, 10:15, 11:15, 12:15, 13:15, 14:15 IST and minute-of-hour is minutes since the bucket start. FULL = all six buckets; CORE = 10:15, 11:15, 12:15, 13:15 (excludes the 09:15 open bucket and the 14:15 close bucket). The 15:15-15:30 partial (15 minutes) is excluded from every headline, like MNQ hour 9.</div>

<section id="highlights">
<div class="kpis">
<div class="kpi amber"><div class="k">Minute-0 range</div><div class="v">{moh_x('full','min0'):.2f}x</div><div class="d">pooled over all bars vs middle - core {moh_x('core','min0'):.2f}x</div></div>
<div class="kpi amber"><div class="k">Hourly first-5 range</div><div class="v">{forest_h[('full','F5')]['median']:.2f}x</div><div class="d">per-day median vs middle - core {forest_h[('core','F5')]['median']:.2f}x</div></div>
<div class="kpi red"><div class="k">Hourly last-5 range</div><div class="v">{forest_h[('full','L5')]['median']:.2f}x</div><div class="d">per-day median vs middle - core {forest_h[('core','L5')]['median']:.2f}x</div></div>
<div class="kpi"><div class="k">Core minute-59 range</div><div class="v">{paired_h[('core','L1')]['median']:.2f}x</div><div class="d">per-day median: core buckets' last minute vs middle</div></div>
<div class="kpi blue"><div class="k">First 5 -&gt; rest</div><div class="v">{htf_full['first5_rest']['p']:.1%}</div><div class="d">rest of hour same way - core {htf_core['first5_rest']['p']:.1%}</div></div>
<div class="kpi blue"><div class="k">Hour -&gt; last 5 continues</div><div class="v">{htf_full['prior55_last5']['p']:.1%}</div><div class="d">core {htf_core['prior55_last5']['p']:.1%}</div></div>
<div class="kpi"><div class="k">Top-2 buckets share</div><div class="v">{top2_share*100:.1f}%</div><div class="d">of all points travelled (full buckets)</div></div>
<div class="kpi amber"><div class="k">Futures first-5 volume</div><div class="v">{fx(fut_paired.get('F5'))}</div><div class="d">pooled vs middle - {fut_n}-session supplement only</div></div>
</div>
<div class="callout"><b>Verdict in one line:</b> the all-bucket hot start is mostly the 09:15 OPEN bucket; ordinary buckets start only slightly hot and end quiet. Minute 0 runs {moh_x('full','min0'):.2f}x full / {moh_x('core','min0'):.2f}x core the middle range; the first 5 minutes run {moh_x('full','first5'):.2f}x / {moh_x('core','first5'):.2f}x pooled over bars (points; index volume does not exist) - per day against itself the core first-5 median is only {paired_h[('core','F5')]['median']:.2f}x, because the 09:15 bucket (first 5 at {open_bucket_f5:.2f}x its own middle) is excluded from core. The last 5 minutes run {forest_h[('full','L5')]['median']:.2f}x full / {forest_h[('core','L5')]['median']:.2f}x core (each day against itself; core minute 59: {paired_h[('core','L1')]['median']:.2f}x). Inside the hour, first 5 minutes -&gt; rest is a coin flip ({htf_full['first5_rest']['p']:.1%}), and hour-so-far -&gt; last 5 slightly <i>continues</i> ({htf_full['prior55_last5']['p']:.1%} full / {htf_core['prior55_last5']['p']:.1%} core) - unlike MNQ, where endings fade. Boundaries: the 09:15 open first 5 run {open_bucket_f5:.2f}x its own bucket's middle ({open_vs_daymid_s['median']:.2f}x the day's core middle per day); excluding the 09:15 bucket moves the pooled first-5 ratio by {abs(open_bias_pct):.1f}%; the 14:15 bucket's last 5 run {close_bucket_l5:.2f}x - see boundary cases.</div>
</section>

<h2 id="hours">H - All hourly buckets - first/last minutes of every hour</h2>
<div class="panel"><h3>Minute-of-hour profile: hot starts, quiet ends</h3>
<p>Each bar is compared with the middle of its own bucket (minutes 15-44, called MID). Averaged over all bars:
minute 0 runs <b>{moh_x('full','min0'):.2f}x</b> (full buckets) / <b>{moh_x('core','min0'):.2f}x</b> (core) the middle range.
The first 5 minutes run {moh_x('full','first5'):.2f}x / {moh_x('core','first5'):.2f}x in points.
The ends are the opposite: last 5 minutes sit at <b>{moh_x('full','last5'):.2f}x</b> full / <b>{moh_x('core','last5'):.2f}x</b> core, and core minute 59 is {moh_x('core','min59'):.2f}x.
There are also little bumps on other 5-minute marks (other 5-minute marks run {saw_mult5:.2f}x the minutes between them) - the :30 bump is one of those, not a second hourly effect.
The 15:15 partial bucket is excluded from this headline (only 15 minutes; see boundary cases).</p>
{minute_of_hour_svg()}
<p class="sub">Averages over all bars (not medians of daily ratios). Panel A includes the 09:15 open bucket and the 14:15 close bucket. Panel B (core) is the cleanest read. Index bars have no volume - points only.</p></div>

<div class="panel"><h3>Each bucket against itself - per-day paired ratios</h3>
<p>Chart: each day compared with itself. For every day we take its hourly buckets (&gt;=58 bars; {N} days; full = six buckets, core = four), average their rates equally, and divide by the same day's middle rate. Whiskers are 95% CIs.
Table: pool all bars within each day first (full needs all six buckets &gt;=58 bars). Both ways agree closely, so hot starts / quiet ends are not an artefact of either.</p>
{forest_svg(forest_rows, xmax=2.4)}
<table><tr><th>buckets</th><th>minutes</th><th>measure</th><th class="num">days</th><th class="num">median xmiddle</th><th class="num">95% CI</th><th class="num">days above middle</th></tr>
{paired_table()}</table>
<p class="sub">Typical-bucket read (one value per hourly candle, CIs clustered by day in <code>data/per_candle_cluster_stats.csv</code>): first-5 points median {pc_full['F5']['median']:.2f}x full / {pc_core['F5']['median']:.2f}x core; last-5 points median {pc_full['L5']['median']:.2f}x / {pc_core['L5']['median']:.2f}x - the same pattern bucket by bucket, not just day by day.</p></div>

<div class="panel"><h3>By IST bucket: where movement concentrates</h3>
<p>First 5 minutes beat the middle in the buckets shown below (pooled over all bars). Last 5 minutes and the middle level vary by bucket - compare ratios within a bucket and levels (right panel) across buckets. Concentration: the two busiest buckets carry <b>{top2_share*100:.1f}%</b> of all points travelled across the full buckets; the single busiest is the <b>{top_bucket['label']} IST</b> bucket at {float(top_bucket['share_pts_total'])*100:.1f}%.
Segment shares inside each bucket (first-5 / MID / last-5 / other minutes, of that bucket's total points travelled) are in the second table.</p>
{per_bucket_svg()}
<table><tr><th>IST bucket</th><th class="num">first-5 points xmiddle</th><th class="num">last-5 points xmiddle</th><th class="num">minute-0 xmiddle</th><th class="num">minute-59 xmiddle</th><th class="num">middle (points/min)</th><th class="num">share of points travelled</th></tr>
{bucket_table()}</table>
<h3>Where the points travelled sit inside each bucket</h3>
<table><tr><th>IST bucket</th><th class="num">first 5 min</th><th class="num">middle 15-44</th><th class="num">last 5 min</th><th class="num">other minutes</th><th class="num">bucket total</th></tr>
{share_table()}</table>
<p class="sub">Shares are of <b>points travelled</b> (sum of 1-minute high-low), not volume - the index has no volume. Futures volume shares for the {fut_n}-session supplement are in its panel below. Uniform-time benchmarks: first/last 5 minutes would carry 8.3% each and the 30-minute middle 50.0% if movement were uniform.</p></div>

<div class="panel"><h3>Within-hour direction: first 5 is a coin flip; endings slightly continue</h3>
<p>Does the start predict the rest of the same hour? First 1 minute -&gt; rest of the hour goes the same way {htf_full['first1_rest']['p']:.1%} (full) / {htf_core['first1_rest']['p']:.1%} (core) - slightly above a coin flip; first 5 minutes -&gt; rest: {htf_full['first5_rest']['p']:.1%} / {htf_core['first5_rest']['p']:.1%} - a coin flip (50%).
Do the last minutes continue the hour, or fade it? Here they slightly <i>continue</i>: hour so far -&gt; last 5 minutes agrees {htf_full['prior55_last5']['p']:.1%} / {htf_core['prior55_last5']['p']:.1%}, and hour so far -&gt; last 1 minute {htf_full['prior59_last1']['p']:.1%} / {htf_core['prior59_last1']['p']:.1%} - modest continuation, not the fading endings seen in MNQ.
Bigger first/last moves do not change this materially: by move-size thirds, first-5 continuation is {tert_first5[0]['p']:.1%} / {tert_first5[1]['p']:.1%} / {tert_first5[2]['p']:.1%} (small/mid/large); last-5 thirds: {tert_last5[0]['p']:.1%} / {tert_last5[1]['p']:.1%} / {tert_last5[2]['p']:.1%}.
One trap to ignore: first 5 minutes vs the full hour agrees {htf_full['first5_full_overlap']['p']:.1%} (full) / {htf_core['first5_full_overlap']['p']:.1%} (core) - but the full hour <i>contains</i> those 5 minutes, so that is arithmetic, not prediction.</p>
{prob_svg(htf_chart_rows)}
<p class="sub"><b>Range travelled is not net travel:</b> the first 5 minutes' net move (points, sign ignored) beats the average middle 5-minute block in only {abs_full['p_first_gt']:.1%} of full hourly candles ({abs_core['p_first_gt']:.1%} core; average {abs_full['first5_mean']:.1f} points vs {abs_full['midavg_mean']:.1f} for a middle block; typical difference {abs_full['first5_diff_median']:+.1f} points). The hot start is mostly <i>back-and-forth range</i>, not travel in one direction. Last 5 minutes beat their middle block in only {abs_full['p_last_gt']:.1%} / {abs_core['p_last_gt']:.1%} of candles.</p></div>

<div class="panel"><h3>Boundary cases: 09:15 open, 15:30 close, 15:15 partial</h3>
<p><b>09:15 session open (inside the first bucket).</b> The 09:15 bucket's first 5 minutes (09:15-09:19) are the open itself: they run {open_bucket_f5:.2f}x that bucket's own middle (pooled), and {open_vs_daymid_s['median']:.2f}x the day's core middle per day (median, 95% CI {open_vs_daymid_s['lo']:.2f}-{open_vs_daymid_s['hi']:.2f}, n={open_vs_daymid_s['n']} days). Sensitivity: pooling the first-5/MID ratio over all six buckets gives {f5_full_all:.3f}x; excluding the 09:15 bucket gives {f5_full_noopen:.3f}x - including the open bucket inflates the pooled first-5 ratio by {abs(open_bias_pct):.1f}%. FULL therefore mixes one open bucket with five ordinary buckets; CORE (which excludes it) is the clean read, exactly like MNQ hour 9.</p>
<p><b>15:30 close (inside the 14:15 bucket's last minutes).</b> The 14:15 bucket's last 5 minutes (15:25-15:29) run {close_bucket_l5:.2f}x its middle (pooled; minute 59: {close_bucket_min59:.2f}x), against last-5 ratios of {min(other_l5):.2f}x-{max(other_l5):.2f}x in the other five buckets. That is knock-on from the close, not a normal hour-end effect - CORE excludes this bucket.</p>
<p><b>15:15 partial (15:15-15:30, excluded from every headline).</b> It has no full middle to compare with. Its level is {partial_rng_per_min:.1f} points/min, which is {partial_vs_close_mid:.2f}x the 14:15 bucket's middle level. Reported separately; including it anywhere would mix a 15-minute tail into 60-minute comparisons.</p>
<table><tr><th>boundary case</th><th class="num">value</th><th class="num">n</th></tr>
<tr><td>09:15 open first 5 vs own-bucket MID (pooled)</td><td class="num"><b>{open_bucket_f5:.2f}x</b></td><td class="num">{N}</td></tr>
<tr><td>09:15 open first 5 vs day core MID (per-day median)</td><td class="num"><b>{open_vs_daymid_s['median']:.2f}x</b></td><td class="num">{open_vs_daymid_s['n']}</td></tr>
<tr><td>Pooled first-5/MID points ratio, all six buckets</td><td class="num">{f5_full_all:.3f}x</td><td class="num">{N}</td></tr>
<tr><td>Same, excluding the 09:15 bucket</td><td class="num">{f5_full_noopen:.3f}x</td><td class="num">{N}</td></tr>
<tr><td>14:15 bucket last 5 vs its MID (pooled)</td><td class="num"><b>{close_bucket_l5:.2f}x</b></td><td class="num">{N}</td></tr>
<tr><td>15:15 partial level vs 14:15 MID level</td><td class="num">{partial_vs_close_mid:.2f}x ({partial_rng_per_min:.1f} pts/min)</td><td class="num">{len(partial1515)}</td></tr>
</table></div>

<div class="panel"><h3>Futures volume supplement - small, labelled, single contract</h3>
<p>The index has no volume, so the only volume numbers in this report come from the live futures contract <b>{esc(fut_sym)}</b> (expiry {esc(fut_info.get('expiry',''))}), fetched over its listed life: <b>{fut_n} sessions</b>. No stitching, no roll - one contract. Pooled per-minute volume vs its own middle: first 1 minute {fx(fut_paired.get('F1'))}, first 5 {fx(fut_paired.get('F5'))}, last 5 {fx(fut_paired.get('L5'))}, minute 59 {fx(fut_paired.get('L1'))}.
Bucket shares of futures volume (full buckets): {esc(', '.join(f'{lab} {s*100:.1f}%' for lab, s in fut_bucket_share))} - the pooled first-5 volume ratio is dominated by the 09:15 open bucket, exactly as in points.
Treat this as a directional cross-check on {fut_n} sessions, not a headline: it cannot support the {N}-day concentration claims above, and past-expiry futures history is not obtainable from Upstox (see Method).</p></div>

<h2 id="verdict">Verdict - how to use these probabilities</h2>
<div class="panel"><ul>
<li><b>Every hourly bucket (H): open-bucket hot start, quiet endings.</b> First minutes run hot mainly in the 09:15 bucket - first 5 minutes {forest_h[('full','F5')]['median']:.2f}x the middle (per-day median, full buckets; core {forest_h[('core','F5')]['median']:.2f}x per-day median; minute 0 pooled over all bars: {moh_x('full','min0'):.2f}x / {moh_x('core','min0'):.2f}x), in points. Last 5 minutes run {forest_h[('full','L5')]['median']:.2f}x full / {forest_h[('core','L5')]['median']:.2f}x core (per-day medians; core minute 59: {paired_h[('core','L1')]['median']:.2f}x per-day median) - except at boundaries (14:15 bucket last 5: {close_bucket_l5:.2f}x). Inside the hour, first 5 -&gt; rest is a coin flip ({htf_full['first5_rest']['p']:.1%} full), first 1 minute -&gt; rest is slightly above coin flip ({htf_full['first1_rest']['p']:.1%} full / {htf_core['first1_rest']['p']:.1%} core), and hour-so-far -&gt; last 5 slightly continues ({htf_full['prior55_last5']['p']:.1%} full / {htf_core['prior55_last5']['p']:.1%} core) - the opposite sign from MNQ's fading endings. It is mostly range travelled, not net travel: first-5 net move beats a middle block in only {abs_full['p_first_gt']:.1%} of hours.</li>
<li><b>Where movement concentrates:</b> the top-2 buckets carry {top2_share*100:.1f}% of points travelled; busiest is {top_bucket['label']} IST ({float(top_bucket['share_pts_total'])*100:.1f}%). Inside buckets, first/last-5 shares vs the uniform 8.3% benchmark are in the concentration table.</li>
<li><b>Boundary cases only (session open/close):</b> the 09:15 open is the extreme version of the hot-start pattern - first 5 min {open_vs_daymid_s['median']:.2f}x the day's core middle per day. The close lifts only the 14:15 bucket's last minutes ({close_bucket_l5:.2f}x). The 15:15 partial is excluded from headlines ({partial_vs_close_mid:.2f}x the 14:15 middle level). Treat all three as boundaries of the hourly pattern, not separate effects.</li>
<li><b>Volume:</b> the {N}-day headline is points-only because index candles have no volume. The {fut_n}-session live-contract supplement (pooled first-5 volume {fx(fut_paired.get('F5'))} its middle) is a small-sample cross-check only.</li>
</ul></div>

<h2 id="method">Method &amp; data sources</h2>
<div class="panel"><ul>
<li><b>Source (headline):</b> Upstox V3 historical-candle API, <code>minutes/1</code>, NIFTY <b>index</b> instrument, fetched in 30-day chunks, {manifest['window_requested'][0]} to {manifest['window_requested'][1]} requested; actual span {D0} to {D1} after session pinning. <b>{N} complete days</b> (days with &lt;360 in-session bars dropped: {esc(dropped_str)}).</li>
<li><b>Why index, not futures (evidence):</b> Upstox futures 1-minute history for past expiries is not obtainable through the sanctioned routes - the public instruments master and <code>/v2/instruments/search</code> expose only live expiries (DEC 26 / JAN 27 / FEB 27 at fetch time), past contract keys are not discoverable anywhere in the repo, and the local instruments table holds no NSE_FO NIFTY rows. yfinance <code>NIFTY=F</code> returns no data in this environment (delisted symbol). Index candles carry <b>zero volume on every bar</b> (verified), so the headline is points-only and no volume ratio is fabricated. If a past-expiry key source appears, the futures supplement can be extended to a stitched series (roll on expiry, raw/unadjusted) and re-run.</li>
<li><b>Futures supplement:</b> nearest live NIFTY FUT contract from the public instruments master ({esc(fut_sym)}, expiry {esc(fut_info.get('expiry',''))}), {fut_n} sessions over its listed life. Single contract, no roll, no stitching. Small sample - labelled as such everywhere it appears.</li>
<li><b>Session pinning:</b> bars are converted to IST (<code>Asia/Kolkata</code>), grouped by IST session date, and restricted to 09:15 &lt;= t &lt; 15:30 IST before any bucketing (the session-pinning fix from <code>scripts/market/session_shape.py</code> - never filter by clock time alone). {N} of {N + len(dropped)} fetched sessions have the full 375 in-session bars; {len(dropped)} partial session(s) ({esc(dropped_str)}) dropped by the &gt;=360 rule.</li>
<li><b>Buckets:</b> hourly buckets align to 09:15 (09:15, 10:15, 11:15, 12:15, 13:15, 14:15 full 60-minute buckets; 15:15 partial 15-minute bucket excluded from headlines). FULL = all six; CORE = 10:15-13:15 buckets. A bucket-day is kept as an hourly candle only with &gt;=58 bars.</li>
<li><b>Measures:</b> points per minute = average 1-minute (high-low); signed move = close minus open over the window. Ratios pair each day/bucket with itself (paired), summarised by the median with 95% CIs from resampling days (2,000 resamples; seed 42). Chances use Wilson 95% CIs against 50%. Per-candle CIs are day-clustered (seed 7, 1,000 resamples).</li>
<li><b>Boundary sensitivity (quantified):</b> including the 09:15 open bucket in the pooled first-5/MID ratio inflates it from {f5_full_noopen:.3f}x to {f5_full_all:.3f}x ({abs(open_bias_pct):.1f}%). CORE excludes both boundary buckets. The 14:15 bucket's last-5 ratio ({close_bucket_l5:.2f}x) is close knock-on, labelled wherever it appears.</li>
<li><b>Feed gaps / partials:</b> completeness is near-perfect in-session (see above); bars outside 09:15-15:30 IST (including index prints after the close seen in raw fetches) are excluded by pinning, not edited. Holidays simply do not appear as sessions.</li>
<li><b>Not a trading test:</b> no costs, slippage, or out-of-sample validation. Descriptive statistics only.</li>
<li><b>Reproduce:</b> <code>.venv/bin/python scripts/market/prepare_nifty_bar_data.py</code> (fetch + cache; token read in-process from the analytics-token file, never written out) then <code>.venv/bin/python scripts/market/build_nifty_open_close_eda.py</code>. Tables are in <code>data/</code>: <code>minute_of_hour_profile.csv</code>, <code>hourly_candle_stats.csv</code>, <code>within_hour_per_day_paired.csv</code>, <code>within_hour_forest.csv</code>, <code>per_candle_cluster_stats.csv</code>, <code>htf_within_probabilities.csv</code>, <code>within_hour_tertiles.csv</code>, <code>abs_block_moves.csv</code>, <code>boundary_cases.csv</code>, <code>concentration_shares.csv</code>, <code>futures_volume_supplement.csv</code>, plus <code>manifest.json</code> and the cached minute bars.</li>
<li><b>Look:</b> visual system and SVG chart forms adapted from <code>reports/MNQ_OPEN_CLOSE_EDA/</code> (inline SVG, no JS, no external assets) - self-contained and offline.</li>
</ul></div>

<p class="foot">NIFTY hourly-candle minutes EDA - Upstox NIFTY index 1-min (points) + live-contract futures volume supplement ({fut_n} sessions) - {N} complete days {D0} to {D1} - Descriptive statistics only - not investment advice. Generated by build_nifty_open_close_eda.py.</p>
</main></body></html>
"""

(OUT / "NIFTY_open_close_EDA.html").write_text(html, encoding="utf-8")
moh_prof.to_csv(DATA / "minute_of_hour_profile.csv", index=False)
bucket_stats.to_csv(DATA / "hourly_candle_stats.csv", index=False)
bucket_stats.to_csv(DATA / "concentration_shares.csv", index=False)
pd.DataFrame(paired_rows).to_csv(DATA / "within_hour_per_day_paired.csv", index=False)
pd.DataFrame(forest_data).to_csv(DATA / "within_hour_forest.csv", index=False)
pd.DataFrame(pc_full_rows + pc_core_rows).to_csv(DATA / "per_candle_cluster_stats.csv", index=False)
pd.DataFrame(htf_data).to_csv(DATA / "htf_within_probabilities.csv", index=False)
pd.DataFrame(tert_rows).to_csv(DATA / "within_hour_tertiles.csv", index=False)
pd.DataFrame([dict(scope="full", **abs_full), dict(scope="core", **abs_core)]).to_csv(DATA / "abs_block_moves.csv", index=False)
pd.DataFrame(boundary_rows).to_csv(DATA / "boundary_cases.csv", index=False)
pd.DataFrame(fut_summary).to_csv(DATA / "futures_volume_supplement.csv", index=False)
print(f"Wrote {OUT/'NIFTY_open_close_EDA.html'} ({len(html)/1024:.0f} KB), days={N}, "
      f"F5full_med={forest_h[('full','F5')]['median']:.2f}x L5core_med={forest_h[('core','L5')]['median']:.2f}x "
      f"top2share={top2_share:.3f} futF5vol={fut_paired.get('F5')}")
