# E1 — Put-wall / call-wall bounce buyer (5-year causal test)

Read `E_BRIEF.md` FIRST, then `BRIEF.md` (environment, frozen fills, regimes, GATE, output JSON
schema, figure style). Work ONLY in `reports/OPTIONS_BUY_EDGE_2/`. **NEVER run any git command.**

**Goal:** test the classic level trade — buy CALLS when the index bounces off the heavy-PUT-open-
interest strike (the "put wall", support), buy PUTS when it rejects at the heavy-CALL-open-interest
strike (the "call wall", resistance). This is a real strategy a trader would run; decide honestly
whether it pays.

## Inputs (REAL data only)
- `experiments/data/nifty_options/candles/NSE_NIFTY50-INDEX__1.parquet` — real 1-minute NIFTY 50
  (`ts` IST-aware, `open,high,low,close,volume`), 2017-07 → 2026-09.
- `experiments/data/nse_bhavcopy/nifty_opt_eod.parquet` — per contract: `date,expiry,strike,opt,`
  `open,high,low,close,settle,volume,oi,doi`. **`oi` and `doi` are what make the walls.**
- `experiments/data/nse_bhavcopy/nifty_daily.parquet` — `^NSEI` daily OHLC (index named `Date`),
  2020-04-01 → 2025-05-30.
- `reports/OPTIONS_REAL_5Y/opteng.py` — frozen engine; import `leg_fee` (and `LOT=75`,
  `HALF_SPREAD=0.0035`, `SLIPPAGE=0.0015`). Do not modify it.

## Step 1 — session path (real intraday)
For every session from 2020-04-13 → 2025-04-30, slice that day's 1-minute index bars (09:15–15:29
IST) and compute `day_open/day_high/day_low/day_close`. **Validation:** compare the 1-minute-derived
high/low to `nifty_daily.parquet`'s high/low; report the median absolute error in points. If the
median error exceeds 0.05% of spot, STOP and report the discrepancy instead of proceeding.

## Step 2 — walls (CAUSAL: always from the previous session's close)
For entry date `T`, take the **nearest expiry available on T** (`E*`). Find the latest date `< T`
that quotes `E*` and compute, from those rows only:
- `Wmax_PE` = strike with max PE `oi`; `Wmax_CE` = strike with max CE `oi`.
- `Wnear_PE`/`Wnear_CE` = max-OI strike **restricted to ±2% of spot** (`Wmax` is often a far wing).
- `Wdoi_PE`/`Wdoi_CE` = strike with max `|doi|`.
- Also `pcr_oi = sum(PE oi)/sum(CE oi)` and `max_pain` (strike minimising total writer payout).
**6 wall levels total.** State the shift (day T uses ≤ T-1 OI) in the notes.

## Step 3 — signals on day T (real 1-minute path)
`tol ∈ {0, 0.0015 × spot}`.
- `S1 put-bounce → BUY CE`: `day_low_T <= PW + tol` AND `day_close_T > PW`.
- `S2 put-break  → BUY PE`: `day_close_T < PW`.
- `S3 call-reject→ BUY PE`: `day_high_T >= CW − tol` AND `day_close_T < CW`.
- `S4 call-break → BUY CE`: `day_close_T > CW`.
- `S0 baseline`  → unconditional BUY CE and unconditional BUY PE (no wall condition), for comparison.

## Step 4 — price the trade from REAL premiums
The trigger is intraday but the fill is at/after it (causal, no assumed intraday option price):
- Leg = nearest-strike `CE`/`PE` to `day_close_T`, expiry `E*`, from the bhavcopy row on date `T`.
- `entry_fill = close_T × 1.005`.
- exit `h` sessions later: `exit_mid = close_{T+h}`, or `settle` if `T+h` is the expiry day;
  `exit_fill = exit_mid × 0.995`. `h ∈ {1, 3, to-expiry}`.
- `net_pts = exit_fill − entry_fill − (leg_fee(entry_fill,75,'BUY') + leg_fee(exit_fill,75,'SELL'))/75`.
- Drop and count any trade missing an entry or exit row.

## Step 5 — grid, regimes, gate
Grid = 6 wall defs × 2 tol × 4 signals × 3 holds = **144 cells** (+ S0 baselines). Disclose 144.
Regimes per BRIEF: `2020-2021`, `2022-2023`, `2024-2025`.
GATE = positive AND `n>=30` AND positive in **all three** regimes AND positive at **3× cost**
(triple BOTH wedges and BOTH fees).

## Step 6 — placebo (mandatory) for the best-by-mean cell
Re-run that single best cell with the wall replaced by (a) the **mirror** level
`spot + (spot − wall)`, and (b) **5 random strikes** from the same expiry grid (seed 12345). Report
real vs mirror vs random side by side. If the real wall does not beat its placebo, say so plainly.

## Outputs
- `E1_walls.py` — print progress with `flush=True`; keep runtime < 10 min.
- `out/E1_walls.csv` — one row per cell: `wall_def,tol,signal,hold,n,mean,median,win,` per-regime
  means, `cost3x_mean,be_ratio_median`.
- `out/E1_trades.csv` — per-trade rows for the best cell.
- `figures/E1_walls.png` — dark theme (see BRIEF palette), panel A mean pts by signal×wall def,
  panel B per-regime bars for the best cell, panel C placebo comparison.
- `out/E1_result.json` — exactly the BRIEF schema (`item,status,n_variants_tried,headline,gate,`
  `best[],notes,files[]`). Put the validation error, the causal shift, and the placebo result in `notes`.
