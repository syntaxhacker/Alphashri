"""Portfolio-level drawdown dip-band exposure strategy (validated 6Y alpha).

100% equal-weight NIFTY50 exposure normally; 0% cash while the equal-weight
basket's drawdown from its trailing ``peak_window``-session peak lies in
``[dip_low_pct, dip_high_pct)``. Re-enter at full exposure on recovery
(dd < dip_low_pct) or capitulation (dd >= dip_high_pct).
"""

from __future__ import annotations

from typing import Any, Dict, List

import numpy as np
import pandas as pd

from .base import StrategyParam

STRATEGY_ID = "dd_dip_band"
REBALANCE_OPTIONS = ("daily", "weekly", "biweekly", "monthly", "quarterly")

_PARAMS = (
    StrategyParam(key="peak_window", label="Drawdown Peak Window (sessions)",
                  type="number", default=120, min=20, max=500, step=10),
    StrategyParam(key="dip_low_pct", label="Dip Band Lower %",
                  type="number", default=2.0, min=0.0, max=50.0, step=0.5),
    StrategyParam(key="dip_high_pct", label="Dip Band Upper %",
                  type="number", default=6.0, min=0.0, max=100.0, step=0.5),
    StrategyParam(key="cash_exposure_pct", label="Exposure Inside Dip Band %",
                  type="number", default=0.0, min=0.0, max=100.0, step=5.0),
    StrategyParam(key="rebalance", label="Rebalance Schedule",
                  type="select", default="monthly", options=list(REBALANCE_OPTIONS)),
    StrategyParam(key="band", label="Min Exposure Delta to Trade",
                  type="number", default=0.0, min=0.0, max=1.0, step=0.01),
    StrategyParam(key="capital_per_symbol", label="Initial Capital per Symbol (INR)",
                  type="number", default=100_000.0, min=10_000, max=10_000_000, step=10_000),
    StrategyParam(key="include_costs", label="Include Trading Costs",
                  type="boolean", default=True),
)
DEFAULTS: Dict[str, Any] = {p.key: p.default for p in _PARAMS}

STRATEGY_SPEC = {
    "id": STRATEGY_ID,
    "name": "DD Dip Band (Equal-Weight Exposure)",
    "description": (
        "Equal-weight NIFTY50 basket at 100% exposure, moving to cash when the "
        "basket drawdown from its trailing 120-session peak is in [2%, 6%); "
        "month-start rebalance."
    ),
    "mode": "exposure",
    "metric_convention": "calendar",
    "params": [p.to_dict() for p in _PARAMS],
}


def _number(raw, default, lo, hi):
    try:
        val = float(raw)
    except (TypeError, ValueError, OverflowError):
        return default
    return val if math_isfinite(val) and lo <= val <= hi else default


def math_isfinite(val: float) -> bool:
    return np.isfinite(val)


class DdDipBandStrategy:
    """Declarative parameter contract and causal exposure schedule."""

    @classmethod
    def get_name(cls) -> str:
        return STRATEGY_SPEC["name"]

    @classmethod
    def get_description(cls) -> str:
        return STRATEGY_SPEC["description"]

    @classmethod
    def get_params(cls) -> List[StrategyParam]:
        return list(_PARAMS)

    def validate_params(self, params: Dict[str, Any]) -> List[str]:
        params = params or {}
        errors: List[str] = []
        peak = _number(params.get("peak_window"), DEFAULTS["peak_window"], 20, 500)
        low = _number(params.get("dip_low_pct"), DEFAULTS["dip_low_pct"], 0.0, 50.0)
        high = _number(params.get("dip_high_pct"), DEFAULTS["dip_high_pct"], 0.0, 100.0)
        cash_exp = _number(params.get("cash_exposure_pct"), DEFAULTS["cash_exposure_pct"], 0.0, 100.0)
        band = _number(params.get("band"), DEFAULTS["band"], 0.0, 1.0)
        if int(peak) != peak or peak < 20 or peak > 500:
            errors.append("peak_window must be an integer between 20 and 500")
        if low >= high:
            errors.append("dip_low_pct must be less than dip_high_pct")
        if params.get("rebalance", DEFAULTS["rebalance"]) not in REBALANCE_OPTIONS:
            errors.append(f"rebalance must be one of {', '.join(REBALANCE_OPTIONS)}")
        if band < 0 or band > 1:
            errors.append("band must be between 0 and 1")
        return errors

    def resolve_params(self, params: Dict[str, Any] | None = None) -> Dict[str, Any]:
        params = params or {}
        return {
            "peak_window": int(_number(params.get("peak_window"), DEFAULTS["peak_window"], 20, 500)),
            "dip_low_pct": _number(params.get("dip_low_pct"), DEFAULTS["dip_low_pct"], 0.0, 50.0),
            "dip_high_pct": _number(params.get("dip_high_pct"), DEFAULTS["dip_high_pct"], 0.0, 100.0),
            "cash_exposure_pct": _number(params.get("cash_exposure_pct"), DEFAULTS["cash_exposure_pct"], 0.0, 100.0),
            "rebalance": params.get("rebalance", DEFAULTS["rebalance"]),
            "band": _number(params.get("band"), DEFAULTS["band"], 0.0, 1.0),
            "capital_per_symbol": _number(params.get("capital_per_symbol"), DEFAULTS["capital_per_symbol"], 10_000, 10_000_000),
            "include_costs": bool(params.get("include_costs", DEFAULTS["include_costs"])),
        }


def schedule(idx: pd.DatetimeIndex, rebal: str) -> np.ndarray:
    """Boolean mask of causal bar-close rebalance decisions."""
    n = len(idx)
    if rebal == "daily":
        return np.ones(n, bool)
    if rebal == "weekly":
        wk = idx.isocalendar()
        key = wk["year"].to_numpy() * 100 + wk["week"].to_numpy()
    elif rebal == "biweekly":
        wk = idx.isocalendar()
        key = (wk["year"].to_numpy() * 100 + wk["week"].to_numpy()) // 2
    elif rebal == "monthly":
        key = idx.year.to_numpy() * 100 + idx.month.to_numpy()
    elif rebal == "quarterly":
        key = idx.year.to_numpy() * 100 + (idx.month.to_numpy() - 1) // 3
    else:
        raise ValueError(f"Unsupported rebalance schedule: {rebal}")
    return np.array([i == 0 or key[i] != key[i - 1] for i in range(n)], dtype=bool)


def desired_exposure(gross_basket: np.ndarray, idx: pd.DatetimeIndex,
                     params: Dict[str, Any]) -> tuple[np.ndarray, np.ndarray]:
    """Return (desired exposure per bar, rebalance mask) using basket history <= t."""
    cfg = DdDipBandStrategy().resolve_params(params)
    peak = pd.Series(gross_basket).rolling(cfg["peak_window"]).max().to_numpy()
    dd = np.maximum(0.0, 1.0 - gross_basket / np.where(peak > 0, peak, np.nan))
    low, high = cfg["dip_low_pct"] / 100.0, cfg["dip_high_pct"] / 100.0
    inside = np.isfinite(dd) & (dd >= low) & (dd < high)
    exposure = np.where(inside, cfg["cash_exposure_pct"] / 100.0, 1.0)
    return exposure, schedule(idx, cfg["rebalance"])
