#!/usr/bin/env python3
"""Parse the real Alphashri Market-recordings JSONL releases into aggregates.

Input:  /tmp/opencode/recordings/data/<YYYY-MM-DD>/<kind>/<date>.jsonl
        (extracted from recordings-YYYY-MM GitHub releases)
Output: /workspaces/volume-research/data/recorder_analysis.json

Streaming, tolerant of malformed lines. No data is modified in place.
"""
from __future__ import annotations

import json
import math
import os
import statistics
import sys
from collections import Counter, defaultdict
from datetime import datetime

DATA = "/tmp/opencode/recordings/data"
OUT = "/workspaces/volume-research/data/recorder_analysis.json"
YF_5M = "/workspaces/volume-research/data/nsei_5m.pkl"
YF_1H = "/workspaces/volume-research/data/nsei_1h.pkl"

SESS_START, SESS_END = 555, 930  # 09:15 .. 15:30 IST in minute-of-day
MINUTES = list(range(SESS_START, SESS_END + 1))
BIN5 = [m for m in MINUTES if m % 5 == 0]


def mod(ts: str) -> int | None:
    """Minute-of-day IST from an ISO timestamp with offset."""
    try:
        dt = datetime.fromisoformat(ts)
    except Exception:
        return None
    return dt.hour * 60 + dt.minute


def read_jsonl(path):
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except Exception:
                yield None
                continue
            yield obj if isinstance(obj, dict) else None


def load_day(day: str):
    root = os.path.join(DATA, day)
    out: dict = {"date": day}
    # --- NIFTY spot ticks -------------------------------------------------
    ticks_path = os.path.join(root, "nifty_ticks", f"{day}.jsonl")
    tick_min = Counter()
    tick_move = defaultdict(float)
    tick_rng = {}
    prev_spot = None
    n_ticks = 0
    if os.path.exists(ticks_path):
        for o in read_jsonl(ticks_path):
            if not o:
                continue
            m = mod(o.get("t", ""))
            spot = o.get("spot")
            if m is None or not isinstance(spot, (int, float)):
                continue
            if SESS_START <= m <= SESS_END:
                tick_min[m] += 1
                n_ticks += 1
                lo, hi = tick_rng.get(m, (spot, spot))
                tick_rng[m] = (min(lo, spot), max(hi, spot))
                if prev_spot is not None:
                    tick_move[m] += abs(spot - prev_spot)
                prev_spot = spot
    if n_ticks:
        out["ticks"] = {
            "total": n_ticks,
            "minutes": {str(m): c for m, c in sorted(tick_min.items())},
            "abs_move": {str(m): round(v, 3) for m, v in sorted(tick_move.items())},
            "range": {str(m): round(hi - lo, 3) for m, (lo, hi) in sorted(tick_rng.items())},
            "first": min(tick_min), "last": max(tick_min),
        }

    # --- NIFTY option tape (underlying + OI/vol) --------------------------
    tape_path = os.path.join(root, "nifty_tape", f"{day}.jsonl")
    tape_min = Counter()
    tape_spot = {}
    tape_cumvol = {}
    tape_vol_act = Counter()
    tape_oi_act = Counter()
    prev_vol = prev_oi = None
    if os.path.exists(tape_path):
        for o in read_jsonl(tape_path):
            if not o:
                continue
            m = mod(o.get("t", ""))
            if m is None or not (SESS_START <= m <= SESS_END):
                continue
            tape_min[m] += 1
            if isinstance(o.get("spot"), (int, float)):
                tape_spot[m] = o["spot"]
            cv = o.get("ce_vol"), o.get("pe_vol")
            if all(isinstance(v, (int, float)) for v in cv):
                cum = cv[0] + cv[1]
                if prev_vol is not None:
                    tape_vol_act[m] += max(0, cum - prev_vol)
                prev_vol = cum
                tape_cumvol[m] = cum
            oo = o.get("ce_oi"), o.get("pe_oi")
            if all(isinstance(v, (int, float)) for v in oo):
                cum = oo[0] + oo[1]
                if prev_oi is not None:
                    tape_oi_act[m] += max(0, cum - prev_oi)
                prev_oi = cum
    if tape_min:
        out["tape"] = {
            "lines": sum(tape_min.values()),
            "minutes": {str(m): c for m, c in sorted(tape_min.items())},
            "spot": {str(m): v for m, v in sorted(tape_spot.items())},
            "vol_activity": {str(m): v for m, v in sorted(tape_vol_act.items())},
            "oi_activity": {str(m): v for m, v in sorted(tape_oi_act.items())},
            "ce_pe_vol_last": tape_cumvol[max(tape_cumvol)] if tape_cumvol else None,
        }

    # --- SENSEX option tape ----------------------------------------------
    sx_path = os.path.join(root, "options_tape", "SENSEX", f"{day}.jsonl")
    sx_min = Counter()
    sx_spot = {}
    sx_vol = {}
    sx_vol_act = Counter()
    sx_oi_act = Counter()
    prev_vol = prev_oi = None
    if os.path.exists(sx_path):
        for o in read_jsonl(sx_path):
            if not o:
                continue
            m = mod(o.get("t", ""))
            if m is None or not (SESS_START <= m <= SESS_END):
                continue
            sx_min[m] += 1
            if isinstance(o.get("spot"), (int, float)):
                sx_spot[m] = o["spot"]
            cv = o.get("ce_vol"), o.get("pe_vol")
            if all(isinstance(v, (int, float)) for v in cv):
                cum = cv[0] + cv[1]
                if prev_vol is not None:
                    sx_vol_act[m] += max(0, cum - prev_vol)
                prev_vol = cum
                sx_vol[m] = cum
            oo = o.get("ce_oi"), o.get("pe_oi")
            if all(isinstance(v, (int, float)) for v in oo):
                cum = oo[0] + oo[1]
                if prev_oi is not None:
                    sx_oi_act[m] += max(0, cum - prev_oi)
                prev_oi = cum
    if sx_min:
        out["sensex_options"] = {
            "lines": sum(sx_min.values()),
            "minutes": {str(m): c for m, c in sorted(sx_min.items())},
            "spot": {str(m): v for m, v in sorted(sx_spot.items())},
            "vol_activity": {str(m): v for m, v in sorted(sx_vol_act.items())},
            "oi_activity": {str(m): v for m, v in sorted(sx_oi_act.items())},
            "ce_pe_vol_last": sx_vol[max(sx_vol)] if sx_vol else None,
        }

    # --- NIFTY futures (volume is per minute) ----------------------------
    fut_path = os.path.join(root, "nifty_futures", f"{day}.jsonl")
    fut_min = Counter()
    fut_keys = set()
    fut_expiry = Counter()
    if os.path.exists(fut_path):
        for o in read_jsonl(fut_path):
            if not o:
                continue
            m = mod(o.get("t", ""))
            if m is None or not (SESS_START <= m <= SESS_END):
                continue
            v = o.get("volume")
            if isinstance(v, (int, float)):
                fut_min[m] += v
            if o.get("instrument_key"):
                fut_keys.add(o["instrument_key"])
            if o.get("expiry"):
                fut_expiry[o["expiry"]] += 1
    if fut_min:
        out["nifty_futures"] = {
            "volume": sum(fut_min.values()),
            "minutes": {str(m): v for m, v in sorted(fut_min.items())},
            "instrument_keys": sorted(fut_keys),
            "expiry": fut_expiry.most_common(1)[0][0],
        }

    # --- SENSEX futures ---------------------------------------------------
    sfut_path = os.path.join(root, "sensex_futures", f"{day}.jsonl")
    sfut_min = Counter()
    if os.path.exists(sfut_path):
        for o in read_jsonl(sfut_path):
            if not o:
                continue
            m = mod(o.get("t", ""))
            if m is None or not (SESS_START <= m <= SESS_END):
                continue
            v = o.get("volume")
            if isinstance(v, (int, float)):
                sfut_min[m] += v
    if sfut_min:
        out["sensex_futures"] = {
            "volume": sum(sfut_min.values()),
            "minutes": {str(m): v for m, v in sorted(sfut_min.items())},
        }

    # --- underlying day OHLC from the best available spot series ---------
    spot_series = out.get("ticks", {}).get("range") and None
    src = None
    if "ticks" in out:
        spots = [o for o in out["ticks"].get("minutes")]
        src = "ticks"
    elif "tape" in out and out["tape"].get("spot"):
        src = "tape"
    if src:
        key = "ticks" if src == "ticks" else "tape"
        vals = []
        if key == "ticks":
            # reconstruct first/last per minute from range data is lossy; use tape spot if present
            if out.get("tape", {}).get("spot"):
                vals = list(out["tape"]["spot"].values())
                src = "tape"
        if not vals:
            vals = list(out[key].get("spot", {}).values())
        if vals:
            out["spot_day"] = {
                "source": src,
                "open": vals[0],
                "close": vals[-1],
                "high": max(vals),
                "low": min(vals),
                "points_travelled": round(sum(abs(b - a) for a, b in zip(vals, vals[1:])), 2),
            }
    return out


def share_profile(days, kind, field="minutes"):
    """Average-day minute share: mean over days of (minute value / day total)."""
    prof = defaultdict(list)
    for d in days:
        rec = d.get(kind)
        if not rec:
            continue
        series = rec.get(field) or {}
        total = sum(series.values())
        if not total:
            continue
        for m in MINUTES:
            prof[m].append(series.get(str(m), 0) / total)
    return {m: statistics.fmean(v) for m, v in sorted(prof.items()) if v}


def agg_profile(days, kind, field="minutes"):
    prof = defaultdict(list)
    for d in days:
        rec = d.get(kind)
        if not rec:
            continue
        series = rec.get(field) or {}
        for m in MINUTES:
            prof[m].append(series.get(str(m), 0))
    out = {}
    for m, v in sorted(prof.items()):
        out[m] = {
            "n": len(v),
            "median": statistics.median(v),
            "mean": round(statistics.fmean(v), 3),
            "p25": statistics.quantiles(v, n=4)[0] if len(v) >= 4 else min(v),
            "p75": statistics.quantiles(v, n=4)[2] if len(v) >= 4 else max(v),
        }
    return out


def windows_from_share(share, levels=(0.5, 0.8)):
    total = sum(share.values())
    out = {}
    run = 0.0
    idx = sorted(share)
    targets = {lvl: None for lvl in levels}
    for m in idx:
        run += share[m]
        for lvl in levels:
            if targets[lvl] is None and run >= lvl * total:
                targets[lvl] = m
    for lvl, m in targets.items():
        out[f"p{int(lvl*100)}"] = None if m is None else f"{m//60:02d}:{m%60:02d}"
    return out


def per_day_windows(days, kind, level=0.5, field="minutes"):
    vals = []
    for d in days:
        rec = d.get(kind)
        if not rec:
            continue
        series = rec.get(field) or {}
        total = sum(series.values())
        if not total:
            continue
        run = 0
        for m in sorted(int(k) for k in series):
            run += series[str(m)]
            if run >= level * total:
                vals.append(m)
                break
    return {"n": len(vals), "median_min": statistics.median(vals) if vals else None}


def pearson(a, b):
    n = len(a)
    if n < 3:
        return None
    ma, mb = sum(a) / n, sum(b) / n
    va = sum((x - ma) ** 2 for x in a)
    vb = sum((x - mb) ** 2 for x in b)
    if va <= 0 or vb <= 0:
        return None
    return sum((x - ma) * (y - mb) for x, y in zip(a, b)) / math.sqrt(va * vb)


def spearman(a, b):
    def ranks(v):
        order = sorted(range(len(v)), key=lambda i: v[i])
        r = [0.0] * len(v)
        i = 0
        while i < len(order):
            j = i
            while j + 1 < len(order) and v[order[j + 1]] == v[order[i]]:
                j += 1
            avg = (i + j) / 2 + 1
            for k in range(i, j + 1):
                r[order[k]] = avg
            i = j + 1
        return r
    return pearson(ranks(a), ranks(b))


def main():
    days = []
    for d in sorted(os.listdir(DATA)):
        if len(d) == 10 and d[4] == "-" and os.path.isdir(os.path.join(DATA, d)):
            rec = load_day(d)
            if len(rec) > 1:
                rec["month"] = d[:7]
                rec["weekday"] = datetime.fromisoformat(d).weekday()
                days.append(rec)

    tick_days = [d for d in days if "ticks" in d]
    tape_days = [d for d in days if "tape" in d]
    sx_days = [d for d in days if "sensex_options" in d]
    fut_days = [d for d in days if "nifty_futures" in d]
    sfut_days = [d for d in days if "sensex_futures" in d]

    result = {
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "session": {"start": "09:15", "end": "15:30", "minutes": len(MINUTES)},
        "counts": {
            "days_total": len(days),
            "days_tape": len(tape_days),
            "days_ticks": len(tick_days),
            "days_sensex_options": len(sx_days),
            "days_nifty_futures": len(fut_days),
            "days_sensex_futures": len(sfut_days),
            "first_tape": tape_days[0]["date"] if tape_days else None,
            "last_tape": tape_days[-1]["date"] if tape_days else None,
            "first_ticks": tick_days[0]["date"] if tick_days else None,
            "first_sensex_options": sx_days[0]["date"] if sx_days else None,
            "first_nifty_futures": fut_days[0]["date"] if fut_days else None,
        },
        "coverage_days": [
            {
                "date": d["date"], "month": d["month"], "weekday": d["weekday"],
                "ticks": d.get("ticks", {}).get("total"),
                "tape": d.get("tape", {}).get("lines"),
                "sensex_options": d.get("sensex_options", {}).get("lines"),
                "nifty_futures_vol": d.get("nifty_futures", {}).get("volume"),
                "sensex_futures_vol": d.get("sensex_futures", {}).get("volume"),
                "ticks_first": d.get("ticks", {}).get("first"),
                "ticks_last": d.get("ticks", {}).get("last"),
                "spot": d.get("spot_day"),
            }
            for d in days
        ],
        "daily": {
            "dates": [d["date"] for d in days],
            "ticks": [d.get("ticks", {}).get("total") for d in days],
            "tape": [d.get("tape", {}).get("lines") for d in days],
            "sensex_options": [d.get("sensex_options", {}).get("lines") for d in days],
            "nifty_futures_vol": [d.get("nifty_futures", {}).get("volume") for d in days],
            "nifty_close": [d.get("spot_day", {}).get("close") for d in days],
            "nifty_range": [None if not d.get("spot_day") else round(d["spot_day"]["high"] - d["spot_day"]["low"], 2) for d in days],
            "nifty_travelled": [d.get("spot_day", {}).get("points_travelled") for d in days],
            "sensex_close": [d.get("sensex_options", {}).get("spot") and list(d["sensex_options"]["spot"].values())[-1] for d in days],
            "sensex_range": [
                None if not d.get("sensex_options", {}).get("spot") else
                round(max(d["sensex_options"]["spot"].values()) - min(d["sensex_options"]["spot"].values()), 2)
                for d in days],
            "sensex_travelled": [
                None if not d.get("sensex_options", {}).get("spot") else
                round(sum(abs(b - a) for a, b in zip(list(d["sensex_options"]["spot"].values()), list(d["sensex_options"]["spot"].values())[1:])), 2)
                for d in days],
        },
        "profiles": {
            "ticks_median": agg_profile(tick_days, "ticks"),
            "ticks_move_median": agg_profile(tick_days, "ticks", "abs_move"),
            "tape_median": agg_profile(tape_days, "tape"),
            "tape_vol_median": agg_profile(tape_days, "tape", "vol_activity"),
            "sensex_options_median": agg_profile(sx_days, "sensex_options"),
            "sensex_vol_median": agg_profile(sx_days, "sensex_options", "vol_activity"),
            "sensex_oi_median": agg_profile(sx_days, "sensex_options", "oi_activity"),
            "nifty_futures_median": agg_profile(fut_days, "nifty_futures"),
        },
        "shares": {
            "ticks": {str(m): round(v, 6) for m, v in share_profile(tick_days, "ticks").items()},
            "ticks_move": {str(m): round(v, 6) for m, v in share_profile(tick_days, "ticks", "abs_move").items()},
            "tape": {str(m): round(v, 6) for m, v in share_profile(tape_days, "tape").items()},
            "tape_vol": {str(m): round(v, 6) for m, v in share_profile(tape_days, "tape", "vol_activity").items()},
            "sensex_options": {str(m): round(v, 6) for m, v in share_profile(sx_days, "sensex_options").items()},
            "sensex_vol": {str(m): round(v, 6) for m, v in share_profile(sx_days, "sensex_options", "vol_activity").items()},
            "sensex_oi": {str(m): round(v, 6) for m, v in share_profile(sx_days, "sensex_options", "oi_activity").items()},
            "nifty_futures": {str(m): round(v, 6) for m, v in share_profile(fut_days, "nifty_futures").items()},
        },
        "windows": {},
    }

    window_inputs = {
        "ticks": (tick_days, "ticks", "minutes"),
        "ticks_move": (tick_days, "ticks", "abs_move"),
        "tape": (tape_days, "tape", "minutes"),
        "tape_vol": (tape_days, "tape", "vol_activity"),
        "sensex_options": (sx_days, "sensex_options", "minutes"),
        "sensex_vol": (sx_days, "sensex_options", "vol_activity"),
        "sensex_oi": (sx_days, "sensex_options", "oi_activity"),
        "nifty_futures": (fut_days, "nifty_futures", "minutes"),
    }
    for name, (subset, kind, field) in window_inputs.items():
        share = {int(k): v for k, v in result["shares"][name].items()}
        result["windows"][name] = {
            "share": windows_from_share(share),
            "p50_day_median": per_day_windows(subset, kind, 0.5, field),
            "p80_day_median": per_day_windows(subset, kind, 0.8, field),
        }

    # ---- weekday small multiples (share, median per weekday) -------------
    def weekday_share(subset_days, kind, field):
        weekday = {}
        for wd in range(5):
            subset = [d for d in subset_days if d["weekday"] == wd]
            if not subset:
                continue
            prof = defaultdict(list)
            for d in subset:
                series = d[kind].get(field) or {}
                total = sum(series.values())
                if not total:
                    continue
                for m in MINUTES:
                    prof[m].append(series.get(str(m), 0) / total)
            weekday[wd] = {str(m): round(statistics.median(v), 6) for m, v in sorted(prof.items())}
        return weekday

    result["weekday_ticks_share_median"] = weekday_share(tick_days, "ticks", "minutes")
    result["weekday_futures_share_median"] = weekday_share(fut_days, "nifty_futures", "minutes")
    result["weekday_sensex_oi_share_median"] = weekday_share(sx_days, "sensex_options", "oi_activity")

    # ---- month comparison ------------------------------------------------
    months = {}
    for mo in sorted({d["month"] for d in days}):
        tsub = [d for d in tick_days if d["month"] == mo]
        psub = [d for d in tape_days if d["month"] == mo]
        ssub = [d for d in sx_days if d["month"] == mo]
        fsub = [d for d in fut_days if d["month"] == mo]
        months[mo] = {
            "days": len([d for d in days if d["month"] == mo]),
            "days_ticks": len(tsub), "days_tape": len(psub),
            "days_sensex_options": len(ssub), "days_nifty_futures": len(fsub),
            "median_ticks_per_day": statistics.median([d["ticks"]["total"] for d in tsub]) if tsub else None,
            "median_tape_lines_per_day": statistics.median([d["tape"]["lines"] for d in psub]) if psub else None,
            "ticks_share": {str(m): round(v, 6) for m, v in share_profile(tsub, "ticks").items()},
            "tape_share": {str(m): round(v, 6) for m, v in share_profile(psub, "tape").items()},
            "sensex_options_share": {str(m): round(v, 6) for m, v in share_profile(ssub, "sensex_options").items()},
            "nifty_futures_share": {str(m): round(v, 6) for m, v in share_profile(fsub, "nifty_futures").items()},
        }
    result["months"] = months

    # ---- 5-minute binned real profiles + yfinance proxy correlation ------
    def bin5_share(days_, kind):
        prof = defaultdict(list)
        for d in days_:
            rec = d.get(kind)
            if not rec:
                continue
            total = sum(rec["minutes"].values())
            bins = Counter()
            for m, c in rec["minutes"].items():
                bins[(int(m) // 5) * 5] += c
            for b in BIN5:
                prof[b].append(bins.get(b, 0) / total)
        return {b: statistics.fmean(v) for b, v in sorted(prof.items()) if v}

    def bin5_series(days_, kind, field):
        prof = defaultdict(list)
        for d in days_:
            rec = d.get(kind)
            if not rec:
                continue
            series = rec.get(field) or {}
            total = sum(series.values())
            if not total:
                continue
            bins = Counter()
            for m, c in series.items():
                bins[(int(m) // 5) * 5] += c
            for b in BIN5:
                prof[b].append(bins.get(b, 0) / total)
        return {b: statistics.fmean(v) for b, v in sorted(prof.items()) if v}

    real_bin5 = bin5_share(tick_days, "ticks")
    real_bin5_move = bin5_series(tick_days, "ticks", "abs_move")
    real_bin5_tape = bin5_share(tape_days, "tape")

    yf = None
    try:
        import pandas as pd
        df = pd.read_pickle(YF_5M)
        df = df[["Open", "High", "Low", "Close"]].dropna()
        df["date"] = df.index.strftime("%Y-%m-%d")
        df["bin"] = df.index.hour * 60 + df.index.minute
        rec_dates = {d["date"] for d in tick_days}
        fut_dates_pre = {d["date"] for d in fut_days}
        df_fut = df[df["date"].isin(fut_dates_pre)].copy()
        df_fut["range"] = df_fut["High"] - df_fut["Low"]
        fut_proxy = df_fut.groupby("bin")["range"].mean()
        df = df[df["date"].isin(rec_dates)]
        df["range"] = df["High"] - df["Low"]
        df["body"] = (df["Close"] - df["Open"]).abs()
        by_bin = df.groupby("bin")[["range", "body"]].mean()
        proxy_range = {int(b): float(r["range"]) for b, r in by_bin.iterrows()}
        proxy_body = {int(b): float(r["body"]) for b, r in by_bin.iterrows()}
        common = [b for b in BIN5 if b in proxy_range and b in real_bin5]
        daily = df.groupby("date")[["range", "body"]].sum()
        tick_by_date = {d["date"]: d["ticks"]["total"] for d in tick_days}
        move_by_date = {d["date"]: sum(d["ticks"]["abs_move"].values()) for d in tick_days}
        common_dates = [dt for dt in daily.index if dt in tick_by_date]
        yf = {
            "days_overlap": len(common_dates),
            "bins": len(common),
            "corr_range_vs_ticks_pearson": pearson([proxy_range[b] for b in common], [real_bin5[b] for b in common]),
            "corr_range_vs_ticks_spearman": spearman([proxy_range[b] for b in common], [real_bin5[b] for b in common]),
            "corr_range_vs_ticks_move_pearson": pearson([proxy_range[b] for b in common], [real_bin5_move[b] for b in common]),
            "corr_range_vs_ticks_move_spearman": spearman([proxy_range[b] for b in common], [real_bin5_move[b] for b in common]),
            "corr_body_vs_ticks_pearson": pearson([proxy_body[b] for b in common], [real_bin5[b] for b in common]),
            "corr_range_vs_tape_pearson": pearson(
                [proxy_range[b] for b in common if b in real_bin5_tape],
                [real_bin5_tape[b] for b in common if b in real_bin5_tape]),
            "daily_corr_range_vs_ticks_pearson": pearson(
                [float(daily.loc[dt, "range"]) for dt in common_dates],
                [tick_by_date[dt] for dt in common_dates]),
            "daily_corr_range_vs_ticks_spearman": spearman(
                [float(daily.loc[dt, "range"]) for dt in common_dates],
                [tick_by_date[dt] for dt in common_dates]),
            "daily_corr_range_vs_ticks_move_pearson": pearson(
                [float(daily.loc[dt, "range"]) for dt in common_dates],
                [move_by_date[dt] for dt in common_dates]),
            "daily_corr_range_vs_ticks_move_spearman": spearman(
                [float(daily.loc[dt, "range"]) for dt in common_dates],
                [move_by_date[dt] for dt in common_dates]),
            "proxy_share_bin5": {str(b): round(proxy_range[b] / sum(proxy_range.values()), 6) for b in sorted(proxy_range)},
            "proxy_share_bin5_futures_days": {str(int(b)): round(float(v) / float(fut_proxy.sum()), 6) for b, v in fut_proxy.items()},
            "proxy_windows": windows_from_share({b: proxy_range[b] for b in proxy_range}),
        }
    except Exception as exc:  # pragma: no cover - environment dependent
        yf = {"error": f"{type(exc).__name__}: {exc}"}
    result["yfinance_5m_proxy"] = yf

    # ---- futures vs ticks on overlapping days ----------------------------
    fut_dates = {d["date"] for d in fut_days}
    tick_overlap = [d for d in tick_days if d["date"] in fut_dates]
    if tick_overlap:
        tshare = share_profile(tick_overlap, "ticks")
        fshare = share_profile(tick_overlap, "nifty_futures")
        sshare = share_profile([d for d in sx_days if d["date"] in fut_dates], "sensex_options")
        sfshare = share_profile([d for d in sfut_days if d["date"] in fut_dates], "sensex_futures")
        common = [m for m in MINUTES if m in tshare and m in fshare]
        daily_pairs = [(d["ticks"]["total"], d["nifty_futures"]["volume"]) for d in tick_overlap]
        proxy_fut_corr = proxy_fut_corr_ex = None
        yfd = (result.get("yfinance_5m_proxy") or {}).get("proxy_share_bin5_futures_days")
        if yfd:
            yfsh = {int(k): v for k, v in yfd.items()}
            fb = {b: sum(fshare.get(m, 0) for m in range(b, b + 5)) for b in BIN5}
            cb = [b for b in fb if b in yfsh]
            proxy_fut_corr = pearson([yfsh[b] for b in cb], [fb[b] for b in cb])
            cb2 = [b for b in cb if b >= 570]
            proxy_fut_corr_ex = pearson([yfsh[b] for b in cb2], [fb[b] for b in cb2])
        result["futures_vs_ticks"] = {
            "days": len(tick_overlap),
            "corr_minute_pearson": pearson([tshare[m] for m in common], [fshare[m] for m in common]),
            "corr_minute_spearman": spearman([tshare[m] for m in common], [fshare[m] for m in common]),
            "corr_daily_pearson": pearson([a for a, _ in daily_pairs], [b for _, b in daily_pairs]),
            "corr_daily_spearman": spearman([a for a, _ in daily_pairs], [b for _, b in daily_pairs]),
            "futures_windows": windows_from_share({m: fshare[m] for m in fshare}),
            "sensex_options_windows": windows_from_share({m: sshare[m] for m in sshare}) if sshare else None,
            "sensex_futures_windows": windows_from_share({m: sfshare[m] for m in sfshare}) if sfshare else None,
            "corr_sensex_options_vs_futures_pearson": pearson(
                [sshare[m] for m in MINUTES if m in sshare and m in sfshare],
                [sfshare[m] for m in MINUTES if m in sshare and m in sfshare]) if sshare and sfshare else None,
            "corr_proxy_vs_futures_bin5_pearson": proxy_fut_corr,
            "corr_proxy_vs_futures_bin5_ex_open15_pearson": proxy_fut_corr_ex,
            "daily": [{"date": d["date"], "ticks": d["ticks"]["total"],
                       "futures_volume": d["nifty_futures"]["volume"]} for d in tick_overlap],
        }
    result["bin5"] = {
        "ticks_share": {str(b): round(v, 6) for b, v in real_bin5.items()},
        "tape_share": {str(b): round(v, 6) for b, v in real_bin5_tape.items()},
    }

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w") as fh:
        json.dump(result, fh, indent=1)
    print(f"wrote {OUT} ({os.path.getsize(OUT)/1e6:.2f} MB)")
    print(json.dumps(result["counts"], indent=1))
    print(json.dumps(result["windows"], indent=1))
    print(json.dumps({k: v for k, v in (result.get("futures_vs_ticks") or {}).items() if not isinstance(v, list)}, indent=1))
    if yf and "error" not in yf:
        print(json.dumps({k: v for k, v in yf.items() if not isinstance(v, dict)}, indent=1))


if __name__ == "__main__":
    main()
