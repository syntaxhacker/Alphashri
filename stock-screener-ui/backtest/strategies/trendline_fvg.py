"""Trendline + FVG break backtest strategy.

A trendline break confirmed by a fair-value gap is detected on completed bars
by :func:`backtest.trendline_fvg.detect_signals`; the candle adapter
(:class:`backtest.adapters.trendline_fvg.TrendlineFvgCandleAdapter`) turns
those signals into trades with a structural stop, a fixed max-hold exit and
the shared trading-cost model.

NSE symbols (including the ``NIFTY`` index) use the chart-patterns candle
cache; futures symbols such as ``MNQ=F`` are routed through
``market_data.futures_data`` so the same detector runs on intraday futures
bars.  The adapter is imported lazily so listing strategies never pulls in the
detector stack.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Any, Dict, List, Optional

from .base import BaseStrategy, StrategyParam
from ..adapters import get_adapter, register_adapter, validate_trades
from ..chart_data import format_chart_index_times
from ..stats import compute_stats

TRENDLINE_FVG_STRATEGY_ID = "trendline_fvg"

TIMEFRAME_OPTIONS: tuple = ("1D", "60m", "30m", "15m", "5m")
SIDE_OPTIONS: tuple = ("both", "long", "short")
HTF_FILTER_OPTIONS: tuple = ("on", "off")

# Daily frames need the detector's full warm-up; intraday sessions are
# legitimately shorter, so keep a low floor instead of rejecting them.
MIN_HISTORY_BARS = 60
INTRADAY_MIN_HISTORY_BARS = 40

DEFAULT_PARAMS: Dict[str, Any] = {
    "timeframe": "1D",
    "left": 2,
    "right": 2,
    "min_touches": 3,
    "fvg_lookback": 3,
    "sl_buffer_pct": 0.0,
    "max_hold_bars": 60,
    "side": "both",
    "htf_filter": "on",
    "break_tol_atr": 0.05,
    "trade_size": 1,
}

# (key, label, min, max, default) -- the single source for get_params,
# validate_params and _resolve_params, so the three can never drift.
_INT_SPECS = (
    ("left", "Left bars", 1, 10, 2),
    ("right", "Right bars", 1, 10, 2),
    ("min_touches", "Min touches", 2, 6, 3),
    ("fvg_lookback", "FVG lookback", 1, 10, 3),
    ("max_hold_bars", "Max hold bars", 1, 500, 60),
    ("trade_size", "Trade size", 1, 5000, 1),
)
_FLOAT_SPECS = (
    ("sl_buffer_pct", "SL buffer %", 0.0, 5.0, 0.0),
    ("break_tol_atr", "Break tolerance (ATR)", 0.0, 2.0, 0.05),
)


def _ist_tz():
    try:
        import config

        return config.IST
    except Exception:  # pragma: no cover - config always present in app/tests
        from zoneinfo import ZoneInfo

        return ZoneInfo("Asia/Kolkata")


def _fmt_bound(value: float) -> str:
    return f"{float(value):g}"


def _timeframe_id(params: Dict[str, Any]) -> str:
    raw = params.get("timeframe", DEFAULT_PARAMS["timeframe"]) if isinstance(params, dict) else None
    if raw in (None, ""):
        return DEFAULT_PARAMS["timeframe"]
    text = str(raw).strip()
    if text.lower() == "1d":
        return "1D"
    return text.lower()


def _side(params: Dict[str, Any]) -> str:
    raw = params.get("side", DEFAULT_PARAMS["side"]) if isinstance(params, dict) else None
    if raw in (None, ""):
        return DEFAULT_PARAMS["side"]
    return str(raw).strip().lower()


def _htf_filter(params: Dict[str, Any]) -> str:
    raw = (
        params.get("htf_filter", DEFAULT_PARAMS["htf_filter"])
        if isinstance(params, dict)
        else None
    )
    if raw in (None, ""):
        return DEFAULT_PARAMS["htf_filter"]
    return str(raw).strip().lower()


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


def _param_errors(params: Any) -> List[str]:
    """Collect every range/enum violation with a user-facing message."""
    params = params if isinstance(params, dict) else {}
    errors: List[str] = []

    tf_id = _timeframe_id(params)
    if tf_id not in TIMEFRAME_OPTIONS:
        errors.append(f"Timeframe must be one of {', '.join(TIMEFRAME_OPTIONS)}")

    for key, label, low, high, default in _INT_SPECS:
        value, err = _parse_int_param(params, key, default)
        if err:
            errors.append(f"{label} must be an integer between {low} and {high}")
        elif value is not None and not (low <= value <= high):
            errors.append(f"{label} must be between {low} and {high}")

    for key, label, low, high, default in _FLOAT_SPECS:
        value, err = _parse_float_param(params, key, default)
        bounds = f"between {_fmt_bound(low)} and {_fmt_bound(high)}"
        if err:
            errors.append(f"{label} must be a number {bounds}")
        elif value is not None and not (low <= value <= high):
            errors.append(f"{label} must be {bounds}")

    if _side(params) not in SIDE_OPTIONS:
        errors.append("Side must be both, long or short")
    if _htf_filter(params) not in HTF_FILTER_OPTIONS:
        errors.append("HTF trend alignment must be on or off")
    return errors


def _resolve_params(params: Dict[str, Any]) -> Dict[str, Any]:
    """Defaults-filled, type-coerced params for the adapter (raises ValueError)."""
    raw = dict(params) if isinstance(params, dict) else {}
    errors = _param_errors(raw)
    if errors:
        raise ValueError(errors[0])
    resolved = dict(raw)
    resolved["timeframe"] = _timeframe_id(raw)
    resolved["side"] = _side(raw)
    resolved["htf_filter"] = _htf_filter(raw)
    for key, _label, _low, _high, default in _INT_SPECS:
        resolved[key] = _parse_int_param(raw, key, default)[0]
    for key, _label, _low, _high, default in _FLOAT_SPECS:
        resolved[key] = _parse_float_param(raw, key, default)[0]
    return resolved


def _futures_data_module():
    """Lazy import of the optional futures data layer (patch seam for tests)."""
    import importlib

    try:
        return importlib.import_module("market_data.futures_data")
    except ModuleNotFoundError as exc:
        if exc.name == "market_data.futures_data":
            return None
        raise


def _resolve_adapter():
    """Return the registered Trendline + FVG adapter, importing it lazily.

    The adapter module is the parallel lane's file; importing it only on the
    first run keeps ``backtest.strategies`` listing cheap and lets tests inject
    a stub adapter without the detector stack being importable.
    """
    adapter = get_adapter(TRENDLINE_FVG_STRATEGY_ID)
    if adapter is not None:
        return adapter
    from ..adapters.trendline_fvg import TrendlineFvgCandleAdapter

    # The adapter module registers itself on import; only fall back to an
    # explicit registration if that module ever stops doing so.
    adapter = get_adapter(TRENDLINE_FVG_STRATEGY_ID)
    if adapter is None:
        adapter = TrendlineFvgCandleAdapter()
        register_adapter(TRENDLINE_FVG_STRATEGY_ID, adapter)
    return adapter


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
    volumes = view["volume"].tolist() if "volume" in view.columns else [0.0] * len(view)
    return {
        "index": times,
        "open": [float(v) for v in view["open"].tolist()],
        "high": [float(v) for v in view["high"].tolist()],
        "low": [float(v) for v in view["low"].tolist()],
        "close": [float(v) for v in view["close"].tolist()],
        "volume": [float(v) for v in volumes],
    }


def _build_result(
    symbol: str, trades: List[Dict[str, Any]], include_costs: bool
) -> Optional[Dict[str, Any]]:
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


def run_single_stock_backtest(args):
    """Run the Trendline + FVG backtest for one symbol (multiprocessing-friendly)."""
    symbol = str(args[0] if len(args) > 0 else "").strip().upper()
    try:
        params = dict(args[1] or {}) if len(args) > 1 else {}
        days = args[2] if len(args) > 2 else 90
        days_int = int(days or 90)
        resolved = _resolve_params(params)
        tf_id = resolved["timeframe"]

        futures_mod = _futures_data_module()
        is_futures = bool(
            futures_mod is not None and futures_mod.is_futures_symbol(symbol)
        )
        if is_futures:
            # Futures history comes from Yahoo, whose intraday window is
            # capped by the provider; ask for the user window with a 60-day
            # floor so a short "days" still yields enough bars.
            from_date = (
                datetime.now(_ist_tz()).date() - timedelta(days=max(days_int, 60))
            ).isoformat()
            df = futures_mod.fetch_futures_frame(symbol, tf_id, from_date=from_date)
        else:
            from chart_patterns import candles as chart_candles

            df = chart_candles.fetch_for_timeframe(symbol, tf_id)

        if df is None or getattr(df, "empty", True):
            return {"symbol": symbol, "success": False, "error": "No data"}
        min_bars = MIN_HISTORY_BARS if tf_id == "1D" else INTRADAY_MIN_HISTORY_BARS
        if len(df) < min_bars:
            return {"symbol": symbol, "success": False, "error": "No data / short history"}

        adapter = _resolve_adapter()
        if adapter is None:
            return {
                "symbol": symbol,
                "success": False,
                "error": "Trendline + FVG adapter unavailable",
            }

        from ..candle_engine import CandleData

        trades = adapter.run_on_candles(
            CandleData.from_frame(df), {**resolved, "days": days_int}, symbol
        )
        if trades is None:
            # The port contract is list[dict]; the legacy None sentinel only
            # means "no bars" and we already guarded the frame above.
            trades = []
        trades = validate_trades(trades, context="core")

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


class TrendlineFvgStrategy(BaseStrategy):
    @classmethod
    def get_name(cls) -> str:
        return "Trendline + FVG Break"

    @classmethod
    def get_description(cls) -> str:
        return (
            "Trendline break confirmed by a fair-value gap, with a structural stop "
            "and a fixed max-hold exit; lines are drawn with the higher-timeframe "
            "trend (up→support, down→resistance, range→both)."
        )

    @classmethod
    def get_params(cls) -> List[StrategyParam]:
        return [
            StrategyParam(
                key="timeframe",
                label="Timeframe",
                type="select",
                default=DEFAULT_PARAMS["timeframe"],
                options=list(TIMEFRAME_OPTIONS),
            ),
            StrategyParam(
                key="left", label="Left bars", type="number",
                default=DEFAULT_PARAMS["left"], min=1, max=10, step=1,
            ),
            StrategyParam(
                key="right", label="Right bars", type="number",
                default=DEFAULT_PARAMS["right"], min=1, max=10, step=1,
            ),
            StrategyParam(
                key="min_touches", label="Min touches", type="number",
                default=DEFAULT_PARAMS["min_touches"], min=2, max=6, step=1,
            ),
            StrategyParam(
                key="fvg_lookback", label="FVG lookback", type="number",
                default=DEFAULT_PARAMS["fvg_lookback"], min=1, max=10, step=1,
            ),
            StrategyParam(
                key="sl_buffer_pct", label="SL buffer %", type="number",
                default=DEFAULT_PARAMS["sl_buffer_pct"], min=0, max=5, step=0.05,
            ),
            StrategyParam(
                key="max_hold_bars", label="Max hold bars", type="number",
                default=DEFAULT_PARAMS["max_hold_bars"], min=1, max=500, step=1,
            ),
            StrategyParam(
                key="side", label="Side", type="select",
                default=DEFAULT_PARAMS["side"], options=list(SIDE_OPTIONS),
            ),
            StrategyParam(
                key="htf_filter", label="HTF trend alignment", type="select",
                default=DEFAULT_PARAMS["htf_filter"], options=list(HTF_FILTER_OPTIONS),
            ),
            StrategyParam(
                key="break_tol_atr", label="Break tolerance (ATR)", type="number",
                default=DEFAULT_PARAMS["break_tol_atr"], min=0, max=2, step=0.05,
            ),
            StrategyParam(
                key="trade_size", label="Trade size (qty)", type="number",
                default=DEFAULT_PARAMS["trade_size"], min=1, max=5000, step=1,
            ),
        ]

    def validate_params(self, params: Dict) -> List[str]:
        return _param_errors(params)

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
            strategy_key=TRENDLINE_FVG_STRATEGY_ID,
            use_parallel=None,
            include_config=True,
            include_run_time=True,
        )
