"""
Utilities for backtest strategies.
"""
import os
from typing import Optional, Tuple

import config as root_config


def _resolve_api_key() -> Optional[str]:
    return (
        root_config.UPSTOX_API_KEY
        or os.getenv("UPSTOX_API_KEY")
        or os.getenv("UPSTOX_CLIENT_ID")
    )


def _resolve_api_secret() -> Optional[str]:
    return (
        root_config.UPSTOX_API_SECRET
        or os.getenv("UPSTOX_API_SECRET")
        or os.getenv("UPSTOX_CLIENT_SECRET")
    )


def _get_api_credentials() -> Tuple[Optional[str], Optional[str]]:
    key, secret = _resolve_api_key(), _resolve_api_secret()
    if not key or not secret:
        return None, "UPSTOX_API_KEY and UPSTOX_API_SECRET environment variables are not set"
    return key, secret


def get_upstox_client_from_db(quiet: bool = True):
    """Build a read-only client with the single analytics token attached.

    The analytics token is the only credential. API key/secret are optional
    constructor values and may legitimately be empty.
    """
    from api.upstox_token import get_upstox_token
    from upstox_trader.config_and_utils.upstox_api import UpstoxAPI

    try:
        client = UpstoxAPI(
            api_key=_resolve_api_key() or "",
            api_secret=_resolve_api_secret() or "",
            quiet=quiet,
        )
        auth = getattr(client, 'auth_handler', None)
        if auth is not None:
            auth.access_token = get_upstox_token()
        return CachedUpstoxClient(client), None

    except Exception as e:
        return None, f"Failed to initialize Upstox client: {str(e)}"


def get_upstox_client_with_token(access_token: str, quiet: bool = True):
    """Build a read-only client from an explicit access token.

    No order/write credential is involved: the backtest only reads candles.
    """
    from upstox_trader.config_and_utils.upstox_api import UpstoxAPI

    if not access_token:
        return None, "No access token provided and no broker connection found"

    try:
        client = UpstoxAPI(
            api_key=_resolve_api_key() or "",
            api_secret=_resolve_api_secret() or "",
            quiet=quiet,
        )
        auth = getattr(client, 'auth_handler', None)
        if auth is not None:
            auth.access_token = access_token

        return CachedUpstoxClient(client), None

    except Exception as e:
        return None, f"Failed to initialize Upstox client: {str(e)}"


# =============================================================================
# Shared helpers to DRY the duplicated run_single_stock_* logic in
# backtest/strategies/week52_chaser.py and week52_target.py (and potentially others)
# =============================================================================

from typing import Optional, Dict, Any, Tuple
from datetime import datetime, timedelta
import pandas as pd

IST = root_config.IST


def get_52w_backtest_dates(days: int) -> Tuple[str, str, int]:
    """Return (to_date, from_date, fetch_days) for data fetch."""
    today = datetime.now(IST)
    to_date = today.strftime('%Y-%m-%d')
    fetch_days = max(days + 400, 500)
    from_date = (today - timedelta(days=fetch_days)).strftime('%Y-%m-%d')
    return to_date, from_date, fetch_days


def normalize_ohlcv_utc(df: pd.DataFrame) -> pd.DataFrame:
    """Normalize raw Upstox OHLCV df to UTC index + required columns.

    Shared by the candle dispatch and the 52W wrappers.
    """
    df_copy = df[['open', 'high', 'low', 'close', 'volume']].copy()
    if not isinstance(df_copy.index, pd.DatetimeIndex):
        df_copy.index = pd.to_datetime(df_copy.index)
    if df_copy.index.tz is None:
        df_copy.index = df_copy.index.tz_localize('UTC')
    else:
        df_copy.index = df_copy.index.tz_convert('UTC')
    df_copy.sort_index(inplace=True)
    return df_copy


def filter_df_to_requested_range(df_utc: pd.DataFrame, days: int) -> Tuple[pd.DataFrame, Any]:
    """Return (df_for_backtest, cutoff_date) for the 'days' window."""
    today = datetime.now(IST)
    cutoff_date = (today - timedelta(days=days)).date()
    tz = df_utc.index.tz
    cutoff_ts = pd.Timestamp(cutoff_date, tz=tz) if tz is not None else pd.Timestamp(cutoff_date)
    df_for = df_utc[df_utc.index >= cutoff_ts]
    return df_for, cutoff_date


def filter_trades_by_cutoff(trades: list, cutoff_date: Any) -> list:
    """Filter trades whose entry_time (iso) >= cutoff in IST date."""
    if not trades:
        return trades
    filtered = []
    for t in trades:
        if t.get('entry_time'):
            try:
                entry_dt = datetime.fromisoformat(t['entry_time'].replace('Z', '+00:00'))
                if entry_dt.astimezone(IST).date() >= cutoff_date:
                    filtered.append(t)
            except Exception:
                # if parse fails keep or skip; prior code kept only parsable
                pass
    return filtered


def build_candle_data(df: pd.DataFrame) -> Dict[str, list]:
    """Build the candles dict shape expected by callers."""
    idx = df.index
    return {
        'index': [i.strftime('%Y-%m-%d') if hasattr(i, 'strftime') else str(i)[:10] for i in idx],
        'open': df['open'].tolist(),
        'high': df['high'].tolist(),
        'low': df['low'].tolist(),
        'close': df['close'].tolist(),
        'volume': df['volume'].tolist() if 'volume' in df.columns else [0] * len(df),
    }


def compute_52w_result_metrics(trades: list, include_costs: bool = True, strategy_kind: str = 'generic') -> Dict[str, Any]:
    """
    Common aggregation for the 'result' subdict + top counts.
    strategy_kind can be 'chaser' or 'target' to include appropriate exit buckets (harmless extra ok).
    """
    if not trades:
        return {}
    from .stats import compute_stats

    s = compute_stats(trades, include_costs=include_costs)
    pf = round(s['profit_factor'], 2) if s['profit_factor'] is not None else None

    res = {
        'trades': s['trades'],
        'wins': s['wins'],
        'losses': s['losses'],
        'breakeven': s['breakeven'],
        'win_rate': round(s['win_rate'], 1 if strategy_kind == 'chaser' else 2),
        'gross_pnl': s['gross_pnl'],
        'total_costs': s['total_costs'],
        'net_pnl': s['net_pnl'],
        'pf': pf,
        'profit_factor': pf,
        'expectancy': s['expectancy'],
        'avg_win': s['avg_win'],
        'avg_loss': s['avg_loss'],
        'gross_profit': s['gross_profit'],
        'gross_loss': s['gross_loss'],
        'max_drawdown': s['max_drawdown'],
        'maxdd': s['max_drawdown']['abs_inr'],
        'max_drawdown_pct': s['max_drawdown']['pct'],
        'sharpe_ratio': s['sharpe_ratio'],
        'net_pnl_pct': s['net_pnl_pct'],
    }

    # exit buckets (both strategies emit some; include what we can detect)
    for reason, key in [('TP', 'tp_exits'), ('SL', 'sl_exits'), ('TRAILING_STOP', 'trailing_exits'), ('MAX_HOLDING', 'max_hold_exits'), ('NEW_52W_HIGH', 'new_52w_exits')]:
        cnt = s['exits'].get(reason, 0)
        if cnt or key in ('tp_exits', 'sl_exits', 'trailing_exits', 'max_hold_exits'):  # always emit common ones
            res[key] = cnt

    return res


# =============================================================================
# Disk candle cache + bounded, retrying Upstox candle fetch
#
# Redis is unavailable in local/dev runs, so repeat and multi-symbol backtests
# previously re-fetched every candle window sequentially and could stall for
# minutes when Upstox returned 429s. CachedUpstoxClient wraps the real client
# returned by get_upstox_client_from_db / get_upstox_client_with_token: the disk
# cache is checked first, misses share a bounded local rate gate with short
# retries, and persistent provider failures record a typed reason instead of
# degrading into a bare "No data".
# =============================================================================

import hashlib
import json as _json
import os as _os
import pickle as _pickle
import tempfile as _tempfile
import threading as _threading
import time as _time
from collections import OrderedDict as _OrderedDict
from concurrent.futures import ThreadPoolExecutor as _ThreadPoolExecutor
from pathlib import Path as _Path
from typing import Any as _Any, Dict as _Dict, Optional as _Optional

import requests as _requests

CACHE_DIR = _Path(__file__).resolve().parent.parent / "experiments" / "data" / "backtest_candle_cache"
CACHE_VERSION = 1
#: Revalidate today's partial candle window while the NSE session is live.
TODAY_TTL_SECONDS = 60.0
#: Empty frames from the provider (genuinely no rows) get a short negative TTL.
EMPTY_TTL_SECONDS = 60.0
MAX_UPSTOX_CONCURRENCY = 4
MIN_REQUEST_GAP_SECONDS = 0.12
FETCH_RETRIES = 2
RETRY_DELAYS = (0.5, 1.0)
PER_SYMBOL_DEADLINE_SECONDS = 8.0
HTTP_CANDLE_TIMEOUT_SECONDS = 5.0
HTTP_OTHER_TIMEOUT_SECONDS = 15.0
PREWARM_MAX_WORKERS = 4
_MEM_CACHE_MAX = 256

_DISK_LOCK = _threading.RLock()
_SINGLEFLIGHT_LOCK = _threading.Lock()
_SINGLEFLIGHT: _Dict[str, _threading.Lock] = {}
_MEM_CACHE: "_OrderedDict[str, tuple]" = _OrderedDict()
_FETCH_SEMAPHORE = _threading.BoundedSemaphore(MAX_UPSTOX_CONCURRENCY)
_REQUEST_LOCK = _threading.Lock()
_LAST_REQUEST_MONO = 0.0
_429_COOLDOWN_UNTIL = 0.0
_ERRORS_LOCK = _threading.Lock()
_LAST_FETCH_ERRORS: _Dict[str, tuple] = {}


def _is_trading_session() -> bool:
    """True on an NSE trading day (weekday, exchange holiday calendar)."""
    try:
        from trading.calendar import is_trading_day
        return bool(is_trading_day(datetime.now(IST)))
    except Exception:
        from trading.utils import is_market_open as _imo
        return datetime.now(IST).weekday() < 5 and not _is_trading_holiday()


def _is_trading_holiday() -> bool:
    try:
        from trading.utils import is_trading_holiday
        return bool(is_trading_holiday(datetime.now(IST)))
    except Exception:
        return False


def _market_open() -> bool:
    try:
        from trading.utils import is_market_open
        return bool(is_market_open(datetime.now(IST)))
    except Exception:
        return False


def _session_key(to_date: str) -> str:
    now = datetime.now(IST)
    if to_date < now.date().isoformat():
        return 'historical'
    if _market_open():
        return f"live:{now.date().isoformat()}"
    from trading.calendar import last_completed_session_lenient
    return f"closed:{last_completed_session_lenient(now).isoformat()}"


def _cache_key(kind: str, symbol: str, params: _Dict[str, _Any]) -> str:
    canonical = _json.dumps({'v': CACHE_VERSION, 'kind': kind, 'symbol': str(symbol).strip().upper(), **params},
                            sort_keys=True, default=str)
    return hashlib.sha256(canonical.encode()).hexdigest()[:24]


def _cache_paths(kind: str, symbol: str, key: str):
    directory = CACHE_DIR / kind
    stem = f"{str(symbol).strip().upper()}_{key}"
    return directory / f"{stem}.pkl", directory / f"{stem}.meta"


def _meta_fresh(meta: _Any, session: str) -> bool:
    if not isinstance(meta, dict) or meta.get('version') != CACHE_VERSION:
        return False
    age = _time.time() - float(meta.get('saved_at') or 0)
    if session == 'historical':
        return True
    if session.startswith('live:'):
        return meta.get('session') == session and age <= TODAY_TTL_SECONDS
    if meta.get('empty') and age > EMPTY_TTL_SECONDS:
        return False
    return meta.get('session') == session


def _read_cache(kind: str, symbol: str, params: _Dict[str, _Any], session: str):
    key = _cache_key(kind, symbol, params)
    with _DISK_LOCK:
        hit = _MEM_CACHE.get(key)
        if hit is not None:
            saved_mono, hit_session, frame = hit
            if hit_session == session and (
                session == 'historical'
                or (session.startswith('live:') and _time.monotonic() - saved_mono <= TODAY_TTL_SECONDS)
                or (not getattr(frame, 'empty', True) or _time.monotonic() - saved_mono <= EMPTY_TTL_SECONDS)
            ):
                _MEM_CACHE.move_to_end(key)
                return frame
            del _MEM_CACHE[key]
        pkl_path, meta_path = _cache_paths(kind, symbol, key)
        try:
            with open(meta_path, 'r', encoding='utf-8') as fh:
                meta = _json.load(fh)
        except (OSError, ValueError):
            return None
        if not _meta_fresh(meta, session):
            return None
        try:
            with open(pkl_path, 'rb') as fh:
                frame = _pickle.load(fh)
        except (OSError, ValueError, _pickle.UnpicklingError, EOFError):
            return None
        _MEM_CACHE[key] = (_time.monotonic(), session, frame)
        _MEM_CACHE.move_to_end(key)
        while len(_MEM_CACHE) > _MEM_CACHE_MAX:
            _MEM_CACHE.popitem(last=False)
        return frame


def _atomic_write(path, payload: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = _tempfile.mkstemp(prefix='.tmp_', dir=str(path.parent))
    try:
        with _os.fdopen(fd, 'wb') as fh:
            fh.write(payload)
        _os.replace(tmp, path)
    finally:
        if _os.path.exists(tmp):
            _os.unlink(tmp)


def _write_cache(kind: str, symbol: str, params: _Dict[str, _Any], session: str, frame) -> None:
    key = _cache_key(kind, symbol, params)
    meta = {
        'version': CACHE_VERSION, 'saved_at': _time.time(), 'session': session,
        'rows': int(len(frame)) if frame is not None else 0,
        'empty': frame is None or bool(getattr(frame, 'empty', True)),
    }
    with _DISK_LOCK:
        pkl_path, meta_path = _cache_paths(kind, symbol, key)
        try:
            _atomic_write(pkl_path, _pickle.dumps(frame, protocol=_pickle.HIGHEST_PROTOCOL))
            _atomic_write(meta_path, _json.dumps(meta).encode('utf-8'))
        except (OSError, TypeError, _pickle.PicklingError):
            return
        _MEM_CACHE[key] = (_time.monotonic(), session, frame)
        _MEM_CACHE.move_to_end(key)
        while len(_MEM_CACHE) > _MEM_CACHE_MAX:
            _MEM_CACHE.popitem(last=False)


def _singleflight(key: str):
    with _SINGLEFLIGHT_LOCK:
        lock = _SINGLEFLIGHT.get(key)
        if lock is None:
            lock = _threading.Lock()
            _SINGLEFLIGHT[key] = lock
        return lock


def _record_fetch_error(symbol: str, message: str) -> None:
    with _ERRORS_LOCK:
        _LAST_FETCH_ERRORS[str(symbol).strip().upper()] = (_time.monotonic(), message)


def get_recent_fetch_error(symbol: str, since_mono: float) -> _Optional[str]:
    """Typed failure reason recorded for ``symbol`` since ``since_mono``, if any."""
    with _ERRORS_LOCK:
        entry = _LAST_FETCH_ERRORS.get(str(symbol).strip().upper())
    if entry is None or entry[0] < since_mono:
        return None
    return entry[1]


class _LocalCandleLimiter:
    """Bounded local rate gate that works when the Redis limiter is down.

    Caps concurrency at MAX_UPSTOX_CONCURRENCY, spaces request starts, and
    cools down briefly on HTTP 429 rather than hammering the endpoint.
    """

    def __init__(self):
        self._tls = _threading.local()

    def _session(self):
        session = getattr(self._tls, 'session', None)
        if session is None:
            session = _requests.Session()
            self._tls.session = session
        return session

    def execute(self, method: str, url: str, **kwargs):
        global _LAST_REQUEST_MONO, _429_COOLDOWN_UNTIL
        with _FETCH_SEMAPHORE:
            while True:
                with _REQUEST_LOCK:
                    now = _time.monotonic()
                    wait = max(_LAST_REQUEST_MONO + MIN_REQUEST_GAP_SECONDS - now,
                               _429_COOLDOWN_UNTIL - now)
                    if wait <= 0:
                        _LAST_REQUEST_MONO = now
                        break
                _time.sleep(min(wait, 0.5))
            is_candle = '/historical-candle/' in str(url)
            kwargs.setdefault('timeout', HTTP_CANDLE_TIMEOUT_SECONDS if is_candle else HTTP_OTHER_TIMEOUT_SECONDS)
            response = self._session().request(method, url, **kwargs)
            if response.status_code == 429:
                with _REQUEST_LOCK:
                    _429_COOLDOWN_UNTIL = max(_429_COOLDOWN_UNTIL, _time.monotonic() + 1.0)
            return response


_SHARED_LOCAL_LIMITER = _LocalCandleLimiter()


class CachedUpstoxClient:
    """Transparent proxy adding disk caching, bounded retries and typed errors."""

    def __init__(self, client):
        self._client = client
        # Replace the Redis-dependent queued limiter on this client only: fail-open
        # Redis previously allowed unbounded parallel Upstox bursts with 30s timeouts.
        setattr(client, 'queued_rl', _SHARED_LOCAL_LIMITER)

    def __getattr__(self, name):
        return getattr(self._client, name)

    def _fetch_with_retry(self, kind: str, method_name: str, params: _Dict[str, _Any], symbol: str):
        fn = getattr(self._client, method_name)
        deadline = _time.monotonic() + PER_SYMBOL_DEADLINE_SECONDS
        last_detail = 'no response'
        for attempt in range(FETCH_RETRIES + 1):
            remaining = deadline - _time.monotonic()
            if remaining <= 0.25:
                break
            try:
                result = fn(**params)
                if result is not None:
                    return result
                last_detail = 'provider returned no response (rate limit or HTTP error)'
            except Exception as exc:
                last_detail = f"{type(exc).__name__}: {str(exc)[:160]}"
            if attempt < FETCH_RETRIES and (deadline - _time.monotonic()) > RETRY_DELAYS[attempt] + 0.3:
                _time.sleep(RETRY_DELAYS[attempt])
        _record_fetch_error(
            symbol,
            f"market_data_unavailable: Upstox {kind} candles failed for {symbol} "
            f"after {FETCH_RETRIES + 1} attempts ({last_detail})",
        )
        return None

    def fetch_historical_data_v3(self, symbol: str, unit: str, interval: int,
                                 to_date: str, from_date: _Optional[str] = None,
                                 **kwargs):
        params = {
            'symbol': symbol, 'unit': unit, 'interval': interval,
            'to_date': to_date, 'from_date': from_date, **kwargs,
        }
        cache_params = {k: v for k, v in params.items() if k != 'symbol'}
        session = _session_key(str(to_date))
        cached = _read_cache('historical', symbol, cache_params, session)
        if cached is not None:
            return cached
        with _singleflight(_cache_key('historical', symbol, cache_params)):
            cached = _read_cache('historical', symbol, cache_params, session)
            if cached is not None:
                return cached
            frame = self._fetch_with_retry('historical', 'fetch_historical_data_v3', params, symbol)
            if frame is not None:
                _write_cache('historical', symbol, cache_params, session, frame)
            return frame

    def fetch_intraday_data_v3(self, symbol: str, interval: str, **kwargs):
        today = datetime.now(IST).date().isoformat()
        # Today's intraday endpoint has no bars on weekends/NSE holidays or
        # before the 09:15 IST open; skipping saves one Upstox call per symbol.
        now = datetime.now(IST)
        if not _is_trading_session() or now.hour * 60 + now.minute < 9 * 60 + 15:
            return None
        params = {'symbol': symbol, 'interval': str(interval), 'to_date': today, **kwargs}
        cache_params = {k: v for k, v in params.items() if k != 'symbol'}
        session = _session_key(today)
        cached = _read_cache('intraday', symbol, cache_params, session)
        if cached is not None:
            return cached
        with _singleflight(_cache_key('intraday', symbol, cache_params)):
            cached = _read_cache('intraday', symbol, cache_params, session)
            if cached is not None:
                return cached
            upstream_params = {k: v for k, v in params.items() if k != 'to_date'}
            frame = self._fetch_with_retry('intraday', 'fetch_intraday_data_v3', upstream_params, symbol)
            if frame is not None:
                _write_cache('intraday', symbol, cache_params, session, frame)
            return frame


def prefetch_candles(symbols, unit: str, interval, to_date: str, from_date: str,
                     *, include_intraday: bool = True,
                     max_workers: int = PREWARM_MAX_WORKERS) -> dict:
    """Warm the disk candle cache in bounded parallel before strategy.run().

    Strategies still execute sequentially; because their client proxy reads
    from the same cache, their per-symbol fetches become local hits.
    """
    stats = {'prefetched': 0, 'skipped': len(symbols), 'seconds': 0.0}
    if not symbols:
        return stats
    client, error = get_upstox_client_from_db(quiet=True)
    # Only prewarm for the real wrapped client; monkeypatched test fakes run
    # their own fetches directly and must not see extra calls.
    if error or not isinstance(client, CachedUpstoxClient):
        return stats
    t0 = _time.perf_counter()

    def _one(symbol):
        try:
            client.fetch_historical_data_v3(
                symbol=symbol, unit=unit, interval=interval,
                to_date=to_date, from_date=from_date,
            )
            if include_intraday:
                client.fetch_intraday_data_v3(symbol=symbol, interval=str(interval))
        except Exception:
            pass

    workers = max(1, min(max_workers, len(symbols)))
    with _ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(_one, symbols))
    stats['prefetched'] = len(symbols)
    stats['skipped'] = 0
    stats['seconds'] = round(_time.perf_counter() - t0, 3)
    return stats

