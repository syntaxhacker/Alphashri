"""Unit tests for the TradingView webhook shared-secret gate."""

import pytest

from screeners.webhook_auth import (
    SECRET_ENV,
    SECRET_HEADER,
    is_loopback,
    webhook_authorized,
)

pytestmark = pytest.mark.unit


class _Headers(dict):
    """Flask's request.headers is case-insensitive; dict is close enough here."""


class TestWebhookSecret:
    def test_unset_secret_keeps_legacy_open_mode(self, monkeypatch):
        monkeypatch.delenv(SECRET_ENV, raising=False)
        assert webhook_authorized(_Headers(), {"action": "BUY"}) is True

    def test_secret_configured_rejects_missing(self, monkeypatch):
        monkeypatch.setenv(SECRET_ENV, "s3cret")
        assert webhook_authorized(_Headers(), {"action": "BUY"}) is False

    def test_header_secret_accepted(self, monkeypatch):
        monkeypatch.setenv(SECRET_ENV, "s3cret")
        assert webhook_authorized(_Headers({SECRET_HEADER: "s3cret"}), {}) is True

    def test_body_secret_accepted_for_tradingview(self, monkeypatch):
        # TradingView cannot set headers, so the JSON body is the real channel.
        monkeypatch.setenv(SECRET_ENV, "s3cret")
        assert webhook_authorized(_Headers(), {"secret": "s3cret"}) is True
        assert webhook_authorized(_Headers(), {"webhook_secret": "s3cret"}) is True

    def test_wrong_secret_rejected(self, monkeypatch):
        monkeypatch.setenv(SECRET_ENV, "s3cret")
        assert webhook_authorized(_Headers({SECRET_HEADER: "nope"}), {"secret": "nope"}) is False

    def test_blank_env_is_treated_as_unset(self, monkeypatch):
        monkeypatch.setenv(SECRET_ENV, "   ")
        assert webhook_authorized(_Headers(), {}) is True


class TestLoopback:
    @pytest.mark.parametrize("addr", ["127.0.0.1", "127.8.9.10", "::1", None])
    def test_loopback_or_in_process(self, addr):
        assert is_loopback(addr) is True

    @pytest.mark.parametrize("addr", ["10.0.0.5", "192.168.1.20", "8.8.8.8", "not-an-ip"])
    def test_non_loopback_rejected(self, addr):
        assert is_loopback(addr) is False
