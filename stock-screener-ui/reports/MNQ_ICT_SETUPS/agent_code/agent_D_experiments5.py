#!/usr/bin/env python
"""Fifth-stage: bracket conservative vs optimistic fill; finalize candidates."""
import json
from agent_D_micro1m import load, run_variant, metrics, prop_eval

ins = load("/tmp/opencode/duka_nq_1m.pkl")
oos = load("/tmp/opencode/duka_nq_2022_2024.pkl")
m_in = len(set(ins["date"])) / 21.0
m_oos = len(set(oos["date"])) / 21.0


def ev(df, months, **kw):
    tr, _ = run_variant(df, **kw)
    return metrics(tr, months), {rp: prop_eval(tr, rp) for rp in (0.25, 0.5, 1.0)}


def row(name, v):
    mi, ei = ev(ins, m_in, **v)
    mo, eo = ev(oos, m_oos, **v)
    print(f"\n[{name}] {v}")
    print(f"  IN  n={mi['n']:>5} t/d={mi['trades_per_day']} win={mi['win']}% avgR={mi['avgR']:>8} "
          f"PF={mi['pf']:>5} R/mo={mi['Rmonth']}")
    print(f"  OOS n={mo['n']:>5} t/d={mo['trades_per_day']} win={mo['win']}% avgR={mo['avgR']:>8} "
          f"PF={mo['pf']:>5} R/mo={mo['Rmonth']}")
    print("  prop IN  " + " ".join(f"{k}:P{x['pass_rate']} med{x['median_days']}" for k, x in ei.items()))
    print("  prop OOS " + " ".join(f"{k}:P{x['pass_rate']} med{x['median_days']}" for k, x in eo.items()))
    return dict(name=name, v=v, in_=mi, oos=mo,
                in_ev={k: [x["pass_rate"], x["median_days"]] for k, x in ei.items()},
                oos_ev={k: [x["pass_rate"], x["median_days"]] for k, x in eo.items()})


def main():
    out = []
    best_orb = dict(or_min=20, buf=0.25, stop_basis="mid", rr=2.0, maxday=1,
                    sess=("09:30", "11:00"), cost_pts=1.0)
    for fill in ("conservative", "optimistic"):
        out.append(row(f"ORB20 mid fill={fill}", dict(best_orb, fill=fill)))
    out.append(row("ORB20 mid cost0", dict(best_orb, cost_pts=0.0)))
    # high-freq micro breakout
    for fill in ("conservative", "optimistic"):
        out.append(row(f"micro breakout N20 mid fill={fill}", dict(N=20, buf=0.25, stop_basis="mid", fill=fill)))
    out.append(row("micro breakout N20 mid cost0", dict(N=20, buf=0.25, stop_basis="mid", cost_pts=0.0)))
    # ORB 15 (positive both earlier)
    out.append(row("ORB15 mid rr2", dict(or_min=15, buf=0.25, stop_basis="mid", rr=2.0, sess=("09:30", "15:45"))))

    with open("/tmp/opencode/agent_D_grid5.json", "w") as f:
        json.dump(out, f, indent=2, default=str)
    print("\nsaved /tmp/opencode/agent_D_grid5.json")


if __name__ == "__main__":
    main()
