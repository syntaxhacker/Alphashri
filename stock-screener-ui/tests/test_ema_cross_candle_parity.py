"""EMA Cross candle-adapter golden test (C04 contract).

The candle adapter is the system under test: the test pins
``BACKTEST_ENGINE=candle`` explicitly (dynamic ``get_engine_name``). Frame
design is unchanged (5-min bars, rng(7) noise over waypoint segments, 3
sessions incl. wild pre-open bars the EMA history excludes), but the C04
contract keeps EMA eligibility at 09:15-14:45 IST but moves the EOD exit to
15:25, disables REVERSE_CROSS by default, adds the causal +0.2%/-0.1%
trailing stop and the >=1% day-return entry gate, and defaults to RR 1:2
long-only.

PARAMS intentionally disables only the day-return gate and opts shorts back
in on this down-trending frame so all exit paths (TP/SL/EOD/TRAIL) stay
exercised with exact golden floats; a separate test pins that the full C04
defaults (gate on, long-only) produce zero trades on these same candles,
since every bullish cross here occurs below the session's first close.
The adapter-spy / legacy boom-guard pattern is kept so the candle run
provably goes through the adapter and never the legacy helper.
"""

import numpy as np
import pandas as pd
import pytest

import backtest.strategies.ema_cross as ema_mod
from backtest.strategies.ema_cross import run_single_stock_backtest

pytestmark = pytest.mark.unit

PARAMS = {
    "ema_fast_period": 9, "ema_slow_period": 21,
    "stop_loss_pct": 1.0, "take_profit_pct": 2.0,
    "trade_size": 100, "timeframe": 5,
    "include_costs": True, "enable_shorts": True, "cooldown_bars": 3,
    "min_day_return_pct": 0.0, "exit_on_reverse_cross": False,
    "trail_arm_pct": 0.2, "trail_giveback_pct": 0.1,
}


def _day_closes(waypoints, n=70):
    """Piecewise-linear closes over eligible bars 0..n-1 from (idx, price) waypoints."""
    xs = [w[0] for w in waypoints]; ys = [w[1] for w in waypoints]
    return np.interp(np.arange(n), xs, ys)


def make_frame():
    rng = np.random.default_rng(7)
    rows = []  # (ist_timestamp_str, close)
    # Each session: 3 pre-open bars (09:00,05,10 IST, deliberately wild prices
    # excluded from EMA history), 70 eligible bars 09:15..14:40, then 4 wild
    # bars 14:45..15:00 excluded from EMA history (C04 EOD exit is at 15:25).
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
    {"entry_price": 101.21, "exit_price": 103.59, "entry_time": "2026-01-05T11:40", "exit_time": "2026-01-05T12:05", "quantity": 100, "gross_pnl": 238.00000000000097, "gross_pnl_pct": 2.3515462898923127, "trading_costs": 10.89, "net_pnl": 227.11000000000098, "net_pnl_pct": 2.2439482264598456, "exit_reason": "TP", "hold_duration_minutes": 25, "date": "2026-01-05", "side": "LONG", "ema_fast": 99.69, "ema_slow": 99.55, "sl_price": 100.2, "tp_price": 103.23},
    {"entry_price": 100.38, "exit_price": 99.25, "entry_time": "2026-01-05T13:05", "exit_time": "2026-01-05T13:35", "quantity": 100, "gross_pnl": 112.99999999999955, "gross_pnl_pct": 1.125722255429364, "trading_costs": 10.6, "net_pnl": 102.39999999999955, "net_pnl_pct": 1.020123530583777, "exit_reason": "TRAIL", "hold_duration_minutes": 30, "date": "2026-01-05", "side": "SHORT", "ema_fast": 101.4, "ema_slow": 101.46, "sl_price": 101.38, "tp_price": 98.37},
    {"entry_price": 100.7, "exit_price": 130.0, "entry_time": "2026-01-05T14:40", "exit_time": "2026-01-06T09:00", "quantity": 100, "gross_pnl": 2929.9999999999995, "gross_pnl_pct": 29.096325719960277, "trading_costs": 12.55, "net_pnl": 2917.4499999999994, "net_pnl_pct": 28.971698113207538, "exit_reason": "EOD", "hold_duration_minutes": 1100, "date": "2026-01-05", "side": "LONG", "ema_fast": 100.37, "ema_slow": 100.33, "sl_price": 99.69, "tp_price": 102.71},
    {"entry_price": 99.03, "exit_price": 100.56, "entry_time": "2026-01-06T11:20", "exit_time": "2026-01-06T11:50", "quantity": 100, "gross_pnl": 153.0000000000001, "gross_pnl_pct": 1.5449863677673443, "trading_costs": 10.6, "net_pnl": 142.40000000000012, "net_pnl_pct": 1.4379480965364044, "exit_reason": "TRAIL", "hold_duration_minutes": 30, "date": "2026-01-06", "side": "LONG", "ema_fast": 97.73, "ema_slow": 97.61, "sl_price": 98.04, "tp_price": 101.01},
    {"entry_price": 97.39, "exit_price": 95.41, "entry_time": "2026-01-06T12:30", "exit_time": "2026-01-06T13:05", "quantity": 100, "gross_pnl": 198.0000000000004, "gross_pnl_pct": 2.033062942807274, "trading_costs": 10.24, "net_pnl": 187.7600000000004, "net_pnl_pct": 1.9279186774822918, "exit_reason": "TP", "hold_duration_minutes": 35, "date": "2026-01-06", "side": "SHORT", "ema_fast": 98.58, "ema_slow": 98.69, "sl_price": 98.36, "tp_price": 95.44},
    {"entry_price": 103.0, "exit_price": 101.82, "entry_time": "2026-01-07T11:35", "exit_time": "2026-01-07T11:50", "quantity": 100, "gross_pnl": -118.00000000000068, "gross_pnl_pct": -1.1456310679611716, "trading_costs": 10.85, "net_pnl": -128.85000000000068, "net_pnl_pct": -1.2509708737864143, "exit_reason": "SL", "hold_duration_minutes": 15, "date": "2026-01-07", "side": "LONG", "ema_fast": 101.68, "ema_slow": 101.56, "sl_price": 101.97, "tp_price": 105.06},
    {"entry_price": 100.54, "exit_price": 98.47, "entry_time": "2026-01-07T12:05", "exit_time": "2026-01-07T12:40", "quantity": 100, "gross_pnl": 207.00000000000074, "gross_pnl_pct": 2.058882037000206, "trading_costs": 10.57, "net_pnl": 196.43000000000075, "net_pnl_pct": 1.9537497513427566, "exit_reason": "TP", "hold_duration_minutes": 35, "date": "2026-01-07", "side": "SHORT", "ema_fast": 101.42, "ema_slow": 101.52, "sl_price": 101.55, "tp_price": 98.53},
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
    assert candle["trades"] == 7
    assert [(t["side"], t["exit_reason"]) for t in candle["trade_list"]] == [
        ("LONG", "TP"), ("SHORT", "TRAIL"), ("LONG", "EOD"),
        ("LONG", "TRAIL"), ("SHORT", "TP"), ("LONG", "SL"),
        ("SHORT", "TP"),
    ]
    assert candle["trade_list"] == EXPECTED_TRADE_LIST
    assert candle["result"]["trades"] == 7
    assert candle["result"]["wins"] == 6 and candle["result"]["losses"] == 1
    assert candle["result"]["net_pnl"] == 3644.7
    assert candle["result"]["tp_exits"] == 3
    assert candle["result"]["sl_exits"] == 1
    assert candle["result"]["eod_exits"] == 1
    assert candle["result"]["trail_exits"] == 2


def test_c04_defaults_block_negative_day_return_bullish_crosses(fake_client):
    # Every bullish cross on this down-trending synthetic frame occurs below
    # the session's first eligible close, so the C04 >=1% gate suppresses all
    # entries (long-only default also excludes bearish crosses).
    out = run_single_stock_backtest(("SYNTH", {
        "ema_fast_period": 9, "ema_slow_period": 21,
        "trade_size": 100, "timeframe": 5,
    }, 5, None))
    assert out["success"] is True
    assert out["trades"] == 0
    assert out["trade_list"] == []
    assert out["result"] is None
