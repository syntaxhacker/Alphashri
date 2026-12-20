"""SR Breakout candle-adapter golden tests (post-flip converted draft).

The candle adapter is the system under test: each run pins
``BACKTEST_ENGINE=candle`` explicitly (dynamic ``get_engine_name`` --
hermetic pre- and post-flip). The former in-process sim leg was
removed: after the sim->candle default flip a candle-start process
has no sim shim, so an in-process sim toggle can no longer run.
Deterministic synthetic 5-min frame (rng 7) engineered around prior-day
classic pivots: LONG TP/EOD, SHORT SL/EOD and LONG SL/EOD trades.
Legacy localises naive IST as UTC then get_ist_time adds 5:30, so entry
times carry the +5:30 shift and the 15:15 IST-label EOD fires at the
naive 09:45 bar; the candle adapter must reproduce that byte-for-byte.
``EXPECTED_TRADES``/``EXPECTED_RESULT`` are reused verbatim: the legacy
golden capture from the pre-conversion file (exact floats).
"""

from datetime import date, timedelta

import numpy as np
import pandas as pd
import pytest

pytestmark = pytest.mark.unit

PARAMS = {
    "pivot_type": "classic",
    "breakout_buffer_pct": 0.1,
    "stop_loss_pct": 0.5,
    "take_profit_pct": 1.5,
    "trade_size": 100,
    "timeframe": 5,
    "include_costs": True,
    "enable_shorts": True,
    "cooldown_bars": 3,
}

EARLY = {
    1: [102.0, 103.0, 104.0, 104.0, 104.0, 104.0, 104.5],
    2: [101.5, 102.5, 101.0, 100.5, 100.0, 99.0, 98.5],
    3: [101.0, 100.2, 101.0, 102.0, 103.0, 103.8, 104.2],
}
END_CLOSE = {0: 100.0, 1: 108.0, 2: 95.0, 3: 106.0}
START_DATE = date(2026, 10, 26)


def build_synthetic_df() -> pd.DataFrame:
    rng = np.random.default_rng(7)
    rows = []
    for d in range(4):
        day = START_DATE + timedelta(days=d)
        times = [pd.Timestamp(day) + pd.Timedelta(minutes=555 + 5 * k) for k in range(75)]
        closes = []
        for k in range(75):
            if d == 0:
                c = 100.0
            elif k < 7:
                c = EARLY[d][k]
            elif k < 57:
                c = EARLY[d][-1] + float(rng.uniform(-0.05, 0.05))
            else:
                frac = (k - 56) / (75 - 57)
                c = EARLY[d][-1] + (END_CLOSE[d] - EARLY[d][-1]) * frac + float(rng.uniform(-0.05, 0.05))
                if k == 74:
                    c = END_CLOSE[d]
            closes.append(round(float(c), 2))
        for k, ts in enumerate(times):
            c = closes[k]
            o = 100.0 if (d == 0 and k == 0) else (closes[k - 1] if k else EARLY[d][-1] if d else 100.0)
            if d == 0:
                h, l = 100.5, 99.5
                if k == 10:
                    h = 101.0
                if k == 20:
                    l = 99.0
            else:
                h = max(o, c) + 0.3
                l = min(o, c) - 0.3
            rows.append((ts, round(float(o), 2), round(float(h), 2), round(float(l), 2), c,
                         int(rng.integers(1000, 5000))))
    df = pd.DataFrame(rows, columns=["ts", "open", "high", "low", "close", "volume"])
    return df.set_index("ts").sort_index()


class _FakeAPI:
    def __init__(self, df):
        self._df = df

    def fetch_historical_data_v3(self, symbol=None, unit=None, interval=None, to_date=None, from_date=None):
        # fresh copy: legacy/concat paths must not share mutation across runs
        return self._df.copy()

    def fetch_intraday_data_v3(self, symbol=None, interval=None):
        return pd.DataFrame(columns=["open", "high", "low", "close", "volume"])


EXPECTED_RESULT = {
    "symbol": "TESTSYM", "trades": 6, "wins": 4, "losses": 2, "win_rate": 66.7,
    "gross_pnl": 340.0, "total_costs": 65.01, "net_pnl": 274.99, "pf": 2.36,
    "profit_factor": 2.36, "tp_exits": 1, "sl_exits": 2, "eod_exits": 3,
}

EXPECTED_TRADES = [
    {"entry_price": 102.0, "exit_price": 104.0, "entry_time": "2026-10-27T14:45", "exit_time": "2026-10-27T14:55",
     "quantity": 100, "gross_pnl": 200.0, "gross_pnl_pct": 1.9607843137254901, "trading_costs": 10.94,
     "net_pnl": 189.06, "net_pnl_pct": 1.8535294117647059, "exit_reason": "TP",
     "hold_duration_minutes": 10, "date": "2026-10-27", "side": "LONG", "sl_price": 101.49, "tp_price": 103.53,
     "pp": 100.0, "r1": 101.0, "s1": 99.0, "r2": 102.0, "s2": 98.0},
    {"entry_price": 104.0, "exit_price": 104.5, "entry_time": "2026-10-27T15:10", "exit_time": "2026-10-27T15:15",
     "quantity": 100, "gross_pnl": 50.0, "gross_pnl_pct": 0.4807692307692308, "trading_costs": 11.06,
     "net_pnl": 38.94, "net_pnl_pct": 0.3744230769230769, "exit_reason": "EOD",
     "hold_duration_minutes": 5, "date": "2026-10-27", "side": "LONG", "sl_price": 103.48, "tp_price": 105.56,
     "pp": 100.0, "r1": 101.0, "s1": 99.0, "r2": 102.0, "s2": 98.0},
    {"entry_price": 101.5, "exit_price": 102.5, "entry_time": "2026-10-28T14:45", "exit_time": "2026-10-28T14:50",
     "quantity": 100, "gross_pnl": -100.0, "gross_pnl_pct": -0.9852216748768473, "trading_costs": 10.81,
     "net_pnl": -110.81, "net_pnl_pct": -1.0917241379310345, "exit_reason": "SL",
     "hold_duration_minutes": 5, "date": "2026-10-28", "side": "SHORT", "sl_price": 102.01, "tp_price": 99.98,
     "pp": 106.0, "r1": 110.3, "s1": 103.7, "r2": 112.6, "s2": 99.4},
    {"entry_price": 100.0, "exit_price": 98.5, "entry_time": "2026-10-28T15:05", "exit_time": "2026-10-28T15:15",
     "quantity": 100, "gross_pnl": 150.0, "gross_pnl_pct": 1.5, "trading_costs": 10.54,
     "net_pnl": 139.46, "net_pnl_pct": 1.3946, "exit_reason": "EOD",
     "hold_duration_minutes": 10, "date": "2026-10-28", "side": "SHORT", "sl_price": 100.5, "tp_price": 98.5,
     "pp": 106.0, "r1": 110.3, "s1": 103.7, "r2": 112.6, "s2": 99.4},
    {"entry_price": 101.0, "exit_price": 100.2, "entry_time": "2026-10-29T14:45", "exit_time": "2026-10-29T14:50",
     "quantity": 100, "gross_pnl": -79.99999999999972, "gross_pnl_pct": -0.7920792079207893, "trading_costs": 10.66,
     "net_pnl": -90.65999999999971, "net_pnl_pct": -0.8976237623762348, "exit_reason": "SL",
     "hold_duration_minutes": 5, "date": "2026-10-29", "side": "LONG", "sl_price": 100.5, "tp_price": 102.51,
     "pp": 97.5, "r1": 100.3, "s1": 92.2, "r2": 105.6, "s2": 89.4},
    {"entry_price": 103.0, "exit_price": 104.2, "entry_time": "2026-10-29T15:05", "exit_time": "2026-10-29T15:15",
     "quantity": 100, "gross_pnl": 120.00000000000028, "gross_pnl_pct": 1.1650485436893232, "trading_costs": 11.0,
     "net_pnl": 109.00000000000028, "net_pnl_pct": 1.0582524271844689, "exit_reason": "EOD",
     "hold_duration_minutes": 10, "date": "2026-10-29", "side": "LONG", "sl_price": 102.48, "tp_price": 104.54,
     "pp": 97.5, "r1": 100.3, "s1": 92.2, "r2": 105.6, "s2": 89.4},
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


def _run():
    from backtest.strategies.sr_breakout import run_single_stock_backtest

    return run_single_stock_backtest(("TESTSYM", dict(PARAMS), 10, None))


def test_sr_breakout_candle_parity_exact(fake_api, monkeypatch):
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    candle = _run()
    assert candle["success"] is True
    assert candle["trade_list"] == EXPECTED_TRADES
    assert candle["result"] == EXPECTED_RESULT


def test_sr_adapter_registered():
    import backtest.strategies.sr_breakout  # noqa: F401  (registers adapter)
    from backtest.adapters import get_adapter, registered_ids
    from backtest.adapters.sr_breakout import SrBreakoutCandleAdapter

    assert "sr_breakout" in registered_ids()
    assert isinstance(get_adapter("sr_breakout"), SrBreakoutCandleAdapter)


def test_carried_position_records_entry_day_pivots():
    """A position held past the session boundary records ENTRY-day pivots.

    Regression: the adapter recalculates ``pivot_points`` on the first bar of a
    new session before exit handling, so an EOD exit the next day used to key
    that day's pivots under the entry date.
    """
    from backtest.adapters.sr_breakout import SrBreakoutCandleAdapter
    from backtest.candle_engine import CandleData

    bars = [
        # Prior session defines day-1 pivots: H110 L90 C100
        # -> PP 100, R1 110, S1 90, R2 120, S2 80.
        ("2026-10-27 09:15", 100.0, 110.0, 90.0, 100.0),
        # Day-1 entry (close 111 > R1 + buffer). No 15:15 bar that day, so the
        # position is carried into the next session.
        ("2026-10-28 09:15", 111.0, 111.2, 110.8, 111.0),
        ("2026-10-28 15:10", 111.0, 111.2, 110.8, 111.0),
        # Day-2 pivots differ: H111.2 L110.8 C111
        # -> PP 111, R1 111.2, S1 110.8, R2 111.4, S2 110.6. The 15:15 EOD exit
        # happens after those are installed.
        ("2026-10-29 15:15", 111.0, 111.2, 110.8, 111.0),
    ]
    idx = pd.DatetimeIndex([pd.Timestamp(t).tz_localize("Asia/Kolkata") for t, *_ in bars])
    df = pd.DataFrame(
        [(o, h, l, c, 1000.0) for _, o, h, l, c in bars],
        columns=["open", "high", "low", "close", "volume"],
        index=idx,
    ).sort_index()

    trades = SrBreakoutCandleAdapter().run_on_candles(
        CandleData.from_frame(df),
        dict(PARAMS, enable_shorts=False),
        "TESTSYM",
    )

    assert len(trades) == 1
    trade = trades[0]
    assert trade["exit_reason"] == "EOD"
    assert trade["date"] == "2026-10-28"
    assert (trade["pp"], trade["r1"], trade["s1"], trade["r2"], trade["s2"]) == (
        100.0,
        110.0,
        90.0,
        120.0,
        80.0,
    )


def test_midnight_straddling_frame_utc_pivot_parity(monkeypatch):
    # Post-midnight IST bars fall in the prior UTC date, so legacy's UTC-grouped
    # pool (H110/L95/C107 -> R1 113) must suppress the 102 LONG an IST pool would take.
    from backtest.strategies.sr_breakout import run_single_stock_backtest

    bars = [
        ("2026-01-05 09:15", 100.0, 100.5, 99.5, 100.0),
        ("2026-01-05 22:00", 100.0, 101.0, 99.0, 100.0),
        ("2026-01-05 23:00", 100.0, 101.0, 99.0, 100.0),
        ("2026-01-06 01:00", 108.0, 110.0, 95.0, 108.0),
        ("2026-01-06 02:00", 107.0, 109.0, 96.0, 107.0),
        ("2026-01-06 09:15", 101.0, 102.5, 100.5, 102.0),
        ("2026-01-06 09:20", 102.0, 104.5, 101.5, 104.0),
        ("2026-01-06 09:25", 100.0, 100.5, 99.5, 100.0),
    ]
    idx = pd.DatetimeIndex([pd.Timestamp(t).tz_localize("Asia/Kolkata") for t, *_ in bars])
    df = pd.DataFrame(
        [(o, h, l, c, 1000.0) for _, o, h, l, c in bars],
        columns=["open", "high", "low", "close", "volume"],
        index=idx,
    ).sort_index()
    fake = _FakeAPI(df)
    monkeypatch.setattr("backtest.utils.get_upstox_client_from_db", lambda quiet=True: (fake, None))
    monkeypatch.setattr(
        "backtest.utils.get_upstox_client_with_token",
        lambda token, quiet=True: (fake, None),
    )
    params = dict(PARAMS, enable_shorts=False)

    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    candle = run_single_stock_backtest(("TESTSYM", dict(params), 10, None))
    assert candle["success"] is True
    # Golden expectation (reused verbatim): legacy's UTC-grouped pivot pool
    # (R1 from the post-midnight 110 high) suppresses any entry on this frame.
    assert candle["trade_list"] == []
