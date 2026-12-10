import json
import numpy as np
import agent_AD_mss as A
import agent_AD_final as F

KEY = ("tf", "L", "require_disp", "entry_lvl", "sl_basis", "tpR",
       "label_filter", "ctx", "min_gap_atr", "session", "break_type", "max_per_day")

snap = json.load(open("agent_AD_search.json"))
cands = []
for e in snap[:60]:
    cfg = dict(A.DEFAULT); cfg.update(e["cfg"])
    rb = F.robustness(cfg)
    score = 0
    detail = {}
    for tag in ("in", "oos"):
        r = rb[tag]
        h1, h2 = r["half1"]["avgR"], r["half2"]["avgR"]
        yr = [v["avgR"] for v in r["years"].values()]
        c2 = r["cost_avgR"]["2.0"]
        score += (h1 > 0) + (h2 > 0) + sum(1 for y in yr if y > 0) + (c2 > 0)
        detail[tag] = dict(h1=round(h1, 3), h2=round(h2, 3),
                           years=[round(y, 3) for y in yr], c2=round(c2, 3))
    cands.append((score, e["minRm"], cfg, e, detail))

cands.sort(key=lambda x: (-x[0], -x[1]))
print("rank | score | minRm | config | detail")
for score, mrm, cfg, e, detail in cands[:18]:
    tag = {k: cfg[k] for k in KEY}
    print(f"\n[{score}] minRm={mrm:.2f} IN {e['IN']['avgR']:+.3f}/{e['IN']['PF']} OOS {e['OOS']['avgR']:+.3f}/{e['OOS']['PF']}")
    print("   ", tag)
    print("   ", detail)
