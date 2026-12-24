"""Property tests for backtest accounting: fees, rounding and the equity ledger.

A trade row is a ledger entry, so the recorded fields must add up to the
paisa: ``gross_pnl - trading_costs == net_pnl`` and
``total_costs == buy + sell``. The aggregate equity curve is exit-ordered
cumulative net, so its final value is the aggregate ``net_pnl`` and its
drawdown is reproducible from the rows.

Known limit (pinned, not fixed): ``costs.calculate_trading_costs`` rounds each
leg *and* the unrounded total, so ``total_costs`` can differ from
``buy_costs + sell_costs`` by one paisa, and a trade row can likewise round
gross, costs and net independently. The candle adapters' legacy-parity goldens
encode exactly that arithmetic, so aligning the rounding is a parity change,
not a local fix - these tests assert the discrepancy never exceeds one paisa.

Quantities come in both shapes the producers emit: whole shares and
lot-derived totals (``lots * lot_size``, e.g. options), plus fractional
quantities some research paths pass through.
"""

from datetime import datetime, timedelta

import pytest
from hypothesis import HealthCheck, given, settings, strategies as st

from backtest import costs
from backtest.candle_engine import build_trade_record
from backtest.stats import compute_stats

pytestmark = pytest.mark.unit

H = settings(
    max_examples=150,
    deadline=None,
    suppress_health_check=[HealthCheck.too_slow],
)

PRICE = st.floats(min_value=0.5, max_value=50_000, allow_nan=False, allow_infinity=False)
QTY = st.one_of(
    st.integers(min_value=1, max_value=10_000),
    st.floats(min_value=0.01, max_value=500, allow_nan=False, allow_infinity=False),
)
SIDE = st.sampled_from(["LONG", "SHORT"])
ENTRY = datetime(2026, 1, 5, 9, 15)


def _net(trade: dict) -> float:
    return trade["gross_pnl"] - trade["trading_costs"]


# ---------------------------------------------------------------------------
# Fees
# ---------------------------------------------------------------------------
@given(PRICE, PRICE, QTY)
@H
def test_cost_breakdown_reconciles_with_total(entry, exit_, qty):
    """total_costs equals buy + sell to the paisa (double rounding: <= 1 paisa)."""
    r = costs.calculate_trading_costs(entry, exit_, qty)
    assert abs(r["total_costs"] - (r["buy_costs"] + r["sell_costs"])) <= 0.011
    assert r["total_costs"] >= 0


@given(PRICE, PRICE, QTY)
@H
def test_both_legs_are_charged(entry, exit_, qty):
    """A round trip pays the buy leg and the sell leg - never one of them."""
    from hypothesis import assume

    assume(min(entry, exit_) * qty >= 100.0)  # below ~₹100 turnover a leg rounds to ₹0
    r = costs.calculate_trading_costs(entry, exit_, qty)
    assert r["buy_costs"] > 0
    assert r["sell_costs"] > 0


@given(PRICE, PRICE, QTY)
@H
def test_short_charges_the_same_schedule_with_legs_swapped(entry, exit_, qty):
    """SHORT(e, x) is LONG(x, e): STT lands on the sell (entry) leg."""
    assert costs.calculate_trading_costs(entry, exit_, qty, side="SHORT") == \
        costs.calculate_trading_costs(exit_, entry, qty, side="LONG")


@given(PRICE, PRICE)
@H
def test_zero_quantity_is_free(entry, exit_):
    r = costs.calculate_trading_costs(entry, exit_, 0)
    assert r["total_costs"] == 0 and r["buy_costs"] == 0 and r["sell_costs"] == 0


# ---------------------------------------------------------------------------
# Trade rows / quantity
# ---------------------------------------------------------------------------
@given(PRICE, PRICE, QTY, SIDE, st.integers(min_value=0, max_value=400))
@H
def test_trade_record_reconciles(entry, exit_, qty, side, hold_min):
    rec = build_trade_record(
        entry, exit_, ENTRY, ENTRY + timedelta(minutes=hold_min), qty, side, "TP"
    )
    raw_gross = (exit_ - entry) * qty if side != "SHORT" else (entry - exit_) * qty
    assert rec["quantity"] == qty
    assert rec["gross_pnl"] == pytest.approx(round(raw_gross, 2), abs=1e-9)
    assert rec["trading_costs"] == \
        costs.calculate_trading_costs(entry, exit_, qty, side=side)["total_costs"]
    # The row adds up to the paisa (independent rounding can cost one).
    assert abs(rec["net_pnl"] - (rec["gross_pnl"] - rec["trading_costs"])) <= 0.011
    assert rec["hold_duration_minutes"] == hold_min


@given(PRICE, PRICE, st.integers(min_value=1, max_value=50), st.integers(min_value=1, max_value=75), SIDE)
@H
def test_lot_derived_quantity_is_exact(entry, exit_, lots, lot, side):
    """Options-style sizing: qty is lots*lot and P&L scales with it."""
    qty = lots * lot
    rec = build_trade_record(
        entry, exit_, ENTRY, ENTRY + timedelta(minutes=30), qty, side, "TP"
    )
    points = (exit_ - entry) if side != "SHORT" else (entry - exit_)
    assert rec["quantity"] == qty
    assert rec["gross_pnl"] == pytest.approx(round(points * qty, 2), abs=1e-9)


def test_known_legacy_double_rounding_is_within_a_paisa():
    """Pins the legacy arithmetic: legs 4.51 + 2.75 vs total 7.27.

    Aligning this would shift every parity golden by a paisa; it is a parity
    decision, so the test only proves the gap stays at one paisa.
    """
    r = costs.calculate_trading_costs(1073.88, 430.19, 10)
    assert (r["buy_costs"], r["sell_costs"], r["total_costs"]) == (4.51, 2.75, 7.27)
    assert abs(r["total_costs"] - (r["buy_costs"] + r["sell_costs"])) <= 0.01


def test_known_legacy_trade_row_rounding_is_within_a_paisa():
    """Pins the legacy row: gross -369.26, costs 0.29, net -369.56.

    The stored net is one paisa off the row's own gross - costs because each
    field rounds independently; backtest.stats re-derives net from gross and
    costs, so the aggregate never inherits the paisa.
    """
    rec = build_trade_record(
        1995.19, 518.13, ENTRY, ENTRY + timedelta(minutes=5), 0.25, "LONG", "TP"
    )
    assert rec["gross_pnl"] == -369.26
    assert rec["trading_costs"] == 0.29
    assert rec["net_pnl"] == -369.56
    assert abs(rec["net_pnl"] - (rec["gross_pnl"] - rec["trading_costs"])) <= 0.01


def test_zero_quantity_row_is_flat():
    rec = build_trade_record(100.0, 120.0, ENTRY, ENTRY + timedelta(minutes=5), 0, "LONG", "EOD")
    assert (rec["quantity"], rec["gross_pnl"], rec["trading_costs"], rec["net_pnl"]) == (0, 0.0, 0.0, 0.0)
    assert rec["net_pnl_pct"] == 0.0


def test_negative_quantity_is_booked_as_magnitude():
    """A signed qty is a direction hint: the row keeps the magnitude only."""
    pos = build_trade_record(100.0, 110.0, ENTRY, ENTRY + timedelta(minutes=5), 100, "LONG", "TP")
    neg = build_trade_record(100.0, 110.0, ENTRY, ENTRY + timedelta(minutes=5), -100, "LONG", "TP")
    assert neg["quantity"] == 100
    assert neg["gross_pnl"] == pos["gross_pnl"]
    assert neg["net_pnl"] == pos["net_pnl"]


def test_exit_before_entry_keeps_negative_hold_for_the_validator_to_reject():
    """The builder is arithmetic-only; validate_trades is the gate."""
    from backtest.adapters import validate_trades

    rec = build_trade_record(
        100.0, 90.0, ENTRY, ENTRY - timedelta(minutes=30), 10, "LONG", "TP",
    )
    assert rec["hold_duration_minutes"] == -30
    with pytest.raises(ValueError, match="is before entry time"):
        validate_trades([rec], "orb")


# ---------------------------------------------------------------------------
# Aggregate equity ledger
# ---------------------------------------------------------------------------
@given(st.lists(
    st.tuples(PRICE, PRICE, QTY, SIDE, st.integers(min_value=0, max_value=400)),
    max_size=20,
))
@H
def test_stats_equity_ledger_reconciles(rows):
    trades = [
        build_trade_record(
            entry, exit_, ENTRY, ENTRY + timedelta(minutes=hold_min), qty, side, "TP"
        )
        for entry, exit_, qty, side, hold_min in rows
    ]
    stats = compute_stats(trades, include_costs=True)
    nets = [_net(t) for t in trades]

    assert stats["trades"] == len(trades)
    assert stats["wins"] + stats["losses"] + stats["breakeven"] == len(trades)
    assert stats["net_pnl"] == pytest.approx(sum(nets), abs=0.011)
    assert stats["total_costs"] == pytest.approx(
        sum(t["trading_costs"] for t in trades), abs=0.011
    )

    # Equity curve: exit-ordered cumulative net (ties keep input order).
    order = sorted(range(len(trades)), key=lambda i: (trades[i]["exit_time"], i))
    equity = peak = max_dd = 0.0
    peak_at_dd = 0.0
    for i in order:
        equity += nets[i]
        if equity > peak:
            peak = equity
        if peak - equity > max_dd:
            max_dd = peak - equity
            peak_at_dd = peak

    assert equity == pytest.approx(stats["net_pnl"], abs=0.011)  # final equity
    assert stats["max_drawdown"]["abs_inr"] == pytest.approx(max_dd, abs=0.011)
    peak_inr = peak_at_dd if max_dd > 0 else peak
    expected_pct = (max_dd / peak_inr * 100) if peak_inr > 0 else None
    if expected_pct is None:
        assert stats["max_drawdown"]["pct"] is None
    else:
        assert stats["max_drawdown"]["pct"] == pytest.approx(expected_pct, abs=1e-9)
