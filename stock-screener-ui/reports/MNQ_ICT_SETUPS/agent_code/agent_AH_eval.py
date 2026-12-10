#!/usr/bin/env python
"""Agent AH -- full evaluation of shortlisted candidates (metrics, halves,
cost sensitivity, prop MFF50k, by-year) for both regimes."""
import json
import numpy as np
import agent_AH_fvg_plus as A

CANDS = [
    ("15m_base(J)",            dict(tf="15m")),
    ("15m_mid+disp",           dict(tf="15m", mid_session=(630, 840), disp_body=0.5)),
    ("15m_vol+mid+disp+g.5",   dict(tf="15m", vol_gate=True, mid_session=(630, 840), disp_body=0.5, min_gap_atr=0.5)),
    ("10m_base",               dict(tf="10m")),
    ("5m_base",                dict(tf="5m")),
    ("5m_vol+mid",             dict(tf="5m", vol_gate=True, mid_session=(630, 840))),
    ("5m_vol+mid+disp",        dict(tf="5m", vol_gate=True, mid_session=(630, 840), disp_body=0.5)),
    ("5m_mid",                 dict(tf="5m", mid_session=(630, 840))),
    ("5m_vol+mid+g.5",         dict(tf="5m", vol_gate=True, mid_session=(630, 840), min_gap_atr=0.5)),
    ("3m_base",                dict(tf="3m")),
    ("3m_mid",                 dict(tf="3m", mid_session=(630, 840))),
    ("3m_vol",                 dict(tf="3m", vol_gate=True)),
    ("3m_vol+mid",             dict(tf="3m", vol_gate=True, mid_session=(630, 840))),
    ("3m_vol+mid+disp",        dict(tf="3m", vol_gate=True, mid_session=(630, 840), disp_body=0.5)),
    ("3m_mid+disp",            dict(tf="3m", mid_session=(630, 840), disp_body=0.5)),
    ("3m_vol+mid+g.5",         dict(tf="3m", vol_gate=True, mid_session=(630, 840), min_gap_atr=0.5)),
    ("3m_vol+mid+TP2.5",       dict(tf="3m", vol_gate=True, mid_session=(630, 840), tpR=2.5)),
    ("3m_vol+mid+disp+g.5",    dict(tf="3m", vol_gate=True, mid_session=(630, 840), disp_body=0.5, min_gap_atr=0.5)),
]

def full(cfg):
    out = {}
    for tag, path in A.FILES.items():
        tr, nd = A.run(path, cfg)
        sess = A.sessions_list(path, cfg["tf"])
        mid = len(sess) // 2
        h1, h2 = set(sess[:mid]), set(sess[mid:])
        m = A.metrics(tr, nd)
        m1 = A.metrics([t for t in tr if t["date"] in h1], len(h1))
        m2 = A.metrics([t for t in tr if t["date"] in h2], len(h2))
        cost = {}
        for cc in (0.5, 2.0):
            c2 = dict(cfg); c2["cost_points"] = cc
            trc, ndc = A.run(path, c2)
            cost[str(cc)] = A.metrics(trc, ndc)["avgR"]
        prop = {rf: A.prop_eval(tr, rf, sess) for rf in (0.25, 0.5, 0.75)}
        out[tag] = dict(m=m, h1=m1, h2=m2, cost=cost, prop=prop)
    return out

rows = []
for name, over in CANDS:
    cfg = dict(A.BASE); cfg.update(over)
    f = full(cfg)
    i, o = f["in"], f["oos"]
    both = i["m"]["avgR"] > 0 and o["m"]["avgR"] > 0
    halves = all(x["avgR"] > 0 for x in (i["h1"], i["h2"], o["h1"], o["h2"]))
    c2ok = i["cost"]["2.0"] > 0 and o["cost"]["2.0"] > 0
    p25i, p50i, p75i = (i["prop"][r]["pass_rate"] for r in (0.25, 0.5, 0.75))
    p25o, p50o, p75o = (o["prop"][r]["pass_rate"] for r in (0.25, 0.5, 0.75))
    dd50i = i["prop"][0.5]["dd_fail"]; dd50o = o["prop"][0.5]["dd_fail"]
    md50i = i["prop"][0.5]["med_days"]; md50o = o["prop"][0.5]["med_days"]
    minRm = min(i["m"]["Rm"], o["m"]["Rm"])
    rows.append(dict(name=name, cfg=cfg, f=f, both=both, halves=halves, c2=c2ok,
                     minRm=minRm))
    print(f"\n### {name}  both+={both} halves+={halves} cost2+={c2ok} minRm={minRm:.1f}")
    print(f"  IN  {A.fmt(i['m'])}")
    print(f"  OOS {A.fmt(o['m'])}")
    print(f"  H1 IN {A.fmt(i['h1'])} | H2 IN {A.fmt(i['h2'])}")
    print(f"  H1 OOS {A.fmt(o['h1'])} | H2 OOS {A.fmt(o['h2'])}")
    print(f"  cost .5/1/2 IN {i['cost']['0.5']}/{i['m']['avgR']}/{i['cost']['2.0']}"
          f" | OOS {o['cost']['0.5']}/{o['m']['avgR']}/{o['cost']['2.0']}")
    print(f"  prop IN  0.25 {p25i}% md{i['prop'][0.25]['med_days']} | 0.5 {p50i}% dd{dd50i}% md{md50i} | 0.75 {p75i}%")
    print(f"  prop OOS 0.25 {p25o}% md{o['prop'][0.25]['med_days']} | 0.5 {p50o}% dd{dd50o}% md{md50o} | 0.75 {p75o}%")

json.dump(rows, open("/tmp/opencode/agent_AH_cand_eval.json", "w"),
          indent=2, default=lambda o: o.item() if hasattr(o, "item") else str(o))
print("\nSaved -> agent_AH_cand_eval.json")
