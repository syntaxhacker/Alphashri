# Daily all-NSE LevelBook snapshot

The LevelBook contract is now produced once per weekday for every NSE EQ
symbol from the **same** daily bars the 52W EOD job already fetches. There is
no second Upstox pass and no duplicate S/R, pivot, 52W or VWAP math.

## Pipeline

```text
refresh-levels.yml (weekdays 16:30 / 19:00 / 21:00 IST)
  fetch 400 daily bars per NSE EQ symbol
  ├─ build/52w.json (internal 52W intermediate)
  └─ build/levels.jsonl
                    │ package
                    ▼
  levels-YYYY-MM-DD.jsonl.gz   (one LevelBook per symbol)
        + manifests/levels-YYYY-MM-DD.json
                    │
        release-sync watcher (or scripts/import_levels_asset.py --latest)
                    ▼
        stock_level_book (latest snapshot per symbol/timeframe)
                    │
        GET /api/levels/{symbol}?source=auto
```

The asset manifest carries `kind: "levels"`, `as_of`, `symbols`, `sha256` and
`schema_version`. The workflow validates every line, refuses an empty/partial
book, and uploads only the LevelBook payload + manifest. The 52W ranges are
computed and validated as an internal intermediate (`build/52w.json`) and baked
into each LevelBook; the workflow no longer publishes a separate 52W asset. The
import verifies the manifest hash before writing.

## Detector lanes

| Source | What it adds | Input |
|---|---|---|
| `price_action` | Existing S/R zones + touch metadata | daily bars |
| `pivot` | Classic pivots from the completed session HLC | daily bars |
| `week52` | 52W high/low, day age, touch count/recency | existing 52W range entry + bars |
| `session` | PDH / PDL / PDC | completed session HLC |
| `vwap` | Session VWAP on intraday frames; 20-day daily typical-price VWAP on daily bars (explicitly labelled) | bars |
| `trendline` | Existing trendline segments | daily bars |

New lanes are opt-in through detector inputs (`week52`, `session_hlc`,
`vwap_config`), so existing `build_level_book` callers keep their old payloads.
Options lanes (`gex`, `walls`) remain available for F&O underlyings but are not
part of the all-NSE equity batch.

## Touch metadata

Every serialized level carries `touch`:

```json
{"count": 3, "first_as_of": "...", "last_as_of": "...", "bars_since": 2}
```

The chart S/R lane uses its own touch history; 52W/session use a shared
ATR-agnostic 0.2% price/zone scan over the fetched window. `level_key` is the
cross-snapshot identity (it deliberately excludes `as_of`), while `id` remains
the snapshot-scoped id.

## Pattern matrix

The LevelBook response also carries `patterns` for the six matrix timeframes:
`15m`, `1h`, `4h`, `1D`, `1W`, `1M`. It is **read from the existing pattern
scans** (`pattern_compute_jobs` + `pattern_hits`), not recomputed:

```json
"patterns": {
  "15m": {"job_id": "...", "universe": "nifty50",
          "scanned_at": "...", "hits": [{"pattern_id": "...",
          "pattern_name": "...", "direction": "...", "status": "...",
          "confidence": 0.84, "breakout_level": 1480.0, ...}]},
  "1h": {"job_id": null, "universe": null, "scanned_at": null, "hits": []},
  "...": {}
}
```

Each hit is a compact summary (pattern id/name, direction/status, confidence,
levels, dates, bars ago); the full pivots/trendline geometry stays in the
existing chart-patterns detail endpoint. Each timeframe is always present.
The matrix shows, **per universe**, the latest completed scan
**that produced a hit for this symbol**, with `scanned_at`/`universe` exposing
its age; a newer no-hit scan does not erase the last known pattern. The
per-universe hits then merge by pattern identity using the store's
`MAX(id)` dedupe winner, so one universe's latest `finished_at` cannot win a
whole timeframe over another universe's newer copy. When the retained hits
span universes, `job_id`/`universe` are null (no single provenance) and
`scanned_at` is the newest contributing job. An empty
`hits` list means no stored hit exists for that timeframe. The daily batch does
not fetch intraday data, so 15m/1h/4h values appear as the normal chart-pattern
scans run; 1D/1W/1M can be populated by a daily/weekly/monthly scan. The query
is bounded to one latest-hit job per universe per timeframe, so its cost stays
flat as scan history grows.

## API

`GET /api/levels/{symbol}?timeframe=1D&source=auto`

- `auto` (default): stored snapshot, live fallback when no row exists.
- `snapshot`: stored snapshot only; `404` when absent.
- `live`: candle fetch + detector run (the pre-existing behaviour).

The response includes `snapshot: {as_of, computed_at, source, source_hash}` for
stored rows.

## Operations

- Run the LevelBook workflow manually with `limit: 20` for a smoke test; it
  publishes nothing for a partial run.
- Import a local asset:
  `.venv/bin/python scripts/import_levels_asset.py --path levels-YYYY-MM-DD.jsonl.gz --manifest levels-YYYY-MM-DD.json`
  The importer rejects the asset whole unless every row is stamped with the
  manifest session, carries the same `as_of`, and has sane 52W values; rows
  from before the session stamp require `--allow-legacy-session`. `--latest`
  tries the newest complete asset first and falls back to the next older one
  when it is rejected.
- The watcher checks the newest published Levels asset on its normal 15-minute
  poll; it only applies a newer `as_of`.
- `stock_level_book` is a latest-snapshot table. Daily history is not retained
  yet; add a dated history table only when a consumer needs it.

## Measured (2026-12-02, local venv)

- **2,000-symbol live batch:** **80.1s**, **25.3 symbols/s**, 0 level-compute
  failures (1 no-data skip), 24 workers / 0.03s delay. At the same rate the
  2,776-symbol published universe is ~110s; the full 9,941-name instrument
  list is ~6.6 min. Exact runs and the thread sweep are in
  [`LEVELBOOK_PERF_LOG.md`](./LEVELBOOK_PERF_LOG.md).
- The daily workflow uses **24 workers / 0.03s delay**; 32 workers was slower
  (thread contention) and no 429s were seen on the 2,000-symbol sustained run.
- 30 random NSE symbols: 0 invariant failures (required pivot/52W/session/VWAP
  lanes, valid geometry/side/touch, no duplicate ids).
- 25/25 random snapshot round-trip from a 200-book asset; earlier 12/12.
- Stored snapshot read: ~0.8ms; HTTP endpoint ~7.5ms; pattern matrix read
  ~1.3–2.5ms; matrix payload max ~1KB.
- The compute-only batch no longer imports `api` (projection lives in
  `market_levels.projection`); a preflight catches a broken detector stack
  before the full fetch. The 19:00 and 21:00 catch-ups exit immediately when
  today's LevelBook asset is already published.
- The 16:30 primary compares the computed `as_of` with the requested session
  before upload. If Upstox has not finalised today's daily candle yet, the
  attempt skips without publishing and the 19:00/21:00 catch-ups retry, so an
  early run can never overwrite the previous session with stale data.

## Known boundaries

- Daily VWAP is a daily typical-price anchored value, not the chart's intraday
  session line. True session VWAP is available on intraday frames (and can be
  added to the EOD batch from Upstox `atp` later).
- Weekly/monthly frames do not get session/pivot/VWAP lanes by default.
- A 52W touch count is limited to the fetched daily window; the table's
  historical touch rows are not merged into this first snapshot.
- The UI panel that groups these levels is still a separate consumer.
