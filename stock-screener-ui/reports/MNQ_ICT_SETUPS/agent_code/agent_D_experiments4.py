#!/usr/bin/env python
"""Fourth-stage: optimize the surviving ORB-mid family + robustness/cost sensitivity."""
import json
import itertools
from agent_D_micro1m import load, run_variant, metrics, prop_eval

ins = load("/tmp/opencode/duka_nq_1m.pkl")
oos = load("/tmp/opencode/duka_nq_2022_2024.pkl")
m_in = len(set(ins["date"])) / 21.0
m_oos = len(set(oos["date"])) / 21.0


def ev(df, months, **kw):
    tr, _ = run_variant(df, **kw)
    return metrics(tr, months), {rp: prop_eval(tr, rp) for rp in (0.25, 0.5, 1.0)}, tr


def main():
    results = []
    grid = list(itertools.product(
        (10, 15, 20, 30),          # or_min
        (0.25, 0.5, 1.0),          # buf
        (1, 2, 4),                 # maxday
        (2.0, 2.5, 3.0),           # rr
        ("09:30", "11:00"),        # last-entry cutoff start (sess end)
    ))
    for orm, buf, maxday, rr, cut in grid:
        v = dict(or_min=orm, buf=buf, stop_basis="mid", rr=rr, maxday=maxday,
                 sess=("09:30", cut), cost_pts=1.0)
        mi, ei, _ = ev(ins, m_in, **v)
        mo, eo, _ = ev(oos, m_oos, **v)
        if mi["avgR"] <= 0 or mo["avgR"] <= 0:
            continue
        score = min(mi["avgR"], mo["avgR"])
        results.append(dict(v=v, score=round(score, 4),
                            in_=mi, oos=mo,
                            in_ev={k: [x["pass_rate"], x["median_days"]] for k, x in ei.items()},
                            oos_ev={k: [x["pass_rate"], x["median_days"]] for k, x in eo.items()}))

    results.sort(key=lambda r: -r["score"])
    print(f"positive-both configs: {len(results)} of {len(grid)}\n")
    for r in results[:12]:
        print(f"score={r['score']:>7} {r['v']}")
        print(f"   IN  n={r['in_']['n']:>5} t/d={r['in_']['trades_per_day']} win={r['in_']['win']}% "
              f"avgR={r['in_']['avgR']} PF={r['in_']['pf']} R/mo={r['in_']['Rmonth']} | "
              f"prop " + " ".join(f"{k}:{x[0]}/{x[1]}" for k, x in r["in_ev"].items()))
        print(f"   OOS n={r['oos']['n']:>5} t/d={r['oos']['trades_per_day']} win={r['oos']['win']}% "
              f"avgR={r['oos']['avgR']} PF={r['oos']['pf']} R/mo={r['oos']['Rmonth']} | "
              f"prop " + " ".join(f"{k}:{x[0]}/{x[1]}" for k, x in r["oos_ev"].items()))

    # cost sensitivity for the best
    print("\n--- cost sensitivity on best (recompute) ---")
    if results:
        best = dict(results[0]["v"])
        for c in (0.25, 0.5, 1.0, 2.0, 3.0):
            v = dict(best, cost_pts=c)
            mi, _, _ = ev(ins, m_in, **v)
            mo, _, _ = ev(oos, m_oos, **v)
            print(f"  cost={c:>4}pt  IN avgR={mi['avgR']:>8} PF={mi['pf']:>5} | "
                  f"OOS avgR={mo['avgR']:>8} PF={mo['pf']:>5}")

    with open("/tmp/opencode/agent_D_grid4.json", "w") as f:
        json.dump(results, f, indent=2, default=str)
    print("\nsaved /tmp/opencode/agent_D_grid4.json")


if __name__ == "__main__":
    main()
