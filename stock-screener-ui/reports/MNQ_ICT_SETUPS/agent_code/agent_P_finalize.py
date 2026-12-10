#!/usr/bin/env python
"""Agent P finalize — robustness, attribution, prop for the HTF-trend + LTF sweep/FVG concept."""
import json
import numpy as np
import pandas as pd
import agent_P_htf_ltf as P

NY = None
CFGS = {
    # best honest CONFLUENCE (HTF trend + LTF sweep + FVG, CE retrace entry)
    "P_best_confluence_1m": dict(P.BASE, **dict(ltf=1, sl_mode="fvg", entry_level="ce")),
    "P_confluence_strict_1m": dict(P.BASE, **dict(ltf=1, sl_mode="fvg", entry_level="ce",
                                                 reclaim=True, swing_lb=20)),
    "P_best_confluence_5m": dict(P.BASE, **dict(ltf=5, sl_mode="fvg", entry_level="ce")),
    # CONTROL: same FVG-CE entry, NO sweep, NO HTF trend  (generic FVG retrace)
    "P_control_fvgce_only_1m": dict(P.BASE, **dict(ltf=1, sl_mode="fvg", entry_level="ce",
                                                   require_sweep=False, trend_mode="none")),
    "P_control_fvgce_only_5m": dict(P.BASE, **dict(ltf=5, sl_mode="fvg", entry_level="ce",
                                                   require_sweep=False, trend_mode="none")),
    # concept as literally stated (SL beyond the sweep, proximal/limit entry)
    "P_literal_sweepSL_1m": dict(P.BASE, **dict(ltf=1, sl_mode="sweep", entry_mode="limit")),
}


def halves(tr):
    if len(tr) == 0:
        return {}
    t = tr.sort_values("date")
    mid = len(t) // 2
    out = {}
    for nm, sub in (("h1", t.iloc[:mid]), ("h2", t.iloc[mid:])):
        R = sub["R"].values
        out[nm] = dict(n=len(R), win=round(100 * (R > 0).mean(), 1),
                       avgR=round(float(R.mean()), 3))
    return out


def peryear(tr):
    if len(tr) == 0:
        return {}
    out = {}
    for y, g in tr.groupby(pd.to_datetime(tr["date"]).dt.year):
        R = g["R"].values
        out[int(y)] = dict(n=len(R), avgR=round(float(R.mean()), 3))
    return out


def sides(tr):
    if len(tr) == 0:
        return {}
    out = {}
    for s, g in tr.groupby("side"):
        R = g["R"].values
        out[s] = dict(n=len(R), win=round(100 * (R > 0).mean(), 1), avgR=round(float(R.mean()), 3))
    out["exits"] = tr["exit_reason"].value_counts().to_dict()
    return out


def costsens(cfg):
    out = {}
    for c in (0.0, 0.5, 1.0, 1.5, 2.0):
        cfg2 = dict(cfg); cfg2["cost_pts"] = c
        r = {}
        for name, path in P.FILES.items():
            d1 = P.get_base(path, cfg.get("ltf", 1))
            tr = P.simulate(d1, cfg2)
            r[name] = round(float(tr["R"].mean()), 3) if len(tr) else None
        out[f"cost={c}"] = dict(IS=r["IS_2025_2026"], OOS=r["OOS_2022_2024"],
                                both_pos=r["IS_2025_2026"] is not None and r["OOS_2022_2024"] is not None
                                and r["IS_2025_2026"] > 0 and r["OOS_2022_2024"] > 0)
    return out


def run(cfg):
    res = {"config": {k: (v if not isinstance(v, np.generic) else v.item()) for k, v in cfg.items()}}
    trades = {}
    for name, path in P.FILES.items():
        d1 = P.get_base(path, cfg.get("ltf", 1))
        tr = P.simulate(d1, cfg)
        trades[name] = tr
        s = P.stats(tr, d1["months"], d1["total_days"])
        s["halves"] = halves(tr)
        s["per_year"] = peryear(tr)
        s["sides"] = sides(tr)
        s["prop_025"] = P.prop_eval(tr, 0.0025)
        s["prop_050"] = P.prop_eval(tr, 0.005)
        s["prop_075"] = P.prop_eval(tr, 0.0075)
        res[name] = s
    res["cost_sensitivity"] = costsens(cfg)
    a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
    res["both_positive"] = a["avgR"] > 0 and b["avgR"] > 0
    return res


if __name__ == "__main__":
    out = {}
    for name, cfg in CFGS.items():
        print("===", name)
        r = run(cfg)
        out[name] = r
        for p in ("IS_2025_2026", "OOS_2022_2024"):
            s = r[p]
            print(f"  {p:14s} n={s['n']:5d} t/d={s['trades_per_day']:.2f} win={s['win_pct']:.1f}% "
                  f"avgR={s['avgR']:+.3f} t={s['tstat']:+.2f} PF={s['PF']:.2f} R/mo={s['R_per_month']:+.1f}")
            print(f"      halves {s['halves']}  per-year {s['per_year']}")
            print(f"      prop 0.5% pass={s['prop_050']['pass_rate']}% dd={s['prop_050']['dd_n']} md={s['prop_050']['median_days']}")
        print("  cost:", {k: (v["IS"], v["OOS"]) for k, v in r["cost_sensitivity"].items()})
        print("  both_positive:", r["both_positive"])
    with open("/tmp/opencode/agent_P_final.json", "w") as f:
        json.dump(out, f, indent=2, default=str)
    print("wrote /tmp/opencode/agent_P_final.json")
