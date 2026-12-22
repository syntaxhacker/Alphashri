# Refresh runbook — daily LevelBooks and agri mandi prices

Operational guide for the scheduled data refresh. **No Railway and no hosted
backend.** Compute runs on GitHub-hosted Actions; compact daily outputs live in
GitHub Releases; a local sync applies them to SQLite and, when present, Redis.

Paths:

- Workflows: `.github/workflows/refresh-levels.yml`, `.github/workflows/refresh-agri.yml`
- Release tag: `data-YYYY-MM`
- Local agri cache: `reports/agri/agri_prices.db`
- Local sync: `scripts/sync_refresh_assets.py`
- Release-sync watcher: `trading/release_sync_watcher.py`
- Release materializer: `scripts/materialize_agri_release.py`
- Release snapshots: `reports/agri/releases/<data-YYYY-MM>/`
- Ledger table: `agri_ingest_partitions`
- Run log: `refresh_runs.json` (local)

If `gh workflow list` does not show a workflow, the W10 workflow is not merged
on the ref you are dispatching. Do not fall back to Railway; run the local
collector/compute command until the workflow is available.

---

## 1. Preconditions

1. `gh auth status` is healthy and you can read/write releases on the repo.
2. The GitHub `production` environment contains:
   - `DATA_GOV_IN_API_KEY`
   - `UPSTOX_API_KEY`
   - `UPSTOX_API_SECRET`
3. The data.gov.in key is the **rotated** key. The key pasted in chat is
   compromised and must not be used.
4. The local repo has `.venv/` and the cache at `reports/agri/agri_prices.db`.
5. Only one refresh runs at a time. Both workflows use concurrency groups with
   `cancel-in-progress: false`; do not dispatch overlapping backfills anyway.

Schedules (UTC → IST):

| Job | Cron | IST | Purpose |
|---|---|---|---|
| LevelBooks | `37 16 * * 1-5` (`Asia/Kolkata`) | 16:37 | Primary; after the 16:15 cutoff (+15:45 tape-settle buffer for the splice) |
| LevelBooks catch-up | `7 19 * * 1-5` (`Asia/Kolkata`) | 19:07 | Covers a delayed primary |
| LevelBooks final catch-up | `17 21 * * 1-5` (`Asia/Kolkata`) | 21:17 | Covers a delayed/dropped run |
| LevelBooks watchdog | `17 7`, `47 8`, `7,37 16-21 * * 1-5` (`Asia/Kolkata`) | 07:17, 08:47, 16:07-21:37 every ~30 min | Dispatches LevelBooks when the session asset is missing/unstamped (see §1A) |
| Agri morning | `30 2 * * *` | 08:00 | Collect yesterday's published data |
| Agri evening | `30 14 * * *` | 20:00 | Catch late publication |

LevelBooks compute compares the payload `as_of` with the requested session
before upload. If today's daily candle is not final yet, the attempt skips
without publishing and the later catch-ups retry. The expected session is
derived from the trading calendar's last completed session, not the wall-clock
date, so a post-midnight or holiday catch-up is not skipped. When the official
daily bar for the just-closed session has not landed yet (EOD ingest can lag
overnight), the evening fetch synthesizes that session from the 1-minute tape
instead — tagged `session_source=intraday_agg` in the payload/summary/manifest
— and the next morning's run replaces the same-session asset with the official
daily version.

GitHub caveats: schedules run only on `main` (latest commit there), are
best-effort — delayed for hours or dropped under load, especially at the
top of the hour — and public-repo schedules disable after 60 days without
repository activity. Crons below carry an explicit `Asia/Kolkata` timezone.
Keep assets under ~10 MB/day compressed.

---

## 1A. Schedule watchdog (scheduler-independent trigger)

GitHub's scheduler can silently drop every slot for a workflow. On 2026-12-04
`refresh-levels.yml` stopped receiving scheduled runs while the workflow stayed
enabled, nothing was queued or stuck on concurrency, and other scheduled
workflows in the repo still fired (hours late). Waiting on the scheduler is
therefore not a recovery plan.

`.github/workflows/refresh-levels-watchdog.yml` is the redundant trigger:

- Runs on weekdays at 07:17 and 08:47 IST (morning reconciliation), every
  ~30 minutes 16:07-21:37 IST (evening coverage), and via
  `workflow_dispatch`. All crons carry `timezone: 'Asia/Kolkata'` and avoid
  the top-of-hour peak.
- Each landing slot resolves the expected session (today once the 15:30
  close has passed, otherwise the previous weekday; holidays are not
  modelled — an unnecessary dispatch is a safe no-op) and downloads that
  session's manifest from the `data-YYYY-MM` release. It dispatches
  `refresh-levels.yml` on `main` only when the manifest is missing, carries
  no `session` stamp, or its `session` differs from the expected session —
  and never while a refresh run is already queued/in progress. It never
  trusts run conclusions: a skipped "success" (asset already present)
  previously satisfied the check while the session's data was wrong.
- Dispatch is immediate (not scheduler-bound) and refresh-levels is
  idempotent per session, so redundant dispatches are cheap.

Timing rationale: Upstox serves the **current** trading day from the
Intraday (minute) Candle API; the Historical daily candle only appears after
their EOD ingest, which can land overnight (our 2026-12-07 fetch for Dec-7
data succeeded around 03:00 IST on Dec 8). Evening runs therefore splice the
just-closed session from the minute tape when the official bar is still
missing (see §1), and the watchdog's morning slots re-dispatch until the
official-daily version of that session is published. Success of a run is
never the criterion — the stamped session asset is.

Disable it with the repository variable `REFRESH_LEVELS_WATCHDOG_ENABLED`
(unset = enabled). Any of `0`, `false`, `no`, `off` disables it:

```bash
gh variable set REFRESH_LEVELS_WATCHDOG_ENABLED --body 0   # disable
gh variable delete REFRESH_LEVELS_WATCHDOG_ENABLED         # re-enable
```

Check it:

```bash
gh run list --workflow=refresh-levels-watchdog.yml --limit 5
gh run view <run-id> --log | grep 'Watchdog decision'
gh run list --workflow=refresh-levels.yml --limit 5
```

---

## 2. Dispatch daily LevelBooks

```bash
gh workflow run refresh-levels.yml \
  --ref main \
  -f to_date=2026-11-21 \
  -f limit=0 \
  -f dry_run=false

gh run list --workflow=refresh-levels.yml --limit 3
gh run watch <run-id>
```

- `to_date` — optional ISO date; omit for the latest completed session.
- `limit` — `0` means the full universe; use `25` for a smoke test.
- `dry_run=true` computes and validates without uploading a release asset.

Smoke first when changing the script or throttling:

```bash
gh workflow run refresh-levels.yml --ref main -f limit=25 -f dry_run=true
```

The job writes one dated gzipped JSONL payload (`levels-YYYY-MM-DD.jsonl.gz`)
and its manifest (`levels-YYYY-MM-DD.json`) only (`--no-db --no-redis`). The
52W ranges (`build/52w.json`) are an internal intermediate used to build and
validate the LevelBooks; no separate 52W asset is published. The job must not
import the FastAPI app or touch a DB/Redis. A catch-up run with no missing
symbols exits 0 and uploads nothing.

Local equivalent (compute-only, still allowed):

```bash
.venv/bin/python scripts/compute_52w_ranges_upstox.py \
  --output-json reports/52w/2026-11-21.json.gz \
  --levels-output reports/levels/2026-11-21.jsonl \
  --no-db --no-redis --max-symbols 25
```

---

## 3. Dispatch agri

Morning/evening normal run (collect D-1):

```bash
gh workflow run refresh-agri.yml --ref main -f dry_run=false
```

Explicit date (`DD/MM/YYYY`):

```bash
gh workflow run refresh-agri.yml \
  --ref main \
  -f date=21/11/2026 \
  -f dry_run=false
```

Backfill range (`YYYY-MM-DD`):

```bash
gh workflow run refresh-agri.yml \
  --ref main \
  -f from_date=2026-06-01 \
  -f to_date=2026-06-07 \
  -f dry_run=false
```

`dry_run=true` probes the API total and validates the page/row counts without
uploading an asset. The workflow must:

1. Resolve D-1 in `Asia/Kolkata`, never host-local “today”.
2. Probe `limit=1&filters[Arrival_Date]=target` and read `total` +
   `updated_date`.
3. Fetch the **whole date** with no commodity filter, paging
   `limit=1000&offset=...` until `offset + count >= total`.
4. Normalize every raw commodity spelling through the registry/alias table.
5. Union + dedupe by the natural key; never stop at the first alias.
6. Mark `partial` when `rows_seen != total`, and never advance the date.
7. Write `agri/YYYY-MM-DD.jsonl.gz` + `manifests/agri-YYYY-MM-DD.json` and
   upload them to `data-YYYY-MM`.

The live day had **15,843 rows** at the API, not 3,942. A whole-date pull is
~16–23 pages; per-alias first-match pulls would explode to ~15,000 requests.

---

## 4. Backfill a date range

As of 2026-11-23, GitHub releases cover **2025-10-27 → 2026-11-21 (388 daily
assets)**; the old `2026-06-01 → 2026-11-21` hole is closed. Keep this recipe
for a future hole. Dispatch in chunks of at most 31 days, newest-first for
freshness, and verify each release asset before starting the next chunk. The
workflow file must exist on the default branch before `gh workflow run` can
dispatch it (this repository's copy lives on `develop` until released).

```bash
for range in \
  2026-11-15:2026-11-21 \
  2026-11-08:2026-11-14 \
  2026-11-01:2026-11-07 \
  2026-10-25:2026-10-31 \
  2026-10-18:2026-10-24 \
  2026-10-11:2026-10-17 \
  2026-10-04:2026-10-10 \
  2026-09-27:2026-10-03 \
  2026-09-20:2026-09-26 \
  2026-09-13:2026-09-19 \
  2026-09-06:2026-09-12 \
  2026-08-30:2026-09-05 \
  2026-08-23:2026-08-29 \
  2026-08-16:2026-08-22 \
  2026-08-09:2026-08-15 \
  2026-08-02:2026-08-08 \
  2026-07-26:2026-08-01 \
  2026-07-19:2026-07-25 \
  2026-07-12:2026-07-18 \
  2026-07-05:2026-07-11 \
  2026-06-28:2026-07-04 \
  2026-06-21:2026-06-27 \
  2026-06-14:2026-06-20 \
  2026-06-07:2026-06-13 \
  2026-06-01:2026-06-06
do
  from=${range%%:*}
  to=${range##*:}
  gh workflow run refresh-agri.yml --ref main -f from_date="$from" -f to_date="$to"
  gh run watch
  gh release download data-${to:0:7} -p "manifests/agri-$to.json" -O - | jq .
done
```

A whole-date pull is roughly 16–23 pages/day, so the full gap is about
3,000–4,000 requests. Chunk across days to stay under the personal-key quota and
the 6-hour job limit. Skip only partitions with `status='complete'`; re-fetch
`partial` and `failed`.

After the backfill, ensure the 1W/1M/6M anchors exist before relying on changes.
The newest-first order makes the screen useful before the older weeks finish.

---

## 5. Rotate keys

Rotate the exposed data.gov.in key, then the Upstox credentials if they were
shared. Never print a key; never run with `set -x`.

```bash
# Reads the value from stdin; do not put the key in shell history or a log.
gh secret set DATA_GOV_IN_API_KEY --env production

gh secret set UPSTOX_API_KEY --env production
gh secret set UPSTOX_API_SECRET --env production

# Names only, never values.
gh secret list --env production
```

Steps:

1. Create the replacement key in the data.gov.in account.
2. Set the secret in the GitHub `production` environment.
3. Revoke the old key at the provider.
4. Run one agri `dry_run=true` dispatch and confirm it can read the API.
5. Check recent Actions logs for accidental key output; if found, rotate again
   and remove the log artifact.
6. Local `.env` / `.env.dev` may keep `DATA_GOV_IN_API_KEY` for the collector;
   it is never committed.

Secrets are only consumed by the runner; the local sync does not need an API key
because it downloads release assets over GitHub auth.

---

## 6. Inspect release assets

```bash
gh release list --limit 5
gh release view data-2026-11 --json tagName,assets \
  --jq '.assets[] | "\(.name)  \(.size) bytes"'

gh release download data-2026-11 \
  -p 'manifests/agri-2026-11-21.json' -O -

gh release download data-2026-11 \
  -p 'agri/2026-11-21.jsonl.gz' -D /workspaces/test-rag/.agent-artifacts/<task>/agri-assets

gzip -cd /workspaces/test-rag/.agent-artifacts/<task>/agri-assets/2026-11-21.jsonl.gz | wc -l
gzip -cd /workspaces/test-rag/.agent-artifacts/<task>/agri-assets/2026-11-21.jsonl.gz | head -2 | jq -c .
sha256sum /workspaces/test-rag/.agent-artifacts/<task>/agri-assets/2026-11-21.jsonl.gz
```

Manifest shape:

```json
{
  "kind": "agri",
  "as_of": "2026-11-21",
  "rows": 3942,
  "commodities": 22,
  "source": "data.gov.in/35985678-...",
  "arrivals_present": false,
  "status": "partial",
  "sha256": "...",
  "created_at": "2026-11-21T20:30:00+05:30"
}
```

Checks:

- `rows` matches the gzip line count (JSONL) or the array length (JSON).
- `sha256` matches `sha256sum` of the downloaded asset.
- `status` is `complete`; a `partial` asset is a diagnostic, not a finish line.
- `arrivals_present` is `false` for daily-feed days; do not invent arrivals.
- The asset is the compact delta, not the 360 MB SQLite DB.

Release layout:

```text
tag: data-2026-11
  agri/2026-11-21.jsonl.gz
  agri/2026-11-22.jsonl.gz
  levels-2026-11-22.jsonl.gz
  manifests/agri-2026-11-21.json
  manifests/levels-2026-11-22.json
```

The LevelBook pair is rolling: each successful LevelBook run publishes ONE dated
payload (`levels-YYYY-MM-DD.jsonl.gz`) + its manifest (`levels-YYYY-MM-DD.json`)
to the monthly `data-YYYY-MM` release and deletes earlier LevelBook pairs from
**that** release after the upload is verified. Any leftover legacy 52W assets
(`YYYY-MM-DD.json.gz` / `52w-YYYY-MM-DD.json`) are treated as stale and removed;
agri assets and older monthly releases are untouched. The workflow rejects an
older LevelBook date before upload when the tag already holds a newer payload,
and never prunes on a smoke run, so a delayed or re-dispatched run cannot roll
published data back.

Monthly releases are retained; there is no automatic release-tag pruning job. Delete old `data-YYYY-MM` tags by hand if retention matters.

---

## 7. Run the local sync

Back up first if the local DB is important:

```bash
.venv/bin/python scripts/backup_db.py --skip-if-today
```

Latest assets only:

```bash
.venv/bin/python scripts/sync_refresh_assets.py --latest
```

`--latest` is the local apply path. The `--from` / `--to` flags still exist and
range mode still works for agri backfills. 52W updates normally arrive through
the imported LevelBook snapshot (the `stock_level_book` 1D rows). The active
workflow no longer publishes a separate 52W asset; `sync_refresh_assets.py`
still understands legacy `YYYY-MM-DD.json.gz` / `52w-YYYY-MM-DD.json` pairs for
historical replay if one is present.

The sync must:

1. Resolve the latest monthly release.
2. Download missing assets.
3. Verify SHA256 + row count.
4. Upsert agri rows into SQLite with the corrected key/source rules.
5. Update the 52W columns on existing `stock_level_book` 1D rows (no insert;
   there is no `stock_52w_range` view).
6. Refresh local Redis `52w_range:all` (the single bulk key defined in
   `trading/week52/keys.py`) only if local Redis is present.
7. Invalidate the local screener cache.
8. Print `MAX(date)` per agri key, the 52W row count, rows applied and any gap
   warnings.
9. Record status/timestamps in `refresh_runs.json`.

The app runs an automatic release-sync watcher by default; it never blocks
startup and applies newer published assets on its own. The manual CLI above
remains fully supported and can be run at any time. Details in the two
subsections below.

Post-sync verification:

```bash
sqlite3 reports/agri/agri_prices.db \
  "select commodity_key, max(date), count(*) from agri_mandi_prices group by 1 order by 1;"

# The 52W summary lives on the stock_level_book 1D rows.
sqlite3 reports/agri/agri_prices.db \
  "select count(*) from stock_level_book where timeframe='1D' and high_52w is not null;" 2>/dev/null || true
```

If local Redis is absent, the SQLite DB is the source of truth. Restart the app
when you have changed API code; `start.sh` does not run with `--reload`.

### Automatic release-sync watcher

The API spawns a `release_sync_task` on startup (mirroring `db_backup_task`)
after `RELEASE_SYNC_STARTUP_DELAY_SEC` (default 30s), then re-checks every
`RELEASE_SYNC_POLL_SEC` (default 900s). Invalid `RELEASE_SYNC_*_SEC` values fall
back to those defaults instead of creating a busy loop. Release listing forwards
the `GITHUB_TOKEN` / `GH_TOKEN` environment token when set, and falls back to
anonymous public access when no token is present.

The watcher dedupes by asset fingerprint against the last applied record in
`reports/refresh_runs.json`, not by date alone. It checks the agri, legacy 52W
and LevelBook pointers, so an agri- or LevelBook-only update triggers a sync
too. A same-date catch-up
re-upload is applied because its fingerprint changes when the asset content
changes; an unchanged re-poll is a no-op. A new fingerprint calls
`run_sync(mode="latest", allow_empty=True)`, which applies the newest agri and
52W assets and invalidates the screener cache. `run_sync` takes a file lock: a
concurrent watcher or CLI sync returns `busy` (`SyncBusy`) and the watcher
retries on the next poll. If the agri apply fails but 52W applied, the ledger
record is `partial` rather than `ok`, so agri can be retried. The watcher never
blocks startup, is skipped in `CI_MODE`, and can be disabled with
`RELEASE_SYNC_ENABLED=0`. It only imports already-published release assets; it
does not compute 52W ranges locally.

### On-demand hard refresh (local compute)

The scheduled hourly full-NSE compute (`compute_52w_ranges_task`) was
**removed** in the single-source refactor — both the task and its scheduler are
gone, so local computation is on demand only. The admin 52W panel is the only
local-compute orchestrator: click "Clear cache + DB"
(`DELETE /api/admin/52w-range/cache?clear_db=true`), then "Run batch" with Full
refresh (`POST /api/admin/52w-range/run`, `api/admin_routes.py:255-277`). That
launches the local subprocess script (~5-15 min). The manual
`scripts/sync_refresh_assets.py --latest` CLI remains available for applying
release assets outside the app. Both scripts call the one change-only upsert in
`trading/week52/upsert.py`; keys/TTLs and job status live in
`trading/week52/keys.py` and `trading/week52/job.py`. Full architecture map:
[`WEEK52_SINGLE_SOURCE.md`](./WEEK52_SINGLE_SOURCE.md).

---

## 7A. Materialize a release snapshot (read-only source for `/agri`)

The local cache stays the default source. A materialized snapshot is a separate,
cumulative agri-only SQLite DB that a user can select with `?source=`. It is a
local build artifact, never uploaded as a release asset.

```bash
# Dry run first: validate assets and count rows, write nothing.
.venv/bin/python scripts/materialize_agri_release.py \
  --release-tag data-2026-11 \
  --out reports/agri/releases/data-2026-11 \
  --from 2025-10-27 --dry-run

# Real build (fails if the out directory already exists unless --force).
.venv/bin/python scripts/materialize_agri_release.py \
  --release-tag data-2026-11 \
  --out reports/agri/releases/data-2026-11 \
  --from 2025-10-27

# Rebuild an existing snapshot (CLI/CI only; readers must be quiesced).
.venv/bin/python scripts/materialize_agri_release.py \
  --release-tag data-2026-11 \
  --out reports/agri/releases/data-2026-11 \
  --from 2025-10-27 --force
```

Flags: `--release-tag data-YYYY-MM` and `--from YYYY-MM-DD` and `--out` are
required; `--cache-dir` (default `reports/refresh_assets`) reuses downloaded
assets; `--repo` selects the GitHub repository; `--assets-dir` consumes a
release-shaped local directory offline; `--dry-run` and `--force` behave as
above. `GITHUB_TOKEN` / `GH_TOKEN` are read from the environment (never printed).

Semantics — **do not confuse this with `sync_refresh_assets.py`**:

1. Reuses the sync download/validation path: manifest kind/date/`rows`/
   `commodities`/`sha256`, `status=complete`, per-date row validation.
   `prepare_agri_rows` normalises, quarantines and dedupes before
   `store.upsert_rows`. Partial days remain excluded.
2. `--from` is the inclusive first date; selection runs **through the newest
   asset in the tag**, pulling the intervening assets from earlier monthly
   releases, so history and 1W/1M/6M anchors survive. A month-only snapshot is
   not acceptable.
3. Writes **only** `agri_prices.db` + `manifest.json` inside a staging directory,
   then atomically replaces the out directory (manifest last). The main cache,
   the LevelBook 52W columns, Redis and `refresh_runs.json` are untouched. `--force` is required
   to overwrite an existing directory. The DB uses rollback journal (no
   WAL/SHM sidecars) so readers never write.
4. Manifest: `{version:1, tag, status:"ready", as_of, rows, dates,
   cumulative:true, built_at, source_range:{from,to}}`.

Deploy order: build/verify the snapshot **before** deploying the API change; then
`GET /api/agri/sources` must list `local` first and the new
`release:<tag>` with its `as_of`, `rows` and `status:"ready"`. After API edits,
`./start.sh restart` — `start.sh` has no reload. Verify both endpoints read the
same dataset:

```bash
curl -s 'http://localhost:8765/api/agri/sources' | python3 -m json.tool
curl -sG 'http://localhost:8765/api/agri/prices' \
  --data-urlencode 'source=release:data-2026-11' \
  --data-urlencode 'commodity=rice' --data-urlencode 'range=max' | python3 -m json.tool
curl -sG 'http://localhost:8765/api/agri/filters' \
  --data-urlencode 'source=release:data-2026-11' | python3 -m json.tool
```

A missing/unopenable snapshot is HTTP 400, never an empty success; an existing
but empty snapshot reports `data_source: "empty"`. `data_source` stays row
provenance; `source_id`/`dataset` identify the selected dataset.

**Retention:** proposed cap **3 snapshots** (each roughly the agri portion of
the ~907 MB cache — measure before setting a hard limit) plus `local`. Evict
oldest tags via CLI/CI only, with readers quiesced: `rm -rf` is not a hot
operation; keep the newest `as_of` values and log every eviction. Never delete a
directory a request may have open, and never delete `reports/agri/agri_prices.db`
or any other report artifact.

---

## 8. Recover a partial day

**Do not rerun with the old skip-if-date-exists logic.** The collector used to
stop at the first alias that returned records. A single row marked the date as
done and the rest of the day stayed invisible.

### 8.1 Confirm the partition state

```bash
sqlite3 reports/agri/agri_prices.db \
  "select source, arrival_date, status, expected_total, fetched_rows, pages,
          http_429, api_updated_at, started_at, finished_at, error
     from agri_ingest_partitions
    where arrival_date >= '2026-11-01'
    order by arrival_date desc;"
```

`status` is one of `complete`, `partial`, `failed`. Only `complete` may be
skipped. If the table or columns are absent, the W10 ledger migration has not
been applied yet; use the release manifest's `status` and the API probe instead.

### 8.2 Probe the API total

```bash
curl -sG "https://api.data.gov.in/resource/35985678-0d79-46b4-9ed6-6f13308a1d24" \
  --data-urlencode "api-key=$DATA_GOV_IN_API_KEY" \
  --data-urlencode "format=json" \
  --data-urlencode "limit=1" \
  --data-urlencode "filters[Arrival_Date]=21/11/2026" \
  | jq '{total, updated_date, count: (.records | length)}'
```

If `fetched_rows` is below `total`, the day is `partial`. Do not treat a
non-empty day as complete.

### 8.3 Repair the date

Preferred: dispatch the same date with the whole-date pull. If the workflow
exposes `replace_date`, set it so the collector does not skip the existing
partition:

```bash
gh workflow run refresh-agri.yml \
  --ref main \
  -f date=21/11/2026 \
  -f replace_date=true \
  -f dry_run=false
```

Local fallback (requires the key in the environment; never paste it into the
command line or a log):

```bash
export DATA_GOV_IN_API_KEY   # already set in the shell
.venv/bin/python scripts/market/agri_collect.py \
  --date 21/11/2026 \
  --replace-date \
  --output-jsonl reports/agri/2026-11-21.jsonl.gz
```

The repair must fetch **all aliases**, union + dedupe, page past the 1,000-row
limit, and write `rows_seen == total`. Then sync the asset locally.

### 8.4 Known case — 2026-11-21

The first collection found **3,942 rows vs 15,843 at the API (≈24.9%)**:

| Commodity | New rows | CKAN daily average | Coverage |
|---|---:|---:|---:|
| Rice | 1 (`Broken Rice` only) | 145 | 0.7% |
| Arhar/Tur | 4 (`Pegeon Pea` only) | 161 | 2.5% |
| Chilli | 18 (`Chilly Capsicum` only) | 552 | 3.3% |
| Groundnut | 11 (`Ground Nut Seed` only) | 132 | 8.3% |
| Chana | 26 (`Kabuli Chana` only) | 281 | 9.3% |
| Potato | 448 | 564 | 79.4% |
| Onion | 510 | 605 | 84.4% |
| Tomato | 530 | 553 | 95.9% |

Paddy is only `Paddy(Common)` and coriander only `Coriander(Leaves)`. This day is
**partial**. It must not advance every commodity's `as_of` or be marked
complete. After a proper whole-date repair, the row count should reach the API
`total` (15,843 at the time of the incident), not 3,942.

### 8.5 After recovery

1. Verify the manifest `status=complete`, row count and SHA256.
2. Run `sync_refresh_assets.py --latest`.
3. Confirm per-key `MAX(date)` and the gap warning disappear for the repaired
   key.
4. Check the UI: no continuous line across the hole, 1W/1M changes are `null`
   where anchors are missing, and a partial day is labelled.

If the date is still partial after a retry, leave it `partial`, record the
`http_429`/error in the ledger, and stop. Do not advance the date, overwrite a
complete partition, or fill missing arrivals with zero.

---

## 9. Troubleshooting

| Symptom | Check | Action |
|---|---|---|
| 429 / repeated 5xx from data.gov.in | Ledger `http_429`; provider status | Stop the chunk, wait, resume; never hammer with parallel aliases |
| Workflow succeeds but no release asset | `contents: write` permission; tag month | Fix permissions, re-dispatch; do not upload the DB |
| Schedule never fires | Workflow on `main`? repo active in last 60 days? | Run `workflow_dispatch`; re-enable the schedule |
| Asset >10 MB/day | Page/row count; product/unit explosion | Keep the compact delta; investigate duplicate aliases |
| Local `MAX(date)` unchanged | Sync found no new asset; wrong tag | `gh release list`; run `--latest` again with logs |
| Watcher reports `busy` (`SyncBusy`) | A watcher or CLI `run_sync` already holds the file lock | No action; the watcher retries next poll. Admin hard-refresh compute is a separate path |
| Ledger status `partial` | Agri apply failed but 52W applied | Inspect the agri error, fix the source, then re-run `sync_refresh_assets.py --latest` |
| 52W range empty in the UI | Local Redis stale or absent | Sync refreshes Redis when present; otherwise DB is authoritative |
| `tsc`/UI shows old API shape | Server running pre-change code | `./start.sh restart`; confirm with a real request |

---

## 10. One-line health check

```bash
gh run list --workflow=refresh-agri.yml --limit 1 --json conclusion,createdAt \
  && gh release view data-$(date +%Y-%m) --json assets --jq '.assets[].name' \
  && .venv/bin/python scripts/sync_refresh_assets.py --latest
```
