# F3 — Pooled dte-4-7 intraday bracket test across all 2026 monthly expiries

Read `BRIEF.md` FIRST. Work ONLY in `reports/OPTIONS_BUY_EDGE_2/`. **NEVER run any git command.**

**Why this exists.** B14/T5 found the *one* near-positive cell in the whole programme: a long option
with a tight +30% target / −30% stop, held intraday, at dte 4-7 — positive on the 2026 tape, dead the
moment it was densified (T5 median −0.65) or replicated on the bhavcopy (D2: 0/40). But both of those
re-tests were starved of data: **dte 4-7 for a single monthly expiry is only ~4 sessions.** The 2026
1-minute option panel contains four monthly expiries (SEP/OCT/NOV/DEC), so the dte-4-7 window can be
pooled to ~4× the sessions. This item gives the flip cell its best-powered shot.

## Inputs
- `experiments/data/nifty_options/candles/NSE_NIFTY26{SEP,OCT,NOV,DEC}<STRIKE><CE|PE>__1.parquet`
  — real 1-min option OHLC (`ts,open,high,low,close,volume`, `oi` is all-NaN — ignore it), tz-aware IST.
  Each tag's **expiry** = the last quoted session in that tag's own candles; **derive it from the data
  and disclose it** (do not hard-code a date).
- `experiments/data/nifty_options/candles/NSE_NIFTY50-INDEX__1.parquet` — real 1-min index path
  (used to pick ATM and, if you want, the entry grid).
- `reports/OPTIONS_BUY_EDGE_2/B14_naked.py` — reuse its bar-by-bar stop/target path logic and its
  honesty conventions verbatim. Read it before writing anything.

## Design (identical honesty contract to B14/T5)
- Universe: for each expiry tag, every session with `dte ∈ [4, 7]`. ATM = strike nearest the index
  close at the entry moment. Test **CE and PE separately** (naked long).
- Entry grid: every 1-minute bar in the session between 09:20 and 14:00 IST (disclose the count).
- Signal at the **close of a completed bar**; **fill at the next bar's OPEN × 1.005** (buy).
- Brackets: `target ∈ {+30%, +50%, +100%}` × `stop ∈ {−30%, −50%}` on the premium, plus a
  `hold-to-15:10` baseline. Stop lives on the fill bar; target is NOT taken on the fill bar; a gap
  through the stop fills at the bar OPEN; stop wins a within-bar tie. Exit at the last 1-min close
  otherwise.
- Report per cell: n, mean, median, win, per-regime is N/A (2026 only) → instead report **per-expiry**
  breakdown, same-bar-target %, gap-stop %, and a **date-level bootstrap 95% CI lower bound** on the
  mean (resample sessions with replacement, 2000 draws, seed 12345).
- Costs: real fill wedge (1.005 entry / 0.995 exit) + `leg_fee`-equivalent fees on entry and exit,
  and a 3×-cost column.
- **Gate (single-sample, B14-style):** positive AND `n>=30` AND bootstrap CI lower bound > 0 AND still
  positive at 3× cost. State clearly that this is a *candidate*, not a confirmed edge, because the whole
  panel is one regime and one year.

## Pooled vs single-expiry
Report **both**: (a) the pooled dte-4-7 sample (the new power) and (b) each expiry separately, so the
reader can see whether the pooled result is one expiry or all of them. The pooled n must be quoted.

## Outputs
- `F3_pooled.py` (progress `flush=True`; if the full grid is slow, cut the entry grid to every 5th bar
  first and say so — DISCLOSE any thinning).
- `out/F3_pooled.csv` — one row per cell (pooled and per-expiry) with all fields above.
- `figures/F3_pooled.png` — dark theme, same conventions as T5: panel A mean pts by bracket (CE/PE),
  panel B the median with the zero line, panel C the bootstrap CI lower bound vs 0, panel D per-expiry
  means for the best pooled cell. Palette from BRIEF.
- `out/F3_result.json` — exact BRIEF schema. `n_variants_tried` = the cell count. The `headline` must
  state: total pooled n, how many cells pass, whether the flip cell survives the 4× sample, and whether
  the result is driven by one expiry.
