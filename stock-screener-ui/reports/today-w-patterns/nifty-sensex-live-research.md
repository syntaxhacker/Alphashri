# NIFTY & SENSEX — live afternoon W/M + FVG research (30 Dec 2026)

Watch window: **30 Dec 2026, 02:38 PM IST – 30 Dec 2026, 03:35 PM IST** (20 causal ~3-min snapshots; FINALIZED EARLY at 3:35 PM IST after the 3:30 PM IST market close, per explicit wrap-up instruction — not a 4:00 PM IST snapshot). Feed: Upstox live 1-minute candles via `live_nifty_sensex.py:fetch_1m`, structural W/M via `chart_patterns.detectors.structure.enumerate_structural_patterns`, 3-candle FVG zones via `fvg_zones`. Every checkpoint uses bars at or before its own last completed 1-minute bar only (no lookahead). Advisory research only; no orders.

## 2:30–3:35 PM IST tape timeline (through the 3:30 PM IST close)

Sampling coverage: 30 Dec 2026, 02:38 PM IST through 30 Dec 2026, 03:35 PM IST at ~3-minute intervals; any 2:30 PM–first-sample gap is covered retrospectively only by causal post-breakout state of already-formed patterns (no new bars invented).

| Sample (IST) | NIFTY close · H/L | SENSEX close · H/L | NIFTY active FVG | SENSEX active FVG | SENSEX 14:25 M WEAK | Stop-exit verdicts (0.5×depth vs FVG) |
|---|---:|---:|---|---|---|---|
| 02:38 PM | 25114.75 · 25496.30/25059.90 | 81773.85 · 82940.27/81577.31 | RESISTANCE BEAR 25112.90-25117.10 (inside) | RESISTANCE BEAR 81773.49-81787.75 (inside) | MITIGATED | BOTH_STOPPED=11, FVG_EXIT_KEEPS_OPEN=2 |
| 02:41 PM | 25111.75 · 25496.30/25059.90 | 81748.47 · 82940.27/81577.31 | RESISTANCE BEAR 25102.20-25114.35 (inside) | SUPPORT BULL 81740.89-81753.01 (inside) | MITIGATED | BOTH_OPEN=1, BOTH_STOPPED=11, FVG_EXIT_KEEPS_OPEN=2 |
| 02:44 PM | 25105.80 · 25496.30/25059.90 | 81739.59 · 82940.27/81577.31 | RESISTANCE BEAR 25102.20-25114.35 (inside) | RESISTANCE BEAR 81719.56-81752.09 (inside) | MITIGATED | BOTH_OPEN=2, BOTH_STOPPED=10, FVG_EXIT_KEEPS_OPEN=2 |
| 02:47 PM | 25101.95 · 25496.30/25059.90 | 81715.01 · 82940.27/81577.31 | SUPPORT BULL 25099.75-25110.00 (inside) | SUPPORT BULL 81710.87-81735.64 (inside) | MITIGATED | BOTH_OPEN=2, BOTH_STOPPED=10, FVG_EXIT_KEEPS_OPEN=2 |
| 02:50 PM | 25093.80 · 25496.30/25059.90 | 81697.56 · 82940.27/81577.31 | SUPPORT BULL 25085.25-25097.70 (inside) | SUPPORT BULL 81695.38-81730.34 (inside) | MITIGATED | BOTH_OPEN=2, BOTH_STOPPED=10, FVG_EXIT_KEEPS_OPEN=2 |
| 02:53 PM | 25099.90 · 25496.30/25059.90 | 81695.88 · 82940.27/81577.31 | SUPPORT BULL 25099.75-25110.00 (inside) | SUPPORT BULL 81695.38-81730.34 (inside) | MITIGATED | BOTH_OPEN=2, BOTH_STOPPED=8, FVG_EXIT_KEEPS_OPEN=2 |
| 02:56 PM | 25083.75 · 25496.30/25059.90 | 81645.48 · 82940.27/81577.31 | SUPPORT BULL 25070.60-25085.15 (inside) | SUPPORT BULL 81635.44-81651.40 (inside) | MITIGATED | BOTH_OPEN=2, BOTH_STOPPED=7, FVG_EXIT_KEEPS_OPEN=2 |
| 02:59 PM | 25082.25 · 25496.30/25059.90 | 81660.94 · 82940.27/81577.31 | RESISTANCE BEAR 25079.35-25082.40 (inside) | SUPPORT BULL 81656.97-81696.58 (inside) | MITIGATED | BOTH_OPEN=2, BOTH_STOPPED=7, FVG_EXIT_KEEPS_OPEN=2 |
| 03:02 PM | 25032.75 · 25496.30/25031.30 | 81476.30 · 82940.27/81474.34 | RESISTANCE BEAR 25050.75-25072.90 (below) | RESISTANCE BEAR 81571.82-81605.57 (below) | MITIGATED | BOTH_OPEN=2, BOTH_STOPPED=8 |
| 03:05 PM | 25039.25 · 25496.30/25027.25 | 81529.09 · 82940.27/81467.34 | RESISTANCE BEAR 25050.75-25072.90 (below) | RESISTANCE BEAR 81571.82-81605.57 (below) | MITIGATED | BOTH_OPEN=2, BOTH_STOPPED=8 |
| 03:08 PM | 25030.30 · 25496.30/25027.25 | 81475.26 · 82940.27/81465.57 | RESISTANCE BEAR 25050.75-25072.90 (below) | RESISTANCE BEAR 81501.61-81504.28 (below) | MITIGATED | BOTH_OPEN=2, BOTH_STOPPED=8 |
| 03:11 PM | 25049.50 · 25496.30/25027.25 | 81524.85 · 82940.27/81465.57 | RESISTANCE BEAR 25050.75-25072.90 (below) | SUPPORT BULL 81501.61-81509.01 (above) | MITIGATED | BOTH_OPEN=3, BOTH_STOPPED=8 |
| 03:14 PM | 25051.80 · 25496.30/25027.25 | 81561.79 · 82940.27/81465.57 | RESISTANCE BEAR 25050.75-25072.90 (inside) | SUPPORT BULL 81550.20-81559.41 (above) | MITIGATED | BOTH_OPEN=3, BOTH_STOPPED=8 |
| 03:17 PM | 25080.40 · 25496.30/25027.25 | 81645.17 · 82940.27/81465.57 | RESISTANCE BEAR 25079.35-25082.40 (inside) | SUPPORT BULL 81635.44-81651.40 (inside) | MITIGATED | BOTH_OPEN=3, BOTH_STOPPED=8 |
| 03:20 PM | 25099.75 · 25496.30/25027.25 | 81738.70 · 82940.27/81465.57 | SUPPORT BULL 25099.75-25110.00 (inside) | RESISTANCE BEAR 81719.56-81752.09 (inside) | MITIGATED | BOTH_OPEN=3, BOTH_STOPPED=8 |
| 03:24 PM | 25114.35 · 25496.30/25027.25 | 81787.79 · 82940.27/81465.57 | RESISTANCE BEAR 25102.20-25114.35 (inside) | RESISTANCE BEAR 81787.90-81816.65 (below) | MITIGATED | BOTH_OPEN=1, BOTH_STOPPED=9 |
| 03:27 PM | 25130.45 · 25496.30/25027.25 | 81828.25 · 82940.27/81465.57 | RESISTANCE BEAR 25128.90-25137.05 (inside) | RESISTANCE BEAR 81814.02-81846.15 (inside) | MITIGATED | BOTH_OPEN=1, BOTH_STOPPED=9 |
| 03:30 PM | 25149.35 · 25496.30/25027.25 | 81870.86 · 82940.27/81465.57 | RESISTANCE BEAR 25149.40-25155.25 (below) | RESISTANCE BEAR 81829.25-81889.61 (inside) | MITIGATED | BOTH_OPEN=1, BOTH_STOPPED=9 |
| 03:33 PM | 25148.00 · 25496.30/25027.25 | 81870.86 · 82940.27/81465.57 | SUPPORT BULL 25143.65-25148.00 (inside) | SUPPORT BULL 81867.26-81870.86 (inside) | MITIGATED | BOTH_OPEN=3, BOTH_STOPPED=7 |
| 03:35 PM | 25148.00 · 25496.30/25027.25 | 81870.86 · 82940.27/81465.57 | SUPPORT BULL 25143.65-25148.00 (inside) | SUPPORT BULL 81867.26-81870.86 (inside) | MITIGATED | BOTH_OPEN=3, BOTH_STOPPED=7 |

## Causal checkpoint answers (no lookahead)

| Sample (IST) | FVG acting as support / resistance right now | 2:25 PM SENSEX `M WEAK` + NIFTY M mitigation / extension | Would an aligned-FVG stop have kept a position open vs 0.5×depth? |
|---|---|---|---|
| 02:38 PM | NIFTY resistance BEAR 25112.90-25117.10 (inside, 0.0 ATR); SENSEX resistance BEAR 81773.49-81787.75 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: none in 30m | kept open 2, stopped earlier 0, both stopped 11, both open 0 of 13 evaluated |
| 02:41 PM | NIFTY resistance BEAR 25102.20-25114.35 (inside, 0.0 ATR); SENSEX support BULL 81740.89-81753.01 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:39 PM M STANDARD:MITIGATED @ 02:40 PM | kept open 2, stopped earlier 0, both stopped 11, both open 1 of 14 evaluated |
| 02:44 PM | NIFTY resistance BEAR 25102.20-25114.35 (inside, 0.0 ATR); SENSEX resistance BEAR 81719.56-81752.09 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:39 PM M STANDARD:MITIGATED @ 02:40 PM; 02:42 PM M WEAK:MITIGATED @ 02:43 PM | kept open 2, stopped earlier 0, both stopped 10, both open 2 of 14 evaluated |
| 02:47 PM | NIFTY support BULL 25099.75-25110.00 (inside, 0.0 ATR); SENSEX support BULL 81710.87-81735.64 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:39 PM M STANDARD:MITIGATED @ 02:40 PM; 02:42 PM M WEAK:MITIGATED @ 02:43 PM | kept open 2, stopped earlier 0, both stopped 10, both open 2 of 14 evaluated |
| 02:50 PM | NIFTY support BULL 25085.25-25097.70 (inside, 0.0 ATR); SENSEX support BULL 81695.38-81730.34 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:39 PM M STANDARD:MITIGATED @ 02:40 PM; 02:42 PM M WEAK:MITIGATED @ 02:43 PM | kept open 2, stopped earlier 0, both stopped 10, both open 2 of 14 evaluated |
| 02:53 PM | NIFTY support BULL 25099.75-25110.00 (inside, 0.0 ATR); SENSEX support BULL 81695.38-81730.34 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:39 PM M STANDARD:MITIGATED @ 02:40 PM; 02:42 PM M WEAK:MITIGATED @ 02:43 PM; 02:51 PM M STANDARD:MITIGATED @ 02:52 PM | kept open 2, stopped earlier 0, both stopped 8, both open 2 of 12 evaluated |
| 02:56 PM | NIFTY support BULL 25070.60-25085.15 (inside, 0.0 ATR); SENSEX support BULL 81635.44-81651.40 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:39 PM M STANDARD:MITIGATED @ 02:40 PM; 02:42 PM M WEAK:MITIGATED @ 02:43 PM; 02:51 PM M STANDARD:MITIGATED @ 02:52 PM; 02:55 PM M WEAK:OPEN_OR_UNRESOLVED | kept open 2, stopped earlier 0, both stopped 7, both open 2 of 11 evaluated |
| 02:59 PM | NIFTY resistance BEAR 25079.35-25082.40 (inside, 0.0 ATR); SENSEX support BULL 81656.97-81696.58 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:39 PM M STANDARD:MITIGATED @ 02:40 PM; 02:42 PM M WEAK:MITIGATED @ 02:43 PM; 02:51 PM M STANDARD:MITIGATED @ 02:52 PM; 02:55 PM M WEAK:EXTENDED @ 02:56 PM | kept open 2, stopped earlier 0, both stopped 7, both open 2 of 11 evaluated |
| 03:02 PM | NIFTY resistance BEAR 25050.75-25072.90 (below, 1.34 ATR); SENSEX resistance BEAR 81571.82-81605.57 (below, 2.09 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:39 PM M STANDARD:MITIGATED @ 02:40 PM; 02:42 PM M WEAK:MITIGATED @ 02:43 PM; 02:51 PM M STANDARD:MITIGATED @ 02:52 PM; 02:55 PM M WEAK:EXTENDED @ 02:56 PM; 03:00 PM M WEAK:EXTENDED @ 03:01 PM | kept open 0, stopped earlier 0, both stopped 8, both open 2 of 10 evaluated |
| 03:05 PM | NIFTY resistance BEAR 25050.75-25072.90 (below, 0.88 ATR); SENSEX resistance BEAR 81571.82-81605.57 (below, 0.95 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:39 PM M STANDARD:MITIGATED @ 02:40 PM; 02:42 PM M WEAK:MITIGATED @ 02:43 PM; 02:51 PM M STANDARD:MITIGATED @ 02:52 PM; 02:55 PM M WEAK:EXTENDED @ 02:56 PM; 03:00 PM M WEAK:EXTENDED @ 03:01 PM | kept open 0, stopped earlier 0, both stopped 8, both open 2 of 10 evaluated |
| 03:08 PM | NIFTY resistance BEAR 25050.75-25072.90 (below, 1.65 ATR); SENSEX resistance BEAR 81501.61-81504.28 (below, 0.6 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:39 PM M STANDARD:MITIGATED @ 02:40 PM; 02:42 PM M WEAK:MITIGATED @ 02:43 PM; 02:51 PM M STANDARD:MITIGATED @ 02:52 PM; 02:55 PM M WEAK:EXTENDED @ 02:56 PM; 03:00 PM M WEAK:EXTENDED @ 03:01 PM | kept open 0, stopped earlier 0, both stopped 8, both open 2 of 10 evaluated |
| 03:11 PM | NIFTY resistance BEAR 25050.75-25072.90 (below, 0.1 ATR); SENSEX support BULL 81501.61-81509.01 (above, 0.34 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:42 PM M WEAK:MITIGATED @ 02:43 PM; 02:51 PM M STANDARD:MITIGATED @ 02:52 PM; 02:55 PM M WEAK:EXTENDED @ 02:56 PM; 03:00 PM M WEAK:EXTENDED @ 03:01 PM | kept open 0, stopped earlier 0, both stopped 8, both open 3 of 11 evaluated |
| 03:14 PM | NIFTY resistance BEAR 25050.75-25072.90 (inside, 0.0 ATR); SENSEX support BULL 81550.20-81559.41 (above, 0.05 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:51 PM M STANDARD:MITIGATED @ 02:52 PM; 02:55 PM M WEAK:EXTENDED @ 02:56 PM; 03:00 PM M WEAK:EXTENDED @ 03:01 PM | kept open 0, stopped earlier 0, both stopped 8, both open 3 of 11 evaluated |
| 03:17 PM | NIFTY resistance BEAR 25079.35-25082.40 (inside, 0.0 ATR); SENSEX support BULL 81635.44-81651.40 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:51 PM M STANDARD:MITIGATED @ 02:52 PM; 02:55 PM M WEAK:EXTENDED @ 02:56 PM; 03:00 PM M WEAK:EXTENDED @ 03:01 PM | kept open 0, stopped earlier 0, both stopped 8, both open 3 of 11 evaluated |
| 03:20 PM | NIFTY support BULL 25099.75-25110.00 (inside, 0.0 ATR); SENSEX resistance BEAR 81719.56-81752.09 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:51 PM M STANDARD:MITIGATED @ 02:52 PM; 02:55 PM M WEAK:EXTENDED @ 02:56 PM; 03:00 PM M WEAK:EXTENDED @ 03:01 PM | kept open 0, stopped earlier 0, both stopped 8, both open 3 of 11 evaluated |
| 03:24 PM | NIFTY resistance BEAR 25102.20-25114.35 (inside, 0.0 ATR); SENSEX resistance BEAR 81787.90-81816.65 (below, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:55 PM M WEAK:EXTENDED @ 02:56 PM; 03:00 PM M WEAK:EXTENDED @ 03:01 PM | kept open 0, stopped earlier 0, both stopped 9, both open 1 of 10 evaluated |
| 03:27 PM | NIFTY resistance BEAR 25128.90-25137.05 (inside, 0.0 ATR); SENSEX resistance BEAR 81814.02-81846.15 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 02:55 PM M WEAK:EXTENDED @ 02:56 PM; 03:00 PM M WEAK:EXTENDED @ 03:01 PM | kept open 0, stopped earlier 0, both stopped 9, both open 1 of 10 evaluated |
| 03:30 PM | NIFTY resistance BEAR 25149.40-25155.25 (below, 0.0 ATR); SENSEX resistance BEAR 81829.25-81889.61 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: 03:00 PM M WEAK:EXTENDED @ 03:01 PM | kept open 0, stopped earlier 0, both stopped 9, both open 1 of 10 evaluated |
| 03:33 PM | NIFTY support BULL 25143.65-25148.00 (inside, 0.0 ATR); SENSEX support BULL 81867.26-81870.86 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: none in 30m | kept open 0, stopped earlier 0, both stopped 7, both open 3 of 10 evaluated |
| 03:35 PM | NIFTY support BULL 25143.65-25148.00 (inside, 0.0 ATR); SENSEX support BULL 81867.26-81870.86 (inside, 0.0 ATR) | SENSEX 14:25 M WEAK = MITIGATED (close back above neck 02:26 PM, low < base also at 02:26 PM) · NIFTY M: none in 30m | kept open 0, stopped earlier 0, both stopped 7, both open 3 of 10 evaluated |

## Final W/M + FVG state at the close

### NIFTY

Last 1m bar: **03:34 PM**, close **25148.00**, session H/L **25496.30 / 25027.25**, day change **-126.85 pts (-0.50%)** from previous close 25274.85; ATR(14) 8.56.

W/M candidates with grade WEAK–PLATINUM whose breakout occurred in the last 30 minutes:

| Breakout (IST) | Kind | Grade / tier | Base | Neckline | Depth | Depth ATR | Margin ATR | Aligned FVG count | Post-breakout state |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| 03:10 PM | W | GOLD | 25027.25 | 25047.65 | 20.40 | 1.64 | 0.15 | 1 | EXTENDED |
| 03:17 PM | W | WEAK | 25027.25 | 25082.25 | 55.00 | 4.11 | 0.56 | 3 | EXTENDED |
| 03:20 PM | W | WEAK | 25071.35 | 25102.40 | 31.05 | 2.77 | 0.91 | 5 | EXTENDED |
| 03:25 PM | W | WEAK | 25028.10 | 25126.35 | 98.25 | 7.90 | 0.34 | 6 | EXTENDED |
| 03:26 PM | W | WEAK | 25027.25 | 25132.00 | 104.75 | 7.82 | 0.44 | 7 | EXTENDED |

Nearest BULL FVG: **BULL 25143.65-25148.00 (inside, 0.0 pts)** (gap 4.35 pts at 03:28 PM). Nearest BEAR FVG: **BEAR 25132.15-25147.25 (above, 0.75 pts)** (gap 15.10 pts at 01:05 PM).
Active level: **SUPPORT** — BULL 25143.65-25148.00, price inside the zone, 0.0 pts (0.0 ATR) from nearest edge, gap 4.35 pts (0.51 ATR), formed 03:28 PM; last 10 bars touched the zone 7 times with 6 reaction closes.

### SENSEX

Last 1m bar: **03:34 PM**, close **81870.86**, session H/L **82940.27 / 81465.57**, day change **-311.12 pts (-0.38%)** from previous close 82181.98; ATR(14) 28.21.

W/M candidates with grade WEAK–PLATINUM whose breakout occurred in the last 30 minutes:

| Breakout (IST) | Kind | Grade / tier | Base | Neckline | Depth | Depth ATR | Margin ATR | Aligned FVG count | Post-breakout state |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| 03:11 PM | W | STANDARD | 81465.57 | 81549.64 | 84.07 | 1.90 | 0.38 | 1 | EXTENDED |
| 03:15 PM | W | WEAK | 81467.34 | 81636.73 | 169.39 | 3.54 | 0.22 | 0 | EXTENDED |
| 03:17 PM | W | WEAK | 81552.43 | 81663.96 | 111.53 | 2.33 | 0.90 | 3 | EXTENDED |
| 03:19 PM | W | WEAK | 81602.50 | 81734.25 | 131.75 | 3.91 | 0.09 | 5 | EXTENDED |
| 03:20 PM | W | WEAK | 81602.50 | 81754.80 | 152.30 | 4.52 | 0.69 | 5 | EXTENDED |
| 03:25 PM | W | WEAK | 81467.34 | 81809.61 | 342.27 | 7.19 | 0.46 | 6 | EXTENDED |

Nearest BULL FVG: **BULL 81867.26-81870.86 (inside, 0.0 pts)** (gap 3.60 pts at 03:28 PM). Nearest BEAR FVG: **BEAR 81829.25-81889.61 (inside, 0.0 pts)** (gap 60.36 pts at 01:05 PM).
Active level: **SUPPORT** — BULL 81867.26-81870.86, price inside the zone, 0.0 pts (0.0 ATR) from nearest edge, gap 3.6 pts (0.13 ATR), formed 03:28 PM; last 10 bars touched the zone 8 times with 6 reaction closes.

### 2:25 PM SENSEX `M WEAK` and afternoon NIFTY M formations

- SENSEX `M WEAK` breakout 02:25 PM: base **81801.36**, neckline **81691.05**, final state **MITIGATED**; first close back above neckline 02:26 PM, first low below base 02:26 PM; post-breakout low 81465.57, high 81887.21; close vs neckline **above**, vs base **below**.
- NIFTY M states (last 90 min, causal): 02:39 PM M STANDARD MITIGATED (mitigated 02:40 PM); 02:42 PM M WEAK MITIGATED (mitigated 02:43 PM); 02:51 PM M STANDARD MITIGATED (mitigated 02:52 PM); 02:55 PM M WEAK EXTENDED (extended 02:56 PM); 03:00 PM M WEAK EXTENDED (extended 03:01 PM).

## Stop-placement hypothesis: aligned FVG exit vs current 0.5×depth stop

Rule evaluated causally on each snapshot: current stop = `spot − 0.5×depth` (W) or `spot + 0.5×depth` (M), matching `signals.json`; alternative stop = `nearest aligned FVG edge − 0.10×ATR(14)` below a BULL zone (W) or `+ 0.10×ATR(14)` above a BEAR zone (M), using only FVGs confirmed at or before the signal bar. Intrabar high/low stop trigger, bars strictly after the breakout up to that checkpoint. No 0.5R partial or runner scaling is applied in this isolated stop comparison.

Checkpoint verdict tally (each checkpoint × evaluated signal): **BOTH_OPEN** = 40, **BOTH_STOPPED** = 171, **FVG_EXIT_KEEPS_OPEN** = 16.

| Signal (IST) | Sym | Kind / grade | Entry | 0.5×depth stop · first hit | Aligned FVG stop · first hit | Verdict | 0.5× pts vs FVG pts if stopped |
|---|---|---|---:|---|---|---|---:|
| 01:43 PM | SENSEX | M / STANDARD | 81589.56 | 81612.21 · 01:44 PM | 81624.69 (SESSION) · 01:45 PM | BOTH_STOPPED | -22.65 vs -35.13 |
| 01:50 PM | NIFTY | W / PLATINUM | 25083.45 | 25074.20 · 01:53 PM | 25078.53 (SESSION) · 01:53 PM | BOTH_STOPPED | -9.25 vs -4.92 |
| 01:50 PM | SENSEX | W / PLATINUM | 81647.96 | 81626.31 · 01:53 PM | 81610.48 (SECOND_LEG) · 01:54 PM | BOTH_STOPPED | -21.65 vs -37.48 |
| 01:51 PM | NIFTY | W / GOLD | 25089.40 | 25078.58 · 01:53 PM | 25078.54 (SECOND_LEG) · 01:53 PM | BOTH_STOPPED | -10.82 vs -10.86 |
| 01:54 PM | NIFTY | M / GOLD | 25061.35 | 25070.52 · 01:56 PM | 25081.68 (SECOND_LEG) · 01:58 PM | BOTH_STOPPED | -9.17 vs -20.33 |
| 01:58 PM | SENSEX | W / APEX | 81663.12 | 81653.94 · 02:03 PM | 81596.89 (SECOND_LEG) · 03:00 PM | BOTH_STOPPED | -9.18 vs -66.23 |
| 02:21 PM | NIFTY | W / PLATINUM | 25110.00 | 25099.38 · 02:25 PM | 25099.18 (SESSION) · 02:25 PM | BOTH_STOPPED | -10.62 vs -10.82 |
| 02:39 PM | NIFTY | M / STANDARD | 25106.80 | 25115.30 · 02:40 PM | 25110.49 (SESSION) · 02:40 PM | BOTH_STOPPED | -8.50 vs -3.69 |
| 02:39 PM | SENSEX | M / GOLD | 81750.20 | 81778.61 · 03:20 PM | 81790.70 (SECOND_LEG) · 03:21 PM | BOTH_STOPPED | -28.41 vs -40.50 |
| 02:51 PM | NIFTY | M / STANDARD | 25089.05 | 25098.50 · 02:52 PM | 25095.71 (SESSION) · 02:52 PM | BOTH_STOPPED | -9.45 vs -6.66 |
| 02:55 PM | NIFTY | M / STANDARD | 25074.25 | 25095.88 · 03:18 PM | 25115.49 (SECOND_LEG) · 03:20 PM | BOTH_STOPPED | -21.62 vs -41.24 |
| 02:55 PM | SENSEX | M / STANDARD | 81612.31 | 81676.11 · 03:16 PM | 81615.44 (SESSION) · 02:56 PM | BOTH_STOPPED | -63.80 vs -3.13 |
| 03:10 PM | NIFTY | W / GOLD | 25049.50 | 25039.30 · — | 25035.09 (SECOND_LEG) · — | BOTH_OPEN | -10.20 vs -14.41 |
| 03:11 PM | SENSEX | W / STANDARD | 81569.90 | 81527.86 · — | 81496.96 (SECOND_LEG) · — | BOTH_OPEN | -42.04 vs -72.94 |
| 12:56 PM | SENSEX | W / STANDARD | 81922.29 | 81898.67 · 12:59 PM | 81891.02 (SECOND_LEG) · 01:00 PM | BOTH_STOPPED | -23.62 vs -31.27 |

## Actual classified day net (`reports/today-w-patterns/signals.json`, read-only)

`signals.json` status timestamp: **30 Dec 2026, 03:33 PM IST** (feed upstox (live)); **41 classified signals**, statuses {'CLOSED': 41}, exit reasons {'0.5R + 1.5R': 12, 'STOP': 19, '0.5R banked, STOP': 10}.

| Symbol | Signals | Realized pts | Realized P&L ₹ |
|---|---:|---:|---:|
| NIFTY | 25 | -0.63 | -202.7 |
| SENSEX | 16 | 312.06 | 4,265.8 |
| **Total** | **41** | **311.43** | **4,063.1** |

Winning signals: **12**, losing/flat: **29** (29 negative). Best: NIFTY M STANDARD 10:15 AM ₹2,223.6; SENSEX M STANDARD 10:15 AM ₹1,963.8; SENSEX W STANDARD 03:11 PM ₹1,169.5. Worst: NIFTY M PLATINUM 09:52 AM ₹-683.8; SENSEX M PLATINUM 09:52 AM ₹-583.5; NIFTY M GOLD 09:50 AM ₹-510.7.

## Honest conclusion on the afternoon tape

- The afternoon tape was a mean-reverting grind inside overlapping 1m FVGs rather than a clean directional expansion: by the final snapshot NIFTY 25148.00 vs session H/L 25496.30/25027.25 and SENSEX 81870.86 vs 82940.27/81465.57. Price repeatedly entered and rejected the nearest BULL/BEAR zones, so the 'active' FVG role flipped with the last bar.
- The 2:25 PM SENSEX `M WEAK` (81801.36 base / 81691.05 neckline) was **mitigated** almost immediately: the close recovered above the neckline at 02:26 PM and the bar also printed above the base, i.e. the bearish breakout was fully absorbed rather than extended. NIFTY M structures in the same window show the same two-sided whipsaw in the checkpoint table.
- On the isolated stop comparison, an aligned-FVG stop **kept a position open** in 16 checkpoint-signal pairs where the 0.5×depth stop was hit, **stopped earlier** in 0, and **both stops were hit** in 171. Across the 15 distinct evaluated signals, the FVG stop was **tighter** than 0.5×depth in 4 and **wider** in 11; representative point differences when both hit: NIFTY 01:50 PM +4.33 pts; NIFTY 01:51 PM -0.04 pts. In a tape that whipsaws through tight stops, the wider FVG stop helps only when an early 0.5×depth stop is a false exit followed by recovery; it hurts when price continues through both zones (the day's classified net shows 19 STOP exits and only 12 `0.5R + 1.5R` winners).
- Classified day net from `signals.json` is **₹4,063.1 (311.43 pts)** across 41 CLOSED signals (12 winners / 29 non-winners; 12 full `0.5R + 1.5R` hits, 19 pure STOPs, 10 partial-banked STOPs), driven by SENSEX while NIFTY finished slightly negative. The afternoon tape (2:30–3:30 PM IST) was a two-sided FVG grind that ultimately rallied into the close (NIFTY 25148.00, SENSEX 81870.86), so the day's positive net came from earlier directional legs plus late recovery, **not** from clean afternoon FVG-stop behaviour. This single session does **not** validate a blanket switch from 0.5×depth to aligned-FVG exits: wider FVG stops kept some early stopped-out winners alive but let other losers run farther before exiting. Any FVG-based stop needs a volatility-aware buffer, a direction/regime gate, and multi-day out-of-sample testing before replacing the 0.5×depth rule.

### Evidence files

- Causal snapshots: `/workspaces/test-rag/.agent-artifacts/w-m-research/live_research_snapshots.jsonl`
- Watcher + report generator: `/workspaces/test-rag/.agent-artifacts/w-m-research/live_research_watcher.py`, `live_research_report.py`
