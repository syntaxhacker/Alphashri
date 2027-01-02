"""Admin API for inspecting, overriding and previewing pattern parameters.

Endpoints (all admin-only):

* ``GET  /api/admin/pattern-params``          catalog + saved overrides
* ``PUT  /api/admin/pattern-params``          validate + merge + persist overrides
* ``POST /api/admin/pattern-params/preview``  causal preview over recent 1m data

The catalog is built lazily from the live detector modules so the screen always
shows the real default constants.  Saved overrides live in a small JSON file
under ``wm_artifact_root()`` with an atomic write + process-local lock.

Cross-module constant conflict (documented, intentional): ``MIN_DEPTH_ATR`` is
inconsistent across modules — ``structure.py`` uses 0.3 (W/M enumeration depth
floor), ``reversal.py`` uses 0.5 (strict reversal depth floor, scaled by the
percentage floor), and ``live_ws_wm.py`` uses 1.0 (live alert qualification
gate); ``quick_check.py`` uses ``GEOMETRY_MIN_DEPTH_ATR = 1.0``.  These serve
different stages of the pipeline, so the catalog exposes each module's own
value rather than forcing a single shared constant.
"""

from __future__ import annotations

import contextlib
import copy
import importlib
import importlib.util
import json
import logging
import math
import os
import sys
import tempfile
import threading
import urllib.parse
from dataclasses import asdict, is_dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple
from zoneinfo import ZoneInfo

import pandas as pd
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from api.auth import get_current_user

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/admin", tags=["admin"])

_IST = ZoneInfo("Asia/Kolkata")
_PROJECT_ROOT = Path(__file__).resolve().parents[1]
_REPO_ROOT = Path(__file__).resolve().parents[2]
_REPORTS_DIR = _PROJECT_ROOT / "reports" / "today-w-patterns"
_OHLCV = ("open", "high", "low", "close", "volume")
_OVERRIDES_FILENAME = "alphashri-pattern-params.json"

_OVERRIDES_LOCK = threading.RLock()
_CATALOG_LOCK = threading.RLock()
_CATALOG_CACHE: Optional[Dict[str, Any]] = None

_FALLBACK_STOCK_KEYS = {
    "HDFCBANK": "NSE_EQ|INE040A01034",
    "ICICIBANK": "NSE_EQ|INE090A01021",
    "RELIANCE": "NSE_EQ|INE002A01018",
    "BHARTIARTL": "NSE_EQ|INE397D01024",
    "LT": "NSE_EQ|INE018A01030",
    "AXISBANK": "NSE_EQ|INE238A01034",
    "SBIN": "NSE_EQ|INE062A01020",
    "INFY": "NSE_EQ|INE009A01021",
    "KOTAKBANK": "NSE_EQ|INE237A01036",
}

# ---------------------------------------------------------------------------
# Catalog definitions
# ---------------------------------------------------------------------------

_GROUP_SPECS: Dict[str, Dict[str, Any]] = {
    "wm_structure": {
        "label": "W/M Structure",
        "source_file": "chart_patterns/detectors/structure.py",
        "module": "chart_patterns.detectors.structure",
        "params": [
            "MIN_GAP_BARS",
            "MAX_GAP_BARS_1M",
            "MAX_GAP_BARS_OTHER",
            "MAX_SIMILARITY_PCT",
            "MIN_DEPTH_ATR",
            "TIGHT_DEPTH_ATR",
            "TIGHT_SIMILARITY_PCT",
            "FVG_GAP_ATR",
            "PLATINUM_BODY_ATR",
            "EDGE_MARGIN_ATR",
            "EDGE_IMPULSE_RATIO",
            "APEX_IMPULSE_RATIO",
            "EDGE_RANGE_ATR",
            "EDGE_VOL_RATIO",
            "EDGE_ADV_WICK_ATR",
            "EDGE_EXT_RATIO",
            "BREAKOUT_HORIZON_1M",
            "BREAKOUT_HORIZON_OTHER",
        ],
    },
    "common_scoring": {
        "label": "Common Scoring",
        "source_file": "chart_patterns/detectors/common.py",
        "module": "chart_patterns.detectors.common",
        "params": ["PROXIMITY_PCT", "VOLUME_MULT", "ATR_STOP_K"],
    },
    "reversal": {
        "label": "Reversal Patterns",
        "source_file": "chart_patterns/detectors/reversal.py",
        "module": "chart_patterns.detectors.reversal",
        "params": [
            "LOOKBACK",
            "PAIR_LOOKBACK",
            "MIN_R2",
            "CONVERGE",
            "MIN_DEPTH_PCT",
            "INTRADAY_MIN_DEPTH_PCT",
            "SUPPORT_TOL_PCT",
            "PAIRED_MIN_FRAC",
            "OUTER_LEFT_MIN_BARS",
            "OUTER_LEFT_SPAN_MULT",
            "CONFIRM_MIN_BARS",
            "CONFIRM_SPAN_MULT",
            "MIN_DEPTH_ATR",
            "WEDGE_ANCHOR_STRIDE",
            "WEDGE_FIT_PIVOTS",
            "DIAMOND_ANCHOR_STRIDE",
            "DIAMOND_FIT_PIVOTS",
            "_BOUND_MARGIN",
        ],
    },
    "continuation": {
        "label": "Continuation Patterns",
        "source_file": "chart_patterns/detectors/continuation.py",
        "module": "chart_patterns.detectors.continuation",
        "params": [
            "LOOKBACK",
            "MIN_R2",
            "PENETRATION_MAX",
            "PENNANT_MIN_POLE_RET",
            "PENNANT_MAX_FLAG_FRAC",
            "PENNANT_MAX_RETR",
            "PENNANT_CONVERGE",
            "PENNANT_CONVERGE_MID",
            "PENNANT_MAX_DRIFT",
        ],
    },
    "consolidation": {
        "label": "Consolidation / Bases",
        "source_file": "chart_patterns/detectors/consolidation.py",
        "module": "chart_patterns.detectors.consolidation",
        "params": [
            "MAX_WINDOW_BARS",
            "MIN_BARS",
            "RANGE_MAX",
            "INDEX_RANGE_MAX",
            "MIN_RANGE_PCT",
            "NEAR_FLAT_MAX",
            "POS_MIN",
            "POS_MAX",
            "TOUCH_TOL_ATR",
            "TOUCH_TOL_BOX_FRAC",
            "TOUCH_MIN_ALTERNATIONS",
            "PATH_DD_FRAC",
            "PATH_DD_MAX_DUR_FRAC",
            "BREAKOUT_MIN_BARS",
            "BREAKOUT_TOL_ATR",
        ],
    },
    "cup_handle": {
        "label": "Cup & Handle",
        "source_file": "chart_patterns/detectors/curve_cup.py",
        "module": "chart_patterns.detectors.curve_cup",
        "params": ["LOOKBACK"],
    },
    "candlestick": {
        "label": "Candlestick Patterns",
        "source_file": "chart_patterns/detectors/candlestick.py",
        "module": "chart_patterns.detectors.candlestick",
        "params": [
            "MIN_BARS",
            "LOOKBACK",
            "TREND_MIN_PCT",
            "SHADOW_MULT",
            "SHADOW_TOL",
            "STAR_MAX_BODY_FRAC",
            "HARAMI_MAX_BODY_RATIO",
            "STRONG_BODY_FRAC",
            "NEAR_EXTREME_FRAC",
            "TOUCHES",
            "R2",
            "EPS",
        ],
    },
    "gaps": {
        "label": "Gap Patterns",
        "source_file": "chart_patterns/detectors/gaps.py",
        "module": "chart_patterns.detectors.gaps",
        "params": [
            "LOOKBACK",
            "BASE_BARS",
            "ISLAND_MAX_BARS",
            "ISLAND_GAP_PCT",
            "TREND_LOOKBACK",
            "TREND_MIN_PCT",
            "EXHAUST_TREND_BARS",
            "EXHAUST_MIN_MOVE",
        ],
    },
    "harmonics": {
        "label": "Harmonic Patterns",
        "source_file": "chart_patterns/detectors/harmonics.py",
        "module": "chart_patterns.detectors.harmonics",
        "params": [
            "LOOKBACK",
            "MIN_BARS",
            "ZIGZAG_PCT",
            "ZIGZAG_ATR_MULT",
            "FORMING_PCT",
            "B_TOL",
            "D_TOL_STD",
            "D_TOL_EXT",
            "ABCD_CD_TOL",
            "C_MIN",
            "C_MAX",
            "STOP_ATR_MULT",
            "_BOUND_MARGIN",
            "_BC_MIN",
            "_BC_MAX",
        ],
    },
    "pre_market": {
        "label": "Pre-Market Watch",
        "source_file": "reports/today-w-patterns/live_ws_wm.py",
        "module": "live_ws_wm",
        "description": (
            "PRE_FLIP_BUFFER_ATR = 0.15: ATR buffer before opposite-kind PRE; "
            "POST_SIGNAL_PRE_QUIET_SEC = 180.0: quiet after a real signal."
        ),
        "params": [
            "MIN_DEPTH_ATR",
            "NECK_TOL_PCT",
            "NECK_TOL_ATR",
            "PRE_LOOKBACK_BARS",
            "PRE_SIM_TOL",
            "PRE_DEPTH_ATR",
            "PRE_APPROACH_ATR",
            "PRE_COOLDOWN_SEC",
        ],
    },
    "chart_geometry": {
        "label": "Chart Geometry",
        "source_file": "reports/today-w-patterns/telegram_chart.py",
        "module": "telegram_chart",
        "params": [
            "FORWARD_CONTEXT",
            "COMPACT_LOOKBACK",
            "COMPACT_MAX_SPAN",
            "COMPACT_SIM_TOL",
            "SWING_RADIUS",
            "MIN_PIVOT_GAP",
        ],
    },
    "quality_tiers": {
        "label": "Quality Tiers",
        "source_file": "chart_patterns/local_wm.py",
        "module": "chart_patterns.local_wm",
        "tiers": True,
        "params": [
            "_PAIR_SPAN_CAP",
            "_MAX_WAIT",
            "_WINDOW_LOOKBACK",
            "_WINDOW_MIN_BARS",
            "_OUTER_MIN_BARS",
            "_OUTER_SPAN_MULT",
            "_CONFIRM_MIN_BARS",
            "_CONFIRM_SPAN_MULT",
            "_SIM_MAX_PCT",
            "_MIN_SIDE_FRAC",
            "_COOLDOWN_BARS",
        ],
    },
}

_GROUP_ALIASES = {
    "structure": "wm_structure",
    "wm": "wm_structure",
    "wm_structure": "wm_structure",
    "w_m_structure": "wm_structure",
    "w/m_structure": "wm_structure",
    "common": "common_scoring",
    "common_scoring": "common_scoring",
    "scoring": "common_scoring",
    "reversal": "reversal",
    "reversals": "reversal",
    "continuation": "continuation",
    "continuations": "continuation",
    "consolidation": "consolidation",
    "consolidations": "consolidation",
    "base": "consolidation",
    "bases": "consolidation",
    "curve_cup": "cup_handle",
    "cup": "cup_handle",
    "cup_handle": "cup_handle",
    "cup_and_handle": "cup_handle",
    "candlestick": "candlestick",
    "candlesticks": "candlestick",
    "candles": "candlestick",
    "gaps": "gaps",
    "gap": "gaps",
    "harmonics": "harmonics",
    "harmonic": "harmonics",
    "pre_market": "pre_market",
    "premarket": "pre_market",
    "pre": "pre_market",
    "chart_geometry": "chart_geometry",
    "geometry": "chart_geometry",
    "telegram_chart": "chart_geometry",
    "quality_tiers": "quality_tiers",
    "quality": "quality_tiers",
    "tiers": "quality_tiers",
    "local_wm": "quality_tiers",
}

_MODULE_TO_GROUP = {
    "reversal": "reversal",
    "continuation": "continuation",
    "consolidation": "consolidation",
    "curve_cup": "cup_handle",
    "candlestick": "candlestick",
    "gaps": "gaps",
    "harmonics": "harmonics",
}


# ---------------------------------------------------------------------------
# Pydantic request/response models
# ---------------------------------------------------------------------------


class PatternParamModel(BaseModel):
    label: str
    current: Any
    type: str
    min: Any = None
    max: Any = None
    step: Any = None
    source_file: str
    key: Optional[str] = None
    pattern_key: Optional[str] = None


class PatternCatalogEntryModel(BaseModel):
    label: str
    params: Dict[str, PatternParamModel]


class PatternParamsResponse(BaseModel):
    catalog: Dict[str, PatternCatalogEntryModel]
    overrides: Dict[str, Dict[str, Any]]


class SaveOverridesRequest(BaseModel):
    overrides: Dict[str, Dict[str, Any]] = Field(default_factory=dict)


class SaveOverridesResponse(BaseModel):
    ok: bool
    overrides: Dict[str, Dict[str, Any]]


class PreviewRequest(BaseModel):
    symbol: str
    timeframe: str
    pattern_key: str
    overrides: Dict[str, Any] = Field(default_factory=dict)
    as_of: Optional[str] = None
    source: Optional[str] = None


class PreviewResponse(BaseModel):
    count: int
    hits: List[Dict[str, Any]]
    params_used: Dict[str, Any]
    source: str
    candles: List[Dict[str, Any]] = []
    shape: Optional[Dict[str, Any]] = None
    levels: List[Dict[str, Any]] = []


# ---------------------------------------------------------------------------
# Parameter metadata helpers
# ---------------------------------------------------------------------------


def _humanize(key: str) -> str:
    text = str(key).strip("_").replace("_", " ").strip()
    return text[:1].upper() + text[1:] if text else str(key)


def _normalize_type(value: Any) -> str:
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, int):
        return "integer"
    if isinstance(value, float):
        return "float"
    if isinstance(value, str):
        return "str"
    if isinstance(value, (list, tuple)):
        return "tuple"
    if isinstance(value, dict):
        return "dict"
    return "str" if value is None else type(value).__name__


def _nice_ceil(value: float) -> float:
    if value <= 0:
        return 1.0
    exponent = math.floor(math.log10(value))
    base = 10.0 ** exponent
    mantissa = value / base
    if mantissa <= 1:
        return base
    if mantissa <= 2:
        return 2.0 * base
    if mantissa <= 5:
        return 5.0 * base
    return 10.0 * base


def _infer_kind(key: str, value: Any) -> str:
    upper = key.upper()
    if upper in {"A+", "A", "B", "C", "D"} or "SCORE" in upper:
        return "score"
    if "ATR" in upper:
        return "atr"
    if "PCT" in upper or "PERCENT" in upper:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            if abs(float(value)) < 0.1:
                return "ratio"
        return "percent"
    if "SEC" in upper or "COOLDOWN" in upper:
        return "seconds"
    if isinstance(value, int) and not isinstance(value, bool):
        return "bar_count"
    if isinstance(value, float):
        ratio_tokens = (
            "RATIO", "FRAC", "MULT", "CONVERGE", "TOL", "R2", "MARGIN", "EPS",
        )
        if any(token in upper for token in ratio_tokens) or upper in {
            "C_MIN", "C_MAX", "_BC_MIN", "_BC_MAX",
        }:
            return "ratio"
        return "ratio" if abs(float(value)) <= 1.0 else "number"
    return "number"


def _derive_step(value: float, kind: str) -> float:
    magnitude = abs(float(value))
    if kind == "ratio":
        if magnitude < 0.001:
            return 0.00001
        if magnitude < 0.01:
            return 0.0001
        if magnitude < 0.1:
            return 0.001
        if magnitude < 1:
            return 0.01
        return 0.05 if magnitude < 5 else 0.1
    if kind == "percent":
        if magnitude < 1:
            return 0.01
        if magnitude < 10:
            return 0.1
        return 1.0
    if kind == "atr":
        if magnitude < 0.1:
            return 0.01
        if magnitude < 2:
            return 0.05
        if magnitude < 5:
            return 0.1
        return 0.5
    if kind == "score":
        return 1.0
    if magnitude == 0:
        return 0.01
    if magnitude < 0.01:
        return 0.0001
    if magnitude < 1:
        return 0.01
    if magnitude < 10:
        return 0.1
    return 1.0


def _derive_bounds(
    key: str, value: Any, param_type: str
) -> Tuple[Any, Any, Any]:
    if param_type not in ("integer", "float") or isinstance(value, bool):
        return None, None, None
    if not isinstance(value, (int, float)) or not math.isfinite(float(value)):
        return None, None, None

    current = int(value) if param_type == "integer" else float(value)
    kind = _infer_kind(key, current)
    is_int = param_type == "integer"

    if kind == "score":
        lower: Any = 0
        upper: Any = 100
        step: Any = 1
    elif kind == "percent":
        lower = 0.0
        upper = max(1.0, _nice_ceil(max(abs(current) * 4.0, 0.5)))
        step = _derive_step(current, kind)
    elif kind == "atr":
        lower = 0.0
        upper = 10.0 if abs(current) <= 5.0 else _nice_ceil(abs(current) * 2.0)
        step = _derive_step(current, kind)
    elif kind == "ratio":
        lower = 0.0
        if abs(current) <= 1.0:
            upper = 1.0
        else:
            upper = max(2.0, _nice_ceil(abs(current) * 2.0))
        step = _derive_step(current, kind)
    elif kind == "seconds":
        lower = 0.0
        upper = max(60.0, _nice_ceil(abs(current) * 4.0))
        step = 1.0
    elif kind == "bar_count" or is_int:
        lower = 0
        upper = int(_nice_ceil(max(abs(float(current)) * 4.0, 50.0)))
        step = 1
    else:
        lower = 0.0 if current >= 0 else -_nice_ceil(abs(current) * 2.0)
        upper = _nice_ceil(max(abs(current) * 2.0, 1.0))
        step = _derive_step(current, kind)

    if current < lower:
        lower = current
    if current > upper:
        upper = _nice_ceil(abs(current) * 1.5)
    if is_int:
        lower = int(math.floor(lower))
        upper = int(math.ceil(upper))
        step = max(1, int(round(step)))
    else:
        lower = float(lower)
        upper = float(upper)
        step = float(step) if step > 0 else 0.01
    return lower, upper, step


# Explicit, sensible bounds for parameters whose heuristics-derived range would
# be too permissive (e.g. an ATR depth threshold must never be near zero) or
# would reject useful tuning values.
_PARAM_BOUNDS: Dict[Tuple[str, str], Tuple[Any, Any, Any]] = {
    ("wm_structure", "MIN_GAP_BARS"): (1, 50, 1),
    ("wm_structure", "MAX_GAP_BARS_1M"): (5, 500, 1),
    ("wm_structure", "MAX_GAP_BARS_OTHER"): (5, 500, 1),
    ("wm_structure", "MAX_SIMILARITY_PCT"): (0.05, 20.0, 0.1),
    ("wm_structure", "MIN_DEPTH_ATR"): (0.05, 10.0, 0.05),
    ("wm_structure", "TIGHT_DEPTH_ATR"): (0.5, 10.0, 0.1),
    ("wm_structure", "TIGHT_SIMILARITY_PCT"): (0.01, 2.0, 0.01),
    ("wm_structure", "BREAKOUT_HORIZON_1M"): (1, 500, 1),
    ("wm_structure", "BREAKOUT_HORIZON_OTHER"): (1, 500, 1),
    ("pre_market", "PRE_DEPTH_ATR"): (0.1, 10.0, 0.05),
    ("pre_market", "PRE_SIM_TOL"): (0.01, 2.0, 0.01),
    ("pre_market", "PRE_APPROACH_ATR"): (0.05, 10.0, 0.05),
    ("pre_market", "PRE_LOOKBACK_BARS"): (5, 300, 1),
    ("pre_market", "PRE_COOLDOWN_SEC"): (0.0, 86400.0, 1.0),
    ("chart_geometry", "FORWARD_CONTEXT"): (0, 100, 1),
    ("chart_geometry", "COMPACT_LOOKBACK"): (5, 500, 1),
    ("chart_geometry", "COMPACT_MAX_SPAN"): (2, 500, 1),
}


def _param_entry(
    key: str,
    value: Any,
    source_file: str,
    *,
    group: Optional[str] = None,
    label: Optional[str] = None,
    kind: Optional[str] = None,
) -> Dict[str, Any]:
    param_type = _normalize_type(value)
    lower, upper, step = _derive_bounds(key, value, param_type)
    if kind == "score":
        lower, upper, step = 0, 100, 1
    if group is not None and (group, key) in _PARAM_BOUNDS:
        lower, upper, step = _PARAM_BOUNDS[(group, key)]
    return {
        "label": label or _humanize(key),
        "current": value,
        "type": param_type,
        "min": lower,
        "max": upper,
        "step": step,
        "source_file": source_file,
        "key": key,
        "pattern_key": group,
    }


# ---------------------------------------------------------------------------
# Catalog build/cache
# ---------------------------------------------------------------------------


def _ensure_reports_path() -> None:
    reports = str(_REPORTS_DIR)
    if reports not in sys.path:
        sys.path.insert(0, reports)


def _import_group_module(group: str):
    spec = _GROUP_SPECS[group]
    if group in ("pre_market", "chart_geometry"):
        _ensure_reports_path()
    return importlib.import_module(spec["module"])


def _build_catalog() -> Dict[str, Any]:
    catalog: Dict[str, Any] = {}
    for group, spec in _GROUP_SPECS.items():
        module = _import_group_module(group)
        source_file = spec["source_file"]
        params: Dict[str, Any] = {}
        if spec.get("tiers"):
            tiers = getattr(module, "QUALITY_TIERS", {})
            if isinstance(tiers, dict):
                for tier, tier_spec in tiers.items():
                    if isinstance(tier_spec, dict):
                        score = tier_spec.get("min_score")
                    else:
                        score = tier_spec
                    params[str(tier)] = _param_entry(
                        str(tier),
                        score,
                        source_file,
                        group=group,
                        label=f"{tier} minimum score",
                        kind="score",
                    )
        for key in spec["params"]:
            params[key] = _param_entry(
                key, getattr(module, key), source_file, group=group
            )
        catalog[group] = {"label": spec["label"], "params": params}
    return catalog


def _get_catalog() -> Dict[str, Any]:
    global _CATALOG_CACHE
    with _CATALOG_LOCK:
        if _CATALOG_CACHE is None:
            _CATALOG_CACHE = _build_catalog()
        return copy.deepcopy(_CATALOG_CACHE)


def _clear_catalog_cache() -> None:
    global _CATALOG_CACHE
    with _CATALOG_LOCK:
        _CATALOG_CACHE = None


# ---------------------------------------------------------------------------
# Persistence
# ---------------------------------------------------------------------------


def _fallback_overrides_path() -> Path:
    return Path(tempfile.gettempdir()) / _OVERRIDES_FILENAME


def _wm_artifact_root() -> Path:
    _ensure_reports_path()
    module = importlib.import_module("_artifact_paths")
    root = Path(module.wm_artifact_root())
    return root


_TELEGRAM_WM_ADAPTER_PATH = _REPORTS_DIR / "telegram_wm_adapter.py"
_TELEGRAM_WM_ADAPTER: Optional[Any] = None


def _load_telegram_wm_adapter():
    global _TELEGRAM_WM_ADAPTER
    if _TELEGRAM_WM_ADAPTER is not None:
        return _TELEGRAM_WM_ADAPTER
    name = "_admin_pattern_params_telegram_wm_adapter"
    module = sys.modules.get(name)
    if module is None:
        spec = importlib.util.spec_from_file_location(name, _TELEGRAM_WM_ADAPTER_PATH)
        if spec is None or spec.loader is None:
            raise HTTPException(
                status_code=503, detail="Telegram W/M alert adapter is unavailable."
            )
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        spec.loader.exec_module(module)
    _TELEGRAM_WM_ADAPTER = module
    return module


_FALLBACK_PATHS: Dict[str, Path] = {}


def _overrides_path() -> Path:
    fallback = _fallback_overrides_path()
    try:
        root = _wm_artifact_root()
    except Exception:
        return fallback
    key = str(root)
    if key in _FALLBACK_PATHS:
        return _FALLBACK_PATHS[key]
    if root.exists():
        if root.is_dir() and os.access(root, os.W_OK):
            return root / _OVERRIDES_FILENAME
        return fallback
    ancestor = root.parent
    while not ancestor.exists() and ancestor != ancestor.parent:
        ancestor = ancestor.parent
    if ancestor.exists() and os.access(ancestor, os.W_OK):
        return root / _OVERRIDES_FILENAME
    return fallback


def _load_overrides() -> Dict[str, Dict[str, Any]]:
    with _OVERRIDES_LOCK:
        path = _overrides_path()
        try:
            text = path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return {}
        except OSError:
            logger.warning("Could not read pattern parameter overrides at %s", path)
            return {}
        try:
            data = json.loads(text)
        except (ValueError, TypeError):
            logger.warning("Ignoring malformed pattern parameter overrides file: %s", path)
            return {}
        if isinstance(data, dict) and set(data.keys()) == {"overrides"}:
            data = data.get("overrides")
        if not isinstance(data, dict):
            return {}
        out: Dict[str, Dict[str, Any]] = {}
        for pattern_key, values in data.items():
            if isinstance(pattern_key, str) and isinstance(values, dict):
                out[pattern_key] = {
                    str(k): v for k, v in values.items() if isinstance(k, str)
                }
        return out


def _write_overrides_atomic(path: Path, data: Dict[str, Dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, indent=2, sort_keys=True, allow_nan=False)
    fd, tmp_name = tempfile.mkstemp(
        dir=str(path.parent), prefix=".tmp-", suffix=".part"
    )
    tmp = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(str(tmp), str(path))
    except BaseException:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _save_overrides(data: Dict[str, Dict[str, Any]]) -> None:
    path = _overrides_path()
    try:
        _write_overrides_atomic(path, data)
    except OSError:
        fallback = _fallback_overrides_path()
        if fallback == path:
            raise
        logger.warning("Artifact override path unavailable; falling back to temp file")
        _write_overrides_atomic(fallback, data)
        try:
            root = _wm_artifact_root()
            _FALLBACK_PATHS[str(root)] = fallback
        except Exception:
            pass


# ---------------------------------------------------------------------------
# Auth + validation
# ---------------------------------------------------------------------------


def _require_admin(current_user: Any) -> None:
    if isinstance(current_user, dict):
        is_admin = bool(current_user.get("is_admin"))
    else:
        is_admin = bool(getattr(current_user, "is_admin", False))
    if not is_admin:
        raise HTTPException(status_code=403, detail="Admin access required")


def _get_detector_registry():
    # Importing the package registers every detector module.
    importlib.import_module("chart_patterns.detectors")
    from chart_patterns.detectors import common as detector_common

    return detector_common


def _resolve_pattern_key(raw: Any) -> Tuple[Optional[str], Optional[str]]:
    if not isinstance(raw, str):
        return None, None
    text = raw.strip()
    if not text:
        return None, None
    if text in _GROUP_SPECS:
        return text, None
    normalized = text.lower().replace("-", "_").replace(" ", "_")
    if normalized in _GROUP_SPECS:
        return normalized, None
    if normalized in _GROUP_ALIASES:
        return _GROUP_ALIASES[normalized], None
    try:
        detector_common = _get_detector_registry()
        specific = normalized
        by_id = {pid for pid, _fn in detector_common.DETECTORS}
        if specific not in by_id and specific not in getattr(
            detector_common, "PATTERN_CATALOG", {}
        ):
            specific = text
        if specific in by_id or specific in getattr(
            detector_common, "PATTERN_CATALOG", {}
        ):
            fn = next(
                (f for pid, f in detector_common.DETECTORS if pid == specific),
                None,
            )
            module_name = ""
            if fn is not None:
                module_name = fn.__module__.rsplit(".", 1)[-1]
            group = _MODULE_TO_GROUP.get(module_name)
            if group is None:
                family = getattr(detector_common, "PATTERN_CATALOG", {}).get(
                    specific, (None, None, None)
                )[1]
                group = {
                    "reversal": "reversal",
                    "continuation": "continuation",
                    "curve_cup": "cup_handle",
                    "candlestick": "candlestick",
                    "harmonic": "harmonics",
                }.get(family)
            if group is not None:
                return group, specific
    except Exception:
        logger.exception("Failed to resolve detector pattern key %r", raw)
    return None, None


def _validate_override_value(
    group: str, key: str, spec: Dict[str, Any], value: Any
) -> Any:
    expected = str(spec.get("type", "")).strip().lower()
    if expected == "bool":
        if not isinstance(value, bool):
            raise HTTPException(
                status_code=400,
                detail=f"{group}.{key} expects a boolean, got {type(value).__name__}",
            )
        return bool(value)
    if expected == "integer":
        if isinstance(value, bool):
            raise HTTPException(
                status_code=400,
                detail=f"{group}.{key} expects an integer, got bool",
            )
        if isinstance(value, int):
            normalized: Any = int(value)
        elif isinstance(value, float):
            if not math.isfinite(value) or not float(value).is_integer():
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"{group}.{key} expects a whole-number integer, got {value!r}"
                    ),
                )
            normalized = int(value)
        else:
            raise HTTPException(
                status_code=400,
                detail=f"{group}.{key} expects an integer, got {type(value).__name__}",
            )
    elif expected == "float":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise HTTPException(
                status_code=400,
                detail=f"{group}.{key} expects a number, got {type(value).__name__}",
            )
        normalized = float(value)
        if not math.isfinite(normalized):
            raise HTTPException(
                status_code=400,
                detail=f"{group}.{key} must be a finite number",
            )
    else:
        if not isinstance(value, str):
            raise HTTPException(
                status_code=400,
                detail=f"{group}.{key} expects a string, got {type(value).__name__}",
            )
        normalized = value

    if expected in ("integer", "float"):
        lower = spec.get("min")
        upper = spec.get("max")
        if isinstance(lower, (int, float)) and not isinstance(lower, bool):
            if normalized < lower:
                raise HTTPException(
                    status_code=400,
                    detail=f"{group}.{key} value {normalized} is below minimum {lower}",
                )
        if isinstance(upper, (int, float)) and not isinstance(upper, bool):
            if normalized > upper:
                raise HTTPException(
                    status_code=400,
                    detail=f"{group}.{key} value {normalized} is above maximum {upper}",
                )
    return normalized


def _validate_nested_overrides(
    incoming: Dict[str, Any], catalog: Dict[str, Any]
) -> Dict[str, Dict[str, Any]]:
    if not isinstance(incoming, dict):
        raise HTTPException(status_code=400, detail="overrides must be an object")
    cleaned: Dict[str, Dict[str, Any]] = {}
    for raw_group, values in incoming.items():
        group, _specific = _resolve_pattern_key(raw_group)
        if group is None or group not in catalog:
            raise HTTPException(
                status_code=400, detail=f"Unknown pattern_key: {raw_group!r}"
            )
        if not isinstance(values, dict):
            raise HTTPException(
                status_code=400,
                detail=f"Overrides for {raw_group!r} must be an object of param values",
            )
        params = catalog[group]["params"]
        target = cleaned.setdefault(group, {})
        for key, value in values.items():
            if not isinstance(key, str) or key not in params:
                raise HTTPException(
                    status_code=400,
                    detail=f"Unknown parameter {key!r} for pattern {group!r}",
                )
            target[key] = _validate_override_value(group, key, params[key], value)
    return cleaned


def _normalize_preview_overrides(
    raw: Any,
    group: str,
    requested_key: str,
    catalog: Dict[str, Any],
) -> Dict[str, Any]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise HTTPException(status_code=400, detail="overrides must be an object")
    if not raw:
        return {}
    if all(isinstance(v, dict) for v in raw.values()):
        # Tolerate the nested {pattern_key: {param: value}} shape as well as the
        # flat per-pattern dict the UI sends.
        nested = None
        for candidate in (requested_key, group):
            if candidate in raw and isinstance(raw[candidate], dict):
                nested = raw[candidate]
                break
        if nested is None:
            for value in raw.values():
                if isinstance(value, dict):
                    nested = value
                    break
        raw = nested or {}
    params = catalog[group]["params"]
    cleaned: Dict[str, Any] = {}
    for key, value in raw.items():
        if not isinstance(key, str) or key not in params:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown parameter {key!r} for pattern {group!r}",
            )
        cleaned[key] = _validate_override_value(group, key, params[key], value)
    return cleaned


# ---------------------------------------------------------------------------
# Override application / restoration
# ---------------------------------------------------------------------------


def _coerce_for_current(current: Any, normalized: Any) -> Any:
    if isinstance(current, bool):
        return bool(normalized)
    if isinstance(current, int) and not isinstance(current, bool):
        return int(normalized)
    if isinstance(current, float):
        return float(normalized)
    return normalized


@contextlib.contextmanager
def _apply_overrides(group: str, overrides: Dict[str, Any]) -> Iterator[None]:
    if not overrides:
        yield
        return
    module = _import_group_module(group)
    saved_attrs: List[Tuple[str, Any]] = []
    try:
        tier_overrides: Dict[str, Any] = {}
        if group == "quality_tiers":
            tiers = getattr(module, "QUALITY_TIERS", None)
            if isinstance(tiers, dict):
                for key, value in overrides.items():
                    if key in tiers:
                        tier_overrides[key] = value
                if tier_overrides:
                    original_tiers = tiers
                    new_tiers = copy.deepcopy(original_tiers)
                    for tier, value in tier_overrides.items():
                        if isinstance(new_tiers.get(tier), dict):
                            new_tiers[tier]["min_score"] = int(value)
                        else:
                            new_tiers[tier] = int(value)
                    saved_attrs.append(("QUALITY_TIERS", original_tiers))
                    setattr(module, "QUALITY_TIERS", new_tiers)

        for key, value in overrides.items():
            if group == "quality_tiers" and key in tier_overrides:
                continue
            if not hasattr(module, key):
                continue
            original = getattr(module, key)
            saved_attrs.append((key, original))
            setattr(module, key, _coerce_for_current(original, value))
        yield
    finally:
        for key, original in reversed(saved_attrs):
            try:
                setattr(module, key, original)
            except Exception:
                logger.exception("Failed to restore %s.%s", group, key)


# ---------------------------------------------------------------------------
# JSON / time helpers
# ---------------------------------------------------------------------------


def _to_ist_iso(value: Any) -> Optional[str]:
    if value is None:
        return None
    try:
        ts = pd.Timestamp(value)
        if pd.isna(ts):
            return None
        if ts.tzinfo is None:
            ts = ts.tz_localize(_IST)
        else:
            ts = ts.tz_convert(_IST)
        return ts.isoformat()
    except Exception:
        return str(value)


def _json_safe(value: Any) -> Any:
    if value is None or isinstance(value, (str, bool)):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    try:
        import numpy as np

        if isinstance(value, np.bool_):
            return bool(value)
        if isinstance(value, np.integer):
            return int(value)
        if isinstance(value, np.floating):
            val = float(value)
            return val if math.isfinite(val) else None
        if isinstance(value, np.ndarray):
            return [_json_safe(v) for v in value.tolist()]
    except Exception:
        pass
    if isinstance(value, pd.Timestamp):
        return _to_ist_iso(value)
    if is_dataclass(value) and not isinstance(value, type):
        return _json_safe(asdict(value))
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_json_safe(v) for v in value]
    if hasattr(value, "isoformat"):
        try:
            return value.isoformat()
        except Exception:
            pass
    if hasattr(value, "item"):
        try:
            return _json_safe(value.item())
        except Exception:
            pass
    return str(value)


def _safe_price(value: Any) -> Optional[float]:
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


# ---------------------------------------------------------------------------
# Market data fetch
# ---------------------------------------------------------------------------


def _is_us_futures_symbol(symbol: str) -> bool:
    text = str(symbol or "").strip().upper()
    return text.endswith("=F") or text in {"MNQ=F", "MGC=F", "CL=F", "MES=F"}


def _default_source(symbol: str) -> str:
    return "yfinance_1m_delayed" if _is_us_futures_symbol(symbol) else "upstox_v3_rest_1m"


def _empty_frame(tz=_IST) -> pd.DataFrame:
    return pd.DataFrame(
        columns=list(_OHLCV), index=pd.DatetimeIndex([], tz=tz, name="timestamp")
    )


def _normalize_frame(raw: Any, *, naive_tz=_IST, target_tz=_IST) -> pd.DataFrame:
    if raw is None:
        return _empty_frame(target_tz)
    if isinstance(raw, dict) and "df" in raw:
        raw = raw.get("df")
    if not isinstance(raw, pd.DataFrame) or raw.empty:
        return _empty_frame(target_tz)
    frame = raw.copy()
    known_columns = {"open", "high", "low", "close", "volume"}
    if isinstance(frame.columns, pd.MultiIndex):
        flattened: List[str] = []
        for col in frame.columns:
            if isinstance(col, tuple):
                parts = [str(part).strip().lower() for part in col]
                match = next(
                    (part for part in parts if part in known_columns),
                    None,
                )
                flattened.append(match if match is not None else parts[0])
            else:
                flattened.append(str(col).strip().lower())
        frame.columns = flattened
    else:
        frame.columns = [str(col).strip().lower() for col in frame.columns]
    # Drop duplicate labels produced by e.g. multiple tickers; keep first.
    if frame.columns.duplicated().any():
        frame = frame.loc[:, ~frame.columns.duplicated()]

    # A timestamp/date column can serve as the index for simple DataFrames.
    if not isinstance(frame.index, pd.DatetimeIndex):
        stamp_col = next(
            (c for c in ("timestamp", "ts", "datetime", "date", "time") if c in frame.columns),
            None,
        )
        if stamp_col is not None:
            frame = frame.set_index(stamp_col)
        else:
            try:
                frame.index = pd.to_datetime(frame.index)
            except Exception:
                return _empty_frame(target_tz)

    for col in ("open", "high", "low", "close"):
        if col not in frame.columns:
            return _empty_frame(target_tz)
    if "volume" not in frame.columns:
        frame["volume"] = 0.0
    frame = frame[list(_OHLCV)].copy()
    for col in _OHLCV:
        frame[col] = pd.to_numeric(frame[col], errors="coerce")
    frame = frame.dropna(subset=["open", "high", "low", "close"])
    if frame.empty:
        return _empty_frame(target_tz)

    try:
        index = pd.to_datetime(frame.index)
    except Exception:
        return _empty_frame(target_tz)
    if getattr(index, "tz", None) is None:
        index = index.tz_localize(naive_tz)
    else:
        index = index.tz_convert(naive_tz)
    frame.index = index.tz_convert(target_tz)
    frame.index.name = "timestamp"
    frame["volume"] = frame["volume"].fillna(0.0)
    frame = frame[~frame.index.duplicated(keep="last")].sort_index()
    return frame


def _parse_as_of(value: Any) -> Optional[pd.Timestamp]:
    if value is None:
        return None
    if not isinstance(value, str):
        raise HTTPException(status_code=400, detail="as_of must be an ISO timestamp string")
    text = value.strip()
    if not text:
        raise HTTPException(status_code=400, detail="as_of must not be empty")
    try:
        ts = pd.Timestamp(text)
    except Exception:
        raise HTTPException(status_code=400, detail=f"Invalid as_of timestamp: {value!r}") from None
    if pd.isna(ts):
        raise HTTPException(status_code=400, detail=f"Invalid as_of timestamp: {value!r}")
    if ts.tzinfo is None:
        # Naive ISOs are interpreted as UTC, matching the stored candle clock.
        ts = ts.tz_localize("UTC")
    ts = ts.tz_convert(_IST)
    return ts


def _canonical_as_of_input(
    value: Optional[str], parsed: Optional[pd.Timestamp]
) -> Optional[str]:
    """Preserve explicit offsets and make naive upstream inputs aware."""
    if value is None or parsed is None:
        return None
    if pd.Timestamp(value).tzinfo is None:
        return parsed.isoformat()
    return value


def _resolve_india_instrument_key(symbol: str) -> str:
    sym = str(symbol or "").strip().upper()
    if not sym:
        raise HTTPException(status_code=400, detail="symbol is required")
    try:
        from chart_patterns.indices import INDEX_KEYS, INDIAN_INDICES
    except Exception:
        INDEX_KEYS, INDIAN_INDICES = {}, []
    key = INDEX_KEYS.get(sym)
    if key is None:
        for row in INDIAN_INDICES:
            if str(row.get("label", "")).strip().upper() == sym:
                key = row.get("key")
                break
    if key is None and "|" in sym:
        key = sym
    if key is None:
        try:
            repo_root = str(_REPO_ROOT)
            if repo_root not in sys.path:
                sys.path.insert(0, repo_root)
            from utils import instrument_master

            master_path = _REPO_ROOT / "upstox_trader" / "config_and_utils" / "nse_instruments.json"
            mapping = instrument_master.symbol_to_instrument_key(
                master_path if master_path.exists() else None
            )
            if isinstance(mapping, dict):
                key = mapping.get(sym)
        except Exception:
            logger.debug("Instrument master lookup failed for %s", sym, exc_info=True)
    if key is None:
        key = _FALLBACK_STOCK_KEYS.get(sym)
    if not key:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown symbol {symbol!r}; use an NSE index, NSE equity or US futures symbol",
        )
    return str(key)


def _upstox_get_json(url: str, token: str, *, timeout: float = 15.0) -> Dict[str, Any]:
    import requests

    try:
        response = requests.get(
            url,
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/json",
            },
            timeout=timeout,
        )
    except Exception as exc:
        logger.warning("Upstox 1m candle request failed (%s)", type(exc).__name__)
        raise HTTPException(
            status_code=503,
            detail="Upstox 1-minute candle service is temporarily unavailable.",
        ) from None
    if response.status_code != 200:
        logger.warning("Upstox 1m candle request returned HTTP %s", response.status_code)
        raise HTTPException(
            status_code=502,
            detail=f"Upstox 1-minute candle request failed (HTTP {response.status_code}).",
        )
    try:
        payload = response.json()
    except ValueError:
        raise HTTPException(
            status_code=502,
            detail="Upstox returned an invalid 1-minute candle response.",
        ) from None
    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=502,
            detail="Upstox returned an invalid 1-minute candle response.",
        )
    return payload


def _upstox_payload_to_frame(payload: Dict[str, Any]) -> pd.DataFrame:
    data = payload.get("data") if isinstance(payload, dict) else None
    candles = data.get("candles") if isinstance(data, dict) else None
    if not isinstance(candles, list) or not candles:
        return _empty_frame()
    rows: List[List[Any]] = []
    for candle in candles:
        if isinstance(candle, (list, tuple)) and len(candle) >= 6:
            row = list(candle[:7])
            while len(row) < 7:
                row.append(0)
            rows.append(row)
    if not rows:
        return _empty_frame()
    frame = pd.DataFrame(
        rows,
        columns=["timestamp", "open", "high", "low", "close", "volume", "oi"],
    )
    try:
        frame["timestamp"] = pd.to_datetime(frame["timestamp"], utc=True)
    except Exception:
        return _empty_frame()
    frame = frame.set_index("timestamp")[list(_OHLCV)]
    for col in _OHLCV:
        frame[col] = pd.to_numeric(frame[col], errors="coerce")
    frame = frame.dropna(subset=["open", "high", "low", "close"])
    frame["volume"] = frame["volume"].fillna(0.0)
    frame = frame[~frame.index.duplicated(keep="last")].sort_index()
    return frame


def _fetch_upstox_1m(symbol: str, as_of: Optional[str]) -> Tuple[pd.DataFrame, str]:
    from api.upstox_token import get_upstox_token

    token = get_upstox_token()
    key = _resolve_india_instrument_key(symbol)
    today_ist = datetime.now(_IST).date()
    ref_date = today_ist
    if as_of:
        try:
            ts = pd.Timestamp(as_of)
            if ts.tzinfo is None:
                ts = ts.tz_localize("UTC")
            ref_date = ts.tz_convert(_IST).date()
        except Exception:
            ref_date = today_ist

    from_date = (ref_date - timedelta(days=29)).isoformat()
    to_date = (ref_date + timedelta(days=1)).isoformat()
    encoded = urllib.parse.quote(key, safe="")
    base = "https://api.upstox.com/v3"
    historical_url = (
        f"{base}/historical-candle/{encoded}/minutes/1/{to_date}/{from_date}"
    )
    intraday_url = f"{base}/historical-candle/intraday/{encoded}/minutes/1"

    parts: List[pd.DataFrame] = []
    errors: List[HTTPException] = []

    try:
        payload = _upstox_get_json(historical_url, token)
        part = _upstox_payload_to_frame(payload)
        if not part.empty:
            parts.append(part)
    except HTTPException as exc:
        errors.append(exc)

    if ref_date >= today_ist:
        try:
            payload = _upstox_get_json(intraday_url, token)
            part = _upstox_payload_to_frame(payload)
            if not part.empty:
                parts.append(part)
        except HTTPException as exc:
            errors.append(exc)

    if not parts:
        if errors:
            raise errors[0]
        raise HTTPException(
            status_code=502,
            detail="Upstox returned no 1-minute candles for this symbol.",
        )
    frame = pd.concat(parts).sort_index()
    frame = frame[~frame.index.duplicated(keep="last")]
    return frame, "upstox_v3_rest_1m"


def _fetch_yfinance_1m(symbol: str, as_of: Optional[str]) -> Tuple[pd.DataFrame, str]:
    try:
        import yfinance as yf

        raw = yf.download(
            symbol,
            period="7d",
            interval="1m",
            progress=False,
            auto_adjust=False,
            prepost=False,
            threads=False,
        )
    except Exception as exc:
        logger.warning(
            "yfinance 1m futures fetch failed for %s (%s)", symbol, type(exc).__name__
        )
        raise HTTPException(
            status_code=502,
            detail="US futures 1-minute candles are unavailable from yfinance.",
        ) from None
    try:
        frame = _normalize_frame(raw, naive_tz="UTC", target_tz="UTC")
    except Exception:
        logger.warning("yfinance 1m futures frame could not be normalised for %s", symbol)
        frame = _empty_frame("UTC")
    return frame, "yfinance_1m_delayed"


def _fetch_1m_candles(symbol: str, as_of: Optional[str] = None) -> Tuple[pd.DataFrame, str]:
    """Fetch recent 1-minute candles plus the canonical source label.

    India symbols use Upstox V3 REST (never a silent yfinance fallback); US
    futures use delayed yfinance 1m data.  Tests monkeypatch this module-level
    seam with synthetic frames.
    """
    sym = str(symbol or "").strip().upper()
    if _is_us_futures_symbol(sym):
        return _fetch_yfinance_1m(sym, as_of)
    return _fetch_upstox_1m(sym, as_of)


def _fetch_preview_candles(symbol: str, as_of: Optional[str]) -> Tuple[pd.DataFrame, str]:
    try:
        fetched = _fetch_1m_candles(symbol, as_of)
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning(
            "Pattern preview candle fetch failed for %s (%s)",
            symbol,
            type(exc).__name__,
        )
        raise HTTPException(
            status_code=502,
            detail="1-minute candle data could not be loaded for preview.",
        ) from None
    if isinstance(fetched, tuple) and len(fetched) == 2:
        raw_frame, source = fetched
    elif isinstance(fetched, dict) and "df" in fetched:
        raw_frame = fetched.get("df")
        source = fetched.get("source")
    else:
        raw_frame, source = fetched, None
    if not source:
        source = _default_source(symbol)
    return raw_frame, str(source)


def _resample_causal(frame: pd.DataFrame, minutes: int) -> pd.DataFrame:
    """IST-aligned completed higher-timeframe bars from completed 1m bars."""
    if frame is None or frame.empty:
        return _empty_frame()
    mins = int(minutes)
    if mins <= 1:
        return frame.copy()
    agg = {
        "open": "first",
        "high": "max",
        "low": "min",
        "close": "last",
        "volume": "sum",
    }
    out = frame.resample(
        f"{mins}min", label="left", closed="left", origin="start_day"
    ).agg(agg)
    out = out.dropna(subset=list(_OHLCV))
    if out.empty:
        return out[list(_OHLCV)]
    last_end = frame.index[-1] + pd.Timedelta(minutes=1)
    out = out[out.index + pd.Timedelta(minutes=mins) <= last_end]
    return out[list(_OHLCV)]


# ---------------------------------------------------------------------------
# Preview detection
# ---------------------------------------------------------------------------


def _hit_at_or_before(hit: Dict[str, Any], cutoff: pd.Timestamp) -> bool:
    """Return whether every available hit timestamp is inside the causal prefix."""
    values = [
        hit.get(key)
        for key in ("time", "decision_ts", "t_breakout")
        if hit.get(key) is not None
    ]
    if not values:
        return False
    for value in values:
        try:
            timestamp = pd.Timestamp(_to_ist_iso(value))
        except (TypeError, ValueError):
            return False
        if pd.isna(timestamp) or timestamp > cutoff:
            return False
    return True


def _pattern_hit_to_dict(
    hit: Any, df: pd.DataFrame, symbol: str
) -> Dict[str, Any]:
    if isinstance(hit, dict):
        data = dict(hit)
    elif hasattr(hit, "to_dict"):
        data = dict(hit.to_dict())
    elif is_dataclass(hit) and not isinstance(hit, type):
        data = asdict(hit)
    else:
        data = dict(vars(hit))

    end_pos: Optional[int] = None
    bars_ago = data.get("bars_ago")
    if isinstance(bars_ago, int) and not isinstance(bars_ago, bool):
        candidate = len(df) - 1 - bars_ago
        if 0 <= candidate < len(df):
            end_pos = candidate
    time_value = None
    if end_pos is not None:
        time_value = _to_ist_iso(df.index[end_pos])
    if time_value is None:
        time_value = _to_ist_iso(data.get("end_date") or data.get("start_date"))
    price = _safe_price(data.get("end_price"))
    if price is None:
        price = _safe_price(data.get("breakout_level"))
    data["symbol"] = symbol
    data["time"] = time_value
    data["price"] = price
    return _json_safe(data)


def _extreme_pos(
    values: Any, lo: int, hi: int, want_min: bool
) -> int:
    if lo < 0 or hi < lo or hi >= len(values):
        return -1
    candidates = range(lo, hi + 1)
    return (
        min(candidates, key=lambda i: values[i])
        if want_min
        else max(candidates, key=lambda i: values[i])
    )


def _compact_wm_geometry(
    frame: pd.DataFrame, decision_rel: int, neck: Optional[float], kind: str
) -> Optional[Dict[str, Any]]:
    """Derive a real-bar compact W/M shape around a causal decision bar."""
    if decision_rel < 0 or decision_rel >= len(frame):
        return None
    up = str(kind or "W").upper() == "W"
    outer = frame["low" if up else "high"].to_numpy(dtype=float)
    prior = frame["high" if up else "low"].to_numpy(dtype=float)
    closes = frame["close"].to_numpy(dtype=float)
    b2_hi = max(0, decision_rel - 1)
    b2 = _extreme_pos(outer, max(0, b2_hi - 5), b2_hi, up)
    b1 = _extreme_pos(outer, max(0, b2 - 21), b2 - 1, up) if b2 > 0 else -1
    if b1 < 0 or b1 >= b2:
        return None
    ip = _extreme_pos(prior, b1, b2, not up)
    if ip < 0:
        return None
    b1_y, b2_y, r_y = float(outer[b1]), float(outer[b2]), float(closes[decision_rel])
    if neck is None or not math.isfinite(neck):
        neck = float(prior[ip])
    base = min(b1_y, b2_y) if up else max(b1_y, b2_y)
    depth = (neck - base) if up else (base - neck)
    if not math.isfinite(depth) or depth <= 0:
        return None
    return {
        "i1": b1, "i2": b2, "ip": ip, "breakout": decision_rel,
        "neckline": neck, "depth": depth,
        "l": b1, "b1": b1, "p": ip, "b2": b2, "r": decision_rel,
        "l_y": b1_y, "b1_y": b1_y, "p_y": neck, "b2_y": b2_y, "r_y": r_y,
    }


def _telegram_preview_chart(
    tf_frame: pd.DataFrame, hits: List[Dict[str, Any]]
) -> Tuple[pd.DataFrame, List[Dict[str, Any]]]:
    """Anchor the inline chart on the latest causal Telegram decision bar."""
    if tf_frame is None or tf_frame.empty or not hits:
        return tf_frame, hits
    for pos in range(len(hits) - 1, -1, -1):
        hit = hits[pos]
        if not isinstance(hit, dict):
            continue
        iso = _to_ist_iso(hit.get("time"))
        try:
            ts = pd.Timestamp(iso) if iso is not None else pd.NaT
        except Exception:
            ts = pd.NaT
        neck = _safe_price(hit.get("neckline"))
        if pd.isna(ts) or ts > tf_frame.index[-1]:
            continue
        decision_idx = int(tf_frame.index.searchsorted(ts, side="right")) - 1
        if decision_idx < 0 or decision_idx >= len(tf_frame):
            continue
        start = max(0, decision_idx - 40)
        end = min(len(tf_frame), start + 60)
        chart_frame = tf_frame.iloc[start:end]
        geometry = _compact_wm_geometry(
            chart_frame, decision_idx - start, neck, str(hit.get("kind") or "W")
        )
        if geometry is None:
            continue
        enriched = [dict(h) for h in hits]
        enriched[pos].update(geometry)
        return chart_frame, enriched
    return tf_frame.iloc[-60:], hits


def _preview_chart_payload(
    frame: pd.DataFrame, hits: List[Dict[str, Any]], limit: int = 60,
) -> Dict[str, Any]:
    """Build compact marker-only candlestick + W/M geometry payload for the admin chart."""
    if frame is None or frame.empty:
        return {"candles": [], "shape": None, "levels": []}
    vis = frame.iloc[-limit:]
    offset = len(frame) - len(vis)
    candles = [
        {
            "t": _to_ist_iso(ts),
            "open": float(row["open"]),
            "high": float(row["high"]),
            "low": float(row["low"]),
            "close": float(row["close"]),
        }
        for ts, row in vis.iterrows()
    ]
    shape: Optional[Dict[str, Any]] = None
    levels: List[Dict[str, Any]] = []
    for hit in hits:
        if not isinstance(hit, dict):
            continue
        keys = ("i1", "i2", "ip", "breakout", "neckline", "depth")
        if not all(k in hit for k in keys):
            continue
        try:
            i1, i2, ip, brk = (int(hit[k]) - offset for k in ("i1", "i2", "ip", "breakout"))
            neck = float(hit["neckline"])
            depth = float(hit["depth"])
        except (TypeError, ValueError):
            continue
        n = len(candles)
        if not (0 <= i1 < n and 0 <= i2 < n and 0 <= ip < n and 0 <= brk < n):
            continue
        up = str(hit.get("kind") or "W").upper() == "W"
        outer_col, prior_col = ("low", "high") if up else ("high", "low")
        b1_y = float(vis[outer_col].iloc[i1])
        b2_y = float(vis[outer_col].iloc[i2])
        r_idx = max(i1, i2, ip, brk)
        r_y = float(vis["close"].iloc[brk])
        l_idx, l_y = i1, b1_y
        near_tol = 0.3 * max(depth, 1e-9)
        for k in range(i1 - 1, max(-1, i1 - 7), -1):
            if (vis.index[i1] - vis.index[k]).total_seconds() > 360:
                break
            v = float(vis[prior_col].iloc[k])
            beyond = (v >= neck - near_tol) if up else (v <= neck + near_tol)
            if beyond and abs(v - b1_y) <= 2.0 * max(depth, 1e-9):
                l_idx, l_y = k, v
                break
        shape = {
            "l": l_idx, "b1": i1, "p": ip, "b2": i2, "r": r_idx,
            "l_y": l_y, "b1_y": b1_y, "p_y": neck, "b2_y": b2_y, "r_y": r_y,
            "depth": depth,
        }
        entry = r_y
        dirn = 1.0 if up else -1.0
        stop = entry - dirn * 0.5 * depth
        tgt = entry + dirn * depth
        levels = [
            {"label": "NECKLINE", "value": neck},
            {"label": "ENTRY", "value": entry},
            {"label": "STOP", "value": stop},
            {"label": "TGT 1R", "value": tgt},
        ]
        break
    return {"candles": candles, "shape": shape, "levels": levels}


def _run_registered_detectors(
    df: pd.DataFrame,
    symbol: str,
    timeframe: str,
    group: str,
    specific: Optional[str],
) -> List[Dict[str, Any]]:
    detector_common = _get_detector_registry()
    from chart_patterns.timeframes import get_timeframe

    try:
        spec = get_timeframe(timeframe)
        min_bars = spec.min_bars
    except Exception:
        min_bars = 0

    if specific:
        selected = [
            (pid, fn) for pid, fn in detector_common.DETECTORS if pid == specific
        ]
    elif group == "common_scoring":
        selected = list(detector_common.DETECTORS)
    else:
        selected = []
        for pid, fn in detector_common.DETECTORS:
            module_name = fn.__module__.rsplit(".", 1)[-1]
            if _MODULE_TO_GROUP.get(module_name) == group:
                selected.append((pid, fn))

    ctx = {
        "symbol": symbol,
        "timeframe": timeframe,
        "min_bars": min_bars,
    }
    market_token = detector_common.set_market(
        "usa" if _is_us_futures_symbol(symbol) else "india"
    )
    hits: List[Dict[str, Any]] = []
    try:
        for pid, detect in selected:
            try:
                produced = detect(df, ctx) or []
            except Exception:
                logger.exception(
                    "Pattern preview detector failed (pattern=%s symbol=%s timeframe=%s)",
                    pid,
                    symbol,
                    timeframe,
                )
                continue
            for hit in produced:
                if hit is None:
                    continue
                try:
                    if hasattr(hit, "symbol") and not getattr(hit, "symbol", ""):
                        hit.symbol = symbol
                    if hasattr(hit, "timeframe") and not getattr(hit, "timeframe", ""):
                        hit.timeframe = timeframe
                except Exception:
                    pass
                converted = _pattern_hit_to_dict(hit, df, symbol)
                converted.setdefault("pattern_id", pid)
                hits.append(converted)
    finally:
        detector_common.reset_market(market_token)
    return hits


def _run_wm_structure(
    df: pd.DataFrame, symbol: str, timeframe: str
) -> List[Dict[str, Any]]:
    from chart_patterns.detectors.structure import enumerate_structural_patterns

    try:
        records = enumerate_structural_patterns(df, timeframe=timeframe) or []
    except Exception:
        logger.exception(
            "W/M structure preview failed (symbol=%s timeframe=%s)", symbol, timeframe
        )
        return []
    hits: List[Dict[str, Any]] = []
    for rec in records:
        try:
            data = rec.to_dict() if hasattr(rec, "to_dict") else asdict(rec)
        except Exception:
            data = dict(vars(rec))
        time_value = None
        breakout = data.get("breakout")
        if isinstance(breakout, int) and not isinstance(breakout, bool):
            if 0 <= breakout < len(df):
                time_value = _to_ist_iso(df.index[breakout])
        if time_value is None:
            time_value = _to_ist_iso(data.get("t_breakout"))
        if time_value is None and not df.empty:
            time_value = _to_ist_iso(df.index[-1])
        price = _safe_price(data.get("neckline"))
        if price is None:
            price = _safe_price(data.get("base"))
        if price is None and not df.empty:
            ref_idx = breakout if (
                isinstance(breakout, int)
                and not isinstance(breakout, bool)
                and 0 <= breakout < len(df)
            ) else -1
            price = _safe_price(df["close"].iloc[ref_idx])
        kind = str(data.get("kind") or "").upper()
        data["symbol"] = symbol
        data["time"] = time_value
        data["price"] = price
        data.setdefault("pattern_id", f"wm_{kind.lower()}" if kind else "wm_structure")
        data.setdefault("pattern_name", f"{kind} Structure" if kind else "W/M Structure")
        data.setdefault("family", "wm_structure")
        data.setdefault("direction", "bullish" if kind == "W" else "bearish")
        hits.append(_json_safe(data))
    return hits


def _run_quality_tiers(
    df: pd.DataFrame, symbol: str, timeframe: str
) -> List[Dict[str, Any]]:
    from chart_patterns.local_wm import scan_local_wm

    try:
        records = scan_local_wm(df, timeframe) or []
    except Exception:
        logger.exception(
            "Quality tier preview failed (symbol=%s timeframe=%s)", symbol, timeframe
        )
        return []
    hits: List[Dict[str, Any]] = []
    for rec in records:
        data = dict(rec)
        conf_idx = data.get("conf_idx", data.get("conf"))
        time_value = None
        if isinstance(conf_idx, int) and not isinstance(conf_idx, bool):
            if 0 <= conf_idx < len(df):
                time_value = _to_ist_iso(df.index[conf_idx])
        if time_value is None:
            time_value = _to_ist_iso(data.get("conf_time"))
        data["symbol"] = symbol
        data["time"] = time_value
        data["price"] = _safe_price(data.get("conf_close"))
        hits.append(_json_safe(data))
    return hits


def _run_pre_market(
    df: pd.DataFrame, symbol: str, timeframe: str
) -> List[Dict[str, Any]]:
    module = _import_group_module("pre_market")
    last_close = _safe_price(df["close"].iloc[-1])
    if last_close is None:
        return []
    detect = getattr(module, "detect_pre_formation", None)
    if not callable(detect):
        return []
    lookback = int(getattr(module, "PRE_LOOKBACK_BARS", 20))
    try:
        pre = detect(df, ltp=last_close, lookback=lookback)
    except TypeError:
        pre = detect(df, ltp=last_close)
    except Exception:
        logger.exception(
            "Pre-market preview failed (symbol=%s timeframe=%s)", symbol, timeframe
        )
        return []
    if pre is None:
        return []
    kind = str(getattr(pre, "kind", "") or "")
    hit = {
        "symbol": symbol,
        "time": _to_ist_iso(df.index[-1]),
        "price": _safe_price(getattr(pre, "p", None)),
        "pattern_id": "pre_market",
        "pattern_name": "Pre-Market W/M Watch",
        "family": "pre_market",
        "direction": "bullish" if kind == "W" else "bearish",
        "kind": kind,
        "b1": getattr(pre, "b1", None),
        "p": getattr(pre, "p", None),
        "b2": getattr(pre, "b2", None),
        "l": getattr(pre, "l", None),
        "depth": getattr(pre, "depth", None),
        "atr": getattr(pre, "atr", None),
        "ltp": getattr(pre, "ltp", last_close),
        "b1_ts": _to_ist_iso(getattr(pre, "b1_ts", None)),
    }
    return [_json_safe(hit)]


def _detect_preview(
    df: pd.DataFrame,
    *,
    symbol: str,
    timeframe: str,
    pattern_key: str,
    params_used: Dict[str, Any],
) -> List[Dict[str, Any]]:
    """Run the preview detector for one resolved pattern/group key."""
    if df is None or df.empty:
        return []
    group, specific = _resolve_pattern_key(pattern_key)
    if group is None:
        return []
    if group == "chart_geometry":
        return []
    if group == "wm_structure":
        return _run_wm_structure(df, symbol, timeframe)
    if group == "quality_tiers":
        return _run_quality_tiers(df, symbol, timeframe)
    if group == "pre_market":
        return _run_pre_market(df, symbol, timeframe)
    return _run_registered_detectors(df, symbol, timeframe, group, specific)


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@router.get(
    "/pattern-params/meta",
    summary="Canonical symbols and timeframes for the admin pattern-parameter studio",
)
def get_pattern_params_meta(current_user=Depends(get_current_user)):
    """Expose canonical symbols and TFs from existing app registries."""
    _require_admin(current_user)
    from chart_patterns.timeframes import TIMEFRAMES
    from chart_patterns.indices import INDEX_KEYS
    from api.reports_api.movers import NIFTY50_WEIGHTS

    timeframes = [
        {"id": tf.id, "label": tf.label, "minutes": tf.minutes,
         "native": tf.native, "source_tf": tf.source_tf}
        for tf in TIMEFRAMES
    ]
    keys: Dict[str, Dict[str, Any]] = {
        sym: {"instrument_key": key, "universe": "india", "segment": "index"}
        for sym, key in INDEX_KEYS.items()
        if sym in ("NIFTY", "SENSEX", "BANKNIFTY")
    }
    for sym in sorted(NIFTY50_WEIGHTS, key=lambda s: -NIFTY50_WEIGHTS[s]):
        keys.setdefault(sym, {"universe": "india", "segment": "NSE_EQ"})
    for sym in ("MNQ=F", "MGC=F", "CL=F", "MES=F", "M6E1"):
        keys[sym] = {"universe": "us",
                     "segment": "quote-only" if sym == "M6E1" else "future"}
    ordered = sorted(keys.items(), key=lambda kv: (kv[1]["universe"] != "india", kv[0]))
    return {
        "symbols": [sym for sym, _ in ordered],
        "symbol_details": [
            {"symbol": sym, "label": sym, "universe": meta["universe"],
             "segment": meta["segment"], "instrument_key": meta.get("instrument_key")}
            for sym, meta in ordered
        ],
        "timeframes": timeframes,
    }


@router.get(
    "/pattern-params/telegram-alerts",
    summary="Read Telegram W/M alert hits for NIFTY or SENSEX",
)
def get_telegram_alerts(
    symbol: str = Query(..., description="NIFTY or SENSEX"),
    since: Optional[str] = None,
    until: Optional[str] = None,
    current_user=Depends(get_current_user),
):
    _require_admin(current_user)
    sym = str(symbol or "").strip().upper()
    if sym not in ("NIFTY", "SENSEX"):
        raise HTTPException(status_code=400, detail="symbol must be NIFTY or SENSEX")
    adapter = _load_telegram_wm_adapter()
    try:
        alerts = adapter.load_telegram_alerts(symbols=[sym], since=since, until=until)
    except Exception:
        logger.exception("Telegram W/M alert read failed for %s", sym)
        raise HTTPException(
            status_code=502, detail="Telegram W/M alerts could not be loaded."
        ) from None
    hits = _json_safe(adapter.to_preview_hits(alerts))
    return {"symbol": sym, "count": len(hits), "hits": hits}


@router.get(
    "/pattern-params",
    response_model=PatternParamsResponse,
    summary="Get pattern parameter catalog and saved overrides",
)
def get_pattern_params(current_user=Depends(get_current_user)):
    _require_admin(current_user)
    return {
        "catalog": _get_catalog(),
        "overrides": _load_overrides(),
    }


@router.put(
    "/pattern-params",
    response_model=SaveOverridesResponse,
    summary="Validate, merge and save pattern parameter overrides",
)
def put_pattern_params(
    payload: SaveOverridesRequest,
    current_user=Depends(get_current_user),
):
    _require_admin(current_user)
    catalog = _get_catalog()
    cleaned = _validate_nested_overrides(payload.overrides or {}, catalog)
    with _OVERRIDES_LOCK:
        existing = _load_overrides()
        merged: Dict[str, Dict[str, Any]] = {
            k: dict(v) for k, v in existing.items() if isinstance(v, dict)
        }
        for group, values in cleaned.items():
            target = merged.setdefault(group, {})
            target.update(values)
        _save_overrides(merged)
    return {"ok": True, "overrides": merged}


@router.delete(
    "/pattern-params",
    response_model=SaveOverridesResponse,
    summary="Clear all saved pattern parameter overrides",
)
def delete_pattern_params(current_user=Depends(get_current_user)):
    _require_admin(current_user)
    with _OVERRIDES_LOCK:
        _save_overrides({})
    return {"ok": True, "overrides": {}}


@router.post(
    "/pattern-params/preview",
    response_model=PreviewResponse,
    summary="Causally preview a pattern parameter set on one symbol/timeframe",
)
def preview_pattern_params(
    payload: PreviewRequest,
    current_user=Depends(get_current_user),
):
    _require_admin(current_user)

    symbol = str(payload.symbol or "").strip().upper()
    if not symbol:
        raise HTTPException(status_code=400, detail="symbol is required")

    timeframe_raw = str(payload.timeframe or "").strip()
    try:
        from chart_patterns.timeframes import get_timeframe

        spec = get_timeframe(timeframe_raw)
    except (ValueError, TypeError):
        raise HTTPException(
            status_code=400, detail=f"Unknown timeframe: {timeframe_raw!r}"
        ) from None

    source_mode = str(payload.source or "").strip().lower()
    if source_mode and source_mode != "telegram":
        raise HTTPException(
            status_code=400, detail=f"Unsupported preview source: {payload.source!r}"
        )
    if source_mode == "telegram" and symbol not in ("NIFTY", "SENSEX"):
        raise HTTPException(
            status_code=400,
            detail="Telegram alerts are only available for NIFTY and SENSEX",
        )

    pattern_key_raw = str(payload.pattern_key or "").strip()
    group, specific = _resolve_pattern_key(pattern_key_raw)
    if group is None:
        raise HTTPException(
            status_code=400, detail=f"Unknown pattern_key: {payload.pattern_key!r}"
        )
    if source_mode == "telegram" and (
        group != "wm_structure" or specific is not None
    ):
        raise HTTPException(
            status_code=400,
            detail="Telegram preview requires the wm_structure pattern family",
        )

    as_of_ts = _parse_as_of(payload.as_of)
    request_as_of = _canonical_as_of_input(payload.as_of, as_of_ts)

    if source_mode == "telegram":
        raw_frame, _source = _fetch_preview_candles(symbol, request_as_of)
        frame = _normalize_frame(raw_frame, naive_tz=_IST, target_tz=_IST)
        if as_of_ts is not None and not frame.empty:
            frame = frame[frame.index <= as_of_ts]
        tf_frame = _resample_causal(frame, spec.minutes)
        adapter = _load_telegram_wm_adapter()
        alerts = adapter.load_telegram_alerts(symbols=[symbol], until=request_as_of)
        hits = _json_safe(adapter.to_preview_hits(alerts))
        if as_of_ts is not None:
            causal_hits = []
            for hit in hits:
                if not isinstance(hit, dict):
                    continue
                decision_raw = hit.get("decision_ts") or hit.get("time")
                alert_raw = hit.get("alert_ts_ist")
                if decision_raw is None or alert_raw is None:
                    continue
                try:
                    decision_ts = pd.Timestamp(_to_ist_iso(decision_raw))
                    alert_ts = pd.Timestamp(_to_ist_iso(alert_raw))
                except (TypeError, ValueError):
                    continue
                if pd.isna(decision_ts) or pd.isna(alert_ts):
                    continue
                if decision_ts <= as_of_ts and alert_ts <= as_of_ts:
                    causal_hits.append(hit)
            hits = causal_hits
        chart_frame, chart_hits = _telegram_preview_chart(tf_frame, hits)
        return {
            "count": len(hits),
            "hits": hits,
            "params_used": {},
            "source": "telegram-wm-alerts",
            **_preview_chart_payload(chart_frame, chart_hits),
        }

    catalog = _get_catalog()
    params = catalog[group]["params"]
    overrides = _normalize_preview_overrides(
        payload.overrides, group, pattern_key_raw, catalog
    )
    params_used: Dict[str, Any] = {
        key: copy.deepcopy(entry.get("current"))
        for key, entry in params.items()
    }
    params_used.update(overrides)

    raw_frame, source = _fetch_preview_candles(symbol, request_as_of)

    frame = _normalize_frame(raw_frame, naive_tz=_IST, target_tz=_IST)
    if as_of_ts is not None and not frame.empty:
        frame = frame[frame.index <= as_of_ts]
    if frame.empty:
        return {
            "count": 0,
            "hits": [],
            "params_used": _json_safe(params_used),
            "source": source,
            **_preview_chart_payload(frame, []),
        }

    tf_frame = _resample_causal(frame, spec.minutes)
    if tf_frame.empty:
        return {
            "count": 0,
            "hits": [],
            "params_used": _json_safe(params_used),
            "source": source,
            **_preview_chart_payload(tf_frame, []),
        }

    try:
        with _apply_overrides(group, overrides):
            result = _detect_preview(
                tf_frame,
                symbol=symbol,
                timeframe=spec.id,
                pattern_key=pattern_key_raw,
                params_used=params_used,
            )
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning(
            "Pattern preview detection failed for %s/%s (%s)",
            symbol,
            pattern_key_raw,
            type(exc).__name__,
        )
        raise HTTPException(
            status_code=500,
            detail="Pattern preview failed while running detection.",
        ) from None

    if isinstance(result, dict):
        raw_hits = result.get("hits", [])
    elif isinstance(result, tuple):
        raw_hits = result[0] if result else []
    else:
        raw_hits = result or []

    hits: List[Dict[str, Any]] = []
    last_bar_time = _to_ist_iso(tf_frame.index[-1]) if not tf_frame.empty else None
    for hit in raw_hits:
        if isinstance(hit, dict):
            candidate = _json_safe(hit)
            candidate.setdefault("symbol", symbol)
            if candidate.get("time") is not None:
                candidate["time"] = _to_ist_iso(candidate["time"])
            if not candidate.get("time"):
                candidate["time"] = last_bar_time
            candidate.setdefault("price", None)
        else:
            candidate = _pattern_hit_to_dict(hit, tf_frame, symbol)
        if as_of_ts is not None and not _hit_at_or_before(candidate, as_of_ts):
            continue
        hits.append(candidate)

    return {
        "count": len(hits),
        "hits": hits,
        "params_used": _json_safe(params_used),
        "source": source,
        **_preview_chart_payload(tf_frame, hits),
    }
