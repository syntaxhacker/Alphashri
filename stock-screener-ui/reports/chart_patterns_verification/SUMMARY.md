# Chart Patterns — Real-Candle Verification

- Generated: `2026-10-03T12:47:32+05:30`
- Output dir: `/home/mysyntax/Documents/Alphashri/stock-screener-ui/reports/chart_patterns_verification`
- Symbols (30): RELIANCE, TCS, HDFCBANK, ICICIBANK, INFY, SBIN, BHARTIARTL, ITC, LT, KOTAKBANK, AXISBANK, BAJFINANCE, HINDUNILVR, MARUTI, SUNPHARMA, ASIANPAINT, TITAN, ULTRACEMCO, WIPRO, NTPC, POWERGRID, TATASTEEL, JSWSTEEL, COALINDIA, ADANIENT, ADANIPORTS, ONGC, GRASIM, HCLTECH, HINDALCO
- Timeframes (13): 1m, 3m, 5m, 10m, 15m, 30m, 1h, 2h, 3h, 4h, 1D, 1W, 1M
- Engine available: `True`
- ⚠️ Catalog note: pattern catalog not importable — using CONTRACT fallback catalog

## Patterns with ZERO hits (possible detector gap)

- None — every catalogued pattern fired at least once. 🎉

## Matrix: pattern_id × timeframe (hit count + statuses)

Status legend: `c`=confirmed, `f`=forming, `x`=failed, `m`=marginal. A cell shows the hit count; bracketed letters show the statuses observed.

| pattern_id | family | dir | 1m | 3m | 5m | 10m | 15m | 30m | 1h | 2h | 3h | 4h | 1D | 1W | 1M | total |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `falling_wedge` | reversal | bullish | · | · | · | · | · | · | · | · | 5 [f] | 1 [f] | 5 [f] | · | · | 11 |
| `rising_wedge` | reversal | bearish | · | · | · | · | · | · | · | · | · | · | 3 [c] | · | · | 3 |
| `diamond_bottom` | reversal | bullish | · | · | · | · | · | · | · | · | 1 [f] | · | · | · | 1 [f] | 2 |
| `triple_bottom` | reversal | bullish | 4 [cf] | 10 [cf] | 15 [cf] | 10 [cf] | 13 [cf] | 8 [cf] | 6 [cf] | 4 [cf] | 3 [cf] | 4 [cf] | 6 [cf] | 3 [cf] | 1 [c] | 87 |
| `double_bottom` | reversal | bullish | 5 [c] | 7 [cf] | 5 [cf] | 9 [cf] | 3 [cf] | 7 [f] | 3 [cf] | 2 [cf] | 2 [cf] | 2 [c] | 1 [f] | 6 [c] | 4 [c] | 56 |
| `head_shoulders` | reversal | bearish | · | 5 [cf] | 6 [c] | 6 [cf] | 3 [c] | 5 [c] | 5 [c] | 4 [c] | 9 [c] | 11 [c] | 8 [c] | 9 [c] | 2 [f] | 73 |
| `inverse_head_shoulders` | reversal | bullish | 10 [cf] | 6 [cf] | 4 [cf] | 4 [cf] | 2 [c] | · | · | 1 [c] | 2 [cf] | 3 [cf] | 10 [cf] | 2 [c] | 1 [c] | 45 |
| `rounding_bottom` | reversal | bullish | 3 [f] | · | · | · | · | · | · | · | · | · | · | 2 [f] | 3 [f] | 8 |
| `ascending_channel` | continuation | bullish | 23 [cf] | 1 [f] | · | 2 [f] | · | 1 [f] | 1 [f] | 3 [f] | 3 [f] | 3 [f] | 2 [f] | 12 [f] | 14 [f] | 65 |
| `descending_channel` | continuation | bearish | 3 [f] | 19 [f] | 23 [f] | 22 [f] | 21 [cf] | 23 [cf] | 23 [cf] | 20 [cf] | 22 [cf] | 23 [cf] | 13 [cf] | 8 [cf] | · | 220 |
| `bull_flag` | continuation | bullish | · | · | · | · | · | · | 1 [f] | · | · | · | 1 [f] | 1 [f] | 3 [f] | 6 |
| `bear_flag` | continuation | bearish | · | · | · | · | · | 1 [f] | · | 1 [f] | · | · | 2 [f] | 2 [f] | 2 [f] | 8 |
| `pennant` | continuation | bullish | · | · | · | · | · | · | · | · | · | · | · | · | 1 [f] | 1 |
| `rectangle` | continuation | neutral | · | · | · | · | · | 2 [f] | 3 [f] | · | · | · | · | · | · | 5 |
| `ascending_triangle` | continuation | bullish | 1 [f] | 5 [f] | · | · | · | · | · | · | · | · | · | · | · | 6 |
| `descending_triangle` | continuation | bearish | · | · | 1 [f] | · | 1 [f] | · | · | · | · | · | · | · | · | 2 |
| `curve_bearish` | curve_cup | bearish | · | 1 [f] | 3 [f] | 8 [cf] | 3 [c] | 11 [cf] | 3 [cf] | 4 [cf] | 7 [cf] | 14 [cf] | 2 [cf] | 5 [f] | 2 [f] | 63 |
| `cup_handle` | curve_cup | bullish | 11 [f] | · | · | · | · | · | · | · | · | · | · | 1 [f] | 4 [f] | 16 |

## Fetch / coverage report per timeframe

| timeframe | symbols | fetched ok | skipped (history) | fetch failed | detect errors | median bars |
|---|---|---|---|---|---|---|
| 1m | 30 | 30 | 0 | 0 | 0 | 7500 |
| 3m | 30 | 30 | 0 | 0 | 0 | 2500 |
| 5m | 30 | 30 | 0 | 0 | 0 | 4725 |
| 10m | 30 | 30 | 0 | 0 | 0 | 2394 |
| 15m | 30 | 30 | 0 | 0 | 0 | 1575 |
| 30m | 30 | 30 | 0 | 0 | 0 | 1612 |
| 1h | 30 | 30 | 0 | 0 | 0 | 1723 |
| 2h | 30 | 30 | 0 | 0 | 0 | 985 |
| 3h | 30 | 30 | 0 | 0 | 0 | 739 |
| 4h | 30 | 30 | 0 | 0 | 0 | 493 |
| 1D | 30 | 30 | 0 | 0 | 0 | 496 |
| 1W | 30 | 30 | 0 | 0 | 0 | 261 |
| 1M | 30 | 30 | 0 | 0 | 0 | 121 |

## Fetch failures (raw)

- None.

## Detector errors

- None.

## How to read this

- Run only proves the detector returned hits for the sampled liquid symbols; a pattern with zero hits across **all** symbols/TFs is the signal to inspect — it may be genuinely rare on these names or a detector gap.
- `report.json` holds every hit with trendlines/prices for manual charting.
- `report.csv` is the flat table for pivoting in a spreadsheet.
