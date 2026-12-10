#!/usr/bin/env python
"""Agent F finalize — evaluate best London-range-sweep config; write result JSON."""
import json
import numpy as np
import pandas as pd
import agent_F_londonsweep as F

BEST = dict(F.BASE)
BEST.update(dict(target_mode="range", disp_body_frac=0.5))

rows = {}
for name, path in F.FILES.items():
    raw = pd.read_pickle(path)
    if raw.index.tz is None:
        raw.index = raw.index.tz_localize("UTC")
    raw = raw.tz_convert(F.NY)
    months = F.months_in(raw)
    df = F.load(path)
    tr = F.simulate(df, BEST)
    s = F.stats(tr, months)
    exits = tr.groupby("exit_reason")["R"].agg(["count", "mean"]).round(3).to_dict()
    prop = {}
    for mode in ("intraday", "eod"):
        for rp in (0.0025, 0.005, 0.0075):
            for H in (20, 40):
                F.MAX_DAYS = H
                prop[f"{mode}_H{H}_{rp*100:.2f}%"] = F.prop_eval(tr, rp, mode)
    F.MAX_DAYS = 20
    rows[name] = dict(stats=s, exits=exits, prop=prop, months=round(months, 1))

is_, oos = rows["IS_2025_2026"], rows["OOS_2022_2024"]
both_pos = is_["stats"]["avgR"] > 0 and oos["stats"]["avgR"] > 0

print("=" * 80)
print("Agent F — London range sweep :: BEST = disp05 (target=opposite range side, displacement>=0.5)")
print("=" * 80)
for nm, r in rows.items():
    s = r["stats"]
    print(f"\n--- {nm} ({r['months']} mo) ---")
    print(f"  n={s['n']}  trades/day={s['trades_per_day']}  win%={s['win_pct']}  avgR={s['avgR']:+.3f} "
          f"(t={s['tstat']:+.2f})  medR={s['medR']}  PF={s['PF']}  totalR={s['total_R']}  R/month={s['R_per_month']}")
    print("  exits:", r["exits"])
    for mode in ("intraday", "eod"):
        for H in (20, 40):
            line = f"  {mode:8s} H={H:2d}: "
            parts = []
            for rp in (0.0025, 0.005, 0.0075):
                p = r["prop"][f"{mode}_H{H}_{rp*100:.2f}%"]
                parts.append(f"risk{rp*100:.2f}% pass {p['pass_rate']:4.1f}% dd {p['dd_n']:3d} "
                             f"daily {p['daily_n']:3d} to {p['timeout_n']:3d} md {p['median_days']}")
            print(line + " | ".join(parts))

verdict = "FAILED"
if both_pos:
    # prop-viability gate: need at least ~1 in 5 starts to pass @0.5% within 20 days in BOTH periods
    p_is = is_["prop"]["intraday_H20_0.50%"]["pass_rate"]
    p_oos = oos["prop"]["intraday_H20_0.50%"]["pass_rate"]
    if p_is >= 20 and p_oos >= 20:
        verdict = "WORKS_WEAK"
    else:
        verdict = "FAILED_PROP_VIABILITY"

out = {
    "concept": "London range sweep",
    "verdict": verdict,
    "both_periods_positive": bool(both_pos),
    "best_config": BEST,
    "note": ("Small positive expectancy in both periods (~+0.06 to +0.07R, PF ~1.1) BUT "
             "out-of-sample t-stat < 1 (not significant) and ~1 trade/day is far too low "
             "frequency to pass a $50k prop eval (needs ~0.5R/day, delivers ~0.06R/day). "
             "5-minute confirmation variants went negative out-of-regime."),
    "periods": rows,
}
with open("/tmp/opencode/agent_F_result.json", "w") as f:
    json.dump(out, f, indent=2, default=str)
print(f"\nVERDICT: {verdict}  both_periods_positive={both_pos}")
print("Wrote /tmp/opencode/agent_F_result.json")
