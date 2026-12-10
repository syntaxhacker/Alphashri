#!/usr/bin/env python
"""Second-stage experiments: fade vs breakout, cost sensitivity, rr, trend filter."""
import json
import numpy as np
from agent_D_micro1m import load, run_variant, metrics, prop_eval

ins = load("/tmp/opencode/duka_nq_1m.pkl")
oos = load("/tmp/opencode/duka_nq_2022_2024.pkl")
m_in = len(set(ins["date"])) / 21.0
m_oos = len(set(oos["date"])) / 21.0


def evalv(df, months, **kw):
    trades, _ = run_variant(df, **kw)
    m = metrics(trades, months)
    ev = {rp: prop_eval(trades, rp) for rp in (0.25, 0.5, 1.0)}
    return m, ev


def show(name, v):
    mi, ei = evalv(ins, m_in, **v)
    mo, eo = evalv(oos, m_oos, **v)
    both = mi["avgR"] > 0 and mo["avgR"] > 0
    tag = "  <== POSITIVE BOTH" if both else ""
    print(f"\n[{name}] {v}{tag}")
    print(f"  IN  n={mi['n']:>6} t/d={mi['trades_per_day']:>5} win={mi['win']:>4}% "
          f"avgR={mi['avgR']:>7} PF={mi['pf']:>5} R/mo={mi['Rmonth']}")
    print(f"  OOS n={mo['n']:>6} t/d={mo['trades_per_day']:>5} win={mo['win']:>4}% "
          f"avgR={mo['avgR']:>7} PF={mo['pf']:>5} R/mo={mo['Rmonth']}")
    print("  IN  prop " + " ".join(f"{k}:{x['pass_rate']}/{x['median_days']}" for k, x in ei.items()))
    print("  OOS prop " + " ".join(f"{k}:{x['pass_rate']}/{x['median_days']}" for k, x in eo.items()))
    return dict(v=v, in_=mi, oos=mo,
                in_ev={k: [x["pass_rate"], x["median_days"]] for k, x in ei.items()},
                oos_ev={k: [x["pass_rate"], x["median_days"]] for k, x in eo.items()})


def main():
    out = []
    # 1. gross vs net (breakout baseline)
    out.append(show("breakout gross", dict(N=20, buf=0.25, stop_basis="mid", cost_pts=0.0)))
    # 2. FADE family
    for N in (10, 20, 30):
        out.append(show(f"fade N{N} atr rr2", dict(N=N, buf=0.25, stop_basis="atr", mode="fade", rr=2.0)))
    for rr in (1.0, 1.5, 3.0):
        out.append(show(f"fade N20 atr rr{rr}", dict(N=20, buf=0.25, stop_basis="atr", mode="fade", rr=rr)))
    out.append(show("fade N20 extreme rr2", dict(N=20, buf=0.25, stop_basis="extreme", mode="fade", rr=2.0)))
    out.append(show("fade N20 atr rr2 atr_mult1", dict(N=20, buf=0.25, stop_basis="atr", mode="fade", rr=2.0, atr_mult=1.0)))
    out.append(show("fade N20 atr rr2 ema200", dict(N=20, buf=0.25, stop_basis="atr", mode="fade", rr=2.0, ema_len=200)))
    out.append(show("fade N20 atr rr2 ema50", dict(N=20, buf=0.25, stop_basis="atr", mode="fade", rr=2.0, ema_len=50)))
    out.append(show("fade N20 atr rr2 cd5", dict(N=20, buf=0.25, stop_basis="atr", mode="fade", rr=2.0, cooldown=5)))
    out.append(show("fade N20 atr rr2 morning", dict(N=20, buf=0.25, stop_basis="atr", mode="fade", rr=2.0, sess=("09:35", "11:30"))))
    out.append(show("fade N20 atr rr2 afternoon", dict(N=20, buf=0.25, stop_basis="atr", mode="fade", rr=2.0, sess=("13:00", "15:45"))))
    out.append(show("fade N30 extreme rr2 atr_mult1", dict(N=30, buf=0.5, stop_basis="extreme", mode="fade", rr=2.0, atr_mult=1.0)))
    # 3. breakout + trend filter
    out.append(show("breakout N20 mid ema200", dict(N=20, buf=0.25, stop_basis="mid", ema_len=200)))
    out.append(show("breakout N20 mid atr_mult1.5", dict(N=20, buf=0.25, stop_basis="mid", atr_mult=1.5)))

    with open("/tmp/opencode/agent_D_grid2.json", "w") as f:
        json.dump(out, f, indent=2, default=str)
    print("\nsaved /tmp/opencode/agent_D_grid2.json")


if __name__ == "__main__":
    main()
