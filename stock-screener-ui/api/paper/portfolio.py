"""
Portfolio endpoints for Paper Trading API.
"""

from datetime import datetime
from typing import Optional

from fastapi import Depends

from trading.paper_trader import get_paper_trader, paper_trader_lock
from api.auth import get_current_user
from db.models import User
import config

from .paper_api import router, _get_user_id
from .helpers import trader_lock
from .requests import ResetRequest, UpdatePricesRequest


# Every handler here is sync `def` on purpose: FastAPI runs them on the anyio
# worker pool, so the SQLite reads/writes below never block the event loop.
def _unrealized_pnl_net_from_trader(trader, status) -> float:
    """Sum of per-position pnl_net_unrealized, falling back to status/gross."""
    if status.get("unrealized_pnl_net") is not None:
        try:
            return float(status["unrealized_pnl_net"])
        except (TypeError, ValueError):
            pass
    try:
        positions = trader.get_positions()
    except Exception:
        positions = []
    net_values = []
    gross_values = []
    for pos in positions or []:
        if not isinstance(pos, dict):
            continue
        if pos.get("pnl_net_unrealized") is not None:
            try:
                net_values.append(float(pos["pnl_net_unrealized"]))
            except (TypeError, ValueError):
                pass
        if pos.get("unrealized_pnl") is not None:
            try:
                gross_values.append(float(pos["unrealized_pnl"]))
            except (TypeError, ValueError):
                pass
    if net_values:
        return sum(net_values)
    # No net field on any position: use gross sum (entry costs unavailable here).
    if gross_values:
        return sum(gross_values)
    gross = status.get("unrealized_pnl")
    return float(gross) if gross is not None else 0.0


@router.get("/portfolio")
def get_portfolio(user: "User" = Depends(get_current_user)):
    """Get current paper trading portfolio status.

    Canonical daily fields: realized_pnl_today_net (IST session, DB trades
    net) + unrealized_pnl_net = daily_pnl; daily_pnl_pct is vs
    day_start_total_value (initial + realized before today). total_pnl /
    total_pnl_pct remain vs initial_capital.
    """
    user_id = _get_user_id(user)
    trader = get_paper_trader(user_id)
    status = trader.get_portfolio_status()

    realized_pnl_today = None
    realized_before_today = None
    daily_trades_db = 0
    max_daily_loss_pct = 0.03

    try:
        from db.database import SessionLocal
        from db.models import Trade as TradeModel, BotConfig
        from sqlalchemy import func, case

        today_start = datetime.now(config.IST).replace(hour=0, minute=0, second=0, microsecond=0)
        today_end = today_start.replace(hour=23, minute=59, second=59)
        with SessionLocal() as db:
            try:
                # One indexed range scan for both rollups: today's trade count
                # and net P&L (exit in [today_start, today_end]) plus the net
                # P&L realized before today. Two separate aggregates used to
                # scan the same table twice; the CASE sums keep each bucket's
                # definition identical (NULL/future exits contribute 0).
                in_today = TradeModel.exit_time.between(today_start, today_end)
                today_count, today_net, before_net = db.query(
                    func.coalesce(func.sum(case((in_today, 1), else_=0)), 0),
                    func.coalesce(func.sum(case((in_today, TradeModel.net_pnl), else_=0.0)), 0.0),
                    func.coalesce(
                        func.sum(case((TradeModel.exit_time < today_start, TradeModel.net_pnl), else_=0.0)),
                        0.0,
                    ),
                ).filter(
                    TradeModel.user_id == user_id,
                    TradeModel.is_test == False,
                    TradeModel.exit_time.isnot(None),
                    TradeModel.exit_time <= today_end,
                ).one()
                daily_trades_db = int(today_count or 0)
                realized_pnl_today = float(today_net or 0)
                realized_before_today = float(before_net or 0)
            except Exception:
                db.rollback()
                realized_pnl_today = None
                realized_before_today = None

            try:
                bot_cfg = db.query(BotConfig).filter(BotConfig.user_id == user_id).first()
                max_daily_loss_pct = (
                    bot_cfg.max_daily_loss_pct
                    if bot_cfg and bot_cfg.max_daily_loss_pct is not None
                    else 0.03
                )
            except Exception:
                db.rollback()
                max_daily_loss_pct = 0.03
    except Exception:
        realized_pnl_today = None
        realized_before_today = None
        max_daily_loss_pct = 0.03

    initial_capital = status.get("initial_capital") or 0
    unrealized_pnl_net = _unrealized_pnl_net_from_trader(trader, status)

    if realized_pnl_today is not None and realized_before_today is not None:
        day_start_total_value = initial_capital + realized_before_today
        daily_pnl = realized_pnl_today + unrealized_pnl_net
        status["realized_pnl_today_net"] = round(realized_pnl_today, 2)
        status["realized_pnl_today"] = round(realized_pnl_today, 2)
        status["unrealized_pnl_net"] = round(unrealized_pnl_net, 2)
        status["daily_pnl"] = round(daily_pnl, 2)
        status["day_start_total_value"] = round(day_start_total_value, 2)
        status["daily_pnl_pct"] = (daily_pnl / day_start_total_value * 100) if day_start_total_value else 0.0
    else:
        # DB unavailable: keep the trader's canonical fields, filling gaps.
        if status.get("realized_pnl_today_net") is None:
            fallback_today = status.get("realized_pnl_today")
            status["realized_pnl_today_net"] = round(float(fallback_today), 2) if fallback_today is not None else 0.0
        if "realized_pnl_today" not in status:
            status["realized_pnl_today"] = status["realized_pnl_today_net"]
        if status.get("unrealized_pnl_net") is None:
            status["unrealized_pnl_net"] = round(unrealized_pnl_net, 2)
        if status.get("day_start_total_value") is None:
            status["day_start_total_value"] = round(float(initial_capital), 2)
        if status.get("daily_pnl") is None:
            status["daily_pnl"] = round(
                float(status["realized_pnl_today_net"]) + float(status["unrealized_pnl_net"]), 2
            )
        if "daily_pnl_pct" not in status:
            base = status.get("day_start_total_value") or 0
            daily_pnl_val = status.get("daily_pnl", 0) or 0
            status["daily_pnl_pct"] = (daily_pnl_val / base * 100) if base else 0.0

    status["max_daily_loss_pct"] = max_daily_loss_pct
    status["daily_loss_limit_exceeded"] = (
        abs(status.get("daily_pnl", 0)) >= status.get("initial_capital", 0) * max_daily_loss_pct
        and status.get("daily_pnl", 0) < 0
    )

    if "daily_trades" not in status:
        status["daily_trades"] = daily_trades_db

    return status


@router.post("/reset")
def reset_portfolio(request: "ResetRequest", user: "User" = Depends(get_current_user)):
    """Reset paper trading with new capital."""
    from trading.paper_trader import reset_paper_trader

    user_id = _get_user_id(user)
    trader = reset_paper_trader(user_id, request.capital)
    return {
        "status": "success",
        "message": f"Reset with capital ₹{request.capital:,.0f}",
        "portfolio": trader.get_portfolio_status()
    }


def _enrich_position_dict(pos, trader=None):
    """Fill canonical PnL aliases on a dict position (only when missing/None)."""
    if not isinstance(pos, dict):
        return pos
    gross = pos.get("unrealized_pnl")
    pct = pos.get("unrealized_pnl_pct")
    if gross is None and pos.get("pnl") is not None:
        gross = pos["pnl"]
    if pct is None and pos.get("pnl_pct") is not None:
        pct = pos["pnl_pct"]
    if gross is None:
        gross = 0.0
    if pct is None:
        pct = 0.0
    pos = dict(pos)
    pos["unrealized_pnl"] = gross
    pos["unrealized_pnl_pct"] = pct
    if pos.get("pnl") is None:
        pos["pnl"] = gross
    if pos.get("pnl_pct") is None:
        pos["pnl_pct"] = pct
    if pos.get("pnl_gross") is None:
        pos["pnl_gross"] = gross
    if pos.get("costs_est_entry") is None:
        costs_est = 0.0
        entry = pos.get("entry_price")
        qty = pos.get("quantity")
        if entry and qty:
            try:
                from backtest.costs import calculate_trading_costs
                side_text = str(pos.get("side") or "BUY").upper()
                is_sell = side_text in ("SELL", "SHORT")
                _c = calculate_trading_costs(float(entry), float(entry), int(qty), "SHORT" if is_sell else "LONG")
                costs_est = float(_c["sell_costs"] if is_sell else _c["buy_costs"])
            except Exception:
                costs_est = 0.0
        pos["costs_est_entry"] = round(costs_est, 2)
    if pos.get("pnl_net_unrealized") is None:
        try:
            pos["pnl_net_unrealized"] = round(float(gross) - float(pos["costs_est_entry"]), 2)
        except (TypeError, ValueError):
            pos["pnl_net_unrealized"] = round(float(gross or 0), 2)
    if "lot_size" not in pos:
        pos["lot_size"] = None
    if pos.get("qty_units") is None:
        pos["qty_units"] = pos.get("quantity")
    return pos


@router.get("/positions")
def get_positions(user: "User" = Depends(get_current_user)):
    """Get all open positions."""
    user_id = _get_user_id(user)
    trader = get_paper_trader(user_id)
    positions = trader.get_positions()
    positions = [_enrich_position_dict(p, trader) for p in positions]

    return {
        "count": len(positions),
        "positions": positions
    }


@router.post("/update-prices")
def update_prices(request: UpdatePricesRequest, user: "User" = Depends(get_current_user)):
    """Update prices and check for SL/TP triggers."""

    user_id = _get_user_id(user)

    # Count trades inside the same locks the close path holds: diffing
    # len(trader.trades) around the call let a concurrent close skew it.
    with paper_trader_lock(user_id):
        trader = get_paper_trader(user_id)
        with trader_lock(trader):
            trades_before = len(trader.trades)
            trader.update_prices(request.prices)
            new_trades_count = len(trader.trades) - trades_before
            portfolio = trader.get_portfolio_status()
            positions = [_enrich_position_dict(p, trader) for p in trader.get_positions()]

    return {
        "status": "success",
        "portfolio": portfolio,
        "positions": positions,
        "trades_closed": new_trades_count
    }
