#!/usr/bin/env python
"""Finalize Agent D: run headline configs, significance stats (t-stat, bootstrap CI),
prop eval with a longer horizon, and write /tmp/opencode/agent_D_result.json."""
import json
import numpy as np
from agent_D_micro1m import load, run_variant, metrics, prop_eval

rng = np.random.default_rng(7)
ins = load("/tmp/opencode/duka_nq_1m.pkl")
oos = load("/tmp/opencode/duka_nq_2022_2024.pkl")
m_in = len(set(ins["date"])) / 21.0
m_oos = len(set(oos["date"])) / 21.0


def stats(tr, months):
    Rs = np.array([t[1] for t in tr])
    if len(Rs) == 0:
        return {}
    t = Rs.mean() / (Rs.std(ddof=1) / np.sqrt(len(Rs))) if Rs.std(ddof=1) > 0 else 0.0
    boot = np.array([rng.choice(Rs, len(Rs), replace=True).mean() for _ in range(2000)])
    lo, hi = np.percentile(boot, [2.5, 97.5])
    m = metrics(tr, months)
    m["t_stat"] = round(float(t), 2)
    m["avgR_ci95"] = [round(float(lo), 4), round(float(hi), 4)]
    m["pct_positive_bars_placeholder"] = None
    return m


def full(name, v):
    tr_i, _ = run_variant(ins, **v)
    tr_o, _ = run_variant(oos, **v)
    return dict(name=name, params=v,
                in_sample=stats(tr_i, m_in), out_of_regime=stats(tr_o, m_oos),
                prop_h60={k: prop_eval(tr_i, k, 60) for k in (0.25, 0.5, 1.0)},
                prop_h120={k: prop_eval(tr_i, k, 120) for k in (0.25, 0.5, 1.0)},
                prop_oos_h60={k: prop_eval(tr_o, k, 60) for k in (0.25, 0.5, 1.0)},
                prop_oos_h120={k: prop_eval(tr_o, k, 120) for k in (0.25, 0.5, 1.0)})


def main():
    configs = {
        "PRIMARY_micro_breakout_N20_mid": dict(N=20, buf=0.25, stop_basis="mid"),
        "MICRO_N10_mid": dict(N=10, buf=0.25, stop_basis="mid"),
        "MICRO_N30_mid": dict(N=30, buf=0.25, stop_basis="mid"),
        "FADE_N20_2R": dict(N=20, buf=0.25, stop_basis="atr", mode="fade", rr=2.0),
        "BEST_ORB15_mid_2R": dict(or_min=15, buf=0.25, stop_basis="mid", rr=2.0, sess=("09:30", "15:45")),
        "ORB20_mid_2R_maxday1_cut11": dict(or_min=20, buf=0.25, stop_basis="mid", rr=2.0,
                                           maxday=1, sess=("09:30", "11:00")),
        "ORB30_mid_2R": dict(or_min=30, buf=0.25, stop_basis="mid", rr=2.0, sess=("09:30", "15:45")),
    }
    out = {k: full(k, v) for k, v in configs.items()}

    def prt(k, r):
        i, o = r["in_sample"], r["out_of_regime"]
        print(f"\n=== {k} ===")
        print(f"  IN  n={i['n']} t/d={i['trades_per_day']} win={i['win']}% avgR={i['avgR']} "
              f"CI={i['avgR_ci95']} t={i['t_stat']} PF={i['pf']} R/mo={i['Rmonth']}")
        print(f"  OOS n={o['n']} t/d={o['trades_per_day']} win={o['win']}% avgR={o['avgR']} "
              f"CI={o['avgR_ci95']} t={o['t_stat']} PF={o['pf']} R/mo={o['Rmonth']}")
        for tag, key in (("H60", "prop_h60"), ("H120", "prop_h120")):
            print(f"  prop IN {tag}: " + " ".join(
                f"{k}:P{v['pass_rate']}/med{v['median_days']}" for k, v in r[key].items()))

    for k, r in out.items():
        prt(k, r)

    with open("/tmp/opencode/agent_D_result.json", "w") as f:
        json.dump(out, f, indent=2, default=str)
    print("\nsaved /tmp/opencode/agent_D_result.json")


if __name__ == "__main__":
    main()
