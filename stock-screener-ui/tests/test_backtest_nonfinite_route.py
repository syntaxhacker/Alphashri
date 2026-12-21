"""Route-level non-finite backtest inputs must be 422, never 500.

The Pydantic models in ``api/backtest_routes.py`` correctly reject
``Infinity``/``-Infinity``/``NaN``/``1e999`` in numeric fields, but FastAPI's
default 422 handler echoes the offending input; ``JSONResponse``'s strict
encoder then raises on the non-finite float and the generic exception
handler turns the validation error into an HTTP 500. ``api_server_fastapi``
registers a sanitizing ``RequestValidationError`` handler that returns a
``validation_error`` envelope with per-field ``field``/``message`` entries
and never echoes the submitted input; these tests pin it through the real
app with FastAPI ``TestClient``.

In-process only: the request is rejected before any endpoint body runs, so
no network, DB or Upstox token is touched. ``get_current_user`` is overridden
(the route resolves auth before validating the body, so this stands in for a
valid bearer token); one test pins the unauthenticated 401.
"""

import asyncio
import json
import os
import sys
from pathlib import Path
from types import SimpleNamespace

REPO_UI = Path(os.environ.get("WFO_REPO_UI", str(Path(__file__).resolve().parents[1])))
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)

import pytest

pytestmark = pytest.mark.unit

NONFINITE_TOKENS = [
    pytest.param("Infinity", "Infinity", id="Infinity"),
    pytest.param("-Infinity", "-Infinity", id="-Infinity"),
    pytest.param("NaN", "NaN", id="NaN"),
    pytest.param("1e999", "Infinity", id="1e999-overflow"),
]


@pytest.fixture(scope="module")
def app():
    import api_server_fastapi

    return api_server_fastapi.app


@pytest.fixture()
def authed_client(app):
    """TestClient on the real app with auth resolved to a valid user."""
    from fastapi.testclient import TestClient

    from api.auth import get_current_user

    previous = app.dependency_overrides.get(get_current_user)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=7)
    client = TestClient(app, raise_server_exceptions=False)
    try:
        yield client
    finally:
        if previous is None:
            app.dependency_overrides.pop(get_current_user, None)
        else:
            app.dependency_overrides[get_current_user] = previous
        client.close()


def _post_raw(client, path, payload):
    return client.post(
        path, content=payload, headers={"Content-Type": "application/json"}
    )


def _run_days(token):
    return f'{{"strategy": "orb", "symbols": ["SYNTH"], "days": {token}}}'


def _wfo_days(token):
    return (
        '{"symbols": ["SYNTH"], "train_bars": 10, "test_bars": 5, '
        f'"step_bars": 5, "days": {token}}}'
    )


def _wfo_train_bars(token):
    return (
        '{"symbols": ["SYNTH"], "test_bars": 5, "step_bars": 5, '
        f'"train_bars": {token}}}'
    )


def _assert_strict_json(body):
    # The response already came from JSONResponse's strict encoder; assert the
    # parsed body would survive a second strict round-trip (no NaN/Infinity).
    assert json.loads(json.dumps(body, allow_nan=False)) == body


def _validation_details(body):
    """Return the per-field entries of the stable validation_error envelope."""
    detail = body["detail"]
    assert isinstance(detail, dict), detail
    assert detail["code"] == "validation_error"
    assert isinstance(detail["message"], str) and detail["message"]
    details = detail["details"]
    assert isinstance(details, list) and details
    return details


def _assert_field_entry(entry, field):
    # Only the field location and human message survive; FastAPI's echoed
    # input/url/ctx must never be part of the envelope.
    assert set(entry) == {"field", "message"}, entry
    assert entry["field"] == field
    assert isinstance(entry["message"], str) and entry["message"]


class TestNonFiniteRouteInputs:
    @pytest.mark.parametrize("token,expected_input", NONFINITE_TOKENS)
    @pytest.mark.parametrize(
        "path,build_payload,field",
        [
            pytest.param("/api/backtest/run", _run_days, "days", id="run-days"),
            pytest.param("/api/backtest/walkforward", _wfo_days, "days", id="walkforward-days"),
            pytest.param(
                "/api/backtest/walkforward", _wfo_train_bars, "train_bars",
                id="walkforward-train-bars",
            ),
        ],
    )
    def test_nonfinite_numeric_field_is_422(
        self, authed_client, path, build_payload, field, token, expected_input
    ):
        resp = _post_raw(authed_client, path, build_payload(token))

        assert resp.status_code == 422, resp.text
        body = resp.json()
        _assert_strict_json(body)
        details = _validation_details(body)
        assert len(details) == 1, details
        entry = details[0]
        _assert_field_entry(entry, f"body.{field}")
        assert "finite" in entry["message"].lower()
        # The offending token is not echoed back, in any form.
        assert expected_input not in str(entry)

    def test_nonfinite_body_without_auth_is_401_not_500(self, app):
        # Auth is resolved before body validation, so the 422 path needs a
        # valid token; without one this must stay a clean 401.
        from fastapi.testclient import TestClient

        client = TestClient(app, raise_server_exceptions=False)
        try:
            resp = _post_raw(client, "/api/backtest/run", _run_days("Infinity"))
        finally:
            client.close()

        assert resp.status_code == 401, resp.text
        assert resp.json()["detail"] == "Not authenticated"

    @pytest.mark.parametrize(
        "path,payload,field,input_value,msg_fragment",
        [
            pytest.param(
                "/api/backtest/run",
                '{"strategy": "orb", "symbols": ["SYNTH"], "days": 0}',
                "days", 0, "greater than or equal to 1", id="run-days-below-min",
            ),
            pytest.param(
                "/api/backtest/run",
                '{"strategy": "orb", "symbols": ["SYNTH"], "days": 999999}',
                "days", 999999, "less than or equal to", id="run-days-above-max",
            ),
            pytest.param(
                "/api/backtest/walkforward",
                '{"symbols": ["SYNTH"], "days": 366}',
                "days", 366, "less than or equal to 365", id="walkforward-days-above-max",
            ),
            pytest.param(
                "/api/backtest/walkforward",
                '{"symbols": ["SYNTH"], "train_bars": 0}',
                "train_bars", 0, "greater than or equal to 1", id="walkforward-train-bars-zero",
            ),
            pytest.param(
                "/api/backtest/run",
                '{"strategy": "orb", "days": 30}',
                "symbols", {"strategy": "orb", "days": 30}, "Field required",
                id="run-missing-symbols",
            ),
        ],
    )
    def test_invalid_finite_body_keeps_standard_422_shape(
        self, authed_client, path, payload, field, input_value, msg_fragment
    ):
        resp = _post_raw(authed_client, path, payload)

        assert resp.status_code == 422, resp.text
        body = resp.json()
        _assert_strict_json(body)
        details = _validation_details(body)
        assert len(details) == 1, details
        entry = details[0]
        _assert_field_entry(entry, f"body.{field}")
        assert msg_fragment in entry["message"]
        # The rejected value is not echoed back, in any form.
        assert str(input_value) not in str(entry)


class TestRegisteredValidationHandler:
    def test_handler_sanitizes_non_json_safe_error_payloads(self, app):
        # ctx can carry exceptions/containers that jsonable_encoder would not
        # necessarily flatten; the registered handler must stay total.
        from fastapi.exceptions import RequestValidationError

        handler = app.exception_handlers[RequestValidationError]
        exc = RequestValidationError(
            [
                {
                    "type": "finite_number",
                    "loc": ("body", "days"),
                    "msg": "Input should be a finite number",
                    "input": float("inf"),
                },
                {
                    "type": "value_error",
                    "loc": ("body", "params", "or_minutes"),
                    "msg": "Value error, bad param",
                    "input": float("nan"),
                    "ctx": {"error": ValueError("bad param"), "values": {1, 2}},
                },
                {
                    "type": "bytes_input",
                    "loc": ("body", "raw"),
                    "msg": "bad",
                    "input": b"\xffraw",
                    "ctx": {"pair": (1, float("-inf"))},
                },
            ]
        )

        response = asyncio.run(handler(None, exc))

        assert response.status_code == 422
        body = json.loads(response.body)
        _assert_strict_json(body)
        details = _validation_details(body)
        assert [entry["field"] for entry in details] == [
            "body.days",
            "body.params.or_minutes",
            "body.raw",
        ]
        for entry in details:
            assert set(entry) == {"field", "message"}
        assert details[0]["message"] == "Input should be a finite number"
        assert details[1]["message"] == "Value error, bad param"
        assert details[2]["message"] == "bad"
        text = response.body.decode()
        # Neither the raw inputs nor the arbitrary ctx objects are echoed.
        assert "Infinity" not in text
        assert "NaN" not in text
        assert '"ctx"' not in text
        assert '"input"' not in text
