# NUVAMA — Earnings History & Event Playbook

**As of:** 2026-11-06 · **Last close:** ₹1,848 · **Next event:** not announced · **Market cap:** ₹34,107 cr

## 1. Next event

No scheduled event found; pass `--next-date YYYY-MM-DD` if the board meeting is known.

## 2. Earnings reaction history

Reaction = close-to-close move on the **first session after** the announcement (T+1, NSE convention).

| Announced | Quarter | EPS surprise | Prev close | Gap | T+1 move | Close loc | Pre-20d run-up | T+5 drift |
|---|---|---|---|---|---|---|---|---|
| 2026-07-30 | Q1 FY2027 | +2.8% | ₹1,793 | +0.92% | +0.58% | 0.29 | -1.4% | -8.9% |
| 2026-05-11 | Q4 FY2026 | +4.3% | ₹1,599 | -1.49% | -3.16% | 0.10 | +23.5% | -5.2% |
| 2026-01-23 | Q3 FY2026 | -2.7% | ₹1,333 | -1.67% | -5.06% | 0.33 | -12.5% | +1.4% |
| 2025-11-04 | Q2 FY2026 | +3.2% | ₹1,430 | -0.66% | +2.24% | 0.61 | +3.2% | +0.9% |
| 2025-08-13 | Q1 FY2026 | -1.8% | ₹1,386 | +0.72% | +0.43% | 0.51 | -7.7% | +0.3% |
| 2025-01-31 | Q3 FY2025 | +6.9% | ₹1,119 | -0.80% | -2.77% | 0.46 | -20.2% | +4.5% |
| 2024-10-25 | Q2 FY2025 | +9.7% | ₹1,336 | +2.54% | -1.83% | 0.10 | -1.5% | +6.7% |
| 2024-07-26 | Q1 FY2025 | +14.6% | ₹1,140 | +2.59% | +5.39% | 0.69 | +15.8% | -1.7% |

## 3. What the history says

| Metric | Value |
|---|---|
| Events with surprise data | 8 |
| Beat rate | 75% (6 beats / 2 misses) |
| Avg EPS surprise | +4.6% |
| Avg T+1 move (all) | -0.52% |
| Avg T+1 move — beats | +0.07% |
| Avg T+1 move — misses | -2.31% |
| **Beat-and-fade rate** | 50% of beats closed lower |
| Avg gap / intraday | +0.27% / -0.80% |
| Avg pre-20d run-up (beats) | +3.2% |
| Avg T+5 drift (beats) | -0.6% |
| Max up / max down | +5.39% / -5.06% |

> ⚠️ **Beat-and-fade stock:** 50% of EPS beats still closed red on T+1. The market is selling the expectation, not the print — size the event accordingly.

## 4. Expected move

| Basis | Move |
|---|---|
| Mean |T+1| (last 8) | ±2.68% |
| Median |T+1| | ±2.50% |
| Interquartile range | ±1.52% – ±3.64% |
| Worst case in window | ±5.39% |
| ATR(14) | ±4.18% |
| 20-day realised vol (ann.) | 41% |

**Working expected move used below: ±2.68%.**

## 5. Current technical setup

| Indicator | Value |
|---|---|
| Close | ₹1,848 |
| SMA20 / 50 / 100 / 200 | ₹1,759 / ₹1,752 / ₹1,772 / ₹1,563 |
| RSI(14) | 59.0 |
| MACD / signal / hist | 28.8 / 11.3 / 17.5 |
| ADX / +DI / −DI | 17.1 / 24.9 / 17.8 |
| Bollinger | ₹1,610 – ₹1,907 |
| 52-week range | ₹1,097 – ₹2,066 (-10.5% from high) |
| Last volume vs 20d | 1.48x |

## 6. Scenario map

| Level | Price | Meaning |
|---|---|---|
| +2× expected | ₹1,947 | strong beat + guidance raise |
| Resistance 2 (60d high) | ₹1,936 | full trend repair |
| Resistance 1 (20d high) | ₹1,936 | event breakout |
| +1× expected | ₹1,898 | in-line beat |
| Reference close | ₹1,848 | pre-event |
| −1× expected | ₹1,799 | miss / weak guide |
| −2× expected | ₹1,749 | miss + cut |
| Support 1 (20d low) | ₹1,595 | first defence |
| Support 2 (60d low) | ₹1,595 | structural support |

## 7. Pre-event checklist

- [ ] Confirm the **board-meeting date and time** from the BSE/NSE filing (not a data vendor).
- [ ] Write down **consensus EPS and revenue** before the print; note the tax rate and other-income base.
- [ ] Check **segment mix**: the high-margin engine vs the low-growth tail (see `references/earnings-play-checklist.md`).
- [ ] Check **cash conversion**: CFO/EBITDA, working-capital days, receivables/inventory build.
- [ ] Note **positioning**: FII/DII trend, futures OI, free float, pre-event 20-day run-up.
- [ ] Mark the **levels**: 20/50/200-DMA, 20/60-day swing high/low, ±1×/±2× expected move.
- [ ] Pre-commit **invalidation**: price level, thesis level (e.g. segment growth), and time stop (T+3/T+5).
- [ ] Size for the **gap**, not the intraday range — NSE event gaps routinely exceed ATR.

Full procedure: `references/earnings-play-checklist.md`.

## 8. Caveats

- yfinance timestamps are US-time and occasionally land on a weekend; the script maps every event to the **next NSE session** (T+1). Verify against the exchange filing if the reaction day matters.
- `Surprise(%)` is yfinance's EPS surprise vs its own consensus; vendors disagree (a +1% beat can be a PAT miss below the line).
- Expected move is backward-looking (last 8 events). It ignores the current option chain and event-specific positioning.
- This is research tooling, not investment advice.
