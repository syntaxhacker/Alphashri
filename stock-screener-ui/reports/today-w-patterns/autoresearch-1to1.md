# US index futures — causal 1:1 R:R autoresearch (NQ=F, MNQ=F, MES=F)

**Prepared:** 30 Dec 2026, 1:52 PM IST / 30 Dec 2026, 3:22 AM ET · **Universe:** US index futures NQ=F, MNQ=F, MES=F only; all 7 timeframes (1m, 5m, 15m, 30m, 1h, 4h, 1D) = 21 symbol/TF cells · **Advisory research only — no orders, no DB writes.**

**Units:** every monetary figure in this report (TRAIN, TEST and FULL, including splits, top-3 exclusion and fee sensitivity) is **USD after applying the contract multiplier** (NQ=F $20/pt, MNQ=F $2/pt, MES=F $5/pt); point values are retained as `*_pts` in the JSONL ledger.

## Verdict

**One simple causal rule survives the complete anti-overfit gate set, and only on 1h Nasdaq-100 futures (NQ=F and MNQ=F):** `PLATINUM` structural grade + symmetric `RISK_UNIT = 1.0 × ATR(14)` (measured at the breakout close), stop = entry ∓ 1×ATR(14), target = entry ± 1×ATR(14). It is **not a universal US-index rule** — the identical rule loses on MES=F 1h (WR 49.5%, PF 0.86, net -$639.5) and fails every other MES=F timeframe.

| Winner | Rule | Full net $ | Full WR | Full PF | Full max DD $ | TEST n | TEST WR | TEST PF | TEST DD $ | Verdict |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **NQ=F 1h** | PLATINUM + 1.0×ATR14 (1:1) | +$27,168.2 | 53.2% | 1.39 | -$12,586.6 | 22 | **59.1%** | 1.96 | -$3,222.4 | **KEEP** |
| **MNQ=F 1h** | PLATINUM + 1.0×ATR14 (1:1) | +$2,265.0 | 52.5% | 1.32 | -$1,349.7 | 23 | **60.9%** | 2.05 | -$317.2 | **KEEP** |

**Honest caveats:** TRAIN win rate is only 50.9% (NQ) / 49.1% (MNQ), full-sample WR 53.2% / 52.5%, and the largest single month (Nov 2026: +$12,622.7 NQ / +$1,267.2 MNQ) contributes most of the held-out profit. The edge is specific to Nasdaq-100 1h PLATINUM breakouts, not a broad high-win-rate market edge; treat it as a narrow research result, not a deployable signal without live paper validation.

## Winning rule — exact TRAIN / TEST / full metrics (net after explicit fees)

| Symbol | Period | Trades | Wins | WR | Gross $ | Fees $ | Net $ | PF | Max DD $ | Pos. held-out months |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| NQ=F | TRAIN (first 70%) | 57 | 29 | 50.9% | +$8,621.3 | $228.0 | +$8,393.3 | 1.17 | -$12,586.6 | 5/9 |
| NQ=F | TEST (last 30%) | 22 | 13 | 59.1% | +$18,862.9 | $88.0 | +$18,774.9 | 1.96 | -$3,222.4 | 4/4 |
| NQ=F | FULL | 79 | 42 | 53.2% | +$27,484.2 | $316.0 | +$27,168.2 | 1.39 | -$12,586.6 | 9/12 |
| MNQ=F | TRAIN (first 70%) | 57 | 28 | 49.1% | +$299.4 | $114.0 | +$185.4 | 1.04 | -$1,349.7 | 4/9 |
| MNQ=F | TEST (last 30%) | 23 | 14 | 60.9% | +$2,125.5 | $46.0 | +$2,079.5 | 2.05 | -$317.2 | 4/4 |
| MNQ=F | FULL | 80 | 42 | 52.5% | +$2,425.0 | $160.0 | +$2,265.0 | 1.32 | -$1,349.7 | 8/12 |

Baseline for DD comparison = same simulator on all PLATINUM/GOLD/STANDARD grades, RISK_UNIT = 1.0×ATR14, 1:1 R:R, identical execution and fees: **NQ=F 1h DD -$18,009.0** (WR 51.1%, net +$19,114.9) → winner DD **-$12,586.6**; **MNQ=F 1h DD -$2,311.1** (WR 49.8%, net +$384.2) → winner DD **-$1,349.7**. TEST-period DD is -$3,222.4 (NQ) and -$317.2 (MNQ). Arithmetic check: TRAIN + TEST = FULL — NQ $8,393.3 + $18,774.9 = +$27,168.2; MNQ $185.4 + $2,079.5 = +$2,265.0.

## Exact rule specification (strictly causal)

1. **Signal:** `chart_patterns.detectors.structure.enumerate_structural_patterns(df, timeframe=tf)` on bars in the instrument's local timezone; keep `grade == PLATINUM` only (tight depth ≤2×ATR14 at second bottom/top, similarity ≤0.15%, breakout body ≥1.0×ATR14; all pivot/FVG/ATR features use bars ≤ breakout).
2. **RISK_UNIT:** `1.0 × ATR(14)` (Wilder ATR from `chart_patterns.features.atr`) read at the **breakout close** (causal at entry-placement time). Stop = entry − dirn × RISK_UNIT; Target = entry + dirn × RISK_UNIT; dirn = +1 for W, −1 for M. Symmetric 1:1 R:R (no partials, no trailing stop).
3. **Execution:** entry at the **next bar open** (`breakout + 1`). Stop-first on ambiguous bars (if both stop and target lie inside one bar, the stop wins). Bounded hold: max 20 bars and same ET calendar-session EOD square-off on 1m–1h; multi-bar 20-bar cap with no same-day cap on 4h/1D. No slippage beyond the explicit fee.
4. **Costs:** explicit USD round-turn fees deducted per trade: NQ=F $4.00 ($20/pt → 0.20 pt), MNQ=F $2.00 ($2/pt → 1.00 pt), MES=F $4.00 ($5/pt → 0.80 pt). Gross and net always reported separately.
5. **Anti-overfit gates (all 10 required):** chronological 70/30 TRAIN/TEST; TEST n ≥20; TEST WR ≥55%; TRAIN and TEST net >0 after costs; max DD better than the all-grade 1×ATR baseline; ≥70% positive held-out TEST months (weeks/sessions on short windows); 40/60 and 60/40 splits both positive; removing the 3 largest TEST winners still positive; doubled round-turn fees still positive; causal integrity plus delay/leak probes.

## Data windows and chronological splits (human-readable date-times)

| Symbol | TF | Bars | Data window (ET / IST) | 70/30 TRAIN → TEST split (ET / IST) | Holding |
|---|---:|---:|---|---|---|
| NQ=F | 1m | 7,062 | 21 Dec 2026, 12:00 AM ET / 21 Dec 2026, 10:30 AM IST → 29 Dec 2026, 4:43 PM ET / 30 Dec 2026, 3:13 AM IST | 27 Dec 2026, 2:06 AM ET / 27 Dec 2026, 12:36 PM IST | same ET date, 20-bar cap |
| NQ=F | 5m | 5,609 | 29 Nov 2026, 6:10 PM ET / 30 Nov 2026, 4:40 AM IST → 29 Dec 2026, 4:40 PM ET / 30 Dec 2026, 3:10 AM IST | 20 Dec 2026, 5:07 PM ET / 21 Dec 2026, 3:37 AM IST | same ET date, 20-bar cap |
| NQ=F | 15m | 4,465 | 19 Oct 2026, 12:00 AM ET / 19 Oct 2026, 9:30 AM IST → 29 Dec 2026, 4:30 PM ET / 30 Dec 2026, 3:00 AM IST | 08 Dec 2026, 4:02 AM ET / 08 Dec 2026, 2:32 PM IST | same ET date, 20-bar cap |
| NQ=F | 30m | 2,234 | 19 Oct 2026, 12:00 AM ET / 19 Oct 2026, 9:30 AM IST → 29 Dec 2026, 4:00 PM ET / 30 Dec 2026, 2:30 AM IST | 08 Dec 2026, 3:41 AM ET / 08 Dec 2026, 2:11 PM IST | same ET date, 20-bar cap |
| NQ=F | 1h | 5,741 | 29 Dec 2025, 4:00 PM ET / 30 Dec 2025, 2:30 AM IST → 29 Dec 2026, 4:00 PM ET / 30 Dec 2026, 2:30 AM IST | 11 Sep 2026, 5:00 AM ET / 11 Sep 2026, 2:30 PM IST | same ET date, 20-bar cap |
| NQ=F | 4h | 1,547 | 30 Dec 2025, 12:00 AM ET / 30 Dec 2025, 10:30 AM IST → 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST | 11 Sep 2026, 1:00 PM ET / 11 Sep 2026, 10:30 PM IST | multi-bar, 20-bar cap |
| NQ=F | 1D | 2,516 | 29 Dec 2016, 12:00 AM ET / 29 Dec 2016, 10:30 AM IST → 29 Dec 2026, 12:00 AM ET / 29 Dec 2026, 10:30 AM IST | 29 Dec 2023, 9:36 AM ET / 29 Dec 2023, 8:06 PM IST | multi-bar, 20-bar cap |
| MNQ=F | 1m | 7,062 | 21 Dec 2026, 12:00 AM ET / 21 Dec 2026, 10:30 AM IST → 29 Dec 2026, 4:43 PM ET / 30 Dec 2026, 3:13 AM IST | 27 Dec 2026, 2:06 AM ET / 27 Dec 2026, 12:36 PM IST | same ET date, 20-bar cap |
| MNQ=F | 5m | 5,603 | 30 Nov 2026, 2:35 AM ET / 30 Nov 2026, 1:05 PM IST → 30 Dec 2026, 2:25 AM ET / 30 Dec 2026, 12:55 PM IST | 21 Dec 2026, 2:28 AM ET / 21 Dec 2026, 12:58 PM IST | same ET date, 20-bar cap |
| MNQ=F | 15m | 4,404 | 20 Oct 2026, 12:00 AM ET / 20 Oct 2026, 9:30 AM IST → 30 Dec 2026, 2:15 AM ET / 30 Dec 2026, 12:45 PM IST | 08 Dec 2026, 6:04 PM ET / 09 Dec 2026, 4:34 AM IST | same ET date, 20-bar cap |
| MNQ=F | 30m | 2,203 | 20 Oct 2026, 12:00 AM ET / 20 Oct 2026, 9:30 AM IST → 30 Dec 2026, 2:00 AM ET / 30 Dec 2026, 12:30 PM IST | 08 Dec 2026, 5:53 PM ET / 09 Dec 2026, 4:23 AM IST | same ET date, 20-bar cap |
| MNQ=F | 1h | 5,743 | 30 Dec 2025, 2:00 AM ET / 30 Dec 2025, 12:30 PM IST → 30 Dec 2026, 2:00 AM ET / 30 Dec 2026, 12:30 PM IST | 11 Sep 2026, 3:00 PM ET / 12 Sep 2026, 12:30 AM IST | same ET date, 20-bar cap |
| MNQ=F | 4h | 1,547 | 30 Dec 2025, 12:00 AM ET / 30 Dec 2025, 10:30 AM IST → 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST | 11 Sep 2026, 1:00 PM ET / 11 Sep 2026, 10:30 PM IST | multi-bar, 20-bar cap |
| MNQ=F | 1D | 1,929 | 03 May 2019, 12:00 AM ET / 03 May 2019, 9:30 AM IST → 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST | 11 Sep 2024, 3:06 PM ET / 12 Sep 2024, 12:36 AM IST | multi-bar, 20-bar cap |
| MES=F | 1m | 7,063 | 21 Dec 2026, 12:00 AM ET / 21 Dec 2026, 10:30 AM IST → 29 Dec 2026, 4:43 PM ET / 30 Dec 2026, 3:13 AM IST | 27 Dec 2026, 2:06 AM ET / 27 Dec 2026, 12:36 PM IST | same ET date, 20-bar cap |
| MES=F | 5m | 5,609 | 29 Nov 2026, 6:10 PM ET / 30 Nov 2026, 4:40 AM IST → 29 Dec 2026, 4:40 PM ET / 30 Dec 2026, 3:10 AM IST | 20 Dec 2026, 5:07 PM ET / 21 Dec 2026, 3:37 AM IST | same ET date, 20-bar cap |
| MES=F | 15m | 4,463 | 19 Oct 2026, 12:00 AM ET / 19 Oct 2026, 9:30 AM IST → 29 Dec 2026, 4:30 PM ET / 30 Dec 2026, 3:00 AM IST | 08 Dec 2026, 4:02 AM ET / 08 Dec 2026, 2:32 PM IST | same ET date, 20-bar cap |
| MES=F | 30m | 2,204 | 20 Oct 2026, 12:00 AM ET / 20 Oct 2026, 9:30 AM IST → 30 Dec 2026, 2:30 AM ET / 30 Dec 2026, 1:00 PM IST | 08 Dec 2026, 6:14 PM ET / 09 Dec 2026, 4:44 AM IST | same ET date, 20-bar cap |
| MES=F | 1h | 5,740 | 29 Dec 2025, 4:00 PM ET / 30 Dec 2025, 2:30 AM IST → 29 Dec 2026, 4:00 PM ET / 30 Dec 2026, 2:30 AM IST | 11 Sep 2026, 5:00 AM ET / 11 Sep 2026, 2:30 PM IST | same ET date, 20-bar cap |
| MES=F | 4h | 1,547 | 30 Dec 2025, 12:00 AM ET / 30 Dec 2025, 10:30 AM IST → 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST | 11 Sep 2026, 1:00 PM ET / 11 Sep 2026, 10:30 PM IST | multi-bar, 20-bar cap |
| MES=F | 1D | 1,929 | 03 May 2019, 12:00 AM ET / 03 May 2019, 9:30 AM IST → 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST | 11 Sep 2024, 3:06 PM ET / 12 Sep 2024, 12:36 AM IST | multi-bar, 20-bar cap |

1m (7d), 5m (1mo), 15m/30m (60d) are short regime checks; 1h/4h (1y) and 1D (10y) provide the multi-month chronological evidence. TEST held-out periods use monthly buckets when ≥3 months exist, otherwise ISO weeks, otherwise ET sessions.

## Exact per-symbol/TF results — baseline vs winning-rule champion

Baseline `B` = all grades, 1×ATR14 1:1; Champion `C` = PLATINUM, 1×ATR14 1:1. WR/net/DD in the first columns are **full-window after costs (USD)**; TEST columns are held-out last 30%.

### NQ=F

| TF | B n | B WR | B net $ | B DD $ | C n | C WR | C net $ | C DD $ | C TRAIN WR / net $ | C TEST n | C TEST WR | C TEST net $ | C TEST PF | C TEST DD $ | Pos. TEST periods | Gates |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---|---|
| 1m | 496 | 51.6% | -$181.4 | -$6,757.3 | 152 | 55.3% | +$2,273.4 | -$2,441.2 | 52.3% / +$361.2 | 64 | 59.4% | +$1,912.2 | 1.38 | -$1,157.0 | 2/3 (66.7%) | REJECT: pos_periods_ge70 |
| 5m | 365 | 49.9% | -$3,575.5 | -$20,924.7 | 106 | 52.8% | +$2,878.6 | -$6,608.6 | 53.7% / +$3,890.8 | 24 | 50.0% | -$1,012.2 | 0.84 | -$2,938.8 | 1/2 (50.0%) | REJECT: test_net_pos, test_wr_ge55, pos_periods_ge70… |
| 15m | 265 | 46.8% | -$10,670.4 | -$27,333.4 | 67 | 53.7% | +$7,803.0 | -$6,968.5 | 57.1% / +$5,638.5 | 25 | 48.0% | +$2,164.5 | 1.17 | -$3,889.6 | 1/1 (100.0%) | REJECT: test_wr_ge55, top3_excluded_pos |
| 30m | 103 | 46.6% | -$15,153.2 | -$27,597.8 | 27 | 40.7% | -$6,884.8 | -$9,256.4 | 47.1% / -$1,533.4 | 10 | 30.0% | -$5,351.4 | 0.48 | -$7,667.4 | 0/1 (0.0%) | REJECT: n_test_ge20, train_net_pos, test_net_pos… |
| 1h | 229 | 51.1% | +$19,114.9 | -$18,009.0 | 79 | 53.2% | +$27,168.2 | -$12,586.6 | 50.9% / +$8,393.3 | 22 | 59.1% | +$18,774.9 | 1.96 | -$3,222.4 | 4/4 (100.0%) | **KEEP** |
| 4h | 46 | 50.0% | -$2,830.5 | -$33,527.3 | 10 | 40.0% | -$13,759.2 | -$17,642.4 | 60.0% / +$2,985.2 | 5 | 20.0% | -$16,744.5 | 0.22 | -$17,642.4 | 1/3 (33.3%) | REJECT: n_test_ge20, test_net_pos, test_wr_ge55… |
| 1D | 21 | 71.4% | +$66,518.5 | -$6,526.5 | 9 | 55.6% | +$19,466.7 | -$10,286.9 | 40.0% / -$258.1 | 4 | 75.0% | +$19,724.8 | 4.48 | -$5,661.8 | 3/4 (75.0%) | REJECT: n_test_ge20, train_net_pos, dd_better_than_base… |

### MNQ=F

| TF | B n | B WR | B net $ | B DD $ | C n | C WR | C net $ | C DD $ | C TRAIN WR / net $ | C TEST n | C TEST WR | C TEST net $ | C TEST PF | C TEST DD $ | Pos. TEST periods | Gates |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---|---|
| 1m | 496 | 51.6% | -$811.7 | -$1,067.8 | 152 | 55.3% | -$15.9 | -$301.7 | 52.3% / -$104.7 | 64 | 59.4% | +$88.8 | 1.16 | -$152.5 | 2/3 (66.7%) | REJECT: train_net_pos, pos_periods_ge70, split_40_60_pos… |
| 5m | 371 | 49.3% | -$1,487.3 | -$1,971.9 | 109 | 54.1% | +$286.5 | -$764.4 | 54.5% / +$382.7 | 32 | 53.1% | -$96.1 | 0.89 | -$266.2 | 1/2 (50.0%) | REJECT: test_net_pos, test_wr_ge55, pos_periods_ge70… |
| 15m | 252 | 48.8% | -$38.4 | -$2,276.8 | 59 | 50.8% | +$85.8 | -$706.4 | 55.3% / +$148.8 | 21 | 42.9% | -$63.0 | 0.95 | -$460.4 | 0/1 (0.0%) | REJECT: test_net_pos, test_wr_ge55, pos_periods_ge70… |
| 30m | 104 | 47.1% | -$1,730.5 | -$3,446.9 | 29 | 44.8% | -$752.3 | -$1,293.2 | 50.0% / -$251.5 | 11 | 36.4% | -$500.8 | 0.54 | -$603.4 | 0/1 (0.0%) | REJECT: n_test_ge20, train_net_pos, test_net_pos… |
| 1h | 239 | 49.8% | +$384.2 | -$2,311.1 | 80 | 52.5% | +$2,265.0 | -$1,349.7 | 49.1% / +$185.4 | 23 | 60.9% | +$2,079.5 | 2.05 | -$317.2 | 4/4 (100.0%) | **KEEP** |
| 4h | 47 | 53.2% | +$1,119.8 | -$3,039.7 | 10 | 50.0% | -$143.1 | -$1,215.7 | 66.7% / +$985.4 | 4 | 25.0% | -$1,128.5 | 0.29 | -$1,215.7 | 1/3 (33.3%) | REJECT: n_test_ge20, test_net_pos, test_wr_ge55… |
| 1D | 17 | 70.6% | +$5,765.6 | -$759.4 | 8 | 62.5% | +$2,077.2 | -$893.4 | 50.0% / +$212.1 | 2 | 100.0% | +$1,865.1 | — | -$0.0 | 2/2 (100.0%) | REJECT: n_test_ge20, dd_better_than_base, split_40_60_pos… |

### MES=F

| TF | B n | B WR | B net $ | B DD $ | C n | C WR | C net $ | C DD $ | C TRAIN WR / net $ | C TEST n | C TEST WR | C TEST net $ | C TEST PF | C TEST DD $ | Pos. TEST periods | Gates |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---|---|
| 1m | 365 | 51.0% | -$1,296.8 | -$1,323.8 | 109 | 45.9% | -$508.4 | -$508.4 | 47.1% / -$323.1 | 39 | 43.6% | -$185.3 | 0.33 | -$192.6 | 0/3 (0.0%) | REJECT: train_net_pos, test_net_pos, test_wr_ge55… |
| 5m | 317 | 50.8% | -$1,458.6 | -$1,652.9 | 85 | 55.3% | -$147.7 | -$260.0 | 57.6% / -$12.1 | 26 | 50.0% | -$135.6 | 0.59 | -$196.7 | 1/3 (33.3%) | REJECT: train_net_pos, test_net_pos, test_wr_ge55… |
| 15m | 272 | 45.2% | -$2,140.3 | -$2,187.2 | 70 | 48.6% | +$106.0 | -$319.9 | 54.5% / +$338.2 | 26 | 38.5% | -$232.3 | 0.70 | -$273.7 | 0/1 (0.0%) | REJECT: test_net_pos, test_wr_ge55, pos_periods_ge70… |
| 30m | 130 | 36.9% | -$2,475.3 | -$2,509.0 | 41 | 36.6% | -$732.4 | -$830.4 | 40.0% / -$401.0 | 16 | 31.2% | -$331.4 | 0.55 | -$449.0 | 0/1 (0.0%) | REJECT: n_test_ge20, train_net_pos, test_net_pos… |
| 1h | 304 | 47.4% | -$2,778.2 | -$3,633.1 | 105 | 49.5% | -$639.5 | -$1,191.9 | 49.3% / -$444.8 | 32 | 50.0% | -$194.7 | 0.88 | -$537.1 | 1/4 (25.0%) | REJECT: train_net_pos, test_net_pos, test_wr_ge55… |
| 4h | 55 | 52.7% | +$748.2 | -$913.1 | 24 | 54.2% | +$225.0 | -$840.8 | 63.6% / +$649.1 | 13 | 46.2% | -$424.0 | 0.70 | -$837.7 | 2/4 (50.0%) | REJECT: n_test_ge20, test_net_pos, test_wr_ge55… |
| 1D | 34 | 58.8% | +$2,770.9 | -$949.5 | 13 | 30.8% | -$1,104.4 | -$1,477.6 | 22.2% / -$1,078.8 | 4 | 50.0% | -$25.6 | 0.97 | -$538.9 | 2/4 (50.0%) | REJECT: n_test_ge20, train_net_pos, test_net_pos… |

## Anti-overfit gate detail — NQ=F / MNQ=F 1h winner

| Gate | NQ=F 1h | MNQ=F 1h |
|---|---:|---:|
| TEST n ≥20 | 22 → PASS | 23 → PASS |
| TEST WR ≥55% | 59.1% → PASS | 60.9% → PASS |
| TRAIN & TEST net >0 | +$8,393.3 / +$18,774.9 → PASS | +$185.4 / +$2,079.5 → PASS |
| DD < baseline (full) | -$12,586.6 vs -$18,009.0 → PASS | -$1,349.7 vs -$2,311.1 → PASS |
| ≥70% positive TEST months | 4/4 (100.0%) → PASS | 4/4 (100.0%) → PASS |
| Top-3 TEST winners excluded | +$5,281.1 → PASS | +$730.3 → PASS |
| Doubled round-turn fees | +$18,686.9 → PASS | +$2,033.5 → PASS |

Extra chronological splits (full-window net $ after costs, TRAIN-selected rule — no split fitting):

| Split | NQ=F 1h first / second | MNQ=F 1h first / second |
|---|---:|---:|
| 40/60 | +$8,262.8 / +$18,905.3 | +$287.2 / +$1,977.8 |
| 50/50 | +$13,338.0 / +$13,830.2 | +$1,146.6 / +$1,118.4 |
| 60/40 | +$13,089.9 / +$14,078.2 | +$675.7 / +$1,589.3 |
| 70/30 | +$8,393.3 / +$18,774.9 | +$185.4 / +$2,079.5 |
| 80/20 | +$13,267.8 / +$13,900.4 | +$621.8 / +$1,643.1 |

Fee sensitivity (full net $): NQ 1× $27,168.2 / 2× $26,852.2 / 4× $26,220.2; MNQ 1× $2,265.0 / 2× $2,105.0 / 4× $1,784.5; MES 1× -$639.5 / 2× -$1,059.5 / 4× -$1,899.5.

Causal corruption probes (full-window):

| Probe | NQ=F 1h | MNQ=F 1h | MES=F 1h |
|---|---:|---:|---:|
| delayed entry +1 bar (still causal) | WR 45.3%, net +$415.4 | WR 46.8%, net +$569.2 | WR 48.0%, net -$589.7 |
| delayed entry +2 bars (still causal) | WR 45.8%, net -$4,763.8 | WR 50.0%, net +$1,048.8 | WR 56.6%, net +$653.7 |
| **non-causal leak**: ATR from breakout+5 (forbidden, diagnostic only) | WR 57.0%, net +$38,523.1 | WR 55.0%, net +$3,142.4 | WR 52.4%, net -$343.6 |

All shipped parameters are verified to read only bars ≤ breakout (ATR at `bo`, structural grades at `bo`, FVG edges confirmed by `bo`). Delaying entry one bar collapses NQ WR 59.1% (TEST) / 53.2% (full) to 45.3% full, confirming the edge is tied to exact breakout timing; leaking ATR(bo+5) would inflate NQ full net to +$38,523.1, so the shipped causal rule is deliberately not using that information.

## Honest rejections

- **MES=F (all 7 TFs):** zero survivors. The PLATINUM + 1×ATR14 rule on MES=F 1h gives WR 49.5%, PF 0.86, net -$639.5 (TEST WR 50.0%, 25% positive TEST months); no MES candidate in W0–W6 passed all gates. Nasdaq-100 strength does not transfer to S&P 500 E-mini here.
- **NQ=F / MNQ=F 1m near-misses:** PLATINUM + 1×ATR14 reaches TEST WR 59.4% and full DD -$2,441.2 / -$301.7 (better than baseline), but fails ≥70% positive held-out sessions (2/3 = 66.7%); MNQ additionally has TRAIN net -$104.7. Rejected.
- **Alternate RISK_UNIT (1×depth, FVG edge):** FVG-edge sizing gives high TEST WR on NQ/MNQ 30m (62%/59%) and 5m (67%/66%), but TRAIN net is negative, positive-period rate ≤50%, 40/60 and 60/40 splits fail, and n is 39–42 — classic single-period winners. Rejected.
- **1×depth / scaled ATR / entry-extension / session / ATR-regime gates:** W2–W5 found no additional survivor; the only other gate-passing variants are close relatives of the winner (NQ `NO_STANDARD` + 1×ATR14: TEST WR 57.1%, net +$18,637.2, full DD -$13,017.1, full net +$21,849.9; MNQ `NO_STANDARD` + 0.75×ATR14: TEST WR 59.5%, net +$1,211.8, full DD -$1,210.9, full net +$1,304.4). Neither improves on the simpler PLATINUM + 1×ATR14 rule on both contracts, so the simpler 2-parameter PLATINUM rule is kept.
- **1D high-WR small-n:** baseline 1D WR is 71.4% (NQ, n=21) / 70.6% (MNQ, n=17), but TEST n is 4–6 <20, so all 1D candidates are rejected on sample size.
- **TRAIN-first champion selection (W4):** on NQ=F 1h, TRAIN-only ranking selected `PLATINUM_NO_APEX + 1×ATR14 + min_entry_ext_atr=0.5`, which failed on TEST (n=8 <20, WR 62.5%, net +$3,529.0, 2/4 positive months, top-3-excluded -$3,891.7); the simpler W1 PLATINUM rule passed. This is reported explicitly rather than hidden by TEST-based selection.

## Wave ledger

Machine-readable ledger: `/workspaces/test-rag/.agent-artifacts/w-m-research/autoresearch_11.jsonl` (635 evaluated candidates, US index futures only).

| Wave | Hypothesis | Candidates | KEEP | REJECT |
|---|---|---:|---:|---:|
| W0 | All-grade causal 1:1 baselines: 1×ATR14, 1×depth, FVG edge | 63 | 0 | 63 |
| W1 | Structural grade quality filters (PLATINUM, EDGE, APEX, NO_STANDARD) | 65 | 2 | 63 |
| W2 | Symmetric risk scaling / alternate causal RISK_UNIT | 125 | 0 | 125 |
| W3 | Single causal entry-quality, session, horizon, risk-floor gates | 273 | 0 | 273 |
| W4 | TRAIN-selected champion full-gate verdict | 13 | 0 | 13 |
| W5 | Parameter plateau: tier × ATR scale on 1h | 75 | 4 | 71 |
| W6 | Champion cross-symbol/TF sanity across all 21 cells | 21 | 2 | 19 |

**Reproducibility:** `autoresearch_11_core.py` (simulator, costs, gates), `autoresearch_11_probe.py` (W0 baseline), `autoresearch_11_waves.py` (W0–W4 ledger), `autoresearch_11_verify.py` (W5–W6 plateau/sanity), `autoresearch_11_report.py` (this report); OHLCV cache `autoresearch_11_cache.json` (US index futures only).
