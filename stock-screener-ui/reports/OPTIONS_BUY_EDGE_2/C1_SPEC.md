# ITEM C1 — the one real buy-side tilt: can the vol-regime cushion be monetised?

Read `BRIEF.md` in full first (environment, data, frozen fills, hard rules, GATE, output contract, palette).

## Why this item exists (wave-1 context — do not re-derive it)
Wave 1 established, on 15,097 real NIFTY cycles (2020-04-13 → 2025-04-30):
- Buying an ATM straddle to expiry has P(break-even) = **45.6%** and mean ratio 1.003. The mean
  +109 pts is a long-dated point-scale artefact; the **median is −60 pts**.
- The **only** long-premium tilt that survived adversarial testing (`B10_confound.py`) is the
  **low-ATR "squeeze" regime**: after real costs the buyer clears break-even **51.0%** of the time
  (vs 45.6%), the gross realised/implied ratio is **1.087** (vs 0.993), the cushion survives
  maturity + era standardisation, and a date-level permutation puts it at **p ≈ 0.000**.
- BUT in points it is worthless at any maturity a buyer would choose: restricted to **dte ≤ 90**
  the squeeze straddle still averages **−134 pts/cycle**. The profitable-looking cell is a
  >90-DTE bucket made of **14 distinct contracts, all 2020-2023**.

So the question is a *conversion* question, not a detection question: the cushion is real, but
holding to expiry at long maturity is the only place it shows up in points. **This item must test
whether the cushion can be monetised by getting OUT before expiry at short maturity.**

## Your task
Build a proper entry/exit trade test (NOT a hold-to-expiry cycle test) on the real EOD tape, and
measure the low-vol-regime long-vol rule against honest alternatives.

### 1. Vol-regime state (point-in-time at the entry close)
Compute at every session `t` from `nifty_daily.parquet` (open/high/low/close) and `spot.parquet`:
- `atr20` = 20-session mean of true range; `atr_q` = percentile rank of `atr20` within the trailing
  252 sessions (min 126), window ENDING at `t` (no look-ahead);
- `rv20` = trailing 20-session close-close realised vol, annualised;
- `iv5` from `iv5.parquet`; `iv_rank` = trailing-252 percentile rank of `iv5` (min 126);
- `vrp = iv - rv20` (use `atm_iv.parquet`'s `iv` × 100 for the cycle you enter).

Define the **regime arm** `squeeze = atr_q <= 0.20` (matching B10/B4 exactly) and at least these
two controls so the item is a comparison, not a single shot:
`cheap_iv = iv_rank <= 0.20`, and `high_iv = iv_rank >= 0.80` (the known-bad arm).

### 2. Trade construction — entry at close, exit BEFORE expiry
Use `reports/OPTIONS_REAL_5Y/opteng.py` verbatim (`Panel`). For each (entry date `d`, expiry `e`):
- legs = the **`buy_straddle`** entry of `P.structures(d, e)` (strike = the fwd-parity ATM strike `k`);
- entry: `legs = P.build(d, e, [("CE", k, +1), ("PE", k, +1)])`; entry cost per leg = `leg.entry`,
  entry fees = `leg.fees` (already real NSE `leg_fee(price, lot, 'BUY')`);
- **exit at `d2 = d + H` sessions** (H ∈ {5, 10, 21} sessions, and H = "to expiry" as the control):
  - `ref = P.pick(d2, e, k, opt)` → the **real** close of that same strike/option on `d2`;
    if it is `None` or ≤ 0 for either leg, **drop the cycle** and count it in a `dropped_no_exit_quote` column;
  - exit fill = `P.fill(ref, -1)` (a seller receives the bid — the worse side, same convention);
  - exit fees = `opteng.leg_fee(exit_fill, lot, 'SELL')`;
  - `pnl_pts = Σ (exit_fill − entry_fill) − (entry_fees + exit_fees)/lot_per_contract`
    (fees are rupees; divide by `lot = 75` to get points).
- The "to expiry" control must reproduce `P.settle_pnl(e, legs)` to within float tolerance —
  assert it, and report the max discrepancy.

### 3. Removal of pseudo-replication (THE POINT OF THIS ITEM)
Repeating an entry every session on a 90-day contract produces ~90 copies of one bet. So report
EVERY number **twice**:
- `all` = every qualifying entry session;
- `nonoverlap` = one entry per **expiry series** (the first qualifying session for that expiry),
  which makes the cycles (nearly) independent.
Also report `dates` and `expiries` (distinct counts) for every cell, and the median P&L.

### 4. Grid (disclose the count)
arms {`squeeze`, `cheap_iv`, `high_iv`, `unconditional`} × horizons {5, 10, 21, to-expiry}
× dte-bands {1-7, 8-30, 31-90} × {all, nonoverlap} — cap the grid if it is slow and say so.
Report for every cell: `n`, `dates`, `expiries`, `mean`, `median`, `win`, the three regime means,
`cost3x_mean` (rerun with `HALF_SPREAD` and `SLIPPAGE` tripled), and the scale-free
`p_breakeven`-style statistic (share of trades with `pnl_pts > 0`).

## Output (exact paths)
- `reports/OPTIONS_BUY_EDGE_2/C1_tilt.py`
- `reports/OPTIONS_BUY_EDGE_2/out/C1_tilt.csv`
- `reports/OPTIONS_BUY_EDGE_2/figures/C1_tilt.png`
- `reports/OPTIONS_BUY_EDGE_2/out/C1_result.json` (EXACT schema from BRIEF.md)

Figure: at minimum two panels — (a) mean P&L by regime arm × horizon for dte ≤ 30, with `n`
annotated; (b) the `nonoverlap` version of the same, so the pseudo-replication is visible.

## GATE
Positive with `n >= 30` AND positive in ALL THREE regimes AND positive after the 3× cost sweep —
**on the `nonoverlap` rows**. A cell that only passes with overlapping cycles is a FAIL and you must
say so explicitly.

## Honesty requirements
- Never quote a number you did not compute from your own CSV.
- State plainly which arms are negative and why.
- Disclose the exact grid size and the number of dropped (no-exit-quote) cycles.
- If the cushion cannot be monetised at dte ≤ 30, say that in the headline as the finding.
