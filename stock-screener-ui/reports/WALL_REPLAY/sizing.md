# Sizing plan — ₹1,00,000 → ₹10,00,000 (10×)

Not a promise. A path with explicit gates and a maximum loss per trade.

## The instrument

- NIFTY lot = **65**. 1 lot = 65 qty; 5 lots = **325 qty**.
- At a ~₹100 premium: 1 lot = ₹6,500 premium; 5 lots = **₹32,500** (fits ₹1L).
- Costs ≈ ₹95–130 per lot round trip; 5 lots ≈ ₹500–650 per trade.

## Risk per trade

| lots | qty | 20% premium stop | 10% premium stop |
|---|---|---|---|
| 1 | 65 | ₹1,300 (1.3%) | ₹650 (0.7%) |
| 2 | 130 | ₹2,600 (2.6%) | ₹1,300 (1.3%) |
| 3 | 195 | ₹3,900 (3.9%) | ₹1,950 (2.0%) |
| 5 | 325 | **₹6,500 (6.5%)** | **₹3,250 (3.3%)** |

A 20% stop at 5 lots is 6.5% of capital — **three losses in a row = −19.5%**.
Use the **10% stop** at 5 lots (3.3% risk) unless the wall is wide.

## The 10× arithmetic

Expectancy per trade at 5 lots with a 2R average win and a 1R loss:

| win rate | expectancy / trade | trades to +₹9,00,000 |
|---|---|---|
| 50% | ₹3,250 | ~277 |
| 55% | ₹4,225 | ~213 |
| 60% | ₹5,200 | ~173 |
| 65% | ₹6,175 | ~146 |

At 2–3 wall trades/day, that is **~3–5 months**, not days. The edge must be
real before size goes up — otherwise the same math runs backwards.

## Scaling gates (no skipping)

| stage | size | gate to move up |
|---|---|---|
| **S1 validate** | 1 lot | 30 trades, PF ≥ 1.3, max DD ≤ 10% of capital |
| **S2** | 2 lots | 30 trades, PF ≥ 1.4, max DD ≤ 12% |
| **S3** | 3 lots | 30 trades, PF ≥ 1.5, max DD ≤ 15% |
| **S4 target** | 5 lots | stay while PF ≥ 1.5 and DD ≤ 20% |

**Drop a stage** on: 3 consecutive losing days, or a drawdown > 20% of capital.
**Stop the day** after −2R (two full stops).

## What "usage" means here

- Capital is only used for **premium + costs**; no leverage beyond the lot size.
- Never more than **one position** open (no straddles/strangles in this book).
- Never average down. A losing wall trade is a wrong read, not a discount.
- Keep **20% of capital idle** as a buffer for gaps and cost drift.

## The honest part

₹1L → ₹10L is a **10×**. The plan above can get there only if the wall edge
survives ~150–250 trades with a 55–60% hit rate. The replay wave is the test:
if the 13 sessions do not show PF > 1.3 at 1 lot, size stays at 1 lot and the
10× is not attempted.

## Measured (in-sample, 2026-10-13 → 10-30, aggressive v3.4 config)

Config: 1-pt break, 100k OI, 15% stop, 20-min minimum hold, partial at the
target, 10% trail give-back.

| size | trades | wins | net / 13 sessions | PF | max DD | cycles to ₹9L |
|---|---|---|---|---|---|---|
| 1 lot | 19 | 5 | +₹10,414 | 3.21 | −₹1,623 | 86 |
| 3 lots | 19 | 6 | +₹34,074 | 3.84 | −₹4,304 | 26 |
| 5 lots | 19 | 6 | **+₹57,734** | **3.98** | **−₹6,985 (7%)** | **~16** |

At 5 lots the ₹30/order brokerage cap lifts PF from 3.21 to 3.98. ~16 cycles
≈ **10 months** to ₹9L if the edge holds. This is in-sample: 19 trades, two of
which (10-22, 10-26) carry most of the gross. Forward validation at 1 lot is
the gate before any size.
