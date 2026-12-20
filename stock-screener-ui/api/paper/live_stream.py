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


# Cache for nse_instruments.json: avoids re-reading/parsing the 43MB file on
# every SSE connection when unresolved symbols exist. Keyed by (path, mtime_ns, size).
_NSE_INSTRUMENTS_CACHE: dict = {
    "path": None,
    "mtime_ns": None,
    "size": None,
    "by_symbol": None,
}


def _load_nse_instruments_by_symbol(inst_file: Path) -> dict[str, str]:
    """Return trading_symbol -> instrument_key map, cached by file mtime/size."""
    try:
        st = inst_file.stat()
    except Exception:
        st = None

    path_str = str(inst_file)
    if (
        st is not None
        and _NSE_INSTRUMENTS_CACHE["path"] == path_str
        and _NSE_INSTRUMENTS_CACHE["mtime_ns"] == st.st_mtime_ns
        and _NSE_INSTRUMENTS_CACHE["size"] == st.st_size
        and isinstance(_NSE_INSTRUMENTS_CACHE["by_symbol"], dict)
    ):
        return _NSE_INSTRUMENTS_CACHE["by_symbol"]

    with open(inst_file) as f:
        all_inst = json.load(f)

    by_symbol: dict[str, str] = {}
    for item in all_inst:
        sym = item.get("trading_symbol")
        if not sym:
            continue
        if "instrument_key" in item:
            by_symbol[sym] = item["instrument_key"]

    if st is not None:
        _NSE_INSTRUMENTS_CACHE["path"] = path_str
        _NSE_INSTRUMENTS_CACHE["mtime_ns"] = st.st_mtime_ns
        _NSE_INSTRUMENTS_CACHE["size"] = st.st_size
        _NSE_INSTRUMENTS_CACHE["by_symbol"] = by_symbol
    return by_symbol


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


@router.get("/stream")
async def live_price_stream(user: User = Depends(get_current_user)):
    """
    SSE endpoint that streams live LTP updates for all open positions.
    Uses Upstox MarketDataStreamerV3 (WebSocket V3, mode=ltpc).
    """
    import queue as thr_queue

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

        instrument_keys, sym_to_key = _get_instrument_keys(user.id)
        if not instrument_keys:
            yield (
                "event: nosymbols\ndata: "
                f"{json.dumps({'message': 'No open positions'})}\n\n"
            )
            return

        # Upstox V3 max 5000 instrument keys per connection (ltpc mode)
        if len(instrument_keys) > 5000:
            instrument_keys = instrument_keys[:5000]

        key_to_sym = {v: k for k, v in sym_to_key.items()}
        # maxsize 10000 to bound memory; overflow is dropped gracefully via Full exception
        q: thr_queue.Queue = thr_queue.Queue(maxsize=10000)
        closed = threading.Event()

        def _run_streamer():
            streamer_instance = None
            try:
                import upstox_client
                from upstox_client import MarketDataStreamerV3

                cfg = upstox_client.Configuration()
                cfg.access_token = token
                client = upstox_client.ApiClient(cfg)

                streamer = MarketDataStreamerV3(client, [], mode="ltpc")
                streamer_instance = streamer

                def on_message(data):
                    if closed.is_set():
                        return
                    feeds = data.get("feeds", {}) if isinstance(data, dict) else {}
                    current_ts = data.get("currentTs", "")
                    for instrument_key, feed in feeds.items():
                        if not isinstance(feed, dict):
                            continue
                        ltpc = feed.get("ltpc", {})
                        if ltpc.get("ltp") is not None:
                            sym = key_to_sym.get(instrument_key) or (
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
                            if event is None:
                                continue
                            try:
                                q.put_nowait(event)
                            except thr_queue.Full:
                                pass

                def on_error(err):
                    if closed.is_set():
                        return
                    # Raw upstream exception text stays in the server log.
                    logger.warning("Upstox live price feed error: %r", err)
                    try:
                        q.put_nowait(_error_event(
                            "upstox_stream_error",
                            "Live price feed error. Retry shortly.",
                        ))
                    except thr_queue.Full:
                        pass

                def on_open():
                    streamer.subscribe(instrument_keys, "ltpc")

                streamer.on("message", on_message)
                streamer.on("error", on_error)
                streamer.on("open", on_open)
                streamer.connect()

                while not closed.is_set():
                    closed.wait(timeout=1)

            except Exception:
                # Full traceback (raw exception) goes to the server log only.
                logger.exception("live price streamer failed")
                if not closed.is_set():
                    try:
                        q.put_nowait(_error_event(
                            "live_stream_failed",
                            "Live price stream unavailable. Retry shortly.",
                        ))
                    except thr_queue.Full:
                        pass
            finally:
                if streamer_instance:
                    try:
                        streamer_instance.disconnect()
                    except Exception:
                        pass

        thread = threading.Thread(target=_run_streamer, daemon=True)
        thread.start()

        try:
            yield "event: connected\ndata: {}\n\n"
            while True:
                try:
                    event = await loop.run_in_executor(
                        None, lambda: q.get(timeout=30)
                    )
                except thr_queue.Empty:
                    yield "event: heartbeat\ndata: {}\n\n"
                    continue

                if event.get("type") == "error":
                    yield f"event: error\ndata: {json.dumps(event)}\n\n"
                    break

                if event.get("type") == "price":
                    yield f"event: price\ndata: {json.dumps(event)}\n\n"
        finally:
            closed.set()

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
