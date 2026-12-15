"""Candle adapter for the 12 week-42 daily strategies (new_patterns_week42).

Delegation design (verified prototype in
``.agent-artifacts/backtest-verification/week42-proto/``): the week-42
strategies are already pure-pandas functions over frames
(``_DailyBreakoutBase._run_symbol``, ``GapAndGoStrategy._run_symbol``),
so this adapter reconstructs the ``fetch_daily``-shaped DataFrame from
``CandleData`` and delegates to the existing ``_run_symbol`` instead of
reimplementing 12 signal masks + 2 execution walks over arrays. The
only translation surface is reconstruction: OHLCV arrays +
``candles.index`` + IST session dates (``_sess``, built with week-42's
own ``_ist_session_dates`` helper). Trade dicts are returned verbatim
in native week-42 shape -- consumers (``compute_stats``, chart_data)
already speak that shape; do not normalise through
``build_trade_record``.

Port extension: ``StrategyPort.run_on_candles`` returns only trades,
but ``_DailyBreakoutBase.run()`` aggregation also needs the per-symbol
``result`` stats, last-30 ``candles`` payload, and ``n_signals`` /
``n_unfilled`` metadata. ``run_symbol_result`` returns the full native
``_run_symbol`` result dict for that dispatch path; ``run_on_candles``
is the plain port (trades only).

Fresh strategy instance per call: legacy ``run()`` reuses one instance
across symbols, and ``AdxBreakoutStrategy.signal_mask`` mutates
``self._last_adx`` (read later by ``signal_detail``). A fresh instance
per ``run_symbol_result`` call removes any cross-symbol leak of that
detail state (for the no-gate ADX variant the mask never sets it, so
legacy reuse could surface a previous symbol's ADX detail; fresh
instances yield ``{}`` there -- a deliberate, parity-tested choice).

Cycle avoidance: this module resolves strategy classes lazily inside
methods (local import of ``new_patterns_week42``), and
``new_patterns_week42`` imports this module only locally inside
``run()`` -- never at top level. Importing this module registers
adapters for all 12 week-42 ids (idempotent dict assignment in the
shared registry, so re-import/re-registration does not error).

``lookback_min`` gating stays with the caller (``run()`` skips short
frames before dispatch), exactly as legacy; the adapter mirrors
``_run_symbol`` only, so parity against direct ``_run_symbol`` calls
holds even on short frames. Exceptions propagate -- the dispatch
layer owns the legacy per-symbol try/except into ``skipped_stocks``.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from backtest.adapters import register_adapter
from backtest.candle_engine import CandleData

__all__ = [
    "Week42CandleAdapter",
    "WEEK42_STRATEGY_IDS",
    "WEEK42_STRATEGY_CLASSES",
    "candles_to_frame",
]

# strategy_id -> class name in backtest.strategies.new_patterns_week42.
# Keys must stay in lockstep with the week-42 ids in
# backtest.strategies.STRATEGIES (asserted in
# tests/test_week42_candle_parity.py).
WEEK42_STRATEGY_CLASSES: dict[str, str] = {
    "accum_breakout": "AccumBreakoutStrategy",
    "accum_adx_gated": "AccumAdxGatedStrategy",
    "gap_and_go": "GapAndGoStrategy",
    "high52w_vol": "High52WVolStrategy",
    "failed_breakdown": "FailedBreakdownStrategy",
    "ema_stack": "EmaStackBreakoutStrategy",
    "ema_stack_nogate": "EmaStackNoGateStrategy",
    "adx_breakout": "AdxBreakoutStrategy",
    "adx_breakout_nogate": "AdxBreakoutNoGateStrategy",
    "rsi_thrust": "RsiThrustStrategy",
    "base_20d": "Base20dBreakoutStrategy",
    "base_52w": "Base52wProximityStrategy",
}

WEEK42_STRATEGY_IDS: tuple[str, ...] = tuple(WEEK42_STRATEGY_CLASSES)


def candles_to_frame(candles: CandleData) -> pd.DataFrame:
    """Reconstruct the frame ``fetch_daily`` + ``_run_symbol`` expect.

    Columns ``open/high/low/close/volume`` from the arrays, original
    ``candles.index`` (tz-aware UTC), plus ``_sess`` -- Python ``date``
    objects per IST session date, built with week-42's own
    ``_ist_session_dates`` helper (the same code ``fetch_daily`` uses),
    so session-window comparisons and ``str(sess)`` trade fields are
    identical by construction. Row order is candle order (no sort),
    matching ``CandleData.from_frame``'s preserve-order contract.
    """
    from backtest.strategies.new_patterns_week42 import _ist_session_dates

    index = pd.DatetimeIndex(candles.index)
    df = pd.DataFrame(
        {
            "open": np.asarray(candles.open, dtype=np.float64),
            "high": np.asarray(candles.high, dtype=np.float64),
            "low": np.asarray(candles.low, dtype=np.float64),
            "close": np.asarray(candles.close, dtype=np.float64),
            "volume": np.asarray(candles.volume, dtype=np.float64),
        },
        index=index,
    )
    if len(df):
        df["_sess"] = _ist_session_dates(df)
    else:
        df["_sess"] = pd.Series([], dtype=object, index=index)
    return df


def _empty_symbol_result() -> dict:
    """Native ``_run_symbol`` result shape for empty input."""
    return {
        "result": None,
        "trades": [],
        "candles": {"index": [], "close": []},
        "n_signals": 0,
        "n_unfilled": 0,
    }


class Week42CandleAdapter:
    """Parametrized StrategyPort adapter over one week-42 strategy id.

    The strategy class is the parametrization (12 ids differ only in
    ``signal_mask``/``signal_level``/``signal_detail`` hooks plus
    GapAndGo's ``_run_symbol`` override -- polymorphism picks the right
    walk), so one class covers all 12 registered ids.
    """

    def __init__(self, strategy_id: str):
        self.strategy_id = strategy_id

    def _resolve_strategy_cls(self) -> type:
        try:
            class_name = WEEK42_STRATEGY_CLASSES[self.strategy_id]
        except KeyError:
            raise KeyError(
                f"unknown week42 strategy_id {self.strategy_id!r}; "
                f"expected one of {sorted(WEEK42_STRATEGY_CLASSES)}"
            ) from None
        from backtest.strategies import new_patterns_week42

        return getattr(new_patterns_week42, class_name)

    def run_symbol_result(
        self, candles: CandleData, params: dict, symbol: str
    ) -> dict:
        """Full native ``_run_symbol`` result dict for one symbol.

        Documented extension of the ``StrategyPort`` contract, needed
        by ``_DailyBreakoutBase.run()`` aggregation (``result`` stats,
        ``candles`` payload, ``n_signals``, ``n_unfilled`` are
        unrecoverable from trades alone). Fresh strategy instance per
        call -- see module docstring (``_last_adx`` leak avoidance).
        Only ``include_costs`` is read from ``params``, exactly as
        legacy ``run()`` resolves it; unknown keys are ignored.
        """
        if candles is None or len(candles) == 0:
            return _empty_symbol_result()
        include_costs = (
            bool(params.get("include_costs", True))
            if isinstance(params, dict)
            else True
        )
        strategy = self._resolve_strategy_cls()()
        return strategy._run_symbol(
            symbol, candles_to_frame(candles), include_costs=include_costs
        )

    def run_on_candles(
        self, candles: CandleData, params: dict, symbol: str
    ) -> list[dict]:
        """StrategyPort entry point: native week-42 trade dicts verbatim."""
        return self.run_symbol_result(candles, params, symbol)["trades"]


# Register all 12 week-42 ids on import. Dict assignment in the shared
# registry is idempotent, so repeated import/registration is harmless.
for _strategy_id in WEEK42_STRATEGY_IDS:
    register_adapter(_strategy_id, Week42CandleAdapter(_strategy_id))
del _strategy_id
