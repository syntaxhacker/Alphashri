"""EMA Cross candle-adapter golden test (post-flip converted draft).

The candle adapter is the system under test: the test pins
``BACKTEST_ENGINE=candle`` explicitly (dynamic ``get_engine_name`` --
hermetic pre- and post-flip regardless of the import-time default/shim).
The former in-process sim leg was removed: after the sim->candle
default flip a candle-start process has no sim shim, so a sim leg
toggled in-process returns "nautilus_trader not available". Frame
design (5-min bars, rng(7) noise over waypoint segments, 3 sessions
incl. wild pre-open bars the legacy EMA history excludes):
- 2026-01-05 LONG TP, SHORT REVERSE_CROSS (14:40)
- 2026-01-06 LONG TP, SHORT TP
- 2026-01-07 LONG SL, SHORT TP
Expected records are reused verbatim from the pre-conversion file (exact
floats, incl. the legacy unrounded PnL arithmetic), except the 2026-01-05
SHORT: intentional REVERSE_CROSS contract change (an open position exits on
the opposite EMA cross bar instead of waiting for EOD), so its exit time,
price, PnL and the summary's net_pnl/eod_exits are updated to the exact
adapter output. The adapter-spy / legacy boom-guard pattern is kept
(adapted, see below) so the candle run still provably goes through the
adapter and never the legacy helper.
"""

import numpy as np
import pandas as pd
import pytest

import backtest.strategies.ema_cross as ema_mod
from backtest.strategies.ema_cross import run_single_stock_backtest

pytestmark = pytest.mark.unit

PARAMS = {
    "ema_fast_period": 9, "ema_slow_period": 21,
    "stop_loss_pct": 0.5, "take_profit_pct": 1.5,
    "trade_size": 100, "timeframe": 5,
    "include_costs": True, "enable_shorts": True, "cooldown_bars": 3,
}


def _day_closes(waypoints, n=70):
    """Piecewise-linear closes over eligible bars 0..n-1 from (idx, price) waypoints."""
    xs = [w[0] for w in waypoints]; ys = [w[1] for w in waypoints]
    return np.interp(np.arange(n), xs, ys)


def make_frame():
    rng = np.random.default_rng(7)
    rows = []  # (ist_timestamp_str, close)
    # Each session: 3 pre-open bars (09:00,05,10 IST, deliberately wild prices
    # that legacy excludes from _close_prices), 70 eligible bars 09:15..14:40,
    # then 14:45,14:50,14:55,15:00 EOD bars.
    sessions = [
        ("2026-01-05",
         [(0, 102.0), (20, 97.0), (35, 104.0), (50, 99.0), (62, 100.5), (69, 101.0)],
         101.13, [130.0, 60.0, 130.0]),
        ("2026-01-06",
         [(0, 100.0), (15, 95.0), (30, 101.0), (40, 97.0), (55, 93.0), (69, 96.0)],
         96.42, [130.0, 60.0, 130.0]),
        ("2026-01-07",
         [(0, 104.0), (18, 99.0), (28, 103.0), (38, 99.0), (50, 97.0), (60, 97.5), (69, 97.8)],
         98.11, [130.0, 60.0, 130.0]),
    ]
    for date_str, waypoints, eod_first, pre in sessions:
        closes = _day_closes(waypoints)
        closes = np.round(closes + rng.normal(0.0, 0.05, size=len(closes)), 2)
        eligible = pd.date_range(f"{date_str} 09:15", periods=70, freq="5min", tz="Asia/Kolkata")
        pre_idx = pd.date_range(f"{date_str} 09:00", periods=3, freq="5min", tz="Asia/Kolkata")
        eod_idx = pd.date_range(f"{date_str} 14:45", periods=4, freq="5min", tz="Asia/Kolkata")
        eod_prices = [eod_first, round(eod_first + 0.31, 2), round(eod_first + 0.62, 2), round(eod_first + 0.93, 2)]
        for ts, c in zip(pre_idx, pre):
            rows.append((ts, float(c)))
        for ts, c in zip(eligible, closes):
            rows.append((ts, float(c)))
        for ts, c in zip(eod_idx, eod_prices):
            rows.append((ts, float(c)))
    index_ist = pd.DatetimeIndex([r[0] for r in rows])
    closes = np.array([r[1] for r in rows], dtype=float)
    opens = np.round(closes - 0.07, 2)
    highs = np.round(np.maximum(opens, closes) + 0.12, 2)
    lows = np.round(np.minimum(opens, closes) - 0.12, 2)
    vols = (1000 + rng.integers(0, 500, size=len(rows))).tolist()
    frame = pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": vols},
        index=index_ist.tz_convert("UTC"),
    )
    return frame


EXPECTED_TRADE_LIST = [
    {"entry_price": 101.21, "exit_price": 103.03, "entry_time": "2026-01-05T11:40", "exit_time": "2026-01-05T12:00", "quantity": 100, "gross_pnl": 182.00000000000074, "gross_pnl_pct": 1.7982412805058863, "trading_costs": 10.85, "net_pnl": 171.15000000000074, "net_pnl_pct": 1.6910384349372667, "exit_reason": "TP", "hold_duration_minutes": 20, "date": "2026-01-05", "side": "LONG", "ema_fast": 99.69, "ema_slow": 99.55, "sl_price": 100.7, "tp_price": 102.73},
    {"entry_price": 100.38, "exit_price": 100.7, "entry_time": "2026-01-05T13:05", "exit_time": "2026-01-05T14:40", "quantity": 100, "gross_pnl": -32.00000000000074, "gross_pnl_pct": -0.31878860330743913, "trading_costs": 10.66, "net_pnl": -42.660000000000736, "net_pnl_pct": -0.42498505678422727, "exit_reason": "REVERSE_CROSS", "hold_duration_minutes": 95, "date": "2026-01-05", "side": "SHORT", "ema_fast": 101.4, "ema_slow": 101.46, "sl_price": 100.88, "tp_price": 98.87},
    {"entry_price": 99.03, "exit_price": 100.98, "entry_time": "2026-01-06T11:20", "exit_time": "2026-01-06T11:45", "quantity": 100, "gross_pnl": 195.00000000000028, "gross_pnl_pct": 1.9691002726446558, "trading_costs": 10.63, "net_pnl": 184.3700000000003, "net_pnl_pct": 1.8617590629102323, "exit_reason": "TP", "hold_duration_minutes": 25, "date": "2026-01-06", "side": "LONG", "ema_fast": 97.73, "ema_slow": 97.61, "sl_price": 98.53, "tp_price": 100.52},
    {"entry_price": 97.39, "exit_price": 95.61, "entry_time": "2026-01-06T12:30", "exit_time": "2026-01-06T13:00", "quantity": 100, "gross_pnl": 178.0000000000001, "gross_pnl_pct": 1.8277030495944153, "trading_costs": 10.25, "net_pnl": 167.7500000000001, "net_pnl_pct": 1.7224561043228268, "exit_reason": "TP", "hold_duration_minutes": 30, "date": "2026-01-06", "side": "SHORT", "ema_fast": 98.58, "ema_slow": 98.69, "sl_price": 97.88, "tp_price": 95.93},
    {"entry_price": 103.0, "exit_price": 102.16, "entry_time": "2026-01-07T11:35", "exit_time": "2026-01-07T11:45", "quantity": 100, "gross_pnl": -84.00000000000034, "gross_pnl_pct": -0.8155339805825276, "trading_costs": 10.87, "net_pnl": -94.87000000000035, "net_pnl_pct": -0.921067961165052, "exit_reason": "SL", "hold_duration_minutes": 10, "date": "2026-01-07", "side": "LONG", "ema_fast": 101.68, "ema_slow": 101.56, "sl_price": 102.48, "tp_price": 104.54},
    {"entry_price": 100.54, "exit_price": 99.01, "entry_time": "2026-01-07T12:05", "exit_time": "2026-01-07T12:25", "quantity": 100, "gross_pnl": 153.0000000000001, "gross_pnl_pct": 1.5217823751740611, "trading_costs": 10.6, "net_pnl": 142.40000000000012, "net_pnl_pct": 1.416351700815597, "exit_reason": "TP", "hold_duration_minutes": 20, "date": "2026-01-07", "side": "SHORT", "ema_fast": 101.42, "ema_slow": 101.52, "sl_price": 101.04, "tp_price": 99.03},
]


class _FakeClient:
    def __init__(self, df):
        self._df = df
        self._empty = pd.DataFrame(
            columns=["open", "high", "low", "close", "volume"],
            index=pd.DatetimeIndex([], tz="UTC"),
        )

    def fetch_historical_data_v3(self, symbol=None, unit=None, interval=None, to_date=None, from_date=None, **kw):
        return self._df.copy()

    def fetch_intraday_data_v3(self, symbol=None, interval=None, **kw):
        return self._empty.copy()


@pytest.fixture(scope="module")
def synthetic_df():
    return make_frame()


@pytest.fixture()
def fake_client(monkeypatch, synthetic_df):
    fake = _FakeClient(synthetic_df)
    monkeypatch.setattr("backtest.utils.get_upstox_client_from_db", lambda **kw: (fake, None))
    monkeypatch.setattr("backtest.utils.get_upstox_client_with_token", lambda **kw: (fake, None))
    return fake


def _run():
    return run_single_stock_backtest(("SYNTH", dict(PARAMS), 5, None))


def test_ema_cross_candle_parity(monkeypatch, fake_client):
    # Candle leg must go through the adapter, never the legacy helper.
    from backtest.adapters.ema_cross import EmaCrossCandleAdapter

    adapter_calls = []
    orig_run = EmaCrossCandleAdapter.run_on_candles

    def _spy(self, candles, params, symbol):
        adapter_calls.append(symbol)
        return orig_run(self, candles, params, symbol)

    monkeypatch.setattr(EmaCrossCandleAdapter, "run_on_candles", _spy)

    def _legacy_boom(*a, **kw):
        raise AssertionError("legacy path taken under BACKTEST_ENGINE=candle")

    # raising=False: the legacy helper is excised in a later wave; after
    # excision setting the attribute is a harmless no-op and the adapter
    # spy above remains the proof. Before excision this still booby-traps.
    monkeypatch.setattr(ema_mod, "_legacy_trades_on_frame", _legacy_boom, raising=False)

    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    candle = _run()
    assert adapter_calls == ["SYNTH"]
    assert candle["success"] is True, candle
    assert candle["trades"] == 6
    assert [(t["side"], t["exit_reason"]) for t in candle["trade_list"]] == [
        ("LONG", "TP"), ("SHORT", "REVERSE_CROSS"), ("LONG", "TP"),
        ("SHORT", "TP"), ("LONG", "SL"), ("SHORT", "TP"),
    ]
    assert candle["trade_list"] == EXPECTED_TRADE_LIST
    assert candle["result"]["trades"] == 6
    assert candle["result"]["wins"] == 4 and candle["result"]["losses"] == 2
    assert candle["result"]["net_pnl"] == 528.14
    assert candle["result"]["tp_exits"] == 4
    assert candle["result"]["sl_exits"] == 1
    assert candle["result"]["eod_exits"] == 0
