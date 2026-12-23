"""GET /api/market/snapshot -- one rows encode feeds both body and ETag.

``_encode_body`` serializes the envelope with a placeholder for ``rows`` and
splices in the single rows dump, instead of dumping the rows twice (body +
strong ETag material). These pin byte parity with the old two-dump path and
the collision fallback.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api.market_screen.router import (  # noqa: E402
    _encode_body,
    _reset_encoded_cache,
    _strong_etag,
)
from api.market_screen.wire import dumps  # noqa: E402


def _payload(**overrides):
    payload = {
        "as_of": "2026-11-17T11:44:00+05:30",
        "universe": "all_equity",
        "total": 3,
        "update_mode": "streaming",
        "rows": [
            {"symbol": "RELIANCE", "close": 2946.0, "rsi": 61.2, "name": None},
            {"symbol": "TCS", "close": 4102.5, "rsi": None, "name": "Tata"},
            {"symbol": "NEWCO", "close": 0.0, "rsi": 0.0, "name": None},
        ],
        "cached": True,
        "stale": False,
        "age_sec": 1.234,
        "total_before_filter": 3,
        "sectors": ["Energy", "Technology"],
        "cap_tier_counts": {"large": 2, "small": 1},
        "aggregates": {"rsi": {"min": 0.0, "max": 61.2}},
    }
    payload.update(overrides)
    return payload


def test_body_and_etag_match_the_two_dump_path():
    _reset_encoded_cache()
    payload = _payload()
    entry = _encode_body(payload, "json", (), ())
    body, etag = entry.body, entry.etag
    assert body == dumps(payload)
    # rows_bytes=None is the old path: a second dump of the rows.
    assert etag == _strong_etag("json", (), payload, ())


def test_marker_collision_falls_back_to_a_full_dump():
    _reset_encoded_cache()
    payload = _payload(sectors=["\x00__snapshot_rows__\x00"])
    entry = _encode_body(payload, "json", (), ())
    body, etag = entry.body, entry.etag
    assert body == dumps(payload)
    assert etag == _strong_etag("json", (), payload, ())


def test_rows_keep_their_key_position():
    _reset_encoded_cache()
    payload = _payload()
    body = _encode_body(payload, "json", (), ()).body
    # Splice must not reorder the envelope keys (rows stays 5th).
    assert body.index(b'"rows"') < body.index(b'"cached"')
