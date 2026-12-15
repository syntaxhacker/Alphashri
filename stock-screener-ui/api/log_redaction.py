"""
Log redaction for broker/transport errors.

Broker SDKs and the ``websockets`` library log the raw HTTP handshake
themselves::

    ERROR websocket: Handshake status 403 Forbidden -+-+- {'set-cookie':
    '__cf_bm=...', 'cf-ray': '...'} -+-+- b''

Those lines never pass through our error handling, so sanitizing adapter
errors is not enough — the values still land in the log (and, for the bridge,
were also pushed to the browser). A filter on the emitting handler is the
only place that sees those records.

Install after logging is configured (re-walkable attach:
see ``install_error_redaction``)::

    from api.log_redaction import install_error_redaction
    install_error_redaction()
"""

import logging
import re
import traceback

from api.broker_hub.adapters.base import redact_sensitive as _redact_sensitive

#: ``Bearer <token>`` must be redacted before the base patterns run: their
#: header regex stops at the space after the scheme, so
#: ``Authorization: Bearer <token>`` kept the token in clear text. The
#: ``[redacted]`` placeholder and preserved scheme casing (group 1) mirror
#: the base convention.
_BEARER_TOKEN_RE = re.compile(r"(?i)\b(Bearer)\s+[A-Za-z0-9._~+/=\-]+")
#: The base header regex then consumes the scheme word itself
#: (``Authorization: Bearer [redacted]`` -> ``Authorization: [redacted]
#: [redacted]``); collapse that doubled placeholder back to one.
_DOUBLED_REDACTED_RE = re.compile(r"(\[redacted\])(\s+\1)+")


def redact_sensitive(text: object) -> str:
    """Bearer-aware wrapper around the base redactor (see ``_BEARER_TOKEN_RE``)."""
    out = _BEARER_TOKEN_RE.sub(r"\1 [redacted]", str(text or ""))
    out = _redact_sensitive(out)
    return _DOUBLED_REDACTED_RE.sub(r"\1", out)

#: Loggers that are known to echo raw broker/transport failures.
_WATCHED_LOGGERS = (
    "websockets",
    "websocket",
    "fyers_apiv3",
    "uvicorn.error",
    "uvicorn.access",
    "uvicorn",
)


def _redact_exception_text(text: str) -> str:
    """Redact formatted traceback text without flattening its line shape.

    ``redact_sensitive`` collapses every whitespace run (the base redactor's
    ``\\s+`` -> single space), so applying it to a whole traceback turns it
    into one line. Apply the full wrapper line-by-line instead, preserving
    each line's indentation. Exception: a ``-+-+-`` blob can span lines and
    the base blob regex needs the whole span (it is DOTALL), so blob-carrying
    text goes through the wrapper whole — losing line shape there is the
    safe trade for a secret-bearing blob.
    """
    if "-+-+-" in text:
        return redact_sensitive(text)
    trailing_newline = text.endswith("\n")
    lines = []
    for line in text.splitlines():
        stripped = line.lstrip()
        if not stripped:
            lines.append(line)
            continue
        indent = line[: len(line) - len(stripped)]
        lines.append(indent + redact_sensitive(stripped))
    out = "\n".join(lines)
    return out + "\n" if trailing_newline else out


def _contains_redactable(text: str) -> bool:
    # redact_sensitive also collapses whitespace, so compare whitespace-
    # normalized forms: clean-but-irregularly-spaced text is not redactable.
    normalized = re.sub(r"\s+", " ", text).strip()
    return redact_sensitive(text) != normalized


def _exception_has_redactable(exc: BaseException) -> bool:
    """True when the exception object itself carries a redactable secret.

    The formatted traceback covers ``str(exc)`` and its chain, but a custom
    ``__str__`` can hide a secret that still sits in ``exc.args`` — readable
    by any handler inspecting ``record.exc_info[1]`` (caplog, error
    reporters). ``str``/``repr`` cover multi-arg and non-string args.
    Unstr-able exceptions fail closed (treated as redactable).
    """
    try:
        if _contains_redactable(str(exc)) or _contains_redactable(repr(exc)):
            return True
    except Exception:  # noqa: BLE001 - fail closed
        return True
    return any(
        isinstance(arg, str) and _contains_redactable(arg)
        for arg in getattr(exc, "args", ()) or ()
    )


def _redact_record_args(record: logging.LogRecord) -> bool:
    """Redact %-args in place, preserving arg shape; False if that is not enough.

    Some formatters consume ``record.args`` directly (uvicorn's
    AccessFormatter unpacks its 5-tuple), so the usual collapse to
    ``args=()`` breaks them. When every secret lives in a string arg,
    redacting the args suffices and the shape survives. Secrets baked into
    the msg template (or non-string args) fail the recomposition check and
    the caller falls back to collapsing the message.
    """
    args = record.args
    if not args:
        return False
    try:
        if isinstance(args, dict):
            new_args = {
                k: redact_sensitive(v) if isinstance(v, str) else v for k, v in args.items()
            }
        elif isinstance(args, tuple):
            new_args = tuple(redact_sensitive(a) if isinstance(a, str) else a for a in args)
        else:
            return False
        recomposed = record.msg % new_args
    except Exception:  # noqa: BLE001 - caller falls back to msg collapse
        return False
    if not isinstance(recomposed, str) or _contains_redactable(recomposed):
        return False
    record.args = new_args
    return True


class RedactBrokerErrorBlob(logging.Filter):
    """Rewrite a record's message when it carries a redactable blob."""

    def filter(self, record: logging.LogRecord) -> bool:  # noqa: A003 - stdlib name
        try:
            text = record.getMessage()
        except Exception:  # noqa: BLE001 - never break logging
            text = None
        if text is not None:
            cleaned = redact_sensitive(text)
            if cleaned != text and not _redact_record_args(record):
                # Collapse the lazy %-formatting so the rewritten value is final.
                record.msg = cleaned
                record.args = ()
        # Tracebacks are formatted by handlers *after* filters run, from
        # exc_info, so redacting msg alone leaks tokens in exception text.
        # Only a record whose exception actually carries a redactable secret
        # needs the pre-formatted redacted exc_text + exc_info=None rewrite
        # (the stdlib Formatter uses exc_text when present and never
        # re-formats exc_info): nulling exc_info unconditionally also strips
        # the shape clean records rely on — ``logger.exception`` consumers
        # such as caplog assert ``record.exc_info[0]``/``[1]``. A clean
        # exception keeps exc_info (and any existing exc_text) untouched, so
        # handlers render the clean traceback from exc_info itself.
        # Runs even when getMessage() failed above, so a broken %-format
        # cannot smuggle the traceback through unredacted.
        try:
            exc_text = getattr(record, "exc_text", None)
            exc_info = getattr(record, "exc_info", None)
            has_exc_info = bool(exc_info and exc_info[0] is not None)
            if exc_text or has_exc_info:
                dirty = bool(exc_text and _contains_redactable(exc_text))
                formatted = None
                if has_exc_info and not dirty:
                    formatted = "".join(traceback.format_exception(*exc_info))
                    dirty = _contains_redactable(formatted) or _exception_has_redactable(
                        exc_info[1]
                    )
                if dirty:
                    if exc_text:
                        record.exc_text = _redact_exception_text(exc_text)
                    else:
                        record.exc_text = _redact_exception_text(formatted or "")
                    record.exc_info = None
        except Exception:  # noqa: BLE001 - never break logging; fail closed
            try:
                if getattr(record, "exc_text", None):
                    record.exc_text = _redact_exception_text(record.exc_text)
                if getattr(record, "exc_info", None):
                    record.exc_info = None
            except Exception:  # noqa: BLE001 - never break logging
                pass
        return True


_installed = False


def _has_redactor(filterer: logging.Logger | logging.Handler) -> bool:
    return any(isinstance(f, RedactBrokerErrorBlob) for f in getattr(filterer, "filters", []))


def _add_redactor(filterer: logging.Logger | logging.Handler, flt: RedactBrokerErrorBlob) -> None:
    # Type check (not identity): a handler shared by several loggers, or left
    # filtered by an earlier install in this process, must not accumulate a
    # second instance. The filter is stateless and idempotent, so one
    # instance per handler/logger is sufficient.
    if not _has_redactor(filterer):
        filterer.addFilter(flt)


_filter_singleton: RedactBrokerErrorBlob | None = None


def _get_redaction_filter() -> RedactBrokerErrorBlob:
    global _filter_singleton
    if _filter_singleton is None:
        _filter_singleton = RedactBrokerErrorBlob()
    return _filter_singleton


def add_redaction_filter(handler: logging.Handler) -> logging.Handler:
    """Attach the redactor to a handler created after install.

    Use at first-party handler-creation sites (e.g. the ``news_poller``
    FileHandler) so coverage does not depend on creation-vs-install
    ordering. Dedupe is by type: a handler that already carries a
    ``RedactBrokerErrorBlob`` is left with exactly one. Returns the
    handler for chaining.
    """
    _add_redactor(handler, _get_redaction_filter())
    return handler


def install_error_redaction() -> None:
    """Attach the redacting filter to root + watched handlers/loggers.

    Filters on ancestor *loggers* do not run for propagated records, but handler
    filters do — so root handlers are the reliable interception point, and the
    watched loggers are filtered directly as a second line of defence.

    Also attaches to ``logging.lastResort``: when root has no handlers
    (uvicorn default, unless log-level wiring just added one for
    DEBUG/INFO), generic/``httpx``/root WARNING+ records would otherwise
    be emitted raw by lastResort. This adds no new handler (the log-level
    lane owns any conditional root handler); it only filters the existing
    fallback. Finally, every logger that already has its own handlers at
    install time gets the filter on those handlers too, closing the
    ``propagate=False`` / own-copy bypass for pre-existing handlers.

    Re-walkable: every call re-walks root handlers, ``logging.lastResort``,
    the watched loggers and ``loggerDict``; type-based dedupe keeps
    already-covered handlers at exactly one filter, so calling again after
    new handlers appear covers handlers created since the previous call —
    e.g. a root handler added by ``_configure_app_logging`` after an early
    install. First-party handler sites created after the last install must
    instead attach at creation via ``add_redaction_filter`` (the
    ``news_poller`` FileHandler does), which covers them regardless of
    ordering.

    Residual gaps: handlers created after the *last* install call without
    such a creation-site attach (third-party or future code) stay unfiltered
    until a later install re-walks, and records emitted before the first
    install are unfiltered.
    """
    global _installed
    _installed = True

    flt = _get_redaction_filter()

    root = logging.getLogger()
    for handler in root.handlers:
        add_redaction_filter(handler)

    if logging.lastResort is not None:
        add_redaction_filter(logging.lastResort)

    for name in _WATCHED_LOGGERS:
        logger = logging.getLogger(name)
        _add_redactor(logger, flt)
        for handler in logger.handlers:
            add_redaction_filter(handler)

    for logger in list(logging.Logger.manager.loggerDict.values()):
        # PlaceHolder entries have no handlers attribute.
        for handler in getattr(logger, "handlers", None) or []:
            add_redaction_filter(handler)


def _reset_for_tests() -> None:
    """Allow tests to re-install against fresh handlers."""
    global _installed, _filter_singleton
    _installed = False
    _filter_singleton = None
