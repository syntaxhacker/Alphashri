#!/usr/bin/env python
"""Finalize agent_Q_result.json with complete per-filter metrics (causal)."""
import json
import numpy as np
import agent_Q_confluence as Q

FILES = {"in": "/tmp/opencode/duka_nq_1m.pkl",
         "oos": "/tmp/opencode/duka_nq_2022_2024.pkl"}

PRE = {tag: Q.prepare(p) for tag, p in FILES.items()}
ND = {tag: len(Q.sessions_of(PRE[tag])) for tag in FILES}
SESS = {tag: Q.sessions_of(PRE[tag]) for tag in FILES}
BASE_TR = {}
Q.COST = 1.0
for tag in FILES:
    BASE_TR[tag] = Q.simulate(PRE[tag], None)


def run(names):
    out = {}
    for tag in FILES:
        pred = (lambda f, _n=names: all(Q.FILTERS[x](f) for x in _n)) if names else None
        tr = BASE_TR[tag] if not names else Q.simulate(PRE[tag], pred)
        m = Q.metrics(tr, ND[tag])
        m["t"] = round(Q.tstat([t["R"] for t in tr]), 2)
        out[tag] = m
        out[tag + "_tr"] = tr
    return out


base = run([])
baseR = {t: base[t]["avgR"] for t in ("in", "oos")}
baseRm = {t: base[t]["Rm"] for t in ("in", "oos")}

# ---- per-filter causal metrics -------------------------------------------
filters = {}
for name in Q.FILTERS:
    r = run([name])
    row = {}
    for tag in ("in", "oos"):
        m = r[tag]
        row[tag] = dict(n=m["n"], tpd=m["tpd"], win=m["win"], avgR=m["avgR"],
                        PF=m["PF"], Rm=m["Rm"], t=m["t"])
    row["d_avgR_in"] = round(r["in"]["avgR"] - baseR["in"], 4)
    row["d_avgR_oos"] = round(r["oos"]["avgR"] - baseR["oos"], 4)
    row["d_Rm_in"] = round(r["in"]["Rm"] - baseRm["in"], 2)
    row["d_Rm_oos"] = round(r["oos"]["Rm"] - baseRm["oos"], 2)
    row["both_avgR"] = row["d_avgR_in"] > 0 and row["d_avgR_oos"] > 0
    filters[name] = row
    print(f"{name:>17} IN {row['in']['avgR']:+.4f}/{row['in']['Rm']:+6.2f} "
          f"OOS {row['oos']['avgR']:+.4f}/{row['oos']['Rm']:+6.2f} "
          f"dRm {row['d_Rm_in']:+6.2f}/{row['d_Rm_oos']:+6.2f} both={row['both_avgR']}")

ranked = sorted(filters.items(), key=lambda kv: -min(kv[1]["d_Rm_in"], kv[1]["d_Rm_oos"]))
ranked_list = [dict(filter=n, min_dRm=round(min(v["d_Rm_in"], v["d_Rm_oos"]), 2),
                    d_Rm_in=v["d_Rm_in"], d_Rm_oos=v["d_Rm_oos"],
                    d_avgR_in=v["d_avgR_in"], d_avgR_oos=v["d_avgR_oos"],
                    both_avgR=v["both_avgR"]) for n, v in ranked]

# ---- best combinations ---------------------------------------------------
COMBOS = {
    "C_greedy_totalEV": ["F4_highvol"],
    "C_best_robust": ["F4_highvol", "F5_disp_big"],
    "C_disp_htf": ["F4_highvol", "F5_disp_big", "F1a_htf1h"],
    "C_midsession_htf": ["F7_mid_session", "F1a_htf1h"],
    "C_maxpertrade": ["F7_mid_session", "F5_disp_big", "F3_nyam"],
    "C_london_alt": ["F4_highvol", "F3_london"],
}
combos = {}
for name, fl in COMBOS.items():
    r = run(fl)
    entry = {"filters": fl}
    for tag in ("in", "oos"):
        m = r[tag]
        entry[tag] = dict(n=m["n"], tpd=m["tpd"], win=m["win"], avgR=m["avgR"],
                          PF=m["PF"], Rm=m["Rm"], t=m["t"])
        entry[tag]["prop"] = {str(rf): Q.prop_eval(r[tag + "_tr"], rf, SESS[tag])
                              for rf in (0.25, 0.5, 0.75)}
    combos[name] = entry
    i, o = entry["in"], entry["oos"]
    print(f"{name:>20} IN {i['avgR']:+.3f}/{i['Rm']:+5.1f} OOS {o['avgR']:+.3f}/{o['Rm']:+5.1f} "
          f"prop0.25 {i['prop']['0.25']['pass_rate']}/{o['prop']['0.25']['pass_rate']}")

base_prop = {tag: {str(rf): Q.prop_eval(BASE_TR[tag], rf, SESS[tag])
                   for rf in (0.25, 0.5, 0.75)} for tag in ("in", "oos")}

result = {
    "concept": "Confluence filter grid",
    "verdict": "works (thin) -- volatility-regime + mid-session + displacement confluences add robust EV in BOTH regimes; HTF-trend family and liquidity-sweep context do not. Prop-viability is marginal (trailing-DD driven).",
    "base_signal": "5m FVG-continuation, limit entry at proximal gap edge, SL beyond gap, TP=2R, both sides, 02:00-16:00 ET, cost 1.0pt",
    "base": {t: {k: base[t][k] for k in ("n", "tpd", "win", "avgR", "PF", "Rm", "t")} for t in ("in", "oos")},
    "base_prop": base_prop,
    "single_filters_causal": filters,
    "ranked_marginal_value": ranked_list,
    "combinations": combos,
    "method_note": "Per-filter marginal value measured CAUSALLY (filter applied at signal time, one position, no look-ahead). Post-hoc subset attribution on the same base trade stream overstates gains ~2x because signals overlap and compete for the single position slot.",
}
with open("/tmp/opencode/agent_Q_result.json", "w") as f:
    json.dump(result, f, indent=2, default=str)
print("\nSaved -> /tmp/opencode/agent_Q_result.json")
