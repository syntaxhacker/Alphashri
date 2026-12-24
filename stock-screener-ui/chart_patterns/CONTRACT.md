# Chart Patterns — Frozen Build Contract (v1)

Repo root: `/home/mysyntax/Documents/Alphashri/stock-screener-ui`
Feature: **new top-level page "Patterns"** (`/patterns`), algorithmic chart-pattern
detection on **real Upstox V3 candles**. No mocks. Nothing from the existing
screener (`ScreenerPage`/`ScreenerContent`/`columns/*`/screener state) is reused.

> This file is the single source of truth for interfaces shared across parallel
> workstreams. Do not change a contract without updating this file.

---

## 0. Non-negotiables

- **Real data only.** Candles come from the existing Upstox V3 transport:
  `market_data/market_data.py` → `fetch_candles(symbol, tf, from_date, to_date, resample_to=None, api_client=None)` and `get_api_client()`.
  Do **not** fork the broker client.
- **Instruments source:** `../upstox_trader/config_and_utils/nse_instruments.json`
  (relative to repo root → `/home/mysyntax/Documents/Alphashri/upstox_trader/config_and_utils/nse_instruments.json`).
  It is a JSON **list** of objects with keys: `segment`, `name`, `exchange`,
  `isin`, `instrument_type`, `instrument_key`, `lot_size`, `trading_symbol`,
  `security_type`. `segment` values include `NSE_EQ` (~9.7k), `NSE_FO`, `NSE_INDEx`.
  Use this file for the universe (equities = `segment == "NSE_EQ"` and
  `instrument_type == "EQ"`; F&O = `NSE_FO` underlyings). Never hardcode a list.
- **Universes** (`chart_patterns/universes.py`): `all_equity` = `NSE_EQ` rows
  with `instrument_type == "EQ"` only. `all_equity_tradeable` (listed
  immediately after `all_equity`) = `NSE_EQ` rows whose `instrument_type` is
  `"EQ"` or one of `FALLBACK_SERIES = ("BE", "BZ", "SM", "ST", "SZ", "IV",
  "RR", "E1")`; debt series such as `SG`/`N0` are deliberately excluded (not
  in `FALLBACK_SERIES`).
- **Data sources differ by path.** Stored scans and `POST /detect` fetch via
  `chart_patterns/candles.py:fetch_for_timeframe` (disk-cached; underneath it
  the unified `market_data.fetch_candles_for_timeframe`). The live loop is
  the exception: `pattern_live_task` polls the bulk 1-minute snapshot
  `market_data.fetch_ohlc_batch_i1` (limiter-counted per chunk, §5.x) and
  `poll_i1_once` feeds only the closed `prev` bar to the ring store.
- **Git:** agents must NOT run any state-changing git command. `status`, `log`,
  `diff` are the only git allowed. No commit/push/checkout/reset/stash.
- **No `styles={{...}}`**, no hardcoded hex outside `src/ui/palette.ts`, follow
  `UI_RULES.md` / `UI_CHECKLIST.md` / `TABLE_CHECKLIST.md`.
- **Queue is bounded** and every computation has an id + observable state.

---

## 1. Timeframe registry (full ladder: minutes → months)

`chart_patterns/timeframes.py` exposes `TIMEFRAMES: list[TFSpec]` and
`get_timeframe(id) -> TFSpec`. `TFSpec = {id, label, minutes, native, source_tf, max_lookback_days, min_bars}`.

| id | label | minutes | native Upstox unit/interval | source_tf (resample) | max_lookback_days | min_bars |
|----|-------|---------|------------------------------|----------------------|-------------------|----------|
| `1m` | 1m | 1 | minutes/1 | — | 30 | 60 |
| `3m` | 3m | 3 | — | 1m | 30 | 60 |
| `5m` | 5m | 5 | minutes/5 | — | 90 | 60 |
| `10m` | 10m | 10 | minutes/10 | — | 90 | 60 |
| `15m` | 15m | 15 | minutes/15 | — | 90 | 60 |
| `30m` | 30m | 30 | minutes/30 | — | 180 | 60 |
| `1h` | 1h | 60 | hours/1 | — | 365 | 60 |
| `2h` | 2h | 120 | — | 1h | 365 | 60 |
| `3h` | 3h | 180 | — | 1h | 365 | 60 |
| `4h` | 4h | 240 | hours/4 | — | 365 | 60 |
| `1D` | 1D | 1440 | days/1 | — | 730 | 60 |
| `1W` | 1W | 10080 | weeks/1 | — | 1825 | 52 |
| `1M` | 1M | 43200 | months/1 | — | 3650 | 24 |

- `min_bars` = minimum post-warmup bars to attempt detection; below it, symbol is
  counted `skipped` (reason "history needed").
- `fetch_candles` is the adapter; `3m/2h/3h` are produced with `resample_to`.
- **Tiered live detection (live loop only — stored `/scan` and `/detect` are
  not tier-gated).** `chart_patterns/live.py:TIER_TIMEFRAMES`:
  `T0`/`T1`/`T2` = `5m, 15m, 1h, 1D`; `T3` = `15m, 1h, 1D`; `T4` = `1h, 1D`.
- **Live bars are built in memory from closed 1m bars only**, aggregated into
  09:15-IST-anchored bins (`5m`/`15m`/`1h`; `1D` = IST session date at IST
  midnight). A forming intraday (`5m`/`15m`/`1h`) bar is finalised into its
  ring **in the same append that delivers its expected last minute**
  (`bin_start + width − 1min`): a complete bin closes and reports closed that
  same append/cycle, an incomplete one is dropped + counted once there
  (finalising clears the forming bar, so no bin is finalised/dropped twice).
  Bins that never saw that bar are still judged by the next-bin roll fallback
  (a later bar in a newer bin); every forming bin finalises at session end
  (the 15:29 IST bar; `1D` is exempt from boundary finalize and finalises
  only there), and a next session's first bar only re-checks still-forming
  bins as a completeness-bound safety net (it does not rescue a missed
  15:29 bar). `LiveEngine` then detects only if the
  frame has at least the timeframe's `min_bars` **and** its signature
  changed since the last detection for that `(symbol, timeframe)`
  (signature-skip). The signature is three-tier (live sigs are in-memory
  only, in the engine's `_sigs` dict): the inline path lazily resolves
  `scan._source_sig` (SHA1 over tail stats + interior digest of
  close/high/low/volume bytes + detector version, currently
  `SCAN_DETECTOR_VERSION` 7); the executor path under the default wiring
  (no injected `signature_fn`) uses `_sig_from_arrays` (a self-consistent
  SHA1 over the same close/high/low/volume columns plus tail components —
  it need not equal scan's persisted hex signature); and the tail tuple
  `(len, last ts, last close)` (`_frame_signature`) is a fail-open fallback
  only, when the scan signature cannot be resolved or raises. Because the
  inline and executor representations differ, a mid-run inline↔pool switch
  costs at most one extra detection per `(symbol, timeframe)` before the
  stored signature realigns to the new representation. A `None` signature
  never skips detection.
- **Divergence (intentional):** the historical resampler
  (`candles._resample_session_binned`) stub-merges a final bin covering <25%
  of the target width (the 15:15-15:30 `1h` stub) into the previous `1h` bar.
  The live aggregator does **not** stub-merge: that final bin is finalised as
  its own bar at session end. Live-derived TF bars are authoritative for the
  rings (finalising replaces any seeded bar at the same timestamp).

---

## 2. Pattern catalog (v1)

`chart_patterns/detectors/` — each detector is a pure function
`detect(df, ctx) -> list[PatternHit]`. Family ids: `reversal`, `continuation`, `curve_cup`, `candlestick`, `harmonic`.

| pattern_id | name | family | direction | min_bars |
|---|---|---|---|---|
| `falling_wedge` | Falling Wedge | reversal | bullish | 30 |
| `rising_wedge` | Rising Wedge | reversal | bearish | 30 |
| `diamond_bottom` | Diamond Bottom | reversal | bullish | 40 |
| `triple_bottom` | Triple Bottom | reversal | bullish | 40 |
| `double_bottom` | Double Bottom | reversal | bullish | 30 |
| `w_pattern` | W Pattern | reversal | bullish | 40 |
| `inverse_w` | Inverse W | reversal | bearish | 40 |
| `head_shoulders` | Head & Shoulders | reversal | bearish | 40 |
| `inverse_head_shoulders` | Inverse H&S | reversal | bullish | 40 |
| `rounding_bottom` | Rounding Bottom | reversal | bullish | 40 |
| `ascending_channel` | Ascending Channel | continuation | bullish | 30 |
| `descending_channel` | Descending Channel | continuation | bearish | 30 |
| `bull_flag` | Bull Flag | continuation | bullish | 11 |
| `bear_flag` | Bear Flag | continuation | bearish | 11 |
| `pennant` | Pennant | continuation | bullish | 20 |
| `rectangle` | Rectangle (unresolved range) | continuation | neutral | 40 |
| `ascending_triangle` | Ascending Triangle | continuation | bullish | 30 |
| `descending_triangle` | Descending Triangle | continuation | bearish | 30 |
| `curve_bearish` | Curve Pattern (Bearish) | curve_cup | bearish | 40 |
| `cup_handle` | Cup & Handle | curve_cup | bullish | 60 |
| `consolidation` | Consolidation | continuation | neutral | 20 |
| `triple_top` | Triple Top | reversal | bearish | 40 |
| `diamond_top` | Diamond Top | reversal | bearish | 40 |
| `v_bottom` | V Bottom | reversal | bullish | 30 |
| `v_top` | V Top | reversal | bearish | 30 |
| `one_two_three_reversal` | 1-2-3 Reversal | reversal | neutral | 40 |
| `broadening_formation` | Broadening Formation | reversal | neutral | 40 |
| `island_reversal` | Island Reversal | reversal | neutral | 30 |
| `exhaustion_gap` | Exhaustion Gap | reversal | neutral | 30 |
| `symmetric_triangle` | Symmetric Triangle | continuation | neutral | 30 |
| `breakaway_gap` | Breakaway Gap | continuation | neutral | 30 |
| `inverse_cup_handle` | Inverse Cup & Handle | curve_cup | bearish | 60 |
| `hammer` | Hammer | candlestick | bullish | 20 |
| `shooting_star` | Shooting Star | candlestick | bearish | 20 |
| `bullish_engulfing` | Bullish Engulfing | candlestick | bullish | 20 |
| `bearish_engulfing` | Bearish Engulfing | candlestick | bearish | 20 |
| `morning_star` | Morning Star | candlestick | bullish | 20 |
| `evening_star` | Evening Star | candlestick | bearish | 20 |
| `bullish_harami` | Bullish Harami | candlestick | bullish | 20 |
| `bearish_harami` | Bearish Harami | candlestick | bearish | 20 |
| `piercing_line` | Piercing Line | candlestick | bullish | 20 |
| `dark_cloud_cover` | Dark Cloud Cover | candlestick | bearish | 20 |
| `three_white_soldiers` | Three White Soldiers | candlestick | bullish | 20 |
| `black_crows` | Three Black Crows | candlestick | bearish | 20 |
| `abcd` | ABCD | harmonic | neutral | 50 |
| `gartley` | Gartley | harmonic | neutral | 50 |
| `bat` | Bat | harmonic | neutral | 50 |
| `butterfly` | Butterfly | harmonic | neutral | 50 |
| `crab` | Crab | harmonic | neutral | 50 |

`chart_patterns/engine.py`: `detect_patterns(df, timeframe, symbol) -> list[PatternHit]`
applies every detector, dedupes overlapping same-family hits, computes
status/target/stop/rr, sorts by confidence desc.

### New pattern detector descriptions

**Triple Top** (`triple_top`) — Three swing highs at a similar resistance
level, each followed by a pullback, with a neckline through the intervening
lows. Bearish on a close below the neckline; measured move projects the
pattern height from the breakdown.

**Diamond Top** (`diamond_top`) — Price first expands to a widening range then
contracts through lower highs and higher lows, forming an end-on-diamond shape
at a top. Bearish on a breakdown below the lower diamond boundary, with the
widest swing setting the measured target.

**V Bottom** (`v_bottom`) — A steep, near-vertical decline followed by a sharp
symmetrical rally with little sideways time. Bullish once price reclaims the
prior swing structure; the pattern depth sets the measured target.

**V Top** (`v_top`) — A steep rally followed by an equally sharp decline with
minimal consolidation. Bearish once price breaks the V's up-leg structure; the
pattern height projects the downside target.

**1-2-3 Reversal** (`one_two_three_reversal`) — A three-step reversal: first a
trendline break (1), then a failed retest that holds beyond the old structure
(2), then a break of the retest swing (3). The third leg confirms the reversal
in either direction.

**Broadening Formation** (`broadening_formation`) — Swing highs and lows both
expand outward between diverging trendlines, with higher highs and lower lows.
Neutral/volatile reversal pattern; a close beyond either diverging line signals
the direction.

**Island Reversal** (`island_reversal`) — A gap into an isolated cluster of
price action followed later by a gap back out in the opposite direction,
leaving an "island" separate from the surrounding bars. The gap structure
defines the reversal trigger and stop.

**Exhaustion Gap** (`exhaustion_gap`) — A gap in the direction of an extended
move that stalls quickly and fails to make further progress. Neutral until the
gap fills or reverses; a close back through the gap confirms exhaustion.

**Symmetric Triangle** (`symmetric_triangle`) — Converging lower highs and
higher lows between descending resistance and ascending support, showing
compression without a directional bias. Neutral continuation; a breakout in
either direction sets the trade side and measured target.

**Breakaway Gap** (`breakaway_gap`) — A gap away from a well-formed base or
consolidation on expanding volume, leaving a gap that does not fill. Neutral
with the prevailing breakout direction; follow-through confirms continuation.

**Inverse Cup & Handle** (`inverse_cup_handle`) — A rounded top (inverted cup)
followed by a shallow upward handle near the rim. Bearish on a breakdown below
the handle/rim support; the cup depth sets the measured move.

**Hammer** (`hammer`) — A small real body near the top of the range with a long
lower shadow after a downtrend. Bullish when the next bar confirms above the
hammer's high; the lower shadow is the invalidation level.

**Shooting Star** (`shooting_star`) — A small real body near the low of the
range with a long upper shadow after an uptrend. Bearish when the next bar
confirms below the star's low; the upper shadow marks the stop.

**Bullish Engulfing** (`bullish_engulfing`) — A bullish candle whose real body
covers the entire prior bearish candle's body, reversing short-term momentum.
Bullish on a close above the engulfing candle's high.

**Bearish Engulfing** (`bearish_engulfing`) — A bearish candle whose real body
covers the entire prior bullish candle's body. Bearish on a close below the
engulfing candle's low.

**Morning Star** (`morning_star`) — Three candles: a long bearish candle, a
small-bodied gap-down star, then a strong bullish candle closing into the first
candle's body. Bullish reversal confirmed on the third candle's close.

**Evening Star** (`evening_star`) — Three candles: a long bullish candle, a
small-bodied gap-up star, then a strong bearish candle closing into the first
candle's body. Bearish reversal confirmed on the third candle's close.

**Bullish Harami** (`bullish_harami`) — A small bullish candle whose body is
contained inside the prior large bearish candle's body, signaling selling
exhaustion. Bullish on confirmation above the harami high.

**Bearish Harami** (`bearish_harami`) — A small bearish candle whose body is
contained inside the prior large bullish candle's body, signaling buying
exhaustion. Bearish on confirmation below the harami low.

**Piercing Line** (`piercing_line`) — A bullish candle that opens below the
prior bearish candle's low and closes above the midpoint of that candle's
body. Bullish reversal confirmed by the deep close-through.

**Dark Cloud Cover** (`dark_cloud_cover`) — A bearish candle that opens above
the prior bullish candle's high and closes below the midpoint of that candle's
body. Bearish reversal confirmed by the deep close-through.

**Three White Soldiers** (`three_white_soldiers`) — Three consecutive strong
bullish candles with progressively higher closes and small upper shadows,
following a decline. Bullish while price holds above the first soldier's low.

**Three Black Crows** (`black_crows`) — Three consecutive strong bearish
candles with progressively lower closes and small lower shadows, following an
advance. Bearish while price holds below the first crow's high.

**ABCD** (`abcd`) — Four alternating swing points (A-B-C-D) forming a measured
AB=CD harmonic structure, with D completing the pattern. Neutral until the
CD leg reaches its target reversal zone; AB=CD symmetry sets the projection.

**Gartley** (`gartley`) — Five-point X-A-B-C-D harmonic pattern where B retraces
0.618 of XA, C retraces 0.382–0.886 of AB, and D lands at the 0.786 XA
retracement. Neutral until D shows reversal confirmation.

**Bat** (`bat`) — Five-point X-A-B-C-D harmonic pattern with a 0.886 XA
retracement at D and a 0.382–0.5 AB retracement at B. Neutral until D's
reversal zone holds.

**Butterfly** (`butterfly`) — Five-point X-A-B-C-D harmonic pattern whose D
extends beyond X to the 1.272–1.618 XA extension, with B at 0.786 of XA.
Neutral until the reversal zone at D confirms.

**Crab** (`crab`) — Five-point X-A-B-C-D harmonic pattern with the deepest
extension at D (1.618 XA) and a 0.382–0.618 AB retracement at B. Neutral until
D's extreme reversal zone confirms.

### PatternHit (dataclass, `detectors/common.py`)
```python
PatternHit(
  pattern_id: str, pattern_name: str, family: str, direction: str,
  status: str,            # forming | confirmed | failed | marginal
  quality: str,           # textbook | strong | fair | marginal
  confidence: float,      # 0..100
  start_date: str, end_date: str,
  start_price: float, end_price: float,
  breakout_level: float, target: float, stop: float, rr: float,
  bars_ago: int, volume_confirmed: bool,
  trendlines: list[list[dict]],  # [[{"t": iso, "price": float}, ...], ...]
  notes: str,
)
```
### Status / target / stop rules (`detectors/common.py`, recommended & tunable)
- `breakout_level` = pattern neckline / trendline value at last bar.
- `target` = measured move = breakout ± pattern height (widest swing projected).
- `stop` = opposite pattern extreme, but never wider than `k * ATR(14)` (k default 1.5).
- `rr = (target - entry) / (entry - stop)`; reject non-positive.
- `status`: `confirmed` if last close crossed breakout line; `forming` if within
  `PROXIMITY_PCT` (default 2%) of it; `failed` if crossed back after confirmation;
  `marginal` if quality < fair.
- `quality` from pivot touch-count + trendline R² + volume confirmation.
- `volume_confirmed` = end swing volume > `1.2 ×` mean of prior 20 bars.

### Read-time derived fields (lane13 — computed, never stored)

`chart_patterns/store.py:attach_derived_fields` derives the following from the
hit's stored `pivots`/`trendlines` **on read** (the `breakout_score`
precedent): attached in `query_results`/`get_symbol_detail`, refreshed by the
API once candle enrichment attaches `last_close`, and attached identically to
the three distinct "live" hit kinds (do not conflate them): **`/detect`
hits** — `POST /detect` on-demand single-symbol detection on a
`fetch_for_timeframe` frame, unstored, which calls `attach_derived_fields`
directly; **chart-live hits** — `_live_hit_to_dict` hits tagged
`source="live"` computed on a chart/as-of frame; and **live-loop hits** —
`pattern_live_task`/`LiveEngine` hits persisted under a `universe="live"`
job (§3), which acquire the derived fields on the stored read path. They are
**not** detector output, not written to `payload_json`, and need no migration.

- `key_points: [{t, price, label, tone, kind}]` — exact port of the former FE
  `patternKeyPoints` derivation: `head_shoulders`/`inverse_head_shoulders` →
  `LS`/`H`/`RS` (tone `bear`/`bull`) + `N1`/`N2` neckline points (neutral);
  `double_*`/`triple_*` tops/bottoms → `T1..`/`B1..` + `N1..` necklines;
  `cup_handle` → `C`/`R1`/`R2`/`H`; flags/pennant/consolidation/rectangle →
  generic `H1..`/`L1..` (last 2 per side); everything else generic (last 3
  per side). `kind` is `high`/`low` from the source pivot; `tone` is
  `bull`/`bear`/`neutral`. Label *meanings* stay frontend-only
  (KeyPointLegend). `[]` when the hit has no usable pivots. The matrix slim
  payload excludes `key_points` (payload size).
- `trigger_upper` / `trigger_lower` — port of FE `triggerLevels()`: the first
  point of each non-empty trendline is an edge level (upper = highest, lower =
  lowest below the upper); with no trendline prices, fall back to pivot
  extremes (highest non-`low` pivot / lowest non-`high` pivot below the
  upper). `null` when neither exists.
- `pct_to_trigger` — `((last_close - trigger_upper) / trigger_upper * 100)`,
  where `last_close` is the **server enrichment close only**. `null` when no
  enrichment close is available or `trigger_upper` is missing/zero — there is
  deliberately **no `end_price` fallback** (a stale stored price must never
  read as distance to a live trigger). Positive = price above the trigger.
- `display_status` — base hits only (`pattern_id == "consolidation"` or
  `base_days > 0`, the FE `isBaseHit` port) **whose raw `status` is not
  `"failed"`**: `"armed"` (below the trigger, inside the box:
  `>= trigger_lower`, or no lower edge), `"breakout"` (`>=` trigger and
  `<= +5%` above it), `"extended"` (`> +5%` above it), `"invalid"` (below
  `trigger_lower`). `null` for non-base hits, for raw-`failed` hits
  (regardless of geometry — no `armed`/`breakout`/`extended`/`invalid`, so
  the frontend falls back to the raw `FAILED` pill and the setup filter
  never selects a failed setup), and whenever a positive
  `last_close`/`trigger_upper` is unavailable. `pct_to_trigger` is still
  derived for failed hits. The frontend formats label/tone only — it never
  re-derives the value.

---

## 3. Compute queue (bounded, per-job state)

`chart_patterns/jobs.py` — a **bounded** in-process queue + worker pool.

- Env: `PATTERN_SCAN_MAX_QUEUE` (default `8`), `PATTERN_SCAN_MAX_WORKERS` (default `3`).
- Job id: `cpj_<uuid4hex>`. Persisted in DB so jobs survive process restart.
- Job states: `queued | running | completed | failed | cancelled`.
- Each job tracks `{total, done, failed, skipped, queue_position, started_at,
  finished_at, data_through, error}`.
- When the queue is full, `POST /scan` returns HTTP `429` with
  `{detail, queue_size, max_queue}` (never silently drop).
- Live status mirrored to Redis key `pattern_job:{job_id}` (TTL 24h) and read by
  the API; DB row is source of truth.
- One job = one `(universe, timeframe)` computation for the user. Per-symbol
  failures increment `failed`, never abort the job.
- **Single current-session live gate.** `api_server_fastapi._pattern_live_make_hit_sink`
  is the only live-hit eligibility boundary: before buffering, alerts or
  persistence, it drops a hit whose `end_date` is not on the current IST
  session day. Hits without `end_date` retain legacy behavior. The flush
  function `_pattern_live_save_hits_sync` only persists the already-filtered
  buffer; it does not repeat the eligibility filter or delete existing rows.
- **Live-loop bypass (exception to the queue above).** `pattern_live_task`
  does not use `jobs.submit`. It buffers one poll's hits and flushes them
  grouped by timeframe (off the event loop) via
  `api_server_fastapi._pattern_live_save_hits_sync`: `store.save_job` creates/
  reuses the daily job `cpj_live_<YYYYMMDD>_<tf>` (truncated to 40 chars,
  non-alphanumerics in `<tf>` replaced by `_`) with `universe="live"`,
  `status="completed"`, `started_at`/`finished_at` = now, `data_through` =
  max hit `end_date`, and `params={"source": "pattern_live_task", "date":
  <YYYYMMDD>}`. Before insert, re-detections within today's job are
  **replaced, not duplicated (upsert-by-identity)**: identities
  `(symbol, timeframe, pattern_id, start_date)` with a non-empty `start_date`
  are deleted under the daily job via
  `store.delete_hits_by_identity(job_id, identities)`, then
  `store.save_hits_batch([(job_id, hits)])` inserts. Rows missing
  `start_date` **never dedupe** and always insert (`delete_hits_by_identity`
  also skips identities missing symbol/`start_date`); a dedupe failure only
  risks duplicates — it logs `hit dedupe failed tf=…; continuing` and saving
  proceeds regardless. On any DB
  failure the same hits are appended as JSONL to
  `{live_log_dir}/hits-<YYYYMMDD>.jsonl` and `0` is returned — the flush
  never raises into the loop. The live job's `total`/`done` counters are the
  distinct symbols **with hits** flushed today per timeframe (not the
  scanned/poll scope), so `/summary`'s `scanned` for `universe="live"` —
  which reads the latest completed job's `total` — reports that hit-symbol
  count. On shutdown the `finally` sequence is:
  `stop_event.set()` first (an in-flight poll stops appending/dispatching
  between chunks), then a shielded final flush (≤2s), then bounded pool
  shutdown (≤1s, `asyncio.to_thread(pool.shutdown, True,
  cancel_futures=True)` when a pool exists; timeout logs and detaches), then
  seed-task cancel+gather — all within the lifespan's 5s
  `_shutdown_cancel_and_wait` budget (awaited, not bare-cancelled). These are
  **live-loop hits** (§2 terminology),
  not stored-scan hits. `"live"` is **not scannable**: it is absent from
  `universes.list_universes()`/`_valid_universe_ids()`, so
  `POST /scan` with `universe="live"` is `422` unknown universe and
  `universes.get_universe("live")` raises `ValueError`.

---

## 4. DB schema (new table(s) + migration)

`db/models/chart_patterns.py`:

**`pattern_compute_jobs`** (`__tablename__ = "pattern_compute_jobs"`)
```
id            String(40) PK          # cpj_...
universe      String(32)  not null
timeframe     String(8)   not null
status        String(16)  not null   # queued|running|completed|failed|cancelled
total         Integer     default 0
done          Integer     default 0
failed        Integer     default 0
skipped       Integer     default 0
queue_position Integer    nullable
data_through  String(20)  nullable
error         String(500) nullable     # human message; raw exception text stays in logs
requested_by  Integer     nullable     # user_id
params_json   String      nullable     # also mirrors error_code / retryable
created_at    DateTime    server_default now()
started_at    DateTime    nullable
finished_at   DateTime    nullable
```
`error` is short human prose, never raw exception/provider text (that is
logged only). A failure also carries an optional stable snake_case
`error_code` and a `retryable` boolean; `save_job` persists only the fixed
columns plus `params_json`, so both are mirrored there and overlaid back onto
the `JobDTO` on read. `JobDTO` exposes them top-level, e.g.
`{"error": "Market data unavailable. Retry in a moment.",
"error_code": "market_data_unavailable", "retryable": true}`. Scan-provenance
error markers (`hits_flush_error[_code]`, `hits_cleanup_error[_code]`,
`delete_error[_code]`) and tail-refresh warnings
(`TailMerge.error`/`error_code`/`retryable`) follow the same shape.

**`pattern_hits`** (`__tablename__ = "pattern_hits"`)
```
id            Integer PK autoincrement
uuid          String(36) unique
job_id        String(40) index
symbol        String(32) index
name          String(128) nullable
timeframe     String(8)  index
pattern_id    String(48) index
pattern_name  String(96)
family        String(24)
direction     String(12)      # bullish|bearish|neutral
status        String(16)      # forming|confirmed|failed|marginal
quality       String(16)
confidence    Float
start_date    String(20)
end_date      String(20)
start_price   Float
end_price     Float
breakout_level Float
target        Float
stop          Float
rr            Float
bars_ago      Integer
volume_confirmed Boolean
payload_json  Text           # trendlines + notes
created_at    DateTime server_default now()
```
Indexes: `(symbol, timeframe)`, `(job_id, status)`, `(pattern_id)`.

Migration `db/migrations/versions/2026_10_03_1200-cp1a2b3c4d5e_add_chart_patterns.py`
(new `revision`, `down_revision` = current head — find it from the latest
migration's `revision` var, never the filename). Validate with
`python scripts/validate_migrations.py`. Export both models from
`db/models/__init__.py`.

---

## 5. API contract — router `api/chart_patterns.py`, prefix `/api/chart-patterns`

All responses JSON-sanitized via `_sanitize_for_json`. Auth: `Depends(get_current_user)`
except read-only market endpoints may be open (match `/api/chart` precedent).
Registered in `api_server_fastapi.py`, plus two lifespan background tasks:

- **`chart_patterns_bootstrap_task()`** — rehydrates active jobs, then on its
  first run (+5s) and every `PATTERN_SCAN_INTERVAL_SEC` (default `900`),
  during market hours only and only when no job is active, submits a default
  `nifty500` / `1D` scan (`params={"bootstrap": True}`).
- **`pattern_live_task()`** — live loop: first poll +5s, then aligned to the
  next minute boundary +2s (`62 - (now % 60)`; an operator poll interval
  `>62`s wins instead), gated after the sleep by `_pattern_live_poll_allowed()`
  — market open plus a session-end grace window: on trading days polls are
  allowed 15:30–15:38 (through 15:38:59) because the 15:29 `prev` only becomes
  available at 15:30:00 while `is_market_open()` is already false at the
  15:30:02 wake; the stale guard still accepts that `prev` until ~15:39, so
  retrying across the window (denied/overrun first wakes) is safe — extra
  polls are watermark-deduped — and polls stop from 15:39. Seeding is **not**
  grace-gated. It rebuilds
  tiers each poll — watchlist→`T0`, `nse_fo`→`T1`, `nifty500`→`T2`,
  `all_equity`→`T3`, and `all_equity_tradeable` minus `all_equity`→`T4` in
  `tradeable` mode (empty in `core` mode) — spawns a separate looping
  seeding task ordered `T0`→`T4` (by tier, then symbol; skips already-present
  `(symbol, timeframe)` pairs via `RingStore.has`, pacing 0.1s/symbol): an
  initial pass, then a rescan of the current tiers every 60s so failed or
  newly-tiered symbols get seeded on a later pass. Each cycle also refreshes
  one immutable active-pattern snapshot from `store.active_pattern_symbols()`:
  distinct symbols with `forming`/`confirmed` hits created in the trailing
  24 hours (naive UTC `created_at`), newest active hit first, at most 600
  symbols. Older hits and `failed` rows are excluded before grouping, so stale
  history cannot drive priority; DB errors fail soft to normal tier order.
  `_pattern_live_order_symbols()` is the single ordering source for both seed
  and poll: explicit watchlist `T0` by name, then non-T0 active symbols by
  recency across tiers, then the rest by tier/name. Failed seeds remain last.
  The seed task resolves the current snapshot once per pass. A symbol joins
  the shared `seeded_done` set only after all its timeframes were attempted
  (a failed seed call stays unmarked and is retried next pass), and each
  poll's symbol list is intersected with `seeded_done`
  (`_pattern_live_poll_symbols`) — `RingStore.seed` wholesale-replaces a ring,
  so polling before the seed resolves would lose live-finalised bars; early
  polls therefore cover only the progressively growing, priority-ordered
  seeded subset (empty set = poll
  skipped). Rings are seeded via `candles.fetch_for_timeframe`, always with
  `bars=None` so the per-TF `live.SEED_BARS_BY_TF` lookbacks
  (`5m` 375, `15m` 360, `1h` 360, `1D` 300; the fetcher's calendar-day
  lookback under-delivers trading bars, hence >300 for `15m`/`1h`) are
  authoritative. **Seed freshness:** during market hours an intraday
  (`5m`/`15m`/`1h`) cache or fetched frame whose last bar is not from the
  current IST session day is rejected before `RingStore.seed`; a stale cache
  entry is a miss (upstream fetch, or `deferred` in cache-only mode), while a
  same-session cache frame still recovers without upstream. Daily `1D` seeds
  are exempt: they may start from the last completed session during market
  hours, then evolve via live session bars. Outside market hours the
  historical/stale-cache fallback is unchanged. The poll loop itself runs
  `poll_i1_once` over `fetch_ohlc_batch_i1`, logging each cycle's duration (`duration=…s`, with a
  `>50s` warning that the next minute boundary may be missed and dropped —
  no backfill). Detection batches run on a forkserver process pool created
  at startup (`_pattern_live_make_executor`) and owned by `LiveEngine`:
  forkserver, **never
  fork** (repo `chart_patterns.parallel.spawn_context` policy — this
  threaded, session-laden API process must not be forked); if forkserver is
  unavailable, workers <1, or pool creation fails it degrades to sequential
  inline detection (`None`) rather than falling back to fork. A
  `BrokenProcessPool` (workers died, e.g. under memory pressure) is disposed
  with one warning and lazily rebuilt on a later dispatch from the same
  factory, with exponential backoff and a bounded attempt count (inline
  detection until a rebuild succeeds). Workers run
  the `live._worker_init_pdeathsig` initializer when available
  (`PR_SET_PDEATHSIG=SIGTERM`, exiting immediately if the parent already
  died; all failures swallowed). Most `PATTERN_LIVE_*` values are re-read via
  the `pattern_live_*()` accessors in `chart_patterns/config.py` every
  cycle, with startup-captured exceptions (`LOG_DIR`, the detect-workers
  pool size, and WS-provisional registration — changing any needs a restart)
  (defaults as implemented there):
  `PATTERN_LIVE_ENABLED` (default `true`; `0|false|no|off` disables — checked
  at startup and at the top of every iteration **before** the sleep, so a
  flip mid-sleep is only observed after that sleep ends and that iteration
  completes — at most one extra poll cycle, and none if the gate then
  declines it; flipping it mid-cycle lets the in-flight cycle finish, then
  the next loop-top check breaks),
  `PATTERN_LIVE_DETECT_WORKERS` (default `4`; garbage → `4`, negative → `0`;
  `0` = sequential inline, no pool created; positive values clamped at pool
  creation to `chart_patterns.parallel.max_workers()` — if that cap lookup
  fails, the requested `n` is used),
  `PATTERN_LIVE_POLL_INTERVAL_SEC` (default `60`, floored at `5`),
  `PATTERN_LIVE_UNIVERSE` (default `"tradeable"`; only `"core"`/`"tradeable"`
  are honoured, anything else falls back to `"tradeable"`),
  `PATTERN_LIVE_WATCHLIST` (default `""`; comma-separated, upper-cased,
  de-duplicated),
  `PATTERN_LIVE_LOG_DIR` (default `""` →
  `experiments/data/pattern_cache/live`; captured **once** at startup),
  `PATTERN_LIVE_ALERTS` (default **off**; re-read by the alerts sink on each
  flush via `pattern_live_alerts_enabled()`, so flips apply without a
  restart), `PATTERN_LIVE_ALERT_MIN_CONFIDENCE` (default `90`; garbage →
  `90`; re-read per flush), `PATTERN_LIVE_WS_PROVISIONAL` (default **off**;
  the accessor re-reads the env, but the provisional feed is captured **once**
  at startup when registered — flipping it mid-run needs a restart). Seed bars are intentionally **not**
  env-configured: the old uniform `PATTERN_LIVE_SEED_BARS` env/accessor was
  removed (a single 300 under-seeded `15m`/`1h`) — setting it now has no
  effect; `live.SEED_BARS_BY_TF` is authoritative.

| Method | Path | Body / Query | Response |
|---|---|---|---|
| GET | `/timeframes` | — | `{timeframes:[TFSpec]}` |
| GET | `/universes` | — | `{universes:[{id,label,count}], default:"nifty50"}` — ids in registry order: `all_equity`, `all_equity_tradeable`, `nse_fo`, `indices`, `nifty50`, `nifty100`, `nifty200`, `nifty500`, `banknifty`, `sensex` |
| GET | `/patterns` | — | `{families:[{id,label}], patterns:[{pattern_id,name,family,direction,description}]}` |
| POST | `/scan` | `{universe, timeframe, force?}` | `{job_id, status, queue_position, queue_size}` / 429 if full |
| GET | `/jobs` | `?active=1` | `{jobs:[JobDTO]}` |
| GET | `/jobs/{job_id}` | — | `JobDTO` |
| GET | `/results` | `job_id, universe, timeframe, family[], direction[], status[], quality, formed_within_bars, volume_confirmed, min_rr, symbol, limit=100, offset=0` | `{items:[PatternHitDTO], total, summary, data_through}` |
| GET | `/summary` | same filters | `{scanned, patterns, in_view, confirmed, bullish, bearish, data_through}` |
| GET | `/symbol/{symbol}` | `?timeframe` | `{symbol,name,last_close,day_change_pct,history_bars,timeframes:[...],counts:{confirmed,forming},patterns:[PatternHitDTO]}` |
| GET | `/symbol/{symbol}/chart` | `?timeframe&limit` | `{symbol,timeframe,candles:[{t,o,h,l,c,v}],overlays, indicators?, sr_zones?}` |
| GET | `/live/status` | — | `LIVE_STATUS` snapshot (fail-soft `{}` when unavailable; fields in the Rate-limit/live-cache contract below) |

**JobDTO**
```json
{"job_id":"cpj_...","universe":"nifty500","timeframe":"1D","status":"running",
 "total":500,"done":210,"failed":3,"skipped":40,"queue_position":null,
 "started_at":"...","finished_at":null,"data_through":"2026-09-30","error":null}
```

**PatternHitDTO**
```json
{"id":123,"symbol":"IRCON","name":"IRCON International Ltd.","timeframe":"1D",
 "pattern_id":"falling_wedge","pattern_name":"Falling Wedge","family":"reversal",
 "direction":"bullish","status":"confirmed","quality":"strong","confidence":78.4,
 "start_date":"2026-04-26","end_date":"2026-09-26","start_price":129.8,"end_price":112.6,
 "bars_ago":1,"volume_confirmed":true,
 "trendlines":[[{"t":"...","price":...}]],"notes":"...","pivots":[{"t":"...","price":...,"kind":"high"}],
 "breakout_score":49.6,
 "key_points":[{"t":"...","price":129.8,"label":"H1","tone":"bear","kind":"high"}],
 "trigger_upper":129.8,"trigger_lower":112.6,"pct_to_trigger":-3.24,"display_status":null}
```

Derived-field & risk-strip policy (lane13):

- `key_points`, `trigger_upper`, `trigger_lower`, `pct_to_trigger`,
  `display_status` are the read-time derived fields of §2 — present on stored,
  `/detect`, chart-live (`source="live"`) and live-loop hits alike (§2
  terminology; live-loop hits get them on the stored read path once
  persisted). The matrix slim payload **includes** the four
  trigger scalars (`trigger_upper`/`trigger_lower`/`pct_to_trigger`/
  `display_status`, which the frontend's distance sort and display-status
  filtering read) but excludes `key_points` (payload size, by its key
  whitelist). `pct_to_trigger`/`display_status` are `null` until/unless the
  server `last_close` enrichment ran for that hit — in matrix payloads they
  stay `null` (the matrix store path attaches no close) until close splicing
  exists there.
- Stored hits on the `/results` family (`/results`, `/results/stream`,
  `/symbol` patterns, stored chart hits) **strip** `breakout_level`,
  `target`, `stop` and `rr` (`_RISK_FIELDS` in `api/chart_patterns.py`): the
  DB keeps those columns for the watch trigger, but risk sizing is the
  trader's job. `breakout_level` stays stripped even though the derived
  trigger geometry above is allowed — trigger levels are geometry (the same
  levels `/watch` exposes), not risk sizing. `breakout_score` (a ranking
  signal, not a level) is retained.

### Causality contract

A hit is a decision made from bars up to its own end, with current-view
annotations layered on top:

- **Frozen at the pattern end.** A hit's geometry (span and prices),
  `breakout_level`, `target`, `stop`, `confidence` and `pivots` MUST be
  identical when the detector is re-run on the prefix `frame[:end_idx + 1]`
  (`end_idx` = the bar of `end_date`). Frame-derived inputs (ATR for stops,
  volume confirmation, decision-time status) are anchored at `end_idx`, never
  at the frame's last bar, so a decided hit does not mutate as later bars
  arrive.
- **Current-view fields may change.** `status`/`display_status` are evaluated
  as of the latest bar (the current view): `display_status` is derived on read
  from the enriched `last_close`, and a later scan may re-report a hit with a
  different `status`. They may legitimately change as new bars arrive and are
  not part of the frozen geometry. `bars_ago` is frame-relative by definition
  (`len(frame) - 1 - end_idx`), so it grows as the frame extends.
- **Pivot confirmation.** Swing pivots use `left=2, right=2`: a pivot at bar
  `p` is only known at `p + 2`, so a hit decided at bar `k` uses only pivots
  confirmed by `k`. Within one scan the trailing window is anchored to the
  frame end, so repeated reads of the same frame do not drift.
- **Known-accepted exception.** The continuation structure scanners
  (ascending/descending channel, rectangle, ascending/descending/symmetric
  triangle, broadening formation) deliberately fit trailing windows anchored
  at the frame's last bar. Their historical spans are as-of-scan annotations,
  not frozen decisions: re-running at `end_idx` can move or drop the span
  (measured: re-anchoring dropped 9 of 11 real cached hits and cost 2-4s per
  detector). This is not lookahead - no detector reads past the frame's last
  bar - but their overlays are snapshots and must not be treated as immutable
  historical decisions.

### Rate-limit / live-cache contract

- **30-min budget** (`upstox_trader/rate_limiter.py`, shared Redis limiter):
  global enforced cap `1600`/30min (80% of the upstream 2000). Per-consumer
  30-min caps: `api` 900, `options` 100, `bot` 400, `orderflow` 200 (sum =
  1600, so the `api` slice cannot be eaten by other consumers); per-minute
  caps are `api` 120, `options` 30, `bot` 300, `orderflow` 50 (sum = global
  500/min). Env overrides: `UPSTOX_RL_GLOBAL_30MIN_CAP`,
  `UPSTOX_RL_CAP30_<CONSUMER>` (upper-cased name, e.g. `UPSTOX_RL_CAP30_API`),
  `UPSTOX_RL_CAP_<CONSUMER>`, and `UPSTOX_RL_CONSUMER`; an unknown consumer
  falls back to the global cap on each window.
- **Budget probes vs acquire.** `remaining_minute_budget()` =
  `min(minute_remaining, 30min_remaining)` (each itself
  `min(global_remaining, consumer_remaining)`), and
  `remaining_30min_budget()` = `min(global_30min_remaining,
  consumer_30min_remaining)`. Both probes are **fail-safe `0`** when Redis is
  unavailable/broken. `acquire()` itself is **fail-open**: no Redis, script
  registration failure, or script exception returns `True` (proceed
  uncounted); only an explicit refusal held to the timeout returns `False`.
  Fail-open is alarmed, not silent: `_warn_fail_open` logs a throttled
  `logger.warning` (at most once per `60`s per process,
  `_FAIL_OPEN_WARN_INTERVAL_SECONDS`; a successful script execution resets
  the throttle so the next outage warns immediately) carrying **only**
  `consumer` + a reason category (`redis_unavailable` / `script_error`) —
  never exception text, tokens, headers or credentialed URLs.
- **Every bulk chunk is counted pre-request.** Both
  `market_data.fetch_ohlc_batch_i1` (I1) and `fetch_ohlc_batch` (`1d`) call
  `_ohlc_chunk_allowed()` — `UpstoxRateLimiter(consumer="api").acquire(timeout=2)`
  — once per chunk of `_OHLC_BATCH_CHUNK = 500` keys before the HTTP call; a
  denied chunk is **skipped**, so its symbols are absent from the result
  (absent ≠ upstream empty, and ≠ "no patterns"). The watch LTP path is the
  same shape: `chart_patterns/watch.py:_ltp_batch` acquires
  (`consumer="api"`, 2s) before each ≤400-key batch and returns `{}` on
  denial, so those symbols fall back to the 1m tape in `live()`. Helper
  import/construction/acquire exceptions fail open (proceed uncounted).
- **I1 finalisation contract.** `fetch_ohlc_batch_i1` returns per symbol
  `{live, prev, last_price}`: `live` is the **forming** current minute
  (`live_ohlc`), `prev` is the **authoritative closed** 1m bar (`prev_ohlc`,
  `None` when absent/invalid). `poll_i1_once` appends **only `prev`** to the
  rings. Watermark semantics (`seen_prev_ts`, per symbol): a `None` prev or
  `prev.ts <= watermark` is skipped (dedupe); `prev.ts` more than 1 minute
  past the watermark counts **one gap** but the bar is still appended; a
  per-symbol engine failure leaves the watermark untouched so the bar is
  retried next tick, and a fetch exception yields `errors == 1` with all
  counters zero **except** `stopped`, which is set from the stop event.
  `poll_i1_once` stats keys: `polled` (symbols requested this tick),
  `appended` (`prev` bars appended, watermark advanced), `gaps` (`prev`
  >1min past watermark — still appended), `detections` (hit dicts returned),
  `errors` (fetch failure =1; per-symbol unreadable-ts/engine failures
  increment), `stale` (`prev` skipped **without** watermark advance: not
  today's IST session, before today's 09:15 open, >2min future, or >10min
  old), `executor_fallback_batches` (executor batches fallen back to inline
  detection, one per failed batch), `stopped` (stop event observed — partial
  cycle; unappended symbols' watermarks untouched). `RingStore.append_1m`
  independently ignores bars at/before the last stored 1m timestamp.
- **Boundary finalize (same-cycle detection).** `RingStore.append_1m` judges
  an intraday bin **in the append that delivers its expected last minute**
  (`bin_start_bar + width − 1min`; intraday `bin_start_bar` is the bin
  start): complete (first bar at the bin start, no gaps, last bar here) →
  stored + the TF reported closed that same append, so detection runs in the
  same poll cycle; incomplete → dropped + counted once (finalising clears
  the forming bar, so no bin is finalised/dropped twice). `1D` is exempt
  (it finalises only at the 15:29 session-end bar, which also finalises
  every forming bin including the 1h stub); the next-bin roll remains the
  fallback for bins that never saw their last-minute bar, and the next
  session's first bar is only a completeness-bound safety net. **Latency
  (recorded measurement, not a post-fix claim):** pre-fix steady-state 5m
  latency measured **min 63s / median ~126s under load** (detection waited
  for a next-bin bar); post-fix expectation is **~seconds after the bin
  close + the poll/detect cycle** — no post-fix measured numbers are claimed.
- **Live status registry.** `chart_patterns.live.LIVE_STATUS` is the
  process-global in-memory snapshot (lock-guarded; a restart resets it to
  defaults), written after each poll by `record_poll_stats(stats,
  seeded_done_count, total_symbols, pool_workers, enabled=True)` (wiring:
  `_pattern_live_record_status`, best-effort) and read via
  `live_status_snapshot()` (a copy; `detections_per_min` is re-pruned on
  read over the trailing 300s window). Fields: `enabled`, `last_poll_at`,
  `last_poll_duration_s`, `seeded_symbols`, `total_symbols`,
  `appended_last`, `detections_last`, `detections_per_min`, `gaps_total`,
  `stale_total`, `executor_fallback_total`, `pool_workers`, `updated_at`
  (`gaps`/`stale`/`executor_fallback` accumulate; `appended`/`detections`
  are per-last-poll). `GET /live/status` returns the sanitized snapshot,
  fail-soft `{}` on any exception. Frontend (`UniverseBar`): in Live scope
  only, `fetchLiveStatus()` polls every **60s** and renders
  `patterns-live-status` (`Live loop: poll … · seeded …/… · … det/min`);
  any failure/null clears the signal and the badge hides (fail-soft).
- **Live alerts (opt-in, default off).** Driven from the poll loop via
  `_pattern_live_maybe_alert(alert_hits, log_dir)` on the **pre-flush
  snapshot**, after the flush (the shutdown finally-flush never alerts).
  Gates, all required: `PATTERN_LIVE_ALERTS` on
  (`pattern_live_alerts_enabled()`, fallback off), hit `status` is
  `confirmed` (case-insensitive), symbol in the operator watchlist
  (`PATTERN_LIVE_WATCHLIST`; empty watchlist → no alerts), and
  `confidence >= PATTERN_LIVE_ALERT_MIN_CONFIDENCE` (default `90`).
  Deduped per IST day by `_PATTERN_LIVE_ALERT_SEEN` on `(date, symbol,
  timeframe, pattern_id, direction, start_date)` — added **before send**
  (the sink re-emits a hit on every TF close); stale-day keys are pruned.
  Every alert that fires **always** appends to
  `{live_log_dir}/alerts-<YYYYMMDD>.jsonl` regardless of Telegram
  availability, and Telegram delivery is best-effort fire-and-forget via
  `_pattern_live_send_telegram` → `trading.telegram_notifier.send_alert`
  (never raises into the loop; gated by that module's `_is_available()`).
  Telegram env names only: `TELEGRAM_ENABLED` / `TELEGRAM_BOT_TOKEN` /
  `TELEGRAM_CHAT_ID` (via root `config.TELEGRAM_CONFIG`, captured at
  import — **set before process start**).
- **EOD outcomes + digest (once/day after 15:31).** Checked each loop cycle
  **before** the poll gate by `_pattern_live_maybe_run_eod_outcomes`
  (`state["last_date"]` is set only on a completed digest; a missing grader
  or a failed pass retries next cycle, bounded to that IST day). The sync
  pass (`_pattern_live_run_eod_outcomes_sync`, via `asyncio.to_thread`)
  loads raw rows via `store.query_live_hit_rows()` **without** identity
  dedupe, keeps today's rows, and groups by identity `(symbol, timeframe,
  pattern_id, start_date)`: **entry levels from the latest row** per
  identity (max `(created_at, id)`), **grading anchor = first-seen
  `min(created_at)`**. Bars after the anchor come first from the in-memory
  `RingStore` 1m frame; symbols with no ring bars fall back to a full-day
  1m fetch (`market_data.fetch_candles(symbol, 1, today, today)`,
  limiter-counted on that path, fail-soft `[]`). Grading is the pure
  `live.grade_hit_outcome(latest_row, bars)`: `target_hit` / `stop_hit`
  (both levels in one bar → conservative `stop_hit`) / `neither` /
  `unknown`, with level defects classified **before** racing bars —
  `missing_levels` (missing/non-positive entry/target/stop) and
  `invalid_levels` (wrong-side target/stop vs entry) are **distinct
  buckets, never folded into `ungraded`**. Outcomes (`outcome`,
  `outcome_at`, `mfe_pct`, `mae_pct`, `bars_after_count`) merge into the
  **latest row's** `payload_json` via `store.update_hit_payloads` (existing
  payload keys preserved). Digest written to
  `{live_log_dir}/digest-<YYYYMMDD>.json`: `date`, `total_hits` (identities
  graded), `distinct_symbols`, `by_pattern`, `by_outcome`, `top_confirmed`
  (top 10 `confirmed` by confidence desc: `symbol`, `tf`, `pattern`,
  `confidence`, `outcome`).
- **WS provisional (opt-in, default off).** `PATTERN_LIVE_WS_PROVISIONAL`
  (see env list) gates `chart_patterns/live_ws.py`: `live_ws_factory` is a
  **process-wide singleton** (at most one engine + one
  `MarketDataStreamerV3(mode="ltpc")` streamer — Upstox allows 2
  connections/user, so one long-lived connection, never per-viewer).
  Server wiring `_pattern_live_start_ws(tiers, store, hit_sink)` is
  lazy-defensive (disabled/unavailable → `None`, the loop continues; the
  handle is stopped in the shutdown `finally`). `ProvisionalEngine`
  (5m only, tiers allowing `5m`) folds LTPC ticks into a forming 5m bar
  and, at most once per IST minute per symbol, runs detection on closed
  5m bars + the forming bar, flags hits **`provisional=True`**, and emits
  them via the same `hit_sink` buffer → daily-job flush; the flag is
  **persisted in `payload_json`** (`store._add_hit_rows`:
  `"provisional": bool(hit.get("provisional"))`, `False` for closed-bar
  hits). Identities that vanish **while their 5m bin is still forming**
  are retraction candidates (`sink_retract` when wired; identities from a
  closed bin age out as closed-bar detection supersedes — current server
  wiring passes only `sink=hit_sink`). **LTPC volume caveat:** `ltq` is
  last-trade quantity, not a volume delta — summing it can double-count
  repeated updates and miss fills, so provisional volume is approximate
  and must not be trusted for volume-confirmation logic the way closed
  official bars are. The frontend chip is present at edit time:
  `PatternHitDTO.provisional?` (`src/types/chartPatterns.ts`) and
  `PatternCard` renders a `PROVISIONAL` chip
  (`patterns-card-provisional-<symbol>`) only when
  `hit.provisional === true`.
- **Live source of truth is memory, not the disk candle cache.**
  `RingStore` holds fixed capacities (400×`1m`, 300 per TF per symbol) as
  columnar numpy structured-array rings (`_ColumnRing`/`_RING_DTYPE`:
  epoch-ns ts + OHLCV float64 = 48B/bar vs ~575B for a dict row — ~170MB vs
  ~2.8GB at full 3,637-symbol coverage); detection frames come from the rings. The rings are seeded through
  `candles.fetch_for_timeframe` (which is disk-candle-cache aware) by the
  looping seed task with periodic rescans (§5), with polls gated on
  `seeded_done`, and then evolve purely from closed `prev` bars. Append logs are JSONL only:
  `bars-<YYYYMMDD>.jsonl` per accepted closed 1m bar (`RingStore.log_dir`),
  and `hits-<YYYYMMDD>.jsonl` solely as the DB-failure fallback for hits.

### Chart extras (optional, backend-owned)

`GET /symbol/{symbol}/chart` may additionally carry `indicators` and
`sr_zones`. Both are computed by the backend from the **exact returned candle
window** (after any cache lookup), so clients must render them as-is and never
re-derive a value. The fields are optional and backward-compatible; empty/error
branches return `indicators: null` and `sr_zones: []`.

```json
{"indicators": {
   "aligned": "candles",
   "timeframe": "1D",
   "session": "Asia/Kolkata",
   "partial_last": false,
   "series": [
     {"id": "sma20|sma50|sma200|bbUpper|bbMiddle|bbLower|vwap", "values": [12.3, null]}
   ],
   "crosses": [{"t": "<candle t>", "kind": "golden|death"}]
 },
 "sr_zones": [
   {"kind": "support|resistance|sr", "top": 123.4, "bottom": 120.1,
    "start_date": "2026-01-05", "end_date": "2026-03-20",
    "start_time": "2026-01-05T09:15:00+05:30",
    "end_time": "2026-03-20T14:45:00+05:30",
    "touches": 3, "score": 1234.5}
 ]}
```

Indicator rules:
- Every `values` array has **exactly** `candles.length` entries; warm-up or
  invalid windows are `null` (never `NaN`/`Infinity`).
- SMA 20/50/200 on close; Bollinger 20,2 with population sigma (`ddof=0`).
- Golden/death crosses use SMA50 vs SMA200 with
  `eps = 1e-9 * max(1, |fast|, |slow|)`, start at index 200, and a cross on the
  trailing `is_partial` bar is suppressed.
- `vwap` exists only for intraday timeframes (`1m`–`4h`); it resets on the
  exchange-local session (`Asia/Kolkata` for India, `America/New_York` for US)
  and is omitted for `1D`/`1W`/`1M`.

S/R rules: max 4 zones, computed from at most the last 400 bars, confirmed
pivots only (no lookahead), never extended right of the last candle. Zones
require >=2 touches, break after two closes beyond `0.5*ATR`, go stale after
120 untouched bars, and overlap-merge into `sr` with summed touches. Intraday
frames (`1m`–`4h`) additionally carry optional `start_time`/`end_time` ISO
timestamps for the exact first/last touch bars; `start_date`/`end_date` remain
present for every timeframe, and clients should prefer the timestamps when
both are supplied.

---

## 6. Frontend contract

### Route / nav
- `src/App.tsx`: add lazy route `<Route path="/patterns" element={<PatternsContainer />} />`.
- `src/components/layout/NavbarNested.tsx`: add `{ label: "Patterns", icon: IconChartCandle, link: "/patterns" }`.

### Files & ownership
- `src/types/chartPatterns.ts` — all DTO types (mirror §5 exactly).
- `src/api/chartPatterns.ts` — typed fns using `fetchWithAuth` + `API_URL`.
- `src/state/chartPatterns.ts` — `createSubscriber` store (net-new).
- `src/hooks/useChartPatterns.ts` — `useStoreSubscription` hook.
- `src/pages/patterns/PatternsContainer.tsx` + `PatternsPage.tsx`.
- `src/components/patterns/*` — all presentational components (new).

### Hook return shape (frozen)
```ts
useChartPatterns() -> {
  timeframes: TFSpec[]; universes: Universe[]; patterns: PatternDef[];
  timeframe: string; setTimeframe(v:string):void;
  universe: string; setUniverse(v:string):void;
  filters: PatternFilters; setFilter(k,v):void; resetFilters():void;
  job: JobDTO | null; scanning: boolean; queuePosition: number | null;
  summary: PatternSummary | null;
  results: PatternHitDTO[]; total: number;
  selectedSymbol: string | null; setSelectedSymbol(s:string|null):void;
  detail: SymbolDetail | null; detailChart: ChartPayload | null;
  loading: boolean; error: string | null; apiError?: ApiError | null;
  scan(): void; refresh(): void; loadSymbol(s:string): void;
}
```
`error` is always human prose, never a raw exception or a code. Failures also
carry an optional stable snake_case `error_code` and `retryable` boolean:
`JobDTO` exposes them top-level (mirrored through `params_json`), scan
provenance uses `*_error` + `*_error_code`, and tail-refresh warnings use
`error`/`error_code`/`retryable`. The frontend surfaces the typed detail as
`apiError` (`{code, message, hint, retryable}`) and uses the code only to pick
a hint/action, never as the displayed message.

### Required data-testids (visual/E2E contract — must exist)
`patterns-page`, `patterns-universe-bar`, `patterns-universe-<id>`,
`patterns-scan-again`, `patterns-job-status`, `patterns-stats`,
`patterns-stat-<key>` (keys: `scanned|confirmed|bull_bear|data_through|last_scan`; `patterns`/`in_view` are deliberately absent because the active surface's Showing/TF headers own row counts; `patterns-stat-meta` wraps the two freshness values, and `patterns-stat-bullish`/`patterns-stat-bearish` exist when the counters are filterable),
`patterns-timeframe-select`, `patterns-filter-rail`,
`patterns-card`, `patterns-card-<symbol>-<pattern_id>`,
`patterns-card-provisional-<symbol>` (only when `hit.provisional === true`),
`patterns-live-status` (Live scope only; hidden when status is unavailable),
`patterns-detail-pane`, `patterns-detail-chart`, `patterns-empty`, `patterns-loading`.

### UI rules
- Use `@/ui` components; `ToolbarRow` for control rows; `SimpleGrid` for the card
  grid; palette tokens only; 8pt grid; one border per section; no nested cards.
- TF selector is server-driven from `/timeframes`.
- 3-column desktop layout: filter rail | card grid | detail pane; detail pane
  collapses below `lg`.

---

## 7. Verification (definition of done)

- Backend: detector unit tests on synthetic geometries; engine edge cases; API
  tests with `test_engine`; migration validation.
- `scripts/verify_chart_patterns.py --symbols "RELIANCE,TCS,..." --timeframes all`
  runs the engine on **real** V3 candles for every pattern × every TF and writes
  a report flagging patterns that never fire (possible detector bug).
- Frontend: vitest component/state/API tests; Playwright spec
  `e2e/patterns.spec.ts` (open `/patterns`, see cards, switch TF, filter, open
  detail).
- Visual: the implementer captures chrome-devtools screenshots per TF and per selected
  pattern on the final build. The main agent verifies and approves through the
  independent gate ([`UI_RULES.md` §7](../UI_RULES.md#7-visual-review-gate-independent-verifier--approver))
  and is the **sole git actor**; implementers never commit, push or open PRs.
- Targeted backend tests for universes / live loop / bulk-I1 / rate limiter:
  `tests/test_chart_patterns_universes.py`,
  `tests/test_chart_patterns_universes_live.py`,
  `tests/test_chart_patterns_universes_fallback.py`,
  `tests/test_chart_patterns_config.py`,
  `tests/test_chart_patterns_live.py`, `tests/test_chart_patterns_live_edge.py`,
  `tests/test_pattern_live_task.py`, `tests/test_market_data_i1.py`,
  `tests/test_chart_patterns_ohlc_batch.py`, `tests/test_rate_limiter_30min.py`,
  `tests/test_watch_ltp_limiter.py`, `tests/test_chart_patterns_watch.py`,
  `tests/test_live_sink_outcomes.py`, `tests/test_live_ws.py`,
  `tests/test_rate_limiter_alarm.py`.
