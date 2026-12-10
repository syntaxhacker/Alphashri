# F1 — Does selling the far wing rescue the option buyer? (debit vertical spreads, 5-year causal)

Read `BRIEF.md` FIRST (environment, frozen fills, regimes, GATE, output JSON schema, palette).
Work ONLY in `reports/OPTIONS_BUY_EDGE_2/`. **NEVER run any git command.**

**Why this exists.** Every long-premium cell in this programme loses to the same force: the
variation-risk premium (the seller's documented edge). A **debit vertical spread** buys the near wing
and *sells* the far wing, so it pays back part of that premium. If the buyer's problem is the VRP, the
spread should be materially less bad than the naked long. This is a real trader's structure and a
genuine, untested candidate.

## Inputs
- `out/B0_breakeven.csv` — the frozen per-cycle long-ATM panel. Cols:
  `date,expiry,dte,iv,strike,straddle,fill,fees_pts,be_move,realised_move,be_ratio,pnl_pts,spot,settle,regime`.
  Use `date,expiry,strike,spot,settle,regime,dte` from it — do NOT rebuild the cycle set.
- `experiments/data/nse_bhavcopy/nifty_opt_eod.parquet` — per-contract real `close` (for every leg).
- `reports/OPTIONS_REAL_5Y/opteng.py` — frozen `leg_fee`. Do not modify.

## Trade definition (causal, real prices only)
For each cycle, with `step` = the real strike interval of that expiry's grid (derive from the
bhavcopy; disclose it) and width `w ∈ {1, 2, 3}` strikes:
- **Call debit spread**: long the ATM `CE` at `strike`, short the `CE` at `strike + w*step`.
- **Put debit spread**: long the ATM `PE` at `strike`, short the `PE` at `strike - w*step`.
- Entry (on the cycle date): `long_fill = close_long * 1.005`, `short_fill = close_short * 0.995`
  (the seller receives the worse side). `net_debit = long_fill - short_fill`.
- Exit at expiry: the spread's intrinsic payoff
  `payoff = clamp(settle - strike, 0, w*step)` (call) / `clamp(strike - settle, 0, w*step)` (put).
- `pnl_pts = payoff - net_debit - (leg_fee(long_fill,75,'BUY') + leg_fee(short_fill,75,'SELL'))/75`.
- Also record the **mid** (no wedge) version and the 3×-cost version, and `be_ratio`
  (`payoff / net_debit+included costs`, guarded).
- Drop and count cycles with a missing leg row (report how many).

## Conditions (causal) to test
Also slice by the conditions already computed causally in this programme:
unconditional; `|gap| >= 1.5%` on the entry day (`B5`/`T2` definition, from `nifty_daily.parquet`);
`cheap` (`iv_rank <= 20`); `squeeze`/`trend_up` if cheaply derivable, otherwise skip and say so.
At minimum report **unconditional + |gap|>=1.5% + cheap**.

## Grid, regimes, gate
Grid = 2 structures × 3 widths × 3 conditions = **18 cells** (disclose; plus the 0×/1×/3× cost
columns and strike-near vs strike-far variants). Regimes `2020-2021 / 2022-2023 / 2024-2025`.
GATE (BRIEF) = positive AND `n>=30` AND positive in all three regimes AND positive at 3× cost.

## Outputs
- `F1_spreads.py` (progress `flush=True`, runtime < 10 min).
- `out/F1_spreads.csv` — one row per cell: `structure,width,condition,n,mean,median,win,r2020_2021,
  r2022_2023,r2024_2025,cost3x_mean,mean_0x,mean_1x,be_ratio_median`.
- `figures/F1_spreads.png` — dark theme: panel A mean pts by structure×width (vs the naked long
  benchmark drawn as a horizontal line from `B0_breakeven.csv`'s mean), panel B per-regime bars for
  the best cell, panel C 0× vs 1× vs 3× cost.
- `out/F1_result.json` — exact BRIEF schema. `n_variants_tried` = the cell count. The `headline` must
  state plainly whether the spread does better than the naked long (quote the naked-long benchmark) and
  whether any cell passes the gate. A negative answer is a fine answer.
