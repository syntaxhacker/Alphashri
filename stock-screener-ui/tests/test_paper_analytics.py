"""
Tests for Paper Trading analytics, activity feed, aggregated dashboard, and signal preview endpoints.
"""

from unittest.mock import patch, MagicMock
from datetime import datetime, timedelta

import pytest
from fastapi import HTTPException

import config

pytestmark = pytest.mark.unit


class MockTrade:
    def __init__(self, **kwargs):
        for k, v in kwargs.items():
            setattr(self, k, v)


def make_trade(**overrides):
    defaults = {
        "trade_id": "TRADE-001",
        "symbol": "RELIANCE",
        "side": "BUY",
        "quantity": 10,
        "entry_price": 2500.0,
        "exit_price": 2600.0,
        "entry_time": datetime.now(config.IST) - timedelta(hours=2),
        "exit_time": datetime.now(config.IST),
        "pnl": 1000.0,
        "pnl_pct": 4.0,
        "net_pnl": 950.0,
        "costs": 50.0,
        "exit_reason": "TP",
        "strategy_name": "ORB",
        "hold_duration_minutes": 120,
    }
    defaults.update(overrides)
    return MockTrade(**defaults)


class MockUser:
    def __init__(self, user_id=1):
        self.id = user_id


@pytest.fixture
def analytics_module():
    from api.paper import analytics
    return analytics


@pytest.fixture
def analytics_db(test_engine):
    """Real in-memory DB for the direct ``get_analytics`` calls.

    ``get_analytics`` imports ``SessionLocal`` inside the function, so patching
    the ``db.database`` seam covers it. Without this the test read whatever
    schema happened to be left in the developer's file-backed ``test.db`` and
    failed in CI, where that file starts empty.
    """
    from sqlalchemy.orm import sessionmaker

    with patch("db.database.SessionLocal", sessionmaker(bind=test_engine)):
        yield


@pytest.fixture
def activity_module():
    from api.paper import activity
    return activity


@pytest.fixture
def aggregated_module():
    from api.paper import aggregated
    return aggregated


@pytest.fixture
def dashboard_module():
    from api.paper import dashboard_analytics
    return dashboard_analytics


class MockBot:
    def __init__(self, id=1, uuid="bot-1", name="ORB Bot"):
        self.id = id
        self.uuid = uuid
        self.name = name


class MockQuery:
    def __init__(self, rows):
        self.rows = rows

    def filter(self, *args, **kwargs):
        return self

    def order_by(self, *args, **kwargs):
        return self

    def all(self):
        return self.rows


class TestAnalyticsEndpoint:

    def test_analytics_empty(self, analytics_module, analytics_db):
        result = analytics_module.get_analytics(days_back=30, user=MockUser())
        assert result["summary"]["total_trades"] >= 0
        assert isinstance(result["daily_pnl"], list)
        assert isinstance(result["equity_curve"], list)
        assert isinstance(result["drawdown"], list)

    def test_analytics_db_failure_is_503_not_zero_dashboard(self, analytics_module):
        with patch("db.database.SessionLocal", side_effect=Exception("db down")):
            with pytest.raises(HTTPException) as exc_info:
                analytics_module.get_analytics(days_back=30, user=MockUser())

        assert exc_info.value.status_code == 503
        assert exc_info.value.detail["code"] == "analytics_unavailable"
        assert "Retry shortly" in exc_info.value.detail["message"]

    def test_analytics_summary_structure(self, analytics_module, analytics_db):
        result = analytics_module.get_analytics(days_back=30, user=MockUser())
        required_keys = {"total_trades", "winners", "losers", "win_rate",
                         "total_gross_pnl", "total_net_pnl", "total_costs",
                         "avg_win", "avg_loss", "profit_factor",
                         "max_drawdown", "max_drawdown_pct", "final_pnl"}
        assert required_keys.issubset(result["summary"].keys())
        assert isinstance(result["daily_pnl"], list)
        assert isinstance(result["equity_curve"], list)
        assert isinstance(result["drawdown"], list)
        assert isinstance(result["monthly_pnl"], list)
        assert isinstance(result["symbol_performance"], list)


class TestAnalyticsCanonicalWins:
    """Breakeven (net_pnl == 0) is neither winner nor loser (canonical >0/<0)."""

    def test_analytics_breakeven_excluded_everywhere(self, analytics_module):
        win = make_trade(symbol="RELIANCE", net_pnl=100.0, pnl=110.0, costs=10.0)
        loss = make_trade(symbol="TCS", net_pnl=-50.0, pnl=-40.0, costs=10.0)
        breakeven = make_trade(symbol="RELIANCE", net_pnl=0.0, pnl=10.0, costs=10.0)
        mock_db = MagicMock()
        mock_db.__enter__.return_value = mock_db
        mock_db.__exit__.return_value = None
        mock_db.query.return_value.filter.return_value.order_by.return_value.all.return_value = [
            win, loss, breakeven,
        ]
        with patch("db.database.SessionLocal", return_value=mock_db):
            result = analytics_module.get_analytics(days_back=30, user=MockUser())

        summary = result["summary"]
        assert summary["total_trades"] == 3
        assert summary["winners"] == 1
        assert summary["losers"] == 1
        # Existing denominator preserved: wins / total_trades.
        assert summary["win_rate"] == 33.33
        assert summary["avg_win"] == 100.0
        assert summary["avg_loss"] == -50.0
        day = result["daily_pnl"][0]
        assert (day["trades"], day["winners"], day["losers"]) == (3, 1, 1)
        by_symbol = {s["symbol"]: s for s in result["symbol_performance"]}
        assert by_symbol["RELIANCE"]["trades"] == 2
        assert by_symbol["RELIANCE"]["winners"] == 1
        assert by_symbol["TCS"]["winners"] == 0


class TestStrategyPerformanceCanonicalWins:
    def test_breakeven_is_neither_win_nor_loss(self, test_engine):
        from sqlalchemy.orm import sessionmaker

        from api import strategy_performance
        from db.models import Trade

        # Real rows in a real schema: the endpoint classifies wins/losses with
        # SQL case() expressions, which a mock result set cannot exercise.
        now = datetime.now(config.IST)
        session_factory = sessionmaker(bind=test_engine)
        with session_factory() as session:
            session.add_all([
                Trade(
                    user_id=1, strategy_id=10, strategy_name="ORB",
                    symbol="RELIANCE", side="BUY", quantity=10, entry_price=100.0,
                    entry_time=now - timedelta(hours=2), exit_time=now,
                    pnl=110.0, costs=10.0, net_pnl=100.0,
                    is_test=False, source="live",
                ),
                Trade(
                    user_id=1, strategy_id=10, strategy_name="ORB",
                    symbol="TCS", side="BUY", quantity=10, entry_price=100.0,
                    entry_time=now - timedelta(hours=2), exit_time=now,
                    pnl=10.0, costs=10.0, net_pnl=0.0,
                    is_test=False, source="live",
                ),
                Trade(
                    user_id=1, strategy_id=11, strategy_name="SR",
                    symbol="INFY", side="BUY", quantity=10, entry_price=100.0,
                    entry_time=now - timedelta(hours=2), exit_time=now,
                    pnl=-20.0, costs=10.0, net_pnl=-30.0,
                    is_test=False, source="live",
                ),
            ])
            session.commit()

        with patch.object(strategy_performance, "SessionLocal", session_factory):
            result = strategy_performance.get_strategy_performance(days=30, user=MockUser())

        by_id = {s["strategy_id"]: s for s in result["strategies"]}
        orb = by_id[10]
        assert orb["trades"] == 2
        assert orb["wins"] == 1
        assert orb["losses"] == 0
        # Existing denominator preserved: wins / trades.
        assert orb["win_rate"] == 50.0
        sr = by_id[11]
        assert (sr["trades"], sr["wins"], sr["losses"], sr["win_rate"]) == (1, 0, 1, 0.0)


class TestBotOperationsCanonicalWins:
    """bot_operations strategy-performance: breakeven is neither win nor loss."""

    def test_breakeven_excluded_from_winners_and_losers(self, test_engine):
        from sqlalchemy.orm import sessionmaker

        from api.bots_api import bot_operations as bot_ops
        from db.models import Trade, bot_strategies

        # Real rows in a real schema: the endpoint classifies wins/losses with
        # SQL case() expressions now, which a mock result set cannot exercise
        # (a MagicMock query chain would just yield no aggregate rows). Same
        # rationale as TestStrategyPerformanceCanonicalWins above.
        now = datetime.now(config.IST)
        session_factory = sessionmaker(bind=test_engine)
        with session_factory() as session:
            session.execute(
                bot_strategies.insert(),
                [{"bot_id": 5, "strategy_id": 10,
                  "max_positions": 3, "capital_allocation_pct": 0.2}],
            )
            session.add_all([
                Trade(
                    user_id=1, strategy_id=10, strategy_name="ORB",
                    symbol="RELIANCE", side="BUY", quantity=10, entry_price=100.0,
                    entry_time=now - timedelta(hours=2), exit_time=now,
                    pnl=110.0, costs=10.0, net_pnl=100.0,
                    is_test=False, source="live",
                ),
                Trade(
                    user_id=1, strategy_id=10, strategy_name="ORB",
                    symbol="TCS", side="BUY", quantity=10, entry_price=100.0,
                    entry_time=now - timedelta(hours=2), exit_time=now,
                    pnl=10.0, costs=10.0, net_pnl=0.0,
                    is_test=False, source="live",
                ),
                Trade(
                    user_id=1, strategy_id=10, strategy_name="ORB",
                    symbol="INFY", side="BUY", quantity=10, entry_price=100.0,
                    entry_time=now - timedelta(hours=2), exit_time=now,
                    pnl=-30.0, costs=10.0, net_pnl=-40.0,
                    is_test=False, source="live",
                ),
            ])
            session.commit()

        bot = MockTrade(id=5, uuid="bot-uuid")
        with (
            patch.object(bot_ops, "require_db", lambda available: None),
            patch.object(bot_ops, "get_bot_by_uuid", return_value=bot),
        ):
            with session_factory() as session:
                result = bot_ops.get_strategy_performance(
                    "bot-uuid", days=30, include_test=True, user_id_query=1,
                    user=MockUser(), db=session,
                )

        perf = result["by_strategy"]["10"]
        assert perf["trades"] == 3
        assert perf["winners"] == 1
        assert perf["losers"] == 1
        # Existing denominators preserved: wins / trades (per strategy)
        # and total_winners / total_trades (combined).
        assert perf["win_rate"] == 33.33
        assert perf["avg_win"] == 100.0
        assert perf["avg_loss"] == -40.0
        combined = result["combined"]
        assert combined["total_trades"] == 3
        assert combined["total_winners"] == 1
        assert combined["total_losers"] == 1
        assert combined["win_rate"] == 33.3


class TestActivityFeedEndpoint:

    def test_activity_feed_empty(self, activity_module):
        result = activity_module.get_activity_feed(since=None, limit=50, user=MockUser())
        assert isinstance(result["events"], list)
        assert isinstance(result["total"], int)

    def test_activity_feed_with_trades(self, activity_module):
        result = activity_module.get_activity_feed(since=None, limit=50, user=MockUser())
        assert len(result["events"]) >= 0

    def test_activity_feed_db_failure_is_degraded_not_empty(self, activity_module):
        activity_module._in_memory_events.clear()
        with patch("db.database.SessionLocal", side_effect=Exception("db down")):
            result = activity_module.get_activity_feed(since=None, limit=50, user=MockUser())

        assert result["events"] == []
        assert result["degraded"] is True
        assert "Retry shortly" in result["message"]


class TestAggregatedEndpoint:

    def test_aggregated_empty(self, aggregated_module):
        with patch.object(aggregated_module, "SessionLocal") as mock_session:
            mock_db = MagicMock()
            mock_db.__enter__.return_value = mock_db
            mock_db.__exit__.return_value = None
            mock_db.query.return_value.filter.return_value.all.return_value = []
            mock_session.return_value = mock_db
            result = aggregated_module.get_aggregated_dashboard(user=MockUser())
            assert result["summary"]["total_bots"] == 0
            assert result["bots"] == []


class TestDashboardAnalyticsEndpoint:

    def test_dashboard_analytics_all_bots_ranking_and_extremes(self, dashboard_module):
        bot = MockBot()
        winner = make_trade(
            id=1,
            bot_id=1,
            bot=bot,
            strategy_id=10,
            strategy_name="ORB Best",
            symbol="RELIANCE",
            net_pnl=1200.0,
            pnl=1300.0,
            costs=100.0,
            exit_reason="TP",
        )
        loser = make_trade(
            id=2,
            bot_id=1,
            bot=bot,
            strategy_id=10,
            strategy_name="ORB Best",
            symbol="TCS",
            net_pnl=-400.0,
            pnl=-350.0,
            costs=50.0,
            exit_reason="SL",
        )
        breakeven = make_trade(
            id=3,
            bot_id=1,
            bot=bot,
            strategy_id=10,
            strategy_name="ORB Best",
            symbol="INFY",
            net_pnl=0.0,
            pnl=50.0,
            costs=50.0,
            exit_reason="TP",
        )

        mock_db = MagicMock()
        mock_db.__enter__.return_value = mock_db
        mock_db.__exit__.return_value = None
        mock_db.query.side_effect = [MockQuery([winner, loser, breakeven]), MockQuery([bot])]

        with patch.object(dashboard_module, "SessionLocal", return_value=mock_db):
            result = dashboard_module.get_dashboard_analytics(
                preset="30D",
                from_date=None,
                to_date=None,
                bot_id=None,
                user=MockUser(),
            )

        assert result["period"]["bot_id"] == "all"
        assert result["summary"]["total_trades"] == 3
        assert result["summary"]["total_net_pnl"] == 800.0
        assert result["bot_rankings"][0]["bot_name"] == "ORB Bot"
        assert result["strategy_rankings"][0]["strategy_name"] == "ORB Best"
        # Canonical split (lane15): net_pnl > 0 wins / < 0 losses,
        # breakeven is neither (see _summary_for_trades). win_rate keeps
        # this endpoint's existing total_trades denominator: 1/3 = 33.33.
        ranking = result["strategy_rankings"][0]
        assert ranking["total_trades"] == 3
        assert ranking["winners"] == 1
        assert ranking["losers"] == 1
        assert ranking["winners"] + ranking["losers"] == 2
        assert ranking["win_rate"] == 33.33
        assert result["summary"]["winners"] == 1
        assert result["summary"]["losers"] == 1
        assert result["summary"]["win_rate"] == 33.33
        # Daily rollup uses the same canonical split.
        assert len(result["daily_pnl"]) == 1
        day = result["daily_pnl"][0]
        assert day["trades"] == 3
        assert day["winners"] == 1
        assert day["losers"] == 1
        assert result["biggest_winners"][0]["symbol"] == "RELIANCE"
        assert result["biggest_losers"][0]["symbol"] == "TCS"
        assert result["exit_reasons"][0]["reason"] == "TP"


class TestHandlersRunOffTheEventLoop:
    """Sync ORM handlers must be plain `def` so FastAPI uses the worker pool."""

    def test_paper_read_handlers_are_sync(self):
        import inspect

        from api.paper import activity, aggregated, analytics, dashboard_analytics

        for handler in (
            analytics.get_analytics,
            activity.get_activity_feed,
            aggregated.get_aggregated_dashboard,
            dashboard_analytics.get_dashboard_analytics,
        ):
            assert not inspect.iscoroutinefunction(handler), handler.__name__


