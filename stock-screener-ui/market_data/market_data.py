"""
Universal market data fetching utility.

Single source of truth for fetching OHLCV candles from Upstox V3 API.
Supports multiple timeframes, resampling, and unified intraday/historical dispatch.

Usage:
    from market_data.market_data import fetch_candles, get_api_client

    # Fetch 5-minute candles for 15 days
    df = fetch_candles("RELIANCE", tf=5, from_date="2026-03-25", to_date="2026-04-09")

    # Fetch 1-minute candles and resample to 15-minute
    df = fetch_candles("TCS", tf=1, from_date="2026-04-09", to_date="2026-04-09", resample_to=15)

    # Unified timeframe fetch (all 13 ids, provider aggregation inside)
    df = fetch_candles_for_timeframe("INFY", "15m", lookback_bars=60)
"""

import logging
import math
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from datetime import datetime, timedelta
from typing import Dict, List, Optional

import numpy as np
import pandas as pd

logger = logging.getLogger(__name__)

_BASE = str(Path(__file__).parent.parent)
sys.path.insert(0, str(Path(_BASE).parent))  # for upstox_trader
sys.path.insert(0, _BASE)

import config
from api.upstox_token import get_upstox_token

_TF_TO_UPSTOX: Dict[int, tuple] = {
    1: ("minutes", 1),
    3: ("minutes", 1),  # 3m via 1m resample
    5: ("minutes", 5),
    10: ("minutes", 10),
    15: ("minutes", 15),
    30: ("minutes", 30),
    60: ("hours", 1),
    240: ("hours", 4),
    1440: ("days", 1),
    10080: ("weeks", 1),
    43200: ("months", 1),
}

_RESAMPLE_RULE: Dict[int, str] = {
    1: "1min",
    3: "3min",
    5: "5min",
    10: "10min",
    15: "15min",
    30: "30min",
    60: "1h",
    120: "2h",
    180: "3h",
    240: "4h",
    1440: "1D",
    10080: "1W",
    43200: "1ME",
}


def _resample_rule(minutes: int) -> str:
    """Pandas resample alias for a target width in minutes."""
    minutes = int(minutes)
    fixed = _RESAMPLE_RULE.get(minutes)
    if fixed is not None:
        return fixed
    if minutes % 43200 == 0:
        return f"{minutes // 43200}ME"
    if minutes % 10080 == 0:
        return f"{minutes // 10080}W"
    if minutes % 1440 == 0:
        return f"{minutes // 1440}D"
    if minutes % 60 == 0:
        return f"{minutes // 60}h"
    return f"{minutes}min"


# Native minutes -> registered timeframe id (chart_patterns.timeframes).
_MINUTES_TO_TF_ID: Dict[int, str] = {
    1: "1m",
    3: "3m",
    5: "5m",
    10: "10m",
    15: "15m",
    30: "30m",
    60: "1h",
    120: "2h",
    180: "3h",
    240: "4h",
    1440: "1D",
    10080: "1W",
    43200: "1M",
}

_IST = config.IST

#: Lookback (calendar days) for the 1D completed-session backfill. The
#: official Upstox daily endpoint lags the minute tape by >= 1 session (live
#: verified 2026-10-06: daily ended Oct 1 while the 1m tape had Oct 5), so a
#: 1D window ending today is topped up from the recent 1-minute tape. Sessions
#: older than this are never synthesized (the official endpoint owns history).
_DAILY_BACKFILL_LOOKBACK_DAYS = 10

_client_cache = None


def _reload_token_if_missing(client):
    """Attach the analytics token to a cached client that has none yet.

    A process can start before the analytics token is configured; a cached
    client then keeps ``access_token=None`` forever and candle fetches silently
    return empty. The token is resolved on use so a late configuration is
    picked up without a restart.
    """
    auth = getattr(client, "auth_handler", None)
    if auth is None or getattr(auth, "access_token", None):
        return client
    try:
        auth.access_token = get_upstox_token()
    except Exception:
        logger.debug("cached Upstox client token reload failed", exc_info=True)
    return client


def get_api_client():
    """Get the cached read-only Upstox client with the analytics token attached."""
    global _client_cache
    if _client_cache is not None:
        return _reload_token_if_missing(_client_cache)

    from upstox_trader.config_and_utils.upstox_api import UpstoxAPI

    try:
        token = get_upstox_token()
    except Exception:
        return None

    try:
        _client_cache = UpstoxAPI(
            api_key=config.UPSTOX_API_KEY,
            api_secret=config.UPSTOX_API_SECRET,
            quiet=True,
        )
        auth = getattr(_client_cache, "auth_handler", None)
        if auth is None:
            _client_cache = None
            return None
        auth.access_token = token
        return _client_cache
    except Exception:
        return None


def _lookback_days(spec_minutes: int, lookback_bars: int) -> int:
    """Calendar days needed to cover ``lookback_bars`` of ``spec_minutes`` bars.

    Shared helper (single definition): ``chart_patterns.candles`` imports it
    from here so both window computations use the same formula.
    """
    minutes = int(spec_minutes or 0)
    if minutes >= 43200:  # 1M
        bars_per_day = 1.0 / 30.0
    elif minutes >= 10080:  # 1W
        bars_per_day = 1.0 / 7.0
    elif minutes >= 1440:  # 1D (5 trading days per 7 calendar days)
        bars_per_day = 5.0 / 7.0
    else:  # intraday: ~375 trading minutes per NSE session
        bars_per_day = max(1.0, 375.0 / minutes) if minutes > 0 else 1.0
    days = math.ceil(lookback_bars / bars_per_day * 1.5)
    return max(1, min(3650, days))


_DELEGATING_LOCAL = threading.local()


def _delegate_to_pattern_candles(
    symbol: str,
    timeframe: str,
    *,
    from_date: str | None,
    to_date: str | None,
    as_of_date: str | None,
    include_partial_today: bool,
    max_lag_sessions: int | None = None,
    api_client=None,
) -> Optional[pd.DataFrame]:
    """Fetch a custom timeframe via ``chart_patterns.candles`` (source + resample)."""
    key = (str(symbol or "").upper(), str(timeframe))
    seen = getattr(_DELEGATING_LOCAL, "keys", None)
    if seen is None:
        seen = _DELEGATING_LOCAL.keys = set()
    if key in seen:
        return None
    seen.add(key)
    try:
        from chart_patterns.candles import fetch_for_timeframe

        kwargs = {
            "as_of_date": as_of_date or to_date,
            "api_client": api_client,
            "include_partial_today": bool(include_partial_today),
            "from_date": from_date,
        }
        # Only forward when set: the reader's default stays byte-identical.
        if max_lag_sessions is not None:
            kwargs["max_lag_sessions"] = int(max_lag_sessions)
        return fetch_for_timeframe(symbol, timeframe, **kwargs)
    except Exception:
        return None
    finally:
        seen.discard(key)


def fetch_candles_for_timeframe(
    symbol: str,
    timeframe: str,
    *,
    lookback_bars: int | None = None,
    from_date: str | None = None,
    to_date: str | None = None,
    as_of_date: str | None = None,
    include_partial_today: bool = False,
    daily_backfill: bool = True,
    max_lag_sessions: int | None = None,
    api_client=None,
) -> Optional[pd.DataFrame]:
    """Fetch OHLCV candles for every registered timeframe from one method.

    This is the single place that selects and combines the provider's
    multiple APIs (Upstox V3 historical + intraday). Callers never pick an
    endpoint; they only name a timeframe id from
    ``chart_patterns.timeframes`` (``"1m"|"3m"|"5m"|"10m"|"15m"|"30m"|
    "1h"|"2h"|"3h"|"4h"|"1D"|"1W"|"1M"``).

    Provider selection per timeframe:

    - native intraday (``<= 60m``): historical candles plus today's
      intraday tape when the window ends today, spliced with
      :func:`_concat_merge` (later/intraday bars win on overlap).
    - native daily/weekly/monthly (``>= 1440m``): historical only. On
      ``"1D"`` with a window ending today, sessions present in the recent
      1-minute tape but missing from the official daily frame (the daily
      endpoint lags the minute tape by >= 1 session) are backfilled as
      ordinary completed-session bars (always, not opt-in) — except the
      tape is not fetched at all when the frame already ends at the last
      completed session. With ``include_partial_today=True`` on ``"1D"``,
      one synthetic bar for the current session (aggregated from today's
      1-minute tape, never a "daily intraday" fetch) is appended unless the
      official daily bar for that date already exists (official wins);
      today's rows are reused from the backfill tape when it carries them
      so the provider sees at most one extra call.
    - non-native (registry ``source_tf`` set: ``3m`` from ``1m``,
      ``2h``/``3h`` from ``1h``): the source timeframe is fetched as above
      then resampled to the target width.

    Window: explicit ``from_date``/``to_date`` win when given; otherwise
    ``to_date`` defaults to ``as_of_date`` (historical pin) or today (IST)
    and ``from_date`` is derived via :func:`_lookback_days` from
    ``lookback_bars`` (or the registry ``max_lookback_days`` when
    ``lookback_bars`` is None).

    Args:
        symbol: Trading symbol (e.g., "RELIANCE").
        timeframe: Registered timeframe id (e.g., "15m", "1h", "1D").
        lookback_bars: Bars of history the window must cover (window sizing
            only; the full window frame is returned, callers slice).
        from_date: Window start "YYYY-MM-DD" (overrides lookback sizing).
        to_date: Window end "YYYY-MM-DD" (overrides ``as_of_date``/today).
        as_of_date: Historical pin for ``to_date`` when ``to_date`` is None.
        include_partial_today: Append the synthetic current-session bar on
            "1D" (opt-in; off by default).
        daily_backfill: On a live-edge "1D" window, splice completed sessions
            that the daily endpoint lags from the 1-minute tape (default).
            Set ``False`` for exactly one historical call per symbol; batch
            producers that already handle their own edge use this.
        max_lag_sessions: Completed-session tolerance for a 1D disk-cache
            read when the fetch delegates to ``chart_patterns.candles``.
            ``None`` keeps the reader's default; batch producers that publish
            an as-of stamp pass ``0``.
        api_client: Optional UpstoxAPI instance. If None, uses
            get_api_client().

    Returns:
        DataFrame with UTC DatetimeIndex and OHLCV columns, de-duplicated
        by timestamp (last wins), sorted ascending. Returns None on error.
        The frame is NOT cached or sliced; callers do that.

    Raises:
        ValueError: when ``timeframe`` is not a registered id.
    """
    from chart_patterns.timeframes import get_timeframe  # lazy: package __init__ is heavy

    spec = get_timeframe(timeframe)  # raises ValueError on unknown id
    minutes = int(spec.minutes)
    source_tf = spec.source_tf
    max_lookback = int(spec.max_lookback_days or 90)

    if minutes not in _TF_TO_UPSTOX and timeframe not in _MINUTES_TO_TF_ID.values():
        return _delegate_to_pattern_candles(
            symbol,
            timeframe,
            from_date=from_date,
            to_date=to_date,
            as_of_date=as_of_date,
            include_partial_today=include_partial_today,
            max_lag_sessions=max_lag_sessions,
            api_client=api_client,
        )

    today_str = datetime.now(_IST).strftime("%Y-%m-%d")
    eff_to = to_date or as_of_date or today_str
    if from_date is not None:
        eff_from = from_date
    else:
        if lookback_bars is not None:
            days = _lookback_days(minutes, int(lookback_bars))
        else:
            days = max_lookback
        try:
            eff_from = (
                datetime.strptime(eff_to, "%Y-%m-%d") - timedelta(days=days)
            ).strftime("%Y-%m-%d")
        except ValueError:
            eff_to = today_str
            eff_from = (
                datetime.strptime(eff_to, "%Y-%m-%d") - timedelta(days=days)
            ).strftime("%Y-%m-%d")

    api = api_client or get_api_client()
    if api is None:
        return None

    sym = symbol.upper()
    try:
        if source_tf is not None:
            src_minutes = int(get_timeframe(source_tf).minutes)
            base = _fetch_native_window(api, sym, src_minutes, eff_from, eff_to, today_str)
            if base is None or base.empty:
                return None
            df = _resample(base, minutes) if minutes != src_minutes else base
        elif minutes <= 60:
            df = _fetch_native_window(api, sym, minutes, eff_from, eff_to, today_str)
        else:
            df = _fetch_historical_window(api, sym, minutes, eff_from, eff_to)
            if (
                df is not None
                and not df.empty
                and timeframe == "1D"
                and eff_to == today_str
                and daily_backfill
            ):
                # Live edge: the official daily frame lags the minute tape by
                # >= 1 session, so top up missing *completed* sessions first.
                # Today's in-progress session stays opt-in (see below).
                # The tape is fetched at most once and skipped entirely when
                # the frame already ends at the last completed session.
                df = _daily_live_edge(
                    api, sym, df, today_str,
                    include_partial_today=bool(include_partial_today),
                )
    except Exception as exc:
        logger.warning(
            "candle fetch failed symbol=%s timeframe=%s from=%s to=%s error=%s",
            symbol, timeframe, eff_from, eff_to, exc,
        )
        return None

    if df is None or df.empty:
        return None

    df = _normalize_tz(df)
    if df.index.has_duplicates:
        df = df[~df.index.duplicated(keep="last")]
    if not df.index.is_monotonic_increasing:
        df = df.sort_index()
    return df


def fetch_candles(
    symbol: str,
    tf: int,
    from_date: str,
    to_date: str,
    resample_to: Optional[int] = None,
    api_client=None,
) -> Optional[pd.DataFrame]:
    """
    Fetch OHLCV candles for a symbol.

    Thin wrapper over :func:`fetch_candles_for_timeframe` (signature
    unchanged): maps the minute width to its registered timeframe id and
    applies ``resample_to`` when given.

    Args:
        symbol: Trading symbol (e.g., "RELIANCE")
        tf: Timeframe in minutes (1, 3, 5, 15, 30, 60, 120, 180, 240, 1440, ...)
        from_date: Start date "YYYY-MM-DD"
        to_date: End date "YYYY-MM-DD"
        resample_to: If set, resample fetched data to this TF (in minutes).
                     Useful for fetching 5m data and resampling to 15m/1h.
        api_client: Optional UpstoxAPI instance. If None, uses get_api_client().

    Returns:
        DataFrame with UTC DatetimeIndex and columns: open, high, low, close, volume, oi
        Returns None on error.
    """
    tf_id = _MINUTES_TO_TF_ID.get(tf)
    if tf_id is None:
        raise ValueError(f"Unsupported tf={tf}. Supported: {sorted(_MINUTES_TO_TF_ID)}")

    df = fetch_candles_for_timeframe(
        symbol,
        tf_id,
        from_date=from_date,
        to_date=to_date,
        api_client=api_client,
    )

    if df is None or df.empty:
        return None

    if resample_to is not None and resample_to != tf:
        df = _resample(df, resample_to)

    return df


def _fetch_native_window(
    api,
    symbol: str,
    tf_minutes: int,
    from_date: str,
    to_date: str,
    today_str: str,
) -> Optional[pd.DataFrame]:
    """Fetch one intraday-capable window: historical plus today's tape.

    Single-day windows for today hit only the intraday endpoint (the
    historical endpoint has nothing complete to add); multi-day windows
    ending today splice both legs via :func:`_concat_merge`. Both legs are
    floored to the minute first so sub-minute provider timestamp jitter
    cannot defeat the overlap de-duplication.
    """
    unit, interval = _TF_TO_UPSTOX[tf_minutes]

    # Single-day window for today: today's session is still in progress, so
    # the historical endpoint has nothing complete to add — fetch only
    # intraday and skip the extra historical call. Multi-day windows keep
    # the historical + intraday merge below.
    single_day_today = from_date == to_date == today_str
    if single_day_today:
        # The V3 intraday endpoint is minutes-based: `/minutes/{n}` where n is
        # the target timeframe in minutes. Using the unit's interval value here
        # would send 1 for tf=60 (unit "hours"), i.e. 1-minute candles.
        try:
            return api.fetch_intraday_data_v3(
                symbol=symbol,
                interval=str(tf_minutes),
            )
        except Exception:
            return None

    # Historical covers the completed sessions in the lookback window but
    # omits the in-progress one; the intraday endpoint supplies today's bars.
    # Fetch both for a window ending today and splice them — otherwise a
    # multi-day lookback collapses to today's handful of bars.
    try:
        df = api.fetch_historical_data_v3(
            symbol=symbol,
            unit=unit,
            interval=interval,
            to_date=to_date,
            from_date=from_date,
        )
    except Exception:
        df = None
    if df is None or getattr(df, "empty", True):
        # Historical leg unavailable (provider outage, or the 1m retention
        # window). Today's intraday is still valid history for an intraday
        # timeframe — returning None here silently emptied every 1m chart and
        # pattern scan until the next success.
        if to_date == today_str:
            try:
                return api.fetch_intraday_data_v3(
                    symbol=symbol,
                    interval=str(tf_minutes),
                )
            except Exception:
                return None
        return None
    if to_date == today_str:
        try:
            intraday = api.fetch_intraday_data_v3(
                symbol=symbol,
                interval=str(tf_minutes),
            )
        except Exception:
            intraday = None
        df = _concat_merge(_floor_to_minute(df), _floor_to_minute(intraday))
    return df


def _fetch_historical_window(
    api,
    symbol: str,
    tf_minutes: int,
    from_date: str,
    to_date: str,
) -> Optional[pd.DataFrame]:
    """Fetch one window via the historical endpoint only (tf > 60m)."""
    unit, interval = _TF_TO_UPSTOX[tf_minutes]
    try:
        return api.fetch_historical_data_v3(
            symbol=symbol,
            unit=unit,
            interval=interval,
            to_date=to_date,
            from_date=from_date,
        )
    except Exception as exc:
        # An expired token / rate-limit / bad payload used to look identical
        # to "no candles" to every caller. Keep fail-soft, but leave an
        # operator-visible trail with the symbol and window that failed.
        logger.warning(
            "historical window fetch failed symbol=%s tf=%s from=%s to=%s error=%s",
            symbol, tf_minutes, from_date, to_date, exc,
        )
        return None


def _daily_last_session_date(df: pd.DataFrame):
    """IST session date (``datetime.date``) of the frame's last bar, else None.

    Daily bars are stamped 18:30 UTC of the prior day, so the UTC calendar
    date is wrong — normalize through IST first. Never raises.
    """
    try:
        if df is None or getattr(df, "empty", True):
            return None
        return pd.Timestamp(df.index[-1]).tz_convert(_IST).normalize().date()
    except Exception:
        try:
            return pd.Timestamp(df.index[-1]).date()
        except Exception:
            return None


def _fetch_backfill_tape(api, symbol: str, today_str: str) -> Optional[pd.DataFrame]:
    """Fetch the recent 1-minute tape used for the 1D live edge.

    Single chunk (10 days < the 30-day minutes chunk size): one HTTP call.
    Returns the tz-normalized, sorted tape, or None on any failure.
    """
    try:
        window_from = (
            datetime.strptime(today_str, "%Y-%m-%d")
            - timedelta(days=_DAILY_BACKFILL_LOOKBACK_DAYS)
        ).strftime("%Y-%m-%d")
        tape = api.fetch_historical_data_v3(
            symbol=symbol,
            unit="minutes",
            interval=1,
            to_date=today_str,
            from_date=window_from,
        )
    except Exception:
        return None
    if tape is None or tape.empty:
        return None
    try:
        tape = _prepare_tape(tape)
    except Exception:
        return None
    return None if tape.empty else tape


def _prepare_tape(tape: pd.DataFrame) -> pd.DataFrame:
    """Normalize a raw tape to UTC and sort it once at the fetch boundary."""
    return _normalize_tz(tape).sort_index()


def _tape_session_rows(tape: pd.DataFrame, session_date) -> Optional[pd.DataFrame]:
    """Rows of ``tape`` belonging to one IST ``session_date`` (a date)."""
    try:
        day = pd.Timestamp(session_date).tz_localize("UTC").tz_convert(_IST).normalize()
        rows = tape[tape.index.tz_convert(_IST).normalize() == day]
        return rows if not rows.empty else None
    except Exception:
        return None


def _ensure_tape_normalized_sorted(tape: pd.DataFrame) -> pd.DataFrame:
    """Normalize/sort a tape only when it is not already UTC-sorted.

    The 1-minute tape is prepared once at the fetch boundary
    (:func:`_fetch_backfill_tape`); session-group aggregation passes already
    prepared slices through with ``_prepared=True``, so this is a cheap no-op
    for them while still accepting raw external callers.
    """
    idx = tape.index
    if getattr(idx, "tz", None) is None or str(idx.tz) != "UTC":
        return _prepare_tape(tape)
    if not idx.is_monotonic_increasing:
        return tape.sort_index()
    return tape


def _synthesize_bar_from_tape(
    tape: pd.DataFrame, *, _prepared: bool = False
) -> Optional[pd.DataFrame]:
    """Aggregate one session's 1-minute tape into a single daily bar.

    O = first open, H = max high, L = min low, C = last close, V = summed
    volume. Indexed at the tape session's IST midnight — the official daily
    convention (18:30 UTC of the prior day) — so the bar lands on the exact
    index the official bar will use and dedupe can't leave a duplicate.
    Returns None when the tape is empty. Never fetches a "daily intraday" —
    callers supply the 1-minute tape.
    """
    if tape is None or tape.empty:
        return None
    if not _prepared:
        tape = _ensure_tape_normalized_sorted(tape)
    if tape.empty:
        return None
    row = {
        "open": float(tape["open"].iloc[0]),
        "high": float(tape["high"].max()),
        "low": float(tape["low"].min()),
        "close": float(tape["close"].iloc[-1]),
    }
    if "volume" in tape.columns:
        row["volume"] = float(tape["volume"].sum())
    if "oi" in tape.columns:
        try:
            row["oi"] = float(tape["oi"].iloc[-1])
        except Exception:
            pass
    # Anchor at the session's IST midnight — the official daily convention is
    # 18:30 UTC of the prior day — so the synthetic bar lands on the exact index
    # the official bar will use and dedupe can't leave a duplicate.
    day = tape.index[-1].tz_convert(_IST).normalize().tz_convert("UTC")
    return pd.DataFrame([row], index=pd.DatetimeIndex([day]))


def _backfill_completed_daily_sessions(
    api, symbol: str, df: pd.DataFrame, today_str: str,
    tape: Optional[pd.DataFrame] = None,
) -> pd.DataFrame:
    """Top up a live-edge 1D frame with completed sessions missing from it.

    The official daily endpoint lags the minute tape by >= 1 session, so a
    session present in the recent 1-minute tape but absent from the daily
    frame gets a synthesized OHLCV bar (same aggregation as
    :func:`_synthesize_bar_from_tape`). Only sessions up to the last
    *completed* session are backfilled — the in-progress session stays
    opt-in via ``include_partial_today`` — and only sessions within
    ``_DAILY_BACKFILL_LOOKBACK_DAYS`` of today (the official endpoint owns
    older history; this also ignores stale mock tapes). Backfilled bars are
    ordinary completed-session bars: never flagged partial and safe to cache.
    Never raises: returns ``df`` unchanged on any failure. No-op when ``df``
    is empty (error contract: empty stays empty).

    ``tape`` is an already-fetched 1-minute tape (normalized or not); when
    None it is fetched once via :func:`_fetch_backfill_tape`. Passing the
    tape lets the 1D live edge share one fetch between the backfill and the
    opt-in synthetic today bar instead of hitting the provider twice.
    """
    if df is None or df.empty:
        return df
    try:
        today_date = datetime.strptime(today_str, "%Y-%m-%d").date()
    except (ValueError, TypeError):
        return df
    # Backfill through the last *completed* session — not merely "before
    # today": between the 15:30 close and midnight the just-closed session is
    # already final, and the official daily endpoint lags it by >= 1 session.
    # The in-progress session still stays opt-in via ``include_partial_today``.
    try:
        from chart_patterns.candles import _last_completed_session

        last_done = _last_completed_session()
    except Exception:
        last_done = None
    if tape is None:
        tape = _fetch_backfill_tape(api, symbol, today_str)
    if tape is None or tape.empty:
        return df
    try:
        tape = _ensure_tape_normalized_sorted(tape)
    except Exception:
        return df
    if tape.empty:
        return df
    try:
        session_days = tape.index.tz_convert(_IST).normalize()
    except Exception:
        return df
    # Precompute the frame's IST session dates once; rebuilding this index per
    # tape session made the loop O(sessions x daily bars).
    try:
        existing_session_days = set(df.index.tz_convert(_IST).normalize())
    except Exception:
        existing_session_days = set()
    parts: list[pd.DataFrame] = [df]
    for day, group in tape.groupby(session_days):
        try:
            session_date = pd.Timestamp(day).tz_convert(_IST).date()
        except Exception:
            continue
        cutoff = last_done if last_done is not None else (today_date - timedelta(days=1))
        if session_date > cutoff:
            continue  # in-progress/future session stays opt-in (include_partial_today)
        if (today_date - session_date).days > _DAILY_BACKFILL_LOOKBACK_DAYS:
            continue  # official history, not a recent gap
        if day in existing_session_days:
            continue  # official bar already covers this session
        bar = _synthesize_bar_from_tape(group, _prepared=True)
        if bar is not None and not bar.empty:
            parts.append(bar)
    if len(parts) == 1:
        return df
    try:
        return _concat_merge(*parts)
    except Exception:
        return df


def _daily_live_edge(
    api, symbol: str, df: pd.DataFrame, today_str: str,
    include_partial_today: bool,
) -> pd.DataFrame:
    """Apply the 1D live edge: gap backfill + optional synthetic today bar.

    Fast path (the common case): when the official daily frame already ends
    at the last completed session there is no gap to fill, so the 1-minute
    tape is never fetched — unless ``include_partial_today`` needs today's
    rows (one intraday call). Slow path: fetch the 10-day 1-minute tape
    once and share it between the completed-session backfill and the
    synthetic today bar, so the provider sees at most two calls (one without
    the flag) instead of three. Never raises: returns ``df`` unchanged on
    any failure.
    """
    if df is None or df.empty:
        return df
    try:
        today_date = datetime.strptime(today_str, "%Y-%m-%d").date()
    except (ValueError, TypeError):
        return df
    try:
        from chart_patterns.candles import (  # lazy: candles imports this module
            _last_completed_session,
        )
        last_done = _last_completed_session()
    except Exception:
        last_done = None
    try:
        last_bar = _daily_last_session_date(df)
    except Exception:
        last_bar = None

    # A synthetic "today" bar only exists on a trading day. On weekends and
    # holidays the previous code still fetched the 1-minute tape per symbol
    # (~2 s each) to synthesize a session that cannot exist.
    try:
        from chart_patterns.candles import _is_trading_day
        tradable_today = _is_trading_day(datetime.now(_IST).date())
    except Exception:
        tradable_today = True
    want_partial = bool(include_partial_today) and tradable_today

    tape: Optional[pd.DataFrame] = None
    if (
        last_done is not None
        and last_bar is not None
        and last_bar >= last_done
        and not want_partial
    ):
        return df  # current: no gap, no tape fetch
    if last_done is not None and last_bar is not None and last_bar >= last_done:
        tape = None  # current, but the flag below still needs today's rows
    else:
        tape = _fetch_backfill_tape(api, symbol, today_str)
        if tape is not None and not tape.empty:
            try:
                tape = _ensure_tape_normalized_sorted(tape)
            except Exception:
                tape = None
        if tape is not None and not tape.empty:
            df = _backfill_completed_daily_sessions(
                api, symbol, df, today_str, tape=tape
            )
    if want_partial and not _has_session_bar(df, pd.Timestamp.now(tz="UTC")):
        # Reuse today's rows from the already-fetched tape when present
        # (the historical minutes leg can carry the in-progress session);
        # otherwise fall back to one intraday fetch.
        synth: Optional[pd.DataFrame] = None
        if tape is not None and not tape.empty:
            try:
                today_rows = _tape_session_rows(tape, today_date)
                synth = _synthesize_bar_from_tape(today_rows, _prepared=True)
            except Exception:
                synth = None
        if (synth is None or synth.empty):
            # Tape had no rows for today (usual: the historical leg omits
            # the in-progress session) — one intraday fetch, as before.
            synth = _synthetic_today_bar(api, symbol)
        if (
            synth is not None
            and not synth.empty
            and not _has_session_bar(df, synth.index[0])
        ):
            try:
                df = _concat_merge(df, synth)
            except Exception:
                pass
    return df


def _synthetic_today_bar(api, symbol: str) -> Optional[pd.DataFrame]:
    """Aggregate today's 1-minute intraday tape into a single daily bar.

    O = first open, H = max high, L = min low, C = last close, V = summed
    volume. Indexed at the tape day (UTC midnight). Returns None when the
    tape is empty (pre-market/holiday) or the fetch fails. Never fetches a
    "daily intraday" — the 1-minute tape is the only source.
    """
    try:
        tape = api.fetch_intraday_data_v3(symbol=symbol, interval="1")
    except Exception:
        return None
    return _synthesize_bar_from_tape(tape)


#: Max instrument keys per /v3/market-quote/ohlc request (SDK documents ~500).
_OHLC_BATCH_CHUNK = 500

#: Max concurrent OHLC chunk fetches (chunks are ~0.4s each sequential;
#: a full 8-chunk cycle drops from ~3.2s to ~0.8s wall). Shared by I1 and 1d.
_I1_MAX_WORKERS = 8

_OHLC_EXECUTOR: Optional[ThreadPoolExecutor] = None
_OHLC_EXECUTOR_LOCK = threading.Lock()


def _get_ohlc_executor() -> ThreadPoolExecutor:
    """Process-wide bounded executor reused across OHLC chunk fetches/ticks."""
    global _OHLC_EXECUTOR
    if _OHLC_EXECUTOR is None:
        with _OHLC_EXECUTOR_LOCK:
            if _OHLC_EXECUTOR is None:
                _OHLC_EXECUTOR = ThreadPoolExecutor(
                    max_workers=_I1_MAX_WORKERS,
                    thread_name_prefix="ohlc-chunk",
                )
    return _OHLC_EXECUTOR


def _map_ohlc_chunks(chunks: list, fn) -> list:
    """Run ``fn`` over ``chunks`` on the reusable bounded executor.

    A single chunk runs inline (no executor hop). Chunk callables catch their
    own failures, so one bad chunk cannot poison the others; each result dict
    is merged by the caller in the parent thread.
    """
    if not chunks:
        return []
    if len(chunks) == 1:
        return [fn(chunks[0])]
    try:
        pool = _get_ohlc_executor()
    except Exception:
        return [fn(chunk) for chunk in chunks]
    futures = [pool.submit(fn, chunk) for chunk in chunks]
    results: list = []
    for future in futures:
        try:
            results.append(future.result())
        except Exception:
            results.append({})
    return results


#: Normalized symbol -> instrument key cache, scoped to the active DB session
#: factory so a test/process DB swap cannot reuse stale mappings.
_OHLC_KEY_CACHE_LOCK = threading.Lock()
_OHLC_KEY_CACHE_FACTORY = None
_OHLC_KEY_CACHE: dict[str, str] = {}
_OHLC_KEY_CACHE_FULLY_LOADED = False


def _reset_ohlc_instrument_key_cache() -> None:
    """Clear the normalized symbol->key cache (test/DB-reset helper)."""
    global _OHLC_KEY_CACHE_FACTORY, _OHLC_KEY_CACHE_FULLY_LOADED
    with _OHLC_KEY_CACHE_LOCK:
        _OHLC_KEY_CACHE_FACTORY = None
        _OHLC_KEY_CACHE.clear()
        _OHLC_KEY_CACHE_FULLY_LOADED = False


def _ohlc_instrument_keys(symbols: list[str]) -> dict[str, str]:
    """Map trading symbols to Upstox instrument keys (DB ``Instrument`` table).

    Single source for OHLC and watch live-price lookups; returns ``{}`` when
    the instruments table is unavailable. Never raises.

    The normalized symbol->key map is cached; cache misses query the plain
    indexable ``trading_symbol IN (...)`` column predicate so
    ``ix_instruments_segment_symbol_key`` is used instead of scanning every
    row with ``upper(trim(trading_symbol))``. If an exact-index query misses
    (legacy rows whose stored symbol differs only by case/whitespace), the
    NSE_EQ segment is read once through the same covering index and its rows
    normalized into the cache, preserving the previous Python-side matching.
    """
    global _OHLC_KEY_CACHE_FACTORY, _OHLC_KEY_CACHE_FULLY_LOADED
    from chart_patterns._symbols import norm_symbol

    want: set[str] = set()
    raw_by_norm: dict[str, set[str]] = {}
    for raw in symbols or []:
        sym = norm_symbol(raw)
        if not sym:
            continue
        want.add(sym)
        if isinstance(raw, str):
            text = raw.strip()
            if text:
                raw_by_norm.setdefault(sym, set()).add(text)
    if not want:
        return {}

    try:
        from db.database import SessionLocal
        from db.models import Instrument
    except Exception:
        return {}

    with _OHLC_KEY_CACHE_LOCK:
        if _OHLC_KEY_CACHE_FACTORY is not SessionLocal:
            _OHLC_KEY_CACHE_FACTORY = SessionLocal
            _OHLC_KEY_CACHE.clear()
            _OHLC_KEY_CACHE_FULLY_LOADED = False
        out = {s: _OHLC_KEY_CACHE[s] for s in want if s in _OHLC_KEY_CACHE}
        missing = sorted(want - out.keys())
        fully_loaded = _OHLC_KEY_CACHE_FULLY_LOADED

    if missing and not fully_loaded:
        candidates = set(missing)
        for sym in missing:
            candidates.update(raw_by_norm.get(sym, ()))
        db = None
        try:
            db = SessionLocal()
            rows = (
                db.query(Instrument.trading_symbol, Instrument.instrument_key)
                .filter(
                    Instrument.segment == "NSE_EQ",
                    Instrument.trading_symbol.in_(sorted(candidates)),
                )
                .all()
            )
            updates: dict[str, str] = {}
            for trading_symbol, instrument_key in rows:
                sym = norm_symbol(trading_symbol)
                if sym and instrument_key:
                    updates[sym] = str(instrument_key)
            still_missing = set(missing) - set(updates)
            if still_missing:
                # Legacy rows may differ by stored case/whitespace; read the
                # NSE_EQ segment once via the covering index and normalize.
                all_rows = (
                    db.query(
                        Instrument.trading_symbol, Instrument.instrument_key
                    )
                    .filter(Instrument.segment == "NSE_EQ")
                    .all()
                )
                for trading_symbol, instrument_key in all_rows:
                    sym = norm_symbol(trading_symbol)
                    if sym and instrument_key:
                        updates[sym] = str(instrument_key)
                fully_loaded = True
            with _OHLC_KEY_CACHE_LOCK:
                if _OHLC_KEY_CACHE_FACTORY is SessionLocal:
                    _OHLC_KEY_CACHE.update(updates)
                    if fully_loaded:
                        _OHLC_KEY_CACHE_FULLY_LOADED = True
                    out = {
                        s: _OHLC_KEY_CACHE[s]
                        for s in want
                        if s in _OHLC_KEY_CACHE
                    }
        except Exception:
            logger.debug("instrument key lookup failed", exc_info=True)
        finally:
            if db is not None:
                try:
                    db.close()
                except Exception:
                    pass
    return out


def _ohlc_bar_frame(open_, high, low, close, volume, day=None) -> pd.DataFrame:
    """Single-row daily bar indexed at the session's IST midnight (UTC).

    Shares the same index convention as :func:`_synthesize_bar_from_tape`
    (session IST midnight in UTC), so a batch bar slots into a daily frame
    the same way a tape-synthesized bar does. OHLCV is only approximately
    equivalent — quote open/high/low/close/volume vs 1-minute tape
    aggregation — not byte-identical.
    """
    if day is None:
        day = datetime.now(_IST).date()
    ts = pd.Timestamp(day)
    if ts.tz is None:
        ts = ts.tz_localize(_IST)
    else:
        ts = ts.tz_convert(_IST)
    ts = ts.normalize().tz_convert("UTC")
    row = {
        "open": float(open_),
        "high": float(high),
        "low": float(low),
        "close": float(close),
    }
    try:
        row["volume"] = float(volume) if volume is not None else 0.0
    except (TypeError, ValueError):
        row["volume"] = 0.0
    return pd.DataFrame([row], index=pd.DatetimeIndex([ts]))


def _ohlc_block(quote):
    """Return the OHLC block used for one quote (live_ohlc > ohlc > quote).

    Mirrors the block selection in :func:`_quote_ohlcv` so the freshness
    check reads the timestamp of the same block that supplies OHLCV.
    Never raises.
    """
    if quote is None:
        return None
    try:
        if isinstance(quote, dict):
            return quote.get("live_ohlc") or quote.get("ohlc") or quote
        return (
            getattr(quote, "live_ohlc", None)
            or getattr(quote, "ohlc", None)
            or quote
        )
    except Exception:
        return None


def _ts_raw(obj, names) -> object:
    """First non-None ``names`` value from a dict or model object."""
    if obj is None:
        return None
    for name in names:
        try:
            if isinstance(obj, dict):
                value = obj.get(name)
            else:
                value = getattr(obj, name, None)
        except Exception:
            value = None
        if value is not None:
            return value
    return None


def _parse_ts_utc(value):
    """UTC ``pd.Timestamp`` for a quote timestamp, else None.

    Accepts epoch seconds or milliseconds (int/float or numeric string),
    ISO strings, datetimes and pandas Timestamps. SDK ``OhlcV3.ts`` is an
    int epoch; naive values are assumed UTC (Upstox tape convention).
    Never raises.
    """
    if value is None or isinstance(value, bool):
        return None
    try:
        if isinstance(value, (int, float)):
            num = float(value)
            if num <= 0:
                return None
            if num > 1e11:  # epoch milliseconds
                ts = pd.Timestamp(int(num), unit="ms", tz="UTC")
            elif num > 1e9:  # epoch seconds
                ts = pd.Timestamp(int(num), unit="s", tz="UTC")
            else:
                return None
            return ts.tz_convert("UTC")
        if isinstance(value, datetime):
            ts = pd.Timestamp(value)
            if pd.isna(ts):
                return None
            if ts.tz is None:
                ts = ts.tz_localize("UTC")
            return ts.tz_convert("UTC")
        if isinstance(value, str):
            text = value.strip()
            if not text:
                return None
            # Numeric epoch carried as a string.
            if text.replace(".", "", 1).lstrip("-").isdigit():
                try:
                    return _parse_ts_utc(float(text))
                except Exception:
                    return None
            ts = pd.Timestamp(text)
            if pd.isna(ts):
                return None
            if ts.tz is None:
                ts = ts.tz_localize("UTC")
            return ts.tz_convert("UTC")
        ts = pd.Timestamp(value)
        if pd.isna(ts):
            return None
        if ts.tz is None:
            ts = ts.tz_localize("UTC")
        return ts.tz_convert("UTC")
    except Exception:
        return None


def _parse_ts_ist_date(value):
    """IST calendar date of a quote timestamp, else None. Never raises."""
    ts = _parse_ts_utc(value)
    if ts is None:
        return None
    try:
        return ts.tz_convert(_IST).date()
    except Exception:
        return None


def _quote_ts_ist_date(quote):
    """IST date of the quote's own session timestamp, else None.

    Preferred source is the OHLC block's ``ts`` (SDK ``OhlcV3.ts``;
    ``MarketQuoteOHLCV3`` carries no quote-level timestamp), falling back
    to quote-level ``last_traded_timestamp``/``timestamp``/
    ``last_trade_time`` when the block has none. Never raises.
    """
    try:
        block = _ohlc_block(quote)
    except Exception:
        return None
    raw = _ts_raw(block, ["ts", "timestamp", "last_traded_timestamp", "last_trade_time"])
    if raw is not None:
        parsed = _parse_ts_ist_date(raw)
        if parsed is not None:
            return parsed
    if block is not quote:
        raw_quote = _ts_raw(
            quote, ["last_traded_timestamp", "timestamp", "last_trade_time", "ts"]
        )
        if raw_quote is not None:
            return _parse_ts_ist_date(raw_quote)
    return None


def _batch_bar_session_allowed(now=None) -> bool:
    """Fallback freshness guard when the quote carries no timestamp.

    Accepts the batch bar only during the live session
    (:func:`trading.utils.is_market_open`) or after the 15:30 IST close
    on a trading day (the final bar). Pre-market, weekend and holiday
    quotes — where Upstox returns the previous session's close — are
    rejected so the scan falls back to the per-symbol tape path (which
    returns nothing pre-market). Never raises; fails closed.
    """
    if now is None:
        try:
            now = datetime.now(_IST)
        except Exception:
            return False
    if not isinstance(now, datetime):
        return False
    try:
        if now.tzinfo is None:
            now = now.replace(tzinfo=_IST)
        else:
            now = now.astimezone(_IST)
    except Exception:
        return False
    try:
        from trading.utils import is_market_open, is_trading_holiday
    except Exception:
        try:
            if now.weekday() >= 5:
                return False
            minutes = now.hour * 60 + now.minute
            if 9 * 60 + 15 <= minutes <= 15 * 60 + 30:
                return True
            return minutes >= 15 * 60 + 30
        except Exception:
            return False
    try:
        try:
            if is_market_open(now):
                return True
        except TypeError:
            if is_market_open():
                return True
    except Exception:
        pass
    try:
        if now.weekday() >= 5:
            return False
    except Exception:
        return False
    try:
        try:
            if is_trading_holiday(now):
                return False
        except TypeError:
            if is_trading_holiday():
                return False
    except Exception:
        pass
    try:
        close = datetime(now.year, now.month, now.day, 15, 30, tzinfo=_IST)
    except Exception:
        try:
            return now.hour * 60 + now.minute >= 15 * 60 + 30
        except Exception:
            return False
    return now >= close


def _quote_is_fresh(quote) -> bool:
    """True when a batch quote belongs to today's IST session.

    When the quote carries a trustworthy timestamp (OHLC block ``ts`` or
    quote-level ``last_traded_timestamp``/``timestamp``) its IST date must
    equal today. Without one, the session-time guard applies (live
    session or after-close on a trading day). Never raises.
    """
    try:
        ts_date = _quote_ts_ist_date(quote)
    except Exception:
        ts_date = None
    if ts_date is not None:
        try:
            today = datetime.now(_IST).date()
        except Exception:
            return False
        return ts_date == today
    return _batch_bar_session_allowed()


def _quote_ohlcv(quote) -> Optional[tuple]:
    """Extract ``(open, high, low, close, volume)`` from an OHLC quote.

    Accepts the SDK ``MarketQuoteOHLCV3`` model or a plain dict; prefers the
    live-session ``live_ohlc`` block, falls back to a flat ``ohlc`` block or
    the quote itself. Returns None when unreadable. Never raises.
    """
    if quote is None:
        return None
    try:
        if isinstance(quote, dict):
            ohlc = quote.get("live_ohlc") or quote.get("ohlc") or quote
            if not isinstance(ohlc, dict):
                return None
            get = ohlc.get
            volume = ohlc.get("volume")
            if volume is None:
                volume = quote.get("volume")
            if volume is None:
                volume = quote.get("last_price")
        else:
            ohlc = (
                getattr(quote, "live_ohlc", None)
                or getattr(quote, "ohlc", None)
                or quote
            )
            get = lambda k: getattr(ohlc, k, None)
            volume = getattr(ohlc, "volume", None)
            if volume is None:
                volume = getattr(quote, "volume", None)
            if volume is None:
                volume = getattr(quote, "last_price", None)
        o = float(get("open"))
        h = float(get("high"))
        l = float(get("low"))
        c = float(get("close"))
    except (TypeError, ValueError, AttributeError):
        return None
    if not (o > 0 and h > 0 and l > 0 and c > 0):
        return None
    return o, h, l, c, volume


#: Reusable (thread-local) Upstox V3 SDK client per thread, keyed by SDK class
#: identity + token so connection pools survive chunks/ticks while tests and
#: token rotations rebuild safely.
_OHLC_SDK_LOCAL = threading.local()


def _get_market_quote_v3_api(
    token: str,
    *,
    api_client_cls=None,
    configuration_cls=None,
    market_quote_api_cls=None,
):
    """Return this thread's cached ``MarketQuoteV3Api`` for ``token``.

    Connection pools survive repeated chunks/ticks on the same worker thread.
    The cache key includes the active SDK class identities and token so tests
    that monkeypatch the SDK, and token rotations, rebuild safely.
    """
    if (
        api_client_cls is None
        or configuration_cls is None
        or market_quote_api_cls is None
    ):
        from upstox_client import (
            ApiClient as _DefaultApiClient,
            Configuration as _DefaultConfiguration,
        )
        from upstox_client.api.market_quote_v3_api import (
            MarketQuoteV3Api as _DefaultMarketQuoteV3Api,
        )

        if api_client_cls is None:
            api_client_cls = _DefaultApiClient
        if configuration_cls is None:
            configuration_cls = _DefaultConfiguration
        if market_quote_api_cls is None:
            market_quote_api_cls = _DefaultMarketQuoteV3Api

    key = (
        configuration_cls,
        api_client_cls,
        market_quote_api_cls,
        token,
    )
    entry = getattr(_OHLC_SDK_LOCAL, "market_quote_v3", None)
    if entry is not None and entry[0] == key:
        return entry[1]
    configuration = configuration_cls()
    configuration.access_token = token
    api = market_quote_api_cls(api_client_cls(configuration))
    _OHLC_SDK_LOCAL.market_quote_v3 = (key, api)
    return api


_OHLC_RATE_LIMITER = None
_OHLC_RATE_LIMITER_CLS = None
_OHLC_RATE_LIMITER_LOCK = threading.Lock()


def _get_ohlc_rate_limiter():
    """Reuse one api-consumer limiter instead of re-registering per chunk."""
    global _OHLC_RATE_LIMITER, _OHLC_RATE_LIMITER_CLS
    from upstox_trader.rate_limiter import UpstoxRateLimiter

    with _OHLC_RATE_LIMITER_LOCK:
        if (
            _OHLC_RATE_LIMITER is None
            or _OHLC_RATE_LIMITER_CLS is not UpstoxRateLimiter
        ):
            _OHLC_RATE_LIMITER = UpstoxRateLimiter(consumer="api")
            _OHLC_RATE_LIMITER_CLS = UpstoxRateLimiter
        return _OHLC_RATE_LIMITER


def _ohlc_chunk_allowed() -> bool:
    """Count one bulk OHLC chunk against the shared Upstox limiter.

    Lazily imports ``upstox_trader.rate_limiter.UpstoxRateLimiter`` (this
    module already puts its parent on ``sys.path``), reuses a module-level
    instance, and acquires with ``consumer="api"``. Fail-open: an
    import/construction/acquire failure proceeds uncounted (the limiter itself
    already fail-opens when Redis is down); only an explicit
    ``acquire(...) is False`` blocks the chunk (and logs a warning so the skip
    is observable). Never raises.
    """
    try:
        limiter = _get_ohlc_rate_limiter()
    except Exception:
        return True
    try:
        allowed = bool(limiter.acquire(timeout=2))
    except Exception:
        return True
    if not allowed:
        logger.warning(
            "bulk OHLC chunk skipped: api rate limiter denied acquire "
            "(consumer=api)"
        )
        return False
    return True


def _ohlc_syms_for_key(syms_by_key: dict, wire_key, quote):
    """Symbols for one payload entry, resolving the V3 key formats.

    V3 keys the payload by "NSE_EQ:SYMBOL" while the body carries the
    pipe-separated instrument key in ``instrument_token``; older payloads
    used the pipe key directly, so accept both. Shared by the 1d batch
    and the I1 batch so alias symbols (symbols sharing one key) emit for
    both. Returns None when the entry maps to no requested symbol.
    """
    key = (
        quote.get("instrument_token")
        if isinstance(quote, dict)
        else getattr(quote, "instrument_token", None)
    )
    key = str(key or wire_key)
    syms_for_key = syms_by_key.get(key)
    if not syms_for_key and ":" in key:
        syms_for_key = syms_by_key.get(key.replace(":", "|", 1))
    return syms_for_key


def _i1_bar(block) -> Optional[dict]:
    """One I1 OHLC block -> BarDict, else None. Never raises.

    BarDict is ``{"open", "high", "low", "close", "volume": float, "ts"}``
    with ``ts`` a tz-aware UTC ``pd.Timestamp`` parsed from the block
    (epoch seconds/milliseconds or ISO). A block is invalid — and skipped
    — when any OHLC fails the ``> 0`` check mirrored from
    :func:`_quote_ohlcv`, or when it carries no parseable timestamp.
    ``volume`` falls back to 0.0 when missing/unusable.
    """
    if block is None:
        return None
    try:
        o = float(_ts_raw(block, ["open"]))
        h = float(_ts_raw(block, ["high"]))
        l = float(_ts_raw(block, ["low"]))
        c = float(_ts_raw(block, ["close"]))
    except (TypeError, ValueError, AttributeError):
        return None
    if not (o > 0 and h > 0 and l > 0 and c > 0):
        return None
    ts = _parse_ts_utc(
        _ts_raw(block, ["ts", "timestamp", "last_traded_timestamp", "last_trade_time"])
    )
    if ts is None:
        return None
    raw_volume = _ts_raw(block, ["volume"])
    try:
        volume = float(raw_volume) if raw_volume is not None else 0.0
    except (TypeError, ValueError):
        volume = 0.0
    try:
        if math.isnan(volume):
            volume = 0.0
    except Exception:
        volume = 0.0
    return {
        "open": o,
        "high": h,
        "low": l,
        "close": c,
        "volume": float(volume),
        "ts": ts,
    }


def _quote_i1(quote) -> Optional[dict]:
    """Extract ``{"live", "prev", "last_price"}`` from an I1 quote.

    Mirrors :func:`_quote_ohlcv` block selection for the live bar
    (``live_ohlc`` > ``ohlc`` > quote itself); ``prev`` is the quote's
    ``prev_ohlc`` block (the authoritative closed 1m bar the I1 interval
    returns alongside the forming minute). Each side is validated
    independently: an invalid/missing live block yields ``live=None``
    (the entry still emits when ``prev`` is valid — dropping it would
    lose that closed minute) and an invalid/missing prev block yields
    ``prev=None``. Returns None only when BOTH blocks are invalid (no
    valid OHLC + parseable ts on either side). Never raises.
    """
    if quote is None:
        return None
    try:
        live_block = (
            _ts_raw(quote, ["live_ohlc"]) or _ts_raw(quote, ["ohlc"]) or quote
        )
        live = _i1_bar(live_block)
        prev_block = _ts_raw(quote, ["prev_ohlc"])
        prev = _i1_bar(prev_block) if prev_block is not None else None
        if live is None and prev is None:
            return None
        raw_last = _ts_raw(quote, ["last_price"])
        try:
            last_price = float(raw_last) if raw_last is not None else None
        except (TypeError, ValueError):
            last_price = None
        if last_price is not None:
            try:
                if math.isnan(last_price):
                    last_price = None
            except Exception:
                last_price = None
        return {"live": live, "prev": prev, "last_price": last_price}
    except Exception:
        return None


def _fetch_1d_chunk(
    chunk,
    *,
    token,
    interval,
    syms_by_key: dict,
) -> dict[str, pd.DataFrame]:
    """Fetch and parse one 1d OHLC chunk in the calling thread. Never raises.

    Each worker reuses its thread-local SDK client (connection pool) and
    counts the call against the shared limiter via :func:`_ohlc_chunk_allowed`.
    ``syms_by_key`` is read-only; results go into a chunk-local dict that the
    parent merges after all chunks complete.
    """
    try:
        if not _ohlc_chunk_allowed():
            return {}
        mq = _get_market_quote_v3_api(token)
        resp = mq.get_market_quote_ohlc(
            interval=interval, instrument_key=",".join(chunk),
            _request_timeout=10,
        )
    except Exception:
        return {}
    if isinstance(resp, dict):
        data = resp.get("data")
    else:
        data = getattr(resp, "data", None)
    if not isinstance(data, dict):
        return {}
    out: dict[str, pd.DataFrame] = {}
    for wire_key, quote in data.items():
        try:
            syms_for_key = _ohlc_syms_for_key(syms_by_key, wire_key, quote)
            if not syms_for_key:
                continue
            vals = _quote_ohlcv(quote)
            if vals is None:
                continue
            if not _quote_is_fresh(quote):
                continue
            for sym in syms_for_key:
                out[sym] = _ohlc_bar_frame(*vals)
        except Exception:
            continue
    return out


def fetch_ohlc_batch(
    symbols: list[str], interval: str = "1d",
) -> dict[str, pd.DataFrame]:
    """Batch-fetch today's OHLC snapshot for many symbols via
    ``GET /v3/market-quote/ohlc``.

    Resolves instrument keys (DB ``Instrument`` table), chunks at most
    ``_OHLC_BATCH_CHUNK`` keys per request, fetches chunks concurrently on the
    reusable bounded executor (each worker reusing its thread-local SDK client
    for that chunk), and builds one synthetic daily bar per symbol keyed by
    trading symbol (upper). Each bar is indexed at the session's IST midnight
    in UTC — the same index convention as :func:`_synthetic_today_bar` (OHLCV
    only approximately equivalent: quote OHLC/volume vs 1-minute tape
    aggregation) — so it can be appended to a daily frame in place of a
    per-symbol 1-minute tape fetch.

    Freshness: a quote is accepted only when it belongs to today's IST
    session. When the quote carries a trustworthy timestamp (OHLC block
    ``ts`` or quote-level ``last_traded_timestamp``/``timestamp``) its IST
    date must equal today; without one the session-time guard applies —
    accepted only live (``is_market_open()``) or after the 15:30 IST close
    on a trading day. Stale/pre-market quotes (which carry the previous
    session's close) are rejected so the scan falls back to the per-symbol
    tape path.

    Never raises: returns ``{}`` on any failure (missing analytics token, unresolved
    keys, HTTP error, bad payload) and ``{}`` for an empty symbol list.
    """
    syms = [str(s).upper() for s in (symbols or []) if str(s or "").strip()]
    if not syms:
        return {}
    try:
        import upstox_client  # noqa: F401
        import upstox_client.api.market_quote_v3_api  # noqa: F401
    except Exception:
        return {}
    keys = _ohlc_instrument_keys(syms)
    if not keys:
        return {}
    try:
        token = get_upstox_token()
    except Exception:
        return {}
    # Symbols may share an instrument key (alias rows); keep every symbol
    # per key so both emit the bar, and dedupe keys for the wire.
    syms_by_key: dict[str, list[str]] = {}
    for sym, key in keys.items():
        syms_by_key.setdefault(key, []).append(sym)
    key_list = list(dict.fromkeys(keys[s] for s in syms if s in keys))
    chunks = [
        key_list[i : i + _OHLC_BATCH_CHUNK]
        for i in range(0, len(key_list), _OHLC_BATCH_CHUNK)
    ]
    if not chunks:
        return {}

    def _run(chunk):
        return _fetch_1d_chunk(
            chunk, token=token, interval=interval, syms_by_key=syms_by_key,
        )

    out: dict[str, pd.DataFrame] = {}
    try:
        for part in _map_ohlc_chunks(chunks, _run):
            out.update(part)
    except Exception:
        pass
    return out


def _fetch_i1_chunk(
    chunk,
    *,
    token,
    api_client_cls,
    configuration_cls,
    market_quote_api_cls,
    syms_by_key: dict,
) -> dict:
    """Fetch and parse one I1 chunk in the calling thread. Never raises.

    Thread-safety by construction: each worker thread reuses its own
    thread-local ``Configuration``/``ApiClient``/``MarketQuoteV3Api`` (only
    the token string is passed in, never logged) and the shared module-level
    rate limiter via :func:`_ohlc_chunk_allowed`, so connection pools survive
    chunks/ticks while clients are never shared across threads.
    ``syms_by_key`` is read-only here; results go into a chunk-local dict the
    parent merges. A refused limiter chunk, an SDK failure, or a bad payload
    yields ``{}`` for this chunk only.
    """
    try:
        if not _ohlc_chunk_allowed():
            return {}
        try:
            mq = _get_market_quote_v3_api(
                token,
                api_client_cls=api_client_cls,
                configuration_cls=configuration_cls,
                market_quote_api_cls=market_quote_api_cls,
            )
            resp = mq.get_market_quote_ohlc(
                interval="I1", instrument_key=",".join(chunk),
                _request_timeout=10,
            )
        except Exception:
            return {}
        if isinstance(resp, dict):
            data = resp.get("data")
        else:
            data = getattr(resp, "data", None)
        if not isinstance(data, dict):
            return {}
        out: dict[str, dict] = {}
        for wire_key, quote in data.items():
            try:
                syms_for_key = _ohlc_syms_for_key(syms_by_key, wire_key, quote)
                if not syms_for_key:
                    continue
                entry = _quote_i1(quote)
                if entry is None:
                    continue
                for sym in syms_for_key:
                    out[sym] = {
                        "live": (
                            dict(entry["live"])
                            if entry["live"] is not None
                            else None
                        ),
                        "prev": (
                            dict(entry["prev"])
                            if entry["prev"] is not None
                            else None
                        ),
                        "last_price": entry["last_price"],
                    }
            except Exception:
                continue
        return out
    except Exception:
        return {}


def fetch_ohlc_batch_i1(symbols: list[str]) -> dict[str, dict]:
    """Batch-fetch the current 1-minute bars for many symbols (``interval="I1"``).

    One ``GET /v3/market-quote/ohlc`` call per ``_OHLC_BATCH_CHUNK`` keys
    (instrument keys resolved via :func:`_ohlc_instrument_keys`, aliased
    symbols sharing a key both emit), each chunk counted against the
    shared Upstox limiter before the request (see
    :func:`_ohlc_chunk_allowed`); a chunk the limiter refuses is skipped.
    Chunks fetch concurrently on the process-wide bounded
    ``ThreadPoolExecutor`` (at most ``_I1_MAX_WORKERS`` workers; a single
    chunk runs inline) with a thread-local SDK client inside each worker
    (:func:`_fetch_i1_chunk`); the ``1d`` batch path uses the same runner.

    Returns ``{symbol_upper: entry}`` where entry is::

        {
          "live": BarDict | None,
          "prev": BarDict | None,
          "last_price": float | None,
        }

    with ``BarDict = {"open": float, "high": float, "low": float,
    "close": float, "volume": float, "ts": pd.Timestamp}`` (``ts``
    tz-aware UTC, parsed from the block's epoch seconds/milliseconds or
    ISO string).

    ``live`` is the forming current minute (``live_ohlc`` block);
    ``prev`` is the authoritative CLOSED 1m bar (``prev_ohlc`` block —
    the 1d interval always returns null here, which is why this fetches
    I1). Each side is validated independently (``> 0`` OHLC checks from
    :func:`_quote_ohlcv` plus a parseable ``ts``): the entry is emitted
    whenever EITHER side is valid — invalid live yields ``live=None``
    with the valid ``prev`` still returned (dropping it would lose that
    closed minute and open a >1min gap next tick), invalid prev yields
    ``prev=None`` with the valid ``live`` still returned. A symbol is
    omitted only when BOTH blocks are invalid / carry no parseable ts.

    No freshness/session gate beyond each returned bar carrying a valid
    timestamp: stale bars are returned as-is and the caller (live engine)
    decides staleness — e.g. that ``prev.ts`` is the minute before
    ``live.ts`` and ``live.ts`` is the current minute.

    Never raises: returns ``{}`` on any failure (missing analytics token,
    unresolved keys, HTTP error, bad payload) and ``{}`` for an empty
    symbol list.
    """
    try:
        syms = [str(s).upper() for s in (symbols or []) if str(s or "").strip()]
        if not syms:
            return {}
        try:
            from upstox_client import ApiClient, Configuration
            from upstox_client.api.market_quote_v3_api import MarketQuoteV3Api
        except Exception:
            return {}
        try:
            keys = _ohlc_instrument_keys(syms)
        except Exception:
            return {}
        if not keys:
            return {}
        try:
            token = get_upstox_token()
        except Exception:
            return {}
        # Symbols may share an instrument key (alias rows); keep every
        # symbol per key so both emit the entry, dedupe keys for the wire.
        syms_by_key: dict[str, list[str]] = {}
        for sym, key in keys.items():
            syms_by_key.setdefault(key, []).append(sym)
        key_list = list(dict.fromkeys(keys[s] for s in syms if s in keys))
        chunks = [
            key_list[i : i + _OHLC_BATCH_CHUNK]
            for i in range(0, len(key_list), _OHLC_BATCH_CHUNK)
        ]
        if not chunks:
            return {}

        def _run(chunk):
            return _fetch_i1_chunk(
                chunk,
                token=token,
                api_client_cls=ApiClient,
                configuration_cls=Configuration,
                market_quote_api_cls=MarketQuoteV3Api,
                syms_by_key=syms_by_key,
            )

        out: dict[str, dict] = {}
        try:
            # Chunk-local dicts merged only here, in the parent thread;
            # one chunk failing cannot poison the others.
            for part in _map_ohlc_chunks(chunks, _run):
                out.update(part)
        except Exception:
            pass
        return out
    except Exception:
        return {}


def _has_session_bar(df: pd.DataFrame, ts) -> bool:
    """True when the frame already holds a bar on the UTC date of ``ts``.

    The official daily bar wins over the synthetic one, compared by
    calendar date so differing timestamp conventions cannot duplicate it.
    """
    try:
        # Compare by IST session date: the official daily bar is stamped at
        # 18:30 UTC of the prior day, so a UTC-date compare would miss it.
        day = pd.Timestamp(ts).tz_convert(_IST).normalize()
        return bool((df.index.tz_convert(_IST).normalize() == day).any())
    except Exception:
        return False


def _floor_to_minute(df: Optional[pd.DataFrame]) -> Optional[pd.DataFrame]:
    """Return a copy of the frame with its index floored to the minute."""
    if df is None or getattr(df, "empty", True):
        return df
    try:
        out = df.copy()
        out.index = out.index.floor("min")
        return out
    except Exception:
        return df


def _normalize_tz(df: pd.DataFrame) -> pd.DataFrame:
    # NOTE: Assumes naive index from Upstox is already in UTC.
    # If Upstox ever returns naive IST data, this would shift times by +5:30.
    # Currently Upstox returns tz-aware data so the else branch is the normal path.
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    else:
        df.index = df.index.tz_convert("UTC")
    return df


def _concat_merge(*frames: Optional[pd.DataFrame]) -> Optional[pd.DataFrame]:
    """Concatenate candle frames into one series, normalizing tz and
    de-duplicating by timestamp (later frames win) so historical bars and today's
    intraday bars form a single continuous frame."""
    parts: list[pd.DataFrame] = []
    for frame in frames:
        if frame is None or getattr(frame, "empty", True):
            continue
        try:
            parts.append(_normalize_tz(frame))
        except Exception:
            parts.append(frame)
    if not parts:
        return None
    out = pd.concat(parts)
    out = out[~out.index.duplicated(keep="last")].sort_index()
    return out


def _attach_session_extras(
    df: pd.DataFrame, result: pd.DataFrame, extras: list
) -> pd.DataFrame:
    """Attach non-OHLCV columns to session-binned output (last per bin).

    Each source row is assigned to the output bin whose start is the
    greatest bin timestamp ``<=`` the row (``searchsorted`` right-minus-1).
    Index-range assignment handles the session binner's merged trailing
    stub naturally: the stub's rows fall after the merged bin's start
    and before any following bin, so they land in that bin. The first
    output bin of each session starts at the session's first bar, so no
    row precedes its bin; rows in the final bin extend to the session
    end. Rows before the first output bin (only possible when the
    binner returned an unrelated frame) are dropped from the extras.
    """
    if result is None or getattr(result, "empty", True) or not extras:
        return result
    pos = result.index.searchsorted(df.index, side="right") - 1
    mask = pos >= 0
    if not mask.any():
        return result
    frame = df.loc[mask, list(extras)].copy()
    frame["_bin"] = pos[mask]
    agg = frame.groupby("_bin", sort=True).last().reindex(range(len(result)))
    out = result.copy()
    for column in extras:
        out[column] = agg[column].to_numpy()
    order = [column for column in df.columns if column in out.columns]
    return out[order] if order else out


def _vectorized_session_agg(
    group: pd.DataFrame, labels: np.ndarray, columns: list
) -> pd.DataFrame:
    """Aggregate one sorted session in O(bars) via a single grouped pass.

    Open/first and close/other columns use ``nth`` (no NA skipping, matching
    the prior ``iloc[0]``/``iloc[-1]``); high/low/volume use max/min/sum.
    """
    grouped = group.groupby(labels, sort=True)
    data: dict = {}
    for name in columns:
        if name == "open":
            values = grouped[name].nth(0)
        elif name == "high":
            values = grouped[name].max()
        elif name == "low":
            values = grouped[name].min()
        elif name == "volume":
            values = grouped[name].sum()
        else:
            values = grouped[name].nth(-1)
        data[name] = values.to_numpy()
    return pd.DataFrame(data, columns=columns)


def _resample_session_binned(df: pd.DataFrame, tf_minutes: int) -> pd.DataFrame:
    # Mirrors chart_patterns.candles._resample_session_binned: IST bins anchored
    # at each session's first bar, trailing <25% stub merged into the prior bin.
    orig_tz = df.index.tz
    if orig_tz is None:
        ist_index = df.index.tz_localize("UTC").tz_convert(_IST)
    else:
        ist_index = df.index.tz_convert(_IST)
    columns = list(df.columns)
    diffs = pd.Series(ist_index).diff().dropna()
    diffs = diffs[diffs > pd.Timedelta(0)]
    step = diffs.median() if not diffs.empty else None
    if step is not None and not (pd.notna(step) and step > pd.Timedelta(0)):
        step = None
    work = df.copy()
    work.index = ist_index
    width = pd.Timedelta(minutes=int(tf_minutes))
    frames: list[pd.DataFrame] = []
    for _session_date, group in work.groupby(ist_index.date):
        group = group.sort_index()
        if group.empty:
            continue
        first = group.index[0]
        last = group.index[-1]
        bins = np.asarray((group.index - first) // width, dtype=np.int64)
        bin_ids = np.unique(bins)
        merge_last = False
        if len(bin_ids) > 1:
            final_start = first + width * int(bin_ids[-1])
            end = last + (step or width)
            session_close = None
            if 9 * 60 <= first.hour * 60 + first.minute <= 9 * 60 + 30:
                try:
                    from trading.utils import MARKET_CLOSE

                    close_hour, close_minute = MARKET_CLOSE
                except Exception:
                    close_hour, close_minute = 15, 30
                close = first.normalize() + pd.Timedelta(
                    hours=close_hour, minutes=close_minute
                )
                if last <= close + (step or pd.Timedelta(0)):
                    session_close = close
            if session_close is not None and end >= session_close:
                end = session_close
            merge_last = (end - final_start) < width * 0.25
        if merge_last:
            prev_bin = int(bin_ids[-2])
            labels = np.where(bins >= prev_bin, prev_bin, bins)
            out_bins = bin_ids[:-1]
        else:
            labels = bins
            out_bins = bin_ids
        session_frame = _vectorized_session_agg(group, labels, columns)
        session_frame.index = pd.DatetimeIndex(
            [first + width * int(b) for b in out_bins]
        )
        frames.append(session_frame)
    if not frames:
        return df
    out = frames[0] if len(frames) == 1 else pd.concat(frames)
    out = out.dropna(subset=["close"])
    try:
        if orig_tz is None:
            out.index = out.index.tz_convert("UTC").tz_localize(None)
        else:
            out.index = out.index.tz_convert(orig_tz)
    except Exception:
        pass
    return out


def _aggregate_session_bin(chunk: pd.DataFrame, columns: list) -> dict:
    row = {}
    for name in columns:
        values = chunk[name]
        if name == "open":
            row[name] = values.iloc[0]
        elif name == "high":
            row[name] = values.max()
        elif name == "low":
            row[name] = values.min()
        elif name == "volume":
            row[name] = values.sum()
        else:
            row[name] = values.iloc[-1]
    return row


def _resample(df: pd.DataFrame, tf_minutes: int) -> pd.DataFrame:
    """Resample candles to ``tf_minutes``.

    Intraday widths (``< 1440``) delegate to the session-binned resampler
    in ``chart_patterns.candles`` (bins anchored to each session's first
    bar, 09:15 IST for NSE, trailing ``<25%`` stub merged) instead of the
    pandas UTC grid below, whose 1h bins anchor at 09:30 IST. Extra
    columns outside OHLCV (live frames always carry ``oi``) are preserved
    on the delegated result with last-value-per-bin aggregation
    (:func:`_attach_session_extras`). A frame without ``close`` keeps the
    grid path, which fails loud, rather than the binner's silent
    return-input-unchanged. Fallback chain: candles delegation ->
    local session binner (:func:`_resample_session_binned`, which
    aggregates every column itself) -> grid below; each failed stage
    logs a warning. A non-numeric ``tf_minutes`` falls through to the
    grid, whose ``_resample_rule`` raises as it always did. Daily+
    widths always use the grid.

    Cost note: the session binner is O(bars x bins) per session via
    boolean masks, so bounded registry windows are fine while wide
    explicit windows pay noticeably more than the grid path.
    """
    if df is None or df.empty:
        return df
    try:
        minutes = int(tf_minutes)
    except Exception:
        # Garbage width: fall through to the grid below, whose
        # _resample_rule int() conversion raises as it always did.
        minutes = None
    if (
        minutes is not None
        and minutes < 1440
        and isinstance(df.index, pd.DatetimeIndex)
        and "close" in df.columns
    ):
        # Lazy import: candles imports this module at top level, so an
        # eager import here would cycle. Fallback chain: candles session
        # binner -> local mirror (_resample_session_binned) -> grid.
        extras = [
            column
            for column in df.columns
            if column not in ("open", "high", "low", "close", "volume")
        ]
        delegated = None
        try:
            from chart_patterns.candles import _resample as _session_resample

            delegated = _session_resample(df, minutes)
        except Exception as exc:
            logger.warning(
                "market_data._resample: session-binned delegation "
                "failed (%s); falling back to local session binner",
                type(exc).__name__,
            )
        if delegated is not None:
            if extras:
                return _attach_session_extras(df, delegated, extras)
            return delegated
        try:
            # The local binner aggregates every column itself (extras
            # last-value), so no attach step is needed on this path.
            return _resample_session_binned(df, minutes)
        except Exception as exc:
            logger.warning(
                "market_data._resample: local session binner "
                "failed (%s); falling back to pandas grid",
                type(exc).__name__,
            )
    rule = _resample_rule(tf_minutes)
    agg = {"open": "first", "high": "max", "low": "min", "close": "last"}
    if "volume" in df.columns:
        agg["volume"] = "sum"
    for column in df.columns:
        agg.setdefault(column, "last")
    result = (
        df.resample(rule, label="left", closed="left")
        .agg(agg)
        .dropna(subset=["close"])
    )
    return result


def resample_candles(df: pd.DataFrame, tf_minutes: int) -> pd.DataFrame:
    """Resample a DataFrame of candles to a different timeframe.

    Args:
        df: DataFrame with DatetimeIndex and OHLCV columns
        tf_minutes: Target timeframe in minutes (1, 5, 15, 30, 60)

    Returns:
        Resampled DataFrame
    """
    return _resample(df, tf_minutes)
