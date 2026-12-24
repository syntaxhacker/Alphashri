"""Bot-focused dashboard analytics for Paper Trading."""

from collections import defaultdict
from datetime import datetime, timedelta
from typing import Optional

import pandas as pd

from fastapi import Depends, HTTPException

import config
from api.auth import get_current_user
from api.bots_api.bots_router import resolve_bot_id
from db.database import SessionLocal
from db.models import Trade as TradeModel
from db.models import User
from db.models.bot import BotConfig

from .paper_api import _get_user_id, router

# Safety cap: bounds memory/CPU for long-lived accounts. We take the most recent
# trades in range so dashboard recency is preserved. 20k rows is generous for an
# interactive dashboard; exports/BI should use a dedicated paginated path.
MAX_DASHBOARD_TRADES = 20_000


def _parse_date(value: Optional[str], end_of_day: bool = False) -> Optional[datetime]:
    import pandas as pd

    if not value:
        return None
    try:
        parsed = pd.Timestamp(value, tz=config.IST).to_pydatetime()
        if end_of_day:
            return parsed.replace(hour=23, minute=59, second=59, microsecond=999999)
        return parsed
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid date: {value}") from exc


def _period_bounds(preset: str, from_date: Optional[str], to_date: Optional[str]) -> tuple[Optional[datetime], datetime]:
    now = datetime.now(config.IST)
    end = _parse_date(to_date, end_of_day=True) or now
    start = _parse_date(from_date)
    if start:
        return start, end

    preset_key = (preset or "30D").upper()
    if preset_key == "7D":
        return end - timedelta(days=7), end
    if preset_key == "90D":
        return end - timedelta(days=90), end
    if preset_key == "YTD":
        return end.replace(month=1, day=1, hour=0, minute=0, second=0, microsecond=0), end
    if preset_key == "ALL":
        # ALL is intentionally unbounded below: it is the only way to see a
        # bot's entire history. The trade read stays narrow via a projection.
        return None, end
    return end - timedelta(days=30), end


def _profit_factor(wins: list, losses: list) -> Optional[float]:
    win_sum = sum(float(t.net_pnl or 0) for t in wins)
    loss_sum = abs(sum(float(t.net_pnl or 0) for t in losses))
    if loss_sum == 0:
        return None if win_sum > 0 else 0.0
    return round(win_sum / loss_sum, 2)


def _max_drawdown(points: list[dict]) -> tuple[float, float, list[dict]]:
    peak = 0.0
    max_dd = 0.0
    max_dd_pct = 0.0
    series = []
    for point in points:
        value = float(point["cumulative_pnl"])
        peak = max(peak, value)
        drawdown = peak - value
        drawdown_pct = (drawdown / peak * 100) if peak > 0 else 0.0
        max_dd = max(max_dd, drawdown)
        max_dd_pct = max(max_dd_pct, drawdown_pct)
        series.append({
            "date": point["date"],
            "drawdown": round(drawdown, 2),
            "drawdown_pct": round(drawdown_pct, 2),
        })
    return round(max_dd, 2), round(max_dd_pct, 2), series


def _cumulative_drawdown(trades: list) -> tuple[float, float]:
    """Peak drawdown over a trade sequence in one pass.

    Mirrors `_max_drawdown` fed by a running cumulative-P&L curve, but never
    rebuilds the curve from a prefix slice for every trade (that was O(n^2)).
    """
    peak = 0.0
    max_dd = 0.0
    max_dd_pct = 0.0
    cumulative = 0.0
    for t in trades:
        cumulative += float(t.net_pnl or 0)
        peak = max(peak, cumulative)
        drawdown = peak - cumulative
        drawdown_pct = (drawdown / peak * 100) if peak > 0 else 0.0
        max_dd = max(max_dd, drawdown)
        max_dd_pct = max(max_dd_pct, drawdown_pct)
    return round(max_dd, 2), round(max_dd_pct, 2)


def _summary_for_trades(trades: list) -> dict:
    # Canonical (lane15, cf. backtest/stats.py): win = net_pnl > 0,
    # loss = net_pnl < 0, breakeven (== 0) is neither. The old >= 0 split
    # counted breakeven as a win, so the same book showed a different
    # win% here vs backtest/FE. Denominator below stays total_trades
    # (this endpoint's existing choice); only membership changes.
    wins = [t for t in trades if float(t.net_pnl or 0) > 0]
    losses = [t for t in trades if float(t.net_pnl or 0) < 0]
    total_net = sum(float(t.net_pnl or 0) for t in trades)
    total_gross = sum(float(t.pnl or 0) for t in trades)
    total_costs = sum(float(t.costs or 0) for t in trades)
    avg_hold_values = [
        (t.exit_time - t.entry_time).total_seconds() / 60
        for t in trades
        if t.entry_time and t.exit_time
    ]
    return {
        "total_trades": len(trades),
        "winners": len(wins),
        "losers": len(losses),
        "win_rate": round(len(wins) / len(trades) * 100, 2) if trades else 0,
        "total_gross_pnl": round(total_gross, 2),
        "total_net_pnl": round(total_net, 2),
        "total_costs": round(total_costs, 2),
        "avg_win": round(sum(float(t.net_pnl or 0) for t in wins) / len(wins), 2) if wins else 0,
        "avg_loss": round(sum(float(t.net_pnl or 0) for t in losses) / len(losses), 2) if losses else 0,
        "profit_factor": _profit_factor(wins, losses),
        "avg_hold_minutes": round(sum(avg_hold_values) / len(avg_hold_values), 1) if avg_hold_values else 0,
    }


def _trade_item(t, bot_lookup: dict) -> dict:
    hold = None
    if t.entry_time and t.exit_time:
        hold = int((t.exit_time - t.entry_time).total_seconds() / 60)
    bot = bot_lookup.get(t.bot_id)
    return {
        "trade_id": f"TRADE-{t.id:06d}",
        "symbol": t.symbol,
        "bot_id": str(bot.uuid) if bot else None,
        "bot_name": bot.name if bot else "Default",
        "strategy_id": t.strategy_id,
        "strategy_name": t.strategy_name or "",
        "side": t.side,
        "entry_time": t.entry_time.isoformat() if t.entry_time else None,
        "exit_time": t.exit_time.isoformat() if t.exit_time else None,
        "net_pnl": round(float(t.net_pnl or 0), 2),
        "pnl_pct": round(float(t.pnl_pct or 0), 2),
        "exit_reason": t.exit_reason or "",
        "hold_duration_minutes": hold,
    }


# Sync `def`: the trade query + aggregation run on the anyio worker pool.
@router.get("/dashboard/analytics")
def get_dashboard_analytics(
    preset: str = "30D",
    from_date: Optional[str] = None,
    to_date: Optional[str] = None,
    bot_id: Optional[str] = None,
    user: "User" = Depends(get_current_user),
):
    user_id = _get_user_id(user)
    start, end = _period_bounds(preset, from_date, to_date)

    with SessionLocal() as db:
        # Aggregate every ranking/curve from one narrow row shape. Bot names
        # come from the user-scoped `bot_lookup` below, so no `t.bot` lazy load
        # (and no full-row fetch) is needed per trade.
        query = db.query(
            TradeModel.id,
            TradeModel.bot_id,
            TradeModel.strategy_id,
            TradeModel.strategy_name,
            TradeModel.symbol,
            TradeModel.side,
            TradeModel.entry_time,
            TradeModel.exit_time,
            TradeModel.pnl,
            TradeModel.pnl_pct,
            TradeModel.costs,
            TradeModel.net_pnl,
            TradeModel.exit_reason,
        ).filter(
            TradeModel.user_id == user_id,
            TradeModel.is_test == False,
            TradeModel.exit_time.isnot(None),
            TradeModel.exit_time <= end,
        )
        if start:
            query = query.filter(TradeModel.exit_time >= start)
        if bot_id and bot_id != "all":
            numeric_bot_id = resolve_bot_id(bot_id, db)
            if numeric_bot_id is None:
                raise HTTPException(status_code=404, detail=f"Bot {bot_id} not found")
            query = query.filter(TradeModel.bot_id == numeric_bot_id)

        # Fetch most-recent N (desc + limit) then restore chronological order.
        # Full SQL aggregation is not straightforward here: daily bucketing uses
        # IST timezone conversion (not portable across SQLite/Postgres), and the
        # response needs per-trade hold durations plus sequential drawdowns.
        ordered = query.order_by(TradeModel.exit_time.desc())
        # Safety cap for real SQLAlchemy queries; test doubles may omit limit().
        limited = ordered.limit(MAX_DASHBOARD_TRADES) if hasattr(ordered, "limit") else ordered
        rows = limited.all()
        # Defensive: tolerate non-list returns from loosely-mocked query chains.
        trades = list(rows) if isinstance(rows, list) else []
        # Restore chronological asc order when the DB returned desc rows.
        # (Fake query stubs may ignore order_by and already return asc rows.)
        if len(trades) > 1:
            first_exit = getattr(trades[0], "exit_time", None)
            last_exit = getattr(trades[-1], "exit_time", None)
            if first_exit and last_exit and first_exit > last_exit:
                trades = list(reversed(trades))
        # Project only columns needed for name/uuid lookup (avoids loading full
        # BotConfig rows, which include config/strategy payloads).
        bots = (
            db.query(BotConfig.id, BotConfig.uuid, BotConfig.name)
            .filter(BotConfig.user_id == user_id)
            .all()
        )
        bot_lookup = {bot.id: bot for bot in bots}

        daily: dict[str, dict] = {}
        cumulative = 0.0
        equity_curve = []
        for t in trades:
            day_key = t.exit_time.astimezone(config.IST).date().isoformat() if t.exit_time else "unknown"
            daily.setdefault(day_key, {"date": day_key, "net_pnl": 0.0, "trades": 0, "winners": 0, "losers": 0})
            net = float(t.net_pnl or 0)
            daily[day_key]["net_pnl"] += net
            daily[day_key]["trades"] += 1
            # Breakeven is neither winner nor loser (canonical > 0 / < 0).
            if net > 0:
                daily[day_key]["winners"] += 1
            elif net < 0:
                daily[day_key]["losers"] += 1

        for point in sorted(daily.values(), key=lambda p: p["date"]):
            point["net_pnl"] = round(point["net_pnl"], 2)
            cumulative += point["net_pnl"]
            equity_curve.append({"date": point["date"], "cumulative_pnl": round(cumulative, 2)})

        max_dd, max_dd_pct, drawdown = _max_drawdown(equity_curve)
        summary = _summary_for_trades(trades)
        summary.update({
            "max_drawdown": max_dd,
            "max_drawdown_pct": max_dd_pct,
            "best_day": max(daily.values(), key=lambda p: p["net_pnl"], default=None),
            "worst_day": min(daily.values(), key=lambda p: p["net_pnl"], default=None),
        })

        by_bot: dict[str, list] = defaultdict(list)
        by_strategy: dict[tuple, list] = defaultdict(list)
        by_symbol: dict[str, list] = defaultdict(list)
        exit_reasons: dict[str, int] = defaultdict(int)
        for t in trades:
            bot = bot_lookup.get(t.bot_id)
            bot_key = str(bot.uuid) if bot else "default"
            by_bot[bot_key].append(t)
            by_strategy[(bot_key, t.strategy_id or 0, t.strategy_name or "Unknown")].append(t)
            by_symbol[t.symbol].append(t)
            exit_reasons[t.exit_reason or "UNKNOWN"] += 1

        bot_rankings = []
        for key, bot_trades in by_bot.items():
            first = bot_trades[0]
            bot = bot_lookup.get(first.bot_id)
            bot_summary = _summary_for_trades(bot_trades)
            bot_max_dd, bot_max_dd_pct = _cumulative_drawdown(bot_trades)
            bot_rankings.append({
                "bot_id": key,
                "bot_name": bot.name if bot else "Default",
                "running": False,
                "total_net_pnl": bot_summary["total_net_pnl"],
                "total_trades": bot_summary["total_trades"],
                "win_rate": bot_summary["win_rate"],
                "profit_factor": bot_summary["profit_factor"],
                "max_drawdown": bot_max_dd,
                "max_drawdown_pct": bot_max_dd_pct,
                "avg_hold_minutes": bot_summary["avg_hold_minutes"],
            })
        bot_rankings.sort(key=lambda b: b["total_net_pnl"], reverse=True)

        strategy_rankings = []
        for (bot_key, strategy_id, strategy_name), strategy_trades in by_strategy.items():
            first = strategy_trades[0]
            bot = bot_lookup.get(first.bot_id)
            strategy_summary = _summary_for_trades(strategy_trades)
            strategy_rankings.append({
                "bot_id": bot_key,
                "bot_name": bot.name if bot else "Default",
                "strategy_id": strategy_id,
                "strategy_name": strategy_name,
                "total_net_pnl": strategy_summary["total_net_pnl"],
                "total_trades": strategy_summary["total_trades"],
                # Exact counts from _summary_for_trades (canonical
                # net_pnl > 0 wins / < 0 losses, breakeven neither) — the
                # same split behind win_rate, so clients never reconstruct
                # them from the rounded percent.
                "winners": strategy_summary["winners"],
                "losers": strategy_summary["losers"],
                "win_rate": strategy_summary["win_rate"],
                "profit_factor": strategy_summary["profit_factor"],
                "avg_hold_minutes": strategy_summary["avg_hold_minutes"],
            })
        strategy_rankings.sort(key=lambda s: s["total_net_pnl"], reverse=True)

        symbol_performance = []
        for symbol, symbol_trades in by_symbol.items():
            symbol_summary = _summary_for_trades(symbol_trades)
            symbol_performance.append({
                "symbol": symbol,
                "total_net_pnl": symbol_summary["total_net_pnl"],
                "total_trades": symbol_summary["total_trades"],
                "win_rate": symbol_summary["win_rate"],
            })
        symbol_performance.sort(key=lambda s: s["total_net_pnl"], reverse=True)

        winners = sorted(trades, key=lambda t: float(t.net_pnl or 0), reverse=True)[:10]
        losers = sorted(trades, key=lambda t: float(t.net_pnl or 0))[:10]
        total_exits = sum(exit_reasons.values()) or 1

        return {
            "period": {
                "preset": preset,
                "from_date": start.date().isoformat() if start else None,
                "to_date": end.date().isoformat(),
                "bot_id": bot_id or "all",
                "trade_count": len(trades),
            },
            "summary": summary,
            "bot_rankings": bot_rankings,
            "strategy_rankings": strategy_rankings,
            "daily_pnl": sorted(daily.values(), key=lambda p: p["date"]),
            "equity_curve": equity_curve,
            "drawdown": drawdown,
            "biggest_winners": [_trade_item(t, bot_lookup) for t in winners if float(t.net_pnl or 0) > 0],
            "biggest_losers": [_trade_item(t, bot_lookup) for t in losers if float(t.net_pnl or 0) < 0],
            "symbol_performance": symbol_performance[:20],
            "exit_reasons": [
                {"reason": reason, "count": count, "pct": round(count / total_exits * 100, 2)}
                for reason, count in sorted(exit_reasons.items(), key=lambda item: item[1], reverse=True)
            ],
        }
