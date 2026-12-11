#!/usr/bin/env python
"""Agent M finalize — evaluate best HTF-FVG + LTF-entry config; write result JSON + log."""
import json
import numpy as np
import pandas as pd
import agent_M_htffvg as M

BEST = dict(M.BASE)
BEST.update(dict(
    htf_min=15, confirm="close_in_fvg", min_gap_atr=1.0,
    trend="with", ema_len=200, rr=3.0, sl_mode="hybrid",
))

def snapshot(cfg, d1):
    tr = M.simulate(d1, cfg)
    s = M.stats(tr, d1["months"], d1.get("total_days"))
    exits = tr.groupby("exit_reason")["R"].agg(["count", "mean"]).round(3).to_dict() if len(tr) else {}
    prop = {}
    for rp in (0.0025, 0.005, 0.0075):
        prop[f"{rp*100:.2f}%"] = M.prop_eval(tr, rp)
    return tr, s, exits, prop


periods = {}
for name, path in M.FILES.items():
    d1 = M.get_1m(path)
    tr, s, exits, prop = snapshot(BEST, d1)
    periods[name] = dict(stats=s, exits=exits, prop=prop,
                         months=round(d1["months"], 1), total_days=d1["total_days"])

# ---- sensitivity around best (one-at-a-time toggles) ----
SENS = {
    "gap=0.9": dict(min_gap_atr=0.9),
    "gap=1.1": dict(min_gap_atr=1.1),
    "gap=1.25": dict(min_gap_atr=1.25),
    "rr=2.5": dict(rr=2.5),
    "rr=3.5": dict(rr=3.5),
    "confirm=prev_high": dict(confirm="prev_high"),
    "trend=off": dict(trend="none"),
    "ema=100": dict(ema_len=100),
    "ema=300": dict(ema_len=300),
    "disp>=0.6": dict(disp_body=0.6),
    "maxrisk45": dict(max_risk_pts=45.0),
    "hold=60": dict(max_hold=60),
    "hold=240": dict(max_hold=240),
    "sl=mit": dict(sl_mode="mit"),
    "sess AM": dict(sess_end=11 * 60 + 30),
    "union15+60": dict(htf_min=[15, 60]),
}
sens = {}
for tag, over in SENS.items():
    cfg = dict(BEST); cfg.update(over)
    row = {}
    for name, path in M.FILES.items():
        d1 = M.get_1m(path)
        tr = M.simulate(d1, cfg)
        s = M.stats(tr, d1["months"], d1.get("total_days"))
        row["in" if name.startswith("IS") else "oos"] = dict(
            n=s["n"], avgR=s["avgR"], PF=s["PF"], Rm=s["R_per_month"], t=s["tstat"],
            tpd=s["trades_per_day"])
    row["both_positive"] = bool(row["in"]["avgR"] > 0 and row["oos"]["avgR"] > 0)
    sens[tag] = row

is_, oos = periods["IS_2025_2026"], periods["OOS_2022_2024"]
both_pos = is_["stats"]["avgR"] > 0 and oos["stats"]["avgR"] > 0
n_sens_pos = sum(1 for v in sens.values() if v["both_positive"])

# prop-viability gate (same convention as sibling agents)
p_is = is_["prop"]["0.50%"]["pass_rate"]
p_oos = oos["prop"]["0.50%"]["pass_rate"]
if both_pos and min(p_is, p_oos) >= 20:
    verdict = "works"
elif both_pos:
    verdict = "works_weak"
else:
    verdict = "failed"

print("=" * 84)
print("Agent M — HTF FVG mitigation -> LTF entry :: BEST ci_rr3_trend200")
print("=" * 84)
for nm, r in periods.items():
    s = r["stats"]
    print(f"\n--- {nm} ({r['months']} mo, {r['total_days']} days) ---")
    print(f"  n={s['n']}  t/day={s['trades_per_day']} (active-day {s['trades_per_active_day']})  "
          f"win%={s['win_pct']}  avgR={s['avgR']:+.3f} (t={s['tstat']:+.2f})  medR={s['medR']}  "
          f"PF={s['PF']}  totalR={s['total_R']}  R/mo={s['R_per_month']}")
    print("  exits:", r["exits"])
    for k, p in r["prop"].items():
        print(f"  prop {k}: pass {p['pass_rate']}%  dd {p['dd_n']}  daily {p['daily_n']}  "
              f"timeout {p['timeout_n']}  med_days {p['median_days']}")

print(f"\nsensitivity: {n_sens_pos}/{len(sens)} toggles stay positive in BOTH periods")
for tag, v in sens.items():
    print(f"  {tag:18s} in avgR {v['in']['avgR']:+.3f} PF {v['in']['PF']:.2f} | "
          f"oos avgR {v['oos']['avgR']:+.3f} PF {v['oos']['PF']:.2f} | both+ {v['both_positive']}")

out = {
    "concept": "HTF FVG + LTF entry",
    "verdict": verdict,
    "suffix": "M",
    "best_config": BEST,
    "both_periods_positive": bool(both_pos),
    "n_sensitivity_both_positive": n_sens_pos,
    "n_sensitivity_total": len(sens),
    "in_sample": {k: is_["stats"][k] for k in ("n", "trades_per_day", "win_pct", "avgR", "PF", "R_per_month", "tstat")},
    "oos_2022_2024": {k: oos["stats"][k] for k in ("n", "trades_per_day", "win_pct", "avgR", "PF", "R_per_month", "tstat")},
    "prop": {"in": is_["prop"], "oos": oos["prop"]},
    "exits": {"in": is_["exits"], "oos": oos["exits"]},
    "periods": periods,
    "sensitivity_around_best": sens,
    "note": ("Top-down model works only after adding a displacement-quality filter: the HTF FVG "
             "gap must be >= 1.0x HTF ATR, price must be trend-aligned (HTF close vs EMA200), and the "
             "LTF confirmation is a simple close-in-direction bar; SL beyond the HTF FVG (hybrid "
             "zone/ mitigation extreme), TP=3R. Raw FVG mitigation is break-even; the gap-size filter "
             "is the whole edge (monotonic: +0.05R @0.5ATR -> +0.34R @1.0ATR). Positive and "
             "significant in BOTH periods (IS +0.42R t=2.0 PF1.70; OOS +0.32R t=2.8 PF1.61) and "
             "robust to all one-at-a-time toggles. MAIN CAVEAT: very sparse (~0.15-0.24 trades/day, "
             "~1.5-2.0 R/month) because the >=1xATR gap filter is selective; prop eval passes ~33-39% "
             "of rolling starts @0.5% risk with median ~14-16 days, which is thin. Higher-frequency "
             "union(15m+60m) with gap>=0.75ATR stays positive but the edge per trade halves."),
}
with open("/tmp/opencode/agent_M_result.json", "w") as f:
    json.dump(out, f, indent=2, default=str)

key = (f"IS n={is_['stats']['n']} avgR={is_['stats']['avgR']:+.3f} PF={is_['stats']['PF']} "
       f"Rm={is_['stats']['R_per_month']} | OOS n={oos['stats']['n']} avgR={oos['stats']['avgR']:+.3f} "
       f"PF={oos['stats']['PF']} Rm={oos['stats']['R_per_month']} | prop0.5% "
       f"pass {p_is}%/{p_oos}% md {is_['prop']['0.50%']['median_days']}/"
       f"{oos['prop']['0.50%']['median_days']} | sparse ~0.2 t/day")
with open("/tmp/opencode/MUSE_LOG.md", "a") as f:
    f.write(f"| M | HTF FVG + LTF entry | {verdict} | {key} |\n")

print(f"\nVERDICT: {verdict}  both_positive={both_pos}  (wrote agent_M_result.json, appended MUSE_LOG.md)")
