# T3 SPEC — the term-structure slope as a buyer's timing signal

Read `BRIEF.md` first and obey it exactly (env, data, frozen fills/costs, regimes, GATE,
output contract, dark figure style, HARD RULES). Work ONLY inside
`reports/OPTIONS_BUY_EDGE_2/`. **NEVER run any git command.** Do not touch any other
directory (all are read-only).

## Why this item exists
The wave-1 condition search (B2) reported `buy_call_atm | term_structure=q2` at +21.2 pts as a
gate-passer, but the ordering across quintiles was non-monotone, which is the classic signature
of noise. The term-structure dimension has therefore never been settled properly: B2 used a
coarse, possibly confounded definition and never checked monotonicity or sign stability across
regimes in a clean way.

## Question
Does the SHAPE of the ATM term structure — front-expiry IV relative to a longer expiry — predict
whether buying the front expiry pays, and does the relationship run MONOTONICALLY in any
direction?

## Method
1. Build the slope from `experiments/data/nse_bhavcopy/atm_iv.parquet` (columns `date, expiry,
   dte, iv, straddle, fwd`). For each entry date define, using only that date's rows:
   `slope = iv(dte in 4..7) - iv(dte in 15..30)`  (front minus back). If a date lacks a bucket,
   skip it and count the skip (report the skip count). Also, as a second, scale-free definition,
   `slope_z = slope / iv(dte in 15..30)`. Try BOTH definitions and disclose both in the
   variant count.
2. Cycle panel through the FROZEN engine exactly as B0/B1 do: entry at the date's chosen expiry,
   real premium x (1 + 0.0035 + 0.0015), real NSE fees, exit at the real published `s_settle`.
   Four structures: `buy_straddle`, `buy_call_atm`, `buy_put_atm`, `buy_strangle_1s`.
   Assert the unconditional `buy_straddle` mean == B0's corrected **+109.1** pts within 0.5.
3. Bucket by slope in CAUSALLY-computed quintiles (expanding percentile vs strictly-earlier
   cycles; never a full-sample quantile). Report the FULL quintile ladder Q1..Q5, not just the
   best rung — a non-monotone ladder is the finding.
4. Report per bucket `n`, `mean` pts, `median`, `win`, the same per regime, the 3x-cost mean, and
   the dimensionless `be_ratio = realised / (fill + fees)`.
5. Add a small **monotonicity test** that is computed in the script, not typed by hand:
   Spearman rank correlation between the quintile index and the mean (use `scipy.stats.spearmanr`
   if available, else compute it from first principles), reported with a sign and a p-value, for
   each structure. If the ladder is non-monotone, print that explicitly.

## GATE
The BRIEF gate, unchanged. A non-monotone ladder may still have one passing rung; if so, say that
the pass is a single rung of a non-monotone ladder and treat it as `"not confirmed"` unless it is
also positive in every regime and at 3x cost.

## Disclose
`n_variants_tried` = (2 slope definitions) x (5 quintiles) x (4 structures) plus any extra cuts.
State it in `notes` and the figure title.

## Outputs (exact)
- `reports/OPTIONS_BUY_EDGE_2/T3_term.py`
- `reports/OPTIONS_BUY_EDGE_2/out/T3_term.csv`
- `reports/OPTIONS_BUY_EDGE_2/figures/T3_term.png`
- `reports/OPTIONS_BUY_EDGE_2/out/T3_result.json` (EXACT schema in BRIEF.md)

## Figure (dark house style, dpi 150)
4 panels: (a) the slope distribution and how it evolves across the three regimes (violin or
histogram, one per regime); (b) the Q1..Q5 ladder of buyer mean pts for the 4 structures
(`buy_straddle` highlighted), zero line, `n` annotated; (c) `be_ratio` median per quintile with
the break-even line at 1.0; (d) the Spearman statistic per structure as a bar with its p-value
annotated. Title must carry the variant count.

Finish by printing the result JSON on one line, and nothing after it.
