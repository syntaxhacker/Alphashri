# ITEM C2 — the "too expensive" boundary: at what premium does buying stop working?

Read `BRIEF.md` in full first (environment, data, frozen fills, hard rules, GATE, output contract, palette).

## Why this item exists (wave-1 context — do not re-derive it)
Wave 1 answered *where* buying is profitable (nowhere reliably) but only partly answered the second
half of the question: **which conditions make premiums too expensive to buy.** Known wave-1 pieces:
- `B7` established that rich **IV rank** is the single most damaging condition: the buyer's win rate
  collapses monotonically *within* every near-DTE bucket (dte 4-7: 42.5%→14.3%; 15-30: 45.1%→7.8%;
  31-90: 46.2%→19.1%).
- `B5` (attribution pass) fitted `log(straddle/spot)` on point-in-time drivers: tenor (+344% per
  +1 sqrt-year of dte), 5-DTE IV (+3.2% per vol pt), 20-day realised vol (+2.5%/vol pt), VRP
  (+1.3%/vol pt), big near-expiry gaps (+8.5% per +1% gap on dte≤5 rows), front expiry week
  (−71.5%, functional-form dependent), January the most expensive month.
- `B0` corrected: unconditional buyer P(break-even) = **45.6%**, mean after-cost ratio 1.003,
  mean +109 pts / **median −60 pts**.

## Your task — turn all of that into ONE quantitative "too expensive" surface
Build the cycle panel yourself from `atm_iv.parquet` + `settle.parquet` + `spot.parquet` +
`nifty_daily.parquet` + `iv5.parquet`, priced through `opteng.Panel` so it is engine-consistent
(do NOT reuse any pre-computed P&L column; recompute):
- entry at `d`, exit by **real cash settlement** at the real `s_settle` of the expiry;
- buyer fills and fees exactly as in BRIEF.md; P&L in points per contract;
- scale-free statistic = `be_ratio = |settle − strike| / (entry_fill + fees_pts)`, so
  `be_ratio > 1` ⇔ the trade made money. Report both `mean be_ratio` and `P(be_ratio > 1)`.

### 1. The richness boundary (2-D surfaces)
For every cycle compute the point-in-time richness state and report a 2-D grid of
`P(be_ratio > 1)` and `mean be_ratio` with `n` in every cell:
- **IV rank × DTE** (rank quintiles 0-20,20-40,…,80-100 × dte bands 1-3,4-7,8-14,15-30,31-90,>90);
- **VRP (iv − rv20) quintiles × DTE bands**;
- **ATM IV level × DTE bands** (to separate the IV *level* from the IV *rank*, which B1 showed
  proxies DTE).
Mark on the figure the contour where the buyer reaches a coin-flip (P = 50%) after costs, and the
region where P < 40% (unambiguously too expensive).

### 2. The cost boundary
The buyer's cost is a fill wedge (half-spread + slippage) plus NSE fees. Compute, for each of the
3 (or 4) most favourable cells you find, the **break-even cost multiplier** `m*`:
the largest `m` such that a buyer still breaks even when the wedge is scaled to `m × (HALF_SPREAD +
SLIPPAGE)`. Report `m*` per cell. A cell whose `m* < 1` loses money at the *real* cost today.

### 3. Predicted richness vs outcome
Fit (least squares; `numpy.linalg.lstsq` is fine — `statsmodels` is NOT installed) the B5-style
premium model `log(straddle/spot) ~ tenor + iv5 + rv20 + vrp + |gap|·1[dte≤5] + month dummies` on the
same panel, again with everything stamped at the entry close. Then put the panel into **deciles of
predicted richness** (out-of-sample style: expanding refit, or a simple 2-fold split, your call —
disclose it) and show, per decile, the actual `P(be_ratio > 1)` and `mean be_ratio`. This is the
direct answer to "which conditions make premiums too expensive": the top decile of predicted
richness should be the worst for buyers. Quantify the gap between the top and bottom decile.

## Output (exact paths)
- `reports/OPTIONS_BUY_EDGE_2/C2_boundary.py`
- `reports/OPTIONS_BUY_EDGE_2/out/C2_boundary.csv` (the 2-D grids, long format)
- `reports/OPTIONS_BUY_EDGE_2/out/C2_richness_deciles.csv`
- `reports/OPTIONS_BUY_EDGE_2/figures/C2_boundary.png` (heat map IV-rank × DTE + VRP × DTE)
- `reports/OPTIONS_BUY_EDGE_2/figures/C2_deciles.png` (predicted-richness deciles vs actual outcome)
- `reports/OPTIONS_BUY_EDGE_2/out/C2_result.json` (EXACT schema from BRIEF.md)

Heat maps: use a diverging colour map centred on 50% (greens above, reds below), annotate every
cell with `n`, and label both axes.

## GATE
This is an attribution/mapping item, so the honest gate is **statistical stability**: any boundary
you report must hold **in all three regimes** (report per-regime grids) and must not depend on the
top decile being driven by <30 cycles. Report `gate: "pass"` only if the "expensive ⇒ bad" ordering
is monotone and sign-stable across all three regimes; otherwise `"fail"` with the reason.

## Honesty requirements
- Every quoted number recomputed from your own CSV; no recalled figures.
- Disclose the total number of grid cells and fitted models as `n_variants_tried`.
- State the DTE confound explicitly if any richness signal is really just a maturity proxy.
