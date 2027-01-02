# Real order-book premium logging — live W/M monitor

**Current contract (updated 1 Jan 2027, 2:36 PM IST).** Supersedes the 30 Dec 2026 Δ0.70-proxy + partial-bracket version below. Advisory only: no orders, no DB writes. Owner: `reports/today-w-patterns/live_nifty_sensex.py` (`fetch_chain_quotes`, `choose_cheapest_entry`, `_premium_leg`, `premium_is_causal`, `empty_premium`, `clear_real_premium`, `update_real_premium`, `apply_fill_levels`, `classify_signal`, `render_html`, `format_signal_alert`).

## 1. Real premium data path (GET-only)

- `config.UPSTOX_ANALYTICS_TOKEN` from gitignored `.env` → `GET https://api.upstox.com/v2/option/contract` for the nearest real listed expiry ≥ today (cached 300 s per symbol; never invented) → `GET /v2/option/chain` for the full chain of that expiry. Adapted from `/workspaces/test-rag/.agent-artifacts/w-m-research/option_premium_probe.py`.
- `_upstox_get` uses `requests.get` with an 8 s timeout; only `status == 'success'` payloads are accepted. No token, `chat_id`, headers or URL is printed or logged.
- `chain_cache` in `main()` does **one chain fetch per symbol per 60 s poll**, shared by new-signal discovery (entry) and LIVE/CLOSED exit sampling. Every quote is stamped `source: 'upstox /v2/option/chain'`, `ts_ist` (human-readable IST), `expiry`, `instrument_key`, `ltp`, `bid`, `ask`, `delta`, `iv`, `oi`, `volume`.
- Chain/premium/Telegram failures are caught; `logger.warning` emits only `type(exc).__name__`, never exception text, headers or token, and the monitor loop continues.

## 2. Causal entry — cheapest eligible real ask

- New signal discovery only (inside the `seen` guard, after `apply_fill_levels`): `build_signal` calls `choose_cheapest_entry(s, quotes)` and writes `premium = empty_premium()` with `premium.entry` set from the chosen leg.
- Eligibility (real `/v2/option/chain` quote, CE for `W`, PE for `M`, strikes within ±2 steps of ATM): `0.40 ≤ |delta| ≤ 0.70`, `(ask − bid) ≤ 2% × ask`, `oi ≥ 50,000`, `volume ≥ 5,000`, positive bid and ask. The **lowest eligible real ask** wins; `option` is updated to that strike with `selection='cheapest_eligible_ask'` and `candidates_considered`.
- **Fallback:** if no quote passes those gates, use the nearest mapped ITM1 strike (`itm_option`: CE one step below spot for `W`, PE one step above spot for `M`) and take its real ask. Never invent a premium.
- `premium.entry` is an ask leg: `fill` = `ask`, `fill_side='ask'`, plus `ltp`, `bid`, `ask`, `delta`, `iv`, `oi`, `volume`, `expiry`, `instrument_key`, `ts_ist`, `source`.
- **Causality guard:** `premium_is_causal` (applied on `signals.json` load) resets any entry not stamped within 2 min of `t_breakout`, and every `backfill` signal, to `empty_premium()`. No current-quote or historical premium is ever retrofitted to an older decision.

## 3. Causal LIVE exit — best bid and real net

- `update_real_premium` runs only while `status == 'LIVE'` and `premium.entry` exists. It requires the **same `instrument_key`** as the entry leg; any mismatch or missing/non-positive quote calls `clear_real_premium` (`exit`, `best_bid`, `real_net_rs` and all accounting fields → `None`, entry preserved).
- The **highest (best) real bid seen while LIVE** is tracked causally in `premium.best_bid`, `best_bid_ts_ist`, `best_bid_leg`; `premium.exit` is that bid leg with `fill = best_bid`, `fill_side='bid'`, `exit_bid_now` = current poll's bid. **Post-close quotes are never used** — CLOSED polls do not sample or overwrite the exit leg, so the exit is the best bid observed before closure, not a later/auction price.
- Single cost source `backtest/costs.py:calculate_trading_costs()`:

  ```text
  gross_rs    = (best_bid − entry_ask) × lot
  costs_rs    = calculate_trading_costs(entry_ask, best_bid, lot)['total_costs']
  real_net_rs = gross_rs − costs_rs
  margin_used_rs = entry_ask × lot
  roi_pct     = real_net_rs / margin_used_rs × 100
  ```

- **Unavailable quote:** `real_net_rs` and the accounting fields stay `None` (`n/a` in HTML / `REAL PREMIUM UNAVAILABLE` in HTML footer and Telegram). No Δ0.70 proxy or other substitute is ever used as "real".

## 4. Professional accounting fields and terminal surfaces

- **`signals.json` → `premium`:** `entry`, `exit`, `best_bid`, `best_bid_ts_ist`, `best_bid_leg`, `margin_used_rs`, `costs_rs`, `gross_rs`, `real_net_rs`, `roi_pct`. `option` carries CE/PE `type`, `strike`, `lot`, `selection`.
- **HTML header (`nifty-sensex-tomorrow.html`):** `REAL NET ₹... · MARGIN ₹... · COSTS ₹... · N TRADES` (aggregated over signals with a real net), or `REAL NET n/a · MARGIN n/a · COSTS n/a · 0 TRADES`. **No proxy P&L.**
- **16-column ledger:** `Status | Time (IST) | Symbol · TF | Setup | Option | Entry | Stop | Target (1R) | Exit | Pts | R | Margin ₹ | Costs ₹ | Gross ₹ | Net ₹ | ROI %`. `R` is the index-point R multiple; `ROI %` is real premium return on `margin_used_rs`. `Net ₹` / `ROI %` show `n/a` when no causal real net exists, with the full premium detail in each cell's title.
- **Ledger footer:** `REAL PREMIUM · real bid/ask ₹.../₹... · entry ask ₹... → exit bid ₹... · margin ₹... · costs ₹... · gross ₹... · ROI ... · real net ₹...`, or `REAL PREMIUM UNAVAILABLE · real bid/ask unavailable · real premium unavailable`.
- **Row click (`selectTrade` / `premLine`):** shows CE/PE side + strike + lot (`data-option`), `ENTRY ASK ₹... @H:MM IST`, `EXIT BID ₹... @H:MM IST`, `BEST BID ₹...`, `REAL NET ₹...` (`data-entry-ask`, `data-entry-ts`, `data-exit-bid`, `data-exit-bid-ts`, `data-best-bid`, `data-real-net`). Also exposes the Monitor / Telegram-alerts source toggle and 1m/5m chart TF toggle.
- **Telegram captions (`format_signal_alert`):** `REAL ₹{ask} / ₹{bid}` from the causal entry leg, or `REAL PREMIUM UNAVAILABLE`; ≤400 chars, Markdown-safe, 20-char divider + `_Advisory · no orders_`. **No `· proxy ₹...` suffix and no Δ0.70 proxy anywhere in the caption.**

## 5. Full-size 1:2, no partials (all levels)

Unified bracket across `live_ws_wm.py`, `telegram_chart.py`, `live_nifty_sensex.py` and Admin Pattern Parameters preview:

- `R = 0.5 × depth` is the stop distance: `apply_fill_levels` sets `STOP = entry − 0.5 × depth` and a single `TGT 1R = entry + 1.0 × depth` (= `entry + 2R`), i.e. **full-size 1:2 reward-to-risk, no partials**; 60-min causal time exit (`TIME EXIT 60m`). In the depth-normalised ledger `R` column (`r_mult = pts / depth`) that is `STOP = −0.5R`, `TGT 1R = +1.0R`, with outcome key `100%@1.0R (1:2)`.
- `apply_fill_levels` removes `partial`/`runner`; conservative stop wins when stop and target are touched in the same candle. Discrete `ENTRY / STOP / TGT 1R` markers only — no `0.5R` / `1.5R` partial markers or lines.

## 6. Historical notes (30 Dec 2026 — superseded)

The original version of this doc is **replaced** by sections 1–5. It described the Δ0.70 index-point proxy (`realized_pnl_rs` / `live_pnl_rs`) labelled `Δ0.70 proxy` in the HTML card alongside real premium, a `· proxy ₹...` suffix in Telegram captions, a single same-quote ask/bid round trip without cheapest-eligible selection or causal best-bid tracking, and partial brackets. Those behaviours are no longer current; the legacy `realized_pnl_rs` / `live_pnl_rs` fields may still be written internally in `signals.json` by `classify_signal` / the poll loop but are **never displayed or substituted as real P&L**.

Still-valid provenance and rationale from 30 Dec 2026:

- **Why no backfill:** historical intraday option candles are unavailable (`/v2/intraday-candle` 404, `/v3/historical-candle` empty for today), so pre-existing saved signals keep no causal premium and show `n/a` / `REAL PREMIUM UNAVAILABLE`. Today's 41 already-saved signals on 30 Dec 2026 had no `premium` field.
- **Why no proxy:** the measured Δ0.70 proxy error in `option-premium-probe.md` (₹−15,544 real vs ₹−4,285 proxy on 22 mapped legs over the common live window; 17 HTTP 200 chain/contract samples, 2:47–3:35 PM IST) makes fixed-delta ₹ claims unsafe.
- **Read-only real-chain smoke samples (30 Dec 2026, 4:27 PM IST):** NIFTY `CE 25150` (expiry `2027-01-05`) ask ₹143.05 / bid ₹142.10, delta 0.4685, IV 12.46, OI 2,644,785; SENSEX `PE 81800` (expiry `2026-12-31`) ask ₹290.10 / bid ₹288.95, delta −0.5515, IV 14.52, OI 589,980; source `upstox /v2/option/chain`.
- **Superseded 30 Dec verification:** the earlier 14-passed premium/Telegram test run and the `--once` run asserting `41 cards labelled 'real premium unavailable' and 'Δ0.70 proxy'` applied to the replaced contract only.

## 7. Current verification pointers

- `tests/test_live_nifty_sensex_premium.py` — cheapest eligible ask, causal best bid, same-`instrument_key` guard, cost formula, accounting fields, HTML/row-click attributes, no proxy label, no backfill, 1:2 levels, one chain fetch per symbol per poll, exception-type-only warnings.
- `tests/test_live_nifty_sensex_telegram.py` — caption template without proxy suffix, Markdown safety, qualifying grades / `depth_atr` floor, cooldown dedupe.
- Cross-references: `docs/admin-pattern-parameters.md` §10, `changelog/2027-01-01.md` ("Full-size 1:2, no partials", "Real premium P&L only"), `reports/today-w-patterns/option-premium-probe.md`.
- This doc update did not run tests, builds or servers.
