"""Agent BE: TIMING-CORRECTED sweep + CISD + LRLR pool-target (NQ, multi-TF).

Bug fixed (proved 2026-10-13 NQ 1m): BC/BD fired the CISD on the FIRST bar
close after the sweep (09:30: low 30395.5, close 30426.2 -> entry 30426.0,
stop 30394.5). The market then made NEW lows 09:31 (30386) and 09:32
(30369.5) -> STOPPED -1.13R before rallying +220pts to 30594.

Fix: the CISD is taken only AFTER the sweep has COMPLETED (low is locked).
Sweep run: starts at the OR-sweep bar s (BD detector: sweep of ANY ONE of
{prior fractal swing low, PDL, running session low excl. current} + reclaim
close; short side mirrored + session high). The run EXTENDS while new
extremes print; the stop is the deepest run extreme locked at entry time.

Completion definitions tested:
  (a) first bar t>s that does NOT make a new low (low[t] > run extreme);
  (b) close back above the HIGH of the deepest-low bar so far (extreme-bar
      reclaim; causal: argmin over s..t known at t);
  (c) fractal (L=2) swing low confirmed at/after s, at the run extreme.
CISD = first close above the HIGH of the most recent down-close bar
(dlastH, BD mode-A definition) at/after the completion bar.
Entry = MARKET at next open. Stop = run extreme -/+ 1pt (locked at entry,
uses only bars <= signal bar -- never a future low).

Honest engine (same as BC/BD): market @next open, no profit exit on the
fill bar, gap-through stop fills at OPEN, stop-before-target, one position,
flat at RTH end / max-hold 40, 1pt cost (0.5/2.0 derived analytically).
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
CISD_MAX_LAG = 10      # completion -> CISD
SWEEP_EXTEND_MAX = 10  # sweep bar -> completion
SWEEP_TOTAL_MAX = 20   # sweep bar -> signal
MAX_HOLD = 40
MIN_RISK, MAX_RISK = 2.0, 200.0
STOP_BUF = 1.0
T0 = time.time()

# complete_mode codes: 0=A(first non-new-low) 1=B(extreme-bar reclaim)
# 2=C(fractal confirm) 3=IMMediate (no completion gate = BD behaviour)
CM_A, CM_B, CM_C, CM_IMM = 0, 1, 2, 3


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
    # A "pool" must clear >=1R: nearer micro-fractals are noise, not LRLR
    # liquidity (Oct-13: an 8pt/0.17R overnight wiggle at 30427.2 sat between
    # entry 30418.7 and the real pool 30550.5; taking it turns the setup
    # into an untradeable scalp). Skip sub-1R levels, fallback 3R.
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
def run_cfg(o, h, l, c, atr, pdh, pdl, shi, ship, slop, allow, dayend,
            sweep_req, complete_mode, cisd_req, target_mode,
            out_gross, out_risk, out_eb, out_dir, out_reason,
            out_enter, out_exitpx):
    n = len(o)
    ntr = 0
    # INDEPENDENT per-direction slots (BE structural change vs BD's shared
    # slot): a long setup and a short setup are different trades. Oct-13
    # proof: the 09:31 mirror-short (-1R) must not cancel the 09:33
    # canonical long (+2.6R); a live trader running both sides takes both.
    # One position max PER DIRECTION. Attribution stays apples-to-apples:
    # every config uses this rule; longR/shortR split the sides cleanly.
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
    dlen = 0
    dlastH = np.nan
    dEndAgo = 999
    ulen = 0
    ulastL = np.nan
    uEndAgo = 999
    # pending sweep-run state, long side
    sL = -1
    extL = np.nan
    extHiL = np.nan
    compL = -1
    # pending sweep-run state, short side
    sS = -1
    extS = np.nan
    extLoS = np.nan
    compS = -1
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
        # --- sweep detect long (BD OR semantics + displacement filter) ---
        # A sweep must POKE beyond the ref by >=0.25 ATR: 1-2pt kisses of a
        # 5-bar micro-fractal are spread noise, not a stop-hunt. Oct-13
        # proof: 09:30 high poked the 09:26 micro-fractal high (30433.1) by
        # 1.5pts (0.12 ATR) and printed a phantom short that (a) is not real
        # liquidity and (b) held the one-position slot through the canonical
        # long's 09:33 signal. The real long poked 30412.1 by 16.6pts
        # (1.35 ATR) and raided PDL by 14.5pts -- both survive the filter.
        mn = l[k]
        for j in range(max(0, k - SWEEP_LOOK + 1), k):
            if l[j] < mn:
                mn = l[j]
        fireL = False
        if not np.isnan(atr[k]):
            dsp = 0.25 * atr[k]
            if not np.isnan(lastSwLo) and mn < lastSwLo - dsp \
                    and c[k] > lastSwLo:
                fireL = True
            if not np.isnan(pdl[k]) and mn < pdl[k] - dsp and c[k] > pdl[k]:
                fireL = True
            if not np.isnan(slop[k]) and mn < slop[k] - dsp \
                    and c[k] > slop[k]:
                fireL = True
        if fireL:
            if sL < 0:
                sL = k
                extL = mn
                extHiL = h[k]
                compL = -1
            elif compL >= 0 and mn < extL:
                # genuinely new episode: re-sweep printed a LOWER low after
                # a completion locked -> restart the run
                sL = k
                extL = mn
                extHiL = h[k]
                compL = -1
            # else: fold into the active run (extension block below owns ext)
        # --- sweep detect short ---
        mx = h[k]
        for j in range(max(0, k - SWEEP_LOOK + 1), k):
            if h[j] > mx:
                mx = h[j]
        fireS = False
        if not np.isnan(atr[k]):
            dsp = 0.25 * atr[k]
            if not np.isnan(lastSwHi) and mx > lastSwHi + dsp \
                    and c[k] < lastSwHi:
                fireS = True
            if not np.isnan(pdh[k]) and mx > pdh[k] + dsp and c[k] < pdh[k]:
                fireS = True
            if not np.isnan(ship[k]) and mx > ship[k] + dsp \
                    and c[k] < ship[k]:
                fireS = True
        if fireS:
            if sS < 0:
                sS = k
                extS = mx
                extLoS = l[k]
                compS = -1
            elif compS >= 0 and mx > extS:
                sS = k
                extS = mx
                extLoS = l[k]
                compS = -1
            # else: fold into the active run
        # --- run extension + completion, long ---
        if sL >= 0 and k > sL:
            if l[k] < extL:
                extL = l[k]
                extHiL = h[k]
            elif compL < 0 and (k - sL) <= SWEEP_EXTEND_MAX:
                if complete_mode == CM_A:
                    compL = k
                elif complete_mode == CM_B:
                    if c[k] > extHiL:
                        compL = k
                elif complete_mode == CM_C:
                    m = k - 2
                    if m >= sL and l[m] <= extL + 0.5:
                        islow = True
                        for j in range(max(0, m - 2), min(n, m + 3)):
                            if l[j] < l[m]:
                                islow = False
                        if islow:
                            compL = k
                # CM_IMM: no completion tracking (compL stays -1)
            if sL >= 0 and ((compL < 0 and (k - sL) > SWEEP_EXTEND_MAX)
                            or (compL >= 0 and ((k - compL) > CISD_MAX_LAG
                                                or (k - sL) > SWEEP_TOTAL_MAX))):
                sL = -1
                compL = -1
        # --- run extension + completion, short (mirror) ---
        if sS >= 0 and k > sS:
            if h[k] > extS:
                extS = h[k]
                extLoS = l[k]
            elif compS < 0 and (k - sS) <= SWEEP_EXTEND_MAX:
                if complete_mode == CM_A:
                    compS = k
                elif complete_mode == CM_B:
                    if c[k] < extLoS:
                        compS = k
                elif complete_mode == CM_C:
                    m = k - 2
                    if m >= sS and h[m] >= extS - 0.5:
                        ishigh = True
                        for j in range(max(0, m - 2), min(n, m + 3)):
                            if h[j] > h[m]:
                                ishigh = False
                        if ishigh:
                            compS = k
            if sS >= 0 and ((compS < 0 and (k - sS) > SWEEP_EXTEND_MAX)
                            or (compS >= 0 and ((k - compS) > CISD_MAX_LAG
                                                or (k - sS) > SWEEP_TOTAL_MAX))):
                sS = -1
                compS = -1
        # manage LONG (BD honest block, verbatim logic, long slot)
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
        # manage SHORT (mirror)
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
        # signals (per-direction slots: long and short evaluated independently)
        if allow[k] and k + 1 < n and not np.isnan(atr[k]):
            # LONG
            if posL == 0:
                trigL = False
                sigStopL = np.nan
                if complete_mode == CM_IMM:
                    if dEndAgo <= CISD_MAX_LAG and (not sweep_req or
                                                   (0 <= (k - sL) <= CISD_MAX_LAG)):
                        if not np.isnan(dlastH) and c[k] > dlastH \
                                and not np.isnan(extL):
                            trigL = True
                            sigStopL = extL - STOP_BUF
                else:
                    if sweep_req and sL >= 0 and compL >= 0 and k >= compL \
                            and (k - compL) <= CISD_MAX_LAG \
                            and (k - sL) <= SWEEP_TOTAL_MAX:
                        if not cisd_req:
                            if k == compL:
                                trigL = True
                                sigStopL = extL - STOP_BUF
                        else:
                            if not np.isnan(dlastH) and c[k] > dlastH:
                                trigL = True
                                sigStopL = extL - STOP_BUF
                    elif not sweep_req:
                        if dEndAgo <= CISD_MAX_LAG and not np.isnan(dlastH) \
                                and c[k] > dlastH:
                            trigL = True
                            sigStopL = np.nan  # no-sweep baseline: ATR stop
                if trigL:
                    if np.isnan(sigStopL):
                        en = o[k + 1]
                        rk = atr[k]
                        if MIN_RISK <= rk <= MAX_RISK:
                            tg = pool_or_fixed(1, en, rk, swH, swHn, pdh[k],
                                               shi[k], target_mode)
                            entryL = en
                            stopL = en - rk
                            riskL = rk
                            tgtL = tg
                            posL = 1
                            fillL = k + 1
                    else:
                        en = o[k + 1]
                        rk = en - sigStopL
                        if MIN_RISK <= rk <= MAX_RISK:
                            tg = pool_or_fixed(1, en, rk, swH, swHn, pdh[k],
                                               shi[k], target_mode)
                            entryL = en
                            stopL = sigStopL
                            riskL = rk
                            tgtL = tg
                            posL = 1
                            fillL = k + 1
                            sL = -1
                            compL = -1
            # SHORT (mirror, independent slot)
            if posS == 0:
                trigS = False
                sigStopS = np.nan
                if complete_mode == CM_IMM:
                    if uEndAgo <= CISD_MAX_LAG and (not sweep_req or
                                                   (0 <= (k - sS) <= CISD_MAX_LAG)):
                        if not np.isnan(ulastL) and c[k] < ulastL \
                                and not np.isnan(extS):
                            trigS = True
                            sigStopS = extS + STOP_BUF
                else:
                    if sweep_req and sS >= 0 and compS >= 0 and k >= compS \
                            and (k - compS) <= CISD_MAX_LAG \
                            and (k - sS) <= SWEEP_TOTAL_MAX:
                        if not cisd_req:
                            if k == compS:
                                trigS = True
                                sigStopS = extS + STOP_BUF
                        else:
                            if not np.isnan(ulastL) and c[k] < ulastL:
                                trigS = True
                                sigStopS = extS + STOP_BUF
                    elif not sweep_req:
                        if uEndAgo <= CISD_MAX_LAG and not np.isnan(ulastL) \
                                and c[k] < ulastL:
                            trigS = True
                            sigStopS = np.nan
                if trigS:
                    if np.isnan(sigStopS):
                        en = o[k + 1]
                        rk = atr[k]
                        if MIN_RISK <= rk <= MAX_RISK:
                            tg = pool_or_fixed(-1, en, rk, swL, swLn, pdl[k],
                                               np.nan, target_mode)
                            entryS = en
                            stopS = en + rk
                            riskS = rk
                            tgtS = tg
                            posS = -1
                            fillS = k + 1
                    else:
                        en = o[k + 1]
                        rk = sigStopS - en
                        if MIN_RISK <= rk <= MAX_RISK:
                            tg = pool_or_fixed(-1, en, rk, swL, swLn, pdl[k],
                                               np.nan, target_mode)
                            entryS = en
                            stopS = sigStopS
                            riskS = rk
                            tgtS = tg
                            posS = -1
                            fillS = k + 1
                            sS = -1
                            compS = -1
        # sequences with bar k (BD order: after signals)
        if c[k] < o[k]:
            dlen += 1
            dlastH = h[k]
            dEndAgo = 0
        else:
            dEndAgo = 0 if dlen > 0 else dEndAgo + 1
            dlen = 0
        if c[k] > o[k]:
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


def run_all(d, session, sweep_req, complete_mode, cisd_req, target_mode,
            want_log=False):
    n = d["n"]
    allow = d["allowR"] if session == "rth" else d["allowA"]
    de = d["deR"] if session == "rth" else d["deA"]
    og = np.full(n, np.nan)
    rk = np.full(n, np.nan)
    eb = np.full(n, -1)
    dr = np.full(n, 0)
    rs = np.full(n, 0)
    en = np.full(n, -1)
    xp = np.full(n, np.nan)
    ntr = run_cfg(d["o"], d["h"], d["l"], d["c"], d["atr"], d["pdh"],
                  d["pdl"], d["shi"], d["ship"], d["slop"], allow, de,
                  sweep_req, complete_mode, cisd_req, target_mode,
                  og, rk, eb, dr, rs, en, xp)
    s = summarize(og[:ntr], rk[:ntr], eb[:ntr], dr[:ntr], d["days"], rs[:ntr])
    if want_log:
        return s, dict(enter=en[:ntr].astype(int).tolist(),
                       exitpx=xp[:ntr].tolist(),
                       gross=og[:ntr].tolist(), risk=rk[:ntr].tolist(),
                       eb=eb[:ntr].astype(int).tolist(),
                       dr=dr[:ntr].astype(int).tolist(),
                       rs=rs[:ntr].astype(int).tolist())
    return s


def gate_oct13():
    """REQUIRED GATE: reproduce the user's 2026-10-13 long via definition (a).

    Expected: sweep run 09:30 -> new lows 09:31/09:32 (deepest 30369.5) ->
    completion 09:33 (first non-new-low bar) -> CISD 09:33 (close 30418.1 >
    09:32 down-bar high 30410.5) -> entry 09:34 open ~30418.7, stop 30368.5,
    pool target = overnight high 30550.5 -> TARGET +2.6R (survives; the
    old 09:30 entry stopped -1.13R).
    """
    d = load_tf(IS, 1)
    ny, o, h, l, c = d["ny"], d["o"], d["h"], d["l"], d["c"]
    idx = {str(t): i for i, t in enumerate(ny)}
    k30 = idx["2026-10-13 09:30:00-04:00"]
    print("=== BE GATE: 2026-10-13 timing-corrected long (def A) ===",
          flush=True)
    for t in ("09:27", "09:28", "09:29", "09:30", "09:31", "09:32",
              "09:33", "09:34", "09:35", "09:36"):
        k = idx[f"2026-10-13 {t}:00-04:00"]
        print(f"  {t} O={o[k]:.1f} H={h[k]:.1f} L={l[k]:.1f} C={c[k]:.1f}",
              flush=True)
    # independent manual check of the levels (no engine)
    run_lo = float(min(l[idx[f"2026-10-13 {t}:00-04:00"]] for t in
                       ("09:30", "09:31", "09:32")))
    k32, k33, k34 = (idx[f"2026-10-13 {t}:00-04:00"] for t in
                     ("09:32", "09:33", "09:34"))
    cisd_lvl = float(h[k32])  # most recent down-bar high before 09:33
    assert abs(run_lo - 30369.5) < 0.01, f"sweep run low {run_lo}"
    assert l[k33] > run_lo, "09:33 must not print a new low (completion A)"
    assert c[k33] > cisd_lvl, "09:33 close must flip the CISD level"
    # engine trade: run def-A pool on 1m, find the fill at 09:34
    s, log = run_all(d, "rth", True, CM_A, True, 0, want_log=True)
    fills = np.asarray(log["enter"])
    want = k33 + 1
    hit = np.where(fills == want)[0]
    assert len(hit) == 1, f"expected exactly one fill at 09:34, got {hit}"
    j = int(hit[0])
    en = o[want]
    st = run_lo - STOP_BUF
    rk = en - st
    tgt = float(min(v for v in (d["pdh"][k33], d["shi"][k33])
                    if not np.isnan(v) and v >= en + rk))
    gross = log["gross"][j]
    R = (gross - 1.0) / log["risk"][j]
    eb = log["eb"][j]
    rsn = log["rs"][j]
    exbar = want + eb
    print(f"sweep bar        : 09:30 (low {l[k30]:.1f}, close {c[k30]:.1f})",
          flush=True)
    print(f"sweep run        : 09:30-09:32, deepest low {run_lo:.1f} @09:32",
          flush=True)
    print(f"completion (A)   : 09:33 (low {l[k33]:.1f} > {run_lo:.1f}, "
          f"no new low)", flush=True)
    print(f"CISD bar/level   : 09:33 close {c[k33]:.1f} > down-bar high "
          f"{cisd_lvl:.1f} (09:32)", flush=True)
    print(f"entry/stop/risk  : {en:.1f} / {st:.1f} / {rk:.1f} pts", flush=True)
    print(f"pool target      : {tgt:.1f} (overnight high; RTH high 30594.0)",
          flush=True)
    print(f"OUTCOME          : {'TARGET' if rsn == 2 else rsn} @ "
          f"{log['exitpx'][j]:.1f} on {ny[exbar]} (hold {eb} bars) -> "
          f"{R:+.3f}R @1pt cost", flush=True)
    assert abs(en - 30418.7) < 3.0, f"entry {en}"
    assert st < 30369.5, f"stop {st} must be under the 30369.5 extreme"
    assert R > 0, f"trade must survive with +R, got {R}"
    print("GATE PASSED: surviving +R trade, entry ~30418, stop < 30369.5, "
          "exit toward 30594.", flush=True)
    return dict(sweep_bar="2026-10-13 09:30", sweep_low=round(run_lo, 1),
                completion_bar="2026-10-13 09:33",
                cisd_bar="2026-10-13 09:33",
                cisd_level=round(cisd_lvl, 1),
                entry=round(float(en), 1), stop=round(float(st), 1),
                risk=round(float(rk), 1), target=round(tgt, 1),
                exit=round(float(log["exitpx"][j]), 1),
                exit_bar=str(ny[exbar]), R=round(float(R), 3))


CFGS = {
    "a-pool": dict(sweep_req=True, complete_mode=CM_A, cisd_req=True,
                   target_mode=0),
    "a-2R": dict(sweep_req=True, complete_mode=CM_A, cisd_req=True,
                 target_mode=1),
    "a-3R": dict(sweep_req=True, complete_mode=CM_A, cisd_req=True,
                 target_mode=2),
    "b-pool": dict(sweep_req=True, complete_mode=CM_B, cisd_req=True,
                   target_mode=0),
    "c-pool": dict(sweep_req=True, complete_mode=CM_C, cisd_req=True,
                   target_mode=0),
    "imm-pool": dict(sweep_req=True, complete_mode=CM_IMM, cisd_req=True,
                     target_mode=0),
    "imm-2R": dict(sweep_req=True, complete_mode=CM_IMM, cisd_req=True,
                   target_mode=1),
    "nc-pool": dict(sweep_req=True, complete_mode=CM_A, cisd_req=False,
                    target_mode=0),
    "ns-pool": dict(sweep_req=False, complete_mode=CM_A, cisd_req=True,
                    target_mode=0),
}
TFS = [1, 3, 5, 15, 60]


def main():
    gate = gate_oct13()
    res = {"meta": {"bid_caveat": "BID side; live ASK fills cost longs extra "
                                  "spread; 0.5/2.0pt sens in costSens",
                    "detector": "BD OR-sweep + run-extension; completion A/B/C"
                                " gates the CISD (dlastH flip); stop = run "
                                "extreme locked at entry (causal)",
                    "sweep_look": SWEEP_LOOK, "cisd_lag": CISD_MAX_LAG,
                    "extend_max": SWEEP_EXTEND_MAX,
                    "max_hold": MAX_HOLD,
                    "risk_bounds": [MIN_RISK, MAX_RISK]},
           "gate_oct13_defA": gate,
           "IS": {}, "OOS": {}, "holdout": {}, "placebo": {}}
    data = {}
    for tag, p in (("IS", IS), ("OOS", OOS), ("HOLD", HOLD)):
        data[tag] = {}
        for tf in TFS:
            data[tag][tf] = load_tf(p, tf)
            print(f"load {tag} {tf}m {time.time()-T0:.0f}s "
                  f"n={data[tag][tf]['n']}", flush=True)
    d0 = data["IS"][60]
    run_all(d0, "rth", True, CM_A, True, 0)  # numba warmup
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
            f = res[outk][str(tf)]["a-pool"]["n"] / max(1, int(allow.sum()))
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
            with open("/tmp/opencode/agent_BE_result.json", "w") as fo:
                json.dump(res, fo, indent=1)
    # attribution + verdict
    attr = {}
    for outk, lbl in (("IS", "IS"), ("OOS", "OOS"), ("holdout", "HOLD")):
        row = {}
        for tf in ("1", "3", "5", "15", "60"):
            g = res[outk][tf]
            row[tf] = {k: g[k]["avgR"] for k in
                       ("a-pool", "a-2R", "a-3R", "b-pool", "c-pool",
                        "imm-pool", "imm-2R", "nc-pool", "ns-pool")}
        attr[lbl] = row
    res["attribution_grid"] = attr
    # both-regime + holdout gate: same config avgR>0 and t>=2 on IS, OOS, HOLD
    passes = []
    for name in CFGS:
        ok = True
        for outk in ("IS", "OOS", "holdout"):
            for tf in ("1", "3", "5", "15", "60"):
                pass
        # check per-TF: config passes if avgR>0 & t>=2 in all 3 regimes
        for tf in ("1", "3", "5", "15", "60"):
            cells = [res[o][tf][name] for o in ("IS", "OOS", "holdout")]
            if all(c["avgR"] > 0 and c["t"] >= 2.0 for c in cells):
                passes.append(f"{name}@{tf}m")
    res["meta"]["both_regime_holdout_passes"] = passes
    res["meta"]["verdict"] = ("PASS" if passes else "FAILED")
    with open("/tmp/opencode/agent_BE_result.json", "w") as fo:
        json.dump(res, fo, indent=1)
    print(json.dumps(attr, indent=1))
    print("PASSES:", passes, flush=True)
    print(f"total {time.time()-T0:.0f}s", flush=True)


if __name__ == "__main__":
    main()
