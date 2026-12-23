"""
Live price streaming via SSE (Server-Sent Events).

Connects to Upstox MarketDataStreamerV3 WebSocket and streams live
LTP updates for open positions to the frontend.
"""

import sys
import json
import asyncio
import logging
import threading
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from fastapi import APIRouter, HTTPException, Depends
from fastapi.responses import StreamingResponse

from api.auth import get_current_user
from db.models import User

router = APIRouter(prefix="/api/paper/live", tags=["Paper Trading Live"])

logger = logging.getLogger(__name__)

_DEFAULT_STREAM_ERROR = "Live price stream error. Retry shortly."


def _human_message(value, fallback: str = _DEFAULT_STREAM_ERROR) -> str:
    """Short human sentence for an SSE error event.

    ``value`` may be an ``HTTPException.detail`` (dict or string) or any other
    detail. Dicts are mined for their message/detail/code; anything that would
    render as a Python repr is replaced by ``fallback`` so the event never
    carries ``{'code': ...}``.
    """
    if isinstance(value, dict):
        for key in ("message", "detail", "code"):
            candidate = value.get(key)
            if isinstance(candidate, str) and candidate.strip():
                value = candidate
                break
        else:
            return fallback
    text = str(value).strip() if value is not None else ""
    if not text or text.startswith(("{", "[")):
        return fallback
    return text


def _error_event(code: str, message: str) -> dict:
    return {"type": "error", "code": code, "message": message}


def _load_nse_instruments_by_symbol(inst_file: Path) -> dict[str, str]:
    """Return trading_symbol -> instrument_key map from the shared master."""
    from utils import instrument_master

    return instrument_master.symbol_to_instrument_key(inst_file)


def _build_price_event(instrument_key, sym, ltpc, current_ts=""):
    """Build one price tick; prev_close/day_change only when payload carries cp.

    Upstox ltpc carries ``cp`` (previous close) when present. Without it the
    fields are omitted entirely — never fabricated from another source.
    """
    if not isinstance(ltpc, dict):
        return None
    ltp_raw = ltpc.get("ltp")
    if ltp_raw is None:
        return None
    try:
        ltp = float(ltp_raw)
    except (TypeError, ValueError):
        return None
    event = {
        "type": "price",
        "instrument_key": instrument_key,
        "symbol": sym,
        "ltp": ltp,
        "ltq": ltpc.get("ltq"),
        "ts": ltpc.get("ltt", current_ts),
    }
    prev_close = None
    for _key in ("cp", "prev_close", "previous_close"):
        _val = ltpc.get(_key)
        if _val is not None:
            try:
                prev_close = float(_val)
            except (TypeError, ValueError):
                prev_close = None
            if prev_close is not None and prev_close > 0:
                break
            prev_close = None
    if prev_close is not None and prev_close > 0:
        event["prev_close"] = prev_close
        event["day_change_pct"] = (ltp - prev_close) / prev_close * 100
    return event


def _get_upstox_token() -> str:
    """Resolve the single credential for the read-only LTP WebSocket feed.

    Raises ``HTTPException(503)`` when ``UPSTOX_ANALYTICS_TOKEN`` is unset; the
    SSE generator turns that into an explicit error event instead of an empty
    feed.
    """
    from api.upstox_token import get_upstox_token

    return get_upstox_token()


def _get_instrument_keys(user_id: int) -> tuple[list[str], dict[str, str]]:
    """Get instrument keys and a symbol→key mapping for open positions."""
    trading_symbols: set[str] = set()

    try:
        from db.database import SessionLocal
        from db.models import Position

        db = SessionLocal()
        try:
            # Only the symbol is consumed; a full-row read would pull every
            # position column on each SSE connect for no benefit.
            rows = (
                db.query(Position.symbol)
                .filter(Position.user_id == user_id)
                .all()
            )
            for row in rows:
                symbol = getattr(row, "symbol", None)
                if symbol:
                    trading_symbols.add(symbol)
        finally:
            db.close()
    except Exception:
        pass

    if not trading_symbols:
        try:
            from trading.paper_trader import get_paper_trader
            trader = get_paper_trader(user_id)
            for pos in trader.get_positions():
                sym = pos.get("symbol")
                if sym:
                    trading_symbols.add(sym)
        except Exception:
            pass

    sym_to_key: dict[str, str] = {}
    if trading_symbols:
        try:
            from db.database import SessionLocal
            from sqlalchemy import text as sa_text
            db = SessionLocal()
            try:
                # Param query to avoid SQL injection via symbol like "A'B"
                trading_list = list(trading_symbols)
                placeholders = ",".join(f":sym_{i}" for i in range(len(trading_list)))
                params = {f"sym_{i}": s for i, s in enumerate(trading_list)}
                rows = db.execute(
                    sa_text(f"SELECT trading_symbol, instrument_key FROM instruments WHERE trading_symbol IN ({placeholders})"),
                    params,
                ).fetchall()
                for sym, key in rows:
                    sym_to_key[sym] = key
            finally:
                db.close()
        except Exception:
            pass

        unresolved = [s for s in trading_symbols if s not in sym_to_key]
        if unresolved:
            try:
                import config as app_config
                base_dir = Path(app_config.BASE_DIR)
                inst_file = base_dir.parent / "upstox_trader" / "config_and_utils" / "nse_instruments.json"
                if inst_file.exists():
                    by_symbol = _load_nse_instruments_by_symbol(inst_file)
                    for sym in unresolved:
                        if sym in by_symbol:
                            sym_to_key[sym] = by_symbol[sym]
            except Exception:
                pass

    instrument_keys = [v for v in sym_to_key.values() if v]
    return instrument_keys, sym_to_key


# --- Shared upstream fan-out -------------------------------------------------
# One Upstox WebSocket per distinct instrument-key set, fanned out to every SSE
# subscriber that needs it. Each subscriber gets its own small bounded mailbox;
# a slow client loses its OLDEST queued tick instead of growing without bound.


def _make_streamer(token: str):
    """Build the Upstox V3 streamer (lazy import; tests replace this factory)."""
    import upstox_client
    from upstox_client import MarketDataStreamerV3

    cfg = upstox_client.Configuration()
    cfg.access_token = token
    client = upstox_client.ApiClient(cfg)
    return MarketDataStreamerV3(client, [], mode="ltpc")


class _Subscriber:
    """One SSE client's bounded mailbox, fed from the upstream thread."""

    def __init__(self, loop: asyncio.AbstractEventLoop, maxsize: int):
        self.loop = loop
        self.queue: asyncio.Queue = asyncio.Queue(maxsize=maxsize)
        self.dropped = 0
        self.closed = False

    def _deliver(self, event: dict) -> None:
        if self.closed:
            return
        if self.queue.full():
            try:
                self.queue.get_nowait()  # drop-oldest: a slow client gets fresh data
            except asyncio.QueueEmpty:
                pass
            self.dropped += 1
        try:
            self.queue.put_nowait(event)
        except asyncio.QueueFull:
            pass

    def offer(self, event: dict) -> None:
        """Hand an event from the Upstox thread to this subscriber's loop."""
        if self.closed:
            return
        try:
            self.loop.call_soon_threadsafe(self._deliver, event)
        except RuntimeError:  # loop already closed
            self.closed = True

    def close(self) -> None:
        self.closed = True


class _Feed:
    """One upstream streamer thread shared by subscribers with the same keys."""

    def __init__(self, keys: tuple[str, ...], token: str, key_to_sym: dict[str, str]):
        self.keys = keys
        self.token = token
        self.key_to_sym = key_to_sym
        self.subscribers: dict[int, _Subscriber] = {}
        # Guards ``subscribers``: SSE connect/disconnect threads mutate it while
        # the Upstox callback thread iterates it in broadcast().
        self._subscribers_lock = threading.Lock()
        # Guards start(): concurrent first subscribers must not start two threads.
        self._start_lock = threading.Lock()
        self._started = False
        self.closed = threading.Event()
        self.thread = threading.Thread(
            target=self._run, name="paper-live-feed", daemon=True
        )

    def start(self) -> None:
        with self._start_lock:
            if self._started or self.closed.is_set():
                return
            self._started = True
            self.thread.start()

    def stop(self) -> None:
        self.closed.set()

    def is_dead(self) -> bool:
        """True once this feed can no longer deliver to anyone."""
        if self.closed.is_set():
            return True
        with self._start_lock:
            return self._started and not self.thread.is_alive()

    def add_subscriber(self, subscriber: _Subscriber) -> bool:
        """Attach ``subscriber``; False when the feed is already dead."""
        with self._subscribers_lock:
            if self.closed.is_set():
                return False
            self.subscribers[id(subscriber)] = subscriber
            return True

    def remove_subscriber(self, subscriber: _Subscriber) -> bool:
        """Detach ``subscriber``; True when no subscriber is left."""
        with self._subscribers_lock:
            self.subscribers.pop(id(subscriber), None)
            return not self.subscribers

    def subscriber_count(self) -> int:
        with self._subscribers_lock:
            return len(self.subscribers)

    def broadcast(self, event: dict) -> None:
        # Snapshot under the lock, then hand out: subscribe/unsubscribe run on
        # other threads and must never mutate the dict mid-delivery.
        with self._subscribers_lock:
            subscribers = tuple(self.subscribers.values())
        for subscriber in subscribers:
            subscriber.offer(event)

    def _run(self) -> None:
        streamer_instance = None
        try:
            streamer = _make_streamer(self.token)
            streamer_instance = streamer

            def on_message(data):
                if self.closed.is_set():
                    return
                feeds = data.get("feeds", {}) if isinstance(data, dict) else {}
                current_ts = data.get("currentTs", "")
                for instrument_key, feed in feeds.items():
                    if not isinstance(feed, dict):
                        continue
                    ltpc = feed.get("ltpc", {})
                    if ltpc.get("ltp") is not None:
                        sym = self.key_to_sym.get(instrument_key) or (
                            instrument_key.split("|")[-1]
                            if "|" in instrument_key
                            else instrument_key
                        )
                        _ltpc_src = ltpc
                        if (
                            _ltpc_src.get("cp") is None
                            and _ltpc_src.get("prev_close") is None
                            and _ltpc_src.get("previous_close") is None
                        ):
                            for _k in ("cp", "prev_close", "previous_close"):
                                if isinstance(feed, dict) and feed.get(_k) is not None:
                                    _ltpc_src = {**ltpc, _k: feed.get(_k)}
                                    break
                        event = _build_price_event(
                            instrument_key, sym, _ltpc_src, current_ts,
                        )
                        if event is not None:
                            self.broadcast(event)

            def on_error(err):
                if self.closed.is_set():
                    return
                # Raw upstream exception text stays in the server log.
                logger.warning("Upstox live price feed error: %r", err)
                self.broadcast(_error_event(
                    "upstox_stream_error",
                    "Live price feed error. Retry shortly.",
                ))

            def on_open():
                streamer.subscribe(list(self.keys), "ltpc")

            streamer.on("message", on_message)
            streamer.on("error", on_error)
            streamer.on("open", on_open)
            streamer.connect()

            while not self.closed.is_set():
                self.closed.wait(timeout=1)
        except Exception:
            # Full traceback (raw exception) goes to the server log only.
            logger.exception("live price streamer failed")
            if not self.closed.is_set():
                self.broadcast(_error_event(
                    "live_stream_failed",
                    "Live price stream unavailable. Retry shortly.",
                ))
        finally:
            if streamer_instance:
                try:
                    streamer_instance.disconnect()
                except Exception:
                    pass
            # Mark the feed dead so the next subscribe replaces it instead of
            # reusing a handle whose thread has exited.
            self.closed.set()


class _Subscription:
    """Handle returned by the hub; pass it back to unsubscribe."""

    def __init__(self, feed: _Feed, subscriber: _Subscriber):
        self.feed = feed
        self.subscriber = subscriber


class _LiveFeedHub:
    """Reference-counted registry of shared upstream feeds."""

    def __init__(self):
        self._lock = threading.Lock()
        self._feeds: dict[tuple[str, ...], _Feed] = {}

    def subscribe(
        self,
        instrument_keys: list[str],
        sym_to_key: dict[str, str],
        token: str,
        loop: asyncio.AbstractEventLoop,
        maxsize: int = 256,
    ) -> _Subscription:
        keys = tuple(sorted(set(instrument_keys)))
        key_to_sym = {v: k for k, v in sym_to_key.items()}
        while True:
            stale = None
            with self._lock:
                feed = self._feeds.get(keys)
                if feed is not None and feed.is_dead():
                    # The upstream thread exited; a later subscriber must get
                    # a live feed, never this dead handle.
                    self._feeds.pop(keys, None)
                    stale = feed
                    feed = None
                if feed is None:
                    feed = _Feed(keys, token, key_to_sym)
                    self._feeds[keys] = feed
                subscriber = _Subscriber(loop, maxsize)
                added = feed.add_subscriber(subscriber)
                if not added:
                    # Lost a race with the feed closing: replace and retry.
                    if self._feeds.get(keys) is feed:
                        self._feeds.pop(keys, None)
                    stale = feed
            if stale is not None:
                # Never start/stop a thread while holding the hub lock.
                stale.stop()
            if added:
                break
        # start() is idempotent and runs outside the hub lock.
        feed.start()
        return _Subscription(feed, subscriber)

    def unsubscribe(self, subscription: _Subscription) -> None:
        subscription.subscriber.close()
        feed = subscription.feed
        with self._lock:
            empty = feed.remove_subscriber(subscription.subscriber)
            if empty and self._feeds.get(feed.keys) is feed:
                del self._feeds[feed.keys]
            else:
                empty = False
        if empty:
            feed.stop()

    def subscriber_count(self, instrument_keys: list[str]) -> int:
        keys = tuple(sorted(set(instrument_keys)))
        with self._lock:
            feed = self._feeds.get(keys)
            return feed.subscriber_count() if feed else 0


_hub = _LiveFeedHub()


@router.get("/stream")
async def live_price_stream(user: User = Depends(get_current_user)):
    """
    SSE endpoint that streams live LTP updates for all open positions.
    Uses Upstox MarketDataStreamerV3 (WebSocket V3, mode=ltpc).
    """
    async def event_generator():
        loop = asyncio.get_running_loop()

        # Resolving inside the stream keeps the failure observable: a missing
        # credential yields one explicit error event and closes. There is no
        # fallback token and no silent empty feed.
        try:
            token = _get_upstox_token()
        except HTTPException as exc:
            detail = exc.detail
            raw_code = detail.get("code") if isinstance(detail, dict) else None
            if (
                isinstance(raw_code, str)
                and raw_code.strip()
                and not raw_code.strip().startswith(("{", "["))
            ):
                code = raw_code.strip()
            else:
                code = (
                    "upstox_credential_missing"
                    if exc.status_code == 503
                    else "live_stream_unavailable"
                )
            message = _human_message(
                detail, "Upstox credential not configured. Set UPSTOX_ANALYTICS_TOKEN in the environment."
            )
            yield (
                "event: error\ndata: "
                f"{json.dumps(_error_event(code, message))}\n\n"
            )
            return

        # Resolve positions/instrument keys off the event loop: this opens two
        # SQLite sessions (and may parse the instruments JSON on first use), so
        # doing it inline would stall every other API request during connect.
        instrument_keys, sym_to_key = await asyncio.to_thread(
            _get_instrument_keys, user.id
        )
        if not instrument_keys:
            yield (
                "event: nosymbols\ndata: "
                f"{json.dumps({'message': 'No open positions'})}\n\n"
            )
            return

        # Upstox V3 max 5000 instrument keys per connection (ltpc mode)
        if len(instrument_keys) > 5000:
            instrument_keys = instrument_keys[:5000]

        subscription = _hub.subscribe(instrument_keys, sym_to_key, token, loop)

        try:
            yield "event: connected\ndata: {}\n\n"
            while True:
                try:
                    event = await asyncio.wait_for(
                        subscription.subscriber.queue.get(), timeout=30
                    )
                except asyncio.TimeoutError:
                    yield "event: heartbeat\ndata: {}\n\n"
                    continue

                if event.get("type") == "error":
                    yield f"event: error\ndata: {json.dumps(event)}\n\n"
                    break

                if event.get("type") == "price":
                    yield f"event: price\ndata: {json.dumps(event)}\n\n"
        finally:
            _hub.unsubscribe(subscription)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
