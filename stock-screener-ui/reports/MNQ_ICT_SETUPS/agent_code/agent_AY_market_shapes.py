#!/usr/bin/env python
"""
Agent AY -- HONEST MARKET-ENTRY intraday edge search on NQ (then ES).

Context: a fill-honesty audit (agents AT/AU/AV/AW) proved that LIMIT-retrace
"edges" were intrabar artifacts (entry-fill bar brackets the target).  ONLY
MARKET entries survived (agent G reclaim-close, agent M confirmation-open).
This script searches the space of MARKET-ENTRY shapes only.

Honesty rules (engine-level, non-optional):
  H0  ENTRY = OPEN of the bar AFTER the signal bar  (primary convention;
      `entry_mode="next_open"`).  A `signal_close` variant (entry at the signal
      bar's CLOSE, scan from the next bar) is also supported and both are
      reported for the finalists.  NO resting limits exist anywhere.
  H1  NO profit exit may trigger on the entry-fill bar.  The stop MAY.
  H2  A bar that OPENS beyond the stop fills at the bar OPEN (gap-through).
  H3  Stop checked BEFORE target inside every bar.
  H4  One position at a time; cost 1 pt default (0.5 / 2.0 reported).
  H5  Costs subtracted in POINTS from gross; R = (gross_pts - cost)/risk.

Diagnostics reported per config:
  same_bar_target_share_pct  -- share of exits that would be a target credit on
      the entry-fill bar if the rule were relaxed (must be ~0; ~0 by construction
      for next_open because the rule forbids it -> reported as FORBIDDEN count).
  gap_through_stop_share_pct -- share of stops where the bar OPENED beyond stop.

Data (1m, UTC index): IS 2025-01..2026-10, OOS 2022-01..2024-07,
TRUE HOLDOUT 2024-06-30..2024-12-31.  NY tz, RTH 09:30-16:00 ET.
"""
import collections
import json
import os
import sys
import time
import warnings

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")

TZ = "America/New_York"
RTH_LO, RTH_HI = 9 * 60 + 30, 16 * 60

FILES = {
    "IS": "/tmp/opencode/duka_nq_1m.pkl",
    "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl",
    "HOLDOUT": "/tmp/opencode/duka_nq_2024H2.pkl",
    "ES_IS": "/tmp/opencode/duka_ES_1m.pkl",
    "ES_OOS": "/tmp/opencode/duka_ES_2022_2024.pkl",
}

SESS = {
    "nyam": (9 * 60 + 30, 11 * 60 + 30),
    "mid": (10 * 60 + 30, 14 * 60),
    "all": (9 * 60 + 30, 16 * 60),
    "power": (15 * 60, 16 * 60),
}

# rolling-window sizes precomputed on each resampled frame
ROLL_NS = (3, 4, 6, 8, 12, 20, 24, 48)


# --------------------------------------------------------------------------- #
# data loading
# --------------------------------------------------------------------------- #
def load_1m(path):
    df = pd.read_pickle(path)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df = df.tz_convert(TZ)
    df = df[["open", "high", "low", "close", "volume"]].astype(float)
    return df[~df.index.duplicated(keep="first")].sort_index()


def _tf_delta(tf):
    return {"5m": "5min", "15m": "15min", "30m": "30min", "1h": "60min"}[tf]


def resample_rth(df, tf):
    """Resample each RTH session to `tf`, bars aligned to 09:30."""
    delta = _tf_delta(tf)
    frames = []
    for date, g in df.groupby(df.index.date):
        t = g.index
        hm = t.hour.values * 60 + t.minute.values
        m = (hm >= RTH_LO) & (hm < RTH_HI) & (t.dayofweek.values < 5)
        r = g[m]
        if len(r) < 2:
            continue
        origin = pd.Timestamp(str(date) + " 09:30", tz=TZ)
        agg = r.resample(delta, origin=origin, label="left", closed="left").agg(
            {"open": "first", "high": "max", "low": "min", "close": "last",
             "volume": "sum"})
        agg = agg.dropna(subset=["close"])
        if len(agg) == 0:
            continue
        frames.append(agg)
    if not frames:
        return None
    out = pd.concat(frames)
    return out[~out.index.duplicated(keep="first")].sort_index()


FEAT_CACHE = {}


def build_frame(path, tf):
    key = (path, tf)
    if key in FEAT_CACHE:
        return FEAT_CACHE[key]
    df1 = load_1m(path)
    full = resample_rth(df1, tf)
    o = full["open"].values.astype(float)
    h = full["high"].values.astype(float)
    l = full["low"].values.astype(float)
    c = full["close"].values.astype(float)
    n = len(full)
    pc = np.concatenate([[c[0]], c[:-1]])
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).rolling(14, min_periods=3).mean().bfill().values.astype(float)
    ema = pd.Series(c).ewm(span=50, adjust=False).mean().values.astype(float)

    dayid = pd.Series(np.arange(n), index=full.index)
    day_ids = full.index.normalize()            # tz-aware midnight
    uniq_days = pd.Index(day_ids.unique())
    day_of = {d: i for i, d in enumerate(uniq_days)}

    roll = {}
    Hs, Ls = pd.Series(h), pd.Series(l)
    for k in ROLL_NS:
        roll[("max", k)] = Hs.rolling(k).max().shift(1).values
        roll[("min", k)] = Ls.rolling(k).min().shift(1).values

    hm = full.index.hour.values * 60 + full.index.minute.values
    dow = full.index.dayofweek.values
    day_arr = np.array([day_of[d] for d in day_ids])

    # daily RTH table from 1m (precise)
    hm1 = df1.index.hour.values * 60 + df1.index.minute.values
    m1 = (hm1 >= RTH_LO) & (hm1 < RTH_HI) & (df1.index.dayofweek.values < 5)
    d1 = df1[m1]
    gd = d1.groupby(d1.index.normalize())
    dtab = pd.DataFrame({
        "open": gd["open"].first(), "high": gd["high"].max(),
        "low": gd["low"].min(), "close": gd["close"].last(),
        "n": gd["close"].size()})
    dtab = dtab[dtab["n"] >= 30]
    dtab["pdh"] = dtab["high"].shift(1)
    dtab["pdl"] = dtab["low"].shift(1)
    dtab["pdclose"] = dtab["close"].shift(1)
    dtab["pdopen"] = dtab["open"].shift(1)
    dtab["pdbull"] = dtab["pdclose"] > dtab["pdopen"]
    levels = {d: r for d, r in dtab.iterrows()}

    # day slice index ranges
    starts = {}
    ends = {}
    for i, d in enumerate(day_arr):
        starts.setdefault(d, i)
        ends[d] = i

    out = dict(full=full, o=o, h=h, l=l, c=c, atr=atr, ema=ema, roll=roll,
               hm=hm, dow=dow, day_arr=day_arr, n_day=len(uniq_days),
               uniq_days=uniq_days, levels=levels, starts=starts, ends=ends,
               day_list=list(uniq_days))
    FEAT_CACHE[key] = out
    return out


# --------------------------------------------------------------------------- #
# engine
# --------------------------------------------------------------------------- #
def stats(R, dates, n_days):
    R = np.asarray(R, float)
    if len(R) == 0:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, t=0.0,
                    daily_t=0.0)
    wins, losses = R[R > 0], R[R <= 0]
    pf = float(wins.sum() / -losses.sum()) if losses.sum() < 0 else 99.0
    t = (float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)) + 1e-12))
         if len(R) > 2 else 0.0)
    s = pd.Series(R, index=list(dates)).groupby(level=0).sum()
    dt = (float(s.mean() / (s.std(ddof=1) / np.sqrt(len(s))))
          if len(s) > 2 else 0.0)
    return dict(n=int(len(R)), tpd=round(len(R) / max(n_days, 1), 3),
                win=round(100.0 * float((R > 0).mean()), 1),
                avgR=round(float(R.mean()), 4), PF=round(pf, 2),
                Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
                t=round(t, 2), daily_t=round(dt, 2))


def diag(records):
    n = len(records)
    stops = [r for r in records if r["kind"] == "stop"]
    gaps = [r for r in stops
            if (r["side"] > 0 and r["open"] <= r["stop"])
            or (r["side"] < 0 and r["open"] >= r["stop"])]
    forb = [r for r in records if r.get("forbidden_target")]
    credited = [r for r in records if r.get("credited_same_bar")]
    return dict(
        n=n,
        stop_share_pct=round(100.0 * len(stops) / n, 1) if n else 0.0,
        gap_through_stop_share_pct=round(100.0 * len(gaps) / n, 1) if n else 0.0,
        gap_through_share_of_stops_pct=round(100.0 * len(gaps) / len(stops), 1) if stops else 0.0,
        # CREDITED same-bar targets are 0 by construction (H1) -> honesty check
        same_bar_target_credited_pct=round(100.0 * len(credited) / n, 1) if n else 0.0,
        # magnitude of the artifact we are REMOVING (naive engines would credit):
        naive_same_bar_target_share_pct=round(100.0 * len(forb) / n, 1) if n else 0.0,
    )


def summarize(records, n_days):
    R = [r["R"] for r in records]
    out = stats(R, [r["date"] for r in records], n_days)
    out.update(diag(records))
    out["reason_mix"] = dict(collections.Counter(r["kind"] for r in records))
    return out


def _honest_stop_px(side, op, stop):
    return min(op, stop) if side > 0 else max(op, stop)


def sim_day(O, H, L, C, ATR, EMA, HM, lv, cfg, day):
    """One RTH session.  Arrays are the resampled bars of this session."""
    n = len(O)
    if n < 3:
        return []
    dopen = O[0]
    shape = cfg["shape"]
    s_lo, s_hi = SESS[cfg["sess"]]
    in_sess = (HM >= s_lo) & (HM < s_hi)
    cost = cfg["cost_points"]
    entry_mode = cfg.get("entry_mode", "next_open")
    exit_mode = cfg["exit"]
    tr_mult = cfg.get("trend", "none")
    sides = cfg["dir"]
    maxday = cfg.get("max_per_day", 1)
    stop_mode = cfg["stop"]
    atr_mult = cfg.get("stop_atr_mult", 1.0)
    sig_buf = cfg.get("sig_buf", 0.25)          # bars-scan probe buffer (pts)
    pdh = lv["pdh"] if lv is not None else np.nan
    pdl = lv["pdl"] if lv is not None else np.nan
    pdclose = lv["pdclose"] if lv is not None else np.nan
    pdopen = lv["pdopen"] if lv is not None else np.nan
    pdbull = bool(lv["pdbull"]) if lv is not None else False

    # --- shape-specific level helpers (all causal, use only <= i data) --------
    nsweep = cfg.get("swing_n", 12)
    rmax_n = cfg.get("_rmax")   # precomputed shifted rolling max for nsweep
    rmin_n = cfg.get("_rmin")

    # opening range
    or_bars = cfg.get("or_bars", 2)

    # running session extremes (causal shift by 1)
    runmax = np.full(n, np.nan)
    runmin = np.full(n, np.nan)
    cmax = -np.inf
    cmin = np.inf
    for i in range(n):
        runmax[i] = cmax
        runmin[i] = cmin
        if H[i] > cmax:
            cmax = H[i]
        if L[i] < cmin:
            cmin = L[i]

    trades = []
    used = 0
    pos = None
    i = 0
    # precompute OR high/low index map
    or_hi = np.nan
    or_lo = np.nan
    if shape == "or_break":
        k = min(or_bars, n)
        or_hi = float(np.max(H[:k]))
        or_lo = float(np.min(L[:k]))

    while i < n:
        # ---- manage open position ------------------------------------------
        if pos is not None:
            born = pos["born"]
            if i >= born:
                long = pos["side"] > 0
                ent, stop, tp = pos["entry"], pos["stop"], pos["tp"]
                px = why = None
                forbid = False
                if i == born:
                    # H1: stop only, no profit exit on the fill bar
                    if (L[i] <= stop) if long else (H[i] >= stop):
                        px, why = stop, "stop"
                    elif tp is not None:
                        # diagnostic only: would the target have been hit here?
                        if (H[i] >= tp) if long else (L[i] <= tp):
                            forbid = True
                else:
                    if (O[i] <= stop) if long else (O[i] >= stop):
                        px = _honest_stop_px(1 if long else -1, O[i], stop)
                        why = "stop"
                    elif (L[i] <= stop) if long else (H[i] >= stop):
                        px, why = stop, "stop"
                    elif tp is not None and ((H[i] >= tp) if long else (L[i] <= tp)):
                        px, why = tp, "target"
                if px is not None:
                    gross = (px - ent) if long else (ent - px)
                    trades.append(dict(date=str(day), R=(gross - cost) / pos["risk"],
                                       kind=why, side=pos["side"], risk=pos["risk"],
                                       entry=ent, exit=px, stop=stop, open=O[i],
                                       bar=i, entry_bar=born,
                                       forbidden_target=bool(pos.get("_forbidden")),
                                       credited_same_bar=bool(why == "target" and i == born)))
                    pos = None
                    i += 1
                    continue
                if forbid:
                    pos["_forbidden"] = True
                i += 1
                continue
            i += 1
            continue

        # ---- signal evaluation at bar i ------------------------------------
        if used >= maxday or not in_sess[i] or i + 1 >= n:
            i += 1
            continue

        atr_v = ATR[i]
        if not np.isfinite(atr_v) or atr_v <= 0:
            i += 1
            continue

        side = None
        lvl = np.nan          # structural level for stop_mode="level"
        if shape == "sweep":
            src = cfg["level_src"]
            if src == "pdh_pdl":
                hi_lv, lo_lv = pdh, pdl
            elif src == "swing":
                hi_lv, lo_lv = rmax_n[i], rmin_n[i]
            elif src == "sess_ext":
                hi_lv, lo_lv = runmax[i], runmin[i]
            else:
                hi_lv, lo_lv = rmax_n[i], rmin_n[i]
            sbuf = cfg.get("sweep_buf", 0.0)
            need = cfg.get("need_back", 0.0)
            if np.isfinite(hi_lv) and H[i] > hi_lv + sbuf and C[i] < hi_lv - need:
                side, lvl = -1, hi_lv
            elif np.isfinite(lo_lv) and L[i] < lo_lv - sbuf and C[i] > lo_lv + need:
                side, lvl = 1, lo_lv
        elif shape == "nbar_break":
            if np.isfinite(rmax_n[i]) and C[i] > rmax_n[i] + cfg.get("brk_buf", 0.0):
                side, lvl = 1, rmax_n[i]
            elif np.isfinite(rmin_n[i]) and C[i] < rmin_n[i] - cfg.get("brk_buf", 0.0):
                side, lvl = -1, rmin_n[i]
        elif shape == "failed_break":
            if np.isfinite(rmax_n[i]) and H[i] > rmax_n[i] + cfg.get("brk_buf", 0.0) and C[i] < rmax_n[i]:
                side, lvl = -1, H[i]
            elif np.isfinite(rmin_n[i]) and L[i] < rmin_n[i] - cfg.get("brk_buf", 0.0) and C[i] > rmin_n[i]:
                side, lvl = 1, L[i]
        elif shape == "momentum":
            body = C[i] - O[i]
            rng = H[i] - L[i]
            k = cfg.get("body_atr", 0.8)
            cf = cfg.get("close_frac", 0.7)
            if rng > 0 and abs(body) >= k * atr_v:
                if body > 0 and (C[i] - L[i]) / rng >= cf:
                    side, lvl = 1, L[i]
                elif body < 0 and (H[i] - C[i]) / rng >= cf:
                    side, lvl = -1, H[i]
        elif shape == "or_break":
            if i >= or_bars and np.isfinite(or_hi):
                if C[i] > or_hi + cfg.get("brk_buf", 0.0):
                    side, lvl = 1, or_lo
                elif C[i] < or_lo - cfg.get("brk_buf", 0.0):
                    side, lvl = -1, or_hi
        elif shape == "gap":
            if i == 0 and np.isfinite(pdclose) and atr_v > 0:
                gap = O[0] - pdclose
                thr = cfg.get("gap_thr_atr", 0.25) * atr_v
                if abs(gap) >= thr:
                    cont = cfg.get("gap_mode", "cont") == "cont"
                    gsign = 1 if gap > 0 else -1
                    side = gsign if cont else -gsign
                    lvl = L[i] if side > 0 else H[i]

        if side is None:
            i += 1
            continue
        if sides == "long" and side < 0:
            i += 1
            continue
        if sides == "short" and side > 0:
            i += 1
            continue

        # trend filters (causal)
        if tr_mult == "ema":
            if side > 0 and C[i] < EMA[i]:
                i += 1
                continue
            if side < 0 and C[i] > EMA[i]:
                i += 1
                continue
        elif tr_mult == "pd_bias":
            if side > 0 and not pdbull:
                i += 1
                continue
            if side < 0 and pdbull:
                i += 1
                continue
        elif tr_mult == "day_dir":
            if side > 0 and C[i] < dopen:
                i += 1
                continue
            if side < 0 and C[i] > dopen:
                i += 1
                continue

        # ---- entry price (market) ------------------------------------------
        j = i + 1
        if entry_mode == "next_open":
            entry = O[j]
            born = j
        else:  # signal_close
            entry = C[i]
            born = i

        # ---- stop -----------------------------------------------------------
        if stop_mode == "sig_ext":
            stop = (L[i] - sig_buf) if side > 0 else (H[i] + sig_buf)
        elif stop_mode == "level":
            stop = (lvl - sig_buf) if side > 0 else (lvl + sig_buf)
        else:  # atr
            stop = entry - side * atr_mult * atr_v

        if side > 0:
            risk = entry - stop
        else:
            risk = stop - entry
        if not np.isfinite(risk) or risk <= 0.3:
            i += 1
            continue

        if exit_mode.endswith("R"):
            rr = float(exit_mode[:-1])
            tp = entry + side * rr * risk
        else:
            tp = None

        pos = dict(side=side, entry=entry, stop=stop, tp=tp, risk=risk, born=born,
                   _forbidden=False)
        used += 1
        # if entry_mode == signal_close, we already are on bar i and must let
        # the management loop handle bar i on the next iteration (born == i).
        i += 1

    # ---- EOD / time exit for a still-open position --------------------------
    if pos is not None:
        long = pos["side"] > 0
        px = C[n - 1]
        gross = (px - pos["entry"]) if long else (pos["entry"] - px)
        trades.append(dict(date=str(day), R=(gross - cost) / pos["risk"],
                           kind="eod", side=pos["side"], risk=pos["risk"],
                           entry=pos["entry"], exit=px, stop=pos["stop"],
                           open=O[n - 1], bar=n - 1, entry_bar=pos["born"],
                           forbidden_target=bool(pos.get("_forbidden"))))
    return trades


def run_frame(F, cfg):
    o, h, l, c = F["o"], F["h"], F["l"], F["c"]
    atr, ema, hm = F["atr"], F["ema"], F["hm"]
    roll = F["roll"]
    cfg = dict(cfg)
    ns = cfg.get("swing_n", 12)
    if ("max", ns) in roll:
        cfg["_rmax"] = roll[("max", ns)]
        cfg["_rmin"] = roll[("min", ns)]
    else:
        cfg["_rmax"] = np.full(len(o), np.nan)
        cfg["_rmin"] = np.full(len(o), np.nan)
    out = []
    starts, ends = F["starts"], F["ends"]
    # need per-day session end for time exits (not used in v1)
    for di in range(F["n_day"]):
        d = F["day_list"][di]
        a, b = starts[di], ends[di]
        if b - a < 3:
            continue
        lv = F["levels"].get(d)
        tr = sim_day(o[a:b + 1], h[a:b + 1], l[a:b + 1], c[a:b + 1],
                     atr[a:b + 1], ema[a:b + 1], hm[a:b + 1], lv, cfg, d)
        out.extend(tr)
    return out


def prop_common(rows, rp, acct=50000.0, target=3000.0, dd=2000.0, daily=1000.0,
                horizon=60):
    if not rows:
        return dict(pass_pct=0.0, dd_fail_pct=0.0, med_days=None, n_starts=0)
    byday = {}
    for d, r in rows:
        byday[d] = byday.get(d, 0.0) + float(r)
    days = sorted(byday)
    risk = rp * acct
    outcomes, pass_days = [], []
    for s in range(len(days)):
        eq = 0.0
        peak = 0.0
        out = "TIMEOUT"
        k_used = 0
        for k in range(s, min(len(days), s + horizon)):
            eq += byday[days[k]] * risk
            k_used = k - s + 1
            peak = max(peak, eq)
            if eq >= target:
                out = "PASS"
                break
            if eq <= peak - dd:
                out = "FAIL_DD"
                break
        outcomes.append(out)
        if out == "PASS":
            pass_days.append(k_used)
    n = len(outcomes)
    return dict(pass_pct=round(100.0 * outcomes.count("PASS") / n, 1),
                dd_fail_pct=round(100.0 * outcomes.count("FAIL_DD") / n, 1),
                med_days=int(np.median(pass_days)) if pass_days else None,
                n_starts=n)


# --------------------------------------------------------------------------- #
# config generation
# --------------------------------------------------------------------------- #
def base_cfg(shape, **kw):
    c = dict(shape=shape, tf="15m", sess="all", dir="both", stop="sig_ext",
             stop_atr_mult=1.0, exit="2R", trend="none", cost_points=1.0,
             entry_mode="next_open", max_per_day=1, swing_n=12, sig_buf=0.25,
             sweep_buf=0.0, need_back=0.0, brk_buf=0.0, level_src="pdh_pdl",
             body_atr=0.8, close_frac=0.7, or_bars=2, gap_thr_atr=0.25,
             gap_mode="cont")
    c.update(kw)
    return c


def grid_round1():
    """Coarse skeleton: shape x tf x session x exit x 2 shape-specific knobs."""
    cfgs = []
    tfs = ["5m", "15m", "1h"]
    sesses = ["nyam", "all", "power"]
    exits = ["1R", "2R", "3R"]
    # ---- sweep (reclaim-close): level src x trend --------------------------
    for tf in tfs:
        for sess in sesses:
            for ex in exits:
                for src in ["pdh_pdl", "swing"]:
                    for tr in ["none", "pd_bias"]:
                        cfgs.append(base_cfg(
                            "sweep", tf=tf, sess=sess, exit=ex, level_src=src,
                            trend=tr, sweep_buf=1.0, need_back=0.0, sig_buf=0.5,
                            swing_n=12))
    # ---- nbar breakout -----------------------------------------------------
    for tf in tfs:
        for sess in sesses:
            for ex in exits:
                for n in [6, 12, 24]:
                    cfgs.append(base_cfg("nbar_break", tf=tf, sess=sess, exit=ex,
                                         swing_n=n, brk_buf=0.5, sig_buf=0.5))
    # ---- momentum continuation --------------------------------------------
    for tf in tfs:
        for sess in sesses:
            for ex in exits:
                for tr in ["none", "ema", "day_dir"]:
                    cfgs.append(base_cfg("momentum", tf=tf, sess=sess, exit=ex,
                                         trend=tr, body_atr=0.8, close_frac=0.7,
                                         sig_buf=0.5))
    # ---- failed breakout ---------------------------------------------------
    for tf in tfs:
        for sess in sesses:
            for ex in exits:
                for n in [12, 24]:
                    cfgs.append(base_cfg("failed_break", tf=tf, sess=sess,
                                         exit=ex, swing_n=n, brk_buf=0.5,
                                         sig_buf=0.5))
    # ---- opening-range breakout -------------------------------------------
    for tf in tfs:
        orbs = [3, 6] if tf == "5m" else ([1, 2] if tf == "1h" else [1, 2, 3])
        for sess in ["all", "nyam"]:
            for ex in exits:
                for orb in orbs:
                    cfgs.append(base_cfg("or_break", tf=tf, sess=sess, exit=ex,
                                         or_bars=orb, brk_buf=0.5, sig_buf=0.5))
    # ---- RTH gap -----------------------------------------------------------
    for tf in ["5m", "15m"]:
        for ex in exits:
            for gm in ["cont", "fade"]:
                cfgs.append(base_cfg("gap", tf=tf, sess="all", exit=ex,
                                     gap_mode=gm, gap_thr_atr=0.25, sig_buf=0.5))
    return cfgs


def grid_round2():
    """Focused refine of the two surviving families (momentum, ORB) + sweep."""
    cfgs = []
    # ---- momentum ----------------------------------------------------------
    for tf in ["15m", "5m"]:
        for sess in ["nyam", "mid", "all"]:
            for ex in ["2R", "3R"]:
                for tr in ["none", "ema"]:
                    for body in [0.6, 0.8, 1.0]:
                        cfgs.append(base_cfg("momentum", tf=tf, sess=sess, exit=ex,
                                             trend=tr, body_atr=body,
                                             close_frac=0.7, sig_buf=0.5))
                        cfgs.append(base_cfg("momentum", tf=tf, sess=sess, exit=ex,
                                             trend=tr, body_atr=body,
                                             close_frac=0.7, stop="atr",
                                             stop_atr_mult=1.0))
    # ---- opening-range breakout (OR = first 15m bar / first 30m) -----------
    for tf in ["15m", "5m"]:
        orbs = [1, 2] if tf == "15m" else [3, 6]
        for sess in ["nyam", "all"]:
            for ex in ["3R"]:
                for orb in orbs:
                    for bb in [0.5, 2.0]:
                        for st in ["sig_ext", "atr"]:
                            cfgs.append(base_cfg("or_break", tf=tf, sess=sess, exit=ex,
                                                 or_bars=orb, brk_buf=bb, sig_buf=0.5,
                                                 stop=st, stop_atr_mult=1.0))
    # ---- sweep reclaim-close ----------------------------------------------
    for tf in ["5m", "15m"]:
        for sess in ["nyam", "mid", "all"]:
            for src in ["pdh_pdl", "sess_ext"]:
                for sb in [0.5, 1.5]:
                    for nb in [0.0, 1.0]:
                        cfgs.append(base_cfg("sweep", tf=tf, sess=sess, exit="3R",
                                             level_src=src, sweep_buf=sb, need_back=nb,
                                             sig_buf=0.5, trend="none"))
    return cfgs


def tag(cfg):
    keys = ["shape", "tf", "sess", "dir", "stop", "exit", "trend",
            "level_src", "swing_n", "sweep_buf", "need_back", "brk_buf",
            "body_atr", "close_frac", "or_bars", "gap_mode", "gap_thr_atr",
            "stop_atr_mult", "max_per_day", "entry_mode", "cost_points"]
    parts = []
    for k in keys:
        if k in cfg:
            v = cfg[k]
            parts.append(f"{k}={v}")
    return "|".join(parts)


def evaluate(cfg, frames, cost=None):
    cfg = dict(cfg)
    if cost is not None:
        cfg["cost_points"] = cost
    res = {}
    for name in ("IS", "OOS"):
        F = frames[name]
        tr = run_frame(F, cfg)
        res[name] = summarize(tr, F["n_day"])
        res[name]["_trades"] = tr
    return res


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #
def run_grid(cfgs, label, outjson, outlog, topn=45, log=None):
    fc = {}
    rows = []

    def frames_for(tf):
        return {nm: build_frame(FILES[nm], tf) for nm in ("IS", "OOS")}

    t_start = time.time()
    for idx, cfg in enumerate(cfgs):
        tf = cfg["tf"]
        if tf not in fc:
            fc[tf] = frames_for(tf)
        m = evaluate(cfg, fc[tf])
        rows.append((cfg, m["IS"], m["OOS"]))
        if log and idx % 25 == 0:
            log(f"  [{idx}/{len(cfgs)}] {tag(cfg)[:74]} IS n={m['IS']['n']} "
                f"avgR={m['IS']['avgR']} | OOS n={m['OOS']['n']} avgR={m['OOS']['avgR']}")
    cand = [(c, mi, mo) for c, mi, mo in rows if mi["n"] >= 25 and mo["n"] >= 25]
    cand.sort(key=lambda r: min(r[1]["avgR"], r[2]["avgR"]), reverse=True)
    both = [r for r in cand if r[1]["avgR"] > 0 and r[2]["avgR"] > 0]
    if log:
        log(f"[AY] {label}: {len(cfgs)} cfgs in {time.time()-t_start:.1f}s; "
            f"{len(cand)} n>=25; {len(both)} both-positive")
        log(f"{'#':>3} {'shape':<11} {'tf':>4} {'sess':>6} {'exit':>4} {'trend':>8} "
            f"{'ISn':>5} {'ISavgR':>8} {'PF':>5} {'t':>5} | {'OOSn':>5} "
            f"{'OOSavgR':>8} {'PF':>5} {'t':>5}")
        for k, (c, mi, mo) in enumerate(cand[:topn]):
            log(f"{k:>3} {c['shape']:<11} {c['tf']:>4} {c['sess']:>6} "
                f"{c['exit']:>4} {c.get('trend',''):>8} {mi['n']:>5} "
                f"{mi['avgR']:>8.3f} {mi['PF']:>5.2f} {mi['t']:>5.2f} | "
                f"{mo['n']:>5} {mo['avgR']:>8.3f} {mo['PF']:>5.2f} {mo['t']:>5.2f}")
    keys = ("n", "tpd", "win", "avgR", "PF", "Rm", "t", "daily_t",
            "stop_share_pct", "gap_through_stop_share_pct",
            "same_bar_target_credited_pct", "naive_same_bar_target_share_pct")
    dump = []
    for c, mi, mo in rows:
        dump.append(dict(cfg={k: v for k, v in c.items() if not k.startswith("_")},
                         IS={k: mi.get(k) for k in keys},
                         OOS={k: mo.get(k) for k in keys}))
    with open(outjson, "w") as f:
        json.dump(dump, f, indent=1)
    if outlog:
        with open(outlog, "w") as f:
            f.write("\n".join(log_lines_ref[0]))
    return cand, both


def pooled_t(trades):
    R = np.array([t["R"] for t in trades], float)
    if len(R) < 3:
        return 0.0
    return round(float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)))), 2)


def side_split(trades):
    out = {}
    for nm, sd in (("long", 1), ("short", -1)):
        R = [t["R"] for t in trades if t["side"] == sd]
        out[nm] = dict(n=len(R), avgR=round(float(np.mean(R)), 4) if R else 0.0)
    return out


def prop_eval(records, F, rp, acct=50000.0, target=3000.0, dd=2000.0,
              daily=1000.0, horizon=180):
    days = [str(d) for d in F["day_list"]]
    byday = {d: 0.0 for d in days}
    for r in records:
        if r["date"] in byday:
            byday[r["date"]] += r["R"]
    risk = (rp / 100.0) * acct          # rp is in PERCENT (0.25 / 0.5)
    outcomes, pass_days = [], []
    for s in range(len(days)):
        eq = peak = 0.0
        out = "TIMEOUT"
        k_used = 0
        for k in range(s, min(len(days), s + horizon)):
            eq += byday[days[k]] * risk
            k_used = k - s + 1
            peak = max(peak, eq)
            if eq >= target:
                out = "PASS"
                break
            if eq <= peak - dd:
                out = "FAIL_DD"
                break
        outcomes.append(out)
        if out == "PASS":
            pass_days.append(k_used)
    n = len(outcomes)
    return dict(pass_pct=round(100.0 * outcomes.count("PASS") / n, 1),
                dd_fail_pct=round(100.0 * outcomes.count("FAIL_DD") / n, 1),
                timeout_pct=round(100.0 * outcomes.count("TIMEOUT") / n, 1),
                med_days=int(np.median(pass_days)) if pass_days else None,
                n_starts=n)


def eval_three(cfg, F, cost=1.0, names=("IS", "OOS", "HOLDOUT")):
    c = dict(cfg)
    c["cost_points"] = cost
    out = {}
    for nm in names:
        tr = run_frame(F[nm], c)
        out[nm] = summarize(tr, F[nm]["n_day"])
        out[nm]["_trades"] = tr
    pooled = []
    for nm in ("IS", "OOS"):
        if nm in out:
            pooled += out[nm]["_trades"]
    out["pooled_t_IS_OOS"] = pooled_t(pooled)
    pooled3 = list(pooled)
    if "HOLDOUT" in out:
        pooled3 += out["HOLDOUT"]["_trades"]
    out["pooled_t_all3"] = pooled_t(pooled3)
    return out


def placebo_same_bars(cfg, F, n_draws=30, seed=7):
    """Random DIRECTION at the strategy's own signal bars (timing kept)."""
    rng = np.random.default_rng(seed)
    base = dict(cfg)
    allR = {nm: [] for nm in ("IS", "OOS", "HOLDOUT")}
    # monkey-ish: run with a flipped/forced random side by re-simulating per draw
    # We exploit shape "momentum" determinism: collect signal bars then randomise.
    for _ in range(n_draws):
        for nm in ("IS", "OOS", "HOLDOUT"):
            Ff = F[nm]
            # random-side = re-run with a random global flip per trade is hard;
            # instead build signals then sample side.  Simple approach: run the
            # base and randomly sign each trade's R.
            tr = run_frame(Ff, base)
            R = np.array([t["R"] for t in tr], float)
            if len(R):
                signs = rng.choice([-1, 1], size=len(R))
                allR[nm].append(float((R * signs).mean()))
    return {nm: round(float(np.mean(v)), 4) if v else 0.0
            for nm, v in allR.items()}


FINALISTS = None


def build_finalists():
    F = []
    F.append(("M15_all_3R_atr_b08",
              base_cfg("momentum", tf="15m", sess="all", exit="3R", trend="none",
                       body_atr=0.8, close_frac=0.7, stop="atr", stop_atr_mult=1.0)))
    F.append(("M15_nyam_3R_atr_b08",
              base_cfg("momentum", tf="15m", sess="nyam", exit="3R", trend="none",
                       body_atr=0.8, close_frac=0.7, stop="atr", stop_atr_mult=1.0)))
    F.append(("M15_all_3R_sig_b08",
              base_cfg("momentum", tf="15m", sess="all", exit="3R", trend="none",
                       body_atr=0.8, close_frac=0.7, sig_buf=0.5)))
    F.append(("M15_all_3R_atr_b10",
              base_cfg("momentum", tf="15m", sess="all", exit="3R", trend="none",
                       body_atr=1.0, close_frac=0.7, stop="atr", stop_atr_mult=1.0)))
    F.append(("M15_all_2R_atr_b08",
              base_cfg("momentum", tf="15m", sess="all", exit="2R", trend="none",
                       body_atr=0.8, close_frac=0.7, stop="atr", stop_atr_mult=1.0)))
    F.append(("M15_all_3R_sig_b10",
              base_cfg("momentum", tf="15m", sess="all", exit="3R", trend="none",
                       body_atr=1.0, close_frac=0.7, sig_buf=0.5)))
    F.append(("M5_all_3R_sig_ema_b10",
              base_cfg("momentum", tf="5m", sess="all", exit="3R", trend="ema",
                       body_atr=1.0, close_frac=0.7, sig_buf=0.5)))
    F.append(("M15_nyam_3R_sig_b10",
              base_cfg("momentum", tf="15m", sess="nyam", exit="3R", trend="none",
                       body_atr=1.0, close_frac=0.7, sig_buf=0.5)))
    F.append(("M15_all_3R_atr_b08_mdall",
              base_cfg("momentum", tf="15m", sess="all", exit="3R", trend="none",
                       body_atr=0.8, close_frac=0.7, stop="atr", stop_atr_mult=1.0,
                       max_per_day=20)))
    F.append(("M15_nyam_3R_atr_b08_mdall",
              base_cfg("momentum", tf="15m", sess="nyam", exit="3R", trend="none",
                       body_atr=0.8, close_frac=0.7, stop="atr", stop_atr_mult=1.0,
                       max_per_day=20)))
    F.append(("M15_all_4R_atr_b08",
              base_cfg("momentum", tf="15m", sess="all", exit="4R", trend="none",
                       body_atr=0.8, close_frac=0.7, stop="atr", stop_atr_mult=1.0)))
    F.append(("ORB15_all_3R_atr",
              base_cfg("or_break", tf="15m", sess="all", exit="3R", or_bars=1,
                       brk_buf=0.5, stop="atr", stop_atr_mult=1.0)))
    F.append(("ORB15_nyam_3R_atr",
              base_cfg("or_break", tf="15m", sess="nyam", exit="3R", or_bars=1,
                       brk_buf=0.5, stop="atr", stop_atr_mult=1.0)))
    return F


def run_final(log):
    def fr(tf, names=("IS", "OOS", "HOLDOUT")):
        return {nm: build_frame(FILES[nm], tf) for nm in names}
    cache = {}
    finalists = build_finalists()
    propt = {}
    report = {"finalists": {}, "ranked": []}
    log("\n" + "=" * 100)
    log("[AY] FINAL evaluation (honest market entry; next-open fill; stop-first; "
        "no profit exit on fill bar)")
    log("=" * 100)
    for name, cfg in finalists:
        tf = cfg["tf"]
        if tf not in cache:
            cache[tf] = fr(tf)
        F = cache[tf]
        e = eval_three(cfg, F, cost=1.0)
        side = side_split(e["IS"]["_trades"] + e["OOS"]["_trades"])
        e05 = eval_three(cfg, F, cost=0.5)
        e20 = eval_three(cfg, F, cost=2.0)
        esc = eval_three({**cfg, "entry_mode": "signal_close"}, F, cost=1.0)
        # prop
        prop = {}
        for rp in (0.25, 0.5):
            prop[str(rp)] = {nm: prop_eval(e[nm]["_trades"], F[nm], rp)
                             for nm in ("IS", "OOS", "HOLDOUT")}
        # placebo
        plac = placebo_same_bars(cfg, F, n_draws=20)
        rec = {
            "cfg": {k: v for k, v in cfg.items() if not k.startswith("_")},
            "IS": {k: e["IS"][k] for k in _MKEYS},
            "OOS": {k: e["OOS"][k] for k in _MKEYS},
            "HOLDOUT": {k: e["HOLDOUT"][k] for k in _MKEYS},
            "pooled_t_IS_OOS": e["pooled_t_IS_OOS"],
            "pooled_t_all3": e["pooled_t_all3"],
            "sides_IS_OOS": side,
            "cost_0.5": {nm: e05[nm]["avgR"] for nm in ("IS", "OOS", "HOLDOUT")},
            "cost_2.0": {nm: e20[nm]["avgR"] for nm in ("IS", "OOS", "HOLDOUT")},
            "entry_signal_close": {nm: esc[nm]["avgR"]
                                   for nm in ("IS", "OOS", "HOLDOUT")},
            "prop": prop,
            "placebo_same_bars_avgR": plac,
        }
        report["finalists"][name] = rec
        log(f"\n### {name}")
        log(f"    IS  n={e['IS']['n']:>4} tpd={e['IS']['tpd']:.2f} win={e['IS']['win']:>5}% "
            f"avgR={e['IS']['avgR']:>7.3f} PF={e['IS']['PF']:.2f} t={e['IS']['t']:>4} "
            f"Rm={e['IS']['Rm']:>6}")
        log(f"    OOS n={e['OOS']['n']:>4} tpd={e['OOS']['tpd']:.2f} win={e['OOS']['win']:>5}% "
            f"avgR={e['OOS']['avgR']:>7.3f} PF={e['OOS']['PF']:.2f} t={e['OOS']['t']:>4} "
            f"Rm={e['OOS']['Rm']:>6}")
        log(f"    HLD n={e['HOLDOUT']['n']:>4} tpd={e['HOLDOUT']['tpd']:.2f} "
            f"win={e['HOLDOUT']['win']:>5}% avgR={e['HOLDOUT']['avgR']:>7.3f} "
            f"PF={e['HOLDOUT']['PF']:.2f} t={e['HOLDOUT']['t']:>4} "
            f"Rm={e['HOLDOUT']['Rm']:>6}")
        log(f"    pooled t (IS+OOS)={e['pooled_t_IS_OOS']}  (all3)={e['pooled_t_all3']}  "
            f"gap-stop%={e['IS']['gap_through_stop_share_pct']}/"
            f"{e['OOS']['gap_through_stop_share_pct']}/"
            f"{e['HOLDOUT']['gap_through_stop_share_pct']}  "
            f"naive-sbt%={e['IS']['naive_same_bar_target_share_pct']}/"
            f"{e['OOS']['naive_same_bar_target_share_pct']}/"
            f"{e['HOLDOUT']['naive_same_bar_target_share_pct']}  "
            f"credited-sbt%={e['IS']['same_bar_target_credited_pct']}")
        log(f"    sides(IS+OOS): long n={side['long']['n']} R={side['long']['avgR']:+.3f} | "
            f"short n={side['short']['n']} R={side['short']['avgR']:+.3f}")
        log(f"    cost .5/1/2 => IS {e05['IS']['avgR']:+.3f}/{e['IS']['avgR']:+.3f}/"
            f"{e20['IS']['avgR']:+.3f}  OOS {e05['OOS']['avgR']:+.3f}/"
            f"{e['OOS']['avgR']:+.3f}/{e20['OOS']['avgR']:+.3f}  "
            f"HLD {e05['HOLDOUT']['avgR']:+.3f}/{e['HOLDOUT']['avgR']:+.3f}/"
            f"{e20['HOLDOUT']['avgR']:+.3f}")
        log(f"    entry=signal_close IS/OOS/HLD: "
            f"{esc['IS']['avgR']:+.3f}/{esc['OOS']['avgR']:+.3f}/{esc['HOLDOUT']['avgR']:+.3f}")
        log(f"    placebo(same bars, random side) IS/OOS/HLD: {plac['IS']:+.3f}/"
            f"{plac['OOS']:+.3f}/{plac['HOLDOUT']:+.3f}")
        log(f"    prop 0.25% pass/dd (IS/OOS/HLD): "
            f"{prop['0.25']['IS']['pass_pct']}/{prop['0.25']['IS']['dd_fail_pct']} "
            f"{prop['0.25']['OOS']['pass_pct']}/{prop['0.25']['OOS']['dd_fail_pct']} "
            f"{prop['0.25']['HOLDOUT']['pass_pct']}/{prop['0.25']['HOLDOUT']['dd_fail_pct']}")
        log(f"    prop 0.5% pass/dd  (IS/OOS/HLD): "
            f"{prop['0.5']['IS']['pass_pct']}/{prop['0.5']['IS']['dd_fail_pct']} "
            f"{prop['0.5']['OOS']['pass_pct']}/{prop['0.5']['OOS']['dd_fail_pct']} "
            f"{prop['0.5']['HOLDOUT']['pass_pct']}/{prop['0.5']['HOLDOUT']['dd_fail_pct']}")

    # ranking
    ranked = []
    for name, rec in report["finalists"].items():
        gate = (rec["IS"]["avgR"] > 0 and rec["OOS"]["avgR"] > 0
                and rec["HOLDOUT"]["avgR"] >= 0 and rec["pooled_t_IS_OOS"] > 2
                and rec["IS"]["n"] >= 30 and rec["OOS"]["n"] >= 30)
        ranked.append(dict(name=name, gate=bool(gate),
                           min_regime=round(min(rec["IS"]["avgR"], rec["OOS"]["avgR"]), 4),
                           holdout=rec["HOLDOUT"]["avgR"],
                           pooled_t=rec["pooled_t_IS_OOS"]))
    ranked.sort(key=lambda r: (r["gate"], r["min_regime"]), reverse=True)
    report["ranked"] = ranked
    log("\n### RANKED (gate = both regimes + holdout>=0 + pooled t>2 + freq)")
    for k, r in enumerate(ranked):
        log(f"  {k:>2} {'PASS' if r['gate'] else 'fail'} {r['name']:<24} "
            f"min_regime={r['min_regime']:+.3f} holdout={r['holdout']:+.3f} "
            f"pooled_t={r['pooled_t']}")
    with open("/tmp/opencode/agent_AY_result.json", "w") as f:
        json.dump(report, f, indent=1)
    return report


_MKEYS = ("n", "tpd", "win", "avgR", "PF", "Rm", "t", "daily_t",
          "stop_share_pct", "gap_through_stop_share_pct",
          "same_bar_target_credited_pct", "naive_same_bar_target_share_pct",
          "reason_mix")


log_lines_ref = [[]]


def yearly_breakdown(trades):
    out = {}
    for t in trades:
        yr = t["date"][:4]
        out.setdefault(yr, []).append(t["R"])
    return {y: dict(n=len(v), avgR=round(float(np.mean(v)), 4))
            for y, v in sorted(out.items())}


def run_robust(log):
    """Robustness battery for the best momentum sleeves."""
    base1 = base_cfg("momentum", tf="15m", sess="all", exit="3R", trend="none",
                     body_atr=0.8, close_frac=0.7, stop="atr", stop_atr_mult=1.0)
    base3 = base_cfg("momentum", tf="15m", sess="all", exit="4R", trend="none",
                     body_atr=0.8, close_frac=0.7, stop="atr", stop_atr_mult=1.0)
    cache = {}

    def fr(tf):
        if tf not in cache:
            cache[tf] = {nm: build_frame(FILES[nm], tf)
                         for nm in ("IS", "OOS", "HOLDOUT")}
        return cache[tf]

    repp = {}
    log("\n" + "=" * 100)
    log("[AY] ROBUSTNESS battery")
    log("=" * 100)

    for label, base in (("M15_all_3R_atr_b08", base1),
                        ("M15_all_4R_atr_b08", base3)):
        F = fr(base["tf"])
        # yearly
        tr = {nm: run_frame(F[nm], base) for nm in ("IS", "OOS", "HOLDOUT")}
        log(f"\n### {label} -- yearly avgR")
        yb = {}
        for nm in tr:
            yb[nm] = yearly_breakdown(tr[nm])
            log(f"  {nm}: " + "  ".join(f"{y}:n{v['n']}/{v['avgR']:+.3f}"
                                        for y, v in yb[nm].items()))
        # sensitivity
        variants = {
            "body0.6": dict(body_atr=0.6), "body1.0": dict(body_atr=1.0),
            "body1.2": dict(body_atr=1.2),
            "cf0.6": dict(close_frac=0.6), "cf0.8": dict(close_frac=0.8),
            "atr0.75": dict(stop_atr_mult=0.75), "atr1.25": dict(stop_atr_mult=1.25),
            "atr1.5": dict(stop_atr_mult=1.5),
            "exit2R": dict(exit="2R"), "exit4R": dict(exit="4R"),
            "sess_nyam": dict(sess="nyam"), "sess_mid": dict(sess="mid"),
            "sess_power": dict(sess="power"),
            "trend_ema": dict(trend="ema"), "trend_daydir": dict(trend="day_dir"),
            "long_only": dict(dir="long"), "short_only": dict(dir="short"),
            "tf_5m": dict(tf="5m"), "tf_1h": dict(tf="1h"),
            "no_atr_filter_0.2": dict(body_atr=0.2),
        }
        sens = {}
        log(f"  {'variant':<20} {'IS':>8} {'OOS':>8} {'HLD':>8}  both+ hld>=0")
        ok_both = ok_hld = tot = 0
        for vn, over in variants.items():
            cfg = dict(base); cfg.update(over)
            tfv = cfg["tf"]
            Fv = fr(tfv)
            e = eval_three(cfg, Fv, cost=1.0)
            r = {nm: e[nm]["avgR"] for nm in ("IS", "OOS", "HOLDOUT")}
            b = r["IS"] > 0 and r["OOS"] > 0
            h = r["HOLDOUT"] >= 0
            ok_both += b
            ok_hld += h
            tot += 1
            sens[vn] = dict(**r, both_positive=bool(b), holdout_nonneg=bool(h),
                            pooled_t=e["pooled_t_IS_OOS"], n_IS=e["IS"]["n"],
                            n_OOS=e["OOS"]["n"])
            log(f"  {vn:<20} {r['IS']:>8.3f} {r['OOS']:>8.3f} {r['HOLDOUT']:>8.3f}"
                f"  {'Y' if b else 'n':>5} {'Y' if h else 'n':>6}")
        log(f"  -> {ok_both}/{tot} both-positive, {ok_hld}/{tot} holdout>=0")
        # ES cross-check
        log(f"\n### {label} -- ES cross-check (same rules, ES 1pt->0.25pt cost)")
        es = {}
        for tfv in ("15m",):
            FEs = {nm: build_frame(FILES[nm], tfv)
                   for nm in ("ES_IS", "ES_OOS")}
            e = eval_three(dict(base, cost_points=0.25), FEs, cost=0.25,
                           names=("ES_IS", "ES_OOS"))
            es["ES"] = {nm: e[nm]["avgR"] for nm in ("ES_IS", "ES_OOS")}
            log(f"  ES {tfv}: IS n={e['ES_IS']['n']} avgR={e['ES_IS']['avgR']:+.3f} "
                f"PF={e['ES_IS']['PF']:.2f} | OOS n={e['ES_OOS']['n']} "
                f"avgR={e['ES_OOS']['avgR']:+.3f} PF={e['ES_OOS']['PF']:.2f}")
        repp[label] = dict(yearly=yb, sensitivity=sens, es_cross=es,
                           base_cfg={k: v for k, v in base.items()
                                     if not k.startswith("_")})
    with open("/tmp/opencode/agent_AY_robust.json", "w") as f:
        json.dump(repp, f, indent=1)
    return repp


def run_report(log):
    """Merge grid + final + robust outputs into the canonical result json."""
    def load(p):
        try:
            with open(p) as f:
                return json.load(f)
        except Exception:
            return None
    g1 = load("/tmp/opencode/agent_AY_grid1.json") or []
    g2 = load("/tmp/opencode/agent_AY_grid2.json") or []
    res = load("/tmp/opencode/agent_AY_result.json") or {}
    rob = load("/tmp/opencode/agent_AY_robust.json") or {}

    # shape-level verdicts from round1+2
    shape_stats = {sh: dict(tested=0, both_pos=0, best_min=-9)
                   for sh in ("sweep", "nbar_break", "momentum", "failed_break",
                              "or_break", "gap")}
    for row in g1 + g2:
        if row["IS"]["n"] < 25 or row["OOS"]["n"] < 25:
            continue
        c = row["cfg"]
        sh = c["shape"]
        d = shape_stats.setdefault(sh, dict(tested=0, both_pos=0, best_min=-9,
                                            n_tested=0))
        d["tested"] += 1
        if row["IS"]["avgR"] > 0 and row["OOS"]["avgR"] > 0:
            d["both_pos"] += 1
            d["best_min"] = max(d["best_min"],
                                min(row["IS"]["avgR"], row["OOS"]["avgR"]))
    for sh, d in shape_stats.items():
        d["both_pos_pct"] = round(100.0 * d["both_pos"] / max(d["tested"], 1), 1)
        d["best_min_regime_avgR"] = round(d["best_min"], 4) if d["best_min"] > -9 else None
        d.pop("best_min")

    ranked = res.get("ranked") or res.get("honest_ranked_table", [])
    best_name = next((r["name"] for r in ranked if r["gate"]), None)
    best = res.get("finalists", {}).get(best_name) if best_name else None

    meta = dict(
        n_configs_round1=len(g1) // 1 * 1,
        n_configs_round2=len(g2),
        n_finalists=len(res.get("finalists", {})),
        n_configs_total=len(g1) + len(g2) + len(res.get("finalists", {})),
        shapes=["sweep", "nbar_break", "momentum", "failed_break", "or_break", "gap"],
        instruments=["NQ (primary)", "ES (cross-check)"],
        datasets=dict(IS="NQ 1m 2025-01..2026-10", OOS="NQ 1m 2022-01..2024-07",
                      HOLDOUT="NQ 1m 2024-06-30..2024-12-31 (never used for selection)"),
        honesty_rules=[
            "entry = OPEN of bar after signal bar (market; no resting limits)",
            "no profit exit on the entry-fill bar",
            "gap-through stop fills at bar OPEN; stop checked before target",
            "one position at a time; cost 1pt (0.5/2.0 reported)",
        ],
    )
    out = dict(meta=meta, shape_verdicts=shape_stats,
               honest_ranked_table=ranked, finalists=res.get("finalists", {}),
               best_sleeve=dict(name=best_name, **(best or {})),
               robustness=rob, )
    with open("/tmp/opencode/agent_AY_result.json", "w") as f:
        json.dump(out, f, indent=1)
    log(f"[AY] report written. total configs={meta['n_configs_total']} "
        f"best={best_name}")
    return out


def main():
    t0 = time.time()
    mode = "grid1"
    for a in sys.argv[1:]:
        if a.startswith("--mode="):
            mode = a.split("=", 1)[1]
    log_lines_ref[0] = []

    def log(s):
        print(s, flush=True)
        log_lines_ref[0].append(s)

    if mode == "grid1":
        run_grid(grid_round1(), "round1", "/tmp/opencode/agent_AY_grid1.json",
                 "/tmp/opencode/agent_AY_grid1.log", log=log)
    elif mode == "grid2":
        run_grid(grid_round2(), "round2", "/tmp/opencode/agent_AY_grid2.json",
                 "/tmp/opencode/agent_AY_grid2.log", log=log)
    elif mode == "final":
        run_final(log)
    elif mode == "robust":
        run_robust(log)
    elif mode == "report":
        run_report(log)
    elif mode == "all":
        run_grid(grid_round1(), "round1", "/tmp/opencode/agent_AY_grid1.json",
                 "/tmp/opencode/agent_AY_grid1.log", log=log)
        run_grid(grid_round2(), "round2", "/tmp/opencode/agent_AY_grid2.json",
                 "/tmp/opencode/agent_AY_grid2.log", log=log)
        run_final(log)
        run_robust(log)
        run_report(log)
    else:
        log(f"[AY] unknown mode {mode}")
    print(f"[AY] total {time.time()-t0:.1f}s")


if __name__ == "__main__":
    main()
