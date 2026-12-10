"""Finalize agent I: chosen config B-mb (midnight-open bias + first 25-min RTH
range breakout) + comparison anchors, net-of-cost metrics, per-year, prop eval."""
import sys, json
sys.path.insert(0, "/tmp/opencode")
import numpy as np, pandas as pd
from agent_I_gaps import Book, PATHS, run, metrics, nmonths, prop_multi
from agent_I_grid3 import sig_mb, per_year

Bs = {k: Book(v) for k, v in PATHS.items()}
DAYS = {k: int(np.isfinite(B.rth_o).sum()) for k, B in Bs.items()}


def full_metrics(A, B, tag, risk_pct=0.005, cost=4.0):
    R = A.R.values
    if len(R) == 0:
        return {}
    gp = R[R > 0].sum(); gl = -R[R < 0].sum()
    risk0 = 50000 * risk_pct
    net = R - cost / risk0
    n = len(R)
    return dict(
        n=n, days=B and DAYS[tag], tpd=round(n / DAYS[tag], 2),
        win_pct=round((R > 0).mean() * 100, 1),
        avgR_gross=round(R.mean(), 4), avgR_net=round(net.mean(), 4),
        PF_gross=round(gp / gl if gl else 99, 2),
        PF_net=round(net[net > 0].sum() / -net[net < 0].sum() if (net < 0).any() else 99, 2),
        sumR=round(R.sum(), 1),
        R_per_month=round(R.sum() / nmonths(B), 2),
        R_per_month_net=round(net.sum() / nmonths(B), 2),
        long_n=int((A.d == 1).sum()), short_n=int((A.d == -1).sum()),
    )


def report(label, fn, rp_cost=0.005):
    print(f"\n### {label}")
    res = {}
    for tag in ("IS", "OOS"):
        B = Bs[tag]
        A = run(B, fn(B)).sort_values("ts").reset_index(drop=True)
        m = full_metrics(A, B, tag, risk_pct=rp_cost)
        res[tag] = m
        print(f"  {tag}: {json.dumps(m)}")
    return res


if __name__ == "__main__":
    out = {}
    # chosen
    out["B-mb n25 rr2"] = report("B-mb n25 rr2 (CHOSEN)", lambda B: sig_mb(B, 25, 2.0))
    # verify per-year on chosen
    print("\nper-year stability B-mb n25 rr2:")
    for tag in ("IS", "OOS"):
        B = Bs[tag]
        A = run(B, sig_mb(B, 25, 2.0))
        g = per_year(A)
        print(tag); print(g)
    # anchors
    out["B-mb n20 rr2"] = report("B-mb n20 rr2", lambda B: sig_mb(B, 20, 2.0))
    out["B-mb n30 rr2"] = report("B-mb n30 rr2", lambda B: sig_mb(B, 30, 2.0))

    # prop eval on chosen
    print("\n### PROP EVAL chosen B-mb n25 rr2")
    prop_out = {}
    for tag in ("IS", "OOS"):
        B = Bs[tag]
        A = run(B, sig_mb(B, 25, 2.0)).sort_values("ts").reset_index(drop=True)
        pm = prop_multi(A)
        prop_out[tag] = pm
        print(f"  {tag}: {json.dumps(pm)}")

    json.dump({"chosen_metrics": out, "prop": prop_out},
              open("/tmp/opencode/agent_I_final_metrics.json", "w"), indent=1, default=str)
    print("\nwrote agent_I_final_metrics.json")
