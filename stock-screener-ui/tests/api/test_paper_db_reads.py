"""DB-read performance and payload-parity tests for the paper API.

Locks in two request-path wins:
- the activity feed projects only the Trade columns it reads (no full row);
- the portfolio daily rollup is one aggregate query instead of two.

Parity is proved against the old computation on the same seeded rows, not
against a mock shape.
"""

from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import event, func
from sqlalchemy.orm import sessionmaker

import config
from db.models import BotConfig, Trade as TradeModel


@pytest.fixture
def paper_db(test_db_engine, monkeypatch):
    """Session factory bound to an isolated in-memory DB, patched app-wide."""
    Session = sessionmaker(bind=test_db_engine)
    monkeypatch.setattr("db.database.SessionLocal", Session)
    return Session


def _today_bounds():
    start = datetime.now(config.IST).replace(hour=0, minute=0, second=0, microsecond=0)
    return start, start.replace(hour=23, minute=59, second=59)


def _make_trade(
    user_id,
    symbol,
    *,
    exit_time,
    side="BUY",
    quantity=10,
    entry_price=100.0,
    exit_price=101.0,
    pnl=10.0,
    net_pnl=8.0,
    strategy_name="S1",
    exit_reason="TP",
):
    return TradeModel(
        user_id=user_id,
        strategy_id=1,
        strategy_name=strategy_name,
        symbol=symbol,
        side=side,
        quantity=quantity,
        entry_price=entry_price,
        entry_time=exit_time - timedelta(minutes=25),
        exit_price=exit_price,
        exit_time=exit_time,
        pnl=pnl,
        pnl_pct=1.0,
        costs=2.0,
        net_pnl=net_pnl,
        exit_reason=exit_reason,
        is_test=False,
        source="live",
    )


# ---------------------------------------------------------------------------
# Activity feed: column projection + field-by-field payload parity
# ---------------------------------------------------------------------------

def _old_activity_events(trades):
    """The pre-change event mapping, fed by full ORM Trade rows."""
    events = []
    for t in trades:
        direction = "LONG" if t.side.upper() == "BUY" else "SHORT"
        events.append({
            "type": "trade_exit",
            "timestamp": str(t.exit_time) if t.exit_time else "",
            "symbol": t.symbol,
            "side": t.side,
            "direction": direction,
            "quantity": t.quantity,
            "entry_price": t.entry_price,
            "exit_price": t.exit_price,
            "pnl": t.pnl,
            "pnl_pct": t.pnl_pct,
            "net_pnl": t.net_pnl,
            "exit_reason": t.exit_reason or "",
            "strategy_name": t.strategy_name or "",
            "hold_duration_minutes": (
                int((t.exit_time - t.entry_time).total_seconds() / 60)
                if t.exit_time and t.entry_time else 0
            ),
            "trade_id": f"TRADE-{t.id:06d}",
        })
    return events


@pytest.mark.unit
def test_activity_feed_projects_columns_and_matches_full_row_payload(
    paper_db, test_db_engine
):
    from api.paper import activity

    activity._in_memory_events.clear()
    user_id = 9101
    base = _today_bounds()[0] + timedelta(hours=11)

    with paper_db() as db:
        db.add_all([
            _make_trade(user_id, "AAA", exit_time=base),
            _make_trade(
                user_id, "BBB", exit_time=base + timedelta(minutes=5),
                side="SELL", pnl=-4.0, net_pnl=-6.0, strategy_name="S2",
            ),
            _make_trade(
                user_id, "CCC", exit_time=base + timedelta(minutes=10),
                exit_reason=None, pnl=0.0, net_pnl=0.0,
            ),
        ])
        db.commit()
        # Old path: full ORM rows -> old mapping (also the parity reference).
        full_rows = (
            db.query(TradeModel)
            .filter(
                TradeModel.user_id == user_id,
                TradeModel.is_test == False,
                TradeModel.exit_time.isnot(None),
            )
            .filter(TradeModel.exit_time >= datetime.now(config.IST) - timedelta(days=7))
            .order_by(TradeModel.exit_time.desc())
            .limit(100)
            .all()
        )
        expected = sorted(
            _old_activity_events(full_rows),
            key=lambda e: e["timestamp"],
            reverse=True,
        )

    statements = []

    def _capture(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith("SELECT") and "FROM trades" in statement:
            statements.append(statement)

    event.listen(test_db_engine, "before_cursor_execute", _capture)
    try:
        payload = activity.get_activity_feed(user=SimpleNamespace(id=user_id), limit=50)
    finally:
        event.remove(test_db_engine, "before_cursor_execute", _capture)

    # Payload parity: every field of every event equals the full-row path.
    assert payload["events"] == expected
    assert payload["total"] == len(expected)
    assert "degraded" not in payload

    # Projection: one narrow SELECT, strictly fewer columns than the row.
    assert len(statements) == 1, statements
    select_list = statements[0].split("FROM trades")[0].replace("SELECT", "", 1)
    selected = [part.split(" AS ")[-1].strip() for part in select_list.split(",")]
    expected_columns = {
        "trades_id", "trades_symbol", "trades_side", "trades_quantity",
        "trades_entry_price", "trades_exit_price", "trades_entry_time",
        "trades_exit_time", "trades_pnl", "trades_pnl_pct",
        "trades_net_pnl", "trades_exit_reason", "trades_strategy_name",
    }
    assert set(selected) == expected_columns
    assert len(selected) < len(TradeModel.__table__.columns)
    for dropped in ("trades_user_id", "trades_stop_loss", "trades_notes", "trades_source"):
        assert dropped not in selected


# ---------------------------------------------------------------------------
# Portfolio rollup: 2 aggregate queries -> 1, identical derived response
# ---------------------------------------------------------------------------

@pytest.mark.unit
@pytest.mark.parametrize("case", ["empty", "one_today", "mixed"])
def test_portfolio_rollup_single_query_and_matches_two_query_values(
    paper_db, test_db_engine, case
):
    from api.paper.portfolio import get_portfolio
    from trading import paper_trader as paper_trader_mod

    user_id = {"empty": 9200, "one_today": 9201, "mixed": 9202}[case]
    paper_trader_mod._paper_traders.pop(user_id, None)
    today_start, _ = _today_bounds()
    noon_today = today_start + timedelta(hours=12)

    with paper_db() as db:
        if case == "one_today":
            db.add(_make_trade(user_id, "AAA", exit_time=noon_today))
        elif case == "mixed":
            db.add_all([
                _make_trade(user_id, "AAA", exit_time=noon_today, pnl=10.0, net_pnl=8.0),
                _make_trade(user_id, "BBB", exit_time=noon_today - timedelta(hours=1), pnl=-4.0, net_pnl=-6.0),
                _make_trade(user_id, "CCC", exit_time=today_start - timedelta(days=3), pnl=20.0, net_pnl=18.0),
                _make_trade(user_id, "DDD", exit_time=today_start - timedelta(days=1), pnl=-5.0, net_pnl=-7.0),
            ])
            db.add(BotConfig(
                user_id=user_id, name=f"perf-bot-{user_id}", is_active=True,
                max_total_positions=10, max_total_capital_pct=0.80,
                max_daily_loss_pct=0.02,
            ))
        db.commit()

        # The old two-query formulation on the same rows.
        today_row = db.query(
            func.count(TradeModel.id),
            func.coalesce(func.sum(TradeModel.net_pnl), 0.0),
        ).filter(
            TradeModel.user_id == user_id,
            TradeModel.is_test == False,
            TradeModel.exit_time >= today_start,
            TradeModel.exit_time <= today_start.replace(hour=23, minute=59, second=59),
        ).one()
        before_val = db.query(
            func.coalesce(func.sum(TradeModel.net_pnl), 0.0)
        ).filter(
            TradeModel.user_id == user_id,
            TradeModel.is_test == False,
            TradeModel.exit_time < today_start,
        ).scalar()
    old_today_net = float(today_row[1] or 0)
    old_before_net = float(before_val or 0)

    # Warm the cached trader so its one-time trade-counter SELECT is outside
    # the measured window (both before and after code run it once).
    from trading.paper_trader import get_paper_trader
    get_paper_trader(user_id)

    statements = []

    def _capture(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(test_db_engine, "before_cursor_execute", _capture)
    try:
        payload = get_portfolio(user=SimpleNamespace(id=user_id))
    finally:
        event.remove(test_db_engine, "before_cursor_execute", _capture)

    aggregate_selects = [
        s for s in statements
        if "FROM trades" in s and ("sum(" in s.lower() or "count(" in s.lower())
    ]
    # One aggregate scan; the old code issued two (today + before today).
    assert len(aggregate_selects) == 1, aggregate_selects

    initial = payload["initial_capital"]
    assert payload["realized_pnl_today_net"] == round(old_today_net, 2)
    assert payload["realized_pnl_today"] == round(old_today_net, 2)
    assert payload["unrealized_pnl_net"] == 0.0
    assert payload["daily_pnl"] == round(old_today_net, 2)
    assert payload["day_start_total_value"] == round(initial + old_before_net, 2)
    expected_pct = (
        (old_today_net / (initial + old_before_net)) * 100
        if initial + old_before_net else 0.0
    )
    assert payload["daily_pnl_pct"] == pytest.approx(expected_pct)
    assert payload["max_daily_loss_pct"] == (0.02 if case == "mixed" else 0.03)
