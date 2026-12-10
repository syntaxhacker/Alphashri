"""V705 silent-False telegram logging tests: mocked transport only, never a real send.

Dual-mode loader: in the artifact dir it importlib-loads the patched copy at
``../after/api/notifier/telegram.py``; once applied in-repo (this file copied
to ``tests/notifier/``) that path is absent and it imports the canonical
``api.notifier.telegram`` instead. No other change is needed at apply time.
"""

import importlib.util
import logging
import os
import sys
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import pytest

_HERE = Path(__file__).resolve()
_ARTIFACT_AFTER = _HERE.parents[1] / "after" / "api" / "notifier" / "telegram.py"


def _find_ui_root() -> Path:
    candidates = [
        os.environ.get("ALPHASHRI_UI_ROOT"),
        str(_HERE.parents[2]),  # in-repo: tests/notifier/<this file> -> ui root
        "/workspaces/Alphashri/stock-screener-ui",
    ]
    for cand in candidates:
        if cand and (Path(cand) / "api" / "notifier" / "telegram.py").exists():
            return Path(cand)
    return Path(candidates[1])


UI_ROOT = _find_ui_root()
if str(UI_ROOT) not in sys.path:
    sys.path.insert(0, str(UI_ROOT))

if _ARTIFACT_AFTER.exists():
    _spec = importlib.util.spec_from_file_location("v705_patched_telegram", _ARTIFACT_AFTER)
    telegram_mod = importlib.util.module_from_spec(_spec)
    sys.modules[_spec.name] = telegram_mod
    _spec.loader.exec_module(telegram_mod)
else:
    from api.notifier import telegram as telegram_mod  # noqa: E402

TelegramRateLimiter = telegram_mod.TelegramRateLimiter
maybe_send_telegram = telegram_mod.maybe_send_telegram
reset_rate_limiter = telegram_mod.reset_rate_limiter

pytestmark = pytest.mark.unit

CHAT_REF = "fake-chat-123456789"  # fake recipient ref, not a credential
OCCURRED = datetime(2026, 12, 9, 10, 30, 0)


@pytest.fixture(autouse=True)
def _reset_dedupe_and_limiter():
    reset_rate_limiter()
    yield
    reset_rate_limiter()


class UnavailableTransport:
    """send_notifier_alert returns False; _is_available(chat_id) reports False."""

    def __init__(self, available=False):
        self.calls = []
        self._available = available

    def send_notifier_alert(self, chat_id, text, *, cooldown_key=None):
        self.calls.append({"chat_id": chat_id, "text": text, "cooldown_key": cooldown_key})
        return False

    def _is_available(self, chat_id=None):
        return self._available


class LegacyZeroArgUnavailableTransport:
    """Legacy double: zero-arg _is_available() (trading/telegram_notifier.py:98-100 idiom)."""

    def __init__(self):
        self.calls = []

    def send_notifier_alert(self, chat_id, text, *, cooldown_key=None):
        self.calls.append({"chat_id": chat_id, "text": text, "cooldown_key": cooldown_key})
        return False

    def _is_available(self):
        return False


class RaisingTransport:
    """Token-present HTTP-fail simulation: raises, with _is_available True."""

    def __init__(self):
        self.calls = []

    def send_notifier_alert(self, chat_id, text, *, cooldown_key=None):
        self.calls.append({"chat_id": chat_id, "text": text, "cooldown_key": cooldown_key})
        raise RuntimeError("boom fake transport")

    def _is_available(self, chat_id=None):
        return True


class NoneReturningTransport:
    """Existing test doubles return None implicitly on success (test_telegram.py:44-47)."""

    def __init__(self):
        self.calls = []

    def send_notifier_alert(self, chat_id, text, *, cooldown_key=None):
        self.calls.append({"chat_id": chat_id, "text": text, "cooldown_key": cooldown_key})


class FalseNoProbeTransport:
    """Returns False but exposes no _is_available probe: legacy path preserved."""

    def __init__(self):
        self.calls = []

    def send_notifier_alert(self, chat_id, text, *, cooldown_key=None):
        self.calls.append({"chat_id": chat_id, "text": text, "cooldown_key": cooldown_key})
        return False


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
    type_pref = {"enabled": True, "min_severity": "high", "toast": False, "telegram": True}
    type_pref.update(type_overrides)
    return {
        "types": {"price_move_spike": type_pref},
        "cooldown_scale": 1.0,
        "telegram_chat_ref": CHAT_REF,
    }


def send(event=None, prefs=None, transport=None, user_id=7):
    return maybe_send_telegram(
        event or make_event(),
        prefs if prefs is not None else make_prefs(),
        user_id=user_id,
        transport=transport,
        rate_limiter=TelegramRateLimiter(),  # fresh: avoids 60s cooldown masking the send
    )


def _unavailable_warnings(caplog, user_id=None):
    out = []
    for rec in caplog.records:
        msg = rec.getMessage()
        if rec.levelno == logging.WARNING and "transport_unavailable" in msg and "deduped" not in msg:
            if user_id is None or f"user_id={user_id}" in msg:
                out.append(rec)
    return out


def test_unavailable_false_warns_once_per_user_type_across_events(caplog):
    caplog.set_level(logging.DEBUG, logger=telegram_mod.logger.name)
    transport = UnavailableTransport(available=False)

    first = send(event=make_event(entity_id="RELIANCE", symbol="RELIANCE"), transport=transport)
    second = send(event=make_event(entity_id="TCS", symbol="TCS", title="TCS moved"), transport=transport)

    assert (first.status, first.reason) == ("skipped", "transport_unavailable")
    assert (second.status, second.reason) == ("skipped", "transport_unavailable")
    assert len(transport.calls) == 2  # send was attempted per-user both times
    assert transport.calls[0]["chat_id"] == CHAT_REF

    warnings = _unavailable_warnings(caplog, user_id=7)
    assert len(warnings) == 1
    # The misleading per-event "sent" info must not fire for these attempts.
    assert not [r for r in caplog.records if "telegram sent" in r.getMessage() and "user_id=7" in r.getMessage()]
    # Secrets never logged: neither the chat ref nor any token value.
    assert CHAT_REF not in caplog.text
    assert CHAT_REF not in repr(first.to_dict())


def test_unavailable_other_user_and_other_type_warn_separately(caplog):
    caplog.set_level(logging.DEBUG, logger=telegram_mod.logger.name)
    transport = UnavailableTransport(available=False)

    send(transport=transport, user_id=7)
    send(transport=transport, user_id=7)  # deduped
    send(transport=transport, user_id=8)  # other user: warns

    assert len(_unavailable_warnings(caplog, user_id=7)) == 1
    assert len(_unavailable_warnings(caplog, user_id=8)) == 1

    prefs = make_prefs()
    prefs["types"]["sr_level_break"] = {
        "enabled": True, "min_severity": "high", "toast": False, "telegram": True,
    }
    send(event=make_event(event_type="sr_level_break"), prefs=prefs, transport=transport, user_id=7)
    assert len(_unavailable_warnings(caplog, user_id=7)) == 2  # other type: warns again
    assert CHAT_REF not in caplog.text


def test_unavailable_zero_arg_probe_fallback(caplog):
    caplog.set_level(logging.DEBUG, logger=telegram_mod.logger.name)
    result = send(transport=LegacyZeroArgUnavailableTransport())
    assert (result.status, result.reason) == ("skipped", "transport_unavailable")
    assert len(_unavailable_warnings(caplog, user_id=7)) == 1


def test_reset_rearms_unavailable_warning(caplog):
    caplog.set_level(logging.DEBUG, logger=telegram_mod.logger.name)
    transport = UnavailableTransport(available=False)
    send(transport=transport)
    send(transport=transport)
    assert len(_unavailable_warnings(caplog, user_id=7)) == 1
    reset_rate_limiter()
    send(transport=transport)
    assert len(_unavailable_warnings(caplog, user_id=7)) == 2


def test_unavailable_warn_dedupe_set_is_bounded(caplog, monkeypatch):
    caplog.set_level(logging.DEBUG, logger=telegram_mod.logger.name)
    monkeypatch.setattr(telegram_mod, "_UNAVAILABLE_WARNED_MAX", 2)
    transport = UnavailableTransport(available=False)
    for uid in (1, 2, 3):
        send(transport=transport, user_id=uid)
    assert len(telegram_mod._unavailable_warned) <= 2
    send(transport=transport, user_id=1)  # evicted FIFO -> warns again, still bounded
    assert len(telegram_mod._unavailable_warned) <= 2
    assert len(_unavailable_warnings(caplog, user_id=1)) == 2


def test_available_false_keeps_existing_path_no_unavailable_warning(caplog):
    # Brief: no behaviour change when the token is present. A False with
    # _is_available True is not proven unavailable, so the legacy path
    # stands and no transport_unavailable warning fires.
    caplog.set_level(logging.DEBUG, logger=telegram_mod.logger.name)
    transport = UnavailableTransport(available=True)
    result = send(transport=transport)
    assert result.status == "sent"
    assert _unavailable_warnings(caplog) == []


def test_transport_exception_unchanged_transport_error_no_unavailable_warning(caplog):
    caplog.set_level(logging.DEBUG, logger=telegram_mod.logger.name)
    transport = RaisingTransport()
    result = send(transport=transport)
    assert (result.status, result.reason) == ("error", "transport_error")
    assert result.error_type == "RuntimeError"
    assert _unavailable_warnings(caplog) == []
    assert any(
        r.levelno == logging.WARNING and "transport_error" in r.getMessage()
        for r in caplog.records
    )
    assert CHAT_REF not in caplog.text
    assert CHAT_REF not in repr(result.to_dict())
    assert "boom" not in repr(result.to_dict())


def test_none_returning_legacy_double_still_sent(caplog):
    caplog.set_level(logging.DEBUG, logger=telegram_mod.logger.name)
    result = send(transport=NoneReturningTransport())
    assert result.status == "sent"
    assert _unavailable_warnings(caplog) == []


def test_false_without_probe_keeps_legacy_path(caplog):
    caplog.set_level(logging.DEBUG, logger=telegram_mod.logger.name)
    result = send(transport=FalseNoProbeTransport())
    assert result.status == "sent"
    assert _unavailable_warnings(caplog) == []


def test_opted_out_never_attempts_send_no_warning(caplog):
    caplog.set_level(logging.DEBUG, logger=telegram_mod.logger.name)
    transport = UnavailableTransport(available=False)
    result = send(prefs=make_prefs(telegram=False), transport=transport)
    assert (result.status, result.reason) == ("skipped", "telegram_disabled")
    assert transport.calls == []
    assert _unavailable_warnings(caplog) == []
