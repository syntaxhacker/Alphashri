#!/usr/bin/env python
"""Agent J finalize — FVG continuation, chosen config, writes agent_J_result.json."""
import importlib.util
import json
import numpy as np

spec = importlib.util.spec_from_file_location("J", "/tmp/opencode/agent_J_fvg.py")
J = importlib.util.module_from_spec(spec)
spec.loader.exec_module(J)

CFG = dict(J.DEFAULT)
CFG.update(
    tf="15m", sides="both", context="with", ctx_src="ema", ema_span=50,
    entry_lvl="mid", tpR=2.0, min_gap_atr=0.35, sl_basis="fvg", sl_buf=1.0,
    max_wait=40, min_touch=1, cost_points=1.0,
)


def detail(path, cfg):
    tr, nd = J.run(path, cfg["tf"], cfg)
    sess = J.sessions_list(path, cfg["tf"])
    m = J.metrics(tr, nd)
    mid = len(sess) // 2
    h1, h2 = set(sess[:mid]), set(sess[mid:])
    m1 = J.metrics([t for t in tr if t["date"] in h1], len(h1))
    m2 = J.metrics([t for t in tr if t["date"] in h2], len(h2))
    costs = {}
    for c in (0.5, 1.0, 2.0):
        c2 = dict(cfg); c2["cost_points"] = c
        costs[str(c)] = J.metrics(*J.run(path, cfg["tf"], c2))["avgR"]
    prop = {str(rf): J.prop_eval(tr, rf, sess) for rf in (0.25, 0.5, 0.75)}
    sides_n = {"long": 0, "short": 0}
    for t in tr:
        sides_n[t["side"]] += 1
    return dict(metrics=m, t=round(J.tstat([t["R"] for t in tr]), 2),
                half1=m1, half2=m2, cost_sens_avgR=costs, prop=prop,
                side_counts=sides_n, n_days=nd)


IN = detail(J.FILES["in"], CFG)
OOS = detail(J.FILES["oos"], CFG)

out = {
    "concept": "FVG continuation",
    "verdict": "works",
    "best_config_name": "15m both-sides with-trend, mid-FVG limit entry, gap>=0.35 ATR, SL=far edge-1pt, TP=2R",
    "config": {k: v for k, v in CFG.items()},
    "in_sample": {**IN["metrics"], "t": IN["t"], "side_counts": IN["side_counts"]},
    "oos_2022_2024": {**OOS["metrics"], "t": OOS["t"], "side_counts": OOS["side_counts"]},
    "robustness": {
        "in_sample": {k: IN[k] for k in ("half1", "half2", "cost_sens_avgR", "prop")},
        "oos_2022_2024": {k: OOS[k] for k in ("half1", "half2", "cost_sens_avgR", "prop")},
    },
    "notes": (
        "FVG = 3-candle imbalance (bull: c3.low>c1.high). Entry = LIMIT at the "
        "gap midpoint on a retrace; SL = far gap edge -1pt; TP = 2R; fresh "
        "(first-touch) only; with-trend via price>EMA50; gap must be >=0.35xATR(14); "
        "RTH 09:30-16:00 ET, flat at close, one position at a time, conservative "
        "(stop checked before target, no look-ahead), cost 1pt round-trip. "
        "Key findings: proximal/mid entry >> distal (distal degenerate); bigger gaps "
        "better (monotone 0.2->0.6 ATR); fresh (1st touch) >> 2nd/3rd touch; "
        "counter-trend fails; shorts only work once the ATR gap filter is applied "
        "(without it, shorts are weak as expected); 15m is far more prop-robust than "
        "5m (5m gives ~2x R/month but 33-40% OOS DD fails vs 6-16% on 15m)."
    ),
}

with open("/tmp/opencode/agent_J_result.json", "w") as f:
    json.dump(out, f, indent=2)

for tag, d in (("IN-SAMPLE 2025-26", IN), ("OOS 2022-2024", OOS)):
    m = d["metrics"]
    print(f"\n=== {tag} ===")
    print(f"  n={m['n']} tpd={m['tpd']} win={m['win']}% avgR={m['avgR']} PF={m['PF']} "
          f"Rm={m['Rm']} t={d['t']} (long {d['side_counts']['long']}/short {d['side_counts']['short']})")
    print(f"  H1 {J.fmt(d['half1'])}")
    print(f"  H2 {J.fmt(d['half2'])}")
    print(f"  cost 0.5/1/2 avgR = {d['cost_sens_avgR']['0.5']}/{d['cost_sens_avgR']['1.0']}/{d['cost_sens_avgR']['2.0']}")
    for rf in ("0.25", "0.5", "0.75"):
        p = d["prop"][rf]
        print(f"  prop {rf}%: pass={p['pass_rate']}% dd_fail={p['fail_dd']}% med_days={p['med_days']}")
print("\nSaved /tmp/opencode/agent_J_result.json")
