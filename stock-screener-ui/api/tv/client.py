"""Low-level TradingView scanner transport (raw requests + library queries).

The ``tradingview_screener`` library is still used where its query builder is
convenient; :func:`get_scanner_data` authenticates it. Raw callers use
:func:`scan_frame` / :func:`scan_raw`, which share the same URL, headers and
cookie provider.

Cookies are required: an anonymous scanner request returns delayed data
(``delayed_streaming_900``/``_600``) and is refused here — this module never
falls back to an unauthenticated request.

Never add a second scanner URL/header set elsewhere.
"""

from __future__ import annotations

import logging
import random
import threading
import time
from typing import Any, Iterable, Optional, Sequence

import requests


def __getattr__(name: str):
    if name == "pd":
        import pandas as _pd

        globals()["pd"] = _pd
        return _pd
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


from .auth import (
    get_tv_cookies,
    refresh_tv_cookies,
    tv_cookie_negative_cache_active,
)
from .columns import PRICE_COLUMNS, TEXT_COLUMNS

#: Identity of the real auth reader, used to distinguish a production negative
#: cache hit from a test seam monkeypatching ``client.get_tv_cookies``.
_AUTH_GET_TV_COOKIES = get_tv_cookies
from .status import note_update_mode

log = logging.getLogger(__name__)

_NO_COOKIES_MSG = ("TradingView cookies unavailable; refusing anonymous scanner request "
    "(anonymous feed is delayed: delayed_streaming_900/600). Configure TRADINGVIEW_COOKIES/TV_COOKIES "
    "or local browser cookie extraction (dev).")


class TvCookiesUnavailable(RuntimeError):
    """No TradingView cookies available (config fault, not transient). Subclasses RuntimeError so existing broad-except degrade layers behave identically; the HTTP layer maps it to 503."""


def _required_cookies():
    jar = get_tv_cookies()
    if jar:
        return jar
    # Respect the auth negative cache: once an extraction attempt failed,
    # repeated scans must not force env/browser extraction again. Only an
    # explicit 401/403 (handled in _post_with_retries) forces a refresh.
    # A monkeypatched reader (tests) always gets its legacy refresh-once call.
    if get_tv_cookies is not _AUTH_GET_TV_COOKIES or not tv_cookie_negative_cache_active():
        jar = refresh_tv_cookies()
    if not jar:
        raise TvCookiesUnavailable(_NO_COOKIES_MSG)
    return jar


SCANNER_URL = "https://scanner.tradingview.com/{market}/scan"
REQUEST_TIMEOUT = 40
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Content-Type": "application/json",
    "Origin": "https://www.tradingview.com",
    "Referer": "https://www.tradingview.com/",
    "Accept": "application/json",
}

#: Public market key -> scanner URL segment.
MARKETS: dict[str, str] = {
    "india": "india",
    "usa": "america",
    "america": "america",
    "global": "global",
    "futures": "futures",
}

#: Auth failures get exactly one forced cookie refresh + one retry.
AUTH_STATUSES = frozenset({401, 403})
#: Bounded retry budget for 429 / 5xx, excluding the initial attempt.
MAX_TRANSPORT_RETRIES = 2
_BACKOFF_BASE_SEC = 0.5
_BACKOFF_CAP_SEC = 8.0

#: requests.Session is not thread-safe: each thread owns its own pooled session.
_tls = threading.local()
#: Test seams -- monkeypatchable without sleeping or depending on wall-clock jitter.
_sleep = time.sleep
_jitter = random.uniform
_REQUESTS_POST = requests.post


def resolve_market(market: str) -> str:
    """Map a caller's market key to the scanner URL segment."""
    key = str(market or "").strip().lower()
    segment = MARKETS.get(key)
    if not segment:
        raise ValueError(
            f"Unknown market {market!r}. Use one of: india, usa, global, futures."
        )
    return segment


def _get_session() -> requests.Session:
    """Return this thread's session, creating it on first use."""
    session = getattr(_tls, "session", None)
    if session is None:
        session = requests.Session()
        _tls.session = session
    return session


def _sync_session_cookies(session, jar) -> bool:
    """Install ``jar`` on a real session cookie jar; False if unsupported."""
    cookies = getattr(session, "cookies", None)
    if cookies is None or not hasattr(cookies, "clear") or not hasattr(cookies, "update"):
        return False
    try:
        current = cookies.get_dict() if hasattr(cookies, "get_dict") else dict(cookies)
        desired = dict(jar)
    except Exception:
        current = None
        desired = None
    if desired is not None and current == desired:
        return True
    try:
        cookies.clear()
        cookies.update(desired if desired is not None else jar)
    except Exception:
        return False
    return True


def _send(url: str, kwargs: dict[str, Any]):
    """POST via the thread-local pooled session.

    Real sessions own the cookie jar (installed once per jar change), so the
    per-request ``cookies=`` merge is skipped. Injected ``requests.post`` and
    cookie-less fake sessions keep the legacy kwargs shape for test seams.
    """
    request_kwargs = dict(kwargs)
    if requests.post is not _REQUESTS_POST:
        return requests.post(url, **request_kwargs)
    session = _get_session()
    jar = request_kwargs.get("cookies")
    if jar is not None and _sync_session_cookies(session, jar):
        request_kwargs.pop("cookies", None)
    return session.post(url, **request_kwargs)


def _post(url: str, **kwargs):
    """POST through the pooled session, honouring an injected ``requests.post``.

    Existing patch points replace ``requests.post`` wholesale (no network in
    tests). Production uses one session per thread for connection reuse; a
    session must never be shared across threads.
    """
    if requests.post is not _REQUESTS_POST:
        return requests.post(url, **kwargs)
    return _get_session().post(url, **kwargs)


def _backoff_delay(attempt: int) -> float:
    """Full-jitter exponential delay for retry ``attempt`` (1-based)."""
    ceiling = min(_BACKOFF_BASE_SEC * 2 ** (attempt - 1), _BACKOFF_CAP_SEC)
    return float(_jitter(0.0, ceiling))


def _drop_session_cookies() -> None:
    """Clear this thread's session jar so a refreshed cookie set takes effect."""
    jar = getattr(getattr(_tls, "session", None), "cookies", None)
    if jar is not None and hasattr(jar, "clear"):
        jar.clear()


def _raise_auth_exhausted(resp):
    """Raise the final auth error and mark it as already retried by transport."""
    try:
        resp.raise_for_status()
    except requests.HTTPError as exc:
        try:
            setattr(exc, "_tv_auth_retried", True)
        except Exception:
            pass
        raise
    status = getattr(resp, "status_code", "unknown")
    exc = requests.HTTPError(
        f"Market data provider returned HTTP {status}. Retry shortly.",
        response=resp,
    )
    try:
        setattr(exc, "_tv_auth_retried", True)
    except Exception:
        pass
    raise exc


def _post_with_retries(url: str, kwargs: dict[str, Any]):
    """POST with bounded auth/transport retries. Never logs request cookies."""
    auth_retried = False
    transport_retries = 0
    while True:
        resp = _send(url, kwargs)
        status = getattr(resp, "status_code", None)
        if not isinstance(status, int) or status < 400:
            return resp
        if status in AUTH_STATUSES:
            if auth_retried:
                _raise_auth_exhausted(resp)
            auth_retried = True
            refreshed = refresh_tv_cookies() or get_tv_cookies()
            if not refreshed:
                raise TvCookiesUnavailable(_NO_COOKIES_MSG)
            _drop_session_cookies()
            kwargs["cookies"] = refreshed
            continue
        if status == 429 or 500 <= status <= 599:
            if transport_retries >= MAX_TRANSPORT_RETRIES:
                resp.raise_for_status()
            transport_retries += 1
            _sleep(_backoff_delay(transport_retries))
            continue
        # Validation and other 4xx responses are deterministic: surface them.
        resp.raise_for_status()


def scan_raw(
    market: str,
    body: dict[str, Any],
    *,
    timeout: int = REQUEST_TIMEOUT,
    headers: Optional[dict[str, str]] = None,
):
    """POST a raw scanner body with required auth cookies.

    Raises ``RuntimeError`` (without calling the transport) when no cookies
    are available; an anonymous request is never made.
    """
    url = SCANNER_URL.format(market=resolve_market(market))
    kwargs: dict[str, Any] = {
        "json": body,
        "headers": headers or HEADERS,
        "timeout": timeout,
        "cookies": _required_cookies(),
    }
    return _post_with_retries(url, kwargs)


def coerce_numeric(df: pd.DataFrame) -> pd.DataFrame:
    """Coerce every non-text scanner column to numeric (nulls stay NaN)."""
    import pandas as pd

    for col in df.columns:
        if col not in TEXT_COLUMNS and not pd.api.types.is_numeric_dtype(df[col]):
            df[col] = pd.to_numeric(df[col], errors="coerce")
    return df


def add_symbol(df: pd.DataFrame) -> pd.DataFrame:
    """Attach a ``sym`` column (ticker without exchange prefix)."""
    if "name" in df.columns:
        df = df.assign(sym=df["name"].astype(str).str.split(":").str[-1])
    return df


def scan_frame(
    market: str,
    *,
    columns: Optional[Sequence[str]] = None,
    filters: Optional[Sequence[dict]] = None,
    sort: Optional[str] = None,
    order: str = "desc",
    limit: int = 500,
    tickers: Optional[Iterable[str]] = None,
    markets: Optional[Sequence[str]] = None,
    body_extra: Optional[dict[str, Any]] = None,
    timeout: int = REQUEST_TIMEOUT,
) -> pd.DataFrame:
    """Run one scanner query and return a tidy numeric DataFrame.

    ``markets`` overrides the body's market list (e.g. the GLOBAL country
    list); the URL still uses ``market``.
    """
    body: dict[str, Any] = {
        "markets": list(markets) if markets else [resolve_market(market)],
        "symbols": {"tickers": list(tickers or []), "query": {"types": []}},
        "columns": list(columns or PRICE_COLUMNS),
        "range": [0, int(limit)],
        "ignore_unknown_fields": True,
    }
    if filters:
        body["filter"] = list(filters)
    if sort:
        body["sort"] = {"sortBy": sort, "sortOrder": order}
    if body_extra:
        body.update(body_extra)

    resp = scan_raw(market, body, timeout=timeout)
    resp.raise_for_status()
    payload = resp.json()
    columns = list(body["columns"])
    width = len(columns)
    rows = []
    for item in payload.get("data", []) or []:
        values = item.get("d") or []
        if len(values) == width:
            rows.append(values)
        elif len(values) < width:
            rows.append(list(values) + [float("nan")] * (width - len(values)))
        else:
            rows.append(list(values)[:width])
    import pandas as pd

    df = pd.DataFrame(rows, columns=columns)
    df = coerce_numeric(df)
    note_update_mode(df)
    return df


def _is_library_query(query) -> bool:
    """True only for the vendored ``tradingview_screener.Query`` type."""
    try:
        from tradingview_screener.query import Query as LibraryQuery
    except Exception:
        return False
    return isinstance(query, LibraryQuery)


def get_scanner_data(query):
    """Run a ``tradingview_screener.Query`` with required auth cookies.

    Raises ``RuntimeError`` when no cookies are available; an anonymous
    request is never made. Real library queries are routed through the same
    thread-local pooled session as raw scans; lightweight test/double query
    objects keep receiving the ``cookies=`` kwarg contract.
    """
    cookies = _required_cookies()
    if _is_library_query(query):
        def _transport(url: str, **kwargs):
            request_kwargs = dict(kwargs)
            request_kwargs["cookies"] = cookies
            return _send(url, request_kwargs)

        result = query.get_scanner_data(_post=_transport)
    else:
        result = query.get_scanner_data(cookies=cookies)
    frame = result[1] if isinstance(result, tuple) and len(result) > 1 else result
    note_update_mode(frame)
    return result
