# F2 — Is the buyer's loss the vol premium or the trading costs? (zero-cost decomposition)

Read `BRIEF.md` FIRST. Work ONLY in `reports/OPTIONS_BUY_EDGE_2/`. **NEVER run any git command.**

**Why this exists (the user's second question, in the cost dimension).** C2 found the average buyer is
fair only if the cost wedge shrinks to ~60% (`m* = 1.66`). But that is one unconditional number. This
item decomposes, **per condition and per maturity**, how much of the buyer's loss is *frictional*
(the half-spread + slippage + fees) and how much is *structural* (the realised move simply does not
beat the fair premium). If the zero-cost P&L is already negative, no cost improvement saves the buyer;
if it is positive, the wedge is the binding constraint and the conditions where that happens are the
trader's real shortlist.

## Inputs
- `out/B0_breakeven.csv` — the frozen per-cycle panel. Key columns: `straddle` (fair ATM mid),
  `fill` (what the buyer actually paid), `fees_pts`, `realised_move`, `be_move`, `be_ratio`,
  `pnl_pts`, `dte`, `regime`, `spot`.
- `experiments/data/nse_bhavcopy/nifty_opt_eod.parquet` and `nifty_daily.parquet` for the conditioning
  variables already used elsewhere (gap, VRP, rv20) — or reuse columns already present in the panel.
- Do NOT modify any existing file. Do NOT rebuild the panel.

## Metrics (all from the panel, no new prices)
For each cycle define three P&L levels for the **straddle** (the vol-neutral instrument):
- `pnl_0x = realised_move - straddle`  (fair value: mid premium, no wedge, no fees)
- `pnl_1x = realised_move - fill - fees_pts`  (what a trader actually got)  ← equals `pnl_pts`
- `pnl_3x` = tripling BOTH the wedge (`fill - straddle`, which is paid on entry and again on exit) and
  the fees.
Then, per cell (condition × dte band), report: mean/median `pnl_0x`, `pnl_1x`, `pnl_3x`, the
**wedge multiplier `m*`** (the largest multiple of the real wedge+fees at which the cell mean is still
>= 0 — solve it exactly, and mark cells whose `m* >= 1` as "fair at real costs"), `P(pnl_0x > 0)`,
`P(pnl_1x > 0)`, and per-regime means at 0× and 1×.
Finally compute the **loss split**: `cost_fraction = (mean_1x - mean_0x) / |mean_1x|` where
`mean_1x < 0` — i.e. how much of the realised loss the wedge explains versus the structural gap.

## Conditioners
Causal (expanding) quintiles + fixed cuts where meaningful: `dte` bands (1-3, 4-7, 8-14, 15-30,
31-90, >90), `|gap|` (T2 definition), `iv_rank`, `vrp_vp` (if present in the panel), and the raw
`iv` level. Disclose the cell count.

## Outputs
- `F2_breakdown.py` (progress `flush=True`, < 10 min).
- `out/F2_breakdown.csv` — one row per cell with all fields above.
- `figures/F2_breakdown.png` — dark theme: panel A mean pnl at 0× / 1× / 3× by dte band, panel B `m*`
  by dte band with the `m*=1` fair line drawn, panel C the loss-split bar (cost vs structural) by
  dte band, panel D `pnl_0x` by |gap| quintile.
- `out/F2_result.json` — exact BRIEF schema, **`gate` = `"attribution"`** (this measures, it does not
  trade). `n_variants_tried` = the cell count. The `headline` must state plainly: (i) is the
  unconditional zero-cost buyer P&L positive or negative; (ii) at which conditions is `m* >= 1`
  (i.e. the buyer is fair at real retail costs); (iii) roughly what share of the loss is costs versus
  the structural vol premium.
