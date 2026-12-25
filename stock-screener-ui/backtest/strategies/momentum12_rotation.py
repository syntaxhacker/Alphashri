"""Portfolio-level 12-month momentum top-K rotation (validated 6Y alpha).

Ranks the NIFTY50 universe by trailing 252-session return skipping the last 5
sessions, rebalances every 5 trading days into the top K names at full-capital
equal weight, with no regime gate.
"""

from __future__ import annotations

from typing import Any, Dict, List

import numpy as np

from .base import StrategyParam

STRATEGY_ID = "momentum12_rotation"
GATE_OPTIONS = ("none", "pos", "all")

_PARAMS = (
    StrategyParam(key="lookback_days", label="Momentum Lookback (sessions)",
                  type="number", default=252, min=20, max=756, step=1),
    StrategyParam(key="skip_days", label="Skip Most Recent Sessions",
                  type="number", default=5, min=0, max=60, step=1),
    StrategyParam(key="rebalance_every", label="Rebalance Every (sessions)",
                  type="number", default=5, min=1, max=252, step=1),
    StrategyParam(key="top_k", label="Top K Holdings",
                  type="number", default=10, min=1, max=50, step=1),
    StrategyParam(key="gate", label="Momentum Gate",
                  type="select", default="none", options=list(GATE_OPTIONS)),
    StrategyParam(key="risk_adjusted", label="Risk-Adjusted Momentum",
                  type="boolean", default=False),
    StrategyParam(key="capital_per_symbol", label="Initial Capital per Symbol (INR)",
                  type="number", default=100_000.0, min=10_000, max=10_000_000, step=10_000),
    StrategyParam(key="include_costs", label="Include Trading Costs",
                  type="boolean", default=True),
)
DEFAULTS: Dict[str, Any] = {p.key: p.default for p in _PARAMS}

STRATEGY_SPEC = {
    "id": STRATEGY_ID,
    "name": "12M Momentum Top-K Rotation",
    "description": (
        "Trailing 252-session return skipping the last 5 sessions, rebalanced "
        "every 5 sessions into the top 10 names at full-capital equal weight."
    ),
    "mode": "topk",
    "metric_convention": "trading_bars",
    "params": [p.to_dict() for p in _PARAMS],
}


def _int_or_default(raw, default, lo, hi):
    try:
        val = int(raw)
    except (TypeError, ValueError, OverflowError):
        return default
    return val if lo <= val <= hi else default


class Momentum12RotationStrategy:
    """Declarative parameter contract and causal top-K signal matrix."""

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
        lookback = _int_or_default(params.get("lookback_days"), DEFAULTS["lookback_days"], 20, 756)
        skip = _int_or_default(params.get("skip_days"), DEFAULTS["skip_days"], 0, 60)
        freq = _int_or_default(params.get("rebalance_every"), DEFAULTS["rebalance_every"], 1, 252)
        top_k = _int_or_default(params.get("top_k"), DEFAULTS["top_k"], 1, 50)
        if str(params.get("lookback_days", DEFAULTS["lookback_days"])) != str(lookback):
            errors.append("lookback_days must be an integer between 20 and 756")
        if str(params.get("skip_days", DEFAULTS["skip_days"])) != str(skip):
            errors.append("skip_days must be an integer between 0 and 60")
        if str(params.get("rebalance_every", DEFAULTS["rebalance_every"])) != str(freq):
            errors.append("rebalance_every must be an integer between 1 and 252")
        if str(params.get("top_k", DEFAULTS["top_k"])) != str(top_k):
            errors.append("top_k must be an integer between 1 and 50")
        if params.get("gate", DEFAULTS["gate"]) not in GATE_OPTIONS:
            errors.append(f"gate must be one of {', '.join(GATE_OPTIONS)}")
        return errors

    def resolve_params(self, params: Dict[str, Any] | None = None) -> Dict[str, Any]:
        params = params or {}
        return {
            "lookback_days": _int_or_default(params.get("lookback_days"), DEFAULTS["lookback_days"], 20, 756),
            "skip_days": _int_or_default(params.get("skip_days"), DEFAULTS["skip_days"], 0, 60),
            "rebalance_every": _int_or_default(params.get("rebalance_every"), DEFAULTS["rebalance_every"], 1, 252),
            "top_k": _int_or_default(params.get("top_k"), DEFAULTS["top_k"], 1, 50),
            "gate": params.get("gate", DEFAULTS["gate"]),
            "risk_adjusted": bool(params.get("risk_adjusted", DEFAULTS["risk_adjusted"])),
            "capital_per_symbol": float(params.get("capital_per_symbol", DEFAULTS["capital_per_symbol"])),
            "include_costs": bool(params.get("include_costs", DEFAULTS["include_costs"])),
        }


def signal_matrix(closes: np.ndarray, params: Dict[str, Any]):
    """Causal (score, raw momentum) matrices; row t uses closes at indices <= t."""
    cfg = Momentum12RotationStrategy().resolve_params(params)
    lb, skip = cfg["lookback_days"], cfg["skip_days"]
    t_count, n_syms = closes.shape
    rets = np.full_like(closes, np.nan)
    rets[1:] = closes[1:] / np.where(closes[:-1] > 0, closes[:-1], np.nan) - 1.0
    score = np.full((t_count, n_syms), np.nan)
    mom = np.full((t_count, n_syms), np.nan)
    for t in range(lb + skip + 1, t_count):
        a, b = t - lb - skip, t - skip
        w = rets[a + 1: b + 1]
        ok = np.all(np.isfinite(w), axis=0) & np.isfinite(closes[a]) & np.isfinite(closes[b])
        m = np.where(ok, closes[b] / np.where(closes[a] > 0, closes[a], np.nan) - 1.0, np.nan)
        mom[t] = m
        if cfg["risk_adjusted"]:
            vol = np.std(w, axis=0, ddof=1)
            score[t] = np.where(ok & (vol > 1e-4), m / np.maximum(vol, 1e-4) * np.sqrt(252.0), np.nan)
        else:
            score[t] = m
    return score, mom


def rebalance_indices(t_count: int, params: Dict[str, Any]) -> List[int]:
    cfg = Momentum12RotationStrategy().resolve_params(params)
    warmup = cfg["lookback_days"] + cfg["skip_days"] + 1
    freq = cfg["rebalance_every"]
    return [i for i in range(freq - 1, t_count, freq) if i >= warmup and i < t_count - 1]
