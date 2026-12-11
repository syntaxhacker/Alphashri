import json

p = "/tmp/opencode/agent_Z_result.json"
o = json.load(open(p))

o["verdict"] = "failed"
o["variant_count"] = 2935   # 1440 stage-1 grid + 1440 stage-2 refinement + 55 attribution/robustness
o["both_regime_gate"] = {
    "literal_positive_IS_and_OOS": "MET by fine-tuned variants (138/1440 stage-1, 312/1440 stage-2)",
    "significant_both_regimes_t>=1.5": "0 / 2880 grid variants",
    "significant_both_regimes_t>=2.0": "0 / 2880 grid variants",
    "best_min_tstat": 1.24,
    "conclusion": "no variant clears a meaningful both-regime gate; the literal gate is met only by a low-winrate, regime-concentrated lottery profile"
}

o["wins_where"] = {
    "accumulation": "Asia 20:00-02:00 ET body range (pre-market 07:00-09:30 range FAILS IS: -0.133R)",
    "manipulation_window": "RTH open 09:30-12:00 ET (London weaker, NY-AM mixed)",
    "entry_model": "MSS/CHoCH then FVG-retest limit (model b) beats naive close-inside (OOS +0.039R) and box retest",
    "target": "large targets only: opposite Asia extreme / 4-sigma / 4R; 2R and 2-sigma are NEGATIVE in both regimes",
    "bias": "prior-day direction alignment helps IS (+0.410 vs +0.137 no-bias); OOS neutral",
    "regimes": "IS 2025/2026 both positive (2026 strong +0.74R); OOS 2022 strong +0.49R",
    "cost": "survives 2.0pt (IS +0.338 / OOS +0.121)"
}
o["loses_where"] = {
    "regime_concentration": "OOS H2 avgR -0.001 (H1 +0.410); OOS 2023 -0.037, 2024 -0.003 -> edge lives only in 2022 (OOS) + 2026 (IS)",
    "pre_market_accumulation": "range_type=premkt is both-regime NEGATIVE (IS -0.133)",
    "naive_entry": "close-back-inside entry OOS +0.039R t0.36",
    "small_targets": "TP=2R and 2-sigma negative IS (edge requires an outsized payoff to recoup 78% losers)",
    "prop_eval": "0.5% MFF50k: IS pass 46.5% / OOS 32.4%, DD-fail 48.4% / 64.2% -> not viable",
    "anti_thesis": "continuation (trade WITH the sweep) is IS-negative; but reversal is only marginally better OOS"
}
o["notes"] = (
    "AMD/Power-of-3 on NQ 1m. Strict engine: signal on close, fill next open (limit at OPEN if gapped through), "
    "stop checked before target, one position, cost 1pt (0.5/2.0 reported). Best fine-tuned strict variant = "
    "Asia body range -> RTH-open sweep -> MSS+FVG-retest limit, SL=sweep extreme+4pt, TP=opposite Asia extreme, "
    "prior-day bias align: IS n217 1.0/d win21.2% avgR+0.410 PF1.48 Rm+4.05 t1.64; OOS n327 win22.3% avgR+0.204 "
    "PF1.24 Rm+2.22 t1.19. Literal both-regime gate MET, but across 2,880 grid + 55 perturbation variants NOT ONE "
    "has t>=1.5 in both regimes (best min-t = 1.24). CRITICAL ATTRIBUTION: the AMD narrative is largely decoration "
    "-- (a) body-vs-wick accumulation range makes ~zero difference (IS +0.410 body vs +0.387 wick); (b) the "
    "'reverse within N minutes' rule is inert (removing the limit: IS +0.294/OOS +0.195; tightening to 15m: OOS "
    "+0.101); (c) replacing the Asia range with PDH/PDL gives IS +0.591 but OOS -0.446 and a recent-swing level "
    "gives IS -0.184 -> the specific 'accumulation range' is NOT the edge, the sweep+structure-shift mechanics are; "
    "(d) the opposite-direction reversal beats continuation only in IS (IS -0.052 for continuation), roughly neutral "
    "OOS. The only genuinely additive components are the MSS/FVG-retest entry (vs naive close-inside) and a large "
    "payoff target; plus an IS-only prior-day-bias filter. Net: thin, insignificant, regime-concentrated, "
    "low-winrate lottery profile - not prop-viable. Robustness 33/37 one-at-a-time perturbations both-positive but "
    "all share the same two winning years."
)
o["attribution_summary"] = {
    "accumulation_range_requirement": "NOT the edge (PDH/PDL and swing controls fail OOS or IS; Asia range only)",
    "body_vs_wick": "no effect (decoration)",
    "reversal_within_N_minutes": "no effect (decoration)",
    "volatility_sweep_buffer": "mildly helps OOS (+0.204 with vs +0.097 without)",
    "opposite_direction_reversal": "helps IS vs continuation, ~neutral OOS",
    "daily_bias_alignment": "helps IS only",
    "entry_model": "MSS+FVG-retest genuinely better than naive (OOS +0.204 vs +0.039)",
    "big_target": "essential: 2R/2sigma negative both regimes"
}

json.dump(o, open(p, "w"), indent=1, default=str)
print("patched result.json; keys:", list(o.keys()))

summary = ("Asia(20:00-02:00ET) body-range AMD: RTH-open sweep + MSS/FVG-retest entry, SL=sweep extreme, "
           "TP=opposite Asia extreme, prior-day-bias align, 1/day, cost1pt. Best strict variant IS n217 1.0/d "
           "win21% avgR+0.410 PF1.48 t1.64; OOS n327 win22% avgR+0.204 PF1.24 t1.19 -> literal both-regime gate "
           "MET, but 0/2880 grid variants reach t>=1.5 in BOTH (best min-t 1.24); OOS-H2 ~0.0, 2023/24 flat -> edge "
           "only in 2022+2026. Attribution: AMD narrative is decoration -- body==wick range, reversal-time-limit "
           "inert, Asia range no better than PDH/PDL (fails OOS); residual = MSS/FVG entry + big target (2R/2sigma "
           "FAIL). Prop 0.5% pass IS46%/OOS32%, DD-fail 48/64% -> not viable.")
row = f"| Z | Power of 3 / AMD | {o['verdict']} | {summary} |\n"
with open("/tmp/opencode/MUSE_LOG.md", "a") as f:
    f.write(row)
print("appended MUSE_LOG row (%d chars)" % len(summary))
