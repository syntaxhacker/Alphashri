"""Week-42 per-signal detail regressions.

Covers the Week-42 audit defects where ``signal_detail`` reported shared
(not per-signal) state:

* ADX variants: one ``_last_adx`` slot was overwritten for every signal
  during mask evaluation, so every trade got the last signal's ADX/DI
  (and a reused strategy instance could leak it across symbols).
* ``high52w_vol``: ``volx`` divided by ``_vol20`` (mean *including* the
  signal bar) while the entry mask used the prior 20-day mean.

Helpers take the week-42 module explicitly so the same assertions can be
driven against the pre-fix copy during failing-first proof.
"""

from __future__ import annotations

import os
from unittest.mock import patch

import numpy as np
import pandas as pd
import pytest

pytestmark = pytest.mark.unit


def _sessions(n: int) -> pd.DatetimeIndex:
    days = pd.bdate_range(end="2026-10-09", periods=n)
    return pd.DatetimeIndex(
        [pd.Timestamp(d.date(), tz="Asia/Kolkata").tz_convert("UTC") for d in days]
    )


def _frame(module, close, open_, high, low, volume) -> pd.DataFrame:
    df = pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": volume},
        index=_sessions(len(close)),
    )
    df["_sess"] = module._ist_session_dates(df)
    return df.sort_index()


def _adx_frame(module) -> pd.DataFrame:
    """80 bars: noisy range then an accelerating uptrend in signal week.

    Yields five ADX-gated signals with monotonically different ADX values
    and at least two trades from ``_run_symbol``.
    """
    n = 80
    rng = np.random.default_rng(3)
    close = np.empty(n)
    close[0] = 100.0
    for i in range(1, n):
        if i < 65:
            r = rng.normal(0.0, 0.004)
        elif i == 65:
            r = 0.02
        else:
            r = 0.010 + rng.normal(0.0, 0.001)
        close[i] = close[i - 1] * (1.0 + r)
    open_ = close * 0.998
    high = np.maximum(open_, close) * 1.004
    low = np.minimum(open_, close) * 0.996
    volume = np.full(n, 1_000_000.0)
    return _frame(module, close, open_, high, low, volume)


def _high52w_frame(module) -> pd.DataFrame:
    """300 bars: long rise to a 252d high, flat just below it, signal-week
    volume 3x so every signal-week bar passes the 2x volume mask."""
    n = 300
    close = np.empty(n)
    for i in range(n):
        close[i] = 100.0 + i * (100.0 / 259) if i <= 259 else 199.6
    open_ = close * 0.999
    high = np.maximum(open_, close) * 1.001
    low = np.minimum(open_, close) * 0.999
    volume = np.full(n, 1_000_000.0)
    volume[-5:] = 3_000_000.0
    return _frame(module, close, open_, high, low, volume)


def assert_adx_detail_per_trade(module) -> None:
    df = module._add_indicators(_adx_frame(module))
    strategy = module.AdxBreakoutStrategy()
    trades = strategy._run_symbol("TEST", df)["trades"]

    assert len(trades) >= 2, f"expected >=2 trades, got {len(trades)}"
    adx_values = [t["detail"]["adx"] for t in trades]
    assert len(set(adx_values)) > 1, (
        "every trade got the same ADX detail: signal_detail is reading "
        f"shared state instead of the signal bar ({adx_values})"
    )

    idx_by_date = {str(s): i for i, s in enumerate(df["_sess"])}
    for trade in trades:
        i = idx_by_date[trade["signal_date"]]
        expected = module._adx_latest(
            df["high"].iloc[: i + 1], df["low"].iloc[: i + 1],
            df["close"].iloc[: i + 1],
        )
        assert trade["detail"]["adx"] == pytest.approx(expected["adx"])
        assert trade["detail"]["di_plus"] == pytest.approx(expected["di_plus"])
        assert trade["detail"]["di_minus"] == pytest.approx(expected["di_minus"])


def assert_nogate_detail_ignores_stale_state(module) -> None:
    df = module._add_indicators(_adx_frame(module))
    strategy = module.AdxBreakoutNoGateStrategy()
    # Simulate leftover state on an instance reused from another symbol.
    strategy._last_adx = {"adx": 999.0, "di_plus": 999.0, "di_minus": 0.0}
    trades = strategy._run_symbol("TEST", df)["trades"]

    assert trades
    for trade in trades:
        assert trade["detail"]["adx"] != 999.0, (
            "no-gate detail surfaced _last_adx from a previous symbol"
        )


def assert_high52w_volx_uses_prior_mean(module) -> None:
    df = module._add_indicators(_high52w_frame(module))
    strategy = module.High52WVolStrategy()
    mask = strategy.signal_mask(df)
    sig = [
        i for i, m in enumerate(mask)
        if bool(m) and module.SIG_START <= df["_sess"].iloc[i] <= module.SIG_END
    ]

    assert sig
    for i in sig:
        vmean = float(df["volume"].iloc[i - 20:i].mean())
        detail = strategy.signal_detail(df, i)
        expected = round(float(df["volume"].iloc[i]) / vmean, 2)
        assert detail["volx"] == pytest.approx(expected), (
            f"signal {i}: volx {detail['volx']} != prior-20d mean ratio "
            f"{expected} (mask mean excludes the signal bar)"
        )


def assert_run_uses_fresh_instance_per_symbol(module) -> None:
    df = _adx_frame(module)
    # Hold the instances: without a reference CPython may reuse the freed
    # address and make distinct instances share an id().
    seen: list = []

    def recorder(self, sym, frame, include_costs=True):
        seen.append(self)
        return {
            "result": None, "trades": [],
            "candles": {"index": [], "close": []},
            "n_signals": 0, "n_unfilled": 0,
        }

    strategy = module.AdxBreakoutStrategy()
    with patch.dict(os.environ, {"BACKTEST_ENGINE": "candle"}), \
            patch.object(module, "fetch_daily", side_effect=lambda s: df.copy()), \
            patch.object(module.AdxBreakoutStrategy, "_run_symbol", recorder):
        strategy.run(["AAA", "BBB"], days=len(df), params={})

    assert len(seen) == 2
    assert len({id(s) for s in seen}) == 2, (
        "run() reused one strategy instance across symbols"
    )
    assert all(s is not strategy for s in seen)


def test_adx_breakout_detail_is_per_trade() -> None:
    from backtest.strategies import new_patterns_week42 as w42

    assert_adx_detail_per_trade(w42)


def test_adx_nogate_detail_ignores_stale_state() -> None:
    from backtest.strategies import new_patterns_week42 as w42

    assert_nogate_detail_ignores_stale_state(w42)


def test_high52w_volx_matches_entry_mask_mean() -> None:
    from backtest.strategies import new_patterns_week42 as w42

    assert_high52w_volx_uses_prior_mean(w42)


def test_legacy_run_uses_fresh_instance_per_symbol() -> None:
    from backtest.strategies import new_patterns_week42 as w42

    assert_run_uses_fresh_instance_per_symbol(w42)
