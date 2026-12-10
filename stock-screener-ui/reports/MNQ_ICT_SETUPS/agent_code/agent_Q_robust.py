#!/usr/bin/env python
"""Robustness of Agent Q finalist confluence combos: half-splits + 2x cost."""
import numpy as np
import agent_Q_confluence as Q

FILES = {"in": "/tmp/opencode/duka_nq_1m.pkl",
         "oos": "/tmp/opencode/duka_nq_2022_2024.pkl"}

COMBOS = {
    "F4_highvol": ["F4_highvol"],
    "F4+F5disp": ["F4_highvol", "F5_disp_big"],
    "F4+F5disp+F1a": ["F4_highvol", "F5_disp_big", "F1a_htf1h"],
    "F7mid+F1a": ["F7_mid_session", "F1a_htf1h"],
    "F7mid+F5disp+F3nyam": ["F7_mid_session", "F5_disp_big", "F3_nyam"],
}


def halves(P, trades):
    sess = Q.sessions_of(P)
    mid = len(sess) // 2
    h1, h2 = set(sess[:mid]), set(sess[mid:])
    t1 = [t for t in trades if t["date"] in h1]
    t2 = [t for t in trades if t["date"] in h2]
    return (Q.metrics(t1, len(h1)), Q.metrics(t2, len(h2)))


print(f"{'combo':>22} | {'period':>3} | {'full avgR Rm':>16} | {'H1 avgR Rm':>16} | "
      f"{'H2 avgR Rm':>16} | {'cost2 avgR':>10}")
out = {}
for name, filters in COMBOS.items():
    out[name] = {}
    print(f"\n-- {name} ({'+'.join(filters)})")
    for tag, path in FILES.items():
        globals()  # noop
        Q.COST = 1.0
        P = Q.prepare(path)
        pred = lambda f, _fl=filters: all(Q.FILTERS[n](f) for n in _fl)
        tr = Q.simulate(P, pred)
        m = Q.metrics(tr, len(Q.sessions_of(P)))
        h1, h2 = halves(P, tr)
        base_cost = Q.COST
        Q.COST = 2.0
        tr2 = Q.simulate(P, pred)
        m2 = Q.metrics(tr2, len(Q.sessions_of(P)))
        Q.COST = base_cost
        out[name][tag] = dict(full=m, h1=h1, h2=h2, cost2=m2["avgR"])
        print(f"{name:>22} | {tag:>3} | {m['avgR']:+.3f} {m['Rm']:>+6.2f} | "
              f"{h1['avgR']:+.3f} {h1['Rm']:>+6.2f} | {h2['avgR']:+.3f} {h2['Rm']:>+6.2f} | "
              f"{m2['avgR']:+.3f}")

print("\n==== ROBUSTNESS VERDICT ====")
for name in COMBOS:
    i, o = out[name]["in"], out[name]["oos"]
    halves_ok = all(x["avgR"] > 0 for x in (i["h1"], i["h2"], o["h1"], o["h2"]))
    cost_ok = i["cost2"] > 0 and o["cost2"] > 0
    both = i["full"]["avgR"] > 0 and o["full"]["avgR"] > 0
    print(f"  {name:>22}: both={both} halves+={halves_ok} cost2+={cost_ok} "
          f"(minRm {min(i['full']['Rm'], o['full']['Rm']):+.2f})")

import json
with open("/tmp/opencode/agent_Q_robust.json", "w") as f:
    json.dump(out, f, indent=2, default=str)
print("\nSaved -> agent_Q_robust.json")
