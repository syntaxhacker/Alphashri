"""Agent BG: CAUSAL context grid for the BE definition-A setup (CISD+LRLR).

STARTS FROM /tmp/opencode/agent_BF_catalog.csv (42,029 instances with
date/time_et/direction/tf/risk_pts/R_net/reason) and joins extra context
features from the raw data AT SIGNAL TIME (cisd bar; never the entry bar or
later -- no look-ahead).

Feature families (all causal at the signal bar `sig`):
 1. time30: entry ET floored to 30-min; session: preNY 08:00-09:29 /
    NYAM 09:30-11:59 / midday 12:00-13:59 / PM 14:00-15:59 / late >=16:00 /
    overnight+London <08:00 (RTH entries dominate; others reported, n~0).
 2. dow (Mon..Sun); firstHour = entry <= 10:29 vs later.
 3. volRegime: prev-day RTH daily-ATR(14, Wilder) percentile vs its own prior
    60 daily values (causal: uses only days before today). low<33 / mid / high>66.
 4. trend: prevRthDir (up/down/flat); gap (today RTH open vs prev RTH close,
    in prevATR units: >+0.25 up / <-0.25 down / else flat); dayPos =
    (entry-dayLowSoFar)/(dayHighSoFar-dayLowSoFar) discount<.33/mid/premium>.66
    (full-ET-day so far, bars <= sig); priorDayPos same vs prev RTH range.
 5. sweep geometry: depthAtr=|ref-extreme|/atr_sig (exact, catalog+atr);
    newLows + sweepDur: RECONSTRUCTED approx (catalog lacks the sweep-bar
    index): walk back <=20 bars from completion while bars fire-or-extend
    (fire = BE 3-bar min pierces ref by 0.25*atr and reclaims; document approx);
    tookPDL / tookSess: extreme beyond pdl[sig] / running-low[sig] by
    0.25*atr (level-at-signal approx); refIsSwing: ref matches neither pdl nor
    running-low within 0.5*atr (then the swept ref was the fractal swing).
 6. CISD strength: clearAtr=|cisdClose-cisdLevel|/atr_sig (cisdClose from
    data); lagBars = cisdIdx-compIdx; body = |c-o|/(h-l) of the CISD bar.
 7. target geometry: targetR=|target-entry|/risk (exact, catalog);
    distATR=|target-entry|/atr_sig; poolType (LONG: |target-pdh|<.25atr -> PDH,
    elif |target-shi|<.25atr -> sessH, else swing; SHORT mirrored with
    pdl/running-low); resistCnt = confirmed (b+2<=sig) L=2 fractal swings with
    level strictly between entry and pool, last ~3 days; dayHiDist =
    (soFarHigh-entry)/atr (LONG) or (entry-soFarLow)/atr (SHORT).
 8. direction LONG/SHORT.

Periods by date (files abut: old ends 2024-07-01 00:00Z = 06-30 20:00 ET, so
old has no 07-01 RTH; H2 covers 06-30..12-31; new covers >= 2025-01-01):
  OOS = date < 2024-07-01; HOLDOUT = 2024-07-01..2024-12-31; IS = >= 2025-01-01.
Exact-duplicate rows (overlap day) are dropped once and counted.

Stats per bucket per period: n, win, avgR, pf, t (R_net, 1pt cost in catalog).
Then: rank buckets by marginal avgR; test best 2-3 combos (top distinct-dim
buckets by worst-period avgR); robustness (+-1 boundary, drop-best-month);
same-frequency random-entry placebo in the best scope; verdict.
"""
import json
import math
import time

import numba
import numpy as np
import pandas as pd

T0 = time.time()
CAT = "/tmp/opencode/agent_BF_catalog.csv"
FILES = {
    "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl",
    "HOLD": "/tmp/opencode/duka_nq_2024H2.pkl",
    "IS": "/tmp/opencode/duka_nq_1m.pkl",
}
TFS = [1, 3, 5, 15, 60]
OUT_JSON = "/tmp/opencode/agent_BG_result.json"
ATR_N = 14
DAILY_ATR_N = 14
REG_WIN = 60


def wilder_atr(h, l, c, n=14):
    tr = np.maximum(h - l, np.maximum(np.abs(h - np.roll(c, 1)),
                                     np.abs(l - np.roll(c, 1))))
    tr[0] = h[0] - l[0]
    atr = np.full(len(h), np.nan)
    if len(h) >= n:
        atr[n - 1] = tr[:n].mean()
        for i in range(n, len(h)):
            atr[i] = (atr[i - 1] * (n - 1) + tr[i]) / n
    return atr


def load_frame(path, minutes):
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
    atr = wilder_atr(h, l, c)
    hhmm = (ny.hour * 60 + ny.minute).to_numpy()
    dates = np.array([t.date() for t in ny])
    day, _ = pd.factorize(dates)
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
    hi_incl = dfd.groupby("day")["h"].cummax().to_numpy()
    lo_incl = dfd.groupby("day")["l"].cummin().to_numpy()
    # L=2 fractal swings (BE definition: b=k-2 max/min over [k-4..k]);
    # swing at b confirmed once bar b+2 prints. >= replicates BE tie handling.
    swH = np.zeros(n, bool)
    swL = np.zeros(n, bool)
    if n >= 5:
        from numpy.lib.stride_tricks import sliding_window_view as swv
            # noqa (kept local to avoid circulars)
        W = swv(h, 5)
        swH[2:n - 2] = h[2:n - 2] >= W.max(axis=1)
        Wl = swv(l, 5)
        swL[2:n - 2] = l[2:n - 2] <= Wl.min(axis=1)
    tstr = np.array([f"{t.hour:02d}:{t.minute:02d}" for t in ny])
    dstr = np.array([str(d) for d in dates])
    dow = np.array([t.weekday() for t in ny])
    key = np.array([d + "|" + t for d, t in zip(dstr, tstr)])
    idx = {k: i for i, k in enumerate(key)}
    return dict(o=o, h=h, l=l, c=c, atr=atr, pdh=pdh, pdl=pdl, shi=shi,
                ship=ship, slop=slop, hi_incl=hi_incl, lo_incl=lo_incl,
                swH=swH, swL=swL, hhmm=hhmm, dstr=dstr, tstr=tstr, dow=dow,
                idx=idx, n=n)


def build_daily(target_dates):
    """RTH-daily table (from 1m, all files, date-deduped) + daily ATR +
    regime percentile. Causal lookups only (shifted)."""
    rows = {}
    for tag, path in FILES.items():
        df = pd.read_pickle(path)
        ny = df.index.tz_convert("America/New_York")
        hhmm = ny.hour * 60 + ny.minute
        rth = df[(hhmm >= 570) & (hhmm <= 930)].copy()
        rth.index = ny[(hhmm >= 570) & (hhmm <= 930)]
        for d, sub in rth.groupby(rth.index.date):
            ds = str(d)
            if ds in rows:
                continue
            rows[ds] = (sub["open"].iloc[0], sub["high"].max(),
                        sub["low"].min(), sub["close"].iloc[-1])
    dates = sorted(rows)
    O = np.array([rows[d][0] for d in dates])
    H = np.array([rows[d][1] for d in dates])
    L = np.array([rows[d][2] for d in dates])
    C = np.array([rows[d][3] for d in dates])
    datr = wilder_atr(H, L, C, DAILY_ATR_N)
    pos = {d: i for i, d in enumerate(dates)}
    return dict(dates=dates, pos=pos, O=O, H=H, L=L, C=C, datr=datr)


def stats(R):
    R = np.asarray(R, float)
    n = len(R)
    if n == 0:
        return dict(n=0, win=0.0, avgR=0.0, pf=0.0, t=0.0, totR=0.0)
    w = float((R > 0).mean())
    avg = float(R.mean())
    gp = R[R > 0].sum()
    gl = -R[R < 0].sum()
    pf = float(gp / gl) if gl > 0 else 99.0
    sd = float(R.std(ddof=1)) if n > 1 else 0.0
    t = float(avg / (sd / math.sqrt(n))) if sd > 0 else 0.0
    return dict(n=n, win=round(w, 3), avgR=round(avg, 3), pf=round(pf, 2),
                t=round(t, 2), totR=round(float(R.sum()), 1))


def session_of(hhmm):
    if hhmm < 800:
        return "london"
    if hhmm < 930:
        return "preNY"
    if hhmm < 1200:
        return "NYAM"
    if hhmm < 1400:
        return "midday"
    if hhmm < 1600:
        return "PM"
    return "late"


def main():
    cat = pd.read_csv(CAT)
    n0 = len(cat)
    dedup = cat.drop_duplicates(
        subset=["date", "time_et", "direction", "tf", "entry", "stop",
                "target"])
    ndup = n0 - len(dedup)
    cat = dedup.reset_index(drop=True)

    def period_of(d):
        if d >= "2025-01-01":
            return "IS"
        if d >= "2024-07-01":
            return "HOLD"
        return "OOS"

    cat["period"] = cat["date"].astype(str).map(period_of)
    print(f"catalog {n0}, dupes dropped {ndup}, kept {len(cat)}", flush=True)
    print(cat["period"].value_counts().to_dict(), flush=True)

    daily = build_daily(None)
    dpos, dO, dH, dL, dC, dA = (daily["pos"], daily["O"], daily["H"],
                                daily["L"], daily["C"], daily["datr"])

    frames = {}
    feat = {c: [] for c in ["time30", "session", "dow", "firstHour",
                            "volRegime", "prevDir", "gap", "dayPos",
                            "priorDayPos", "depthAtr", "newLows", "sweepDur",
                            "tookPDL", "tookSess", "refIsSwing", "clearAtr",
                            "lagBars", "body", "targetR", "distATR",
                            "poolType", "resistCnt", "dayHiDist", "direction"]}
    Rnet, PER, TFv, DATES = [], [], [], []
    nskip = 0
    for (fkey, tf), sub in cat.groupby(
            [cat["date"].astype(str).map(
                lambda d: "IS" if d >= "2025-01-01"
                else ("HOLD" if d >= "2024-07-01" else "OOS")),
             "tf"]):
        fkey = ("IS" if fkey == "IS" else ("HOLD" if fkey == "HOLD" else "OOS"))
        fk = (fkey, int(tf))
        if fk not in frames:
            frames[fk] = load_frame(FILES[fkey], int(tf))
            print(f"loaded {fkey} {tf}m n={frames[fk]['n']} {time.time()-T0:.0f}s",
                  flush=True)
        F = frames[fk]
        o, h, l, c, atr = F["o"], F["h"], F["l"], F["c"], F["atr"]
        win3 = int(3 * 390 / int(tf)) if int(tf) < 60 else 20
        for row in sub.itertuples():
            cisd = F["idx"].get(f"{row.date}|{row.cisd_time}")
            if cisd is None:
                nskip += 1
                continue
            a = atr[cisd]
            if not np.isfinite(a) or a <= 0:
                nskip += 1
                continue
            dr = 1 if row.direction == "LONG" else -1
            entry, stop, tgt = row.entry, row.stop, row.target
            risk = row.risk_pts
            # --- time ---
            hh = int(row.time_et[:2])
            mm = int(row.time_et[3:5])
            b30 = f"{hh:02d}:{30 if mm >= 30 else 0:02d}"
            feat["time30"].append(b30)
            feat["session"].append(session_of(hh * 100 + mm))
            feat["dow"].append(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat",
                                "Sun"][F["dow"][cisd]])
            feat["firstHour"].append("1stHr" if (hh * 60 + mm) <= 629
                                     else "later")
            # --- daily context (causal: prev day and earlier only) ---
            di = dpos.get(str(row.date), None)
            if di is None or di < 1 or not np.isfinite(dA[di - 1]):
                feat["volRegime"].append("unknown")
                feat["prevDir"].append("unknown")
                feat["gap"].append("unknown")
                feat["priorDayPos"].append("unknown")
            else:
                hist = dA[max(0, di - REG_WIN):di]
                hist = hist[np.isfinite(hist)]
                if len(hist) >= 20:
                    pct = float((hist < dA[di - 1]).mean())
                    feat["volRegime"].append(
                        "low" if pct < 1 / 3 else ("high" if pct > 2 / 3
                                                  else "mid"))
                else:
                    feat["volRegime"].append("unknown")
                rng = dH[di - 1] - dL[di - 1]
                body = dC[di - 1] - dO[di - 1]
                if rng > 0 and abs(body) < 0.05 * dA[di - 1]:
                    feat["prevDir"].append("flat")
                else:
                    feat["prevDir"].append("up" if body > 0 else "down")
                if np.isfinite(dA[di - 1]) and dA[di - 1] > 0 and di < len(dO):
                    gap = (dO[di] - dC[di - 1]) / dA[di - 1]
                    feat["gap"].append("up" if gap > 0.25 else
                                       ("down" if gap < -0.25 else "flat"))
                else:
                    feat["gap"].append("unknown")
                prng = dH[di - 1] - dL[di - 1]
                if prng > 0:
                    pp = (entry - dL[di - 1]) / prng
                    feat["priorDayPos"].append(
                        "discount" if pp < 1 / 3 else ("premium" if pp > 2 / 3
                                                      else "mid"))
                else:
                    feat["priorDayPos"].append("unknown")
            # --- day position so far (bars <= sig, full ET day) ---
            dhi, dlo = F["hi_incl"][cisd], F["lo_incl"][cisd]
            if dhi > dlo:
                dp = (entry - dlo) / (dhi - dlo)
                feat["dayPos"].append("discount" if dp < 1 / 3 else
                                      ("premium" if dp > 2 / 3 else "mid"))
            else:
                feat["dayPos"].append("mid")
            # --- sweep geometry ---
            ref, ext = row.sweep_ref_level, row.sweep_extreme
            depth = abs(ref - ext) / a
            feat["depthAtr"].append(depth)
            dsp = 0.25 * a

            def fire(b):
                if b < 2 or b >= F["n"]:
                    return False
                if dr == 1:
                    mn = min(l[b - 2], l[b - 1], l[b])
                    return (mn < ref - dsp) and (c[b] > ref)
                mx = max(h[b - 2], h[b - 1], h[b])
                return (mx > ref + dsp) and (c[b] < ref)

            comp = F["idx"].get(f"{row.date}|{row.completion_time}", cisd)
            s = comp
            run_ext = l[comp] if dr == 1 else h[comp]
            nl = 0
            for b in range(comp - 1, max(-1, comp - 20) - 1, -1):
                if b < 0:
                    break
                f = fire(b)
                if dr == 1:
                    is_new = l[b] < run_ext - 1e-9
                    extends = l[b] <= run_ext + 0.5
                else:
                    is_new = h[b] > run_ext + 1e-9
                    extends = h[b] >= run_ext - 0.5
                if f or extends:
                    if is_new:
                        run_ext = l[b] if dr == 1 else h[b]
                        if b < comp:
                            nl += 1
                    s = b
                else:
                    break
            feat["newLows"].append(nl)
            feat["sweepDur"].append(comp - s)
            if dr == 1:
                pdlv = F["pdl"][cisd]
                sess = F["slop"][cisd]
                if not np.isfinite(sess):
                    sess = l[cisd]
                feat["tookPDL"].append("Y" if np.isfinite(pdlv) and
                                       ext < pdlv - dsp else "N")
                feat["tookSess"].append("Y" if ext < sess - dsp else "N")
                is_pdl = np.isfinite(pdlv) and abs(ref - pdlv) < 0.5 * a
                is_sess = abs(ref - sess) < 0.5 * a
            else:
                pdhv = F["pdh"][cisd]
                sess = F["ship"][cisd]
                if not np.isfinite(sess):
                    sess = h[cisd]
                feat["tookPDL"].append("Y" if np.isfinite(pdhv) and
                                       ext > pdhv + dsp else "N")
                feat["tookSess"].append("Y" if ext > sess + dsp else "N")
                is_pdl = np.isfinite(pdhv) and abs(ref - pdhv) < 0.5 * a
                is_sess = abs(ref - sess) < 0.5 * a
            feat["refIsSwing"].append("N" if (is_pdl or is_sess) else "Y")
            # --- CISD strength ---
            lvl = row.cisd_level
            feat["clearAtr"].append(abs(c[cisd] - lvl) / a)
            feat["lagBars"].append(cisd - comp)
            br = h[cisd] - l[cisd]
            feat["body"].append(abs(c[cisd] - o[cisd]) / br if br > 0 else 1.0)
            # --- target geometry ---
            feat["targetR"].append(abs(tgt - entry) / risk if risk > 0
                                   else np.nan)
            feat["distATR"].append(abs(tgt - entry) / a)
            tol = 0.25 * a
            if dr == 1:
                pdhv = F["pdh"][cisd]
                shv = F["shi"][cisd]
                if np.isfinite(pdhv) and abs(tgt - pdhv) < tol:
                    feat["poolType"].append("PDH")
                elif np.isfinite(shv) and abs(tgt - shv) < tol:
                    feat["poolType"].append("sessH")
                else:
                    feat["poolType"].append("swing")
                feat["dayHiDist"].append((dhi - entry) / a)
                sw = F["swH"]
                lo_b, hi_b = entry, tgt
            else:
                pdlv = F["pdl"][cisd]
                slv = F["slop"][cisd]
                if not np.isfinite(slv):
                    slv = l[cisd]
                if np.isfinite(pdlv) and abs(tgt - pdlv) < tol:
                    feat["poolType"].append("PDL")
                elif np.isfinite(slv) and abs(tgt - slv) < tol:
                    feat["poolType"].append("sessL")
                else:
                    feat["poolType"].append("swing")
                feat["dayHiDist"].append((entry - dlo) / a)
                sw = F["swL"]
                lo_b, hi_b = tgt, entry
            swidx = np.flatnonzero(sw)
            lo_i = max(0, cisd - win3)
            li = np.searchsorted(swidx, lo_i)
            ri = np.searchsorted(swidx, cisd - 1)
            cnt = 0
            lv = F["h"] if dr == 1 else F["l"]
            for q in swidx[li:ri]:
                v = lv[q]
                if lo_b < v < hi_b:
                    cnt += 1
            feat["resistCnt"].append(cnt)
            feat["direction"].append(row.direction)
            Rnet.append(row.R_net)
            PER.append(row.period)
            TFv.append(int(tf))
            DATES.append(str(row.date))
    print(f"joined {len(Rnet)}, skipped {nskip}", flush=True)
    F_ = pd.DataFrame(feat)
    F_["R"] = np.array(Rnet)
    F_["period"] = PER
    F_["tf"] = TFv

    # ---------- bucket engine ----------
    def bstat(df):
        out = {}
        for p in ("IS", "OOS", "HOLD"):
            out[p] = stats(df.loc[df["period"] == p, "R"].to_numpy())
        out["ALL"] = stats(df["R"].to_numpy())
        return out

    BINNERS = {
        "time30": lambda s: s, "session": lambda s: s, "dow": lambda s: s,
        "firstHour": lambda s: s, "volRegime": lambda s: s,
        "prevDir": lambda s: s, "gap": lambda s: s, "dayPos": lambda s: s,
        "priorDayPos": lambda s: s, "tookPDL": lambda s: s,
        "tookSess": lambda s: s, "refIsSwing": lambda s: s,
        "poolType": lambda s: s, "direction": lambda s: s,
        "depthAtr": lambda s: pd.cut(s, [-1e9, 0.5, 1.0, 2.0, 1e9],
                                     labels=["<0.5", "0.5-1", "1-2", ">2"]),
        "newLows": lambda s: pd.cut(s, [-1, 0, 1, 2, 1e9],
                                    labels=["0", "1", "2", "3+"]),
        "sweepDur": lambda s: pd.cut(s, [-1, 1, 3, 6, 1e9],
                                     labels=["0-1", "2-3", "4-6", ">6"]),
        "clearAtr": lambda s: pd.cut(s, [-1e9, 0.15, 0.3, 0.6, 1e9],
                                     labels=["<0.15", "0.15-0.3", "0.3-0.6",
                                             ">0.6"]),
        "lagBars": lambda s: pd.cut(s, [-1e9, 0, 1, 2, 1e9],
                                    labels=["0", "1", "2", "3+"]),
        "body": lambda s: pd.cut(s, [-1e9, 0.33, 0.66, 1e9 + 1],
                                 labels=["small", "mid", "big"]),
        "targetR": lambda s: pd.cut(s, [-1e9, 2.0, 3.0, 1e9],
                                    labels=["<2", "2-3", ">3"]),
        "distATR": lambda s: pd.cut(s, [-1e9, 1.0, 2.0, 1e9],
                                    labels=["<1", "1-2", ">2"]),
        "resistCnt": lambda s: pd.cut(s, [-1, 0, 1, 2, 1e9],
                                      labels=["0", "1", "2", "3+"]),
        "dayHiDist": lambda s: pd.cut(s, [-1e9, 0.0, 1.0, 1e9],
                                        labels=["neg", "0-1", ">1"]),
    }
    Q = {}
    for dim, fn in BINNERS.items():
        b = fn(F_[dim])
        F_["__b"] = b.astype(str)
        for name, sub in F_.groupby("__b", observed=True):
            if name in ("nan", "None"):
                continue
            Q[f"{dim}={name}"] = bstat(sub)
    F_.drop(columns=["__b"], inplace=True)
    nbuckets = len(Q)
    print(f"{nbuckets} buckets", flush=True)

    # ---------- rank by marginal avgR ----------
    rank = sorted(Q.items(), key=lambda kv: kv[1]["ALL"]["avgR"],
                  reverse=True)
    ranked = [{"bucket": k, **{p: v[p] for p in ("IS", "OOS", "HOLD")},
               "ALL_n": v["ALL"]["n"], "ALL_avgR": v["ALL"]["avgR"]}
              for k, v in rank]

    # ---------- combo candidates: positive in ALL THREE, ranked by worst-3 --
    def min3(v):
        return min(v["IS"]["avgR"], v["OOS"]["avgR"], v["HOLD"]["avgR"])

    cands = [(k, v) for k, v in Q.items()
             if v["IS"]["avgR"] > 0 and v["OOS"]["avgR"] > 0
             and v["HOLD"]["avgR"] > 0 and v["ALL"]["n"] >= 200
             and all(v[p]["n"] >= 30 for p in ("IS", "OOS", "HOLD"))]
    cands.sort(key=lambda kv: min3(kv[1]), reverse=True)
    # top distinct dims
    seen, top = set(), []
    for k, v in cands:
        d = k.split("=")[0]
        if d in seen:
            continue
        seen.add(d)
        top.append((k, v))
        if len(top) == 4:
            break

    def mask_for(bucket):
        d, name = bucket.split("=", 1)
        b = BINNERS[d](F_[d]).astype(str)
        return (b == name).to_numpy()

    combos = {}
    masks = {k: mask_for(k) for k, _ in top}
    for k, _ in top:
        combos[k] = bstat(F_[masks[k]])
    names = [k for k, _ in top]
    for i in range(len(names)):
        for j in range(i + 1, len(names)):
            key = names[i] + " & " + names[j]
            combos[key] = bstat(F_[masks[names[i]] & masks[names[j]]])
    if len(names) >= 3:
        key = " & ".join(names[:3])
        m = masks[names[0]] & masks[names[1]] & masks[names[2]]
        combos[key] = bstat(F_[m])

    # ---------- relaxed combos: top marginal buckets regardless of all3 ----
    # (shows whether ANY combination survives; expectation: they fail OOS/HOLD)
    # pool restricted to non-degenerate buckets (present in all 3 periods)
    rseen, rtop = set(), []
    for r in ranked:
        if r["IS"]["n"] == 0 or r["OOS"]["n"] == 0 or r["HOLD"]["n"] == 0:
            continue
        if r["ALL_n"] < 200:
            continue
        d = r["bucket"].split("=")[0]
        if d in rseen:
            continue
        rseen.add(d)
        rtop.append(r["bucket"])
        if len(rtop) == 6:
            break
    relaxed = {}
    rmasks = {k: mask_for(k) for k in rtop}
    for i in range(min(4, len(rtop))):
        for j in range(i + 1, min(4, len(rtop))):
            key = rtop[i] + " & " + rtop[j]
            relaxed[key] = bstat(F_[rmasks[rtop[i]] & rmasks[rtop[j]]])
    if len(rtop) >= 3:
        key = " & ".join(rtop[:3])
        m = rmasks[rtop[0]] & rmasks[rtop[1]] & rmasks[rtop[2]]
        relaxed[key] = bstat(F_[m])
    # near-miss: all3-positive at n>=50 (no per-period minimum)
    nearmiss = [(k, v) for k, v in Q.items()
                if v["IS"]["avgR"] > 0 and v["OOS"]["avgR"] > 0
                and v["HOLD"]["avgR"] > 0 and v["ALL"]["n"] >= 50]
    nearmiss.sort(key=lambda kv: min3(kv[1]), reverse=True)
    robust = {}
    F_["date"] = DATES
    F_["month"] = [d[:7] for d in DATES]
    NBR = {  # ordered bins for boundary-shift tests
        "depthAtr": ["<0.5", "0.5-1", "1-2", ">2"],
        "newLows": ["0", "1", "2", "3+"],
        "sweepDur": ["0-1", "2-3", "4-6", ">6"],
        "clearAtr": ["<0.15", "0.15-0.3", "0.3-0.6", ">0.6"],
        "lagBars": ["0", "1", "2", "3+"],
        "body": ["small", "mid", "big"],
        "targetR": ["<2", "2-3", ">3"],
        "distATR": ["<1", "1-2", ">2"],
        "resistCnt": ["0", "1", "2", "3+"],
        "dayHiDist": ["neg", "0-1", ">1"],
    }
    best_key = None
    if combos:
        best_key = max(combos, key=lambda k: (
            min(combos[k]["IS"]["avgR"], combos[k]["OOS"]["avgR"],
                combos[k]["HOLD"]["avgR"]),
            combos[k]["ALL"]["n"]))
        bm = np.ones(len(F_), bool)
        for part in best_key.split(" & "):
            bm &= mask_for(part)
        robust["best"] = best_key
        robust["stats"] = combos[best_key]
        # drop-best-month: month with max totR inside the scope
        mtot = F_.loc[bm].groupby("month")["R"].sum()
        if len(mtot):
            drop = str(mtot.idxmax())
            keep = bm & (F_["month"].to_numpy() != drop)
            robust["drop_best_month"] = {
                "dropped": drop, "month_totR": round(float(mtot.max()), 1),
                "n_months": int(len(mtot)), "stats": bstat(F_[keep])}
        # +-1 boundary: for each binned part, widen to each neighbor bin
        shifts = {}
        parts = best_key.split(" & ")
        for part in parts:
            d, name = part.split("=", 1)
            if d not in NBR or name not in NBR[d]:
                continue
            order = NBR[d]
            i = order.index(name)
            base = BINNERS[d](F_[d]).astype(str).to_numpy()
            others = [mask_for(p) for p in parts if p != part]
            for j in ([i - 1] if i > 0 else []) + (
                    [i + 1] if i < len(order) - 1 else []):
                m2 = ((base == name) | (base == order[j]))
                for o_ in others:
                    m2 &= o_
                shifts[f"{d}={name}|{order[j]}"] = bstat(F_[m2])
        robust["boundary_shifts"] = shifts
    # guided combos: post-hoc slices of the lone survivor (dayHiDist=0-1)
    # suggested by its profile (midday / higher-tf / SHORT lean). DATA-SNOOPED:
    # bar is all3 t>2, reported as exploratory, not confirmatory.
    guided = {}
    if best_key:
        b0m = np.ones(len(F_), bool)
        for part in best_key.split(" & "):
            b0m &= mask_for(part)
        extra = {
            "midday": (F_["session"] == "midday").to_numpy(),
            "tf5": (F_["tf"] == 5).to_numpy(),
            "tf15": (F_["tf"] == 15).to_numpy(),
            "SHORT": (F_["direction"] == "SHORT").to_numpy(),
            "PM": (F_["session"] == "PM").to_numpy(),
        }
        for ename, em in extra.items():
            guided[f"{best_key} & {ename}"] = bstat(F_[b0m & em])
        guided[f"{best_key} & tf5|15"] = bstat(
            F_[b0m & ((F_["tf"] == 5) | (F_["tf"] == 15)).to_numpy()])
    prof = {}
    if best_key:
        bm0 = np.ones(len(F_), bool)
        for part in best_key.split(" & "):
            bm0 &= mask_for(part)
        sub = F_[bm0]
        for dim in ("tf", "session", "direction", "time30"):
            g = sub.groupby(dim, observed=True)["R"].agg(["count", "mean"])
            prof[dim] = {str(k): {"n": int(v["count"]),
                                  "avgR": round(float(v["mean"]), 3)}
                         for k, v in g.iterrows()}
    res = {
        "meta": {
            "catalog": CAT, "kept": len(cat), "dupes_dropped": int(ndup),
            "skipped_no_signal_bar": int(nskip),
            "periods": {"OOS": "<2024-07-01", "HOLD": "2024-07-01..2024-12-31",
                        "IS": ">=2025-01-01"},
            "cost": "R_net 1pt (catalog)",
            "approx": ("sweepDur/newLows/took*/refIsSwing reconstructed "
                       "(catalog lacks sweep-bar index); took levels at "
                       "signal bar; pool tol 0.25atr; swings L=2 confirmed; "
                       "resist window ~3d"),
            "n_buckets": nbuckets,
        },
        "base": bstat(F_),
        "buckets": Q,
        "ranked_top20": ranked[:20],
        "ranked_bottom10": ranked[-10:],
        "all3_positive": [{"bucket": k, "min3": round(min3(v), 3),
                           "ALL_n": v["ALL"]["n"],
                           "IS": v["IS"], "OOS": v["OOS"], "HOLD": v["HOLD"]}
                          for k, v in cands[:20]],
        "combos": combos,
        "relaxed_combos": relaxed,
        "guided_combos": guided,
        "near_miss": [{"bucket": k, "min3": round(min3(v), 3),
                       "ALL_n": v["ALL"]["n"],
                       "IS": v["IS"], "OOS": v["OOS"], "HOLD": v["HOLD"]}
                      for k, v in nearmiss[:15]],
        "robust": robust,
        "best_key": best_key,
    }
    # placebo target: best combo if it exists, else top-ranked single bucket
    target_key = best_key or (ranked[0]["bucket"] if ranked else None)
    res["placebo"] = (placebo_in_scope(F_, frames, mask_for, BINNERS,
                                       target_key) if target_key
                      else {"note": "no target"})
    res["scope_profile"] = prof
    # verdict: all3 avgR>0 AND all3 t>2 AND ALL n>=500 AND survives
    # drop-best-month (still all3>0) AND beats placebo in every period
    v = res["combos"].get(best_key) if best_key else None
    plc = res["placebo"].get("by_period", {})
    dbm = res["robust"].get("drop_best_month", {}).get("stats")
    checks = {}
    if v:
        checks["all3_pos"] = all(v[p]["avgR"] > 0 for p in ("IS", "OOS",
                                                            "HOLD"))
        checks["all3_t2"] = all(v[p]["t"] > 2 for p in ("IS", "OOS", "HOLD"))
        checks["n_ok"] = v["ALL"]["n"] >= 500
        checks["drop_month_ok"] = bool(
            dbm and all(dbm[p]["avgR"] > 0 for p in ("IS", "OOS", "HOLD")))
        checks["beats_placebo"] = bool(
            plc and all(v[p]["avgR"] > plc[p]["avgR"]
                        for p in ("IS", "OOS", "HOLD")))
    res["verdict"] = ("PASS" if checks and all(checks.values()) else "FAILED")
    res["verdict_checks"] = checks
    with open(OUT_JSON, "w") as f:
        json.dump(res, f, indent=1, default=str)
    print("saved stage1; running placebo...", flush=True)
    return F_, res, frames


def placebo_in_scope(F_, frames, mask_for, BINNERS, target_key):
    """Same-frequency random-entry placebo inside target scope.

    Per (period, tf): rate = scopeN/eligibleRTHbars; direction mix + median
    targetR from the scope; honest engine (next-open, no fill-bar profit,
    gap stop at OPEN, stop-first, RTH flatten, 40-bar hold, 1pt cost).
    """
    bm = mask_for(target_key) if " & " not in target_key else None
    if bm is None:
        m = np.ones(len(F_), bool)
        for part in target_key.split(" & "):
            d, name = part.split("=", 1)
            m &= (BINNERS[d](F_[d]).astype(str).to_numpy() == name)
        bm = m
    scope = F_[bm]
    if len(scope) == 0:
        return {"target": target_key, "note": "empty scope"}
    p_long = float((scope["direction"] == "LONG").mean())
    tR = float(scope["targetR"].median())
    rng = np.random.default_rng(7)
    out = {"target": target_key, "scope_n": int(len(scope)),
           "p_long": round(p_long, 3), "tR": round(tR, 2), "by_period": {}}
    Rall = []
    for p in ("IS", "OOS", "HOLD"):
        Rp = []
        for tf in TFS:
            Fr = frames.get((p, tf))
            if Fr is None:
                continue
            sn = int(((scope["period"] == p) & (scope["tf"] == tf)).sum())
            allow = (Fr["hhmm"] >= 570) & (Fr["hhmm"] <= 930)
            elig = int(allow.sum())
            if elig == 0:
                continue
            rate = min(0.5, sn / elig)
            de = np.zeros(Fr["n"], bool)
            for d in np.unique(Fr["dstr"][allow]):
                ix = np.flatnonzero((Fr["dstr"] == d) & allow)
                de[ix[-1]] = True
            pick = (rng.random(Fr["n"]) < rate) & allow
            drs = np.where(rng.random(Fr["n"]) < p_long, 1, -1).astype(np.int64)
            og = np.full(Fr["n"], np.nan)
            rk = np.full(Fr["n"], np.nan)
            n2 = run_placebo_scope(Fr["o"], Fr["h"], Fr["l"], Fr["c"],
                                   Fr["atr"], allow, de, pick, drs, tR,
                                   og, rk)
            if n2:
                Rp.append((og[:n2] - 1.0) / rk[:n2])
        R = np.concatenate(Rp) if Rp else np.array([])
        out["by_period"][p] = stats(R)
        Rall.append(R)
    Rall = np.concatenate(Rall) if Rall else np.array([])
    out["ALL"] = stats(Rall)
    return out


@numba.njit
def run_placebo_scope(o, h, l, c, atr, allow, dayend, pick, drs, tR,
                      out_gross, out_risk):
    n = len(o)
    ntr = 0
    pos = 0
    entry = 0.0
    stop = 0.0
    tgt = 0.0
    risk = 1.0
    fill = -1
    for k in range(n):
        if pos != 0:
            done = False
            px = np.nan
            if dayend[k]:
                px = c[k]
                done = True
            elif (k - fill) >= 40:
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
                    elif k > fill and h[k] >= tgt:
                        px = tgt
                        done = True
                else:
                    if o[k] >= stop:
                        px = o[k]
                        done = True
                    elif h[k] >= stop:
                        px = stop
                        done = True
                    elif k > fill and l[k] <= tgt:
                        px = tgt
                        done = True
            if done:
                out_gross[ntr] = (px - entry) * pos
                out_risk[ntr] = risk
                ntr += 1
                pos = 0
        elif pick[k] and allow[k] and k + 1 < n and np.isfinite(atr[k]) \
                and atr[k] > 0:
            dr = drs[k]
            en = o[k + 1]
            rk = atr[k]
            if 2.0 <= rk <= 200.0:
                entry = en
                risk = rk
                stop = en - dr * rk
                tgt = en + dr * tR * rk
                pos = dr
                fill = k + 1
    return ntr


if __name__ == "__main__":
    F_, res, frames = main()
    print(json.dumps(res["base"], indent=1), flush=True)
    print("TOP buckets by ALL avgR:", flush=True)
    for r in res["ranked_top20"][:12]:
        print(f"  {r['bucket']}: ALL n={r['ALL_n']} avgR={r['ALL_avgR']} "
              f"IS={r['IS']['avgR']}/{r['IS']['n']} "
              f"OOS={r['OOS']['avgR']}/{r['OOS']['n']} "
              f"HOLD={r['HOLD']['avgR']}/{r['HOLD']['n']}", flush=True)
    print("all3-positive:", len(res["all3_positive"]), flush=True)
    for c_ in res["all3_positive"][:12]:
        print(f"  {c_['bucket']}: min3={c_['min3']} n={c_['ALL_n']}",
              flush=True)
    print("COMBOS:", flush=True)
    for k, v in res["combos"].items():
        print(f"  {k}: ALL n={v['ALL']['n']} avgR={v['ALL']['avgR']} "
              f"t={v['ALL']['t']} IS={v['IS']['avgR']}/{v['IS']['n']}/"
              f"t{v['IS']['t']} OOS={v['OOS']['avgR']}/{v['OOS']['n']}/"
              f"t{v['OOS']['t']} HOLD={v['HOLD']['avgR']}/{v['HOLD']['n']}/"
              f"t{v['HOLD']['t']}", flush=True)
    print("RELAXED:", flush=True)
    for k, v in res["relaxed_combos"].items():
        print(f"  {k}: ALL n={v['ALL']['n']} avgR={v['ALL']['avgR']} "
              f"IS={v['IS']['avgR']}/{v['IS']['n']} "
              f"OOS={v['OOS']['avgR']}/{v['OOS']['n']} "
              f"HOLD={v['HOLD']['avgR']}/{v['HOLD']['n']}", flush=True)
    print("GUIDED:", flush=True)
    for k, v in res["guided_combos"].items():
        print(f"  {k}: ALL n={v['ALL']['n']} avgR={v['ALL']['avgR']} "
              f"t={v['ALL']['t']} IS={v['IS']['avgR']}/{v['IS']['n']}/"
              f"t{v['IS']['t']} OOS={v['OOS']['avgR']}/{v['OOS']['n']}/"
              f"t{v['OOS']['t']} HOLD={v['HOLD']['avgR']}/{v['HOLD']['n']}/"
              f"t{v['HOLD']['t']}", flush=True)
    print("NEAR-MISS:", flush=True)
    for c_ in res["near_miss"][:12]:
        print(f"  {c_['bucket']}: min3={c_['min3']} n={c_['ALL_n']} "
              f"IS={c_['IS']['avgR']}/{c_['IS']['n']} "
              f"OOS={c_['OOS']['avgR']}/{c_['OOS']['n']} "
              f"HOLD={c_['HOLD']['avgR']}/{c_['HOLD']['n']}", flush=True)
    print("PROFILE:", json.dumps(res.get("scope_profile"), indent=1),
          flush=True)
    print("VERDICT:", res["verdict"], json.dumps(res["verdict_checks"]),
          flush=True)
    print("PLACEBO:", json.dumps(res["placebo"], indent=1), flush=True)
