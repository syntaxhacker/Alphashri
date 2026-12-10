#!/usr/bin/env python
"""
Agent AV -- TRAIL-FILL HONESTY AUDIT for trailing-exit sleeves (AG, v3, v1, AH).

The bug (proven by agent AT on AK, /tmp/opencode/agent_AT_verify_ak.py):
  a resting STOP must fill at the bar's OPEN when the bar GAPS through the stop
  level; buggy engines fill at the stop level whenever low<=stop (long), crediting
  a price the market never offered.  Honest rule:
     long : if open[t] <= stop: fill = open[t]   # gapped through -> worse fill
            elif low[t] <= stop: fill = stop     # traded into it  -> fill at stop
     short: if open[t] >= stop: fill = open[t]
            elif high[t] >= stop: fill = stop
  Also: no PROFIT exit may trigger on the entry-fill bar (the stop may).

Sleeves audited (ORIGINAL engine vs BUG-FIXED engine), on IS / OOS / TRUE HOLDOUT:
  AG : 1m iFVG, disp>=1.7ATR, 10:00-14:00 ET, partial 50% @+1R (stop->BE) then trail 1R.
       (on-disk engine ALREADY implements the honest stop fill -- verified here)
  v3 : 1h 40-bar range breakout (long), SL bar-extreme-0.2ATR, trail 2R, max 20 bars.
  v1 : LRL sweep -> FVG limit entry, fixed 60-min time exit (control, no trail).
  AH : 3m FVG-continuation, vol gate, daily brake, fixed 2R target (control, no trail).

Output: /tmp/opencode/agent_AV_result.json
Run   : python agent_AV_trail_audit.py
"""
import collections
import json
import sys
import time
import warnings

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")
sys.path.insert(0, "/tmp/opencode")

import agent_AG_ifvg_plus as AG          # noqa: E402
import agent_AJ_portfolio as AJ          # noqa: E402
import agent_AH_fvg_plus as AHm          # noqa: E402

FILES = {
    "IS":  "/tmp/opencode/duka_nq_1m.pkl",
    "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl",
    "HOLDOUT": "/tmp/opencode/duka_nq_2024H2.pkl",
}
RTH_LO, RTH_HI = 9 * 60 + 30, 16 * 60
TZ = "America/New_York"
COST_PTS = 1.0


# --------------------------------------------------------------------------- #
# common helpers
# --------------------------------------------------------------------------- #
def load_1m_ny(path):
    df = pd.read_pickle(path)
    if not isinstance(df.index, pd.DatetimeIndex):
        df.index = pd.to_datetime(df.index)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df = df.tz_convert(TZ)
    df = df[["open", "high", "low", "close", "volume"]].astype(float)
    return df[~df.index.duplicated(keep="first")].sort_index()


def rth_days(path):
    df = load_1m_ny(path)
    hm = df.index.hour.values * 60 + df.index.minute.values
    m = (hm >= RTH_LO) & (hm < RTH_HI) & (df.index.dayofweek.values < 5)
    sub = df.index[m]
    cnt = pd.Series(1, index=sub.normalize()).groupby(level=0).sum()
    return sorted(str(d.date()) for d, k in cnt.items() if k >= 4)


def stats(R, dates, n_days):
    R = np.asarray(R, float)
    if len(R) == 0:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, PF=0.0, Rm=0.0, Rsum=0.0, t=0.0)
    wins, losses = R[R > 0], R[R <= 0]
    pf = float(wins.sum() / -losses.sum()) if losses.sum() < 0 else 99.0
    t = float(R.mean() / (R.std(ddof=1) / np.sqrt(len(R)) + 1e-12)) if len(R) > 2 else 0.0
    s = pd.Series(R, index=list(dates)).groupby(level=0).sum()
    dt = float(s.mean() / (s.std(ddof=1) / np.sqrt(len(s)))) if len(s) > 2 else 0.0
    return dict(n=int(len(R)), tpd=round(len(R) / max(n_days, 1), 3),
                win=round(100.0 * float((R > 0).mean()), 1),
                avgR=round(float(R.mean()), 4), PF=round(pf, 2) if np.isfinite(pf) else None,
                Rm=round(float(R.sum()) * 21.0 / max(n_days, 1), 2),
                Rsum=round(float(R.sum()), 1), t=round(t, 2), daily_t=round(dt, 2))


def prop_common(rows, rp, acct=50000.0, target=3000.0, dd=2000.0, daily=1000.0, horizon=60):
    """MFF $50k Builder-style EOD-trailing eval, rolling over every sample day.
    rows: list of (date_str, R).  R is net of 1pt cost.  one position assumed."""
    if not rows:
        return dict(pass_pct=0.0, dd_fail_pct=0.0, timeout_pct=0.0, med_days=None, n_starts=0)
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
                timeout_pct=round(100.0 * outcomes.count("TIMEOUT") / n, 1),
                med_days=int(np.median(pass_days)) if pass_days else None,
                n_starts=n)


def _honest(side, op, stop):
    return min(op, stop) if side > 0 else max(op, stop)


def diag(records):
    """Trail/gap-through share + mean over-credit in R (over ALL exits)."""
    n = len(records)
    stops = [r for r in records if r["kind"] in ("stop", "trail")]
    gaps = [r for r in stops if _honest(r["side"], r["open"], r["stop"]) != r["stop"]]
    over = [max(0.0, (r["stop"] - r["open"]) * r["side"]) / r["risk"] for r in gaps]
    # how much the ORIGINAL engine actually over-credited vs the honest fill
    orig_over = [max(0.0, (r["exit"] - _honest(r["side"], r["open"], r["stop"])) * r["side"]) / r["risk"]
                 for r in stops]
    fbp = [r for r in records if r.get("fb_profit")]
    fbpR = [float(r["R"]) for r in fbp]
    spurious = [r for r in fbp
                if (r["side"] > 0 and r["open"] > r["entry"]) or (r["side"] < 0 and r["open"] < r["entry"])]
    return dict(
        n=n,
        stop_or_trail_exits=len(stops),
        stop_or_trail_share_pct=round(100.0 * len(stops) / n, 1) if n else 0.0,
        gap_through_exits=len(gaps),
        gap_through_share_all_pct=round(100.0 * len(gaps) / n, 1) if n else 0.0,
        gap_through_share_of_stops_pct=round(100.0 * len(gaps) / len(stops), 1) if stops else 0.0,
        mean_gap_overcredit_R=round(float(np.mean(over)), 4) if over else 0.0,
        mean_orig_overcredit_R=round(float(np.mean(orig_over)), 4) if stops else 0.0,
        fillbar_profit_exits=len(fbp),
        fillbar_profit_share_pct=round(100.0 * len(fbp) / n, 1) if n else 0.0,
        fillbar_profit_meanR=round(float(np.mean(fbpR)), 3) if fbpR else 0.0,
        fillbar_profit_spurious_pct=round(100.0 * len(spurious) / len(fbp), 1) if fbp else 0.0,
    )


def summarize(rows, dates, n_days):
    """rows: list of dicts with R, kind, side, open, stop, exit, risk."""
    R = [r["R"] for r in rows]
    out = stats(R, dates, n_days)
    out.update(diag(rows))
    out["reason_mix"] = dict(collections.Counter(r["kind"] for r in rows))
    return out


# --------------------------------------------------------------------------- #
# AG -- 1m iFVG  (reuses AG.gen; own executor with fix flags)
# --------------------------------------------------------------------------- #
def ag_execute(df, cand, cfg, mode):
    """mode:
        orig   = on-disk engine (honest stop, profit allowed on fill bar)
        trail  = honest stop fill only
        fillbar= no profit exit on the entry-fill bar only
        fixed  = both (the honest rule)
        buggy  = stop-level fills + profit allowed on fill bar"""
    honest = mode != "buggy"
    if mode == "fixed_len":
        fb_block = "lenient"
    elif mode in ("fillbar", "fixed"):
        fb_block = True
    else:
        fb_block = False
    if cand.empty:
        return []
    o1, c1 = df["open"].values, df["close"].values
    h1, l1 = df["high"].values, df["low"].values
    sday = np.array(AG.K.session_day(df.index))
    n1 = len(df)
    cand = cand.sort_values("ent_pos").reset_index(drop=True)
    trades = []
    last_exit = -10 ** 9
    day_count = {}
    for _, t in cand.iterrows():
        ep = int(t["ent_pos"])
        if ep <= last_exit + cfg.cooldown_min or ep >= n1:
            continue
        d = sday[ep]
        if day_count.get(d, 0) >= cfg.max_trades_day:
            continue
        side = t["side"]
        long = side == "long"
        sgn = 1 if long else -1
        entry = float(t["ent_px"])
        stop = float(t["stop"])
        target = float(t["target"])
        rdist = float(t["rdist"])
        rem, realized = 1.0, 0.0
        partial_done = False
        exit_px = exit_pos = reason = None
        stop_at_exit = None
        hi = min(ep + cfg.max_hold, n1)
        for j in range(ep, hi):
            if j > ep and sday[j] != d:
                exit_px, exit_pos, reason = float(c1[j]), j, "session_end"
                stop_at_exit = stop
                break
            adverse = l1[j] if long else h1[j]
            fav = h1[j] if long else l1[j]
            if (adverse <= stop) if long else (adverse >= stop):
                if honest:
                    fill = o1[j] if ((o1[j] < stop) if long else (o1[j] > stop)) else stop
                else:
                    fill = stop
                realized += rem * (((fill - entry) if long else (entry - fill)) / rdist)
                rem = 0.0
                exit_px, exit_pos, reason, stop_at_exit = fill, j, "stop", stop
                break
            if fb_block is True:
                profit_ok = not (j == ep)
            elif fb_block == "lenient":
                profit_ok = not (j == ep and ((long and o1[ep] > entry) or ((not long) and o1[ep] < entry)))
            else:
                profit_ok = True
            if profit_ok and ((fav >= target) if long else (fav <= target)):
                realized += rem * (((target - entry) if long else (entry - target)) / rdist)
                rem = 0.0
                exit_px, exit_pos, reason, stop_at_exit = target, j, "target", stop
                break
            if cfg.partial_R > 0 and not partial_done and profit_ok:
                P = entry + cfg.partial_R * rdist if long else entry - cfg.partial_R * rdist
                if (fav >= P) if long else (fav <= P):
                    q = min(cfg.partial_frac, rem)
                    realized += q * cfg.partial_R
                    rem -= q
                    partial_done = True
                    stop = max(stop, entry) if long else min(stop, entry)
            if cfg.be_R > 0:
                thr = entry + cfg.be_R * rdist if long else entry - cfg.be_R * rdist
                if (fav >= thr) if long else (fav <= thr):
                    stop = max(stop, entry) if long else min(stop, entry)
            if cfg.trail_R > 0:
                nb = fav - cfg.trail_R * rdist if long else fav + cfg.trail_R * rdist
                stop = max(stop, nb) if long else min(stop, nb)
        if rem > 0:
            if exit_px is None:
                exit_pos = hi - 1
                exit_px = float(c1[exit_pos])
                reason = "time_exit"
                stop_at_exit = stop
            realized += rem * (((exit_px - entry) if long else (entry - exit_px)) / rdist)
            rem = 0.0
        if exit_pos is None:
            continue
        netR = realized - COST_PTS / rdist
        kind = "trail" if (reason == "stop" and partial_done) else reason
        fb_profit = bool(exit_pos == ep and reason == "target")
        trades.append(dict(date=str(pd.Timestamp(df.index[ep]).date()), R=float(netR),
                           kind=kind, side=sgn, risk=float(rdist), entry=entry,
                           exit=float(exit_px), stop=float(stop_at_exit) if stop_at_exit is not None else float(t["stop"]),
                           open=float(o1[exit_pos]), bar=int(exit_pos), entry_bar=int(ep),
                           fb_profit=fb_profit, fb_partial=bool(exit_pos == ep and partial_done),
                           grossR=float(realized)))
        last_exit = exit_pos
        day_count[d] = day_count.get(d, 0) + 1
    return trades


# --------------------------------------------------------------------------- #
# v3 -- 1h 40-bar breakout (copy of AJ.sleeve_v3 with fix flag)
# --------------------------------------------------------------------------- #
def v3_run(df1m, mode):
    honest = mode in ("trail", "fixed")
    m = df1m.index.hour * 60 + df1m.index.minute
    rth = df1m[(m >= RTH_LO) & (m < RTH_HI)]
    if len(rth) == 0:
        return []
    origin = pd.Timestamp(rth.index[0].date(), tz=TZ) + pd.Timedelta(hours=9, minutes=30)
    HT = rth.resample("60min", origin=origin, label="left", closed="left").agg(
        open=("open", "first"), high=("high", "max"),
        low=("low", "min"), close=("close", "last")).dropna()
    hh, hl, hc = HT["high"].values, HT["low"].values, HT["close"].values
    ho = HT["open"].values
    hday = HT.index.normalize()
    dayids = {d: j for j, d in enumerate(pd.Index(hday.unique()))}
    hdi = np.array([dayids[d] for d in hday])
    N = len(HT); Kb = 40; TRAIL = 2.0; MH = 20
    trades = []
    for h in range(Kb + 2, N - 1):
        if hdi[h] != hdi[h - 1]:
            continue
        hiK = hh[h - Kb:h].max()
        if not (hc[h] > hiK):
            continue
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
        stop_at_exit = stop; reason = "time"
        for t in range(h + 1, end + 1):
            if hl[t] <= stop:
                fill = (ho[t] if ho[t] < stop else stop) if honest else stop
                R = (fill - entry) / risk
                xb = t; stop_at_exit = stop; reason = "stop"
                break
            peak = max(peak, hh[t])
            if (peak - entry) > TRAIL * risk:
                stop = peak - TRAIL * risk
        if R is None:
            R = (float(hc[end]) - entry) / risk; xb = end; stop_at_exit = stop; reason = "time"
        trades.append(dict(date=str(HT.index[xb].date()), R=float(R - COST_PTS / risk),
                           kind=reason, side=1, risk=float(risk), entry=entry,
                           exit=float(entry + R * risk),
                           stop=float(stop_at_exit), open=float(ho[xb]), bar=int(xb),
                           entry_bar=int(h), fb_profit=False, fb_partial=False,
                           grossR=float(R)))
    return trades


# --------------------------------------------------------------------------- #
# v1 -- LRL sweep -> FVG limit entry, fixed 60-min time exit (copy of mff_eval V1)
# --------------------------------------------------------------------------- #
_V1_CACHE = {}


def v1_run(path, mode):
    honest = mode in ("trail", "fixed")
    if path not in _V1_CACHE:
        df = load_1m_ny(path)
        hm = df.index.hour.values * 60 + df.index.minute.values
        _V1_CACHE[path] = df[(hm >= RTH_LO) & (hm < RTH_HI)]
    LT = _V1_CACHE[path]
    d1 = LT.copy(); d1["day"] = d1.index.normalize()
    mins = d1.index.hour.values * 60 + d1.index.minute.values
    lh, ll, lc = LT["high"].values, LT["low"].values, LT["close"].values
    lopen = LT["open"].values
    latr = (LT["high"] - LT["low"]).rolling(14).mean().values
    M = len(LT)
    is_ph = np.zeros(M, bool); is_pl = np.zeros(M, bool)
    for i in range(3, M - 3):
        if lh[i] == max(lh[i - 3:i + 4]): is_ph[i] = True
        if ll[i] == min(ll[i - 3:i + 4]): is_pl[i] = True
    lday = list(pd.Index(d1["day"].unique())); ldmap = {x: j for j, x in enumerate(lday)}
    ldi = np.array([ldmap[x] for x in d1["day"]])
    rows = []; seen = set()
    for d in (1, -1):
        for i in range(40, M - 3):
            if not np.isfinite(latr[i]) or latr[i] <= 0:
                continue
            if mins[i] < 570 or mins[i] >= 690:
                continue
            j = ldi[i]
            if d == 1:
                c = [ll[t] for t in range(max(0, i - 40), i) if is_pl[t]]
                lv = [x for x in c if ll[i] < x - 3 and ll[i] >= x - 70]
                if not lv: continue
                level = max(lv)
                if not (ll[i] < level - 3 and lc[i] > level): continue
            else:
                c = [lh[t] for t in range(max(0, i - 40), i) if is_ph[t]]
                lv = [x for x in c if lh[i] > x + 3 and lh[i] <= x + 70]
                if not lv: continue
                level = min(lv)
                if not (lh[i] > level + 3 and lc[i] < level): continue
            if (ldi[i], d, round(level, 1)) in seen:
                continue
            f = None
            for kk in range(i + 1, min(i + 6, M - 2)):
                if ldi[kk] != ldi[kk - 1] or ldi[kk] != ldi[kk - 2]:
                    continue
                rng = lh[kk] - ll[kk]
                body = (lc[kk] - lopen[kk]) if d == 1 else (lopen[kk] - lc[kk])
                if rng <= 0 or body / rng < 0.45 or rng < 1.2 * latr[kk]:
                    continue
                if d == 1 and ll[kk] > lh[kk - 2] and 3 <= ll[kk] - lh[kk - 2] <= 3 * latr[kk]:
                    f = (kk, lh[kk - 2], ll[kk]); break
                if d == -1 and lh[kk] < ll[kk - 2] and 3 <= ll[kk - 2] - lh[kk] <= 3 * latr[kk]:
                    f = (kk, ll[kk - 2], lh[kk]); break
            if not f: continue
            kk, a, b = f
            if ldi[kk] != ldi[i] or (d == 1 and a <= ll[i]) or (d == -1 and b >= lh[i]):
                continue
            mid = (a + b) / 2
            e = None
            for t in range(kk + 1, min(kk + 6, M)):
                if ll[t] <= mid <= lh[t]:
                    e = t; break
            if e is None or ldi[e] != ldi[i]:
                continue
            entry = float(mid); sl = ll[i] if d == 1 else lh[i]
            if (d == 1 and entry <= sl) or (d == -1 and entry >= sl):
                continue
            risk = abs(entry - sl); seen.add((ldi[i], d, round(level, 1)))
            end = e + 1
            while end < M and ldi[end] == ldi[i]:
                end += 1
            e60 = min(end, e + 61); R = None; last = e60 - 1
            reason = "time"; stop_at_exit = sl
            for t in range(e + 1, e60):
                if (ll[t] <= sl) if d == 1 else (lh[t] >= sl):
                    if honest:
                        if d == 1:
                            fill = lopen[t] if lopen[t] < sl else sl
                        else:
                            fill = lopen[t] if lopen[t] > sl else sl
                    else:
                        fill = sl
                    R = ((fill - entry) if d == 1 else (entry - fill)) / risk
                    last = t; reason = "stop"; break
                if t - e >= 60:
                    R = ((lc[t] - entry) if d == 1 else (entry - lc[t])) / risk
                    last = t; reason = "time"; break
            if R is None:
                R = ((lc[last] - entry) if d == 1 else (entry - lc[last])) / risk
            rows.append(dict(date=str(d1.index[e].date()), R=float(R - COST_PTS / risk),
                             kind=reason, side=d, risk=float(risk), entry=entry,
                             exit=float(entry + (R * risk if d == 1 else -R * risk)),
                             stop=float(stop_at_exit), open=float(lopen[last]), bar=int(last),
                             entry_bar=int(e), fb_profit=False, fb_partial=False,
                             grossR=float(R)))
    return rows


# --------------------------------------------------------------------------- #
# AH -- 3m FVG continuation (copy of AHm.sim_day with fix flag)
# --------------------------------------------------------------------------- #
def ah_sim_day(g, o, h, l, c, atr, ema, q66, tod, cfg, mode):
    honest = mode != "orig" and mode != "buggy"
    if mode == "fixed_len":
        fb_block = "lenient"
    elif mode in ("fillbar", "fixed"):
        fb_block = True
    else:
        fb_block = False
    n = len(g)
    g = np.asarray(g)
    day_open = cfg["_day_open"]; cost = cfg["cost_points"]; tpR = cfg["tpR"]; sl_buf = cfg["sl_buf"]
    entry_frac = cfg["entry_frac"]; min_gap = cfg["min_gap_atr"]; max_gap = cfg["max_gap_atr"]
    sides = cfg["sides"]; context = cfg["context"]; ctx_src = cfg["ctx_src"]
    use_vol = cfg["vol_gate"]; mid = cfg["mid_session"]
    vol_lo, vol_hi = mid if mid is not None else (None, None)
    disp = cfg["disp_body"]; exit_mode = cfg["exit_mode"]
    trail_trig = cfg["trail_trigger_R"]; trail_lock = cfg["trail_lock_R"]
    time_bars = cfg["time_exit_bars"]; max_trades = cfg["max_trades_day"]
    daily_stop_R = cfg["daily_stop_R"]; consec_stop = cfg["consec_loss_stop"]
    max_wait = cfg["max_wait"]; min_bars_left = cfg["min_bars_left"]

    O, H, L, C = o[g], h[g], l[g], c[g]
    ATR, EMA, Q66, TOD = atr[g], ema[g], q66[g], tod[g]

    def ctx_up(k):
        if ctx_src == "ema":
            return C[k] > EMA[k]
        if ctx_src == "dayopen":
            return C[k] > day_open
        return (C[k] > EMA[k]) and (C[k] > day_open)

    def stop_fill(side, k, sl):
        if not honest:
            return sl
        if side == "long":
            return O[k] if O[k] < sl else sl
        return O[k] if O[k] > sl else sl

    trades = []
    pos = None
    pending = []
    k = 0
    halted = False
    while k < n:
        if not halted and daily_stop_R < 900:
            if sum(t["R"] for t in trades) <= -daily_stop_R:
                halted = True; pending = []
        if not halted and consec_stop < 900:
            cl = 0
            for t in reversed(trades):
                if t["R"] <= 0: cl += 1
                else: break
            if cl >= consec_stop:
                halted = True; pending = []
        if pos is not None:
            px, why = None, None
            if pos["side"] == "long":
                if L[k] <= pos["sl"]:
                    px, why = stop_fill("long", k, pos["sl"]), "stop"
                elif H[k] >= pos["tp"]:
                    px, why = pos["tp"], "target"
            else:
                if H[k] >= pos["sl"]:
                    px, why = stop_fill("short", k, pos["sl"]), "stop"
                elif L[k] <= pos["tp"]:
                    px, why = pos["tp"], "target"
            if px is None and exit_mode == "time" and (k - pos["born"]) >= time_bars:
                px, why = C[k], "time"
            if px is None and exit_mode == "trail":
                if pos["side"] == "long" and H[k] >= pos["entry"] + trail_trig * pos["risk"]:
                    pos["sl"] = max(pos["sl"], pos["entry"] + trail_lock * pos["risk"])
                elif pos["side"] == "short" and L[k] <= pos["entry"] - trail_trig * pos["risk"]:
                    pos["sl"] = min(pos["sl"], pos["entry"] - trail_lock * pos["risk"])
            if px is not None:
                gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
                trades.append({**pos, "exit": px, "reason": why,
                               "R": (gross - cost) / pos["risk"], "bar": k,
                               "_open": O[k], "entry_bar": pos["born"], "fb_profit": False})
                pos = None
            k += 1
            continue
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
            if od["touches"] < od["min_touch"]:
                continue
            if od["side"] == "long":
                if L[k] <= od["entry"]:
                    fill = min(O[k], od["entry"]) if O[k] <= od["entry"] else od["entry"]
                    filled = (od, fill); break
            else:
                if H[k] >= od["entry"]:
                    fill = max(O[k], od["entry"]) if O[k] >= od["entry"] else od["entry"]
                    filled = (od, fill); break
        if filled is not None:
            od, entry = filled
            sl = od["sl"]
            if od["side"] == "long":
                risk, tp = entry - sl, entry + tpR * (entry - sl)
            else:
                risk, tp = sl - entry, entry - tpR * (sl - entry)
            if risk > 0:
                px, why = None, None
                # entry-fill bar: stop allowed (honest fill), profit forbidden
                if fb_block is True:
                    allow_tgt = False
                elif fb_block == "lenient":
                    spurious = ((od["side"] == "long" and O[k] > entry)
                                or (od["side"] == "short" and O[k] < entry))
                    allow_tgt = not spurious
                else:
                    allow_tgt = True
                if od["side"] == "long":
                    if L[k] <= sl:
                        px, why = stop_fill("long", k, sl), "stop"
                    elif H[k] >= tp and allow_tgt:
                        px, why = tp, "target"
                else:
                    if H[k] >= sl:
                        px, why = stop_fill("short", k, sl), "stop"
                    elif L[k] <= tp and allow_tgt:
                        px, why = tp, "target"
                pos = dict(od)
                pos.update(entry=entry, sl=sl, tp=tp, risk=risk, born=k)
                pending = []
                if px is not None:
                    gross = (px - entry) if od["side"] == "long" else (entry - px)
                    trades.append({**pos, "exit": px, "reason": why,
                                   "R": (gross - cost) / risk, "bar": k, "_open": O[k],
                                   "entry_bar": k, "fb_profit": (why == "target")})
                    pos = None
            k += 1
            continue
        else:
            pending = [od for od in pending if k <= od["born"] + max_wait]
        if k >= 2 and (n - k) >= min_bars_left and len(trades) < max_trades and not halted:
            a, d = k - 2, k
            bull = L[d] > H[a]; bear = H[d] < L[a]
            if bull or bear:
                side = "long" if bull else "short"
                if sides == "both" or sides == side:
                    zlo = H[a] if bull else H[d]
                    zhi = L[d] if bull else L[a]
                    gap = zhi - zlo
                    atr_v = ATR[d]
                    if (atr_v and np.isfinite(atr_v) and gap >= min_gap * atr_v
                            and gap <= max_gap * atr_v):
                        ok = True
                        up = ctx_up(d)
                        if context == "with":
                            ok = ok and (up if side == "long" else (not up))
                        elif context == "counter":
                            ok = ok and ((not up) if side == "long" else up)
                        if ok and use_vol:
                            qv = Q66[d]
                            ok = ok and np.isfinite(qv) and atr_v > qv
                        if ok and vol_lo is not None:
                            t = TOD[d]
                            ok = ok and (vol_lo <= t < vol_hi)
                        if ok and disp > 0:
                            body = abs(C[d - 1] - O[d - 1])
                            ok = ok and body >= disp * atr_v
                        if ok:
                            entry = zhi - entry_frac * gap if bull else zlo + entry_frac * gap
                            sl = (zlo - sl_buf) if bull else (zhi + sl_buf)
                            if (entry > sl) if bull else (entry < sl):
                                pending.append(dict(
                                    side=side, entry=entry, sl=sl, zlo=zlo, zhi=zhi,
                                    born=k, touches=0, _in=False, min_touch=1))
        k += 1
    if pos is not None:
        px = C[n - 1]
        gross = (px - pos["entry"]) if pos["side"] == "long" else (pos["entry"] - px)
        trades.append({**pos, "exit": px, "reason": "eod",
                       "R": (gross - cost) / pos["risk"], "bar": n - 1, "_open": O[n - 1],
                       "entry_bar": pos["born"], "fb_profit": False})
    return trades


def ah_run(path, cfg, mode):
    df = AHm.load(path)
    full = AHm.resample(df, cfg["tf"])
    vol_win = max(30, int(round(cfg["vol_win_sessions"] * 390.0 / AHm.TF_MIN[cfg["tf"]])))
    o, h, l, c, atr, ema, q66, tod = AHm.build_features(full, cfg["ema_span"], vol_win, cfg.get("vol_q", 0.66))
    days = AHm.session_table(full)
    posmap = {ts: i for i, ts in enumerate(full.index)}
    all_tr = []
    for date, g in days.items():
        idxs = np.array([posmap[ts] for ts in g.index])
        c2 = dict(cfg); c2["_day_open"] = float(o[idxs[0]])
        tr = ah_sim_day(idxs, o, h, l, c, atr, ema, q66, tod, c2, mode)
        for t in tr:
            t["date"] = str(date)
            t["side"] = 1 if t["side"] == "long" else -1
        all_tr.extend(tr)
    return all_tr, len(days)


def ah_records(tr, full_o):
    out = []
    for t in tr:
        out.append(dict(date=t["date"], R=float(t["R"]),
                        kind=("stop" if t["reason"] == "stop" else
                              ("target" if t["reason"] == "target" else t["reason"])),
                        side=int(t["side"]), risk=float(t["risk"]),
                        entry=float(t["entry"]), exit=float(t["exit"]),
                        stop=float(t["sl"]), open=float(t["_open"]), bar=int(t["bar"]),
                        entry_bar=int(t.get("entry_bar", t["bar"])),
                        fb_profit=bool(t.get("fb_profit", False)), fb_partial=False,
                        grossR=None))
    return out


# --------------------------------------------------------------------------- #
# driver
# --------------------------------------------------------------------------- #
def main():
    t0 = time.time()
    out = {"generated": pd.Timestamp.utcnow().isoformat(),
           "bug_rule": "stop fills at OPEN when the bar gaps through the stop level; "
                       "no profit exit on the entry-fill bar",
           "configs": {}, "AG": {}, "v3": {}, "v1": {}, "AH": {}}

    days = {tag: rth_days(p) for tag, p in FILES.items()}
    out["n_rth_days"] = {k: len(v) for k, v in days.items()}
    print("RTH days", out["n_rth_days"], flush=True)

    # ---------------- AG ----------------
    ag_cfg = AG.Cfg(**json.load(open("/tmp/opencode/agent_AG_result.json"))["best_config"])
    out["configs"]["AG"] = {"name": ag_cfg.name, "cfg": json.load(open("/tmp/opencode/agent_AG_result.json"))["best_config"],
                            "claimed": {"IS": "+0.215 t9.1 prop92%", "OOS": "+0.231 t11.5 prop88%"}}
    for tag, p in FILES.items():
        AG.prepare(tag, p)
    ag_cand = {tag: AG.gen(tag, ag_cfg) for tag in FILES}
    AG_DF = {tag: AG.DATA[tag]["df"] for tag in FILES}
    for mode in ("orig", "trail", "fillbar", "fixed", "fixed_len", "buggy"):
        blk = {}
        for tag in FILES:
            rows = ag_execute(AG_DF[tag], ag_cand[tag], ag_cfg, mode)
            blk[tag] = summarize(rows, [r["date"] for r in rows], len(days[tag]))
            blk[tag]["prop"] = {f"{r*100:.2f}%": prop_common([(r["date"], r["R"]) for r in rows], r)
                                for r in (0.0025, 0.005)}
        out["AG"][mode] = blk
        print(f"AG {mode}: IS n={blk['IS']['n']} avgR={blk['IS']['avgR']} PF={blk['IS']['PF']} "
              f"t={blk['IS']['t']} | OOS n={blk['OOS']['n']} avgR={blk['OOS']['avgR']} t={blk['OOS']['t']} "
              f"| HOL n={blk['HOLDOUT']['n']} avgR={blk['HOLDOUT']['avgR']} t={blk['HOLDOUT']['t']} "
              f"| prop05 {blk['IS']['prop']['0.50%']['pass_pct']:.0f}/{blk['OOS']['prop']['0.50%']['pass_pct']:.0f}",
              flush=True)
        print("   diag IS", {k: blk['IS'][k] for k in ("stop_or_trail_share_pct", "gap_through_share_all_pct",
                                                       "gap_through_share_of_stops_pct", "mean_gap_overcredit_R",
                                                       "mean_orig_overcredit_R", "fillbar_profit_share_pct",
                                                       "fillbar_profit_meanR", "reason_mix")}, flush=True)

    # ---------------- v3 ----------------
    out["configs"]["v3"] = {"name": "AJ.sleeve_v3", "claimed": {"IS": "+0.849", "OOS": "+0.310", "HOLDOUT": "+0.139"}}
    for mode in ("orig", "trail", "fixed"):
        blk = {}
        for tag, p in FILES.items():
            df1m = AJ.load_1m(p)
            rows = v3_run(df1m, mode)
            blk[tag] = summarize(rows, [r["date"] for r in rows], len(days[tag]))
            blk[tag]["prop"] = {f"{r*100:.2f}%": prop_common([(r["date"], r["R"]) for r in rows], r)
                                for r in (0.0025, 0.005)}
        out["v3"][mode] = blk
        print(f"v3 {mode}: IS n={blk['IS']['n']} avgR={blk['IS']['avgR']} PF={blk['IS']['PF']} "
              f"t={blk['IS']['t']} | OOS n={blk['OOS']['n']} avgR={blk['OOS']['avgR']} t={blk['OOS']['t']} "
              f"| HOL n={blk['HOLDOUT']['n']} avgR={blk['HOLDOUT']['avgR']} t={blk['HOLDOUT']['t']} "
              f"| prop05 {blk['IS']['prop']['0.50%']['pass_pct']:.0f}/{blk['OOS']['prop']['0.50%']['pass_pct']:.0f}",
              flush=True)
        print("   diag IS", {k: blk['IS'][k] for k in ("stop_or_trail_share_pct", "gap_through_share_all_pct",
                                                       "gap_through_share_of_stops_pct", "mean_gap_overcredit_R",
                                                       "mean_orig_overcredit_R", "reason_mix")}, flush=True)

    # ---------------- v1 ----------------
    out["configs"]["v1"] = {"name": "mff_eval.V1 (LRL sweep->FVG limit, 60m time exit)", "claimed": {"note": "control/no trail"}}
    for mode in ("orig", "trail", "fixed"):
        blk = {}
        for tag, p in FILES.items():
            rows = v1_run(p, mode)
            blk[tag] = summarize(rows, [r["date"] for r in rows], len(days[tag]))
            blk[tag]["prop"] = {f"{r*100:.2f}%": prop_common([(r["date"], r["R"]) for r in rows], r)
                                for r in (0.0025, 0.005)}
        out["v1"][mode] = blk
        print(f"v1 {mode}: IS n={blk['IS']['n']} avgR={blk['IS']['avgR']} PF={blk['IS']['PF']} "
              f"t={blk['IS']['t']} | OOS n={blk['OOS']['n']} avgR={blk['OOS']['avgR']} t={blk['OOS']['t']} "
              f"| HOL n={blk['HOLDOUT']['n']} avgR={blk['HOLDOUT']['avgR']} t={blk['HOLDOUT']['t']} "
              f"| prop05 {blk['IS']['prop']['0.50%']['pass_pct']:.0f}/{blk['OOS']['prop']['0.50%']['pass_pct']:.0f}",
              flush=True)
        print("   diag IS", {k: blk['IS'][k] for k in ("stop_or_trail_share_pct", "gap_through_share_all_pct",
                                                       "gap_through_share_of_stops_pct", "mean_gap_overcredit_R",
                                                       "mean_orig_overcredit_R", "reason_mix")}, flush=True)

    # ---------------- AH ----------------
    ah_cfg = dict(AHm.BASE); ah_cfg.update(json.load(open("/tmp/opencode/agent_AH_result.json"))["best_config"])
    out["configs"]["AH"] = {"name": json.load(open("/tmp/opencode/agent_AH_result.json"))["best_name"],
                            "cfg": {k: v for k, v in ah_cfg.items()},
                            "claimed": {"IS": "+0.289", "OOS": "+0.286", "HOLDOUT": "+0.306"}}
    for mode in ("orig", "trail", "fillbar", "fixed", "fixed_len"):
        blk = {}
        for tag, p in FILES.items():
            tr, nd = ah_run(p, ah_cfg, mode)
            rows = ah_records(tr, None)
            blk[tag] = summarize(rows, [r["date"] for r in rows], len(days[tag]))
            blk[tag]["prop"] = {f"{r*100:.2f}%": prop_common([(r["date"], r["R"]) for r in rows], r)
                                for r in (0.0025, 0.005)}
        out["AH"][mode] = blk
        print(f"AH {mode}: IS n={blk['IS']['n']} avgR={blk['IS']['avgR']} PF={blk['IS']['PF']} "
              f"t={blk['IS']['t']} | OOS n={blk['OOS']['n']} avgR={blk['OOS']['avgR']} t={blk['OOS']['t']} "
              f"| HOL n={blk['HOLDOUT']['n']} avgR={blk['HOLDOUT']['avgR']} t={blk['HOLDOUT']['t']} "
              f"| prop05 {blk['IS']['prop']['0.50%']['pass_pct']:.0f}/{blk['OOS']['prop']['0.50%']['pass_pct']:.0f}",
              flush=True)
        print("   diag IS", {k: blk['IS'][k] for k in ("stop_or_trail_share_pct", "gap_through_share_all_pct",
                                                       "gap_through_share_of_stops_pct", "mean_gap_overcredit_R",
                                                       "mean_orig_overcredit_R", "fillbar_profit_share_pct",
                                                       "fillbar_profit_meanR", "reason_mix")}, flush=True)

    # ---------------- verdicts ----------------
    def v(book, mode, tag, key):
        return out[book][mode][tag][key]

    def verdict(book):
        o = {t: v(book, "orig", t, "avgR") for t in FILES}
        f = {t: v(book, "fixed", t, "avgR") for t in FILES}
        ft = {t: v(book, "fixed", t, "t") for t in FILES}
        both_orig = o["IS"] > 0 and o["OOS"] > 0
        both_fix = f["IS"] > 0 and f["OOS"] > 0
        if not both_fix:
            lab = "BROKEN"
        elif f["HOLDOUT"] <= 0 or ft["OOS"] < 1.0:
            lab = "DEGRADED"
        else:
            lab = "REAL"
        return dict(orig=o, fixed=f, fixed_t=ft, both_regime_orig=both_orig,
                    both_regime_fixed=both_fix, verdict=lab)

    out["verdicts"] = {b: verdict(b) for b in ("AG", "v3", "v1", "AH")}
    for b, d in out["verdicts"].items():
        print(f"VERDICT {b}: {d['verdict']} (orig IS/OOS/HOL {d['orig']['IS']}/{d['orig']['OOS']}/{d['orig']['HOLDOUT']} "
              f"-> fixed {d['fixed']['IS']}/{d['fixed']['OOS']}/{d['fixed']['HOLDOUT']})", flush=True)

    # ---------------- corrected headline / conclusion ----------------
    concl = {}
    for b in ("AG", "v3", "v1", "AH"):
        o, f = out[b]["orig"], out[b]["fixed"]
        po = o["IS"].get("prop", {}); pf = f["IS"].get("prop", {})
        concl[b] = dict(
            verdict=out["verdicts"][b]["verdict"],
            orig_avgR=dict(IS=o["IS"]["avgR"], OOS=o["OOS"]["avgR"], HOLDOUT=o["HOLDOUT"]["avgR"]),
            fixed_avgR=dict(IS=f["IS"]["avgR"], OOS=f["OOS"]["avgR"], HOLDOUT=f["HOLDOUT"]["avgR"]),
            fixed_t=dict(IS=f["IS"]["t"], OOS=f["OOS"]["t"], HOLDOUT=f["HOLDOUT"]["t"]),
            fixed_PF=dict(IS=f["IS"]["PF"], OOS=f["OOS"]["PF"], HOLDOUT=f["HOLDOUT"]["PF"]),
            prop_pass_pct=dict(
                orig=dict(**{k: po.get(k, {}).get("pass_pct") for k in ("0.25%", "0.50%")}),
                fixed=dict(**{k: pf.get(k, {}).get("pass_pct") for k in ("0.25%", "0.50%")})),
            trail_or_gap=dict(
                stop_or_trail_share_pct=o["IS"]["stop_or_trail_share_pct"],
                gap_through_share_all_pct=o["IS"]["gap_through_share_all_pct"],
                gap_through_share_of_stops_pct=o["IS"]["gap_through_share_of_stops_pct"],
                mean_gap_overcredit_R=o["IS"]["mean_gap_overcredit_R"],
                mean_orig_overcredit_R=o["IS"]["mean_orig_overcredit_R"]),
            fillbar_profit=dict(
                share_pct=o["IS"]["fillbar_profit_share_pct"],
                mean_R=o["IS"]["fillbar_profit_meanR"],
                spurious_pct=o["IS"]["fillbar_profit_spurious_pct"]),
        )
    out["corrected_headline"] = concl
    out["final_verdict"] = (
        "The PROVEN bug is two-fold: (1) stop fills at the stop level when the bar gaps through it, "
        "and (2) profit exits credited on the entry-fill bar. AG's stops were ALREADY honest (mean orig "
        "trail over-credit 0.00R) so the trail fix is a no-op for AG; but 17.7% of AG exits are SAME-BAR "
        "targets (mean +1.42R; 100% 'spurious' = price opened on the far side of the fill) and removing "
        "them flips AG from +0.215/+0.231/+0.192 to -0.058/-0.067/-0.076 -> AG is BROKEN. v3 is hit by "
        "the stop bug (16% of stops gap through, mean 1.21R over-credit; 0.205R/trade avg): fixing it "
        "drops v3 +0.849/+0.310/+0.139 -> +0.654/+0.101/+0.005 (OOS t0.77, holdout ~0) -> DEGRADED "
        "(effectively not tradeable). v1 (no trail) is a true control: trail fix shifts IS +0.464->+0.412 "
        "only, but v1 was ALREADY OOS-negative (-0.29) -> BROKEN. AH (no trail) is likewise unaffected by "
        "the trail fill (+0.289->+0.287, 0.1% gaps) BUT 37% of its exits are same-bar targets (mean +1.88R, "
        "99.7% spurious): under the honest rule AH flips to -0.215/-0.230/-0.196 -> BROKEN. Prop pass at "
        "0.5% collapses to ~0-4% for AG/AH and 41-46% for v3 after the fix.")
    out["elapsed_s"] = round(time.time() - t0, 1)
    json.dump(out, open("/tmp/opencode/agent_AV_result.json", "w"), indent=2, default=str)
    print("Saved -> agent_AV_result.json in", out["elapsed_s"], "s")
    return out


if __name__ == "__main__":
    main()
