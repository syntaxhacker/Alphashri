"""Wave 1: ``UPSTOX_ANALYTICS_TOKEN`` is the single Upstox credential.

The resolver has no OAuth/DB/file/env fallbacks, no cache and no validation
call. Consumer migrations (options, live stream, watch, brokers) belong to
later waves; this file pins the shared resolver contract only.
"""

import logging
import sys
from pathlib import Path
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

ANALYTICS_TOKEN = "analytics-one-year-token"
LEGACY_TOKEN = "legacy-oauth-token"
ROTATED_TOKEN = "rotated-one-year-token"


@pytest.fixture(autouse=True)
def _analytics_only_env(monkeypatch):
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", ANALYTICS_TOKEN)
    monkeypatch.delenv("UPSTOX_ACCESS_TOKEN", raising=False)


@pytest.mark.unit
def test_get_upstox_token_reads_only_the_analytics_env(monkeypatch):
    import api.upstox_token as ut

    monkeypatch.setenv("UPSTOX_ACCESS_TOKEN", LEGACY_TOKEN)

    def forbidden_lookup(broker):
        raise AssertionError("resolver must not touch the OAuth DB row")

    monkeypatch.setattr("db.models.get_shared_broker_token", forbidden_lookup)
    assert ut.get_upstox_token() == ANALYTICS_TOKEN


@pytest.mark.unit
def test_get_upstox_token_strips_whitespace(monkeypatch):
    import api.upstox_token as ut

    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", f"  {ANALYTICS_TOKEN}\n\t")
    assert ut.get_upstox_token() == ANALYTICS_TOKEN


@pytest.mark.unit
@pytest.mark.parametrize("value", [None, "", "  \t "], ids=["unset", "empty", "blank"])
def test_missing_analytics_token_raises_503(monkeypatch, caplog, value):
    import api.upstox_token as ut

    monkeypatch.setenv("UPSTOX_ACCESS_TOKEN", LEGACY_TOKEN)
    if value is None:
        monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
    else:
        monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", value)

    with caplog.at_level(logging.WARNING, logger="api.upstox_token"):
        with pytest.raises(HTTPException) as exc:
            ut.get_upstox_token()
    assert exc.value.status_code == 503
    detail = exc.value.detail
    assert isinstance(detail, dict)
    assert detail["code"] == "upstox_credential_missing"
    assert detail["message"] == "Upstox isn't connected, so live market data can't load."
    assert detail["hint"] == "Reconnect Upstox in Settings → Brokers, then retry."
    assert "UPSTOX_ANALYTICS_TOKEN" not in str(detail)
    assert LEGACY_TOKEN not in str(detail)
    # The operator detail (env var name) belongs in the server log only.
    assert "UPSTOX_ANALYTICS_TOKEN" in caplog.text


@pytest.mark.unit
def test_legacy_token_never_substitutes_for_missing_analytics_token(monkeypatch):
    import api.upstox_token as ut

    monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
    monkeypatch.setenv("UPSTOX_ACCESS_TOKEN", LEGACY_TOKEN)
    with pytest.raises(HTTPException) as exc:
        ut.get_upstox_token()
    assert exc.value.status_code == 503


@pytest.mark.unit
def test_oauth_db_and_token_file_are_not_consulted(monkeypatch, tmp_path):
    import api.upstox_token as ut

    def forbidden_lookup(broker):
        raise AssertionError("OAuth DB lookup must not happen on the single-source path")

    monkeypatch.setattr("db.models.get_shared_broker_token", forbidden_lookup)
    (tmp_path / ".upstox_token.json").write_text(
        '{"access_token": "legacy-file-token"}', encoding="utf-8"
    )
    assert ut.get_upstox_token() == ANALYTICS_TOKEN


@pytest.mark.unit
def test_resolver_re_reads_env_on_every_call(monkeypatch):
    import api.upstox_token as ut

    assert ut.get_upstox_token() == ANALYTICS_TOKEN
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", ROTATED_TOKEN)
    assert ut.get_upstox_token() == ROTATED_TOKEN


@pytest.mark.unit
def test_resolver_does_not_call_validate_token(monkeypatch):
    import upstox_trader.config_and_utils.upstox_auth as auth

    import api.upstox_token as ut

    validate = MagicMock()
    monkeypatch.setattr(auth.UpstoxAuthHandler, "validate_token", validate)
    assert ut.get_upstox_token() == ANALYTICS_TOKEN
    validate.assert_not_called()


@pytest.mark.unit
def test_resolver_module_contains_no_fallback_implementation():
    import api.upstox_token as ut

    source = Path(ut.__file__).read_text(encoding="utf-8")
    for forbidden in (
        "get_shared_broker_token",
        ".upstox_token.json",
        "UPSTOX_ACCESS_TOKEN",
        "validate_token",
    ):
        assert forbidden not in source


@pytest.mark.unit
def test_deprecated_shims_delegate_to_the_one_resolver(monkeypatch):
    import api.upstox_token as ut

    assert ut.resolve_analytics_token is ut.get_upstox_token
    assert ut.get_upstox_token() == ANALYTICS_TOKEN
    assert ut.resolve_upstox_token(use_env=True, cache_ttl=30) == ANALYTICS_TOKEN
    assert ut.require_upstox_token(use_env=False, cache_ttl=0) == ANALYTICS_TOKEN
    assert ut.clear_upstox_token_cache() is None
    for shim in (ut.resolve_upstox_token, ut.require_upstox_token, ut.clear_upstox_token_cache):
        assert "deprecated" in (shim.__doc__ or "").lower()

    monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN", raising=False)
    calls = (
        ut.resolve_analytics_token,
        lambda: ut.resolve_upstox_token(use_env=True),
        lambda: ut.require_upstox_token(cache_ttl=5),
    )
    for call in calls:
        with pytest.raises(HTTPException) as exc:
            call()
        assert exc.value.status_code == 503
