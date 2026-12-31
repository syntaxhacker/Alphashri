# Unified Quick Check — one script, one table, one quality scorer

`reports/today-w-patterns/quick_check.py` replaces the juggling of multiple W/M graders. It is
GET-only market data, makes no orders and performs no DB writes.

## Exact CLI and canonical universe arrays

From `stock-screener-ui/`:

```bash
.venv/bin/python reports/today-w-patterns/quick_check.py \
    [--universe {us,india,all}] [SYMBOL ...] \
    [--tfs 1m,5m,15m,30m,1h,4h,1D] [--lookback 12] [--last-hours N] [--sr] [--json-out PATH] \
    [--as-of "30 Dec 2026, 1:20 PM ET"] [--event-guard-minutes 60] \
    [--telegram] [--telegram-charts] [--loop SECONDS] [--until "23:00 IST"]
```

One canonical registry lives in `quick_check.py`:

```python
UNIVERSE_SYMBOLS = {
    'us': ['MNQ=F', 'MGC=F', 'CL=F', 'MES=F', 'M6E1'],
    'india': ['NIFTY', 'SENSEX'],
}
```

- `--universe us` → `MNQ=F MGC=F CL=F MES=F M6E1` (all 4 US futures + M6E1 quote-only).
- `--universe india` → `NIFTY SENSEX` (one command, both Indian indices).
- `--universe all` (default) → both arrays.
- Positional `SYMBOL` args override the array expansion for ad-hoc checks (e.g. `RELIANCE`, `AAPL`).

`--sr` is on by default (`--no-sr` disables it). Optional focus flags:

- `--as-of "30 Dec 2026, 3:53 PM IST"` — right edge of the decision window; bars after it are
  still read **only** to simulate executable outcomes, never to compute features.
- `--focus "30 Dec 2026, 3:45 PM IST -> 30 Dec 2026, 3:53 PM IST"` — print exact OHLCV candles
  with both IST and ET wall-clock labels.

`--lookback N` is the number of most recent bars per timeframe eligible as the **decision bar**
(features still use full causal history for pivots, ATR and S/R).

`--last-hours N` overrides `--lookback` with a time-based decision window: only **formed /
confirmed** W/M rows whose confirmation bar falls in `[anchor − N hours, anchor]` are eligible,
where `anchor` is `--as-of` when supplied or the last bar of the frame otherwise. One-shot
two-hour scan + chart photos across every universe:

```bash
.venv/bin/python reports/today-w-patterns/quick_check.py \
    --universe all --tfs 1m,5m,15m,30m,1h,4h,1D \
    --last-hours 2 --telegram-charts --no-sr
```

Run the verification commands:

```bash
.venv/bin/python reports/today-w-patterns/quick_check.py --universe us --tfs 1m,5m,15m,30m,1h --sr
.venv/bin/python reports/today-w-patterns/quick_check.py --universe india --tfs 1m,5m,15m,30m,1h --sr

.venv/bin/python reports/today-w-patterns/quick_check.py MNQ=F --tfs 1m,5m,15m --lookback 24 \
    --as-of "30 Dec 2026, 3:53 PM IST" \
    --focus "30 Dec 2026, 3:45 PM IST -> 30 Dec 2026, 3:53 PM IST" --sr \
    --json-out /workspaces/test-rag/.agent-artifacts/w-m-research/quick_check_mnq_focus.json
```

## One-table contract (no competing grades)

The script prints **one** ranked table sorted by `quality_score` descending, then decision-bar
recency. Quality (shape) and structural (executable) are two columns of that single table:

| Column | Source | Meaning |
| --- | --- | --- |
| Quality tier/score/grade | `chart_patterns.local_wm._scan_raw` + `_enrich_one` with `min_span=4`, `neckline_tol='auto'`, `conf_delay_grace=2`, `outer_pct_max=0.35` | The ONE canonical shape scorer. `quality_score` 0–100 mapped by `QUALITY_TIERS` to `A+` `PLATINUM` ≥90, `A` `GOLD` ≥80, `B` `STANDARD` ≥65, `C` `WEAK` ≥50, `D` `REJECT` <50 or wick-dominated override; **authoritative for A+/B/C**. |
| Structural grade + depth/ATR | `chart_patterns.detectors.structure.enumerate_structural_patterns` | Executable geometry only (`PLATINUM`/`GOLD`/`STANDARD`/`WEAK`/`FAILED`, plus `EDGE`/`APEX` confluences in JSON), depth in points and depth/ATR(14). Never shown as a second A+/B/C grade. |

When the strict quality scanner rejects a structural candidate, the quality cell reads
`structural-only / quality n/a` and the row carries the **exact first failing canonical gate** plus
a full 16-gate PASS/FAIL ledger below the table (`min_span`, `central_pivot`, `neckline_tol_auto`,
`base_integrity`, `confirmation`, `window_lookback`, `outer_anchor`, `similarity`, `depth_floor`,
`min_side_frac`, `prior_leg`, `support_hold`, `outer_monotonic`, `envelope`, `compact_gate`,
`outer_gate_inverse_w`). The gate ledger is a reason explainer built from the same `local_wm`
helpers and constants; it does not score or rank anything.

**Causality:** every feature, gate and S/R level uses bars `<= decision bar`. A built-in causal
prefix check re-runs both detectors on `frame[:decision+1]` and asserts identical records up to the
decision bar. Next-bar-open outcomes deliberately use later bars as forward simulation only.

**Executable outcomes (all three modes shown per row):** next-bar-open fill, stop-first (stop wins
if both hit in the same bar), evaluated through the last available bar. Exact sizing is stated so
these numbers cannot be confused with live-monitor P&L:

| Mode | Sizing | Stop | Exit(s) | Blended points |
| --- | --- | --- | --- | --- |
| `0.5R/1.5R (full size)` | 100% single unit | `entry ∓ 0.5 × depth` | `entry ± 1.5 × depth` | `1 × leg2` |
| `50%@0.5R + 50%@1.5R` (live/bracket policy, mirrors `simulate_nifty_sensex.py:refined_partial_edges`) | 50% banked + 50% runner | `entry ∓ 0.5 × depth` on both legs | 50% banked at `entry ± 0.5 × depth`; runner to `entry ± 1.5 × depth` or stop | `0.5 × (leg1 + leg2)` — partial then stop = `0.00 pts`; stop before partial = `−0.5 × depth` |
| `1:4` | 100% single unit | `entry ∓ 1 × ATR(14 at decision bar)` | `entry ± 4 × R` (= `4 × ATR`) | `1 × leg2` |

For US futures, the stated round-turn fee per contract is deducted once on the blended
`0.5 + 0.5 = 1.0` contract in the partial mode; equities/indices carry 0 costs modelled.

## Support & resistance (`--sr`, on by default)

For every symbol/timeframe the script prints causal levels computed from bars `<= decision bar`,
each with signed distance from the decision-bar close in points:

- **PDH / PDL** — high and low of the last completed calendar session (IST or ET zone of the
  instrument), excluding the decision session.
- **Prior-week high / low** — high and low of the last completed ISO week.
- **Classic pivots** — `P = (H+L+C)/3`, `R1 = 2P−L`, `R2 = P+(H−L)`, `S1 = 2P−H`,
  `S2 = P−(H−L)` from that prior completed session.
- **Recent causal swing highs / lows** — last three confirmed `get_swings` extremes with their
  human-readable time and close distance.
- **Nearest aligned BULL / BEAR FVG edges** — `chart_patterns.detectors.structure.fvg_zones`
  3-candle imbalances confirmed on bars `i+2 <= decision bar`, showing both edges, signed
  distances, gap size and confirmation time. The row's S/R context column names the FVG aligned
  with the pattern side (BULL for W, BEAR for M).

If the loaded history does not contain a prior completed day/week, the level is printed `n/a`
rather than invented.

## Source + delay honesty and unit honesty

Every run prints the provider and delay label per symbol/timeframe:

| Universe / symbols | Source | Zone | Units | Stated fee / cost |
| --- | --- | --- | --- | --- |
| `india`: `NIFTY`, `SENSEX`, NSE stocks | Upstox V3 `fetch_historical_data_v3` + `fetch_intraday_data_v3` (GET-only Analytics Token from gitignored `.env`, pattern in `live_nifty_sensex.py:fetch_1m`), labelled `Upstox V3 (GET-only Analytics Token; historical+intraday; feed delay unspecified / non-streaming)`. If unavailable, yfinance fallback is labelled `yfinance (Yahoo delayed, non-real-time)`. | IST | index / stock points | 0 costs modelled (no slippage, no assumed ₹, no Δ0.70 proxy) |
| `us`: `MNQ=F` | yfinance, labelled `yfinance (Yahoo delayed ~10 min, non-real-time; CME futures)` | ET | USD/contract | `$2/pt − $2` round-turn/contract |
| `us`: `MGC=F` | same | ET | USD/contract | `$1/pt − $6` round-turn/contract |
| `us`: `CL=F` | same | ET | USD/contract | `$1000/pt − $12` round-turn/contract |
| `us`: `MES=F` | same | ET | USD/contract | `$5/pt − $4` round-turn/contract |
| `us`: `M6E1` (`CME_MINI:M6E1!`, Micro EUR/USD Futures) | TradingView **quote only**: loads gitignored `.env` via `dotenv` before `api.tv.auth.get_tv_cookies()`, then GET-only `POST https://scanner.tradingview.com/futures/scan` for `CME_MINI:M6E1!` columns `close, change, update_mode, volume, description`; prints the **fresh live TV streaming quote** with honest `TradingView streaming (delayed/streaming as reported: update_mode=...)` label (and `live=True`). If cookies are unavailable or the call fails, falls back to the static observed snapshot `1.0622` (30 Dec 2026) labelled `static observed snapshot, not a live tick`. Cookies are never printed or logged. `yfinance` has **no OHLC** for `M6E=F`, `6E=F`, `EUR=F`, `M6E1`. | ET | USD/contract | `€12,500` contract → `$12,500` per `1.0000` move (tick `0.00005` = `$0.625`); **`$2.40`/contract round-turn ESTIMATE, not verified — gross shown separately** |
| `us`: other registered futures (`NQ=F`, `ES=F`, `YM=F`, `RTY=F`, `GC=F`) | same | ET | USD/contract | `NQ $20/pt − $4`, `ES $50/pt − $4`, `YM/RTY $5/pt − $4`, `GC $100/pt − $6` |

**No-fabricated-OHLC rule (M6E1):** `M6E1` is a verified `QUOTE ONLY — NO CANDLE FEED` row —
the script prints the fresh live TradingView `CME_MINI:M6E1!` quote plus its
`TradingView streaming (delayed/streaming as reported)` label (or the explicitly labelled static
fallback snapshot), contract size and fee estimate, and generates **zero W/M patterns** for it. Causal OHLC is never
invented, back-filled from another contract, or silently fetched from `M6E=F` / `6E=F` / `EUR=F`
(all empty). Real EURUSD spot history (e.g. Dukascopy via `dukascopy-node`) would be a
`EURUSD spot proxy for M6E1 — not futures contract`; it is **not** used here to produce M6E1
signals, because spot ≠ futures contract and basis/wick differences would fabricate a futures
pattern.

- Indian point outcomes never use a Δ0.70 proxy or an assumed ₹ premium. On qualifying Indian
  signals, real GET-only `/v2/option/chain` ask/bid/delta/IV/OI quotes are shown **informationally**
  (when available) with their real snapshot time; they never enter point P&L.
- US futures P&L = real multiplier × points − stated round-turn fee per contract, deducted once on
  the blended `0.5+0.5` contract in the partial mode; no invented slippage or option premium.
- Every human-readable date-time carries an explicit IST/ET zone (e.g.
  `30 Dec 2026, 3:53 PM IST / 5:23 AM ET`).

## Causal pre-event risk guard (published calendar only)

`quick_check.py` holds ONE static `HIGH_IMPACT_EVENTS` calendar with only publicly scheduled
release times (known ahead of time → causal, no look-ahead, no inferred event times):

| Event | ET | IST | UTC | Source |
| --- | --- | --- | --- | --- |
| Fed December FOMC minutes | `30 Dec 2026, 2:00 PM ET` | `31 Dec 2026, 12:30 AM IST` | `2026-12-30T19:00:00Z` | Reuters (confirmed 30 Dec 2026) |
| US weekly jobless claims | `31 Dec 2026, 8:30 AM ET` | `31 Dec 2026, 7:00 PM IST` | `2026-12-31T13:30:00Z` | 30 Dec 2026 market wrap |

- `--event-guard-minutes N` (default `60`; `0` disables) evaluates the **decision / `--as-of`**
  clock (current UTC time when `--as-of` is omitted). Inside `[-15, +N]` minutes of a listed
  release (`+` = before, `-` = after, to cover post-release spread/liquidity), the script prints
  `EVENT GUARD: FLATTEN / NO NEW POSITIONS` with the event name, human-readable ET/IST publish
  time and minutes-to-event.
- In `--telegram` / `--telegram-charts` / `--loop` mode, new entry alerts are suppressed inside
  that window (no dedupe state consumed; `telegram.sent=0`, `telegram_charts.sent=0`). Normal
  one-shot research output is unchanged: the banner is additive and never hides historical rows
  or the ranked table.
- Guard outcome at **30 Dec 2026, 11:50 PM IST / 1:20 PM ET**: **40 min to the Fed minutes →
  `EVENT GUARD: FLATTEN / NO NEW POSITIONS`** (inside the 60-min window).

**Honesty:** this is a **risk guard, not a tested alpha edge**. Today's last US data point
(12:04 PM ET) was ~116 min before the 2:00 PM ET Fed minutes, so a 60-min guard **would not have
blocked the earlier M signals** from that session. We are **not claiming OOS profitability** for
the guard, nor any measured edge from skipping pre-event entries; it is a precaution against
release-time spread/liquidity risk only.

## Telegram and loop contract

`--telegram` is off by default and never starts a persistent loop:

- On qualifying **newly discovered** signals (`row_qualifies`: `QUALIFYING_QUALITY_TIERS =
  {"PLATINUM","GOLD"}` or `QUALIFYING_STRUCTURAL_GRADES = {"PLATINUM","GOLD","EDGE","APEX"}`,
  plus `edge_confluence`/`apex_confluence`, **and** causal `depth_atr >= 1.0` = depth ÷ ATR(14)
  at decision; no verified ATR = no alert), `adapt_signal_for_alert` maps the row to the
  single-source `live_nifty_sensex.format_signal_alert` dict and sends **one** Markdown-safe alert
  via `trading.telegram_notifier.send_alert`. No second competing message format is maintained.
- **`STANDARD` is excluded from alerting** (31 Dec 2026 geometry audit, `standard-grade-audit.md`):
  on the 31 Dec India live book (`signals.json`, 40 signals, Δ0.70 ITM proxy after costs),
  `STANDARD` was 20/40 signals (50%), WR 20.0%, −88.52 pts, −₹2,090.1, PF 0.62 vs `PLATINUM`
  n=9, PF 1.64 (+₹1,555.2); 10-month NQ 1h `STANDARD` n=97, −$48,470.5, PF 0.59 vs `PLATINUM`
  n=30, +$42,652.5, PF 2.88. This is a geometry-quality exclusion, not an OOS alpha claim for
  `GOLD`/`APEX`. The 31 Dec 2026, 1:00–2:00 PM IST 11-symbol audit additionally found `local_wm`
  emitted 0/11 records while all six genuine `PLATINUM`/`GOLD` breakouts had depth ≥ 1.0×ATR
  (see `standard-grade-audit.md`). One-shot research rows remain visible, and the geometric
  **PRE-FORMING** watch is unchanged.
- Dedupe state: `/workspaces/test-rag/.agent-artifacts/w-m-research/quick_check_telegram_seen.json`
  (symbol, TF, kind, decision bar, quality tier, structural grade). Repeat runs skip seen keys.
- Empty credentials (`TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` blank or `TELEGRAM_ENABLED=false`
  in `.env`) = safe no-op (`sent=0`); exceptions are logged by type only, never stringified, so no
  credentials reach logs.
- `--telegram-charts` is off by default and never starts a persistent loop: for each qualifying
  **formed** (quality tier `PLATINUM`/`GOLD` or structural
  `PLATINUM`/`GOLD`/`EDGE`/`APEX`, plus `depth_atr >= 1.0`) or **confirmed** W/M row, it builds the v3 caption
  (reusing `live_nifty_sensex.format_signal_alert` adapted to the row — no Δ/IV/OI/S/R clutter)
  and calls `telegram_chart.send_for_row(row, frame, caption)` (which routes to
  `trading.telegram_notifier.send_chart_photo`). Dedupe state is the persistent JSON file
  `/workspaces/test-rag/.agent-artifacts/w-m-research/quick_check_chart_seen.json`. Empty
  credentials (`TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` blank or `TELEGRAM_ENABLED=false`) =
  safe no-op (`sent=0`); exceptions are logged by type only, never stringified.
- One-shot by default. `--loop SECONDS` is an explicit on-demand repeat interval; `--until` is an
  optional clock stop (`HH:MM IST` / `HH:MM ET` or a full human date-time). `--until` without
  `--loop` is rejected.

## Verdict — MNQ=F, 30 Dec 2026, 3:45–3:53 PM IST / 5:15–5:23 AM ET ("clean double bottom")

Source: `yfinance (Yahoo delayed ~10 min, non-real-time; CME futures)`, USD per contract
(MNQ $2/pt − $2 round-turn fee). Decision bar: **30 Dec 2026, 3:53 PM IST / 5:23 AM ET**
(1m, bar index 6372).

| IST | ET | Open | High | Low | Close | Volume |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 30 Dec 2026, 3:45 PM IST | 30 Dec 2026, 5:15 AM ET | 28084.00 | 28088.50 | 28077.50 | 28079.50 | 943 |
| 30 Dec 2026, 3:46 PM IST | 30 Dec 2026, 5:16 AM ET | 28079.75 | 28082.25 | **28075.50 (B1)** | 28078.50 | 436 |
| 30 Dec 2026, 3:47 PM IST | 30 Dec 2026, 5:17 AM ET | 28078.00 | 28083.50 | 28078.00 | 28081.50 | 221 |
| 30 Dec 2026, 3:48 PM IST | 30 Dec 2026, 5:18 AM ET | 28081.50 | **28086.25 (P / neck)** | 28080.50 | 28085.25 | 366 |
| 30 Dec 2026, 3:49 PM IST | 30 Dec 2026, 5:19 AM ET | 28084.75 | 28084.75 | 28078.50 | 28079.50 | 288 |
| 30 Dec 2026, 3:50 PM IST | 30 Dec 2026, 5:20 AM ET | 28079.50 | 28085.00 | **28076.50 (B2)** | 28078.75 | 374 |
| 30 Dec 2026, 3:51 PM IST | 30 Dec 2026, 5:21 AM ET | 28079.00 | 28082.00 | 28077.50 | 28081.75 | 189 |
| 30 Dec 2026, 3:52 PM IST | 30 Dec 2026, 5:22 AM ET | 28081.50 | 28086.00 | 28080.75 | 28083.50 | 257 |
| 30 Dec 2026, 3:53 PM IST | 30 Dec 2026, 5:23 AM ET | 28083.00 | 28089.25 | 28082.00 | **28087.25 (conf)** | 330 |

**Verdict: structural-only / quality n/a — NOT A+ / PLATINUM.**

- Structural: `W`, `STANDARD`, depth `10.75 pts`, depth/ATR(14) `1.59`, similarity `0.0036%`,
  gap `4 bars`, no aligned second-leg FVG ≥0.25 ATR.
- Canonical quality rejection: **`depth_floor FAIL: depth=10.75 pts <= _min_depth_floor=56.17 pts`**
  (`0.002 × mean_price` / `0.5-ATR` scaled intraday reversal floor; mean `28086.18`, ATR `6.55`).
  Every other geometry gate passes: `min_span=4`, `central_pivot` (6367), `neckline_tol_auto`
  overshoot `0.000 <= 14.043`, `base_integrity` 28075.50, `confirmation` first close through
  28086.25 at 3:53 PM IST (delay 3 ≤ 25), `outer_anchor`, `similarity 0.0036% <= 4%`,
  `min_side_frac 0.907 >= 0.55`, `prior_leg`, `support_hold`, `outer_monotonic`, `envelope`,
  `compact_gate` (`outer_leg=3`, `paired=4`, `conf_delay=3`, `span=10`, `gap=0.00h`);
  `outer_gate_inverse_w` is n/a for W.
- Causal S/R at 3:53 PM IST (close 28087.25): `PDH 28263.25 (+176.00)`,
  `PDL 27960.50 (−126.75)`, `P 28094.08 (+6.83)`, `R1 28227.67 (+140.42)`,
  `S1 27924.92 (−162.33)`; nearest confirmed BULL FVG edges `28086.75 / 28087.50`
  (`−0.50 / +0.25`).

Executable outcomes (next-bar-open entry **30 Dec 2026, 3:54 PM IST / 5:24 AM ET** at
`28087.75`, stop-first, MNQ $2/pt − $2 round-turn fee):

| Mode | Stop | Target | Result | Exit | Points | Net USD/contract |
| --- | ---: | ---: | --- | --- | ---: | ---: |
| `0.5R/1.5R (full size)` (`0.5×10.75=5.375`, `1.5×10.75=16.125`) | 28082.38 | 28103.88 | `TARGET`, 30 Dec 2026, 4:00 PM IST / 5:30 AM ET | 28103.88 | +16.12 pts | **+$30.25** (`2×16.125 − $2`) |
| `50%@0.5R + 50%@1.5R` (live/bracket) | 28082.38 | 28103.88 (50% banked @ 28093.12) | `PARTIAL→TARGET`: 50% banked 30 Dec 2026, 3:54 PM IST / 5:24 AM ET (`+5.38 pts`), runner target 30 Dec 2026, 4:00 PM IST / 5:30 AM ET (`+16.12 pts`) | 28103.88 | **+10.75 pts blended** (`0.5×(5.375+16.125)`) | **+$19.50** (`2×10.75 − $2`) |
| `1:4` (`1×6.549=6.549`, `4×6.549=26.198`) | 28081.20 | 28113.95 | `TARGET`, 30 Dec 2026, 4:22 PM IST / 5:52 AM ET | 28113.95 | +26.20 pts | **+$50.40** (`2×26.198 − $2`) |

The **live/bracket** number is `+10.75 pts / +$19.50`, not the full-size `+16.12 pts / +$30.25`.
So the eye-catching double bottom is a genuinely tight, tradable **structural** W, but the
canonical quality scorer refuses to award any A+/PLATINUM (or any quality score) because its
10.75-point depth is below the 56.17-point intraday depth floor.
