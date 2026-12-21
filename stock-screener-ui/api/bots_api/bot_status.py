from datetime import datetime
from typing import List

from config import IST

from fastapi import HTTPException, Depends
from sqlalchemy.orm import Session

from api.auth import get_current_user

from api.bot_state import get_bot_state

from .bots_router import (
    router,
    get_db,
    get_user_id,
    get_bot_by_uuid,
    is_bot_running,
    _db_available,
)
from ._db import require_db, run_db
from .requests import BotResponse, BotStatusResponse, BotSummaryResponse, BotSummaryStrategy


def _sync_list_available_strategies(db: Session) -> list:
    from db.models import StrategyConfig
    
    strategies = db.query(StrategyConfig).filter(
        StrategyConfig.is_active == True
    ).all()
    return [
        {
            "id": s.uuid,
            "name": s.name,
            "strategy_type": s.strategy_type,
            "is_template": s.is_template,
            "is_default": s.is_default,
            "sl_pct": s.sl_pct,
            "tp_pct": s.tp_pct,
            "max_positions": s.max_positions,
            "or_minutes": s.or_minutes,
            "min_or_range_pct": s.min_or_range_pct,
            "max_or_range_pct": s.max_or_range_pct,
            "max_distance_from_or_pct": s.max_distance_from_or_pct,
            "cooldown_minutes": s.cooldown_minutes,
            "enable_shorts": s.enable_shorts,
            "eod_exit_hour": s.eod_exit_hour,
            "eod_exit_minute": s.eod_exit_minute,
            "pivot_type": s.pivot_type,
            "breakout_buffer_pct": s.breakout_buffer_pct,
            "entry_threshold_pct": s.entry_threshold_pct,
            "min_breakout_pct": s.min_breakout_pct,
            "near_high_threshold_pct": s.near_high_threshold_pct,
            "min_bars_since_52w_high": s.min_bars_since_52w_high,
            "enable_trailing_stop": s.enable_trailing_stop,
            "trailing_stop_pct": s.trailing_stop_pct,
            "max_holding_days": s.max_holding_days,
            "cooldown_days": s.cooldown_days,
            "ema_fast_period": s.ema_fast_period,
            "ema_slow_period": s.ema_slow_period,
        }
        for s in strategies
    ]


def _sync_list_bots(user_id: int, db: Session) -> list:
    from db.models import BotConfig, BotRuntimeState, StrategyConfig
    from .bots_router import bot_strategies, is_bot_running
    from api.watchlist_utils import parse_watchlist_json

    bots = db.query(BotConfig).filter(BotConfig.user_id == user_id).order_by(BotConfig.name).all()
    if not bots:
        return []

    bot_ids = [bot.id for bot in bots]

    # Batch: strategy links + strategy rows (avoids 2N queries from bot_to_response).
    strategy_rows_by_bot: dict[int, list] = {bot_id: [] for bot_id in bot_ids}
    strategy_ids: list[int] = []
    link_rows = db.execute(
        bot_strategies.select().where(bot_strategies.c.bot_id.in_(bot_ids))
    ).fetchall()
    for row in link_rows:
        strategy_rows_by_bot.setdefault(row.bot_id, []).append(row)
        strategy_ids.append(row.strategy_id)

    strategies_by_id = {
        s.id: s
        for s in db.query(StrategyConfig).filter(StrategyConfig.id.in_(list(set(strategy_ids)))).all()
    } if strategy_ids else {}

    # Batch: runtime state (avoids N queries).
    runtime_by_bot = {
        rs.bot_id: rs
        for rs in db.query(BotRuntimeState).filter(BotRuntimeState.bot_id.in_(bot_ids)).all()
    }

    responses = []
    for bot in bots:
        running, pid = is_bot_running(user_id, bot.id)
        status_unknown = running is None
        running = bool(running)

        strategies = []
        for row in strategy_rows_by_bot.get(bot.id, []):
            strategy = strategies_by_id.get(row.strategy_id)
            if strategy:
                strategies.append({
                    'id': strategy.uuid,
                    'strategy_id': strategy.uuid,
                    'name': strategy.name,
                    'strategy_type': strategy.strategy_type,
                    'max_positions': row.max_positions,
                    'capital_allocation_pct': row.capital_allocation_pct,
                    'enable_shorts': strategy.enable_shorts,
                })

        bot_runtime = runtime_by_bot.get(bot.id)
        watchlist, strategy_watchlists = parse_watchlist_json(
            getattr(bot_runtime, "watchlist", None) if bot_runtime else None
        )

        responses.append(BotResponse(
            id=str(bot.uuid) if bot.uuid else str(bot.id),
            uuid=str(bot.uuid) if bot.uuid else "",
            name=bot.name,
            is_active=bot.is_active,
            max_total_positions=bot.max_total_positions,
            max_total_capital_pct=bot.max_total_capital_pct,
            max_daily_loss_pct=bot.max_daily_loss_pct if hasattr(bot, 'max_daily_loss_pct') and bot.max_daily_loss_pct is not None else 0.03,
            live_trading=bot.live_trading if hasattr(bot, 'live_trading') else False,
            strategies=strategies,
            created_at=bot.created_at.isoformat() if bot.created_at else None,
            updated_at=bot.updated_at.isoformat() if bot.updated_at else None,
            status="UNKNOWN" if status_unknown else ("RUNNING" if running else "STOPPED"),
            process_id=pid if pid else None,
            running=running,
            pid=pid if pid else None,
            error="Redis unavailable — status may be inaccurate" if status_unknown else None,
            watchlist=watchlist,
            strategy_watchlists=strategy_watchlists,
        ))
    return responses


def _sync_get_bot_status(bot_uuid: str, user_id: int, db: Session) -> BotStatusResponse:
    bot = get_bot_by_uuid(bot_uuid, user_id, db)
    running, pid = is_bot_running(user_id, bot.id)
    status_unknown = running is None
    running = bool(running)
    state = get_bot_state(bot.id, user_id, db)
    if not state:
        return BotStatusResponse(
            bot_id=bot.uuid,
            bot_name=bot.name,
            running=running,
            pid=pid,
            status_unknown=status_unknown,
            portfolio={
                "initial_capital": 1000000,
                "cash": 1000000,
                "total_value": 1000000,
                "total_pnl": 0,
                "total_pnl_pct": 0,
            },
            strategies={},
            positions=[],
            last_update=datetime.now(IST).isoformat(),
        )
    return BotStatusResponse(
        bot_id=bot.uuid,
        bot_name=bot.name,
        running=running,
        pid=pid,
        status_unknown=status_unknown,
        portfolio=state.get('portfolio'),
        strategies=state.get('strategies'),
        positions=state.get('positions'),
        last_update=state.get('timestamp'),
    )


def _sync_list_bots_summary(user_id: int, db: Session) -> list:
    from db.models import BotConfig, Position, StrategyConfig
    from sqlalchemy import func, text

    bots = db.query(BotConfig).filter(BotConfig.user_id == user_id).order_by(BotConfig.name).all()
    if not bots:
        return []

    bot_ids = [b.id for b in bots]

    position_counts = {}
    if bot_ids:
        placeholders = ",".join(":" + str(i) for i in range(len(bot_ids)))
        params = {"uid": user_id}
        for i, bid in enumerate(bot_ids):
            params[str(i)] = bid
        rows = db.execute(
            text(
                f"SELECT bot_id, COUNT(*) as cnt FROM positions "
                f"WHERE user_id = :uid AND (is_test = 0 OR is_test IS NULL) "
                f"AND bot_id IN ({placeholders}) GROUP BY bot_id"
            ),
            params,
        ).fetchall()
        for row in rows:
            position_counts[row[0]] = row[1]

    strat_map: dict[int, list] = {}
    if bot_ids:
        all_strat_rows = db.execute(
            text(
                "SELECT bs.bot_id, sc.uuid, sc.name, sc.strategy_type "
                "FROM bot_strategies bs "
                "JOIN strategy_configs sc ON sc.id = bs.strategy_id "
                "WHERE bs.bot_id IN ({})".format(
                    ",".join(f":bid_{i}" for i in range(len(bot_ids)))
                )
            ),
            {f"bid_{i}": bid for i, bid in enumerate(bot_ids)},
        ).fetchall()
        for sr in all_strat_rows:
            strat_map.setdefault(sr.bot_id, []).append(
                BotSummaryStrategy(id=sr.uuid, name=sr.name, strategy_type=sr.strategy_type)
            )

    result = []
    for bot in bots:
        running, pid = is_bot_running(user_id, bot.id)
        status_unknown = running is None
        running = bool(running)

        if running:
            status = "RUNNING"
        elif status_unknown:
            status = "UNKNOWN"
        else:
            status = "STOPPED"

        strategies = strat_map.get(bot.id, [])

        result.append(BotSummaryResponse(
            id=bot.uuid,
            name=bot.name,
            is_active=bot.is_active,
            live_trading=bot.live_trading if hasattr(bot, 'live_trading') else False,
            running=running,
            pid=pid,
            status=status,
            position_count=position_counts.get(bot.id, 0),
            strategies=strategies,
        ))

    return result


@router.get("/available-strategies")
async def list_available_strategies(
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    return await run_db(_sync_list_available_strategies, db=db)


@router.get("", response_model=List[BotResponse])
async def list_bots(
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = get_user_id(user)
    return await run_db(_sync_list_bots, user_id, db=db)


@router.get("/summary", response_model=List[BotSummaryResponse])
async def list_bots_summary(
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = get_user_id(user)
    return await run_db(_sync_list_bots_summary, user_id, db=db)


@router.get("/{bot_id}/status", response_model=BotStatusResponse)
async def get_bot_status(
    bot_id: str,
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = get_user_id(user)
    return await run_db(_sync_get_bot_status, bot_id, user_id, db=db)
