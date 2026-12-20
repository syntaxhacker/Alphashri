"""Tests for the order-flow adapter base + registry + Upstox adapter."""

import pytest

from api.broker_hub.adapters import (
    OrderFlowAdapter,
    available_adapters,
    get_adapter,
    make_depth,
)
from api.broker_hub.adapters.upstox import UpstoxAdapter

pytestmark = pytest.mark.unit


class TestRegistry:
    def test_upstox_is_registered(self):
        assert "upstox" in available_adapters()
        assert get_adapter("upstox") is UpstoxAdapter

    def test_unknown_adapter_returns_none(self):
        assert get_adapter("does-not-exist") is None

    def test_upstox_is_an_adapter(self):
        assert issubclass(UpstoxAdapter, OrderFlowAdapter)


class TestMakeDepth:
    def test_filters_zero_price_and_qty_and_coerces_orders(self):
        levels = [
            {"price": 100.0, "quantity": 50, "orders": 3},
            {"price": 0, "quantity": 10, "orders": 1},
            {"price": 99.0, "quantity": 0},
        ]
        assert make_depth(levels) == [{"price": 100.0, "quantity": 50.0, "orders": 3}]

    def test_empty(self):
        assert make_depth(None) == []
        assert make_depth([]) == []


class TestUpstoxNormalize:
    def _payload(self):
        return {
            "type": "live_feed",
            "feeds": {
                "NSE_EQ|INE002A01018": {
                    "fullFeed": {
                        "marketFF": {
                            "ltpc": {"ltp": 2500.0, "ltt": "1713345678000", "ltq": "10", "cp": 2400.0},
                            "marketLevel": {
                                "bidAskQuote": [
                                    {"bidQ": "500", "bidP": 2499.9, "askQ": "300", "askP": 2500.1}
                                ]
                            },
                            "vtt": "1234567",
                            "atp": 2495.0,
                        }
                    }
                }
            },
        }

    def test_maps_feeds_to_normalized_ticks(self):
        adapter = UpstoxAdapter()
        out = adapter.normalize(self._payload())
        assert len(out) == 1
        key, data = out[0]
        assert key == "NSE_EQ|INE002A01018"
        assert data["ltp"] == 2500.0
        assert data["depth"]["buy"][0]["price"] == 2499.9

    def test_non_feed_message_returns_empty(self):
        adapter = UpstoxAdapter()
        assert adapter.normalize({"type": "market_info"}) == []
        assert adapter.normalize({}) == []
        assert adapter.normalize(None) == []

    def test_capabilities(self):
        caps = UpstoxAdapter().capabilities()
        assert caps["name"] == "upstox"
        assert caps["depth_levels"] == 5
        assert caps["has_order_counts"] is False


class TestErrorSanitization:
    """Broker SDK errors must never leak the raw HTTP response.

    A Fyers 403 arrives as::

        Handshake status 403 Forbidden -+-+- {'set-cookie': '__cf_bm=...',
        'cf-ray': '...'} -+-+- b''

    That blob was logged and pushed to the browser verbatim. It carries
    credential-adjacent values and buries the one fact the user needs.
    """

    RAW_403 = (
        "Handshake status 403 Forbidden -+-+- {'date': 'Thu, 17 Sep 2026 07:31:03 GMT', "
        "'set-cookie': '__cf_bm=SECRETCOOKIEVALUE; HttpOnly; Secure; Path=/; Domain=fyers.in', "
        "'cf-ray': 'a3c668b7db28aa6a-MAA', 'server': 'cloudflare'} -+-+- b''"
    )

    def test_strips_header_blob_and_cookie(self):
        from api.broker_hub.adapters.base import strip_error_noise

        cleaned = strip_error_noise(self.RAW_403)
        assert cleaned == "Handshake status 403 Forbidden"
        assert "SECRETCOOKIEVALUE" not in cleaned
        assert "cf-ray" not in cleaned
        assert "set-cookie" not in cleaned

    def test_truncates_unknown_long_tails(self):
        from api.broker_hub.adapters.base import strip_error_noise

        cleaned = strip_error_noise("x" * 5000)
        assert len(cleaned) == 200

    def test_plain_messages_pass_through(self):
        from api.broker_hub.adapters.base import strip_error_noise

        assert strip_error_noise("fyers quote socket unavailable: timeout") == (
            "fyers quote socket unavailable: timeout"
        )

    @pytest.mark.parametrize(
        "message",
        [
            "Handshake status 403 Forbidden",
            "HTTP 401 Unauthorized",
            "token expired",
            "invalid token",
            "authentication failed",
            "no access token",
        ],
    )
    def test_auth_errors_detected(self, message):
        from api.broker_hub.adapters.base import is_auth_error

        assert is_auth_error(message) is True

    def test_non_auth_errors_not_flagged(self):
        from api.broker_hub.adapters.base import is_auth_error

        assert is_auth_error("connection reset by peer") is False
        assert is_auth_error("") is False

    def test_auth_error_becomes_an_instruction(self):
        from api.broker_hub.adapters.base import sanitize_adapter_error

        out = sanitize_adapter_error("fyers_tbt", self.RAW_403)
        assert "Fyers TBT session expired" in out
        assert "FYERS TBT" not in out
        assert "Settings" in out
        assert "SECRETCOOKIEVALUE" not in out
        assert "-+-+-" not in out

    def test_non_auth_error_is_returned_clean(self):
        from api.broker_hub.adapters.base import sanitize_adapter_error

        assert sanitize_adapter_error("fyers", "quote socket unavailable: timeout") == (
            "quote socket unavailable: timeout"
        )

    def test_empty_error_still_yields_a_line(self):
        from api.broker_hub.adapters.base import sanitize_adapter_error

        assert sanitize_adapter_error("fyers", "") != ""

    def test_sanitizer_is_idempotent(self):
        """Adapters sanitize, then the hub/bridge does — it must not nest."""
        from api.broker_hub.adapters.base import sanitize_adapter_error

        once = sanitize_adapter_error("fyers_tbt", self.RAW_403)
        twice = sanitize_adapter_error("fyers_tbt", once)
        assert twice == once
        assert twice.count("session expired or rejected") == 1
        assert twice.count("Settings") == 1

    @pytest.mark.parametrize(
        "raw",
        [
            "Authorization: Bearer FAKEJWT123",
            "handshake failed set-cookie: __cf_bm=SECRETCOOKIEVALUE",
            "request headers {'authorization': 'Bearer FAKEJWT123'}",
        ],
    )
    def test_sanitizer_redacts_tokens_without_blob_markers(self, raw):
        from api.broker_hub.adapters.base import sanitize_adapter_error

        out = sanitize_adapter_error("fyers", raw)
        assert "FAKEJWT123" not in out
        assert "SECRETCOOKIEVALUE" not in out
        assert "[redacted]" in out

    @pytest.mark.parametrize(
        "raw", ["{'error': 'boom'}", "['error', 'boom']", "[redacted] boom"]
    )
    def test_sanitizer_never_starts_with_a_bare_repr(self, raw):
        from api.broker_hub.adapters.base import sanitize_adapter_error

        out = sanitize_adapter_error("fyers", raw)
        assert not out.startswith(("{", "["))
        assert out.startswith("Fyers")
        assert out == sanitize_adapter_error("fyers", out), "must stay idempotent"


class TestUpstoxErrorSanitization:
    """The V3 streamer callbacks must not forward raw SDK exceptions."""

    def _install_fake_sdk(self, monkeypatch, streamer_cls):
        import sys
        import types

        class Config:
            access_token = None

        fake = types.ModuleType("upstox_client")
        fake.ApiClient = lambda *a, **k: object()
        fake.Configuration = Config
        fake.MarketDataStreamerV3 = streamer_cls
        monkeypatch.setitem(sys.modules, "upstox_client", fake)
        monkeypatch.setattr("api.upstox_token.get_upstox_token", lambda: "tok")

    def test_streamer_error_callback_is_sanitized(self, monkeypatch):
        from api.broker_hub.adapters.upstox import UpstoxAdapter

        handlers = {}

        class Streamer:
            def __init__(self, *a, **k):
                pass

            def on(self, event, callback):
                handlers[event] = callback

            def connect(self):
                pass

            def subscribe(self, *a, **k):
                pass

        self._install_fake_sdk(monkeypatch, Streamer)
        errors = []
        UpstoxAdapter(access_token="tok").connect(
            ["NSE_EQ|INE0"], on_tick=lambda s, t: None, on_error=errors.append
        )

        handlers["error"](RuntimeError("Authorization: Bearer FAKEJWT123"))

        assert len(errors) == 1
        assert "FAKEJWT123" not in errors[0]
        assert "[redacted]" in errors[0]

    def test_subscribe_failure_in_on_open_is_sanitized(self, monkeypatch):
        from api.broker_hub.adapters.upstox import UpstoxAdapter

        handlers = {}

        class Streamer:
            def __init__(self, *a, **k):
                pass

            def on(self, event, callback):
                handlers[event] = callback

            def connect(self):
                pass

            def subscribe(self, *a, **k):
                raise RuntimeError("access_token=FAKEJWT123 rejected")

        self._install_fake_sdk(monkeypatch, Streamer)
        errors = []
        UpstoxAdapter(access_token="tok").connect(
            ["NSE_EQ|INE0"], on_tick=lambda s, t: None, on_error=errors.append
        )

        handlers["open"]()

        assert len(errors) == 1
        assert "FAKEJWT123" not in errors[0]


class TestRedactSensitiveBearer:
    """Direct base callers must not leak ``Bearer <token>`` either.

    The base header regex stops at the space after the scheme, so the Bearer
    form is redacted first inside ``redact_sensitive`` itself (mirroring the
    ``api.log_redaction`` wrapper). Fake tokens only.
    """

    @pytest.mark.parametrize(
        "text,expected",
        [
            ("Authorization: Bearer FAKEJWT123", "Authorization: [redacted]"),
            ("Authorization: bearer FAKEJWT123", "Authorization: [redacted]"),
            ("Authorization:  Bearer\tFAKEJWT123", "Authorization: [redacted]"),
            ("Authorization: Bearer", "Authorization: [redacted]"),
            ("Bearer FAKEJWT123", "Bearer [redacted]"),
            ("bearer FAKEJWT123", "bearer [redacted]"),
            ("BEARER FAKEJWT123", "BEARER [redacted]"),
            (
                "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig-_~+/=",
                "Bearer [redacted]",
            ),
            (
                "x Bearer FAKEJWT123 y Bearer SECONDFAKE456 z",
                "x Bearer [redacted] y Bearer [redacted] z",
            ),
            (
                "access_token=FAKEJWT123 Authorization: Bearer FAKEJWT123 end",
                "access_token=[redacted] Authorization: [redacted] end",
            ),
            ("'Authorization': 'Bearer FAKEJWT123'", "'Authorization': '[redacted]'"),
        ],
    )
    def test_bearer_tokens_are_redacted(self, text, expected):
        from api.broker_hub.adapters.base import redact_sensitive

        out = redact_sensitive(text)
        assert out == expected
        assert "FAKEJWT123" not in out
        assert "SECONDFAKE456" not in out
        assert "[redacted]" in out

    @pytest.mark.parametrize(
        "text",
        [
            "Authorization: Bearer FAKEJWT123",
            "Bearer FAKEJWT123",
            "bearer FAKEJWT123",
            "x Bearer FAKEJWT123 y Bearer SECONDFAKE456 z",
            "'Authorization': 'Bearer FAKEJWT123'",
        ],
    )
    def test_redaction_is_idempotent(self, text):
        from api.broker_hub.adapters.base import redact_sensitive

        once = redact_sensitive(text)
        assert redact_sensitive(once) == once

    @pytest.mark.parametrize(
        "text",
        [
            "msg Bearer",
            "BearerToken FAKEJWT123",
            "bearerish FAKEJWT123",
            "xBearer FAKEJWT123",
        ],
    )
    def test_word_boundary_non_matches_are_untouched(self, text):
        from api.broker_hub.adapters.base import redact_sensitive

        assert redact_sensitive(text) == text

    def test_base_wrapper_and_filter_agree_and_compose(self):
        """Base, log_redaction wrapper, and its filter emit identical text."""
        import logging

        from api.broker_hub.adapters.base import redact_sensitive as base_redact
        from api.log_redaction import (
            RedactBrokerErrorBlob,
            redact_sensitive as wrapper_redact,
        )

        cases = [
            "Authorization: Bearer FAKEJWT123",
            "Authorization:  Bearer\tFAKEJWT123",
            "Authorization: Bearer",
            "Bearer FAKEJWT123",
            "bearer FAKEJWT123",
            "x Bearer FAKEJWT123 y Bearer SECONDFAKE456 z",
            "access_token=FAKEJWT123 Authorization: Bearer FAKEJWT123 end",
            "'Authorization': 'Bearer FAKEJWT123'",
            "msg Bearer",
            "BearerToken FAKEJWT123",
            "Handshake 403 -+-+- {'set-cookie': '__cf_bm=SECRETCOOKIEVALUE'} -+-+- b''",
        ]
        for text in cases:
            once = base_redact(text)
            assert wrapper_redact(text) == once, text
            assert wrapper_redact(once) == once, text
            assert wrapper_redact(wrapper_redact(text)) == wrapper_redact(text), text
            record = logging.LogRecord("websockets", logging.ERROR, "path", 1, text, None, None)
            RedactBrokerErrorBlob().filter(record)
            assert record.getMessage() == once, text

