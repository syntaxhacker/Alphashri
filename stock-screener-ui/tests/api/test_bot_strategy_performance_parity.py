"""Parity: GET /api/bots/{bot_id}/strategy-performance SQL GROUP BY vs Python.

The endpoint used to load every matching trade row and roll it up in Python.
It now returns one aggregate row per strategy. This module keeps the old
implementation verbatim as an oracle and asserts the response is equal on a
mixed trade set (wins, losses, breakeven, NULL P&L, test rows, other users,
stale exits) - except ``strategy_name``, where the old first-row pick was
arbitrary and the endpoint now pins ``MAX(name)`` (asserted explicitly with a
deliberately mixed-name strategy).

Float note: SQLite's ``SUM`` walks the group in index order while the old
Python ``sum`` walked the rows in query order. For the seeded values the two
orders agree bit-for-bit, so equality is exact; if a future engine change makes
the orders differ, only the money fields may need ``pytest.approx`` (counts and
win rates are ratios of integers and stay exact).
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import config

pytestmark = pytest.mark.unit

USER_ID = 7
OTHER_USER_ID = 8
BOT_ID = 1
BOT_UUID = "parity-bot-1"
EMPTY_BOT_ID = 2
EMPTY_BOT_UUID = "parity-bot-empty"
STRATEGY_IDS = (11, 12, 13, 14, 15)
UNATTACHED_STRATEGY_ID = 99


def _old_strategy_performance(db, bot_id: int, bot_uuid: str, user_id: int,
                              days: int, include_test: bool) -> dict:
    """Verbatim copy of the pre-GROUP-BY endpoint body (the oracle)."""
    from db.models import Trade as TradeModel
    from db.models import bot_strategies

    cutoff = datetime.now(config.IST) - timedelta(days=days)
    result = db.execute(
        bot_strategies.select().where(bot_strategies.c.bot_id == bot_id)
    ).fetchall()
    bot_strategy_ids = [row.strategy_id for row in result]

    trade_rows = (
        db.query(
            TradeModel.strategy_id,
            TradeModel.strategy_name,
            TradeModel.net_pnl,
            TradeModel.pnl,
            TradeModel.costs,
        )
        .filter(
            TradeModel.user_id == user_id,
            TradeModel.exit_time.isnot(None),
            TradeModel.exit_time >= cutoff,
            TradeModel.strategy_id.in_(bot_strategy_ids),
        )
    )
    if not include_test:
        trade_rows = trade_rows.filter(TradeModel.is_test == False)
    trade_rows = trade_rows.all()

    strat_trades = defaultdict(list)
    for t in trade_rows:
        strat_trades[t.strategy_id].append(t)

    bot_performance = {}
    for sid, sts in strat_trades.items():
        wins = [t for t in sts if (t.net_pnl or 0) > 0]
        losses = [t for t in sts if (t.net_pnl or 0) < 0]
        bot_performance[str(sid)] = {
            'strategy_id': sid,
            'strategy_name': sts[0].strategy_name,
            'trades': len(sts),
            'winners': len(wins),
            'losers': len(losses),
            'win_rate': round(len(wins) / len(sts) * 100, 2) if sts else 0,
            'total_pnl': round(sum(t.pnl or 0 for t in sts), 2),
            'net_pnl': round(sum(t.net_pnl or 0 for t in sts), 2),
            'total_costs': round(sum(t.costs or 0 for t in sts), 2),
            'avg_win': round(sum(t.net_pnl or 0 for t in wins) / len(wins), 2) if wins else 0,
            'avg_loss': round(sum(t.net_pnl or 0 for t in losses) / len(losses), 2) if losses else 0,
        }

    combined = {
        'total_trades': 0,
        'total_winners': 0,
        'total_losers': 0,
        'total_pnl': 0,
        'total_net_pnl': 0,
        'total_costs': 0,
        'test_trades': 0,
    }
    for perf in bot_performance.values():
        combined['total_trades'] += perf['trades']
        combined['total_winners'] += perf['winners']
        combined['total_losers'] += perf['losers']
        combined['total_pnl'] += perf.get('total_pnl', 0)
        combined['total_net_pnl'] += perf['net_pnl']
        combined['total_costs'] += perf['total_costs']
        combined['test_trades'] += perf.get('test_trades', 0)

    if combined['total_trades'] > 0:
        combined['win_rate'] = round(
            combined['total_winners'] / combined['total_trades'] * 100, 1
        )
    else:
        combined['win_rate'] = 0
    combined['has_test_data'] = combined['test_trades'] > 0

    return {"bot_id": bot_uuid, "by_strategy": bot_performance, "combined": combined}


@pytest.fixture(scope="module")
def seeded_engine():
    """In-memory DB: one bot with 5 strategies + a strategy-less bot."""
    from db.database import Base
    from db.models import User, Trade, BotConfig, StrategyConfig
    from db.models.bot import bot_strategies
    from tests.helpers.db import import_all_models

    import_all_models()
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)

    now = datetime.now(config.IST).replace(tzinfo=None)
    with engine.begin() as conn:
        conn.execute(User.__table__.insert(), [
            {"id": USER_ID, "email": "parity@example.test", "hashed_password": "x", "is_active": 1},
            {"id": OTHER_USER_ID, "email": "parity-other@example.test", "hashed_password": "x", "is_active": 1},
        ])
        conn.execute(BotConfig.__table__.insert(), [
            {"id": BOT_ID, "uuid": BOT_UUID, "user_id": USER_ID, "name": "ParityBot",
             "created_at": now, "updated_at": now},
            {"id": EMPTY_BOT_ID, "uuid": EMPTY_BOT_UUID, "user_id": USER_ID, "name": "NoStrategies",
             "created_at": now, "updated_at": now},
        ])
        conn.execute(StrategyConfig.__table__.insert(), [
            {"id": sid, "uuid": f"parity-strategy-{sid}", "name": f"Strategy{sid}",
             "strategy_type": "ORB", "created_at": now, "updated_at": now}
            for sid in (*STRATEGY_IDS, UNATTACHED_STRATEGY_ID)
        ])
        conn.execute(bot_strategies.insert(), [
            {"bot_id": BOT_ID, "strategy_id": sid,
             "max_positions": 3, "capital_allocation_pct": 0.2}
            for sid in STRATEGY_IDS
        ])

        def trade(i, *, strategy_id, strategy_name, net, pnl, costs,
                  exit_at=None, user_id=USER_ID, is_test=False):
            return {
                "uuid": f"parity-trade-{i:04d}",
                "user_id": user_id,
                "bot_id": BOT_ID,
                "strategy_id": strategy_id,
                "strategy_name": strategy_name,
                "symbol": "RELIANCE",
                "side": "BUY" if i % 2 else "SELL",
                "quantity": 1 + (i % 9),
                "entry_price": 100.0 + i,
                "entry_time": (exit_at or now) - timedelta(minutes=30 + i),
                "created_at": (exit_at or now) - timedelta(minutes=30 + i),
                "is_test": is_test,
                "exit_time": exit_at,
                "pnl": pnl,
                "pnl_pct": 0.5,
                "costs": costs,
                "net_pnl": net,
                "exit_reason": "TP" if (net or 0) > 0 else "SL",
                "source": "live",
            }

        recent = now - timedelta(days=2)
        rows = [
            # 11 "Alpha"/"Zeta" MIXED on purpose: the old rollup took the first
            # row in query order (no ORDER BY - arbitrary), the endpoint pins
            # MAX(name). The test below states that contract explicitly.
            trade(1, strategy_id=11, strategy_name="Alpha", net=10.5, pnl=12.0, costs=1.5, exit_at=recent),
            trade(2, strategy_id=11, strategy_name="Alpha", net=-4.25, pnl=-3.0, costs=1.25, exit_at=recent + timedelta(hours=1)),
            trade(3, strategy_id=11, strategy_name="Zeta", net=0.0, pnl=0.5, costs=0.5, exit_at=recent + timedelta(hours=2)),
            trade(4, strategy_id=11, strategy_name="Zeta", net=None, pnl=None, costs=None, exit_at=recent + timedelta(hours=3)),
            trade(5, strategy_id=11, strategy_name="Alpha", net=7.75, pnl=8.0, costs=0.25,
                  exit_at=recent + timedelta(hours=4), is_test=True),
            # Excluded: no exit, older than the 30-day cutoff, other user.
            trade(6, strategy_id=11, strategy_name="Alpha", net=99.0, pnl=99.0, costs=0.0, exit_at=None),
            trade(7, strategy_id=11, strategy_name="Alpha", net=99.0, pnl=99.0, costs=0.0,
                  exit_at=now - timedelta(days=40)),
            trade(8, strategy_id=11, strategy_name="Alpha", net=99.0, pnl=99.0, costs=0.0,
                  exit_at=recent, user_id=OTHER_USER_ID),
            # 12 "Beta": a single losing trade.
            trade(9, strategy_id=12, strategy_name="Beta", net=-100.0, pnl=-90.0, costs=10.0, exit_at=recent),
            # 13 "Gamma": all wins.
            trade(10, strategy_id=13, strategy_name="Gamma", net=1.5, pnl=2.0, costs=0.5, exit_at=recent),
            trade(11, strategy_id=13, strategy_name="Gamma", net=2.25, pnl=2.5, costs=0.25, exit_at=recent),
            trade(12, strategy_id=13, strategy_name="Gamma", net=3.0, pnl=3.0, costs=0.0, exit_at=recent),
            # 14 "Delta": all losses.
            trade(13, strategy_id=14, strategy_name="Delta", net=-1.5, pnl=-1.0, costs=0.5, exit_at=recent),
            trade(14, strategy_id=14, strategy_name="Delta", net=-2.25, pnl=-2.0, costs=0.25, exit_at=recent),
            # 15: empty strategy_name (the column is NOT NULL; "" is the real
            # edge), only breakeven / NULL rows.
            trade(15, strategy_id=15, strategy_name="", net=0.0, pnl=0.0, costs=0.0, exit_at=recent),
            trade(16, strategy_id=15, strategy_name="", net=None, pnl=None, costs=None, exit_at=recent),
            # 99: not attached to the bot - must never appear.
            trade(17, strategy_id=UNATTACHED_STRATEGY_ID, strategy_name="Unattached",
                  net=500.0, pnl=500.0, costs=0.0, exit_at=recent),
        ]
        conn.execute(Trade.__table__.insert(), rows)
    yield engine
    engine.dispose()


def _call_endpoint(engine, *, bot_uuid=BOT_UUID, days=30, include_test=True):
    from api.bots_api import bot_operations

    with sessionmaker(bind=engine)() as db:
        return bot_operations.get_strategy_performance(
            bot_id=bot_uuid,
            days=days,
            include_test=include_test,
            user_id_query=USER_ID,
            user=SimpleNamespace(id=USER_ID, is_admin=False),
            db=db,
        )


@pytest.mark.parametrize("include_test", [True, False])
@pytest.mark.parametrize("days", [30, 365])
def test_endpoint_matches_old_python_rollup(seeded_engine, days, include_test):
    from db.models import Trade

    with sessionmaker(bind=seeded_engine)() as db:
        oracle = _old_strategy_performance(
            db, BOT_ID, BOT_UUID, USER_ID, days, include_test
        )

    new = _call_endpoint(seeded_engine, days=days, include_test=include_test)

    assert new["bot_id"] == oracle["bot_id"] == BOT_UUID
    # by_strategy key order is not part of the contract (JSON object); the
    # mapping content is compared exactly -- except strategy_name, whose
    # contract is pinned below.
    def _without_names(by_strategy: dict) -> dict:
        return {
            key: {field: value for field, value in perf.items() if field != "strategy_name"}
            for key, perf in by_strategy.items()
        }

    assert _without_names(new["by_strategy"]) == _without_names(oracle["by_strategy"])
    # strategy_name contract: strategy_id -> name is an application invariant;
    # when data violates it the endpoint picks MAX(name) deterministically.
    # The old rollup took the first row in query order (no ORDER BY), i.e. an
    # arbitrary member of the mixed set - never a stable contract.
    assert new["by_strategy"]["11"]["strategy_name"] == "Zeta"
    assert oracle["by_strategy"]["11"]["strategy_name"] in {"Alpha", "Zeta"}
    assert {
        key: perf["strategy_name"] for key, perf in new["by_strategy"].items()
    } == {"11": "Zeta", "12": "Beta", "13": "Gamma", "14": "Delta", "15": ""}
    assert new["combined"] == oracle["combined"]

    if days == 30 and include_test:
        # The mixed set really exercised both strategies and all classes.
        assert set(new["by_strategy"]) == {str(sid) for sid in STRATEGY_IDS}
        assert str(UNATTACHED_STRATEGY_ID) not in new["by_strategy"]
        alpha = new["by_strategy"]["11"]
        assert (alpha["trades"], alpha["winners"], alpha["losers"]) == (5, 2, 1)
        assert new["by_strategy"]["13"]["avg_loss"] == 0
        assert new["by_strategy"]["14"]["avg_win"] == 0
        assert new["by_strategy"]["15"]["strategy_name"] == ""
        # Breakeven + NULL-only strategy: neither win nor loss, no averages.
        flat = new["by_strategy"]["15"]
        assert (flat["trades"], flat["winners"], flat["losers"]) == (2, 0, 0)
        assert flat["avg_win"] == flat["avg_loss"] == 0
        assert new["combined"]["has_test_data"] is False  # legacy shape


def test_endpoint_empty_result_shape(seeded_engine):
    """A bot with no strategies keeps the exact empty envelope."""
    new = _call_endpoint(seeded_engine, bot_uuid=EMPTY_BOT_UUID)

    assert new == {
        "bot_id": EMPTY_BOT_UUID,
        "by_strategy": {},
        "combined": {
            "total_trades": 0,
            "total_winners": 0,
            "total_losers": 0,
            "total_pnl": 0,
            "total_net_pnl": 0,
            "total_costs": 0,
            "test_trades": 0,
            "win_rate": 0,
            "has_test_data": False,
        },
    }


def test_one_aggregate_row_per_strategy_instead_of_every_trade(seeded_engine):
    """Before/after fetch shape: N trade rows -> one aggregate row per group."""
    from db.models import Trade
    from db.models import bot_strategies
    from sqlalchemy import func

    cutoff = datetime.now(config.IST) - timedelta(days=30)
    with sessionmaker(bind=seeded_engine)() as db:
        strategy_ids = [
            row.strategy_id
            for row in db.execute(
                bot_strategies.select().where(bot_strategies.c.bot_id == BOT_ID)
            ).fetchall()
        ]
        # The old endpoint fetched exactly these rows:
        old_row_count = db.query(Trade).filter(
            Trade.user_id == USER_ID,
            Trade.exit_time.isnot(None),
            Trade.exit_time >= cutoff,
            Trade.strategy_id.in_(strategy_ids),
        ).count()
        # The new endpoint's single aggregate query:
        new_row_count = db.query(func.count(func.distinct(Trade.strategy_id))).filter(
            Trade.user_id == USER_ID,
            Trade.exit_time.isnot(None),
            Trade.exit_time >= cutoff,
            Trade.strategy_id.in_(strategy_ids),
        ).scalar()

    statements: list[str] = []

    def capture(conn, cursor, statement, params, context, executemany):
        statements.append(statement)

    event.listen(seeded_engine, "before_cursor_execute", capture)
    try:
        result = _call_endpoint(seeded_engine)
    finally:
        event.remove(seeded_engine, "before_cursor_execute", capture)

    trade_reads = [s for s in statements if "FROM trades" in s]
    assert old_row_count > new_row_count == len(result["by_strategy"]) == 5
    assert trade_reads, "the endpoint must read trades"
    assert len(trade_reads) == 1, trade_reads
    assert all("GROUP BY" in s for s in trade_reads), trade_reads
