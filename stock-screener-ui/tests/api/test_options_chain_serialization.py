"""GET /api/options/chain/{underlying} -- pre-encoded body parity.

The route used to return the payload dict, so FastAPI ran ``jsonable_encoder``
over it before ``JSONResponse``. The chain payload is JSON-native, so that pass
was an identity traversal costing far more than the dump itself. These pin the
replacement: same bytes as the old path, and the old path still owns any
payload the encoder would actually transform.
"""

from __future__ import annotations

import asyncio
import sys
from datetime import datetime
from pathlib import Path

import pytest
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse, Response

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api import options as op  # noqa: E402
from api import options_underlying as ou  # noqa: E402

EXPIRY = "2026-03-17"
PAYLOAD = {
    "status": "ok",
    "underlying": "NIFTY",
    "expiry": EXPIRY,
    "spot": 23456.7,
    "spot_change_pct": None,
    "quotes_live": True,
    "levels": {"step": 50, "max_pain": {"strike": 23400}, "zones": []},
    "chain": [
        {
            "strike": 23400,
            "ce": {
                "instrument_key": "NSE_FO|1",
                "market_data": {"ltp": 101.5, "oi": 1000, "prev_oi": 900},
                "option_greeks": {"delta": 0.51, "iv": 15.2},
                "sentiment": {"type": "Long Buildup", "color": "green", "label": "LB"},
            },
            "pe": None,
            "pcr": 1.02,
        }
    ],
    "summary": {"pcr": 1.02, "max_pain": 23400, "atm_iv": 15.2},
}


@pytest.fixture
def _patched(monkeypatch):
    async def fake_session_state():
        return "open"

    async def fake_cached(symbol_key, loader, **kwargs):
        return PAYLOAD

    monkeypatch.setattr(ou, "_session_state_now", fake_session_state)
    monkeypatch.setattr(ou, "_cached", fake_cached)
    monkeypatch.setattr(op, "_queue_snapshot", lambda *a, **k: None)


def _get():
    return asyncio.run(
        op.get_option_chain("NIFTY", EXPIRY, refresh=False, background_tasks=None)
    )


def test_chain_response_is_the_exact_json_response_bytes(_patched):
    resp = _get()
    assert isinstance(resp, Response)
    # The old path: FastAPI's encoder, then JSONResponse's render.
    expected = JSONResponse(content=jsonable_encoder(PAYLOAD))
    assert resp.body == expected.body
    assert resp.headers["content-type"] == expected.headers["content-type"]


def test_encoder_identity_is_what_makes_the_fast_path_valid():
    # If this ever fails the payload stopped being JSON-native and the route
    # must fall back to FastAPI's encoder (see _pre_encoded_json).
    assert jsonable_encoder(PAYLOAD) == PAYLOAD


def test_non_native_payload_falls_back_to_the_fastapi_path():
    payload = {"at": datetime(2026, 1, 1, 9, 15), "bad": float("nan")}
    assert op._pre_encoded_json(payload) is payload
