#!/usr/bin/env python3
"""Unit tests for the bot's read-only Upstox credential contract."""

import os
import sys
from pathlib import Path
from unittest.mock import Mock

import pytest
from fastapi import HTTPException

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', '..'))

from upstox_trader.config_and_utils import upstox_auth

TOKEN = "analytics-token-value"
OTHER_TOKEN = "rotated-analytics-token"
MISSING = HTTPException(
    status_code=503,
    detail="Upstox credential not configured. Set UPSTOX_ANALYTICS_TOKEN in the environment.",
)


@pytest.fixture
def mock_resolver(monkeypatch):
    resolver = Mock(return_value=TOKEN)
    monkeypatch.setattr(upstox_auth, "get_upstox_token", resolver)
    return resolver


def make_handler():
    return upstox_auth.UpstoxAuthHandler("test_api_key", "test_api_secret", quiet=True)


def test_initialization_has_no_credential_until_load():
    handler = make_handler()
    assert handler.api_key == "test_api_key"
    assert handler.api_secret == "test_api_secret"
    assert handler.access_token is None
    assert handler.quiet


def test_load_token_delegates_to_single_resolver(mock_resolver):
    handler = make_handler()

    assert handler.load_token() is True
    assert handler.access_token == TOKEN
    mock_resolver.assert_called_once_with()


def test_load_token_re_reads_resolver_on_every_call(monkeypatch):
    resolver = Mock(side_effect=[TOKEN, OTHER_TOKEN])
    monkeypatch.setattr(upstox_auth, "get_upstox_token", resolver)
    handler = make_handler()

    handler.load_token()
    handler.load_token()

    assert handler.access_token == OTHER_TOKEN
    assert resolver.call_count == 2


def test_load_token_missing_raises_clear_runtime_error(monkeypatch):
    monkeypatch.setattr(upstox_auth, "get_upstox_token", Mock(side_effect=MISSING))
    handler = make_handler()

    with pytest.raises(RuntimeError, match="UPSTOX_ANALYTICS_TOKEN") as exc_info:
        handler.load_token()

    assert handler.access_token is None
    assert TOKEN not in str(exc_info.value)


def test_auth_module_has_no_legacy_token_sources():
    source = Path(upstox_auth.__file__).read_text(encoding="utf-8")
    for forbidden in (
        "get_shared_broker_token",
        ".upstox_token.json",
        "UPSTOX_ACCESS_TOKEN",
        "UPSTOX_CONFIG",
        "login/authorization",
        "/user/profile",
        "requests.",
    ):
        assert forbidden not in source


def test_resolver_is_loaded_from_the_app_single_source(monkeypatch):
    assert upstox_auth._RESOLVER_PATH.parent.name == "api"
    assert upstox_auth._RESOLVER_PATH.name == "upstox_token.py"

    resolver = upstox_auth._load_resolver()
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", TOKEN)
    assert resolver() == TOKEN

    monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
    with pytest.raises(HTTPException):
        resolver()


def test_get_headers_with_token(mock_resolver):
    handler = make_handler()
    handler.load_token()

    headers = handler.get_headers()

    assert headers == {
        "Accept": "application/json",
        "Api-Version": "2.0",
        "Authorization": f"Bearer {TOKEN}",
    }


def test_get_headers_without_token():
    headers = make_handler().get_headers()
    assert headers["Authorization"] == "Bearer None"


def test_validate_token_is_a_noop_returning_the_token(mock_resolver):
    handler = make_handler()

    assert handler.validate_token() == TOKEN
    assert handler.access_token == TOKEN
    mock_resolver.assert_called_once_with()


def test_validate_token_does_not_re_resolve_a_loaded_token(mock_resolver):
    handler = make_handler()
    handler.load_token()

    assert handler.validate_token() == TOKEN
    mock_resolver.assert_called_once_with()


def test_authenticate_only_resolves_the_credential(mock_resolver):
    handler = make_handler()

    assert handler.authenticate() is True
    assert handler.access_token == TOKEN
    mock_resolver.assert_called_once_with()


def test_authenticate_returns_false_when_credential_missing(monkeypatch):
    monkeypatch.setattr(upstox_auth, "get_upstox_token", Mock(side_effect=MISSING))

    assert make_handler().authenticate() is False


def test_refresh_shims_re_resolve(monkeypatch):
    resolver = Mock(return_value=OTHER_TOKEN)
    monkeypatch.setattr(upstox_auth, "get_upstox_token", resolver)
    handler = make_handler()
    handler.access_token = TOKEN

    assert handler.refresh_token() is True
    assert handler.handle_websocket_token_refresh() is True
    assert handler.access_token == OTHER_TOKEN
    assert resolver.call_count == 2


def test_save_token_is_a_noop(tmp_path, monkeypatch, mock_resolver):
    handler = make_handler()
    handler.load_token()
    monkeypatch.chdir(tmp_path)

    assert handler.save_token() is False
    assert list(tmp_path.iterdir()) == []


def test_create_upstox_auth_loads_token_without_validation(mock_resolver, monkeypatch):
    validate = Mock()
    monkeypatch.setattr(upstox_auth.UpstoxAuthHandler, "validate_token", validate)

    auth = upstox_auth.create_upstox_auth("test_key", "test_secret", quiet=True, validate=True)

    assert isinstance(auth, upstox_auth.UpstoxAuthHandler)
    assert auth.access_token == TOKEN
    assert auth.api_key == "test_key"
    assert auth.api_secret == "test_secret"
    validate.assert_not_called()


def test_get_authenticated_upstox_returns_read_only_client(mock_resolver):
    auth = upstox_auth.get_authenticated_upstox("test_key", "test_secret", quiet=True)

    assert auth.access_token == TOKEN
    assert auth.get_headers()["Authorization"] == f"Bearer {TOKEN}"
