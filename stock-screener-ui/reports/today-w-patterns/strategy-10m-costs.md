# 10-month cost-aware check — causal W/M intraday policy (1h)

Generated 30 Dec 2026, 12:20 PM IST. Strictly causal detector (`chart_patterns/detectors/structure.py`), 50% banked at 0.5R / 50% at 1.5R, stop = entry ∓ 0.5R, stop-first on ambiguous bars, 20-bar cap.

## Costs are included
- Live runner: `reports/today-w-patterns/live_nifty_sensex.py:204` and `:402` call `backtest.costs.calculate_trading_costs` on the ITM proxy premium × lot for every LIVE and CLOSED signal.
- Historical simulation: `simulate_nifty_sensex.py` uses the same single-source cost function.
- 10-month check: INR uses `backtest.costs.calculate_trading_costs`; USD futures use explicit conservative round-turn fees (NQ/MES $4, MGC $6, CL $12) and report gross vs net.

## 10 months (4 Mar – 29 Dec 2026), 1h bars

| Instrument | Trades | Win % | Raw pts | Gross | Costs | Net | PF | Max DD |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **^NSEI** (INR, Δ0.70 × lot 65 proxy) | 51 | 37.3% | +1,660.7 | +₹75,562 | ₹518 (0.7% of gross) | **+₹75,044** | **1.50** | −₹52,388 |
| NQ=F ($20/pt) | 186 | 26.9% | −56.8 | −$1,135 | $744 | −$1,879 | 0.99 | −$39,371 |
| MES=F ($5/pt) | 254 | 25.2% | −881.6 | −$4,408 | $1,016 | −$5,424 | 0.65 | −$6,657 |
| MGC=F ($1/pt) | 210 | 26.7% | −425.9 | −$425.9 | $1,260 | −$1,686 | 0.52 | −$1,757 |
| CL=F ($1,000/pt) | 105 | 29.5% | −25.1 | −$25,105 | $1,260 | −$26,365 | 0.59 | −$30,725 |

**Monthly pooled US futures (4 instruments):** 4 positive months (Jun +$14,120 PF 1.40, Jul +$13,869 PF 1.64, Oct +$11,374 PF 1.41, Dec +$5,638 PF 1.22) and 6 negative (Mar/Apr/Sep worst, PF 0.31–0.49).

## Honest takeaway
- **NIFTY 1h over 10 months is positive net after costs (PF 1.50), with cost drag only 0.7% of gross** — costs are *not* what hurts NIFTY; stop placement and regime are.
- **US futures 1h over 10 months are gross-negative before costs** — costs add to the loss but are not the root cause. The 8-day cross-market profits were a favourable short window, not a 10-month edge.
- Caveats: yfinance 1m is capped at ~7 days, so 10-month validation uses 1h bars; INR P&L is an ITM delta-0.70 proxy (no historical NIFTY option premiums locally); futures contract multipliers/fees are stated assumptions; stop-first is conservative; no orders are placed.
