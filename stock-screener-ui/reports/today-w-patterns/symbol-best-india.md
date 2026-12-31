# Independent per-symbol W/M strategy search — NIFTY and SENSEX

Generated 30 Dec 2026, 12:57 PM IST. Advisory research only — no orders, no DB writes. Every rule below is strictly causal at the breakout bar, uses the single detector `chart_patterns.detectors.structure.enumerate_structural_patterns`, and charges costs through the single source `backtest.costs.calculate_trading_costs`.

## Bottom line — one simple rule per symbol

| Symbol | Chosen rule (parameters changed from baseline) | TRAIN WR / DD / net | TEST WR / DD / net | Verdict |
|---|---|---|---|---|
| **NIFTY** | **Cap the runner at 1.0×depth instead of 1.5×depth** — bank 50% at 0.5R, 50% at 1.0R; stop 0.5R; session 09:30–14:55 IST (**1 parameter**) | 39.1% / −₹2,537 / +₹92,165 | **33.1% / −₹2,075 / +₹22,702** (PF 1.69) | Robust intraday improvement; paper/live advisory only |
| **SENSEX** | **Tighten the stop to 0.35×depth** (from 0.5×depth); keep 50% at 0.5R + 50% at 1.5R; session 09:30–14:55 IST (**1 parameter**) | 49.7% / −₹1,321 / +₹67,114 | **44.7% / −₹1,671 / +₹26,150** (PF 2.35) | Robust **intraday execution** improvement, but **no robust long-horizon (1h) edge** — provisional only |

Both rules beat their symbol's own baseline on **win rate, max drawdown and net P&L on held-out TEST**, with positive results on **100% of TEST weeks** and **6/8 of the final 8 held-out days**. Neither rule was chosen by fitting on TEST: all 17 single-parameter candidates were ranked on TRAIN first, then confirmed or rejected on TEST.

## Data, execution and cost honesty

- **Primary intraday data:** Upstox 1-minute candles (historical + intraday via `reports/today-w-patterns/live_nifty_sensex.py`) for **NIFTY and SENSEX**, 28 Sep 2026, 09:15 AM IST → 30 Dec 2026, 12:44 PM IST (64 sessions, 23,685 / 23,683 1m bars). 5m resampled frames used as a cross-timeframe sanity check.
- **Long-horizon check:** yfinance 1-hour `^NSEI` and `^BSESN`, 30 Dec 2025, 12:15 PM IST → 30 Dec 2026, 12:15 PM IST; 10-month window 04 Mar 2026 → 29 Dec 2026.
- **Chronological split (1m):** TRAIN = 28 Sep 2026 → 27 Nov 2026 (42 sessions); TEST = 30 Nov 2026 → 30 Dec 2026 (22 sessions). Because the rules are causally fixed (no per-day fitting), leave-one-day-out on the last 8 sessions (18 Dec → 30 Dec 2026) is exactly the held-out day's P&L.
- **Execution:** next-bar-open fill, conservative stop-first on ambiguous bars, 15:25 IST EOD square-off, breakout must occur in 09:30–14:55 IST, detector universe = EDGE/APEX plus GOLD/STANDARD (the live runner's `refined_partial_edges` gate).
- **Costs:** `backtest.costs.calculate_trading_costs` is the single source — Indian **intraday equity** schedule (0.03% brokerage capped at ₹20/order, 0.025% sell STT, 0.003% buy stamp duty, exchange/SEBI/GST), called with no `side` argument (default LONG: buy at entry, sell at exit). **It has no delivery mode and no option-specific leg**; partial exits are charged as two half-lot round trips.
- **P&L is an ITM option proxy, not real option fills:** no historical NIFTY/SENSEX option premiums exist locally, so index points × delta 0.70 × lot (NIFTY 65, SENSEX 20) with the nearest 1-step ITM strike for the premium estimate. Costs are 4–6% of gross on 1m (higher on the weaker TEST window), so the result is not a brokerage artefact.

**Baseline** = live runner's `refined_partial_edges`: 50% banked at 0.5×depth, 50% runner to 1.5×depth, stop = entry − 0.5×depth, session 09:30–14:55 IST.

**Gate (all required):** positive net on TRAIN and TEST; positive net on ≥70% of held-out TEST days and ≥70% of the final 8 LODO days; max DD lower than baseline on both TRAIN and TEST; TEST n ≥ 20; reject single-period winners.

## NIFTY — cap the runner at 1.0R (1 parameter)

**Rule:** keep every baseline condition; change only the runner target from 1.5×depth to **1.0×depth** (bank 50% at 0.5R, 50% at 1.0R; stop 0.5R; 09:30–14:55 IST). Economics: most 1m W/M breakouts exhaust their move within 1R, so taking the second half off at 1R avoids giving back open runner P&L into the 15:25 square-off while keeping the same stop and signal set.

| NIFTY 1m | Trades (wins) | WR | Gross | Costs | Net | PF | Max DD | Positive days | Positive weeks |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **TRAIN — Baseline** | 635 (199) | 31.3% | +₹107,967 | ₹4,316 | +₹103,651 | 2.77 | −₹2,949 | 83.3% | 100% |
| **TRAIN — 1.0R cap** | 635 (248) | **39.1%** | +₹96,473 | ₹4,308 | +₹92,165 | 2.58 | **−₹2,537** | 83.3% | 100% |
| **TEST — Baseline** | 326 (78) | 23.9% | +₹22,375 | ₹2,296 | +₹20,079 | 1.61 | −₹2,822 | 81.8% | 100% |
| **TEST — 1.0R cap** | 326 (108) | **33.1%** | +₹24,999 | ₹2,298 | **+₹22,702** | **1.69** | **−₹2,075** | 72.7% | 100% |
| **LODO8 — Baseline** | 113 (25) | 22.1% | +₹6,206 | ₹812 | +₹5,395 | 1.50 | −₹1,750 | 87.5% | 100% |
| **LODO8 — 1.0R cap** | 113 (34) | **30.1%** | +₹6,675 | ₹812 | **+₹5,864** | **1.54** | **−₹1,695** | 75.0% | 100% |
| Full 64 sessions — 1.0R cap | 961 (356) | 37.0% | +₹121,473 | ₹6,606 | +₹114,867 | 2.26 | −₹2,537 | 79.7% | 100% |

- **Held-out periods:** TEST weekly P&L was positive in **5/5 weeks** (week 49 +₹4,659, week 50 +₹2,885, week 51 +₹10,475, week 52 +₹1,702, week 53 +₹2,982); 16/22 TEST days positive (72.7%); LODO8 6/8 days positive (75.0%).
- **Plateau, not a knife-edge:** runner cap 0.8R → 1.5R is positive on both TRAIN and TEST with DD below baseline everywhere. 1.0R is the round, conservative middle of that plateau (0.9R gives TEST +₹22,945 / DD −₹2,073 / WR 35.6%; 1.2R gives +₹19,926 / DD −₹2,356 / WR 28.2%).
- **Cross-timeframe:** on 5m bars the 1.0R cap improves WR 32.3% → 36.9%, net +₹64,261 → +₹55,572, and lowers DD −₹2,926 → −₹2,833. On 1h 10m (n=20) it is essentially flat vs baseline (+₹31,195 vs +₹31,338, same DD).
- **Optional 2-parameter variant (not chosen):** adding a wider 0.75R stop to the 1.0R cap raises WR to 50.4% TRAIN / 42.6% TEST and net to +₹115,926 / +₹28,038 with 1m DD −₹2,329 / −₹2,166 (all 1m gates pass, LODO8 7/8 days). However its 5m DD worsens to −₹4,390 (baseline −₹2,926) and 1h DD to −₹2,483 (baseline −₹1,658), so it is **less robust across timeframes**; the 1-parameter cap is the recommendation.
- **Long-horizon honesty (10-month 1h):** under the `backtest_10m.py` all-grades/20-bar contract, NIFTY is positive on both halves (TRAIN +₹74,047, PF 2.25, 42.9% WR; TEST +₹24,656, PF 1.32, 36.0% WR), and with the 1.0R cap TEST WR improves to 40.0%, but 1h TEST DD is slightly higher (−₹46,944 vs −₹45,458), so there is no 1h DD win. **No 1h candidate passed ≥70% positive monthly buckets** (only 46 signals across 10 months, ~5/month), so the high-WR/low-DD claim rests on the 1m/5m intraday validation, not on 1h.

## SENSEX — tighten the stop to 0.35R (1 parameter), with a long-horizon caveat

**Rule:** keep every baseline condition; change only the stop from 0.5×depth to **0.35×depth** (bank 50% at 0.5R, 50% runner to 1.5R; 09:30–14:55 IST). Economics: bank the 0.5R partial, then cut the leftover runner faster on reversal — small losses on the second half instead of round-tripping to a 0.5R stop. This produces more small wins and a materially shallower equity trough.

| SENSEX 1m | Trades (wins) | WR | Gross | Costs | Net | PF | Max DD | Positive days | Positive weeks |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **TRAIN — Baseline** | 499 (159) | 31.9% | +₹72,708 | ₹3,001 | +₹69,707 | 2.73 | −₹2,104 | 85.7% | 100% |
| **TRAIN — 0.35R stop** | 499 (248) | **49.7%** | +₹70,112 | ₹2,999 | +₹67,114 | **3.10** | **−₹1,321** | 88.1% | 100% |
| **TEST — Baseline** | 273 (72) | 26.4% | +₹27,426 | ₹1,759 | +₹25,667 | 2.02 | −₹2,512 | 81.8% | 100% |
| **TEST — 0.35R stop** | 273 (122) | **44.7%** | +₹27,910 | ₹1,760 | **+₹26,150** | **2.35** | **−₹1,671** | 86.4% | 100% |
| **LODO8 — Baseline** | 93 (26) | 28.0% | +₹9,018 | ₹590 | +₹8,429 | 2.09 | −₹1,952 | 87.5% | 100% |
| **LODO8 — 0.35R stop** | 93 (41) | **44.1%** | +₹7,380 | ₹589 | +₹6,791 | **2.14** | **−₹1,146** | 75.0% | 100% |
| Full 64 sessions — 0.35R stop | 772 (370) | 47.9% | +₹98,022 | ₹4,758 | +₹93,264 | 2.82 | −₹1,671 | 87.5% | 100% |

- **Held-out periods:** TEST weekly P&L positive in **5/5 weeks** (week 49 +₹10,925, week 50 +₹2,855, week 51 +₹6,023, week 52 +₹4,518, week 53 +₹1,829); 19/22 TEST days positive (86.4%); LODO8 6/8 days positive (75.0%).
- **Plateau:** stop 0.25R → 0.45R is positive on both TRAIN and TEST with WR 41–55% / 41–48% and DD below baseline in every case (0.25R: TEST +₹29,417, WR 40.7%, DD −₹1,106, PF 2.95; 0.40R: TEST +₹25,539, WR 47.3%, DD −₹2,020, PF 2.21). 0.35R is the centre of that plateau.
- **Cross-timeframe caveat:** on 5m bars net stays positive (+₹42,411, WR 39.3%) but DD **worsens** to −₹3,869 (baseline −₹2,568). On 1h 10m WR improves 34.8% → 39.1%, PF 3.18 → 4.19, and DD improves −₹6,928 → −₹5,408. So the stop tightening is stable on 1m/1h but not on 5m DD.
- **Blunt long-horizon verdict — no robust SENSEX 10-month edge:** on the 10-month 1h split (04 Mar → 03 Aug 2026 TRAIN, 04 Aug → 29 Dec 2026 TEST, `backtest_10m.py` contract, n=21 TRAIN / 25 TEST), the baseline is **net negative on TRAIN (−₹23,838, PF 0.79)** and barely positive on TEST (+₹9,771, PF 1.16). The 0.35R stop **does not fix the TRAIN half** (−₹18,083, PF 0.83), though it improves TEST to +₹23,873 (PF 1.52) with lower DD in both halves (−₹60,334 vs −₹63,806; −₹15,142 vs −₹20,522). **No SENSEX candidate passed the ≥70% positive monthly bucket gate on 1h.** Therefore SENSEX has a real, measured **1m intraday execution improvement over the last 64 sessions**, but there is **no evidence of a durable 10-month SENSEX edge**; treat SENSEX as provisional / paper-only and do not promote it to a live capital strategy until a longer intraday history confirms it.
- **More conservative SENSEX alternative (also passes all 1m gates):** require an aligned second-leg FVG (`aligned_fvg_count ≥ 1`, 1 parameter) instead of tightening the stop — TEST WR 31.8%, net +₹23,436, PF 2.73, DD −₹1,678, TRAIN WR 34.1%, DD −₹1,464, and 5m DD −₹2,298 (below baseline). Lower win rate, but better 5m DD and no 0.35R noise-sensitivity.

## Rejected candidates (both symbols)

- **Tier gates** (EDGE/APEX only, GOLD+, adding plain PLATINUM) failed DD or positive-day gates on both symbols; EDGE-only had tiny samples (NIFTY 33 TEST trades, WR 18.2%; SENSEX 38, WR 21.1%) and negative TRAIN net on SENSEX (−₹107).
- **One signal per day** failed on both (NIFTY TEST net −₹488, WR 13.6%; SENSEX TEST only 22 trades, 27.3% positive days).
- **Session-window narrowing** (09:45–14:30, 10:00–14:00, morning-only) failed DD or positive-day gates; the existing 09:30–14:55 edge remains best.
- **Target 1R single / 0.5R single** produced high headline WR (48–55%) but **higher drawdown and negative TEST net** on both symbols (−₹7,423 / −₹10,078 NIFTY; +₹1,931 PF 1.03 / −₹1,100 SENSEX) — classic overfitting trap.
- **NIFTY `tight_depth_1.2atr`** passed 1m gates (TEST PF 4.37, DD −₹950) but **collapsed on 5m** (net −₹1,777, DD −₹3,905, 18.5% positive days) and on 1h TRAIN (−₹527) — rejected as timeframe-fragile. The same filter on SENSEX failed positive-day gates (55.6% TEST days).
- **NIFTY `stop_0.35r`** failed DD+held-out gates; SENSEX `tp_0.5_1.0` failed TEST DD (−₹2,888 vs −₹2,512) — confirming per-symbol divergence rather than one universal rule.

## Practical recommendation

1. **NIFTY:** use the 1-parameter 1.0R runner cap on 1m signals; keep the live runner's detector, tier gate, session edge, 0.5R stop and cost accounting. Expected profile (TEST): ~33% WR, ~₹2,075 max DD on ₹22,702 net, PF ~1.69.
2. **SENSEX:** use the 1-parameter 0.35R stop on 1m signals, **stressed as provisional only** (no durable 10-month 1h edge; 5m DD worse). If 5m DD matters more than WR, use the `fvg_confirm` variant instead.
3. Do **not** increase position size or promote either to live capital on this evidence alone: the sample is 64 intraday sessions (Sep–Dec 2026), P&L uses a delta-0.70 ITM proxy rather than real option fills, `calculate_trading_costs` has no delivery/option mode, and stop-first on ambiguous 1m bars is conservative. All numbers are advisory, not executed fills.

Artifacts: `sym_in_core.py`, `sym_in_explore.py`, `sym_in_research.py`, `sym_in_stress.py`, `sym_in_long.py`, `sym_in_final.py` and their `sym_in_*.json` outputs under `/workspaces/test-rag/.agent-artifacts/w-m-research/`.
