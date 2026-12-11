# ITEM B3 — the "buy it only when it is cheap" rule

Read `BRIEF.md` in full first (environment, data, frozen fills, hard rules, GATE, output contract, palette).

**Question:** the seller side is the established edge (real VRP ≈ +10.9 pts/cycle on the ATM
straddle). The buyer's only hope is the *inverse* condition: buy when implied vol is genuinely below
what gets realised — i.e. when the premium is cheap. Test that honestly.

Build the cycle panel from `atm_iv.parquet` + `settle.parquet` + `spot.parquet` + `nifty_daily.parquet`
(**point-in-time features only**). `rv20` = trailing 20-session realised vol, annualised, as of the
entry date.

## Candidate cheap-premium signals (each point-in-time)
1. `vrp_vp = iv - rv20` in the **most negative quintile** (buy only when trailing RV exceeds implied)
2. `rv20 > iv` (raw sign flag) — and the sign-flipped control `rv20 < iv`
3. `iv_rank <= 20th percentile` (trailing 252 sessions)
4. `iv_chg5 = iv - iv.shift(5)` in the most-negative quintile
5. `straddle/spot` at a low 252-day percentile
6. `cheap AND dte <= 7`
7. `cheap AND not expiry_week`
8. **Control:** the SAME rule with the sign flipped (buy only when the premium is RICH)

## Structures
All four, priced with `reports/OPTIONS_REAL_5Y/opteng.py` `Panel` at the real close with the frozen
buyer fill, settled at the real `s_settle`: `buy_call_atm`, `buy_put_atm`, `buy_straddle`,
`buy_strangle_1s`.

## Output
`out/B3_cheap.csv` with columns:
`signal,structure,n,mean,median,win,r2020_2021,r2022_2023,r2024_2025,cost3x_mean,gate_pass,freq_pct`
where `freq_pct` = % of all cycles satisfying the signal (also the answer to "how often is the premium cheap?").

Figures:
- `figures/B3_cheap.png` — (a) bar of mean pts for the best cheap signal vs the rich-signal control vs
  unconditional buying, per structure; (b) cumulative-P&L curve of the best gate-passing rule vs
  unconditional buying.
- `figures/B3_freq.png` — how often each "cheap" condition is true (% of cycles).

GATE: `n>=30`, positive in all three regimes, `cost3x_mean > 0`. State plainly if nothing passes.

`headline`: whether any cheap-premium rule makes buying profitable — if not, say what the cheap
condition *does* do (e.g. reduces the loss). `notes`: the % of cycles where the premium is cheap under
each definition, the best `mean` found, and the variant count. `n_variants_tried` = total cells tried.

Result JSON → `out/B3_result.json`, exact schema in `BRIEF.md`.
Finish by printing the result JSON on ONE line.
