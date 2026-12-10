#!/usr/bin/env python
"""Agent AB — formal attribution + robustness for the SMT concept.

Attribution compares the REAL ES-divergence filter against:
  * none        : plain NQ sweep reversal (no ES condition)
  * invert      : ES CONFIRMS the new high (anti-divergence)
  * shuffle     : ES highs/lows randomly permuted
  * shift       : ES circularly shifted by N bars (shuffled-minute alignment)
  * random_entry: random entry bars at the same frequency (engine placebo)

If SMT carried information, `real` would beat all of these.  It does not.
"""
from __future__ import annotations
import json
import sys

import numpy as np
import pandas as pd

import agent_AB_smt as A


def run(cfg, pair):
    d1 = A.prepare(pair)
    tr = A.simulate(d1, cfg)
    s = A.stats(tr, d1["months"], d1["total_days"])
    s["prop_050"] = A.prop_eval(tr, 0.005)
    s["prop_025"] = A.prop_eval(tr, 0.0025)
    s["prop_075"] = A.prop_eval(tr, 0.0075)
    return s, tr


def random_entry_sim(d1, cfg, seed=1):
    """Placebo: pick a random bar per session in the same session gate, run the
    same CE market mechanics -> SL/TP walk.  Gives the unconditional baseline."""
    rng = np.random.default_rng(seed)
    n = d1["n"]
    gate = A._session_gate(d1, cfg)
    sess = d1["sess_code"]
    # pick one random gated bar per session
    picks = []
    for sc in np.unique(sess):
        idx = np.where((sess == sc) & gate)[0]
        if len(idx):
            picks.append(int(rng.choice(idx)))
    H = d1["H"]; L = d1["L"]; C = d1["C"]; O = d1["O"]; atr = d1["atr"]
    side_seq = rng.integers(0, 2, size=len(picks)) * 2 - 1
    trades = []
    for p, side in zip(picks, side_seq):
        i = p
        # CE entry: midpoint of next 2-bar leg after i
        j0 = i + 1
        if j0 + 1 >= n:
            continue
        lh = H[i:j0 + 2].max(); ll = L[i:j0 + 2].min()
        limit = (lh + ll) / 2.0
        extreme = H[i:j0 + 1].max() if side == -1 else L[i:j0 + 1].min()
        sl = extreme + cfg["sl_buf"] if side == -1 else extreme - cfg["sl_buf"]
        fill = None; eb = None
        for k in range(j0 + 1, min(j0 + 1 + cfg["limit_hold"], n)):
            if (H[k] >= limit - 1e-9) if side == -1 else (L[k] <= limit + 1e-9):
                fill = limit if (O[k] <= limit if side == -1 else O[k] >= limit) else O[k]
                eb = k
                break
        if fill is None:
            continue
        risk = (sl - fill) if side == -1 else (fill - sl)
        if risk < cfg["min_risk"] or risk > cfg["max_risk"]:
            continue
        tp = fill - cfg["rr"] * risk if side == -1 else fill + cfg["rr"] * risk
        start = sess[eb]; j = eb; exit_px = None; reason = None
        while j < n:
            if sess[j] != start or (j - eb) >= cfg["max_hold"]:
                exit_px = C[j - 1]; reason = "eod"; break
            if side == -1:
                if H[j] >= sl: exit_px = sl; reason = "stop"; break
                if L[j] <= tp: exit_px = tp; reason = "target"; break
            else:
                if L[j] <= sl: exit_px = sl; reason = "stop"; break
                if H[j] >= tp: exit_px = tp; reason = "target"; break
            j += 1
        if exit_px is None:
            exit_px = C[j - 1]; reason = "eod"
        pnl = (exit_px - fill) if side == 1 else (fill - exit_px)
        pnl -= cfg["cost_pts"]
        et = d1["ts"][eb]; xt = d1["ts"][min(j, n - 1)]
        hold_m = (xt - et).total_seconds() / 60.0
        trades.append(dict(R=pnl / risk, side=int(side), reason=reason,
                           hold_h=hold_m / 60.0, entry_ts=int(pd.Timestamp(et).value),
                           entry_time=str(et), close_date=str(xt.date())))
    tr = pd.DataFrame(trades)
    return A.stats(tr, d1["months"], d1["total_days"])


BEST = dict(A.BASE)
BEST.update(dict(entry="ce", k=3, rr=2.0, session="nyam", one_per_day=True,
                 cost_pts=1.0, sl_buf=1.0))


def line(nm, s):
    return (f"{nm:14s} n={s['n']:4d} t/d={s['trades_per_day']:.2f} win={s['win_pct']:4.1f}% "
            f"avgR={s['avgR']:+.3f} PF={s['PF']:.2f} Rm={s['R_per_month']:+.2f} t={s['tstat']:+.2f} "
            f"L={s['long_avgR']:+.2f} S={s['short_avgR']:+.2f}")


def attribution(cfg):
    variants = [
        ("real (SMT)", dict()),
        ("none (NQ-only)", dict(es_mode="none")),
        ("invert (confirm)", dict(es_mode="invert")),
        ("shuffle ES", dict(es_mode="shuffle")),
        ("shift ES +500", dict(es_mode="shift", es_shift=500)),
        ("shift ES +5000", dict(es_mode="shift", es_shift=5000)),
        ("shift ES -5000", dict(es_mode="shift", es_shift=-5000)),
    ]
    out = {}
    print("=" * 110)
    print("ATTRIBUTION (best SMT config, both regimes)")
    print("=" * 110)
    for nm, over in variants:
        c = dict(cfg); c.update(over)
        rec = {}
        for pair in A.FILES:
            d1 = A.prepare(pair)
            tr = A.simulate(d1, c)
            rec[pair] = A.stats(tr, d1["months"], d1["total_days"])
        out[nm] = rec
        print(f"  {line(nm+' IS', rec['IS_2025_2026'])}")
        print(f"  {line(nm+' OOS', rec['OOS_2022_2024'])}")
    # engine placebo
    print("-" * 110)
    rec = {}
    for pair in A.FILES:
        d1 = A.prepare(pair)
        rec[pair] = random_entry_sim(d1, cfg)
    out["random_entry"] = rec
    print(f"  {line('rand-entry IS', rec['IS_2025_2026'])}")
    print(f"  {line('rand-entry OOS', rec['OOS_2022_2024'])}")
    return out


def robustness(cfg):
    print("\n" + "=" * 110)
    print("ROBUSTNESS of best config (halves / years / +/- params)")
    print("=" * 110)
    sens = {}
    tests = [("base", {})]
    for k in (2, 3, 4, 5, 6, 8):
        tests.append((f"k={k}", dict(k=k)))
    for rr in (1.5, 2.0, 2.5, 3.0):
        tests.append((f"rr={rr}", dict(rr=rr)))
    for sb in (0.0, 0.5, 1.0, 2.0, 3.0):
        tests.append((f"sl_buf={sb}", dict(sl_buf=sb)))
    for ses in ("nyam", "am2", "rth", "all"):
        tests.append((f"sess={ses}", dict(session=ses)))
    for a in (0.0, 0.25, 0.5, 1.0):
        tests.append((f"legatr={a}", dict(min_leg_atr=a)))
    for cst in (0.5, 1.0, 2.0):
        tests.append((f"cost={cst}", dict(cost_pts=cst)))
    for pd in (False, True):
        tests.append((f"oneperday={pd}", dict(one_per_day=pd)))
    tests.append(("long_only", dict(direction="long")))
    tests.append(("short_only", dict(direction="short")))
    for tag, over in tests:
        c = dict(cfg); c.update(over)
        rec = {}
        for pair in A.FILES:
            d1 = A.prepare(pair)
            tr = A.simulate(d1, c)
            rec[pair] = A.stats(tr, d1["months"], d1["total_days"])
        a, b = rec["IS_2025_2026"], rec["OOS_2022_2024"]
        allh = (a["halves"]["h1"]["avgR"], a["halves"]["h2"]["avgR"],
                b["halves"]["h1"]["avgR"], b["halves"]["h2"]["avgR"])
        both = a["avgR"] > 0 and b["avgR"] > 0
        robust = all(x > 0 for x in allh)
        sens[tag] = dict(avgR_IS=a["avgR"], avgR_OOS=b["avgR"], n_IS=a["n"], n_OOS=b["n"],
                         both_pos=both, all_halves_pos=robust, halves=(a["halves"], b["halves"]),
                         years=(a["by_year"], b["by_year"]))
        print(f"  {tag:14s} avgR[{a['avgR']:+.3f},{b['avgR']:+.3f}] n[{a['n']:4d},{b['n']:4d}] "
              f"both+={both} all_halves+={robust}")
    nb = sum(1 for v in sens.values() if v["both_pos"])
    nr = sum(1 for v in sens.values() if v["all_halves_pos"])
    print(f"\n  {nb}/{len(sens)} both-regime positive; {nr}/{len(sens)} positive in ALL 4 halves")
    return sens


if __name__ == "__main__":
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    res = {}
    if which in ("all", "attr"):
        res["attribution"] = attribution(BEST)
    if which in ("all", "rob"):
        res["robustness"] = robustness(BEST)
    with open("/tmp/opencode/agent_AB_attr.json", "w") as f:
        json.dump(res, f, indent=2, default=str)
    print("\nWrote /tmp/opencode/agent_AB_attr.json")
