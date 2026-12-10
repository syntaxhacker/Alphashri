# Double-VWAP finalist — adversarial robustness audit

Finalist: `{'range_src': 'or30', 'legs': 'A', 'stop_src': 'sigext', 'stop_buf': 30.0, 'target_a': 'rr1.75', 'sess_end': 780}` — n=133, avgR=+0.3598, t=3.02, PF=1.71, win=51.1%. Expected result reproduced: **True**.
Sessions: 143 (2025-07-03 .. 2026-09-14), of which 5 are stray 2025-07 days.
Engine unchanged; cost 1.1 pt unless stated. Seed 42. No tuning.

## 1. Moving-block bootstrap (5 consecutive sessions, 2000 draws)

- avgR 90% CI **[+0.1363, +0.5457]**, median +0.3382; P(avgR<=0) = **0.4%**.
- cumulative R 90% CI [+18.5, +74.1] (original +47.9); P(cumR<=0) = 0.4%.

## 2. Drop-top-k trades / best-worst month

| removed | n | avgR |
|---|---:|---:|
| top 1 trades | 132 | +0.3494 |
| top 3 trades | 130 | +0.3282 |
| top 5 trades | 128 | +0.3064 |
| top 10 trades | 123 | +0.2488 |
| drop_best_month 2026-03 (n=22, avgR +0.966) | 111 | +0.2397 |
| drop_worst_month 2026-04 (n=19, avgR -0.309) | 114 | +0.4713 |

## 3. Six contiguous date-ordered folds

| fold | sessions | date range | n | avgR | t |
|---:|---:|---|---:|---:|---:|
| 1 | 24 | 2025-07-03 .. 2026-03-26 | 24 | 0.7984 | 2.95 |
| 2 | 24 | 2026-03-27 .. 2026-04-30 | 22 | -0.032 | -0.11 |
| 3 | 24 | 2026-05-01 .. 2026-06-03 | 23 | 0.2833 | 0.97 |
| 4 | 24 | 2026-06-04 .. 2026-07-07 | 23 | 0.202 | 0.71 |
| 5 | 24 | 2026-07-08 .. 2026-08-10 | 22 | 0.2193 | 0.73 |
| 6 | 23 | 2026-08-11 .. 2026-09-14 | 19 | 0.7058 | 2.26 |

Positive folds: **5/6**.

## 4. Entry-timing honesty

| fill | n | avgR | t |
|---|---:|---:|---:|
| a_base | 133 | +0.3598 | 3.02 |
| b_sigclose_rescaled | 133 | +0.3804 | 3.19 |
| c_late_rescaled | 133 | +0.1315 | 1.12 |
| b_sigclose_fixedlevel | 133 | +0.3340 | 2.84 |
| c_late_fixedlevel | 129 | +0.3013 | 2.3 |

(b)=signal-bar close +0.5 pt adverse slippage; (c)=one bar late. `rescaled` keeps stop/target distances identical (pre-registered reading of "same stop/target distances"); `fixedlevel` keeps absolute levels as a control. Baseline custom-sim mismatches: 0.

## 5. Cost regime and observed spread

| cost | n | avgR | t | PF |
|---|---:|---:|---:|---:|
| fixed_1.1 | 133 | +0.3598 | 3.02 | 1.71 |
| fixed_2.5 | 133 | +0.3189 | 2.68 | 1.61 |
| fixed_4 | 133 | +0.2751 | 2.31 | 1.5 |
| median_entry_spread_all | 133 | +0.3592 | 3.01 | 1.71 |
| per_trade_entry_spread | 133 | +0.3593 | 3.02 | 1.71 |
| per_trade_day_median_spread | 133 | +0.3495 | 2.94 | 1.69 |

Entry-minute spread matched 133/133 trades; median spread over all bars 1.1290 pt.

## 6. Parameter neighbourhood (range x stop_buf x target, sess<=13:00)

3x3x3 neighbourhood (or15/or30/or60 x 20/30/40 x rr1.5/rr1.75/rr2.0) median avgR = **+0.1319**; finalist +0.3598; delta **+0.2279**, rank 1/27.
Full grid: 180 cells, median +0.1400; best cell or60|30|rr3 at +0.3633; second or30|30|rr1.75 at +0.3598. Overfit-spike flag: **True**.
All 180 cell values are in `robustness.json` under `neighbourhood.cells`.

## 7. First vs second 50% of sessions by date

| split | sessions | range | n | avgR | t |
|---|---:|---|---:|---:|---:|
| first_50pct | 71 | 2025-07-03 .. 2026-06-02 | 69 | +0.3619 | 2.17 |
| second_50pct | 72 | 2026-06-03 .. 2026-09-14 | 64 | +0.3575 | 2.08 |

Excluding the five 2025-07 stray sessions:

| split | sessions | range | n | avgR | t |
|---|---:|---|---:|---:|---:|
| first_50pct | 69 | 2026-03-02 .. 2026-06-05 | 66 | +0.3421 | 2.0 |
| second_50pct | 69 | 2026-06-08 .. 2026-09-14 | 62 | +0.3580 | 2.05 |

## Verdict

**REJECT.** The trade-level statistics survive every resampling and cost check, but the configuration itself does not survive its neighbourhood: the finalist is +0.3598R versus a +0.1319R 3x3x3 neighbourhood median (delta +0.2279, rank 1/27) after a 10,248-config search. The pre-registered overfit-spike flag is TRUE. Supporting fact from the engine source: `run_grid` ranks by min(IS,OOS), so the quoted OOS half was part of the selection objective, not a holdout.
