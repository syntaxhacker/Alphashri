"""Broker/transport error logs must not carry cookies or raw HTTP responses.

The adapter sanitizer only covers errors that flow through our code. The
``websockets`` library logs the failing handshake itself, so a logging filter is
the only thing that can catch those lines.
"""

import io
import logging
import os
import subprocess
import sys
from pathlib import Path

import pytest

from api.broker_hub.adapters.base import redact_sensitive
from api.log_redaction import (
    RedactBrokerErrorBlob,
    add_redaction_filter,
    install_error_redaction,
    redact_sensitive as log_redact_sensitive,  # Bearer-aware wrapper
)

pytestmark = pytest.mark.unit

RAW = (
    "Handshake status 403 Forbidden -+-+- {'date': 'Thu, 17 Sep 2026 07:31:03 GMT', "
    "'set-cookie': '__cf_bm=SECRETCOOKIEVALUE; HttpOnly; Secure; Path=/', "
    "'cf-ray': 'a3c668b7db28aa6a-MAA', 'server': 'cloudflare'} -+-+- b''"
)


def _record(msg, args=None, name="websockets", level=logging.ERROR, exc_info=None):
    return logging.LogRecord(name, level, "path", 1, msg, args, exc_info)


class TestRedactSensitive:
    def test_blob_is_replaced_not_truncated(self):
        out = redact_sensitive(RAW)
        assert out.startswith("Handshake status 403 Forbidden")
        assert "[redacted]" in out
        assert "SECRETCOOKIEVALUE" not in out
        assert "cf-ray" not in out
        assert "-+-+-" not in out

    @pytest.mark.parametrize(
        "text",
        [
            "set-cookie: __cf_bm=abc123; Path=/",
            "'cf-ray': 'abc-MAA'",
            "Authorization: Bearer eyJhbGciOi",
            "access_token=supersecret",
        ],
    )
    def test_bare_header_values_are_redacted(self, text):
        assert "abc" not in redact_sensitive(text) or "[redacted]" in redact_sensitive(text)

    def test_clean_line_is_unchanged(self):
        assert redact_sensitive("orderflow recorder: no tick for SBIN in 19s") == (
            "orderflow recorder: no tick for SBIN in 19s"
        )


class TestBearerTokenRedaction:
    """``Authorization: Bearer <token>`` must not leak the token.

    The base header regex stops at the space after the scheme, leaving the
    token in clear text; ``api.log_redaction.redact_sensitive`` redacts the
    ``Bearer`` + token form first. Fake tokens only.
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
        out = log_redact_sensitive(text)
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
        once = log_redact_sensitive(text)
        assert log_redact_sensitive(once) == once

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
        assert log_redact_sensitive(text) == text

    def test_filter_redacts_bearer_token(self):
        rec = _record("login failed Authorization: Bearer FAKEJWT123 retry")
        RedactBrokerErrorBlob().filter(rec)
        message = rec.getMessage()
        assert "FAKEJWT123" not in message
        assert "[redacted]" in message


class TestQueryTokenRedaction:
    """The app JWT travels in WS query strings; access logs must not keep it."""

    @pytest.mark.parametrize(
        "text,expected",
        [
            (
                "GET /ws/nifty/report?token=FAKEJWT123 HTTP/1.1",
                "GET /ws/nifty/report?token=[redacted] HTTP/1.1",
            ),
            (
                "ws://h/ws/fyers/ticks?symbol=NIFTY&token=FAKEJWT123",
                "ws://h/ws/fyers/ticks?symbol=NIFTY&token=[redacted]",
            ),
            ("?access_token=FAKEJWT123", "?access_token=[redacted]"),
            ("?expiry=2026-10-29&tf=5m", "?expiry=2026-10-29&tf=5m"),
        ],
    )
    def test_query_tokens_are_redacted(self, text, expected):
        out = log_redact_sensitive(text)
        assert out == expected
        assert "FAKEJWT123" not in out

    def test_query_redaction_is_idempotent(self):
        once = log_redact_sensitive("ws://h/ws/nifty/report?token=FAKEJWT123")
        assert log_redact_sensitive(once) == once

    def test_filter_redacts_uvicorn_access_args(self):
        rec = _record(
            '%s - "%s %s HTTP/%s" %s',
            ("1.2.3.4:9999", "GET", "/ws/nifty/report?token=FAKEJWT123", "1.1", 101),
            name="uvicorn.access",
        )
        assert RedactBrokerErrorBlob().filter(rec) is True
        message = rec.getMessage()
        assert "FAKEJWT123" not in message
        assert "token=[redacted]" in message

    def test_filter_redacts_uvicorn_error_ws_handshake_args(self):
        # uvicorn logs WS handshakes on uvicorn.error (not .access), and the
        # path %-arg carries the query string with the app JWT.
        rec = _record(
            '%s - "WebSocket %s" [accepted]',
            ("1.2.3.4:9999", "/ws/nifty/report?token=FAKEJWT123"),
            name="uvicorn.error",
        )
        assert RedactBrokerErrorBlob().filter(rec) is True
        message = rec.getMessage()
        assert "FAKEJWT123" not in message
        assert "token=[redacted]" in message


class TestRedactFilter:
    def test_rewrites_a_record_carrying_the_blob(self):
        rec = _record(RAW)
        assert RedactBrokerErrorBlob().filter(rec) is True
        assert "SECRETCOOKIEVALUE" not in rec.getMessage()
        assert "[redacted]" in rec.getMessage()

    def test_handles_lazy_percent_formatting(self):
        rec = _record("Handshake %s -+-+- secret-cookie -+-+- b''", ("403 Forbidden",))
        RedactBrokerErrorBlob().filter(rec)
        message = rec.getMessage()
        assert "403 Forbidden" in message
        assert "secret-cookie" not in message

    def test_args_redacted_in_place_preserving_shape(self):
        # uvicorn's AccessFormatter unpacks record.args directly; collapsing
        # to args=() would break it. Secrets in args are redacted in place.
        rec = _record(
            '%s - "%s %s HTTP/%s" %s',
            ("1.2.3.4:9999", "GET", "/x?h=Bearer FAKEJWT123", "1.1", 200),
            name="uvicorn.access",
        )
        RedactBrokerErrorBlob().filter(rec)
        assert len(rec.args) == 5
        assert rec.args[2] == "/x?h=Bearer [redacted]"
        assert rec.args[4] == 200
        message = rec.getMessage()
        assert "FAKEJWT123" not in message
        assert "[redacted]" in message

    def test_leaves_clean_records_alone(self):
        rec = _record("orderflow recorder: no tick for SBIN in 19s")
        before = rec.getMessage()
        RedactBrokerErrorBlob().filter(rec)
        assert rec.getMessage() == before

    def test_never_raises_on_a_broken_record(self):
        rec = _record("bad %s %s", ("only-one",))
        # A formatting error must not propagate out of the filter.
        assert RedactBrokerErrorBlob().filter(rec) is True


class TestExcTextRedaction:
    """Handlers format tracebacks from exc_info after filters run, so the
    filter must pre-format exc_info into a redacted exc_text."""

    def test_exc_info_token_is_redacted_and_lines_intact(self):
        try:
            raise ValueError("Bearer FAKEJWT123")
        except ValueError:
            exc_info = sys.exc_info()
        rec = _record("boom", exc_info=exc_info)
        assert RedactBrokerErrorBlob().filter(rec) is True
        assert rec.exc_info is None
        assert rec.exc_text
        assert "FAKEJWT123" not in rec.exc_text
        assert "[redacted]" in rec.exc_text
        formatted = logging.Formatter("%(message)s").format(rec)
        assert "FAKEJWT123" not in formatted
        assert "Traceback (most recent call last):" in formatted
        assert "ValueError: Bearer [redacted]" in formatted
        # Line shape survives (not collapsed to one line by the base \s+ rule).
        assert rec.exc_text.count("\n") >= 2

    def test_exc_text_already_set_is_redacted_in_place(self):
        try:
            raise ValueError("Bearer FAKEJWT123")
        except ValueError:
            exc_info = sys.exc_info()
        rec = _record("boom", exc_info=exc_info)
        rec.exc_text = "Traceback (most recent call last):\nValueError: Bearer FAKEJWT123\n"
        RedactBrokerErrorBlob().filter(rec)
        assert "FAKEJWT123" not in rec.exc_text
        assert "[redacted]" in rec.exc_text
        assert rec.exc_info is None
        formatted = logging.Formatter("%(message)s").format(rec)
        assert "FAKEJWT123" not in formatted
        assert "ValueError: Bearer [redacted]" in formatted

    def test_clean_traceback_still_formats(self):
        try:
            raise ValueError("plain boom")
        except ValueError:
            exc_info = sys.exc_info()
        rec = _record("boom", exc_info=exc_info)
        RedactBrokerErrorBlob().filter(rec)
        formatted = logging.Formatter("%(message)s").format(rec)
        assert "ValueError: plain boom" in formatted
        assert "Traceback (most recent call last):" in formatted

    def test_broken_msg_still_redacts_traceback(self):
        try:
            raise ValueError("Bearer FAKEJWT123")
        except ValueError:
            exc_info = sys.exc_info()
        rec = _record("bad %s %s", ("only-one",), exc_info=exc_info)
        assert RedactBrokerErrorBlob().filter(rec) is True
        assert rec.exc_text
        assert "FAKEJWT123" not in rec.exc_text


class TestInstall:
    def test_installs_on_root_handlers_and_watched_loggers(self):
        import api.log_redaction as mod

        root = logging.getLogger()
        handler = logging.NullHandler()
        root.addHandler(handler)
        original = set(handler.filters)
        mod._reset_for_tests()
        try:
            install_error_redaction()
            assert any(isinstance(f, RedactBrokerErrorBlob) for f in handler.filters)
            assert any(
                isinstance(f, RedactBrokerErrorBlob)
                for f in logging.getLogger("websockets").filters
            )
        finally:
            handler.filters = [f for f in handler.filters if f in original]
            root.removeHandler(handler)
            mod._reset_for_tests()

    def test_is_idempotent(self):
        import api.log_redaction as mod

        handler = logging.NullHandler()
        logging.getLogger().addHandler(handler)
        mod._reset_for_tests()
        try:
            install_error_redaction()
            install_error_redaction()
            added = [f for f in handler.filters if isinstance(f, RedactBrokerErrorBlob)]
            assert len(added) == 1
        finally:
            logging.getLogger().removeHandler(handler)
            mod._reset_for_tests()

    def test_install_filters_last_resort(self):
        import api.log_redaction as mod

        last_resort = logging.lastResort
        assert last_resort is not None
        saved_filters = list(last_resort.filters)
        mod._reset_for_tests()
        try:
            install_error_redaction()
            assert any(isinstance(f, RedactBrokerErrorBlob) for f in last_resort.filters)
        finally:
            last_resort.filters = saved_filters
            mod._reset_for_tests()

    def test_last_resort_emissions_are_redacted_in_subprocess(self):
        # Faithful prod shape: fresh interpreter, root has no handlers
        # (uvicorn default), install filters lastResort, WARNING+ emissions
        # from root/httpx/generic loggers must not leak. Subprocess keeps
        # lastResort's global state out of this test process.
        root_dir = Path(__file__).resolve().parents[1]
        script = (
            "import logging, sys\n"
            "assert logging.getLogger().handlers == [], logging.getLogger().handlers\n"
            "from api.log_redaction import install_error_redaction\n"
            "install_error_redaction()\n"
            "logging.getLogger().warning('Authorization: Bearer FAKEJWT123 rootprobe')\n"
            "logging.getLogger('httpx').warning('Authorization: Bearer FAKEJWT123 httpxprobe')\n"
            "try:\n"
            "    raise ValueError('Bearer FAKEJWT123')\n"
            "except ValueError:\n"
            "    logging.getLogger('api.probe').exception('boom')\n"
            "sys.stderr.flush()\n"
        )
        env = {**os.environ, "CI_MODE": "1", "PYTHONPATH": str(root_dir)}
        proc = subprocess.run(
            [sys.executable, "-c", script],
            cwd=str(root_dir),
            env=env,
            capture_output=True,
            text=True,
            timeout=120,
        )
        assert proc.returncode == 0, proc.stderr
        assert "FAKEJWT123" not in proc.stderr
        assert proc.stderr.count("[redacted]") >= 3
        assert "Traceback (most recent call last):" in proc.stderr

    def test_uvicorn_access_own_handler_is_filtered(self):
        import api.log_redaction as mod

        logger = logging.getLogger("uvicorn.access")
        saved = (list(logger.handlers), list(logger.filters), logger.propagate, logger.level)
        stream = io.StringIO()
        handler = logging.StreamHandler(stream)
        handler.setLevel(logging.DEBUG)
        handler.setFormatter(logging.Formatter("%(message)s"))
        logger.addHandler(handler)
        logger.propagate = False  # uvicorn.access shape in prod config
        logger.setLevel(logging.DEBUG)
        mod._reset_for_tests()
        try:
            install_error_redaction()
            assert any(isinstance(f, RedactBrokerErrorBlob) for f in handler.filters)
            logger.info(
                '%s - "%s %s HTTP/%s" %s',
                "1.2.3.4:9999",
                "GET",
                "/x?h=Bearer FAKEJWT123",
                "1.1",
                200,
            )
            handler.flush()
            out = stream.getvalue()
            assert "FAKEJWT123" not in out
            assert "[redacted]" in out
        finally:
            logger.removeHandler(handler)
            logger.handlers = saved[0]
            logger.filters = saved[1]
            logger.propagate = saved[2]
            logger.level = saved[3]
            mod._reset_for_tests()

    def test_preexisting_own_handler_logger_is_filtered(self):
        # Gap: a non-watched logger with its own handler added BEFORE install
        # (news_poller FileHandler shape) must get the filter on that handler.
        import api.log_redaction as mod

        name = "probe_own_handler_preinstall"
        logger = logging.getLogger(name)
        stream = io.StringIO()
        handler = logging.StreamHandler(stream)
        handler.setLevel(logging.DEBUG)
        handler.setFormatter(logging.Formatter("%(message)s"))
        handler_saved_filters = list(handler.filters)
        logger.addHandler(handler)
        logger.propagate = False
        logger.setLevel(logging.DEBUG)
        mod._reset_for_tests()
        try:
            install_error_redaction()
            logger.error("Bearer FAKEJWT123 owncopy")
            handler.flush()
            out = stream.getvalue()
            assert "FAKEJWT123" not in out
            assert "[redacted]" in out
        finally:
            logger.removeHandler(handler)
            handler.filters = handler_saved_filters
            logger.propagate = True
            logger.setLevel(logging.NOTSET)
            logging.Logger.manager.loggerDict.pop(name, None)
            mod._reset_for_tests()

    def test_shared_handler_gets_a_single_filter(self):
        import api.log_redaction as mod

        names = ["probe_shared_a", "probe_shared_b"]
        loggers = [logging.getLogger(n) for n in names]
        handler = logging.NullHandler()
        for lg in loggers:
            lg.addHandler(handler)
        mod._reset_for_tests()
        try:
            install_error_redaction()
            added = [f for f in handler.filters if isinstance(f, RedactBrokerErrorBlob)]
            assert len(added) == 1
        finally:
            for lg in loggers:
                lg.removeHandler(handler)
            handler.filters = []
            for n in names:
                logging.Logger.manager.loggerDict.pop(n, None)
            mod._reset_for_tests()

    def test_add_redaction_filter_dedupes_and_redacts(self):
        # Creation-site helper (news_poller FileHandler path): applying it
        # twice leaves exactly one filter, returns the handler, and the
        # handler's own copy is redacted.
        import api.log_redaction as mod

        name = "probe_add_redaction_filter"
        logger = logging.getLogger(name)
        stream = io.StringIO()
        handler = logging.StreamHandler(stream)
        handler.setLevel(logging.DEBUG)
        handler.setFormatter(logging.Formatter("%(message)s"))
        handler_saved_filters = list(handler.filters)
        logger.addHandler(handler)
        logger.propagate = False
        logger.setLevel(logging.DEBUG)
        try:
            assert add_redaction_filter(handler) is handler
            assert add_redaction_filter(handler) is handler
            added = [f for f in handler.filters if isinstance(f, RedactBrokerErrorBlob)]
            assert len(added) == 1
            logger.error("Bearer FAKEJWT123 helperprobe")
            handler.flush()
            out = stream.getvalue()
            assert "FAKEJWT123" not in out
            assert "[redacted]" in out
        finally:
            logger.removeHandler(handler)
            handler.filters = handler_saved_filters
            logger.propagate = True
            logger.setLevel(logging.NOTSET)
            logging.Logger.manager.loggerDict.pop(name, None)
            mod._reset_for_tests()

    def test_rewalk_covers_handler_added_after_install(self):
        # Install is re-walkable: a handler added after the first install
        # leaks its own copy until a second install (no reset) re-walks it.
        import api.log_redaction as mod

        name = "probe_own_handler_postinstall"
        logger = logging.getLogger(name)
        stream = io.StringIO()
        handler = logging.StreamHandler(stream)
        handler.setLevel(logging.DEBUG)
        handler.setFormatter(logging.Formatter("%(message)s"))
        handler_saved_filters = list(handler.filters)
        mod._reset_for_tests()
        try:
            install_error_redaction()
            logger.addHandler(handler)
            logger.propagate = False
            logger.setLevel(logging.DEBUG)
            logger.error("Bearer FAKEJWT123 postinstall-first")
            handler.flush()
            assert "FAKEJWT123" in stream.getvalue()  # raw before re-walk
            stream.truncate(0)
            stream.seek(0)
            install_error_redaction()
            added = [f for f in handler.filters if isinstance(f, RedactBrokerErrorBlob)]
            assert len(added) == 1
            logger.error("Bearer FAKEJWT123 postinstall-second")
            handler.flush()
            out = stream.getvalue()
            assert "FAKEJWT123" not in out
            assert "[redacted]" in out
        finally:
            logger.removeHandler(handler)
            handler.filters = handler_saved_filters
            logger.propagate = True
            logger.setLevel(logging.NOTSET)
            logging.Logger.manager.loggerDict.pop(name, None)
            mod._reset_for_tests()


class TestJwtRedaction:
    """A bare JWT has no ``Bearer``/``token=`` context, but is still a credential."""

    JWT = (
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0."
        "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    )

    @pytest.mark.parametrize(
        "template",
        [
            "upstream said {jwt}",
            "ValueError('{jwt}')",
            '{{"token": "{jwt}"}}',
            "cookie value {jwt}",
            "x-unknown-header {jwt} end",
        ],
    )
    def test_bare_jwt_is_redacted(self, template):
        text = template.format(jwt=self.JWT)
        out = log_redact_sensitive(text)
        assert self.JWT not in out
        assert "[redacted]" in out

    def test_base_redactor_covers_jwt_too(self):
        # Adapters call the base redactor directly (no log wrapper).
        out = redact_sensitive(f"failed for {self.JWT}")
        assert self.JWT not in out
        assert "[redacted]" in out

    @pytest.mark.parametrize(
        "text",
        [
            "job cpj_e11e7e83f4334a1da81709ce884b7d0d",
            "SBIN 812.35 NIFTY 20987.65",
            "M&M.NS RELIANCE.NS 2026-12-23T15:30:00+05:30",
            "alpha.beta.gamma",
            "eyJnotajwt",
        ],
    )
    def test_non_jwt_values_are_kept(self, text):
        assert log_redact_sensitive(text) == text

    def test_jwt_redaction_is_idempotent(self):
        once = log_redact_sensitive(f"x {self.JWT} y")
        assert log_redact_sensitive(once) == once

    def test_filter_redacts_jwt(self):
        rec = _record(f"auth failed for {self.JWT}")
        assert RedactBrokerErrorBlob().filter(rec) is True
        assert self.JWT not in rec.getMessage()
        assert "[redacted]" in rec.getMessage()


class TestCookieValueRedaction:
    """Cookie header values (TradingView session ids, cf cookies) must not leak."""

    @pytest.mark.parametrize(
        "text,expected",
        [
            ("Cookie: a=SECRET1; b=SECRET2", "Cookie: a=[redacted]; b=[redacted]"),
            (
                "Set-Cookie: __cf_bm=SECRET1; HttpOnly; Path=/",
                "Set-Cookie: [redacted]; HttpOnly; Path=[redacted]",
            ),
            ("'Cookie': 'a=SECRET1; b=SECRET2'", "'Cookie': 'a=[redacted]; b=[redacted]'"),
            ("sessionid=SECRET1", "sessionid=[redacted]"),
            ("sessionid_sign=v1:SECRET1", "sessionid_sign=[redacted]"),
            ("csrftoken=SECRET1", "csrftoken=[redacted]"),
        ],
    )
    def test_cookie_values_are_redacted(self, text, expected):
        out = log_redact_sensitive(text)
        assert out == expected
        assert "SECRET1" not in out
        assert "SECRET2" not in out

    @pytest.mark.parametrize(
        "text",
        ["cookie_present=True", "cookie: refreshed for user 5", "cookies changed: True"],
    )
    def test_cookie_prose_is_kept(self, text):
        assert log_redact_sensitive(text) == text

    def test_cookie_redaction_is_idempotent(self):
        once = log_redact_sensitive("Cookie: a=SECRET1; b=SECRET2")
        assert log_redact_sensitive(once) == once


class TestApiKeyRedaction:
    """Key/secret assignments and provider key shapes are credentials too."""

    @pytest.mark.parametrize(
        "text",
        [
            "api_key=SECRETKEY123",
            "x-api-key: SECRETKEY123",
            "client_secret=SECRETKEY123",
            "UPSTOX_ANALYTICS_TOKEN=SECRETKEY123",
            "FYERS_SECRET_ID=SECRETKEY123",
            "OPENROUTER_API_KEY=SECRETKEY123",
            "JWT_SECRET_KEY=SECRETKEY123",
            "sk-live-SECRETKEY1234567890",
            "GET /api/x?api_key=SECRETKEY123",
            "GET /api/x?auth_code=SECRETKEY123&state=abc",
            "GET /api/x?password=SECRETKEY123",
        ],
    )
    def test_key_values_are_redacted(self, text):
        out = log_redact_sensitive(text)
        assert "SECRETKEY123" not in out
        assert "[redacted]" in out

    @pytest.mark.parametrize(
        "text",
        [
            "max_tokens=512",
            "token_type=bearer",
            "expires_in=3600",
            "symbol=SBIN&tf=5m",
            "cpj_e11e7e83f4334a1da81709ce884b7d0d",
            "812.35",
        ],
    )
    def test_legitimate_values_are_kept(self, text):
        assert log_redact_sensitive(text) == text
