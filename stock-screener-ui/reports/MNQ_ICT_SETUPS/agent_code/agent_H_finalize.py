#!/usr/bin/env python
"""Consolidate agent H (kill-zone timing) into a clean deliverable + verdict."""
import json

IN = "/tmp/opencode/agent_H_result.json"
IS = "duka_nq_1m.pkl"
OOR = "duka_nq_2022_2024.pkl"

d = json.load(open(IN))
isr = {r["name"]: r for r in d[IS]["results"]}
oor = {r["name"]: r for r in d[OOR]["results"]}
names = [n for n in isr if n in oor]

rows = []
for n in names:
    a, b = isr[n]["metrics"], oor[n]["metrics"]
    pa, pb = isr[n]["prop"], oor[n]["prop"]
    cost_r = isr[n]["cfg"]["cost_r"]
    both = a["avgR"] > 0 and b["avgR"] > 0 and cost_r > 0
    rows.append(dict(
        variant=n, kill_zone=("ctrl" not in n), net_of_cost=cost_r > 0,
        both_periods_positive=both,
        IS=dict(n=a["n"], per_day=a["per_day"], win=a["win"], avgR=a["avgR"], PF=a["PF"],
                Rmonth=a["Rmonth"], pass_025=pa[0]["pass_rate"], pass_05=pa[1]["pass_rate"],
                pass_075=pa[2]["pass_rate"], med_days_05=pa[1]["median_days"]),
        OOR=dict(n=b["n"], per_day=b["per_day"], win=b["win"], avgR=b["avgR"], PF=b["PF"],
                 Rmonth=b["Rmonth"], pass_025=pb[0]["pass_rate"], pass_05=pb[1]["pass_rate"],
                 pass_075=pb[2]["pass_rate"], med_days_05=pb[1]["median_days"]),
    ))

# champion = best worst-period avgR (the only both-positive)
both_pos = [r for r in rows if r["both_periods_positive"]]
champ = max(both_pos, key=lambda r: min(r["IS"]["avgR"], r["OOR"]["avgR"])) if both_pos else None

# control vs kill-zone medians
kz = [r for r in rows if r["kill_zone"]]
ct = [r for r in rows if not r["kill_zone"]]

summary = dict(
    concept="Kill-zone timing",
    verdict="FAILED",
    question="Does restricting a simple first-signal to an ICT kill zone produce an edge that is "
             "positive in BOTH regimes (and does the kill zone add anything vs taking the same "
             "trigger all day)?",
    answer="No. 0 of 10 kill-zone variants and 0 of 4 all-day controls are positive in both "
           "regimes net of cost. Exactly one variant (r_london_break_long) is aggregate-positive "
           "in both periods, but it is NOT robust: its sign flips across sub-periods within each "
           "period, and the edge vanishes at cost >= 0.10R.",
    kill_zones=["London open 02:00-05:00 ET", "NY AM 08:30-11:00 ET",
                "Silver Bullet 10:00-11:00 ET", "Power hour 15:00-16:00 ET"],
    triggers=["break (first close beyond zone-open +/- buffer*ATR)",
              "fvg (first 3-candle fair-value gap after zone open)",
              "vwap (first session-VWAP reclaim/reject in the zone)",
              "firstcandle (direction of the zone's first candle)"],
    sl_tp="SL = atr_mult*ATR14 (small), TP = 2R; one position; conservative (stop before target); "
          "EOD flat 15:55 ET; cost = 0.05R round-turn",
    both_period_positive_variants=[r["variant"] for r in both_pos],
    champion_aggregate=champ,
    killzone_median_IS=round(sorted(r["IS"]["avgR"] for r in kz)[len(kz)//2], 4),
    control_median_IS=round(sorted(r["IS"]["avgR"] for r in ct)[len(ct)//2], 4),
    killzone_median_OOR=round(sorted(r["OOR"]["avgR"] for r in kz)[len(kz)//2], 4),
    control_median_OOR=round(sorted(r["OOR"]["avgR"] for r in ct)[len(ct)//2], 4),
    robustness_of_champion=dict(
        note="r_london_break_long (London 02:00-05:00 break, long-only, 2R, 1/day).",
        IS_halves=dict(first=+0.1473, second=-0.0991),
        OOR_halves=dict(first=-0.0234, second=+0.1421),
        IS_by_year=dict(y2025=+0.1476, y2026=-0.1304),
        OOR_by_year=dict(y2022=-0.0337, y2023=+0.0432, y2024=+0.2779),
        cost_sensitivity_avgR=dict(cost_0p00=+0.0738, cost_0p05=+0.0238,
                                   cost_0p10=-0.0262, cost_0p15=-0.0762),
        neighbour_params_flip=True,
    ),
    prop_conclusion="No config passes an eval reliably. The only both-positive variant needs "
                    "~22-31 median days at 0.5% risk to hit +$3,000 with PF ~1.03-1.09 -- i.e. the "
                    "pass relies on variance, and the trailing $2,000 DD ends most starts first.",
    caveats=[
        "VWAP anchored at the 18:00 ET futures session (grouped by session date); London/FVG use 1m.",
        "Volume field is normalised -> VWAP is a weighting proxy only.",
        "Cost modelled flat 0.05R; MNQ at a tight stop is worse (0.07-0.10R), which only strengthens "
        "the failure (edge already <0 at 0.10R).",
        "Conservative fill: stop checked before target within the same bar; one position at a time.",
        "Controls fix a bug where the all-day window first matched the evening of the same session "
        "(18:00 ET start + 24h clock wrap); controls are correctly bounded to RTH.",
        "21 variants tested -> multiple-comparison risk is high; the single both-period-positive "
        "result does not survive sub-period or cost stress, so it is treated as noise.",
    ],
    files=dict(script="/tmp/opencode/agent_H_killzone.py",
               robustness="/tmp/opencode/agent_H_robust.py",
               result="/tmp/opencode/agent_H_result.json"),
    variants_table=rows,
)

d["SUMMARY"] = summary
d["concept"] = "Kill-zone timing"
d["verdict"] = "FAILED"
json.dump(d, open(IN, "w"), indent=2)
print("wrote", IN)
print("both-period positive:", [r["variant"] for r in both_pos])
if champ:
    print("champion:", champ["variant"], "IS", champ["IS"]["avgR"], "OOR", champ["OOR"]["avgR"])
print(f"kill-zone median avgR  IS={summary['killzone_median_IS']}  OOR={summary['killzone_median_OOR']}")
print(f"control   median avgR  IS={summary['control_median_IS']}  OOR={summary['control_median_OOR']}")
