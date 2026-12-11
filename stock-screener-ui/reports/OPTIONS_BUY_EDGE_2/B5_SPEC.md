# ITEM B5 — what actually makes an option premium expensive?

Read `BRIEF.md` in full first (environment, data, hard rules, output contract, palette).

A quantitative attribution — not a list of folklore.

Build a cycle panel from `atm_iv.parquet` + `spot.parquet` + `iv5.parquet` + `nifty_daily.parquet`,
all regressors **point-in-time as of the entry date**:
- `sqrt_T = sqrt(dte/365)`
- `iv5` (5-DTE ATM IV — vol-regime level)
- `rv20` (trailing 20-session realised vol, annualised) and `rv5`
- `iv_rank` (trailing 252-session percentile rank of `iv`)
- `weekday` dummies (Mon..Fri; drop one)
- `expiry_week` flag (`dte <= 5`)
- `gap_pct = spot/spot.shift(1) - 1`, `abs_ret1 = |ret1|`, `abs_ret5 = |spot/spot.shift(5) - 1|`
- `trend_strength = |spot/SMA20 - 1| / (ATR20/spot)`
- month-of-year dummies
- `vrp_vp = iv - rv20`
- `abs_gap_x_expiry_week` (one interaction: do event-ish days inflate more near expiry?)

## Regressions (statsmodels if importable; else OLS via `numpy.linalg.lstsq` — state which)
- **y1 = log(straddle / spot)** — how much you must pay, relative to the index
- **y2 = log(iv)** — the vol level itself
- optional **y3 = log(straddle / (spot * iv * sqrt_T))** — the residual "expensiveness" not explained
  by simple vol x sqrt-time

## Output
`out/B5_inflate.csv` columns:
`model,term,coef,std_err,t,p,effect_pct,effect_volpts,n,note,stable`
`effect_pct` = % change in premium per 1-unit move in the regressor (others fixed);
`effect_volpts` = the same in vol points where meaningful;
`stable` = whether the sign held in all three regimes (re-fit per regime and compare).
Record each model's `R2` and `n` machine-readably (a summary row or `out/B5_meta.csv`).

Then a plain-language ranking: top 6 things that make premiums expensive, top 3 that make them cheap,
each with effect size and regime-sign stability.

Figures:
- `figures/B5_coef.png` — coefficient plot (point + error bar) for the strongest 10-14 terms, sorted by
  magnitude, coloured by sign.
- `figures/B5_scatter.png` — strongest driver as a scatter with a fitted line, plus a residual histogram.

`headline`: the single strongest premium inflator with its effect size. `notes`: R2, n, which regressors
were NOT significant, whether the interaction matters, and `n_variants_tried` (how many specs you ran).

Result JSON → `out/B5_result.json`, exact schema in `BRIEF.md`.
Finish by printing the result JSON on ONE line.
