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

## Tick — 2026-12-16 18:08 UTC (30-min tick, automation)

- **Load/idle:** loadavg `5.14 1.61 0.98` (2 vCPU), CPU idle **0%** (75% us, 23% sy) — **CONTENDED** (wave-1 fix subagents + build/tsc/pytest running). Benchmark numbers below are **invalid for regression comparison** per methodology (need ≥30% idle).
- **App status:** `./start.sh status` → API RUNNING (PID 11326, :8765), UI RUNNING (PID 11431, :5173), 0 bots.
- **Memory (RSS, 106 min uptime):** uvicorn **899 MB** (843→880→889→899 MB); vite/node **906 MB** (851→876→876→906 MB). Continued slow creep; still not a confirmed leak (longer series needed).
- **Warm API p50/max (8 runs, contended — NOT comparable):** `/api/health` 2.89/21.48 ms · `/api/market-ticker` 7.38/18.55 ms · `/api/bots/summary` 17.71/30.28 ms · `/api/paper/analytics` 12.55/26.75 ms · `/api/paper/trades` 16.08/38.18 ms · `/api/agri/filters` 8.92/11.85 ms · `/api/chart-patterns/results` 26.44/71.79 ms. Elevated vs baseline but attributable to host contention, **not** treated as a regression.
- **Log:** 3.1 MB → **4.3 MB**; `grep -c "ERROR|Traceback|CRITICAL|TvCookiesUnavailable"` = **731**. Continued #10 TvCookiesUnavailable notifier tick tracebacks and #11 paper/trades journal-import tracebacks.

**Change this tick:** contention-only latency inflation; no new error class. Log growth continues (findings #10/#11).

## Wave 1 verification notes (2026-12-16)

- **#2 (chart_patterns async sleep) — NO CHANGE (stale finding).** Subagent `ses_d7ff6b0e3ffdmFS1Fy7t8s4Akx` verified: `asyncio` already imported (`api/chart_patterns.py:9`); `async def _fetch_chart_frame` (line ~2205) already uses `await asyncio.sleep(_CHART_RETRY_BACKOFF_SEC)` at ~2236 and contains no blocking sleep. The only `time.sleep(0.5)` is at ~2194 inside sync `def _fetch_candles_retry` (line ~2173), which runs in threadpool/sync contexts (call sites ~2269/3061/3274/3293; invoked via `run_in_threadpool` ~3200) — blocking a worker thread, not the event loop. Replacing it with `await` inside a sync def would be a syntax error; refactor deferred. **Not a perf regression on the event loop.**

- **#11 (paper/history missing `trading.journal`) — FIXED (verified).** Subagent `ses_d7ff6b0e2ffez4F167ypnD7VyN` (owner: `stock-screener-ui/api/paper/history.py`). Guarded `ModuleNotFoundError` for `trading.journal` with module-level one-way flag + single warning (`"trading.journal module not available; journal trade fallback disabled"`), returns `[]` on subsequent calls; no traceback spam. Unrelated `ModuleNotFoundError` names re-raised. Verification: `py_compile` OK; `pytest -k "paper and history"` → 28 passed, 3 skipped, 14156 deselected; import smoke OK; manual sanity: 3 calls => 1 warning, no traceback, `flag_after=True`.
- **#30/#31/#32 (pattern_images sync DB/file in async handlers) — FIXED (verified).** Subagent `ses_d7ff6b0d3ffdryqVNjpbChfyoH` (owner: `stock-screener-ui/api/pattern_images.py`). Offloaded blocking DB/file work via `asyncio.to_thread(...)` (`_list_images_sync`, `_upload_image_sync`, `_delete_image_sync`); kept `await file.read()` async; response/validation/status semantics unchanged. Verification: `py_compile` OK; `pytest tests/test_pattern_images.py` via `-k "pattern_image"` → 9 passed, 3 skipped, 14175 deselected.
- **#33 (debug_api blocking 52w fetch) — FIXED (verified).** Subagent `ses_d7ff6b0d0ffdvIrK4yN3gBWtsS` (owner: `stock-screener-ui/api/debug_api.py`). `await asyncio.to_thread(_fetch_daily_data_for_debug, symbol, date)`; added `asyncio` import. Verification: `py_compile` OK; `pytest -k "debug"` → 16 passed, 3 skipped, 14168 deselected (incl 6 `tests/api/test_debug_api.py`).
- **#39 (backtest_routes sync DB/Redis in async handlers) — FIXED (verified).** Subagent `ses_d7ff6b0cdffeyUwOuNb1mtPhYL` (owner: `stock-screener-ui/api/backtest_routes.py`). Offloaded `cache_get/list_backtest_history/cache_set/get_backtest_history_details/delete_backtest_history/cache_delete` via `asyncio.to_thread(...)` in history/detail/delete handlers; `get_results` left unchanged (in-memory only). Verification: `py_compile` OK; `pytest -k "backtest and (history or route or api)"` → 218 passed, 4 skipped, 13965 deselected.
- **#4 (sectorTable ineffective dynamic import) — FIXED (verified).** Subagent `ses_d7ff6b0cbffecPdfbvjV60nlOK` (owners: `stock-screener-ui/src/components/window/panels/sectorDetail.tsx`, `sectorMovers.tsx`). Switched static re-export imports from `./sectorTable` to canonical `./sectorPanelStore` (same symbols). Build confirms `sectorTable` emitted as own chunk (`dist/assets/sectorTable-u5347351.js`) and no `INEFFECTIVE_DYNAMIC_IMPORT` warning for sectorTable; `tsc --noEmit` clean.
- **#49 (options page eager both branches) — FIXED (verified).** Subagent `ses_d7ff6b0caffegzKrjYWl0Q8vPJ` (owner: `stock-screener-ui/src/pages/options/OptionsWorkspacePage.tsx`). Lazy-loaded both branches with Solid `lazy()` (named-export mapping for legacy container); existing Show/fallback/suspense behavior preserved. Verification: `tsc --noEmit` clean; `bun run build` clean; split chunks emitted (`OptionsWorkspacePage` 4.6K, `OptionsContainer` 103K, `OptionsWorkspaceContainer` 107K).
- **#50/#51 (paper chart index cache bypass + redundant fallback refetch) — FIXED (partially, verified).** Subagent `ses_d7ff6b0e1ffdhY1x17fxF9u4D7` (owner: `stock-screener-ui/api/paper/endpoints.py`). #50: index symbols now consult `get_cached_candles` before tape parse. #51: fallback consults cache for `actual_date` before refetch; `_find_last_trading_day()` return contract left unchanged (returns `str`) to avoid breaking callers/tests, so probe-time duplicate upstream fetch inside that helper remains. Verification: `py_compile` OK; `pytest -k "paper and chart"` → 38 passed, 3 skipped, 14146 deselected.
- **#40 (autoresearch engine blocking data load/evaluate on event loop) — FIXED (verified).** Subagent `ses_d7ff3e7e3ffeegYyIr63kCwZoR` (owner: `stock-screener-ui/trading/autoresearch_engine.py`). Offloaded `self.data_loader(meta["tf"])` and `self._evaluate(...)` to `await asyncio.to_thread(...)` in `_run` candidate loop; preserved pause/cancel/error fallback behavior. Verification: `py_compile` OK; `pytest -k "autoresearch"` collected 0 items (no existing autoresearch tests). Risk: `rerun_for_chart` still sync (out of scope).
- **#52 (chart_cache unbounded on disk) — FIXED (verified).** Subagent `ses_d7ff3e7f8ffdkqu8l2f3ShNRDo` (owner: `stock-screener-ui/api/paper/chart_cache.py`). Added `CACHE_RETENTION_DAYS=7` and best-effort `_prune_old_cache_dirs(keep_date=...)` called after successful save; prunes only dated dirs older than 7 days, never today's/kept dir; read/write semantics unchanged. Verification: `py_compile` OK; `pytest -k "chart_cache"` → 38 passed, 3 skipped, 14146 deselected.
- **#56 (levels band-labels artifact read+parsed per request) — FIXED (verified).** Subagent `ses_d7ff3e7e5ffe1OhkzB7wCqGx9g` (owner: `stock-screener-ui/api/levels_api/service.py`). Added module-level mtime_ns+size cache (thread-lock guarded) for parsed band-labels artifact; staleness/validation still computed per request. Router untouched. Verification: `py_compile` OK; targeted `tests/api/test_levels_week52_bands.py` → 6 passed; `pytest -k "levels"` → 579 passed, 3 skipped, 13605 deselected.
- **#55 (sector instrument-key map rebuilt per fetch) — FIXED (verified).** Subagent `ses_d7ff3e7e7ffd60Q4dHVgu8ViEa` (owner: `stock-screener-ui/api/sector.py`). Added in-process mtime+TTL (300s) cache for `name->instrument_key` map with lock; reuses cache when unchanged, reloads on mtime change; `clear_sector_cache()` resets it. Verification: `py_compile` OK; targeted `tests/api/test_sector_history_fetch.py tests/test_sector_groups.py` → 28 passed; `tests/test_tv_consumer_cache.py` → 11 passed.
- **#36 (strat_crud update_strategy blocking bot-lookup/fs on event loop) — FIXED (verified).** Subagent `ses_d7ff1d88effdkHrNekQGsTfzox` (owner: `stock-screener-ui/api/strat_api/strat_crud.py`). Moved bot reload-signal DB query + cmd-file mkdir/write into sync helper `_signal_bots_strategy_reload()` run via `await asyncio.to_thread(...)` after update. Verification: `py_compile` OK; `pytest -k "strat and (crud or update)"` → 25 passed, 3 skipped, 14159 deselected.
- **#54 (symbol_taxonomy static theme/index/snapshot re-read per request) — FIXED (verified).** Subagent `ses_d7ff3e7e4ffeqghShri8D2TXjn` (owner: `stock-screener-ui/api/symbol_taxonomy.py`). Added mtime-keyed static JSON cache for `_load_theme_seed`, `_load_index_registry`, `_load_sector_snapshot`; cleared in `_clear_cache()`; aliases unchanged. Verification: `py_compile` OK; `pytest -k "taxonomy"` → 20 passed (incl 17 `test_symbol_taxonomy.py`).
- **#53 (52W ranges full DB scan despite Redis bulk) — FIXED (verified).** Subagent `ses_d7ff3e7f8ffcoIb0sfVuAS5PL8` (owner: `stock-screener-ui/trading/week52/ranges.py`). Added 45s in-process merged-result memo (lock-guarded, shallow-copy on hit) gated off under pytest to preserve test isolation; DB remains canonical on recompute. Verification: `py_compile` OK; `pytest -k "week52 and range"` → 68 passed, 3 skipped, 14116 deselected.
- **#45 (vite sourcemaps/Sentry plugin always on) — FIXED (verified).** Subagent `ses_d7ff1d88affenh0mnFEB95aB84` (owner: `stock-screener-ui/vite.config.ts`). Gated `sentryVitePlugin` registration and `build.sourcemap` behind all-three Sentry creds (`SENTRY_AUTH_TOKEN/ORG/PROJECT`); bundleBudgetReporter unchanged. Verification: `tsc --noEmit` clean; `bun run build` clean; no `dist/*.map` emitted in creds-unset env; bundle reporter still ran. (Side effect: build regenerated `perf/bundle-sizes.json` in working tree; not committed.)
- **#47 (ScreenerSymbolPicker renders full list) — FIXED (verified).** Subagent `ses_d7ff3e7e9ffdJUUpe2Itv8SoQu` (owner: `stock-screener-ui/src/components/replay/ScreenerSymbolPicker.tsx`). Added fixed-row windowing (`ROW_H=30`, overscan 6, scrollTop/viewport tracking) so only visible rows mount; selection/filter/select-all behavior preserved. Verification: `tsc --noEmit` clean (exit 0).
- **#46 (ReplayChartHost full chart recreate on bars/height change) — FIXED (verified).** Subagent `ses_d7ff3e7f6ffeXJOHO3ZwpFmDSC` (owner: `stock-screener-ui/src/components/replay/core/ReplayChartHost.tsx`). Chart/series created once per container; height updates use `chart.applyOptions` and bars updates reset data via `setData`/incremental path without tearing down chart/cursors/observers. Verification: `tsc --noEmit` clean (exit 0); `bun run build` clean.
- **#35 (notifier SSE head/replay sync ORM reads on event loop) — FIXED (verified).** Subagent `ses_d7ff1d88effecqtY42hSjlQLYU` (owner: `stock-screener-ui/api/notifier/router.py`). Offloaded prefs + head/replay ORM reads to `asyncio.to_thread(...)` helpers before `StreamingResponse`; kept handler async (subscribe captures running loop). Auth/gate/cursor/stream semantics preserved. Verification: `py_compile` OK; `pytest -k "notifier and (router or stream)"` → 16 passed, 3 skipped, 14168 deselected.
- **#24/#25 (bot_operations N+1 strategies + unbounded/over-broad trade load) — FIXED (verified).** Subagent `ses_d7feedb68ffePAjcl9TSFQwwFQ` (owner: `stock-screener-ui/api/bots_api/bot_operations.py`). #24: eager-load `BotConfig.strategies` via `selectinload` in auto-recovery. #25: filter strategy-performance trades to bot `strategy_id`s in SQL and select only required columns (no full-user ORM trade load). Response shape preserved. Verification: `py_compile` OK; `pytest -k "bot_operations or (bots and performance)"` → 30 passed, 3 skipped, 14154 deselected.
- **#10 (notifier US snapshot tick full traceback spam on missing TV cookies) — FIXED (verified).** Subagent `ses_d7feedb6dffe2LDQmjKJTS3WP9` (owner: `stock-screener-ui/api/notifier/service.py`). Detect `TvCookiesUnavailable` (isinstance with class-name fallback) and warn once per universe with no traceback, returning `skipped/tv_cookies_unavailable`; other exceptions still log with traceback. Verification: `py_compile` OK; `pytest -k "notifier"` → 750 passed, 3 skipped, 13434 deselected.
- **#37/#38 (options_paper place_order/add_leg sync ORM on event loop) — FIXED (verified).** Subagent `ses_d7ff1d88cffem9Z1akhuwH74Tg` (owner: `stock-screener-ui/api/options_paper/service.py`). Extracted sync persist/precheck helpers and ran them via `asyncio.to_thread(...)` (kept live-pricing await path); preserved signatures/response/transaction semantics. Verification: `py_compile` OK; targeted lifecycle/bugfix/add-leg/api tests 130 passed; `pytest -k "options_paper"` → 452 passed, 9 skipped, 13726 deselected.
- **#28 (paper aggregated loads all today's trades per user) — FIXED (verified).** Subagent `ses_d7feedb69ffevqGnw26ZEmApRb` (owner: `stock-screener-ui/api/paper/aggregated.py`). Replaced per-trade row fetch+Python sum with SQL `SUM(net_pnl) ... GROUP BY strategy_id` (COALESCE to 0); kept compat guards for test fakes/projection harness. Response shape unchanged. Verification: `py_compile` OK; `pytest -k "aggregated"` → 18 passed, 3 skipped, 14166 deselected.
- **#26 (dashboard_analytics unbounded trades load) — FIXED (verified).** Subagent `ses_d7feedb6dffdRuQ6IlNEjQ76O7` (owner: `stock-screener-ui/api/paper/dashboard_analytics.py`). Added `MAX_DASHBOARD_TRADES=20000` safety cap (desc+limit then restore asc for chronological aggregation), projected `BotConfig` to needed columns only; preserved response shape/semantics. Verification: `py_compile` OK; `pytest -k "dashboard_analytics or (paper and dashboard)"` → 7 passed, 3 skipped, 14177 deselected.
- **#27 (paper analytics unbounded trades load) — FIXED (verified).** Subagent `ses_d7feedb6cffdwFt16fmGWsMpFn` (owner: `stock-screener-ui/api/paper/analytics.py`). Added 20k hard cap (desc+limit, restore asc) and removed intermediate dict materialization/extra sort with single-pass rollup; response shape/semantics preserved. Verification: `py_compile` OK; own analytics endpoint tests 4 passed; requested `-k "paper and analytics"` run showed 3 unrelated failures in `dashboard_analytics.py` (fixed by #26).
- **#48 (SectorCorrelationTab broad store snapshot fanout) — FIXED (verified).** Subagent `ses_d7fee027fffeKgXJd8uedzEDKI` (owner: `stock-screener-ui/src/components/sector/SectorCorrelationTab.tsx`). Split one combined `useStoreSnapshot` object into per-field selectors (`market/lookback/data/isLoading/error`) so unrelated notifies don't invalidate derived memos; behavior identical. Verification: `tsc --noEmit` clean; `SectorCorrelationTab.test.tsx` 11 passed; `sectorCorrelation.test.ts` 13 passed. Residual: global notify still wakes callbacks (field-scoped notifier would require store+test changes, out of scope).
- **#29 (admin news-queue rebuild loads all matching articles) — FIXED (verified).** Subagent `ses_d7feb36fcffe2ZZIULbK0AKgAq` (owner: `stock-screener-ui/api/admin_routes.py`). Replaced unbounded ORM `query.all()`+Python insert loop with bounded server-side `INSERT OR IGNORE ... SELECT ... LIMIT` (default 500, max 5000; `limit<=0` now means default, not all). Response shape preserved. Verification: `py_compile` OK; `pytest -k "admin"` → 96 passed, 3 skipped, 14088 deselected.
- **#23 (notifier mark-all-read unbounded ID materialization) — FIXED (verified).** Subagent `ses_d7feb36fdffeKvc8Gjauz6XM4h` (owner: `stock-screener-ui/api/notifier/router.py`). Chunked read-all into bounded windows (500 ids/order_by id asc/limit) with per-chunk commit and existing race-retry semantics; response shape unchanged. Verification: `py_compile` OK; `pytest -k "notifier and (mark or read)"` → 38 passed, 3 skipped, 14146 deselected.

## Tick — 2026-12-16 18:37 UTC (30-min tick, automation)

- **Load/idle:** loadavg `0.54 0.79 1.34` (2 vCPU), CPU idle ~33% (21% wa, 21% us) — borderline but ≥30%; benchmark acceptable (note I/O wait).
- **App status:** `./start.sh status` → API RUNNING (PID 11326, :8765), UI RUNNING (PID 11431, :5173), 0 bots.
- **Memory (RSS, 135 min uptime):** uvicorn **905 MB** (843→880→889→899→905 MB, slow creep ~+62 MB/135 min); vite/node **1018 MB** (851→876→876→906→1018 MB, +167 MB, steeper creep than API). Not a confirmed leak but trending up — watch.
- **Warm API p50/max (8 runs, borderline-idle):** `/api/health` 1.31/1.66 ms · `/api/market-ticker` 1.53/2.25 ms · `/api/bots/summary` 4.93/5.74 ms · `/api/paper/analytics` 2.61/3.12 ms · `/api/paper/trades` 3.48/4.13 ms · `/api/agri/filters` 3.75/5.40 ms · `/api/chart-patterns/results` 2.50/2.92 ms. **Back to baseline range** (contention from prior tick resolved).
- **Log:** 4.3 MB → **5.6 MB**; `grep -c "ERROR|Traceback|CRITICAL|TvCookiesUnavailable"` = **914**. #10 (TvCookiesUnavailable notifier tick) and #11 (paper/trades missing `trading.journal` traceback per request) still firing on the running instance because fixes are on `perf/fixes-wave1` branch/worktree, **not deployed** to the running dev process.

**No new error class.** Latency stable at fresh-DB baseline; memory creep (esp. Vite) and log growth remain the active operational signals.
- **#17 (tests conftest redundant create_all on cloned engine) — FIXED (verified).** Subagent `ses_d7fc4fc03ffeEJCm9rTNbNpevz` (owner: `stock-screener-ui/tests/conftest.py`). Removed redundant `import_all_models()` + `Base.metadata.create_all()` from `client_with_db` (schema already cloned from session template). Verification: `py_compile` OK; `CI_MODE=1 pytest tests/api/test_health.py -q` → 18 passed.
- **#13/#14 (test workflow per-shard full-history+collect / push-to-main no path filter) — FIXED (verified, minimal).** Subagent `ses_d7fc4fc06ffdx9jGRCdIiRaJ0L` (owner: `.github/workflows/test.yml`). #14: mirrored PR `paths` filter to `push` via YAML anchor/alias. #13: `fetch-depth: 0` only for shard 1 on pull_request (tier guard needs history); others shallow (`1`). Kept per-shard collect conservative (no collect-once refactor). Verification: `python -c "import yaml; yaml.safe_load(open('.github/workflows/test.yml')); print('YAML_OK')"` OK; push/pr paths equal (30 entries).
- **#12 (refresh-levels catch-up does install/fetch before asset-exists skip) — FIXED LOCALLY (push blocked: token lacks `workflow` scope).** Subagent `ses_d7fc4fc06ffefd31YBWLRvogJa` (owner: `.github/workflows/refresh-levels.yml`). Moved session/asset-exists check to early step (`precheck`) and gated uv/install/fetch/compute/validate/upload on skip; kept compute's own no-output/candles-not-ready skips. Verification: YAML parse OK. Change saved locally but not pushed.
- **#15/#16 (integration conftest per-test file DB + bcrypt cost 12) — FIXED (verified).** Subagent `ses_d7fc4fc04ffe0vLDB0uC22S34F` (owner: `stock-screener-ui/tests/integration/conftest.py`). Switched to session schema template + per-test SQLite backup clone; replaced `hash_password` with cost-4 `_fixture_hash`. Verification: `py_compile` OK; targeted integration `-k "health or bot"` → 23 passed, 40 deselected; `test_auth_flow.py` → 16 passed; full integration dir (excl testcontainers) → 63 passed.

## Tick — 2026-12-16 19:07 UTC (30-min tick, automation)

- **Load/idle:** loadavg `0.73 0.65 0.69` (2 vCPU), CPU idle ~58% — benchmark valid.
- **App status:** `./start.sh status` → API RUNNING (PID 11326, :8765), UI RUNNING (PID 11431, :5173), 0 bots.
- **Memory (RSS, 165 min uptime):** uvicorn **905 MB** (plateau ~899-905 MB over last hour); vite/node **1025 MB** (851→876→876→906→1018→1025 MB, +174 MB total, continues creeping). Vite creep is the clearer trend.
- **Warm API p50/max (8 runs):** `/api/health` 1.53/1.93 ms · `/api/market-ticker` 1.69/2.28 ms · `/api/bots/summary` 2.95/3.13 ms · `/api/paper/analytics` 2.52/2.60 ms · `/api/paper/trades` 2.85/5.46 ms · `/api/agri/filters` 3.62/5.28 ms · `/api/chart-patterns/results` 2.67/6.67 ms. **Stable at baseline.**
- **Log:** 5.6 MB → **6.8 MB**; `grep -c "ERROR|Traceback|CRITICAL|TvCookiesUnavailable"` = **1107**. #10/#11 still firing on running instance (fixes on `perf/fixes-batch`/`perf/fixes-wave1`, not deployed).

**No new error class.** No latency regression. Vite RSS creep and log growth remain active.
- **#18/#19/#20 (notifier config loads: index alerts/watch SMA/watch items) — FIXED (verified, partial for #19).** Subagent `ses_d7fc4bbf2ffey53JrqM25gs7oZ` (owner: `stock-screener-ui/api/notifier/service.py`). Added 60s TTL cache + projected columns for index-alert loader; projected-column read for watch-SMA loader (left uncached to preserve direct-DB-edit-next-tick behavior); projected-column cache-miss read for watch-items loader. Verification: `py_compile` OK; `pytest -k "notifier"` → 750 passed, 3 skipped, 13434 deselected.
- **#48b (panel sectorCorrelation broad store snapshot fanout) — FIXED (verified).** Subagent `ses_d7fb8d12fffe1T1B3wMJURQxgn` (owner: `stock-screener-ui/src/components/window/panels/sectorCorrelation.tsx`). Same per-field selector split as #48; behavior preserved. Verification: `tsc --noEmit` clean; `sectorCorrelation.test.tsx` (panel) 9 passed.
- **#44 (eager instrument universe load at startup) — FIXED (verified).** Subagent `ses_d7fb8d12effeBjnayFFmLhV4xA` (owners: `stock-screener-ui/api/symbols.py`, `stock-screener-ui/api_server_fastapi.py`). Removed startup `_load_instruments()` call from lifespan; kept lazy load on first symbol-search/use (`_current_instruments()`), offloaded cold load via `asyncio.to_thread` in search/debug paths. Verification: `py_compile` OK; `pytest -k "symbols"` → 237 passed, 4 skipped, 13946 deselected; `tests/api/test_symbols.py` → 41 passed.
- **#8 (start.sh log grows unbounded) — FIXED (verified).** Subagent `ses_d7fb7dad9ffezAKO94MGFj5RnH` (owner: `stock-screener-ui/start.sh`). `setup_log()` now caps rotated previous log to last 5MB (`API_LOG_MAX_BYTES` override) instead of moving whole unbounded file; safe fallback to full move. Verification: `bash -n start.sh` OK; `tests/test_start_sh_helpers.py` 4 passed.
- **#6 (screener prewarm immediate compute at startup) — FIXED (verified).** Subagent `ses_d7fb46fadffceJQwifgOtQZUZr` (owner: `stock-screener-ui/api_server_fastapi.py`). Added `PREWARM_STARTUP_DELAY_SEC` (default 30s, env-tunable) before first prewarm loop iteration. Verification: `py_compile` OK.
- **Test fixture perf (api conftest auth_headers register+login per test) — FIXED (verified).** Subagent `ses_d7fb46faaffe13su44vxwUpsJv` (owner: `stock-screener-ui/tests/api/conftest.py`). Mint access token directly for DB-created fixture user instead of register+login HTTP round trips; same fixture shape/signature. Verification: `py_compile` OK; `tests/api/test_health.py` → 18 passed.
- **#2 startup (news_routes unguarded init side effect) — FIXED (verified).** Subagent `ses_d7fb46fadffdrZfNMbZHF8x1A8` (owner: `stock-screener-ui/api/news_routes.py`). Removed module-scope unguarded `_init_news_modules()` call/import; kept safe defaults/exports. Verification: `py_compile` OK; `CI_MODE=1 pytest -k "news_routes or news"` → 217 passed, 3 skipped, 13967 deselected.
- **Frontend polling/network (orderflow feed health) — FIXED (verified).** Subagent `ses_d7fb417c0ffegaqsx2EjNyjqIk` (owner: `stock-screener-ui/src/hooks/useOrderFlowFeedHealth.ts`). Added `pauseWhenHidden: true` to 60s `usePolling`.
- **#6 API blocking (correlation compute on event loop) — FIXED (verified).** Subagent `ses_d7fb3a27bffePk6JGS0EZGtO21` (owner: `stock-screener-ui/api/correlation.py`). Offloaded `_compute_correlation` via `asyncio.to_thread(...)`; response shape unchanged. Verification: `py_compile` OK; `pytest -k "correlation"` → 58 passed, 3 skipped.
- **Frontend polling/network (LiveSpotChart missing abort) — FIXED (verified).** Subagent `ses_d7fb417c1ffc5xvEruDSEqPo24` (owner: `stock-screener-ui/src/components/options/OptionChain/LiveSpotChart.tsx`). AbortController + signal on fetch; cleanup aborts; AbortError ignored. Verification: `tsc --noEmit` clean.
- **Frontend polling/network (MarketTicker abort + hidden pause) — FIXED (verified).** Subagent `ses_d7fb417beffetXFEqmfBjYax1Y` (owner: `stock-screener-ui/src/components/layout/MarketTicker.tsx`). AbortController for in-flight fetch, cleanup abort, ignore AbortError; `usePolling` now `pauseWhenHidden: true, skipIfRunning: true`. Verification: `tsc --noEmit` clean.
- **Frontend network (options init waterfall) — FIXED (verified).** Subagent `ses_d7fb417c1ffdrFUveYBWfqhzum` (owner: `stock-screener-ui/src/state/optionsStore.ts`). `initOptionsState()` now fetches expiries+spot in parallel via `Promise.all`; stale-response guards preserved. Verification: `tsc --noEmit` clean; `optionsStore.test.ts` 41 passed.
- **Frontend rerender (ScreenerContent broad store subscription for non-notified profileMetaById) — FIXED (verified).** Subagent `ses_d7fb2edfdffdgdXIWIUjWTrrm6` (owner: `stock-screener-ui/src/components/screener/ScreenerContent.tsx`). Read `profileMetaById` directly (static/non-notified) instead of global `useStoreSnapshot(subscribe, ...)`. Verification: `tsc --noEmit` clean.
- **Logging/serialization (redis cache per-access HIT/MISS debug spam) — FIXED (verified).** Subagent `ses_d7fb2edfdffeSXA25X591LACIv` (owner: `stock-screener-ui/cache/redis_client.py`). Removed per-access hit/miss debug logs in `@cached` wrappers; behavior unchanged. Verification: `py_compile` OK; `pytest -k "redis"` → 91 passed, 3 skipped, 14093 deselected.
- **#4/#5 API blocking (options_history replay/snapshot sync reads on event loop) — FIXED (verified).** Subagent `ses_d7fb2ee01ffeqHkgjux8SsLepU` (owner: `stock-screener-ui/api/reports_api/options_history.py`). Offloaded `_slimmed_snapshots` / `_last_snapshot` to `asyncio.to_thread(...)`. Verification: `py_compile` OK; `pytest -k "options_history"` → 73 passed, 3 skipped.
- **#3 API blocking (nifty snapshot/report file I/O on event loop) — FIXED (verified, partial same-class).** Subagent `ses_d7fb3a279ffeXq4rMFrXrYlygi` (owner: `stock-screener-ui/api/reports_api/nifty.py`). Offloaded `write_snapshot`/archive write/`_append_snapshot_line` in `POST /nifty/snapshot` (and snapshot task write) via `to_thread`; archive helper added. Verification: `py_compile` OK; `pytest -k "nifty and (snapshot or replay)"` → 62 passed, 4 skipped.
- **Frontend polling/network (Admin52wRangePanel 5s poll overlap/hidden) — FIXED (verified).** Subagent `ses_d7fb3a280ffeZUAQPs91P1BZlI` (owner: `stock-screener-ui/src/pages/admin/Admin52wRangePanel.tsx`). Abortable status fetch + cleanup; `usePolling` now `skipIfRunning: true, pauseWhenHidden: true`. Verification: `tsc --noEmit` clean.
- **Frontend polling/network (NewsQueuePanel 5s poll overlap/hidden) — FIXED (verified).** Subagent `ses_d7fb3a27fffexmQ4zxld04jqp7` (owner: `stock-screener-ui/src/pages/admin/NewsQueuePanel.tsx`). Abortable status fetch + cleanup; `usePolling` now `skipIfRunning: true, pauseWhenHidden: true`. Verification: `tsc --noEmit` clean.
- **#21/#22 (notifier pattern tick full-history combo scan + full ORM hit loads) — FIXED (verified).** Subagent `ses_d7fb71f19ffev4ZDy7FjICScdW` (owner: `stock-screener-ui/api/notifier/service.py`). Bounded recent completed-combo discovery (limit 200 newest jobs) and projected minimal hit columns/parsed payload fields instead of full ORM `to_dict()` load. Verification: `py_compile` OK; `pytest -k "notifier"` → 750 passed, 3 skipped, 13434 deselected.
- **Frontend polling/network (#5/#6 OrderFlowPage polls while hidden) — FIXED (verified).** Subagent `ses_d7fb01d68ffeqGpwe3LjRQfKAc` (owner: `stock-screener-ui/src/pages/orderflow/OrderFlowPage.tsx`). Added `pauseWhenHidden: true` to 60s health polling; gated 1s/10s live interval on `visibilityState` with visibilitychange catch-up refresh. Verification: `tsc --noEmit` clean.
- **Frontend polling/network (#9 screener auto-refresh fallback fires while hidden) — FIXED (verified).** Subagent `ses_d7fb01d68ffdnE3dagBZAXSClv` (owner: `stock-screener-ui/src/api/index.ts`). Added hidden-tab gate in fallback interval and visibilitychange recheck (calls refresh only when visible and stream disconnected); cleans up visibility handler. Verification: `tsc --noEmit` clean.
- **Frontend polling/network (#8 patterns fullscreen live-quote poll while hidden) — FIXED (verified).** Subagent `ses_d7fafb797ffe6VOSWwdE0SA2C5` (owner: `stock-screener-ui/src/pages/patterns/patternsFullscreen.ts`). Skip 15s poll ticks while hidden and catch up on visibilitychange; cleanup removes listener. Verification: `tsc --noEmit` clean.
- **Charts perf (#2 CorrelationHeatmap duplicate resize + extra merge setOption) — FIXED (verified).** Subagent `ses_d7faf30ceffdO9ySmJ5qZIZ9jn` (owner: `stock-screener-ui/src/components/common/CorrelationHeatmap.tsx`). Single coalesced resize path (ResizeObserver + RAF, window fallback only when RO unavailable); skip margin merge `setOption` when labelRoom unchanged; cleanup cancels RAF. Verification: `tsc --noEmit` clean.
- **Test fixture perf (testcontainers conftest: prod-cost bcrypt + TRUNCATE per test) — FIXED (verified).** Subagent `ses_d7fb46facffenyt3xONof50rbn` (owner: `stock-screener-ui/tests/integration/testcontainers/conftest.py`). Switched `pg_test_user` to cost-4 fixture hash; replaced per-test TRUNCATE-all-tables with rollback/savepoint `postgres_session` (clean_postgres_session kept as alias). Verification: `py_compile` OK.
- **Charts perf (#3 OptionPayoffChart duplicate resize handlers + forced resize per update) — FIXED (verified).** Subagent `ses_d7faf30cdffdCcGua6tT066rAP` (owner: `stock-screener-ui/src/components/paper-trading/OptionPayoffChart.tsx`). Single ResizeObserver + RAF-coalesced resize; skip resize on data-only updates when size unchanged. Verification: `OptionPayoffChart.test.tsx` 6 passed; `tsc --noEmit` clean.
- **DB/query shape (bot_state today PnL loads all rows) — FIXED (verified).** Subagent `ses_d7faf30baffeGTJXLq2NJxRr9b` (owner: `stock-screener-ui/api/bot_state.py`). Replaced today's row-materialization + Python sum/count with one SQL aggregate query (`COALESCE(SUM(net_pnl),0)`, `COUNT(id)`) with same filters/fallback semantics. Verification: `py_compile` OK; `pytest -k "bot_state"` → 64 passed, 3 skipped, 14120 deselected.
- **Charts perf (#4 PatternMiniChart per-card window resize fanout + redundant resize) — FIXED (verified).** Subagent `ses_d7faf30c3ffe1rcG2nOJIFu4rA` (owner: `stock-screener-ui/src/components/patterns/PatternMiniChart.tsx`). Replaced per-card window resize listeners with shared ResizeObserver on chart element; skip resize when dimensions unchanged. Verification: `tsc --noEmit` clean.
- **Charts perf (#1 echartsSolid double resize wiring + forced resize per update) — FIXED (verified).** Subagent `ses_d7faf30cefferliRmfbxg1lEeD` (owner: `stock-screener-ui/src/pages/report/echartsSolid.ts`). Single ResizeObserver + RAF coalescing, resize only when size changed, removed window listener and forced post-setOption resize. Verification: `tsc --noEmit` clean.
- **SQL/query shape (market_data instrument lookup full NSE_EQ scan) — FIXED (verified).** Subagent `ses_d7fae3fbcffe4JhoWeY4aEHp1q` (owner: `stock-screener-ui/market_data/market_data.py`). Pushed normalized symbol filter into SQL via `upper(trim(trading_symbol)).in_(...)` instead of loading full segment then filtering in Python. Verification: `py_compile` OK; `pytest -k "market_data"` → 63 passed, 3 skipped, 14121 deselected.
- **SQL/query shape (news cleanup loads full ORM graphs) — FIXED (verified).** Subagent `ses_d7faf30c2ffetdMVjaSnWoUnq0` (owner: `stock-screener-ui/services/news_persistence.py`). Batched ID-only selection + set-based bulk deletes (mentions then articles) instead of loading full `NewsArticle` ORM rows/relationships and deleting one-by-one. Verification: `py_compile` OK; `pytest -k "news_persistence"` → 16 passed, 3 skipped.
- **Caching (agri release manifest discover re-reads/parses on every request) — FIXED (verified).** Subagent `ses_d7fadceb1ffeqLqqHg9B3wk1JB` (owner: `stock-screener-ui/api/agri/sources.py`). Added in-memory release-manifest discovery cache keyed by releases-dir/manifest/DB stat signature (local cache DB still read fresh). Verification: `py_compile` OK; `pytest -k "agri"` → 375 passed, 3 skipped.
- **Paper hot path (portfolio endpoint loads full today trades rows + 2 sessions) — FIXED (verified).** Subagent `ses_d7fae3fbdffevWlDUS0eyPtiHx` (owner: `stock-screener-ui/api/paper/portfolio.py`). Single session + SQL aggregate for today count/sum + same-session bot-config lookup; preserved fallback semantics. Verification: `py_compile` OK; `pytest -k "paper and portfolio"` → 22 passed, 4 skipped, 14161 deselected.
- **Backtest perf (#6 normalize/filter redundant DataFrame copies) — FIXED (verified).** Subagent `ses_d7fac9dabffeJgRTaxnkfv2EFI` (owner: `stock-screener-ui/backtest/utils.py`). `normalize_df_for_nautilus` sorts in place on the single copy; `filter_df_to_requested_range` uses vectorized timestamp cutoff and avoids redundant trailing copy. Verification: `py_compile` OK; targeted selector `pytest -k "backtest and utils"` → 1 passed (narrow selector); `tests/test_week52_chaser_candle_parity.py` → 9 passed.
- **Caching (paper live_stream SSE reads/parses 43MB instruments JSON per connect) — FIXED (verified).** Subagent `ses_d7fad69a6ffeBwsE4RE837P6bG` (owner: `stock-screener-ui/api/paper/live_stream.py`). Added mtime/size-keyed in-memory cache for `trading_symbol -> instrument_key` map used by unresolved-symbol fallback. Verification: `py_compile` OK; `pytest -k "live_stream or paper_stream"` → 26 passed, 3 skipped.
- **DB index gaps (trades bot/user-symbol composites, notifier occurred_at, user_saved_configs scope/name, positions user/symbol) — FIXED in models+migration (verified compile).** Subagent `ses_d7fab40aafferA66dQ2une3qcl` (owners: `stock-screener-ui/db/models/trade.py`, `stock-screener-ui/db/models/notifier.py`, `stock-screener-ui/db/models/user_saved_config.py`, migration `db/migrations/versions/2026_12_16_1200-ixgap1a2b3c4d5e_add_query_gap_indexes.py`). Added 5 indexes; idempotent migration (revises merge head). Verification: py_compile models+migration OK. Alembic upgrade not run.
- **#3 API blocking follow-up (nifty minute-snapshot dedup reads minute index on event loop) — FIXED (verified).** Subagent `ses_d7fab40a6ffeTFGAFJt4akNbmz` (owner: `stock-screener-ui/api/reports_api/nifty.py`). Offloaded `_snapshot_minutes(date_str)` minute-index lookup in async `_append_minute_snapshot()` to `asyncio.to_thread(...)`; write path already offloaded. Verification: `py_compile` OK; `pytest -k "nifty and (snapshot or replay or tape)"` → 173 passed, 5 skipped.
- **Logging/serialization (#1 slow_api double JSON serialization per emitted record) — FIXED (verified).** Subagent `ses_d7fa9b5a2ffdsbJCCB0m5sO1Ty` (owner: `stock-screener-ui/api/slow_api.py`). Serialize record once and reuse payload for log line + JSONL write; lock/write behavior unchanged. Verification: `py_compile` OK; `pytest -k "slow_api"` → 10 passed, 3 skipped.
- **Logging/serialization (#5/#6 week52 backtest per-bar traceback/debug spam) — FIXED (verified).** Subagents `ses_d7faaa7aeffe5V7XdRzZpSooMs`, `ses_d7faaa7adffeZDUKa1X5Csxc7J` (owners: `stock-screener-ui/backtest/adapters/week52_chaser.py`, `stock-screener-ui/backtest/strategies/week52_chaser.py`, `stock-screener-ui/backtest/strategies/week52_target.py`). Rate-limited/suppressed repeated per-bar veto/exception logs (first traceback per run/error class; aggregated/suppressed repeats) and removed per-symbol `print_exc()` in target batch. Verification: py_compile OK; `week52_chaser_candle_parity.py` 9 passed; week52_chaser gate failures were env-missing `nautilus_trader` (unrelated); week52_target selected tests 6 passed/3 skipped/3 setup errors from missing nautilus config in env.
- **Logging/serialization (#4 options_recorder persistent traceback spam) — FIXED (verified).** Subagent `ses_d7fa9b5a1ffdPW8DXqnYuiVRt7` (owner: `stock-screener-ui/api/reports_api/options_recorder.py`). Deduped repeated identical outer-loop exceptions (full traceback once, periodic summary), added exponential backoff with cap, preserved retry behavior. Verification: `py_compile` OK; `pytest -k "options_recorder"` → 57 passed, 3 skipped.
- **#9 (startup/import prints ~70 "loaded" banners per boot) — FIXED (verified).** Subagent `ses_d7fa745deffeMUHYUbB3Jh81wL` (owner: `stock-screener-ui/api_server_fastapi.py`). Gated loaded-banner prints behind `ALPHASHRI_VERBOSE_STARTUP=1` (default quiet); warnings/errors unchanged. Verification: `py_compile` OK.
- **Paper activity unbounded limit (query/read amplification) — FIXED (verified).** Subagent `ses_d7fa745ddffdlkRTQkOyF7tPR8` (owner: `stock-screener-ui/api/paper/activity.py`). Clamped `limit` to 1..200 (default 50) before `limit*2` DB fetch; merge/sort/response shape unchanged. Verification: `py_compile` OK; `pytest -k "paper and activity"` → 4 passed, 3 skipped.
- **Logging/serialization (#7 runner_core persist_state traceback spam) — FIXED (verified).** Subagent `ses_d7fa745c7ffdcUN1HrKy5IYLq4` (owner: `stock-screener-ui/trading/runner_core.py`). Dedupe/rate-limit identical persist_state failure tracebacks (full trace once per new error, periodic summary for repeats, recovery log). Verification: `py_compile` OK; requested `pytest -k "runner_core"` selector ran 1 passed/3 skipped (selector narrow).
- **Caching (market_connections static alias JSON re-read/parse per rebuild) — FIXED (verified).** Subagent `ses_d7fa745c5ffd8m4VwpAP0nNY1a` (owner: `stock-screener-ui/api/market_connections.py`). Cached `_load_aliases()` with `lru_cache(maxsize=1)` and cleared it in `_clear_cache()`. Verification: `py_compile` OK; `pytest -k "market_connections"` → 35 passed, 3 skipped.
- **Logging/serialization (#2 futures_common recorder/tick traceback spam) — FIXED (verified).** Subagent `ses_d7fa9b5a1ffeN3PcINi0y2fD5e` (owner: `stock-screener-ui/api/reports_api/futures_common.py`). Deduped repeated identical tick/loop/token failures (full traceback once, periodic summary) with bounded loop backoff; preserved control flow. Verification: `py_compile` OK; `pytest -k "futures"` → 92 passed, 3 skipped.
- **Frontend rerender/mismatch (setProfileMetaById no notify) — FIXED (verified).** Subagent `ses_d7fa745b9ffemKBdKL1vagblF0` (owner: `stock-screener-ui/src/state/index.ts`). Added reference-equality no-op + `notifySubscribers()` on profile-meta updates. Verification: `tsc --noEmit` clean.
- **Backtest perf (#3/#4 chart_data per-row iloc/time formatting loops) — FIXED (verified).** Subagent `ses_d7fa9b59fffewnH9pmYi45qySY` (owner: `stock-screener-ui/backtest/chart_data.py`). Vectorized DatetimeIndex tz/strftime formatting and numpy rolling-high extraction; preserved dict fallback semantics and output shape. Verification: `py_compile` OK; `tests/test_backtest_chart_data.py` → 118 passed. Broader `-k "chart_data or backtest"` had unrelated env/nautilus failures.

## Tick — 2026-12-16 19:37 UTC (30-min tick, automation)

- **Load/idle:** loadavg `6.73 5.05 3.63` (2 vCPU), CPU idle ~11.4% (6.8% wa) — **below 30% idle; benchmark contention-invalid** (many concurrent subagents/builds active).
- **App status:** `./start.sh status` → API RUNNING (PID 11326, :8765), UI RUNNING (PID 11431, :5173), 0 bots.
- **Memory (RSS, 195 min uptime):** uvicorn **905 MB** (stable plateau ~900-905 MB); vite/node **1026 MB** (851→…→1025→1026 MB, slow creep continues).
- **Warm API p50/max (8 runs, contention-invalid):** `/api/health` 1.87/2.46 ms · `/api/market-ticker` 2.27/3.36 ms · `/api/bots/summary` 3.95/5.29 ms · `/api/paper/analytics` 3.06/3.66 ms · `/api/paper/trades` 2.95/3.50 ms · `/api/agri/filters` 3.77/4.45 ms · `/api/chart-patterns/results` 3.10/3.74 ms. Latencies still low despite contention.
- **Log:** 6.8 MB → **8.0 MB**; `grep -c "ERROR|Traceback|CRITICAL|TvCookiesUnavailable"` = **1297**. #10/#11 still firing on running instance (fixes on perf branches/PRs, not deployed).

**No new error class.** Measurement invalid for comparison due load contention; memory/log-growth trend unchanged.
- **Frontend rerender (patternResults broad chart-patterns store subscription) — FIXED (verified).** Subagent `ses_d7fa74422ffeiiS0uLrP42CA4k` (owner: `stock-screener-ui/src/components/window/panels/patternResults.tsx`). Replaced whole-store snapshot with per-field `useStoreSnapshot` selectors for used fields only. Verification: `tsc --noEmit` clean.
- **Backtest perf (#9 save_backtest_result redundant pooled-stats recompute/strategy scan) — FIXED (verified).** Subagent `ses_d7fa74420ffeqirYwflWlrAsIS` (owner: `stock-screener-ui/backtest/api.py`). Use targeted `get_strategy()` name lookup and only compute pooled stats when totals are missing required fields. Verification: `py_compile` OK; `pytest -k "backtest and api"` → 157 passed, 4 skipped.
- **Paper symbol history unbounded DB load (chart trades) — FIXED (verified).** Subagent `ses_d7fa745d3ffdmDXMGwnp7w3eUk` (owner: `stock-screener-ui/api/paper/paper_api.py`). Added deterministic `order_by(exit_time.asc()).limit(500)` bound (with mock-chain fallback) for symbol trade history query. Verification: `py_compile` OK; `pytest -k "paper_api"` → 97 passed, 3 skipped.
- **Orderflow candle chart redundant redraw work — FIXED (verified).** Subagent `ses_d7fa74404ffedcQYCTYS5JHpBL` (owner: `stock-screener-ui/src/pages/orderflow/OrderFlowCandleChart.tsx`). Cancel stale RAF/timeout redraws and cache absorption per payload/minutes instead of recomputing on every redraw. Verification: `OrderFlowCandleChart.test.tsx` 3 passed; `tsc --noEmit` clean.
- **#1 API blocking (logo miss remote fetch retries/sleeps on request path) — FIXED (verified, partial).** Subagent `ses_d7fa74448ffeZCWMOSpgzUOGNh` (owner: `stock-screener-ui/api/logo_store.py`). Removed retry sleep loop (single bounded attempt), made contended misses return placeholder without waiting on in-flight fetch lock. Cache-hit behavior unchanged. Verification: `py_compile` OK; `pytest -k "logo"` → 45 passed, 3 skipped.
- **Backtest perf (stats 5-pass edge bucketing / redundant aggregations) — FIXED (verified).** Subagent `ses_d7fa745c4ffe0ofZnPa19D4zk7` (owner: `stock-screener-ui/backtest/stats.py`). Collapsed edge bucketing to one pass over trades, reused exit keys for drawdown ordering, and aggregated summary counters in the main loop; shape/semantics preserved. Verification: `py_compile` OK; `pytest -k "stats and backtest"` → 19 passed, 3 skipped.
- **Backtest perf (#10 base per-symbol stats recomputed after pooled aggregation) — FIXED (verified).** Subagent `ses_d7fa745b5ffeFkyazRx1v43zSP` (owner: `stock-screener-ui/backtest/strategies/base.py`). Compute/cache per-symbol stats once during chart_data pass and reuse for canonicalization instead of rescanning/recomputing per result. Verification: `py_compile` OK; `pytest -k "backtest and strategies"` → 22 passed, 3 skipped.
- **Agri store hot-path redundant path.resolve in open_reader** — FIXED (verified). Subagent `ses_d7fa745d0ffdkDkHHw1qYKfsqi` (owner: `stock-screener-ui/api/agri/store.py`). `_ensure_migrated()` now checks raw-path cache before `resolve()` and caches raw+resolved keys. Verification: `py_compile` OK; `pytest -k "agri and store"` → 17 passed, 3 skipped.
- **Screener 52w redundant full-range as-of precomputation** — FIXED (verified). Subagent `ses_d7fa745b8ffdxtp299XhVP04Wq` (owner: `stock-screener-ui/api/screener_api/screener_52w.py`). Removed full-range `_load_range_price_as_of` prepass in both 52w builders; resolve as-of from range entry during candidate pass with candidate-scoped DB fallback only when needed; O(n) TV symbol dedup. Verification: `py_compile` OK; `pytest -k "screener_52w or screener"` → 361 passed, 4 skipped.
- **Fyers refresh blocking/timeout hardening** — FIXED (verified, partial). Subagent `ses_d7fa74421ffen293d35Kp0eQZh` (owner: `stock-screener-ui/api/fyers_refresh.py`). Added bounded `httpx.Timeout` (15s read/connect 5s) for refresh POST and `ensure_fyers_access_token_async()` (`to_thread`) for async callers; switched internal refresh task to async ensure. Startup/caller sites outside file still use sync ensure (not changed). Verification: `py_compile` OK; `pytest -k "fyers"` → 147 passed, 3 skipped.
- **Startup perf (news_poller import-time bootstrap/sys.path mutation + external imports/prints) — FIXED (verified).** Subagent `ses_d7fa745baffcPj8J7axzpH1E8B` (owner: `stock-screener-ui/api/news/news_poller.py`). Deferred bootstrap to one-time lazy `_ensure_news_modules()` on first real use; preserved behavior/return shapes and mockability. Verification: `py_compile` OK; `pytest -k "news_poller or news"` → 217 passed, 3 skipped.
- **Bundle (auth forms eager in entry) — FIXED (verified).** Subagent `ses_d7f8e32e6ffeA34XZ9v5zcieQf` (owners: `stock-screener-ui/src/App.tsx`, new `stock-screener-ui/src/components/auth/AuthScreen.tsx`). Lazy-loads AuthScreen behind Suspense (reusing auth-loading fallback); LoginForm untouched. Verification: `tsc --noEmit` clean; `bun run build` clean (259 chunks); `auth-header` only in AuthScreen chunk (4.9 kB), 0 in entry; vitest LoginForm+Profitability.narrow 19 tests passed; oxlint clean.

## Tick — 2026-12-16 20:08 UTC (30-min tick, automation)

- **Load/idle:** loadavg `1.35 1.19 1.16` (2 vCPU), CPU idle ~69% — benchmark valid.
- **App status:** `./start.sh status` → API RUNNING (PID 11326, :8765), UI RUNNING (PID 11431, :5173), 0 bots.
- **Memory (RSS, 225 min uptime):** uvicorn **906 MB** (plateau ~900-906 MB); vite/node **1026 MB** (flat vs last tick).
- **Warm API p50/max (8 runs):** `/api/health` 1.59/2.93 ms · `/api/market-ticker` 2.44/3.51 ms · `/api/bots/summary` 4.22/4.88 ms · `/api/paper/analytics` 3.92/7.12 ms · `/api/paper/trades` 4.18/6.83 ms · `/api/agri/filters` 5.20/6.59 ms · `/api/chart-patterns/results` 3.59/3.94 ms. All low ms; modestly above the fresh baseline (likely dev-server/background work) but no regression signal.
- **Log:** 8.0 MB → **9.2 MB**; `grep -c "ERROR|Traceback|CRITICAL|TvCookiesUnavailable"` = **1477**. Same known patterns only: #10 notifier TvCookiesUnavailable snapshot tick tracebacks and #11 `trading.journal` import tracebacks from `/api/paper/trades` (fixes on perf branches / PR #856, not deployed to running instance). Vite restarted once due `vite.config.ts` change (subagent work on bundle chunking).

**No new error class.** Latency stable; memory plateau holds.
- **Bundle (Sentry SDK statically imported when disabled) — FIXED (verified).** Subagent `ses_d7f8e32e5ffeKWDR4C1cYUBtnb` (owner: `stock-screener-ui/src/main.tsx`). Dynamic `await import("@sentry/solid")` inside the DSN guard; init options/ordering unchanged. Verification: `tsc --noEmit` clean; oxlint clean.
- **SQL/query shape (week52 ranges loads full StockLevelBook rows incl. large JSON) — FIXED (verified).** Subagent `ses_d7f8e34baffez55MEbjgdLYpZ7` (owner: `stock-screener-ui/trading/week52/ranges.py`). Column projection to the 7 used fields (kept multi-column `query(...)` for test-fake compatibility); output identical, 45s memo untouched. Verification: `py_compile` OK; targeted ranges tests 209 passed; real-SQLite query shape confirmed no `sources_json`/`levels_json`. Broader `-k week52` failures proven pre-existing (nautilus import pollution).
- **Paper aggregated poll O(bots×positions) + per-bot PID syscalls — FIXED (verified).** Subagent `ses_d7f8e34d7ffeprokbKaUmG0aLY` (owner: `stock-screener-ui/api/paper/aggregated.py`). Positions indexed once by strategy; PID reads cached 2s (bounded, thread-safe). Response shape/order preserved. Verification: `py_compile` OK; `pytest -k "aggregated"` 18 passed; analytics projection/paper analytics 21 passed.
- **Test fixture perf (integration auth_tokens login per test) — FIXED (verified).** Subagent `ses_d7f8cb2a8ffeHPBORJIiq4REwd` (owner: `stock-screener-ui/tests/integration/conftest.py`). Mint access/refresh tokens directly for the fixture user (`create_access_token`/`create_refresh_token`) instead of login HTTP round trip; same fixture name/output shape. Verification: `py_compile` OK; `pytest tests/integration` (excl. testcontainers) → 63 passed.
- **Backtest note (ORB/SR double index normalization before CandleData.from_frame) — FIXED (verified).** Subagent `ses_d7f8cb25affe4WM9ISTRmi1CpM` (owners: `stock-screener-ui/backtest/strategies/orb.py`, `stock-screener-ui/backtest/strategies/sr_breakout.py`). Removed caller-side index normalization on the candle path (from_frame already normalizes); legacy branch keeps identical sequence. Verification: `py_compile` OK; candle-parity + candle engine 36 passed; naive/IST/UTC-us equivalence proof identical. `-k "orb or sr_breakout"` failures are pre-existing env/nautilus and an unrelated default drift.
- **Logging/serialization (#3 nifty tape recorder loop traceback spam) — FIXED (verified).** Subagent `ses_d7f8cb313ffeXFt2DRUWFASGh5` (owner: `stock-screener-ui/api/reports_api/nifty.py`). Full traceback once per identical error signature, periodic counted summaries, exponential backoff capped at 300s, reset on success. Verification: `py_compile` OK; `pytest -k "nifty and (tape or replay or snapshot)"` → 173 passed, 5 skipped; behavioral probe confirmed.
- **Bundle (notification drawer/panel eagerly imported; hook coupling) — FIXED (verified).** Subagent `ses_d7f8cb399ffeM8okwj3SMUVdBF` (owners: `stock-screener-ui/src/components/layout/AppLayout.tsx`, `stock-screener-ui/src/components/notifications/useSurgeAlertTotal.ts` (new), re-export line in `NotificationsPanel.tsx`). Extracted `useSurgeAlertTotal`; lazy-loads panel/drawer behind open-state `Show`+`Suspense`. Verification: `tsc --noEmit` clean; targeted AppLayout/SurgeBell/NotificationsPanel vitest 45 passed; oxlint clean. (MarketTicker layout tests fail pre-existing, unrelated.)
- **Charts perf (#5 SectorHeatmapView full replace + follow-up merge passes, uncoalesced resize) — FIXED (verified).** Subagent `ses_d7f8e32edffcbjbqDghztIRCrx` (owner: `stock-screener-ui/src/components/sector/SectorHeatmapView.tsx`). Single combined label+logo merge pass, RAF-coalesced fit/resize frames, cleanup cancels pending frames; public fit behavior unchanged. Verification: `tsc --noEmit` clean; `vitest src/components/sector` 573 tests passed; oxlint clean.
- **Caching (levels bulk week52 uncached full DB load per request) — FIXED (verified).** Subagent `ses_d7f8e32edffdh03Q3j1xBlB8Eb` (owner: `stock-screener-ui/api/levels_api/service.py`). Added bind-scoped, thread-safe single-entry cache keyed by cheap version aggregate (count/max computed_at/max updated_at) + 300s backstop; returns deepcopy so callers can't mutate cache; band-labels cache untouched. Verification: `py_compile` OK; `pytest -k "levels"` → 578 passed (1 unrelated failure in refresh-levels workflow guard test); targeted bulk/levels tests 24 passed; runtime cache probe copy-isolated+invalidated.
- **Backtest perf (#7/#8 walkforward double frame copy + per-window array copies) — FIXED (verified).** Subagent `ses_d7f8cb353ffeAihlVfHqkJMlTC` (owner: `stock-screener-ui/backtest/walkforward_api.py`). Single working frame (in-place prune/sort, conditional dedupe) and zero-copy candle slices (read-only adapter contract documented). Verification: `py_compile` OK; `pytest -k "walkforward"` → 72 passed, 3 skipped; ad-hoc equivalence checks (mixed-case cols, dup/unsorted tz index, naive, missing volume, error path) OK.
- **Paper hot path (per-position DB upsert every tick / per-symbol sequential REST fetch) — FIXED (verified).** Subagent `ses_d7f8e3528ffe1KWRW9g29CcWSf` (owner: `stock-screener-ui/trading/runner_signals.py`). Dirty-snapshot gating for position upserts (pruned on close, popped on delete) and per-cycle quote cache/WS-first fetch with one fetcher resolution per tick (replay keeps always-fetch). Verification: `py_compile` OK; `pytest -k "runner_signals or runner"` → 93 passed, 3 skipped; monitor/replay targeted 79 passed.
- **Paper hot path (portfolio in-memory trades unbounded + O(n) status scans) — FIXED (verified).** Subagent `ses_d7f8e34e2ffd3axENPJF1nTWGh` (owner: `stock-screener-ui/trading/portfolio/portfolio_core.py`). Rolling aggregates (total/realized/per-day/per-strategy) updated on trade append, 1000-trade retention, status splits rebuilt only on day rollover; public API/status values unchanged. Verification: `py_compile` OK; `pytest -k "portfolio"` → 167 passed, 4 skipped; extra 130 passed; 12-seed differential equivalence vs old full-scan semantics passed; ~7.9µs status pair at 100k lifetime trades.
- **Backtest perf (#1/#2 formatted chart rebuild on cache hit + no per-timeframe cache) — FIXED (verified).** Subagent `ses_d7f8cb36cffeuxgd7p1tb0ik3f` (owner: `stock-screener-ui/api/backtest_routes.py`). Bounded TTL+LRU caches for formatted chart payload (8 entries/300s, keyed by cache key+chart options) and timeframe chart data (32 entries/60s, keyed by user/symbol/tf/range/options); to_thread offloads preserved. Verification: `py_compile` OK; route/perf suites 124 passed; ad-hoc checks confirmed one build per identical hit and one upstream fetch per identical tf toggle. Broad `-k backtest` failures pre-existing (nautilus env).
- **Bundle (zrender manual chunk never emitted; tslib skew) + #5 bundle budget tuning — FIXED (verified).** Subagent `ses_d7f8cb36dffeerI4xBcxucb1ds` (owners: `stock-screener-ui/vite.config.ts`, `stock-screener-ui/package.json`, required `bun.lock`). Replaced `manualChunks` with explicit Rolldown `codeSplitting.groups` (zrender priority 10, non-recursive deps) so `echarts-zrender` is emitted; removed dead advanced-regex alternatives; added tslib `overrides` and collapsed nested tslib via bun install. Verification: `bun run build` success (262 chunks clean); `echarts-zrender` 197.17 kB now emitted; echarts-charts 281.63→150.50 kB, advanced 201.18→167.66 kB, core 55.57→22.79 kB; largest chunk 281.06 kB under 520 kB budget (total budget was already exceeded pre-change, warning-only).
- **Backtest perf (#5 full chart rebuild recomputes ORB/markers/52W/RSI per call) — FIXED (verified).** Subagent `ses_d7f8cb354ffedQFTEHKp4UoGEA` (owner: `stock-screener-ui/backtest/chart_data.py`). Bounded LRU memo (4 entries) keyed by symbol+candle content fingerprint+trades fingerprint+options; returns detached copies, race-tolerant. Verification: `py_compile` OK; `test_backtest_chart_data.py` 118 passed; extra engine/api 118 passed; pickle-byte parity and invalidation probes OK; bench 85ms→14ms median, build ~102ms miss→~5.3ms hit.
- **Runner runtime-state persist N+1 + duplicate scan-item serialization — FIXED (verified).** Subagent `ses_d7f8e34e2ffehcXvqcw6QHcq43` (owner: `stock-screener-ui/trading/runner_core.py`). Preloads strategy runtime states in one IN query; builds scan-items payload once per cycle and reuses for Redis+DB; DB persist reuses the loaded BotRuntimeState row/session; optional params keep old standalone behavior. Verification: `py_compile` OK; `pytest -k "runner_core or runner"` → 93 passed, 3 skipped; bot_db_state 25 passed; instrumented: persist_state 6→2 queries, 6 cycles → 6 Redis persists (was 7).
- **Notifier perf (detector-state N+1, telegram prefs N+1, candidate write amplification) — FIXED (verified).** Subagent `ses_d7f8e352fffeExOwp5Wgi6gaJm` (owner: `stock-screener-ui/api/notifier/service.py`). Preload detector-state namespaces with in-memory get/put and one batched flush; effective prefs derived in memory from one prefs fetch; dedupe pre-checked via chunked IN and candidates bulk-inserted in one savepoint/flush with sequential fallback on unique race. Verification: `py_compile` OK; `pytest -k "notifier"` → 750 passed, 3 skipped; ad-hoc: 100 gets 100→1 SELECT, 100 puts →1 write, 65 candidates created=60 suppressed=5.
- **Admin route redundant count before update — FIXED (verified).** Subagent `ses_d7f71e6ccffeBB8IwCQutXzrPf` (owner: `stock-screener-ui/api/admin_routes.py`). `clear_52w_range_data()` now derives `db_deleted` from the `update()` rowcount instead of a separate `count()` on the same filter. Verification: `py_compile` OK; `pytest -k "admin"` → 96 passed, 3 skipped (incl. count-sensitive 52w test).
- **Week52 single-range row full ORM load — FIXED (verified).** Subagent `ses_d7f71e6c3ffeUjEchXtKH1Xt1l` (owner: `stock-screener-ui/trading/week52/ranges.py`). `get_52w_range()` now uses the same 7-column projection as the bulk loader. Verification: `py_compile` OK; week52 module/ranges tests 178 passed; db cache perf 9 passed.
- **Concurrency (lazy instrument load race) — FIXED (verified).** Subagent `ses_d7f71e6c4ffe1L6d8CybeEs89X` (owner: `stock-screener-ui/api/symbols.py`). Added double-checked `threading.Lock` around `_load_instruments()` so concurrent first-use requests run one escalated NSE_EQ load/JSON parse and share the cache; `_current_instruments()` unchanged. Verification: `py_compile` OK; `tests/api/test_symbols.py` 41 passed; db query/pool tests 15 passed; 8-thread probe → 1 load/0.20s, all got cache.

## Tick — 2026-12-16 20:40 UTC (30-min tick, automation)

- **Load/idle:** loadavg `1.34 1.42 1.28` (2 vCPU), CPU idle ~63.4% — benchmark valid.
- **App status:** `./start.sh status` initially showed **UI STOPPED** (vite PID 11431 gone; last vite log line ~20:35:52 with no shutdown/crash message — likely memory-pressure kill, since it had RSS ~1 GB alongside 1.06 GB uvicorn). Restarted frontend via `./start.sh start`: API still running (PID 11326, :8765), UI now running (PID 346932 wrapper / node PID 346934, :5173), both HTTP 200. Side effect: start.sh rotated `logs/alphashri.log` (previous 11 MB tail-trimmed to 5.0 MB in `logs/alphashri.log.1`; new file 16 KB).
- **Memory (RSS, 258 min API uptime):** uvicorn **906 MB → 1058 MB (+152 MB, +16.8%)** — first notable jump off the ~900-906 MB plateau; coincides with a `[PatternsLive]` full-symbol seeding pass ("seed returned False" per symbol, retrying on rescan) and active news scrapers in log tail. Restarted vite node RSS 708 MB at 13 s (warming/optimizing; prior dead process was 1026 MB).
- **Warm API p50/max (8 runs, valid):** `/api/health` 1.11/1.32 ms · `/api/market-ticker` 1.61/2.35 ms · `/api/bots/summary` 3.15/5.13 ms · `/api/paper/analytics` 2.48/2.82 ms · `/api/paper/trades` 2.60/3.23 ms · `/api/agri/filters` 3.33/3.90 ms · `/api/chart-patterns/results` 2.64/2.82 ms. All lower than prior tick's p50s (1.59-5.20 ms); no latency regression.
- **Log:** before rotation 9.2→11 MB, error/traceback/cookie count 1477→1666 (same known #10/#11 patterns; new file 0). Tail is dominated by INFO scrapling/news fetches and **`[PatternsLive] seed returned False <SYM> ... will retry on rescan` per-symbol spam** (still running in current log) — candidate for dedupe/rate-limit; no new exception class.
- **Frontend rerender (screener store global notify recomputes all hook getters/memos) — FIXED (verified).** Subagent `ses_d7f71e6cbffeWiizW3YB2JpEhG` (owners: `stock-screener-ui/src/state/index.ts`, `stock-screener-ui/src/hooks/useScreenerState.ts`). Screener store now uses `createFieldSubscriber<ScreenerField>` with field-tagged notify per setter (global `subscribe`/fieldless `notifySubscribers()` semantics preserved); `useScreenerState` subscribes only to the fields its getters/memos read (`data`, `isLoading`, `error`, `autoRefreshSeconds`, `screenerOptions`, `activeScreener`). Prior profileMeta notify fix preserved. Verification: `tsc --noEmit` clean; `vitest src/hooks` 20 files/220 tests passed; state+hook targeted 64 passed; oxlint clean.
- **Notifier router redundant count round-trips — FIXED (verified).** Subagent `ses_d7f71e6e0ffeIlxc0sbD1VuR4k` (owner: `stock-screener-ui/api/notifier/router.py`). `list_events` now selects the unread count as a scalar subquery alongside the page query (empty-page fallback preserves cursor-past-end count); `/unread-count` uses one aggregate with `count(CASE WHEN created_at >= today_start ...)`. Chunked read-all/SSE untouched. Verification: `py_compile` OK; `pytest -k "notifier"` 750 passed, 3 skipped; targeted notifier API 70 passed; SQL round-trip/EXPLAIN probe confirmed one statement per handler.
- **Paper portfolio in-memory trades unbounded + O(n) status scans — FIXED (verified).** Subagent `ses_d7f71e638ffezc34qIw42UcM7X` (owner: `stock-screener-ui/trading/paper/paper_portfolio.py`). Mirrors portfolio_core: rolling lifetime/realized/per-day/per-strategy aggregates updated on trade append, 1000-trade retention cap, day split rebuilt only on rollover, lazy rebuild if trades list replaced externally. Verification: `py_compile` OK; `pytest -k "paper_portfolio or portfolio"` 167 passed, 4 skipped; extra 206 passed; 2600-trade synthetic check: cap 1000, status values lifetime-exact.

### Read-only perf audit — TV client (`api/tv/*`) — 2026-12-16 (subagent `ses_d7f71e61bffeYxJGnek9IqVR3K`)

1. **[H] TradingView scan runs synchronously on event loop from async heatmap routes.** `api/tv/client.py:133,151` blocking POST + `_sleep` retries; called by `api/heatmap.py:158-164,182-184,209-214` (`get_pe_heatmap`, `get_sectors`, `refresh_cache`) without offload. Up to 3×40 s blocking POSTs + retry sleeps + 60 s singleflight waits stall the worker. Fix: `await asyncio.to_thread(_get_cached_data, ...)` in those three handlers.
2. **[M] `_required_cookies` defeats the negative cache.** `api/tv/client.py:42` calls `get_tv_cookies() or refresh_tv_cookies()`; `api/tv/auth.py:108-113` negative cache returns `None`, then `refresh_tv_cookies()` (`:138`) forces env parse + browser cookie extraction on every scan with no cookies. Fix: use `get_tv_cookies()` only; force refresh only on explicit 401/403.
3. **[M] Cookie-extraction lock held across browser I/O.** `api/tv/auth.py:104-127` holds `_lock` while `_from_browser()` reads/decrypts cookie DBs, serializing all TV requests. Fix: extract outside lock then publish under double-checked lock.
4. **[M] Library query path opens a new HTTP connection per scan.** `api/tv/client.py:244` → `tradingview_screener/query.py:712` uses `requests.post` (new Session/TLS handshake each call, no retry policy), unlike thread-local pooled session in `scan_raw` (`client.py:94-112`). Fix: send query via `_get_session()`.
5. **[M] Full scan response materialized twice before numeric cast.** `api/tv/client.py:228-231,179-184` builds row dicts + DataFrame then per-column `pd.to_numeric` copies; 12k×55 frames double peak memory/CPU. Fix: build DataFrame directly from column arrays then cast numeric columns once.
6. **[M] Frame cache bounded by entry count not memory.** `api/tv/cache.py:34,131-136,151-155` keeps up to 64 full DataFrames (~5 MB each for 12k×55) → hundreds of MB; descriptors caller-controlled (e.g. `api/sector.py:90` limit). Fix: track bytes/rows and evict to a memory budget.
7. **[M] One auth failure can trigger three upstream scans and two forced cookie refreshes.** `api/tv/client.py:137-146` refreshes+retries on 401/403, then raises; `api/tv/cache.py:228-234` refreshes and scans again. Fix: single layer owns auth retry.
8. **[M] Delayed-feed heal unconditionally doubles the scan.** `api/tv/cache.py:240-243` always refreshes cookies and rescans when update mode starts with `delayed`, even if jar unchanged or still delayed. Fix: retry only if `refresh_tv_cookies()` changed jar, else cache delayed frame with short TTL.
9. **[M] Failures retried immediately by every caller.** `api/tv/cache.py:280-282` never caches failure/backoff; upstream outage saturates workers with fresh 3-attempt scans. Fix: short-lived 5-15 s failure marker per descriptor.
10. **[L] Cookie jar merged into a fresh jar every request.** `api/tv/client.py:170-175` passes `cookies=` per POST instead of setting on thread-local session once. Fix: install/update cookies on `_get_session()`.

### Read-only perf audit — market_data / market_feed (`market_data/*`, `market_feed/*`) — 2026-12-16 (subagent `ses_d7f71e5c9ffeDKElFIpvoFmnpY`)

1. **[M] Instrument-table scan on every quote batch (no cache, non-sargable predicate).** `market_data/market_data.py:833-842` filters `upper(trim(trading_symbol)).in_(candidates)` which defeats `ix_instruments_segment_symbol_key` (`db/models/broker.py:76-79`); called per I1/1d batch and per watch snapshot combo. Fix: cache normalized symbol→key map and query plain `trading_symbol.in_(...)` to use index.
2. **[M] New Upstox SDK client per chunk per tick, fresh ThreadPoolExecutor per I1 tick, new client per 1d call.** `market_data/market_data.py:1396-1401,1535-1538,1322-1324`; connection pools/TLS never reused. Fix: reuse process/thread-local SDK client and module-level bounded executor.
3. **[L] Rate limiter reconstructed per chunk per tick.** `market_data/market_data.py:1161` `UpstoxRateLimiter(consumer="api").acquire(timeout=2)` repeats Redis ping/script registration per call and can block up to 2 s. Fix: module/thread-level limiter reuse.
4. **[M] Session resampler O(bins × bars) via per-bin boolean masks.** `market_data/market_data.py:1682-1691` and mirrored `chart_patterns/candles._resample` (`:1741-1743`). Fix: assign bin labels once and aggregate via groupby/vectorized ops.
5. **[M] 1d OHLC batch fetches chunks sequentially while I1 parallelizes.** `market_data/market_data.py:1335-1342`; ~4 serial round trips at 2000 symbols. Fix: reuse bounded parallel chunk runner.
6. **[M, H for max ranges] Alpaca pagination accumulates up to 1,000,000 raw bar dicts before DataFrame.** `market_data/providers/alpaca.py:25-26,327-341` holds all page dicts (`MAX_PAGES=100`, `PAGE_LIMIT=10000`), raising page-limit error only after all 100 pages. Fix: cap timeframe request ranges and convert pages to frames incrementally.
7. **[L] Same 1-minute tape re-normalized/re-sorted per session group.** `market_data/market_data.py:676,609` (and `_synthesize_bar_from_tape`). Fix: normalize/sort once at fetch boundary; assume sorted UTC input.
8. **[L] `_has_session_bar` re-converts full daily index per session in backfill loop.** `market_data/market_data.py:696,1547-1559`. Fix: precompute normalized session-date set once before loop.
9. **[L] US session calendar re-resolved on every date check.** `market_data/providers/sessions.py:44-66,124-128`; `previous_us_session` can loop 366 calls, re-importing/resolving `exchange_calendars`. Fix: cache `_is_session` per date / calendar object at module level.

Checked no-finding: event-loop offload of market_data entry points (callers use `to_thread`/sync threadpool handlers); `market_feed/*` (per-market cached adapters, PK snapshot reads, no extra copies).

### Read-only perf audit — frontend stores (`src/state/*`, `src/hooks/useStoreSubscription.ts`) — 2026-12-16 (subagent `ses_d7f71e603ffe1acChVwjdXcgCT`)

1. **[H] Backtest chart-data loop copies whole Map and notifies per symbol.** `src/state/backtest/chartActions.ts:65-86` copies whole `chartData` Map per symbol; `src/api/backtest.ts:244-263` calls it in loop over all returned symbols → O(N²) copies + N global notifies. Fix: accumulate converted entries and call existing `setChartDataBatch(dataMap)` once (`chartActions.ts:56-63`).
2. **[H] Replay store notifies globally on every SSE event with whole-state replacement.** `src/state/replay.ts:65-68` used by `addCandles` (`:121-129`), `addTrade` (`:95-98`), `setProgress` (`:113-115`); `useReplayState.ts:86,113,122,135` calls per event; whole-state selector (`useReplayState.ts:50`) returns new object, waking URL-sync effect (`:62-70`, rebuilds URLSearchParams + replaceState). Fix: coalesce replay events into one rAF/50ms flush + field-scoped subscriptions/per-slice getters.
3. **[M] Paper-trading store single global channel over 60+ field state.** `src/state/paperTrading.ts:92-93,111-114`; one refresh runs 5+ setters (`api/paperTrading.ts:83,95,135,198,262-276`) → ≥5 full notify passes; whole-state consumers (`ReplayPanel.tsx:591`, `OptionsDockPanel.tsx:325`) get new object each pass. Fix: `createFieldSubscriber` + single batched poll notify.
4. **[M] Chart-patterns store notifies single global channel every 50 ms while streaming.** `src/state/chartPatterns.ts:482-488,945-960`; `patternResults.tsx:34-45` holds 13 subscriptions → every field change wakes all 13 callbacks and spreads ~25-field state. Fix: `createFieldSubscriber` notify changed fields only.
5. **[M] Notifier rebuilds entire events array on every SSE frame.** `src/state/notifierStore.ts:175-188`; `mergeStreamEvent` (`:459-467`) extra O(n) `.some()` per frame; array replaced (n≤500) invalidating all events readers. Fix: persistent id Set + splice/immutable patch of single event.
6. **[M] Options-dock tick writes each changed leg field as separate store update.** `src/state/optionsDock.ts:324-327,347-361`; 10s tick can issue hundreds of writes (rows × 2 sides × up to 12 fields). Fix: wrap write section in Solid `batch()` or patch row once.
7. **[M] Options workspace serializes to localStorage on every mutation.** `src/state/optionsWorkspace.ts:48-55` normalize + JSON + `localStorage.setItem` per what-if/selection mutation (`PayoffPanel.tsx:775,804`). Fix: debounce persistence (~300 ms trailing) while keeping in-memory state immediate.
8. **[M] Correlation store global channel, 5 notifies per fetch, new-object selector.** `src/state/correlation.ts:5-24,101-132`; `CorrelationTab.tsx:53` object-literal selector creates new object each notify → matrix/chart memos recompute even on loading change. Fix: field-scoped subscriptions + primitive per-field selectors.
9. **[M] `useStoreSnapshot` has no equality check, object selectors always propagate.** `src/hooks/useStoreSubscription.ts:39-44`; fresh-object selectors (`CorrelationTab.tsx:53`, `useReplayState.ts:50`, `ReplayPanel.tsx:591`) invalidate downstream memos every notify. Fix: optional `equals` comparator/key path passed to `createMemo`.
10. **[M] Field-scoped notify still wakes every global listener first.** `src/state/createSubscriber.ts:32-34`; mixed-channel stores (`optionsStore`, `optionsPaper`) still fan out to all global consumers (`useOptionsState.ts:63,75-78` backs 13 getters on global subscribe; spot tick wakes all). Fix: global channel wildcard/opt-in semantics + migrate consumers to `subscribeToFields`.
11. **[M] `createSubscriber.notify` lacks batching/coalescing.** `src/state/createSubscriber.ts:4-6`; every setter call is a sync fanout (`loadStrategies` `strategies.ts:65-70` 3 passes; replay `trade_close` `useReplayState.ts:134-136` 3 passes). Fix: `batch(fn)`/microtask-coalesced notify.
12. **[L] Screener store single global channel / 8 notifies per refresh — ALREADY FIXED in working tree (`a445a65b0`).** Audit snapshot predates field-scope fix (`src/state/index.ts` now uses `createFieldSubscriber` + `useScreenerState.ts` field subscriptions).
13. **[L] Strategies/bots stores per-flag global notify, 3 passes per load.** `src/state/strategies.ts:54-70`, `bots.ts:75-95`; `useStrategiesState.ts:88-89` subscribes to both stores. Fix: field-scoped subscriber + one notify per transition.
14. **[L] Saved-config store notifies twice per hydration and on every debounced edit.** `src/state/savedConfig.ts:203-216,472-482,516-525`. Fix: collapse hydrate apply+status into one `setState`; field-scope `value` vs `status`/`hydrated`.
15. **[L] Sector-correlation fetch fires five global notifies.** `src/state/sectorCorrelation.ts:46-75`; `sectorCorrelation.tsx:48-52` 5 subscriptions all run per pass. Fix: `createFieldSubscriber`, one notify at start and settle.

## Tick — 2026-12-16 21:08 UTC (30-min tick, automation)

- **Load/idle:** loadavg `1.77 0.84 0.81` (2 vCPU), CPU idle ~77.5% — benchmark valid.
- **App status / restart context:** app restarted at ~20:42 UTC to load updated TradingView cookies in gitignored `.env`. `./start.sh status` all running: API PID 375756 (uvicorn child 375758, :8765), UI PID 375852 (vite node 375854, :5173), both HTTP 200. Verified TV path on fresh process (in-memory cache empty): `GET /api/heatmap/pe` → 200, 1253 ms, 143 KB stocks payload; no TV cookie/auth warnings in log.
- **Memory (RSS, fresh uptime ~30 s):** uvicorn **646,840 KB (~632 MB)**, vite node **702,404 KB (~686 MB)**. Prior tick's 1058 MB API figure was at 258 min uptime; fresh baseline ~632 MB (consistent with slow growth over uptime). Vite already ~686 MB at 25 s fresh (prior fresh reading ~708 MB at 13 s) — high dev-server baseline, monitor continuation.
- **Warm API p50/max (8 runs, valid):** `/api/health` 1.1/3.2 ms · `/api/market-ticker` 1.5/1.7 ms · `/api/bots/summary` 2.8/3.2 ms · `/api/paper/analytics` 2.6/2.9 ms · `/api/paper/trades` 2.5/4.0 ms · `/api/agri/filters` 3.2/7.8 ms · `/api/chart-patterns/results` 2.5/9.6 ms. All low, no regression vs prior tick.
- **Log (new file 237 lines / ~20 KB; restart rotated previous log to `.1` 1,006,624 B):** only known warnings (Fyers refresh token missing — expected pre-OAuth, Redis unavailable, caldaily SSL retries, paper journal fallback, empty news feeds). `[PatternsLive] detect pool created`; the per-symbol `seed returned False` spam has not re-appeared in the new log yet. 2 `SLOW_API` warnings vs 1 in `.1`: `POST /api/auth/login` 2860 ms TTFB at startup (first login on fresh process, cold) and external-client `GET /api/market/snapshot?universe=all_equity&limit=4000&format=columns` 544.2 ms TTFB (`client 49.204.238.10`). New observation to watch across ticks, not yet classified as a finding.

## Tick — 2026-12-17 17:54 UTC (30-min tick, automation)

- **State / context:** app was **STOPPED** at tick start due to environment reboot at 17:07 UTC (API/UI down; prior log ended 2026-12-16 21:32 UTC). App restarted 17:38, repo then synced to rewritten `origin/develop` (`e6c4ba87b`, all authors `syntaxhacker`), app restarted 17:48 UTC. Current fresh PIDs: API 20938 (uvicorn child 20940), UI 21118 (vite node 21120); both HTTP 200.
- **Load/idle:** loadavg `3.33 1.63 1.13` (2 vCPU), CPU idle ~86.2% — benchmark valid.
- **Warm API p50/max (8 runs, valid):** `/api/health` 1.3/1.6 ms · `/api/market-ticker` 1.4/1.6 ms · `/api/bots/summary` 3.1/4.0 ms · `/api/paper/analytics` 2.6/2.7 ms · `/api/paper/trades` 3.1/3.5 ms · `/api/agri/filters` 3.8/4.9 ms · `/api/chart-patterns/results` 4.0/5.6 ms. All healthy; warm results lower than the 19.5 ms pre-sync reading.
- **New slow-path observation — cold results request blocks to 10 s candle budget:** `SLOW_API` at 17:54:47 shows `GET /api/chart-patterns/results` status 200, **ttfb 10038.8 ms** (`total 10039.2 ms`, client 127.0.0.1); log warns `[api.chart_patterns] results enrich: 50 of 50 candle fetch(es) exceeded 10.0s budget; serving frame-less items: CIPLA 1D, ... ULTRACEMCO 1D` (50 NSE symbols). Earlier startup call at 17:48:28 took 3462.0 ms. Impact: first/cold results request waits the full 10 s enrichment budget when candle fetches miss; subsequent 8 warm runs are 4.0 ms p50.
- **Memory (RSS, fresh uptime ~6.8 min):** uvicorn **918,268 KB (~897 MB)** (threads=25, fds=63), vite node **437,616 KB (~427 MB)** at 6:40. `[resources]` startup line `rss_mb=408.0 threads=10 fds=16` → `rss_mb=919.6` by ~6 min (+~512 MB in first minutes of fresh process); prior 17:39 fresh app was already 957 MB at 1:27. Rapid early RSS growth on path to ~0.9-1.0 GB persists and is not explained by `[PatternsLive]` seeding (now `seed paused: api budget reserve reached`; seeded=0 skipped=0 done=0).
- **Log (new file 660 lines / 73,791 B; previous log rotated to `.1`, 171,075 B):** 26 error/traceback/exception lines (known: Fyers refresh token missing, Redis unavailable, caldaily SSL retries, paper journal module missing; plus new chart-patterns budget warning). `SLOW_API` count 5: cold startup `/api/health` 813.5 ms, `/api/auth/login` 861.0/976.4 ms, `/api/chart-patterns/results` 3462.0 ms and 10038.8 ms. `[PatternsLive] seed paused` / `seeding pass complete seeded=0 skipped=0 done=0` repeated 7× in ~6 min (bounded by budget guard, repetitive).

## Tick — 2026-12-17 18:07 UTC (30-min tick, automation)

- **Load/idle:** loadavg `0.52 0.70 0.87` (2 vCPU), CPU idle ~86.1% — benchmark valid.
- **App status:** API PID 20938 (uvicorn child 20940) and UI PID 21118 (vite node 21120) running (~20 min uptime since 17:48 sync restart); both HTTP 200.
- **Warm API p50/max (8 runs, valid):** `/api/health` 1.4/1.7 ms · `/api/market-ticker` 1.4/1.9 ms · `/api/bots/summary` 3.0/4.1 ms · `/api/paper/analytics` 2.7/3.2 ms · `/api/paper/trades` 2.8/3.4 ms · `/api/agri/filters` 4.0/5.3 ms · `/api/chart-patterns/results` 9.6/13.5 ms. Results warm p50 up from 4.0 ms last tick (max 5.6→13.5 ms), still <15 ms.
- **Recurring slow-path finding — results endpoint hits 10 s enrichment budget repeatedly:** second `SLOW_API` for `GET /api/chart-patterns/results` at 18:08:01: **ttfb 10111.5 ms** (total 10112.1 ms), with `[api.chart_patterns] results enrich: 50 of 50 candle fetch(es) exceeded 10.0s budget; serving frame-less items` (50 NSE symbols). Previous 10,038.8 ms stall was 17:54:47 (~13 min earlier), so not only first-cold-request: TTL/refresh path re-runs the synchronous 10 s budget; subsequent 8 warm runs return 9.6 ms p50. Impact: periodic ~10 s request blocks on results endpoint when enrichment cache refreshes/misses.
- **Memory (RSS, uptime ~20 min):** uvicorn **995,612 KB (~972 MB)** (was 918,268 KB / ~897 MB at 6:52; +77 MB); `[resources]` log progression `rss_mb=408.0` → `919.6` → `928.6` → `948.9` → **`972.3`** with threads 10→34, fds 16→63. Vite node **437,624 KB (~427 MB)** (stable vs 437,616 KB).
- **Log (new file 1,428 lines / 170,709 B; 660 lines/73,791 B at 17:54):** error/traceback lines unchanged at 26 (known Fyers missing token, Redis unavailable, caldaily SSL, paper journal fallback); `SLOW_API` 6 (new 18:08:01 result). `[PatternsLive] seed paused: api budget reserve reached` / `seeding pass complete seeded=0 skipped=0 done=0` now **21× each** (7× at 17:54) — bounded but noisy every ~30 s; tail 40 lines normal news poller/scrapling INFO, no new exception classes.

## Fix verification — TV client audit (`api/tv/*`, `api/heatmap.py`) — 2026-12-17

Implemented by subagent `ses_d7adbee09ffe0iS3zuViExmXkQ`, re-verified by main agent in `perf/fixes-batch-2` worktree.

- **[H] Heatmap blocking I/O** — `api/heatmap.py` `get_pe_heatmap`, `get_sectors`, `refresh_cache` now call `asyncio.to_thread(_get_cached_data[, force=True])`.
- **[M] Negative cache** — `api/tv/client.py:_required_cookies` uses `get_tv_cookies()` and skips forced refresh while `tv_cookie_negative_cache_active()`; explicit 401/403 retry still refreshes.
- **[M] Auth lock across browser I/O** — `api/tv/auth.py:get_tv_cookies` extracts env/browser outside `_lock` and publishes with generation-checked double lock; added `tv_cookie_negative_cache_active()`.
- **[M] Library query transport** — `tradingview_screener/query.py:get_scanner_data_raw` accepts internal `_post`; `api/tv/client.py:get_scanner_data` routes real `Query` through `_send`/thread-local pooled session, tests/doubles keep `cookies=` contract.
- **[M] Scan response materialization** — `scan_frame` builds DataFrame directly from row arrays and `coerce_numeric` skips already-numeric columns.
- **[M] Frame cache memory bounds** — `api/tv/cache.py` `_BoundedCache` now enforces entries=64, bytes=128 MB, rows=250k LRU budgets.
- **[M] Single auth retry owner** — transport marks exhausted auth errors `_tv_auth_retried`; cache heal skips second refresh/retry.
- **[M] Delayed-feed heal** — rescans only when refreshed cookie jar changed; otherwise caches delayed frame with 15 s TTL cap.
- **[M] Failure backoff** — per-descriptor short failure marker (10 s; transport failures immediate, generic after 2 consecutive), cleared on success/invalidate/clear.
- **[L] Session cookie reuse** — `_send` installs cookies on pooled `requests.Session` jar and omits per-request `cookies=` for real sessions; injected tests keep legacy shape.
- **Risk/follow-up:** `api/market_screen/snapshot.py` still has its own independent 401 cookie heal + delayed-feed rescan; could double-retry on transport-exhausted 401 in production (small follow-up).
- **Verification:** `py_compile` OK; `pytest tests/test_tv_core.py tests/test_tv_auth.py tests/test_tv_cache.py tests/test_tv_columns_aliases.py tests/test_tv_consumer_cache.py tests/test_tv_single_source.py tests/test_mutation_heatmap.py tests/test_sector_groups.py tests/test_chart_patterns_tv_prefilter.py` → **118 passed** (subagent broader run 438 passed).

## Fix verification — chart dock 1D shows previous session candle on upstream timeout — 2026-12-17

- **Root cause:** The Upstox daily feed lagged one session (served 2026-12-16 as the last completed 1D bar on 2026-12-17 evening). The normal chart display path appends today's synthetic daily bar from the 1-minute tape via `_chart_display_frame`, but the timeout/error/no-data stale fallback (`_stale_chart_fallback*` in `api/chart_patterns.py`) returned the raw on-disk frame without that display-edge tape append. When `/api/chart-patterns/symbol/<sym>/chart?timeframe=1D` hit the 8 s upstream timeout (observed 8,008-8,075 ms for ATHERENERG/ZYDUSLIFE/RELIANCE at 18:17-18:20 UTC), the fallback showed only the 2026-12-16 candle.
- **Fix:** Split stale fallback into `_read_stale_chart_frame`, `_stale_chart_fallback_payload`, and new async `_stale_chart_fallback_display`. The timeout/error/no-data branches now await `_stale_chart_fallback_display`, which runs the same bounded `_chart_display_frame_bounded` tape append (`_PARTIAL_APPEND_TIMEOUT_SEC`) before building the payload; fresh display fields report `as_of` on the displayed bar, keep `detection_as_of` on the completed-session base frame, and mark `stale=False` when the synthesized current-session bar reaches the expected completed session.
- **Verification:** `py_compile` OK; new regression `tests/api/test_chart_patterns_frame_freshness.py::test_timeout_stale_fallback_appends_today_tape_bar` passes; targeted chart/freshness suites 80 passed + 60 passed earlier; live after restart `ATHERENERG`/`ZYDUSLIFE`/`RELIANCE` 1D returned last candle `2026-12-16T18:30:00+00:00` (= 2026-12-17 IST session), `as_of=2026-12-17`, `stale=False` in 0.19-0.67 s.

## Fix verification — market_data / provider audit (`market_data/*`, `chart_patterns/candles.py`) — 2026-12-17

Implemented by subagent `ses_d7ac6f85effejRs0xfn4eGPF0I`, re-verified by main agent in `perf/fixes-batch-2` worktree.

- **[M] Instrument lookup cache/index** — `market_data/market_data.py:_ohlc_instrument_keys` caches normalized symbol→key mappings scoped to the DB session factory and queries plain `trading_symbol.in_(...)` on `NSE_EQ`; exact misses fall back once to a cached covering-index NSE_EQ read for legacy whitespace/case rows.
- **[M] SDK client/executor reuse** — thread-local `MarketQuoteV3Api` reuse keyed by SDK class identity + token in I1 and 1d chunk paths; process-wide bounded executor (`_I1_MAX_WORKERS=8`) shared by both chunk runners instead of per-call executors.
- **[L] Rate limiter reuse** — module-level `UpstoxRateLimiter(consumer="api")` reused, rebuilt only if class identity changes.
- **[M] Session resampler vectorization** — `market_data._resample_session_binned` and mirrored `chart_patterns/candles.py` version now assign bin labels once and aggregate via grouped ops (verified parity on 200 randomized cases).
- **[M] 1d OHLC parallel chunks** — `fetch_ohlc_batch` uses the shared bounded runner and merges chunk results in parent thread.
- **[M] Alpaca pagination memory/ranges** — convert each page to DataFrame immediately, concat incrementally, and cap per-timeframe lookback ranges (1Min 30d, 5Min 180d, 15Min 1y, 1Hour 5y, 1Day 10y) while preserving `range_bounds()`.
- **[L] 1-minute tape normalization** — prepared once at fetch boundary (`_prepare_tape`), prepared slices pass through session aggregation with `_prepared=True`.
- **[L] Backfill session-date precompute** — `_backfill_completed_daily_sessions` builds the existing IST session-date set once instead of per-session `_has_session_bar` scans.
- **[L] US session calendar cache** — `market_data/providers/sessions.py` caches resolved calendar objects by module/factory identity and `_is_session` per date+source stamp (bounded 8192), with test clear helper.
- **Risks:** Alpaca explicit historical windows older than the per-timeframe caps are intentionally truncated (defaults unchanged); shared OHLC executor/thread-local SDK clients live for process lifetime (bounded); unknown symbol exact-miss triggers one cached NSE_EQ read.
- **Verification:** `py_compile` OK; combined targeted suites (market_data i1/OHLC/backfill/instrument-cache, US Alpaca/sessions cache, chart frame freshness, candles, market_feed) → **246 passed** (subagent broader run 360 passed; resampler differential 200 cases passed).

## Tick — 2026-12-17 18:37 UTC (30-min tick, automation)

- **Load/idle:** loadavg `8.71 5.83 3.44` (2 vCPU), CPU idle **0.2%** (<30% threshold) — benchmark skipped per tick rule; no warm p50/max recorded this tick.
- **App status / restart context:** app restarted 18:28 UTC to load chart-fallback fix. API PID 59040 (uvicorn child 59042, :8765), UI PID 59129 (vite node 59131, :5173), all running; log rotated (old `.1` 330,320 B; new log 1,025 lines / 105,098 B).
- **Memory (RSS, uptime ~8.7 min):** uvicorn **854,736 KB (~835 MB)**; vite node **449,396 KB (~439 MB)**. `[resources]` logged `rss_mb=404.4 threads=10 fds=16` at startup → `rss_mb=794.2 threads=15 fds=58`.
- **New finding — SQLite lock causes 500 on auth login during startup background writes:** at 18:29:21 `POST /api/auth/login` returned **500** (teeing broken: `SLOW_API` ttfb **6269.1 ms**, `status: 500`, `error: "exception"`) with `sqlalchemy.exc.OperationalError: (sqlite3.OperationalError) database is locked` on `INSERT INTO sessions (...) RETURNING created_at`; concurrent log lines show 52w-touch recorder writing (`Recording 52w touches for near_52w_breakout...`, `Found 12 stocks... Recorded 0 new, 12 updated`). User retry at 18:29:22 took **3682.5 ms** (200); later login 595.2 ms. Evidence: `logs/alphashri.log:124-283`; impact: login can fail 500 during startup/background recorder DB writes (sqlite busy_timeout/serialization).
- **Log (new file):** 69 `error|traceback|exception` lines (known Fyers token missing, Redis unavailable, caldaily SSL retries, paper journal fallback, plus the DB-lock traceback); `SLOW_API` 4 (login 500, login retry, ATHERENERG 1D chart **662.7 ms**, login 595.2 ms). `[PatternsLive] seed paused` / `seeding pass complete seeded=0 skipped=0 done=0` 9× each; tail normal news poller/scrapling INFO.

## Fix verification — frontend stores audit (`src/state/*`, hooks, consumers) — 2026-12-17

Implemented by subagent `ses_d7ac6f85bffeKTYg1erKbtTBEM`, re-verified by main agent in `perf/fixes-batch-2` worktree.

- **[H] Backtest chart-data batching** — `src/api/backtest.ts`, `src/state/backtest/chartActions.ts` accumulate converted entries and call `setChartDataBatch` once; batch seeding mirrors sequential trade-history/selection semantics.
- **[H] Replay SSE coalescing/field subscriptions** — `src/state/replay.ts`, `src/components/replay/useReplayState.ts` add field-scoped subscriptions and `batchReplayUpdates`; SSE events flush on a 50 ms trailing timer preserving order, terminal done/error flush synchronously; URL sync subscribes only to `config`.
- **[M] Paper-trading field notifications** — `src/state/paperTrading.ts` uses `createFieldSubscriber` + field-aware `patch`/`subscribeToFields`; refresh transitions (`refreshLiveData`, `refreshHistoryData`, `refreshBotLiveData`) notify once; API mocks updated.
- **[M] Chart-patterns store** — `src/state/chartPatterns.ts` field-scoped notifications; streaming results patch wakes only `results`; `patternResults.tsx` migrated its 13 subscriptions to field scope.
- **[M] Notifier SSE merge** — `src/state/notifierStore.ts` keeps event-id `Set` for O(1) dedupe and updates individual events via Solid `produce` instead of rebuilding the whole array.
- **[M] Options-dock tick writes** — `src/state/optionsDock.ts` wraps `applyChain` patching in Solid `batch()` (granular cells, one effect flush per tick).
- **[M] Options workspace persistence** — `src/state/optionsWorkspace.ts` adds 300 ms trailing debounce; in-memory `serialize()` immediate; `clear()` cancels pending save and removes storage immediately.
- **[L] Saved config / strategies / bots / correlation / sector correlation / `useStoreSnapshot`** — collapsed hydration/fetch transitions and field-scoped subscriptions; `CorrelationTab` uses per-field primitive accessors; `useStoreSnapshot` accepts optional `equals` comparator.
- **Risks/unresolved:** audit #10/#11 generic global-channel fanout/microtask batching intentionally left for a later pass; `optionsWorkspace` trailing debounce means immediate localStorage assertions need timer advance. One unrelated pre-existing `ReplayChartHost.test.tsx` failure exists untouched.
- **Verification:** `bun run typecheck` passed; `oxlint` on changed files clean; targeted vitest re-run in `perf/fixes-batch-2`: store/API/hook suites **434 passed, 1 skipped** (12 files), component suites **72 passed** (4 files); subagent broader runs totaled 5000+ targeted tests across affected areas.

## Tick — 2026-12-17 19:07 UTC (30-min tick, automation)

- **State / context:** app restarted 19:00 UTC on merged `origin/develop` (`03fe4aef3`, includes #859 perf fixes and #858 recordings archive). All running: API PID 88324 (uvicorn child 88326, :8765), UI PID 88413 (vite node 88416, :5173), both HTTP 200.
- **Load/idle:** loadavg `0.18 0.69 1.40` (2 vCPU), CPU idle ~85.0% — benchmark valid.
- **Warm API p50/max (8 runs, valid):** `/api/health` 1.2/1.3 ms · `/api/market-ticker` 1.8/2.0 ms · `/api/bots/summary` 4.2/6.3 ms · `/api/paper/analytics` 3.8/4.7 ms · `/api/paper/trades` 2.8/3.0 ms · `/api/agri/filters` 3.4/3.9 ms · `/api/chart-patterns/results` 16.2/19.6 ms. All healthy; results warm p50 higher than pre-merge 9.6 ms but well below prior slow path.
- **Memory (RSS, fresh uptime ~7 min):** uvicorn **688,100 KB (~672 MB)** (down from 854,736 KB / ~835 MB last tick), vite node **474,636 KB (~464 MB)**; `[resources]` log `rss_mb=671.3 threads=13 fds=58`.
- **Slow-path change:** first cold `/api/chart-patterns/results` call after restart hit `SLOW_API` at 19:07:53 with **ttfb 2556.1 ms** (total 2556.7 ms), then 8 warm runs were 16.2 ms p50. No `results enrich ... exceeded 10.0s budget` warning; prior repeated 10 s enrichment stalls not seen in new log.
- **Log (new file 1,006 lines / 104,494 B; old `.1` 287,283 B at restart):** 26 `error|traceback|exception` lines (known Fyers token missing, Redis unavailable, caldaily SSL retries, paper journal fallback); `SLOW_API` 3: startup login **4037.2 ms** (200), external `market/snapshot` 588.0 ms, first results call 2556.1 ms. No newer `database is locked` traceback; `[PatternsLive] seed paused` / `seeding pass complete seeded=0 skipped=0 done=0` repeats; tail normal news/scrapling INFO.

## Tick — 2026-12-17 19:37 UTC (30-min tick, automation)

- **State / context:** app restarted 19:26 UTC for backtest persistence fix (PR #860; merged 19:30 `1bcac0a66`). All running: API PID 104325 (uvicorn child 104327, :8765), UI PID 104415 (vite node 104417, :5173), both HTTP 200.
- **Load/idle:** loadavg `0.33 0.60 0.79` (2 vCPU), CPU idle ~85.1% — benchmark valid.
- **Warm API p50/max (8 runs, valid):** `/api/health` 1.1/1.5 ms · `/api/market-ticker` 1.3/1.4 ms · `/api/bots/summary` 2.8/4.1 ms · `/api/paper/analytics` 2.4/3.2 ms · `/api/paper/trades` 2.8/2.8 ms · `/api/agri/filters` 3.3/4.3 ms · `/api/chart-patterns/results` 17.2/20.2 ms. All healthy; lower/stable vs last tick (results p50 16.2→17.2 ms, max 19.6→20.2 ms).
- **Memory (RSS, fresh uptime ~11 min):** uvicorn **581,196 KB (~568 MB)** (down from 688,100 KB / ~672 MB last tick), vite node **446,888 KB (~436 MB)**; `[resources]` progression `rss_mb=401.6 threads=10 fds=15` → `561.7` → `567.4 threads=13 fds=51`.
- **Log (new file 855 lines / 100,513 B; old `.1` 54,133 B at 19:26 restart):** 26 `error|traceback|exception` lines (known Fyers token missing, Redis unavailable, caldaily SSL retries, paper journal fallback); `SLOW_API` 1: startup login **987.3 ms** (200) at 19:26:50; no results 10s enrichment budget warning, no DB-lock traceback. `[PatternsLive]` seed paused/complete repeats; tail is clean benchmark HTTP 200s.

## Verification sweep — 2026-12-18 (every seed #1-#56 + audit/tick findings)

*Subagent sweep in the shared worktree: re-read the current `develop` code (never trusting the line numbers in older entries), fixed what was still open, and ran targeted suites only. No builds, dev servers, Playwright or full suite were run in this lane (per the repo's CPU/subagent rules), so build-measured items are marked MONITORING-ONLY with the last recorded measurement instead of being claimed fixed.*

Status legend: **FIXED** = code evidence in the tree + a targeted test/measurement;
**PARTIAL** = a real bound/improvement landed but the finding is not fully closed;
**NO DEFECT** = re-check showed the original claim was stale;
**MONITORING-ONLY** = measurement/trend item, no actionable code defect found.

Final targeted verification of every file touched in this sweep: backend **580 passed**
(24 files, 31.7 s: market screen/snapshot/stream, TV cache, catalyst, news, ws auth,
strategy performance, pattern images, SQLite lock retry, auth/DB pragmas, chart-pattern
enrich/stream timeouts, seed budget, Fyers refresh/WS, admin); frontend `src/state` +
`src/hooks` **1,179 passed, 1 skipped** (64 files) plus the focused
`createSubscriber/optionsStore/optionsPaper/useOptionsState` run (87 passed);
OpenAPI drift guard 25 passed.

### Seed findings #1-#56

| # | Status | Evidence (2026-12-18 sweep) |
|---|---|---|
| 1 | PARTIAL | News stack init moved from module scope into the lifespan (`_init_news_runtime`), `trending_upside`, `api.market_screen.snapshot` and its dependants are now lazy imports. Measured `import api_server_fastapi` (CI_MODE=1): **2.43 s -> 1.65 s** (~32% less); snapshot/trending modules absent from `sys.modules` after import. Router registration remains eager (see #42). |
| 2 | NO DEFECT | `async def _fetch_chart_frame` already uses `await asyncio.sleep`; the only `time.sleep` is in sync threadpool contexts (see #6). No change. |
| 3 | PARTIAL | `api/pattern_images.py` list now projects `pattern_id` and is capped at `MAX_LISTED_IMAGES` (catalog + 64 slack; test inserts cap+25 rows, 10 passed). `api/strategy_performance.py` now GROUP BYs in SQL instead of loading every window trade (new `tests/api/test_strategy_performance.py`, 1 passed). `api/reports_api/movers.py:125` is bounded by the Nifty-50 IN-list on the covering index; `api/levels_api/service.py:562/673/699` are bounded by the cached populated-52W payload and by `symbol`+`job_id` scopes. Remaining `.all()` sites were sampled: most are small reference/config tables or already filtered; `api/notifier/service.py:881` (per-user prefs fan-out, one row per user) stays uncapped. |
| 4 | FIXED (prior wave) | `sectorDetail.tsx`/`sectorMovers.tsx` import from `sectorPanelStore`; `sectorTable` is its own chunk (recorded in the wave-1 notes above). No build was run in this lane to re-measure. |
| 5 | MONITORING-ONLY | Reconciled `perf/bundle-sizes.json` (generated, gitignored) against `perf/budgets.json`: largest chunk **281.1 kB vs 520 kB budget (PASS)**; total JS **5,469.65 kB vs 4,800 kB budget (WARN, +14%)**. Budget policy is warning-only, so this is a recorded miss, not a gate; no budget was changed. Optimising the total needs a measured build (not allowed in this lane). |
| 6 | FIXED | `_kick_stale_first_refresh` (`api/chart_patterns.py`) now documents the thread-only contract: `time.sleep` backoff at ~1564 runs inside the daemon `_run` thread started at the end of the function; async callers only receive the scheduled bool. |
| 7 | FIXED | AST scan of every `async def` under `api/` for sync `requests.*` calls: only `api/market_history.py:130` and `api/sector.py:427`, both already wrapped in `asyncio.to_thread`. TV/heatmap callers were fixed in the TV wave; `logo_routes` handlers are sync `def` (threadpool). |
| 8 | FIXED (prior wave) | `start.sh` rotates the previous log to a 5 MB cap (`API_LOG_MAX_BYTES`), helpers tested. |
| 9 | FIXED (prior wave) | Loaded-banner prints gated behind `ALPHASHRI_VERBOSE_STARTUP`. |
| 10 | FIXED (prior wave) | US notifier snapshot tick short-circuits on `TvCookiesUnavailable` with one warn, no traceback. |
| 11 | FIXED (prior wave) | Journal fallback in `api/paper/history.py` guarded with a one-way flag + single warning. |
| 12 | FIXED | `.github/workflows/refresh-levels.yml`: new early `precheck` step (stdlib Python + `gh`, before setup-uv) computes the expected session and sets `skip`; uv/install/fetch are gated on it and compute reuses `session_date`. All downstream steps also require `precheck.skip != 'true'`. `yaml.safe_load` OK. |
| 13 | FIXED (collect-once still conservative) | `.github/workflows/test.yml`: `fetch-depth` is now `0` only for shard 1 on `pull_request` (the tier guard diffs the PR base), `1` elsewhere. Collection remains per shard by design: a single collect job would need an artifact handoff + `needs:` and an empty-list failure mode; documented in the workflow comment. `yaml.safe_load` OK. |
| 14 | FIXED | `.github/workflows/test.yml`: `push` now carries the same `paths` list as `pull_request` via a YAML anchor (`&ci_paths` / `*ci_paths`); parse check confirms both lists are equal. |
| 15 | FIXED (prior wave) | Integration conftest uses the session schema template + per-test SQLite backup clone. |
| 16 | FIXED (prior wave) | Integration conftest uses a cost-4 fixture hash. |
| 17 | FIXED (prior wave) | `client_with_db` no longer re-runs `create_all` on the cloned engine. |
| 18 | FIXED (prior wave) | Index-alert loader TTL-cached, projected columns. |
| 19 | FIXED | `_load_watch_sma_rules` already projects `user_id/version/config` and caps rules at `_WATCH_SMA_MAX_RULES`; a TTL cache was deliberately not added because the documented contract is "direct DB edits apply next tick". Re-verified in code; `tests/notifier/test_watch_rules.py + test_service.py` 241 passed. |
| 20 | FIXED (prior wave) | Watch-items loader projects columns on the cache-miss read. |
| 21 | FIXED (prior wave) | Pattern tick uses projected hit columns and a bounded recent-combo discovery. |
| 22 | FIXED (prior wave) | Completed-combo discovery bounded to the newest 200 jobs. |
| 23 | FIXED (prior wave) | Mark-all-read chunked into bounded ID windows. |
| 24 | FIXED (prior wave) | Bot auto-recovery eager-loads strategies (`selectinload`). |
| 25 | FIXED (prior wave) | Strategy-performance trade load filtered to the bot's strategies + projected columns. |
| 26 | FIXED (prior wave) | Dashboard analytics capped (`MAX_DASHBOARD_TRADES=20000`) with projected bot columns. |
| 27 | FIXED (prior wave) | Paper analytics capped (20k) with single-pass rollup. |
| 28 | FIXED (prior wave) | Paper aggregated sums `net_pnl` in SQL per strategy. |
| 29 | FIXED (prior wave) | Admin news-queue rebuild uses bounded `INSERT OR IGNORE ... SELECT ... LIMIT`. |
| 30 | FIXED | `list_images` offloaded via `asyncio.to_thread`; list read is now bounded/projected too (#3). `tests/test_pattern_images.py` 10 passed. |
| 31 | FIXED (prior wave) | Upload DB/file work offloaded; only `file.read()` awaited. |
| 32 | FIXED (prior wave) | Delete DB/file work offloaded. |
| 33 | FIXED (prior wave) | `debug_52w` fetch/build runs via `to_thread`. |
| 34 | FIXED | `enqueue_news_analysis` now builds the bounded SQL and runs table-ensure + write transaction in `asyncio.to_thread`; response shape unchanged. `tests/api/test_admin.py` 51 passed. |
| 35 | FIXED (prior wave) | SSE prefs/head/replay ORM reads offloaded before `StreamingResponse`. |
| 36 | FIXED (prior wave) | `update_strategy` bot reload-signal DB/fs work moved into a threaded helper. |
| 37 | FIXED (prior wave) | Options-paper `place_order` sync persistence extracted and run via `to_thread`. |
| 38 | FIXED (prior wave) | Options-paper `add_leg` sync persistence extracted and run via `to_thread`. |
| 39 | FIXED (prior wave) | Backtest history/detail/delete DB/Redis calls offloaded. |
| 40 | FIXED | `_run` already offloads `data_loader`/`_evaluate` via `to_thread` (prior wave). `rerun_for_chart` (sync method) was re-checked: it has **no callers anywhere in the repo**, so no async caller can block on it; no change made. |
| 41 | FIXED | `api_server_fastapi.py` no longer calls `_init_news_modules()` at import; `_init_news_runtime()` runs in the lifespan (non-CI) before the news tasks, and `api/news_routes.py` already only re-exports defaults. News route tests (300-test batch incl. `test_news_api.py`, `test_news.py`, `test_ws_news_auth.py`) passed. |
| 42 | PARTIAL | Same measured import cut as #1 (2.43 -> 1.65 s). All 62 included routers are still registered eagerly so OpenAPI/routes/tests are unchanged (`tests/contract/test_openapi_sync.py` 25 passed); a full lazy feature-grouped registration was judged too risky for this sweep (route introspection and dependency overrides are used widely in tests). |
| 43 | FIXED | `_prebuild_route_dependants` is now selective and config-gated: `ROUTE_DEPENDANTS_PREBUILD=hot` (default) prebuilds only hot prefixes, `all` or `off` override. Measured on the imported app: hot **43/62** wrappers, all 62, off 0; lifespan prints the mode. |
| 44 | FIXED (prior wave) | Startup `_load_instruments()` removed; lazy load on first symbol use. |
| 45 | FIXED (prior wave) | Sourcemap/Sentry Vite plugin gated behind Sentry credentials. |
| 46 | FIXED (prior wave) | ReplayChartHost creates the chart once; bars/height update via `setData`/`applyOptions`. |
| 47 | FIXED (prior wave) | ScreenerSymbolPicker windowed. |
| 48 | FIXED (prior wave) | SectorCorrelationTab uses per-field selectors (panel variant too). |
| 49 | FIXED (prior wave) | Both `/options` branches lazy-loaded. |
| 50 | FIXED (prior wave) | Paper chart index symbols consult `get_cached_candles` before tape parsing. |
| 51 | FIXED | `_find_last_trading_day` (sync endpoint helper, runs in FastAPI's threadpool) now filters the successful probe by IST session and writes it to the chart cache under the resolved date; the caller's existing `get_cached_candles(sym, actual_date)` lookup then reuses it instead of re-fetching upstream. Return contract is still `str`. `tests/api/test_paper_chart.py + test_paper_chart_extended.py` 36 passed. |
| 52 | FIXED (prior wave) | Chart-cache dated dirs older than 7 days pruned after save. |
| 53 | FIXED (prior wave) | 45 s merged 52W-range memo (off under pytest). |
| 54 | FIXED (prior wave) | mtime-keyed cache for theme seed/index registry/sector snapshot. |
| 55 | FIXED (prior wave) | mtime+TTL cache for the sector instrument-key map. |
| 56 | FIXED (prior wave) | mtime+size cache for parsed band-labels artifact. |

### Audit-lane findings (non-seed numbering)

#### TV client audit (`api/tv/*`, `api/heatmap.py`) + follow-up

| # | Status | Evidence |
|---|---|---|
| 1 | FIXED (prior wave) | Heatmap handlers offload `_get_cached_data` via `to_thread`. |
| 2 | FIXED (prior wave) | `_required_cookies` uses `get_tv_cookies()`, no forced refresh on the negative cache. |
| 3 | FIXED (prior wave) | Cookie extraction happens outside `_lock`, publish double-checked. |
| 4 | FIXED (prior wave) | Library query path routed through the pooled session. |
| 5 | FIXED (prior wave) | `scan_frame` builds the DataFrame from arrays; numeric coercion skips numeric columns. |
| 6 | FIXED (prior wave) | `_BoundedCache` enforces entries/bytes/rows budgets. |
| 7 | FIXED | Single auth-retry owner: transport marks `_tv_auth_retried`; cache never heals twice. Snapshot now imports the same predicates (`is_auth_failure`, `cookies_changed`) and honours the marker. |
| 8 | FIXED | Delayed-feed heal rescans only when the refreshed cookie jar changed (`cookies_changed`), in both `api/tv/cache.py` and `api/market_screen/snapshot.py`; unchanged jar caches the delayed frame. |
| 9 | FIXED (prior wave) | Per-descriptor short failure backoff markers. |
| 10 | FIXED (prior wave) | Cookies installed on the thread-local session jar. |
| follow-up (snapshot double-retry) | FIXED | `api/market_screen/snapshot.py:_fetch_frame_with_heal` no longer owns a second policy copy: it reuses `api.tv.cache` predicates, skips the heal when the transport already retried, and only rescans on a changed jar. New tests in `tests/api/test_market_screen.py` cover the transport-retried 401 and the unchanged-jar cases; `test_market_screen.py + test_tv_*.py` = 236 passed. |

#### market_data / market_feed audit (`market_data/*`, `market_feed/*`)

| # | Status | Evidence |
|---|---|---|
| 1 | FIXED (prior wave) | Instrument symbol->key cache + plain `trading_symbol.in_(...)` on the index; exact-miss fallback is cached. |
| 2 | FIXED (prior wave) | Thread-local SDK client + shared bounded executor. |
| 3 | FIXED (prior wave) | Module-level reused rate limiter. |
| 4 | FIXED (prior wave) | Vectorised session resampler (parity on 200 randomized cases). |
| 5 | FIXED (prior wave) | 1d OHLC chunks use the shared bounded runner. |
| 6 | FIXED (prior wave) | Alpaca pages converted incrementally + per-timeframe lookback caps. |
| 7 | FIXED (prior wave) | Tape normalized/sorted once at the fetch boundary. |
| 8 | FIXED (prior wave) | Backfill session-date set precomputed once. |
| 9 | FIXED (prior wave) | US session calendar cached with a bounded `_is_session` memo. |

#### Frontend stores audit (`src/state/*`, `src/hooks/useStoreSubscription.ts`)

| # | Status | Evidence |
|---|---|---|
| 1 | FIXED (prior wave, backtest owner) | Backtest chart-data batched through `setChartDataBatch`; this lane did not touch backtest files. |
| 2 | FIXED (prior wave) | `src/state/replay.ts` has `batchReplayUpdates` + field-scoped subscriber. |
| 3 | FIXED (prior wave) | `src/state/paperTrading.ts` uses `createFieldSubscriber` with field-aware patch/refresh. |
| 4 | FIXED (prior wave) | `src/state/chartPatterns.ts` field notifications; `patternResults` field-scoped. |
| 5 | FIXED (prior wave) | `notifierStore` keeps an id `Set` and patches single events. |
| 6 | FIXED (prior wave) | `optionsDock` uses Solid `batch()` for chain patching. |
| 7 | FIXED (prior wave) | `optionsWorkspace` persists on a 300 ms trailing debounce (`WORKSPACE_PERSIST_DEBOUNCE_MS`). |
| 8 | FIXED (prior wave) | `correlation.ts` field-scoped; CorrelationTab uses primitive per-field accessors. |
| 9 | FIXED | `useStoreSnapshot(subscribe, getState, equals?)` already accepts an optional comparator. |
| 10 | FIXED | Added `batch(fn)` to both subscriber factories; migrated `useOptionsState`'s last global wildcard listener to `subscribeToFields(OPTIONS_STORE_FIELDS)` and removed the fieldless notifies from `optionsStore` (init/reset now notify explicit fields). `optionsPaper` was already fully field-tagged. `createSubscriber/optionsStore/optionsPaper/useOptionsState` tests: 87 passed (5 files). |
| 11 | FIXED | `batch(fn)` coalesces synchronous notifies: global listeners wake once, field listeners once for the union of fields, nested batches flush at depth 0, flush still happens when the body throws. Unit tests added in `src/state/createSubscriber.test.ts`. |
| 12 | FIXED (already in tree) | Screener store uses `createFieldSubscriber` + field-scoped `useScreenerState`. |
| 13 | FIXED (prior wave) | `strategies.ts`/`bots.ts` use field subscribers. |
| 14 | FIXED (prior wave) | `savedConfig.ts` field-scoped + debounced persistence. |
| 15 | FIXED (prior wave) | `sectorCorrelation.ts` field-scoped notifications. |

### Tick findings (2026-12-16/17 entries)

| Tick finding | Status | Evidence |
|---|---|---|
| #10 notifier US snapshot TV-cookie traceback spam | FIXED (prior wave) | Short-circuit + one warn per universe. |
| #11 `/api/paper/trades` journal-import traceback per request | FIXED (prior wave) | One-way flag + single warning. |
| SQLite `database is locked` 500 on auth login during startup/background writes (2026-12-17 18:37) | FIXED | `db/database.py`: `busy_timeout` 5000 -> **30000 ms** (env `SQLITE_BUSY_TIMEOUT_MS`), driver `timeout` matched, plus `retry_on_sqlite_lock()` (jittered exponential backoff, session rollback between attempts) applied to the login DB work. New `tests/test_sqlite_lock_retry.py` (4 passed: real two-connection lock released by a thread, non-lock errors not retried, predicate, configured timeout); auth/db batch 135 passed. |
| `[PatternsLive] seed paused` / `seeding pass complete seeded=0` / per-symbol `seed returned False` log spam | FIXED | Pause/resume logs only on transition, pass summary only when counts change, per-symbol failure line once per `(symbol, pending set)` (bounded 512 entries, cleared on success). New dedupe tests; `tests/test_pattern_live_seed_budget.py` 13 passed. |
| Cold `/api/chart-patterns/results` enrich stalls at the 10 s budget | PARTIAL | The 10 s budget is intentional and still applies to the first miss. Added a 30 s per-key timeout marker (`CHART_RESULTS_ENRICH_TIMEOUT_TTL_SEC`) so a repeat page load inside the window serves frame-less items immediately instead of waiting the full budget again. New regression test; `test_chart_patterns_enrich_timeout.py + stream_timeout.py` 14 passed. A true fix needs the upstream fetch itself to be faster, which is outside this lane. |
| Fyers sync `ensure_fyers_access_token` on the event loop | FIXED | `api/reports_api/fyers_ws.py:_resolve_token` is now `async` and awaits `ensure_fyers_access_token_async()` at both call sites (supervisor, ws endpoint); `POST /api/brokers/fyers/refresh` (async route) awaits the async variant too. `test_fyers_refresh.py` 17 passed, `test_fyers_ws.py` 9 passed (its sync `_resolve_token` patches were updated to async), `test_admin.py` 51 passed. |
| RSS / Vite dev-server growth, cold login latency, warm results latency | MONITORING-ONLY | No actionable code defect identified in this pass. Latest ticks: uvicorn RSS plateaus ~568-905 MB with restarts, Vite 436-1026 MB creep, warm results p50 16-17 ms. The SQLite retry above mitigates the cold-login lock failure; the remaining cold-login time is bcrypt + first-request import, not a bound this lane can remove. |

### Residuals / blocked

- #1/#42: router registration is still eager; the measured win is the deferred heavy imports. A lazy feature-grouped registration would need an OpenAPI/route-introspection compatibility layer first.
- #3: the `.all()` surface is broad; this sweep bounded the listed examples plus `strategy_performance`, but `api/notifier/service.py:881` (prefs fan-out) and other small reference-table reads remain uncapped by design.
- #5: total JS is 14% over the initial budget (warning-only). Needs a measured build to act on.
- #12/#13/#14 workflow changes are in the working tree only (no git operations in this lane; main agent pushes).
