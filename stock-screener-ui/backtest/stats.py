"""Canonical backtest statistics.

Pinned semantics (single source for every strategy's aggregates):

* Per-trade net is recomputed consistently: ``net = gross - costs`` when
  ``include_costs`` else ``net = gross``. Wins/losses, gross_profit/loss,
  profit_factor, expectancy, drawdown and Sharpe all use that recomputed
  per-trade net, never a stored ``net_pnl`` that may have been computed
  under the other costs setting.
* ``trades`` counts every trade: wins + losses + breakeven.
  ``win_rate`` is a percent: ``wins / (wins + losses) * 100`` (0 when there
  are no wins or losses).
* ``gross_profit``/``gross_loss`` are the summed positive/negative
  recomputed nets (gross_loss is a positive magnitude).
* ``profit_factor`` is ``gross_profit / gross_loss`` as a float, or ``None``
  iff there are no losses and there are profits. With no profits it is 0.0.
* ``expectancy`` is net over all trades; ``avg_win``/``avg_loss`` are the
  mean winning/losing recomputed nets (avg_loss signed negative).
* ``max_drawdown`` is over the exit-ordered cumulative net curve
  (parsed exit time ascending, untimed trades last in input order, matching
  the UI equity curve):
  ``{"abs_inr", "pct", "peak_inr"}`` where ``pct`` is
  ``abs_inr / peak_inr * 100`` at the peak preceding the trough (``None``
  when that peak is not positive).
* ``sharpe_ratio`` is per-trade ``mean(net) / sample_std(net)`` (no
  annualisation), ``None`` with fewer than 2 trades or zero dispersion.
* ``exits`` maps exit_reason to its count.
* Money (INR) fields are rounded to 2dp at aggregation; ratios
  (win_rate, profit_factor, sharpe_ratio, max_drawdown pct) keep full
  float precision here and are rounded by presentation layers.
* ``net_pnl_pct`` is net as a percent of summed entry notional
  (``|entry_price * quantity|`` per trade), 0.0 when no notional is
  available; rounded to 2dp like per-trade ``net_pnl_pct``.
* ``edge`` are canonical server buckets for the Edge panel:
  ``{by_side, by_hour, by_weekday, by_hold, by_exit_reason}`` (snake keys
  matching FE ``EDGE_ALIASES``). On aligned inputs they match FE
  ``bucketBy`` — strict parity is not claimed. Canonical extensions
  over FE: entry source ``entry_time|entry_date|date`` (FE:
  ``entry_time`` only), date-only entries included in ``by_weekday``
  at midnight IST (``by_hour`` still requires a time); ``by_hold``
  falls back to ``hold_days``×1440 when ``hold_duration_minutes`` is
  absent (FE: ``hold_duration_minutes`` only); ``include_costs=False``
  buckets use gross nets (FE ``bucketBy`` uses stored ``net_pnl``).
  Side matches FE ``canonicalSide`` (SHORT/SELL->SHORT, everything
  else incl. absent->LONG); hour/weekday use IST (naive assumed IST
  +05:30, aware converted); hold buckets lt15/15to60/1to4h/gt4h;
  exit reason defaults to EOD, sorted by bucket net descending.
  Each bucket is ``{key,label,count,wins,losses,breakeven,net_pnl,
  win_rate_pct,profit_factor,expectancy}`` under the same canonical
  net rules above.
"""

from __future__ import annotations

import math

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Iterable, Mapping, Optional

IST = timezone(timedelta(hours=5, minutes=30))
_WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
_HOLD_BUCKETS = [
    ("lt15", "<15m", 15, 0),
    ("15to60", "15\u201360m", 60, 1),
    ("1to4h", "1\u20134h", 240, 2),
    ("gt4h", ">4h", math.inf, 3),
]

__all__ = ["compute_stats"]


def _num(value: Any, default: float = 0.0) -> float:
    if value is None:
        return default
    try:
        out = float(value)
    except (TypeError, ValueError):
        return default
    return out if math.isfinite(out) else default


def _trade_gross_costs(trade: Mapping[str, Any]) -> tuple:
    costs = _num(trade.get("trading_costs", trade.get("total_costs", 0)))
    if trade.get("gross_pnl") is not None:
        gross = _num(trade.get("gross_pnl"))
    elif trade.get("net_pnl") is not None:
        gross = _num(trade.get("net_pnl")) + costs
    else:
        gross = 0.0
    return gross, costs


def _dt_from_raw(raw: Any) -> Optional[datetime]:
    """Parse a timestamp/date value as aware IST; naive assumed IST."""
    if raw is None:
        return None
    if isinstance(raw, datetime):
        return raw.astimezone(IST) if raw.tzinfo is not None else raw.replace(tzinfo=IST)
    text = str(raw).strip()
    if not text:
        return None
    iso = text.replace("Z", "+00:00") if text.endswith("Z") else text
    if "T" not in iso and " " in iso:
        iso = iso.replace(" ", "T", 1)
    try:
        dt = datetime.fromisoformat(iso)
    except ValueError:
        return None
    return dt.astimezone(IST) if dt.tzinfo is not None else dt.replace(tzinfo=IST)


def _entry_dt(trade: Mapping[str, Any], require_time: bool = False) -> Optional[datetime]:
    """Entry timestamp (``entry_time|entry_date|date``) as aware IST; naive assumed IST."""
    raw = trade.get("entry_time") or trade.get("entry_date") or trade.get("date")
    if raw is None:
        return None
    if require_time:
        text = str(raw).strip()
        if not ("T" in text or (" " in text and ":" in text)):
            return None
    return _dt_from_raw(raw)


def _acc_bucket(acc: Dict[str, Dict[str, Any]], item, net: float) -> None:
    key, label, order = item
    b = acc.get(key)
    if b is None:
        b = acc[key] = {
            "key": key, "label": label, "_order": order, "count": 0,
            "wins": 0, "losses": 0, "breakeven": 0,
            "_net": 0.0, "_gp": 0.0, "_gl": 0.0,
        }
    b["count"] += 1
    b["_net"] += net
    if net > 0:
        b["wins"] += 1
        b["_gp"] += net
    elif net < 0:
        b["losses"] += 1
        b["_gl"] += abs(net)
    else:
        b["breakeven"] += 1


def _finalize_buckets(acc: Dict[str, Dict[str, Any]], sort_by_net: bool = False):
    items = list(acc.values())
    if sort_by_net:
        items.sort(key=lambda b: -b["_net"])
    else:
        items.sort(key=lambda b: b["_order"])
    out = []
    for b in items:
        decided = b["wins"] + b["losses"]
        if b["_gl"] > 0:
            pf = b["_gp"] / b["_gl"]
        elif b["_gp"] > 0:
            pf = None
        else:
            pf = 0.0
        out.append({
            "key": b["key"],
            "label": b["label"],
            "count": b["count"],
            "wins": b["wins"],
            "losses": b["losses"],
            "breakeven": b["breakeven"],
            "net_pnl": float(round(b["_net"], 2)),
            "win_rate_pct": (b["wins"] / decided * 100) if decided > 0 else 0.0,
            "profit_factor": pf,
            "expectancy": float(round(b["_net"] / b["count"], 2)) if b["count"] else 0.0,
        })
    return out


def _edge_buckets(rows, nets, key_fn, sort_by_net: bool = False):
    acc: Dict[str, Dict[str, Any]] = {}
    for trade, net in zip(rows, nets):
        item = key_fn(trade)
        if item is None:
            continue
        _acc_bucket(acc, item, net)
    return _finalize_buckets(acc, sort_by_net=sort_by_net)


def _compute_edge(rows, nets) -> Dict[str, list]:
    def side_key(trade):
        v = str(trade.get("side") or "LONG").upper()
        side = "SHORT" if v in ("SHORT", "SELL") else "LONG"
        return side, ("Short" if side == "SHORT" else "Long"), (1 if side == "SHORT" else 0)

    def hour_key(trade):
        dt = _entry_dt(trade, require_time=True)
        if dt is None:
            return None
        h = dt.hour
        return f"{h:02d}", f"{h:02d}\u2013{(h + 1) % 24:02d}", h

    def weekday_key(trade):
        dt = _entry_dt(trade)
        if dt is None:
            return None
        day = _WEEKDAYS[dt.weekday()]
        return day, day, dt.weekday()

    def hold_key(trade):
        mins = trade.get("hold_duration_minutes")
        if mins is None and trade.get("hold_days") is not None:
            mins = _num(trade.get("hold_days")) * 1440
        if mins is None:
            return None
        m = _num(mins)
        for key, label, limit, order in _HOLD_BUCKETS:
            if m < limit:
                return key, label, order
        key, label, _, order = _HOLD_BUCKETS[-1]
        return key, label, order

    def reason_key(trade):
        reason = str(trade.get("exit_reason") or "EOD")
        return reason, reason, 0

    specs = (
        ("by_side", side_key, False),
        ("by_hour", hour_key, False),
        ("by_weekday", weekday_key, False),
        ("by_hold", hold_key, False),
        ("by_exit_reason", reason_key, True),
    )
    accs: Dict[str, Dict[str, Dict[str, Any]]] = {name: {} for name, _, _ in specs}
    for trade, net in zip(rows, nets):
        for name, key_fn, _ in specs:
            item = key_fn(trade)
            if item is None:
                continue
            _acc_bucket(accs[name], item, net)
    return {
        name: _finalize_buckets(accs[name], sort_by_net=sort_by_net)
        for name, _, sort_by_net in specs
    }


def _exit_dt(trade: Mapping[str, Any]) -> Optional[datetime]:
    """Exit timestamp (falling back to entry/date) as aware IST, or None."""
    return _dt_from_raw(
        trade.get("exit_time")
        or trade.get("exit_date")
        or trade.get("exit")
        or trade.get("entry_time")
        or trade.get("entry_date")
        or trade.get("date")
    )


def compute_stats(trades: Optional[Iterable[Mapping[str, Any]]], include_costs: bool = True) -> Dict[str, Any]:
    """Aggregate trade dicts into canonical stats (see module docstring)."""
    rows = [t for t in (trades or []) if isinstance(t, Mapping)]
    include = bool(include_costs)

    nets: list = []
    exit_dts: list = []
    notional = 0.0
    exits: Dict[str, int] = {}

    wins = 0
    losses = 0
    breakeven = 0
    gross_profit_raw = 0.0
    gross_loss_raw = 0.0
    gross_pnl_raw = 0.0
    total_costs_raw = 0.0
    net_raw = 0.0

    for trade in rows:
        gross, costs_raw = _trade_gross_costs(trade)
        net = gross - costs_raw if include else gross
        costs_val = costs_raw if include else 0.0

        nets.append(net)
        exit_dts.append(_exit_dt(trade))

        gross_pnl_raw += gross
        total_costs_raw += costs_val
        net_raw += net
        if net > 0:
            wins += 1
            gross_profit_raw += net
        elif net < 0:
            losses += 1
            gross_loss_raw += -net
        else:
            breakeven += 1

        entry = trade.get("entry_price")
        qty = trade.get("quantity", trade.get("qty"))
        if entry is not None and qty is not None:
            notional += abs(_num(entry) * _num(qty))

        reason = str(trade.get("exit_reason") or "UNKNOWN")
        exits[reason] = exits.get(reason, 0) + 1

    win_rate = (wins / (wins + losses) * 100) if (wins + losses) > 0 else 0.0
    if gross_loss_raw > 0:
        profit_factor: Optional[float] = gross_profit_raw / gross_loss_raw
    elif gross_profit_raw > 0:
        profit_factor = None
    else:
        profit_factor = 0.0

    expectancy = round(net_raw / len(nets), 2) if nets else 0.0
    avg_win = round(gross_profit_raw / wins, 2) if wins else 0.0
    avg_loss = round(-gross_loss_raw / losses, 2) if losses else 0.0

    # Exit order matches the UI equity curve: parsed timestamps ascending,
    # untimed (or unparseable) trades last in stable input order.
    _untimed = datetime.max.replace(tzinfo=IST)
    order = sorted(
        range(len(nets)),
        key=lambda i: (exit_dts[i] is None, exit_dts[i] or _untimed, i),
    )
    equity = 0.0
    peak = 0.0
    peak_at_mdd = 0.0
    maxdd = 0.0
    for i in order:
        equity += nets[i]
        if equity > peak:
            peak = equity
        dd = peak - equity
        if dd > maxdd:
            maxdd = dd
            peak_at_mdd = peak
    peak_inr = peak_at_mdd if maxdd > 0 else peak
    maxdd_pct = (maxdd / peak_inr * 100) if peak_inr > 0 else None
    max_drawdown = {
        "abs_inr": round(maxdd, 2),
        "pct": maxdd_pct,
        "peak_inr": round(peak_inr, 2),
    }

    if len(nets) < 2:
        sharpe: Optional[float] = None
    else:
        mean = net_raw / len(nets)
        var = sum((n - mean) ** 2 for n in nets) / (len(nets) - 1)
        std = math.sqrt(var)
        sharpe = (mean / std) if std > 0 else None

    net_pnl_pct = round(net_raw / notional * 100, 2) if notional > 0 else 0.0

    return {
        "trades": len(nets),
        "total_trades": len(nets),
        "wins": wins,
        "losses": losses,
        "breakeven": breakeven,
        "breakeven_trades": breakeven,
        "win_rate": win_rate,
        "gross_pnl": float(round(gross_pnl_raw, 2)),
        "total_costs": float(round(total_costs_raw, 2)),
        "trading_costs": float(round(total_costs_raw, 2)),
        "net_pnl": float(round(net_raw, 2)),
        "gross_profit": float(round(gross_profit_raw, 2)),
        "gross_loss": float(round(gross_loss_raw, 2)),
        "profit_factor": profit_factor,
        "expectancy": expectancy,
        "avg_win": avg_win,
        "avg_loss": avg_loss,
        "max_drawdown": max_drawdown,
        "sharpe_ratio": sharpe,
        "exits": exits,
        "net_pnl_pct": net_pnl_pct,
        "include_costs": include,
        "edge": _compute_edge(rows, nets),
    }
