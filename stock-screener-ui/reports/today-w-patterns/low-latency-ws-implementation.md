# Low-latency Upstox WS W/M alert engine — implementation & verification

**Implemented 31 Dec 2026, ~1:28 PM IST; PRE-FORMING watch + IST latency ledger added ~1:47 PM IST.** Advisory only: read-only Upstox GET/WS, no orders, no DB writes, no `signals.json` / `nifty-sensex-tomorrow.html` writes, no tokens/cookies/chat id in logs or artifacts.

## Files owned

* `reports/today-w-patterns/live_ws_wm.py` — engine, reconnect supervisor, PRE watch path, IST ledger, benchmark and CLI.
* `tests/test_live_ws_wm.py` — **32 passed** mocked unit tests (`unit and not slow`).
* `reports/today-w-patterns/low-latency-ws-implementation.md` — this note.

## Symbol set and exact instrument keys (15 keys, one `ltpc` socket)

Static heavyweight rationale (NOT a contribution model): the nine NSE_EQ equities below are selected from the repo's cached `api/reports_api.movers.NIFTY50_WEIGHTS` (Tickertape 2026-10-15 snapshot, renormalised to 100%): `HDFCBANK` 10.73%, `ICICIBANK` 9.23%, `RELIANCE` 7.60%, `BHARTIARTL` 5.20%, `LT` 4.08%, `AXISBANK` 3.72%, `SBIN` 3.64%, `INFY` 3.62%, `KOTAKBANK` 3.06%. Weights are used **only to choose symbols**; there is no weight×day-change math or attribution table anywhere in the code, benchmark, loop status, or Telegram alerts.

| W/M symbol | Resolved instrument key | Source |
| --- | --- | --- |
| `NIFTY` | `NSE_INDEX\|Nifty 50` | index (canonical) |
| `SENSEX` | `BSE_INDEX\|SENSEX` | index (distinct index, kept alongside NIFTY) |
| `HDFCBANK` | `NSE_EQ\|INE040A01034` | `nse_instruments.json` |
| `ICICIBANK` | `NSE_EQ\|INE090A01021` | `nse_instruments.json` |
| `RELIANCE` | `NSE_EQ\|INE002A01018` | `nse_instruments.json` |
| `BHARTIARTL` | `NSE_EQ\|INE397D01024` | `nse_instruments.json` |
| `LT` | `NSE_EQ\|INE018A01030` | `nse_instruments.json` |
| `AXISBANK` | `NSE_EQ\|INE238A01034` | `nse_instruments.json` |
| `SBIN` | `NSE_EQ\|INE062A01020` | `nse_instruments.json` |
| `INFY` | `NSE_EQ\|INE009A01021` | `nse_instruments.json` |
| `KOTAKBANK` | `NSE_EQ\|INE237A01036` | `nse_instruments.json` |

Plus the 4 real 1-step ITM CE/PE option keys from GET-only `/v2/option/chain` (refreshed daily / on expiry roll) in the **same** `MarketDataStreamerV3` `ltpc` connection: `NSE_FO|43995` (NIFTY CE 25100), `NSE_FO|44001` (NIFTY PE 25150), `BSE_FO|1135304` (SENSEX CE 81800), `BSE_FO|821946` (SENSEX PE 81900). Total: **15 keys** (11 W/M symbols + 4 ITM index options), well within V3's 5,000-key cap.

**BSE_EQ note:** Upstox's official BSE master `https://assets.upstox.com/market-quote/instruments/exchange/BSE.json.gz` exists and was checked (200 OK, 30,353 records, including `BSE_EQ`, `BSE_FO`, `BSE_INDEX`, `BCD_FO`); we use NSE_EQ for equities because it has better liquidity and avoids duplicate W/M issuer signals, while keeping both distinct index instruments. No `BSE.json.gz` downloader or cache is part of the engine.

## Three-stage alert ladder and dedupe contract

1. **`PRE-FORMING` (watch only)** — causal double bottom (W) / double top (M) from bars `<=` decision bar: two similar outer pivots `B1`, `B2` within the last **≤24 bars** (gap ≥3 bars), `|B1 - B2| <= 0.20 × depth`, opposite pivot `P` (neckline) after `B1` (either between `B1`/`B2` or the rebound high/low after `B2`), `depth >= 0.5 × ATR(14)`, and last LTP within `0.5 × ATR(14)` of `P` **without crossing**. Reuses `chart_patterns.detectors.structure._swing_pivots(..., left=2, right=0)` and `chart_patterns.features.atr` — no lookahead. Emits one v3 `PRE-FORMING · WATCH (not confirmed)` caption + compact IST chart photo with `row['badge_override']='PRE-FORMING'` and `row['outcomes']={}` (no entry/stop/target).
2. **`FORMING` (sub-second)** — `enumerate_structural_patterns` over completed + forming 1m bar; breakout at the forming minute must clear `max(0.0005*neck, 0.1*ATR)` and satisfy `qualifies_structure`: `tier(rec) in ('APEX', 'EDGE', 'PLATINUM', 'GOLD')` **and** `depth_atr >= 1.0` (ATR14 at breakout/decision bar), within `vg_time_ok` (09:30–14:55 IST). v3 caption + compact chart (`FORMING` badge) with real 1-step ITM option quote.
3. **`CONFIRMED` (≤60 s)** — minute rollover commits the 1m bar, reruns `enumerate_structural_patterns`, fetches real chain ask/bid, emits v3 + compact chart (`CONFIRMED` badge).

**STANDARD exclusion (geometry audit, 31 Dec 2026):** `STANDARD` is removed from `QUALIFYING_GRADES` on both FORMING and CONFIRMED paths; the final qualifying set is `('APEX', 'EDGE', 'PLATINUM', 'GOLD')`. Proof: today's 31 Dec India book (`signals.json`, 40 signals, Δ0.70 proxy) — `STANDARD` n=20 (50% of signals), WR 20.0%, −88.52 pts, −₹2,090.1, **PF 0.62**, while `PLATINUM` n=9, **PF 1.64** (+₹1,555.2); 10-month NQ 1h `STANDARD` n=97, **PF 0.59** (−$48,470.5) vs `PLATINUM` PF 2.88; MGC/MNQ `STANDARD` is the biggest losing bucket.

**1.0×ATR geometry depth floor (11-symbol audit, 31 Dec 2026, 13:00–14:00 IST, Upstox 1m):** `local_wm` quality grader emitted **0 records** on all 11 symbols, and structural `STANDARD`/`WEAK` records clustered at **1.2–2.0×ATR** (noise: INFY 13:44/13:54 `STANDARD M` at 1.43/1.62 ATR inside a chop), while every genuine `PLATINUM`/`GOLD` breakout had **≥1.0×ATR depth** — NIFTY 13:20 W PLATINUM 1.61, BHARTIARTL 13:40 W PLATINUM 1.78, SBIN 13:13 W PLATINUM 1.00, AXISBANK 13:21 W GOLD 1.07, SENSEX 13:54 W GOLD 1.27, INFY 13:24 M GOLD 1.68. Final causal qualification predicate for FORMING, CONFIRMED, and REST seed:
`tier(rec) in ('APEX','EDGE','PLATINUM','GOLD') and rec.depth_atr >= 1.0` (`MIN_DEPTH_ATR = 1.0`, ATR14 at breakout/decision bar), plus `vg_time_ok` and the forming neckline tolerance. PRE-FORMING geometric watch is unchanged (its own `depth >= 0.5×ATR`, `|B1-B2| <= 0.20×depth`, ≤24-bar lookback).

**Dedupe:** all stages share `/workspaces/test-rag/.agent-artifacts/w-m-research/live_ws_wm_seen.json` (via `quick_check.load_seen`/`save_seen`). `FORMING`/`CONFIRMED` use `(symbol, tf, kind, t_breakout)`; `PRE-FORMING` uses `PRE|(symbol, tf, kind, B1_time)`. So each candidate formation yields at most **one PRE → one FORMING → one CONFIRMED**, never repeated per tick or on reconnect. `trading.telegram_notifier` rate-limit/cooldown is the second gate.

## Why the 13:37 signal reached Telegram at 13:38 (latency, not feed lag)

The WebSocket feed is ~100 ms/tick; the 1-minute candle is the bottleneck for completed-bar confirmation:

* **FORMING example (13:35):** `ICICIBANK 1m M` neckline cross fired at **13:35:24 IST** for the `13:35:00 IST` breakout — ~24 s into the forming minute, **instant on the causal cross**.
* **CONFIRMED example (13:37):** `W/M alert CONFIRMED ICICIBANK 1m M · STANDARD · 13:37:00 IST` was dispatched at **13:38:01 IST** — **~1 s after the 13:37 1m candle closed at 13:38:00**, because a completed 1m bar does not exist until the minute rolls over. Transport latency (~100 ms) is not the delay.
* **Observed PRE-FORMING case (13:33–13:39 NIFTY):** B1 low `25132.90 @ 13:33 IST`, B2 low `25129.85 @ 13:38 IST` (diff 3.05 pts = 18.5% of 18.0 pt depth ≤20%), middle/rebound P neck `25147.85 @ 13:39 IST`, LTP `25146.55 @ 13:39 IST` (within 0.5×ATR, not crossed). A mocked causal fixture in `tests/test_live_ws_wm.py` pins exactly one `PRE-FORMING · WATCH (not confirmed)` alert with `badge_override='PRE-FORMING'` and empty `outcomes`, no duplicate on the next tick, and **no `CONFIRMED` alert** after the failed breakout (`25162.50 @ 13:40` → `25146.00 @ 13:44`).

## Durable IST latency ledger and IST console logging

* **Console log:** `configure_ist_logging()` sets `logging.Formatter.converter` to IST (`fixed +05:30`) and formats `%(asctime)s IST %(levelname)s %(name)s: %(message)s` with `datefmt="%d %b %Y, %I:%M:%S %p"` — e.g. `31 Dec 2026, 01:38:01 PM IST INFO __main__: W/M alert ...`. Never logs tokens/cookies/chat id (exceptions logged by type only).
* **Ledger:** one JSON line per dispatched alert (`PRE-FORMING`, `FORMING`, `CONFIRMED`) appended to `/workspaces/test-rag/.agent-artifacts/w-m-research/live_ws_wm_alerts.jsonl`.

Ledger schema (all timestamps human-readable with explicit `IST`, e.g. `31 Dec 2026, 1:37:00 PM IST`):

| Field | Meaning |
| --- | --- |
| `tick_ts_ist` | arrival wall clock of the triggering `ltpc` tick (or REST poll) |
| `decision_ts_ist` | IST minute of the decision bar |
| `alert_ts_ist` | dispatch wall clock (detection + caption + ledger) |
| `telegram_sent_ts_ist` | notifier acceptance time, or `null` on failure (fire-and-forget; not delivery confirmation) |
| `telegram_failed` | `true` when both `send_for_row` and `send_alert` were not accepted |
| `latency_ms` | `alert_ts_ist - tick_ts_ist` (`>= 0`) |
| `path` | `PRE-FORMING` / `FORMING` / `CONFIRMED` |
| `symbol`, `tf`, `kind` | e.g. `ICICIBANK`, `1m`, `M` |
| `grade`, `quality` | structural grade/tier (`WATCH` for PRE) |
| `breakout_ts_ist` | breakout minute for FORMING/CONFIRMED; `null` for PRE |
| `feed` | `upstox WS ltpc (~151ms)` for WS paths; `REST poll (~30 s mean lag)` for fallback |
| `ask`, `bid` | real option-chain ask/bid when present, else `null` |
| `watch_only`, `note` | `true` / `"WATCH_ONLY"` on PRE-FORMING lines |

## Architecture (reuse, no second implementations)

1. **Subscription / bridge** — `_make_streamer` + `WsSupervisor` reuse `api/paper/live_stream.py`'s `MarketDataStreamerV3(client, [], mode="ltpc")` + `on("open") -> subscribe(keys, "ltpc")` pattern and `chart_patterns/live_ws.py`'s `_reconnect_delay`, `_is_recognized_feed`, `normalize_ticks`, and bounded `queue.Queue` (drop-oldest). Logs `subscribed 15 instrument keys · feed=upstox WS ltpc (~151ms)` — the `~151ms` label is the earlier 15-symbol plan baseline; the measured 15-key interval below is **100.4 ms** on this run.
2. **Forming 1m bars** — `chart_patterns.live_ws.ProvisionalAggregator` folds every index/equity `ltpc` LTP into an in-memory IST 1m bar (`open` = first tick, `high`/`low` = extremes, `close` = last LTP). Startup and reconnect load the last 120 completed 1m bars via `live_nifty_sensex.py:fetch_1m` (REST intraday + history fallback) and seed active W/M structures with `enumerate_structural_patterns` + `vg_time_ok`.
3. **Dispatch** — canonical v3 `format_signal_alert` + `telegram_chart.send_for_row` compact IST chart photo (`send_alert` text-only fallback); PRE uses its own v3-styled watch caption with `badge_override='PRE-FORMING'` (parallel lane adds amber badge rendering).
4. **Resilience** — 10 s tick heartbeat, SDK auto-reconnect disabled, exponential backoff with jitter (`_reconnect_delay`), `WS disconnected -> REST fallback` log plus 60 s `fetch_1m` polling; empty credentials = safe no-op. Every per-iteration exception is caught and logged by type only.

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
**32 passed** (17 earlier + 2 IST ledger + 3 PRE-FORMING incl. the exact 13:33–13:39 NIFTY validation fixture + 1 STANDARD suppression + 4 parametrized qualifying grades + 5 parametrized `depth_atr >= 1.0` floor cases).

## Honest limitations

* The `~151ms` in `FEED_LABEL` is the plan's baseline label, not a live measurement of this run; the measured average is 100.4 ms over 15 s on 15 keys.
* A completed-bar `CONFIRMED` alert cannot exist before its 1m bar closes (≤60 s + ~1 s observed), even though transport is ~100 ms.
* Per-symbol detection frames are capped at the last 120 completed 1m bars (~2h) to keep per-tick `enumerate_structural_patterns` near ~15 ms; PRE watch uses the last ≤24 bars.
* `PRE-FORMING` is watch-only: no entry/stop/target, no option premium required; its amber badge rendering depends on the parallel `telegram_chart.py` lane.
* Option legs for high-weight equity alerts come from real `/v2/option/contract` + `/v2/option/chain` GETs cached with a 60 s/300 s TTL; if the chain returns no 1-step ITM strike, the alert is skipped rather than fabricating an option or premium.
* Telegram delivery is fire-and-forget (non-blocking `ThreadPoolExecutor`); `telegram_sent_ts_ist` records notifier acceptance, not confirmed delivery.
