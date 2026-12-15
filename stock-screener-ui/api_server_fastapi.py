#!/usr/bin/env python3
"""
FastAPI server for Alphashri with auto-reload.
Serves screener data and backtest API as JSON.

Run with: uvicorn api_server_fastapi:app --reload --port 8765
"""
import sys
import os
import logging
from pathlib import Path as PathlibPath
from contextlib import asynccontextmanager
from datetime import datetime
import asyncio
import time

_script_dir = PathlibPath(__file__).parent.absolute()
_project_root = _script_dir.parent
_scanners_dir = _project_root / 'scanners'
sys.path.insert(0, str(_project_root))
sys.path.insert(0, str(_scanners_dir))
sys.path.insert(0, str(_script_dir))

import config


def _ci_mode() -> bool:
    """True when running in CI/E2E: skip heavy optional startup (news, redis, background jobs)."""
    return os.getenv("CI_MODE", "").lower() in ("1", "true", "yes")


#: First-party parent loggers BACKEND_LOG_LEVEL applies to. Root is never
#: levelled (that would flood requests/urllib3/sqlalchemy/... at DEBUG);
#: uvicorn.* is never touched (uvicorn --log-level owns it). ``news_poller``
#: is deliberately absent: it self-sets INFO + its own FileHandler
#: (api/news/news_poller.py:227-234). Parents are named, not leaves, so
#: loggers created lazily after startup (e.g. backtest.* at first backtest
#: request) inherit the level.
_APP_LOGGER_NAMES = (
    "api_server_fastapi",
    "api",
    "backtest",
    "trading",
    "chart_patterns",
    "cache",
    "market_data",
    "market_feed",
    "catalyst_radar",
    "market_screen",
    "options_paper",
    "options_screener",
    "orderflow",
    "sections",
    "value_scan",
)

_APP_LOG_LEVEL_ENV_VARS = ("BACKEND_LOG_LEVEL", "LOG_LEVEL")

_LEVEL_BY_NAME = {
    "DEBUG": logging.DEBUG,
    "INFO": logging.INFO,
    "WARNING": logging.WARNING,
    "WARN": logging.WARNING,
    "ERROR": logging.ERROR,
    "CRITICAL": logging.CRITICAL,
    "FATAL": logging.CRITICAL,
}

_app_logging_configured = False
_app_log_level_applied: int | None = None


def _app_logging_should_configure() -> bool:
    """Lifespan guard: don't mutate global logging under pytest/CI_MODE.

    Importing this module must not reconfigure logging (tests, OpenAPI
    export, scripts); in app code the helper runs only from lifespan.
    """
    return (
        not _ci_mode()
        and "pytest" not in sys.modules
        and not os.getenv("PYTEST_CURRENT_TEST")
    )


def _configure_app_logging() -> int | None:
    """Apply BACKEND_LOG_LEVEL/LOG_LEVEL to first-party loggers only.

    Returns the applied level, or None when unset/invalid (levels left
    unchanged; an invalid value is warned about, not raised on).
    """
    global _app_logging_configured, _app_log_level_applied
    if _app_logging_configured:
        return _app_log_level_applied
    _app_logging_configured = True

    raw = None
    source = None
    for var in _APP_LOG_LEVEL_ENV_VARS:
        value = os.getenv(var, "").strip()
        if value:
            raw, source = value, var
            break
    if raw is None:
        return None

    level = _LEVEL_BY_NAME.get(raw.upper())
    if level is None:
        logging.getLogger("api_server_fastapi").warning(
            "Ignoring invalid %s=%r; app loggers keep their current "
            "effective level (WARNING by default). Valid values: %s",
            source,
            raw,
            ", ".join(_LEVEL_BY_NAME),
        )
        return None

    _app_log_level_applied = level
    for name in _APP_LOGGER_NAMES:
        logging.getLogger(name).setLevel(level)

    # DEBUG/INFO need a real handler: with no root handler they would pass
    # the logger gate and still die at lastResort (level WARNING). Add one
    # stderr handler to root (same destination lastResort/uvicorn.error
    # already use: start.sh redirects stderr to logs/alphashri.log, Docker
    # to container logs). No-op when a handler already exists (operator
    # --log-config / embedding app): never duplicate, and note that handler
    # then gates at its own level.
    if level < logging.WARNING and not logging.getLogger().handlers:
        handler = logging.StreamHandler(sys.stderr)
        handler.setLevel(logging.NOTSET)
        handler.setFormatter(
            logging.Formatter("%(levelname)s %(name)s: %(message)s")
        )
        handler._alphashri_app_handler = True  # type: ignore[attr-defined]
        logging.getLogger().addHandler(handler)
    return level


from fastapi import FastAPI, Query, Depends, HTTPException
from pydantic import BaseModel
from fastapi.staticfiles import StaticFiles
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES, GZipMiddleware
from starlette.requests import Request
from starlette.responses import Response
import uvicorn

import trending_upside

from upstox_trader.config_and_utils.free_indian_apis import TradingAPIFactory

from api.screener import (
    fetch_screener_data, _sanitize_for_json, PROFILE_META,
    PROFILES_WITH_52W_BUCKETS, _profile_meta, _passes_profile_filters,
    _build_rationale, _to_float,
)
from api.slow_api import SlowAPIMiddleware
from api.screener_api.screener_scan import _enrich_with_touch_history
from db.database import SessionLocal
from db.models import Stock52WeekTouch, Screener
from db.models.user import User
from api.auth import get_current_user
from api.symbols import _load_instruments, _instruments_cache, _instruments_loaded
from api.news_routes import (
    news_poller_task, news_startup_prefetch,
    news_ws_manager, sector_ws_manager,
)
from api.news.news_poller import _init_news_modules
from api.bots_api.bot_operations import bot_auto_recovery_task
from api.orderflow.auto_start import orderflow_auto_start_task
from trading import release_sync_watcher

_news_available = False
_llm_available = False
fetch_news = None
fetch_article_content = None
NEWS_SOURCES = []
article_analyzer = None

if _ci_mode():
    print("⚙️ CI_MODE enabled — skipping news module init")
else:
    _news_available, _llm_available, article_analyzer, fetch_news, fetch_article_content, NEWS_SOURCES = _init_news_modules()


def _build_prewarm_screeners(screeners) -> list:
    """Default tab first, then the rest in order, de-duplicated.

    The prewarm loop is sequential, so growing this list warms more screeners
    on startup without raising the Upstox request *rate* — no extra
    concurrency is introduced, only more queued work for the same workers.
    """
    ordered = ["trending"] + [s for s in screeners if s != "trending"]
    return list(dict.fromkeys(ordered))


PREWARM_SCREENERS = _build_prewarm_screeners([
    "trending", "buyer_interest", "high_momentum", "nifty_movers", "52w_high", "price_surge",
])
# How often the loop wakes to check staleness. The actual recompute cadence is
# fresh_ttl - PREWARM_INTERVAL (see the task below), so this is the *poll*, not
# the cost. Env-tunable so a constrained box can slow it without a code change.
PREWARM_INTERVAL = int(os.environ.get("PREWARM_INTERVAL_SEC", "60"))
# Spread the six screeners across the interval instead of firing them in one
# burst. Unstaggered, all six compute in the same tick: six TradingView fetches
# plus up to 6 × MAX_WORKERS(20) = 120 threads at once, every ~4 minutes. That
# burst is what shows up as a ~500ms /api/market/snapshot and as GIL contention
# in unrelated endpoints. Each screener now gets its own slot, so at most one
# heavy job is in flight at a time.
PREWARM_STAGGER_SEC = float(os.environ.get("PREWARM_STAGGER_SEC", "10"))

# The 52W sweep makes ~200 sequential Upstox calls (~100s), so the lock must
# outlive the compute: the 30s default expires mid-flight and lets a second
# request/prewarm start a duplicate sweep.
SCREENER_LOCK_TTL = 300
# How long a cold request without a range snapshot waits before answering 503.
SCREENER_COLD_TIMEOUT = 8.0
# How long a generic screener request waits for another worker's compute.
SCREENER_WAIT_TIMEOUT = 15.0


async def screener_prewarm_task():
    while True:
        try:
            if _is_market_hours():
                from cache.redis_client import make_cache_key, cache_ttl, stale_while_revalidate
                for index, screener_id in enumerate(PREWARM_SCREENERS):
                    # Stagger: the first screener starts immediately, each
                    # subsequent one waits a slot. Keeps at most one heavy
                    # compute in flight instead of six at once.
                    if index and PREWARM_STAGGER_SEC > 0:
                        await asyncio.sleep(PREWARM_STAGGER_SEC)
                    cache_key = make_cache_key("screener", "upstox", "intraday", screener_id)
                    ttl = cache_ttl(cache_key)
                    if ttl is None or ttl < PREWARM_INTERVAL:
                        try:
                            _prewarmed, _ = await stale_while_revalidate(
                                cache_key,
                                lambda s=screener_id: _compute_screener("upstox", "intraday", s, {}),
                                fresh_ttl=300,
                                lock_ttl=SCREENER_LOCK_TTL,
                            )
                            _remember_screener(cache_key, _prewarmed)
                        except Exception:
                            pass
            await asyncio.sleep(PREWARM_INTERVAL)
        except asyncio.CancelledError:
            break
        except Exception:
            await asyncio.sleep(PREWARM_INTERVAL)


def _is_market_hours() -> bool:
    """Returns True during Indian equity market hours (09:15-15:30 IST on trading days, excluding weekends/holidays).
    Delegates to the canonical trading.utils.is_market_open (respects MARKET_OPEN/MARKET_CLOSE + holiday calendar).
    Used to gate background prewarms (screeners, chart patterns, watch and market snapshots).
    """
    try:
        from trading.utils import is_market_open
        return is_market_open()
    except Exception:
        # Fallback (e.g. partial import env) — approximate window only
        hour = datetime.now(config.IST).hour
        return 8 <= hour <= 16


async def chart_patterns_bootstrap_task():
    """Chart-patterns background bootstrap (CONTRACT.md §5).

    Rehydrates active jobs on startup; during market hours, when no job is
    active, submits a default ``nifty500`` / ``1D`` scan. Repeats every
    ``PATTERN_SCAN_INTERVAL_SEC`` (default 900).
    """
    import os

    interval = int(os.environ.get("PATTERN_SCAN_INTERVAL_SEC", "900"))

    # Rehydrate queued/running jobs left over from a previous process.
    try:
        from chart_patterns import jobs as _cp_jobs

        n = await asyncio.to_thread(_cp_jobs.rehydrate)
        if n:
            print(f"[Patterns] Rehydrated {n} active job(s)")
    except Exception as e:
        _server_logger.warning("[Patterns] Rehydrate failed: %s", e)

    first = True
    while True:
        try:
            if first:
                await asyncio.sleep(5)
                first = False
            else:
                await asyncio.sleep(interval)

            if not _is_market_hours():
                continue

            from chart_patterns import jobs as _cp_jobs

            if _cp_jobs.list_active():
                continue
            try:
                dto = _cp_jobs.submit(
                    "nifty500", "1D", requested_by=None, params={"bootstrap": True}
                )
                print(f"[Patterns] Bootstrap scan queued: {dto['job_id']}")
            except _cp_jobs.QueueFullError:
                pass
        except asyncio.CancelledError:
            break
        except Exception as e:
            _server_logger.warning("[Patterns] Bootstrap task error: %s", e)
            await asyncio.sleep(60)


async def run_watch_snapshot_once() -> int:
    """One breakout-watch snapshot refresh, off the event loop.

    Returns the number of combos built (0 on failure). Never raises — the
    background task and tests share this seam.
    """
    try:
        from chart_patterns import watch as _watch

        return await asyncio.to_thread(_watch.refresh_snapshot)
    except Exception as e:
        _server_logger.warning("[Watch] Snapshot refresh failed: %s", e)
        return 0


async def watch_snapshot_task():
    """Precompute breakout-watch snapshots so ``GET /watch`` stays instant.

    ``watch.live()`` fans out per symbol (LTP → tape, TV metrics, vol_adj),
    which takes ~50s for 20 rows under market-hours contention when run
    inside the request. This task rebuilds the in-memory (+ Redis-mirrored)
    snapshot shortly after startup, then every
    ``WATCH_SNAPSHOT_INTERVAL_SEC`` (default 60) — gated to market hours via
    :func:`_is_market_hours`, off the event loop, and never blocking startup.
    """
    import os

    try:
        interval = int(os.environ.get("WATCH_SNAPSHOT_INTERVAL_SEC", "60"))
    except (TypeError, ValueError):
        interval = 60
    # Floor clamp: a 0/negative interval would busy-loop the refresh.
    interval = max(5, interval)

    first = True
    while True:
        try:
            if first:
                await asyncio.sleep(5)
                first = False
            else:
                await asyncio.sleep(interval)

            if not _is_market_hours():
                continue

            n = await run_watch_snapshot_once()
            print(f"[Watch] Snapshot refreshed ({n} combos)")
        except asyncio.CancelledError:
            break
        except Exception as e:
            _server_logger.warning("[Watch] Snapshot task error: %s", e)
            await asyncio.sleep(60)


async def market_snapshot_prewarm_task():
    """Keep ``all_equity`` market snapshot warm.

    Prompt first run shortly after startup, then every
    ``MARKET_SCREEN_PREWARM_INTERVAL_SEC`` (default 60s), gated to market
    hours. The TV scan runs off the event loop and never blocks the lifespan
    or any request.
    """
    import os

    interval = int(os.environ.get("MARKET_SCREEN_PREWARM_INTERVAL_SEC", "60"))
    first = True
    while True:
        try:
            if first:
                await asyncio.sleep(2)
                first = False
            else:
                await asyncio.sleep(interval)
            if not _is_market_hours():
                continue
            from api.market_screen.snapshot import (
                MAX_LIMIT as _snapshot_max_limit,
                build_snapshot,
            )
            await asyncio.to_thread(build_snapshot, "all_equity", _snapshot_max_limit, False)
            print("[Market Snapshot] all_equity prewarm complete")
        except asyncio.CancelledError:
            break
        except Exception as e:
            _server_logger.warning("[Market Snapshot] prewarm error: %s", e)
            await asyncio.sleep(30)


async def touch_recorder_task():
    """Persist daily 52W touches once per day after market close.

    Corroborates bar-based approach_type with the touch log
    (scripts/record_52w_touches.py). Disable with TOUCH_RECORDER_ENABLED=0.
    """
    import os

    if _ci_mode() or os.getenv("TOUCH_RECORDER_ENABLED", "1").lower() in ("0", "false", "no"):
        return

    import config as _config
    from datetime import datetime as _datetime

    last_run = None
    while True:
        try:
            now = _datetime.now(_config.IST)
            if now.hour >= 16 and last_run != now.date():
                from scripts.record_52w_touches import record_touches_for_all_screeners
                await asyncio.to_thread(record_touches_for_all_screeners)
                last_run = now.date()
        except asyncio.CancelledError:
            break
        except Exception as e:
            _server_logger.warning("⚠️ Touch recorder failed: %s", e)
        try:
            await asyncio.sleep(1800)
        except asyncio.CancelledError:
            break


def resource_sample(proc_status: str = "/proc/self/status", fd_dir: str = "/proc/self/fd") -> dict:
    """Current RSS (MB), thread count and open fd count for the API process.

    Pure read of /proc so it is safe to call from the event loop; a missing
    entry is reported as 0 instead of raising.
    """
    rss_kb = threads = fds = 0
    try:
        with open(proc_status) as fh:
            for line in fh:
                if line.startswith("VmRSS:"):
                    rss_kb = int(line.split()[1])
                elif line.startswith("Threads:"):
                    threads = int(line.split()[1])
    except (OSError, ValueError, IndexError):
        pass
    try:
        fds = len(os.listdir(fd_dir))
    except OSError:
        pass
    return {"rss_mb": round(rss_kb / 1024, 1), "threads": threads, "fds": fds}


async def resource_monitor_task():
    """Log RSS/threads/fds periodically so an overnight death is diagnosable.

    An OOM kill leaves nothing in the app log; the last sample before it is the
    only in-process evidence of growth. Disable with RESOURCE_LOG_INTERVAL_SEC=0.
    """
    import os

    try:
        interval = int(os.environ.get("RESOURCE_LOG_INTERVAL_SEC", "300"))
    except (TypeError, ValueError):
        interval = 300
    if interval <= 0 or _ci_mode():
        return
    while True:
        try:
            sample = resource_sample()
            print(
                f"[resources] rss_mb={sample['rss_mb']} "
                f"threads={sample['threads']} fds={sample['fds']}"
            )
            await asyncio.sleep(interval)
        except asyncio.CancelledError:
            break
        except Exception:
            await asyncio.sleep(interval)


async def db_backup_task():
    """Daily local SQLite backup with retention (see scripts/backup_db.py).

    Creates one timestamped backup per calendar day (skip_if_today), then
    re-checks periodically so a long-running process rolls over to the next
    day. Retention prunes old copies. Disable with DB_BACKUP_ENABLED=0.
    """
    import os

    if _ci_mode() or os.getenv("DB_BACKUP_ENABLED", "1").lower() in ("0", "false", "no"):
        return

    from scripts.backup_db import run_backup

    interval = int(os.getenv("DB_BACKUP_INTERVAL_SEC", str(6 * 3600)))
    while True:
        try:
            await asyncio.to_thread(run_backup, skip_if_today=True)
        except asyncio.CancelledError:
            break
        except Exception as e:
            _server_logger.warning("⚠️ DB backup failed: %s", e)
        try:
            await asyncio.sleep(interval)
        except asyncio.CancelledError:
            break


def _compute_screener(provider, mode, screener, profile_filters):
    screener_id = screener.replace('builtin:', '') if screener.startswith('builtin:') else screener
    data = fetch_screener_data(provider, mode, screener, profile_filters)
    data['applied_profile_filters'] = profile_filters

    # 52w_high already enriches touch history inside fetch_52w_high_data
    if screener_id != '52w_high':
        _enrich_with_touch_history(data, screener)

    return _sanitize_for_json(data)


_WARMING_SCREENERS: set[str] = set()
_WARM_TASKS: set[asyncio.Task] = set()

# In-process fallback so a Redis outage degrades to a TTL cache instead of a
# compute per request (with no Redis every cache_get misses, so every request
# would look cold).
_SCREENER_MEM_TTL = 300.0
_SCREENER_MEM_MAX = 16
_SCREENER_MEM: dict[str, tuple[object, float]] = {}


def _screener_mem_get(cache_key: str):
    entry = _SCREENER_MEM.get(cache_key)
    if entry is None:
        return None
    payload, ts = entry
    if time.monotonic() - ts > _SCREENER_MEM_TTL:
        _SCREENER_MEM.pop(cache_key, None)
        return None
    return payload


def _screener_mem_set(cache_key: str, payload) -> None:
    if payload is None:
        return
    while len(_SCREENER_MEM) >= _SCREENER_MEM_MAX:
        _SCREENER_MEM.pop(next(iter(_SCREENER_MEM)), None)
    _SCREENER_MEM[cache_key] = (payload, time.monotonic())


def _screener_probe(cache_key: str):
    """Return ``(payload, redis_is_serving)``; payload is None when nothing is cached.

    Runs off-loop (``to_thread``): the Redis probe may block on connect. The
    availability *flag* is not consulted because it lags a few failures behind,
    which would send the request back into a compute-per-request loop.
    """
    from cache.redis_client import cache_get, get_redis_client

    client = get_redis_client()
    if client is not None:
        return cache_get(cache_key), True
    return _screener_mem_get(cache_key), False


def _remember_screener(cache_key: str, data) -> None:
    """Mirror the payload into the process-local memo.

    Written unconditionally (cheap, bounded): the memo is only *read* while Redis
    is unavailable, so a healthy Redis never serves memo-stale data. Reading
    ``is_cache_available()`` here would need a blocking probe on the event loop.
    """
    _screener_mem_set(cache_key, data)


def _ensure_screener_warm(cache_key, provider, mode, screener, profile_filters) -> bool:
    """Start at most one warm per cache key; returns whether one was started."""
    if cache_key in _WARMING_SCREENERS:
        return False
    _WARMING_SCREENERS.add(cache_key)
    task = _spawn_task(
        "52w screener warm",
        lambda: _warm_screener_cache(cache_key, provider, mode, screener, profile_filters),
    )
    if task is None:
        _WARMING_SCREENERS.discard(cache_key)
        return False
    # The loop holds tasks weakly: without a strong reference the warm can be
    # collected mid-flight and leave the cache cold forever.
    _WARM_TASKS.add(task)
    task.add_done_callback(_WARM_TASKS.discard)
    return True


async def _warm_screener_cache(cache_key, provider, mode, screener, profile_filters):
    """Fill a cold screener cache off the request path."""
    try:
        from cache.redis_client import stale_while_revalidate

        data, _ = await stale_while_revalidate(
            cache_key,
            lambda: _compute_screener(provider, mode, screener, profile_filters),
            fresh_ttl=300,
            lock_ttl=SCREENER_LOCK_TTL,
        )
        _remember_screener(cache_key, data)
    except asyncio.CancelledError:
        raise
    except Exception as e:
        _server_logger.warning("⚠️ %s screener warm failed: %s", screener, e)
    finally:
        _WARMING_SCREENERS.discard(cache_key)


def _spawn_task(label: str, factory, *, started: str = "🔄 {label} started", failed: str = "⚠️ {label} failed: {e}"):
    """Create a background task; return None on failure (matches existing fail-soft startup)."""
    try:
        task = asyncio.create_task(factory())
        print(started.format(label=label))
        return task
    except Exception as e:
        _server_logger.warning(failed.format(label=label, e="%s"), e)
        return None


# Bound on how long lifespan shutdown waits for cancelled background tasks.
# A cancelled Task cannot cancel work already dispatched to asyncio.to_thread()
# (e.g. the event-radar SEC EDGAR request has a 30s socket timeout), so an
# unbounded gather would let one stuck worker hold shutdown open indefinitely.
# 5s is long enough for a cooperative task to observe cancellation and run its
# finally-block cleanup, but far shorter than any upstream socket timeout.
_SHUTDOWN_CANCEL_TIMEOUT_SEC = 5.0


async def _shutdown_cancel_and_wait(*tasks, timeout: float = _SHUTDOWN_CANCEL_TIMEOUT_SEC):
    """Cancel the given tasks and await them within a bounded shutdown budget."""
    live = [t for t in tasks if t is not None]
    for task in live:
        task.cancel()
    if not live:
        return
    try:
        await asyncio.wait_for(
            asyncio.gather(*live, return_exceptions=True),
            timeout=timeout,
        )
    except asyncio.TimeoutError:
        remaining = sum(1 for t in live if not t.done())
        if remaining:
            print(
                f"⚠️ Shutdown: {remaining} background task(s) did not stop "
                f"within {timeout:.0f}s"
            )


def _prebuild_route_dependants(app: FastAPI) -> int:
    """Build included-router dependants at boot rather than on the first request.

    FastAPI 0.143 expands each ``include_router`` wrapper lazily through
    ``effective_candidates()`` on the first matching request; that expansion
    builds every route's Dependant and Pydantic models (~330 ms across this
    app). Calling it here moves that cost off the first request entirely.

    Returns the number of wrappers prebuilt so the lifespan can report it.
    """
    built = 0
    for route in app.router.routes:
        # `effective_candidates` is a private, version-dependent FastAPI hook on
        # the `_IncludedRouter` wrapper, not on plain APIRoutes. The hasattr
        # guard makes this best-effort: a FastAPI release that builds candidates
        # elsewhere skips the optimisation instead of breaking startup.
        if not hasattr(route, "effective_candidates"):
            continue
        route.effective_candidates()
        built += 1
    return built


@asynccontextmanager
async def lifespan(app: FastAPI):
    print(f'🚀 Alphashri API starting...')
    # First-party log levels from BACKEND_LOG_LEVEL/LOG_LEVEL. Must run
    # here: after uvicorn configured its handlers, before background
    # tasks start, and before install_error_redaction() (which runs
    # before the startup try) so its snapshot includes any root
    # handler added by _configure_app_logging.
    if _app_logging_should_configure():
        try:
            _configure_app_logging()
        except Exception as e:
            _server_logger.exception("⚠️ App logging config skipped")
    prewarm = None
    _release_sync_task = None
    news_poller = None
    _prefetch_task = None
    _recovery_task = None
    _db_backup_task = None
    _patterns_task = None
    _watch_task = None
    _dashboard_task = None
    _touch_task = None
    _nifty_tape_task = None
    _nifty_snapshot_task = None
    _chain10s_task = None
    _nifty_stream_task = None
    _nifty_oi_task = None
    _nifty_spot_task = None
    _nifty_md_task = None
    _market_snapshot_task = None
    # Initialise every task var so a CI_MODE or failed-startup path can
    # reach shutdown without NameError. The first four are cancelled
    # via _shutdown_cancel_and_wait below, not the individual cancels.
    _nifty_futures_task = None
    _sensex_futures_task = None
    _options_recorder_task = None
    _tick_tape_task = None
    _orderflow_auto_task = None
    _fyers_refresh_task = None
    _resource_task = None
    _notifier_task = None
    ci = _ci_mode()
    redis_connected = False
    # Scrub credential-adjacent values from broker/transport error logs.
    # Snapshot-attaches to handlers existing now, so install after
    # uvicorn's handlers exist and before the startup try; import-time
    # records and handlers added later stay unfiltered.
    try:
        from api.log_redaction import install_error_redaction

        install_error_redaction()
    except Exception as e:
        _server_logger.exception("⚠️ Log redaction not installed")
    try:
        from db.database import init_db
        init_db()
        print("✅ Database initialized")

        _prebuilt = _prebuild_route_dependants(app)
        print(f"⚡ Prebuilt route dependants for {_prebuilt} included router(s)")

        try:
            from trading.holidays_seed import seed_missing_holidays

            _added_holidays = seed_missing_holidays()
            if _added_holidays:
                print(f"✅ Seeded {_added_holidays} missing market holiday(s)")
        except Exception as e:
            _server_logger.exception("⚠️ Holiday seeding skipped")

        if ci:
            print("⚙️ CI_MODE enabled — skipping Redis and background tasks")
            try:
                import db.models  # noqa: F401 — register all models on Base.metadata
                from db.database import Base as _BaseAll, engine as _engine_all
                _BaseAll.metadata.create_all(bind=_engine_all)
                print("✅ CI mode: database schema created")
            except Exception as e:
                _server_logger.exception("⚠️ CI mode: schema creation failed")
        else:
            from cache.redis_client import get_redis_client, is_cache_available, _load_stats_from_redis
            get_redis_client()
            if is_cache_available():
                _load_stats_from_redis()
                redis_connected = True
                print("✅ Redis cache connected")
            else:
                print("⚠️ Redis unavailable — caching disabled")
        _load_instruments()
        try:
            from api.fyers_refresh import ensure_fyers_access_token

            ensure_fyers_access_token()
            print("✅ Fyers access token ensured")
        except Exception as e:
            _server_logger.exception("⚠️ Fyers token ensure failed")
        try:
            # Auto-create price_surge_events table (may not exist yet on fresh databases)
            from db.database import engine as _engine, Base as _Base
            from db.models.price_surge import PriceSurgeEvent
            _Base.metadata.create_all(bind=_engine, tables=[PriceSurgeEvent.__table__])
            # `create_all` skips an existing table, including its indexes.
            from sqlalchemy import text as _sql_text
            with _engine.begin() as _conn:
                _conn.execute(_sql_text(
                    "CREATE INDEX IF NOT EXISTS ix_price_surge_events_created_at "
                    "ON price_surge_events (created_at)"
                ))
        except Exception:
            pass
        if not ci:
            try:
                news_poller = asyncio.create_task(news_poller_task())
                print("📰 News poller started")
            except Exception:
                _server_logger.exception("News poller failed")
            _prefetch_task = _spawn_task("News prefetch", news_startup_prefetch, started="📰 News prefetch scheduled")
            prewarm = _spawn_task("Screener pre-warm", screener_prewarm_task, started="🔄 Screener pre-warm started", failed="⚠️ Screener prewarm failed: {e}")

            if os.getenv("RELEASE_SYNC_ENABLED", "1").strip().lower() not in ("0", "false", "no"):
                _release_sync_task = _spawn_task("52W Release Sync", release_sync_watcher.release_sync_task, started="📦 52W release sync task started", failed="⚠️ 52W release sync failed: {e}")

            if os.getenv("NOTIFIER_ENABLED", "1").strip().lower() not in ("0", "false", "no"):
                try:
                    from api.notifier.service import notifier_task
                    _notifier_task = _spawn_task("Global notifier", notifier_task, started="🔔 Global notifier task started", failed="⚠️ Global notifier task failed: {e}")
                except Exception as e:
                    _server_logger.exception("⚠️ Global notifier task failed")

            _recovery_task = _spawn_task("Bot auto-recovery", bot_auto_recovery_task, started="🔄 Bot auto-recovery task started", failed="⚠️ Bot auto-recovery task failed: {e}")

            _db_backup_task = _spawn_task("DB backup", db_backup_task, started="💾 DB backup task started", failed="⚠️ DB backup task failed: {e}")

            _patterns_task = _spawn_task("Chart-patterns", chart_patterns_bootstrap_task, started="📐 Chart-patterns background task started", failed="⚠️ Chart-patterns task failed: {e}")

            _watch_task = _spawn_task("Watch snapshot", watch_snapshot_task, started="👀 Watch snapshot background task started", failed="⚠️ Watch snapshot task failed: {e}")

            from api.screener_api.dashboard import dashboard_prewarm_task
            _dashboard_task = _spawn_task("Screener dashboard prewarm", dashboard_prewarm_task, started="📊 Screener dashboard prewarm task started", failed="⚠️ Screener dashboard prewarm failed: {e}")
            _market_snapshot_task = _spawn_task("Market snapshot prewarm", market_snapshot_prewarm_task, started="📸 Market snapshot prewarm started", failed="⚠️ Market snapshot prewarm failed: {e}")

            try:
                _touch_task = asyncio.create_task(touch_recorder_task())
                print("👆 52W touch recorder started")
            except Exception as e:
                _server_logger.exception("⚠️ Touch recorder failed")
                _touch_task = None

            from api.reports_api.nifty import start_nifty_tape_task
            _nifty_tape_task = _spawn_task("Nifty OI tape", start_nifty_tape_task, started="📼 Nifty OI tape task started", failed="⚠️ Nifty tape task failed: {e}")

            from api.reports_api.nifty import nifty_snapshot_task, SNAPSHOT_REFRESH_SEC
            _nifty_snapshot_task = _spawn_task("Nifty snapshot refresh", nifty_snapshot_task, started=f"📸 Nifty snapshot refresh task started ({SNAPSHOT_REFRESH_SEC:.0f}s)", failed="⚠️ Nifty snapshot refresh failed: {e}")

            from api.reports_api.nifty_futures import start_nifty_futures_task
            _nifty_futures_task = _spawn_task("Nifty futures recorder", start_nifty_futures_task, started="📈 Nifty futures/basis recorder started", failed="⚠️ Nifty futures recorder failed: {e}")

            from api.reports_api.sensex_futures import start_sensex_futures_task
            _sensex_futures_task = _spawn_task("Sensex futures recorder", start_sensex_futures_task, started="📈 Sensex futures/basis recorder started", failed="⚠️ Sensex futures recorder failed: {e}")

            from api.reports_api.options_recorder import start_options_recorder_task
            _options_recorder_task = _spawn_task("Options recorder (SENSEX/RELIANCE)", start_options_recorder_task, started="📼 Options recorder (SENSEX/RELIANCE) started", failed="⚠️ Options recorder failed: {e}")

            try:
                from api.reports_api.chain10s import start_chain10s_task
                _chain10s_task = start_chain10s_task()
                print("⏱️ 10s chain snapshots task started" if _chain10s_task else "⏱️ 10s chain snapshots disabled")
            except Exception as e:
                _server_logger.exception("⚠️ 10s chain task failed")

            try:
                from api.reports_api.ticks import start_tick_tape_task
                _tick_tape_task = start_tick_tape_task()
                print("⏱️ 1s spot tick tape task started" if _tick_tape_task else "⏱️ 1s spot tick tape disabled")
            except Exception as e:
                _server_logger.exception("⚠️ 1s tick tape task failed")
            from api.reports_api.nifty_stream import nifty_burst_watch_task
            _nifty_stream_task = _spawn_task("Nifty burst stream watcher", nifty_burst_watch_task, started="📡 Nifty burst stream watcher started", failed="⚠️ Nifty burst stream watcher failed: {e}")
            try:
                from api.reports_api.nifty_ws import start_nifty_spot_tick_task
                _nifty_spot_task = start_nifty_spot_tick_task()
                print("📍 Nifty spot tick task started")
            except Exception as e:
                _server_logger.exception("⚠️ Nifty spot tick task failed")
                _nifty_spot_task = None
            try:
                # Upstox Market-Data WS. OFF by default: from most networks the
                # WS upgrade is Cloudflare-1010 blocked, and the official 302
                # upgrade-redirect can't be followed by websockets /
                # websocket-client / curl_cffi (they 403 on the WAF or refuse
                # the 302). REST (httpx) is unaffected, so the report falls back
                # to it. Enable with NIFTY_MD_WS=1 on a network where the feed
                # is reachable.
                import os as _os
                if _os.getenv("NIFTY_MD_WS", "").lower() in ("1", "true", "yes"):
                    from api.reports_api.nifty_md import start_nifty_md_task
                    _maybe_task = start_nifty_md_task()
                    if asyncio.iscoroutine(_maybe_task):
                        _maybe_task = asyncio.create_task(_maybe_task)
                    _nifty_md_task = _maybe_task
                    print("🔌 Nifty MD WS task started")
                else:
                    _nifty_md_task = None
                    print("🔌 Nifty MD WS disabled (NIFTY_MD_WS=1 to enable; Cloudflare-blocked on most networks)")
            except Exception as e:
                _server_logger.exception("⚠️ Nifty MD task failed")
                _nifty_md_task = None
            try:
                # P1: live OI over the WebSocket. OFF unless NIFTY_OI_STREAM=1,
                # and shadow-logged by default — an unvalidated live feed must
                # not enable itself on a trading morning.
                from api.reports_api.nifty_oi_stream import ENABLED as _oi_enabled
                from api.reports_api.nifty_oi_stream import nifty_oi_stream_task

                if _oi_enabled:
                    _nifty_oi_task = asyncio.create_task(nifty_oi_stream_task())
                    print("🔌 Nifty OI websocket stream started")
                else:
                    _nifty_oi_task = None
                    print("🔌 Nifty OI websocket stream disabled (NIFTY_OI_STREAM=1 to enable)")
            except Exception as e:
                _server_logger.exception("⚠️ Nifty OI stream failed")
                _nifty_oi_task = None

            # --- Order flow auto-start (market hours) ---
            _orderflow_auto_task = _spawn_task(
                "Order flow auto-start",
                orderflow_auto_start_task,
                started="⏰ Order flow auto-start task started",
                failed="⚠️ Order flow auto-start task failed: {e}",
            )

            # --- Fyers access-token refresh (every 5 min) ---
            try:
                from api.fyers_refresh import fyers_refresh_task

                _fyers_refresh_task = asyncio.create_task(fyers_refresh_task())
                print("🔄 Fyers refresh task started")
            except Exception as e:
                _server_logger.exception("⚠️ Fyers refresh task failed")
                _fyers_refresh_task = None

            _resource_task = _spawn_task(
                "Resource monitor",
                resource_monitor_task,
                started="📈 Resource monitor started",
                failed="⚠️ Resource monitor failed: {e}",
            )
    except Exception:
        _server_logger.exception("Startup failed")
    yield
    if prewarm:
        prewarm.cancel()
    if _release_sync_task:
        _release_sync_task.cancel()
    if _notifier_task:
        _notifier_task.cancel()
    if news_poller:
        news_poller.cancel()
    if _prefetch_task:
        _prefetch_task.cancel()
    if _recovery_task:
        _recovery_task.cancel()
    if _db_backup_task:
        _db_backup_task.cancel()
    if _patterns_task:
        _patterns_task.cancel()
    if _watch_task:
        _watch_task.cancel()
    if _dashboard_task:
        _dashboard_task.cancel()
    if _market_snapshot_task:
        _market_snapshot_task.cancel()
    # Four tasks had no individual cancel above. Cancel and await them
    # within a bounded budget so a stuck to_thread worker cannot hang shutdown.
    await _shutdown_cancel_and_wait(
        _nifty_futures_task,
        _sensex_futures_task,
        _options_recorder_task,
        _tick_tape_task,
    )
    if _orderflow_auto_task:
        _orderflow_auto_task.cancel()
        try:
            await _orderflow_auto_task
        except asyncio.CancelledError:  # pragma: no cover - cancellation is the point
            pass
    if _fyers_refresh_task:
        _fyers_refresh_task.cancel()
        try:
            await _fyers_refresh_task
        except asyncio.CancelledError:  # pragma: no cover
            pass
    if _resource_task:
        _resource_task.cancel()
    if _touch_task:
        _touch_task.cancel()
    if _nifty_tape_task:
        _nifty_tape_task.cancel()
    if _nifty_snapshot_task:
        _nifty_snapshot_task.cancel()
    if _chain10s_task:
        _chain10s_task.cancel()
    if _nifty_stream_task:
        _nifty_stream_task.cancel()
    if _nifty_spot_task:
        _nifty_spot_task.cancel()
    if _nifty_md_task is not None:
        try:
            _nifty_md_task.cancel()
        except Exception:
            pass
        _nifty_md_task = None
    try:
        from api.reports_api.nifty_md import stop_nifty_md_task
        stop_nifty_md_task()
    except Exception:
        pass
    if _nifty_oi_task:
        _nifty_oi_task.cancel()

    try:
        from api.bots_api.bots_router import stop_bot_process, _bot_processes
        for user_id in list(_bot_processes.keys()):
            for bot_id in list(_bot_processes.get(user_id, {}).keys()):
                try:
                    stop_bot_process(user_id, bot_id)
                except Exception:
                    pass
        print("🤖 Running bots stopped")
    except Exception:
        pass

    print("📰 News poller stopped")
    if redis_connected:
        from cache.redis_client import close_redis
        close_redis()
    from db.database import engine
    engine.dispose()
    print("🔌 Redis closed, DB pool disposed")


OPENAPI_TAGS = [
    {"name": "health", "description": "Liveness / readiness probes."},
    {"name": "auth", "description": "Registration, login, refresh, logout and current-user."},
    {"name": "screeners", "description": "Saved screener CRUD (user-defined screens)."},
    {"name": "screener", "description": "Screener scans, saved profiles and 52-week range data."},
    {"name": "chart", "description": "OHLCV chart preview and per-symbol price series."},
    {"name": "chart-patterns", "description": "Candlestick pattern detection, scans and timeframes."},
    {"name": "levels", "description": "Additive fused LevelBook S/R and trendline levels (read-only)."},
    {"name": "Paper Trading", "description": "Paper portfolio, positions, trades and order simulation."},
    {"name": "Paper Trading Live", "description": "Server-sent live price stream for open paper positions."},
    {"name": "Bots", "description": "Multi-strategy bot lifecycle, status, logs and performance."},
    {"name": "strategies", "description": "Strategy configuration CRUD and templates."},
    {"name": "strategy-performance", "description": "Aggregated strategy performance metrics."},
    {"name": "strategy-runner", "description": "Strategy runner control plane."},
    {"name": "backtest", "description": "Backtest runs, progress, results and cost model."},
    {"name": "reports", "description": "Generated market reports and delivery."},
    {"name": "reports-nifty", "description": "Nifty report, bursts, structure, positioning and verdicts."},
    {"name": "reports-nifty-intel", "description": "Nifty intelligence aggregates."},
    {"name": "options", "description": "Options chain, analytics and sentiment."},
    {"name": "options-report", "description": "Options report generation."},
    {"name": "options-walls", "description": "Options wall / gamma exposure levels."},
    {"name": "options-recorder", "description": "Options tick recorder control."},
    {"name": "options-history", "description": "Historical options data."},
    {"name": "options-screener", "description": "F&O momentum OTM options screener."},
    {"name": "Options Paper", "description": "Multi-leg options paper orders, positions and replay."},
    {"name": "market-ticker", "description": "Live index and commodity ticker data."},
    {"name": "symbols", "description": "Symbol search and instrument lookup."},
    {"name": "news", "description": "News feed, articles and sources."},
    {"name": "news-charts", "description": "News-linked chart annotations."},
    {"name": "value", "description": "Deep Value screener (India / USA / Global)."},
    {"name": "market", "description": "NSE market snapshot powering the one-page screener."},
    {"name": "catalysts", "description": "Home Monitor: ranked scheduled and breaking market catalysts."},
    {"name": "sector", "description": "Sector rotation and sector-level analytics."},
    {"name": "rotation", "description": "Market rotation analytics."},
    {"name": "correlation", "description": "Cross-asset correlation matrices."},
    {"name": "sections", "description": "User-defined signal sections scanned from one market frame."},
    {"name": "heatmap", "description": "Market heatmap data."},
    {"name": "holidays", "description": "Exchange holiday calendar."},
    {"name": "agri", "description": "Agri commodity endpoints."},
    {"name": "brokers", "description": "Broker connections and OAuth."},
    {"name": "replay", "description": "Historical replay engine."},
    {"name": "user-configs", "description": "Per-user saved screen state (one default per scope)."},
    {"name": "poc", "description": "POC / NQ strategy tooling."},
    {"name": "Order Flow", "description": "Order flow, depth and tape (incl. /ws WebSocket bridge)."},
    {"name": "Notifications", "description": "User notifications."},
    {"name": "Trading Agents", "description": "Multi-agent LLM chat, analysis and streaming."},
    {"name": "admin", "description": "Admin-only maintenance endpoints."},
    {"name": "debug", "description": "Diagnostics — not for production use."},
]

_API_DESCRIPTION = """\
Market data, screener, paper-trading and bot APIs for Indian (NSE) and US markets.

## Authentication
1. `POST /api/auth/login` with `{"email": "...", "password": "..."}`.
2. Copy `access_token` from the response.
3. Click **Authorize** (top right), paste the token into the `bearerAuth` field.
4. Send requests; the UI adds `Authorization: Bearer <token>`.

## Notes
- Base URL in local development: `http://localhost:8765`.
- WebSocket routes (`/ws/nifty/*`) are not represented in this schema.
- Endpoints marked with a padlock require a bearer token.
"""

app = FastAPI(
    title="Alphashri API",
    description=_API_DESCRIPTION,
    version=os.getenv("APP_VERSION", "0.1.0"),
    contact={"name": "Alphashri Support"},
    license_info={"name": "Proprietary"},
    servers=[
        {"url": "http://localhost:8765", "description": "Local development"},
    ],
    openapi_tags=OPENAPI_TAGS,
    lifespan=lifespan,
    # FastAPI's native OTEL path calls OpenTelemetry's single-argument
    # get_logger with three arguments when a logger provider is configured
    # (the CI environment has one), 500ing every request. The app does not
    # use FastAPI's native telemetry, so keep it off.
    telemetry={"tracing": False, "metrics": False, "logs": False},
)

_server_logger = logging.getLogger(__name__)


@app.exception_handler(HTTPException)
async def _structured_http_exception_handler(request: Request, exc: HTTPException):
    """Structured missing-credential errors; default shape for everything else.

    ``api.upstox_token.get_upstox_token`` raises a plain-string 503. Routes
    that call it directly (correlation, backtest, chart, ...) get the same
    structured ``detail.code`` the options surfaces already return, so the UI
    has one shape to render. Every other HTTPException keeps FastAPI's
    default ``{"detail": ...}`` body byte-for-byte.
    """
    detail = exc.detail
    if (
        exc.status_code == 503
        and isinstance(detail, str)
        and "credential not configured" in detail.lower()
    ):
        _server_logger.warning(
            "upstox credential not configured (structured 503 for %s)", request.url.path
        )
        detail = {
            "code": "upstox_credential_missing",
            "detail": "Upstox credential not configured. Set UPSTOX_ANALYTICS_TOKEN in the environment.",
        }
    return JSONResponse(
        status_code=exc.status_code, content={"detail": detail}, headers=exc.headers
    )


@app.exception_handler(Exception)
async def _unhandled_exception_handler(request: Request, exc: Exception):
    """Catch-all: structured JSON 500 instead of Starlette's plain-text page.

    Exception text is logged server-side only — it can carry internal paths,
    upstream bodies and token-shaped strings.
    """
    _server_logger.exception("unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=500,
        content={
            "detail": {
                "code": "internal_error",
                "detail": "Internal server error. Retry shortly; if it persists, check the server log.",
            }
        },
    )


def _include_api(module_path: str, router_attr: str, label: str, msg: str | None = None) -> bool:
    """Import and mount a router; fail soft and print like the existing blocks."""
    try:
        import importlib

        module = importlib.import_module(module_path)
        app.include_router(getattr(module, router_attr))
        print(msg or f"✅ {label} API loaded")
        return True
    except Exception as e:
        _server_logger.exception("⚠️ Could not load %s API", label)
        return False


# The saved-config PUT sends `If-Match` (base revision). It must be listed here
# or the browser preflight fails before the request ever leaves the page. The
# conditional/cache family is included as a group because the same client sends
# `If-None-Match` on revalidation and intermediaries add `Cache-Control`/`Pragma`.
CORS_ALLOW_METHODS = "GET, POST, PUT, DELETE, PATCH, OPTIONS"
CORS_ALLOW_HEADERS = (
    "Content-Type, Authorization, X-Requested-With, "
    "If-Match, If-None-Match, If-Modified-Since, Cache-Control, Pragma"
)
# Without this the browser hides the revision and retry hint from JS, so the
# client cannot read what it is supposed to send back in `If-Match`/backoff.
CORS_EXPOSE_HEADERS = "ETag, Retry-After"


def _add_vary_origin(response: Response) -> None:
    """Append `Origin` to `Vary` without clobbering `Accept-Encoding` from GZip."""
    vary = response.headers.get("vary")
    if vary is None:
        response.headers["Vary"] = "Origin"
        return
    tokens = [token.strip().lower() for token in vary.split(",")]
    if "origin" not in tokens:
        response.headers["Vary"] = f"{vary}, Origin"


class DynamicCORSMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        origin = request.headers.get("origin")
        if origin and config.is_origin_allowed(origin):
            if request.method == "OPTIONS":
                response = Response(status_code=204)
                response.headers["Access-Control-Allow-Origin"] = origin
                response.headers["Access-Control-Allow-Credentials"] = "true"
                response.headers["Access-Control-Allow-Methods"] = CORS_ALLOW_METHODS
                response.headers["Access-Control-Allow-Headers"] = CORS_ALLOW_HEADERS
                response.headers["Access-Control-Expose-Headers"] = CORS_EXPOSE_HEADERS
                response.headers["Access-Control-Max-Age"] = "86400"
                _add_vary_origin(response)
                return response
            response = await call_next(request)
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Credentials"] = "true"
            response.headers["Access-Control-Expose-Headers"] = CORS_EXPOSE_HEADERS
            _add_vary_origin(response)
            return response
        return await call_next(request)


app.add_middleware(DynamicCORSMiddleware)

# GZip cuts the patterns read path (`/results` ~6.9 MB raw at 500-bar cards)
# to ~1.8 MB on the wire; browsers accept it by default. The excluded-types
# list is pinned (not left to the library default) because it guarantees the
# SSE streams (`text/event-stream`) never buffer behind a gzip layer — events
# must interleave immediately, and `Cache-Control: no-cache` alone does not
# prevent compression. `compresslevel=5` is benchmarked on a 6.81 MiB
# `/results` body (185 items x 500 bars): level 5 → 1.83 MB (ratio 0.257) in
# ~208 ms vs level 9 → 1.75 MB (0.246) in ~1078 ms — 4.4% larger wire but
# ~5x less CPU; level 6 buys only 28 KB more for ~57% more CPU than level 5.
app.add_middleware(
    GZipMiddleware,
    minimum_size=1024,
    compresslevel=5,
    exclude_content_types=DEFAULT_EXCLUDED_CONTENT_TYPES,
)

# Added last so it wraps CORS/GZip and measures the full request path. It is a
# pure ASGI middleware, so SSE is observed by TTFB rather than body lifetime.
app.add_middleware(SlowAPIMiddleware)


@app.get("/health", tags=["health"], summary="Liveness probe")
@app.get("/api/health", tags=["health"], summary="Liveness probe")
@app.head("/health", tags=["health"])
@app.head("/api/health", tags=["health"])
async def health():
    return {'status': 'ok', 'timestamp': datetime.now(config.IST).isoformat()}




class ScreenerCreate(BaseModel):
    name: str
    description: str | None = None
    indicators: list[str] | None = None
    columns: list[str] | None = None
    filters: dict | None = None
    default_sort: dict | None = None


class ScreenerUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    indicators: list[str] | None = None
    columns: list[str] | None = None
    filters: dict | None = None
    default_sort: dict | None = None


def _seed_user_screeners(session, user_id: int):
    """Seed user's screeners from Python SCREENER_PROFILES if none exist."""
    # Disabled auto-seeding - user creates screeners manually via UI
    pass


@app.get("/api/screeners", tags=["screeners"], summary="List saved screeners")
async def get_screeners(user: User = Depends(get_current_user)):
    session = SessionLocal()
    try:
        _seed_user_screeners(session, user.id)

        user_screeners = session.query(Screener).filter(
            Screener.user_id == user.id,
            Screener.is_active == True
        ).all()

        builtin_profiles = trending_upside.get_screener_profiles()
        merged_profiles = []

        for profile in builtin_profiles:
            profile_id = profile['id']
            meta = PROFILE_META.get(profile_id, {})
            filter_list = meta.get('filters', [])
            entry = {
                **profile,
                'id': profile['id'],
                'source': 'builtin',
                'filters': {f['key']: f.get('default') for f in filter_list},
                'section_labels': meta.get('section_labels', {}),
                'section_descriptions': meta.get('section_descriptions', {}),
                'score_formula': meta.get('score_formula', ''),
            }
            if profile_id == '52w_high':
                entry['status'] = 'current'
            elif profile_id in ('near_52w_breakout', 'touched_52w_high'):
                entry['status'] = 'legacy'
                entry['superseded_by'] = '52w_high'
            merged_profiles.append(entry)

        for s in user_screeners:
            s_dict = s.to_dict()
            s_dict['source'] = 'user'
            s_dict['label'] = s_dict.get('name', '')  # frontend expects 'label'
            filters = s_dict.get('filters')
            if not filters or filters == {} or filters == []:
                meta = PROFILE_META.get(s_dict['name'], {})
                filter_list = meta.get('filters', [])
                s_dict['filters'] = {f['key']: f.get('default') for f in filter_list}
            merged_profiles.append(s_dict)

        return {
            'default': 'trending',
            'screeners': merged_profiles,
            'legacy_52w_sections': True,
        }
    finally:
        session.close()


@app.post("/api/screeners", tags=["screeners"], summary="Create a saved screener")
async def create_screener(
    screener: ScreenerCreate,
    user: User = Depends(get_current_user)
):
    session = SessionLocal()
    try:
        new_screener = Screener(
            user_id=user.id,
            name=screener.name,
            description=screener.description,
            indicators=screener.indicators,
            columns=screener.columns,
            filters=screener.filters,
            default_sort=screener.default_sort,
            is_active=True,
        )
        session.add(new_screener)
        session.commit()
        session.refresh(new_screener)
        result = new_screener.to_dict()
        result['source'] = 'user'
        result['label'] = result.get('name', '')  # frontend expects 'label'
        return result
    finally:
        session.close()


@app.put("/api/screeners/{screener_id}", tags=["screeners"], summary="Update a saved screener")
async def update_screener(
    screener_id: int,
    screener: ScreenerUpdate,
    user: User = Depends(get_current_user)
):
    session = SessionLocal()
    try:
        db_screener = session.query(Screener).filter(
            Screener.id == screener_id,
            Screener.user_id == user.id
        ).first()
        if not db_screener:
            raise HTTPException(status_code=404, detail="Screener not found")

        if screener.name is not None:
            db_screener.name = screener.name
        if screener.description is not None:
            db_screener.description = screener.description
        if screener.indicators is not None:
            db_screener.indicators = screener.indicators
        if screener.columns is not None:
            db_screener.columns = screener.columns
        if screener.filters is not None:
            db_screener.filters = screener.filters
        if screener.default_sort is not None:
            db_screener.default_sort = screener.default_sort

        session.commit()
        session.refresh(db_screener)
        result = db_screener.to_dict()
        result['source'] = 'user'
        return result
    finally:
        session.close()


@app.delete("/api/screeners/{screener_id}", tags=["screeners"], summary="Delete a saved screener")
async def delete_screener(
    screener_id: int,
    user: User = Depends(get_current_user)
):
    session = SessionLocal()
    try:
        db_screener = session.query(Screener).filter(
            Screener.id == screener_id,
            Screener.user_id == user.id
        ).first()
        if not db_screener:
            raise HTTPException(status_code=404, detail="Screener not found")

        db_screener.is_active = False
        session.commit()
        return {"deleted": True, "id": screener_id}
    finally:
        session.close()


@app.get("/api/screener", tags=["screener"], summary="Run the screener scan")
async def get_screener_data(
    provider: str = Query(default='upstox'),
    mode: str = Query(default='intraday'),
    screener: str = Query(default='trending'),
    trend: str = Query(default=None),
    direction: str = Query(default=None),
    min_atr_pct: float = Query(default=None),
    min_rsi: float = Query(default=None),
    min_score: float = Query(default=None),
    min_vol_surge: float = Query(default=None),
    max_52w_gap: float = Query(default=None),
    max_rsi: float = Query(default=None),
    min_stoch_k: float = Query(default=None),
    min_gap_pct: float = Query(default=None),
    min_volume_m: float = Query(default=None),
    min_turnover_cr: float = Query(default=None),
    min_wick_pct: float = Query(default=None),
    min_interest_score: float = Query(default=None),
    min_impact: float = Query(default=None),
    min_cap_b: float = Query(default=None),
    min_surge_pct: float = Query(default=None),
    min_move_pct: float = Query(default=None),
    max_pe: float = Query(default=None),
    min_roe: float = Query(default=None),
    rsi_range_min: float = Query(default=None),
    rsi_range_max: float = Query(default=None),
    wick_pct_range_min: float = Query(default=None),
    wick_pct_range_max: float = Query(default=None),
    score_range_min: float = Query(default=None),
    score_range_max: float = Query(default=None),
):
    profile_filters = {}
    if trend is not None:
        profile_filters['trend'] = trend
    if direction is not None:
        profile_filters['direction'] = direction
    if min_atr_pct is not None:
        profile_filters['min_atr_pct'] = min_atr_pct
    if min_rsi is not None:
        profile_filters['min_rsi'] = min_rsi
    if min_score is not None:
        profile_filters['min_score'] = min_score
    if min_vol_surge is not None:
        profile_filters['min_vol_surge'] = min_vol_surge
    if max_52w_gap is not None:
        profile_filters['max_52w_gap'] = max_52w_gap
    if max_rsi is not None:
        profile_filters['max_rsi'] = max_rsi
    if min_stoch_k is not None:
        profile_filters['min_stoch_k'] = min_stoch_k
    if min_gap_pct is not None:
        profile_filters['min_gap_pct'] = min_gap_pct
    if min_volume_m is not None:
        profile_filters['min_volume_m'] = min_volume_m
    if min_turnover_cr is not None:
        profile_filters['min_turnover_cr'] = min_turnover_cr
    if min_wick_pct is not None:
        profile_filters['min_wick_pct'] = min_wick_pct
    if min_interest_score is not None:
        profile_filters['min_interest_score'] = min_interest_score
    if min_impact is not None:
        profile_filters['min_impact'] = min_impact
    if min_cap_b is not None:
        profile_filters['min_cap_b'] = min_cap_b
    if min_surge_pct is not None:
        profile_filters['min_surge_pct'] = min_surge_pct
    if min_move_pct is not None:
        profile_filters['min_move_pct'] = min_move_pct
    if max_pe is not None:
        profile_filters['max_pe'] = max_pe
    if min_roe is not None:
        profile_filters['min_roe'] = min_roe
    # Config UI splits range filters into <key>_min/<key>_max; map onto the
    # scalar keys _passes_profile_filters reads (range wins over a scalar
    # sent alongside it, matching the UI's single source for the pair).
    if rsi_range_min is not None:
        profile_filters['min_rsi'] = rsi_range_min
    if rsi_range_max is not None:
        profile_filters['max_rsi'] = rsi_range_max
    if wick_pct_range_min is not None:
        profile_filters['min_wick_pct'] = wick_pct_range_min
    if wick_pct_range_max is not None:
        profile_filters['max_wick_pct'] = wick_pct_range_max
    if score_range_min is not None:
        profile_filters['min_score'] = score_range_min
    if score_range_max is not None:
        profile_filters['max_score'] = score_range_max

    from cache.redis_client import (
        CacheWarming,
        make_cache_key,
        stale_while_revalidate,
    )
    cache_key = make_cache_key("screener", provider, mode, screener, **profile_filters)
    screener_id = screener.replace('builtin:', '') if screener.startswith('builtin:') else screener
    lock_ttl = SCREENER_LOCK_TTL if screener_id == '52w_high' else 30

    data = None
    status = None

    # One off-loop probe: is Redis serving, and is anything cached? Probing on the
    # loop would block for the connect timeout, and the availability flag lags a
    # few failures behind (which sends callers back into a compute per request).
    cached_payload, redis_serving = await asyncio.to_thread(_screener_probe, cache_key)
    cold = cached_payload is None
    if not cold and not redis_serving:
        # No Redis: nothing to single-flight on, so the memo *is* the cache.
        data, status = cached_payload, "fresh"

    if cold and screener_id == '52w_high':
        # Cold start: the full compute makes ~200 sequential Upstox calls (~100s).
        # Serve a skeleton built from the stored range snapshot immediately and
        # fill the cache in the background instead of holding the request open.
        from api.screener_api.screener_52w import build_52w_skeleton_data

        skeleton = await asyncio.to_thread(
            build_52w_skeleton_data, profile_filters, provider, mode
        )
        if skeleton is not None:
            # Single-flight per key: one in-flight warm, shared by every tab and
            # by the prewarm. Its result also lands in the memo for the no-Redis case.
            _ensure_screener_warm(cache_key, provider, mode, screener, profile_filters)
            skeleton['applied_profile_filters'] = profile_filters
            skeleton['cache_status'] = 'warming'
            skeleton['served_from_cache'] = False
            skeleton['refreshing'] = True
            skeleton['warming'] = True
            response = JSONResponse(content=_sanitize_for_json(skeleton))
            response.headers["X-Cache"] = "warming"
            return response

        # No snapshot to build from: bound the wait, then fail fast rather than
        # hang. Both bounds live inside stale_while_revalidate: wait_timeout
        # bounds waiting for another holder, compute_timeout bounds our own
        # compute. On timeout the compute keeps running *under its lock*
        # (shielded), so the cache still fills and no second sweep starts.
        try:
            data, status = await stale_while_revalidate(
                cache_key,
                lambda: _compute_screener(provider, mode, screener, profile_filters),
                fresh_ttl=300,
                lock_ttl=lock_ttl,
                wait_timeout=SCREENER_COLD_TIMEOUT,
                compute_timeout=SCREENER_COLD_TIMEOUT,
            )
        except (asyncio.TimeoutError, TimeoutError, CacheWarming):
            raise HTTPException(
                status_code=503,
                detail="52w_high screener is still warming up; retry shortly",
                headers={"Retry-After": "15"},
            )
        _remember_screener(cache_key, data)

    if data is None:
        try:
            data, status = await stale_while_revalidate(
                cache_key,
                lambda: _compute_screener(provider, mode, screener, profile_filters),
                fresh_ttl=300,
                lock_ttl=lock_ttl,
                # Long enough to coalesce a full warm compute: computing here as
                # well would double the upstream load the lock exists to prevent.
                wait_timeout=SCREENER_WAIT_TIMEOUT,
            )
        except CacheWarming:
            raise HTTPException(
                status_code=503,
                detail="Screener is still warming up; retry shortly",
                headers={"Retry-After": "15"},
            )
        _remember_screener(cache_key, data)

    data['cache_status'] = status
    data['served_from_cache'] = status != 'miss'
    data['refreshing'] = status == 'stale'

    response = JSONResponse(content=data)
    response.headers["X-Cache"] = status
    return response


_include_api("api.strategy_performance", "router", "strategy performance", msg="✅ Strategy Performance API loaded at /api/strategy-performance")

# ======
# Router includes — existing modules
# ======

try:
    from api.paper_trading import router as paper_trading_router
    app.include_router(paper_trading_router)

    from api.paper.live_stream import router as live_stream_router
    app.include_router(live_stream_router)
    print("✅ Paper trading live stream loaded at /api/paper/live/stream")

    print("✅ Paper trading API loaded at /api/paper")
except Exception as e:
    _server_logger.exception("⚠️ Could not load paper trading API")

_include_api("api.auth", "router", "auth", msg="✅ Auth API loaded at /api/auth")

try:
    from api.strategies import router as strategies_router
    app.include_router(strategies_router)
    print("✅ Strategies API loaded at /api/strategies")
except ImportError as e:
    if "nautilus" in str(e).lower():
        _server_logger.exception("⚠️ Strategies API skipped (Nautilus Trader not installed)")
    else:
        _server_logger.exception("⚠️ Could not load strategies API")
except Exception as e:
    _server_logger.exception("⚠️ Could not load strategies API")

_include_api("api.market_ticker", "router", "market ticker", msg="✅ Market Ticker API loaded at /api/market-ticker")

_include_api("api.bots_api", "router", "bots", msg="✅ Bots API loaded at /api/bots")

_include_api("api.brokers", "router", "brokers", msg="✅ Brokers API loaded at /api/brokers")

_include_api("api.orderflow.router", "router", "order flow", msg="✅ Order Flow API loaded at /api/orderflow")

_include_api("api.sector", "router", "sector", msg="✅ Sector API loaded at /api/sector")

_include_api("api.sector_history", "router", "sector", msg="✅ Sector History API loaded at /api/sector/history")

_include_api("api.rotation", "router", "rotation", msg="✅ Rotation API loaded at /api/rotation")

# import from the SUBMODULE, not the package: `from api.value_scan import router`
# can resolve to the module (or a stale attribute) after other imports have
# touched the package, which silently registers an APIRouter with no routes.
_include_api("api.value_scan.router", "router", "value scan", msg="✅ Value scan API loaded at /api/value")
_include_api("api.levels_api.router", "router", "levels", msg="✅ Levels API loaded at /api/levels")
_include_api("api.market_screen.router", "router", "market screen", msg="✅ Market Screen API loaded at /api/market")

_include_api("api.options", "router", "options", msg="✅ Options API loaded at /api/options")

_include_api("api.options_paper", "router", "options paper", msg="✅ Options Paper API loaded at /api/options-paper")

_include_api("api.options_underlying", "router", "options underlying", msg="✅ Options underlying API loaded at /api/options/underlying")

_include_api("api.options_analytics", "router", "options analytics", msg="✅ Options analytics API loaded at /api/options/analytics")

_include_api("api.options_contract_chart", "router", "options contract chart", msg="✅ Options contract chart API loaded at /api/options/contract-chart")

_include_api("api.options_screener", "router", "F&O screener", msg="✅ F&O screener API loaded at /api/options/screener")

_include_api("api.premium_tracker", "router", "premium tracker", msg="✅ Premium Tracker API loaded at /api/options/premium-tracker")

_include_api("api.news_charts", "router", "news charts", msg="✅ News Charts API loaded at /api/news")

_include_api("api.holidays", "router", "holidays", msg="✅ Holidays API loaded at /api/holidays")

_include_api("api.agri.router", "router", "agri", msg="✅ Agri API loaded at /api/agri")

# ======
# Router includes — new modules
# ======

_include_api("api.backtest_routes", "router", "backtest", msg="✅ Backtest API loaded at /api/backtest")

_include_api("api.chart", "router", "chart", msg="✅ Chart API loaded at /api/chart")

_include_api("api.chart_patterns", "router", "chart patterns", msg="✅ Chart Patterns API loaded at /api/chart-patterns")

_include_api("api.pattern_images", "router", "pattern images", msg="✅ Pattern Images API loaded at /api/chart-patterns/images")

_include_api("api.heatmap", "router", "heatmap", msg="✅ Heatmap API loaded at /api/heatmap")

_include_api("api.symbols", "router", "symbols", msg="✅ Symbols API loaded at /api/symbols")

_include_api("api.symbol_taxonomy", "router", "symbol taxonomy", msg="✅ Symbol taxonomy API loaded at /api/symbols/{symbol}/taxonomy")

_include_api("api.news_routes", "router", "news", msg="✅ News API loaded")

try:
    from api.admin_routes import router as admin_router
    app.include_router(admin_router)

    from api.notifications_api import router as notifications_router
    app.include_router(notifications_router)
    print("✅ Admin API loaded at /api/admin")
except Exception as e:
    _server_logger.exception("⚠️ Could not load admin API")

try:
    from api.notifier.router import router as notifier_router
    app.include_router(notifier_router)
    print("✅ Notifier API loaded at /api/notifications")
except Exception as e:
    _server_logger.exception("⚠️ Could not load notifier API")

_include_api("api.replay_api", "router", "replay", msg="✅ Replay API loaded at /api/replay")

_include_api("api.user_configs", "router", "user-configs", msg="✅ User configs API loaded at /api/user-configs")

_include_api("api.strategy_runner_api", "router", "strategy runner", msg="✅ Strategy Runner API loaded at /api/strategy-runner")

_include_api("api.reports_api.breadth", "router", "breadth", msg="✅ Breadth API loaded at /api/reports/breadth")

_include_api("api.reports_api.movers", "router", "index movers", msg="✅ Index Movers API loaded at /api/reports/movers")

_include_api("api.reports_api.chain10s", "router", "10s chain", msg="✅ 10s chain API loaded at /api/reports/nifty/chain10s")

_include_api("api.reports_api.ticks", "router", "tick tape", msg="✅ Tick tape API loaded at /api/reports/nifty/ticks")

_include_api("api.reports_api.options_report", "router", "options report", msg="✅ Options report API loaded at /api/reports/options")

_include_api("api.reports_api.options_recorder", "router", "options recorder status", msg="✅ Options recorder status API loaded at /api/reports/options/recorder/status")

_include_api("api.reports_api.options_history", "router", "options history", msg="✅ Options history API loaded at /api/reports/options/...")

_include_api("api.reports_api.options_walls", "router", "options walls", msg="✅ Options walls API loaded at /api/reports/options/{symbol}/walls")

_include_api("api.debug_api", "router", "debug", msg="✅ Debug API loaded at /api/debug")

_include_api("api.correlation", "router", "correlation", msg="✅ Correlation API loaded at /api/correlation")

_include_api("api.poc_nq", "router", "POC NQ", msg="✅ POC NQ API loaded at /api/poc/nq")

_include_api("api.screener_api.dashboard", "router", "screener dashboard", msg="✅ Screener Dashboard API loaded at /api/screener/dashboard")

_include_api("api.logo_routes", "router", "logos", msg="✅ Logos API loaded at /api/logos")

_include_api("api.reports_api.profitability", "router", "reports profitability", msg="✅ Reports profitability API loaded at /api/reports/profitability")

_include_api("api.reports_api.nifty", "router", "Nifty Report", msg="✅ Nifty Report API loaded at /api/reports/nifty")

_include_api("api.reports_api.nifty_ws", "router", "Nifty WS", msg="✅ Nifty WS API loaded at /ws/nifty/report + /ws/nifty/bursts")

_include_api("api.reports_api.fyers_ws", "router", "Fyers ticks WS", msg="✅ Fyers ticks WS loaded at /ws/fyers/ticks")

# --- Home Monitor ---
_include_api("api.catalyst_radar.router", "router", "catalyst radar", msg="✅ Catalyst radar API loaded at /api/catalysts")

# --- Signal sections ---
_include_api("api.sections.router", "router", "sections", msg="✅ Sections API loaded at /api/sections")

if __name__ == '__main__':
    port = config.PORT
    print(f'🚀 Alphashri FastAPI running on http://localhost:{port}')
    print(f'   API docs: http://localhost:{port}/docs')
    print(f'   Screener API: http://localhost:{port}/api/screener')
    print(f'   Backtest API: http://localhost:{port}/api/backtest/strategies')
    print(f'   Paper Trading API: http://localhost:{port}/api/paper/portfolio')
    uvicorn.run(app, host="0.0.0.0", port=port)
