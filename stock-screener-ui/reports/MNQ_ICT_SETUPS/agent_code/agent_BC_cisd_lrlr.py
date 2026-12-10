"""Agent BC: ICT sweep + CISD + LRLR pool-target reversal (NQ, multi-TF). Vectorized prep,
numba engine, single run per config (cost sensitivity derived analytically from
stored gross pts + risk). Honest fills: market @next open, no profit exit on fill
bar, gap-through stop @open, stop-before-target, one position, 1pt cost.
BID-side data: longs pay ASK in reality -> +0.5pt sensitivity reported."""
import json, math
import numpy as np
import pandas as pd
import numba

IS = "/tmp/opencode/duka_nq_1m.pkl"
OOS = "/tmp/opencode/duka_nq_2022_2024.pkl"
HOLD = "/tmp/opencode/duka_nq_2024H2.pkl"
SWEEP_LOOK = 3; CISD_MAX_LAG = 10; LIMIT_WAIT = 5; MAX_HOLD = 40
MIN_RISK, MAX_RISK = 2.0, 200.0


def load_tf(path, minutes):
    df = pd.read_pickle(path)
    g = df.resample(f"{minutes}min").agg(
        {"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"})
    g = g.dropna(subset=["open", "high", "low", "close"])
    ny = g.index.tz_convert("America/New_York")
    o = g["open"].to_numpy(float); h = g["high"].to_numpy(float)
    l = g["low"].to_numpy(float); c = g["close"].to_numpy(float)
    n = len(g)
    day, _ = pd.factorize(ny.date)
    dfd = pd.DataFrame({"h": h, "l": l, "day": day})
    dh = dfd.groupby("day")["h"].transform("max").to_numpy()
    dl = dfd.groupby("day")["l"].transform("min").to_numpy()
    # prior present-day hi/lo
    uniq = np.unique(day)
    prevmap = {d: uniq[i - 1] for i, d in enumerate(uniq) if i > 0}
    daymax = dfd.groupby("day")["h"].max().to_dict()
    daymin = dfd.groupby("day")["l"].min().to_dict()
    pdh = np.array([daymax.get(prevmap.get(d), np.nan) for d in day])
    pdl = np.array([daymin.get(prevmap.get(d), np.nan) for d in day])
    shi = dfd.groupby("day")["h"].cummax().to_numpy()
    sloc = dfd.groupby("day")["l"].cummin().to_numpy()
    ship = dfd.groupby("day")["h"].cummax().groupby(dfd["day"]).shift(1).to_numpy()
    slop = dfd.groupby("day")["l"].cummin().groupby(dfd["day"]).shift(1).to_numpy()
    tr = np.maximum(h - l, np.maximum(np.abs(h - np.roll(c, 1)), np.abs(l - np.roll(c, 1))))
    tr[0] = h[0] - l[0]
    atr = np.full(n, np.nan); atr[13] = tr[:14].mean()
    for i in range(14, n):
        atr[i] = (atr[i - 1] * 13 + tr[i]) / 14
    hhmm = (ny.hour * 60 + ny.minute).to_numpy()
    allowR = (hhmm >= 570) & (hhmm <= 930)
    deR = np.zeros(n, bool)
    lastidx = dfd.groupby("day", sort=False).tail(1).index.to_numpy()
    # last RTH bar per day
    rthm = (hhmm >= 570) & (hhmm < 960)
    d2 = pd.DataFrame({"day": day, "rth": rthm})
    for dval, sub in d2[d2["rth"]].groupby("day").indices.items():
        deR[sub[-1]] = True
    deA = np.zeros(n, bool); deA[lastidx] = True
    allowA = np.ones(n, bool)
    return dict(o=o, h=h, l=l, c=c, atr=atr, pdh=pdh, pdl=pdl, shi=shi,
                ship=ship, slop=slop, allowR=allowR, deR=deR, allowA=allowA,
                deA=deA, n=n, days=int(day.max() + 1))


@numba.njit
def pool_or_fixed(dr, en, rk, swH, swHn, pdlvl, sesslvl, tmode):
    if tmode == 1:
        return en + dr * 2.0 * rk
    if tmode == 2:
        return en + dr * 3.0 * rk
    best = np.nan
    if not np.isnan(pdlvl) and ((dr == 1 and pdlvl > en) or (dr == -1 and pdlvl < en)):
        best = pdlvl
    if not np.isnan(sesslvl) and ((dr == 1 and sesslvl > en) or (dr == -1 and sesslvl < en)):
        if np.isnan(best) or (dr == 1 and sesslvl < best) or (dr == -1 and sesslvl > best):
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
def run_cfg(o, h, l, c, atr, pdh, pdl, shi, slop, allow, dayend,
            sweep_req, cisd_mode, entry_mode, target_mode,
            out_gross, out_risk, out_eb, out_dir, out_reason):
    n = len(o); ntr = 0
    pos = 0; entry = 0.0; stop = 0.0; tgt = 0.0; risk = 0.0; fillbar = -1
    lastSwHi = np.nan; lastSwLo = np.nan
    swH = np.empty(8); swH[:] = np.nan; swHn = 0
    swL = np.empty(8); swL[:] = np.nan; swLn = 0
    dlen = 0; dlastH = np.nan; dstartO = np.nan; dEndAgo = 999
    ulen = 0; ulastL = np.nan; ustartO = np.nan; uEndAgo = 999
    swpBarL = -10**9; swpExtL = np.nan
    swpBarS = -10**9; swpExtS = np.nan
    pend = 0; pendLim = 0.0; pendStop = 0.0; pendRisk = 0.0; pendDir = 0
    pendTgt = 0.0; pendExp = -1
    for k in range(2, n):
        if k - 4 >= 0:
            b = k - 2
            isH = True; isL = True
            for j in range(k - 4, k + 1):
                if j == b:
                    continue
                if h[j] > h[b]:
                    isH = False
                if l[j] < l[b]:
                    isL = False
            if isH:
                lastSwHi = h[b]; swH[swHn % 8] = h[b]; swHn += 1
            if isL:
                lastSwLo = l[b]; swL[swLn % 8] = l[b]; swLn += 1
        # sweep long
        ref = -np.inf
        if not np.isnan(lastSwLo) and lastSwLo > ref:
            ref = lastSwLo
        if not np.isnan(pdl[k]) and pdl[k] > ref:
            ref = pdl[k]
        if not np.isnan(slop[k]) and slop[k] > ref:
            ref = slop[k]
        if ref != -np.inf:
            mn = l[k]
            for j in range(max(0, k - SWEEP_LOOK + 1), k):
                if l[j] < mn:
                    mn = l[j]
            if mn < ref and c[k] > ref:
                swpBarL = k; swpExtL = mn
        # sweep short
        ref2 = np.inf
        if not np.isnan(lastSwHi) and lastSwHi < ref2:
            ref2 = lastSwHi
        if not np.isnan(pdh[k]) and pdh[k] < ref2:
            ref2 = pdh[k]
        if ref2 != np.inf:
            mx = h[k]
            for j in range(max(0, k - SWEEP_LOOK + 1), k):
                if h[j] > mx:
                    mx = h[j]
            if mx > ref2 and c[k] < ref2:
                swpBarS = k; swpExtS = mx
        # manage
        if pos != 0:
            done = False; px = np.nan; rsn = 3
            if dayend[k]:
                px = c[k]; done = True; rsn = 3
            elif (k - fillbar) >= MAX_HOLD:
                px = c[k]; done = True; rsn = 3
            else:
                if pos == 1:
                    if o[k] <= stop:
                        px = o[k]; done = True; rsn = 1
                    elif l[k] <= stop:
                        px = stop; done = True; rsn = 1
                    elif k > fillbar and h[k] >= tgt:
                        px = tgt; done = True; rsn = 2
                else:
                    if o[k] >= stop:
                        px = o[k]; done = True; rsn = 1
                    elif h[k] >= stop:
                        px = stop; done = True; rsn = 1
                    elif k > fillbar and l[k] <= tgt:
                        px = tgt; done = True; rsn = 2
            if done:
                out_gross[ntr] = (px - entry) * pos
                out_risk[ntr] = risk
                out_eb[ntr] = (k - fillbar)
                out_dir[ntr] = pos
                out_reason[ntr] = rsn
                ntr += 1; pos = 0
        # pending limit
        if pend != 0 and pos == 0:
            if k > pendExp:
                pend = 0
            else:
                filled = False; fp = 0.0
                if pendDir == 1 and l[k] <= pendLim:
                    fp = pendLim if o[k] >= pendLim else o[k]; filled = True
                elif pendDir == -1 and h[k] >= pendLim:
                    fp = pendLim if o[k] <= pendLim else o[k]; filled = True
                if filled:
                    entry = fp; stop = pendStop; risk = pendRisk; tgt = pendTgt
                    pos = pendDir; fillbar = k; pend = 0
        # signals
        if pos == 0 and pend == 0 and allow[k] and k + 1 < n and not np.isnan(atr[k]):
            if dEndAgo <= CISD_MAX_LAG and (not sweep_req or (0 <= (k - swpBarL) <= CISD_MAX_LAG)):
                trig = False
                if cisd_mode == 0 and not np.isnan(dlastH) and c[k] > dlastH:
                    trig = True
                elif cisd_mode == 1 and not np.isnan(lastSwHi) and c[k] > lastSwHi:
                    trig = True
                elif cisd_mode == 2 and not np.isnan(dstartO) and c[k] > dstartO:
                    trig = True
                elif cisd_mode == 3 and (k - swpBarL) == 0:
                    trig = True
                if trig and not np.isnan(swpExtL):
                    st = swpExtL - 1.0
                    if entry_mode == 0:
                        en = o[k + 1]; rk = en - st
                        if MIN_RISK <= rk <= MAX_RISK:
                            tg = pool_or_fixed(1, en, rk, swH, swHn, pdh[k], shi[k], target_mode)
                            entry = en; stop = st; risk = rk; tgt = tg
                            pos = 1; fillbar = k + 1
                    else:
                        leg = c[k] - swpExtL
                        if leg > MIN_RISK:
                            lim = c[k] - 0.5 * leg; rk = lim - st
                            if MIN_RISK <= rk <= MAX_RISK:
                                tg = pool_or_fixed(1, lim, rk, swH, swHn, pdh[k], shi[k], target_mode)
                                pend = 1; pendLim = lim; pendStop = st; pendRisk = rk
                                pendDir = 1; pendTgt = tg; pendExp = k + LIMIT_WAIT
            if pos == 0 and pend == 0 and uEndAgo <= CISD_MAX_LAG and (not sweep_req or (0 <= (k - swpBarS) <= CISD_MAX_LAG)):
                trig = False
                if cisd_mode == 0 and not np.isnan(ulastL) and c[k] < ulastL:
                    trig = True
                elif cisd_mode == 1 and not np.isnan(lastSwLo) and c[k] < lastSwLo:
                    trig = True
                elif cisd_mode == 2 and not np.isnan(ustartO) and c[k] < ustartO:
                    trig = True
                elif cisd_mode == 3 and (k - swpBarS) == 0:
                    trig = True
                if trig and not np.isnan(swpExtS):
                    st = swpExtS + 1.0
                    if entry_mode == 0:
                        en = o[k + 1]; rk = st - en
                        if MIN_RISK <= rk <= MAX_RISK:
                            tg = pool_or_fixed(-1, en, rk, swL, swLn, pdl[k], np.nan, target_mode)
                            entry = en; stop = st; risk = rk; tgt = tg
                            pos = -1; fillbar = k + 1
                    else:
                        leg = swpExtS - c[k]
                        if leg > MIN_RISK:
                            lim = c[k] + 0.5 * leg; rk = st - lim
                            if MIN_RISK <= rk <= MAX_RISK:
                                tg = pool_or_fixed(-1, lim, rk, swL, swLn, pdl[k], np.nan, target_mode)
                                pend = 1; pendLim = lim; pendStop = st; pendRisk = rk
                                pendDir = -1; pendTgt = tg; pendExp = k + LIMIT_WAIT
        # sequences with bar k
        if c[k] < o[k]:
            if dlen == 0:
                dstartO = o[k]
            dlen += 1; dlastH = h[k]; dEndAgo = 0
        else:
            dEndAgo = 0 if dlen > 0 else dEndAgo + 1
            dlen = 0
        if c[k] > o[k]:
            if ulen == 0:
                ustartO = o[k]
            ulen += 1; ulastL = l[k]; uEndAgo = 0
        else:
            uEndAgo = 0 if ulen > 0 else uEndAgo + 1
            ulen = 0
    return ntr


@numba.njit
def run_placebo(o, h, l, c, atr, allow, dayend, pick, out_gross, out_risk):
    n = len(o); ntr = 0; pos = 0
    entry = 0.0; stop = 0.0; tgt = 0.0; risk = 1.0; fillbar = -1
    for k in range(n):
        if pos != 0:
            done = False; px = np.nan
            if dayend[k]:
                px = c[k]; done = True
            elif (k - fillbar) >= MAX_HOLD:
                px = c[k]; done = True
            else:
                if pos == 1:
                    if o[k] <= stop: px = o[k]; done = True
                    elif l[k] <= stop: px = stop; done = True
                    elif k > fillbar and h[k] >= tgt: px = tgt; done = True
                else:
                    if o[k] >= stop: px = o[k]; done = True
                    elif h[k] >= stop: px = stop; done = True
                    elif k > fillbar and l[k] <= tgt: px = tgt; done = True
            if done:
                out_gross[ntr] = (px - entry) * pos
                out_risk[ntr] = risk; ntr += 1; pos = 0
        elif pick[k] and allow[k] and k + 1 < n and not np.isnan(atr[k]) and atr[k] > 0:
            dr = 1 if (k % 2 == 0) else -1
            en = o[k + 1]; rk = atr[k]
            if MIN_RISK <= rk <= MAX_RISK:
                entry = en; risk = rk
                stop = en - dr * rk; tgt = en + dr * 2.0 * rk
                pos = dr; fillbar = k + 1
    return ntr


def summarize(gross, risk, eb, dr, days, reason=None, costs=(0.5, 1.0, 2.0)):
    n = len(gross)
    if n == 0:
        return dict(n=0, win=0, avgR=0, pf=0, t=0, rmo=0, totR=0,
                    sameBarTgt=0, costSens={str(c): 0 for c in costs},
                    longR=0, shortR=0, nL=0, nS=0)
    r1 = (gross - 1.0) / risk
    w = float((r1 > 0).mean()); avg = float(r1.mean())
    gp = r1[r1 > 0].sum(); gl = -r1[r1 < 0].sum()
    pf = float(gp / gl) if gl > 0 else 99.0
    sd = r1.std(ddof=1) if n > 1 else 0.0
    t = float(avg / (sd / math.sqrt(n))) if sd > 0 else 0.0
    cs = {str(cc): round(float(np.mean((gross - cc) / risk)), 3) for cc in costs}
    m = np.asarray(dr)
    lR = round(float(r1[m == 1].mean()) if (m == 1).any() else 0, 3)
    sR = round(float(r1[m == -1].mean()) if (m == -1).any() else 0, 3)
    return dict(n=n, win=round(w, 3), avgR=round(avg, 3), pf=round(pf, 2),
                t=round(t, 2), rmo=round(float(r1.sum() / (days / 21.0)), 2),
                totR=round(float(r1.sum()), 1),
                sameBarTgt=round(float(((np.asarray(eb) == 0) & (np.asarray(reason) == 2)).mean()), 4) if reason is not None else 0.0,
                sameBarExit=round(float((np.asarray(eb) == 0).mean()), 4),
                sameBarStop=round(float(((np.asarray(eb) == 0) & (np.asarray(reason) == 1)).mean()), 4) if reason is not None else 0.0,
                costSens=cs, longR=lR, shortR=sR,
                nL=int((m == 1).sum()), nS=int((m == -1).sum()))


def run_all(d, session, sweep_req, cisd_mode, entry_mode, target_mode):
    n = d["n"]
    allow = d["allowR"] if session == "rth" else d["allowA"]
    de = d["deR"] if session == "rth" else d["deA"]
    og = np.full(n, np.nan); rk = np.full(n, np.nan)
    eb = np.full(n, -1); dr = np.full(n, 0); rs = np.full(n, 0)
    ntr = run_cfg(d["o"], d["h"], d["l"], d["c"], d["atr"], d["pdh"], d["pdl"],
                  d["shi"], d["slop"], allow, de, sweep_req, cisd_mode,
                  entry_mode, target_mode, og, rk, eb, dr, rs)
    return summarize(og[:ntr], rk[:ntr], eb[:ntr], dr[:ntr], d["days"], rs[:ntr])


CFGS = {
    "A-pool":  dict(sweep_req=True, cisd_mode=0, entry_mode=0, target_mode=0),
    "A-2R":    dict(sweep_req=True, cisd_mode=0, entry_mode=0, target_mode=1),
    "A-3R":    dict(sweep_req=True, cisd_mode=0, entry_mode=0, target_mode=2),
    "B-pool":  dict(sweep_req=True, cisd_mode=1, entry_mode=0, target_mode=0),
    "B-2R":    dict(sweep_req=True, cisd_mode=1, entry_mode=0, target_mode=1),
    "B-3R":    dict(sweep_req=True, cisd_mode=1, entry_mode=0, target_mode=2),
    "C-pool":  dict(sweep_req=True, cisd_mode=2, entry_mode=0, target_mode=0),
    "C-2R":    dict(sweep_req=True, cisd_mode=2, entry_mode=0, target_mode=1),
    "C-3R":    dict(sweep_req=True, cisd_mode=2, entry_mode=0, target_mode=2),
    "G-like":  dict(sweep_req=True, cisd_mode=3, entry_mode=0, target_mode=2),
    "G-pool":  dict(sweep_req=True, cisd_mode=3, entry_mode=0, target_mode=0),
    "noSweep-A-pool": dict(sweep_req=False, cisd_mode=0, entry_mode=0, target_mode=0),
    "noSweep-A-2R":  dict(sweep_req=False, cisd_mode=0, entry_mode=0, target_mode=1),
}
TFS = [1, 3, 5, 15, 60]


def main():
    import time
    t0 = time.time()
    res = {"meta": {"bid_caveat": "BID side; live ASK fills cost longs extra spread; +0.5pt sens reported"},
           "IS": {}, "OOS": {}, "holdout": {}, "placebo": {}, "limit": {}, "allhours": {}}
    data = {}
    for tag, p in (("IS", IS), ("OOS", OOS)):
        data[tag] = {}
        for tf in TFS:
            data[tag][tf] = load_tf(p, tf)
            print(f"load {tag} {tf}m {time.time()-t0:.0f}s n={data[tag][tf]['n']}", flush=True)
    # warmup compile on small slice
    d0 = data["IS"][60]
    run_all(d0, "rth", True, 0, 0, 0)
    print(f"compiled {time.time()-t0:.0f}s", flush=True)
    for tag in ("IS", "OOS"):
        for tf in TFS:
            d = data[tag][tf]
            res[tag][str(tf)] = {}
            for name, kw in CFGS.items():
                res[tag][str(tf)][name] = run_all(d, "rth", **kw)
            n = d["n"]; allow = d["allowR"]
            rng = np.random.default_rng(7)
            f = res[tag][str(tf)]["A-pool"]["n"] / max(1, int(allow.sum()))
            pick = (rng.random(n) < min(0.5, f)) & allow
            og = np.full(n, np.nan); rk = np.full(n, np.nan)
            n2 = run_placebo(d["o"], d["h"], d["l"], d["c"], d["atr"], allow,
                             d["deR"], pick, og, rk)
            eb = np.full(n2, 9); dr = np.full(n2, 0)
            s = summarize(og[:n2], rk[:n2], eb, dr, d["days"])
            res["placebo"].setdefault(tag, {})[str(tf)] = s
            print(f"{tag} {tf}m done {time.time()-t0:.0f}s", flush=True)
            with open("/tmp/opencode/agent_BC_result.json", "w") as fo:
                json.dump(res, fo, indent=1)
    av = {k: res["IS"]["5"][f"{k}-pool"]["avgR"] for k in "ABC"}
    best = max(av, key=av.get); bm = {"A": 0, "B": 1, "C": 2}[best]
    res["meta"]["bestCISD_IS5m"] = best
    for tag in ("IS", "OOS"):
        d = data[tag][5]
        for nm, tm in (("lim50-pool", 0), ("lim50-2R", 1)):
            res["limit"].setdefault(tag, {})[nm] = run_all(d, "rth", True, bm, 1, tm)
        for nm, kw in (("best-pool", dict(sweep_req=True, cisd_mode=bm, entry_mode=0, target_mode=0)),
                       ("best-3R", dict(sweep_req=True, cisd_mode=bm, entry_mode=0, target_mode=2))):
            res["allhours"].setdefault(tag, {})[nm] = run_all(d, "all", **kw)
    dh = load_tf(HOLD, 5)
    for nm, kw in (("best-pool", dict(sweep_req=True, cisd_mode=bm, entry_mode=0, target_mode=0)),
                   ("best-3R", dict(sweep_req=True, cisd_mode=bm, entry_mode=0, target_mode=2)),
                   ("G-like", dict(sweep_req=True, cisd_mode=3, entry_mode=0, target_mode=2)),
                   ("G-pool", dict(sweep_req=True, cisd_mode=3, entry_mode=0, target_mode=0))):
        res["holdout"][nm] = run_all(dh, "rth", **kw)
    with open("/tmp/opencode/agent_BC_result.json", "w") as fo:
        json.dump(res, fo, indent=1)
    summ = {t: {tf: {k: v["avgR"] for k, v in res[t][tf].items()} for tf in res[t]} for t in ("IS", "OOS")}
    print("BEST:", best, av)
    print(json.dumps(summ, indent=1))
    print(f"total {time.time()-t0:.0f}s", flush=True)


if __name__ == "__main__":
    main()
