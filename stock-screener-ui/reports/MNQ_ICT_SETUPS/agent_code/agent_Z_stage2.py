import importlib.util, json, time, sys, itertools
import numpy as np

spec = importlib.util.spec_from_file_location("z", "/tmp/opencode/agent_Z_amd.py")
z = importlib.util.module_from_spec(spec); spec.loader.exec_module(z)
D = {k: z.Data(v) for k, v in z.FILES.items()}
print("loaded", flush=True)

g1 = {}
def san(m):
    return {k: (float(v) if isinstance(v, (np.floating, np.integer)) else v) for k, v in m.items()}

# top reversal families identified from the stage-1 landscape
fam = [
    ("asia", "rth_open", "mss_fvg", "opp", "align"),
    ("asia", "london", "mss_fvg", "opp", "align"),
    ("asia", "rth_open", "mss_fvg", "4sig", "align"),
    ("asia", "rth_open", "mss_fvg", "4R", "align"),
    ("asia", "rth_open", "close_inside", "opp", "align"),
    ("asia", "rth_open", "close_inside", "4sig", "align"),
    ("asia", "rth_open", "mss", "opp", "align"),
    ("asia", "rth_open", "mss", "4R", "align"),
    ("premkt", "rth_open", "mss_fvg", "opp", "align"),
    ("premkt", "rth_open", "mss_fvg", "4R", "align"),
    ("premkt", "rth_open", "close_inside", "opp", "align"),
    ("premkt", "rth_open", "close_inside", "4R", "align"),
    ("premkt", "rth_open", "mss", "4R", "align"),
    ("asia", "ny_am", "mss_fvg", "opp", "align"),
    ("asia", "ny_am", "close_inside", "4R", "align"),
]
# parameter perturbation sets
V = []
seen = set()
def add(c):
    if c["name"] in seen:
        return
    seen.add(c["name"]); V.append(c)

bufsets = [(0.10, 0.0, 1.0), (0.0, 0.0, 0.0), (0.25, 0.0, 1.0), (0.10, 0.0, 3.0), (0.0, 0.05, 0.0)]
revsets = [15, 30, 60, 90, 180, 600]
padset = [0.5, 1.0, 2.0, 4.0]
for (rt, kz, en, tg, bi) in fam:
    for (ba, br, bp) in bufsets:
        for rm in revsets:
            for pd in padset:
                nm = f"S2|{rt}|{kz}|{en}|{tg}|{bi}|ba{ba}|bp{bp}|rm{rm}|pd{pd}"
                add(z.cfg(nm, range_type=rt, kz=kz, entry=en, target=tg, bias=bi,
                          direction="reversal", buf_atr=ba, buf_rng=br, buf_pts=bp,
                          max_rev_min=rm, sl_pad=pd))
print("stage2 variants:", len(V), flush=True)

t0 = time.time()
res = {}
for i, c in enumerate(V):
    row = {}
    for k in ["IS_2025_2026", "OOS_2022_2024"]:
        t = z.add_cost_col(z.simulate(D[k], c), 1.0)
        row[k] = san(z.metrics(t, 1.0))
    res[c["name"]] = {"cfg": c, **row}
    if (i + 1) % 200 == 0:
        print(f"  {i+1}/{len(V)} {round(time.time()-t0,1)}s", flush=True)
print("done", round(time.time() - t0, 1), "s", flush=True)

both = []
for nm, r in res.items():
    a, b = r["IS_2025_2026"], r["OOS_2022_2024"]
    if a["n"] >= 30 and b["n"] >= 30 and a["avgR"] > 0 and b["avgR"] > 0:
        both.append((min(a["tstat"], b["tstat"]), a["avgR"] + b["avgR"], nm, a, b))
both.sort(reverse=True)
print(f"\nBOTH-POS: {len(both)}/{len(res)}")
for row in both[:30]:
    mt, s, nm, a, b = row
    print("  %-66s minT%+.2f | IS n%d aR%+.3f PF%.2f t%+.2f | OOS n%d aR%+.3f PF%.2f t%+.2f" % (nm, mt, a["n"], a["avgR"], a["PF"], a["tstat"], b["n"], b["avgR"], b["PF"], b["tstat"]))

json.dump({k: {"cfg": v["cfg"], **v["IS_2025_2026"],
               **{("OOS_" + kk): vv for kk, vv in v["OOS_2022_2024"].items()}} for k, v in res.items()},
          open("/tmp/opencode/agent_Z_grid_stage2.json", "w"), indent=0, default=str)
print("saved stage2")
