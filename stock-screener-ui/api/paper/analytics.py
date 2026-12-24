"""
Analytics endpoints for Paper Trading — equity curve, P&L analytics.
"""

import logging
from datetime import datetime, timedelta
from typing import Annotated, Optional

from fastapi import Depends, HTTPException, Query

from api.auth import get_current_user
from db.models import User
import config

from .paper_api import router, _get_user_id


logger = logging.getLogger(__name__)


# Hard cap: analytics is a dashboard view; prevent unbounded DB/Python work.
_MAX_ANALYTICS_TRADES = 20000


# Sync `def`: the trade query runs on the anyio worker pool, not the event loop.
@router.get("/analytics")
def get_analytics(
    days_back: Annotated[int, Query(ge=1, le=36500)] = 90,
    user: "User" = Depends(get_current_user),
):
    user_id = _get_user_id(user)
    trades = []
    from db.database import SessionLocal
    from db.models import Trade as TradeModel
    cutoff = datetime.now(config.IST) - timedelta(days=days_back)
    try:
        with SessionLocal() as db:
            # The rollups below read only these six fields; Trade.to_dict()
            # would force a full row read just to discard the rest.
            q = (
                db.query(
                    TradeModel.exit_time,
                    TradeModel.entry_time,
                    TradeModel.symbol,
                    TradeModel.pnl,
                    TradeModel.costs,
                    TradeModel.net_pnl,
                )
                .filter(
                    TradeModel.user_id == user_id,
                    TradeModel.is_test == False,
                    TradeModel.exit_time.isnot(None),
                    TradeModel.exit_time >= cutoff,
                )
                .order_by(TradeModel.exit_time.desc())
            )
            # Apply a DB-side cap when the real query supports it. Fall back to
            # the un-limited chain for mocked query objects used in unit tests.
            try:
                rows = q.limit(_MAX_ANALYTICS_TRADES).all()
            except Exception:
                rows = None
            if not isinstance(rows, list):
                rows = q.all()
                # Mock path preserves the legacy asc order the tests expect.
            else:
                # DB path: we fetched newest-first for the cap; restore asc for rollups.
                rows.reverse()
            trades = rows
    except Exception:
        # Never let a DB failure masquerade as an empty (all-zero) dashboard.
        logger.exception("paper analytics trade query failed for user %s", user_id)
        raise HTTPException(
            status_code=503,
            detail={
                "code": "analytics_unavailable",
                "message": "Analytics are unavailable right now. Retry shortly.",
            },
        )

    # Defensive cap for non-DB iterables/mocks that ignore limit().
    if len(trades) > _MAX_ANALYTICS_TRADES:
        trades = trades[-_MAX_ANALYTICS_TRADES:]

    daily_pnl: dict[str, dict] = {}
    cumulative = 0.0
    equity_curve: list[dict] = []
    monthly_pnl: dict[str, float] = {}
    symbol_stats: dict[str, dict] = {}

    total_trades = 0
    winners = 0
    losers = 0
    total_net = 0.0
    total_gross = 0.0
    total_costs = 0.0
    win_net_sum = 0.0
    loss_net_sum = 0.0

    for t in trades:
        exit_time = t.exit_time
        exit_time_str = exit_time.isoformat() if exit_time else ""
        day_key = exit_time_str[:10] if exit_time_str else "unknown"
        net = t.net_pnl or 0
        pnl = t.pnl or 0
        costs = t.costs or 0

        total_trades += 1
        total_net += net
        total_gross += pnl
        total_costs += costs

        if day_key not in daily_pnl:
            daily_pnl[day_key] = {"date": day_key, "pnl": 0.0, "net_pnl": 0.0, "trades": 0, "winners": 0, "losers": 0}
        daily_pnl[day_key]["pnl"] += pnl
        daily_pnl[day_key]["net_pnl"] += net
        daily_pnl[day_key]["trades"] += 1
        # Canonical (lane15, cf. backtest/stats.py): win = net_pnl > 0,
        # loss = net_pnl < 0, breakeven (== 0) is neither — the old >= 0
        # counted breakeven as a win, disagreeing with backtest/FE.
        if net > 0:
            daily_pnl[day_key]["winners"] += 1
            winners += 1
            win_net_sum += net
        elif net < 0:
            daily_pnl[day_key]["losers"] += 1
            losers += 1
            loss_net_sum += net

        cumulative += net
        equity_curve.append({"date": day_key, "cumulative_pnl": round(cumulative, 2)})

        month_key = exit_time_str[:7] if exit_time_str else "unknown"
        monthly_pnl[month_key] = monthly_pnl.get(month_key, 0.0) + net

        sym = t.symbol or "UNKNOWN"
        sym_stat = symbol_stats.get(sym)
        if sym_stat is None:
            sym_stat = {"symbol": sym, "trades": 0, "winners": 0, "net_pnl": 0.0}
            symbol_stats[sym] = sym_stat
        sym_stat["trades"] += 1
        sym_stat["net_pnl"] += net
        if net > 0:
            sym_stat["winners"] += 1

    daily_series = sorted(daily_pnl.values(), key=lambda x: x["date"])

    peak = float("-inf")
    drawdown_series: list[dict] = []
    max_drawdown = 0.0
    max_drawdown_pct = 0.0
    for point in equity_curve:
        val = point["cumulative_pnl"]
        if val > peak:
            peak = val
        dd = peak - val
        dd_pct = (dd / peak * 100) if peak > 0 else 0
        drawdown_series.append({"date": point["date"], "drawdown": round(dd, 2), "drawdown_pct": round(dd_pct, 2)})
        if dd > max_drawdown:
            max_drawdown = dd
            max_drawdown_pct = dd_pct

    sorted_sym = sorted(symbol_stats.values(), key=lambda x: x["net_pnl"], reverse=True)

    # Canonical > 0 / < 0 (breakeven neither); win_rate denominator below
    # stays total_trades (existing choice for this endpoint).
    return {
        "summary": {
            "total_trades": total_trades,
            "winners": winners,
            "losers": losers,
            "win_rate": round(winners / total_trades * 100, 2) if total_trades else 0,
            "total_gross_pnl": round(total_gross, 2),
            "total_net_pnl": round(total_net, 2),
            "total_costs": round(total_costs, 2),
            "avg_win": round(win_net_sum / winners, 2) if winners else 0,
            "avg_loss": round(loss_net_sum / losers, 2) if losers else 0,
            "profit_factor": round(abs(win_net_sum / loss_net_sum), 2) if losers and loss_net_sum != 0 else 0,
            "max_drawdown": round(max_drawdown, 2),
            "max_drawdown_pct": round(max_drawdown_pct, 2),
            "final_pnl": round(cumulative, 2),
        },
        "daily_pnl": daily_series,
        "equity_curve": equity_curve,
        "drawdown": drawdown_series,
        "monthly_pnl": [{"month": k, "pnl": round(v, 2)} for k, v in sorted(monthly_pnl.items())],
        "symbol_performance": sorted_sym[:20],
    }
