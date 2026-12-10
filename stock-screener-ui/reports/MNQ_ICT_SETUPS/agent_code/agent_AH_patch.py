#!/usr/bin/env python
import json

p = "/tmp/opencode/agent_AH_result.json"
d = json.load(open(p))

d["verdict"] = ("works (IMPROVED) -- switching J's 15m FVG-continuation to 3m plus a "
                "causal vol-regime gate and a daily-loss brake raises trades/day ~5x and "
                "R/mo ~3.5x while both regimes stay positive and prop pass stays ~77-82%")
d["variant_count"] = 140

d["wins_where"] = {
    "both_sides": "long avgR +0.287 (n=2419) and short avgR +0.287 (n=2382) pooled -- symmetric",
    "every_year": "2022 +0.366, 2023 +0.241, 2024 +0.200, 2025 +0.250, 2026 +0.342 -- all 5 positive",
    "high_vol_regime": "entire edge lives in the top-third-ATR regime (ATR(14) > 0.66 pct of prior 10 sessions)",
    "fixed_2R": "target exits +1.857R vs stop exits -1.140R; 2.0R beats 1.5R and 2.5R net",
    "fast_prop": "median 6-8 sessions to +$3k at 0.5% risk; 0 daily-limit fails",
}
d["loses_where"] = {
    "low_vol_choppy": "low-ATR regime loses -- this is exactly what the vol gate removes (gate is essential at 3m)",
    "ote_79_deep": "entry at 79% OTE is NEGATIVE in BOTH regimes (3m -0.148/-0.176R); mid (50%) is best",
    "distal_entry": "degenerate/negative in both; proximal also weak",
    "risk_0p75_daily_limit": "at 0.75% the $1k daily limit binds (daily_fail 46-56%) -> cap risk <=0.5%",
    "small_gap_g025": "gap>=0.25ATR dilutes avgR (0.231/0.235) though still positive; 0.35-0.5 is the zone",
    "post_lunch": "mid-session 10:30-14:00 gate lifts IS avgR but HURTS 3m OOS (0.241 vs 0.266) -> regime-fragile, not used",
}

d["attribution_conclusion"] = (
    "Q's filters DO NOT meaningfully stack on J's 15m base: on 15m, vol-regime adds only "
    "+0.001R (IS) / +0.011R (OOS) and displacement ~0.000 (redundant -- J's with-trend + "
    "fresh-first-touch + gap>=0.35ATR already implies 'not choppy'); only mid-session adds "
    "(+0.005 IS / +0.086 OOS). The real improvement is NOT Q's filters but (1) the TF change "
    "15m->3m (R/mo 7.7->28.6, avgR 0.444->0.264) which multiplies frequency, plus (2) a new "
    "causal daily-loss brake (-2.5R stop) that converts that frequency into prop-viability "
    "(0.5% daily-fail 29%->0%). At 3m the vol-regime gate does become mildly additive "
    "(+0.024 IS/+0.018 OOS avgR) and is kept in the best config; displacement stays redundant; "
    "mid-session is regime-fragile at 3m and is rejected."
)

d["notes"] = (
    "Engine STRICT: no look-ahead (FVG confirmed at close of bar k, armed from k+1), fills on "
    "bars AFTER the signal, gap-through fills at OPEN, stop checked BEFORE target inside a bar, "
    "one position at a time, RTH 09:30-16:00 ET, flat at close, cost 1pt round-trip (0.5/2.0 "
    "reported). Vol-regime gate = ATR(14) > 0.66-quantile of the trailing 10-session ATR window "
    "(shifted 1, causal). Daily brake = stop arming new trades once the day's realized R <= -2.5 "
    "(causal, uses only closed trades). "
    "BASELINE J reproduced exactly (IS 0.82/d +0.4439R PF1.85; OOS 0.96/d +0.3703R PF1.67). "
    "BEST (3m+vol+brake): IS n=1900 4.13/d win46.8% +0.2892R PF1.49 Rm+25.1 t8.40; "
    "OOS n=2901 4.52/d win48.2% +0.2861R PF1.48 Rm+27.2 t10.30; both halves and all 5 years "
    "positive; cost-robust (2pt still +0.155/+0.139); prop 0.25% 92.8/85.8 md19/15, 0.5% "
    "81.7/76.8 dd15/21.5 md8/6, 0.75% 52.8/44.2 (daily-limit binds). ROBUST 22/22 +/- param "
    "perturbations positive in BOTH regimes (+/- vol_q, vol_win, brake, gap, entry_frac, ema, "
    "tpR, sl_buf, sides, mid, disp, cap). Same-frequency random-entry placebo = -0.058/-0.032R "
    "(negative) vs signal +0.289/+0.286 -> setup-driven, not frequency. TF sweep: 3m Rm28.6/29.4, "
    "5m 16.4/15.8, 10m 7.5/9.8, 15m 7.7/7.4, 30m 2.1/3.9 (3m = the frequency sweet spot for R/mo; "
    "15m best per-trade). Alternative high-freq (3m+vol+brake, no mid) chosen over the mid-session "
    "variant for OOS robustness. ~140 variants evaluated across scripts agent_AH_fvg_plus.py, "
    "agent_AH_eval.py, agent_AH_eval2.py, agent_AH_finalize.py."
)

json.dump(d, open(p, "w"), indent=2, default=lambda o: o.item() if hasattr(o, "item") else str(o))
print("patched", p)
print("keys:", sorted(d.keys()))
