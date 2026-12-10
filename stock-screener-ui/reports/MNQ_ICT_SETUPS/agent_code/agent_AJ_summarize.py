#!/usr/bin/env python
"""Compact summarizer for agent_AJ_result.json."""
import json, sys

d = json.load(open("/tmp/opencode/agent_AJ_result.json"))
for P in ("IS", "OOS"):
    p = d.get(P)
    if not p:
        continue
    print(f"\n===== {P}  ({p.get('n_sessions')} sessions) =====")
    print("sleeve stats:")
    for k, v in p["sleeve_stats"].items():
        print(f"  {k:>3}: n={v['n']:>5} tpd={v['trades_per_day']:.2f} win={v['win_pct']:.1f}% "
              f"avgR={v['avgR']:+.3f} gross={v['avgR_gross']:+.3f} PF={v['pf']} sumR={v['sumR']} "
              f"medRisk={v['med_risk_pts']}pt costR={v['med_cost_R']}")
    print("ALONE:")
    for name, rr in p["sleeve_alone"].items():
        for rk, r in rr.items():
            print(f"  {name:>3} {rk}: pass {r['pass_pct']:>5}% dd {r['dd_fail_pct']:>5}% "
                  f"noend {r['no_end_pct']:>5}% md {str(r['med_days_pass']):>5} p90 {str(r['p90_days_pass']):>5} worstDD {r['worst_dd']}")
    print("PORTFOLIO:")
    for rk, variants in p["portfolio"].items():
        for vn, r in variants.items():
            print(f"  {vn:>24} {rk}: pass {r['pass_pct']:>5}% dd {r['dd_fail_pct']:>5}% "
                  f"noend {r['no_end_pct']:>5}% md {str(r['med_days_pass']):>5} p90 {str(r['p90_days_pass']):>5} worstDD {r['worst_dd']}")
    print(f"  corr dailyR {p['corr_daily_R']}  active {p['corr_daily_R_active_days']}")
    print(f"  contribution {p['contribution']}")
    print(f"  vol weights {p['vol_weights']}  daily_vol_R {p['daily_vol_R']}")
    nat = p.get("native_cost_sensitivity", {})
    print(f"  NATIVE-cost K avgR={nat.get('K_0.03R_avgR')}")
    for rk in ("0.25%", "0.50%", "0.75%"):
        if rk in nat.get("K_alone", {}):
            kk, pp = nat["K_alone"][rk], nat["port_equal"][rk]
            print(f"    {rk}: K alone pass {kk['pass_pct']}% md {kk['med_days_pass']} dd {kk['dd_fail_pct']}% "
                  f"| port equal pass {pp['pass_pct']}% md {pp['med_days_pass']} dd {pp['dd_fail_pct']}%")
print("\nVERDICT:", d.get("verdict"))
