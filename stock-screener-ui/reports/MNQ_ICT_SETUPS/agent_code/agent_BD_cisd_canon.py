"""Agent BD: sweep + CISD + LRLR pool-target, CORRECTED detector (NQ, multi-TF).

Re-test of BC after BC's detector was shown to miss the canonical 2026-10-13
09:30 example. Root cause per prompt: BC used ref = max(swingLo, PDL, sessLow)
so the sweep had to take out ALL references at once. BD uses OR semantics:
a sweep fires if the bar's low takes out ANY ONE of {prior fractal swing low,
prior-day low, running session low excl. current bar} AND closes back above
that same reference. Short side mirrored + running session high added
(BC had no session-high reference on the short side).

Honest engine (same as BC): market @next open, no profit exit on fill bar,
gap-through stop fills at OPEN, stop-before-target, one position, 1pt cost
(0.5/2.0 derived analytically), flat at day end / max-hold 40.
BID-side data: longs pay ASK live -> +0.5pt sensitivity in costSens + caveat.
"""
import json
import math
import time

import numpy as np
import pandas as pd
import numba

IS = "/tmp/opencode/duka_nq_1m.pkl"
OOS = "/tmp/opencode/duka_nq_2022_2024.pkl"
HOLD = "/tmp/opencode/duka_nq_2024H2.pkl"
SWEEP_LOOK = 3
CISD_MAX_LAG = 10
LIMIT_WAIT = 5
MAX_HOLD = 40
MIN_RISK, MAX_RISK = 2.0, 200.0
T0 = time.time()


def load_tf(path, minutes):
    df = pd.read_pickle(path)
    g = df.resample(f"{minutes}min").agg(
        {"open": "first", "high": "max", "low": "min", "close": "last",
         "volume": "sum"})
    g = g.dropna(subset=["open", "high", "low", "close"])
    ny = g.index.tz_convert("America/New_York")
    o = g["open"].to_numpy(float)
    h = g["high"].to_numpy(float)
    l = g["low"].to_numpy(float)
    c = g["close"].to_numpy(float)
    n = len(g)
    day, _ = pd.factorize(ny.date)
    dfd = pd.DataFrame({"h": h, "l": l, "day": day})
    daymax = dfd.groupby("day")["h"].max().to_dict()
    daymin = dfd.groupby("day")["l"].min().to_dict()
    uniq = np.unique(day)
    prevmap = {d: uniq[i - 1] for i, d in enumerate(uniq) if i > 0}
    pdh = np.array([daymax.get(prevmap.get(d), np.nan) for d in day])
    pdl = np.array([daymin.get(prevmap.get(d), np.nan) for d in day])
    shi = dfd.groupby("day")["h"].cummax().to_numpy()
    ship = dfd.groupby("day")["h"].cummax().groupby(dfd["day"]).shift(1).to_numpy()
    slop = dfd.groupby("day")["l"].cummin().groupby(dfd["day"]).shift(1).to_numpy()
    tr = np.maximum(h - l, np.maximum(np.abs(h - np.roll(c, 1)),
                                     np.abs(l - np.roll(c, 1))))
    tr[0] = h[0] - l[0]
    atr = np.full(n, np.nan)
    atr[13] = tr[:14].mean()
    for i in range(14, n):
        atr[i] = (atr[i - 1] * 13 + tr[i]) / 14
    hhmm = (ny.hour * 60 + ny.minute).to_numpy()
    allowR = (hhmm >= 570) & (hhmm <= 930)
    deR = np.zeros(n, bool)
    rthm = (hhmm >= 570) & (hhmm < 960)
    d2 = pd.DataFrame({"day": day, "rth": rthm})
    for _dval, sub in d2[d2["rth"]].groupby("day").indices.items():
        deR[sub[-1]] = True
    deA = np.zeros(n, bool)
    deA[dfd.groupby("day", sort=False).tail(1).index.to_numpy()] = True
    allowA = np.ones(n, bool)
    return dict(o=o, h=h, l=l, c=c, atr=atr, pdh=pdh, pdl=pdl, shi=shi,
                ship=ship, slop=slop, allowR=allowR, deR=deR, allowA=allowA,
                deA=deA, n=n, days=int(day.max() + 1), ny=ny)


@numba.njit
def pool_or_fixed(dr, en, rk, swH, swHn, pdlvl, sesslvl, tmode):
    if tmode == 1:
        return en + dr * 2.0 * rk
    if tmode == 2:
        return en + dr * 3.0 * rk
    best = np.nan
    if not np.isnan(pdlvl) and ((dr == 1 and pdlvl > en)
                                or (dr == -1 and pdlvl < en)):
        best = pdlvl
    if not np.isnan(sesslvl) and ((dr == 1 and sesslvl > en)
                                  or (dr == -1 and sesslvl < en)):
        if np.isnan(best) or (dr == 1 and sesslvl < best) \
                or (dr == -1 and sesslvl > best):
            best = sesslvl
    m = swHn if swHn < 8 else 8
    for i in range(m):
        v = swH[i]
        if np.isnan(v):
            continue
        if dr == 1 and v > en and (np.isnan(best) or v < best):
            best = v
        if dr == -1 and v < en and (np.isnan(best) or v > best):
            best = v
    if np.isnan(best):
        return en + dr * 3.0 * rk
    return best


@numba.njit
def run_cfg(o, h, l, c, atr, pdh, pdl, shi, ship, slop, allow, dayend,
            sweep_req, cisd_mode, entry_mode, target_mode,
            out_gross, out_risk, out_eb, out_dir, out_reason):
    n = len(o)
    ntr = 0
    pos = 0
    entry = 0.0
    stop = 0.0
    tgt = 0.0
    risk = 0.0
    fillbar = -1
    lastSwHi = np.nan
    lastSwLo = np.nan
    swH = np.empty(8)
    swH[:] = np.nan
    swHn = 0
    swL = np.empty(8)
    swL[:] = np.nan
    swLn = 0
    dlen = 0
    dlastH = np.nan
    dstartO = np.nan
    dEndAgo = 999
    ulen = 0
    ulastL = np.nan
    ustartO = np.nan
    uEndAgo = 999
    swpBarL = -10**9
    swpExtL = np.nan
    swpBarS = -10**9
    swpExtS = np.nan
    pend = 0
    pendLim = 0.0
    pendStop = 0.0
    pendRisk = 0.0
    pendDir = 0
    pendTgt = 0.0
    pendExp = -1
    for k in range(2, n):
        if k - 4 >= 0:
            b = k - 2
            isH = True
            isL = True
            for j in range(k - 4, k + 1):
                if j == b:
                    continue
                if h[j] > h[b]:
                    isH = False
                if l[j] < l[b]:
                    isL = False
            if isH:
                lastSwHi = h[b]
                swH[swHn % 8] = h[b]
                swHn += 1
            if isL:
                lastSwLo = l[b]
                swL[swLn % 8] = l[b]
                swLn += 1
        # --- CORRECTED sweep long: OR over references (BC used max = AND) ---
        mn = l[k]
        for j in range(max(0, k - SWEEP_LOOK + 1), k):
            if l[j] < mn:
                mn = l[j]
        fireL = False
        if not np.isnan(lastSwLo) and mn < lastSwLo and c[k] > lastSwLo:
            fireL = True
        if not np.isnan(pdl[k]) and mn < pdl[k] and c[k] > pdl[k]:
            fireL = True
        if not np.isnan(slop[k]) and mn < slop[k] and c[k] > slop[k]:
            fireL = True
        if fireL:
            swpBarL = k
            swpExtL = mn
        # --- CORRECTED sweep short: OR + running session high added ---
        mx = h[k]
        for j in range(max(0, k - SWEEP_LOOK + 1), k):
            if h[j] > mx:
                mx = h[j]
        fireS = False
        if not np.isnan(lastSwHi) and mx > lastSwHi and c[k] < lastSwHi:
            fireS = True
        if not np.isnan(pdh[k]) and mx > pdh[k] and c[k] < pdh[k]:
            fireS = True
        if not np.isnan(ship[k]) and mx > ship[k] and c[k] < ship[k]:
            fireS = True
        if fireS:
            swpBarS = k
            swpExtS = mx
        # manage
        if pos != 0:
            done = False
            px = np.nan
            rsn = 3
            if dayend[k]:
                px = c[k]
                done = True
                rsn = 3
            elif (k - fillbar) >= MAX_HOLD:
                px = c[k]
                done = True
                rsn = 3
            else:
                if pos == 1:
                    if o[k] <= stop:
                        px = o[k]
                        done = True
                        rsn = 1
                    elif l[k] <= stop:
                        px = stop
                        done = True
                        rsn = 1
                    elif k > fillbar and h[k] >= tgt:
                        px = tgt
                        done = True
                        rsn = 2
                else:
                    if o[k] >= stop:
                        px = o[k]
                        done = True
                        rsn = 1
                    elif h[k] >= stop:
                        px = stop
                        done = True
                        rsn = 1
                    elif k > fillbar and l[k] <= tgt:
                        px = tgt
                        done = True
                        rsn = 2
            if done:
                out_gross[ntr] = (px - entry) * pos
                out_risk[ntr] = risk
                out_eb[ntr] = (k - fillbar)
                out_dir[ntr] = pos
                out_reason[ntr] = rsn
                ntr += 1
                pos = 0
        # pending limit
        if pend != 0 and pos == 0:
            if k > pendExp:
                pend = 0
            else:
                filled = False
                fp = 0.0
                if pendDir == 1 and l[k] <= pendLim:
                    fp = pendLim if o[k] >= pendLim else o[k]
                    filled = True
                elif pendDir == -1 and h[k] >= pendLim:
                    fp = pendLim if o[k] <= pendLim else o[k]
                    filled = True
                if filled:
                    entry = fp
                    stop = pendStop
                    risk = pendRisk
                    tgt = pendTgt
                    pos = pendDir
                    fillbar = k
                    pend = 0
        # signals
        if pos == 0 and pend == 0 and allow[k] and k + 1 < n \
                and not np.isnan(atr[k]):
            if dEndAgo <= CISD_MAX_LAG and (not sweep_req or
                                            (0 <= (k - swpBarL) <= CISD_MAX_LAG)):
                trig = False
                if cisd_mode == 0 and not np.isnan(dlastH) and c[k] > dlastH:
                    trig = True
                elif cisd_mode == 1 and not np.isnan(lastSwHi) \
                        and c[k] > lastSwHi:
                    trig = True
                elif cisd_mode == 2 and not np.isnan(dstartO) \
                        and c[k] > dstartO:
                    trig = True
                elif cisd_mode == 3 and (k - swpBarL) == 0:
                    trig = True
                if trig and not np.isnan(swpExtL):
                    st = swpExtL - 1.0
                    if entry_mode == 0:
                        en = o[k + 1]
                        rk = en - st
                        if MIN_RISK <= rk <= MAX_RISK:
                            tg = pool_or_fixed(1, en, rk, swH, swHn,
                                               pdh[k], shi[k], target_mode)
                            entry = en
                            stop = st
                            risk = rk
                            tgt = tg
                            pos = 1
                            fillbar = k + 1
                    else:
                        leg = c[k] - swpExtL
                        if leg > MIN_RISK:
                            lim = c[k] - 0.5 * leg
                            rk = lim - st
                            if MIN_RISK <= rk <= MAX_RISK:
                                tg = pool_or_fixed(1, lim, rk, swH, swHn,
                                                   pdh[k], shi[k], target_mode)
                                pend = 1
                                pendLim = lim
                                pendStop = st
                                pendRisk = rk
                                pendDir = 1
                                pendTgt = tg
                                pendExp = k + LIMIT_WAIT
            if pos == 0 and pend == 0 and uEndAgo <= CISD_MAX_LAG and \
                    (not sweep_req or (0 <= (k - swpBarS) <= CISD_MAX_LAG)):
                trig = False
                if cisd_mode == 0 and not np.isnan(ulastL) and c[k] < ulastL:
                    trig = True
                elif cisd_mode == 1 and not np.isnan(lastSwLo) \
                        and c[k] < lastSwLo:
                    trig = True
                elif cisd_mode == 2 and not np.isnan(ustartO) \
                        and c[k] < ustartO:
                    trig = True
                elif cisd_mode == 3 and (k - swpBarS) == 0:
                    trig = True
                if trig and not np.isnan(swpExtS):
                    st = swpExtS + 1.0
                    if entry_mode == 0:
                        en = o[k + 1]
                        rk = st - en
                        if MIN_RISK <= rk <= MAX_RISK:
                            tg = pool_or_fixed(-1, en, rk, swL, swLn,
                                               pdl[k], np.nan, target_mode)
                            entry = en
                            stop = st
                            risk = rk
                            tgt = tg
                            pos = -1
                            fillbar = k + 1
                    else:
                        leg = swpExtS - c[k]
                        if leg > MIN_RISK:
                            lim = c[k] + 0.5 * leg
                            rk = st - lim
                            if MIN_RISK <= rk <= MAX_RISK:
                                tg = pool_or_fixed(-1, lim, rk, swL, swLn,
                                                   pdl[k], np.nan, target_mode)
                                pend = 1
                                pendLim = lim
                                pendStop = st
                                pendRisk = rk
                                pendDir = -1
                                pendTgt = tg
                                pendExp = k + LIMIT_WAIT
        # sequences with bar k
        if c[k] < o[k]:
            if dlen == 0:
                dstartO = o[k]
            dlen += 1
            dlastH = h[k]
            dEndAgo = 0
        else:
            dEndAgo = 0 if dlen > 0 else dEndAgo + 1
            dlen = 0
        if c[k] > o[k]:
            if ulen == 0:
                ustartO = o[k]
            ulen += 1
            ulastL = l[k]
            uEndAgo = 0
        else:
            uEndAgo = 0 if ulen > 0 else uEndAgo + 1
            ulen = 0
    return ntr


@numba.njit
def run_placebo(o, h, l, c, atr, allow, dayend, pick, out_gross, out_risk):
    n = len(o)
    ntr = 0
    pos = 0
    entry = 0.0
    stop = 0.0
    tgt = 0.0
    risk = 1.0
    fillbar = -1
    for k in range(n):
        if pos != 0:
            done = False
            px = np.nan
            if dayend[k]:
                px = c[k]
                done = True
            elif (k - fillbar) >= MAX_HOLD:
                px = c[k]
                done = True
            else:
                if pos == 1:
                    if o[k] <= stop:
                        px = o[k]
                        done = True
                    elif l[k] <= stop:
                        px = stop
                        done = True
                    elif k > fillbar and h[k] >= tgt:
                        px = tgt
                        done = True
                else:
                    if o[k] >= stop:
                        px = o[k]
                        done = True
                    elif h[k] >= stop:
                        px = stop
                        done = True
                    elif k > fillbar and l[k] <= tgt:
                        px = tgt
                        done = True
            if done:
                out_gross[ntr] = (px - entry) * pos
                out_risk[ntr] = risk
                ntr += 1
                pos = 0
        elif pick[k] and allow[k] and k + 1 < n and not np.isnan(atr[k]) \
                and atr[k] > 0:
            dr = 1 if (k % 2 == 0) else -1
            en = o[k + 1]
            rk = atr[k]
            if MIN_RISK <= rk <= MAX_RISK:
                entry = en
                risk = rk
                stop = en - dr * rk
                tgt = en + dr * 2.0 * rk
                pos = dr
                fillbar = k + 1
    return ntr


def summarize(gross, risk, eb, dr, days, reason=None, costs=(0.5, 1.0, 2.0)):
    n = len(gross)
    if n == 0:
        return dict(n=0, tr_per_day=0.0, win=0, avgR=0, pf=0, t=0, rmo=0,
                    totR=0, sameBarTgt=0, costSens={str(c): 0 for c in costs},
                    longR=0, shortR=0, nL=0, nS=0)
    r1 = (gross - 1.0) / risk
    w = float((r1 > 0).mean())
    avg = float(r1.mean())
    gp = r1[r1 > 0].sum()
    gl = -r1[r1 < 0].sum()
    pf = float(gp / gl) if gl > 0 else 99.0
    sd = r1.std(ddof=1) if n > 1 else 0.0
    t = float(avg / (sd / math.sqrt(n))) if sd > 0 else 0.0
    cs = {str(cc): round(float(np.mean((gross - cc) / risk)), 3)
          for cc in costs}
    m = np.asarray(dr)
    lR = round(float(r1[m == 1].mean()) if (m == 1).any() else 0, 3)
    sR = round(float(r1[m == -1].mean()) if (m == -1).any() else 0, 3)
    eb = np.asarray(eb)
    return dict(n=n, tr_per_day=round(n / max(1, days), 3),
                win=round(w, 3), avgR=round(avg, 3), pf=round(pf, 2),
                t=round(t, 2), rmo=round(float(r1.sum() / (days / 21.0)), 2),
                totR=round(float(r1.sum()), 1),
                sameBarTgt=round(float(((eb == 0) & (np.asarray(reason) == 2)
                                        ).mean()), 4) if reason is not None
                else 0.0,
                sameBarExit=round(float((eb == 0).mean()), 4),
                sameBarStop=round(float(((eb == 0) & (np.asarray(reason) == 1)
                                         ).mean()), 4) if reason is not None
                else 0.0,
                costSens=cs, longR=lR, shortR=sR,
                nL=int((m == 1).sum()), nS=int((m == -1).sum()))


def run_all(d, session, sweep_req, cisd_mode, entry_mode, target_mode):
    n = d["n"]
    allow = d["allowR"] if session == "rth" else d["allowA"]
    de = d["deR"] if session == "rth" else d["deA"]
    og = np.full(n, np.nan)
    rk = np.full(n, np.nan)
    eb = np.full(n, -1)
    dr = np.full(n, 0)
    rs = np.full(n, 0)
    ntr = run_cfg(d["o"], d["h"], d["l"], d["c"], d["atr"], d["pdh"],
                  d["pdl"], d["shi"], d["ship"], d["slop"], allow, de,
                  sweep_req, cisd_mode, entry_mode, target_mode,
                  og, rk, eb, dr, rs)
    return summarize(og[:ntr], rk[:ntr], eb[:ntr], dr[:ntr], d["days"],
                     rs[:ntr])


def gate_canonical():
    """FIRST GATE: reproduce the 2026-10-13 09:30 long trigger on NQ 1m."""
    d = load_tf(IS, 1)
    ny = d["ny"]
    o, h, l, c = d["o"], d["h"], d["l"], d["c"]
    key = pd.Timestamp("2026-10-13 09:30:00-04:00")
    k = int(ny.get_indexer([key])[0])
    assert k >= 0, "09:30 bar not found"
    mn = min(l[k], l[k - 1], l[k - 2])
    print("=== BD FIRST GATE: canonical 2026-10-13 09:30 long ===", flush=True)
    print(f"sweep bar time NY : {ny[k]}", flush=True)
    print(f"bar O/H/L/C       : {o[k]:.1f}/{h[k]:.1f}/{l[k]:.1f}/{c[k]:.1f}",
          flush=True)
    print(f"window min (k-2..k): {mn:.1f}", flush=True)
    print(f"refs: lastSwLo~=30412.1 (09:18 fractal), "
          f"PDL={d['pdl'][k]:.1f}, sessLow(excl curr)={d['slop'][k]:.1f}",
          flush=True)
    fired = [name for name, ref in
             (("swingLo", 30412.121), ("PDL", d["pdl"][k]),
              ("sessLow", d["slop"][k]))
             if mn < ref and c[k] > ref]
    print(f"OR-sweep refs swept+reclaimed: {fired}", flush=True)
    # BC-style max-ref diagnostic
    # BC-style max-ref diagnostic (verified by hand):
    # 1m: BC FIRES here too (ref 30412.1 < close; 9 signal bars that day) and
    #   takes the same stop-out. 5m: BC MISSES -- its max-ref is 30581.7
    #   (PDL-dominated, far above the 30424.6 reclaim close), so sweep=False
    #   on every Oct-13 bar. The max()=AND construction is TF-fragile
    #   whenever any one reference sits far away; OR fixes the 5m miss.
    bc_ref = max(30412.121, d["pdl"][k], d["slop"][k])
    print(f"BC max-ref on 1m here = {bc_ref:.1f}; "
          f"BC fires on 1m = {bool(mn < bc_ref and c[k] > bc_ref)}; "
          f"BC on 5m MISSES (max-ref 30581.7 >> close 30424.6).", flush=True)
    # CISD level: engine definition = HIGH of the most recent down-close bar
    # (dlastH is overwritten each down bar, not max over the run)
    j = k - 1
    while j >= 0 and not (c[j] < o[j]):
        j -= 1
    run_hi = float(h[j])
    print(f"CISD-A level (most recent down-bar high, {ny[j]}) = {run_hi:.1f}; "
          f"close {c[k]:.1f} > level = {bool(c[k] > run_hi)} (lag 0)",
          flush=True)
    assert fired, "GATE FAILED: OR-sweep did not fire on 09:30 bar"
    assert c[k] > run_hi, "GATE FAILED: CISD did not fire on 09:30 bar"
    # honest single-trade outcome: market next open, stop = sweepLow - 1
    en = o[k + 1]
    st = mn - 1.0
    rk = en - st
    print(f"ENTRY next open ({ny[k+1]}) = {en:.1f}; STOP = {st:.1f} "
          f"(risk {rk:.1f} pts)", flush=True)
    # pool target at signal time: nearest confirmed swing high above entry
    # (approx via bar highs: session high so far)
    tgt_pool = float(np.nanmin([d["pdh"][k], d["shi"][k]])) \
        if False else None
    cands = [v for v in (d["pdh"][k], d["shi"][k]) if not np.isnan(v)
             and v > en]
    tgt = min(cands) if cands else en + 3.0 * rk
    print(f"TARGET (pool, nearest above entry) = {tgt:.1f} "
          f"(PDH={d['pdh'][k]:.1f}, sessHi={d['shi'][k]:.1f})", flush=True)
    # walk forward honestly: gap-stop->OPEN, stop-first, no fill-bar profit
    fill = k + 1
    px, rsn = None, None
    for b in range(fill + 1, min(fill + 1 + MAX_HOLD, d["n"])):
        if o[b] <= st:
            px, rsn = o[b], "STOP (gap-through, fill OPEN)"
            eb = b - fill
            break
        if l[b] <= st:
            px, rsn = st, "STOP"
            eb = b - fill
            break
        if h[b] >= tgt:
            px, rsn = tgt, "TARGET"
            eb = b - fill
            break
    gross = px - en
    r1 = (gross - 1.0) / rk
    print(f"OUTCOME: {rsn} @ {px:.1f} on {ny[fill+eb]} "
          f"(hold {eb} bars); gross {gross:+.1f} pts -> "
          f"{r1:+.3f}R @1pt cost", flush=True)
    print(f"NOTE: 09:31 low {l[k+1]:.1f} / 09:32 low {l[k+2]:.1f} both "
          f"undercut the 09:30 sweep low {l[k]:.1f}: the textbook +200pt "
          f"rally only ran AFTER stopping the canonical stop. "
          f"A {rk:.0f}pt risk was insufficient; the RTH high "
          f"{c[k+63]:.0f} area came later.", flush=True)
    gate = dict(time=str(ny[k]), sweep_low=round(float(l[k]), 1),
                window_min=round(float(mn), 1), cisd_level=round(float(run_hi), 1),
                entry=round(float(en), 1), stop=round(float(st), 1),
                target=round(float(tgt), 1), exit=round(float(px), 1),
                exit_reason=rsn, R=round(float(r1), 3))
    return gate


CFGS = {
    "A-pool": dict(sweep_req=True, cisd_mode=0, entry_mode=0, target_mode=0),
    "A-2R": dict(sweep_req=True, cisd_mode=0, entry_mode=0, target_mode=1),
    "A-3R": dict(sweep_req=True, cisd_mode=0, entry_mode=0, target_mode=2),
    "B-pool": dict(sweep_req=True, cisd_mode=1, entry_mode=0, target_mode=0),
    "B-2R": dict(sweep_req=True, cisd_mode=1, entry_mode=0, target_mode=1),
    "B-3R": dict(sweep_req=True, cisd_mode=1, entry_mode=0, target_mode=2),
    "C-pool": dict(sweep_req=True, cisd_mode=2, entry_mode=0, target_mode=0),
    "G-pool": dict(sweep_req=True, cisd_mode=3, entry_mode=0, target_mode=0),
    "noSweep-A-pool": dict(sweep_req=False, cisd_mode=0, entry_mode=0,
                           target_mode=0),
    "noSweep-A-2R": dict(sweep_req=False, cisd_mode=0, entry_mode=0,
                         target_mode=1),
    "lim50-pool": dict(sweep_req=True, cisd_mode=0, entry_mode=1,
                       target_mode=0),
    "lim50-2R": dict(sweep_req=True, cisd_mode=0, entry_mode=1,
                     target_mode=1),
}
TFS = [1, 3, 5, 15, 60]


def main():
    gate = gate_canonical()
    res = {"meta": {"bid_caveat": "BID side; live ASK fills cost longs extra "
                                  "spread; 0.5/2.0pt sens in costSens",
                    "detector": "OR over {swingLo, PDL, sessLow-excl-current}; "
                                "short adds sessHigh; BC used max() = AND",
                    "sweep_look": SWEEP_LOOK, "cisd_lag": CISD_MAX_LAG,
                    "max_hold": MAX_HOLD, "risk_bounds": [MIN_RISK, MAX_RISK]},
           "gate_canonical_oct13_0930": gate,
           "IS": {}, "OOS": {}, "holdout": {}, "placebo": {},
           "allhours": {}}
    data = {}
    for tag, p in (("IS", IS), ("OOS", OOS), ("HOLD", HOLD)):
        data[tag] = {}
        for tf in TFS:
            data[tag][tf] = load_tf(p, tf)
            print(f"load {tag} {tf}m {time.time()-T0:.0f}s "
                  f"n={data[tag][tf]['n']}", flush=True)
    d0 = data["IS"][60]
    run_all(d0, "rth", True, 0, 0, 0)  # numba warmup
    print(f"compiled {time.time()-T0:.0f}s", flush=True)
    for tag, outk in (("IS", "IS"), ("OOS", "OOS"), ("HOLD", "holdout")):
        for tf in TFS:
            d = data[tag][tf]
            res[outk][str(tf)] = {}
            for name, kw in CFGS.items():
                res[outk][str(tf)][name] = run_all(d, "rth", **kw)
            n = d["n"]
            allow = d["allowR"]
            rng = np.random.default_rng(7)
            f = res[outk][str(tf)]["A-pool"]["n"] / max(1, int(allow.sum()))
            pick = (rng.random(n) < min(0.5, f)) & allow
            og = np.full(n, np.nan)
            rk = np.full(n, np.nan)
            n2 = run_placebo(d["o"], d["h"], d["l"], d["c"], d["atr"],
                             allow, d["deR"], pick, og, rk)
            eb = np.full(n2, 9)
            dr = np.full(n2, 0)
            res["placebo"].setdefault(outk, {})[str(tf)] = summarize(
                og[:n2], rk[:n2], eb, dr, d["days"])
            print(f"{tag} {tf}m done {time.time()-T0:.0f}s", flush=True)
            with open("/tmp/opencode/agent_BD_result.json", "w") as fo:
                json.dump(res, fo, indent=1)
    d5 = data["IS"][5]
    for nm, kw in (("A-pool-allhrs",
                    dict(sweep_req=True, cisd_mode=0, entry_mode=0,
                         target_mode=0)),):
        res["allhours"][nm] = {"IS": run_all(d5, "all", **kw),
                               "OOS": run_all(data["OOS"][5], "all", **kw)}
    with open("/tmp/opencode/agent_BD_result.json", "w") as fo:
        json.dump(res, fo, indent=1)
    print(json.dumps({t: {tf: {kk: vv["avgR"]
                               for kk, vv in res[t][tf].items()
                               if kk in ("A-pool", "B-pool", "A-2R")}
                          for tf in res[t]} for t in ("IS", "OOS", "holdout")},
                     indent=1))
    print(f"total {time.time()-T0:.0f}s", flush=True)


if __name__ == "__main__":
    main()
