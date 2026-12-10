# T2 SPEC — does an overnight GAP make the next-premium a bad buy?

Read `BRIEF.md` first and obey it exactly (env, data, frozen fills/costs, regimes, GATE,
output contract, dark figure style, HARD RULES). Work ONLY inside
`reports/OPTIONS_BUY_EDGE_2/`. **NEVER run any git command.** Do not touch any other
directory (all are read-only).

## Why this item exists
The wave's attribution item (B5) measured, on the real tape, that the ATM straddle premium is
**+8.53% per +1% of absolute overnight gap** on rows with dte <= 5, and that this interaction
**grew over time** (+9.1% -> +16.8% -> +18.9% per regime). That is a claim about the PRICE.
Nobody has yet asked the buyer's question: *if the premium is inflated by a gap, does a buyer
who enters anyway do WORSE?*

## Question
Conditioned on the absolute overnight gap of the ENTRY day, does the long-premium outcome
get worse as the gap grows — and is there any gap bucket where it gets better?

## Method
1. Rebuild the gap causally from `experiments/data/nse_bhavcopy/nifty_daily.parquet`
   (yfinance ^NSEI, open/high/low/close): `gap_pct = (open - prev_close) / prev_close * 100`.
   Use the **entry day's own** gap — it is known before the trade is placed. Never use a
   forward gap.
2. Build the cycle panel through the FROZEN engine (`reports/OPTIONS_REAL_5Y/opteng.py`,
   `Panel`): for each (date, expiry) in `atm_iv.parquet` that also has a spot and a real
   `s_settle`, price **four structures** with `P.structures(...)` or `P.build(...)`:
   `buy_straddle`, `buy_call_atm`, `buy_put_atm`, `buy_strangle_1s`.
   Fill = real premium x (1 + 0.0035 + 0.0015); fees = real NSE `leg_fee`; exit = real
   published settlement. P&L = premium points per contract (fees / 75).
   Assert the unconditional `buy_straddle` mean reproduces B0's corrected number (+109.1 pts)
   to within 0.5 pts; print the assertion.
3. Bucket cycles by the **absolute** gap: quintiles computed CAUSALLY (an expanding
   percentile against strictly-earlier cycles only — never a full-sample quantile) and also a
   fixed-threshold cut at |gap| >= 0.5% / 1.0% / 1.5% (disclose every cut you try in the
   variant count). Report each of the four structures.
4. Report, per bucket: `n`, `mean` pts, `median`, `win`, the same **per regime**, and the mean
   at **3x cost**. Also report the **dimensionless** `be_ratio = realised / break-even-required`
   (B0's definition: break-even = fill + fees) so tenors are comparable — points are NOT.

## GATE
The BRIEF gate, unchanged: positive with `n >= 30` AND positive in ALL THREE regimes AND still
positive at 3x cost. Anything less is `"not confirmed"`.

## Disclose
`n_variants_tried` = (number of bucketings) x (number of structures). Say it in `notes` and in
the figure title.

## Outputs (exact)
- `reports/OPTIONS_BUY_EDGE_2/T2_gap.py`
- `reports/OPTIONS_BUY_EDGE_2/out/T2_gap.csv`
- `reports/OPTIONS_BUY_EDGE_2/figures/T2_gap.png`
- `reports/OPTIONS_BUY_EDGE_2/out/T2_result.json` (EXACT schema in BRIEF.md)

## Figure (dark house style, dpi 150)
4 panels: (a) premium richness vs |gap| quintile (mean straddle / spot, indexed to Q1 = 100);
(b) buyer mean pts by |gap| quintile for the 4 structures, zero line; (c) `be_ratio` median by
|gap| quintile for `buy_straddle` ONLY, with the fixed-threshold cuts overlaid as markers;
(d) the gap distribution plus what share of cycles exceed each fixed threshold. Annotate `n` on
every bar.

Finish by printing the result JSON on one line, and nothing after it.
