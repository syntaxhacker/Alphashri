#!/usr/bin/env python
"""Consolidate agent_C runs into a clean deliverable with a both-period verdict."""
import json

IN = "/tmp/opencode/agent_C_result.json"
OUT = "/tmp/opencode/agent_C_result.json"

IS_KEY = "duka_nq_1m.pkl"
OOR_KEY = "duka_nq_2022_2024.pkl"

d = json.load(open(IN))
isr = {r["name"]: r for r in d[IS_KEY]["results"]}
oor = {r["name"]: r for r in d[OOR_KEY]["results"]}
common = [k for k in isr if k in oor]


def minavg(name):
    return min(isr[name]["metrics"]["avgR"], oor[name]["metrics"]["avgR"])


# champion = best worst-period avgR among cost-inclusive variants
costed = [k for k in common if "nocost" not in k]
champ = max(costed, key=minavg)
gross = max([k for k in common if "nocost" in k] or common, key=minavg)

table = []
for k in common:
    a, b = isr[k]["metrics"], oor[k]["metrics"]
    pa, pb = isr[k]["prop"][1], oor[k]["prop"][1]
    table.append(dict(
        variant=k,
        IS=dict(n=a["n"], per_day=a["per_day"], win=a["win"], avgR=a["avgR"], PF=a["PF"], Rmonth=a["Rmonth"],
                prop_pass_025=isr[k]["prop"][0]["pass_rate"], prop_pass_05=pa["pass_rate"],
                prop_pass_10=isr[k]["prop"][2]["pass_rate"], prop_median_days_05=pa["median_days"]),
        OOR=dict(n=b["n"], per_day=b["per_day"], win=b["win"], avgR=b["avgR"], PF=b["PF"], Rmonth=b["Rmonth"],
                 prop_pass_025=oor[k]["prop"][0]["pass_rate"], prop_pass_05=pb["pass_rate"],
                 prop_pass_10=oor[k]["prop"][2]["pass_rate"], prop_median_days_05=pb["median_days"]),
    ))
table.sort(key=lambda r: min(r["IS"]["avgR"], r["OOR"]["avgR"]), reverse=True)

summary = dict(
    idea="1-minute session-VWAP / EMA9 pullback continuation (NQ/MNQ), long-only above VWAP+EMA9, "
         "short-only below; entry on pullback touch then resume; stop ~1R (ATR or micro-swing); "
         "fixed 2R target; conservative sim (stop assumed before target); many trades/day.",
    data=dict(in_sample="duka_nq_1m.pkl (2025-01 -> 2026-10, 460 RTH days)",
              out_of_regime="duka_nq_2022_2024.pkl (2022-01 -> 2024-07, 641 RTH days)"),
    prop=dict(size=50_000, target=3_000, trailing_dd=2_000, daily_loss=1_000,
              daily_breaker=800, risk_levels_pct=[0.25, 0.5, 1.0]),
    cost_model="round-turn cost = 0.05R per trade (≈$9 on NQ / ≈$1.5 on MNQ vs a ~10-pt 1R stop)",
    champion_net_of_cost=champ,
    champion_config=isr[champ]["cfg"],
    champion_IS=isr[champ]["metrics"], champion_OOR=oor[champ]["metrics"],
    champion_prop_IS=isr[champ]["prop"], champion_prop_OOR=oor[champ]["prop"],
    best_gross_variant=gross,
    best_gross_IS=isr[gross]["metrics"], best_gross_OOR=oor[gross]["metrics"],
    verdict=("NO EXPLOITABLE EDGE. Gross expectancy of the raw signal is ~0 (win% tracks the "
             "RR break-even almost exactly: 50.0% at 1R, 40.5% at 1.5R, 33.9% at 2R -> a martingale). "
             "Conditioning (time-of-day, volatility, trend-day gates, prev-day bias) shifts things by "
             "only a few hundredths of R and does NOT generalise: the in-sample 'best' (open-window "
             "trend filter F09, +0.031R) turns negative out-of-regime (-0.033R). After a realistic "
             "0.05R round-turn cost every costed variant is negative in at least one period. "
             "Best net-of-cost variant still loses ~0.014R/trade in its worst period."),
    prop_conclusion=("Pass rate is only ~16-21% at 0.5% risk (median ~5-6 days) and is driven by "
                     "variance/luck, not edge -- with negative expectancy the majority of starts fail "
                     "the trailing-drawdown before reaching +$3,000. NOT viable for passing a $50k "
                     "eval in a few days."),
    caveats=[
        "Data volume field is normalised (not real contracts) -> usable for VWAP weighting only; "
        "absolute liquidity/spread assumptions are estimates.",
        "Costs modelled flat (0.05R). Real NQ/MNQ commissions+slippage vary; MNQ at a tight stop "
        "could be worse (0.07-0.10R), which only strengthens the negative verdict.",
        "Conservative fill assumption: stop checked before target within the same bar (else 2R wins "
        "would be inflated).",
        "EOD flat at 15:55; entries cut off 15:45; RTH only.",
        "No overnight/gap handling needed (flat intraday).",
        "Out-of-regime file is an earlier, higher-volatility regime; the absence of edge there "
        "indicates the weak in-sample 'edge' is noise/fit.",
    ],
    files=dict(script="/tmp/opencode/agent_C_vwap1m.py",
               explorer="/tmp/opencode/agent_C_explore.py",
               this="agent_C_result.json"),
    variants_table=table,
)

d["SUMMARY"] = summary
json.dump(d, open(OUT, "w"), indent=2)
print(f"champion (net of cost) = {champ}")
print("  IS :", isr[champ]["metrics"])
print("  OOR:", oor[champ]["metrics"])
print(f"best gross = {gross}")
print("  IS :", isr[gross]["metrics"])
print("  OOR:", oor[gross]["metrics"])
print("wrote", OUT)
