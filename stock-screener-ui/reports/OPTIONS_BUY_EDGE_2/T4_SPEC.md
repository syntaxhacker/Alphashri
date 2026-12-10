# T4 SPEC — the B2 weekday confound, resolved: weekday and month-end AT FIXED DTE

Read `BRIEF.md` first and obey it exactly (env, data, frozen fills/costs, regimes, GATE,
output contract, dark figure style, HARD RULES). Work ONLY inside
`reports/OPTIONS_BUY_EDGE_2/`. **NEVER run any git command.** Do not touch any other
directory (all are read-only).

## Why this item exists
B2 reported three Tuesday cells that all passed its mechanical gate, and the verifier in §7 then
showed the weekday dimension was **grossly confounded**: B2's entry grid picks, for each target
dte, the quoted session NEAREST that dte, so on a weekly-expiry index the chosen session's
weekday is a function of dte. The observed occupancy was Mon 494 / Fri 449 / Wed 241 / Tue 51 /
Thu 42 / Saturday 1. So "Tuesday" was a dte/weekday interaction discovered after the fact, not a
weekday effect. The same test must now be run the only way that can settle it: **weekday at a
FIXED dte**, where the expiry alignment is held constant.

## Question
Holding dte fixed, is there any weekday on which buying ATM premium pays — and is there any
month-end effect that survives the same control?

## Method
1. Cycle panel through the FROZEN engine (`reports/OPTIONS_REAL_5Y/opteng.py`, `Panel`). For each
   (date, expiry) with a real `s_settle`: real premium fill x (1 + 0.0035 + 0.0015), real NSE
   `leg_fee`, exit at the real published settlement. Structures: `buy_straddle`, `buy_call_atm`,
   `buy_put_atm`. Assert the unconditional `buy_straddle` mean reproduces B0's corrected
   **+109.1** pts within 0.5 and print the assertion.
2. Build `weekday = date.weekday()` (0=Mon) and `dte` from `atm_iv.parquet`.
3. **FIXED-DTE weekday test.** For each fixed dte in {1, 2, 3, 4, 5} (the near-dated grid where a
   weekday effect could plausibly exist) report the weekday means for each structure. Also do a
   POOLED version that regresses out dte: for each observation subtract the dte-bucket mean
   computed from **strictly-earlier** cycles (a causal dte adjustment) and then average the
   residual by weekday. Report both the raw and the dte-adjusted weekday ladders — the
   difference between them IS the confound, quantified.
4. **Month-end test**, same control: `is_month_end = date is within the last 3 trading sessions
   of its calendar month` (compute from the trading calendar present in the bhavcopy; do not use
   calendar days). Report month-end vs rest, raw and dte-adjusted.
5. Also report the OCCUPANCY table (dte x weekday counts) so the confound is visible in the
   artifact itself.
6. Per bucket report `n`, `mean` pts, `median`, `win`, per-regime means, the 3x-cost mean, and the
   dimensionless `be_ratio = realised / (fill + fees)`.

## GATE
The BRIEF gate, unchanged. State explicitly whether ANY weekday or the month-end flag passes,
raw or dte-adjusted.

## Disclose
`n_variants_tried` = (5 fixed dtes + 1 pooled) x (3 structures) + (1 month-end flag) x (3
structures), plus the dte-adjusted variants actually reported. Say the number in `notes` and in
the figure title.

## Outputs (exact)
- `reports/OPTIONS_BUY_EDGE_2/T4_weekday.py`
- `reports/OPTIONS_BUY_EDGE_2/out/T4_weekday.csv`
- `reports/OPTIONS_BUY_EDGE_2/figures/T4_weekday.png`
- `reports/OPTIONS_BUY_EDGE_2/out/T4_result.json` (EXACT schema in BRIEF.md)

## Figure (dark house style, dpi 150)
4 panels: (a) the occupancy heat map (dte rows x weekday cols, counts annotated) — the confound,
made visible; (b) the RAW weekday ladder vs the DTE-ADJUSTED weekday ladder side by side for
`buy_straddle`, zero line, `n` annotated; (c) the same two ladders for `buy_call_atm` and
`buy_put_atm`; (d) month-end vs rest, raw vs dte-adjusted, for the 3 structures. Title carries
the variant count.

Finish by printing the result JSON on one line, and nothing after it.
