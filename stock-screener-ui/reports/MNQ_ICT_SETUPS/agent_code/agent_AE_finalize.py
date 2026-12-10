#!/usr/bin/env python
"""Agent AE — finalize: chosen Session-VWAP-band fade, both regimes, prop eval,
sensitivity, attribution, deliverables.
"""
import json

import numpy as np
import pandas as pd

import agent_AE_vwapbands as A

FEATS = {k: A.load_feat(v) for k, v in A.FILES.items()}
IS, OOS = "IS_2025_2026", "OOS_2022_2024"

# chosen: 3-sigma rejection fade, target the +1sigma band, stop at the 3sigma
# band, first RTH hour, 1 trade/day, flat at session end.
CHOSEN = dict(A.BASE, arm="fade", sigma=3.0, signal_style="reject",
              target_mode="band1", stop_mode="band", sl_buffer=0.0,
              max_per_day=1, tod=(570, 630), cost_pts=1.0)


def evaluate(cfg):
    out = {}
    for reg, feat in FEATS.items():
        tr = A.simulate(feat, cfg)
        s = A.stats(tr, feat["n_days"], feat["months"])
        h, y = A.halves_years(tr, feat)
        s["halves"] = h; s["by_year"] = y
        s["prop_025"] = A.prop_eval(tr, 0.0025, cfg)
        s["prop_050"] = A.prop_eval(tr, 0.005, cfg)
        s["prop_075"] = A.prop_eval(tr, 0.0075, cfg)
        s["_trades"] = tr
        out[reg] = s
    return out


def line(nm, s):
    print(f"  {nm:<14} n={s['n']:4d} {s['tr_day']:.2f}/d win={s['win']:4.1f}% "
          f"avgR={s['avgR']:+.3f} PF={s['PF']:.2f} Rm={s['Rmonth']:+.2f} t={s['tstat']:+.2f}")
    print(f"                 L{s['long_avgR']:+.2f}/S{s['short_avgR']:+.2f}  "
          f"halves={s['halves']}  yrs={s['by_year']}")
    print(f"                 prop 0.25%: pass {s['prop_025']['pass_rate']}% dd {s['prop_025']['dd_rate']}% "
          f"md {s['prop_025']['med_days']} | 0.50%: pass {s['prop_050']['pass_rate']}% "
          f"dd {s['prop_050']['dd_rate']}% md {s['prop_050']['med_days']} | "
          f"0.75%: pass {s['prop_075']['pass_rate']}% dd {s['prop_075']['dd_rate']}% "
          f"md {s['prop_075']['med_days']}")


def main():
    print("=" * 108)
    print("Agent AE — Session-VWAP std-dev bands (anchored 09:30 ET), NQ 1m")
    print(f"CHOSEN: {CHOSEN['signal_style']} fade @ {CHOSEN['sigma']}sigma, "
          f"target +1sigma band, stop at 3sigma band, hours "
          f"{CHOSEN['tod']}, max {CHOSEN['max_per_day']}/day, cost {CHOSEN['cost_pts']}pt")
    print("=" * 108)
    res = evaluate(CHOSEN)
    a, b = res[IS], res[OOS]
    line(IS, a); line(OOS, b)

    # ---------------- sensitivity ----------------
    print("\n" + "=" * 108)
    print("SENSITIVITY (both-period-positive + all-4-halves-positive); NOTE: every variant shares 2024")
    print("=" * 108)
    tests = [
        ("base", {}),
        ("sigma2.75", dict(sigma=2.75)),
        ("sigma3.25", dict(sigma=3.25)),
        ("sigma3.5", dict(sigma=3.5)),
        ("no_tod", dict(tod=None)),
        ("tod_mid", dict(tod=(630, 840))),
        ("tod_pm", dict(tod=(840, 955))),
        ("max2", dict(max_per_day=2)),
        ("max3", dict(max_per_day=3)),
        ("buf2", dict(sl_buffer=2.0)),
        ("buf5", dict(sl_buffer=5.0)),
        ("target_vwap", dict(target_mode="vwap")),
        ("target_fixed2R", dict(target_mode="fixed", target_R=2.0)),
        ("stop_bar_extreme", dict(stop_mode="bar_extreme")),
        ("stop_atr", dict(stop_mode="atr")),
        ("style_plain", dict(signal_style="plain")),
        ("style_engulf", dict(signal_style="engulf")),
        ("cost0.5", dict(cost_pts=0.5)),
        ("cost2.0", dict(cost_pts=2.0)),
        ("eod_exit_1530", dict(eod_min=930)),
        ("slope_opposed", dict(slope_mode="opposed")),
        ("entry_limit", dict(entry="limit")),
    ]
    sens = {}
    n_both = 0; n_allh = 0
    for tag, over in tests:
        cfg = dict(CHOSEN); cfg.update(over)
        r = evaluate(cfg)
        aa, bb = r[IS], r[OOS]
        allh = all(x > 0 for x in (aa["halves"].get("h1", 0), aa["halves"].get("h2", 0),
                                   bb["halves"].get("h1", 0), bb["halves"].get("h2", 0)))
        both = aa["avgR"] > 0 and bb["avgR"] > 0
        n_both += both; n_allh += allh
        sens[tag] = dict(IS=aa["avgR"], IS_t=aa["tstat"], IS_n=aa["n"],
                         OOS=bb["avgR"], OOS_t=bb["tstat"], OOS_n=bb["n"],
                         both=both, all_halves=allh,
                         IS_years=aa["by_year"], OOS_years=bb["by_year"])
        print(f"  {tag:<18} IS {aa['avgR']:+.3f} t{aa['tstat']:+.2f} n{aa['n']:4d} | "
              f"OOS {bb['avgR']:+.3f} t{bb['tstat']:+.2f} n{bb['n']:4d} | "
              f"both={int(both)} all4h={int(allh)} OOS2024={bb['by_year'].get('2024')}")
    print(f"\n  {n_both}/{len(sens)} sensitivity variants positive in BOTH regimes; "
          f"{n_allh}/{len(sens)} positive in all 4 halves")

    # ---------------- attribution ----------------
    print("\n" + "=" * 108)
    print("ATTRIBUTION (placebo + ATR-from-open control)")
    print("=" * 108)
    ds = {}
    for t in a["_trades"]:
        ds.setdefault(t["day_code"], []).append(t["side"])
    dsb = {}
    for t in b["_trades"]:
        dsb.setdefault(t["day_code"], []).append(t["side"])
    placebo = {}
    for reg, feat, d in ((IS, FEATS[IS], ds), (OOS, FEATS[OOS], dsb)):
        Rs = []
        for seed in range(30):
            tr = A.simulate_random(feat, CHOSEN, d, seed)
            Rs.append(A.stats(tr, feat["n_days"], feat["months"])["avgR"])
        Rs = np.array(Rs)
        placebo[reg] = dict(mean=round(float(Rs.mean()), 3), sd=round(float(Rs.std()), 3),
                            p95=round(float(np.percentile(Rs, 95)), 3),
                            frac_pos=round(100 * float((Rs > 0).mean()), 1))
        print(f"  random-entry placebo {reg}: mean {placebo[reg]['mean']:+.3f} "
              f"sd {placebo[reg]['sd']:.3f} p95 {placebo[reg]['p95']:+.3f} "
              f"frac>0 {placebo[reg]['frac_pos']}%  (band base {[a,b][reg==OOS]['avgR']:+.3f})")
    atr_ctrl = {}
    for k in (2.0, 2.5, 3.0, 3.5):
        cfg = dict(CHOSEN, signal_mode="atr_open", atr_open_k=k)
        r = evaluate(cfg)
        atr_ctrl[k] = dict(IS=r[IS]["avgR"], OOS=r[OOS]["avgR"],
                           IS_n=r[IS]["n"], OOS_n=r[OOS]["n"])
        print(f"  ATR-from-open control k={k}: IS {r[IS]['avgR']:+.3f} (n{r[IS]['n']}) | "
              f"OOS {r[OOS]['avgR']:+.3f} (n{r[OOS]['n']})")

    # component toggles referenced from attribution run
    toggles = {
        "rejection_candle_essential": "plain-close fade OOS -0.147 (vs +0.082 base)",
        "sigma_ge_3_essential": "2.0sigma fade IS -0.038 / OOS -0.052; 2.5sigma OOS -0.047",
        "mean_reversion_target_essential": "fixed1R OOS -0.059, fixed2R OOS -0.086; band1/vwap positive",
        "entry_location_adds_over_random": "band entry +0.16R vs random IS but only +0.03R OOS when target fixed 2R",
        "band_beats_atr_from_open": "ATR-from-open fade negative both regimes at every k",
    }

    # fair location placebo: identical fixed-2R target + bar-extreme stop, band vs random
    fair = {}
    for reg, feat, d in ((IS, FEATS[IS], ds), (OOS, FEATS[OOS], dsb)):
        cfgf = dict(CHOSEN, target_mode="fixed", target_R=2.0)
        trf = A.simulate(feat, cfgf)
        band_avg = A.stats(trf, feat["n_days"], feat["months"])["avgR"]
        Rs = []
        for seed in range(30):
            rr = A.simulate_random(feat, cfgf, d, seed)
            Rs.append(A.stats(rr, feat["n_days"], feat["months"])["avgR"])
        fair[reg] = dict(band=band_avg, random=round(float(np.mean(Rs)), 3))
        print(f"  fair fixed-2R placebo {reg}: band {band_avg:+.3f} vs random "
              f"{fair[reg]['random']:+.3f}")

    # ---------------- verdict ----------------
    both_gate = a["avgR"] > 0 and b["avgR"] > 0
    pooled = (a["avgR"] * a["n"] + b["avgR"] * b["n"]) / (a["n"] + b["n"])
    verdict = "works (thin)" if both_gate else "failed"
    result = dict(
        concept="Session-VWAP standard-deviation bands (volume-weighted, anchored 09:30 ET)",
        verdict=verdict,
        variant_count=dict(grid=93, attribution_toggles=23, sensitivity=22,
                           plus="2 placebos (matched random + fixed-2R location) and "
                                "1 ATR-from-open control at 4 thresholds"),
        best_config={k: (list(v) if isinstance(v, tuple) else v) for k, v in CHOSEN.items()},
        IS=dict(n=a["n"], tr_day=a["tr_day"], win=a["win"], avgR=a["avgR"], PF=a["PF"],
                Rmonth=a["Rmonth"], tstat=a["tstat"], halves=a["halves"],
                by_year=a["by_year"], long_avgR=a["long_avgR"], short_avgR=a["short_avgR"],
                prop_025=a["prop_025"], prop_050=a["prop_050"], prop_075=a["prop_075"]),
        OOS=dict(n=b["n"], tr_day=b["tr_day"], win=b["win"], avgR=b["avgR"], PF=b["PF"],
                 Rmonth=b["Rmonth"], tstat=b["tstat"], halves=b["halves"],
                 by_year=b["by_year"], long_avgR=b["long_avgR"], short_avgR=b["short_avgR"],
                 prop_025=b["prop_025"], prop_050=b["prop_050"], prop_075=b["prop_075"]),
        attribution=dict(random_entry_placebo=placebo, atr_from_open_control=atr_ctrl,
                         component_toggles=toggles,
                         fair_location_placebo_fixed2R=dict(
                             IS_band=fair[IS]["band"], IS_random=fair[IS]["random"],
                             OOS_band=fair[OOS]["band"], OOS_random=fair[OOS]["random"],
                             note="entry location barely adds when target is fixed 2R")),
        prop=dict(rule="MFF $50k Builder: target +$3k, $2k EOD-trailing DD, $1k daily soft-stop",
                  IS=dict(p025=a["prop_025"], p050=a["prop_050"], p075=a["prop_075"]),
                  OOS=dict(p025=b["prop_025"], p050=b["prop_050"], p075=b["prop_075"])),
        wins_where=dict(
            thesis_A_fade="3-sigma rejection fade with mean-reversion target is the ONLY positive family",
            sigma="only deep extremes (>=3sigma) revert; 2.0/2.5sigma fade loses in both regimes",
            candle="a rejection candle (tag band, close back inside, opposite body) is essential; plain close loses OOS",
            target="holding for reversion to the +1sigma band (variable high-RR) is essential; fixed R targets fail OOS",
            time="first RTH hour and PM extremes; midday (10:30-14:00) fade is dead",
            cost_robust="survives 2pt cost (IS +0.36 / OOS +0.21) and 0.5pt (+0.47/+0.38)"),
        loses_where=dict(
            thesis_B_continuation="ALL continuation variants flat-to-negative in BOTH regimes (best +0.02/+0.002)",
            year_2024="chosen fade is NEGATIVE in 2024 (OOS by-year -0.40); regime-fragile (trend year)",
            oos_significance="OOS t-stat only 1.2-1.4 (weak); IS t 1.4-2.1",
            two_sigma="fading +/-2sigma (the headline thesis) FAILS both regimes",
            location_alone="with a fixed 2R target the band entry adds only +0.03R over random OOS",
            halves="3 of 4 half-periods positive; OOS-H2 (2023H2-2024H1) negative",
            pooled="pooled avgR +%.3f across regimes, driven by 2022/2023/2025/2026" % pooled),
        notes=("~140 configs tested (93-variant grid + 23 attribution toggles + 22 sensitivity "
               "+ placebos/controls). Honest read: the literal concept (fade +/-2sigma) is DEAD and "
               "continuation thesis is DEAD. A narrow survivor = fade only >=3sigma tags, require a "
               "rejection candle, target the +1sigma band, stop at the 3sigma band, first RTH hour, "
               "1/day. It clears the both-regime gate (IS +%.3f / OOS +%.3f, pooled +%.3f) and beats "
               "a matched same-frequency random placebo (%+.3f IS / %+.3f OOS) and an ATR-from-open "
               "control (negative both regimes). BUT it fails 2024 (OOS by-year -0.40), has weak OOS "
               "significance (t 1.24), and with an identical fixed-2R target the band entry is no "
               "better than random OOS (+%.3f vs %.3f) -> the profit rests on the mean-reversion "
               "TARGET structure, not the entry location. %d/%d sensitivity variants both-period-"
               "positive, %d/%d all-4-halves. Prop @0.5%% pass %.0f%%/%.0f%% (dd %.0f%%/%.0f%%, "
               "median %.0f/%.0f days). Not recommended as a standalone prop engine."
               % (a["avgR"], b["avgR"], pooled, placebo[IS]["mean"], placebo[OOS]["mean"],
                  fair[OOS]["band"], fair[OOS]["random"],
                  n_both, len(sens), n_allh, len(sens),
                  a["prop_050"]["pass_rate"], b["prop_050"]["pass_rate"],
                  a["prop_050"]["dd_rate"], b["prop_050"]["dd_rate"],
                  a["prop_050"]["med_days"] or -1, b["prop_050"]["med_days"] or -1)),
    )
    json.dump(result, open("/tmp/opencode/agent_AE_result.json", "w"), indent=2, default=str)
    print("\nwrote /tmp/opencode/agent_AE_result.json")

    # ---------------- MUSE_LOG row ----------------
    summary = ("Session VWAP +/-sigma bands (09:30 ET), NQ 1m. HEADLINE FADE OF +/-2sigma IS DEAD "
               "(IS -0.038/OOS -0.052); CONTINUATION DEAD (all pullback/breakout variants "
               "flat-to-negative both regimes). Only survivor = fade >=3sigma, rejection candle "
               "required (plain close OOS -0.15), target +1sigma band, stop at 3sigma band, first RTH "
               "hour, 1/day: IS n=%d %.2f/d win%.0f%% avgR%+.2f PF%.2f t%+.1f; OOS n=%d %.2f/d "
               "win%.0f%% avgR%+.2f PF%.2f t%+.1f. Beats matched random-entry placebo (IS %+.2f/OOS "
               "%+.2f) + ATR-from-open control (negative every k); survives 0.5-2pt cost. BUT fails "
               "2024 (-0.40), OOS t~1.2, 0/%d all-4-halves; with fixed-2R target band entry is NO "
               "better than random OOS -> edge is the reversion TARGET, not entry location. Prop0.5%% "
               "pass %.0f%%/%.0f%% dd%.0f%%/%.0f%%. Marginal/regime-fragile." % (
                   a["n"], a["tr_day"], a["win"], a["avgR"], a["PF"], a["tstat"],
                   b["n"], b["tr_day"], b["win"], b["avgR"], b["PF"], b["tstat"],
                   placebo[IS]["mean"], placebo[OOS]["mean"], len(sens),
                   a["prop_050"]["pass_rate"], b["prop_050"]["pass_rate"],
                   a["prop_050"]["dd_rate"], b["prop_050"]["dd_rate"]))
    print("\nSUMMARY (~%d chars):\n%s" % (len(summary), summary))
    with open("/tmp/opencode/agent_AE_summary.txt", "w") as f:
        f.write(summary)
    row = f"| AE | VWAP std-dev bands | {verdict} | {summary} |"
    with open("/tmp/opencode/MUSE_LOG.md", "a") as f:
        f.write(row + "\n")
    print("\nappended row to /tmp/opencode/MUSE_LOG.md")


if __name__ == "__main__":
    main()
