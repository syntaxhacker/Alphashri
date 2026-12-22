"""OAuth state handling for the Fyers connect flow.

The auth URL used to carry a constant ``state=alphashri`` and the callback
exchanged any code it was given, so a third party could silently replace the
shared Fyers connection (login CSRF). These tests pin the state contract:
random, server-side, one-time, short-lived and bound to the initiating browser.
"""

import time
from urllib.parse import parse_qs, urlparse

import pytest

from api import brokers
from db.models import delete_broker_token, get_shared_broker_token
from tests.helpers.shared_session import SharedSession as _SharedSession

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _broker_helpers_use_test_db(db, monkeypatch):
    from db import database as db_module

    monkeypatch.setattr(
        db_module,
        "SessionLocal",
        lambda *args, **kwargs: _SharedSession(db),
    )
    clear = getattr(brokers, "clear_oauth_states", lambda: None)
    clear()
    yield
    clear()
    delete_broker_token("fyers", user_id=None)


@pytest.fixture
def fyers_creds(monkeypatch):
    monkeypatch.setattr("api.brokers._get_fyers_credentials", lambda: ("cid", "sec"))


class _FakeResponse:
    status_code = 200
    text = "ok"

    def json(self):
        return {"s": "ok", "access_token": "acc-1", "refresh_token": "ref-1"}


class _FakeClient:
    calls = 0

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def post(self, url, json=None):
        type(self).calls += 1
        return _FakeResponse()


def _mint_state(client) -> str:
    response = client.get("/api/brokers/fyers/auth", follow_redirects=False)
    assert response.status_code in (302, 307)
    location = response.headers["location"]
    assert "state=alphashri" not in location
    return parse_qs(urlparse(location).query)["state"][0]


def _callback(client, state=None, code="abc"):
    params = {"auth_code": code}
    if state is not None:
        params["state"] = state
    return client.get(
        "/api/brokers/fyers/callback", params=params, follow_redirects=False
    )


def test_auth_redirect_uses_a_random_state(client, fyers_creds):
    first = _mint_state(client)
    second = _mint_state(client)

    assert first and second
    assert first != second
    assert first != "alphashri"


def test_authenticated_initiation_binds_state_to_the_user(
    client, fyers_creds, auth_headers
):
    client.get("/api/brokers/fyers/auth", headers=auth_headers, follow_redirects=False)

    assert brokers._oauth_states
    assert all(user_id is not None for user_id, _ in brokers._oauth_states.values())


def test_callback_with_valid_state_exchanges_and_stores_token(
    client, fyers_creds, monkeypatch
):
    monkeypatch.setattr("api.brokers.httpx.AsyncClient", _FakeClient)
    state = _mint_state(client)

    response = _callback(client, state)

    assert response.status_code in (302, 307)
    assert "fyers=connected" in response.headers["location"]
    stored = get_shared_broker_token("fyers")
    assert stored is not None
    assert stored["access_token"] == "acc-1"
    assert stored["refresh_token"] == "ref-1"


def test_callback_without_state_is_rejected(client, fyers_creds):
    response = _callback(client, state=None)

    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "fyers_invalid_state"
    assert get_shared_broker_token("fyers") is None


def test_callback_with_unknown_state_is_rejected(client, fyers_creds):
    response = _callback(client, state="forged-state")

    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "fyers_invalid_state"
    assert get_shared_broker_token("fyers") is None


def test_callback_without_matching_cookie_is_rejected(
    client, fyers_creds, monkeypatch
):
    """A valid state stolen/planted in another browser must not be usable."""
    monkeypatch.setattr("api.brokers.httpx.AsyncClient", _FakeClient)
    state = _mint_state(client)
    client.cookies.clear()

    response = _callback(client, state)

    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "fyers_invalid_state"
    assert get_shared_broker_token("fyers") is None


def test_callback_replayed_state_is_rejected(client, fyers_creds, monkeypatch):
    monkeypatch.setattr("api.brokers.httpx.AsyncClient", _FakeClient)
    state = _mint_state(client)
    assert _callback(client, state).status_code in (302, 307)

    replay = _callback(client, state)

    assert replay.status_code == 403
    assert replay.json()["detail"]["code"] == "fyers_invalid_state"


def test_callback_expired_state_is_rejected(client, fyers_creds):
    state = _mint_state(client)
    brokers._oauth_states[state] = (None, time.monotonic() - 1)

    response = _callback(client, state)

    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "fyers_invalid_state"
    assert get_shared_broker_token("fyers") is None


def test_state_store_is_bounded(monkeypatch):
    monkeypatch.setattr(brokers, "FYERS_OAUTH_STATE_MAX", 5)

    for _ in range(20):
        brokers._issue_oauth_state()

    assert len(brokers._oauth_states) <= 5
