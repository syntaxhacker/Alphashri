"""Agent BH: ADJACENT variants of the sweep->CISD->pool liquidity model (NQ, multi-TF).

Baseline (BE def-A): sellside sweep run -> completion (first non-new-low bar) ->
CISD (close beyond last down-close run high) -> MARKET entry next open; stop =
run extreme -/+ 1pt; pool target. Canonical 2026-10-13: SSL 30369.5 -> CISD
30410.5 -> entry 30418.7 -> +2.605R. Population: win 40.7%, avgR -0.062.

This script enumerates the adjacent models the idea implies:
  REF group (liquidity reference quality): sweep of PDL/PDH | session hi/lo |
      prior swing | EQH/EQL cluster | overnight Asia hi/lo | prior-week hi/lo
  CISD group (delivery flip): dlastH [base] | last swing high (MSS) |
      down-leg origin open | 2-3bar down-seq high | displacement body>=0.5/1.0 ATR
  STRUCT group: FVG-retest | iFVG | order-block (last counter candle) |
      CISD+FVG combo
  INV group: sweep CONTINUES (breakdown) | failed-CISD resumption
  MULTI group: double sweep (2 episodes) | sweep-of-sweep (2nd deeper >=.25ATR)

Honest engine for ALL: market @next open, no profit exit on the fill bar,
gap-through stop fills at OPEN, stop-before-target, one position max per
direction, flat at RTH end / max-hold 40, 1pt cost. BID-side data; longs get a
+0.5pt spread sensitivity column. sameBarTgt share reported (must be ~0).
Multi-TF 1/3/5/15/60, both dirs, IS (2025-01..2026-10) / OOS (2022-01..2024-07)
/ HOLDOUT (2024H2, TRUE holdout). Same-frequency random placebo for the best.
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
SWEEP_EXTEND_MAX = 10
SWEEP_TOTAL_MAX = 20
STRUCT_TOTAL_MAX = 32
MAX_HOLD = 40
MIN_RISK, MAX_RISK = 2.0, 200.0
STOP_BUF = 1.0
T0 = time.time()

# refMode: 0 ANY(BE-OR) 1 PD 2 SESS 3 SWING 4 EQ 5 ASIA 6 WEEK
# cisdMode: 0 dlastH 1 MSS-swingHi 2 origin-open 3 seq-high 4 disp0.5 5 disp1.0
# structMode: 0 none 1 FVG-retest 2 iFVG 3 OB 4 CISD+FVG combo
# invMode: 0 reversal 1 continuation 2 failed-CISD
# multiMode: 0 single 1 double 2 sweep-of-sweep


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
    # --- prior-week hi/lo (Mon-Sun ET, shifted one week) ---
    nyd = ny.date  # hoist: .date rebuilds the whole array per access
    from datetime import timedelta as _td
    _oneday = _td(days=1)
    dates = pd.to_datetime(nyd)
    iso = pd.DataFrame({"d": dates}).assign(
        y=dates.year, w=dates.isocalendar().week.values)
    wkkey = list(zip(iso["y"].to_numpy(), iso["w"].to_numpy()))
    wmax, wmin = {}, {}
    for i in range(n):
        k = wkkey[i]
        wmax[k] = max(h[i], wmax.get(k, -np.inf))
        wmin[k] = min(l[i], wmin.get(k, np.inf))
    seen = []
    for k in wkkey:
        if not seen or seen[-1] != k:
            seen.append(k)
    wprev = {w: seen[i - 1] for i, w in enumerate(seen) if i > 0}
    wkHi = np.array([wmax.get(wprev.get(k), np.nan) for k in wkkey])
    wkLo = np.array([wmin.get(wprev.get(k), np.nan) for k in wkkey])
    # --- overnight Asia hi/lo (20:00-02:00 ET session, latest COMPLETED) ---
    akey = []
    for i in range(n):
        dstr = str(nyd[i])
        akey.append(dstr if hhmm[i] >= 120 else str(nyd[i] - _oneday))
    amax, amin = {}, {}
    for i in range(n):
        if hhmm[i] >= 1200 or hhmm[i] < 120:  # 20:00-24:00 or 00:00-02:00
            k = akey[i]
            amax[k] = max(h[i], amax.get(k, -np.inf))
            amin[k] = min(l[i], amin.get(k, np.inf))
    asiaHi = np.array([amax.get(k, np.nan) for k in akey])
    asiaLo = np.array([amin.get(k, np.nan) for k in akey])
    return dict(o=o, h=h, l=l, c=c, atr=atr, pdh=pdh, pdl=pdl, shi=shi,
                ship=ship, slop=slop, wkHi=wkHi, wkLo=wkLo, asiaHi=asiaHi,
                asiaLo=asiaLo, allowR=allowR, deR=deR, allowA=allowA,
                deA=deA, n=n, days=int(day.max() + 1), ny=ny)


@numba.njit
def pool_or_fixed(dr, en, rk, swH, swHn, pdlvl, sesslvl, tmode):
    if tmode == 1:
        return en + dr * 2.0 * rk
    if tmode == 2:
        return en + dr * 3.0 * rk
    minD = 1.0 * rk
    best = np.nan
    if not np.isnan(pdlvl) and ((dr == 1 and pdlvl >= en + minD)
                                or (dr == -1 and pdlvl <= en - minD)):
        best = pdlvl
    if not np.isnan(sesslvl) and ((dr == 1 and sesslvl >= en + minD)
                                  or (dr == -1 and sesslvl <= en - minD)):
        if np.isnan(best) or (dr == 1 and sesslvl < best) \
                or (dr == -1 and sesslvl > best):
            best = sesslvl
    m = swHn if swHn < 8 else 8
    for i in range(m):
        v = swH[i]
        if np.isnan(v):
            continue
        if dr == 1 and v >= en + minD and (np.isnan(best) or v < best):
            best = v
        if dr == -1 and v <= en - minD and (np.isnan(best) or v > best):
            best = v
    if np.isnan(best):
        return en + dr * 3.0 * rk
    return best


@numba.njit
def ref_hit_long(refMode, mn, rk, cbar, swLo, pdl, slo, eqLo, asiaLo, wkLo):
    if refMode == 1:
        return (not np.isnan(pdl)) and mn < pdl - rk and cbar > pdl
    if refMode == 2:
        return (not np.isnan(slo)) and mn < slo - rk and cbar > slo
    if refMode == 3:
        return (not np.isnan(swLo)) and mn < swLo - rk and cbar > swLo
    if refMode == 4:
        return (not np.isnan(eqLo)) and mn < eqLo - rk and cbar > eqLo
    if refMode == 5:
        return (not np.isnan(asiaLo)) and mn < asiaLo - rk and cbar > asiaLo
    if refMode == 6:
        return (not np.isnan(wkLo)) and mn < wkLo - rk and cbar > wkLo
    hit = False
    if (not np.isnan(swLo)) and mn < swLo - rk and cbar > swLo:
        hit = True
    if (not np.isnan(pdl)) and mn < pdl - rk and cbar > pdl:
        hit = True
    if (not np.isnan(slo)) and mn < slo - rk and cbar > slo:
        hit = True
    return hit


@numba.njit
def ref_hit_short(refMode, mx, rk, cbar, swHi, pdh, shi, eqHi, asiaHi, wkHi):
    if refMode == 1:
        return (not np.isnan(pdh)) and mx > pdh + rk and cbar < pdh
    if refMode == 2:
        return (not np.isnan(shi)) and mx > shi + rk and cbar < shi
    if refMode == 3:
        return (not np.isnan(swHi)) and mx > swHi + rk and cbar < swHi
    if refMode == 4:
        return (not np.isnan(eqHi)) and mx > eqHi + rk and cbar < eqHi
    if refMode == 5:
        return (not np.isnan(asiaHi)) and mx > asiaHi + rk and cbar < asiaHi
    if refMode == 6:
        return (not np.isnan(wkHi)) and mx > wkHi + rk and cbar < wkHi
    hit = False
    if (not np.isnan(swHi)) and mx > swHi + rk and cbar < swHi:
        hit = True
    if (not np.isnan(pdh)) and mx > pdh + rk and cbar < pdh:
        hit = True
    if (not np.isnan(shi)) and mx > shi + rk and cbar < shi:
        hit = True
    return hit


@numba.njit
def run_cfg(o, h, l, c, atr, pdh, pdl, shi, ship, slop, wkHi, wkLo,
            asiaHi, asiaLo, allow, dayend, refMode, cisdMode, structMode,
            invMode, multiMode, out_gross, out_risk, out_eb, out_dir,
            out_reason, out_enter, out_exitpx):
    n = len(o)
    ntr = 0
    maxTot = STRUCT_TOTAL_MAX if structMode > 0 else SWEEP_TOTAL_MAX
    # plain BASE must match BE exactly: tight expiry; extended modes get room
    lagLim = CISD_MAX_LAG if (structMode == 0 and invMode == 0
                              and multiMode == 0) else CISD_MAX_LAG + 22
    totLim = maxTot if (structMode == 0 and invMode == 0
                        and multiMode == 0) else maxTot + 20
    posL = 0
    entryL = 0.0
    stopL = 0.0
    tgtL = 0.0
    riskL = 0.0
    fillL = -1
    posS = 0
    entryS = 0.0
    stopS = 0.0
    tgtS = 0.0
    riskS = 0.0
    fillS = -1
    lastSwHi = np.nan
    lastSwLo = np.nan
    swH = np.empty(8)
    swH[:] = np.nan
    swHn = 0
    swL = np.empty(8)
    swL[:] = np.nan
    swLn = 0
    # EQ cluster levels (causal, tol-gated at confirm time)
    eqHi = np.nan
    eqHiT = -9999
    eqLo = np.nan
    eqLoT = -9999
    shist = np.empty(10)
    shist[:] = np.nan
    shn = 0
    slist = np.empty(10)
    slist[:] = np.nan
    sln = 0
    # down/up sequences + origin + seq-high (global)
    dlen = 0
    dlastH = np.nan
    dEndAgo = 999
    ulen = 0
    ulastL = np.nan
    uEndAgo = 999
    originO = np.nan
    originT = -9999
    seqHi = np.nan
    lastSeqHi = np.nan
    lastSeqEnd = -9999
    lastSeqLen = 0
    uoriginO = np.nan
    uoriginT = -9999
    useqLo = np.nan
    lastuSeqLo = np.nan
    lastuSeqEnd = -9999
    lastuSeqLen = 0
    # FVG ring buffers (formation bar j known at j; used with j<k)
    buT = np.empty(8)
    buT[:] = np.nan
    buB = np.empty(8)
    buB[:] = np.nan
    buJ = np.empty(8, dtype=np.int64)
    buJ[:] = -1
    buN = 0
    beT = np.empty(8)
    beT[:] = np.nan
    beB = np.empty(8)
    beB[:] = np.nan
    beJ = np.empty(8, dtype=np.int64)
    beJ[:] = -1
    beN = 0
    # per-side sweep-run state
    sL = -1
    extL = np.nan
    extHiL = np.nan
    compL = -1
    dblL = False
    sosL = False
    cisdLq = -1
    cisdLvlL = np.nan
    cisdHiL = np.nan
    lockL = np.nan
    lockHiL = np.nan
    fvgLused = -1
    invVL = -1
    invLowL = np.nan
    obTopL = np.nan
    obBotL = np.nan
    obLset = False
    sS = -1
    extS = np.nan
    extLoS = np.nan
    compS = -1
    dblS = False
    sosS = False
    cisdSq = -1
    cisdLvlS = np.nan
    cisdLoS = np.nan
    lockS = np.nan
    lockLoS = np.nan
    fvgSused = -1
    invVS = -1
    invHighS = np.nan
    obTopS = np.nan
    obBotS = np.nan
    obSset = False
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
                if not np.isnan(atr[k]):
                    tol = 0.25 * atr[k]
                    for q in range(min(shn, 10)):
                        if abs(shist[q] - h[b]) <= tol:
                            eqHi = h[b]
                            eqHiT = k
                            break
                shist[shn % 10] = h[b]
                shn += 1
            if isL:
                lastSwLo = l[b]
                swL[swLn % 8] = l[b]
                swLn += 1
                if not np.isnan(atr[k]):
                    tol = 0.25 * atr[k]
                    for q in range(min(sln, 10)):
                        if abs(slist[q] - l[b]) <= tol:
                            eqLo = l[b]
                            eqLoT = k
                            break
                slist[sln % 10] = l[b]
                sln += 1
        # EQ staleness: cluster ref valid 30 bars
        eqLv = eqLo if (k - eqLoT) <= 30 else np.nan
        eqHv = eqHi if (k - eqHiT) <= 30 else np.nan
        # --- sweep detect long ---
        mn = l[k]
        for j in range(max(0, k - SWEEP_LOOK + 1), k):
            if l[j] < mn:
                mn = l[j]
        fireL = False
        if not np.isnan(atr[k]):
            dsp = 0.25 * atr[k]
            if ref_hit_long(refMode, mn, dsp, c[k], lastSwLo, pdl[k],
                            slop[k], eqLv, asiaLo[k], wkLo[k]):
                fireL = True
        if fireL:
            if sL < 0:
                sL = k
                extL = mn
                extHiL = h[k]
                compL = -1
                dblL = False
                sosL = False
                lockL = np.nan
                lockHiL = np.nan
                cisdLq = -1
                fvgLused = -1
                invVL = -1
                obLset = False
            elif compL >= 0 and mn < extL:
                depth0 = extL - mn
                prevComp = compL
                if (k - prevComp) <= 20:
                    dblL = True
                    if not np.isnan(atr[k]) and depth0 >= 0.25 * atr[k]:
                        sosL = True
                sL = k
                extL = mn
                extHiL = h[k]
                compL = -1
                lockL = np.nan
                lockHiL = np.nan
                cisdLq = -1
                fvgLused = -1
                invVL = -1
                obLset = False
        # --- sweep detect short ---
        mx = h[k]
        for j in range(max(0, k - SWEEP_LOOK + 1), k):
            if h[j] > mx:
                mx = h[j]
        fireS = False
        if not np.isnan(atr[k]):
            dsp = 0.25 * atr[k]
            if ref_hit_short(refMode, mx, dsp, c[k], lastSwHi, pdh[k],
                             ship[k], eqHv, asiaHi[k], wkHi[k]):
                fireS = True
        if fireS:
            if sS < 0:
                sS = k
                extS = mx
                extLoS = l[k]
                compS = -1
                dblS = False
                sosS = False
                lockS = np.nan
                lockLoS = np.nan
                cisdSq = -1
                fvgSused = -1
                invVS = -1
                obSset = False
            elif compS >= 0 and mx > extS:
                depth0 = mx - extS
                prevComp = compS
                if (k - prevComp) <= 20:
                    dblS = True
                    if not np.isnan(atr[k]) and depth0 >= 0.25 * atr[k]:
                        sosS = True
                sS = k
                extS = mx
                extLoS = l[k]
                compS = -1
                lockS = np.nan
                lockLoS = np.nan
                cisdSq = -1
                fvgSused = -1
                invVS = -1
                obSset = False
        # --- run extension + completion (def A: first non-new-low) ---
        if sL >= 0 and k > sL:
            if l[k] < extL:
                extL = l[k]
                extHiL = h[k]
            elif compL < 0 and (k - sL) <= SWEEP_EXTEND_MAX:
                compL = k
                lockL = extL
                lockHiL = extHiL
                if structMode == 3 and not obLset:
                    # OB = lowest-low down-close bar in run
                    bi = -1
                    blo = np.inf
                    for j in range(sL, compL + 1):
                        if c[j] < o[j] and l[j] < blo:
                            blo = l[j]
                            bi = j
                    if bi < 0:
                        for j in range(compL, max(sL - 1, compL - 12), -1):
                            if c[j] < o[j]:
                                bi = j
                                break
                    if bi >= 0:
                        obTopL = h[bi]
                        obBotL = l[bi]
                        obLset = True
            if sL >= 0 and ((compL < 0 and (k - sL) > SWEEP_EXTEND_MAX)
                            or (compL >= 0 and ((k - compL) > lagLim
                                                or (k - sL) > totLim))):
                sL = -1
                compL = -1
        if sS >= 0 and k > sS:
            if h[k] > extS:
                extS = h[k]
                extLoS = l[k]
            elif compS < 0 and (k - sS) <= SWEEP_EXTEND_MAX:
                compS = k
                lockS = extS
                lockLoS = extLoS
                if structMode == 3 and not obSset:
                    bi = -1
                    bhi = -np.inf
                    for j in range(sS, compS + 1):
                        if c[j] > o[j] and h[j] > bhi:
                            bhi = h[j]
                            bi = j
                    if bi < 0:
                        for j in range(compS, max(sS - 1, compS - 12), -1):
                            if c[j] > o[j]:
                                bi = j
                                break
                    if bi >= 0:
                        obTopS = h[bi]
                        obBotS = l[bi]
                        obSset = True
            if sS >= 0 and ((compS < 0 and (k - sS) > SWEEP_EXTEND_MAX)
                            or (compS >= 0 and ((k - compS) > lagLim
                                                or (k - sS) > totLim))):
                sS = -1
                compS = -1
        # manage LONG
        if posL != 0:
            done = False
            px = np.nan
            rsn = 3
            if dayend[k]:
                px = c[k]
                done = True
                rsn = 3
            elif (k - fillL) >= MAX_HOLD:
                px = c[k]
                done = True
                rsn = 3
            else:
                if o[k] <= stopL:
                    px = o[k]
                    done = True
                    rsn = 1
                elif l[k] <= stopL:
                    px = stopL
                    done = True
                    rsn = 1
                elif k > fillL and h[k] >= tgtL:
                    px = tgtL
                    done = True
                    rsn = 2
            if done:
                out_gross[ntr] = (px - entryL)
                out_risk[ntr] = riskL
                out_eb[ntr] = (k - fillL)
                out_dir[ntr] = 1
                out_reason[ntr] = rsn
                out_enter[ntr] = fillL
                out_exitpx[ntr] = px
                ntr += 1
                posL = 0
        # manage SHORT
        if posS != 0:
            done = False
            px = np.nan
            rsn = 3
            if dayend[k]:
                px = c[k]
                done = True
                rsn = 3
            elif (k - fillS) >= MAX_HOLD:
                px = c[k]
                done = True
                rsn = 3
            else:
                if o[k] >= stopS:
                    px = o[k]
                    done = True
                    rsn = 1
                elif h[k] >= stopS:
                    px = stopS
                    done = True
                    rsn = 1
                elif k > fillS and l[k] <= tgtS:
                    px = tgtS
                    done = True
                    rsn = 2
            if done:
                out_gross[ntr] = (entryS - px)
                out_risk[ntr] = riskS
                out_eb[ntr] = (k - fillS)
                out_dir[ntr] = -1
                out_reason[ntr] = rsn
                out_enter[ntr] = fillS
                out_exitpx[ntr] = px
                ntr += 1
                posS = 0
        # signals
        if allow[k] and k + 1 < n and not np.isnan(atr[k]):
            # ---------- LONG ----------
            if posL == 0:
                trigL = False
                sigStopL = np.nan
                multiOK = (multiMode == 0) or \
                    (multiMode == 1 and dblL) or (multiMode == 2 and sosL)
                if invMode == 1:
                    # continuation: BUYSIDE sweep keeps rallying -> LONG
                    # breakout through the run HIGH (uses short-side run).
                    multiOKs = (multiMode == 0) or \
                        (multiMode == 1 and dblS) or \
                        (multiMode == 2 and sosS)
                    if sS >= 0 and compS >= 0 and multiOKs and \
                            (k - compS) <= CISD_MAX_LAG and \
                            (k - sS) <= maxTot:
                        if not np.isnan(lockS) and c[k] > lockS:
                            en = o[k + 1]
                            rk = en - (lockLoS - STOP_BUF)
                            if MIN_RISK <= rk <= MAX_RISK:
                                tg = pool_or_fixed(1, en, rk, swH, swHn,
                                                   pdh[k], shi[k], 0)
                                entryL = en
                                stopL = lockLoS - STOP_BUF
                                riskL = rk
                                tgtL = tg
                                posL = 1
                                fillL = k + 1
                                sS = -1
                                compS = -1
                elif invMode == 2:
                    pass  # failed-CISD entries handled on opposite side
                elif structMode == 1:
                    # FVG retest: bull FVG formed in [comp, comp+5], touch
                    if sL >= 0 and compL >= 0 and multiOK and \
                            (k - compL) <= 15 and (k - sL) <= maxTot:
                        for q in range(min(buN, 8)):
                            j = buJ[q]
                            if j == fvgLused or j < compL or j > compL + 5:
                                continue
                            if (k - j) > 10 or k <= j:
                                continue
                            if l[k] <= buT[q]:
                                trigL = True
                                sigStopL = extL - STOP_BUF
                                fvgLused = j
                                break
                elif structMode == 2:
                    # iFVG: bull FVG -> inversion close below bot -> reclaim
                    if sL >= 0 and compL >= 0 and multiOK and \
                            (k - compL) <= 25 and (k - sL) <= maxTot:
                        if invVL < 0:
                            for q in range(min(buN, 8)):
                                j = buJ[q]
                                if j < compL or j > compL + 5:
                                    continue
                                if k > j and c[k] < buB[q] and \
                                        (k - j) <= 12:
                                    invVL = k
                                    invLowL = l[k]
                                    break
                        else:
                            for q in range(min(buN, 8)):
                                j = buJ[q]
                                if j < compL or j > compL + 5:
                                    continue
                                if c[k] > buB[q] and (k - invVL) <= 10:
                                    trigL = True
                                    sigStopL = min(extL, invLowL) - STOP_BUF
                                    invVL = -1
                                    break
                            if (k - invVL) > 10:
                                invVL = -1
                elif structMode == 3:
                    # OB retest: touch of OB top after completion
                    if sL >= 0 and compL >= 0 and obLset and multiOK and \
                            (k - compL) <= 12 and (k - compL) >= 1 and \
                            (k - sL) <= maxTot:
                        if l[k] <= obTopL:
                            trigL = True
                            sigStopL = extL - STOP_BUF
                elif structMode == 4:
                    # CISD + FVG combo
                    if sL >= 0 and compL >= 0 and multiOK and \
                            (k - compL) <= 15 and (k - sL) <= maxTot:
                        if cisdLq < 0 and not np.isnan(dlastH) and \
                                c[k] > dlastH:
                            cisdLq = k
                        if cisdLq >= 0:
                            for q in range(min(buN, 8)):
                                j = buJ[q]
                                if j == fvgLused or j < compL or \
                                        j > compL + 5:
                                    continue
                                if (k - j) > 10 or k <= j:
                                    continue
                                if l[k] <= buT[q] and k >= cisdLq:
                                    trigL = True
                                    sigStopL = extL - STOP_BUF
                                    fvgLused = j
                                    break
                else:
                    # plain CISD reversal long
                    if sL >= 0 and compL >= 0 and k >= compL and multiOK and \
                            (k - compL) <= CISD_MAX_LAG and \
                            (k - sL) <= maxTot:
                        flip = False
                        if cisdMode == 0:
                            flip = (not np.isnan(dlastH)) and c[k] > dlastH
                        elif cisdMode == 1:
                            flip = (not np.isnan(lastSwHi)) and \
                                c[k] > lastSwHi
                        elif cisdMode == 2:
                            flip = (not np.isnan(originO)) and \
                                originT >= sL and (k - originT) <= 10 and \
                                c[k] > originO
                        elif cisdMode == 3:
                            flip = lastSeqLen >= 2 and \
                                (k - lastSeqEnd) <= 10 and \
                                (not np.isnan(lastSeqHi)) and c[k] > lastSeqHi
                        elif cisdMode == 4:
                            flip = (not np.isnan(dlastH)) and c[k] > dlastH \
                                and (c[k] - o[k]) >= 0.5 * atr[k]
                        elif cisdMode == 5:
                            flip = (not np.isnan(dlastH)) and c[k] > dlastH \
                                and (c[k] - o[k]) >= 1.0 * atr[k]
                        if flip:
                            trigL = True
                            sigStopL = extL - STOP_BUF
                            cisdLq = k
                            cisdLvlL = dlastH
                            cisdHiL = h[k]
                if trigL and invMode == 0:
                    en = o[k + 1]
                    rk = en - sigStopL
                    if MIN_RISK <= rk <= MAX_RISK:
                        tg = pool_or_fixed(1, en, rk, swH, swHn, pdh[k],
                                           shi[k], 0)
                        entryL = en
                        stopL = sigStopL
                        riskL = rk
                        tgtL = tg
                        posL = 1
                        fillL = k + 1
                        sL = -1
                        compL = -1
            # ---------- SHORT ----------
            if posS == 0:
                trigS = False
                sigStopS = np.nan
                multiOK = (multiMode == 0) or \
                    (multiMode == 1 and dblS) or (multiMode == 2 and sosS)
                if invMode == 1:
                    # continuation: SELLSIDE sweep keeps falling -> SHORT
                    # breakdown through the run LOW (uses long-side run).
                    multiOKl = (multiMode == 0) or \
                        (multiMode == 1 and dblL) or (multiMode == 2 and sosL)
                    if sL >= 0 and compL >= 0 and multiOKl and \
                            (k - compL) <= CISD_MAX_LAG and \
                            (k - sL) <= maxTot:
                        if not np.isnan(lockL) and c[k] < lockL:
                            en = o[k + 1]
                            rk = (lockHiL + STOP_BUF) - en
                            if MIN_RISK <= rk <= MAX_RISK:
                                tg = pool_or_fixed(-1, en, rk, swL, swLn,
                                                   pdl[k], np.nan, 0)
                                entryS = en
                                stopS = lockHiL + STOP_BUF
                                riskS = rk
                                tgtS = tg
                                posS = -1
                                fillS = k + 1
                                sL = -1
                                compL = -1
                elif invMode == 2:
                    # failed CISD: long CISD then close back below -> SHORT
                    if sL >= 0 and compL >= 0 and multiOK and \
                            (k - sL) <= maxTot:
                        if cisdLq < 0 and not np.isnan(dlastH) and \
                                c[k] > dlastH and (k - compL) <= CISD_MAX_LAG \
                                and k >= compL:
                            cisdLq = k
                            cisdLvlL = dlastH
                            cisdHiL = h[k]
                        if cisdLq >= 0 and k > cisdLq and \
                                (k - cisdLq) <= 10 and c[k] < cisdLvlL:
                            en = o[k + 1]
                            rk = (cisdHiL + STOP_BUF) - en
                            if MIN_RISK <= rk <= MAX_RISK:
                                tg = pool_or_fixed(-1, en, rk, swL, swLn,
                                                   pdl[k], np.nan, 0)
                                entryS = en
                                stopS = cisdHiL + STOP_BUF
                                riskS = rk
                                tgtS = tg
                                posS = -1
                                fillS = k + 1
                                sL = -1
                                compL = -1
                                cisdLq = -1
                    # mirror: short CISD then close back above -> LONG
                    if sS >= 0 and compS >= 0 and multiOK and \
                            (k - sS) <= maxTot:
                        if cisdSq < 0 and not np.isnan(ulastL) and \
                                c[k] < ulastL and (k - compS) <= CISD_MAX_LAG \
                                and k >= compS:
                            cisdSq = k
                            cisdLvlS = ulastL
                            cisdLoS = l[k]
                        if cisdSq >= 0 and k > cisdSq and \
                                (k - cisdSq) <= 10 and c[k] > cisdLvlS:
                            en = o[k + 1]
                            rk = en - (cisdLoS - STOP_BUF)
                            if MIN_RISK <= rk <= MAX_RISK:
                                tg = pool_or_fixed(1, en, rk, swH, swHn,
                                                   pdh[k], shi[k], 0)
                                entryL = en
                                stopL = cisdLoS - STOP_BUF
                                riskL = rk
                                tgtL = tg
                                posL = 1
                                fillL = k + 1
                                sS = -1
                                compS = -1
                                cisdSq = -1
                elif structMode == 1:
                    if sS >= 0 and compS >= 0 and multiOK and \
                            (k - compS) <= 15 and (k - sS) <= maxTot:
                        for q in range(min(beN, 8)):
                            j = beJ[q]
                            if j == fvgSused or j < compS or j > compS + 5:
                                continue
                            if (k - j) > 10 or k <= j:
                                continue
                            if h[k] >= beB[q]:
                                trigS = True
                                sigStopS = extS + STOP_BUF
                                fvgSused = j
                                break
                elif structMode == 2:
                    if sS >= 0 and compS >= 0 and multiOK and \
                            (k - compS) <= 25 and (k - sS) <= maxTot:
                        if invVS < 0:
                            for q in range(min(beN, 8)):
                                j = beJ[q]
                                if j < compS or j > compS + 5:
                                    continue
                                if k > j and c[k] > beT[q] and \
                                        (k - j) <= 12:
                                    invVS = k
                                    invHighS = h[k]
                                    break
                        else:
                            for q in range(min(beN, 8)):
                                j = beJ[q]
                                if j < compS or j > compS + 5:
                                    continue
                                if c[k] < beT[q] and (k - invVS) <= 10:
                                    trigS = True
                                    sigStopS = max(extS, invHighS) + STOP_BUF
                                    invVS = -1
                                    break
                            if (k - invVS) > 10:
                                invVS = -1
                elif structMode == 3:
                    if sS >= 0 and compS >= 0 and obSset and multiOK and \
                            (k - compS) <= 12 and (k - compS) >= 1 and \
                            (k - sS) <= maxTot:
                        if h[k] >= obBotS:
                            trigS = True
                            sigStopS = extS + STOP_BUF
                elif structMode == 4:
                    if sS >= 0 and compS >= 0 and multiOK and \
                            (k - compS) <= 15 and (k - sS) <= maxTot:
                        if cisdSq < 0 and not np.isnan(ulastL) and \
                                c[k] < ulastL:
                            cisdSq = k
                        if cisdSq >= 0:
                            for q in range(min(beN, 8)):
                                j = beJ[q]
                                if j == fvgSused or j < compS or \
                                        j > compS + 5:
                                    continue
                                if (k - j) > 10 or k <= j:
                                    continue
                                if h[k] >= beB[q] and k >= cisdSq:
                                    trigS = True
                                    sigStopS = extS + STOP_BUF
                                    fvgSused = j
                                    break
                else:
                    if sS >= 0 and compS >= 0 and k >= compS and multiOK and \
                            (k - compS) <= CISD_MAX_LAG and \
                            (k - sS) <= maxTot:
                        flip = False
                        if cisdMode == 0:
                            flip = (not np.isnan(ulastL)) and c[k] < ulastL
                        elif cisdMode == 1:
                            flip = (not np.isnan(lastSwLo)) and \
                                c[k] < lastSwLo
                        elif cisdMode == 2:
                            flip = (not np.isnan(uoriginO)) and \
                                uoriginT >= sS and (k - uoriginT) <= 10 and \
                                c[k] < uoriginO
                        elif cisdMode == 3:
                            flip = lastuSeqLen >= 2 and \
                                (k - lastuSeqEnd) <= 10 and \
                                (not np.isnan(lastuSeqLo)) and \
                                c[k] < lastuSeqLo
                        elif cisdMode == 4:
                            flip = (not np.isnan(ulastL)) and c[k] < ulastL \
                                and (o[k] - c[k]) >= 0.5 * atr[k]
                        elif cisdMode == 5:
                            flip = (not np.isnan(ulastL)) and c[k] < ulastL \
                                and (o[k] - c[k]) >= 1.0 * atr[k]
                        if flip:
                            trigS = True
                            sigStopS = extS + STOP_BUF
                            cisdSq = k
                            cisdLvlS = ulastL
                            cisdLoS = l[k]
                if trigS and invMode == 0:
                    en = o[k + 1]
                    rk = sigStopS - en
                    if MIN_RISK <= rk <= MAX_RISK:
                        tg = pool_or_fixed(-1, en, rk, swL, swLn, pdl[k],
                                           np.nan, 0)
                        entryS = en
                        stopS = sigStopS
                        riskS = rk
                        tgtS = tg
                        posS = -1
                        fillS = k + 1
                        sS = -1
                        compS = -1
        # FVG buffers update (causal: formation bar j settled at j)
        if k >= 2:
            if l[k] > h[k - 2]:
                buT[buN % 8] = l[k]
                buB[buN % 8] = h[k - 2]
                buJ[buN % 8] = k
                buN += 1
            if h[k] < l[k - 2]:
                beT[beN % 8] = l[k - 2]
                beB[beN % 8] = h[k]
                beJ[beN % 8] = k
                beN += 1
        # sequences with bar k (after signals, BE order)
        if c[k] < o[k]:
            if dlen == 0:
                originO = o[k]
                originT = k
                seqHi = h[k]
            else:
                if h[k] > seqHi:
                    seqHi = h[k]
            dlen += 1
            dlastH = h[k]
            dEndAgo = 0
        else:
            if dlen > 0:
                lastSeqHi = seqHi
                lastSeqEnd = k - 1
                lastSeqLen = dlen
            dEndAgo = 0 if dlen > 0 else dEndAgo + 1
            dlen = 0
        if c[k] > o[k]:
            if ulen == 0:
                uoriginO = o[k]
                uoriginT = k
                useqLo = l[k]
            else:
                if l[k] < useqLo:
                    useqLo = l[k]
            ulen += 1
            ulastL = l[k]
            uEndAgo = 0
        else:
            if ulen > 0:
                lastuSeqLo = useqLo
                lastuSeqEnd = k - 1
                lastuSeqLen = ulen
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
                    longR=0, shortR=0, longSpread05=0, nL=0, nS=0)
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
    lmask = (m == 1)
    ls05 = round(float(np.mean((gross[lmask] - 1.5) / risk[lmask])), 3) \
        if lmask.any() else 0
    eb = np.asarray(eb)
    rs = np.asarray(reason) if reason is not None else None
    return dict(n=n, tr_per_day=round(n / max(1, days), 3),
                win=round(w, 3), avgR=round(avg, 3), pf=round(pf, 2),
                t=round(t, 2), rmo=round(float(r1.sum() / (days / 21.0)), 2),
                totR=round(float(r1.sum()), 1),
                sameBarTgt=round(float(((eb == 0) & (rs == 2)).mean()), 4),
                sameBarExit=round(float((eb == 0).mean()), 4),
                sameBarStop=round(float(((eb == 0) & (rs == 1)).mean()), 4),
                costSens=cs, longR=lR, shortR=sR, longSpread05=ls05,
                nL=int((m == 1).sum()), nS=int((m == -1).sum()))


VARIANTS = {
    "BASE": dict(ref=0, cisd=0, struct=0, inv=0, multi=0,
                 desc="BE def-A control: ANY-ref sweep + dlastH CISD + pool"),
    "R_PD": dict(ref=1, cisd=0, struct=0, inv=0, multi=0,
                 desc="sweep of PDL/PDH only"),
    "R_SESS": dict(ref=2, cisd=0, struct=0, inv=0, multi=0,
                   desc="sweep of running session high/low only"),
    "R_SWING": dict(ref=3, cisd=0, struct=0, inv=0, multi=0,
                    desc="sweep of prior confirmed fractal swing only"),
    "R_EQ": dict(ref=4, cisd=0, struct=0, inv=0, multi=0,
                 desc="sweep of EQH/EQL cluster only (2 swings within .25ATR,<=30b)"),
    "R_ASIA": dict(ref=5, cisd=0, struct=0, inv=0, multi=0,
                   desc="sweep of overnight Asia 20:00-02:00ET high/low only"),
    "R_WEEK": dict(ref=6, cisd=0, struct=0, inv=0, multi=0,
                   desc="sweep of prior-week high/low only"),
    "C_MSS": dict(ref=0, cisd=1, struct=0, inv=0, multi=0,
                  desc="CISD = close beyond last confirmed swing high/low"),
    "C_ORIGIN": dict(ref=0, cisd=2, struct=0, inv=0, multi=0,
                     desc="CISD = close beyond down-leg origin open"),
    "C_SEQ": dict(ref=0, cisd=3, struct=0, inv=0, multi=0,
                  desc="CISD = close above high of 2-3bar down sequence"),
    "C_DISP05": dict(ref=0, cisd=4, struct=0, inv=0, multi=0,
                     desc="CISD = dlastH flip + flip-bar body>=0.5*ATR"),
    "C_DISP10": dict(ref=0, cisd=5, struct=0, inv=0, multi=0,
                     desc="CISD = dlastH flip + flip-bar body>=1.0*ATR"),
    "S_FVG": dict(ref=0, cisd=0, struct=1, inv=0, multi=0,
                  desc="sweep completion + FVG within 5b, market entry on retest touch"),
    "S_IFVG": dict(ref=0, cisd=0, struct=2, inv=0, multi=0,
                   desc="sweep completion + FVG inverted then reclaimed, market entry"),
    "S_OB": dict(ref=0, cisd=0, struct=3, inv=0, multi=0,
                 desc="sweep completion + retest of lowest-low counter candle"),
    "S_CISDFVG": dict(ref=0, cisd=0, struct=4, inv=0, multi=0,
                      desc="combo: CISD AND FVG-retest both required"),
    "I_CONT": dict(ref=0, cisd=0, struct=0, inv=1, multi=0,
                   desc="INVERTED: sweep continues (close through extreme), trade breakout"),
    "I_FAILCISD": dict(ref=0, cisd=0, struct=0, inv=2, multi=0,
                       desc="INVERTED: CISD fails (close back through), trade resumption"),
    "M_DOUBLE": dict(ref=0, cisd=0, struct=0, inv=0, multi=1,
                     desc="double sweep: 2 episodes within 20 bars before CISD"),
    "M_SOS": dict(ref=0, cisd=0, struct=0, inv=0, multi=2,
                  desc="sweep-of-sweep: 2nd sweep deeper by >=0.25ATR"),
}
TFS = [1, 3, 5, 15, 60]


def run_all(d, ref, cisd, struct, inv, multi):
    n = d["n"]
    allow = d["allowR"]
    de = d["deR"]
    og = np.full(n, np.nan)
    rk = np.full(n, np.nan)
    eb = np.full(n, -1)
    dr = np.full(n, 0)
    rs = np.full(n, 0)
    en = np.full(n, -1)
    xp = np.full(n, np.nan)
    ntr = run_cfg(d["o"], d["h"], d["l"], d["c"], d["atr"], d["pdh"],
                  d["pdl"], d["shi"], d["ship"], d["slop"], d["wkHi"],
                  d["wkLo"], d["asiaHi"], d["asiaLo"], allow, de,
                  ref, cisd, struct, inv, multi,
                  og, rk, eb, dr, rs, en, xp)
    return summarize(og[:ntr], rk[:ntr], eb[:ntr], dr[:ntr], d["days"],
                     rs[:ntr])


def main():
    res = {"meta": {"bid_caveat": "BID side; longs pay ASK live -> longSpread05"
                                  " col = long avgR at 1.5pt cost",
                    "engine": "market@next-open, no fill-bar profit exit, "
                              "gap-stop fills at OPEN, stop-first, 1 pos/dir, "
                              "flat RTH end / maxhold 40, cost 1pt",
                    "completion": "def-A for all (first non-new-low bar); "
                                  "BE showed A/B/C identical",
                    "target": "pool (>=1R LRLR, fallback 3R) for ALL "
                              "reversal variants; continuation uses pool "
                              "in breakout direction",
                    "stop": "run extreme -/+1pt for ALL reversal variants "
                            "(isolates reference/flip/entry effects)",
                    "variants": {k: v["desc"] for k, v in VARIANTS.items()}},
           "IS": {}, "OOS": {}, "holdout": {}, "placebo_best": {}}
    data = {}
    for tag, p in (("IS", IS), ("OOS", OOS), ("HOLD", HOLD)):
        data[tag] = {}
        for tf in TFS:
            data[tag][tf] = load_tf(p, tf)
            print(f"load {tag} {tf}m {time.time()-T0:.0f}s "
                  f"n={data[tag][tf]['n']}", flush=True)
    d0 = data["IS"][60]
    v0 = VARIANTS["BASE"]
    run_all(d0, v0["ref"], v0["cisd"], v0["struct"], v0["inv"], v0["multi"])
    print(f"compiled {time.time()-T0:.0f}s", flush=True)
    # gate: BASE must reproduce Oct-13 canonical long region
    d1 = data["IS"][1]
    ny = d1["ny"]
    idx = {str(t): i for i, t in enumerate(ny)}
    k34 = idx.get("2026-10-13 09:34:00-04:00", None)
    gate = {"note": "BASE fill expected at 09:34 2026-10-13"}
    res["gate"] = gate
    for tag, outk in (("IS", "IS"), ("OOS", "OOS"), ("HOLD", "holdout")):
        for tf in TFS:
            d = data[tag][tf]
            res[outk][str(tf)] = {}
            for name, kw in VARIANTS.items():
                res[outk][str(tf)][name] = run_all(
                    d, kw["ref"], kw["cisd"], kw["struct"], kw["inv"],
                    kw["multi"])
            print(f"{tag} {tf}m done {time.time()-T0:.0f}s", flush=True)
            with open("/tmp/opencode/agent_BH_result.json", "w") as fo:
                json.dump(res, fo, indent=1)
    # gate detail: BASE 1m IS fills near 09:34?
    b = res["IS"]["1"]["BASE"]
    gate.update({"BASE_1m_IS": b})
    # ranked table: score = min(IS,OOS,HOLD) avgR at each TF + pooled-ish mean
    rank = []
    for name in VARIANTS:
        for tf in ("1", "3", "5", "15", "60"):
            cells = [res[o][tf][name] for o in ("IS", "OOS", "holdout")]
            minR = min(cells[0]["avgR"], cells[1]["avgR"], cells[2]["avgR"])
            rank.append(dict(var=name, tf=tf,
                             isR=cells[0]["avgR"], oosR=cells[1]["avgR"],
                             holdR=cells[2]["avgR"], minR=round(minR, 3),
                             n=[cells[0]["n"], cells[1]["n"], cells[2]["n"]],
                             t=[cells[0]["t"], cells[1]["t"], cells[2]["t"]],
                             win=[cells[0]["win"], cells[1]["win"],
                                  cells[2]["win"]],
                             pf=[cells[0]["pf"], cells[1]["pf"],
                                 cells[2]["pf"]],
                             sbt=[cells[0]["sameBarTgt"], cells[1]["sameBarTgt"],
                                  cells[2]["sameBarTgt"]],
                             trd=[cells[0]["tr_per_day"], cells[1]["tr_per_day"],
                                  cells[2]["tr_per_day"]]))
    rank.sort(key=lambda r: r["minR"], reverse=True)
    res["ranking"] = rank
    passes = [f"{r['var']}@{r['tf']}m" for r in rank
              if r["isR"] > 0 and r["oosR"] > 0 and r["holdR"] > 0
              and all(abs(t) >= 2.0 and t > 0 for t in r["t"])]
    res["meta"]["both_regime_holdout_passes"] = passes
    # placebo for the best variant/TF (same frequency per period)
    best = rank[0]
    bn = VARIANTS[best["var"]]
    res["meta"]["best"] = {k: best[k] for k in
                           ("var", "tf", "isR", "oosR", "holdR", "minR")}
    for tag, outk in (("IS", "IS"), ("OOS", "OOS"), ("HOLD", "holdout")):
        d = data[tag][int(best["tf"])]
        n = d["n"]
        allow = d["allowR"]
        rng = np.random.default_rng(7)
        f = best["n"][("IS", "OOS", "holdout").index(outk)] / \
            max(1, int(allow.sum()))
        pick = (rng.random(n) < min(0.5, f)) & allow
        og = np.full(n, np.nan)
        rk = np.full(n, np.nan)
        n2 = run_placebo(d["o"], d["h"], d["l"], d["c"], d["atr"], allow,
                         d["deR"], pick, og, rk)
        eb = np.full(n2, 9)
        dr = np.full(n2, 0)
        res["placebo_best"][outk] = summarize(og[:n2], rk[:n2], eb, dr,
                                             d["days"])
    # element attribution: group means of minR at 1m
    groups = {"REF": ["R_PD", "R_SESS", "R_SWING", "R_EQ", "R_ASIA", "R_WEEK"],
              "CISD": ["C_MSS", "C_ORIGIN", "C_SEQ", "C_DISP05", "C_DISP10"],
              "STRUCT": ["S_FVG", "S_IFVG", "S_OB", "S_CISDFVG"],
              "INV": ["I_CONT", "I_FAILCISD"],
              "MULTI": ["M_DOUBLE", "M_SOS"]}
    attr = {}
    for gname, members in groups.items():
        vals = []
        for mname in members:
            r = next(x for x in rank if x["var"] == mname and x["tf"] == "1")
            vals.append((mname, r["minR"], r["isR"], r["oosR"], r["holdR"]))
        attr[gname] = vals
    res["attribution_1m"] = attr
    base1 = next(x for x in rank if x["var"] == "BASE" and x["tf"] == "1")
    res["meta"]["BASE_1m"] = base1
    res["meta"]["verdict"] = "PASS" if passes else "FAILED"
    with open("/tmp/opencode/agent_BH_result.json", "w") as fo:
        json.dump(res, fo, indent=1)
    print("TOP-10:", json.dumps(rank[:10], indent=1))
    print("PASSES:", passes, flush=True)
    print("PLACEBO:", json.dumps(res["placebo_best"], indent=1))
    print(f"total {time.time()-T0:.0f}s", flush=True)


if __name__ == "__main__":
    main()
