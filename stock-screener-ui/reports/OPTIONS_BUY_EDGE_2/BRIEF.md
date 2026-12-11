# SHARED BRIEF — OPTIONS_BUY_EDGE_2 wave 1

**Question the whole wave answers:** *Where is option BUYING actually profitable, and which
conditions make premiums too expensive?*

You are a quantitative research engineer working on ONE item. Work ONLY inside
`/home/mysyntax/Documents/Alphashri/stock-screener-ui/reports/OPTIONS_BUY_EDGE_2/`.
**NEVER run any git command.**

## Environment
- Python (use it for everything): `/home/mysyntax/Documents/Alphashri/stock-screener-ui/.venv/bin/python`
  (pandas, numpy, matplotlib, scipy, pyarrow installed).
- Repo root: `/home/mysyntax/Documents/Alphashri/stock-screener-ui`
- Run scripts with `cd /home/mysyntax/Documents/Alphashri/stock-screener-ui && .venv/bin/python reports/OPTIONS_BUY_EDGE_2/<ITEM>.py`
- Print progress with `flush=True`. Long jobs: keep them under ~10 minutes; if a full grid is
  slower, reduce the grid and say so in `notes`.

## Data (all REAL NSE data — never invent a price, never synthesise a premium)
Paths are relative to the repo root.

| file | shape | columns / meaning |
|---|---|---|
| `experiments/data/nse_bhavcopy/nifty_opt_eod.parquet` | 2,419,767 rows | `date, expiry, strike, opt('CE'/'PE'), open, high, low, close, settle, volume, oi, doi`; 2020-04-13 → 2025-04-30; 1246 sessions; 263 expiries. `close` = that option's real last traded premium. **On an expiry day the surviving rows' `settle` = the UNDERLYING settlement level** (not intrinsic). |
| `experiments/data/nse_bhavcopy/atm_iv.parquet` | 19,096 rows | `date, expiry, dte, iv, straddle, fwd` — ATM IV inverted from the **real** straddle price; `straddle` = real ATM straddle premium in points; `fwd` = forward level from put-call parity. |
| `experiments/data/nse_bhavcopy/iv5.parquet` | 1246 rows, index=`date` | `iv5` = 5-DTE ATM IV (%) |
| `experiments/data/nse_bhavcopy/spot.parquet` | 1246 rows, index=`date` | `spot` = NIFTY spot close |
| `experiments/data/nse_bhavcopy/settle.parquet` | 263 rows, index=`expiry` | `s_settle` = the **real published underlying settlement** for that expiry |
| `experiments/data/nse_bhavcopy/nifty_daily.parquet` | 1276 rows, index=`Date` | `open, high, low, close, volume` (yfinance `^NSEI`, 2020-04-01 → 2025-05-30) |
| `reports/OPTIONS_REAL_5Y/opteng.py` | engine | **REUSE THIS.** `Panel(lot=75)` with `.day(d,e)`, `.straddle(d,e)`, `.fwd(d,e)`, `.iv(d,e)`, `.nearest_strike(target)`, `.fill(ref, sign)`, `.build(d,e,legs)`, `.settle_pnl(e,legs)`, `.structures(d,e)`. Import: `sys.path.insert(0, "<repo>/reports/OPTIONS_REAL_5Y")`. |
| `reports/OPTIONS_REAL_5Y/out/strangle_trades.csv` | 262 rows × 26 cols | per-cycle export already carrying **point-in-time** `rv20`, `vrp_vp = iv - rv20` (vol pts), `sigma_move`, `credit_over_sigma`, `reason`. Reuse if handy. |
| `reports/OPTIONS_101_BUY_CHECK/intraday/out/buy_edge_features.csv` | 35,855 rows × 48 cols | INTRAday 2026 tape. Useful cols: `session, time_of_day, time_bucket, expiry, dte, side, spot, strike, entry_mid, exit_mid, net_pts, win, weekday, vix, vix_chg30, iv_bs, rv, iv_minus_rv, mom3, mom6, day_change, gap, spot_vs_vwap, otm_pct, entry_premium, vix_rank, prem_q`, and pre-bucketed `*_bucket` columns. |

## FROZEN CONVENTIONS (identical in every item — do not change)
- `lot = 75`
- `HALF_SPREAD = 0.0035`, `SLIPPAGE = 0.0015` → a **buyer pays** `fill = close * (1 + 0.0035 + 0.0015)`
- fees: `opteng.leg_fee(price, lot, 'BUY')` (real NSE charges: brokerage, STT on sell, exchange, SEBI, stamp, GST)
- exit = cash settlement at intrinsic against the **real** `s_settle` of that expiry
- P&L unit = **premium points per contract** (rupee fees ÷ 75)
- regimes: `2020-2021` = 2020-04-13…2021-12-31, `2022-2023`, `2024-2025` (same as `run_real.py`)

## HARD RULES (non-negotiable)
1. **NO LOOK-AHEAD.** Every filter, bucket and signal must be computable from data up to and
   including the ENTRY day. Explicitly shift any forward-looking quantity.
2. **Conservative fills** — always the worse side for the trader.
3. Any cell you call profitable must report `n`, `mean` pts, `median`, `win rate`, the same
   numbers **per regime**, and the mean under a **3× cost sweep**.
4. **Disclose the variant count.** Never p-hack. Multiple testing is a suspicion, not a result.
5. **A negative result is a valid, valuable result.** Say plainly what failed and why.
6. **One writer per file.** Only write the files listed under your item.
7. Do NOT modify anything under `reports/OPTIONS_101/`, `reports/SNDK_STRATEGY/`,
   `reports/OPTIONS_REAL_5Y/`, or `reports/OPTIONS_101_BUY_CHECK/` — read-only.

## GATE (state it, then honour it)
A condition **works** only if: positive with `n >= 30` **AND** positive in **ALL THREE
regimes** **AND** still positive after the 3× cost sweep. Anything less is reported as
`"not confirmed"` — no exceptions.

## OUTPUT CONTRACT (exact paths)
- script → `reports/OPTIONS_BUY_EDGE_2/<ITEM>.py`
- data   → `reports/OPTIONS_BUY_EDGE_2/out/<ITEM>.csv`
- figure → `reports/OPTIONS_BUY_EDGE_2/figures/<ITEM>.png`
- result → `reports/OPTIONS_BUY_EDGE_2/out/<ITEM>_result.json` with EXACTLY this schema:

```json
{"item": "<ITEM>", "status": "ok|partial|failed", "n_variants_tried": 0,
 "headline": "one sentence",
 "gate": "pass|fail",
 "best": [{"name": "...", "n": 0, "mean": 0.0, "median": 0.0, "win": 0.0,
           "regimes": {"2020-2021": 0.0, "2022-2023": 0.0, "2024-2025": 0.0},
           "cost3x_mean": 0.0}],
 "notes": "caveats, what failed, what surprised you",
 "files": ["..."]}
```

## FIGURE STYLE (dark — house style)
```
BG '#0D1117'; FG '#E6EDF3'; DIM '#8B949E'; UP '#3FB950'; DN '#F85149';
BLUE '#58A6FF'; YEL '#D29922'; PUR '#A371F7'; TEAL '#39D2C0'; GRID '#21262D'; SPINE '#30363D'
plt.rcParams.update({figure.facecolor:'#0D1117', axes.facecolor:'#0D1117',
  text.color:'#E6EDF3', axes.labelcolor:'#E6EDF3', xtick.color:'#8B949E',
  ytick.color:'#8B949E', axes.edgecolor:'#30363D', grid.color:'#21262D', font.size:10})
```
DPI 150, always label both axes, always annotate `n` in the title or on the bars.

## Finish by printing the JSON on one line, and nothing else after it.
