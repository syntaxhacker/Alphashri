# ITEM C3 — the adversarial red-team: try to FALSIFY the wave's headline

Read `BRIEF.md` in full first (environment, data, frozen fills, hard rules, GATE, output contract, palette).

## The claim you are attacking
Wave 1's headline is: **"No condition makes long premium profitable in a tradeable contract."**
Supporting facts (wave 1, 15,097 real cycles):
- unconditional buyer P(break-even) **45.6%**, mean after-cost ratio 1.003, mean +109 pts / median −60;
- every "profitable" cell is the long-call delta drift (`B2`/`B3`/`B4`, all buy_call_atm, median
  negative, 42-43% win) or the >90-DTE point scale (`B8`: only 1 of 4 survivors stays positive after
  removing >90-DTE cycles);
- `B9` shows call − put is a pure directional payoff and call + put (the straddle) is the losing
  volatility leg;
- `B10` shows the one real long-vol tilt (low-ATR squeeze) raises P(break-even) to 51.0% but still
  loses −134 pts/cycle at dte ≤ 90.

## Your job: two genuinely separate red-team attacks

### ATTACK 1 — the true holdout (no selection leakage)
Every wave-1 "best cell" was chosen using the whole sample. Re-select the rule **using only
2020-2023**, then evaluate it **once** on 2024-2025, and vice versa. Do this for two rule families:
- the best single **dimension** per structure found in `out/B2_conds.csv` and
  `out/B3_cheap.csv` (pick by the training-window mean, never by the test window);
- the 2-dimension interactions in `out/B7_rank_dte.csv`.
Report, per family: the number of rules selected, how many are positive out-of-sample, and the
best out-of-sample cell (with `n`, mean, median, win, and the 3× cost number). Then repeat on a
random 50/50 date split (10 draws) to show what a *no-edge* selector produces — this is the null
that a real edge must beat. **An out-of-sample pass rate barely above the null is the finding.**

### ATTACK 2 — the one-sample 2024-2025 survivor hunt (the genuinely unseen window)
The 2024-2025 regime is the one where the wave's cells mostly died (B0: mean −123 pts/cycle; the
>30-DTE bucket fell to −202). Slam the door two ways:
1. Search a modest, DISCLOSED grid on 2024-2025 alone (structures × 6-8 point-in-time dimensions)
   and report how many cells are positive with n ≥ 30 after 3× costs. Then repeat the SAME search
   on 10 random label permutations of the 2024-2025 cycle labels and report how many cells a
   no-information search produces. If the real count does not exceed the permuted count, say so.
2. Take the single best 2024-2025 cell and apply the wave's own machinery to kill it: `B8`-style
   maturity stress test (drop >90-DTE cycles) + `B10`-style distinct-`expiries` count. Report the
   distinct-contract count — if it is a handful, the "cell" is not testable.

## Data
Reuse the frozen wave-1 outputs as your INPUTS (read-only) — do not re-price from scratch:
- `out/B0_breakeven.csv` (corrected, engine-consistent per-cycle: `date, expiry, dte, strike,
  straddle, fill, fees_pts, be_move, be_ratio, realised_move, pnl_pts, spot, settle, rv20, vrp_vp,
  gap_pct, weekday, year, regime, dte_b`);
- `out/B2_conds.csv`, `out/B3_cheap.csv`, `out/B7_rank_dte.csv`, `out/B8_survivors.csv`.
You may merge extra point-in-time columns from `atm_iv.parquet` / `iv5.parquet` (as B8 does) but
MUST keep the P&L column = B0's `pnl_pts` so everything stays engine-consistent.

## Output (exact paths)
- `reports/OPTIONS_BUY_EDGE_2/C3_redteam.py`
- `reports/OPTIONS_BUY_EDGE_2/out/C3_holdout.csv`
- `reports/OPTIONS_BUY_EDGE_2/out/C3_2024_2025.csv`
- `reports/OPTIONS_BUY_EDGE_2/figures/C3_holdout.png`
- `reports/OPTIONS_BUY_EDGE_2/out/C3_result.json` (EXACT schema from BRIEF.md)

Figure: (a) train→test scatter of the selected rules (train mean vs test mean, zero lines), and
(b) the 2024-2025 survivor count vs its 10 permutation nulls as a bar/point comparison.

## GATE
`gate: "pass"` means **the headline SURVIVED** the red-team: fewer than (or not more than) the
permutation-null number of out-of-sample survivors AND no 2024-2025 cell that survives the maturity
stress test with a testable number of distinct contracts. If you find even one robust out-of-sample
cell, that is a `"fail"` of the headline — report it prominently, with its numbers.

## Honesty requirements
- Never quote a recalled number; recompute every cell from the CSVs.
- Disclose the full grid size and the permutation count as `n_variants_tried`.
- Report negative and positive findings with equal prominence. Finding nothing is a valid result;
  finding something real is a MORE valuable result — do not suppress it.
