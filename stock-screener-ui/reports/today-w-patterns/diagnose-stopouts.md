# Afternoon W/M stop-out diagnosis — 30 Dec 2026

**Snapshot:** 30 Dec 2026, 02:29 PM IST (signals.json) · Upstox 1m intraday + historical v3 through 30 Dec 2026, 02:33 PM IST · generated 30 Dec 2026, 02:34 PM IST · advisory research only, no orders or DB writes.

## Verdict

**Both — but the dominant cause is structural, not an exceptional chop day; three real code defects made the reported outcome materially worse.**

- **Structural (primary):** every live signal uses `stop = entry ∓ 0.5 × depth`. On 30 Dec afternoon the median stop distance was **0.8115 × 1m ATR(14)** (range 0.3023–1.0218), while median 1m bar range was **0.9699 ATR (NIFTY, 10.50 pts)** and **0.9304 ATR (SENSEX, 27.18 pts)** — the stop sits *inside one normal 1m bar*. 10 of 10 stop bars had a range ≥ the stop distance; 3 of 10 stops hit on the very first bar after the breakout. 1m noise on 30 Dec was **not abnormal** versus the six prior sessions (NIFTY median range/ATR 0.872–0.965 vs 0.970 today; SENSEX 0.854–1.013 vs 0.930). The same afternoon window in the 6-day simulation stopped out **51/65 (78.5%)** — so 10/12 today is the normal behaviour of this stop geometry.
- **Code defect 1 (off-by-one pre-entry stop scan):** `classify_signal` iterates from `d.loc[t_breakout:]` — the breakout bar *before* entry. **9 of 12 breakout bars already spanned the stop.** Starting at the true entry bar `bo+1` flips **3 STOPs** (SENSEX 01:50 PM W → `0.5R banked, STOP`; SENSEX 01:58 PM W APEX → `0.5R + 1.5R`; NIFTY 02:21 PM W → `0.5R banked, STOP`) and lifts realized points from **−110.51 to −50.70**.
- **Code defect 2 (unrealistic / inconsistent close entry):** the monitor uses a close entry, never next-bar open. When detection fires on the in-progress breakout bar, `min(bo+1, len-1)` clamps to `bo` and freezes `close[bo]` via `seen` (8/12 signals); on later polls it uses `close[bo+1]` (4/12). Monitor entry differs from next-bar open by up to 8.20 pts (absolute median 0.245 pts, mean 2.216 pts); for the 12:33 PM NIFTY M signal the next-bar open was **0.075 pts (0.0073 ATR)** from the stop.
- **Code defect 3 (`[-20:]` cap + `seen` rebuild):** closed history is capped at 20 and `seen` is rebuilt from that truncated list each poll, so evicted signals are re-added on later polls. Two afternoon signals (12:33 PM NIFTY M PLATINUM, 01:51 PM NIFTY W GOLD) were absent from the 02:22 PM snapshot and reappeared in the 02:29 PM snapshot; 01:50 PM and 01:51 PM NIFTY W are same-direction breakouts 1 minute apart with stops only 3.775 pts apart.
- **Not a defect:** no IST/UTC conversion, 1m candle-gap, or 5m resample-boundary bug was found (0 non-1-minute gaps today; 5m buckets aligned to :00/:05/...; 64/64 buckets complete except the final in-progress bucket). Stop-first on the same bar accounts for **1/12 (8.33%)** of afternoon signals — higher than the 6-day sim (1.54%) but small-sample, not the main driver.

## 1. Signal-by-signal reconstruction (12:30 PM – 2:25 PM IST)

All 12 qualifying signals in this window are `1m`; there were **0 `5m` signals** between 12:30 PM and 2:25 PM IST (5m signals fired at 10:15 AM and 11:40 AM only).

### 1A. Breakout, monitor entry, levels and ATR-scaled stop distance

| Breakout (IST) | Sym / TF | W/M · tier | BO close | Monitor `spot` (origin) | Code `close[bo+1]` | Next bar O / H / L / C | Stop | 0.5R / 1R / 1.5R | 1m ATR(14) | Stop dist (pts) | Stop dist / ATR |
|---|---|---|---:|---|---:|---|---:|---|---:|---:|---:|
| 12:56 PM | NIFTY 1m | W · PLATINUM | 25166.60 | **25166.60** `close[bo]` | 25160.45 | 25165.75 / 25167.60 / 25157.35 / 25160.45 | 25159.30 | 25173.90 / 25181.20 / 25188.50 | 9.49 | 7.30 | **0.7695** |
| 01:06 PM | NIFTY 1m | M · APEX | 25129.20 | **25129.20** `close[bo]` | 25125.70 | 25129.15 / 25132.15 / 25123.60 / 25125.70 | 25137.55 | 25120.85 / 25112.50 / 25104.15 | 11.05 | 8.35 | **0.7558** |
| 01:43 PM | SENSEX 1m | M · STANDARD | 81588.28 | **81588.28** `close[bo]` | 81612.25 | 81589.56 / 81613.27 / 81589.56 / 81612.25 | 81610.93 | 81565.62 / 81542.97 / 81520.32 | 28.85 | 22.66 | **0.7853** |
| 01:50 PM | NIFTY 1m | W · PLATINUM | 25083.40 | **25083.40** `close[bo]` | 25089.75 | 25083.45 / 25091.15 / 25082.40 / 25089.75 | 25074.15 | 25092.65 / 25101.90 / 25111.15 | 10.74 | 9.25 | **0.8616** |
| 01:50 PM | SENSEX 1m | W · PLATINUM | 81648.13 | **81648.13** `close[bo]` | 81686.14 | 81647.96 / 81697.46 / 81646.50 / 81686.14 | 81626.48 | 81669.79 / 81691.44 / 81713.10 | 27.85 | 21.66 | **0.7775** |
| 01:54 PM | NIFTY 1m | M · GOLD | 25061.55 | **25061.55** `close[bo]` | 25063.80 | 25061.35 / 25069.00 / 25061.35 / 25063.80 | 25070.72 | 25052.38 / 25043.20 / 25034.03 | 10.85 | 9.18 | **0.8456** |
| 01:58 PM | SENSEX 1m | W · APEX | 81663.12 | **81663.12** `close[bo]` | 81671.94 | 81663.12 / 81678.64 / 81657.03 / 81671.94 | 81653.94 | 81672.30 / 81681.48 / 81690.66 | 30.37 | 9.18 | **0.3023** |
| 02:21 PM | NIFTY 1m | W · PLATINUM | 25110.05 | **25110.05** `close[bo]` | 25123.70 | 25110.00 / 25127.75 / 25110.00 / 25123.70 | 25099.42 | 25120.67 / 25131.30 / 25141.92 | 12.69 | 10.62 | **0.8376** |
| 01:02 PM | NIFTY 1m | M · STANDARD | 25147.25 | **25155.25** `close[bo+1]` | 25155.25 | 25147.35 / 25158.10 / 25146.90 / 25155.25 | 25164.70 | 25145.80 / 25136.35 / 25126.90 | 10.31 | 9.45 | **0.9162** |
| 12:56 PM | SENSEX 1m | W · STANDARD | 81921.40 | **81922.58** `close[bo+1]` | 81922.58 | 81922.29 / 81933.87 / 81913.33 / 81922.58 | 81898.96 | 81946.20 / 81969.82 / 81993.44 | 23.51 | 23.62 | **1.0047** |
| 12:33 PM | NIFTY 1m | M · PLATINUM | 25186.90 | **25179.40** `close[bo+1]` | 25179.40 | 25186.95 / 25187.25 / 25177.30 / 25179.40 | 25187.03 | 25171.78 / 25164.15 / 25156.53 | 10.21 | 7.62 | **0.7467** |
| 01:51 PM | NIFTY 1m | W · GOLD | 25089.75 | **25081.20** `close[bo+1]` | 25081.20 | 25089.40 / 25092.30 / 25080.60 / 25081.20 | 25070.38 | 25092.03 / 25102.85 / 25113.67 | 10.59 | 10.82 | **1.0218** |

### 1B. Bar-by-bar path from breakout bar through stop bar

| Breakout (IST) · Sym/Kind | Off | Bar (IST) | Open | High | Low | Close | Range/ATR | Hit flags |
|---|---:|---|---:|---:|---:|---:|---:|---|
| 12:56 PM · NIFTY W | +0 | 12:56 PM | 25156.25 | 25166.60 | 25155.25 | 25166.60 | 1.196 | — |
| 12:56 PM · NIFTY W | +1 | 12:57 PM | 25165.75 | 25167.60 | 25157.35 | 25160.45 | 1.080 | STOP |
| 01:06 PM · NIFTY M | +0 | 01:06 PM | 25148.30 | 25149.40 | 25128.75 | 25129.20 | 1.869 | — |
| 01:06 PM · NIFTY M | +1 | 01:07 PM | 25129.15 | 25132.15 | 25123.60 | 25125.70 | 0.774 | — |
| 01:06 PM · NIFTY M | +2 | 01:08 PM | 25124.80 | 25135.25 | 25124.75 | 25132.55 | 0.950 | — |
| 01:06 PM · NIFTY M | +3 | 01:09 PM | 25132.65 | 25136.75 | 25127.65 | 25129.20 | 0.824 | — |
| 01:06 PM · NIFTY M | +4 | 01:10 PM | 25129.40 | 25141.85 | 25129.40 | 25139.95 | 1.127 | STOP |
| 01:43 PM · SENSEX M | +0 | 01:43 PM | 81614.43 | 81622.58 | 81577.31 | 81588.28 | 1.569 | — |
| 01:43 PM · SENSEX M | +1 | 01:44 PM | 81589.56 | 81613.27 | 81589.56 | 81612.25 | 0.822 | STOP |
| 01:50 PM · NIFTY W | +0 | 01:50 PM | 25069.60 | 25086.55 | 25068.60 | 25083.40 | 1.672 | — |
| 01:50 PM · NIFTY W | +1 | 01:51 PM | 25083.45 | 25091.15 | 25082.40 | 25089.75 | 0.815 | — |
| 01:50 PM · NIFTY W | +2 | 01:52 PM | 25089.40 | 25092.30 | 25080.60 | 25081.20 | 1.090 | — |
| 01:50 PM · NIFTY W | +3 | 01:53 PM | 25082.80 | 25083.50 | 25071.70 | 25071.90 | 1.099 | STOP |
| 01:50 PM · SENSEX W | +0 | 01:50 PM | 81614.89 | 81652.79 | 81608.19 | 81648.13 | 1.601 | — |
| 01:50 PM · SENSEX W | +1 | 01:51 PM | 81647.96 | 81697.46 | 81646.50 | 81686.14 | 1.830 | 0.5R, 1R |
| 01:50 PM · SENSEX W | +2 | 01:52 PM | 81686.44 | 81693.16 | 81648.99 | 81648.99 | 1.586 | 0.5R, 1R |
| 01:50 PM · SENSEX W | +3 | 01:53 PM | 81646.96 | 81646.96 | 81612.58 | 81619.22 | 1.234 | STOP |
| 01:54 PM · NIFTY M | +0 | 01:54 PM | 25071.90 | 25073.35 | 25061.25 | 25061.55 | 1.115 | — |
| 01:54 PM · NIFTY M | +1 | 01:55 PM | 25061.35 | 25069.00 | 25061.35 | 25063.80 | 0.705 | — |
| 01:54 PM · NIFTY M | +2 | 01:56 PM | 25064.10 | 25071.15 | 25063.75 | 25065.00 | 0.682 | STOP |
| 01:58 PM · SENSEX W | +0 | 01:58 PM | 81600.26 | 81663.12 | 81600.26 | 81663.12 | 2.070 | — |
| 01:58 PM · SENSEX W | +1 | 01:59 PM | 81663.12 | 81678.64 | 81657.03 | 81671.94 | 0.712 | 0.5R |
| 01:58 PM · SENSEX W | +2 | 02:00 PM | 81670.78 | 81677.06 | 81664.88 | 81676.84 | 0.401 | 0.5R |
| 01:58 PM · SENSEX W | +3 | 02:01 PM | 81683.18 | 81738.69 | 81682.75 | 81716.99 | 1.842 | 0.5R, 1R, 1.5R |
| 01:58 PM · SENSEX W | +4 | 02:02 PM | 81720.10 | 81722.01 | 81658.07 | 81672.78 | 2.105 | 0.5R, 1R, 1.5R |
| 01:58 PM · SENSEX W | +5 | 02:03 PM | 81672.07 | 81673.02 | 81644.17 | 81644.17 | 0.950 | STOP, 0.5R |
| 02:21 PM · NIFTY W | +0 | 02:21 PM | 25094.55 | 25112.25 | 25093.30 | 25110.05 | 1.494 | — |
| 02:21 PM · NIFTY W | +1 | 02:22 PM | 25110.00 | 25127.75 | 25110.00 | 25123.70 | 1.399 | 0.5R |
| 02:21 PM · NIFTY W | +2 | 02:23 PM | 25124.40 | 25124.90 | 25114.35 | 25116.70 | 0.832 | 0.5R |
| 02:21 PM · NIFTY W | +3 | 02:24 PM | 25116.50 | 25118.65 | 25100.30 | 25100.90 | 1.447 | — |
| 02:21 PM · NIFTY W | +4 | 02:25 PM | 25100.70 | 25102.20 | 25090.90 | 25091.90 | 0.891 | STOP |
| 01:02 PM · NIFTY M | +0 | 01:02 PM | 25149.65 | 25153.95 | 25144.70 | 25147.25 | 0.897 | 0.5R |
| 01:02 PM · NIFTY M | +1 | 01:03 PM | 25147.35 | 25158.10 | 25146.90 | 25155.25 | 1.086 | — |
| 01:02 PM · NIFTY M | +2 | 01:04 PM | 25155.70 | 25160.65 | 25155.25 | 25159.35 | 0.524 | — |
| 01:02 PM · NIFTY M | +3 | 01:05 PM | 25159.65 | 25161.30 | 25147.25 | 25147.60 | 1.362 | — |
| 01:02 PM · NIFTY M | +4 | 01:06 PM | 25148.30 | 25149.40 | 25128.75 | 25129.20 | 2.002 | 0.5R, 1R |
| 01:02 PM · NIFTY M | +5 | 01:07 PM | 25129.15 | 25132.15 | 25123.60 | 25125.70 | 0.829 | 0.5R, 1R, 1.5R |
| 01:02 PM · NIFTY M | +6 | 01:08 PM | 25124.80 | 25135.25 | 25124.75 | 25132.55 | 1.018 | 0.5R, 1R, 1.5R |
| 01:02 PM · NIFTY M | +7 | 01:09 PM | 25132.65 | 25136.75 | 25127.65 | 25129.20 | 0.882 | 0.5R, 1R |
| 01:02 PM · NIFTY M | +8 | 01:10 PM | 25129.40 | 25141.85 | 25129.40 | 25139.95 | 1.207 | 0.5R, 1R |
| 01:02 PM · NIFTY M | +9 | 01:11 PM | 25140.45 | 25146.25 | 25137.05 | 25142.90 | 0.892 | 0.5R |
| 12:56 PM · SENSEX W | +0 | 12:56 PM | 81903.57 | 81921.40 | 81900.14 | 81921.40 | 0.904 | — |
| 12:56 PM · SENSEX W | +1 | 12:57 PM | 81922.29 | 81933.87 | 81913.33 | 81922.58 | 0.874 | — |
| 12:56 PM · SENSEX W | +2 | 12:58 PM | 81924.56 | 81937.17 | 81918.27 | 81925.67 | 0.804 | — |
| 12:56 PM · SENSEX W | +3 | 12:59 PM | 81925.67 | 81928.97 | 81898.41 | 81899.96 | 1.300 | STOP |
| 12:33 PM · NIFTY M | +0 | 12:33 PM | 25198.20 | 25199.55 | 25186.50 | 25186.90 | 1.278 | — |
| 12:33 PM · NIFTY M | +1 | 12:34 PM | 25186.95 | 25187.25 | 25177.30 | 25179.40 | 0.974 | STOP |
| 01:51 PM · NIFTY W | +0 | 01:51 PM | 25083.45 | 25091.15 | 25082.40 | 25089.75 | 0.826 | — |
| 01:51 PM · NIFTY W | +1 | 01:52 PM | 25089.40 | 25092.30 | 25080.60 | 25081.20 | 1.104 | 0.5R |
| 01:51 PM · NIFTY W | +2 | 01:53 PM | 25082.80 | 25083.50 | 25071.70 | 25071.90 | 1.114 | — |
| 01:51 PM · NIFTY W | +3 | 01:54 PM | 25071.90 | 25073.35 | 25061.25 | 25061.55 | 1.142 | STOP |

### 1C. Stop bar, stop-first ambiguity and aligned FVG zones

| Breakout (IST) · Sym/Kind | Stop bar (IST) | Off | Bar range / ATR | Stop-first ambiguous? | Aligned FVG (confirmed ≤ BO) edges lo–hi | Gap / ATR | Stop vs zone (nearest edge) |
|---|---|---:|---:|---|---|---|---|
| 12:56 PM · NIFTY W | 12:57 PM | 1 | 1.080 | no | none | — | — |
| 01:06 PM · NIFTY M | 01:10 PM | 4 | 1.127 | no | 25149.40–25155.25 (01:04 PM) | 0.529 | stop BELOW zone, 11.85 pts (1.073 ATR) |
| 01:43 PM · SENSEX M | 01:44 PM | 1 | 0.822 | no | none | — | — |
| 01:50 PM · NIFTY W | 01:53 PM | 3 | 1.099 | no | none | — | — |
| 01:50 PM · SENSEX W | 01:53 PM | 3 | 1.234 | no | 81613.27–81622.35 (01:44 PM) | 0.326 | stop ABOVE zone, 4.12 pts (0.148 ATR) |
| 01:54 PM · NIFTY M | 01:56 PM | 2 | 0.682 | no | 25073.35–25080.60 (01:52 PM) | 0.668 | stop BELOW zone, 2.62 pts (0.242 ATR) |
| 01:58 PM · SENSEX W | 02:03 PM | 5 | 0.950 | **YES** (`0.5R`) | 81599.93–81600.26 (01:56 PM) | 0.011 | stop ABOVE zone, 53.68 pts (1.767 ATR) |
| 02:21 PM · NIFTY W | 02:25 PM | 4 | 0.891 | no | none | — | — |
| 01:02 PM · NIFTY M | not hit | — | — | no | none | — | — |
| 12:56 PM · SENSEX W | 12:59 PM | 3 | 1.300 | no | 81893.37–81898.65 (12:51 PM) | 0.225 | stop ABOVE zone, 0.31 pts (0.013 ATR) |
| 12:33 PM · NIFTY M | 12:34 PM | 1 | 0.974 | no | none | — | — |
| 01:51 PM · NIFTY W | 01:54 PM | 3 | 1.142 | no | 25079.60–25083.30 (01:30 PM); 25075.00–25082.40 (01:49 PM) | 0.349; 0.699 | stop BELOW zone, 9.22 pts (0.871 ATR); stop BELOW zone, 4.62 pts (0.437 ATR) |

**Stop-first ambiguity detail:** SENSEX 01:58 PM W APEX — 02:03 PM IST bar O/H/L/C = 81672.07 / 81673.02 / 81644.17 / 81644.17 (28.85 pts = 0.950 ATR). Stop 81653.94 and 0.5R 81672.30 were both inside the bar; 1R 81681.48 and 1.5R 81690.66 were not. `classify_signal` checks stop first → `STOP −9.18 pts` instead of `0.5R banked, STOP = 0.00 pts`.

## 2. Concrete defect checks (a)–(e)

**(a) Close entry vs next-bar open — YES, unrealistic and inconsistent.** `live_nifty_sensex.py:377` uses `frame['close'].iloc[min(r.breakout + 1, len(frame) - 1)]`. On 8/12 signals the breakout bar was the last in-progress Upstox bar at detection, so the clamp returned `close[bo]` and `seen` froze it; on 4/12 it returned `close[bo+1]`. Monitor entry − next-bar open: median 0.05 pts, range -8.20 to +7.90 pts; |difference| mean 2.22 pts, max 8.20 pts (01:51 PM NIFTY W GOLD). It is lookahead-free, but a close entry cannot be filled as modelled, and the stop/partial/runner are never recalculated from the realistic next-bar open. Extreme case: 12:33 PM NIFTY M PLATINUM next-bar open 25186.95 vs absolute stop 25187.025 → **0.075 pts (0.0073 ATR)** of room.

**(b) Stop-first turns winners into STOP — YES, but 1/12 afternoon cases.** 1/12 (8.33%) afternoon stop bars also touched a target level (0.5R only in the one case above, never 1R/1.5R); 2/34 saved signals for the whole day (the other is 09:50 AM NIFTY M at 09:51 AM). Separately, the **pre-entry scan bug** turned 3 STOPs into 2 partial-banked break-evens and 1 full winner when corrected (see counterfactuals below).

**(c) Stop distance inside 1m noise — YES, systematically.** Afternoon stop distance / 1m ATR(14): median **0.8115**, p25 0.7661, p75 0.8753, min 0.3023, max 1.0218. 12:30–02:25 PM 1m bar range / ATR: NIFTY median **0.9699** (10.50 pts; 46.55% of bars > 1 ATR), SENSEX median **0.9304** (27.18 pts; 43.97% of bars > 1 ATR); median |Δclose|/ATR = 0.4668 / 0.6063. The median stop is only **0.837× (NIFTY) / 0.872× (SENSEX)** of one median 1m bar range; 10/10 stop bars had a single-bar range ≥ the stop distance; 3/10 stops hit on bar `bo+1`. Crucially, today is **not** an outlier noise day vs the 6 simulation sessions:

| Session (12:30–2:25 PM IST) | NIFTY median bar range / ATR | SENSEX median bar range / ATR |
|---|---:|---:|
| 21 Dec 2026 | 0.9472 | 0.8739 |
| 22 Dec 2026 | 0.9309 | 0.9345 |
| 23 Dec 2026 | 0.9103 | 0.8782 |
| 24 Dec 2026 | 0.9648 | 1.0125 |
| 28 Dec 2026 | 0.8724 | 0.8535 |
| 29 Dec 2026 | 0.9210 | 0.9409 |
| **30 Dec 2026 (today)** | 0.9699 | 0.9304 |

**(d) Duplicate/re-signalled breakouts — YES, via `[-20:]` cap + `seen` rebuild.** `live_nifty_sensex.py:427` keeps `closed[-20:]` and `:347` rebuilds `seen` from that truncated list. Any CLOSED signal evicted by the 20-item cap loses its dedupe key on the next poll and is re-appended from the full 7-day recomputation. Evidence: 12:33 PM NIFTY M PLATINUM and 01:51 PM NIFTY W GOLD were absent from the 02:22 PM snapshot and present in the 02:29 PM snapshot (total saved signals grew 20 → 34 with the same breakout timestamps). Same-direction clusters ≤3 min apart today: **8** pairs, including 01:50 PM & 01:51 PM NIFTY W (stops 25074.15 / 25070.375, 3.775 pts apart). No exact duplicate `(symbol, tf, kind, t_breakout)` exists *within* a single snapshot because `seen` blocks same-run repeats.

**(e) Timezone / resampling / aggregation — NO clock or boundary bug; two minor presentation offsets.** Upstox 1m index is `UTC+05:30`, start-labelled `:00`..`:59`; `fetch_1m` converts via `utc=True` → IST and dedupes hist/live cleanly. NIFTY 317 and SENSEX 316 bars today, **0 non-1-minute gaps**, 64 5m buckets aligned to `label="left", closed="left"` with 5/5 1m bars in every completed bucket (only the final in-progress bucket is partial). Historical v3 on 29 Dec includes 9–10 post-15:30 bars (up to 03:38/03:39 PM IST), outside the afternoon window. Presentation issues: `export_live_data` places the ENTRY marker on `t_breakout` (the breakout bar, not the entry bar), so on the 5m chart of SENSEX 01:50 PM W the ENTRY/STOP/0.5R/1R markers collapse onto the same bar; and `classify_signal` starts before entry (defect 1 above).

## 3. Distribution comparison: today vs 10-month 1h benchmark & 6-day simulation

| Dataset | n | Stop dist / ATR median (p25–p75) | Median bar range / ATR | STOP exits | Stop-first ambiguous bars |
|---|---:|---|---:|---:|---:|
| **Today afternoon** (30 Dec, 12:30–2:25 PM, live monitor, 1m) | 12 | **0.8115** (0.7661–0.8753) | 0.9699 NIFTY / 0.9304 SENSEX | 10/12 (83.3%) | 1/12 (8.33%) |
| 6-day sim afternoon (21–29 Dec, 12:30–2:25 PM, `refined_partial_edges`) | 65 | 0.8694 (0.7273–1.2140) | 0.854–1.013 (see table above) | 51/65 (78.5%) | 1/65 (1.54%) |
| 6-day sim all sessions (21–29 Dec, `refined_partial_edges`) | 201 | 0.8784 (0.7210–1.1919) | same 1m noise band | 148/201 (73.6%) | 3/201 (1.49%) |
| 10-month 1h benchmark (MNQ=F, 05 Mar – 30 Dec 2026, canonical P0 baseline) | 196 | 0.6636 (0.5251–0.7887) | 1.0413 (1h entry bar) | 132/196 (67.3%) | 28/196 (14.29%; 21.21% of stops) |

The 10-month 1h baseline (WR 27.04%, net −$707.0) documented the same core finding: a `0.5×depth` stop at median 0.6636 ATR sits inside bar noise and produces 67.3% stop-outs; widening to `1.0×ATR(14)` with 1:1 R:R turned that benchmark into a passing rule (54 trades, WR 57.4%, net +$3,130.4). Today’s median stop distance (0.8115 ATR) is wider than the 1h benchmark’s 0.6636 ATR, yet still smaller than the ~0.93–0.97 ATR median 1m bar range.

### Counterfactual outcomes on the same 12 afternoon signals

| Execution convention | `0.5R + 1.5R` | `0.5R banked, STOP` | `STOP` | Total index pts |
|---|---:|---:|---:|---:|
| Monitor as saved (scan from `t_breakout`, close entry) | 1 | 1 | 10 | -110.51 |
| Fix off-by-one only (scan from `bo+1`, close entry) | 2 | 3 | 7 | -50.70 |
| Next-bar-open entry, `0.5×depth` stop (6-day sim rule) | 2 | 2 | 8 | -67.00 |
| Next-bar-open entry, `1.0×ATR` stop / `1.0×ATR` target | 4 | 0 | 8 | -34.27 |

## Root-cause verdict

1. **Primary: structural 1m-noise / stop-placement mismatch, not extraordinary market chop.** A `0.5×depth` stop (~0.81 ATR) is smaller than the median 1m bar range (~0.93–0.97 ATR) on an ordinary afternoon; 78.5% of the same afternoon window in the 6-day simulation also stopped out. Widening to ≥1×ATR (as the 10-month 1h benchmark established) is the necessary risk fix.
2. **Real code defects that must be fixed in the live monitor:** (i) start `classify_signal` at `bo+1` not `t_breakout` (9/12 breakout bars span the stop pre-entry; 3 outcome flips, +59.81 pts); (ii) enter at next-bar open consistently and derive stop/partial/runner from that fill, never from the in-progress `min(bo+1, len-1)` close clamp; (iii) make `seen` a session-level persistent set independent of the `closed[-20:]` display cap to stop evicted signals re-appearing; (iv) document/choose stop-first explicitly (1/12 ambiguous bars, 0 1R+stop ambiguities).
3. **No timezone, 1m gap or 5m resampling bug.** The data feed and IST alignment are sound; the diagnosis is execution/geometry, not candle corruption.

Machine-readable evidence: `/workspaces/test-rag/.agent-artifacts/w-m-research/diagnose_stops_*.json` (full reconstruction, counterfactuals, noise comparison, frozen signals.json snapshot).
