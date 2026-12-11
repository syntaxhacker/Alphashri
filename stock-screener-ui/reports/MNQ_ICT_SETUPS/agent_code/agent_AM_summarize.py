#!/usr/bin/env python
"""Summarise agent_AM_result.json -> verdict + monotonicity + MUSE_LOG row."""
import json, sys
import numpy as np

R = json.load(open("/tmp/opencode/agent_AM_result.json"))
M = R["matrix"]; G = R["both_regime_gate"]; P = R["parameter_stability"]
A = R["attribution"]; C = R["cost_sensitivity"]

INSTS = ["NQ", "ES", "XAU"]
REG = {"NQ": ["IS", "OOS"], "ES": ["IS", "OOS"], "XAU": ["IS"]}


def cell(sleeve, inst, reg, kind="base"):
    return M[sleeve].get(f"{inst}_{reg}", {}).get(kind, {})


print("=" * 100)
print("CROSS-INSTRUMENT MATRIX  (avgR / PF / t / n)")
print("=" * 100)
hdr = f"{'sleeve':8s} {'inst':5s} {'reg':4s} | {'base avgR':>9s} {'PF':>5s} {'t':>6s} {'n':>5s} | {'scaled avgR':>11s} {'PF':>5s}"
print(hdr)
for s in ("J_FVG", "X_OB", "K_iFVG"):
    for inst in INSTS:
        for reg in REG[inst]:
            b = cell(s, inst, reg); z = cell(s, inst, reg, "scaled")
            print(f"{s:8s} {inst:5s} {reg:4s} | {b['avgR']:>+9.4f} {b['PF']:>5.2f} {b['t']:>+6.2f} {b['n']:>5d} | "
                  f"{z['avgR']:>+11.4f} {z['PF']:>5.2f}")

print("\nBOTH-REGIME GATE:")
for s in ("J_FVG", "X_OB", "K_iFVG"):
    print(f"  {s:8s}", G[s])


def monotone(vals):
    """returns +1 all increasing, -1 all decreasing, 0 mixed."""
    v = list(vals)
    d = [np.sign(v[i + 1] - v[i]) for i in range(len(v) - 1)]
    if all(x >= 0 for x in d) and any(x > 0 for x in d):
        return "+"
    if all(x <= 0 for x in d) and any(x < 0 for x in d):
        return "-"
    return "0"


print("\nPARAMETER STABILITY (direction of avgR as param increases; + monotone up, - down, 0 mixed)")
for pname, rows in P.items():
    vals = list(rows.keys())
    print(f"  {pname}:")
    for inst in INSTS:
        for reg in REG[inst]:
            key = f"{inst}_{reg}"
            seq = [rows[v][key]["avgR"] for v in vals]
            print(f"     {inst}_{reg:3s} {vals} -> {[round(x,3) for x in seq]}  [{monotone(seq)}]")

print("\nATTRIBUTION:")
print("  J ctx (with vs counter):")
for c in A["J_ctx"]:
    print(f"    {c:8s}", {k: round(v["avgR"], 3) for k, v in A["J_ctx"][c].items()})
print("  X geometry:", {g: {k: round(v["avgR"], 3) for k, v in d.items()} for g, d in A["X_geometry"].items()})
print("  K direction:", {g: {k: round(v["avgR"], 3) for k, v in d.items()} for g, d in A["K_direction"].items()})

print("\nCOST SENSITIVITY (avgR at 0/0.5/1.0 pt):")
for s in ("J_FVG", "X_OB", "K_iFVG"):
    for inst in INSTS:
        for reg in REG[inst]:
            r = C[s][f"{inst}_{reg}"]
            print(f"  {s:8s} {inst}_{reg:3s} {r['0.0']:+.3f}/{r['0.5']:+.3f}/{r['1.0']:+.3f}")

# ---- verdict ----
j_es = cell("J_FVG", "ES", "IS")["avgR"] > 0 and cell("J_FVG", "ES", "OOS")["avgR"] > 0
x_es = cell("X_OB", "ES", "IS")["avgR"] > 0 and cell("X_OB", "ES", "OOS")["avgR"] > 0
k_es = cell("K_iFVG", "ES", "IS")["avgR"] > 0 and cell("K_iFVG", "ES", "OOS")["avgR"] > 0
print("\nVERDICT:", dict(J_ES_bothregime=j_es, X_ES_bothregime=x_es, K_ES_bothregime=k_es))
