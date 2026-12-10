# HAL — NSE big-player & market data (via `financeindia`)

*Fetched 2026-08-16 from NSE public endpoints via the `financeindia` Rust library. These are the
data points yfinance cannot provide: delivery %, bulk/block deals, insider trades, FII/DII flows,
and NIFTY valuation for comparison.*

## 1. Deliverable % (delivery position) — the real "big-player" gauge

Delivery % = shares actually taken home vs traded. High delivery = genuine accumulation;
low delivery = intraday churn/speculation.

| Date | Traded qty | Deliverable qty | **Delivery %** |
|---|---|---|---|
| 14-Aug | 15,37,351 | 9,53,191 | **62.0%** |
| 13-Aug | 15,95,991 | 5,15,605 | 32.3% |
| 12-Aug (results) | 29,01,166 | 9,59,835 | **33.1%** |
| 11-Aug | 4,47,081 | 2,22,748 | 49.8% |
| 10-Aug | 5,89,472 | 2,61,525 | 44.4% |
| 07-Aug | 10,83,102 | 4,53,553 | 41.9% |
| 06-Aug | 47,96,689 | 22,00,890 | 45.9% |
| 05-Aug | 6,55,940 | 4,07,079 | **62.1%** |
| 04-Aug | 6,86,746 | 3,28,243 | 47.8% |
| 03-Aug | 4,66,729 | 1,90,643 | 40.9% |

**Reading:** 10-session average delivery **46%**. Note the two extremes:
- **12-Aug (results day)** traded 29 lakh shares but only **33% delivered** → the ₹5,055 spike was
  largely intraday churn, not committed buying.
- **14-Aug** delivery jumped to **62%** on the pullback-to-support day → genuine accumulation into
  weakness. That is a bullish "smart-money" footprint.

## 2. Bulk & block deals (HAL)

- **Bulk deals:** **0** in 2026 (Jan–Aug).
- **Block deals:** **0** in 2026 (Jan–Aug).

No exchange-reported large negotiated trades — big positions are being built via normal delivery,
not block prints. (Different from NETWEB, whose ₹729 Cr opening block would have shown here.)

## 3. Insider trades (HAL)

- **0 insider trades** in 2025–2026 — consistent with a 71.6% government-promoter holding with no
  promoter activity. (No insider selling = no red flag from insiders.)

## 4. FII / DII market flows (14-Aug-2026)

| Category | Buy (₹ Cr) | Sell (₹ Cr) | Net (₹ Cr) |
|---|---|---|---|
| FII/FPI | 12,854 | 12,346 | **+508** |
| DII | 14,295 | 13,939 | **+356** |

Both FIIs and DIIs were **net buyers** in the market on the last session — supportive backdrop.

## 5. NIFTY 50 valuation for context (14-Aug-2026)

| | NIFTY 50 | HAL |
|---|---|---|
| P/E | **20.6×** | **36.1×** |
| P/B | 2.97× | — |
| Dividend yield | 1.17% | 0.40% |

HAL trades at **~1.75× the NIFTY 50 P/E** — the premium is the price of a defence monopoly with a
₹2.55 lakh crore order book, but it leaves little room for execution disappointment.

## Combined read for next week

Delivery pattern (62% on the dip, 33% on the spike), zero bulk/block/insider selling, and net-buying
FII/DII backdrop all point to **healthy accumulation, not distribution**. The risk is purely
valuation + delivery-execution on the Mk1A. Tactic unchanged: buy pullbacks toward ₹4,803/₹4,723;
the results-day spike was churn, not the real bid.
