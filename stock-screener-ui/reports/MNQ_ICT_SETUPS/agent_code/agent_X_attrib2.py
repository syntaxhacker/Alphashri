#!/usr/bin/env python
"""Persist geometry-vs-zone attribution for Agent X."""
import importlib.util, json
spec = importlib.util.spec_from_file_location("X", "/tmp/opencode/agent_X_orderblock.py")
X = importlib.util.module_from_spec(spec); spec.loader.exec_module(X)
base = dict(tf="5m", sess="rth", zone="full", tpR=2.0, cost_points=1.0, max_per_day=3)
out = {}
for g in ("ob", "alt", "disp"):
    for ef in (0.0, 0.5):
        c = X.cfg(**{**base, "geometry": g, "entry_frac": ef})
        mi = X.evaluate(X.FILES["in"], "5m", c)
        mo = X.evaluate(X.FILES["oos"], "5m", c)
        out[f"{g}_ef{ef}"] = dict(
            IN=dict(n=mi["n"], avgR=mi["avgR"], PF=mi["PF"], t=mi["t"]),
            OOS=dict(n=mo["n"], avgR=mo["avgR"], PF=mo["PF"], t=mo["t"]))
json.dump(out, open("/tmp/opencode/agent_X_attrib2.json", "w"), indent=1)
for k, v in out.items():
    print(k, "IN", v["IN"]["avgR"], "OOS", v["OOS"]["avgR"])
