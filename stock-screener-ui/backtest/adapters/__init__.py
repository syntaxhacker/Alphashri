"""Opt-in candle-adapter registry for backtest strategies.

Adapters are opt-in per strategy: a strategy only runs on the fast
array-based candle engine once an adapter is registered for its id.
The default engine is the candle path (explicit ``BACKTEST_ENGINE=sim``
remains the legacy fallback), and ``get_adapter`` performs no engine gating.

This module imports no strategy modules and no external trading
engine, so it cannot create import cycles with the strategy lanes that
register into it.

Params contract: the ``params`` dict handed to ``run_on_candles`` is the
RESOLVED dict built by the wrapper's ``run_single`` — aliases are already
resolved per strategy there (e.g. orb canonical ``take_profit_pct`` over
legacy ``tp_pct``, ``cooldown_minutes`` converted to ``cooldown_bars``).
Direct port callers bypassing ``run_single`` must resolve per strategy
themselves; adapters only re-apply their own ``params.get(default)``
fallbacks. ``include_costs`` and ``timeframe`` are wrapper/fetch-side
keys and are generally NOT forwarded to core adapters (week42 is the
exception: it forwards ``include_costs`` as its only param). Adapter
defaults duplicate the wrapper ``get_params()`` defaults, so a direct
caller's effective defaults are only as aligned as those literals.
"""

import math
import numbers
import os
from datetime import datetime
from typing import Protocol, runtime_checkable

__all__ = [
    "StrategyPort",
    "_REGISTRY",
    "register_adapter",
    "get_adapter",
    "registered_ids",
    "get_engine_name",
]


@runtime_checkable
class StrategyPort(Protocol):
    """Adapter contract: run one strategy over candle arrays."""

    def run_on_candles(self, candles, params: dict, symbol: str) -> list[dict]:
        ...


_REGISTRY: dict[str, StrategyPort] = {}

_ALLOWED_ENGINES = ("candle", "sim", "nautilus")


def register_adapter(strategy_id: str, adapter) -> None:
    """Register ``adapter`` for ``strategy_id``.

    Raises TypeError if the adapter has no callable ``run_on_candles``.
    """
    if not callable(getattr(adapter, "run_on_candles", None)):
        raise TypeError(
            f"adapter for strategy {strategy_id!r} must provide a callable "
            "run_on_candles(candles, params, symbol) method"
        )
    _REGISTRY[strategy_id] = adapter


def get_adapter(strategy_id: str) -> StrategyPort | None:
    """Return the adapter registered for ``strategy_id``, else None."""
    return _REGISTRY.get(strategy_id)


def registered_ids() -> list[str]:
    """Sorted strategy ids with a registered candle adapter."""
    return sorted(_REGISTRY)


def get_engine_name() -> str:
    """Current BACKTEST_ENGINE value, read dynamically on every call.

    Re-validates on every call because the env can change after import
    (tests toggle it mid-process). At process start the import-time guard
    in backtest/strategies/__init__.py fires first and raises RuntimeError;
    this layer raises ValueError, with the identical message template.
    """
    engine = os.environ.get("BACKTEST_ENGINE", "candle")
    if engine not in _ALLOWED_ENGINES:
        raise ValueError(
            "BACKTEST_ENGINE must be 'nautilus' or 'sim' or 'candle', "
            f"got {engine!r}"
        )
    return engine


