"""Chunked historical fetches must not sleep after the final chunk.

``fetch_historical_data_v3`` rate-limits *between* Upstox requests.  Sleeping
after the last chunk adds a fixed 0.5 s to every chunked fetch for no request
in between (a 3-chunk fetch paid 1.5 s instead of 1.0 s).
"""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import patch

import pandas as pd
import pytest

_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import upstox_trader.config_and_utils.upstox_api as upstox_api_module  # noqa: E402
from upstox_trader.config_and_utils.upstox_api import UpstoxAPI  # noqa: E402

pytestmark = pytest.mark.unit


def _bare_api():
    api = UpstoxAPI.__new__(UpstoxAPI)
    api.quiet = True
    api._last_v3_error_status = None
    api._last_v3_error_text = ""
    api.get_instrument_key = lambda *args, **kwargs: "NSE_EQ|TEST"
    return api


def _patch_chunks(api, fetched):
    def fake_chunk(symbol, unit, interval, to_date, from_date, instrument_key):
        fetched.append((from_date, to_date))
        return pd.DataFrame({"close": [1.0]}, index=pd.to_datetime([to_date]))

    api._fetch_single_chunk_v3 = fake_chunk


def test_chunked_fetch_sleeps_between_chunks_only():
    api = _bare_api()
    fetched = []
    sleeps = []
    _patch_chunks(api, fetched)

    with patch.object(upstox_api_module.time, "sleep", sleeps.append):
        df = api.fetch_historical_data_v3(
            "TEST", "minutes", 1, "2026-03-31", from_date="2026-01-01",
        )

    assert len(fetched) == 3  # 30-day minute chunks over 89 days
    assert not df.empty
    assert sleeps == [0.5, 0.5]  # between requests only, not after the last
