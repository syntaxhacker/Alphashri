"""Chart-pattern breakout backtest strategy.

Lets a user choose any pattern from the chart-pattern catalog (for example
``bear_flag``), a side (or automatic pattern direction), and an exit plan
(hold N sessions, optional stop/target).  Signals are detected on completed
bars with the same detector engine used by the Patterns page, and fill at
the next session's open -- see ``backtest/adapters/pattern_trade.py`` for the
exact no-look-ahead execution rules.

NSE symbols use the chart-patterns candle cache; futures symbols (for example
``MNQ=F``) are routed through ``market_data.futures_data`` so W/M patterns can
run on intraday futures bars.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional

from .base import BaseStrategy, StrategyParam
from ..adapters import get_adapter, register_adapter, validate_trades
from ..adapters.pattern_trade import (
    DEFAULT_PATTERN_PARAMS,
    MIN_PATTERN_HISTORY_BARS,
    PatternTradeCandleAdapter,
    resolve_combo_side,
    resolve_pattern_rules,
    resolve_pattern_side,
    simulate_pattern_trades,
)
from ..chart_data import format_chart_index_times
from ..stats import compute_stats

register_adapter("pattern_trade", PatternTradeCandleAdapter())

TIMEFRAME_OPTIONS: tuple = ("1D", "60m", "30m", "15m", "5m")
EXIT_MODE_OPTIONS: tuple = ("hold", "bracket")
# Intraday frames are legitimately shorter than the daily detector floor: a
# 5m session yields far fewer bars than a year of dailies, so keep a low floor
# instead of rejecting a usable frame.
INTRADAY_MIN_HISTORY_BARS = 40


def _pattern_ids() -> List[str]:
    from chart_patterns.detectors.common import PATTERN_CATALOG

    return list(PATTERN_CATALOG.keys())


def _pattern_catalog() -> Dict[str, tuple]:
    from chart_patterns.detectors.common import PATTERN_CATALOG

    return PATTERN_CATALOG


def _parse_int_param(params: Dict[str, Any], key: str, default: int) -> tuple:
    value = params.get(key, default)
    if isinstance(value, bool):
        return None, f"{key} must be an integer"
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None, f"{key} must be an integer"
    if not number.is_integer():
        return None, f"{key} must be an integer"
    return int(number), None


def _parse_float_param(params: Dict[str, Any], key: str, default: float) -> tuple:
    value = params.get(key, default)
    if isinstance(value, bool):
        return None, f"{key} must be a number"
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None, f"{key} must be a number"
    return number, None


def _chart_session_dates(index) -> List[Any]:
    import pandas as pd
    import config

    idx = pd.DatetimeIndex(index)
    if idx.tz is None:
        idx = idx.tz_localize("UTC")
    else:
        idx = idx.tz_convert("UTC")
    return [ts.date() for ts in idx.tz_convert(config.IST)]


def _build_candle_payload(df, days: int, trades=None) -> Dict[str, Any]:
    """Chart candles for the requested window plus a small warm-up lead-in.

    When ``trades`` are supplied the window is widened to the earliest trade
    date the frame contains, so the returned trade_list can never fall outside
    its own candles.
    """
    if df is None or getattr(df, "empty", True):
        return {"index": [], "open": [], "high": [], "low": [], "close": [], "volume": []}
    dates = _chart_session_dates(df.index)
    today = datetime.now(_ist_tz()).date()
    cutoff = today - timedelta(days=max(1, int(days or 90)))
    first = 0
    for i, day in enumerate(dates):
        if day >= cutoff:
            first = i
            break
    else:
        first = max(0, len(df) - 1)
    trade_days = []
    for trade in trades or []:
        if not isinstance(trade, dict):
            continue
        raw = trade.get("entry_time") or trade.get("entry_date") or trade.get("date")
        if raw in (None, ""):
            continue
        try:
            trade_days.append(date.fromisoformat(str(raw)[:10]))
        except ValueError:
            continue
    if trade_days:
        earliest = min(trade_days)
        for i, day in enumerate(dates):
            if day >= earliest:
                first = min(first, i)
                break
    start = max(0, first - 5)
    view = df.iloc[start:]
    # Intraday bars keep their real IST clock time; daily bars stay at the
    # session-date midnight the trade markers are resolved against.
    times = format_chart_index_times(df.index)[start:]
    return {
        "index": times,
        "open": [float(v) for v in view["open"].tolist()],
        "high": [float(v) for v in view["high"].tolist()],
        "low": [float(v) for v in view["low"].tolist()],
        "close": [float(v) for v in view["close"].tolist()],
        "volume": [float(v) for v in view.get("volume", [0] * len(view)).tolist()],
    }


def _ist_tz():
    try:
        import config

        return config.IST
    except Exception:  # pragma: no cover
        from zoneinfo import ZoneInfo

        return ZoneInfo("Asia/Kolkata")


def _build_result(symbol: str, trades: List[Dict[str, Any]], include_costs: bool) -> Optional[Dict[str, Any]]:
    if not trades:
        return None
    s = compute_stats(trades, include_costs=include_costs)
    pf = round(s["profit_factor"], 2) if s["profit_factor"] is not None else None
    exits = s.get("exits") or {}
    return {
        "symbol": symbol,
        "trades": s["trades"],
        "wins": s["wins"],
        "losses": s["losses"],
        "breakeven": s["breakeven"],
        "win_rate": round(s["win_rate"], 1),
        "gross_pnl": s["gross_pnl"],
        "total_costs": s["total_costs"],
        "net_pnl": s["net_pnl"],
        "pf": pf,
        "profit_factor": pf,
        "expectancy": s["expectancy"],
        "avg_win": s["avg_win"],
        "avg_loss": s["avg_loss"],
        "gross_profit": s["gross_profit"],
        "gross_loss": s["gross_loss"],
        "max_drawdown": s["max_drawdown"],
        "maxdd": s["max_drawdown"]["abs_inr"],
        "max_drawdown_pct": s["max_drawdown"]["pct"],
        "sharpe_ratio": s["sharpe_ratio"],
        "net_pnl_pct": s["net_pnl_pct"],
        "stats": s,
        "tp_exits": int(exits.get("TP", 0) + exits.get("TARGET", 0)),
        "sl_exits": int(exits.get("SL", 0)),
        "eod_exits": int(exits.get("EOD", 0) + exits.get("WEEK_END", 0)),
    }


def _timeframe_id(params: Dict[str, Any]) -> str:
    raw = params.get("timeframe", "1D")
    return str(raw).strip() if raw not in (None, "") else "1D"


def _futures_data_module():
    """Lazy import of the optional futures data layer (patch seam for tests)."""
    import importlib

    try:
        return importlib.import_module("market_data.futures_data")
    except ModuleNotFoundError as exc:
        if exc.name == "market_data.futures_data":
            return None
        raise


def run_single_stock_backtest(args):
    """Run the pattern backtest for one symbol (multiprocessing-friendly)."""
    symbol = str(args[0] if len(args) > 0 else "").strip().upper()
    try:
        params = dict(args[1] or {}) if len(args) > 1 else {}
        days = args[2] if len(args) > 2 else 90
        days_int = int(days or 90)
        tf_id = _timeframe_id(params)

        from chart_patterns import candles as chart_candles

        futures_mod = _futures_data_module()
        is_futures = bool(
            futures_mod is not None and futures_mod.is_futures_symbol(symbol)
        )
        if is_futures:
            # Futures history comes from Yahoo. Intraday is capped by the
            # provider itself, so ask for the user window with a 60-day floor.
            # Daily needs the full detector warm-up: a 60-day request is only
            # ~42 trading bars, below the daily floor, even though Yahoo
            # serves ~1y of daily data. The entry cutoff stays with
            # simulate_pattern_trades(days=...), not the fetch window.
            window_days = (
                max(days_int + 365, 500) if tf_id == "1D" else max(days_int, 60)
            )
            from_date = (
                datetime.now(_ist_tz()).date() - timedelta(days=window_days)
            ).isoformat()
            df = futures_mod.fetch_futures_frame(symbol, tf_id, from_date=from_date)
        else:
            fetch_kwargs: Dict[str, Any] = {}
            if tf_id == "1D" and days_int > 365:
                # The default 1D cache only covers ~730 calendar days. For longer
                # user windows request the explicit range plus a 365d detector
                # warm-up so entries across the whole requested period are tested.
                warmup_start = datetime.now(_ist_tz()).date() - timedelta(days=days_int + 365)
                fetch_kwargs["from_date"] = warmup_start.isoformat()
            df = chart_candles.fetch_for_timeframe(symbol, tf_id, **fetch_kwargs)

        if df is None or getattr(df, "empty", True):
            return {"symbol": symbol, "success": False, "error": "No data"}
        min_bars = MIN_PATTERN_HISTORY_BARS if tf_id == "1D" else INTRADAY_MIN_HISTORY_BARS
        if len(df) < min_bars:
            return {"symbol": symbol, "success": False, "error": "No data / short history"}

        trades = simulate_pattern_trades(df, params, symbol, days=days_int)
        trades = validate_trades(trades, context="pattern_trade")
        candle_data = _build_candle_payload(df, days_int, trades)
        include_costs = bool(params.get("include_costs", True))
        result = _build_result(symbol, trades, include_costs)
        if not trades:
            return {
                "symbol": symbol,
                "success": True,
                "trades": 0,
                "result": None,
                "candles": candle_data,
                "trade_list": [],
            }
        return {
            "symbol": symbol,
            "success": True,
            "trades": len(trades),
            "result": result,
            "candles": candle_data,
            "trade_list": trades,
        }
    except Exception as exc:  # one bad symbol must not abort the run
        return {"symbol": symbol, "success": False, "error": str(exc)}


class PatternTradeStrategy(BaseStrategy):
    @classmethod
    def get_name(cls) -> str:
        return "Pattern Backtest"

    @classmethod
    def get_description(cls) -> str:
        return (
            "Daily chart-pattern breakouts: detect on completed bar close, enter next session open, "
            "exit after chosen hold sessions or optional stop/target."
        )

    @classmethod
    def get_params(cls) -> List[StrategyParam]:
        return [
            StrategyParam(
                key="timeframe",
                label="Timeframe",
                type="select",
                default="1D",
                options=list(TIMEFRAME_OPTIONS),
            ),
            StrategyParam(
                key="pattern_id",
                label="Pattern",
                type="select",
                default=str(DEFAULT_PATTERN_PARAMS["pattern_id"]),
                options=_pattern_ids(),
            ),
            StrategyParam(
                key="match_mode",
                label="Match mode",
                type="select",
                default=str(DEFAULT_PATTERN_PARAMS["match_mode"]),
                options=["any", "all"],
            ),
            StrategyParam(
                key="side",
                label="Side",
                type="select",
                default=str(DEFAULT_PATTERN_PARAMS["side"]),
                options=["auto", "long", "short"],
            ),
            StrategyParam(
                key="signal_status",
                label="Signal status",
                type="select",
                default=str(DEFAULT_PATTERN_PARAMS["signal_status"]),
                options=["confirmed", "forming", "any"],
            ),
            StrategyParam(
                key="holding_bars",
                label="Hold sessions",
                type="number",
                default=int(DEFAULT_PATTERN_PARAMS["holding_bars"]),
                min=1,
                max=60,
                step=1,
            ),
            StrategyParam(
                key="stop_loss_pct",
                label="Stop loss % (0=off)",
                type="number",
                default=float(DEFAULT_PATTERN_PARAMS["stop_loss_pct"]),
                min=0,
                max=50,
                step=0.25,
            ),
            StrategyParam(
                key="take_profit_pct",
                label="Take profit % (0=off)",
                type="number",
                default=float(DEFAULT_PATTERN_PARAMS["take_profit_pct"]),
                min=0,
                max=100,
                step=0.5,
            ),
            StrategyParam(
                key="exit_mode",
                label="Exit mode",
                type="select",
                default="hold",
                options=list(EXIT_MODE_OPTIONS),
            ),
            StrategyParam(
                key="rr_target",
                label="Risk/reward target",
                type="number",
                default=2.0,
                min=0.5,
                max=5,
                step=0.5,
            ),
            StrategyParam(
                key="trade_size",
                label="Trade size (qty)",
                type="number",
                default=int(DEFAULT_PATTERN_PARAMS["trade_size"]),
                min=1,
                max=5000,
                step=1,
            ),
        ]

    def validate_params(self, params: Dict) -> List[str]:
        params = params if isinstance(params, dict) else {}
        errors: List[str] = []
        catalog = _pattern_catalog()

        tf_id = _timeframe_id(params)
        if tf_id not in TIMEFRAME_OPTIONS:
            errors.append(f"Timeframe must be one of {', '.join(TIMEFRAME_OPTIONS)}")

        exit_mode = str(params.get("exit_mode", "hold") or "hold").strip().lower()
        if exit_mode not in EXIT_MODE_OPTIONS:
            errors.append("Exit mode must be hold or bracket")

        rr_target, err = _parse_float_param(params, "rr_target", 2.0)
        if err:
            errors.append("Risk/reward target must be a number")
        elif rr_target is not None and not (0.5 <= rr_target <= 5):
            errors.append("Risk/reward target must be between 0.5 and 5")

        rules: List[Dict[str, Any]] = []
        try:
            rules = resolve_pattern_rules(params)
        except ValueError as exc:
            errors.append(str(exc))

        match_mode = str(params.get("match_mode", "any") or "any").strip().lower()
        if match_mode not in ("any", "all"):
            errors.append("Match mode must be any or all")

        for rule in rules:
            pattern_id = rule["pattern_id"]
            if pattern_id not in catalog:
                errors.append(f"Unknown pattern: {pattern_id}")

        side = str(params.get("side", "auto") or "auto").strip().lower()
        if side not in ("auto", "long", "short"):
            errors.append("Side must be auto, long or short")

        holding_bars, err = _parse_int_param(params, "holding_bars", 1)
        if err:
            errors.append("Hold sessions must be an integer")
        elif holding_bars is not None and not (1 <= holding_bars <= 60):
            errors.append("Hold sessions must be between 1 and 60")

        stop_loss, err = _parse_float_param(params, "stop_loss_pct", 0.0)
        if err:
            errors.append("Stop loss % must be a number")
        elif stop_loss is not None and not (0 <= stop_loss <= 50):
            errors.append("Stop loss % must be between 0 and 50")

        take_profit, err = _parse_float_param(params, "take_profit_pct", 0.0)
        if err:
            errors.append("Take profit % must be a number")
        elif take_profit is not None and not (0 <= take_profit <= 100):
            errors.append("Take profit % must be between 0 and 100")

        trade_size, err = _parse_int_param(params, "trade_size", 100)
        if err:
            errors.append("Trade size must be an integer")
        elif trade_size is not None and not (1 <= trade_size <= 5000):
            errors.append("Trade size must be between 1 and 5000")

        if not errors and rules and side == "auto":
            try:
                if len(rules) == 1:
                    resolve_pattern_side(rules[0]["pattern_id"], side)
                else:
                    resolve_combo_side(rules, side)
            except ValueError as exc:
                errors.append(str(exc))
        return errors

    def run(self, symbols: List[str], days: int, params: Dict, progress_callback=None) -> Dict:
        clean_symbols = [str(s).strip().upper() for s in (symbols or [])]
        worker_args = [(symbol, dict(params or {}), int(days)) for symbol in clean_symbols]
        return self.run_backtests(
            symbols=clean_symbols,
            days=days,
            params=params,
            run_single_func=run_single_stock_backtest,
            worker_args=worker_args,
            progress_callback=progress_callback,
            strategy_key="pattern_trade",
            use_parallel=None,
            include_config=True,
            include_run_time=True,
        )
