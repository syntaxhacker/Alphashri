# Live Patterns — Implementation Report
How the live chart-patterns feature was built, why it is shaped this way, what was verified, and how
to run/review it locally. This document rides the PR as the "how this was done" record. **Source of
truth:** every claim is grounded in the current tree — `chart_patterns/CONTRACT.md` (frozen build
contract), `changelog/2026-12-15.md`, `chart_patterns/live.py`, the `pattern_live_task` block in
`api_server_fastapi.py`, `market_data.fetch_ohlc_batch_i1` in `market_data/market_data.py`, the Vite
proxy split in `vite.config.ts`, and the auto-switch in `src/state/chartPatterns.ts`. Verification
counts are **recorded** lane/integration results from runs on this branch tree (changelog
Verification + Data/Ops), not re-derived here.
---
## 1. Problem & starting point
Before this work, chart patterns were a **stored-scan feature only**: the sole background refresher
was `chart_patterns_bootstrap_task()` in `api_server_fastapi.py`, which every
`PATTERN_SCAN_INTERVAL_SEC` (**default 900 s**), during market hours and only when no job is active,
submitted a default **`nifty500` / `1D`** scan (`params={"bootstrap": True}`). Stored scans and
on-demand `POST /detect` fetched candles via `chart_patterns/candles.py:fetch_for_timeframe`
(disk-cached; underneath, unified `market_data.fetch_candles_for_timeframe`). There was **no live
intraday loop** — no streaming ingestion, no in-memory rings, no detection on bar close during the
session, no persisted "live" hits; intraday patterns required a manual scan against the historical
fetcher. The goal was a genuine live loop: poll closed 1-minute bars for a multi-thousand-symbol
universe in-session, aggregate locally to higher timeframes, run the existing detectors on bar
close, persist hits, and surface them in the Patterns UI as read-only "Live Intraday" results. The
contract's one deliberate exception (`CONTRACT.md` §0/§5) is exactly this: the live loop is the only
path that bypasses both the disk candle cache and the bounded scan queue (`jobs.submit`).
## 2. Upstox limits research
Three upstream constraints drove the design; where code enforces them locally, the enforcing code is
cited.
### 2.1 Sustained budget: 2000/30 min ≈ 66.7/min
Upstox documents **2000 requests per 30 minutes**, so the *sustained* budget is 2000 ÷ 30 ≈
**66.7/min** — not the per-minute burst cap; a design legal per-minute can breach the 30-min window
in minutes of sustained polling. The local limiter (`upstox_trader/rate_limiter.py`) therefore
enforces **1600/30 min globally (80% of 2000)**, split per consumer so the live loop's slice cannot
be eaten by others: `api` 900 + `options` 100 + `bot` 400 + `orderflow` 200 = 1600/30 min
(per-minute: `api` 120, `options` 30, `bot` 300, `orderflow` 50; sum 500/min).
### 2.2 Candles: 1 request/instrument vs quotes: ~500 keys/request
The historical-candles endpoint costs **one request per instrument**, so per-symbol candle polling
scales linearly with universe size (§3.2). The market-quote OHLC endpoint instead accepts up to
**~500 instrument keys per request** (`_OHLC_BATCH_CHUNK = 500` in `market_data/market_data.py`), so
a whole-universe snapshot costs a handful of requests. That asymmetry is the load-bearing fact: live
updates must come from the bulk quote path, not per-symbol candle fetches.
### 2.3 WebSocket caps are per-user
Upstox WebSocket subscriptions are capped **per user** (connections/subscriptions per account). A
single long-lived API process fanning out to several thousand symbols cannot size itself against a
per-user cap the way it can against the pooled REST budget, and per-symbol WS bookkeeping would add
a second stateful transport. Bulk-REST minute polling was chosen instead; ticks are unnecessary
because detection only ever runs on *closed* bars (§3).
### 2.4 Credential: Analytics Token, environment-only
All Upstox reads here (candles, bulk quotes) use the **Analytics Token**: a **1-year, read-only
(GET-only)** credential that cannot place or modify orders, so unattended jobs never need a daily
OAuth login. It is supplied **only** via the `UPSTOX_ANALYTICS_TOKEN` environment variable through
the single server-side token resolver; a missing/blank value fails loudly rather than silently
degrading. No other credential source is consulted by the live loop.
## 3. Key design decision: bulk I1 polls + closed `prev` + local resampling
1. **Poll the bulk 1-min snapshot every minute.** `market_data.fetch_ohlc_batch_i1(symbols)` issues
one `GET /v3/market-quote/ohlc` with `interval="I1"` per 500-key chunk (chunks concurrent on a
`ThreadPoolExecutor` capped at `_I1_MAX_WORKERS = 8`; single chunk inline). Full tradeable universe
(3,637) = ⌈3637 ÷ 500⌉ = **8 requests/min** — 240/30 min, inside both the `api` 900/30 slice and the
1600/30 enforced global cap.
2. **Append only the authoritative closed bar.** Each entry carries `live` (forming current minute,
`live_ohlc`), `prev` (authoritative **closed** 1m bar, `prev_ohlc`), and `last_price`. **Live-spike
verified:** `prev_ohlc` is the last closed minute and safe to append; `live_ohlc` is still forming
and must never be treated as a close. `poll_i1_once` appends **only `prev`**; a symbol is emitted
when *either* side is valid, so an invalid forming bar never discards a valid closed one.
3. **Append-only rings; resample locally.** Closed 1m bars append into per-symbol rings (§4.2),
aggregated in memory into 09:15-IST-anchored `5m`/`15m`/`1h` bins (`1D` = IST session date at IST
midnight). No per-TF upstream polling exists: one bulk I1 poll/min feeds every tier/timeframe.
### 3.1 Capacity math
| Approach | Cadence | Requests/min (3,637 syms) | Requests/30 min | vs 66.7/min sustained |
|---|---|---|---|---|
| Per-symbol candles (1 req/instrument) | 1 min | 3,637 | 109,110 | **Impossible** (~55×) |
| Per-symbol candles | 5 min | ≈727 | ≈21,822 | **Impossible** (~11×) |
| Per-symbol candles | 15 min | ≈242 | ≈7,274 | Impossible (~3.6×) |
| **Bulk I1 quotes (500 keys/req)** | **1 min** | **8** | **240** | **Feasible** (12% of budget; 27% of `api` slice) |
Per-symbol polling is impossible even at 15-min cadence; bulk is feasible at 1-min because cost is
⌈symbols÷500⌉. Every chunk is limiter-counted pre-request (§4.6); a denied chunk is skipped —
symbols absent that tick (absent ≠ upstream-empty ≠ "no patterns"), retried next minute.
### 3.2 Timeframe delay floor (average TF/2)
Detection runs only on **closed** bars — forming bars are never detected on, incomplete bins are
dropped (§4.2) — so latency floor is "time until close", averaging **half the timeframe**: 5m ≈2.5
min, 15m ≈7.5 min, 1h ≈30 min, 1D = session end (15:29 bar finalises the day). Poll alignment (next
minute +2 s), fetch, and detection add on top. Faster promises would require detecting on forming
bars, which would repaint — explicitly not done.
## 4. Architecture
### 4.1 Tiers T0–T4 + TF matrix
`live.assign_tiers(custom, fo, priority, core, fallback)` assigns each symbol to its
**highest-priority tier only** (disjoint): watchlist→T0, `nse_fo`→T1, `nifty500`→T2,
`all_equity`→T3, `all_equity_tradeable`−`all_equity`→T4. Tiers rebuild every poll
(`_pattern_live_build_tiers`); a missing universe degrades to `[]`. In `core` mode
(`PATTERN_LIVE_UNIVERSE`) T4 is empty; anything other than `core`/`tradeable` falls back to
`tradeable`.
| Tier | Source | Live TFs |
|---|---|---|
| T0 | operator watchlist (`PATTERN_LIVE_WATCHLIST`) | 5m, 15m, 1h, 1D |
| T1 | `nse_fo` | 5m, 15m, 1h, 1D |
| T2 | `nifty500` | 5m, 15m, 1h, 1D |
| T3 | `all_equity` | 15m, 1h, 1D |
| T4 | tradeable-only fallback (tradeable mode) | 1h, 1D |
Stored scans/`POST /detect` are **not** tier-gated; tiers constrain only the live loop, where
per-symbol detection CPU/min is scarcest.
**Active-pattern priority:** each cycle the loop refreshes one immutable snapshot
from `store.active_pattern_symbols()`: distinct symbols with `forming`/`confirmed`
hits created in the trailing **24 hours** (naive UTC `created_at`), newest active
hit first, capped at 600 symbols. Hits older than that window and `failed` rows
are excluded before grouping, preventing stale historical/live hits from driving
priority. The query is read-only and fails soft to normal tier order.
`_pattern_live_order_symbols()` supplies both consumers with the same order:
explicit watchlist `T0` by name, then non-T0 active symbols by recency across
tiers, then remaining symbols by tier/name. The seed task resolves the current
snapshot once per rescan pass; failed seeds still sort last. A tight API budget
therefore tracks recent actionable setups first without maintaining separate
seed/poll ranking implementations or a shared mutable rank dictionary.
### 4.2 `RingStore`: columnar 48 B/bar + incomplete/stale guards
`RingStore` (`chart_patterns/live.py`) holds fixed rings — **400×1m, 300/TF** — as columnar numpy
structured arrays (`_ColumnRing`/`_RING_DTYPE`: epoch-ns ts + OHLCV float64 = **48 B/bar** vs ~575 B
dict row; ≈**170 MB vs ≈2.8 GB** at 3,637 symbols). Detection frames come from rings, never the disk
cache; rings are seeded via `candles.fetch_for_timeframe` then evolve purely from closed `prev`.
Live-derived bars **replace** seeded bars at the same ts (authoritative). Accepted closed 1m bars
are append-logged to `{log_dir}/bars-YYYYMMDD.jsonl` (IO failures logged/swallowed). Guards:
- **Incomplete-bin + boundary finalize:** a forming TF bar finalises only if first bar = bin's expected first bar, no
internal gap, and last bar = bin's expected last bar; else dropped (per-TF
`incomplete_dropped`, never stored/reported closed), including `1D` for a day with any missing
minute. Present bars stay in the 1m ring. **Boundary finalize (follow-up):** an intraday bin is
judged **in the same append that delivers its expected last minute** (`bin_start + width − 1min`) —
complete closes + reports closed that append (same-cycle detection), incomplete drops + counts once
there (finalising clears forming, so no double-finalise/drop); the next-bin roll is only the fallback
for bins that never saw that bar, `1D` is exempt (15:29 session-end only), and the next session's
first bar is a completeness-bound safety net. Recorded pre-fix steady-state 5m latency was
**min 63s / median ~126s under load** (detection waited for a next-bin bar); post-fix expectation is
**~seconds after the bin close + the poll/detect cycle** — no post-fix measured numbers are claimed.
- **Stale-`prev` (`poll_i1_once`):** `prev` not in today's IST session, before 09:15 open, >2 min
future, or >10 min old is skipped **without advancing watermark**, counted `stale` (post-restart,
yesterday's last `prev` must not overwrite seeded bars via session-end finaliser). Otherwise:
`prev.ts <= watermark` dedupes; >1 min past watermark counts one `gap` but still appends; per-symbol
engine failure leaves watermark untouched for next-tick retry.
Seed discards a still-forming intraday tail bar (§4.4).
### 4.3 `LiveEngine`: append/detect split + forkserver pool + stop-event
Split so one tick appends all symbols, then dispatches: `collect_closed(symbol, ts, ohlc)` appends
(closing TF bars) and returns tier-allowed closed TFs — no detection; `dispatch_jobs(job_keys,
executor, stop_event)` detects with `min_bars` gate + three-tier signature skip (inline:
lazily-resolved `scan._source_sig`; executor: `_sig_from_arrays` SHA1 over same columns; tail tuple
`(len, last ts, last close)` fail-open fallback only; `None` never skips). Signatures stored only
after successful detect; `hit_sink` fires per detected job in order. With executor: `frame_arrays`
snapshots (no DataFrame pickling), **32-job chunks, all submitted first** (workers stay busy),
consumed in order; failed batch → inline fallback for that batch only (`executor_fallback_batches`).
A `BrokenProcessPool` (workers killed, e.g. under memory pressure) additionally disposes the dead
pool with one clear warning and arms a lazy rebuild for a later dispatch (exponential backoff
30s/60s/120s, max 3 consecutive failed rebuilds; inline detection until a rebuild succeeds).
Pool: **forkserver** `ProcessPoolExecutor` built once at startup (`_pattern_live_make_executor`) and
owned by the engine thereafter —
**never fork** (threaded, session-laden API process; `chart_patterns.parallel.spawn_context`
policy); unavailable forkserver / workers<1 / creation failure → sequential inline (`None`), never
fork fallback. Workers run `_worker_init_pdeathsig` (`PR_SET_PDEATHSIG=SIGTERM`, exit if parent
already died, failures swallowed). `PATTERN_LIVE_DETECT_WORKERS` (default 4, clamped to
`parallel.max_workers()`; 0=inline) and `PATTERN_LIVE_LOG_DIR` are **startup-captured**; other
`PATTERN_LIVE_*` re-read per cycle (`chart_patterns/config.py`). **Stop-event** (duck-typed
`.is_set()`): checked between symbols in append (unappended keep watermarks; appended keep advanced
— partial cycle) and before submitting/consuming/falling-back each chunk (never inline-fallback
while stopping — would extend shutdown by a full cycle); reported as `stopped`. Cadence: first poll
+5 s, then minute-boundary+2 s (`62−(now%60)`, `_pattern_live_sleep_sec`); operator interval >62 s
wins and **permanently drops intervening minutes (no backfill)**. Gate
`_pattern_live_poll_allowed()`: market open + **15:30–15:38 grace** on trading days (15:29 `prev`
exists only at 15:30:00 when `is_market_open()` is already false; stale guard accepts to ~15:39,
polls stop from 15:39). Seeding is not grace-gated.
### 4.4 Seed task: `seeded_done` gating + per-TF seed bars
Separate looping task (`_pattern_live_seed_task`) ordered **T0→T4, then symbol**, skipping present
`(symbol,tf)` via `RingStore.has`, pacing 0.1 s/symbol: initial pass + **rescan of current tiers
every 60 s** (failed/new symbols seed later). A symbol joins `seeded_done` only when seed is
known-complete — `seed_from_fetch` returned `True` (≥1 TF seeded) or all rings already present;
`False`/raising leaves it **unmarked** (retried next pass, excluded from polls meanwhile; rescans
keep attempting missing TFs regardless). Poll list = tier symbols ∩ `seeded_done`
(`_pattern_live_poll_symbols`; empty = skip) — closes the race where `seed()` wholesale-replaces a
ring and would lose live-finalised bars; early polls cover only the growing seeded subset, T0 first.
Seeding passes `bars=None` so `live.SEED_BARS_BY_TF` is authoritative (**5m 375, 15m 360, 1h 360, 1D
300**; 15m/1h >300 ring cap because calendar-day lookback under-delivers trading bars); old uniform
`PATTERN_LIVE_SEED_BARS` env removed, now no-effect. `seed_from_fetch` skips frames < TF `min_bars`
outright, warns on 60–299-bar frames, isolates per-TF failures. **Seed freshness:** during market
hours the last bar of every intraday (`5m`/`15m`/`1h`) cache/fetched candidate must be from the
current IST session day. A stale intraday cache entry is treated as a miss (fetch a replacement, or
`deferred` in cache-only mode); a stale intraday fetch result is not seeded. Daily `1D` seeds are
exempt and may start from the last completed session during market hours, then evolve via live
session bars. Same-session intraday cache-only recovery/rescan still works, and the
historical/stale-cache fallback outside market hours is unchanged.
### 4.5 Sink: `cpj_live` daily jobs + retention prune + JSONL fallback
**Single current-session gate:** `_pattern_live_make_hit_sink` drops hits whose `end_date` is not
on the current IST session day before they enter the buffer, alerts or persistence; hits without
`end_date` keep legacy behavior. `_pattern_live_save_hits_sync` is persistence-only for the
already-filtered buffer (no duplicate filter or stale-row cleanup). `pattern_live_task`
**bypasses the bounded scan queue**: `hit_sink` buffers dicts; each cycle
flushes grouped by TF off-loop (`asyncio.to_thread`) via `_pattern_live_save_hits_sync` —
`store.save_job` creates/reuses daily **`cpj_live_<YYYYMMDD>_<tf>`** (≤40 chars, non-alphanumerics
in tf→`_`), `universe="live"`, `completed`, `data_through`=max `end_date`,
`params={"source":"pattern_live_task","date":<YYYYMMDD>}`, then `save_hits_batch`. Job
`total`/`done` = **distinct symbols with hits flushed today/TF** (not poll scope), so
`/summary.scanned` for `live` reports hit-symbol count. Missing `name` enriched from cached
instruments map (fail-soft). **Prune:** first flush of a new IST day/TF prunes prior days
(`delete_hits_for`, keep today's job); failure logs + retries next flush, never blocks save. **Identity
dedupe (follow-up):** before insert, identities `(symbol, timeframe, pattern_id, start_date)` with a
non-empty `start_date` are deleted under today's job (`store.delete_hits_by_identity`) and then
re-inserted — a re-detection later today **replaces** its earlier row instead of duplicating it. Hits
missing `start_date` **never dedupe** (always insert; the store also skips identities missing
symbol/`start_date`); a dedupe failure logs `hit dedupe failed tf=…; continuing` and saving proceeds
anyway (duplicates that flush only). Cross-day prune above still applies. **JSONL
fallback:** any DB failure appends hits to `{log_dir}/hits-YYYYMMDD.jsonl`, returns 0, never raises
into loop; cancelled flush re-buffers groups (§7 duplication window). **Shutdown `finally`** (inside
lifespan 5 s budget): stop-event first → shielded final flush ≤2 s → pool shutdown ≤1 s → seed
cancel+gather. `"live"` is **not scannable** (absent from backend registry; `POST /scan`
universe=live → 422, `get_universe("live")` raises). These are **live-loop hits** ≠ `/detect` hits
(on-demand, unstored) ≠ chart-live hits (`source="live"`); all get read-time derived fields
(`key_points`, `trigger_upper/lower`, `pct_to_trigger`, `display_status` — computed on read, never
stored), live-loop hits via stored read path.
### 4.6 Limiter: 30-min fix + clamps + queued timeout
`ACQUIRE_LUA` (`upstox_trader/rate_limiter.py`) previously enforced only 1 s/1 m — the **30-min
window was never counted**, permitting sustained breach. Now global + per-consumer counts checked
over 1800 s (caps §2.1). **Clamps:** `UPSTOX_RL_GLOBAL_30MIN_CAP` clamped to upstream **2000**
ceiling; each `UPSTOX_RL_CAP30_*` clamped to resolved global; present-but-invalid warns + falls back
to defaults (a stray `=20000` cannot recreate the breach). **Probes:** `remaining_minute_budget() =
min(minute_remaining, 30min_remaining)`; new `remaining_30min_budget()`; probes fail-safe `0` if
Redis down, `acquire()` fail-open except explicit refusal to timeout. **Chunk counting:**
`fetch_ohlc_batch_i1` and `fetch_ohlc_batch` (1d) call `_ohlc_chunk_allowed()` (`consumer="api"`,
timeout 2 s) per 500-key chunk pre-request; denied → skipped. **Fail-open alarm (follow-up):** `acquire()` still fails open (dead Redis must not
wedge every bot), but no longer silently — `_warn_fail_open` emits a throttled `logger.warning` (at
most once per **60s** per process; a successful script execution resets the throttle so the next
outage warns immediately) carrying **only** `consumer` + a reason category (`redis_unavailable` /
`script_error`), never exception text, tokens, headers or credentialed URLs — local limits are
disabled while the upstream cap still applies, so outages must be loud. **Queued:** `queued_rate_limiter.py`
local denials raise `LocalRateLimitTimeout` (`requests.Timeout` subclass) and no longer record a 429
circuit failure — local refusal is not upstream evidence.
### 4.7 Watch counting/live combos
`chart_patterns/watch.py`: `_ltp_batch` acquires (`consumer="api"`, 2 s) before each ≤400-key batch,
returns `{}` on denial (fail-open on limiter *errors*), denied symbols fall back to 1m tape in
`live()`. `"live"` joins `_SNAPSHOT_UNIVERSES` (`nifty500`, `nifty50`, `live`) so setups arm from
`pattern_live_task`-persisted jobs across `<setup>×<universe>×1D`; **computed setups skipped for
`"live"`** (they resolve constituents; live has none — live combos arm from persisted jobs instead).
### 4.8 Frontend: Live Intraday pseudo-universe
`LIVE_UNIVERSE="live"` (`src/state/chartPatterns.ts`) is **client-side only**, absent from backend
registry: `loadCatalog` appends it (label **Live Intraday**, count `0` hidden rather than borrowing
another pill's number; deduped if backend ever returns it). `isLiveUniverse()` matches id/label/case
variants (`?universe=LIVE` gates same). **Read-only:** `UniverseBar` disables Scan + shows live
note; `triggerScan` refuses live (current or pinned) with no POST; results/summary load via
free-form `universe` param against `cpj_live_*` jobs. **Matrix gated:** Matrix segment disabled in
live scope. **Sibling affordances:** same disabled treatment for ResultsPlaceholder "Scan now",
ResultsSurface Retry, filter-rail Replay-scan toggle. **Auto 1D→5m:** entering Live from a 1D
primary falls back to 5m (`liveTimeframeFallback` in `selectUniverse`; same on initial
`?universe=live&timeframe=1D` load) — swaps 1D for 5m, registry-order sorted, one patch/one reload
pass. **Muted disabled:** disabled live CTAs use neutral variant/tokens, not
orange-at-reduced-opacity — inert by design, not a faded primary.
### 4.9 Shell ticker wrap + filter chips (A+ blockers)
Found only in rendered screenshots, fixed before visual gate: **Ticker** (`MarketTicker.tsx`)
desktop tiles clipped at rail edge → desktop `flex-wrap:wrap`/`overflow-x:hidden`/auto-height wraps
to a **fully-visible second row**; mobile drawer keeps single-row horizontal scroll (`nowrap`).
**Chips** (`PatternFilterRail.tsx`) fixed-width+`truncate` ellipsised mid-word → content-sized
(`flex-none`/`max-w-full`, truncate removed) in `flex flex-wrap`; full labels show, oversized wrap
to second line inside chip.
### 4.10 Vite proxy split (Codespaces gotcha)
`vite.config.ts`: `VITE_PROXY_TARGET` overrides `/api`+`/ws` proxy targets **server-side only**
(fallback `VITE_API_BASE_URL`, then `http://127.0.0.1:8765`). Client must stay same-origin:
`VITE_API_BASE_URL` is also read client-side as absolute base, so pointing it at an alternate port
(`API_PORT` 8876) makes the **browser dial that port directly — fails in Codespaces**. Use
`VITE_PROXY_TARGET` for alternate port (§6). `start.sh` health waits are **60s** for both services
(`wait_for "API" …/api/health 60`, `wait_for "UI" … 60` — a loaded box can starve uvicorn startup
past shorter waits); its header alternate-port example is
`API_PORT=8876 UI_PORT=5273 VITE_PROXY_TARGET=http://127.0.0.1:8876 ./start.sh dev`.
### 4.11 Live status: registry + endpoint + FE badge (follow-up)
`chart_patterns.live.LIVE_STATUS` is the process-global, lock-guarded in-memory snapshot (a restart
resets it to defaults: `enabled=False`, null timestamps, zero counters), written after each poll by
`record_poll_stats(stats, seeded_done_count, total_symbols, pool_workers, enabled=True)` (wiring
`_pattern_live_record_status`, best-effort, never raises into the loop; also seeded once with empty
stats at task start) and read via `live_status_snapshot()` — a copy whose `detections_per_min` is
re-pruned on read over the trailing **300s** window, so the rate decays honestly between polls.
Fields: `enabled`, `last_poll_at`, `last_poll_duration_s`, `seeded_symbols`, `total_symbols`,
`appended_last`, `detections_last`, `detections_per_min`, `gaps_total`, `stale_total`,
`executor_fallback_total`, `pool_workers`, `updated_at` (gaps/stale/fallback accumulate across polls;
appended/detections are per-last-poll). **`GET /api/chart-patterns/live/status`** returns the sanitized
snapshot, fail-soft `{}` on any exception. Frontend (`UniverseBar`): **only in Live scope**,
`fetchLiveStatus()` polls every **60s** (`LIVE_STATUS_INTERVAL_MS`) and renders `patterns-live-status`
(`Live loop: poll … ago · seeded …/… · … det/min`, `Live loop starting…` before the first poll); any
failure or null response clears the signal and the badge **hides** — health is advisory, never an error
surface.
### 4.12 Alerts (opt-in): JSONL always + Telegram best-effort (follow-up)
Driven from the poll loop, not the sink: `_pattern_live_maybe_alert(alert_hits, log_dir)` runs on the
**pre-flush snapshot** after the flush (the shutdown finally-flush never alerts). Gates, all required:
`PATTERN_LIVE_ALERTS` on (default **off**, re-read per flush via `pattern_live_alerts_enabled()`),
hit `status == "confirmed"` (case-insensitive), symbol in the operator watchlist
(`PATTERN_LIVE_WATCHLIST`; empty watchlist → no alerts), and `confidence >=
PATTERN_LIVE_ALERT_MIN_CONFIDENCE` (default **90**, garbage falls back to 90). Deduped per IST day by
`_PATTERN_LIVE_ALERT_SEEN` on `(date, symbol, timeframe, pattern_id, direction, start_date)`, added
**before send** (the sink re-emits the same hit on every TF close); stale-day keys are pruned each
call. Every alert that fires **always** appends to `{log_dir}/alerts-<YYYYMMDD>.jsonl`
(ts/symbol/tf/pattern/status/confidence/target/stop) regardless of Telegram availability; Telegram
delivery is best-effort fire-and-forget via `_pattern_live_send_telegram` →
`trading.telegram_notifier.send_alert` (that module's own thread pool; gated by its `_is_available()`;
never raises into the loop). Telegram env names only — `TELEGRAM_ENABLED` / `TELEGRAM_BOT_TOKEN` /
`TELEGRAM_CHAT_ID` (root `config.TELEGRAM_CONFIG`, captured at import: **set before process start**).
### 4.13 EOD outcomes + digest: once/day after 15:31 (follow-up)
Checked each loop cycle **before** the poll gate (the grace gate closes at 15:39) by
`_pattern_live_maybe_run_eod_outcomes`: runs **once per IST day after 15:31**, `state["last_date"]`
set only on a completed digest — a missing grader or failed pass retries next cycle (bounded to that
day). The sync pass (`_pattern_live_run_eod_outcomes_sync`, via `asyncio.to_thread`) loads **raw** rows
via `store.query_live_hit_rows()` (no identity dedupe), keeps today's rows, and groups by identity
`(symbol, timeframe, pattern_id, start_date)`: **entry levels from the latest row** per identity
(max `(created_at, id)`), but the **grading anchor is first-seen `min(created_at)`** — re-detections
share a created batch, so grading from the latest row would leave zero bars after it. Bars after the
anchor come first from the in-memory `RingStore` 1m frame; symbols with no ring bars fall back to a
**full-day** 1m `market_data.fetch_candles(symbol, 1, today, today)` (limiter-counted on that path,
fail-soft `[]`). Grading is the pure `live.grade_hit_outcome(latest, bars)`: `target_hit` / `stop_hit`
(both levels in one bar → conservative `stop_hit`) / `neither` / `unknown`, with level defects
classified **before** racing bars — `missing_levels` (missing/non-positive entry/target/stop) and
`invalid_levels` (wrong-side target/stop vs entry) are **distinct buckets, never folded into
`ungraded`**. Outcomes (`outcome`, `outcome_at`, `mfe_pct`, `mae_pct`, `bars_after_count`) **merge**
into the latest row's `payload_json` via `store.update_hit_payloads` (existing keys preserved). Digest
written to `{log_dir}/digest-<YYYYMMDD>.json`: `date`, `total_hits` (identities graded),
`distinct_symbols`, `by_pattern`, `by_outcome`, `top_confirmed` (top 10 `confirmed` by confidence
desc: symbol/tf/pattern/confidence/outcome).
### 4.14 WS provisional (opt-in, default off; follow-up)
`PATTERN_LIVE_WS_PROVISIONAL` (default **off**; accessor re-reads env but the feed is captured **once**
at startup — restart to change) gates `chart_patterns/live_ws.py`. `live_ws_factory` is a
**process-wide singleton**: at most one `ProvisionalEngine` and one
`MarketDataStreamerV3(mode="ltpc")` streamer per process (Upstox allows 2 connections/user — one
long-lived connection, never per-viewer/request; disable/import/SDK failure yields `None`). Server
wiring `_pattern_live_start_ws(tiers, store, hit_sink)` is lazy-defensive via the config accessor
(disabled/unavailable → `None`, loop continues without provisional detections; handle stopped in the
shutdown `finally`). The engine (5m only; tiers allowing `5m` — T0/T1/T2) folds LTPC ticks into a
forming 5m bar and, at most once per IST minute per symbol, runs detection on closed 5m bars + the
forming bar, flags hits **`provisional=True`**, and emits them via the same `hit_sink` buffer →
daily-job flush. The flag is **persisted in `payload_json`** (`store._add_hit_rows`:
`"provisional": bool(hit.get("provisional"))` — `False` for closed-bar hits; no schema change).
**Retraction:** an identity that vanishes **while its 5m bin is still forming** is a retraction
candidate (`sink_retract` when wired); an identity from a bin that has since closed simply ages out
(closed-bar detection supersedes provisional state). Current server wiring passes only
`sink=hit_sink` (no `sink_retract`), so retraction currently drops the identity from the engine's
emitted set without a handler deleting an already-flushed row (§7). **LTPC volume caveat:** `ltq` is
the quantity of the last trade/update, not a delta stream — summing it over ticks can double-count
repeated updates and miss fills, so provisional volume is approximate and must not be trusted for
volume-confirmation logic the way closed official bars are. **Frontend chip is present at edit time:**
`PatternHitDTO.provisional?` is in `src/types/chartPatterns.ts` and `PatternCard` renders a muted
`PROVISIONAL` chip (`patterns-card-provisional-<symbol>`, title "may change or retract when the bar
closes") only when `hit.provisional === true`.
## 5. Verification evidence (recorded)
Counts are recorded branch-tree results (changelog Verification/Data-Ops); lane runs overlapped — do
not sum them; integrated tier numbers govern.
- **Tier-1 integration: 578 passed, 0 failed** (21 files, serial `-p no:xdist`, clean rerun
2026-12-15), exit 0. **Tier gate:** `scripts/ci/check_pytest_tiers.py --files <9 new backend test
files>` exit 0. **Unit collect: 157.**
- **Smokes:** DB hit-sink **10/10 PASS** (real tables: daily job create/reuse, batch save, name
paths); **Redis Lua PASS** on real Redis engine (30-min window, not mock); **live I1 smoke +
detection-on-close PASS with real hits** (RELIANCE 5m, 3 hits); **detector benchmark 17–27 ms** vs
**300 ms** (no 1m) / **170 ms** (with 1m) gates PASS (`scripts/benchmark_detectors.py`, synthetic
frames, no network/DB).
- **Live-run observations (recorded):** `done=` seeded count grows progressively (polls = seeded
subset, T0 first); poll lines report `symbols=/appended=/detections=/gaps=/hits_saved=/duration=`;
recorded **13:20 check: 800 patterns** in live scope.
- **Screenshots: 8 states @1600×1000 + manifest** in `docs/screenshots/live-patterns/` via
`tests/e2e/patterns-live-capture.spec.ts` (mocked fixtures: `default`, `live-selected` [live
pill/note, auto-grid, Scan+Matrix disabled], `tradeable-selected` [3,637 pill, list], `live-filters`
[Replay disabled], `matrix-tradeable`, `live-empty` [Scan-1D-now disabled], `live-error` [Retry
disabled], `loading`); visible post-fixes: ticker two rows (SENSEX visible), full chip labels, muted
disabled. **Evidence audit exit 0; independent verifier A+** (`UI_RULES.md` §7; no commit/push/PR
before A+).
- **Follow-up lanes (addendum, lane-reported; overlapping — do not sum):** Lane C combined **97**,
Lane E **54**, WS **67**, FE badge **152+32**, limiter alarm **54**. Post-merge targeted gates
supersede the pre-merge Tier-1 record above: backend targeted **556** + FE **455** (post-merge) are
the current gates; the **578** run remains the authoritative **pre-merge** integration gate, not a
post-merge count.
## 6. How to run/review locally
From `stock-screener-ui/` in a worktree you own (Codespaces:
`/workspaces/test-rag/.agent-worktrees/<task>/`).
### 6.1 Seed local DB (pinned `DATABASE_URL` caution)
Relative SQLite URLs resolve per-CWD/entry-point differently — seeding one file and serving another
is the classic failure. **Pin an absolute path** to your worktree DB for every step and for
`start.sh`; use only a throwaway local DB (`seed_instruments.py` **drops/recreates** the instruments
table in whatever DB resolves — never a shared/prod DB):
```bash
export DATABASE_URL="sqlite:////absolute/path/to/worktree/stock-screener-ui/db/local-live.db"  # pin first
.venv/bin/python scripts/fetch_instruments.py   # instruments JSON (browser UA; Cloudflare 403s urllib default)
.venv/bin/python -c "from db.database import init_db; init_db()"  # schema (Alembic upgrade head)
.venv/bin/python scripts/seed_instruments.py    # load instruments into pinned DB
.venv/bin/python scripts/seed_qa_data.py        # QA user/workspace (local QA DB only)
```
`UPSTOX_ANALYTICS_TOKEN` must be in env for any live fetch (I1 polls, seed fetches); without it
polls log failures and append nothing — no fallback credential.
### 6.2 Start on alternate ports
```bash
API_PORT=8876 UI_PORT=5174 VITE_PROXY_TARGET=http://127.0.0.1:8876 ./start.sh
```
`API_PORT`/`UI_PORT` move listeners off 8765/5173. **Do NOT set `VITE_API_BASE_URL` to the localhost
alternate port** — client-side read makes browser dial it directly and fail in Codespaces (§4.10);
leave client on same-origin proxy. `start.sh` waits **60s** for API health and UI startup (§4.10;
header example: `API_PORT=8876 UI_PORT=5273 VITE_PROXY_TARGET=http://127.0.0.1:8876 ./start.sh`).
`./start.sh restart` after backend edits (no `--reload`; stale
process serves old code).
### 6.3 Review steps
1. Open UI on `UI_PORT`; login **`qa@test.com`/`qa123` — local QA DB only** (exists only where
`seed_qa_data.py` ran against pinned DB).
2. Patterns (`/patterns`) → confirm count-less **Live Intraday** pill → select it: auto **1D→5m**,
Scan+Matrix disabled, live note shown.
3. In market hours watch hits accumulate unscanned; switch TFs (15m/1h/1D) + filters to confirm
read-only filtering over `cpj_live_*`. Off-hours expect empty auto-update state (polls market-gated;
seeding not grace-gated but no live closes off-hours).
4. Open a hit's symbol detail/chart: derived fields attach on stored read path.
### 6.4 Log lines to watch (`[PatternsLive]`, `logs/alphashri.log`)
| Line | Meaning |
|---|---|
| `detect pool created` | forkserver pool up (absence = sequential inline) |
| `seeding pass complete seeded=… skipped=… done=…` | seed progress; `done=` = poll-eligible count |
| `no seeded symbols yet (done=…); skipping poll` | startup seeding window |
| `poll symbols=… appended=… detections=… gaps=… hits_saved=… duration=…s` | per-cycle accounting + wall time |
| `WARNING poll cycle took … (>50s)` | next boundary may be missed/dropped (no backfill) |
| `seed failed …` / `seed returned False … will retry on rescan` | awaiting 60 s rescan |
| `retention prune failed tf=…; continuing` | prune retries next flush; saves unaffected |
| `DB hit persist failed tf=…; falling back to JSONL` | hits in `hits-YYYYMMDD.jsonl` |
| `forkserver unavailable (…); sequential detection` | degraded pool (never fork fallback) |
| `hit dedupe failed tf=…; continuing` | identity dedupe failed that flush; hits still saved (duplicates possible) |
| `alert path failed: …` | alerts sink failed soft; poll loop unaffected |
| `digest <date>: total=… symbols=… outcomes=…` | EOD outcomes+digest written once/day after 15:31 (`digest-<date>.json`) |
| `Upstox rate limiter fail-open … consumer=… reason=…` | limiter fail-open (local limits disabled); throttled ≤1/60s/process, consumer+reason only |
## 7. Known residuals/limits
- **Duplicate hit rows (partially replaced by identity dedupe):** re-detections of the same identity
`(symbol, timeframe, pattern_id, start_date)` later the same day now **replace** their earlier row in
the daily job (delete-then-insert in the sink, §4.5) instead of accumulating; the cross-day retention
prune still applies. Residual duplicates remain possible where identity cannot dedupe: hits missing
`start_date` never dedupe (always insert), a failed dedupe delete logs and saves anyway, and a
cancelled flush still re-buffers its groups while its in-flight save thread is detached
(`to_thread` cannot cancel a running thread) and may land the same hits the retry then re-saves —
read-side/UI dedupe still collapses those. Bounded, not eliminated.
- **WS provisional retraction not wired + LTPC volume (opt-in):** the engine retracts identities that
vanish inside their still-forming 5m bin via `sink_retract` **when wired**, but server wiring passes
only `sink=hit_sink`, so no retract handler deletes an already-flushed provisional row (§4.14);
LTPC `ltq` volume is approximate (summed last-trade quantities double-count/miss fills) and must not
drive volume-confirmation.
- **F3 watermark-before-dispatch at EOD:** phase-1 append advances watermark before phase-2
dispatch; dispatch failure/stop on final session-end cycle drops that tick's detections (`errors`++)
and watermark dedupe prevents re-dispatch next tick. Bar is in ring (not lost); only that close's
detection opportunity is. Stored-scan path covers data separately.
- **macOS PDEATHSIG no-op:** `prctl` unavailable → initializer silently no-ops; SIGTERM-stuck worker
can orphan. Linux covered via PDEATHSIG + `start.sh` port-reclaim child kill (TERM/KILL descendants
captured while parent alive).
- **>62 s poll drops minutes:** operator interval >62 s sleeps unaligned, minutes permanently
dropped; >~50 s cycles may overrun next boundary too. **No backfill** (snapshot source has no
history; later seed/rescan via `fetch_for_timeframe` is recovery). Surfaces as counted
`gaps`/dropped incomplete bars, not silent fiction.
- **1h live-vs-native stub (intentional):** historical resampler stub-merges <25%-width final bin
(15:15–15:30 `1h` stub) into previous 1h bar; live aggregator does **not** — final bin finalises as
its own bar at session end, live-derived bars authoritative (replace seeded at same ts). Live 1h
tail differs from native by exactly that stub, by design ("resampled 1h").
- **Merge-base snapshot:** at implementation/writing time branch was **622 commits behind
`develop`** (`git rev-list --count HEAD..origin/develop` then; snapshot figure, immediately stale).
Expect conflicts in always-touched shared files (per-day changelog, `CONTRACT.md`, server wiring);
keep both sides, re-run touched suites (`AGENTS.md` release-PR recovery).
## 8. File map (slice → key files)
| Slice | Key files | Notes |
|---|---|---|
| Bulk I1 fetch | `market_data/market_data.py` (`fetch_ohlc_batch_i1`, `_fetch_i1_chunk`, `_ohlc_chunk_allowed`) | 500-key chunks; `live`/`prev`/`last_price`; denied chunk skipped |
| Live engine | `chart_patterns/live.py` (`RingStore`, `LiveEngine`, `poll_i1_once`, `seed_from_fetch`, `assign_tiers`, `_detect_jobs_batch`, `_worker_init_pdeathsig`, `LIVE_STATUS`/`record_poll_stats`, `grade_hit_outcome`) | Columnar rings/guards; boundary finalize; append/detect split; signature skip; batch dispatch; status registry; EOD grader |
| WS provisional + live status | `chart_patterns/live_ws.py` (`ProvisionalEngine`, `live_ws_factory` singleton); `api/chart_patterns.py` (`GET /live/status`) | Opt-in (default off) singleton LTPC, 5m provisional, `provisional=True` in payload; status snapshot fail-soft `{}` |
| Server task/sink | `api_server_fastapi.py` (`pattern_live_task`, `_pattern_live_*`, `chart_patterns_bootstrap_task`) | Minute poll; seed/`seeded_done`; `cpj_live` sink/prune/identity-dedupe/JSONL; alerts + EOD outcomes/digest + status recording + WS start/stop; shutdown order |
| Config/universes/store | `chart_patterns/config.py`, `universes.py`, `store.py`, `candles.py` | `PATTERN_LIVE_*` accessors (alerts/WS envs included); tradeable set (`live` absent); `save_job`/`save_hits_batch`/`delete_hits_for`/`delete_hits_by_identity`/`query_live_hit_rows`/`update_hit_payloads`/`attach_derived_fields`; seed fetcher/resampler |
| Limiter | `upstox_trader/rate_limiter.py`, `queued_rate_limiter.py` | 1800 s `ACQUIRE_LUA`, clamps/probes, throttled fail-open alarm (consumer+reason only); `LocalRateLimitTimeout` |
| Watch | `chart_patterns/watch.py` (`_ltp_batch`, `_SNAPSHOT_UNIVERSES`) | Counted LTP + tape fallback; live combos, computed skipped |
| Frontend | `src/state/chartPatterns.ts` (`fetchLiveStatus`); `src/components/patterns/{UniverseBar,PatternFilterRail,PatternCard}.tsx` + results surfaces; `src/components/layout/MarketTicker.tsx`; `src/types/chartPatterns.ts` | Pseudo-universe/auto-5m/muted-disabled; live-status badge (60s, Live scope, fail-soft hide); PROVISIONAL chip when `provisional===true`; chips; ticker wrap |
| Launch/proxy | `vite.config.ts`, `start.sh` | `VITE_PROXY_TARGET` split; `API_PORT`/`UI_PORT`/`VITE_PROXY_TARGET` alternate-port example; 60s health waits; child kill on reclaim |
| Scripts/tests/evidence | `scripts/{benchmark_detectors,fetch_instruments,seed_instruments,seed_qa_data}.py`; `tests/test_pattern_live_task.py`, `test_chart_patterns_live*.py`, `test_market_data_i1.py`, `test_rate_limiter_30min.py`, `test_watch_ltp_limiter.py`, `test_live_sink_outcomes.py`, `test_live_ws.py`, `test_rate_limiter_alarm.py`, `e2e/patterns-live-capture.spec.ts`; `docs/screenshots/live-patterns/` | Benchmark vs gates; seeding; lane suites; 8-state evidence + manifest |
| Contract/changelog | `chart_patterns/CONTRACT.md`, `changelog/2026-12-15.md`, `docs/{MAP,AGENT_QUICKSTART}.md` | Frozen contract; dated record; pointers |
**No DB migration** shipped: live hits reuse `pattern_compute_jobs`/`pattern_hits` under
`universe="live"` daily jobs.
