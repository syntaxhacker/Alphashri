"""Analyse NIFTY/SENSEX intraday activity proxies.

Index bars from Yahoo carry no volume (Volume == 0, verified in
fetch_yf_indices.py), so activity is measured with honest price-based
proxies: bar range (high-low), body (|close-open|), bar-to-bar absolute move
and realized volatility. Outputs analysis.json for the report builder.
"""
import json
import math
import os

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, "data")
FUTURES_PKL = "/workspaces/Alphashri/stock-screener-ui/reports/NIFTY_OPEN_CLOSE_EDA/data/futures_1m.pkl"

SESSION_START = 9 * 60 + 15   # 09:15 IST
SESSION_END = 15 * 60 + 30    # 15:30 IST

SERIES = {
    ("NIFTY", "5m"): "nsei_5m.pkl",
    ("NIFTY", "1h"): "nsei_1h.pkl",
    ("SENSEX", "5m"): "bsesn_5m.pkl",
    ("SENSEX", "1h"): "bsesn_1h.pkl",
}

out = {"series": {}, "futures_corr": {}, "coverage": json.load(open(os.path.join(DATA, "coverage.json")))}


def load(path):
    df = pd.read_pickle(path).copy()
    df.index = pd.to_datetime(df.index)
    if df.index.tz is None:
        df.index = df.index.tz_localize("Asia/Kolkata")
    else:
        df.index = df.index.tz_convert("Asia/Kolkata")
    df = df[~df.index.duplicated(keep="first")].sort_index()
    return df


def session_only(df):
    m = df.index.hour * 60 + df.index.minute
    return df[(m >= SESSION_START) & (m <= SESSION_END - 1)]


def enrich(df):
    d = df.copy()
    d["date"] = d.index.date
    d["mod"] = d.index.hour * 60 + d.index.minute
    d["range"] = (d["High"] - d["Low"]).clip(lower=0)
    d["body"] = (d["Close"] - d["Open"]).abs()
    d["bar_min"] = d.groupby("date")["mod"].diff().fillna(0)
    # first bar of a day has no previous close: use open as reference
    prev_close = d["Close"].shift(1)
    same_day = d["date"].eq(pd.Series(d["date"]).shift(1).values)
    ref = np.where(same_day, prev_close, d["Open"])
    d["absmove"] = (d["Close"] - ref).abs()
    d["ret"] = np.log(d["Close"] / ref)
    bar_minutes = 5 if int(d["mod"].diff().dropna().mode()[0]) == 5 else 60
    d["bar_minutes"] = bar_minutes
    d["ret_norm"] = d["ret"] / math.sqrt(bar_minutes)  # per sqrt-minute
    # stale (zero-range) bars are missing data, not zero activity
    d["live"] = d["range"] > 0
    return d


def concentration(slot_mean, target, gap=5):
    """Rank slots by activity; return minutes needed, share-carrying windows."""
    s = pd.Series(slot_mean).sort_values(ascending=False)
    total = s.sum()
    cum = s.cumsum() / total
    k = int((cum < target).sum()) + 1
    chosen = sorted(s.index[:k])
    # contiguous clock runs
    runs = []
    start = prev = chosen[0]
    for m in chosen[1:]:
        if m - prev <= gap:
            prev = m
        else:
            runs.append((start, prev))
            start = prev = m
    runs.append((start, prev))
    share_runs = []
    for a, b in runs:
        sl = [m for m in chosen if a <= m <= b]
        share_runs.append({"start": int(a), "end": int(b), "share": float(s.loc[sl].sum() / total)})
    return {"minutes_needed": k, "n_slots": int(len(s)), "runs": share_runs, "cum_curve": [float(x) for x in cum.values],
            "sorted_slots": [int(x) for x in s.index], "sorted_vals": [float(x) for x in s.values]}


def hhmm(m):
    return f"{m // 60:02d}:{m % 60:02d}"


for (name, interval), fname in SERIES.items():
    df = session_only(load(os.path.join(DATA, fname)))
    d = enrich(df)
    d["wd"] = pd.to_datetime(pd.Series(list(d["date"]))).dt.day_of_week.values
    d["month"] = pd.to_datetime(pd.Series(list(d["date"]))).dt.month.values
    d["ym"] = pd.to_datetime(pd.Series(list(d["date"]))).dt.to_period("M").astype(str).values
    key = f"{name}_{interval}"
    rec = {
        "name": name,
        "interval": interval,
        "bars": int(len(d)),
        "sessions": int(d["date"].nunique()),
        "first": str(d.index[0]),
        "last": str(d.index[-1]),
        "volume_all_zero": bool((d["Volume"] == 0).all()),
        "median_range": float(d["range"].median()),
        "median_body": float(d["body"].median()),
        "avg_daily_rv_pct": float(d.groupby("date")["ret"].apply(lambda r: math.sqrt((r ** 2).sum())).mean() * 100),
    }

    # per-minute-of-day profile (medians over live, non-stale bars)
    live = d[d["live"]]
    prof = live.groupby("mod").agg(
        n=("range", "size"),
        med_range=("range", "median"),
        mean_range=("range", "mean"),
        med_body=("body", "median"),
        med_absmove=("absmove", "median"),
        rms_ret_bps_sqrtmin=("ret_norm", lambda x: float(np.sqrt(np.mean((x * 1e4) ** 2)))),
    )
    prof["zero_frac"] = d.groupby("mod")["live"].apply(lambda x: float(1 - x.mean()))
    prof = prof.reset_index()
    rec["profile"] = prof.round(4).to_dict(orient="records")
    rec["stale_bar_frac"] = float(1 - d["live"].mean())

    # concentration by ranked slot activity: median range per sqrt(minute),
    # 3-slot smoothing for 5m bars to stop ties fragmenting the windows.
    mods = sorted(d["mod"].unique())
    dur = pd.Series({m: (mods[i + 1] - m if i + 1 < len(mods) else SESSION_END - m)
                     for i, m in enumerate(mods)})
    slot_act = (live.groupby("mod")["range"].median() / np.sqrt(dur)).sort_index()
    if interval == "5m":
        slot_act = slot_act.rolling(3, center=True, min_periods=1).mean()
    gap = 5 if interval == "5m" else 60
    rec["conc_range_50"] = concentration(slot_act, 0.50, gap)
    rec["conc_range_80"] = concentration(slot_act, 0.80, gap)
    rec["conc_metric"] = "median range / sqrt(bar minutes)" + (" (3-slot smoothed)" if interval == "5m" else "")
    # time-ordered cumulative share (for the S-curve)
    ordered = slot_act / slot_act.sum()
    rec["cum_ordered"] = [float(x) for x in ordered.cumsum().values]
    rec["slots"] = [int(m) for m in ordered.index]
    rec["top_slots"] = [{"mod": int(m), "med_range": float(live[live["mod"] == m]["range"].median()),
                        "share": float(ordered.loc[m])}
                       for m in slot_act.sort_values(ascending=False).index[:10]]

    # open / close ramp (share of summed daily range)
    day_tot = d.groupby("date")["range"].sum()
    shares = {}
    windows = ([("first15", 0, 15), ("first30", 0, 30), ("first60", 0, 60),
                ("last15", 360, 375), ("last30", 345, 375), ("last60", 315, 375)]
               if interval == "5m" else
               [("first60", 0, 60), ("last15", 360, 375)])
    for label, lo, hi in windows:
        m = (d["mod"] - SESSION_START) % 375
        sel = (m >= lo) & (m < hi)
        shares[label] = {
            "share": float(d[sel].groupby("date")["range"].sum().sum() / day_tot.sum()),
            "uniform": (hi - lo) / 375,
        }
    rec["ramp"] = shares

    # weekday split: median daily range
    wd = d.groupby(["date", "wd"])["range"].sum().reset_index()
    rec["weekday"] = [
        {"wd": int(k), "n": int(g["range"].size), "median_daily_range": float(g["range"].median()),
         "mean_daily_range": float(g["range"].mean())}
        for k, g in wd.groupby("wd")
    ]

    # monthly / seasonal: median daily range by calendar month
    mon = d.groupby(["date", "month"])["range"].sum().reset_index()
    rec["seasonal_month"] = [
        {"month": int(k), "n": int(g["range"].size), "median_daily_range": float(g["range"].median())}
        for k, g in mon.groupby("month")
    ]
    ym = d.groupby(["date", "ym"])["range"].sum().reset_index()
    rec["monthly_ts"] = [
        {"ym": str(k), "n": int(g["range"].size), "median_daily_range": float(g["range"].median())}
        for k, g in ym.groupby("ym")
    ]

    # crossed views for the heatmap (30-min bucket x weekday) and weekday profiles
    base = float(live["range"].median())
    rec["heat_base"] = base
    b30 = ((live["mod"] - SESSION_START) // 30).astype(int)
    hm = live.assign(b30=b30).groupby(["b30", "wd"])["range"]
    rec["heat_30xwd"] = [
        {"b": int(b), "wd": int(w), "median_range": float(v), "rel": float(v / base), "n": int(hm.size().loc[(b, w)])}
        for (b, w), v in hm.median().items()
    ]
    wp = live.groupby(["mod", "wd"])["range"].median()
    wn = live.groupby(["mod", "wd"])["range"].size()
    rec["wd_profile"] = [
        {"mod": int(m), "wd": int(w), "med_range": float(v), "rel": float(v / base), "n": int(wn.loc[(m, w)])}
        for (m, w), v in wp.items()
    ]
    out["series"][key] = rec

# ---------------- cross-check against real NIFTY futures volume ----------------
fut = pd.read_pickle(FUTURES_PKL).copy()
fut.index = pd.to_datetime(fut.index).tz_convert("Asia/Kolkata")
fut = session_only(fut)
fut["date"] = fut.index.date
fut["mod"] = fut.index.hour * 60 + fut.index.minute
fut_vol = fut["volume"]

out["futures"] = {
    "rows": int(len(fut)),
    "sessions": int(fut["date"].nunique()),
    "first": str(fut.index[0]),
    "last": str(fut.index[-1]),
    "volume_sum": float(fut_vol.sum()),
}


def shape_corr(index_df, bucket_min):
    """Correlate minute-of-day shape of index proxy vs futures volume on overlapping days."""
    # futures volume into buckets
    f = fut.copy()
    f["bucket"] = (f["mod"] - SESSION_START) // bucket_min
    fvol = f.groupby(["date", "bucket"])["volume"].mean().reset_index()
    idx = index_df.copy()
    idx["bucket"] = (idx["mod"] - SESSION_START) // bucket_min
    days = sorted(set(idx["date"]) & set(fvol["date"]))
    idx = idx[idx["date"].isin(days)]
    res = {"overlap_days": int(len(days)), "bucket_min": bucket_min,
           "first_day": str(min(days)), "last_day": str(max(days))}
    for proxy in ("range", "body", "absmove"):
        p = idx.groupby(["date", "bucket"])[proxy].mean().reset_index()
        m = p.merge(fvol, on=["date", "bucket"], how="inner")
        shape_p = m.groupby("bucket")[proxy].mean()
        shape_v = m.groupby("bucket")["volume"].mean()
        pooled_p = m[proxy]
        pooled_v = m["volume"]
        res[proxy] = {
            "n_buckets": int(len(shape_p)),
            "pearson_shape": float(shape_p.corr(shape_v)),
            "spearman_shape": float(shape_p.corr(shape_v, method="spearman")),
            "pearson_pooled": float(pooled_p.corr(pooled_v)),
            "pearson_pooled_log": float(np.log1p(pooled_p).corr(np.log1p(pooled_v))),
            "pearson_within_day": float(
                (m[proxy] - m.groupby("date")[proxy].transform("mean")).corr(
                    m["volume"] - m.groupby("date")["volume"].transform("mean"))
            ),
            "shape_proxy": [float(x) for x in shape_p.values],
            "shape_volume": [float(x) for x in shape_v.values],
        }
    # day-level totals
    day_p = idx.groupby("date")["range"].sum()
    day_v = f.groupby("date")["volume"].sum()
    common = day_p.index.intersection(day_v.index)
    res["day_totals"] = {"n": int(len(common)),
                         "pearson": float(day_p.loc[common].corr(day_v.loc[common])),
                         "spearman": float(day_p.loc[common].corr(day_v.loc[common], method="spearman"))}
    return res


for (name, interval), fname in SERIES.items():
    df = enrich(session_only(load(os.path.join(DATA, fname))))
    b = 5 if interval == "5m" else 60
    out["futures_corr"][f"{name}_{interval}"] = shape_corr(df, b)

with open(os.path.join(DATA, "analysis.json"), "w") as fh:
    json.dump(out, fh, indent=1)

# quick console summary
print("series:")
for k, r in out["series"].items():
    c50 = r["conc_range_50"]
    c80 = r["conc_range_80"]
    run50 = ", ".join(f"{hhmm(x['start'])}-{hhmm(x['end'])} {x['share']*100:.0f}%" for x in c50["runs"])
    run80 = ", ".join(f"{hhmm(x['start'])}-{hhmm(x['end'])} {x['share']*100:.0f}%" for x in c80["runs"])
    print(f"  {k}: bars={r['bars']} sessions={r['sessions']} vol0={r['volume_all_zero']} RV/day={r['avg_daily_rv_pct']:.2f}%")
    print(f"    50% after {c50['minutes_needed']}/{c50['n_slots']} slots: {run50}")
    print(f"    80% after {c80['minutes_needed']}/{c80['n_slots']} slots: {run80}")
    ramp = r["ramp"]
    if "first30" in ramp:
        print("    ramp first30={:.1%} (uniform {:.1%}) last30={:.1%} last60={:.1%}".format(
            ramp["first30"]["share"], ramp["first30"]["uniform"], ramp["last30"]["share"], ramp["last60"]["share"]))
    else:
        print("    ramp first60={:.1%} last15={:.1%} (uniform last15 {:.1%})".format(
            ramp["first60"]["share"], ramp["last15"]["share"], ramp["last15"]["uniform"]))
print("futures:", out["futures"])
for k, r in out["futures_corr"].items():
    print(f"  {k}: overlap {r['overlap_days']}d  range: pearson(shape)={r['range']['pearson_shape']:.3f} "
          f"spearman(shape)={r['range']['spearman_shape']:.3f} pooled={r['range']['pearson_pooled']:.3f} "
          f"| body shape={r['body']['pearson_shape']:.3f} | absmove shape={r['absmove']['pearson_shape']:.3f} "
          f"| day totals r={r['day_totals']['pearson']:.3f} (n={r['day_totals']['n']})")
