# ITEM B4 — is there a state where the realised move reliably beats the implied move?

Read `BRIEF.md` in full first (environment, data, frozen fills, hard rules, GATE, output contract, palette).

Build the cycle panel from `atm_iv.parquet` + `settle.parquet` + `spot.parquet` + `nifty_daily.parquet`,
all features **point-in-time as of the entry date**:
- `implied_move = straddle`
- `realised_move = |s_settle - spot(date)|`
- `ratio = realised_move / implied_move`
- `sigma_move = fwd*iv*sqrt(dte/365)`, `sr_ratio = realised_move / sigma_move`

## Expansion / trend filters (each point-in-time)
1. `breakout_up` = `spot > max(close, prior 20 sessions)`; `breakout_dn` = `spot < min(close, prior 20)`
2. Range compression (squeeze) = `ATR20` in its lowest quintile over trailing 252 sessions; plus `squeeze AND breakout`
3. `gap` = `|spot/spot.shift(1) - 1|` in its top quintile
4. `iv_spike` = `iv5` up more than 20% over the last 5 sessions
5. `post_big_move` = `|1-day return| > 1.5 * rv20/sqrt(252)`
6. `trend_strength = |spot/SMA20 - 1| / (ATR20/spot)` top quintile
7. `high_iv` = `iv5` top quintile (contrast arm)
8. `trend AND cheap` = trend_strength top quintile AND `rv20 > iv`

## For EACH filter report
- `n`, `mean ratio`, `P(ratio > 1)`, `mean sr_ratio`
- actual P&L of four trades with the frozen fills — `buy_straddle`, `buy_strangle_1s`,
  `buy_call_atm`, `buy_put_atm` — each with `mean` pts, `median`, win, 3 regime means, `cost3x_mean`
- the **directional** version: `buy_call_atm` for the up-move filters, `buy_put_atm` for the down-move filters

## Output
`out/B4_trend.csv` columns:
`filter,structure,n,mean_ratio,p_ratio_gt1,mean,median,win,r2020_2021,r2022_2023,r2024_2025,cost3x_mean,gate_pass`

Figures:
- `figures/B4_ratio.png` — per filter, a boxplot/violin of `ratio` with a reference line at 1.0 and
  `P(ratio>1)` annotated.
- `figures/B4_pnl.png` — bar of mean pts per filter for `buy_straddle`, with the unconditional mean as a
  reference line.

GATE: `n>=30`, positive in ALL three regimes, `cost3x_mean > 0`. Be strict — a filter that merely
reduces the loss is NOT a pass; say so.

`headline`: the best filter, or "no filter makes long premium profitable". `notes`: WHICH mechanism you
could and could not find (e.g. "expansion filters raise P(realised>implied) from 41% to X% but the extra
premium already prices it"), whether the `dte<=20` subset differs, and `n_variants_tried`.

Result JSON → `out/B4_result.json`, exact schema in `BRIEF.md`.
Finish by printing the result JSON on ONE line.
