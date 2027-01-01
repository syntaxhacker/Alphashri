#!/usr/bin/env python3
"""
FastAPI server for Alphashri with auto-reload.
Serves screener data and backtest API as JSON.

Run with: uvicorn api_server_fastapi:app --reload --port 8765
"""
from __future__ import annotations
import sys
import os
import json
import math
import logging
from pathlib import Path as PathlibPath
from contextlib import asynccontextmanager
from datetime import datetime
import asyncio
import threading
import time

_script_dir = PathlibPath(__file__).parent.absolute()
_project_root = _script_dir.parent
_scanners_dir = _project_root / 'scanners'
sys.path.insert(0, str(_project_root))
sys.path.insert(0, str(_scanners_dir))
sys.path.insert(0, str(_script_dir))

import config
from api.query_validation import FiniteFloat


def _ci_mode() -> bool:
    """True when running in CI/E2E: skip heavy optional startup (news, redis, background jobs)."""
    return os.getenv("CI_MODE", "").lower() in ("1", "true", "yes")


_VERBOSE_STARTUP = os.getenv("ALPHASHRI_VERBOSE_STARTUP", "").strip().lower() in ("1", "true", "yes")


def _startup_banner(msg: str) -> None:
    """Print a startup/import banner only when verbose startup is enabled."""
    if _VERBOSE_STARTUP:
        print(msg)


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
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel
from fastapi.staticfiles import StaticFiles
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES

from api.gzip_middleware import MIN_GZIP_BYTES, SizeAwareGZipMiddleware
from api.security_headers import SecurityHeadersMiddleware
from starlette.requests import Request
from starlette.responses import Response
import uvicorn

# _instruments_cache/_instruments_loaded are module-level state (not imported
# from api.symbols) so tests can patch api_server_fastapi._instruments_cache /
# _instruments_loaded and api.symbols._current_instruments() can observe them
# through this module. They are intentionally not imported by value, which
# would snapshot the api.symbols globals at import time.
_instruments_cache: list = []
_instruments_loaded: bool = False

# Heavy/optional module attributes below are resolved lazily through the PEP 562
# ``__getattr__`` at the bottom of this module's import section, so importing
# ``api_server_fastapi`` no longer pulls in the screener/auth/db/tv/news/bots/
# orderflow/trading chains until a name is actually used."""

# Lazy attribute table: name -> (module path, attribute name or None for module).
_LAZY_ATTRS = {
    # Screener helpers (mapped onto screener_api submodules to avoid pulling
    # the whole screener chain at once).
    "fetch_screener_data": ("api.screener_api.screener_scan", "fetch_screener_data"),
    "_passes_profile_filters": ("api.screener_api.screener_scan", "_passes_profile_filters"),
    "_enrich_with_touch_history": ("api.screener_api.screener_scan", "_enrich_with_touch_history"),
    "_profile_meta": ("api.screener_api.screener_results", "_profile_meta"),
    "_build_rationale": ("api.screener_api.screener_results", "_build_rationale"),
    "_sanitize_for_json": ("api.screener_api.screener_models", "_sanitize_for_json"),
    "PROFILE_META": ("api.screener_api.screener_models", "PROFILE_META"),
    "PROFILES_WITH_52W_BUCKETS": ("api.screener_api.screener_models", "PROFILES_WITH_52W_BUCKETS"),
    "_to_float": ("api.screener_api.screener_models", "_to_float"),
    "load_screener_disk": ("api.screener_api.disk_cache", "load_screener_disk"),
    "persist_screener_disk": ("api.screener_api.disk_cache", "persist_screener_disk"),
    # Database / models / auth.
    "SessionLocal": ("db.database", "SessionLocal"),
    "Screener": ("db.models", "Screener"),
    "User": ("db.models.user", "User"),
    "get_current_user": ("api.auth", "get_current_user"),
    # Middleware / tv / bots / orderflow.
    "SlowAPIMiddleware": ("api.slow_api", "SlowAPIMiddleware"),
    "TvCookiesUnavailable": ("api.tv", "TvCookiesUnavailable"),
    "bot_auto_recovery_task": ("api.bots_api.bot_operations", "bot_auto_recovery_task"),
    "orderflow_auto_start_task": ("api.orderflow.auto_start", "orderflow_auto_start_task"),
    # News stack (imported at startup via _init_news_runtime; names resolved lazily).
    "_init_news_modules": ("api.news.news_poller", "_init_news_modules"),
    "news_poller_task": ("api.news.news_poller", "news_poller_task"),
    "news_startup_prefetch": ("api.news.news_poller", "news_startup_prefetch"),
    "news_ws_manager": ("api.news.news_ws", "news_ws_manager"),
    "sector_ws_manager": ("api.news.news_ws", "sector_ws_manager"),
    # Trading release-sync watcher (module object).
    "release_sync_watcher": ("trading.release_sync_watcher", None),
}
def __getattr__(name: str):
    """Lazily resolve module attributes on first access.

    ``TradingAPIFactory``/``trending_upside`` are legacy lazy attributes; the
    ``_LAZY_ATTRS`` table defers heavy owned-module imports so that merely
    importing ``api_server_fastapi`` does not pull them in.
    """
    if name == "TradingAPIFactory":
        from upstox_trader.config_and_utils.free_indian_apis import TradingAPIFactory as _TradingAPIFactory

        globals()[name] = _TradingAPIFactory
        return _TradingAPIFactory
    if name == "trending_upside":
        import trending_upside as _trending_upside

        globals()[name] = _trending_upside
        return _trending_upside
    spec = _LAZY_ATTRS.get(name)
    if spec is not None:
        module_path, attr_name = spec
        import importlib

        mod = importlib.import_module(module_path)
        value = mod if attr_name is None else getattr(mod, attr_name)
        globals()[name] = value
        return value
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def _lazy(name: str):
    """Resolve (and cache) a lazily-imported module attribute by name."""
    if name not in globals():
        module_path, attr_name = _LAZY_ATTRS[name]
        import importlib

        mod = importlib.import_module(module_path)
        globals()[name] = mod if attr_name is None else getattr(mod, attr_name)
    return globals()[name]


# --- Deferred router registration -------------------------------------------
# Importing this module must stay cheap for tests, scripts and the OpenAPI
# export, while the running app keeps exactly the same route set as when every
# router was mounted eagerly. Cold/rare routers are therefore queued here and
# mounted on first use: ``_register_deferred_routers`` runs from the first ASGI
# call (the lifespan startup included), from ``app.routes`` and from
# ``app.openapi()``, so nothing can match a request or enumerate the schema
# before every router is mounted. Eager registrations run at import as before;
# deferred ones run afterwards in declaration order, and each runs once.
_DEFERRED_REGISTRATIONS: list[tuple[str, "Callable[[], None]"]] = []
_DEFERRED_LOCK = threading.RLock()
_DEFERRED_DONE = 0


def _defer_registration(label: str, register) -> None:
    """Queue a router mount to run at startup/first use instead of import."""
    _DEFERRED_REGISTRATIONS.append((label, register))


def _register_deferred_routers() -> int:
    """Run every queued mount exactly once; returns how many ran just now.

    Idempotent and order-preserving. Fail-soft like the eager blocks it
    replaces: a router that fails to import is logged and skipped.
    """
    global _DEFERRED_DONE
    registered = 0
    with _DEFERRED_LOCK:
        while _DEFERRED_DONE < len(_DEFERRED_REGISTRATIONS):
            label, register = _DEFERRED_REGISTRATIONS[_DEFERRED_DONE]
            _DEFERRED_DONE += 1
            try:
                register()
                registered += 1
            except Exception:
                _server_logger.exception("⚠️ Could not load %s API", label)
    return registered


class _LazyRouterFastAPI(FastAPI):
    """FastAPI that mounts deferred routers before anything can observe them."""

    @property
    def routes(self):
        _register_deferred_routers()
        return super().routes

    def openapi(self, *args, **kwargs):
        if _register_deferred_routers():
            # A schema built before the last mounts would be incomplete.
            self.openapi_schema = None
        return super().openapi(*args, **kwargs)

    async def __call__(self, scope, receive, send):
        _register_deferred_routers()
        return await super().__call__(scope, receive, send)


_news_available = False
_llm_available = False
fetch_news = None
fetch_article_content = None
NEWS_SOURCES = []
article_analyzer = None


def _init_news_runtime() -> None:
    """Import the optional news stack once at startup, never at import time.

    ``_init_news_modules`` mutates ``sys.path``, imports the scraper/LLM
    packages and prints banners. Doing that at module import made every
    process that merely imports this module (tests, OpenAPI export, scripts)
    pay the cost before the lifespan could decide it was needed. The module
    globals stay as the compatibility surface the news routes resolve.
    """
    global _news_available, _llm_available, article_analyzer
    global fetch_news, fetch_article_content, NEWS_SOURCES
    (
        _news_available,
        _llm_available,
        article_analyzer,
        fetch_news,
        fetch_article_content,
        NEWS_SOURCES,
    ) = _lazy("_init_news_modules")()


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
# Let boot finish before the first heavy prewarm pass (avoids compute spike at
# startup during market hours). Env-tunable for constrained environments.
PREWARM_STARTUP_DELAY_SEC = float(os.environ.get("PREWARM_STARTUP_DELAY_SEC", "30"))

# The 52W sweep makes ~200 sequential Upstox calls (~100s), so the lock must
# outlive the compute: the 30s default expires mid-flight and lets a second
# request/prewarm start a duplicate sweep.
SCREENER_LOCK_TTL = 300
# How long a cold request without a range snapshot waits before answering 503.
SCREENER_COLD_TIMEOUT = 8.0
# How long a generic screener request waits for another worker's compute.
SCREENER_WAIT_TIMEOUT = 15.0


async def screener_prewarm_task():
    # Let boot finish before the first heavy prewarm pass.
    try:
        await asyncio.sleep(PREWARM_STARTUP_DELAY_SEC)
    except asyncio.CancelledError:
        return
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
                        if not _upstox_api_budget_ok():
                            print("[Prewarm] Screener prewarm deferred: api budget reserve reached")
                            break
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

    # Rehydrate queued/running backtest job-queue entries too.
    try:
        from backtest import jobs as _bt_jobs

        n = await asyncio.to_thread(_bt_jobs.rehydrate)
        if n:
            print(f"[Backtest] Rehydrated {n} active job(s)")
    except Exception as e:
        _server_logger.warning("[Backtest] Rehydrate failed: %s", e)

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
            if not _upstox_api_budget_ok():
                print("[Patterns] Bootstrap scan deferred: api budget reserve reached")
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


# --- Live chart-pattern loop -------------------------------------------------
# Wiring for ``chart_patterns/live.py`` (built concurrently; imported lazily
# so this server module never depends on it existing at import time).
# Hit-sink decision: DB-first. ``chart_patterns/store.py`` already exposes a
# cheap create-job-then-save path -- ``save_job({...})`` upserts a
# ``pattern_compute_jobs`` row and ``save_hits_batch([(job_id, hits)])``
# inserts the ``PatternHit`` rows in one transaction -- so each poll cycle
# flushes its buffered detections under a reused daily "live" job per
# timeframe (``cpj_live_<YYYYMMDD>_<tf>``, universe ``"live"``). Note
# ``PatternHit.job_id`` is a plain indexed String, NOT a DB foreign key
# (``db/models/chart_patterns.py:84``), so the save-job-then-save-hits
# ordering is for consistency/orphan avoidance, not FK enforcement. The
# first flush of a new IST day per timeframe prunes prior days' live hits
# (retention); the job row's total/done counters track distinct symbols
# flushed today. If a DB write fails for a group, the saver falls back to
# appending the same hits as JSONL under the live log dir. The sink/flush
# never raise into the loop.
#
# Seed/poll gating: ``RingStore.seed`` wholesale-replaces a ring, so polling
# a symbol while its seed is in flight would lose live-finalized bars. The
# poll list is therefore intersected with the seed task's seeded-done set;
# the seed task loops (initial pass + periodic rescans of current tiers) so
# failed/new symbols get seeded later. Tradeoff: seeding ~3.6k symbols takes
# a while, so early polls cover only the seeded subset -- progressively,
# T0 first, which matches tier intent.

def _pattern_live_poll_allowed() -> bool:
    """Poll gate: market open, plus a session-end grace window (15:30-15:38).

    The 15:29 IST ``prev`` bar only becomes available when the 15:30 bar
    exists (15:30:00), but ``is_market_open`` is already false at the
    15:30:02 wake -- without grace the last bar is never appended and the
    session-end TF/1D finalization never fires. Grace: on a trading day
    (weekday + not a trading holiday, composing the same checks
    ``is_market_open`` uses internally -- it has no time-free trading-day
    query), polls are allowed through 15:38:59. The wider window matters
    because a single 15:30 wake can overrun or have its chunk
    limiter-denied, and ``live.py``'s stale guard would still accept the
    15:29 prev until ~15:39; extra polls after the final append are
    harmless (the watermark dedupes ``prev``; cost is trivial fetch
    chunks), so retrying across the window is safe. From 15:39 polls stop.
    Seeding is NOT gated by this helper.
    """
    try:
        from trading.utils import is_market_open, is_trading_holiday

        if is_market_open():
            return True
        now = datetime.now(config.IST)
        if now.weekday() >= 5 or is_trading_holiday(now):
            return False
        return now.hour == 15 and 30 <= now.minute <= 38
    except Exception:
        # Fallback in _is_market_hours style (approximate window only):
        # weekday, daytime hours, same grace cutoff at 15:39.
        now = datetime.now(config.IST)
        if now.weekday() >= 5:
            return False
        if now.hour == 15 and now.minute >= 39:
            return False
        return 8 <= now.hour <= 15


def _pattern_live_sleep_sec(poll_interval) -> float:
    """Seconds until the next minute boundary +2s (``62 - (now % 60)``).

    A slower operator interval (>62s) wins over boundary alignment; faster
    settings are clamped by the boundary because 1m bars close once a minute.

    WARNING: an interval >62s is NOT minute-aligned and permanently drops
    the intervening minutes -- the batch snapshot source has no backfill,
    so a minute whose ``prev`` bar was never polled is never recovered.
    Keep ``PATTERN_LIVE_POLL_INTERVAL_SEC`` <= 60.
    """
    boundary = 62.0 - (time.time() % 60.0)
    try:
        interval = float(poll_interval or 0)
    except (TypeError, ValueError):
        interval = 0.0
    if interval > 62:
        return interval
    return max(1.0, boundary)


#: Watchdog: a market-hours stretch longer than this with no successful poll
#: cycle forces a WS reconnect and a seed reseed (stall_count in /live/status).
_PATTERN_LIVE_WATCHDOG_MINUTES = 5.0
_PATTERN_LIVE_WATCHDOG_ENV = "PATTERN_LIVE_WATCHDOG_MINUTES"

#: Hard cap on hits buffered between flushes. A poll that raises after the sink
#: appended (or a cancellation that re-buffers) must not let the buffer grow for
#: the rest of an 8h session; the oldest hits are dropped past the cap.
_PATTERN_LIVE_HIT_BUFFER_MAX = 2000


def _pattern_live_watchdog_minutes() -> float:
    raw = os.getenv(_PATTERN_LIVE_WATCHDOG_ENV, "").strip()
    if not raw:
        return _PATTERN_LIVE_WATCHDOG_MINUTES
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return _PATTERN_LIVE_WATCHDOG_MINUTES
    return value if value > 0 else _PATTERN_LIVE_WATCHDOG_MINUTES


def _pattern_live_monotonic() -> float:
    """Monotonic clock seam for the stall watchdog (tests pin it)."""
    return time.monotonic()


def _pattern_live_trim_hit_buffer(buffer: list) -> int:
    """Drop the oldest hits beyond ``_PATTERN_LIVE_HIT_BUFFER_MAX``; return count."""
    overflow = len(buffer) - _PATTERN_LIVE_HIT_BUFFER_MAX
    if overflow <= 0:
        return 0
    del buffer[:overflow]
    return overflow


def _pattern_live_prune_state(seen_prev_ts: dict, seeded_done: set, tiers) -> None:
    """Prune poll-gate state to the current universe (tier churn must not grow it).

    ``seen_prev_ts`` and ``seeded_done`` are keyed by symbol and would otherwise
    keep every symbol that ever appeared in the tiers for the process lifetime.
    Dropping a watermark is safe: ``RingStore.append_1m`` ignores bars at or
    before its last stored 1m ts, and a returning symbol is re-added to
    ``seeded_done`` by the next seed pass (its rings still exist).
    """
    current = set(tiers or {})
    for sym in [s for s in seen_prev_ts if s not in current]:
        del seen_prev_ts[sym]
    for sym in [s for s in seeded_done if s not in current]:
        seeded_done.discard(sym)


def _pattern_live_ws_running(handle) -> bool:
    """True when a WS handle is alive (or absent: nothing to watch). Never raises."""
    if handle is None:
        return True
    check = getattr(handle, "is_running", None)
    try:
        return bool(check()) if callable(check) else True
    except Exception:
        return False


def _pattern_live_ws_health(handle, now_mono: float) -> tuple[float | None, str | None]:
    """``(seconds since the last WS frame, ISO time of it)`` from a WS handle.

    ``seconds_since_last_tick`` falls back to the connection start when no
    frame arrived yet, so a socket that connects but never delivers anything
    is detectable. ``(None, None)`` when the handle has no heartbeat API.
    """
    if handle is None:
        return None, None
    idle = tick_at = None
    fn = getattr(handle, "seconds_since_last_tick", None)
    try:
        idle = float(fn(now_mono)) if callable(fn) else None
    except Exception:
        idle = None
    fn = getattr(handle, "last_tick_at", None)
    try:
        tick_at = fn() if callable(fn) else None
    except Exception:
        tick_at = None
    return idle, tick_at


def _pattern_live_build_tiers(live_mod, cp_config) -> dict:
    """Tier assignment for one poll cycle (cheap: universes are cached).

    Mapping onto ``live.assign_tiers(custom, fo, priority, core, fallback)``:
    custom=operator watchlist, fo=``nse_fo``, priority=``nifty500``,
    core=``all_equity``, fallback=tradeable-only symbols
    (``all_equity_tradeable`` minus core) in tradeable mode, else empty.
    A missing universe (concurrent rollout) degrades to ``[]``.
    """
    from chart_patterns import universes as _universes

    def _u(uid: str) -> list:
        try:
            return list(_universes.get_universe(uid))
        except Exception as e:
            print(f"[PatternsLive] universe {uid!r} unavailable: {e}")
            return []

    core = _u("all_equity")
    if cp_config.pattern_live_universe_mode() == "tradeable":
        fallback = sorted(set(_u("all_equity_tradeable")) - set(core))
    else:
        fallback = []
    tiers = live_mod.assign_tiers(
        cp_config.pattern_live_watchlist(),
        _u("nse_fo"),
        _u("nifty500"),
        core,
        fallback,
    )
    return dict(tiers or {})


def _pattern_live_active_symbols() -> tuple[str, ...]:
    """Immutable active-pattern priority snapshot, newest relevant hit first.

    This lazy import boundary keeps the live loop independent of the store at
    module import time. Failures degrade to no priority rather than guessing.
    """
    try:
        from chart_patterns import store as _pattern_store

        return tuple(_pattern_store.active_pattern_symbols())
    except Exception as e:
        print(f"[PatternsLive] active pattern priority unavailable: {e}")
        return ()


def _pattern_live_fetch_i1():
    """The batch 1m OHLC fetcher, imported per cycle (concurrent rollout)."""
    from market_data.market_data import fetch_ohlc_batch_i1

    return fetch_ohlc_batch_i1


def _pattern_live_today_iso() -> str:
    """Current IST session date as ``YYYY-MM-DD`` (matches ``fmt_date``)."""
    return datetime.now(config.IST).strftime("%Y-%m-%d")


def _pattern_live_hit_is_current(hit: dict, *, today_iso: str | None = None) -> bool:
    """True when a live hit ends on the current IST session day.

    Detectors run over the whole seeded ring and return historical patterns
    from earlier sessions too (which look recent when a stale seeded ring has
    a bar gap). Only same-session formations belong in today's live job and
    the Live Intraday results. Hits without ``end_date`` keep legacy behavior.
    """
    if not isinstance(hit, dict):
        return False
    end = str(hit.get("end_date") or "").strip()
    if len(end) < 10:
        return True
    return end[:10] == (today_iso or _pattern_live_today_iso())


def _pattern_live_make_hit_sink(buffer: list, frame_store=None):
    """Buffering ``hit_sink`` for ``LiveEngine``; never raises.

    Accepts a hit dict, a list/tuple of hit dicts, or extra positional/
    keyword args around those (symbol/timeframe labels are ignored). When
    ``frame_store`` is supplied, each hit also carries a bounded snapshot of
    the detection ring for the results cards; snapshot failures leave the hit
    unchanged and never interrupt detection or persistence. Hits whose
    pattern ended before the current IST session day are dropped here so the
    live buffer, alerts and persisted live job never treat ring backfill as
    today's live detections.
    """

    def _sink(*args, **kwargs):
        try:
            candidates = []
            if "hit" in kwargs:
                candidates.append(kwargs["hit"])
            if "hits" in kwargs:
                candidates.append(kwargs["hits"])
            candidates.extend(args)
            snapshot_cache = {}
            today_iso = _pattern_live_today_iso()

            def _append(hit):
                # Ring backfill carries earlier-session patterns; only a hit
                # ending today is a live detection for today's results/job.
                if not _pattern_live_hit_is_current(hit, today_iso=today_iso):
                    return
                row = hit
                # Provisional WS hits use a forming-bar frame that is not the
                # closed-bar ring; leave those on the normal enrichment path.
                if frame_store is not None and not hit.get("provisional"):
                    sym = str(hit.get("symbol") or "").strip().upper()
                    tf = str(hit.get("timeframe") or hit.get("tf") or "")
                    if sym and tf:
                        key = (sym, tf)
                        if key not in snapshot_cache:
                            try:
                                from chart_patterns import candles as _candles
                                from chart_patterns import config as _cp_config

                                frame = frame_store.frame(sym, tf)
                                snapshot_cache[key] = _candles.candles_to_series(
                                    frame, limit=int(_cp_config.CARD_MAX_BARS)
                                )
                            except Exception:
                                snapshot_cache[key] = []
                        series = snapshot_cache[key]
                        if series:
                            row = dict(hit)
                            # A live page can contain hundreds of symbols, so
                            # re-fetching every card exceeds the results budget.
                            # Keep the detection window with the hit instead.
                            row["live_candles"] = series
                buffer.append(row)

            for cand in candidates:
                if isinstance(cand, dict):
                    _append(cand)
                elif isinstance(cand, (list, tuple)):
                    for hit in cand:
                        if isinstance(hit, dict):
                            _append(hit)
            _pattern_live_trim_hit_buffer(buffer)
        except Exception:
            pass

    return _sink


#: DB-fallback hit JSONL bounds: rotate at 50 MB and keep the active file plus
#: two previous segments (same tail-keeping convention as start.sh's API log
#: rotation). A broken DB during a long live session therefore cannot fill the
#: disk: worst case is (backups + active) * cap = 150 MB per day.
_PATTERN_LIVE_JSONL_MAX_BYTES = 50 * 1024 * 1024
_PATTERN_LIVE_JSONL_BACKUPS = 2


def _pattern_live_rotate_jsonl(path, keep: int) -> None:
    """Shift ``path`` -> ``path.1`` -> ... -> ``path.keep``, dropping the oldest."""
    oldest = path.with_name(f"{path.name}.{keep}")
    try:
        oldest.unlink()
    except FileNotFoundError:
        pass
    for index in range(keep - 1, 0, -1):
        source = path.with_name(f"{path.name}.{index}")
        if source.exists():
            source.replace(path.with_name(f"{path.name}.{index + 1}"))
    if path.exists():
        path.replace(path.with_name(f"{path.name}.1"))


def _pattern_live_append_bounded_jsonl(path, records, *, max_bytes=None, keep=None) -> int:
    """Append JSONL ``records`` to ``path``, rotating at ``max_bytes``.

    Keeps ``keep`` previous segments. Newest data wins: a single batch larger
    than the cap keeps only its newest whole lines that fit. Returns the
    number of records actually written (``0`` when even one line exceeds the
    cap). Never raises for an oversized batch -- callers still handle I/O
    errors as before.
    """
    import json

    max_bytes = _PATTERN_LIVE_JSONL_MAX_BYTES if max_bytes is None else max_bytes
    keep = _PATTERN_LIVE_JSONL_BACKUPS if keep is None else keep
    lines = [json.dumps(record, default=str) + "\n" for record in records]
    if not lines:
        return 0
    if max_bytes <= 0:
        with path.open("a", encoding="utf-8") as fh:
            fh.writelines(lines)
        return len(lines)
    size = path.stat().st_size if path.exists() else 0
    if size + sum(len(line.encode("utf-8")) for line in lines) > max_bytes:
        _pattern_live_rotate_jsonl(path, keep)
        size = 0
    kept: list[str] = []
    used = size
    for line in reversed(lines):  # newest first: drop the oldest overflow
        length = len(line.encode("utf-8"))
        if used + length > max_bytes:
            break
        kept.append(line)
        used += length
    kept.reverse()
    if kept:
        with path.open("a", encoding="utf-8") as fh:
            fh.writelines(kept)
    return len(kept)


def _pattern_live_append_hits_jsonl(hits, log_dir) -> int:
    """Append hits as JSONL to ``{log_dir}/hits-YYYYMMDD.jsonl`` (DB fallback).

    Size-bounded (see :func:`_pattern_live_append_bounded_jsonl`): the daily
    file rotates instead of growing without limit while the DB is down.
    """
    directory = PathlibPath(log_dir)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"hits-{datetime.now(config.IST).strftime('%Y%m%d')}.jsonl"
    # Serialize rotation+append: concurrent timeframe flushes must not
    # interleave a rename with another writer's append.
    with _PATTERN_LIVE_SINK_LOCK:
        return _pattern_live_append_bounded_jsonl(path, hits)


# Live-sink retention/counter state (process-local; a restart simply
# reprunes and recounts from zero that day). Guarded by one lock because the
# saver runs in worker threads via ``asyncio.to_thread``.
_PATTERN_LIVE_SINK_LOCK = threading.Lock()
_PATTERN_LIVE_PRUNED_DATES: dict[str, str] = {}  # tf -> IST date ("YYYYMMDD") last pruned
_PATTERN_LIVE_DAY_SYMBOLS: dict[tuple[str, str], set[str]] = {}  # (date, tf) -> symbols flushed
_PATTERN_LIVE_SYMBOL_NAMES: dict[str, str | None] | None = None  # symbol -> name; None = queued, "" = no name
# Alert dedupe keys: (IST date, symbol, timeframe, pattern_id, direction, start_date).
_PATTERN_LIVE_ALERT_SEEN: set = set()
# Timeframes already warned about in the current DB-failure episode (a
# successful save clears the tf, so the next episode warns once again).
_PATTERN_LIVE_JSONL_WARNED: set[str] = set()


def _pattern_live_reset_sink_state() -> None:
    """Clear prune/counter/name/alert state (restart semantics; used by tests)."""
    global _PATTERN_LIVE_SYMBOL_NAMES
    with _PATTERN_LIVE_SINK_LOCK:
        _PATTERN_LIVE_PRUNED_DATES.clear()
        _PATTERN_LIVE_DAY_SYMBOLS.clear()
        _PATTERN_LIVE_SYMBOL_NAMES = None
        _PATTERN_LIVE_ALERT_SEEN.clear()
        _PATTERN_LIVE_JSONL_WARNED.clear()


def _pattern_live_load_symbol_names() -> dict[str, str]:
    """Load ``{trading_symbol_upper: name}`` for the symbols pending in the cache.

    ``_pattern_live_symbol_names`` seeds ``_PATTERN_LIVE_SYMBOL_NAMES`` with
    the batch's symbols before calling this, so the symbol filter runs in SQL
    (``func.upper(func.trim(...))``, as in ``market_data._ohlc_instrument_keys``)
    instead of loading the whole NSE_EQ segment and filtering in Python. With
    nothing pending it loads the whole NSE_EQ segment (legacy bare call).
    Raises on DB failure; callers fail soft to the names already cached.
    Seam-patchable in tests.
    """
    from db.database import SessionLocal
    from db.models.broker import Instrument
    from sqlalchemy import func

    pending = sorted(
        sym
        for sym, name in (_PATTERN_LIVE_SYMBOL_NAMES or {}).items()
        if sym and name is None
    )
    session = _lazy("SessionLocal")()
    try:
        query = session.query(Instrument.trading_symbol, Instrument.name).filter(
            Instrument.segment == "NSE_EQ"
        )
        if pending:
            query = query.filter(
                func.upper(func.trim(Instrument.trading_symbol)).in_(pending)
            )
        rows = query.all()
    finally:
        session.close()
    names: dict[str, str] = {}
    for sym, name in rows or []:
        if sym and name:
            names[str(sym).strip().upper()] = str(name)
    return names


def _pattern_live_symbol_names(wanted=None) -> dict[str, str | None]:
    """Cached symbol->name map, filled on first sink use (never import time).

    Only ``wanted`` symbols not yet in the cache are queried -- one SQL
    filter build, not a whole-segment load. A symbol the loader returns no
    name for is cached as ``""`` and not retried. A loader failure drops the
    queued entries and returns the names known so far, so the next flush
    retries; successful lookups are cached for the process lifetime.
    Never raises.
    """
    global _PATTERN_LIVE_SYMBOL_NAMES
    with _PATTERN_LIVE_SINK_LOCK:
        names = _PATTERN_LIVE_SYMBOL_NAMES
        if names is None:
            names = _PATTERN_LIVE_SYMBOL_NAMES = {}
        pending: list[str] = []
        for raw in wanted or ():
            sym = str(raw or "").strip().upper()
            if sym and sym not in names:
                names[sym] = None  # queued; the loader filters on these
                pending.append(sym)
        if not pending:
            return names
        try:
            loaded = _pattern_live_load_symbol_names()
        except Exception as e:
            for sym in pending:
                names.pop(sym, None)
            print(f"[PatternsLive] symbol-name load failed ({e}); hits saved without names")
            return {}
        for sym, name in (loaded or {}).items():
            if name:
                names[str(sym).strip().upper()] = str(name)
        for sym in pending:
            if names.get(sym) is None:
                names[sym] = ""  # looked up, no name -- do not retry
        return names


def _pattern_live_send_telegram(text: str) -> None:
    """Fire-and-forget Telegram delivery (sync, never awaited, never raises).

    Mirrors the ``notify_telegram`` guards in ``api/reports_api/nifty.py``:
    lazy import, ``_is_available`` gate, and a test/CI guard so a real
    (unpatched) ``send_alert`` never POSTs from tests while a
    monkeypatched one still exercises the failure path.
    ``trading.telegram_notifier.send_alert`` itself submits to its own
    thread pool, so calling it directly never blocks the caller.
    """
    try:
        from trading.telegram_notifier import _is_available, send_alert

        if not _is_available():
            return
        if (os.environ.get("PYTEST_CURRENT_TEST") or os.environ.get("CI_MODE")) and \
                getattr(send_alert, "__module__", "").startswith(
                    "trading.telegram_notifier"
                ):
            return
        send_alert(text)
    except Exception:
        pass


def _pattern_live_sanitize_telegram(value) -> str:
    """Strip Telegram Markdown-legacy metacharacters from interpolated text."""
    return "".join(ch for ch in str(value or "") if ch not in "_*`[]")


def _pattern_live_append_alerts_jsonl(records, log_dir, today) -> int:
    """Append alert records to ``{log_dir}/alerts-YYYYMMDD.jsonl``."""
    import json

    directory = PathlibPath(log_dir)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"alerts-{today}.jsonl"
    with path.open("a", encoding="utf-8") as fh:
        for record in records:
            fh.write(json.dumps(record, default=str) + "\n")
    return len(records)


def _pattern_live_maybe_alert(hits, log_dir) -> list[dict]:
    """JSONL audit + Telegram alerts for confirmed watchlist hits. Never raises.

    Driven from the poll loop with a pre-flush snapshot (the finally-flush
    never alerts). Gates: alerts enabled (config accessor, fallback off),
    status ``confirmed`` (case-insensitive), symbol in the operator
    watchlist (empty watchlist -> no alerts), confidence >= configured
    minimum (fallback 90). Deduped per ``(IST date, symbol, timeframe,
    pattern_id, direction, start_date)`` -- added before send, because the
    sink re-emits the same hit on every TF close. Filtered alerts always
    append to ``{log_dir}/alerts-<ISTdate>.jsonl`` regardless of Telegram
    availability. Returns the records appended.
    """
    records: list[dict] = []
    texts: list[str] = []
    try:
        from chart_patterns import config as _cp_config

        enabled_fn = getattr(_cp_config, "pattern_live_alerts_enabled", None)
        if not callable(enabled_fn) or not enabled_fn():
            return []
        min_fn = getattr(_cp_config, "pattern_live_alert_min_confidence", None)
        try:
            min_conf = float(min_fn()) if callable(min_fn) else 90.0
        except Exception:
            min_conf = 90.0
        watchlist = {str(s).upper() for s in _cp_config.pattern_live_watchlist()}
        if not watchlist:
            return []
        now_ist = datetime.now(config.IST)
        today = now_ist.strftime("%Y%m%d")
        with _PATTERN_LIVE_SINK_LOCK:
            for stale in [k for k in _PATTERN_LIVE_ALERT_SEEN if k[0] != today]:
                _PATTERN_LIVE_ALERT_SEEN.discard(stale)
        for hit in hits or []:
            if not isinstance(hit, dict):
                continue
            if str(hit.get("status") or "").strip().lower() != "confirmed":
                continue
            sym = str(hit.get("symbol") or "").strip().upper()
            if sym not in watchlist:
                continue
            try:
                conf = float(hit.get("confidence"))
            except (TypeError, ValueError):
                continue
            if conf < min_conf:
                continue
            tf = str(hit.get("timeframe") or hit.get("tf") or "")
            pattern = str(hit.get("pattern_id") or hit.get("pattern") or "")
            direction = str(hit.get("direction") or "")
            ident = (today, sym, tf, pattern, direction, str(hit.get("start_date") or ""))
            with _PATTERN_LIVE_SINK_LOCK:
                if ident in _PATTERN_LIVE_ALERT_SEEN:
                    continue
                _PATTERN_LIVE_ALERT_SEEN.add(ident)  # add-before-send
            records.append(
                {
                    "ts": now_ist.isoformat(),
                    "symbol": sym,
                    "tf": tf,
                    "pattern": pattern,
                    "status": "confirmed",
                    "confidence": conf,
                    "target": hit.get("target"),
                    "stop": hit.get("stop"),
                }
            )
            display = _pattern_live_sanitize_telegram(
                hit.get("pattern_name") or pattern
            )
            texts.append(
                f"[PatternsLive] {_pattern_live_sanitize_telegram(sym)} {tf} "
                f"{display} confirmed conf={conf:.0f} "
                f"target={hit.get('target')} stop={hit.get('stop')}"
            )
        if records:
            _pattern_live_append_alerts_jsonl(records, log_dir, today)
            for text in texts:
                try:
                    _pattern_live_send_telegram(text)
                except Exception:
                    pass
    except Exception as e:
        print(f"[PatternsLive] alert path failed: {e}")
    return records


def _pattern_live_save_hits_sync(timeframe, hits, log_dir) -> int:
    """Persist one timeframe's hits (worker thread; DB first, JSONL fallback).

    Creates/reuses the daily live job row via ``store.save_job`` (with
    total/done = distinct symbols flushed today for this timeframe), prunes
    prior days' hits for (``"live"``, tf) on the first flush of a new IST
    day, then writes rows with ``store.save_hits_batch``. Current-session
    eligibility is enforced once by the live hit sink before buffering;
    this persistence boundary does not filter or clean up existing rows.
    Hits lacking a ``name`` are enriched from the cached instruments name map
    (fail-soft: nameless hits still save). A prune failure only logs (and
    retries next flush) -- it never blocks saving. On any other DB failure the
    same hits are appended to the size-bounded JSONL fallback and 0 is returned --
    this never raises, and the failure warns once per episode (a successful
    save ends the episode).
    """
    tf = str(timeframe or "1m")[:8]
    normalized = []
    today = datetime.now(config.IST).strftime("%Y%m%d")
    # Only hits lacking a name need the instrument lookup; the cache queries
    # just these symbols (SQL filter) instead of the whole NSE_EQ segment.
    wanted = [
        hit.get("symbol")
        for hit in hits or []
        if isinstance(hit, dict) and not hit.get("name")
    ]
    names = _pattern_live_symbol_names(wanted)
    for hit in hits or []:
        if isinstance(hit, dict):
            row = dict(hit)
            row["timeframe"] = str(row.get("timeframe") or row.get("tf") or tf)[:8]
            if not row.get("name"):
                sym = str(row.get("symbol") or "").strip().upper()
                if sym and names.get(sym):
                    row["name"] = names[sym]
            normalized.append(row)
    if not normalized:
        return 0
    try:
        from chart_patterns import store as _cp_store

        safe_tf = "".join(ch if ch.isalnum() else "_" for ch in tf)
        job_id = f"cpj_live_{today}_{safe_tf}"[:40]
        with _PATTERN_LIVE_SINK_LOCK:
            for stale_key in [
                key for key in _PATTERN_LIVE_DAY_SYMBOLS
                if key[1] == tf and key[0] != today
            ]:
                del _PATTERN_LIVE_DAY_SYMBOLS[stale_key]
            day_symbols = _PATTERN_LIVE_DAY_SYMBOLS.setdefault((today, tf), set())
            for row in normalized:
                sym = str(row.get("symbol") or "").strip().upper()
                if sym:
                    day_symbols.add(sym)
            flushed_today = len(day_symbols)
            should_prune = _PATTERN_LIVE_PRUNED_DATES.get(tf) != today
        from datetime import timezone as _tz

        now_iso = datetime.now(_tz.utc).isoformat()
        data_through = max(
            (str(h.get("end_date")) for h in normalized if h.get("end_date")),
            default=None,
        )
        job = {
            "job_id": job_id,
            "universe": "live",
            "timeframe": tf,
            "status": "completed",
            "started_at": now_iso,
            "finished_at": now_iso,
            "data_through": data_through,
            # No scan_signature: live jobs are never reused as scan inputs.
            "params": {"source": "pattern_live_task", "date": today},
        }
        if flushed_today:
            # ``save_job`` only sets fields that are not None; omitting the
            # counters (symbol-less hits) leaves its 0 defaults in place.
            job["total"] = flushed_today
            job["done"] = flushed_today
        _cp_store.save_job(job)
        if should_prune:
            try:
                _cp_store.delete_hits_for("live", tf, keep_job_id=job_id)
            except Exception as pe:
                print(f"[PatternsLive] retention prune failed tf={tf}: {pe}; continuing")
            else:
                with _PATTERN_LIVE_SINK_LOCK:
                    _PATTERN_LIVE_PRUNED_DATES[tf] = today
        # Upsert-by-identity within today's job: re-detections of the same
        # pattern later today replace (not duplicate) earlier rows. Rows
        # without start_date never dedupe and always insert. A dedupe
        # failure only risks duplicates -- saving proceeds regardless.
        identities = list(
            dict.fromkeys(
                (
                    str(r.get("symbol") or "").upper(),
                    str(r.get("timeframe") or tf),
                    str(r.get("pattern_id") or ""),
                    str(r.get("start_date")),
                )
                for r in normalized
                if str(r.get("start_date") or "")
            )
        )
        if identities:
            try:
                _cp_store.delete_hits_by_identity(job_id, identities)
            except Exception as de:
                print(f"[PatternsLive] hit dedupe failed tf={tf}: {de}; continuing")
        # Alerts are driven by the poll loop from a pre-flush snapshot, not
        # here -- the finally-flush path must never alert.
        saved = int(_cp_store.save_hits_batch([(job_id, normalized)]) or 0)
        with _PATTERN_LIVE_SINK_LOCK:
            _PATTERN_LIVE_JSONL_WARNED.discard(tf)  # episode over
        return saved
    except Exception as e:
        with _PATTERN_LIVE_SINK_LOCK:
            first = tf not in _PATTERN_LIVE_JSONL_WARNED
            _PATTERN_LIVE_JSONL_WARNED.add(tf)
        if first:
            print(
                f"[PatternsLive] DB hit persist failed tf={tf}: {e}; "
                "falling back to bounded JSONL"
            )
        try:
            _pattern_live_append_hits_jsonl(normalized, log_dir)
        except Exception as je:
            print(f"[PatternsLive] JSONL hit fallback failed tf={tf}: {je}")
        return 0


async def _flush_pattern_live_hits(buffer: list, *, log_dir) -> int:
    """Flush buffered hits grouped by timeframe, off the event loop."""
    if not buffer:
        return 0
    hits = [h for h in buffer if isinstance(h, dict)]
    buffer.clear()
    grouped: dict[str, list] = {}
    for hit in hits:
        tf = str(hit.get("timeframe") or hit.get("tf") or "1m")
        grouped.setdefault(tf, []).append(hit)
    saved = 0
    items = list(grouped.items())
    for idx, (tf, group) in enumerate(items):
        try:
            saved += await asyncio.to_thread(
                _pattern_live_save_hits_sync, tf, group, log_dir
            )
        except asyncio.CancelledError:
            # The buffer was cleared above, so re-buffer this group and every
            # unattempted group before propagating -- the caller's finally
            # flush retries them. Residual window: the in-flight group's
            # save thread is detached (to_thread cannot cancel a running
            # thread) and may still land the same hits, so a retry can
            # duplicate that one group (read-side dedupe collapses it).
            buffer.extend(group)
            for _later_tf, later_group in items[idx + 1:]:
                buffer.extend(later_group)
            raise
        except Exception as e:
            print(f"[PatternsLive] hit flush failed tf={tf}: {e}")
    return saved


def _pattern_live_make_executor(workers):
    """Detect-worker pool seam: forkserver ProcessPoolExecutor or ``None``.

    Forkserver, never fork: forking this threaded, session-laden API
    process risks deadlocks and duplicated SQLAlchemy/Redis connections in
    workers (repo policy, ``chart_patterns.parallel.spawn_context``).
    Forkserver workers exec clean from a pristine server process -- no
    inherited sockets/state and no ``api_server_fastapi`` reimport. If
    forkserver is unavailable the pool degrades to sequential (``None``)
    rather than falling back to fork. ``workers < 1`` (or unparseable)
    also means sequential; positive requests are clamped to
    ``chart_patterns.parallel.max_workers()`` (cpu-2 cap). Creation
    failure degrades too (logged) -- never raises. Only called from the
    task at startup; never at import time. Lane C's ``poll_i1_once``
    dispatches batches via a duck-typed ``executor.submit`` compatible
    with this standard pool (workers run the picklable top-level
    ``chart_patterns.live._detect_jobs_batch`` per chunk), optionally
    with the parent-death-signal initializer when ``live`` provides it.
    """
    try:
        n = int(workers)
    except (TypeError, ValueError):
        n = 0
    if n < 1:
        print("[PatternsLive] detect workers disabled; sequential detection")
        return None
    try:
        from chart_patterns.parallel import max_workers as _worker_cap

        effective = min(n, _worker_cap())
    except Exception:
        effective = n
    try:
        import multiprocessing as _mp

        ctx = _mp.get_context("forkserver")
    except Exception as e:
        print(f"[PatternsLive] forkserver unavailable ({e}); sequential detection")
        return None
    try:
        from chart_patterns.live import _worker_init_pdeathsig as _initializer
    except Exception as e:
        print(f"[PatternsLive] live worker initializer unavailable ({e}); pool without it")
        _initializer = None
    try:
        from concurrent.futures import ProcessPoolExecutor

        kwargs = {"max_workers": effective, "mp_context": ctx}
        if _initializer is not None:
            kwargs["initializer"] = _initializer
        return ProcessPoolExecutor(**kwargs)
    except Exception as e:
        print(f"[PatternsLive] detect pool unavailable ({e}); sequential detection")
        return None


def _pattern_live_poll_supports_param(live_mod, name: str) -> bool:
    """True when ``live.poll_i1_once`` accepts kwarg ``name`` (or ``**kwargs``).

    Lane C adds ``executor``/``stop_event`` concurrently; until each lands,
    signature inspection keeps the wiring on the legacy call instead of
    TypeError-ing.
    """
    try:
        import inspect

        params = inspect.signature(live_mod.poll_i1_once).parameters
    except (TypeError, ValueError, AttributeError):
        return False
    return name in params or any(
        p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values()
    )


def _pattern_live_poll_supports_executor(live_mod) -> bool:
    """True when ``live.poll_i1_once`` accepts an ``executor`` kwarg."""
    return _pattern_live_poll_supports_param(live_mod, "executor")


async def run_pattern_live_poll_once(
    live_mod, engine, symbols, fetch_i1, seen_prev_ts, executor=None, stop_event=None
) -> dict:
    """One live poll cycle off the event loop (the ``poll_i1_once`` seam).

    Passes ``executor``/``stop_event`` through only when the live module's
    signature accepts each (see ``_pattern_live_poll_supports_param``).
    """
    poll_fn = live_mod.poll_i1_once
    kwargs = {}
    if executor is not None and _pattern_live_poll_supports_param(live_mod, "executor"):
        kwargs["executor"] = executor
    if stop_event is not None and _pattern_live_poll_supports_param(
        live_mod, "stop_event"
    ):
        kwargs["stop_event"] = stop_event
    stats = await asyncio.to_thread(
        poll_fn, engine, symbols, fetch_i1, seen_prev_ts, **kwargs
    )
    return stats if isinstance(stats, dict) else {}


def _pattern_live_record_status(
    live_mod, stats, *, seeded_done_count, total_symbols, pool_workers, enabled=True
) -> None:
    """Best-effort ``live.record_poll_stats`` hook matching Lane C's signature.

    Real interface: ``record_poll_stats(stats, seeded_done_count,
    total_symbols, pool_workers, enabled=True)`` where ``stats`` is the
    ``poll_i1_once`` stats dict (plus ``duration_s`` when known). Silent
    no-op when absent; never raises into the poll loop.
    """
    fn = getattr(live_mod, "record_poll_stats", None)
    if not callable(fn):
        return
    try:
        fn(
            stats if isinstance(stats, dict) else {},
            int(seeded_done_count or 0),
            int(total_symbols or 0),
            int(pool_workers or 0),
            bool(enabled),
        )
    except Exception:
        pass


def _pattern_live_record_seed_status(
    live_mod, *, seeded_done_count, total_symbols, pause_reason=None,
    queue_depth=0,
) -> None:
    """Best-effort ``live.record_seed_stats`` hook; never raises into the seed loop.

    Keeps ``seeded_symbols``/``total_symbols`` and the seed queue state
    (``seed_pause_reason``/``seed_queue_depth``) in the live status registry
    even while no poll cycle runs -- the reported incident showed
    ``seeded_symbols=0`` forever because only the poll loop ever recorded
    status. Silent no-op when the live module lacks the hook.
    """
    fn = getattr(live_mod, "record_seed_stats", None)
    if not callable(fn):
        return
    try:
        fn(
            int(seeded_done_count or 0),
            int(total_symbols or 0),
            pause_reason=pause_reason or None,
            queue_depth=int(queue_depth or 0),
        )
    except Exception:
        pass


def _pattern_live_record_health(
    live_mod, *, success=False, stall_count=None, ws_last_tick_at=None
) -> None:
    """Best-effort ``live.record_health`` hook (success/stall_count/WS tick).

    Mirrors the other status hooks: a silent no-op when the live module lacks
    the function, and it never raises into the poll loop.
    """
    fn = getattr(live_mod, "record_health", None)
    if not callable(fn):
        return
    try:
        fn(
            success=bool(success),
            stall_count=stall_count,
            ws_last_tick_at=ws_last_tick_at,
        )
    except Exception:
        pass


def _pattern_live_hit_created_ts(item):
    """Hit ``created_at`` as tz-aware UTC Timestamp, or ``None`` (fail-soft)."""
    raw = item.get("created_at") if isinstance(item, dict) else None
    if not raw:
        return None
    try:
        import pandas as _pd

        ts = _pd.Timestamp(raw)
    except Exception:
        return None
    if ts.tzinfo is None:
        ts = ts.tz_localize("UTC")
    return ts


def _pattern_live_bars_records_after(df, anchor_ts) -> list[dict]:
    """Frame rows strictly after ``anchor_ts`` as grader bar dicts (fail-soft)."""
    if df is None:
        return []
    try:
        if getattr(df, "empty", True):
            return []
        idx = df.index
        idx = idx.tz_localize("UTC") if idx.tz is None else idx.tz_convert("UTC")
        sliced = df.loc[idx > anchor_ts]
        records = sliced.to_dict("records")
        for record, ts in zip(records, sliced.index):
            record["ts"] = ts
        return records
    except Exception:
        return []


def _pattern_live_fetch_day_1m_records(symbol, today_iso, anchor_ts) -> list[dict]:
    """Full-day 1m fallback bars after the anchor via ``market_data.fetch_candles``.

    Runs on the outcomes worker thread (the sync outcomes pass is already
    dispatched via ``asyncio.to_thread``); the fetch path's limiter counts
    the request. Never reads token files. Fail-soft ``[]``.
    """
    try:
        from market_data.market_data import fetch_candles

        df = fetch_candles(str(symbol or ""), 1, today_iso, today_iso)
    except Exception as e:
        print(f"[PatternsLive] day 1m fallback fetch failed {symbol}: {e}")
        return []
    return _pattern_live_bars_records_after(df, anchor_ts)


def _pattern_live_run_eod_outcomes_sync(live_mod, ring_store, *, log_dir):
    """Grade today's live hit identities, persist outcomes, write digest.

    Identity is ``(symbol, timeframe, pattern_id, start_date)``: entry
    levels (target/stop/confidence/...) come from the LATEST row per
    identity, but the grading anchor is FIRST-SEEN ``min(created_at)`` --
    re-detections every poll share a created batch, so grading from the
    latest row's ``created_at`` would leave zero bars after it. Bars come
    first from the in-memory 1m ring (after the anchor); symbols with no
    ring bars fall back to a full-day 1m ``fetch_candles``. Outcomes merge
    into the latest row's payload via ``store.update_hit_payloads``;
    defect outcomes (``invalid_levels``/``missing_levels``) keep their own
    digest buckets, never folded into ``ungraded``. Returns the digest
    dict, or ``None`` when the grader is unavailable / rows fail to load
    (caller then retries next cycle).
    """
    grader = getattr(live_mod, "grade_hit_outcome", None)
    if not callable(grader):
        return None
    from chart_patterns import store as _cp_store

    now_ist = datetime.now(config.IST)
    today = now_ist.strftime("%Y%m%d")
    today_iso = now_ist.strftime("%Y-%m-%d")
    try:
        rows = _cp_store.query_live_hit_rows()
    except Exception as e:
        print(f"[PatternsLive] EOD outcomes row load failed: {e}")
        return None

    groups: dict[tuple, dict] = {}
    order: list[tuple] = []
    for row in rows or []:
        created = _pattern_live_hit_created_ts(row)
        if created is None:
            continue
        if created.tz_convert(config.IST).strftime("%Y%m%d") != today:
            continue
        ident = (
            str(row.get("symbol") or "").upper(),
            str(row.get("timeframe") or ""),
            str(row.get("pattern_id") or ""),
            str(row.get("start_date") or ""),
        )
        key = (created, int(row.get("id") or 0))
        grp = groups.get(ident)
        if grp is None:
            groups[ident] = {"latest": row, "latest_key": key, "anchor": created}
            order.append(ident)
        else:
            if key > grp["latest_key"]:
                grp["latest"] = row
                grp["latest_key"] = key
            if created < grp["anchor"]:
                grp["anchor"] = created

    def _safe_conf(item) -> float:
        try:
            return float(item.get("confidence"))
        except (TypeError, ValueError):
            return 0.0

    def _outcome_label(outcome) -> str:
        if isinstance(outcome, dict):
            label = outcome.get("outcome")
            if label:
                return str(label)
            if outcome.get("invalid_levels"):
                return "invalid_levels"
            if outcome.get("missing_levels"):
                return "missing_levels"
        return "ungraded"

    updates: dict = {}
    graded: list = []  # (latest_row, outcome_dict | None) per identity
    for ident in order:
        grp = groups[ident]
        latest = grp["latest"]
        anchor = grp["anchor"]
        try:
            frame = ring_store.frame(str(latest.get("symbol") or ""), "1m")
        except Exception:
            frame = None
        bars = _pattern_live_bars_records_after(frame, anchor)
        if not bars:
            bars = _pattern_live_fetch_day_1m_records(
                latest.get("symbol"), today_iso, anchor
            )
        try:
            outcome = grader(latest, bars)
        except Exception as e:
            print(f"[PatternsLive] outcome grading failed id={latest.get('id')}: {e}")
            outcome = None
        if isinstance(outcome, dict) and outcome:
            wrapped = outcome
        elif outcome is not None:
            wrapped = {"outcome": outcome}
        else:
            wrapped = None
        graded.append((latest, wrapped))
        if wrapped is not None and latest.get("id") is not None:
            updates[latest.get("id")] = wrapped
    if updates:
        _cp_store.update_hit_payloads(updates)

    by_pattern: dict[str, int] = {}
    by_outcome: dict[str, int] = {}
    for item, outcome in graded:
        pattern = str(item.get("pattern_id") or "")
        by_pattern[pattern] = by_pattern.get(pattern, 0) + 1
        label = _outcome_label(outcome)
        by_outcome[label] = by_outcome.get(label, 0) + 1
    confirmed = [
        (item, outcome)
        for item, outcome in graded
        if item.get("status") == "confirmed"
    ]
    confirmed.sort(key=lambda pair: _safe_conf(pair[0]), reverse=True)
    top_confirmed = [
        {
            "symbol": item.get("symbol"),
            "tf": item.get("timeframe"),
            "pattern": item.get("pattern_id"),
            "confidence": item.get("confidence"),
            "outcome": (outcome or {}).get("outcome"),
        }
        for item, outcome in confirmed[:10]
    ]
    digest = {
        "date": today,
        "total_hits": len(graded),
        "distinct_symbols": len(
            {
                str(item.get("symbol") or "").upper()
                for item, _outcome in graded
                if item.get("symbol")
            }
        ),
        "by_pattern": by_pattern,
        "by_outcome": by_outcome,
        "top_confirmed": top_confirmed,
    }
    import json

    directory = PathlibPath(log_dir)
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"digest-{today}.json"
    path.write_text(json.dumps(digest, indent=2, default=str), encoding="utf-8")
    print(
        f"[PatternsLive] digest {today}: total={digest['total_hits']} "
        f"symbols={digest['distinct_symbols']} outcomes={by_outcome}"
    )
    return digest


async def _pattern_live_maybe_run_eod_outcomes(
    live_mod, ring_store, *, log_dir, state: dict
) -> bool:
    """Run EOD outcomes once per IST day after 15:31 (retry until success).

    ``state["last_date"]`` is set only on a completed digest; failures (or
    a missing C-lane grader) leave it unset so the next loop cycle retries
    (bounded by the same-day date, i.e. until 23:59 IST).
    """
    now = datetime.now(config.IST)
    today = now.strftime("%Y%m%d")
    if state.get("last_date") == today:
        return False
    if (now.hour, now.minute) < (15, 31):
        return False
    if not callable(getattr(live_mod, "grade_hit_outcome", None)):
        return False
    digest = await asyncio.to_thread(
        _pattern_live_run_eod_outcomes_sync, live_mod, ring_store, log_dir=log_dir
    )
    if digest is not None:
        state["last_date"] = today
        return True
    return False


def _pattern_live_start_ws(tiers, ring_store, hit_sink):
    """Start the provisional WS engine when enabled; ``None`` otherwise.

    Lazy-defensive: gated by ``pattern_live_ws_provisional_enabled``
    (getattr fallback off), imports ``chart_patterns.live_ws`` on demand,
    and calls ``live_ws_factory(tiers, store, sink=hit_sink, enabled=True)``
    per the documented C-lane seam. Any failure logs and returns ``None``
    so the loop continues without provisional detections.
    """
    try:
        from chart_patterns import config as _cp_config

        enabled_fn = getattr(_cp_config, "pattern_live_ws_provisional_enabled", None)
        if not callable(enabled_fn) or not enabled_fn():
            return None
    except Exception:
        return None
    try:
        import importlib

        ws_mod = importlib.import_module("chart_patterns.live_ws")
        factory = getattr(ws_mod, "live_ws_factory", None)
        if not callable(factory):
            print("[PatternsLive] live_ws factory unavailable; continuing without WS")
            return None
        return factory(tiers, ring_store, sink=hit_sink, enabled=True)
    except Exception as e:
        print(f"[PatternsLive] live WS start failed ({e}); continuing without WS")
        return None


def _pattern_live_stop_ws(handle) -> None:
    """Stop a WS handle via its first callable stop/close/shutdown. Never raises."""
    if handle is None:
        return
    for name in ("stop", "close", "shutdown"):
        method = getattr(handle, name, None)
        if callable(method):
            try:
                method()
            except Exception as e:
                print(f"[PatternsLive] live WS stop failed ({e})")
            return


#: Tier priority for live ordering: explicit watchlist T0 first, T4 last.
#: Unknown tier labels sort after every known tier.
_PATTERN_LIVE_TIER_RANK = {f"T{i}": i for i in range(5)}


def _pattern_live_order_symbols(tiers, priority=None, deprioritize=None) -> list[str]:
    """The single live seed/poll ordering source.

    Explicit watchlist T0 symbols come first in name order, then non-T0 active
    patterns in ``priority`` recency order across tiers, then everything else
    in tier/name order. ``priority`` is normally an immutable ordered symbol
    tuple; a rank map remains accepted for callers of the original helper.
    Seed failures in ``deprioritize`` sort after every non-deferred symbol,
    while retaining the same ordering within that final group.
    """
    tiers = tiers or {}
    if isinstance(priority, dict):
        active_rank = {str(sym): int(rank) for sym, rank in priority.items()}
    else:
        active_rank = {
            str(sym): idx for idx, sym in enumerate(priority or ())
        }
    deferred = {str(sym) for sym in (deprioritize or ())}

    def _rank(sym) -> tuple:
        key = str(sym)
        tier_rank = _PATTERN_LIVE_TIER_RANK.get(
            str(tiers.get(sym)), len(_PATTERN_LIVE_TIER_RANK)
        )
        if tier_rank == 0:
            band, recency = 0, 0  # watchlist always precedes active patterns
        elif key in active_rank:
            band, recency = 1, active_rank[key]
        else:
            band, recency = 2, 0
        return (key in deferred, band, recency, tier_rank, key)

    return sorted(tiers, key=_rank)


def _pattern_live_poll_symbols(tiers, seeded_done, priority=None) -> list[str]:
    """Poll list: seeded symbols in the shared live priority order.

    Gating on the seed task's done-set prevents the seed/poll race:
    ``RingStore.seed`` wholesale-replaces a ring, so a polled symbol's
    live-finalized bars would be lost if its seed landed afterwards.
    """
    if not seeded_done:
        return []
    return [
        sym
        for sym in _pattern_live_order_symbols(tiers, priority)
        if sym in seeded_done
    ]


# Percent of the api consumer's minute and 30-min caps reserved for interactive
# chart reads and manual scans. Background jobs (screener prewarm, bootstrap
# pattern scans) only run while the leftover slice still covers this reserve.
_UPSTOX_API_BUDGET_RESERVE_PCT = 50
_UPSTOX_API_BUDGET_RESERVE_ENV = "UPSTOX_API_BUDGET_RESERVE_PCT"


def _upstox_api_budget_reserve_pct() -> int:
    raw = os.getenv(_UPSTOX_API_BUDGET_RESERVE_ENV, "").strip()
    if not raw:
        return _UPSTOX_API_BUDGET_RESERVE_PCT
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return _UPSTOX_API_BUDGET_RESERVE_PCT
    return max(0, min(95, value))


def _upstox_api_budget_numbers() -> tuple[int, int, int, int] | None:
    """``(minute_remaining, thirty_remaining, minute_cap, thirty_cap)`` for api.

    ``None`` when the probe is unavailable: under CI/pytest there is no Redis
    budget fixture, and any import/probe failure also fails open -- callers must
    then treat background work as allowed, matching ``acquire()``'s fail-open.
    """
    if (os.getenv("CI") or "").strip() or (os.getenv("PYTEST_CURRENT_TEST") or "").strip():
        return None
    try:
        from upstox_trader.rate_limiter import (
            UpstoxRateLimiter,
            resolve_consumer_30min_cap,
            resolve_consumer_cap,
        )

        minute_cap = resolve_consumer_cap("api")
        thirty_cap = resolve_consumer_30min_cap("api")
        limiter = UpstoxRateLimiter(consumer="api")
        minute_remaining = limiter.remaining_minute_budget()
        thirty_remaining = limiter.remaining_30min_budget()
    except Exception:
        return None
    try:
        return (
            int(minute_remaining),
            int(thirty_remaining),
            int(minute_cap),
            int(thirty_cap),
        )
    except (TypeError, ValueError):
        return None


def _headroom_above_reserve(
    minute_remaining: int, thirty_remaining: int,
    minute_cap: int, thirty_cap: int, reserve_pct: int,
) -> float:
    """Requests the api slice can still spend before crossing the reserve.

    Both windows must hold: the enforced minute value is already capped by the
    30-min remaining, but the reserve is a share of each cap, so the smaller
    headroom of the two wins. Negative means the reserve is already breached.
    """
    pct = max(0, min(95, int(reserve_pct)))
    return min(
        minute_remaining - minute_cap * pct / 100,
        thirty_remaining - thirty_cap * pct / 100,
    )


def _upstox_api_budget_ok(reserve_pct: int | None = None) -> bool:
    """True while the api slice still holds the reserved budget headroom.

    Under CI/pytest there is no Redis budget fixture, so allow background work;
    any import or probe failure also fails open.
    """
    numbers = _upstox_api_budget_numbers()
    if numbers is None:
        return True
    if reserve_pct is None:
        reserve_pct = _upstox_api_budget_reserve_pct()
    return _headroom_above_reserve(*numbers, reserve_pct) >= 0


# Percent of the api consumer's minute and 30-min caps live seeding tries to
# leave untouched for pattern scans and interactive chart reads. This is a
# target, not a hard stop: below it a pass is throttled to
# ``_PATTERN_LIVE_SEED_TRICKLE_FETCHES`` so the live feature still progresses,
# and seeding only stops when the api slice has no budget left at all. The
# global ``UPSTOX_API_BUDGET_RESERVE_PCT`` guard for every other background job
# is unchanged.
_PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT = 70
_PATTERN_LIVE_SEED_BUDGET_RESERVE_ENV = "PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT"

#: Fetches one budget-limited pass may still spend once the live-seed reserve is
#: reached. One request per pass is at most 30 requests per 30-min window
#: (~3% of the api 900 cap): enough for the T0 head of the queue to keep moving,
#: never enough to drain the reserve. The pass reports the limiting reason in
#: the live status payload.
_PATTERN_LIVE_SEED_TRICKLE_FETCHES = 1

#: Cache-only seed hits one budget-exhausted pass may still rebuild. A restart
#: re-walks the whole universe with an empty store, so the cap sits above the
#: ~3.6k production universe (one pass rebuilds every warm ring) while still
#: bounding a pathological queue: the walk is a single queue pass, never a
#: restart loop, and the cap is the only way it can stop before the queue ends.
_PATTERN_LIVE_SEED_CACHE_ONLY_MAX = 4096


def _pattern_live_seed_budget_reserve_pct() -> int:
    raw = os.getenv(_PATTERN_LIVE_SEED_BUDGET_RESERVE_ENV, "").strip()
    if not raw:
        return _PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return _PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT
    return max(0, min(95, value))


def _pattern_live_seed_budget_ok() -> bool:
    """True while the api slice still holds the live-seed reserve headroom."""
    return _upstox_api_budget_ok(_pattern_live_seed_budget_reserve_pct())


def _pattern_live_seed_budget_slice() -> tuple[int | None, str | None]:
    """Fetches this seed pass may spend, plus the reason it is limited.

    The api consumer slice is shared with interactive reads and other
    background jobs, so a pass never plans to spend past its own reserve:

    * ``(None, None)`` -- budget unavailable (CI/pytest or a probe failure,
      matching ``_upstox_api_budget_ok``'s fail-open): no limit.
    * ``(headroom, None)`` -- the live-seed reserve is met; spend the headroom
      above it.
    * ``(trickle, "live_seed_reserve")`` -- only the global reserve is still
      intact; throttle instead of pausing.
    * ``(trickle, "api_budget_reserve")`` -- the global reserve is reached as
      well; still spend one fetch so the highest-priority symbol progresses.
    * ``(0, "api_budget_exhausted")`` -- nothing left; the pass pauses.

    The reason is reported through ``GET /api/chart-patterns/live/status`` so
    the Live pane can say why it is not producing rather than look stuck.
    """
    numbers = _upstox_api_budget_numbers()
    if numbers is None:
        return None, None
    minute_remaining, thirty_remaining, minute_cap, thirty_cap = numbers
    if minute_remaining <= 0 or thirty_remaining <= 0:
        return 0, "api_budget_exhausted"
    live_headroom = _headroom_above_reserve(
        *numbers, _pattern_live_seed_budget_reserve_pct()
    )
    if live_headroom >= 1:
        return int(live_headroom), None
    global_headroom = _headroom_above_reserve(
        *numbers, _upstox_api_budget_reserve_pct()
    )
    if global_headroom >= 1:
        return _PATTERN_LIVE_SEED_TRICKLE_FETCHES, "live_seed_reserve"
    return _PATTERN_LIVE_SEED_TRICKLE_FETCHES, "api_budget_reserve"


#: Process-wide dedupe for the seed loop's recurring lines. A rescan pass
#: every minute must not re-print the same "paused"/"finished with nothing"
#: state: the tick log was dominated by identical lines. Transitions and
#: changed counts still print.
_pattern_seed_log_state: dict[str, object] = {
    "budget_reason": None,
    "last_summary": None,
    "failed": set(),
}


def _reset_pattern_seed_log_state() -> None:
    """Clear the seed-loop log dedupe (tests)."""
    _pattern_seed_log_state["budget_reason"] = None
    _pattern_seed_log_state["last_summary"] = None
    _pattern_seed_log_state["failed"] = set()


def _pattern_live_seed_queue(tiers, deprioritize=None, priority=None) -> list[tuple[str, str]]:
    """Seed queue in the shared live order, with failed seeds sorted last."""
    tiers = tiers or {}
    return [
        (sym, tiers[sym])
        for sym in _pattern_live_order_symbols(tiers, priority, deprioritize)
    ]


def _pattern_live_seed_supports_kwarg(live_mod, name: str) -> bool:
    """True when ``live.seed_from_fetch`` accepts the keyword ``name``.

    Used for the ``stats`` out-param and the ``cache_only`` mode: older live
    modules -- and test fakes without the parameter -- keep the legacy
    behaviour (one-unit-per-pending-TF accounting, no cache-only walk).
    """
    try:
        import inspect

        params = inspect.signature(live_mod.seed_from_fetch).parameters
    except (TypeError, ValueError, AttributeError):
        return False
    return name in params or any(
        p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values()
    )


def _pattern_live_seed_pending(store, symbol: str, tfs) -> list[str]:
    """Timeframes of ``symbol`` with no ring yet (a store error counts as missing)."""
    pending = []
    for tf in tfs:
        try:
            has = bool(store.has(symbol, tf))
        except Exception:
            has = False
        if not has:
            pending.append(tf)
    return pending


async def _pattern_live_seed_pass(
    live_mod, store, fetch_fn, tier_tfs, tiers, *, seeded_done, status=None,
    retry=None, priority=None,
) -> tuple[int, int]:
    """One priority-queue seed pass; returns ``(seeded, skipped)``.

    The queue is ordered watchlist T0, active-pattern symbols (``priority``,
    across tiers), then T0..T4 by symbol (``_pattern_live_seed_queue``) and
    spends at most the api budget slice available to live seeding
    (``_pattern_live_seed_budget_slice``) on upstream fetches -- the
    highest-priority unseeded symbols always get the slice, so a tight budget
    throttles the walk instead of pausing it forever. A symbol whose pending
    TFs exceed what is left of the slice is seeded partially (its first TFs
    now, the rest next pass); the rest of the queue is left for the next pass,
    which resumes from the same T0-first order because the rings and
    ``seeded_done`` carry the progress.

    A seed served from the candle disk cache spends no api budget (it is not
    an upstream call), so a process restart -- which loses the in-memory rings
    and ``seeded_done`` while the candle cache persists -- rebuilds the
    already-seeded symbols for free and reaches the unseeded remainder in the
    same pass instead of re-walking the done symbols at slice pace.

    When the slice is already spent the walk does not stop outright: symbols
    are still attempted cache-only (``seed_from_fetch(cache_only=True)``), so
    a restart with an exhausted budget rebuilds every warm ring with zero
    upstream calls and no pause. Only an upstream-needed symbol sets the
    budget pause; cache misses are deferred, not failed. The cache-only walk
    is one queue pass capped at ``_PATTERN_LIVE_SEED_CACHE_ONLY_MAX`` hits, so
    it always ends (no restart loop) and never spends the slice on cache hits.

    A symbol joins ``seeded_done`` only when every TF ring is present: all
    were already there without a fetch, or the seed landed the last missing
    ones. A partial seed (the slice ran out mid-symbol, or some TFs failed
    inside ``live.py``) stays queued, so ``seeded + queued == total`` holds.
    ``False``/raising leaves it unmarked so the next pass retries it and
    polls keep excluding it meanwhile. Paces upstream fetches with a 0.1s
    sleep (the fetch path's limiter throttles too); cache-hit seeds run
    unpaced because they never touch the api.
    ``CancelledError`` always propagates. Always seeds with ``bars=None`` so
    ``live.SEED_BARS_BY_TF`` per-TF lookbacks apply.

    ``status`` (optional mutable dict) is filled with this pass's queue state
    for the live status payload: ``budget_reason`` (None when the slice fully
    covered the queue, budget was not what stopped the drain, or the cache-only
    cap ended the walk; otherwise the limiting reason, ``live_seed_reserve``
    when the slice ran out above the reserve, or ``seed_failed`` when every
    attempted seed failed), ``queue_depth`` (symbols still missing a ring
    after the pass) and ``fetches`` (upstream fetch units attempted by
    ``seed_from_fetch``; cache-hit seeds are not counted).

    ``retry`` (optional mutable set) rotates failed symbols to the back of the
    next pass's queue: with a one-fetch slice, a symbol whose seed keeps
    failing would otherwise hold the head of the queue forever.
    """
    allowance, budget_reason = _pattern_live_seed_budget_slice()
    if retry is not None:
        retry.intersection_update(set(tiers or {}))
    seeded = skipped = spent = 0
    failed_seeds = 0
    budget_limited = False
    # Cache-only recovery: once the slice is spent (or was 0 on entry) the
    # walk continues for symbols the candle cache can serve without an
    # upstream call. The hit counter bounds it; the walk itself is one queue
    # pass, so it always terminates.
    cache_only_hits = 0
    cache_only_capped = False
    cache_only_broken = False
    seed_stats_supported = _pattern_live_seed_supports_kwarg(live_mod, "stats")
    cache_only_supported = _pattern_live_seed_supports_kwarg(live_mod, "cache_only")
    # Retry rotation matters only when the slice is too small to reach the
    # whole queue: with an unlimited pass every symbol is attempted anyway.
    deprioritize = retry if allowance is not None else None
    for sym, tier in _pattern_live_seed_queue(
        tiers, deprioritize=deprioritize, priority=priority
    ):
        try:
            tfs = list(tier_tfs.get(tier) or tier_tfs.get(str(tier)) or [])
        except Exception:
            tfs = []
        pending = _pattern_live_seed_pending(store, sym, tfs)
        skipped += len(tfs) - len(pending)
        if not pending:
            if seeded_done is not None:
                seeded_done.add(sym)
            continue
        if seeded_done is not None:
            # A tier change can add timeframes to an already-resolved symbol:
            # it is queued again, so keep it out of the poll gate until they land.
            seeded_done.discard(sym)
        cache_only = False
        if allowance is not None:
            left = allowance - spent
            if left <= 0:
                # Slice used up. A seed served entirely by the candle cache
                # spends nothing, so keep walking the queue cache-only while
                # the hit cap lasts: only upstream fetches are paused.
                if (
                    cache_only_broken
                    or not cache_only_supported
                    or not seed_stats_supported
                ):
                    budget_limited = True
                    continue
                if cache_only_hits >= _PATTERN_LIVE_SEED_CACHE_ONLY_MAX:
                    cache_only_capped = True
                    continue
                cache_only = True
            elif len(pending) > left:
                # Partial seed: finish the head symbol before moving on.
                pending = pending[:left]
                budget_limited = True
        seed_stats: dict = {}
        seed_kwargs = {"bars": None}
        if seed_stats_supported:
            # Lets live.seed_from_fetch report cache hits vs upstream calls.
            seed_kwargs["stats"] = seed_stats
        if cache_only:
            # No upstream call on an exhausted slice: cached TFs seed, the
            # rest are deferred to a pass with budget.
            seed_kwargs["cache_only"] = True
        try:
            seeded_ok = await asyncio.to_thread(
                # bars=None: per-TF SEED_BARS_BY_TF in live.py is authoritative.
                live_mod.seed_from_fetch, store, sym, pending, fetch_fn,
                **seed_kwargs,
            )
        except asyncio.CancelledError:
            raise
        except Exception as e:
            print(f"[PatternsLive] seed failed {sym} {pending}: {e}")
            if retry is not None:
                retry.add(sym)
        else:
            if cache_only:
                # The slice is spent: count only what the cache actually
                # rebuilt and leave upstream-needed TFs queued for budget.
                fetched = int(seed_stats.get("fetched", 0) or 0)
                spent += fetched
                landed = len(pending) - len(
                    _pattern_live_seed_pending(store, sym, pending)
                )
                seeded += landed
                if landed:
                    cache_only_hits += 1
                if fetched or not seed_stats:
                    # A module that fetched despite cache_only (or reported
                    # nothing) cannot be trusted for the rest of the pass.
                    cache_only_broken = True
                    budget_limited = True
                if _pattern_live_seed_pending(store, sym, tfs):
                    budget_limited = True
                else:
                    if seeded_done is not None:
                        seeded_done.add(sym)
                    if retry is not None:
                        retry.discard(sym)
                continue
            if seeded_ok:
                seeded += len(pending)
                # Only a symbol with every TF ringed joins the poll gate: a
                # partial seed stays queued, so seeded + queued == total.
                if seeded_done is not None and not _pattern_live_seed_pending(
                    store, sym, tfs
                ):
                    seeded_done.add(sym)
                if retry is not None:
                    retry.discard(sym)
                _pattern_seed_log_state["failed"].discard((sym, tuple(pending)))
            else:
                # One line per (symbol, pending set): the rescan retries every
                # minute and used to re-print the same failure for every symbol.
                failed_seeds += 1
                key = (sym, tuple(pending))
                failed = _pattern_seed_log_state["failed"]
                if key not in failed:
                    print(
                        f"[PatternsLive] seed returned False {sym} {pending}; "
                        "not marking seeded-done, will retry on rescan"
                    )
                    if len(failed) >= 512:
                        failed.pop(next(iter(failed)))
                    failed.add(key)
                if retry is not None:
                    retry.add(sym)
        # Charge the api slice for upstream attempts only: a seed rebuilt
        # from the candle cache spends no budget, so a restart does not
        # re-walk the done symbols at slice pace. Empty stats (an older live
        # module, or a seed that failed before reporting) keeps the legacy
        # one-unit-per-pending-TF accounting.
        fetched = int(seed_stats.get("fetched", 0) or 0) if seed_stats else len(pending)
        spent += fetched
        if fetched:
            await asyncio.sleep(0.1)

    queue_depth = 0
    for sym, tier in _pattern_live_seed_queue(tiers):
        try:
            tfs = list(tier_tfs.get(tier) or tier_tfs.get(str(tier)) or [])
        except Exception:
            tfs = []
        if _pattern_live_seed_pending(store, sym, tfs):
            queue_depth += 1
    reason = budget_reason
    if queue_depth and reason is None and budget_limited:
        # The slice ran out while work remained: the live-seed reserve
        # allotment is what stopped the drain, not a lack of work.
        reason = "live_seed_reserve"
    if cache_only_capped:
        # The cache-only cap, not the budget, ended the walk: warm symbols may
        # remain, so do not claim an upstream budget pause.
        reason = None
    elif queue_depth and reason is None and failed_seeds and not seeded:
        # Attempts were made but every one failed (upstream down, credential
        # missing, cache unwritable, ...): report that instead of a healthy-
        # looking queue that never fills.
        reason = "seed_failed"
    if status is not None:
        status.update(
            {
                "budget_reason": reason if queue_depth else None,
                "queue_depth": queue_depth,
                "fetches": spent,
            }
        )
    _log_seed_budget_state(reason if queue_depth else None)
    return seeded, skipped


def _log_seed_budget_state(budget_reason: str | None) -> None:
    """Print budget transitions once (the rescan repeats every minute)."""
    previous = _pattern_seed_log_state["budget_reason"]
    if budget_reason == previous:
        return
    _pattern_seed_log_state["budget_reason"] = budget_reason
    if budget_reason is None:
        if previous is not None:
            print("[PatternsLive] seed resumed")
        return
    if budget_reason == "api_budget_exhausted":
        print("[PatternsLive] seed paused: api budget exhausted")
    elif budget_reason == "seed_failed":
        print("[PatternsLive] seed paused: every upstream seed attempt failed")
    else:
        print(f"[PatternsLive] seed throttled: {budget_reason}")


async def _pattern_live_seed_task(
    live_mod, store, tiers, *, seeded_done=None, get_tiers=None,
    rescan_sleep_sec=60, priority=None,
) -> None:
    """Ring seeding as a priority queue; its own task, cancellable.

    Without ``get_tiers`` this is a single pass and returns. With it, the
    task loops forever: initial pass over the startup tiers, then a rescan
    of the CURRENT tiers every ``rescan_sleep_sec`` so symbols whose seed
    failed -- and symbols that enter the tiers mid-session -- get seeded on
    a later pass instead of staying dead (a 1D ring needs 60 live closes).
    ``priority`` is an ordered active-symbol snapshot/rank map, or a zero-arg
    callable returning the poll loop's current immutable snapshot. A callable
    is resolved once per pass, so rescans and restarted seed tasks see the
    latest cycle without shared mutable rank state. Each pass is budget-limited
    (``_pattern_live_seed_pass``) and reports
    ``seed_pause_reason``/``seed_queue_depth`` into the live status registry.

    ``seeded_done`` is deliberately in-memory only, like the RingStore it
    gates: a restart rebuilds the rings from the persisted candle cache (then
    the fetcher for cache misses), so a persisted done-set would mark symbols
    pollable before their rings exist. Persisting the rings themselves is a
    memory/disk design decision outside this task; the rescan already
    re-attempts every missing ring, and cache-hit seeds are not charged to
    the api slice, so the rebuild does not throttle the unseeded remainder.

    Startup tradeoff: seeding ~3.6k symbols takes a while; the poll loop
    covers only the seeded-done subset meanwhile, progressively T0 first.
    """
    try:
        from chart_patterns import candles as _candles

        fetch_fn = _candles.fetch_for_timeframe
    except Exception as e:
        print(f"[PatternsLive] seeding unavailable (candles import): {e}")
        return
    tier_tfs = getattr(live_mod, "TIER_TIMEFRAMES", None) or {}
    # Symbols whose last seed failed, deprioritized next pass so a one-fetch
    # budget slice cannot be held forever by one bad symbol.
    seed_retry: set[str] = set()
    while True:
        if get_tiers is not None:
            try:
                current = get_tiers() or {}
            except Exception as e:
                print(f"[PatternsLive] seed rescan tier read failed: {e}")
                current = tiers or {}
        else:
            current = tiers or {}
        status: dict = {}
        current_priority = priority
        if callable(priority):
            try:
                current_priority = priority()
            except Exception as e:
                print(f"[PatternsLive] active priority read failed: {e}")
                current_priority = ()
        seeded, skipped = await _pattern_live_seed_pass(
            live_mod, store, fetch_fn, tier_tfs, current,
            seeded_done=seeded_done, status=status, retry=seed_retry,
            priority=current_priority,
        )
        depth = int(status.get("queue_depth", 0) or 0)
        # Mutually exclusive with queue_depth: a symbol missing a ring is
        # queued, never also counted as seeded.
        done = len(current) - depth
        _pattern_live_record_seed_status(
            live_mod,
            seeded_done_count=done,
            total_symbols=len(current),
            pause_reason=status.get("budget_reason"),
            queue_depth=depth,
        )
        summary = (seeded, skipped, done, status.get("budget_reason"))
        if summary != _pattern_seed_log_state["last_summary"]:
            reason = summary[3]
            print(
                f"[PatternsLive] seeding pass complete seeded={summary[0]} "
                f"skipped={summary[1]} done={summary[2]}"
                + (f" paused={reason}" if reason else "")
            )
            _pattern_seed_log_state["last_summary"] = summary
        if get_tiers is None:
            return
        await asyncio.sleep(rescan_sleep_sec)



async def _pattern_live_idle() -> None:
    """Degraded-mode sleep loop (``live.py`` unavailable): never crashes."""
    while True:
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            break
        except Exception:
            continue


async def pattern_live_task():
    """Live chart-pattern loop: minute-aligned 1m poll -> engine -> hit sink.

    Modelled on :func:`watch_snapshot_task` (first run +5s, market-hours
    gate -- plus the 15:30 session-end grace minute, see
    ``_pattern_live_poll_allowed`` -- ``CancelledError`` breaks, never
    raises). ``chart_patterns.live``
    is imported lazily; if it is missing the task idles instead of crashing
    the server. Disable with ``PATTERN_LIVE_ENABLED=0`` (checked first, so a
    disabled task returns immediately like ``touch_recorder_task``, and
    re-checked at the top of every iteration so flipping it off mid-run
    stops the loop cleanly). Polls are gated to symbols whose seed resolved
    (see the seed task); early polls therefore cover a progressively
    growing, tier-ordered subset while the ~3.6k-symbol seeding catches up.
    """
    try:
        from chart_patterns import config as _cp_config
    except Exception as e:
        print(f"[PatternsLive] chart_patterns.config unavailable: {e}")
        return
    if not _cp_config.pattern_live_enabled():
        print("[PatternsLive] disabled via PATTERN_LIVE_ENABLED")
        return

    try:
        import importlib

        live_mod = importlib.import_module("chart_patterns.live")
    except Exception as e:
        print(f"[PatternsLive] chart_patterns.live unavailable ({e}); idling")
        await _pattern_live_idle()
        return

    log_dir = _cp_config.pattern_live_log_dir()
    hit_buffer: list = []
    try:
        tiers = await asyncio.to_thread(_pattern_live_build_tiers, live_mod, _cp_config)
    except Exception as e:
        print(f"[PatternsLive] initial tier build failed ({e}); starting empty")
        tiers = {}
    try:
        try:
            store = live_mod.RingStore(log_dir=str(log_dir))
        except TypeError:
            store = live_mod.RingStore()
        hit_sink = _pattern_live_make_hit_sink(hit_buffer, frame_store=store)
        engine = live_mod.LiveEngine(
            store, tiers, detect_fn=None, hit_sink=hit_sink
        )
    except Exception as e:
        print(f"[PatternsLive] engine/store init failed ({e}); idling")
        await _pattern_live_idle()
        return

    # Detection pool (forkserver processes; None = sequential). Created once at
    # startup, then owned by the live engine: a broken pool is disposed and
    # lazily rebuilt through the factory (bounded attempts, backed off), and the
    # finally below shuts down whatever pool the engine holds at exit.
    detect_workers = _cp_config.pattern_live_detect_workers()
    pool = _pattern_live_make_executor(detect_workers)
    pool_workers_status = detect_workers if pool is not None else 0
    if pool is not None:
        print("[PatternsLive] detect pool created")
    engine.executor = pool
    engine.executor_factory = lambda: _pattern_live_make_executor(detect_workers)
    # Cooperative poll stop for shutdown: set FIRST in the finally so an
    # in-flight poll stops appending/dispatching between chunks (and does
    # not inline-fallback the remaining chunks) instead of running a full
    # extra cycle while the pool is being torn down.
    stop_event = threading.Event()

    # Shared with the seed task: symbols are polled only once their seed
    # resolved (seed() wholesale-replaces rings -- see _pattern_live_seed_pass).
    seeded_done: set[str] = set()
    # Shared with the seed task and poll loop as an immutable snapshot. The
    # seed task resolves this getter once per pass; the poll loop uses the
    # current tuple directly. No mutable rank map or duplicated ordering logic.
    try:
        active_symbols = await asyncio.to_thread(_pattern_live_active_symbols)
    except Exception:
        active_symbols = ()

    def _current_tiers() -> dict:
        return dict(tiers)

    def _current_active_symbols() -> tuple[str, ...]:
        return active_symbols

    seed_task = asyncio.create_task(
        _pattern_live_seed_task(
            live_mod, store, tiers,
            seeded_done=seeded_done, get_tiers=_current_tiers,
            priority=_current_active_symbols,
        )
    )
    ws_handle = _pattern_live_start_ws(tiers, store, hit_sink)
    _pattern_live_record_status(
        live_mod, {}, seeded_done_count=0, total_symbols=len(tiers),
        pool_workers=pool_workers_status, enabled=True,
    )
    outcome_state: dict = {"last_date": None}
    seen_prev_ts: dict = {}
    # Watchdog state: monotonic stamp of the last successful poll cycle, when
    # the current market-hours stretch was armed, recovery attempts so far and
    # whether the current stall/WS episode was already warned about (one line
    # each -- the loop runs every minute for 8h and must not spam the log).
    watchdog = {
        "last_success_mono": None,
        "armed_at": None,
        "stall_count": 0,
        "warned": False,
        "ws_warned": False,
        "ws_warned_tick_at": None,
        "seed_warned": False,
    }
    first = True
    try:
        while True:
            try:
                if not _cp_config.pattern_live_enabled():
                    print("[PatternsLive] disabled via PATTERN_LIVE_ENABLED; stopping")
                    break
                poll_interval = _cp_config.pattern_live_poll_interval_sec()
                if first:
                    await asyncio.sleep(5)
                    first = False
                else:
                    # Interval >62s sleeps unaligned and drops minutes (no
                    # backfill) -- see _pattern_live_sleep_sec.
                    await asyncio.sleep(_pattern_live_sleep_sec(poll_interval))

                # EOD outcomes/digest: once per IST day after 15:31, checked
                # before the poll gate (the gate closes at 15:39) and
                # retried each cycle until it succeeds. Fail-soft.
                try:
                    await _pattern_live_maybe_run_eod_outcomes(
                        live_mod, store, log_dir=log_dir, state=outcome_state
                    )
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    print(f"[PatternsLive] EOD outcomes check failed: {e}")

                if not _pattern_live_poll_allowed():
                    # Outside market hours there is nothing to watch; re-arm
                    # the stall window when polling resumes.
                    watchdog["armed_at"] = None
                    continue

                try:
                    tiers = await asyncio.to_thread(
                        _pattern_live_build_tiers, live_mod, _cp_config
                    )
                except Exception as e:
                    print(f"[PatternsLive] tier rebuild failed ({e}); keeping previous")
                try:
                    active_symbols = await asyncio.to_thread(
                        _pattern_live_active_symbols
                    )
                except Exception:
                    active_symbols = ()

                # --- health: bounded state, lost seed task, dead/stalled WS ---
                # Tier churn must not grow seen_prev_ts/seeded_done over 8h.
                _pattern_live_prune_state(seen_prev_ts, seeded_done, tiers)
                now_mono = _pattern_live_monotonic()
                wd_secs = _pattern_live_watchdog_minutes() * 60.0
                recovered = False
                if seed_task is not None and seed_task.done():
                    exc = None if seed_task.cancelled() else seed_task.exception()
                    if not watchdog["seed_warned"]:
                        print(
                            f"[PatternsLive] seed task exited ({exc!r}); restarting"
                        )
                        watchdog["seed_warned"] = True
                    seeded_done.clear()
                    seed_task = asyncio.create_task(
                        _pattern_live_seed_task(
                            live_mod, store, tiers,
                            seeded_done=seeded_done, get_tiers=_current_tiers,
                            priority=_current_active_symbols,
                        )
                    )
                    recovered = True
                elif seed_task is not None:
                    watchdog["seed_warned"] = False
                ws_idle, ws_tick_at = _pattern_live_ws_health(ws_handle, now_mono)
                if ws_handle is not None and not _pattern_live_ws_running(ws_handle):
                    if not watchdog["ws_warned"]:
                        print(
                            "[PatternsLive] WATCHDOG: live WS not running; "
                            "reconnecting"
                        )
                        watchdog["ws_warned"] = True
                    _pattern_live_stop_ws(ws_handle)
                    ws_handle = _pattern_live_start_ws(tiers, store, hit_sink)
                    if ws_handle is not None:
                        watchdog["ws_warned"] = False
                    _pattern_live_record_health(live_mod, ws_last_tick_at="")
                    recovered = True
                elif ws_idle is not None and ws_idle > wd_secs:
                    # Thread alive but no frame: a stalled socket, not a dead
                    # thread. Restart the connection; warn once per episode
                    # (an episode ends when a frame actually arrives).
                    if not watchdog["ws_warned"]:
                        print(
                            f"[PatternsLive] WATCHDOG: no WS frame for "
                            f"{ws_idle / 60.0:.1f}m; restarting WS"
                        )
                        watchdog["ws_warned"] = True
                        watchdog["ws_warned_tick_at"] = ws_tick_at
                    watchdog["stall_count"] += 1
                    _pattern_live_record_health(
                        live_mod, stall_count=watchdog["stall_count"],
                        ws_last_tick_at=ws_tick_at,
                    )
                    _pattern_live_stop_ws(ws_handle)
                    ws_handle = _pattern_live_start_ws(tiers, store, hit_sink)
                    _pattern_live_record_health(live_mod, ws_last_tick_at="")
                    recovered = True
                elif (
                    ws_tick_at is not None
                    and ws_tick_at != watchdog["ws_warned_tick_at"]
                ):
                    watchdog["ws_warned"] = False  # frames resumed: new episode
                if ws_tick_at is not None:
                    _pattern_live_record_health(live_mod, ws_last_tick_at=ws_tick_at)
                if watchdog["armed_at"] is None:
                    watchdog["armed_at"] = now_mono
                if recovered:
                    # A recovery just ran; give it a full watchdog window
                    # before judging it stalled again.
                    watchdog["armed_at"] = now_mono
                reference = max(
                    t
                    for t in (watchdog["last_success_mono"], watchdog["armed_at"])
                    if t is not None
                )
                if tiers and not recovered and now_mono - reference > wd_secs:
                    if not watchdog["warned"]:
                        print(
                            f"[PatternsLive] WATCHDOG: no successful cycle for "
                            f"{_pattern_live_watchdog_minutes():g}m; forcing WS "
                            f"reconnect + reseed"
                        )
                        watchdog["warned"] = True
                    watchdog["stall_count"] += 1
                    watchdog["armed_at"] = now_mono
                    _pattern_live_record_health(
                        live_mod, success=False, stall_count=watchdog["stall_count"]
                    )
                    _pattern_live_stop_ws(ws_handle)
                    ws_handle = _pattern_live_start_ws(tiers, store, hit_sink)
                    # Rebuild the poll gate from actual ring presence: replace
                    # the (possibly stuck) seed task and re-derive seeded_done.
                    seeded_done.clear()
                    if seed_task is not None:
                        seed_task.cancel()
                        await asyncio.gather(seed_task, return_exceptions=True)
                    seed_task = asyncio.create_task(
                        _pattern_live_seed_task(
                            live_mod, store, tiers,
                            seeded_done=seeded_done, get_tiers=_current_tiers,
                            priority=_current_active_symbols,
                        )
                    )

                if not tiers:
                    print("[PatternsLive] no tier symbols; skipping poll")
                    continue
                try:
                    engine.tiers = tiers
                except Exception:
                    pass
                symbols = _pattern_live_poll_symbols(
                    tiers, seeded_done, active_symbols
                )
                if not symbols:
                    print(
                        f"[PatternsLive] no seeded symbols yet "
                        f"(done={len(seeded_done)}); skipping poll"
                    )
                    continue
                cycle_start = time.monotonic()
                poll_failed = False
                try:
                    stats = await run_pattern_live_poll_once(
                        live_mod, engine, symbols, _pattern_live_fetch_i1(),
                        seen_prev_ts, stop_event=stop_event,
                    )
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    poll_failed = True
                    stats = {}
                    print(f"[PatternsLive] poll cycle failed: {e}")
                # Snapshot before flush clears the buffer; alert only after a
                # completed cycle (finally-flush never alerts -- see
                # _pattern_live_maybe_alert). The flush itself always runs, so
                # hits sunk by a partial/failed cycle cannot pile up.
                alert_hits = list(hit_buffer)
                saved = await _flush_pattern_live_hits(hit_buffer, log_dir=log_dir)
                if poll_failed:
                    dropped = _pattern_live_trim_hit_buffer(hit_buffer)
                    if dropped:
                        print(
                            f"[PatternsLive] dropped {dropped} buffered hits "
                            "(hit buffer cap)"
                        )
                else:
                    _pattern_live_maybe_alert(alert_hits, log_dir)
                duration = time.monotonic() - cycle_start
                if not poll_failed:
                    print(
                        f"[PatternsLive] poll symbols={len(symbols)} "
                        f"appended={stats.get('appended', 0)} "
                        f"detections={stats.get('detections', stats.get('detected', 0))} "
                        f"gaps={stats.get('gaps', 0)} hits_saved={saved} "
                        f"duration={duration:.1f}s"
                    )
                    if duration > 50:
                        print(
                            f"[PatternsLive] WARNING poll cycle took {duration:.1f}s "
                            f"(>50s): the next minute boundary(s) may be missed "
                            f"and dropped (no backfill)"
                        )
                    _pattern_live_record_status(
                        live_mod, {**stats, "duration_s": duration},
                        seeded_done_count=len(seeded_done),
                        total_symbols=len(tiers), pool_workers=pool_workers_status,
                        enabled=True,
                    )
                try:
                    errors = int(stats.get("errors", 0) or 0)
                except (TypeError, ValueError):
                    errors = 1
                if not poll_failed and errors == 0:
                    watchdog["last_success_mono"] = _pattern_live_monotonic()
                    watchdog["armed_at"] = watchdog["last_success_mono"]
                    watchdog["warned"] = False
                    _pattern_live_record_health(
                        live_mod, success=True, stall_count=watchdog["stall_count"]
                    )
            except asyncio.CancelledError:
                break
            except Exception as e:
                print(f"[PatternsLive] poll cycle failed: {e}")
                # No failure-branch sleep: the loop-top minute-aligned sleep
                # paces retries to at most one attempt per minute boundary.
    finally:
        # Shutdown budget split fitting the lifespan's 5s gather budget:
        # stop_event first, then flush <=2s, pool shutdown <=1s, seed
        # cancel+gather the remainder. Best-effort drain of hits buffered
        # since the last completed poll (e.g. sunk by a poll that then
        # raised CancelledError). Shielded + bounded: a save thread stuck
        # past the bound is abandoned detached (it may still finish while
        # the process lives, but nothing waits for it).
        stop_event.set()
        _pattern_live_stop_ws(ws_handle)
        try:
            await asyncio.wait_for(
                asyncio.shield(
                    _flush_pattern_live_hits(hit_buffer, log_dir=log_dir)
                ),
                timeout=2,
            )
        except BaseException as e:
            print(f"[PatternsLive] final hit flush did not complete: {e!r}")
        # Pool workers only compute detections inside poll_i1_once, so by
        # now detections are materialized in hit_buffer/results. Graceful
        # bounded shutdown off-loop: wait (<=1s) for in-flight batches,
        # cancel queued work. The engine may hold a pool rebuilt after a
        # breakage, so shut down its current executor, not the startup one.
        # On timeout the shutdown thread is detached
        # and may finish later (stdlib atexit still joins workers at exit;
        # stop_event above keeps that join short) -- logged, never blocking
        # shutdown further.
        current_pool = getattr(engine, "executor", None)
        if current_pool is not None:
            try:
                await asyncio.wait_for(
                    asyncio.to_thread(
                        current_pool.shutdown, True, cancel_futures=True
                    ),
                    timeout=1,
                )
            except asyncio.TimeoutError:
                print(
                    "[PatternsLive] detect pool shutdown timed out after 1s; "
                    "detached shutdown continues"
                )
            except BaseException as e:
                print(f"[PatternsLive] detect pool shutdown failed: {e!r}")
        if seed_task is not None:
            seed_task.cancel()
            try:
                await asyncio.gather(seed_task, return_exceptions=True)
            except BaseException:
                pass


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
    """Log RSS/threads/fds periodically and run the memory high-water valve.

    An OOM kill leaves nothing in the app log; the last sample before it is the
    only in-process evidence of growth. The valve (api/resource_valve.py) adds
    the bounded response: above RESOURCE_MONITOR_RSS_WARN_MB it logs one
    structured warning and sheds rebuildable caches. Disable logging with
    RESOURCE_LOG_INTERVAL_SEC=0; the valve is off unless its threshold is set.
    """
    import os

    try:
        interval = int(os.environ.get("RESOURCE_LOG_INTERVAL_SEC", "300"))
    except (TypeError, ValueError):
        interval = 300
    if _ci_mode():
        return

    from api.resource_valve import MemoryValve

    valve = MemoryValve.from_env()
    tick = valve.check_interval_sec(interval)
    if tick <= 0:
        return
    next_log = 0.0
    while True:
        try:
            sample = resource_sample()
            now = time.monotonic()
            if interval > 0 and now >= next_log:
                print(
                    f"[resources] rss_mb={sample['rss_mb']} "
                    f"threads={sample['threads']} fds={sample['fds']}"
                )
                next_log = now + interval
            if valve.enabled:
                # Shedding takes cache locks; keep it off the event loop.
                event = await asyncio.to_thread(valve.observe, sample["rss_mb"])
                if event:
                    _server_logger.warning(
                        "memory high-water valve: %s",
                        json.dumps(event, sort_keys=True),
                    )
            await asyncio.sleep(tick)
        except asyncio.CancelledError:
            break
        except Exception:
            await asyncio.sleep(tick)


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
    data = _lazy("fetch_screener_data")(provider, mode, screener, profile_filters)
    data['applied_profile_filters'] = profile_filters

    # 52w_high already enriches touch history inside fetch_52w_high_data
    if screener_id != '52w_high':
        _lazy("_enrich_with_touch_history")(data, screener)

    return _lazy("_sanitize_for_json")(data)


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
    _lazy("persist_screener_disk")(cache_key, data)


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


def _observe_task(label: str, task) -> None:
    """Log an unretrieved exception from a long-running background task."""

    def _done(t):
        if t.cancelled():
            return
        exc = t.exception()
        if exc is not None:
            _server_logger.error(
                "⚠️ Background task %s crashed: %s", label, exc, exc_info=exc
            )

    task.add_done_callback(_done)


def _spawn_task(label: str, factory, *, started: str = "🔄 {label} started", failed: str = "⚠️ {label} failed: {e}"):
    """Create a background task; return None on failure (matches existing fail-soft startup)."""
    try:
        task = asyncio.create_task(factory())
        _observe_task(label, task)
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


def _maybe_prebuild_connections() -> bool:
    try:
        import api.market_connections as _mc

        return _mc._maybe_prebuild_connections()
    except Exception as e:
        print(f"⚠️ Market connections prebuild unavailable: {e}")
        return False


#: Router prefixes whose dependants are worth building at boot: the paths a
#: user hits immediately after startup. Everything else expands lazily on its
#: first request (FastAPI's own behaviour), so rare/admin features no longer
#: delay boot.
_PREBUILD_HOT_PREFIXES = (
    "/api/auth",
    "/api/screener",
    "/api/market",
    "/api/chart-patterns",
    "/api/paper",
    "/api/bots",
    "/api/options",
    "/api/notifier",
    "/api/user-configs",
    "/api/symbols",
    "/api/heatmap",
    "/api/levels",
    "/api/value",
    "/api/agri",
    "/api/reports",
)


def _prebuild_mode() -> str:
    """ROUTE_DEPENDANTS_PREBUILD: ``hot`` (default), ``all`` or ``off``."""
    raw = os.getenv("ROUTE_DEPENDANTS_PREBUILD", "hot").strip().lower()
    return raw if raw in ("hot", "all", "off") else "hot"


def _prebuild_route_dependants(app: FastAPI) -> int:
    """Build included-router dependants at boot rather than on the first request.

    FastAPI 0.143 expands each ``include_router`` wrapper lazily through
    ``effective_candidates()`` on the first matching request; that expansion
    builds every route's Dependant and Pydantic models (~330 ms across this
    app). ``ROUTE_DEPENDANTS_PREBUILD`` selects how much of that runs at boot:
    ``hot`` (default) only the prefixes in :data:`_PREBUILD_HOT_PREFIXES`,
    ``all`` every wrapper, ``off`` none. Returns the number of wrappers
    prebuilt so the lifespan can report it.
    """
    mode = _prebuild_mode()
    if mode == "off":
        return 0
    built = 0
    for route in app.router.routes:
        # `effective_candidates` is a private, version-dependent FastAPI hook on
        # the `_IncludedRouter` wrapper, not on plain APIRoutes. The hasattr
        # guard makes this best-effort: a FastAPI release that builds candidates
        # elsewhere skips the optimisation instead of breaking startup.
        if not hasattr(route, "effective_candidates"):
            continue
        if mode == "hot":
            prefix = getattr(getattr(route, "original_router", None), "prefix", "") or ""
            # A prefixless wrapper cannot be classified cheaply; prebuild it
            # rather than risk moving a hot route onto the first request.
            if prefix and not prefix.startswith(_PREBUILD_HOT_PREFIXES):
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
    _live_patterns_task = None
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
    _abnormal_radar_task = None
    ci = _ci_mode()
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
        print(
            f"⚡ Prebuilt route dependants for {_prebuilt} included router(s) "
            f"(ROUTE_DEPENDANTS_PREBUILD={_prebuild_mode()})"
        )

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
                print("✅ Redis cache connected")
            else:
                print("⚠️ Redis unavailable — caching disabled")
        # Instruments are lazy-loaded on first symbol-search/use (_current_instruments
        # / _load_instruments) to avoid startup I/O and steady-state memory pressure.
        try:
            from api.fyers_refresh import ensure_fyers_access_token_async

            # Refresh may do bounded HTTP; keep it off the event loop.
            await ensure_fyers_access_token_async()
            print("✅ Fyers access token ensured")
        except Exception as e:
            _server_logger.exception("⚠️ Fyers token ensure failed")
        if not ci:
            # The news stack is imported here, at startup, instead of at
            # module import (see _init_news_runtime).
            try:
                _init_news_runtime()
            except Exception:
                _server_logger.exception("⚠️ News module init failed")
            try:
                news_poller = asyncio.create_task(_lazy("news_poller_task")())
                _observe_task("News poller", news_poller)
                print("📰 News poller started")
            except Exception:
                _server_logger.exception("News poller failed")
            _prefetch_task = _spawn_task("News prefetch", _lazy("news_startup_prefetch"), started="📰 News prefetch scheduled")
            prewarm = _spawn_task("Screener pre-warm", screener_prewarm_task, started="🔄 Screener pre-warm started", failed="⚠️ Screener prewarm failed: {e}")

            if os.getenv("RELEASE_SYNC_ENABLED", "1").strip().lower() not in ("0", "false", "no"):
                _release_sync_task = _spawn_task("52W Release Sync", _lazy("release_sync_watcher").release_sync_task, started="📦 52W release sync task started", failed="⚠️ 52W release sync failed: {e}")

            if os.getenv("NOTIFIER_ENABLED", "1").strip().lower() not in ("0", "false", "no"):
                try:
                    from api.notifier.service import notifier_task
                    _notifier_task = _spawn_task("Global notifier", notifier_task, started="🔔 Global notifier task started", failed="⚠️ Global notifier task failed: {e}")
                except Exception as e:
                    _server_logger.exception("⚠️ Global notifier task failed")

            _recovery_task = _spawn_task("Bot auto-recovery", _lazy("bot_auto_recovery_task"), started="🔄 Bot auto-recovery task started", failed="⚠️ Bot auto-recovery task failed: {e}")

            _db_backup_task = _spawn_task("DB backup", db_backup_task, started="💾 DB backup task started", failed="⚠️ DB backup task failed: {e}")

            _patterns_task = _spawn_task("Chart-patterns", chart_patterns_bootstrap_task, started="📐 Chart-patterns background task started", failed="⚠️ Chart-patterns task failed: {e}")

            _live_patterns_task = _spawn_task("Live patterns", pattern_live_task, started="📐 Live patterns background task started", failed="⚠️ Live patterns task failed: {e}")

            _watch_task = _spawn_task("Watch snapshot", watch_snapshot_task, started="👀 Watch snapshot background task started", failed="⚠️ Watch snapshot task failed: {e}")

            from api.screener_api.dashboard import dashboard_prewarm_task
            _dashboard_task = _spawn_task("Screener dashboard prewarm", dashboard_prewarm_task, started="📊 Screener dashboard prewarm task started", failed="⚠️ Screener dashboard prewarm failed: {e}")
            _market_snapshot_task = _spawn_task("Market snapshot prewarm", market_snapshot_prewarm_task, started="📸 Market snapshot prewarm started", failed="⚠️ Market snapshot prewarm failed: {e}")

            if _is_market_hours():
                try:
                    from api.abnormal_radar.scheduler import abnormal_radar_task
                    _abnormal_radar_task = _spawn_task(
                        "Abnormal radar",
                        abnormal_radar_task,
                        started="🚨 Abnormal radar task started",
                        failed="⚠️ Abnormal radar task failed: {e}",
                    )
                except Exception:
                    _server_logger.exception("⚠️ Abnormal radar task failed")

            if _maybe_prebuild_connections():
                print("🔗 Market connections prebuild scheduled")

            try:
                _touch_task = asyncio.create_task(touch_recorder_task())
                _observe_task("52W touch recorder", _touch_task)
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
                        _observe_task("Nifty MD WS", _maybe_task)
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
                    _observe_task("Nifty OI stream", _nifty_oi_task)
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
                _lazy("orderflow_auto_start_task"),
                started="⏰ Order flow auto-start task started",
                failed="⚠️ Order flow auto-start task failed: {e}",
            )

            # --- Fyers access-token refresh (every 5 min) ---
            try:
                from api.fyers_refresh import fyers_refresh_task

                _fyers_refresh_task = asyncio.create_task(fyers_refresh_task())
                _observe_task("Fyers refresh", _fyers_refresh_task)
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
    # Every background task goes through one bounded cancel+await: a bare
    # cancel() schedules cancellation but never lets a task's finally-block
    # flush/close run. ``_live_patterns_task`` in particular flushes buffered
    # hits off-loop in its finally; the bounded wait gives that drain (and any
    # detached save thread) up to the budget to finish. A stuck to_thread
    # worker cannot hang shutdown because the wait is capped.
    await _shutdown_cancel_and_wait(
        prewarm,
        _release_sync_task,
        _notifier_task,
        news_poller,
        _prefetch_task,
        _recovery_task,
        _db_backup_task,
        _patterns_task,
        _live_patterns_task,
        _watch_task,
        _dashboard_task,
        _market_snapshot_task,
        _abnormal_radar_task,
        _nifty_futures_task,
        _sensex_futures_task,
        _options_recorder_task,
        _tick_tape_task,
        _orderflow_auto_task,
        _fyers_refresh_task,
        _resource_task,
        _touch_task,
        _nifty_tape_task,
        _nifty_snapshot_task,
        _chain10s_task,
        _nifty_stream_task,
        _nifty_spot_task,
        _nifty_oi_task,
        _nifty_md_task,
        # Request-spawned screener warms are strongly referenced and can still
        # be awaiting a compute at shutdown; stop them before the DB/Redis
        # teardown below instead of letting the loop close under them.
        *_WARM_TASKS,
    )
    _nifty_md_task = None
    try:
        from api.reports_api.nifty_md import stop_nifty_md_task
        stop_nifty_md_task()
    except Exception:
        pass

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
    # Unconditional: Redis may have connected lazily after startup, and a
    # reload must not inherit the previous cycle's sockets. close_redis() is
    # idempotent and never dials a new connection.
    from cache.redis_client import close_redis
    close_redis()
    # The startup prebuild is a daemon warmup thread with no awaitable handle;
    # give it a bounded join so it cannot keep using the engine after dispose.
    try:
        from api.market_connections import join_prebuild_thread
        if not join_prebuild_thread(1.0):
            print("⚠️ Market connections prebuild still running after 1s; detached")
    except Exception:
        pass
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
    {"name": "Abnormal Radar", "description": "Abnormal market-event scans, persisted event feed and per-symbol playbooks."},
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

app = _LazyRouterFastAPI(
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


def _json_safe_validation_value(value):
    """Recursively convert validation-error payloads into JSON-safe data.

    ``RequestValidationError.errors()`` echoes the offending input and may
    carry arbitrary ``ctx`` objects. Non-finite floats (raw ``Infinity`` /
    ``NaN`` / ``1e999`` in a numeric field) are not JSON-compliant, so
    ``JSONResponse``'s strict encoder raises on them; render them as their
    JSON names instead. Tuples (``loc``) become lists and unknown objects
    fall back to ``str`` so the handler can never fail to serialize.
    """
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        if math.isnan(value):
            return "NaN"
        if math.isinf(value):
            return "Infinity" if value > 0 else "-Infinity"
        return value
    if isinstance(value, dict):
        return {str(key): _json_safe_validation_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [_json_safe_validation_value(item) for item in value]
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    return str(value)


_GENERIC_INTERNAL_ERROR_MESSAGE = (
    "Internal server error. Retry shortly; if it persists, check the server log."
)
_UPSTREAM_TIMEOUT_MESSAGE = "The data provider took too long to respond."
_UPSTREAM_TIMEOUT_HINT = "Retry in a few seconds."
_UPSTOX_CREDENTIAL_MISSING_MESSAGE = (
    "Upstox credential not configured. Set UPSTOX_ANALYTICS_TOKEN in the environment."
)


def _error(
    status: int,
    code: str,
    message: str,
    hint: str | None = None,
    retryable: bool | None = None,
    details=None,
    headers: dict | None = None,
    extra: dict | None = None,
) -> JSONResponse:
    """Build the global error envelope, guaranteed to be JSON-safe.

    Envelope: ``{"detail": {"code", "message", "hint"?, "retryable"?, "details"?}}``
    plus any client-facing context keys passed in ``extra`` (never for 5xx).
    Arbitrary detail objects are coerced to JSON-safe values; if that still
    fails we fall back to a generic body instead of letting the handler crash.
    """
    try:
        payload: dict = {
            "code": str(code) if code else "internal_error",
            "message": str(message) if message else _GENERIC_INTERNAL_ERROR_MESSAGE,
        }
        if hint is not None:
            payload["hint"] = str(hint)
        if retryable is not None:
            payload["retryable"] = bool(retryable)
        if details is not None:
            payload["details"] = _json_safe_validation_value(details)
        for key, value in (extra or {}).items():
            payload.setdefault(key, value)
        content = {"detail": _json_safe_validation_value(payload)}
        # Validate with the strict encoder now: JSONResponse renders lazily,
        # so a bad value would otherwise blow up while sending the response.
        json.dumps(content, allow_nan=False)
    except (TypeError, ValueError, RecursionError):
        content = {
            "detail": {
                "code": "internal_error",
                "message": _GENERIC_INTERNAL_ERROR_MESSAGE,
            }
        }
    return JSONResponse(status_code=int(status), content=content, headers=headers)


def _detail_message(detail) -> str | None:
    """Best human message from a legacy HTTPException detail payload."""
    if isinstance(detail, str):
        return detail if detail.strip() else None
    if isinstance(detail, dict):
        for key in ("message", "detail", "error"):
            value = detail.get(key)
            if isinstance(value, str) and value.strip():
                return value
    return None


def _redact_client_value(value):
    """Scrub credential-shaped strings from a value echoed to clients.

    Clean text is returned byte-for-byte: ``redact_sensitive`` also
    normalizes whitespace, so a string is only rewritten when a credential
    pattern actually matches (multi-line clean details keep their shape).
    """
    if isinstance(value, str):
        try:
            from api.log_redaction import redact_sensitive
        except Exception:  # pragma: no cover - redaction is optional
            return value
        redacted = redact_sensitive(value)
        if redacted == " ".join(value.split()):
            return value
        return redacted
    if isinstance(value, dict):
        return {key: _redact_client_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [_redact_client_value(item) for item in value]
    return value


def _cors_headers_for(request: Request) -> dict:
    """CORS headers for an allowed Origin.

    The catch-all handler is installed on ServerErrorMiddleware, which sits
    outside DynamicCORSMiddleware, so its response would otherwise miss CORS
    and the browser could not read the error body.
    """
    origin = request.headers.get("origin")
    if not origin or not config.is_origin_allowed(origin):
        return {}
    return {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Expose-Headers": CORS_EXPOSE_HEADERS,
        "Vary": "Origin",
    }


def _is_timeout_exception(exc: Exception) -> bool:
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError)):
        return True
    try:
        import httpx
    except Exception:  # pragma: no cover - httpx is a core dependency
        return False
    return isinstance(exc, httpx.TimeoutException)


@app.exception_handler(RequestValidationError)
async def _request_validation_exception_handler(
    request: Request, exc: RequestValidationError
):
    """422 with a stable ``validation_error`` envelope.

    FastAPI's default handler echoes the offending ``input`` (a submitted
    password/token included) plus ``url``/``ctx``. Only the field location and
    the human message survive here; everything is JSON-safe.
    """
    details = []
    for err in exc.errors():
        loc = err.get("loc") or ()
        field = ".".join(str(part) for part in loc) or "<request>"
        message = err.get("msg") or "Invalid value."
        details.append({"field": field, "message": str(message)})
    return _error(
        422,
        "validation_error",
        "Request validation failed. Fix the highlighted fields and retry.",
        details=details,
    )


# Keys the envelope itself consumes; every other dict-detail key is client
# context (``is_trading_day``, ``date``, ``symbol``, …) and is passed through
# on 4xx only.
_ERROR_ENVELOPE_KEYS = frozenset(
    {"code", "message", "msg", "detail", "error", "hint", "retryable", "details"}
)


@app.exception_handler(HTTPException)
async def _structured_http_exception_handler(request: Request, exc: HTTPException):
    """Normalize every HTTPException to one readable envelope.

    Legacy dict details ``{code, detail|message}`` become
    ``{code, message}`` and plain-string details below 500 keep FastAPI's
    ``{"detail": ...}`` body byte-for-byte. Additional dict keys survive as
    context fields on 4xx bodies (clients read e.g. ``detail.is_trading_day``).
    5xx text is never echoed: it can carry internal paths, upstream bodies and
    token-shaped strings, so it is logged server-side and replaced with a
    generic message.
    """
    status = exc.status_code
    detail = exc.detail

    if detail is None:
        return _error(
            status,
            "internal_error" if status >= 500 else "http_error",
            _GENERIC_INTERNAL_ERROR_MESSAGE
            if status >= 500
            else f"Request failed with status {status}.",
            headers=exc.headers,
        )

    if isinstance(detail, dict):
        raw_code = detail.get("code")
        code = (
            raw_code
            if isinstance(raw_code, str) and raw_code.strip()
            else ("internal_error" if status >= 500 else "http_error")
        )
        message = _redact_client_value(_detail_message(detail))
        hint = _redact_client_value(detail.get("hint"))
        retryable = detail.get("retryable")
        details = _redact_client_value(detail.get("details"))
        # Context keys stay available to clients on 4xx; 5xx drops them.
        extra = (
            {
                key: _redact_client_value(value)
                for key, value in detail.items()
                if key not in _ERROR_ENVELOPE_KEYS
            }
            if status < 500
            else None
        )

        if status >= 500:
            _server_logger.error(
                "HTTP %s on %s %s: %r", status, request.method, request.url.path, detail
            )
            if code == "upstox_credential_missing":
                message = message or _UPSTOX_CREDENTIAL_MISSING_MESSAGE
            else:
                # Structured or not, never replay server-side text to clients.
                message = _GENERIC_INTERNAL_ERROR_MESSAGE
                hint = None
                details = None

        if not message:
            message = (
                _GENERIC_INTERNAL_ERROR_MESSAGE
                if status >= 500
                else f"Request failed with status {status}."
            )
        return _error(
            status,
            code,
            message,
            hint=hint,
            retryable=retryable,
            details=details,
            headers=exc.headers,
            extra=extra,
        )

    if isinstance(detail, str):
        if status >= 500:
            if status == 503 and "credential not configured" in detail.lower():
                _server_logger.warning(
                    "upstox credential not configured (structured 503 for %s)",
                    request.url.path,
                )
                return _error(
                    status,
                    "upstox_credential_missing",
                    detail,
                    headers=exc.headers,
                )
            _server_logger.warning(
                "HTTP %s on %s %s: %s", status, request.method, request.url.path, detail
            )
            return _error(
                status,
                "internal_error",
                _GENERIC_INTERNAL_ERROR_MESSAGE,
                headers=exc.headers,
            )
        # Plain string details below 500 keep their existing shape, but
        # credential-shaped values (Bearer tokens, JWTs, cookies) are scrubbed:
        # routes forward upstream exception text here.
        return JSONResponse(
            status_code=status,
            content={"detail": _redact_client_value(detail)},
            headers=exc.headers,
        )

    # Lists/numbers/objects: keep the legacy shape, but JSON-safe.
    try:
        safe_detail = _json_safe_validation_value(detail)
    except (TypeError, ValueError, RecursionError):
        safe_detail = None
    if status >= 500 or safe_detail is None:
        _server_logger.warning(
            "HTTP %s on %s %s: non-string detail %r",
            status,
            request.method,
            request.url.path,
            detail,
        )
        return _error(
            status,
            "internal_error",
            _GENERIC_INTERNAL_ERROR_MESSAGE,
            headers=exc.headers,
        )
    return JSONResponse(
        status_code=status,
        content={"detail": _redact_client_value(safe_detail)},
        headers=exc.headers,
    )


@app.exception_handler(_lazy("TvCookiesUnavailable"))
async def _tv_cookies_unavailable_handler(request: Request, exc: _lazy("TvCookiesUnavailable")):
    """Cold routes that let a missing TradingView config propagate get a clean 503.

    Exception text stays server-side only.
    """
    _server_logger.warning(
        "tradingview cookies unavailable on %s %s: %s", request.method, request.url.path, exc
    )
    return _error(
        503,
        "tradingview_unavailable",
        "TradingView data source is unavailable.",
        hint="Retry shortly; if it persists, reconnect TradingView.",
        retryable=True,
    )


@app.exception_handler(Exception)
async def _unhandled_exception_handler(request: Request, exc: Exception):
    """Catch-all: structured JSON error instead of Starlette's plain-text page.

    Exception text is logged server-side only - it can carry internal paths,
    upstream bodies and token-shaped strings. A database that is unreachable
    or read-only is an availability problem, not a bug: it answers a retryable
    503 instead of a 500. Upstream timeouts get a 504 with a retry hint;
    everything else is a generic 500.
    """
    cors_headers = _cors_headers_for(request)
    try:
        from db.database import is_db_unavailable_error
    except Exception:  # pragma: no cover - db module is a core dependency
        is_db_unavailable_error = lambda _exc: False  # noqa: E731
    if is_db_unavailable_error(exc):
        # One warning line, no traceback: a read-only/unreachable data dir is an
        # operator-visible condition, and every DB request would repeat it.
        _server_logger.warning(
            "database unavailable on %s %s: %s", request.method, request.url.path, exc
        )
        return _error(
            503,
            "database_unavailable",
            "The database is unavailable right now.",
            hint="Retry shortly; if it persists, check the server's data directory.",
            retryable=True,
            headers={**cors_headers, "Retry-After": "5"},
        )
    _server_logger.exception("unhandled error on %s %s", request.method, request.url.path)
    if _is_timeout_exception(exc):
        return _error(
            504,
            "upstream_timeout",
            _UPSTREAM_TIMEOUT_MESSAGE,
            hint=_UPSTREAM_TIMEOUT_HINT,
            retryable=True,
            headers={**cors_headers, "Retry-After": "5"},
        )
    return _error(
        500,
        "internal_error",
        _GENERIC_INTERNAL_ERROR_MESSAGE,
        headers=cors_headers or None,
    )


def _mount_api(module_path: str, router_attr: str, label: str, msg: str | None = None) -> bool:
    """Import and mount a router; fail soft and print like the existing blocks."""
    try:
        import importlib

        module = importlib.import_module(module_path)
        app.include_router(getattr(module, router_attr))
        _startup_banner(msg or f"✅ {label} API loaded")
        return True
    except Exception:
        _server_logger.exception("⚠️ Could not load %s API", label)
        return False


def _include_api(
    module_path: str,
    router_attr: str,
    label: str,
    msg: str | None = None,
    *,
    defer: bool = False,
) -> bool:
    """Mount a router now, or queue the mount for startup/first use.

    Deferred mounts keep the registered route set identical: they run before
    the first ASGI call (lifespan included), from ``app.routes`` and from
    ``app.openapi()`` (see ``_register_deferred_routers``).
    """
    if defer:
        _defer_registration(label, lambda: _mount_api(module_path, router_attr, label, msg))
        return True
    return _mount_api(module_path, router_attr, label, msg)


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
# SizeAwareGZipMiddleware keeps level 5 for bodies under 1 MiB and drops to
# level 1 at or above it: on the 6.4 MB snapshot body level 1 is ~57 ms /
# 1.33 MB vs level 5 ~195 ms / 1.05 MB, and on an 8.6 MB results body
# ~111 ms / 2.40 MB vs ~354 ms / 1.83 MB (min-of-9, same zlib streaming call).
app.add_middleware(
    SizeAwareGZipMiddleware,
    minimum_size=MIN_GZIP_BYTES,
    compresslevel=5,
    exclude_content_types=DEFAULT_EXCLUDED_CONTENT_TYPES,
)

# Added last so it wraps CORS/GZip and measures the full request path. It is a
# pure ASGI middleware, so SSE is observed by TTFB rather than body lifetime.
app.add_middleware(_lazy("SlowAPIMiddleware"))

# Outermost (added last): pure ASGI, it only edits response-start headers, so
# it also covers the CORS preflight short-circuit and SlowAPI 429s without
# touching streamed bodies. Route-set headers always win.
app.add_middleware(SecurityHeadersMiddleware)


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
def get_screeners(user: User = Depends(_lazy("get_current_user"))):
    session = _lazy("SessionLocal")()
    try:
        _seed_user_screeners(session, user.id)

        user_screeners = session.query(_lazy("Screener")).filter(
            _lazy("Screener").user_id == user.id,
            _lazy("Screener").is_active == True
        ).all()

        # Imported here, not at module scope: trending_upside pulls the
        # scanner stack and costs ~0.3 s of eager import time at boot.
        import trending_upside

        builtin_profiles = trending_upside.get_screener_profiles()
        merged_profiles = []

        for profile in builtin_profiles:
            profile_id = profile['id']
            meta = _lazy("PROFILE_META").get(profile_id, {})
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
            if profile_id in ('52w_high', '52w_low'):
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
                meta = _lazy("PROFILE_META").get(s_dict['name'], {})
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
def create_screener(
    screener: ScreenerCreate,
    user: User = Depends(_lazy("get_current_user"))
):
    session = _lazy("SessionLocal")()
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
def update_screener(
    screener_id: int,
    screener: ScreenerUpdate,
    user: User = Depends(_lazy("get_current_user"))
):
    session = _lazy("SessionLocal")()
    try:
        db_screener = session.query(_lazy("Screener")).filter(
            _lazy("Screener").id == screener_id,
            _lazy("Screener").user_id == user.id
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
def delete_screener(
    screener_id: int,
    user: User = Depends(_lazy("get_current_user"))
):
    session = _lazy("SessionLocal")()
    try:
        db_screener = session.query(_lazy("Screener")).filter(
            _lazy("Screener").id == screener_id,
            _lazy("Screener").user_id == user.id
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
    user: User = Depends(_lazy("get_current_user")),
    provider: str = Query(default='upstox'),
    mode: str = Query(default='intraday'),
    screener: str = Query(default='trending'),
    trend: str = Query(default=None),
    direction: str = Query(default=None),
    min_atr_pct: FiniteFloat = None,
    min_rsi: FiniteFloat = None,
    min_score: FiniteFloat = None,
    min_vol_surge: FiniteFloat = None,
    max_52w_gap: FiniteFloat = None,
    max_52w_low_gap: FiniteFloat = None,
    max_rsi: FiniteFloat = None,
    min_stoch_k: FiniteFloat = None,
    min_gap_pct: FiniteFloat = None,
    min_volume_m: FiniteFloat = None,
    min_turnover_cr: FiniteFloat = None,
    min_wick_pct: FiniteFloat = None,
    min_interest_score: FiniteFloat = None,
    min_impact: FiniteFloat = None,
    min_cap_b: FiniteFloat = None,
    min_surge_pct: FiniteFloat = None,
    min_move_pct: FiniteFloat = None,
    max_pe: FiniteFloat = None,
    min_roe: FiniteFloat = None,
    rsi_range_min: FiniteFloat = None,
    rsi_range_max: FiniteFloat = None,
    wick_pct_range_min: FiniteFloat = None,
    wick_pct_range_max: FiniteFloat = None,
    score_range_min: FiniteFloat = None,
    score_range_max: FiniteFloat = None,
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
    if max_52w_low_gap is not None:
        profile_filters['max_52w_low_gap'] = max_52w_low_gap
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

    if cold:
        disk_payload = await asyncio.to_thread(_lazy("load_screener_disk"), cache_key)
        if disk_payload is not None:
            _ensure_screener_warm(cache_key, provider, mode, screener, profile_filters)
            disk_payload['stale'] = True
            disk_payload['disk_cache'] = True
            data, status = disk_payload, "stale"

    if cold and data is None and screener_id == '52w_high':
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
            response = JSONResponse(content=_lazy("_sanitize_for_json")(skeleton))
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


_include_api("api.strategy_performance", "router", "strategy performance", msg="✅ Strategy Performance API loaded at /api/strategy-performance", defer=True)

# ======
# Router includes — existing modules
# ======

_include_api("api.paper_trading", "router", "paper trading", msg="✅ Paper trading API loaded at /api/paper", defer=True)

_include_api("api.paper.live_stream", "router", "paper trading live stream", msg="✅ Paper trading live stream loaded at /api/paper/live/stream", defer=True)

_include_api("api.auth", "router", "auth", msg="✅ Auth API loaded at /api/auth")

try:
    from api.strategies import router as strategies_router
    app.include_router(strategies_router)
    _startup_banner("✅ Strategies API loaded at /api/strategies")
except Exception as e:
    _server_logger.exception("⚠️ Could not load strategies API")

_include_api("api.market_ticker", "router", "market ticker", msg="✅ Market Ticker API loaded at /api/market-ticker", defer=True)

_include_api("api.bots_api", "router", "bots", msg="✅ Bots API loaded at /api/bots")

_include_api("api.brokers", "router", "brokers", msg="✅ Brokers API loaded at /api/brokers", defer=True)

_include_api("api.orderflow.router", "router", "order flow", msg="✅ Order Flow API loaded at /api/orderflow", defer=True)

_include_api("api.sector", "router", "sector", msg="✅ Sector API loaded at /api/sector", defer=True)

_include_api("api.sector_history", "router", "sector", msg="✅ Sector History API loaded at /api/sector/history", defer=True)

_include_api("api.rotation", "router", "rotation", msg="✅ Rotation API loaded at /api/rotation", defer=True)

# import from the SUBMODULE, not the package: `from api.value_scan import router`
# can resolve to the module (or a stale attribute) after other imports have
# touched the package, which silently registers an APIRouter with no routes.
_include_api("api.value_scan.router", "router", "value scan", msg="✅ Value scan API loaded at /api/value", defer=True)
_include_api("api.levels_api.router", "router", "levels", msg="✅ Levels API loaded at /api/levels", defer=True)
_include_api("api.market_screen.router", "router", "market screen", msg="✅ Market Screen API loaded at /api/market")
_include_api("api.market_screen.stream", "router", "market snapshot stream", msg="✅ Market Snapshot Stream API loaded at /api/market/snapshot/stream")
_include_api("api.screener_api.stream", "router", "screener stream", msg="✅ Screener stream API loaded")
_include_api("api.chart_patterns_job_stream", "router", "pattern job stream", msg="✅ Pattern job stream API loaded", defer=True)
_include_api("api.market_connections", "router", "market connections", msg="✅ Market connections API loaded at /api/market/connections", defer=True)

_include_api("api.options", "router", "options", msg="✅ Options API loaded at /api/options", defer=True)

_include_api("api.options_paper", "router", "options paper", msg="✅ Options Paper API loaded at /api/options-paper", defer=True)

_include_api("api.options_underlying", "router", "options underlying", msg="✅ Options underlying API loaded at /api/options/underlying", defer=True)

_include_api("api.options_analytics", "router", "options analytics", msg="✅ Options analytics API loaded at /api/options/analytics", defer=True)

_include_api("api.options_contract_chart", "router", "options contract chart", msg="✅ Options contract chart API loaded at /api/options/contract-chart", defer=True)

_include_api("api.options_screener", "router", "F&O screener", msg="✅ F&O screener API loaded at /api/options/screener", defer=True)

_include_api("api.premium_tracker", "router", "premium tracker", msg="✅ Premium Tracker API loaded at /api/options/premium-tracker", defer=True)

_include_api("api.news_charts", "router", "news charts", msg="✅ News Charts API loaded at /api/news", defer=True)

_include_api("api.holidays", "router", "holidays", msg="✅ Holidays API loaded at /api/holidays", defer=True)

_include_api("api.agri.router", "router", "agri", msg="✅ Agri API loaded at /api/agri", defer=True)

# ======
# Router includes — new modules
# ======

_include_api("api.backtest_routes", "router", "backtest", msg="✅ Backtest API loaded at /api/backtest", defer=True)

_include_api("api.chart", "router", "chart", msg="✅ Chart API loaded at /api/chart")
_include_api("api.chart_depth", "router", "chart depth", msg="✅ Chart depth API loaded at /api/chart/depth")

_include_api("api.chart_patterns", "router", "chart patterns", msg="✅ Chart Patterns API loaded at /api/chart-patterns", defer=True)

_include_api("api.pattern_images", "router", "pattern images", msg="✅ Pattern Images API loaded at /api/chart-patterns/images", defer=True)

_include_api("api.admin_pattern_params", "router", "pattern params", msg="✅ Pattern params API loaded at /api/admin/pattern-params", defer=True)

_include_api("api.heatmap", "router", "heatmap", msg="✅ Heatmap API loaded at /api/heatmap", defer=True)

_include_api("api.symbols", "router", "symbols", msg="✅ Symbols API loaded at /api/symbols")

_include_api("api.symbol_taxonomy", "router", "symbol taxonomy", msg="✅ Symbol taxonomy API loaded at /api/symbols/{symbol}/taxonomy", defer=True)

_include_api("api.news_routes", "router", "news", msg="✅ News API loaded", defer=True)

def _mount_admin_and_notifications() -> None:
    from api.admin_routes import router as admin_router
    app.include_router(admin_router)

    from api.admin_pattern_params import router as pattern_params_router
    app.include_router(pattern_params_router)

    from api.notifications_api import router as notifications_router
    app.include_router(notifications_router)
    _startup_banner("✅ Admin API loaded at /api/admin")


def _mount_notifier() -> None:
    from api.notifier.router import router as notifier_router
    app.include_router(notifier_router)
    _startup_banner("✅ Notifier API loaded at /api/notifications")


_defer_registration("admin", _mount_admin_and_notifications)

_defer_registration("notifier", _mount_notifier)

_include_api("api.replay_api", "router", "replay", msg="✅ Replay API loaded at /api/replay", defer=True)

_include_api("api.user_configs", "router", "user-configs", msg="✅ User configs API loaded at /api/user-configs", defer=True)

_include_api("api.strategy_runner_api", "router", "strategy runner", msg="✅ Strategy Runner API loaded at /api/strategy-runner", defer=True)

_include_api("api.reports_api.breadth", "router", "breadth", msg="✅ Breadth API loaded at /api/reports/breadth", defer=True)

_include_api("api.reports_api.movers", "router", "index movers", msg="✅ Index Movers API loaded at /api/reports/movers", defer=True)

_include_api("api.reports_api.chain10s", "router", "10s chain", msg="✅ 10s chain API loaded at /api/reports/nifty/chain10s", defer=True)

_include_api("api.reports_api.ticks", "router", "tick tape", msg="✅ Tick tape API loaded at /api/reports/nifty/ticks", defer=True)

_include_api("api.reports_api.options_report", "router", "options report", msg="✅ Options report API loaded at /api/reports/options", defer=True)

_include_api("api.reports_api.options_recorder", "router", "options recorder status", msg="✅ Options recorder status API loaded at /api/reports/options/recorder/status", defer=True)

_include_api("api.reports_api.options_history", "router", "options history", msg="✅ Options history API loaded at /api/reports/options/...", defer=True)

_include_api("api.reports_api.options_walls", "router", "options walls", msg="✅ Options walls API loaded at /api/reports/options/{symbol}/walls", defer=True)

_include_api("api.debug_api", "router", "debug", msg="✅ Debug API loaded at /api/debug", defer=True)

_include_api("api.correlation", "router", "correlation", msg="✅ Correlation API loaded at /api/correlation", defer=True)

_include_api("api.poc_nq", "router", "POC NQ", msg="✅ POC NQ API loaded at /api/poc/nq", defer=True)

_include_api("api.screener_api.dashboard", "router", "screener dashboard", msg="✅ Screener Dashboard API loaded at /api/screener/dashboard")

_include_api("api.logo_routes", "router", "logos", msg="✅ Logos API loaded at /api/logos", defer=True)

_include_api("api.reports_api.profitability", "router", "reports profitability", msg="✅ Reports profitability API loaded at /api/reports/profitability", defer=True)

_include_api("api.reports_api.nifty", "router", "Nifty Report", msg="✅ Nifty Report API loaded at /api/reports/nifty", defer=True)

_include_api("api.reports_api.nifty_ws", "router", "Nifty WS", msg="✅ Nifty WS API loaded at /ws/nifty/report + /ws/nifty/bursts", defer=True)

_include_api("api.reports_api.fyers_ws", "router", "Fyers ticks WS", msg="✅ Fyers ticks WS loaded at /ws/fyers/ticks", defer=True)

# --- Home Monitor ---
_include_api("api.catalyst_radar.router", "router", "catalyst radar", msg="✅ Catalyst radar API loaded at /api/catalysts", defer=True)

_include_api("api.abnormal_radar.router", "router", "abnormal radar", msg="✅ Abnormal radar API loaded at /api/abnormal", defer=True)

# --- Signal sections ---
_include_api("api.sections.router", "router", "sections", msg="✅ Sections API loaded at /api/sections", defer=True)

if __name__ == '__main__':
    port = config.PORT
    print(f'🚀 Alphashri FastAPI running on http://localhost:{port}')
    print(f'   API docs: http://localhost:{port}/docs')
    print(f'   Screener API: http://localhost:{port}/api/screener')
    print(f'   Backtest API: http://localhost:{port}/api/backtest/strategies')
    print(f'   Paper Trading API: http://localhost:{port}/api/paper/portfolio')
    uvicorn.run(app, host="0.0.0.0", port=port)
