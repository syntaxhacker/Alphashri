"""SSRF guards for fetching user-supplied news article URLs.

Pure stdlib so the scraper module stays usable standalone and in tests.
Arbitrary public news hosts keep working: there is no domain allowlist.
Instead every URL (initial and each redirect hop) must use http/https,
carry no userinfo, and resolve only to globally routable addresses.

Known residual: validation resolves DNS, then the HTTP client resolves
again when connecting. A rebinding hostname (TTL-0 records flip-flopping
between public and private answers) could pass validation and still
connect to a private address on the client's own lookup. Pinning the
connection to the validated IP (Host/SNI preserved) is not offered by
the scrapling/curl_cffi fetcher shape used here, so this TOCTOU window
is documented rather than claimed closed.
"""

import ipaddress
import re
import socket
from urllib.parse import urlparse

ALLOWED_SCHEMES = frozenset({"http", "https"})
MAX_REDIRECTS = 3
FETCH_TIMEOUT_SEC = 30
MAX_RESPONSE_BYTES = 10 * 1024 * 1024
REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})
ALLOWED_CONTENT_TYPES = frozenset({
    "text/html",
    "application/xhtml+xml",
    "text/plain",
})
# Prefix carried in fetch_article_content()'s error dict so the API layer
# can answer 400 (policy rejection) instead of 500 (upstream failure).
BLOCKED_ERROR_PREFIX = "Blocked URL:"

_NUMERIC_LABEL = re.compile(r"^(0x[0-9a-fA-F]+|\d+)$")


class SsrfBlockedError(ValueError):
    """Raised when a URL or response violates the fetch policy."""


def default_resolver(host, port):
    """Resolve ``host`` to every A/AAAA address via the system resolver."""
    infos = socket.getaddrinfo(host, port, socket.AF_UNSPEC, socket.SOCK_STREAM)
    return sorted({info[4][0] for info in infos})


def _is_public_ip(ip_text):
    try:
        ip = ipaddress.ip_address(ip_text)
    except ValueError:
        return False
    # IPv4-mapped IPv6 (::ffff:127.0.0.1) must be judged by its v4 peer.
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return bool(
        ip.is_global
        and not ip.is_private
        and not ip.is_loopback
        and not ip.is_link_local
        and not ip.is_multicast
        and not ip.is_reserved
        and not ip.is_unspecified
    )


def _literal_ip(host):
    try:
        return ipaddress.ip_address(host)
    except ValueError:
        return None


def _looks_like_obfuscated_ip(host):
    # 2130706433 / 0x7f000001 / 0177.0.0.1: curl and inet_aton accept these
    # spellings of an IP, so any all-numeric host that is not already a
    # canonical IP literal is rejected instead of handed to the resolver.
    labels = host.split(".")
    return len(labels) <= 4 and all(_NUMERIC_LABEL.match(label) for label in labels)


def validate_public_url(url, resolver=None):
    """Return the parsed URL if it is fetchable, else raise SsrfBlockedError.

    ``resolver`` is injectable for tests: callable(host, port) -> iterable
    of IP strings. Fail-closed: any resolution error rejects the URL.
    """
    if not url or not isinstance(url, str):
        raise SsrfBlockedError("Blocked URL: missing URL")
    parsed = urlparse(url.strip())
    if parsed.scheme.lower() not in ALLOWED_SCHEMES:
        raise SsrfBlockedError(
            f"{BLOCKED_ERROR_PREFIX} scheme {parsed.scheme!r} is not http/https"
        )
    if parsed.username or parsed.password:
        raise SsrfBlockedError(f"{BLOCKED_ERROR_PREFIX} embedded credentials are not allowed")
    host = parsed.hostname
    if not host:
        raise SsrfBlockedError(f"{BLOCKED_ERROR_PREFIX} missing host")
    host = host.lower().rstrip(".")
    if host == "localhost" or host.endswith(".localhost"):
        raise SsrfBlockedError(f"{BLOCKED_ERROR_PREFIX} localhost is not a public host")

    literal = _literal_ip(host)
    if literal is not None:
        if not _is_public_ip(host):
            raise SsrfBlockedError(f"{BLOCKED_ERROR_PREFIX} IP literal {host} is not public")
        return parsed
    if _looks_like_obfuscated_ip(host):
        raise SsrfBlockedError(f"{BLOCKED_ERROR_PREFIX} non-canonical IP host {host!r}")

    try:
        port = parsed.port
    except ValueError as exc:
        raise SsrfBlockedError(f"{BLOCKED_ERROR_PREFIX} invalid port") from exc
    if port is None:
        port = 443 if parsed.scheme.lower() == "https" else 80

    resolve = resolver or default_resolver
    try:
        ips = list(resolve(host, port))
    except Exception as exc:
        raise SsrfBlockedError(f"{BLOCKED_ERROR_PREFIX} cannot resolve host {host!r}") from exc
    if not ips:
        raise SsrfBlockedError(f"{BLOCKED_ERROR_PREFIX} host {host!r} resolved to no addresses")
    for ip_text in ips:
        if not _is_public_ip(ip_text):
            raise SsrfBlockedError(
                f"{BLOCKED_ERROR_PREFIX} host {host!r} resolves to non-public IP {ip_text}"
            )
    return parsed


def header_value(headers, name):
    """Case-insensitive header lookup over plain dicts and header mappings."""
    if not headers:
        return None
    try:
        items = headers.items()
    except AttributeError:
        return None
    wanted = name.lower()
    for key, value in items:
        if str(key).lower() == wanted:
            return value
    return None


def check_response_policy(response, max_bytes=MAX_RESPONSE_BYTES):
    """Reject oversize or non-HTML responses before any parsing happens."""
    length = header_value(getattr(response, "headers", None), "Content-Length")
    if length is not None:
        try:
            declared = int(str(length).strip())
        except ValueError:
            declared = None
        if declared is not None and declared > max_bytes:
            raise SsrfBlockedError(
                f"{BLOCKED_ERROR_PREFIX} response too large ({declared} bytes)"
            )
    content_type = header_value(getattr(response, "headers", None), "Content-Type")
    if content_type:
        media_type = str(content_type).split(";")[0].strip().lower()
        if media_type and media_type not in ALLOWED_CONTENT_TYPES:
            raise SsrfBlockedError(
                f"{BLOCKED_ERROR_PREFIX} unsupported content type {media_type!r}"
            )
    body = getattr(response, "body", None)
    if body is not None:
        try:
            size = len(body)
        except TypeError:
            size = None
        if size is not None and size > max_bytes:
            raise SsrfBlockedError(
                f"{BLOCKED_ERROR_PREFIX} response too large ({size} bytes)"
            )
