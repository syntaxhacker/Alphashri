# POWERGRID — probabilistic pre-position brief

*Generated from Upstox data on 2026-11-20 (close ₹269.00) for a target close on **2026-11-23** — 1 trading sessions.*

## 1. Where the stock is

| Close | RSI14 | 10d | 20d | 60d | vs 200DMA | 200DMA slope(20d) | vol ratio | vol (ann) | trend | 52w pos |
|---|---|---|---|---|---|---|---|---|---|---|
| ₹269.00 | 61.9 | +3.5% | +8.1% | +1.1% | -4.9% | -0.2% | 1.3x | 22% | DOWNTREND / 200-DMA falling | 32% |

> **Counter-trend**: price is 4.9% below a falling 200-DMA. Momentum is real but the trend is not repaired; reclaiming ₹282.81 is the trigger that flips the setup.

## 2. Correlation / beta vs indices

| Index | beta 60d | corr 60d | beta 252d | corr 252d |
|---|---|---|---|---|
| NIFTY | 0.68 | +0.42 | 0.53 | +0.35 |
| MIDCPNIFTY | 0.45 | +0.34 | 0.38 | +0.33 |
| BANKNIFTY | 0.41 | +0.27 | 0.26 | +0.21 |
| NIFTYPSE | 0.98 | +0.61 | 0.81 | +0.59 |

## 3. Cycle structure

| Leg | From | To | From ₹ | To ₹ | Move | Days |
|---|---|---|---|---|---|---|
| DROP | 2024-09-26 | 2026-10-08 | 365.45 | 244.65 | -33.1% | 742 |

Forward returns after a ≥30% drawdown trough:

| Trough | Price | Drawdown | +3M | +6M | +12M |
|---|---|---|---|---|---|
| 2025-02-28 00:00:00+05:30 | 250.85 | -31.4% | +17.3% | +12.3% | +17.7% |
| 2026-02-01 00:00:00+05:30 | 251.35 | -31.2% | +24.8% | +7.7% |  |
| 2026-10-08 00:00:00+05:30 | 244.65 | -33.1% |  |  |  |

## 4. Conditional behaviour (momentum / trend)

| State | Episodes | Mean | Median | P(up) | P(+10%) | P(-5%) | Pooled days |
|---|---|---|---|---|---|---|---|
| unconditional | 1385 | +0.1% | +0.0% | 50% | 0% | 0% | 1385 |
| below 200-DMA | 455 | +0.1% | +0.1% | 52% | 0% | 0% | 455 |
| above 200-DMA | 930 | +0.1% | +0.0% | 49% | 0% | 0% | 930 |
| RSI>70 (stretched) | 55 | -0.3% | -0.2% | 42% | 0% | 0% | 55 |
| RSI 45-65 & below 200-DMA | 200 | -0.1% | -0.1% | 46% | 0% | 0% | 200 |

**Momentum decay** — forward return by sessions since a 21-session RSI peak:

| Sessions since RSI peak | n | Median fwd | P(up) | P(+10%) | P(-5%) |
|---|---|---|---|---|---|
| 0-1d | 77 | -1.0% | 16% | 0% | 1% |
| 1-3d | 61 | -0.3% | 26% | 0% | 0% |
| 3-6d | 145 | -0.1% | 46% | 0% | 1% |
| 6-10d | 264 | -0.1% | 48% | 0% | 0% |
| 10-21d | 616 | +0.1% | 53% | 0% | 0% |

**Matched-state analog** (current state mirrored, n=79 days): mean +0.0%, median -0.1%, P(up) 48%, P(+10%) 0%, P(-5%) 0%

Rules used: `{'d200': (None, 0.0), 'rsi': (51.91539435253491, 71.91539435253492), 'ret10': (-0.015384615384615288, 0.08461538461538472)}`

## 5. Market-implied (Upstox option chains)

| Underlying | Expiry | Spot | ATM IV | ATM straddle | 1σ move | Max pain | PCR | put−call IV |
|---|---|---|---|---|---|---|---|---|
| NIFTY | 2026-11-23 | 25,800.6 | 11.35% | 225.2 | 1.09% | 25,500 | 1.69 | +1.24 |
| BANKNIFTY | 2026-11-23 | 64,635.2 | 17.62% | 798.5 | 1.55% | 62,500 | 1.39 | +0.87 |
| MIDCPNIFTY | 2026-11-23 | 14,305.1 | 14.10% | 158.9 | 1.39% | 14,200 | 0.97 | +2.44 |

> The API's `expected_move` field is a 0.61×straddle convention, **not** a 1σ move. The `1σ move` column above is derived from the ATM straddle (÷0.7979÷spot).

## 6. Probability of the close on the target date

| Bucket | Vol-only + market-implied | Momentum/trend-adjusted | Blended 50/50 |
|---|---|---|---|
| <258 | 0.5% | 0.1% | 0.3% |
| 258-264 | 8.6% | 7.0% | 8.0% |
| 264-269 | 41.3% | 43.8% | 42.2% |
| 269-274 | 40.1% | 41.4% | 40.6% |
| 274-280 | 8.8% | 6.7% | 8.0% |
| 280-285 | 0.7% | 1.0% | 0.8% |
| >285 | 0.1% | 0.0% | 0.1% |

| Level | Side | Vol-only | Blended |
|---|---|---|---|
| 247.48 | below | 0.0% | 0.0% |
| 255.55 | below | 0.1% | 0.1% |
| 259.67 | below | 1.1% | 0.8% |
| 263.62 | below | 9.1% | 8.4% |
| 282.45 | above | 0.2% | 0.1% |
| 282.81 | above | 0.2% | 0.1% |
| 295.90 | above | 0.0% | 0.0% |

| Ensemble | Median | p10 | p25 | p75 | p90 | Mean | SD |
|---|---|---|---|---|---|---|---|
| vol-only | 269.00 | 263.91 | 266.47 | 271.59 | 274.35 | 269.08 | 4.16 |
| momentum-adjusted | 268.88 | 264.31 | 266.38 | 271.47 | 273.87 | 269.04 | 3.92 |
| blended | 268.97 | 264.10 | 266.41 | 271.57 | 274.17 | 269.06 | 4.07 |

## 7. Valuation snapshot (yfinance)

| trailing PE | forwardPE | priceToBook | dividendYield | returnOnEquity | marketCap | trailing Eps | beta |
|---|---|---|---|---|---|---|---|
| 15.44 | 13.94 | 2.34 | 4.54 | 0.16 | 2501862490112 | 17.42 | 0.20 |

## How to read this brief

- **Vol-only / market-implied** answers: *where could it be?* It assumes no edge from the current tape and uses the option market's own implied range.
- **Momentum/trend-adjusted** answers: *what does this specific setup usually do next?* It re-weights the distribution using the matched-state analog and the RSI-peak decay.
- **Blended** is the number to act on when the two disagree by more than ~5pp.
- Act on the **asymmetry**: compare the probability of reaching your target against the probability of the invalidation level, not the median.
- The distribution answers *where*, never *whether*. Sizing and stop placement stay a separate decision.

## Provenance & caveats

- Prices/volume: Upstox V3 daily + 1-minute intraday (current session appended manually — the daily endpoint omits today).
- Option chains: local `/api/options/chain` (Upstox-native NSE_FO keys) via a QA token.
- Analog samples are small (n in the tables). Episode counts are the honest sample; pooled overlapping days flatter the signal.
- The next session's own market data will invalidate every number here; this brief is a pre-position snapshot, not a forecast.