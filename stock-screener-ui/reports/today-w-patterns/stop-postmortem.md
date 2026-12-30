# Stop-out post-mortem — 30 Dec 2026 W/M signals (NIFTY / SENSEX)

**Snapshot:** 30 Dec 2026, 04:19 PM IST · 41 signals (12 `0.5R + 1.5R` winners, 19 `STOP`, 10 `0.5R banked, STOP`) · advisory research only; no orders, no DB writes, no simulated premium delta.

## Cost basis — read this first

- **No historical intraday option premiums are available locally.** Every bucket below is therefore ranked primarily in **index points** and **stop distance / Wilder ATR(14)** (and R = 0.5 × depth for the stop, 1R = depth for the target, matching `live_nifty_sensex.py`). No `Δ0.70` (or any other assumed delta / synthetic premium) is used to state ₹ P&L for the 29 non-winners.
- **Real order-book coverage:** Upstox GET-only `GET /v2/option/chain` LTP/bid/ask/delta/IV/OI exist only for **30 Dec 2026, 02:47:26 PM IST → 30 Dec 2026, 03:35:28 PM IST** (17 samples: 15 regular-session ≤ 03:30 PM IST, 2 post-close). Of the 29 non-winners: **27** fall outside that window or have no mapped strike in the probe; **1** has only a pre-entry chain sample (transaction cost scale only, **no P&L**); **1** has real entry + exit chain samples (nearest samples ≤ 33 s before each bar; no interpolation). Real ₹ costs use `backtest.costs.calculate_trading_costs` on the **actual** premium, with option buying modeled as **ask in / bid out**.
- **Bar data:** 30 Dec 1m bars via cached Upstox-equivalent 1m pickle (matches the next-bar-open `spot` of all 36 `1m` signals to ±0.02 pts); 30 Dec 5m bars from `live_data/{NIFTY,SENSEX}.json` (matches all 5 `5m` entry opens exactly). Bar scan starts at the entry bar and ends at 03:25 PM IST or last bar; the latest 1m forward paths have only 2–10 bars after the stop.

## Verdict

**The stop geometry — not an exotic microstructure event — is the primary defect; no simple avoidance filter survives out-of-sample.** Median stop distance across the 29 non-winners was **0.765 × 1m ATR(14)** (range 0.309–1.014), i.e. inside one normal 1m bar. Gross index-point cost of the 29 non-winners is **-282.73 pts** (19 full stops contributed all of it; 10 `0.5R banked, STOP` netted 0 gross pts and paid two legs of real transaction costs).
- **Literal bounce / noise definition:** 11/29 reversed to ≥0.5R within 5 bars after the stop and 15/29 to ≥1R within 10 bars (16/29 in either window; -170.11 pts). But first-passage ordering shows **13 of those 16** made a ≥1R adverse excursion *before* that recovery, so a wider stop would mostly have been hit too. Only **3/29** are noise stops that a wider stop would have saved (-8.50 pts); **25/29** are genuine adverse continuations (-268.00 pts) and **1/29** is stop-first ambiguity (-6.22 pts).
- **Pre-entry overlays:** 5/29 entered >0.5 ATR past the neckline (-40.62 pts, 126.05 pts of stop distance); 3/29 had no aligned second-leg FVG ≥0.25 ATR (-41.01 pts); 21/29 had an opposing FVG within 0.5 ATR of entry (-225.85 pts).
- **Where avoidable loss concentrated:** morning 09:30–11:00 IST (8 signals, -142.03 pts, mean stop 0.636 ATR), STANDARD grade (13 signals, −114.90 pts), SENSEX shorts (M: 5 signals, −97.56 pts), and the widest stop/ATR quartile Q4 > 0.814 (7 signals, −104.62 pts). No single bucket is a clean causal exclusion rule.

## 1. Causal classification of every non-winner

Definitions (all times IST, 30 Dec 2026):
- `stop-first ambiguity`: the stop bar also touched 0.5R / 1R / 1.5R (`classify_signal` checks the stop first).
- `noise stop` (literal flags): after the stop bar, price reached ≥0.5R from entry within 5 bars and/or ≥1R within 10 bars.
- `genuine reversal` (literal flag): within 10 bars after the stop, adverse excursion ≥1R (=depth) from entry, i.e. ≥0.5R beyond the stop.
- `extended entry`: direction-adjusted entry − neckline > 0.5 × ATR(14) at the entry bar.
- `no aligned FVG / opposing FVG`: no aligned 3-candle FVG ≥0.25 ATR on the second leg (pivot→breakout, confirmed by entry) and none near entry; or an opposing FVG zone within 0.5 ATR on the adverse side.

Primary class is mutually exclusive by **first passage** after the stop bar: stop-first ambiguity takes priority; else a 0.5R recovery within 5 bars or 1R within 10 bars *before* 1R adverse → noise stop; 1R adverse at or before any 0.5R recovery → genuine reversal; remaining → stopped, no follow-through. R = depth (1R = target, 0.5R = stop distance); `f05 / f10 / a10` are bars after the stop bar to the first 0.5R favorable / 1R favorable / 1R adverse touch.

| Breakout (IST) | Sym TF | W/M·Tier | Outcome | Entry | Stop | Stop pts | Stop/ATR | Ext/ATR | Aligned FVG | Ext/NoFVG/Opp | Stop bar | f05/f10/a10 (bars) | Fav5/Fav10/Adv10 (R) | Primary causal class | Gross pts | ₹ real order book |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 09:48 AM | NIFTY 1m | M·GOLD | banked→STOP | 25,467.30 | 25,479.75 | 12.45 | 0.644 | +0.212 | 0.234 | -/-/Y | 09:51 AM | 0/0/3 | 1.26/1.85/1.25 | noise stop | 0.00 | n/a — no premium |
| 09:50 AM | NIFTY 1m | M·GOLD | STOP | 25,456.25 | 25,467.30 | 11.05 | 0.557 | +0.323 | 0.243 | -/Y/Y | 09:51 AM | 7/7/0 | 0.42/1.08/2.41 | genuine reversal | -11.05 | n/a — no premium |
| 09:50 AM | SENSEX 1m | M·GOLD | STOP | 82,831.11 | 82,864.84 | 33.73 | 0.587 | -0.041 | 0.554 | -/-/Y | 09:51 AM | 0/7/0 | 0.82/1.33/1.96 | genuine reversal | -33.73 | n/a — no premium |
| 09:52 AM | NIFTY 1m | M·PLATINUM | STOP | 25,451.65 | 25,466.50 | 14.85 | 0.765 | +0.018 | 0.000 | -/-/Y | 09:54 AM | 8/9/0 | 0.49/1.07/2.10 | genuine reversal | -14.85 | n/a — no premium |
| 09:52 AM | SENSEX 1m | M·PLATINUM | STOP | 82,806.56 | 82,847.74 | 41.19 | 0.743 | +0.129 | 0.124 | -/-/Y | 09:54 AM | 8/9/0 | 0.49/1.12/2.20 | genuine reversal | -41.19 | n/a — no premium |
| 10:10 AM | NIFTY 1m | W·STANDARD | STOP | 25,454.85 | 25,447.28 | 7.58 | 0.599 | +0.316 | 0.039 | -/-/Y | 10:12 AM | —/—/0 | -1.25/-1.25/5.24 | genuine reversal | -7.58 | n/a — no premium |
| 10:10 AM | SENSEX 1m | W·STANDARD | banked→STOP | 82,823.89 | 82,810.90 | 12.99 | 0.346 | +0.306 | 0.000 | -/-/Y | 10:12 AM | —/—/0 | -2.56/-2.56/9.96 | genuine reversal | 0.00 | n/a — no premium |
| 10:11 AM | SENSEX 1m | W·STANDARD | STOP | 82,836.59 | 82,802.95 | 33.65 | 0.846 | +0.224 | 0.000 | -/-/Y | 10:12 AM | —/—/0 | -1.37/-1.37/4.22 | genuine reversal | -33.65 | n/a — no premium |
| 11:27 AM | SENSEX 1m | M·PLATINUM | banked→STOP | 82,186.69 | 82,207.66 | 20.98 | 0.695 | +0.007 | 0.568 | -/-/Y | 11:39 AM | —/—/0 | -0.71/-0.71/7.49 | genuine reversal | 0.00 | n/a — no premium |
| 11:27 AM | NIFTY 1m | M·STANDARD | banked→STOP | 25,253.70 | 25,261.53 | 7.83 | 0.707 | +0.262 | 0.447 | -/-/Y | 11:31 AM | 4/5/9 | 0.87/1.65/2.54 | noise stop | 0.00 | n/a — no premium |
| 11:36 AM | NIFTY 1m | M·STANDARD | banked→STOP | 25,247.60 | 25,253.95 | 6.35 | 0.620 | +0.317 | 0.168 | -/-/- | 11:39 AM | —/—/0 | -1.21/-1.21/8.14 | genuine reversal | 0.00 | n/a — no premium |
| 11:40 AM | NIFTY 5m | W·STANDARD | banked→STOP | 25,281.70 | 25,265.97 | 15.72 | 0.417 | +0.250 | 0.175 | -/-/Y | 11:55 AM | —/—/0 | 0.04/0.04/8.75 | genuine reversal | 0.00 | n/a — no premium |
| 11:45 AM | NIFTY 1m | W·GOLD | STOP | 25,274.15 | 25,267.92 | 6.22 | 0.604 | +0.495 | 0.613 | -/-/Y | 11:47 AM | 0/0/6 | 4.09/4.09/3.39 | stop-first ambiguity | -6.22 | n/a — no premium |
| 11:48 AM | NIFTY 1m | W·PLATINUM | STOP | 25,292.85 | 25,284.20 | 8.65 | 0.816 | +0.769 | 1.137 | Y/-/Y | 11:51 AM | —/—/0 | -0.97/-0.97/5.74 | genuine reversal | -8.65 | n/a — no premium |
| 12:27 PM | NIFTY 1m | W·GOLD | STOP | 25,203.30 | 25,196.05 | 7.25 | 0.722 | +0.110 | 0.252 | -/-/- | 12:28 PM | 1/—/0 | 0.68/0.68/5.00 | genuine reversal | -7.25 | n/a — no premium |
| 12:56 PM | NIFTY 1m | W·PLATINUM | STOP | 25,165.75 | 25,158.45 | 7.30 | 0.765 | +0.435 | 0.000 | -/Y/Y | 12:57 PM | —/—/0 | -0.23/-0.23/5.77 | genuine reversal | -7.30 | n/a — no premium |
| 12:56 PM | SENSEX 1m | W·STANDARD | STOP | 81,922.29 | 81,898.67 | 23.62 | 1.014 | +0.620 | 0.251 | Y/-/Y | 12:59 PM | —/—/0 | 0.21/0.21/5.41 | genuine reversal | -23.62 | n/a — no premium |
| 01:02 PM | NIFTY 1m | M·STANDARD | STOP | 25,147.35 | 25,156.80 | 9.45 | 0.911 | +0.130 | 0.000 | -/-/- | 01:03 PM | 2/2/0 | 2.51/3.40/1.48 | genuine reversal | -9.45 | n/a — no premium |
| 01:06 PM | NIFTY 1m | M·APEX | STOP | 25,129.15 | 25,137.50 | 8.35 | 0.768 | +1.431 | 1.367 | Y/-/- | 01:10 PM | 2/2/0 | 2.75/2.90/2.05 | genuine reversal | -8.35 | n/a — no premium |
| 01:43 PM | SENSEX 1m | M·STANDARD | STOP | 81,589.56 | 81,612.21 | 22.66 | 0.793 | +0.349 | 0.000 | -/Y/- | 01:44 PM | —/—/0 | -0.40/0.25/4.76 | genuine reversal | -22.66 | n/a — no premium |
| 01:50 PM | NIFTY 1m | W·PLATINUM | STOP | 25,083.45 | 25,074.20 | 9.25 | 0.873 | +0.151 | 0.689 | -/-/Y | 01:53 PM | 5/6/0 | 0.46/2.94/2.40 | genuine reversal | -9.25 | n/a — no premium |
| 01:50 PM | SENSEX 1m | W·PLATINUM | banked→STOP | 81,647.96 | 81,626.30 | 21.66 | 0.734 | +0.205 | 1.036 | -/-/Y | 01:53 PM | 4/5/0 | 0.70/4.19/2.96 | genuine reversal | 0.00 | n/a — no premium |
| 01:51 PM | NIFTY 1m | W·GOLD | STOP | 25,089.40 | 25,078.58 | 10.82 | 1.014 | +0.009 | 0.699 | -/-/Y | 01:53 PM | 6/7/0 | -0.16/1.96/2.60 | genuine reversal | -10.82 | n/a — no premium |
| 01:54 PM | NIFTY 1m | M·GOLD | STOP | 25,061.35 | 25,070.53 | 9.18 | 0.864 | +0.292 | 0.668 | -/-/- | 01:56 PM | —/—/0 | -0.23/-0.23/5.37 | genuine reversal | -9.18 | n/a — no premium |
| 02:21 PM | NIFTY 1m | W·PLATINUM | banked→STOP | 25,110.00 | 25,099.38 | 10.62 | 0.814 | +0.000 | 0.808 | -/-/Y | 02:25 PM | 4/4/0 | 1.41/2.07/1.74 | genuine reversal | 0.00 | n/a — no premium |
| 02:39 PM | NIFTY 1m | M·STANDARD | STOP | 25,106.80 | 25,115.30 | 8.50 | 0.648 | +0.194 | 0.000 | -/-/Y | 02:40 PM | 1/5/— | 0.80/1.83/0.71 | noise stop | -8.50 | n/a — no premium |
| 02:51 PM | NIFTY 1m | M·STANDARD | STOP | 25,089.05 | 25,098.50 | 9.45 | 0.796 | +0.354 | 0.000 | -/-/Y | 02:52 PM | 2/3/0 | 1.81/6.54/1.33 | genuine reversal | -9.45 | cost ₹9.52 only |
| 02:55 PM | NIFTY 5m | M·STANDARD | banked→STOP | 25,074.25 | 25,095.88 | 21.62 | 0.792 | +0.531 | 0.412 | Y/-/- | 03:15 PM | —/—/0 | -1.03/-1.03/3.58 | genuine reversal | 0.00 | ₹172.03 net (real) |
| 02:55 PM | SENSEX 5m | M·STANDARD | banked→STOP | 81,612.31 | 81,676.11 | 63.80 | 0.795 | +0.869 | 0.636 | Y/-/- | 03:15 PM | —/—/0 | -1.92/-1.92/4.31 | genuine reversal | 0.00 | n/a — no premium |

`₹ real order book` is blank/n/a for 27/29 signals: no historical intraday option premiums exist locally; the two covered rows are detailed in §1C. `Ext/NoFVG/Opp` = extended entry / no aligned FVG / opposing FVG flags.

### 1A. Bucket counts and index-point cost (primary classes, sum = 29)

| Primary causal class | Signals | % of 29 | Gross index pts | Mean stop/ATR | Stop-distance pts | ₹ real-premium P&L (covered only) | ₹ real cost only (covered only) |
|---|---|---|---|---|---|---|---|
| genuine reversal | 25 | 86.2% | -268.00 | 0.746 | 441.75 | 172.03 | 9.52 |
| noise stop | 3 | 10.3% | -8.50 | 0.666 | 28.77 | n/a | n/a |
| stop-first ambiguity | 1 | 3.4% | -6.22 | 0.604 | 6.22 | n/a | n/a |
| TOTAL | 29 | 100.0% | -282.73 | 0.733 | 476.75 | 172.03 | 9.52 |

### 1B. Task-1 causal buckets (non-exclusive flags — same signal can appear in several)

| Bucket | Signals | % of 29 | Gross index pts | Stop-distance pts | Mean stop/ATR | ₹ real-premium P&L (covered only) | ₹ real cost only (covered only) |
|---|---|---|---|---|---|---|---|
| noise stop (5-bar >=0.5R) | 11 | 37.9% | -82.95 | 135.50 | 0.721 | n/a | 9.52 |
| noise stop (10-bar >=1R) | 15 | 51.7% | -162.86 | 215.41 | 0.744 | n/a | 9.52 |
| noise stop (union) | 16 | 55.2% | -170.11 | 222.66 | 0.743 | n/a | 9.52 |
| genuine reversal (>=1R adverse) | 28 | 96.6% | -274.23 | 468.25 | 0.736 | 172.03 | 9.52 |
| genuine reversal (strict 1R past stop) | 25 | 86.2% | -255.33 | 436.90 | 0.730 | 172.03 | n/a |
| stop-first ambiguity | 1 | 3.4% | -6.22 | 6.22 | 0.604 | n/a | n/a |
| extended entry (>0.5 ATR) | 5 | 17.2% | -40.62 | 126.05 | 0.837 | 172.03 | n/a |
| no aligned FVG at entry | 3 | 10.3% | -41.01 | 41.01 | 0.705 | n/a | n/a |
| opposing FVG at entry | 21 | 72.4% | -225.85 | 328.10 | 0.714 | n/a | 9.52 |

Note: `genuine reversal (>=1R adverse)` overlaps 14/16 of the literal noise-stop signals because a 10-bar window contains both a bounce and a later ≥1R adverse continuation; the first-passage primary class in §1A resolves that overlap causally.

### 1C. Real order-book ₹ figures (exact coverage: 2 of 29)

| Signal (IST) | Option (lot) | Real chain samples (IST) | LTP entry → exit | Bid/Ask entry → exit | Δ → Δ · IV → IV | Gross ₹ (LTP / bid-ask) | `calculate_trading_costs` ₹ | Net ₹ (LTP / bid-ask) |
|---|---|---|---|---|---|---|---|---|
| 30 Dec 2026, 02:51 PM breakout · NIFTY 1m M STANDARD · STOP (−9.45 pts) | 25100 PE (65) | 02:50:26 PM (only sample; precedes 02:52 PM entry & stop) | ₹138.20 (no exit premium) | bid ₹138.00 / ask ₹138.35 | Δ−0.4678 · IV 12.09% | no P&L — no post-entry chain sample | ₹9.52 (indicative cost scale at observed book) | no P&L |
| 30 Dec 2026, 02:55 PM breakout · NIFTY 5m M STANDARD · 0.5R banked, STOP (0 gross pts) | 25100 PE (65) | 02:59:27 PM (entry 03:00 PM) → 03:14:28 PM (stop 03:15 PM) | ₹142.70 → ₹145.85 | ₹142.90 ask → ₹145.70 bid | Δ−0.4762→−0.5035 · IV 11.83→11.15% | +₹204.75 / +₹182.00 | ₹9.97 / ₹9.97 | +₹194.78 / +₹172.03 |

The 15:00→15:15 NIFTY 5m M example is a direct measured warning against premium proxies: the recorded index bracket was `0.5R banked, STOP` (0 gross index pts), yet the **real** 25100 PE order book rose ₹3.15 LTP (₹2.80 ask→bid) because the stop was an intra-5m-bar wick followed by a reversal; net +₹172.03 bid/ask with real costs. The 02:51 signal has no post-entry chain sample, so only the real round-trip cost scale (₹9.52 on ₹138.35 ask / ₹138.00 bid) is reported — **no P&L is inferred**. Coverage is 3-min sampled (≤33 s before each bar); post-close 03:32/03:35 PM samples are excluded.

## 2. Where the avoidable losses concentrated (index points, no premium proxy)

### 2A. By symbol

| Bucket | Signals | Gross index pts | Mean gross pts | Stop-distance pts | Mean stop/ATR | Noise | Genuine rev | Stop-first | Extended | No aligned FVG | Opp FVG | Real ₹ (covered) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| NIFTY | 20 | -127.90 | -6.40 | 202.50 | 0.735 | 13 | 19 | 1 | 3 | 2 | 14 | 172.03 |
| SENSEX | 9 | -154.83 | -17.20 | 274.25 | 0.728 | 3 | 9 | 0 | 2 | 1 | 7 | n/a |

### 2B. By timeframe

| Bucket | Signals | Gross index pts | Mean gross pts | Stop-distance pts | Mean stop/ATR | Noise | Genuine rev | Stop-first | Extended | No aligned FVG | Opp FVG | Real ₹ (covered) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1m | 26 | -282.73 | -10.87 | 375.60 | 0.740 | 16 | 25 | 1 | 3 | 3 | 20 | cost 9.52 |
| 5m | 3 | 0.00 | 0.00 | 101.15 | 0.668 | 0 | 3 | 0 | 2 | 0 | 1 | 172.03 |

### 2C. By direction

| Bucket | Signals | Gross index pts | Mean gross pts | Stop-distance pts | Mean stop/ATR | Noise | Genuine rev | Stop-first | Extended | No aligned FVG | Opp FVG | Real ₹ (covered) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| M | 16 | -168.39 | -10.52 | 301.42 | 0.730 | 10 | 15 | 0 | 3 | 2 | 9 | 172.03 |
| W | 13 | -114.34 | -8.80 | 175.34 | 0.736 | 6 | 13 | 1 | 2 | 1 | 12 | n/a |

### 2D. By signal grade

| Bucket | Signals | Gross index pts | Mean gross pts | Stop-distance pts | Mean stop/ATR | Noise | Genuine rev | Stop-first | Extended | No aligned FVG | Opp FVG | Real ₹ (covered) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| APEX | 1 | -8.35 | -8.35 | 8.35 | 0.768 | 1 | 1 | 0 | 1 | 0 | 0 | n/a |
| GOLD | 7 | -78.25 | -11.18 | 90.70 | 0.713 | 6 | 7 | 1 | 0 | 1 | 5 | n/a |
| PLATINUM | 8 | -81.23 | -10.15 | 134.49 | 0.776 | 5 | 8 | 0 | 1 | 1 | 8 | n/a |
| STANDARD | 13 | -114.90 | -8.84 | 243.21 | 0.714 | 4 | 12 | 0 | 3 | 1 | 8 | 172.03 |

### 2E. By session hour (breakout IST)

| Bucket | Signals | Gross index pts | Mean gross pts | Stop-distance pts | Mean stop/ATR | Noise | Genuine rev | Stop-first | Extended | No aligned FVG | Opp FVG | Real ₹ (covered) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 09:30-11:00 | 8 | -142.03 | -17.75 | 167.47 | 0.636 | 5 | 8 | 0 | 0 | 1 | 8 | n/a |
| 11:00-13:00 | 9 | -53.05 | -5.89 | 103.92 | 0.707 | 3 | 9 | 1 | 2 | 1 | 7 | n/a |
| 13:00-14:55 | 12 | -87.66 | -7.30 | 205.36 | 0.817 | 8 | 11 | 0 | 3 | 1 | 6 | 172.03 |

### 2F. By stop distance / ATR quartile

Quartile cuts on the 29 stop/ATR values: Q1 ≤ 0.6441, Q2 ≤ 0.7651, Q3 ≤ 0.8144, Q4 > 0.8144.

| Bucket | Signals | Gross index pts | Mean gross pts | Stop-distance pts | Mean stop/ATR | Noise | Genuine rev | Stop-first | Extended | No aligned FVG | Opp FVG | Real ₹ (covered) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Q1 <=0.644 | 8 | -58.58 | -7.32 | 106.09 | 0.547 | 4 | 8 | 1 | 0 | 1 | 7 | n/a |
| Q2 0.644-0.765 | 7 | -64.23 | -9.18 | 114.69 | 0.716 | 5 | 6 | 0 | 0 | 1 | 6 | n/a |
| Q3 0.765-0.814 | 7 | -55.30 | -7.90 | 151.35 | 0.789 | 4 | 7 | 0 | 3 | 1 | 3 | 172.03 |
| Q4 >0.814 | 7 | -104.62 | -14.95 | 104.62 | 0.905 | 3 | 7 | 0 | 2 | 0 | 5 | n/a |

### 2G. By symbol × direction

| Bucket | Signals | Gross index pts | Mean gross pts | Stop-distance pts | Mean stop/ATR | Noise | Genuine rev | Stop-first | Extended | No aligned FVG | Opp FVG | Real ₹ (covered) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| NIFTY M | 11 | -70.83 | -6.44 | 119.08 | 0.734 | 8 | 10 | 0 | 2 | 1 | 6 | 172.03 |
| NIFTY W | 9 | -57.08 | -6.34 | 83.42 | 0.736 | 5 | 9 | 1 | 1 | 1 | 8 | n/a |
| SENSEX M | 5 | -97.56 | -19.51 | 182.34 | 0.723 | 2 | 5 | 0 | 1 | 1 | 3 | n/a |
| SENSEX W | 4 | -57.27 | -14.32 | 91.91 | 0.735 | 1 | 4 | 0 | 1 | 0 | 4 | n/a |

**Reading:** stop/ATR quartiles show no monotone loss pattern — the widest-stop quartile Q4 (>0.814 ATR) lost the most points (−104.62 pts / 7 signals) because those signals had larger R and occurred into the 11:48 AM–1:54 PM reversal (6 of 7 signals). The smallest stops (Q1 ≤0.644 ATR) still produced 8 full stops and 4 literal noise bounces: tightening stop distance alone does not create an edge. Extended entries (>0.5 ATR) are only 5 signals but carry 126.05 pts of stop distance (−40.62 gross pts).

## 3. Simple causal avoidance filters — today vs prior cached sessions

**Out-of-sample set:** 7 NIFTY sessions (2026-12-18, 2026-12-21, 2026-12-22, 2026-12-23, 2026-12-24, 2026-12-28, 2026-12-29) plus 4 SENSEX sessions (2026-12-23, 2026-12-24, 2026-12-28, 2026-12-29), 1m + 5m `enumerate_structural_patterns` with the same grade and 09:30–14:55 IST gates, next-bar-open entry and stop-first 50%@0.5R + 50%@1.5R bracket = **290 trades** (today = 41 recorded signals). No historical option premiums: results are in **R = depth** (1R = target, 0.5R = stop), gross of ₹ transaction costs; thresholds are pre-existing conventions (1.0 ATR, 0.5 ATR, 15 min), not tuned to today.

| Filter / set | Trades kept | Win % | Mean R | Sum R | Δ mean R vs baseline |
|---|---|---|---|---|---|
| BASELINE (no filter) | 41 | 29.3% | 0.061 | 2.50 | — |
| BASELINE prior OOS | 290 | 27.2% | 0.010 | 2.90 | — |
| F1 stop >= 1.0xATR · today | 2 | 0.0% | -0.500 | -1.00 | -0.561 |
| F1 stop >= 1.0xATR · prior OOS | 25 | 32.0% | 0.017 | 0.42 | +0.007 |
| F2 entry ext <= 0.5xATR · today | 33 | 27.3% | 0.030 | 1.00 | -0.031 |
| F2 entry ext <= 0.5xATR · prior OOS | 224 | 27.7% | 0.026 | 5.78 | +0.016 |
| F3 cooldown 15m / symbol · today | 21 | 28.6% | 0.095 | 2.00 | +0.034 |
| F3 cooldown 15m / symbol · prior OOS | 141 | 28.4% | 0.036 | 5.03 | +0.026 |

Per-day prior OOS stability (mean R / trades kept; baseline prior mean R = +0.010):

| Day | 2026-12-18 | 2026-12-21 | 2026-12-22 | 2026-12-23 | 2026-12-24 | 2026-12-28 | 2026-12-29 |
|---|---|---|---|---|---|---|---|
| F1 stop >= 1.0xATR | 0.500 (3) | -0.500 (3) | -0.333 (3) | 0.500 (3) | 0.167 (3) | -0.154 (7) | 0.167 (3) |
| F2 entry ext <= 0.5xATR | 0.152 (23) | -0.022 (22) | 0.026 (19) | 0.014 (37) | -0.089 (57) | 0.065 (36) | 0.150 (30) |
| F3 cooldown 15m / symbol | 0.107 (14) | -0.044 (11) | 0.045 (11) | 0.083 (24) | -0.097 (31) | 0.101 (25) | 0.080 (25) |

**Honest verdict per filter:**
- **F1 `stop ≥ 1.0 × ATR`:** structurally degenerate. Because the tight-depth grade gate caps depth ≤ 2.0 ATR and the stop is 0.5 × depth, requiring stop ≥ 1 ATR removes 39/41 signals today and 265/290 prior. OOS mean R is +0.017 vs +0.010 (25 trades, 4/7 days positive) — noise at this sample size, and it kills both of today's >1 ATR signals (both lost). **Reject.**
- **F2 `entry extension ≤ 0.5 × ATR`:** removes 8/29 non-winners today with zero winners lost, which looks tempting in-sample, but lowers today's mean R from +0.061 to +0.030. OOS it gives +0.026 vs +0.010 (5/7 days positive, 24 Dec −0.089 with 57 trades). Mild positive tilt, not a dependable avoidance rule; today's win-side skew toward extended entries means it is largely **fitting today's chop**. **Do not ship.**
- **F3 `15-min cooldown per symbol`:** the only mildly stable candidate — today mean R +0.095 vs +0.061 (21/41 kept), OOS +0.036 vs +0.010 (141/290 kept, 6/7 days positive; 24 Dec −0.097). It reduces clustered same-direction entries (e.g. 09:48/09:50/09:52 NIFTY M, 10:10/10:11 W) but also cuts gross sum R today from +2.5 to +2.0; with real bid/ask costs it may help marginally, yet the effect is small enough to be chance. **Monitor, do not ship as a hard gate.**
- **Control — `aligned FVG ≥ 0.25 × ATR`** (from task 1): today keeps 19/41 but drops 8/12 winners (mean R −0.026 vs +0.061); OOS keeps 79/290 with +0.041 vs +0.010 but fails 29 Dec (−0.227, 11 trades). Confirms the FVG-confirmation idea does not generalise to today's tape. **Reject.**
- **Combination F1 + F2 + aligned-FVG:** 1 trade today (lost), 7 OOS trades mean R −0.213 — over-filtering.

## 4. What we learned / what to change (or not)

1. **Do not add any of these avoidance filters to the live monitor.** On today + 7 cached NIFTY/SENSEX sessions none shows a robust, stable, cost-aware improvement; the apparent in-sample wins from `entry extension ≤ 0.5 ATR` or `aligned FVG` disappear or reverse out-of-sample. No per-symbol or per-hour threshold was fitted to today.
2. **Fix the documented execution/accounting defects before tuning entries.** `reports/today-w-patterns/diagnose-stopouts.md` already proved three real code defects in the live monitor: pre-entry off-by-one stop scan (9/12 afternoon breakout bars already spanned the stop; fixing flips 3 STOPs), close-vs-next-bar-open entry inconsistency, and the `[-20:]` cap + `seen` rebuild that re-adds evicted signals. Those are causal, reproducible fixes, unlike a chop-specific entry filter.
3. **Log real entry/exit LTP + bid/ask from the live option chain going forward — no proxy.** `GET /v2/option/chain` returns real LTP, bid, ask, delta, IV, OI and volume (HTTP 200 on all 17 samples in the 02:47:26–03:35:28 PM window), whereas today's 1m option candles are unavailable (`/v2/intraday-candle` 404, `/v3/historical-candle` empty). Capture the exact mapped ITM CE/PE LTP + bid/ask at signal entry and at the exit/stop tick, apply `backtest.costs.calculate_trading_costs` to that actual premium, freeze marks at 03:30 PM IST (post-close drift observed at 03:32/03:35 PM), and never reconstruct breakout-time premium after the fact. The measured Δ0.70 proxy error in `option-premium-probe.md` (₹−15,544 real vs ₹−4,285 proxy on 22 mapped legs over the common live window) makes proxy-based ₹ loss claims unsafe for post-mortems.
4. **Report index points / ATR / R for historical diagnostics.** Until a real intraday option premium history exists, rank stop-outs by index points and stop/ATR, not ₹ P&L. Where real chain samples exist, quote exact sample date-times and coverage (2/29 here), never interpolate, never assume a delta.

---

Generated from `stop_postmortem_core.py`, `stop_postmortem_aggregate.py`, `stop_postmortem_filters.py` and `reports/today-w-patterns/signals.json`; artifacts in `/workspaces/test-rag/.agent-artifacts/w-m-research/`.
