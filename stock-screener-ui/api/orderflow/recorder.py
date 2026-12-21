"""Live order-flow recorder backed by the shared broker hub.

The recorder is deliberately explicit about its feed:

* ``fyers`` is the only wired feed. Its data socket is a single process-wide
  connection already shared by the chart tick stream, and the adapter is
  switched to subscribe quotes *and* depth (prints need the quote packet).
* Upstox's hub adapter is normalize-only today (the report feed opens its own
  ``MarketDataStreamerV3``), and the standard plan's two connections are often
  already in use, so it is rejected with a clear reason rather than silently
  opening a socket that would be refused upstream.

Nothing here fabricates ticks: when the market is closed the session is empty
and the UI says so.
"""

from __future__ import annotations

import asyncio
import calendar
import logging
import threading
from datetime import date as date_cls
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Optional

import config
from api.orderflow import store
from api.orderflow.aggregate import DEFAULT_TICK, SessionAggregator

logger = logging.getLogger("orderflow")

MONTHS = ("JAN", "FEB", "MAR", "APR", "MAY", "JUN",
          "JUL", "AUG", "SEP", "OCT", "NOV", "DEC")

#: Underlyings with a monthly NSE future in the same symbol format.
UNDERLYINGS = ("NIFTY", "BANKNIFTY", "FINNIFTY")

SubscribeFn = Callable[[str, str, str, Callable, Callable], Any]


class RecorderUnavailable(RuntimeError):
    """Start failed for a reason the UI can show verbatim."""

    def __init__(self, message: str, code: str = "orderflow_unavailable") -> None:
        super().__init__(message)
        self.code = code


def _last_thursday(year: int, month: int) -> date_cls:
    day = calendar.monthrange(year, month)[1]
    out = date_cls(year, month, day)
    while out.weekday() != 3:  # Thursday
        out -= timedelta(days=1)
    return out


def near_month_future(underlying: str, today: Optional[date_cls] = None) -> tuple[str, str]:
    """``NIFTY`` on 2026-12-03 → ``("NIFTY26DECFUT", "2026-12-31")``.

    NSE monthly F&O expires on the last Thursday. On the day after expiry the
    near month rolls; using the calendar instead of a vendor call keeps the
    recorder startable even when the instruments JSON is cold.
    """
    today = today or datetime.now(config.IST).date()
    year, month = today.year, today.month
    expiry = _last_thursday(year, month)
    if today > expiry:
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)
        expiry = _last_thursday(year, month)
    symbol = f"{(underlying or 'NIFTY').upper()}{year % 100:02d}{MONTHS[month - 1]}FUT"
    return symbol, expiry.isoformat()


def _default_subscribe(feed: str, token: str, broker_symbol: str, on_tick, on_error):
    from api.broker_hub import get_hub

    # The hub keys listeners by the *app* symbol and strips ``NSE:`` before
    # dispatch, so the app key must be the bare trading symbol. Passing the
    # qualified wire symbol as both keys silently dropped every tick.
    trading_symbol = broker_symbol.split(":")[-1]
    return get_hub().subscribe_as(
        feed, token, trading_symbol, broker_symbol, on_tick, on_error
    )


class OrderFlowRecorder:
    """One contract, one broker connection, one session file."""

    def __init__(
        self,
        *,
        symbol: str = "NIFTY-FUT",
        underlying: str = "NIFTY",
        feed: str = "fyers",
        tick: float = DEFAULT_TICK,
        subscribe: Optional[SubscribeFn] = None,
        now: Optional[Callable[[], datetime]] = None,
        data_root: Optional[Path] = None,
        write: bool = True,
    ) -> None:
        self.symbol = symbol
        self.underlying = underlying.upper()
        self.feed = feed.lower()
        self.tick = tick
        self._subscribe_fn = subscribe or _default_subscribe
        self._now = now or (lambda: datetime.now(config.IST))
        self._root = data_root
        self._write = write

        self._lock = threading.RLock()
        self._sub: Any = None
        self._handle = None
        self._agg: Optional[SessionAggregator] = None
        self._running = False
        self._started_at: Optional[str] = None
        self._last_tick: Optional[str] = None
        self._ticks = 0
        self._records = 0
        self._last_error: Optional[str] = None
        self._date: Optional[str] = None
        self._contract: Optional[str] = None
        self._broker_symbol: Optional[str] = None
        self._expiry: Optional[str] = None
        self._file: Optional[str] = None

    # -- lifecycle ----------------------------------------------------------
    def start(
        self,
        *,
        underlying: Optional[str] = None,
        feed: Optional[str] = None,
        contract: Optional[str] = None,
    ) -> dict[str, Any]:
        with self._lock:
            if self._running:
                if (underlying or self.underlying) != self.underlying:
                    raise RecorderUnavailable(
                        f"Already recording {self.underlying}; stop it first.",
                        code="orderflow_busy",
                    )
                return self.status()

            self.underlying = (underlying or self.underlying).upper()
            self.feed = (feed or self.feed).lower()
            if self.feed not in ("fyers", "upstox"):
                raise RecorderUnavailable(
                    f"{self.feed} is not a supported order-flow feed. Use fyers or upstox.",
                    code="orderflow_feed_unsupported",
                )

            now = self._now().astimezone(config.IST)
            self._date = now.date().isoformat()
            tick = DEFAULT_TICK
            has_order_counts = self.feed == "fyers"

            if contract:
                broker_symbol = contract
                trading_symbol = contract.split("|")[-1] if "|" in contract else contract.split(":")[-1]
                self._expiry = None
                if self.feed == "fyers" and ":" not in broker_symbol:
                    broker_symbol = f"NSE:{broker_symbol}"
                elif self.feed == "upstox" and "|" not in broker_symbol:
                    token, reason = _resolve_upstox_token()
                    key, trading_symbol, self._expiry, tick, reason = _resolve_upstox_contract(
                        self.underlying, token or "", now.date()
                    )
                    if not key:
                        raise RecorderUnavailable(
                            reason or "No Upstox contract matched the requested symbol.",
                            code="orderflow_no_contract",
                        )
                    broker_symbol = key
            elif self.feed == "fyers":
                token, reason = _resolve_fyers_token()
                if not token:
                    raise RecorderUnavailable(
                        reason or "Fyers is not connected. Reconnect it in Settings → Brokers.",
                        code="orderflow_no_token",
                    )
                trading_symbol, self._expiry = near_month_future(self.underlying, now.date())
                broker_symbol = f"NSE:{trading_symbol}"
            else:
                token, reason = _resolve_upstox_token()
                if not token:
                    raise RecorderUnavailable(
                        reason or "Upstox analytics token is not configured.",
                        code="orderflow_no_token",
                    )
                key, trading_symbol, self._expiry, tick, reason = _resolve_upstox_contract(
                    self.underlying, token, now.date()
                )
                if not key:
                    raise RecorderUnavailable(
                        reason or f"No Upstox NSE_FO contract for {self.underlying}.",
                        code="orderflow_no_contract",
                    )
                broker_symbol = key

            self._contract = trading_symbol
            self._broker_symbol = broker_symbol
            self.symbol = f"{self.underlying}-FUT"

            self._agg = SessionAggregator(
                symbol=self.symbol,
                contract=trading_symbol,
                tick=tick,
                depth_levels=5,
                feed=self.feed,
                has_order_counts=has_order_counts,
            )
            restored = 0
            if self._write:
                path = store.session_path(self._date, self.symbol, self._root)
                path.parent.mkdir(parents=True, exist_ok=True)
                # Restarting the API (or the page after a backend restart) must
                # not erase the morning. The file is the session of record:
                # rebuild the in-memory aggregates from it, then append.
                existing = store.read_records(path)
                restored = len(existing)
                if existing:
                    self._agg = SessionAggregator.from_records(
                        existing,
                        symbol=self.symbol,
                        contract=trading_symbol,
                        tick=tick,
                        depth_levels=5,
                        feed=self.feed,
                        has_order_counts=has_order_counts,
                    )
                self._handle = path.open("a", encoding="utf-8")
                self._file = str(path)
                store.write_meta(
                    self._date,
                    self.symbol,
                    {
                        "symbol": self.symbol,
                        "contract": trading_symbol,
                        "broker_symbol": broker_symbol,
                        "feed": self.feed,
                        "expiry": self._expiry,
                        "started_at": now.isoformat(),
                        "capabilities": self._capabilities(),
                    },
                    self._root,
                )

            try:
                self._sub = self._subscribe_fn(
                    self.feed, token, broker_symbol, self._on_tick, self._on_error
                )
            except BaseException:
                self._close_file()
                self._agg = None
                raise
            self._running = True
            self._started_at = now.isoformat()
            self._last_error = None
            self._ticks = 0
            self._records = restored
            logger.info("order flow recorder started: %s %s", self.symbol, broker_symbol)
            return self.status()

    def stop(self) -> dict[str, Any]:
        with self._lock:
            sub, self._sub = self._sub, None
            if sub is not None:
                try:
                    sub.release()
                except Exception:  # noqa: BLE001 - teardown is best effort
                    pass
            self._close_file()
            self._running = False
            logger.info("order flow recorder stopped: %s", self.symbol)
            return self.status()

    def _close_file(self) -> None:
        handle, self._handle = self._handle, None
        if handle is not None:
            try:
                handle.close()
            except OSError:
                pass

    # -- feed callbacks (SDK thread) ---------------------------------------
    def _on_tick(self, _app_symbol: str, tick: dict[str, Any]) -> None:
        if not isinstance(tick, dict):
            return
        try:
            t_iso = self._now().astimezone(config.IST).isoformat(timespec="seconds")
            with self._lock:
                if not self._running or self._agg is None:
                    return
                events = self._agg.ingest(tick, t_iso)
                if self._handle is not None and events:
                    self._records += store.append_events(self._handle, events)
                self._ticks += 1
                self._last_tick = t_iso
                # A reconnect that is delivering ticks is no longer an error;
                # leaving the old banner up made a live feed look broken.
                self._last_error = None
        except Exception as exc:  # noqa: BLE001 - a feed callback must never kill the socket
            with self._lock:
                self._last_error = f"{type(exc).__name__}: {exc}"
            logger.exception("order flow ingest failed")

    def _on_error(self, error: object) -> None:
        with self._lock:
            self._last_error = str(error or "broker feed error")[:300]

    # -- read ---------------------------------------------------------------
    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "running": self._running,
                "symbol": self.symbol,
                "underlying": self.underlying,
                "contract": self._contract,
                "broker_symbol": self._broker_symbol,
                "expiry": self._expiry,
                "feed": self.feed,
                "date": self._date,
                "started_at": self._started_at,
                "last_tick": self._last_tick,
                "ticks": self._ticks,
                "records": self._records,
                "last_error": self._last_error,
                "file": self._file,
                "market_open": _market_open(),
                "capabilities": self._capabilities(),
            }

    def payload(
        self,
        *,
        include_series: bool = False,
        max_minutes: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        with self._lock:
            if self._agg is None:
                return None
            return self._agg.payload(
                live=self._running,
                market_open=_market_open(),
                include_series=include_series,
                max_minutes=max_minutes,
            )

    def _capabilities(self) -> dict[str, Any]:
        return {
            "depth_levels": 5,
            "has_order_counts": self.feed == "fyers",
            "prints": True,
            "side_inferred": True,
            "feed": self.feed,
        }


# -- session cache ----------------------------------------------------------
_SESSION_CACHE: dict[tuple[Any, ...], dict[str, Any]] = {}
_SESSION_CACHE_LOCK = threading.Lock()
_SESSION_CACHE_MAX = 16


def _session_cache_key(
    path: Path,
    include_series: bool,
    max_minutes: Optional[int],
) -> Optional[tuple[Any, ...]]:
    try:
        st = path.stat()
    except OSError:
        return None
    return (str(path), st.st_mtime_ns, st.st_size, bool(include_series), max_minutes)


# -- session replay ---------------------------------------------------------
def load_session(
    date_str: str,
    symbol: str = "NIFTY-FUT",
    *,
    data_root: Optional[Path] = None,
    include_series: bool = True,
    max_minutes: Optional[int] = None,
) -> Optional[dict[str, Any]]:
    """Rebuild a finished session from its JSONL file (None when absent)."""
    path = store.session_path(date_str, symbol, data_root)
    key = _session_cache_key(path, include_series, max_minutes)
    if key is not None:
        with _SESSION_CACHE_LOCK:
            cached = _SESSION_CACHE.get(key)
        if cached is not None:
            return {**cached}
    records = store.read_records(path)
    if not records:
        return None
    meta = store.read_meta(date_str, symbol, data_root)
    agg = SessionAggregator.from_records(
        records,
        symbol=meta.get("symbol", symbol),
        contract=meta.get("contract", symbol),
        tick=DEFAULT_TICK,
        depth_levels=int((meta.get("capabilities") or {}).get("depth_levels") or 5),
        feed=meta.get("feed", "fyers"),
        has_order_counts=bool((meta.get("capabilities") or {}).get("has_order_counts", True)),
    )
    payload = agg.payload(
        live=False,
        market_open=_market_open(),
        include_series=include_series,
        max_minutes=max_minutes,
    )
    payload["meta"] = meta
    if key is not None:
        with _SESSION_CACHE_LOCK:
            if len(_SESSION_CACHE) >= _SESSION_CACHE_MAX:
                try:
                    _SESSION_CACHE.pop(next(iter(_SESSION_CACHE)))
                except StopIteration:
                    pass
            _SESSION_CACHE[key] = {**payload}
    return payload

def list_sessions(data_root: Optional[Path] = None) -> list[dict[str, Any]]:
    root = data_root or store.ROOT
    if not root.exists():
        return []
    out: list[dict[str, Any]] = []
    for day_dir in sorted((p for p in root.iterdir() if p.is_dir()), reverse=True):
        for path in sorted(day_dir.glob("*.jsonl")):
            meta = store.read_meta(day_dir.name, path.stem, data_root)
            out.append({
                "date": day_dir.name,
                "symbol": path.stem,
                "contract": meta.get("contract"),
                "bytes": path.stat().st_size,
                "started_at": meta.get("started_at"),
            })
    return out[:60]


# -- token / clock helpers --------------------------------------------------
def _run_token_coroutine(coro: Any) -> Any:
    """Drive the async broker-token resolver from synchronous recorder code.

    ``OrderFlowRecorder.start()`` runs in a worker thread (FastAPI's threadpool
    for the sync ``/api/orderflow/start`` route, or ``asyncio.to_thread`` from
    the auto-start task), so normally no event loop is running here and
    ``asyncio.run`` can own the coroutine end to end. If a loop *is* running in
    the caller's thread, running a second loop on a helper thread avoids both
    ``asyncio.run() cannot be called from a running event loop`` and the
    deadlock of blocking that loop with ``run_coroutine_threadsafe(...).result()``.
    """
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(coro)

    outcome: dict[str, Any] = {}

    def _runner() -> None:
        try:
            outcome["value"] = asyncio.run(coro)
        except BaseException as exc:  # noqa: BLE001 - re-raised on the caller
            outcome["error"] = exc

    worker = threading.Thread(target=_runner, name="orderflow-token", daemon=True)
    worker.start()
    worker.join()
    if "error" in outcome:
        raise outcome["error"]
    return outcome["value"]


def _resolve_fyers_token() -> tuple[Optional[str], Optional[str]]:
    try:
        from api.reports_api.fyers_ws import _resolve_token

        # ``_resolve_token`` is async (it awaits the token refresh); the token
        # itself is never logged, only the failure reason below.
        return _run_token_coroutine(_resolve_token())
    except Exception as exc:  # noqa: BLE001 - surfaced as an actionable start error
        return None, f"Could not read the Fyers session: {exc}"


def _resolve_upstox_token() -> tuple[Optional[str], Optional[str]]:
    try:
        from api.upstox_token import get_upstox_token

        return get_upstox_token(), None
    except Exception as exc:  # noqa: BLE001 - surfaced as an actionable start error
        return None, f"Upstox token unavailable: {exc}"


def _resolve_upstox_contract(
    underlying: str, token: str, today: date_cls
) -> tuple[Optional[str], Optional[str], Optional[str], float, Optional[str]]:
    """Resolve the near-month Upstox future: key, trading symbol, expiry, tick.

    The local instruments table is not the source of truth here — it is only
    refreshed by a separate job and still held May 2026 contracts while the
    live near-month was December 2026. Upstox also names futures
    ``"NIFTY FUT 29 DEC 26"`` (not Fyers' ``NIFTY26DECFUT``), so the symbol is
    taken from the broker's own search rather than reconstructed.
    """
    try:
        import httpx

        response = httpx.get(
            "https://api.upstox.com/v2/instruments/search",
            params={
                "query": underlying,
                "exchanges": "NSE",
                "segments": "FO",
                "instrument_types": "FUT",
                "records": 30,
            },
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
            timeout=12.0,
        )
        response.raise_for_status()
        payload = response.json()
        rows = payload.get("data") if isinstance(payload, dict) else payload
    except Exception as exc:  # noqa: BLE001
        return None, None, None, DEFAULT_TICK, f"Could not search Upstox contracts: {exc}"

    best: Optional[dict[str, Any]] = None
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        if str(row.get("name") or "").upper() != underlying.upper():
            continue
        if str(row.get("instrument_type") or "").upper() != "FUT":
            continue
        expiry = str(row.get("expiry") or "")[:10]
        try:
            date_cls.fromisoformat(expiry)
        except ValueError:
            continue
        if expiry < today.isoformat():
            continue
        if best is None or expiry < str(best.get("expiry") or "")[:10]:
            best = row
    if best is None:
        return (
            None, None, None, DEFAULT_TICK,
            f"No live Upstox future for {underlying} on/after {today.isoformat()}.",
        )
    key = str(best.get("instrument_key") or "")
    symbol = str(best.get("trading_symbol") or "")
    tick = float(best.get("tick_size") or DEFAULT_TICK)
    if not key:
        return None, None, None, tick, f"Upstox contract {symbol} has no instrument key."
    return key, symbol, str(best.get("expiry") or "")[:10], tick, None


def _market_open() -> bool:
    try:
        from trading.utils import is_market_open

        return bool(is_market_open())
    except Exception:  # noqa: BLE001 - status must never raise
        return False


_RECORDER: Optional[OrderFlowRecorder] = None
_RECORDER_LOCK = threading.Lock()


def get_recorder() -> OrderFlowRecorder:
    global _RECORDER
    if _RECORDER is None:
        with _RECORDER_LOCK:
            if _RECORDER is None:
                _RECORDER = OrderFlowRecorder()
    return _RECORDER


def reset_recorder(recorder: Optional[OrderFlowRecorder] = None) -> None:
    """Swap/clear the process singleton (tests and operator restart)."""
    global _RECORDER
    with _RECORDER_LOCK:
        if _RECORDER is not None and recorder is not _RECORDER:
            try:
                _RECORDER.stop()
            except Exception:  # noqa: BLE001
                pass
        _RECORDER = recorder
