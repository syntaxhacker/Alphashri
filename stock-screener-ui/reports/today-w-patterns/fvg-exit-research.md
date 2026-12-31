# Causal FVG-Based Exits for W/M Signals — Research Verdict

Generated: **30 Dec 2026, 3:10 PM IST** · Hypothesis: *"exit should be when below FVG"* · Scope: NIFTY & SENSEX (30 Dec live + historical 1m/5m/1h), NQ=F / MNQ=F / MGC=F 1h.
Artifacts: `fvg_exit_core.py`, `fvg_exit_run.py`, `fvg_exit_tables.py`, `fvg_exit_ablation.py`, `fvg_exit_live_audit.py`, `fvg_exit_results.json`, `fvg_exit_trades.jsonl`, `fvg_exit_probe.json`, `fvg_exit_ablation.json` (all under `/workspaces/test-rag/.agent-artifacts/w-m-research/`).

## Verdict: REJECT — FVG invalidation exit does NOT beat the fixed bracket

- **0 / 18** primary rule × historical frame combinations pass all strict anti-overfit gates for the literal "close below FVG" rules (`E1_FVG_CLOSE`, `E2_PARTIAL_FVG`). On today's 38 live signals they appear to win big (E1 net **₹105,023.10** vs baseline **₹6,347.19**), but this comes almost entirely from **removing the 1.5R cap** and holding 6 morning short winners to the day's last bar in a one-way downtrend — ex-top-3 is negative on 4/4 individual Indian frames for E1 and 3/4 for E2 today, and historical max DD blows up (e.g. NIFTY 1m E1 max DD **₹20,198.60** vs baseline **₹2,183.50**; SENSEX 1m E1 TEST net **−₹2,520.50**).
- Only **2 / 27** pass all gates: `E3_FVG_TRAIL` on **NQ 1h** and **MNQ 1h** — the *same* Nasdaq-100 underlying (one independent market), and E3 differs from baseline in stop width (1×ATR vs 0.5×depth) and breakeven trail, not just the FVG exit.
- **Ablation is decisive**: deleting the FVG exit from E3 (keeping 1×ATR stop + 0.5R partial + breakeven trail) *increases* held-out net on both surviving frames — NQ 1h **$71,960.55** without FVG vs **$69,084.13** with FVG (**−$2,876.42** contribution); MNQ 1h **$8,294.74** vs **$8,009.10** (**−$285.64**). Across 9 historical frames the FVG exit component is **≤0 on 6 and >0 on only 3** (max +₹616.03), so **no causal edge is attributable to the FVG exit itself**.
- Mechanistically, `FVG_CLOSE_EXIT` fires on only **247 of ~3,300** simulated trades (~7.5%) for E1/E2; most exits are still the protective stop or EOD. "Exit below FVG" is therefore mostly a *no-profit-target* change, not an active FVG-based stop.
- **Recommendation: keep the existing fixed bracket** (50% @0.5×depth + 50% runner @1.5×depth, stop 0.5×depth, stop-first). Do not ship any FVG-exit variant.

## Rules tested (strictly causal, 2–3 parameters each)

Common setup: `enumerate_structural_patterns` signals with live-monitor grade gate (`EDGE/PLATINUM/GOLD/STANDARD`, India breakout 09:30–14:55 IST); W=long, M=short; entry at **next-bar OPEN** (`breakout+1`); stop-first on ambiguous bars; ≥20-bar max hold on futures, same-day 15:25 IST cutoff/end-of-feed on Indian frames. FVG zones from `fvg_zones`: zone `i` is usable only when `i+2 <= decision_bar` (3-candle confirmation). Edge selected at entry: **nearest aligned confirmed FVG from the second leg** (`i >= ip`, `i+2 <= entry_bar`), preference for protective side (bull `edge_lo <= entry`, bear `edge_hi >= entry`) by minimum `|edge − entry|`; if none, protective stop only. Invalidation = bar **close** below bull `edge_lo` / above bear `edge_hi` → exit at **next-bar OPEN**.

| Rule | Initial stop | Partial | Exit logic | Params |
|---|---|---|---|---|
| `BASELINE` (live) | 0.5×depth | 50% @0.5×depth | 50% runner @1.5×depth / stop | stop-first bracket |
| `E1_FVG_CLOSE` | 0.5×depth | none | no fixed target; FVG close invalidation → next open | stop 0.5d, nearest aligned confirmed FVG, next-open |
| `E2_PARTIAL_FVG` | 0.5×depth | 50% @0.5×depth | runner exits on FVG close invalidation (no fixed target) | stop 0.5d, partial 0.5×depth, FVG edge |
| `E3_FVG_TRAIL` | 1×ATR(14) | 50% @0.5×depth | after partial move stop to breakeven; exit on stop or FVG close invalidation | stop 1ATR, partial 0.5×depth, BE+FVG |
| `E2B_FVG_CAP15R` | 0.5×depth | 50% @0.5×depth | sensitivity: E2 + 1.5×depth cap | not eligible for KEEP |

**Causality proof** — future-corruption prefix probe: for each frame, corrupt every OHLC bar strictly after midpoint `K` by ×10⁶ with noise; re-run detector, FVG selection and simulation; compare all patterns with `breakout <= K` and all trades with `exit_bar <= K`, bit-identical on **13/13 frames** (5,846 patterns, 9,093 contained trades). No lookahead detected.

| Dataset | Sym | TF | Corrupt-bar K (IST/ET) | Patterns <=K | Contained trades | Result |
|---|---|---|---:|---:|---:|---|
| today_live | NIFTY | 1m | 28 Dec 2026, 12:10 PM | 147 | 0 | PASS |
| today_live | NIFTY | 5m | 28 Dec 2026, 12:10 PM | 21 | 0 | PASS |
| today_live | SENSEX | 1m | 28 Dec 2026, 12:11 PM | 156 | 0 | PASS |
| today_live | SENSEX | 5m | 28 Dec 2026, 12:10 PM | 25 | 0 | PASS |
| hist_intraday | NIFTY | 1m | 13 Nov 2026, 11:42 AM | 1685 | 3216 | PASS |
| hist_intraday | NIFTY | 5m | 13 Nov 2026, 11:45 AM | 320 | 585 | PASS |
| hist_intraday | SENSEX | 1m | 13 Nov 2026, 11:41 AM | 1751 | 2803 | PASS |
| hist_intraday | SENSEX | 5m | 13 Nov 2026, 11:45 AM | 328 | 566 | PASS |
| hist_1h | NIFTY | 1h | 03 Jul 2026, 09:15 AM | 119 | 65 | PASS |
| hist_1h | SENSEX | 1h | 03 Jul 2026, 11:15 AM | 116 | 85 | PASS |
| hist_fut | NQ | 1h | 01 Jul 2026, 12:00 AM | 404 | 567 | PASS |
| hist_fut | MNQ | 1h | 01 Jul 2026, 07:00 AM | 404 | 564 | PASS |
| hist_fut | MGC | 1h | 01 Jul 2026, 02:00 AM | 370 | 642 | PASS |
| **TOTAL (13/13 PASS)** | | | | **5846** | **9093** | **PASS** |

## Costs and accounting

- **India (NIFTY/SENSEX)**: INR via `backtest.costs.calculate_trading_costs` on nearest 1-step ITM option (lot 65 / 20, delta 0.70 proxy); two half-lot legs when partial; **gross and net both reported** (tables show gross, costs via ledger, net). Doubled-fee stress scales every INR fee component ×2.
- **US futures**: explicit USD round-turn **NQ $4, MNQ $2, MGC $6**; multipliers 20 / 2 / 1 USD per point (MGC mult=1 per prior MGC research); gross = points×mult, net = gross − fee; doubled fee = 2× round-turn.
- **Strict gates (TEST30 = chronologically last 30% of trades)**: n ≥ 20; net > 0 and PF ≥ 1; ≥70% positive held-out periods (trading days when span <5 weeks, ISO weeks for ≥5 weeks, months for ≥6 months, ≥5 periods required); ex-top-3-winners net > 0 and PF ≥ 1; doubled-fee net > 0; lower max DD than baseline; TRAIN70 net > 0 & PF ≥ 1; TEST net > baseline; causal probe PASS. `KEEP` requires all.

## Data windows (human-readable dates)

| Dataset | Sym | TF | Bars | Window start | Window end |
|---|---|---|---:|---|---|
| today_live | NIFTY | 1m | 1,889 | 23 Dec 2026, 09:15 AM | 30 Dec 2026, 03:05 PM |
| today_live | NIFTY | 5m | 379 | 23 Dec 2026, 09:15 AM | 30 Dec 2026, 03:05 PM |
| today_live | SENSEX | 1m | 1,890 | 23 Dec 2026, 09:15 AM | 30 Dec 2026, 03:05 PM |
| today_live | SENSEX | 5m | 379 | 23 Dec 2026, 09:15 AM | 30 Dec 2026, 03:05 PM |
| hist_intraday | NIFTY | 1m | 23,685 | 28 Sep 2026, 09:15 AM | 30 Dec 2026, 12:44 PM |
| hist_intraday | NIFTY | 5m | 4,738 | 28 Sep 2026, 09:15 AM | 30 Dec 2026, 12:40 PM |
| hist_intraday | SENSEX | 1m | 23,683 | 28 Sep 2026, 09:15 AM | 30 Dec 2026, 12:44 PM |
| hist_intraday | SENSEX | 5m | 4,738 | 28 Sep 2026, 09:15 AM | 30 Dec 2026, 12:40 PM |
| hist_1h | NIFTY | 1h | 1,708 | 30 Dec 2025, 09:15 AM | 29 Dec 2026, 03:15 PM |
| hist_1h | SENSEX | 1h | 1,712 | 30 Dec 2025, 12:15 PM | 30 Dec 2026, 12:15 PM |
| hist_fut | NQ | 1h | 5,741 | 29 Dec 2025, 04:00 PM | 29 Dec 2026, 04:00 PM |
| hist_fut | MNQ | 1h | 5,743 | 30 Dec 2025, 02:00 AM | 30 Dec 2026, 02:00 AM |
| hist_fut | MGC | 1h | 5,738 | 29 Dec 2025, 04:00 PM | 29 Dec 2026, 04:00 PM |

Note: `today_live` = Upstox 1m live feed (23–30 Dec, ending 30 Dec 3:05 PM IST; 5m resampled). `hist_intraday` = 64 Upstox days 28 Sep–30 Dec 2026 (cached `sym_in_cache.json`, ending 12:44/12:40 IST). Live monitor `signals.json` snapshot: **2026-12-30T15:05:41.296452+05:30** (`1,988.40 ₹` across 37 recorded signals; continuously refreshed by the live monitor).

## Today, 30 Dec 2026 — live baseline reconciliation and FVG exits

Recorded `signals.json` baseline (`classify_signal`) scans from the **breakout bar**, so it can book the protective stop before the entry bar; causal replay starts at `breakout+1` open. Both are shown; FVG rules are compared against the fair causal replay baseline.

| Sym / TF | Recorded signals.json n / ₹ | Causal replay n / ₹ | Notes |
|---|---:|---:|---|
| NIFTY 1m | 21 / -3,331.10 | 21 / -423.58 | classify_signal scans from breakout bar (pre-entry stop) |
| NIFTY 5m | 2 / 2,216.20 | 2 / 2,216.15 | identical |
| SENSEX 1m | 13 / 1,139.50 | 13 / 2,222.73 | classify_signal scans from breakout bar (pre-entry stop) |
| SENSEX 5m | 1 / 1,963.80 | 1 / 1,963.77 | identical |
| **TOTAL (matched signals)** | **37 / 1,988.40** | **37 / 5,979.07** | snapshot 2026-12-30T15:05:41.296452+05:30 |

### Today's qualifying signals (all 1m + 5m, NIFTY + SENSEX; ₹ net of costs)

## TODAY LIVE ALL SIGNALS

| Frame | Rule | n | WR% | Hold | Gross | Net | PF | MaxDD | ExTop3 net/PF | ΔNet vs base |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| NIFTY 1m | BASELINE | 21 | 14.3 | 2.81 | -279.8 | -423.6 | 0.86 | 1,705.3 | -3,033.7/0.00 |  |
| NIFTY 1m | E1_FVG_CLOSE | 21 | 14.3 | 36.0 | 35,583.3 | 35,416.6 | 5.64 | 3,832.2 | -7,635.4/0.00 | 35,840.1 |
| NIFTY 1m | E2_PARTIAL_FVG | 21 | 14.3 | 36.0 | 19,296.5 | 19,140.3 | 7.31 | 1,705.3 | -3,033.7/0.00 | 19,563.9 |
| NIFTY 1m | E3_FVG_TRAIL | 21 | 42.9 | 9.19 | 2,060.1 | 1,914.8 | 1.60 | 1,474.5 | -2,127.1/0.34 | 2,338.4 |
| NIFTY 1m | E2B_FVG_CAP15R | 21 | 14.3 | 2.81 | -279.8 | -423.6 | 0.86 | 1,705.3 | -3,033.7/0.00 | 0.0 |
| NIFTY 5m | BASELINE | 2 | 50.0 | 4.0 | 2,231.8 | 2,216.2 | 299.67 | 7.4 | 0.0/0.00 |  |
| NIFTY 5m | E1_FVG_CLOSE | 2 | 50.0 | 29.5 | 16,956.7 | 16,931.7 | 24.44 | 722.4 | 0.0/0.00 | 14,715.5 |
| NIFTY 5m | E2_PARTIAL_FVG | 2 | 50.0 | 29.5 | 9,394.0 | 9,373.8 | 1264.32 | 7.4 | 0.0/0.00 | 7,157.7 |
| NIFTY 5m | E3_FVG_TRAIL | 2 | 100.0 | 29.0 | 9,751.8 | 9,731.4 | ∞ | 0.0 | 0.0/0.00 | 7,515.2 |
| NIFTY 5m | E2B_FVG_CAP15R | 2 | 50.0 | 4.0 | 2,231.8 | 2,216.2 | 299.67 | 7.4 | 0.0/0.00 | 0.0 |
| SENSEX 1m | BASELINE | 14 | 42.9 | 5.14 | 2,679.1 | 2,590.8 | 3.29 | 785.2 | -13.1/0.99 |  |
| SENSEX 1m | E1_FVG_CLOSE | 14 | 21.4 | 47.36 | 35,803.6 | 35,694.1 | 11.17 | 1,726.3 | -3,510.9/0.00 | 33,103.3 |
| SENSEX 1m | E2_PARTIAL_FVG | 14 | 28.6 | 47.36 | 19,231.9 | 19,133.0 | 17.71 | 785.2 | -1,116.0/0.03 | 16,542.2 |
| SENSEX 1m | E3_FVG_TRAIL | 14 | 64.3 | 24.21 | 10,413.7 | 10,320.5 | 9.42 | 763.8 | -590.0/0.52 | 7,729.6 |
| SENSEX 1m | E2B_FVG_CAP15R | 14 | 42.9 | 4.93 | 2,339.6 | 2,251.6 | 2.99 | 785.2 | -352.4/0.69 | -339.3 |
| SENSEX 5m | BASELINE | 1 | 100.0 | 6.0 | 1,971.5 | 1,963.8 | ∞ | 0.0 | 0.0/0.00 |  |
| SENSEX 5m | E1_FVG_CLOSE | 1 | 100.0 | 57.0 | 16,998.1 | 16,980.8 | ∞ | 0.0 | 0.0/0.00 | 15,017.0 |
| SENSEX 5m | E2_PARTIAL_FVG | 1 | 100.0 | 57.0 | 8,991.9 | 8,979.7 | ∞ | 0.0 | 0.0/0.00 | 7,015.9 |
| SENSEX 5m | E3_FVG_TRAIL | 1 | 100.0 | 57.0 | 8,991.9 | 8,979.7 | ∞ | 0.0 | 0.0/0.00 | 7,015.9 |
| SENSEX 5m | E2B_FVG_CAP15R | 1 | 100.0 | 6.0 | 1,971.5 | 1,963.8 | ∞ | 0.0 | 0.0/0.00 | 0.0 |

### Per-signal detail (30 Dec, IST breakout time; ₹ net of costs)

## TODAY PER-SIGNAL (30 Dec 2026, live Upstox 1m)

| Breakout IST | Sym/TF | Kind/Tier | Entry | FVG edge | Recorded live ₹ | Causal base ₹ | E1 ₹ | E2 ₹ | E3 ₹ | E2 reason |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| 09:48 AM | NIFTY 1m | M GOLD | 25,467.30 | 25,479.70 | -7.5 | -7.5 | -573.6 | -7.5 | 275.5 | STOP |
| 09:48 AM | SENSEX 1m | M GOLD | 82,865.01 | 82,912.80 | 1,039.7 | 1,039.7 | 18,671.0 | 9,593.9 | 255.4 | EOD_LASTBAR |
| 09:50 AM | NIFTY 1m | M GOLD | 25,456.25 | 25,479.70 | -510.7 | -259.5 | -510.7 | -259.5 | -336.6 | STOP |
| 09:50 AM | SENSEX 1m | M GOLD | 82,831.11 | 82,856.75 | -478.6 | -242.7 | -478.6 | -242.7 | -288.6 | STOP |
| 09:52 AM | NIFTY 1m | M PLATINUM | 25,451.65 | - | -683.8 | -346.2 | -683.8 | -346.2 | -367.9 | STOP |
| 09:52 AM | SENSEX 1m | M PLATINUM | 82,806.56 | 82,828.17 | -583.5 | -295.4 | -583.5 | -295.4 | -315.8 | STOP |
| 10:10 AM | NIFTY 1m | W STANDARD | 25,454.85 | 25,451.55 | -350.0 | -177.8 | -350.0 | -177.8 | -271.9 | STOP |
| 10:10 AM | SENSEX 1m | W STANDARD | 82,823.89 | - | -5.8 | -5.8 | -187.5 | -5.8 | 85.1 | STOP |
| 10:11 AM | SENSEX 1m | W STANDARD | 82,836.59 | - | -476.8 | -241.4 | -476.8 | -241.4 | -244.5 | STOP |
| 10:12 AM | NIFTY 1m | M PLATINUM | 25,441.30 | 25,452.05 | 903.6 | 903.5 | 18,257.5 | 9,353.2 | 221.5 | EOD_LASTBAR |
| 10:12 AM | SENSEX 1m | M PLATINUM | 82,789.32 | 82,817.15 | 775.6 | 775.6 | 17,612.6 | 8,998.8 | 8,998.8 | EOD_LASTBAR |
| 10:13 AM | NIFTY 1m | M GOLD | 25,437.90 | 25,452.05 | 1,019.3 | 1,019.3 | 18,102.7 | 9,304.6 | 250.2 | EOD_LASTBAR |
| 10:15 AM | NIFTY 5m | M STANDARD | 25,428.05 | - | 2,223.6 | 2,223.6 | 17,654.1 | 9,381.3 | 9,381.3 | EOD_LASTBAR |
| 10:15 AM | SENSEX 5m | M STANDARD | 82,744.23 | - | 1,963.8 | 1,963.8 | 16,980.8 | 8,979.7 | 8,979.7 | EOD_LASTBAR |
| 11:27 AM | NIFTY 1m | M STANDARD | 25,253.70 | 25,260.20 | -8.4 | -8.4 | -364.2 | -8.4 | 169.5 | STOP |
| 11:27 AM | SENSEX 1m | M PLATINUM | 82,186.69 | 82,204.53 | -5.5 | -5.5 | -299.0 | -5.5 | 141.2 | STOP |
| 11:36 AM | NIFTY 1m | M STANDARD | 25,247.60 | 25,250.65 | -5.4 | -5.4 | -294.1 | -5.4 | 139.0 | STOP |
| 11:40 AM | NIFTY 5m | W STANDARD | 25,281.70 | 25,260.70 | -7.4 | -7.4 | -722.4 | -7.4 | 350.1 | STOP |
| 11:45 AM | NIFTY 1m | W GOLD | 25,274.15 | 25,261.10 | -289.9 | -148.4 | -289.9 | -148.4 | 134.6 | STOP |
| 11:46 AM | SENSEX 1m | W GOLD | 82,263.46 | 82,239.04 | 500.2 | 500.2 | -260.0 | -6.6 | 120.1 | STOP |
| 11:48 AM | NIFTY 1m | W PLATINUM | 25,292.85 | 25,280.45 | -401.5 | -204.8 | -401.5 | -204.8 | -256.2 | STOP |
| 12:27 PM | NIFTY 1m | W GOLD | 25,203.30 | 25,194.10 | -335.1 | -170.3 | -335.1 | -170.3 | -235.2 | STOP |
| 12:33 PM | NIFTY 1m | M PLATINUM | 25,186.95 | 25,197.25 | 687.3 | 687.3 | 6,691.8 | 3,516.2 | 3,516.2 | EOD_LASTBAR |
| 12:56 PM | NIFTY 1m | W PLATINUM | 25,165.75 | - | -338.2 | -172.2 | -338.2 | -172.2 | -222.0 | STOP |
| 12:56 PM | SENSEX 1m | W STANDARD | 81,922.29 | 81,907.43 | -336.1 | -170.9 | -336.1 | -170.9 | -170.2 | STOP |
| 01:02 PM | NIFTY 1m | M STANDARD | 25,147.35 | - | -435.1 | -220.2 | -435.1 | -220.2 | -239.9 | STOP |
| 01:06 PM | NIFTY 1m | M APEX | 25,129.15 | 25,147.25 | -386.3 | -196.5 | -386.3 | -196.5 | -257.8 | STOP |
| 01:43 PM | SENSEX 1m | M STANDARD | 81,589.56 | - | -322.4 | -163.9 | -322.4 | -163.9 | -207.2 | STOP |
| 01:50 PM | NIFTY 1m | W PLATINUM | 25,083.45 | 25,075.00 | -428.1 | -217.8 | -428.1 | -217.8 | -251.6 | STOP |
| 01:50 PM | SENSEX 1m | W PLATINUM | 81,647.96 | 81,617.65 | -6.2 | -6.2 | -309.2 | -6.2 | 145.3 | STOP |
| 01:51 PM | NIFTY 1m | W GOLD | 25,089.40 | 25,079.60 | -500.1 | -254.0 | -500.1 | -254.0 | -248.8 | STOP |
| 01:54 PM | NIFTY 1m | M GOLD | 25,061.35 | 25,071.70 | -425.0 | -216.4 | -425.0 | -216.4 | -254.5 | STOP |
| 01:58 PM | SENSEX 1m | W APEX | 81,663.12 | 81,601.32 | 250.3 | 250.3 | -135.0 | -6.5 | 57.7 | STOP |
| 02:21 PM | NIFTY 1m | W PLATINUM | 25,110.00 | 25,099.75 | -5.9 | -5.9 | -489.0 | -5.9 | 235.7 | STOP |
| 02:39 PM | NIFTY 1m | M STANDARD | 25,106.80 | - | -394.7 | -201.4 | -394.7 | -201.4 | 185.1 | STOP |
| 02:39 PM | SENSEX 1m | M GOLD | 81,739.35 | 81,764.51 | 788.6 | 788.6 | 2,921.4 | 1,656.2 | 1,656.2 | EOD_LASTBAR |
| 02:45 PM | SENSEX 1m | M STANDARD | 81,722.76 | 81,729.72 | None | 368.1 | -123.0 | 28.8 | 86.9 | FVG_CLOSE_EXIT |
| 02:51 PM | NIFTY 1m | M STANDARD | 25,089.05 | - | -435.6 | -220.8 | -435.6 | -220.8 | -270.1 | STOP |

Honest reading of today: E1/E2 beat the bracket purely because **6 morning short signals (09:48–10:15 IST)** each gained **₹16,994.60–₹18,684.90** by running to the 3:05 PM last bar without FVG invalidation (top 3 = **52.4%** of E1's net; top 6 > 100%); the remaining 32 signals net roughly **−₹2,350**. On individual Indian frames ex-top-3 is **negative on 4/4 for E1, 3/4 for E2 and 4/4 for E3**. The full 38-signal aggregate ex-top-3 stays positive only because those 6 trend-day winners exceed all other losses combined — a single one-way downtrend, not a repeatable exit rule.

## Historical chronological TRAIN/TEST (70/30, costs deducted)

TRAIN/TEST split per symbol/TF by entry timestamp; `TRAIN n/net/PF` is first 70%, all other columns are TEST30 (last 30%). INR frames in ₹ (ITM option proxy), US futures in USD (net of NQ $4 / MNQ $2 / MGC $6 round-turn).

## HISTORICAL TEST30

| Frame | Rule | TRAIN n/net/PF | TEST n | WR% | Hold | Gross | Net | PF | MaxDD | ExTop3 net/PF | +periods | 2xFee net | ΔNet | ΔDD | Verdict |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| NIFTY 1m | BASELINE | 897/132,170.5/2.55 | 385 | 26.0 | 4.46 | 34,998.0 | 32,259.8 | 1.87 | 2,183.5 | 28,054.1/1.75 | 16/19 day (84.2%) | 29,521.8 |  |  | BASELINE |
| NIFTY 1m | E1_FVG_CLOSE | 897/241,138.0/1.79 | 385 | 10.1 | 26.24 | 69,028.0 | 66,268.1 | 1.53 | 20,198.6 | 27,775.7/1.22 | 9/19 day (47.4%) | 63,508.2 | 34,008.3 | 18,015.1 | REJECT |
| NIFTY 1m | E2_PARTIAL_FVG | 897/213,138.8/3.51 | 385 | 13.8 | 26.24 | 69,255.0 | 66,494.8 | 2.80 | 3,871.8 | 46,656.2/2.26 | 14/19 day (73.7%) | 63,734.8 | 34,235.0 | 1,688.3 | REJECT |
| NIFTY 1m | E3_FVG_TRAIL | 897/153,360.1/2.70 | 385 | 54.8 | 17.53 | 56,157.4 | 53,405.7 | 2.31 | 3,653.8 | 36,434.9/1.89 | 17/19 day (89.5%) | 50,654.1 | 21,145.8 | 1,470.2 | REJECT |
| NIFTY 1m | E2B_FVG_CAP15R | 897/129,509.3/2.54 | 385 | 27.3 | 4.42 | 35,520.1 | 32,781.6 | 1.89 | 2,183.5 | 28,575.8/1.78 | 16/19 day (84.2%) | 30,043.2 | 521.8 | 0.0 | SENSITIVITY |
| NIFTY 5m | BASELINE | 168/62,296.2/2.78 | 73 | 32.9 | 4.84 | 17,076.1 | 16,536.5 | 2.05 | 3,525.2 | 9,420.9/1.60 | 15/19 day (78.9%) | 15,997.0 |  |  | BASELINE |
| NIFTY 5m | E1_FVG_CLOSE | 168/91,322.6/1.83 | 73 | 27.4 | 9.55 | 28,521.7 | 27,974.8 | 1.69 | 11,038.1 | -1,641.7/0.96 | 8/19 day (42.1%) | 27,427.8 | 11,438.3 | 7,513.0 | REJECT |
| NIFTY 5m | E2_PARTIAL_FVG | 168/86,291.2/3.49 | 73 | 32.9 | 9.55 | 28,601.3 | 28,054.2 | 2.81 | 3,748.8 | 11,582.2/1.75 | 13/19 day (68.4%) | 27,507.3 | 11,517.8 | 223.6 | REJECT |
| NIFTY 5m | E3_FVG_TRAIL | 168/75,751.4/2.93 | 73 | 53.4 | 8.38 | 25,972.0 | 25,426.7 | 2.34 | 4,208.9 | 8,954.7/1.47 | 12/19 day (63.2%) | 24,881.4 | 8,890.3 | 683.7 | REJECT |
| NIFTY 5m | E2B_FVG_CAP15R | 168/59,504.8/2.72 | 73 | 34.2 | 4.84 | 17,388.4 | 16,848.5 | 2.09 | 3,525.2 | 9,732.9/1.63 | 15/19 day (78.9%) | 16,308.8 | 312.0 | 0.0 | SENSITIVITY |
| SENSEX 1m | BASELINE | 779/106,975.5/2.71 | 335 | 26.0 | 4.07 | 30,257.3 | 28,101.6 | 1.91 | 4,539.9 | 23,183.2/1.75 | 15/19 day (78.9%) | 25,945.7 |  |  | BASELINE |
| SENSEX 1m | E1_FVG_CLOSE | 779/176,544.0/1.76 | 335 | 6.3 | 22.58 | -384.3 | -2,520.5 | 0.98 | 44,087.9 | -36,577.2/0.65 | 8/19 day (42.1%) | -4,656.7 | -30,622.2 | 39,548.0 | REJECT |
| SENSEX 1m | E2_PARTIAL_FVG | 779/160,448.4/3.55 | 335 | 12.8 | 22.58 | 27,605.2 | 25,451.1 | 1.82 | 8,040.2 | 7,863.8/1.25 | 10/19 day (52.6%) | 23,296.9 | -2,650.5 | 3,500.3 | REJECT |
| SENSEX 1m | E3_FVG_TRAIL | 779/152,337.5/3.25 | 335 | 54.3 | 16.36 | 34,281.0 | 32,122.7 | 1.96 | 4,707.6 | 17,714.1/1.53 | 13/19 day (68.4%) | 29,964.2 | 4,021.0 | 167.7 | REJECT |
| SENSEX 1m | E2B_FVG_CAP15R | 779/105,762.4/2.70 | 335 | 29.3 | 3.87 | 27,948.7 | 25,794.4 | 1.85 | 4,545.4 | 20,876.0/1.69 | 15/19 day (78.9%) | 23,640.0 | -2,307.2 | 5.5 | SENSITIVITY |
| SENSEX 5m | BASELINE | 156/59,173.5/2.86 | 68 | 32.4 | 4.25 | 17,976.4 | 17,522.9 | 2.10 | 2,128.8 | 9,658.1/1.61 | 11/19 day (57.9%) | 17,069.4 |  |  | BASELINE |
| SENSEX 5m | E1_FVG_CLOSE | 156/75,480.5/1.75 | 68 | 25.0 | 10.85 | 31,470.5 | 31,008.3 | 1.78 | 8,032.4 | -1,125.8/0.97 | 9/19 day (47.4%) | 30,546.1 | 13,485.4 | 5,903.6 | REJECT |
| SENSEX 5m | E2_PARTIAL_FVG | 156/73,998.8/3.36 | 68 | 26.5 | 10.85 | 28,338.3 | 27,878.1 | 2.75 | 2,716.5 | 10,044.4/1.63 | 11/19 day (57.9%) | 27,418.0 | 10,355.2 | 587.7 | REJECT |
| SENSEX 5m | E3_FVG_TRAIL | 156/59,872.7/2.68 | 68 | 48.5 | 8.24 | 24,080.8 | 23,623.4 | 2.21 | 2,909.5 | 5,908.1/1.30 | 12/19 day (63.2%) | 23,166.0 | 6,100.5 | 780.7 | REJECT |
| SENSEX 5m | E2B_FVG_CAP15R | 156/55,787.6/2.78 | 68 | 32.4 | 4.25 | 17,976.4 | 17,522.9 | 2.10 | 2,128.8 | 9,658.1/1.61 | 11/19 day (57.9%) | 17,069.4 | 0.0 | 0.0 | SENSITIVITY |
| NIFTY 1h | BASELINE | 25/19,890.7/4.17 | 11 | 63.6 | 1.64 | 20,256.6 | 20,166.2 | 5.62 | 1,996.8 | 3,238.6/1.74 | 6/9 week (66.7%) | 20,075.9 |  |  | BASELINE |
| NIFTY 1h | E1_FVG_CLOSE | 25/18,474.7/2.13 | 11 | 63.6 | 1.91 | 24,558.6 | 24,465.5 | 3.81 | 3,985.5 | 475.1/1.05 | 6/9 week (66.7%) | 24,372.5 | 4,299.3 | 1,988.8 | REJECT |
| NIFTY 1h | E2_PARTIAL_FVG | 25/19,905.5/4.17 | 11 | 63.6 | 1.91 | 20,873.7 | 20,782.9 | 5.76 | 1,996.8 | 3,238.6/1.74 | 6/9 week (66.7%) | 20,692.2 | 616.7 | 0.0 | REJECT |
| NIFTY 1h | E3_FVG_TRAIL | 25/13,897.0/2.64 | 11 | 63.6 | 1.91 | 18,411.4 | 18,322.2 | 4.19 | 2,533.0 | 777.9/1.14 | 6/9 week (66.7%) | 18,233.1 | -1,844.0 | 536.2 | REJECT |
| NIFTY 1h | E2B_FVG_CAP15R | 25/19,890.7/4.17 | 11 | 63.6 | 1.64 | 20,256.6 | 20,166.2 | 5.62 | 1,996.8 | 3,238.6/1.74 | 6/9 week (66.7%) | 20,075.9 | 0.0 | 0.0 | SENSITIVITY |
| SENSEX 1h | BASELINE | 26/16,438.0/2.96 | 12 | 50.0 | 1.5 | 17,942.7 | 17,860.7 | 4.26 | 2,589.1 | 2,627.1/1.48 | 4/8 week (50.0%) | 17,778.7 |  |  | BASELINE |
| SENSEX 1h | E1_FVG_CLOSE | 26/12,072.5/1.72 | 12 | 50.0 | 1.92 | 13,793.4 | 13,714.1 | 1.92 | 8,147.4 | -6,924.0/0.53 | 4/8 week (50.0%) | 13,634.8 | -4,146.6 | 5,558.3 | REJECT |
| SENSEX 1h | E2_PARTIAL_FVG | 26/16,648.8/2.99 | 12 | 50.0 | 1.92 | 18,728.5 | 18,646.0 | 4.41 | 2,589.1 | 2,368.3/1.43 | 4/8 week (50.0%) | 18,563.4 | 785.3 | 0.0 | REJECT |
| SENSEX 1h | E3_FVG_TRAIL | 26/13,495.7/2.29 | 12 | 66.7 | 1.75 | 13,374.3 | 13,295.2 | 2.46 | 4,934.5 | -2,982.5/0.67 | 4/8 week (50.0%) | 13,216.2 | -4,565.5 | 2,345.4 | REJECT |
| SENSEX 1h | E2B_FVG_CAP15R | 26/16,438.0/2.96 | 12 | 50.0 | 1.5 | 17,942.7 | 17,860.7 | 4.26 | 2,589.1 | 2,627.1/1.48 | 4/8 week (50.0%) | 17,778.7 | 0.0 | 0.0 | SENSITIVITY |
| NQ 1h | BASELINE | 163/59,488.0/2.13 | 71 | 28.2 | 2.89 | 32,096.2 | 31,812.2 | 2.02 | 7,136.8 | 16,909.2/1.54 | 11/16 week (68.8%) | 31,528.2 |  |  | BASELINE |
| NQ 1h | E1_FVG_CLOSE | 163/5,725.5/1.03 | 71 | 21.1 | 6.08 | 41,700.0 | 41,416.0 | 1.48 | 36,762.0 | -8,952.0/0.90 | 6/16 week (37.5%) | 41,132.0 | 9,603.8 | 29,625.2 | REJECT |
| NQ 1h | E2_PARTIAL_FVG | 163/53,761.8/2.04 | 71 | 21.1 | 6.08 | 46,398.8 | 46,114.8 | 2.53 | 11,319.2 | 18,010.5/1.60 | 7/16 week (43.8%) | 45,830.8 | 14,302.5 | 4,182.5 | REJECT |
| NQ 1h | E3_FVG_TRAIL | 163/75,376.1/2.27 | 71 | 63.4 | 5.94 | 69,368.1 | 69,084.1 | 3.33 | 4,086.0 | 37,579.9/2.27 | 14/16 week (87.5%) | 68,800.1 | 37,271.9 | -3,050.7 | KEEP |
| NQ 1h | E2B_FVG_CAP15R | 163/57,851.8/2.12 | 71 | 28.2 | 2.83 | 33,257.5 | 32,973.5 | 2.09 | 7,136.8 | 18,070.5/1.60 | 12/16 week (75.0%) | 32,689.5 | 1,161.2 | 0.0 | SENSITIVITY |
| MNQ 1h | BASELINE | 170/5,292.9/1.92 | 74 | 25.7 | 2.47 | 2,539.3 | 2,391.3 | 1.65 | 726.5 | 897.8/1.25 | 11/16 week (68.8%) | 2,243.3 |  |  | BASELINE |
| MNQ 1h | E1_FVG_CLOSE | 170/330.0/1.02 | 74 | 18.9 | 5.42 | 1,471.8 | 1,323.8 | 1.14 | 3,695.5 | -3,703.8/0.61 | 5/16 week (31.2%) | 1,175.8 | -1,067.6 | 2,969.0 | REJECT |
| MNQ 1h | E2_PARTIAL_FVG | 170/5,041.0/1.88 | 74 | 18.9 | 5.42 | 3,133.9 | 2,985.9 | 1.84 | 922.2 | 181.6/1.05 | 7/16 week (43.8%) | 2,837.9 | 594.6 | 195.8 | REJECT |
| MNQ 1h | E3_FVG_TRAIL | 170/5,707.0/1.85 | 74 | 62.2 | 6.82 | 8,157.1 | 8,009.1 | 3.44 | 550.9 | 4,863.1/2.48 | 15/16 week (93.8%) | 7,861.1 | 5,617.8 | -175.6 | KEEP |
| MNQ 1h | E2B_FVG_CAP15R | 170/5,100.1/1.89 | 74 | 25.7 | 2.42 | 2,656.1 | 2,508.1 | 1.71 | 726.5 | 1,014.5/1.29 | 12/16 week (75.0%) | 2,360.1 | 116.8 | 0.0 | SENSITIVITY |
| MGC 1h | BASELINE | 184/-369.3/0.76 | 80 | 25.0 | 3.11 | 245.0 | -235.0 | 0.58 | 315.1 | -315.4/0.43 | 7/18 week (38.9%) | -715.0 |  |  | BASELINE |
| MGC 1h | E1_FVG_CLOSE | 184/-863.5/0.72 | 80 | 22.5 | 6.54 | 383.1 | -96.9 | 0.91 | 581.1 | -467.2/0.55 | 6/18 week (33.3%) | -576.9 | 138.1 | 266.0 | REJECT |
| MGC 1h | E2_PARTIAL_FVG | 184/-312.7/0.81 | 80 | 22.5 | 6.54 | 437.9 | -42.1 | 0.93 | 300.5 | -233.1/0.59 | 6/18 week (33.3%) | -522.1 | 192.9 | -14.6 | REJECT |
| MGC 1h | E3_FVG_TRAIL | 184/-210.7/0.84 | 80 | 32.5 | 5.35 | 425.3 | -54.7 | 0.89 | 258.2 | -221.7/0.54 | 7/18 week (38.9%) | -534.7 | 180.3 | -56.9 | REJECT |
| MGC 1h | E2B_FVG_CAP15R | 184/-356.0/0.76 | 80 | 25.0 | 3.11 | 252.9 | -227.1 | 0.59 | 307.9 | -307.4/0.44 | 7/18 week (38.9%) | -707.0 | 8.0 | -7.2 | SENSITIVITY |

### Anti-overfit gate matrix (PRIMARY rules, TEST30)

## GATES (PRIMARY RULES, HISTORICAL TEST30)

| Frame | Rule | n>=20 | Net/PF>0 | +periods>=70% | ExTop3>0 | 2xFees>0 | LowerDD | BeatsBase | VERDICT |
|---|---|---|---|---|---|---|---|---|---|
| NIFTY 1m | E1_FVG_CLOSE | Y | Y | N | Y | Y | N | Y | REJECT |
| NIFTY 1m | E2_PARTIAL_FVG | Y | Y | Y | Y | Y | N | Y | REJECT |
| NIFTY 1m | E3_FVG_TRAIL | Y | Y | Y | Y | Y | N | Y | REJECT |
| NIFTY 5m | E1_FVG_CLOSE | Y | Y | N | N | Y | N | Y | REJECT |
| NIFTY 5m | E2_PARTIAL_FVG | Y | Y | N | Y | Y | N | Y | REJECT |
| NIFTY 5m | E3_FVG_TRAIL | Y | Y | N | Y | Y | N | Y | REJECT |
| SENSEX 1m | E1_FVG_CLOSE | Y | N | N | N | N | N | N | REJECT |
| SENSEX 1m | E2_PARTIAL_FVG | Y | Y | N | Y | Y | N | N | REJECT |
| SENSEX 1m | E3_FVG_TRAIL | Y | Y | N | Y | Y | N | Y | REJECT |
| SENSEX 5m | E1_FVG_CLOSE | Y | Y | N | N | Y | N | Y | REJECT |
| SENSEX 5m | E2_PARTIAL_FVG | Y | Y | N | Y | Y | N | Y | REJECT |
| SENSEX 5m | E3_FVG_TRAIL | Y | Y | N | Y | Y | N | Y | REJECT |
| NIFTY 1h | E1_FVG_CLOSE | N | Y | N | Y | Y | N | Y | REJECT |
| NIFTY 1h | E2_PARTIAL_FVG | N | Y | N | Y | Y | N | Y | REJECT |
| NIFTY 1h | E3_FVG_TRAIL | N | Y | N | Y | Y | N | N | REJECT |
| SENSEX 1h | E1_FVG_CLOSE | N | Y | N | N | Y | N | N | REJECT |
| SENSEX 1h | E2_PARTIAL_FVG | N | Y | N | Y | Y | N | Y | REJECT |
| SENSEX 1h | E3_FVG_TRAIL | N | Y | N | N | Y | N | N | REJECT |
| NQ 1h | E1_FVG_CLOSE | Y | Y | N | N | Y | N | Y | REJECT |
| NQ 1h | E2_PARTIAL_FVG | Y | Y | N | Y | Y | N | Y | REJECT |
| NQ 1h | E3_FVG_TRAIL | Y | Y | Y | Y | Y | Y | Y | KEEP |
| MNQ 1h | E1_FVG_CLOSE | Y | Y | N | N | Y | N | N | REJECT |
| MNQ 1h | E2_PARTIAL_FVG | Y | Y | N | Y | Y | N | Y | REJECT |
| MNQ 1h | E3_FVG_TRAIL | Y | Y | Y | Y | Y | Y | Y | KEEP |
| MGC 1h | E1_FVG_CLOSE | Y | N | N | N | N | N | N | REJECT |
| MGC 1h | E2_PARTIAL_FVG | Y | N | N | N | N | Y | N | REJECT |
| MGC 1h | E3_FVG_TRAIL | Y | N | N | N | N | Y | N | REJECT |

Alternate split check on the only two KEEPs (`E3_FVG_TRAIL`): NQ 1h 40/60 TEST net **$69,082.18** and 60/40 TEST net **$98,813.46** (baseline $32,826.50 / $67,484.75); MNQ 1h **$8,457.95** and **$10,310.65** (baseline $2,885.03 / $5,347.28). Both pass, but see the ablation below.

## Attribution ablation: does the FVG exit itself add anything?

`E3_NO_FVG_ABLATION` is byte-for-byte `E3_FVG_TRAIL` with the FVG-invalidation exit disabled (same 1×ATR stop, 0.5R partial, breakeven trail, EOD/max-hold caps). Positive contribution = FVG exit helps.

| Frame | E3 no-FVG TEST net | E3 with-FVG TEST net | FVG contribution (E3 − ablation) | Ablation passes intrinsic gates |
|---|---:|---:|---:|---|
| NIFTY 1m | ₹54,278.14 | ₹53,405.66 | -₹872.48 | YES |
| NIFTY 5m | ₹24,810.69 | ₹25,426.72 | ₹616.03 | NO |
| SENSEX 1m | ₹32,300.83 | ₹32,122.66 | -₹178.17 | NO |
| SENSEX 5m | ₹23,425.35 | ₹23,623.37 | ₹198.02 | NO |
| NIFTY 1h | ₹18,322.24 | ₹18,322.24 | ₹0.00 | NO |
| SENSEX 1h | ₹13,295.23 | ₹13,295.23 | ₹0.00 | NO |
| NQ 1h | $71,960.55 | $69,084.13 | -$2,876.42 | YES |
| MNQ 1h | $8,294.74 | $8,009.10 | -$285.64 | YES |
| MGC 1h | -$55.53 | -$54.73 | $0.80 | NO |

The FVG close-exit **hurts on NQ 1h (−$2,876.42) and MNQ 1h (−$285.64)** — the only two frames where E3 passed — and is zero or negative on 6/9 historical frames. The apparent E3 edge is a **wide initial ATR stop + 0.5R bank + breakeven trail**, not the user's "below FVG" hypothesis.

## Limitations stated honestly

- Only **one independent market family** (NQ/MNQ = same Nasdaq-100) shows a KEEP for E3, and its edge does not come from FVGs. No Indian frame passes any primary FVG rule.
- INR P&L uses the same ITM delta-0.70 lot proxy as the live monitor, not actual option premiums or bid/ask; USD futures use explicit round-turn fees with MGC multiplier 1.0 (prior MGC research parity).
- E1/E2 with no fixed target allow long holds to EOD; their higher headline net on trend days comes from a few large winners and higher drawdowns, failing the lower-DD gate on all 4 Indian frames (E1 also fails top-3-exclusion on 6/9 historical frames).
- `classify_signal` in `live_nifty_sensex.py` currently evaluates stops/targets from the breakout bar rather than `breakout+1` open; this is reported as the recorded live baseline discrepancy, not copied into the causal simulation.
