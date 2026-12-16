import json
from datetime import datetime
from typing import Optional

from db.models import Position, BotRuntimeState, StrategyRuntimeState, BotConfig, StrategyConfig, bot_strategies, Trade
from cache.redis_client import get_redis_client
from config import IST
from api.watchlist_utils import parse_watchlist_json
from trading.week52.math import (
    gap_pct_to_52w_high,
    pct_from_52w_low,
    signed_gap_pct_to_52w_high,
)

# Max age of a scan item before it's considered stale and dropped from the UI.
# Intraday strategies scan every ~5s; swing strategies (52W, ADX, VOLUME_SURGE)
# only scan every 10 cycles (~50s) and during market hours.  Using a single
# 15-min window caused ADX Trend watchlists to flip to "No data" after
# ~15 min of no persist (e.g. bot restart + Redis TTL 300s expiry): DB
# scan_items at 11:52 were filtered to 0 at 12:29 and the UI fell back to
# BotRuntimeState.updated_at (06:22, 6h ago).  Use a longer window and a
# per-strategy override so swing scan results stay visible for 60 min.
SCAN_ITEM_STALE_SECONDS = 60 * 60
SCAN_ITEM_STALE_SECONDS_INTRADAY = 15 * 60
SCAN_ITEM_STALE_SECONDS_SWING = 60 * 60

# Strategy types that are considered swing (longer staleness window).
_SWING_STRATEGY_TYPES = {"52W_CHASER", "52W_TARGET", "BLIND_52W", "ADX_TREND", "SHORT_52W_FAILED", "VOLUME_SURGE"}


def _is_fresh_scan_item(item: dict, now_ist: datetime) -> bool:
    """Return True if the scan item has a recent enough timestamp to show.

    Swing strategies use a longer window (60m) than intraday (15m) so a short
    gap in persists (restart, rate-limit, Redis expiry) does not blank the
    watchlist.  If the item does not carry strategy_type, fall back to the
    global 60-min window (backwards-compatible).
    """
    ts = item.get('timestamp')
    if not ts:
        return False
    try:
        parsed = datetime.fromisoformat(str(ts))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=IST)
        age = (now_ist - parsed).total_seconds()
        stype = (item.get('strategy_type') or '').upper()
        if stype in _SWING_STRATEGY_TYPES:
            return age <= SCAN_ITEM_STALE_SECONDS_SWING
        if stype and stype not in _SWING_STRATEGY_TYPES:
            return age <= SCAN_ITEM_STALE_SECONDS_INTRADAY
        return age <= SCAN_ITEM_STALE_SECONDS
    except Exception:
        return False


def _positive_float(value):
    try:
        num = float(value) if value is not None else None
    except (TypeError, ValueError):
        return None
    return num if num is not None and num > 0 else None


def _entry_costs_est(entry_price, quantity, side) -> float:
    """Entry-leg cost estimate from the existing schedule (amounts unchanged)."""
    try:
        from backtest.costs import calculate_trading_costs
        is_sell = str(getattr(side, 'value', side) or '').upper() in ('SELL', 'SHORT')
        costs = calculate_trading_costs(
            float(entry_price), float(entry_price), int(quantity),
            'SHORT' if is_sell else 'LONG',
        )
        return float(costs['sell_costs'] if is_sell else costs['buy_costs'])
    except Exception:
        return 0.0


def enrich_position_pnl_fields(pos_dict: dict, lot_size=None) -> dict:
    """Fill canonical PnL aliases/net fields in place (only when missing/None)."""
    if not isinstance(pos_dict, dict):
        return pos_dict
    entry = _positive_float(pos_dict.get('entry_price'))
    current = _positive_float(pos_dict.get('current_price'))
    qty_raw = pos_dict.get('quantity')
    try:
        qty = int(qty_raw) if qty_raw is not None else 0
    except (TypeError, ValueError):
        qty = 0
    is_sell = str(pos_dict.get('side') or '').upper() in ('SELL', 'SHORT')
    sign = -1 if is_sell else 1

    gross_raw = pos_dict.get('unrealized_pnl')
    if gross_raw is None:
        gross = round(sign * (current - entry) * qty, 2) if current is not None and entry and qty else 0.0
        pos_dict['unrealized_pnl'] = gross
    else:
        try:
            gross = float(gross_raw)
        except (TypeError, ValueError):
            gross = 0.0

    pct_raw = pos_dict.get('unrealized_pnl_pct')
    if pct_raw is None:
        pct = round(sign * ((current - entry) / entry) * 100, 4) if current is not None and entry else 0.0
        pos_dict['unrealized_pnl_pct'] = pct
    else:
        try:
            pct = float(pct_raw)
        except (TypeError, ValueError):
            pct = 0.0

    costs_est_entry = _entry_costs_est(entry, qty, pos_dict.get('side')) if entry and qty else 0.0
    resolved_lot_size = pos_dict.get('lot_size')
    if resolved_lot_size is None:
        resolved_lot_size = lot_size
    pos_dict.update({
        'pnl': gross,
        'pnl_pct': pct,
        'pnl_gross': gross,
        'costs_est_entry': round(costs_est_entry, 2),
        'pnl_net_unrealized': round(gross - costs_est_entry, 2),
        'lot_size': resolved_lot_size,
        'qty_units': qty_raw,
    })
    return pos_dict


def enrich_scan_item_metrics(item: dict) -> dict:
    """Fill near_pct / to_52w_high_pct / day_change_pct only when missing/None."""
    if not isinstance(item, dict):
        return item
    price = _positive_float(item.get('price'))
    if price is None:
        price = _positive_float(item.get('current_price'))
    side_text = str(item.get('side') or '').upper()
    strategy_type = str(item.get('strategy_type') or '').upper()
    is_short = side_text in ('SHORT', 'SELL') or (not side_text and 'SHORT' in strategy_type)
    or_high = _positive_float(item.get('or_high'))
    or_low = _positive_float(item.get('or_low'))
    high_52w = (
        _positive_float(item.get('high_52w'))
        or _positive_float(item.get('52w_high'))
        or _positive_float(item.get('high_52'))
    )
    low_52w = (
        _positive_float(item.get('low_52w'))
        or _positive_float(item.get('52w_low'))
        or _positive_float(item.get('low_52'))
    )
    prev_close = (
        _positive_float(item.get('prev_close'))
        or _positive_float(item.get('previous_close'))
    )

    if item.get('near_pct') is None:
        near_pct = None
        if price is not None:
            if not is_short and or_high:
                near_pct = (or_high - price) / or_high * 100
            elif is_short and or_low:
                near_pct = (price - or_low) / or_low * 100
            elif not is_short and high_52w:
                near_pct = gap_pct_to_52w_high(high_52w, price)
            elif is_short and low_52w:
                near_pct = pct_from_52w_low(low_52w, price)
        item['near_pct'] = near_pct
    if item.get('to_52w_high_pct') is None:
        item['to_52w_high_pct'] = (
            signed_gap_pct_to_52w_high(high_52w, price)
            if high_52w and price is not None else None
        )
    if item.get('day_change_pct') is None:
        item['day_change_pct'] = (
            (price - prev_close) / prev_close * 100
            if price is not None and prev_close else None
        )
    return item


def get_bot_state(bot_id: int, user_id: int, db) -> Optional[dict]:
    bot = db.query(BotConfig).filter(BotConfig.id == bot_id, BotConfig.user_id == user_id).first()
    if not bot:
        return None

    bot_runtime = db.query(BotRuntimeState).filter(BotRuntimeState.bot_id == bot_id).first()

    positions = db.query(Position).filter(
        Position.bot_id == bot_id,
        Position.is_test == False,
    ).all()

    positions_list = []
    for p in positions:
        pos_dict = p.to_dict()
        pos_dict['strategy_type'] = getattr(p, 'strategy_type', '') or ''
        pos_dict['peak_price'] = getattr(p, 'peak_price', 0.0) or 0.0
        pos_dict['low_price'] = getattr(p, 'low_price', 0.0) or 0.0

        if p.current_price and p.entry_price and p.quantity:
            side = -1 if (p.side or 'BUY') == 'SELL' else 1
            computed_pnl = round(side * (p.current_price - p.entry_price) * p.quantity, 2)
            computed_pct = round(side * ((p.current_price - p.entry_price) / p.entry_price) * 100, 4) if p.entry_price else 0.0
            # Only fill when missing/None: a stored 0.0 is a legit zero, not absent.
            if pos_dict.get('unrealized_pnl') is None:
                pos_dict['unrealized_pnl'] = computed_pnl
            if pos_dict.get('unrealized_pnl_pct') is None:
                pos_dict['unrealized_pnl_pct'] = computed_pct

        _lot_size = getattr(p, 'lot_size', None)
        if _lot_size is None and getattr(p, 'metadata_json', None):
            try:
                _meta = json.loads(p.metadata_json)
                if isinstance(_meta, dict):
                    _lot_size = _meta.get('lot_size')
            except Exception:
                _lot_size = None
        enrich_position_pnl_fields(pos_dict, lot_size=_lot_size)

        positions_list.append(pos_dict)

    strategies_rows = db.execute(
        bot_strategies.select().where(bot_strategies.c.bot_id == bot_id)
    ).fetchall()

    strategies = {}
    max_daily_loss_pct = 0.03

    # Batch-load all strategies and runtime states for this bot
    strategy_ids = [row.strategy_id for row in strategies_rows]
    cfg_map = {}
    if strategy_ids:
        for c in db.query(StrategyConfig).filter(StrategyConfig.id.in_(strategy_ids)).all():
            cfg_map[c.id] = c
    rt_map = {}
    if strategy_ids:
        for r in db.query(StrategyRuntimeState).filter(
            StrategyRuntimeState.bot_id == bot_id,
            StrategyRuntimeState.strategy_id.in_(strategy_ids),
        ).all():
            rt_map[r.strategy_id] = r

    for row in strategies_rows:
        sid = row.strategy_id
        strategy_cfg = cfg_map.get(sid)
        if not strategy_cfg:
            continue

        if hasattr(strategy_cfg, 'max_daily_loss_pct') and strategy_cfg.max_daily_loss_pct:
            max_daily_loss_pct = max(max_daily_loss_pct, strategy_cfg.max_daily_loss_pct)

        s_runtime = rt_map.get(sid)

        allocation_pct = row.capital_allocation_pct
        allocated_capital = bot_runtime.cash * allocation_pct if bot_runtime else 0
        capital_used = s_runtime.capital_used if s_runtime else 0
        available_capital = max(0, allocated_capital - capital_used) if allocated_capital > 0 else 0

        strat_positions = [p for p in positions_list if p.get('strategy_id') == sid]
        unrealized_pnl = sum(p.get('unrealized_pnl', 0) or 0 for p in strat_positions)

        strategies[str(sid)] = {
            'id': sid,
            'name': strategy_cfg.name,
            'status': s_runtime.status if s_runtime else 'pending',
            'signals_generated': s_runtime.signals_generated if s_runtime else 0,
            'trades_executed': s_runtime.trades_executed if s_runtime else 0,
            'last_scan_time': s_runtime.last_scan_time.isoformat() if s_runtime and s_runtime.last_scan_time else None,
            'portfolio_status': {
                'strategy_id': sid,
                'strategy_name': strategy_cfg.name,
                'allocation_pct': allocation_pct,
                'allocated_capital': allocated_capital,
                'capital_used': capital_used,
                'available_capital': available_capital,
                'capital_used_pct': (capital_used / allocated_capital * 100) if allocated_capital > 0 else 0,
                'positions_count': len(strat_positions),
                'max_positions': row.max_positions,
                'unrealized_pnl': unrealized_pnl,
                'realized_pnl': s_runtime.realized_pnl if s_runtime else 0,
                'total_pnl': unrealized_pnl + (s_runtime.realized_pnl if s_runtime else 0),
                'trades_count': s_runtime.trades_executed if s_runtime else 0,
            },
            'scan_items': [],
        }

    total_capital_used = sum(s.get('portfolio_status', {}).get('capital_used', 0) for s in strategies.values())
    position_value = sum(p.get('current_price', 0) * p.get('quantity', 0) for p in positions_list)
    unrealized_pnl = sum(p.get('unrealized_pnl', 0) or 0 for p in positions_list)
    cash = bot_runtime.cash if bot_runtime else (bot.max_total_capital_pct * 1000000)
    realized_pnl = bot_runtime.realized_pnl if bot_runtime else 0
    initial_capital = bot.max_total_capital_pct * 1000000
    total_value = cash + position_value
    total_pnl = total_value - initial_capital
    total_pnl_pct = (total_pnl / initial_capital * 100) if initial_capital > 0 else 0

    # Canonical daily definition: realized today (IST session, DB trades net)
    # + unrealized net. day_start base = initial + realized before today.
    # total_pnl/total_pnl_pct above remain vs initial_capital (all-time).
    _now_ist = datetime.now(IST)
    _today_start = _now_ist.replace(hour=0, minute=0, second=0, microsecond=0)
    _today_end = _today_start.replace(hour=23, minute=59, second=59, microsecond=999999)
    _realized_today_net = None
    _realized_before_today_net = None
    _today_trade_count = None
    try:
        from sqlalchemy import func as _sa_func
        _today_sum_val, _today_count_val = db.query(
            _sa_func.coalesce(_sa_func.sum(Trade.net_pnl), 0.0).label("net_pnl"),
            _sa_func.count(Trade.id),
        ).filter(
            Trade.bot_id == bot_id,
            Trade.is_test == False,
            Trade.exit_time >= _today_start,
            Trade.exit_time <= _today_end,
        ).one()
        _today_trade_count = int(_today_count_val or 0)
        _realized_today_net = float(_today_sum_val or 0)
        _before_val = db.query(
            _sa_func.coalesce(_sa_func.sum(Trade.net_pnl), 0.0)
        ).filter(
            Trade.bot_id == bot_id,
            Trade.is_test == False,
            Trade.exit_time < _today_start,
        ).scalar()
        _realized_before_today_net = float(_before_val or 0)
    except Exception:
        _realized_today_net = None
        _realized_before_today_net = None
    _unrealized_pnl_net = sum(
        float(p.get('pnl_net_unrealized')) if p.get('pnl_net_unrealized') is not None else 0.0
        for p in positions_list
    )
    if _realized_today_net is None:
        _runtime_daily = float(bot_runtime.daily_pnl or 0) if bot_runtime else 0.0
        if (
            bot_runtime is not None
            and str(getattr(bot_runtime, 'day_start', '') or '')[:10] == _today_start.date().isoformat()
        ):
            # persist_state stores the canonical total (realized today +
            # unrealized net), so decompose it like the fresh-runtime fallback
            # below instead of adding unrealized_net a second time.
            _realized_today_net = _runtime_daily - _unrealized_pnl_net
        else:
            # Legacy treat-as-realized fits pre-canonical-format rows only; new-format
            # rows persisted yesterday by current code, read on query failure before
            # today's first persist, may double-count yesterday's unrealized slice.
            # Accepted: no format marker distinguishes them (decomposing corrupts
            # pre-bundle rows); query-failure-only, self-heals at next persist.
            _realized_today_net = _runtime_daily
        _realized_before_today_net = float(realized_pnl or 0) - _realized_today_net
    elif _today_trade_count == 0 and bot_runtime is not None:
        # No persisted trades today, but the runner closes positions in
        # memory first and persists Trade rows in a separate best-effort
        # transaction, so a fresh runtime row can carry today's loss with
        # zero Trade rows. persist_state stores portfolio_status daily_pnl
        # (realized today + unrealized net) with day_start=today — trust it
        # only when day_start is today (IST); a stale row keeps DB-canonical.
        if str(getattr(bot_runtime, 'day_start', '') or '')[:10] == _today_start.date().isoformat():
            _runtime_daily = float(bot_runtime.daily_pnl or 0)
            _realized_today_net = _runtime_daily - _unrealized_pnl_net
            _realized_before_today_net = float(realized_pnl or 0) - _realized_today_net
    _daily_pnl_canonical = _realized_today_net + _unrealized_pnl_net
    _day_start_total_value = initial_capital + _realized_before_today_net
    _daily_pnl_pct = (
        _daily_pnl_canonical / _day_start_total_value * 100
        if _day_start_total_value else 0
    )

    scan_items = []
    if bot_runtime and getattr(bot_runtime, 'scan_items', None):
        try:
            scan_items = json.loads(bot_runtime.scan_items)
        except Exception:
            pass
    watchlist, strategy_watchlists = parse_watchlist_json(
        getattr(bot_runtime, 'watchlist', None) if bot_runtime else None
    )
    if not scan_items:
        try:
            client = get_redis_client()
            if client:
                raw = client.get(f"bot:{bot_id}:scan_items")
                if raw:
                    scan_items = json.loads(raw)
        except Exception:
            pass

    now_ist = datetime.now(IST)
    # Keep raw list so staleness fallback can surface the last scan time
    # instead of falling back to BotRuntimeState.updated_at (often hours old
    # when scan_items go stale after a restart + Redis expiry).
    raw_scan_items = list(scan_items)
    scan_items = [it for it in scan_items if _is_fresh_scan_item(it, now_ist)]

    # DB column may hold stale items (bot stopped / empty scans) while Redis
    # still has fresh ones — retry Redis only after filtering DB items.
    raw_redis_items: list = []
    if not scan_items and bot_runtime and getattr(bot_runtime, 'scan_items', None):
        try:
            client = get_redis_client()
            if client:
                raw = client.get(f"bot:{bot_id}:scan_items")
                if raw:
                    redis_items = json.loads(raw)
                    raw_redis_items = list(redis_items)
                    scan_items = [it for it in redis_items if _is_fresh_scan_item(it, now_ist)]
        except Exception:
            pass

    for _scan_item in scan_items:
        enrich_scan_item_metrics(_scan_item)

    for item in scan_items:
        sid = item.get('strategy_id')
        if sid is not None and str(sid) in strategies:
            strategies[str(sid)]['scan_items'].append(item)

    served_ts = None
    if scan_items:
        timestamps = [it['timestamp'] for it in scan_items if it.get('timestamp')]
        if timestamps:
            served_ts = max(timestamps)
    # Don't fall back to updated_at (6h-old) when the watchlist is stale —
    # surface the actual last scan time so the UI can show "stale" rather
    # than "No data 6h ago".  Prefer raw DB timestamps, then raw Redis.
    if served_ts is None:
        stale_pool = raw_scan_items or raw_redis_items
        if stale_pool:
            stale_ts = [it['timestamp'] for it in stale_pool if it.get('timestamp')]
            if stale_ts:
                served_ts = max(stale_ts)
    if served_ts is None:
        served_ts = (
            bot_runtime.updated_at.isoformat()
            if bot_runtime and bot_runtime.updated_at
            else now_ist.isoformat()
        )

    return {
        'timestamp': served_ts,
        'bot_id': bot.id,
        'bot_name': bot.name,
        'running': True,
        'watchlist': watchlist,
        'strategy_watchlists': strategy_watchlists,
        'portfolio': {
            'initial_capital': initial_capital,
            'cash': cash,
            'capital_used': total_capital_used,
            'position_value': position_value,
            'unrealized_pnl': unrealized_pnl,
            'realized_pnl': realized_pnl,
            'total_value': total_value,
            'total_pnl': total_pnl,
            'total_pnl_pct': total_pnl_pct,
            'total_positions': len(positions_list),
            'total_trades': sum(s.get('trades_executed', 0) for s in strategies.values()),
            'realized_pnl_today_net': round(_realized_today_net, 2),
            'realized_pnl_today': round(_realized_today_net, 2),
            'unrealized_pnl_net': round(_unrealized_pnl_net, 2),
            'daily_pnl': round(_daily_pnl_canonical, 2),
            'day_start_total_value': round(_day_start_total_value, 2),
            'daily_pnl_pct': _daily_pnl_pct,
            'daily_trades': bot_runtime.daily_trades if bot_runtime else 0,
            'max_daily_loss_pct': max_daily_loss_pct,
            'daily_loss_limit_exceeded': (
                _daily_pnl_canonical < 0
                and initial_capital > 0
                and abs(_daily_pnl_canonical) >= initial_capital * max_daily_loss_pct
            ),
            'strategies_count': len(strategies),
        },
        'strategies': strategies,
        'positions': positions_list,
        'scan_items': scan_items,
    }
