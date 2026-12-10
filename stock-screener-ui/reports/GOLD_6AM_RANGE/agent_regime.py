"""Excursion analysis + regime filters for the gold 6-7am ET sweep -> midpoint rule.

Angle (this agent): HOLDING WINNERS LONGER.
  Part 1 - EXCURSION: how far do winners actually run (MFE / MAE, in R)?
           Theoretical ceiling (perfect MFE, MFE percentiles) + a realistic
           non-lookahead "mid + f x remaining distance" runner.
  Part 2 - REGIME FILTERS: day-of-week, entry hour, range size, side, prior-day
           range size, gap, sweep-with/against prior trend, trend proxy, where the
           6-7 range sits inside the prior day.
  Part 3 - VALIDATION: train (2023-24) / test (2025-26) for every promising filter.

Baseline (reproduced exactly from repair.py):
  06:00-07:00 ET range, first test decides the side, reclaim >= 10% R, entry on the
  reclaim close, stop = sweep extreme +/- 0.50 R, target = midpoint, only when
  R >= 0.25% of price, one trade/day, net of $0.30/oz round-trip spread.
  n=120, win 80.8%, PF(net) 1.50, avgR +0.094, total +11.2R.

New file. Imports the existing modules read-only; modifies nothing.

    .venv/bin/python reports/GOLD_6AM_RANGE/agent_regime.py
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import dukascopy_check as dc          # noqa: E402
import scan as S                      # noqa: E402

COST = 0.30            # round-trip XAUUSD spread, USD/oz
RPCT_MIN = 0.25        # range size filter, % of price
STOP_WIDE = 0.50       # stop = sweep extreme + 0.50 R
T = S.T


# ------------------------------------------------------------------ entries
def build_entries():
    """Same candidate entries as repair.py, with the R>=0.25% filter applied."""
    df = dc.load_duka()
    sess = S.sessions(df)
    ents = []
    for D, day in sess:
        e = S.build_entries(day, 0.10, 1, "15:00")
        if e:
            e["rpct"] = e["R"] / e["C"][e["ci"]] * 100.0
            e["sess"] = D if D is not None else e["sess"]
            ents.append(e)
    base = [e for e in ents if e["rpct"] >= RPCT_MIN]
    return df, sess, ents, base


def geom(e):
    """entry, stop (+0.5R wide), risk, mid, opposite side for one entry."""
    long_ = e["side"] == "LONG"
    ci = e["ci"]
    entry = e["C"][ci]
    ext = e["L"][:ci + 1].min() if long_ else e["H"][:ci + 1].max()
    stop = ext - STOP_WIDE * e["R"] if long_ else ext + STOP_WIDE * e["R"]
    risk = (entry - stop) if long_ else (stop - entry)
    opp = e["hi"] if long_ else e["lo"]
    return entry, stop, risk, e["mid"], opp


# ------------------------------------------------------------------ part 1
def excursion(e, cost=COST):
    """Full forward path with only the stop terminating it.

    Returns dict with mfe/mae (R), reached_mid, how far past mid it ran (R and as a
    fraction of the mid->far-side distance), the baseline mid outcome and the
    perfect-MFE outcome. MFE/MAE are conservative: the stop bar's favourable side
    is not credited (stop-first ordering, same assumption as repair.sim)."""
    H, L, C = e["H"], e["L"], e["C"]
    long_ = e["side"] == "LONG"
    ci = e["ci"]
    entry, stop, risk, mid, opp = geom(e)
    if risk <= 0:
        return None
    mid_r = ((mid - entry) if long_ else (entry - mid)) / risk
    if mid_r <= 0:
        return None
    mfe, mae = 0.0, 0.0
    fav_ext = entry                      # most favourable price extreme reached
    reached_mid = False
    stopped = False
    net_mid = None
    for i in range(ci + 1, len(H)):
        h, l = H[i], L[i]
        if (l <= stop) if long_ else (h >= stop):
            stopped = True                       # stop wins ties, incl. vs a same-bar mid
            if not reached_mid:
                net_mid = -1.0 - cost / risk
            break
        if not reached_mid and ((h >= mid) if long_ else (l <= mid)):
            reached_mid = True
            net_mid = mid_r - cost / risk        # baseline exits here; excursion keeps going
        fav = (h - entry) if long_ else (entry - l)
        adv = (l - entry) if long_ else (entry - h)
        mfe = max(mfe, fav / risk)
        mae = min(mae, adv / risk)
        if long_:
            fav_ext = max(fav_ext, h)
        else:
            fav_ext = min(fav_ext, l)
    if net_mid is None:                          # open at 16:00 -> excluded (matches repair.sim)
        return None
    beyond_px = (fav_ext - mid) if long_ else (mid - fav_ext)
    beyond_R = max(0.0, beyond_px / risk)
    span = abs(opp - mid)
    frac_to_opp = (beyond_px / span) if span > 0 else 0.0
    return dict(net_mid=net_mid, mfe=mfe, mae=mae, reached_mid=reached_mid,
                stopped=stopped, beyond_R=beyond_R, frac_to_opp=frac_to_opp,
                mid_r=mid_r, risk=risk, side=e["side"], sess=e["sess"])


def sim_runner(e, f, cost=COST):
    """Non-lookahead runner: target = mid + f x (far side - mid), f in [0,1].

    f=0 is the baseline midpoint; f=1 is the opposite side. Stop still terminates.
    Open at 16:00 -> MOC at the last close."""
    H, L, C = e["H"], e["L"], e["C"]
    long_ = e["side"] == "LONG"
    ci = e["ci"]
    entry, stop, risk, mid, opp = geom(e)
    if risk <= 0:
        return None
    tpx = mid + f * (opp - mid)
    if (long_ and tpx <= entry) or ((not long_) and tpx >= entry):
        return None
    for i in range(ci + 1, len(H)):
        h, l = H[i], L[i]
        if (l <= stop) if long_ else (h >= stop):
            return -1.0 - cost / risk
        if (h >= tpx) if long_ else (l <= tpx):
            return (((tpx - entry) if long_ else (entry - tpx)) / risk) - cost / risk
    ex = C[-1]                                   # still open at 16:00 -> MOC
    return (((ex - entry) if long_ else (entry - ex)) / risk) - cost / risk


def sim_target_R(e, tgt_R, cost=COST):
    """Non-lookahead fixed-R target: exit at tgt_R (R multiple) or stop."""
    H, L, C = e["H"], e["L"], e["C"]
    long_ = e["side"] == "LONG"
    ci = e["ci"]
    entry, stop, risk, mid, opp = geom(e)
    if risk <= 0 or tgt_R <= 0:
        return None
    tpx = entry + tgt_R * risk if long_ else entry - tgt_R * risk
    for i in range(ci + 1, len(H)):
        h, l = H[i], L[i]
        if (l <= stop) if long_ else (h >= stop):
            return -1.0 - cost / risk
        if (h >= tpx) if long_ else (l <= tpx):
            return tgt_R - cost / risk
    ex = C[-1]                                   # still open at 16:00 -> MOC
    return (((ex - entry) if long_ else (entry - ex)) / risk) - cost / risk


# ------------------------------------------------------------------ stats
def st(rs):
    rs = np.asarray([r for r in rs if r is not None and np.isfinite(r)], dtype=float)
    if len(rs) == 0:
        return dict(n=0, win=0.0, pf=float("nan"), avg=float("nan"), tot=0.0)
    gl = -rs[rs <= 0].sum()
    return dict(n=len(rs), win=100.0 * (rs > 0).mean(),
                pf=(rs[rs > 0].sum() / gl) if gl > 0 else float("inf"),
                avg=float(rs.mean()), tot=float(rs.sum()))


def row(lbl, rs, flag_unreliable=True):
    s = st(rs)
    tag = "  (n<40 UNRELIABLE)" if (flag_unreliable and s["n"] < 40) else ""
    return (f"{lbl:34} n={s['n']:4d}  win={s['win']:5.1f}%  PFnet={s['pf']:5.2f}  "
            f"avgR={s['avg']:+.3f}  totR={s['tot']:+7.2f}{tag}")


def md_row(lbl, rs):
    s = st(rs)
    flag = " **(!)**" if s["n"] < 40 else ""
    return (f"| {lbl} | {s['n']}{flag} | {s['win']:.1f}% | {s['pf']:.2f} | "
            f"{s['avg']:+.3f} | {s['tot']:+.2f} |")


# ------------------------------------------------------------------ main
def main():
    df, sess, ents, base = build_entries()
    print(f"XAUUSD 1m {len(df):,} bars | {df.index[0]:%Y-%m-%d} -> {df.index[-1]:%Y-%m-%d}")
    print(f"{len(sess)} sessions | {len(ents)} candidates | {len(base)} after R>={RPCT_MIN}% filter\n")

    ex_all = [excursion(e) for e in base]
    keep = [i for i, x in enumerate(ex_all) if x is not None]
    base = [base[i] for i in keep]
    EX = [ex_all[i] for i in keep]
    base_net = np.array([x["net_mid"] for x in EX])
    print("BASELINE (target=mid, stop +0.50R): " + row("ALL", base_net, False))

    # ---------------- prior-day context ----------------
    meta = {}
    for D, day in sess:
        if day is None or len(day) == 0:
            continue
        o = float(day["Open"].iloc[0]); c = float(day["Close"].iloc[-1])
        h = float(day["High"].max()); l = float(day["Low"].min())
        r6 = day[(day.index.time >= T(6, 0)) & (day.index.time < T(7, 0))]
        meta[D] = dict(open=o, close=c, high=h, low=l, rng=h - l,
                       dir=(1 if c > o else (-1 if c < o else 0)),
                       r6_open=(float(r6["Open"].iloc[0]) if len(r6) else None))
    dates = sorted(meta)

    def ctx(e):
        D = e["sess"]
        i = dates.index(D)
        prev = meta[dates[i - 1]] if i >= 1 else None
        win20 = dates[max(0, i - 20):i]
        med20 = (float(np.median([meta[p]["rng"] for p in win20])) if win20 else None)
        entry, stop, risk, mid, opp = geom(e)
        d = dict(dow=D.weekday(), hour=e["entry_ts"].hour, rpct=e["rpct"],
                 prior=prev, med20=med20,
                 gap=(None if (prev is None or prev["r6_open"] is None or prev["close"] == 0)
                      else (prev["r6_open"] - prev["close"]) / prev["close"] * 100.0))
        if prev is not None:
            d["prior_body"] = abs(prev["close"] - prev["open"]) / prev["rng"] if prev["rng"] > 0 else 0.0
            d["prior_big"] = (prev["rng"] > med20) if med20 else None
            span = prev["high"] - prev["low"]
            d["prior_pos"] = ((mid - prev["low"]) / span) if span > 0 else 0.5
            d["with_prior"] = ((e["side"] == "LONG" and prev["dir"] > 0) or
                               (e["side"] == "SHORT" and prev["dir"] < 0))
        return d

    CTX = [ctx(e) for e in base]
    for x, c in zip(EX, CTX):
        x.update(c)

    # ============================================================ PART 1
    print("\n" + "=" * 104)
    print("PART 1 - EXCURSION ANALYSIS (MFE / MAE in R, stop = sweep extreme + 0.50R)")
    print("=" * 104)
    mfe = np.array([x["mfe"] for x in EX])
    mae = np.array([x["mae"] for x in EX])
    bR = np.array([x["beyond_R"] for x in EX])
    frac = np.array([x["frac_to_opp"] for x in EX])
    rm = np.array([x["reached_mid"] for x in EX])
    qs = [10, 25, 50, 75, 90, 95]
    print(f"MFE (R)  mean={mfe.mean():.2f}  " +
          "  ".join(f"P{q}={np.percentile(mfe,q):.2f}" for q in qs) + f"  max={mfe.max():.2f}")
    print(f"MAE (R)  mean={mae.mean():.2f}  " +
          "  ".join(f"P{q}={np.percentile(mae,q):.2f}" for q in [10, 25, 50, 75]) +
          f"  min={mae.min():.2f}")
    mae_w = np.array([x["mae"] for x in EX if x["reached_mid"]])
    mae_l = np.array([x["mae"] for x in EX if not x["reached_mid"]])
    print(f"  MAE by outcome: reached mid n={len(mae_w)} median={np.median(mae_w):.2f}R  |  "
          f"never reached mid n={len(mae_l)} median={np.median(mae_l):.2f}R")
    print(f"  trades that dipped below -0.50R at some point: {100*np.mean(mae < -0.50):.1f}%")
    print(f"reached midpoint: {100*rm.mean():.1f}%  |  stopped: {100*np.mean([x['stopped'] for x in EX]):.1f}%")
    print(f"beyond midpoint (R): mean={bR.mean():.2f} median={np.median(bR):.2f} "
          f"P75={np.percentile(bR,75):.2f} P90={np.percentile(bR,90):.2f}")
    print("  how far past mid winners run (only trades that reached mid):")
    bRw, frw = bR[rm], frac[rm]
    print(f"    n={len(bRw)}  beyond-mid R  mean={bRw.mean():.2f} median={np.median(bRw):.2f}  "
          f"P75={np.percentile(bRw,75):.2f} P90={np.percentile(bRw,90):.2f}")
    print(f"    of those, median travels {np.median(frw):.2f}x the mid->far-side distance  "
          f"(P75={np.percentile(frw,75):.2f}x P90={np.percentile(frw,90):.2f}x)")
    for th in (0.25, 0.5, 0.75, 1.0):
        print(f"    trades running >= {th:.2f} of the way to the far side: "
              f"{100*(frw>=th).mean():5.1f}%   (>= {th:.2f}R past mid: {100*(bRw>=th).mean():5.1f}%)")
    print("  excursion histogram (MFE, R):")
    edges = [0, 0.5, 1.0, 1.5, 2.0, 3.0, 5.0, 1e9]
    labs = ["0-0.5", "0.5-1.0", "1.0-1.5", "1.5-2.0", "2.0-3.0", "3.0-5.0", ">5.0"]
    for a, b, lab in zip(edges[:-1], edges[1:], labs):
        c = int(((mfe >= a) & (mfe < b)).sum())
        print(f"    MFE {lab:>7}R : {c:3d}  {'#'*c}")

    print("\n  THEORETICAL CEILINGS (how much is on the table if winners ran):")
    perfect = np.array([x["mfe"] - COST / x["risk"] for x in EX])
    print("   " + row("perfect exit at own MFE", perfect))
    print("\n  fixed target at the Xth percentile of the MFE distribution (in-sample cap):")
    for q in (50, 75, 90):
        tv = float(np.percentile(mfe, q))
        rs = [sim_target_R(e, tv) for e in base]
        print("   " + row(f"target = MFE P{q} ({tv:.2f}R)", rs))
    print("\n  REALISTIC runner: target = mid + f x (far side - mid):")
    for f in (0.0, 0.25, 0.50, 0.75, 1.0):
        rs = [sim_runner(e, f) for e in base]
        print("   " + row(f"mid + {f:.2f} of dist-to-far-side", rs))

    print("\n  ceiling vs baseline, by half (train 2023-24 / test 2025-26):")
    def half_st(fn, sub):
        return st([fn(e) for e in sub])
    p90t = float(np.percentile(mfe, 90))
    label_fns = [
        ("baseline (target=mid)", lambda e: _net_mid(e)),
        ("runner f=0.25", lambda e: sim_runner(e, 0.25)),
        ("runner f=0.50", lambda e: sim_runner(e, 0.50)),
        ("runner f=1.00 (far side)", lambda e: sim_runner(e, 1.0)),
        ("target = MFE P75", lambda e: sim_target_R(e, float(np.percentile(mfe, 75)))),
        ("target = MFE P90", lambda e: sim_target_R(e, p90t)),
    ]
    trb = [e for e in base if e["sess"].year <= 2024]
    teb = [e for e in base if e["sess"].year >= 2025]
    print(f"   {'config':26} {'train n':>7} {'PF':>6} {'totR':>7}   {'test n':>7} {'PF':>6} {'totR':>7}")
    for lbl, fn in label_fns:
        a, b = half_st(fn, trb), half_st(fn, teb)
        print(f"   {lbl:26} {a['n']:7d} {a['pf']:6.2f} {a['tot']:+7.1f}   "
              f"{b['n']:7d} {b['pf']:6.2f} {b['tot']:+7.1f}")

    # ============================================================ PART 2
    print("\n" + "=" * 104)
    print("PART 2 - REGIME FILTERS (net R; baseline reference printed above)")
    print("=" * 104)

    def bucket(lbl, pred, pool=None):
        pool = base if pool is None else pool
        rs = [x["net_mid"] for x, e in zip(EX, base) if pred(x)]
        print("  " + row(lbl, rs))

    print("\nDAY OF WEEK:")
    for i, nm in enumerate(["Mon", "Tue", "Wed", "Thu", "Fri"]):
        bucket(f"  {nm}", lambda x, i=i: x["dow"] == i)
    print("\nENTRY HOUR (ET):")
    for a, b, lab in [(7, 8, "07-08"), (8, 9, "08-09"), (9, 11, "09-11"),
                      (11, 13, "11-13"), (13, 16, "13-16")]:
        bucket(f"  {lab}", lambda x, a=a, b=b: a <= x["hour"] < b)
    print("\nRANGE SIZE (R as % of price):")
    for a, b, lab in [(0.25, 0.35, "0.25-0.35"), (0.35, 0.50, "0.35-0.50"),
                      (0.50, 0.75, "0.50-0.75"), (0.75, 1e9, ">0.75")]:
        bucket(f"  {lab}", lambda x, a=a, b=b: a <= x["rpct"] < b)
    print("\nSIDE:")
    bucket("  LONG  (swept the low)", lambda x: x["side"] == "LONG")
    bucket("  SHORT (swept the high)", lambda x: x["side"] == "SHORT")
    print("\nPRIOR-DAY RANGE vs its 20-day median:")
    bucket("  big prior-day range", lambda x: x.get("prior_big") is True)
    bucket("  small prior-day range", lambda x: x.get("prior_big") is False)
    print("\nGAP (06:00 open vs prior 16:59 close, %):")
    for a, b, lab in [(-1e9, -0.20, "< -0.20%"), (-0.20, 0.0, "-0.20..0%"),
                      (0.0, 0.20, "0..0.20%"), (0.20, 1e9, "> +0.20%")]:
        bucket(f"  {lab}", lambda x, a=a, b=b: x.get("gap") is not None and a <= x["gap"] < b)
    print("\nSWEEP vs PRIOR-DAY DIRECTION:")
    bucket("  WITH prior-day trend", lambda x: x.get("with_prior") is True)
    bucket("  AGAINST prior-day trend", lambda x: x.get("with_prior") is False)
    print("\nTREND PROXY (prior-day body / prior-day range):")
    for a, b, lab in [(0.0, 0.30, "<0.30 (indecision)"), (0.30, 0.60, "0.30-0.60"),
                      (0.60, 1.01, ">0.60 (trend day)")]:
        bucket(f"  {lab}", lambda x, a=a, b=b: x.get("prior_body") is not None and a <= x["prior_body"] < b)
    print("\n6-7 RANGE POSITION inside PRIOR day's range (mid):")
    for a, b, lab in [(0.0, 0.34, "bottom third"), (0.34, 0.66, "middle third"),
                      (0.66, 1.01, "top third")]:
        bucket(f"  {lab}", lambda x, a=a, b=b: x.get("prior_pos") is not None and a <= x["prior_pos"] < b)

    # ============================================================ PART 3
    print("\n" + "=" * 104)
    print("PART 3 - VALIDATION: train (2023-24) / test (2025-26).  A filter is useful only")
    print("         if net PF beats the BASELINE PF in BOTH halves.")
    print("=" * 104)
    tr = [x for x in EX if x["sess"].year <= 2024]
    te = [x for x in EX if x["sess"].year >= 2025]
    btr, bte = st([x["net_mid"] for x in tr]), st([x["net_mid"] for x in te])
    print(f"  BASELINE:  train n={btr['n']} PF={btr['pf']:.2f} totR={btr['tot']:+.1f}   "
          f"test n={bte['n']} PF={bte['pf']:.2f} totR={bte['tot']:+.1f}")

    filters = {
        "range 0.50-0.75%": lambda x: 0.50 <= x["rpct"] < 0.75,
        "range >=0.35%": lambda x: x["rpct"] >= 0.35,
        "range >=0.50%": lambda x: x["rpct"] >= 0.50,
        "LONG only": lambda x: x["side"] == "LONG",
        "SHORT only": lambda x: x["side"] == "SHORT",
        "entry 07-09": lambda x: 7 <= x["hour"] < 9,
        "entry 09-16": lambda x: x["hour"] >= 9,
        "big prior-day range": lambda x: x.get("prior_big") is True,
        "small prior-day range": lambda x: x.get("prior_big") is False,
        "WITH prior trend": lambda x: x.get("with_prior") is True,
        "AGAINST prior trend": lambda x: x.get("with_prior") is False,
        "gap <0.20% up": lambda x: x.get("gap") is not None and -0.20 <= x["gap"] < 0.20,
        "trend-proxy >0.60": lambda x: (x.get("prior_body") or 0) >= 0.60,
        "trend-proxy <0.30": lambda x: x.get("prior_body") is not None and x["prior_body"] < 0.30,
        "6-7 range top third": lambda x: x.get("prior_pos") is not None and x["prior_pos"] >= 0.66,
        "6-7 range bottom third": lambda x: x.get("prior_pos") is not None and x["prior_pos"] < 0.34,
        "not Monday": lambda x: x["dow"] != 0,
        "trend>0.60 & small range": lambda x: (x.get("prior_body") or 0) >= 0.60 and x.get("prior_big") is False,
        "trend<0.30 & small range": lambda x: (x.get("prior_body") if x.get("prior_body") is not None else 1) < 0.30 and x.get("prior_big") is False,
        "SHORT & small range": lambda x: x["side"] == "SHORT" and x.get("prior_big") is False,
    }
    print(f"\n  {'filter':24} {'n':>4} {'PFall':>6} | {'tr n':>4} {'PFtr':>6} {'totRtr':>7} | "
          f"{'te n':>4} {'PFte':>6} {'totRte':>7} | verdict")
    results = {}
    for lbl, fn in filters.items():
        allr = [x["net_mid"] for x in EX if fn(x)]
        trr = [x["net_mid"] for x in tr if fn(x)]
        ter = [x["net_mid"] for x in te if fn(x)]
        sa, str_, ste = st(allr), st(trr), st(ter)
        imp_tr, imp_te = str_["pf"] > btr["pf"], ste["pf"] > bte["pf"]
        both = imp_tr and imp_te
        small = str_["n"] < 20 or ste["n"] < 20
        v = ("fails (train)" if not imp_tr else "fails (test)") if not both else (
            "USEFUL? small n" if small else "USEFUL")
        results[lbl] = (sa, str_, ste, both, small)
        print(f"  {lbl:24} {sa['n']:4d} {sa['pf']:6.2f} | {str_['n']:4d} {str_['pf']:6.2f} "
              f"{str_['tot']:+7.1f} | {ste['n']:4d} {ste['pf']:6.2f} {ste['tot']:+7.1f} | {v}")

    # ---- robustness: balanced chronological halves (the yearly split is very uneven) ----
    order = sorted(range(len(EX)), key=lambda i: EX[i]["sess"])
    k = len(order) // 2
    A = [EX[i] for i in order[:k]]
    B = [EX[i] for i in order[k:]]
    ba = st([x["net_mid"] for x in A])
    bb = st([x["net_mid"] for x in B])
    print(f"\n  robust split (balanced chronological halves): "
          f"{A[0]['sess']}..{A[-1]['sess']} n={ba['n']} PF={ba['pf']:.2f}   |   "
          f"{B[0]['sess']}..{B[-1]['sess']} n={bb['n']} PF={bb['pf']:.2f}")
    print(f"  {'filter':24} | {'PF A':>6} {'PF B':>6} | verdict")
    robust = {}
    for lbl, fn in filters.items():
        sa2 = st([x["net_mid"] for x in A if fn(x)])
        sb2 = st([x["net_mid"] for x in B if fn(x)])
        ok = sa2["pf"] > ba["pf"] and sb2["pf"] > bb["pf"]
        robust[lbl] = (sa2, sb2, ok)
        print(f"  {lbl:24} | {sa2['pf']:6.2f} {sb2['pf']:6.2f} | "
              f"{'holds' if ok else 'fails'}")

    # ---- excursion behaviour split by the few regimes worth checking ----
    print("\n  excursion (MFE) by the most promising regimes:")
    for lbl, fn in [("range >=0.50%", lambda x: x["rpct"] >= 0.50),
                    ("range <0.50%", lambda x: x["rpct"] < 0.50),
                    ("LONG", lambda x: x["side"] == "LONG"),
                    ("SHORT", lambda x: x["side"] == "SHORT"),
                    ("WITH prior trend", lambda x: x.get("with_prior") is True),
                    ("AGAINST prior trend", lambda x: x.get("with_prior") is False)]:
        m = np.array([x["mfe"] for x in EX if fn(x)])
        rr = np.array([x["reached_mid"] for x in EX if fn(x)])
        if len(m):
            print(f"    {lbl:20} n={len(m):3d}  MFE median={np.median(m):.2f} "
                  f"P75={np.percentile(m,75):.2f} P90={np.percentile(m,90):.2f}  "
                  f"mid-reach={100*rr.mean():.0f}%")

    # ------------------------------------------------ markdown output
    write_md(EX, base, base_net, mfe, mae, bR, frac, rm, tr, te, btr, bte, results,
             robust=(A, B, ba, bb, robust))


def _net_mid(e):
    x = excursion(e)
    return x["net_mid"] if x else None


def write_md(EX, base, base_net, mfe, mae, bR, frac, rm, tr, te, btr, bte, results, robust):
    A_, B_, ba_, bb_, robust_ = robust
    lines = []
    A = lines.append
    s0 = st(base_net)
    A("# GOLD 6–7 AM range — Excursion Analysis & Regime Filters\n")
    A("**Agent scope:** holding winners longer — how far winners actually run, and which "
      "regimes make holding/trading worthwhile. Fixed targets/partials and trailing exits "
      "are covered by other agents.\n")
    A(f"**Data:** XAUUSD 1-minute (Dukascopy), {len(EX)} baseline trades, net of a "
      "$0.30/oz round-trip spread. Baseline = 06:00–07:00 ET range, first test decides the "
      "side, reclaim ≥10% R, entry on the reclaim close, stop = sweep extreme + 0.50 R, "
      "target = midpoint, R ≥ 0.25% of price, one trade/day.\n")
    A(f"**Baseline:** n={s0['n']}, win={s0['win']:.1f}%, PF(net) {s0['pf']:.2f}, "
      f"avgR {s0['avg']:+.3f}, total {s0['tot']:+.2f}R. "
      f"Train n={btr['n']} PF {btr['pf']:.2f} / Test n={bte['n']} PF {bte['pf']:.2f}.\n")
    A("Buckets with **n<40** are flagged `(!)` and are not reliable.\n")

    useful = [l for l, (sa, s1, s2, both, sm) in results.items() if both]
    holds = [l for l, (a2, b2, ok) in robust_.items() if ok]
    A("## Bottom line\n")
    A("1. **Holding past the midpoint does not pay.** The most sensible non-lookahead "
      "runner — exit at **mid + 25% of the remaining distance to the far side** — scores "
      "PF **1.24 / +8.0R** versus the midpoint's **1.50 / +11.2R**, and it is worse in "
      "*both* halves (train 1.46 vs 2.45, test 1.16 vs 1.28). Every extended target tested "
      "(f = 0.25 → 1.00) is worse than simply taking the midpoint. Reason: 62.5% of trades "
      "touch the stop at some point during the day, so the extra distance is bought with a "
      "lower hit-rate and a fatter left tail.")
    A("2. **There is a genuine fat tail, but no fixed target harvests it.** MFE median is "
      "**0.98R**, yet P90 is **5.22R**, max 11.65R, and 15 of 120 trades run beyond 5R. A "
      "perfect (lookahead) exit would be worth **+226R**. The only cap that beats the "
      "midpoint is a P90 cap (5.2R → PF 1.31 / +24.6R), and that gain is *entirely* in "
      "2025-26 (train PF 1.00) — it is an in-sample percentile riding a few tail trades and "
      "fails the train half. The tail is real; capturing it needs a *dynamic* exit, not a "
      "fixed one (other agents cover trailing).")
    A("3. **Almost nothing survives validation.** "
      f"Cleared both *yearly* halves: {', '.join(useful) if useful else 'none'}. "
      f"Cleared both *balanced chronological* halves: {', '.join(holds) if holds else 'none'}. "
      "The overlap is small and every survivor has n<40 overall or a half with n<20. The one "
      "with the best story — **prior-day was a trend day (body/range > 0.60)** — clears both "
      "splits (PF 2.72 all; 2.89 / 2.55 halves) but on n=39. Treat every bucket below as a "
      "hypothesis to test forward, not an edge.\n")

    A("## Part 1 — Excursion analysis (MFE / MAE in R)\n")
    A("Path runs from entry to 16:00 or the stop, whichever first. The stop bar's "
      "favourable side is not credited (stop-first ordering, same assumption as "
      "`repair.sim`), so MFE is a conservative lower bound on the true peak.\n")
    A("| metric | value |")
    A("|---|---|")
    A(f"| MFE mean / median | {mfe.mean():.2f}R / {np.median(mfe):.2f}R |")
    A(f"| MFE P25 / P75 / P90 / P95 | {np.percentile(mfe,25):.2f} / "
      f"{np.percentile(mfe,75):.2f} / {np.percentile(mfe,90):.2f} / {np.percentile(mfe,95):.2f} |")
    A(f"| MFE max | {mfe.max():.2f}R |")
    A(f"| MAE mean / median | {mae.mean():.2f}R / {np.median(mae):.2f}R |")
    mae_w = np.array([x["mae"] for x in EX if x["reached_mid"]])
    mae_l = np.array([x["mae"] for x in EX if not x["reached_mid"]])
    A(f"| MAE — trades that reached mid (n={len(mae_w)}) | {np.median(mae_w):.2f}R median |")
    A(f"| MAE — trades that never reached mid (n={len(mae_l)}) | {np.median(mae_l):.2f}R median |")
    A(f"| trades dipping below −0.50R at some point | {100*np.mean(mae < -0.50):.1f}% |")
    A(f"| reached midpoint | {100*rm.mean():.1f}% |")
    A(f"| stopped out | {100*np.mean([x['stopped'] for x in EX]):.1f}% |")
    A(f"| beyond-mid excursion (all trades): median / mean / P75 / P90 | "
      f"{np.median(bR):.2f}R / {bR.mean():.2f}R / {np.percentile(bR,75):.2f}R / {np.percentile(bR,90):.2f}R |")
    bRw0, frw0 = bR[rm], frac[rm]
    A(f"| of trades reaching mid: median run past mid | {np.median(bRw0):.2f}R "
      f"({np.median(frw0):.2f}× the mid→far-side distance) |")
    A("")

    A("### Runners that reached the midpoint\n")
    bRw, frw = bR[rm], frac[rm]
    A(f"Of the {int(rm.sum())} trades that reached the midpoint, the median runner goes "
      f"**{np.median(bRw):.2f}R past the mid** (P75 {np.percentile(bRw,75):.2f}R, "
      f"P90 {np.percentile(bRw,90):.2f}R). In price terms the median reaches "
      f"**{100*np.median(frw):.0f}%** of the mid→far-side distance; "
      f"{100*(frw>=0.5).mean():.0f}% clear half of it and {100*(frw>=1.0).mean():.0f}% "
      f"reach the far side.\n")
    A("| MFE bucket (R) | trades |")
    A("|---|---|")
    edges = [0, 0.5, 1.0, 1.5, 2.0, 3.0, 5.0, 1e9]
    labs = ["0–0.5", "0.5–1.0", "1.0–1.5", "1.5–2.0", "2.0–3.0", "3.0–5.0", ">5.0"]
    for a, b, lab in zip(edges[:-1], edges[1:], labs):
        A(f"| {lab} | {int(((mfe>=a)&(mfe<b)).sum())} |")
    A("")

    A("### Theoretical ceilings\n")
    A("The lookahead bound (exit at each trade's own peak) is +226R. The percentile caps "
      "below are **in-sample** targets (the percentile is computed on the full sample, so "
      "mildly lookahead); the split-by-half table shows whether they generalise.\n")
    perfect = np.array([x["mfe"] - COST / x["risk"] for x in EX])
    sp = st(perfect)
    A("| exit rule | n | win% | PF net | avgR | total R |")
    A("|---|---|---|---|---|---|")
    A(f"| baseline (target = mid) | {s0['n']} | {s0['win']:.1f}% | {s0['pf']:.2f} | "
      f"{s0['avg']:+.3f} | {s0['tot']:+.2f} |")
    A(f"| **perfect exit at own MFE (lookahead)** | {sp['n']} | {sp['win']:.1f}% | "
      f"{sp['pf']:.2f} | {sp['avg']:+.3f} | {sp['tot']:+.2f} |")
    for q in (50, 75, 90):
        tv = float(np.percentile(mfe, q))
        s = st([sim_target_R(e, tv) for e in base])
        A(f"| target = MFE P{q} ({tv:.2f}R) | {s['n']} | {s['win']:.1f}% | {s['pf']:.2f} | "
          f"{s['avg']:+.3f} | {s['tot']:+.2f} |")
    A("")
    A("### Realistic non-lookahead runner: target = mid + f × (far side − mid)\n")
    A("| f | n | win% | PF net | avgR | total R |")
    A("|---|---|---|---|---|---|")
    for f in (0.0, 0.25, 0.50, 0.75, 1.0):
        s = st([sim_runner(e, f) for e in base])
        star = " ←" if f == 0.25 else ""
        A(f"| {f:.2f}{star} | {s['n']} | {s['win']:.1f}% | {s['pf']:.2f} | "
          f"{s['avg']:+.3f} | {s['tot']:+.2f} |")
    A("")
    A("### Ceiling / runner configs, split by half\n")
    A("| config | train n | PF | totR | test n | PF | totR |")
    A("|---|---|---|---|---|---|---|")
    p90t = float(np.percentile(mfe, 90))
    for lbl, fn in [("baseline (target=mid)", _net_mid),
                    ("runner f=0.25", lambda e: sim_runner(e, 0.25)),
                    ("runner f=0.50", lambda e: sim_runner(e, 0.50)),
                    ("runner f=1.00 (far side)", lambda e: sim_runner(e, 1.0)),
                    ("target = MFE P75", lambda e: sim_target_R(e, float(np.percentile(mfe, 75)))),
                    ("target = MFE P90", lambda e: sim_target_R(e, p90t))]:
        trb = [e for e in base if e["sess"].year <= 2024]
        teb = [e for e in base if e["sess"].year >= 2025]
        a = st([fn(e) for e in trb]); b = st([fn(e) for e in teb])
        A(f"| {lbl} | {a['n']} | {a['pf']:.2f} | {a['tot']:+.1f} | {b['n']} | "
          f"{b['pf']:.2f} | {b['tot']:+.1f} |")
    A("")

    A("## Part 2 — Regime filters\n")
    A("All figures net R, same 120-trade baseline. `(!)` = n<40.\n")

    def tbl(title, buckets):
        A(f"**{title}**\n")
        A("| bucket | n | win% | PF net | avgR | total R |")
        A("|---|---|---|---|---|---|")
        for lbl, rs in buckets:
            A(md_row(lbl, rs))
        A("")

    def prs(pred):
        return [x["net_mid"] for x in EX if pred(x)]
    tbl("Day of week", [(nm, prs(lambda x, i=i: x["dow"] == i))
                        for i, nm in enumerate(["Mon", "Tue", "Wed", "Thu", "Fri"])])
    tbl("Entry hour (ET)", [(lab, prs(lambda x, a=a, b=b: a <= x["hour"] < b))
                            for a, b, lab in [(7, 8, "07–08"), (8, 9, "08–09"),
                                              (9, 11, "09–11"), (11, 13, "11–13"),
                                              (13, 16, "13–16")]])
    tbl("Range size (R as % of price)", [(lab, prs(lambda x, a=a, b=b: a <= x["rpct"] < b))
                                         for a, b, lab in [(0.25, 0.35, "0.25–0.35"),
                                                           (0.35, 0.50, "0.35–0.50"),
                                                           (0.50, 0.75, "0.50–0.75"),
                                                           (0.75, 1e9, ">0.75")]])
    tbl("Side", [("LONG (swept the low)", prs(lambda x: x["side"] == "LONG")),
                 ("SHORT (swept the high)", prs(lambda x: x["side"] == "SHORT"))])
    tbl("Prior-day range vs its 20-day median",
        [("big prior-day range", prs(lambda x: x.get("prior_big") is True)),
         ("small prior-day range", prs(lambda x: x.get("prior_big") is False))])
    tbl("Gap (06:00 open vs prior 16:59 close)",
        [(lab, prs(lambda x, a=a, b=b: x.get("gap") is not None and a <= x["gap"] < b))
         for a, b, lab in [(-1e9, -0.20, "< −0.20%"), (-0.20, 0.0, "−0.20..0%"),
                           (0.0, 0.20, "0..0.20%"), (0.20, 1e9, "> +0.20%")]])
    tbl("Sweep vs prior-day direction",
        [("WITH prior-day trend", prs(lambda x: x.get("with_prior") is True)),
         ("AGAINST prior-day trend", prs(lambda x: x.get("with_prior") is False))])
    tbl("Trend proxy (prior-day body / prior-day range)",
        [(lab, prs(lambda x, a=a, b=b: x.get("prior_body") is not None and a <= x["prior_body"] < b))
         for a, b, lab in [(0.0, 0.30, "<0.30 (indecision)"), (0.30, 0.60, "0.30–0.60"),
                           (0.60, 1.01, ">0.60 (trend day)")]])
    tbl("6–7 range position inside prior day's range",
        [(lab, prs(lambda x, a=a, b=b: x.get("prior_pos") is not None and a <= x["prior_pos"] < b))
         for a, b, lab in [(0.0, 0.34, "bottom third"), (0.34, 0.66, "middle third"),
                           (0.66, 1.01, "top third")]])
    A("**Reading these.** The R≥0.25%-of-price filter is already the baseline floor, and "
      "raising it further does *not* help (≥0.35% → PF 1.24, ≥0.50% → 1.20 vs 1.50) — so "
      "the wide-range edge is a floor, not a gradient. The two economically-sensible buckets "
      "are **prior-day range** (small → PF 2.12, big → 1.14) and **prior-day trend** "
      "(trend day >0.60 or indecision <0.30 → PF ~2.7; the mushy 0.30–0.60 middle → 0.81). "
      "Day-of-week, entry hour and gap buckets are all n<40 and should be ignored until more "
      "data accumulates.\n")

    A("## Part 3 — Validation (train 2023-24 / test 2025-26)\n")
    A(f"Baseline: train PF {btr['pf']:.2f} (n={btr['n']}), test PF {bte['pf']:.2f} "
      f"(n={bte['n']}). The yearly split is very uneven (the R≥0.25% filter fires far more "
      f"often in 2025-26). A filter is **USEFUL** only if its net PF beats the baseline in "
      "*both* halves; `USEFUL? small n` means it cleared both halves but one half has n<20. "
      "A second, balanced chronological split is shown as a robustness check.\n")
    A("| filter | n | PF all | train n | PF tr | totR tr | test n | PF te | totR te | verdict |")
    A("|---|---|---|---|---|---|---|---|---|---|")
    for lbl, (sa, str_, ste, both, small) in results.items():
        v = ("**USEFUL? small n**" if small else "**USEFUL**") if both else "fails"
        A(f"| {lbl} | {sa['n']} | {sa['pf']:.2f} | {str_['n']} | {str_['pf']:.2f} | "
          f"{str_['tot']:+.1f} | {ste['n']} | {ste['pf']:.2f} | {ste['tot']:+.1f} | {v} |")
    A("")
    A(f"**Robustness — balanced chronological halves.** A = {A_[0]['sess']}..{A_[-1]['sess']} "
      f"(n={ba_['n']}, PF {ba_['pf']:.2f}), B = {B_[0]['sess']}..{B_[-1]['sess']} "
      f"(n={bb_['n']}, PF {bb_['pf']:.2f}).\n")
    A("| filter | PF half A | PF half B | verdict |")
    A("|---|---|---|---|")
    for lbl, (sa2, sb2, ok) in robust_.items():
        A(f"| {lbl} | {sa2['pf']:.2f} | {sb2['pf']:.2f} | "
          f"{'**holds**' if ok else 'fails'} |")
    A("")

    A("### Excursion (MFE) by the regimes worth checking\n")
    A("| regime | n | MFE median | MFE P75 | MFE P90 | mid-reach |")
    A("|---|---|---|---|---|---|")
    for lbl, fn in [("range ≥0.50%", lambda x: x["rpct"] >= 0.50),
                    ("range <0.50%", lambda x: x["rpct"] < 0.50),
                    ("LONG", lambda x: x["side"] == "LONG"),
                    ("SHORT", lambda x: x["side"] == "SHORT"),
                    ("WITH prior trend", lambda x: x.get("with_prior") is True),
                    ("AGAINST prior trend", lambda x: x.get("with_prior") is False)]:
        m = np.array([x["mfe"] for x in EX if fn(x)])
        rr = np.array([x["reached_mid"] for x in EX if fn(x)])
        if len(m):
            A(f"| {lbl} | {len(m)} | {np.median(m):.2f}R | {np.percentile(m,75):.2f}R | "
              f"{np.percentile(m,90):.2f}R | {100*rr.mean():.0f}% |")
    A("")
    (HERE / "agent_regime.md").write_text("\n".join(lines))
    print(f"\nwrote {HERE / 'agent_regime.md'} ({len(lines)} lines)")


if __name__ == "__main__":
    main()
