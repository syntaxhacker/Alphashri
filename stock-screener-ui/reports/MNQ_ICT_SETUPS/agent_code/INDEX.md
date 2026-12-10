# MNQ research fleet — archived agent code & results

Every concept ever implemented by the fleet, with its script + result JSON.
Copied from volatile `/tmp/opencode` on archive. Data pickles are NOT included (see README).

| id | concept | verdict | result file |
|--|--|--|--|
| A |  |  | `agent_A_result.json` |
| AA | CRT — Candle Range Theory (reference-candle range sweep + reclaim -> o | failed (thin London-only survivor; reference-candle specificity adds nothing) | `agent_AA_result.json` |
| AB | SMT divergence NQ/ES (Smart Money Technique 'crack in correlation') | failed | `agent_AB_result.json` |
| AC | Equal Highs / Equal Lows (EQH/EQL) liquidity-pool sweep | FAILED | `agent_AC_result.json` |
| AD | Market Structure Shift / Break of Structure (BOS/CHoCH) + displacement | failed (pure continuation refuted / not an MSS-specific edge) — best-available config passes the both-regime gate only thinly and is a selection-inflated, non-prop-viable restriction of the known FVG-continuation family; the reversal (CHoCH) leg carries what small edge exists | `agent_AD_result.json` |
| AE | Session-VWAP standard-deviation bands (volume-weighted, anchored 09:30 | works (thin) | `agent_AE_result.json` |
| AF | Premium/Discount dealing-range location + OTE (62-79%) | works (thin) — premium/discount HALF-rule additively improves per-trade avgR in BOTH regimes (session/swing range), but OTE 62-79 band does NOT add over it and the overlay collapses frequency (bad for prop speed) | `agent_AF_result.json` |
| AG | Inversion FVG (iFVG) + filters | works — beats K baseline prop (pass up, DD-fail down) with both regimes positive | `agent_AG_result.json` |
| AH | FVG-continuation (J) + filters | works (IMPROVED) -- switching J's 15m FVG-continuation to 3m plus a causal vol-regime gate and a daily-loss brake raises trades/day ~5x and R/mo ~3.5x while both regimes stay positive and prop pass stays ~77-82% | `agent_AH_result.json` |
| AJ | Portfolio of 3 validated NQ sleeves (K iFVG 1m + J FVG-cont 15m + v3 1 | Diversification WINS, but only if you de-risk. The three sleeves are ~0-correlated (daily-R corr IS {'K_J': -0.009, 'K_v3': 0.046, 'J_v3': -0.014}, OOS {'K_J': -0.002, 'K_v3': 0.021, 'J_v3': 0.046}). Equal-risk K+J+v3 at 0.25%/trade: IS pass 91.8% (DD-fail 2.4%, med 24.0d) and OOS pass 62.0%/vol-scaled 66.2% (med 21.0d) -- vs best single sleeve J at the SAME 0.25% (IS 52.2% with 47.8% no-end, OOS 58.9%). So adding J+v3 to K ~doubles the IS pass rate and removes the 'too slow to finish in 60 days' tail. At 0.50%/trade the blend's edge shrinks and J ALONE is better (IS 84.9% vs blend 69.8%; OOS 80.2% vs blend 55.3%) because K's 1pt-cost edge is thin (K alone 0.50%: IS 56% / OOS 44% pass, 35%/55% DD-fail) -- the 'fast K, 12d' story only holds at K's validated 0.03R cost, where the book @0.25% = 96.0% IS pass / 0% DD. Position-slot contention: enforcing ONE position at a time ACROSS the book helps at 0.50% (IS 73.6% vs 69.8%, DD 23.1% vs 27.6%) by cutting concurrency, but HURTS at 0.25% (IS 79.3% vs 91.8%) by dropping trades when the horizon binds. The per-day -2R cap hurts everywhere. Best blend: equal-risk (or vol-scaled) K+J+v3 @0.25%, one-per-sleeve. | `agent_AJ_result.json` |
| AK | Unified CE-retrace edge: a MID/DEEP 0.70-0.79 limit retrace into a str | WORKS - both-regime positive, robust, prop-viable. Best = leg zone, depth 0.79, 5m, RTH, both sides, stop at leg origin, 1R-trail. | `agent_AK_result.json` |
| AM | Cross-instrument validation (ES/XAU) of validated NQ sleeves | works (J robust/generic; X transfers ~half; K marginal on ES & cost-fragile) | `agent_AM_result.json` |
| AP |  |  | `agent_AP_result.json` |
| AR |  | {'call': 'REAL (edge reproduces exactly; material execution-cost caveats)', 'headline_reproduced': True, 'realistic_cost_avgR': {'1pt': {'in': 0.2892, 'oos': 0.2861}, '0.5pt': {'in': 0.3485, 'oos': 0.3628}}, 'breakeven_allin_pt': {'in': 3.26, 'oos': 2.86, 'in_with_0.5pt_slip_per_fill': 2.36, 'oos_with_0.5pt_slip_per_fill': 1.93}, 'dies_at_allin_pt': '~2.9-3.3 (IS/OOS); OOS negative at 2pt+0.5pt/fill slip', 'vol_gate_contribution': {'in_deltaR': 0.0284, 'oos_deltaR': 0.0154, 'essential': False}, 'brake_contribution': {'in_deltaR': 0.0012, 'oos_deltaR': 0.0019, 'essential_for_edge': False, 'caps_worst_day_R': True}, 'daily_limit_fails_engineered': True, 'daily_limit_fails_reason': 'prop daily limit $1000 = 4R at 0.5% risk; brake halts at 2.5R so max daily loss ~3R < 4R -> 0 fails by construction', 'fill_sensitivity_oos_avgR': {'touch': 0.2861, 'through_0.5pt': 0.177, 'through_1pt': 0.0762, 'through_2pt': -0.1441}, 'placebo': {'real_percentile': 100.0, 'placebo_mean_in': -0.0336, 'placebo_mean_oos': -0.0618}, 'folds_positive': '10/10 (5 IS + 5 OOS)', 'concurrency_robust': True, 'vol_gate_causal': True} | `agent_AR_result.json` |
| AS |  |  | `agent_AS_result.json` |
| AT | Unified CE-retrace edge (agent AK): after a reversal leg, a LIMIT at t | BROKEN -- the headline is an intrabar EXIT-fill artifact, not a tradeable edge. AK reproduces EXACTLY (my engine == AK engine), and it correctly takes fill-bar losses (33-36% of exits are on the fill bar but ALL are initial STOPs; forbid_profit_fillbar is identical to base), so it is NOT the agent-Y fill-bar-target bug. The fatal flaw is the 1R TRAILING stop: 72-74% of trail exits credit the trail level on a bar whose OPEN is already beyond it (mean over-credit 15-23pt ~1-1.5R). Enforcing an honest stop fill (fill at the open when the bar gaps through the trail) flips avgR negative in IS (-0.066), OOS (-0.127) and the true 2024H2 holdout (-0.090); every 5-fold split is <=0 in OOS; and the 0.79 entry no longer beats a matched-frequency, matched-risk random-entry placebo under the same honest trail (OOS real at the 5th pctile). The positive result survives only under the AGGRESSIVE same-bar-trail assumption of unrealisable intrabar sequencing. | `agent_AT_result.json` |
| AU | AK unified CE-retrace (leg-zone LIMIT 0.79 depth, leg-origin stop, 1R- | AK's published cross-asset headline (1R-trail) REPRODUCES exactly (published avgR@0.79: NQ +0.598/+0.466, ES +0.507/+0.504, XAU +0.550/- IS/OOS) but is a FILL ARTIFACT, confirming agent AT. Under an honest gap-through-stop fill (fill at the bar OPEN when the 1R trail level is gapped) the trail version collapses to NEGATIVE on ALL THREE instruments BOTH regimes: NQ -0.066/-0.127, ES -0.163/-0.143, XAU -0.027/-. HOWEVER the bug is the EXIT, not the ENTRY: a FIXED-2R exit is honest-fill-INVARIANT (ES published +0.361/+0.278 == honest +0.360/+0.278) and keeps a real both-regime edge on NQ (+0.386/+0.256) and ES (+0.360/+0.278) and IS-positive Gold (+0.357/-) with a depth profile that now PEAKS at ~0.79 and turns negative at 0.90 (honest NQ 0.62/0.70/0.79/0.90 = 0.043/0.278/0.386/0.059; ES -0.025/0.211/0.360/-0.060) - so the deep leg-retrace entry IS a genuine, instrument-STABLE generic microstructure effect (~half the trail headline), while the trail 'best' was over-credited ~2.5x and is NOT tradeable as reported. Ensemble: the published prop win-rate is inherited from the artifact; under honest fills AK turns negative (-0.066/-0.127) and the ONLY honest diversifying pair is X_OB+AG (corr ~0-0.07) - the blend does NOT rescue AK. | `agent_AU_result.json` |
| AV |  |  | `agent_AV_result.json` |
| AW |  |  | `agent_AW_result.json` |
| AX |  | {'G': {'name': 'G_sl2_kz720', 'cfg': {'direction': 'both', 'sweep_buffer': 2.5, 'close_back_buffer': 0.0, 'sl_buffer': 2.0, 'tpR': 3.0, 'target_mode': 'fixed', 'kz_start': 570, 'kz_end': 720, 'max_per_day': 1, 'cost_points': 1.0, 'entry_mode': 'close_inside', 'trend_filter': 'with_pd', 'pivot_lookback': 3}, 'IS': {'n': 112, 'tpd': 0.243, 'win': 35.7, 'avgR': 0.3559, 'PF': 1.53, 'Rm': 1.82, 'daily_R': 0.0867, 't': 1.98}, 'OOS': {'n': 119, 'tpd': 0.185, 'win': 34.5, 'avgR': 0.2964, 'PF': 1.43, 'Rm': 1.15, 'daily_R': 0.0548, 't': 1.71}, 'HOLDOUT': {'n': 28, 'tpd': 0.214, 'win': 32.1, 'avgR': 0.2297, 'PF': 1.32, 'Rm': 1.03, 't': 0.64}, 'same_bar_target_share_pct': 0.0, 'naive_samebar_share_pct': {'IS': 2.68, 'OOS': 0.0}, 'cost_sens': {'0.5pt': {'IS': 0.3806, 'OOS': 0.3284, 'HOLDOUT': 0.2571}, '1.0pt': {'IS': 0.3559, 'OOS': 0.2964, 'HOLDOUT': 0.2297}, '2.0pt': {'IS': 0.3064, 'OOS': 0.2325, 'HOLDOUT': 0.175}}, 'cross_instrument_avgR': {'ES_IS': 0.187, 'ES_OOS': 0.2067, 'XAU_IS': -0.104}, 'prop': {'IS': {'0.25%': {'pass_pct': 47.3, 'dd_fail_pct': 0.0, 'timeout_pct': 52.7, 'med_days': 32, 'n_starts': 112}, '0.50%': {'pass_pct': 62.5, 'dd_fail_pct': 1.8, 'timeout_pct': 35.7, 'med_days': 15, 'n_starts': 112}}, 'OOS': {'0.25%': {'pass_pct': 7.6, 'dd_fail_pct': 0.0, 'timeout_pct': 92.4, 'med_days': 57, 'n_starts': 119}, '0.50%': {'pass_pct': 37.8, 'dd_fail_pct': 43.7, 'timeout_pct': 18.5, 'med_days': 18, 'n_starts': 119}}, 'HOLDOUT': {'0.25%': {'pass_pct': 0.0, 'dd_fail_pct': 0.0, 'timeout_pct': 100.0, 'med_days': None, 'n_starts': 28}, '0.50%': {'pass_pct': 50.0, 'dd_fail_pct': 0.0, 'timeout_pct': 50.0, 'med_days': 13, 'n_starts': 28}}}, 'prop_needed_R_per_day': 0.5, 'prop_shortfall_x': 9.1, 'prop_viable_60d': False}, 'M': {'name': 'rr=2.5+sess_start=570+min_gap_atr=1.0+trend=none+confirm=prev_high+htf_min=15+max_per_day=2+direction=both', 'cfg': {'htf_min': 15, 'confirm': 'prev_high', 'mss_look': 5, 'ltf': '1m', 'sess_start': 570, 'sess_end': 958, 'sl_mode': 'hybrid', 'sl_buf': 1.0, 'rr': 2.5, 'trend': 'none', 'ema_len': 200, 'min_gap_pts': 1.0, 'min_gap_atr': 1.0, 'disp_body': None, 'atr_len': 14, 'min_risk_pts': 2.0, 'max_risk_pts': 60.0, 'max_age_bars': 240, 'max_hold': 120, 'confirm_win': 30, 'cost_pts': 1.0, 'depth_frac': 0.0, 'tight_lb': 5, 'atr1m_mult': 1.5, 'direction': 'both', 'max_per_day': 2}, 'IS': {'n': 86, 'tpd': 0.187, 'win': 47.7, 'avgR': 0.4679, 'PF': 1.9, 'Rm': 1.84, 'daily_R': 0.0876, 't': 2.66}, 'OOS': {'n': 225, 'tpd': 0.35, 'win': 45.3, 'avgR': 0.2505, 'PF': 1.49, 'Rm': 1.84, 'daily_R': 0.0876, 't': 2.6}, 'HOLDOUT': {'n': 39, 'tpd': 0.298, 'win': 46.2, 'avgR': 0.1453, 'PF': 1.28, 'Rm': 0.91, 't': 0.66}, 'same_bar_target_share_pct': 0.0, 'naive_samebar_share_pct': {'IS': 0.0, 'OOS': 0.44, 'HOLDOUT': 0.0}, 'cost_sens': {'0.5pt': {'IS': 0.4825, 'OOS': 0.265, 'HOLDOUT': 0.1582}, '1.0pt': {'IS': 0.4679, 'OOS': 0.2505, 'HOLDOUT': 0.1453}, '2.0pt': {'IS': 0.4386, 'OOS': 0.2215, 'HOLDOUT': 0.1194}}, 'cross_instrument_avgR': {'ES_IS': 0.0772, 'ES_OOS': -0.1452, 'XAU_IS': 0.1523}, 'prop': {'IS': {'0.25%': {'pass_pct': 39.2, 'dd_fail_pct': 0.0, 'timeout_pct': 60.8, 'med_days': 47, 'n_starts': 79}, '0.50%': {'pass_pct': 63.3, 'dd_fail_pct': 19.0, 'timeout_pct': 17.7, 'med_days': 20, 'n_starts': 79}}, 'OOS': {'0.25%': {'pass_pct': 39.8, 'dd_fail_pct': 0.0, 'timeout_pct': 60.2, 'med_days': 46, 'n_starts': 196}, '0.50%': {'pass_pct': 56.1, 'dd_fail_pct': 19.4, 'timeout_pct': 24.5, 'med_days': 24, 'n_starts': 196}}, 'HOLDOUT': {'0.25%': {'pass_pct': 0.0, 'dd_fail_pct': 0.0, 'timeout_pct': 100.0, 'med_days': None, 'n_starts': 35}, '0.50%': {'pass_pct': 0.0, 'dd_fail_pct': 31.4, 'timeout_pct': 68.6, 'med_days': None, 'n_starts': 35}}}, 'prop_needed_R_per_day': 0.5, 'prop_shortfall_x': 5.7, 'prop_viable_60d': False}, 'baseline': {'G': {'IS': {'n': 83, 'tpd': 0.18, 'win': 36.1, 'avgR': 0.3774, 'PF': 1.56, 'Rm': 1.43, 't': 1.79, 'sbt': 0.0, 'prop05': 63.9}, 'OOS': {'n': 88, 'tpd': 0.137, 'win': 35.2, 'avgR': 0.3203, 'PF': 1.46, 'Rm': 0.92, 't': 1.58, 'sbt': 0.0, 'prop05': 52.3}, 'HOLDOUT': {'n': 18, 'tpd': 0.137, 'win': 33.3, 'avgR': 0.2806, 'PF': 1.4, 'Rm': 0.81, 't': 0.61, 'sbt': 0.0, 'prop05': 11.1}, 'gate': True}, 'M': {'IS': {'n': 77, 'tpd': 0.167, 'win': 40.3, 'avgR': 0.419, 'PF': 1.7, 'Rm': 1.47, 't': 2.0, 'sbt': 0.0, 'prop05': 45.8}, 'OOS': {'n': 188, 'tpd': 0.293, 'win': 46.8, 'avgR': 0.3146, 'PF': 1.61, 'Rm': 1.93, 't': 2.77, 'sbt': 0.0, 'prop05': 78.9}, 'HOLDOUT': {'n': 41, 'tpd': 0.313, 'win': 39.0, 'avgR': 0.0328, 'PF': 1.06, 'Rm': 0.22, 't': 0.15, 'sbt': 0.0, 'prop05': 0.0}, 'gate': True}}} | `agent_AX_result.json` |
| AY |  |  | `agent_AY_result.json` |
| AZ |  |  | `agent_AZ_result.json` |
| B |  |  | `agent_B_result.json` |
| BA |  |  | `agent_BA_result.json` |
| BB | EQH/EQL + sweep + FVG + iFVG combo (multi-TF) |  | `agent_BB_result.json` |
| BC |  |  | `agent_BC_result.json` |
| BD |  |  | `agent_BD_result.json` |
| BE |  |  | `agent_BE_result.json` |
| BF |  |  | `agent_BF_result.json` |
| BG |  | FAILED | `agent_BG_result.json` |
| BH |  |  | `agent_BH_result.json` |
| BI |  |  | `agent_BI_result.json` |
| BJ |  |  | `agent_BJ_result.json` |
| C |  |  | `agent_C_result.json` |
| D |  |  | `agent_D_result.json` |
| E | Asia range sweep |  | `agent_E_result_v2.json` |
| E | Asia range sweep |  | `agent_E_result_v3.json` |
| E | Asia range sweep |  | `agent_E_result_v4.json` |
| E | Asia range sweep | failed | `agent_E_result.json` |
| F | London range sweep | FAILED_PROP_VIABILITY | `agent_F_result.json` |
| G | PDH/PDL sweep | works | `agent_G_result.json` |
| H | Kill-zone timing | FAILED | `agent_H_result.json` |
| I | Opening gaps / midnight open | WORKS (thin/marginal) | `agent_I_result.json` |
| J | FVG continuation | works | `agent_J_result.json` |
| K | Inversion FVG | works | `agent_K_result.json` |
| L | FVG magnet/target | WORKS (thin) - fade at displacement FVG; magnet-target FAILS | `agent_L_result.json` |
| M | HTF FVG + LTF entry | works | `agent_M_result.json` |
| N | EMA+FVG confluence | WORKS (thin) - both-period positive & cost-robust, but low-frequency and NOT prop-viable | `agent_N_result.json` |
| O | VWAP+liquidity+FVG | works_thin | `agent_O_result.json` |
| P | HTF trend + LTF sweep/FVG | FAILED | `agent_P_result.json` |
| Q | Confluence filter grid | works (thin) -- volatility-regime + mid-session + displacement confluences add robust EV in BOTH regimes; HTF-trend family and liquidity-sweep context do not. Prop-viability is marginal (trailing-DD driven). | `agent_Q_result.json` |
| S | Winners vs losers attribution | works (attribution): outcome is driven MOSTLY by the NARRATIVE (trend vs range day, t=11.5/15.0, chi2 86/144) which is largely ex-post; the tradeable edge comes from STRATEGY MECHANICS (v3 0.444/0.342R, G 0.418/0.263R, ORB 0.089/0.078R) plus LIQUIDITY/STOP-HUNT context (HTF-trend align, entry-extension, not-fighting-a-sweep) which is additive WITHIN both trend and range days; FVG/liquidity-void context is a NULL (p=0.66/0.77). A 4-flag entry-time core score is monotone in BOTH regimes: core=0 -0.55/-0.46R -> core=4 +0.43/+0.57R; core>=3 +0.24/+0.31R on 223/474 trades. Entry-time context improves EV inside range days too (-0.31->-0.23 IN, -0.46->-0.31 OOS) so it is not merely a narrative proxy. Narrative itself is barely forecastable from entry context (corr~0). | `agent_S_result.json` |
| T | HTF FVG high-RR + 1D bias | failed | `agent_T_result.json` |
| U | VWAP + D/W bias + FVG | failed | `agent_U_result.json` |
| V | 1W/1D liquidity draw + FVG | works (thin) | `agent_V_result.json` |
| W | ICT Silver Bullet AM (10:00-11:00 ET) | works_thin | `agent_W_result.json` |
| X | Order Block (OB) mitigation / retest | works | `agent_X_result.json` |
| Y | Breaker Block & Mitigation Block (failed-OB polarity flip) | failed | `agent_Y_result.json` |
| Z | ICT Power of 3 / AMD (Accumulation -> Manipulation -> Distribution) | failed | `agent_Z_result.json` |

## Ledger
- `MUSE_LOG.md` — one row per concept (verdict + numbers).

## Scripts
All `agent_*.py` (and per-agent helper scripts) are in this folder.
Each script is self-contained: it loads the NQ pickles, runs the strict engine, and writes its result JSON.

## How to re-fetch the data (pickles are not archived)
```bash
.venv/bin/python .prime/agent/skills/stock-eda-report/scripts/...   # or dukascopy-python
# NQ 1m IS  2025-01..2026-10 -> /tmp/opencode/duka_nq_1m.pkl
# NQ 1m OOR 2022-01..2024-07 -> /tmp/opencode/duka_nq_2022_2024.pkl
# NQ 1m holdout 2024-07..2025-01 -> /tmp/opencode/duka_nq_2024H2.pkl
# ES 1m / ES 2022-24 / XAU 1m likewise via dukascopy-python
```
