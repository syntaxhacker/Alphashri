# Nifty indicator-trigger study — notes (n=20 sessions, 2026-09-11 → 2026-10-12)

Universe: last 20 complete 5-min sessions ending 2026-10-12 (partial 2026-10-13 excluded).
Spec said 2026-09-15→2026-10-12, but that span holds only 19 sessions in the feed
(holiday/weekend gaps), so the window starts 2026-09-11 to make n=20.
Indicators computed plainly with pandas (Wilder ATR/ADX/RSI on 15m resample, warmed up
from 2026-08-17). Volume=0 throughout the feed, so VWAP = mean typical price of bars
≤10:30 (no lookahead). Full counts + Wilson 95% intervals in
`experiments/data/nifty_timing/indicator_stats.json`. Script:
`experiments/data/nifty_timing/compute_indicators.py`.

Baselines: big-move sessions (range ≥1.0%) 7/20 = 35%; big intraday legs
(0.5% within 60 min) 12/20 = 60%; close-top-25% 6/20 = 30%; close-bottom-25% 7/20 = 35%.

## Ranked trigger table

| Rank | Rule string | Hit | 95% Wilson | Lift / expectancy | n |
|---|---|---|---|---|---|
| 1 | ORB-SHORT: first 5m close after 09:45 < OR-low×0.999, hold to 15:20 → close below entry | 7/8 = 87.5% | [52.9, 97.8] | expectancy **+2.18 ATR** | 8 |
| 2 | COMBO-UP: (10:30 close > VWAP) AND (RSI>55) → close in top 25% | 3/3 = 100% | [43.9, 100] | lift +0.75 vs 25% base | 3 |
| 3 | RSI-HI: 10:30 RSI(14,15m)>55 → close in top 25% | 3/4 = 75% | [30.1, 95.4] | lift +0.50 | 4 |
| 4 | COMBO-DN: (10:30 close < VWAP) AND (RSI<45) → close in bottom 25% | 6/8 = 75% | [40.9, 92.9] | lift +0.40 vs 35% base | 8 |
| 5 | GAP-DOWN: overnight gap < −0.3% → big-move session (range ≥1.0%) | 3/4 = 75% | [30.1, 95.4] | lift +0.40 vs 35% base | 4 |
| 6 | RSI-LO: 10:30 RSI<45 → close in bottom 25% | 6/10 = 60% | [31.3, 83.2] | lift +0.25 | 10 |
| 7 | VWAP-UP: 10:30 close > session VWAP → close in top 25% | 4/7 = 57% | [25.1, 84.2] | lift +0.32 vs 30% base | 7 |
| 8 | GAP-UP: overnight gap > +0.3% → big-move session | 3/5 = 60% | [23.1, 88.2] | lift +0.25 | 5 |
| 9 | TREND10: 10:00 ADX>25 AND |DI+−DI−|>10 → 0.5% leg within 60 min | 8/12 = 67% | [39.1, 86.2] | lift +0.07 vs 60% base | 12 |
| 10 | ORB-LONG: first 5m close after 09:45 > OR-high×1.001, hold to 15:20 → close above entry | 3/10 = 30% | [10.8, 60.3] | expectancy **−0.38 ATR** | 10 |

ORB overall (either direction, 18 signals, 2 no-signal days 09-16/09-29): hit 10/18 = 55.6%
[33.7, 75.4]; avg MFE +2.31 ATR, avg MAE −1.28 ATR, expectancy +0.76 ATR/trade,
median +0.93 ATR, total +13.7 ATR. The aggregate is carried entirely by shorts.

## Numbers to watch

- **Gap ±0.3%**: gap-down days went big 3/4 (75%); gap-up 3/5 (60%); small gaps only
  1/10 (10%) went big. Gap direction ≠ drift direction — 09-15 gapped +0.76% then
  closed at range bottom (0th percentile).
- **10:00 ADX>25 + DI spread>10**: fired 12/20 days but leg rate 67% vs 50% when quiet
  and 60% baseline — weak edge, not a standalone entry trigger. ADX10 range 16–54,
  median ~29; spread>10 held on 15/20 days, so the ADX leg does most of the filtering.
- **10:30 RSI zones**: >55 (n=4) → top-25% close 75%; <45 (n=10) → bottom-25% close 60%;
  45–55 (n=6) → mid-range close 83%. RSI10:30 values observed 23–71.
- **10:30 VWAP side**: above-VWAP → top-25% close 4/7 (57%); below-VWAP → bottom-25%
  close 7/13 (54%). Alone ~coin-flip; value appears only combined with RSI.
- **Best 2-factor combo**: COMBO-DN (below VWAP + RSI<45) 6/8 = 75% for bottom-25% close
  is the only combo with usable n. COMBO-UP is 3/3 but n=3 — hypothesis only.
- **ORB asymmetry**: shorts 7/8 (+2.18 ATR expectancy), longs 3/10 (−0.38 ATR). In this
  window every ORB-short winner had MAE ≤1.2 ATR while long losers averaged MAE ~2.5 ATR.
  Rule-outcome depends on the drift-down regime — do not assume structural short edge.
- **ATR% bands (15m ATR14 as % of close, 10:00)**: min 0.095, p25 0.167, median 0.187,
  p75 0.211, max 0.266. Big-move days sat across the band (not only high-ATR opens),
  so ATR percentile alone did not separate big days here.

## Caveats (no overclaiming)

- n=20 (subgroups n=3–13): every Wilson interval spans ~40–60 pp. Nothing here clears
  statistical significance; treat ranks as regime description, not validated edges.
- Single drift-down regime (Nifty ~23.4k → ~22.4k across window): short-side and
  below-VWAP stats are regime-flattered; longs/morning-strength stats are penalized.
- ORB backtest has no stop, no costs, exits at 15:20 close — expectancy is pre-cost
  and understates adverse paths (avg MAE 1.28 ATR).
- VWAP is unweighted (feed volume=0); real volume-weighted VWAP could flip 1–2
  borderline 10:30 side calls (e.g. 10-01, 10-07).
- Big-leg baseline is 60% — most "leg predictors" start from a coin flip weighted
  toward yes; TREND10's +7 pp lift is noise (intervals fully overlap).
