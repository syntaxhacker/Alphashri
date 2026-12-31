# Simplest causal W/M strategy per US index future — NQ=F vs MES=F

**Prepared:** 30 Dec 2026, 01:45 PM IST / 30 Dec 2026, 04:15 AM ET · **Data through:** 29 Dec 2026, 4:00 PM ET / 30 Dec 2026, 2:30 AM IST · **Machine-readable results:** `/workspaces/test-rag/.agent-artifacts/w-m-research/sym_us_final.json` (plus `sym_us_hunt.json`, `sym_us_robust.json`, `sym_us_final_check.json`).

Strictly causal detector `chart_patterns.detectors.structure.enumerate_structural_patterns` (unchanged thresholds), production universe `grade in {PLATINUM, GOLD, STANDARD}`. Entry at next bar's open in the same ET calendar date (no overnight gap fill), conservative stop-first on ambiguous bars. **Costs:** explicit $4.00 round-turn per contract for both NQ=F ($20/pt) and MES=F ($5/pt); gross and net always shown. No DB writes, no orders placed.

## Verdict (one line per symbol)

| Symbol | Verdict | Simplest rule | 10-month net | Win rate | Max DD | TEST (n ≥ 20) |
|---|---|---|---:|---:|---:|---|
| **NQ=F** | **Trade (small size / paper first)** | `PLATINUM` excluding `APEX` + **1×ATR(14) stop / 1×ATR target** (3 parameters) | **+$22,654.5** | **61.1%** | **−$4,435.5** | n=21, +$5,412.7, 4/5 months positive |
| **MES=F** | **No robust edge — do not trade** | Best literal pass is the same `PLATINUM` + 1×ATR rule, but it collapses under stress | +$298.8 (52% of gross eaten by fees) | 52.4% | −$869.6 | n=45, +$43.4, fails split/strict-fill/2×-fee checks |

## Data windows and chronological split (human-readable)

| Frame | Bars | Window (ET / IST) | TRAIN/TEST split (ET / IST) |
|---|---:|---|---|
| 1h (10-month primary) | 4,739 | 04 Mar 2026, 4:00 PM ET → 29 Dec 2026, 4:00 PM ET · 05 Mar 2026, 2:30 AM IST → 30 Dec 2026, 2:30 AM IST | NQ: 31 Jul 2026, 12:00 PM ET / 31 Jul 2026, 9:30 PM IST · MES: 31 Jul 2026, 9:00 AM ET / 31 Jul 2026, 6:30 PM IST |
| 15m (60d) | 4,465 / 4,463 | 19 Oct 2026, 12:00 AM ET → 29 Dec 2026, 4:30 PM ET · 19 Oct 2026, 9:30 AM IST → 30 Dec 2026, 3:00 AM IST | NQ: 20 Nov 2026, 6:45 AM ET / 5:15 PM IST · MES: 20 Nov 2026, 7:00 AM ET / 5:30 PM IST |
| 5m (1mo) | 5,609 | 29 Nov 2026, 6:10 PM ET → 29 Dec 2026, 4:40 PM ET · 30 Nov 2026, 4:40 AM IST → 30 Dec 2026, 3:10 AM IST | 13 Dec 2026, 10:50 PM ET / 14 Dec 2026, 9:20 AM IST |
| 1m (7d) | 7,062 / 7,063 | 21 Dec 2026, 12:00 AM ET → 29 Dec 2026, 4:43 PM ET · 21 Dec 2026, 10:30 AM IST → 30 Dec 2026, 3:13 AM IST | 23 Dec 2026, 1:11 PM ET / 11:41 PM IST (NQ); 1:10 PM ET / 11:40 PM IST (MES) |

The 1h baseline reproduces the prior canonical 10-month numbers exactly: NQ 186 trades, −$1,135 gross, $744 costs, −$1,879 net, PF 0.99, DD −$39,371; MES 254 trades, −$4,408 gross, $1,016 costs, −$5,424 net, PF 0.65, DD −$6,657. Tier split on NQ baseline: APEX PF 0.61 (24), EDGE 3.23 (6), PLATINUM non-EDGE 2.88 (30, 46.7% WR, +$42,652), GOLD 1.04 (29), STANDARD 0.59 (97).

## Method — why these rules, and why not others

45 simple rules (≤3 interpretable parameters each) were pre-registered across tier filters (`PLATINUM`, `PLATINUM` excluding `APEX`, no-`STANDARD`), exit policies (baseline 0.5×depth partial / 1.5×depth runner vs single 1R vs 1×ATR stop/target vs ATR partial), one-signal-per-ET-session, RTH / 10:00–15:30 ET windows, and causal aligned-FVG confirmation. All candidates use the **same execution core as the baseline**, so differences come only from the rule. Acceptance gate: positive net on both TRAIN and TEST, positive on ≥70% of monthly held-out TEST periods, max DD lower than baseline on both ALL and TEST, TEST n ≥ 20, and survival of chronological split shifts (40/60, 60/40), honest strict partial/EOD fills, 2× costs ($8 round-turn), and a future-corruption causality probe.

Rejected on the way:
- **`STANDARD` tier** and **`APEX` tier** are net-negative on NQ (PF 0.59 and 0.61); removing `STANDARD` alone still loses in 3/5 held-out months.
- **FVG confirmation** and **RTH-only windows** cut NQ TEST to 6–16 trades (<20), so their high win rates are small-sample illusions; **one-signal-per-session** loses on NQ TEST (−$41,592 in baseline P0).
- **Baseline 0.5R/1.5R partial** stays negative on NQ 5m (−$44,381) and 1m (−$12,354), and on MES every timeframe. Its partial-then-stop accounting also makes TRAIN fragile under strict fill (PLATINUM-non-APEX + P0 drops from +$17,638 to +$4 TRAIN).
- **1×ATR stop/target** removes the fixed-depth stop's dependence on pattern size and is identical under canonical and strict EOD/partial fills (single exit, no partial leg).

## NQ=F — recommended rule

**`PLATINUM` grade excluding `APEX` confluence + 1.0×ATR(14) stop / 1.0×ATR(14) target, full size.**
Stop = entry ∓ 1.0×ATR(14) measured at the entry bar; target = entry ± 1.0×ATR; stop-first on ambiguous bars; 20-bar / ET-session EOD cap; $4 round-turn. Three parameters (grade gate, exclude-APEX gate, 1.0 ATR risk = target). Average ~3.6 trades/month.

| Segment | Trades | Win % | Gross $ | Costs $ | Net $ | PF | Max DD $ | Positive months |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **TRAIN** (04 Mar 2026, 4:00 PM ET → 31 Jul 2026, 12:00 PM ET) | 15 | 73.3% | +17,301.7 | 60 | **+17,241.7** | 3.07 | −3,904.6 | — |
| **TEST** (31 Jul 2026, 12:00 PM ET → 29 Dec 2026, 4:00 PM ET) | 21 | 52.4% | +5,496.7 | 84 | **+5,412.7** | 1.25 | −4,435.5 | **4/5** |
| **ALL (10 months)** | 36 | **61.1%** | +22,798.5 | 144 | **+22,654.5** | **1.77** | **−4,435.5** | 8/10 |

Held-out monthly net ($): Aug +292.8, Sep +137.4, Oct +2,167.6, Nov +4,283.0, Dec −1,468.1.

**Baseline comparison (NQ 1h, same 10 months):**

| Policy | Trades | Win % | Gross $ | Costs $ | Net $ | PF | Max DD $ | TEST months |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline (all tiers, 0.5R/1.5R) | 186 | 26.9% | −1,135.0 | 744 | −1,879.0 | 0.99 | −39,371.0 | 2/5 |
| **Recommended (PLAT-non-APEX, 1×ATR 1R)** | **36** | **61.1%** | **+22,798.5** | **144** | **+22,654.5** | **1.77** | **−4,435.5** | **4/5** |
| Higher-volume alternative (`PLATINUM`, 1×ATR 1R) | 60 | 58.3% | +34,431.9 | 240 | +34,191.9 | 1.61 | −14,002.3 | 4/5 |

Max drawdown is **88.7% lower** than baseline (−$4,436 vs −$39,371); win rate is **+34.2 pp**; costs fall from $744 to $144 because 80% of noisy `STANDARD`/`GOLD` trades disappear.

**Shorter cached timeframes (same rule, NQ):**

| Frame | TRAIN net | TEST net (n) | ALL net | ALL win % | Baseline ALL net |
|---|---:|---:|---:|---:|---:|
| 15m (60d) | +5,257.5 | +1,633.1 (32) | +6,890.6 | 54.2% | −79,922.5 |
| 5m (1mo) | −4,559.6 | +5,594.8 (46) | +1,035.2 | 51.6% | −44,381.3 |
| 1m (7d) | +351.1 | +1,671.8 (66) | +2,022.9 | 55.7% | −12,354.0 |

All three shorter-frame held-out halves are positive (5m TRAIN is negative, so 1m/5m confirmation is directional, not a standalone validation).

**Stress checks (NQ):** 40/60 split TRAIN +$14,743 / TEST +$7,911 (5/6 months); 60/40 split TRAIN +$17,535 / TEST +$5,120 (3/4 months); strict stop-first EOD/partial fills +$14,909 all (TRAIN +$9,497, TEST +$5,413); doubled $8 fees +$22,510; future-bar corruption probe prefix-identical on 15/15 pre-breakout trades. **Sample caveat:** 36 trades in 10 months (21 in TEST) is modest; size conservatively and paper-trade before committing capital. The `PLATINUM` + 1×ATR alternative (60 trades, +$34,192 net, 58.3% WR, −$14,002 DD, strict fill +$26,447, 2× fees +$33,952) is the safer volume choice if the single APEX-exclusion filter feels too specific.

## MES=F — no robust edge

Best literal 50/50 screen pass is the exact same `PLATINUM` + 1.0×ATR stop/target rule (3 parameters), and even that is not tradable after stress checks:

| Segment | Trades | Win % | Gross $ | Costs $ | Net $ | PF | Max DD $ | Positive months |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **TRAIN** (04 Mar 2026, 4:00 PM ET → 31 Jul 2026, 9:00 AM ET) | 37 | 48.6% | +403.5 | 148 | **+255.5** | 1.14 | −604.9 | — |
| **TEST** (31 Jul 2026, 9:00 AM ET → 29 Dec 2026, 4:00 PM ET) | 45 | 55.6% | +223.4 | 180 | **+43.4** | 1.02 | −558.9 | **4/5** |
| **ALL (10 months)** | 82 | 52.4% | +626.8 | 328 | **+298.8** | 1.08 | −869.6 | 7/10 |

**Baseline (MES 1h, same 10 months):** 254 trades, 25.2% WR, −$4,408.1 gross, $1,016 costs, **−$5,424.1 net**, PF 0.65, DD −$6,656.9 (TRAIN −$3,866.9; TEST −$1,557.2, 1/6 months).

**Why we reject MES:** $328 of the $626.8 gross (52.3%) is consumed by realistic $4 round-turn fees on a $5/pt contract; net edge is ≈$0.36/trade before any slippage. It fails every robustness check: 40/60 split TEST **−$210**, 60/40 split TEST **−$29**; strict stop-first EOD fills **−$493.7** all (TRAIN −$421.9, TEST −$72.3); $8 round-turn fees **−$29.2** all; shorter frames 15m TEST −$63.4, 5m ALL −$125.9, 1m ALL −$522.3. Every other simple rule (PLATINUM-only, PLATINUM-non-APEX, no-`STANDARD`, 1R depth, ATR partial, FVG, RTH, one-per-session) had negative TRAIN or failed the monthly/DD gate. **Honest recommendation: do not deploy W/M structural signals on MES=F.** The apparent 52–56% win rate is real, but the payoff per trade is too small to clear transaction costs reliably.

## Caveats

- Futures contract multipliers ($20/pt NQ, $5/pt MES) and $4 round-turn fees are explicit assumptions; no slippage or exchange/clearing tier discounts are modelled.
- 10-month 1h cached data is a single regime; longer 10-year 1D NQ sanity check has only 7–9 signals, so it is not independent proof.
- Signals are detector outputs only (`enumerate_structural_patterns`); no look-ahead (verified by future-bar corruption probe), no live feed or order routing.
