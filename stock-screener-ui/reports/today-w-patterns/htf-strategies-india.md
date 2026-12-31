# Higher-timeframe causal strategies — NIFTY & SENSEX (30m / 1h / 2h / 4h / 1D)

**Generated:** 30 Dec 2026, 08:49:57 PM IST · **Advisory research only — no orders, no DB writes, no secrets.**

## Verdict — NO surviving rule passes all strict gates

Across **90 numbered waves** (1–90; 84 strategy waves + 6 causal/robustness audit waves #37, #38, #56, #85, #89, #90), **169 distinct simple causal rules** (each ≤3 free parameters) and **2197 rule × symbol × timeframe × source evaluations** (119,745 individual non-overlapping trades logged), **0 rules pass every evaluable gate**.

**Exact surviving rule(s): none.** The binding constraint is the **≥70% positive held-out-period breadth with ≥5 periods** gate: it fails on **2196/2197** evaluations (max 85.7% on any of the 1176 evaluations with ≥5 held-out periods). The second and third bottlenecks are ex-top-3 > 0 (2127/2197 failures) and DD below the W/M baseline (1644/2197 failures). This is a structural property of HTF OHLC stop-first execution with simple S/R and 1:4 R:R geometry, not a single bad parameter choice.

## Unit honesty, costs and causality

- **Index points and R-multiples only** for every historical result. **No Δ0.70 proxy, no synthetic option premium, no assumed ₹ conversion, no fabricated slippage, no invented costs.**
- **No real premium replay:** historical option chain LTPs are not available for these multi-year / multi-session HTF windows, so no option ₹ P&L is reported and the **doubled stated costs gate is NOT EVALUABLE** (no stated real premium/fee basis). All point totals are explicitly **gross-before-costs**.
- **Causal by construction:** every signal at bar `i` reads only bars `≤ i`; fill at bar `i+1` open; Wilder ATR(14); `compute_sr_zones` used only with absolute-index pivot-confirmation lag (7 bars at absolute bar ≥507, else 3; refreshed every 4 bars, so prefix truncation cannot change historical zones); HTF EMA uses the previous completed 1D EMA (EMA50 for intraday, EMA200 for daily); prior-day 1D FVG edges enter one IST session later.
- **Causal future-corruption prefix probe:** signal lists on truncated prefixes (55–95% of each frame, 1–4 cuts per pair) were compared with the full-frame signal list; **1317/1317 probed rule × dataset pairs had 0 mismatches** (0 failures). Probes were run on every rule × dataset with TEST n ≥ 20 and positive TEST pts, plus all near-miss rules.
- **Detector:** `chart_patterns.detectors.structure.enumerate_structural_patterns` + `fvg_zones`; ICT MSS: `scripts/research/ict_pine/structure.py:market_structure`.
- **Execution convention (shared, not fitted):** next-bar-open entry, stop-first on same-bar OHLC ambiguity (gap through stop fills at open), conservative 1R partial (no credit if the stop is also touched in the same bar unless the bar opened past 1R), non-overlapping one-position-at-a-time, hold cap = 16 / 16 / 12 / 10 / 12 bars for 30m / 1h / 2h / 4h / 1D; in early-partial BE rules the runner stop moves to entry when the 0.5R partial fills.

## Data windows (IST)

| Symbol | TF | Source | Bars | First bar (IST) | Last bar (IST) | Held-out period unit |
|---|---|---|---:|---|---|---|
| NIFTY | 30m | upstox | 549 | 28 Oct 2026, 09:15 AM IST | 29 Dec 2026, 03:15 PM IST | IST session |
| NIFTY | 1h | upstox | 296 | 28 Oct 2026, 09:15 AM IST | 29 Dec 2026, 03:15 PM IST | IST session |
| NIFTY | 2h | upstox | 169 | 28 Oct 2026, 09:15 AM IST | 29 Dec 2026, 03:15 PM IST | IST session |
| NIFTY | 4h | upstox | 85 | 28 Oct 2026, 09:15 AM IST | 29 Dec 2026, 01:15 PM IST | IST session |
| NIFTY | 1D | upstox | 2476 | 02 Jan 2017, 12:00 AM IST | 29 Dec 2026, 12:00 AM IST | calendar month |
| SENSEX | 30m | upstox | 549 | 28 Oct 2026, 09:15 AM IST | 29 Dec 2026, 03:15 PM IST | IST session |
| SENSEX | 1h | upstox | 296 | 28 Oct 2026, 09:15 AM IST | 29 Dec 2026, 03:15 PM IST | IST session |
| SENSEX | 2h | upstox | 169 | 28 Oct 2026, 09:15 AM IST | 29 Dec 2026, 03:15 PM IST | IST session |
| SENSEX | 4h | upstox | 85 | 28 Oct 2026, 09:15 AM IST | 29 Dec 2026, 01:15 PM IST | IST session |
| SENSEX | 1D | upstox | 2476 | 02 Jan 2017, 12:00 AM IST | 29 Dec 2026, 12:00 AM IST | calendar month |
| NIFTY | 1h | large | 1708 | 30 Dec 2025, 09:15 AM IST | 29 Dec 2026, 03:15 PM IST | IST session |
| NIFTY | 30m | large | 780 | 30 Sep 2026, 09:15 AM IST | 29 Dec 2026, 03:15 PM IST | IST session |
| NIFTY | 1D | large | 2464 | 29 Dec 2016, 12:00 AM IST | 28 Dec 2026, 12:00 AM IST | calendar month |

Chronological split is **first 70% of bars = TRAIN, last 30% = TEST** per frame (never shuffled). `large` frames are a separate cached feed and are never mixed with `upstox` frames.

## Strict gates

1. TRAIN net points > 0; 2. TEST net points > 0; 3. TEST n ≥ 20 (marked sparse otherwise); 4. ≥70% positive held-out periods with ≥5 periods; 5. full-sample DD < W/M baseline DD on the same frame; 6. ex-top-3 net points > 0; 7. top-3 winners ≤50% of net (critical for 1:4 R:R); 8. causal prefix probe passes; 9. doubled stated costs > 0 — **NOT EVALUABLE** (no real premium replay). A rule is KEEP only if every evaluable gate passes. Each rule has ≤3 free execution parameters (stop multiple, partial/target geometry, optional BE/trail); fixed entry-pattern definitions such as a 0.25×ATR liquidity sweep or 0.8×ATR range-compression threshold are part of the named structural trigger, not fitted.

## Support & resistance (S/R) family — family roll-up (index points)

| Rule | Trigger / ≤3 parameters | Frames | TRAIN>0 | TEST>0 | Σ TRAIN pts | Σ TEST pts | Max TEST breadth | Best gates | Causal probes |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `HTF_SR_2R` | stop=0.5*ATR14; target=2R; trade with 1D EMA bias at causal swing S/R — HTF EMA + S/R 2R | 13 | 3 | 3 | -1,077.1 | -2,661.4 | 60.0% | 3/7 | 0/0 |
| `SR_20BAR_REJ` | stop=0.75*ATR14; target=2R; wick rejection of prior 20-bar H/L — 20-bar S/R 2R | 13 | 6 | 4 | +852.4 | -973.1 | 33.3% | 3/7 | 0/0 |
| `SR_3STEP_PDHL` | stop=0.75*ATR14; target=2R; breakout -> retest -> continuation — 3-step S/R 2R | 13 | 1 | 0 | +1,637.7 | -43.8 | 0.0% | 2/7 | 0/0 |
| `SR_AM_PDHL_2R` | stop=1.0*ATR14; target=2R; IST hour 09–10 prior-day H/L breakout — morning S/R 2R | 13 | 4 | 1 | -4,002.8 | -2,260.4 | 18.2% | 3/7 | 0/0 |
| `SR_BOX10_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; 10-bar extreme retest — 10-bar box S/R 0.5R-lock | 13 | 3 | 1 | -9,612.0 | -5,829.9 | 37.5% | 3/7 | 0/0 |
| `SR_CROSS_PDHL_2R` | stop=1.0*ATR14; target=2R; own + other-index same-timestamp prior-day H/L breakout — cross-index S/R 2R | 13 | 6 | 0 | +13,706.8 | -10,358.8 | 41.7% | 3/7 | 0/0 |
| `SR_CSR_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50% — causal compute_sr_zones 0.5R-lock | 13 | 4 | 2 | -1,564.2 | -3,314.9 | 60.0% | 3/7 | 0/0 |
| `SR_CSR_REJ_2R` | stop=0.75*ATR14; target=2R; lagged compute_sr_zones edge rejection (0.35ATR band) — causal compute_sr_zones 2R | 13 | 7 | 4 | +1,690.9 | +1,641.4 | 50.0% | 4/8 | 3/3 |
| `SR_D1FVG_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; 1D FVG edge — 1D FVG S/R 0.5R-lock | 13 | 6 | 1 | +2,107.5 | +49.6 | 100.0% | 2/7 | 0/0 |
| `SR_D1PIV_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; 1D P/R1/S1 — 1D pivot S/R 0.5R-lock | 13 | 3 | 2 | -2,935.5 | -2,235.9 | 85.7% | 4/7 | 0/0 |
| `SR_D1SWING_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; 1D swing H/L — 1D swing H/L S/R 0.5R-lock | 13 | 1 | 2 | +9.6 | +101.8 | 100.0% | 2/7 | 0/0 |
| `SR_D1TP_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; 1D typical price — 1D typical-price S/R 0.5R-lock | 13 | 4 | 1 | -540.8 | -1,863.9 | 40.0% | 4/7 | 0/0 |
| `SR_DISP_PDHL` | stop=0.75*ATR14; target=2R; bar range>=1.5*ATR14 + prior-day H/L breakout — displacement S/R 2R | 13 | 8 | 4 | -608.7 | +102.6 | 22.7% | 3/7 | 0/0 |
| `SR_DON20_2R` | stop=1.0*ATR14; target=2R; close beyond prior 20-bar high/low — Donchian-20 S/R 2R | 13 | 10 | 2 | +23,707.4 | -10,019.5 | 21.2% | 3/7 | 0/0 |
| `SR_DUAL_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; dual S/R agreement — dual S/R 0.5R-lock | 13 | 3 | 2 | -7,484.1 | -10,098.2 | 50.0% | 4/8 | 1/1 |
| `SR_EMAPULL_2R` | stop=0.5*ATR14; target=2R; 0.25*ATR touch band on fast EMA in slow-EMA trend — EMA dynamic S/R 2R | 13 | 7 | 6 | -4,711.8 | +2,747.2 | 37.9% | 6/8 | 5/5 |
| `SR_ENV_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; EMA±2ATR band — ATR-envelope S/R 0.5R-lock | 13 | 1 | 0 | -8,079.8 | -6,395.7 | 66.7% | 3/7 | 0/0 |
| `SR_EXPAND_PDHL` | stop=1.0*ATR14; target=2R; prior-day range>=1.2*ATR14 + H/L breakout — range-expansion S/R 2R | 13 | 8 | 4 | +9,404.8 | +14,939.0 | 44.0% | 4/7 | 0/0 |
| `SR_FRACTAL_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; 3-bar fractal pivot — fractal S/R 0.5R-lock | 13 | 1 | 1 | -10,257.4 | -9,727.4 | 27.3% | 3/7 | 0/0 |
| `SR_FRESH_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; fresh 10-bar zone — fresh swing S/R 0.5R-lock | 13 | 0 | 0 | -5,405.2 | -9,226.1 | 22.2% | 2/7 | 0/0 |
| `SR_FVG_FADE_1R` | stop=0.5*ATR14; target=1R; unmitigated FVG edge rejection — FVG fade 1R | 13 | 6 | 3 | -8,897.7 | -3,882.9 | 100.0% | 4/8 | 2/2 |
| `SR_FVG_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50% — FVG edge rejection + 0.5R lock | 13 | 2 | 2 | -27,030.3 | -9,234.3 | 100.0% | 2/7 | 0/0 |
| `SR_FVG_REJ` | stop=0.75*ATR14; target=2R; unmitigated FVG edge gap>=0.25ATR, 0.35ATR band — FVG edge S/R | 13 | 9 | 4 | +16,413.9 | -1,420.0 | 38.5% | 5/8 | 4/4 |
| `SR_FVG_ZONE` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; swing zone + FVG — swing+FVG S/R 0.5R-lock | 13 | 2 | 0 | -831.8 | -631.5 | 0.0% | 3/7 | 0/0 |
| `SR_GAP_FILL` | stop=0.5*ATR14; target=2R; open beyond prior-day H/L then wick fill + rejection — gap-fill S/R 2R | 13 | 7 | 1 | -1,217.9 | -7,447.2 | 27.3% | 3/7 | 0/0 |
| `SR_H4SW_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; 4H swing H/L — 4H swing S/R 0.5R-lock | 13 | 3 | 0 | +49.7 | -313.8 | 33.3% | 3/7 | 0/0 |
| `SR_HTFDUAL_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; swing + 1D FVG agreement — HTF dual S/R 0.5R-lock | 13 | 1 | 0 | +2.2 | +0.0 | 0.0% | 2/7 | 0/0 |
| `SR_INSIDE_BRK` | stop=1.0*ATR14; target=2R; prior bar inside preceding bar + H/L breakout — inside-bar S/R 2R | 13 | 5 | 2 | +3,270.8 | -1,533.6 | 26.9% | 3/7 | 0/0 |
| `SR_LASTBAR_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; prior last-bar H/L — last-bar S/R 0.5R-lock | 13 | 2 | 0 | -6,431.1 | -4,191.4 | 32.9% | 2/7 | 0/0 |
| `SR_MIDRANGE_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; mid-range rejection — mid-range S/R 0.5R-lock | 13 | 2 | 6 | -19,518.6 | -9,623.0 | 100.0% | 4/7 | 0/0 |
| `SR_MSS_SWING` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; MSS + swing S/R — MSS+swing S/R 0.5R-lock | 13 | 4 | 1 | +134.9 | +10.1 | 100.0% | 3/7 | 0/0 |
| `SR_OB_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; order-block edge — order-block S/R 0.5R-lock | 13 | 2 | 5 | -6,994.7 | -3,818.3 | 50.0% | 4/7 | 0/0 |
| `SR_OPEN3_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; first-3-bar H/L — open-3 S/R 0.5R-lock | 13 | 4 | 5 | +111.2 | -10.3 | 40.0% | 5/7 | 0/0 |
| `SR_ORB_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; first-bar H/L — opening-range S/R 0.5R-lock | 13 | 2 | 1 | -2,095.5 | -2,331.4 | 38.5% | 4/8 | 1/1 |
| `SR_PDC_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; prior-day close rejection — prior-day close 0.5R-lock | 13 | 1 | 0 | -2,147.7 | -1,011.2 | 16.7% | 3/7 | 0/0 |
| `SR_PDHL_05BE_2R` | stop=0.5*ATR14; T1=0.5R 50%, BE after 1R; T2=2R 50%; prior-day H/L breakout — prior-day 0.5R+BE 2R | 13 | 3 | 4 | -45,129.0 | -29,658.4 | 29.1% | 3/7 | 0/0 |
| `SR_PDHL_2C_2R` | stop=1.0*ATR14; target=2R; 2 consecutive closes beyond prior-day H/L — prior-day 2-close breakout 2R | 13 | 6 | 2 | +5,746.8 | -22.8 | 21.1% | 4/8 | 2/2 |
| `SR_PDHL_BRK` | stop=1.0*ATR14; target=2R; breakout close outside prior-day H/L — prior-day H/L breakout | 13 | 8 | 1 | +16,031.1 | -15,309.3 | 41.7% | 4/8 | 1/1 |
| `SR_PDHL_BRK_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50% — prior-day H/L breakout + 0.5R lock | 13 | 3 | 4 | -46,497.3 | -30,509.5 | 29.1% | 3/8 | 2/2 |
| `SR_PDHL_CHAND` | stop=1.0*ATR14; arm trail after 1R; trail=2.0*ATR14; cap 8R; prior-day H/L breakout — prior-day H/L chandelier trail | 13 | 8 | 5 | +31,589.5 | +14,069.7 | 52.8% | 5/8 | 5/5 |
| `SR_PDHL_REJ` | stop=0.75*ATR14; target=2R; wick rejection of prior-day H/L — prior-day H/L rejection | 13 | 8 | 1 | +5,025.5 | -28,139.8 | 41.7% | 3/8 | 1/1 |
| `SR_PDHL_REJ_1R` | stop=0.5*ATR14; target=1R; prior-day H/L rejection — prior-day fade 1R | 13 | 7 | 2 | -6,310.6 | -17,172.5 | 44.4% | 3/8 | 1/1 |
| `SR_PDHL_RET` | stop=0.5*ATR14; target=1R; prior-day H/L broken <=5 bars ago, retest rejection — prior-day role-reversal retest | 13 | 5 | 3 | -3,079.0 | -5,767.0 | 33.3% | 5/8 | 2/2 |
| `SR_PDHL_WM` | stop=0.5*depth; T1=0.5R 50%, T2=1.5R 50%; W/M neckline through prior-day H/L +/-1ATR — W/M + prior-day H/L | 13 | 6 | 3 | +1,445.0 | -4,837.1 | 50.0% | 2/7 | 0/0 |
| `SR_PIVOT_BRK` | stop=0.75*ATR14; target=2R; close beyond R1/S1 — pivot breakout | 13 | 4 | 3 | -1,589.4 | -6,351.9 | 47.2% | 4/8 | 3/3 |
| `SR_PIVOT_FADE_1R` | stop=0.5*ATR14; target=1R; reject S1/S2 or R1/R2 toward P — pivot fade 1R | 13 | 6 | 1 | -16,342.6 | -5,205.3 | 52.8% | 3/8 | 1/1 |
| `SR_PIVOT_REJ` | stop=0.75*ATR14; target=central pivot P; reject S1/S2 or R1/R2 — pivot rejection | 13 | 6 | 2 | -22,824.3 | -7,852.2 | 52.8% | 3/8 | 2/2 |
| `SR_PIVOT_ROLE` | stop=0.5*ATR14; target=1R; R1/S1 broken by prior close, retest rejection — pivot role-reversal retest | 13 | 4 | 3 | +1,785.2 | +553.9 | 50.0% | 4/8 | 2/2 |
| `SR_PMHL_BRK` | stop=1.0*ATR14; target=2R; breakout of prior calendar month H/L — prior-month H/L 2R | 13 | 3 | 0 | +17,426.1 | -13,577.8 | 16.1% | 2/7 | 0/0 |
| `SR_PWHL_2C_2R` | stop=1.0*ATR14; target=2R; 2 consecutive closes beyond prior-week H/L — prior-week 2-close breakout 2R | 13 | 3 | 0 | +12,177.4 | -8,674.8 | 31.4% | 3/7 | 0/0 |
| `SR_PWHL_BRK` | stop=1.0*ATR14; target=2R; breakout close outside prior-week H/L — prior-week H/L breakout | 13 | 5 | 0 | +4,865.1 | -3,096.0 | 32.4% | 3/7 | 0/0 |
| `SR_PWHL_BRK_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50% — prior-week H/L breakout + 0.5R lock | 13 | 1 | 1 | -11,808.0 | -9,347.8 | 35.3% | 3/7 | 0/0 |
| `SR_PWHL_REJ` | stop=0.75*ATR14; target=2R; wick rejection of prior-week H/L — prior-week H/L rejection | 13 | 4 | 10 | +9,129.0 | +12,508.1 | 100.0% | 5/8 | 4/4 |
| `SR_PWHL_REJ_1R` | stop=0.5*ATR14; target=1R; prior-week H/L rejection — prior-week fade 1R | 13 | 2 | 10 | -692.9 | +3,610.8 | 100.0% | 7/8 | 4/4 |
| `SR_PWHL_ROLE` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; prior-week H/L retest — weekly role-reversal 0.5R-lock | 13 | 3 | 0 | -9,248.4 | -5,130.9 | 38.5% | 2/7 | 0/0 |
| `SR_ROOM_2R` | stop=0.75*ATR14; target=2R; prior-day H/L rejection with >=2*ATR room to opposite level — clear-room prior-day rejection 2R | 13 | 9 | 0 | +2,952.3 | -586.0 | 28.6% | 3/7 | 0/0 |
| `SR_ROUND_FADE_1R` | stop=0.5*ATR14; target=1R; fresh round-level rejection — round fade 1R | 13 | 5 | 4 | -8,764.7 | -9,613.3 | 60.0% | 4/8 | 2/2 |
| `SR_ROUND_REJ` | stop=0.75*ATR14; target=2R; wick rejection at 100/500-pt round level — round-number rejection | 13 | 11 | 6 | +10,769.9 | -2,647.1 | 50.0% | 5/8 | 5/5 |
| `SR_SLOPE_PDHL` | stop=1.0*ATR14; target=2R; 5-bar EMA slope + EMA level + H/L breakout — EMA-slope S/R 2R | 13 | 8 | 2 | +18,952.6 | -13,030.5 | 33.3% | 3/7 | 0/0 |
| `SR_SQUEEZE_PDHL` | stop=1.0*ATR14; target=2R; prior-day range<=0.8*ATR14 + H/L breakout — range-compression S/R 2R | 13 | 3 | 0 | +11,119.1 | -14,808.6 | 36.1% | 3/7 | 0/0 |
| `SR_SWEEP_HL` | stop=0.5*ATR14; target=opposite prior-day H/L; sweep>=0.25*ATR + reclaim — prior-day liquidity sweep reversal | 13 | 8 | 5 | -2,384.0 | -5,235.7 | 33.3% | 4/8 | 2/2 |
| `SR_SWING_CHAND` | stop=0.75*ATR14; arm trail after 1R; trail=2.0*ATR14; cap 8R; swing S/R rejection — swing S/R chandelier trail | 13 | 7 | 0 | +15,188.6 | -17,620.0 | 21.9% | 3/7 | 0/0 |
| `SR_SWING_FADE_1R` | stop=0.5*ATR14; target=1R; causal swing S/R zone rejection — swing fade 1R | 13 | 3 | 3 | -4,184.8 | -8,053.4 | 50.0% | 3/8 | 1/1 |
| `SR_SWING_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50% — swing S/R rejection + 0.5R lock | 13 | 1 | 0 | -9,317.9 | -11,534.5 | 50.0% | 2/7 | 0/0 |
| `SR_SWING_REJ` | stop=0.75*ATR14; target=2R; >=2-touch causal swing S/R zone, 0.35ATR touch band — swing S/R rejection | 13 | 7 | 2 | +5,349.8 | -7,659.4 | 40.0% | 4/8 | 1/1 |
| `SR_TP_LOCK` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; typical-price rejection — typical-price S/R 0.5R-lock | 13 | 3 | 3 | -23,214.7 | -10,741.2 | 66.7% | 3/7 | 0/0 |
| `SR_TRIPLE_LOCK` | stop=0.5*depth; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; triple confluence — triple confluence 0.5R-lock | 13 | 2 | 3 | -1,781.0 | -2,039.5 | 100.0% | 3/7 | 0/0 |
| `SR_WM_1R` | stop=0.5*depth; target=1R; W/M neckline within 1ATR of causal S/R — W/M + S/R 1R | 13 | 7 | 2 | +994.2 | -7,273.9 | 50.0% | 4/8 | 1/1 |
| `SR_WM_BASE_LOCK` | stop=0.5*depth; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; base at swing S/R — W/M base-at-S/R 0.5R-lock | 13 | 1 | 2 | -2,963.7 | -2,189.6 | 50.0% | 2/7 | 0/0 |
| `SR_WM_CONF` | stop=0.5*depth; T1=0.5R 50%, T2=1.5R 50%; neckline within 1ATR of causal S/R — W/M + S/R confluence | 13 | 8 | 4 | +1,793.1 | -4,847.9 | 50.0% | 4/8 | 2/2 |
| `SR_WM_EDGE_LOCK` | stop=0.5*depth; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; EDGE/APEX W/M — EDGE W/M + 0.5R lock | 13 | 1 | 0 | -286.1 | +0.0 | 0.0% | 2/7 | 0/0 |
| `SR_WM_FRESH_LOCK` | stop=0.5*depth; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; W/M + fresh S/R — W/M fresh S/R 0.5R-lock | 13 | 4 | 3 | +19.3 | +58.9 | 100.0% | 3/7 | 0/0 |
| `SR_WM_HOLD` | stop=0.5*depth; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; 1-bar hold + S/R confluence — W/M+S/R hold confirmation 0.5R-lock | 13 | 3 | 2 | +251.5 | -4,386.8 | 100.0% | 3/7 | 0/0 |
| `SR_WPIV_REJ` | stop=0.5*ATR14; T1=0.5R 50% + lock at 0.5R; T2=1.5R 50%; weekly P/R1/S1 rejection — weekly pivot rejection 0.5R-lock | 13 | 1 | 4 | -12,579.5 | -2,448.4 | 100.0% | 2/7 | 0/0 |

### Support & resistance (S/R) family — best individual rule × dataset (strict gates)

| Wave | Rule | Symbol | TF | Feed | n (TEST) | WR% | Avg win R | Avg loss R | Avg hold | TRAIN pts | TEST pts | Ex-top-3 pts | Top-3 % | PF | DD pts | Base DD | Breadth | Gates | Decision / reason |
|---:|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 8 | `SR_PWHL_REJ_1R` | SENSEX | 1D | upstox | 164 (53) | 23.2 | +1.070 | -0.271 | 1.13 | +625.6 | +3,286.6 | +1,983.0 | 49.3 | 1.362 | 2785.0 | 4082.3 | 43.3% (13/30) | 7/8 | REJECT: breadth 13/30=43.3% <70% or periods<5 |
| 25 | `SR_EMAPULL_2R` | NIFTY | 1h | large | 144 (46) | 12.5 | +2.542 | -0.222 | 1.40 | +322.0 | +714.7 | +239.4 | 76.9 | 1.840 | 285.4 | 731.0 | 25.0% (10/40) | 6/8 | REJECT: breadth 10/40=25.0% <70% or periods<5; top-3 share 76.9% >50% |
| 2 | `SR_PWHL_REJ` | SENSEX | 1D | upstox | 157 (49) | 18.5 | +2.191 | -0.329 | 1.98 | +5,060.5 | +8,933.1 | +6,128.1 | 56.2 | 1.657 | 4285.2 | 4082.3 | 30.0% (9/30) | 5/8 | REJECT: breadth 9/30=30.0% <70% or periods<5; DD 4285.21 >= baseline 4082.27; top-3 share 56.2% >50% |
| 24 | `SR_PDHL_CHAND` | SENSEX | 1D | upstox | 437 (139) | 18.8 | +2.219 | -0.381 | 3.80 | +17,792.8 | +8,042.5 | +7,503.2 | 71.0 | 1.270 | 14253.0 | 4082.3 | 52.8% (19/36) | 5/8 | REJECT: breadth 19/36=52.8% <70% or periods<5; DD 14253.05 >= baseline 4082.27; top-3 share 71.0% >50% |
| 24 | `SR_PDHL_CHAND` | NIFTY | 1D | upstox | 427 (136) | 18.5 | +2.334 | -0.399 | 3.94 | +4,712.8 | +4,094.6 | +3,224.1 | 63.4 | 1.316 | 3190.1 | 711.0 | 44.4% (16/36) | 5/8 | REJECT: breadth 16/36=44.4% <70% or periods<5; DD 3190.13 >= baseline 711.01; top-3 share 63.4% >50% |
| 24 | `SR_PDHL_CHAND` | NIFTY | 1D | large | 424 (136) | 18.4 | +2.399 | -0.406 | 3.95 | +4,960.8 | +3,782.5 | +3,160.0 | 63.9 | 1.309 | 3483.1 | 711.0 | 44.4% (16/36) | 5/8 | REJECT: breadth 16/36=44.4% <70% or periods<5; DD 3483.11 >= baseline 711.01; top-3 share 63.9% >50% |
| 3 | `SR_ROUND_REJ` | NIFTY | 1D | large | 396 (147) | 18.7 | +2.055 | -0.428 | 2.31 | +461.6 | +2,008.8 | +233.1 | 90.6 | 1.111 | 3526.7 | 711.0 | 50.0% (18/36) | 5/8 | REJECT: breadth 18/36=50.0% <70% or periods<5; DD 3526.73 >= baseline 711.01; top-3 share 90.6% >50% |
| 2 | `SR_PWHL_REJ` | NIFTY | 1D | large | 158 (51) | 17.1 | +2.146 | -0.320 | 1.89 | +1,189.4 | +1,581.2 | +604.8 | 78.2 | 1.414 | 1943.0 | 711.0 | 25.8% (8/31) | 5/8 | REJECT: breadth 8/31=25.8% <70% or periods<5; DD 1943.0 >= baseline 711.01; top-3 share 78.2% >50% |
| 2 | `SR_PWHL_REJ` | NIFTY | 1D | upstox | 157 (51) | 17.2 | +2.147 | -0.322 | 1.90 | +1,181.3 | +1,564.7 | +580.2 | 78.9 | 1.411 | 1949.7 | 711.0 | 25.8% (8/31) | 5/8 | REJECT: breadth 8/31=25.8% <70% or periods<5; DD 1949.71 >= baseline 711.01; top-3 share 78.9% >50% |
| 4 | `SR_FVG_REJ` | SENSEX | 1D | upstox | 157 (36) | 42.0 | +1.993 | -1.063 | 4.13 | +8,434.7 | +405.6 | +3,610.6 | 59.2 | 1.174 | 9408.9 | 4082.3 | 37.9% (11/29) | 5/8 | REJECT: breadth 11/29=37.9% <70% or periods<5; DD 9408.9 >= baseline 4082.27; top-3 share 59.2% >50% |
| 2 | `SR_PWHL_REJ` | NIFTY | 1h | large | 40 (12) | 27.5 | +3.157 | -0.345 | 2.38 | +1,745.9 | +322.2 | +293.3 | 85.8 | 3.690 | 405.0 | 731.0 | 33.3% (3/9) | 5/8 | REJECT: TEST n=12<20 (sparse); breadth 3/9=33.3% <70% or periods<5; top-3 share 85.8% >50% |
| 9 | `SR_PDHL_RET` | NIFTY | 1h | large | 84 (22) | 16.7 | +1.651 | -0.406 | 1.25 | -213.8 | +83.2 | -987.1 | 999.0 | 0.908 | 665.4 | 731.0 | 28.6% (6/21) | 5/8 | REJECT: TRAIN pts<=0; breadth 6/21=28.6% <70% or periods<5; ex-top-3 <=0 (top-3 dependent) |
| 81 | `SR_OPEN3_LOCK` | NIFTY | 1h | upstox | 24 (7) | 45.8 | +0.268 | -0.077 | 1.04 | +76.8 | +24.3 | +51.5 | 49.1 | 3.179 | 46.4 | 128.4 | 28.6% (2/7) | 5/7 | REJECT: TEST n=7<20 (sparse); breadth 2/7=28.6% <70% or periods<5 |
| 53 | `SR_EXPAND_PDHL` | SENSEX | 1D | upstox | 139 (35) | 22.3 | +1.780 | -0.283 | 3.08 | +4,574.2 | +10,536.9 | +6,160.9 | 59.2 | 1.708 | 4953.3 | 4082.3 | 41.7% (10/24) | 4/7 | REJECT: breadth 10/24=41.7% <70% or periods<5; DD 4953.27 >= baseline 4082.27; top-3 share 59.2% >50% |
| 53 | `SR_EXPAND_PDHL` | NIFTY | 1D | large | 135 (36) | 23.0 | +1.792 | -0.351 | 3.26 | +932.1 | +2,667.0 | +844.1 | 76.5 | 1.477 | 1750.6 | 711.0 | 44.0% (11/25) | 4/7 | REJECT: breadth 11/25=44.0% <70% or periods<5; DD 1750.57 >= baseline 711.01; top-3 share 76.5% >50% |
| 53 | `SR_EXPAND_PDHL` | NIFTY | 1D | upstox | 136 (35) | 22.1 | +1.803 | -0.346 | 3.22 | +757.2 | +2,570.4 | +583.0 | 82.5 | 1.447 | 1872.7 | 711.0 | 40.0% (10/25) | 4/7 | REJECT: breadth 10/25=40.0% <70% or periods<5; DD 1872.73 >= baseline 711.01; top-3 share 82.5% >50% |

## 1:4 R:R family — family roll-up (index points)

| Rule | Trigger / ≤3 parameters | Frames | TRAIN>0 | TEST>0 | Σ TRAIN pts | Σ TEST pts | Max TEST breadth | Best gates | Causal probes |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `HTF_PDHL_4R` | stop=1.0*ATR14; T1=1R 25%, T2=4R 75%; 1D EMA-aligned prior-day breakout — HTF EMA + prior-day 1:4 | 13 | 8 | 3 | +19,958.1 | -2,776.0 | 33.3% | 4/8 | 3/3 |
| `HTF_WM_14` | stop=0.5*depth; T1=1R 25%, BE after 1R, T2=4R 75%; 1D EMA-aligned W/M — HTF EMA + W/M 1:4 | 13 | 8 | 2 | +1,029.7 | -7,011.2 | 100.0% | 2/7 | 0/0 |
| `RR14_20BAR_REJ` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; prior 20-bar H/L rejection — 20-bar S/R 1:4 | 13 | 6 | 0 | -7,451.8 | -12,054.0 | 50.0% | 3/7 | 0/0 |
| `RR14_2RP_PDHL` | stop=1.0*ATR14; T1=2R 50% + remainder stop at 1R; T2=4R 50%; prior-day H/L breakout — prior-day 1:4 late-partial | 13 | 8 | 1 | +23,312.0 | -4,101.5 | 50.0% | 4/8 | 1/1 |
| `RR14_2RP_WM` | stop=0.5*depth; T1=2R 50% + remainder stop at 1R; T2=4R 50%; W/M — W/M 1:4 late-partial | 13 | 7 | 3 | +4,259.9 | -9,816.9 | 33.3% | 3/8 | 1/1 |
| `RR14_3RP_PDHL` | stop=1.0*ATR14; T1=3R 75% + remainder stop at 1R; T2=4R 25%; prior-day H/L breakout — prior-day 1:4 3R-partial | 13 | 8 | 3 | +24,913.5 | -1,161.4 | 44.4% | 5/8 | 3/3 |
| `RR14_3RP_SR` | stop=0.75*ATR14; T1=3R 75% + remainder stop at 1R; T2=4R 25%; swing S/R rejection — swing S/R 1:4 3R-partial | 13 | 5 | 2 | +6,741.4 | -11,855.0 | 25.0% | 4/8 | 2/2 |
| `RR14_3STEP_PDHL` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; breakout -> retest -> continuation — 3-step S/R 1:4 | 13 | 1 | 1 | +1,338.1 | +10.9 | 33.3% | 3/7 | 0/0 |
| `RR14_AM_PDHL` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; IST hour 09–10 prior-day H/L breakout — morning S/R 1:4 | 13 | 4 | 1 | -4,059.3 | -1,305.7 | 28.1% | 3/7 | 0/0 |
| `RR14_ATRREG_PDHL` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; ATR14>1.1*ATR14_50 + H/L breakout — ATR-regime prior-day 1:4 | 13 | 7 | 0 | +3,746.7 | -8,792.1 | 41.2% | 3/7 | 0/0 |
| `RR14_BOX10` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; 10-bar extreme retest — 10-bar box S/R 1:4 | 13 | 8 | 2 | +4,481.2 | -1,430.7 | 33.3% | 3/7 | 0/0 |
| `RR14_CONF_TRAIL1` | stop=0.5*depth; T1=1R 25%; runner stop->1R after 2R; cap 4R; W/M + S/R — confluence 1:4 + 1R trail | 13 | 9 | 3 | +6,301.8 | -8,611.0 | 50.0% | 3/7 | 0/0 |
| `RR14_CROSS_PDHL` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; own + other-index breakout — cross-index S/R 1:4 | 13 | 6 | 0 | +22,555.7 | -8,394.3 | 52.8% | 2/7 | 0/0 |
| `RR14_CSR_BE` | stop=0.75*ATR14; T1=1R 25%, BE remainder; T2=4R 75% — causal compute_sr_zones 1:4+BE | 13 | 5 | 3 | -3,442.0 | -3,978.5 | 50.0% | 3/8 | 1/1 |
| `RR14_D1FVG_BE` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; 1D FVG edge — 1D FVG S/R 1:4+BE | 13 | 5 | 1 | +2,460.9 | +386.6 | 100.0% | 3/7 | 0/0 |
| `RR14_D1PIV` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; 1D P/R1/S1 — 1D pivot S/R 1:4 | 13 | 6 | 1 | +2,026.8 | -4,438.8 | 50.0% | 3/7 | 0/0 |
| `RR14_D1SWING` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; 1D swing H/L — 1D swing H/L S/R 1:4 | 13 | 1 | 0 | +14.4 | -610.8 | 0.0% | 2/7 | 0/0 |
| `RR14_D1TP` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; 1D typical price — 1D typical-price S/R 1:4 | 13 | 7 | 2 | +3,299.6 | -4,034.0 | 36.4% | 3/7 | 0/0 |
| `RR14_DISP_PDHL` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; bar range>=1.5*ATR14 + H/L breakout — displacement S/R 1:4 | 13 | 7 | 2 | -2,944.0 | -6,915.2 | 22.7% | 3/7 | 0/0 |
| `RR14_DON20` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; close beyond prior 20-bar high/low — Donchian-20 S/R 1:4 | 13 | 8 | 2 | +12,603.6 | -11,413.4 | 30.0% | 3/7 | 0/0 |
| `RR14_DUAL` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; dual S/R agreement — dual S/R 1:4+BE | 13 | 3 | 0 | -4,575.3 | -17,128.1 | 28.1% | 3/7 | 0/0 |
| `RR14_EMAPULL` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; fast-EMA pullback in trend — EMA dynamic S/R 1:4 | 13 | 3 | 2 | -15,347.2 | -8,526.4 | 50.0% | 5/8 | 2/2 |
| `RR14_EMA_SR` | stop=0.75*ATR14; T1=1R 25%; T2=4R 75%; EMA alignment + swing S/R rejection — EMA + S/R 1:4 | 13 | 6 | 2 | +2,491.3 | -2,637.6 | 36.4% | 3/8 | 2/2 |
| `RR14_ENV` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; EMA±2ATR band — ATR-envelope S/R 1:4 | 13 | 5 | 1 | -10,614.7 | -12,335.2 | 40.0% | 3/7 | 0/0 |
| `RR14_EXPAND_PDHL` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; prior-day range>=1.2*ATR14 + breakout — range-expansion S/R 1:4 | 13 | 8 | 5 | +2,509.6 | +11,394.6 | 46.2% | 3/7 | 0/0 |
| `RR14_FRACTAL` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; 3-bar fractal pivot — fractal S/R 1:4 | 13 | 5 | 1 | +3,187.6 | -14,667.9 | 27.3% | 4/7 | 0/0 |
| `RR14_FRESH` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; fresh 10-bar zone — fresh swing S/R 1:4 | 13 | 5 | 1 | -6,662.7 | -15,738.0 | 14.3% | 3/7 | 0/0 |
| `RR14_FVG_BE` | stop=0.75*ATR14; T1=1R 25%, BE after 1R; T2=4R 75% — FVG S/R 1:4 + BE | 13 | 5 | 3 | -1,192.9 | -13,050.0 | 100.0% | 4/8 | 1/1 |
| `RR14_FVG_REJ` | stop=0.75*ATR14; T1=1R 25%; T2=4R 75%; FVG edge rejection — FVG S/R 1:4 | 13 | 8 | 4 | +18,266.4 | +1,685.6 | 41.7% | 5/8 | 4/4 |
| `RR14_FVG_ZONE` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; swing zone + FVG — swing+FVG S/R 1:4 | 13 | 2 | 2 | -2,010.7 | -1,107.4 | 100.0% | 3/7 | 0/0 |
| `RR14_GAP_FILL` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; gap-fill rejection — gap-fill S/R 1:4 | 13 | 4 | 2 | -9,693.6 | -11,472.2 | 35.7% | 4/7 | 0/0 |
| `RR14_H4SW` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; 4H swing H/L — 4H swing S/R 1:4 | 13 | 2 | 0 | -167.2 | -551.7 | 33.3% | 2/7 | 0/0 |
| `RR14_HTFDUAL` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; swing + 1D FVG agreement — HTF dual S/R 1:4 | 13 | 1 | 0 | -75.3 | +0.0 | 0.0% | 2/7 | 0/0 |
| `RR14_INSIDE_BRK` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; inside-bar + H/L breakout — inside-bar S/R 1:4 | 13 | 5 | 4 | +4,301.7 | -4,677.0 | 50.0% | 3/7 | 0/0 |
| `RR14_LADDER_PDHL` | stop=1.0*ATR14; 25%@1R BE, 25%@2R stop->1R, 50%@4R; prior-day H/L breakout — prior-day laddered 1:4 | 13 | 8 | 2 | +22,091.7 | -8,362.4 | 52.8% | 3/7 | 0/0 |
| `RR14_LADDER_WM` | stop=0.5*depth; 25%@1R BE, 25%@2R stop->1R, 50%@4R; W/M breakout — W/M laddered 1:4 | 13 | 7 | 1 | +250.3 | -8,465.9 | 33.3% | 2/7 | 0/0 |
| `RR14_LASTBAR` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; prior last-bar H/L — last-bar S/R 1:4 | 13 | 5 | 1 | +8,872.0 | -9,946.1 | 48.1% | 3/7 | 0/0 |
| `RR14_MIDRANGE` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; mid-range rejection — mid-range S/R 1:4 | 13 | 5 | 0 | -20,321.2 | -17,925.6 | 38.2% | 3/7 | 0/0 |
| `RR14_MSS` | stop=1.0*ATR14; T1=1R 25%; T2=4R 75%; ICT MSS direction — ICT MSS 1:4 | 13 | 4 | 4 | +7,279.2 | -359.8 | 42.9% | 4/8 | 3/3 |
| `RR14_MSS_FVG` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; last ICT MSS direction + FVG edge — MSS-aligned FVG 1:4 | 13 | 6 | 3 | -597.9 | -6,466.4 | 100.0% | 3/7 | 0/0 |
| `RR14_MSS_HTF` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; 1D EMA-aligned ICT MSS — HTF EMA + ICT MSS 1:4 | 13 | 7 | 2 | +717.7 | -3,988.3 | 50.0% | 5/8 | 1/1 |
| `RR14_MSS_MTF` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; 1D MSS + intraday MSS align — MTF ICT MSS 1:4 | 13 | 5 | 2 | +815.9 | -3,090.8 | 50.0% | 3/7 | 0/0 |
| `RR14_MSS_OPP` | stop=1.0*ATR14; T1=1R 25%; runner exits at opposite MSS/S/R (cap 4R) — ICT MSS opposite-exit 1:4 | 13 | 5 | 4 | +6,027.9 | -424.7 | 37.5% | 4/8 | 3/3 |
| `RR14_MSS_SWING` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; MSS + swing S/R — MSS+swing S/R 1:4 | 13 | 4 | 0 | +202.3 | -60.4 | 0.0% | 3/7 | 0/0 |
| `RR14_OB_BE` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; order-block edge — order-block S/R 1:4 | 13 | 3 | 5 | -5,187.1 | +237.1 | 40.0% | 4/7 | 0/0 |
| `RR14_OPEN3` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; first-3-bar H/L — open-3 S/R 1:4 | 13 | 6 | 2 | +56.9 | -1,834.7 | 36.1% | 4/7 | 0/0 |
| `RR14_ORB_BE` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; first-bar H/L — opening-range S/R 1:4+BE | 13 | 3 | 1 | -1,762.2 | -4,600.9 | 37.5% | 4/8 | 1/1 |
| `RR14_PDC` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; prior-day close rejection — prior-day close 1:4 | 13 | 1 | 1 | -3,599.9 | -1,798.0 | 14.3% | 3/7 | 0/0 |
| `RR14_PDHL_05P_BE` | stop=0.75*ATR14; T1=0.5R 25%, BE remainder; T2=4R 75% — prior-day 1:4 early-partial BE | 13 | 6 | 6 | -57,677.3 | -34,359.5 | 31.5% | 4/8 | 4/4 |
| `RR14_PDHL_2C` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; 2 consecutive closes beyond prior-day H/L — prior-day 2-close breakout 1:4 | 13 | 5 | 2 | +587.5 | -583.3 | 25.7% | 4/8 | 2/2 |
| `RR14_PDHL_BE` | stop=1.0*ATR14; T1=1R 25%, BE after 1R; T2=4R 75%; prior-day H/L breakout — prior-day 1:4 + BE | 13 | 8 | 2 | +24,171.9 | -8,349.2 | 52.8% | 4/8 | 2/2 |
| `RR14_PDHL_BRK` | stop=1.0*ATR14; T1=1R 25%; T2=4R 75%; prior-day H/L breakout — prior-day H/L 1:4 | 13 | 8 | 4 | +23,967.9 | +284.7 | 41.7% | 5/8 | 4/4 |
| `RR14_PDHL_CONTRACT` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; ATR14<=0.8*median(ATR14,20) — ATR-contraction prior-day 1:4 | 13 | 3 | 0 | +466.9 | -2,512.5 | 0.0% | 3/7 | 0/0 |
| `RR14_PDHL_DONEXIT` | stop=1.0*ATR14; T1=1R 25%, BE; runner=opposite 20-bar high/low (cap 4R) — prior-day 1R + Donchian runner | 13 | 9 | 2 | +11,020.0 | -13,962.2 | 55.6% | 3/7 | 0/0 |
| `RR14_PDHL_OPP` | stop=1.0*ATR14; T1=1R 25%, BE; runner=opposite prior-day H/L — prior-day 1R+opposite H/L runner | 13 | 3 | 0 | +785.5 | -2,074.4 | 50.0% | 3/7 | 0/0 |
| `RR14_PDHL_OPPMSS` | stop=1.0*ATR14; T1=1R 25%, BE; runner=opposite ICT MSS (cap 4R) — prior-day 1:4 opposite-MSS exit | 13 | 8 | 2 | +24,171.9 | -8,349.2 | 52.8% | 3/7 | 0/0 |
| `RR14_PDHL_RANGESTOP` | stop=0.5*(prior-day H-L); T1=1R 25%, BE; T2=4R 75% — prior-day range-stop 1:4 | 13 | 5 | 2 | -27,925.2 | -26,570.9 | 23.1% | 3/7 | 0/0 |
| `RR14_PDHL_TRAIL2` | stop=1.0*ATR14; T1=1R 25%; trail runner->2R after 2R; cap 4R — prior-day 1:4 + 2R trail | 13 | 8 | 4 | +24,308.1 | +1,278.4 | 50.0% | 5/8 | 4/4 |
| `RR14_PMHL` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; prior calendar month H/L breakout — prior-month H/L 1:4 | 13 | 3 | 0 | +13,311.9 | -9,276.8 | 26.7% | 3/7 | 0/0 |
| `RR14_PWHL_ROLE` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; prior-week H/L retest — weekly role-reversal 1:4 | 13 | 1 | 1 | -9,453.7 | -4,148.3 | 36.0% | 3/7 | 0/0 |
| `RR14_PWHL_TIGHT` | stop=0.5*ATR14; T1=1R 25%, BE; T2=4R 75%; prior-week H/L breakout — tight-stop weekly 1:4 | 13 | 0 | 1 | -16,595.3 | -6,907.7 | 32.4% | 3/7 | 0/0 |
| `RR14_REG_PWHL` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; 1D EMA200 regime + prior-week H/L — EMA200-regime weekly S/R 1:4 | 13 | 3 | 1 | +5,214.3 | -2,674.7 | 31.8% | 3/7 | 0/0 |
| `RR14_SLOPE_PDHL` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; EMA slope + H/L breakout — EMA-slope S/R 1:4 | 13 | 8 | 2 | +21,743.1 | -14,179.5 | 34.3% | 2/7 | 0/0 |
| `RR14_SQUEEZE_PDHL` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; prior-day range<=0.8*ATR14 + H/L breakout — range-compression S/R 1:4 | 13 | 3 | 0 | +23,691.4 | -14,817.2 | 41.7% | 2/7 | 0/0 |
| `RR14_SR_05P_BE` | stop=0.5*ATR14; T1=0.5R 25%, BE remainder; T2=4R 75% — swing S/R 1:4 early-partial BE | 13 | 1 | 0 | -11,622.5 | -12,778.7 | 50.0% | 2/7 | 0/0 |
| `RR14_SR_BE` | stop=0.75*ATR14; T1=1R 25%, BE after 1R; T2=4R 75% — swing S/R 1:4 + BE | 13 | 4 | 0 | -4,143.8 | -19,035.4 | 40.0% | 3/7 | 0/0 |
| `RR14_SR_OPP` | stop=0.75*ATR14; T1=1R 25%, BE; runner=nearest opposite swing S/R — swing S/R 1R+opposite S/R runner | 13 | 6 | 0 | -143.7 | -18,731.5 | 40.0% | 3/7 | 0/0 |
| `RR14_SR_REJ` | stop=0.75*ATR14; T1=1R 25%; T2=4R 75%; causal swing S/R rejection — swing S/R 1:4 | 13 | 8 | 1 | +7,968.0 | -16,094.8 | 21.9% | 4/8 | 1/1 |
| `RR14_SR_TRAIL2` | stop=0.75*ATR14; T1=1R 25%; trail runner->2R after 2R; cap 4R — swing S/R 1:4 + 2R trail | 13 | 8 | 1 | +8,258.3 | -9,558.7 | 33.3% | 4/8 | 1/1 |
| `RR14_SWEEP_HL` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; sweep>=0.25*ATR + reclaim — prior-day liquidity sweep 1:4 | 13 | 6 | 0 | -12,057.9 | -21,906.8 | 66.7% | 3/7 | 0/0 |
| `RR14_SWING_BRK` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; close beyond causal swing S/R — swing S/R breakout 1:4 | 13 | 6 | 1 | +1,818.1 | -1,560.2 | 36.8% | 3/7 | 0/0 |
| `RR14_TP` | stop=0.75*ATR14; T1=1R 25%, BE; T2=4R 75%; typical-price rejection — typical-price S/R 1:4 | 13 | 6 | 0 | -19,711.8 | -10,537.5 | 42.9% | 3/7 | 0/0 |
| `RR14_TRIPLE` | stop=0.5*depth; T1=1R 25%, BE; T2=4R 75%; triple confluence — triple confluence 1:4+BE | 13 | 8 | 3 | +1,340.3 | -6,669.1 | 100.0% | 3/7 | 0/0 |
| `RR14_WM_05P_BE` | stop=0.5*depth; T1=0.5R 25%, BE remainder; T2=4R 75% — W/M 1:4 early-partial BE | 13 | 2 | 2 | -4,368.2 | -4,555.3 | 41.2% | 3/8 | 1/1 |
| `RR14_WM_ATR` | stop=1.0*ATR14; T1=1R 25%; T2=4R 75% — W/M 1:4 ATR-stop | 13 | 9 | 2 | +9,160.4 | -10,275.1 | 25.0% | 3/8 | 2/2 |
| `RR14_WM_ATRTRAIL1` | stop=1.0*ATR14; T1=1R 25%; trail=1*ATR after 1R; cap 4R; W/M — W/M 1:4 ATR trail | 13 | 7 | 2 | +6,156.0 | -9,599.6 | 33.3% | 2/7 | 0/0 |
| `RR14_WM_BASE` | stop=0.5*depth; T1=1R 25%, BE; T2=4R 75%; base at swing S/R — W/M base-at-S/R 1:4 | 13 | 6 | 3 | +670.7 | -6,092.8 | 50.0% | 3/7 | 0/0 |
| `RR14_WM_BE` | stop=0.5*depth; T1=1R 25%, BE after 1R; T2=4R 75%; W/M breakout — W/M 1:4 + BE | 13 | 8 | 3 | +926.8 | -7,798.7 | 33.3% | 3/8 | 2/2 |
| `RR14_WM_DEPTH` | stop=0.5*depth; T1=1R 25%; T2=4R 75% — W/M 1:4 depth-stop | 13 | 10 | 2 | +6,350.1 | -8,742.7 | 22.2% | 4/8 | 2/2 |
| `RR14_WM_EDGE_BE` | stop=0.5*depth; T1=1R 25%, BE remainder; T2=4R 75%; EDGE/APEX W/M — EDGE W/M 1:4 + BE | 13 | 1 | 0 | -286.1 | +0.0 | 0.0% | 2/7 | 0/0 |
| `RR14_WM_EMA` | stop=1.0*ATR14; T1=1R 25%; T2=4R 75%; EMA20>EMA50 & close>EMA20 (inverse short) — EMA-aligned W/M 1:4 | 13 | 8 | 1 | +6,895.3 | -8,600.8 | 12.5% | 2/7 | 0/0 |
| `RR14_WM_FAILFADE` | stop=0.5*ATR14; T1=1R 25%, BE; T2=4R 75%; next-bar W/M breakout failure — W/M failed-breakout fade 1:4 | 13 | 2 | 6 | -532.3 | +2,265.0 | 66.7% | 3/7 | 0/0 |
| `RR14_WM_FRESH` | stop=0.5*depth; T1=1R 25%, BE; T2=4R 75%; W/M + fresh S/R — W/M fresh S/R 1:4 | 13 | 5 | 4 | +1,467.9 | +247.3 | 100.0% | 3/7 | 0/0 |
| `RR14_WM_HOLD` | stop=0.5*depth; T1=1R 25%, BE; T2=4R 75%; 1-bar hold + S/R confluence — W/M+S/R hold confirmation 1:4 | 13 | 1 | 2 | -2,335.6 | -6,628.0 | 50.0% | 3/7 | 0/0 |
| `RR14_WM_LOWVOL` | stop=0.5*depth; T1=1R 25%, BE; T2=4R 75%; ATR14<=median(ATR14,20) — low-vol W/M 1:4 | 13 | 9 | 4 | +3,680.1 | -5,620.1 | 50.0% | 3/7 | 0/0 |
| `RR14_WM_OPPMSS` | stop=1.0*ATR14; T1=1R 25%, BE; runner=opposite ICT MSS (cap 4R); W/M — W/M 1:4 opposite-MSS exit | 13 | 9 | 3 | +4,061.7 | -9,290.8 | 33.3% | 2/7 | 0/0 |
| `RR14_WM_ROOM` | stop=0.5*depth; T1=1R 25%, BE; T2=4R 75%; no opposing swing S/R within 2*ATR — clear-room W/M 1:4 | 13 | 5 | 2 | -3,128.4 | -4,098.0 | 33.3% | 5/8 | 2/2 |
| `RR14_WM_SEP` | stop=0.5*depth; T1=1R 25%, BE; T2=4R 75%; EMA separation>=0.5*ATR14 — EMA-separation W/M 1:4 | 13 | 9 | 1 | +1,125.6 | -6,574.3 | 14.3% | 3/7 | 0/0 |
| `RR14_WM_SRSTOP` | stop=nearest swing S/R beyond base; T1=1R 25%, BE; T2=4R 75%; W/M — W/M 1:4 structural S/R stop | 13 | 10 | 3 | +8,264.6 | -13,462.3 | 33.3% | 3/7 | 0/0 |
| `RR14_WM_TRAIL2` | stop=0.5*depth; T1=1R 25%; trail runner stop->2R after 2R; cap 4R — W/M 1:4 trailing | 13 | 10 | 3 | +6,368.7 | -9,055.3 | 33.3% | 4/8 | 2/2 |
| `RR14_WPIV_BRK` | stop=1.0*ATR14; T1=1R 25%, BE; T2=4R 75%; weekly R1/S1 breakout — weekly pivot breakout 1:4 | 13 | 9 | 1 | +21,228.6 | -7,539.1 | 34.3% | 4/7 | 0/0 |

### 1:4 R:R family — best individual rule × dataset (strict gates)

| Wave | Rule | Symbol | TF | Feed | n (TEST) | WR% | Avg win R | Avg loss R | Avg hold | TRAIN pts | TEST pts | Ex-top-3 pts | Top-3 % | PF | DD pts | Base DD | Breadth | Gates | Decision / reason |
|---:|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| 11 | `RR14_PDHL_TRAIL2` | SENSEX | 1D | upstox | 461 (148) | 21.0 | +1.706 | -0.383 | 3.50 | +12,049.2 | +3,266.3 | +4,613.2 | 69.9 | 1.161 | 11257.2 | 4082.3 | 50.0% (18/36) | 5/8 | REJECT: breadth 18/36=50.0% <70% or periods<5; DD 11257.25 >= baseline 4082.27; top-3 share 69.9% >50% |
| 7 | `RR14_FVG_REJ` | SENSEX | 1D | upstox | 139 (35) | 33.8 | +2.393 | -0.882 | 5.78 | +8,026.1 | +2,515.8 | +1,947.7 | 81.5 | 1.244 | 8007.2 | 4082.3 | 31.0% (9/29) | 5/8 | REJECT: breadth 9/29=31.0% <70% or periods<5; DD 8007.21 >= baseline 4082.27; top-3 share 81.5% >50% |
| 7 | `RR14_PDHL_BRK` | SENSEX | 1D | upstox | 420 (131) | 19.8 | +1.968 | -0.407 | 4.09 | +11,025.5 | +1,781.8 | +2,046.7 | 84.0 | 1.136 | 13874.9 | 4082.3 | 41.7% (15/36) | 5/8 | REJECT: breadth 15/36=41.7% <70% or periods<5; DD 13874.87 >= baseline 4082.27; top-3 share 84.0% >50% |
| 35 | `RR14_3RP_PDHL` | SENSEX | 1D | upstox | 419 (131) | 19.3 | +2.217 | -0.457 | 4.09 | +11,713.4 | +904.7 | +802.1 | 93.6 | 1.120 | 13545.1 | 4082.3 | 44.4% (16/36) | 5/8 | REJECT: breadth 16/36=44.4% <70% or periods<5; DD 13545.15 >= baseline 4082.27; top-3 share 93.6% >50% |
| 29 | `RR14_WM_ROOM` | NIFTY | 1h | large | 44 (9) | 25.0 | +2.373 | -0.347 | 2.57 | +833.0 | +657.2 | +71.1 | 95.2 | 3.066 | 206.6 | 731.0 | 33.3% (3/9) | 5/8 | REJECT: TEST n=9<20 (sparse); breadth 3/9=33.3% <70% or periods<5; top-3 share 95.2% >50% |
| 25 | `RR14_EMAPULL` | NIFTY | 1h | large | 135 (39) | 14.1 | +1.327 | -0.144 | 1.94 | +119.1 | +647.8 | -163.9 | 121.4 | 1.687 | 267.3 | 731.0 | 22.2% (8/36) | 5/8 | REJECT: breadth 8/36=22.2% <70% or periods<5; ex-top-3 <=0 (top-3 dependent); top-3 share 121.4% >50% |
| 23 | `RR14_MSS_HTF` | NIFTY | 1h | large | 24 (3) | 37.5 | +0.655 | -0.133 | 2.96 | +119.7 | +227.5 | +16.2 | 95.3 | 4.736 | 51.6 | 731.0 | 33.3% (1/3) | 5/8 | REJECT: TEST n=3<20 (sparse); breadth 1/3=33.3% <70% or periods<5; top-3 share 95.3% >50% |
| 7 | `RR14_PDHL_BRK` | NIFTY | 1D | upstox | 406 (130) | 19.7 | +2.024 | -0.403 | 4.23 | +4,082.6 | +50.5 | +631.5 | 84.7 | 1.152 | 3300.3 | 711.0 | 38.9% (14/36) | 5/8 | REJECT: breadth 14/36=38.9% <70% or periods<5; DD 3300.3 >= baseline 711.01; top-3 share 84.7% >50% |
| 12 | `HTF_PDHL_4R` | SENSEX | 1D | upstox | 293 (104) | 21.8 | +2.088 | -0.501 | 4.52 | +6,289.2 | +1,323.3 | -1,549.4 | 120.4 | 1.099 | 10579.0 | 4082.3 | 31.4% (11/35) | 4/8 | REJECT: breadth 11/35=31.4% <70% or periods<5; DD 10578.95 >= baseline 4082.27; ex-top-3 <=0 (top-3 dep |
| 35 | `RR14_3RP_PDHL` | NIFTY | 1h | large | 160 (49) | 10.6 | +3.048 | -0.401 | 3.74 | -1,437.2 | +914.6 | -2,684.4 | 999.0 | 0.910 | 2061.1 | 731.0 | 19.0% (8/42) | 4/8 | REJECT: TRAIN pts<=0; breadth 8/42=19.0% <70% or periods<5; DD 2061.08 >= baseline 731.05; ex-top-3 <=0 |
| 31 | `RR14_2RP_PDHL` | NIFTY | 1h | large | 163 (50) | 12.3 | +2.438 | -0.367 | 3.47 | -991.3 | +899.2 | -2,073.9 | 999.0 | 0.982 | 1483.1 | 731.0 | 20.5% (9/44) | 4/8 | REJECT: TRAIN pts<=0; breadth 9/44=20.5% <70% or periods<5; DD 1483.06 >= baseline 731.05; ex-top-3 <=0 |
| 7 | `RR14_FVG_REJ` | NIFTY | 1h | large | 92 (27) | 22.8 | +3.188 | -1.074 | 6.03 | -1,550.4 | +882.5 | -1,978.1 | 999.0 | 0.881 | 2001.6 | 731.0 | 41.7% (10/24) | 4/8 | REJECT: TRAIN pts<=0; breadth 10/24=41.7% <70% or periods<5; DD 2001.58 >= baseline 731.05; ex-top-3 <= |
| 7 | `RR14_PDHL_BRK` | NIFTY | 1h | large | 158 (47) | 10.1 | +2.700 | -0.343 | 3.90 | -1,338.2 | +834.6 | -2,425.1 | 999.0 | 0.898 | 1851.3 | 731.0 | 17.9% (7/39) | 4/8 | REJECT: TRAIN pts<=0; breadth 7/39=17.9% <70% or periods<5; DD 1851.26 >= baseline 731.05; ex-top-3 <=0 |
| 18 | `RR14_PDHL_2C` | NIFTY | 1h | large | 157 (40) | 16.6 | +1.153 | -0.320 | 2.95 | -2,252.5 | +762.0 | -3,200.1 | 999.0 | 0.676 | 2586.6 | 731.0 | 25.7% (9/35) | 4/8 | REJECT: TRAIN pts<=0; breadth 9/35=25.7% <70% or periods<5; DD 2586.59 >= baseline 731.05; ex-top-3 <=0 |
| 7 | `RR14_FVG_REJ` | NIFTY | 1D | upstox | 147 (31) | 30.6 | +2.433 | -0.928 | 5.48 | +1,140.5 | +675.4 | -702.8 | 138.7 | 1.131 | 2266.3 | 711.0 | 29.6% (8/27) | 4/8 | REJECT: breadth 8/27=29.6% <70% or periods<5; DD 2266.32 >= baseline 711.01; ex-top-3 <=0 (top-3 depend |
| 10 | `RR14_PDHL_BE` | NIFTY | 1h | large | 173 (50) | 16.8 | +1.279 | -0.318 | 3.07 | -1,360.6 | +529.5 | -2,752.6 | 999.0 | 0.821 | 1763.4 | 731.0 | 22.0% (9/41) | 4/8 | REJECT: TRAIN pts<=0; breadth 9/41=22.0% <70% or periods<5; DD 1763.44 >= baseline 731.05; ex-top-3 <=0 |

## Baseline W/M 0.5R / 1.5R comparison

| Rule | Symbol | TF | Feed | n (TEST) | WR% | Avg win R | Avg loss R | TRAIN pts | TEST pts | Ex-top-3 pts | PF | DD pts | Breadth | Gates |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `BASE_WM_05_15` | NIFTY | 1D | large | 35 (12) | 28.6 | +1.059 | -0.384 | +314.3 | -679.2 | -855.0 | 0.742 | 711.0 | 9.1% (1/11) | 2/7 |
| `BASE_WM_05_15` | NIFTY | 1D | upstox | 35 (12) | 28.6 | +1.059 | -0.384 | +314.3 | -679.2 | -855.0 | 0.742 | 711.0 | 9.1% (1/11) | 2/7 |
| `BASE_WM_05_15` | NIFTY | 1h | large | 60 (17) | 25.0 | +1.449 | -0.522 | +13.3 | +147.4 | -633.2 | 1.114 | 731.0 | 31.2% (5/16) | 3/8 |
| `BASE_WM_05_15` | NIFTY | 1h | upstox | 8 (3) | 25.0 | +1.000 | -0.375 | -128.4 | +45.3 | -211.1 | 0.606 | 128.4 | 33.3% (1/3) | 2/7 |
| `BASE_WM_05_15` | NIFTY | 2h | upstox | 5 (1) | 40.0 | +1.000 | -0.667 | +16.5 | -45.3 | -198.9 | 0.855 | 153.6 | 0.0% (0/1) | 2/7 |
| `BASE_WM_05_15` | NIFTY | 30m | large | 25 (11) | 24.0 | +1.123 | -0.316 | +17.6 | +32.0 | -145.9 | 1.188 | 136.8 | 33.3% (3/9) | 3/8 |
| `BASE_WM_05_15` | NIFTY | 30m | upstox | 19 (6) | 21.1 | +1.151 | -0.400 | -99.7 | -7.6 | -284.0 | 0.666 | 162.6 | 20.0% (1/5) | 1/7 |
| `BASE_WM_05_15` | NIFTY | 4h | upstox | 0 (0) | 0.0 | +0.000 | +0.000 | +0.0 | +0.0 | +0.0 | 0.000 | 0.0 | 0.0% (0/0) | 1/7 |
| `BASE_WM_05_15` | SENSEX | 1D | upstox | 41 (15) | 21.9 | +1.025 | -0.402 | +631.9 | -3,551.9 | -4,566.6 | 0.525 | 4082.3 | 7.1% (1/14) | 2/7 |
| `BASE_WM_05_15` | SENSEX | 1h | upstox | 11 (5) | 36.4 | +0.802 | -0.464 | +93.0 | -138.5 | -778.1 | 0.944 | 382.1 | 20.0% (1/5) | 2/7 |
| `BASE_WM_05_15` | SENSEX | 2h | upstox | 4 (1) | 50.0 | +1.000 | +0.000 | +510.8 | +0.0 | +0.0 | 99.000 | 0.0 | 0.0% (0/1) | 1/7 |
| `BASE_WM_05_15` | SENSEX | 30m | upstox | 20 (8) | 15.0 | +1.285 | -0.309 | -174.4 | -202.5 | -967.2 | 0.610 | 421.1 | 0.0% (0/7) | 1/7 |
| `BASE_WM_05_15` | SENSEX | 4h | upstox | 0 (0) | 0.0 | +0.000 | +0.000 | +0.0 | +0.0 | +0.0 | 0.000 | 0.0 | 0.0% (0/0) | 1/7 |
| `BASE_WM_TRAIL05` | NIFTY | 1D | large | 35 (12) | 40.0 | +0.338 | -0.355 | -280.1 | -318.9 | -860.6 | 0.462 | 783.7 | 36.4% (4/11) | 1/7 |
| `BASE_WM_TRAIL05` | NIFTY | 1D | upstox | 35 (12) | 40.0 | +0.338 | -0.355 | -280.1 | -320.6 | -860.6 | 0.460 | 785.4 | 36.4% (4/11) | 1/7 |
| `BASE_WM_TRAIL05` | NIFTY | 1h | large | 61 (17) | 32.8 | +0.443 | -0.540 | -749.1 | -32.0 | -1,067.4 | 0.408 | 792.4 | 41.2% (7/17) | 1/7 |
| `BASE_WM_TRAIL05` | NIFTY | 1h | upstox | 8 (3) | 37.5 | +0.307 | -0.400 | -116.1 | +11.3 | -183.4 | 0.429 | 162.8 | 33.3% (1/3) | 2/7 |
| `BASE_WM_TRAIL05` | NIFTY | 2h | upstox | 5 (1) | 40.0 | +0.240 | -0.667 | -112.8 | -45.3 | -198.9 | 0.205 | 158.1 | 0.0% (0/1) | 1/7 |
| `BASE_WM_TRAIL05` | NIFTY | 30m | large | 26 (12) | 26.9 | +0.570 | -0.316 | -50.2 | -24.3 | -227.0 | 0.717 | 172.0 | 33.3% (3/9) | 1/7 |
| `BASE_WM_TRAIL05` | NIFTY | 30m | upstox | 20 (7) | 25.0 | +0.521 | -0.400 | -182.1 | -28.8 | -305.2 | 0.345 | 227.4 | 20.0% (1/5) | 1/7 |
| `BASE_WM_TRAIL05` | NIFTY | 4h | upstox | 0 (0) | 0.0 | +0.000 | +0.000 | +0.0 | +0.0 | +0.0 | 0.000 | 0.0 | 0.0% (0/0) | 1/7 |
| `BASE_WM_TRAIL05` | SENSEX | 1D | upstox | 41 (15) | 34.1 | +0.315 | -0.404 | -643.0 | -2,686.2 | -4,143.3 | 0.356 | 3500.1 | 28.6% (4/14) | 2/7 |
| `BASE_WM_TRAIL05` | SENSEX | 1h | upstox | 11 (5) | 45.5 | +0.425 | -0.500 | -225.6 | +5.8 | -617.0 | 0.700 | 421.0 | 20.0% (1/5) | 2/7 |
| `BASE_WM_TRAIL05` | SENSEX | 2h | upstox | 4 (1) | 50.0 | +0.242 | +0.000 | +123.5 | +0.0 | +0.0 | 99.000 | 0.0 | 0.0% (0/1) | 1/7 |
| `BASE_WM_TRAIL05` | SENSEX | 30m | upstox | 20 (8) | 20.0 | +0.651 | -0.312 | -453.4 | -124.2 | -888.9 | 0.378 | 616.7 | 14.3% (1/7) | 1/7 |
| `BASE_WM_TRAIL05` | SENSEX | 4h | upstox | 0 (0) | 0.0 | +0.000 | +0.000 | +0.0 | +0.0 | +0.0 | 0.000 | 0.0 | 0.0% (0/0) | 1/7 |

## Negative control (deterministic entries, same exit geometry)

| Rule | Symbol | TF | Feed | n (TEST) | TRAIN pts | TEST pts | Ex-top-3 pts | DD pts | Breadth | Gates |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| `CTRL_DET_14` | NIFTY | 1D | large | 144 (44) | -1,151.6 | -2,135.4 | -5,237.4 | 3538.3 | 25.0% (9/36) | 2/7 |
| `CTRL_DET_14` | NIFTY | 1D | upstox | 144 (43) | +1,103.5 | -2,163.4 | -2,906.4 | 2976.4 | 23.5% (8/34) | 3/7 |
| `CTRL_DET_14` | NIFTY | 1h | large | 99 (30) | -2,308.9 | +500.5 | -2,737.5 | 2921.5 | 31.0% (9/29) | 3/7 |
| `CTRL_DET_14` | NIFTY | 1h | upstox | 16 (5) | +326.1 | -86.6 | -390.4 | 327.9 | 20.0% (1/5) | 1/7 |
| `CTRL_DET_14` | NIFTY | 2h | upstox | 9 (3) | +106.7 | -38.4 | -87.6 | 117.5 | 33.3% (1/3) | 2/7 |
| `CTRL_DET_14` | NIFTY | 30m | large | 45 (14) | -114.9 | +288.0 | -490.4 | 255.5 | 33.3% (4/12) | 1/7 |
| `CTRL_DET_14` | NIFTY | 30m | upstox | 31 (10) | +619.3 | -240.5 | -382.4 | 374.2 | 11.1% (1/9) | 1/7 |
| `CTRL_DET_14` | NIFTY | 4h | upstox | 4 (2) | +574.5 | -190.4 | -190.4 | 190.4 | 0.0% (0/2) | 1/7 |
| `CTRL_DET_14` | SENSEX | 1D | upstox | 144 (43) | +2,846.9 | -7,703.4 | -10,878.4 | 9654.9 | 30.3% (10/33) | 3/7 |
| `CTRL_DET_14` | SENSEX | 1h | upstox | 16 (5) | +1,156.6 | -265.8 | -1,250.2 | 1044.3 | 20.0% (1/5) | 1/7 |
| `CTRL_DET_14` | SENSEX | 2h | upstox | 9 (3) | +359.5 | -171.7 | -303.4 | 400.4 | 33.3% (1/3) | 1/7 |
| `CTRL_DET_14` | SENSEX | 30m | upstox | 31 (10) | +1,842.3 | -472.7 | -1,281.5 | 1003.9 | 20.0% (2/10) | 1/7 |
| `CTRL_DET_14` | SENSEX | 4h | upstox | 4 (2) | +1,859.4 | -665.9 | -665.9 | 665.9 | 0.0% (0/2) | 1/7 |
| `CTRL_DET_LOCK` | NIFTY | 1D | large | 144 (44) | -997.8 | -611.3 | -1,829.6 | 1609.1 | 33.3% (12/36) | 2/7 |
| `CTRL_DET_LOCK` | NIFTY | 1D | upstox | 144 (43) | -931.0 | -108.9 | -1,329.3 | 1078.2 | 38.9% (14/36) | 2/7 |
| `CTRL_DET_LOCK` | NIFTY | 1h | large | 99 (30) | -1,218.9 | -94.7 | -1,393.1 | 1342.9 | 33.3% (10/30) | 2/7 |
| `CTRL_DET_LOCK` | NIFTY | 1h | upstox | 16 (5) | -158.1 | -91.5 | -291.5 | 262.4 | 0.0% (0/5) | 1/7 |
| `CTRL_DET_LOCK` | NIFTY | 2h | upstox | 9 (3) | +53.4 | -44.2 | -44.2 | 58.7 | 33.3% (1/3) | 2/7 |
| `CTRL_DET_LOCK` | NIFTY | 30m | large | 45 (14) | -238.8 | -26.4 | -294.4 | 271.8 | 35.7% (5/14) | 1/7 |
| `CTRL_DET_LOCK` | NIFTY | 30m | upstox | 31 (10) | -233.2 | +5.1 | -255.0 | 250.5 | 40.0% (4/10) | 2/7 |
| `CTRL_DET_LOCK` | NIFTY | 4h | upstox | 4 (2) | +25.6 | -95.2 | -95.2 | 95.2 | 0.0% (0/2) | 2/7 |
| `CTRL_DET_LOCK` | SENSEX | 1D | upstox | 144 (43) | -2,620.2 | -1,377.4 | -5,569.8 | 3997.6 | 36.1% (13/36) | 3/7 |
| `CTRL_DET_LOCK` | SENSEX | 1h | upstox | 16 (5) | -477.1 | -304.5 | -923.6 | 825.1 | 0.0% (0/5) | 1/7 |
| `CTRL_DET_LOCK` | SENSEX | 2h | upstox | 9 (3) | +618.7 | -152.3 | -152.3 | 200.2 | 33.3% (1/3) | 1/7 |
| `CTRL_DET_LOCK` | SENSEX | 30m | upstox | 31 (10) | -763.8 | +17.5 | -836.3 | 821.0 | 40.0% (4/10) | 2/7 |
| `CTRL_DET_LOCK` | SENSEX | 4h | upstox | 4 (2) | -337.2 | -332.9 | -337.2 | 670.1 | 0.0% (0/2) | 1/7 |

Control entries carry no S/R or 1:4 signal information; they isolate the exit mechanics and confirm that no positive result is an artefact of partial/trail bookkeeping.

The baseline itself fails the ≥70% positive held-out-period breadth gate on every frame (best 41.2% on NIFTY 1h `large`), so requiring candidates to beat its DD while clearing 70% breadth is a deliberately hard, non-fitted benchmark.

## Gate failure census and what the waves established

| Gate | Passed | Failed | Not evaluable |
|---|---:|---:|---:|
| TRAIN pts > 0 | 856 | 1341 | 0 |
| TEST pts > 0 | 345 | 1852 | 0 |
| TEST n ≥ 20 | 430 | 1767 | 0 |
| ≥70% positive held-out periods, ≥5 periods | 1 | 2196 | 0 |
| DD < W/M baseline DD | 553 | 1644 | 0 |
| Ex-top-3 > 0 | 70 | 2127 | 0 |
| Top-3 share ≤ 50% of net | 1515 | 682 | 0 |
| Causal prefix probe | 119 | 0 | 2078 |
| Doubled stated costs > 0 | 0 | 0 | 2197 |

Findings (all in index points / R, gross-before-costs):

- **Only sparse breadth exception:** `SR_D1PIV_LOCK` on NIFTY 4h (upstox) clears ≥70% positive held-out periods with 6/7 (85.7%), but TEST n=7<20 (sparse), DD 91.1 ≥ baseline 0.0 (baseline had no trades on that frame), and top-3 share exceeds 50% — so it is still REJECT.
- **S/R works economically on daily bars but is not period-broad:** e.g. `SR_PWHL_REJ` SENSEX 1D `upstox` nets +5,060.49 TRAIN / +8,933.07 TEST pts with ex-top-3 +6,128.15 pts and causal probe pass, yet only 9/30 (30.0%) TEST months are positive and DD 4,285.21 is marginally above the 4,082.27 baseline. Its tight-stop sibling `SR_PWHL_REJ_1R` (wave 8) passes **7 of 8** evaluable gates — TRAIN +625.65, TEST +3,286.55, ex-top-3 +1,983.01, DD 2,784.98 < 4,082.27, causal probe pass — and still fails only breadth (13/30 = 43.3%).
- **1:4 R:R is top-3 dependent:** `RR14_PDHL_TRAIL2` SENSEX 1D `upstox` reaches +12,049.25 TRAIN / +3,266.31 TEST and ex-top-3 +4,613.18 with 50.0% monthly breadth, but DD 11,257.25 ≫ baseline 4,082.27. Adding breakeven after 1R or a 0.5R early partial (waves 10, 15) cuts single-trade dependence on some datasets but does not lift positive-month breadth above 50%.
- **0.5R-lock exits (P6 generalisation) do not rescue HTF breadth:** waves 13/14/16/19 applied the repo's live 0.5R-lock benchmark to S/R, lagged `compute_sr_zones`, lagged 1D FVG and triple-confluence entries; none reached ≥70% positive periods.
- **Intraday HTF (30m/1h/2h/4h) is trade-sparse:** Upstox V3 GET-only intraday history covers 28 Oct 2026, 09:15 AM IST → 29 Dec 2026, 09:45 AM IST; TEST n is <20 for most 30m–4h rules and 4h has fewer than 5 TEST sessions on some rules, so those evaluations are explicitly marked sparse and are not treated as statistical proof.
- **No parameter was optimised on TEST:** each wave is a pre-defined structural hypothesis with ≤3 parameters; all evaluations (including rejects) are logged to `htf_research_in.jsonl`.
- **Multiple testing:** 2197 logged evaluations across 169 rules means any single passing result would need out-of-sample confirmation; here none pass, so the multiplicity caveat does not change the verdict.

## Independent verification

`htf_research_in_verify.py` replayed one randomly chosen logged trade from **every rule** (169 trades) with an independent bar-by-bar P&L loop: **0 mismatches >0.05 pts**, **0 chronology/split violations** across all 119,745 logged trades, and **0 ₹ / proxy / synthetic-premium metric fields** anywhere in `htf_research_in.jsonl`. A full replay of all 118,721 logged trades found only 4 boundary cases (>0.05 pts) caused by replaying from 2-decimal logged target levels instead of the unrounded 4R level; no core execution bug was found. One genuine causal bug was found and fixed during the loop: `compute_sr_zones` confirmation order originally depended on truncated frame length; it now depends on absolute bar index, waves 16 and 26 were re-run, and the failing prefix probe passes.

## Why the ≥70% breadth gate fails (structural diagnosis)

Across **25,953** daily TEST trades in **10,056** rule × dataset × month periods, the median month contains **2 trades** (37.0% have 1 trade; 60.3% have ≤2), and the per-trade win rate is **19.9%**, yielding **28.9% positive months**. By trade count per month: 1 trade(s) → 21.8% positive (3,723 periods), 2 trade(s) → 32.6% positive (2,338 periods), 3 trade(s) → 36.6% positive (1,537 periods), 4 trade(s) → 36.3% positive (937 periods). With median 1-2 trades per TEST month and ~20% trade win rate, the probability of a positive month is ~20-40%; reaching >=70% positive months requires either ~70% per-trade win rate or >5 trades/month with strong positive expectancy, neither of which these simple causal HTF S/R or 1:4 R:R rules exhibit.

## Pure TRAIN selection check (wave 56)

Across 689 evaluations with n_train ≥20 and n_test ≥10, the TRAIN-vs-TEST net-points correlation is **0.252**; only **82/352** (23.3%) TRAIN-positive evaluations are also TEST-positive. Ranking purely by TRAIN PF (then DD) selects 8 leaders, of which only 1 has positive TEST points and none clear ≥70% positive held-out-period breadth. There is no generalising HTF edge to overfit — the TRAIN/TEST split is honest and unrewarding for this rule space.

## TRAIN vs TEST positive-period breadth (leading rules)

| Rule | Symbol | TF | Feed | TRAIN breadth | TEST breadth |
|---|---|---|---|---:|---:|
| `SR_PWHL_REJ_1R` | SENSEX | 1D | upstox | 22.7% (66 periods) | 43.3% (30 periods) |
| `SR_EMAPULL_2R` | NIFTY | 1h | large | 9.1% (77 periods) | 25.0% (40 periods) |
| `SR_PWHL_REJ` | SENSEX | 1D | upstox | 24.2% (66 periods) | 30.0% (30 periods) |
| `SR_PDHL_CHAND` | SENSEX | 1D | upstox | 58.3% (84 periods) | 52.8% (36 periods) |
| `SR_PDHL_CHAND` | NIFTY | 1D | upstox | 53.6% (84 periods) | 44.4% (36 periods) |
| `SR_PDHL_CHAND` | NIFTY | 1D | large | 54.8% (84 periods) | 44.4% (36 periods) |
| `RR14_PDHL_TRAIL2` | SENSEX | 1D | upstox | 62.7% (83 periods) | 50.0% (36 periods) |
| `RR14_FVG_REJ` | SENSEX | 1D | upstox | 49.3% (69 periods) | 31.0% (29 periods) |
| `SR_ROUND_REJ` | NIFTY | 1D | large | 44.2% (77 periods) | 50.0% (36 periods) |
| `RR14_PDHL_BRK` | SENSEX | 1D | upstox | 57.1% (84 periods) | 41.7% (36 periods) |

Leading rules' positive-period breadth degrades from TRAIN to held-out TEST, consistent with no durable HTF S/R or 1:4 edge. Even on TRAIN, no leading rule reaches 70% positive months (best 62.7%), so the >70% held-out breadth gate is not an artefact of the split.

## Best near-miss robustness audit (wave 38)

- Best near-miss: `SR_PWHL_REJ_1R` on SENSEX 1D (upstox) — **7/8 evaluable gates pass** (Wave 8) and REJECT solely on held-out-period breadth.
- Monthly TEST breadth **43.3%** (13/30 positive months); quarterly TEST breadth **50.0%** (6/12 positive quarters) — still below 70% under both period definitions, so the verdict is not a granularity artefact.
- Yearly TEST net points: 2024: +671.7, 2025: +1,114.4, 2026: +1,500.5; ex-top-3 +1,983.0 pts, top-3 share 49.3% (≤50%), DD 2785.0 < baseline 4082.3; causal 5-cut prefix probe passed; doubled-cost gate NOT EVALUABLE (no real premium replay).

## Exact surviving rules and operational conclusion

**NONE.** No HTF S/R or 1:4 R:R rule for NIFTY or SENSEX satisfies the strict gates (chronological TRAIN/TEST, ≥70% positive held-out periods with ≥5 periods, DD < baseline, ex-top-3 > 0, top-3 ≤50% of net, causal prefix probe, TEST n ≥20 where data permits). Do not deploy any of these HTF rules on NIFTY/SENSEX from this research. If real historical option chain LTPs are later logged, a costs-and-premium replay can be added; until then the doubled-cost gate remains **NOT EVALUABLE** and all point figures are **gross-before-costs with no real premium replay**.

## Artifacts

- `/workspaces/test-rag/.agent-artifacts/w-m-research/htf_research_in.jsonl` — one record per wave × rule × symbol × TF × source with all gate metrics and keep/reject reason.
- `/workspaces/test-rag/.agent-artifacts/w-m-research/htf_research_in_trades.jsonl` — every individual trade with IST entry/exit timestamps, stop, target, risk, points and R-multiple.
- `/workspaces/test-rag/.agent-artifacts/w-m-research/htf_research_in_probes.json` — causal future-corruption prefix probe results (1317 rule × dataset pairs, 1317 with 0 mismatches, 0 failures).
- `/workspaces/test-rag/.agent-artifacts/w-m-research/htf_research_in_audit.json` — best near-miss robustness stress (monthly/quarterly/yearly TEST, top-3, costs).
- `/workspaces/test-rag/.agent-artifacts/w-m-research/htf_research_in_core.py`, `htf_research_in_waves.py`, `htf_research_in_run.py`, `htf_research_in_fetch.py`, `htf_research_in_report.py`, `htf_research_in_verify.py`, `htf_research_in_verify_all.py`, `htf_research_in_diag.py`, `htf_research_in_audit.py`, `htf_research_in_probe_final.py`, `htf_research_in_trainselect.py`, `htf_research_in_trainbreadth.py`, `htf_research_in_finalize.py`, `htf_research_in_finalcheck.py` and `htf_research_in_cache/` — reproducible pipeline (GET-only Upstox V3 historical candles).
