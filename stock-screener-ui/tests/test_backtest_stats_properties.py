"""Property tests for ``backtest/stats.py`` summary statistics.

Each statistic is checked against an independent numpy/pandas reference on
randomised trade sequences, plus the degenerate sequences where a ratio has
no denominator (empty, all wins, all losses, all breakeven, one trade).

The definitions pinned by ``compute_stats`` (module docstring) are:

* ``win_rate`` = wins / (wins + losses) * 100 -- breakeven is NOT a loss and
  is NOT in the denominator;
* ``net_pnl`` / ``gross_profit`` / ``gross_loss`` / ``avg_win`` / ``avg_loss``
  / ``profit_factor`` / ``expectancy`` are recomputed from ``gross - costs``
  under ``include_costs`` (never a stored ``net_pnl``);
* ``max_drawdown`` is over the exit-ordered closed-trade cumulative curve,
  starting from an initial peak of 0 (there is no intra-trade equity in a
  backtest -- trades are realised rows);
* ``sharpe_ratio`` is per-trade ``mean / sample_std``, unannualised.
"""

import math
from datetime import datetime

import numpy as np
import pandas as pd
import pytest
from hypothesis import given, settings, strategies as st

from backtest.stats import compute_stats

pytestmark = pytest.mark.unit

H = settings(max_examples=120, deadline=None)

MONEY = st.floats(min_value=-1e6, max_value=1e6, allow_nan=False, allow_infinity=False)
COSTS = st.floats(min_value=0.0, max_value=1e4, allow_nan=False, allow_infinity=False)
STAMP = st.datetimes(min_value=datetime(2020, 1, 1), max_value=datetime(2027, 1, 1))
EXIT_TIME = st.one_of(st.none(), STAMP.map(lambda d: d.isoformat()), STAMP.map(lambda d: d.strftime("%Y-%m-%d")))
ENTRY_PRICE = st.one_of(st.none(), st.floats(min_value=0.5, max_value=50_000, allow_nan=False, allow_infinity=False))
QUANTITY = st.one_of(st.none(), st.integers(min_value=0, max_value=10_000))


@st.composite
def trade(draw):
    """A loose trade row: gross/costs always, the rest in the shapes producers emit."""
    gross = draw(MONEY)
    costs = draw(COSTS)
    out = {"gross_pnl": gross, "trading_costs": costs}
    exit_time = draw(EXIT_TIME)
    if exit_time is not None:
        out["exit_time"] = exit_time
    entry = draw(ENTRY_PRICE)
    qty = draw(QUANTITY)
    if entry is not None:
        out["entry_price"] = entry
    if qty is not None:
        out["quantity"] = qty
    if draw(st.booleans()):
        out["exit_reason"] = draw(st.sampled_from(["TP", "SL", "EOD", "MAX_HOLDING"]))
    if draw(st.booleans()):
        out["side"] = draw(st.sampled_from(["LONG", "SHORT", "SELL"]))
    if draw(st.booleans()):
        out["hold_duration_minutes"] = draw(st.integers(min_value=0, max_value=600))
    return out


TRADES = st.lists(trade(), max_size=25)


def _nets(trades, include_costs=True):
    """Per-trade canonical net, computed straight from the rows with numpy."""
    if not trades:
        return np.array([], dtype=float)
    gross = np.array([float(t["gross_pnl"]) for t in trades], dtype=float)
    costs = np.array([float(t.get("trading_costs", 0.0)) for t in trades], dtype=float)
    return gross - costs if include_costs else gross


def _exit_time(t):
    raw = t.get("exit_time") or t.get("exit_date")
    if raw is None:
        return pd.NaT
    stamp = pd.Timestamp(raw)
    return stamp.tz_localize("Asia/Kolkata") if stamp.tz is None else stamp.tz_convert("Asia/Kolkata")


def _reference_drawdown(trades, include_costs=True):
    """Max drawdown over the exit-ordered curve, via a pandas cummax."""
    nets = _nets(trades, include_costs)
    if nets.size == 0:
        return 0.0, None, 0.0
    frame = pd.DataFrame(
        {"net": nets, "exit": [_exit_time(t) for t in trades], "order": np.arange(nets.size)}
    ).sort_values(["exit", "order"], na_position="last", kind="mergesort")
    equity = frame["net"].cumsum().to_numpy()
    peak = np.maximum.accumulate(np.concatenate([[0.0], equity]))[1:]
    drawdown = peak - equity
    worst = float(drawdown.max())
    if worst <= 0:
        return 0.0, (0.0 if peak[-1] > 0 else None), float(peak[-1])
    i = int(np.argmax(drawdown))
    peak_at = float(peak[i])
    return worst, (worst / peak_at * 100.0 if peak_at > 0 else None), peak_at


@given(TRADES)
@H
def test_counts_partition_and_win_rate_excludes_breakeven(trades):
    stats = compute_stats(trades)
    nets = _nets(trades)
    wins = int((nets > 0).sum())
    losses = int((nets < 0).sum())
    breakeven = int((nets == 0).sum())

    assert stats["trades"] == stats["total_trades"] == len(trades)
    assert (stats["wins"], stats["losses"], stats["breakeven"]) == (wins, losses, breakeven)
    assert stats["breakeven_trades"] == breakeven
    assert stats["wins"] + stats["losses"] + stats["breakeven"] == len(trades)
    decided = wins + losses
    expected = wins / decided * 100 if decided else 0.0
    assert stats["win_rate"] == pytest.approx(expected, abs=1e-12)


@given(TRADES)
@H
def test_pnl_sums_averages_and_ratios(trades):
    stats = compute_stats(trades)
    nets = _nets(trades)
    wins, losses = nets[nets > 0], nets[nets < 0]
    gp, gl = float(wins.sum()), float(-losses.sum())

    assert stats["net_pnl"] == pytest.approx(float(nets.sum()), abs=0.011)
    assert stats["gross_profit"] == pytest.approx(gp, abs=0.011)
    assert stats["gross_loss"] == pytest.approx(gl, abs=0.011)
    assert stats["expectancy"] == pytest.approx(float(nets.mean()) if nets.size else 0.0, abs=0.011)
    assert stats["avg_win"] == pytest.approx(float(wins.mean()) if wins.size else 0.0, abs=0.011)
    assert stats["avg_loss"] == pytest.approx(float(losses.mean()) if losses.size else 0.0, abs=0.011)

    if gl > 0:
        assert stats["profit_factor"] == pytest.approx(gp / gl, rel=1e-12)
    elif gp > 0:
        assert stats["profit_factor"] is None  # inf is reported as None
    else:
        assert stats["profit_factor"] == 0.0


@given(TRADES)
@H
def test_max_drawdown_matches_exit_ordered_reference(trades):
    stats = compute_stats(trades)["max_drawdown"]
    worst, pct, peak = _reference_drawdown(trades)
    assert stats["abs_inr"] == pytest.approx(worst, abs=0.011)
    assert stats["peak_inr"] == pytest.approx(peak, abs=0.011)
    if pct is None:
        assert stats["pct"] is None
    else:
        assert stats["pct"] == pytest.approx(pct, abs=1e-9)


@given(TRADES)
@H
def test_sharpe_is_per_trade_mean_over_sample_std(trades):
    stats = compute_stats(trades)
    nets = _nets(trades)
    if nets.size < 2 or float(np.std(nets, ddof=1)) == 0.0:
        assert stats["sharpe_ratio"] is None
    else:
        expected = float(nets.mean()) / float(np.std(nets, ddof=1))
        assert stats["sharpe_ratio"] == pytest.approx(expected, rel=1e-9)


@given(TRADES)
@H
def test_net_pnl_pct_is_net_over_entry_notional(trades):
    stats = compute_stats(trades)
    notional = sum(
        abs(float(t["entry_price"]) * float(t["quantity"]))
        for t in trades
        if t.get("entry_price") is not None and t.get("quantity") is not None
    )
    nets = _nets(trades)
    expected = round(float(nets.sum()) / notional * 100, 2) if notional > 0 else 0.0
    assert stats["net_pnl_pct"] == pytest.approx(expected, abs=0.011)


@given(TRADES)
@H
def test_include_costs_toggle_is_exactly_the_cost_delta(trades):
    inc = compute_stats(trades, include_costs=True)
    exc = compute_stats(trades, include_costs=False)
    costs = sum(float(t.get("trading_costs", 0.0)) for t in trades)
    assert inc["net_pnl"] == pytest.approx(exc["net_pnl"] - costs, abs=0.011)
    assert inc["total_costs"] == pytest.approx(costs, abs=0.011)
    assert exc["total_costs"] == 0.0
    # Same exit order -> same rupee drawdown path shape under either net set.
    assert inc["trades"] == exc["trades"]


@given(TRADES)
@H
def test_edge_buckets_partition_every_dimension(trades):
    stats = compute_stats(trades)
    for dim in ("by_side", "by_hour", "by_weekday", "by_hold", "by_exit_reason"):
        buckets = stats["edge"][dim]
        assert sum(b["count"] for b in buckets) <= len(trades)
        for b in buckets:
            assert b["wins"] + b["losses"] + b["breakeven"] == b["count"]
            decided = b["wins"] + b["losses"]
            expected_wr = b["wins"] / decided * 100 if decided else 0.0
            assert b["win_rate_pct"] == pytest.approx(expected_wr, abs=1e-12)
    # The side dimension covers every row (a missing side defaults to LONG).
    assert sum(b["count"] for b in stats["edge"]["by_side"]) == len(trades)


# ---------------------------------------------------------------------------
# Degenerate sequences: every ratio must have a defined answer, never a crash
# ---------------------------------------------------------------------------
def _trade(gross, costs=0.0, **kw):
    return {"gross_pnl": gross, "trading_costs": costs, **kw}


class TestDegenerateSequences:
    def test_empty(self):
        s = compute_stats([])
        assert (s["trades"], s["wins"], s["losses"], s["breakeven"]) == (0, 0, 0, 0)
        assert (s["win_rate"], s["net_pnl"], s["expectancy"]) == (0.0, 0.0, 0.0)
        assert (s["avg_win"], s["avg_loss"], s["profit_factor"]) == (0.0, 0.0, 0.0)
        assert s["sharpe_ratio"] is None
        assert s["max_drawdown"] == {"abs_inr": 0.0, "pct": None, "peak_inr": 0.0}
        assert s["net_pnl_pct"] == 0.0

    def test_all_wins_profit_factor_is_infinite_represented_as_none(self):
        s = compute_stats([_trade(10), _trade(20), _trade(30)])
        assert (s["wins"], s["losses"], s["breakeven"]) == (3, 0, 0)
        assert s["profit_factor"] is None
        assert s["gross_loss"] == 0.0 and s["avg_loss"] == 0.0
        assert s["win_rate"] == 100.0
        assert s["max_drawdown"]["abs_inr"] == 0.0
        assert s["max_drawdown"]["pct"] == 0.0
        assert s["max_drawdown"]["peak_inr"] == 60.0

    def test_all_losses(self):
        s = compute_stats([_trade(-10), _trade(-30), _trade(-20)])
        assert (s["wins"], s["losses"], s["breakeven"]) == (0, 3, 0)
        assert s["profit_factor"] == 0.0
        assert s["gross_profit"] == 0.0 and s["avg_win"] == 0.0
        assert s["win_rate"] == 0.0
        assert s["max_drawdown"]["abs_inr"] == 60.0
        assert s["max_drawdown"]["pct"] is None  # peak never rose above 0
        assert s["max_drawdown"]["peak_inr"] == 0.0
        assert s["sharpe_ratio"] == pytest.approx(
            float(np.mean([-10, -30, -20])) / float(np.std([-10, -30, -20], ddof=1))
        )

    def test_all_breakeven(self):
        s = compute_stats([_trade(0), _trade(0)])
        assert (s["wins"], s["losses"], s["breakeven"]) == (0, 0, 2)
        assert s["win_rate"] == 0.0
        assert s["profit_factor"] == 0.0
        assert s["sharpe_ratio"] is None  # zero dispersion
        assert s["max_drawdown"] == {"abs_inr": 0.0, "pct": None, "peak_inr": 0.0}

    @pytest.mark.parametrize("gross", [10.0, -10.0, 0.0])
    def test_one_trade_has_no_sharpe(self, gross):
        s = compute_stats([_trade(gross)])
        assert s["trades"] == 1
        assert s["sharpe_ratio"] is None

    def test_breakeven_is_not_counted_as_a_loss(self):
        s = compute_stats([_trade(10), _trade(0), _trade(-5)])
        assert (s["wins"], s["losses"], s["breakeven"]) == (1, 1, 1)
        assert s["win_rate"] == pytest.approx(50.0)  # not 33.3

    def test_mixed_sequence(self):
        s = compute_stats([_trade(100), _trade(-50), _trade(0), _trade(25)])
        assert s["trades"] == 4
        assert s["expectancy"] == 18.75
        assert s["avg_win"] == 62.5
        assert s["avg_loss"] == -50.0
        assert s["profit_factor"] == pytest.approx(125 / 50)

    def test_open_position_without_exit_is_last_in_the_drawdown_path(self):
        # Timed +100 then -80, and an untimed open row -50 at the tail:
        # peak 100 -> trough -30, MaxDD 130. If the untimed row sorted first
        # the path would be -50, +50, -30 -> MaxDD 80.
        s = compute_stats([
            _trade(-50),
            _trade(100, exit_time="2026-01-05T10:00"),
            _trade(-80, exit_time="2026-01-06T10:00"),
        ])
        assert s["max_drawdown"] == {"abs_inr": 130.0, "pct": 130.0, "peak_inr": 100.0}

    def test_zero_notional_reports_zero_percent(self):
        s = compute_stats([_trade(100, entry_price=0.0, quantity=100)])
        assert s["net_pnl_pct"] == 0.0

    def test_max_drawdown_pct_is_anchored_to_the_deepest_rupee_trough(self):
        # +100 (peak 100), -10 (10% dd), +1000 (peak 1090), -100 (₹100 dd).
        # The deepest ₹ drawdown is 100 at peak 1090 -> 9.17%, even though the
        # worst *percentage* drawdown on the curve was 10% at peak 100.
        s = compute_stats([_trade(100), _trade(-10), _trade(1000), _trade(-100)])
        mdd = s["max_drawdown"]
        assert mdd["abs_inr"] == 100.0
        assert mdd["peak_inr"] == 1090.0
        assert mdd["pct"] == pytest.approx(100 / 1090 * 100)

    def test_permutation_of_input_order_does_not_change_summary(self):
        trades = [
            _trade(10, exit_time="2026-01-01T10:00"),
            _trade(-5, exit_time="2026-01-02T10:00"),
            _trade(0, exit_time="2026-01-03T10:00"),
            _trade(7, exit_time="2026-01-04T10:00"),
        ]
        a = compute_stats(trades)
        b = compute_stats(list(reversed(trades)))
        for key in ("trades", "wins", "losses", "breakeven", "win_rate", "net_pnl",
                    "gross_profit", "gross_loss", "profit_factor", "expectancy",
                    "avg_win", "avg_loss", "max_drawdown", "sharpe_ratio", "net_pnl_pct"):
            assert a[key] == b[key], key
