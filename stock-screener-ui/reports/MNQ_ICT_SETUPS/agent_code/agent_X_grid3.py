#!/usr/bin/env python
"""Agent X refinement grid around OB retrace families."""
import importlib.util, itertools, json
spec = importlib.util.spec_from_file_location("X", "/tmp/opencode/agent_X_orderblock.py")
X = importlib.util.module_from_spec(spec); spec.loader.exec_module(X)

rows = []
combos = list(itertools.product(
    ["5m", "15m"],                 # tf
    [True, False],                 # require_fvg
    [0.0, 0.5, 1.0, 1.5],          # disp_min_atr
    ["full", "body"],              # zone
    [0.25, 0.5, 0.75],             # entry_frac
    [2.0, 3.0],                    # tpR
    ["rth", "nyam"],               # sess
))
print("combos", len(combos))
for tf, fvg, disp, zone, ef, tp, sess in combos:
    c = X.cfg(tf=tf, require_fvg=fvg, disp_min_atr=disp, zone=zone,
              entry_frac=ef, tpR=tp, sess=sess, target="fixed",
              max_per_day=3)
    mi = X.evaluate(X.FILES["in"], tf, c)
    mo = X.evaluate(X.FILES["oos"], tf, c)
    both = mi["n"] >= 40 and mo["n"] >= 40 and mi["avgR"] > 0 and mo["avgR"] > 0
    rows.append(dict(tf=tf, fvg=fvg, disp=disp, zone=zone, ef=ef, tp=tp, sess=sess,
                     in_n=mi["n"], inR=mi["avgR"], inPF=mi["PF"], int=mi["t"],
                     oos_n=mo["n"], oosR=mo["avgR"], oosPF=mo["PF"], oost=mo["t"], both=both))
rows.sort(key=lambda r: -(min(r["inR"], r["oosR"]) * 2 + r["int"] + r["oost"]))
print(f"configs={len(rows)} both-positive={sum(r['both'] for r in rows)}")
print(f"{'tf':>4}{'fvg':>6}{'disp':>5}{'zone':>6}{'ef':>5}{'tp':>5}{'sess':>6} | "
      f"{'in_n':>5}{'inR':>8}{'inPF':>6}{'int':>6} | {'oos_n':>6}{'oosR':>8}{'oosPF':>7}{'oost':>6}")
for r in rows[:30]:
    print(f"{r['tf']:>4}{str(r['fvg']):>6}{r['disp']:>5}{r['zone']:>6}{r['ef']:>5}{r['tp']:>5}{r['sess']:>6} | "
          f"{r['in_n']:>5}{r['inR']:>8.3f}{r['inPF']:>6.2f}{r['int']:>6.2f} | "
          f"{r['oos_n']:>6}{r['oosR']:>8.3f}{r['oosPF']:>7.2f}{r['oost']:>6.2f}")
json.dump(rows, open("/tmp/opencode/agent_X_grid3.json", "w"), indent=1)
print("saved grid3")
