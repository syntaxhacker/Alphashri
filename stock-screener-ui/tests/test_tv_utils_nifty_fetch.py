"""NSE index fetch scoping in ``utils/tv_utils.py``.

``fetch_nifty_stocks(index)`` only needs one index, but it used to fetch all
three NSE lists (three HTTP calls, each with a 10 s timeout on failure).  The
default ``get_nifty_stocks_from_nseindia()`` must still fetch all three for
``print_nifty_stocks_summary``.
"""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import patch

import pytest

_ROOT = Path(__file__).resolve().parent.parent.parent
if str(_ROOT) not in sys.path:
    sys.path.insert(0, str(_ROOT))

from utils import tv_utils  # noqa: E402

pytestmark = pytest.mark.unit

_PAYLOAD = {
    "NIFTY 50": ["RELIANCE", "TCS"],
    "NIFTY 100": ["RELIANCE", "TCS", "HDFCBANK"],
    "NIFTY 500": ["RELIANCE", "TCS", "HDFCBANK", "WIPRO"],
}


class _FakeResponse:
    def __init__(self, index_name: str):
        self.status_code = 200
        self._index_name = index_name

    def json(self):
        return {"data": [{"symbol": s} for s in _PAYLOAD[self._index_name]]}


def _fake_get(calls):
    def get(url, headers=None, timeout=None):
        index_name = url.rsplit("index=", 1)[1].replace("%20", " ")
        calls.append(index_name)
        return _FakeResponse(index_name)

    return get


def test_default_fetches_all_three_indices():
    calls = []
    with patch.object(tv_utils.requests, "get", _fake_get(calls)):
        result = tv_utils.get_nifty_stocks_from_nseindia()

    assert calls == ["NIFTY 50", "NIFTY 100", "NIFTY 500"]
    assert result["nifty_50"] == ["RELIANCE", "TCS"]
    assert result["nifty_100"] == ["RELIANCE", "TCS", "HDFCBANK"]
    assert result["nifty_500"] == ["RELIANCE", "TCS", "HDFCBANK", "WIPRO"]


@pytest.mark.parametrize("index_name", ["nifty_50", "nifty_100", "nifty_500"])
def test_fetch_nifty_stocks_requests_only_the_wanted_index(index_name):
    calls = []
    with patch.object(tv_utils.requests, "get", _fake_get(calls)):
        symbols = tv_utils.fetch_nifty_stocks(upstox_api=None, index=index_name)

    assert len(calls) == 1
    assert symbols == _PAYLOAD[calls[0]]


def test_unknown_index_makes_no_request_and_returns_empty():
    calls = []
    with patch.object(tv_utils.requests, "get", _fake_get(calls)):
        symbols = tv_utils.fetch_nifty_stocks(upstox_api=None, index="nifty_999")

    assert calls == []
    assert symbols == []
