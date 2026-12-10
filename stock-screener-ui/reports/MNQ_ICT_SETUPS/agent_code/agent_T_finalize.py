#!/usr/bin/env python
"""Agent T finalizer — assemble /tmp/opencode/agent_T_result.json for the
'HTF FVG high-RR + 1D bias' concept. Honest verdict: FAILED (thin RR2 iFVG
survivor, but the high-RR and 1D-bias theses are refuted and sub-period
robustness does not hold).
"""
import json
import numpy as np
import pandas as pd

import agent_T_htffvg_rr as T

BEST = dict(T.BASE)
BEST.update(dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0, bias="d_ema"))

out = {
    "concept": "HTF FVG high-RR + 1D bias",
    "agent": "T",
    "verdict": "failed",
    "verdict_note": (
        "The defining levers FAIL. Higher R:R (3-5) is not robust: only RR2 is "
        "positive in BOTH periods; RR3/4/5 lift the OOS avgR but destroy the IS "
        "edge. The 1D trend bias is neutral-to-harmful: on the raw family the only "
        "variant with BOTH in-sample halves positive is bias=none; the 'filtered' "
        "variants that look best overall are carried entirely by the 2026 regime "
        "(IS H1 2025 is negative). No config is positive across all sub-periods and "
        "none is prop-viable (OOS DD-fail 40-79% at 0.5%). A thin 1h iFVG RR2 "
        "survivor exists (~+0.11-0.15R) but it does not validate the concept."
    ),
    "best_config_name": "ifvg_gap0.5_disp0.6_rr2_dema (thin survivor)",
    "best_config": BEST,
}


def metrics_full(tr, d1):
    m = T.stats(tr, d1["months"], d1["total_days"])
    m["exits"] = tr["reason"].value_counts().to_dict() if len(tr) else {}
    if len(tr):
        t2 = tr.copy()
        t2["_m"] = pd.to_datetime(t2["date"]).dt.to_period("M").astype(str)
        ms = sorted(t2["_m"].unique())
        mid = len(ms) // 2
        h1 = T.stats(t2[t2["_m"].isin(ms[:mid])], 1, 1)
        h2 = T.stats(t2[t2["_m"].isin(ms[mid:])], 1, 1)
        m["half1"] = {k: h1[k] for k in ("n", "avgR", "PF")}
        m["half2"] = {k: h2[k] for k in ("n", "avgR", "PF")}
        t2["_y"] = pd.to_datetime(t2["date"]).dt.year
        yb = {}
        for y, g in t2.groupby("_y"):
            gl = -g[g["R"] <= 0]["R"].sum()
            yb[int(y)] = dict(n=int(len(g)), avgR=round(float(g["R"].mean()), 3),
                              PF=round(float(g[g["R"] > 0]["R"].sum() / gl), 2) if gl > 0 else 999.0)
        m["years"] = yb
    m["prop"] = {f"{rf*100:.2f}%": T.prop_eval(tr, rf) for rf in (0.0025, 0.005, 0.0075)}
    return m


# ---- 1) best config full metrics both periods ----
for tag, path in T.FILES.items():
    d1 = T.get_1m(path)
    tr = T.run(d1, BEST)
    m = metrics_full(tr, d1)
    key = "in_sample" if tag.startswith("IS") else "oos_2022_2024"
    out[key] = m

# ---- 2) RR vs hold vs edge table (surviving iFVG family) ----
fam = dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6)
rr_tbl = []
for rr in (2.0, 3.0, 4.0, 5.0):
    cfg = dict(T.BASE); cfg.update(fam); cfg["rr"] = rr
    row = {"rr": rr}
    for tag, path in T.FILES.items():
        d1 = T.get_1m(path)
        m = T.stats(T.run(d1, cfg), d1["months"], d1["total_days"])
        row["in" if tag.startswith("IS") else "oos"] = {
            k: m[k] for k in ("n", "win", "avgR", "PF", "Rm", "t",
                              "med_hold_bars", "med_hold_hours")}
    rr_tbl.append(row)
out["rr_vs_hold_vs_edge"] = rr_tbl

# ---- 3) bias comparison ----
bias_tbl = []
for name, bv, ema in (("none", "none", 20), ("d_ema20", "d_ema", 20),
                      ("d_ema50", "d_ema", 50), ("d_mom", "d_mom", 20),
                      ("d_dir", "d_dir", 20), ("d_open", "d_open", 20)):
    cfg = dict(T.BASE); cfg.update(fam); cfg["rr"] = 2.0
    cfg["bias"] = bv; cfg["bias_ema"] = ema
    row = {"bias": name}
    for tag, path in T.FILES.items():
        d1 = T.get_1m(path)
        tr = T.run(d1, cfg)
        m = metrics_full(tr, d1)
        row["in" if tag.startswith("IS") else "oos"] = {
            "n": m["n"], "avgR": m["avgR"], "PF": m["PF"], "Rm": m["Rm"],
            "half1_avgR": m.get("half1", {}).get("avgR"),
            "half2_avgR": m.get("half2", {}).get("avgR")}
    bias_tbl.append(row)
out["bias_comparison"] = bias_tbl

# ---- 4) one-at-a-time perturbations around the best (both-period robustness) ----
pert = {}
grid = {
    "gap0.4": dict(min_gap_atr=0.4), "gap0.6": dict(min_gap_atr=0.6),
    "disp0.4": dict(disp_body=0.4), "disp0.8": dict(disp_body=0.8),
    "ema50": dict(bias_ema=50), "htf2h": dict(htf_min=120),
    "cost2": dict(cost_pts=2.0), "bias_none": dict(bias="none"),
    "rr2.5": dict(rr=2.5), "entry_mid": dict(entry="mid"),
}
for pname, over in grid.items():
    cfg = dict(BEST); cfg.update(over)
    row = {}
    for tag, path in T.FILES.items():
        d1 = T.get_1m(path)
        m = T.stats(T.run(d1, cfg), d1["months"], d1["total_days"])
        row["in" if tag.startswith("IS") else "oos"] = {
            "n": m["n"], "avgR": m["avgR"], "PF": m["PF"], "Rm": m["Rm"]}
    row["both_positive"] = (row["in"]["avgR"] > 0 and row["oos"]["avgR"] > 0
                            and row["in"]["n"] >= 15 and row["oos"]["n"] >= 15)
    pert[pname] = row
out["perturbations"] = pert
out["n_perturb_both_positive"] = sum(1 for v in pert.values() if v["both_positive"])
out["n_perturb_total"] = len(pert)

with open("/tmp/opencode/agent_T_result.json", "w") as f:
    json.dump(out, f, indent=2, default=str)

# ---- console summary ----
print("=" * 90)
print("AGENT T — HTF FVG / iFVG high-RR + 1D bias — VERDICT: FAILED")
print("=" * 90)
for k in ("in_sample", "oos_2022_2024"):
    m = out[k]
    print(f"[{k}] n={m['n']} {m['tpd']}/d win={m['win']}% avgR={m['avgR']:+.3f} "
          f"PF={m['PF']} Rm={m['Rm']} t={m['t']} hold={m['med_hold_hours']}h "
          f"H1={m.get('half1')} H2={m.get('half2')} years={m.get('years')}")
print("\nRR vs HOLD vs EDGE (iFVG gap>=0.5 disp>=0.6 dema):")
for r in rr_tbl:
    i, o = r["in"], r["oos"]
    print(f"  RR{r['rr']:.0f}  IS n={i['n']:>4} win={i['win']:>4.1f}% avgR={i['avgR']:>+7.4f} "
          f"PF={i['PF']:.2f} hold={i['med_hold_hours']:.2f}h | OOS n={o['n']:>4} "
          f"win={o['win']:>4.1f}% avgR={o['avgR']:>+7.4f} PF={o['PF']:.2f} hold={o['med_hold_hours']:.2f}h")
print("\n1D BIAS on/off:")
for r in bias_tbl:
    print(f"  {r['bias']:>8} IS avgR={r['in']['avgR']:>+7.4f} H1={r['in']['half1_avgR']:>+7.4f} "
          f"H2={r['in']['half2_avgR']:>+7.4f} | OOS avgR={r['oos']['avgR']:>+7.4f}")
print(f"\nperturbations both-positive: {out['n_perturb_both_positive']}/{out['n_perturb_total']}")
print("\nSaved -> /tmp/opencode/agent_T_result.json")
