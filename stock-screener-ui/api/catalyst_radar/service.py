"""Assembly for ``GET /api/catalysts/today``.

Two real sources, one derivation:

* the existing market snapshot (``api.market_screen.snapshot.build_snapshot``)
  supplies the selected sector's constituents, live move, relative volume and
  the 52-week position -- no second TradingView scan;
* Google News RSS supplies the headline.

Price/volume/breadth rows are allowed only as ``kind="positioning"`` and their
``reasons`` say the trigger is the sector move alone. A dead source becomes a
warning, never an exception: the endpoint always answers with whatever it can
verify.

America's index strip states its provenance instead of implying it: Upstox
global is preferred for SPX/NDX, Yahoo (yfinance) covers VIX and is the
fallback, and every row carries ``source`` / ``as_of`` / ``delayed: true``. A
delayed feed is never labelled live.
"""

from __future__ import annotations

import asyncio
import email.utils
import inspect
import logging
import math
import re
import threading
import time
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Optional
from urllib.parse import quote_plus

import requests

from api.market_screen.config import MAX_LIMIT

#: Resolved lazily (see _get_build_snapshot): importing snapshot at module
#: scope costs ~0.5 s at boot. Kept as a module global so tests can patch it.
build_snapshot = None


def _get_build_snapshot():
    """Return the snapshot builder, importing it on first use."""
    if build_snapshot is not None:
        return build_snapshot
    from api.market_screen.snapshot import build_snapshot as _build_snapshot

    return _build_snapshot
from api.tv import scan_frame
from config import IST

from .contract import (
    BREAKING_MAX_AGE_HOURS,
    BREADTH_CONFIRM_RATIO,
    DEFAULT_SECTOR,
    MARKET_LABEL,
    MARKET_SECTOR,
    MOVE_CONFIRM_PCT,
    VOLUME_CONFIRM_REL,
    CatalystCounts,
    CatalystRow,
    CatalystToday,
    Constituent,
    IndexQuote,
    MarketIndices,
    NamedIndexQuote,
    SectorBreadth,
    SectorOption,
    SectorRead,
)

logger = logging.getLogger("catalyst_radar.service")

#: The snapshot universe already excludes OTC/preferred noise and is the frame
#: the dashboard prewarms; the Auto members are filtered locally.
SNAPSHOT_UNIVERSE = "all_equity"
SNAPSHOT_LIMIT = MAX_LIMIT

GOOGLE_NEWS_RSS = (
    "https://news.google.com/rss/search?q={query}&hl=en-IN&gl=IN&ceid=IN:en"
)
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)
MARKET_QUERY = "NIFTY 50 when:1d"

NEWS_TIMEOUT = 8
NEWS_CACHE_TTL = 300.0
NEWS_FAILURE_TTL = 60.0
MAX_NEWS_REQUESTS = 3
MAX_SYMBOL_QUERIES = MAX_NEWS_REQUESTS - 1
MAX_NEWS_ROWS = 8
MAX_POSITIONING_ROWS = 3
MAX_ROWS = 12

INDEX_CACHE_TTL = 60.0
INDEX_FAILURE_TTL = 15.0

RESPONSE_CACHE_TTL = 30.0

WARN_MARKET = "market_source_unavailable"
WARN_INDEX = "index_source_unavailable"
WARN_INDEX_PARTIAL = "index_source_partial"
WARN_NEWS = "news_source_unavailable"
WARN_NEWS_PARTIAL = "news_source_partial"
WARN_NO_NEWS = "no_recent_news"

_INDEX_TICKERS = ("NSE:NIFTY", "BSE:SENSEX", "NSE:INDIAVIX")
#: `scan_frame` returns the display name, not the ticker we requested.
_INDEX_FIELDS = {
    "NIFTY": "nifty",
    "SENSEX": "sensex",
    "INDIAVIX": "vix",
}

#: America uses the same Google News shape with the US edition parameters.
GOOGLE_NEWS_RSS_US = (
    "https://news.google.com/rss/search?q={query}&hl=en-US&gl=US&ceid=US:en"
)


@dataclass(frozen=True)
class _MarketConfig:
    snapshot_universe: str
    tv_market: str
    index_tickers: tuple[str, ...]
    #: Exact upper-cased display-name -> payload key (india behaviour).
    index_name_fields: dict[str, str]
    #: (recognised name tokens, payload key) rules, tried after exact match.
    index_token_fields: tuple[tuple[tuple[str, ...], str], ...]
    market_query: str
    google_news_rss: str
    benchmark_key: str
    #: (payload key, NamedIndexQuote id, label) in display order.
    named_indices: tuple[tuple[str, str, str], ...]


_MARKET_CONFIGS: dict[str, _MarketConfig] = {
    "india": _MarketConfig(
        snapshot_universe=SNAPSHOT_UNIVERSE,
        tv_market="india",
        index_tickers=_INDEX_TICKERS,
        index_name_fields=dict(_INDEX_FIELDS),
        index_token_fields=(),
        market_query=MARKET_QUERY,
        google_news_rss=GOOGLE_NEWS_RSS,
        benchmark_key="nifty",
        named_indices=(
            ("nifty", "nifty", "NIFTY"),
            ("sensex", "sensex", "SENSEX"),
        ),
    ),
    "america": _MarketConfig(
        snapshot_universe="us",
        tv_market="america",
        index_tickers=("TVC:SPX", "TVC:NDX", "TVC:VIX"),
        index_name_fields={},
        index_token_fields=(
            (("SPX", "S&P", "S & P"), "spx"),
            (("NDX", "NASDAQ"), "ndx"),
            (("VIX",), "vix"),
        ),
        market_query="S&P 500 when:1d",
        google_news_rss=GOOGLE_NEWS_RSS_US,
        benchmark_key="spx",
        named_indices=(
            ("spx", "spx", "S&P 500"),
            ("ndx", "ndx", "NASDAQ 100"),
        ),
    ),
}

_MARKET_ALIASES = {"usa": "america", "us": "america"}

#: America index quotes come from yfinance: the TV america scanner returns
#: only VIX for TVC:* tickers (SPX/NDX come back empty), and SPY/QQQ would
#: be ETF levels mislabelled as index levels.
_YFINANCE_INDEX_SYMBOLS: tuple[tuple[str, str], ...] = (
    ("^GSPC", "spx"),
    ("^NDX", "ndx"),
    ("^VIX", "vix"),
)

#: Upstox global names for the two indices it serves. Keys are resolved from
#: the instruments file (never hardcoded) and VIX is absent on purpose: there
#: is no Upstox global record for it, so it always stays on Yahoo.
_UPSTOX_INDEX_INSTRUMENTS: tuple[tuple[str, str], ...] = (
    ("S&P 500", "spx"),
    ("US Tech 100", "ndx"),
)

#: Honest source ids carried by the index strip provenance.
INDEX_SOURCE_YAHOO = "yahoo"
INDEX_SOURCE_UPSTOX = "upstox_global"
INDEX_SOURCE_MIXED = "mixed"

#: Reserved key in the index strip holding its provenance block. It is never a
#: quote, so consumers that read known fields simply ignore it.
INDEX_META_KEY = "meta"

#: Both America feeds are delayed: Yahoo by nature, Upstox global by ~2
#: minutes. No America index may ever be labelled live, whatever the provider's
#: own ``delay_label`` claims.
INDEX_DELAYED = True

#: Resolved lazily (see :func:`_global_index_helpers`): the Upstox stack is
#: costly to import at module scope and may be absent. Module globals so tests
#: can stub the documented interface without touching the network.
global_instrument_key = None
fetch_global_quotes = None


def _global_index_helpers():
    """Return (key resolver, quote fetcher), importing them on first use."""
    global global_instrument_key, fetch_global_quotes
    if global_instrument_key is None:
        from market_data.global_instruments import (
            global_instrument_key as _instrument_key,
        )

        global_instrument_key = _instrument_key
    if fetch_global_quotes is None:
        from market_data.providers.upstox_global import (
            fetch_global_quotes as _fetch_quotes,
        )

        fetch_global_quotes = _fetch_quotes
    return global_instrument_key, fetch_global_quotes


def _normalize_market(market: Optional[str]) -> str:
    key = (market or "india").strip().lower()
    key = _MARKET_ALIASES.get(key, key)
    return key if key in _MARKET_CONFIGS else "india"


def _fn_accepts(fn: Any, count: int) -> bool:
    """Whether ``fn`` takes ``count`` positional args (patched seams may not)."""
    try:
        params = list(inspect.signature(fn).parameters.values())
    except (TypeError, ValueError):
        return True
    if any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in params):
        return True
    positional = [
        p
        for p in params
        if p.kind
        in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
    ]
    return len(positional) >= count

_HEADLINE_NOISE = (
    "TAKES DELIVERY",
    "TAKES HOME",
    "SPOTTED",
    "BUYING GUIDE",
    "COMPARISON",
    "REVIEW",
    "PHOTOS",
    "VIDEO",
    "USED CAR",
    "PRICE IN",
    "OFFERS",
    "DISCOUNT",
)

#: A sector headline must say something about the business, not just name a
#: product. Without this, a celebrity car-delivery post ranks beside an upgrade.
_HEADLINE_SIGNALS = (
    "SALES",
    "DISPATCH",
    "WHOLESALE",
    "RETAIL",
    "BOOKING",
    "DEMAND",
    "UPGRADE",
    "DOWNGRADE",
    "TARGET",
    "UPSIDE",
    "INVESTOR",
    "ANALYST",
    "RESULTS",
    "EARNINGS",
    "PROFIT",
    "MARGIN",
    "REVENUE",
    "GST",
    "POLICY",
    "SUBSIDY",
    "PRICE HIKE",
    "PRICE CUT",
    "LAUNCH",
    "CAPACITY",
    "PLANT",
    "JOINT VENTURE",
    "STAKE",
    "BUYBACK",
    "DIVIDEND",
    "RECALL",
    "GUIDANCE",
    "RALLY",
    "GAIN",
    "JUMP",
    "SURGE",
    "SLUMP",
    "FALL",
    "DROP",
)

_EVENT_TOKENS = (
    "INVESTOR",
    "ANALYST",
    "BOARD MEETING",
    "AGM",
    "EARNINGS",
    "RESULTS",
    "GUIDANCE",
    "BUYBACK",
    "DIVIDEND",
    "DEMERGER",
    "LAUNCH",
    "RECALL",
    "PRICE HIKE",
    "CAPACITY",
    "PLANT",
    "JOINT VENTURE",
    "STAKE",
)

_SCORE_RANK = {"high": 0, "medium": 1, "low": 2}


# --------------------------------------------------------------------------- #
# Small numeric / time helpers
# --------------------------------------------------------------------------- #


def _num(value: Any) -> Optional[float]:
    """Coerce to a finite float, or ``None`` -- never a zero-filled gap."""
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(number) or math.isinf(number):
        return None
    return number


def _round(value: Optional[float], digits: int = 2) -> Optional[float]:
    return None if value is None else round(value, digits)


def _now_iso(moment: Optional[datetime] = None) -> str:
    return (moment or datetime.now(IST)).isoformat(timespec="seconds")


def _local(tag: str) -> str:
    """Element local name (namespace stripped, lower-cased)."""
    return str(tag).rsplit("}", 1)[-1].lower()


def _published_at(raw: str) -> Optional[datetime]:
    if not raw:
        return None
    try:
        moment = email.utils.parsedate_to_datetime(raw)
    except (TypeError, ValueError):
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(IST)


# --------------------------------------------------------------------------- #
# Caches (process-local; one build per 30s, one feed per 5 min)
# --------------------------------------------------------------------------- #

_response_cache: dict[tuple[str, str], tuple[float, CatalystToday]] = {}
_loop_locks: dict[int, asyncio.Lock] = {}

_first_seen: dict[str, str] = {}
_first_seen_limit = 500

_news_cache: dict[str, tuple[float, list["NewsItem"]]] = {}
_news_fail_until: dict[str, float] = {}

_index_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_index_fail_until: dict[str, float] = {}
_index_lock = threading.Lock()


def _reset_cache() -> None:
    """Clear every process-level cache (tests; also the escape hatch)."""
    _response_cache.clear()
    _loop_locks.clear()
    _first_seen.clear()
    _news_cache.clear()
    _news_fail_until.clear()
    with _index_lock:
        _index_cache.clear()
        _index_fail_until.clear()


def _loop_lock() -> asyncio.Lock:
    """A lock per running loop.

    ``asyncio.Lock`` is bound to the loop that first uses it; a module-level
    lock would break the second ``TestClient`` (and any worker reuse) with a
    different loop. One app loop therefore means one lock.
    """
    loop = asyncio.get_running_loop()
    key = id(loop)
    lock = _loop_locks.get(key)
    if lock is None:
        lock = asyncio.Lock()
        _loop_locks[key] = lock
    return lock


def _first_seen_for(key: str) -> str:
    moment = _first_seen.get(key)
    if moment is None:
        if len(_first_seen) >= _first_seen_limit:
            _first_seen.pop(next(iter(_first_seen)), None)
        moment = _now_iso()
        _first_seen[key] = moment
    return moment


# --------------------------------------------------------------------------- #
# Index quotes (one small ticker query, not the full market scan)
# --------------------------------------------------------------------------- #


def _index_field_for(record: dict[str, Any], cfg: _MarketConfig) -> Optional[str]:
    """Map one scanner row to a payload key, or ``None`` when unrecognised.

    Exact display-name match first (india), then a ``symbol``/``ticker``
    column when the frame carries one, then america name tokens. An
    unrecognised row is skipped -- never guessed at.
    """
    candidates: list[str] = []
    for column in ("name", "symbol", "ticker"):
        raw = record.get(column)
        if raw is None:
            continue
        text = str(raw).strip().upper()
        if not text or text == "NAN":
            continue
        candidates.append(text)
        if ":" in text:
            candidates.append(text.rsplit(":", 1)[-1])
    for candidate in candidates:
        field = cfg.index_name_fields.get(candidate)
        if field is not None:
            return field
    for candidate in candidates:
        for tokens, field in cfg.index_token_fields:
            if any(token in candidate for token in tokens):
                return field
    return None


def _call_index_quotes(market_key: str) -> dict[str, Any]:
    fn = _index_quotes
    return fn(market_key) if _fn_accepts(fn, 1) else fn()  # type: ignore[operator]


class _IndexCloses(dict):
    """Yahoo closes by symbol, plus the newest bar stamp as an attribute.

    A dict subclass keeps the existing ``{symbol: [closes]}`` test seam
    unchanged while carrying the source timestamp without inventing a fake
    ticker key. Plain dicts are still accepted; their stamp is then unknown.
    """

    as_of: Optional[str] = None


@dataclass(frozen=True, slots=True)
class _IndexReading:
    """One index level together with the provenance of the feed it came from.

    ``quote`` is an :class:`IndexQuote` for indices and a bare float for VIX.
    ``delayed`` is always true for the America strip; a provider can never
    promote itself to live.
    """

    quote: Any
    source: str
    as_of: Optional[str] = None
    delayed: bool = INDEX_DELAYED

    def meta(self) -> dict[str, Any]:
        return {
            "source": self.source,
            "as_of": self.as_of,
            "delayed": self.delayed,
        }


def _index_as_of(value: Any) -> Optional[str]:
    """Normalize a source stamp to IST ISO-8601, or None when absent.

    Accepts ISO text (``Z`` or an offset), ``datetime``/``date`` objects and
    epoch seconds/milliseconds. Non-ISO text is returned verbatim: it is still
    the source's own stamp, and dropping it would be less honest.
    """
    if value is None or isinstance(value, bool):
        return None
    moment: Optional[datetime] = None
    if isinstance(value, datetime):
        moment = value
    elif isinstance(value, (int, float)):
        seconds = float(value)
        if abs(seconds) > 1e11:  # milliseconds
            seconds /= 1000.0
        try:
            moment = datetime.fromtimestamp(seconds, tz=timezone.utc)
        except (OverflowError, OSError, ValueError):
            return None
    else:
        text = str(value).strip()
        if not text:
            return None
        try:
            moment = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            return text
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(IST).isoformat(timespec="seconds")


def _index_meta(
    source: str,
    as_of: Optional[str],
    *,
    rows: Optional[dict[str, dict[str, Any]]] = None,
) -> dict[str, Any]:
    """Provenance block for the index strip (the futures ``source_meta`` shape).

    ``source``/``as_of``/``delayed`` describe the strip; ``rows`` repeats them
    per index so a mixed Yahoo + Upstox strip stays honest row by row.
    """
    meta: dict[str, Any] = {
        "source": source,
        "as_of": as_of,
        "delayed": INDEX_DELAYED,
    }
    if rows is not None:
        meta["rows"] = rows
    return meta


def _combined_index_source(rows: dict[str, dict[str, Any]]) -> str:
    """One source id when every row agrees, ``mixed`` when they do not."""
    sources = {row.get("source") for row in rows.values() if row.get("source")}
    if not sources:
        return INDEX_SOURCE_YAHOO
    if len(sources) == 1:
        return str(next(iter(sources)))
    return INDEX_SOURCE_MIXED


def _oldest_index_as_of(rows: dict[str, dict[str, Any]]) -> Optional[str]:
    """Oldest row stamp: a bundle is only as fresh as its least fresh row."""
    best: Optional[tuple[datetime, str]] = None
    for row in rows.values():
        text = row.get("as_of")
        if not text:
            continue
        try:
            moment = datetime.fromisoformat(str(text).replace("Z", "+00:00"))
        except ValueError:
            if best is None:
                best = (datetime.min.replace(tzinfo=timezone.utc), str(text))
            continue
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=timezone.utc)
        if best is None or moment < best[0]:
            best = (moment, str(text))
    return _index_as_of(best[1]) if best else None


def _fetch_yfinance_index_closes() -> dict[str, list[float]]:
    """Latest daily closes per america index symbol, in one yfinance call.

    Test seam: tests stub this function so no network is touched. Raises
    ``RuntimeError`` on any upstream failure -- callers never fabricate.
    The returned mapping is a :class:`_IndexCloses`, so ``as_of`` carries the
    newest bar's stamp when Yahoo provides one.
    """
    symbols = [symbol for symbol, _field in _YFINANCE_INDEX_SYMBOLS]
    try:
        import yfinance as yf

        frame = yf.Tickers(symbols).history(
            period="5d", interval="1d", progress=False
        )
    except Exception as exc:
        raise RuntimeError(f"yfinance index fetch failed: {exc}") from exc
    if frame is None or getattr(frame, "empty", True):
        return _IndexCloses()
    try:
        close = frame["Close"]
    except Exception as exc:
        raise RuntimeError(f"yfinance index fetch failed: {exc}") from exc

    def _clean(values: Any) -> list[float]:
        raw = values.tolist() if hasattr(values, "tolist") else list(values)
        return [num for num in (_num(value) for value in raw) if num is not None]

    as_of: Optional[str] = None
    try:
        if len(frame.index):
            as_of = _index_as_of(frame.index[-1])
    except Exception:
        as_of = None

    if hasattr(close, "columns"):
        result = _IndexCloses(
            {
                symbol: _clean(close[symbol])
                for symbol in symbols
                if symbol in close.columns
            }
        )
    else:
        result = _IndexCloses({symbols[0]: _clean(close)})
    result.as_of = as_of
    return result


def _upstox_index_quote(entry: Any) -> Optional[IndexQuote]:
    """Normalize one Upstox global quote entry to an :class:`IndexQuote`.

    Mirrors the US snapshot: a ``change`` field is already a percentage,
    otherwise ``net_change``/the OHLC previous close derive it. No level means
    no row (never a zero-filled placeholder).
    """
    if not isinstance(entry, dict):
        return None
    price = _num(entry.get("last_price"))
    if price is None or price <= 0:
        return None
    change = _num(entry.get("change"))
    if change is None:
        points = _num(entry.get("net_change"))
        previous = price - points if points is not None else None
        if previous is None:
            ohlc = entry.get("ohlc")
            previous = _num(ohlc.get("close")) if isinstance(ohlc, dict) else None
        if points is not None and previous:
            change = points / previous * 100
        elif previous:
            change = (price / previous - 1) * 100
    return IndexQuote(last=_round(price), change_pct=_round(change))


def _fetch_upstox_index_quotes() -> dict[str, _IndexReading]:
    """SPX/NDX from Upstox global quotes. Test seam: raises on any failure.

    Instrument keys come from :func:`global_instrument_key` (the instruments
    file owns them) and levels from :func:`fetch_global_quotes`. Every reading
    is marked delayed: the provider's ``delay_label`` is deliberately not
    trusted, because a global index must never render as live.
    """
    resolver, fetch_quotes = _global_index_helpers()
    wanted: dict[str, tuple[str, str]] = {}
    for name, field in _UPSTOX_INDEX_INSTRUMENTS:
        key = resolver(name)
        if key:
            wanted[field] = (name, str(key))
    if not wanted:
        raise RuntimeError("no Upstox global index instrument keys")

    envelope = fetch_quotes([key for _name, key in wanted.values()])
    if not isinstance(envelope, dict):
        raise RuntimeError("Upstox global index payload is not a mapping")
    quotes = envelope.get("quote")
    if not isinstance(quotes, dict):
        quotes = {}
    as_of = _index_as_of(envelope.get("as_of"))

    readings: dict[str, _IndexReading] = {}
    for field, (name, key) in wanted.items():
        entry = quotes.get(key)
        if entry is None:
            # Upstox may key the response differently from the request; the
            # entry's own instrument_key is authoritative when present.
            entry = next(
                (
                    item
                    for item in quotes.values()
                    if isinstance(item, dict)
                    and str(item.get("instrument_key") or "") == key
                ),
                None,
            )
        if entry is None:
            entry = quotes.get(name)  # provider keyed by display name
        quote = _upstox_index_quote(entry)
        if quote is None:
            continue
        readings[field] = _IndexReading(
            quote=quote, source=INDEX_SOURCE_UPSTOX, as_of=as_of
        )
    if not readings:
        raise RuntimeError("Upstox global index quotes have no usable level")
    return readings


def _yahoo_index_readings() -> dict[str, _IndexReading]:
    """SPX/NDX/VIX from yfinance closes, every reading marked delayed Yahoo.

    The bar stamp is used when the seam carries one; a plain test stub without
    it falls back to the fetch time -- never to an implied "now, live".
    """
    closes_by_symbol = _fetch_yfinance_index_closes()
    as_of = _index_as_of(getattr(closes_by_symbol, "as_of", None)) or _now_iso()
    values = _values_from_yfinance_closes(closes_by_symbol)
    return {
        field: _IndexReading(
            quote=quote, source=INDEX_SOURCE_YAHOO, as_of=as_of
        )
        for field, quote in values.items()
    }


def _values_from_yfinance_closes(
    closes_by_symbol: dict[str, list[float]],
) -> dict[str, Any]:
    """Map Yahoo closes to payload values; missing tickers are simply absent."""
    values: dict[str, Any] = {}
    for symbol, field in _YFINANCE_INDEX_SYMBOLS:
        closes = [
            num
            for num in (
                _num(value)
                for value in (closes_by_symbol or {}).get(symbol) or []
            )
            if num is not None
        ]
        if field == "vix":
            if closes:
                values["vix"] = _round(closes[-1])
            continue
        if len(closes) >= 2 and closes[-2] != 0:
            last, prev = closes[-1], closes[-2]
            values[field] = IndexQuote(
                last=_round(last),
                change_pct=_round((last / prev - 1) * 100),
            )
    return values


def _america_index_quotes() -> dict[str, Any]:
    """SPX / NDX / VIX with honest provenance. Raises when every source dies.

    SPX/NDX prefer Upstox global whenever the instrument resolves and the
    quote has a level; VIX has no Upstox global record and stays on Yahoo,
    which is also the fallback for SPX/NDX. Both feeds are delayed, so every
    row is labelled ``delayed: true`` with its own ``source`` and ``as_of``.
    """
    upstox: dict[str, _IndexReading] = {}
    upstox_error: Optional[BaseException] = None
    try:
        upstox = _fetch_upstox_index_quotes()
    except Exception as exc:
        upstox_error = exc
        logger.debug("Upstox global index source unavailable: %s", exc)

    yahoo: dict[str, _IndexReading] = {}
    yahoo_error: Optional[BaseException] = None
    try:
        yahoo = _yahoo_index_readings()
    except Exception as exc:
        yahoo_error = exc

    readings: dict[str, _IndexReading] = dict(yahoo)
    # Upstox wins only for the fields it actually served; VIX is Yahoo's.
    readings.update(
        {field: reading for field, reading in upstox.items() if field != "vix"}
    )
    if not readings:
        raise RuntimeError(
            "index sources unavailable "
            f"(upstox: {upstox_error or 'no rows'}; "
            f"yahoo: {yahoo_error or 'no rows'})"
        )

    values: dict[str, Any] = {}
    rows: dict[str, dict[str, Any]] = {}
    for field, reading in readings.items():
        values[field] = reading.quote
        rows[field] = reading.meta()
    values[INDEX_META_KEY] = _index_meta(
        _combined_index_source(rows),
        _oldest_index_as_of(rows),
        rows=rows,
    )
    return values


def _index_quotes(market: str = "india") -> dict[str, Any]:
    """Fetch the market's indices. Raises when the source is dead."""
    market_key = _normalize_market(market)
    if market_key == "america":
        return _america_index_quotes()
    cfg = _MARKET_CONFIGS[market_key]
    frame = scan_frame(
        cfg.tv_market,
        columns=["name", "close", "change"],
        tickers=list(cfg.index_tickers),
        limit=10,
        timeout=15,
    )
    values: dict[str, Any] = {}
    if frame is None or frame.empty:
        raise RuntimeError("index quote frame is empty")
    for record in frame.to_dict("records"):
        field = _index_field_for(record, cfg)
        if field is None:
            continue
        last = _num(record.get("close"))
        if field == "vix":
            values["vix"] = _round(last)
        else:
            values[field] = IndexQuote(
                last=_round(last),
                change_pct=_round(_num(record.get("change"))),
            )
    if not values:
        raise RuntimeError("index quote frame has no recognised ticker")
    return values


def _call_cached_index_quotes(market_key: str) -> tuple[dict[str, Any], bool]:
    fn = _cached_index_quotes
    return fn(market_key) if _fn_accepts(fn, 1) else fn()  # type: ignore[operator]


def _cached_index_quotes(market: str = "india") -> tuple[dict[str, Any], bool]:
    """Return ``(values, ok)``; a failure is cached briefly to stop hammering."""
    market_key = _normalize_market(market)
    now = time.monotonic()
    with _index_lock:
        hit = _index_cache.get(market_key)
        if hit is not None and hit[0] > now:
            return hit[1], True
        if _index_fail_until.get(market_key, 0.0) > now:
            return {}, False

    try:
        values = _call_index_quotes(market_key)
    except Exception as exc:
        logger.warning("catalyst index source unavailable: %s", exc)
        with _index_lock:
            _index_fail_until[market_key] = time.monotonic() + INDEX_FAILURE_TTL
        return {}, False

    with _index_lock:
        _index_cache[market_key] = (time.monotonic() + INDEX_CACHE_TTL, values)
        _index_fail_until.pop(market_key, None)
    return values, True


# --------------------------------------------------------------------------- #
# Google News RSS
# --------------------------------------------------------------------------- #


@dataclass(frozen=True, slots=True)
class NewsItem:
    """One parsed headline. ``published`` is IST-aware when the feed dates it."""

    title: str
    link: str
    source: Optional[str]
    published: Optional[datetime]


def _child_text(element: ET.Element, names: tuple[str, ...]) -> str:
    for child in element:
        if _local(child.tag) in names:
            text = " ".join((child.text or "").split())
            if text:
                return text
    return ""


def _child_link(element: ET.Element) -> str:
    for child in element:
        if _local(child.tag) != "link":
            continue
        href = (child.get("href") or "").strip()
        if href:
            return href
        text = (child.text or "").strip()
        if text:
            return text
    return ""


def parse_rss(raw: str) -> list[NewsItem]:
    """Parse RSS/Atom item titles, links, publication and source.

    A malformed body is an empty feed, not an exception: one broken XML body
    must not take down the endpoint.
    """
    if not raw or not raw.strip():
        return []
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as exc:
        logger.warning("catalyst news feed is unparseable: %s", exc)
        return []

    items: list[NewsItem] = []
    for element in root.iter():
        if _local(element.tag) not in ("item", "entry"):
            continue
        title = _child_text(element, ("title",))
        if not title:
            continue
        source = _child_text(element, ("source", "author")) or None
        if source and title.endswith(f" - {source}"):
            title = title[: -(len(source) + 3)].strip()
        published = _published_at(
            _child_text(element, ("pubdate", "published", "updated", "date"))
        )
        items.append(
            NewsItem(
                title=title,
                link=_child_link(element),
                source=source,
                published=published,
            )
        )
    return items


def _fetch_news_for_query(query: str, rss_template: str) -> list[NewsItem]:
    fn = _fetch_news_query
    if _fn_accepts(fn, 2):
        return fn(query, rss_template)  # type: ignore[operator]
    return fn(query)  # type: ignore[operator]


def _fetch_news_query(
    query: str, rss_template: str = GOOGLE_NEWS_RSS
) -> list[NewsItem]:
    """Fetch one query, cached for five minutes. Raises on an upstream failure."""
    url = rss_template.format(query=quote_plus(query))
    now = time.monotonic()
    hit = _news_cache.get(url)
    if hit is not None and hit[0] > now:
        return hit[1]
    if _news_fail_until.get(url, 0.0) > now:
        raise RuntimeError(f"news query recently failed: {query}")

    try:
        response = requests.get(
            url, headers={"User-Agent": USER_AGENT}, timeout=NEWS_TIMEOUT
        )
        response.raise_for_status()
        items = parse_rss(response.text)
    except Exception:
        _news_fail_until[url] = time.monotonic() + NEWS_FAILURE_TTL
        raise

    _news_cache[url] = (time.monotonic() + NEWS_CACHE_TTL, items)
    _news_fail_until.pop(url, None)
    return items


def _name_aliases(name: str, symbol: str) -> tuple[str, ...]:
    """Aliases are the ticker plus the company name without legal suffixes."""
    upper = (name or "").upper()
    for suffix in (" LIMITED", " LTD", " INDIA", " INDUSTRIES"):
        if upper.endswith(suffix):
            upper = upper[: -len(suffix)]
    aliases = {symbol.upper()} if symbol else set()
    if upper:
        aliases.add(upper)
    return tuple(sorted(aliases))


def _sector_id(raw: str) -> str:
    """Stable slug from a raw snapshot sector; no sector list to maintain."""
    text = "".join(ch.lower() if ch.isalnum() else "-" for ch in raw.strip())
    return "-".join(part for part in text.split("-") if part) or "other"


def _sector_catalog(
    rows: list[dict[str, Any]],
) -> tuple[list[SectorOption], dict[str, tuple[str, list[dict[str, Any]]]]]:
    """Derive selector options from the snapshot's own sector field."""
    groups: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        raw = str(row.get("sector") or "").strip()
        if not raw or raw.lower() == "none":
            continue
        groups.setdefault(raw, []).append(row)

    options = [SectorOption(id=MARKET_SECTOR, label=MARKET_LABEL, count=len(rows))]
    by_id: dict[str, tuple[str, list[dict[str, Any]]]] = {}
    used: set[str] = {MARKET_SECTOR}
    for raw, group in sorted(
        groups.items(), key=lambda item: (-len(item[1]), item[0].lower())
    ):
        base = _sector_id(raw)
        value = base
        suffix = 2
        while value in used:
            value = f"{base}-{suffix}"
            suffix += 1
        used.add(value)
        label = raw.upper()
        by_id[value] = (label, group)
        options.append(SectorOption(id=value, label=label, count=len(group)))
    return options, by_id


def _constituents_for(
    rows: list[dict[str, Any]],
    *,
    max_constituents: int,
    rank_by_move: bool = False,
) -> list[tuple[Constituent, Optional[dict[str, Any]]]]:
    """Promote snapshot rows to news-matchable constituents.

    No hardcoded membership: the selected sector's rows are ranked from the
    snapshot itself. Market-wide view uses the biggest absolute movers so the
    news budget is spent where it can matter; a selected sector uses market cap
    to keep its major names.
    """
    candidates = sorted(
        rows,
        key=lambda row: (
            abs(_num(row.get("change")) or 0.0)
            if rank_by_move
            else (_num(row.get("market_cap_cr")) or 0.0)
        ),
        reverse=True,
    )[:max_constituents]
    resolved: list[tuple[Constituent, Optional[dict[str, Any]]]] = []
    for row in candidates:
        symbol = str(row.get("symbol") or "").upper()
        if not symbol:
            continue
        name = str(row.get("name") or symbol)
        sector = str(row.get("sector") or "").strip() or None
        resolved.append(
            (
                Constituent(symbol, name, _name_aliases(name, symbol), sector=sector),
                row,
            )
        )
    return resolved


def _alias_in_text(alias: str, text: str) -> bool:
    """A ticker must be a token, not a substring of a longer word.

    Short tickers are the dangerous case: ``HAL`` occurs inside "challenging"
    and ``BEL`` inside "bell". Word boundaries keep a headline from becoming a
    catalyst for an unrelated company.
    """
    wanted = alias.strip().upper()
    if not wanted:
        return False
    pattern = rf"(?<![A-Z0-9]){re.escape(wanted)}(?![A-Z0-9])"
    return re.search(pattern, text) is not None


def _match_constituent(
    title: str,
    constituents: list[tuple[Constituent, Optional[dict[str, Any]]]],
    hint_symbol: Optional[str] = None,
) -> Optional[Constituent]:
    """Match a headline to one member, preferring the query's own symbol."""
    upper = title.upper()
    hinted = next(
        (candidate for candidate, _ in constituents if candidate.symbol == hint_symbol),
        None,
    )
    if hinted is not None and any(
        _alias_in_text(alias, upper)
        for alias in (hinted.symbol.upper(), *hinted.aliases)
    ):
        return hinted
    for constituent, _ in constituents:
        if any(
            _alias_in_text(alias, upper)
            for alias in (constituent.symbol.upper(), *constituent.aliases)
        ):
            return constituent
    return None


# --------------------------------------------------------------------------- #
# Grading (pure, deterministic)
# --------------------------------------------------------------------------- #


@dataclass(frozen=True, slots=True)
class Grade:
    score: str
    state: str
    confidence: float
    confirmed: bool


def grade_row(
    *,
    has_headline: bool,
    move_pct: Optional[float],
    rel_volume: Optional[float],
    advancing: int,
    declining: int,
    total: int,
    direction: int,
    published: Optional[datetime],
    now: datetime,
) -> Grade:
    """Score a row from two independent sides: a real headline and live tape.

    * high -- both sides present;
    * medium -- exactly one side;
    * low -- neither.

    ``state=confirmed`` requires the live side; a headline alone is
    ``breaking`` (fresh) or ``fading`` (older than the freshness window).
    """
    move_confirmed = move_pct is not None and abs(move_pct) >= MOVE_CONFIRM_PCT
    volume_confirmed = rel_volume is not None and rel_volume >= VOLUME_CONFIRM_REL
    breadth_confirmed = False
    if total > 0:
        if direction > 0:
            breadth_confirmed = advancing / total >= BREADTH_CONFIRM_RATIO
        elif direction < 0:
            breadth_confirmed = declining / total >= BREADTH_CONFIRM_RATIO
    confirmed = move_confirmed or volume_confirmed or breadth_confirmed

    if has_headline and confirmed:
        score = "high"
    elif has_headline or confirmed:
        score = "medium"
    else:
        score = "low"

    if confirmed:
        state = "confirmed"
    elif has_headline:
        if published is None:
            state = "breaking"
        else:
            age_hours = (now - published).total_seconds() / 3600.0
            state = "breaking" if age_hours <= BREAKING_MAX_AGE_HOURS else "fading"
    else:
        state = "scheduled"

    confidence = 0.2
    if has_headline:
        confidence += 0.25
    if move_confirmed:
        confidence += 0.2
    if volume_confirmed:
        confidence += 0.15
    if breadth_confirmed:
        confidence += 0.1
    if has_headline and confirmed:
        confidence += 0.05
    return Grade(
        score=score,
        state=state,
        confidence=round(min(confidence, 0.95), 2),
        confirmed=confirmed,
    )


# --------------------------------------------------------------------------- #
# Row assembly
# --------------------------------------------------------------------------- #


def _kind_for_headline(title: str) -> str:
    upper = title.upper()
    return "event" if any(token in upper for token in _EVENT_TOKENS) else "news"


def _is_qualifying_headline(title: str) -> bool:
    """Reject product/lifestyle posts that merely mention an auto brand."""
    upper = title.upper()
    if any(token in upper for token in _HEADLINE_NOISE):
        return False
    return any(token in upper for token in _HEADLINE_SIGNALS)


def _direction(move_pct: Optional[float], sector_change: Optional[float]) -> int:
    value = move_pct if move_pct is not None else sector_change
    if value is None or value == 0:
        return 0
    return 1 if value > 0 else -1


def _invalidations(direction: int, total: int, sector_label: str) -> list[str]:
    line = (
        f"{sector_label} recovers >1.5%"
        if direction < 0
        else f"{sector_label} gives back >1.5%"
    )
    checks = [line]
    if total > 0:
        threshold = math.ceil(total / 2)
        if direction < 0:
            checks.append(f"Breadth improves above {threshold}/{total}")
        else:
            checks.append(f"Breadth falls below {threshold}/{total}")
    return checks


def _reasons_for(
    *,
    symbol: str,
    has_headline: bool,
    source: Optional[str],
    move_pct: Optional[float],
    rel_volume: Optional[float],
    pos_52w: Optional[float],
    sector_change: Optional[float],
    sector_label: str,
    advancing: int,
    declining: int,
    total: int,
    direction: int,
) -> list[str]:
    reasons: list[str] = []
    if has_headline:
        reasons.append(f"Headline via {source or 'Google News'}")
    else:
        reasons.append("No qualifying headline; sector move only")

    if move_pct is not None:
        reasons.append(f"{symbol} {move_pct:+.2f}% today")
    if rel_volume is not None and rel_volume >= VOLUME_CONFIRM_REL:
        reasons.append(f"Relative volume {rel_volume:.1f}x")
    if total > 0:
        if direction > 0:
            reasons.append(f"Sector breadth {advancing}/{total} advancing")
        elif direction < 0:
            reasons.append(f"Sector breadth {declining}/{total} declining")
    if pos_52w is not None:
        if pos_52w <= 10:
            reasons.append(f"Near 52-week low ({pos_52w:.0f}% of 52-week range)")
        elif pos_52w >= 90:
            reasons.append(f"Near 52-week high ({pos_52w:.0f}% of 52-week range)")
    if sector_change is not None and not has_headline:
        reasons.append(
            f"{sector_label} {sector_change:+.2f}% (equal-weight, {total} constituents)"
        )
    if has_headline and len(reasons) == 1:
        reasons.append("No live price/volume/breadth confirmation")
    return reasons


def _news_row(
    constituent: Constituent,
    row: Optional[dict[str, Any]],
    item: NewsItem,
    *,
    sector_change: Optional[float],
    sector_label: str,
    advancing: int,
    declining: int,
    total: int,
    now: datetime,
) -> CatalystRow:
    move_pct = _num(row.get("change")) if row else None
    rel_volume = _num(row.get("relative_volume")) if row else None
    pos_52w = _num(row.get("pos_52w")) if row else None
    direction = _direction(move_pct, sector_change)
    grade = grade_row(
        has_headline=True,
        move_pct=move_pct,
        rel_volume=rel_volume,
        advancing=advancing,
        declining=declining,
        total=total,
        direction=direction,
        published=item.published,
        now=now,
    )
    return CatalystRow(
        symbol=constituent.symbol,
        name=constituent.name,
        sector=sector_label,
        kind=_kind_for_headline(item.title),  # type: ignore[arg-type]
        headline=item.title,
        source=item.source,
        source_url=item.link or None,
        first_seen=_first_seen_for(f"news:{item.link or item.title}"),
        event_at=_now_iso(item.published) if item.published else None,
        state=grade.state,  # type: ignore[arg-type]
        score=grade.score,  # type: ignore[arg-type]
        confidence=grade.confidence,
        move_pct=_round(move_pct),
        rel_volume=_round(rel_volume),
        reasons=_reasons_for(
            symbol=constituent.symbol,
            has_headline=True,
            source=item.source,
            move_pct=move_pct,
            rel_volume=rel_volume,
            pos_52w=pos_52w,
            sector_change=sector_change,
            sector_label=sector_label,
            advancing=advancing,
            declining=declining,
            total=total,
            direction=direction,
        ),
        invalidates=_invalidations(direction, total, sector_label),
    )


def _positioning_row(
    constituent: Constituent,
    row: dict[str, Any],
    *,
    sector_change: Optional[float],
    sector_label: str,
    advancing: int,
    declining: int,
    total: int,
    now: datetime,
) -> CatalystRow:
    move_pct = _num(row.get("change"))
    rel_volume = _num(row.get("relative_volume"))
    pos_52w = _num(row.get("pos_52w"))
    direction = _direction(move_pct, sector_change)
    grade = grade_row(
        has_headline=False,
        move_pct=move_pct,
        rel_volume=rel_volume,
        advancing=advancing,
        declining=declining,
        total=total,
        direction=direction,
        published=None,
        now=now,
    )
    session = now.date().isoformat()
    return CatalystRow(
        symbol=constituent.symbol,
        name=constituent.name,
        sector=sector_label,
        kind="positioning",
        headline=None,
        source=None,
        source_url=None,
        first_seen=_first_seen_for(f"positioning:{session}:{constituent.symbol}"),
        event_at=None,
        state=grade.state,  # type: ignore[arg-type]
        score=grade.score,  # type: ignore[arg-type]
        confidence=grade.confidence,
        move_pct=_round(move_pct),
        rel_volume=_round(rel_volume),
        reasons=_reasons_for(
            symbol=constituent.symbol,
            has_headline=False,
            source=None,
            move_pct=move_pct,
            rel_volume=rel_volume,
            pos_52w=pos_52w,
            sector_change=sector_change,
            sector_label=sector_label,
            advancing=advancing,
            declining=declining,
            total=total,
            direction=direction,
        ),
        invalidates=_invalidations(direction, total, sector_label),
    )


def _news_queries(
    available: list[tuple[Constituent, Optional[dict[str, Any]]]],
    sector_label: str,
    *,
    market_view: bool = False,
    market_query: str = MARKET_QUERY,
) -> list[str]:
    """Sector query plus the two largest absolute movers (three requests max)."""
    movers = sorted(
        (
            (abs(_num(row.get("change")) or 0.0) if row else 0.0, constituent)
            for constituent, row in available
        ),
        key=lambda item: item[0],
        reverse=True,
    )[:MAX_SYMBOL_QUERIES]
    queries = [market_query if market_view else f"{sector_label} when:1d"]
    queries.extend(f"{constituent.name} when:1d" for _, constituent in movers)
    return queries[:MAX_NEWS_REQUESTS]


async def _collect_news(
    queries: list[str],
    warnings: list[str],
    constituents: list[tuple[Constituent, Optional[dict[str, Any]]]],
    rss_template: str = GOOGLE_NEWS_RSS,
) -> tuple[dict[str, NewsItem], bool]:
    """Fetch queries concurrently through threads; one failure is a warning."""
    from_symbol: dict[str, NewsItem] = {}
    failures = 0
    successes = 0
    saw_item = False

    results = await asyncio.gather(
        *(
            asyncio.to_thread(_fetch_news_for_query, query, rss_template)
            for query in queries
        ),
        return_exceptions=True,
    )

    for query, result in zip(queries, results):
        if isinstance(result, BaseException):
            logger.warning("catalyst news query failed (%s): %s", query, result)
            failures += 1
            continue
        successes += 1
        items = result
        if items:
            saw_item = True
        hint = None
        for constituent, _ in constituents:
            if constituent.name in query:
                hint = constituent.symbol
                break
        for item in items:
            if not _is_qualifying_headline(item.title):
                continue
            constituent = _match_constituent(item.title, constituents, hint)
            if constituent is None:
                continue
            previous = from_symbol.get(constituent.symbol)
            if previous is None or _newer(item, previous):
                from_symbol[constituent.symbol] = item

    if failures:
        warnings.append(WARN_NEWS if successes == 0 else WARN_NEWS_PARTIAL)
    if successes and not saw_item:
        warnings.append(WARN_NO_NEWS)
    return from_symbol, saw_item


def _newer(left: NewsItem, right: NewsItem) -> bool:
    if left.published is None:
        return False
    if right.published is None:
        return True
    return left.published > right.published


# --------------------------------------------------------------------------- #
# Build
# --------------------------------------------------------------------------- #


def _quote_last(quote: Any) -> Optional[float]:
    if isinstance(quote, dict):
        return _round(_num(quote.get("last")))
    return _round(_num(getattr(quote, "last", None)))


def _quote_change(quote: Any) -> Optional[float]:
    if isinstance(quote, dict):
        return _round(_num(quote.get("change_pct")))
    return _round(_num(getattr(quote, "change_pct", None)))


async def _assemble(market: str, sector_id: str = DEFAULT_SECTOR) -> CatalystToday:
    warnings: list[str] = []
    now = datetime.now(IST)
    api_market = _normalize_market(market)
    cfg = _MARKET_CONFIGS[api_market]

    index_task = asyncio.create_task(
        asyncio.to_thread(_call_cached_index_quotes, api_market)
    )

    snapshot: Optional[dict[str, Any]] = None
    try:
        snapshot = await asyncio.to_thread(
            _get_build_snapshot(), cfg.snapshot_universe, SNAPSHOT_LIMIT
        )
    except Exception as exc:
        logger.warning("catalyst snapshot unavailable: %s", exc)
        warnings.append(WARN_MARKET)

    all_rows = [
        row
        for row in (snapshot or {}).get("rows") or []
        if str(row.get("symbol") or "").strip()
    ]
    catalog, by_id = _sector_catalog(all_rows)
    selected = (sector_id or DEFAULT_SECTOR).strip().lower()
    if selected not in (MARKET_SECTOR, *by_id.keys()):
        if selected:
            warnings.append(f"unknown_sector:{sector_id}")
        selected = MARKET_SECTOR
    selected_rows = all_rows if selected == MARKET_SECTOR else by_id[selected][1]
    sector_label = MARKET_LABEL if selected == MARKET_SECTOR else by_id[selected][0]

    available = _constituents_for(
        selected_rows,
        max_constituents=80 if selected == MARKET_SECTOR else 20,
        rank_by_move=False,
    )
    if not selected_rows:
        warnings.append(f"sector_empty:{selected}")

    changes = [
        change
        for change in (_num(row.get("change")) for row in selected_rows)
        if change is not None
    ]
    sector_change = _round(sum(changes) / len(changes)) if changes else None
    advancing = sum(1 for change in changes if change > 0)
    declining = sum(1 for change in changes if change < 0)
    total = len(changes)

    index_values, index_ok = await index_task
    if not index_ok:
        warnings.append(WARN_INDEX)
    is_india = api_market == "india"
    nifty = index_values.get("nifty") if is_india else None
    sensex = index_values.get("sensex") if is_india else None
    vix = index_values.get("vix")
    expected_keys = [key for key, _id, _label in cfg.named_indices] + ["vix"]
    if index_ok and any(index_values.get(key) is None for key in expected_keys):
        warnings.append(WARN_INDEX_PARTIAL)
    benchmark = index_values.get(cfg.benchmark_key)
    benchmark_change = _quote_change(benchmark)
    relative_strength = (
        _round(sector_change - benchmark_change)
        if sector_change is not None and benchmark_change is not None
        else None
    )
    named_indices: list[NamedIndexQuote] = []
    for key, quote_id, label in cfg.named_indices:
        quote = index_values.get(key)
        if quote is None:
            continue
        named_indices.append(
            NamedIndexQuote(
                id=quote_id,
                label=label,
                last=_quote_last(quote),
                change_pct=_quote_change(quote),
            )
        )

    news_by_symbol, _ = await _collect_news(
        _news_queries(
            available,
            sector_label,
            market_view=selected == MARKET_SECTOR,
            market_query=cfg.market_query,
        ),
        warnings,
        available,
        rss_template=cfg.google_news_rss,
    )

    rows: list[CatalystRow] = []
    for constituent, row in available:
        item = news_by_symbol.get(constituent.symbol)
        if item is None:
            continue
        rows.append(
            _news_row(
                constituent,
                row,
                item,
                sector_change=sector_change,
                sector_label=constituent.sector or sector_label,
                advancing=advancing,
                declining=declining,
                total=total,
                now=now,
            )
        )
    rows = rows[:MAX_NEWS_ROWS]

    candidates = [
        (constituent, row)
        for constituent, row in available
        if row is not None
        and constituent.symbol not in news_by_symbol
        and abs(_num(row.get("change")) or 0.0) >= MOVE_CONFIRM_PCT
    ]
    candidates.sort(
        key=lambda item: abs(_num(item[1].get("change")) or 0.0), reverse=True
    )
    for constituent, row in candidates[:MAX_POSITIONING_ROWS]:
        rows.append(
            _positioning_row(
                constituent,
                row,
                sector_change=sector_change,
                sector_label=constituent.sector or sector_label,
                advancing=advancing,
                declining=declining,
                total=total,
                now=now,
            )
        )

    rows.sort(
        key=lambda row: (
            _SCORE_RANK.get(row.score, 3),
            -abs(row.move_pct) if row.move_pct is not None else 0.0,
            row.symbol,
        )
    )
    rows = rows[:MAX_ROWS]

    counts = CatalystCounts(
        high=sum(1 for row in rows if row.score == "high"),
        medium=sum(1 for row in rows if row.score == "medium"),
        low=sum(1 for row in rows if row.score == "low"),
        total=len(rows),
    )

    return CatalystToday(
        as_of=_now_iso(),
        market_id=api_market,
        market=MarketIndices(
            nifty=nifty, sensex=sensex, vix=vix, indices=named_indices
        ),
        sector=SectorRead(
            id=selected,
            label=sector_label,
            change_pct=sector_change,
            relative_strength_pct=relative_strength,
            breadth=SectorBreadth(
                advancing=advancing, declining=declining, total=total
            ),
        ),
        available_sectors=catalog,
        rows=rows,
        counts=counts,
        warnings=list(dict.fromkeys(warnings)),
    )


async def build_catalysts(
    market: str = "india", sector: str = DEFAULT_SECTOR
) -> CatalystToday:
    """Return the assembled payload, cached for 30s with a single-flight lock."""
    market_key = _normalize_market(market)
    sector_key = (sector or DEFAULT_SECTOR).strip().lower()
    key = (market_key, sector_key)
    now = time.monotonic()
    hit = _response_cache.get(key)
    if hit is not None and hit[0] > now:
        return hit[1]

    async with _loop_lock():
        hit = _response_cache.get(key)
        if hit is not None and hit[0] > time.monotonic():
            return hit[1]
        payload = await _assemble(market_key, sector_key)
        _response_cache[key] = (time.monotonic() + RESPONSE_CACHE_TTL, payload)
        return payload


__all__ = [
    "GOOGLE_NEWS_RSS",
    "GOOGLE_NEWS_RSS_US",
    "Grade",
    "INDEX_META_KEY",
    "INDEX_SOURCE_MIXED",
    "INDEX_SOURCE_UPSTOX",
    "INDEX_SOURCE_YAHOO",
    "NEWS_CACHE_TTL",
    "NewsItem",
    "MARKET_QUERY",
    "RESPONSE_CACHE_TTL",
    "build_catalysts",
    "grade_row",
    "parse_rss",
]
