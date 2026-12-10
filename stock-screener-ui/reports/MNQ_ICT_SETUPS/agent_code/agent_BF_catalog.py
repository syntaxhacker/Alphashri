"""Agent BF: HISTORICAL CATALOG of the BE definition-A setup (CISD+LRLR pool).

Reuses the corrected BE detector (definition A, sweep_req=True, CM_A,
cisd_req=True, target_mode=0 pool) via import; adds per-trade detail logging
(sweep ref/extreme, completion bar, CISD bar/level/close, ATR at signal) so a
human can see EVERY past instance and its outcome.

Catalog columns:
 date,time_et,direction,tf,sweep_ref_level,sweep_extreme,completion_time,
 cisd_time,cisd_level,entry,stop,target,risk_pts,exit_time,exit_price,
 reason(stop/target/time),R_gross,R_net(1pt),sbt(bool)

Honest engine: verbatim BE block (market @next open, no profit exit on the
fill bar, gap-through stop fills at OPEN, stop-before-target, one position
per direction, flat at RTH end / max-hold 40, cost 1pt + 0.5/2.0 sensitivity).
BID-side data: longs pay ASK live -> costs understate long slippage slightly.

"Oct-13-like" subset (mechanical, fixed BEFORE seeing results):
  depth_atr  = |ref - extreme| / atr_sig   >= 0.50
  clear_atr  = |cisd_close - cisd_level| / atr_sig >= 0.15
  target_R   = |target - entry| / risk     >= 2.0
sbt = fill-bar target TOUCH flag (engine blocks profit exit on fill bar, so
engine sameBarTgt==0; sbt flags bars where the target printed on the fill bar).
"""
import json
import math
import os
import sys
import time

import numba
import numpy as np
import pandas as pd

sys.path.insert(0, "/tmp/opencode")
import agent_BE_cisd_fixed as BE

T0 = time.time()
OUT_CSV = "/tmp/opencode/agent_BF_catalog.csv"
OUT_JSON = "/tmp/opencode/agent_BF_result.json"
CHART_DIR = "/tmp/opencode/bf_catalog"

PERIODS = [
    ("2022-24", "/tmp/opencode/duka_nq_2022_2024.pkl"),
    ("2024H2", "/tmp/opencode/duka_nq_2024H2.pkl"),
    ("2025-26", "/tmp/opencode/duka_nq_1m.pkl"),
]
TFS = [1, 3, 5, 15, 60]

SWEEP_LOOK = BE.SWEEP_LOOK
CISD_MAX_LAG = BE.CISD_MAX_LAG
SWEEP_EXTEND_MAX = BE.SWEEP_EXTEND_MAX
SWEEP_TOTAL_MAX = BE.SWEEP_TOTAL_MAX
MAX_HOLD = BE.MAX_HOLD
MIN_RISK, MAX_RISK = BE.MIN_RISK, BE.MAX_RISK
STOP_BUF = BE.STOP_BUF
CM_A = BE.CM_A


@numba.njit
def run_catalog(o, h, l, c, atr, pdh, pdl, shi, ship, slop, allow, dayend,
                out_gross, out_risk, out_eb, out_dir, out_reason,
                out_enter, out_exitpx,
                out_sweep, out_ref, out_ext, out_comp, out_cisd,
                out_cisdlvl, out_cisdclose, out_atr, out_stop, out_tgt,
                out_entry):
    """BE a-pool engine, verbatim, + per-trade setup detail logging."""
    n = len(o)
    ntr = 0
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
    sL = -1
    extL = np.nan
    extHiL = np.nan
    compL = -1
    refL = np.nan
    sS = -1
    extS = np.nan
    extLoS = np.nan
    compS = -1
    refS = np.nan
    # latched setup detail for the OPEN position (written at signal time)
    pSwL = -1
    pRefL = np.nan
    pExtL = np.nan
    pCompL = -1
    pCisdL = -1
    pLvlL = np.nan
    pCloseL = np.nan
    pAtrL = np.nan
    pSwS = -1
    pRefS = np.nan
    pExtS = np.nan
    pCompS = -1
    pCisdS = -1
    pLvlS = np.nan
    pCloseS = np.nan
    pAtrS = np.nan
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
        # --- sweep detect long ---
        mn = l[k]
        for j in range(max(0, k - SWEEP_LOOK + 1), k):
            if l[j] < mn:
                mn = l[j]
        fireL = False
        candL = np.nan
        if not np.isnan(atr[k]):
            dsp = 0.25 * atr[k]
            if not np.isnan(lastSwLo) and mn < lastSwLo - dsp \
                    and c[k] > lastSwLo:
                fireL = True
                candL = lastSwLo if np.isnan(candL) or lastSwLo > candL \
                    else candL
            if not np.isnan(pdl[k]) and mn < pdl[k] - dsp and c[k] > pdl[k]:
                fireL = True
                candL = pdl[k] if np.isnan(candL) or pdl[k] > candL else candL
            if not np.isnan(slop[k]) and mn < slop[k] - dsp \
                    and c[k] > slop[k]:
                fireL = True
                candL = slop[k] if np.isnan(candL) or slop[k] > candL \
                    else candL
        if fireL:
            if sL < 0:
                sL = k
                extL = mn
                extHiL = h[k]
                compL = -1
                refL = candL
            elif compL >= 0 and mn < extL:
                sL = k
                extL = mn
                extHiL = h[k]
                compL = -1
                refL = candL
        # --- sweep detect short ---
        mx = h[k]
        for j in range(max(0, k - SWEEP_LOOK + 1), k):
            if h[j] > mx:
                mx = h[j]
        fireS = False
        candS = np.nan
        if not np.isnan(atr[k]):
            dsp = 0.25 * atr[k]
            if not np.isnan(lastSwHi) and mx > lastSwHi + dsp \
                    and c[k] < lastSwHi:
                fireS = True
                candS = lastSwHi if np.isnan(candS) or lastSwHi < candS \
                    else candS
            if not np.isnan(pdh[k]) and mx > pdh[k] + dsp and c[k] < pdh[k]:
                fireS = True
                candS = pdh[k] if np.isnan(candS) or pdh[k] < candS else candS
            if not np.isnan(ship[k]) and mx > ship[k] + dsp \
                    and c[k] < ship[k]:
                fireS = True
                candS = ship[k] if np.isnan(candS) or ship[k] < candS \
                    else candS
        if fireS:
            if sS < 0:
                sS = k
                extS = mx
                extLoS = l[k]
                compS = -1
                refS = candS
            elif compS >= 0 and mx > extS:
                sS = k
                extS = mx
                extLoS = l[k]
                compS = -1
                refS = candS
        # --- run extension + completion, long (CM_A) ---
        if sL >= 0 and k > sL:
            if l[k] < extL:
                extL = l[k]
                extHiL = h[k]
            elif compL < 0 and (k - sL) <= SWEEP_EXTEND_MAX:
                compL = k
            if sL >= 0 and ((compL < 0 and (k - sL) > SWEEP_EXTEND_MAX)
                             or (compL >= 0 and ((k - compL) > CISD_MAX_LAG
                                                 or (k - sL) > SWEEP_TOTAL_MAX))):
                sL = -1
                compL = -1
        # --- run extension + completion, short (CM_A mirror) ---
        if sS >= 0 and k > sS:
            if h[k] > extS:
                extS = h[k]
                extLoS = l[k]
            elif compS < 0 and (k - sS) <= SWEEP_EXTEND_MAX:
                compS = k
            if sS >= 0 and ((compS < 0 and (k - sS) > SWEEP_EXTEND_MAX)
                             or (compS >= 0 and ((k - compS) > CISD_MAX_LAG
                                                 or (k - sS) > SWEEP_TOTAL_MAX))):
                sS = -1
                compS = -1
        # manage LONG (BE honest block, verbatim)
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
                out_sweep[ntr] = pSwL
                out_ref[ntr] = pRefL
                out_ext[ntr] = pExtL
                out_comp[ntr] = pCompL
                out_cisd[ntr] = pCisdL
                out_cisdlvl[ntr] = pLvlL
                out_cisdclose[ntr] = pCloseL
                out_atr[ntr] = pAtrL
                out_stop[ntr] = stopL
                out_tgt[ntr] = tgtL
                out_entry[ntr] = entryL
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
                out_sweep[ntr] = pSwS
                out_ref[ntr] = pRefS
                out_ext[ntr] = pExtS
                out_comp[ntr] = pCompS
                out_cisd[ntr] = pCisdS
                out_cisdlvl[ntr] = pLvlS
                out_cisdclose[ntr] = pCloseS
                out_atr[ntr] = pAtrS
                out_stop[ntr] = stopS
                out_tgt[ntr] = tgtS
                out_entry[ntr] = entryS
                ntr += 1
                posS = 0
        # signals (a-pool only)
        if allow[k] and k + 1 < n and not np.isnan(atr[k]):
            if posL == 0:
                if sL >= 0 and compL >= 0 and k >= compL \
                        and (k - compL) <= CISD_MAX_LAG \
                        and (k - sL) <= SWEEP_TOTAL_MAX:
                    if not np.isnan(dlastH) and c[k] > dlastH:
                        en = o[k + 1]
                        sigStopL = extL - STOP_BUF
                        rk = en - sigStopL
                        if MIN_RISK <= rk <= MAX_RISK:
                            tg = BE.pool_or_fixed(1, en, rk, swH, swHn,
                                                  pdh[k], shi[k], 0)
                            entryL = en
                            stopL = sigStopL
                            riskL = rk
                            tgtL = tg
                            posL = 1
                            fillL = k + 1
                            pSwL = sL
                            pRefL = refL
                            pExtL = extL
                            pCompL = compL
                            pCisdL = k
                            pLvlL = dlastH
                            pCloseL = c[k]
                            pAtrL = atr[k]
                            sL = -1
                            compL = -1
            if posS == 0:
                if sS >= 0 and compS >= 0 and k >= compS \
                        and (k - compS) <= CISD_MAX_LAG \
                        and (k - sS) <= SWEEP_TOTAL_MAX:
                    if not np.isnan(ulastL) and c[k] < ulastL:
                        en = o[k + 1]
                        sigStopS = extS + STOP_BUF
                        rk = sigStopS - en
                        if MIN_RISK <= rk <= MAX_RISK:
                            tg = BE.pool_or_fixed(-1, en, rk, swL, swLn,
                                                  pdl[k], np.nan, 0)
                            entryS = en
                            stopS = sigStopS
                            riskS = rk
                            tgtS = tg
                            posS = -1
                            fillS = k + 1
                            pSwS = sS
                            pRefS = refS
                            pExtS = extS
                            pCompS = compS
                            pCisdS = k
                            pLvlS = ulastL
                            pCloseS = c[k]
                            pAtrS = atr[k]
                            sS = -1
                            compS = -1
        # sequences with bar k (BE order: after signals)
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


def fix_dayend(d):
    """Repair BE load_tf's scrambled deR (groupby.indices on the FILTERED
    frame returns filtered-frame positions, used as full-array indices ->
    642 dayends at random times like 00:27 instead of RTH close).
    Correct: last allowR (09:30-15:30 ET) bar of each calendar day."""
    ny, allow = d["ny"], d["allowR"]
    n = d["n"]
    hhmm = (ny.hour * 60 + ny.minute).to_numpy()
    rthm = (hhmm >= 570) & (hhmm < 960)  # RTH bars incl. non-signal 15:45 etc.
    dates = np.array([t.date() for t in ny])
    deR = np.zeros(n, bool)
    for _dv, idx in pd.DataFrame(
            {"i": np.arange(n)}).groupby(dates)["i"].indices.items():
        rth = idx[rthm[idx]]
        if len(rth):
            deR[rth[-1]] = True
    d["deR"] = deR
    return d


def catalog_period(d, period, tf):
    d = fix_dayend(d)
    n = d["n"]
    og = np.full(n, np.nan)
    rk = np.full(n, np.nan)
    eb = np.full(n, -1)
    dr = np.full(n, 0)
    rs = np.full(n, 0)
    en = np.full(n, -1)
    xp = np.full(n, np.nan)
    sw = np.full(n, -1)
    rf = np.full(n, np.nan)
    ex = np.full(n, np.nan)
    cp = np.full(n, -1)
    cz = np.full(n, -1)
    lv = np.full(n, np.nan)
    cc = np.full(n, np.nan)
    at = np.full(n, np.nan)
    st = np.full(n, np.nan)
    tg = np.full(n, np.nan)
    ep = np.full(n, np.nan)
    ntr = run_catalog(d["o"], d["h"], d["l"], d["c"], d["atr"], d["pdh"],
                      d["pdl"], d["shi"], d["ship"], d["slop"], d["allowR"],
                      d["deR"], og, rk, eb, dr, rs, en, xp, sw, rf, ex,
                      cp, cz, lv, cc, at, st, tg, ep)
    ny = d["ny"]
    o, h, l = d["o"], d["h"], d["l"]
    rows = []
    for j in range(ntr):
        fill = int(en[j])
        exbar = fill + int(eb[j])
        direction = 1 if int(dr[j]) == 1 else -1
        entry = float(ep[j])
        stop = float(st[j])
        tgt = float(tg[j])
        risk = float(rk[j])
        gross = float(og[j])
        Rg = gross / risk
        Rn = (gross - 1.0) / risk
        if direction == 1:
            sbt = bool(h[fill] >= tgt)
            depth_atr = (float(rf[j]) - float(ex[j])) / float(at[j])
            clear_atr = (float(cc[j]) - float(lv[j])) / float(at[j])
            tgtR = (tgt - entry) / risk
        else:
            sbt = bool(l[fill] <= tgt)
            depth_atr = (float(ex[j]) - float(rf[j])) / float(at[j])
            clear_atr = (float(lv[j]) - float(cc[j])) / float(at[j])
            tgtR = (entry - tgt) / risk
        rows.append({
            "period": period,
            "date": str(ny[fill].date()),
            "time_et": ny[fill].strftime("%H:%M"),
            "direction": "LONG" if direction == 1 else "SHORT",
            "tf": tf,
            "sweep_ref_level": round(float(rf[j]), 1),
            "sweep_extreme": round(float(ex[j]), 1),
            "completion_time": ny[int(cp[j])].strftime("%H:%M"),
            "cisd_time": ny[int(cz[j])].strftime("%H:%M"),
            "cisd_level": round(float(lv[j]), 1),
            "entry": round(entry, 1),
            "stop": round(stop, 1),
            "target": round(tgt, 1),
            "risk_pts": round(risk, 1),
            "exit_time": ny[exbar].strftime("%H:%M"),
            "exit_price": round(float(xp[j]), 1),
            "reason": {1: "stop", 2: "target", 3: "time"}[int(rs[j])],
            "R_gross": round(Rg, 3),
            "R_net": round(Rn, 3),
            "sbt": sbt,
            "depth_atr": round(depth_atr, 3),
            "clear_atr": round(clear_atr, 3),
            "target_R": round(tgtR, 3),
            "_fill": fill,
            "_exitbar": exbar,
        })
    return rows


def summarize_R(R):
    R = np.asarray(R, float)
    n = len(R)
    if n == 0:
        return dict(n=0, win=0.0, avgR=0.0, pf=0.0, totR=0.0, t=0.0)
    w = float((R > 0).mean())
    avg = float(R.mean())
    gp = R[R > 0].sum()
    gl = -R[R < 0].sum()
    pf = float(gp / gl) if gl > 0 else 99.0
    sd = R.std(ddof=1) if n > 1 else 0.0
    t = float(avg / (sd / math.sqrt(n))) if sd > 0 else 0.0
    return dict(n=n, win=round(w, 3), avgR=round(avg, 3), pf=round(pf, 2),
                totR=round(float(R.sum()), 1), t=round(t, 2))


def hist(R):
    R = np.asarray(R, float)
    return {
        "<=-1": int((R <= -1).sum()),
        "-1..0": int(((R > -1) & (R <= 0)).sum()),
        "0..1": int(((R > 0) & (R <= 1)).sum()),
        "1..2": int(((R > 1) & (R <= 2)).sum()),
        "2..3": int(((R > 2) & (R <= 3)).sum()),
        ">3": int((R > 3).sum()),
    }


def main():
    # GATE: BE definition-A must reproduce Oct-13 before cataloguing
    gate = BE.gate_oct13()
    data = {}
    for period, path in PERIODS:
        data[period] = {}
        for tf in TFS:
            data[period][tf] = BE.load_tf(path, tf)
            print(f"load {period} {tf}m {time.time()-T0:.0f}s "
                  f"n={data[period][tf]['n']}", flush=True)
    # numba warmup on smallest frame
    catalog_period(data["2024H2"][60], "2024H2", 60)
    print(f"compiled {time.time()-T0:.0f}s", flush=True)

    all_rows = []
    per_txn_2R = {}  # fixed-2R comparison aggregates
    for period, _ in PERIODS:
        per_txn_2R[period] = {}
        for tf in TFS:
            d = fix_dayend(data[period][tf])
            rows = catalog_period(d, period, tf)
            all_rows.extend(rows)
            s2 = BE.run_all(d, "rth", **BE.CFGS["a-2R"])
            per_txn_2R[period][str(tf)] = {
                k: s2[k] for k in ("n", "win", "avgR", "pf", "t", "totR",
                                   "costSens", "longR", "shortR", "nL", "nS",
                                   "sameBarTgt", "sameBarExit", "sameBarStop")}
            print(f"{period} {tf}m: pool n={len(rows)} | 2R "
                  f"n={s2['n']} avgR={s2['avgR']} {time.time()-T0:.0f}s",
                  flush=True)

    df = pd.DataFrame(all_rows)
    df = df.sort_values(["date", "time_et", "tf"]).reset_index(drop=True)

    # exactness check: pool catalog must match BE a-pool trade-for-trade
    # on the SAME dayend-fixed frame (n and total R)
    for period, _ in PERIODS:
        for tf in TFS:
            d = data[period][tf]  # fixed in place by fix_dayend above
            s = BE.run_all(d, "rth", **BE.CFGS["a-pool"])
            sub = df[(df["period"] == period) & (df["tf"] == tf)]
            assert len(sub) == s["n"], \
                f"{period} {tf}m: catalog {len(sub)} != BE {s['n']}"
            assert abs(sub["R_net"].sum() - s["totR"]) < 0.5, \
                f"{period} {tf}m: totR {sub['R_net'].sum()} != BE {s['totR']}"
    # integrity: exits use bar indices (exact). Same-day expected; only
    # fills printed after the last RTH bar (60m 16:00 fill) may exit at the
    # NEXT RTH close; weekend + 60m can stretch to 3-4 calendar days.
    _holds, _overnight = [], 0
    for period, _ in PERIODS:
        for tf in TFS:
            d = data[period][tf]
            ny = d["ny"]
            sub = df[(df["period"] == period) & (df["tf"] == tf)]
            for _i, r in sub.iterrows():
                ed = ny[int(r["_fill"])].date()
                xd = ny[int(r["_exitbar"])].date()
                gap = (xd - ed).days
                _holds.append(gap)
                if xd != ed:
                    _overnight += 1
    _holds = np.asarray(_holds, int)
    assert (_holds >= 0).all(), "exit before entry -- engine broken"
    assert (_holds <= 4).all(), f"multi-hold >4d: {_holds.max()} -- check"
    res_overnight = {"n": int(_overnight),
                     "frac": round(_overnight / max(1, len(df)), 4),
                     "max_days": int(_holds.max())}

    csv_cols = ["date", "time_et", "direction", "tf", "sweep_ref_level",
                "sweep_extreme", "completion_time", "cisd_time", "cisd_level",
                "entry", "stop", "target", "risk_pts", "exit_time",
                "exit_price", "reason", "R_gross", "R_net", "sbt"]
    df.to_csv(OUT_CSV, columns=csv_cols, index=False)

    R = df["R_net"].to_numpy(float)
    by_period, by_tf = {}, {}
    for period, _ in PERIODS:
        by_period[period] = summarize_R(
            df[df["period"] == period]["R_net"].to_numpy(float))
        by_period[period]["hist"] = hist(
            df[df["period"] == period]["R_net"].to_numpy(float))
    for tf in TFS:
        sub = df[df["tf"] == tf]["R_net"].to_numpy(float)
        by_tf[str(tf)] = summarize_R(sub)
        by_tf[str(tf)]["hist"] = hist(sub)
    counts_period_tf = {}
    for period, _ in PERIODS:
        counts_period_tf[period] = {
            str(tf): int(((df["period"] == period) & (df["tf"] == tf)).sum())
            for tf in TFS}

    # Oct-13-like subset (mechanical)
    like = df[(df["depth_atr"] >= 0.5) & (df["clear_atr"] >= 0.15)
              & (df["target_R"] >= 2.0)]
    rest = df[~df.index.isin(like.index)]
    like_R = like["R_net"].to_numpy(float)
    rest_R = rest["R_net"].to_numpy(float)
    like_stats = summarize_R(like_R)
    like_stats["hist"] = hist(like_R)
    rest_stats = summarize_R(rest_R)
    rest_stats["hist"] = hist(rest_R)
    # direction split inside subset
    like_L = summarize_R(like[like["direction"] == "LONG"]["R_net"]
                         .to_numpy(float))
    like_S = summarize_R(like[like["direction"] == "SHORT"]["R_net"]
                         .to_numpy(float))

    # cost sensitivity (analytic: R(c) = R_net(1pt) + (1-c)/risk)
    risk = df["risk_pts"].to_numpy(float)
    Rn = df["R_net"].to_numpy(float)
    costSens = {str(c): round(float(np.mean(Rn + (1.0 - c) / risk)), 3)
                for c in (0.5, 1.0, 2.0)}

    sbt_n = int(df["sbt"].sum())
    reason_counts = df["reason"].value_counts().to_dict()

    # top / worst 10
    top10 = df.nlargest(10, "R_net")[["date", "time_et", "direction", "tf",
                                      "entry", "stop", "target", "exit_time",
                                      "exit_price", "reason", "R_net"]]
    worst10 = df.nsmallest(10, "R_net")[["date", "time_et", "direction", "tf",
                                        "entry", "stop", "target", "exit_time",
                                        "exit_price", "reason", "R_net"]]

    res = {
        "meta": {
            "detector": "BE definition-A (sweep run + completion-A + CISD "
                        "dlastH flip), pool target >=1R else 3R fallback, "
                        "RTH, honest engine, one position per direction",
            "bid_caveat": "BID side; live ASK fills cost longs extra spread; "
                          "0.5/2.0pt sens analytic",
            "oct13_gate": gate,
            "subset_def": "depth_atr>=0.5 AND clear_atr>=0.15 AND target_R>=2.0",
            "dayend_fix": "BE load_tf's deR flags are scrambled (groupby.indices "
                            "on the RTH-filtered frame used as full-array "
                            "indices: 642 flags at random times e.g. 00:27, "
                            "never the RTH close) -> positions could be held "
                            "overnight/weekend up to MAX_HOLD bars. BF "
                            "recomputes deR = last 09:30-15:30 bar per day "
                            "BEFORE cataloguing; pool cross-check vs "
                            "BE.run_all is done on the fixed frame. BE's "
                            "published a-pool/2R numbers used broken dayends.",
            "overlap_note": "2022-24 file ends 2024-07, 2024H2 starts "
                            "2024-06-30: ~1 overlapping month counted in "
                            "both period buckets; FULL-aggregate counts each "
                            "bar once per file (overlap inflates FULL by the "
                            "shared month)",
            "catalog_cols": csv_cols,
        },
        "total_instances": int(len(df)),
        "counts_period_tf": counts_period_tf,
        "overall": summarize_R(R) | {"hist": hist(R)},
        "by_period": by_period,
        "by_tf": by_tf,
        "costSens_net": costSens,
        "sbt_fillbar_touch": sbt_n,
        "sbt_rate": round(sbt_n / max(1, len(df)), 4),
        "overnight_holds": res_overnight,
        "reason_counts": reason_counts,
        "oct13_like": like_stats | {"frac": round(len(like) / max(1, len(df)), 3),
                                    "long": like_L, "short": like_S},
        "rest": rest_stats,
        "fixed2R_compare": per_txn_2R,
        "top10": top10.to_dict("records"),
        "worst10": worst10.to_dict("records"),
    }
    with open(OUT_JSON, "w") as fo:
        json.dump(res, fo, indent=1)
    print(json.dumps({k: v for k, v in res.items()
                      if k not in ("top10", "worst10")}, indent=1))

    render_charts(df, data)
    print(f"total {time.time()-T0:.0f}s", flush=True)
    return df, data, res


def render_charts(df, data):
    import matplotlib
    matplotlib.use("Agg")
    from matplotlib.figure import Figure
    from matplotlib.backends.backend_agg import FigureCanvasAgg
    from matplotlib.patches import Rectangle
    BG, FG, UP, DN = "#0D1117", "#E6EDF3", "#3FB950", "#F85149"
    BLUE, YEL, TEAL = "#58A6FF", "#D29922", "#39D2C0"
    os.makedirs(CHART_DIR, exist_ok=True)

    best2 = df.nlargest(2, "R_net")
    worst2 = df.nsmallest(2, "R_net")
    picks = ([("best1", best2.iloc[0]), ("best2", best2.iloc[1]),
              ("worst1", worst2.iloc[0]), ("worst2", worst2.iloc[1])])
    for tag, r in picks:
        period, tf = r["period"], int(r["tf"])
        d = data[period][tf]
        ny = d["ny"]
        o, h, l, c = d["o"], d["h"], d["l"], d["c"]
        fill, exbar = int(r["_fill"]), int(r["_exitbar"])
        i0 = max(0, fill - 45)
        i1 = min(len(ny) - 1, exbar + 12)
        idx = np.arange(i0, i1 + 1)
        m = len(idx)
        fig = Figure(figsize=(12, 5.6), dpi=110, facecolor=BG)
        FigureCanvasAgg(fig)
        ax = fig.add_subplot(111)
        ax.set_facecolor(BG)
        for x, k in enumerate(idx):
            col = UP if c[k] >= o[k] else DN
            ax.vlines(x, l[k], h[k], color=col, lw=0.9)
            ax.add_patch(Rectangle((x - 0.34, min(o[k], c[k])), 0.68,
                                   max(abs(c[k] - o[k]), 0.01),
                                   facecolor=col, edgecolor=col, lw=0))
        xe = fill - i0
        xx = exbar - i0
        is_long = r["direction"] == "LONG"
        scol = UP if is_long else DN
        ax.hlines(r["sweep_extreme"], -1, m, color=scol, ls=(0, (1, 3)), lw=1.3)
        ax.text(0.5, r["sweep_extreme"],
                f" swept {r['sweep_extreme']} (ref {r['sweep_ref_level']}) ",
                color=scol, fontsize=8, va="top",
                bbox=dict(boxstyle="round,pad=0.12", fc="#161B22", ec=scol,
                          lw=0.6))
        ax.hlines(r["cisd_level"], -1, m, color=TEAL, ls=(0, (4, 2)), lw=1.3)
        ax.text(0.5, r["cisd_level"],
                f" CISD {r['cisd_level']} ({r['cisd_time']}) ",
                color=TEAL, fontsize=8, va="bottom",
                bbox=dict(boxstyle="round,pad=0.12", fc="#161B22", ec=TEAL,
                          lw=0.6))
        ax.axvspan(xe, xx, color=BLUE, alpha=0.07)
        ax.hlines(r["entry"], xe, m, color=FG, lw=1.0)
        ax.hlines(r["stop"], xe, m, color=DN, ls=(0, (5, 3)), lw=1.4)
        ax.hlines(r["target"], xe, m, color=YEL, ls=(0, (5, 3)), lw=1.3)
        mk = "^" if is_long else "v"
        ax.scatter([xe], [r["entry"]], marker=mk, color=FG, s=110,
                   edgecolor=BG, zorder=8)
        ax.scatter([xx], [r["exit_price"]], marker="X", color=YEL, s=140,
                   edgecolor=BG, zorder=9)
        leg = (f"{r['date']} {tf}m {r['direction']}  R={r['R_net']:+.2f} "
               f"({r['reason']})\n"
               f"sweep     ref {r['sweep_ref_level']} ext {r['sweep_extreme']}\n"
               f"complete  {r['completion_time']}  CISD {r['cisd_time']} "
               f"lvl {r['cisd_level']}\n"
               f"entry     {r['entry']} ({r['time_et']})\n"
               f"stop      {r['stop']}  risk {r['risk_pts']}\n"
               f"target    {r['target']}\n"
               f"exit      {r['exit_time']} @ {r['exit_price']}")
        ax.text(0.012, 0.975, leg, transform=ax.transAxes, va="top",
                ha="left", fontsize=8.6, family="monospace", color=FG,
                linespacing=1.35, zorder=20,
                bbox=dict(boxstyle="round,pad=0.4", fc="#161B22", ec=scol,
                          lw=1, alpha=0.96))
        ax.set_title(f"CISD+LRLR {tag} — {r['date']} {tf}m {r['direction']} "
                     f"{r['R_net']:+.2f}R ({r['reason']})", fontsize=12,
                     color=scol, pad=8)
        step = max(1, m // 10)
        tk = list(range(0, m, step))
        ax.set_xticks(tk)
        ax.set_xticklabels([pd.Timestamp(ny[i0 + i]).strftime("%m-%d %H:%M")
                            for i in tk], fontsize=8)
        ax.set_xlim(-1, m)
        pad = (max(h[idx].max(), r["target"]) -
               min(l[idx].min(), r["stop"])) * 0.05
        ax.set_ylim(min(l[idx].min(), r["stop"]) - pad,
                    max(h[idx].max(), r["target"]) + pad)
        ax.grid(color="#21262D", lw=0.4, alpha=0.6)
        ax.tick_params(labelsize=8)
        for sp in ("top", "right"):
            ax.spines[sp].set_visible(False)
        fig.subplots_adjust(left=0.06, right=0.99, top=0.9, bottom=0.12)
        fn = f"{CHART_DIR}/bf_{tag}_{r['date']}_{tf}m_{r['direction']}.png"
        fig.savefig(fn, facecolor=BG)
        print("saved", fn, flush=True)


if __name__ == "__main__":
    main()
