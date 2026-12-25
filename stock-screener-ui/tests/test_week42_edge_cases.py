"""Week-42 delegating adapter edge cases.

Guards the reconstruction / delegation contract from AGENTS.md Backtest Engine §:
frame rebuild from CandleData, native trade dict shape, fresh strategy instance
per call, caller-owned ``lookback_min`` gating, direction/side handling,
NaN/empty frames, and full result parity vs direct ``_run_symbol``.
"""

import numpy as np
import pandas as pd
import pytest

from backtest.adapters import get_adapter, registered_ids
from backtest.adapters import week42 as adapter_mod
from backtest.adapters.week42 import (
    WEEK42_STRATEGY_CLASSES,
    Week42CandleAdapter,
    candles_to_frame,
)
from backtest.candle_engine import CandleData
from backtest.strategies import new_patterns_week42 as w42
from backtest.strategies import STRATEGIES
from tests.test_week42_candle_parity import build_synthetic

pytestmark = pytest.mark.unit

NATIVE_WEEK42_TRADE_KEYS = {
    "symbol", "signal_date", "entry_date", "exit_date", "date",
    "entry_price", "exit_price", "quantity", "side", "risk_R",
    "sl_price", "tp_price", "gross_pnl", "gross_pnl_pct",
    "trading_costs", "net_pnl", "net_pnl_pct", "exit_reason",
    "hold_duration_minutes", "detail",
}


@pytest.fixture(scope="module")
def fetched() -> pd.DataFrame:
    """Frame exactly as ``fetch_daily`` returns it (``_sess`` added, sorted)."""
    frame = build_synthetic()
    frame["_sess"] = w42._ist_session_dates(frame)
    return frame.sort_index()


def _direct(sid: str, frame: pd.DataFrame, symbol: str = "TEST", **kwargs) -> dict:
    cls = getattr(w42, WEEK42_STRATEGY_CLASSES[sid])
    return cls()._run_symbol(symbol, frame.copy(), **kwargs)


def test_class_map_matches_strategies_registry():
    assert set(WEEK42_STRATEGY_CLASSES) == set(adapter_mod.WEEK42_STRATEGY_IDS)
    for sid, cls_name in WEEK42_STRATEGY_CLASSES.items():
        assert STRATEGIES[sid].__name__ == cls_name
        assert isinstance(get_adapter(sid), Week42CandleAdapter)
        assert get_adapter(sid).strategy_id == sid


def test_candles_to_frame_reconstructs_fetch_daily_frame(fetched):
    rebuilt = candles_to_frame(CandleData.from_frame(fetched))
    assert list(rebuilt.columns) == list(fetched.columns)
    assert rebuilt.index.equals(fetched.index)
    assert np.array_equal(
        rebuilt[["open", "high", "low", "close", "volume"]].to_numpy(dtype=float),
        fetched[["open", "high", "low", "close", "volume"]].to_numpy(dtype=float),
    )
    assert list(rebuilt["_sess"]) == list(fetched["_sess"])
    assert all(isinstance(d, type(fetched["_sess"].iloc[0])) for d in rebuilt["_sess"])


def test_candles_to_frame_naive_index_uses_utc_tagging(fetched):
    naive = fetched.copy()
    naive.index = naive.index.tz_localize(None)
    rebuilt = candles_to_frame(CandleData.from_frame(naive))
    assert rebuilt.index.tz is not None
    assert list(rebuilt["_sess"]) == list(w42._ist_session_dates(naive))


def test_candles_to_frame_preserves_unsorted_row_order(fetched):
    perm = list(range(len(fetched) - 1, -1, -1))
    shuffled = fetched.iloc[perm]
    rebuilt = candles_to_frame(CandleData.from_frame(shuffled))
    assert rebuilt.index.equals(shuffled.index)
    assert list(rebuilt["_sess"]) == list(shuffled["_sess"])
    sid = "adx_breakout"
    assert Week42CandleAdapter(sid).run_symbol_result(
        CandleData.from_frame(shuffled), {}, "TEST"
    ) == _direct(sid, shuffled)


@pytest.mark.parametrize("sid", sorted(WEEK42_STRATEGY_CLASSES))
def test_all_12_ids_result_and_port_parity(fetched, sid):
    expected = _direct(sid, fetched)
    candles = CandleData.from_frame(fetched)
    adapter = get_adapter(sid)
    via = adapter.run_symbol_result(candles, {}, "TEST")
    assert via == expected
    assert adapter.run_on_candles(candles, {}, "TEST") == expected["trades"]


@pytest.mark.parametrize("include_costs", [True, False])
def test_include_costs_forwarded_and_native_trade_shape(fetched, include_costs):
    sid = "gap_and_go"
    expected = _direct(sid, fetched, include_costs=include_costs)
    via = Week42CandleAdapter(sid).run_symbol_result(
        CandleData.from_frame(fetched), {"include_costs": include_costs}, "TEST"
    )
    assert via == expected
    assert len(via["trades"]) > 0
    assert via["result"]["stats"]["include_costs"] is include_costs
    for trade in via["trades"]:
        assert set(trade) == NATIVE_WEEK42_TRADE_KEYS
        assert "entry_time" not in trade and "exit_time" not in trade
        assert trade["side"] == "LONG"
        assert trade["date"] == trade["entry_date"]
        assert trade["hold_duration_minutes"] % 1440 == 0
        assert set(trade["detail"]) == {"gap_pct", "prior20_high"}


def test_direction_and_enable_shorts_are_ignored_like_legacy(fetched):
    for sid in ("gap_and_go", "adx_breakout", "base_20d"):
        expected = _direct(sid, fetched)
        via = Week42CandleAdapter(sid).run_symbol_result(
            CandleData.from_frame(fetched),
            {"enable_shorts": True, "side": "SHORT", "timeframe": "5minute"},
            "TEST",
        )
        assert via == expected
        assert all(t["side"] == "LONG" for t in via["trades"])


def test_empty_candle_data_and_none_match_empty_run_symbol(fetched):
    empty_frame = fetched.iloc[:0]
    expected = _direct("base_20d", empty_frame)
    empty_cd = CandleData.from_frame(empty_frame)
    adapter = Week42CandleAdapter("base_20d")
    assert expected == {
        "result": None, "trades": [],
        "candles": {"index": [], "close": []},
        "n_signals": 0, "n_unfilled": 0,
    }
    assert adapter.run_symbol_result(empty_cd, {}, "TEST") == expected
    assert adapter.run_symbol_result(None, {}, "TEST") == expected
    assert adapter.run_on_candles(empty_cd, {}, "TEST") == []


@pytest.mark.parametrize("sid", ["gap_and_go", "adx_breakout", "base_20d"])
def test_nan_ohlcv_parity(fetched, sid):
    nan_frame = fetched.copy()
    nan_frame.iloc[10, nan_frame.columns.get_loc("close")] = np.nan
    nan_frame.iloc[120, nan_frame.columns.get_loc("volume")] = np.nan
    nan_frame.iloc[396, nan_frame.columns.get_loc("low")] = np.nan
    assert Week42CandleAdapter(sid).run_symbol_result(
        CandleData.from_frame(nan_frame), {}, "TEST"
    ) == _direct(sid, nan_frame)


def test_all_nan_ohlcv_exception_propagates_to_dispatch(fetched, monkeypatch):
    nan_frame = fetched.copy()
    nan_frame[["open", "high", "low", "close", "volume"]] = np.nan
    with pytest.raises(TypeError):
        _direct("base_20d", nan_frame)
    with pytest.raises(TypeError):
        Week42CandleAdapter("base_20d").run_symbol_result(
            CandleData.from_frame(nan_frame), {}, "TEST"
        )
    monkeypatch.setattr(w42, "fetch_daily", lambda sym: nan_frame)
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    out = w42.Base20dBreakoutStrategy().run(["TEST"], days=400, params={})
    assert len(out["skipped_stocks"]) == 1
    assert out["totals"]["stocks_tested"] == 0


def test_fresh_strategy_instance_per_call(fetched, monkeypatch):
    sid = "adx_breakout"
    calls = []
    orig_init = w42.AdxBreakoutStrategy.__init__

    def tracking_init(self, *args, **kwargs):
        calls.append(self)
        return orig_init(self, *args, **kwargs)

    monkeypatch.setattr(w42.AdxBreakoutStrategy, "__init__", tracking_init)
    adapter = Week42CandleAdapter(sid)
    candles = CandleData.from_frame(fetched)
    first = adapter.run_symbol_result(candles, {}, "AAA")
    second = adapter.run_symbol_result(candles, {}, "BBB")
    assert len(calls) == 2 and calls[0] is not calls[1]
    assert first == _direct(sid, fetched, "AAA")
    assert second == _direct(sid, fetched, "BBB")
    assert first["result"]["symbol"] == "AAA"
    assert second["result"]["symbol"] == "BBB"


def test_adx_detail_recomputed_per_signal_bar(fetched, monkeypatch):
    """Detail must match the fresh per-signal ADX, never a shared `_last_adx`."""
    sid = "adx_breakout_nogate"
    direct = _direct(sid, fetched)
    assert direct["trades"]
    via = Week42CandleAdapter(sid).run_symbol_result(
        CandleData.from_frame(fetched), {}, "TEST"
    )
    assert via == direct
    # Even if instance state is poisoned, detail is recomputed at each signal bar.
    cls = w42.AdxBreakoutNoGateStrategy
    poisoned = cls()
    poisoned._last_adx = {"adx": 999.0, "di_plus": 999.0, "di_minus": 0.0}
    assert poisoned._run_symbol("TEST", fetched.copy()) == direct


def test_lookback_min_gating_stays_with_caller(fetched, monkeypatch):
    short = fetched.iloc[:30]
    sid = "base_20d"
    adapter = Week42CandleAdapter(sid)
    # Adapter mirrors _run_symbol alone: no gating on short frames.
    assert adapter.run_symbol_result(
        CandleData.from_frame(short), {}, "TEST"
    ) == _direct(sid, short)

    def must_not_dispatch(*args, **kwargs):
        raise AssertionError("short frame must be skipped before adapter dispatch")

    monkeypatch.setattr(adapter_mod.Week42CandleAdapter, "run_symbol_result", must_not_dispatch)
    monkeypatch.setattr(w42, "fetch_daily", lambda sym: short.copy())
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    out = w42.Base20dBreakoutStrategy().run(["TEST"], days=30, params={})
    assert out["skipped_stocks"] == [{"symbol": "TEST", "error": "no data / short history"}]
    assert out["totals"]["stocks_tested"] == 0


def test_multi_symbol_run_matches_direct_run_symbol_aggregation(fetched, monkeypatch):
    frames = {
        "TEST": fetched,
        "TEST2": fetched.assign(
            open=fetched["open"] * 1.001,
            high=fetched["high"] * 1.001,
            low=fetched["low"] * 1.001,
            close=fetched["close"] * 1.001,
        ),
    }
    monkeypatch.setattr(w42, "fetch_daily", lambda sym: frames[sym].copy())
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    sid = "adx_breakout"
    out = getattr(w42, WEEK42_STRATEGY_CLASSES[sid])().run(
        ["TEST", "TEST2"], days=400, params={"include_costs": True}
    )
    assert out["skipped_stocks"] == []
    assert out["totals"]["stocks_tested"] == 2
    assert set(out["chart_data"]) == set(frames)
    assert set(out["candles"]) == set(frames)
    expected_results = []
    all_trades = []
    for sym, frame in frames.items():
        direct = _direct(sid, frame, sym)
        assert out["chart_data"][sym] == {"trades": direct["trades"], "visuals": []}
        assert out["candles"][sym] == direct["candles"]
        res = dict(direct["result"])
        res.pop("_last_exit", None)
        expected_results.append(res)
        all_trades.extend(direct["trades"])
    assert out["results"] == expected_results
    expected_totals = w42.compute_stats(all_trades, include_costs=True)
    assert out["totals"]["net_pnl"] == expected_totals["net_pnl"]
    assert out["totals"]["trades"] == expected_totals["trades"]
    assert out["totals"]["n_signals"] == sum(
        _direct(sid, frame, sym)["n_signals"] for sym, frame in frames.items()
    )


def test_unknown_strategy_id_raises(fetched):
    with pytest.raises(KeyError, match="unknown week42 strategy_id"):
        Week42CandleAdapter("not_a_week42_id").run_symbol_result(
            CandleData.from_frame(fetched), {}, "TEST"
        )


def test_nat_index_fails_fast_before_dispatch(fetched, monkeypatch):
    bad = fetched.copy()
    idx = bad.index.as_unit("ns").to_numpy(copy=True)
    idx[3] = np.datetime64("NaT")
    bad.index = pd.DatetimeIndex(idx, tz="UTC")
    monkeypatch.setattr(w42, "fetch_daily", lambda sym: bad)
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    out = w42.Base20dBreakoutStrategy().run(["TEST"], days=400, params={})
    assert len(out["skipped_stocks"]) == 1
    assert "NaT" in out["skipped_stocks"][0]["error"]
    assert out["totals"]["stocks_tested"] == 0
