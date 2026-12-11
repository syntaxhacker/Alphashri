# DEEPDIVE_DAYS — intraday anatomy of archetype sessions (descriptive, n=9)

_Hypothesis generation only. Hand-picked days, no statistical power, no edge claimed. Selection was by realised shape (rules S1-S9 in JSON), never by strategy P&L. Session VWAP is an equal-weight time proxy except where real volume exists (marked). HOLDOUT never touched._

## 2024-06-04 — trend [OOS]
- OHLC: O 23179.5 H 23179.5 L 21281.5 C 21996.5 (prevC 23306.0) | gap -126.5 (-0.546%) | O->C -1183.0 | range 1898.0 (8.188%) | body/range 0.62
- VIX: open 20.94 / min 18.8 / max 31.71 / close 25.89 (open pctile 0.841) | expiry=False
- 15m path: 09:15 22481.1 | 09:30 22584.2 | 09:45 22783.6 | 10:00 22833.9 | 10:15 22735.2 | 10:30 22554.0 | 10:45 22335.7 | 11:00 22095.1 | 11:15 22245.1 | 11:30 22127.7 | 11:45 21888.3 | 12:00 21591.9 | 12:15 21294.1 | 12:30 21794.3 | 12:45 21887.8 | 13:00 21944.8 | 13:15 22005.2 | 13:30 22071.5 | 13:45 22239.7 | 14:00 22061.0 | 14:15 21909.8 | 14:30 21989.8 | 14:45 21800.8 | 15:00 21949.7 | 15:15 21996.5
- VWAP (time-proxy(volume=0)): close 22155.8, above-frac 0.15, crosses 4
- Swing highs: 09:55@22880.8; 10:10@22833.9; 11:35@22293.2; 12:55@22005.5; 13:25@22127.5; 13:50@22271.7; 14:30@22090.0; 14:45@22048.7
- Swing lows: 09:30@22389.8; 10:20@22642.5; 11:05@22000.6; 11:20@22052.3; 12:25@21281.5; 13:30@21927.8; 14:05@21948.3; 14:20@21883.5
- Sweeps: 09:15 swept PDL 23062 (low 22724.8)
- ICT illustration: {"date": "2024-06-04", "setup": "PDL-sweep-long", "sweep_bar": "09:15", "mss": null, "note": "no MSS after sweep; sweep failed to reclaim"}
- Observation: Structure described it best (staircase of same-direction pivots, pullbacks never took the prior pivot); VWAP failed as a magnet (price held one side all day); ICT sweep entries would have been run over.

## 2018-04-19 — range [OOS2]
- OHLC: O 10563.7 H 10572.2 L 10546.2 C 10567.2 (prevC 10537.6) | gap 26.1 (0.247%) | O->C 3.5 | range 26.0 (0.246%) | body/range 0.13
- VIX: open 14.11 / min 12.5 / max 14.11 / close 13.7 (open pctile 0.407) | expiry=True
- 15m path: 09:15 10562.5 | 09:30 10563.8 | 09:45 10555.0 | 10:00 10556.3 | 10:15 10563.0 | 10:30 10563.0 | 10:45 10563.3 | 11:00 10557.8 | 11:15 10564.1 | 11:30 10560.2 | 11:45 10552.9 | 12:00 10556.0 | 12:15 10559.2 | 12:30 10556.8 | 12:45 10562.4 | 13:00 10559.5 | 13:15 10551.8 | 13:30 10561.0 | 13:45 10563.5 | 14:00 10556.1 | 14:15 10551.0 | 14:30 10556.3 | 14:45 10555.5 | 15:00 10563.3 | 15:15 10568.1 | 15:30 10567.2
- VWAP (time-proxy(volume=0)): close 10559.3, above-frac 0.47, crosses 25
- Swing highs: 09:30@10566.9; 09:45@10564.8; 10:15@10564.1; 10:35@10567.2; 10:50@10568.5; 11:25@10566.2; 12:30@10562.5; 13:00@10566.5
- Swing lows: 10:05@10547.1; 11:10@10550.2; 11:35@10557.4; 12:05@10546.2; 12:35@10553.2; 13:30@10547.9; 14:00@10553.6; 14:30@10550.2
- Sweeps: none vs prior day H/L
- ICT illustration: n/a (no clean sweep->MSS->OB on this day)
- Observation: VWAP described it best (magnet, many crosses); structure failed (pivots chopped, both-side sweeps); ICT sequences whipsawed.

## 2026-04-01 — high-VIX [IS]
- OHLC: O 22899.0 H 22941.3 L 22618.6 C 22703.2 (prevC 22379.2) | gap 519.8 (2.27%) | O->C -195.8 | range 322.7 (1.409%) | body/range 0.61
- VIX: open 27.89 / min 23.65 / max 27.89 / close 24.87 (open pctile 0.959) | expiry=False
- 15m path: 09:15 22929.8 | 09:30 22855.0 | 09:45 22893.2 | 10:00 22868.8 | 10:15 22796.5 | 10:30 22807.5 | 10:45 22770.8 | 11:00 22763.8 | 11:15 22790.1 | 11:30 22799.2 | 11:45 22775.9 | 12:00 22859.3 | 12:15 22832.8 | 12:30 22834.6 | 12:45 22862.0 | 13:00 22883.3 | 13:15 22808.0 | 13:30 22675.2 | 13:45 22703.7 | 14:00 22753.0 | 14:15 22733.4 | 14:30 22662.7 | 14:45 22647.8 | 15:00 22671.7 | 15:15 22703.2
- VWAP (real-volume): close 22793.2, above-frac 0.32, crosses 9
- Swing highs: 09:30@22937.7; 10:00@22941.3; 10:45@22820.2; 11:10@22791.7; 11:40@22822.7; 12:10@22864.6; 12:45@22881.1; 13:15@22898.0
- Swing lows: 09:35@22824.2; 10:25@22771.7; 11:05@22738.2; 11:55@22736.6; 12:35@22816.5; 13:40@22648.3; 14:00@22688.2; 14:45@22618.6
- Sweeps: 09:15 swept PDH 22714 (high 22902.2)
- ICT illustration: n/a (no clean sweep->MSS->OB on this day)
- Observation: Structure + wide-range bars described it best; VWAP failed (crosses are gap-driven, not mean-reversion); ICT sweeps need wider confirmation here.

## 2025-12-29 — low-VIX [IS]
- OHLC: O 26063.3 H 26106.8 L 25920.3 C 25949.8 (prevC 26047.7) | gap 15.7 (0.06%) | O->C -113.5 | range 186.5 (0.716%) | body/range 0.61
- VIX: open 9.15 / min 9.05 / max 9.77 / close 9.74 (open pctile 0.0) | expiry=False
- 15m path: 09:15 26053.0 | 09:30 26080.4 | 09:45 26037.2 | 10:00 26034.5 | 10:15 26028.0 | 10:30 26003.4 | 10:45 26005.0 | 11:00 25983.7 | 11:15 25975.0 | 11:30 25976.0 | 11:45 25977.7 | 12:00 25979.9 | 12:15 25971.2 | 12:30 25959.7 | 12:45 25961.5 | 13:00 25954.3 | 13:15 25948.1 | 13:30 25940.4 | 13:45 25950.5 | 14:00 25943.3 | 14:15 25954.8 | 14:30 25936.1 | 14:45 25934.2 | 15:00 25944.0 | 15:15 25949.8
- VWAP (real-volume): close 25985.9, above-frac 0.05, crosses 2
- Swing highs: 09:45@26087.2; 10:25@26037.8; 11:30@25978.1; 11:50@25990.1; 12:10@25988.1; 13:10@25972.0; 13:50@25958.3; 14:10@25961.0
- Swing lows: 10:45@25997.6; 11:20@25964.8; 12:05@25969.0; 12:50@25952.2; 13:15@25938.8; 13:40@25930.5; 14:15@25924.7; 14:55@25920.3
- Sweeps: 10:40 swept PDL 26009 (low 26000.4)
- ICT illustration: n/a (no clean sweep->MSS->OB on this day)
- Observation: VWAP/structure both half-true on tiny ranges; nothing described it well — costs dominate days like this; ICT triggers mostly absent.

## 2020-03-19 — expiry [OOS2]
- OHLC: O 8063.3 H 8575.5 L 7832.6 C 8267.9 (prevC 8539.3) | gap -476.0 (-5.903%) | O->C 204.6 | range 742.9 (9.213%) | body/range 0.28
- VIX: open 63.96 / min 63.1 / max 73.34 / close 71.97 (open pctile 0.996) | expiry=True
- 15m path: 09:15 7941.1 | 09:30 7967.1 | 09:45 7940.4 | 10:00 8018.9 | 10:15 7962.9 | 10:30 7972.3 | 10:45 8039.9 | 11:00 8360.5 | 11:15 8216.6 | 11:30 8269.8 | 11:45 8196.9 | 12:00 8156.4 | 12:15 8246.0 | 12:30 8195.9 | 12:45 8271.5 | 13:00 8304.8 | 13:15 8279.6 | 13:30 8256.0 | 13:45 8478.2 | 14:00 8552.9 | 14:15 8437.1 | 14:30 8367.5 | 14:45 8313.4 | 15:00 8258.5 | 15:15 8267.9
- VWAP (time-proxy(volume=0)): close 8202.9, above-frac 0.95, crosses 3
- Swing highs: 09:45@7998.2; 10:10@8074.1; 10:30@8014.1; 11:15@8390.5; 11:35@8339.8; 12:25@8267.0; 13:05@8392.4; 13:30@8329.1
- Swing lows: 09:25@7832.6; 09:50@7913.4; 10:30@7954.8; 12:05@8117.9; 12:35@8166.2; 13:15@8227.2; 13:35@8250.0; 14:40@8320.8
- Sweeps: 09:15 swept PDL 8407 (low 7937.1)
- ICT illustration: n/a (no clean sweep->MSS->OB on this day)
- Observation: Session shape + pin/close location described it best; morning structure failed (chop before the afternoon move); ICT only readable late.

## 2021-02-01 — gap-and-go [OOS2]
- OHLC: O 13766.0 H 14336.3 L 13661.8 C 14335.5 (prevC 13660.8) | gap 105.2 (0.764%) | O->C 569.5 | range 674.5 (4.9%) | body/range 0.84
- VIX: open 25.34 / min 22.6 / max 25.93 / close 23.55 (open pctile 0.944) | expiry=False
- 15m path: 09:15 13711.1 | 09:30 13683.2 | 09:45 13726.8 | 10:00 13746.7 | 10:15 13729.3 | 10:30 13772.7 | 10:45 13778.8 | 11:00 13760.9 | 11:15 13849.5 | 11:30 13850.8 | 11:45 13874.2 | 12:00 13807.5 | 12:15 13864.5 | 12:30 13845.0 | 12:45 14083.2 | 13:00 14021.8 | 13:15 14152.3 | 13:30 14186.4 | 13:45 14158.2 | 14:00 14145.9 | 14:15 14202.7 | 14:30 14283.2 | 14:45 14269.7 | 15:00 14269.9 | 15:15 14335.5
- VWAP (time-proxy(volume=0)): close 13954.2, above-frac 0.91, crosses 1
- Swing highs: 10:05@13756.7; 10:25@13762.2; 11:00@13793.8; 11:30@13858.2; 11:50@13906.1; 12:30@13877.0; 13:00@14113.5; 13:45@14214.8
- Swing lows: 09:45@13661.8; 10:30@13721.8; 11:05@13750.5; 12:15@13778.3; 12:45@13825.1; 13:10@13991.0; 14:05@14111.8; 14:55@14230.9
- Sweeps: 12:50 swept PDH 13967 (high 13986.5)
- ICT illustration: n/a (no clean sweep->MSS->OB on this day)
- Observation: Structure (gap direction = trend direction, shallow pullbacks) described it best; VWAP-fade failed all day; ICT long entries after first pullback were the readable ones.

## 2020-03-13 — gap-and-fade [OOS2]
- OHLC: O 9107.6 H 10159.4 L 8555.1 C 10020.5 (prevC 9630.6) | gap -523.0 (-5.743%) | O->C 912.9 | range 1604.2 (17.614%) | body/range 0.57
- VIX: open 41.16 / min 41.16 / max 59.48 / close 51.25 (open pctile 0.987) | expiry=False
- 15m path: 09:15 8651.0 | 10:15 9101.6 | 10:30 9489.8 | 10:45 9461.5 | 11:00 9560.2 | 11:15 9574.9 | 11:30 9483.0 | 11:45 9591.6 | 12:00 9699.6 | 12:15 9771.5 | 12:30 9776.5 | 12:45 9909.0 | 13:00 9998.3 | 13:15 9964.5 | 13:30 10026.1 | 13:45 9998.2 | 14:00 9970.5 | 14:15 9803.1 | 14:30 9867.2 | 14:45 9950.1 | 15:00 9971.6 | 15:15 10020.5
- VWAP (time-proxy(volume=0)): close 9731.6, above-frac 0.97, crosses 1
- Swing highs: 10:50@9750.0; 11:10@9658.9; 12:35@9900.4; 13:10@10126.3; 13:35@10159.4; 14:10@10013.8; 15:00@9975.2
- Swing lows: 10:20@8555.1; 10:55@9367.6; 11:15@9519.4; 11:35@9451.6; 13:25@9933.4; 14:00@9932.6; 14:35@9733.4
- Sweeps: 09:15 swept PDL 9508 (low 8750.0); 13:05 swept PDH 10041 (high 10072.6)
- ICT illustration: {"date": "2020-03-13", "setup": "PDL-sweep-long", "sweep_bar": "09:15", "mss_bar": "10:30", "order_block": "10:25 low 9016.6", "excursion_pts": 1057.8, "note": "long: sweep low -> close over pre-sweep high -> OB; excursion to session-best high"}
- Observation: VWAP magnet + failed-breakout structure described it best; gap-continuation failed; ICT short after the first MSS down was the textbook illustration.

## 2017-08-02 — sweep-reversal [OOS2]
- OHLC: O 10126.4 H 10127.6 L 10058.1 C 10058.1 (prevC 10120.3) | gap 6.1 (0.06%) | O->C -68.3 | range 69.5 (0.686%) | body/range 0.98
- VIX: open 12.08 / min 11.67 / max 12.15 / close 12.15 (open pctile 0.167) | expiry=False
- 15m path: 09:15 10118.5 | 09:30 10113.8 | 09:45 10109.0 | 10:00 10108.1 | 10:15 10111.5 | 10:30 10099.5 | 10:45 10092.8 | 11:00 10100.4 | 11:15 10100.0 | 11:30 10098.2 | 11:45 10100.8 | 12:00 10099.7 | 12:15 10100.4 | 12:30 10097.4 | 12:45 10094.0 | 13:00 10090.3 | 13:15 10094.8 | 13:30 10100.3 | 13:45 10096.1 | 14:00 10092.7 | 14:15 10092.7 | 14:30 10087.0 | 14:45 10077.0 | 15:00 10091.5 | 15:15 10058.1
- VWAP (time-proxy(volume=0)): close 10098.0, above-frac 0.01, crosses 2
- Swing highs: 09:45@10115.8; 10:05@10110.5; 10:25@10111.7; 10:50@10100.7; 11:10@10101.5; 11:25@10100.0; 12:00@10106.0; 12:30@10101.3
- Swing lows: 09:30@10106.8; 10:00@10107.2; 10:20@10105.2; 10:55@10092.8; 11:00@10092.8; 11:15@10097.8; 11:35@10096.5; 12:25@10098.0
- Sweeps: 15:25 swept PDL 10067 (low 10058.1); 09:15 swept PDH 10127 (high 10127.6)
- ICT illustration: {"date": "2017-08-02", "setup": "PDH-sweep-short", "sweep_bar": "09:15", "mss_bar": "09:20", "order_block": "09:15 high 10127.6", "excursion_pts": 63.4, "note": "short: sweep high -> close under pre-sweep low -> OB; excursion to session-best low"}
- Observation: ICT sequence (sweep -> MSS -> OB) described it best; early structure failed (first pivots were the liquidity); VWAP confirmed only after the reclaim.

## 2026-02-03 — real-volume [IS]
- OHLC: O 26308.0 H 26341.2 L 25641.3 C 25714.8 (prevC 25079.9) | gap 1228.1 (4.668%) | O->C -593.2 | range 699.9 (2.66%) | body/range 0.85
- VIX: open 13.87 / min 11.85 / max 15.47 / close 13.04 (open pctile 0.379) | expiry=True
- 15m path: 09:15 25786.2 | 09:30 25727.3 | 09:45 25702.6 | 10:00 25671.0 | 10:15 25771.2 | 10:30 25798.3 | 10:45 25780.1 | 11:00 25784.2 | 11:15 25815.8 | 11:30 25851.5 | 11:45 25847.8 | 12:00 25836.5 | 12:15 25786.5 | 12:30 25796.0 | 12:45 25795.6 | 13:00 25790.3 | 13:15 25771.0 | 13:30 25800.8 | 13:45 25770.3 | 14:00 25775.2 | 14:15 25768.9 | 14:30 25746.6 | 14:45 25778.0 | 15:00 25717.8 | 15:15 25714.8
- VWAP (real-volume): close 25798.5, above-frac 0.43, crosses 4
- Swing highs: 09:50@25793.1; 10:35@25821.7; 11:00@25810.5; 11:35@25863.2; 12:00@25851.8; 13:05@25811.5; 13:45@25811.8; 14:10@25786.7
- Swing lows: 09:45@25675.2; 10:05@25641.3; 10:50@25746.7; 11:10@25765.5; 12:05@25813.2; 12:35@25767.5; 12:50@25780.1; 13:10@25786.4
- Sweeps: 09:15 swept PDH 25108 (high 26341.2)
- ICT illustration: n/a (no clean sweep->MSS->OB on this day)
- Observation: Real-volume VWAP described the afternoon best; morning structure was noisy; ICT illustration mixed — volume divergence at the highs is the testable bit.

## HYPOTHESES (testable on larger samples with the honest engine, NOT on these days)

- H1 (VWAP-magnet): days with >=8 time-VWAP crosses have smaller close-to-VWAP distance at 15:15 than days with <=3 crosses — test mean |C-VWAP| by cross-bucket on full sample.
- H2 (one-side VWAP): when price holds one side of session VWAP for the full first hour, the close is on the same side >60% of days — test first-hour side persistence vs close side.
- H3 (gap-and-go): gaps >0.4% whose first-30m range holds (no close beyond gap-side extreme) close in gap direction more often than gaps that break it — test conditional hit-rate.
- H4 (gap-fade + VWAP): gap days that touch session VWAP before 11:00 revert toward VWAP/close-opposite more often than gap days that never touch it — test touch-vs-no-touch split.
- H5 (sweep-reclaim): 5m sweep of PDL/PDH followed by a close back inside within 4 bars is followed by a move to the opposite session extreme more often than sweeps without reclaim — test reclaim-conditioned excursion.
- H6 (MSS confirmation): sweep + MSS (close beyond last opposite pivot) has a larger median excursion to session end than sweep-without-MSS — test paired excursion distributions.
- H7 (expiry afternoon): expiry days concentrate more of their range in the post-13:00 window than non-expiry weekdays — test range-share distributions E vs N.
- H8 (VIX regimes): high-VIX-open days (top decile) have larger day ranges AND fewer VWAP crosses per 100pts than low-VIX days — test range and cross-density by VIX decile.
- H9 (volume divergence, VOLWINDOW only): new session highs on falling 5m volume are followed by a 30-bar pullback to VWAP more often than highs on rising volume — test on real-volume window.
- H10 (first-hour range): days whose first-hour range exceeds 60% of the full-day range tend to close near the day extreme (trend), else mid-range (chop) — test FH-share vs close-location quintiles.

_End. Next step for the fleet: pick H-items and test each on IS+OOS with pre-registered rules._
