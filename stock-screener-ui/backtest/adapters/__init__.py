"""Opt-in candle-adapter registry for backtest strategies.

Adapters are opt-in per strategy: a strategy only runs on the fast
array-based candle engine once an adapter is registered for its id.
Candle is the only engine, and ``get_adapter`` performs no engine gating.

This module imports no strategy modules and no external trading
engine, so it cannot create import cycles with the strategy lanes that
register into it.

Params contract: the ``params`` dict handed to ``run_on_candles`` is the
RESOLVED dict built by the wrapper's ``run_single`` — aliases are already
resolved per strategy there (e.g. orb canonical ``take_profit_pct`` over
legacy ``tp_pct``, ``cooldown_minutes`` converted to ``cooldown_bars``).
Direct port callers bypassing ``run_single`` must resolve per strategy
themselves; adapters only re-apply their own ``params.get(default)``
fallbacks. ``include_costs`` and ``timeframe`` are wrapper/fetch-side
keys and are generally NOT forwarded to core adapters (week42 is the
exception: it forwards ``include_costs`` as its only param). Adapter
defaults duplicate the wrapper ``get_params()`` defaults, so a direct
caller's effective defaults are only as aligned as those literals.
"""

import math
import numbers
import os
from datetime import datetime
from typing import Protocol, runtime_checkable

__all__ = [
    "StrategyPort",
    "_REGISTRY",
    "CORE_STRATEGY_IDS",
    "DAILY_EMA_CROSS_ID",
    "INTRADAY_ONLY_IDS",
    "WEEK42_STRATEGY_IDS",
    "register_adapter",
    "get_adapter",
    "registered_ids",
    "get_engine_name",
    "validate_trades",
]


@runtime_checkable
class StrategyPort(Protocol):
    """Adapter contract: run one strategy over candle arrays."""

    def run_on_candles(self, candles, params: dict, symbol: str) -> list[dict]:
        ...


_REGISTRY: dict[str, StrategyPort] = {}

_ALLOWED_ENGINES = ("candle",)


def register_adapter(strategy_id: str, adapter) -> None:
    """Register ``adapter`` for ``strategy_id``.

    Raises TypeError if the adapter has no callable ``run_on_candles``.
    """
    if not callable(getattr(adapter, "run_on_candles", None)):
        raise TypeError(
            f"adapter for strategy {strategy_id!r} must provide a callable "
            "run_on_candles(candles, params, symbol) method"
        )
    _REGISTRY[strategy_id] = adapter


def get_adapter(strategy_id: str) -> StrategyPort | None:
    """Return the adapter registered for ``strategy_id``, else None."""
    return _REGISTRY.get(strategy_id)


def registered_ids() -> list[str]:
    """Sorted strategy ids with a registered candle adapter."""
    return sorted(_REGISTRY)


def get_engine_name() -> str:
    """Current BACKTEST_ENGINE value, read dynamically on every call.

    Re-validates on every call because the env can change after import
    (tests toggle it mid-process). At process start the import-time guard
    in backtest/strategies/__init__.py fires first and raises RuntimeError;
    this layer raises ValueError, with the identical message template.
    """
    engine = os.environ.get("BACKTEST_ENGINE", "candle")
    if engine not in _ALLOWED_ENGINES:
        raise ValueError(
            "BACKTEST_ENGINE must be 'candle' (the only engine), "
            f"got {engine!r}"
        )
    return engine


# --- trades-contract validator (wave-3) -------------------------------
# Stdlib-only (math/numbers/datetime) so this registry module stays
# import-safe: no strategy/candle_engine imports, hence no cycle. Body
# adapted verbatim from the trades-validator prototype (DESIGN.md).
# Dispatch sites validate candle-adapter output before aggregation/
# cutoff; strict-raise propagates into each run_single except ->
# {symbol, success: False, error: ...} (week42: skipped_stocks).
# [] is valid; None is not (core dispatchers map candle None to the
# legacy "No bars" outcome before calling). See INSERTION_HUNKS.md.

# Daily 1D long-hold EMA 9/21 adapter id; registered by both
# backtest.strategies.ema_cross and backtest.strategies.ema_cross_daily at import.
DAILY_EMA_CROSS_ID = "ema_cross_daily"

CORE_STRATEGY_IDS = frozenset({
    "orb", "sr_breakout", "ema_cross", "smc", "week52_chaser", "week52_target",
    "pattern_trade", "trendline_fvg", DAILY_EMA_CROSS_ID,
})

# Session-clock strategies: their entry logic needs several bars inside the
# 09:15-15:30 IST session (opening range, EMA warm-up, pivot breakouts, intraday
# swings). On daily (one-bar-per-session) frames they return [] explicitly via
# ``candle_engine.is_daily_bar_frame``; the API skips a daily timeframe for them
# rather than reporting a 0-trade success.
INTRADAY_ONLY_IDS = frozenset({"orb", "sr_breakout", "ema_cross", "smc"})

WEEK42_STRATEGY_IDS = frozenset({
    "accum_breakout", "accum_adx_gated", "gap_and_go", "high52w_vol",
    "failed_breakdown", "ema_stack", "ema_stack_nogate", "adx_breakout",
    "adx_breakout_nogate", "rsi_thrust", "base_20d", "base_52w",
})

# --- core profile -----------------------------------------------------------
# Numeric-finite: hard-indexed by chart_data.format_trade_markers
# (chart_data.py:231,239-248,281,289-298) and by the manual aggregators
# (orb.py:274-289, sr_breakout.py:280-295, smc.py:137-147); gross/costs are
# the inputs compute_stats recomputes net from (stats.py:80-88,232-236).
# net_pnl_pct is required by chart_data only (247/297 hard index), but a
# missing one crashes the chart path, so it is MUST here (week42 exempt:
# its run() never calls format_trade_markers).
CORE_REQUIRED_NUMERIC = (
    "entry_price", "exit_price", "quantity",
    "gross_pnl", "trading_costs", "net_pnl", "net_pnl_pct",
)
# Str non-empty: exit_reason hard-indexed/counted (orb.py:287-289,
# sr_breakout.py:293-295, stats.py:297, chart_data.py:248/272/298);
# entry_time parseable-str is MUST for week52_chaser/week52_target whose
# cutoff filter silently drops unparseable/missing entry_time
# (utils.py:210-224) and is the edge-bucket clock (stats.py:91-110);
# exit_time/side are producer-contract MUST (builder always emits them,
# candle_engine.py:209-220) even though stats/chart tolerate absence.
CORE_REQUIRED_STR = ("exit_reason", "side", "entry_time", "exit_time")
CORE_ENTRY_TIME_KEYS = ("entry_time",)
CORE_EXIT_TIME_KEYS = ("exit_time",)

# --- week42 profile ---------------------------------------------------------
# Documented date-only profile: entry_date/exit_date are the time keys (the
# producer emits no entry_time/exit_time), plus canonical side/date and
# gross/net_pnl_pct/hold_duration_minutes. sl_price/tp_price are canonical;
# stop/target/hold_days are legacy read-only aliases consumers may still see
# on old records.
WEEK42_REQUIRED_NUMERIC = (
    "entry_price", "exit_price", "quantity",
    "gross_pnl", "trading_costs", "net_pnl",
)
# entry_date/exit_date: stats._entry_dt/_exit_key fallbacks
# (stats.py:93,212-221) are the *only* clock in this shape, and the
# week42 result builder hard-indexes exit_date (new_patterns_week42.py:374,588).
WEEK42_REQUIRED_STR = ("exit_reason", "entry_date", "exit_date")
WEEK42_ENTRY_TIME_KEYS = ("entry_date",)
WEEK42_EXIT_TIME_KEYS = ("exit_date",)

_VALID_SIDES = ("LONG", "SHORT")

# Optional additive metrics emitted by candle_engine._enrich_trade_record
# and consumed by the backtest UI. Absent/None is fine; a present value must
# be finite so blank/₹NaN rows never reach the UI.
_ADDITIVE_METRIC_KEYS = (
    "capital", "points", "ticks", "price_points", "risk_points",
    "reward_points", "lots", "risk_reward", "sl_points", "tp_points",
)
_ADDITIVE_METRIC_POSITIVE = frozenset({"capital", "lots", "risk_reward"})
_ADDITIVE_METRIC_NON_NEGATIVE = frozenset({"ticks"})

_PROFILES = {
    "core": {
        "required_numeric": CORE_REQUIRED_NUMERIC,
        "required_str": CORE_REQUIRED_STR,
        "entry_keys": CORE_ENTRY_TIME_KEYS,
        "exit_keys": CORE_EXIT_TIME_KEYS,
        "require_side_vocab": True,
    },
    "week42": {
        "required_numeric": WEEK42_REQUIRED_NUMERIC,
        "required_str": WEEK42_REQUIRED_STR,
        "entry_keys": WEEK42_ENTRY_TIME_KEYS,
        "exit_keys": WEEK42_EXIT_TIME_KEYS,
        "require_side_vocab": True,
    },
}


def profile_for_context(context: str = "") -> str:
    """Resolve ``""``/core ids -> ``"core"``; week42 ids -> ``"week42"``."""
    if context in ("", "core") or context in CORE_STRATEGY_IDS:
        return "core"
    if context == "week42" or context in WEEK42_STRATEGY_IDS:
        return "week42"
    raise ValueError(
        f"unknown trades-validator context {context!r}: expected '' or one of "
        f"{sorted(CORE_STRATEGY_IDS | WEEK42_STRATEGY_IDS)} (or 'core'/'week42')"
    )


def _where(context: str) -> str:
    return f"[{context}]" if context else "[trades]"


def _is_number(value) -> bool:
    return isinstance(value, numbers.Real) and not isinstance(value, bool)


def _check_number(value, where: str, key: str, idx: int) -> None:
    if not _is_number(value):
        raise TypeError(
            f"{where} trades[{idx}].{key}: expected int/float (finite), "
            f"got {type(value).__name__} {value!r}"
        )
    if not math.isfinite(float(value)):
        raise ValueError(
            f"{where} trades[{idx}].{key}: non-finite numeric value {value!r}"
        )


def _parse_time_value(value: str) -> datetime:
    """Datetime for an already-validated parseable time string."""
    iso = value.strip()
    if iso.endswith("Z"):
        iso = iso[:-1] + "+00:00"
    if "T" not in iso and " " in iso:
        iso = iso.replace(" ", "T", 1)
    return datetime.fromisoformat(iso)


def _parseable_time(value, where: str, key: str, idx: int) -> None:
    """Str + fromisoformat-parseable (mirrors stats.py:91-110 / utils.py:218)."""
    if not isinstance(value, str):
        raise TypeError(
            f"{where} trades[{idx}].{key}: expected ISO str, "
            f"got {type(value).__name__} {value!r}"
        )
    text = value.strip()
    if not text:
        raise ValueError(f"{where} trades[{idx}].{key}: empty time string")
    try:
        _parse_time_value(text)
    except ValueError:
        raise ValueError(
            f"{where} trades[{idx}].{key}: unparseable ISO time {value!r}"
        ) from None


def _check_required_str(trade, key, where, idx, time_keys, require_vocab):
    value = trade[key]
    if not isinstance(value, str):
        raise TypeError(
            f"{where} trades[{idx}].{key}: expected str, "
            f"got {type(value).__name__} {value!r}"
        )
    if not value.strip():
        raise ValueError(f"{where} trades[{idx}].{key}: empty string")
    if key in time_keys:
        _parseable_time(value, where, key, idx)
    if key == "side" and require_vocab and value.strip().upper() not in _VALID_SIDES:
        raise ValueError(
            f"{where} trades[{idx}].side: expected 'LONG'/'SHORT', got {value!r}"
        )


def _check_optional_number(trade, key, where, idx, *, none_allowed):
    if key not in trade:
        return
    value = trade[key]
    if value is None:
        if none_allowed:
            return
        return  # present-None tolerated for SHOULD fields (see DESIGN.md)
    _check_number(value, where, key, idx)


def _check_optional_str(trade, key, where, idx, *, time_keys=(), require_side_vocab=False):
    if key not in trade:
        return
    value = trade[key]
    if value is None:
        return  # present-None tolerated for SHOULD fields (see DESIGN.md)
    if not isinstance(value, str):
        raise TypeError(
            f"{where} trades[{idx}].{key}: expected str, "
            f"got {type(value).__name__} {value!r}"
        )
    if key in time_keys:
        _parseable_time(value, where, key, idx)
    if key == "side" and require_side_vocab:
        # Optional side (week42): missing/None/empty tolerated by design,
        # but a present non-empty value must be in the producer vocabulary
        # (LONG/SHORT -- every trade builder emits only these; see
        # candle_engine.build_trade_record / strategies/base.py).
        stripped = value.strip()
        if stripped and stripped.upper() not in _VALID_SIDES:
            raise ValueError(
                f"{where} trades[{idx}].side: expected 'LONG'/'SHORT', got {value!r}"
            )


def _check_optional_additive_metrics(trade, where: str, idx: int) -> None:
    for key in _ADDITIVE_METRIC_KEYS:
        if key not in trade or trade[key] is None:
            continue
        _check_number(trade[key], where, key, idx)
        value = trade[key]
        if key in _ADDITIVE_METRIC_POSITIVE and value <= 0:
            raise ValueError(
                f"{where} trades[{idx}].{key}: must be positive, got {value!r}"
            )
        if key in _ADDITIVE_METRIC_NON_NEGATIVE and value < 0:
            raise ValueError(
                f"{where} trades[{idx}].{key}: must be non-negative, got {value!r}"
            )


def _check_pnl_sign_consistency(trade, where: str, idx: int) -> None:
    gross = trade["gross_pnl"]
    costs = trade["trading_costs"]
    net = trade["net_pnl"]
    if costs < -0.05:
        raise ValueError(
            f"{where} trades[{idx}].trading_costs: negative costs {costs!r}"
        )
    if net > gross + 0.05:
        raise ValueError(
            f"{where} trades[{idx}].net_pnl: {net!r} exceeds gross_pnl {gross!r} "
            f"with non-negative trading_costs {costs!r}"
        )
    side = trade.get("side")
    if not isinstance(side, str) or side.strip().upper() not in _VALID_SIDES:
        return
    side_norm = side.strip().upper()
    move = (
        trade["exit_price"] - trade["entry_price"] if side_norm == "LONG"
        else trade["entry_price"] - trade["exit_price"]
    )
    expected_gross = move * trade["quantity"]
    # Builders round entry/exit to 2 dp while some goldens retain unrounded
    # gross PnL; allow ~0.015 price units per share plus a paisa of noise.
    tol = max(0.05, 0.015 * abs(trade["quantity"]), abs(expected_gross) * 1e-9)
    if (expected_gross > tol and gross < -tol) or (
        expected_gross < -tol and gross > tol
    ):
        raise ValueError(
            f"{where} trades[{idx}].gross_pnl: sign contradicts {side_norm} "
            f"move {move!r} * quantity {trade['quantity']!r} "
            f"(expected ~{expected_gross!r}, got {gross!r})"
        )


def validate_trades(trades, context: str = ""):
    """Validate an adapter return value against the trades contract.

    Returns ``trades`` unchanged (same object) on success -- strict-raise,
    no coercion (see module docstring). ``[]`` is valid (legit no-trade
    success); ``None`` is not (legacy callers map ``None`` to the
    ``"No bars"`` error before this gate -- see DESIGN.md).

    Raises ``TypeError`` for wrong types (non-list top level, non-dict
    element, str/bool where a number belongs, non-str time/side/reason)
    and ``ValueError`` for missing required keys, non-finite numbers,
    empty/unparseable times, bad side vocabulary, unknown context,
    non-positive quantity/prices, non-finite or non-positive additive metrics,
    gross PnL sign contradiction with side/prices, exit-before-entry times,
    and duplicate trades (same entry/exit times, prices, quantity and PnL).
    """
    profile_name = profile_for_context(context)  # ValueError on bad context
    profile = _PROFILES[profile_name]
    where = _where(context or profile_name)

    if trades is None:
        raise TypeError(
            f"{where} trades is None: adapter contract is list[dict] "
            f"([] = no trades); None must be mapped by the caller "
            f"(legacy 'No bars' sentinel) before validation"
        )
    if not isinstance(trades, list):
        hint = ""
        if isinstance(trades, dict):
            hint = " (dict return would be iterated by keys / filtered to empty stats downstream)"
        raise TypeError(
            f"{where} trades: expected list[dict], got {type(trades).__name__}{hint}: {trades!r:.120}"
        )

    required_numeric = profile["required_numeric"]
    required_str = profile["required_str"]
    time_keys = profile["entry_keys"] + profile["exit_keys"]
    entry_key = profile["entry_keys"][0]
    exit_key = profile["exit_keys"][0]

    seen_trade_keys = set()
    for idx, trade in enumerate(trades):
        if not isinstance(trade, dict):
            raise TypeError(
                f"{where} trades[{idx}]: expected dict, "
                f"got {type(trade).__name__} {trade!r:.120}"
            )

        missing = [k for k in (*required_numeric, *required_str) if k not in trade]
        if missing:
            raise ValueError(
                f"{where} trades[{idx}]: missing required key(s) "
                f"{', '.join(missing)}"
            )

        for key in required_numeric:
            _check_number(trade[key], where, key, idx)
        if trade.get("quantity") == 0:
            raise ValueError(
                f"{where} trades[{idx}].quantity: zero quantity is not a trade"
            )
        if trade["quantity"] < 0:
            raise ValueError(
                f"{where} trades[{idx}].quantity: negative quantity is not a trade"
            )
        if trade["entry_price"] <= 0:
            raise ValueError(
                f"{where} trades[{idx}].entry_price: entry_price must be positive, "
                f"got {trade['entry_price']!r}"
            )
        if trade["exit_price"] <= 0:
            raise ValueError(
                f"{where} trades[{idx}].exit_price: exit_price must be positive, "
                f"got {trade['exit_price']!r}"
            )
        for key in required_str:
            _check_required_str(
                trade, key, where, idx, time_keys, profile["require_side_vocab"]
            )
        _check_pnl_sign_consistency(trade, where, idx)
        _check_optional_additive_metrics(trade, where, idx)

        entry_dt = _parse_time_value(trade[entry_key])
        exit_dt = _parse_time_value(trade[exit_key])
        try:
            exit_before_entry = exit_dt < entry_dt
        except TypeError:  # mixed tz-aware/naive producer strings
            exit_before_entry = exit_dt.replace(tzinfo=None) < entry_dt.replace(tzinfo=None)
        if exit_before_entry:
            raise ValueError(
                f"{where} trades[{idx}]: exit time {trade[exit_key]!r} "
                f"is before entry time {trade[entry_key]!r}"
            )
        dup_key = (
            trade[entry_key], trade[exit_key],
            trade["entry_price"], trade["exit_price"], trade["quantity"],
            trade.get("gross_pnl"), trade.get("net_pnl"),
        )
        if dup_key in seen_trade_keys:
            raise ValueError(
                f"{where} trades[{idx}]: duplicate trade (same entry/exit times, "
                f"prices, quantity and PnL as an earlier trade)"
            )
        seen_trade_keys.add(dup_key)

        # SHOULD fields: checked when present-and-not-None; sl/tp prices
        # legitimately emit None when no level was armed
        # (base.py:392-395, candle_engine.py:201-204).
        for key in ("gross_pnl_pct", "hold_duration_minutes", "hold_days"):
            _check_optional_number(trade, key, where, idx, none_allowed=False)
        for key in ("sl_price", "tp_price"):
            _check_optional_number(trade, key, where, idx, none_allowed=True)
        _check_optional_str(trade, "date", where, idx, time_keys=("date",))
        if profile_name == "week42":
            # Date-only profile: entry_date/exit_date are canonical and
            # entry_time/exit_time stay absent by design; side/date and the
            # pct fields are emitted, so validate them when present.
            _check_optional_str(trade, "entry_time", where, idx, time_keys=("entry_time",))
            _check_optional_str(trade, "exit_time", where, idx, time_keys=("exit_time",))
            _check_optional_str(trade, "side", where, idx, require_side_vocab=True)
            _check_optional_number(trade, "net_pnl_pct", where, idx, none_allowed=False)
            _check_optional_number(trade, "gross_pnl_pct", where, idx, none_allowed=False)

    return trades
