#!/usr/bin/env python3
"""Build the MNQ open/close-minutes EDA report (static HTML, inline SVG).

Visual system adapted from reports/sensex_2026-12-09/recorder-replay.html
(palette, panels, mono kickers, sticky nav); charts rendered as inline SVG
instead of canvas so the file is a self-contained docs-only artifact.
Chart forms follow the D3 gallery references: area+line profile,
horizontal dot-with-whisker (CI) plots, and grouped bars with error whiskers.

Inputs (from the Dukascopy analysis):
  /tmp/opencode/mnq_test/download/usatechidxusd-m1-bid-2025-12-14-2026-12-14.csv
  /tmp/opencode/mnq_test/daily_with_moves.csv
  /tmp/opencode/mnq_test/bucket_profile_5m.csv
Outputs (this folder): MNQ_open_close_EDA.html, data/*.csv
"""
import shutil
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent
RAW = Path("/tmp/opencode/mnq_test/download/usatechidxusd-m1-bid-2025-12-14-2026-12-14.csv")
DAILY_SRC = (ROOT / "data/daily_with_moves.csv") if (ROOT / "data/daily_with_moves.csv").exists() \
    else Path("/tmp/opencode/mnq_test/daily_with_moves.csv")
BUCKET_SRC = (ROOT / "data/bucket_profile_5m.csv") if (ROOT / "data/bucket_profile_5m.csv").exists() \
    else Path("/tmp/opencode/mnq_test/bucket_profile_5m.csv")
rng = np.random.default_rng(42)

AMBER, BLUE, GREEN, RED, VIOLET = "#FFB020", "#63B3FF", "#2FE08A", "#FF5C6C", "#B79CFF"
INK, MUTED, DIM, GRID = "#E8E8E8", "#9B9B9B", "#AEB6C2", "#2C313B"


def wilson(k, n, z=1.96):
    if n == 0:
        return (np.nan, np.nan)
    p = k / n
    den = 1 + z * z / n
    c = (p + z * z / (2 * n)) / den
    h = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / den
    return (max(0.0, c - h), min(1.0, c + h))


def med_ci(x, B=2000):
    x = np.asarray(pd.Series(x).dropna(), float)
    if len(x) < 5:
        return (np.nan, np.nan)
    idx = rng.integers(0, len(x), (B, len(x)))
    return tuple(np.percentile(np.median(x[idx], axis=1), [2.5, 97.5]))


def med_ci_rng(x, local_rng, B=2000):
    # Same bootstrap as med_ci but on a caller-seeded local RNG, so the
    # all-hours block never shifts the global rng sequence behind sections A-G.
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


def clock(m_from_930):
    t = 570 + int(m_from_930)
    return f"{t // 60:02d}:{t % 60:02d}"


def esc(s):
    return str(s).replace("&", "&amp;").replace("<", "&lt;")


# ---------------------------------------------------------------- data
df = pd.read_csv(RAW)
df["et"] = pd.to_datetime(df["timestamp"], unit="ms", utc=True).dt.tz_convert("America/New_York")
df["date"] = df["et"].dt.date
df["mins"] = df["et"].dt.hour * 60 + df["et"].dt.minute
df["range1"] = df["high"] - df["low"]
rth = df[(df.mins >= 570) & (df.mins < 960) & (df.et.dt.weekday < 5)].copy()
rth["m"] = rth.mins - 570
cnt = rth.groupby("date").size()
keep = cnt[cnt >= 380].index
rth = rth[rth.date.isin(keep)]
daily = pd.read_csv(DAILY_SRC)
bucket = pd.read_csv(BUCKET_SRC)
N = len(daily)
D0, D1 = str(daily["date"].min()), str(daily["date"].max())

minute_prof = rth.groupby("m").agg(vol=("volume", "mean"), rng=("range1", "mean")).reset_index()
lunch = minute_prof[(minute_prof.m >= 150) & (minute_prof.m < 270)]
LUNCH_RNG, LUNCH_VOL = lunch.rng.mean(), lunch.vol.mean()

W = {"F5": (0, 5), "F15": (0, 15), "F30": (0, 30), "MID": (60, 330),
     "LUNCH": (150, 270), "LULL": (330, 370), "L15": (375, 390), "L10": (380, 390), "L5": (385, 390)}
win_rows = []
per_day = {}
for d, g in rth.groupby("date"):
    per_day[d] = {}
    for wn, (lo, hi) in W.items():
        gw = g[(g.m >= lo) & (g.m < hi)]
        per_day[d][wn] = (gw.volume.mean(), gw.range1.mean(), len(gw))
for d in sorted(per_day):
    pass


def paired(win, base):
    """median ratio, CI, P(rate_win > rate_base) for vol and range."""
    out = {}
    for i, metric in [(0, "vol"), (1, "rng")]:
        a = np.array([per_day[d][win][i] for d in sorted(per_day)])
        b = np.array([per_day[d][base][i] for d in sorted(per_day)])
        r = a / b
        lo, hi = med_ci(r)
        out[metric] = dict(median=float(np.nanmedian(r)), lo=float(lo), hi=float(hi),
                           mean=float(np.mean(r)), pgt=float(np.mean(a > b)))
    return out


comparisons = [
    ("First 5 min vs middle (10:30–15:00)", "F5", "MID"),
    ("First 15 min vs middle", "F15", "MID"),
    ("First 30 min vs middle", "F30", "MID"),
    ("First 5 min vs lunch (12:00–14:00)", "F5", "LUNCH"),
    ("Last 10 min vs pre-close lull (15:00–15:40)", "L10", "LULL"),
    ("Last 15 min vs pre-close lull", "L15", "LULL"),
    ("Last 10 min vs lunch", "L10", "LUNCH"),
    ("Last 15 min vs middle", "L15", "MID"),
]
stats = {}
for label, w, b in comparisons:
    stats[label] = paired(w, b)

# shares vs uniform
share_rows = []
for wn, mins in [("F5", 5), ("F15", 15), ("L15", 15), ("L10", 10)]:
    uni = mins / 390
    for lab, col in [("volume", f"vol_{wn}"), ("pts travelled", f"rng_{wn}")]:
        tot = "vol_total" if lab == "volume" else "range_total"
        s = daily[col] / daily[tot]
        lo, hi = med_ci(s)
        share_rows.append(dict(window=wn, metric=lab, mean=float(s.mean()), median=float(s.median()),
                               lo=float(lo), hi=float(hi), uniform=uni, mult=float(s.mean() / uni)))

# HTF alignment
def sgn(x):
    return np.sign(pd.Series(x, dtype=float))


def align_prob(a, b):
    a, b = pd.Series(a, dtype=float), pd.Series(b, dtype=float)
    m = a.notna() & b.notna() & (a != 0) & (b != 0)
    k = int((sgn(a[m]) == sgn(b[m])).sum())
    n = int(m.sum())
    lo, hi = wilson(k, n)
    return dict(n=n, k=k, p=k / n if n else np.nan, lo=lo, hi=hi)


OF5 = daily.p935 - daily.open930
OF15 = daily.p945 - daily.open930
OF30 = daily.p1000 - daily.open930
FH1H = daily.p1030 - daily.open930
DAY = daily.close1600 - daily.open930
REM5, REM15, REM30 = DAY - OF5, DAY - OF15, DAY - OF30
POST1H = DAY - FH1H
L15M = daily.close1600 - daily.p1545
PRIORL15 = daily.p1545 - daily.open930
L1HM = daily.close1600 - daily.p1500
PRIORL1H = daily.p1500 - daily.open930
htf_rows = [
    ("First 5 min → rest of day same sign", align_prob(OF5, REM5)),
    ("First 15 min → rest of day same sign", align_prob(OF15, REM15)),
    ("First 30 min → rest of day same sign", align_prob(OF30, REM30)),
    ("First 1H (9:30–10:30) → after 10:30", align_prob(FH1H, POST1H)),
    ("First 15 min vs full-day sign (overlaps — arithmetic)", align_prob(OF15, DAY)),
    ("Day-to-15:45 sign → last 15 min continues", align_prob(PRIORL15, L15M)),
    ("Day-to-15:00 sign → last 1H continues", align_prob(PRIORL1H, L1HM)),
    ("Premarket 8:30–9:30 sign → first 15 min", align_prob(daily.premove, OF15)),
    ("Previous day sign → first 15 min", align_prob(daily.prev_day_move, OF15)),
]

# tertiles
def tertiles(move, base_move, label):
    pct = (move / daily.open930 * 100).abs()
    qs = np.nanquantile(pct, [0, 1 / 3, 2 / 3, 1])
    out = []
    for i in range(3):
        m = (pct >= qs[i]) & ((pct <= qs[i + 1]) if i == 2 else (pct < qs[i + 1]))
        sub_a, sub_b = move[m], base_move[m]
        k = int((sgn(sub_a) == sgn(sub_b)).sum())
        n = int(m.sum())
        lo, hi = wilson(k, n)
        out.append(dict(label=label, tertile=i + 1, n=n, mean_abs_pts=float(np.abs(sub_a).mean()),
                        p=k / n, lo=lo, hi=hi, edge_lo=float(qs[i]), edge_hi=float(qs[i + 1])))
    return out


tert_open = tertiles(OF15, REM15, "open")
tert_close = tertiles(L15M, PRIORL15, "close")

argmax_vol_counts = daily["argmax_vol_bucket"].value_counts().reindex(range(78), fill_value=0)


# ---------------------------------------------------------------- all-hours block
# All computations below read only RAW (via df) and the 247 daily dates, use
# America/New_York ET bucketing, and use local RNGs seeded 42/7 so sections
# A-G above stay regression-identical. MID for within-hour tests is always
# minute-of-hour 15-44 of the same ET clock hour (not the session MID).
NY_TZ = ZoneInfo("America/New_York")
KOL_TZ = ZoneInfo("Asia/Kolkata")
keep_dates_list = sorted(pd.to_datetime(daily["date"]).dt.date.tolist())
keep_dates_str = [d.isoformat() for d in keep_dates_list]
keep_dates_set = set(keep_dates_list)
ah = df[df["date"].isin(keep_dates_set)].copy()
ah["et_hour"] = ah["et"].dt.hour
ah["et_min"] = ah["et"].dt.minute
ah["date_str"] = ah["date"].astype(str)
ah_rth = ah[(ah["mins"] >= 570) & (ah["mins"] < 960)].copy()
WIN_PLAIN = {"F1": "first 1 min", "F3": "first 3 min", "F5": "first 5 min", "L1": "last 1 min", "L3": "last 3 min", "L5": "last 5 min"}
WIN_RANGES = {"F1": (0, 0), "F3": (0, 2), "F5": (0, 4), "MID": (15, 44),
              "L1": (59, 59), "L3": (57, 59), "L5": (55, 59)}


def _win_mask(frame, w):
    lo, hi = WIN_RANGES[w]
    return (frame["et_min"] >= lo) & (frame["et_min"] <= hi)


def _seg_move(g, lo, hi):
    s = g[(g["et_min"] >= lo) & (g["et_min"] <= hi)]
    if len(s) == 0:
        return np.nan
    return float(s["close"].iloc[-1] - s["open"].iloc[0])


# minute-of-hour pooled profiles (full 10-15, core 11-14)
_moh_rows = []
for _m in range(60):
    _f = ah_rth[(ah_rth["et_hour"] >= 10) & (ah_rth["et_hour"] <= 15) & (ah_rth["et_min"] == _m)]
    _c = ah_rth[(ah_rth["et_hour"] >= 11) & (ah_rth["et_hour"] <= 14) & (ah_rth["et_min"] == _m)]
    _moh_rows.append(dict(minute=_m, rng_full=float(_f["range1"].mean()), vol_full=float(_f["volume"].mean()),
                          rng_core=float(_c["range1"].mean()), vol_core=float(_c["volume"].mean()),
                          n_full=int(len(_f)), n_core=int(len(_c))))
moh_prof = pd.DataFrame(_moh_rows)
moh_mid = {}
for _scope, _rc, _vc in [("full", "rng_full", "vol_full"), ("core", "rng_core", "vol_core")]:
    _mid = moh_prof[(moh_prof["minute"] >= 15) & (moh_prof["minute"] <= 44)]
    moh_mid[_scope] = dict(rng=float(_mid[_rc].mean()), vol=float(_mid[_vc].mean()))
    for _lab, _sel in [("min0", moh_prof["minute"] == 0), ("first5", moh_prof["minute"] <= 4),
                       ("last5", moh_prof["minute"] >= 55), ("min59", moh_prof["minute"] == 59)]:
        moh_mid[_scope][_lab + "_rng"] = float(moh_prof.loc[_sel, _rc].mean())
        moh_mid[_scope][_lab + "_vol"] = float(moh_prof.loc[_sel, _vc].mean())


def _moh_x(scope, lab, metric):
    return moh_mid[scope][lab + "_" + metric] / moh_mid[scope][metric]


# hourly candles, hours 10-15, >=58 bars (full); core = 11-14 subset
_groups_10_15 = {}
_candle_rows = []
for (_dstr, _h), _g in ah_rth[ah_rth["et_hour"].between(10, 15)].groupby(["date_str", "et_hour"], sort=True):
    _groups_10_15[(_dstr, int(_h))] = _g
    if len(_g) < 58:
        continue
    _row = dict(date_str=_dstr, hour=int(_h), n_bars=int(len(_g)))
    for _w, (_lo, _hi) in WIN_RANGES.items():
        _s = _g[(_g["et_min"] >= _lo) & (_g["et_min"] <= _hi)]
        _row[_w + "_vol"] = float(_s["volume"].mean()) if len(_s) else np.nan
        _row[_w + "_rng"] = float(_s["range1"].mean()) if len(_s) else np.nan
    _row["mv_first1"] = _seg_move(_g, 0, 0)
    _row["mv_rest_after1"] = _seg_move(_g, 1, 59)
    _row["mv_first5"] = _seg_move(_g, 0, 4)
    _row["mv_rest_after5"] = _seg_move(_g, 5, 59)
    _row["mv_full"] = _seg_move(_g, 0, 59)
    _row["mv_prior55"] = _seg_move(_g, 0, 54)
    _row["mv_last5"] = _seg_move(_g, 55, 59)
    _row["mv_prior59"] = _seg_move(_g, 0, 58)
    _row["mv_last1"] = _seg_move(_g, 59, 59)
    _candle_rows.append(_row)
candles_all = pd.DataFrame(_candle_rows)
candles_full = candles_all.copy()
candles_core = candles_all[candles_all["hour"].between(11, 14)].copy()


# per-day pooled-bar ratios: full (240d, all six hours >=58) and core (247d)
def _perday_pooled(scope_hours, require_all_full):
    base = ah_rth[ah_rth["et_hour"].isin(scope_hours)].copy()
    if require_all_full:
        kept_keys = set(map(tuple, candles_all[["date_str", "hour"]].values.tolist()))
        base = base[[t in kept_keys for t in zip(base["date_str"], base["et_hour"])]]
        kept_by_day = candles_all.groupby("date_str")["hour"].agg(lambda s: sorted(set(s))).to_dict()
        days = [d for d in keep_dates_str if kept_by_day.get(d, []) == list(scope_hours)]
        base = base[base["date_str"].isin(set(days))]
    else:
        days = sorted(base["date_str"].unique().tolist())
    ratios = {(w, m): [] for w in ["F1", "F3", "F5", "L1", "L3", "L5"] for m in ["vol", "rng"]}
    for _d, _g in base.groupby("date_str", sort=True):
        _rates = {}
        for _w in WIN_RANGES:
            _s = _g[_win_mask(_g, _w)]
            _rates[_w] = (float(_s["volume"].mean()) if len(_s) else np.nan,
                          float(_s["range1"].mean()) if len(_s) else np.nan)
        for _w in ["F1", "F3", "F5", "L1", "L3", "L5"]:
            ratios[(_w, "vol")].append(_rates[_w][0] / _rates["MID"][0])
            ratios[(_w, "rng")].append(_rates[_w][1] / _rates["MID"][1])
    return days, ratios


paired_h_rows = []
paired_h = {}
for _scope, _hours, _req in [("full", [10, 11, 12, 13, 14, 15], True), ("core", [11, 12, 13, 14], False)]:
    _days, _ratios = _perday_pooled(_hours, _req)
    _lrng = np.random.default_rng(42)
    for _w in ["F1", "F3", "F5", "L1", "L3", "L5"]:
        for _m in ["vol", "rng"]:
            _s = ratio_summary(_ratios[(_w, _m)], _lrng)
            paired_h[(_scope, _w, _m)] = _s
            paired_h_rows.append(dict(scope=_scope, window=_w, metric=_m, n_days=_s["n"],
                                      median=_s["median"], lo=_s["lo"], hi=_s["hi"], mean=_s["mean"], p_gt=_s["pgt"]))


# within-hour forest rows: equal-weight hourly-candle rates per day (247d, >=58)
forest_h_rows = []
forest_h_data = []
forest_h = {}
_rng_forest = np.random.default_rng(42)
for _scope, _csub in [("full", candles_full), ("core", candles_core)]:
    _day = _csub.groupby("date_str").mean(numeric_only=True)
    for _w in ["F1", "F5", "L1", "L5"]:
        for _m in ["rng", "vol"]:
            _a = _day[_w + "_" + _m].to_numpy(float)
            _b = _day["MID_" + _m].to_numpy(float)
            _ok = np.isfinite(_a) & np.isfinite(_b) & (_b > 0)
            _r = _a[_ok] / _b[_ok]
            _s = ratio_summary(_r, _rng_forest)
            forest_h[(_scope, _w, _m)] = _s
            _col = AMBER if (_w.startswith("F") and _m == "rng") else (RED if _m == "rng" else BLUE)
            forest_h_rows.append((f"{_scope} hours · {WIN_PLAIN[_w]} · {'points' if _m == 'rng' else 'tick volume'}",
                                  _s["median"], _s["lo"], _s["hi"], _col))
            forest_h_data.append(dict(scope=_scope, window=_w, metric=_m, median=_s["median"],
                                      lo=_s["lo"], hi=_s["hi"], p_gt=_s["pgt"], n=_s["n"]))
hr_f5_rng = forest_h[("full", "F5", "rng")]
hr_l5_rng = forest_h[("full", "L5", "rng")]
hr_f5_rng_core = forest_h[("core", "F5", "rng")]
hr_l5_rng_core = forest_h[("core", "L5", "rng")]


# per-candle ratios with day-cluster bootstrap (seed 7, B=1000)
def _cluster_stats(csub, scope_name):
    _wins = ["F1", "F3", "F5", "L1", "L3", "L5"]
    _keys = [(_w, _m) for _w in _wins for _m in ["vol", "rng"]]
    _mat = np.vstack([(csub[_w + "_" + _m] / csub["MID_" + _m]).to_numpy(float) for _w, _m in _keys])
    _days = sorted(csub["date_str"].unique().tolist())
    _didx = {d: i for i, d in enumerate(_days)}
    _by_day = [[] for _ in _days]
    for _i, _d in enumerate(csub["date_str"].tolist()):
        _by_day[_didx[_d]].append(_i)
    _lrng = np.random.default_rng(7)
    _B = 1000
    _med_boot = np.empty((_B, len(_keys)))
    _p_boot = np.empty((_B, len(_keys)))
    for _rep in range(_B):
        _samp = _lrng.integers(0, len(_days), len(_days))
        _idx = np.concatenate([_by_day[int(_j)] for _j in _samp])
        _sub = _mat[:, _idx]
        _med_boot[_rep] = np.median(_sub, axis=1)
        _p_boot[_rep] = np.mean(_sub > 1, axis=1)
    _out = {}
    _rows = []
    for _k, (_w, _m) in enumerate(_keys):
        _med_pct = np.percentile(_med_boot[:, _k], [2.5, 97.5])
        _p_pct = np.percentile(_p_boot[:, _k], [2.5, 97.5])
        _st = dict(median=float(np.median(_mat[_k])), mean=float(np.mean(_mat[_k])),
                   pgt=float(np.mean(_mat[_k] > 1)), med_lo=float(_med_pct[0]), med_hi=float(_med_pct[1]),
                   p_lo=float(_p_pct[0]), p_hi=float(_p_pct[1]), n=int(_mat.shape[1]), n_days=len(_days))
        _out[(_w, _m)] = _st
        _rows.append(dict(scope=scope_name, window=_w, metric=_m, **_st))
    return _out, _rows


pc_full, _pc_full_rows = _cluster_stats(candles_full, "full")
pc_core, _pc_core_rows = _cluster_stats(candles_core, "core")
per_candle_rows = _pc_full_rows + _pc_core_rows


# within-hour HTF alignment (non-overlapping) + overlapping row for labelling
def _align_rows(csub, scope_name):
    _defs = [("first1_rest", "mv_first1", "mv_rest_after1"), ("first5_rest", "mv_first5", "mv_rest_after5"),
             ("prior55_last5", "mv_prior55", "mv_last5"), ("prior59_last1", "mv_prior59", "mv_last1"),
             ("first5_full_overlap", "mv_first5", "mv_full")]
    _out = {}
    for _tid, _a, _b in _defs:
        _r = align_prob(csub[_a], csub[_b])
        _out[_tid] = _r
    return _out


htf_w_full = _align_rows(candles_full, "full")
htf_w_core = _align_rows(candles_core, "core")
htf_within_chart_rows = [
    ("FULL · 1st min → rest", htf_w_full["first1_rest"]),
    ("FULL · first 5 → rest", htf_w_full["first5_rest"]),
    ("FULL · prior 55 → last 5", htf_w_full["prior55_last5"]),
    ("FULL · prior 59 → last 1", htf_w_full["prior59_last1"]),
    ("CORE · 1st min → rest", htf_w_core["first1_rest"]),
    ("CORE · first 5 → rest", htf_w_core["first5_rest"]),
    ("CORE · prior 55 → last 5", htf_w_core["prior55_last5"]),
    ("CORE · prior 59 → last 1", htf_w_core["prior59_last1"]),
]
htf_within_data = []
for _scope, _hd in [("full", htf_w_full), ("core", htf_w_core)]:
    for _tid, _r in _hd.items():
        htf_within_data.append(dict(scope=_scope, test=_tid, k=_r["k"], n=_r["n"], p=_r["p"], lo=_r["lo"], hi=_r["hi"]))


# within-hour tertile gradient (natural pairings, full scope)
def _tert_align(csub, group_col, a_col, b_col):
    _vals = csub[group_col].abs()
    _qs = np.nanquantile(_vals, [0, 1 / 3, 2 / 3, 1])
    _out = []
    for _i in range(3):
        if _i == 2:
            _m = (_vals >= _qs[_i]) & (_vals <= _qs[_i + 1])
        else:
            _m = (_vals >= _qs[_i]) & (_vals < _qs[_i + 1])
        _r = align_prob(csub.loc[_m, a_col], csub.loc[_m, b_col])
        _out.append(dict(tertile=_i + 1, n=_r["n"], k=_r["k"], p=float(_r["p"]), lo=float(_r["lo"]), hi=float(_r["hi"]),
                         mean_abs_pts=float(_vals[_m].mean())))
    return _out


tert_w_first5 = _tert_align(candles_full, "mv_first5", "mv_first5", "mv_rest_after5")
tert_w_last5 = _tert_align(candles_full, "mv_last5", "mv_prior55", "mv_last5")
within_tert_rows = ([dict(scope="full", grouping="abs_first5", **_r) for _r in tert_w_first5]
                    + [dict(scope="full", grouping="abs_last5", **_r) for _r in tert_w_last5])


# per-ET-hour pooled stats, all 24 ET hours on keep dates
hourly_stat_rows = []
for _h in range(24):
    _sub = ah[ah["et_hour"] == _h]
    _nd = int(_sub["date_str"].nunique()) if len(_sub) else 0
    _distinct = int(_sub["et_min"].nunique()) if len(_sub) else 0
    def _pm(frame, sel, col):
        _s = frame.loc[sel, col]
        return float(_s.mean()) if len(_s) else np.nan
    _mid_rng = _pm(_sub, _win_mask(_sub, "MID"), "range1")
    _mid_vol = _pm(_sub, _win_mask(_sub, "MID"), "volume")
    _elig = bool(len(_sub) >= 500 and _distinct >= 55 and _h != 9)
    if _h == 17:
        _status = "closed — no bars (daily break)"
    elif _h == 16:
        _status = "partial — only :00–:14 exist (break from 16:15)"
    elif _h == 9:
        _status = "partial / open-straddling — excluded from headline"
    elif _h == 15:
        _status = "eligible — last5 is 15:55–15:59 close spillover"
    elif _h == 18:
        _status = "eligible — 18:00 reopen boundary"
    elif _h == 8:
        _status = "eligible — MID contains the 08:30 release minute"
    elif _h >= 19:
        _status = "eligible — Mon–Thu evenings only"
    elif _h == 10:
        _status = "eligible — 30 min after the 09:30 open"
    else:
        _status = "eligible"
    def _ratio(w, col, mid):
        if not _elig or not np.isfinite(mid) or mid == 0:
            return np.nan
        return _pm(_sub, _win_mask(_sub, w), col) / mid
    hourly_stat_rows.append(dict(
        et_hour=_h, n_bars=int(len(_sub)), n_dates=_nd, distinct_minutes=_distinct,
        status=_status, eligible=_elig, mid_rng=_mid_rng, mid_vol=_mid_vol,
        first5_rng_x=_ratio("F5", "range1", _mid_rng), first5_vol_x=_ratio("F5", "volume", _mid_vol),
        last5_rng_x=_ratio("L5", "range1", _mid_rng), last5_vol_x=_ratio("L5", "volume", _mid_vol),
        min0_rng_x=(_pm(_sub, _sub["et_min"] == 0, "range1") / _mid_rng if _elig and np.isfinite(_mid_rng) and _mid_rng else np.nan),
        min59_rng_x=(_pm(_sub, _sub["et_min"] == 59, "range1") / _mid_rng if _elig and np.isfinite(_mid_rng) and _mid_rng else np.nan)))
hourly_stats = pd.DataFrame(hourly_stat_rows)
def _hrow(h):
    return hourly_stats[hourly_stats["et_hour"] == h].iloc[0]


_ph = hourly_stats[hourly_stats["et_hour"].between(10, 15)]
ph_first5_rng_lo = float(_ph["first5_rng_x"].min())
ph_first5_rng_hi = float(_ph["first5_rng_x"].max())
ph_last5_rng_15 = float(_hrow(15)["last5_rng_x"])
ph_min59_rng_15 = float(_hrow(15)["min59_rng_x"])
ph_first5_rng_18 = float(_hrow(18)["first5_rng_x"])


# hour-9 partial-hour audit (RTH 9:30-9:59 only) + inclusion bias
_h9 = ah_rth[ah_rth["et_hour"] == 9]
def _h9_pm(lo, hi, col):
    _s = _h9[(_h9["et_min"] >= lo) & (_h9["et_min"] <= hi)]
    return float(_s[col].mean()) if len(_s) else np.nan
h9_open_f5_rng = _h9_pm(30, 34, "range1")
h9_late_rng = _h9_pm(45, 59, "range1")
_full10_15_ah = ah_rth[ah_rth["et_hour"].between(10, 15)]
def _pool_pm(frame, w, col):
    return float(frame.loc[_win_mask(frame, w), col].mean())
_excl_f5_rng = _pool_pm(_full10_15_ah, "F5", "range1") / _pool_pm(_full10_15_ah, "MID", "range1")
_incl_mid_rng = float(pd.concat([_full10_15_ah.loc[_win_mask(_full10_15_ah, "MID"), "range1"],
                                 _h9[(_h9["et_min"] >= 30) & (_h9["et_min"] <= 44)]["range1"]]).mean())
_incl_f5_rng = _pool_pm(_full10_15_ah, "F5", "range1") / _incl_mid_rng
h9_bias_rng_pct = (_incl_f5_rng / _excl_f5_rng - 1) * 100
_excl_f5_vol = _pool_pm(_full10_15_ah, "F5", "volume") / _pool_pm(_full10_15_ah, "MID", "volume")
_incl_mid_vol = float(pd.concat([_full10_15_ah.loc[_win_mask(_full10_15_ah, "MID"), "volume"],
                                 _h9[(_h9["et_min"] >= 30) & (_h9["et_min"] <= 44)]["volume"]]).mean())
_incl_f5_vol = _pool_pm(_full10_15_ah, "F5", "volume") / _incl_mid_vol
hour9_rows = [
    dict(segment="open_f5_0930_34", n_bars=int((((_h9["et_min"] >= 30) & (_h9["et_min"] <= 34))).sum()),
         vol_per_min=_h9_pm(30, 34, "volume"), rng_per_min=h9_open_f5_rng),
    dict(segment="mid_partial_0930_44", n_bars=int((((_h9["et_min"] >= 30) & (_h9["et_min"] <= 44))).sum()),
         vol_per_min=_h9_pm(30, 44, "volume"), rng_per_min=_h9_pm(30, 44, "range1")),
    dict(segment="late_0945_59", n_bars=int((((_h9["et_min"] >= 45) & (_h9["et_min"] <= 59))).sum()),
         vol_per_min=_h9_pm(45, 59, "volume"), rng_per_min=h9_late_rng),
    dict(segment="last5_0955_59", n_bars=int((((_h9["et_min"] >= 55) & (_h9["et_min"] <= 59))).sum()),
         vol_per_min=_h9_pm(55, 59, "volume"), rng_per_min=_h9_pm(55, 59, "range1")),
    dict(segment="open_f5_vs_0945_59_rng_x", n_bars=0, vol_per_min=np.nan, rng_per_min=h9_open_f5_rng / h9_late_rng),
    dict(segment="incl_vs_excl_f5_rng_pct_change", n_bars=0, vol_per_min=np.nan, rng_per_min=h9_bias_rng_pct),
    dict(segment="pooled_f5_md_ratio_excl_hour9", n_bars=0, vol_per_min=np.nan, rng_per_min=np.nan,
         f5_md_vol_x=_excl_f5_vol, f5_md_rng_x=_excl_f5_rng),
    dict(segment="pooled_f5_md_ratio_incl_hour9", n_bars=0, vol_per_min=np.nan, rng_per_min=np.nan,
         f5_md_vol_x=_incl_f5_vol, f5_md_rng_x=_incl_f5_rng),
]


# DST regime by zoneinfo utcoffset at noon ET, plus IST labels by zoneinfo
def _regime_for_date_str(ds):
    _d = pd.Timestamp(ds).date()
    _off = datetime(_d.year, _d.month, _d.day, 12, 0, tzinfo=NY_TZ).utcoffset()
    if _off == timedelta(hours=-4):
        return "EDT"
    if _off == timedelta(hours=-5):
        return "EST"
    raise ValueError(f"unexpected offset {_off} for {ds}")


regime_by_date = {ds: _regime_for_date_str(ds) for ds in keep_dates_str}
n_edt = sum(1 for v in regime_by_date.values() if v == "EDT")
n_est = sum(1 for v in regime_by_date.values() if v == "EST")


def _ist_label(hh, mm, ex_date):
    _et = datetime(ex_date.year, ex_date.month, ex_date.day, hh, mm, tzinfo=NY_TZ)
    _ist = _et.astimezone(KOL_TZ)
    _sfx = " next day" if _ist.date() > _et.date() else ""
    return f"{_ist.hour:02d}:{_ist.minute:02d}{_sfx}"


_ist_ex_edt = pd.Timestamp("2026-07-15").date()
_ist_ex_est = pd.Timestamp("2026-01-15").date()
ist_open_edt = _ist_label(9, 30, _ist_ex_edt)
ist_open_est = _ist_label(9, 30, _ist_ex_est)
ist_close_edt = _ist_label(16, 0, _ist_ex_edt)
ist_close_est = _ist_label(16, 0, _ist_ex_est)
ist_table_rows = []
for _lab, _hh, _mm in [("09:30 ET open", 9, 30), ("10:00 ET clock-hour start", 10, 0),
                       ("11:00 ET", 11, 0), ("12:00 ET", 12, 0), ("13:00 ET", 13, 0),
                       ("14:00 ET", 14, 0), ("15:00 ET", 15, 0), ("16:00 ET close", 16, 0)]:
    ist_table_rows.append((_lab, _ist_label(_hh, _mm, _ist_ex_edt), _ist_label(_hh, _mm, _ist_ex_est)))


# DST split: within-hour per-day pooled (full 10-15) and session open/close
dst_rows = []
dst_within = {}
_rng_dst = np.random.default_rng(42)
for _reg in ["EDT", "EST"]:
    _rdates = [d for d in keep_dates_str if regime_by_date[d] == _reg]
    _base = ah_rth[(ah_rth["et_hour"].between(10, 15)) & (ah_rth["date_str"].isin(_rdates))]
    _ratios = {(w, m): [] for w in ["F1", "F5", "L5", "L1"] for m in ["vol", "rng"]}
    for _d, _g in _base.groupby("date_str", sort=True):
        _rates = {}
        for _w in WIN_RANGES:
            _s = _g[_win_mask(_g, _w)]
            _rates[_w] = (float(_s["volume"].mean()) if len(_s) else np.nan,
                          float(_s["range1"].mean()) if len(_s) else np.nan)
        for _w in ["F1", "F5", "L5", "L1"]:
            _ratios[(_w, "vol")].append(_rates[_w][0] / _rates["MID"][0])
            _ratios[(_w, "rng")].append(_rates[_w][1] / _rates["MID"][1])
    for _w in ["F1", "F5", "L5", "L1"]:
        for _m in ["vol", "rng"]:
            _s = ratio_summary(_ratios[(_w, _m)], _rng_dst)
            dst_within[(_reg, _w, _m)] = _s
            dst_rows.append(dict(kind="within_hour", regime=_reg, window=_w, metric=_m, n_days=_s["n"],
                                 median=_s["median"], lo=_s["lo"], hi=_s["hi"], mean=_s["mean"], p_gt=_s["pgt"]))
# session open F5 / close L10 vs session MID, from existing per_day (no bootstrap in lane)
dst_open = {}
for _reg in ["EDT", "EST"]:
    _rdates_obj = [d for d in keep_dates_list if regime_by_date[d.isoformat()] == _reg]
    for _w in ["F5", "L10"]:
        for _i, _m in [(0, "vol"), (1, "rng")]:
            _a = np.array([per_day[d][_w][_i] for d in _rdates_obj], float)
            _b = np.array([per_day[d]["MID"][_i] for d in _rdates_obj], float)
            _r = _a / _b
            _st = dict(median=float(np.median(_r)), mean=float(np.mean(_r)), pgt=float(np.mean(_a > _b)), n=int(len(_r)))
            dst_open[(_reg, _w, _m)] = _st
            dst_rows.append(dict(kind="session_edge", regime=_reg, window=_w, metric=_m, n_days=_st["n"],
                                 median=_st["median"], lo=np.nan, hi=np.nan, mean=_st["mean"], p_gt=_st["pgt"]))


# fixed-offset counterfactual: mis-bucketing shifts windows by 60 ET minutes
def _pooled_day_median(dates_str, f_lo, f_hi, mid_lo, mid_hi, col):
    _vals = []
    for _ds in dates_str:
        _g = ah[(ah["date_str"] == _ds) & (ah["mins"] >= f_lo) & (ah["mins"] <= f_hi)]
        _gm = ah[(ah["date_str"] == _ds) & (ah["mins"] >= mid_lo) & (ah["mins"] <= mid_hi)]
        if len(_g) and len(_gm):
            _vals.append(float(_g[col].mean()) / float(_gm[col].mean()))
    return float(np.median(_vals)) if _vals else np.nan


_est_dates = [d for d in keep_dates_str if regime_by_date[d] == "EST"]
_edt_dates = [d for d in keep_dates_str if regime_by_date[d] == "EDT"]
cf_est_f5_rng = _pooled_day_median(_est_dates, 510, 514, 570, 839, "range1")   # fixed -4h on EST days
cf_edt_f5_rng = _pooled_day_median(_edt_dates, 630, 634, 690, 959, "range1")   # fixed -5h on EDT days
dst_rows.append(dict(kind="counterfactual_fixed_offset", regime="EST_fixed_minus4", window="F5", metric="rng",
                     n_days=len(_est_dates), median=cf_est_f5_rng, lo=np.nan, hi=np.nan, mean=np.nan, p_gt=np.nan))
dst_rows.append(dict(kind="counterfactual_fixed_offset", regime="EDT_fixed_minus5", window="F5", metric="rng",
                     n_days=len(_edt_dates), median=cf_edt_f5_rng, lo=np.nan, hi=np.nan, mean=np.nan, p_gt=np.nan))


# absolute signed block moves per candle (endpoint-complete subset)
def _abs_stats(csub):
    _first, _midavg, _last = [], [], []
    for _dstr, _h in zip(csub["date_str"].tolist(), csub["hour"].tolist()):
        _g = _groups_10_15.get((_dstr, int(_h)))
        if _g is None:
            continue
        _present = set(_g["et_min"].tolist())
        _need = {0, 4, 55, 59}
        for _st in [15, 20, 25, 30, 35, 40]:
            _need.update([_st, _st + 4])
        if not _need.issubset(_present):
            continue
        def _bm(lo):
            _a = _g[_g["et_min"] == lo].iloc[0]
            _b = _g[_g["et_min"] == lo + 4].iloc[0]
            return abs(float(_b["close"] - _a["open"]))
        _first.append(_bm(0))
        _midavg.append(float(np.mean([_bm(_st) for _st in [15, 20, 25, 30, 35, 40]])))
        _last.append(_bm(55))
    _first, _midavg, _last = np.array(_first), np.array(_midavg), np.array(_last)
    _kf = int(np.sum(_first > _midavg))
    _kl = int(np.sum(_last > _midavg))
    _lo_f, _hi_f = wilson(_kf, len(_first))
    _lo_l, _hi_l = wilson(_kl, len(_last))
    return dict(n=int(len(_first)), first5_mean=float(_first.mean()), first5_median=float(np.median(_first)),
                midavg_mean=float(_midavg.mean()), midavg_median=float(np.median(_midavg)),
                last5_mean=float(_last.mean()), last5_median=float(np.median(_last)),
                first5_diff_mean=float((_first - _midavg).mean()), first5_diff_median=float(np.median(_first - _midavg)),
                last5_diff_mean=float((_last - _midavg).mean()), last5_diff_median=float(np.median(_last - _midavg)),
                p_first_gt=float(_kf / len(_first)), p_first_lo=float(_lo_f), p_first_hi=float(_hi_f),
                p_last_gt=float(_kl / len(_last)), p_last_lo=float(_lo_l), p_last_hi=float(_hi_l))


abs_full = _abs_stats(candles_full)
abs_core = _abs_stats(candles_core)
abs_rows = [dict(scope="full", **abs_full), dict(scope="core", **abs_core)]
_saw_frame = ah_rth[ah_rth["et_hour"].between(10, 15)]
saw_mult5_rng_x = float(_saw_frame.loc[(_saw_frame["et_min"] % 5 == 0) & (_saw_frame["et_min"] != 0), "range1"].mean()
                        / _saw_frame.loc[_saw_frame["et_min"] % 5 != 0, "range1"].mean())

# ---------------------------------------------------------------- svg helpers
def svg_open(w, h, title):
    return (f'<svg viewBox="0 0 {w} {h}" role="img" aria-label="{esc(title)}" '
            f'style="width:100%;height:auto;display:block;font-family:var(--mono)">')


def txt(x, y, s, size=11, fill=DIM, anchor="middle", weight="400", halo=False):
    extra = ' style="paint-order:stroke" stroke="#13161C" stroke-width="4" stroke-linejoin="round"' if halo else ""
    return (f'<text x="{x:.1f}" y="{y:.1f}" font-size="{size}" fill="{fill}" '
            f'text-anchor="{anchor}" font-weight="{weight}"{extra}>{esc(s)}</text>')


TXT = 'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace'


def profile_svg():
    Wd, Hd = 1180, 392
    L, R, T = 56, 18, 30
    pw = Wd - L - R
    top_h, bot_h, gap = 132, 96, 58
    top_y, bot_y = T, T + top_h + gap
    ymax_r, ymax_v = 50.0, 0.10
    X = lambda b: L + pw * b / 77
    parts = [svg_open(Wd, Hd, "Intraday profile")]
    parts.append(f'<defs><linearGradient id="pf" x1="0" y1="0" x2="0" y2="1">'
                 f'<stop offset="0" stop-color="{AMBER}" stop-opacity=".38"/>'
                 f'<stop offset="1" stop-color="{AMBER}" stop-opacity=".03"/></linearGradient></defs>')
    # top: points
    for gv in [0, 15, 30, 45]:
        y = top_y + top_h - top_h * gv / ymax_r
        parts.append(f'<line x1="{L}" y1="{y:.0f}" x2="{L+pw}" y2="{y:.0f}" stroke="{GRID}" stroke-width="1"/>')
        parts.append(txt(L - 7, y + 4, gv, 10, MUTED, "end"))
    pts = " ".join(f"{X(b):.1f},{top_y+top_h-top_h*v/ymax_r:.1f}" for b, v in enumerate(bucket.rng_rate))
    parts.append(f'<path d="M{X(0):.1f},{top_y+top_h} L{pts} L{X(77):.1f},{top_y+top_h} Z" fill="url(#pf)"/>')
    parts.append(f'<path d="M{pts}" fill="none" stroke="{AMBER}" stroke-width="2.2" stroke-linejoin="round"/>')
    parts.append(txt(L, top_y - 12, "POINTS PER MINUTE (average 1-min high–low)", 11, AMBER, "start", "600"))
    b0 = bucket.rng_rate.iloc[0]
    parts.append(f'<circle cx="{X(0):.0f}" cy="{top_y+top_h-top_h*b0/ymax_r:.0f}" r="4" fill="{AMBER}"/>')
    parts.append(txt(X(0) + 4, top_y + top_h - top_h * b0 / ymax_r - 8, f"9:30 · {b0:.1f}", 11, INK, "start", "600"))
    b77 = bucket.rng_rate.iloc[77]
    parts.append(txt(X(77), top_y + top_h - top_h * b77 / ymax_r - 8, f"15:55 · {b77:.1f}", 11, INK, "end", "600"))
    # bottom: volume bars
    bw = pw / 78 * 0.72
    for b, v in enumerate(bucket.vol_rate):
        h = bot_h * v / ymax_v
        fill = AMBER if b < 3 else (RED if b >= 75 else BLUE)
        parts.append(f'<rect x="{X(b)-bw/2:.1f}" y="{bot_y+bot_h-h:.1f}" width="{bw:.1f}" height="{h:.1f}" fill="{fill}" opacity=".85"/>')
    for gv in [0, 0.05, 0.10]:
        y = bot_y + bot_h - bot_h * gv / ymax_v
        parts.append(txt(L - 7, y + 4, f"{gv:.2f}" if gv else "0", 10, MUTED, "end"))
    parts.append(txt(L, bot_y - 28, "TICK VOLUME PER MINUTE (Dukascopy units, average)", 11, BLUE, "start", "600"))
    parts.append(txt(L, bot_y - 12, "amber = first 15 min · red = last 15 min", 10, MUTED, "start"))
    # x axis
    for b in range(0, 78, 12):
        parts.append(txt(X(b), bot_y + bot_h + 20, clock(b * 5), 10, MUTED))
    parts.append(txt(X(77), bot_y + bot_h + 20, "16:00", 10, MUTED))
    parts.append(f'<line x1="{L}" y1="{bot_y+bot_h}" x2="{L+pw}" y2="{bot_y+bot_h}" stroke="{GRID}"/>')
    parts.append("</svg>")
    return "".join(parts)


def edge_svg():
    Wd, Hd = 1180, 300
    L, R, T, ph = 52, 14, 34, 200
    pw = (Wd - L - R - 28) / 2
    ymax = 65.0
    parts = [svg_open(Wd, Hd, "Edge minutes")]
    for panel, (lo_m, hi_m, title, sub) in enumerate([
            (0, 20, "FIRST 20 MINUTES AFTER 9:30 OPEN", "average 1-min range, points"),
            (370, 390, "LAST 20 MINUTES BEFORE 16:00 CLOSE", "15:50 onward highlighted")]):
        x0 = L + panel * (pw + 28)
        X = lambda i, x0=x0: x0 + pw * i / 19
        for gv in [0, 20, 40, 60]:
            y = T + ph - ph * gv / ymax
            parts.append(f'<line x1="{x0}" y1="{y:.0f}" x2="{x0+pw}" y2="{y:.0f}" stroke="{GRID}"/>')
            parts.append(txt(x0 - 6, y + 4, gv, 10, MUTED, "end"))
        yl = T + ph - ph * LUNCH_RNG / ymax
        parts.append(f'<line x1="{x0}" y1="{yl:.0f}" x2="{x0+pw}" y2="{yl:.0f}" stroke="{GREEN}" stroke-width="1.5" stroke-dasharray="5 4"/>')
        parts.append(txt(x0 + pw, T + 14, f"lunch average {LUNCH_RNG:.1f}", 10, GREEN, "end"))
        sub_df = minute_prof[(minute_prof.m >= lo_m) & (minute_prof.m < hi_m)]
        bw = pw / 20 * 0.68
        for i, (_, row) in enumerate(sub_df.iterrows()):
            h = ph * row.rng / ymax
            if panel == 0:
                fill = AMBER
            else:
                m = int(row.m)
                fill = RED if m >= 380 else (VIOLET if m >= 375 else BLUE)
            parts.append(f'<rect x="{X(i)-bw/2:.1f}" y="{T+ph-h:.1f}" width="{bw:.1f}" height="{h:.1f}" fill="{fill}" opacity=".9"/>')
        parts.append(txt(x0, T - 18, title, 11, INK, "start", "600"))
        parts.append(txt(x0, T - 5, sub, 10, MUTED, "start"))
        if panel == 0:
            r0 = float(sub_df.iloc[0].rng)
            parts.append(txt(X(0) + 2, T + ph - ph * r0 / ymax - 7, f"{r0:.1f}", 11, AMBER, "start", "600"))
        else:
            m380 = float(minute_prof.loc[minute_prof.m == 380, "rng"].iloc[0])
            parts.append(txt(X(10), T + ph - ph * m380 / ymax - 7, f"15:50 · {m380:.1f}", 11, RED, "middle", "600"))
        for i in [0, 5, 10, 15, 19]:
            if (panel == 0 and i == 19) or (panel == 1 and i == 0):
                continue  # inner-edge labels collide across the panel gap
            parts.append(txt(X(i), T + ph + 18, clock(lo_m + i), 10, MUTED))
    parts.append("</svg>")
    return "".join(parts)


def forest_svg(rows, xmax=4.6):
    Wd = 1180
    rh, T, B, L, R = 46, 34, 30, 430, 130
    Hd = T + rh * len(rows) + B
    Lx = L
    pw = Wd - L - R
    X = lambda v: Lx + pw * min(v, xmax) / xmax
    parts = [svg_open(Wd, Hd, "Ratio forest plot")]
    ticks = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5] if xmax > 2 else [i / 5 for i in range(9)]
    for gv in [t for t in ticks if t <= xmax + 1e-9]:
        parts.append(f'<line x1="{X(gv):.0f}" y1="{T-8}" x2="{X(gv):.0f}" y2="{T+rh*len(rows)}" stroke="{GRID}"/>')
        parts.append(txt(X(gv), T + rh * len(rows) + 18, f"{gv:g}×", 10, MUTED))
    parts.append(f'<line x1="{X(1):.0f}" y1="{T-14}" x2="{X(1):.0f}" y2="{T+rh*len(rows)}" stroke="{INK}" stroke-width="1.5" stroke-dasharray="6 4"/>')
    parts.append(txt(X(1), T - 20, "1.0× = same as baseline", 10, INK, "middle"))
    for i, (label, med, lo, hi, col) in enumerate(rows):
        y = T + rh * i + rh / 2
        parts.append(txt(L - 12, y + 4, label, 11, INK, "end"))
        parts.append(f'<line x1="{X(lo):.0f}" y1="{y}" x2="{X(hi):.0f}" y2="{y}" stroke="{col}" stroke-width="3"/>')
        parts.append(f'<line x1="{X(lo):.0f}" y1="{y-6}" x2="{X(lo):.0f}" y2="{y+6}" stroke="{col}" stroke-width="2"/>')
        parts.append(f'<line x1="{X(hi):.0f}" y1="{y-6}" x2="{X(hi):.0f}" y2="{y+6}" stroke="{col}" stroke-width="2"/>')
        parts.append(f'<circle cx="{X(med):.0f}" cy="{y}" r="5.5" fill="{col}"/>')
        parts.append(txt(X(hi) + 10, y + 4, f"{med:.2f}×", 11, col, "start", "600", halo=True))
    parts.append("</svg>")
    return "".join(parts)


def share_svg():
    _win_plain = {"F5": "first 5 min", "F15": "first 15 min", "L15": "last 15 min", "L10": "last 10 min"}
    rows = [(f"{_win_plain[r['window']]} {r['metric'].replace('pts travelled', 'points travelled')}", r["mean"] * 100, r["uniform"] * 100, r["mult"]) for r in share_rows]
    Wd, rh, T, B, L, R = 1180, 44, 26, 34, 230, 170
    Hd = T + rh * len(rows) + B
    xmax = 10.0
    X = lambda v: L + (Wd - L - R) * v / xmax
    parts = [svg_open(Wd, Hd, "Share of day vs uniform")]
    for i, (label, val, uni, mult) in enumerate(rows):
        y = T + rh * i + rh / 2
        col = AMBER if label.startswith("first") else RED
        parts.append(txt(L - 12, y + 4, label, 11, INK, "end"))
        parts.append(f'<rect x="{L}" y="{y-10}" width="{X(val)-L:.0f}" height="20" fill="{col}" opacity=".85"/>')
        parts.append(f'<line x1="{X(uni):.0f}" y1="{y-14}" x2="{X(uni):.0f}" y2="{y+14}" stroke="{INK}" stroke-width="2.5"/>')
        parts.append(txt(X(max(val, uni)) + 8, y + 4, f"{val:.2f}%  ({mult:.2f}× even share {uni:.2f}%)", 11, col, "start", "600"))
    parts.append(txt(L, Hd - 8, "white tick = even share (minutes ÷ 390)", 10, MUTED, "start"))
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


def tertile_svg():
    Wd, Hd = 1180, 340
    L, R, T, ph = 56, 20, 36, 240
    ymax = 80.0
    groups = [("small", tert_open[0], tert_close[0]), ("mid", tert_open[1], tert_close[1]),
              ("large", tert_open[2], tert_close[2])]
    gw = (Wd - L - R) / 3
    Y = lambda v: T + ph - ph * v / ymax
    parts = [svg_open(Wd, Hd, "Continuation probability by opening-move size")]
    for gv in [0, 25, 50, 75]:
        y = Y(gv)
        parts.append(f'<line x1="{L}" y1="{y:.0f}" x2="{Wd-R}" y2="{y:.0f}" stroke="{GRID}"/>')
        parts.append(txt(L - 7, y + 4, f"{gv}%", 10, MUTED, "end"))
    parts.append(f'<line x1="{L}" y1="{Y(50):.0f}" x2="{Wd-R}" y2="{Y(50):.0f}" stroke="{INK}" stroke-dasharray="6 4"/>')
    for gi, (glabel, o, c) in enumerate(groups):
        cx = L + gw * gi + gw / 2
        for j, (r, col, dx) in enumerate([(o, AMBER, -42), (c, VIOLET, 42)]):
            x = cx + dx
            h = ph * r["p"] * 100 / ymax
            parts.append(f'<rect x="{x-30}" y="{T+ph-h:.0f}" width="60" height="{h:.0f}" fill="{col}" opacity=".88"/>')
            ylo, yhi = Y(r["lo"] * 100), Y(r["hi"] * 100)
            parts.append(f'<line x1="{x}" y1="{yhi:.0f}" x2="{x}" y2="{ylo:.0f}" stroke="{INK}" stroke-width="2"/>')
            parts.append(f'<line x1="{x-9}" y1="{yhi:.0f}" x2="{x+9}" y2="{yhi:.0f}" stroke="{INK}" stroke-width="2"/>')
            parts.append(f'<line x1="{x-9}" y1="{ylo:.0f}" x2="{x+9}" y2="{ylo:.0f}" stroke="{INK}" stroke-width="2"/>')
            parts.append(txt(x, T + ph - h + 17, f'{r["p"]*100:.1f}%', 11, "#0B0D11", "middle", "700"))
        parts.append(txt(cx, T + ph + 20, f"{glabel} moves · average {o['mean_abs_pts']:.0f} points (open)", 11, INK, "middle", "600"))
    parts.append(txt(L, T - 20, "amber = first 15 min continues into the rest of the day · violet = last 15 min continues the day's earlier direction", 11, MUTED, "start"))
    parts.append("</svg>")
    return "".join(parts)


def scatter_svg():
    Wd, Hd = 1180, 380
    L, R, T, B = 64, 20, 24, 44
    pw, ph = Wd - L - R, Hd - T - B
    xs = np.abs(OF15); ys = np.abs(REM15)
    xmax, ymax = 500.0, 1000.0
    X = lambda v: L + pw * min(v, xmax) / xmax
    Y = lambda v: T + ph - ph * min(v, ymax) / ymax
    parts = [svg_open(Wd, Hd, "Opening move vs remainder move")]
    for gv in [0, 100, 200, 300, 400, 500]:
        parts.append(f'<line x1="{X(gv):.0f}" y1="{T}" x2="{X(gv):.0f}" y2="{T+ph}" stroke="{GRID}"/>')
        parts.append(txt(X(gv), T + ph + 18, f"{gv:.0f}", 10, MUTED))
    for gv in [0, 250, 500, 750, 1000]:
        parts.append(f'<line x1="{L}" y1="{Y(gv):.0f}" x2="{L+pw}" y2="{Y(gv):.0f}" stroke="{GRID}"/>')
        parts.append(txt(L - 7, Y(gv) + 4, f"{gv:.0f}", 10, MUTED, "end"))
    parts.append(f'<line x1="{L}" y1="{Y(0):.0f}" x2="{X(xmax):.0f}" y2="{Y(xmax):.0f}" stroke="{MUTED}" stroke-dasharray="5 4"/>')
    for xv, yv, a, b in zip(xs, ys, OF15, REM15):
        if np.sign(a) == np.sign(b):
            parts.append(f'<circle cx="{X(xv):.0f}" cy="{Y(yv):.0f}" r="3" fill="{GREEN}" opacity=".85"/>')
        else:
            cx, cy = X(xv), Y(yv)
            parts.append(f'<polygon points="{cx:.0f},{cy-4.5:.0f} {cx-4:.0f},{cy+3.5:.0f} {cx+4:.0f},{cy+3.5:.0f}" fill="{RED}" opacity=".85"/>')
    parts.append(txt(L + pw / 2, Hd - 6, "First-15 move size (points) — one dot per day, biggest days clipped", 11, MUTED, "middle"))
    parts.append(txt(L + 8, T + 14, f"Rest of day after 9:45 (points) — green circles = same direction {np.mean(sgn(OF15)==sgn(REM15)):.1%} · red triangles = opposite", 11, GREEN, "start"))
    parts.append("</svg>")
    return "".join(parts)


def argmax_svg():
    Wd, Hd = 1180, 250
    L, R, T, ph = 52, 16, 22, 160
    pw = Wd - L - R
    ymax = max(10, float(argmax_vol_counts.max()) * 1.15)
    parts = [svg_open(Wd, Hd, "Where the biggest volume bucket lives")]
    for gv in [0, ymax / 2, ymax]:
        y = T + ph - ph * gv / ymax
        parts.append(txt(L - 7, y + 4, f"{gv:.0f}", 10, MUTED, "end"))
    bw = pw / 78 * 0.72
    for b in range(78):
        v = float(argmax_vol_counts.iloc[b])
        h = ph * v / ymax
        fill = AMBER if b == 0 else (BLUE if b < 3 else (RED if b >= 75 else "#6B7688"))
        parts.append(f'<rect x="{L+pw*b/77-bw/2:.1f}" y="{T+ph-h:.1f}" width="{bw:.1f}" height="{max(h,0.5):.1f}" fill="{fill}"/>')
    parts.append(txt(L, T + ph + 20, "9:30", 10, MUTED, "start"))
    parts.append(txt(L + pw, T + ph + 20, "16:00", 10, MUTED, "end"))
    parts.append(txt(L + pw / 2, T + ph + 20, "5-minute bucket of the day →", 10, MUTED, "middle"))
    parts.append("</svg>")
    return "".join(parts)


def minute_of_hour_svg():
    Wd, Hd = 1180, 388
    L, R, GAP, PW = 56, 18, 44, 531
    STEP = PW / 59
    R_T, R_H, R_B = 56, 100, 156
    V_T, V_H, V_B = 213, 74, 287
    Yr = lambda v: R_B - R_H * v / 25.0
    parts = [svg_open(Wd, Hd, "Points and volume by minute within the hour, full day hours versus core hours")]
    panels = [("full", L, "A · ALL DAY HOURS 10–15 — 10:00–15:59 ET", "ET hours 10, 11, 12, 13, 14, 15 · 1,482 hourly candles · 247 days", "pfN1A"),
              ("core", L + PW + GAP, "B · CORE (MIDDLE) HOURS — 11:00–14:59 ET", "ET hours 11, 12, 13, 14 · 988 hourly candles · 247 days", "pfN1B")]
    for scope, x0, title, sub, gid in panels:
        X = lambda m, x0=x0: x0 + PW * m / 59
        rng_col = "rng_full" if scope == "full" else "rng_core"
        vol_col = "vol_full" if scope == "full" else "vol_core"
        parts.append(f'<rect x="{X(15)-STEP/2:.1f}" y="{R_T}" width="{30*STEP:.1f}" height="{V_B-R_T}" fill="{BLUE}" opacity=".08"/>')
        for gv in [0, 5, 10, 15, 20, 25]:
            y = Yr(gv)
            parts.append(f'<line x1="{x0}" y1="{y:.0f}" x2="{x0+PW}" y2="{y:.0f}" stroke="{GRID}" stroke-width="1"/>')
            parts.append(txt(x0 - 7, y + 4, gv, 10, MUTED, "end"))
        for bx in [X(15) - STEP / 2, X(44) + STEP / 2]:
            parts.append(f'<line x1="{bx:.1f}" y1="{R_T}" x2="{bx:.1f}" y2="{V_B}" stroke="{DIM}" stroke-width="1" stroke-dasharray="4 4" opacity=".35"/>')
        bw = STEP * 0.68
        for _, row in moh_prof.iterrows():
            h = V_H * float(row[vol_col]) / 0.07
            parts.append(f'<rect x="{X(int(row["minute"]))-bw/2:.1f}" y="{V_B-h:.1f}" width="{bw:.1f}" height="{h:.1f}" fill="{BLUE}" opacity=".85"/>')
        for gv, glab in [(0, "0"), (0.02, "0.02"), (0.04, "0.04"), (0.06, "0.06")]:
            parts.append(txt(x0 - 7, V_B - V_H * gv / 0.07 + 4, glab, 10, MUTED, "end"))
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
        f5r = moh_mid[scope]["first5_rng"]
        l5r = moh_mid[scope]["last5_rng"]
        parts.append(f'<circle cx="{X(2):.0f}" cy="{Yr(f5r):.0f}" r="4" fill="#13161C" stroke="{AMBER}" stroke-width="1.5"/>')
        parts.append(f'<circle cx="{X(57):.0f}" cy="{Yr(l5r):.0f}" r="4" fill="#13161C" stroke="{AMBER}" stroke-width="1.5"/>')
        parts.append(f'<line x1="{X(2):.0f}" y1="{Yr(f5r)+6:.0f}" x2="{X(2):.0f}" y2="{R_B+4}" stroke="{AMBER}" stroke-width="1" stroke-dasharray="3 3" opacity=".65"/>')
        parts.append(f'<line x1="{X(57):.0f}" y1="{Yr(l5r)+6:.0f}" x2="{X(57):.0f}" y2="{R_B+4}" stroke="{AMBER}" stroke-width="1" stroke-dasharray="3 3" opacity=".65"/>')
        parts.append(txt(x0, 18, title, 11, INK, "start", "600"))
        parts.append(txt(x0, 33, sub, 10, MUTED, "start"))
        parts.append(txt(x0, 50, "POINTS PER MINUTE (average high–low)", 11, AMBER, "start", "600"))
        parts.append(txt(x0, 207, "VOLUME PER MINUTE (Dukascopy tick units)", 11, BLUE, "start", "600"))
        parts.append(txt(X(29.5), R_T + 13, "middle 15–44", 10, DIM, "middle", halo=True))
        for lab, key, yy, anch, xx in [("minute 0", "min0", 173, "start", x0 + 2), ("minute 59", "min59", 173, "end", x0 + PW - 2),
                                       ("first 5", "first5", 189, "start", x0 + 2), ("last 5", "last5", 189, "end", x0 + PW - 2)]:
            rv = moh_mid[scope][key + "_rng"]
            vv = moh_mid[scope][key + "_vol"]
            parts.append(f'<text x="{xx:.0f}" y="{yy}" font-size="11" text-anchor="{anch}">'
                         f'<tspan fill="{AMBER}" font-weight="600">{lab} · {rv:.1f} points</tspan>'
                         f'<tspan fill="{BLUE}" font-weight="400"> · {vv:.3f}/min</tspan></text>')
        for m in [0, 10, 20, 30, 40, 50, 59]:
            anch = "start" if m == 0 else ("end" if m == 59 else "middle")
            parts.append(txt(X(m), 305, m, 10, MUTED, anch))
        parts.append(txt(x0 + PW / 2, 323, "minute within the hour (ET) →", 10, MUTED, "middle"))
    for yy, fn in [(343, "Shaded band = the hour's middle (minutes 15–44) · open circles = first-5 / last-5 averages · volume = Dukascopy tick units (not CME contracts)."),
                   (359, "Panel A includes hour 15: its 15:55–15:59 close knock-on sits in last-5 / minute 59 (1 of 6 hours). Panel B excludes it."),
                   (375, "Axis = minute within the ET hour (DST-aware). ET hours start at IST :30 (add 9h 30m summer clocks / 10h 30m winter clocks) — relabel hours only, never shift minutes.")]:
        parts.append(txt(56, yy, fn, 10, MUTED, "start"))
    parts.append("</svg>")
    return "".join(parts)


def per_hour_svg():
    Wd, Hd = 1180, 686
    XA, WA = 252, 536
    XB, WB = 936, 168
    GY0, GH, BH = 86, 61, 13
    parts = [svg_open(Wd, Hd, "First-5 and last-5 minutes versus mid-hour by ET hour")]
    parts.append(txt(56, 18, "First 5 / last 5 minutes vs the hour's middle, by ET hour", 11, INK, "start", "600"))
    parts.append(txt(56, 33, "Averaged over all bars on 247 ET days · 1.0× = that hour's middle rate", 10, MUTED, "start"))
    series = [("First 5 vol / middle", "first5_vol_x", BLUE), ("First 5 points / middle", "first5_rng_x", AMBER),
              ("Last 5 vol / middle", "last5_vol_x", VIOLET), ("Last 5 points / middle", "last5_rng_x", RED)]
    lx = XA
    for lab, _k, col in series:
        parts.append(f'<rect x="{lx}" y="44" width="12" height="12" fill="{col}"/>')
        parts.append(txt(lx + 16, 54, lab, 10, INK, "start"))
        lx += 252 if len(lab) > 18 else 190
    parts.append(txt(XA, 74, "PER MINUTE vs THE HOUR'S MIDDLE (×)", 11, AMBER, "start", "600"))
    parts.append(txt(XB, 74, "MIDDLE POINTS/MIN (own scale)", 11, GREEN, "start", "600"))
    y_top, y_bot = 106, 106 + 6 * GH + 5 * (GH - BH * 4 - 9)
    y_bot = 106 + 5 * 86 + GH
    for gv in [0, 0.5, 1.0, 1.5]:
        x = XA + WA * gv / 1.6
        parts.append(f'<line x1="{x:.0f}" y1="102" x2="{x:.0f}" y2="{y_bot}" stroke="{GRID}"/>')
    for gv in [0, 10, 20, 30]:
        x = XB + WB * gv / 30.0
        parts.append(f'<line x1="{x:.0f}" y1="102" x2="{x:.0f}" y2="{y_bot}" stroke="{GRID}"/>')
    x1 = XA + WA * 1.0 / 1.6
    parts.append(f'<line x1="{x1:.0f}" y1="102" x2="{x1:.0f}" y2="{y_bot}" stroke="{INK}" stroke-width="1.5" stroke-dasharray="6 4"/>')
    parts.append(txt(x1, 96, "1.0× = middle rate", 10, INK, "middle", halo=True))
    for i, h in enumerate([10, 11, 12, 13, 14, 15]):
        r = _hrow(h)
        gy = 106 + i * 86
        parts.append(txt(56, gy + GH / 2 + 4, f"{h}:00 ET", 11, INK, "start", "600"))
        for j, (_lab, key, col) in enumerate(series):
            v = float(r[key])
            y = gy + j * (BH + 3)
            w = WA * min(v, 1.6) / 1.6
            parts.append(f'<rect x="{XA}" y="{y}" width="{w:.0f}" height="{BH}" fill="{col}" opacity=".9"/>')
            _off = 14 if 0.90 <= v <= 1.10 else 6
            parts.append(txt(XA + w + _off, y + BH - 2, f"{v:.2f}×", 10, col, "start", "600", halo=True))
        mv = float(r["mid_rng"])
        mw = WB * mv / 30.0
        my = gy + GH / 2 - 13
        parts.append(f'<rect x="{XB}" y="{my:.0f}" width="{mw:.0f}" height="26" fill="{GREEN}" opacity=".85"/>')
        parts.append(txt(XB + mw + 6, my + 17, f"{mv:.1f}", 10, GREEN, "start", "600", halo=True))
    for gv in [0, 0.5, 1.0, 1.5]:
        parts.append(txt(XA + WA * gv / 1.6, y_bot + 18, f"{gv:g}", 10, MUTED))
    for gv in [0, 10, 20, 30]:
        parts.append(txt(XB + WB * gv / 30.0, y_bot + 18, gv, 10, MUTED))
    parts.append(txt(XA + WA / 2, y_bot + 36, "Rate per minute vs the hour's middle (×)", 10, MUTED, "middle"))
    parts.append(txt(XB + WB / 2, y_bot + 36, "Middle level (points/min)", 10, MUTED, "middle"))
    parts.append(txt(56, y_bot + 56, "Averages over all 1-min bars (not medians of daily ratios). Middle = minutes 15–44. ET hours start at IST :30 (add 9h 30m summer / 10h 30m winter).", 10, MUTED, "start"))
    parts.append(txt(56, y_bot + 72, "15:00 ET last 5 (15:55–15:59) includes knock-on from the close — the only hour whose last minutes run hot.", 10, MUTED, "start"))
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

f1_1 = float(minute_prof.loc[minute_prof.m == 0, "rng"].iloc[0])
f5r = stats["First 5 min vs middle (10:30–15:00)"]["rng"]
f5v = stats["First 5 min vs middle (10:30–15:00)"]["vol"]
l10_lull = stats["Last 10 min vs pre-close lull (15:00–15:40)"]["rng"]
l15_mid = stats["Last 15 min vs middle"]["rng"]
of5_p = dict(htf_rows)["First 5 min → rest of day same sign"]
l15_p = dict(htf_rows)["Day-to-15:45 sign → last 15 min continues"]
pm = minute_prof.loc[minute_prof.m == 380, "rng"].iloc[0]
argmax_first15_vol = float(np.mean(daily["argmax_vol_bucket"] <= 2))

def stat_table():
    rows = ""
    for label, w, b in comparisons:
        s = stats[label]
        rows += (f"<tr><td><b>{esc(label.replace('pre-close lull', 'quiet stretch'))}</b></td>"
                 f"<td class='num'>{s['vol']['median']:.2f}×</td><td class='num'>{s['vol']['pgt']:.1%}</td>"
                 f"<td class='num'><b>{s['rng']['median']:.2f}×</b></td><td class='num'>{s['rng']['pgt']:.1%}</td>"
                 f"<td class='num'>{s['rng']['lo']:.2f}–{s['rng']['hi']:.2f}</td></tr>")
    return rows


def share_table():
    rows = ""
    for r in share_rows:
        _win_plain = {"F5": "first 5 min", "F15": "first 15 min", "L15": "last 15 min", "L10": "last 10 min"}
        rows += (f"<tr><td><b>{_win_plain[r['window']]}</b> {esc(r['metric'].replace('pts travelled', 'points travelled'))}</td>"
                 f"<td class='num'>{r['mean']*100:.2f}%</td><td class='num'>{r['median']*100:.2f}%</td>"
                 f"<td class='num'>{r['lo']*100:.2f}–{r['hi']*100:.2f}%</td>"
                 f"<td class='num'>{r['uniform']*100:.2f}%</td><td class='num'><b>{r['mult']:.2f}×</b></td></tr>")
    return rows


def htf_table():
    rows = ""
    for label, r in htf_rows:
        verdict = "above 50%" if r["lo"] > 0.5 else ("below 50%" if r["hi"] < 0.5 else "coin flip")
        col = "var(--green)" if verdict == "above 50%" else ("var(--red)" if verdict == "below 50%" else "var(--muted)")
        rows += (f"<tr><td><b>{esc(label)}</b></td><td class='num'>{r['k']}/{r['n']}</td>"
                 f"<td class='num'><b>{r['p']*100:.1f}%</b></td>"
                 f"<td class='num'>{r['lo']*100:.1f}–{r['hi']*100:.1f}%</td>"
                 f"<td style='color:{col};font-family:var(--mono);font-size:11px'>{verdict.upper()}</td></tr>")
    return rows


def _fmt_x(v):
    return f"{v:.2f}×" if v is not None and np.isfinite(v) else "—"


def paired_h_table():
    rows = ""
    for scope in ["full", "core"]:
        for w in ["F1", "F5", "L5", "L1"]:
            for m in ["rng", "vol"]:
                s = paired_h[(scope, w, m)]
                lab = "points" if m == "rng" else "tick volume"
                rows += (f"<tr><td>{scope}</td><td><b>{WIN_PLAIN[w]}</b></td><td>{lab}</td>"
                         f"<td class='num'>{s['n']}</td><td class='num'><b>{s['median']:.2f}×</b></td>"
                         f"<td class='num'>{s['lo']:.2f}–{s['hi']:.2f}</td><td class='num'>{s['pgt']:.1%}</td></tr>")
    return rows


def per_hour_table():
    rows = ""
    for h in [10, 11, 12, 13, 14, 15]:
        r = _hrow(h)
        rows += (f"<tr><td><b>{h}:00 ET</b></td>"
                 f"<td class='num'>{_fmt_x(float(r['first5_vol_x']))}</td><td class='num'><b>{_fmt_x(float(r['first5_rng_x']))}</b></td>"
                 f"<td class='num'>{_fmt_x(float(r['last5_vol_x']))}</td><td class='num'><b>{_fmt_x(float(r['last5_rng_x']))}</b></td>"
                 f"<td class='num'>{float(r['mid_rng']):.1f}</td></tr>")
    return rows


def all24_table():
    rows = ""
    for h in range(24):
        r = _hrow(h)
        mid_s = f"{float(r['mid_rng']):.1f}" if float(r['n_bars']) and np.isfinite(float(r['mid_rng'])) else "—"
        rows += (f"<tr><td><b>{h:02d}:00 ET</b></td><td class='num'>{r['n_dates']}</td>"
                 f"<td class='num'>{mid_s}</td>"
                 f"<td class='num'>{_fmt_x(float(r['first5_rng_x']))}</td><td class='num'>{_fmt_x(float(r['last5_rng_x']))}</td>"
                 f"<td>{esc(str(r['status']).replace('close spillover', 'knock-on from the close'))}</td></tr>")
    return rows


def dst_table():
    rows = ""
    for reg in ["EDT", "EST"]:
        reg_lab = "EDT (summer)" if reg == "EDT" else "EST (winter)"
        for w in ["F5", "L5"]:
            s = dst_within[(reg, w, "rng")]
            rows += (f"<tr><td>{reg_lab}</td><td>{WIN_PLAIN[w]} of each hour · points</td><td class='num'>{s['n']}</td>"
                     f"<td class='num'><b>{s['median']:.2f}×</b></td><td class='num'>{s['lo']:.2f}–{s['hi']:.2f}</td>"
                     f"<td class='num'>{s['pgt']:.1%}</td></tr>")
        s = dst_open[(reg, "F5", "rng")]
        rows += (f"<tr><td>{reg_lab}</td><td>9:30 open: first 5 min · points vs day's middle</td><td class='num'>{s['n']}</td>"
                 f"<td class='num'><b>{s['median']:.2f}×</b></td><td class='num'>—</td><td class='num'>{s['pgt']:.1%}</td></tr>")
    return rows


def ist_table():
    rows = ""
    for lab, edt, est in ist_table_rows:
        rows += f"<tr><td><b>{esc(lab)}</b></td><td class='num'>{esc(edt)} IST</td><td class='num'>{esc(est)} IST</td></tr>"
    return rows


# F1 (first single minute) is not in W: compute its paired ratio vs lunch on the fly
f1a = np.array([rth[(rth.date == d) & (rth.m == 0)]["range1"].mean() for d in sorted(per_day)])
f1b = np.array([per_day[d]["LUNCH"][1] for d in sorted(per_day)])
f1r = f1a / f1b
f1lo, f1hi = med_ci(f1r)
forest_rows = [
    ("first 1 min · points vs lunch", float(np.nanmedian(f1r)), float(f1lo), float(f1hi), AMBER),
    ("first 5 min · points vs middle", f5r["median"], f5r["lo"], f5r["hi"], AMBER),
    ("first 15 min · points vs middle", stats["First 15 min vs middle"]["rng"]["median"],
     stats["First 15 min vs middle"]["rng"]["lo"], stats["First 15 min vs middle"]["rng"]["hi"], AMBER),
    ("first 5 min · volume vs middle", f5v["median"], f5v["lo"], f5v["hi"], BLUE),
    ("last 10 min · points vs quiet stretch", l10_lull["median"], l10_lull["lo"], l10_lull["hi"], RED),
    ("last 10 min · points vs lunch", stats["Last 10 min vs lunch"]["rng"]["median"],
     stats["Last 10 min vs lunch"]["rng"]["lo"], stats["Last 10 min vs lunch"]["rng"]["hi"], RED),
    ("last 15 min · points vs middle", l15_mid["median"], l15_mid["lo"], l15_mid["hi"], RED),
    ("last 15 min · volume vs middle", stats["Last 15 min vs middle"]["vol"]["median"],
     stats["Last 15 min vs middle"]["vol"]["lo"], stats["Last 15 min vs middle"]["vol"]["hi"], BLUE),
]

html = f"""<!doctype html>
<html lang="en"><head><meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>MNQ hourly-candle minutes EDA — first/last minutes of every hour (Dukascopy, {N} days)</title>
<style>{CSS}</style></head><body>
<header class="top"><div class="top-in">
<span class="brand">MNQ <span>hourly-candle minutes</span> EDA</span>
<nav class="nav">
<a href="#highlights">Highlights</a><a href="#hours">H · Hours</a><a href="#shape">A · Shape</a><a href="#edges">B · Edges</a>
<a href="#paired">C · Paired</a><a href="#share">D · Share</a><a href="#htf">F · HTF</a>
<a href="#cond">G · Size</a><a href="#verdict">Verdict</a><a href="#method">Method</a>
</nav><span class="badge">Dukascopy · {N} days</span></div></header>
<main class="page">
<div class="kicker">MNQ (Micro E-mini Nasdaq-100) · Dukascopy proxy · exploratory data analysis</div>
<h1>Do the first and last minutes of every hour move the most?</h1>
<p class="lede">Main question: inside <b>every 1-hour candle</b> (all ET clock hours — full day hours 10–15, core hours
11–14 on their own, and the 24-hour overnight profile), do the <b>first minutes</b> and <b>last minutes</b> move more
than the hour's middle (minutes 15–44, called MID below)? Short answer, averaged over all bars: minute 0 runs
{_moh_x('full','min0','rng'):.2f}× / {_moh_x('core','min0','rng'):.2f}× the middle range (= 39% / 35% higher), and the
first 5 minutes {_moh_x('full','first5','rng'):.2f}× / {_moh_x('core','first5','rng'):.2f}×. Endings are quiet: last
5 minutes (core, each day compared with itself) {paired_h[('core','L5','rng')]['median']:.2f}× and minute 59 (core)
{paired_h[('core','L1','rng')]['median']:.2f}×. The 9:30 open and 16:00 close are <b>boundary cases</b> of the same
pattern (hour 9 is partial, so excluded from the headline; 15:55–15:59 close spike; 18:00 reopen) — §H is the main
test, §§A–G cover the boundaries. Times: ET first, IST alongside, grouped by daylight-saving-aware ET
(<code>America/New_York</code>; §H, Method). We also ask if edge moves point the same way as the bigger picture (the
rest of the hour/day) — shown as chances, not certainties — on <b>{N} complete trading days ({D0} → {D1})</b>.</p>
<div class="badges">
<span class="badge hot">instrument: usatechidxusd (Nasdaq-100 proxy)</span><span class="badge">1-min bars</span>
<span class="badge hot">ALL ET CLOCK HOURS · every 1-hour candle</span><span class="badge">n={N} complete days</span><span class="badge">tick volume ≠ CME contracts</span>
</div>
<div class="callout"><b>How to read times:</b> ET comes first everywhere. IST (India time, Asia/Kolkata, UTC+5:30, no daylight saving) is shown alongside. Add 9h 30m to ET in summer clocks (EDT, UTC−4; 2026 changeover days: Sun 8 Mar and Sun 1 Nov) and 10h 30m in winter clocks (EST, UTC−5): the <b>9:30 ET open = {ist_open_edt} IST (summer) / {ist_open_est} IST (winter)</b>, and the <b>16:00 ET close = {ist_close_edt} IST (summer) / {ist_close_est} IST (winter)</b>. Because the gap ends in :30, ET clock hours starting on the hour start at IST <b>:30</b> (e.g. 10:00 ET = 19:30 IST in summer / 20:30 IST in winter); hours starting at the 9:30 open start at IST <b>:00</b>. Charts averaging summer + winter never get one IST label — the ET axis stays and summer/winter labels are shown separately (§H, Method).</div>

<section id="highlights">
<div class="kpis">
<div class="kpi"><div class="k">Hourly first-5 range</div><div class="v">{hr_f5_rng['median']:.2f}×</div><div class="d">vs the hour's middle · core {hr_f5_rng_core['median']:.2f}× (= +15%)</div></div>
<div class="kpi"><div class="k">Hourly last-5 range</div><div class="v">{hr_l5_rng['median']:.2f}×</div><div class="d">vs the hour's middle · core {hr_l5_rng_core['median']:.2f}× (quiet end)</div></div>
<div class="kpi amber"><div class="k">First 1 min range</div><div class="v">{f1_1:.1f} pts</div><div class="d">average range in the 9:30 minute vs {LUNCH_RNG:.1f} at lunch ({f1_1/LUNCH_RNG:.1f}×)</div></div>
<div class="kpi amber"><div class="k">First 15 min share</div><div class="v">8.34%</div><div class="d">of the day's points travelled in 3.85% of the time (2.17× uniform)</div></div>
<div class="kpi blue"><div class="k">Biggest 5-min bucket</div><div class="v">{argmax_first15_vol:.0%}</div><div class="d">of days have their top-volume 5-min bucket in the first 15 min</div></div>
<div class="kpi"><div class="k">Last 10 min vs quiet stretch</div><div class="v">{l10_lull['median']:.2f}×</div><div class="d">points per minute vs 15:00–15:40 · higher on {l10_lull['pgt']:.0%} of days</div></div>
<div class="kpi green"><div class="k">First-5 continues</div><div class="v">{of5_p['p']:.1%}</div><div class="d">first-5 direction continues into the rest of the day (95% range: {of5_p['lo']:.1%}–{of5_p['hi']:.1%})</div></div>
<div class="kpi red"><div class="k">Last-15 continuation</div><div class="v">{l15_p['p']:.1%}</div><div class="d">last 15 min continues the prior day direction — i.e. close tends to fade the day</div></div>
</div>
<div class="callout"><b>Verdict in one line:</b> every hour starts hot and ends quiet. Minute 0 runs {_moh_x('full','min0','rng'):.2f}× full / {_moh_x('core','min0','rng'):.2f}× core the middle range (= 39% / 35% higher); the first 5 minutes run {_moh_x('full','first5','rng'):.2f}× / {_moh_x('core','first5','rng'):.2f}×, mainly in points (volume only {_moh_x('full','first5','vol'):.2f}× / {_moh_x('core','first5','vol'):.2f}×). The last 5 minutes run <i>below</i> the middle ({hr_l5_rng['median']:.2f}× full / {hr_l5_rng_core['median']:.2f}× core, each day compared with itself; core minute 59: {paired_h[('core','L1','rng')]['median']:.2f}×) — except at boundaries: the 15:59 close ({ph_min59_rng_15:.2f}×) and the 18:00 reopen (first 5: {ph_first5_rng_18:.2f}×). Inside the hour, first 5 minutes → rest is a coin flip ({htf_w_full['first5_rest']['p']:.1%}), and the hour so far → last 5 tends to fade ({htf_w_full['prior55_last5']['p']:.1%} full / {htf_w_core['prior55_last5']['p']:.1%} core). The session edges are the extreme case: the 9:30 open is enormous ({stats['First 5 min vs middle (10:30–15:00)']['rng']['pgt']:.1%} of days) and the close spikes only at <b>15:50–16:00</b>. <a href="#hours">§H · All hourly candles</a> (directly below) is the main test; §§A–G cover the boundaries.</div>
</section>

<h2 id="hours">H · All hourly candles — first/last minutes of every hour</h2>
<div class="panel"><h3>Minute-of-hour profile: hot starts, quiet ends</h3>
<p>Each bar is compared with the middle of its own hour (minutes 15–44, called MID). Averaged over all bars:
minute 0 runs <b>{_moh_x('full','min0','rng'):.2f}×</b> (full hours 10–15) / <b>{_moh_x('core','min0','rng'):.2f}×</b> (core 11–14) the middle range — 39% / 35% higher.
The first 5 minutes run { _moh_x('full','first5','rng'):.2f}× / {_moh_x('core','first5','rng'):.2f}× in points, but only {_moh_x('full','first5','vol'):.2f}× / {_moh_x('core','first5','vol'):.2f}× in volume.
The ends are the opposite: last 5 minutes sit <b>below</b> the middle ({_moh_x('full','last5','rng'):.2f}× full, {_moh_x('core','last5','rng'):.2f}× core), and core minute 59 is the quietest minute at {_moh_x('core','min59','rng'):.2f}×.
You can also see little bumps every 5 minutes (other 5-minute marks run {saw_mult5_rng_x:.2f}× the minutes between them) — the :30 bump is one of those, not a second hourly effect.
Hour 9 is excluded from this headline: it is only 09:30–09:59, and its available “middle” straddles the open (see hour-9 note below).</p>
{minute_of_hour_svg()}
<p class="sub">Averages over all bars (not medians of daily ratios). Panel A includes hour 15, so its last 5 minutes include knock-on from the close (1 of 6 hours). Panel B (core 11–14) is the cleanest read.</p></div>

<div class="panel"><h3>Each hour against itself — per-day paired ratios</h3>
<p>Chart: each day compared with itself. For every day we take its hourly candles (≥58 bars; 247 days; full = ET hours 10–15, core = 11–14), average their rates equally, and divide by the same day's middle rate. Whiskers are 95% CIs — the range we expect the true value to lie in.
Table: the other way of calculating it — pool all bars within each day first (full needs all six hours ≥58 bars, so <b>240 days</b>; core 247 days). Both ways agree to ~0.01–0.02×, so hot starts / quiet ends are not an artefact of either.</p>
{forest_svg(forest_h_rows, xmax=1.6)}
<table><tr><th>hours</th><th>minutes</th><th>measure</th><th class="num">days</th><th class="num">median ×middle</th><th class="num">95% CI</th><th class="num">days above middle</th></tr>
{paired_h_table()}</table>
<p class="sub">Typical-hour read (one value per hourly candle, CIs clustered by day in <code>data/per_candle_cluster_stats.csv</code>): first-5 points median {pc_full[('F5','rng')]['median']:.2f}× full / {pc_core[('F5','rng')]['median']:.2f}× core, but last-5 points median {pc_full[('L5','rng')]['median']:.2f}× / {pc_core[('L5','rng')]['median']:.2f}× — the same pattern hour by hour, not just day by day.</p></div>

<div class="panel"><h3>By ET hour: every RTH hour starts hot; only 15:00 ends hot</h3>
<p>First 5 minutes beat the middle in <b>every</b> full hour 10–15 ({ph_first5_rng_lo:.2f}×–{ph_first5_rng_hi:.2f}×, averaged over all bars). Last 5 minutes are below the middle in hours 10–14 and spike only at 15:00 ({ph_last5_rng_15:.2f}×; minute 59: {_hrow(15)['min59_rng_x']:.2f}×) — that is knock-on from the 16:00 close, not a normal hour-end effect. The middle itself gets quieter through the day ({_hrow(10)['mid_rng']:.1f} points/min at 10:00 ET → {_hrow(14)['mid_rng']:.1f} at 14:00), so compare ratios within an hour and levels (right panel) across hours.</p>
{per_hour_svg()}
<table><tr><th>ET hour</th><th class="num">first-5 volume ×middle</th><th class="num">first-5 points ×middle</th><th class="num">last-5 volume ×middle</th><th class="num">last-5 points ×middle</th><th class="num">middle (points/min)</th></tr>
{per_hour_table()}</table>
<p class="sub"><b>Hour 9 (partial, reported separately):</b> day hours start at 09:30, so hour 9 has no clock-hour first 5 minutes and no clean middle (minutes 30–44 <i>are</i> the open decay). Its open first 5 (09:30–09:34) averages {h9_open_f5_rng:.1f} points/min vs {h9_late_rng:.1f} at 09:45–09:59 ({h9_open_f5_rng/h9_late_rng:.2f}×) — that is the open effect already documented, not a clock-hour effect. Adding hour 9's available middle minutes to the full-hour headline would bias the first-5 points ratio by {h9_bias_rng_pct:.1f}% ({_incl_f5_rng:.3f}× vs {_excl_f5_rng:.3f}×), so hour 9 is excluded from every headline above.</p></div>

<div class="panel"><h3>Within-hour direction: starts do not continue; endings fade</h3>
<p>Does the start predict the rest of the same hour? No. First 1 minute → rest of the hour goes the same way {htf_w_full['first1_rest']['p']:.1%} (full) / {htf_w_core['first1_rest']['p']:.1%} (core); first 5 minutes → rest: {htf_w_full['first5_rest']['p']:.1%} / {htf_w_core['first5_rest']['p']:.1%}. That is a coin flip (50%) — a hot start tells you nothing about the direction of the rest of its hour.
Do the last minutes continue the hour, or fade it? They fade. Hour so far → last 5 minutes agrees only {htf_w_full['prior55_last5']['p']:.1%} / {htf_w_core['prior55_last5']['p']:.1%}, and hour so far → last 1 minute {htf_w_full['prior59_last1']['p']:.1%} / {htf_w_core['prior59_last1']['p']:.1%} — every 95% CI sits fully below 50%, so last minutes tend to move <i>against</i> what came before.
Bigger first/last moves do not change this: split into thirds by size (small/mid/large moves), continuation is flat (first-5 thirds: {tert_w_first5[0]['p']:.1%} / {tert_w_first5[1]['p']:.1%} / {tert_w_first5[2]['p']:.1%}; last-5 thirds: {tert_w_last5[0]['p']:.1%} / {tert_w_last5[1]['p']:.1%} / {tert_w_last5[2]['p']:.1%}).
One trap to ignore: first 5 minutes vs the full hour agrees {htf_w_full['first5_full_overlap']['p']:.1%} (full) / {htf_w_core['first5_full_overlap']['p']:.1%} (core) — but the full hour <i>contains</i> those 5 minutes, so that is arithmetic, not prediction.</p>
{prob_svg(htf_within_chart_rows)}
<p class="sub"><b>Range travelled is not net travel:</b> the first 5 minutes' net move (in points, sign ignored) beats the average middle 5-minute block in only {abs_full['p_first_gt']:.1%} of full hourly candles ({abs_core['p_first_gt']:.1%} core; average {abs_full['first5_mean']:.1f} points vs {abs_full['midavg_mean']:.1f} for a middle block; typical difference {abs_full['first5_diff_median']:+.1f} points). So the hot start is mostly <i>back-and-forth range</i>, not travel in one direction. Last 5 minutes beat their middle block in only {abs_full['p_last_gt']:.1%} / {abs_core['p_last_gt']:.1%} of candles.</p></div>

<div class="panel"><h3>All 24 ET hours: the hot-start pattern repeats overnight</h3>
<p>Same pattern overnight. On the 247 dates used here, the first 5 minutes beat the middle in every overnight hour with enough bars to judge (“eligible” below), except 08:00 — its middle contains the 8:30 ET data-release minute. Last 5 minutes stay below the middle almost everywhere. So hot starts / quiet ends are a property of the clock hour in this feed, not just the cash session.
Boundary cases are labelled, not hidden: 18:00 is the reopen after the daily break (first 5: {ph_first5_rng_18:.2f}× the middle), 15:00 last 5 is knock-on from the close (above), 17:00 ET has no bars at all (daily break) and 16:00 ET exists only at :00–:14. Hours 18–23 rest on 197 Mon–Thu evenings in this date set (Fridays end at 16:14 ET; Sunday-evening reopen bars sit outside the 247 ET dates) — the day count is printed per row.</p>
<table><tr><th>ET hour</th><th class="num">days seen</th><th class="num">middle (points/min)</th><th class="num">first-5 points ×middle</th><th class="num">last-5 points ×middle</th><th>status</th></tr>
{all24_table()}</table></div>

<div class="panel"><h3>DST split and IST mapping: ET-anchored bucketing is mandatory</h3>
<p>Summer/winter clocks split by the <code>America/New_York</code> UTC offset for each ET date (zoneinfo; technical term: regime): <b>summer (EDT) {n_edt} days / winter (EST) {n_est} days</b>. The hot-start effect holds in both: first 5 minutes of each hour (per-day medians: summer {dst_within[('EDT','F5','rng')]['median']:.2f}× / winter {dst_within[('EST','F5','rng')]['median']:.2f}× the middle; last 5 below the middle in both). The 9:30 open effect also holds in both (first 5 vs the day's middle: summer {dst_open[('EDT','F5','rng')]['median']:.2f}× / winter {dst_open[('EST','F5','rng')]['median']:.2f}×).
Why bucket by ET clock, never by a fixed UTC offset? A fixed offset puts every window 60 minutes wrong in one half of the year. If we had used a fixed UTC offset instead: fixed −4h on winter days collapses the open first-5 median to {cf_est_f5_rng:.2f}× (<i>reversed</i> — the shifted “middle” now contains the true open), and fixed −5h on summer days dilutes it to {cf_edt_f5_rng:.2f}×, with the close window landing in the no-bars break.</p>
<table><tr><th>clocks</th><th>test (points)</th><th class="num">days</th><th class="num">median</th><th class="num">95% CI</th><th class="num">days above middle</th></tr>
{dst_table()}</table>
<p>Same ET times in IST, both clock settings side by side (converted with zoneinfo, Asia/Kolkata; “next day” always means the next IST calendar day):</p>
<table><tr><th>ET time</th><th class="num">IST — summer clocks (EDT)</th><th class="num">IST — winter clocks (EST)</th></tr>
{ist_table()}</table>
<p class="sub">ET clock hours start at IST :30 in summer and winter alike; hours starting at the 9:30 open start at IST :00. IST midnight falls mid-session (00:00 IST is 14:30 ET in summer / 13:30 ET in winter on the ET date), so label bars by ET date first, IST date-time second — never group by IST calendar date alone.</p></div>

<h2 id="shape">A · Day shape: points and volume by minute</h2>
<div class="panel"><h3>Average activity in each 5-minute bucket (247 days, averaged over all bars)</h3>
<p>Points per minute fall steadily from the open to lunch, then rise into the close.
Tick volume shows the same U-shape, only much shallower — Dukascopy tick volume understates how concentrated exchange volume is at the edges.
§H above tested the same first/last-minutes pattern inside every hour; this is the day-shape context for that hourly test.</p>
{profile_svg()}</div>

<h2 id="edges">B · The edges, minute by minute</h2>
<div class="panel"><h3>Left: the open decays. Right: the close re-accelerates at 15:50.</h3>
<p>The 9:30 minute averages <b>{f1_1:.1f} points</b> of range. By minute 14 it is still 31.1 points — double the lunch average (green dashed line).
At the close the spike is not spread over the last 15 minutes: it starts sharply at <b>15:50 ({pm:.1f} points)</b>, in the final 10 minutes when close-related orders arrive.</p>
{edge_svg()}</div>

<h2 id="paired">C · Each day against itself</h2>
<div class="panel"><h3>Edge minutes vs baseline, day by day</h3>
<p>For every day, measure points/minute and volume/minute in the edge window and in the baseline, divide one by the other, then take the middle value (median) over {N} days.
95% CI = the range we expect the true value to lie in (we resample days many times to get it). If that range sits fully above 1.0, the edge minutes are busier on most days — not just on a few news days.</p>
{forest_svg(forest_rows)}
<table><tr><th>comparison</th><th class="num">volume: median ×baseline</th><th class="num">days with higher volume</th><th class="num">points: median ×baseline</th><th class="num">days with higher points</th><th class="num">points 95% CI</th></tr>
{stat_table()}</table>
<p class="sub">Baselines: <b>middle</b> = 10:30–15:00 ET · <b>lunch</b> = 12:00–14:00 · <b>quiet stretch (lull)</b> = 15:00–15:40. The open effects are overwhelming (p &lt; 1e−39, Wilcoxon signed-rank test). Treat close-vs-middle as no effect (p ≈ 0.8 for volume).</p></div>

<h2 id="share">D · How much happens in the edge minutes?</h2>
<div class="panel"><h3>How much of the day happens in the edge minutes?</h3>
<p>If activity were spread evenly, 15 minutes would hold 15/390 = 3.85% of everything (this even split is called “uniform” below). The first 15 minutes hold
<b>8.34% of all points travelled</b> (2.17× the even share) and 5.27% of tick volume (1.37×). The last 15 minutes hold almost exactly their even share — their spike only shows against the quiet stretch before them (panel C).</p>
{share_svg()}
<table><tr><th>window · measure</th><th class="num">average share</th><th class="num">median share</th><th class="num">95% CI</th><th class="num">even share (uniform)</th><th class="num">× even share</th></tr>
{share_table()}</table></div>
<div class="panel"><h3>Where does each day's single biggest 5-minute bucket sit?</h3>
<p>On <b>{argmax_first15_vol:.1%}</b> of days the highest-volume 5-minute bucket is in the first 15 minutes (even guess: 3 of 78 buckets = 3.8%).
In the last 15 minutes it happens on &lt;1% of days. The day is not symmetric — it is <b>front-loaded</b> (most action early).</p>
{argmax_svg()}</div>

<h2 id="htf">F · Does the edge move continue? (the bigger picture)</h2>
<div class="callout red"><b>The overlap trap:</b> “first-15 direction matches day direction” scores {dict(htf_rows)['First 15 min vs full-day sign (overlaps — arithmetic)']['p']:.1%}
— but the first 15 minutes are <i>inside</i> the day's move, so most of that is arithmetic, not prediction.
The honest tests below compare a move with what comes <b>after</b> it (no overlap). 50% = coin flip.</div>
<div class="panel"><h3>Chance the rest of the day goes the same way as the edge move</h3>
{prob_svg(htf_rows)}
<table><tr><th>test</th><th class="num">days agreeing</th><th class="num">chance</th><th class="num">95% CI</th><th>reading</th></tr>
{htf_table()}</table>
<p class="sub">Reading: only the <b>first 5 minutes</b> clearly continue ({of5_p['p']:.1%}, 95% CI excludes 50%).
By 15 minutes it is a coin flip (51.4%). The last 15 minutes <i>fade</i> the day's earlier direction (continuation {l15_p['p']:.1%}).
Direction before the open (premarket, previous day) does not predict the open ({dict(htf_rows)['Premarket 8:30–9:30 sign → first 15 min']['p']:.1%} / {dict(htf_rows)['Previous day sign → first 15 min']['p']:.1%}).</p></div>

<h2 id="cond">G · Does move size change the odds?</h2>
<div class="panel"><h3>Big opening moves continue more; big closing moves fade more</h3>
<p>Split each move into thirds by size (small / mid / large moves; technical name: tertiles). A <b>small</b> first-15 move (average {tert_open[0]['mean_abs_pts']:.0f} points) is followed by the same direction only
{tert_open[0]['p']:.1%} of the time — small opens tend to reverse. A <b>large</b> one (average {tert_open[2]['mean_abs_pts']:.0f} points) continues
{tert_open[2]['p']:.1%}. At the close it flips: the largest last-15 moves continue the day only {tert_close[2]['p']:.1%} of the time.</p>
{tertile_svg()}
<p class="sub">95% CIs are wide here (about 82 days per third). Treat this as an odds update, not a rule: even “large open continues” is about 3-in-5, not 4-in-5.</p></div>
<div class="panel"><h3>Each dot is one day: opening push vs what followed</h3>
<p>Green circles = the rest of the day went the same way as the first 15 minutes; red triangles = opposite. There is no clean diagonal — how big the open was does not tell you the rest of the day (rank correlation ≈ +0.01, effectively none).</p>
{scatter_svg()}</div>

<h2 id="verdict">Verdict — how to use these probabilities</h2>
<div class="panel"><ul>
<li><b>Every hourly candle (§H): hot starts, quiet/fading endings.</b> First minutes run hot in <i>every</i> ET clock hour — first 5 minutes {hr_f5_rng['median']:.2f}× that hour's middle (full hours 10–15; core 11–14: {hr_f5_rng_core['median']:.2f}×; minute 0: {_moh_x('full','min0','rng'):.2f}× / {_moh_x('core','min0','rng'):.2f}×), overnight included. Last 5 minutes run <i>below</i> the middle ({hr_l5_rng['median']:.2f}× full, {hr_l5_rng_core['median']:.2f}× core; core minute 59: {_moh_x('core','min59','rng'):.2f}×) — except at boundaries (15:59 close {ph_min59_rng_15:.2f}× in hour 15; 18:00 reopen first 5: {ph_first5_rng_18:.2f}×). Inside the hour, first 5 → rest is a coin flip ({htf_w_full['first5_rest']['p']:.1%} full, flat by move size), and hour-so-far → last 5 fades ({htf_w_full['prior55_last5']['p']:.1%} full / {htf_w_core['prior55_last5']['p']:.1%} core, CIs below 50%). It is mostly range travelled, not net travel: first-5 net move beats a middle block in only {abs_full['p_first_gt']:.1%} of hours. Hour 9 is left out of these headlines (partial hour; bias {h9_bias_rng_pct:.1f}% if included).</li>
<li><b>Session boundaries are the extreme case — the open is where the day starts fastest.</b> First 5 min: {f5r['median']:.2f}× the middle points/min on {f5r['pgt']:.1%} of days; first 1 min ≈ {f1_1/LUNCH_RNG:.1f}× lunch. Any sizing/risk model that assumes even activity all day will be wrong by 2–4× in the first minutes.</li>
<li><b>Close minutes spike against the quiet stretch, not against the whole day.</b> Last 10 min = {l10_lull['median']:.2f}× the 15:00–15:40 points/min, but only ~1.0× the broad middle. The window to watch is 15:50–16:00, not the whole last hour.</li>
<li><b>The bigger picture rarely confirms the open.</b> After the first 5 minutes, continuation is ≈ 51–52% — a coin flip in {N} days. The ~65% full-day agreement is arithmetic overlap, not predictive power.</li>
<li><b>Move size nudges the odds, modestly.</b> Large opening pushes continue ~59% of the time vs ~40% for small ones; large closing moves fade the day ~64% of the time. Use these to update your base rates — do not trade them as signals without costs, slippage and out-of-sample tests.</li>
<li><b>Times: ET first, IST alongside for summer and winter clocks.</b> 09:30 ET open = {ist_open_edt} IST (summer) / {ist_open_est} IST (winter); 16:00 ET close = {ist_close_edt} IST (summer) / {ist_close_est} IST (winter), next IST day both times. Grouping by ET clock (<code>America/New_York</code>; summer {n_edt} days / winter {n_est} days) holds in both settings. If we had used a fixed UTC offset instead, the open effect reverses in one setting ({cf_est_f5_rng:.2f}× on winter days). ET clock hours start at IST :30; 9:30-started hours start at IST :00.</li>
</ul></div>

<h2 id="method">Method &amp; data sources</h2>
<div class="panel"><ul>
<li><b>Source:</b> Dukascopy 1-minute bid bars for <code>usatechidxusd</code> (US 100 Tech Index CFD — closest Dukascopy stand-in for CME MNQ; Dukascopy does not list the CME contract itself), 14 Dec 2025 → 14 Dec 2026 UTC, via dukascopy-node.</li>
<li><b>Session:</b> Mon–Fri 09:30–16:00 <code>America/New_York</code> (daylight-saving aware), 390 bars/day. Days with &lt;380 bars (holidays, short sessions) dropped: 257 weekdays → <b>{N} complete days</b>, {D0} → {D1}.</li>
<li><b>Volume warning:</b> Dukascopy “volume” counts tick activity in its own units — it is <i>not</i> CME contracts traded. Compare ratios (× baseline); absolute levels are not MNQ contract counts. Points travelled are real index points and carry over to MNQ 1:1 (before contract differences).</li>
<li><b>Measures:</b> points per minute = average 1-min (high−low); volume per minute = average tick volume; signed move = close minus open over the window. Ratios pair each day/hour with itself (technical term: paired), summarised by the median with 95% CIs from resampling days (2,000 resamples; seed 42). Chances use Wilson 95% CIs, tested against 50%.</li>
<li><b>Bigger-picture tests never overlap.</b> Each edge move is compared only with what comes after it — except the one row labelled “overlaps — arithmetic”.</li>
<li><b>Hourly tests (§H):</b> an hourly candle is one ET clock hour (HH:00–HH:59 <code>America/New_York</code>), kept only with ≥58 bars (full ET 10–15: 1,475 candles; core 11–14: 987; same {N} ET dates). Middle (MID) = minutes 15–44 of the same hour; first/last windows are minute-of-hour segments (F1/F3/F5/L1/L3/L5). Results are averaged three ways: over all bars, each day against itself (seed 42, 2,000 resamples; the full-hours version needs all six hours ≥58 bars, so 240 days; core 247 days), and per hourly candle with day-clustered CIs (seed 7, 1,000 resamples). <b>Hour 9 is excluded from every headline</b> — it is only 09:30–09:59, so its available middle straddles the open; including it biases the first-5 points ratio by {h9_bias_rng_pct:.1f}%. See §H for its separate numbers. The 24-hour table uses the same 247 ET dates: 17 ET has no bars, 16 ET only :00–:14 (daily break 16:15–18:00 ET), and 18–23 ET rest on 197 Mon–Thu evenings. Day counts are printed per hour; nothing is filled in.</li>
<li><b>Clocks (daylight saving) and IST:</b> every bar is converted UTC → <code>America/New_York</code> (zoneinfo). Summer/winter setting (technical term: regime — EDT UTC−4, {n_edt} days / EST UTC−5, {n_est} days) comes from the zoneinfo UTC offset at noon ET. Never use a fixed UTC offset (see §H: doing so reverses the open effect in one setting). ET is first throughout. IST (<code>Asia/Kolkata</code>, UTC+5:30, no daylight saving) is dual-labelled per setting via zoneinfo (add 9h 30m in summer, 10h 30m in winter), never a single label averaged over both settings: 09:30 ET = {ist_open_edt} IST (summer) / {ist_open_est} IST (winter), and 16:00 ET = {ist_close_edt} IST (summer) / {ist_close_est} IST (winter), next IST day. ET clock hours start at IST :30; hours starting at the 9:30 open start at IST :00. Charts keep the ET axis.</li>
<li><b>Not a trading test:</b> no costs, slippage, or out-of-sample validation. Many comparisons were made. The open effect (p&lt;1e−39) survives any correction; the bigger-picture effects (p≈0.003–0.05) are suggestive only.</li>
<li><b>Reproduce:</b> run <code>build_mnq_open_close_eda.py</code> in this folder to rebuild this page from the raw CSV. Tables are in <code>data/</code>: bucket profile, per-day moves, minute profile, window and bigger-picture stats, plus §H files (<code>minute_of_hour_profile.csv</code>, <code>hourly_candle_stats.csv</code>, <code>within_hour_per_day_paired.csv</code>, <code>within_hour_forest.csv</code>, <code>per_candle_cluster_stats.csv</code>, <code>htf_within_probabilities.csv</code>, <code>within_hour_tertiles.csv</code>, <code>dst_split_within.csv</code>, <code>abs_block_moves.csv</code>, <code>hour9_partial.csv</code>).</li>
<li><b>Look:</b> colours/panels/type adapted from <code>reports/sensex_2026-12-09/recorder-replay.html</code>. Charts are static inline SVG (D3-gallery forms: area profile, dot-and-whisker CI plots) — no JS, no external files.</li>
</ul></div>

<p class="foot">MNQ hourly-candle minutes EDA · Dukascopy usatechidxusd 1-min · {N} complete days {D0}→{D1} · Descriptive statistics only — not investment advice. Generated by build_mnq_open_close_eda.py.</p>
</main></body></html>
"""

(ROOT / "MNQ_open_close_EDA.html").write_text(html, encoding="utf-8")
data_dir = ROOT / "data"
data_dir.mkdir(exist_ok=True)
for src, name in [(BUCKET_SRC, "bucket_profile_5m.csv"), (DAILY_SRC, "daily_with_moves.csv")]:
    if src.resolve() != (data_dir / name).resolve():
        shutil.copyfile(src, data_dir / name)
minute_prof.assign(bucket5=lambda d: d.m // 5).to_csv(data_dir / "minute_profile_1m.csv", index=False)
pd.DataFrame(share_rows).to_csv(data_dir / "share_vs_uniform.csv", index=False)
pd.DataFrame([dict(test=k, **v) for k, v in htf_rows]).to_csv(data_dir / "htf_probabilities.csv", index=False)
pd.DataFrame(tert_open + tert_close).to_csv(data_dir / "conditional_tertiles.csv", index=False)
moh_prof.to_csv(data_dir / "minute_of_hour_profile.csv", index=False)
hourly_stats.to_csv(data_dir / "hourly_candle_stats.csv", index=False)
pd.DataFrame(paired_h_rows).to_csv(data_dir / "within_hour_per_day_paired.csv", index=False)
pd.DataFrame(forest_h_data).to_csv(data_dir / "within_hour_forest.csv", index=False)
pd.DataFrame(per_candle_rows).to_csv(data_dir / "per_candle_cluster_stats.csv", index=False)
pd.DataFrame(htf_within_data).to_csv(data_dir / "htf_within_probabilities.csv", index=False)
pd.DataFrame(within_tert_rows).to_csv(data_dir / "within_hour_tertiles.csv", index=False)
pd.DataFrame(dst_rows).to_csv(data_dir / "dst_split_within.csv", index=False)
pd.DataFrame(abs_rows).to_csv(data_dir / "abs_block_moves.csv", index=False)
pd.DataFrame(hour9_rows).to_csv(data_dir / "hour9_partial.csv", index=False)
print(f"Wrote {ROOT/'MNQ_open_close_EDA.html'} ({len(html)/1024:.0f} KB), days={N}, F1={f1_1:.1f}pts, OF5cont={of5_p['p']:.3f}")
