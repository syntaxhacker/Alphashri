# Performance audit — living list

**Status:** continuous audit in progress (started 2026-12-16).
**Owner:** main agent (orchestration + measurement only — no source edits; every
fix goes back to an owning subagent per `AGENTS.md`).
**Scope:** backend API, frontend bundle/render, DB/cache, build/test/CI.
**Method:** `docs/PERFORMANCE.md` measurement methodology — warm runs, p50
reported, `cat /proc/loadavg` + ≥30% idle checked first, no concurrent suites.

Every entry: **impact** (H/M/L) · **evidence** (`file:line` or measured number) ·
**fix** (one sentence). Findings are never deleted; a tick that changes a number
appends a new dated line under the same entry.

---

## 0. Baseline (2026-12-16, fresh clone, `develop` @ `e0ae3bd61`)

Environment: 2 vCPU Codespace, Python 3.12.13 venv, bun 1.4.5, idle 46% at
measurement time. **Caveat: the SQLite DB is freshly seeded (60 MB, ~empty
fact tables), so route latencies are a *fresh-DB* baseline, not a production
one — re-measure once real data/backfill is present.**

### Live API warm latency (8-10 runs after 1 warmup, seconds)

| Route | p50 | max |
|---|---|---|
| `/api/health` | 0.0010 | 0.0013 |
| `/api/market-ticker` | 0.0013 | 0.0019 |
| `/api/bots/` | 0.0017 | 0.0030 |
| `/api/paper/positions` | 0.0019 | 0.0024 |
| `/api/paper/trades` | 0.0030 | 0.0082 |
| `/api/agri/filters` | 0.0043 | 0.0056 |
| `/api/admin/cache-stats` | 0.0026 | 0.0043 |
| `/api/bots/summary` | 0.0033 | 0.0054 |
| `/api/paper/analytics` | 0.0039 | 0.0047 |
| `/api/paper/aggregated` | 0.0044 | 0.0068 |
| `/api/chart-patterns/results` | 0.0034 | 0.0055 |
| `/api/chart-patterns/patterns` | 0.0019 | 0.0026 |
| `/api/backtest/results` | 0.0021 | 0.0037 |
| `/api/backtest/strategies` | 0.0024 | 0.0049 |
| `/api/paper/activity/feed` | 0.0030 | 0.0044 |

All within a fresh-DB noise floor (≤10 ms). The interesting numbers are the
startup/memory/bundle ones below — and the code-level findings in §1-§4.

### Startup / memory / build

| Metric | Value | Notes |
|---|---|---|
| Cold boot → first healthy `/api/health` | **3.67 s** | `CI_MODE=1 uvicorn`, port 8766, measured 2026-12-16 |
| `import api_server_fastapi` | **2.79-2.84 s**, 377 MB RSS | ~75% of boot is import; ~70 routers print at import |
| Running uvicorn RSS | **843 MB** | PID 11328 after seeding + 15 min idle |
| Vite dev server RSS | **851 MB** | PID 1134 (node) |
| `bun run build` | **17.98 s** (17.01 s vite) | solid transform 11.7 s / 2024 calls, tailwind 8.0 s |
| `dist/` | 6.1 MB, **251 chunks** | code-splitting is already in place |
| Frontend deps | 574 packages | `bun install` 6.68 s |
| Disk | 18 GB / 32 GB used (59 %) | 13 GB free |
| DB | 60 MB + 38 MB WAL | WAL + `busy_timeout=5000` already applied |

### Build warning already visible

- **`INEFFECTIVE_DYNAMIC_IMPORT`** — `src/components/window/panels/sectorTable.tsx`
  is dynamically imported by `src/components/window/panelRegistry.ts` but also
  statically imported by `sectorDetail.tsx` / `sectorMovers.tsx`, so the dynamic
  import does **not** split the chunk. Emitted by `bun run build`, 2026-12-16.

---

*(§1-§4 findings below are appended from the four audit lanes: backend API,
frontend, DB/cache, build/test/CI.)*

## 1. Verified findings (seed — 2026-12-16)

> Note: 4 read-only audit subagents (backend/frontend/DB/CI) were dispatched but
> all failed with "Free usage limit reached" before returning findings. The
> entries below are a small manually-verified seed; the list is **not** complete.
> Re-run the lane audits when capacity is available.

### P0 — High

| # | Finding | Impact | Evidence | Fix |
|---|---|---:|---|---|
| 1 | Eager app import cost / memory: importing `api_server_fastapi` loads ~70 routers and prints module-load banners, taking **2.79–2.84 s** and **~377 MB RSS** (measured 2x, `CI_MODE=1`). Cold boot to first healthy `/api/health` **3.67 s**. | H | `stock-screener-ui/api_server_fastapi.py` (router import/load block; emits the "✅ ... loaded" lines seen at import); measured 2026-12-16. | Defer heavy/router imports behind startup/lazy registration or split rarely-used routers so the base app imports only the hot path. |
| 2 | `async def _fetch_chart_frame` blocks the event loop with `time.sleep(0.5)`. | H | `stock-screener-ui/api/chart_patterns.py:2194` (`_time.sleep(0.5)`) inside `async def _fetch_chart_frame` (`:2205`). The function is `async` but sleeps synchronously on retry. | Replace with `await asyncio.sleep(0.5)` (or make the function sync and run in a thread) so retries don't stall the event loop. |
| 3 | Unbounded `.all()` reads (fresh-DB baseline hides cost). | M/H | **91** `.all()` call sites under `stock-screener-ui/api/, db/, trading/` (counted 2026-12-16). Examples: `api/pattern_images.py:66` `db.query(PatternImage).all()` (no limit); `api/reports_api/movers.py:125`, `api/levels_api/service.py:403/512/538`, `api/notifier/*` bulk fetches. | Add pagination/limits or bounded windows for list endpoints; keep `.all()` only for genuinely small reference tables. |

### P1 — Medium

| # | Finding | Impact | Evidence | Fix |
|---|---|---:|---|---|
| 4 | Ineffective dynamic import (no real code-split). | M | `bun run build` warning (2026-12-16): `src/components/window/panels/sectorTable.tsx` dynamically imported by `src/components/window/panelRegistry.ts` but statically imported by `src/components/window/panels/sectorDetail.tsx` and `src/components/window/panels/sectorMovers.tsx` → dynamic import not moved to a separate chunk. | Make the sectorDetail/sectorMovers imports dynamic too (or import the shared piece consistently) so the panel chunk actually splits. |
| 5 | Large JS chunks (bundle budget observational). | M | `bun run build` (2026-12-16): largest emitted chunks `NiftyReportShell` 285.6 kB (gzip 82.9), `echarts-charts` 282.1 kB, `index` 264.6 kB; `dist/` 6.1 MB across 251 chunks. `perf/bundle-sizes.json` written by build; budgets warn-only. | Confirm against `perf/budgets.json` limits; lazy-load the heaviest report/echarts routes behind route-level `import()` boundaries. |
| 6 | `time.sleep` in background refresh retry loop (thread context) — low risk but worth confirming. | L/M | `stock-screener-ui/api/chart_patterns.py:1456` sleeps inside `_refresh_*` retry path; used to back off Upstox refresh. Runs off the event loop today but is easy to misuse from async callers. | Confirm call site is always threaded; prefer `asyncio.sleep` if ever awaited, or document thread-only contract. |
| 7 | Sync `requests.get/post` in API modules (blocks worker thread / mixes sync I/O). | M | e.g. `api/tv/auth.py:6` forwards to `requests.post`; `api/tv/client.py:82/111` wraps `requests.post`; `api/news_charts.py:41`, `api/market_history.py:130`, `api/sector.py:374` use `requests.get`; `api/logo_store.py:217` `requests.get`+`time.sleep`. | Migrate hot-path callers to `httpx`/async or confine to background threads; keep sync only where FastAPI runs them in a threadpool by design. |

### P2 — Low / hygiene

| # | Finding | Impact | Evidence | Fix |
|---|---|---:|---|---|
| 8 | Log file grows unbounded in-repo working dir. | L | `stock-screener-ui/logs/alphashri.log` = **964 KB** after ~15 min (pattern-seed noise dominates). Not git-tracked. | Add log rotation/size cap in `start.sh` or logging config; drop noisy per-symbol seed lines to debug level. |
| 9 | Startup prints ~70 "✅ loaded" banners per boot. | L | Import/boot output (measured) — ~70 module-load print lines. | Gate behind a debug flag/logger to cut boot noise and tiny string/IO cost. |

## 2. Running measurements

- **2026-12-16 16:37 UTC (tick 0 / baseline):** loadavg `1.31 0.85 0.99`, idle 46% at build time. Routes p50 1.0–4.4 ms (fresh DB). uvicorn RSS 843 MB, vite 851 MB. No errors in tail of `logs/alphashri.log` beyond expected `[PatternsLive] seed returned False ...` (no TV cookie / no live data).
- Next automated tick: **every 30 min** (see automation `aut_27fb762b5001S5q23mGWcaIPyx`, name "Alphashri perf audit tick").

## 3. Next audit passes (when capacity allows)

- Re-run the 4 lane audits (backend async/blocking, frontend bundle/render, DB/cache indexes+N+1, CI/build/test) and append verified findings with file:line evidence.
- Profile a real-data scenario (seeded backfill) for `/api/paper/trades`, `/api/reports/*`, `/api/chart-patterns/results` — current numbers are fresh-DB only.
- Check `perf/api_budgets.json` vs measured p95 for agri/chart routes on a warm cache.
- Reconcile `perf/bundle-sizes.json` against `perf/budgets.json` thresholds.

## Tick — 2026-12-16 17:07 UTC (30-min tick, automation)

- **Load/idle:** loadavg `0.26 0.45 0.52` (2 vCPU), CPU idle ~50% (≥30%) — benchmark ran.
- **App status:** `./start.sh status` → API RUNNING (PID 11326, :8765), UI RUNNING (PID 11431, :5173), 0 bots.
- **Memory (RSS, 45 min uptime):** uvicorn **880 MB** (was 843 MB at baseline, +37 MB); vite/node **876 MB** (was 851 MB). Small growth over 45 min; not yet a confirmed leak (needs longer series).
- **Warm API p50/max (8 runs, QA token, fresh DB):** `/api/health` 1.36/2.19 ms · `/api/market-ticker` 2.31/2.72 ms · `/api/bots/summary` 2.94/5.05 ms · `/api/paper/analytics` 2.81/3.53 ms · `/api/paper/trades` 3.12/4.39 ms · `/api/agri/filters` 3.94/7.73 ms · `/api/chart-patterns/results` 3.67/4.91 ms. **No latency regression vs baseline** (all within fresh-DB noise floor).

### New verified finding

| # | Finding | Impact | Evidence | Fix |
|---|---|---:|---|---|
| 10 | Notifier snapshot tick repeatedly fails for `universe=us` (missing TV cookies) and logs a full traceback each time — log churn + wasted work per tick. | M | `logs/alphashri.log` tail (2026-12-16): `WARNI [api.notifier.service] notifier snapshot tick failed for universe=us` + `api.tv.client.TvCookiesUnavailable: TradingView cookies unavailable...` raised from `api/tv/client.py:44` → `api/market_screen/snapshot.py:334/381/1460/1471/1716/1941` → `api/notifier/service.py:742/2466`. Log grew **964 KB → 1.9 MB** in ~30 min; `grep -c "ERROR|Traceback|CRITICAL"` = **155**. | When TV cookies are unavailable, short-circuit/skip the US snapshot tick (or back off with a single warn) instead of retrying into a full traceback each interval; keep the detailed trace at debug. |

**No change:** route latencies stable; no new error class beyond the TV-cookie notifier tick failure. Log-growth rate (dominated by notifier tracebacks + seed noise) is the main operational perf concern this tick.

## Tick — 2026-12-16 17:37 UTC (30-min tick, automation)

- **Load/idle:** loadavg `0.86 0.64 0.60` (2 vCPU), CPU idle ~37% (≥30%) — benchmark ran.
- **App status:** `./start.sh status` → API RUNNING (PID 11326, :8765), UI RUNNING (PID 11431, :5173), 0 bots.
- **Memory (RSS, 75 min uptime):** uvicorn **889 MB** (baseline 843 MB → 880 MB → 889 MB); vite/node **876 MB** (flat vs last tick). Slow uvicorn RSS creep (+46 MB / 75 min) — still not a confirmed leak, keep watching.
- **Warm API p50/max (8 runs, QA token, fresh DB):** `/api/health` 1.27/1.38 ms · `/api/market-ticker` 2.01/2.86 ms · `/api/bots/summary` 3.02/3.91 ms · `/api/paper/analytics` 2.62/2.91 ms · `/api/paper/trades` 2.93/3.40 ms · `/api/agri/filters` 4.66/7.28 ms · `/api/chart-patterns/results` 3.27/3.66 ms. **No latency regression vs baseline.**

### New verified finding

| # | Finding | Impact | Evidence | Fix |
|---|---|---:|---|---|
| 11 | `/api/paper/trades` logs a full traceback on *every* request: journal fallback imports a missing module. | M | Tail during this tick: `WARNI [api.paper.history] _get_trades_from_journals error: No module named 'trading.journal'` + `ModuleNotFoundError` at `stock-screener-ui/api/paper/history.py:145` (`from trading.journal import Journal`), repeated per request (observed 4x over the 8-run sample) while the endpoint still returns 200. Log **1.9 MB → 3.1 MB**; `grep -c "ERROR|Traceback|CRITICAL|TvCookiesUnavailable"` = **536**. | Guard the journal fallback (skip when module absent / feature disabled) or fix the import to the real module path; log once at warning, not a traceback per request. |

**Change this tick:** new per-request traceback on `/api/paper/trades` (finding #11) plus continued TV-cookie notifier tick failures (#10) driving log growth to 3.1 MB. Latencies/memory otherwise stable.

## Audit lane — CI/test perf config (2026-12-16, subagent ses_d800e3e52ffe1uKKYlAlh1hW3B)

*Read-only audit; findings verified by reading config/code. No files modified by the subagent.*

| # | Finding | Impact | Evidence | Fix |
|---|---|---:|---|---|
| 12 | Refresh-levels catch-up schedule does heavy setup before the "already published" skip. | M | `.github/workflows/refresh-levels.yml:78-86,108-116` — installs LevelBook deps + runs `fetch_instruments.py` unconditionally, but the session-asset-exists skip happens only inside "Compute daily LevelBooks" (`:108-116`). 19:07/21:17 IST catch-up runs still pay install+download when asset already exists. | Move the session/asset-exists check to an early step and gate install/fetch/compute on `skip != 'true'`. |
| 13 | Per-shard repeated full-history checkout + dependency install + full collection. | H | `.github/workflows/test.yml:77-100,130-140` — all 6 matrix shards use `fetch-depth: 0`, each reinstalls deps (`uv pip install ...`) and runs `pytest --collect-only` over the full selected set before slicing; only shard 1 needs full history (tier guard `:105-120`). | Use `fetch-depth: 0` only on shard 1; collect once (emit shard lists/artifacts) and reuse a prepared env for matrix execution. |
| 14 | `push` to `main` runs CI with no path filter (PR trigger is filtered). | M | `.github/workflows/test.yml:3-56` — `push` to `main` has no `paths` filter while `pull_request` is path-gated (`:7-56`), so docs-only pushes to main run the full 6-shard workflow. | Apply the same `paths` filter (or shared filter) to the `push` trigger. |
| 15 | Integration conftest rebuilds a file-backed DB schema per test (not the repo's fast clone pattern). | M | `stock-screener-ui/tests/integration/conftest.py:202-209,243-251` — file-backed `test_integration.db` + `Base.metadata.create_all()` / `drop_all()` and 3 template inserts per test; root/api conftests clone a session-built in-memory schema (`tests/conftest.py:79-119` StaticPool+`backup()`). | Switch integration fixtures to the session-scoped schema-template + per-test SQLite `backup()` clone pattern. |
| 16 | Integration conftest hashes test users at production bcrypt cost. | M | `stock-screener-ui/tests/integration/conftest.py:346-355` uses `hash_password(...)`; `stock-screener-ui/api/auth.py:191-194` uses default-cost `bcrypt.gensalt()` (cost 12) per test. `tests/api/conftest.py` uses a cost-4 `_fixture_hash()`. | Use a fixture-only cost-4 hash helper in integration conftest (same pattern as `tests/api/conftest.py:126-137`). |
| 17 | Redundant schema rebuild on an already-cloned test engine. | L/M | `stock-screener-ui/tests/conftest.py:93-119,283-297` — `client_with_db` re-runs `import_all_models()` + `Base.metadata.create_all(bind=test_db_engine)` even though `test_db_engine` is already a schema-cloned DB. | Remove redundant `import_all_models()`/`create_all()` from `client_with_db` and rely on the cloned engine. |

**Notes (no defect):** uv cache enabled in CI/refresh workflows; no bun/playwright CI jobs to cache; Playwright config (`stock-screener-ui/playwright.config.ts:10-16`) workers=4/retries=1/timeouts reasonable; Vitest caps forks to `maxWorkers: 2` by design.

## Audit lane — DB / N+1 / unbounded reads (2026-12-16, subagent ses_d800e3e67ffcfb8n49Np7qXn9k)

*Read-only audit; findings verified by reading code/models. No files modified by the subagent.*

| # | Finding | Impact | Evidence | Fix |
|---|---|---:|---|---|
| 18 | Unbounded full-table read of all users' index-alert configs on every tick (no cache). | H | `api/notifier/service.py:1494-1535` (called ~`:2974`): `db.query(UserSavedConfig).filter(scope==INDEX_ALERTS_SCOPE,name=="").all()` then loops rows; runs per tick (30s path), full ORM+JSON blobs, scales with users. | Add a short TTL cache (like `load_watch_items`) and/or project only `user_id,version,config`. |
| 19 | Unbounded full-table read of all users' watchlist configs on every watch-SMA tick (no cache). | H | `api/notifier/service.py:3436-3467` (called `:3644`): `UserSavedConfig` scope WATCHLIST `.all()` per SMA tick, full ORM/JSON blobs. | Reuse cached `load_watch_items` or add a TTL-cached, column-projected query for SMA rules. |
| 20 | Unbounded full-table watchlist load (cached, but full ORM rows for all users). | M | `api/notifier/service.py:1265-1337` (used `:1574`): on 60s cache miss loads all users' watchlist configs as full ORM objects. | Project only required columns; consider chunked iteration if user count grows. |
| 21 | Pattern tick: per-combo N+1 + unbounded load of all `PatternHit` rows per job. | H | `api/notifier/service.py:3186-3255`: distinct combos `.all()`, then per combo `query(PatternComputeJob)...first()` + `query(PatternHit).filter(job_id==...).all()` and `to_dict()` per hit (grows with scans/matches). | Limit to transition-relevant rows/columns, or bulk-fetch lightweight tuples keyed by job ids. |
| 22 | Distinct scan over growing completed-jobs table on snapshot tick. | M | `api/notifier/service.py:2165-2215` (used `:2239`): `distinct()` over all completed `pattern_compute_jobs` history on snapshot-tick work. | Query distinct combos from a bounded source (active universes/config) or latest-per-combo only. |
| 23 | "Mark all read" materializes all unread event IDs into memory. | M | `api/notifier/router.py:673-701`: `_unread_query(...).all()` builds full ID list then inserts one `NotifierRead` per event; scales with unread backlog. | Chunk/batch by bounded ID windows or `INSERT ... SELECT` for visible unread IDs. |
| 24 | Bot auto-recovery scans all active bots and lazy-loads strategies per bot (N+1). | M | `api/bots_api/bot_operations.py:760-805`: `BotConfig` active-bots `.all()` then accesses `b.strategies` in loop (lazy relationship) → one strategy query per bot. | Eager-load strategies (`joinedload`/`selectinload`) or prefetch bot->strategy types in one query. |
| 25 | Strategy-performance loads all user trades in window as full ORM objects (unbounded, over-broad). | H | `api/bots_api/bot_operations.py:670-733`: `TradeModel` filtered by user+exit_time window only, no bot/strategy filter, no limit, `.all()` then grouped in Python. `trades` is a growing table. | Filter to the bot's `strategy_id`s in SQL (or aggregate in SQL) and select only required columns. |
| 26 | Dashboard analytics loads all user trades in range with no limit. | M | `api/paper/dashboard_analytics.py:176-207`: projects columns but loads all matching trades for range + all user bots, then aggregates in Python. | Bound/page results and/or compute aggregates (daily PnL, counts, drawdown inputs) in SQL. |
| 27 | Paper analytics loads all user trades in lookback window with no limit. | M | `api/paper/analytics.py:24-70`: selects a few columns but `.all()` over whole lookback window, materialized into Python dicts for aggregation. | Aggregate in SQL for daily/monthly/symbol rollups or enforce a hard cap/pagination. |
| 28 | Aggregated dashboard loads all today's trades for user (no limit). | M | `api/paper/aggregated.py:24-76`: loads all user bots and all today's trades then groups in Python. | Aggregate today's net PnL per strategy in SQL (`GROUP BY strategy_id`). |
| 29 | Admin news-queue rebuild loads all matching articles into memory. | M | `api/admin_routes.py:735-775`: when `limit <= 0` (default) loads all matching `NewsArticle` rows as full ORM objects then iterates to enqueue. | Enforce a sane max/default limit and/or perform server-side `INSERT ... SELECT` in bounded batches. |

**Checked lower-risk (not flagged):** `api/paper/history.py:116-124` bounded limit; notifier router/stream bounded; notifier retention batched (`api/notifier/retention.py:137-175,191-208`); `api/bot_state.py:191-260` batch-loads strategy configs/runtime states (no per-strategy N+1).

## Audit lane — async blocking I/O (2026-12-16, subagent ses_d800e3e67ffdsJgkzutL2tSpOa)

*Read-only audit; findings verified by reading each function. No files modified by the subagent.*

| # | Finding | Impact | Evidence | Fix |
|---|---|---:|---|---|
| 30 | `list_images` does sync DB query on event loop. | M | `api/pattern_images.py:65-67` `rows = db.query(PatternImage).all()` inside `async def` (sync SQLAlchemy session). | Run in `asyncio.to_thread(...)` or use async DB session. |
| 31 | `upload_image` does sync DB + file write on event loop. | M | `api/pattern_images.py:112-134` `_get_row`/`write_bytes`/`db.add/commit/refresh` in `async def` (only `file.read()` awaited). | Offload DB/file work to `to_thread` or make endpoint sync `def`. |
| 32 | `delete_image` does sync DB + file delete on event loop. | M | `api/pattern_images.py:147-156` `_get_row`/`unlink()`/`db.delete/commit` in `async def`. | Offload DB/file work to `to_thread` or make endpoint sync `def`. |
| 33 | `debug_52w` runs external fetch + snapshot build on event loop. | H | `api/debug_api.py:35-45` `async def debug_52w` calls sync `_fetch_daily_data_for_debug` (token + `build_52w_daily_snapshot`, network/build). | `await asyncio.to_thread(_fetch_daily_data_for_debug, symbol, date)`. |
| 34 | `enqueue_news_analysis` does full sync DB scan/insert loop on event loop. | H | `api/admin_routes.py:728-745` `SessionLocal()` + `query(...).all()` + sync `engine.connect()` insert loop inside `async def`. | Move body to sync helper run via `to_thread` (or convert to sync `def`). |
| 35 | `stream_events` (SSE) does sync ORM head/replay reads before streaming. | M | `api/notifier/router.py:543-606` sync `db.query(...).first()` / replay `.all()` on request `Session` before returning `StreamingResponse`. | Offload head/replay DB reads to `to_thread` (or async DB) before constructing stream. |
| 36 | `update_strategy` mixes offloaded update with blocking DB+fs on event loop. | M | `api/strat_api/strat_crud.py:229-267` main update `to_thread`'d, then `db.query(BotConfig)...all()` and `mkdir/write_text` run on event loop. | Include bot-lookup/command-file write in threaded section (or second `to_thread`); avoid sync request session on loop. |
| 37 | `place_order` (options paper) does sync ORM transaction in async service. | H | `api/options_paper/service.py:1030-1195` `db.add/flush/add legs/commit/refresh` inside `async def` (router awaits it). | Make service sync and call via `to_thread`, or migrate to async SQLAlchemy session. |
| 38 | `add_leg` (options paper) does sync ORM transaction in async service. | H | `api/options_paper/service.py:1214-1351` `append/add/commit/refresh` inside `async def`. | Same as #37. |
| 39 | Backtest history/detail/delete handlers call sync DB/Redis on event loop. | M | `api/backtest_routes.py:441-483` calls sync `list_backtest_history/get_backtest_history_details/delete_backtest_history` + sync cache ops inside `async def`. | `await asyncio.to_thread(...)` for history/cache calls or convert endpoints to sync `def`. |
| 40 | Autoresearch engine runs heavy sync data load + evaluation on event loop. | H | `trading/autoresearch_engine.py:300-341` `async def _run` calls sync `data_loader(...)` and `_evaluate(...)` directly (CPU/IO-heavy). | Run data load/evaluation in worker thread/process (`to_thread`/executor), keep only coordination async. |

**Notes (checked, OK):** `news_charts.py` offloads requests/token/config via `to_thread`; `paper/bot_control.py` sleep/subprocess in nested sync helper via `to_thread`; `chart_patterns.py` sleeps observed in sync/thread contexts (except #2 already recorded).

## Audit lane — startup / import / memory (2026-12-16, subagent ses_d800e3e5affeEundU390zfgiYE)

*Read-only audit; findings verified by reading code. No files modified by the subagent.*

| # | Finding | Impact | Evidence | Fix |
|---|---|---:|---|---|
| 41 | News stack initialized at import time (and duplicated). | M/H | `api_server_fastapi.py:168-176,184-188` imports news routes and calls `_init_news_modules()` at module scope (even before lifespan; CI_MODE only skips the server call). `api/news_routes.py:25-36` also calls `_init_news_modules()` at import. `api/news/news_poller.py:68-118` mutates `sys.path`, imports moneycontrol/llm_analyzer, prints banners at import. | Move news init fully into lifespan/background-task startup (lazy) and remove module-scope `_init_news_modules()` from server and `news_routes` wrapper. |
| 42 | Eager full-router/module import and mount at module scope. | H | `api_server_fastapi.py:2465-2476,2918-3076` — 56 `_include_api(...)` calls (plus direct mounts) importing most API subpackages at module load; top-level imports also at `:151-176`. Each mount prints a banner. Measured import 2.8 s / 377 MB RSS. | Register routers lazily (defer imports/mounts to startup registration or feature-grouped lazy loader) so only required routers load at boot. |
| 43 | Startup prebuild walks all included routers (intentional boot latency). | M | `api_server_fastapi.py:1940-1959,2020-2021` `_prebuild_route_dependants` walks all routes and calls `effective_candidates()` (~330 ms per code comment) to move cost off first request. | Make dependant prebuild selective (hot routes only) or gate behind a config flag for fast-start environments. |
| 44 | Startup loads full instrument universe into a process-global in-memory cache. | M | `api_server_fastapi.py:2050` calls `_load_instruments()` during lifespan. `api/symbols.py:26-31,77-110,158-176` loads full NSE_EQ rows (or full `nse_instruments.json` fallback) into global `_instruments_cache` for process lifetime. | Load lazily on first symbol-search use (or keep a compact indexed structure) instead of eagerly populating at startup. |
| 45 | Production build always emits sourcemaps and always registers Sentry Vite plugin. | M | `stock-screener-ui/vite.config.ts:115-128` sets `build.sourcemap: true` and registers `sentryVitePlugin` unconditionally (even when Sentry creds unset; delete-after-upload only configured for upload case). | Gate sourcemap/Sentry plugin behind presence of Sentry credentials (hidden sourcemaps + plugin only in CI release builds; `false` otherwise). |

## Audit lane — frontend bundle/render (2026-12-16, subagent ses_d800e3e65ffexjPzwX0Gd31KT7)

*Read-only audit; findings verified by reading code. No files modified by the subagent.*

| # | Finding | Impact | Evidence | Fix |
|---|---|---:|---|---|
| 46 | Full lightweight-charts recreation on reactive bars/height changes. | H | `src/components/replay/core/ReplayChartHost.tsx:70-121,146-165` — `createEffect` depends on `props.bars`/`props.height`, rebuilds `createChart` + series and `chart.remove()` on cleanup; resets incremental paint cursors on replay/resize/data refresh. | Create chart once per container; move bars/height updates into separate effects (`chart.applyOptions`/`setData`/incremental update). |
| 47 | Large stock list rendered without virtualization. | M | `src/components/replay/ScreenerSymbolPicker.tsx:211-245` — `<For each={stocks()}>` renders every row/checkbox inside `ScrollArea h={350}`. | Window/virtualize the list so only visible rows mount. |
| 48 | Global manual-store subscription causes wide recomputation (coarse invalidation). | M | `src/hooks/useStoreSubscription.ts:35-46` recomputes `getState()` on every version bump; `src/state/createSubscriber.ts:1-15` global notify; used by `src/components/sector/SectorCorrelationTab.tsx:17,133-139` (snapshot builds a new object per notify). | Use field-scoped subscriptions/selectors (`createFieldSubscriber`/`subscribeToFields`) or per-field signals so consumers update only on relevant changes. |
| 49 | `/options` page eagerly imports both options branches (unused branch loaded). | M | `src/pages/options/OptionsWorkspacePage.tsx:1-6,18-33` imports both `OptionsContainer` and `OptionsWorkspaceContainer` though route is lazy in `src/App.tsx:25`; non-active branch is still downloaded/parsed. | Lazy-load the conditional branch(es) with `lazy(() => import(...))` and render selected one under existing suspense. |

**Noted OK:** route-level pages lazy in `src/App.tsx`; ECharts dynamically loaded (`components/charts/EChartsHost.tsx`); `BacktestChart.tsx` lazily imports `TradingViewChart`; `BacktestTradeCharts.tsx` defers mounting via viewport observation.

## Audit lane — cache / keying / TTL (2026-12-16, subagent ses_d800e3e5bffepM97sUrhfyUsGM)

*Read-only audit; findings verified by reading code. No files modified by the subagent.*

| # | Finding | Impact | Evidence | Fix |
|---|---|---:|---|---|
| 50 | Paper chart bypasses `chart_cache` for index symbols (re-parses tape on every request). | H | `api/paper/endpoints.py:520-526` routes NIFTY/BANKNIFTY/FINNIFTY through `_candles_from_recorded()` then saves cache but never reads it first; `:461-505` reads/parses up to 4 MB snapshot tail (or scans full tape JSONL) per call. | Consult `get_cached_candles(sym, date, ...)` before tape parsing and return cached data when fresh. |
| 51 | Paper chart empty-data fallback does redundant upstream fetches and drops probed data. | H | `api/paper/endpoints.py:188-214` `_find_last_trading_day()` probes candidate days by fetching 1m candles (up to 10 calls) but returns only the date; `:612-635` refetches the resolved day again and doesn't consult cache for `actual_date`. | Return/reuse the successful probed DataFrame (or check/save cache by `actual_date`) instead of fetching again. |
| 52 | `chart_cache` pickle cache is unbounded on disk (no eviction/size cap). | M | `api/paper/chart_cache.py:33-69` — today's files get 60s TTL, but non-today pickles are returned forever and never pruned; `save_cached_candles` writes unbounded `experiments/data/chart_cache/{date}/...`. | Add age/size eviction (purge date dirs older than N days and/or enforce max total cache size). |
| 53 | 52W range loading always does a full DB scan despite bulk Redis cache. | M/H | `trading/week52/ranges.py:119-176` `load_all_52w_ranges()` always calls `_load_db_ranges()` (loads all populated 1D 52W rows) and merges, even when Redis bulk cache is present. Hot callers: `api/screener_api/screener_52w.py:490,539,747`. | Add a short-TTL in-process memo (or stamp/version gate) for the merged result, or only overlay DB rows when bulk is missing/stale. |
| 54 | Symbol taxonomy re-reads/parses static theme seed JSON on every request. | M | `api/symbol_taxonomy.py:269-295,436-443,563-575` `_load_theme_seed()` reads+parses `data/themes.json` per request (also repeated exists/read work for other static artifacts). | Memoize theme seed (and other static seed/snapshot reads) with a global/mtime-based cache (aliases already memoized). |
| 55 | Sector instrument-key map is rebuilt from a full JSON file on every fetch. | M | `api/sector.py:339-360,437` `_get_instrument_key_map()` reads+JSON-parses the full `nse_instruments.json` and rebuilds mapping on each sector market-data build. | Cache the constructed `name -> instrument_key` map in-process with mtime/TTL invalidation. |
| 56 | Levels band-labels artifact is read and JSON-parsed on every request. | L/M | `api/levels_api/service.py:227-249`, served per request by `api/levels_api/router.py:45-49` (`load_week52_bands()` reads+decodes artifact each time). | Cache parsed artifact by file mtime/size (or short TTL) and reuse until changed. |

**Checked OK:** `api/value_scan/cache.py` has fresh/stale TTL + lock + in-process flight coalescing; `api/reports_api/options_report.py` `read_tape()` uses `(mtime,size)` in-memory cache with entry cap; `api/options_screener.py` caches instruments by TTL.
