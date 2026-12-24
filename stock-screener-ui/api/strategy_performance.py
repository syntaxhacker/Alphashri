"""Aggregated strategy performance across all bots."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Annotated
from fastapi import APIRouter, Depends, Query
from api.auth import get_current_user
import config
from db.database import SessionLocal

router = APIRouter(prefix="/api/strategy-performance", tags=["strategy-performance"])


@router.get("")
def get_strategy_performance(
    days: Annotated[int, Query(ge=1, le=36500)] = 30,
    user: User = Depends(get_current_user),
):
    user_id = user.id if hasattr(user, 'id') else 1
    cutoff = datetime.now(config.IST) - timedelta(days=days)

    from sqlalchemy import case, func

    from db.models.trade import Trade

    with SessionLocal() as db:
        # Aggregate in SQL: the rollup used to materialise every trade in the
        # window as rows (5 columns each) only to count/sum them in Python.
        # The grouped statement returns one row per strategy and is bounded by
        # the strategy count, not the trade count.
        rows = (
            db.query(
                Trade.strategy_id,
                Trade.strategy_name,
                func.count(Trade.id),
                func.coalesce(func.sum(case((Trade.net_pnl > 0, 1), else_=0)), 0),
                func.coalesce(func.sum(case((Trade.net_pnl < 0, 1), else_=0)), 0),
                func.coalesce(func.sum(Trade.net_pnl), 0.0),
                func.coalesce(func.sum(Trade.pnl), 0.0),
                func.coalesce(func.sum(Trade.costs), 0.0),
            )
            .filter(
                Trade.user_id == user_id,
                Trade.is_test == False,
                Trade.exit_time.isnot(None),
                Trade.exit_time >= cutoff,
            )
            .group_by(Trade.strategy_id, Trade.strategy_name)
            .all()
        )

    result = []
    for sid, sname, trades, wins, losses, net_pnl, total_pnl, costs in rows:
        result.append({
            "strategy_id": sid,
            "strategy_name": sname or "Unknown",
            "trades": int(trades or 0),
            "wins": int(wins or 0),
            "losses": int(losses or 0),
            "win_rate": round(int(wins or 0) / int(trades) * 100, 1) if trades else 0,
            "total_pnl": round(float(total_pnl or 0), 2),
            "net_pnl": round(float(net_pnl or 0), 2),
            "costs": round(float(costs or 0), 2),
        })
    result.sort(key=lambda r: r["net_pnl"], reverse=True)

    return {
        "strategies": result,
        "total_trades": sum(r["trades"] for r in result),
        "total_net_pnl": round(sum(r["net_pnl"] for r in result), 2),
        "days": days,
    }
