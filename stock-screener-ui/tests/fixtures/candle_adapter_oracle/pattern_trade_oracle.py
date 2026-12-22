# FROZEN ORACLE -- not production code.
# Pre-optimization copy of backtest/adapters/pattern_trade.py from HEAD
# d6bc740c5 (2026-12-22, branch perf/data-caching).
# Used only by tests/test_candle_adapter_differential.py. Never import from
# app code; do not edit to match new behaviour -- the point is that it stays
# the old implementation.
"""Pattern-based breakout backtest adapter.

Signals are detected on completed bars with the same chart-pattern detectors
the Patterns page uses.  Detection is strictly walk-forward: for a signal bar
``T`` the detector only receives candles up to and including bar ``T``'s
close.  Entries therefore fill at the **next bar's open** (``T+1``), which is
the honest implementation of "enter after the pattern confirmed" -- no
look-ahead is possible.  ``timeframe`` (default ``1D``) is forwarded to the
detectors so intraday frames get their intraday depth floors.

Execution model
---------------
* One position per symbol at a time; no pyramiding.
* Side comes from the pattern's catalog direction when ``side='auto'``, or
  from the explicit ``long`` / ``short`` override.
* Entry: next bar open after a new matching signal.  A persistent pattern
  does not re-arm every bar; it must stop matching and later match again
  before another entry can be scheduled.
* Exit (``exit_mode='hold'``): configurable ``holding_bars`` (1 = exit at
  the entry bar close; N = exit at the close of the Nth bar including the
  entry bar).  Optional ``stop_loss_pct`` / ``take_profit_pct`` are checked
  intrabar against each bar's high/low.  When both levels are touched on the
  same bar, the stop wins (conservative).  An open position at the end of
  the frame is closed at the final bar's close.
* Exit (``exit_mode='bracket'``): structural bracket from the signal's
  detector geometry -- stop at the hit ``stop`` when it sits on the correct
  side of the entry, else at the last matching-extreme pivot (W: B2 low,
  inverse W: T2 high).  The target is ``rr_target`` x risk.  Intrabar checks
  start on the entry bar and check the stop first when both are touched.
  A signal with no valid stop on the correct side is skipped.
* Costs use the shared ``build_trade_record`` builder so every trade has the
  canonical fields expected by the backtest aggregators and chart renderer.
"""

from __future__ import annotations

import copy
import json
import logging
import math
from datetime import date, datetime, time as dtime, timedelta
from typing import Any, Dict, List, Optional

from backtest.adapters import register_adapter
from backtest.candle_engine import CandleData, build_trade_record

logger = logging.getLogger(__name__)

__all__ = [
    "DEFAULT_PATTERN_PARAMS",
    "MIN_PATTERN_HISTORY_BARS",
    "PatternTradeCandleAdapter",
    "candles_to_frame",
    "detect_local_wm_signal",
    "detect_pattern_signal",
    "resolve_combo_side",
    "resolve_pattern_rules",
    "resolve_pattern_side",
    "simulate_pattern_trades",
]

DAILY_TIMEFRAME = "1D"
VALID_TIMEFRAMES = ("1D", "60m", "30m", "15m", "5m")
VALID_EXIT_MODES = ("hold", "bracket")
DEFAULT_RR_TARGET = 2.0
MIN_RR_TARGET = 0.5
MAX_RR_TARGET = 5.0
MIN_PATTERN_HISTORY_BARS = 60
MAX_PATTERN_RULES = 20
_ENTRY_TIME = dtime(9, 15)
_EXIT_TIME = dtime(15, 30)

DEFAULT_PATTERN_PARAMS: Dict[str, Any] = {
    "pattern_id": "bear_flag",
    "match_mode": "any",
    "side": "auto",
    "signal_status": "confirmed",
    "timeframe": DAILY_TIMEFRAME,
    "exit_mode": "hold",
    "rr_target": DEFAULT_RR_TARGET,
    "holding_bars": 1,
    "stop_loss_pct": 0.0,
    "take_profit_pct": 0.0,
    "trade_size": 100,
}

_VALID_SIDES = ("auto", "long", "short")
_VALID_MATCH_MODES = ("any", "all")
_VALID_STATUS_FILTERS = ("confirmed", "forming", "any")


def _ist_tz():
    try:
        import config

        return config.IST
    except Exception:  # pragma: no cover - config always present in app/tests
        from zoneinfo import ZoneInfo

        return ZoneInfo("Asia/Kolkata")


def _now_ist_date() -> date:
    return datetime.now(_ist_tz()).date()


def _session_dates(index) -> List[date]:
    """IST calendar session date for each row in a candle index.

    Naive indexes are treated as UTC, matching detectors' ``fmt_date`` /
    chart-patterns candle normalization.  Daily NSE candles are stamped
    18:30Z (IST midnight) so conversion lands on the intended session date.
    """
    import pandas as pd

    idx = pd.DatetimeIndex(index)
    if idx.tz is None:
        idx = idx.tz_localize("UTC")
    else:
        idx = idx.tz_convert("UTC")
    idx_ist = idx.tz_convert(_ist_tz())
    return [ts.date() for ts in idx_ist]


def _session_dt(day: date, clock: dtime) -> datetime:
    return datetime.combine(day, clock, tzinfo=_ist_tz())


def _bar_datetime(index, i: int) -> datetime:
    """IST timestamp of bar ``i`` -- intraday bars keep their real clock time."""
    import pandas as pd

    ts = pd.Timestamp(index[i])
    if ts.tz is None:
        ts = ts.tz_localize("UTC")
    return ts.tz_convert(_ist_tz()).to_pydatetime()


def _blank_to_none(value: Any) -> Optional[str]:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _hit_value(hit: Any, key: str, default: Any = None) -> Any:
    if isinstance(hit, dict):
        return hit.get(key, default)
    return getattr(hit, key, default)


def _hit_instance_key(hit: Any) -> Optional[tuple]:
    """Identity of one local W/M instance, or ``None`` for other patterns.

    Local records carry ``(variant, b1, p, b2, conf_idx)``; a cached trigger
    must only be reused while that identity is unchanged.
    """
    if isinstance(hit, dict):
        key = hit.get("_instance_key")
        if isinstance(key, tuple):
            return key
    return None


def _parse_status(raw: Any, default: str) -> str:
    status = str(default if raw in (None, "") else raw).strip().lower()
    if status not in _VALID_STATUS_FILTERS:
        raise ValueError(f"signal_status must be one of {list(_VALID_STATUS_FILTERS)}")
    return status


def _parse_confidence(raw: Any, default: float = 0.0) -> float:
    if isinstance(raw, bool):
        raise ValueError("min_confidence must be a number between 0 and 100")
    try:
        value = float(default if raw in (None, "") else raw)
    except (TypeError, ValueError):
        raise ValueError("min_confidence must be a number between 0 and 100") from None
    if not math.isfinite(value) or value < 0 or value > 100:
        raise ValueError("min_confidence must be a number between 0 and 100")
    return value


def _normalize_rule(raw: Any, *, default_status: str = "confirmed") -> Dict[str, Any]:
    if not isinstance(raw, dict):
        raise ValueError("pattern rule must be an object")
    pattern_id = str(raw.get("pattern_id") or "").strip()
    if not pattern_id:
        raise ValueError("pattern_id is required")
    status = _parse_status(raw.get("status"), default_status)
    min_confidence = _parse_confidence(raw.get("min_confidence"), 0.0)
    return {
        "pattern_id": pattern_id,
        "status": status,
        "min_confidence": min_confidence,
    }


def resolve_pattern_rules(params: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Resolve the flat legacy single-pattern params OR structured combo rules.

    Accepted shapes:
    * ``pattern_rules`` (list or JSON string of ``{pattern_id, status,
      min_confidence}``) — written by the Pattern Strategy Builder.
    * Legacy ``pattern_id`` (single id, or comma-separated ids) + global
      ``signal_status`` — old saved URLs/history and direct API callers keep
      working unchanged.
    """
    raw = params if isinstance(params, dict) else {}
    rules: List[Dict[str, Any]] = []
    raw_rules = raw.get("pattern_rules")
    if raw_rules not in (None, ""):
        parsed = raw_rules
        if isinstance(parsed, str):
            try:
                parsed = json.loads(parsed)
            except (TypeError, ValueError):
                raise ValueError("pattern_rules must be valid JSON") from None
        if not isinstance(parsed, list):
            raise ValueError("pattern_rules must be a list")
        default_status = str(
            raw.get("signal_status", DEFAULT_PATTERN_PARAMS["signal_status"])
            or DEFAULT_PATTERN_PARAMS["signal_status"]
        ).strip().lower()
        if default_status not in _VALID_STATUS_FILTERS:
            raise ValueError(f"signal_status must be one of {list(_VALID_STATUS_FILTERS)}")
        for item in parsed:
            rules.append(_normalize_rule(item, default_status=default_status))
    else:
        raw_pid = raw.get("pattern_id", DEFAULT_PATTERN_PARAMS["pattern_id"])
        if isinstance(raw_pid, (list, tuple)):
            ids = [str(value).strip() for value in raw_pid]
        elif isinstance(raw_pid, str):
            ids = [part.strip() for part in raw_pid.split(",")]
        elif raw_pid is None:
            ids = []
        else:
            ids = [str(raw_pid).strip()]
        ids = [pid for pid in ids if pid]
        if not ids:
            raise ValueError("pattern_id is required")
        status = _parse_status(
            raw.get("signal_status"), DEFAULT_PATTERN_PARAMS["signal_status"]
        )
        min_conf = _parse_confidence(raw.get("min_confidence"), 0.0)
        for pid in ids:
            rules.append({"pattern_id": pid, "status": status, "min_confidence": min_conf})

    if not rules:
        raise ValueError("at least one pattern is required")
    if len(rules) > MAX_PATTERN_RULES:
        raise ValueError(f"too many patterns in combo (max {MAX_PATTERN_RULES})")
    seen: set = set()
    for rule in rules:
        pid = rule["pattern_id"]
        if pid in seen:
            raise ValueError(f"duplicate pattern in combo: {pid}")
        seen.add(pid)
    return rules


def _resolve_params(params: Dict[str, Any]) -> Dict[str, Any]:
    raw = dict(DEFAULT_PATTERN_PARAMS)
    if isinstance(params, dict):
        raw.update({k: v for k, v in params.items() if v is not None})
    rules = resolve_pattern_rules(raw)
    match_mode = str(raw.get("match_mode", "any") or "any").strip().lower()
    if match_mode not in _VALID_MATCH_MODES:
        raise ValueError(f"match_mode must be one of {list(_VALID_MATCH_MODES)}")
    side = str(raw.get("side", "auto") or "auto").strip().lower()
    if side not in _VALID_SIDES:
        raise ValueError(f"side must be one of {list(_VALID_SIDES)}")
    timeframe = str(raw.get("timeframe", DAILY_TIMEFRAME) or DAILY_TIMEFRAME).strip()
    timeframe = (
        DAILY_TIMEFRAME if timeframe.lower() == DAILY_TIMEFRAME.lower() else timeframe.lower()
    )
    if timeframe not in VALID_TIMEFRAMES:
        raise ValueError(f"timeframe must be one of {list(VALID_TIMEFRAMES)}")
    exit_mode = str(raw.get("exit_mode", "hold") or "hold").strip().lower()
    if exit_mode not in VALID_EXIT_MODES:
        raise ValueError(f"exit_mode must be one of {list(VALID_EXIT_MODES)}")
    raw_rr = raw.get("rr_target", DEFAULT_RR_TARGET)
    if isinstance(raw_rr, bool):
        raise ValueError(
            f"rr_target must be a number between {MIN_RR_TARGET} and {MAX_RR_TARGET}"
        )
    try:
        rr_target = float(raw_rr)
    except (TypeError, ValueError):
        raise ValueError(
            f"rr_target must be a number between {MIN_RR_TARGET} and {MAX_RR_TARGET}"
        ) from None
    if not math.isfinite(rr_target) or not (MIN_RR_TARGET <= rr_target <= MAX_RR_TARGET):
        raise ValueError(
            f"rr_target must be a number between {MIN_RR_TARGET} and {MAX_RR_TARGET}"
        )
    try:
        holding_bars = int(float(raw.get("holding_bars", 1)))
    except (TypeError, ValueError):
        raise ValueError("holding_bars must be a positive integer") from None
    if holding_bars < 1:
        raise ValueError("holding_bars must be >= 1")
    try:
        sl_pct = float(raw.get("stop_loss_pct", 0.0) or 0.0)
        tp_pct = float(raw.get("take_profit_pct", 0.0) or 0.0)
        trade_size = int(float(raw.get("trade_size", 100)))
    except (TypeError, ValueError):
        raise ValueError("stop/target/trade_size must be numeric") from None
    if not math.isfinite(sl_pct) or sl_pct < 0:
        raise ValueError("stop_loss_pct must be >= 0")
    if not math.isfinite(tp_pct) or tp_pct < 0:
        raise ValueError("take_profit_pct must be >= 0")
    if trade_size < 1:
        raise ValueError("trade_size must be a positive integer")
    return {
        "rules": rules,
        "match_mode": match_mode,
        "pattern_id": rules[0]["pattern_id"],
        "side": side,
        "timeframe": timeframe,
        "exit_mode": exit_mode,
        "rr_target": rr_target,
        "holding_bars": holding_bars,
        "stop_loss_pct": sl_pct,
        "take_profit_pct": tp_pct,
        "trade_size": trade_size,
    }


def _catalog_direction(pattern_id: str) -> str:
    from chart_patterns.detectors.common import PATTERN_CATALOG

    entry = PATTERN_CATALOG.get(str(pattern_id))
    if entry is None:
        raise ValueError(f"Unknown pattern: {pattern_id}")
    return str(entry[2]).strip().lower()


def resolve_pattern_side(pattern_id: str, side: str = "auto") -> str:
    """Resolve ``side`` to ``LONG``/``SHORT`` using the pattern catalog."""
    token = str(side or "auto").strip().lower()
    if token == "long":
        return "LONG"
    if token == "short":
        return "SHORT"
    if token != "auto":
        raise ValueError(f"side must be one of {list(_VALID_SIDES)}")
    direction = _catalog_direction(pattern_id)
    if direction == "bullish":
        return "LONG"
    if direction == "bearish":
        return "SHORT"
    raise ValueError(
        f"Pattern {pattern_id!r} has no fixed direction; choose side 'long' or 'short'"
    )


def resolve_combo_side(rules: List[Dict[str, Any]], side: str = "auto") -> str:
    """Resolve auto side from all rules' catalog directions.

    Explicit ``long``/``short`` always wins.  Auto requires unanimous direction
    across the combo so a mixed-direction OR/AND strategy can never silently
    trade only one side; the builder asks the user to choose explicitly.
    """
    token = str(side or "auto").strip().lower()
    if token == "long":
        return "LONG"
    if token == "short":
        return "SHORT"
    if token != "auto":
        raise ValueError(f"side must be one of {list(_VALID_SIDES)}")
    pattern_ids = [
        str(rule["pattern_id"] if isinstance(rule, dict) else rule) for rule in rules
    ]
    directions = {_catalog_direction(pid) for pid in pattern_ids}
    if directions == {"bullish"}:
        return "LONG"
    if directions == {"bearish"}:
        return "SHORT"
    raise ValueError(
        "Selected patterns have mixed or no fixed direction; choose side 'long' or 'short'"
    )


def _status_matches(status: Any, wanted: str) -> bool:
    token = str(status or "").strip().lower()
    if wanted == "confirmed":
        return token == "confirmed"
    if wanted == "forming":
        return token in {"forming", "marginal"}
    # "any": anything the detector produced except an invalidated/failed setup.
    return token != "failed"


def _detector_for(pattern_id: str):
    """Return the registered detector callable for ``pattern_id`` (test seam)."""
    from chart_patterns.detectors.common import DETECTORS

    for pid, fn in DETECTORS:
        if pid == pattern_id:
            return fn
    return None


def _finite_number(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _json_safe_text(value: Any) -> Optional[str]:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _serialize_pattern_trendlines(raw: Any) -> List[List[Dict[str, Any]]]:
    if not isinstance(raw, (list, tuple)):
        return []
    lines: List[List[Dict[str, Any]]] = []
    for line in raw:
        if not isinstance(line, (list, tuple)):
            continue
        points: List[Dict[str, Any]] = []
        for point in line:
            if not isinstance(point, dict):
                continue
            stamp = point.get("t")
            price = _finite_number(point.get("price"))
            if stamp is None or price is None:
                continue
            points.append({"t": str(stamp), "price": price})
        if len(points) >= 2:
            lines.append(points)
    return lines


def _serialize_pattern_pivots(raw: Any) -> List[Dict[str, Any]]:
    if not isinstance(raw, (list, tuple)):
        return []
    pivots: List[Dict[str, Any]] = []
    for point in raw:
        if not isinstance(point, dict):
            continue
        stamp = point.get("t")
        price = _finite_number(point.get("price"))
        if stamp is None or price is None:
            continue
        item: Dict[str, Any] = {"t": str(stamp), "price": price}
        kind = point.get("kind")
        if kind in ("high", "low"):
            item["kind"] = kind
        pivots.append(item)
    return pivots


def _hit_breakout_direction(hit: Any, side: str) -> str:
    direction = str(_hit_value(hit, "direction", "") or "").strip().lower()
    if direction in ("bullish", "bearish"):
        return direction
    return "bearish" if str(side or "").upper() == "SHORT" else "bullish"


def _close_confirms_breakout(close_price: float, level: Any, direction: str) -> bool:
    numeric_level = _finite_number(level)
    numeric_close = _finite_number(close_price)
    if numeric_level is None or numeric_close is None or numeric_level <= 0:
        return False
    if direction == "bearish":
        return numeric_close < numeric_level
    return numeric_close > numeric_level


def _hit_as_confirmed_dict(hit: Any, fallback_pattern_id: str) -> Dict[str, Any]:
    """Snapshot an active (forming) digit as a confirmed breakout trigger.

    Some detectors (notably flags/pennants whose formation window ends on the
    latest bar) can only report ``forming``. When the close later clears the
    locked breakout level we synthesise the confirmed trigger from that saved
    setup so the trade still carries the real pattern geometry.
    """
    keys = (
        "pattern_id", "pattern_name", "family", "direction", "status", "quality",
        "confidence", "start_date", "end_date", "start_price", "end_price",
        "breakout_level", "target", "stop", "rr", "bars_ago", "volume_confirmed",
        "trendlines", "notes", "pivots", "base_days", "range_pct", "range_pos",
    )
    out: Dict[str, Any] = {}
    for key in keys:
        value = _hit_value(hit, key, None)
        if value is not None:
            out[key] = value
    pattern_id = str(out.get("pattern_id") or fallback_pattern_id)
    out["pattern_id"] = pattern_id
    out["pattern_name"] = str(out.get("pattern_name") or pattern_id)
    out["status"] = "confirmed"
    return out


def _serialize_pattern_geometry(hit: Any, fallback_pattern_id: str) -> Optional[Dict[str, Any]]:
    """Plain-JSON pattern geometry captured at detection time.

    The chart renderer draws these boundary trendlines / pivots on the
    backtest chart, mirroring the Patterns page chart. Only values that are
    actually present on the detector hit are emitted.
    """
    if hit is None:
        return None
    pattern_id = _json_safe_text(_hit_value(hit, "pattern_id")) or _json_safe_text(fallback_pattern_id)
    if not pattern_id:
        return None
    geometry: Dict[str, Any] = {
        "pattern_id": pattern_id,
        "pattern_name": _json_safe_text(_hit_value(hit, "pattern_name")) or pattern_id,
        "trendlines": _serialize_pattern_trendlines(_hit_value(hit, "trendlines", [])),
        "pivots": _serialize_pattern_pivots(_hit_value(hit, "pivots", [])),
    }
    for key in (
        "direction", "status", "quality", "start_date", "end_date", "notes",
    ):
        text = _json_safe_text(_hit_value(hit, key))
        if text is not None:
            geometry[key] = text
    for key in (
        "confidence", "start_price", "end_price", "breakout_level",
        "target", "stop", "rr",
    ):
        number = _finite_number(_hit_value(hit, key))
        if number is not None:
            geometry[key] = number
    return geometry


def detect_pattern_signal(
    norm_df,
    pattern_id: str,
    *,
    status_filter: str = "confirmed",
    symbol: str = "",
    ctx: Optional[dict] = None,
):
    """Run one detector on ``norm_df`` and return the highest-confidence match.

    ``norm_df`` must already be normalized OHLCV (the detector contract).  The
    return value is the raw ``PatternHit`` or dict from the detector, or
    ``None``.  Kept as a tiny seam so unit tests can monkeypatch either
    ``_detector_for`` or this function cleanly.
    """
    detector = _detector_for(pattern_id)
    if detector is None:
        raise ValueError(f"Unknown pattern: {pattern_id}")
    call_ctx = dict(ctx) if isinstance(ctx, dict) else {}
    call_ctx.setdefault("symbol", symbol)
    call_ctx.setdefault("timeframe", DAILY_TIMEFRAME)
    call_ctx.setdefault("min_bars", MIN_PATTERN_HISTORY_BARS)
    produced = detector(norm_df, call_ctx) or []
    best = None
    best_confidence = -math.inf
    for hit in produced:
        if hit is None:
            continue
        if not _status_matches(_hit_value(hit, "status", ""), status_filter):
            continue
        try:
            confidence = float(_hit_value(hit, "confidence", 0.0) or 0.0)
        except (TypeError, ValueError):
            confidence = 0.0
        if best is None or confidence > best_confidence:
            best = hit
            best_confidence = confidence
    return best


_LOCAL_WM_PATTERN_IDS = ("w_pattern", "inverse_w")
_LOCAL_WM_VARIANTS = {"w_pattern": "w", "inverse_w": "inverse w"}


def _variant_token(value: Any) -> str:
    text = str(value or "").strip().lower().replace("_", " ").replace("-", " ")
    return "inverse w" if text == "iw" else text


def _local_wm_hits(norm_df, timeframe: str) -> Optional[Dict[int, List[Dict[str, Any]]]]:
    """Run the shared local W/M scanner once and group records by conf bar.

    ``None`` means the scan failed: the caller keeps the strict detector path
    rather than losing W/M detection entirely.  Only chartable records are
    kept (``chart_gate_pass`` True, or absent for raw scanner records).
    """
    from chart_patterns import local_wm

    try:
        records = local_wm.scan_local_wm(
            norm_df,
            timeframe,
            min_span=4,
            include_gates=True,
            neckline_tol="auto",
            conf_delay_grace=2,
            outer_pct_max=0.35,
        )
    except Exception as exc:  # a scanner failure must never kill the run
        logger.warning(
            "local W/M scan failed (%s); falling back to strict detection", exc
        )
        return None
    hits: Dict[int, List[Dict[str, Any]]] = {}
    for record in records or []:
        if not isinstance(record, dict):
            continue
        gate = record.get("chart_gate_pass")
        if gate is not None and not gate:
            continue
        try:
            idx = int(record.get("conf_idx", record.get("conf")))
        except (TypeError, ValueError):
            continue
        hits.setdefault(idx, []).append(record)
    return hits


def detect_local_wm_signal(
    record: Any,
    pattern_id: str,
    *,
    symbol: str = "",
    ctx: Optional[dict] = None,
) -> Optional[Dict[str, Any]]:
    """Normalize one local W/M scan record to the detector hit shape.

    The shared scanner emits enriched records (``variant``, ``conf_idx``,
    ``neck``, ``b2_price``, ``conf_close``, quality fields); the simulation
    loop expects detector-style hits.  Returns ``None`` when the record is
    not a dict or belongs to the other variant.
    """
    if not isinstance(record, dict):
        return None
    expected = _LOCAL_WM_VARIANTS.get(pattern_id)
    if expected is None or _variant_token(record.get("variant")) != expected:
        return None
    is_w = pattern_id == "w_pattern"
    b1_price = _finite_number(record.get("b1_price"))
    p_price = _finite_number(record.get("p_price"))
    b2_price = _finite_number(record.get("b2_price"))
    conf_close = _finite_number(record.get("conf_close"))
    quality = _finite_number(record.get("quality_score"))
    neck = _finite_number(record.get("neck"))
    hit: Dict[str, Any] = {
        "pattern_id": pattern_id,
        "pattern_name": "W Pattern" if is_w else "Inverse W",
        "direction": "bullish" if is_w else "bearish",
        "status": "confirmed",
        "confidence": 0.0 if quality is None else quality,
        "breakout_level": neck,
        "stop": b2_price,
        "start_date": record.get("L_time"),
        "end_date": record.get("conf_time"),
        # Identity of this exact pattern instance, used by the simulation
        # loop so a cached trigger is never reused for a later instance.
        "_instance_key": (
            expected,
            record.get("b1_time"),
            record.get("p_time"),
            record.get("b2_time"),
            record.get("conf_idx", record.get("conf")),
        ),
    }
    # Target: the scanner already stores the side-correct value; only derive
    # it when absent.  Risk is always measured as a positive distance so an
    # Inverse-W target sits *below* the breakdown, never above it.
    target = _finite_number(record.get("target"))
    if target is None and conf_close is not None and b2_price is not None:
        target = conf_close + (1.0 if is_w else -1.0) * 2 * abs(conf_close - b2_price)
    if target is not None:
        hit["target"] = target
    # L/B1/P/B2/R pivots -- both extremes so the chart can draw the full
    # structure instead of only the three inner points.
    pivots: List[Dict[str, Any]] = []
    for time_key, price_key, kind in (
        ("L_time", "L_price", "high" if is_w else "low"),
        ("b1_time", "b1_price", "low" if is_w else "high"),
        ("p_time", "p_price", "high" if is_w else "low"),
        ("b2_time", "b2_price", "low" if is_w else "high"),
        ("R_time", "R_price", "high" if is_w else "low"),
    ):
        stamp = record.get(time_key)
        price = _finite_number(record.get(price_key))
        if stamp is None or price is None:
            continue
        pivots.append({"t": str(stamp), "price": price, "kind": kind})
    hit["pivots"] = pivots
    # Neckline through the stored neck level (flat) plus the bottom/top
    # boundary through the paired pivots (B1/B2 for W, T1/T2 for Inverse W).
    # The drawn neckline must be the same level the breakout check uses.
    trendlines: List[List[Dict[str, Any]]] = []
    b1_time, b2_time = record.get("b1_time"), record.get("b2_time")
    if b1_time is not None and b2_time is not None:
        if neck is not None:
            trendlines.append(
                [
                    {"t": str(b1_time), "price": neck},
                    {"t": str(b2_time), "price": neck},
                ]
            )
        if b1_price is not None and b2_price is not None:
            trendlines.append(
                [
                    {"t": str(b1_time), "price": b1_price},
                    {"t": str(b2_time), "price": b2_price},
                ]
            )
    hit["trendlines"] = trendlines
    hit["notes"] = (
        f"local {record.get('variant') or ('W' if is_w else 'Inverse W')}; "
        f"span {record.get('span_bars')} bars; "
        f"quality {record.get('quality_score')} ({record.get('quality_grade')})"
    )
    return hit


def _best_local_hit(
    records: Optional[List[Dict[str, Any]]],
    pattern_id: str,
    *,
    symbol: str,
    ctx: Optional[dict],
) -> Optional[Dict[str, Any]]:
    best = None
    best_confidence = -math.inf
    for record in records or []:
        hit = detect_local_wm_signal(record, pattern_id, symbol=symbol, ctx=ctx)
        if hit is None:
            continue
        confidence = float(hit.get("confidence") or 0.0)
        if best is None or confidence > best_confidence:
            best = hit
            best_confidence = confidence
    return best


def _arm_levels(entry_price: float, side: str, sl_pct: float, tp_pct: float) -> tuple:
    sl_price = None
    tp_price = None
    if sl_pct > 0:
        sl_price = entry_price * (1 + sl_pct / 100.0) if side == "SHORT" else entry_price * (1 - sl_pct / 100.0)
    if tp_pct > 0:
        tp_price = entry_price * (1 - tp_pct / 100.0) if side == "SHORT" else entry_price * (1 + tp_pct / 100.0)
    return sl_price, tp_price


def _structural_stop(entry_price: float, side: str, signal: Dict[str, Any]) -> Optional[float]:
    """Stop for the structural bracket, or ``None`` when no honest one exists.

    The detector's ``stop`` wins when it is finite and on the correct side of
    the entry.  Otherwise the last matching-extreme pivot is used (W: B2 low
    for a long, inverse W: T2 high for a short).  ``None`` means the caller
    must skip the entry -- never substitute a fabricated level.
    """
    hit_stop = _finite_number(signal.get("stop"))
    if hit_stop is not None and (
        (side == "LONG" and hit_stop < entry_price)
        or (side == "SHORT" and hit_stop > entry_price)
    ):
        return hit_stop
    kind = "low" if side == "LONG" else "high"
    pivot_price = None
    for point in signal.get("pivots") or []:
        if isinstance(point, dict) and point.get("kind") == kind:
            price = _finite_number(point.get("price"))
            if price is not None:
                pivot_price = price
    if pivot_price is None:
        return None
    if side == "LONG" and pivot_price < entry_price:
        return pivot_price
    if side == "SHORT" and pivot_price > entry_price:
        return pivot_price
    return None


def _bracket_levels(
    entry_price: float, side: str, stop_price: float, rr_target: float
) -> tuple:
    """``(target_price, risk_points)`` for a structural stop."""
    risk = abs(entry_price - stop_price)
    if risk <= 0:
        return None, None
    if side == "SHORT":
        return entry_price - rr_target * risk, risk
    return entry_price + rr_target * risk, risk


def _level_exit(
    *,
    side: str,
    sl_price: Optional[float],
    tp_price: Optional[float],
    open_price: float,
    high: float,
    low: float,
) -> tuple:
    """Gap-aware ``(reason, exit_price)`` for stop/target levels.

    A bar that opens beyond a level fills at the open -- the first traded
    price of the bar -- instead of the level the bar gapped through.  Stops
    are checked before targets on the same bar (conservative).
    """
    if side == "LONG":
        if sl_price is not None:
            if open_price <= sl_price:
                return "SL", open_price
            if low <= sl_price:
                return "SL", sl_price
        if tp_price is not None:
            if open_price >= tp_price:
                return "TP", open_price
            if high >= tp_price:
                return "TP", tp_price
    else:
        if sl_price is not None:
            if open_price >= sl_price:
                return "SL", open_price
            if high >= sl_price:
                return "SL", sl_price
        if tp_price is not None:
            if open_price <= tp_price:
                return "TP", open_price
            if low <= tp_price:
                return "TP", tp_price
    return None, None


def _bracket_exit_reason(
    *,
    side: str,
    sl_price: Optional[float],
    tp_price: Optional[float],
    open_price: float,
    high: float,
    low: float,
    bars_held: int,
    holding_bars: int,
    is_last_bar: bool,
) -> tuple:
    """Bracket ``(reason, exit_price)``; stop first when both levels touch."""
    reason, price = _level_exit(
        side=side,
        sl_price=sl_price,
        tp_price=tp_price,
        open_price=open_price,
        high=high,
        low=low,
    )
    if reason is not None:
        return reason, price
    if bars_held >= holding_bars:
        return "MAX_HOLDING", None
    if is_last_bar:
        return "EOD", None
    return None, None


def _position_exit_reason(
    *,
    side: str,
    sl_price: Optional[float],
    tp_price: Optional[float],
    open_price: float,
    high: float,
    low: float,
    bars_held: int,
    holding_bars: int,
    is_last_bar: bool,
) -> tuple:
    """Return ``(reason, exit_price)`` or ``(None, None)`` to keep holding.

    Stop/target levels are gap-aware and checked conservatively with SL first
    when both are touched on the same bar.  Time exits fill at that bar's
    close.
    """
    reason, price = _level_exit(
        side=side,
        sl_price=sl_price,
        tp_price=tp_price,
        open_price=open_price,
        high=high,
        low=low,
    )
    if reason is not None:
        return reason, price
    if bars_held >= holding_bars:
        return ("EOD" if holding_bars == 1 else "MAX_HOLDING"), None
    if is_last_bar:
        return "EOD", None
    return None, None


def simulate_pattern_trades(
    df,
    params: dict,
    symbol: str,
    *,
    days: Optional[int] = None,
    today: Optional[date] = None,
) -> List[Dict[str, Any]]:
    """Run the pattern backtest for one symbol over ``df`` (OHLCV, daily by default).

    ``days`` optionally limits **entries** to the trailing calendar window
    (``today - days`` .. today) while still using the full frame for detector
    warm-up and to know whether a pattern was already confirmed the prior day.
    When ``days`` is None all available bars are tradeable (used by the
    walk-forward adapter, which supplies its own sliced frames).
    """
    cfg = _resolve_params(params)
    rules = cfg["rules"]
    match_mode = cfg["match_mode"]
    symbol_u = str(symbol or "").strip().upper()

    from chart_patterns.features import normalize_ohlcv

    norm = normalize_ohlcv(df)
    if norm is None or len(norm) == 0:
        return []
    n = len(norm)
    if n < MIN_PATTERN_HISTORY_BARS:
        return []

    session_dates = _session_dates(norm.index)
    cutoff_date: Optional[date] = None
    first_eligible_idx = 0
    if days is not None:
        try:
            days_i = int(days)
        except (TypeError, ValueError):
            raise ValueError("days must be a positive integer") from None
        if days_i < 1:
            raise ValueError("days must be >= 1")
        base_today = today or _now_ist_date()
        cutoff_date = base_today - timedelta(days=days_i)
        first_eligible_idx = n
        for idx, day in enumerate(session_dates):
            if day >= cutoff_date:
                first_eligible_idx = idx
                break
        if first_eligible_idx >= n:
            return []

    side = resolve_combo_side(rules, cfg["side"])
    timeframe = cfg["timeframe"]
    exit_mode = cfg["exit_mode"]
    rr_target = cfg["rr_target"]
    holding_bars = cfg["holding_bars"]
    sl_pct = cfg["stop_loss_pct"]
    tp_pct = cfg["take_profit_pct"]
    trade_size = cfg["trade_size"]

    # A signal on the bar before the first eligible entry can still enter in
    # the window; look one further bar back so an already-confirmed pattern is
    # not mistaken for a fresh signal at the boundary.
    earliest_signal_idx = first_eligible_idx - 1
    start_detect = max(MIN_PATTERN_HISTORY_BARS - 1, earliest_signal_idx - 1)
    if start_detect >= n:
        return []

    try:
        from chart_patterns.detectors.common import PATTERN_MIN_BARS

        min_bars = max(
            int(PATTERN_MIN_BARS.get(rule["pattern_id"], MIN_PATTERN_HISTORY_BARS) or 0)
            for rule in rules
        )
    except Exception:
        min_bars = 0
    start_detect = max(start_detect, min_bars - 1, 0)

    # One local W/M scan per run (never per bar).  ``None`` means it failed
    # and W/M rules keep the strict detector path.
    local_hits: Optional[Dict[int, List[Dict[str, Any]]]] = None
    if any(rule["pattern_id"] in _LOCAL_WM_PATTERN_IDS for rule in rules):
        local_hits = _local_wm_hits(norm, timeframe)

    def _confidence_of(hit: Any) -> float:
        try:
            return float(_hit_value(hit, "confidence", 0.0) or 0.0)
        except (TypeError, ValueError):
            return 0.0

    opens = norm["open"].to_numpy(dtype=float)
    highs = norm["high"].to_numpy(dtype=float)
    lows = norm["low"].to_numpy(dtype=float)
    closes = norm["close"].to_numpy(dtype=float)

    signals: Dict[int, Dict[str, Any]] = {}
    prev_match = False
    rule_states: List[Dict[str, Any]] = [
        {"setup": None, "triggered": False, "active_hit": None, "active_key": None}
        for _ in rules
    ]
    for i in range(start_detect, n):
        sub = norm.iloc[: i + 1]
        ctx = {
            "symbol": symbol_u,
            "timeframe": timeframe,
            "min_bars": MIN_PATTERN_HISTORY_BARS,
        }
        matched_hits: List[tuple] = []
        for rule_index, rule in enumerate(rules):
            rule_status = str(rule.get("status") or DEFAULT_PATTERN_PARAMS["signal_status"]).strip().lower()
            confirmed_only = rule_status == "confirmed"
            # Confirmed-only rules need to see forming setups too: we lock the
            # boundary on first formation and wait for a completed close beyond
            # it instead of entering before the breakout.
            fetch_filter = "any" if confirmed_only else rule_status
            if rule["pattern_id"] in _LOCAL_WM_PATTERN_IDS and local_hits is not None:
                # Local W/M records are keyed by confirmation bar: only a hit
                # whose conf_idx is exactly this bar may arm an entry.
                hit = _best_local_hit(
                    local_hits.get(i),
                    rule["pattern_id"],
                    symbol=symbol_u,
                    ctx=ctx,
                )
            else:
                hit = detect_pattern_signal(
                    sub,
                    rule["pattern_id"],
                    status_filter=fetch_filter,
                    symbol=symbol_u,
                    ctx=ctx,
                )
            if hit is not None and _confidence_of(hit) < float(rule.get("min_confidence", 0.0) or 0.0):
                hit = None

            if not confirmed_only:
                matched_hits.append((rule, hit))
                continue

            state = rule_states[rule_index]
            if hit is None:
                state["setup"] = None
                state["triggered"] = False
                state["active_hit"] = None
                state["active_key"] = None
                matched_hits.append((rule, None))
                continue

            status_token = str(_hit_value(hit, "status", "") or "").strip().lower()
            if status_token not in ("forming", "marginal", "confirmed"):
                state["setup"] = None
                state["triggered"] = False
                state["active_hit"] = None
                state["active_key"] = None
                matched_hits.append((rule, None))
                continue

            if state["triggered"]:
                # Already confirmed and still active: keep the combo matched so
                # a persistent setup cannot re-fire until it resets -- unless
                # this is a different instance of the same pattern, in which
                # case the cached trigger (and its geometry) must not leak.
                current_key = _hit_instance_key(hit)
                active_key = state.get("active_key")
                if (
                    current_key is not None
                    and active_key is not None
                    and current_key != active_key
                ):
                    state["setup"] = None
                    state["triggered"] = False
                    state["active_hit"] = None
                    state["active_key"] = None
                else:
                    matched_hits.append((rule, state["active_hit"]))
                    continue

            winner_hit = None
            winner_key = None
            if status_token == "confirmed":
                direction = _hit_breakout_direction(hit, side)
                level = _hit_value(hit, "breakout_level", None)
                if _close_confirms_breakout(float(closes[i]), level, direction):
                    winner_hit = hit
                    winner_key = _hit_instance_key(hit)
            else:
                if state["setup"] is None:
                    state["setup"] = {
                        "hit": hit,
                        "breakout": _hit_value(hit, "breakout_level", None),
                        "direction": _hit_breakout_direction(hit, side),
                    }
                # Locked setup: wait for a completed close beyond the boundary
                # captured when the pattern first became active.
                setup = state["setup"]
                if _close_confirms_breakout(
                    float(closes[i]), setup.get("breakout"), setup.get("direction", "bearish")
                ):
                    winner_hit = _hit_as_confirmed_dict(setup.get("hit"), rule["pattern_id"])
                    winner_key = _hit_instance_key(setup.get("hit"))
            if winner_hit is not None:
                state["triggered"] = True
                state["active_hit"] = winner_hit
                state["active_key"] = winner_key
                matched_hits.append((rule, winner_hit))
            else:
                matched_hits.append((rule, None))

        combo_matched = (
            any(hit is not None for _rule, hit in matched_hits)
            if match_mode == "any"
            else all(hit is not None for _rule, hit in matched_hits)
        )
        if combo_matched and not prev_match:
            winners = [(rule, hit) for rule, hit in matched_hits if hit is not None]
            best_rule, best_hit = max(winners, key=lambda item: _confidence_of(item[1]))
            matched_patterns = [
                str(_hit_value(hit, "pattern_id", rule["pattern_id"]))
                for rule, hit in winners
            ]
            matched_names = [
                str(_hit_value(hit, "pattern_name", rule["pattern_id"]))
                for rule, hit in winners
            ]
            geometry: List[Dict[str, Any]] = []
            geometry_sources: List[tuple] = []
            for rule, hit in winners:
                item = _serialize_pattern_geometry(hit, rule["pattern_id"])
                if item is not None:
                    geometry.append(item)
                    geometry_sources.append((rule, hit, item))
            # The best-confidence hit drives the displayed signal, but any
            # matched pattern may supply the bracket stop.  Read it from the
            # per-pattern geometry so a combo is not skipped just because its
            # top-confidence pattern has no stop.
            stop_hit = best_hit
            stop_value = _finite_number(_hit_value(best_hit, "stop", None))
            if stop_value is None:
                for _rule, hit, item in geometry_sources:
                    candidate = _finite_number(item.get("stop"))
                    if candidate is not None:
                        stop_hit = hit
                        stop_value = candidate
                        break
            signals[i] = {
                "pattern_id": _hit_value(best_hit, "pattern_id", best_rule["pattern_id"]),
                "pattern_name": _hit_value(best_hit, "pattern_name", best_rule["pattern_id"]),
                "direction": _hit_value(best_hit, "direction", ""),
                "status": _hit_value(best_hit, "status", ""),
                "confidence": _hit_value(best_hit, "confidence", None),
                "start_date": _hit_value(best_hit, "start_date", None),
                "end_date": _hit_value(best_hit, "end_date", None),
                "signal_date": session_dates[i].isoformat(),
                "breakout_level": _hit_value(best_hit, "breakout_level", None),
                "stop": stop_value,
                "pivots": _serialize_pattern_pivots(_hit_value(stop_hit, "pivots", [])),
                "matched_patterns": matched_patterns,
                "matched_pattern_names": matched_names,
                "match_mode": match_mode,
                "geometry": geometry,
            }
        prev_match = combo_matched

    if not signals:
        return []

    trades: List[Dict[str, Any]] = []

    position: Optional[Dict[str, Any]] = None
    pending: Optional[tuple] = None

    def _entry_time(idx: int) -> datetime:
        if timeframe == DAILY_TIMEFRAME:
            return _session_dt(session_dates[idx], _ENTRY_TIME)
        return _bar_datetime(norm.index, idx)

    def _exit_time(idx: int) -> datetime:
        if timeframe == DAILY_TIMEFRAME:
            return _session_dt(session_dates[idx], _EXIT_TIME)
        return _bar_datetime(norm.index, idx)

    def _close_position(exit_idx: int, exit_price: float, reason: str) -> None:
        nonlocal position
        if position is None:
            return
        sig = position.get("signal") or {}
        extra = {
            "pattern_id": sig.get("pattern_id"),
            "pattern_name": sig.get("pattern_name"),
            "pattern_direction": sig.get("direction"),
            "pattern_start_date": sig.get("start_date"),
            "pattern_end_date": sig.get("end_date"),
            "signal_date": sig.get("signal_date") or sig.get("end_date") or sig.get("start_date"),
            "signal_status": sig.get("status"),
            "signal_confidence": sig.get("confidence"),
            "breakout_level": sig.get("breakout_level"),
            # Copy the signal's mutable containers: the trade record must not
            # alias state that both chart markers (entry/exit) then share.
            "matched_patterns": list(
                sig.get("matched_patterns") or [sig.get("pattern_id")]
            ),
            "matched_pattern_names": list(
                sig.get("matched_pattern_names") or [sig.get("pattern_name")]
            ),
            "match_mode": sig.get("match_mode"),
            "pattern_geometry": copy.deepcopy(sig.get("geometry") or []),
            "entry_mode": "next_open",
        }
        if position.get("exit_mode") == "bracket":
            extra.update(
                {
                    "stop_price": position.get("sl_price"),
                    "target_price": position.get("tp_price"),
                    "rr_target": position.get("rr_target"),
                    "risk_points": position.get("risk_points"),
                }
            )
        rec = build_trade_record(
            entry_price=position["entry_price"],
            exit_price=float(exit_price),
            entry_time=position["entry_time"],
            exit_time=_exit_time(exit_idx),
            qty=trade_size,
            side=position["side"],
            exit_reason=reason,
            extra=extra,
            sl_price=position.get("sl_price"),
            tp_price=position.get("tp_price"),
        )
        trades.append(rec)
        position = None

    for i in range(n):
        # 1) Enter a pending next-open signal if flat at this session's open.
        if pending is not None and pending[0] == i:
            entry_idx, sig = pending
            pending = None
            if position is None and (cutoff_date is None or session_dates[entry_idx] >= cutoff_date):
                entry_price = float(opens[i])
                if math.isfinite(entry_price) and entry_price > 0:
                    if exit_mode == "bracket":
                        stop_price = _structural_stop(entry_price, side, sig)
                        target_price, risk_points = (
                            _bracket_levels(entry_price, side, stop_price, rr_target)
                            if stop_price is not None
                            else (None, None)
                        )
                        # No honest stop on the correct side: skip, never
                        # fabricate one.
                        if stop_price is not None and target_price is not None:
                            position = {
                                "entry_idx": entry_idx,
                                "entry_price": entry_price,
                                "entry_time": _entry_time(entry_idx),
                                "side": side,
                                "sl_price": stop_price,
                                "tp_price": target_price,
                                "exit_mode": "bracket",
                                "rr_target": rr_target,
                                "risk_points": risk_points,
                                "signal": sig,
                            }
                    else:
                        sl_price, tp_price = _arm_levels(entry_price, side, sl_pct, tp_pct)
                        position = {
                            "entry_idx": entry_idx,
                            "entry_price": entry_price,
                            "entry_time": _entry_time(entry_idx),
                            "side": side,
                            "sl_price": sl_price,
                            "tp_price": tp_price,
                            "exit_mode": "hold",
                            "signal": sig,
                        }
        elif pending is not None and pending[0] < i:
            # Pending entry was skipped while a position was still open.
            pending = None

        # 2) Manage an open position on this bar (including intrabar SL/TP on
        #    the entry session itself and the configured time exit).
        if position is not None:
            bars_held = i - position["entry_idx"] + 1
            exit_fn = (
                _bracket_exit_reason
                if position.get("exit_mode") == "bracket"
                else _position_exit_reason
            )
            reason, level_price = exit_fn(
                side=position["side"],
                sl_price=position.get("sl_price"),
                tp_price=position.get("tp_price"),
                open_price=float(opens[i]),
                high=float(highs[i]),
                low=float(lows[i]),
                bars_held=bars_held,
                holding_bars=holding_bars,
                is_last_bar=(i == n - 1),
            )
            if reason is not None:
                exit_price = float(level_price) if level_price is not None else float(closes[i])
                _close_position(i, exit_price, reason)

        # 3) Arm a new signal at this bar's close for the next session's open.
        #    Ignored while still holding; a persistent pattern only yields one
        #    signal transition in ``signals``.
        if position is None and i in signals and i + 1 < n:
            pending = (i + 1, signals[i])

    return trades


def candles_to_frame(candles: CandleData):
    """Reconstruct a normalized OHLCV frame from ``CandleData`` for the adapter."""
    import numpy as np
    import pandas as pd

    index = pd.DatetimeIndex(candles.index)
    return pd.DataFrame(
        {
            "open": np.asarray(candles.open, dtype=np.float64),
            "high": np.asarray(candles.high, dtype=np.float64),
            "low": np.asarray(candles.low, dtype=np.float64),
            "close": np.asarray(candles.close, dtype=np.float64),
            "volume": np.asarray(candles.volume, dtype=np.float64),
        },
        index=index,
    )


class PatternTradeCandleAdapter:
    """StrategyPort adapter for the pattern breakout strategy."""

    def run_on_candles(self, candles, params: dict, symbol: str) -> List[Dict[str, Any]]:
        if candles is None or len(candles) == 0:
            return []
        if not isinstance(candles, CandleData):
            # Allow a DataFrame passed by older direct callers/tests.
            df = candles
        else:
            df = candles_to_frame(candles)
        return simulate_pattern_trades(df, params or {}, symbol)


# Register for the walk-forward adapter lookup as soon as this module imports.
register_adapter("pattern_trade", PatternTradeCandleAdapter())
