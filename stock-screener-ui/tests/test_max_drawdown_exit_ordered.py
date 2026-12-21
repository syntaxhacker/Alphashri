"""Max drawdown follows the UI equity curve's exit order.

The backend must order trades by parsed exit timestamp ascending, with
untimed trades last (stable input order), exactly like the FE
``deriveEquityCurve`` / ``tradePnlInExitOrder`` sort. Sorting raw strings put
untimed trades ("" key) first, so Summary and Equity could disagree on MaxDD.
"""

import pytest

from backtest.stats import compute_stats

pytestmark = pytest.mark.unit


def _trade(net, **kw):
    return {"gross_pnl": net, "trading_costs": 0.0, "net_pnl": net, **kw}


class TestMaxDrawdownExitOrder:
    def test_untimed_trade_sorts_last_not_first(self):
        # Input order: untimed -200, then -200 @ Jan 2, then +50 @ Jan 3.
        # FE order (-200, +50, -200): equity -200, -150, -350 -> MaxDD 350.
        # Raw-string order ("" first: -200, -200, +50): MaxDD 400.
        trades = [
            _trade(-200),
            _trade(-200, exit_time="2024-01-02T10:00"),
            _trade(50, exit_time="2024-01-03T10:00"),
        ]
        mdd = compute_stats(trades)["max_drawdown"]
        assert mdd["abs_inr"] == 350.0
        assert mdd["pct"] is None  # peak never rose above 0
        assert mdd["peak_inr"] == 0.0

    def test_untimed_tail_matches_equity_curve_pct(self):
        # FE order: +100 (peak 100), -80, untimed -50 -> trough -30, MaxDD 130.
        # Raw-string order put the untimed -50 first: MaxDD 80.
        trades = [
            _trade(-50),
            _trade(100, exit_time="2024-01-01T10:00"),
            _trade(-80, exit_time="2024-01-02T10:00"),
        ]
        mdd = compute_stats(trades)["max_drawdown"]
        assert mdd == {"abs_inr": 130.0, "pct": 130.0, "peak_inr": 100.0}

    def test_untimed_trades_keep_input_order_at_the_tail(self):
        # Three untimed trades in input order: -200, +50, -200 -> MaxDD 350.
        # Any reordering (e.g. +50 first) would give 400.
        trades = [_trade(-200), _trade(50), _trade(-200)]
        assert compute_stats(trades)["max_drawdown"]["abs_inr"] == 350.0

    def test_exit_date_only_counts_as_timed(self):
        # exit_date is a timestamp for ordering, so it must not land in the
        # untimed tail behind real exit times from an earlier day.
        trades = [
            _trade(-100, exit_time="2024-01-05T10:00"),
            _trade(200, exit_date="2024-01-01"),
            _trade(-50),
        ]
        # Order: +200 (peak 200), -100 (dd 100), untimed -50 (dd 150).
        assert compute_stats(trades)["max_drawdown"] == {
            "abs_inr": 150.0, "pct": 75.0, "peak_inr": 200.0,
        }
