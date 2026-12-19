"""Trades-validator context resolution for registered strategies.

Soak blocker: ``trendline_fvg`` had a registered candle adapter, but its id
was missing from ``CORE_STRATEGY_IDS``, so ``profile_for_context`` raised
``unknown trades-validator context 'trendline_fvg'`` and every walk-forward
run of that strategy 400'd.
"""

from __future__ import annotations

import importlib

import pytest

from backtest.adapters import (
    CORE_STRATEGY_IDS,
    WEEK42_STRATEGY_IDS,
    profile_for_context,
    registered_ids,
)

pytestmark = pytest.mark.unit

# Adapter registration is an import side effect. These imports make the
# registry representative of a real run: the adapter modules register
# pattern_trade/trendline_fvg/the 12 week42 ids, and the strategy modules
# register the core ids (orb, sr_breakout, ema_cross, smc, 52w_chaser,
# 52w_target).
for _module in (
    "backtest.adapters.pattern_trade",
    "backtest.adapters.trendline_fvg",
    "backtest.adapters.week42",
    "backtest.strategies.orb",
    "backtest.strategies.sr_breakout",
    "backtest.strategies.ema_cross",
    "backtest.strategies.smc",
    "backtest.strategies.week52_chaser",
    "backtest.strategies.week52_target",
):
    importlib.import_module(_module)


def _validator_context(strategy_id: str) -> str:
    """The context walkforward hands to ``validate_trades`` for a strategy id.

    The 52W wrappers register under canonical ``52w_*`` ids while the
    validator profile uses ``week52_*``; walkforward maps them explicitly
    (``_validator_context``), so the same mapping applies here.
    """
    from backtest.walkforward_api import _validator_context as mapped

    return mapped(strategy_id)


def test_every_registered_strategy_id_resolves():
    ids = registered_ids()
    assert ids, "registry is empty: adapter registration imports changed"
    unresolved = []
    for strategy_id in ids:
        try:
            profile_for_context(_validator_context(strategy_id))
        except ValueError as exc:
            unresolved.append(f"{strategy_id}: {exc}")
    assert not unresolved, (
        "registered strategies with no trades-validator profile:\n"
        + "\n".join(unresolved)
    )


def test_all_declared_profile_ids_resolve():
    for strategy_id in sorted(CORE_STRATEGY_IDS):
        assert profile_for_context(strategy_id) == "core"
    for strategy_id in sorted(WEEK42_STRATEGY_IDS):
        assert profile_for_context(strategy_id) == "week42"


def test_trendline_fvg_registered_and_resolves_to_core():
    assert "trendline_fvg" in registered_ids()
    assert profile_for_context("trendline_fvg") == "core"
    assert "trendline_fvg" in CORE_STRATEGY_IDS
    # The trendline/FVG adapter emits the full core trade contract, so it
    # shares the profile of an established core strategy.
    assert profile_for_context("trendline_fvg") == profile_for_context("orb")


def test_unknown_context_still_raises_with_expected_message():
    with pytest.raises(ValueError) as excinfo:
        profile_for_context("not_a_registered_strategy")
    message = str(excinfo.value)
    assert message.startswith(
        "unknown trades-validator context 'not_a_registered_strategy'"
    )
    assert "expected '' or one of" in message
    assert "'core'/'week42'" in message
