# Causal Stop Placement on Long US-Index W/M History — Research Verdict

**Prepared:** 30 Dec 2026, 05:58 AM ET / 30 Dec 2026, 04:28 PM IST · **Scope:** NQ=F, MNQ=F, MES=F, ^NDX, QQQ, SPY on 1h and 1D · **Advisory research only — no orders, no DB writes, no invented fills.**

## Verdict: REJECT — no stop policy generalizes

- **0 / 6 pooled panels** and **2 / 108 dataset × policy cells** pass all 11 strict anti-overfit gates. The two survivors are the *same rule* (`1.0×ATR(14)` 1:1 / `max(0.5×depth, 1×ATR)` — identical on the tight signal universe) on **SPY 1h only**, which is one index ETF, one timeframe, one recent 2024–2026 regime. Every OTHER dataset fails: NQ=F, MNQ=F, MES=F, ^NDX, QQQ on 1h and all 6 on 1D.
- **Live baseline `0.5×depth` is the weakest fixed-width stop on intraday** (only `W6` breakeven trail is worse): 66.0% pooled stop-out rate, 30.6% WR, **−31.76%** of entry notional (−$3,285.8 across the 3 real futures contracts, gross +$4,440.2 − stated fees $7,726.0); TRAIN −25.6%, TEST −6.2%, ex-top-3 TEST −16.1%, positive held-out months 33% (4/12), expanding walk-forward 1/4.
- **Widening the stop to `1.0×ATR(14)` with a 1R target** is the best *direction* of change (stop-outs 66.0% → 44.7%, WR 30.6% → 48.6%, pooled TEST +17.45% of notional, TEST ex-top-3 +10.51%, TEST DD −10.99% vs baseline −14.67%, doubled-fee TEST +13.13%), **but it still fails 3/11 gates** on the 12-panel pool: TRAIN net −12.2%, positive held-out months 67% (8/12 < 70%), walk-forward 2/4 (< 3/4). On real futures USD it reaches +$31,083.2 full / +$45,948.8 TEST, but TRAIN −$14,865.6 and WF 1/4. Its TEST profit is a late-period regime effect, not a durable stop edge.
- **Breakeven trail after +0.5R partial (`W6`) is catastrophically harmful:** 86.8% stop-out rate, PF 0.56, −232.12% of notional pooled, −$243,996.6 on real futures (gross −$236,270.6 − $7,726.0 fees). It raises WR to 60.4% while destroying payoff — the classic "many small scratches + fat losses" signature.
- **No evidence supports switching the live stop to any tested policy.** If a stop change is pursued, the only defensible general principle from 3,157 causal trades is "stop ≥ 1×ATR(14), never a breakeven trail inside bar noise", and even that must be paper-validated.

## Accounting — real fills only, no dummy premiums or slippage

| Instrument | Real P&L unit | Stated round-turn fee | Traceability |
|---|---|---|---|
| NQ=F | USD = realized index points × **$20**/pt | **$4.00** | gross = points × 20; net = gross − $4 |
| MNQ=F | USD = realized index points × **$2**/pt | **$2.00** | gross = points × 2; net = gross − $2 |
| MES=F | USD = realized index points × **$5**/pt | **$4.00** | gross = points × 5; net = gross − $4 |
| ^NDX, QQQ, SPY | **$ per $100,000 notional** = (points / entry) × $100,000 | **$0 stated** (gross only) | linear scaling of real points; no cash commission, spread or slippage invented |

Doubled-fee stress doubles ONLY the stated futures round-turn fee ($8 NQ/MES, $4 MNQ); cash stays gross-only. A separate **ASSUMPTION ONLY** sensitivity (3 bps / 6 bps of $100,000 notional = $30 / $60 per round turn on cash indices) is shown below for context and is **not a real fill and not used in any gate**. No option premiums, deltas, or implied slippage are used anywhere.

## Simulator, signals and strict gates

- **Signals:** `chart_patterns.detectors.structure.enumerate_structural_patterns` on each cached frame, live-monitor qualifying tier `BASE` = grade in {PLATINUM, GOLD, STANDARD} (3,157 signals, W=long, M=short).
- **Execution:** strictly causal — ATR(14) and FVG zones use bars ≤ breakout; entry at **breakout+1 OPEN**; **stop-first** on ambiguous bars; gap-through stop fills at the gap OPEN (worse fill); 20-bar cap, same-ET-day EOD square-off on 1h, multi-bar holds on 1D.
- **Causality prefix probe:** overwrite every bar after `cut+2` with ×1000 synthetic values on all 12 datasets; all 6286 contained patterns and 16380 contained trades bit-identical: **12/12 PASS**.
- **Policies (≤3 parameters each):**

  - `W0 LIVE 0.5d` — stop=0.5*d; 50% @0.5*d, 50% @1.5*d; Live baseline bracket (0.5xdepth protective stop, 1R=0.5d partial, 3R=1.5d runner)
  - `W1 0.5d 1:1` — stop=0.5*d; target=1R; Fixed 0.5xdepth stop with symmetric 1R target
  - `W2 1ATR 1:1` — stop=1.0*ATR14; target=1R; Earlier MNQ 1h champion: 1.0xATR(14) stop and target
  - `W3 1.5ATR 1:1` — stop=1.5*ATR14; target=1R; Wider 1.5xATR(14) stop and 1R target
  - `W4 FLOOR 1:1` — stop=max(0.5*d, 1.0*ATR14); target=1R; ATR floor over the live 0.5xdepth stop, symmetric 1R target
  - `W5 FVG+0.5ATR` — stop=nearest aligned confirmed FVG edge + 0.5*ATR14; fallback 1.0*ATR14; target=1R; Structure-based FVG-edge protective stop with ATR buffer
  - `W6 BE@+0.5R` — base=1.0*ATR14; 50% @+0.5R; remainder stop->breakeven; final @1R; Breakeven trail after a +0.5R partial, on 1xATR base
  - `W7 TIME10` — stop=1.0*ATR14; no fixed target; 10-bar time stop; Time exit after N=10 bars (or EOD on intraday), 1xATR stop
  - `W8 TIME20` — stop=1.0*ATR14; no fixed target; 20-bar time stop; Time exit after N=20 bars (or EOD on intraday), 1xATR stop

- **11 strict gates:** chronological 70/30 TRAIN/TEST by entry time (TEST n ≥ 20, net > 0, PF ≥ 1, TRAIN net > 0); ≥70% positive held-out years (1D) or months (1h) with ≥5 periods; expanding walk-forward ≥3/4 positive folds; TEST ex-top-3-winners net > 0; TEST doubled-fee net > 0; TEST and FULL max DD smaller than W0 baseline; TEST net > W0 baseline. `KEEP` = 11/11.

## Data windows (human-readable ET / IST)

| Symbol | TF | Bars | Window start (ET / IST) | Window end (ET / IST) |
|---|---|---:|---|---|
| NQ=F | 1h | 13,714 | 08 Aug 2024, 12:00 AM ET / 08 Aug 2024, 9:30 AM IST | 30 Dec 2026, 3:00 AM ET / 30 Dec 2026, 1:30 PM IST |
| NQ=F | 1D | 6,636 | 18 Sep 2000, 12:00 AM ET / 18 Sep 2000, 9:30 AM IST | 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST |
| MNQ=F | 1h | 13,740 | 08 Aug 2024, 12:00 AM ET / 08 Aug 2024, 9:30 AM IST | 30 Dec 2026, 3:00 AM ET / 30 Dec 2026, 1:30 PM IST |
| MNQ=F | 1D | 1,929 | 03 May 2019, 12:00 AM ET / 03 May 2019, 9:30 AM IST | 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST |
| MES=F | 1h | 13,736 | 08 Aug 2024, 12:00 AM ET / 08 Aug 2024, 9:30 AM IST | 30 Dec 2026, 3:00 AM ET / 30 Dec 2026, 1:30 PM IST |
| MES=F | 1D | 1,929 | 03 May 2019, 12:00 AM ET / 03 May 2019, 9:30 AM IST | 30 Dec 2026, 12:00 AM ET / 30 Dec 2026, 10:30 AM IST |
| ^NDX | 1h | 5,077 | 01 Feb 2024, 9:30 AM ET / 01 Feb 2024, 8:00 PM IST | 29 Dec 2026, 3:30 PM ET / 30 Dec 2026, 2:00 AM IST |
| ^NDX | 1D | 10,391 | 01 Oct 1985, 12:00 AM ET / 01 Oct 1985, 9:30 AM IST | 29 Dec 2026, 12:00 AM ET / 29 Dec 2026, 10:30 AM IST |
| QQQ | 1h | 5,077 | 01 Feb 2024, 9:30 AM ET / 01 Feb 2024, 8:00 PM IST | 29 Dec 2026, 3:30 PM ET / 30 Dec 2026, 2:00 AM IST |
| QQQ | 1D | 6,995 | 10 Mar 1999, 12:00 AM ET / 10 Mar 1999, 10:30 AM IST | 29 Dec 2026, 12:00 AM ET / 29 Dec 2026, 10:30 AM IST |
| SPY | 1h | 5,077 | 01 Feb 2024, 9:30 AM ET / 01 Feb 2024, 8:00 PM IST | 29 Dec 2026, 3:30 PM ET / 30 Dec 2026, 2:00 AM IST |
| SPY | 1D | 8,537 | 29 Jan 1993, 12:00 AM ET / 29 Jan 1993, 10:30 AM IST | 29 Dec 2026, 12:00 AM ET / 29 Dec 2026, 10:30 AM IST |

## Pooled scoreboard (chronological 70/30 TRAIN/TEST)

Pooled `POOL_ALL_12` and `POOL_1H_6` / `POOL_1D_6` are in **% of entry notional = USD per $100,000 linear scaling**, with real futures fees already deducted in % terms and $0 stated cash fee. `POOL_FUT_USD_6` is **real USD** on the three futures contracts only.

| Policy | n | WR % | avg hold | gross | cost | net | PF | max DD | stop-out % | ex-top-3 (FULL) | gates | KEEP |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| W0 LIVE 0.5d | 3157 | 30.6 | 2.2 | -17.3 | 14.5 | -31.8 | 0.94 | -59.1 | 66.0 | -49.9 | 1/11 |  |
| W1 0.5d 1:1 | 3157 | 43.8 | 0.9 | -70.3 | 14.5 | -84.7 | 0.85 | -92.8 | 52.4 | -96.9 | 1/11 |  |
| W2 1ATR 1:1 | 3157 | 48.6 | 1.8 | +19.7 | 14.5 | +5.3 | 1.01 | -52.4 | 44.7 | -11.9 | 8/11 |  |
| W3 1.5ATR 1:1 | 3157 | 49.0 | 3.3 | +5.4 | 14.5 | -9.0 | 0.99 | -102.5 | 37.9 | -33.8 | 6/11 |  |
| W4 FLOOR 1:1 | 3157 | 48.6 | 1.8 | +19.5 | 14.5 | +5.1 | 1.01 | -52.5 | 44.7 | -12.1 | 8/11 |  |
| W5 FVG+0.5ATR | 3157 | 48.8 | 2.8 | +50.4 | 14.5 | +35.9 | 1.04 | -70.0 | 39.0 | +10.2 | 5/11 |  |
| W6 BE@+0.5R | 3157 | 60.4 | 1.0 | -217.7 | 14.5 | -232.1 | 0.56 | -234.4 | 86.8 | -240.9 | 1/11 |  |
| W7 TIME10 | 3157 | 33.0 | 3.9 | -22.4 | 14.5 | -36.9 | 0.96 | -133.7 | 58.1 | -68.7 | 7/11 |  |
| W8 TIME20 | 3157 | 31.1 | 5.0 | -34.8 | 14.5 | -49.2 | 0.95 | -193.7 | 60.5 | -93.3 | 2/11 |  |

**Pooled `POOL_ALL_12` TEST detail** (n = 947; baseline W0 in % of notional):

| Policy | TRAIN net % | TEST net % | TEST PF | TEST max DD % | TEST ex-top-3 % | TEST doubled-fee % | positive held-out periods | WF folds | gates |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| W0 LIVE 0.5d | -25.56 | -6.20 | 0.95 | -14.67 | -16.15 | -10.52 | 4/12 (33.3%) | 1/4 | 1/11 |
| W1 0.5d 1:1 | -68.05 | -16.68 | 0.86 | -17.96 | -22.06 | -21.01 | 4/12 (33.3%) | 0/4 | 1/11 |
| W2 1ATR 1:1 | -12.18 | +17.44 | 1.12 | -10.99 | +10.51 | +13.12 | 8/12 (66.7%) | 2/4 | 8/11 |
| W3 1.5ATR 1:1 | -41.43 | +32.39 | 1.18 | -18.57 | +21.85 | +28.07 | 7/12 (58.3%) | 2/4 | 6/11 |
| W4 FLOOR 1:1 | -12.77 | +17.83 | 1.12 | -10.99 | +10.90 | +13.51 | 8/12 (66.7%) | 2/4 | 8/11 |
| W5 FVG+0.5ATR | +35.54 | +0.39 | 1.00 | -27.46 | -7.90 | -3.93 | 5/12 (41.7%) | 1/4 | 5/11 |
| W6 BE@+0.5R | -184.59 | -47.53 | 0.56 | -48.50 | -51.40 | -51.85 | 0/12 (0.0%) | 0/4 | 1/11 |
| W7 TIME10 | -56.49 | +19.60 | 1.10 | -25.31 | +10.08 | +15.28 | 7/12 (58.3%) | 3/4 | 7/11 |
| W8 TIME20 | -45.99 | -3.24 | 0.98 | -55.28 | -12.33 | -7.56 | 5/12 (41.7%) | 1/4 | 2/11 |

**Pooled futures-only real USD** (`POOL_FUT_USD_6`, n = 2,284; points × real multiplier − stated fees):

| Policy | WR % | avg hold | gross $ | cost $ | net $ | PF | max DD $ | stop-out % | ex-top-3 $ | TRAIN net $ | TEST net $ | gates |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| W0 LIVE 0.5d | 28.1 | 2.0 | +4440.2 | 7726.0 | -3285.8 | 0.99 | -45712.4 | 68.9 | -42828.8 | -9086.2 | +5800.4 | 4/11 |
| W1 0.5d 1:1 | 42.6 | 0.8 | -55965.0 | 7726.0 | -63691.0 | 0.86 | -79695.6 | 54.4 | -86614.0 | -56169.0 | -7522.0 | 1/11 |
| W2 1ATR 1:1 | 47.8 | 1.7 | +38809.2 | 7726.0 | +31083.2 | 1.05 | -37852.5 | 47.5 | -1458.3 | -14865.6 | +45948.8 | 9/11 |
| W3 1.5ATR 1:1 | 49.3 | 3.2 | +91156.9 | 7726.0 | +83430.9 | 1.10 | -57742.4 | 40.7 | +35838.3 | +39869.9 | +43561.0 | 9/11 |
| W4 FLOOR 1:1 | 47.9 | 1.7 | +38799.3 | 7726.0 | +31073.3 | 1.05 | -37608.3 | 47.4 | -1468.2 | -14981.5 | +46054.8 | 9/11 |
| W5 FVG+0.5ATR | 48.2 | 2.6 | +39422.9 | 7726.0 | +31696.9 | 1.04 | -69249.0 | 42.8 | -7902.0 | +55767.7 | -24070.8 | 3/11 |
| W6 BE@+0.5R | 60.4 | 0.9 | -236270.6 | 7726.0 | -243996.6 | 0.50 | -248899.0 | 90.5 | -258069.2 | -167309.9 | -76686.7 | 1/11 |
| W7 TIME10 | 30.3 | 4.0 | +62548.7 | 7726.0 | +54822.7 | 1.06 | -57712.5 | 63.0 | +2129.7 | +2403.1 | +52419.5 | 8/11 |
| W8 TIME20 | 29.1 | 5.1 | +53266.5 | 7726.0 | +45540.5 | 1.05 | -108241.5 | 64.8 | -41262.5 | +39284.1 | +6256.4 | 7/11 |

## Per-symbol / per-TF × policy (FULL sample; cash figures = $ per $100k gross, $0 stated fee)

| Dataset | Policy | n | WR % | avg hold | gross | cost | net | PF | max DD | stop-out % | ex-top-3 (FULL) | gates | KEEP |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| NQ=F 1h · W0 LIVE 0.5d | 672 | 28.4 | 1.9 | -43386.2 | 2688.0 | -46074.2 | 0.87 | -54107.5 | 68.3 | -61177.2 | 1/11 |  |
| NQ=F 1h · W1 0.5d 1:1 | 672 | 42.6 | 0.8 | -74480.0 | 2688.0 | -77168.0 | 0.78 | -83780.0 | 54.2 | -85653.5 | 1/11 |  |
| NQ=F 1h · W2 1ATR 1:1 | 672 | 47.8 | 1.7 | -20873.9 | 2688.0 | -23561.9 | 0.95 | -53960.6 | 47.6 | -37724.7 | 8/11 |  |
| NQ=F 1h · W3 1.5ATR 1:1 | 672 | 50.0 | 3.1 | +13823.7 | 2688.0 | +11135.7 | 1.02 | -42991.0 | 39.4 | -10114.6 | 8/11 |  |
| NQ=F 1h · W4 FLOOR 1:1 | 672 | 47.8 | 1.7 | -20895.6 | 2688.0 | -23583.6 | 0.95 | -53734.7 | 47.6 | -37746.4 | 8/11 |  |
| NQ=F 1h · W5 FVG+0.5ATR | 672 | 49.0 | 2.6 | +1985.2 | 2688.0 | -702.8 | 1.00 | -39054.8 | 42.0 | -25441.7 | 4/11 |  |
| NQ=F 1h · W6 BE@+0.5R | 672 | 60.3 | 0.9 | -203969.6 | 2688.0 | -206657.6 | 0.46 | -209347.5 | 90.9 | -216000.0 | 1/11 |  |
| NQ=F 1h · W7 TIME10 | 672 | 29.5 | 3.9 | +8947.5 | 2688.0 | +6259.5 | 1.01 | -67120.1 | 63.7 | -37343.5 | 6/11 |  |
| NQ=F 1h · W8 TIME20 | 672 | 28.9 | 4.9 | +11162.8 | 2688.0 | +8474.8 | 1.01 | -68757.9 | 64.7 | -37503.2 | 5/11 |  |
| NQ=F 1D · W0 LIVE 0.5d | 73 | 27.4 | 5.0 | +51958.8 | 292.0 | +51666.8 | 2.26 | -6585.2 | 72.6 | +12123.8 | 6/11 |  |
| NQ=F 1D · W1 0.5d 1:1 | 73 | 43.8 | 1.6 | +29695.0 | 292.0 | +29403.0 | 1.72 | -8241.5 | 56.2 | +6480.0 | 7/11 |  |
| NQ=F 1D · W2 1ATR 1:1 | 73 | 49.3 | 2.2 | +56638.8 | 292.0 | +56346.8 | 2.11 | -11247.6 | 50.7 | +23805.4 | 8/11 |  |
| NQ=F 1D · W3 1.5ATR 1:1 | 73 | 49.3 | 4.9 | +70611.6 | 292.0 | +70319.6 | 1.84 | -18344.5 | 50.7 | +22727.0 | 8/11 |  |
| NQ=F 1D · W4 FLOOR 1:1 | 73 | 49.3 | 2.2 | +56638.8 | 292.0 | +56346.8 | 2.11 | -11247.6 | 50.7 | +23805.4 | 8/11 |  |
| NQ=F 1D · W5 FVG+0.5ATR | 73 | 48.0 | 4.0 | +35510.9 | 292.0 | +35218.9 | 1.40 | -31064.0 | 50.7 | -3780.6 | 7/11 |  |
| NQ=F 1D · W6 BE@+0.5R | 73 | 60.3 | 0.8 | -354.6 | 292.0 | -646.6 | 0.98 | -19712.2 | 95.9 | -14414.2 | 4/11 |  |
| NQ=F 1D · W7 TIME10 | 73 | 35.6 | 4.9 | +43245.1 | 292.0 | +42953.1 | 1.56 | -17781.3 | 63.0 | -7834.9 | 6/11 |  |
| NQ=F 1D · W8 TIME20 | 73 | 24.7 | 8.2 | +30966.3 | 292.0 | +30674.3 | 1.28 | -39703.1 | 74.0 | -54273.7 | 4/11 |  |
| MNQ=F 1h · W0 LIVE 0.5d | 688 | 29.2 | 1.8 | -5441.6 | 1376.0 | -6817.6 | 0.82 | -7005.5 | 67.6 | -8325.1 | 1/11 |  |
| MNQ=F 1h · W1 0.5d 1:1 | 688 | 43.2 | 0.8 | -8482.8 | 1376.0 | -9858.8 | 0.75 | -10055.8 | 53.6 | -11009.8 | 1/11 |  |
| MNQ=F 1h · W2 1ATR 1:1 | 688 | 49.3 | 1.7 | -471.1 | 1376.0 | -1847.1 | 0.96 | -4119.9 | 45.5 | -3262.0 | 7/11 |  |
| MNQ=F 1h · W3 1.5ATR 1:1 | 688 | 51.2 | 3.2 | +3921.7 | 1376.0 | +2545.7 | 1.04 | -4055.2 | 37.4 | +420.4 | 7/11 |  |
| MNQ=F 1h · W4 FLOOR 1:1 | 688 | 49.3 | 1.7 | -477.7 | 1376.0 | -1853.7 | 0.96 | -4099.8 | 45.5 | -3268.7 | 7/11 |  |
| MNQ=F 1h · W5 FVG+0.5ATR | 688 | 49.4 | 2.6 | +149.7 | 1376.0 | -1226.3 | 0.98 | -4899.2 | 40.5 | -3691.7 | 4/11 |  |
| MNQ=F 1h · W6 BE@+0.5R | 688 | 62.1 | 0.9 | -19983.7 | 1376.0 | -21359.7 | 0.47 | -21658.9 | 90.5 | -22367.1 | 1/11 |  |
| MNQ=F 1h · W7 TIME10 | 688 | 31.4 | 4.0 | +4677.9 | 1376.0 | +3301.9 | 1.05 | -6364.4 | 61.6 | -1317.6 | 7/11 |  |
| MNQ=F 1h · W8 TIME20 | 688 | 30.7 | 5.1 | +3976.6 | 1376.0 | +2600.6 | 1.04 | -7058.5 | 62.6 | -2297.4 | 5/11 |  |
| MNQ=F 1D · W0 LIVE 0.5d | 17 | 41.2 | 6.2 | +5026.5 | 34.0 | +4992.5 | 3.02 | -868.5 | 58.8 | +1067.0 | 5/11 |  |
| MNQ=F 1D · W1 0.5d 1:1 | 17 | 58.8 | 1.8 | +3085.2 | 34.0 | +3051.2 | 2.24 | -868.5 | 41.2 | +775.8 | 5/11 |  |
| MNQ=F 1D · W2 1ATR 1:1 | 17 | 70.6 | 2.4 | +5799.6 | 34.0 | +5765.6 | 3.01 | -759.4 | 29.4 | +2512.7 | 8/11 |  |
| MNQ=F 1D · W3 1.5ATR 1:1 | 17 | 64.7 | 5.4 | +5834.1 | 34.0 | +5800.1 | 2.01 | -2448.2 | 35.3 | +1041.7 | 6/11 |  |
| MNQ=F 1D · W4 FLOOR 1:1 | 17 | 70.6 | 2.4 | +5799.6 | 34.0 | +5765.6 | 3.01 | -759.4 | 29.4 | +2512.7 | 8/11 |  |
| MNQ=F 1D · W5 FVG+0.5ATR | 17 | 70.6 | 3.9 | +4354.4 | 34.0 | +4320.4 | 1.78 | -3106.0 | 29.4 | +430.5 | 2/11 |  |
| MNQ=F 1D · W6 BE@+0.5R | 17 | 82.3 | 0.7 | +1504.6 | 34.0 | +1470.6 | 1.89 | -973.7 | 88.2 | +98.0 | 6/11 |  |
| MNQ=F 1D · W7 TIME10 | 17 | 52.9 | 6.2 | +4635.8 | 34.0 | +4601.8 | 1.93 | -2240.2 | 47.1 | -468.7 | 5/11 |  |
| MNQ=F 1D · W8 TIME20 | 17 | 35.3 | 10.3 | +3327.3 | 34.0 | +3293.3 | 1.42 | -4752.3 | 64.7 | -5204.2 | 1/11 |  |
| MES=F 1h · W0 LIVE 0.5d | 800 | 26.4 | 1.8 | -6689.1 | 3200.0 | -9889.1 | 0.60 | -10217.7 | 70.6 | -10629.6 | 1/11 |  |
| MES=F 1h · W1 0.5d 1:1 | 800 | 41.2 | 0.8 | -7343.8 | 3200.0 | -10543.8 | 0.57 | -10551.6 | 55.8 | -11042.4 | 1/11 |  |
| MES=F 1h · W2 1ATR 1:1 | 800 | 45.5 | 1.6 | -5191.2 | 3200.0 | -8391.2 | 0.73 | -8985.9 | 49.4 | -9174.6 | 3/11 |  |
| MES=F 1h · W3 1.5ATR 1:1 | 800 | 46.8 | 3.0 | -5349.2 | 3200.0 | -8549.2 | 0.80 | -9275.6 | 43.6 | -9731.2 | 4/11 |  |
| MES=F 1h · W4 FLOOR 1:1 | 800 | 45.6 | 1.6 | -5172.7 | 3200.0 | -8372.7 | 0.74 | -8967.4 | 49.2 | -9156.2 | 4/11 |  |
| MES=F 1h · W5 FVG+0.5ATR | 800 | 45.8 | 2.4 | -5066.9 | 3200.0 | -8266.9 | 0.77 | -8524.2 | 45.1 | -9553.3 | 3/11 |  |
| MES=F 1h · W6 BE@+0.5R | 800 | 58.0 | 0.9 | -13868.5 | 3200.0 | -17068.5 | 0.32 | -17068.5 | 89.8 | -17424.2 | 1/11 |  |
| MES=F 1h · W7 TIME10 | 800 | 28.6 | 3.7 | -1757.3 | 3200.0 | -4957.3 | 0.88 | -8074.8 | 64.6 | -7391.6 | 3/11 |  |
| MES=F 1h · W8 TIME20 | 800 | 28.0 | 4.6 | -1281.2 | 3200.0 | -4481.2 | 0.89 | -8489.9 | 66.0 | -7215.4 | 3/11 |  |
| MES=F 1D · W0 LIVE 0.5d | 34 | 35.3 | 5.4 | +2971.9 | 136.0 | +2835.9 | 1.83 | -1231.1 | 64.7 | +629.1 | 2/11 |  |
| MES=F 1D · W1 0.5d 1:1 | 34 | 52.9 | 1.6 | +1561.2 | 136.0 | +1425.2 | 1.42 | -916.0 | 47.1 | +176.0 | 3/11 |  |
| MES=F 1D · W2 1ATR 1:1 | 34 | 58.8 | 2.5 | +2906.9 | 136.0 | +2770.9 | 1.65 | -949.5 | 41.2 | +1263.0 | 8/11 |  |
| MES=F 1D · W3 1.5ATR 1:1 | 34 | 52.9 | 5.1 | +2314.9 | 136.0 | +2178.9 | 1.30 | -1437.5 | 44.1 | -89.0 | 2/11 |  |
| MES=F 1D · W4 FLOOR 1:1 | 34 | 58.8 | 2.5 | +2906.9 | 136.0 | +2770.9 | 1.65 | -949.5 | 41.2 | +1263.0 | 8/11 |  |
| MES=F 1D · W5 FVG+0.5ATR | 34 | 55.9 | 4.5 | +2489.6 | 136.0 | +2353.6 | 1.35 | -1353.5 | 41.2 | -650.3 | 2/11 |  |
| MES=F 1D · W6 BE@+0.5R | 34 | 73.5 | 1.3 | +401.2 | 136.0 | +265.2 | 1.09 | -955.9 | 85.3 | -787.9 | 3/11 |  |
| MES=F 1D · W7 TIME10 | 34 | 41.2 | 5.7 | +2799.7 | 136.0 | +2663.7 | 1.48 | -2303.0 | 50.0 | -634.4 | 1/11 |  |
| MES=F 1D · W8 TIME20 | 34 | 35.3 | 9.9 | +5114.7 | 136.0 | +4978.7 | 1.72 | -2755.3 | 64.7 | +549.5 | 1/11 |  |
| ^NDX 1h · W0 LIVE 0.5d | 168 | 41.1 | 1.7 | -579.6 | 0.0 | -579.6 | 0.97 | -5440.7 | 48.2 | -3222.4 | 1/11 |  |
| ^NDX 1h · W1 0.5d 1:1 | 168 | 46.4 | 0.8 | -2589.1 | 0.0 | -2589.1 | 0.89 | -5636.4 | 42.9 | -4721.9 | 2/11 |  |
| ^NDX 1h · W2 1ATR 1:1 | 168 | 52.4 | 1.8 | +6238.3 | 0.0 | +6238.3 | 1.23 | -5336.2 | 29.8 | +2951.8 | 9/11 |  |
| ^NDX 1h · W3 1.5ATR 1:1 | 168 | 51.2 | 2.7 | +8485.0 | 0.0 | +8485.0 | 1.29 | -6225.5 | 15.5 | +4661.6 | 9/11 |  |
| ^NDX 1h · W4 FLOOR 1:1 | 168 | 52.4 | 1.8 | +6237.4 | 0.0 | +6237.4 | 1.23 | -5336.2 | 29.8 | +2950.9 | 9/11 |  |
| ^NDX 1h · W5 FVG+0.5ATR | 168 | 52.4 | 2.5 | +6102.1 | 0.0 | +6102.1 | 1.24 | -4566.7 | 16.1 | +2802.6 | 10/11 |  |
| ^NDX 1h · W6 BE@+0.5R | 168 | 56.5 | 1.3 | -10055.3 | 0.0 | -10055.3 | 0.59 | -13167.8 | 67.3 | -12182.8 | 2/11 |  |
| ^NDX 1h · W7 TIME10 | 168 | 47.6 | 2.8 | +7445.4 | 0.0 | +7445.4 | 1.25 | -6824.3 | 32.1 | +2875.2 | 8/11 |  |
| ^NDX 1h · W8 TIME20 | 168 | 47.6 | 2.8 | +7445.4 | 0.0 | +7445.4 | 1.25 | -6824.3 | 32.1 | +2875.2 | 8/11 |  |
| ^NDX 1D · W0 LIVE 0.5d | 94 | 29.8 | 4.0 | -2139.7 | 0.0 | -2139.7 | 0.96 | -21750.3 | 72.3 | -13430.4 | 4/11 |  |
| ^NDX 1D · W1 0.5d 1:1 | 94 | 46.8 | 1.1 | -3599.4 | 0.0 | -3599.4 | 0.94 | -16743.0 | 53.2 | -11351.1 | 6/11 |  |
| ^NDX 1D · W2 1ATR 1:1 | 94 | 52.1 | 2.2 | +12252.2 | 0.0 | +12252.2 | 1.18 | -11440.2 | 47.9 | +2141.9 | 9/11 |  |
| ^NDX 1D · W3 1.5ATR 1:1 | 94 | 48.9 | 4.6 | +4536.6 | 0.0 | +4536.6 | 1.04 | -22842.3 | 50.0 | -7667.7 | 6/11 |  |
| ^NDX 1D · W4 FLOOR 1:1 | 94 | 52.1 | 2.2 | +12236.7 | 0.0 | +12236.7 | 1.18 | -11440.2 | 47.9 | +2126.4 | 9/11 |  |
| ^NDX 1D · W5 FVG+0.5ATR | 94 | 48.9 | 3.9 | +1740.5 | 0.0 | +1740.5 | 1.02 | -19625.7 | 48.9 | -11419.3 | 4/11 |  |
| ^NDX 1D · W6 BE@+0.5R | 94 | 68.1 | 1.1 | -3742.7 | 0.0 | -3742.7 | 0.91 | -9612.2 | 88.3 | -11020.8 | 2/11 |  |
| ^NDX 1D · W7 TIME10 | 94 | 33.0 | 5.1 | -8603.4 | 0.0 | -8603.4 | 0.91 | -35493.0 | 64.9 | -34092.8 | 5/11 |  |
| ^NDX 1D · W8 TIME20 | 94 | 21.3 | 8.2 | -13765.5 | 0.0 | -13765.5 | 0.88 | -52803.8 | 75.5 | -52652.1 | 4/11 |  |
| QQQ 1h · W0 LIVE 0.5d | 169 | 37.3 | 1.7 | -2950.5 | 0.0 | -2950.5 | 0.89 | -5984.9 | 49.7 | -5881.4 | 1/11 |  |
| QQQ 1h · W1 0.5d 1:1 | 169 | 43.2 | 0.8 | -5110.6 | 0.0 | -5110.6 | 0.80 | -7399.5 | 43.8 | -7279.9 | 2/11 |  |
| QQQ 1h · W2 1ATR 1:1 | 169 | 47.9 | 1.7 | +1817.8 | 0.0 | +1817.8 | 1.06 | -7080.2 | 30.8 | -1550.4 | 7/11 |  |
| QQQ 1h · W3 1.5ATR 1:1 | 169 | 46.8 | 2.7 | +5704.3 | 0.0 | +5704.3 | 1.18 | -8386.0 | 15.4 | +1834.4 | 7/11 |  |
| QQQ 1h · W4 FLOOR 1:1 | 169 | 47.9 | 1.7 | +1752.7 | 0.0 | +1752.7 | 1.06 | -7080.2 | 30.8 | -1615.5 | 7/11 |  |
| QQQ 1h · W5 FVG+0.5ATR | 169 | 48.5 | 2.4 | +5335.0 | 0.0 | +5335.0 | 1.20 | -7063.4 | 14.8 | +2151.5 | 7/11 |  |
| QQQ 1h · W6 BE@+0.5R | 169 | 53.9 | 1.1 | -12962.0 | 0.0 | -12962.0 | 0.51 | -15124.3 | 69.2 | -15105.5 | 1/11 |  |
| QQQ 1h · W7 TIME10 | 169 | 43.8 | 2.7 | +6226.1 | 0.0 | +6226.1 | 1.20 | -7577.8 | 32.5 | +1427.6 | 7/11 |  |
| QQQ 1h · W8 TIME20 | 169 | 43.8 | 2.7 | +6226.1 | 0.0 | +6226.1 | 1.20 | -7577.8 | 32.5 | +1427.6 | 7/11 |  |
| QQQ 1D · W0 LIVE 0.5d | 77 | 29.9 | 4.1 | -9200.4 | 0.0 | -9200.4 | 0.81 | -18947.0 | 75.3 | -18487.0 | 5/11 |  |
| QQQ 1D · W1 0.5d 1:1 | 77 | 50.6 | 1.4 | +2499.3 | 0.0 | +2499.3 | 1.05 | -11010.1 | 49.4 | -7418.5 | 7/11 |  |
| QQQ 1D · W2 1ATR 1:1 | 77 | 53.2 | 2.6 | +3300.8 | 0.0 | +3300.8 | 1.05 | -12724.0 | 46.8 | -9109.0 | 5/11 |  |
| QQQ 1D · W3 1.5ATR 1:1 | 77 | 46.8 | 5.2 | -5380.4 | 0.0 | -5380.4 | 0.94 | -31730.5 | 52.0 | -23204.7 | 6/11 |  |
| QQQ 1D · W4 FLOOR 1:1 | 77 | 53.2 | 2.6 | +3401.9 | 0.0 | +3401.9 | 1.05 | -12724.0 | 46.8 | -9007.9 | 5/11 |  |
| QQQ 1D · W5 FVG+0.5ATR | 77 | 54.5 | 4.5 | +11459.9 | 0.0 | +11459.9 | 1.16 | -13797.6 | 44.2 | -5859.1 | 7/11 |  |
| QQQ 1D · W6 BE@+0.5R | 77 | 66.2 | 0.9 | -16173.9 | 0.0 | -16173.9 | 0.62 | -20549.2 | 92.2 | -20841.4 | 1/11 |  |
| QQQ 1D · W7 TIME10 | 77 | 31.2 | 5.1 | -29330.2 | 0.0 | -29330.2 | 0.67 | -34465.9 | 64.9 | -46212.4 | 4/11 |  |
| QQQ 1D · W8 TIME20 | 77 | 18.2 | 8.1 | -55885.8 | 0.0 | -55885.8 | 0.48 | -66344.5 | 79.2 | -77002.8 | 4/11 |  |
| SPY 1h · W0 LIVE 0.5d | 206 | 44.7 | 1.8 | +76.9 | 0.0 | +76.9 | 1.00 | -2838.5 | 50.0 | -1924.0 | 3/11 |  |
| SPY 1h · W1 0.5d 1:1 | 206 | 51.5 | 0.9 | +104.5 | 0.0 | +104.5 | 1.00 | -2662.0 | 43.2 | -1550.7 | 8/11 |  |
| SPY 1h · W2 1ATR 1:1 | 206 | 54.4 | 1.9 | +6711.3 | 0.0 | +6711.3 | 1.29 | -2276.4 | 28.2 | +4482.3 | 11/11 | YES |
| SPY 1h · W3 1.5ATR 1:1 | 206 | 50.5 | 2.8 | +1924.1 | 0.0 | +1924.1 | 1.07 | -5353.6 | 18.0 | -902.6 | 7/11 |  |
| SPY 1h · W4 FLOOR 1:1 | 206 | 54.4 | 1.9 | +6711.3 | 0.0 | +6711.3 | 1.29 | -2276.4 | 28.2 | +4482.3 | 11/11 | YES |
| SPY 1h · W5 FVG+0.5ATR | 206 | 51.5 | 2.4 | +5415.4 | 0.0 | +5415.4 | 1.22 | -3557.7 | 20.4 | +2938.2 | 9/11 |  |
| SPY 1h · W6 BE@+0.5R | 206 | 64.6 | 1.1 | -4999.8 | 0.0 | -4999.8 | 0.73 | -5746.6 | 74.3 | -6123.2 | 2/11 |  |
| SPY 1h · W7 TIME10 | 206 | 46.1 | 2.8 | +631.0 | 0.0 | +631.0 | 1.02 | -4286.7 | 32.0 | -2770.2 | 7/11 |  |
| SPY 1h · W8 TIME20 | 206 | 46.1 | 2.8 | +631.0 | 0.0 | +631.0 | 1.02 | -4286.7 | 32.0 | -2770.2 | 7/11 |  |
| SPY 1D · W0 LIVE 0.5d | 159 | 30.2 | 3.5 | -2306.0 | 0.0 | -2306.0 | 0.97 | -13542.4 | 72.3 | -15771.0 | 4/11 |  |
| SPY 1D · W1 0.5d 1:1 | 159 | 44.6 | 1.3 | -20927.4 | 0.0 | -20927.4 | 0.74 | -23566.2 | 55.4 | -28245.4 | 2/11 |  |
| SPY 1D · W2 1ATR 1:1 | 159 | 45.3 | 2.1 | -15850.2 | 0.0 | -15850.2 | 0.85 | -27061.6 | 54.7 | -26794.7 | 7/11 |  |
| SPY 1D · W3 1.5ATR 1:1 | 159 | 42.8 | 4.2 | -34500.0 | 0.0 | -34500.0 | 0.78 | -43519.1 | 57.2 | -49608.0 | 1/11 |  |
| SPY 1D · W4 FLOOR 1:1 | 159 | 45.3 | 2.1 | -16003.9 | 0.0 | -16003.9 | 0.84 | -27215.3 | 54.7 | -26948.4 | 7/11 |  |
| SPY 1D · W5 FVG+0.5ATR | 159 | 47.8 | 4.7 | +7739.9 | 0.0 | +7739.9 | 1.06 | -23928.1 | 49.7 | -8661.3 | 5/11 |  |
| SPY 1D · W6 BE@+0.5R | 159 | 59.8 | 1.3 | -29561.7 | 0.0 | -29561.7 | 0.60 | -30653.8 | 87.4 | -36659.1 | 1/11 |  |
| SPY 1D · W7 TIME10 | 159 | 28.9 | 4.8 | -35111.5 | 0.0 | -35111.5 | 0.73 | -41553.6 | 68.5 | -56159.1 | 1/11 |  |
| SPY 1D · W8 TIME20 | 159 | 21.4 | 7.5 | -37138.5 | 0.0 | -37138.5 | 0.74 | -54186.0 | 76.1 | -58262.2 | 5/11 |  |

## General stop-design lessons (exact numbers, not a one-day fit)

### 1. Stop distance must exceed normal single-bar noise — 1×ATR is the floor, 0.5×depth is inside one bar

- Across the 12 datasets the median single-bar range is **0.779–0.922 × ATR(14)** (75th percentile 1.094–1.230 × ATR). The live `0.5×depth` stop averages **0.634–0.783 × ATR**, i.e. **smaller than a typical bar**: on 1h NQ=F 0.636 ATR vs median bar range 0.813 ATR, so **67.6%** of all bars have a range ≥ the stop distance and **68.3%** of trades stop out (MNQ 67.6%, MES 70.6%, ^NDX 48.2%, QQQ 49.7%, SPY 50.0%). On 1D NQ=F the stop is 0.737 ATR vs median bar range 0.922 ATR → 71.8% of bars span it, 72.6% stop-out rate.
- Moving to **1.0×ATR** cuts the share of bars able to touch the stop to **30.9–41.0%** and the pooled stop-out rate from **66.0% → 44.7%**; **1.5×ATR** cuts it further to **37.9%**, but full-sample DD worsens to **−102.48%** (vs −52.42% at 1.0 ATR) and TRAIN stays negative. Wider stops reduce stop-out frequency, not adverse selection, so they do not by themselves create edge.
- `W4_FLOOR = max(0.5×depth, 1×ATR)` is **redundant on this signal universe**: all BASE-tier patterns have tight depth ≤ 2.0×ATR by detector definition, hence 0.5×depth ≤ 1.0×ATR. W2 and W4 have identical FULL net on 4/12 datasets, identical stop-out rate on 11/12, and the largest divergence is only 153.72 ($ per $100k, SPY 1D). Even including WEAK (deep) patterns, the 1×ATR floor binds 93.5–100.0% of the time. Use 1×ATR directly; a floor only matters if you also trade deep >2×ATR structures.
- Aligned-FVG-edge stop + 0.5×ATR buffer (`W5`) yields average R = 1.34 ATR and 39.0% stop-outs (FVG edge found on 35.3–62.9% of signals), with FULL +35.93% of notional but TEST only +0.39%, ex-top-3 **−7.90%**, DD −69.96% and WF 1/4 — a TRAIN-only artifact. Structure-based stops do not beat ATR here.

### 2. Cost floor vs stop width — narrow stops are dominated by fixed round-turn fees on micro contracts

| Futures | TF | median ATR(14)@BO | 1×ATR risk/contract | stated fee | fee / 1×ATR risk | fee / W0 0.5×depth risk |
|---|---|---:|---:|---:|---:|---:|
| NQ=F | 1h | 67.184 pts | $1,343.67 | $4 | 0.30% | 0.49% |
| NQ=F | 1D | 45.798 pts | $915.96 | $4 | 0.44% | 0.62% |
| MNQ=F | 1h | 68.687 pts | $137.37 | $2 | 1.46% | 2.37% |
| MNQ=F | 1D | 325.747 pts | $651.49 | $2 | 0.31% | 0.45% |
| MES=F | 1h | 12.909 pts | $64.54 | $4 | 6.20% | 9.28% |
| MES=F | 1D | 61.884 pts | $309.42 | $4 | 1.29% | 1.70% |

- On **MES=F 1h** a 1×ATR stop risks only **$64.54** against a **$4** round-turn fee (**6.20%** of risk; **12.39%** doubled), and the W0 0.5×depth stop risks just **$43.13** (**9.28%** of risk; **18.55%** doubled). No stop-tuning can rescue that: MES 1h costs **$3,200** on 800 trades (W0 gross −$6,689.1 → net −$9,889.1; W2 gross −$5,191.2 → net −$8,391.2, fees = 61.6% of gross loss).
- **MNQ=F 1h** W2 1×ATR is gross **−$471.1** minus **$1,376.0** fees = **−$1,847.1**; doubled fees make any marginal 1h edge negative (pooled 1h W2 TEST +3.5% → −0.3% under doubled fees). Working heuristic (not a fitted optimum): require stop risk ≳ 15–20× the round-turn fee before optimizing stop width, or use the contract whose multiplier makes the fee <1% of intended risk (NQ $4 / $1,343.67 = 0.30%).

### 3. Breakeven trail after +0.5R partial hurts badly on these signals — do not use it

- `W6_BE_05R` vs `W2_ATR1_1R` (pooled 12 panels): WR **48.6% → 60.4%** (+11.8 pp), but stop-out rate **44.7% → 86.8%** (+42.1 pp), avg hold **1.8 → 1.0** bars, PF **1.01 → 0.56**, max DD **−52.42% → −234.38%**, and net **+5.26% → −232.12%** (real futures **+$31,083.2 → −$243,996.6**, Δ −$275,079.8). Positive held-out months collapse to **0/12 (0%)** and walk-forward to **0/4**.
- Mechanism: the breakeven stop is placed at entry, which sits inside normal bar noise (median bar range 0.78–0.92 ATR), and 68.0% of BE stops (1,126/1,656) fire on the same bar as the +0.5R partial under conservative stop-first ordering. It converts 1R winners into 0R scratches while leaving the full initial-risk tail on the remaining half. Even with a **fairer next-bar BE activation** diagnostic (no same-bar BE stop), pooled net is still **−50.06%** of notional / **−$49,684.73** real futures with PF **0.906** and 50.24% stop-outs. Breakeven trails help only when the partial banked is large enough (≫0.5R) to cover the fee drag and the remaining stop is moved outside bar noise — not at entry.

### 4. Pure time stops are not a substitute for a protective target

- `W7_TIME_10` (1×ATR stop, exit after 10 bars) gets the best walk-forward count (**3/4**) and TEST +19.60% pooled / +$52,419.5 futures, but FULL **−36.89%** / +$54,822.7 futures with max DD **−133.72%** (worse than baseline −59.15%) and ex-top-3 TEST +10.08% only in % terms. `W8_TIME_20` degrades to FULL −49.23%, DD −193.66%, WF 1/4. Time stops trade stop-outs for drift exposure.

## Cash-index friction sensitivity — ASSUMPTION ONLY (not real fills, excluded from gates)

If one *assumes* 3 bps or 6 bps of $100,000 notional ($30 / $60 per round turn) on ^NDX/QQQ/SPY, the pooled cash TEST result (n = 262, $ per $100k) changes as follows. **These are hypothetical friction assumptions, not observed fills; every real-fill figure above uses $0 stated cash fee.**

| ASSUMPTION | Policy | TEST net $ | TEST PF | TEST ex-top-3 $ |
|---|---|---:|---:|---:|
| 3bps_ASSUMPTION | W0 LIVE 0.5d | -5409.6 | 0.87 | -13949.2 |
| 3bps_ASSUMPTION | W2 1ATR 1:1 | +4439.9 | 1.10 | -1374.4 |
| 3bps_ASSUMPTION | W3 1.5ATR 1:1 | +9748.4 | 1.19 | -66.8 |
| 6bps_ASSUMPTION | W0 LIVE 0.5d | -13269.6 | 0.71 | -21719.2 |
| 6bps_ASSUMPTION | W2 1ATR 1:1 | -3420.1 | 0.93 | -9144.4 |
| 6bps_ASSUMPTION | W3 1.5ATR 1:1 | +1888.4 | 1.03 | -7836.8 |

Even at 3 bps ASSUMPTION, W2 cash TEST ex-top-3 is **−$1,374.44**, so the cash-index conclusion does not hinge on whether friction is charged.

## Reproduction and limits

- Artifacts under `/workspaces/test-rag/.agent-artifacts/w-m-research/`: `stop_research_us_core.py` (simulator), `stop_research_us_run.py` (waves + gates), `stop_research_us_report.py` (this report), `stop_research_us.jsonl` (56,826 wave × dataset × trade rows, fee_mult 1 and 2), `stop_research_us.json`.
- Limits: futures 1h history starts 08 Aug 2024 (NQ/MNQ/MES) or 01 Feb 2024 (cash indices); 1D history goes back to 1985–2000 for cash/NQ and 2019 for MNQ/MES. Detector pivots, ATR and FVG are strictly causal at the breakout bar; intrabar path uses stop-first ordering (a known conservative assumption when stop and target are inside one bar). No live fills, slippage model, option premiums or DB writes are involved.
