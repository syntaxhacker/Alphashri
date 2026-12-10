import importlib.util, json, time, itertools, sys
import numpy as np

spec = importlib.util.spec_from_file_location("z", "/tmp/opencode/agent_Z_amd.py")
z = importlib.util.module_from_spec(spec); spec.loader.exec_module(z)

D = {k: z.Data(v) for k, v in z.FILES.items()}
print("loaded", {k: (len(d.idx), len(d.days)) for k, d in D.items()}, flush=True)

def sanitize(m):
    return {k: (float(v) if isinstance(v, (np.floating, np.integer)) else v) for k, v in m.items()}

def build(stage):
    V = []
    if stage == 1:
        combos = [("asia", k) for k in ["london", "ny_am", "rth_open"]] + \
                 [("premkt", k) for k in ["rth_open", "rth_all"]]
        for rt, kz in combos:
            for rb in ["body", "wick"]:
                for en in ["close_inside", "mss", "mss_fvg", "box"]:
                    for tg in ["opp", "2R", "3R", "4R", "2sig", "4sig"]:
                        for bi in ["none", "align", "inverse"]:
                            for di in ["reversal", "continuation"]:
                                nm = f"S1|{rt}|{kz}|{rb}|{en}|{tg}|{bi}|{di}"
                                V.append(z.cfg(nm, range_type=rt, kz=kz, range_by=rb,
                                               entry=en, target=tg, bias=bi, direction=di))
    return V

stage = int(sys.argv[1]) if len(sys.argv) > 1 else 1
V = build(stage)
print("variants", len(V), flush=True)

t0 = time.time()
res = {}
for i, c in enumerate(V):
    row = {}
    for k in ["IS_2025_2026", "OOS_2022_2024"]:
        t = z.simulate(D[k], c)
        t = z.add_cost_col(t, 1.0)
        row[k] = sanitize(z.metrics(t, 1.0))
    res[c["name"]] = {"cfg": c, **row}
    if (i + 1) % 200 == 0:
        print(f"  {i+1}/{len(V)} {round(time.time()-t0,1)}s", flush=True)
print("done", round(time.time() - t0, 1), "s", flush=True)

# find both-regime positive
both = []
for nm, r in res.items():
    a, b = r["IS_2025_2026"], r["OOS_2022_2024"]
    if a["n"] >= 30 and b["n"] >= 30 and a["avgR"] > 0 and b["avgR"] > 0:
        both.append((nm, a["n"], a["avgR"], a["PF"], a["tstat"], a["tpd"],
                     b["n"], b["avgR"], b["PF"], b["tstat"], b["tpd"]))
both.sort(key=lambda x: -(x[3] + x[8]))
print(f"\nBOTH-REGIME POSITIVE: {len(both)} / {len(res)}")
for row in both[:40]:
    print("  %-62s IS n%4d aR%+.3f PF%.2f t%+.2f %.2f/d | OOS n%4d aR%+.3f PF%.2f t%+.2f %.2f/d" % row)

json.dump({k: {"cfg": v["cfg"], **v["IS_2025_2026"], **{("OOS_" + kk): vv for kk, vv in v["OOS_2022_2024"].items()}} for k, v in res.items()},
          open(f"/tmp/opencode/agent_Z_grid_stage{stage}.json", "w"), indent=0, default=str)
print("saved stage", stage)
