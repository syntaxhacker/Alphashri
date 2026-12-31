# Can we causally SHORT a FAILED W when HTF is bearish? (30 Dec 2026)

**Verdict: REJECT.** Strict `grade='FAILED'` W is a rare, noisy *weak-displacement* label (not a failed neckline breakout) and cannot be traded as a causal short. The operationally faithful causal event — a W whose breakout is invalidated by a later close back below its neckline — also fails every anti-overfit gate on chronological TRAIN/TEST across NIFTY/SENSEX and NQ/MNQ. Advisory research only; no orders, no DB writes.

## 1. What the detector actually emits (correction to the brief)

`chart_patterns/detectors/structure.py` searches for the breakout bar `bo` with `c[j] > neck` (W) / `c[j] < neck` (M) at line 248. Therefore the reason `breakout_close_not_through_neckline` (line 293) is **unreachable**. Every observed `FAILED` record carries `breakout_lacks_displacement_into_opposing_fvg` (lines 294-295, 319): the breakout *did* close through the neckline, but its body was `< 0.20 ATR` with more opposing than aligned FVGs. So `FAILED` is a weak-thrust flag, not a failed breakout.

On **30 Dec 2026, 02:14–02:32 PM IST** there were **0 `FAILED` W records** on both NIFTY and SENSEX 1m. Across the full live 1m history (23–30 Dec 2026, as of **30 Dec 2026, 03:21 PM IST**) there were **2 `FAILED` W on NIFTY** (one at **30 Dec 2026, 02:08 PM IST**, stopped at **02:11 PM IST**, ₹−535.78 net) and **0 on SENSEX**. The counter-trend W failures in the 2:14–2:32 PM window were `WEAK`/`PLATINUM` W breakouts later mitigated — hence two event families are tested below.

## 2. Strictly causal rule (3 parameters)

| Param | Value |
|---|---|
| Bearish HTF proxy | `close[signal] < EMA200[signal]` (causal same-TF EMA200; EMA50 sensitivity) |
| Stop | `entry + 1.0 × ATR14[signal]` (ATR14 causal at signal/breakout close) |
| Target | `entry − 1.0 R` (R = stop distance) |

Execution (fixed hygiene, not tuned): next-bar OPEN entry; stop-first on ambiguous bars; Indian intraday same-session EOD cutoff **03:25 PM IST**; max hold 20 bars elsewhere. Costs: INR via `backtest.costs.calculate_trading_costs` on ITM option proxy (`delta 0.70`; NIFTY lot 65 / step 50, SENSEX lot 20 / step 100); USD futures explicit round-turn **NQ $4, MNQ $2** (NQ ×20, MNQ ×2 per point). Gross and net both reported.

Families compared with flat (0): `GRADE_FAILED` (strict `kind='W', grade='FAILED'` at `bo`), `CAUSAL_FAIL` (first causal close `< neckline` within 15 bars of a W breakout; entry next open), and `CONFIRMED_M` (confirmed M `STANDARD/GOLD/PLATINUM` short with the same filter/stop/target). Pre-specified sensitivities: `EMA50`, `STOP05D` (0.5×depth stop), `TARGET15R`, `NO_HTF`.

**Causality proof** (`failed_w_probe.json`): 6/6 future-corruption prefix probes **PASS** (today NIFTY 1m, sym_cache NIFTY 1m, SENSEX 1h, NIFTY 1D, NQ 1h, MNQ 1D); corrupting every bar `> K` left all candidate lists and contained trades `≤ K` bit-identical.

## 3. Today, 30 Dec 2026 (IST)

### 2:14–02:32 PM IST window — entries from signals in that window (PRIMARY, 1m)

| Symbol | Family / grade | Signal (IST) | Entry (IST) | Entry | Stop | Exit (IST) | Gross ₹ | Cost ₹ | Net ₹ | Reason |
|---|---|---|---|---:|---:|---|---:|---:|---:|---|
| NIFTY | GRADE_FAILED / FAILED | 02:08 PM | 02:09 PM | 25288.10 | 25296.97 | 02:11 PM | -530.76 | 5.02 | -535.78 | STOP |
| NIFTY | CAUSAL_FAIL / WEAK | 02:14 PM | 02:15 PM | 25107.45 | 25119.78 | 02:20 PM | 561.12 | 8.48 | +552.64 | TARGET |
| NIFTY | CAUSAL_FAIL / PLATINUM | 02:24 PM | 02:25 PM | 25100.70 | 25113.39 | 02:30 PM | -577.15 | 8.22 | -585.37 | STOP |
| SENSEX | CAUSAL_FAIL / WEAK | 02:15 PM | 02:16 PM | 81722.56 | 81755.25 | 02:22 PM | -457.62 | 6.55 | -464.17 | STOP |

Window totals (signals 02:14–02:32 PM only): NIFTY `CAUSAL_FAIL` 2 trades, net **₹−32.73**, DD ₹585.37 vs `CONFIRMED_M` 0 trades (**₹0**); SENSEX `CAUSAL_FAIL` 1 trade, net **₹−464.17** vs `CONFIRMED_M` 0 (**₹0**). (Including the adjacent 02:03 PM / 02:34–02:36 PM signals in a ±10-minute band gives NIFTY ₹+364.46, SENSEX ₹−831.97 — still inconsistent across symbols.)

### Full 30 Dec 2026 session, 1m (PRIMARY)

| Symbol | Family | Trades | WR % | Gross ₹ | Cost ₹ | Net ₹ | PF | Max DD ₹ | Ex-top-3 ₹ | Verdict |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| NIFTY | GRADE_FAILED | 1 | 0.0 | -530.76 | 5.02 | -535.78 | 0.000 | 535.78 | 0.00 | REJECT |
| NIFTY | CAUSAL_FAIL | 9 | 77.8 | 2,505.27 | 64.34 | +2,440.93 | 3.324 | 585.37 | +794.67 | KEEP (1 day only; see §4) |
| NIFTY | CONFIRMED_M | 7 | 28.6 | -1,442.58 | 47.56 | -1,490.14 | 0.410 | 1,533.60 | -2,051.76 | REJECT |
| SENSEX | GRADE_FAILED | 0 | — | 0.00 | 0.00 | 0.00 | — | 0.00 | 0.00 | REJECT (no signal) |
| SENSEX | CAUSAL_FAIL | 8 | 75.0 | 1,728.42 | 52.53 | +1,675.89 | 3.099 | 464.17 | +376.81 | KEEP (1 day only; see §4) |
| SENSEX | CONFIRMED_M | 3 | 33.3 | -418.53 | 17.14 | -435.67 | 0.483 | 842.05 | 0.00 | REJECT |

### Subsequent confirmed M at 02:39 PM IST (explicit comparison)

| Symbol | Signal (IST) | Grade | Entry (IST) | Entry | Stop | Exit (IST) | Net ₹ | Reason |
|---|---|---|---|---:|---:|---|---:|---|
| NIFTY | 30 Dec 2026, 02:39 PM IST | M STANDARD | 02:40 PM | 25106.80 | 25119.69 | 02:49 PM | **+577.80** | TARGET |
| SENSEX | 30 Dec 2026, 02:39 PM IST | M GOLD | 02:40 PM | 81739.35 | 81768.86 | 02:48 PM | **+406.38** | TARGET |

Both 02:39 PM M signals were **above EMA50** (NIFTY 25105.30, SENSEX 81730.41 at 02:39 PM) but **below EMA200** (25156.77, 81892.39), so EMA200 is the HTF proxy consistent with the afternoon selloff; EMA50 would have excluded both. On the single 30 Dec tape, `CAUSAL_FAIL` shorting beat `CONFIRMED_M` on NIFTY (+₹2,440.93 vs −₹1,490.14) and SENSEX (+₹1,675.89 vs −₹435.67), while strict `GRADE_FAILED` lost (₹−535.78 / ₹0). That single favourable day does **not** survive out-of-sample (§4).

## 4. Historical chronological TRAIN70 / TEST30 (PRIMARY)

TEST30 = last 30% of trades by entry time; `2×fee` = TEST30 net with doubled fees; `PP` = positive periods share; gates require TRAIN>0, TEST>0, ≥70% PP (≥5 periods), ex-top-3>0, doubled-fee>0, TEST n≥20, and DD < `CONFIRMED_M` baseline DD. All frames: **0/31 PASS**; no pre-specified sensitivity passes any frame.

| Frame (dataset·symbol·TF) | TRAIN n / net | TEST n | WR % | Gross | Cost | Net | PF | Max DD | Ex-top-3 | 2×fee | PP % | Verdict |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| sym_cache·NIFTY·1m (INR) | 330 / -4,749.48 | 142 | 43.0 | -10,030.99 | 997.00 | -11,027.99 | 0.715 | 13,558.44 | -13,219.53 | -12,025.04 | 35.7 (5/14) | REJECT |
| sym_cache·NIFTY·5m (INR) | 54 / -22,072.14 | 24 | 45.8 | -2,534.03 | 170.67 | -2,704.70 | 0.817 | 7,162.06 | -6,779.50 | -2,875.38 | 66.7 (6/9) | REJECT |
| sym_cache·SENSEX·1m (INR) | 350 / -10,794.04 | 151 | 47.0 | -4,814.59 | 956.18 | -5,770.77 | 0.840 | 7,958.21 | -8,031.35 | -6,727.00 | 46.2 (6/13) | REJECT |
| sym_cache·SENSEX·5m (INR) | 49 / -18,280.11 | 21 | 47.6 | -2,527.20 | 124.78 | -2,651.98 | 0.802 | 6,044.87 | -6,465.09 | -2,776.77 | 50.0 (4/8) | REJECT |
| v2_nsei·NIFTY·1m (INR) | 51 / +735.87 | 22 | 36.4 | -2,809.41 | 152.42 | -2,961.83 | 0.543 | 3,416.65 | -4,800.20 | -3,114.28 | 0.0 (0/3) | REJECT |
| large_nsei·NIFTY·1D (INR) | 0 / 0 | 0 | — | 0 | 0 | 0 | — | 0 | 0 | 0 | — | REJECT (n<20) |
| large_nsei·SENSEX·1D (INR)¹ | 0 / 0 | 0 | — | 0 | 0 | 0 | — | 0 | 0 | 0 | — | REJECT (n<20) |
| fut_cache·NQ·1h (USD) | 84 / -57,441.57 | 36 | 33.3 | -32,595.09 | 144.00 | -32,739.09 | 0.533 | 35,523.31 | -44,895.42 | -32,883.09 | 22.2 (2/9) | REJECT |
| fut_cache·MNQ·1h (USD) | 83 / -5,307.18 | 36 | 33.3 | -3,288.51 | 72.00 | -3,360.51 | 0.526 | 3,619.29 | -4,573.11 | -3,432.51 | 22.2 (2/9) | REJECT |
| fut_cache·NQ·1D (USD) | 9 / +6,592.63 | 4 | 25.0 | -7,419.50 | 16.00 | -7,435.50 | 0.717 | 23,884.02 | -13,695.52 | -7,451.50 | 33.3 (1/3) | REJECT (n<20) |
| fut_cache·MNQ·1D (USD) | 9 / -201.57 | 5 | 40.0 | -419.23 | 10.00 | -429.23 | 0.849 | 2,396.28 | -2,396.28 | -439.23 | 50.0 (2/4) | REJECT (n<20) |
| fut_deep·NQ·1D (USD) | 28 / -2,231.95 | 13 | 46.2 | -1,830.87 | 52.00 | -1,882.87 | 0.966 | 39,726.54 | -39,291.98 | -1,934.87 | 50.0 (6/12) | REJECT (n<20) |
| fut_deep·NQ·1h (USD) | 154 / -99,808.24 | 66 | 33.3 | -52,546.45 | 264.00 | -52,810.45 | 0.526 | 52,810.45 | -64,966.78 | -53,074.45 | 22.2 (4/18) | REJECT |
| fut_deep·MNQ·1h (USD) | 158 / -10,397.55 | 69 | 33.3 | -5,699.75 | 138.00 | -5,837.75 | 0.509 | 6,097.68 | -7,050.35 | -5,975.75 | 25.0 (5/20) | REJECT |
| fut_intraday·NQ·1m (USD) | 112 / -9,726.17 | 49 | 32.7 | -2,953.46 | 196.00 | -3,149.46 | 0.501 | 3,249.21 | -3,954.70 | -3,345.46 | 0.0 (0/2) | REJECT |
| fut_intraday·MNQ·1m (USD) | 93 / -579.85 | 41 | 34.1 | -201.92 | 82.00 | -283.92 | 0.453 | 283.92 | -355.89 | -365.92 | 0.0 (0/3) | REJECT |
| fut_intraday·NQ·5m (USD) | 73 / -10,762.31 | 32 | 46.9 | +641.16 | 128.00 | +513.16 | 1.050 | 4,039.83 | -3,151.44 | +385.16 | 28.6 (2/7) | REJECT |
| fut_intraday·MNQ·5m (USD) | 77 / -1,271.71 | 33 | 45.5 | -49.67 | 66.00 | -115.67 | 0.894 | 487.51 | -436.87 | -181.67 | 28.6 (2/7) | REJECT |
| fut_intraday·NQ·15m (USD) | 65 / -20,122.32 | 28 | 50.0 | -1,601.43 | 112.00 | -1,713.43 | 0.912 | 7,160.94 | -6,758.03 | -1,825.43 | 40.0 (2/5) | REJECT |
| fut_intraday·MNQ·15m (USD) | 67 / -2,184.47 | 29 | 44.8 | -267.49 | 58.00 | -325.49 | 0.829 | 444.06 | -826.81 | -383.49 | 38.5 (5/13) | REJECT |

¹ SENSEX 1D resampled from 1y 1h cache (no dedicated SENSEX 1D pkl). Additional 15m/30m NIFTY and MNQ 1D frames likewise have TEST n<20 or fail; full 31-frame numbers in `failed_w_results.json`.

`CONFIRMED_M` baseline (TEST30) was also mostly negative: NIFTY 1m ₹−5,155.20 (DD ₹9,499.77), SENSEX 1m ₹−3,229.48 (DD ₹4,563.67), fut_cache NQ 1h +$56.05 (DD $8,205.78), fut_deep NQ 1h −$17,943.79 (DD $21,078.84). The flat zero baseline (₹0 / $0, DD 0) beats every tested failed-W short on TRAIN+TEST.

Strict `GRADE_FAILED` W TEST30 counts: **0–2 trades** on every frame except 1 on `fut_deep·NQ·1h` (−$1,198.21) and `fut_intraday·NQ·1m` (−$102.83); positive outliers on 1h indices (sym_cache NIFTY 1h ₹+7,511.70, SENSEX 1h ₹+7,359.52) are **1–2 trades**, statistically meaningless and fail n≥20.

## 5. Honest verdict and what remains untested

- **Strict `FAILED` W short: REJECT.** It is not a failed breakout (detector reason is weak displacement), it did not occur in the 2:14–2:32 PM IST window, and its historical sample is 0–2 trades per TEST30 — no causal edge can be established.
- **Causal failed-W short (mitigation close < neckline, bearish EMA200): REJECT as a live rule.** On 30 Dec it looked good (₹+2,440.93 NIFTY / ₹+1,675.89 SENSEX, 78%/75% WR), but that is one day with 67.4%/77.5% top-3 concentration; the full 23–30 Dec live frame and all 31 historical frames fail the anti-overfit gates (e.g. NIFTY 1m TEST30 ₹−11,027.99, PF 0.715, 35.7% positive periods; NQ 1h TEST30 −$32,739.09, PF 0.533). `FAILED` grade and close-back-below-neckline mitigation are **noisy sell signals**, not a causal short edge.
- **Do not change the live rule to short failed Ws.** The 02:39 PM confirmed M shorts (+₹577.80 NIFTY, +₹406.38 SENSEX) were the clean directional expression on this tape; historically even confirmed-M shorts are inconsistent, so no shorting rule is validated here.

**Not tested (urgent wrap-up):** post-03:21 PM IST closing bars were not re-fetched; FVG/trailing exits, intrabar slippage/gap fills, actual option-chain premiums (ITM delta 0.70 proxy), true cross-timeframe HTF EMA (same-TF EMA200 used), and rolling walk-forward windows. 31 frames × 3 families × 5 parameter sets, 29,970 trade records, and 6/6 causality probes are archived in `/workspaces/test-rag/.agent-artifacts/w-m-research/failed_w_*`.
