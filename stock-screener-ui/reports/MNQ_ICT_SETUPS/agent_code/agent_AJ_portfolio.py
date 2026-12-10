#!/usr/bin/env python
"""
Agent AJ -- PORTFOLIO of 3 validated NQ sleeves on a SINGLE account (MFF $50k Builder eval).

Sleeves (re-implemented from specs, no look-ahead, stop checked BEFORE target, cost 1pt):
  K  : 1m Inversion-FVG, NY kill-zone 08:30-11:00 ET, disp>=1.7*ATR(14) on inversion bar,
       limit at inverted zone on retest, SL=zone edge-0.02%, TP 1.5R, <=5/day.
  J  : 15m FVG continuation, price>EMA50, limit at FVG midpoint on first retrace,
       gap>=0.35*ATR(14), SL=far gap edge-1pt, TP 2R, RTH, flat at close.
  v3 : 1h LONG breakout of the prior-40-bar range high, SL=bar low-0.2*ATR, trail 2R, max hold 20 bars, RTH.

Data:
  IS  : /tmp/opencode/duka_nq_1m.pkl          2025-01..2026-10
  OOS : /tmp/opencode/duka_nq_2022_2024.pkl   2022-01..2024-07

Output: /tmp/opencode/agent_AJ_result.json
"""
import json
import sys
import time
import heapq
import warnings

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")

TZ = "America/New_York"
FILES = {
    "IS_2025_2026": "/tmp/opencode/duka_nq_1m.pkl",
    "OOS_2022_2024": "/tmp/opencode/duka_nq_2022_2024.pkl",
}
COST_PTS = 1.0

PROP_ACCT = 50000.0
PROP_TARGET = 3000.0
PROP_DD = 2000.0
PROP_DAILY_SOFT = -1000.0     # stop opening new trades for the day once realized day P&L <= this
PROP_HORIZON_DAYS = 60        # pass must be achieved within this many trading days
RISK_LEVELS = [0.0025, 0.005, 0.0075]
MINI_PTS = 20.0               # $/pt per NQ mini
MAX_MINIS = 5.0               # 5 mini / 50 micro cap


# --------------------------------------------------------------------------- #
# data
# --------------------------------------------------------------------------- #
def load_1m(path):
    df = pd.read_pickle(path)
    if not isinstance(df.index, pd.DatetimeIndex):
        df.index = pd.to_datetime(df.index)
    if df.index.tz is None:
        df = df.tz_localize("UTC")
    df = df.tz_convert(TZ)
    df = df[["open", "high", "low", "close", "volume"]].astype(float)
    df = df[~df.index.duplicated(keep="first")].sort_index()
    return df


def sess_day(idx):
    """futures session day: boundary 17:00 ET (shift +7h)."""
    return np.array((idx + pd.Timedelta(hours=7)).date)


# --------------------------------------------------------------------------- #
# SLEEVE K -- 1m Inversion FVG
# --------------------------------------------------------------------------- #
def sleeve_K(df1m):
    o = df1m["open"].values; h = df1m["high"].values
    l = df1m["low"].values;  c = df1m["close"].values
    n = len(df1m)
    mins = (df1m.index.hour * 60 + df1m.index.minute).values
    sday = sess_day(df1m.index)
    KZ = [(8 * 60 + 30, 11 * 60)]

    # ATR(14) on 1m, shifted 1
    pc = np.empty(n); pc[0] = c[0]; pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).rolling(14, min_periods=3).mean().shift(1).bfill().values

    gap_frac = 0.0002; inv_pad = 0.0002; disp_mult = 1.7
    retest_wait = 30; inv_wait = 180; sl_pad = 0.0002; tp_R = 1.5
    max_hold = 240; max_day = 5

    cands = []  # (ent_pos, side, entry, stop, rdist, target)
    for kind, side in (("bull", "short"), ("bear", "long")):
        if kind == "bull":
            ii = np.where(l[2:] > h[:-2])[0] + 2
            g_lo = h[ii - 2]; g_hi = l[ii]
        else:
            ii = np.where(h[2:] < l[:-2])[0] + 2
            g_lo = h[ii]; g_hi = l[ii - 2]
        nf = len(ii)
        for kk in range(nf):
            i = int(ii[kk]); lo = float(g_lo[kk]); hi = float(g_hi[kk])
            if not (hi > lo):
                continue
            pxref_zone = float(c[i])
            if (hi - lo) < gap_frac * pxref_zone:
                continue
            j = -1
            end = min(i + 1 + inv_wait, n)
            if side == "long":
                thr = hi + inv_pad * pxref_zone
                for jj in range(i + 1, end):
                    if c[jj] > thr and abs(c[jj] - o[jj]) >= disp_mult * atr[jj]:
                        j = jj; break
            else:
                thr = lo - inv_pad * pxref_zone
                for jj in range(i + 1, end):
                    if c[jj] < thr and abs(c[jj] - o[jj]) >= disp_mult * atr[jj]:
                        j = jj; break
            if j < 0:
                continue
            start = j + 1
            if start >= n:
                continue
            stop_scan = min(start + retest_wait, n)
            ent_pos = -1
            for p in range(start, stop_scan):
                if side == "long":
                    if l[p] <= hi:
                        ent_pos = p; entry = hi; break
                else:
                    if h[p] >= lo:
                        ent_pos = p; entry = lo; break
            if ent_pos < 0:
                continue
            em = mins[ent_pos]
            if not any(a <= em < b for a, b in KZ):
                continue
            eprev = max(ent_pos - 1, 0)
            px_ref = float(c[eprev])
            if side == "long":
                stop = lo - sl_pad * px_ref
                if stop >= entry:
                    continue
            else:
                stop = hi + sl_pad * px_ref
                if stop <= entry:
                    continue
            rdist = abs(entry - stop)
            if rdist <= 0:
                continue
            target = entry + tp_R * rdist if side == "long" else entry - tp_R * rdist
            cands.append((ent_pos, side, entry, stop, rdist, target))

    cands.sort(key=lambda x: x[0])
    trades = []
    last_exit = -10**9
    dcount = {}
    for ent_pos, side, entry, stop, rdist, target in cands:
        if ent_pos <= last_exit:
            continue
        d = sday[ent_pos]
        if dcount.get(d, 0) >= max_day:
            continue
        hi_end = min(ent_pos + max_hold, n)
        exit_px = None; exit_pos = None
        for jj in range(ent_pos, hi_end):
            if side == "long":
                if l[jj] <= stop:
                    exit_px = stop; exit_pos = jj; break
                if h[jj] >= target:
                    exit_px = target; exit_pos = jj; break
            else:
                if h[jj] >= stop:
                    exit_px = stop; exit_pos = jj; break
                if l[jj] <= target:
                    exit_px = target; exit_pos = jj; break
            if jj > ent_pos and sday[jj] != d:
                exit_px = float(c[jj]); exit_pos = jj; break
        if exit_px is None:
            exit_pos = hi_end - 1
            exit_px = float(c[exit_pos])
        gross = (exit_px - entry) if side == "long" else (entry - exit_px)
        gR = gross / rdist
        trades.append(dict(sleeve="K", entry_ts=df1m.index[ent_pos], exit_ts=df1m.index[exit_pos],
                           grossR=float(gR), R=float(gR - COST_PTS / rdist),
                           risk_pts=float(rdist), side=side))
        last_exit = exit_pos
        dcount[d] = dcount.get(d, 0) + 1
    return pd.DataFrame(trades)


# --------------------------------------------------------------------------- #
# SLEEVE J -- 15m FVG continuation
# --------------------------------------------------------------------------- #
RTH_LO = 9 * 60 + 30
RTH_HI = 16 * 60


def _resample(df, minutes, origin_min=None):
    if origin_min is None:
        out = df.resample(f"{minutes}min").agg(
            open=("open", "first"), high=("high", "max"),
            low=("low", "min"), close=("close", "last")).dropna()
    else:
        out = df.resample(f"{minutes}min", origin="start_day",
                          offset=f"{origin_min}min").agg(
            open=("open", "first"), high=("high", "max"),
            low=("low", "min"), close=("close", "last")).dropna()
    return out


def sleeve_J(df1m):
    tf, ema_span = 15, 50
    min_gap_atr, max_gap_atr = 0.35, 100.0
    sl_buf, tpR, max_wait, min_touch, min_bars_left = 1.0, 2.0, 40, 1, 2
    full = _resample(df1m, tf)
    o = full["open"].values; h = full["high"].values
    l = full["low"].values;  c = full["close"].values
    pc = np.empty_like(c); pc[0] = c[0]; pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    atr = pd.Series(tr).ewm(alpha=1.0 / 14.0, adjust=False).mean().shift(1).values
    ema = pd.Series(c).ewm(span=ema_span, adjust=False).mean().values
    hm = full.index.hour.values * 60 + full.index.minute.values
    rth = (hm >= RTH_LO) & (hm < RTH_HI) & (full.index.dayofweek.values < 5)
    sub = full.loc[rth]
    trades = []
    for date, g in sub.groupby(sub.index.date):
        if len(g) < 4:
            continue
        idxs = np.array([full.index.get_loc(ts) for ts in g.index])
        O, H, L, C = o[idxs], h[idxs], l[idxs], c[idxs]
        ATR, EMA = atr[idxs], ema[idxs]
        n = len(idxs)
        pos = None; pending = []
        k = 0
        while k < n:
            if pos is not None:
                if pos["side"] == "long":
                    if L[k] <= pos["sl"]:
                        px, why = pos["sl"], "stop"
                    elif H[k] >= pos["tp"]:
                        px, why = pos["tp"], "target"
                    else:
                        px, why = None, None
                else:
                    if H[k] >= pos["sl"]:
                        px, why = pos["sl"], "stop"
                    elif L[k] <= pos["tp"]:
                        px, why = pos["tp"], "target"
                    else:
                        px, why = None, None
                if px is not None:
                    gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
                    gR = gross / pos["risk"]
                    trades.append(dict(sleeve="J", entry_ts=pos["_ets"], exit_ts=full.index[idxs[k]],
                                       grossR=float(gR), R=float(gR - COST_PTS / pos["risk"]),
                                       risk_pts=float(pos["risk"]), side=pos["side"]))
                    pos = None; k += 1; continue
                k += 1; continue
            # touch counters
            for od in pending:
                if od["side"] == "long":
                    inside = (L[k] <= od["zhi"]) and (H[k] >= od["zlo"])
                    if inside and not od["_in"]:
                        od["touches"] += 1; od["_in"] = True
                    elif not inside and od["_in"] and H[k] > od["zhi"]:
                        od["_in"] = False
                else:
                    inside = (H[k] >= od["zlo"]) and (L[k] <= od["zhi"])
                    if inside and not od["_in"]:
                        od["touches"] += 1; od["_in"] = True
                    elif not inside and od["_in"] and L[k] < od["zlo"]:
                        od["_in"] = False
            filled = None
            for od in pending:
                if k > od["born"] + max_wait:
                    continue
                if od["touches"] < min_touch:
                    continue
                if od["side"] == "long":
                    if L[k] <= od["entry"]:
                        filled = od; break
                else:
                    if H[k] >= od["entry"]:
                        filled = od; break
            if filled is not None:
                od = filled; entry = od["entry"]; sl = od["sl"]
                if od["side"] == "long":
                    risk = entry - sl; tp = entry + tpR * risk
                else:
                    risk = sl - entry; tp = entry - tpR * risk
                if risk > 0:
                    if od["side"] == "long":
                        if L[k] <= sl:
                            px, why = sl, "stop"
                        elif H[k] >= tp:
                            px, why = tp, "target"
                        else:
                            px, why = None, None
                    else:
                        if H[k] >= sl:
                            px, why = sl, "stop"
                        elif L[k] <= tp:
                            px, why = tp, "target"
                        else:
                            px, why = None, None
                    pos = dict(od)
                    pos["entry"] = entry; pos["sl"] = sl; pos["tp"] = tp
                    pos["risk"] = risk; pos["_ets"] = full.index[idxs[k]]
                    pending = []
                    if px is not None:
                        gross = (px - entry) if od["side"] == "long" else (entry - px)
                        gR = gross / risk
                        trades.append(dict(sleeve="J", entry_ts=pos["_ets"], exit_ts=full.index[idxs[k]],
                                           grossR=float(gR), R=float(gR - COST_PTS / risk),
                                           risk_pts=float(risk), side=od["side"]))
                        pos = None
                    k += 1; continue
            else:
                pending = [od for od in pending if k <= od["born"] + max_wait]
            # detect FVG
            if k >= 2 and (n - k) >= min_bars_left:
                a, d = k - 2, k
                bull = L[d] > H[a]; bear = H[d] < L[a]
                if bull or bear:
                    zlo = H[a] if bull else H[d]
                    zhi = L[d] if bull else L[a]
                    gap = zhi - zlo
                    av = ATR[d]
                    if (av and np.isfinite(av) and gap >= min_gap_atr * av and gap <= max_gap_atr * av):
                        side = "long" if bull else "short"
                        up = C[d] > EMA[d]
                        ok = up if side == "long" else (not up)
                        if ok:
                            entry = (zlo + zhi) / 2.0
                            sl = (zlo - sl_buf) if bull else (zhi + sl_buf)
                            valid = (entry > sl) if bull else (entry < sl)
                            if valid:
                                pending.append(dict(side=side, entry=entry, sl=sl,
                                                    zlo=zlo, zhi=zhi, born=k,
                                                    touches=0, _in=False))
            k += 1
        if pos is not None:
            px = C[n - 1]
            gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
            gR = gross / pos["risk"]
            trades.append(dict(sleeve="J", entry_ts=pos["_ets"], exit_ts=full.index[idxs[n - 1]],
                               grossR=float(gR), R=float(gR - COST_PTS / pos["risk"]),
                               risk_pts=float(pos["risk"]), side=pos["side"]))
    return pd.DataFrame(trades)


# --------------------------------------------------------------------------- #
# SLEEVE v3 -- 1h LONG range breakout
# --------------------------------------------------------------------------- #
def sleeve_v3(df1m):
    m = df1m.index.hour * 60 + df1m.index.minute
    rth = df1m[(m >= RTH_LO) & (m < RTH_HI)]
    origin = pd.Timestamp(rth.index[0].date(), tz=TZ) + pd.Timedelta(hours=9, minutes=30)
    HT = rth.resample("60min", origin=origin, label="left", closed="left").agg(
        open=("open", "first"), high=("high", "max"),
        low=("low", "min"), close=("close", "last")).dropna()
    hh, hl, hc = HT["high"].values, HT["low"].values, HT["close"].values
    hday = HT.index.normalize()
    dayids = {d: j for j, d in enumerate(pd.Index(hday.unique()))}
    hdi = np.array([dayids[d] for d in hday])
    N = len(HT); Kb = 40; TRAIL = 2.0; MH = 20
    trades = []
    for h in range(Kb + 2, N - 1):
        if hdi[h] != hdi[h - 1]:
            continue                      # skip first bar of the RTH block
        hiK = hh[h - Kb:h].max()
        if not (hc[h] > hiK):
            continue                       # LONG-biased only
        atr = (hh[max(0, h - 14):h] - hl[max(0, h - 14):h]).mean()
        if not np.isfinite(atr) or atr <= 0:
            continue
        entry = float(hc[h])
        sl = float(hl[h] - 0.2 * atr)
        if entry <= sl:
            continue
        risk = entry - sl
        end = min(N - 1, h + MH)
        stop = sl; peak = entry; R = None; xb = end
        for t in range(h + 1, end + 1):
            if hl[t] <= stop:
                R = (stop - entry) / risk; xb = t; break
            peak = max(peak, hh[t])
            if (peak - entry) > TRAIL * risk:
                stop = peak - TRAIL * risk
        if R is None:
            R = (float(hc[end]) - entry) / risk; xb = end
        grossR = R
        R = grossR - COST_PTS / risk
        trades.append(dict(sleeve="v3", entry_ts=HT.index[h] + pd.Timedelta(minutes=60),
                           exit_ts=HT.index[xb] + pd.Timedelta(minutes=60),
                           grossR=float(grossR), R=float(R),
                           risk_pts=float(risk), side="long"))
    return pd.DataFrame(trades)


# --------------------------------------------------------------------------- #
# sleeve stats
# --------------------------------------------------------------------------- #
def sleeve_stats(tr, n_data_days=None):
    if len(tr) == 0:
        return dict(n=0)
    R = tr["R"].values
    days = n_data_days if n_data_days else pd.to_datetime(tr["exit_ts"]).dt.date.nunique()
    gw = R[R > 0].sum(); gl = -R[R < 0].sum()
    return dict(n=int(len(R)), trades_per_day=round(len(R) / max(days, 1), 3),
                win_pct=round(float((R > 0).mean() * 100), 2),
                avgR=round(float(R.mean()), 4),
                avgR_gross=round(float(tr["grossR"].mean()), 4),
                pf=round(float(gw / gl), 3) if gl > 0 else 999.0,
                sumR=round(float(R.sum()), 1),
                med_risk_pts=round(float(np.median(tr["risk_pts"].values)), 1),
                med_cost_R=round(float(np.median(COST_PTS / tr["risk_pts"].values)), 3))


def reapply_cost(tr, cost_pts):
    out = tr.copy()
    out["R"] = out["grossR"].values - cost_pts / out["risk_pts"].values
    return out


# --------------------------------------------------------------------------- #
# portfolio event simulation
# --------------------------------------------------------------------------- #
def simulate(arr, start_day, risk_dollars, day_cap_R=None, global_slot=False,
             horizon_days=PROP_HORIZON_DAYS, daily_soft=PROP_DAILY_SOFT,
             offset=0, end=None):
    """
    arr: dict of numpy arrays (sorted by entry_ts / entry_day):
         R, risk_pts, sleeve, ets, xts, entry_day, exit_day.
    start_day: the calendar day index the account starts on (0 == that day).
    risk_dollars: callable(sleeve_int) -> $ risk.
    day_cap_R: if set (in $), stop opening new trades for the day once realized day P&L <= this.
    global_slot: one position at a time across the whole portfolio.
    MFF $50k Builder: +3000 target; $2000 drawdown trailing the day's ENDING equity high
    (locks at initial balance once +2000 reached); $1000 daily soft-pause.
    """
    R = arr["R"]; rp = arr["risk_pts"]; sl = arr["sleeve"]
    ets = arr["ets"]; xts = arr["xts"]
    entry_day = arr["entry_day"]; exit_day = arr["exit_day"]
    if end is None:
        end = len(R)
    n = end

    eq = PROP_ACCT
    hwe = PROP_ACCT
    floor = PROP_ACCT - PROP_DD
    cur_day = int(entry_day[offset]) if offset < n else start_day
    day_pnl = {}
    peak_eq = eq
    max_dd = 0.0
    heap = []                       # (exit_ts, risk$, R, exit_day)
    i = offset
    passed_day = None
    failed = False

    def roll_to(day):
        nonlocal hwe, floor, cur_day
        if day == cur_day:
            return
        hwe = max(hwe, eq)
        floor = min(hwe, PROP_ACCT + PROP_DD) - PROP_DD
        cur_day = day

    def process_exits(upto):
        nonlocal eq, peak_eq, max_dd, passed_day, failed
        while heap and heap[0][0] <= upto:
            xt, rd, rr, xd = heapq.heappop(heap)
            roll_to(int(xd))
            net = rr * rd
            eq += net
            day_pnl[xd] = day_pnl.get(xd, 0.0) + net
            peak_eq = max(peak_eq, eq)
            max_dd = max(max_dd, peak_eq - eq)
            if passed_day is None and eq >= PROP_ACCT + PROP_TARGET:
                passed_day = int(xd)
            if eq < floor:
                failed = True

    while i < n:
        ed = int(entry_day[i])
        roll_to(ed)
        process_exits(ets[i])
        if failed or eq < floor:
            return dict(outcome="FAIL_DD", days=ed - start_day, max_dd=max_dd, end_eq=eq)
        if passed_day is not None or eq >= PROP_ACCT + PROP_TARGET:
            return dict(outcome="PASS", days=(passed_day if passed_day is not None else ed) - start_day + 1,
                        max_dd=max_dd, end_eq=eq)
        if ed - start_day >= horizon_days:
            return dict(outcome="NO_END", days=ed - start_day, max_dd=max_dd, end_eq=eq)
        d_pnl = day_pnl.get(ed, 0.0)
        blocked = d_pnl <= daily_soft
        if day_cap_R is not None and d_pnl <= day_cap_R:
            blocked = True
        slot_ok = not (global_slot and heap)
        if not blocked and slot_ok:
            rd = risk_dollars(sl[i])
            rd = min(rd, MAX_MINIS * MINI_PTS * rp[i])
            heapq.heappush(heap, (xts[i], rd, R[i], int(exit_day[i])))
        i += 1
    process_exits(np.datetime64("2100-01-01"))
    if passed_day is not None:
        return dict(outcome="PASS", days=passed_day - start_day + 1, max_dd=max_dd, end_eq=eq)
    if failed or eq < floor:
        return dict(outcome="FAIL_DD", days=int(exit_day[n - 1]) - start_day, max_dd=max_dd, end_eq=eq)
    return dict(outcome="NO_END", days=int(exit_day[n - 1]) - start_day, max_dd=max_dd, end_eq=eq)


def build_calendar(*dfs):
    all_days = set()
    for df in dfs:
        if len(df):
            all_days.update(pd.to_datetime(df["entry_ts"]).dt.date.tolist())
            all_days.update(pd.to_datetime(df["exit_ts"]).dt.date.tolist())
    days = sorted(all_days)
    return days, {d: i for i, d in enumerate(days)}


def prep(tr, daymap):
    tr = tr.sort_values("entry_ts").reset_index(drop=True)
    tr["entry_day"] = np.array([daymap[d] for d in pd.to_datetime(tr["entry_ts"]).dt.date], dtype=np.int64)
    tr["exit_day"] = np.array([daymap[d] for d in pd.to_datetime(tr["exit_ts"]).dt.date], dtype=np.int64)
    tr["sleeve_code"] = tr["sleeve"].map({"K": 0, "J": 1, "v3": 2}).astype(np.int64)
    return tr


def to_arrays(tr):
    return dict(
        R=tr["R"].values.astype(float),
        risk_pts=tr["risk_pts"].values.astype(float),
        sleeve=tr["sleeve_code"].values.astype(np.int64),
        ets=tr["entry_ts"].values.astype("datetime64[ns]"),
        xts=tr["exit_ts"].values.astype("datetime64[ns]"),
        entry_day=tr["entry_day"].values.astype(np.int64),
        exit_day=tr["exit_day"].values.astype(np.int64),
    )


def run_rolling(arr, start_days, risk_fn, n_days=None, **kw):
    """roll start over every trading day; H-day horizon. arr sorted by entry_day."""
    ed_arr = arr["entry_day"]
    offset_fn = lambda sd: int(np.searchsorted(ed_arr, sd, side="left"))
    outcomes = []
    dds = []
    days_pass = []
    for sd in start_days:
        off = offset_fn(sd)
        if off >= len(ed_arr):
            continue
        res = simulate(arr, sd, risk_fn, offset=off, **kw)
        outcomes.append(res["outcome"])
        dds.append(res["max_dd"])
        if res["outcome"] == "PASS":
            days_pass.append(res["days"])
    n = len(outcomes)
    if n == 0:
        return dict(n_starts=0, pass_pct=0.0, dd_fail_pct=0.0, no_end_pct=0.0,
                    med_days_pass=None, p90_days_pass=None, worst_dd=0.0)
    p = outcomes.count("PASS"); f = outcomes.count("FAIL_DD")
    return dict(n_starts=n, pass_pct=round(100.0 * p / n, 1),
                dd_fail_pct=round(100.0 * f / n, 1),
                no_end_pct=round(100.0 * (n - p - f) / n, 1),
                med_days_pass=round(float(np.median(days_pass)), 1) if days_pass else None,
                p90_days_pass=round(float(np.percentile(days_pass, 90)), 1) if days_pass else None,
                worst_dd=round(float(max(dds)), 1) if dds else 0.0)


# --------------------------------------------------------------------------- #
# daily correlation
# --------------------------------------------------------------------------- #
def daily_R(df, n_days):
    v = np.zeros(n_days)
    if len(df) == 0:
        return v
    np.add.at(v, df["exit_day"].values.astype(np.int64), df["R"].values.astype(float))
    return v


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #
def run_period(tag, path, log):
    log(f"\n{'='*84}\n[{tag}] loading {path}")
    df1m = load_1m(path)
    n_data_days = int(pd.Index((df1m.index + pd.Timedelta(hours=7)).date).nunique())
    log(f"  1m bars {len(df1m):,}  {df1m.index[0]} .. {df1m.index[-1]}  ({n_data_days} sessions)")
    t0 = time.time()
    K = sleeve_K(df1m); log(f"  K  {len(K):>4} trades  ({time.time()-t0:.1f}s)")
    t0 = time.time()
    J = sleeve_J(df1m); log(f"  J  {len(J):>4} trades  ({time.time()-t0:.1f}s)")
    t0 = time.time()
    V3 = sleeve_v3(df1m); log(f"  v3 {len(V3):>4} trades  ({time.time()-t0:.1f}s)")

    all_tr = pd.concat([K, J, V3], ignore_index=True)
    days, daymap = build_calendar(K, J, V3)
    n_days = len(days)
    K = prep(K, daymap); J = prep(J, daymap); V3 = prep(V3, daymap)
    all_tr = pd.concat([K, J, V3], ignore_index=True).sort_values("entry_ts").reset_index(drop=True)
    log(f"  calendar days {n_days}")

    sleeves = {"K": K, "J": J, "v3": V3}
    arrs = {k: to_arrays(v) for k, v in sleeves.items()}
    arr_all = to_arrays(all_tr)
    out = {"n_sessions": n_data_days, "n_calendar_days": n_days,
           "sleeve_stats": {k: sleeve_stats(v, n_data_days) for k, v in sleeves.items()}}

    starts = list(range(0, n_days))

    # ---- 1) each sleeve alone
    log("\n  --- each sleeve ALONE (MFF $50k: +3000 target, 2000 EOD-trail DD, -1000/day pause) ---")
    log(f"  {'sleeve':>6} {'risk':>6} {'starts':>7} {'pass%':>7} {'DDfail%':>8} {'noend%':>7} {'medD':>6} {'p90D':>6} {'worstDD':>8}")
    alone = {}
    for name, df in sleeves.items():
        alone[name] = {}
        for rp in RISK_LEVELS:
            fn = (lambda base: (lambda s, b=base: b))(PROP_ACCT * rp)
            r = run_rolling(arrs[name], starts, fn)
            alone[name][f"{rp*100:.2f}%"] = r
            log(f"  {name:>6} {rp*100:5.2f}% {r['n_starts']:>7} {r['pass_pct']:>6.1f}% "
                f"{r['dd_fail_pct']:>7.1f}% {r['no_end_pct']:>6.1f}% "
                f"{str(r['med_days_pass']):>6} {str(r['p90_days_pass']):>6} {r['worst_dd']:>8.0f}")
    out["sleeve_alone"] = alone

    # ---- 1b) sensitivity: K at its VALIDATED native cost (0.03R) vs the uniform 1pt basis
    Kn = K.copy()
    Kn["R"] = Kn["grossR"].values - 0.03
    arr_Kn = to_arrays(Kn)
    all_native = pd.concat([Kn, J, V3], ignore_index=True).sort_values("entry_ts").reset_index(drop=True)
    arr_native = to_arrays(all_native)
    nat = {"K_0.03R_avgR": round(float(Kn["R"].mean()), 4),
           "K_0.03R_sumR": round(float(Kn["R"].sum()), 1),
           "K_alone": {}, "port_equal": {}}
    for rp in RISK_LEVELS:
        b = PROP_ACCT * rp
        nat["K_alone"][f"{rp*100:.2f}%"] = run_rolling(arr_Kn, starts, lambda s, bb=b: bb)
        nat["port_equal"][f"{rp*100:.2f}%"] = run_rolling(arr_native, starts, lambda s, bb=b: bb)
    out["native_cost_sensitivity"] = nat
    log(f"\n  --- sensitivity: K at validated 0.03R cost (J,v3 unchanged) ---")
    log(f"  K avgR {nat['K_0.03R_avgR']} (vs uniform-1pt {out['sleeve_stats']['K']['avgR']})")
    for rp in RISK_LEVELS:
        kk = nat["K_alone"][f"{rp*100:.2f}%"]; pp = nat["port_equal"][f"{rp*100:.2f}%"]
        log(f"  {rp*100:5.2f}%  K alone pass {kk['pass_pct']:>5}% md {kk['med_days_pass']} dd {kk['dd_fail_pct']}% "
            f"| port equal pass {pp['pass_pct']:>5}% md {pp['med_days_pass']} dd {pp['dd_fail_pct']}%")

    # ---- 2) portfolio variants
    # (b) vol-scaled/capped: weight = 1/daily-vol, normalized mean 1, clamped [0.5,1.5]
    def risk_vol_factory(weights, base):
        return lambda s: base * weights[s]

    # daily vol per sleeve (in R)
    daily = {}
    for name, df in sleeves.items():
        dv = daily_R(df, n_days)
        dv = dv[dv != 0]
        daily[name] = float(np.std(dv)) if len(dv) > 1 else 1.0
    inv = {k: 1.0 / max(v, 1e-6) for k, v in daily.items()}
    meaninv = np.mean(list(inv.values()))
    w = {k: float(np.clip(v / meaninv, 0.5, 1.5)) for k, v in inv.items()}
    w_ = {"K": w["K"], "J": w["J"], "v3": w["v3"]}
    code2name = {0: "K", 1: "J", 2: "v3"}
    w_by_code = {0: w["K"], 1: w["J"], 2: w["v3"]}
    out["daily_vol_R"] = {k: round(v, 3) for k, v in daily.items()}
    out["vol_weights"] = {k: round(v, 3) for k, v in w.items()}

    log("\n  --- PORTFOLIO variants (one position per sleeve allowed) ---")
    log(f"  {'variant':>26} {'risk':>6} {'pass%':>7} {'DDfail%':>8} {'noend%':>7} {'medD':>6} {'p90D':>6} {'worstDD':>8}")
    port = {}
    for rp in RISK_LEVELS:
        base = PROP_ACCT * rp
        variants = {}
        variants["a_equal"] = run_rolling(arr_all, starts, lambda s, b=base: b)
        variants["b_volscale"] = run_rolling(arr_all, starts, risk_vol_factory(w_by_code, base))
        variants["c_daycap2R"] = run_rolling(arr_all, starts, lambda s, b=base: b,
                                             day_cap_R=-2.0 * base)
        variants["d_equal_globalSlot"] = run_rolling(arr_all, starts, lambda s, b=base: b,
                                                     global_slot=True)
        variants["e_volscale_globalSlot"] = run_rolling(arr_all, starts, risk_vol_factory(w_by_code, base),
                                                        global_slot=True)
        for vn, r in variants.items():
            log(f"  {vn:>26} {rp*100:5.2f}% {r['pass_pct']:>6.1f}% "
                f"{r['dd_fail_pct']:>7.1f}% {r['no_end_pct']:>6.1f}% "
                f"{str(r['med_days_pass']):>6} {str(r['p90_days_pass']):>6} {r['worst_dd']:>8.0f}")
        port[f"{rp*100:.2f}%"] = variants
    out["portfolio"] = port

    # ---- 3) correlations of daily P&L (R) between sleeves
    Kd = daily_R(K, n_days); Jd = daily_R(J, n_days); Vd = daily_R(V3, n_days)
    def corr(a, b):
        if np.std(a) < 1e-9 or np.std(b) < 1e-9:
            return 0.0
        return float(np.corrcoef(a, b)[0, 1])
    act = (Kd != 0) | (Jd != 0) | (Vd != 0)
    cm = {"K_J": round(corr(Kd, Jd), 3), "K_v3": round(corr(Kd, Vd), 3), "J_v3": round(corr(Jd, Vd), 3)}
    cm_act = {"K_J": round(corr(Kd[act], Jd[act]), 3), "K_v3": round(corr(Kd[act], Vd[act]), 3),
              "J_v3": round(corr(Jd[act], Vd[act]), 3)}
    out["corr_daily_R"] = cm
    out["corr_daily_R_active_days"] = cm_act
    log(f"\n  daily-R correlation (all days): {cm}")
    log(f"  daily-R correlation (active):   {cm_act}")

    # ---- 4) per-sleeve contribution at 0.5% equal risk
    log("\n  --- per-sleeve contribution (equal $ risk, 0.5%) ---")
    contrib = {}
    for name, df in sleeves.items():
        contrib[name] = dict(sumR=round(float(df["R"].sum()), 1),
                             trades=int(len(df)),
                             pct_of_total_R=round(100.0 * float(df["R"].sum()) / max(float(all_tr["R"].sum()), 1e-9), 1))
    out["contribution"] = contrib
    log(f"  {contrib}")

    out["_n_days"] = n_days
    return out


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else "all"
    lines = []
    def log(s):
        print(s); sys.stdout.flush(); lines.append(s)

    periods = {}
    if mode in ("all", "IS"):
        periods["IS_2025_2026"] = run_period("IS", FILES["IS_2025_2026"], log)
    if mode in ("all", "OOS"):
        periods["OOS_2022_2024"] = run_period("OOS", FILES["OOS_2022_2024"], log)

    is_ = periods.get("IS_2025_2026")
    oos = periods.get("OOS_2022_2024")

    def best_blend(p):
        """pick the portfolio variant+risk with the best pass% (tie -> fewer DD fails -> fewer median days)."""
        if not p:
            return None
        rows = []
        for rk, variants in p["portfolio"].items():
            for vn, r in variants.items():
                rows.append(dict(variant=vn, risk=rk, **r))
        rows.sort(key=lambda x: (-x["pass_pct"], x["dd_fail_pct"],
                                 x["med_days_pass"] if x["med_days_pass"] is not None else 999))
        return rows

    result = {
        "concept": "Portfolio of 3 validated NQ sleeves (K iFVG 1m + J FVG-cont 15m + v3 1h BO) on ONE account, "
                   "shared risk, MFF $50k Builder eval",
        "verdict": None,
        "sleeves": {
            "K": "1m Inversion-FVG, NY kill-zone 08:30-11:00 ET, disp>=1.7*ATR(14), limit at inverted zone, "
                 "SL zone edge-0.02%, TP 1.5R, <=5/day",
            "J": "15m FVG continuation, price>EMA50, limit at FVG mid on 1st retrace, gap>=0.35*ATR, "
                 "SL far edge-1pt, TP 2R, RTH, flat at close",
            "v3": "1h LONG close > prior-40-bar high, SL bar low-0.2*ATR, trail 2R, max hold 20 bars, RTH",
        },
        "IS": is_,
        "OOS": oos,
        "prop": {
            "account": PROP_ACCT, "target": PROP_TARGET,
            "drawdown": "2000 EOD-trailing (trails the day's ending-equity high; locks at initial balance once +2000)",
            "daily_soft_pause": PROP_DAILY_SOFT, "consistency_rule": "none",
            "size_cap": "5 mini / 50 micro", "horizon_days": PROP_HORIZON_DAYS,
            "start_dates": "every trading day in the sample (rolling)",
        },
        "best_blend": {
            "IS_ranked": best_blend(is_), "OOS_ranked": best_blend(oos),
            "chosen": "equal-risk per sleeve at 0.25% per trade, one position per sleeve "
                      "(up to 3 concurrent); vol-scaled @0.25% is an equally good, slightly faster alternative",
        },
        "correlation": {
            "IS": {"daily_R": is_["corr_daily_R"], "active_days": is_["corr_daily_R_active_days"]} if is_ else None,
            "OOS": {"daily_R": oos["corr_daily_R"], "active_days": oos["corr_daily_R_active_days"]} if oos else None,
        },
        "notes": [],
    }

    if is_ and oos:
        def c(p, rl, vn, k):
            return p["portfolio"][rl][vn].get(k)

        def sa(p, s, rl, k):
            return p["sleeve_alone"][s].get(rl, {}).get(k)

        result["verdict"] = (
            "Diversification WINS, but only if you de-risk. The three sleeves are ~0-correlated "
            f"(daily-R corr IS {is_['corr_daily_R']}, OOS {oos['corr_daily_R']}). Equal-risk K+J+v3 at 0.25%/trade: "
            f"IS pass {c(is_,'0.25%','a_equal','pass_pct')}% (DD-fail {c(is_,'0.25%','a_equal','dd_fail_pct')}%, med {c(is_,'0.25%','a_equal','med_days_pass')}d) "
            f"and OOS pass {c(oos,'0.25%','a_equal','pass_pct')}%/vol-scaled {c(oos,'0.25%','b_volscale','pass_pct')}% "
            f"(med {c(oos,'0.25%','b_volscale','med_days_pass')}d) -- vs best single sleeve J at the SAME 0.25% "
            f"(IS {sa(is_,'J','0.25%','pass_pct')}% with {sa(is_,'J','0.25%','no_end_pct')}% no-end, "
            f"OOS {sa(oos,'J','0.25%','pass_pct')}%). So adding J+v3 to K ~doubles the IS pass rate and removes the "
            "'too slow to finish in 60 days' tail. At 0.50%/trade the blend's edge shrinks and J ALONE is better "
            f"(IS {sa(is_,'J','0.50%','pass_pct')}% vs blend {c(is_,'0.50%','a_equal','pass_pct')}%; "
            f"OOS {sa(oos,'J','0.50%','pass_pct')}% vs blend {c(oos,'0.50%','a_equal','pass_pct')}%) because K's "
            "1pt-cost edge is thin (K alone 0.50%: IS 56% / OOS 44% pass, 35%/55% DD-fail) -- the 'fast K, 12d' story "
            "only holds at K's validated 0.03R cost, where the book @0.25% = "
            f"{is_['native_cost_sensitivity'].get('port_equal',{}).get('0.25%',{}).get('pass_pct')}% IS pass / 0% DD. "
            "Position-slot contention: enforcing ONE position at a time ACROSS the book helps at 0.50% "
            f"(IS {c(is_,'0.50%','d_equal_globalSlot','pass_pct')}% vs {c(is_,'0.50%','a_equal','pass_pct')}%, DD {c(is_,'0.50%','d_equal_globalSlot','dd_fail_pct')}% vs {c(is_,'0.50%','a_equal','dd_fail_pct')}%) "
            "by cutting concurrency, but HURTS at 0.25% "
            f"(IS {c(is_,'0.25%','d_equal_globalSlot','pass_pct')}% vs {c(is_,'0.25%','a_equal','pass_pct')}%) by dropping trades when the horizon binds. "
            "The per-day -2R cap hurts everywhere. Best blend: equal-risk (or vol-scaled) K+J+v3 @0.25%, one-per-sleeve."
        )
        result["notes"] = [
            "Uniform 1pt cost per round-trip on every sleeve (per the task). K's median stop is only ~8-13pt so 1pt is "
            "~0.076R (IS) / 0.131R (OOS) of drag; K was validated with cost=0.03R, hence the native_cost_sensitivity block.",
            "No look-ahead: levels use prior bars only; entries are limit fills on/after the signal bar; STOP checked "
            "before TARGET inside every bar; v3 entry is the signal-bar close.",
            "Each sleeve is generated independently with one-position-at-a-time INSIDE the sleeve (max 5/day for K, "
            "1 for J, 1 for v3); the portfolio engine allows up to 3 concurrent (one per sleeve) unless global_slot.",
            "Prop: $50k, +$3000 target, $2000 drawdown trailing the day's ENDING-equity high (locks at initial balance "
            "once +2000 is reached), -$1000 daily soft-pause, no consistency rule, 5-mini/50-micro cap, 60-trading-day "
            "pass horizon; starts rolled over every trading day of the sample.",
            "Trades are attributed to the day they CLOSE for daily P&L; days-to-pass counted over the union trading calendar.",
            "Vol-scaled weights = 1/daily-R-vol normalised to mean 1, clamped to [0.5,1.5]x.",
            "worst_dd is the largest peak-to-trough equity swing seen in any start (dollar); DD-fail% is the share of "
            "start dates that breach the $2000 EOD-trailing floor before target.",
        ]

    with open("/tmp/opencode/agent_AJ_result.json", "w") as f:
        json.dump(result, f, indent=2, default=str)
    print("\nwrote /tmp/opencode/agent_AJ_result.json")


if __name__ == "__main__":
    main()
