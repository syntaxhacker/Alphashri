"""Cached Upstox clients must take their token from the single resolver."""

from types import SimpleNamespace
from unittest.mock import patch

import pytest

import market_data.market_data as md


@pytest.fixture(autouse=True)
def analytics_token(monkeypatch):
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "analytics-token-for-tests")


def test_cached_client_reloads_a_missing_token(monkeypatch):
    auth = SimpleNamespace(access_token=None)
    client = SimpleNamespace(auth_handler=auth)
    monkeypatch.setattr(md, "_client_cache", client)

    assert md.get_api_client() is client
    assert auth.access_token == "analytics-token-for-tests"


def test_cached_client_with_a_token_is_not_reloaded(monkeypatch):
    auth = SimpleNamespace(access_token="already-there")
    client = SimpleNamespace(auth_handler=auth)
    monkeypatch.setattr(md, "_client_cache", client)

    assert md.get_api_client() is client
    assert auth.access_token == "already-there"


def test_missing_analytics_token_leaves_the_client_tokenless(monkeypatch):
    monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
    auth = SimpleNamespace(access_token=None)
    client = SimpleNamespace(auth_handler=auth)
    monkeypatch.setattr(md, "_client_cache", client)

    assert md.get_api_client() is client
    assert auth.access_token is None


def test_fresh_client_overrides_the_sdk_loaded_token(monkeypatch):
    auth = SimpleNamespace(access_token="sdk-loaded-token")
    client = SimpleNamespace(auth_handler=auth)
    monkeypatch.setattr(md, "_client_cache", None)

    with patch(
        "upstox_trader.config_and_utils.upstox_api.UpstoxAPI",
        return_value=client,
    ):
        assert md.get_api_client() is client

    assert auth.access_token == "analytics-token-for-tests"
