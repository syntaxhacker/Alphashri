# MNQ — ICT Sweep → iFVG → LRL — **v2**

Same sweep/entry/SL detection as v1 (frozen). v2 changes **only the LRL target + how it is drawn**,
and shows **two target rules side by side** via a toggle.

## Files
- `generate_mnq_ict_report_v2.py` — self-contained generator
- `MNQ_ICT_SETUPS_report_v2.html` — **rule toggle (T1 / T3)** at top, then **1–9 min tabs** (465 charts)
- `figures/` — 465 charts (both rules)

## LRL rules tested (from the 4-way study)
| Rule | definition | whole-sample sumR (L+S) | win% | best $50k prop config |
|---|---|--:|--:|---|
| **T1** | nearest **untapped** swing high above entry | **+114.2** | 63% | **3m LONG +$9,669 (DD $802)** |
| T3 | most recent swing high **broken** by the displacement (local resistance) | +61.9 | 77% | 1m LONG +$3,900 (DD $555) |
| (T0) | v1 baseline: nearest pool ≥2R | +101.1 | 32% | 4m LONG +$8,289 |
| (T2) | prior-day high | +69.5 | 31% | 4m LONG +$8,587 |
| (T4) | highest untapped high in lookback | +63.3 | 33% | — |

**T1 = best overall** (highest total R + highest win rate → smoothest). **T3 = smoothest/safest**
(highest win rate, lowest drawdown) but lower net. Both are implemented in v2.

## Chart style (matches the reference image)
- **Green reward zone**: entry → LRL, with a diagonal **"low resistance liquidity"** arrow (rotated label)
- **Red risk zone**: entry → SL
- **Blue iFVG band**: the entry gap
- dotted **sweep** level + sweep-extreme marker; **entry** triangle; **exit** X with the result
- right-edge tags: `LRL <price> · <R>`, `SL <price>`, `sweep <price>`

## Caveats
Same as v1: 61 sessions (single uptrend regime), tiny samples at 4m+ (7–14 trades), drawdown measured
realized-only, short side unreliable in this regime. T1 numbers benefit from a high win rate on
nearer targets — verify out-of-sample before trusting.

v1 is frozen in `../v1/` and untouched.

## v2.1 fixes (2026-10-16)
- **LRL/SL always visible**: the y-range now includes **both** SL and LRL regardless of direction. Bug: for
  SHORT trades the LRL (below) was omitted from the axis minimum → the line was drawn off-screen (the
  "I don't see the LRL" charts). Verified: **0/461** charts now place LRL/SL outside the y-range.
- **Compact iFVG box** (gap + a couple of bars to the entry) instead of a band stretched to the exit.
- **Diagonal LRL pointer** re-oriented to the reference-image style, label clamped so it never clips.
- **Edge cases removed**: reject setups whose FVG dips to/below the sweep extreme → **0** geometry issues
  (was 5/465). Trades: 465 → 461.

