#!/usr/bin/env python
"""Agent X finalize — Order Block mitigation. Chosen config + robustness + prop."""
import importlib.util, json
import numpy as np
spec = importlib.util.spec_from_file_location("X", "/tmp/opencode/agent_X_orderblock.py")
X = importlib.util.module_from_spec(spec); spec.loader.exec_module(X)

# ------- chosen config: 5m, OB retrace to 50% mean threshold (CE), stop beyond
#         OB, fixed 2R, RTH session gate, no FVG requirement (OB-alone core).
CHOSEN = X.cfg(
    tf="5m", sw=3, ob_body_atr=0.2, break_mode="close", liq_look=240,
    disp_min_atr=0.0, require_fvg=False, geometry="ob", zone="full",
    entry_frac=0.5, sl_buf=1.0, sl_buf_atr=0.0, target="fixed", tpR=2.0,
    sess="rth", max_wait=40, max_hold=60, max_per_day=3, sides="both",
    cost_points=1.0,
)

TAGS = [("in_sample", "in"), ("oos_2022_2024", "oos")]


def detail(tag, path):
    tf = CHOSEN["tf"]
    tr, nd = X.run(path, tf, CHOSEN)
    days = X.day_list(path, tf)
    m = X.metrics(tr, nd)
    mid = len(days) // 2
    h1, h2 = set(days[:mid]), set(days[mid:])
    m1 = X.metrics([t for t in tr if t["date"] in h1], len(h1))
    m2 = X.metrics([t for t in tr if t["date"] in h2], len(h2))
    yrs = {}
    for t in tr:
        y = t["date"][:4]
        yrs.setdefault(y, []).append(t["R"])
    year = {y: dict(n=len(R), avgR=round(float(np.mean(R)), 3),
                    PF=round(float(sum(x for x in R if x > 0) / max(-sum(x for x in R if x <= 0), 1e-9)), 2))
            for y, R in sorted(yrs.items())}
    costs = {}
    for c in (0.5, 1.0, 2.0):
        c2 = dict(CHOSEN); c2["cost_points"] = c
        mm = X.metrics(*X.run(path, tf, c2))
        costs[str(c)] = dict(n=mm["n"], avgR=mm["avgR"], PF=mm["PF"])
    sides = {"long": [t for t in tr if t["side"] == 1],
             "short": [t for t in tr if t["side"] == -1]}
    side_m = {k: X.metrics(v, nd) for k, v in sides.items()}
    prop = {str(rf): X.prop_eval(tr, rf, days) for rf in (0.25, 0.5, 0.75)}
    reasons = {}
    for t in tr:
        reasons[t["reason"]] = reasons.get(t["reason"], 0) + 1
    return dict(metrics=m, t=round(X.tstat([t["R"] for t in tr]), 2), n_days=len(days),
                half1=m1, half2=m2, years=year, cost=costs, sides=side_m,
                prop=prop, reasons=reasons, _trades=tr, _days=days)


IN = detail("in_sample", X.FILES["in"])
OOS = detail("oos_2022_2024", X.FILES["oos"])


def summarize(d):
    m = d["metrics"]
    return dict(n=m["n"], tpd=m["tpd"], win=m["win"], avgR=m["avgR"], PF=m["PF"],
                Rm=m["Rm"], t=d["t"])


# ---------------- robustness: one-param perturbations --------------------
def pert(name, **over):
    c = dict(CHOSEN); c.update(over)
    try:
        mi = X.evaluate(X.FILES["in"], c["tf"], c)
        mo = X.evaluate(X.FILES["oos"], c["tf"], c)
    except Exception as e:
        return dict(param=name, err=str(e))
    return dict(param=name, in_n=mi["n"], in_avgR=mi["avgR"], in_PF=mi["PF"],
                oos_n=mo["n"], oos_avgR=mo["avgR"], oos_PF=mo["PF"],
                both=bool(mi["n"] >= 20 and mo["n"] >= 20 and mi["avgR"] > 0 and mo["avgR"] > 0))


PERT = []
for tf in ("5m", "15m"):
    PERT.append(pert(f"tf={tf}", tf=tf))
PERT.append(pert("require_fvg=T", require_fvg=True))
for d in (0.5, 1.0):
    PERT.append(pert(f"disp>={d}", disp_min_atr=d))
PERT.append(pert("zone=body", zone="body"))
for ef in (0.25, 0.75):
    PERT.append(pert(f"ef={ef}", entry_frac=ef))
for tp in (1.5, 2.5, 3.0):
    PERT.append(pert(f"tpR={tp}", tpR=tp))
for s in ("nyam", "all"):
    PERT.append(pert(f"sess={s}", sess=s))
for w in (20, 80):
    PERT.append(pert(f"max_wait={w}", max_wait=w))
for h in (20, 120):
    PERT.append(pert(f"max_hold={h}", max_hold=h))
for md in (1, 2, 5):
    PERT.append(pert(f"max_per_day={md}", max_per_day=md))
for sw in (2, 5):
    PERT.append(pert(f"sw={sw}", sw=sw))
for ob in (0.1, 0.35):
    PERT.append(pert(f"ob_body_atr={ob}", ob_body_atr=ob))
for b in (0.5, 2.0):
    PERT.append(pert(f"sl_buf={b}", sl_buf=b))
PERT.append(pert("sl_buf_atr=0.15", sl_buf_atr=0.15))
PERT.append(pert("break_mode=high", break_mode="high"))
PERT.append(pert("sides=long", sides="long"))
PERT.append(pert("sides=short", sides="short"))
for c in (0.5, 2.0):
    PERT.append(pert(f"cost={c}", cost_points=c))

n_both = sum(1 for p in PERT if p.get("both"))
print(f"PERTURBATIONS: {n_both}/{len(PERT)} positive-in-BOTH")

# ---------------- attribution -------------------------------------------
ATT = json.load(open("/tmp/opencode/agent_X_attrib.json"))
ATT2 = json.load(open("/tmp/opencode/agent_X_attrib2.json"))
DIAG = json.load(open("/tmp/opencode/agent_X_diag.json"))
ATTRIBUTION = {
    "zone_geometry_same_setups_ef0.5": {
        k: v for k, v in ATT2.items() if k.endswith("ef0.5")},
    "entry_depth_ef0.0_vs_0.5": ATT2,
    "ob_geometry_vs_controls": {
        "A_OB50": ATT.get("A OB50(CE)"), "B_DISP50": ATT.get("B DISP50"),
        "C_DISP_market": ATT.get("C DISP market"),
        "E_OB50_plus_FVG": ATT.get("E OB50 +FVG"),
        "F_DISP50_plus_FVG": ATT.get("F DISP50 +FVG"),
        "G_OB_proximal": ATT.get("G OB proximal"),
        "H_OB_body50": ATT.get("H OB body50"),
        "I_OB50_liq_target": ATT.get("I OB50 liq-tgt"),
        "J_OB50_disp1": ATT.get("J OB50 +disp1.0"),
    },
    "disp_only_no_OB": {k: v for k, v in ATT.items() if k.startswith("disp_only_")},
    "structure_break_on_off": {k: v for k, v in DIAG.items() if k.startswith("break_")},
    "placebo_market_matched_freq": {k: v for k, v in ATT.items() if k.startswith("placebo_")},
    "placebo_market_matched_risk": {k: v for k, v in DIAG.items() if k.startswith("placebo_mr_")},
    "summary": (
        "Dominant lever = ENTRY DEPTH, not the SMC structure. Proximal (first-touch) entry "
        "destroys the edge for every geometry (OB -0.76/-0.69R); the 50% mean-threshold (CE) "
        "entry is the edge. At the 50% level the OB candle beats the displacement bar "
        "(+0.191/+0.231 vs +0.054/+0.017R) and mildly beats an earlier counter-candle "
        "(+0.187/+0.151R) -> the zone is NOT pure decoration, but the swing-high 'structure break' "
        "itself is inert (break=none: +0.209/+0.230R, n 1215/1708). Displacement filter and FVG "
        "confluence are secondary amplifiers (OB+FVG +0.350/+0.285R, n 195/338). Market entry at the "
        "impulse close has no OOS edge. Random-entry placebos (matched frequency AND matched risk) "
        "average -0.06 to -0.09R (PF 0.88-0.91), positive in only 7-25% of 300 draws. So the edge is "
        "real and setup-driven but reduces to a deep 50% pullback into the last small counter-candle "
        "after a local momentum burst - not to the SMC 'liquidity sweep + structure break' narrative."
    ),
}

# ---------------- output -------------------------------------------------
def pack(d):
    return dict(**summarize(d), n_days=d["n_days"],
                half1_s=d["half1"], half2_s=d["half2"],
                years=d["years"], cost_sens=d["cost"],
                sides={k: dict(n=v["n"], avgR=v["avgR"], PF=v["PF"], win=v["win"])
                       for k, v in d["sides"].items()},
                exit_reasons=d["reasons"], prop=d["prop"])


out = {
    "concept": "Order Block (OB) mitigation / retest",
    "verdict": "works",
    "best_config": {
        "name": "5m OB retrace to 50% CE, stop beyond OB+1pt, TP 2R, RTH, OB-alone",
        "tf": CHOSEN["tf"], "swing_lookback": CHOSEN["sw"],
        "ob_min_body_atr": CHOSEN["ob_body_atr"], "structure_break": CHOSEN["break_mode"],
        "displacement_min_atr": CHOSEN["disp_min_atr"], "require_fvg": CHOSEN["require_fvg"],
        "zone": "full-range (entry at 50% mean threshold / CE)", "entry_frac": CHOSEN["entry_frac"],
        "stop": "OB low - 1.0pt", "target": "fixed 2R", "session": "RTH 09:30-16:00 ET",
        "max_per_day": CHOSEN["max_per_day"], "max_wait_bars": CHOSEN["max_wait"],
        "max_hold_bars": CHOSEN["max_hold"], "sides": "both", "cost_points": CHOSEN["cost_points"],
    },
    "variant_count": "384-config refinement grid + 96-config coarse grid + ~30 attribution/perturbation runs (~510 total)",
    "in_sample": pack(IN),
    "oos_2022_2024": pack(OOS),
    "attribution": ATTRIBUTION,
    "prop": {"in_sample": IN["prop"], "oos_2022_2024": OOS["prop"]},
    "robustness": {"perturbations": PERT, "n_positive_both": n_both, "n_total": len(PERT)},
    "wins_where": (
        "RTH session; deep (50% mean-threshold) retrace entry; OB geometry specifically "
        "(beats the same retrace on the displacement bar); FVG-confluence amplifies per-trade R "
        "(+0.35/+0.29 vs +0.19/+0.24 alone); requiring displacement (>=0.5-1.0 ATR) helps; "
        "fixed 2R target; longs and shorts both positive; all cost levels to 2pt."
    ),
    "loses_where": (
        "Proximal (first-touch) entry is catastrophic (-0.77/-0.68 R); market entry at the impulse "
        "close (no retrace) has no OOS edge; liquidity/next-swing target fails OOS (-0.04); "
        "NY-AM gate has weaker sample; all-day (no session gate) degrades."
    ),
    "notes": (
        "Bullish OB = last DOWN-close candle (body>=0.2xATR) immediately before an up bar whose CLOSE "
        "breaks the last confirmed swing high; symmetrical bearish. Entry = LIMIT at 50% mean threshold "
        "of the OB candle range (zone=full-range, entry_frac 0.5), stop = OB low/high -1pt, TP fixed 2R, "
        "one position, cost 1pt, flat 16:00 ET, conservative (stop-before-target, fill at limit or OPEN "
        "if gapped, order armed only on the bar AFTER the signal). Core OB-alone is positive in BOTH "
        "regimes with a large sample; placebos (random market entries at matched frequency) average "
        "-0.27R (PF~0.66) and are positive in 0-1% of 300 draws -> setup-driven, not a drift artifact. "
        "CRITICAL ATTRIBUTION: the zone is NOT decoration here -- at the 50% level the OB candle beats "
        "the displacement bar (IN +0.18/OOS +0.24 vs +0.01/+0.02), so the 'magnitude bar carries the "
        "info' claim is only half true: displacement sets context, the OB level is the better entry; "
        "entry depth is the dominant lever (proximal entry destroys the edge)."
    ),
}
json.dump(out, open("/tmp/opencode/agent_X_result.json", "w"), indent=2, default=str)

for tag, d in (("IS 2025-26", IN), ("OOS 2022-2024", OOS)):
    m = d["metrics"]
    print(f"\n=== {tag} === n={m['n']} tpd={m['tpd']} win={m['win']}% avgR={m['avgR']} "
          f"PF={m['PF']} Rm={m['Rm']} t={d['t']} days={d['n_days']}")
    print(f"  H1 {d['half1']}")
    print(f"  H2 {d['half2']}")
    print(f"  years {d['years']}")
    print(f"  cost {d['cost']}")
    print(f"  sides { {k:(v['n'],v['avgR']) for k,v in d['sides'].items()} }")
    print(f"  exits {d['reasons']}")
    for rf in ("0.25", "0.5", "0.75"):
        p = d["prop"][rf]
        print(f"  prop {rf}%: pass={p['pass_rate']}% ddfail={p['fail_dd']}% med={p['med_days']}")
print("\nPERTURB both-positive:", n_both, "/", len(PERT))
print("saved /tmp/opencode/agent_X_result.json")
