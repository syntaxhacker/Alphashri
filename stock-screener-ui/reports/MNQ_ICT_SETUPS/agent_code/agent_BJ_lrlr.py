"""Agent BJ: LRLR ("low resistance liquidity run") thesis + exit/entry mechanics.

Builds on BE def-A (sellside sweep run -> completion A -> CISD -> market entry,
stop = run extreme locked at entry, honest engine). Tests IN DEPTH:

1. LRLR TEST: resistance between entry and pool, ALL features causal (<= signal
   bar): nSwing (confirmed swing highs in path, last 50 bars), oppMove (trailing
   10-bar ATR-normalised counter-moves), oppVolF (opposing volume fraction),
   distATR/distR, crossOpen/crossVWAP/crossPrev (level lies in path),
   clean (trailing 10-bar fraction closing in trade direction),
   congest (trailing-50-bar ranges overlapping path), resistance score.
   Marginal avgR per bucket + R-distribution split by score.
2. TARGETS: pool | 1R | 2R | 3R | next-pool-beyond | partial-1R+runner | time10/20.
3. STOPS: ext-1pt | ext exact | ext-0.25ATR | ext-0.5ATR | structural | ATR1x |
   time-stop(10).
4. ENTRIES: next-open | signal-close | limit-50% retrace (5-bar) |
   reclaim-CISD-bar-high (5-bar window).
5. Scale-out partial vs fixed (R-distribution change).

Honest engine: market/limit fills as stated, NO profit exit on the fill bar,
gap-through stops fill at OPEN, stop-before-target, one position per direction,
flat at RTH end / max-hold, cost 1pt, sbt share reported.
TFs 1/5/15, both dirs, IS / OOS / TRUE HOLDOUT 2024H2. Same-freq placebo best.
"""
import json
import time

import numpy as np
import pandas as pd
import numba

IS = "/tmp/opencode/duka_nq_1m.pkl"
OOS = "/tmp/opencode/duka_nq_2022_2024.pkl"
HOLD = "/tmp/opencode/duka_nq_2024H2.pkl"
OUT = "/tmp/opencode/agent_BJ_result.json"

SWEEP_LOOK = 3
CISD_MAX_LAG = 10
SWEEP_EXTEND_MAX = 10
SWEEP_TOTAL_MAX = 20
MAX_HOLD = 40
MIN_RISK, MAX_RISK = 2.0, 200.0
STOP_BUF = 1.0
COST = 1.0
T0 = time.time()


# ---------------- data ----------------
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
    v = g["volume"].to_numpy(float)
    n = len(g)
    day, _ = pd.factorize(ny.date)
    ndays = int(day.max() + 1)
    dfd = pd.DataFrame({"h": h, "l": l, "c": c, "o": o, "v": v, "day": day})
    daymax = dfd.groupby("day")["h"].max().to_dict()
    daymin = dfd.groupby("day")["l"].min().to_dict()
    uniq = np.unique(day)
    prevmap = {d: uniq[i - 1] for i, d in enumerate(uniq) if i > 0}
    pdh = np.array([daymax.get(prevmap.get(d), np.nan) for d in day])
    pdl = np.array([daymin.get(prevmap.get(d), np.nan) for d in day])
    # prev-day close / day open
    plast = dfd.groupby("day")["c"].last().to_dict()
    pclose = np.array([plast.get(prevmap.get(d), np.nan) for d in day])
    ofirst = dfd.groupby("day")["o"].first().to_dict()
    dopen = np.array([ofirst[d] for d in day])
    # session VWAP (causal cumulative)
    tp = (h + l + c) / 3.0
    cumvol = dfd.groupby("day")["v"].cumsum().to_numpy()
    cumtpv = (pd.Series(tp * v).groupby(dfd["day"]).cumsum().to_numpy())
    vwap = np.where(cumvol > 0, cumtpv / np.maximum(cumvol, 1e-9), c)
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
    for _dval, sub in pd.DataFrame({"day": day, "rth": rthm})[
            "day"][rthm].groupby(pd.DataFrame({"day": day})["day"][rthm]).indices.items():
        deR[sub[-1]] = True
    return dict(o=o, h=h, l=l, c=c, v=v, atr=atr, pdh=pdh, pdl=pdl, shi=shi,
                ship=ship, slop=slop, dopen=dopen, vwap=vwap, pclose=pclose,
                allow=allowR, dayend=deR, n=n, days=ndays, ny=ny)


@numba.njit
def pool_or_fixed(dr, en, rk, swH, swHn, pdlvl, sesslvl):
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
        vv = swH[i]
        if np.isnan(vv):
            continue
        if dr == 1 and vv >= en + minD and (np.isnan(best) or vv < best):
            best = vv
        if dr == -1 and vv <= en - minD and (np.isnan(best) or vv > best):
            best = vv
    if np.isnan(best):
        return en + dr * 3.0 * rk
    return best


# ---------------- signal generation (BE def-A, record-all, no slots) ----------------
@numba.njit
def gen_base(o, h, l, c, atr, pdh, pdl, shi, ship, slop, allow,
             out_sig, out_dir, out_ext, out_pool, out_atr, out_entry):
    n = len(o)
    ntr = 0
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
                sL = k
                extL = mn
                extHiL = h[k]
                compL = -1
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
        if allow[k] and k + 1 < n and not np.isnan(atr[k]):
            if sL >= 0 and compL >= 0 and k >= compL \
                    and (k - compL) <= CISD_MAX_LAG \
                    and (k - sL) <= SWEEP_TOTAL_MAX:
                if not np.isnan(dlastH) and c[k] > dlastH:
                    en = o[k + 1]
                    rk = en - (extL - STOP_BUF)
                    if MIN_RISK <= rk <= MAX_RISK:
                        tg = pool_or_fixed(1, en, rk, swH, swHn, pdh[k],
                                           shi[k])
                        out_sig[ntr] = k
                        out_dir[ntr] = 1
                        out_ext[ntr] = extL
                        out_pool[ntr] = tg
                        out_atr[ntr] = atr[k]
                        out_entry[ntr] = en
                        ntr += 1
                        sL = -1
                        compL = -1
            if sS >= 0 and compS >= 0 and k >= compS \
                    and (k - compS) <= CISD_MAX_LAG \
                    and (k - sS) <= SWEEP_TOTAL_MAX:
                if not np.isnan(ulastL) and c[k] < ulastL:
                    en = o[k + 1]
                    rk = (extS + STOP_BUF) - en
                    if MIN_RISK <= rk <= MAX_RISK:
                        tg = pool_or_fixed(-1, en, rk, swL, swLn, pdl[k],
                                           np.nan)
                        out_sig[ntr] = k
                        out_dir[ntr] = -1
                        out_ext[ntr] = extS
                        out_pool[ntr] = tg
                        out_atr[ntr] = atr[k]
                        out_entry[ntr] = en
                        ntr += 1
                        sS = -1
                        compS = -1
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


# ---------------- honest forward sim (independent trades) ----------------
@numba.njit
def sim_trades(o, h, l, c, fills, dirs, entries, stops, tgts, j0off,
               dayend, maxhold, og, eb, rsn, xp):
    ntr = len(fills)
    n = len(o)
    for i in range(ntr):
        f = fills[i]
        dr = dirs[i]
        en = entries[i]
        st = stops[i]
        tg = tgts[i]
        start = f + j0off[i]
        if start >= n:
            og[i] = 0.0
            eb[i] = 0
            rsn[i] = 3
            xp[i] = en
            continue
        px = c[n - 1]
        rs = 3
        ex = n - 1
        for j in range(start, n):
            if dayend[j]:
                px = c[j]
                rs = 3
                ex = j
                break
            if (j - f) >= maxhold:
                px = c[j]
                rs = 3
                ex = j
                break
            if dr == 1:
                if o[j] <= st:
                    px = o[j]
                    rs = 1
                    ex = j
                    break
                if l[j] <= st:
                    px = st
                    rs = 1
                    ex = j
                    break
                if j > f and h[j] >= tg:
                    px = tg
                    rs = 2
                    ex = j
                    break
            else:
                if o[j] >= st:
                    px = o[j]
                    rs = 1
                    ex = j
                    break
                if h[j] >= st:
                    px = st
                    rs = 1
                    ex = j
                    break
                if j > f and l[j] <= tg:
                    px = tg
                    rs = 2
                    ex = j
                    break
        og[i] = (px - en) * dr
        eb[i] = ex - f
        rsn[i] = rs
        xp[i] = px


@numba.njit
def sim_partial(o, h, l, c, fills, dirs, entries, stops, lvl1r, pools,
                j0off, dayend, maxhold, og, eb, rsn, xp):
    ntr = len(fills)
    n = len(o)
    for i in range(ntr):
        f = fills[i]
        dr = dirs[i]
        en = entries[i]
        st = stops[i]
        t1 = lvl1r[i]
        tp = pools[i]
        start = f + j0off[i]
        if start >= n:
            og[i] = 0.0
            eb[i] = 0
            rsn[i] = 3
            xp[i] = en
            continue
        px1 = np.nan
        stage = 0
        cur = st
        px = c[n - 1]
        rs = 3
        ex = n - 1
        for j in range(start, n):
            if dayend[j]:
                px = c[j]
                rs = 3
                ex = j
                break
            if (j - f) >= maxhold:
                px = c[j]
                rs = 3
                ex = j
                break
            if dr == 1:
                if o[j] <= cur:
                    px = o[j]
                    rs = 1
                    ex = j
                    break
                if l[j] <= cur:
                    px = cur
                    rs = 1
                    ex = j
                    break
                if stage == 0 and j > f and h[j] >= t1:
                    px1 = t1
                    stage = 1
                    cur = en
                    continue
                if stage == 1 and j > f and h[j] >= tp:
                    px = tp
                    rs = 2
                    ex = j
                    break
            else:
                if o[j] >= cur:
                    px = o[j]
                    rs = 1
                    ex = j
                    break
                if h[j] >= cur:
                    px = cur
                    rs = 1
                    ex = j
                    break
                if stage == 0 and j > f and l[j] <= t1:
                    px1 = t1
                    stage = 1
                    cur = en
                    continue
                if stage == 1 and j > f and l[j] <= tp:
                    px = tp
                    rs = 2
                    ex = j
                    break
        if stage == 0:
            og[i] = (px - en) * dr
        else:
            og[i] = 0.5 * (px1 - en) * dr + 0.5 * (px - en) * dr
        eb[i] = ex - f
        rsn[i] = rs
        xp[i] = px


@numba.njit
def fract_swings(h, l, ob, ol, olvl, ab, alvl):
    n = len(h)
    nh = 0
    nl = 0
    for b in range(2, n - 2):
        isH = True
        isL = True
        for j in range(b - 2, b + 3):
            if j == b:
                continue
            if h[j] > h[b]:
                isH = False
            if l[j] < l[b]:
                isL = False
        if isH:
            ob[nh] = b
            olvl[nh] = h[b]
            nh += 1
        if isL:
            ab[nl] = b
            alvl[nl] = l[b]
            nl += 1
    ol[0] = nh
    alvl[0] = alvl[0]  # no-op keep
    return nh, nl


@numba.njit
def lrlr_feats(o, h, l, c, v, atr, dopen, vwap, pclose, shb, shl, nsh,
               slb, sll, nsl, sigs, dirs, entries, pools, risks, F):
    m = len(sigs)
    n = len(o)
    for i in range(m):
        k = sigs[i]
        dr = dirs[i]
        en = entries[i]
        tg = pools[i]
        rk = risks[i]
        lo = en if en < tg else tg
        hi = tg if en < tg else tg
        if dr == 1:
            lo = en
            hi = tg
        else:
            lo = tg
            hi = en
        # confirmed swing highs in path, swing bar within last 50
        ns = 0
        for s in range(nsh):
            b = shb[s]
            if b > k - 2 or b < k - 50:
                continue
            vv = shl[s]
            if dr == 1 and vv > lo and vv <= hi:
                ns += 1
            if dr == -1 and vv >= lo and vv < hi:
                ns += 1
        # trailing-10 counter moves / cleanliness / opp vol
        a0 = k - 9 if k - 9 >= 0 else 0
        cnt = k - a0 + 1
        cm = 0.0
        with_ = 0
        tv = 0.0
        ov = 0.0
        a = atr[k] if atr[k] > 0 else 1.0
        for j in range(a0, k + 1):
            up = c[j] > o[j]
            dn = c[j] < o[j]
            if dr == 1 and dn:
                cm += (o[j] - c[j]) / a
                ov += v[j]
            if dr == -1 and up:
                cm += (c[j] - o[j]) / a
                ov += v[j]
            if (dr == 1 and up) or (dr == -1 and dn):
                with_ += 1
            tv += v[j]
        # congestion: trailing-50 ranges overlapping path
        b0 = k - 49 if k - 49 >= 0 else 0
        cg = 0
        for j in range(b0, k + 1):
            if h[j] >= lo and l[j] <= hi:
                cg += 1
        F[i, 0] = ns
        F[i, 1] = cm
        F[i, 2] = (ov / tv) if tv > 0 else 0.0
        F[i, 3] = abs(tg - en) / a
        F[i, 4] = abs(tg - en) / rk if rk > 0 else 0.0
        F[i, 5] = 1.0 if (dopen[k] > lo and dopen[k] <= hi) or \
            (dr == -1 and dopen[k] >= lo and dopen[k] < hi) else 0.0
        F[i, 6] = 1.0 if (not np.isnan(vwap[k])) and (
            (dr == 1 and vwap[k] > lo and vwap[k] <= hi) or
            (dr == -1 and vwap[k] >= lo and vwap[k] < hi)) else 0.0
        F[i, 7] = 1.0 if (not np.isnan(pclose[k])) and (
            (dr == 1 and pclose[k] > lo and pclose[k] <= hi) or
            (dr == -1 and pclose[k] >= lo and pclose[k] < hi)) else 0.0
        F[i, 8] = with_ / cnt if cnt > 0 else 0.0
        F[i, 9] = cg
        # last swing low/high level for structural stop
        lv = np.nan
        lb = -1
        if dr == 1:
            for s in range(nsl):
                b = slb[s]
                if b <= k - 2 and b > lb:
                    lb = b
                    lv = sll[s]
        else:
            for s in range(nsh):
                b = shb[s]
                if b <= k - 2 and b > lb:
                    lb = b
                    lv = shl[s]
        F[i, 10] = lv


def summarize(gross, risk, eb, dr, days, reason=None):
    n = len(gross)
    if n == 0:
        return dict(n=0, tr_per_day=0.0, win=0, avgR=0, pf=0, t=0, rmo=0,
                    totR=0, sameBarTgt=0, sameBarExit=0, sameBarStop=0,
                    longR=0, shortR=0, nL=0, nS=0)
    r1 = (gross - COST) / risk
    w = float((r1 > 0).mean())
    avg = float(r1.mean())
    gp = r1[r1 > 0].sum()
    gl = -r1[r1 < 0].sum()
    pf = float(gp / gl) if gl > 0 else 99.0
    import math as _m
    sd = r1.std(ddof=1) if n > 1 else 0.0
    t = float(avg / (sd / _m.sqrt(n))) if sd > 0 else 0.0
    m = np.asarray(dr)
    lR = round(float(r1[m == 1].mean()) if (m == 1).any() else 0, 3)
    sR = round(float(r1[m == -1].mean()) if (m == -1).any() else 0, 3)
    eb = np.asarray(eb)
    rs = np.asarray(reason) if reason is not None else np.zeros(n, int)
    return dict(n=n, tr_per_day=round(n / max(1, days), 3),
                win=round(w, 3), avgR=round(avg, 3), pf=round(pf, 2),
                t=round(t, 2), rmo=round(float(r1.sum() / (days / 21.0)), 2),
                totR=round(float(r1.sum()), 1),
                sameBarTgt=round(float(((eb == 0) & (rs == 2)).mean()), 4),
                sameBarExit=round(float((eb == 0).mean()), 4),
                sameBarStop=round(float(((eb == 0) & (rs == 1)).mean()), 4),
                longR=lR, shortR=sR, nL=int((m == 1).sum()),
                nS=int((m == -1).sum()))


def slot_filter(fills, dirs, exits):
    """Greedy one-position-per-direction filter in fill order. Returns mask."""
    idx = np.argsort(fills, kind="stable")
    busy = {1: -1, -1: -1}
    keep = np.zeros(len(fills), bool)
    for i in idx:
        d = int(dirs[i])
        if fills[i] > busy[d]:
            keep[i] = True
            busy[d] = exits[i]
    return keep


def run_variant(d, fills, dirs, entries, stops, tgts, j0off, maxhold,
                risks):
    n = len(fills)
    og = np.empty(n)
    eb = np.empty(n, dtype=np.int64)
    rs = np.empty(n, dtype=np.int64)
    xp = np.empty(n)
    sim_trades(d["o"], d["h"], d["l"], d["c"], fills, dirs, entries,
               stops, tgts, j0off, d["dayend"], maxhold, og, eb, rs, xp)
    exits = fills + eb
    keep = slot_filter(fills, dirs, exits)
    s = summarize(og[keep], risks[keep], eb[keep], dirs[keep], d["days"],
                  rs[keep])
    return s, og, eb, rs, xp, keep


def build_regime(d):
    n = d["n"]
    out_sig = np.empty(n, np.int64)
    out_dir = np.empty(n, np.int64)
    out_ext = np.empty(n)
    out_pool = np.empty(n)
    out_atr = np.empty(n)
    out_entry = np.empty(n)
    m = gen_base(d["o"], d["h"], d["l"], d["c"], d["atr"], d["pdh"],
                 d["pdl"], d["shi"], d["ship"], d["slop"], d["allow"],
                 out_sig, out_dir, out_ext, out_pool, out_atr, out_entry)
    sig = out_sig[:m].copy()
    dr = out_dir[:m].copy()
    ext = out_ext[:m].copy()
    pool = out_pool[:m].copy()
    atrk = out_atr[:m].copy()
    entry0 = out_entry[:m].copy()
    # fractal swings for features / structural / next-pool
    shb = np.empty(n, np.int64)
    shl = np.empty(n)
    slb = np.empty(n, np.int64)
    sll = np.empty(n)
    ol = np.empty(1, np.int64)
    nh, nl = fract_swings(d["h"], d["l"], shb, ol, shl, slb, sll)
    shb = shb[:nh].copy()
    shl = shl[:nh].copy()
    slb = slb[:nl].copy()
    sll = sll[:nl].copy()
    risk0 = np.where(dr == 1, entry0 - (ext - STOP_BUF),
                     (ext + STOP_BUF) - entry0)
    F = np.empty((m, 11))
    if m:
        lrlr_feats(d["o"], d["h"], d["l"], d["c"], d["v"], d["atr"],
                   d["dopen"], d["vwap"], d["pclose"], shb, shl, nh,
                   slb, sll, nl, sig, dr, entry0, pool, risk0, F)
    return dict(sig=sig, dir=dr, ext=ext, pool=pool, atr=atrk,
                entry0=entry0, risk0=risk0, F=F, shb=shb, shl=shl,
                slb=slb, sll=sll)


def base_params(d, B):
    sig, dr, ext, pool = B["sig"], B["dir"], B["ext"], B["pool"]
    entry = B["entry0"]
    stop = np.where(dr == 1, ext - STOP_BUF, ext + STOP_BUF)
    risk = B["risk0"]
    ok = (risk >= MIN_RISK) & (risk <= MAX_RISK) & (sig + 1 < d["n"])
    return sig, dr, entry, stop, risk, pool, ok


def eval_base_like(d, B, entry, stop, risk, tgt, fill_off, j0off, maxhold,
                   tag):
    m = len(entry)
    fills = B["sig"] + fill_off
    j0 = np.full(m, j0off, np.int64)
    ok = (risk >= MIN_RISK) & (risk <= MAX_RISK) & (fills < d["n"]) & \
        (fills >= 0)
    f2 = fills[ok]
    s, og, eb, rs, xp, keep = run_variant(
        d, f2, B["dir"][ok], entry[ok], stop[ok], tgt[ok], j0[ok],
        maxhold, risk[ok])
    # map independent-trade R back to signal index for attribution
    r1 = np.full(m, np.nan)
    r1[ok] = (og - COST) / risk[ok]
    return s, r1, ok, keep


def next_pool_vec(B, d, sig, dr, entry, risk, pool0):
    shb, shl = B["shb"], B["shl"]
    slb, sll = B["slb"], B["sll"]
    out = pool0.copy()
    for i in range(len(sig)):
        k = int(sig[i])
        p0 = pool0[i]
        if dr[i] == 1:
            a = np.searchsorted(shb, k - 50)
            b = np.searchsorted(shb, k - 1)
            cands = [v for v in shl[a:b] if v > p0]
            if not np.isnan(d["pdh"][k]) and d["pdh"][k] > p0:
                cands.append(d["pdh"][k])
            if not np.isnan(d["shi"][k]) and d["shi"][k] > p0:
                cands.append(d["shi"][k])
            out[i] = min(cands) if cands else entry[i] + 3.0 * risk[i]
        else:
            a = np.searchsorted(slb, k - 50)
            b = np.searchsorted(slb, k - 1)
            cands = [v for v in sll[a:b] if v < p0]
            if not np.isnan(d["pdl"][k]) and d["pdl"][k] < p0:
                cands.append(d["pdl"][k])
            out[i] = max(cands) if cands else entry[i] - 3.0 * risk[i]
    return out


def struct_stop_vec(dr, entry, stop_base, lastSw):
    st = stop_base.copy()
    ok = ~np.isnan(lastSw)
    stL = lastSw - STOP_BUF
    stS = lastSw + STOP_BUF
    use = ok & ((dr == 1) & (stL < entry) | (dr == -1) & (stS > entry))
    st[use] = np.where(dr[use] == 1, stL[use], stS[use])
    return st


def pending_fills(d, sig, dr, ext, atrk, pool0, mode):
    o, h, l, c = d["o"], d["h"], d["l"], d["c"]
    n = d["n"]
    de = d["dayend"]
    FE, EE, SE, RE, TE, II = [], [], [], [], [], []
    for i in range(len(sig)):
        k = int(sig[i])
        dd = int(dr[i])
        ex = ext[i]
        if mode == 2:  # limit at 50% retrace of CISD leg, 5-bar expiry
            leg = (c[k] - ex) if dd == 1 else (ex - c[k])
            if not (leg > 0):
                continue
            lvl = c[k] - dd * 0.5 * leg
            filled = False
            for j in range(k + 1, min(k + 6, n)):
                if de[j]:
                    break
                if dd == 1:
                    if o[j] <= lvl:
                        fp = o[j]
                    elif l[j] <= lvl:
                        fp = lvl
                    else:
                        continue
                    st = ex - STOP_BUF
                    rk = fp - st
                else:
                    if o[j] >= lvl:
                        fp = o[j]
                    elif h[j] >= lvl:
                        fp = lvl
                    else:
                        continue
                    st = ex + STOP_BUF
                    rk = st - fp
                if MIN_RISK <= rk <= MAX_RISK:
                    tg = pool0[i]
                    if (tg - fp) * dd < rk:
                        tg = fp + dd * 3.0 * rk
                    FE.append(j)
                    EE.append(fp)
                    SE.append(st)
                    RE.append(rk)
                    TE.append(tg)
                    II.append(i)
                filled = True
                break
        else:  # reclaim of CISD bar high/low, 5-bar window
            lvl = h[k] if dd == 1 else l[k]
            for j in range(k + 1, min(k + 6, n)):
                if de[j]:
                    break
                trig = (c[j] > lvl) if dd == 1 else (c[j] < lvl)
                if not trig:
                    continue
                f = j + 1
                if f >= n or de[f]:
                    break
                fp = o[f]
                st = ex - STOP_BUF if dd == 1 else ex + STOP_BUF
                rk = (fp - st) if dd == 1 else (st - fp)
                if MIN_RISK <= rk <= MAX_RISK:
                    tg = pool0[i]
                    if (tg - fp) * dd < rk:
                        tg = fp + dd * 3.0 * rk
                    FE.append(f)
                    EE.append(fp)
                    SE.append(st)
                    RE.append(rk)
                    TE.append(tg)
                    II.append(i)
                break
    return (np.array(FE, np.int64), np.array(EE), np.array(SE),
            np.array(RE), np.array(TE), np.array(II, np.int64))


def main():
    res = {"meta": {
        "thesis": "LRLR: low-resistance path entry->pool should predict outcome",
        "engine": "honest: no profit exit on fill bar; gap stops fill OPEN; "
                  "stop-before-target; 1 pos/dir; flat RTH; maxhold 40; "
                  "cost 1pt; BID side",
        "score": "min(nSwing,2)+(distATR>2.5)+min(nCross,2)+(clean<0.4)",
        "gate": "avgR>0 & t>=2 on IS+OOS+HOLDOUT same TF"},
        "regimes": {}}
    data = {}
    for tag, p in (("IS", IS), ("OOS", OOS), ("HOLD", HOLD)):
        data[tag] = {}
        for tf in (1, 5, 15):
            data[tag][tf] = load_tf(p, tf)
            print(f"load {tag} {tf}m n={data[tag][tf]['n']}",
                  flush=True)
    # warmup
    _d = data["IS"][15]
    _B = build_regime(_d)
    print(f"warmup done {time.time()-T0:.0f}s nSig={len(_B['sig'])}",
          flush=True)
    TGT_DEFS = ["pool", "1R", "2R", "3R", "nextpool", "time10", "time20"]
    STOP_DEFS = ["ext1", "ext0", "ext025", "ext05", "struct", "atr1x",
                 "time10"]
    ENTRY_DEFS = ["nextopen", "sigclose", "limit50", "reclaim"]
    for tag in ("IS", "OOS", "HOLD"):
        res["regimes"][tag] = {}
        for tf in (1, 5, 15):
            d = data[tag][tf]
            B = build_regime(d)
            m = len(B["sig"])
            R = res["regimes"][tag][str(tf)] = {}
            R["nRaw"] = m
            if m == 0:
                continue
            sig, dr, ext, pool0 = B["sig"], B["dir"], B["ext"], B["pool"]
            atrk = B["atr"]
            F = B["F"]
            entry_b = B["entry0"]
            stop_b = np.where(dr == 1, ext - STOP_BUF, ext + STOP_BUF)
            risk_b = B["risk0"]
            # ---- base outcomes (independent) for LRLR attribution
            sB, r1ind, okB, keepB = eval_base_like(
                d, B, entry_b, stop_b, risk_b, pool0,
                np.ones(m, np.int64), 0, MAX_HOLD, "b")
            R["base_independent"] = sB
            # slot-kept base = canonical comparable
            R["base_kept"] = summarize(
                ((lambda o, r: (o - COST))(  # placeholder
                    np.zeros(1), np.ones(1))), np.ones(1),
                np.zeros(1, int), np.ones(1, int), 1)
            # recompute kept summary properly
            ffill = sig[okB] + 1
            og = np.empty(okB.sum())
            eb = np.empty(okB.sum(), dtype=np.int64)
            rs = np.empty(okB.sum(), dtype=np.int64)
            xp = np.empty(okB.sum())
            sim_trades(d["o"], d["h"], d["l"], d["c"], ffill, dr[okB],
                       entry_b[okB], stop_b[okB], pool0[okB],
                       np.zeros(okB.sum(), np.int64), d["dayend"],
                       MAX_HOLD, og, eb, rs, xp)
            kp = slot_filter(ffill, dr[okB], ffill + eb)
            R["base_kept"] = summarize(og[kp], risk_b[okB][kp], eb[kp],
                                       dr[okB][kp], d["days"], rs[kp])
            R["base_sbt"] = R["base_kept"]["sameBarTgt"]
            # ---- 1. LRLR marginals (causal, on independent base R)
            valid = ~np.isnan(r1ind)
            marg = {}
            buck = {
                "nSwing": (F[:, 0], [-0.5, 0.5, 1.5, 99]),
                "oppMove": (F[:, 1], [-0.01, 0.5, 1.5, 1e9]),
                "oppVolF": (F[:, 2], [-0.01, 0.25, 0.5, 2.0]),
                "distATR": (F[:, 3], [-0.01, 1.0, 2.5, 1e9]),
                "distR": (F[:, 4], [-0.01, 1.5, 2.5, 1e9]),
                "clean": (F[:, 8], [-0.01, 0.4, 0.6, 2.0]),
                "congest": (F[:, 9], [-0.5, 10.5, 25.5, 1e9]),
            }
            for name, (col, edges) in buck.items():
                bl = []
                for b in range(3):
                    mm = valid & (col > edges[b]) & (col <= edges[b + 1])
                    rr = r1ind[mm]
                    bl.append(dict(
                        n=int(mm.sum()),
                        avgR=round(float(rr.mean()), 3) if mm.sum() else 0,
                        win=round(float((rr > 0).mean()), 3)
                        if mm.sum() else 0))
                marg[name] = bl
            for name, col, lab in (("crossOpen", F[:, 5], "cross"),
                                   ("crossVWAP", F[:, 6], "cross"),
                                   ("crossPrev", F[:, 7], "cross")):
                for val, ln in ((0.0, "nocross"), (1.0, "cross")):
                    mm = valid & (col == val)
                    rr = r1ind[mm]
                    marg[f"{name}_{ln}"] = dict(
                        n=int(mm.sum()),
                        avgR=round(float(rr.mean()), 3) if mm.sum() else 0,
                        win=round(float((rr > 0).mean()), 3)
                        if mm.sum() else 0)
            # resistance score
            nCross = F[:, 5] + F[:, 6] + F[:, 7]
            score = np.minimum(F[:, 0], 2) + (F[:, 3] > 2.5) + \
                np.minimum(nCross, 2) + (F[:, 8] < 0.4)
            sdist = []
            for s in range(7):
                mm = valid & (score == s)
                rr = r1ind[mm]
                sdist.append(dict(n=int(mm.sum()),
                                  avgR=round(float(rr.mean()), 3)
                                  if mm.sum() else 0,
                                  win=round(float((rr > 0).mean()), 3)
                                  if mm.sum() else 0))
            cleanM = valid & (score <= 1)
            messyM = valid & (score >= 3)
            marg["score_dist"] = sdist
            marg["clean_le1"] = dict(
                n=int(cleanM.sum()),
                avgR=round(float(r1ind[cleanM].mean()), 3) if cleanM.sum()
                else 0)
            marg["messy_ge3"] = dict(
                n=int(messyM.sum()),
                avgR=round(float(r1ind[messyM].mean()), 3) if messyM.sum()
                else 0)
            R["lrlr_marginal"] = marg
            R["lrlr_corr"] = {
                k: round(float(np.corrcoef(F[valid, j],
                                           r1ind[valid])[0, 1]), 3)
                for k, j in (("nSwing", 0), ("oppMove", 1),
                             ("oppVolF", 2), ("distATR", 3),
                             ("distR", 4), ("clean", 8),
                             ("congest", 9), ("score", -1))}
            # ---- 2. TARGETS (base entry/stop)
            tR = {}
            t_multi = {"1R": 1.0, "2R": 2.0, "3R": 3.0}
            for tname in TGT_DEFS:
                if tname in t_multi:
                    kk = t_multi[tname]
                    tgt = entry_b + dr * kk * risk_b
                    mh = MAX_HOLD
                elif tname == "pool":
                    tgt = pool0
                    mh = MAX_HOLD
                elif tname == "nextpool":
                    tgt = next_pool_vec(
                        B, d, sig, dr, entry_b, risk_b, pool0)
                    mh = MAX_HOLD
                else:
                    tgt = entry_b + dr * 1e9
                    mh = 10 if tname == "time10" else 20
                s, _, _, _ = eval_base_like(
                    d, B, entry_b, stop_b, risk_b, tgt,
                    np.ones(m, np.int64), 0, mh, tname)
                tR[tname] = s
            R["targets"] = tR
            # ---- 3. STOPS (base entry, pool target)
            sR = {}
            stop_sets = {
                "ext1": stop_b,
                "ext0": ext.copy(),
                "ext025": np.where(dr == 1, ext - 0.25 * atrk,
                                   ext + 0.25 * atrk),
                "ext05": np.where(dr == 1, ext - 0.5 * atrk,
                                   ext + 0.5 * atrk),
                "struct": struct_stop_vec(dr, entry_b, stop_b, F[:, 10]),
                "atr1x": np.where(dr == 1, entry_b - atrk,
                                  entry_b + atrk),
            }
            for sname, st in stop_sets.items():
                rk = np.where(dr == 1, entry_b - st, st - entry_b)
                tgt = pool0.copy()
                fb = np.where((tgt - entry_b) * dr < rk,
                              entry_b + dr * 3.0 * rk, tgt)
                s, _, _, _ = eval_base_like(
                    d, B, entry_b, st, rk, fb, np.ones(m, np.int64),
                    0, MAX_HOLD, sname)
                sR[sname] = s
            s, _, _, _ = eval_base_like(d, B, entry_b, stop_b, risk_b,
                                        pool0, np.ones(m, np.int64), 0,
                                        10, "time10")
            sR["time10"] = s
            R["stops"] = sR
            # full-stop rate on base (fraction rs==1)
            R["base_fullstop_rate"] = round(
                float((((og - COST) / np.where(
                    dr[okB] == 1, entry_b[okB] - stop_b[okB],
                    stop_b[okB] - entry_b[okB])) <= -0.999).mean()), 3) \
                if okB.sum() else 0
            # ---- 4. ENTRIES (base stop/target)
            eR = {}
            s, _, _, _ = eval_base_like(d, B, entry_b, stop_b, risk_b,
                                        pool0, np.ones(m, np.int64), 0,
                                        MAX_HOLD, "nextopen")
            eR["nextopen"] = s
            ec = d["c"][sig]
            rkc = np.where(dr == 1, ec - (ext - STOP_BUF),
                           (ext + STOP_BUF) - ec)
            tgtc = pool0.copy()
            fb = (tgtc - ec) * dr < rkc
            tgtc[fb] = ec[fb] + dr[fb] * 3.0 * rkc[fb]
            s, _, _, _ = eval_base_like(d, B, ec,
                                        np.where(dr == 1, ext - STOP_BUF,
                                                 ext + STOP_BUF),
                                        rkc, tgtc, np.zeros(m, np.int64),
                                        1, MAX_HOLD, "sigclose")
            eR["sigclose"] = s
            for ename, mode in (("limit50", 2), ("reclaim", 3)):
                fe, ee, se, re_, te, ii = pending_fills(
                    d, sig, dr, ext, atrk, pool0, mode)
                if len(fe):
                    j0 = np.zeros(len(fe), np.int64)
                    s, _o, _e, _r, _x, _k = run_variant(
                        d, fe, dr[ii], ee, se, te, j0, MAX_HOLD, re_)
                    eR[ename] = s
                    eR[ename + "_fillrate"] = round(len(fe) / m, 3)
                else:
                    eR[ename] = dict(n=0, avgR=0, win=0, t=0, pf=0)
                    eR[ename + "_fillrate"] = 0.0
            R["entries"] = eR
            # ---- 5. scale-out partial
            lvl1 = entry_b + dr * risk_b
            fb = (pool0 - entry_b) * dr < risk_b
            pp = pool0.copy()
            pp[fb] = entry_b[fb] + dr[fb] * 3.0 * risk_b[fb]
            pf_ = sig + 1
            okp = (risk_b >= MIN_RISK) & (risk_b <= MAX_RISK) & \
                (pf_ < d["n"])
            og2 = np.empty(okp.sum())
            eb2 = np.empty(okp.sum(), dtype=np.int64)
            rs2 = np.empty(okp.sum(), dtype=np.int64)
            xp2 = np.empty(okp.sum())
            sim_partial(d["o"], d["h"], d["l"], d["c"], pf_[okp],
                        dr[okp], entry_b[okp], stop_b[okp], lvl1[okp],
                        pp[okp], np.zeros(okp.sum(), np.int64),
                        d["dayend"], MAX_HOLD, og2, eb2, rs2, xp2)
            kp2 = slot_filter(pf_[okp], dr[okp], pf_[okp] + eb2)
            R["partial_1R_runner"] = summarize(
                og2[kp2], risk_b[okp][kp2], eb2[kp2], dr[okp][kp2],
                d["days"], rs2[kp2])
            print(f"{tag} {tf}m nRaw={m} base={R['base_kept']['avgR']} "
                  f"{time.time()-T0:.0f}s", flush=True)
            with open(OUT, "w") as fo:
                json.dump(res, fo, indent=1)
    # ---- placebo for best target @1m pooled regimes
    for tag in ("IS", "OOS", "HOLD"):
        d = data[tag][1]
        B = build_regime(d)
        m = len(B["sig"])
        nT = res["regimes"][tag]["1"].get("targets", {}).get(
            "2R", {}).get("n", 0)
        rng = np.random.default_rng(11)
        allow_idx = np.where(d["allow"])[0]
        allow_idx = allow_idx[allow_idx + 1 < d["n"]]
        pk = rng.choice(allow_idx, size=min(nT, len(allow_idx)),
                        replace=False)
        pk = np.sort(pk)
        pdr = np.where(rng.random(len(pk)) < 0.5, 1, -1)
        pen = d["o"][pk + 1]
        prk = d["atr"][pk]
        okp = (prk >= MIN_RISK) & (prk <= MAX_RISK)
        og = np.empty(okp.sum())
        eb = np.empty(okp.sum(), dtype=np.int64)
        rs = np.empty(okp.sum(), dtype=np.int64)
        xp = np.empty(okp.sum())
        sim_trades(d["o"], d["h"], d["l"], d["c"], pk[okp] + 1, pdr[okp],
                   pen[okp], pen[okp] - pdr[okp] * prk[okp],
                   pen[okp] + pdr[okp] * 2.0 * prk[okp],
                   np.zeros(okp.sum(), np.int64), d["dayend"], MAX_HOLD,
                   og, eb, rs, xp)
        res["regimes"][tag]["placebo_2R"] = summarize(
            og, prk[okp], eb, pdr[okp], d["days"], rs)
    # ---- verdict grid: pass = avgR>0 & t>=2 in all 3 regimes
    fam = {}
    for sec, names in (("targets", TGT_DEFS), ("stops", STOP_DEFS),
                       ("entries", ENTRY_DEFS)):
        for nm in names:
            for tf in ("1", "5", "15"):
                cells = [res["regimes"][rg][tf].get(sec, {}).get(nm, {})
                         for rg in ("IS", "OOS", "HOLD")]
                if all(c.get("avgR", -9) > 0 and c.get("t", -9) >= 2.0
                       for c in cells):
                    fam.setdefault(sec, []).append(f"{nm}@{tf}m")
    res["meta"]["both_regime_holdout_passes"] = fam
    res["meta"]["verdict"] = "PASS" if fam else "FAILED"
    with open(OUT, "w") as fo:
        json.dump(res, fo, indent=1)
    print(json.dumps(fam, indent=1))
    print("VERDICT:", res["meta"]["verdict"], f"{time.time()-T0:.0f}s",
          flush=True)


if __name__ == "__main__":
    main()

