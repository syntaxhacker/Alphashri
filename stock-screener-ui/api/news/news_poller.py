import asyncio
import logging
import os
import threading
from datetime import datetime

from config import IST
from typing import Dict

from api.news.news_ws import news_ws_manager, sector_ws_manager
from api.screener import _sanitize_for_json

#: Max articles per poll cycle that cost an HTTP scrape + an LLM call.
#: Bounds per-cycle work so the poller can never starve the HTTP server;
#: skipped items are retried on later cycles (URL dedupe makes that safe).
NEWS_ARTICLE_BUDGET_PER_CYCLE = int(os.getenv("NEWS_FETCH_BUDGET", "12"))
# Scraping is CPU-heavy Python (HTML parse), so `to_thread` buys little: with
# every source gathered at once the GIL contention starves the event loop and
# the API goes unreachable for seconds (seen 2026-10-14). Bound the fan-out.
NEWS_SOURCE_CONCURRENCY = int(os.getenv("NEWS_SOURCE_CONCURRENCY", "2"))
NEWS_FETCH_LIMIT = int(os.getenv("NEWS_FETCH_LIMIT", "20"))
#: Per-item backstops (2026-10-14: unbounded article/LLM calls kept worker
#: threads stuck for minutes — the OpenAI client has no explicit timeout, so
#: asyncio.wait_for alone cannot help: it stops *waiting* but the thread lives
#: on and CPython joins non-daemon threads at interpreter exit, stretching
#: every uvicorn restart gap from seconds to minutes). Overruns are skipped;
#: the item is retried on a later cycle via the URL dedupe.
NEWS_ARTICLE_TIMEOUT_SEC = float(os.getenv("NEWS_ARTICLE_TIMEOUT_SEC", "45"))
NEWS_LLM_TIMEOUT_SEC = float(os.getenv("NEWS_LLM_TIMEOUT_SEC", "180"))

#: Sentinel returned by _run_sync_with_timeout when fn overruns its budget.
_TIMED_OUT = object()


def _run_sync_with_timeout(fn, args, timeout_sec):
    """Run ``fn(*args)`` on a DAEMON thread; return _TIMED_OUT on overrun.

    Daemon threads never block interpreter exit, so an abandoned scrape/LLM
    call cannot delay worker shutdown. Uses only threading (no new asyncio
    APIs) so the timeout works the same under the event loop and in tests.
    Worker exceptions are re-raised; timeouts return the _TIMED_OUT sentinel.
    """
    box: dict = {}

    def _target():
        try:
            box["result"] = fn(*args)
        except Exception as exc:  # noqa: BLE001 — re-raised below
            box["error"] = exc

    worker = threading.Thread(target=_target, daemon=True)
    worker.start()
    worker.join(timeout_sec)
    if worker.is_alive():
        return _TIMED_OUT
    if "error" in box:
        raise box["error"]
    return box.get("result")


_project_root = None
# None = not bootstrapped yet (lazy). Real values are set by _ensure_news_modules().
_news_available = None
_llm_available = False
article_analyzer = None
fetch_news = None
fetch_article_content = None
NEWS_SOURCES = []
_news_modules_initialized = False


def _ensure_news_modules():
    """Import moneycontrol-scraper/news_api lazily on first real use.

    This avoids import-time sys.path mutation, external imports, and stdout noise
    when api.news.news_poller is imported (e.g. app startup/tests that don't use
    the poller). Behavior is unchanged once initialized.
    """
    global _news_modules_initialized, _project_root, _news_available, _llm_available
    global article_analyzer, fetch_news, fetch_article_content, NEWS_SOURCES
    if _news_modules_initialized:
        return
    # Compat: tests/legacy callers may patch module globals directly (e.g.
    # patch.multiple(_news_available=True, ...)) without setting this flag.
    # Respect that explicit configuration instead of overwriting it.
    if _news_available is not None:
        _news_modules_initialized = True
        return
    _news_modules_initialized = True

    log = logging.getLogger("news_poller")
    try:
        import sys
        from pathlib import Path as PathlibPath

        _project_root = PathlibPath(__file__).resolve().parent.parent.parent.parent
        _news_module_path = _project_root / "moneycontrol-scraper"
        if str(_news_module_path) not in sys.path:
            sys.path.insert(0, str(_news_module_path))

        from news_api import (
            NEWS_SOURCES as _NEWS_SOURCES,
            fetch_article_content as _fetch_article_content,
            fetch_news as _fetch_news,
        )

        fetch_news = _fetch_news
        fetch_article_content = _fetch_article_content
        NEWS_SOURCES = _NEWS_SOURCES

        try:
            from llm_analyzer import article_analyzer as _aa

            _llm_available = True
            article_analyzer = _aa
            log.info("LLM Analyzer module loaded")
        except ImportError:
            _llm_available = False
            article_analyzer = None
            log.warning("LLM Analyzer module not available", exc_info=True)

        _news_available = True
        log.info("News API module loaded")
    except ImportError:
        _news_available = False
        _llm_available = False
        article_analyzer = None
        fetch_news = None
        fetch_article_content = None
        NEWS_SOURCES = []
        log.warning("News API module not available", exc_info=True)


def _get_module_vars():
    _ensure_news_modules()
    return _news_available, _llm_available, article_analyzer, fetch_news, fetch_article_content, NEWS_SOURCES


def get_llm_runtime():
    """Return ``(llm_available, analyzer)`` from the initialized news runtime.

    ``api.news_routes`` is a compatibility shim whose globals are never
    refreshed at runtime, so consumers that need the live value (admin LLM
    stats) must ask the poller that owns it instead of importing the shim.
    """
    return _llm_available, article_analyzer


def _init_news_modules():
    return _get_module_vars()


async def sector_poller_task():
    from api.sector import get_sector_performance

    await asyncio.sleep(10)

    while True:
        try:
            for market in ["india", "america"]:
                try:
                    data = await get_sector_performance(market=market)
                    await sector_ws_manager.broadcast({
                        "type": "sector_update",
                        "market": market,
                        "data": _sanitize_for_json(data.model_dump()),
                        "timestamp": datetime.now(IST).isoformat()
                    })
                except Exception as e:
                    logging.getLogger("news_poller").warning("⚠️ Error polling sector data for %s: %s", market, e)

            await asyncio.sleep(60)
        except asyncio.CancelledError:
            break
        except Exception as e:
            logging.getLogger("news_poller").warning("⚠️ Sector poller error: %s", e)
            await asyncio.sleep(10)


def _do_prefetch_sync():
    from services.news_persistence import get_persistence_service

    _news_available, _llm_available, article_analyzer, fetch_news, fetch_article_content, NEWS_SOURCES = _get_module_vars()

    persistence = get_persistence_service()

    stats = persistence.get_article_stats()
    existing_count = stats.get('total_articles', 0)

    if existing_count > 50:
        print(f"📰 DB already has {existing_count} articles, skipping prefetch")
        return

    print(f"📰 Starting prefetch (DB has {existing_count} articles)...")

    source_ids = [s['id'] for s in NEWS_SOURCES] if NEWS_SOURCES and isinstance(NEWS_SOURCES, list) else ['moneycontrol']
    total_saved = 0

    for source_id in source_ids:
        try:
            items = fetch_news(source=source_id, limit=15)
            if not items:
                continue

            for item in items:
                try:
                    url = item.get('sourceUrl', '')
                    headline = item.get('headline', '')

                    if not url or len(headline) < 30:
                        continue

                    if persistence.get_article_by_url(url):
                        continue

                    full_article = fetch_article_content(url)
                    content = full_article.get('description', '')
                    symbols = full_article.get('symbols', [])

                    analysis = None
                    if _llm_available and article_analyzer:
                        try:
                            analysis = article_analyzer.analyze_article(url, headline, content)
                        except Exception as e:
                            logging.getLogger("news_poller").warning("LLM analysis failed for %s: %s", url[:50], e)

                    persistence.save_article(
                        url=url,
                        headline=headline,
                        content=content,
                        source=source_id,
                        source_url=url,
                        symbols=symbols,
                        sentiment=analysis.get('sentiment') if analysis else None,
                        impact_score=analysis.get('impact_score') if analysis else None,
                        analysis=analysis
                    )
                    total_saved += 1

                except Exception:
                    pass

            print(f"📰 Prefetched from {source_id}")

        except Exception as e:
            logging.getLogger("news_poller").warning("⚠️ Prefetch error for %s: %s", source_id, e)

    print(f"📰 Prefetch complete: {total_saved} new articles saved")


async def news_startup_prefetch():
    if _news_available is None:
        _ensure_news_modules()
    if not _news_available:
        print("📰 News not available, skipping prefetch")
        return

    await asyncio.sleep(30)
    loop = asyncio.get_event_loop()
    await loop.run_in_executor(None, _do_prefetch_sync)


async def news_poller_task():
    _news_available, _llm_available, article_analyzer, fetch_news, fetch_article_content, NEWS_SOURCES = _get_module_vars()
    from services.news_persistence import get_persistence_service

    poller_logger = logging.getLogger('news_poller')
    poller_logger.setLevel(logging.INFO)
    if not poller_logger.handlers:
        log_dir = os.path.join(os.path.dirname(__file__), '..', 'logs')
        os.makedirs(log_dir, exist_ok=True)
        fh = logging.FileHandler(os.path.join(log_dir, 'news_poller.log'))
        fh.setFormatter(logging.Formatter('%(asctime)s | %(levelname)s | %(message)s'))
        from api.log_redaction import add_redaction_filter  # lazy: avoids import-time cycle/cost
        add_redaction_filter(fh)
        poller_logger.addHandler(fh)

    persistence = get_persistence_service()
    last_seen_ids: Dict[str, str] = {}
    poller_logger.info("News poller started")

    await asyncio.sleep(5)

    while True:
        try:
            if not _news_available:
                await asyncio.sleep(60)
                continue

            # Score unscored headlines with an OpenRouter FREE model — ONE
            # batched call per cycle (free tier is 20 req/min, 50/day). No key
            # or a scoring outage is a no-op, never a cycle failure.
            try:
                from api.news.news_impact import score_recent_articles

                impact_stats = await asyncio.to_thread(score_recent_articles)
                if impact_stats.get("scored"):
                    poller_logger.info(
                        "🧠 news impact: scored %s (%s market-moving)",
                        impact_stats["scored"], impact_stats["moved"],
                    )
            except Exception as exc:
                poller_logger.debug("news impact skipped: %s", exc)

            source_ids = [s['id'] for s in NEWS_SOURCES] if NEWS_SOURCES and isinstance(NEWS_SOURCES, list) else ['moneycontrol']

            if not hasattr(news_poller_task, '_dead_sources'):
                news_poller_task._dead_sources = set()
            active_sources = [s for s in source_ids if s not in news_poller_task._dead_sources]

            async def _fetch_source(source_id: str) -> tuple:
                try:
                    items = await asyncio.wait_for(
                        asyncio.to_thread(fetch_news, source=source_id,
                                          limit=NEWS_FETCH_LIMIT),
                        timeout=15,
                    )
                    return source_id, items or []
                except asyncio.TimeoutError:
                    return source_id, []
                except Exception as e:
                    poller_logger.warning(f"Error fetching {source_id}: {e}")
                    return source_id, []

            # Fetch in small batches, not all at once: scraping is CPU-heavy
            # Python, so gathering every source simultaneously holds the GIL and
            # starves the event loop (the API was unreachable for seconds at a
            # time on 2026-10-14). Batches keep the loop responsive.
            _batch = max(1, NEWS_SOURCE_CONCURRENCY)
            results: list = []
            for _start in range(0, len(active_sources), _batch):
                results.extend(await asyncio.gather(
                    *[_fetch_source(s) for s in active_sources[_start:_start + _batch]]))

            async def _process_source(source_id: str, items: list, fetch_budget: dict, news_changed: dict):
                key = f"_empty_count_{source_id}"
                if not items:
                    count = getattr(news_poller_task, key, 0) + 1
                    setattr(news_poller_task, key, count)
                    if count >= 3:
                        news_poller_task._dead_sources.add(source_id)
                    poller_logger.warning(f"No items returned from {source_id} (empty count: {count})")
                    return

                setattr(news_poller_task, key, 0)
                news_poller_task._dead_sources.discard(source_id)

                current_top_id = items[0].get('id')
                last_id = last_seen_ids.get(source_id)
                last_seen_ids[source_id] = current_top_id

                if last_id is None:
                    poller_logger.info(f"Initialized tracking for {source_id}, top_id={current_top_id}")

                # Process the WHOLE fetched batch every cycle, not just items
                # above the previous top id. The `last_seen_ids` delta was
                # in-memory only, so any uvicorn --reload wiped it and the
                # poller re-initialised forever without ever saving anything.
                # `persistence.get_article_by_url()` below is the real dedupe,
                # so re-walking the front page is cheap and lossless.
                new_items = list(items)
                if not new_items:
                    return

                poller_logger.info(f"Processing {len(new_items)} items from {source_id}")
                high_impact_items = []
                saved_count = 0
                skipped_count = 0

                for item in new_items:
                    try:
                        headline = item.get('headline', '')
                        url = item.get('sourceUrl', '')
                        if not url or len(headline) < 30:
                            skipped_count += 1
                            continue

                        existing = persistence.get_article_by_url(url)
                        if existing:
                            continue

                        # Expensive: an HTTP scrape plus an LLM call per item.
                        # Stop once this cycle's budget is spent; the item stays
                        # unsaved and is picked up on a later cycle.
                        if fetch_budget["left"] <= 0:
                            continue
                        fetch_budget["left"] -= 1

                        full_article = await asyncio.to_thread(
                            _run_sync_with_timeout, fetch_article_content,
                            (url,), NEWS_ARTICLE_TIMEOUT_SEC)
                        if full_article is _TIMED_OUT:
                            poller_logger.warning(
                                f"Article fetch timed out (>{NEWS_ARTICLE_TIMEOUT_SEC:g}s): {url[:80]}")
                            skipped_count += 1
                            continue
                        content = full_article.get('description', '')
                        symbols = full_article.get('symbols', [])
                        if 'error' in full_article or not content:
                            skipped_count += 1
                            continue

                        published_at = None
                        if full_article.get('publishedAt'):
                            try:
                                published_at = datetime.fromisoformat(full_article['publishedAt'].replace('Z', '+00:00'))
                            except Exception:
                                pass

                        analysis = None
                        if _llm_available and article_analyzer:
                            try:
                                analysis = await asyncio.to_thread(
                                    _run_sync_with_timeout, article_analyzer.analyze_article,
                                    (url, headline, content), NEWS_LLM_TIMEOUT_SEC)
                                if analysis is _TIMED_OUT:
                                    poller_logger.warning(
                                        f"LLM analysis timed out (>{NEWS_LLM_TIMEOUT_SEC:g}s): {url[:80]}")
                                    analysis = None
                                elif analysis.get('impact_score', 0) >= 8:
                                    high_impact_items.append(item)
                            except Exception as llm_err:
                                poller_logger.error(f"LLM analysis failed: {llm_err}")

                        try:
                            await asyncio.to_thread(
                                persistence.save_article, url=url, headline=headline,
                                content=content, source=source_id, source_url=url,
                                published_at=published_at, symbols=symbols,
                                sentiment=analysis.get('sentiment') if analysis else None,
                                impact_score=analysis.get('impact_score') if analysis else None,
                                analysis=analysis,
                            )
                            saved_count += 1
                            # Defer to a single global flush at the end of the
                            # cycle: invalidate_news_cache() drops every news:*
                            # key, so one call covers all saves — N calls per
                            # cycle just repeat the same SCAN/DEL fan-out.
                            news_changed["value"] = True
                        except Exception as save_err:
                            poller_logger.error(f"Failed to save article: {save_err}")
                    except Exception as e:
                        poller_logger.error(f"Processing failed: {e}")

                if saved_count or skipped_count:
                    poller_logger.info(f"Source {source_id}: saved={saved_count}, skipped={skipped_count}")
                await news_ws_manager.broadcast({"type": "new_items", "source": source_id, "items": new_items})
                if high_impact_items:
                    await news_ws_manager.broadcast({"type": "high_impact_alert", "source": source_id, "items": high_impact_items})

                last_seen_ids[source_id] = current_top_id

            # Process all sources (fetched in parallel above, processed here).
            # Each NEW item costs an HTTP scrape + an LLM call, so the work per
            # cycle is BUDGETED — processing an unbounded batch (up to ~240
            # items) saturated the process and starved the HTTP server, making
            # /api/health time out. Anything skipped stays unsaved and is
            # retried next cycle, and the URL dedupe below makes that safe.
            fetch_budget = {"left": NEWS_ARTICLE_BUDGET_PER_CYCLE}
            news_changed = {"value": False}
            for source_id, items in results:
                await _process_source(source_id, items, fetch_budget, news_changed)

            # One global flush per cycle when anything was saved. The cache
            # invalidation is pattern-wide (not per article), so its end state
            # is identical to the former per-save calls without the repeated
            # Redis SCAN/DEL work (up to 12 saves × 8 patterns per cycle).
            if news_changed["value"]:
                try:
                    from cache.redis_client import invalidate_news_cache
                    invalidate_news_cache()
                except Exception as exc:
                    poller_logger.warning("News cache invalidation failed: %s", exc)

        except asyncio.CancelledError:
            poller_logger.info("News poller cancelled")
            break
        except Exception as e:
            poller_logger.error(f"Poller loop error: {e}")

        await asyncio.sleep(60)
