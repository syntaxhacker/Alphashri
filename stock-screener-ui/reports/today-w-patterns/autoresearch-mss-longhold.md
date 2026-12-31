# ICT-MSS Long-Hold Autoresearch — US Index Futures Only

Generated: 30 Dec 2026, 3:10 AM ET | Scope: **NQ=F, MNQ=F, MES=F** | 210 logged wave rows across 21 symbol/timeframe frames (1m → 1D).

## Verdict: none — no low-win-rate ICT-MSS long-hold edge survives

| Symbol | Verdict | Exact surviving rule | Primary MSS rule TEST net (sum over 7 TFs) |
|---|---|---|---|
| NQ=F ($4 round turn) | **NONE** | none | $-86,174 (gross $-85,570) |
| MNQ=F ($2 round turn) | **NONE** | none | $-3,971 (gross $-3,697) |
| MES=F ($4 round turn) | **NONE** | none | +$5,195 (gross +$5,807) |

Not a single one of the 210 tested wave rows passed all anti-overfit gates (0/210 KEEP). The structural thesis — low win rate with a few very large winners held to an opposite ICT MSS — reproduces the *shape* (WR 19–42%, avg win / avg loss 2–9×, holds 15–23 bars) but not a robust positive net: every apparently profitable held-out sample is dominated by 1–3 outlier winners and/or fails the held-out period, split, sample-size or TRAIN-consistency gates.

## Exact rule tested (pre-registered primary = W1_MSS_CORE)

- **Entry**: next-bar OPEN (`breakout+1`) after a causal W/M structural breakout from `chart_patterns.detectors.structure.enumerate_structural_patterns`, canonical tiers **PLATINUM / EDGE / APEX** (W = long, M = short).
- **Exit**: NO fixed R:R. Hold until the first opposite-direction ICT MSS event from `scripts.research.ict_pine.compute_ict(df, swing_length=5, ob_length=10, strict_fvg=True)` → `.structure.mss` with `dir` opposite to the trade and `idx >= entry_idx`; exit at the **OPEN of `idx+1`** (MSS bar usable only from the next bar because pivots use right-side confirmation). Bounded by a **50-bar** max-hold (close exit) and a **1.5×ATR(14)** protective stop at entry (gap-aware, stop-first).
- **Sensitivities** (W2): stop 1.0 / 1.25 / 2.0×ATR, max-hold 40 / 60 bars. **Alternatives** (W3): broader GOLD/STANDARD tiers and `backtest.trendline_fvg.detect_signals` (`htf_filter=False`).
- **Baselines** (W0): fixed 0.5R/1.5R (R = 0.5×W/M depth, 50% banked at +1R, 50% runner to +3R) and fixed 1:1 (stop −1R, target +1R, R = 1.5×ATR), same entry, 50-bar cap and costs.
- **Costs (USD, gross vs net always reported)**: explicit round-turn futures fees NQ=F **$4**, MNQ=F **$2**, MES=F **$4** per contract; contract multipliers 20 / 2 / 5 USD per index point.
- **Causality proof**: corrupting all OHLC bars strictly after bar `K` leaves every detector pattern and ICT MSS event at `<= K` bit-identical, and every fully contained simulated trade bit-identical, on **21/21** frames (prefix probe details in `autoresearch_mss.json`).
- **Gates**: chronological 70/30 TRAIN/TEST (+40/60 and 60/40), TRAIN net > 0 & PF ≥ 1, TEST n ≥ 20, TEST net > 0 & PF ≥ 1, ≥70% positive held-out months (weeks when <6 months, requiring ≥5 periods), both alternate splits positive with PF ≥ 1, top-3-winner exclusion still net > 0 & PF ≥ 1, doubled fees still net > 0 & PF ≥ 1, causal probe pass.

## Data windows & causal probes (human-readable ET)

| Symbol | TF | Window start (ET) | Window end (ET) | 70/30 split (ET) | Bars | Probe events / trades |
|---|---|---|---|---|---:|---|
| NQ=F | 1D | 29 Dec 2016, 12:00 AM ET | 29 Dec 2026, 12:00 AM ET | 28 Dec 2023, 12:00 AM ET | 2,516 | PASS / PASS |
| NQ=F | 4h | 30 Dec 2025, 12:00 AM ET | 30 Dec 2026, 12:00 AM ET | 11 Sep 2026, 4:00 AM ET | 1,547 | PASS / PASS |
| NQ=F | 1h | 29 Dec 2025, 4:00 PM ET | 29 Dec 2026, 4:00 PM ET | 10 Sep 2026, 10:00 PM ET | 5,741 | PASS / PASS |
| NQ=F | 30m | 19 Oct 2026, 12:00 AM ET | 29 Dec 2026, 4:00 PM ET | 07 Dec 2026, 1:00 PM ET | 2,234 | PASS / PASS |
| NQ=F | 15m | 19 Oct 2026, 12:00 AM ET | 29 Dec 2026, 4:30 PM ET | 07 Dec 2026, 1:30 PM ET | 4,465 | PASS / PASS |
| NQ=F | 5m | 29 Nov 2026, 6:10 PM ET | 29 Dec 2026, 4:05 PM ET | 18 Dec 2026, 12:10 AM ET | 5,602 | PASS / PASS |
| NQ=F | 1m | 21 Dec 2026, 12:00 AM ET | 29 Dec 2026, 4:07 PM ET | 28 Dec 2026, 3:50 AM ET | 7,026 | PASS / PASS |
| MNQ=F | 1D | 03 May 2019, 12:00 AM ET | 30 Dec 2026, 12:00 AM ET | 12 Sep 2024, 12:00 AM ET | 1,929 | PASS / PASS |
| MNQ=F | 4h | 30 Dec 2025, 12:00 AM ET | 30 Dec 2026, 12:00 AM ET | 11 Sep 2026, 4:00 AM ET | 1,547 | PASS / PASS |
| MNQ=F | 1h | 30 Dec 2025, 2:00 AM ET | 30 Dec 2026, 2:00 AM ET | 11 Sep 2026, 5:00 AM ET | 5,743 | PASS / PASS |
| MNQ=F | 30m | 20 Oct 2026, 12:00 AM ET | 30 Dec 2026, 2:00 AM ET | 08 Dec 2026, 3:00 AM ET | 2,203 | PASS / PASS |
| MNQ=F | 15m | 20 Oct 2026, 12:00 AM ET | 30 Dec 2026, 2:15 AM ET | 08 Dec 2026, 3:00 AM ET | 4,404 | PASS / PASS |
| MNQ=F | 5m | 30 Nov 2026, 2:35 AM ET | 30 Dec 2026, 2:25 AM ET | 18 Dec 2026, 8:45 AM ET | 5,603 | PASS / PASS |
| MNQ=F | 1m | 22 Dec 2026, 12:09 AM ET | 30 Dec 2026, 2:25 AM ET | 28 Dec 2026, 6:07 PM ET | 6,195 | PASS / PASS |
| MES=F | 1D | 03 May 2019, 12:00 AM ET | 30 Dec 2026, 12:00 AM ET | 12 Sep 2024, 12:00 AM ET | 1,929 | PASS / PASS |
| MES=F | 4h | 30 Dec 2025, 12:00 AM ET | 30 Dec 2026, 12:00 AM ET | 11 Sep 2026, 4:00 AM ET | 1,547 | PASS / PASS |
| MES=F | 1h | 29 Dec 2025, 4:00 PM ET | 29 Dec 2026, 4:00 PM ET | 10 Sep 2026, 7:00 PM ET | 5,740 | PASS / PASS |
| MES=F | 30m | 20 Oct 2026, 12:00 AM ET | 30 Dec 2026, 2:30 AM ET | 08 Dec 2026, 3:30 AM ET | 2,204 | PASS / PASS |
| MES=F | 15m | 19 Oct 2026, 12:00 AM ET | 29 Dec 2026, 4:30 PM ET | 07 Dec 2026, 1:45 PM ET | 4,463 | PASS / PASS |
| MES=F | 5m | 29 Nov 2026, 6:10 PM ET | 29 Dec 2026, 4:40 PM ET | 18 Dec 2026, 12:40 AM ET | 5,609 | PASS / PASS |
| MES=F | 1m | 21 Dec 2026, 12:00 AM ET | 29 Dec 2026, 4:43 PM ET | 28 Dec 2026, 4:15 AM ET | 7,063 | PASS / PASS |

## Primary rule W1_MSS_CORE — exact per-symbol/TF performance (USD, net of fees)

| Sym | TF | TRAIN n | TRAIN net | TRAIN PF | TEST n | WR % | Avg hold bars | Avg win | Avg loss | Payoff (W/L) | Gross | Net | PF | Max DD |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| NQ=F | 1D | 5 | -9,964 | 0.56 | 4 | 0.0 | 10.5 | 0 | -11,711 | 0.00 | -46,829 | -46,845 | 0.00 | -46,845 |
| NQ=F | 4h | 5 | -9,673 | 0.48 | 5 | 0.0 | 8.4 | 0 | -7,878 | 0.00 | -39,372 | -39,392 | 0.00 | -39,392 |
| NQ=F | 1h | 56 | 46,430 | 1.41 | 23 | 26.1 | 19.1 | 11,114 | -3,807 | 2.92 | 2,051 | 1,959 | 1.03 | -36,381 |
| NQ=F | 30m | 16 | 55,631 | 2.82 | 11 | 36.4 | 15.7 | 2,305 | -2,192 | 1.05 | -6,084 | -6,128 | 0.60 | -9,249 |
| NQ=F | 15m | 43 | 24,647 | 1.39 | 25 | 28.0 | 15.8 | 3,625 | -1,564 | 2.32 | -2,683 | -2,783 | 0.90 | -9,754 |
| NQ=F | 5m | 75 | 8,602 | 1.13 | 31 | 19.4 | 18.0 | 4,400 | -700 | 6.29 | 9,026 | 8,902 | 1.51 | -7,786 |
| NQ=F | 1m | 100 | -2,686 | 0.90 | 52 | 26.9 | 20.9 | 548 | -251 | 2.18 | -1,679 | -1,887 | 0.80 | -4,676 |
| MNQ=F | 1D | 6 | -2,725 | 0.32 | 2 | 0.0 | 12.0 | 0 | -1,386 | 0.00 | -2,768 | -2,772 | 0.00 | -2,772 |
| MNQ=F | 4h | 6 | -3,312 | 0.00 | 4 | 0.0 | 10.2 | 0 | -781 | 0.00 | -3,118 | -3,126 | 0.00 | -3,126 |
| MNQ=F | 1h | 57 | 2,128 | 1.17 | 23 | 34.8 | 22.6 | 1,078 | -377 | 2.86 | 3,021 | 2,975 | 1.53 | -3,322 |
| MNQ=F | 30m | 18 | 5,916 | 2.72 | 11 | 36.4 | 16.6 | 205 | -240 | 0.85 | -838 | -860 | 0.49 | -1,057 |
| MNQ=F | 15m | 38 | -1,411 | 0.78 | 22 | 27.3 | 14.7 | 252 | -162 | 1.56 | -1,037 | -1,081 | 0.58 | -1,126 |
| MNQ=F | 5m | 75 | -337 | 0.95 | 34 | 23.5 | 20.0 | 412 | -77 | 5.34 | 1,358 | 1,290 | 1.64 | -642 |
| MNQ=F | 1m | 90 | -509 | 0.79 | 41 | 24.4 | 18.2 | 55 | -30 | 1.80 | -314 | -396 | 0.58 | -396 |
| MES=F | 1D | 9 | -2,705 | 0.15 | 4 | 50.0 | 30.2 | 1,651 | -557 | 2.96 | 2,204 | 2,188 | 2.96 | -636 |
| MES=F | 4h | 12 | 1,593 | 2.20 | 12 | 8.3 | 14.4 | 2,482 | -257 | 9.65 | -299 | -347 | 0.88 | -1,981 |
| MES=F | 1h | 71 | 472 | 1.07 | 34 | 32.4 | 17.6 | 344 | -151 | 2.29 | 459 | 323 | 1.09 | -1,759 |
| MES=F | 30m | 25 | 1,597 | 1.82 | 16 | 37.5 | 17.5 | 404 | -106 | 3.80 | 1,424 | 1,360 | 2.28 | -313 |
| MES=F | 15m | 44 | 271 | 1.11 | 26 | 30.8 | 19.1 | 269 | -73 | 3.70 | 947 | 843 | 1.64 | -700 |
| MES=F | 5m | 56 | 1,524 | 1.63 | 29 | 41.4 | 23.6 | 134 | -35 | 3.81 | 1,128 | 1,012 | 2.69 | -190 |
| MES=F | 1m | 77 | -500 | 0.55 | 32 | 25.0 | 19.7 | 28 | -17 | 1.64 | -57 | -185 | 0.55 | -196 |

### Anti-overfit gate detail — W1_MSS_CORE

| Sym | TF | +periods (share) | 40/60 TEST net | 60/40 TEST net | No-top-3 net | No-top-3 PF | Top-3 share of net % | 2× fees net | Verdict |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| NQ=F | 1D | 0/4 week (0%) | -54,689 | -48,740 | -14,711 | 0.00 | — | -46,861 | REJECT |
| NQ=F | 4h | 0/4 week (0%) | -40,602 | -40,602 | -18,019 | 0.00 | — | -39,412 | REJECT |
| NQ=F | 1h | 4/12 week (33%) | 27,887 | -538 | -54,014 | 0.17 | 2857.5 | 1,867 | REJECT |
| NQ=F | 30m | 1/4 week (25%) | 30,623 | -1,621 | -15,346 | 0.00 | — | -6,172 | REJECT |
| NQ=F | 15m | 1/4 week (25%) | -475 | -1,418 | -22,816 | 0.19 | — | -2,883 | REJECT |
| NQ=F | 5m | 2/3 week (67%) | 30,752 | 22,471 | -11,151 | 0.36 | 225.3 | 8,778 | REJECT |
| NQ=F | 1m | 0/1 week (0%) | -2,562 | 438 | -6,055 | 0.37 | — | -2,095 | REJECT |
| MNQ=F | 1D | 0/2 week (0%) | -4,902 | -4,696 | 0 | 0.00 | — | -2,776 | REJECT |
| MNQ=F | 4h | 0/3 week (0%) | -4,961 | -4,136 | -921 | 0.00 | — | -3,134 | REJECT |
| MNQ=F | 1h | 5/12 week (42%) | 5,057 | 2,345 | -3,486 | 0.38 | 217.2 | 2,929 | REJECT |
| MNQ=F | 30m | 2/4 week (50%) | 2,786 | -433 | -1,582 | 0.06 | — | -882 | REJECT |
| MNQ=F | 15m | 1/4 week (25%) | -2,042 | -2,138 | -2,391 | 0.08 | — | -1,125 | REJECT |
| MNQ=F | 5m | 2/3 week (67%) | 3,277 | 2,514 | -712 | 0.65 | 155.2 | 1,222 | REJECT |
| MNQ=F | 1m | 0/1 week (0%) | -287 | -226 | -741 | 0.22 | — | -478 | REJECT |
| MES=F | 1D | 2/4 week (50%) | 1,085 | 1,592 | -636 | 0.00 | 129.1 | 2,172 | REJECT |
| MES=F | 4h | 1/8 week (12%) | -1,227 | -1,017 | -2,738 | 0.00 | — | -395 | REJECT |
| MES=F | 1h | 6/17 week (35%) | 531 | 652 | -2,265 | 0.35 | 800.9 | 187 | REJECT |
| MES=F | 30m | 2/4 week (50%) | 2,663 | 2,561 | -734 | 0.31 | 154.0 | 1,296 | REJECT |
| MES=F | 15m | 3/4 week (75%) | 1,877 | 936 | -432 | 0.67 | 151.3 | 739 | REJECT |
| MES=F | 5m | 2/3 week (67%) | 1,898 | 1,237 | -279 | 0.53 | 127.6 | 896 | REJECT |
| MES=F | 1m | 0/1 week (0%) | -412 | -195 | -301 | 0.26 | — | -313 | REJECT |

Every one of the 21 primary rows fails: 0/21 survive top-3-winner exclusion, 0/21 reach ≥70% positive held-out periods with ≥5 periods, and 12/21 have TEST net < 0.

## Exact baseline shootout by symbol/TF (TEST, net of fees)

| Sym | TF | 0.5R/1.5R net | WR % | Hold | 1:1 net | WR % | Hold | MSS net | WR % | Hold |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| NQ=F | 1D | -6,681 | 0.0 | 5.0 | 3,518 | 50.0 | 5.2 | -46,845 | 0.0 | 10.5 |
| NQ=F | 4h | -12,918 | 0.0 | 1.0 | -24,555 | 20.0 | 4.8 | -39,392 | 0.0 | 8.4 |
| NQ=F | 1h | 8,958 | 34.8 | 2.3 | 30,737 | 65.2 | 3.8 | 1,959 | 26.1 | 19.1 |
| NQ=F | 30m | -786 | 18.2 | 4.6 | 3,988 | 54.5 | 6.5 | -6,128 | 36.4 | 15.7 |
| NQ=F | 15m | 4,072 | 32.0 | 3.0 | 380 | 44.0 | 4.3 | -2,783 | 28.0 | 15.8 |
| NQ=F | 5m | 236 | 29.0 | 2.7 | -1,592 | 48.4 | 5.8 | 8,902 | 19.4 | 18.0 |
| NQ=F | 1m | -443 | 26.9 | 3.9 | 1,503 | 57.7 | 4.2 | -1,887 | 26.9 | 20.9 |
| MNQ=F | 1D | -314 | 0.0 | 8.0 | 174 | 50.0 | 8.5 | -2,772 | 0.0 | 12.0 |
| MNQ=F | 4h | -940 | 0.0 | 1.2 | -1,639 | 25.0 | 5.8 | -3,126 | 0.0 | 10.2 |
| MNQ=F | 1h | 900 | 34.8 | 2.2 | 3,945 | 69.6 | 3.8 | 2,975 | 34.8 | 22.6 |
| MNQ=F | 30m | -605 | 9.1 | 2.2 | 129 | 54.5 | 4.8 | -860 | 36.4 | 16.6 |
| MNQ=F | 15m | 44 | 27.3 | 2.4 | -258 | 40.9 | 4.5 | -1,081 | 27.3 | 14.7 |
| MNQ=F | 5m | 60 | 32.4 | 2.9 | -182 | 50.0 | 5.3 | 1,290 | 23.5 | 20.0 |
| MNQ=F | 1m | -124 | 17.1 | 3.9 | -219 | 48.8 | 4.8 | -396 | 24.4 | 18.2 |
| MES=F | 1D | 675 | 50.0 | 7.2 | -19 | 50.0 | 9.2 | 2,188 | 50.0 | 30.2 |
| MES=F | 4h | -484 | 25.0 | 1.4 | -558 | 41.7 | 2.6 | -347 | 8.3 | 14.4 |
| MES=F | 1h | -217 | 26.5 | 2.4 | -20 | 55.9 | 3.6 | 323 | 32.4 | 17.6 |
| MES=F | 30m | 44 | 18.8 | 3.8 | -110 | 43.8 | 4.8 | 1,360 | 37.5 | 17.5 |
| MES=F | 15m | 35 | 23.1 | 5.1 | -309 | 42.3 | 6.0 | 843 | 30.8 | 19.1 |
| MES=F | 5m | -238 | 24.1 | 5.0 | 112 | 62.1 | 7.5 | 1,012 | 41.4 | 23.6 |
| MES=F | 1m | -217 | 15.6 | 3.4 | -215 | 37.5 | 6.4 | -185 | 25.0 | 19.7 |

The MSS structure exit holds **3.3× longer** than fixed brackets (median; range 1.4–6.0×), but waiting for an opposite MSS gives back much of the open profit: fixed 1:1 beats MSS net on 12/21 frames and 0.5R/1.5R on 11/21.

## Sensitivity waves & the big-winner illusion

| Wave | Rule variation | Rows | TEST net>0 & PF≥1 | Survives top-3 removal | Passes ALL gates |
|---|---|---:|---:|---:|---:|
| W0_05_15 | WM / FIXED_05_15 stop=1.5× hold=50 | 21 | 9 | 0 | 0 |
| W0_11 | WM / FIXED_11 stop=1.5× hold=50 | 21 | 9 | 3 | 0 |
| W1_MSS_CORE | WM / MSS stop=1.5× hold=50 | 21 | 9 | 0 | 0 |
| W2_STOP_10 | WM / MSS stop=1.0× hold=50 | 21 | 8 | 0 | 0 |
| W2_STOP_125 | WM / MSS stop=1.25× hold=50 | 21 | 8 | 0 | 0 |
| W2_STOP_20 | WM / MSS stop=2.0× hold=50 | 21 | 8 | 1 | 0 |
| W2_HOLD_40 | WM / MSS stop=1.5× hold=40 | 21 | 10 | 0 | 0 |
| W2_HOLD_60 | WM / MSS stop=1.5× hold=60 | 21 | 10 | 0 | 0 |
| W3_BROAD_MSS | WM / MSS stop=1.5× hold=50 | 21 | 7 | 2 | 0 |
| W3_TLFVG_MSS | TL_FVG / MSS stop=1.5× hold=50 | 21 | 9 | 0 | 0 |

Largest apparent wins are all rejections:

- **W3_TLFVG_MSS NQ=F 1D**: TEST n=11, WR 45.5%, avg win $46,238 / avg loss $-12,970 (payoff 3.56), gross $153,417, net $153,373, PF 2.97, DD $-38,028; TRAIN net $-43,164; top-3 winners = 128.9% of net → without them $-44,325 (PF 0.43); periods 5/9 month; 40/60 $109,120, 60/40 $136,632. Rejected: FAIL: train_net_positive, test_n_ge_20, positive_periods_ge_70pct, top3_excluded_survives.
- **W0_11 NQ=F 1h**: TEST n=23, WR 65.2%, avg win $4,148 / avg loss $-3,935 (payoff 1.05), gross $30,829, net $30,737, PF 1.98, DD $-14,300; TRAIN net $-4,565; top-3 winners = 70.2% of net → without them $9,153 (PF 1.29); periods 10/13 week; 40/60 $20,818, 60/40 $21,167. Rejected: FAIL: train_net_positive.
- **W0_11 MNQ=F 1h**: TEST n=23, WR 69.6%, avg win $420 / avg loss $-396 (payoff 1.06), gross $3,991, net $3,945, PF 2.42, DD $-1,416; TRAIN net $-883; top-3 winners = 54.8% of net → without them $1,784 (PF 1.64); periods 11/13 week; 40/60 $3,047, 60/40 $3,205. Rejected: FAIL: train_net_positive.
- **W2_STOP_20 MES=F 5m**: TEST n=29, WR 51.7%, avg win $157 / avg loss $-46 (payoff 3.44), gross $1,832, net $1,716, PF 3.68, DD $-212; TRAIN net $1,270; top-3 winners = 92.6% of net → without them $127 (PF 1.20); periods 3/3 week; 40/60 $2,585, 60/40 $1,927. Rejected: FAIL: positive_periods_ge_70pct.
- **W3_BROAD_MSS MNQ=F 5m**: TEST n=94, WR 30.9%, avg win $243 / avg loss $-72 (payoff 3.39), gross $2,573, net $2,385, PF 1.51, DD $-1,172; TRAIN net $-2,009; top-3 winners = 70.0% of net → without them $715 (PF 1.15); periods 1/3 week; 40/60 $1,092, 60/40 $2,120. Rejected: FAIL: train_net_positive, positive_periods_ge_70pct.
- **W1_MSS_CORE NQ=F 1h**: TEST n=23, WR 26.1%, avg win $11,114 / avg loss $-3,807 (payoff 2.92), gross $2,051, net $1,959, PF 1.03, DD $-36,381; TRAIN net $46,430; top-3 winners = 2857.5% of net → without them $-54,014 (PF 0.17); periods 4/12 week; 40/60 $27,887, 60/40 $-538. Rejected: FAIL: positive_periods_ge_70pct, split_60_40_test_positive, top3_excluded_survives.

## Honest rejection summary

1. **Concentrated winners**: 87/210 rows show a positive TEST net, but only 6/210 survive deleting the top 3 winners, and only 1/21 primary MSS rows does. For the primary 1h NQ=F row the top 3 trades are **2,858% of net** (+$55,973 on a +$1,959 net): removing them turns +$1,959 into −$54,014. This is the exact "if removing top 3 kills it, reject" failure.
2. **Held-out period breadth**: only 2/210 rows reach ≥70% positive held-out months/weeks with ≥5 periods — both are fixed 1:1 high-win-rate 1h baselines (NQ=F 10/13 weeks, MNQ=F 11/13 weeks), not the low-win-rate MSS strategy. Even those two fail TRAIN consistency (TRAIN net −$4,565 and −$883 respectively), i.e. they are a late-2026 regime artifact, so they are rejected too.
3. **Sample-size / window trade-off**: 1D and 4h produce only 8–24 canonical W/M signals over a decade/year (TEST n = 2–13 < 20); intraday 1m/5m/15m/30m frames have enough trades but only 1–3 months (1–4 weeks) of data, so ≥5 positive held-out periods cannot be established. 5m/1m fees ($2–$4) also erase small edges (doubled-fee gate passes 79/210).
4. **Multiple testing**: 10 pre-registered rule families × 21 frames = 210 rows; selecting the single best row would be selection bias, and under the full gate set there is nothing to select (0/210 KEEP).

### Explicit verdicts

- **NQ=F — NONE.** Best primary MSS TEST net is +$8,902 (5m, WR 19.4%, payoff 6.29, PF 1.51) but top-3 removal → −$11,151; 1D/4h lose −$46,845/−$39,392; 0/7 TFs pass.
- **MNQ=F — NONE.** Best primary MSS TEST net is +$2,975 (1h, WR 34.8%, payoff 2.86, PF 1.53) but top-3 removal → −$3,486 and only 5/12 positive weeks; 0/7 TFs pass.
- **MES=F — NONE.** The primary MSS TEST sum across 7 TFs (+$5,195) is the only positive symbol total, yet 0/7 TFs survive top-3 exclusion (e.g. 5m +$1,012 → −$279 without top 3) and 30m/1D fail TEST n ≥ 20 (16 and 4).

## Machine-readable artifacts

- `/workspaces/test-rag/.agent-artifacts/w-m-research/autoresearch_mss.jsonl` — 210 wave rows (hypothesis, rule, symbol/TF, TRAIN/TEST, WR, avg hold, gross/net, PF, DD, gates, keep/reject + reason).
- `/workspaces/test-rag/.agent-artifacts/w-m-research/autoresearch_mss.json` — full evidence including causal probes and primary-rule trade lists.
- `/workspaces/test-rag/.agent-artifacts/w-m-research/autoresearch_mss_{data,sim,run,report}.py` — reproducible pipeline; `autoresearch_mss_extra.json` holds fetched US-index frames.

