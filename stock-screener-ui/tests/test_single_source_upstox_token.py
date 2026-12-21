"""Regression: script token lookup goes through the one analytics resolver."""
import sys
from pathlib import Path

import pytest
import requests
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).parent.parent))

from api import upstox_token
from scripts import upstox_common

ANALYTICS_ENV = "UPSTOX_ANALYTICS_TOKEN"


@pytest.mark.unit
def test_token_uses_the_analytics_resolver(monkeypatch):
    monkeypatch.setenv(ANALYTICS_ENV, "  analytics-value  ")
    assert upstox_common.token() == "analytics-value"


@pytest.mark.unit
def test_token_with_source_reports_a_single_honest_source(monkeypatch):
    monkeypatch.setenv(ANALYTICS_ENV, "analytics-value")
    assert upstox_common.token_with_source() == ("analytics-value", ANALYTICS_ENV)


@pytest.mark.unit
def test_missing_analytics_token_fails_loudly(monkeypatch):
    monkeypatch.delenv(ANALYTICS_ENV, raising=False)
    with pytest.raises(RuntimeError) as excinfo:
        upstox_common.token()
    assert "upstox_credential_missing" in str(excinfo.value)
    assert "Upstox isn't connected" in str(excinfo.value)
    # The CLI-facing RuntimeError must not expose the operator env var.
    assert ANALYTICS_ENV not in str(excinfo.value)


@pytest.mark.unit
def test_http_failure_is_translated_to_a_cli_error(monkeypatch):
    secret = "analytics-only-value"
    monkeypatch.setenv(ANALYTICS_ENV, secret)

    def _boom():
        raise HTTPException(status_code=503, detail=upstox_token._MISSING_TOKEN_DETAIL)

    monkeypatch.setattr(upstox_token, "get_upstox_token", _boom)
    with pytest.raises(RuntimeError) as excinfo:
        upstox_common.token()
    assert "upstox_credential_missing" in str(excinfo.value)
    assert "Upstox isn't connected" in str(excinfo.value)
    assert secret not in str(excinfo.value)


@pytest.mark.unit
def test_resolve_falls_back_to_the_single_source(monkeypatch):
    monkeypatch.setenv(ANALYTICS_ENV, "analytics-value")
    assert upstox_common._resolve("") == "analytics-value"
    assert upstox_common._resolve("supplied") == "supplied"


@pytest.mark.unit
def test_read_helper_picks_up_the_analytics_token(monkeypatch):
    monkeypatch.setenv(ANALYTICS_ENV, "analytics-value")
    seen = {}

    class _Response:
        def raise_for_status(self):
            return None

        def json(self):
            return {"data": {}}

    def _fake_get(url, params=None, headers=None, timeout=None):
        seen["headers"] = headers
        return _Response()

    monkeypatch.setattr(requests, "get", _fake_get)
    upstox_common.get("/health-check", rate_limit=False)
    assert seen["headers"]["Authorization"] == "Bearer analytics-value"
