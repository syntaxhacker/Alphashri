"""RSS high-water safety valve for the API process.

``api_server_fastapi.resource_monitor_task`` already samples RSS from
``/proc/self/status``; that is a post-mortem trail, not a mitigation. This
module adds the bounded response: when process RSS crosses
``RESOURCE_MONITOR_RSS_WARN_MB`` the valve emits **one** structured warning
naming the biggest reclaimable caches and drops them. It never kills the
process and never drops live state -- job registries, in-flight work,
auth/session data and the instrument index are untouched. Every target is a
rebuild-on-miss cache, so shedding costs recompute time at worst.

The valve latches: after acting it stays quiet until RSS falls back below the
threshold, and a cooldown guards against flapping around the line. Knobs (the
valve is off unless a threshold is set):

  RESOURCE_MONITOR_RSS_WARN_MB            high-water threshold in MB (0 = off)
  RESOURCE_MONITOR_RSS_WARN_COOLDOWN_SEC  minimum seconds between actions
  RESOURCE_MONITOR_RSS_INTERVAL_SEC       RSS check cadence while enabled
"""

from __future__ import annotations

import os
import time
from dataclasses import dataclass
from typing import Any, Callable, Optional

WARN_MB_ENV = "RESOURCE_MONITOR_RSS_WARN_MB"
COOLDOWN_SEC_ENV = "RESOURCE_MONITOR_RSS_WARN_COOLDOWN_SEC"
CHECK_INTERVAL_SEC_ENV = "RESOURCE_MONITOR_RSS_INTERVAL_SEC"

DEFAULT_WARN_MB = 0.0
DEFAULT_COOLDOWN_SEC = 300.0
DEFAULT_CHECK_INTERVAL_SEC = 30.0


def _env_number(name: str, default: float) -> float:
    raw = os.environ.get(name)
    if raw is None or not str(raw).strip():
        return default
    try:
        return float(raw)
    except (TypeError, ValueError):
        return default


def _as_int(value: Any) -> Optional[int]:
    if value is None:
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


@dataclass(frozen=True)
class ShedTarget:
    """One reclaimable in-memory cache.

    ``clear`` must only drop rebuildable cache entries -- never live rows,
    registries or in-flight state. ``stats`` returns ``{"entries": int,
    "bytes": int}`` (either key optional); bytes are only reported where the
    cache tracks them, so the warning never pretends to know a size it does
    not.
    """

    name: str
    clear: Callable[[], None]
    stats: Optional[Callable[[], dict]] = None


def _tv_frames() -> ShedTarget:
    from api.tv import cache

    return ShedTarget("tv_frames", cache.clear, cache.cache_stats)


def _dashboard_payloads() -> ShedTarget:
    from api.screener_api import dashboard

    return ShedTarget("dashboard_payloads", dashboard.clear_cache, dashboard.cache_stats)


def _chart_patterns_read() -> ShedTarget:
    from api import chart_patterns as cp

    def stats() -> dict:
        read = (
            cp._summary_cache,
            cp._matrix_cache,
            cp._results_cache,
            cp._lookup_cache,
            cp._catalog_cache,
        )
        return {"entries": sum(len(cache) for cache in read)}

    return ShedTarget("chart_patterns_read", cp._clear_read_caches, stats)


def _chart_patterns_extras() -> ShedTarget:
    from api import chart_patterns as cp

    return ShedTarget(
        "chart_patterns_extras",
        cp._clear_extras_cache,
        lambda: {"entries": len(cp._extras_cache)},
    )


def _chart_patterns_hits() -> ShedTarget:
    from api import chart_patterns as cp

    return ShedTarget(
        "chart_patterns_hits",
        cp._clear_pattern_hit_cache,
        lambda: {"entries": len(cp._pattern_hit_cache)},
    )


def _market_screen_bodies() -> ShedTarget:
    from api.market_screen import router as market_screen

    return ShedTarget(
        "market_screen_bodies",
        market_screen._reset_encoded_cache,
        lambda: {"entries": len(market_screen._encoded_cache)},
    )


def _symbol_search() -> ShedTarget:
    from api import symbols

    return ShedTarget(
        "symbol_search",
        symbols.clear_tv_search_cache,
        lambda: {"entries": len(symbols._tv_search_cache)},
    )


def _replay_pricing() -> ShedTarget:
    from api.options_paper import service

    return ShedTarget(
        "replay_pricing",
        service._clear_replay_cache,
        lambda: {"entries": len(service._REPLAY_CACHE)},
    )


def _backtest_charts() -> ShedTarget:
    from api import backtest_routes

    return ShedTarget(
        "backtest_charts",
        backtest_routes._clear_chart_caches,
        backtest_routes._chart_cache_stats,
    )


def _options_walls_epochs() -> ShedTarget:
    from api.reports_api import options_walls

    return ShedTarget(
        "options_walls_epochs",
        options_walls._epoch_str.cache_clear,
        lambda: {"entries": options_walls._epoch_str.cache_info().currsize},
    )


#: Registry of every cache the valve may shed. Each factory imports its module
#: lazily, so constructing the valve costs nothing.
_TARGET_FACTORIES: tuple[Callable[[], ShedTarget], ...] = (
    _tv_frames,
    _dashboard_payloads,
    _chart_patterns_read,
    _chart_patterns_extras,
    _chart_patterns_hits,
    _market_screen_bodies,
    _symbol_search,
    _replay_pricing,
    _backtest_charts,
    _options_walls_epochs,
)


def default_targets() -> list[ShedTarget]:
    """Every reclaimable cache the valve may drop.

    A module that is unavailable is skipped: the valve must still work when
    one optional subsystem failed to import.
    """
    targets = []
    for factory in _TARGET_FACTORIES:
        try:
            targets.append(factory())
        except Exception:
            continue
    return targets


def _target_stats(target: ShedTarget) -> tuple[Optional[int], Optional[int]]:
    if target.stats is None:
        return None, None
    try:
        raw = target.stats() or {}
    except Exception:
        return None, None
    return _as_int(raw.get("entries")), _as_int(raw.get("bytes"))


def _is_consumer(item: dict) -> bool:
    entries, nbytes = item.get("entries"), item.get("bytes")
    if nbytes:
        return True
    if entries is None:
        return True
    return entries > 0


def _consumer_order(item: dict) -> tuple:
    """Biggest first: known bytes, then entries, then a stable name."""
    return (-(item.get("bytes") or 0), -(item.get("entries") or 0), item["name"])


def inventory(targets: Optional[list[ShedTarget]] = None) -> list[dict]:
    """Current entries/bytes per reclaimable cache, biggest first (read-only)."""
    targets = default_targets() if targets is None else targets
    items = []
    for target in targets:
        entries, nbytes = _target_stats(target)
        items.append({"name": target.name, "entries": entries, "bytes": nbytes})
    items.sort(key=_consumer_order)
    return items


def _tracemalloc_top(limit: int = 5) -> Optional[list[dict]]:
    """Top allocation sites -- only when tracemalloc is already tracing.

    Starting it here would itself cost memory and would have no history to
    attribute, so the valve only reports a breakdown an operator enabled at
    startup.
    """
    try:
        import tracemalloc

        if not tracemalloc.is_tracing():
            return None
        stats = tracemalloc.take_snapshot().statistics("lineno")[:limit]
    except Exception:
        return None
    return [
        {
            "file": str(stat.traceback[0].filename),
            "line": int(stat.traceback[0].lineno),
            "size_mb": round(stat.size / (1024 * 1024), 1),
            "count": int(stat.count),
        }
        for stat in stats
    ]


class MemoryValve:
    """Latched high-water valve: warn once, shed once, re-arm on recovery."""

    def __init__(
        self,
        warn_mb: float,
        *,
        cooldown_sec: float = DEFAULT_COOLDOWN_SEC,
        targets: tuple[ShedTarget, ...] | list[ShedTarget] = (),
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.warn_mb = max(0.0, float(warn_mb))
        self.cooldown_sec = max(0.0, float(cooldown_sec))
        self._targets = tuple(targets)
        self._clock = clock
        self._armed = True
        self._last_action = float("-inf")

    @property
    def enabled(self) -> bool:
        return self.warn_mb > 0

    @classmethod
    def from_env(cls, targets=None, clock: Callable[[], float] = time.monotonic) -> "MemoryValve":
        warn_mb = _env_number(WARN_MB_ENV, DEFAULT_WARN_MB)
        if targets is None:
            # Resolve the registry only when armed: a disabled valve must not
            # import every optional subsystem at startup.
            targets = default_targets() if warn_mb > 0 else []
        return cls(
            warn_mb,
            cooldown_sec=_env_number(COOLDOWN_SEC_ENV, DEFAULT_COOLDOWN_SEC),
            targets=targets,
            clock=clock,
        )

    def check_interval_sec(self, log_interval_sec: float) -> float:
        """Sampling cadence for the monitor loop: the shortest enabled one."""
        cadences = []
        if self.enabled:
            configured = _env_number(CHECK_INTERVAL_SEC_ENV, DEFAULT_CHECK_INTERVAL_SEC)
            cadences.append(configured if configured > 0 else DEFAULT_CHECK_INTERVAL_SEC)
        if log_interval_sec > 0:
            cadences.append(float(log_interval_sec))
        if not cadences:
            return 0.0
        return max(1.0, min(cadences))

    def observe(self, rss_mb: float) -> Optional[dict]:
        """Feed one RSS sample; return the warning payload when the valve acted."""
        if not self.enabled:
            return None
        rss = float(rss_mb)
        if rss < self.warn_mb:
            self._armed = True
            return None
        now = self._clock()
        if not self._armed or now - self._last_action < self.cooldown_sec:
            return None
        self._armed = False
        self._last_action = now
        return self._act(rss)

    def _act(self, rss_mb: float) -> dict:
        inventory_items = []
        for target in self._targets:
            entries, nbytes = _target_stats(target)
            inventory_items.append(
                {"name": target.name, "entries": entries, "bytes": nbytes}
            )
        inventory_items.sort(key=_consumer_order)
        by_name = {item["name"]: item for item in inventory_items}

        shed: dict[str, dict] = {}
        errors: dict[str, str] = {}
        for target in self._targets:
            item = by_name[target.name]
            if item["entries"] == 0:
                continue
            try:
                target.clear()
            except Exception as exc:  # one broken hook must not stop the rest
                errors[target.name] = f"{type(exc).__name__}: {exc}"
                continue
            shed[target.name] = {"entries": item["entries"], "bytes": item["bytes"]}

        payload = {
            "event": "memory_high_water",
            "rss_mb": round(float(rss_mb), 1),
            "threshold_mb": self.warn_mb,
            "caches": [item for item in inventory_items if _is_consumer(item)],
            "shed": shed,
            "errors": errors,
        }
        top = _tracemalloc_top()
        if top:
            payload["tracemalloc_top"] = top
        return payload
