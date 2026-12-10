# T5 SPEC — the dte 4-7 bracket test on the FULL 1-minute entry universe (not just the tape's grid)

Read `BRIEF.md` first and obey it exactly (env, data, frozen fills/costs, output contract, dark
figure style, HARD RULES). Work ONLY inside `reports/OPTIONS_BUY_EDGE_2/`. **NEVER run any git
command.** Everything under `reports/OPTIONS_101_BUY_CHECK/` is READ-ONLY — you may import its
modules and read its CSVs, but never write there.

## Why this item exists
The item `B14_naked.py` (already landed in this directory — READ IT FIRST, and reuse its
conventions) found that on the 2026 intraday tape, a stop/target bracket on a naked long option
is nearly a no-op over the whole tape, but in the one bucket where gamma is real (**dte 4-7**)
a tight bracket (PE, stop -30% / target +30%) flips the MEDIAN to +27.2 and the win rate to 63.6%
— while the MEAN stays statistically indistinguishable from zero on only **228 rows**. The
obvious objection is sample size. The tape sampled entries on a coarse grid; the raw 1-minute
candles allow a far denser entry universe on the SAME contracts.

## Question
On the full 1-minute entry universe for dte 4-7 (and 8-14 as a control), does the tight-bracket
median/win flip survive, and does its mean become distinguishable from zero?

## Method
1. Reuse the loader from B14: `sys.path.insert(0, "<repo>/reports/OPTIONS_101_BUY_CHECK/intraday")`
   then `import conditions as C` gives `C.option_frame(expiry, strike, side)` (and `C.LOT`,
   `C.HALF`, `C.SLIP`, `C.TZ`). Import the B14 module to reuse `resolve()`:
   `sys.path.insert(0, "<repo>/reports/OPTIONS_BUY_EDGE_2")`; `import B14_naked as B14`.
   If importing B14 is awkward, COPY its `resolve()` (documented below) rather than rewriting it.
2. **Contract universe**: the distinct `(expiry, strike, side)` pairs in
   `reports/OPTIONS_101_BUY_CHECK/intraday/out/buy_edge_features.csv` (read-only) — the same 232
   contracts, NOT the tape's rows. Keep only those with dte 4-7 or 8-14.
3. **Entry universe**: for each contract and each session, every 1-minute bar from 09:20 to 14:00
   IST is a candidate signal bar. Entry = the OPEN of the NEXT bar (causal, the tape's own
   convention), adverse wedge applied at entry.
4. **Path**: the real 1-minute bars from the fill bar to the 15:10 exit bar.
5. **Bracket** (identical to B14 — do not invent a new one): stops {20%, 30%, 50%, none} x
   targets {30%, 100%, none, 200%}. STOP is live on the fill bar (a loss is never deferred);
   the TARGET is NOT taken on the fill bar (no profit exit on the entry bar); if both are inside
   the same 1-minute bar the STOP wins. If neither is touched, exit at the 15:10 close. Levels are
   set on the mid entry price and the wedge is applied at exit.
6. **Speed**: precompute, per entry row, `cummin(low)` and `cummax(high)` ONCE, then resolve each
   stop/target level with `numpy.searchsorted` on those monotone arrays (O(log n) per cell)
   instead of rescanning the path. Keep the whole run under ~10 minutes; if it is slower, thin
   the entry grid to every 2 minutes and SAY SO in `notes`.
7. **Metrics** per cell: `n`, `mean`, `median`, `win`, the **date-level** mean and its 95%
   bootstrap CI (resample the per-session means), and the 0x / 1x / 3x cost means.
8. **Multiplicity**: this grid is 4 stops x 3 targets x 2 sides x 2 dte buckets = 48 cells.
   Report ALL of them in the CSV. State plainly how many have a positive mean and how many have
   a positive MEDIAN, against the ~50%/50% you would expect from noise, and report the best cell
   by median AND the best cell by mean with their CIs.

## GATE
This is ONE sample (96 sessions, no second regime), so the BRIEF's 3-regime gate cannot be
satisfied by construction. Apply the honest single-sample gate and STATE that it is the
single-sample version: mean > 0 with n >= 30 AND the date-level bootstrap 95% CI entirely above
zero AND still positive at 3x cost. Any passer is a candidate, not a confirmed edge.

## Disclose
`n_variants_tried` = the number of cells actually evaluated. In `notes`, disclose the entry-grid
thinning (if any), the dte buckets, and — most importantly — that B14's 228-row figure is being
re-tested on a denser universe on the SAME sessions, so a change in the answer means the earlier
result was small-sample, not that a new edge appeared.

## Outputs (exact)
- `reports/OPTIONS_BUY_EDGE_2/T5_dense.py`
- `reports/OPTIONS_BUY_EDGE_2/out/T5_dense.csv`
- `reports/OPTIONS_BUY_EDGE_2/figures/T5_dense.png`
- `reports/OPTIONS_BUY_EDGE_2/out/T5_result.json` (EXACT schema in BRIEF.md)

## Figure (dark house style, dpi 150)
4 panels: (a) histogram of the entry-row counts per session vs B14's tape count (shows the
densification); (b) for dte 4-7, a stop x target heat map of MEAN pts (CE and PE side by side or
two panels); (c) the same heat map for MEDIAN pts — the panel that decides whether the B14
median flip survives; (d) date-level mean with 95% CI for every cell, ordered, with the B14
tape cell marked for comparison. Annotate `n` in every title.

Finish by printing the result JSON on one line, and nothing after it.
