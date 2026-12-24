#!/usr/bin/env python3

from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta
from pathlib import Path
from threading import Lock

import pandas as pd

_project_root = Path(__file__).resolve().parents[1]
# Parent first so project_root ends up at sys.path[0]: config/db/trading must resolve
# to stock-screener-ui (its DB has the 52W view over stock_level_book), not the parent project.
sys.path.insert(0, str(_project_root.parent))
sys.path.insert(0, str(_project_root))

from dotenv import load_dotenv

load_dotenv()

import config
from api.upstox_token import read_analytics_token
from db.database import SessionLocal, init_db
from db.models import Instrument
from db.models.level_book import StockLevelBook
from trading.calendar import last_completed_session
from trading.week52.job import (
    finish_job,
    fail_job,
    get_job_status,
    start_job,
    update_job_progress,
)
from trading.week52.math import build_trailing_52w_range
from trading.week52.upsert import upsert_52w_ranges
from trading.week52_utils import days_since_52w_high_touch_from_df

NSE_INSTRUMENTS_JSON = (
    _project_root.parent / "upstox_trader" / "config_and_utils" / "nse_instruments.json"
)

LOOKBACK_CALENDAR_DAYS = 400
DEFAULT_WORKERS = 3
DEFAULT_DELAY_SEC = 0.35
DB_FLUSH_EVERY = 500
#: Recent-only retry window for the vendor's (from, to) omission quirk.
RECENT_TAIL_TRADING_DAYS = 25
#: Symbol names travel in logs and release summaries; long tails stay capped.
DETAIL_CAP = 50

# Cleared when a run is compute-only or Redis-free so the top-level exception
# handler never reaches for the Redis-backed job status.
JOB_STATUS_ENABLED = True


def format_count(value: int) -> str:
    return f"{int(value):,}"


def format_eta(seconds: float | None) -> str:
    if seconds is None or not math.isfinite(seconds) or seconds < 0:
        return "?"
    hours, rem = divmod(int(seconds), 3600)
    minutes, secs = divmod(rem, 60)
    if hours:
        return f"{hours}h{minutes:02d}m{secs:02d}s"
    return f"{minutes}m{secs:02d}s"


def progress_bar(done: int, total: int, width: int = 20) -> str:
    if width <= 0:
        return "[]"
    filled = min(width, max(0, int(done / total * width))) if total > 0 else 0
    return "[" + "#" * filled + "-" * (width - filled) + "]"


def progress_line(
    done: int,
    total: int,
    ok: int,
    skipped: int,
    failed: int,
    rate: float | None,
    width: int = 20,
) -> str:
    if total > 0:
        pct = min(100.0, max(0.0, done / total * 100.0))
        remaining = max(0, total - done)
    else:
        pct = 0.0
        remaining = 0
    safe_rate = rate if (rate is not None and math.isfinite(rate) and rate > 0) else 0.0
    if safe_rate:
        eta = format_eta(remaining / safe_rate)
    elif total > 0 and done >= total:
        eta = format_eta(0.0)
    else:
        eta = "?"
    return (
        f"{progress_bar(done, total, width)} "
        f"{format_count(done)}/{format_count(total)} {pct:.1f}%"
        f" · ok {format_count(ok)} · skip {format_count(skipped)} · fail {format_count(failed)}"
        f" · {safe_rate:.1f}/s · ETA {eta}"
    )


def should_emit_milestone(
    done: int, total: int, last_step: int, first_n: int = 3, step_pct: int = 5
) -> tuple[bool, int]:
    if total <= 0 or step_pct <= 0 or done <= 0:
        return False, last_step
    step = min(100 // step_pct, int(done * 100 / (total * step_pct)))
    if done <= first_n or done >= total:
        return True, max(last_step, step)
    return step > last_step, step


def append_github_summary(
    done: int,
    total: int,
    ok: int,
    skipped: int,
    failed: int,
    elapsed: float,
    path: str | Path | None = None,
    *,
    skipped_symbols: list[str] | None = None,
    failed_symbols: list[str] | None = None,
    skip_reasons: dict[str, str] | None = None,
    failure_reasons: dict[str, str] | None = None,
    truncated: bool = False,
) -> Path | None:
    path = path or os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return None
    rate = done / elapsed if elapsed and math.isfinite(elapsed) and elapsed > 0 else 0.0
    with open(path, "a", encoding="utf-8") as f:
        f.write("### 52W range batch\n\n```text\n")
        f.write(progress_line(done, total, ok, skipped, failed, rate))
        f.write("\n```\n\n")
        f.write(
            f"- counts: ok {format_count(ok)} · skip {format_count(skipped)}"
            f" · fail {format_count(failed)} · total {format_count(total)}\n"
            f"- elapsed: {format_eta(elapsed)} · throughput: {rate:.1f}/s\n"
        )
        if skipped_symbols:
            f.write(
                f"- skipped: {_symbols_with_reasons(skipped_symbols, skip_reasons)}\n"
            )
        if failed_symbols:
            f.write(
                f"- failed: {_symbols_with_reasons(failed_symbols, failure_reasons)}\n"
            )
        if truncated:
            f.write(f"- names capped at the first {DETAIL_CAP} per outcome\n")
    return Path(path)


def _symbols_with_reasons(
    symbols: list[str], reasons: dict[str, str] | None
) -> str:
    return ", ".join(
        f"{symbol} ({reasons[symbol]})" if reasons and symbol in reasons else symbol
        for symbol in symbols
    )


def _cap_details(
    details: list[tuple[str, str]], cap: int = DETAIL_CAP
) -> tuple[list[str], dict[str, str], bool]:
    """First ``cap`` symbol/reason pairs plus whether any were dropped.

    Reasons come from the runner's own outcome (``no_data`` or the exception
    text), so a summary never invents a cause for a skip or failure.
    """
    capped = sorted(details)[:cap]
    symbols = [symbol for symbol, _ in capped]
    reasons = {symbol: reason for symbol, reason in capped if reason}
    return symbols, reasons, len(details) > cap


class ProgressReporter:
    """Milestone-only batch progress: a bar in CI, a throttled `\\r` line in a TTY."""

    def __init__(
        self,
        total: int,
        stream=None,
        *,
        first_n: int = 3,
        step_pct: int = 5,
        throttle_sec: float = 1.0,
        width: int = 20,
    ):
        self.total = total
        self.stream = stream if stream is not None else sys.stdout
        self.tty = bool(getattr(self.stream, "isatty", lambda: False)())
        self.first_n = first_n
        self.step_pct = step_pct
        self.throttle_sec = throttle_sec
        self.width = width
        self.t0 = time.monotonic()
        self._last_step = -1
        self._last_emit = None
        self._tty_line = False
        self._finished = False
        self.failures_shown = 0

    def _write(self, line: str, final: bool = False) -> None:
        if self.tty:
            self.stream.write("\r" + line + ("\n" if final else ""))
            self._tty_line = not final
        else:
            self.stream.write(line + "\n")
        self.stream.flush()

    def update(self, done: int, ok: int, skipped: int, failed: int, *, force: bool = False) -> None:
        if self._finished:
            return
        emit, step = should_emit_milestone(
            done, self.total, self._last_step, self.first_n, self.step_pct
        )
        if not emit and not force:
            return
        now = time.monotonic()
        if (
            self.tty
            and not force
            and self._last_emit is not None
            and now - self._last_emit < self.throttle_sec
        ):
            return
        if self.total > 0 and done >= self.total:
            self._finished = True
        self._last_step = step
        elapsed = now - self.t0
        rate = done / elapsed if elapsed > 0 else 0.0
        self._write(
            progress_line(done, self.total, ok, skipped, failed, rate, self.width),
            final=self._finished,
        )
        self._last_emit = now

    def note_failure(self, done: int, symbol: str, error: str) -> None:
        if self.failures_shown >= 10:
            return
        self.failures_shown += 1
        if self._tty_line:
            self.stream.write("\n")
            self._tty_line = False
            self.stream.flush()
        print(
            f"  [{done}/{self.total}] {symbol}: ERROR {error}",
            file=self.stream,
            flush=True,
        )

    def finish(self, ok: int, skipped: int, failed: int) -> None:
        self.update(self.total, ok, skipped, failed, force=True)


def load_symbols(
    source: str,
    equity_only: bool,
    symbols_arg: list[str] | None,
) -> list[str]:
    if symbols_arg:
        return sorted({s.upper() for s in symbols_arg})

    # Equity filter needs instrument_type from Upstox JSON (not stored on Instrument model).
    if equity_only and NSE_INSTRUMENTS_JSON.exists():
        with open(NSE_INSTRUMENTS_JSON, encoding="utf-8") as f:
            data = json.load(f)
        symbols = []
        for item in data:
            if item.get("segment") != "NSE_EQ" or item.get("instrument_type") != "EQ":
                continue
            sym = (item.get("trading_symbol") or "").strip().upper()
            if sym:
                symbols.append(sym)
        if symbols:
            return sorted(set(symbols))

    if source == "db":
        db = SessionLocal()
        try:
            q = db.query(Instrument.trading_symbol).filter(Instrument.segment == "NSE_EQ")
            if equity_only:
                q = q.filter(Instrument.isin.isnot(None), Instrument.isin.like("INE%"))
            rows = q.all()
            symbols = sorted({r[0].upper() for r in rows if r[0]})
            if symbols:
                return symbols
        finally:
            db.close()

    if not NSE_INSTRUMENTS_JSON.exists():
        raise FileNotFoundError(
            f"Instruments file not found: {NSE_INSTRUMENTS_JSON}\n"
            "Run: python scripts/fetch_instruments.py"
        )

    with open(NSE_INSTRUMENTS_JSON, encoding="utf-8") as f:
        data = json.load(f)

    symbols = []
    for item in data:
        if item.get("segment") != "NSE_EQ":
            continue
        if equity_only and item.get("instrument_type") != "EQ":
            continue
        sym = (item.get("trading_symbol") or "").strip().upper()
        if sym:
            symbols.append(sym)
    return sorted(set(symbols))


def _date_range(to_date: str | None) -> tuple[str, str]:
    if to_date:
        end = datetime.strptime(to_date, "%Y-%m-%d")
    else:
        end = datetime.now(config.IST).replace(tzinfo=None)
    to_str = end.strftime("%Y-%m-%d")
    from_str = (end - timedelta(days=LOOKBACK_CALENDAR_DAYS)).strftime("%Y-%m-%d")
    return from_str, to_str


def build_ranges_payload(as_of: str, ranges: dict) -> dict:
    """Compact release payload: {as_of, count, symbols{symbol: {high, low, close, days_ago[, session]}}}.

    ``as_of`` is the publication session; each symbol also carries the actual
    frame ``session`` it was computed from so an importer can refuse a
    mislabelled asset instead of silently applying it.
    """
    symbols = {}
    for symbol in sorted(ranges):
        info = ranges[symbol]
        days = info.get("days_ago")
        entry = {
            "high": float(info["high"]),
            "low": float(info["low"]),
            "close": float(info["close"]),
            "days_ago": None if days is None else max(0, int(days)),
        }
        session = info.get("session")
        if session:
            entry["session"] = str(session)[:10]
        source = info.get("session_source")
        if source:
            entry["session_source"] = str(source)
        symbols[symbol] = entry
    return {"as_of": as_of, "count": len(symbols), "symbols": symbols}


def write_ranges_json(path: str | Path, payload: dict) -> Path:
    """Write the payload atomically; a ``.gz`` target is gzipped deterministically."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(target.name + ".tmp")
    blob = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    if target.suffix == ".gz":
        blob = gzip.compress(blob, mtime=0)
    try:
        with open(tmp, "wb") as f:
            f.write(blob)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, target)
    finally:
        if tmp.exists():
            tmp.unlink()
    return target


def write_run_summary(path: str | Path, summary: dict) -> Path:
    """Write the fetch outcome counts so callers can reject a partial publish."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(summary, sort_keys=True) + "\n", encoding="utf-8")
    return target


class StaleFrameError(RuntimeError):
    """The fetched daily frame ends before the run's expected session."""


def expected_session(to_date: str | None, now: datetime | None = None) -> date:
    """Last session a publishable frame must reach.

    The run's to-date capped at the last completed session: a future (or
    today pre-close) to-date never demands a bar that cannot exist yet, and a
    weekend/holiday to-date resolves to the prior trading day.
    """
    now_ist = now or datetime.now(config.IST)
    if to_date:
        try:
            target = datetime.strptime(to_date, "%Y-%m-%d").replace(
                hour=15, minute=30, tzinfo=config.IST
            )
            now_ist = min(now_ist, target)
        except ValueError:
            pass
    return last_completed_session(now_ist)


def _frame_last_session(df) -> date | None:
    """IST session date of a candle frame's last bar (never the raw UTC date)."""
    from chart_patterns.candles import frame_last_date

    value = frame_last_date(df)
    if not value:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def _plus_one_day(value: str) -> str:
    return (datetime.strptime(value, "%Y-%m-%d") + timedelta(days=1)).strftime("%Y-%m-%d")


def _trading_days_before(day: date, count: int) -> date:
    """Calendar date ``count`` trading sessions before ``day``."""
    from trading.calendar import is_trading_day

    cursor = day
    seen = 0
    while seen < count:
        cursor -= timedelta(days=1)
        if is_trading_day(cursor):
            seen += 1
    return cursor


def _frame_is_stale(df, expected: date) -> bool:
    last = _frame_last_session(df)
    return last is not None and last < expected


#: IST close-plus-buffer after which the just-closed session's minute tape is final.
TAPE_SETTLE_TIME = (15, 45)


def settle_wait_seconds(expected: date, now: datetime | None = None) -> float:
    """Seconds to wait before the just-closed session's minute tape is final.

    Zero for any expected session other than today (older sessions are long
    settled) and once the buffer after the 15:30 IST close has passed. A run
    dispatched in the first minutes after close must wait this out: the
    official daily bar is not in yet and the tape splice is refused while the
    tape settles, so every symbol fetched meanwhile would fail as stale.
    """
    now_ist = now or datetime.now(config.IST)
    if expected != now_ist.date():
        return 0.0
    settle_at = now_ist.replace(
        hour=TAPE_SETTLE_TIME[0],
        minute=TAPE_SETTLE_TIME[1],
        second=0,
        microsecond=0,
    )
    return max(0.0, (settle_at - now_ist).total_seconds())


def _splice_is_settling(expected: date) -> bool:
    """True while the just-closed session's minute tape may still settle.

    The official daily bar for ``expected == today`` is not expected until
    the overnight ingest, so the evening batch relies on the tape for it —
    but only once the tape is final (close plus a settling buffer). Older
    expected sessions are long settled and always splice-eligible.
    """
    return settle_wait_seconds(expected) > 0


def _wait_for_settled_tape(expected: date, now: datetime | None = None) -> None:
    """Block (bounded by the 15-minute buffer) until the tape splice is allowed."""
    wait = settle_wait_seconds(expected, now)
    if wait <= 0:
        return
    print(
        f"Session {expected.isoformat()} just closed; waiting {format_eta(wait)} "
        "for the minute tape to settle before fetching..."
    )
    time.sleep(wait)


def _synthesize_from_intraday_tape(api, symbol: str, df, expected: date):
    """Merge a bar synthesized from today's intraday tape for ``expected``.

    The historical minutes store lags the same EOD ingest as the daily
    endpoint, so the gateway backfill may find no tape rows for the
    just-closed session tonight; the Intraday endpoint serves the current
    trading day until rollover. Returns the merged frame, or None when the
    tape has no rows for the expected session. Never raises.
    """
    fetch = getattr(api, "fetch_intraday_data_v3", None)
    if not callable(fetch):
        return None
    try:
        tape = fetch(symbol=symbol, interval="1")
    except Exception:
        return None
    if tape is None or getattr(tape, "empty", True):
        return None
    try:
        from market_data.market_data import _normalize_tz, _synthesize_bar_from_tape

        tape = _normalize_tz(tape).sort_index()
        day = pd.Timestamp(expected, tz=config.IST).normalize()
        rows = tape[tape.index.tz_convert(config.IST).normalize() == day]
        bar = _synthesize_bar_from_tape(rows) if not rows.empty else None
    except Exception:
        return None
    if bar is None or bar.empty:
        return None
    return _merge_tail(df, bar)


def _freshest_frame(current, candidate):
    """Keep the frame whose last session is newer; ties keep the candidate."""
    if candidate is None or candidate.empty:
        return current
    if current is None or current.empty:
        return candidate
    current_last = _frame_last_session(current)
    candidate_last = _frame_last_session(candidate)
    if current_last is None:
        return candidate
    if candidate_last is None:
        return current
    return candidate if candidate_last >= current_last else current


def _merge_tail(long_frame, tail_frame):
    """Append a fresh tail to the long frame; duplicate bars keep the tail."""
    merged = pd.concat([long_frame, tail_frame])
    return merged[~merged.index.duplicated(keep="last")].sort_index()


def fetch_daily_frame(
    api, symbol: str, to_date: str | None, window: tuple[str, str] | None = None
):
    """The single daily-bar fetch used by both the 52W range and LevelBook.

    Reads through the market-data gateway with ``daily_only`` so the batch
    keeps exactly one historical call per symbol (no live-edge tape splice).
    ``window`` pins the run's from/to dates so a run crossing IST midnight
    cannot mix two as-of dates.

    Freshness is strict: the gateway is told to tolerate zero lagged sessions,
    and a frame that still ends before :func:`expected_session` is rejected as
    stale rather than published under the run's as-of stamp.

    The vendor sometimes omits the newest bar for a given ``(from, to)`` pair
    even though it has the data (360ONE: to=Dec-8 returned Dec-4, to=Dec-9
    returned Dec-7). A stale frame therefore gets at most two bounded retries:
    the same window with ``to + 1 day``, then a recent-only window whose fresh
    tail is merged onto the long history. Only still-stale symbols pay the
    extra calls. If every historical window still lags — the official daily
    bar for the just-closed session lands only with the overnight ingest,
    while the minute tape is already final — one last fallback re-reads
    through the gateway's live edge (``daily_only=False``), which backfills
    the missing completed session from the 1-minute tape (official bar wins
    when present). A session synthesized that way is tagged
    ``session_source="intraday_agg"`` on the frame; the next morning's
    historical read supersedes it. The historical minutes store lags the
    same ingest, so if that tape has no rows for the expected session the
    bar is synthesized from the Intraday endpoint's current-day tape
    instead. No symbol makes more than five calls.
    """
    from market_feed import frame as feed_frame

    from_date, to_str = window or _date_range(to_date)
    expected = expected_session(to_str)
    calls = 0
    retry_error: str | None = None

    def _fetch(start: str, end: str):
        nonlocal calls
        calls += 1
        return feed_frame(
            symbol,
            "1D",
            from_date=start,
            to_date=end,
            daily_only=True,
            max_lag_sessions=0,
            api_client=api,
        )

    df = _fetch(from_date, to_str)
    if df is None or df.empty or len(df) < 2:
        return None
    if not _frame_is_stale(df, expected):
        return df

    try:
        retry = _fetch(from_date, _plus_one_day(to_str))
    except Exception as exc:  # keep the long frame when a retry fails
        retry, retry_error = None, str(exc)
    df = _freshest_frame(df, retry)

    if _frame_is_stale(df, expected):
        tail_from = _trading_days_before(expected, RECENT_TAIL_TRADING_DAYS).isoformat()
        try:
            tail = _fetch(tail_from, _plus_one_day(to_str))
        except Exception as exc:
            tail, retry_error = None, str(exc)
        if tail is not None and not tail.empty:
            df = _merge_tail(df, tail)

    if _frame_is_stale(df, expected) and not _splice_is_settling(expected):
        # Live-edge fallback: the official daily ingest lags the minute tape
        # by >= 1 session, so the just-closed session may exist only on the
        # tape until tomorrow. One gateway read with backfill enabled
        # synthesizes it (official bar still wins when present); tag the
        # provenance so the run summary can report tape-sourced sessions.
        before = _frame_last_session(df)
        try:
            spliced = feed_frame(
                symbol,
                "1D",
                from_date=from_date,
                to_date=to_str,
                daily_only=False,
                include_partial_today=False,
                max_lag_sessions=0,
                api_client=api,
            )
            calls += 1
        except Exception as exc:
            spliced, retry_error = None, str(exc)
        if spliced is not None and not spliced.empty:
            df = _freshest_frame(df, spliced)
            after = _frame_last_session(df)
            if before is not None and after is not None and after > before:
                df.attrs["session_source"] = "intraday_agg"

        if _frame_is_stale(df, expected):
            # The historical minutes store lags the same EOD ingest, so the
            # gateway backfill above may find no tape for the just-closed
            # session tonight. Synthesize it from the Intraday endpoint's
            # current-day tape instead.
            before_tape = _frame_last_session(df)
            merged = _synthesize_from_intraday_tape(api, symbol, df, expected)
            if merged is not None:
                calls += 1
                df = merged
                after_tape = _frame_last_session(df)
                if (
                    before_tape is not None
                    and after_tape is not None
                    and after_tape > before_tape
                ):
                    df.attrs["session_source"] = "intraday_agg"

    if _frame_is_stale(df, expected):
        last = _frame_last_session(df)
        detail = (
            f"stale_frame last={last.isoformat() if last else 'unknown'}"
            f" expected={expected.isoformat()} calls={calls}"
        )
        if retry_error:
            detail += f" retry_error={retry_error}"
        raise StaleFrameError(detail)
    return df


def range_from_frame(df) -> dict | None:
    """Compute the published 52W range from an already-fetched frame.

    One definition feeds both the ``*_52w`` columns (via upsert / the ranges
    payload) and the LevelBook ``week52`` detector level (via
    ``levels_from_frame``): trailing 252 trading bars INCLUDING the latest
    completed bar — max high / min low, ``close`` = latest bar close (see
    ``trading.week52.math.build_trailing_52w_range``). ``days_ago`` keeps its
    existing semantics: calendar days since the last bar whose high reached
    the 98% touch band of that high (0 when the latest bar is the high).
    """
    highs = df["high"].astype(float).tolist()
    lows = df["low"].astype(float).tolist()
    closes = df["close"].astype(float).tolist()
    entry = build_trailing_52w_range(highs, lows, closes)
    if entry:
        days = days_since_52w_high_touch_from_df(df, entry["high"])
        if days is not None:
            entry["days_ago"] = days
        # The real last bar's session, never the run's wall-clock as_of: an
        # importer compares it to the manifest date to catch a lagged frame.
        session = _frame_last_session(df)
        if session is not None:
            entry["session"] = session.isoformat()
        if df.attrs.get("session_source"):
            entry["session_source"] = str(df.attrs["session_source"])
    return entry


def fetch_range_for_symbol(api, symbol: str, to_date: str | None) -> dict | None:
    df = fetch_daily_frame(api, symbol, to_date)
    return range_from_frame(df) if df is not None else None


def levels_from_frame(
    symbol: str, df, entry: dict, as_of_text: str | None = None
) -> dict | None:
    """Build the LevelBook from the same bars the 52W range just used.

    No second fetch and no second 52W/S-R formula: the detectors wrap the
    existing chart functions, and ``week52`` consumes the range entry above.

    ``as_of_text`` is the asset publication date. All books in one run must
    share it or the release manifest cannot import them. When omitted, the
    frame's last session is used (direct callers/tests).
    """
    try:
        from market_levels import build_level_book
        from market_levels.projection import project_book

        last = df.iloc[-1]
        last_as_of = pd.Timestamp(df.index[-1])
        if last_as_of.tzinfo is None:
            last_as_of = last_as_of.tz_localize("UTC")
        last_as_of_text = last_as_of.tz_convert(config.IST).date().isoformat()
        book_as_of = as_of_text or last_as_of_text
        spot = float(df["close"].iloc[-1])
        pivot_hlc = {
            "high": float(last["high"]),
            "low": float(last["low"]),
            "close": float(last["close"]),
        }
        ctx = {
            "session_hlc": {**pivot_hlc, "as_of": last_as_of_text},
            "vwap_config": {"basis": "daily", "window": 20},
            "week52": entry,
        }
        book = build_level_book(
            symbol=symbol,
            timeframe="1D",
            as_of=book_as_of,
            candles=df,
            pivot_hlc=pivot_hlc,
            spot=spot,
            ctx=ctx,
        )
        return {
            "symbol": symbol,
            # Actual frame session, distinct from the publication as_of above.
            "session": last_as_of_text,
            "as_of": book_as_of,
            "payload": project_book(book, candle_count=len(df)),
        }
    except Exception as exc:
        # A level-book failure must not invalidate the 52W range.
        logger = __import__("logging").getLogger(__name__)
        logger.warning("levels failed symbol=%s error=%s", symbol, exc)
        return None


def preflight_levels() -> None:
    """Fail before the full fetch when the detector stack cannot import.

    The LevelBook lanes pull the chart indicators/ATR stack (pandas-ta/numba
    in production). Discovering a missing dependency after a 20+ minute NSE
    fetch wastes the whole run, so build one tiny synthetic book first.
    """
    import numpy as np

    from market_levels import build_level_book

    x = np.arange(120, dtype=float)
    close = 100.0 + 0.05 * x + 1.0 * np.sin(x / 4.0)
    frame = pd.DataFrame(
        {
            "open": close - 0.2,
            "high": close + 1.0,
            "low": close - 1.0,
            "close": close,
            "volume": 1000.0 + x * 10.0,
        },
        index=pd.date_range("2026-01-01", periods=120, freq="D", tz="UTC"),
    )
    hlc = {
        "high": float(frame["high"].iloc[-1]),
        "low": float(frame["low"].iloc[-1]),
        "close": float(frame["close"].iloc[-1]),
    }
    build_level_book(
        symbol="PREFLIGHT",
        timeframe="1D",
        as_of="2026-04-30",
        candles=frame,
        pivot_hlc=hlc,
        spot=float(close[-1]),
        ctx={
            "session_hlc": {**hlc, "as_of": "2026-04-30"},
            "vwap_config": {"basis": "daily", "window": 20},
            "week52": {"high": float(frame["high"].max()), "low": float(frame["low"].min()), "close": float(close[-1])},
        },
    )


def write_levels_jsonl(path: str | Path, rows: dict[str, dict]) -> Path:
    """Write one JSON object per symbol, deterministically, atomically."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(target.name + ".tmp")
    blob = "".join(
        json.dumps(rows[symbol], separators=(",", ":"), sort_keys=True) + "\n"
        for symbol in sorted(rows)
    ).encode("utf-8")
    if target.suffix == ".gz":
        blob = gzip.compress(blob, mtime=0)
    try:
        with open(tmp, "wb") as handle:
            handle.write(blob)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, target)
    finally:
        if tmp.exists():
            tmp.unlink()
    return target


def persist_ranges(data: dict, redis: bool, as_of: str | None = None) -> tuple[int, int]:
    """Persist one change-only batch; Redis is refreshed once by main()."""
    if not data:
        return 0, 0

    added, updated = upsert_52w_ranges(SessionLocal, data, as_of=as_of)

    # Redis write is deferred to the merge step in main() so the bulk key is
    # written ONCE with the complete merged data, not once per chunk.
    return added, updated


def flush_pending(pending: dict, as_of: str | None = None) -> tuple[int, int]:
    """Persist and clear the buffered chunk. Never re-writes already-flushed rows."""
    if not pending:
        return 0, 0
    added, updated = persist_ranges(pending, redis=False, as_of=as_of)
    pending.clear()
    return added, updated


def queue_range(
    pending: dict,
    symbol: str,
    info: dict,
    flush_every: int = DB_FLUSH_EVERY,
    as_of: str | None = None,
) -> tuple[int, int]:
    pending[symbol] = info
    if len(pending) >= flush_every:
        return flush_pending(pending, as_of=as_of)
    return 0, 0


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Compute 52W high/low from Upstox daily data for NSE equities"
    )
    parser.add_argument(
        "--source",
        choices=("json", "db", "auto"),
        default="auto",
        help="Instrument list source (default: auto = db if seeded, else json)",
    )
    parser.add_argument(
        "--equity-only",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Only NSE_EQ stocks with instrument_type EQ (json) or ISIN INE%% (db)",
    )
    parser.add_argument("--symbol", action="append", help="Run for specific symbol(s) only")
    parser.add_argument(
        "--limit",
        "--max-symbols",
        dest="limit",
        type=int,
        default=0,
        help="Max symbols to process (0 = all); --max-symbols is an alias for smoke tests",
    )
    parser.add_argument("--workers", type=int, default=DEFAULT_WORKERS, help="Parallel fetch workers")
    parser.add_argument("--delay", type=float, default=DEFAULT_DELAY_SEC, help="Sleep after each API call")
    parser.add_argument("--to-date", dest="to_date", help="As-of date YYYY-MM-DD (default: today IST)")
    parser.add_argument("--dry-run", action="store_true", help="Fetch only; do not write DB/Redis")
    parser.add_argument(
        "--output-json",
        metavar="PATH",
        help=(
            "Compute-only: write compact ranges JSON to PATH ('.gz' compresses). "
            "Implies --no-db --no-redis and skips the Redis job status."
        ),
    )
    parser.add_argument(
        "--levels-output",
        metavar="PATH",
        help=(
            "Also build one LevelBook per symbol from the same fetched bars "
            "and write JSONL to PATH ('.gz' compresses). No second fetch."
        ),
    )
    parser.add_argument(
        "--summary-json",
        metavar="PATH",
        help="Write {as_of, ok, failed, skipped, total} run counts to PATH",
    )
    parser.add_argument(
        "--no-db",
        action="store_true",
        help="Skip 52W column writes (reads for skip flags still run unless --dry-run)",
    )
    parser.add_argument(
        "--no-redis",
        action="store_true",
        help="Skip Redis job status and the 52w_range bulk cache write",
    )
    parser.add_argument(
        "--allow-empty",
        action="store_true",
        help="Exit 0 when no symbols remain (scheduled catch-up no-op)",
    )
    parser.add_argument("--redis", action="store_true", help="Also update Redis 52w_range cache")
    parser.add_argument("--skip-existing", action="store_true", help="Skip symbols already carrying 52W LevelBook columns")
    parser.add_argument(
        "--skip-updated-today",
        action="store_true",
        help="Skip symbols whose updated_at is today (IST) — daily staleness refresh",
    )
    parser.add_argument(
        "--migrate",
        action="store_true",
        help="Run Alembic migrations before processing (default: skip, set SKIP_ALEMBIC=1)",
    )
    args = parser.parse_args()

    global JOB_STATUS_ENABLED
    compute_only = bool(args.output_json or args.levels_output)
    db_writes = not (args.dry_run or args.no_db or compute_only)
    db_reads = not (args.dry_run or args.no_db)
    redis_enabled = not (args.dry_run or args.no_redis or compute_only) and args.redis
    JOB_STATUS_ENABLED = not (args.dry_run or args.no_redis or compute_only)
    # Set before any worker starts: cache helpers must not dial an absent Redis.
    if args.dry_run or args.no_redis or compute_only:
        os.environ["REDIS_DISABLED"] = "1"

    source = args.source
    if source == "auto" and not args.symbol:
        try:
            db = SessionLocal()
            try:
                n = db.query(Instrument).filter(Instrument.segment == "NSE_EQ").count()
                source = "db" if n > 0 else "json"
            finally:
                db.close()
        except Exception:
            source = "json"
        print(f"Auto source: {source}")
    elif source == "auto":
        source = "json"

    symbols = load_symbols(source, args.equity_only, args.symbol)
    if args.skip_existing and db_reads:
        db = SessionLocal()
        try:
            have = {
                r.symbol
                for r in db.query(StockLevelBook.symbol)
                .filter(
                    StockLevelBook.timeframe == "1D",
                    StockLevelBook.high_52w.isnot(None),
                    StockLevelBook.low_52w.isnot(None),
                    StockLevelBook.close_52w.isnot(None),
                )
                .all()
            }
            before = len(symbols)
            symbols = [s for s in symbols if s not in have]
            print(f"Skip-existing: {before - len(symbols)} already in DB, {len(symbols)} remaining")
        finally:
            db.close()

    if args.skip_updated_today and db_reads:
        try:
            db = SessionLocal()
            try:
                # updated_at only moves when a range actually changed, so a symbol
                # that recomputes identically keeps its older stamp and is fetched
                # again on the next run. In practice `close` moves for most names
                # intraday, so the daily dedupe still holds during market hours.
                today = datetime.now(config.IST).date()
                fresh = {
                    r.symbol
                    for r in db.query(
                        StockLevelBook.symbol,
                        StockLevelBook.computed_at,
                        StockLevelBook.updated_at,
                    )
                    .filter(
                        StockLevelBook.timeframe == "1D",
                        StockLevelBook.high_52w.isnot(None),
                        StockLevelBook.low_52w.isnot(None),
                        StockLevelBook.close_52w.isnot(None),
                    )
                    .all()
                    if (r.computed_at or r.updated_at)
                    and (r.computed_at or r.updated_at).date() >= today
                }
                before = len(symbols)
                symbols = [s for s in symbols if s not in fresh]
                print(f"Skip-updated-today: {before - len(symbols)} already fresh today, {len(symbols)} remaining")
            finally:
                db.close()
        except Exception as exc:
            # A compute-only host has no seeded table; catch-up freshness is then
            # unknowable, so process the full list instead of failing the run.
            if not compute_only:
                raise
            print(f"Skip-updated-today unavailable ({exc}); processing all symbols")

    if args.limit > 0:
        symbols = symbols[: args.limit]

    if not symbols:
        if args.allow_empty:
            print("No symbols to process (no-op).")
            return
        print("No symbols to process.")
        sys.exit(1)

    api_key = config.UPSTOX_API_KEY
    api_secret = config.UPSTOX_API_SECRET
    # The Analytics Token is the single Upstox credential: env first (injected
    # by CI), then the config snapshot for local runs that load it from .env.
    analytics_token = read_analytics_token()
    if not analytics_token:
        analytics_token = str(getattr(config, "UPSTOX_ANALYTICS_TOKEN", "") or "").strip()
    if not analytics_token:
        print("UPSTOX_ANALYTICS_TOKEN (env / config) must be set")
        sys.exit(1)

    if args.levels_output:
        try:
            preflight_levels()
            print("LevelBook preflight passed")
        except Exception as exc:
            print(f"LevelBook preflight failed: {type(exc).__name__}: {exc}")
            sys.exit(1)

    from upstox_trader.config_and_utils.upstox_api import UpstoxAPI

    # UpstoxAPI loads a token of its own at construction; a token-only run must
    # use the analytics token directly so no other credential can win.
    api = UpstoxAPI(api_key=api_key or "", api_secret=api_secret or "", quiet=True)
    api.auth_handler.access_token = analytics_token

    if db_writes and args.migrate:
        init_db()

    print(f"Processing {len(symbols)} symbols (workers={args.workers}, delay={args.delay}s)...")

    if JOB_STATUS_ENABLED:
        existing = get_job_status()
        if existing and existing.get("status") == "running":
            print("Another 52W batch job is already running (see Admin > 52W Range).")
            sys.exit(1)
        start_job(len(symbols), skip_existing=args.skip_existing, skip_updated_today=args.skip_updated_today)

    # Resolve the window once: all symbols use the same candle bounds even if
    # the run crosses IST midnight. The published as_of is the data session
    # (to-date capped at the last completed session), not the wall-clock date:
    # a 02:30 IST run on Dec 8 that processed Dec 7 bars must say Dec 7.
    window = _date_range(args.to_date)
    expected = expected_session(args.to_date)
    run_as_of = expected.isoformat()
    # A dispatch that lands in the first minutes after the 15:30 IST close
    # would otherwise fetch the whole universe while the tape is still
    # settling: the daily bar is not in yet and the tape splice is refused,
    # so every symbol fails as stale. Wait out the buffer once, up front.
    _wait_for_settled_tape(expected)

    rate_lock = Lock()
    last_call = [0.0]

    def _throttle():
        with rate_lock:
            elapsed = time.monotonic() - last_call[0]
            if elapsed < args.delay:
                time.sleep(args.delay - elapsed)
            last_call[0] = time.monotonic()

    def _work(symbol: str) -> tuple[str, dict | None, dict | None, str | None]:
        try:
            _throttle()
            if not args.levels_output:
                entry = fetch_range_for_symbol(api, symbol, args.to_date)
                if entry is None:
                    return symbol, None, None, "no_data"
                return symbol, entry, None, None
            frame = fetch_daily_frame(api, symbol, args.to_date, window)
            if frame is None:
                return symbol, None, None, "no_data"
            entry = range_from_frame(frame)
            if entry is None:
                return symbol, None, None, "no_data"
            levels = levels_from_frame(symbol, frame, entry, run_as_of)
            return symbol, entry, levels, None
        except Exception as exc:
            return symbol, None, None, str(exc)

    ok = 0
    failed = 0
    skipped = 0
    skipped_details: list[tuple[str, str]] = []
    failed_details: list[tuple[str, str]] = []
    pending: dict = {}
    all_ok: dict = {}
    all_levels: dict[str, dict] = {}
    levels_failed = 0
    total_added = 0
    total_updated = 0
    t0 = time.monotonic()
    reporter = ProgressReporter(len(symbols))

    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futures = {pool.submit(_work, sym): sym for sym in symbols}
        done = 0
        for fut in as_completed(futures):
            done += 1
            symbol, entry, levels, err = fut.result()
            if entry:
                ok += 1
                all_ok[symbol] = entry
                if args.levels_output:
                    if levels is not None:
                        all_levels[symbol] = levels
                    else:
                        levels_failed += 1
                if db_writes:
                    a, u = queue_range(pending, symbol, entry, as_of=run_as_of)
                    total_added += a
                    total_updated += u
                if JOB_STATUS_ENABLED and (done <= 5 or done % 25 == 0 or done == len(symbols)):
                    update_job_progress(
                        done, len(symbols), ok=ok, failed=failed, skipped=skipped, last_symbol=symbol
                    )
            elif err == "no_data":
                skipped += 1
                skipped_details.append((symbol, err))
            else:
                failed += 1
                failed_details.append((symbol, err or ""))
                reporter.note_failure(done, symbol, err)
            reporter.update(done, ok, skipped, failed)

    if db_writes and pending:
        a, u = flush_pending(pending, as_of=run_as_of)
        total_added += a
        total_updated += u

    if redis_enabled and all_ok:
        from cache.week52 import load_52w_ranges, store_52w_ranges

        merged = load_52w_ranges()
        if not merged and db_reads:
            db = SessionLocal()
            try:
                rows = (
                    db.query(StockLevelBook)
                    .filter(
                        StockLevelBook.timeframe == "1D",
                        StockLevelBook.high_52w.isnot(None),
                        StockLevelBook.low_52w.isnot(None),
                        StockLevelBook.close_52w.isnot(None),
                    )
                    .all()
                )
                merged = {
                    r.symbol: {
                        "high": r.high_52w,
                        "low": r.low_52w,
                        "close": r.close_52w,
                        "days_ago": r.days_ago_52w,
                    }
                    for r in rows
                }
            finally:
                db.close()
        merged.update(all_ok)
        store_52w_ranges(merged)
        print(f"Redis cache updated ({len(merged)} symbols).")

    if args.output_json:
        payload = build_ranges_payload(run_as_of, all_ok)
        written = write_ranges_json(args.output_json, payload)
        print(f"Wrote {payload['count']} ranges ({run_as_of}) to {written}")

    if args.levels_output:
        written = write_levels_jsonl(args.levels_output, all_levels)
        print(
            f"Wrote {len(all_levels)} LevelBooks to {written} "
            f"({levels_failed} level-compute failures)"
        )

    if args.dry_run and all_ok:
        sym, entry = next(iter(all_ok.items()))
        print(f"Dry-run sample {sym}: {entry}")

    skipped_symbols: list[str] = []
    failed_symbols: list[str] = []
    skip_reasons: dict[str, str] = {}
    failure_reasons: dict[str, str] = {}
    details_truncated = False
    if skipped_details:
        skipped_symbols, skip_reasons, skipped_truncated = _cap_details(skipped_details)
        details_truncated = details_truncated or skipped_truncated
    if failed_details:
        failed_symbols, failure_reasons, failed_truncated = _cap_details(failed_details)
        details_truncated = details_truncated or failed_truncated

    if args.summary_json:
        by_source: dict[str, int] = {}
        for _entry in all_ok.values():
            _src = str(_entry.get("session_source") or "historical")
            by_source[_src] = by_source.get(_src, 0) + 1
        summary = {
            "as_of": run_as_of,
            "ok": ok,
            "failed": failed,
            "skipped": skipped,
            "total": len(symbols),
            "by_source": by_source,
        }
        if skipped_details:
            summary["skipped_symbols"] = skipped_symbols
        if skip_reasons:
            summary["skip_reasons"] = skip_reasons
        if failed_details:
            summary["failed_symbols"] = failed_symbols
        if failure_reasons:
            summary["failure_reasons"] = failure_reasons
        if details_truncated:
            summary["truncated"] = True
        if args.levels_output:
            summary["levels_ok"] = len(all_levels)
            summary["levels_failed"] = levels_failed
        write_run_summary(args.summary_json, summary)

    elapsed = time.monotonic() - t0
    reporter.finish(ok, skipped, failed)
    append_github_summary(
        len(symbols),
        len(symbols),
        ok,
        skipped,
        failed,
        elapsed,
        skipped_symbols=skipped_symbols,
        failed_symbols=failed_symbols,
        skip_reasons=skip_reasons,
        failure_reasons=failure_reasons,
        truncated=details_truncated,
    )
    if JOB_STATUS_ENABLED:
        finish_job(
            ok=ok,
            failed=failed,
            skipped=skipped,
            total=len(symbols),
            elapsed_sec=elapsed,
        )
    if compute_only:
        print(
            f"\nDone in {elapsed:.1f}s — ok={ok} skipped={skipped} failed={failed} "
            f"(compute-only, {len(all_ok)} ranges written)"
        )
    else:
        print(
            f"\nDone in {elapsed:.1f}s — ok={ok} skipped={skipped} failed={failed} "
            f"(db +{total_added} ~{total_updated} changed)"
        )


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        if JOB_STATUS_ENABLED:
            fail_job(str(exc))
        raise