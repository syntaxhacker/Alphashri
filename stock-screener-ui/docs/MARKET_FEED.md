# MarketFeed — one read gateway for market data

`market_feed` is the only place product code asks for candles or the published
daily snapshot. Consumers name a symbol, timeframe and window; they never
choose Upstox vs TradingView vs Yahoo, build a provider client, or duplicate
the fetch/window/error policy.

```
api/chart.py ─┐
patterns ─────┤
LevelBook ────┼──▶ market_feed ──▶ CandleSource adapter ──▶ provider
52W batch ────┤                     (upstox, later tv/yahoo)
screener ─────┘
```

## Contract

`market_feed/contract.py`

- `CandleRequest(symbol, timeframe, market="india", lookback_bars, from_date,
  to_date, as_of_date, include_partial_today, daily_only, api_client)`
- `CandleBatch(frame, source, as_of, cached, warnings)` — `frame` is the same
  normalized UTC OHLCV frame the chart/pattern engine already consumes.
- `CandleSource` — one method: `candles(request) -> CandleBatch`.
- `Quote` / `QuoteSource` — batch quotes with OHLC, `as_of`, and the one-row
  daily `frame` used by the chart-pattern partial-bar path.
- Errors: `NoDataError`, `AuthError`, `RateLimitError`, `UnsupportedMarket`,
  `QuoteUnavailable`. A missing market never silently falls back to India.

`daily_only=True` keeps a `1D` read on the historical daily endpoint. The
general live-edge `1D` path may splice the 1-minute tape for completed-session
backfill or today's partial bar; batch producers that need exactly one call
per symbol opt out.

## Rules

1. **Adapters own provider translation.** They map client construction,
   endpoint choice, auth/rate-limit errors and provenance. They contain no
   indicator, level or pattern math.
2. **Consumers own analysis.** A chart, detector or batch may compute from the
   returned frame, but must not fetch a provider directly.
3. **No silent fallback.** Unknown market, no data, auth failure and rate limit
   stay distinguishable. `frame()` preserves the legacy `DataFrame | None`
   shape only for no-data; other `MarketFeedError`s propagate.
4. **One cache/fetch.** `chart_patterns.candles.fetch_for_timeframe` keeps its
   existing disk cache/session semantics and now fetches only through
   `market_feed`, so the chart, pattern scan and LevelBook live fallback cannot
   diverge.
5. **Synced data first.** `market_feed.snapshots.load_level_snapshot` reads the
   precomputed daily LevelBook row; `/api/levels` serves it before falling back
   to a live compute.

Current limitation: the legacy Upstox core is fail-soft — it catches provider
HTTP errors and returns `None`, so the adapter reports `NoDataError` for those
cases. `AuthError` / `RateLimitError` are wired and tested for exceptions that
escape (and for future adapters); making the core re-raise a structured error
is a follow-up, not a silent promise.

## Migrated consumers

| Consumer | Path | Notes |
|---|---|---|
| Chart preview `/api/chart/preview` | `feed_frame(symbol, "1m", …)` | same 1-minute frame; payload builder extracted for parity checks |
| Chart patterns, scans, LevelBook live fallback | `chart_patterns.candles.fetch_for_timeframe` → `feed_frame` | one cached fetch |
| Daily LevelBook + 52W batch | `feed_frame(..., "1D", daily_only=True)` | same one-call-per-symbol throughput |
| `/api/levels` precomputed read | `market_feed.snapshots.load_level_snapshot` | API alias kept for compatibility |
| Correlation | `feed_frame("1D" / "1m")` | daily is `daily_only` |
| Options realized-vol closes | `feed_frame("1D", daily_only=True)` | no tape splice |
| Screener 90-day touch history | `feed_frame("1D", daily_only=True)` | |
| Screener 52W top-N LTP | `feed_frame("1m")` | |
| Paper market price helper | `feed_frame("1m")` | |
| Chart-pattern daily partial bars | `market_feed.quotes(symbols)` | one V3 OHLC batch; `Quote.frame` is appended to the daily series |
| Paper 52W levels | `feed_frame("1D", daily_only=True)` | same one-call daily window |

### Deliberately not migrated yet

| Area | Why |
|---|---|
| `api/sector.py`, `api/market_history.py` | index/ETF reads address Upstox **instrument keys**, not trading symbols. The contract needs an instrument-key read (or a symbol→key resolver) before this is a real single source; the raw daily endpoint is also intentionally one decade-capped request. |
| `api/backtest_routes.py` timeframe refresh | the old path asks Upstox for native `hours/4`, `weeks/1`, `months/1`; the unified registry currently resamples `4h` from `1h` and uses daily-derived `1W`/`1M`. Move only after a native-parity check. The backtest client itself is already token-only (`backtest/utils.py`). |
| `api/paper/endpoints.py` replay/history | mixed replay, tape and broker boundaries; it needs its own parity pass rather than a mechanical swap. |
| `api/reports_api/movers.py` quotes | report-specific v2 LTP/change payload; the batch `Quote` contract does not carry those fields yet. |
| `api/market_ticker.py` | global index/commodity tickers via yfinance; a different market/provider surface. |
| Recorder/tape, WebSocket ticks, broker orders, options chain | event-sourced or write paths with different semantics; not candle reads. |
| `scripts/debug_*`, research scripts | not product paths. |

## Parity harness

`scripts/verify_market_feed.py`

```bash
# deterministic, no credentials (CI-safe)
python scripts/verify_market_feed.py --offline

# same provider, fetched twice: legacy vs gateway
python scripts/verify_market_feed.py --live --symbols RELIANCE,TCS \
  --timeframes 1D,1h --json /tmp/parity.json
```

Live mode compares:

1. candle frames — row count, columns, index, NaN masks, per-column deltas;
2. chart payload — `api.chart.build_chart_payload` from both frames;
3. LevelBook — same production `build_level_book` + projection;
4. pattern hits — id/status/direction/confidence/geometry fields.

### Live result (2026-12-02)

5 symbols (`RELIANCE`, `TCS`, `HDFCBANK`, `INFY`, `SBIN`) × 6 timeframes
(`15m`, `1h`, `4h`, `1D`, `1W`, `1M`) plus the chart's `1m` frame:

- **31/31 checks exact** — candles, LevelBook and pattern hits all equal.
- Row counts: `15m` 100, `1h` 28, `4h` 12, `1D` 247, `1W` 53, `1M` 13.
- Chart check: 1,500 one-minute bars, payload equal.
- No failures, no tolerance used.

Raw report: `docs/evidence/market-feed-parity-2026-12-02.json`.

Batch run, same day (500 symbols requested, compute-only):

- **499 ok, 1 no-data skip, 0 failures**, 499 LevelBooks, 0 level-compute failures.
- 52W ranges: **499/499 identical** between the raw-frame and gateway paths.
- LevelBooks: **499/499 identical** after the IST-session fix below.
- Runtime on this box: 38.0s (feed) vs 26.6s (raw frame). Both paths make the
  same one request per symbol; wall time is API-latency-bound and varied by
  run. The adapter itself adds ~0.08ms/symbol.

The parity run caught a real date bug: daily bars are stamped 18:30 UTC (next
IST session), so segment dates built from a UTC frame were one day early.
`build_level_book` now defaults detector dates to the market session
(`Asia/Kolkata` for India); the 499/499 match above is after that fix.

A chart-route comparison also found the old history+intraday concat used a
row-wise `drop_duplicates()`, which removed flat one-minute bars. For RELIANCE
over 3 days it returned 1,088 bars; the gateway returns all 1,125, with every
overlapping OHLCV value identical. Dedupe is now timestamp-only. The 5-day window
recovers 136 bars (3,989 → 4,125). The same comparison caught a second chart
bug: the gateway frame is UTC, but candle labels and ORB buckets are exchange
wall-clock values. The chart now converts to IST before resampling; a live
preview spans `09:15–15:15` with a `09:15–10:00` opening range.

Other live checks with the same token-only environment:

- sector indices: **11/11**, 27 bars each, all `source=upstox`
- sector history: **11/11**, 247 bars each, all `source=upstox`
- correlation: 2×2 matrix, no warning, timestamps in IST (`+05:30`)
- options realized-vol cone: `as_of=2026-12-01`, no warnings
- chart preview: 25 resampled candles, `09:15–15:15` IST, ORB end `10:00`
- paper price helper: 1,349.1
- batch quotes: RELIANCE 1,349.1 / TCS 2,522.3, `as_of=2026-12-02`

Raw report: `docs/evidence/live-data-checks-2026-12-02.json`.

Raw report: `docs/evidence/market-feed-batch-parity-2026-12-02.json`.

Policy:

- Same upstream (`upstox` → `upstox`): **exact**, tolerance `1e-12` only for
  float serialization noise. Any delta is a failure.
- Different upstream: the harness must name both sources; price tolerance is
  `0.01%`, volume differences are reported and never silently accepted.
- A live run can race a newly closed bar. The report keeps both row counts and
  the first/last timestamp; re-run rather than widening the tolerance.

## Adding a provider

```python
from market_feed import register

register(TradingViewAdapter(), market="india")
```

The adapter implements `candles(request)` and returns `CandleBatch` with
`source`, `as_of` and warnings; add `quotes(symbols)` if it can serve them.
Register it only after the parity harness has green results for the supported
timeframes; never let an unknown market reuse another provider.

`market_feed.cache_namespace(market)` returns an empty suffix for the built-in
Upstox source and `src:<name>` for any other adapter. Chart and pattern cache
keys include that suffix, so a fallback cannot serve the other provider's
cached bars.
