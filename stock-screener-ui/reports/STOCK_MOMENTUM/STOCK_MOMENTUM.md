# Indian cash equities — momentum / pattern study (vectorbt)

**Verdict: no edge.** Three systematic stock strategies lose **before** costs and
after. The only usable output is the weekly "booming" watchlist.

## Setup

- Universe: 66 liquid NSE names (the repo's `experiments/data/b15m_2025_*.pkl` list).
- Data: yfinance daily, 2 years (2024-10-30 → 2026-10-30), 496 sessions.
- Costs: 0.25% round trip (delivery: STT 0.1% sell + stamp 0.015% + brokerage + GST).
- Train: before 2025-10-01. Test: after.
- Engine: vectorbt 1.2.0 (`scripts/stock_momentum_vbt.py`).

## Strategies

| strategy | rule |
|---|---|
| **CSM top10** | long the top-10 by 20-day return, weekly rebalance, equal weight |
| **Donchian 20/10** | close > 20-day high and > 50-DMA; exit < 10-day low |
| **EMA 20/50** | 20-EMA crosses above 50-EMA; exit on the cross down |

## Results (₹, 1 lot-equivalent, ₹1L book)

| strategy | split | n | win% | gross | fees | net | PF | DD |
|---|---|---|---|---|---|---|---|---|
| CSM top10 | train | 1,088 | 63% | **−8,007** | 8,976 | −16,983 | 0.65 | −22,917 |
| CSM top10 | test | 1,314 | 65% | **−2,149** | 8,889 | −11,039 | 0.74 | −14,733 |
| Donchian 20/10 | train | 281 | 33% | +2,074 | 4,211 | −2,137 | 0.90 | −7,332 |
| Donchian 20/10 | test | 364 | 30% | **−9,915** | 5,692 | −15,607 | 0.54 | −16,239 |
| EMA 20/50 | train | 255 | 22% | **−12,179** | 3,004 | −15,184 | 0.40 | −15,566 |
| EMA 20/50 | test | 165 | 27% | **−3,352** | 1,909 | −5,262 | 0.64 | −6,032 |

The gross is negative in 5 of 6 cells. Costs (₹2k–9k) make it worse, but they are
not the only problem — the pattern itself does not pay.

## This week's "booming" list (1-week return, above 50-DMA, volume > 1×)

| stock | 1w | 1m | 3m | vol ratio |
|---|---|---|---|---|
| TRENT | +10.6% | +15.1% | +0.4% | 1.14 |
| DRREDDY | +10.0% | +9.7% | +17.8% | 1.56 |
| DIVISLAB | +9.3% | +5.3% | +21.4% | 1.16 |
| ADANIPORTS | +8.7% | +2.9% | +9.0% | 1.15 |
| KOTAKBANK | +7.2% | +10.7% | +18.3% | 1.02 |
| PVRINOX | +7.1% | +20.3% | +32.2% | 1.31 |
| POWERGRID | +7.1% | +1.7% | −6.8% | 1.02 |
| LT | +6.2% | +3.0% | −1.7% | 1.17 |
| CIPLA | +3.1% | +2.4% | −6.4% | 1.62 |
| INFY | +2.7% | +19.2% | +4.9% | 1.07 |

This is a **watchlist**, not a signal. The systematic test says buying these on
the pattern does not pay.

## What might work instead

- **Longer holds** (months, not days) — the daily pattern is too noisy and the
  cost per turnover too high.
- **Fundamental / quality screens** — `scripts/market/us_scorecard.py` and
  `scripts/market/screens.py` (US) or the Deep Value engine for India.
- **Lower turnover** — 1,088–1,314 trades is a cost machine; a 12-month hold has
  ~1/20th the cost.
- **Event-driven** — earnings reactions, index inclusion, corporate actions
  (the Event Radar tab).

## Reproduce

```bash
.venv/bin/python scripts/stock_momentum_vbt.py
```

---

## Autoresearch (68 configs, vectorbt)

Levers: lookback 20/60/120, top 5/10, weekly/monthly rebalance, NIFTY 200-DMA
market filter, vol-adjusted momentum, Donchian 20/50 entry × 10/20 exit ×
50/200 trend, EMA 20/50 and 50/200.

**A PF 6.02 config appeared — and it was an artifact.** The 200-DMA was computed
after reindexing NIFTY to the 2-year stock panel, so the filter had a 200-day
warm-up: the book only traded **Sep 2025 → Mar 2026 (7 months)**, and one month
(Mar 2026, +₹11,160) was 65% of the P&L.

With a **5-year NIFTY history** (200-DMA available from 2021), the best
train-gated configs are:

| config | train PF | test PF | test net |
|---|---|---|---|
| Donchian 50/10/200 | 2.52 (31) | **0.62** (220) | −₹11,521 |
| Donchian 20/10/200 | 1.89 (55) | 0.52 (291) | −₹15,905 |
| CSM 120/10/M, no mkt filter | 1.69 (763) | 0.31 (941) | −₹23,694 |
| CSM 120/5/W, vol-adj | 1.15 (278) | 0.73 (584) | −₹11,884 |

**No config survives.** The stock swing patterns have no out-of-sample edge.

**Lesson:** a market-filter warm-up can silently shrink the sample to a few
months and manufacture a high PF. Always print the first/last trade date and the
monthly table before believing a PF.
