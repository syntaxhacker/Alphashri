"""Upstox market data for global instruments (indices and indicators).

Covers the Upstox V3 market-quote and historical-candle endpoints for
instruments that are not Indian equities: global indices (Dow Jones, S&P,
US Tech 100, US 30, GIFT NIFTY) and global indicators (USD INR, Brent, WTI).

Instrument names are resolved to Upstox instrument keys through
:func:`market_data.global_instruments.global_instrument_key`.  That module is
imported lazily so this provider stays importable while the instruments table
is being built, and a resolver can be injected for tests.

Every public call returns a normalized envelope (quotes are keyed by the
requested instrument key so callers can look them up directly)::

    {
        "source": "upstox",
        "latency_seconds": 20.0,   # the instrument's advertised feed delay
        "request_ms": 12.4,       # our HTTP round-trip, diagnostics only
        "as_of": "2026-12-20T09:15:00Z",
        "quote": {...},           # LTP / quotes
        "candles": [...],         # intraday / history
    }

``latency_seconds`` is the ``latency`` declared by the global instruments
record ("20 Seconds", "120 Seconds", "900 Seconds", ...), never our own
round-trip time, so a delayed feed can never be labelled live.  The
round-trip time lives in ``request_ms``.

Failures never come back as an empty envelope: transport, auth, rate-limit,
HTTP, malformed-payload and no-data cases all raise :class:`UpstoxGlobalError`
(or one of its typed subclasses).
"""

from __future__ import annotations

import math
import re
import time
import urllib.parse
from collections.abc import Iterable, Mapping
from datetime import date, datetime, timedelta, timezone
from typing import Any, Callable

import httpx
import pandas as pd

from api.upstox_token import get_upstox_token

#: Upstox V3 REST root (same base as ``upstox_trader``'s API helpers).
BASE_URL = "https://api.upstox.com/v3"

LTP_PATH = "/market-quote/ltp"
QUOTES_PATH = "/market-quote/quotes"
INTRADAY_PATH = "/historical-candle/intraday"
HISTORICAL_PATH = "/historical-candle"

DEFAULT_TIMEOUT = 10.0
SOURCE = "upstox"

#: Bars targeted by ``candles`` when the caller passes no ``lookback``.
DEFAULT_LOOKBACK = 300
#: Upstox keeps 1-minute history for about a month; intraday windows stay under it.
MAX_INTRADAY_LOOKBACK_DAYS = 30
_INTRADAY_UNITS = frozenset({"minutes", "hours"})

#: Conservative delay used when a record has no parseable ``latency``: an
#: unknown feed is never presented as live.
DEFAULT_LATENCY_SECONDS = 120.0

#: App-facing symbol -> the name/trading symbol stored in the Upstox global
#: instruments file.  Keys are matched case-insensitively.
#:
#: ``NDX`` is deliberately absent: Upstox's "US Tech 100" (IXIX) tracks the
#: Nasdaq Composite (^IXIC), not the Nasdaq-100, so a Nasdaq-100 request must
#: stay on Yahoo instead of being routed to the Composite.
SYMBOL_ALIASES: dict[str, str] = {
    "s&p 500": "S&P",
    "dji": "DOW JONES",
    "us30": "US 30",
}

#: Characters Upstox uses to delimit an instrument key, e.g.
#: ``NSE_INDEX|Nifty 50``.  A value containing one is already resolved.
_KEY_SEPARATOR = "|"

_INTERVAL_ALIASES: dict[str, str] = {
    "1m": "minutes/1",
    "1min": "minutes/1",
    "1minute": "minutes/1",
    "minute": "minutes/1",
    "5m": "minutes/5",
    "5min": "minutes/5",
    "15m": "minutes/15",
    "15min": "minutes/15",
    "30m": "minutes/30",
    "30min": "minutes/30",
    "30minute": "minutes/30",
    "1h": "hours/1",
    "1hour": "hours/1",
    "60m": "hours/1",
    "hour": "hours/1",
    "4h": "hours/4",
    "1d": "days/1",
    "1day": "days/1",
    "day": "days/1",
    "daily": "days/1",
    "1w": "weeks/1",
    "1week": "weeks/1",
    "week": "weeks/1",
    "weekly": "weeks/1",
    "1M": "months/1",
    "month": "months/1",
    "monthly": "months/1",
}


class UpstoxGlobalError(Exception):
    """An Upstox global-data request failed.

    ``kind`` is a neutral discriminator callers can branch on without
    importing every concrete subclass.
    """

    kind = "error"

    def __init__(self, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


class UpstoxGlobalAuthError(UpstoxGlobalError):
    """The analytics token is missing/invalid or Upstox replied 401/403."""

    kind = "auth"


class UpstoxGlobalRateLimitError(UpstoxGlobalError):
    """Upstox replied 429; back off or fail over."""

    kind = "rate_limit"

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        retry_after: int | None = None,
    ) -> None:
        super().__init__(message, status_code=status_code)
        self.retry_after = retry_after


class UpstoxGlobalTransportError(UpstoxGlobalError):
    """The HTTP request itself failed (connection, timeout, DNS, ...)."""

    kind = "transport"


class UpstoxGlobalNoDataError(UpstoxGlobalError):
    """Upstox answered successfully but had no usable quotes or candles."""

    kind = "no_data"


KeyResolver = Callable[[str], str]


def _default_key_resolver(name: str) -> str:
    """Resolve a global instrument name via the shared instruments table."""
    from market_data.global_instruments import global_instrument_key

    return global_instrument_key(name)


RecordResolver = Callable[[str], Mapping[str, Any] | None]


def canonical_global_symbol(symbol: Any) -> str:
    """Map an app symbol to the name stored in the instruments file.

    ``S&P 500``/``DJI``/``US30`` become ``S&P``/``DOW JONES``/``US 30``;
    matching is case-insensitive and every other value (including ``NDX``,
    which is not the vendor's Nasdaq Composite) is returned with whitespace
    collapsed.
    """
    text = " ".join(str(symbol or "").split())
    return SYMBOL_ALIASES.get(text.casefold(), text)


def parse_latency_seconds(value: Any) -> float | None:
    """Parse an Upstox ``latency`` value ("20 Seconds") into seconds.

    Understands seconds (the default unit), milliseconds, minutes and hours.
    Returns ``None`` for missing/negative/non-numeric values.
    """
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        seconds = float(value)
    else:
        text = str(value).strip().lower()
        if not text:
            return None
        match = re.search(r"-?\d+(?:\.\d+)?", text)
        if match is None:
            return None
        seconds = float(match.group(0))
        if "millisecond" in text or text.endswith("ms"):
            seconds /= 1000.0
        elif "minute" in text:
            seconds *= 60.0
        elif "hour" in text:
            seconds *= 3600.0
    if not math.isfinite(seconds) or seconds < 0:
        return None
    return seconds


def _default_record_resolver(name_or_key: str) -> Mapping[str, Any] | None:
    """Global instruments record for a name, alias or instrument key."""
    from market_data.global_instruments import (
        global_instrument,
        load_global_instruments,
    )

    text = str(name_or_key or "").strip()
    if not text:
        return None
    if _KEY_SEPARATOR in text:
        for record in load_global_instruments():
            if str(record.get("instrument_key") or "") == text:
                return record
        return None
    return global_instrument(canonical_global_symbol(text))


# ---------------------------------------------------------------------------
# Small normalization helpers
# ---------------------------------------------------------------------------


def _to_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _iso_utc(value: Any) -> str | None:
    """Normalize a timestamp to ``YYYY-MM-DDTHH:MM:SSZ`` (or None).

    Accepts ISO strings (with ``Z`` or an offset), ``datetime``/``date``
    objects, and epoch numbers in seconds or milliseconds.
    """
    if value is None:
        return None
    moment: datetime | None = None
    if isinstance(value, datetime):
        moment = value
    elif isinstance(value, date):
        moment = datetime(value.year, value.month, value.day, tzinfo=timezone.utc)
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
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
            try:
                return _iso_utc(float(text))
            except ValueError:
                return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return (
        moment.astimezone(timezone.utc)
        .replace(microsecond=0)
        .isoformat()
        .replace("+00:00", "Z")
    )


def _date_str(value: Any) -> str:
    """Normalize a date argument to ``YYYY-MM-DD`` for the V3 path."""
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    text = str(value or "").strip()
    if not text:
        raise UpstoxGlobalError("a date is required for global history")
    try:
        return datetime.fromisoformat(text.replace("Z", "+00:00")).date().isoformat()
    except ValueError:
        return text


def _interval_path(interval: Any) -> str:
    """Map a friendly timeframe to Upstox's ``<unit>/<interval>`` path.

    ``"30m"``, ``"30minute"`` and ``"30"`` all become ``minutes/30``;
    ``"1d"`` becomes ``days/1``; an already-formed ``"minutes/30"`` is kept.
    """
    text = str(interval or "").strip()
    if not text:
        raise UpstoxGlobalError("an interval is required")
    if text in _INTERVAL_ALIASES:
        return _INTERVAL_ALIASES[text]
    lowered = text.lower()
    if lowered in _INTERVAL_ALIASES:
        return _INTERVAL_ALIASES[lowered]
    if "/" in lowered:
        return lowered
    match = re.fullmatch(r"(\d+)\s*(?:m|min|mins|minute|minutes)?", lowered)
    if match:
        return f"minutes/{int(match.group(1))}"
    match = re.fullmatch(r"(\d+)\s*(?:h|hr|hour|hours)", lowered)
    if match:
        return f"hours/{int(match.group(1))}"
    raise UpstoxGlobalError(f"unsupported interval: {interval}")


def _lookback_window(
    interval: Any,
    lookback: Any = None,
    *,
    now: Any = None,
) -> tuple[date, date]:
    """Calendar ``(start, end)`` covering ``lookback`` bars of ``interval``.

    The end date is "today" in UTC. Intraday windows are capped at
    :data:`MAX_INTRADAY_LOOKBACK_DAYS` because Upstox keeps 1-minute history
    for roughly a month.
    """
    path = _interval_path(interval)
    unit, _, amount_text = path.partition("/")
    amount = int(amount_text) if amount_text.isdigit() else 1
    try:
        bars = int(lookback) if lookback is not None else DEFAULT_LOOKBACK
    except (TypeError, ValueError) as exc:
        raise UpstoxGlobalError(f"invalid lookback: {lookback}") from exc
    bars = max(1, bars)

    if not isinstance(now, datetime):
        now = datetime.now(timezone.utc)
    if unit == "minutes":
        days = math.ceil(bars * amount / 1440) + 2
    elif unit == "hours":
        days = math.ceil(bars * amount * 60 / 1440) + 2
    elif unit == "days":
        days = math.ceil(bars * 7 / 5) + 5
    elif unit == "weeks":
        days = bars * 7 + 10
    elif unit == "months":
        days = bars * 31 + 10
    else:  # pragma: no cover - _interval_path only emits known units
        days = MAX_INTRADAY_LOOKBACK_DAYS
    if unit in _INTRADAY_UNITS:
        days = min(days, MAX_INTRADAY_LOOKBACK_DAYS)

    end = now.date()
    return end - timedelta(days=days), end


def _merge_candle_envelopes(
    primary: Mapping[str, Any], secondary: Mapping[str, Any]
) -> dict[str, Any]:
    """Merge two candle envelopes; ``secondary`` wins on duplicate stamps.

    ``latency_seconds`` is the instrument's advertised delay, so it is the
    same for both legs (take the max, never the sum); the round-trip times in
    ``request_ms`` do add up.
    """
    rows = {row["timestamp"]: row for row in primary["candles"]}
    for row in secondary["candles"]:
        rows[row["timestamp"]] = row
    candles = [rows[stamp] for stamp in sorted(rows)]
    return {
        "source": primary.get("source", SOURCE),
        "latency_seconds": max(
            float(primary.get("latency_seconds") or 0.0),
            float(secondary.get("latency_seconds") or 0.0),
        ),
        "request_ms": round(
            float(primary.get("request_ms") or 0.0)
            + float(secondary.get("request_ms") or 0.0),
            3,
        ),
        "as_of": candles[-1]["timestamp"],
        "candles": candles,
    }


def _retry_after(response: Any, *, default: int = 60, cap: int = 300) -> int:
    """Bounded numeric Retry-After hint; upstream text never reaches a caller."""
    headers = getattr(response, "headers", None)
    raw = None
    if headers is not None:
        try:
            raw = headers.get("retry-after") or headers.get("Retry-After")
        except Exception:  # noqa: BLE001 - a non-mapping header object is unusable
            raw = None
    try:
        seconds = int(str(raw).strip())
    except (TypeError, ValueError):
        return default
    if seconds <= 0:
        return default
    return min(seconds, cap)


def _as_key_list(keys: Any) -> list[str]:
    if isinstance(keys, str):
        items: Iterable[Any] = [keys]
    else:
        try:
            items = list(keys)
        except TypeError as exc:
            raise UpstoxGlobalError(
                "keys must be a string or an iterable of strings"
            ) from exc
    out = [str(item).strip() for item in items if str(item).strip()]
    if not out:
        raise UpstoxGlobalError("at least one instrument key is required")
    return out


def _parse_quote_entry(raw: Any) -> dict[str, Any] | None:
    if isinstance(raw, Mapping):
        last_price = _to_float(raw.get("last_price", raw.get("ltp")))
        if last_price is None:
            return None
        entry: dict[str, Any] = {"last_price": last_price}
        instrument_key = raw.get("instrument_token") or raw.get("instrument_key")
        if instrument_key:
            entry["instrument_key"] = str(instrument_key)
        if raw.get("symbol"):
            entry["symbol"] = str(raw["symbol"])
        ohlc = raw.get("ohlc")
        if isinstance(ohlc, Mapping):
            normalized = {
                field: value
                for field in ("open", "high", "low", "close")
                if (value := _to_float(ohlc.get(field))) is not None
            }
            if normalized:
                entry["ohlc"] = normalized
        for field in ("volume", "net_change", "change"):
            value = _to_float(raw.get(field))
            if value is not None:
                entry[field] = value
        timestamp = _iso_utc(raw.get("timestamp") or raw.get("last_trade_time"))
        if timestamp:
            entry["timestamp"] = timestamp
        return entry
    last_price = _to_float(raw)
    return {"last_price": last_price} if last_price is not None else None


def _parse_quotes(data: Mapping[str, Any]) -> dict[str, dict[str, Any]]:
    quotes: dict[str, dict[str, Any]] = {}
    for response_key, raw in data.items():
        entry = _parse_quote_entry(raw)
        if entry is not None:
            quotes[str(response_key)] = entry
    if not quotes:
        raise UpstoxGlobalNoDataError("Upstox returned no usable quotes")
    return quotes


def _map_quotes_to_keys(
    quotes: Mapping[str, Mapping[str, Any]], requested: list[str]
) -> dict[str, dict[str, Any]]:
    """Key parsed quotes by the instrument keys the caller requested.

    Upstox may key its payload by a vendor spelling (``NSE_INDEX:DOW``) rather
    than the requested key, so match on the entry's ``instrument_key`` first
    and fill any remainder positionally (the API preserves request order).
    """
    mapped: dict[str, dict[str, Any]] = {}
    remaining = [(str(key), dict(value)) for key, value in quotes.items()]
    for wanted in requested:
        for index, (response_key, entry) in enumerate(remaining):
            identity = str(entry.get("instrument_key") or "")
            if wanted in (response_key, identity):
                mapped[wanted] = entry
                remaining.pop(index)
                break
    for wanted in requested:
        if wanted in mapped or not remaining:
            continue
        _, entry = remaining.pop(0)
        mapped[wanted] = entry
    if not mapped:
        raise UpstoxGlobalNoDataError("Upstox returned no quotes for the requested keys")
    return mapped


def _parse_candles(raw_candles: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_candles, Iterable) or isinstance(raw_candles, (str, bytes)):
        raise UpstoxGlobalNoDataError("Upstox returned no candles")

    rows: dict[str, dict[str, Any]] = {}
    for raw in raw_candles:
        if isinstance(raw, Mapping):
            timestamp = raw.get("timestamp") or raw.get("datetime") or raw.get("t")
            open_, high, low, close = (
                raw.get("open"),
                raw.get("high"),
                raw.get("low"),
                raw.get("close"),
            )
            volume, oi = raw.get("volume"), raw.get("oi")
        elif isinstance(raw, (list, tuple)) and len(raw) >= 5:
            timestamp, open_, high, low, close = raw[:5]
            volume = raw[5] if len(raw) > 5 else 0
            oi = raw[6] if len(raw) > 6 else None
        else:
            continue

        stamp = _iso_utc(timestamp)
        values = [_to_float(item) for item in (open_, high, low, close)]
        if stamp is None or any(value is None for value in values):
            continue
        row: dict[str, Any] = {
            "timestamp": stamp,
            "open": values[0],
            "high": values[1],
            "low": values[2],
            "close": values[3],
            "volume": _to_float(volume) or 0.0,
        }
        oi_value = _to_float(oi)
        if oi_value is not None:
            row["oi"] = oi_value
        rows[stamp] = row  # a later duplicate timestamp wins

    if not rows:
        raise UpstoxGlobalNoDataError("Upstox returned no usable candles")
    return [rows[stamp] for stamp in sorted(rows)]


class UpstoxGlobalProvider:
    """V3 quote/candle access for global Upstox instruments.

    ``client`` and ``key_resolver`` are injectable so tests (and callers that
    already hold a client) can avoid constructing another HTTP client.
    ``token`` defaults to :func:`api.upstox_token.get_upstox_token`.
    """

    source = SOURCE
    feed = "upstox"
    # Global feeds are delayed; never advertise them as live.
    delay_label = "delayed (Upstox global)"

    def __init__(
        self,
        *,
        client: Any = None,
        token: str | None = None,
        timeout: float = DEFAULT_TIMEOUT,
        key_resolver: KeyResolver | None = None,
        record_resolver: RecordResolver | None = None,
        clock: Callable[[], Any] | None = None,
        base_url: str = BASE_URL,
    ) -> None:
        self._client = client
        self._token = token
        self._timeout = timeout
        self._key_resolver = key_resolver
        self._record_resolver = record_resolver
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        self._base_url = str(base_url).rstrip("/")

    # -- plumbing ---------------------------------------------------------

    @property
    def client(self) -> Any:
        if self._client is None:
            self._client = httpx.Client(timeout=self._timeout)
        return self._client

    def close(self) -> None:
        if self._client is not None and hasattr(self._client, "close"):
            self._client.close()
        self._client = None

    def _now(self) -> str:
        return _iso_utc(self._clock()) or _iso_utc(datetime.now(timezone.utc))

    def _headers(self) -> dict[str, str]:
        if self._token is not None:
            token = self._token
        else:
            try:
                token = get_upstox_token()
            except UpstoxGlobalError:
                raise
            except Exception as exc:  # HTTPException(503) or any resolver failure
                raise UpstoxGlobalAuthError(
                    "Upstox credential is not configured"
                ) from exc
        if not str(token or "").strip():
            raise UpstoxGlobalAuthError("Upstox credential is not configured")
        return {
            "Authorization": f"Bearer {str(token).strip()}",
            "Accept": "application/json",
        }

    def _resolve_key(self, key: Any) -> str:
        text = str(key or "").strip()
        if not text:
            raise UpstoxGlobalError("instrument key is empty")
        if _KEY_SEPARATOR in text:
            return text
        name = canonical_global_symbol(text)
        resolver = self._key_resolver or _default_key_resolver
        try:
            resolved = resolver(name)
        except UpstoxGlobalError:
            raise
        except Exception as exc:
            raise UpstoxGlobalError(
                f"unknown global instrument: {text}"
            ) from exc
        if not resolved:
            raise UpstoxGlobalError(f"unknown global instrument: {text}")
        return str(resolved)

    def _record_for(self, name_or_key: Any) -> Mapping[str, Any] | None:
        text = str(name_or_key or "").strip()
        if not text:
            return None
        resolver = self._record_resolver or _default_record_resolver
        try:
            record = resolver(text)
        except Exception as exc:  # noqa: BLE001 - a broken table is an upstream error
            raise UpstoxGlobalError(
                f"could not resolve global instrument record: {text}"
            ) from exc
        return record if isinstance(record, Mapping) else None

    def _latency_seconds(self, name_or_key: Any) -> float:
        """The instrument's advertised feed delay, never our round-trip time."""
        record = self._record_for(name_or_key)
        seconds = parse_latency_seconds(record.get("latency") if record else None)
        return DEFAULT_LATENCY_SECONDS if seconds is None else seconds

    def _request(
        self, path: str, *, params: Mapping[str, Any] | None = None
    ) -> tuple[Mapping[str, Any], float]:
        started = time.monotonic()
        try:
            response = self.client.get(
                f"{self._base_url}{path}",
                params=dict(params) if params else None,
                headers=self._headers(),
                timeout=self._timeout,
            )
        except httpx.HTTPError as exc:
            raise UpstoxGlobalTransportError(
                f"Upstox request failed: {type(exc).__name__}"
            ) from exc

        latency = max(0.0, time.monotonic() - started)
        try:
            status = int(getattr(response, "status_code", 0) or 0)
        except (TypeError, ValueError):
            status = 0

        if status in (401, 403):
            raise UpstoxGlobalAuthError(
                f"Upstox authentication failed (HTTP {status})",
                status_code=status,
            )
        if status == 429:
            raise UpstoxGlobalRateLimitError(
                "Upstox rate limit exceeded (HTTP 429)",
                status_code=status,
                retry_after=_retry_after(response),
            )
        if status >= 400:
            raise UpstoxGlobalError(
                f"Upstox request failed (HTTP {status})", status_code=status
            )

        try:
            payload = response.json()
        except Exception as exc:  # noqa: BLE001 - a broken body is an upstream error
            raise UpstoxGlobalError("Upstox returned a non-JSON response") from exc
        if not isinstance(payload, Mapping):
            raise UpstoxGlobalError("Upstox returned an unexpected payload")

        state = payload.get("status")
        if state not in (None, "success"):
            detail = payload.get("message") or payload.get("errors") or state
            raise UpstoxGlobalError(
                f"Upstox API error: {str(detail)[:200]}"
            )

        data = payload.get("data")
        if not isinstance(data, Mapping) or not data:
            raise UpstoxGlobalNoDataError("Upstox response contained no data")
        return data, latency

    def _envelope(
        self,
        *,
        latency_seconds: float,
        request_seconds: float,
        as_of: str,
        **payload: Any,
    ) -> dict[str, Any]:
        out: dict[str, Any] = {
            "source": self.source,
            "latency_seconds": round(float(latency_seconds), 3),
            "request_ms": round(float(request_seconds) * 1000.0, 3),
            "as_of": as_of,
        }
        out.update(payload)
        return out

    def _fetch_quotes(self, path: str, keys: Any) -> dict[str, Any]:
        resolved = [self._resolve_key(key) for key in _as_key_list(keys)]
        data, request_seconds = self._request(
            path, params={"instrument_key": ",".join(resolved)}
        )
        quotes = _map_quotes_to_keys(_parse_quotes(data), resolved)
        now = self._now()
        return {
            key: self._envelope(
                # Advertised feed delay per instrument, not our round-trip.
                latency_seconds=self._latency_seconds(key),
                request_seconds=request_seconds,
                # Prefer Upstox's own timestamp (normalized to UTC).
                as_of=entry.get("timestamp") or now,
                quote=entry,
            )
            for key, entry in quotes.items()
        }

    def _fetch_candles(self, path: str, key: str) -> dict[str, Any]:
        data, request_seconds = self._request(path)
        candles = _parse_candles(data.get("candles"))
        return self._envelope(
            latency_seconds=self._latency_seconds(key),
            request_seconds=request_seconds,
            as_of=candles[-1]["timestamp"],
            candles=candles,
        )

    # -- public API -------------------------------------------------------

    def fetch_global_ltp(self, keys: Any) -> dict[str, Any]:
        """Last traded price for one or more global instruments."""
        return self._fetch_quotes(LTP_PATH, keys)

    def fetch_global_quotes(self, keys: Any) -> dict[str, Any]:
        """Full market quote for one or more global instruments."""
        return self._fetch_quotes(QUOTES_PATH, keys)

    def fetch_global_intraday(self, key: Any, interval: Any) -> dict[str, Any]:
        """Today's intraday candles for one global instrument."""
        resolved = self._resolve_key(key)
        encoded = urllib.parse.quote(resolved, safe="")
        return self._fetch_candles(
            f"{INTRADAY_PATH}/{encoded}/{_interval_path(interval)}", resolved
        )

    def fetch_global_history(
        self,
        key: Any,
        interval: Any,
        from_: Any = None,
        to: Any = None,
        *,
        from_date: Any = None,
        to_date: Any = None,
    ) -> dict[str, Any]:
        """Historical candles for one global instrument.

        ``from``/``to`` are Python keywords, so the positional parameters are
        named ``from_``/``to``; ``from_date``/``to_date`` are accepted aliases.
        The V3 path orders the dates ``<to>/<from>``.
        """
        start = _date_str(from_date if from_date is not None else from_)
        end = _date_str(to_date if to_date is not None else to)
        resolved = self._resolve_key(key)
        encoded = urllib.parse.quote(resolved, safe="")
        return self._fetch_candles(
            f"{HISTORICAL_PATH}/{encoded}/{_interval_path(interval)}/{end}/{start}",
            resolved,
        )

    def candles(
        self,
        key: Any,
        interval: Any = "1d",
        lookback: Any = DEFAULT_LOOKBACK,
    ) -> pd.DataFrame:
        """OHLCV frame for the US chart chain.

        The chart chain calls ``candles(instrument_key, timeframe)`` and only
        checks ``frame.empty``; the normalized envelope metadata
        (``source``/``latency_seconds``/``request_ms``/``as_of``) travels in
        ``frame.attrs``. Historical candles cover the lookback window and,
        because the window always ends today, today's intraday tape is spliced
        in (intraday wins on a duplicate timestamp). An intraday fetch is also
        the fallback when the historical leg has no data.
        """
        now = self._clock()
        start, end = _lookback_window(interval, lookback, now=now)
        resolved = self._resolve_key(key)
        try:
            envelope = self.fetch_global_history(resolved, interval, start, end)
        except UpstoxGlobalNoDataError:
            envelope = self.fetch_global_intraday(resolved, interval)
        else:
            try:
                live = self.fetch_global_intraday(resolved, interval)
            except UpstoxGlobalError:
                # The optional live leg must not discard usable history.
                live = None
            if live is not None:
                envelope = _merge_candle_envelopes(envelope, live)

        frame = pd.DataFrame(envelope["candles"])
        frame["timestamp"] = pd.to_datetime(frame["timestamp"], utc=True)
        frame = frame.set_index("timestamp").sort_index()
        frame = frame[~frame.index.duplicated(keep="last")]
        columns = [
            column
            for column in ("open", "high", "low", "close", "volume", "oi")
            if column in frame.columns
        ]
        frame = frame[columns].apply(pd.to_numeric, errors="coerce")
        frame = frame.dropna(subset=["open", "high", "low", "close"])
        if frame.empty:
            raise UpstoxGlobalNoDataError("Upstox returned no usable candles")
        frame.index.name = "timestamp"
        frame.attrs.update(
            source=envelope["source"],
            latency_seconds=self._latency_seconds(resolved),
            request_ms=envelope.get("request_ms", 0.0),
            as_of=envelope["as_of"],
        )
        return frame


# ---------------------------------------------------------------------------
# Module-level convenience wrappers
# ---------------------------------------------------------------------------


def _provider_call(
    method: str,
    args: tuple[Any, ...] = (),
    method_kwargs: Mapping[str, Any] | None = None,
    *,
    provider: UpstoxGlobalProvider | None = None,
    **provider_kwargs: Any,
) -> Any:
    """Run ``method`` on a fresh provider (or an injected one)."""
    instance = provider or UpstoxGlobalProvider(**provider_kwargs)
    try:
        result = getattr(instance, method)(*args, **dict(method_kwargs or {}))
    finally:
        if provider is None and provider_kwargs.get("client") is None:
            instance.close()
    return result


def fetch_global_ltp(keys: Any, **provider_kwargs: Any) -> dict[str, Any]:
    """Module-level :meth:`UpstoxGlobalProvider.fetch_global_ltp`."""
    return _provider_call("fetch_global_ltp", (keys,), **provider_kwargs)


def fetch_global_quotes(keys: Any, **provider_kwargs: Any) -> dict[str, Any]:
    """Module-level :meth:`UpstoxGlobalProvider.fetch_global_quotes`."""
    return _provider_call("fetch_global_quotes", (keys,), **provider_kwargs)


def fetch_global_intraday(
    key: Any, interval: Any, **provider_kwargs: Any
) -> dict[str, Any]:
    """Module-level :meth:`UpstoxGlobalProvider.fetch_global_intraday`."""
    return _provider_call(
        "fetch_global_intraday", (key, interval), **provider_kwargs
    )


def fetch_global_history(
    key: Any,
    interval: Any,
    from_: Any = None,
    to: Any = None,
    *,
    from_date: Any = None,
    to_date: Any = None,
    **provider_kwargs: Any,
) -> dict[str, Any]:
    """Module-level :meth:`UpstoxGlobalProvider.fetch_global_history`."""
    return _provider_call(
        "fetch_global_history",
        (key, interval, from_, to),
        {"from_date": from_date, "to_date": to_date},
        **provider_kwargs,
    )


def candles(
    key: Any,
    interval: Any = "1d",
    lookback: Any = DEFAULT_LOOKBACK,
    **provider_kwargs: Any,
) -> pd.DataFrame:
    """Module-level :meth:`UpstoxGlobalProvider.candles`."""
    return _provider_call("candles", (key, interval, lookback), **provider_kwargs)


__all__ = [
    "BASE_URL",
    "DEFAULT_LATENCY_SECONDS",
    "DEFAULT_LOOKBACK",
    "DEFAULT_TIMEOUT",
    "HISTORICAL_PATH",
    "INTRADAY_PATH",
    "LTP_PATH",
    "MAX_INTRADAY_LOOKBACK_DAYS",
    "QUOTES_PATH",
    "SYMBOL_ALIASES",
    "UpstoxGlobalAuthError",
    "UpstoxGlobalError",
    "UpstoxGlobalNoDataError",
    "UpstoxGlobalProvider",
    "UpstoxGlobalRateLimitError",
    "UpstoxGlobalTransportError",
    "candles",
    "canonical_global_symbol",
    "fetch_global_history",
    "fetch_global_intraday",
    "fetch_global_ltp",
    "fetch_global_quotes",
    "parse_latency_seconds",
]
