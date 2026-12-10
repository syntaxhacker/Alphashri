# MNQ — ICT Sweep → iFVG → LRL — **v1 (FROZEN)**

Frozen on 2026-10-16. Do not modify this folder; make changes in a new version
(`v2/`) so v1 stays reproducible.

## Files
- `generate_mnq_ict_report_v1.py` — self-contained generator (writes `MNQ_ICT_SETUPS_report_v1.html` + `figures/`)
- `MNQ_ICT_SETUPS_report_v1.html` — report, 9 tabs (1–9 min)
- `figures/` — 259 annotated charts

## Data
- CME **MNQ** 1-minute CSV: `/media/mysyntax/LENOVO_USB_/cme-futures-ohlc-main/MNQ/MNQ_1min_20260120_20260415.csv`
- RTH only (09:30–16:00 ET). Bar sizes 2–9m are resampled from the 1m onto a 09:30-anchored grid.
- Sample: 61 sessions, 2026-01-20 → 2026-04-15 (one uptrend regime).

## Setup (detector)
1. **Liquidity sweep** — a bar wicks **2–45 pts** below a prior 3-bar fractal swing low / prior-day low and closes back above it.
2. **Displacement + FVG** — within 5 bars, a bar with body ≥ **55%** of range and range ≥ **1.2 × ATR(14)** leaves a ≥ **3 pt** bullish FVG → the **iFVG** entry zone.
3. **Entry** at the FVG midpoint (consequent encroachment); **SL** 2 pts beyond the sweep wick.
4. **Target (LRL)** = nearest unswept buy-side liquidity (swing high / PD high) that is ≥ **2R** away. *See limitation below.*
5. One trade per distinct sweep; entry-fill window = 90 min; forward horizon = 240 min. Both long & short mirror setups detected.

## Results (gross R, 61 days)
| TF | n | win | avgR | sumR | PF |
|--:|--:|--:|--:|--:|--:|
| 1m | 87 | 41% | +0.54 | +46.8 | 1.92 |
| 2m | 43 | 26% | −0.11 | −4.6 | 0.85 |
| 3m | 28 | 36% | +0.46 | +12.8 | 1.71 |
| 4m | 26 | 46% | +0.72 | +18.7 | 2.33 |
| 5m | 21 | 38% | +0.33 | +6.9 | 1.53 |
| 6m | 20 | 40% | +0.22 | +4.3 | 1.36 |
| 7m | 12 | 42% | +0.29 | +3.5 | 1.50 |
| 8m | 8 | 50% | +0.52 | +4.1 | 2.03 |
| 9m | 14 | 57% | +0.88 | +12.4 | 3.06 |

## $50k prop sim (risk 1% = $500/trade, MNQ $2/pt, $1.50/contract RT)
Rules: trailing DD $2,000 · target $3,000 · daily loss $1,000.
**Prop-viable:** 4m LONG +$8,289 (DD $510) · 3m LONG +$7,118 (DD $1,812) · 5m LONG +$3,760 (DD $892).
**Fails prop DD/daily:** 1m ALL (+$20,990 but DD $5,935, worst day −$2,096), 2m (loses), 9m SHORT, etc.

## Known limitation to fix in v2 (LRL drawing + definition)
v1 draws LRL as a **horizontal** dashed level at the nearest ≥2R buy-side pool. The intended ICT
concept is different:
- **LRL = the buy-side liquidity ABOVE** (the prior swing highs / "data high"), i.e. the path of
  least resistance after the sell-side sweep — *not* an arbitrary nearest level.
- It should be drawn as the **reference-image style**: a **diagonal "low resistance liquidity"
  annotation** pointing into a **green target zone** that runs from entry up to that old high.
- Trade logic intended: sweep of the low → break of local resistance → **enter on the iFVG** →
  **hold to the buy-side liquidity (old/data high)**.

v1 target selection (nearest ≥2R pool) is a stand-in for that; v2 will target the actual old high
and render the diagonal LRL annotation + green reward zone.
