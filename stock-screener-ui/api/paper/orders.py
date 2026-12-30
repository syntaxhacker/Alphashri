"""
Order endpoints for Paper Trading API.
"""

import logging
from datetime import datetime
from fastapi import HTTPException, Depends
from pydantic import BaseModel, Field

logger = logging.getLogger(__name__)

class PositionNotesUpdate(BaseModel):
    notes: str | None = Field(None, max_length=500)
    reason: str | None = Field(None, max_length=500)

from trading.paper_trader import get_paper_trader, paper_trader_lock, OrderSide, ExitReason
from trading.risk_manager import get_risk_manager
from api.auth import get_current_user
from db.models import User

from .paper_api import router, _get_user_id
from .requests import OrderRequest, ClosePositionRequest, UpdatePricesRequest
from .helpers import build_trade_log_entry, trader_lock
from api.utils import _BUY_SIDES, _get_market_price


class StrategyOrderRequest(OrderRequest):
    """OrderRequest with an optional registered strategy attribution."""

    strategy_id: str | int | None = None
    strategy_name: str | None = None


def _resolve_order_strategy(
    strategy_id: str | int | None,
    strategy_name: str | None,
) -> tuple[int | None, str | None]:
    """Resolve a strategy UUID/internal id to its registered StrategyConfig id + name."""
    if strategy_id is None:
        return None, strategy_name

    from db.database import SessionLocal
    from db.models import StrategyConfig

    raw = str(strategy_id).strip()
    with SessionLocal() as db:
        if isinstance(strategy_id, int) or raw.isdigit():
            config = db.query(StrategyConfig).filter(StrategyConfig.id == int(raw)).first()
        else:
            config = db.query(StrategyConfig).filter(StrategyConfig.uuid == raw).first()
    if config is None:
        raise HTTPException(status_code=422, detail=f"Unknown strategy_id: {strategy_id}")
    return config.id, config.name


def _calc_costs(entry_price: float, exit_price: float, quantity: int, side: str) -> float:
    from backtest.costs import calculate_trading_costs
    return calculate_trading_costs(entry_price, exit_price, quantity, side)['total_costs']


def _validation_detail(reason: str) -> str:
    """Add the next step to risk-manager rejections the user can act on."""
    if reason.startswith("Max positions"):
        return f"{reason}. Close a position before opening another."
    if reason.startswith("Total exposure"):
        return f"{reason}. Reduce quantity or close a position."
    return reason


def _close_failed_detail(symbol: str) -> dict:
    return {
        "code": "close_failed",
        "message": (
            f"We couldn't close {symbol}. The position may still be open - "
            "refresh positions and retry."
        ),
    }


def _cancelled_order_reason(trader, order, request, cash_before: float, duplicate: bool) -> tuple[str, str]:
    """Return the reason a paper order was CANCELLED.

    The paper engine records the reason on the order (`reason_code` /
    `reason_message`), so the API just forwards it. Orders constructed
    without a reason (older callers, test doubles) fall back to inferring it
    from the portfolio state: a duplicate is known before placing, a partial
    quantity means the cash check failed, and a full-size order the cash
    could not cover is also a cash failure because a retry would not fill it
    either.
    """
    if order.reason_code:
        return order.reason_code, order.reason_message or ""

    symbol = order.symbol
    if duplicate:
        return (
            "duplicate_position",
            f"You already have an open position in {symbol}. Close it before opening another.",
        )

    slippage = getattr(trader, "slippage_pct", 0.0)
    if not isinstance(slippage, (int, float)):
        slippage = 0.0
    side = getattr(order.side, "value", order.side)
    fill_price = request.price * (1 + slippage) if side == "BUY" else request.price * (1 - slippage)

    if order.quantity < request.quantity or fill_price * order.quantity > cash_before:
        return (
            "insufficient_cash",
            f"Not enough cash to open {symbol} at this size. Reduce quantity or close a position.",
        )
    return (
        "no_fill",
        f"The paper engine did not fill the {symbol} order this time. Retry in a moment.",
    )


# Sync `def` throughout: these handlers touch the paper trader (in-memory but
# SQLite-backed) and the positions/trades tables, so FastAPI must run them on the
# anyio worker pool rather than on the event loop.


def _close_position_in_db(db, user_id: int, symbol: str, exit_price: float) -> dict:
    """Close one bot-managed position in the DB exactly once.

    The positions/trades rows are shared with bot subprocesses, so a plain
    read-modify-write (read row, insert trade, delete row) can book the same
    position twice or delete a row a bot has just updated. The delete below is
    a compare-and-set on the values the trade was priced from, and the trade
    insert commits in the same transaction: a losing racer deletes 0 rows and
    gets 404/409 instead of a second trade.
    """
    from db.models import Position as _Pos, Trade as _Trade
    from config import IST

    pos = db.query(_Pos).filter(
        _Pos.user_id == user_id,
        _Pos.symbol == symbol,
    ).first()
    if pos is None:
        raise HTTPException(status_code=404, detail=f"No position found for {symbol}")

    # Snapshot everything before the row can change or vanish: after the
    # conditional delete the ORM instance is expunged, so nothing may
    # lazy-load later.
    pos_id = pos.id
    quantity = int(pos.quantity)
    entry_price = float(pos.entry_price)
    side = (pos.side or "").upper()
    bot_id = pos.bot_id
    strategy_id = pos.strategy_id
    strategy_name = pos.strategy_name or ""
    entry_time = pos.entry_time
    stop_loss = pos.stop_loss or 0.0
    take_profit = pos.take_profit or 0.0
    peak_price = pos.peak_price or entry_price
    low_price = pos.low_price or entry_price

    market_price = _get_market_price(symbol)
    if market_price is not None:
        exit_price = market_price

    if side in _BUY_SIDES:
        pnl = (exit_price - entry_price) * quantity
        pnl_pct = ((exit_price - entry_price) / entry_price) * 100
    else:
        pnl = (entry_price - exit_price) * quantity
        pnl_pct = ((entry_price - exit_price) / entry_price) * 100

    costs = _calc_costs(entry_price, exit_price, quantity, side)

    db_trade = _Trade(
        user_id=user_id,
        bot_id=bot_id,
        strategy_id=strategy_id,
        strategy_name=strategy_name,
        symbol=symbol,
        side=side,
        quantity=quantity,
        entry_price=entry_price,
        exit_price=exit_price,
        entry_time=entry_time,
        exit_time=datetime.now(IST),
        stop_loss=stop_loss,
        take_profit=take_profit,
        pnl=round(pnl, 2),
        pnl_pct=round(pnl_pct, 2),
        costs=round(costs, 2),
        net_pnl=round(pnl - costs, 2),
        exit_reason="MANUAL_CLOSE",
        reason=f"Closed manually at ₹{exit_price:.2f}",
        peak_price=peak_price,
        low_price=low_price,
        source="live",
    )
    trade_uuid = db_trade.uuid

    deleted = db.query(_Pos).filter(
        _Pos.id == pos_id,
        _Pos.user_id == user_id,
        _Pos.quantity == quantity,
        _Pos.entry_price == entry_price,
    ).delete(synchronize_session=False)
    if deleted != 1:
        db.rollback()
        if db.query(_Pos.id).filter(_Pos.id == pos_id).first() is None:
            raise HTTPException(status_code=404, detail=f"No position found for {symbol}")
        raise HTTPException(status_code=409, detail={
            "code": "position_changed",
            "message": (
                f"{symbol} changed while closing (quantity or entry price). "
                "Refresh positions and retry."
            ),
        })

    db.expunge(pos)
    db.add(db_trade)
    db.commit()

    try:
        import json, uuid
        from pathlib import Path
        cmd_dir = Path(f"/tmp/bot-cmd-{bot_id}")
        cmd_dir.mkdir(parents=True, exist_ok=True)
        cmd_path = cmd_dir / f"{uuid.uuid4().hex}.json"
        cmd_path.write_text(json.dumps({
            "action": "close_position",
            "symbol": symbol,
            "strategy_id": strategy_id,
            "exit_price": exit_price,
        }))
    except Exception:
        pass

    return {
        "trade_id": trade_uuid,
        "symbol": symbol,
        "pnl": round(pnl, 2),
        "pnl_pct": round(pnl_pct, 2),
        "net_pnl": round(pnl - costs, 2),
        "exit_reason": "MANUAL_CLOSE",
    }


@router.post("/order")
def place_order(request: StrategyOrderRequest, user: "User" = Depends(get_current_user)):
    """Place a paper trading order."""
    user_id = _get_user_id(user)

    try:
        side = OrderSide[request.side.upper()]
    except KeyError:
        raise HTTPException(status_code=400, detail=f"Invalid side: {request.side}. Use BUY or SELL.")

    strategy_id, strategy_name = _resolve_order_strategy(
        getattr(request, "strategy_id", None), getattr(request, "strategy_name", None)
    )

    # Pin the trader instance for the whole order: a concurrent reset takes the
    # same per-user lock and waits instead of swapping it out mid-order. Inside
    # that, hold the portfolio lock across the risk gate AND placement - the
    # gate reads the very snapshot (positions, exposure, cash) placement
    # mutates, so checking outside the lock let N requests all pass a
    # max_positions=1 gate before any of them opened a position.
    with paper_trader_lock(user_id):
        trader = get_paper_trader(user_id)
        risk_manager = get_risk_manager()

        with trader_lock(trader):
            portfolio = trader.get_portfolio_status()
            validation = risk_manager.validate_trade(
                capital=portfolio['total_value'],
                cash=portfolio['cash'],
                current_positions=len(trader.positions),
                current_exposure=portfolio['margin_used'],
                entry_price=request.price,
                stop_loss=request.stop_loss,
                take_profit=request.take_profit,
                side=request.side.upper(),
            )

            if not validation['valid']:
                raise HTTPException(status_code=400, detail=_validation_detail(validation['reason']))

            symbol = request.symbol.upper()
            # Mirrors the engine's duplicate check so a CANCELLED order can say why.
            duplicate = symbol in getattr(trader, "positions", {})
            cash_before = getattr(trader, "cash", 0.0)

            order_kwargs = {}
            if strategy_id is not None:
                order_kwargs["strategy_id"] = strategy_id
                order_kwargs["strategy_name"] = strategy_name
            elif strategy_name is not None:
                order_kwargs["strategy_name"] = strategy_name

            order = trader.place_order(
                symbol=symbol,
                side=side,
                quantity=request.quantity,
                price=request.price,
                stop_loss=request.stop_loss,
                take_profit=request.take_profit,
                **order_kwargs,
            )

    payload = {
        "order_id": order.order_id,
        "status": order.status.value,
        "symbol": order.symbol,
        "side": order.side.value,
        "quantity": order.quantity,
        "price": order.price,
        "stop_loss": order.stop_loss,
        "take_profit": order.take_profit,
        "timestamp": order.timestamp.isoformat(),
    }
    position = getattr(trader, "positions", {}).get(symbol)
    if position is not None:
        payload["strategy_id"] = getattr(position, "strategy_id", None)
        payload["strategy_name"] = getattr(position, "strategy_name", None)
    if order.status.value == "CANCELLED":
        reason_code, message = _cancelled_order_reason(
            trader, order, request, cash_before, duplicate
        )
        payload["reason_code"] = reason_code
        payload["message"] = message
    return payload


@router.post("/close")
def close_position(request: ClosePositionRequest, user: "User" = Depends(get_current_user)):
    """Close a specific position.

    First tries PaperTrader in-memory close. Falls back to DB-based close
    (for positions managed by a bot subprocess).
    """
    user_id = _get_user_id(user)
    symbol = request.symbol.upper()
    exit_price = request.exit_price

    try:
        exit_reason = ExitReason(request.reason.upper())
    except ValueError:
        exit_reason = ExitReason.MANUAL

    # Pin the instance across the close: a concurrent reset waits for the
    # per-user lock instead of swapping the trader out mid-close.
    with paper_trader_lock(user_id):
        trader = get_paper_trader(user_id)
        trade = trader.close_position(
            symbol=symbol,
            exit_price=exit_price,
            exit_reason=exit_reason,
        )

    if trade is not None:
        return {
            "trade_id": trade.trade_id,
            "symbol": trade.symbol,
            "pnl": trade.pnl,
            "pnl_pct": trade.pnl_pct,
            "net_pnl": trade.net_pnl,
            "exit_reason": trade.exit_reason.value,
        }

    # Fallback: close from DB (bot-managed positions). The helper's conditional
    # delete is retried only on transient SQLite lock errors, never on a lost
    # compare-and-set (that is a 404/409, not something to retry).
    from db.database import SessionLocal, retry_on_sqlite_lock

    db = SessionLocal()
    try:
        return retry_on_sqlite_lock(
            lambda: _close_position_in_db(db, user_id, symbol, exit_price),
            session=db,
        )
    except HTTPException:
        raise
    except Exception:
        logger.exception("Failed to close DB position %s for user %s", symbol, user_id)
        raise HTTPException(status_code=500, detail=_close_failed_detail(symbol))
    finally:
        db.close()


@router.post("/close-all")
def close_all_positions(request: UpdatePricesRequest, user: "User" = Depends(get_current_user)):
    """Close all open positions."""
    user_id = _get_user_id(user)

    # The count comes back from the locked close itself: diffing
    # len(trader.trades) around the call let a concurrent close skew it.
    with paper_trader_lock(user_id):
        trader = get_paper_trader(user_id)
        closed = trader.close_all_positions(request.prices, ExitReason.MANUAL)
        trades_closed = closed if isinstance(closed, int) else 0
        portfolio = trader.get_portfolio_status()

    return {
        "status": "success",
        "message": f"Closed {trades_closed} positions",
        "trades_closed": trades_closed,
        "portfolio": portfolio
    }


@router.patch("/positions/{position_id}")
def update_position_notes(
    position_id: str,
    request: PositionNotesUpdate,
    user: "User" = Depends(get_current_user),
):
    """Update notes and/or entry_reason for an open position.

    Merges updates into the existing metadata_json on the Position DB model.
    Validates notes/reason via Pydantic max_length=500 (422). Returns 404 for
    unknown uuid and enforces user_id isolation.
    """
    from db.models.trade import Position
    from db.database import SessionLocal
    import json

    user_id = _get_user_id(user)
    db = SessionLocal()
    try:
        position = db.query(Position).filter(Position.uuid == position_id, Position.user_id == user_id).first()
        if not position:
            raise HTTPException(status_code=404, detail={
                "code": "position_not_found",
                "message": f"Position {position_id} not found. Refresh positions and retry.",
            })

        metadata = {}
        if position.metadata_json:
            try:
                metadata = json.loads(position.metadata_json)
            except (json.JSONDecodeError, TypeError):
                metadata = {}

        if request.notes is not None:
            metadata["notes"] = request.notes
        if request.reason is not None:
            metadata["entry_reason"] = request.reason

        position.metadata_json = json.dumps(metadata)
        db.commit()
        db.refresh(position)
        return position.to_dict()
    except HTTPException:
        raise
    except Exception:
        db.rollback()
        logger.exception("Failed to update notes for position %s", position_id)
        raise HTTPException(status_code=500, detail={
            "code": "position_update_failed",
            "message": f"We couldn't update position {position_id}. Refresh and retry.",
        })
    finally:
        db.close()
