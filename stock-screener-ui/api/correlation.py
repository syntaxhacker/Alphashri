"""
Correlation API — compute pairwise Pearson correlation of stock returns
and normalized price overlays for a set of symbols.
"""

import asyncio
import math
from datetime import datetime, timedelta
from pathlib import Path
from typing import Literal, Optional

import numpy as np
import pandas as pd
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from api.auth import get_current_user
from config import IST
from api.upstox_token import get_upstox_token
from api.utils import (
    make_cache_helpers,
    _compute_pearson_correlation_matrix,
)


router = APIRouter(prefix="/api/correlation", tags=["correlation"])

CACHE_DIR = Path(__file__).parent.parent / "experiments" / "data" / "correlation_cache"
CACHE_TTL_SECONDS = 300  # 5 minutes
MAX_SYMBOLS = 20


# ===== Typed request/response contract (frozen, lane26) =====

class CorrelationRequest(BaseModel):
    symbols: list[str] = Field(default_factory=list)
    timeframe: str = "daily"
    period: float = 30
    period_unit: str = "days"


class NormalizedPoint(BaseModel):
    timestamp: str
    value: Optional[float] = None


class CorrelationMeta(BaseModel):
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    data_points: int = 0
    timeframe: str = "daily"


class CorrelationResponse(BaseModel):
    symbols: list[str]
    dropped_symbols: list[str] = Field(default_factory=list)
    matrix: list[list[Optional[float]]]
    pair_counts: list[list[Optional[int]]] = Field(default_factory=list)
    normalized: dict[str, list[NormalizedPoint]] = Field(default_factory=dict)
    method: Literal["log-returns"] = "log-returns"
    cached: bool = False
    warning: Optional[str] = None
    meta: CorrelationMeta = Field(default_factory=CorrelationMeta)


def _make_cache_key(symbols: list[str], timeframe: str, period: int, period_unit: str) -> str:
    sym = "_".join(sorted(s.upper() for s in symbols))
    return f"{sym}_{timeframe}_{period}_{period_unit}"


# Use factory to bind shared cache helpers (eliminates duplicate wrapper fns vs sector.py)
_get_cache_path, _get_cache_meta_path, _read_cache, _write_cache = make_cache_helpers(
    CACHE_DIR, CACHE_TTL_SECONDS
)


# ===== Data fetching =====

def _to_ist_frame(df: Optional[pd.DataFrame]) -> Optional[pd.DataFrame]:
    """Keep the response's timestamps in the exchange wall clock.

    ``market_feed`` returns UTC. Correlation math is tz-safe, but the
    normalized overlay and ``meta`` dates are user-visible; the retired fetch
    returned IST, so convert back before returning.
    """
    if df is None or getattr(df, "empty", True):
        return df
    index = getattr(df, "index", None)
    if getattr(index, "tz", None) is None:
        return df
    out = df.copy()
    out.index = index.tz_convert(IST)
    return out


async def _fetch_symbol_data(
    symbol: str, timeframe: str, period: int, period_unit: str
) -> Optional[pd.DataFrame]:
    """Fetch OHLCV data for a single symbol through the gateway."""
    try:
        now = datetime.now(IST)
        to_date = now.strftime("%Y-%m-%d")
        if period_unit == "days":
            from_date = (now - timedelta(days=period)).strftime("%Y-%m-%d")
        else:
            from_date = (now - timedelta(minutes=period)).strftime("%Y-%m-%d")

        from market_feed import frame as feed_frame

        df = await asyncio.to_thread(
            feed_frame,
            symbol,
            "1D" if timeframe == "daily" else "1m",
            from_date=from_date,
            to_date=to_date,
            daily_only=timeframe == "daily",
        )
        return _to_ist_frame(df)
    except Exception:
        return None


# ===== Correlation computation =====

def _normalized_value(value, base) -> Optional[float]:
    """Percent change from ``base``; ``None`` when undefined (non-finite/zero base)."""
    try:
        v = float(value)
        b = float(base)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(v) or not math.isfinite(b) or b == 0:
        return None
    out = (v / b - 1) * 100
    return round(out, 4) if math.isfinite(out) else None


def _pair_counts(dfs: dict[str, pd.DataFrame], symbols: list[str]) -> list[list[int]]:
    """Per-pair common observations: ``|index_i ∩ index_j|`` close observations."""
    indices = [dfs[s].index for s in symbols]
    return [
        [len(indices[i].intersection(indices[j])) for j in range(len(symbols))]
        for i in range(len(symbols))
    ]


def _undefined_mask(dfs: dict[str, pd.DataFrame], symbols: list[str], common_index) -> list[bool]:
    """Series whose log-returns are undefined for Pearson (our post-processing).

    ``api.utils`` applies ``nan_to_num`` so a legit 0.0 and an undefined
    correlation are indistinguishable in its output — the mask is therefore
    recomputed here from the aligned closes: any non-finite log-return
    (nonpositive/NaN close) or zero-variance returns (constant series)
    makes every pair involving that series undefined.
    """
    try:
        close_matrix = np.column_stack([
            dfs[s].loc[common_index, "close"].to_numpy(dtype=float) for s in symbols
        ])
    except Exception:
        return [True] * len(symbols)
    with np.errstate(invalid="ignore", divide="ignore"):
        returns = np.diff(np.log(close_matrix), axis=0)
    undefined = []
    for col in range(returns.shape[1]) if returns.ndim == 2 else []:
        series = returns[:, col]
        undefined.append(
            len(series) == 0
            or not np.all(np.isfinite(series))
            or not math.isfinite(float(np.std(series)))
            or float(np.std(series)) == 0.0
        )
    return undefined


def _compute_correlation(
    dfs: dict[str, pd.DataFrame], timeframe: str = "daily"
) -> tuple[Optional[list[list[Optional[float]]]], Optional[list[str]], Optional[dict[str, list[dict]]], Optional[dict]]:
    """
    Compute Pearson correlation matrix on close-to-close returns
    and normalized price series for overlay chart.

    Returns: (matrix, symbols, normalized, meta) or (None, None, None, None) on failure.
    Undefined correlations are ``None`` cells, never ``nan_to_num`` 0.0.
    """
    if not dfs:
        return None, None, None, None

    valid_symbols = [s for s, df in dfs.items() if df is not None and not df.empty and "close" in df.columns]
    if len(valid_symbols) < 2:
        if len(valid_symbols) == 1:
            s = valid_symbols[0]
            df = dfs[s]
            idx = df.index
            start_date = idx[0].isoformat() if hasattr(idx[0], "isoformat") else str(idx[0])
            end_date = idx[-1].isoformat() if hasattr(idx[-1], "isoformat") else str(idx[-1])
            base = df["close"].iloc[0]
            normalized = {
                s: [
                    {"timestamp": (i.isoformat() if hasattr(i, "isoformat") else str(i)),
                     "value": _normalized_value(v, base)}
                    for i, v in zip(idx, df["close"])
                ]
            }
            return [[1.0]], [s], normalized, {
                "start_date": start_date,
                "end_date": end_date,
                "data_points": len(df),
                "timeframe": timeframe,
            }
        return None, None, None, None

    # Use shared implementation for alignment + corr matrix (dedups vs sector.py)
    corr_list, _, all_indices = _compute_pearson_correlation_matrix(
        {s: dfs[s] for s in valid_symbols}
    )
    if corr_list is None or all_indices is None:
        return None, None, None, None

    undefined = _undefined_mask(dfs, valid_symbols, all_indices)
    matrix: list[list[Optional[float]]] = [
        [
            None
            if undefined[i] or undefined[j] or not math.isfinite(float(v))
            else float(v)
            for j, v in enumerate(row)
        ]
        for i, row in enumerate(corr_list)
    ]

    normalized = {}
    for s in valid_symbols:
        df_aligned = dfs[s].loc[all_indices]
        base = df_aligned["close"].iloc[0]
        normalized[s] = [
            {
                "timestamp": (i.isoformat() if hasattr(i, "isoformat") else str(i)),
                "value": _normalized_value(v, base),
            }
            for i, v in zip(all_indices, df_aligned["close"])
        ]

    start_date = all_indices[0].isoformat() if hasattr(all_indices[0], "isoformat") else str(all_indices[0])
    end_date = all_indices[-1].isoformat() if hasattr(all_indices[-1], "isoformat") else str(all_indices[-1])

    meta = {
        "start_date": start_date,
        "end_date": end_date,
        "data_points": len(all_indices),
        "timeframe": timeframe,
    }

    return matrix, valid_symbols, normalized, meta


def _reorder_cached_payload(
    cached: dict, requested_symbols: list[str], timeframe: str
) -> Optional[CorrelationResponse]:
    """Reorder a cached payload to REQUESTED order, or ``None`` to recompute.

    The cache key sorts symbols, so the stored matrix follows the order of
    the request that populated it; serving it verbatim would mislabel rows
    for a same-set/different-order request. Legacy payloads without
    ``pair_counts``/``method`` are treated as misses and recomputed.
    """
    try:
        stored_symbols = cached.get("symbols")
        matrix = cached.get("matrix")
        pair_counts = cached.get("pair_counts")
        if (
            not isinstance(stored_symbols, list)
            or not stored_symbols
            or not isinstance(matrix, list)
            or len(matrix) != len(stored_symbols)
            or not isinstance(pair_counts, list)
            or len(pair_counts) != len(stored_symbols)
            or cached.get("method", "log-returns") != "log-returns"
        ):
            return None
        stored_set = set(stored_symbols)
        response_symbols = [s for s in requested_symbols if s in stored_set]
        if not response_symbols:
            return None
        old_pos = {s: i for i, s in enumerate(stored_symbols)}
        order = [old_pos[s] for s in response_symbols]
        meta_old = cached.get("meta") or {}
        normalized_old = cached.get("normalized") or {}
        return CorrelationResponse(
            symbols=response_symbols,
            dropped_symbols=[s for s in requested_symbols if s not in stored_set],
            matrix=[[matrix[i][j] for j in order] for i in order],
            pair_counts=[[pair_counts[i][j] for j in order] for i in order],
            normalized={s: normalized_old.get(s, []) for s in response_symbols},
            method="log-returns",
            cached=True,
            warning=cached.get("warning"),
            meta=CorrelationMeta(
                start_date=meta_old.get("start_date"),
                end_date=meta_old.get("end_date"),
                data_points=int(meta_old.get("data_points") or 0),
                timeframe=meta_old.get("timeframe") or timeframe,
            ),
        )
    except (TypeError, ValueError, AttributeError, IndexError, KeyError):
        return None


# ===== Endpoint =====

@router.post("/", response_model=CorrelationResponse)
async def compute_correlation(body: CorrelationRequest, user=Depends(get_current_user)) -> CorrelationResponse:
    timeframe = body.timeframe
    period = body.period
    period_unit = body.period_unit

    cleaned = [s.strip().upper() for s in (body.symbols or []) if isinstance(s, str) and s.strip()]
    symbols: list[str] = []
    seen: set[str] = set()
    for s in cleaned:
        if s not in seen:
            seen.add(s)
            symbols.append(s)
    if not symbols:
        raise HTTPException(status_code=400, detail="symbols list must not be empty")

    if len(symbols) > MAX_SYMBOLS:
        raise HTTPException(status_code=400, detail=f"symbols list must contain at most {MAX_SYMBOLS} symbols")

    if timeframe not in ("daily", "intraday"):
        raise HTTPException(status_code=400, detail="timeframe must be 'daily' or 'intraday'")

    if period_unit not in ("days", "minutes"):
        raise HTTPException(status_code=400, detail="period_unit must be 'days' or 'minutes'")

    if not isinstance(period, (int, float)) or isinstance(period, bool) or not math.isfinite(period) or period <= 0:
        raise HTTPException(status_code=400, detail="period must be a positive number")

    cache_key = _make_cache_key(symbols, timeframe, int(period), period_unit)
    cached = await asyncio.to_thread(_read_cache, cache_key)
    if cached is not None:
        reordered = _reorder_cached_payload(cached, symbols, timeframe)
        if reordered is not None:
            return reordered

    # Fail fast with the one truthful credential error; the gateway resolves
    # and caches the actual client when no client is cached yet.
    get_upstox_token()

    fetch_tasks = [
        _fetch_symbol_data(sym, timeframe, int(period), period_unit)
        for sym in symbols
    ]
    results = await asyncio.gather(*fetch_tasks)

    dfs = {sym: df for sym, df in zip(symbols, results)}

    matrix, valid_symbols, normalized, meta = await asyncio.to_thread(
        _compute_correlation, dfs, timeframe=timeframe
    )

    if matrix is None or valid_symbols is None:
        return CorrelationResponse(
            symbols=[],
            dropped_symbols=list(symbols),
            matrix=[],
            pair_counts=[],
            normalized={},
            method="log-returns",
            cached=False,
            warning="Insufficient overlapping data to compute correlation",
            meta=CorrelationMeta(
                start_date=None, end_date=None, data_points=0, timeframe=timeframe
            ),
        )

    valid_set = set(valid_symbols)
    response = CorrelationResponse(
        symbols=valid_symbols,
        dropped_symbols=[s for s in symbols if s not in valid_set],
        matrix=matrix,
        pair_counts=_pair_counts(dfs, valid_symbols),
        normalized=normalized or {},
        method="log-returns",
        cached=False,
        meta=meta or {},
    )

    await asyncio.to_thread(_write_cache, cache_key, response.model_dump())

    return response
