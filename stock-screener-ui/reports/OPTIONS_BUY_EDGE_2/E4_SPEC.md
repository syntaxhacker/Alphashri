# E4 — Which wall conditions make the premium too expensive?

Read `E_BRIEF.md` FIRST, then `BRIEF.md`. Work ONLY in `reports/OPTIONS_BUY_EDGE_2/`.
**NEVER run any git command.**

**Why this exists (the user's second question):** the walls tell you *where* the index may turn, but
a buyer also needs to know *when the premium is inflated*. This item measures the real ATM premium's
richness as a function of wall geometry — squarely the question "which conditions will increase
premiums too much".

## Inputs
- `out/B0_breakeven.csv` — the frozen per-cycle buyer panel. Cols include
  `date,expiry,dte,iv,strike,straddle,fill,fees_pts,be_move,realised_move,be_ratio,pnl_pts,spot,`
  `settle,regime`. **Reuse as-is — do NOT rebuild or refit it.**
- `experiments/data/nse_bhavcopy/nifty_opt_eod.parquet` — `oi`, `doi` (the walls).
- `experiments/data/nse_bhavcopy/nifty_daily.parquet` — index levels.

## Method
For every cycle in `B0_breakeven.csv`, compute wall geometry from the **previous session's EOD OI**
for that cycle's `expiry` (causal — never the entry day's own OI):
- `Wnear_PE` / `Wnear_CE` = max-OI strike within ±2% of spot on the previous session.
- `dist_pe_pct = (spot − Wnear_PE)/spot`, `dist_ce_pct = (Wnear_CE − spot)/spot`.
- `inside = (dist_pe_pct > 0) and (dist_ce_pct > 0)` (spot strictly between the local walls).
- `pcr_oi`, `max_pain_dist_pct = (spot − max_pain)/spot`.
- `wall_conc = max(oi_PE_total, oi_CE_total)/total_oi`.

Bucket each conditioner into **causal quintiles** (expanding percentile over strictly-earlier cycles
in chronological `(date,expiry)` order — never a full-sample quantile) and also report the raw
`inside` yes/no split.

For every cell compute `be_ratio` median **and** mean, `pnl_pts` mean, win rate, per-regime
(`2020-2021/2022-2023/2024-2025`), and the 3×-cost mean. `be_ratio` (dimensionless, realised/break-
even) is the comparable metric across DTE — quote it first, points second.

Also fit, with `numpy.linalg.lstsq` (statsmodels is NOT installed), `be_ratio ~ geometry` and report
coefficients with OLS t-stats. This is descriptive pricing attribution, not a trade.

## Outputs
- `E4_inflate.py` (progress `flush=True`, < 10 min).
- `out/E4_inflate.csv` — one row per conditioner cell with all fields.
- `out/E4_coef.csv` — the regression coefficients + t-stats.
- `figures/E4_inflate.png` — dark theme: panel A `be_ratio` median vs distance-to-wall deciles,
  panel B inside vs outside vs broken-out, panel C `be_ratio` vs `pcr_oi` quintiles, panel D the
  `wall_conc` quintiles.
- `out/E4_result.json` — BRIEF schema with **`gate` = `"attribution"`** and `rk="ratio"` if the
  builder supports it (if unsure, leave the default). `n_variants_tried` = number of conditioner
  cells. The `headline` must state plainly **which wall conditions make the premium richest**
  (and whether any of them is cheap).
