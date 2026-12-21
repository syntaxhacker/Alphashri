"""
Sector API - FastAPI endpoints for sector-wise market analysis.

Aggregates data from TradingView to provide real-time sector performance,
technical strength, and top movers.
"""

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel
from typing import List, Dict, Optional, Any, Tuple, Union
import asyncio
import json
import logging
import threading
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
import requests

import config
from config import IST
from api.tv.cache import FrameDescriptor, invalidate, scan_frame_cached
from api.sector_universe import NIFTY_SECTOR_INDICES, US_SECTOR_ETFS
from api.upstox_token import get_upstox_token
from db.database import SessionLocal
from db.models.taxonomy import Theme, ThemeConstituent
from api.utils import (
    _to_float,
    make_cache_helpers,
    _compute_pearson_correlation_matrix,
)

import time  # for test patching symmetry

router = APIRouter(prefix="/api/sector", tags=["sector"])

logger = logging.getLogger(__name__)

class SectorItem(BaseModel):
    sector: str
    avg_change: float
    stock_count: int
    advances: int
    declines: int
    avg_rsi: float
    avg_adx: float
    top_movers: str
    # Snapshot diff vs the previous build for the same market (see
    # ``_apply_snapshot_delta``); null on the first poll after a restart.
    avg_change_delta: Optional[float] = None
    surging: bool = False

class StockMover(BaseModel):
    symbol: str
    change: float

class SectorResponse(BaseModel):
    sectors: List[SectorItem]
    top_stock_movers: List[StockMover]
    last_updated: datetime
    market: str


#: The dashboard's RSI/ADX sector view needs technicals the shared group frame
#: does not carry, so it keeps its own descriptor (and its own 15s cadence).
SECTOR_COLUMNS = (
    'name', 'close', 'change', 'sector', 'market_cap_basic', 'RSI', 'ADX',
)


def _market_filters(market: str) -> tuple:
    """TradingView filter dicts for a market's non-empty-sector universe."""
    filters = ({"left": "sector", "operation": "nequal", "right": ""},)
    if market == 'india':
        filters += (
            {"left": "market_cap_basic", "operation": "greater",
             "right": 5_000_000_000},
        )
    return filters


#: Every descriptor this module has asked the gateway for. ``clear_sector_cache``
#: invalidates exactly these (never another consumer's frames).
_sector_descriptors: set[FrameDescriptor] = set()


def _sector_descriptor(market: str, limit: int) -> FrameDescriptor:
    descriptor = FrameDescriptor(
        market=market,
        columns=SECTOR_COLUMNS,
        filters=_market_filters(market),
        sort="market_cap_basic",
        order="desc",
        limit=limit,
    )
    _sector_descriptors.add(descriptor)
    return descriptor


def _fetch_sector_data(market: str, limit: int, force: bool = False) -> pd.DataFrame:
    """Fetch the sector technical frame through the shared TV gateway.

    Must not be called directly in an async context. The gateway owns the TTL,
    singleflight and LRU; ``force`` bypasses freshness for the explicit refresh.
    """
    return scan_frame_cached(
        _sector_descriptor(market, limit),
        ttl_seconds=SECTOR_CACHE_TTL_SECONDS,
        force=force,
    )


# The TradingView scan below is the entire cost of this endpoint (~0.4-1.0s warm,
# multi-second bursts). The dashboard polls it, so cache the aggregated payload
# briefly and coalesce concurrent scans into a single upstream request.
SECTOR_CACHE_TTL_SECONDS = 15.0
SECTOR_CACHE_STALE_MAX_SECONDS = 300.0

_sector_cache: Dict[Tuple[str, int], Tuple[float, "SectorResponse"]] = {}
_sector_cache_locks: Dict[Tuple[str, int], asyncio.Lock] = {}

# Snapshot-diff state for ``avg_change_delta``/``surging``. This is ephemeral
# by design: a delta is only meaningful against the previous snapshot this
# process served, so it is kept in memory (never persisted) and resets to
# null on restart. Keyed by (market, classify, sector); classify is "sector"
# for GET /api/sector, mirroring the groups endpoint's classify vocabulary.
_SNAPSHOT_SURGE_THRESHOLD = 0.3
_SNAPSHOT_PREV_MAX_KEYS = 2048
_prev_snapshot_lock = threading.Lock()
_prev_snapshot_values: Dict[Tuple[str, str, str], float] = {}


def _apply_snapshot_delta(
    sectors: List[SectorItem], market: str, classify: str = "sector"
) -> None:
    """Stamp each item with its avg_change delta vs the previous snapshot.

    First sight of a (market, classify, sector) key keeps ``delta=None`` /
    ``surging=False``; later builds diff against the last value seen and flag
    ``|delta| >= 0.3``. Keys absent from the current snapshot are pruned for
    their (market, classify), and the map is cleared wholesale past the cap,
    so growth is bounded by the live sector count, not request history.
    """
    with _prev_snapshot_lock:
        seen = set()
        for item in sectors:
            key = (market, classify, item.sector)
            seen.add(key)
            current = float(item.avg_change)
            previous = _prev_snapshot_values.get(key)
            if previous is None:
                item.avg_change_delta = None
                item.surging = False
            else:
                delta = round(current - previous, 2)
                item.avg_change_delta = delta
                item.surging = abs(delta) >= _SNAPSHOT_SURGE_THRESHOLD
            _prev_snapshot_values[key] = current
        for key in tuple(_prev_snapshot_values):
            if key[0] == market and key[1] == classify and key not in seen:
                del _prev_snapshot_values[key]
        if len(_prev_snapshot_values) > _SNAPSHOT_PREV_MAX_KEYS:
            _prev_snapshot_values.clear()


def clear_sector_cache() -> None:
    """Drop cached responses/per-key locks and this module's shared frames.

    Only descriptors owned here are invalidated — the gateway cache is shared
    with rotation and the dashboard, so a sector test hook must not clear it.
    Also resets snapshot-diff state, so the next build is a "first poll".
    """
    global _instrument_key_map_cache, _instrument_key_map_mtime_ns, _instrument_key_map_loaded_at, _instrument_key_map_path
    _sector_cache.clear()
    _sector_cache_locks.clear()
    with _prev_snapshot_lock:
        _prev_snapshot_values.clear()
    with _instrument_key_map_lock:
        _instrument_key_map_cache = None
        _instrument_key_map_mtime_ns = None
        _instrument_key_map_loaded_at = 0.0
        _instrument_key_map_path = None
    for descriptor in tuple(_sector_descriptors):
        invalidate(descriptor)


def _build_sector_response(df: pd.DataFrame, market: str) -> SectorResponse:
    """Aggregate the raw TradingView frame into the dashboard payload."""
    if df.empty:
        return SectorResponse(
            sectors=[], top_stock_movers=[], last_updated=datetime.now(config.IST), market=market
        )

    # Deduplicate and calculate weighted average
    df_unique = df.drop_duplicates(subset=['name']).copy()

    # Calculate top 10 stock movers across all sectors
    top_stock_movers = []
    df_movers = df_unique.sort_values('change', ascending=False).head(10)
    for _, row in df_movers.iterrows():
        top_stock_movers.append(StockMover(
            symbol=row['name'],
            change=round(row['change'], 2)
        ))

    def aggregate_sector(group):
        total_mc = group['market_cap_basic'].sum()
        avg_change = (group['change'] * group['market_cap_basic']).sum() / total_mc if total_mc > 0 else 0
        advances = (group['change'] > 0).sum()
        declines = (group['change'] < 0).sum()
        avg_rsi = group['RSI'].mean()
        avg_adx = group['ADX'].mean()

        # Get top 3 movers
        top_3 = group.sort_values('change', ascending=False).head(3)
        movers = [f"{s['name']}({s['change']:+.1f}%)" for _, s in top_3.iterrows()]

        return pd.Series({
            'avg_change': round(avg_change, 2),
            'stock_count': len(group),
            'advances': int(advances),
            'declines': int(declines),
            'avg_rsi': round(avg_rsi, 1),
            'avg_adx': round(avg_adx, 1),
            'top_movers': " ".join(movers)
        })

    sector_agg = df_unique.groupby('sector', group_keys=False).apply(
        aggregate_sector, include_groups=False
    ).reset_index()

    # Sort by performance
    sector_agg = sector_agg.sort_values('avg_change', ascending=False)

    sectors = []
    for _, row in sector_agg.iterrows():
        sectors.append(SectorItem(
            sector=row['sector'],
            avg_change=row['avg_change'],
            stock_count=row['stock_count'],
            advances=row['advances'],
            declines=row['declines'],
            avg_rsi=row['avg_rsi'],
            avg_adx=row['avg_adx'],
            top_movers=row['top_movers']
        ))

    _apply_snapshot_delta(sectors, market)

    return SectorResponse(
        sectors=sectors,
        top_stock_movers=top_stock_movers,
        last_updated=datetime.now(config.IST),
        market=market
    )


async def _fetch_sector_response(
    market: str, limit: int, force: bool = False
) -> SectorResponse:
    df = await asyncio.to_thread(_fetch_sector_data, market, limit, force)
    return _build_sector_response(df, market)


@router.get("", response_model=SectorResponse)
async def get_sector_performance(
    market: str = Query("india", pattern="^(india|america)$"),
    limit: int = Query(500, ge=100, le=1000),
    force: bool = Query(False, description="Bypass the short-lived response cache"),
):
    """
    Fetch latest stock data and aggregate by sector.
    Based on scanners/sector_dashboard.py logic.

    Responses are cached for ``SECTOR_CACHE_TTL_SECONDS`` and concurrent cold
    requests share one upstream scan (single-flight). If a refresh fails while a
    recent snapshot is cached, the snapshot is served instead of a 500.
    """
    key = (market, limit)

    if not force:
        cached = _sector_cache.get(key)
        if cached is not None and time.monotonic() - cached[0] <= SECTOR_CACHE_TTL_SECONDS:
            return cached[1]

    lock = _sector_cache_locks.setdefault(key, asyncio.Lock())
    try:
        async with lock:
            if not force:
                cached = _sector_cache.get(key)
                if cached is not None and time.monotonic() - cached[0] <= SECTOR_CACHE_TTL_SECONDS:
                    return cached[1]

            try:
                response = await _fetch_sector_response(market, limit, force)
            except Exception:
                stale = _sector_cache.get(key)
                if (
                    stale is not None
                    and time.monotonic() - stale[0] <= SECTOR_CACHE_STALE_MAX_SECONDS
                ):
                    logger.warning(
                        "sector refresh failed for market=%s; serving stale snapshot",
                        market, exc_info=True,
                    )
                    return stale[1]
                raise

            _sector_cache[key] = (time.monotonic(), response)
            return response
    except Exception:
        logger.exception("sector performance fetch failed for market=%s", market)
        raise HTTPException(
            status_code=502,
            detail={
                "code": "sector_unavailable",
                "detail": "Sector performance data is temporarily unavailable. Retry shortly.",
            },
        )


# ===== Sector Correlation & Rotation =====

# Sector index/ETF definitions are the canonical descriptors in
# api.sector_universe; keeping a second copy here is how the FIN_SERVICE key
# drifted from the exchange's "Nifty Fin Service" name.

# Cache setup
CACHE_DIR = Path(__file__).parent.parent / "experiments" / "data" / "sector_corr_cache"
CACHE_TTL_SECONDS = 300  # 5 minutes


def _make_cache_key(market: str, lookback_days: int) -> str:
    return f"{market}_{lookback_days}"


# Use factory to bind shared cache helpers (eliminates duplicate wrapper fns vs correlation.py)
_get_cache_path, _get_cache_meta_path, _read_cache, _write_cache = make_cache_helpers(
    CACHE_DIR, CACHE_TTL_SECONDS
)


# Instrument-key map cache (perf #55): the NSE instruments JSON is large and
# was read+parsed on every sector market-data build. Cache the constructed map
# in-process and reload when the file mtime changes or the TTL expires.
_INSTRUMENT_KEY_MAP_TTL_SECONDS = 300.0
_instrument_key_map_lock = threading.Lock()
_instrument_key_map_cache: Optional[Dict[str, str]] = None
_instrument_key_map_mtime_ns: Optional[int] = None
_instrument_key_map_loaded_at: float = 0.0
_instrument_key_map_path: Optional[Path] = None


def _get_instrument_key_map() -> Dict[str, str]:
    """Build mapping from index name to instrument key from cached NSE instruments file."""
    global _instrument_key_map_cache, _instrument_key_map_mtime_ns, _instrument_key_map_loaded_at, _instrument_key_map_path
    # The nse_instruments.json is in the parent project (upstox_trader/)
    instruments_path = Path(__file__).parent.parent.parent / "upstox_trader" / "config_and_utils" / "nse_instruments.json"
    now = time.monotonic()
    with _instrument_key_map_lock:
        if (
            _instrument_key_map_cache is not None
            and _instrument_key_map_path == instruments_path
            and (now - _instrument_key_map_loaded_at) < _INSTRUMENT_KEY_MAP_TTL_SECONDS
        ):
            return _instrument_key_map_cache

        try:
            stat = instruments_path.stat()
            mtime_ns = stat.st_mtime_ns
        except FileNotFoundError:
            _instrument_key_map_cache = {}
            _instrument_key_map_mtime_ns = None
            _instrument_key_map_loaded_at = now
            _instrument_key_map_path = instruments_path
            return _instrument_key_map_cache
        except Exception:
            logger.warning("sector instrument key map unavailable", exc_info=True)
            return {}

        if (
            _instrument_key_map_cache is not None
            and _instrument_key_map_path == instruments_path
            and _instrument_key_map_mtime_ns == mtime_ns
        ):
            _instrument_key_map_loaded_at = now
            return _instrument_key_map_cache

        # mtime changed, cache expired, or first load: read+parse (under lock;
        # rare path, avoids duplicate rebuilds).
        try:
            with open(instruments_path, "r") as f:
                instruments = json.load(f)
            mapping: Dict[str, str] = {}
            for item in instruments:
                if item.get("segment") == "NSE_INDEX" and item.get("instrument_type") == "INDEX":
                    name = item.get("name", "").strip()
                    key = item.get("instrument_key", "")
                    if name and key:
                        mapping[name] = key
        except Exception:
            logger.warning("sector instrument key map unavailable", exc_info=True)
            return {}

        _instrument_key_map_cache = mapping
        _instrument_key_map_mtime_ns = mtime_ns
        _instrument_key_map_loaded_at = now
        _instrument_key_map_path = instruments_path
        return _instrument_key_map_cache


async def _fetch_upstox_index_data(
    api, instrument_key: str, lookback_days: int
) -> Optional[pd.DataFrame]:
    """Fetch daily OHLCV data for an index using Upstox V3 API."""
    try:
        now = datetime.now(IST)
        to_date = now.strftime("%Y-%m-%d")
        from_date = (now - timedelta(days=lookback_days + 10)).strftime("%Y-%m-%d")

        url = f"https://api.upstox.com/v3/historical-candle/{instrument_key}/days/1/{to_date}/{from_date}"
        headers = api._get_headers()

        response = await asyncio.to_thread(
            lambda: requests.get(url, headers=headers, timeout=30)
        )
        response.raise_for_status()
        data = response.json()

        if data.get("status") != "success":
            return None

        candles = data.get("data", {}).get("candles", [])
        if not candles:
            return None

        from market_feed.adapters.upstox_daily import parse_daily_candles

        frame = parse_daily_candles(candles)
        if frame is None:
            return None
        # Correlation aligns frames by index; normalize to IST date-only so a
        # mixed Upstox/yfinance fallback cannot compare tz-aware to tz-naive.
        index = pd.DatetimeIndex(frame.index)
        if index.tz is not None:
            index = index.tz_convert(IST).tz_localize(None)
        frame.index = index.normalize()
        frame = frame[~frame.index.duplicated(keep="last")].sort_index()
        return frame.tail(lookback_days)

    except Exception:
        logger.warning("Upstox index history failed for %s", instrument_key, exc_info=True)
        return None


async def _fetch_yfinance_data(
    symbol: str, lookback_days: int
) -> Optional[pd.DataFrame]:
    """Fetch daily OHLCV data using yfinance."""
    try:
        import yfinance as yf
        ticker = yf.Ticker(symbol)
        df = ticker.history(period=f"{lookback_days}d", interval="1d")
        if df.empty:
            return None
        df.index = df.index.tz_localize(None) if df.index.tz else df.index
        df = df.rename(columns={"Close": "close"})
        return df[["close"]].dropna()
    except ImportError:
        logger.warning("yfinance unavailable for %s", symbol, exc_info=True)
        return None
    except Exception:
        logger.warning("yfinance history failed for %s", symbol, exc_info=True)
        return None


async def _fetch_sector_data_for_market(
    market: str, lookback_days: int
) -> Dict[str, pd.DataFrame]:
    """
    Fetch daily close data for all sector indices/ETFs for a given market.
    Returns: { sector_name: DataFrame with 'close' column }
    """
    results: Dict[str, pd.DataFrame] = {}

    if market == "india":
        # Build instrument key map
        key_map = _get_instrument_key_map()
        api = None
        try:
            from upstox_trader.config_and_utils.upstox_api import UpstoxAPI
            from config import UPSTOX_API_KEY, UPSTOX_API_SECRET

            # The analytics token is the only credential; API key/secret may
            # legitimately be empty in token-only deployments.
            api = UpstoxAPI(
                api_key=UPSTOX_API_KEY or "",
                api_secret=UPSTOX_API_SECRET or "",
                quiet=True
            )
            api.auth_handler.access_token = get_upstox_token()
            if not api.instruments:
                api._download_and_cache_instruments()
        except Exception:
            # Includes the missing-credential 503 from the resolver: logged
            # here, then every descriptor falls back to yfinance below.
            logger.warning("Upstox sector client unavailable; using yfinance fallback", exc_info=True)
            api = None

        fallback_map = {
            "NIFTY 50": "^NSEI",
            "NIFTY BANK": "^NSEBANK",
            "NIFTY IT": "^CNXIT",
            "NIFTY FMCG": "^CNXFMCG",
            "NIFTY PHARMA": "^CNXPHARMA",
            "NIFTY AUTO": "^CNXAUTO",
            "NIFTY ENERGY": "^CNXENERGY",
            "NIFTY METAL": "^CNXMETAL",
            "NIFTY REALTY": "^CNXREALTY",
            "NIFTY CONSUMPTION": "^CNXCONSUM",
            "NIFTY FIN_SERVICE": "^CNXFIN",
        }
        for display_name, fallback_key in NIFTY_SECTOR_INDICES:
            # Prefer the instrument map, but the descriptor's canonical key
            # is the fallback when display names differ (e.g. FIN_SERVICE).
            instrument_key = next(
                (v for k, v in key_map.items() if k.upper() == display_name),
                None,
            ) or fallback_key

            df = None
            if api is not None and instrument_key:
                df = await _fetch_upstox_index_data(api, instrument_key, lookback_days)

            if df is not None and not df.empty and "close" in df.columns and len(df) >= 5:
                results[display_name] = df
            else:
                # Upstox failed or no client/key — fallback to yfinance
                yf_symbol = fallback_map.get(display_name)
                if yf_symbol:
                    df = await _fetch_yfinance_data(yf_symbol, lookback_days)
                    if df is not None and not df.empty and len(df) >= 5:
                        results[display_name] = df

    elif market == "america":
        for display_name, yf_symbol in US_SECTOR_ETFS:
            df = await _fetch_yfinance_data(yf_symbol, lookback_days)
            if df is not None and not df.empty and len(df) >= 5:
                results[display_name] = df

    return results


def _compute_correlation_matrix(
    dfs: Dict[str, pd.DataFrame]
) -> Tuple[Optional[List[List[float]]], Optional[List[str]]]:
    """Compute Pearson correlation matrix on daily returns.

    Delegates core logic to shared _compute_pearson_correlation_matrix in api.utils
    (eliminates clone with correlation.py).
    """
    corr_list, symbols, _ = _compute_pearson_correlation_matrix(dfs)
    return corr_list, symbols


def _compute_betas(
    dfs: Dict[str, pd.DataFrame], benchmark_name: str
) -> Dict[str, float]:
    """Compute beta of each sector vs benchmark."""
    if benchmark_name not in dfs:
        return {}

    benchmark_returns = np.diff(np.log(dfs[benchmark_name]["close"].values))
    betas = {}

    for name, df in dfs.items():
        if name == benchmark_name:
            betas[name] = 1.0
            continue
        try:
            sector_returns = np.diff(np.log(df["close"].values))
            min_len = min(len(sector_returns), len(benchmark_returns))
            s_ret = sector_returns[-min_len:]
            b_ret = benchmark_returns[-min_len:]
            cov = np.cov(s_ret, b_ret)[0, 1]
            var = np.var(b_ret)
            beta = round(float(cov / var), 3) if var > 0 else 0.0
            betas[name] = beta
        except Exception:
            logger.debug("beta compute failed for %s", name, exc_info=True)
            betas[name] = 0.0

    return betas


def _compute_relative_strength(
    dfs: Dict[str, pd.DataFrame], benchmark_name: str
) -> Dict[str, Dict[str, float]]:
    """Compute relative strength vs benchmark for multiple timeframes.
    RS = (sector_return - benchmark_return) in percentage points.
    """
    if benchmark_name not in dfs:
        return {}

    benchmark_df = dfs[benchmark_name]
    b_close = benchmark_df["close"]

    def get_bench_prev(days: int) -> float:
        idx = -days - 1
        if abs(idx) > len(b_close):
            return b_close.iloc[0]
        return b_close.iloc[idx]

    b_current = b_close.iloc[-1]
    b_rs_5d = (b_current / get_bench_prev(5) - 1) * 100
    b_rs_1m = (b_current / get_bench_prev(22) - 1) * 100
    b_rs_3m = (b_current / get_bench_prev(66) - 1) * 100

    rs_data: Dict[str, Dict[str, float]] = {}
    for name, df in dfs.items():
        s_close = df["close"]
        try:
            s_current = s_close.iloc[-1]
            s_len = len(s_close)
            def _prev(close_series, n_len, days):
                idx = -days - 1
                return close_series.iloc[0] if abs(idx) > n_len else close_series.iloc[idx]

            s_rs_5d = (s_current / _prev(s_close, s_len, 5) - 1) * 100
            s_rs_1m = (s_current / _prev(s_close, s_len, 22) - 1) * 100
            s_rs_3m = (s_current / _prev(s_close, s_len, 66) - 1) * 100

            rs_data[name] = {
                "rs_5d": round(float(s_rs_5d - b_rs_5d), 2),
                "rs_1m": round(float(s_rs_1m - b_rs_1m), 2),
                "rs_3m": round(float(s_rs_3m - b_rs_3m), 2),
            }
        except Exception:
            logger.debug("relative strength compute failed for %s", name, exc_info=True)
            rs_data[name] = {"rs_5d": 0.0, "rs_1m": 0.0, "rs_3m": 0.0}

    return rs_data


def _compute_ranks(
    rs_data: Dict[str, Dict[str, float]]
) -> Dict[str, Dict[str, int]]:
    """Compute current rank and rank change for each sector."""
    valid = {k: v for k, v in rs_data.items() if "rs_1m" in v}
    sorted_syms = sorted(valid.keys(), key=lambda s: valid[s]["rs_1m"], reverse=True)
    rank_current = {s: i + 1 for i, s in enumerate(sorted_syms)}

    # Rank change: compare current rank to 3M-based rank (proxy for "1M ago")
    sorted_3m = sorted(valid.keys(), key=lambda s: valid[s]["rs_3m"], reverse=True)
    rank_3m_ago = {s: i + 1 for i, s in enumerate(sorted_3m)}

    rank_change = {}
    for s in valid:
        change = rank_3m_ago.get(s, len(valid)) - rank_current.get(s, len(valid))
        rank_change[s] = change

    return {"current": rank_current, "change_1m": rank_change}


# Response models
class SectorCorrelationSector(BaseModel):
    name: str
    beta_vs_index: float
    relative_strength_5d: float
    relative_strength_1m: float
    relative_strength_3m: float
    rank_current: int
    rank_change_1m: int


class SectorCorrelationResponse(BaseModel):
    sectors: List[SectorCorrelationSector]
    correlation_matrix: List[List[float]]
    sector_names: List[str]
    last_updated: str


@router.get("/correlation", response_model=SectorCorrelationResponse)
async def get_sector_correlation(
    market: str = Query("india", pattern="^(india|america)$"),
    lookback_days: int = Query(90, ge=30, le=365)
):
    """
    Compute cross-sector correlations and relative strength metrics.

    Returns correlation matrix between major sector indices, beta vs benchmark,
    and relative strength rankings over multiple timeframes.
    """
    if market not in ("india", "america"):
        raise HTTPException(status_code=422, detail="Invalid market value")

    cache_key = _make_cache_key(market, lookback_days)
    cached = _read_cache(cache_key)
    if cached is not None:
        return SectorCorrelationResponse(**cached)

    dfs = await _fetch_sector_data_for_market(market, lookback_days)

    if not dfs or len(dfs) < 2:
        raise HTTPException(
            status_code=500,
            detail="Insufficient sector data available. Please try again later."
        )

    benchmark_name = "NIFTY 50" if market == "india" else "SPY"
    if benchmark_name not in dfs:
        benchmark_name = list(dfs.keys())[0]

    corr_matrix, sector_names = _compute_correlation_matrix(dfs)
    betas = _compute_betas(dfs, benchmark_name)
    rs_data = _compute_relative_strength(dfs, benchmark_name)
    ranks = _compute_ranks(rs_data)

    sectors_response = []
    for name in sector_names:
        sectors_response.append(SectorCorrelationSector(
            name=name,
            beta_vs_index=round(betas.get(name, 0.0), 3),
            relative_strength_5d=rs_data.get(name, {}).get("rs_5d", 0.0),
            relative_strength_1m=rs_data.get(name, {}).get("rs_1m", 0.0),
            relative_strength_3m=rs_data.get(name, {}).get("rs_3m", 0.0),
            rank_current=ranks["current"].get(name, 0),
            rank_change_1m=ranks["change_1m"].get(name, 0),
        ))

    sectors_response.sort(key=lambda s: s.rank_current)

    response_obj = SectorCorrelationResponse(
        sectors=sectors_response,
        correlation_matrix=corr_matrix or [],
        sector_names=sector_names,
        last_updated=datetime.now(IST).isoformat()
    )

    _write_cache(cache_key, response_obj.model_dump())
    return response_obj


# ===== Group performance (Themes/Industry) =====

PERIOD_COLUMN_MAP: Dict[str, str] = {
    "1D": "change",
    "1W": "Perf.W",
    "1M": "Perf.1M",
    "3M": "Perf.3M",
    "6M": "Perf.6M",
    "YTD": "Perf.YTD",
    "1Y": "Perf.Y",
}

GROUP_COLUMNS = (
    'name', 'description', 'logoid', 'sector', 'industry', 'change',
    'Perf.W', 'Perf.1M', 'Perf.3M', 'Perf.6M', 'Perf.YTD', 'Perf.Y',
    'market_cap_basic',
    'close', 'price_52_week_high', 'price_52_week_low',
)

GROUP_CACHE_TTL_SECONDS = 60
# key: (market, classify, period, limit) -> (expires_at_monotonic, response dump)
_group_cache: Dict[Tuple[str, str, str, int], Tuple[float, Dict[str, Any]]] = {}

#: Canonical India/US fundamentals+technicals frame. Rotation asks for the
#: same universe, sort and row cap; it additionally needs ``relative_volume``,
#: and theme detail needs ``description``/``logoid`` (the snapshot's name/logo
#: fields), so the single column set is the union of all queries (groups
#: ignore the extra columns). All consumers pass the same 60s TTL, hence one
#: shared scan per market per window in :mod:`api.tv.cache`.
SHARED_FRAME_COLUMNS = GROUP_COLUMNS + ("relative_volume",)
SHARED_FRAME_LIMIT = 3000
SHARED_FRAMES: Dict[str, FrameDescriptor] = {
    market: FrameDescriptor(
        market=market,
        columns=SHARED_FRAME_COLUMNS,
        filters=_market_filters(market),
        sort="market_cap_basic",
        order="desc",
        limit=SHARED_FRAME_LIMIT,
    )
    for market in ("india", "america")
}


class GroupPerformanceItem(BaseModel):
    name: str
    change: float
    stock_count: int
    advances: int
    declines: int
    # Stable key for themes (/themes/{slug}); null for sector/industry groups.
    slug: Optional[str] = None
    near_high_pct: Optional[float] = None
    near_low_pct: Optional[float] = None
    median_pos_52w: Optional[float] = None


class GroupPerformanceResponse(BaseModel):
    classify: str
    period: str
    market: str
    last_updated: datetime
    groups: List[GroupPerformanceItem]


class GroupPerformanceMultiResponse(BaseModel):
    """Every requested period's groups from one shared frame fetch."""

    classify: str
    market: str
    periods: List[str]
    last_updated: datetime
    groups_by_period: Dict[str, List[GroupPerformanceItem]]


def _make_group_cache_key(market: str, classify: str, period: str, limit: int) -> Tuple[str, str, str, int]:
    return (market, classify, period, limit)


def _parse_multi_periods(raw: str) -> List[str]:
    """Validate a comma-separated ``periods`` value against PERIOD_COLUMN_MAP.

    Order is preserved and duplicates collapse. Unknown or empty input is a
    structured 422 (same ``{code, detail}`` vocabulary as the router's other
    client errors), never a silent partial result.
    """
    periods: List[str] = []
    for token in raw.split(","):
        period = token.strip().upper()
        if not period or period in periods:
            continue
        if period not in PERIOD_COLUMN_MAP:
            raise HTTPException(
                status_code=422,
                detail={
                    "code": "invalid_period",
                    "detail": (
                        f"Unknown period {period!r}. Expected a comma-separated "
                        f"subset of: {', '.join(PERIOD_COLUMN_MAP)}"
                    ),
                },
            )
        periods.append(period)
    if not periods:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "invalid_period",
                "detail": "At least one period is required (e.g. periods=1D,1W).",
            },
        )
    return periods


def _fetch_group_data(market: str, limit: int) -> pd.DataFrame:
    """Group frame from the shared gateway, capped to the caller's row count.

    The canonical frame is fetched once per TTL window for every group and for
    the rotation overview. Slicing here (rather than putting ``limit`` in the
    descriptor) keeps a single shared scan while preserving the old top-N
    input to the aggregation. Must not run directly in an async context.
    """
    frame = scan_frame_cached(
        SHARED_FRAMES[market], ttl_seconds=GROUP_CACHE_TTL_SECONDS
    )
    return frame.head(limit) if 0 < limit < SHARED_FRAME_LIMIT else frame


def _range52_stats(
    group: pd.DataFrame,
) -> Tuple[Optional[float], Optional[float], Optional[float]]:
    """52-week breadth for one group; (None, None, None) without usable rows."""
    required = ('close', 'price_52_week_high', 'price_52_week_low')
    if group is None or not set(required).issubset(group.columns):
        return None, None, None

    close = pd.to_numeric(group['close'], errors='coerce')
    high = pd.to_numeric(group['price_52_week_high'], errors='coerce')
    low = pd.to_numeric(group['price_52_week_low'], errors='coerce')
    frame = pd.DataFrame({
        'close': close.to_numpy(),
        'high': high.to_numpy(),
        'low': low.to_numpy(),
    }).astype(float)
    valid = (
        np.isfinite(frame).all(axis=1)
        & (frame['close'] > 0)
        & (frame['high'] > frame['low'])
    )
    frame = frame[valid]
    if frame.empty:
        return None, None, None

    near_high_pct = (frame['close'] >= 0.95 * frame['high']).mean() * 100
    near_low_pct = (frame['close'] <= 1.10 * frame['low']).mean() * 100
    position = (frame['close'] - frame['low']) / (frame['high'] - frame['low']) * 100
    return (
        round(float(near_high_pct), 1),
        round(float(near_low_pct), 1),
        round(float(position.median()), 1),
    )


def _aggregate_groups(
    df: pd.DataFrame, classify: str, period_col: str
) -> List[GroupPerformanceItem]:
    """Market-cap-weighted average % change per group, sorted desc."""
    df_unique = df.drop_duplicates(subset=['name']).copy()
    df_unique[period_col] = pd.to_numeric(df_unique[period_col], errors='coerce')
    df_unique = df_unique[
        df_unique[classify].notna()
        & (df_unique[classify].astype(str).str.strip() != '')
    ]
    if df_unique.empty:
        return []

    df_unique['market_cap_basic'] = pd.to_numeric(
        df_unique['market_cap_basic'], errors='coerce'
    )

    items: List[GroupPerformanceItem] = []
    for group_name, group in df_unique.groupby(classify):
        vals = group[period_col]
        weights = group['market_cap_basic']
        valid = vals.notna() & weights.notna()
        total_w = float(weights[valid].sum()) if valid.any() else 0.0
        if total_w > 0:
            change = float((vals[valid] * weights[valid]).sum() / total_w)
        else:
            change = 0.0
        near_high_pct, near_low_pct, median_pos_52w = _range52_stats(group)
        items.append(GroupPerformanceItem(
            name=str(group_name),
            change=round(change, 2),
            stock_count=int(len(group)),
            advances=int((vals > 0).sum()),
            declines=int((vals < 0).sum()),
            near_high_pct=near_high_pct,
            near_low_pct=near_low_pct,
            median_pos_52w=median_pos_52w,
        ))

    items.sort(key=lambda g: g.change, reverse=True)
    return items


# ===== Themes taxonomy (DB-backed) =====

# Wide fetch window for theme classification so small-cap theme members
# that fall outside the default top-N market-cap frame are still covered.
THEME_FETCH_LIMIT = 3000


def _load_theme_membership(db_session=None) -> Tuple[Dict[str, Dict[str, Any]], Dict[str, set]]:
    """Load active themes from the DB.

    Returns ``(info, slug_to_members)`` where ``info[slug]`` is
    ``{"name": ..., "category": ...}`` and ``slug_to_members[slug]`` is a
    set of uppercased member symbols. Fail-soft: returns ``({}, {})`` on
    any error. When ``db_session`` is None a short-lived session is opened
    (and closed) via ``SessionLocal``.
    """
    close = False
    if db_session is None:
        try:
            db_session = SessionLocal()
            close = True
        except Exception:
            logger.warning("theme membership DB session unavailable", exc_info=True)
            return {}, {}
    try:
        themes = db_session.query(Theme).filter(Theme.is_active.is_(True)).all()
        if not themes:
            return {}, {}
        by_id = {t.id: t.slug for t in themes}
        slug_to_members: Dict[str, set] = {t.slug: set() for t in themes}
        rows = db_session.query(ThemeConstituent).filter(
            ThemeConstituent.theme_id.in_(list(by_id.keys()))
        ).all()
        for row in rows:
            slug = by_id.get(row.theme_id)
            if slug is not None and row.symbol:
                slug_to_members[slug].add(str(row.symbol).strip().upper())
        info = {
            t.slug: {"name": t.name, "category": t.category}
            for t in themes
        }
        return info, slug_to_members
    except Exception:
        logger.warning("theme membership load failed", exc_info=True)
        return {}, {}
    finally:
        if close:
            try:
                db_session.close()
            except Exception:
                pass


def _aggregate_theme_groups(
    df: pd.DataFrame,
    period_col: str,
    slug_to_members: Dict[str, set],
    slug_to_info: Optional[Dict[str, Dict[str, Any]]] = None,
) -> List[GroupPerformanceItem]:
    """Market-cap-weighted average % change per theme, sorted desc.

    Same weighting/counting contract as ``_aggregate_groups`` but over
    DB-backed theme membership (a stock may belong to several themes, so a
    groupby on a frame column cannot be reused). Only members present in
    the frame contribute; themes with no frame coverage are skipped.
    The group ``name`` is the theme **display name** and ``slug`` the stable
    key for /themes/{slug}. Fail-soft: returns [] on any error/empty input.
    """
    try:
        if df is None or df.empty or not slug_to_members:
            return []
        if 'name' not in df.columns or period_col not in df.columns:
            return []
        df_unique = df.drop_duplicates(subset=['name']).copy()
        df_unique[period_col] = pd.to_numeric(df_unique[period_col], errors='coerce')
        df_unique['market_cap_basic'] = pd.to_numeric(
            df_unique['market_cap_basic'], errors='coerce'
        )
        norm_names = df_unique['name'].astype(str).str.strip().str.upper()

        # Shared memberships mean a symbol can be claimed by several themes;
        # invert once and walk the frame once instead of re-filtering it per
        # theme. Summations reuse pandas Series so float results stay identical.
        symbol_slugs: Dict[str, List[str]] = {}
        stats: Dict[str, List[Any]] = {}
        ordered_slugs: List[str] = []
        for slug, members in slug_to_members.items():
            wanted = {str(m).strip().upper() for m in members}
            if not wanted:
                continue
            ordered_slugs.append(slug)
            stats[slug] = [0, 0, 0, [], [], [], [], []]
            for symbol in wanted:
                symbol_slugs.setdefault(symbol, []).append(slug)

        vals = df_unique[period_col]
        weights = df_unique['market_cap_basic']
        valid_mask = (vals.notna() & weights.notna()).to_numpy()
        # fillna keeps nullable-dtype NA rows out of advances/declines, as
        # Series.sum() does on the comparison mask.
        positive = (vals > 0).fillna(False).to_numpy(dtype=bool)
        negative = (vals < 0).fillna(False).to_numpy(dtype=bool)
        range_cols = ('close', 'price_52_week_high', 'price_52_week_low')
        if set(range_cols).issubset(df_unique.columns):
            range_values = tuple(df_unique[col] for col in range_cols)
        else:
            range_values = (pd.Series([None] * len(df_unique)),) * 3
        for name, val, weight, valid, up, down, close, high, low in zip(
            norm_names, vals, weights, valid_mask, positive, negative, *range_values
        ):
            slugs = symbol_slugs.get(name)
            if not slugs:
                continue
            for slug in slugs:
                acc = stats[slug]
                acc[0] += 1
                if up:
                    acc[1] += 1
                elif down:
                    acc[2] += 1
                if valid:
                    acc[3].append(val)
                    acc[4].append(weight)
                acc[5].append(close)
                acc[6].append(high)
                acc[7].append(low)

        info = slug_to_info or {}
        items: List[GroupPerformanceItem] = []
        for slug in ordered_slugs:
            count, advances, declines, valid_vals, valid_weights, closes, highs, lows = stats[slug]
            if not count:
                continue
            if valid_vals:
                theme_vals = pd.Series(valid_vals)
                theme_weights = pd.Series(valid_weights)
                total_w = float(theme_weights.sum())
                change = (
                    float((theme_vals * theme_weights).sum() / total_w)
                    if total_w > 0 else 0.0
                )
            else:
                change = 0.0
            range52_frame = pd.DataFrame({
                'close': closes,
                'price_52_week_high': highs,
                'price_52_week_low': lows,
            })
            near_high_pct, near_low_pct, median_pos_52w = _range52_stats(range52_frame)
            items.append(GroupPerformanceItem(
                name=str(info.get(slug, {}).get("name") or slug),
                slug=str(slug),
                change=round(change, 2),
                stock_count=int(count),
                advances=int(advances),
                declines=int(declines),
                near_high_pct=near_high_pct,
                near_low_pct=near_low_pct,
                median_pos_52w=median_pos_52w,
            ))

        items.sort(key=lambda g: g.change, reverse=True)
        return items
    except Exception:
        # Fail-soft contract (see /sector/groups): empty groups, but logged —
        # a silent [] here made aggregation bugs indistinguishable from an
        # empty market.
        logger.exception("theme group aggregation failed; returning empty groups")
        return []


class ThemeSummary(BaseModel):
    slug: str
    name: str
    category: Optional[str] = None
    description: str = ""
    member_count: int = 0


class ThemeListResponse(BaseModel):
    themes: List[ThemeSummary]


class ThemeMember(BaseModel):
    symbol: str
    name: Optional[str] = None
    price: Optional[float] = None
    change: Optional[float] = None
    relative_volume: Optional[float] = None
    logoid: Optional[str] = None


class ThemeDetailResponse(BaseModel):
    theme: ThemeSummary
    constituents: List[str]
    members: List[ThemeMember] = []


def _theme_to_summary(theme: Theme, member_count: int) -> ThemeSummary:
    return ThemeSummary(
        slug=theme.slug,
        name=theme.name,
        category=theme.category,
        description=theme.description or "",
        member_count=member_count,
    )


@router.get("/themes", response_model=ThemeListResponse)
def list_themes():
    """List active curated themes with member counts, sorted by name."""
    db = SessionLocal()
    try:
        themes = db.query(Theme).filter(Theme.is_active.is_(True)).order_by(Theme.name).all()
        counts: Dict[int, int] = {}
        if themes:
            rows = db.query(ThemeConstituent).filter(
                ThemeConstituent.theme_id.in_([t.id for t in themes])
            ).all()
            for row in rows:
                counts[row.theme_id] = counts.get(row.theme_id, 0) + 1
        return ThemeListResponse(
            themes=[_theme_to_summary(t, counts.get(t.id, 0)) for t in themes]
        )
    finally:
        db.close()


class ThemeMembership(BaseModel):
    slug: str
    name: str
    symbols: List[str]


class ThemeMembershipResponse(BaseModel):
    themes: List[ThemeMembership]


# Declared before /themes/{slug}: FastAPI matches in declaration order and
# would otherwise read "members" as a slug.
@router.get("/themes/members", response_model=ThemeMembershipResponse)
def list_theme_members():
    """Every active theme with its sorted member symbols, for client-side grouping.

    One request instead of one /themes/{slug} per theme (the heatmap's Group by
    theme needs the whole symbol -> themes map at once). Fail-soft: an
    unavailable DB returns an empty list, which callers already handle.
    """
    info, slug_to_members = _load_theme_membership()
    return ThemeMembershipResponse(
        themes=[
            ThemeMembership(
                slug=slug,
                name=(info.get(slug) or {}).get("name") or slug,
                symbols=sorted(members),
            )
            for slug, members in sorted(slug_to_members.items())
        ]
    )


def _finite_or_none(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if np.isfinite(number) else None


def _text_or_none(value: Any) -> Optional[str]:
    if value is None:
        return None
    try:
        if pd.isna(value):
            return None
    except (TypeError, ValueError):
        pass
    text = str(value).strip()
    return text or None


def _theme_members(symbols: List[str]) -> List[ThemeMember]:
    """Enrich members from the same wide TV frame /groups aggregates over.

    Fail-soft: any frame error (or a member absent from the frame) yields a
    member with null quote fields, never a dropped member.
    """
    by_symbol: Dict[str, Any] = {}
    try:
        df = _fetch_group_data("india", THEME_FETCH_LIMIT)
        if df is not None and not df.empty and 'name' in df.columns:
            for _, row in df.drop_duplicates(subset=['name']).iterrows():
                key = str(row['name']).strip().upper()
                if key and key not in by_symbol:
                    by_symbol[key] = row
    except Exception:
        logger.warning("theme detail quote frame unavailable", exc_info=True)
    members: List[ThemeMember] = []
    for symbol in symbols:
        row = by_symbol.get(str(symbol).strip().upper())
        if row is None:
            members.append(ThemeMember(symbol=symbol))
            continue
        description = row.get('description') if 'description' in df.columns else None
        logoid = row.get('logoid') if 'logoid' in df.columns else None
        members.append(ThemeMember(
            symbol=symbol,
            name=_text_or_none(description),
            logoid=_text_or_none(logoid),
            price=_finite_or_none(row.get('close')) if 'close' in df.columns else None,
            change=_finite_or_none(row.get('change')) if 'change' in df.columns else None,
            relative_volume=(
                _finite_or_none(row.get('relative_volume'))
                if 'relative_volume' in df.columns else None
            ),
        ))
    return members


@router.get("/themes/{slug}", response_model=ThemeDetailResponse)
def get_theme_detail(slug: str):
    """Theme detail + sorted constituent symbols and quote-enriched members
    (same TV frame the groups aggregate uses). 404 for unknown slug."""
    db = SessionLocal()
    try:
        theme = db.query(Theme).filter(
            Theme.slug == slug, Theme.is_active.is_(True)
        ).first()
        if theme is None:
            raise HTTPException(status_code=404, detail=f"Unknown theme: {slug}")
        rows = db.query(ThemeConstituent).filter(
            ThemeConstituent.theme_id == theme.id
        ).order_by(ThemeConstituent.symbol).all()
        symbols = [r.symbol for r in rows]
        return ThemeDetailResponse(
            theme=_theme_to_summary(theme, len(symbols)),
            constituents=symbols,
            members=_theme_members(symbols),
        )
    finally:
        db.close()


async def _fetch_group_multi_response(
    market: str, classify: str, periods: List[str], limit: int
) -> GroupPerformanceMultiResponse:
    """Aggregate every requested period from ONE shared frame fetch.

    Same weighting/counting code as the single-period path (``_aggregate_groups``
    / ``_aggregate_theme_groups``), so a period's groups are identical whether
    asked for alone or as part of a multi call. The frame itself is served by
    the gateway's cache/singleflight via ``_fetch_group_data``.
    """
    fetch_limit = THEME_FETCH_LIMIT if classify == "theme" else limit
    df = await asyncio.to_thread(_fetch_group_data, market, fetch_limit)

    groups_by_period: Dict[str, List[GroupPerformanceItem]] = {}
    if df is None or df.empty:
        groups_by_period = {period: [] for period in periods}
    elif classify == "theme":
        # DB-backed membership is period-independent: load it once.
        info, slug_to_members = await asyncio.to_thread(_load_theme_membership)
        for period in periods:
            groups_by_period[period] = _aggregate_theme_groups(
                df, PERIOD_COLUMN_MAP[period], slug_to_members, info
            )
    else:
        for period in periods:
            groups_by_period[period] = _aggregate_groups(
                df, classify, PERIOD_COLUMN_MAP[period]
            )

    return GroupPerformanceMultiResponse(
        classify=classify,
        market=market,
        periods=periods,
        last_updated=datetime.now(config.IST),
        groups_by_period=groups_by_period,
    )


@router.get(
    "/groups",
    response_model=Union[GroupPerformanceResponse, GroupPerformanceMultiResponse],
)
async def get_group_performance(
    classify: str = Query("sector", pattern="^(sector|industry|theme)$"),
    period: str = Query("1D", pattern="^(1D|1W|1M|3M|6M|YTD|1Y)$"),
    periods: Optional[str] = Query(
        None,
        description=(
            "Comma-separated periods (e.g. 1D,1W,1M,3M,6M,1Y). When set, one "
            "frame fetch serves every period and the multi-period response is "
            "returned instead of the single-period payload."
        ),
    ),
    market: str = Query("india", pattern="^(india|america)$"),
    limit: int = Query(800, ge=100, le=1000),
):
    """
    Market-cap-weighted average % change per sector/industry/theme group.

    Multi-period mode: pass ``periods=1D,1W,...`` to get every requested
    period's groups from one shared TradingView frame (one response cache
    entry for the whole set). Each period is aggregated exactly like the
    single-period path, so the values match per-period calls. Periods are
    validated against the single-``period`` vocabulary; unknown ones are a
    structured 422 (``code: invalid_period``).

    classify=theme ranks DB-backed curated themes (see /themes): the
    TradingView frame is fetched with a wide limit so small-cap theme
    members are covered, and each theme aggregates over the members
    present in the frame. Curated themes are India-only (seeded NSE
    constituents), so classify=theme with market=america returns an
    empty `groups` list without fetching: joining India membership to
    the US frame by bare symbol would collide on tickers like RBA
    (RB Global) and fabricate 1-stock themes. The frontend keys its
    India-only guidance off that empty payload.

    Fail-soft: returns an empty `groups` list on any error (never 500),
    so the frontend Themes/Industry bar list degrades gracefully.
    """
    if periods is not None:
        requested = _parse_multi_periods(periods)
        empty_groups = {requested_period: [] for requested_period in requested}
        if classify == "theme" and market == "america":
            return GroupPerformanceMultiResponse(
                classify=classify,
                market=market,
                periods=requested,
                last_updated=datetime.now(config.IST),
                groups_by_period=empty_groups,
            )
        # Distinct from every single-period key (a valid period never has a
        # comma) while sharing _group_cache, so test hooks clear both.
        cache_key = _make_group_cache_key(
            market, classify, f"periods:{','.join(requested)}", limit
        )
        try:
            cached = _group_cache.get(cache_key)
            if cached is not None:
                expires_at, dump = cached
                if time.monotonic() < expires_at:
                    return GroupPerformanceMultiResponse(**dump)
                _group_cache.pop(cache_key, None)

            response_obj = await _fetch_group_multi_response(
                market, classify, requested, limit
            )
            _group_cache[cache_key] = (
                time.monotonic() + GROUP_CACHE_TTL_SECONDS,
                response_obj.model_dump(),
            )
            return response_obj
        except Exception:
            logger.exception(
                "sector groups multi-period fetch failed classify=%s periods=%s market=%s; returning empty groups",
                classify, requested, market,
            )
            return GroupPerformanceMultiResponse(
                classify=classify,
                market=market,
                periods=requested,
                last_updated=datetime.now(config.IST),
                groups_by_period=empty_groups,
            )

    if classify == "theme" and market == "america":
        return GroupPerformanceResponse(
            classify=classify,
            period=period,
            market=market,
            last_updated=datetime.now(config.IST),
            groups=[],
        )
    try:
        cache_key = _make_group_cache_key(market, classify, period, limit)
        cached = _group_cache.get(cache_key)
        if cached is not None:
            expires_at, dump = cached
            if time.monotonic() < expires_at:
                return GroupPerformanceResponse(**dump)
            _group_cache.pop(cache_key, None)

        fetch_limit = THEME_FETCH_LIMIT if classify == "theme" else limit
        df = await asyncio.to_thread(_fetch_group_data, market, fetch_limit)

        if df is None or df.empty:
            return GroupPerformanceResponse(
                classify=classify,
                period=period,
                market=market,
                last_updated=datetime.now(config.IST),
                groups=[],
            )

        period_col = PERIOD_COLUMN_MAP[period]
        if classify == "theme":
            # DB-backed theme membership; keep the query off the event loop.
            info, slug_to_members = await asyncio.to_thread(_load_theme_membership)
            groups = _aggregate_theme_groups(df, period_col, slug_to_members, info)
        else:
            groups = _aggregate_groups(df, classify, period_col)

        response_obj = GroupPerformanceResponse(
            classify=classify,
            period=period,
            market=market,
            last_updated=datetime.now(config.IST),
            groups=groups,
        )
        _group_cache[cache_key] = (
            time.monotonic() + GROUP_CACHE_TTL_SECONDS,
            response_obj.model_dump(),
        )
        return response_obj
    except Exception:
        # Documented fail-soft: frontend falls back to its local list on an
        # empty `groups`. The exception is logged so an upstream outage is
        # observable server-side instead of looking like a quiet empty market.
        logger.exception(
            "sector groups fetch failed classify=%s period=%s market=%s; returning empty groups",
            classify, period, market,
        )
        return GroupPerformanceResponse(
            classify=classify,
            period=period,
            market=market,
            last_updated=datetime.now(config.IST),
            groups=[],
        )

