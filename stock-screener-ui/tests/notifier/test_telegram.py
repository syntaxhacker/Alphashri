"""Telegram fan-out tests (PLAN §3.3): mocked transport only, never a real send.

The fake transports record their arguments so the chat id, formatted text and
cooldown key are asserted, not merely that *something* was called.
"""

import logging
import sys
import types
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import config  # noqa: E402
from api.notifier.telegram import (  # noqa: E402
    DEFAULT_TELEGRAM_MIN_SEVERITY,
    MAX_TELEGRAM_PER_MINUTE,
    TELEGRAM_COOLDOWN_SECONDS,
    TelegramRateLimiter,
    fanout_telegram,
    format_telegram_message,
    maybe_send_telegram,
    maybe_send_telegram_for_user,
)

pytestmark = pytest.mark.unit

IST = config.IST
CHAT_REF = "123456789"  # fake recipient ref, not a credential
OCCURRED = datetime(2026, 12, 9, 10, 30, 0, tzinfo=IST)


class FakeTransport:
    """PLAN §3.3 target shape: send_notifier_alert(chat_id, text, *, cooldown_key)."""

    def __init__(self, fail=False):
        self.calls = []
        self.fail = fail

    def send_notifier_alert(self, chat_id, text, *, cooldown_key=None):
        self.calls.append({"chat_id": chat_id, "text": text, "cooldown_key": cooldown_key})
        if self.fail:
            raise RuntimeError("boom fake transport")


class GlobalOnlyTransport:
    """Today's trading.telegram_notifier shape: no per-user chat parameter."""

    def __init__(self):
        self.calls = []

    def send_alert(self, text, cooldown_key=None):
        self.calls.append(text)

    def _send_message(self, text, cooldown_key=None):
        self.calls.append(text)


class ParameterisedTransport:
    """PLAN §3.3 parameterised _send_message(text, cooldown_key, chat_id)."""

    def __init__(self):
        self.calls = []

    def _send_message(self, text, cooldown_key=None, chat_id=None):
        self.calls.append({"chat_id": chat_id, "text": text, "cooldown_key": cooldown_key})


def make_event(**overrides):
    fields = {
        "event_type": "price_move_spike",
        "entity_kind": "symbol",
        "entity_id": "RELIANCE",
        "symbol": "RELIANCE",
        "sector": None,
        "direction": "up",
        "severity": "high",
        "title": "RELIANCE moved +3.5%",
        "body": "5m change +3.5% crossed the spike threshold",
        "occurred_at": OCCURRED,
        "user_id": None,
    }
    fields.update(overrides)
    return SimpleNamespace(**fields)


def make_prefs(**type_overrides):
    type_pref = {
        "enabled": True,
        "min_severity": "high",
        "toast": False,
        "telegram": True,
    }
    type_pref.update(type_overrides)
    return {
        "types": {"price_move_spike": type_pref},
        "cooldown_scale": 1.0,
        "telegram_chat_ref": CHAT_REF,
    }


def send(event=None, prefs=None, transport=None, **kwargs):
    kwargs.setdefault("rate_limiter", TelegramRateLimiter())
    return maybe_send_telegram(
        event or make_event(),
        prefs if prefs is not None else make_prefs(),
        user_id=7,
        transport=transport or FakeTransport(),
        **kwargs,
    )


def test_rate_limit_constants_quote_existing_throttle_precedent():
    # trading/telegram_notifier.py:34-35 — 25 msgs/min, 60 s per-key cooldown.
    assert MAX_TELEGRAM_PER_MINUTE == 25
    assert TELEGRAM_COOLDOWN_SECONDS == 60
    assert DEFAULT_TELEGRAM_MIN_SEVERITY == "high"  # PLAN §6.3


def test_disabled_type_skips_without_sending():
    transport = FakeTransport()
    result = send(prefs=make_prefs(enabled=False), transport=transport)
    assert result.status == "skipped" and result.reason == "type_disabled"
    assert transport.calls == []


def test_telegram_opt_in_off_skips_without_sending():
    transport = FakeTransport()
    result = send(prefs=make_prefs(telegram=False), transport=transport)
    assert result.status == "skipped" and result.reason == "telegram_disabled"
    assert transport.calls == []


def test_below_min_severity_skips_without_sending():
    transport = FakeTransport()
    result = send(
        event=make_event(severity="high"),
        prefs=make_prefs(min_severity="critical"),
        transport=transport,
    )
    assert result.status == "skipped" and result.reason == "below_min_severity"
    assert transport.calls == []


def test_telegram_floor_is_high_even_when_type_floor_is_info():
    # PLAN §6.3: telegram is high|critical only, whatever the feed floor says.
    transport = FakeTransport()
    result = send(
        event=make_event(severity="warning"),
        prefs=make_prefs(min_severity="info"),
        transport=transport,
    )
    assert result.status == "skipped" and result.reason == "below_min_severity"
    assert transport.calls == []


@pytest.mark.parametrize("chat_ref", [None, "", "••••6789"])
def test_missing_or_masked_chat_ref_skips_without_sending(chat_ref):
    prefs = make_prefs()
    prefs["telegram_chat_ref"] = chat_ref
    transport = FakeTransport()
    result = send(prefs=prefs, transport=transport)
    assert result.status == "skipped" and result.reason == "missing_chat_ref"
    assert transport.calls == []


def test_enabled_and_severity_met_sends_formatted_text_to_recipient():
    transport = FakeTransport()
    result = send(transport=transport)
    assert result.status == "sent" and result.reason is None
    assert result.user_id == 7 and result.event_type == "price_move_spike"
    assert result.cooldown_key == "notif:7:price_move_spike:RELIANCE"

    assert len(transport.calls) == 1
    call = transport.calls[0]
    assert call["chat_id"] == CHAT_REF
    assert call["cooldown_key"] == "notif:7:price_move_spike:RELIANCE"
    text = call["text"]
    assert "RELIANCE moved +3.5%" in text  # title
    assert "5m change +3.5%" in text  # body
    assert "Entity: RELIANCE (symbol)" in text
    assert "Severity: high" in text
    assert "09 Dec 2026 10:30:00 IST" in text  # occurred_at in IST
    assert text.isascii()  # emoji-free plain text
    assert result.text == text


def test_dict_candidate_event_sends():
    # Service candidate dict shape (api/notifier/service.create_event input).
    transport = FakeTransport()
    event = {
        "event_type": "price_move_spike",
        "entity_kind": "symbol",
        "entity_id": "RELIANCE",
        "symbol": "RELIANCE",
        "severity": "critical",
        "title": "RELIANCE moved +5.0%",
        "body": None,
        "occurred_at": OCCURRED,
    }
    result = send(event=event, transport=transport)
    assert result.status == "sent"
    assert "RELIANCE moved +5.0%" in transport.calls[0]["text"]


def test_format_uses_now_when_event_has_no_occurred_at():
    event = make_event(occurred_at=None)
    text = format_telegram_message(event, now=OCCURRED)
    assert "09 Dec 2026 10:30:00 IST" in text


def test_format_naive_occurred_at_is_ist_wallclock_not_shifted():
    # ORM-reload shape: occurred_at was IST-aware pre-commit, expired on
    # commit, reloaded naive IST wallclock from SQLite. Anchoring naive to
    # UTC would shift the Time line +5:30 (15:32:17).
    event = make_event(occurred_at=datetime(2026, 1, 15, 10, 2, 17))
    text = format_telegram_message(event)
    assert "15 Jan 2026 10:02:17 IST" in text
    assert "15:32:17" not in text


def test_format_aware_ist_occurred_at_unchanged():
    # Detector candidates pre-commit carry aware IST; unaffected by anchor.
    event = make_event(occurred_at=datetime(2026, 1, 15, 10, 2, 17, tzinfo=IST))
    text = format_telegram_message(event)
    assert "15 Jan 2026 10:02:17 IST" in text


def test_format_aware_utc_occurred_at_converted_to_ist():
    # Aware UTC (04:32:17Z) converts to IST wallclock, not merely re-labelled.
    event = make_event(
        occurred_at=datetime(2026, 1, 15, 4, 32, 17, tzinfo=timezone.utc)
    )
    text = format_telegram_message(event)
    assert "15 Jan 2026 10:02:17 IST" in text


def test_rate_limit_cooldown_suppresses_repeat_then_rearms():
    clock = [1_000.0]
    limiter = TelegramRateLimiter(clock=lambda: clock[0])
    transport = FakeTransport()
    first = send(transport=transport, rate_limiter=limiter)
    second = send(transport=transport, rate_limiter=limiter)
    assert first.status == "sent"
    assert second.status == "skipped" and second.reason == "rate_limited"
    assert len(transport.calls) == 1

    clock[0] += TELEGRAM_COOLDOWN_SECONDS + 1
    third = send(transport=transport, rate_limiter=limiter)
    assert third.status == "sent"
    assert len(transport.calls) == 2


def test_rate_limit_burst_cap_suppresses_third_distinct_entity():
    clock = [0.0]
    limiter = TelegramRateLimiter(max_per_minute=2, cooldown_seconds=0, clock=lambda: clock[0])
    transport = FakeTransport()
    results = [
        send(event=make_event(entity_id=symbol, symbol=symbol, title=f"{symbol} moved"),
             transport=transport, rate_limiter=limiter)
        for symbol in ("RELIANCE", "TCS", "INFY")
    ]
    assert [r.status for r in results] == ["sent", "sent", "skipped"]
    assert results[2].reason == "rate_limited"
    assert len(transport.calls) == 2


def test_transport_exception_is_swallowed_as_error_result():
    transport = FakeTransport(fail=True)
    result = send(transport=transport)
    assert result.status == "error" and result.reason == "transport_error"
    assert result.error_type == "RuntimeError"
    # Neither the chat ref nor the transport's exception text leaks into the result.
    assert CHAT_REF not in repr(result.to_dict())
    assert "boom" not in repr(result.to_dict())


def test_global_only_transport_is_never_used_as_fallback():
    transport = GlobalOnlyTransport()
    result = send(transport=transport)
    assert result.status == "skipped" and result.reason == "transport_no_per_user_chat"
    assert transport.calls == []  # global bot chat receives nothing (PLAN §6.3)


def test_parameterised_send_message_transport_receives_chat_id():
    transport = ParameterisedTransport()
    result = send(transport=transport)
    assert result.status == "sent"
    assert transport.calls[0]["chat_id"] == CHAT_REF
    assert "RELIANCE moved +3.5%" in transport.calls[0]["text"]


def test_lazy_module_transport_is_used_when_none_injected(monkeypatch):
    transport = FakeTransport()
    module = types.ModuleType("trading.telegram_notifier")
    module.send_notifier_alert = transport.send_notifier_alert
    package = types.ModuleType("trading")
    package.__path__ = []
    package.telegram_notifier = module
    monkeypatch.setitem(sys.modules, "trading", package)
    monkeypatch.setitem(sys.modules, "trading.telegram_notifier", module)

    result = maybe_send_telegram(
        make_event(), make_prefs(), user_id=7,
        rate_limiter=TelegramRateLimiter(),
    )
    assert result.status == "sent"
    assert transport.calls[0]["chat_id"] == CHAT_REF


def test_for_user_loads_effective_prefs_from_db(monkeypatch):
    transport = FakeTransport()
    seen = {}

    def fake_effective_prefs(db, user_id):
        seen["db"] = db
        seen["user_id"] = user_id
        return make_prefs()

    monkeypatch.setattr("api.notifier.router._effective_prefs", fake_effective_prefs)
    db = object()
    result = maybe_send_telegram_for_user(db, 7, make_event(), transport=transport,
                                          rate_limiter=TelegramRateLimiter())
    assert result.status == "sent"
    assert seen == {"db": db, "user_id": 7}
    assert transport.calls[0]["chat_id"] == CHAT_REF


def test_missing_prefs_and_invalid_event_never_raise():
    transport = FakeTransport()
    no_prefs = maybe_send_telegram(make_event(), None, user_id=7, transport=transport)
    assert no_prefs.status == "skipped" and no_prefs.reason == "prefs_unavailable"

    invalid = maybe_send_telegram(None, make_prefs(), user_id=7, transport=transport)
    assert invalid.status == "skipped" and invalid.reason == "invalid_event"
    assert transport.calls == []


def test_fanout_returns_one_result_per_recipient():
    transport = FakeTransport()
    limiter = TelegramRateLimiter()
    opted_out = make_prefs(telegram=False)
    results = fanout_telegram(
        [(7, make_prefs()), (8, opted_out)],
        make_event(),
        transport=transport,
        rate_limiter=limiter,
    )
    assert [(r.status, r.reason) for r in results] == [
        ("sent", None),
        ("skipped", "telegram_disabled"),
    ]
    assert len(transport.calls) == 1
    assert transport.calls[0]["chat_id"] == CHAT_REF


# --------------------------------------------------------------------------- #
# Sent-log honesty: token-less transports never log "sent" (merged #608).
# NOTE (watchlist port): the two explicit-False tests that lived here from
# the main-tree V794 fix are superseded on this base by merged #608
# semantics (see test_telegram_silent_false_logging.py): a token-less
# transport logs the deduped unavailable warning and returns
# skipped/transport_unavailable (never "sent"); an available transport
# returning False keeps the legacy accepted-for-dispatch sent path.
# The True-control test below remains valid under both semantics.
# --------------------------------------------------------------------------- #
class ReturningTransport:
    """Fake transport returning a configured bool, per chat_id or by default."""

    def __init__(self, *, default=True, by_chat=None):
        self.calls = []
        self._default = default
        self._by_chat = by_chat or {}

    def send_notifier_alert(self, chat_id, text, *, cooldown_key=None):
        self.calls.append({"chat_id": chat_id, "text": text, "cooldown_key": cooldown_key})
        return self._by_chat.get(chat_id, self._default)


def _telegram_log(caplog):
    return [
        (record.levelno, record.getMessage())
        for record in caplog.records
        if record.name == "api.notifier.telegram"
    ]



def test_transport_true_logs_sent_info(caplog):
    transport = ReturningTransport(default=True)
    with caplog.at_level(logging.INFO, logger="api.notifier.telegram"):
        result = send(transport=transport)

    assert result.status == "sent" and result.reason is None
    assert len(transport.calls) == 1

    records = _telegram_log(caplog)
    assert any(
        level == logging.INFO
        and "notifier telegram sent" in message
        and "user_id=7" in message
        and "event_type=price_move_spike" in message
        for level, message in records
    )
    assert not any(
        level == logging.WARNING and "not sent" in message
        for level, message in records
    )


