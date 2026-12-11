#!/usr/bin/env python
"""Agent X coarse grid — OB mitigation variants."""
import importlib.util, itertools, json
spec = importlib.util.spec_from_file_location("X", "/tmp/opencode/agent_X_orderblock.py")
X = importlib.util.module_from_spec(spec); spec.loader.exec_module(X)

rows = []
combos = list(itertools.product(
    ["15m", "5m"],            # tf
    ["full", "body", "ce"],   # zone
    [0.0, 0.5],               # entry_frac
    [False, True],            # require_fvg
    [0.0, 1.0],               # disp_min_atr
    ["rth", "nyam"],          # sess
))
for tf, zone, ef, fvg, disp, sess in combos:
    c = X.cfg(tf=tf, zone=zone, entry_frac=ef, require_fvg=fvg,
              disp_min_atr=disp, sess=sess, target="fixed", tpR=2.0)
    try:
        mi = X.evaluate(X.FILES["in"], tf, c)
        mo = X.evaluate(X.FILES["oos"], tf, c)
    except Exception as e:
        print("ERR", c, e); continue
    both = mi["n"] >= 30 and mo["n"] >= 30 and mi["avgR"] > 0 and mo["avgR"] > 0
    rows.append(dict(tf=tf, zone=zone, ef=ef, fvg=fvg, disp=disp, sess=sess,
                     in_n=mi["n"], in_avgR=mi["avgR"], in_PF=mi["PF"], in_t=mi["t"],
                     oos_n=mo["n"], oos_avgR=mo["avgR"], oos_PF=mo["PF"], oos_t=mo["t"],
                     both=both))
rows.sort(key=lambda r: -(r["in_avgR"] + r["oos_avgR"]))
print(f"configs={len(rows)}  both-positive={sum(r['both'] for r in rows)}")
print(f"{'tf':>4}{'zone':>6}{'ef':>5}{'fvg':>6}{'disp':>6}{'sess':>6} | "
      f"{'in_n':>5}{'inR':>8}{'inPF':>6}{'int':>6} | {'oos_n':>6}{'oosR':>8}{'oosPF':>7}{'oost':>6} | both")
for r in rows[:35]:
    print(f"{r['tf']:>4}{r['zone']:>6}{r['ef']:>5}{str(r['fvg']):>6}{r['disp']:>6}{r['sess']:>6} | "
          f"{r['in_n']:>5}{r['in_avgR']:>8.3f}{r['in_PF']:>6.2f}{r['in_t']:>6.2f} | "
          f"{r['oos_n']:>6}{r['oos_avgR']:>8.3f}{r['oos_PF']:>7.2f}{r['oos_t']:>6.2f} | {r['both']}")
json.dump(rows, open("/tmp/opencode/agent_X_grid1.json", "w"), indent=1)
print("saved grid1")
