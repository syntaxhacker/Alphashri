# Low-latency data plan — NIFTY/SENSEX W/M alerts

**Measured 30–31 Dec 2026, 12:49 PM IST** (`scripts/benchmark_upstox_data.py`, `api/reports_api/options_recorder.py:100`, `reports/today-w-patterns/live_nifty_sensex.py`). Advisory research only: read-only feeds, no orders, no DB writes, no secrets in logs.

## 1. Latency comparison

*Transport latency* = time from an exchange event to a usable price in our process. *Signal-confirmation latency* = additional wait before a W/M alert can fire, set by the 1-minute bar close (not by the transport).

| Path | Transport latency (measured) | Signal-confirmation latency (1m bar close) |
| --- | --- | --- |
| **Upstox WS V3** `MarketDataStreamerV3`, `ltpc` | connect **0.4 ms**; **time to first tick 0.3 ms**; **6.6 ticks/sec**; avg tick interval **151 ms** (min 80.1 ms, max 402.8 ms); **99 `live_feed` messages in 15 s** | **~0.2–0.5 s** for a forming-bar neckline breakout on any tick; ≤60 s for a completed-bar structural alert, bounded only by the minute close |
| Upstox REST LTP V3 | 1 symbol **44.57 ms** avg (40.13–48.44); 15 symbols **46.22 ms** avg (39.93–50.69) per call; polling only, no push | Up to 60 s poll gap + ≤60 s completed bar |
| Recorder (`OPTIONS_RECORDER_INTERVAL_SEC` default) | **10,000 ms** (10 s) chain/tape cadence, wall-clock skip if behind | Next 10 s snapshot (or later if skipped) + ≤60 s completed bar |
| Current live monitor (`live_nifty_sensex.py`) | `fetch_historical_data_v3` + `fetch_intraday_data_v3` polled every **60,000 ms** → mean data lag **~30 s** (up to **60 s**) | Detector uses **completed 1m candles** → up to another **60 s**; ~120 s worst case |
| yfinance fallback | ~10 min delayed | Not usable for live alerts; label as delayed |

**Verdict: WS V3 wins on transport** — 0.3 ms to first tick and 151 ms average tick vs 44.6 ms per REST call, 10,000 ms recorder cadence, and 60,000 ms current poll. Caveat: the 30–31 Dec benchmark used 15 liquid `NSE_EQ` keys, not NIFTY/SENSEX index keys; §5 gates the switch on a 15 s index-key sample. Fast transport cannot make a completed 1m bar exist before the minute closes; only the forming-bar path is sub-second.

## 2. Verdict on recorder data

**NOT for low-latency entries.** The 10,000 ms cadence is **66× slower** than the WS 151 ms average tick (10,000 / 151 = 66.2), samples a 1m neckline break at best once per 10 s (worse when wall-clock skips fire), and its 1m OHLC is reconstructed from 10s snapshots rather than a tick stream. Keep the recorder **only** for 10s OI/greeks/tape audit and post-trade context. **Never use recorded history as live ticks**, and never backfill breakout-time premiums from it.

## 3. Recommended architecture (reuse, no second implementation)

1. **One shared streamer.** Reuse `api/paper/live_stream.py`'s `MarketDataStreamerV3` + `ltpc` pattern (`_make_streamer`, `on("open") → subscribe(keys, "ltpc")`, `on("message") → feeds → ltpc`), and reuse `chart_patterns/live_ws.py` for the forming-bar aggregator, bounded queue, tick heartbeat, duplicate-frame guard, and exponential reconnect backoff. Upstox caps WS V3 at **2 connections per user**, so do not add a third socket; attach to the existing singleton / shared feed.
2. **Subscribe ~6 keys.** `NSE_INDEX|Nifty 50`, `BSE_INDEX|SENSEX`, plus real 1-step ITM CE/PE `instrument_key`s from GET-only `/v2/option/chain` (reuse `live_nifty_sensex.py:real_expiry`, `fetch_chain_quotes`, `itm_option` with NIFTY step 50 / SENSEX step 100). Refresh the key list daily at session start and on expiry roll; never invent a strike or key.
3. **Tick handler → causal forming 1m bar.** `ProvisionalAggregator` folds LTP into an in-memory IST 1m bar (`open` = first tick, `high`/`low` = extremes, `close` = latest LTP). Deterministic, causal, today-only; no DB writes. Ignore `ltq`-derived volume for confirmation (last-trade quantity is not a delta stream).
4. **Two alert paths:**
   - **(a) Forming-bar breakout, every tick:** when LTP crosses a confirmed W/M neckline with causal tolerance (same `vg_time_ok` 09:30–14:55 IST admission guard and neckline geometry as `live_nifty_sensex.py`), emit a `FORMING/CONFIRMED` v3 Telegram via `format_signal_alert` + compact IST chart photo (`send_chart_photo`), immediately (sub-second). Real ask/bid only if `/v2/option/chain` supplied it; otherwise `REAL PREMIUM UNAVAILABLE`.
   - **(b) Completed 1m bar (`on_closed_1m`):** run `enumerate_structural_patterns` + `quick_check.scan_quality`/`diagnose_candidate` quality gates, fetch real chain ask/bid, emit the confirmed alert, and update `nifty-sensex-tomorrow.html`, `signals.json`, and `live_data/{NIFTY,SENSEX}.json`.
5. **Keep REST for what it is good at.** `fetch_historical_data_v3`, `fetch_intraday_data_v3`, `/v2/option/contract`, and `/v2/option/chain` remain the sources for history, expiries, and real order-book premiums. WS stays `ltpc` only — read-only, no orders.
6. **Reliability and honesty.** Reconnect/backoff + tick heartbeat (a live thread with silent frames is not a live feed), bounded drop-oldest queue, dedupe on `(symbol, tf, kind, t_breakout)` (same as `_sig_key`), Telegram rate-limit/cooldown keys (`wm_live_*`), and explicit labels on every alert and dashboard: `upstox WS ltpc ~151 ms`, `recorder 10s`, `yfinance ~10 min delayed`. Never label a delayed feed live; on WS disconnect or stale heartbeat, fall back to the existing 60 s REST monitor.

## 4. Expected end-to-end latency

| Alert path | Expected end-to-end latency | Bound |
| --- | --- | --- |
| WS forming-bar breakout | **~0.2–0.5 s** | 0.3 ms first tick + 151 ms avg tick + local check + non-blocking `send_chart_photo` / `send_alert` |
| WS completed-bar structural confirmation | **≤60 s** | 1m bar close (feed is not the bottleneck) |
| Current 60 s REST-poll path | **up to ~120 s** worst case | ~30 s mean / 60 s max data lag + ≤60 s completed candle |

## 5. Validation gate before switching

Run before the WS path becomes the live alert source; keep the REST monitor as fallback throughout.

1. **15 s NIFTY/SENSEX WS sample** using the `scripts/benchmark_upstox_data.py` method on the exact 6 keys (2 index + 4 chain-derived ITM options): record first-tick ms, ticks/sec, avg/min/max interval, `live_feed` frame count, and zero error-only / `market_info`-only frames.
2. **Reconnect stability:** force a disconnect, confirm bounded backoff + heartbeat watchdog + clean resubscribe, with no stalled consumer thread and counted queue drops.
3. **No duplicate alerts:** shadow/dry-run through the dedupe key `(symbol, tf, kind, t_breakout)` and Telegram cooldowns; verify one alert per breakout across reconnect and across forming → completed-bar handoff.
4. **Safety invariants:** no DB writes, no order calls, GET-only chain/contract reads, no token or `chat_id` in logs; human-readable IST timestamp on every alert and log summary.
5. **Fallback:** leave the 60 s REST monitor running until the 15 s gate passes and stays green through one session; on WS failure, keep REST alerts with an explicit `REST poll (~30 s mean lag)` label.
