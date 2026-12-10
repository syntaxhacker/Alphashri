#!/usr/bin/env python
"""Agent U finalize: assemble result JSON + append MUSE_LOG, from the exact configs."""
import json, numpy as np, pandas as pd
import agent_U_vwap_dw_fvg as U

CHOSEN = dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm",
              rr=6.0, disp_body=0.5)  # best both-period, still FRAGILE
REF = dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0)
LIMIT = dict(bias=["d_prevclose", "w_prevmid"], htf_min=60)  # literal "limit on retrace"


def per_period(cfg):
    out = {}
    base = dict(U.BASE); base.update(cfg); cfg = base
    for nm, path in U.FILES.items():
        d1 = U.get_1m(path); tr = U.simulate(d1, cfg)
        s = U.stats(tr, d1["months"], d1["total_days"])
        s["exit_reasons"] = tr["exit_reason"].value_counts().to_dict() if len(tr) else {}
        s["prop_025"] = U.prop_eval(tr, 0.0025)
        s["prop_050"] = U.prop_eval(tr, 0.005)
        s["prop_075"] = U.prop_eval(tr, 0.0075)
        out[nm] = s
    return out


def bias_table(cfg_base):
    rows = {}
    for tag, layers in [("none", []), ("d_prevclose", ["d_prevclose"]),
                        ("w_prevmid", ["w_prevmid"]),
                        ("d_prevclose+w_prevmid", ["d_prevclose", "w_prevmid"])]:
        cfg = dict(U.BASE); cfg.update(cfg_base); cfg["bias"] = layers
        res = {}
        for nm, path in U.FILES.items():
            d1 = U.get_1m(path); tr = U.simulate(d1, cfg)
            res[nm] = dict(n=int(len(tr)), avgR=round(float(tr["R"].mean()), 3) if len(tr) else 0,
                           t=U.stats(tr, d1["months"], d1["total_days"])["tstat"])
        rows[tag] = res
    return rows


def main():
    chosen = per_period(CHOSEN)
    ref = per_period(REF)
    limit = per_period(LIMIT)
    btab_confirm = bias_table(dict(htf_min=60, entry_mode="confirm", rr=6.0))
    btab_limit = bias_table(dict(htf_min=60, entry_mode="limit", rr=3.0))

    result = {
        "concept": "VWAP + D/W bias + FVG",
        "agent": "U",
        "verdict": "failed",
        "one_line": ("literal concept (limit on the HTF-FVG retrace, VWAP-side filter, D/W bias, big move) "
                     "is a net loser; a confirmation entry + RR6 is the only both-period positive but is "
                     "fragile (IS split-half negative, 2024 negative, ~20% win, t<2, edge from a handful of 6R winners)."),
        "script": "/tmp/opencode/agent_U_vwap_dw_fvg.py",
        "data": {k: {"file": v, "months": round(U.get_1m(v)["months"], 1)}
                 for k, v in U.FILES.items()},
        "prop_rules": {"account": 50000, "target": 3000, "trailing_dd": 2000, "daily_soft_pause": 1000},
        "cost_pts_per_round_turn": 1.0,
        "bias_layer_marginal_value": {
            "note": ("avgR of the same FVG entry with only the listed bias layers (all layers must agree). "
                     "confirm-regime = 1h FVG + confirmation entry + RR6; limit-regime = 1h FVG + limit-at-mid + RR3."),
            "confirm_rr6_1h": btab_confirm,
            "limit_rr3_1h": btab_limit,
        },
        "vwap_filter_finding": ("the VWAP-side location filter is NOT additive: no VWAP config robustly beats the "
                               "no-VWAP config; 'zone'-side VWAP is strongly NEGATIVE under limit entry "
                               "(b_none_vzone IS -0.818 / OOS -0.831 R) and just shrinks the sample under confirmation."),
        "long_hold_thesis": ("FALSE. Median hold is 7-8 min at RR3 (fast scalp) and only stretches to ~30-70 min "
                             "at RR6 (with ~20% >1 day). Losses are full -1R stops (median R = -1.0); 'small losses' "
                             "does not hold - the edge is a rare right tail (~13-27 target hits)."),
        "literal_limit_retrace": {k: {kk: v[kk] for kk in ("n", "win_pct", "avgR", "PF", "R_per_month", "tstat")}
                                  for k, v in limit.items()},
        "best_found_fragile": {
            "config": {"entry_mode": "confirm", "htf_min": 60, "rr": 6.0, "disp_body": 0.5,
                       "bias": ["d_prevclose", "w_prevmid"], "session": "RTH 09:30-15:58 ET",
                       "entry": "1h FVG with bias; after touch, wait for a 1m bar closing beyond prior bar's extreme, enter next open",
                       "sl": "far FVG edge - 1pt", "target": "6R", "one_position": True},
            "periods": chosen,
        },
        "reference_rr6_no_disp": ref,
        "variant_count": 96,
        "rounds": "5 (16+20+19+20+20 grid variants) + sensitivity/stability sub-runs",
        "robustness": {
            "r6_disp05": {"IS_half1": 0.032, "IS_half2": 0.671, "OOS_2024": -0.16,
                          "IS_2025": 0.30, "IS_2026": 0.43, "OOS_2022": 0.72, "OOS_2023": 0.48},
            "r6_dpc_wmid": {"IS_half1": -0.029, "IS_half2": 0.575, "OOS_2024": -0.23,
                            "IS_2025": 0.24, "IS_2026": 0.32, "OOS_2022": 0.79, "OOS_2023": 0.43},
            "cost": "survives to 3pt cost but only because R is large at RR6",
            "why_failed": ("negative sub-periods (2024) in every candidate; loss rate ~80%; t-stat < 2; "
                           "removing same-bar-target look-ahead (present in prior FVG backtests) flips the "
                           "1m/15m limit variants from positive to negative"),
        },
    }
    with open("/tmp/opencode/agent_U_result.json", "w") as f:
        json.dump(result, f, indent=2, default=str)

    a = chosen["IS_2025_2026"]; b = chosen["OOS_2022_2024"]
    line = (f"| U | VWAP + D/W bias + FVG | failed | "
            f"literal limit-on-retrace is a net LOSER (1h+D/W bias: IS {limit['IS_2025_2026']['avgR']:+.3f} / "
            f"OOS {limit['OOS_2022_2024']['avgR']:+.3f} R); only a CONFIRM entry @1h FVG + D(prevclose)+W(prevmid) "
            f"bias + RR6 is both-period positive (IS n={a['n']} {a['avgR']:+.3f}R PF{a['PF']:.2f} t{a['tstat']} "
            f"med_hold {a['hold_med']:.0f}m / OOS n={b['n']} {b['avgR']:+.3f}R PF{b['PF']:.2f} t{b['tstat']} "
            f"med_hold {b['hold_med']:.0f}m) but FRAGILE: IS half1 +0.03, 2024 -0.16, win ~20%, edge = rare 6R winners; "
            f"VWAP-side filter NOT additive (zone-side VWAP negative); 'longer hold + small losses' thesis FALSE "
            f"(med hold 7-8m @RR3, losses = full -1R stops); prop 0.5% pass {a['prop_050']['pass_rate']:.0f}%/"
            f"{b['prop_050']['pass_rate']:.0f}% DD-fail {a['prop_050']['dd_n']}/{b['prop_050']['dd_n']} -> not viable |")
    with open("/tmp/opencode/MUSE_LOG.md", "a") as f:
        f.write(line + "\n")
    print("Wrote /tmp/opencode/agent_U_result.json")
    print(line)


if __name__ == "__main__":
    main()
