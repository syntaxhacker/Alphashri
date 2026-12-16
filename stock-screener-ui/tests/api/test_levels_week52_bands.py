"""``GET /api/levels/week52/bands``: artifact-backed band-conversion stats.

The endpoint serves the latest dated artifact from the band-stats job. The
honesty contract under test: missing / unreadable / stale artifacts are a
200 ``available: false`` payload (never a 500, never stale rates), and the
happy path preserves the artifact's as-of dates verbatim.
"""

from __future__ import annotations

import json

import pytest

from api.levels_api import service
from api.levels_api.router import ROUTER_PREFIX, router
from tests.helpers.fastapi_client import client_for

pytestmark = pytest.mark.unit


@pytest.fixture
def client():
    return client_for(router)


def _artifact(**overrides):
    payload = {
        "schemaVersion": 1,
        "available": True,
        "reason": None,
        "basis": "prior252_strictly_before_close",
        "generatedAt": "2026-12-12T09:00:00+05:30",
        "asOfCache": "2026-12-11",
        "asOfOutcomesComplete": "2026-11-12",
        "window": {"sessions": 252, "from": "2025-11-07", "to": "2026-11-12"},
        "universe": {"source": "lb500-cache", "symbols": 865, "stockDays": 203143},
        "bands": [
            {
                "id": "0-2",
                "minPct": 0.0,
                "maxPct": 2.0,
                "published": True,
                "reason": None,
                "thin": False,
                "n": 4940,
                "symbols": 455,
                "touchPct": 89.6,
                "closeThroughPct": 77.3,
                "fall10Pct": 20.6,
                "medianDaysToTouch": 1,
            }
        ],
        "crashTier": {"available": True, "bands": {}, "near5": {"fall10Pct": 27.5, "n": 2735}},
        "regime": {"available": True, "crashNow": False},
    }
    payload.update(overrides)
    return payload


@pytest.fixture
def artifact_path(tmp_path, monkeypatch):
    path = tmp_path / "band-labels.json"
    monkeypatch.setattr(service, "BAND_LABELS_ARTIFACT_PATH", path)
    return path


def _write(path, payload):
    path.write_text(json.dumps(payload), encoding="utf-8")


def test_missing_artifact_is_available_false_never_500(client, artifact_path):
    response = client.get(f"{ROUTER_PREFIX}/week52/bands")

    assert response.status_code == 200
    payload = response.json()
    assert payload["available"] is False
    assert payload["reason"] == "artifact_missing"
    assert payload["bands"] == []
    assert payload["asOfCache"] is None
    assert payload["asOfOutcomesComplete"] is None
    assert payload["generatedAt"] is None


def test_happy_path_serves_artifact_verbatim(client, artifact_path, monkeypatch):
    _write(artifact_path, _artifact())
    monkeypatch.setattr(service, "_last_completed_session_iso", lambda: "2026-12-11")

    response = client.get(f"{ROUTER_PREFIX}/week52/bands")

    assert response.status_code == 200
    payload = response.json()
    assert payload["available"] is True
    assert payload["asOfCache"] == "2026-12-11"
    assert payload["asOfOutcomesComplete"] == "2026-11-12"
    assert payload["generatedAt"] == "2026-12-12T09:00:00+05:30"
    assert payload["bands"][0]["touchPct"] == 89.6
    assert payload["bands"][0]["published"] is True
    assert payload["crashTier"]["near5"]["fall10Pct"] == 27.5


def test_corrupt_artifact_is_available_false_never_500(client, artifact_path):
    artifact_path.write_text("not json {{", encoding="utf-8")

    response = client.get(f"{ROUTER_PREFIX}/week52/bands")

    assert response.status_code == 200
    payload = response.json()
    assert payload["available"] is False
    assert payload["reason"] == "artifact_unreadable"
    assert payload["bands"] == []


def test_stale_cache_artifact_drops_bands(client, artifact_path, monkeypatch):
    _write(artifact_path, _artifact())
    monkeypatch.setattr(service, "_last_completed_session_iso", lambda: "2027-01-11")

    response = client.get(f"{ROUTER_PREFIX}/week52/bands")

    assert response.status_code == 200
    payload = response.json()
    assert payload["available"] is False
    assert payload["reason"] == "stale_cache"
    assert payload["bands"] == []
    # The honest dates still ship so callers can show why labels vanished.
    assert payload["asOfCache"] == "2026-12-11"
    assert payload["asOfOutcomesComplete"] == "2026-11-12"


def test_wrong_schema_version_is_invalid(client, artifact_path):
    _write(artifact_path, _artifact(schemaVersion=99))

    response = client.get(f"{ROUTER_PREFIX}/week52/bands")

    assert response.status_code == 200
    assert response.json()["available"] is False
    assert response.json()["reason"] == "artifact_invalid"


def test_artifact_own_unavailable_reason_is_preserved(client, artifact_path, monkeypatch):
    _write(
        artifact_path,
        _artifact(available=False, reason="insufficient_history", bands=[]),
    )
    monkeypatch.setattr(service, "_last_completed_session_iso", lambda: "2026-12-11")

    payload = client.get(f"{ROUTER_PREFIX}/week52/bands").json()

    assert payload["available"] is False
    assert payload["reason"] == "insufficient_history"
