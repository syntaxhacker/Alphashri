"""Per-symbol ``tp_exits``/``sl_exits``/``eod_exits`` defaults (audit M-03).

FE ``BacktestResult`` requires all three counts, but several producers
omitted them (smc + week42 all three, 52w_target tp+eod, 52w_chaser eod),
so the FE TP/SL detail cell rendered ``—`` even though each row's
``stats.exits`` carried the data. The fix defaults the counts at the two
shared points — the base canonical merge (``base.run_backtests``) and the
two week42 row builders — with setdefault semantics: producer-set values
(orb/sr/chaser/target) are never overwritten.

Canonical mapping from ``stats.exits`` keys (actual engine exit_reason
strings in the tree): TP/TARGET -> tp_exits, SL -> sl_exits,
EOD/WEEK_END -> eod_exits. VOL_FAIL (week42 signal-invalidating exit) is
deliberately uncounted; swing families legitimately get eod_exits == 0.

Synthetic/fake frames and workers only — no fetch, network, or Pool.
The base-merge cases mirror the sequential fake-worker pattern in
``test_stocks_tested_semantics.py``; the week42 signal frames are
engineered Gap-and-Go bars (gap >=3% over the prior-20d high on
Mon 2026-10-05, inside the SIG window).
"""

import pandas as pd
import pytest

from backtest.strategies import new_patterns_week42 as w42
from backtest.strategies.base import BaseStrategy

pytestmark = pytest.mark.unit


# -- base canonical merge (orb/sr/smc/52w pair aggregation) ------------------


class _FakeStrategy(BaseStrategy):
    @classmethod
    def get_name(cls):
        return "fake"

    @classmethod
    def get_description(cls):
        return "fake"

    @classmethod
    def get_params(cls):
        return []

    def validate_params(self, params):
        return []

    def run(self, symbols, days, params, progress_callback=None):
        raise NotImplementedError


def _trade(exit_reason):
    return {
        "gross_pnl": 10.0,
        "trading_costs": 1.0,
        "net_pnl": 9.0,
        "side": "LONG",
        "entry_time": "2024-01-15T09:20",
        "exit_time": "2024-01-15T10:00",
        "exit_reason": exit_reason,
        "entry_price": 100.0,
        "quantity": 10,
    }


def _worker(symbol, result, trades):
    return {
        "symbol": symbol,
        "success": True,
        "result": result,
        "candles": {"index": [], "close": [100.0]},
        "trade_list": trades,
    }


def _run_base(shapes):
    """Run fake worker shapes through the sequential base merge loop."""

    def run_single(args):
        return shapes[args[0]]

    symbols = list(shapes)
    params = {"include_costs": True}
    return _FakeStrategy().run_backtests(
        symbols, 90, params, run_single,
        [(s, params, 90) for s in symbols],
        strategy_key="fake", use_parallel=False,
    )


def test_base_merge_smc_like_row_gains_all_three_exit_counts():
    # smc's run_single emits a core-only result (no exit-count keys).
    shapes = {
        "SMCX": _worker(
            "SMCX", {"symbol": "SMCX"},
            [_trade("TP"), _trade("SL"), _trade("EOD"), _trade("TP")],
        )
    }
    out = _run_base(shapes)
    assert len(out["results"]) == 1
    row = out["results"][0]
    assert row["tp_exits"] == 2
    assert row["sl_exits"] == 1
    assert row["eod_exits"] == 1
    assert row["stats"]["exits"] == {"TP": 2, "SL": 1, "EOD": 1}


def test_base_merge_preserves_producer_tp_sl_and_gains_eod_zero():
    # Chaser-like: producer already set tp/sl. The preset values deliberately
    # differ from the trade-derived counts (1/1) to prove setdefault
    # semantics — producer-set values must never be overwritten by the merge.
    shapes = {
        "CHASERX": _worker(
            "CHASERX",
            {"symbol": "CHASERX", "tp_exits": 5, "sl_exits": 6},
            [_trade("TP"), _trade("SL"), _trade("TRAILING_STOP"), _trade("MAX_HOLDING")],
        )
    }
    out = _run_base(shapes)
    row = out["results"][0]
    assert row["tp_exits"] == 5
    assert row["sl_exits"] == 6
    # Swing family: no EOD/WEEK_END exits exist, so the gained default is 0.
    assert row["eod_exits"] == 0


def test_base_merge_target_like_row_gains_tp_and_eod_zero():
    # 52w_target-like: producer set sl only (no TP reason exists there).
    shapes = {
        "TARGETX": _worker(
            "TARGETX",
            {"symbol": "TARGETX", "sl_exits": 3},
            [_trade("SL"), _trade("TRAILING_STOP")],
        )
    }
    out = _run_base(shapes)
    row = out["results"][0]
    assert row["tp_exits"] == 0
    assert row["sl_exits"] == 3
    assert row["eod_exits"] == 0


def test_base_merge_orb_like_row_with_all_three_counts_unchanged():
    # Orb-like: producer set all three from its own trade list.
    shapes = {
        "ORBX": _worker(
            "ORBX",
            {"symbol": "ORBX", "tp_exits": 1, "sl_exits": 1, "eod_exits": 1},
            [_trade("TP"), _trade("SL"), _trade("EOD")],
        )
    }
    out = _run_base(shapes)
    row = out["results"][0]
    assert (row["tp_exits"], row["sl_exits"], row["eod_exits"]) == (1, 1, 1)


# -- week42 row builders (own run(), no base merge) --------------------------


def _gap_frame(mode):
    """70 daily bars ending Fri 2026-10-09; Mon 10-05 gaps +4% over the
    prior-20d high (101) at open 105. Entry is same-day (gap_and_go);
    prior close 100 and ATR ~2 give R=5, SL=100, TARGET=115.
    ``mode`` picks the exit path: target / sl / week_end / vol_fail."""
    n = 70
    sessions = pd.bdate_range(end="2026-10-09", periods=n)
    assert [d.date().isoformat() for d in sessions[-5:]] == [
        "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09",
    ]
    open_ = [100.0] * n
    high = [101.0] * n
    low = [99.0] * n
    close = [100.0] * n
    volume = [1_000_000.0] * n
    # Mon 2026-10-05 (idx 65): the gap signal bar.
    open_[65], high[65], low[65], close[65] = 105.0, 108.0, 104.0, 107.0
    if mode != "vol_fail":
        volume[65] = 8_000_000.0  # passes the EOD volume confirmation
    # Tue 2026-10-06 (idx 66): exit-path bar.
    tue = {
        "target": (107.5, 117.0, 110.0, 116.0),    # high >= TARGET 115
        "sl": (106.0, 107.0, 99.0, 105.0),          # low <= SL 100
        "week_end": (107.0, 108.0, 104.0, 107.0),   # holds to Friday
        "vol_fail": (106.0, 107.0, 105.0, 106.0),   # exited at this open
    }[mode]
    open_[66], high[66], low[66], close[66] = tue
    # Wed-Fri: flat at Tuesday's close (no re-signal: open < prior-20d high).
    for idx in (67, 68, 69):
        open_[idx] = high[idx] = low[idx] = close[idx] = tue[3] if mode != "week_end" else 107.0
    if mode == "week_end":
        for idx in (67, 68):
            open_[idx], high[idx], low[idx], close[idx] = 107.0, 108.0, 104.0, 107.0
    # Repo daily-bar convention: IST-midnight stamps (18:30 UTC prev day).
    idx_utc = pd.DatetimeIndex(
        [pd.Timestamp(d.date(), tz="Asia/Kolkata").tz_convert("UTC") for d in sessions]
    )
    df = pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": volume},
        index=idx_utc,
    )
    df["_sess"] = w42._ist_session_dates(df)
    return df.sort_index()


@pytest.mark.parametrize(
    "mode,expected",
    [
        ("target", (1, 0, 0)),     # TARGET -> tp_exits
        ("sl", (0, 1, 0)),         # SL -> sl_exits
        ("week_end", (0, 0, 1)),   # WEEK_END -> eod_exits
        ("vol_fail", (0, 0, 0)),   # VOL_FAIL deliberately uncounted
    ],
)
def test_week42_gap_and_go_row_exit_counts(mode, expected):
    res = w42.GapAndGoStrategy()._run_symbol("TEST", _gap_frame(mode))
    assert len(res["trades"]) == 1
    row = res["result"]
    assert row is not None
    assert (row["tp_exits"], row["sl_exits"], row["eod_exits"]) == expected
    if mode == "vol_fail":
        assert row["stats"]["exits"] == {"VOL_FAIL": 1}


def test_week42_no_signal_frame_produces_no_row(monkeypatch):
    # Flat frame ending before the signal window: simulated with zero trades,
    # so by design there is no per-symbol row at all (nothing to default).
    sessions = pd.bdate_range(end="2026-10-02", periods=120)
    idx_utc = pd.DatetimeIndex(
        [pd.Timestamp(d.date(), tz="Asia/Kolkata").tz_convert("UTC") for d in sessions]
    )
    frame = pd.DataFrame(
        {
            "open": 100.0,
            "high": 100.0,
            "low": 100.0,
            "close": 100.0,
            "volume": 1_000_000.0,
        },
        index=idx_utc,
    )
    frame["_sess"] = w42._ist_session_dates(frame)
    frame = frame.sort_index()
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    monkeypatch.setattr(w42, "fetch_daily", lambda sym: frame.copy())
    out = w42.AccumBreakoutStrategy().run(["AAA"], days=400, params={})
    assert out["results"] == []
    assert out["totals"]["trades"] == 0
    assert out["totals"]["stocks_tested"] == 1
