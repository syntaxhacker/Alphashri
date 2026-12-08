"""Analytics Token is an explicit, read-only-only Upstox credential channel.

The daily-expiring OAuth token lives in ``broker_connections`` / the token file;
the 1-year Analytics Token lives in its own env var. Read-only market-data
consumers may opt into the latter, but broker/order paths must never see it.
"""

import sys
from pathlib import Path
from unittest.mock import MagicMock

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

ANALYTICS_TOKEN = "analytics-one-year-token"
OAUTH_TOKEN = "oauth-daily-token"


@pytest.fixture(autouse=True)
def _isolated_tokens(monkeypatch, tmp_path):
    import api.upstox_token as ut

    monkeypatch.setattr(ut, "TOKEN_FILE", tmp_path / ".upstox_token.json")
    monkeypatch.setattr("db.models.get_shared_broker_token", lambda broker: None)
    monkeypatch.delenv("UPSTOX_ACCESS_TOKEN", raising=False)
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", ANALYTICS_TOKEN)
    ut.clear_upstox_token_cache()
    yield
    ut.clear_upstox_token_cache()


@pytest.mark.unit
def test_resolver_reads_only_the_dedicated_env_var(monkeypatch):
    import api.upstox_token as ut

    def forbidden_lookup(broker):
        raise AssertionError("analytics path must not touch the OAuth DB row")

    monkeypatch.setattr("db.models.get_shared_broker_token", forbidden_lookup)
    ut.TOKEN_FILE.write_text('{"access_token": "oauth-file-token"}')
    monkeypatch.setenv("UPSTOX_ACCESS_TOKEN", "manual-env-token")

    assert ut.resolve_analytics_token() == ANALYTICS_TOKEN

    monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN")
    assert ut.resolve_analytics_token() is None


@pytest.mark.unit
def test_options_read_prefers_analytics_without_db_or_file_token():
    from api.options import get_upstox_token

    assert get_upstox_token() == ANALYTICS_TOKEN


@pytest.mark.unit
def test_live_stream_read_prefers_analytics_without_db_or_file_token():
    from api.paper.live_stream import _get_upstox_token

    assert _get_upstox_token() == ANALYTICS_TOKEN


@pytest.mark.unit
def test_options_falls_back_to_oauth_when_analytics_absent(monkeypatch):
    import api.upstox_token as ut
    from api.options import get_upstox_token

    monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN")
    monkeypatch.setattr(
        "db.models.get_shared_broker_token",
        lambda broker: {"access_token": OAUTH_TOKEN},
    )

    assert get_upstox_token() == OAUTH_TOKEN
    assert ut.resolve_analytics_token() is None


@pytest.mark.unit
def test_live_stream_falls_back_to_oauth_when_analytics_absent(monkeypatch):
    from api.paper.live_stream import _get_upstox_token

    monkeypatch.delenv("UPSTOX_ANALYTICS_TOKEN")
    monkeypatch.setattr(
        "db.models.get_shared_broker_token",
        lambda broker: {"access_token": OAUTH_TOKEN},
    )

    assert _get_upstox_token() == OAUTH_TOKEN


@pytest.mark.unit
def test_analytics_path_never_calls_validate_token(monkeypatch):
    import upstox_trader.config_and_utils.upstox_auth as auth

    validate = MagicMock()
    monkeypatch.setattr(auth.UpstoxAuthHandler, "validate_token", validate)

    from api.options import get_upstox_token
    from api.paper.live_stream import _get_upstox_token

    assert get_upstox_token() == ANALYTICS_TOKEN
    assert _get_upstox_token() == ANALYTICS_TOKEN
    validate.assert_not_called()


@pytest.mark.unit
def test_watch_ltp_skips_oauth_expiry_and_refresh_on_analytics(monkeypatch):
    import requests
    import chart_patterns.watch as watch

    monkeypatch.setattr(watch, "_upstox_token_expired", lambda: pytest.fail(
        "OAuth expiry gate must not run for the 1-year Analytics Token"
    ))
    monkeypatch.setattr(
        watch, "_try_refresh_upstox_token", lambda: pytest.fail("no OAuth refresh")
    )
    monkeypatch.setattr(
        watch, "_instrument_keys", lambda symbols: {s: f"KEY:{s}" for s in symbols}
    )

    used = []

    class _Resp:
        status_code = 200

        def json(self):
            return {"data": {"KEY:AAA": {"last_price": 111.0}}}

    def fake_get(url, params=None, headers=None, timeout=None):
        used.append(headers["Authorization"])
        return _Resp()

    monkeypatch.setattr(requests, "get", fake_get)

    assert watch._token() == ANALYTICS_TOKEN
    assert watch._ltp_prices(["AAA"]) == {"AAA": 111.0}
    assert used == [f"Bearer {ANALYTICS_TOKEN}"]


@pytest.mark.unit
def test_broker_and_oauth_resolvers_ignore_analytics_env(monkeypatch):
    import api.brokers as brokers
    import api.upstox_token as ut

    # brokers binds this helper at import, so the autouse db.models stub cannot
    # reach it; stub the name it calls to keep the unit test off the real DB.
    db_lookup = MagicMock(return_value=None)
    monkeypatch.setattr(brokers, "get_shared_broker_token", db_lookup)

    assert ut.resolve_upstox_token(use_env=False) is None
    assert ut.resolve_upstox_token(use_env=True) is None

    monkeypatch.setattr(
        brokers, "TOKEN_FILE", Path("/definitely/not/a/token/file.json")
    )
    assert brokers._get_upstox_token_from_db() is None
    assert brokers._get_token_status()["connected"] is False
    db_lookup.assert_called_with("upstox")
