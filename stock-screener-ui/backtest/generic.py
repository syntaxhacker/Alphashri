"""Declarative single-stock backtest pipeline driven by ``StrategySpec``.

Stage 1 of the generic backtest engine: all existing ``run_single_stock_*``
wrappers stay untouched and remain the live dispatch path. ``StrategySpec``
derives fetch, validation and dispatch metadata from the strategy registry and
adapter registry; ``run_single_stock_generic`` executes that metadata with the
same candle/fetch/stat semantics as the wrappers, and ``GenericBacktestRunner``
wires it into ``BaseStrategy.run_backtests``.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from functools import partial
import importlib
from typing import Any, Callable, Dict, List, Optional, Tuple

import pandas as pd

import config as root_config

from .adapters import (
    DAILY_EMA_CROSS_ID,
    WEEK42_STRATEGY_IDS,
    get_adapter,
    get_engine_name,
    validate_trades,
)
from .candle_engine import (
    CandleData,
    INCLUDE_TRADE_METRICS_FLAG,
    LIVE_TRADE_METRICS,
    resolve_sl_tp_params,
    resolve_trade_context,
)
from .stats import compute_stats
from .utils import normalize_ohlcv_utc

IST = root_config.IST

_DAILY_STRATEGY_IDS = frozenset({"52w_chaser", "52w_target", DAILY_EMA_CROSS_ID})
# Walk-forward supports the seven candle-grid strategies plus the 12 week-42 ids.
_NO_WALKFORWARD_IDS = frozenset({DAILY_EMA_CROSS_ID, "trendline_fvg"})
_CHART_PATTERNS_IDS = frozenset({"pattern_trade", "trendline_fvg"})
# Validator profiles use the long 52w_* names while STRATEGIES/registry ids use 52w_*.
_VALIDATOR_CONTEXT_BY_STRATEGY = {
    "52w_chaser": "week52_chaser",
    "52w_target": "week52_target",
}

PreflightHook = Callable[[Optional[CandleData], Dict[str, Any], Optional[int]], Dict[str, Any]]
ResultExtrasHook = Callable[[Dict[str, Any], Dict[str, Any], Dict[str, Any]], Dict[str, Any]]
CandlePayloadHook = Callable[[pd.DataFrame, Dict[str, Any], str], Dict[str, Any]]
ParamsHook = Callable[[Dict[str, Any], Dict[str, Any]], Dict[str, Any]]

_LEGACY_PAYLOAD_IDS = frozenset({"orb", "sr_breakout", "smc"})
_LEGACY_MINIMAL_RESULT_IDS = frozenset({"orb", "sr_breakout", "smc"})
_LEGACY_EXITS_RESULT_IDS = frozenset({"orb", "sr_breakout"})


@dataclass(frozen=True)
class StrategySpec:
    """Declarative description of one strategy's single-stock pipeline."""

    strategy_id: str
    adapter_id: str
    is_daily: bool
    timeframe_default: Any
    fetch_unit: str
    fetch_interval: int
    lookback_extra_days: int
    include_intraday: bool
    validator_context: str
    warmup_days: int = 0
    candle_index_format: str = "%Y-%m-%dT%H:%M:%S"
    result_extras_hook: Optional[ResultExtrasHook] = None
    preflight_hook: Optional[PreflightHook] = None
    candle_payload_hook: Optional[CandlePayloadHook] = None
    params_hook: Optional[ParamsHook] = None
    client_error_message: str = "Failed to get Upstox client"
    supports_walkforward: bool = True
    # Divergence metadata: data source, dispatch port and wrapper-only quirks.
    data_source: str = "upstox"
    dispatch_method: str = "run_on_candles"
    no_candle_data: bool = False
    pass_days_to_adapter: bool = False
    daily_fallback_adapter_id: Optional[str] = None
    lookback_min_bars: int = 0


def _strategy_class(strategy_id: str):
    from .strategies import get_strategy

    cls = get_strategy(strategy_id)
    if cls is None:
        raise ValueError(f"Unknown strategy: {strategy_id!r}")
    return cls


def _ensure_adapter(strategy_id: str):
    """Import the owning strategy module (and week42 adapters) so registration runs."""
    cls = _strategy_class(strategy_id)
    try:
        cls.get_params()
    except Exception as exc:
        raise ValueError(f"Strategy {strategy_id!r} could not be loaded: {exc}") from exc
    if strategy_id in WEEK42_STRATEGY_IDS:
        importlib.import_module("backtest.adapters.week42")
    if strategy_id == "trendline_fvg" and get_adapter(strategy_id) is None:
        from .strategies.trendline_fvg import _resolve_adapter

        _resolve_adapter()
    return get_adapter(strategy_id)


def _is_daily_timeframe(raw) -> bool:
    if raw is None or isinstance(raw, bool):
        return False
    token = str(raw).strip().lower()
    if token in {"1d", "1day", "1440", "1440m", "1440min", "1440minute", "daily", "d"}:
        return True
    try:
        return float(token) >= 1440
    except (TypeError, ValueError, OverflowError):
        return False


def _safe_int(raw, default: int) -> int:
    try:
        return int(raw)
    except (TypeError, ValueError, OverflowError):
        return default


def _safe_float(raw, default: float) -> float:
    try:
        return float(raw)
    except (TypeError, ValueError, OverflowError):
        return default


def _core_result_extras(result: Dict[str, Any], stats: Dict[str, Any], trades: List[Dict]) -> Dict[str, Any]:
    exits = stats.get("exits") or {}
    result.setdefault("tp_exits", int(exits.get("TP", 0) + exits.get("TARGET", 0)))
    result.setdefault("sl_exits", int(exits.get("SL", 0)))
    result.setdefault("eod_exits", int(exits.get("EOD", 0) + exits.get("WEEK_END", 0)))
    result.setdefault("trail_exits", int(exits.get("TRAIL", 0)))
    return result


def _legacy_minimal_result(result: Dict[str, Any], stats: Dict[str, Any], trades: List[Dict],
                           *, with_exits: bool = False) -> Dict[str, Any]:
    """Exact minimal result dict built by the pre-generic single-stock wrappers."""
    pf = round(stats["profit_factor"], 2) if stats["profit_factor"] is not None else None
    out = {
        "symbol": result["symbol"],
        "trades": stats["trades"],
        "wins": stats["wins"],
        "losses": stats["losses"],
        "win_rate": round(stats["win_rate"], 1),
        "gross_pnl": stats["gross_pnl"],
        "total_costs": stats["total_costs"],
        "net_pnl": stats["net_pnl"],
        "pf": pf,
        "profit_factor": pf,
    }
    if with_exits:
        exits = stats.get("exits") or {}
        out["tp_exits"] = int(exits.get("TP", 0))
        out["sl_exits"] = int(exits.get("SL", 0))
        out["eod_exits"] = int(exits.get("EOD", 0))
    return out


def _raw_index_candle_payload(raw_frame: pd.DataFrame, extras: Dict[str, Any],
                              index_format: str) -> Dict[str, Any]:
    """Chart payload from the un-normalised frame, preserving its original index labels."""
    return _candle_payload(
        raw_frame, index_format,
        entry_window=extras.get("entry_window"),
        session_dates=extras.get("session_dates"),
    )


def _orb_resolve_params(raw_params: Dict[str, Any], resolved: Dict[str, Any]) -> Dict[str, Any]:
    from .strategies.orb import resolve_cooldown_bars, resolve_take_profit_pct

    timeframe = _safe_int(resolved.get("timeframe"), 5)
    resolved["cooldown_bars"] = resolve_cooldown_bars(raw_params, timeframe)
    tp = resolve_take_profit_pct(raw_params)
    resolved["take_profit_pct"] = tp
    resolved["tp_pct"] = tp
    return resolved


def _orb_preflight(candles: Optional[CandleData], params: Dict[str, Any], days: Optional[int]) -> Dict[str, Any]:
    if candles is None or len(candles) == 0:
        raise ValueError("No bars")
    from .adapters.orb import orb_entry_window

    session_dates = candles.ist_date.astype(object).tolist()
    entry_window = orb_entry_window(days, min(session_dates), max(session_dates))
    return {"entry_window": entry_window, "session_dates": session_dates}


def _ema_cross_preflight(candles: Optional[CandleData], params: Dict[str, Any], days: Optional[int]) -> Dict[str, Any]:
    if candles is None or len(candles) == 0:
        raise ValueError("No bars")
    from .strategies.ema_cross import _max_eligible_bars_per_session

    slow = _safe_int(params.get("ema_slow_period"), 21)
    timeframe = _safe_int(params.get("timeframe"), 5)
    frame = pd.DataFrame(
        {"open": candles.open, "high": candles.high, "low": candles.low,
         "close": candles.close, "volume": candles.volume},
        index=candles.index,
    )
    max_session_bars = _max_eligible_bars_per_session(frame)
    if max_session_bars <= slow:
        raise ValueError(
            f"Insufficient bars for EMA crossover: {timeframe}m candles give at most "
            f"{max_session_bars} eligible bars per session (09:15-14:45 IST) but the "
            f"slow EMA period is {slow}; use a smaller timeframe or shorter EMA periods"
        )
    return {}


def _smc_preflight(candles: Optional[CandleData], params: Dict[str, Any], days: Optional[int]) -> Dict[str, Any]:
    if candles is None or len(candles) == 0:
        raise ValueError("No bars")
    from .strategies.smc import _max_smc_bars_per_session

    lookback = _safe_int(params.get("swing_lookback"), 12)
    timeframe = _safe_int(params.get("timeframe"), 5)
    frame = pd.DataFrame(
        {"open": candles.open, "high": candles.high, "low": candles.low,
         "close": candles.close, "volume": candles.volume},
        index=candles.index,
    )
    max_session_bars = _max_smc_bars_per_session(frame)
    if max_session_bars < lookback + 2:
        raise ValueError(
            f"Insufficient bars for SMC: {timeframe}m candles give at most "
            f"{max_session_bars} bars per IST session but swing_lookback={lookback} "
            f"needs {lookback + 2} (swing_lookback + 2); "
            "use a smaller swing lookback or timeframe"
        )
    return {}


def _52w_preflight(candles: Optional[CandleData], params: Dict[str, Any], days: Optional[int]) -> Dict[str, Any]:
    from .utils import filter_df_to_requested_range

    if candles is None or len(candles) == 0:
        raise ValueError("No data in date range")
    frame = pd.DataFrame(
        {"open": candles.open, "high": candles.high, "low": candles.low,
         "close": candles.close, "volume": candles.volume},
        index=candles.index,
    )
    df_for, cutoff_date = filter_df_to_requested_range(frame, days if days is not None else 90)
    if df_for.empty:
        raise ValueError("No data in date range")
    return {"df_for_backtest": df_for, "cutoff_date": cutoff_date}


def _week42_preflight(candles: Optional[CandleData], params: Dict[str, Any],
                      days: Optional[int], *, lookback_min: int = 60) -> Dict[str, Any]:
    if candles is None or len(candles) < lookback_min:
        raise ValueError("no data / short history")
    return {}


_PREFLIGHT_HOOKS: Dict[str, PreflightHook] = {
    "orb": _orb_preflight,
    "ema_cross": _ema_cross_preflight,
    "smc": _smc_preflight,
    "52w_chaser": _52w_preflight,
    "52w_target": _52w_preflight,
}


def spec_for(strategy_id: str) -> StrategySpec:
    """Build a ``StrategySpec`` from the strategy and adapter registries."""
    cls = _strategy_class(strategy_id)
    adapter = _ensure_adapter(strategy_id)
    defaults = {p.key: p.default for p in cls.get_params()}
    is_week42 = strategy_id in WEEK42_STRATEGY_IDS
    is_daily = (
        is_week42
        or strategy_id in _DAILY_STRATEGY_IDS
        or _is_daily_timeframe(defaults.get("timeframe"))
    )
    tf_default = defaults.get("timeframe", 1440 if is_daily else 5)
    try:
        tf_int = int(tf_default)
    except (TypeError, ValueError, OverflowError):
        tf_int = 1440 if is_daily else 5

    if is_week42:
        data_source = "week42"
        lookback_extra_days = 0
        warmup_days = 0
        index_format = "native"
        result_extras = None
        lookback_min_bars = _safe_int(getattr(cls, "lookback_min", 60), 60)
        preflight = partial(_week42_preflight, lookback_min=lookback_min_bars)
        dispatch_method = "run_symbol_result"
    elif strategy_id in _CHART_PATTERNS_IDS:
        data_source = "chart_patterns"
        lookback_extra_days = 0
        warmup_days = 0
        index_format = "%Y-%m-%dT%H:%M:%S"
        result_extras = _core_result_extras
        preflight = None
        dispatch_method = "run_on_candles"
        lookback_min_bars = 0
    else:
        data_source = "upstox"
        is_52w = strategy_id in ("52w_chaser", "52w_target")
        lookback_extra_days = 400 if is_52w else 30
        warmup_days = 500 if is_52w else 0
        index_format = (
            "%Y-%m-%d" if is_52w
            else "iso" if strategy_id in ("ema_cross", DAILY_EMA_CROSS_ID)
            else "%Y-%m-%dT%H:%M:%S"
        )
        if strategy_id in _LEGACY_MINIMAL_RESULT_IDS:
            result_extras = partial(
                _legacy_minimal_result,
                with_exits=strategy_id in _LEGACY_EXITS_RESULT_IDS,
            )
        else:
            result_extras = _core_result_extras
        preflight = _PREFLIGHT_HOOKS.get(strategy_id)
        dispatch_method = "run_on_candles"
        lookback_min_bars = 0

    return StrategySpec(
        strategy_id=strategy_id,
        adapter_id=strategy_id if adapter is not None else "",
        is_daily=is_daily,
        timeframe_default=tf_default,
        fetch_unit="days" if is_daily else "minutes",
        fetch_interval=1 if is_daily else tf_int,
        lookback_extra_days=lookback_extra_days,
        include_intraday=(not is_daily and data_source == "upstox"),
        validator_context=_VALIDATOR_CONTEXT_BY_STRATEGY.get(strategy_id, strategy_id),
        warmup_days=warmup_days,
        candle_index_format=index_format,
        result_extras_hook=result_extras,
        preflight_hook=preflight,
        candle_payload_hook=(
            _raw_index_candle_payload if strategy_id in _LEGACY_PAYLOAD_IDS else None
        ),
        params_hook=_orb_resolve_params if strategy_id == "orb" else None,
        client_error_message="No API client" if strategy_id == "sr_breakout" else "Failed to get Upstox client",
        supports_walkforward=strategy_id not in _NO_WALKFORWARD_IDS,
        data_source=data_source,
        dispatch_method=dispatch_method,
        no_candle_data=(strategy_id == "pattern_trade"),
        pass_days_to_adapter=(strategy_id == "orb"),
        daily_fallback_adapter_id=(DAILY_EMA_CROSS_ID if strategy_id == "ema_cross" else None),
        lookback_min_bars=lookback_min_bars,
    )


def _resolve_params(spec: StrategySpec, cls, params: Dict[str, Any], symbol: str) -> Dict[str, Any]:
    defaults = {p.key: p.default for p in cls.get_params()}
    merged = {**defaults, **(params or {})}
    merged["include_costs"] = bool(merged.get("include_costs", True))
    resolved = resolve_sl_tp_params(merged)
    if spec.params_hook is not None:
        resolved = spec.params_hook(params or {}, resolved)
    resolved = resolve_trade_context(resolved, symbol)
    resolved.setdefault(INCLUDE_TRADE_METRICS_FLAG, False)
    return resolved


def _candle_payload(frame: pd.DataFrame, index_format: str,
                    entry_window=None, session_dates=None) -> Dict[str, Any]:
    start = 0
    if entry_window is not None and len(frame):
        for i, day in enumerate(session_dates or []):
            if day >= entry_window[0]:
                start = max(0, i - 5)
                break
        else:
            start = max(0, len(frame) - 1)
    view = frame.iloc[start:]
    if index_format == "iso":
        index = [
            idx.isoformat() if getattr(idx, "tzinfo", None) is not None
            else (idx.strftime("%Y-%m-%dT%H:%M:%S") if hasattr(idx, "strftime") else str(idx)[:19])
            for idx in view.index
        ]
    else:
        index = [
            idx.strftime(index_format) if hasattr(idx, "strftime") else str(idx)[:10]
            for idx in view.index
        ]
    return {
        "index": index,
        "open": view["open"].tolist(),
        "high": view["high"].tolist(),
        "low": view["low"].tolist(),
        "close": view["close"].tolist(),
        "volume": view["volume"].tolist() if "volume" in view.columns else [0] * len(view),
    }


def _result_summary(symbol: str, stats: Dict[str, Any]) -> Dict[str, Any]:
    pf = round(stats["profit_factor"], 2) if stats["profit_factor"] is not None else None
    return {
        "symbol": symbol,
        "trades": stats["trades"],
        "wins": stats["wins"],
        "losses": stats["losses"],
        "breakeven": stats["breakeven"],
        "win_rate": round(stats["win_rate"], 1),
        "gross_pnl": stats["gross_pnl"],
        "total_costs": stats["total_costs"],
        "net_pnl": stats["net_pnl"],
        "pf": pf,
        "profit_factor": pf,
        "expectancy": stats["expectancy"],
        "avg_win": stats["avg_win"],
        "avg_loss": stats["avg_loss"],
        "gross_profit": stats["gross_profit"],
        "gross_loss": stats["gross_loss"],
        "max_drawdown": stats["max_drawdown"],
        "maxdd": stats["max_drawdown"]["abs_inr"],
        "max_drawdown_pct": stats["max_drawdown"]["pct"],
        "sharpe_ratio": stats["sharpe_ratio"],
        "net_pnl_pct": stats["net_pnl_pct"],
        "stats": stats,
    }


def _effective_fetch(spec: StrategySpec, resolved: Dict[str, Any]) -> Tuple[str, int]:
    """Fetch unit/interval honouring a caller's ``timeframe`` override."""
    if spec.is_daily and spec.data_source == "upstox" and spec.strategy_id != "ema_cross":
        return "days", 1
    raw_tf = resolved.get("timeframe", spec.timeframe_default)
    if _is_daily_timeframe(raw_tf):
        return "minutes", 1440
    return "minutes", _safe_int(raw_tf, spec.fetch_interval)


def _fetch_frame(spec: StrategySpec, symbol: str, days_int: Optional[int],
                 resolved: Dict[str, Any], access_token: Optional[str]):
    """Return ``(frame, error)``; no network when the frame comes from disk caches."""
    from . import utils

    if spec.data_source == "week42":
        from .strategies.new_patterns_week42 import fetch_daily

        frame = fetch_daily(symbol)
        return (frame, None) if frame is not None and not frame.empty else (None, "No data")

    if spec.data_source == "chart_patterns":
        from chart_patterns import candles as chart_candles

        tf_id = str(resolved.get("timeframe") or spec.timeframe_default or "1D")
        fetch_kwargs: Dict[str, Any] = {}
        days_for_warmup = days_int if days_int is not None else 90
        if tf_id == "1D" and days_for_warmup > 365:
            fetch_kwargs["from_date"] = (
                datetime.now(IST).date() - timedelta(days=days_for_warmup + 365)
            ).isoformat()
        frame = chart_candles.fetch_for_timeframe(symbol, tf_id, **fetch_kwargs)
        return (frame, None) if frame is not None and not frame.empty else (None, "No data")

    import time as _time

    started = _time.monotonic()
    if access_token:
        api, error = utils.get_upstox_client_with_token(access_token, quiet=True)
    else:
        api, error = utils.get_upstox_client_from_db(quiet=True)
    if error or not api:
        return None, error or spec.client_error_message

    unit, interval = _effective_fetch(spec, resolved)
    today = datetime.now(IST)
    to_date = today.strftime("%Y-%m-%d")
    fetch_days = (days_int + spec.lookback_extra_days) if days_int is not None else (spec.lookback_extra_days + 90)
    fetch_days = max(fetch_days, spec.warmup_days)
    from_date = (today - timedelta(days=fetch_days)).strftime("%Y-%m-%d")
    df = api.fetch_historical_data_v3(
        symbol=symbol, unit=unit, interval=interval,
        to_date=to_date, from_date=from_date,
    )
    if df is None or df.empty:
        detail = utils.get_recent_fetch_error(symbol, started) or "No data"
        return None, detail

    if spec.include_intraday and interval < 1440:
        try:
            if utils._is_trading_session():
                df_intraday = api.fetch_intraday_data_v3(
                    symbol=symbol, interval=str(interval)
                )
                if df_intraday is not None and not df_intraday.empty:
                    df = pd.concat([df, df_intraday]).drop_duplicates(keep="last").sort_index()
        except Exception:
            pass
    return df, None


def run_single_stock_generic(args) -> Dict[str, Any]:
    """Run one stock through the declarative ``StrategySpec`` pipeline.

    ``args`` is the pickle-safe tuple ``(strategy_id, symbol, params, days, access_token)``
    (a 4-tuple without ``access_token`` is also accepted for older callers).
    """
    padded = tuple(args or ()) + (None,) * 5
    strategy_id, symbol, params, days, access_token = padded[:5]
    params = dict(params or {})
    days_int = int(days) if days is not None else None

    try:
        get_engine_name()
        spec = spec_for(strategy_id)
        cls = _strategy_class(strategy_id)
        resolved = _resolve_params(spec, cls, params, symbol)
        include_costs = bool(resolved.get("include_costs", True))

        errors = cls().validate_params(resolved)
        if errors:
            return {"symbol": symbol, "success": False, "error": "; ".join(str(e) for e in errors)}

        frame, error = _fetch_frame(spec, symbol, days_int, resolved, access_token)
        if error or frame is None or frame.empty:
            return {"symbol": symbol, "success": False, "error": error or "No data"}

        raw_frame = frame
        if "volume" not in frame.columns:
            frame = frame.assign(volume=0.0)
        frame = normalize_ohlcv_utc(frame)

        candles = None if spec.no_candle_data else CandleData.from_frame(frame)
        extras: Dict[str, Any] = {}
        if spec.preflight_hook is not None:
            extras = spec.preflight_hook(candles, resolved, days_int) or {}

        adapter_id = spec.adapter_id
        validator_context = spec.validator_context
        if spec.daily_fallback_adapter_id and (
            _is_daily_timeframe(resolved.get("timeframe")) or
            (candles is not None and len(candles) > 1 and
             len(set(candles.ist_date.astype(object).tolist())) == len(candles))
        ):
            adapter_id = spec.daily_fallback_adapter_id
            validator_context = spec.daily_fallback_adapter_id
            from .adapters.ema_cross_daily import (
                DAILY_COOLDOWN_BARS, DAILY_EMA_FAST_PERIOD, DAILY_EMA_SLOW_PERIOD,
                DAILY_MAX_HOLD_BARS, DAILY_MIN_DAY_RETURN_PCT, DAILY_SL_PCT,
                DAILY_TP_PCT, DAILY_TRAIL_ARM_PCT, DAILY_TRAIL_GIVEBACK_PCT,
            )
            resolved = {
                **resolved,
                "ema_fast_period": _safe_int(params.get("ema_fast_period"), DAILY_EMA_FAST_PERIOD),
                "ema_slow_period": _safe_int(params.get("ema_slow_period"), DAILY_EMA_SLOW_PERIOD),
                "stop_loss_pct": _safe_float(params.get("stop_loss_pct"), DAILY_SL_PCT),
                "take_profit_pct": _safe_float(params.get("take_profit_pct"), DAILY_TP_PCT),
                "cooldown_bars": _safe_int(params.get("cooldown_bars"), DAILY_COOLDOWN_BARS),
                "max_hold_bars": params.get("max_hold_bars", DAILY_MAX_HOLD_BARS),
                "min_day_return_pct": DAILY_MIN_DAY_RETURN_PCT,
                "exit_on_reverse_cross": bool(params.get("exit_on_reverse_cross", True)),
                "trail_arm_pct": _safe_float(params.get("trail_arm_pct"), DAILY_TRAIL_ARM_PCT),
                "trail_giveback_pct": _safe_float(params.get("trail_giveback_pct"), DAILY_TRAIL_GIVEBACK_PCT),
                "timeframe": 1440,
            }

        adapter = get_adapter(adapter_id)
        if adapter is None:
            return {"symbol": symbol, "success": False,
                    "error": f"No candle adapter registered for {adapter_id!r}"}

        kwargs = {"days": days_int} if spec.pass_days_to_adapter else {}
        if spec.dispatch_method == "run_symbol_result":
            native = adapter.run_symbol_result(candles, resolved, symbol)
            trades = validate_trades(native.get("trades", []), context=validator_context)
            result = native.get("result")
            candle_payload = native.get("candles")
            native_extras = {
                k: native[k] for k in ("n_signals", "n_unfilled") if k in native
            }
        else:
            payload = frame if spec.no_candle_data else candles
            trades = adapter.run_on_candles(payload, resolved, symbol, **kwargs)
            if trades is None:
                return {"symbol": symbol, "success": False, "error": "No bars"}
            trades = validate_trades(trades, context=validator_context)
            if spec.candle_payload_hook is not None:
                candle_payload = spec.candle_payload_hook(
                    raw_frame, extras, spec.candle_index_format
                )
            else:
                candle_frame = extras.get("df_for_backtest", frame)
                candle_payload = _candle_payload(
                    candle_frame, spec.candle_index_format,
                    entry_window=extras.get("entry_window"),
                    session_dates=extras.get("session_dates"),
                )
            native_extras = {}

        if spec.preflight_hook is _52w_preflight and trades:
            from .utils import filter_trades_by_cutoff

            trades = filter_trades_by_cutoff(trades, extras["cutoff_date"])

        stats = compute_stats(trades, include_costs=include_costs)
        result = _result_summary(symbol, stats) if trades else None
        if result is not None and spec.result_extras_hook is not None:
            result = spec.result_extras_hook(result, stats, trades)

        envelope: Dict[str, Any] = {
            "symbol": symbol,
            "success": True,
            "trades": len(trades),
            "trade_list": trades,
            "result": result,
            "stats": stats,
            "candles": candle_payload,
            "config": {
                "strategy": strategy_id,
                "symbol": symbol,
                "params": resolved,
                "days": days_int,
            },
            "run_time": datetime.now(IST).isoformat(),
        }
        envelope.update(native_extras)
        return envelope
    except Exception as exc:
        return {"symbol": symbol, "success": False, "error": str(exc)}


def legacy_single_stock_envelope(envelope: Dict[str, Any]) -> Dict[str, Any]:
    """Project a generic envelope onto the original six-key single-stock shape."""
    if not envelope.get("success"):
        return envelope
    return {
        "symbol": envelope["symbol"],
        "success": True,
        "trades": envelope["trades"],
        "result": envelope["result"],
        "candles": envelope["candles"],
        "trade_list": envelope["trade_list"],
    }


class GenericBacktestRunner:
    """Run a symbol list through ``run_single_stock_generic`` via ``run_backtests``."""

    def __init__(self, strategy_id: str, access_token: Optional[str] = None):
        self.strategy_id = strategy_id
        self.spec = spec_for(strategy_id)
        self._strategy = _strategy_class(strategy_id)()
        self._access_token = access_token

    def run_backtests(self, symbols: List[str], days: int = 90,
                      params: Optional[Dict[str, Any]] = None,
                      progress_callback=None,
                      use_parallel: Optional[bool] = None,
                      access_token: Optional[str] = None) -> Dict[str, Any]:
        token = self._access_token if access_token is None else access_token
        params = dict(params or {})
        worker_args: List[Tuple[str, str, Dict[str, Any], int, Optional[str]]] = [
            (self.strategy_id, symbol, params, days, token) for symbol in symbols
        ]
        return self._strategy.run_backtests(
            symbols=symbols,
            days=days,
            params=params,
            run_single_func=run_single_stock_generic,
            worker_args=worker_args,
            progress_callback=progress_callback,
            strategy_key=self.strategy_id,
            use_parallel=use_parallel,
        )

    def run(self, *args, **kwargs) -> Dict[str, Any]:
        return self.run_backtests(*args, **kwargs)
