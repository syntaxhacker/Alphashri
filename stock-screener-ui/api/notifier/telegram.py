"""Telegram fan-out for emitted notifier events (PLAN §3.3).

Per-user opt-in only: the recipient's ``telegram`` flag for the event type,
severity floor and ``telegram_chat_ref`` all live in the ``notifier.prefs``
effective shape (``api/notifier/router.py``). This module formats one
message and dispatches it through the existing ``trading.telegram_notifier``
transport, imported lazily. It never raises into the detector tick and never
logs the chat ref, message text, or any credential (env names only —
``TELEGRAM_BOT_TOKEN`` / ``TELEGRAM_CHAT_ID`` / ``TELEGRAM_ENABLED`` are read
by ``config.py`` / ``trading/telegram_notifier.py``, never here).

Rate-limit precedent being reused (``trading/telegram_notifier.py:34-42``):
``_MAX_MSGS_PER_MINUTE = 25`` sliding window, ``_COOLDOWN_SECONDS = 60``
per-key cooldown, ``ThreadPoolExecutor(max_workers=3)`` fire-and-forget.
Here the same numbers become a per-user sliding window plus the PLAN §3.3
per-recipient cooldown key ``notif:{user_id}:{event_type}:{entity_id}``;
the transport's own 25/min + 60 s machinery still applies downstream for
each per-user send (PLAN §3.3).

Transport contract (landed): the default transport
(``trading/telegram_notifier.py``) exposes
``send_notifier_alert(chat_id, text, *, cooldown_key)`` (or the
``(chat_id, event)`` form) and ``_send_message``/``send_alert`` with a
``chat_id`` keyword, so per-user sends dispatch. A global-only transport
(only possible via
injection/test doubles) still resolves to no sender and skips with
``transport_no_per_user_chat`` — the global bot chat never receives
per-user alerts by default (PLAN §6.3). An injected transport may be a
module-like object with those attributes, or a callable
``transport(chat_id, text, *, cooldown_key)``.

Integration (service lane, post-commit — PLAN §3.3 "fan-out is
post-commit, best-effort"): ``service._fanout_telegram_after_commit``
calls ``fanout_telegram`` once per opted-in recipient after each tick's
commit. Direct-call form::

    from api.notifier.telegram import maybe_send_telegram_for_user
    maybe_send_telegram_for_user(db, user_id, event)  # never raises
"""

from __future__ import annotations

import inspect
import logging
import threading
import time
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Mapping, Optional

logger = logging.getLogger(__name__)

try:  # single-source IST (AGENTS.md); fixed offset only if config is absent
    import config as _config

    _IST = _config.IST
except Exception:  # noqa: BLE001
    _IST = timezone(timedelta(hours=5, minutes=30), name="IST")

__all__ = [
    "MAX_TELEGRAM_PER_MINUTE",
    "TELEGRAM_COOLDOWN_SECONDS",
    "DEFAULT_TELEGRAM_MIN_SEVERITY",
    "SEVERITY_RANK",
    "TelegramResult",
    "TelegramRateLimiter",
    "format_telegram_message",
    "maybe_send_telegram",
    "maybe_send_telegram_for_user",
    "fanout_telegram",
    "reset_rate_limiter",
]

# trading/telegram_notifier.py:34-35, quoted — do not drift from them.
MAX_TELEGRAM_PER_MINUTE = 25
TELEGRAM_COOLDOWN_SECONDS = 60
# PLAN §6.3 Telegram default: off, per-user opt-in, high|critical only.
# The prefs UI enforces the same floor (telegram checkbox disabled unless
# min_severity is high/critical), so the channel floor is max(per-type, high).
DEFAULT_TELEGRAM_MIN_SEVERITY = "high"

SEVERITY_RANK = {"info": 0, "warning": 1, "high": 2, "critical": 3}
_MASK_PREFIX = "••••"  # router masks chat refs this way on GET prefs


@dataclass(frozen=True)
class TelegramResult:
    """Structured outcome: ``sent``, or ``skipped``/``error`` + machine reason."""

    status: str  # "sent" | "skipped" | "error"
    reason: Optional[str] = None
    event_type: Optional[str] = None
    user_id: Any = None
    cooldown_key: Optional[str] = None
    text: Optional[str] = None
    error_type: Optional[str] = None  # exception class name only, never its text

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "reason": self.reason,
            "event_type": self.event_type,
            "user_id": self.user_id,
            "cooldown_key": self.cooldown_key,
            "text": self.text,
            "error_type": self.error_type,
        }


class TelegramRateLimiter:
    """Per-user sliding window (25/min) + per-key cooldown (60 s), PLAN §3.3.

    ``clock`` is injectable for tests. A successful acquire records the
    attempt before dispatch (same consume-on-attempt semantics as
    ``trading/telegram_notifier.py:_check_rate_limit/_check_cooldown``), so a
    failing transport cannot be hammered by retries.
    """

    def __init__(
        self,
        *,
        max_per_minute: int = MAX_TELEGRAM_PER_MINUTE,
        cooldown_seconds: float = TELEGRAM_COOLDOWN_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._max_per_minute = int(max_per_minute) if max_per_minute and max_per_minute > 0 else MAX_TELEGRAM_PER_MINUTE
        self._cooldown_seconds = float(cooldown_seconds) if cooldown_seconds is not None else float(TELEGRAM_COOLDOWN_SECONDS)
        self._clock = clock
        self._lock = threading.Lock()
        self._cooldown: dict[str, float] = {}
        self._windows: dict[str, deque] = {}

    def try_acquire(
        self,
        *,
        user_key: str,
        cooldown_key: str,
        cooldown_seconds: Optional[float] = None,
    ) -> bool:
        now = float(self._clock())
        cooldown = self._cooldown_seconds if cooldown_seconds is None else float(cooldown_seconds)
        with self._lock:
            last = self._cooldown.get(cooldown_key)
            if last is not None and now - last < cooldown:
                return False
            window = self._windows.setdefault(user_key, deque())
            while window and window[0] < now - 60:
                window.popleft()
            if len(window) >= self._max_per_minute:
                return False
            self._cooldown[cooldown_key] = now
            window.append(now)
            return True

    def reset(self) -> None:
        with self._lock:
            self._cooldown.clear()
            self._windows.clear()


_DEFAULT_LIMITER = TelegramRateLimiter()

# V705: warn once per (user, event_type) per process when an opted-in
# send was attempted but the transport proves unavailable (token/enabled
# unset). Bounded FIFO: eviction only re-arms a warning, never grows.
_UNAVAILABLE_WARNED_MAX = 512
_unavailable_warned: dict[tuple[str, str], None] = {}
_unavailable_warned_lock = threading.Lock()


def _warn_transport_unavailable_once(user_id: Any, event_type: str) -> None:
    key = (str(user_id), event_type)
    with _unavailable_warned_lock:
        if key in _unavailable_warned:
            logger.debug(
                "notifier telegram transport_unavailable deduped user_id=%s event_type=%s",
                user_id, event_type,
            )
            return
        if len(_unavailable_warned) >= _UNAVAILABLE_WARNED_MAX:
            _unavailable_warned.pop(next(iter(_unavailable_warned)), None)
        _unavailable_warned[key] = None
    logger.warning(
        "notifier telegram transport_unavailable user_id=%s event_type=%s "
        "(transport returned False; TELEGRAM_BOT_TOKEN/TELEGRAM_ENABLED may be unset)",
        user_id, event_type,
    )


def _transport_unavailable(transport: Any, chat_ref: str) -> bool:
    """Probe ``transport._is_available`` without hard-coupling to it.

    True only when an ``_is_available`` callable exists and reports False
    (with the per-user chat, or zero-arg for legacy doubles). Any probe
    failure is "not proven unavailable", so legacy transports without the
    probe keep their existing path. Never logs chat_ref/token.
    """
    mod = transport
    if mod is None:
        try:
            import trading.telegram_notifier as mod
        except Exception:  # noqa: BLE001 - probe must never crash a tick
            return False
    fn = getattr(mod, "_is_available", None)
    if not callable(fn):
        return False
    try:
        try:
            return not fn(chat_ref)
        except TypeError:
            return not fn()
    except Exception:  # noqa: BLE001 - probe must never crash a tick
        return False


def reset_rate_limiter() -> None:
    """Clear the process-wide default limiter (tests / ops hooks)."""
    _DEFAULT_LIMITER.reset()
    with _unavailable_warned_lock:
        _unavailable_warned.clear()


# --------------------------------------------------------------------------- #
# Field access (NotifierEvent objects, service candidates, prefs dicts/models)
# --------------------------------------------------------------------------- #
def _field(obj: Any, *names: str) -> Any:
    if obj is None:
        return None
    if isinstance(obj, Mapping):
        for name in names:
            if name in obj:
                return obj[name]
        return None
    for name in names:
        if hasattr(obj, name):
            return getattr(obj, name)
    dump = getattr(obj, "model_dump", None)
    if callable(dump):
        try:
            data = dump()
        except Exception:  # noqa: BLE001
            return None
        if isinstance(data, Mapping):
            for name in names:
                if name in data:
                    return data[name]
    return None


def _as_ist(dt: Any, *, naive_tz: timezone = timezone.utc) -> datetime:
    if isinstance(dt, str):
        try:
            dt = datetime.fromisoformat(dt)
        except ValueError:
            dt = None
    if not isinstance(dt, datetime):
        return datetime.now(_IST)
    # Naive anchor is per-field storage convention (V592 model/router):
    # occurred_at is IST-aware in Python (detectors/service _now_ist) but
    # SQLite strips tzinfo on reload, leaving the naive IST wallclock, so
    # its call site passes naive_tz=_IST (config.IST) instead of shifting
    # it +5:30. created_at/updated_at/read_at are UTC-stored
    # (TimestampMixin func.now()) and keep the UTC default if ever used here.
    if dt.tzinfo is None or dt.utcoffset() is None:
        dt = dt.replace(tzinfo=naive_tz)
    return dt.astimezone(_IST)


def format_telegram_message(event: Any, *, now: Optional[datetime] = None) -> str:
    """Plain emoji-free text: title, body, entity, severity, IST time."""
    title = _field(event, "title") or _field(event, "event_type") or "Notifier alert"
    body = _field(event, "body")
    entity = _field(event, "symbol") or _field(event, "entity_id") or _field(event, "sector")
    entity_kind = _field(event, "entity_kind")
    severity = _field(event, "severity") or "info"
    lines = [f"[{str(severity).upper()}] {title}"]
    if body:
        lines.append(str(body))
    if entity:
        suffix = f" ({entity_kind})" if entity_kind else ""
        lines.append(f"Entity: {entity}{suffix}")
    direction = _field(event, "direction")
    if direction:
        lines.append(f"Direction: {direction}")
    lines.append(f"Severity: {severity}")
    occurred = _field(event, "occurred_at") or now
    lines.append(f"Time: {_as_ist(occurred, naive_tz=_IST).strftime('%d %b %Y %H:%M:%S IST')}")
    return "\n".join(lines)


# --------------------------------------------------------------------------- #
# Transport resolution (lazy import; never falls back to the global chat)
# --------------------------------------------------------------------------- #
def _signature_params(fn: Any) -> Optional[tuple[set[str], bool]]:
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return None
    names: set[str] = set()
    has_kwargs = False
    for param in sig.parameters.values():
        if param.kind is inspect.Parameter.VAR_KEYWORD:
            has_kwargs = True
        elif param.kind is not inspect.Parameter.VAR_POSITIONAL:
            names.add(param.name)
    return names, has_kwargs


def _resolve_sender(transport: Any):
    """Return ``(sender, None)`` or ``(None, skip_reason)``.

    ``sender(chat_id, text, cooldown_key, event)`` dispatches one message.
    Only an explicitly per-user-capable attribute counts; a global-only
    ``send_alert``/``_send_message`` is never called (PLAN §6.3).
    """
    mod = transport
    if mod is None:
        try:
            import trading.telegram_notifier as mod  # lazy by design
        except Exception as exc:  # noqa: BLE001 - import must never crash a tick
            logger.warning("notifier telegram transport unavailable (%s)", type(exc).__name__)
            return None, "transport_unavailable"

    fn = getattr(mod, "send_notifier_alert", None)
    if callable(fn):
        params = _signature_params(fn)
        names = params[0] if params else set()
        if "event" in names and not ({"text", "message"} & names):
            # PLAN §3.3 form: send_notifier_alert(chat_id, event)
            return (lambda chat_id, text, cooldown_key, event: fn(chat_id, event)), None
        if params is None or "cooldown_key" in names or params[1]:
            return (lambda chat_id, text, cooldown_key, event: fn(chat_id, text, cooldown_key=cooldown_key)), None
        return (lambda chat_id, text, cooldown_key, event: fn(chat_id, text)), None

    for attr in ("_send_message", "send_alert"):
        fn = getattr(mod, attr, None)
        if not callable(fn):
            continue
        params = _signature_params(fn)
        # An explicit chat_id parameter is required: **kwargs alone could
        # silently swallow it and deliver to the global chat instead.
        if params is not None and "chat_id" in params[0]:
            def _sender(chat_id, text, cooldown_key, event, _fn=fn):
                return _fn(text, cooldown_key=cooldown_key, chat_id=chat_id)

            return _sender, None

    if callable(mod):
        # Injected plain callable contract: transport(chat_id, text, *, cooldown_key)
        return (lambda chat_id, text, cooldown_key, event: mod(chat_id, text, cooldown_key=cooldown_key)), None

    return None, "transport_no_per_user_chat"


def _load_prefs(db: Any, user_id: Any) -> Optional[Any]:
    try:
        from api.notifier.router import _effective_prefs

        return _effective_prefs(db, user_id)
    except Exception as exc:  # noqa: BLE001
        logger.warning("notifier telegram prefs load failed (%s)", type(exc).__name__)
        return None


def _skip(reason: str, *, event_type=None, user_id=None, cooldown_key=None) -> TelegramResult:
    logger.debug(
        "notifier telegram skipped reason=%s user_id=%s event_type=%s",
        reason, user_id, event_type,
    )
    return TelegramResult(
        status="skipped", reason=reason, event_type=event_type,
        user_id=user_id, cooldown_key=cooldown_key,
    )


# --------------------------------------------------------------------------- #
# Fan-out
# --------------------------------------------------------------------------- #
def maybe_send_telegram(
    event: Any,
    prefs: Any = None,
    *,
    user_id: Any = None,
    db: Any = None,
    transport: Any = None,
    rate_limiter: Optional[TelegramRateLimiter] = None,
    now: Optional[datetime] = None,
) -> TelegramResult:
    """Best-effort per-recipient fan-out; never raises.

    Gate order: invalid_event -> prefs_unavailable -> type_disabled ->
    telegram_disabled -> below_min_severity -> missing_chat_ref ->
    transport_* -> rate_limited -> sent/transport_error/
    transport_unavailable (explicit False + transport unavailable, V705).
    """
    try:
        return _maybe_send_telegram(event, prefs, user_id=user_id, db=db,
                                     transport=transport, rate_limiter=rate_limiter, now=now)
    except Exception as exc:  # noqa: BLE001 - last-resort guard for detector ticks
        logger.warning("notifier telegram fan-out failed (%s)", type(exc).__name__)
        return TelegramResult(status="error", reason="internal_error",
                              error_type=type(exc).__name__)


def _maybe_send_telegram(event, prefs, *, user_id, db, transport, rate_limiter, now):
    event_type = _field(event, "event_type", "type")
    if event is None or not event_type:
        return _skip("invalid_event", user_id=user_id)
    event_type = str(event_type)
    if user_id is None:
        user_id = _field(event, "user_id")

    if prefs is None:
        if db is None or user_id is None:
            return _skip("prefs_unavailable", event_type=event_type, user_id=user_id)
        prefs = _load_prefs(db, user_id)
        if prefs is None:
            return _skip("prefs_unavailable", event_type=event_type, user_id=user_id)

    types = _field(prefs, "types")
    type_pref = types.get(event_type) if isinstance(types, Mapping) else None
    if type_pref is None:
        # No recorded opt-in for this type: telegram defaults off (PLAN §6.3).
        return _skip("telegram_disabled", event_type=event_type, user_id=user_id)
    if _field(type_pref, "enabled") is False:
        return _skip("type_disabled", event_type=event_type, user_id=user_id)
    if _field(type_pref, "telegram") is not True:
        return _skip("telegram_disabled", event_type=event_type, user_id=user_id)

    severity = str(_field(event, "severity") or "info").lower()
    floor_name = _field(type_pref, "min_severity", "minSeverity")
    per_type_rank = SEVERITY_RANK.get(str(floor_name).lower()) if floor_name else None
    if per_type_rank is None:
        per_type_rank = SEVERITY_RANK[DEFAULT_TELEGRAM_MIN_SEVERITY]
    floor_rank = max(per_type_rank, SEVERITY_RANK[DEFAULT_TELEGRAM_MIN_SEVERITY])
    if SEVERITY_RANK.get(severity, -1) < floor_rank:
        return _skip("below_min_severity", event_type=event_type, user_id=user_id)

    chat_ref = _field(prefs, "telegram_chat_ref", "telegram_chat_id")
    if not isinstance(chat_ref, str) or not chat_ref.strip() or chat_ref.startswith(_MASK_PREFIX):
        return _skip("missing_chat_ref", event_type=event_type, user_id=user_id)
    chat_ref = chat_ref.strip()

    entity_id = _field(event, "entity_id") or _field(event, "symbol") or event_type
    user_part = user_id if user_id is not None else "global"
    cooldown_key = f"notif:{user_part}:{event_type}:{entity_id}"

    sender, unavailable = _resolve_sender(transport)
    if sender is None:
        logger.warning(
            "notifier telegram skipped reason=%s user_id=%s event_type=%s",
            unavailable, user_id, event_type,
        )
        return TelegramResult(status="skipped", reason=unavailable,
                              event_type=event_type, user_id=user_id,
                              cooldown_key=cooldown_key)

    scale = _field(prefs, "cooldown_scale")
    cooldown = TELEGRAM_COOLDOWN_SECONDS
    if isinstance(scale, (int, float)) and not isinstance(scale, bool) and 0.05 <= scale <= 20:
        cooldown = TELEGRAM_COOLDOWN_SECONDS * float(scale)
    limiter = rate_limiter or _DEFAULT_LIMITER
    if not limiter.try_acquire(user_key=str(user_part), cooldown_key=cooldown_key,
                                cooldown_seconds=cooldown):
        return _skip("rate_limited", event_type=event_type, user_id=user_id,
                     cooldown_key=cooldown_key)

    text = format_telegram_message(event, now=now)
    try:
        delivered = sender(chat_ref, text, cooldown_key, event)
    except Exception as exc:  # noqa: BLE001 - transport failures never crash callers
        logger.warning(
            "notifier telegram transport_error (%s) user_id=%s event_type=%s",
            type(exc).__name__, user_id, event_type,
        )
        return TelegramResult(status="error", reason="transport_error",
                              event_type=event_type, user_id=user_id,
                              cooldown_key=cooldown_key, text=text,
                              error_type=type(exc).__name__)
    # V705: the trading transport returns an explicit bool, legacy doubles
    # return None on success, so only an explicit False is a rejection.
    # Proven unavailable (token/enabled unset) warns once per (user, type)
    # instead of the misleading "sent" below; any other outcome keeps the
    # existing path (no behaviour change when the token is present).
    if delivered is False and _transport_unavailable(transport, chat_ref):
        _warn_transport_unavailable_once(user_id, event_type)
        return TelegramResult(status="skipped", reason="transport_unavailable",
                              event_type=event_type, user_id=user_id,
                              cooldown_key=cooldown_key, text=text)
    logger.info(
        "notifier telegram sent user_id=%s event_type=%s severity=%s",
        user_id, event_type, severity,
    )
    return TelegramResult(status="sent", event_type=event_type, user_id=user_id,
                          cooldown_key=cooldown_key, text=text)


def maybe_send_telegram_for_user(
    db: Any,
    user_id: Any,
    event: Any,
    *,
    transport: Any = None,
    rate_limiter: Optional[TelegramRateLimiter] = None,
    now: Optional[datetime] = None,
) -> TelegramResult:
    """DB-backed recipient hook: load effective prefs, then fan out."""
    return maybe_send_telegram(event, None, user_id=user_id, db=db,
                               transport=transport, rate_limiter=rate_limiter, now=now)


def fanout_telegram(
    recipients,
    event: Any,
    *,
    transport: Any = None,
    rate_limiter: Optional[TelegramRateLimiter] = None,
    now: Optional[datetime] = None,
) -> list[TelegramResult]:
    """Fan out to ``(user_id, prefs)`` pairs or ``{user_id, prefs}`` mappings."""
    results: list[TelegramResult] = []
    for recipient in recipients or []:
        if isinstance(recipient, Mapping):
            uid, prefs = _field(recipient, "user_id"), _field(recipient, "prefs")
        else:
            uid, prefs = recipient
        results.append(maybe_send_telegram(event, prefs, user_id=uid,
                                           transport=transport, rate_limiter=rate_limiter,
                                           now=now))
    return results
