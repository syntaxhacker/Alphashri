# Cutoff check — `vg_time_ok` 14:55 vs 15:25 IST (NIFTY / SENSEX W/M)

**Verdict: restore 14:55 IST.** Relaxing the breakout gate to 15:25 IST adds closing-hour churn, not a robust edge. Sample size is small (28 added trades across 13 symbol-sessions), so this is a risk/cost judgment backed by consistent negative direction across every independent data snapshot, not a high-confidence statistical rejection.

Generated 30 Dec 2026, 3:38 PM IST. Read-only check; scripts and full trade-level JSON are in `/workspaces/test-rag/.agent-artifacts/w-m-research/cutoff_check_run.py` and `cutoff_check_results.json`.

## Method

- Detector: `chart_patterns.detectors.structure.enumerate_structural_patterns` on 1m/5m/15m/30m frames; live grades (`EDGE`, `PLATINUM`, `GOLD`, `STANDARD`), 09:30 IST open gate.
- Execution (mirrors `live_nifty_sensex.py:apply_fill_levels` / `classify_signal`, verified to reproduce the 30 Dec live `signals.json` P&L to the rupee): next-bar-open entry, conservative stop-first on the 1m bar, 50% banked at 0.5R + 50% runner to 1.5R, stop = entry − 0.5×depth, 15:25 IST square-off, causal 60-min time exit, 1-step ITM CE/PE proxy (delta 0.70, NIFTY lot 65 / SENSEX lot 20), costs via `backtest.costs.calculate_trading_costs`.
- `14:55` = old guard (09:30 ≤ t < 14:55); `15:25` = live change (09:30 ≤ t < 15:25). **Added = breakouts in 14:55–15:25 IST.** With next-bar-open entry and a 15:25 exit, breakouts from 15:24 onward have no tradable window, so 15:25 is already the maximum meaningful cutoff ("removing the guard" adds nothing beyond it).
- Primary universe dedupes overlapping snapshots: Upstox 1m live+history (23, 24, 28, 29, 30 Dec) for both indices + cached 1m 7d for NIFTY 18, 21, 22 Dec = 13 symbol-sessions / 8 dates. All other cached 1m/5m/LIVE-JSON snapshots are reported below as consistency checks.

## Primary comparison — every 1m session (IST)

| Session | Base n / net ₹ | Added n | Added wins | Added WR | Added net ₹ | Added max DD ₹ | Top-3 net ₹ | Top-3 abs share |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 18 Dec 2026 NIFTY | 30 / +3,443.5 | 4 | 2 | 50.0% | +984.1 | 7.4 | +991.5 | 99.5% |
| 21 Dec 2026 NIFTY | 24 / −1,329.1 | 2 | 0 | 0.0% | −287.3 | 287.3 | −287.3 | 100.0% |
| 22 Dec 2026 NIFTY | 22 / −784.9 | 1 | 0 | 0.0% | −395.3 | 395.3 | −395.3 | 100.0% |
| 23 Dec 2026 NIFTY | 32 / +2,275.8 | 5 | 1 | 20.0% | −616.1 | 618.8 | +71.4 | 79.6% |
| 23 Dec 2026 SENSEX | 28 / +6,577.8 | 1 | 0 | 0.0% | −196.4 | 196.4 | −196.4 | 100.0% |
| 24 Dec 2026 NIFTY | 33 / −1,035.3 | 3 | 0 | 0.0% | −1,015.4 | 1,015.4 | −1,015.4 | 100.0% |
| 24 Dec 2026 SENSEX | 36 / +3,872.1 | 4 | 1 | 25.0% | −831.5 | 1,630.5 | −10.7 | 85.2% |
| 28 Dec 2026 NIFTY | 25 / +1,392.2 | 0 | 0 | — | 0.0 | 0.0 | — | — |
| 28 Dec 2026 SENSEX | 25 / +8,266.9 | 0 | 0 | — | 0.0 | 0.0 | — | — |
| 29 Dec 2026 NIFTY | 24 / +5,664.0 | 2 | 0 | 0.0% | −717.4 | 717.4 | −717.4 | 100.0% |
| 29 Dec 2026 SENSEX | 16 / +1,393.8 | 2 | 1 | 50.0% | +479.3 | 298.0 | +479.3 | 100.0% |
| 30 Dec 2026 NIFTY | 23 / −1,114.9 | 2 | 1 | 50.0% | +912.2 | 7.0 | +912.2 | 100.0% |
| 30 Dec 2026 SENSEX | 15 / +3,471.4 | 2 | 1 | 50.0% | +1,162.5 | 7.0 | +1,162.5 | 100.0% |
| **Total (13 sessions)** | **333 / +32,093.3** | **28** | **7** | **25.0%** | **−521.3** | **3,599.6** | **+2,887.7** | **27.7%** |

`Top-3 net ₹` = sum of the three largest added net trade contributions; `Top-3 abs share` = their share of total absolute added P&L (₹10,512.1). Full-strategy max drawdown rises from ₹15,417.7 (14:55) to ₹17,264.6 (15:25), **+₹1,846.9**. Of the 7 added wins, 6 were `0.5R + 1.5R` runner hits and 1 was `0.5R banked, EOD 15:25`; the 21 losses were 14 `STOP` and 7 `0.5R banked, STOP` (0 pts minus costs). Added costs ₹187.9.

## Chronological TRAIN / TEST split (by session date)

| Split | Sessions | Added n / wins / WR | Added net ₹ | Added max DD ₹ | Excl. top-3 net ₹ (n / WR) | Doubled costs net ₹ |
|---|---|---|---:|---:|---|---:|
| TRAIN (first 70%) | 18, 21, 22, 23, 24, 28 Dec | 20 / 4 / 20.0% | −2,357.9 | 3,347.5 | −4,153.9 (17 / 5.9%) | −2,490.0 |
| TEST (held out) | 29, 30 Dec | 8 / 3 / 37.5% | +1,836.6 | 1,029.4 | **−1,029.4 (5 / 0.0%)** | +1,780.5 |
| Pooled | all 8 dates | 28 / 7 / 25.0% | −521.3 | 3,599.6 | −3,409.0 (25 / 16.0%) | −709.5 |

- **Held-out WR is 37.5% (3/8), well below the ≥70% robustness bar.** Held-out net is positive on 3 of 4 symbol-days (vs 1 of 9 on TRAIN), but the entire positive result is the two 30 Dec W breakouts that motivated the change (30 Dec 3:10 PM IST NIFTY W +₹919.2 and 3:11 PM IST SENSEX W +₹1,169.5 = +₹2,088.7). Before 29 Dec the added book is −₹2,357.9; excluding the top 3 contributors makes TEST −₹1,029.4 with 0/5 wins.
- Doubled costs do not change the verdict on TRAIN (−₹2,490.0) or pooled (−₹709.5); TEST stays positive (+₹1,780.5) only because of the same two winners, whose runner P&L dwarfs ₹56.0 of costs.
- **Sample-size caveat:** 28 primary added trades (8 held-out) and only 3 added trades on the 21-session 5m history are too few for a confident statistical claim on the late window's true win rate. What is well-supported is that the 14:55 guard was doing real work: relaxing it converts a +₹32,093.3 base book into +₹31,572.0 with ₹1,846.9 more drawdown, concentrated in two lucky late runners.

## All other cached snapshots (consistency check)

| Dataset | Timeframes | Base n / net ₹ | Added n / wins / WR | Added net ₹ | Added max DD ₹ |
|---|---|---|---:|---:|---:|
| Upstox 1m NIFTY (23–30 Dec) | 1m/5m/15m/30m | 137 / +7,181.8 | 12 / 2 / 16.7% | −1,436.7 | 2,355.9 |
| Upstox 1m SENSEX (23–30 Dec) | 1m/5m/15m/30m | 120 / +23,582.0 | 9 / 3 / 33.3% | +613.9 | 1,630.5 |
| V2 / IDX cached 1m 7d NIFTY (18–29 Dec) | 1m/5m/15m/30m | 183 / −2,264.3 | 17 / 3 / 17.6% | −2,045.2 | 3,034.8 |
| Cached 1m today+4d NIFTY/SENSEX | 1m/5m/15m/30m | identical to Upstox 1m | 12 / 2 and 9 / 3 | −1,436.7 / +613.9 | 2,355.9 / 1,630.5 |
| V2 / IDX cached 5m 1mo NIFTY (21 days, 30 Nov–29 Dec) | 5m/15m/30m | 128 / +14,251.2 | 3 / 1 / 33.3% | −1,322.5 | 1,336.2 |
| Cached 5m / `live_data` 5m NIFTY (23–30 Dec) | 5m/15m/30m | 30 / +6,805.5 | 2 / 0 / 0.0% | −762.9 | 762.9 |
| Cached 5m / `live_data` 5m SENSEX (23–30 Dec) | 5m/15m/30m | 28 / +18,842.5 | 2 / 0 / 0.0% | −827.8 | 827.8 |

Duplicate snapshots agree exactly. The 21-day 5m NIFTY extension adds only 3 trades (1 win, −₹1,322.5, max DD ₹1,336.2; 30 Nov +₹13.7, 10 Dec −₹580.3, 24 Dec −₹755.9), also negative. The 6-day baseline `simulation-nifty-sensex.json` (`refined_partial_edges`) explicitly encoded `SKIP_LAST_MIN = 30` from 15:25, i.e. 0 late breakouts; its own LODO validation selected that 14:55 guard. Running its alternative execution/cost model on the late breakouts yields 23 trades, 6 wins (26.1%), +₹2,252.5 — the gap is mostly one 29 Dec 3:15 PM 15m W trade that enters at 3:30 PM IST, after the 15:25 square-off, which our causal engine correctly rejects.

## Recommendation

Restore `vg_time_ok` to `09:30 <= t < 14:55 IST` in `reports/today-w-patterns/live_nifty_sensex.py`. If late-window trading is revisited, require a larger out-of-sample session set and a causal execution model before changing the guard; do not tune the cutoff to the two 30 Dec W winners.
