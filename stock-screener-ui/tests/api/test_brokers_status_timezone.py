"""Broker-status contract: Upstox reads one env token; Fyers expiry stays in IST.

The stored Fyers ``token_timestamp`` is a naive IST wall clock. Comparing it
against ``datetime.utcnow()`` produced a 5h30m error that reported a long-dead
token as "connected"; the Fyers tests below pin the clock and the timestamp.

Upstox no longer has a stored timestamp or an expiry calculation: the analytics
token is configured in the environment, so its status only reports whether that
single credential is present.
"""

from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pytest

import config
import db.models as db_models
from api.brokers import _get_fyers_status, _get_upstox_status

pytestmark = pytest.mark.unit

IST = config.IST


def _upstox_status(token: str | None, monkeypatch) -> dict:
    if token is None:
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
    else:
        monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", token)
    return _get_upstox_status()


class TestUpstoxTokenConfiguration:
    def test_missing_token_reports_disconnected_and_names_the_source(self, monkeypatch):
        status = _upstox_status(None, monkeypatch)

        assert status == {
            "connected": False,
            "broker": "upstox",
            "expires_in_hours": None,
            "expires_at": None,
            "source": "UPSTOX_ANALYTICS_TOKEN",
        }

    def test_blank_token_reports_disconnected(self, monkeypatch):
        status = _upstox_status("   ", monkeypatch)

        assert status["connected"] is False
        assert status["source"] == "UPSTOX_ANALYTICS_TOKEN"

    def test_configured_token_reports_connected_without_inventing_expiry(
        self, monkeypatch
    ):
        status = _upstox_status("analytics-token-under-test", monkeypatch)

        assert status["connected"] is True
        assert status["expires_in_hours"] is None
        assert status["expires_at"] is None
        assert status["source"] == "UPSTOX_ANALYTICS_TOKEN"

    def test_status_does_not_consult_legacy_db_or_token_file(self, monkeypatch, tmp_path):
        monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "analytics-token-under-test")
        (tmp_path / ".upstox_token.json").write_text(
            '{"access_token": "legacy_file_token"}', encoding="utf-8"
        )

        with patch.object(
            db_models, "get_shared_broker_token", side_effect=AssertionError("DB read")
        ), patch("api.brokers.config.BASE_DIR", tmp_path):
            status = _get_upstox_status()

        assert status["connected"] is True
        assert status["source"] == "UPSTOX_ANALYTICS_TOKEN"


def _frozen_datetime(now_ist: datetime):
    """A datetime stand-in whose now()/utcnow() are pinned to ``now_ist``."""

    class FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return now_ist if tz is None or tz == IST else now_ist.astimezone(tz)

        @classmethod
        def utcnow(cls):
            return now_ist.astimezone(timezone.utc).replace(tzinfo=None)

    return FrozenDatetime


def _fyers_status(created_naive_ist: str, now_ist: datetime) -> dict:
    """Same frozen clock, but for the Fyers status row."""
    with patch("api.brokers.datetime", _frozen_datetime(now_ist)):
        with patch.object(db_models, "get_shared_broker_token", return_value={
            "access_token": "fyers-token-under-test",
            "token_timestamp": created_naive_ist,
        }):
            return _get_fyers_status()


class TestFyersExpiryTimezone:
    """The same naive-IST bug existed here, one shift in the other direction.

    Fyers treats a missing ``tzinfo`` as UTC and built its own +05:30 offset, so
    a naive-IST row had its wall clock moved 5h30m *backwards* before the expiry
    math — reporting a token dead up to 5.5h early, or alive past its life.
    """

    def test_a_token_created_an_hour_ago_is_connected(self):
        now = datetime(2026, 11, 19, 8, 51, tzinfo=IST)
        created = (now - timedelta(hours=1)).replace(tzinfo=None).isoformat()

        status = _fyers_status(created, now)

        # Fyers expires 06:00 IST next occurrence: 2026-11-20 06:00 -> ~21h left.
        assert status["connected"] is True
        assert 20 < status["expires_in_hours"] < 22

    def test_expires_at_is_aware(self):
        now = datetime(2026, 11, 19, 8, 51, tzinfo=IST)
        status = _fyers_status("2026-11-19T07:51:00", now)

        parsed = datetime.fromisoformat(status["expires_at"])
        assert parsed.tzinfo is not None
        assert parsed.utcoffset() == IST.utcoffset(None)

    def test_a_token_older_than_its_expiry_is_disconnected(self):
        # Created 2026-11-18 01:00 IST -> expires 2026-11-18 06:00 IST, long gone.
        now = datetime(2026, 11, 19, 8, 51, tzinfo=IST)

        status = _fyers_status("2026-11-18T01:00:00", now)

        assert status["connected"] is False
