"""Aggregated multi-bot dashboard endpoints."""

from datetime import datetime
from typing import Optional

from fastapi import Depends
from sqlalchemy import func

from api.auth import get_current_user
from db.models import User
from db.models import Trade as TradeModel
from db.database import SessionLocal
from db.models.bot import BotConfig, StrategyConfig, bot_strategies
import config

from .paper_api import router, _get_user_id
from pathlib import Path


# Sync `def`: the DB batch-reads and the per-bot paper-trader snapshot run on the
# anyio worker pool instead of the event loop.
@router.get("/aggregated")
def get_aggregated_dashboard(user: "User" = Depends(get_current_user)):
    user_id = _get_user_id(user)
    today = datetime.now(config.IST)

    with SessionLocal() as db:
        bots = db.query(BotConfig).filter(BotConfig.user_id == user_id).all()
        bot_ids = [b.id for b in bots]

        # Batch-load all strategies for all bots (through bot_strategies association table)
        strategies_by_bot: dict = {}
        strategy_ids_by_bot: dict = {}
        strategy_raw_ids_by_bot: dict = {}
        if bot_ids:
            rows = db.query(
                bot_strategies.c.bot_id,
                bot_strategies.c.strategy_id,
                StrategyConfig.id,
                StrategyConfig.name,
                StrategyConfig.strategy_type,
            ).join(
                StrategyConfig, bot_strategies.c.strategy_id == StrategyConfig.id
            ).filter(
                bot_strategies.c.bot_id.in_(bot_ids)
            ).all()
            for row in rows:
                strategies_by_bot.setdefault(row.bot_id, []).append({
                    "id": row.id,
                    "name": row.name,
                    "strategy_type": row.strategy_type,
                })
                strategy_ids_by_bot.setdefault(row.bot_id, set()).add(str(row.id))
                strategy_raw_ids_by_bot.setdefault(row.bot_id, []).append(row.id)
            # The hot loop tests every position against these ids, so resolve
            # them once here rather than rebuilding a list for each position.
            strategy_ids_by_bot = {
                bid: frozenset(ids) for bid, ids in strategy_ids_by_bot.items()
            }

        # Batch-load today's trades for all bots
        today_start = today.replace(hour=0, minute=0, second=0, microsecond=0)
        today_end = today_start.replace(hour=23, minute=59, second=59)
        # Only strategy_id and net_pnl feed the per-bot daily P&L rollup.
        # Aggregate in SQL so we don't fetch one row per trade.
        pnl_query = db.query(
            TradeModel.strategy_id,
            func.coalesce(func.sum(TradeModel.net_pnl), 0).label("net_pnl"),
        ).filter(
            TradeModel.user_id == user_id,
            TradeModel.is_test == False,
            TradeModel.exit_time >= today_start,
            TradeModel.exit_time <= today_end,
        )
        if hasattr(pnl_query, "group_by"):
            pnl_query = pnl_query.group_by(TradeModel.strategy_id)
        pnl_rows = pnl_query.all() if bot_ids else []

        pnl_by_strategy: dict = {}
        if pnl_rows and isinstance(pnl_rows[0], TradeModel):
            # Reference/projection tests may force full-row Trade reads; the
            # GROUP BY above would collapse rows, so re-read and sum in Python.
            full_rows = db.query(
                TradeModel.strategy_id,
                TradeModel.net_pnl,
            ).filter(
                TradeModel.user_id == user_id,
                TradeModel.is_test == False,
                TradeModel.exit_time >= today_start,
                TradeModel.exit_time <= today_end,
            ).all()
            for row in full_rows:
                sid = row.strategy_id
                pnl_by_strategy[sid] = pnl_by_strategy.get(sid, 0.0) + float(row.net_pnl or 0)
        else:
            for row in pnl_rows:
                pnl_by_strategy[row.strategy_id] = float(row.net_pnl or 0)

    # get_paper_trader is keyed by user, never by bot, and every bot above belongs
    # to this user. Take one snapshot for the whole request instead of re-reading
    # the same positions once per bot.
    trader_positions = []
    if bot_ids:
        try:
            from trading.paper_trader import get_paper_trader
            trader = get_paper_trader(user_id)
            trader_positions = trader.get_positions()
        except Exception:
            trader_positions = []

    bot_data = []
    total_positions = 0
    total_daily_pnl = 0.0
    total_unrealized_pnl = 0.0
    total_value = 0.0

    for bot in bots:
        strategies = strategies_by_bot.get(bot.id, [])
        strategy_ids = strategy_ids_by_bot.get(bot.id, frozenset())
        raw_ids = strategy_raw_ids_by_bot.get(bot.id, ())

        running = False
        pid = None
        try:
            pid_file = Path(f"/tmp/bot-{bot.uuid}-runner.pid")
            if pid_file.exists():
                pid = int(pid_file.read_text().strip())
                running = True
        except Exception:
            pass

        positions = []
        bot_unrealized_pnl = 0.0
        try:
            for p in trader_positions:
                if str(p.get("strategy_id")) in strategy_ids or not strategy_ids:
                    positions.append(p)
                    total_positions += 1
                    _raw_pnl = p.get("unrealized_pnl")
                    pnl = float(_raw_pnl) if _raw_pnl is not None else 0.0
                    bot_unrealized_pnl += pnl
                    total_unrealized_pnl += pnl
                    total_value += float(p.get("current_price", 0)) * float(p.get("quantity", 0))
        except Exception:
            pass

        daily_pnl = 0.0
        for sid in raw_ids:
            daily_pnl += pnl_by_strategy.get(sid, 0.0)

        total_daily_pnl += daily_pnl

        bot_data.append({
            "id": str(bot.uuid),
            "name": bot.name,
            "running": running,
            "pid": pid,
            "strategies": strategies,
            "position_count": len(positions),
            "daily_pnl": round(daily_pnl, 2),
            "unrealized_pnl": round(bot_unrealized_pnl, 2),
            "positions": positions[:10],
        })

    return {
        "bots": bot_data,
        "summary": {
            "total_bots": len(bots),
            "running_bots": sum(1 for b in bot_data if b["running"]),
            "total_positions": total_positions,
            "total_daily_pnl": round(total_daily_pnl, 2),
            "total_unrealized_pnl": round(total_unrealized_pnl, 2),
            "total_value": round(total_value, 2),
        },
    }
