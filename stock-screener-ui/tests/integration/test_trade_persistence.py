import json
import shutil
import uuid
import pytest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch, MagicMock

IST = timezone(timedelta(hours=5, minutes=30))


@pytest.fixture
def test_strategy(db):
    from db.models import StrategyConfig
    s = StrategyConfig(
        name="test_persist_strategy",
        strategy_type="ORB",
        is_template=False,
        is_active=True,
        sl_pct=0.3,
        tp_pct=1.0,
        max_positions=3,
    )
    db.add(s)
    db.commit()
    db.refresh(s)
    return s


@pytest.fixture
def test_bot(db, test_user):
    from db.models import BotConfig
    bot = BotConfig(
        user_id=test_user.id,
        name="Test Bot",
        is_active=True,
        max_total_positions=10,
        max_total_capital_pct=0.8,
    )
    db.add(bot)
    db.commit()
    db.refresh(bot)
    return bot


def _make_bot(user_id, bot_id, test_mode=False):
    from trading.multi_strategy_runner import MultiStrategyRunner
    mock_config = MagicMock()
    mock_config.id = bot_id
    bot = MultiStrategyRunner.__new__(MultiStrategyRunner)
    bot.user_id = user_id
    bot.bot_config = mock_config
    bot.test_mode = test_mode
    return bot


@pytest.mark.integration
class TestTradeDBPersistence:

    def test_persist_trade_to_db(self, db, test_user, test_bot, test_strategy):
        from trading.multi_strategy_runner import MultiStrategyRunner
        from db.models import Trade as TradeModel

        mock_config = MagicMock()
        mock_config.id = test_bot.id
        mock_config.name = "Test Bot"

        runner_mock = MagicMock()
        runner_mock.strategy_id = test_strategy.id
        runner_mock.strategy_name = "ORB Conservative"

        bot = MultiStrategyRunner.__new__(MultiStrategyRunner)
        bot.user_id = test_user.id
        bot.bot_config = mock_config
        bot.test_mode = False

        trade_data = {
            "strategy_id": test_strategy.id,
            "strategy_name": "ORB Conservative",
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 50,
            "entry_price": 2000.0,
            "exit_price": 2100.0,
            "entry_time": datetime(2026, 3, 30, 10, 15, 0, tzinfo=IST),
            "exit_time": datetime(2026, 3, 30, 11, 30, 0, tzinfo=IST),
            "pnl": 5000.0,
            "pnl_pct": 2.5,
            "costs": 50.0,
            "net_pnl": 4950.0,
            "exit_reason": "TP",
            "stop_loss": 1900.0,
            "take_profit": 2200.0,
        }

        with patch.object(bot, "_get_db_session", return_value=db):
            bot._persist_trade_to_db(trade_data)

        trades = db.query(TradeModel).filter(TradeModel.symbol == "RELIANCE").all()
        assert len(trades) == 1
        assert trades[0].pnl == 5000.0
        assert trades[0].is_test is False
        assert trades[0].source == "live"

    def test_persist_position_upsert(self, db, test_user, test_bot, test_strategy):
        from db.models import Position as PositionModel

        bot = _make_bot(test_user.id, test_bot.id)

        pos_data = {
            "strategy_id": test_strategy.id,
            "strategy_name": "ORB",
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 50,
            "entry_price": 2000.0,
            "stop_loss": 1900.0,
            "take_profit": 2200.0,
            "entry_time": datetime(2026, 3, 30, 10, 15, 0, tzinfo=IST),
            "current_price": 2050.0,
        }

        with patch.object(bot, "_get_db_session", return_value=db):
            bot._persist_position_to_db(pos_data, action="upsert")

        positions = db.query(PositionModel).all()
        assert len(positions) == 1
        assert positions[0].current_price == 2050.0

        pos_data["current_price"] = 2070.0
        pos_data["unrealized_pnl"] = 3500.0
        pos_data["unrealized_pnl_pct"] = 1.75
        with patch.object(bot, "_get_db_session", return_value=db):
            bot._persist_position_to_db(pos_data, action="upsert")

        positions = db.query(PositionModel).all()
        assert len(positions) == 1
        assert positions[0].current_price == 2070.0

    def test_persist_position_delete(self, db, test_user, test_bot, test_strategy):
        from db.models import Position as PositionModel

        bot = _make_bot(test_user.id, test_bot.id)
        strategy_id = test_strategy.id

        pos_data = {
            "strategy_id": strategy_id,
            "strategy_name": "Test",
            "symbol": "RELIANCE",
            "side": "BUY",
            "quantity": 50,
            "entry_price": 2000.0,
            "entry_time": datetime(2026, 3, 30, 10, 0, 0, tzinfo=IST),
        }
        with patch.object(bot, "_get_db_session", return_value=db):
            bot._persist_position_to_db(pos_data, action="upsert")
        assert db.query(PositionModel).count() == 1

        with patch.object(bot, "_get_db_session", return_value=db):
            bot._persist_position_to_db(
                {"strategy_id": strategy_id, "symbol": "RELIANCE"},
                action="delete",
            )
        assert db.query(PositionModel).count() == 0

    def test_load_positions_from_db(self, db, test_user, test_bot, test_strategy):
        from trading.multi_strategy_runner import MultiStrategyRunner
        from trading.shared_portfolio import SharedPortfolioManager
        from db.models import Position as PositionModel

        mock_config = MagicMock()
        mock_config.id = test_bot.id

        pos = PositionModel(
            user_id=test_user.id,
            bot_id=test_bot.id,
            strategy_id=test_strategy.id,
            strategy_name="ORB",
            symbol="RELIANCE",
            side="BUY",
            quantity=50,
            entry_price=2000.0,
            stop_loss=1900.0,
            take_profit=2200.0,
            entry_time=datetime(2026, 3, 30, 10, 15, 0, tzinfo=IST),
            current_price=2050.0,
        )
        db.add(pos)
        db.commit()

        portfolio = SharedPortfolioManager(initial_capital=1_000_000)
        portfolio.set_strategy_allocation(test_strategy.id, "ORB", 0.4, 3)

        # _load_positions_from_db closes the session via _db_session(), so
        # capture ids before the call (test_strategy would be detached after).
        strategy_id = test_strategy.id

        bot = MultiStrategyRunner.__new__(MultiStrategyRunner)
        bot.user_id = test_user.id
        bot.bot_config = mock_config
        bot.portfolio = portfolio
        bot.test_mode = False
        bot._replay_time = None

        with patch.object(bot, "_get_db_session", return_value=db), \
             patch.object(portfolio, "restore_position", return_value=True) as mock_restore:
            bot._load_positions_from_db()

        assert mock_restore.call_count == 1
        call_kwargs = mock_restore.call_args[0][0]
        assert isinstance(call_kwargs, dict)
        assert call_kwargs["symbol"] == "RELIANCE"
        assert call_kwargs["strategy_id"] == strategy_id
        assert call_kwargs["quantity"] == 50
        assert call_kwargs["entry_price"] == 2000.0
        assert isinstance(call_kwargs["side"], str)
        assert call_kwargs["side"] == "BUY"

    def test_persist_trade_db_failure_raises(self, test_user, test_bot, test_strategy):
        """A failed trade write must surface, never be silently dropped."""
        bot = _make_bot(test_user.id, test_bot.id)

        with patch.object(bot, "_get_db_session", side_effect=Exception("DB down")):
            with pytest.raises(Exception, match="DB down"):
                bot._persist_trade_to_db({
                    "strategy_id": 1,
                    "strategy_name": "Test",
                    "symbol": "RELIANCE",
                    "side": "BUY",
                    "quantity": 10,
                    "entry_price": 100.0,
                    "entry_time": datetime.now(IST),
                })

    def test_persist_position_db_failure_raises(self, test_user, test_bot):
        """A failed position write must surface, never be silently dropped."""
        bot = _make_bot(test_user.id, test_bot.id)

        with patch.object(bot, "_get_db_session", side_effect=Exception("DB down")):
            with pytest.raises(Exception, match="DB down"):
                bot._persist_position_to_db(
                    {"strategy_id": 1, "symbol": "RELIANCE"}, action="delete"
                )


@pytest.mark.integration
class TestExitPersistenceAtomicity:
    """Trade insert + position delete must commit (or roll back) together."""

    def _seed_position(self, db, user_id, bot_id, strategy_id, symbol="RELIANCE"):
        from db.models import Position as PositionModel
        pos = PositionModel(
            user_id=user_id,
            bot_id=bot_id,
            strategy_id=strategy_id,
            strategy_name="ORB",
            symbol=symbol,
            side="BUY",
            quantity=10,
            entry_price=100.0,
            stop_loss=95.0,
            take_profit=110.0,
            entry_time=datetime(2026, 3, 30, 10, 0, 0, tzinfo=IST),
            current_price=105.0,
        )
        db.add(pos)
        db.commit()
        return pos

    def _trade_data(self, strategy_id, symbol="RELIANCE"):
        return {
            "strategy_id": strategy_id,
            "strategy_name": "ORB",
            "symbol": symbol,
            "side": "BUY",
            "quantity": 10,
            "entry_price": 100.0,
            "exit_price": 105.0,
            "entry_time": datetime(2026, 3, 30, 10, 0, 0, tzinfo=IST),
            "exit_time": datetime(2026, 3, 30, 11, 0, 0, tzinfo=IST),
            "pnl": 50.0,
            "pnl_pct": 5.0,
            "costs": 5.0,
            "net_pnl": 45.0,
            "exit_reason": "FORCE_CLOSE",
            "reason": "Stale position from previous day",
        }

    def test_db_session_commit_failure_raises(self, db, test_user, test_bot):
        from db.models import Position as PositionModel

        bot = _make_bot(test_user.id, test_bot.id)
        with patch.object(bot, "_get_db_session", return_value=db), \
             patch.object(db, "commit", side_effect=RuntimeError("commit boom")):
            with pytest.raises(RuntimeError, match="commit boom"):
                with bot._db_session() as session:
                    session.add(PositionModel(
                        user_id=test_user.id, bot_id=test_bot.id, strategy_id=1,
                        symbol="ROLLBACK", side="BUY", quantity=1,
                        entry_price=10.0, entry_time=datetime.now(IST),
                    ))
        # rollback happened: nothing was committed
        assert db.query(PositionModel).filter(PositionModel.symbol == "ROLLBACK").count() == 0

    def test_persist_exit_commits_trade_and_delete_together(
        self, db, test_user, test_bot, test_strategy
    ):
        from db.models import Position as PositionModel
        from db.models import Trade as TradeModel

        user_id, bot_id, strategy_id = test_user.id, test_bot.id, test_strategy.id
        self._seed_position(db, user_id, bot_id, strategy_id)
        bot = _make_bot(user_id, bot_id)

        with patch.object(bot, "_get_db_session", return_value=db):
            bot._persist_exit_to_db(
                self._trade_data(strategy_id),
                {"strategy_id": strategy_id, "symbol": "RELIANCE"},
            )

        trades = db.query(TradeModel).filter(TradeModel.symbol == "RELIANCE").all()
        assert len(trades) == 1
        assert trades[0].exit_reason == "FORCE_CLOSE"
        assert trades[0].net_pnl == 45.0
        assert db.query(PositionModel).filter(PositionModel.symbol == "RELIANCE").count() == 0

    def test_persist_exit_commit_failure_keeps_position(
        self, db, test_user, test_bot, test_strategy
    ):
        from db.models import Position as PositionModel
        from db.models import Trade as TradeModel

        user_id, bot_id, strategy_id = test_user.id, test_bot.id, test_strategy.id
        self._seed_position(db, user_id, bot_id, strategy_id)
        bot = _make_bot(user_id, bot_id)

        with patch.object(bot, "_get_db_session", return_value=db), \
             patch.object(db, "commit", side_effect=RuntimeError("commit boom")):
            with pytest.raises(RuntimeError, match="commit boom"):
                bot._persist_exit_to_db(
                    self._trade_data(strategy_id),
                    {"strategy_id": strategy_id, "symbol": "RELIANCE"},
                )

        # The position delete was rolled back with the failed trade commit.
        assert db.query(PositionModel).filter(PositionModel.symbol == "RELIANCE").count() == 1
        assert db.query(TradeModel).filter(TradeModel.symbol == "RELIANCE").count() == 0

    def test_persist_exit_trade_failure_never_reaches_delete(
        self, db, test_user, test_bot, test_strategy
    ):
        from db.models import Position as PositionModel

        user_id, bot_id, strategy_id = test_user.id, test_bot.id, test_strategy.id
        self._seed_position(db, user_id, bot_id, strategy_id)
        bot = _make_bot(user_id, bot_id)

        with patch.object(bot, "_get_db_session", return_value=db), \
             patch.object(bot, "_persist_trade_to_db", side_effect=RuntimeError("trade boom")), \
             patch.object(bot, "_persist_position_to_db") as pos_write:
            with pytest.raises(RuntimeError, match="trade boom"):
                bot._persist_exit_to_db(
                    self._trade_data(strategy_id),
                    {"strategy_id": strategy_id, "symbol": "RELIANCE"},
                )

        pos_write.assert_not_called()
        assert db.query(PositionModel).filter(PositionModel.symbol == "RELIANCE").count() == 1

    def test_persist_exit_delete_failure_rolls_back_trade(
        self, db, test_user, test_bot, test_strategy
    ):
        from db.models import Position as PositionModel
        from db.models import Trade as TradeModel

        user_id, bot_id, strategy_id = test_user.id, test_bot.id, test_strategy.id
        self._seed_position(db, user_id, bot_id, strategy_id)
        bot = _make_bot(user_id, bot_id)

        real_execute = db.execute

        def _execute(statement, *args, **kwargs):
            if "DELETE FROM positions" in str(statement):
                raise RuntimeError("delete boom")
            return real_execute(statement, *args, **kwargs)

        with patch.object(bot, "_get_db_session", return_value=db), \
             patch.object(db, "execute", side_effect=_execute):
            with pytest.raises(RuntimeError, match="delete boom"):
                bot._persist_exit_to_db(
                    self._trade_data(strategy_id),
                    {"strategy_id": strategy_id, "symbol": "RELIANCE"},
                )

        # One open position in the DB, no orphan trade, nothing half-written.
        assert db.query(PositionModel).filter(PositionModel.symbol == "RELIANCE").count() == 1
        assert db.query(TradeModel).filter(TradeModel.symbol == "RELIANCE").count() == 0


@pytest.mark.integration
class TestExecuteCloseAll:

    def _make_runner_with_positions(self, user_id, bot_id, strategy_id):
        from trading.multi_strategy_runner import MultiStrategyRunner
        from trading.shared_portfolio import SharedPortfolioManager, OrderSide

        mock_config = MagicMock()
        mock_config.id = bot_id
        mock_config.name = "Test Bot"

        portfolio = SharedPortfolioManager(initial_capital=1_000_000)
        portfolio.set_strategy_allocation(strategy_id, "Test Strategy", 0.40, 5)

        portfolio.open_position(
            strategy_id=strategy_id,
            strategy_name="Test Strategy",
            symbol="RELIANCE",
            side=OrderSide.BUY,
            quantity=10,
            entry_price=2500.0,
            stop_loss=2450.0,
            take_profit=2600.0,
        )
        portfolio.open_position(
            strategy_id=strategy_id,
            strategy_name="Test Strategy",
            symbol="TCS",
            side=OrderSide.BUY,
            quantity=5,
            entry_price=3800.0,
            stop_loss=3700.0,
            take_profit=4000.0,
        )

        bot = MultiStrategyRunner.__new__(MultiStrategyRunner)
        bot.user_id = user_id
        bot.bot_config = mock_config
        bot.portfolio = portfolio
        bot.test_mode = True
        bot._replay_time = None
        return bot

    def test_execute_close_all_closes_all_positions_and_persists(self, db, test_user, test_bot, test_strategy):
        bot = self._make_runner_with_positions(test_user.id, test_bot.id, test_strategy.id)
        assert len(bot.portfolio.positions) == 2

        prices = {"RELIANCE": 2600.0, "TCS": 4000.0}

        with patch.object(bot, "_get_data_fetcher", return_value=None), \
             patch.object(bot, "_get_order_manager", return_value=None), \
             patch.object(bot, "_persist_trade_to_db") as mock_persist_trade, \
             patch.object(bot, "_persist_position_to_db") as mock_persist_pos:
            bot._execute_close_all(prices)

        assert len(bot.portfolio.positions) == 0
        assert mock_persist_trade.call_count == 2
        assert mock_persist_pos.call_count == 2

        trade_args = [call[0][0] for call in mock_persist_trade.call_args_list]
        call_symbols = [d["symbol"] for d in trade_args]
        assert "RELIANCE" in call_symbols
        assert "TCS" in call_symbols
        for d in trade_args:
            assert d["exit_reason"] == "MANUAL_CLOSE"
            assert d["reason"] == "Closed via Close All"

        for call in mock_persist_pos.call_args_list:
            assert call[1]["action"] == "delete"
            assert call[0][0]["symbol"] in ("RELIANCE", "TCS")

    def test_execute_close_all_keeps_positions_when_persist_fails(self, db, test_user, test_bot, test_strategy):
        bot = self._make_runner_with_positions(test_user.id, test_bot.id, test_strategy.id)
        prices = {"RELIANCE": 2600.0, "TCS": 4000.0}

        with patch.object(bot, "_get_data_fetcher", return_value=None), \
             patch.object(bot, "_get_order_manager", return_value=None), \
             patch.object(bot, "_persist_exit_to_db", side_effect=RuntimeError("db down")):
            bot._execute_close_all(prices)

        # Failed writes must not remove positions from memory.
        assert len(bot.portfolio.positions) == 2

    def test_execute_close_all_skips_zero_exit_price(self, db, test_user, test_bot, test_strategy):
        bot = self._make_runner_with_positions(test_user.id, test_bot.id, test_strategy.id)

        prices = {"RELIANCE": 0.0, "TCS": 0.0}

        with patch.object(bot, "_get_data_fetcher", return_value=None), \
             patch.object(bot, "_get_order_manager", return_value=None), \
             patch.object(bot, "_persist_trade_to_db") as mock_persist_trade, \
             patch.object(bot, "_persist_position_to_db") as mock_persist_pos:
            bot._execute_close_all(prices)

        assert mock_persist_trade.call_count == 0
        assert mock_persist_pos.call_count == 0


@pytest.mark.integration
class TestExecuteClosePosition:

    def _make_runner_with_mixed_positions(self, user_id, bot_id, strategy_id):
        from trading.multi_strategy_runner import MultiStrategyRunner
        from trading.shared_portfolio import SharedPortfolioManager, OrderSide

        mock_config = MagicMock()
        mock_config.id = bot_id
        mock_config.name = "Test Bot"

        portfolio = SharedPortfolioManager(initial_capital=1_000_000)
        portfolio.set_strategy_allocation(strategy_id, "Test Strategy", 0.40, 5)

        portfolio.open_position(
            strategy_id=strategy_id,
            strategy_name="Test Strategy",
            symbol="RELIANCE",
            side=OrderSide.BUY,
            quantity=10,
            entry_price=2500.0,
            stop_loss=2450.0,
            take_profit=2600.0,
        )
        portfolio.open_position(
            strategy_id=strategy_id,
            strategy_name="Test Strategy",
            symbol="TCS",
            side=OrderSide.BUY,
            quantity=5,
            entry_price=3800.0,
            stop_loss=3700.0,
            take_profit=4000.0,
        )

        bot = MultiStrategyRunner.__new__(MultiStrategyRunner)
        bot.user_id = user_id
        bot.bot_config = mock_config
        bot.portfolio = portfolio
        bot.test_mode = True
        bot._replay_time = None
        return bot

    def test_execute_close_position_closes_single_position(self, db, test_user, test_bot, test_strategy):
        bot = self._make_runner_with_mixed_positions(test_user.id, test_bot.id, test_strategy.id)
        assert len(bot.portfolio.positions) == 2

        with patch.object(bot, "_get_data_fetcher", return_value=None), \
             patch.object(bot, "_persist_exit_to_db"):
            bot._execute_close_position("RELIANCE", 2600.0, strategy_id=test_strategy.id)

        assert len(bot.portfolio.positions) == 1
        remaining = list(bot.portfolio.positions.values())
        assert remaining[0].symbol == "TCS"
        assert remaining[0].quantity == 5

    def test_execute_close_position_without_strategy_id(self, db, test_user, test_bot, test_strategy):
        bot = self._make_runner_with_mixed_positions(test_user.id, test_bot.id, test_strategy.id)

        with patch.object(bot, "_get_data_fetcher", return_value=None), \
             patch.object(bot, "_persist_exit_to_db"):
            bot._execute_close_position("RELIANCE", 2600.0)

        assert len(bot.portfolio.positions) == 1

    def test_execute_close_position_unknown_symbol_noop(self, db, test_user, test_bot, test_strategy):
        bot = self._make_runner_with_mixed_positions(test_user.id, test_bot.id, test_strategy.id)

        with patch.object(bot, "_get_data_fetcher", return_value=None), \
             patch.object(bot, "_persist_exit_to_db") as persist:
            bot._execute_close_position("UNKNOWN", 100.0, strategy_id=test_strategy.id)

        persist.assert_not_called()
        assert len(bot.portfolio.positions) == 2

    def _seed_open_position_row(self, db, test_user, test_bot, strategy_id, bot):
        from db.models import Position as PositionModel
        pos = bot.portfolio.positions[f"{strategy_id}_RELIANCE"]
        db.add(PositionModel(
            user_id=test_user.id,
            bot_id=test_bot.id,
            strategy_id=strategy_id,
            strategy_name="Test Strategy",
            symbol="RELIANCE",
            side="BUY",
            quantity=pos.quantity,
            entry_price=pos.entry_price,
            stop_loss=pos.stop_loss,
            take_profit=pos.take_profit,
            entry_time=pos.entry_time,
            current_price=pos.entry_price,
        ))
        db.commit()

    def test_execute_close_position_persists_exit(self, db, test_user, test_bot, test_strategy):
        from db.models import Position as PositionModel
        from db.models import Trade as TradeModel

        strategy_id = test_strategy.id
        bot = self._make_runner_with_mixed_positions(test_user.id, test_bot.id, strategy_id)
        self._seed_open_position_row(db, test_user, test_bot, strategy_id, bot)

        with patch.object(bot, "_get_data_fetcher", return_value=None), \
             patch.object(bot, "_get_db_session", return_value=db):
            bot._execute_close_position("RELIANCE", 2600.0, strategy_id=strategy_id)

        assert f"{strategy_id}_RELIANCE" not in bot.portfolio.positions
        assert db.query(PositionModel).filter(PositionModel.symbol == "RELIANCE").count() == 0
        trades = db.query(TradeModel).filter(TradeModel.symbol == "RELIANCE").all()
        assert len(trades) == 1
        assert trades[0].exit_reason == "MANUAL_CLOSE"
        assert trades[0].exit_price == 2600.0

    def test_execute_close_position_persist_failure_keeps_position(
        self, db, test_user, test_bot, test_strategy, caplog
    ):
        import logging
        from db.models import Position as PositionModel
        from db.models import Trade as TradeModel

        strategy_id = test_strategy.id
        bot = self._make_runner_with_mixed_positions(test_user.id, test_bot.id, strategy_id)
        self._seed_open_position_row(db, test_user, test_bot, strategy_id, bot)

        with patch.object(bot, "_get_data_fetcher", return_value=None), \
             patch.object(bot, "_get_db_session", return_value=db), \
             patch.object(db, "commit", side_effect=RuntimeError("commit boom")), \
             caplog.at_level(logging.ERROR, logger="trading.runner"):
            bot._execute_close_position("RELIANCE", 2600.0, strategy_id=strategy_id)

        # Memory and DB still hold the position; nothing was half-written.
        assert f"{strategy_id}_RELIANCE" in bot.portfolio.positions
        assert db.query(PositionModel).filter(PositionModel.symbol == "RELIANCE").count() == 1
        assert db.query(TradeModel).filter(TradeModel.symbol == "RELIANCE").count() == 0
        assert any("EXIT PERSIST FAILED" in rec.getMessage() for rec in caplog.records)


@pytest.mark.integration
class TestCheckCommandFile:

    def _make_bot_with_mock_portfolio(self, user_id, bot_id):
        from trading.multi_strategy_runner import MultiStrategyRunner

        mock_config = MagicMock()
        mock_config.id = bot_id
        mock_config.name = "Test Bot"

        portfolio = MagicMock()
        portfolio.positions = {}

        bot = MultiStrategyRunner.__new__(MultiStrategyRunner)
        bot.user_id = user_id
        bot.bot_config = mock_config
        bot.portfolio = portfolio
        bot.test_mode = True
        return bot

    def test_check_command_file_close_all(self, db, test_user, test_bot):
        bot = self._make_bot_with_mock_portfolio(test_user.id, test_bot.id)
        cmd_dir = Path(f"/tmp/bot-cmd-{test_bot.id}")
        shutil.rmtree(cmd_dir, ignore_errors=True)
        cmd_dir.mkdir(parents=True, exist_ok=True)
        cmd_path = cmd_dir / f"{uuid.uuid4().hex}.json"

        cmd = {"action": "close_all", "prices": {"RELIANCE": 2600.0, "TCS": 4000.0}}
        cmd_path.write_text(json.dumps(cmd))

        with patch.object(bot, "_execute_close_all") as mock_exec:
            bot._check_command_file()

        mock_exec.assert_called_once_with({"RELIANCE": 2600.0, "TCS": 4000.0})
        assert not cmd_path.exists()
        shutil.rmtree(cmd_dir, ignore_errors=True)

    def test_check_command_file_close_position(self, db, test_user, test_bot):
        bot = self._make_bot_with_mock_portfolio(test_user.id, test_bot.id)
        cmd_dir = Path(f"/tmp/bot-cmd-{test_bot.id}")
        shutil.rmtree(cmd_dir, ignore_errors=True)
        cmd_dir.mkdir(parents=True, exist_ok=True)
        cmd_path = cmd_dir / f"{uuid.uuid4().hex}.json"

        cmd = {"action": "close_position", "symbol": "RELIANCE", "exit_price": 2600.0, "strategy_id": 1}
        cmd_path.write_text(json.dumps(cmd))

        with patch.object(bot, "_execute_close_position") as mock_exec:
            bot._check_command_file()

        mock_exec.assert_called_once_with("RELIANCE", 2600.0, 1)
        assert not cmd_path.exists()
        shutil.rmtree(cmd_dir, ignore_errors=True)

    def test_check_command_file_no_file_noop(self, db, test_user, test_bot):
        bot = self._make_bot_with_mock_portfolio(test_user.id, test_bot.id)
        cmd_dir = Path(f"/tmp/bot-cmd-{test_bot.id}")
        shutil.rmtree(cmd_dir, ignore_errors=True)

        with patch.object(bot, "_execute_close_all") as mock_exec:
            bot._check_command_file()

        mock_exec.assert_not_called()

    def test_check_command_file_malformedjson_handled_gracefully(self, db, test_user, test_bot):
        bot = self._make_bot_with_mock_portfolio(test_user.id, test_bot.id)
        cmd_dir = Path(f"/tmp/bot-cmd-{test_bot.id}")
        shutil.rmtree(cmd_dir, ignore_errors=True)
        cmd_dir.mkdir(parents=True, exist_ok=True)
        cmd_path = cmd_dir / f"{uuid.uuid4().hex}.json"
        cmd_path.write_text("not valid json")

        with patch.object(bot, "_execute_close_all") as mock_exec:
            bot._check_command_file()

        mock_exec.assert_not_called()
        assert not cmd_path.exists()
        shutil.rmtree(cmd_dir, ignore_errors=True)

    def test_check_command_file_close_all_without_prices(self, db, test_user, test_bot):
        bot = self._make_bot_with_mock_portfolio(test_user.id, test_bot.id)
        cmd_dir = Path(f"/tmp/bot-cmd-{test_bot.id}")
        shutil.rmtree(cmd_dir, ignore_errors=True)
        cmd_dir.mkdir(parents=True, exist_ok=True)
        cmd_path = cmd_dir / f"{uuid.uuid4().hex}.json"

        cmd = {"action": "close_all"}
        cmd_path.write_text(json.dumps(cmd))

        with patch.object(bot, "_execute_close_all") as mock_exec:
            bot._check_command_file()

        mock_exec.assert_called_once_with({})
        assert not cmd_path.exists()
        shutil.rmtree(cmd_dir, ignore_errors=True)
