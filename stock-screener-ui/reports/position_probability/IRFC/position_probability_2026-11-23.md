# IRFC — probabilistic pre-position brief

*Generated from Upstox data on 2026-11-11 (close ₹86.70) for a target close on **2026-11-23** — 8 trading sessions.*

## 1. Where the stock is

| Close | RSI14 | 10d | 20d | 60d | vs 200DMA | 200DMA slope(20d) | vol ratio | vol (ann) | trend | 52w pos |
|---|---|---|---|---|---|---|---|---|---|---|
| ₹86.70 | 71.7 | +16.2% | +8.9% | -1.0% | -7.2% | -4.7% | 9.4x | 30% | DOWNTREND / 200-DMA falling | 22% |

> **Counter-trend**: price is 7.2% below a falling 200-DMA. Momentum is real but the trend is not repaired; reclaiming ₹93.48 is the trigger that flips the setup.

## 2. Correlation / beta vs indices

| Index | beta 60d | corr 60d | beta 252d | corr 252d |
|---|---|---|---|---|
| NIFTY | 0.98 | +0.52 | 1.27 | +0.61 |
| MIDCPNIFTY | 0.98 | +0.63 | 1.08 | +0.67 |
| BANKNIFTY | 1.00 | +0.56 | 1.01 | +0.59 |
| NIFTYPSUBANK | 0.73 | +0.55 | 0.74 | +0.60 |
| NIFTYRAILWAYS | 1.12 | +0.85 | 1.15 | +0.89 |

## 3. Cycle structure

| Leg | From | To | From ₹ | To ₹ | Move | Days |
|---|---|---|---|---|---|---|
| DROP | 2024-07-12 | 2025-03-03 | 217.43 | 111.13 | -48.9% | 234 |
| RALLY | 2025-03-03 | 2025-06-09 | 111.13 | 146.96 | +32.2% | 98 |
| DROP | 2025-06-09 | 2026-10-30 | 146.96 | 73.37 | -50.1% | 508 |

Forward returns after a ≥30% drawdown trough:

| Trough | Price | Drawdown | +3M | +6M | +12M |
|---|---|---|---|---|---|
| 2024-10-07 00:00:00+05:30 | 144.35 | -33.6% | +1.1% | -13.8% | -12.4% |
| 2024-10-10 00:00:00+05:30 | 151.43 | -30.4% | -10.4% | -15.3% | -17.5% |
| 2024-10-25 00:00:00+05:30 | 134.43 | -38.2% | +1.9% | -7.6% | -8.3% |
| 2024-11-05 00:00:00+05:30 | 151.44 | -30.3% | -9.0% | -17.6% | -19.7% |
| 2024-11-18 00:00:00+05:30 | 138.29 | -36.4% | -12.0% | -1.1% | -15.5% |
| 2024-12-02 00:00:00+05:30 | 147.28 | -32.3% | -23.7% | -1.4% | -22.2% |
| 2024-12-27 00:00:00+05:30 | 146.22 | -32.8% | -15.0% | -3.2% | -14.0% |
| 2024-12-31 00:00:00+05:30 | 149.04 | -31.5% | -16.5% | -6.3% | -14.4% |
| 2026-10-30 00:00:00+05:30 | 73.37 | -66.3% |  |  |  |

## 4. Conditional behaviour (momentum / trend)

| State | Episodes | Mean | Median | P(up) | P(+10%) | P(-5%) | Pooled days |
|---|---|---|---|---|---|---|---|
| unconditional | 151 | +1.1% | -0.6% | 43% | 9% | 13% | 1207 |
| below 200-DMA | 92 | -0.5% | -1.1% | 40% | 2% | 10% | 698 |
| above 200-DMA | 68 | +2.9% | -0.5% | 47% | 21% | 24% | 509 |
| RSI>70 (stretched) | 21 | +10.6% | +4.1% | 62% | 43% | 14% | 112 |
| RSI 45-65 & below 200-DMA | 53 | -0.6% | -0.8% | 34% | 2% | 13% | 281 |

**Momentum decay** — forward return by sessions since a 21-session RSI peak:

| Sessions since RSI peak | n | Median fwd | P(up) | P(+10%) | P(-5%) |
|---|---|---|---|---|---|
| 0-1d | 67 | -4.4% | 12% | 3% | 45% |
| 1-3d | 75 | -3.7% | 17% | 4% | 33% |
| 3-6d | 145 | -2.7% | 22% | 3% | 29% |
| 6-10d | 224 | -2.1% | 27% | 3% | 18% |
| 10-21d | 444 | +0.2% | 52% | 8% | 9% |

**Matched-state analog** (current state mirrored, n=16 days): mean +1.1%, median +1.2%, P(up) 69%, P(+10%) 0%, P(-5%) 0%

Rules used: `{'d200': (None, 0.0), 'rsi': (40, 70), 'ret10': (0.11173120728929402, 0.211731207289294)}`

## 5. Market-implied (Upstox option chains)

| Underlying | Expiry | Spot | ATM IV | ATM straddle | 1σ move | Max pain | PCR | put−call IV |
|---|---|---|---|---|---|---|---|---|
| NIFTY | 2026-11-23 | 25,255.0 | 16.35% | 604.0 | 3.00% | 24,400 | 1.26 | +0.38 |
| BANKNIFTY | 2026-11-23 | 60,792.4 | 19.04% | 1,657.0 | 3.42% | 58,000 | 1.18 | -0.26 |
| MIDCPNIFTY | 2026-11-23 | 14,193.5 | 20.61% | 432.4 | 3.82% | 13,800 | 1.06 | +0.78 |

> The API's `expected_move` field is a 0.61×straddle convention, **not** a 1σ move. The `1σ move` column above is derived from the ATM straddle (÷0.7979÷spot).

## 6. Probability of the close on the target date

| Bucket | Vol-only + market-implied | Momentum/trend-adjusted | Blended 50/50 |
|---|---|---|---|
| <83 | 25.4% | 14.9% | 21.5% |
| 83-85 | 12.0% | 13.2% | 12.4% |
| 85-87 | 13.2% | 16.4% | 14.4% |
| 87-88 | 12.6% | 22.3% | 16.2% |
| 88-90 | 10.8% | 14.5% | 12.2% |
| 90-92 | 8.3% | 8.1% | 8.2% |
| >92 | 17.8% | 10.5% | 15.1% |

| Level | Side | Vol-only | Blended |
|---|---|---|---|
| 79.05 | below | 7.3% | 5.5% |
| 79.76 | below | 9.1% | 7.1% |
| 82.36 | below | 19.8% | 16.5% |
| 84.97 | below | 37.1% | 33.7% |
| 91.04 | above | 21.2% | 18.1% |
| 93.48 | above | 11.9% | 9.1% |
| 95.37 | above | 7.5% | 5.5% |

| Ensemble | Median | p10 | p25 | p75 | p90 | Mean | SD |
|---|---|---|---|---|---|---|---|
| vol-only | 86.64 | 80.06 | 83.24 | 90.30 | 94.21 | 86.96 | 6.06 |
| momentum-adjusted | 87.27 | 82.12 | 84.45 | 89.22 | 91.93 | 87.02 | 3.87 |
| blended | 86.90 | 80.78 | 83.76 | 89.85 | 93.15 | 86.98 | 5.35 |

## 7. Valuation snapshot (yfinance)

| trailing PE | forwardPE | priceToBook | dividendYield | returnOnEquity | marketCap | trailing Eps | beta |
|---|---|---|---|---|---|---|---|
| 15.37 | 11.88 | 1.87 | 2.63 | 0.13 | 1133039452160 | 5.64 | 0.34 |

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