"""Per-symbol backtest results must agree with the canonical stats.

``backtest/stats.py`` is the single source of truth: every trade counts (a
breakeven is neither a win nor a loss but is still a trade), and wins/losses
are classified on the net recomputed under ``include_costs`` -- never on a
stored ``net_pnl`` that may have been booked under the other cost setting.

The strategy-local aggregators in orb/sr_breakout/smc used to re-derive these
by hand (``wins + losses`` as the trade count, stored net for the split), so a
breakeven trade vanished and ``include_costs=False`` still classified by the
cost-inclusive net. This pins their per-symbol payload to ``compute_stats``.
"""

import importlib
from datetime import datetime, timedelta, timezone

import pandas as pd
import pytest

from backtest.candle_engine import build_trade_record

pytestmark = pytest.mark.unit

IST = timezone(timedelta(hours=5, minutes=30))
SESSION = datetime(2026, 1, 5, 9, 15, tzinfo=IST)

# One row per case: (module, params). swing_lookback keeps SMC's session gate
# satisfied by the 10-bar frame below.
CASES = [
    ("orb", "backtest.strategies.orb", {}),
    ("sr_breakout", "backtest.strategies.sr_breakout", {}),
    ("smc", "backtest.strategies.smc", {"swing_lookback": 5}),
]


def _frame(bars=10):
    index = pd.date_range(SESSION, periods=bars, freq="5min")
    return pd.DataFrame(
        {
            "open": [100.0 + i for i in range(bars)],
            "high": [101.0 + i for i in range(bars)],
            "low": [99.0 + i for i in range(bars)],
            "close": [100.5 + i for i in range(bars)],
            "volume": [1000] * bars,
        },
        index=index,
    )


def _trade(gross, costs, minute):
    """A valid core trade row with exact gross/costs (net = gross - costs)."""
    entry = SESSION + timedelta(minutes=minute)
    row = build_trade_record(
        100.0, 100.0 + gross / 10.0, entry, entry + timedelta(minutes=1),
        10, "LONG", "TP",
    )
    row["gross_pnl"] = gross
    row["trading_costs"] = costs
    row["net_pnl"] = gross - costs
    return row


# win +90, breakeven 0, loss -60 under costs; +100, +5, -50 without.
TRADES = [_trade(100.0, 10.0, 0), _trade(5.0, 5.0, 5), _trade(-50.0, 10.0, 10)]


class _FakeAdapter:
    def run_on_candles(self, *args, **kwargs):
        return [dict(t) for t in TRADES]


class _FakeClient:
    def fetch_historical_data_v3(self, **kwargs):
        return _frame()

    def fetch_intraday_data_v3(self, **kwargs):
        return None


@pytest.fixture()
def wired(monkeypatch):
    monkeypatch.setattr(
        "backtest.utils.get_upstox_client_from_db", lambda quiet=True: (_FakeClient(), None)
    )
    monkeypatch.setattr(
        "backtest.utils.get_upstox_client_with_token",
        lambda token, quiet=True: (_FakeClient(), None),
    )

    def wire(module_name):
        module = importlib.import_module(module_name)
        monkeypatch.setattr(module, "get_adapter", lambda _adapter_id: _FakeAdapter())
        return module

    return wire


@pytest.mark.parametrize("strategy_id,module_name,extra_params", CASES, ids=[c[0] for c in CASES])
class TestPerSymbolStatsMatchCanonical:
    def test_include_costs_counts_every_trade(
        self, wired, strategy_id, module_name, extra_params
    ):
        module = wired(module_name)
        params = {"include_costs": True, **extra_params}
        out = module.run_single_stock_backtest(("TESTSYM", params, 10))
        result = out["result"]
        # 1 win (+90), 1 loss (-60), 1 breakeven (5 - 5).
        assert (result["trades"], result["wins"], result["losses"]) == (3, 1, 1)
        assert result["net_pnl"] == 30.0

    def test_gross_mode_classifies_on_gross(
        self, wired, strategy_id, module_name, extra_params
    ):
        module = wired(module_name)
        params = {"include_costs": False, **extra_params}
        out = module.run_single_stock_backtest(("TESTSYM", params, 10))
        result = out["result"]
        # Gross +100, +5, -50: two wins, one loss, no breakeven.
        assert (result["trades"], result["wins"], result["losses"]) == (3, 2, 1)
        assert result["net_pnl"] == 55.0
