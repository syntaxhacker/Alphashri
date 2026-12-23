"""Tests for the array-based candle engine and the adapter registry."""

import os
import subprocess
import sys
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import pytest

from backtest import adapters
from backtest.adapters import (
    get_adapter,
    get_engine_name,
    register_adapter,
    registered_ids,
)
from backtest.candle_engine import (
    CandleData,
    build_trade_record,
    ema_array,
    first_hit,
    sma_array,
)

pytestmark = pytest.mark.unit

_UI_DIR = Path(__file__).resolve().parents[1]
_IST = ZoneInfo("Asia/Kolkata")


def _df(index, rows, *, volume=True):
    cols = ["open", "high", "low", "close"] + (["volume"] if volume else [])
    return pd.DataFrame(rows, columns=cols, index=index)


def _candles(highs, lows, closes=None):
    closes = closes if closes is not None else list(highs)
    index = pd.date_range("2026-01-05 03:45", periods=len(highs), freq="1min", tz="UTC")
    rows = [(c, h, l, c, 1000) for h, l, c in zip(highs, lows, closes)]
    return CandleData.from_frame(_df(index, rows))


# ---------------------------------------------------------------------------
# CandleData.from_frame
# ---------------------------------------------------------------------------

def test_from_frame_naive_index_localized_to_utc_and_ist_fields():
    # A 09:15 IST bar is 03:45 UTC; naive timestamps are tagged UTC with no
    # shift (legacy BarDataWrangler semantics), then IST fields derive from
    # that UTC instant.
    idx = pd.DatetimeIndex(
        ["2026-01-05 03:45", "2026-01-05 03:46", "2026-01-05 03:47"]
    ).as_unit("ns")
    df = _df(idx, [(100, 101, 99, 100.5, 10), (100.5, 102, 100, 101.5, 20), (101.5, 103, 101, 102.5, 30)])

    c = CandleData.from_frame(df)

    assert len(c) == 3
    np.testing.assert_array_equal(c.ts_ns, idx.tz_localize("UTC").asi8)
    assert str(c.index.tz) == "UTC"
    np.testing.assert_array_equal(c.ts_ns, c.index.asi8)
    assert c.ist_hour[0] == 9
    np.testing.assert_array_equal(c.ist_hour, [9, 9, 9])
    np.testing.assert_array_equal(c.ist_minute, [15, 16, 17])
    np.testing.assert_array_equal(
        c.ist_date, np.array(["2026-01-05"] * 3, dtype="datetime64[D]")
    )
    for arr in (c.open, c.high, c.low, c.close, c.volume):
        assert arr.dtype == np.float64
    assert c.ts_ns.dtype == np.int64
    assert c.ist_hour.dtype == np.int64
    assert c.ist_minute.dtype == np.int64
    assert c.ist_date.dtype == np.dtype("datetime64[D]")
    np.testing.assert_array_equal(c.volume, [10.0, 20.0, 30.0])


def test_from_frame_naive_wall_time_is_not_shifted():
    # Pin the no-other-conversion rule: naive 09:15 localizes to 09:15 UTC,
    # which is 14:45 IST -- it is NOT reinterpreted as an IST wall time.
    idx = pd.DatetimeIndex(["2026-01-05 09:15"]).as_unit("ns")
    c = CandleData.from_frame(_df(idx, [(1, 2, 0.5, 1.5, 5)]))
    np.testing.assert_array_equal(c.ts_ns, idx.tz_localize("UTC").asi8)
    assert (c.ist_hour[0], c.ist_minute[0]) == (14, 45)


def test_from_frame_tz_aware_converted_to_utc_equivalently():
    rows = [(100, 101, 99, 100.5, 10), (100.5, 102, 100, 101.5, 20), (101.5, 103, 101, 102.5, 30)]
    ist_idx = pd.date_range("2026-01-05 09:15", periods=3, freq="1min", tz="Asia/Kolkata")
    utc_idx = pd.date_range("2026-01-05 03:45", periods=3, freq="1min", tz="UTC")
    naive_idx = pd.DatetimeIndex(["2026-01-05 03:45", "2026-01-05 03:46", "2026-01-05 03:47"])

    from_ist = CandleData.from_frame(_df(ist_idx, rows))
    from_utc = CandleData.from_frame(_df(utc_idx, rows))
    from_naive = CandleData.from_frame(_df(naive_idx, rows))

    np.testing.assert_array_equal(from_ist.ts_ns, from_utc.ts_ns)
    np.testing.assert_array_equal(from_ist.ts_ns, from_naive.ts_ns)
    np.testing.assert_array_equal(from_ist.ist_hour, [9, 9, 9])
    np.testing.assert_array_equal(from_ist.ist_minute, [15, 16, 17])
    assert from_ist.index.equals(from_utc.index)


def test_from_frame_volume_absent_is_zeros_and_row_order_preserved():
    idx = pd.DatetimeIndex(["2026-01-05 03:46", "2026-01-05 03:45"])
    df = _df(idx, [(2, 3, 1, 2.5), (1, 2, 0.5, 1.5)], volume=False)

    c = CandleData.from_frame(df)

    np.testing.assert_array_equal(c.volume, np.zeros(2))
    assert c.volume.dtype == np.float64
    # No sorting: row order (and the times in it) is exactly the frame's.
    assert c.ts_ns[0] > c.ts_ns[1]
    np.testing.assert_array_equal(c.close, [2.5, 1.5])


def test_from_frame_naive_index_with_nat_raises():
    # NaT rows fail fast rather than being dropped (dropping would shift
    # bar alignment) or crashing cryptically in the ist_date cast.
    idx = pd.DatetimeIndex(["2026-01-05 03:45", pd.NaT])
    df = _df(idx, [(100, 101, 99, 100.5, 10), (100.5, 102, 100, 101.5, 20)])
    with pytest.raises(ValueError, match="NaT"):
        CandleData.from_frame(df)


def test_from_frame_tz_aware_index_with_nat_raises():
    idx = pd.DatetimeIndex(
        [pd.Timestamp("2026-01-05 09:15", tz="Asia/Kolkata"), pd.NaT]
    )
    df = _df(idx, [(100, 101, 99, 100.5, 10), (100.5, 102, 100, 101.5, 20)])
    with pytest.raises(ValueError, match="NaT"):
        CandleData.from_frame(df)


def _pandas_ist_fields(idx_utc):
    ist_idx = idx_utc.tz_convert("Asia/Kolkata")
    return (
        np.asarray(ist_idx.hour, dtype=np.int64),
        np.asarray(ist_idx.minute, dtype=np.int64),
        np.asarray(ist_idx.date, dtype="datetime64[D]"),
    )


def test_from_frame_ist_fields_match_tz_convert_random_ns():
    def _assert_matches_pandas(idx_utc):
        c = CandleData.from_frame(_df(idx_utc, [(1, 2, 0.5, 1.5, 5)] * len(idx_utc)))
        hour, minute, ist_date = _pandas_ist_fields(idx_utc)
        np.testing.assert_array_equal(c.ist_hour, hour)
        np.testing.assert_array_equal(c.ist_minute, minute)
        np.testing.assert_array_equal(c.ist_date, ist_date)
        assert c.ist_date.dtype == np.dtype("datetime64[D]")
        assert c.ist_hour.dtype == np.int64 and c.ist_minute.dtype == np.int64
        return c

    # Property check (fixed seed): fast fixed-offset path == tz_convert path.
    lo = pd.Timestamp("1990-01-01", tz="UTC").as_unit("ns").value
    hi = pd.Timestamp("2040-01-01", tz="UTC").as_unit("ns").value
    ts_ns = np.random.default_rng(20261215).integers(lo, hi, size=20_000, dtype=np.int64)
    _assert_matches_pandas(pd.to_datetime(ts_ns, unit="ns", utc=True).as_unit("ns"))

    # In-guard boundary: the transition instant itself and +1ns (transition-1ns
    # is out of guard and covered by the fallback test below).
    transition_ns = -764_145_000_000_000_000  # 1945-10-14T17:30:00Z
    boundary_ns = np.array(
        [transition_ns, transition_ns + 1, transition_ns + 60_000_000_000],
        dtype=np.int64,
    )
    _assert_matches_pandas(pd.to_datetime(boundary_ns, unit="ns", utc=True).as_unit("ns"))

    # Pre-1970 in-guard (negative ns): floor division rolls the IST date at 18:30Z.
    idx = pd.DatetimeIndex(
        ["1969-12-31 18:29", "1969-12-31 18:30", "1965-01-15 03:45"], tz="UTC"
    )
    c = _assert_matches_pandas(idx)
    np.testing.assert_array_equal(c.ist_hour, [23, 0, 9])
    np.testing.assert_array_equal(c.ist_minute, [59, 0, 15])
    np.testing.assert_array_equal(
        c.ist_date,
        np.array(["1969-12-31", "1970-01-01", "1965-01-15"], dtype="datetime64[D]"),
    )


def test_from_frame_pre_transition_boundary_falls_back():
    # 17:29Z is still +06:30 wartime (23:59 IST); fixed offset would say 22:59.
    # 17:30Z is the first +05:30 instant (23:00 IST). Mixed frame -> fallback.
    idx = pd.DatetimeIndex(
        ["1945-10-14 17:29", "1945-10-14 17:30", "1945-10-15 03:45"], tz="UTC"
    )
    c = CandleData.from_frame(_df(idx, [(1, 2, 0.5, 1.5, 5)] * 3))
    np.testing.assert_array_equal(list(zip(c.ist_hour, c.ist_minute)), [(23, 59), (23, 0), (9, 15)])
    np.testing.assert_array_equal(
        c.ist_date,
        np.array(["1945-10-14", "1945-10-14", "1945-10-15"], dtype="datetime64[D]"),
    )

    # One transition-1ns element forces whole-frame fallback, matching pandas.
    transition_ns = -764_145_000_000_000_000
    boundary_ns = np.array(
        [transition_ns - 1, transition_ns, transition_ns + 1], dtype=np.int64
    )
    idx_ns = pd.to_datetime(boundary_ns, unit="ns", utc=True).as_unit("ns")
    c_ns = CandleData.from_frame(_df(idx_ns, [(1, 2, 0.5, 1.5, 5)] * 3))
    hour, minute, ist_date = _pandas_ist_fields(idx_ns)
    np.testing.assert_array_equal(c_ns.ist_hour, hour)
    np.testing.assert_array_equal(c_ns.ist_minute, minute)
    np.testing.assert_array_equal(c_ns.ist_date, ist_date)
    assert (c_ns.ist_hour[0], c_ns.ist_minute[0]) == (23, 59)  # not fixed-offset 22:59

    # Out-of-guard frames match pandas: 1940 (+05:30 era, path still takes
    # fallback) and 1943 wartime +06:30, where fixed offset would be 1h behind.
    for stamp, expected in [("1940-01-15 03:45", (9, 15)), ("1943-01-15 03:45", (10, 15))]:
        idx_old = pd.DatetimeIndex([stamp], tz="UTC")
        c_old = CandleData.from_frame(_df(idx_old, [(1, 2, 0.5, 1.5, 5)]))
        hour, minute, ist_date = _pandas_ist_fields(idx_old)
        np.testing.assert_array_equal(c_old.ist_hour, hour)
        np.testing.assert_array_equal(c_old.ist_minute, minute)
        np.testing.assert_array_equal(c_old.ist_date, ist_date)
        assert (c_old.ist_hour[0], c_old.ist_minute[0]) == expected
        assert c_old.ist_date.dtype == np.dtype("datetime64[D]")


def test_from_frame_empty_frame_ist_dtypes():
    c = CandleData.from_frame(_df(pd.DatetimeIndex([], tz="UTC"), []))
    assert len(c) == 0
    assert c.ist_hour.dtype == np.int64 and c.ist_minute.dtype == np.int64
    assert c.ist_date.dtype == np.dtype("datetime64[D]")


def test_ist_date_scalar_is_np_datetime64_with_date_astype_object():
    # SR adapter compares ist_date scalars (via astype(object)) to python dates.
    c = _two_session_candles()
    d = c.ist_date[0]
    assert isinstance(d, np.datetime64)
    assert type(d.astype(object)) is date
    assert d.astype(object) == date(2026, 1, 5)
    assert sorted(set(c.ist_date))[0] == d


# ---------------------------------------------------------------------------
# first_hit
# ---------------------------------------------------------------------------

def test_first_hit_long_tp():
    c = _candles(highs=[101, 106, 102], lows=[99, 100, 101])
    assert first_hit(c, 0, "LONG", sl_price=95, tp_price=105) == (1, 105, "TP")


def test_first_hit_long_sl():
    c = _candles(highs=[102, 103, 104], lows=[99, 97, 100])
    assert first_hit(c, 0, "LONG", sl_price=98, tp_price=110) == (1, 98, "SL")


def test_first_hit_both_hit_same_bar_sl_wins():
    c = _candles(highs=[101, 110], lows=[100, 90])
    assert first_hit(c, 0, "LONG", sl_price=98, tp_price=105) == (1, 98, "SL")


def test_first_hit_short_mirrored():
    c_tp = _candles(highs=[101, 100], lows=[99, 94])
    assert first_hit(c_tp, 0, "SHORT", sl_price=105, tp_price=95) == (1, 95, "TP")

    c_sl = _candles(highs=[101, 103], lows=[99, 98])
    assert first_hit(c_sl, 0, "SHORT", sl_price=102, tp_price=90) == (1, 102, "SL")


def test_first_hit_end_bound_is_respected():
    c = _candles(highs=[101, 102, 106], lows=[100, 101, 102])
    # TP would hit at index 2, which is outside [0, 2).
    assert first_hit(c, 0, "LONG", sl_price=90, tp_price=105, end=2) == (None, None, None)
    assert first_hit(c, 0, "LONG", sl_price=90, tp_price=105, end=3) == (2, 105, "TP")
    # start bound likewise skips earlier bars.
    assert first_hit(c, 2, "LONG", sl_price=90, tp_price=105) == (2, 105, "TP")


def test_first_hit_no_hit_and_single_level():
    c = _candles(highs=[101, 102], lows=[99, 100])
    assert first_hit(c, 0, "LONG", sl_price=90, tp_price=110) == (None, None, None)
    assert first_hit(c, 0, "LONG", sl_price=None, tp_price=101.5) == (1, 101.5, "TP")
    assert first_hit(c, 0, "SHORT", sl_price=102, tp_price=None) == (1, 102, "SL")


# ---------------------------------------------------------------------------
# build_trade_record golden records
# ---------------------------------------------------------------------------

def test_build_trade_record_long():
    entry_time = datetime(2026, 1, 5, 9, 20, tzinfo=_IST)
    exit_time = datetime(2026, 1, 5, 10, 5, tzinfo=_IST)
    got = build_trade_record(
        entry_price=100.0,
        exit_price=105.0,
        entry_time=entry_time,
        exit_time=exit_time,
        qty=100,
        side="LONG",
        exit_reason="TP",
        extra={"peak_price": 106.0, "sl_price": 1.0},
        sl_price=99.0,
        tp_price=105.0,
    )
    assert got == {
        'entry_price': 100.0, 'exit_price': 105.0,
        'entry_time': '2026-01-05T09:20', 'exit_time': '2026-01-05T10:05',
        'quantity': 100, 'gross_pnl': 500.0, 'gross_pnl_pct': 5.0,
        'trading_costs': 10.92, 'net_pnl': 489.08, 'net_pnl_pct': 4.89,
        'exit_reason': 'TP', 'hold_duration_minutes': 45, 'date': '2026-01-05',
        'side': 'LONG', 'sl_price': 99.0, 'tp_price': 105.0, 'peak_price': 106.0,
    }
    assert got["sl_price"] == 99.0  # explicit wins over extra, excluded from merge
    assert got["hold_duration_minutes"] == 45
    assert got["date"] == "2026-01-05"


def test_build_trade_record_short():
    entry_time = datetime(2026, 1, 6, 10, 0, tzinfo=_IST)
    exit_time = datetime(2026, 1, 6, 11, 30, tzinfo=_IST)
    got = build_trade_record(
        entry_price=200.5,
        exit_price=193.25,
        entry_time=entry_time,
        exit_time=exit_time,
        qty=40,
        side="SHORT",
        exit_reason="SL",
        extra={"note": "x"},
        sl_price=202.51,
        tp_price=180.0,
    )
    assert got == {
        'entry_price': 200.5, 'exit_price': 193.25,
        'entry_time': '2026-01-06T10:00', 'exit_time': '2026-01-06T11:30',
        'quantity': 40, 'gross_pnl': 290.0, 'gross_pnl_pct': 3.62,
        'trading_costs': 8.38, 'net_pnl': 281.62, 'net_pnl_pct': 3.51,
        'exit_reason': 'SL', 'hold_duration_minutes': 90, 'date': '2026-01-06',
        'side': 'SHORT', 'sl_price': 202.51, 'tp_price': 180.0, 'note': 'x',
    }
    assert got["side"] == "SHORT"
    assert got["quantity"] == 40


def test_build_trade_record_threads_side_into_costs():
    from backtest.costs import calculate_trading_costs

    entry_time = datetime(2026, 1, 6, 10, 0, tzinfo=_IST)
    exit_time = datetime(2026, 1, 6, 11, 30, tzinfo=_IST)
    got = build_trade_record(200.0, 190.0, entry_time, exit_time, 50, "SHORT", "TP")

    short_costs = calculate_trading_costs(200.0, 190.0, 50, side="SHORT")["total_costs"]
    legacy_long_costs = calculate_trading_costs(200.0, 190.0, 50)["total_costs"]
    assert got["trading_costs"] == short_costs
    assert got["trading_costs"] != legacy_long_costs
    assert got["net_pnl"] == round(500.0 - short_costs, 2)


def test_build_trade_record_sl_tp_from_extra():
    got = build_trade_record(
        entry_price=50.0,
        exit_price=49.0,
        entry_time=datetime(2026, 1, 7, 9, 15, tzinfo=_IST),
        exit_time=datetime(2026, 1, 7, 9, 45, tzinfo=_IST),
        qty=10,
        side="LONG",
        exit_reason="SL",
        extra={"sl_price": 49.5, "tp_price": 55.0},
    )
    assert got == {
        'entry_price': 50.0, 'exit_price': 49.0,
        'entry_time': '2026-01-07T09:15', 'exit_time': '2026-01-07T09:45',
        'quantity': 10, 'gross_pnl': -10.0, 'gross_pnl_pct': -2.0,
        'trading_costs': 0.52, 'net_pnl': -10.52, 'net_pnl_pct': -2.1,
        'exit_reason': 'SL', 'hold_duration_minutes': 30, 'date': '2026-01-07',
        'side': 'LONG', 'sl_price': 49.5, 'tp_price': 55.0,
    }
    assert got["sl_price"] == 49.5
    assert got["tp_price"] == 55.0


# ---------------------------------------------------------------------------
# ema_array / sma_array
# ---------------------------------------------------------------------------

def test_ema_array_matches_pandas():
    values = np.array([1.0, 2.0, 3.5, 3.0, 5.0, 8.0, 13.0])
    expected = pd.Series(values).ewm(span=3, adjust=False).mean().to_numpy()
    result = ema_array(values, span=3)
    assert result.dtype == np.float64
    np.testing.assert_array_equal(result, expected)
    # Plain sequences are accepted too.
    np.testing.assert_array_equal(
        ema_array([1.0, 2.0, 3.0], span=2),
        pd.Series([1.0, 2.0, 3.0]).ewm(span=2, adjust=False).mean().to_numpy(),
    )


def test_sma_array_matches_pandas():
    values = np.array([1.0, 2.0, 3.0, 4.0, 5.0])
    expected = pd.Series(values).rolling(3).mean().to_numpy()
    result = sma_array(values, window=3)
    assert result.dtype == np.float64
    np.testing.assert_array_equal(result, expected)
    assert np.isnan(result[:2]).all()


# ---------------------------------------------------------------------------
# ist_datetime / session_end
# ---------------------------------------------------------------------------

def _two_session_candles():
    idx = pd.DatetimeIndex(
        [
            "2026-01-05 03:45",  # 2026-01-05 09:15 IST
            "2026-01-05 03:46",
            "2026-01-05 03:47",
            "2026-01-06 03:45",  # 2026-01-06 09:15 IST
            "2026-01-06 03:46",
        ],
        tz="UTC",
    )
    rows = [(100, 101, 99, 100, 10)] * 5
    return CandleData.from_frame(_df(idx, rows))


def test_ist_datetime_and_session_end_two_sessions():
    c = _two_session_candles()
    np.testing.assert_array_equal(
        c.ist_date,
        np.array(
            ["2026-01-05", "2026-01-05", "2026-01-05", "2026-01-06", "2026-01-06"],
            dtype="datetime64[D]",
        ),
    )
    assert c.session_end(0) == 3
    assert c.session_end(2) == 3
    assert c.session_end(3) == 5
    assert c.session_end(4) == 5

    first = c.ist_datetime(0)
    assert first == datetime(2026, 1, 5, 9, 15, tzinfo=_IST)
    assert (first.hour, first.minute) == (9, 15)
    assert first.utcoffset().total_seconds() == 5.5 * 3600
    assert c.ist_datetime(3) == datetime(2026, 1, 6, 9, 15, tzinfo=_IST)
    assert first.strftime("%Y-%m-%dT%H:%M") == "2026-01-05T09:15"


def test_ist_date_rolls_at_ist_midnight_not_utc():
    # 18:30 UTC is 00:00 IST the next calendar day.
    idx = pd.DatetimeIndex(["2026-01-05 18:29", "2026-01-05 18:30"], tz="UTC")
    c = CandleData.from_frame(_df(idx, [(1, 2, 0.5, 1.5, 5), (1, 2, 0.5, 1.5, 5)]))
    np.testing.assert_array_equal(
        c.ist_date, np.array(["2026-01-05", "2026-01-06"], dtype="datetime64[D]")
    )
    assert c.session_end(0) == 1
    assert c.ist_datetime(1) == datetime(2026, 1, 6, 0, 0, tzinfo=_IST)


# ---------------------------------------------------------------------------
# Adapter registry
# ---------------------------------------------------------------------------

@pytest.fixture
def _clean_registry():
    saved = dict(adapters._REGISTRY)
    adapters._REGISTRY.clear()
    try:
        yield
    finally:
        adapters._REGISTRY.clear()
        adapters._REGISTRY.update(saved)


class _DummyAdapter:
    def run_on_candles(self, candles, params, symbol):
        return []


def test_register_get_adapter_round_trip(_clean_registry):
    adapter = _DummyAdapter()
    register_adapter("dummy_test", adapter)
    assert get_adapter("dummy_test") is adapter
    assert get_adapter("missing_test") is None


def test_registered_ids_are_sorted(_clean_registry):
    register_adapter("zeta_test", _DummyAdapter())
    register_adapter("alpha_test", _DummyAdapter())
    assert registered_ids() == ["alpha_test", "zeta_test"]


def test_register_adapter_rejects_bad_adapter(_clean_registry):
    with pytest.raises(TypeError):
        register_adapter("bad_test", object())

    class _NonCallable:
        run_on_candles = None

    with pytest.raises(TypeError):
        register_adapter("bad_test2", _NonCallable())
    assert registered_ids() == []


def test_get_engine_name_reads_env_dynamically(monkeypatch):
    monkeypatch.setenv("BACKTEST_ENGINE", "sim")
    assert get_engine_name() == "sim"
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    assert get_engine_name() == "candle"
    monkeypatch.delenv("BACKTEST_ENGINE")
    # CHANGED-1 (flip): default is candle now (was "sim" pre-flip).
    assert get_engine_name() == "candle"


def test_get_engine_name_invalid_raises(monkeypatch):
    monkeypatch.setenv("BACKTEST_ENGINE", "bogus")
    with pytest.raises(ValueError) as excinfo:
        get_engine_name()
    message = str(excinfo.value)
    for allowed in ("candle", "sim"):
        assert allowed in message


def _run_child(script, *, engine):
    env = os.environ.copy()
    env.pop("BACKTEST_ENGINE", None)
    if engine is not None:
        env["BACKTEST_ENGINE"] = engine
    return subprocess.run(
        [sys.executable, "-c", script],
        env=env,
        cwd=str(_UI_DIR),
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_candle_engine_imports_without_nautilus_in_fresh_interpreter():
    script = (
        "import sys\n"
        "from backtest.candle_engine import CandleData\n"
        "assert 'nautilus_trader' not in sys.modules, 'candle_engine must not import nautilus_trader'\n"
        "print('CANDLE_IMPORT_OK')\n"
    )
    proc = _run_child(script, engine=None)
    assert proc.returncode == 0, f"stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
    assert "CANDLE_IMPORT_OK" in proc.stdout


def test_strategies_import_ok_with_candle_engine_env():
    # CHANGED-2 (flip): candle must NOT install the sim shim. Fresh-child
    # probe (same _run_child pattern as the candle_engine import test
    # above): shim/base-class binding is import-time, so only a fresh
    # interpreter can prove absence. Pre-flip this asserted the opposite.
    script = (
        "import sys\n"
        "import backtest.sim as sim\n"
        "assert not sim.is_installed(), 'shim must start uninstalled'\n"
        "import backtest.strategies\n"
        "assert not sim.is_installed(), 'candle engine must NOT install the sim shim'\n"
        "assert 'nautilus_trader' not in sys.modules, 'candle must not register nautilus_trader'\n"
        "assert not [m for m in sys.modules if m.startswith('nautilus_trader')], 'no nautilus modules'\n"
        "print('CANDLE_STRATEGIES_OK')\n"
    )
    proc = _run_child(script, engine="candle")
    assert proc.returncode == 0, f"stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
    assert "CANDLE_STRATEGIES_OK" in proc.stdout
