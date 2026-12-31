# Low-latency Upstox WS W/M alert engine — implementation & verification

**Implemented 31 Dec 2026, ~1:28 PM IST.** Advisory only: read-only Upstox GET/WS, no orders, no DB writes, no `signals.json` / `nifty-sensex-tomorrow.html` writes, no tokens/cookies in logs or artifacts.

## Files owned

* `reports/today-w-patterns/live_ws_wm.py` — engine, reconnect supervisor, benchmark and CLI.
* `tests/test_live_ws_wm.py` — 17 mocked unit tests (`unit and not slow`).
* `reports/today-w-patterns/low-latency-ws-implementation.md` — this note.

## Symbol set and exact instrument keys (15 keys, one `ltpc` socket)

Static heavyweight rationale (NOT a contribution model): the nine NSE_EQ equities below are selected from the repo's cached `api/reports_api.movers.NIFTY50_WEIGHTS` (Tickertape 2026-10-15 snapshot, renormalised to 100%): `HDFCBANK` 10.73%, `ICICIBANK` 9.23%, `RELIANCE` 7.60%, `BHARTIARTL` 5.20%, `LT` 4.08%, `AXISBANK` 3.72%, `SBIN` 3.64%, `INFY` 3.62%, `KOTAKBANK` 3.06%. Weights are used **only to choose symbols**; there is no weight×day-change math or attribution table anywhere in the code, benchmark, loop status, or Telegram alerts.

| W/M symbol | Resolved instrument key | Source |
| --- | --- | --- |
| `NIFTY` | `NSE_INDEX|Nifty 50` | index (canonical) |
| `SENSEX` | `BSE_INDEX|SENSEX` | index (distinct index, kept alongside NIFTY) |
| `HDFCBANK` | `NSE_EQ|INE040A01034` | `nse_instruments.json` |
| `ICICIBANK` | `NSE_EQ|INE090A01021` | `nse_instruments.json` |
| `RELIANCE` | `NSE_EQ|INE002A01018` | `nse_instruments.json` |
| `BHARTIARTL` | `NSE_EQ|INE397D01024` | `nse_instruments.json` |
| `LT` | `NSE_EQ|INE018A01030` | `nse_instruments.json` |
| `AXISBANK` | `NSE_EQ|INE238A01034` | `nse_instruments.json` |
| `SBIN` | `NSE_EQ|INE062A01020` | `nse_instruments.json` |
| `INFY` | `NSE_EQ|INE009A01021` | `nse_instruments.json` |
| `KOTAKBANK` | `NSE_EQ|INE237A01036` | `nse_instruments.json` |

Plus the 4 real 1-step ITM CE/PE option keys from GET-only `/v2/option/chain` (refreshed daily / on expiry roll) in the **same** `MarketDataStreamerV3` `ltpc` connection: `NSE_FO|43995` (NIFTY CE 25100), `NSE_FO|44001` (NIFTY PE 25150), `BSE_FO|1135304` (SENSEX CE 81800), `BSE_FO|821946` (SENSEX PE 81900). Total: **15 keys** (11 W/M symbols + 4 ITM index options), well within V3's 5,000-key cap.

**BSE_EQ note (one line):** Upstox's official BSE master `https://assets.upstox.com/market-quote/instruments/exchange/BSE.json.gz` exists and was checked (200 OK, 30,353 records, including `BSE_EQ`, `BSE_FO`, `BSE_INDEX`, `BCD_FO`); we deliberately use NSE_EQ for equities because it has better liquidity and avoids duplicate W/M issuer signals, while keeping both distinct index instruments. No `BSE.json.gz` downloader or cache is part of the engine.

## Architecture (reuse, no second implementations)

1. **Subscription / bridge** — `_make_streamer` + `WsSupervisor` reuse `api/paper/live_stream.py`'s `MarketDataStreamerV3(client, [], mode="ltpc")` + `on("open") -> subscribe(keys, "ltpc")` pattern and `chart_patterns/live_ws.py`'s `_reconnect_delay`, `_is_recognized_feed`, `normalize_ticks`, and bounded `queue.Queue` (drop-oldest). Logs `subscribed 15 instrument keys · feed=upstox WS ltpc (~151ms)` — the `~151ms` label is the earlier 15-symbol plan baseline; the measured 15-key interval below is **100.4 ms** on this run.
2. **Forming 1m bars** — `chart_patterns.live_ws.ProvisionalAggregator` folds every index/equity `ltpc` LTP into an in-memory IST 1m bar (`open` = first tick, `high`/`low` = extremes, `close` = last LTP). Startup and reconnect load the last 120 completed 1m bars via `live_nifty_sensex.py:fetch_1m` (REST intraday + history fallback) and seed active W/M structures with `enumerate_structural_patterns` + `vg_time_ok` (09:30–14:55 IST).
3. **Forming-bar path (sub-second)** — on every tick, `enumerate_structural_patterns` runs causally over completed bars + the forming bar; a breakout at the forming minute must clear `max(0.0005*neck, 0.1*ATR)` and have grade in `EDGE/PLATINUM/GOLD/STANDARD`. Builds the canonical v3 signal dict (`format_signal_alert`) + compact IST chart row (`CONFIRMED`/`FORMING` badge via `quality.conf_close` vs `neck`) and dispatches one v3 caption plus `telegram_chart.send_for_row` photo (text-only `send_alert` fallback). Dedupe key `(symbol, tf, kind, t_breakout)` persisted to `/workspaces/test-rag/.agent-artifacts/w-m-research/live_ws_wm_seen.json` via `quick_check.load_seen`/`save_seen`; notifier rate-limit/cooldown applies.
4. **Completed-bar path (≤60 s)** — on IST minute rollover, commit the bar, rerun the detector, fetch real chain ask/bid (`_premium_leg`), and emit the `CONFIRMED` alert + chart; dedupe suppresses the forming→completed handoff.
5. **Resilience** — 10 s tick heartbeat, SDK auto-reconnect disabled, exponential backoff with jitter (`_reconnect_delay`), `WS disconnected -> REST fallback` log plus 60 s `fetch_1m` polling; empty credentials = safe no-op. Every per-iteration exception is caught and logged by type only.

## Measurements (31 Dec 2026, live market hours)

Exact command:
```bash
.venv/bin/python reports/today-w-patterns/live_ws_wm.py --benchmark 15
```

Real 15 s benchmark on the exact 15 subscribed keys:

| Metric | Measured |
| --- | --- |
| connect | **1.6 ms** |
| first tick | **85.0 ms** |
| ticks/sec | **9.87** |
| avg interval | **100.4 ms** (min 15.6 ms, max 176.1 ms) |
| messages | 149 (`live_feed=148`, `market_info=1`) |

Bounded live smoke (~30 s):
```bash
.venv/bin/python reports/today-w-patterns/live_ws_wm.py --loop --until "31 Dec 2026, 01:28 PM IST"
```
Result: 15 keys subscribed, **341 ticks**, **1 FORMING alert** (`KOTAKBANK 1m M · STANDARD · 2026-12-31T13:27:00+05:30`), 1 Telegram photo sent, no crash, no duplicate sends, clean exit.

Targeted unit verification:
```bash
CI_MODE=1 .venv/bin/python -m pytest -m "unit and not slow" tests/test_live_ws_wm.py -q
```
**17 passed** (mock WS/REST/Telegram): forming-bar neckline cross emits 1 v3 caption + chart; repeat-tick/restart dedupe; `WEAK`/`FAILED` suppressed; completed-bar `CONFIRMED` with real ask/bid/delta/IV/OI; HDFCBANK/NSE high-weight symbol + key resolution; WS disconnect → REST fallback; stale heartbeat → reconnect; bounded backoff; empty credentials safe no-op; no secrets in logs; feed label + subscription count.

## Honest limitations

* The `~151ms` in `FEED_LABEL` is the plan's baseline label, not a live measurement of this run; the measured average is 100.4 ms over 15 s on 15 keys.
* Forming-bar detection is sub-second, but a W/M *completed* structure still cannot exist before its 1m bar closes (≤60 s bound).
* Per-symbol detection frames are capped at the last 120 completed 1m bars (~2h) to keep per-tick `enumerate_structural_patterns` near ~15 ms; older pivots are outside the window.
* Option legs for high-weight equity alerts come from real `/v2/option/contract` + `/v2/option/chain` GETs cached with a 60 s/300 s TTL; if the chain returns no 1-step ITM strike, the alert is skipped rather than fabricating an option or premium.
* Telegram delivery is fire-and-forget (non-blocking `ThreadPoolExecutor`); the dedupe key is recorded at dispatch, so a transport failure after acceptance is not retried by this engine.
* `ltq` volume is approximate (last-trade quantity, not a delta stream) and is not used for confirmation.
