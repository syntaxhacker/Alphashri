#!/usr/bin/env python
"""Third-stage experiments: breakeven stop, time exit, ORB, trend + be."""
import json
from agent_D_micro1m import load, run_variant, metrics, prop_eval

ins = load("/tmp/opencode/duka_nq_1m.pkl")
oos = load("/tmp/opencode/duka_nq_2022_2024.pkl")
m_in = len(set(ins["date"])) / 21.0
m_oos = len(set(oos["date"])) / 21.0


def evalv(df, months, **kw):
    trades, _ = run_variant(df, **kw)
    return metrics(trades, months), {rp: prop_eval(trades, rp) for rp in (0.25, 0.5, 1.0)}


def show(name, v):
    mi, ei = evalv(ins, m_in, **v)
    mo, eo = evalv(oos, m_oos, **v)
    both = mi["avgR"] > 0 and mo["avgR"] > 0
    print(f"\n[{name}]{'  <== POSITIVE BOTH' if both else ''} {v}")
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
    # breakeven-stop breakout
    for be in (0.5, 1.0):
        out.append(show(f"breakout N20 mid be{be} rr2", dict(N=20, buf=0.25, stop_basis="mid", be_after_R=be)))
    # time exit
    for mb in (10, 30):
        out.append(show(f"breakout N20 mid time{mb}", dict(N=20, buf=0.25, stop_basis="mid", max_bars=mb)))
    # ORB
    for orm in (15, 30, 60):
        out.append(show(f"ORB {orm}m mid rr2", dict(or_min=orm, stop_basis="mid", rr=2.0, sess=("09:30", "15:45"))))
        out.append(show(f"ORB {orm}m extreme rr2", dict(or_min=orm, stop_basis="extreme", rr=2.0, sess=("09:30", "15:45"))))
    out.append(show("ORB 30m mid rr2 be1", dict(or_min=30, stop_basis="mid", rr=2.0, be_after_R=1.0, sess=("09:30", "15:45"))))
    out.append(show("ORB 30m mid rr3", dict(or_min=30, stop_basis="mid", rr=3.0, sess=("09:30", "15:45"))))
    # breakout + trend + breakeven
    out.append(show("breakout N20 mid ema200 be1", dict(N=20, buf=0.25, stop_basis="mid", ema_len=200, be_after_R=1.0)))
    # larger R via atr stop (1.0 ATR) with 2R
    out.append(show("breakout N20 atr1.0 rr2", dict(N=20, buf=0.25, stop_basis="atr", rr=2.0, atr_mult=0.0)))

    with open("/tmp/opencode/agent_D_grid3.json", "w") as f:
        json.dump(out, f, indent=2, default=str)
    print("\nsaved /tmp/opencode/agent_D_grid3.json")


if __name__ == "__main__":
    main()
