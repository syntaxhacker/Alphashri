"""SMC candle-adapter golden tests (post-flip converted draft).

The candle adapter is the system under test: each run pins
``BACKTEST_ENGINE=candle`` explicitly (dynamic ``get_engine_name``).
The former in-process sim leg was removed: after the sim->candle
default flip a candle-start process has no sim shim, so a sim leg
toggled in-process can no longer run.

LANDING DEPENDENCY (production, not this file): ``smc.run_single_stock_backtest``
currently returns "nautilus_trader not available" *before* candle
dispatch when ``_NAUTILUS_AVAILABLE`` is False -- unreachable today
only because the candle branch still installs the shim. Post-flip
(no shim under candle) these goldens FAIL until normalize-dispatch
Patch 1 (gate the nautilus check to the legacy branch only,
``backtest/strategies/smc.py``) lands in the same wave. Do not land
this conversion without Patch 1 (or land Patch 1 first).

Deterministic synthetic 1-min frame (seeded rng 7 volumes on a strictly
increasing ladder so flat bars never collapse) engineered for two
inside-bar LONG trades: TP exit @119 (entry 100, SL 91, TP 118) and SL
exit @181 (entry 200, SL 191, TP 218). The index is tz-aware UTC starting
03:45Z = 09:15 IST, matching the existing SMC test in test_backtest_costs;
IST session labels derive from that same index.
Goldens reused verbatim from the pre-conversion file (clean-integer
pre-migration capture + messy-float legacy capture, see comments at
PARAMS / MESSY_ROWS below).
"""

import numpy as np
import pandas as pd
import pytest

pytestmark = pytest.mark.unit

# Clean-integer prices / qty=1 from the pre-migration golden capture:
# every raw legacy float equals its 2-decimal rounding on this path.
PARAMS = {"timeframe": "1", "swing_lookback": 5, "min_rr": 1.5,
          "risk_reward": 2.0, "trade_size": 1}

ROWS = (
    [(100.0, 100.5, 99.5, 100.0)] * 6
    + [(100.0, 101.0, 99.0, 100.5), (100.0, 100.8, 99.2, 100.0)]   # inside entry @100
    + [(105.0, 110.0, 104.0, 109.0), (115.0, 120.0, 114.0, 119.0)]  # TP exit @119
    + [(200.0, 200.5, 199.5, 200.0)] * 3
    + [(200.0, 201.0, 199.0, 200.5), (200.0, 200.8, 199.2, 200.0)]  # inside entry @200
    + [(190.0, 191.0, 180.0, 181.0)]                                # SL exit @181
    + [(181.0, 181.5, 180.5, 181.0)]
)

# Messy-float path (rows from test_backtest_costs): legacy _exit stored raw
# unrounded floats, so exact parity also proves the adapter restores them.
MESSY_PARAMS = {"timeframe": "1", "swing_lookback": 5, "min_rr": 1.5,
                "risk_reward": 2.0, "trade_size": 10}
MESSY_ROWS = (
    [(100.0, 100.5, 99.5, 100.0)] * 6
    + [(100.0, 101.0, 99.0, 100.5), (100.0, 100.8, 99.2, 100.2)]
    + [(105.0, 110.0, 104.0, 109.0), (115.0, 120.0, 114.0, 119.0)]
    + [(119.0, 119.5, 118.5, 119.0)] * 3
    + [(119.0, 120.0, 118.0, 119.5), (119.0, 119.8, 118.2, 119.2)]
    + [(115.0, 116.0, 108.0, 109.0), (109.0, 109.5, 108.5, 109.0)]
)


def build_synthetic_df(rows=ROWS) -> pd.DataFrame:
    rng = np.random.default_rng(7)
    vols = [1000 + 17 * i + int(rng.integers(0, 5)) for i in range(len(rows))]
    return pd.DataFrame(
        [(o, h, l, c, v) for (o, h, l, c), v in zip(rows, vols)],
        columns=["open", "high", "low", "close", "volume"],
        index=pd.date_range("2026-01-05T03:45:00Z", periods=len(rows), freq="1min", tz="UTC"),
    )


class _FakeAPI:
    def __init__(self, df):
        self._df = df

    def fetch_historical_data_v3(self, symbol=None, unit=None, interval=None, to_date=None, from_date=None):
        return self._df.copy()

    def fetch_intraday_data_v3(self, symbol=None, interval=None):
        return pd.DataFrame(columns=["open", "high", "low", "close", "volume"])


EXPECTED_TRADES = [
    {"entry_price": 100.0, "exit_price": 119.0, "entry_time": "2026-01-05T09:22",
     "exit_time": "2026-01-05T09:24", "quantity": 1, "gross_pnl": 19.0,
     "gross_pnl_pct": 19.0, "trading_costs": 0.12, "net_pnl": 18.88,
     "net_pnl_pct": 18.88, "exit_reason": "TP", "hold_duration_minutes": 2,
     "date": "2026-01-05", "side": "LONG", "peak_price": 120.0, "low_price": 100.0,
     "sl_price": 91.0, "tp_price": 118.0, "note": "inside long 99"},
    {"entry_price": 200.0, "exit_price": 181.0, "entry_time": "2026-01-05T09:29",
     "exit_time": "2026-01-05T09:30", "quantity": 1, "gross_pnl": -19.0,
     "gross_pnl_pct": -9.5, "trading_costs": 0.2, "net_pnl": -19.2,
     "net_pnl_pct": -9.6, "exit_reason": "SL", "hold_duration_minutes": 1,
     "date": "2026-01-05", "side": "LONG", "peak_price": 200.0, "low_price": 180.0,
     "sl_price": 191.0, "tp_price": 218.0, "note": "inside long 199"},
]

EXPECTED_RESULT = {"symbol": "SYNTH", "trades": 2, "wins": 1, "losses": 1,
                   "win_rate": 50.0, "gross_pnl": 0.0, "total_costs": 0.32,
                   "net_pnl": -0.32, "pf": 0.98, "profit_factor": 0.98}

EXPECTED_MESSY_TRADES = [
    {"entry_price": 100.2, "exit_price": 119.0, "entry_time": "2026-01-05T09:22",
     "exit_time": "2026-01-05T09:24", "quantity": 10, "gross_pnl": 187.99999999999997,
     "gross_pnl_pct": 18.762475049900196, "trading_costs": 1.18,
     "net_pnl": 186.81999999999996, "net_pnl_pct": 18.64471057884231,
     "exit_reason": "TP", "hold_duration_minutes": 2, "date": "2026-01-05",
     "side": "LONG", "peak_price": 120.0, "low_price": 100.2, "sl_price": 91.0,
     "tp_price": 118.6, "note": "inside long 99"},
    {"entry_price": 119.2, "exit_price": 109.0, "entry_time": "2026-01-05T09:29",
     "exit_time": "2026-01-05T09:30", "quantity": 10, "gross_pnl": -102.00000000000003,
     "gross_pnl_pct": -8.557046979865774, "trading_costs": 1.2,
     "net_pnl": -103.20000000000003, "net_pnl_pct": -8.657718120805372,
     "exit_reason": "SL", "hold_duration_minutes": 1, "date": "2026-01-05",
     "side": "LONG", "peak_price": 119.2, "low_price": 108.0, "sl_price": 110.0,
     "tp_price": 137.6, "note": "inside long 118"},
]


@pytest.fixture()
def fake_api(monkeypatch):
    fake = _FakeAPI(build_synthetic_df())
    monkeypatch.setattr("backtest.utils.get_upstox_client_from_db", lambda quiet=True: (fake, None))
    monkeypatch.setattr(
        "backtest.utils.get_upstox_client_with_token",
        lambda token, quiet=True: (fake, None),
    )
    return fake


@pytest.fixture()
def messy_api(monkeypatch):
    fake = _FakeAPI(build_synthetic_df(MESSY_ROWS))
    monkeypatch.setattr("backtest.utils.get_upstox_client_from_db", lambda quiet=True: (fake, None))
    monkeypatch.setattr(
        "backtest.utils.get_upstox_client_with_token",
        lambda token, quiet=True: (fake, None),
    )
    return fake


def _run(params):
    from backtest.strategies.smc import run_single_stock_backtest

    return run_single_stock_backtest(("SYNTH", dict(params), 5, None))


def _assert_candle_golden(monkeypatch, params, expected_trades, expected_result=None):
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    candle = _run(params)
    assert candle["success"] is True, candle
    assert candle["trade_list"] == expected_trades
    if expected_result is not None:
        assert candle["result"] == expected_result


def test_smc_candle_parity_exact(fake_api, monkeypatch):
    _assert_candle_golden(monkeypatch, PARAMS, EXPECTED_TRADES, EXPECTED_RESULT)


def test_smc_candle_parity_messy_floats_exact(messy_api, monkeypatch):
    _assert_candle_golden(monkeypatch, MESSY_PARAMS, EXPECTED_MESSY_TRADES)


def test_smc_adapter_registered(fake_api, monkeypatch):
    # Run under candle (was sim): registration happens on the run path
    # today; running first keeps this valid whether registration stays
    # lazy or moves to import time.
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    assert _run(PARAMS)["success"] is True
    from backtest.adapters import get_adapter, registered_ids
    from backtest.adapters.smc import SmcCandleAdapter

    assert "smc" in registered_ids()
    assert isinstance(get_adapter("smc"), SmcCandleAdapter)
