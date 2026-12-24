"""
Broker-agnostic order-flow feed adapters.

Each adapter turns a broker's raw WebSocket messages into the SAME normalized
tick shape the rest of the pipeline already consumes (journal, signal engine,
recorder, UI). Adding a broker means adding one subclass and registering it.

Normalized tick ``data`` shape:
    {
      "ltp": float, "volume": float, "vwap": float, "ltt": int(ms),
      "ltq": float, "cp": float, "tbq": float, "tsq": float,
      "oi": float, "iv": float, "greeks": dict | None,
      "day": {"open","high","low","close","volume"} | None,
      "depth": {"buy": [{"price","quantity","orders"}], "sell": [...]},
      # optional — present only when the feed supplies them (no defaults):
      "52w_high": float, "52w_low": float,   # 52-week band (e.g. Fyers eq.yh/yl)
      "ticksize": float,                     # minimum price increment
    }

    Depth levels may also carry ``"num"`` next to ``"orders"`` when the feed
    reports a distinct per-level count (Fyers TBT ``MarketLevel.num``); it is
    attached by the adapter after :func:`make_depth` filtering, so levels
    without it keep the exact ``{price, quantity, orders}`` shape.
"""

import re
from abc import ABC, abstractmethod
from typing import Callable, Optional

TickCallback = Callable[[str, dict], None]

_REGISTRY: dict[str, type] = {}

#: Substrings that mean the broker rejected our session — retrying will not
#: help, the user has to re-authenticate.
AUTH_ERROR_HINTS = (
    "401",
    "403",
    "forbidden",
    "unauthorized",
    "invalid token",
    "token expired",
    "token is expired",
    "authentication failed",
    "auth failed",
    "session expired",
    "no access token",
)

#: Broker SDKs append the raw HTTP response between these markers, including
#: ``set-cookie`` values and ``cf-ray`` ids. That is credential-adjacent and
#: must never reach logs or the browser.
_ERROR_BLOB_MARKERS = ("-+-+-", "b'", 'b"')


def strip_error_noise(message: object, limit: int = 200) -> str:
    """Collapse a broker SDK error into one short, safe line.

    Drops the raw HTTP response dump (headers, Set-Cookie, cf-ray, bytes repr)
    and any opaque tail, so neither the log nor the UI can leak it.
    """
    text = str(message or "").replace("\n", " ").replace("\r", " ")
    for marker in _ERROR_BLOB_MARKERS:
        if marker in text:
            text = text.split(marker)[0]
    return re.sub(r"\s+", " ", text).strip()[:limit]


def is_auth_error(message: object) -> bool:
    lowered = str(message or "").lower()
    return any(hint in lowered for hint in AUTH_ERROR_HINTS)


#: A delimited blob or a bare header/cookie assignment.
_BLOB_RE = re.compile(re.escape("-+-+-") + r".*" + re.escape("-+-+-"), re.S)
_HEADER_RE = re.compile(
    r"(?i)(set-cookie|__cf_bm|_cfuvid|cf-ray|cf-cache-status|authorization|"
    r"access_token|refresh_token|id_token|bearer|x-api-key|api[_-]?key|client_secret|"
    r"sessionid_sign|sessionid|csrftoken|password|passwd|auth[_-]?token)"
    r"(['\"]?\s*[:=]\s*['\"]?)[^\s,;&}'\"]+"
)
#: A full ``Cookie:``/``Set-Cookie:`` header line (quoted dict-repr form
#: included). ``_HEADER_RE`` only redacts the first pair, so unknown cookie
#: names after it would stay in clear text; here every pair is redacted and
#: non-pair prose is kept.
_COOKIE_HEADER_RE = re.compile(r"(?i)(set-cookie|cookie)(['\"]?\s*:\s*)([^\r\n]+)")
#: One ``name=value`` cookie pair inside a cookie header value. Quotes are
#: excluded so a surrounding quoted repr keeps its delimiters.
_COOKIE_PAIR_RE = re.compile(r"([^\s=;'\"]+)=([^;\s'\"]+)")

#: A bare JWT/JWS (or JWE): dot-separated base64url segments whose header
#: starts with ``eyJ`` (``{"``). Cookie values, exception reprs and JSON
#: fields carry them with no ``Bearer``/``token=`` context to anchor on.
_JWT_RE = re.compile(
    r"(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]+){1,4}"
)
#: Provider keys that are self-identifying (OpenAI-style ``sk-``).
_SK_KEY_RE = re.compile(r"\bsk-[A-Za-z0-9_-]{16,}")
#: ``NAME=value`` assignments for env/config-style credentials
#: (``UPSTOX_ANALYTICS_TOKEN=…``, ``OPENROUTER_API_KEY=…``).
#: Uppercase on purpose: env/config names are written uppercase, and the
#: case-insensitive form ate the rest of a URL after ``access_token=…``.
_ENV_SECRET_RE = re.compile(
    r"\b([A-Z0-9_]*(?:TOKEN|SECRET(?:_ID|_KEY)?|API_KEY|PASSWORD))"
    r"\s*=\s*[^\s,;'\"&]+"
)


#: ``Bearer <token>`` must be redacted before the header regex runs: that
#: regex stops at the space after the scheme, so ``Authorization: Bearer
#: <token>`` kept the token in clear text. The token charset excludes
#: brackets, so an already-redacted ``Bearer [redacted]`` never re-matches —
#: which keeps this idempotent and lets the ``log_redaction`` wrapper's
#: Bearer pre-pass compose as a no-op here.
_BEARER_TOKEN_RE = re.compile(r"(?i)\b(Bearer)\s+[A-Za-z0-9._~+/=\-]+")
#: The header regex then consumes the scheme word itself
#: (``Authorization: Bearer [redacted]`` -> ``Authorization: [redacted]
#: [redacted]``); collapse that doubled placeholder back to one.
_DOUBLED_REDACTED_RE = re.compile(r"(\[redacted\])(\s+\1)+")
#: Bare tokens in a URL query string. Uvicorn access logs include the
#: WebSocket handshake query, and browsers put the app JWT there because the
#: WebSocket API cannot set an Authorization header (``?token=`` on the nifty
#: and fyers streams). Only ``?``/``&``-anchored parameters match, so prose
#: like "token=unknown" is left alone.
_QUERY_TOKEN_RE = re.compile(
    r"(?i)([?&](?:token|access_token|refresh_token|id_token|api_key|apikey|access_key|"
    r"client_secret|secret|password|auth_code|signature|sig)=)[^&\s\"'#]+"
)


def _redact_cookie_header(match: re.Match) -> str:
    value = _COOKIE_PAIR_RE.sub(r"\1=[redacted]", match.group(3))
    return f"{match.group(1)}{match.group(2)}{value}"


def redact_sensitive(text: object) -> str:
    """Remove credential-adjacent values, keeping the rest of the line.

    Used as a logging filter because broker/transport libraries (``websockets``,
    the Fyers SDK) log the raw HTTP handshake themselves — those lines never
    pass through our error handling, so only a filter can catch them.
    """
    out = str(text or "")
    out = _BEARER_TOKEN_RE.sub(r"\1 [redacted]", out)
    out = _BLOB_RE.sub(" [redacted] ", out)
    out = _COOKIE_HEADER_RE.sub(_redact_cookie_header, out)
    out = _HEADER_RE.sub(r"\1\2[redacted]", out)
    out = _QUERY_TOKEN_RE.sub(r"\1[redacted]", out)
    out = _JWT_RE.sub("[redacted]", out)
    out = _SK_KEY_RE.sub("[redacted]", out)
    out = _ENV_SECRET_RE.sub(r"\1=[redacted]", out)
    out = re.sub(r"\s+", " ", out).strip()
    return _DOUBLED_REDACTED_RE.sub(r"\1", out)


#: How each broker is written in user-facing text.
_BROKER_DISPLAY_NAMES = {
    "upstox": "Upstox",
    "fyers": "Fyers",
    "fyers_tbt": "Fyers TBT",
}


def broker_display_name(broker: object) -> str:
    key = str(broker or "").strip().lower()
    if key in _BROKER_DISPLAY_NAMES:
        return _BROKER_DISPLAY_NAMES[key]
    return key.replace("_", " ").title() or "Broker"


#: Output shape of :func:`sanitize_adapter_error`, used to stay idempotent.
_ACTIONABLE_RE = re.compile(r"session expired or rejected.*?Reconnect .*? in Settings", re.S)


def _readable(broker: str, text: str) -> str:
    """Keep dict/list reprs from being the first thing the UI renders.

    A bare ``{'code': ...}`` or ``['...']`` reads as noise (and can look like a
    broken payload), so name the broker in front of it.
    """
    text = (text or "").strip()
    if text[:1] in "{[":
        return f"{broker_display_name(broker)}: {text}"
    return text


def sanitize_adapter_error(broker: str, error: object, limit: int = 200) -> str:
    """One safe, actionable line for any adapter error.

    Auth failures get an instruction instead of a status code, because the
    status code alone left the UI showing a dead feed with no way forward.
    Credential-adjacent values (Bearer tokens, cookies, header dumps) are
    redacted here too: truncating at the blob markers alone missed tokens that
    arrived without the ``-+-+-`` wrapper.

    Idempotent: adapters sanitize before the hub/bridge sees the text, and
    re-wrapping that output produced a nested "session expired (...) Reconnect
    ..." inside another copy of itself.
    """
    raw = str(error or "")
    if _ACTIONABLE_RE.search(raw):
        return _readable(broker, redact_sensitive(strip_error_noise(error, limit=400)))

    detail = _readable(broker, redact_sensitive(strip_error_noise(error, limit)))
    if is_auth_error(f"{raw} {detail}"):
        name = broker_display_name(broker)
        return (
            f"{name} session expired or rejected"
            f"{f' ({detail})' if detail else ''}. "
            f"Reconnect {name} in Settings → Brokers, then restart the feed."
        )
    return detail or f"{broker} feed error"


def register_adapter(cls: type) -> type:
    """Class decorator adding an adapter to the registry by its ``name``."""
    _REGISTRY[cls.name] = cls
    return cls


def get_adapter(name: str) -> Optional[type]:
    return _REGISTRY.get(name)


def available_adapters() -> list[str]:
    return sorted(_REGISTRY)


def make_depth(levels: list[dict]) -> list[dict]:
    """Normalize one side's levels to ``[{price, quantity, orders}]``."""
    out: list[dict] = []
    for level in levels or []:
        price = float(level.get("price") or 0.0)
        qty = float(level.get("quantity") or 0.0)
        if price > 0 and qty > 0:
            out.append(
                {
                    "price": price,
                    "quantity": qty,
                    "orders": int(level.get("orders") or 0),
                }
            )
    return out


class OrderFlowAdapter(ABC):
    """Base class for a broker's live order-flow feed.

    Subclasses declare the connection/depth capabilities and implement
    :meth:`normalize`. Connection lifecycle (``connect``/``disconnect``) is
    broker-specific and may be overridden; the default raises so subclasses are
    explicit about it.
    """

    name: str = "base"
    depth_levels: int = 5
    max_symbols_per_connection: int = 2000
    max_connections: int = 5
    #: whether per-level resting order counts are available
    has_order_counts: bool = False

    @abstractmethod
    def normalize(self, raw: dict) -> list[tuple[str, dict]]:
        """Map one raw broker message to ``[(broker_symbol, tick_data), ...]``.

        Unknown / non-market messages return an empty list.
        """
        raise NotImplementedError

    def connect(self, symbols, on_tick: TickCallback, on_error=None) -> None:
        """Open the feed and stream normalized ticks (broker-specific)."""
        raise NotImplementedError(f"{self.name} adapter does not implement connect()")

    def disconnect(self) -> None:
        """Tear down the feed (broker-specific)."""
        raise NotImplementedError(f"{self.name} adapter does not implement disconnect()")

    def broker_symbol(self, symbol: str) -> str:
        """Map an app symbol to this broker's symbol format (default: identity)."""
        return symbol

    def subscribe_symbol(self, symbol: str) -> bool:
        """Add one symbol to an already-connected feed.

        Returns ``True`` when the symbol now streams on the existing connection.
        The default refuses, which tells callers to open a new connection; feeds
        that share process-global socket state (Fyers) must override this rather
        than let a second connection exist.
        """
        raise NotImplementedError(f"{self.name} adapter cannot add symbols in place")

    def capabilities(self) -> dict:
        return {
            "name": self.name,
            "depth_levels": self.depth_levels,
            "max_symbols_per_connection": self.max_symbols_per_connection,
            "max_connections": self.max_connections,
            "has_order_counts": self.has_order_counts,
        }
