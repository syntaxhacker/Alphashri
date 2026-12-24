"""Shared replay data sources.

Two families of replay data live behind this module so every engine stops
re-implementing the same loader logic:

* ``load_daily_bars`` — NSE daily OHLCV bars for swing engines (originally
  inlined in ``trading/replay/engines/week52.py``).
* ``load_nq_session`` — NQ tick stream, 1m bars and optional overnight history
  (originally inlined in ``api/poc_nq._load_replay_data``).

The NQ loader imports ``scripts.*`` at call time on purpose so tests can patch
``scripts.nq_ticks.fetch_nq_ticks`` / ``scripts.smc_tick_eval.build_1m_bars``
exactly like the legacy endpoints did.
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta

from config import IST
from market_data.market_data import fetch_candles

# Process-level memo for NSE 1m sessions, keyed ``(SYMBOL, date)``. Bounded
# LRU: a long replay over many symbol/date pairs must not grow the process
# forever, and a hit refreshes recency so the active working set stays resident.
_NSE_1M_CACHE: dict[tuple[str, str], list[dict]] = {}
_NSE_1M_CACHE_MAX = 128

# Process-level memo for daily bars, keyed by the request identity:
# (symbol as requested, session date, lookback, resolved fetch function).
# Symbol case is kept exactly as passed (the fetch receives it unchanged), and
# the fetch object is part of the key so a patched/reconfigured source is a
# different entry. Each entry stores the bars, the monotonic fetch time and the
# last completed session at fetch time, so a same-day read follows the session
# contract below. Bounded FIFO.
_DAILY_BARS_CACHE: dict[tuple, tuple[list[dict], float, str]] = {}
_DAILY_BARS_CACHE_MAX = 64
#: Today's daily bar keeps moving while the exchange is open, so a today entry
#: is re-read after this short window (same shape as the candle cache's
#: ``TODAY_TTL_SECONDS``). Once the session is complete the entry is pinned to
#: that session instead, so weekends/holidays never churn it; historical dates
#: never expire. ``clear_replay_daily_cache`` stays as the explicit reset.
_DAILY_BARS_TODAY_TTL_SECONDS = 300.0


def clear_replay_daily_cache() -> None:
    """Drop memoized daily bars (call after a data refresh / admin sync)."""
    _DAILY_BARS_CACHE.clear()


def _now_ist() -> datetime:
    return datetime.now(IST)


def _monotonic() -> float:
    return time.monotonic()


def _is_today(date_str: str) -> bool:
    return str(date_str)[:10] == _now_ist().strftime("%Y-%m-%d")


def _market_open() -> bool:
    from trading import utils as trading_utils

    return trading_utils.is_market_open()


def _last_completed_session() -> str:
    from trading.calendar import last_completed_session

    return last_completed_session(_now_ist()).isoformat()


def _daily_bars_cached(key: tuple) -> list[dict] | None:
    """Memo hit for ``key``, honouring the today/historical freshness contract.

    Historical dates are immutable. Today's entry expires after a short TTL
    while the market is open and is pinned to the last completed session when
    it is closed; a stale entry is dropped so the next call refetches.
    """
    entry = _DAILY_BARS_CACHE.get(key)
    if entry is None:
        return None
    bars, stored_at, session = entry
    if not _is_today(key[1]):
        return bars
    try:
        market_open = _market_open()
    except Exception:
        market_open = True
    if market_open:
        if _monotonic() - stored_at <= _DAILY_BARS_TODAY_TTL_SECONDS:
            return bars
    else:
        try:
            if session == _last_completed_session():
                return bars
        except Exception:
            pass
    _DAILY_BARS_CACHE.pop(key, None)
    return None


def _store_daily_bars(key: tuple, bars: list[dict]) -> None:
    try:
        session = _last_completed_session()
    except Exception:
        session = ""
    _DAILY_BARS_CACHE[key] = (bars, _monotonic(), session)
    while len(_DAILY_BARS_CACHE) > _DAILY_BARS_CACHE_MAX:
        _DAILY_BARS_CACHE.pop(next(iter(_DAILY_BARS_CACHE)))


def _frame_to_bars(df) -> list[dict]:
    """Canonical OHLCV bar dicts, one per readable row, skipping bad rows.

    Uses ``itertuples`` instead of ``iterrows``: no per-row Series is built
    (the slowest pandas idiom), while each column value keeps its own dtype
    and the old per-row ``try/except`` skip contract is unchanged.
    """
    if df is None or df.empty:
        return []
    required = ("open", "high", "low", "close")
    # iterrows raised KeyError on every row for a missing column: all skipped.
    if any(name not in df.columns for name in required):
        return []
    has_volume = "volume" in df.columns
    volume_values = df["volume"].to_numpy() if has_volume else None
    bars: list[dict] = []
    for i, (ts, open_, high, low, close) in enumerate(
        df[list(required)].itertuples(index=True, name=None)
    ):
        try:
            volume = volume_values[i] if has_volume else 0
            bars.append({
                "time": int(ts.timestamp()),
                "open": float(open_),
                "high": float(high),
                "low": float(low),
                "close": float(close),
                "volume": float(volume) if volume == volume else 0.0,
            })
        except Exception:
            continue
    return bars


def load_daily_bars(symbol: str, date: str, lookback_days: int = 400, fetch=None) -> list[dict]:
    """Fetch NSE daily bars ending at ``date`` as canonical bar dicts.

    ``fetch`` defaults to :func:`market_data.market_data.fetch_candles` but can
    be injected so existing engines keep their patchable module-level symbol.
    Results are memoized per request identity (bounded); today's entry follows
    the session contract in :func:`_daily_bars_cached`, historical dates never
    expire.
    """
    fetch = fetch or fetch_candles
    key = (symbol, date, lookback_days, fetch)
    cached = _daily_bars_cached(key)
    if cached is not None:
        return cached
    to_date = date
    from_date = (datetime.fromisoformat(date) - timedelta(days=lookback_days + 260)).strftime("%Y-%m-%d")

    df = fetch(symbol, tf=1440, from_date=from_date, to_date=to_date)
    bars = _frame_to_bars(df)
    _store_daily_bars(key, bars)
    return bars


def _nse_1m_cached(key: tuple[str, str]) -> list[dict] | None:
    """Memo hit for ``key``, marking it most-recently used (LRU)."""
    cached = _NSE_1M_CACHE.get(key)
    if cached is not None:
        _NSE_1M_CACHE[key] = _NSE_1M_CACHE.pop(key)
    return cached


def _store_nse_1m(key: tuple[str, str], bars: list[dict]) -> None:
    _NSE_1M_CACHE[key] = bars
    while len(_NSE_1M_CACHE) > _NSE_1M_CACHE_MAX:
        _NSE_1M_CACHE.pop(next(iter(_NSE_1M_CACHE)))


def load_nse_1m(symbol: str, date: str, fetch=None) -> list[dict]:
    """Fetch one NSE session's 1m bars as canonical bar dicts.

    ``fetch`` defaults to :func:`market_data.market_data.fetch_candles` but can
    be injected (or the module-level symbol patched) so replay tests stay
    offline. Results are memoized per ``(SYMBOL, date)`` for the process in a
    bounded LRU. Returns ``[]`` on None / empty / exception.
    """
    fetch = fetch or fetch_candles
    key = (symbol.upper(), date)
    cached = _nse_1m_cached(key)
    if cached is not None:
        return cached

    try:
        df = fetch(symbol.upper(), tf=1, from_date=date, to_date=date, api_client=None)
    except Exception:
        return []

    bars = _frame_to_bars(df)

    _store_nse_1m(key, bars)
    return bars


def load_prev_daily_bar(symbol: str, date: str, fetch=None) -> list[dict]:
    """Return the single daily bar immediately before ``date`` (or ``[]``).

    Reuses :func:`load_daily_bars` with a short lookback so prior-session pivot
    levels can be derived without fetching the full history.
    """
    bars = load_daily_bars(symbol, date, lookback_days=30, fetch=fetch)
    cutoff = datetime.fromisoformat(date).replace(tzinfo=IST).timestamp()
    prior = [b for b in bars if b["time"] < cutoff]
    return prior[-1:] if prior else []


def load_nq_session(date: str, hist_hours: int = 0):
    """Return ``(ticks, bars, hist_bars, basis)`` for an NQ session.

    Ticks are sorted by timestamp; ``bars`` are 1m bars built from them and
    ``hist_bars`` is the optional overnight 1m history window ending at the
    session open.
    """
    from scripts.nq_ticks import fetch_nq_ticks
    from scripts.smc_tick_eval import build_1m_bars

    ticks, basis = fetch_nq_ticks(date)
    ticks = sorted(ticks, key=lambda t: t["timestamp"])  # single order for fills, subs, VWAP
    bars = build_1m_bars(ticks)
    hist_bars = []
    if hist_hours and hist_hours > 0 and bars:
        from scripts.smc_tick_eval import fetch_ticks

        prev = (datetime.fromisoformat(date) - timedelta(days=1)).date().isoformat()
        try:
            pticks = fetch_ticks(prev)
            cut = bars[0]["time"] - hist_hours * 3600
            hist_bars = [b for b in build_1m_bars(pticks) if b["time"] >= cut and b["time"] < bars[0]["time"]]
        except Exception:
            hist_bars = []
    return ticks, bars, hist_bars, basis
