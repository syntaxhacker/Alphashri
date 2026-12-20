# Market Data Sources

One map of every market-data surface in `stock-screener-ui`: which provider serves
it, what happens when that provider fails, how freshness is labelled, where the
source is configured, and which module owns it.

Verified against the working tree on **2026-12-20**. Anything not verifiable in
code is marked **TODO**. Companion docs: [`MARKET_FEED.md`](./MARKET_FEED.md)
(candle-gateway contract), [`BROKER_ADAPTERS.md`](./BROKER_ADAPTERS.md)
(websocket/order-flow adapters), [`market-screener.md`](./market-screener.md)
(TradingView scanner).

## Legend

- **Primary** is the first provider listed. **Fallback** is used only when the
  primary fails, and must be labelled as a fallback.
- **No fallback** means a failure is surfaced (error, warning or stale flag) and
  no other provider is silently substituted.
- **TODO** means the code does not yet implement or does not yet verify the rule.

## Honesty rules (apply to every surface)

1. **Every response and UI element labels its source and delay** (or says the
   delay is unknown). A bare price with no provenance is a bug.
2. **Never claim live when `latency_seconds > 30`.** 30 s is the existing
   UI STALE threshold for the option chain (`CHAIN_STALE_AFTER_MS = 2 ×
   CHAIN_POLL_INTERVAL_MS = 30_000` in `src/hooks/chainLiveState.ts`). Use the
   feed's declared delay, not the HTTP round-trip time, to decide the label.
3. **Unknown delay is not zero.** Emit `latency_seconds: null` plus
   `delayed: true` (or an explicit "unknown" label) instead of implying live.
4. **Never silently return empty on provider failure.** Return an error,
   `available: false`, `stale: true` with a reason, or warnings with codes. An
   empty list is only honest when the source really has no rows.
5. **Fallbacks are per row/field and labelled.** Never merge two providers into
   one unlabelled series. Per-row `source` is the minimum.
6. **Closed market is not live.** Say "market closed / last completed session"
   and keep the session date beside the price.
7. **Missing credentials fail loudly.** Upstox raises a structured `503`
   (`api/upstox_token.py`), TradingView refuses to scan anonymously
   (`api/tv/client.py`), and neither falls back to an unauthenticated or
   delayed feed without saying so.
8. **Distinguish feed delay from request latency.** `latency_seconds` currently
   has two meanings in the tree (declared feed delay in `api/market_screen`,
   measured HTTP time in `market_data/providers/upstox_global.py`). See
   [Known gaps](#known-gaps--todo).

## Provider primitives

| Provider | Used for | Auth / config | Owner |
|---|---|---|---|
| **Upstox** (V3 REST + V3 websocket) | India candles, quotes, option chain, futures, global indices/indicators | `UPSTOX_ANALYTICS_TOKEN` only (GET-only Analytics Token); `UPSTOX_API_KEY` / `UPSTOX_API_SECRET` optional for client construction | `market_data/`, `market_feed/`, `api/options*.py`, `api/reports_api/`, `api/upstox_token.py` |
| **TradingView scanner** | India and US equity frames, sectors, rotation, index quotes (India) | `TRADINGVIEW_COOKIES` / `TV_COOKIES`; anonymous scans refused | `api/tv/`, `api/market_screen/` |
| **Yahoo Finance / yfinance** | US stocks (when Alpaca is not configured), US futures, US index quotes in Catalyst Radar, global commodity ticker, India sector-index fallback, Nifty 15m report chart fallback | none | `market_data/providers/yahoo.py`, `market_data/futures_data.py`, `api/market_ticker.py`, `api/catalyst_radar/`, `api/sector.py` |
| **Alpaca** | US stocks (only when credentials are configured) | `ALPACA_API_KEY` / `APCA_API_KEY_ID`, `ALPACA_API_SECRET` / `APCA_API_SECRET_KEY`, `ALPACA_FEED` (`iex` default, `sip` opt-in) | `market_data/providers/alpaca.py` |
| **Fyers** | Order-flow feed (default), Index Report chart ticks, option-symbol resolution for order flow | `FYERS_CLIENT_ID`, `FYERS_SECRET_ID`, `FYERS_ACCESS_TOKEN`, `FYERS_PIN` via the broker hub | `api/broker_hub/`, `api/orderflow/`, `api/reports_api/fyers_ws.py` |
| **Upstox Global Instruments file** | Global indices and indicators: names, instrument keys, advertised latency, session fields | `https://assets.upstox.com/market-quote/instruments/exchange/global.json.gz`; local copy `experiments/data/global_instruments.json` | `market_data/global_instruments.py` |
| **Static exchange files** | NSE instrument keys, US index membership | `upstox_trader/config_and_utils/nse_instruments.json`; `api/data/us_index_members.json` | `api/options*.py`, `api/sector.py`, `api/us_index_members.py` |

---

## India market

The equity screener, sector/rotation, market map and ticker surfaces.

| Sub-surface | Provider(s) | Fallback order | Latency / delay honesty | Configured by | Owning module |
|---|---|---|---|---|---|
| Equity snapshot `GET /api/market/snapshot` (India) | TradingView scanner | **No provider fallback.** Disk snapshot is a stale cache (`stale: true`) served on cold start while a refresh runs | `update_mode` (`streaming` vs `delayed_streaming_900`) surfaced in the envelope and UI badge; 5 s live TTL / 60 s closed TTL | TV cookies | `api/market_screen/{router,snapshot,config}.py`, `api/tv/*` |
| Screener dashboard `/api/screener/dashboard` | TradingView frame + Upstox 1 m sparklines | No provider fallback; sparklines are skipped below the Upstox budget reserve (`DASHBOARD_SPARK_BUDGET_RESERVE_PCT`) | Response `as_of` / `cached` / `age_sec`; sparklines are cosmetic and may be empty | TV cookies; Upstox token | `api/screener_api/dashboard.py` |
| Screener scan `/api/screener/scan` | TradingView frame + Upstox price/52W | Per-row price source `upstox` → `tv` when the Upstox 52W range is missing | Row `source` says which price won; the TV frame's `update_mode` still applies | TV cookies; Upstox token | `api/screener_api/screener_scan.py` |
| Sector performance `/api/sector` + history `/api/sector/history` | TradingView for the sector frame; Upstox index candles for correlation/history | Upstox → yfinance per descriptor (history records `sources`; the correlation response has no source field — **TODO**) | `last_updated`; TV `update_mode`; yfinance rows are delayed but not labelled in the correlation payload (**TODO**) | TV cookies; Upstox token | `api/sector.py`, `api/sector_history.py`, `api/market_history.py`, `api/sector_universe.py` |
| Rotation `/api/rotation` | TradingView | No fallback | TV `update_mode`; 60 s frame TTL; benchmark/VIX come from the same scan | TV cookies | `api/rotation.py` |
| Market map `/api/market/connections` | TradingView snapshot + static membership | No provider fallback | Snapshot `as_of` / `stale` in `meta` | TV cookies | `api/market_connections.py`, `chart_patterns/index_members.py`, `api/us_index_members.py` |
| Catalyst Radar | TradingView snapshot + TV index quotes (India) | No provider fallback; warnings `market_source_unavailable`, `index_source_unavailable`, `index_source_partial` | TV `update_mode`; warnings instead of fake rows | TV cookies | `api/catalyst_radar/service.py` |
| Market ticker `GET /api/market-ticker` | Yahoo (Nifty, Bank Nifty, gold, silver, USD/INR, crude) | No fallback; per-item `error` with `source: "yahoo"` | 30 s cache; yfinance is delayed by nature but no delay field is emitted (**TODO**) | none | `api/market_ticker.py` |
| Levels `/api/levels` | Precomputed LevelBook row (DB) | DB snapshot first, live compute second via `market_feed` (Upstox) | Snapshot carries `as_of` / `computed_at`; live path carries the chart's freshness fields | Upstox token; DB | `api/levels_api/service.py`, `market_feed/snapshots.py` |
| Correlation `/api/correlation` | `market_feed` → Upstox | No provider fallback | `meta` dates, `dropped_symbols`, warning when overlap is insufficient; no delay label (**TODO**) | Upstox token | `api/correlation.py` |

---

## India chart

Candles are read through the single `market_feed` gateway; `market_feed` routes
`market="india"` to `UpstoxAdapter`.

| Sub-surface | Provider(s) | Fallback order | Latency / delay honesty | Configured by | Owning module |
|---|---|---|---|---|---|
| Chart preview `GET /api/chart/preview/{symbol}` | Upstox V3 (1 m, history + intraday splice) | **No provider fallback** | Redis 60 s cache; on failure the empty payload carries an `error`; no feed/delay label (**TODO**) | Upstox token | `api/chart.py`, `market_feed/adapters/upstox.py` |
| Pattern chart `GET /api/chart/patterns/symbol/{symbol}/chart` (India) | Upstox V3 via `chart_patterns.candles` → `market_feed` | Disk cache; on timeout a stale disk chart is served with a reason, else an empty payload with `note` | `as_of`, `stale`, `detection_as_of`, `expected_as_of`, `data_source` (`provider`/`cache`); a live tail failure is a `warning`, never a blank chart | Upstox token | `api/chart_patterns.py`, `chart_patterns/candles.py` |
| Paper live prices `GET /api/paper/live/stream` (SSE) | Upstox `MarketDataStreamerV3` (`ltpc`) | No fallback | Structured error events; closed market sends no fabricated ticks; no delay label (**TODO**) | Upstox token | `api/paper/live_stream.py` |
| Provisional live pattern loop (opt-in, default off) | Upstox `MarketDataStreamerV3` (`ltpc`) | No fallback; disabled on SDK/auth failure | Forming bars are flagged provisional; volume is approximate by design | Upstox token; feature flag | `chart_patterns/live_ws.py`, `chart_patterns/live.py` |

Note: the Upstox daily-candle endpoint is documented in code as lagging the
1-minute tape by at least one session, so live-edge `1D` reads backfill missing
completed sessions from the 1-minute tape (`market_data/market_data.py`).

---

## India backtest

Historical reads only; nothing here is a live quote. Candles come from
`chart_patterns.candles` → `market_feed` → Upstox, with the disk cache as the
offline fallback.

| Sub-surface | Provider(s) | Fallback order | Latency / delay honesty | Configured by | Owning module |
|---|---|---|---|---|---|
| Backtest run `POST /api/backtest/run` | Upstox V3 | Provider → cached disk frame / daily resample | Historical window; Redis/in-memory result cache. A cached-frame fallback is **not labelled in the response** (**TODO**) | Upstox token | `api/backtest_routes.py`, `backtest/`, `chart_patterns/candles.py` |
| Walk-forward `POST /api/backtest/walkforward` | Upstox V3 | Same as above | Same as above | Upstox token | `api/backtest_routes.py`, `backtest/walkforward_api.py` |
| Timeframe refresh (chart selectors) | Upstox V3 | Provider → disk-cached timeframe → resample from a smaller cached timeframe | No "as of" label on the chart payload (**TODO**) | Upstox token | `api/backtest_routes.py` |
| Pattern strategies on futures symbols (`MNQ=F`, `NQ=F`) | Yahoo via `market_data.futures_data` | No fallback | Always delayed (`delayed: true`); see [US futures](#us-futures) | none | `backtest/strategies/pattern_trade.py`, `backtest/strategies/trendline_fvg.py` |

---

## India report

The Nifty/Index Report stack. Upstox is the primary source; the one Yahoo path is
an explicit exception for Nifty 15-minute chart candles.

| Sub-surface | Provider(s) | Fallback order | Latency / delay honesty | Configured by | Owning module |
|---|---|---|---|---|---|
| Nifty live report `GET /api/reports/nifty/live` | Upstox option chain (10 s poller frame or REST) + Upstox spot | No chain fallback. Spot: `NIFTY_SPOT_SOURCE=ws` → Upstox WS; `v3` → `v2` REST; `v2` only | `quotes_live` only when `market_state == "open"`; `data_as_of` names the last completed session when closed; `chain_source` (`chain10s`/`rest`); `spot_source`. UI marks STALE after 90 s (`STALE_AFTER_MS`) | Upstox token; `NIFTY_SPOT_SOURCE` | `api/reports_api/nifty.py`, `api/options.py` |
| Nifty report push `/ws/nifty/report` | Upstox spot (`ltpc`) + report recompute | No second Upstox WS; REST spot when `ws` is not configured | `spot_source` logged once per change; heartbeat when no data | Upstox token; `NIFTY_SPOT_SOURCE` | `api/reports_api/nifty_ws.py` |
| Pooled Nifty market-data WS (owned by `nifty_md.py`, consumed by the report) | Upstox `MarketDataStreamerV3` (one shared socket) | No fallback | One socket only (Upstox allows ~2); `ltpc` carries no OI | Upstox token | `api/reports_api/nifty_md.py` |
| Index Report chart ticks `/ws/fyers/ticks` | Fyers via the shared broker hub | No fallback; Fyers must be connected | Status frames (`connecting`/`connected`/`market_closed`/`reconnecting`/`error`); no delay label | Fyers config via broker hub | `api/reports_api/fyers_ws.py` |
| Nifty 15 m report chart candles | Yahoo `^NSEI` | No fallback (returns `[]` on failure) | Explicit exception: "Upstox intraday endpoints return no rows for the NSE index". Delayed, and the chart does not label the source (**TODO**) | none | `api/reports_api/nifty.py` |
| Nifty / SENSEX futures + basis | Upstox V2 instruments search + V3 intraday | No fallback | `term_source` / basis fields; TTL 30 s open / 300 s closed | Upstox token | `api/reports_api/futures_common.py`, `nifty_futures.py`, `sensex_futures.py` |
| Option-chain recorder / 10 s chain / generic options report | Upstox option chain | No fallback | Gaps are journalled (`chain10s/{date}.gaps.jsonl`); `CHAIN10S_ENABLED=0` stops it | Upstox token; `CHAIN10S_*` env | `api/reports_api/options_recorder.py`, `chain10s.py`, `options_report.py` |
| Breadth / movers / close attribution | Upstox quotes and V3 minutes | No fallback | Breadth returns `available: false`; movers returns structured `503`; close attribution carries `source` and `weights_source` | Upstox token | `api/reports_api/breadth.py`, `movers.py`, `close_attribution.py` |

---

## India options

The option chain, underlying metadata, analytics and snapshots. Upstox is the
only market-data provider; Fyers is used only to resolve a contract symbol for
the order-flow feed.

| Sub-surface | Provider(s) | Fallback order | Latency / delay honesty | Configured by | Owning module |
|---|---|---|---|---|---|
| Option chain `/api/options/chain/{underlying}` | Upstox V2 option chain + V3 OHLC | No provider fallback | `quotes_live`, `market_state`, `timestamp`, `data_as_of`, `session_date`; 5 s chain TTL open / 60 s closed; UI LIVE/STALE at 30 s | Upstox token | `api/options.py`, `api/options_underlying.py` |
| Underlying metadata `/api/options/underlying/{symbol}` | Upstox contract listing | No fallback | `quotes_live` only while the F&O session is open; closed chains keep the previous session's LTPs | Upstox token | `api/options_underlying.py` |
| Analytics `/api/options/analytics/{underlying}` | Derived from the chain | No extra upstream call | `quotesLive` mirrors the chain; warnings when not live; browser cache mirrors server TTL | Upstox token | `api/options_analytics.py` |
| Spot `/api/options/spot/{underlying}` | Upstox `v3` OHLC | `ws` is resolved by `nifty_ws` (a direct caller gets REST); `v3` → `v2` (a `404` on v3 is remembered); `v2` only when configured; `401`/`429` are not retried | `source` field (`v3`/`v2`); response is `502` when all sources fail | Upstox token; `NIFTY_SPOT_SOURCE`, `NIFTY_SPOT_V3_UNAVAILABLE_TTL` | `api/options.py` |
| Fyers contract symbol `/api/options/fyers-symbol` | Fyers option chain | No fallback; `404` when not found | Read-only resolution for order-flow subscription, not a price source | Fyers config via broker hub | `api/options.py`, `api/fyers_options.py` |
| Option snapshots / recorder | Upstox chain | No fallback | Snapshots store `quotes_live` and the session date; never restamp a stale chain as fresh | Upstox token; DB | `api/options_snapshots.py`, `api/reports_api/options_recorder.py` |

---

## India orderflow

The recorder consumes a broker websocket through the shared broker hub and writes
a local session file. It never fabricates ticks.

| Sub-surface | Provider(s) | Fallback order | Latency / delay honesty | Configured by | Owning module |
|---|---|---|---|---|---|
| Live order flow recorder | Fyers (default) or Upstox | **No fallback between feeds.** An unsupported/unavailable feed is rejected with a reason; Upstox is accepted when its contract resolves | Status reports `feed`, ticks, last tick; a stale tick triggers reconnect (`ORDERFLOW_STALE_TICK_SEC`, default 90 s). No `latency_seconds` label (**TODO**) | `ORDERFLOW_AUTOSTART_FEED` (default `fyers`), `ORDERFLOW_AUTOSTART_UNDERLYING` (default `NIFTY`), `ORDERFLOW_AUTOSTART_ENABLED`, `ORDERFLOW_STALE_TICK_SEC`; broker credentials via hub | `api/orderflow/recorder.py`, `api/orderflow/auto_start.py`, `api/broker_hub/` |
| Depth levels | Broker-hub adapters: Fyers 5-level, Upstox 5-level, Fyers TBT 50-level (the order-flow recorder itself accepts `fyers`/`upstox`) | No fallback; the hub adapter is selected by `feed` | Depth is whatever the adapter normalizes; price/volume fields are never invented | Broker hub config | `api/broker_hub/adapters/`, `api/orderflow/aggregate.py` |
| Session storage / replay | Local files under `experiments/data/orderflow` | n/a | Session metadata carries the feed; an empty session means the market was closed | none | `api/orderflow/store.py` |

---

## US indices

Index rows now prefer Upstox Global Instruments, with TradingView as the
existing fallback. Index quotes are metadata beside the US equity frame, never
members of it.

| Sub-surface | Provider(s) | Fallback order | Latency / delay honesty | Configured by | Owning module |
|---|---|---|---|---|---|
| US snapshot index rows (`indices` in `GET /api/market/snapshot?universe=us`) | Upstox Global (Dow Jones, S&P 500, US Tech 100, US 30) | **Upstox Global → TradingView** (TVC:DJI / TVC:SPX / TVC:NDX) | Every row carries `source`, `as_of`, `latency_seconds`, `delayed`. Upstox rows are floored at 120 s and `delayed` is always true. TV rows derive latency from `update_mode`; unknown stays `null` + `delayed: true`. 120 s index TTL | Upstox token; TV cookies | `api/market_screen/snapshot.py`, `market_data/global_instruments.py`, `market_data/providers/upstox_global.py` |
| Global index chart (`/api/chart/patterns/symbol/{symbol}/chart`, US path) | Upstox Global | Upstox Global → the configured US provider (`provider_for("usa")`: Alpaca or Yahoo) | Response carries `source`, `feed`, `delay_label`, `as_of`, `latency_seconds` (null on cache hit). **TODO:** the provider has no `candles()` callable yet, so the Upstox path currently falls back to Yahoo | Upstox token; Alpaca/Yahoo config for the fallback | `api/chart_patterns.py`, `market_data/providers/upstox_global.py` |
| Catalyst Radar US indices | Yahoo (`^GSPC`, `^NDX`, `^VIX`) | No fallback (TradingView America returns only VIX for `TVC:*`) | Warnings `index_source_unavailable` / `index_source_partial`; yfinance is delayed but not labelled (**TODO**) | none | `api/catalyst_radar/service.py` |
| US index membership (S&P 500, Nasdaq-100, Dow 30) | Checked-in Wikipedia snapshot | No live fallback | Static file `fetched_at: 2026-12-11`; no freshness badge (**TODO**) | none | `api/us_index_members.py`, `api/data/us_index_members.json` |
| US rotation benchmark | TradingView (`AMEX:SPY`, `CBOE:VIX`) | No fallback | TV `update_mode`; 60 s TTL | TV cookies | `api/rotation.py` |

---

## US stocks

Provider selection happens once in the registry: Alpaca when configured,
otherwise Yahoo. There is no runtime provider failover.

| Sub-surface | Provider(s) | Fallback order | Latency / delay honesty | Configured by | Owning module |
|---|---|---|---|---|---|
| US chart / patterns | Alpaca if configured, else Yahoo | **Selection-time only:** Alpaca → Yahoo when Alpaca credentials are absent. A failing Alpaca does **not** retry on Yahoo | Chart carries `feed`, `delay_label`, `source`, `as_of`, `latency_seconds`. Alpaca IEX is "live (IEX)"; SIP is "15 min delayed (SIP)"; Yahoo is "~1 min (forming)". Errors are distinct `404` no-data / `429` rate-limit / `502` unavailable | Alpaca env vars; `ALPACA_FEED` | `market_data/providers/{registry,alpaca,yahoo}.py`, `api/chart_patterns.py`, `chart_patterns/us_cache.py` |
| US market snapshot `GET /api/market/snapshot?universe=us` | TradingView America | No provider fallback; disk snapshot is a stale cache | `update_mode` per envelope; OTC rows stay `delayed_streaming_900` even with cookies; 5 s live / 60 s closed TTL | TV cookies | `api/market_screen/`, `api/tv/` |
| US sector / correlation | Yahoo ETFs | No fallback | yfinance is delayed; response has no delay field (**TODO**) | none | `api/sector.py`, `api/market_history.py` |
| Catalyst Radar US equity snapshot | TradingView America | No provider fallback | `update_mode`; warnings on failure | TV cookies | `api/catalyst_radar/service.py` |

---

## US futures

Yahoo Finance only, with a local disk cache. Futures are always treated as
delayed.

| Sub-surface | Provider(s) | Fallback order | Latency / delay honesty | Configured by | Owning module |
|---|---|---|---|---|---|
| Futures candles (`fetch_futures_frame`) | Yahoo Finance (yfinance) | No fallback; returns `None` on provider failure or empty result | `source_meta()` / `frame_meta()` emit `{source: "yahoo", as_of, delayed: true}`. Cache TTL is 300 s while the last bar is today's; completed sessions are pinned | none (cache under `experiments/data/futures_cache`) | `market_data/futures_data.py` |
| POC NQ replay `GET /api/poc/nq` | Yahoo `NQ=F` | No fallback | Payload carries `source`, `as_of`, `delayed`; errors include `error` text | none | `api/poc_nq.py` |
| Futures backtests (`MNQ=F`, `NQ=F`) | Yahoo via `futures_data` | No fallback | Always delayed; strategies must not present futures bars as live | none | `backtest/strategies/pattern_trade.py`, `trendline_fvg.py` |

---

## Global indicators

"Global" here means non-Indian indices and indicators (S&P, Dow, US Tech 100,
US 30, GIFT NIFTY, USD/INR, Brent, WTI, ...). Upstox's Global Instruments file is
the name/key directory; the Upstox global provider is the quote/candle reader.

| Sub-surface | Provider(s) | Fallback order | Latency / delay honesty | Configured by | Owning module |
|---|---|---|---|---|---|
| Global instrument directory | Upstox Global Instruments file (`global.json.gz`) | Download → local JSON copy under `experiments/data/global_instruments.json` | Records carry `latency` (e.g. `"20 Seconds"`, `"120 Seconds"`) and session fields; the loader does not interpret them yet (**TODO**). A failed download with no cache returns `[]` and does not latch — callers must treat `[]` as failure, not "no instruments" | none (URL constant) | `market_data/global_instruments.py` |
| Global quotes | Upstox V3 `/market-quote/ltp`, `/market-quote/quotes` | No fallback; typed errors (`auth`, `rate_limit`, `transport`, `no_data`, `error`) | Envelope carries `source: "upstox"`, measured `latency_seconds`, `as_of`. Typed errors instead of an empty envelope | Upstox token | `market_data/providers/upstox_global.py` |
| Global candles | Upstox V3 `/historical-candle/intraday`, `/historical-candle` | No fallback; typed errors | Same envelope (`latency_seconds` is the HTTP round-trip, not the feed delay) | Upstox token | `market_data/providers/upstox_global.py` |
| Global payload cache | Process-local | n/a | Per-read latency window: 120 s index, 20 s indicator, 900 s slow; single-flight; stale-while-error returns the last value with `stale: true`; LRU cap 64; 30 calls/min budget | constants in `market_data/global_cache.py` | `market_data/global_cache.py` |
| Global commodity ticker (gold, silver, crude, USD/INR) | Yahoo | No fallback | `source: "yahoo"` per item, 30 s cache; no delay label (**TODO**) | none | `api/market_ticker.py` |

The declared feed delays matter for the "live" rule: the code treats the Upstox
global index family as ~120 s (never live) and indicators as ~20 s (may be
labelled live only if the actual delay is ≤ 30 s). The measured HTTP
`latency_seconds` alone must never be used to upgrade a delayed feed to live.

---

## Known gaps / TODO

| Gap | Where | Why it matters |
|---|---|---|
| `latency_seconds` has two meanings: declared feed delay (market snapshot index rows) vs measured HTTP time (Upstox global provider) | `api/market_screen/snapshot.py`, `market_data/providers/upstox_global.py` | A small request latency could be mistaken for a live feed. Standardize on e.g. `feed_latency_seconds` vs `request_latency_ms` |
| Global instruments `latency` is a human string (`"20 Seconds"`) and is not parsed | `market_data/global_instruments.py` | Consumers cannot compare it to the 30 s live rule without a parser |
| US index display names (`S&P 500`, ...) must match the file's `name`/`trading_symbol`; the test fixture uses `S&P` | `api/market_screen/snapshot.py` (`US_INDEX_ROWS`), `market_data/global_instruments.py` | A name mismatch silently drops that row to the TradingView fallback |
| Upstox global chart path has no `candles()` callable on the provider yet | `market_data/providers/upstox_global.py`, `api/chart_patterns.py` | Global index charts currently fall back to Yahoo |
| The provider envelope (`{..., quote: {...}}`) is not unwrapped before matching keys | `api/market_screen/snapshot.py` (`_quotes_by_key`) | Upstox rows are dropped and TradingView serves instead, so the preferred source is not actually used |
| US chart `source` is `"yahoo"` for any non-Upstox provider, including Alpaca | `api/chart_patterns.py` | `feed` says `iex`/`sip` but `source` contradicts it |
| India chart preview has no feed/delay label | `api/chart.py` | Cannot tell a cached or delayed frame from a live one |
| Backtest cached-frame fallback is not labelled in the response | `api/backtest_routes.py` | A stale frame can look like a fresh run |
| Nifty 15 m report chart uses Yahoo without a source label | `api/reports_api/nifty.py` | The one India report exception is invisible to the user |
| US futures provider failure returns `None` rather than a typed error | `market_data/futures_data.py` | Callers can render an empty chart without a reason |
| Catalyst Radar US index quotes are Yahoo with no delay label | `api/catalyst_radar/service.py` | Index levels may look live |
| Order-flow feed has no numeric latency label | `api/orderflow/recorder.py` | Broker WS delay is unknown to the UI |
| India order-flow and report websockets depend on broker connections; no unified connection-budget status | `api/orderflow/`, `api/reports_api/`, `api/paper/` | Upstox allows ~2 WS connections; a surface can fail because another holds them |
