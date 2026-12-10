"""Strategy repair scan: where the 6-7am sweep rule leaks, and what fixes it.

Tests, on 3.8y of XAUUSD 1m (Dukascopy), net of a $0.30/oz round-trip spread:
  * entry timing  - enter immediately on the reclaim, or wait N bars for confirmation
  * exit style    - midpoint / opposite side / breakeven-at-mid / partial+runner / EMA9
  * re-arm        - how many times a side may be re-tested after a failed first test
  * time filter   - entry cut-offs

Train = 2023-2024, Test = 2025-2026. A rule is only interesting if it holds in both.

    .venv/bin/python reports/GOLD_6AM_RANGE/scan.py
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import generate_report as g          # noqa: E402
import dukascopy_check as dc         # noqa: E402

SPREAD = 0.30
T = g.T


def sessions(df):
    key = pd.Series((df.index + pd.Timedelta(hours=6)).date, index=df.index)
    out = []
    for D, grp in df.groupby(key):
        day = grp[grp.index.time < T(17, 0)].sort_index()
        if len(day):
            out.append((D, day))
    return out


def build_entries(day, min_reclaim_R, max_tests, last_entry, first_entry="07:00"):
    rng = day[(day.index.time >= T(6, 0)) & (day.index.time < T(7, 0))]
    if len(rng) == 0:
        return None
    hi = float(rng["High"].max())
    lo = float(rng["Low"].min())
    R = hi - lo
    if R <= 0:
        return None
    mid = (hi + lo) / 2

    reg = day[(day.index.time >= T(7, 0)) & (day.index.time < T(16, 0))]
    if len(reg) < 5:
        return None
    reg = g.enrich(reg)
    H = reg["High"].to_numpy(float)
    L = reg["Low"].to_numpy(float)
    C = reg["Close"].to_numpy(float)
    ts = reg.index
    n = len(reg)

    tests = {"LONG": 0, "SHORT": 0}
    rearm_at = {"LONG": -1, "SHORT": -1}
    i = 0
    while i < n:
        up = H[i] > hi
        dn = L[i] < lo
        if not (up or dn):
            i += 1
            continue
        s = "SHORT" if up and (not dn or (H[i] - hi) >= (lo - L[i])) else ("LONG" if dn else "SHORT")
        if tests[s] >= max_tests:
            i += 1
            continue
        if ts[i].strftime("%H:%M") > last_entry or ts[i].strftime("%H:%M") < first_entry:
            i += 1
            continue
        e = hi if s == "SHORT" else lo
        j2 = None
        if s == "SHORT":
            for j in range(i, n):
                if H[j] > e:
                    e = H[j]
                if C[j] < hi:
                    j2 = j
                    break
        else:
            for j in range(i, n):
                if L[j] < e:
                    e = L[j]
                if C[j] > lo:
                    j2 = j
                    break
        tests[s] += 1
        if j2 is None:
            break                                   # accepted, never returned -> side done
        depth_in = (hi - C[j2]) / R if s == "SHORT" else (C[j2] - lo) / R
        if depth_in < min_reclaim_R:
            i = j2 + 1                              # failed test; maybe re-arm later
            continue
        return dict(sess=day.index[0].date(), side=s, hi=hi, lo=lo, R=R, mid=mid,
                    ci=j2, entry_ts=ts[j2], H=H, L=L, C=C, ema=reg["ema9"].to_numpy(float),
                    ts=ts, test_no=tests[s])
    return None


def r_of(style, H, L, C, ema, i0, side, entry, stop, mid, opp):
    long_ = side == "LONG"
    risk = (entry - stop) if long_ else (stop - entry)
    if risk <= 0:
        return None
    tgt_mid = (mid - entry) if long_ else (entry - mid)
    tgt_opp = (opp - entry) if long_ else (entry - opp)
    stop_px = stop
    be = False
    half_booked = False
    for i in range(i0, len(H)):
        h, l, c = H[i], L[i], C[i]
        hit_stop = (l <= stop_px) if long_ else (h >= stop_px)
        if hit_stop:
            if style == "partial" and half_booked:
                return 0.5 * tgt_mid / risk + 0.0
            if be:
                return 0.0 if style in ("be_opp", "partial") else -1.0
            return -1.0
        if style == "mid":
            if (h >= mid) if long_ else (l <= mid):
                return tgt_mid / risk
        elif style in ("opp", "be_opp"):
            if (h >= opp) if long_ else (l <= opp):
                return tgt_opp / risk
            if style == "be_opp" and not be and ((h >= mid) if long_ else (l <= mid)):
                be, stop_px = True, entry
        elif style == "partial":
            if half_booked:
                if (h >= opp) if long_ else (l <= opp):
                    return 0.5 * tgt_mid / risk + 0.5 * tgt_opp / risk
            else:
                if (h >= mid) if long_ else (l <= mid):
                    half_booked, be, stop_px = True, True, entry
        elif style == "ema9":
            if i > i0 and ((c < ema[i]) if long_ else (c > ema[i])):
                return (((c - entry) if long_ else (entry - c)) / risk)
    return None      # open at 16:00 -> excluded


def run(entries, style, wait, spread):
    rs, dates = [], []
    for e in entries:
        i0 = e["ci"] + wait
        if i0 >= len(e["C"]):
            continue
        # did the move already leave without us?
        seg_h, seg_l = e["H"][e["ci"] + 1:i0 + 1], e["L"][e["ci"] + 1:i0 + 1]
        if len(seg_h):
            if e["side"] == "LONG" and seg_l.min() <= e["H"][e["ci"]] * 0:
                pass
        entry = e["C"][i0] if wait else e["C"][e["ci"]]
        stop = e["L"][:i0 + 1].min() if e["side"] == "LONG" else e["H"][:i0 + 1].max()
        if e["side"] == "LONG" and (entry <= stop):
            continue
        if e["side"] == "SHORT" and (entry >= stop):
            continue
        if (e["side"] == "LONG" and entry >= e["mid"]) or (e["side"] == "SHORT" and entry <= e["mid"]):
            continue
        r = r_of(style, e["H"], e["L"], e["C"], e["ema"], i0 + 1, e["side"],
                 entry, stop, e["mid"], e["hi"] if e["side"] == "LONG" else e["lo"])
        if r is None:
            continue
        risk = (entry - stop) if e["side"] == "LONG" else (stop - entry)
        rs.append(r - spread / risk)
        dates.append(e["sess"])
    return np.array(rs), np.array(dates)


def agg(r):
    if len(r) == 0:
        return None
    win = 100 * (r > 0).mean()
    gl = -r[r <= 0].sum()
    pf = r[r > 0].sum() / gl if gl > 0 else np.inf
    return dict(n=len(r), win=win, pf=pf, tot=r.sum(), avg=r.mean())


if __name__ == "__main__":
    df = dc.load_duka()
    S = sessions(df)
    print(f"{len(S)} sessions | {df.index[0]:%Y-%m-%d} -> {df.index[-1]:%Y-%m-%d}")

    # ---------------- entry timing x exit style ----------------
    print("\n" + "=" * 100)
    print("ENTRY TIMING (bars to wait after the reclaim close) x EXIT STYLE  — net of spread")
    print("=" * 100)
    styles = ["mid", "opp", "be_opp", "partial", "ema9"]
    waits = [0, 1, 2, 3, 5, 10]
    entries = []
    for D, day in S:
        e = build_entries(day, 0.10, 1, "15:00")
        if e:
            entries.append(e)
    print(f"entry candidates: {len(entries)}\n")
    hdr = f"{'style':9}" + "".join(f"{('+%dbar' % w) if w else 'now':>12}" for w in waits)
    print(hdr)
    best = []
    for st in styles:
        row = f"{st:9}"
        for w in waits:
            r, d = run(entries, st, w, SPREAD)
            a = agg(r)
            row += f"{(a['pf'] if a else float('nan')):12.2f}"
            if a:
                best.append((st, w, a))
        print(row)
    print("\n  cells are PF(net). Totals and win rates for the leading combos:")
    for st, w, a in sorted(best, key=lambda x: -x[2]["pf"])[:8]:
        print(f"    {st:9} +{w}bar  n={a['n']:4d}  win={a['win']:5.1f}%  PF={a['pf']:5.2f}  totR={a['tot']:+7.1f}")

    # ---------------- time filter ----------------
    print("\n" + "=" * 100)
    print("ENTRY CUT-OFF (how late may a sweep be traded?) — style=be_opp, wait=0")
    print("=" * 100)
    for last in ["09:00", "10:00", "11:00", "13:00", "15:00"]:
        ent = []
        for D, day in S:
            e = build_entries(day, 0.10, 1, last)
            if e:
                ent.append(e)
        r, d = run(ent, "be_opp", 0, SPREAD)
        a = agg(r)
        print(f"  last entry <= {last}   n={a['n']:4d}  win={a['win']:5.1f}%  PF={a['pf']:5.2f}  totR={a['tot']:+7.1f}")

    # ---------------- re-arm ----------------
    print("\n" + "=" * 100)
    print("RE-ARM: how many tests of a level may fail before the side is discarded?")
    print("=" * 100)
    for mt in [1, 2, 3]:
        ent = []
        for D, day in S:
            e = build_entries(day, 0.10, mt, "15:00")
            if e:
                ent.append(e)
        for st in ["mid", "be_opp"]:
            r, d = run(ent, st, 0, SPREAD)
            a = agg(r)
            print(f"  max_tests={mt}  style={st:7} n={a['n']:4d}  win={a['win']:5.1f}%  "
                  f"PF={a['pf']:5.2f}  totR={a['tot']:+7.1f}")

    # ---------------- train / test on the leading combo ----------------
    print("\n" + "=" * 100)
    print("TRAIN (2023-24) / TEST (2025-26) — leading combos")
    print("=" * 100)
    cands = [("be_opp", 0), ("be_opp", 2), ("partial", 0), ("opp", 0), ("mid", 0), ("ema9", 0)]
    for st, w in cands:
        r, d = run(entries, st, w, SPREAD)
        yrs = np.array([x.year for x in d])
        tr_ = agg(r[yrs <= 2024]); te = agg(r[yrs >= 2025])
        if not tr_ or not te:
            continue
        print(f"  {st:8} +{w}bar | train n={tr_['n']:3d} PF={tr_['pf']:5.2f} totR={tr_['tot']:+6.1f} "
              f"| test n={te['n']:3d} PF={te['pf']:5.2f} totR={te['tot']:+6.1f}")
