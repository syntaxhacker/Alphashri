"""Executes a chart-pattern compute job across a universe (CONTRACT.md §3).

Iterates the universe with a bounded ``ThreadPoolExecutor`` for the sync Upstox
V3 fetch, calls the detection engine per symbol, persists hits, and tracks
progress. Per-symbol failures never abort the job.
"""
from __future__ import annotations

import dataclasses
import functools
import hashlib
import inspect
import logging
import os
import threading
import time
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Optional

import pandas as pd

from chart_patterns import candles, jobs as jobs_mod, parallel, store

try:
    from chart_patterns import tv_prefilter as tv_prefilter_mod
except Exception:  # pragma: no cover - tv_prefilter is a local module
    tv_prefilter_mod = None

try:
    from chart_patterns import engine as engine_mod
except Exception:  # pragma: no cover - integration env always has it
    engine_mod = None

try:
    from chart_patterns import universes as universes_mod
except Exception:  # pragma: no cover - integration env always has it
    universes_mod = None

try:
    from chart_patterns import us_candles as us_candles_mod
except Exception:  # pragma: no cover - US stack always importable in app env
    us_candles_mod = None

try:
    from trading import calendar as _calendar_mod
    from trading import utils as _market_mod
    from trading.timezone import IST as _IST
except Exception:  # pragma: no cover - trading package always present in app env
    _calendar_mod = None
    _market_mod = None
    _IST = timezone.utc

logger = logging.getLogger(__name__)

SYMBOL_WORKERS = int(os.environ.get("PATTERN_SCAN_SYMBOL_WORKERS", "4"))
# Auto process fan-out threshold: resolved symbol counts at/above this use a
# process pool for the GIL-bound detection work when spawn is
# available and nothing forced the mode. Below it threads win -- spawn startup
# (re-importing pandas/numpy per worker) would dominate a small scan. Override
# with ``PATTERN_SCAN_PROCESS_THRESHOLD``.
PROCESS_THRESHOLD = int(os.environ.get("PATTERN_SCAN_PROCESS_THRESHOLD", "300"))
DEFAULT_MIN_BARS = 60
# Scans larger than this never fan out per-symbol 1-minute tape fallbacks when
# the bulk partial-bar quote batch failed or returned no frames. Tiny custom
# scans keep the fallback so they still get today's partial bar.
PARTIAL_FALLBACK_SMALL_SCAN_MAX = 20
# Upper bound on the resolved symbol count of an as-of (replay) scan. Replays
# fetch explicit historical windows per symbol; without a cap one request
# could enqueue a universe-sized replay by accident.
ASOF_SCAN_MAX_SYMBOLS = 200
_PERSIST_EVERY = 10
# Redis mirror cadence: mirror live job state (done/failed/skipped/no_hits) at
# most every N symbols or every ~500 ms, whichever comes first, plus the final
# symbol. DB persist keeps its own cadence (_PERSIST_EVERY / final). A 0.5 s
# UI lag is acceptable; the mirror is what was hitting Redis per symbol.
_MIRROR_EVERY = 10
_MIRROR_INTERVAL_SEC = 0.5
# Hit-write cadence: accumulate enriched hits and flush in one transaction
# every N symbols, plus at the end (and before any terminal state).
_HITS_EVERY = 20
# A non-forced scan for a universe/timeframe with a completed job younger than
# this is a no-op (results are still fresh); ``force=True`` always recomputes.
SCAN_FRESH_SECONDS = int(os.environ.get("PATTERN_SCAN_FRESH_SEC", "300"))
# Detector/data signature version for the freshness short-circuit. Bump when
# any detector changes so a non-forced scan recomputes once instead of
# silently reusing hits from the previous detector version.
SCAN_DETECTOR_VERSION = 8
# Columns hashed for the frame-interior digest. Fixed order keeps the digest
# deterministic; tail stats alone can't detect a historical correction/backfill
# that leaves the last bar untouched.
_FRAME_INTERIOR_COLS = ("close", "high", "low", "volume")


def _detector_signature(data_through: Optional[str] = None, market: str = "india") -> str:
    """Cheap detector/market/data signature for the freshness key.

    ``v{version}`` identifies the detector build, ``|market:{market}`` (for
    non-India scans) keeps US and India signatures distinct, and the trailing
    ``|data:{date}`` (the job's ``data_through``, when known) records which
    session's data produced the hits. The market suffix must precede the data
    suffix so a completed job's signature starts with the run's ``_det_sig``
    and passes ``_signature_matches``. Intra-session data freshness stays
    bounded by the ``_is_fresh`` TTL/session check, not by this string.
    """
    base = f"v{SCAN_DETECTOR_VERSION}"
    market_key = str(market or "india").strip().lower()
    if market_key not in ("", "india"):
        base += f"|market:{market_key}"
    if data_through:
        return f"{base}|data:{data_through}"
    return base


def _frame_interior_digest(df) -> Optional[str]:
    """Stable 16-hex digest of the frame interior.

    Hashes the exact bytes of ``close``, ``high``, ``low`` and ``volume``
    (numpy ``to_numpy(dtype=float).tobytes()``) in a fixed order. Two frames
    with identical tail stats but different interiors (e.g. a backfilled
    correction) now produce different signatures instead of colliding.

    Never uses Python's ``hash()``: it is randomized per process and the
    signature is persisted and compared across restarts. Returns ``None`` when
    any column is missing or unreadable, which forces a re-detect (safe: never
    silently reuse a frame we can't fingerprint).
    """
    try:
        h = hashlib.sha1()
        for col in _FRAME_INTERIOR_COLS:
            h.update(df[col].to_numpy(dtype=float).tobytes())
        return h.hexdigest()[:16]
    except Exception:
        return None


def _frame_signature(df, last_date: Optional[str] = None, market: str = "india") -> Optional[str]:
    """Compact hash of the frame tail + interior that determines detection output.

    ``(frame_last_date, last_bar_timestamp, last_close, len(df), interior_digest)``.
    The tail stats catch a new/latest bar; the interior digest catches a
    historical correction or backfill that leaves the last bar untouched.
    Two frames with the same signature produce the same detection result, so
    detection can be skipped.

    ``last_date`` lets the caller reuse the session date it already computed
    for ``data_through``; a lookback slice never changes the last bar, so the
    two values are identical and the extra timezone conversion is avoided.
    ``market`` selects that date's session clock (IST default, ET for US).
    """
    if df is None or getattr(df, "empty", True):
        return None
    try:
        if last_date is None:
            last_date = candles.frame_last_date(df, market=market)
        ts = pd.Timestamp(df.index[-1])
        if ts.tz is None:
            ts = ts.tz_localize("UTC")
        stamp = ts.isoformat()
        close = None
        try:
            close = float(df.iloc[-1]["close"])
        except (KeyError, TypeError, ValueError):
            close = None
        interior = _frame_interior_digest(df)
        if interior is None:
            # Cannot prove the interior is unchanged: never silently reuse.
            return None
        payload = f"{last_date}|{stamp}|{close}|{len(df)}|{interior}"
        return hashlib.sha1(payload.encode("utf-8")).hexdigest()[:16]
    except Exception:
        return None


def _source_sig(
    df, timeframe: str, lookback_bars: Optional[int] = None,
    detector_sig: Optional[str] = None, last_date: Optional[str] = None,
    market: str = "india",
) -> Optional[str]:
    """Per-symbol source signature: frame + detector build + detection params.

    Stored with each hit (in ``payload_json``) and compared on the next scan to
    decide whether a symbol can be reused without re-detecting. Includes the
    detector signature so a detector change forces recompute, and the params
    that alter the detection input (``lookback_bars``). Universe/timeframe are
    enforced by the store query scope, not the hash.

    ``detector_sig`` / ``last_date`` are optional precomputed values from the
    caller; direct callers keep the original three-argument contract. A
    non-India ``market`` is appended to the payload so a US hit can never be
    reused for an India frame with identical bars (and vice versa); India's
    signature string is unchanged.
    """
    frame_sig = _frame_signature(df, last_date=last_date, market=market)
    if not frame_sig:
        return None
    if detector_sig is None:
        detector_sig = _detector_signature()
    payload = f"{frame_sig}|{detector_sig}|{lookback_bars}|{timeframe}"
    market_key = str(market or "india").strip().lower()
    if market_key not in ("", "india"):
        payload += f"|market:{market_key}"
    return hashlib.sha1(payload.encode("utf-8")).hexdigest()[:16]


def _stored_scan_signature(prev: dict) -> Optional[str]:
    """Signature recorded on a previous job: top-level, else params mirror.

    ``store.save_job`` only persists ``_JOB_FIELDS`` + ``params_json``, so the
    signature is mirrored into ``params`` (which survives a restart) and read
    back from either location.
    """
    if not isinstance(prev, dict):
        return None
    sig = prev.get("scan_signature")
    if isinstance(sig, str) and sig:
        return sig
    try:
        sig = _job_params(prev).get("scan_signature")
    except Exception:
        return None
    return sig if isinstance(sig, str) and sig else None


def _signature_matches(prev: dict, current: Optional[str] = None) -> bool:
    if current is None:
        current = _detector_signature()
    stored = _stored_scan_signature(prev)
    if not stored:
        return False
    if "|market:" in stored and "|market:" not in current:
        return False
    return stored == current or stored.startswith(current + "|")


def _reuse_age_sec(finished_at) -> Optional[int]:
    try:
        if isinstance(finished_at, str):
            finished = datetime.fromisoformat(finished_at)
        else:
            finished = finished_at
        if not isinstance(finished, datetime):
            return None
        if finished.tzinfo is None:
            finished = finished.replace(tzinfo=timezone.utc)
        return max(0, int((datetime.now(timezone.utc) - finished).total_seconds()))
    except (ValueError, TypeError, OverflowError):
        return None


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _resolve_min_bars(timeframe: str) -> int:
    try:
        from chart_patterns.timeframes import get_timeframe

        spec = get_timeframe(timeframe)
        if isinstance(spec, dict):
            return int(spec.get("min_bars") or DEFAULT_MIN_BARS)
        return int(getattr(spec, "min_bars", DEFAULT_MIN_BARS) or DEFAULT_MIN_BARS)
    except Exception:
        return DEFAULT_MIN_BARS


def _normalize_universe(raw) -> tuple[list[str], dict[str, str]]:
    symbols: list[str] = []
    names: dict[str, str] = {}
    for item in raw or []:
        if isinstance(item, dict):
            symbol = item.get("symbol") or item.get("trading_symbol") or item.get("ticker")
            if not symbol:
                continue
            symbols.append(str(symbol).upper())
            if item.get("name"):
                names[str(symbol).upper()] = item["name"]
        else:
            symbols.append(str(item).upper())
    seen = set()
    unique = []
    for s in symbols:
        if s and s not in seen:
            seen.add(s)
            unique.append(s)
    return unique, names


def _load_symbols(universe: str):
    if universes_mod is None:
        raise RuntimeError("chart_patterns.universes unavailable")
    raw = universes_mod.get_universe(universe)
    return _normalize_universe(raw)


def _latest_record(records: list[dict]) -> dict:
    def bars(record: dict):
        value = record.get("bars_ago")
        return value if isinstance(value, (int, float)) else float("inf")

    keyed = [(bars(record), record) for record in records]
    floor = min(value for value, _ in keyed)
    pool = [record for value, record in keyed if value == floor]
    return max(
        pool,
        key=lambda record: (str(record.get("end_date") or ""), record.get("confidence") or 0),
    )


def _hit_to_dict(hit) -> dict:
    if isinstance(hit, dict):
        return dict(hit)
    if dataclasses.is_dataclass(hit):
        return dataclasses.asdict(hit)
    if hasattr(hit, "to_dict"):
        return hit.to_dict()
    if hasattr(hit, "__dict__"):
        return {k: v for k, v in vars(hit).items() if not k.startswith("_")}
    raise TypeError(f"cannot serialize pattern hit: {type(hit)!r}")


def _detect(df, timeframe: str, symbol: str, market: str = "india"):
    if engine_mod is None:
        raise RuntimeError("chart_patterns.engine unavailable")
    detector = engine_mod.detect_patterns
    if _accepts_kwarg(detector, "market"):
        return detector(df, timeframe, symbol, market=market)
    return detector(df, timeframe, symbol)


def _period_last_session(day, timeframe: str):
    """Last trading session of the 1W/1M period containing ``day`` (or None)."""
    from datetime import date as _date, timedelta as _td

    if timeframe == "1M":
        candidate = (day.replace(day=28) + _td(days=4)).replace(day=1) - _td(days=1)
    elif timeframe == "1W":
        candidate = day + _td(days=(4 - day.weekday()) % 7)
    else:
        return None
    try:
        if candles._is_trading_day(candidate):
            return candidate
        return candles.previous_trading_day(candidate) or candidate
    except Exception:
        return candidate


def _drop_inprogress_period_bar(df, timeframe: str):
    """Drop the trailing 1W/1M bar while its period has not closed.

    Mirrors the API layer's ``_drop_resampled_after`` for end-labelled bars
    and also covers start-labelled providers: the bar is kept only when the
    last trading session of the period its label belongs to is on or before
    the last completed session. ``_period_cache_covers`` in the API layer
    accepts either label convention inside a completed period, so deciding
    by period (not by label > as-of) is the convention-agnostic rule.
    Detection on a still-forming weekly/monthly bar would publish crosses
    the chart path suppresses via ``_period_bar_partial``. Live scans only;
    as-of replays keep their truncated frame untouched. Never raises.
    """
    if timeframe not in ("1W", "1M") or df is None or getattr(df, "empty", True):
        return df
    try:
        from datetime import date as _date

        last_label = candles.frame_last_date(df)
        if not last_label:
            return df
        label_day = _date.fromisoformat(str(last_label)[:10])
        lcs = candles._last_completed_session()
        if hasattr(lcs, "date"):
            lcs = lcs.date()
        period_end = _period_last_session(label_day, timeframe)
        if period_end is None or period_end <= lcs:
            return df
        return df.iloc[:-1]
    except Exception:
        return df


def _job_params(job: dict) -> dict:
    params = job.get("params") if isinstance(job, dict) else None
    if isinstance(params, dict):
        return dict(params)
    if isinstance(params, str):
        try:
            import json as _json

            parsed = _json.loads(params)
            return dict(parsed) if isinstance(parsed, dict) else {}
        except (TypeError, ValueError):
            return {}
    raw = job.get("params_json") if isinstance(job, dict) else None
    if isinstance(raw, dict):
        return dict(raw)
    if isinstance(raw, str):
        try:
            import json as _json

            parsed = _json.loads(raw)
            return dict(parsed) if isinstance(parsed, dict) else {}
        except (TypeError, ValueError):
            return {}
    return {}


def _is_fresh_us(finished, ttl_seconds: int) -> bool:
    """US freshness on the ET session clock (open TTL / closed-session pin)."""
    try:
        from market_data.providers import sessions as us_sessions

        if us_sessions.is_us_open():
            if not isinstance(finished, datetime):
                return False
            age = (datetime.now(timezone.utc) - finished).total_seconds()
            return 0 <= age < max(0, int(ttl_seconds))
        if not isinstance(finished, datetime):
            return False
        return us_sessions.session_date(finished) == us_sessions.session_date()
    except (ValueError, TypeError, OverflowError):
        return False


def _is_fresh(
    finished_at, ttl_seconds: int = SCAN_FRESH_SECONDS, market: str = "india"
) -> bool:
    """Session-aware freshness for a completed combo scan.

    - Market OPEN now: fresh when ``finished_at`` is younger than ``ttl_seconds``.
    - Market CLOSED: fresh when the last completed session hasn't changed since
      the scan finished (weekends/holidays never churn re-scans).

    ``market`` selects the session clock: NSE/IST for India (unchanged) and
    NYSE/ET for the US, so a US scan is not re-run because an Indian holiday
    or the IST day boundary moved.
    """
    if not finished_at:
        return False
    try:
        if isinstance(finished_at, str):
            finished = datetime.fromisoformat(finished_at)
        else:
            finished = finished_at
        if isinstance(finished, datetime) and finished.tzinfo is None:
            finished = finished.replace(tzinfo=timezone.utc)
    except (ValueError, TypeError, OverflowError):
        return False

    if str(market or "india").strip().lower() in ("usa", "us"):
        return _is_fresh_us(finished, ttl_seconds)

    try:
        market_open = bool(_market_mod.is_market_open()) if _market_mod is not None else True
    except Exception:
        market_open = True
    if market_open:
        try:
            if not isinstance(finished, datetime):
                return False
            age = (datetime.now(timezone.utc) - finished).total_seconds()
            return 0 <= age < max(0, int(ttl_seconds))
        except (ValueError, TypeError, OverflowError):
            return False
    try:
        if _calendar_mod is None:
            return False
        if isinstance(finished, datetime):
            finished_ts = finished.astimezone(_IST)
        else:
            finished_ts = finished  # plain date: calendar treats as midnight IST
        return _calendar_mod.last_completed_session(finished_ts) == _calendar_mod.last_completed_session(
            datetime.now(_IST)
        )
    except (ValueError, TypeError, OverflowError, AttributeError):
        return False


def _is_cancelled(job_id: str) -> bool:
    try:
        return bool(jobs_mod.is_cancelled(job_id))
    except Exception:
        return False


def _accepts_kwarg(fn, name: str) -> bool:
    """True when ``fn`` accepts keyword ``name`` (explicitly or via **kwargs)."""
    try:
        params = inspect.signature(fn).parameters
    except (TypeError, ValueError):
        return False
    if name in params:
        return True
    return any(p.kind is inspect.Parameter.VAR_KEYWORD for p in params.values())


def _process_symbol(symbol: str, timeframe: str, job_id: str, name=None,
                   lookback_bars=None, as_of_date=None, from_date=None,
                   include_partial_today: Optional[bool] = None,
                   prev_hit: Optional[dict] = None,
                   partial_bar: Optional[pd.DataFrame] = None,
                   signature: Optional[str] = None,
                   allow_partial_fallback: bool = True,
                   market: str = "india") -> dict:
    """Fetch + detect one symbol. Never raises; returns a status dict.

    ``signature`` is the job's precomputed detector signature. It is
    job-invariant, so passing it lets a worker skip rebuilding the string for
    the source key. Direct callers that omit it keep the per-call lookup.

    ``market`` selects the candle stack and session clock: ``"india"`` (the
    default) keeps the NSE/Upstox/IST path byte-identical, while ``"usa"``
    fetches through :mod:`chart_patterns.us_candles` (US provider + US cache),
    dates ``data_through`` in ET and runs the detectors with ET display dates.
    US scans are scan-only v1: as-of/from replay is rejected and there is no
    partial-today append (the US provider frame already carries the live bar).

    With ``as_of_date`` set the fetch window ends on that date (its time
    portion truncates the frame via :func:`candles.truncate_frame_to` so
    detection only sees bars ``<= to_dt``); ``from_date`` pins the window
    start (winning over lookback sizing) and drops hits ending before it.
    Both default to ``None`` (live behaviour, unchanged).

    ``include_partial_today`` appends the current-session bar for daily
    frames so a breakout forming today is visible the same day (the detector
    then classifies it, e.g. a same-day cross shows ``confirmed``). ``None``
    (default) means on for ``1D`` — intraday frames already carry today's
    tape — and off otherwise; explicit ``False`` forces it off. It is never
    applied to an as-of replay. The partial bar is merged by
    :func:`candles.fetch_for_timeframe` (official bar wins, empty tape
    appends nothing, never cached), so it cannot be double-counted and
    ``frame_last_date``/``data_through`` reflect the current session.

    ``partial_bar`` is an optional pre-fetched synthetic today bar (one per
    symbol, from :func:`market_data.fetch_ohlc_batch`). When supplied for a
    live ``1D`` scan it is appended in place of the per-symbol 1-minute tape
    fetch, so a whole universe is topped up with a single batched quote
    request instead of one tape call per symbol. When missing for a symbol
    that needs it, that symbol falls back to its own tape fetch only while
    ``allow_partial_fallback`` is true (the default); ``run_job`` turns it off
    for large scans when the bulk batch failed, preventing a per-symbol tape
    stampede.

    The returned dict always carries ``from_cache`` (True = candles served
    from disk, False = freshly fetched, None = no fetch attempted) so
    :func:`run_job` can aggregate cache provenance.
    """
    if _is_cancelled(job_id):
        return {"status": "skipped", "data_through": None, "from_cache": None}
    is_us = str(market or "india").strip().lower() in ("usa", "us")
    if is_us and (as_of_date is not None or from_date is not None):
        # US v1 has no replay: the as-of window is parsed in IST and the US
        # provider has no historical-window contract.
        return {
            "status": "failed", "data_through": None, "from_cache": None,
            "error": "as-of replay is not supported for US scans",
        }
    to_dt = None
    from_part = None
    fetch_kwargs: dict = {"lookback_bars": lookback_bars}
    if as_of_date is not None or from_date is not None:
        try:
            if as_of_date is not None:
                to_dt = candles.parse_asof_datetime(as_of_date)
                fetch_kwargs["as_of_date"] = to_dt.strftime("%Y-%m-%d")
            if from_date is not None:
                from_part = candles.parse_asof_datetime(from_date).strftime("%Y-%m-%d")
                fetch_kwargs["from_date"] = from_part
        except ValueError:
            return {"status": "failed", "data_through": None, "from_cache": None}
    if timeframe == "1D" and to_dt is None and not is_us:
        # A live scan publishes data_through and its hits as the current read;
        # an as-of replay is pinned to its window and keeps the tolerance.
        strict_kwargs = {"max_lag_sessions": 0}
    else:
        strict_kwargs = {}
    if include_partial_today is None:
        want_partial = (timeframe == "1D")
    else:
        want_partial = bool(include_partial_today)
    if want_partial and to_dt is None and not is_us and (
        partial_bar is not None or allow_partial_fallback
    ):
        fetch_kwargs["include_partial_today"] = True
    prov: dict = {}
    try:
        if is_us:
            if us_candles_mod is None:
                raise RuntimeError("chart_patterns.us_candles unavailable")
            df = us_candles_mod.fetch_for_timeframe(
                symbol, timeframe, lookback_bars=lookback_bars, provenance=prov,
            )
        else:
            try:
                df = candles.fetch_for_timeframe(
                    symbol, timeframe,
                    **{**fetch_kwargs, **strict_kwargs, "provenance": prov, "partial_bar": partial_bar},
                )
            except TypeError:
                # Backward compatible: patched/custom fetchers without the
                # ``provenance`` / ``partial_bar`` / ``max_lag_sessions`` options.
                df = candles.fetch_for_timeframe(symbol, timeframe, **fetch_kwargs)
    except Exception as exc:
        unsupported = (
            us_candles_mod is not None
            and isinstance(exc, us_candles_mod.UnsupportedTimeframeError)
        )
        result = {"status": "failed", "data_through": None, "from_cache": False}
        if unsupported:
            result["error"] = str(exc)
        return result
    from_cache = bool(prov.get("from_cache", False))

    if df is None or getattr(df, "empty", True):
        return {"status": "failed", "data_through": None, "from_cache": from_cache}

    if to_dt is not None:
        df = candles.truncate_frame_to(df, to_dt)
        if df is None or getattr(df, "empty", True):
            return {"status": "skipped", "data_through": None, "from_cache": from_cache}
    elif timeframe in ("1W", "1M"):
        # Live native weekly/monthly frames may carry the still-forming
        # period as their trailing bar; detection must only see closed
        # periods (1D forming-bar behaviour is unchanged).
        df = _drop_inprogress_period_bar(df, timeframe)
        if df is None or getattr(df, "empty", True):
            return {"status": "skipped", "data_through": None, "from_cache": from_cache}

    data_through = candles.frame_last_date(df, market=market)
    if len(df) < _resolve_min_bars(timeframe):
        return {"status": "skipped", "data_through": data_through, "from_cache": from_cache}

    # Opt-in trailing window: cap the detection input at the last N bars.
    # The min_bars gate above runs on the full fetched frame so an explicit
    # small lookback still reaches detection.
    if isinstance(lookback_bars, int) and lookback_bars > 0 and len(df) > lookback_bars:
        df = df.iloc[-lookback_bars:]

    if _is_cancelled(job_id):
        return {"status": "skipped", "data_through": data_through, "from_cache": from_cache}

    # Source-signature reuse: if the frame that produced the previous hit for
    # this symbol is byte-identical (same last date/bar/close/length) and the
    # detector build + detection params match, skip detection and
    # return the stored hit instead. A missing or legacy signature falls
    # through to a normal detect.
    # The detector build signature is constant for the whole job: ``run_job``
    # computes it once and passes it down. ``data_through`` already carries the
    # frame's session date, so reuse it for the frame digest too.
    detector_sig = signature if signature is not None else _detector_signature()
    source_sig = _source_sig(
        df, timeframe, lookback_bars,
        detector_sig=detector_sig, last_date=data_through, market=market,
    )
    if prev_hit and source_sig:
        prev_sig = prev_hit.get("source_sig") if isinstance(prev_hit, dict) else None
        if prev_sig and prev_sig == source_sig:
            record = dict(prev_hit)
            record["symbol"] = symbol
            if name:
                record["name"] = name
            record.setdefault("timeframe", timeframe)
            record["source_sig"] = source_sig
            return {
                "status": "ok", "data_through": data_through, "from_cache": from_cache,
                "hits": [record], "reused": True, "source_sig": source_sig,
            }

    try:
        hits = _detect(df, timeframe, symbol, market) or []
    except Exception:
        return {"status": "failed", "data_through": data_through, "from_cache": from_cache}

    enriched = []
    for hit in hits:
        try:
            record = _hit_to_dict(hit)
        except Exception as exc:
            # A detector hit that cannot be serialized currently vanishes
            # without a trace, so the job reports fewer patterns than the
            # detector actually found. Keep fail-soft, make it observable.
            logger.warning(
                "scan %s: dropped unserializable hit symbol=%s type=%s error=%s",
                job_id, symbol, type(hit).__name__, exc,
            )
            continue
        if from_part and str(record.get("end_date") or "")[:10] < from_part:
            continue
        record["symbol"] = symbol
        record["name"] = name
        record.setdefault("timeframe", timeframe)
        record["source_sig"] = source_sig
        enriched.append(record)

    if enriched:
        if len(enriched) > 1:
            enriched = [_latest_record(enriched)]
        return {
            "status": "ok", "data_through": data_through, "from_cache": from_cache,
            "hits": enriched,
        }

    # Detector ran cleanly but found nothing: a distinct, non-error outcome so
    # the job's ``failed`` counter stays honest.
    return {"status": "empty", "data_through": data_through, "from_cache": from_cache, "hits": []}


def _provenance(
    scan_reused: bool,
    candles_cached: int,
    candles_fetched: int,
    prefilter_dropped: Optional[int],
    data_through: Optional[str],
    reused: int = 0,
    reused_hits: Optional[int] = None,
) -> dict:
    """Cache provenance for a job (also mirrored into ``params`` for DB restarts).

    ``provenance["reused"]`` (int) counts symbols whose source frame was
    unchanged since the last completed scan and whose stored hit was reused
    without re-detecting. It stays an int inside provenance only; the
    top-level job ``reused`` flag is a strict bool reserved for the
    whole-scan short-circuit, while the per-symbol count lives on the job
    as ``reused_hits``. ``reused_hits`` wins over the legacy ``reused``
    kwarg when both are given.
    """
    count = int(reused_hits) if reused_hits is not None else int(reused)
    return {
        "scan_reused": bool(scan_reused),
        "candles_cached": int(candles_cached),
        "candles_fetched": int(candles_fetched),
        "prefilter_dropped": prefilter_dropped,
        "detector_version": SCAN_DETECTOR_VERSION,
        "data_through": data_through,
        "reused": count,
    }


def _use_processes_for(n_symbols: int, params: dict) -> bool:
    """Decide processes vs threads for this job.

    Precedence: explicit env (``0`` off / ``1`` on) > explicit
    ``params["use_processes"]`` > auto (``n >= PROCESS_THRESHOLD`` and spawn
    available). Small scans stay on threads so spawn startup doesn't dominate.
    """
    env = os.environ.get("PATTERN_SCAN_USE_PROCESSES")
    if env is not None:
        return env == "1"
    explicit = params.get("use_processes")
    if explicit is not None:
        return bool(explicit)
    return n_symbols >= PROCESS_THRESHOLD and parallel.supports_processes()


def run_job(job_id: str) -> None:
    """Run a single job end-to-end. Safe to call from a worker thread."""
    job = jobs_mod.get_job(job_id) or store.get_job(job_id)
    if not job:
        return
    if job.get("status") == "cancelled":
        return

    universe = job.get("universe")
    timeframe = job.get("timeframe")
    params = _job_params(job)
    # Market provenance: /scan records it in the job params (derived from the
    # universe, never a client field). The universe is authoritative for the
    # US index slices; the params hint only decides the shared ``custom``
    # namespace. Older jobs and direct store inserts fall back to India.
    market = "india"
    try:
        market = universes_mod.market_for(universe) if universes_mod else "india"
    except Exception:
        market = "india"
    if market != "usa":
        hint = str(params.get("market") or "").strip().lower()
        market = hint if hint in ("india", "usa") else "india"
    raw_symbols = params.get("symbols")
    lookback_bars = params.get("lookback_bars")
    min_rel_volume = params.get("min_rel_volume")
    min_volume_m = params.get("min_volume_m")
    min_avg_volume_10d = params.get("min_avg_volume_10d")
    as_of_date = params.get("as_of_date")
    from_date = params.get("from_date")
    is_replay = as_of_date is not None or from_date is not None
    include_partial_today = params.get("include_partial_today", None)

    # The detector signature is job-invariant. Compute it once here and share
    # it with every worker and with the terminal job state instead of
    # rebuilding it in each symbol and in each state update.
    # Non-India scans carry a market suffix so their hits and whole-scan reuse
    # gate can never be satisfied by an India job with the same detector build.
    _det_sig = _detector_signature(market=market)

    try:
        if raw_symbols:
            symbols, names = _normalize_universe(raw_symbols)
        else:
            symbols, names = _load_symbols(universe)
    except Exception as exc:
        logger.warning(
            "scan %s: symbol universe load failed: %s", job_id, exc, exc_info=True,
        )
        if _is_cancelled(job_id):
            jobs_mod.update_state(
                job_id, status="cancelled", finished_at=_now()
            )
        else:
            jobs_mod.update_state(
                job_id, status="failed",
                error=jobs_mod.UNIVERSE_UNAVAILABLE_MESSAGE,
                error_code=jobs_mod.ERROR_UNIVERSE_UNAVAILABLE,
                retryable=True,
                finished_at=_now(),
            )
        return

    total = len(symbols)

    # TV volume/rel-volume pre-filter: one bulk TradingView query BEFORE any
    # candle fetch, so low-energy symbols never cost an Upstox call. Fail-open
    # (all symbols pass) when TV is unavailable.
    prefilter_message: str | None = None
    prefilter_dropped: Optional[int] = None
    if min_rel_volume is not None or min_volume_m is not None or min_avg_volume_10d is not None:
        before = len(symbols)
        try:
            if tv_prefilter_mod is None:
                raise RuntimeError("chart_patterns.tv_prefilter unavailable")
            symbols, _prefilter_info = tv_prefilter_mod.prefilter_by_volume(
                symbols,
                min_rel_volume=min_rel_volume,
                min_volume_m=min_volume_m,
                min_avg_volume_10d=min_avg_volume_10d,
            )
            prefilter_message = jobs_mod.client_message(
                _prefilter_info.get("message")
                or f"Volume pre-filter: {before} → {len(symbols)}",
                fallback="Volume pre-filter applied.",
            )
        except Exception as exc:
            symbols = list(symbols)
            logger.warning(
                "scan %s: TV volume prefilter unavailable (%s); "
                "scanning all %d symbols",
                job_id, exc, len(symbols),
            )
            prefilter_message = (
                f"Volume pre-filter unavailable; scanning all {len(symbols)} symbols."
            )
        prefilter_dropped = before - len(symbols)
        names = {s: names.get(s) for s in symbols if s in names} if names else {}
        total = len(symbols)

    # Staleness short-circuit: a fresh completed scan already covers this
    # combo, so a non-forced rescan would just recompute identical hits.
    # ``force=True`` bypasses this and always recomputes. Symbol-scoped jobs
    # always run — their scope is explicit and may differ from the last custom
    # scan even when the (shared) ``custom`` universe looks fresh.
    force = bool(params.get("force") or params.get("refresh"))
    if not force and not raw_symbols and not is_replay:
        try:
            prev = store.latest_completed_job(universe, timeframe)
        except Exception:
            prev = None
        _prev_params = _job_params(prev) if prev else {}
        def _market_key(p: dict) -> str:
            return str(p.get("market") or "india").strip().lower()

        _reuse_params_match = (
            prev is not None
            and _market_key(params) == _market_key(_prev_params)
            and all(
                params.get(key) == _prev_params.get(key)
                for key in (
                    "lookback_bars", "min_rel_volume", "min_volume_m",
                    "min_avg_volume_10d", "include_partial_today",
                )
            )
        )
        if (prev and prev.get("job_id") != job_id
                and _reuse_params_match
                and _is_fresh(prev.get("finished_at"), market=market)
                and _signature_matches(prev, current=_det_sig)):
            if _is_cancelled(job_id):
                jobs_mod.update_state(
                    job_id, status="cancelled", finished_at=_now()
                )
                return
            # Fresh + same detector build: reuse the previous counts without
            # re-detecting, but say so on the job state (reused*) so the UI
            # can tell a reuse from a fresh compute. The reuse fields are
            # mirrored into ``params`` because ``store.save_job`` only
            # persists ``params_json`` for extras (see jobs._overlay).
            # A detector change (signature mismatch) falls through and
            # recomputes.
            prev_finished = prev.get("finished_at")
            prev_finished_iso = (
                prev_finished if isinstance(prev_finished, str)
                else (prev_finished.isoformat() if hasattr(prev_finished, "isoformat") else None)
            )
            reuse_params = dict(params)
            reuse_provenance = _provenance(
                True, 0, 0, prefilter_dropped, prev.get("data_through")
            )
            reuse_params.update({
                "reused": True,
                "reused_from": prev.get("job_id"),
                "reused_age_sec": _reuse_age_sec(prev_finished),
                "reused_finished_at": prev_finished_iso,
                "reused_signature": _stored_scan_signature(prev),
                "scan_signature": _det_sig,
                "provenance": reuse_provenance,
            })
            jobs_mod.update_state(
                job_id, status="completed",
                total=int(prev.get("total") or 0), done=int(prev.get("done") or 0),
                failed=int(prev.get("failed") or 0), skipped=int(prev.get("skipped") or 0),
                # Preserve the reused scan's own finish time: bumping it to
                # now would falsely extend freshness past the TTL that the
                # original scan has already aged through.
                data_through=prev.get("data_through"),
                finished_at=prev_finished_iso or _now(),
                reused=True, reused_from=prev.get("job_id"),
                reused_age_sec=_reuse_age_sec(prev_finished),
                reused_finished_at=prev_finished_iso,
                reused_signature=_stored_scan_signature(prev),
                scan_signature=_det_sig,
                provenance=reuse_provenance,
                params=reuse_params,
            )
            return

    # Symbol-level reuse: load the previous completed job's hits for this
    # universe/timeframe so unchanged symbols skip detection.
    # Never reuse when force/replay is set or when the symbol set differs.
    prev_by_symbol: dict[str, dict] = {}
    if not force and not is_replay:
        if raw_symbols:
            # Custom scans only reuse when the explicit symbol set matches the
            # previous completed job's set; any difference forces recompute.
            prev_job = store.latest_completed_job(universe, timeframe)
            prev_symbols = None
            if prev_job is not None:
                prev_symbols = [
                    str(s).upper() for s in (_job_params(prev_job).get("symbols") or [])
                ]
            if prev_symbols is not None and set(prev_symbols) == set(symbols):
                try:
                    prev_by_symbol = (
                        store.latest_hits_by_symbol(universe, timeframe, exclude_job_id=job_id)
                        or {}
                    )
                except Exception:
                    prev_by_symbol = {}
        else:
            try:
                prev_by_symbol = (
                    store.latest_hits_by_symbol(universe, timeframe, exclude_job_id=job_id) or {}
                )
            except Exception:
                prev_by_symbol = {}

    # The symbol load + TV prefilter above can take seconds of network time; a
    # cancel or supersede landing during it must not be overwritten by the
    # "running" write below (that would resurrect a cancelled job and let it
    # complete, superseding the previous job's hits).
    if _is_cancelled(job_id):
        jobs_mod.update_state(job_id, status="cancelled", finished_at=_now())
        return
    _running_state: dict = {"status": "running", "total": total}
    if prefilter_message:
        _running_state["message"] = prefilter_message
    jobs_mod.update_state(job_id, **_running_state)

    done = failed = skipped = no_hits = reused_hits = 0
    candles_cached = candles_fetched = 0
    max_date = None
    lock = threading.Lock()
    pending_hits: list[dict] = []
    success_symbols: set[str] = set()
    last_mirror = time.monotonic()
    # First hit-flush failure this run (intermediate or final). A job whose
    # hits could not all be persisted must not finalize as completed — the
    # previous completed job's hits stay authoritative instead.
    flush_error: Optional[str] = None

    def _flush_hits(force: bool = False) -> tuple[bool, int]:
        """Persist pending hits; return ``(success, rows_attempted)``.

        Failures are logged and remembered in ``flush_error`` rather than
        aborting symbol work mid-scan; the terminal finalize gates on them.
        """
        nonlocal pending_hits, flush_error
        if not pending_hits and not force:
            return True, 0
        batch = pending_hits
        pending_hits = []
        if not batch:
            return True, 0
        try:
            # One session + one commit for the whole batch instead of one
            # per symbol.
            store.save_hits_batch([(job_id, batch)])
        except Exception as exc:  # DB write failure must not abort symbol work
            if flush_error is None:
                flush_error = jobs_mod.HIT_PERSIST_FAILED_MESSAGE
            logger.error(
                "scan %s: hit batch flush failed (%d hits): %s",
                job_id, len(batch), exc, exc_info=True,
            )
            return False, len(batch)
        return True, len(batch)

    def _cleanup_cancelled_hits() -> Optional[str]:
        """Delete hits already flushed for this (cancelled) job only.

        Previous jobs' hits are never touched. Returns an error string on
        failure (logged) so the cancelled provenance can flag it; unscoped
        reads exclude non-completed jobs regardless.
        """
        try:
            store.delete_hits_for_job(job_id)
        except Exception as exc:
            logger.error(
                "scan %s: cancelled-job hit cleanup failed: %s",
                job_id, exc, exc_info=True,
            )
            return jobs_mod.HIT_CLEANUP_FAILED_MESSAGE
        return None

    if not symbols:
        if _is_cancelled(job_id):
            jobs_mod.update_state(
                job_id, status="cancelled", finished_at=_now()
            )
            return
        _empty_provenance = _provenance(False, 0, 0, prefilter_dropped, None)
        _empty_state: dict = {
            "status": "completed", "total": 0, "done": 0,
            "failed": 0, "skipped": 0, "reused_hits": 0, "finished_at": _now(),
            "scan_signature": _det_sig,
            "provenance": _empty_provenance,
            "params": {**params, "reused_hits": 0, "scan_signature": _det_sig,
                       "provenance": _empty_provenance},
        }
        if prefilter_message:
            _empty_state["message"] = prefilter_message
        jobs_mod.update_state(job_id, **_empty_state)
        return

    # One batched OHLC snapshot for the whole symbol list (one
    # /v3/market-quote/ohlc call, chunked at ~500 keys) so every live 1D symbol
    # appends its in-progress session bar without a per-symbol 1-minute tape
    # fetch. Skipped for replays, non-1D timeframes, when the flag is off, or
    # off-session (weekend/holiday). Symbols missing from the batch fall back
    # to their own tape fetch inside _process_symbol.
    partial_bars: dict[str, pd.DataFrame] = {}
    want_partial = (
        include_partial_today if include_partial_today is not None
        else (timeframe == "1D")
    )
    partial_batch_attempted = False
    if (
        market == "india"
        and not is_replay
        and want_partial
        and timeframe == "1D"
        and candles._today_is_session()
    ):
        partial_batch_attempted = True
        try:
            from market_feed import quotes

            batch = quotes(symbols)
            partial_bars = {
                symbol: quote.frame
                for symbol, quote in batch.items()
                if quote.frame is not None
            }
        except Exception:
            partial_bars = {}
    partial_batch_ok = bool(partial_bars)
    # A failed/empty bulk batch must not trigger one 1-minute tape fetch per
    # symbol across a large universe (each can block on the rate limiter for
    # ~65s). Small scans keep the fallback so they still get today's bar.
    allow_partial_fallback = True
    if (
        partial_batch_attempted
        and not partial_batch_ok
        and total > PARTIAL_FALLBACK_SMALL_SCAN_MAX
    ):
        allow_partial_fallback = False
        logger.warning(
            "scan %s: partial-bar batch unavailable; skipping per-symbol "
            "tape fallback for %d symbols",
            job_id, total,
        )

    # Executor selection: spawn processes -> threads -> sequential.
    # All DB/Redis/mirror writes stay in the parent; workers only fetch +
    # detect and return a status dict.
    use_processes = _use_processes_for(total, params)
    proc_workers = min(max(1, SYMBOL_WORKERS), parallel.max_workers())

    def _open_pool():
        """(executor, mode). Never raises; sequential when no pool is available."""
        if use_processes:
            try:
                ctx = parallel.spawn_context()
                return ProcessPoolExecutor(
                    max_workers=proc_workers,
                    mp_context=ctx,
                    initializer=parallel.worker_init_pdeathsig,
                ), "processes"
            except Exception:
                pass
        try:
            return ThreadPoolExecutor(max_workers=max(1, SYMBOL_WORKERS)), "threads"
        except Exception:
            return None, "sequential"

    pool, mode = _open_pool()
    cancelled = False
    done_symbols: set[str] = set()

    _supports_fallback_kwarg = _accepts_kwarg(
        _process_symbol, "allow_partial_fallback"
    )
    _supports_market_kwarg = _accepts_kwarg(_process_symbol, "market")

    def _submit(symbol: str):
        call_kwargs: dict = {"signature": _det_sig}
        if _supports_fallback_kwarg:
            call_kwargs["allow_partial_fallback"] = allow_partial_fallback
        if _supports_market_kwarg:
            call_kwargs["market"] = market
        return functools.partial(
            _process_symbol, symbol, timeframe, job_id, names.get(symbol), lookback_bars,
            as_of_date, from_date, include_partial_today,
            prev_by_symbol.get(symbol), partial_bars.get(symbol),
            **call_kwargs,
        )

    def _consume(symbol: str, result: dict) -> None:
        nonlocal done, failed, skipped, no_hits, reused_hits
        nonlocal candles_cached, candles_fetched, max_date
        with lock:
            if symbol in done_symbols:
                # A fallback re-drive must never double-count (or
                # double-persist) a symbol an earlier stage completed.
                return
            done_symbols.add(symbol)
            done += 1
            if result.get("reused"):
                reused_hits += 1
            hits = result.get("hits") or []
            if hits:
                pending_hits.extend(hits)
            status = result.get("status")
            if status == "failed":
                failed += 1
            elif status == "skipped":
                skipped += 1
            elif status == "empty":
                no_hits += 1
                success_symbols.add(symbol)
            elif status == "ok":
                success_symbols.add(symbol)
            from_cache = result.get("from_cache")
            if from_cache is True:
                candles_cached += 1
            elif from_cache is False:
                candles_fetched += 1
            data_through = result.get("data_through")
            if data_through and (max_date is None or data_through > max_date):
                max_date = data_through

    def _mirror_flush(final: bool = False) -> None:
        nonlocal last_mirror
        now = time.monotonic()
        mirror_due = (
            final
            or done == total
            or done % _MIRROR_EVERY == 0
            or now - last_mirror >= _MIRROR_INTERVAL_SEC
        )
        hits_due = final or done == total or len(pending_hits) >= _HITS_EVERY
        if mirror_due:
            jobs_mod.update_state(
                job_id, persist=(done % _PERSIST_EVERY == 0 or done == total),
                done=done, failed=failed, skipped=skipped, no_hits=no_hits,
                reused_hits=reused_hits, data_through=max_date,
            )
            last_mirror = now
        if hits_due:
            _flush_hits(force=final or done == total)

    def _handle(symbol: str, result: dict) -> None:
        _consume(symbol, result)
        _mirror_flush()

    def _run_remaining(remaining: list[str]) -> None:
        nonlocal cancelled
        # ``remaining`` may be stale (computed before a failed stage that
        # still completed some symbols): never re-drive a completed symbol.
        for symbol in [s for s in remaining if s not in done_symbols]:
            if jobs_mod.is_cancelled(job_id):
                cancelled = True
                break
            try:
                result = _submit(symbol)()
            except Exception as exc:  # _process_symbol never raises; defensive
                logger.warning(
                    "scan %s: %s failed: %s: %s", job_id, symbol, type(exc).__name__, exc
                )
                result = {"status": "failed", "data_through": None}
            _handle(symbol, result)

    def _drive(pool, symbol_list) -> bool:
        """Apply ``pool`` to ``symbol_list``; returns True if cancelled.

        A per-symbol exception is swallowed inside ``_process_symbol``; an
        exception here means the pool itself is broken and the caller falls
        back (processes -> threads -> sequential).
        """
        nonlocal cancelled
        futures = {pool.submit(_submit(symbol)): symbol for symbol in symbol_list}
        for future in as_completed(futures):
            if jobs_mod.is_cancelled(job_id):
                cancelled = True
                for pending in futures:
                    pending.cancel()
                break
            symbol = futures[future]
            try:
                result = future.result()
            except Exception as exc:  # broken pool/worker -> caller falls back
                logger.warning(
                    "scan %s: %s failed: %s: %s", job_id, symbol, type(exc).__name__, exc
                )
                raise
            _handle(symbol, result)
        return cancelled

    def _run_subset_via_threads(symbol_list) -> bool:
        with ThreadPoolExecutor(max_workers=max(1, SYMBOL_WORKERS)) as tp:
            return _drive(tp, symbol_list)

    primary_failed = False
    primary_exc = None
    if pool is not None:
        try:
            cancelled = _drive(pool, symbols)
        except Exception as exc:  # broken pool -> fall back below
            primary_failed = True
            primary_exc = exc
            try:
                pool.shutdown(wait=False, cancel_futures=True)
            except Exception:
                pass
        else:
            try:
                pool.shutdown(wait=True, cancel_futures=False)
            except Exception:
                pass

    remaining = [s for s in symbols if s not in done_symbols]
    if pool is None:
        _run_remaining(remaining)
    elif primary_failed and not cancelled and remaining:
        if mode == "processes":
            try:
                cancelled = _run_subset_via_threads(remaining)
            except Exception as exc:
                logger.warning(
                    "scan %s: thread pool failed (%s); falling back to sequential",
                    job_id, exc,
                )
                _run_remaining([s for s in symbols if s not in done_symbols])
        else:
            logger.warning(
                "scan %s: thread pool failed (%s); falling back to sequential",
                job_id, primary_exc,
            )
            _run_remaining(remaining)

    if cancelled or jobs_mod.is_cancelled(job_id):
        # Discard unflushed hits and delete any already flushed for THIS job;
        # previous jobs' hits are intentionally left intact on cancel, and
        # unscoped reads exclude non-completed jobs regardless.
        pending_hits = []
        _cleanup_error = _cleanup_cancelled_hits()
        _cancel_provenance = _provenance(
            False, candles_cached, candles_fetched, prefilter_dropped, max_date,
            reused_hits=reused_hits,
        )
        if flush_error:
            _cancel_provenance["hits_flush_failed"] = True
            _cancel_provenance["hits_flush_error"] = flush_error
            _cancel_provenance["hits_flush_error_code"] = (
                jobs_mod.ERROR_HIT_PERSIST_FAILED
            )
        if _cleanup_error:
            _cancel_provenance["hits_cleanup_failed"] = True
            _cancel_provenance["hits_cleanup_error"] = _cleanup_error
            _cancel_provenance["hits_cleanup_error_code"] = (
                jobs_mod.ERROR_HIT_CLEANUP_FAILED
            )
        jobs_mod.update_state(
            job_id, status="cancelled", done=done, failed=failed,
            skipped=skipped, no_hits=no_hits, reused_hits=reused_hits,
            data_through=max_date, finished_at=_now(),
            provenance=_cancel_provenance,
            params={**params, "reused_hits": reused_hits,
                    "provenance": _cancel_provenance},
        )
    else:
        _done_provenance = _provenance(
            False, candles_cached, candles_fetched, prefilter_dropped, max_date,
            reused_hits=reused_hits,
        )
        if total > 0 and failed >= total:
            # Every symbol errored (expired token, rate limit, broken feed).
            # Reporting "completed, 0 patterns" here is a confident lie, and
            # the fresh-scan gate would reuse it as success all session long.
            # A failed job is excluded from reuse by latest_completed_job().
            # Nothing was produced, so flush nothing and leave the previous
            # job's hits intact.
            logger.warning(
                "scan %s: all %d/%d symbols failed during fetch/detect; "
                "no data produced (upstream auth, rate limit or feed failure)",
                job_id, failed, total,
            )
            jobs_mod.update_state(
                job_id, status="failed",
                error=jobs_mod.MARKET_DATA_UNAVAILABLE_MESSAGE,
                error_code=jobs_mod.ERROR_MARKET_DATA_UNAVAILABLE,
                retryable=True,
                done=done, failed=failed, skipped=skipped, no_hits=no_hits,
                reused_hits=reused_hits, data_through=max_date, finished_at=_now(),
                provenance=_done_provenance,
                params={**params, "reused_hits": reused_hits,
                        "provenance": _done_provenance},
            )
            return
        # Flush pending hits first so this job's rows are durable before the
        # terminal state is finalized.
        _flush_ok, _flush_count = _flush_hits(force=True)
        # A cancel landing during the flush wins: finalize as cancelled,
        # delete this job's flushed hits, and never delete previous hits.
        if cancelled or jobs_mod.is_cancelled(job_id):
            _cleanup_error = _cleanup_cancelled_hits()
            _cancel_provenance = _provenance(
                False, candles_cached, candles_fetched, prefilter_dropped,
                max_date, reused_hits=reused_hits,
            )
            if flush_error:
                _cancel_provenance["hits_flush_failed"] = True
                _cancel_provenance["hits_flush_error"] = flush_error
                _cancel_provenance["hits_flush_error_code"] = (
                    jobs_mod.ERROR_HIT_PERSIST_FAILED
                )
            if _cleanup_error:
                _cancel_provenance["hits_cleanup_failed"] = True
                _cancel_provenance["hits_cleanup_error"] = _cleanup_error
                _cancel_provenance["hits_cleanup_error_code"] = (
                    jobs_mod.ERROR_HIT_CLEANUP_FAILED
                )
            jobs_mod.update_state(
                job_id, status="cancelled", done=done, failed=failed,
                skipped=skipped, no_hits=no_hits, reused_hits=reused_hits,
                data_through=max_date, finished_at=_now(),
                provenance=_cancel_provenance,
                params={**params, "reused_hits": reused_hits,
                        "provenance": _cancel_provenance},
            )
            return
        # Any hit-flush failure (final or an earlier intermediate batch whose
        # rows were lost) fails the job: completing here would present a
        # partial hit set as the new authoritative scan. Previous hits stay.
        if not _flush_ok or flush_error:
            _flush_provenance = dict(_done_provenance)
            _flush_provenance["hits_flush_failed"] = True
            _flush_provenance["hits_flush_error"] = (
                flush_error or jobs_mod.HIT_PERSIST_FAILED_MESSAGE
            )
            _flush_provenance["hits_flush_error_code"] = (
                jobs_mod.ERROR_HIT_PERSIST_FAILED
            )
            logger.error(
                "scan %s: hit flush failed (%s); job not completed so "
                "previous hits remain authoritative",
                job_id, flush_error or "unknown",
            )
            jobs_mod.update_state(
                job_id, status="failed",
                error=jobs_mod.HIT_PERSIST_FAILED_MESSAGE,
                error_code=jobs_mod.ERROR_HIT_PERSIST_FAILED,
                retryable=True,
                done=done, failed=failed, skipped=skipped, no_hits=no_hits,
                reused_hits=reused_hits, data_through=max_date, finished_at=_now(),
                provenance=_flush_provenance,
                params={**params, "reused_hits": reused_hits,
                        "provenance": _flush_provenance},
            )
            return
        # Supersede scope (Lane A1 semantics, preserved): when some symbols
        # failed, only symbols this job actually processed (status
        # ok/empty) may replace their previous row — a failed/skipped
        # symbol produced nothing durable, so its old hit must survive.
        # When no symbol succeeded there is nothing to supersede at all —
        # an empty symbol scope would otherwise be read as a full-scope
        # delete.
        delete_symbols = None
        should_delete = True
        if failed > 0:
            if success_symbols:
                delete_symbols = set(success_symbols)
            else:
                should_delete = False
        elif universe == "custom":
            delete_symbols = symbols
        _done_det_sig = _detector_signature(max_date, market=market)
        _done_state: dict = {
            "status": "completed", "done": done, "failed": failed,
            "skipped": skipped, "no_hits": no_hits, "reused_hits": reused_hits,
            "data_through": max_date, "finished_at": _now(),
            "scan_signature": _done_det_sig,
            "provenance": _done_provenance,
            "params": {**params, "reused_hits": reused_hits,
                       "scan_signature": _done_det_sig,
                       "provenance": _done_provenance},
        }
        if prefilter_message:
            _done_state["message"] = prefilter_message
        # Atomic finalize under the jobs lock (update_state refuses
        # cancelled→completed): only a job that actually reached
        # "completed" may supersede the previous job's hits. If a cancel
        # landed first, the returned state stays cancelled and the old
        # hits remain intact.
        finalized = jobs_mod.update_state(job_id, **_done_state)
        if finalized is None or finalized.get("status") != "completed":
            return
        if should_delete:
            try:
                store.delete_hits_for(
                    universe, timeframe, keep_job_id=job_id, symbols=delete_symbols
                )
            except Exception as exc:
                # The job already finalized completed (order above is
                # pinned): surface the supersede failure in provenance
                # instead of swallowing it. Unscoped dedupe reads keep the
                # newest row per identity, so stale rows stay shadowed.
                logger.error(
                    "scan %s: supersede delete_hits_for failed: %s",
                    job_id, exc, exc_info=True,
                )
                _delete_provenance = dict(_done_provenance)
                _delete_provenance["delete_failed"] = True
                _delete_provenance["delete_error"] = (
                    jobs_mod.SUPERSEDE_FAILED_MESSAGE
                )
                _delete_provenance["delete_error_code"] = (
                    jobs_mod.ERROR_SUPERSEDE_FAILED
                )
                jobs_mod.update_state(
                    job_id, provenance=_delete_provenance,
                    params={**_done_state["params"],
                            "provenance": _delete_provenance},
                )


# Alias for the ``run_scan`` name used by the TV-prefilter contract.
run_scan = run_job
