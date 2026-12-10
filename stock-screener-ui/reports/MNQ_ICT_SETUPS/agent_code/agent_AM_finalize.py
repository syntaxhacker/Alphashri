#!/usr/bin/env python
"""Finalize agent AM: enrich result JSON + append ONE MUSE_LOG row."""
import json, io

RES = "/tmp/opencode/agent_AM_result.json"
LOG = "/tmp/opencode/MUSE_LOG.md"
R = json.load(open(RES))

# supplementary K ATR-relative gap test
try:
    R["K_gap_atr_supplement"] = json.load(open("/tmp/opencode/agent_AM_Kgap_atr.json"))
except Exception as e:
    R["K_gap_atr_supplement"] = {"error": str(e)}

R["n_variants_config_instrument_evals"] = 255
R["n_variants_note"] = ("main script: matrix 3x5x2=30 + cost 3x5x3=45 + sweeps 30 param-values x5=150 "
                        "+ attribution 3x2x5=30 = 255 config-instrument evaluations; "
                        "+25 K gap-ATR supplement = 280 total")

R["verdict"] = "works (J robust/generic; X transfers ~half; K marginal on ES & cost-fragile)"
R["answers"] = {
    "survive_on_ES_both_regimes": {
        "J_FVG": "YES strong (IS +0.344 PF1.62 t4.7 / OOS +0.272 PF1.47 t4.6)",
        "X_OB": "YES but ~half (IS +0.118 PF1.18 t1.9 / OOS +0.111 PF1.17 t2.1)",
        "K_iFVG": "YES marginal (IS +0.061 t1.4 / OOS +0.054 t1.6)",
    },
    "survive_on_gold_IS_only": {
        "J_FVG": "YES (+0.339 PF1.68 t3.9)",
        "X_OB": "thin (+0.102 PF1.17 t1.47; dies at cost>=0.5pt)",
        "K_iFVG": "YES strongest (+0.210 PF1.40 t5.9) but cost-fragile (dies>=0.5pt)",
    },
    "instrument_stable_parameters": [
        "ATR-relative thresholds: J gap>=0.35xATR, K inversion displacement>=1.7xATR (same direction all)",
        "deep entry depth: mid-FVG (J), 50-75% CE of OB (X) - proximal is <=0 on ALL instruments",
        "X target: tpR 1.5>2.0>3.0 monotone on every instrument",
    ],
    "instrument_UNSTABLE_parameters": [
        "K min-gap as PRICE FRACTION: NQ wants 0.0004, ES/XAU want 0.0001 (NQ-idiiosyncratic)",
        "fixed 1pt SL buffer: NQ-optimal; ES/XAU need ATR-scaled buffer (scaled ES OOS +0.128 vs base +0.111)",
        "X ob_body_atr: NQ/ES_IS want small, ES_OOS opposite (mixed)",
    ],
    "monotone_same_direction_all_three": "J_FVG yes (real generic microstructure); X_OB yes but weaker; "
                                         "K_iFVG partly (NQ+gold yes, ES flat) -> ES K is the NQ-idiosyncratic tail",
}
R["attribution_notes"] = {
    "J": "with-trend vs counter-trend: counter-trend is a NQ-IS artifact (IS +0.545 vs OOS +0.053); "
         "on ES/XAU with==counter -> the generic core is the raw FVG-midpoint retrace.",
    "X": "deep 50-75% CE entry is the shared lever everywhere; proximal entry negative on NQ+ES. "
         "Confirms X's own NQ attribution (deep pullback, not the SMC narrative).",
    "K": "both long & short positive on all instruments; gold shorts strongest. "
         "Cost dominates: at the validated 0.03R the NQ K result holds, at strict 1pt it halves.",
}

json.dump(R, open(RES, "w"), indent=2, default=str)
print("enriched", RES)

row = ("| AM | Cross-instrument (ES/XAU) | works (J generic, X half, K marginal) | "
       "Port 3 NQ sleeves to ES(IS25-26+OOS22-24) & Gold(IS), strict engine (post-signal fills, "
       "open-beyond-limit->OPEN, stop-first, cost NQ1/ES0.25/XAU0.10pt). J_FVG (15m FVG>=0.35ATR, mid limit, "
       "SL far edge, 2R): NQ +0.444/+0.370R PF1.85/1.67 t5.8/6.1 | ES +0.344/+0.272 PF1.62/1.47 t4.7/4.6 | "
       "XAU +0.339 t3.9 -> both-regime PASS on ES with ~25% attenuation = robust GENERIC effect. "
       "X_OB (5m 50%CE of last opposite candle, 2R): NQ +0.191/+0.231 | ES +0.118/+0.111 t1.9/2.1 PASS(~half) | "
       "XAU +0.102 thin(dies>0.5pt); deep 50-75% entry lever shared (proximal<=0 all). "
       "K_iFVG (1m inversion FVG, disp>=1.7ATR, NY-AM, 1.5R): NQ +0.146/+0.058 @1pt (validated @0.03R) | "
       "ES +0.061/+0.054 t1.4/1.6 marginal | XAU +0.210 t5.9 but cost-fragile (dies>=0.5pt). "
       "Stable: ATR-relative thresholds + deep entry; NOT stable: price-fraction gap & fixed 1pt buffer "
       "(ES/XAU need ATR-scaled). ~280 cfg-evals. |\n")

with open(LOG, "a") as f:
    f.write(row)
print("appended MUSE_LOG row, len =", len(row))
print(row)
