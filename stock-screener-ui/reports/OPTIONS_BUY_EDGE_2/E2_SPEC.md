# E2 — Do walls actually repel the index? (mechanism test, NO options)

Read `E_BRIEF.md` FIRST, then `BRIEF.md`. Work ONLY in `reports/OPTIONS_BUY_EDGE_2/`.
**NEVER run any git command.**

**Why this exists:** E1 tests whether buying at a wall pays. E2 tests the *precondition* — does a
heavy-open-interest strike behave like support/resistance at all? If the index is no more likely to
bounce at a real wall than at a random strike, then no wall-buying strategy can work, and E1's result
must be read that way. A negative E2 is a genuinely useful, decisive answer.

## Inputs
Same as `E1_SPEC.md` (1-minute NIFTY index, bhavcopy with `oi`/`doi`, `nifty_daily.parquet`).

## Method
Walls are built exactly as in `E1_SPEC.md` Step 2 (`Wmax`/`Wnear`/`Wdoi` for PE and CE, from the
previous session's OI). For each day `T`:

**PE wall (support):**
- `touch` if `day_low_T <= PW + tol`
- `bounce` if `day_close_T > PW`
- record `fwd_ret = close_{T+1}/close_T − 1`

**CE wall (resistance):**
- `touch` if `day_high_T >= CW − tol`
- `reject` if `day_close_T < CW`
- record `fwd_ret` (for a put buyer you want `fwd_ret` negative)

Report, **per regime and pooled**: `n_touch`, `P(bounce|touch)`, `P(fwd_ret>0 | bounce)`, and the
**unconditional** base rates over the same period.

## Placebo (the whole point)
Recompute every statistic with the wall replaced by:
1. the **mirror** level `spot + (spot − wall)`,
2. a **random strike** drawn from the same expiry's real grid (seed 12345, 20 draws, report the mean
   and the 5–95 percentile band),
3. a **matched-distance control**: `spot ± |spot − wall|` on the opposite side (so distance alone,
   not the OI, is controlled).
If the real wall does not beat these, the "wall" is not doing any work — write exactly that.

## Extra measurement
- `P(bounce|touch)` as a function of wall strength: bucket touches by `wall_conc = max_oi/total_oi`
  (causal quintiles) and by `|doi|` at the wall. Does a *stronger* wall repel better?
- Distance-to-wall deciles: is the bounce rate better when the index starts the day just above the
  wall vs far above it?

## Outputs
- `E2_walls.py` (progress `flush=True`, < 10 min).
- `out/E2_walls.csv` — one row per (wall_def, side, regime, conditioner_bucket): the real statistics.
- `out/E2_placebo.csv` — the same statistics for mirror / random / matched-distance.
- `figures/E2_walls.png` — dark theme: panel A `P(bounce|touch)` real vs placebo (with n), panel B
  bounce rate vs wall-strength quintile, panel C distance deciles.
- `out/E2_result.json` — BRIEF schema. **`gate` = `"attribution"`** (this is a measurement, not a
  trade cell). `n_variants_tried` = number of (wall_def × side × conditioner) configurations
  evaluated. The `headline` must answer plainly: *does the wall beat its placebo, yes or no?*
