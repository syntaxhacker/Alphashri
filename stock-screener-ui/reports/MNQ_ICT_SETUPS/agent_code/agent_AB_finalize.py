#!/usr/bin/env python
"""Agent AB — finalize: run the chosen SMT config, both-regime metrics, full
attribution, prop eval, and write agent_AB_result.json + one MUSE_LOG.md row.

Run: .venv/bin/python /tmp/opencode/agent_AB_finalize.py
"""
from __future__ import annotations
import json

import numpy as np

import agent_AB_smt as A
import agent_AB_attr as AT

BEST = dict(A.BASE)
BEST.update(dict(
    smt_mode="sweep", entry="ce", k=3, rr=2.0, sl_buf=1.0,
    session="nyam", one_per_day=True, cost_pts=1.0, es_mode="real",
))


def full(cfg):
    out = {}
    for pair in A.FILES:
        d1 = A.prepare(pair)
        tr = A.simulate(d1, cfg)
        s = A.stats(tr, d1["months"], d1["total_days"])
        s["prop_025"] = A.prop_eval(tr, 0.0025)
        s["prop_050"] = A.prop_eval(tr, 0.005)
        s["prop_075"] = A.prop_eval(tr, 0.0075)
        out[pair] = s
    return out


def main():
    print("=" * 100)
    print("Agent AB — SMT divergence NQ/ES — FINAL")
    print(json.dumps(BEST, indent=1, default=str))
    print("=" * 100)
    res = full(BEST)
    for nm, s in res.items():
        print(f"\n{nm}: n={s['n']} {s['trades_per_day']:.2f}/d win={s['win_pct']}% "
              f"avgR={s['avgR']:+.3f} PF={s['PF']} R/mo={s['R_per_month']:+.2f} t={s['tstat']:+.2f}")
        print(f"   hold_med={s['median_hold_h']}h stop%={s['stop_rate']} tgt%={s['target_rate']} "
              f"L={s['long_avgR']} S={s['short_avgR']}")
        print(f"   halves={s['halves']} years={s['by_year']}")
        print(f"   prop .25%={s['prop_025']}\n        .50%={s['prop_050']}\n        .75%={s['prop_075']}")

    # ---------------- attribution ----------------
    print("\n" + "=" * 100)
    print("ATTRIBUTION")
    print("=" * 100)
    attrib = {}
    variants = [("real_SMT", {}), ("NQ_only", dict(es_mode="none")),
                ("ES_confirms_invert", dict(es_mode="invert")),
                ("shuffle_ES", dict(es_mode="shuffle")),
                ("shiftES_+500", dict(es_mode="shift", es_shift=500)),
                ("shiftES_+5000", dict(es_mode="shift", es_shift=5000)),
                ("shiftES_-5000", dict(es_mode="shift", es_shift=-5000)),
                ("strong_div_1ATR", dict(es_div_atr=1.0))]
    for nm, over in variants:
        c = dict(BEST); c.update(over)
        r = full(c)
        a, b = r["IS_2025_2026"], r["OOS_2022_2024"]
        attrib[nm] = dict(IS=dict(n=a["n"], win=a["win_pct"], avgR=a["avgR"], PF=a["PF"],
                                  R_per_month=a["R_per_month"], tstat=a["tstat"]),
                          OOS=dict(n=b["n"], win=b["win_pct"], avgR=b["avgR"], PF=b["PF"],
                                   R_per_month=b["R_per_month"], tstat=b["tstat"]))
        print(f"  {nm:18s} IS avgR={a['avgR']:+.3f} PF={a['PF']:.2f} Rm={a['R_per_month']:+.2f} | "
              f"OOS avgR={b['avgR']:+.3f} PF={b['PF']:.2f} Rm={b['R_per_month']:+.2f}")
    # random-entry placebo
    rec = {}
    for pair in A.FILES:
        rec[pair] = AT.random_entry_sim(A.prepare(pair), BEST)
    a, b = rec["IS_2025_2026"], rec["OOS_2022_2024"]
    attrib["random_entry_placebo"] = dict(
        IS=dict(n=a["n"], win=a["win_pct"], avgR=a["avgR"], PF=a["PF"]),
        OOS=dict(n=b["n"], win=b["win_pct"], avgR=b["avgR"], PF=b["PF"]))
    print(f"  {'random_entry':18s} IS avgR={a['avgR']:+.3f} PF={a['PF']:.2f} | "
          f"OOS avgR={b['avgR']:+.3f} PF={b['PF']:.2f}")

    a = res["IS_2025_2026"]; b = res["OOS_2022_2024"]
    verdict = "failed"   # both-regime gate passes, but attribution refutes SMT

    result = dict(
        concept="SMT divergence NQ/ES (Smart Money Technique 'crack in correlation')",
        verdict=verdict,
        best_config={
            "definition": ("classic SMT at a liquidity sweep: NQ takes a prior confirmed swing high "
                           "(k=3 fractal) while ES fails to take its prior swing high (lower high) -> "
                           "short NQ; symmetric for a lower low vs ES higher low -> long NQ"),
            "entry": "limit at the 50% CE of the reversal leg (base = confirm+1, wait 15m)",
            "sl": "beyond the sweep extreme +1 pt",
            "tp": "fixed 2R",
            "session": "NY-AM 09:30-12:00 ET", "one_per_day": True, "cost_pts": 1.0,
            "engine_params": {k: v for k, v in BEST.items()},
        },
        IS=dict(n=a["n"], trades_per_day=a["trades_per_day"], win_pct=a["win_pct"],
                avgR=a["avgR"], PF=a["PF"], R_per_month=a["R_per_month"], tstat=a["tstat"],
                median_hold_h=a["median_hold_h"], stop_rate=a["stop_rate"],
                target_rate=a["target_rate"], long_avgR=a["long_avgR"], short_avgR=a["short_avgR"],
                halves=a["halves"], by_year=a["by_year"],
                prop_025=a["prop_025"], prop_050=a["prop_050"], prop_075=a["prop_075"]),
        OOS=dict(n=b["n"], trades_per_day=b["trades_per_day"], win_pct=b["win_pct"],
                 avgR=b["avgR"], PF=b["PF"], R_per_month=b["R_per_month"], tstat=b["tstat"],
                 median_hold_h=b["median_hold_h"], stop_rate=b["stop_rate"],
                 target_rate=b["target_rate"], long_avgR=b["long_avgR"], short_avgR=b["short_avgR"],
                 halves=b["halves"], by_year=b["by_year"],
                 prop_025=b["prop_025"], prop_050=b["prop_050"], prop_075=b["prop_075"]),
        attribution=attrib,
        prop=dict(
            note="MFF $50k Builder; R=$125/$250/$375 at 0.25/0.5/0.75% risk per trade",
            IS=dict(p025=a["prop_025"], p050=a["prop_050"], p075=a["prop_075"]),
            OOS=dict(p025=b["prop_025"], p050=b["prop_050"], p075=b["prop_075"]),
        ),
        wins_where=(
            "The residual edge is a PLAIN NQ liquidity-sweep reversal (NOT SMT): after NQ sweeps a "
            "prior swing (k=3), short/long a limit at the 50% CE of the reversal leg, stop beyond the "
            "sweep extreme, 2R target. Both-regime positive (IS +0.447R/trade PF1.86 t6.28; OOS "
            "+0.378R PF1.69 t6.35), NY-AM and RTH, both directions (L+0.43/OOS+0.45, S+0.44/+0.41), "
            "robust to k=2..8, rr=1.5..3, sl_buf=0..3, cost<=2pt, holds ~2min, all halves and all 5 "
            "calendar years positive, and beats a random-entry placebo (IS -0.09R/OOS -0.20R). "
            "Prop @0.5% pass 57%/60%, DD-fail 12%/15%, median 18-20 days."
        ),
        loses_where=(
            "SMT itself: the ES divergence adds NO information beyond the NQ sweep. Real SMT "
            "(+0.447/+0.378) is matched or BEATEN by every control: NQ-only no-ES (+0.381/+0.394), "
            "ES-CONFIRMS anti-divergence (+0.384/+0.419), shuffled-ES (+0.337/+0.418), ES shifted "
            "+5000 (-0.368/+0.356), -5000 (+0.367/+0.499), +500 (+0.386/+0.434). Placebo == real, "
            "and the inverse == real -> the 'crack in correlation' carries zero signal. Also FAILS: "
            "market entry at the confirm bar (IS -0.11..-0.41R, both regimes), MSS confirmation "
            "(IS -0.03/OOS -0.08), classic SWING-point SMT (NQ HH + nearest ES LH) OOS -0.17R, FVG "
            "proximal edge entry (~0 both), PDH/PDL-only liquidity (IS +0.72 but OOS +0.23)."
        ),
        notes=(
            "~150 configs across 5 rounds + 8 attribution controls + 31 sensitivity perturbations. "
            "Entries tested: market-at-confirm, limit-at-FVG-edge, limit-at-50%-CE. The only "
            "both-regime-positive engine is CE-on-retrace; the ES condition is inert/subtractive. "
            "Concept verdict = FAILED because the tested mechanism (NQ/ES SMT divergence) is the "
            "added information and it is absent; the surviving edge is a generic NQ sweep+retrace "
            "setup that would be found WITHOUT ES. Engine is strictly causal (swing confirmed k bars "
            "later, fills on bars AFTER the signal, stop-before-target, limit fill = open if gapped). "
            "Low significance on IS half1 (2025 +0.31R) vs half2 (2026 +0.63R)."
        ),
    )
    with open("/tmp/opencode/agent_AB_result.json", "w") as f:
        json.dump(result, f, indent=2, default=str)
    print("\nWrote /tmp/opencode/agent_AB_result.json")

    row = ("| AB | SMT divergence NQ/ES | %s | classic swing-sweep SMT (NQ HH while ES LH -> short; "
           "NQ LL while ES HL -> long), limit at 50%% CE of reversal leg, SL beyond sweep extreme, TP2R, "
           "NY-AM, 1/day, cost1pt: IS n=%d %.2f/d win%.1f%% avgR%+.3f PF%.2f Rm%+.2f t%+.2f ; OOS n=%d "
           "%.2f/d win%.1f%% avgR%+.3f PF%.2f Rm%+.2f t%+.2f ; all halves + all 5 yrs + ; random-entry "
           "placebo NEGATIVE (-0.09/-0.20R). BUT attribution KILLS SMT: real +%.3f/+%.3f ~ NQ-only-no-ES "
           "+%.3f/+%.3f ~ ES-CONFIRMS-anti-divergence +%.3f/+%.3f ~ shuffled-ES +%.3f/+%.3f ~ ES "
           "shifted +/-5000 (+%.3f/+%.3f, +%.3f/+%.3f) -> ES divergence adds ZERO information; the edge "
           "is a generic NQ sweep+CE-retrace, not SMT. market-entry & classic swing-mode SMT OOS "
           "negative; prop0.5%% pass %.0f%%/%.0f%% dd %.0f/%.0f md %.0f/%.0f d |" % (
               verdict,
               a["n"], a["trades_per_day"], a["win_pct"], a["avgR"], a["PF"], a["R_per_month"],
               a["tstat"],
               b["n"], b["trades_per_day"], b["win_pct"], b["avgR"], b["PF"], b["R_per_month"],
               b["tstat"],
               attrib["real_SMT"]["IS"]["avgR"], attrib["real_SMT"]["OOS"]["avgR"],
               attrib["NQ_only"]["IS"]["avgR"], attrib["NQ_only"]["OOS"]["avgR"],
               attrib["ES_confirms_invert"]["IS"]["avgR"], attrib["ES_confirms_invert"]["OOS"]["avgR"],
               attrib["shuffle_ES"]["IS"]["avgR"], attrib["shuffle_ES"]["OOS"]["avgR"],
               attrib["shiftES_+5000"]["IS"]["avgR"], attrib["shiftES_+5000"]["OOS"]["avgR"],
               attrib["shiftES_-5000"]["IS"]["avgR"], attrib["shiftES_-5000"]["OOS"]["avgR"],
               a["prop_050"]["pass_rate"], b["prop_050"]["pass_rate"],
               a["prop_050"]["dd_rate"], b["prop_050"]["dd_rate"],
               a["prop_050"]["median_days"] or 0, b["prop_050"]["median_days"] or 0))
    with open("/tmp/opencode/MUSE_LOG.md", "a") as f:
        f.write(row + "\n")
    print("Appended to /tmp/opencode/MUSE_LOG.md")


if __name__ == "__main__":
    main()
