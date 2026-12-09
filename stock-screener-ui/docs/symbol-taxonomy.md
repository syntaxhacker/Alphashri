# Symbol taxonomy (Phase 1)

One cached endpoint answers *"where does this symbol belong?"*:

```
GET /api/symbols/{symbol}/taxonomy?market=india
```

`GET /api/symbols/HDFCBANK/taxonomy` returns (abridged):

```json
{
  "symbol": "HDFCBANK",
  "market": "india",
  "exchange": null,
  "name": null,
  "as_of": "2026-12-02T10:30:00+05:30",
  "source": "NIFTY50_WEIGHTS (Tickertape 2026-10-15) | index registry: absent (only NIFTY 50) | themes: data/themes.json + db:Theme unavailable (seed only) | sector/industry: absent (no snapshot) | name/exchange: unavailable (null) | tradability: unavailable (flags omitted)",
  "indices": [
    {"id": "NIFTY50", "name": "NIFTY 50", "weight_pct": 10.73, "as_of": "2026-10-15"}
  ],
  "sector": null,
  "industry": null,
  "themes": [
    {"slug": "private-banks", "name": "Private Banks", "category": "Financial"}
  ],
  "tradability": {"fno": null, "options": null, "index": null},
  "universes": ["NIFTY50"]
}
```

Unknown symbol / unsupported market → **404** with a clear `detail`. A build
that throws an unexpected error → **503** `{"detail":{"code":"taxonomy_unavailable"}}`.

## Honesty contract

- **No per-request network.** The endpoint reads only local files + the local DB.
  The TradingView `sector`/`industry` frame is scanned **once** by an offline
  script, never on the request path.
- **`as_of`** is the IST build time of the cached record. Each `index` carries
  its own membership `as_of` (the source date). **`source`** names every
  contributing source *and* every absent one.
- **Null means "unknown", never a guess.** `sector`/`industry` are `null` when
  the snapshot is missing, `name`/`exchange` are `null` when the instrument DB
  is unavailable, and tradability flags are `null` when the F&O universe is not
  loaded. The endpoint never infers membership it has no record for.
- The record is cached **24 h** (in-process → Redis → disk JSON, all fail-soft)
  with a per-key single-flight lock, keyed by `(market, normalized symbol)`.

## Sources

| Field | Source | as_of |
|---|---|---|
| `indices` NIFTY 50 (+`weight_pct`) | `api/reports_api/movers.py::NIFTY50_WEIGHTS` (Tickertape constituents page, renormalised to 100%) | `2026-10-15` |
| other `indices` | optional `data/index_membership.json` | per-file |
| `themes` | `data/themes.json` seed **merged** with active DB `Theme`/`ThemeConstituent` (`api.sector._load_theme_membership`) | curated (no date) |
| `sector`, `industry` | optional `data/symbol_taxonomy.json` (offline snapshot) | per-file |
| `name`, `exchange` | `api.symbols._load_instruments()` (instruments DB) | live DB |
| `tradability.fno/options` | `api.symbols._fno_underlyings()` (NSE_FO equity underlyings) | instruments file |
| `universes` | derived = sorted index ids the symbol is *listed* in (no inferred supersets) | — |

DB failures are graceful: theme membership falls back to the seed, instrument
info falls back to `null`, and the endpoint still returns 200.

## `data/index_membership.json` (optional registry — schema)

Full machine-readable schema: [`data/index_membership.schema.json`](../data/index_membership.schema.json).

```json
{
  "as_of": "2026-10-15",
  "source": "NSE Indices factsheet (verified constituent lists)",
  "indices": [
    {
      "id": "NIFTY100",
      "name": "NIFTY 100",
      "symbols": ["HDFCBANK", "ICICIBANK"],
      "weights": {"HDFCBANK": 9.8}
    }
  ]
}
```

- `id` — stable uppercase id (`NIFTY100`, `NIFTY200`, `NIFTY500`, `MIDCPNIFTY`,
  `NIFTYNXT50`, …). `name` — display name.
- `symbols` — **verified** bare NSE trading symbols. An empty/absent list is
  ignored; **do not fabricate members**. `weights` is optional (verified
  `weight_pct` by symbol); omit it when weights are unknown.
- `as_of` / `source` may be overridden per index.

**Phase 1 ships no registry file** — NIFTY 100/200/500/MIDCP/NXT50 therefore
report `indices: []` beyond NIFTY 50. Add the file (populated from a dated,
citable source) to enable them; no code change is needed.

## `data/symbol_taxonomy.json` (optional offline snapshot)

Produced by [`scripts/market/build_symbol_taxonomy.py`](../scripts/market/build_symbol_taxonomy.py):

```
.venv/bin/python scripts/market/build_symbol_taxonomy.py
```

```json
{
  "as_of": "2026-12-02T10:30:00+05:30",
  "source": "TradingView scanner (india) — api.rotation shared frame, single scan",
  "symbols": {
    "HDFCBANK": {"sector": "Finance", "industry": "Banks"}
  }
}
```

The script calls the **existing rotation/TradingView frame once**
(`api.rotation._fetch_rotation_frame("india")`) and writes only rows that carry
a non-empty `sector` or `industry`. It never overwrites a good snapshot with an
empty/failed scan. Run it on a schedule or after an index rebalance; the API
only ever reads the resulting file.

**Phase 1 ships no snapshot file** — `sector`/`industry` are therefore `null`
until the script is run once. This keeps sector/industry honest (not guessed).

## Known gaps (Phase 1)

- **NIFTY 100/500 etc.** — no `data/index_membership.json`; only NIFTY 50.
- **Sector/industry** — no `data/symbol_taxonomy.json`; `null` until the build
  script runs.
- **F&O / index flags** — `fno`/`options` are derived best-effort from the
  instruments file (omitted/`null` when that source is unavailable); the
  `index` flag is not derived at all (no index-membership-of-symbol source).
  No dedicated options-metadata source exists yet.
