import asyncio
from datetime import datetime, timedelta
from pathlib import Path
from typing import Annotated, Optional, Dict

from fastapi import HTTPException, Depends, Query
from pydantic import BaseModel
from sqlalchemy.orm import Session

from .bots_router import (
    router,
    get_user_id,
    get_bot_by_uuid,
    get_strategy_by_uuid,
    is_bot_running,
    start_bot_process,
    stop_bot_process,
    _bot_logs,
    get_bot_log_path,
    _get_existing_bot_log_path,
    _db_available,
    get_db,
    SessionLocal,
    is_headless_strategy,
    equity_bots_disabled,
)

from ._db import require_db, session_scope

from api.auth import get_current_user
from api.utils import _BUY_SIDES, _get_market_price
from api.bot_state import (
    enrich_position_pnl_fields,
    enrich_scan_item_metrics,
    get_bot_state,
)
from config import IST


def _resolve_user_id(user, user_id_query: Optional[int]) -> int:
    """Identity comes from the token; ``user_id_query`` is an admin-only override.

    The query parameter historically let a caller act as another user (the bot
    lookup and every trade filter used it), so a normal user could read another
    user's bot trades by passing their id. Non-admins may only pass their own id.
    """
    user_id = get_user_id(user)
    if user_id_query is None or user_id_query == user_id:
        return user_id
    if not getattr(user, "is_admin", False):
        raise HTTPException(status_code=403, detail="user_id_query requires admin")
    return user_id_query


def _run_db(fn, *args, db=None, **kwargs):
    """Sync counterpart of ``_db.run_db`` for the handlers in this module.

    The whole handler already runs on the anyio worker pool, so the session is
    created and used in that same worker (never handed to another thread).
    """
    with session_scope(db) as session:
        return fn(*args, session, **kwargs)


def _calc_costs(entry_price: float, exit_price: float, quantity: int, side: str) -> float:
    from backtest.costs import calculate_trading_costs
    return calculate_trading_costs(entry_price, exit_price, quantity, side)['total_costs']


class CloseAllRequest(BaseModel):
    prices: Dict[str, float] = {}


_sync_get_bot_logs_endpoint = None
_sync_get_bot_portfolio = None
_sync_get_bot_trades = None


def _get_sync_functions():
    global _sync_get_bot_logs_endpoint, _sync_get_bot_portfolio, _sync_get_bot_trades

    if _sync_get_bot_logs_endpoint is None:
        def _sync_get_bot_logs(bot_uuid: str, user_id: int, lines: int, db: Session) -> dict:
            bot = get_bot_by_uuid(bot_uuid, user_id, db)
            log_path = _bot_logs.get(bot.id) or get_bot_log_path(user_id, bot.id)
            # fallback to legacy /tmp or LOG_DIR scan
            if not log_path.exists():
                alt = _get_existing_bot_log_path(bot.id, user_id)
                if alt and alt.exists():
                    log_path = alt
            if not log_path or not log_path.exists():
                return {"logs": "", "message": "No logs available"}
            try:
                with open(log_path, 'r') as f:
                    all_lines = f.readlines()
                    recent_lines = all_lines[-lines:] if len(all_lines) > lines else all_lines
                return {
                    "logs": "".join(recent_lines),
                    "total_lines": len(all_lines),
                    "showing": len(recent_lines),
                }
            except Exception as e:
                return {"logs": "", "error": str(e)}

        _sync_get_bot_logs_endpoint = _sync_get_bot_logs

        def _sync_get_bot_portfolio(bot_uuid: str, user_id: int, db: Session) -> dict:
            bot = get_bot_by_uuid(bot_uuid, user_id, db)
            state = get_bot_state(bot.id, user_id, db)
            if not state:
                return {
                    "bot_id": bot.uuid,
                    "portfolio": {
                        "initial_capital": 1000000,
                        "cash": 1000000,
                        "margin_used": 0,
                        "available_margin": 1000000,
                        "position_value": 0,
                        "unrealized_pnl": 0,
                        "realized_pnl": 0,
                        "total_value": 1000000,
                        "total_pnl": 0,
                        "total_pnl_pct": 0,
                        "daily_pnl": 0,
                        "daily_pnl_pct": 0,
                        "total_positions": 0,
                        "trades_count": 0,
                    },
                    "watchlist": [],
                    "positions": [],
                    "strategies": {},
                    "timestamp": datetime.now(IST).isoformat(),
                }
            portfolio = dict(state["portfolio"])
            cash = portfolio.get("cash", 0)
            margin_used = portfolio.get("margin_used", 0)
            if "available_margin" not in portfolio:
                portfolio["available_margin"] = cash - margin_used
            if portfolio.get("daily_pnl_pct") is None:
                _base = portfolio.get("day_start_total_value")
                if _base is None:
                    _base = portfolio.get("initial_capital") or 0
                _daily = portfolio.get("daily_pnl") or 0
                portfolio["daily_pnl_pct"] = (_daily / _base * 100) if _base else 0.0
            return {
                "bot_id": bot.uuid,
                "portfolio": portfolio,
                "watchlist": state.get("watchlist", []),
                "positions": state["positions"],
                "strategies": state["strategies"],
                "timestamp": state["timestamp"],
            }

        _sync_get_bot_portfolio = _sync_get_bot_portfolio

        def _sync_get_bot_trades(bot_uuid: str, user_id: int, strategy_id: Optional[str],
                             limit: int, include_test: bool, db: Session) -> dict:
            from db.models import Trade as TradeModel, bot_strategies

            bot = get_bot_by_uuid(bot_uuid, user_id, db)

            result = db.execute(
                bot_strategies.select().where(bot_strategies.c.bot_id == bot.id)
            ).fetchall()
            bot_strategy_ids = [row.strategy_id for row in result]

            if not bot_strategy_ids:
                return {"bot_id": bot.uuid, "trades": [], "count": 0, "strategy_filter": strategy_id}

            strategy_internal_id = None
            if strategy_id is not None:
                strat = get_strategy_by_uuid(strategy_id, db)
                strategy_internal_id = strat.id

            query = db.query(TradeModel).filter(TradeModel.user_id == user_id)
            if bot_strategy_ids:
                query = query.filter(TradeModel.strategy_id.in_(bot_strategy_ids))
            if strategy_internal_id is not None:
                query = query.filter(TradeModel.strategy_id == strategy_internal_id)
            if not include_test:
                query = query.filter(TradeModel.is_test == False)
            query = query.order_by(TradeModel.exit_time.desc()).limit(limit)

            trades = [t.to_dict() for t in query.all()]
            from api.paper.history import _resolve_trade_bot_ids
            trades = _resolve_trade_bot_ids(trades)

            return {
                "bot_id": bot.uuid,
                "trades": trades,
                "count": len(trades),
                "strategy_filter": strategy_id,
            }

        _sync_get_bot_trades = _sync_get_bot_trades

    return _sync_get_bot_logs_endpoint, _sync_get_bot_portfolio, _sync_get_bot_trades


# Handlers in this module are sync `def` on purpose: FastAPI runs them on the
# anyio worker pool, so the SQLite/Redis/subprocess work never blocks the loop
# and does not queue behind the default executor the TV scans saturate.
@router.get("/{bot_id}/logs")
def get_bot_logs(
    bot_id: str,
    lines: int = 100,
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = get_user_id(user)
    sync_fn, _, _ = _get_sync_functions()
    return _run_db(sync_fn, bot_id, user_id, lines, db=db)


@router.get("/{bot_id}/portfolio")
def get_bot_portfolio(
    bot_id: str,
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = get_user_id(user)
    _, sync_fn, _ = _get_sync_functions()
    return _run_db(sync_fn, bot_id, user_id, db=db)


@router.get("/{bot_id}/positions")
def get_bot_positions(
    bot_id: str,
    strategy_id: Optional[str] = None,
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = get_user_id(user)
    with session_scope(db) as db:
        bot = get_bot_by_uuid(bot_id, user_id, db)

        state = get_bot_state(bot.id, user_id, db)
        positions = state['positions'] if state else []

        if not positions:
            from db.models import Position as PositionModel
            db_positions = db.query(PositionModel).filter(
                PositionModel.bot_id == bot.id,
            ).all()
            positions = [
                enrich_position_pnl_fields(
                    p.to_dict(), lot_size=getattr(p, 'lot_size', None)
                )
                for p in db_positions
            ]

        if strategy_id is not None:
            strat = get_strategy_by_uuid(strategy_id, db)
            positions = [p for p in positions if p.get('strategy_id') == strat.id]

        return {
            "bot_id": bot.uuid,
            "positions": positions,
            "count": len(positions),
        }


@router.get("/{bot_id}/trades")
def get_bot_trades(
    bot_id: str,
    strategy_id: Optional[str] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    include_test: bool = True,
    user_id_query: Optional[int] = None,
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = _resolve_user_id(user, user_id_query)
    _, _, sync_fn = _get_sync_functions()
    try:
        return _run_db(sync_fn, bot_id, user_id, strategy_id, limit, include_test, db=db)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to get trades: {str(e)}")


@router.post("/{bot_id}/start")
def start_bot(
    bot_id: str,
    test_mode: bool = False,
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = get_user_id(user)
    with session_scope(db) as db:
        bot = get_bot_by_uuid(bot_id, user_id, db)

        if not bot.is_active:
            bot.is_active = True
            db.commit()

        running, pid = is_bot_running(user_id, bot.id)
        if running:
            return {"message": f"Bot {bot_id} already running", "pid": pid}

        if equity_bots_disabled():
            raise HTTPException(
                status_code=409,
                detail="Equity bots are off (set EQUITY_BOTS_ENABLED=1 to enable)",
            )
        process = start_bot_process(user_id, bot.id, test_mode, bot.live_trading if hasattr(bot, 'live_trading') else False)
        if process is None:
            raise HTTPException(status_code=409, detail="Bot could not be started")

        return {
            "message": f"Bot {bot_id} started",
            "pid": process.pid,
            "log_file": str(_bot_logs.get(bot.id)),
        }


@router.post("/start-all")
def start_all_bots(
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    """Start all inactive/stopped bots for the current user."""
    if equity_bots_disabled():
        return {"message": "Equity bots are off (set EQUITY_BOTS_ENABLED=1 to enable)",
                "started": []}
    require_db(_db_available)
    user_id = get_user_id(user)
    with session_scope(db) as db:
        from db.models import BotConfig
        bots = db.query(BotConfig).filter(
            BotConfig.user_id == user_id,
            BotConfig.is_active == True,
        ).all()

        started = []
        for bot in bots:
            # Never start a headless (options-paper) bot with the equity runner.
            try:
                if any(is_headless_strategy(s.strategy_type) for s in bot.strategies):
                    continue
            except Exception:
                pass
            running, _ = is_bot_running(user_id, bot.id)
            if not running:
                try:
                    start_bot_process(user_id, bot.id, live_trading=bot.live_trading)
                    started.append({"id": bot.uuid, "name": bot.name})
                except Exception as e:
                    print(f"[red]Failed to start bot {bot.name}: {e}[/red]")

        return {
            "message": f"Started {len(started)} bot(s)",
            "started": started,
        }


@router.post("/stop-all")
def stop_all_bots(
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    """Stop all running bots for the current user."""
    require_db(_db_available)
    user_id = get_user_id(user)
    with session_scope(db) as db:
        import concurrent.futures
        from db.models import BotConfig
        bots = db.query(BotConfig).filter(
            BotConfig.user_id == user_id,
            BotConfig.is_active == True,
        ).all()

        running_bots = []
        for bot in bots:
            running, pid = is_bot_running(user_id, bot.id)
            if running:
                running_bots.append(bot)

        stopped = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
            fut_to_bot = {
                pool.submit(stop_bot_process, user_id, bot.id): bot
                for bot in running_bots
            }
            for fut in concurrent.futures.as_completed(fut_to_bot):
                bot = fut_to_bot[fut]
                stopped.append({"id": bot.uuid, "name": bot.name})

        return {
            "message": f"Stopped {len(stopped)} bot(s)",
            "stopped": stopped,
        }


@router.post("/{bot_id}/stop")
def stop_bot(
    bot_id: str,
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = get_user_id(user)
    with session_scope(db) as db:
        bot = get_bot_by_uuid(bot_id, user_id, db)

        running, pid = is_bot_running(user_id, bot.id)
        if not running:
            return {"message": f"Bot {bot_id} is not running"}

        stop_bot_process(user_id, bot.id)

        return {"message": f"Bot {bot_id} stopped"}


@router.get("/{bot_id}/scan")
def get_bot_scan(
    bot_id: str,
    strategy_id: Optional[str] = None,
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = get_user_id(user)
    with session_scope(db) as db:
        bot = get_bot_by_uuid(bot_id, user_id, db)

        state = get_bot_state(bot.id, user_id, db)
        scan_items = state['scan_items'] if state else []
        running, _ = is_bot_running(user_id, bot.id)

        # Filter out scan items that already have open positions
        positions = state['positions'] if state and state.get('positions') else []
        if not positions:
            from db.models import Position as PositionModel
            db_positions = db.query(PositionModel).filter(
                PositionModel.bot_id == bot.id,
            ).all()
            positions = [p.to_dict() for p in db_positions]
        position_keys = {(p.get('symbol', ''), p.get('strategy_id')) for p in positions}
        scan_items = [s for s in scan_items if (s.get('symbol', ''), s.get('strategy_id')) not in position_keys]

        if strategy_id is not None:
            strat = get_strategy_by_uuid(strategy_id, db)
            scan_items = [s for s in scan_items if s.get('strategy_id') == strat.id]

        scan_items = [
            enrich_scan_item_metrics(dict(s) if isinstance(s, dict) else s)
            for s in scan_items
        ]

        return {
            "bot_id": bot.uuid,
            "scan_items": scan_items,
            "count": len(scan_items),
            "timestamp": state['timestamp'] if state else datetime.now(IST).isoformat(),
            "bot_running": running,
        }


@router.post("/{bot_id}/close-all")
def close_all_bot_positions(
    bot_id: str,
    request: CloseAllRequest = CloseAllRequest(),
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = get_user_id(user)
    try:
        with session_scope(db) as db:
            bot = get_bot_by_uuid(bot_id, user_id, db)
            running, pid = is_bot_running(user_id, bot.id)

            from db.models import Position as _Pos, Trade as _Trade
            from config import IST
            positions = db.query(_Pos).filter(_Pos.bot_id == bot.id).all()

            if running:
                import json, uuid
                cmd_dir = Path(f"/tmp/bot-cmd-{bot.id}")
                cmd_dir.mkdir(parents=True, exist_ok=True)
                cmd_path = cmd_dir / f"{uuid.uuid4().hex}.json"
                cmd_path.write_text(json.dumps({
                    "action": "close_all",
                    "prices": request.prices,
                }))
                return {
                    "status": "signal_sent",
                    "message": f"Close signal sent to bot for {len(positions)} positions",
                    "bot_running": True,
                    "bot_pid": pid,
                }

            closed_count = 0
            cmd_dir = Path(f"/tmp/bot-cmd-{bot.id}")
            if cmd_dir.is_dir():
                import shutil
                shutil.rmtree(cmd_dir, ignore_errors=True)
            if positions:
                for pos in positions:
                    exit_price = request.prices.get(pos.symbol, pos.current_price or pos.entry_price)
                    _mp = _get_market_price(pos.symbol)
                    if _mp is not None:
                        exit_price = _mp
                    side = pos.side.upper()
                    if side in _BUY_SIDES:
                        pnl = (exit_price - pos.entry_price) * pos.quantity
                        pnl_pct = ((exit_price - pos.entry_price) / pos.entry_price) * 100
                    else:
                        pnl = (pos.entry_price - exit_price) * pos.quantity
                        pnl_pct = ((pos.entry_price - exit_price) / pos.entry_price) * 100
                    costs = _calc_costs(pos.entry_price, exit_price, pos.quantity, side)
                    trade = _Trade(
                        user_id=user_id,
                        bot_id=bot.id,
                        strategy_id=pos.strategy_id,
                        strategy_name=pos.strategy_name or "",
                        symbol=pos.symbol,
                        side=side,
                        quantity=pos.quantity,
                        entry_price=pos.entry_price,
                        exit_price=exit_price,
                        entry_time=pos.entry_time,
                        exit_time=datetime.now(IST),
                        stop_loss=pos.stop_loss or 0.0,
                        take_profit=pos.take_profit or 0.0,
                        pnl=round(pnl, 2),
                        pnl_pct=round(pnl_pct, 2),
                        costs=round(costs, 2),
                        net_pnl=round(pnl - costs, 2),
                        exit_reason="MANUAL_CLOSE",
                        reason="Closed via Close All",
                        peak_price=pos.peak_price or pos.entry_price,
                        low_price=pos.low_price or pos.entry_price,
                        source="live",
                    )
                    db.add(trade)
                    db.delete(pos)
                    closed_count += 1
                db.commit()

        return {"status": "success", "message": f"Closed {closed_count} positions", "bot_running": False}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to close positions: {str(e)}")


@router.get("/{bot_id}/performance")
def get_bot_performance(
    bot_id: str,
    days: int = 30,
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = get_user_id(user)
    with session_scope(db) as db:
        bot = get_bot_by_uuid(bot_id, user_id, db)

        state = get_bot_state(bot.id, user_id, db)

        if not state:
            return {
                "bot_id": bot.uuid,
                "summary": {
                    "total_pnl": 0,
                    "total_pnl_pct": 0,
                    "daily_pnl": 0,
                    "total_trades": 0,
                    "total_positions": 0,
                },
                "by_strategy": {},
                "period_days": days,
                "timestamp": datetime.now(IST).isoformat(),
            }

        portfolio = state['portfolio']
        strategies = state['strategies']

        total_trades = sum(
            s.get('portfolio_status', {}).get('trades_count', 0)
            for s in strategies.values()
        )

        return {
            "bot_id": bot.uuid,
            "summary": {
                "total_pnl": portfolio.get('total_pnl', 0),
                "total_pnl_pct": portfolio.get('total_pnl_pct', 0),
                "daily_pnl": portfolio.get('daily_pnl', 0),
                "total_trades": total_trades,
                "total_positions": portfolio.get('total_positions', 0),
            },
            "by_strategy": {
                strat_id: {
                    "name": strat_data.get('name'),
                    "pnl": strat_data.get('portfolio_status', {}).get('total_pnl', 0),
                    "trades": strat_data.get('portfolio_status', {}).get('trades_count', 0),
                    "positions": strat_data.get('portfolio_status', {}).get('positions_count', 0),
                }
                for strat_id, strat_data in strategies.items()
            },
            "period_days": days,
            "timestamp": state['timestamp'],
        }


@router.get("/{bot_id}/performance/compare")
def compare_strategy_performance(
    bot_id: str,
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = get_user_id(user)
    with session_scope(db) as db:
        bot = get_bot_by_uuid(bot_id, user_id, db)

        state = get_bot_state(bot.id, user_id, db)

        if not state:
            return {
                "bot_id": bot.uuid,
                "comparison": [],
                "timestamp": datetime.now(IST).isoformat(),
            }

        strategies = state['strategies']

        comparison = []
        for strat_id, strat_data in strategies.items():
            status = strat_data.get('portfolio_status', {})
            comparison.append({
                "strategy_id": int(strat_id),
                "strategy_name": strat_data.get('name'),
                "status": strat_data.get('status'),
                "trades": status.get('trades_count', 0),
                "positions": status.get('positions_count', 0),
                "realized_pnl": status.get('realized_pnl', 0),
                "unrealized_pnl": status.get('unrealized_pnl', 0),
                "total_pnl": status.get('total_pnl', 0),
                "capital_used": status.get('capital_used', 0),
                "capital_used_pct": status.get('capital_used_pct', 0),
            })

        comparison.sort(key=lambda x: x['total_pnl'], reverse=True)

        return {
            "bot_id": bot.uuid,
            "comparison": comparison,
            "timestamp": state['timestamp'],
        }


@router.get("/{bot_id}/trade-count")
def get_bot_trade_count(
    bot_id: str,
    user_id_query: Optional[int] = None,
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = _resolve_user_id(user, user_id_query)
    with session_scope(db) as db:
        bot = get_bot_by_uuid(bot_id, user_id, db)

        try:
            from db.models import Trade as TradeModel, bot_strategies
            with SessionLocal() as session:
                result = session.execute(
                    bot_strategies.select().where(bot_strategies.c.bot_id == bot.id)
                ).fetchall()
                strategy_ids = [row.strategy_id for row in result]

                count = session.query(TradeModel).filter(
                    TradeModel.user_id == user_id,
                    TradeModel.is_test == False,
                    TradeModel.strategy_id.in_(strategy_ids),
                ).count()

            return {"count": count}

        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Failed to get trade count: {str(e)}")


@router.get("/{bot_id}/strategy-performance")
def get_strategy_performance(
    bot_id: str,
    days: Annotated[int, Query(ge=1, le=36500)] = 30,
    include_test: bool = True,
    user_id_query: Optional[int] = None,
    user=Depends(get_current_user),
    db: Session = Depends(get_db) if get_db else None
):
    require_db(_db_available)
    user_id = _resolve_user_id(user, user_id_query)
    with session_scope(db) as db:
        bot = get_bot_by_uuid(bot_id, user_id, db)

        try:
            from db.models import Trade as TradeModel
            from db.models import bot_strategies
            from sqlalchemy import case, func

            cutoff = datetime.now(IST) - timedelta(days=days)
            result = db.execute(
                bot_strategies.select().where(bot_strategies.c.bot_id == bot.id)
            ).fetchall()
            bot_strategy_ids = [row.strategy_id for row in result]

            # One aggregate row per strategy instead of every trade row. The
            # classification is the old Python one: win = net_pnl > 0,
            # loss = net_pnl < 0, breakeven (== 0) and NULL are neither; the
            # win_rate denominator stays total trades. SUM ignores NULLs,
            # which matches the old ``x or 0`` sums, and the per-strategy
            # rounding below happens in Python exactly as before.
            aggregates = (
                db.query(
                    TradeModel.strategy_id,
                    # Invariant (application-level, not schema-enforced): a
                    # strategy_id always carries one strategy_name, so MAX()
                    # is only a deterministic tie-break for corrupt/mixed
                    # data. The old rollup took the first row in query order
                    # (no ORDER BY) - arbitrary. MAX() is the pinned contract,
                    # covered by the mixed-name parity test.
                    func.max(TradeModel.strategy_name).label("strategy_name"),
                    func.count().label("trades"),
                    func.sum(case((TradeModel.net_pnl > 0, 1), else_=0)).label("winners"),
                    func.sum(case((TradeModel.net_pnl < 0, 1), else_=0)).label("losers"),
                    func.sum(TradeModel.pnl).label("total_pnl"),
                    func.sum(TradeModel.net_pnl).label("net_pnl"),
                    func.sum(TradeModel.costs).label("total_costs"),
                    func.sum(
                        case((TradeModel.net_pnl > 0, TradeModel.net_pnl))
                    ).label("win_pnl"),
                    func.sum(
                        case((TradeModel.net_pnl < 0, TradeModel.net_pnl))
                    ).label("loss_pnl"),
                )
                .filter(
                    TradeModel.user_id == user_id,
                    TradeModel.exit_time.isnot(None),
                    TradeModel.exit_time >= cutoff,
                    TradeModel.strategy_id.in_(bot_strategy_ids),
                )
            )
            if not include_test:
                aggregates = aggregates.filter(TradeModel.is_test == False)
            aggregates = (
                aggregates.group_by(TradeModel.strategy_id)
                .order_by(TradeModel.strategy_id)
                .all()
            )

            bot_performance = {}
            for row in aggregates:
                sid = row.strategy_id
                trades = int(row.trades or 0)
                winners = int(row.winners or 0)
                losers = int(row.losers or 0)
                # ``or 0`` would turn a legitimate -0.0 into 0; keep the None
                # check so the rounded value stays bit-identical to the old
                # Python sum.
                total_pnl = row.total_pnl if row.total_pnl is not None else 0
                net_pnl = row.net_pnl if row.net_pnl is not None else 0
                total_costs = row.total_costs if row.total_costs is not None else 0
                win_pnl = row.win_pnl if row.win_pnl is not None else 0
                loss_pnl = row.loss_pnl if row.loss_pnl is not None else 0
                bot_performance[str(sid)] = {
                    'strategy_id': sid,
                    'strategy_name': row.strategy_name,
                    'trades': trades,
                    'winners': winners,
                    'losers': losers,
                    'win_rate': round(winners / trades * 100, 2) if trades else 0,
                    'total_pnl': round(total_pnl, 2),
                    'net_pnl': round(net_pnl, 2),
                    'total_costs': round(total_costs, 2),
                    'avg_win': round(win_pnl / winners, 2) if winners else 0,
                    'avg_loss': round(loss_pnl / losers, 2) if losers else 0,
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

            return {
                "bot_id": bot.uuid,
                "by_strategy": bot_performance,
                "combined": combined,
            }

        except Exception as e:
            raise HTTPException(status_code=500, detail=f"Failed to get strategy performance: {str(e)}")


def _collect_active_bots() -> dict[int, list[tuple[int, bool]]]:
    """Active non-headless bots grouped by owner, read in one worker thread."""
    from db.database import SessionLocal
    from db.models.bot import BotConfig
    from sqlalchemy.orm import selectinload

    user_bots: dict[int, list[tuple[int, bool]]] = {}
    with SessionLocal() as db:
        bots = (
            db.query(BotConfig)
            .options(selectinload(BotConfig.strategies))
            .filter(
                BotConfig.is_active == True,
                BotConfig.user_id.isnot(None),
            )
            .all()
        )
        for b in bots:
            # Options-paper bots are headless (run by options_paper.runner, not
            # the equity runner). Restarting one here is what produced the OPT_*
            # restart storm — never scan them.
            try:
                if any(is_headless_strategy(s.strategy_type) for s in b.strategies):
                    continue
            except Exception:
                pass
            user_bots.setdefault(b.user_id, []).append(
                (b.id, bool(getattr(b, 'live_trading', False)))
            )
    return user_bots


async def bot_auto_recovery_task():
    """Periodically check and restart crashed bots.

    Stays async (it is a lifespan background task) but every blocking step —
    the market-open check and the bot scan — is offloaded to a worker thread.
    """
    from .bots_router import is_bot_running, start_bot_process

    if equity_bots_disabled():
        print("[Auto-Recovery] Equity bots are off — task idle (set EQUITY_BOTS_ENABLED=1 to enable)")
        return

    await asyncio.sleep(30)
    while True:
        try:
            # Out of hours a bot has nothing to do, and restarting is actively
            # harmful: with the market shut the process exits immediately, so
            # this task would crash-loop every active bot in a tight 60s cycle.
            # Only recover during the session.
            try:
                from trading.utils import is_market_open

                market_open = await asyncio.to_thread(lambda: bool(is_market_open()))
            except Exception:
                # Never let a market-check failure cause a restart storm.
                market_open = False

            if not market_open:
                await asyncio.sleep(60)
                continue

            user_bots = await asyncio.to_thread(_collect_active_bots)

            for user_id, bot_entries in user_bots.items():
                for bot_id, live_trading in bot_entries:
                    # Don't restart a bot the user explicitly stopped.
                    from .bots_router import _is_bot_intentionally_stopped
                    if _is_bot_intentionally_stopped(user_id, bot_id):
                        continue
                    running, pid = is_bot_running(user_id, bot_id)
                    if running is None:
                        # Redis/process-table status unknown — don't restart.
                        continue
                    if running is False:
                        print(f"[Auto-Recovery] Bot {bot_id} (user {user_id}) crashed — restarting...")
                        try:
                            # Preserve the bot's trading mode — a LIVE bot must
                            # not silently come back as PAPER (and vice versa).
                            start_bot_process(user_id, bot_id, live_trading=live_trading)
                            print(f"[Auto-Recovery] Bot {bot_id} restarted")
                        except Exception as e:
                            print(f"[Auto-Recovery] Restart failed for bot {bot_id}: {e}")
        except asyncio.CancelledError:
            print("[Auto-Recovery] Task cancelled")
            break
        except Exception as e:
            print(f"[Auto-Recovery] Error: {e}")

        await asyncio.sleep(60)
