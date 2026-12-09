"""Read-only contract probe against a locally running API.

Runs only when something is listening on 127.0.0.1:8765 (the standard dev
server); otherwise it skips with the connection error. It never writes, never
starts a server and never needs a token: both 52W reads are public.
"""

from __future__ import annotations

import json
import math
import socket
import urllib.error
import urllib.request
from datetime import datetime

import pytest

from config import IST

pytestmark = pytest.mark.unit

HOST = "127.0.0.1"
PORT = 8765
BASE = f"http://{HOST}:{PORT}"


def _server_error() -> str | None:
    try:
        with socket.create_connection((HOST, PORT), timeout=0.5):
            return None
    except OSError as exc:
        return f"{type(exc).__name__}: {exc}"


def _get(path: str) -> dict:
    with urllib.request.urlopen(BASE + path, timeout=30) as response:
        assert response.status == 200
        return json.loads(response.read())


def _date(value: str) -> str:
    return str(value)[:10]


def _is_date(value: str) -> bool:
    try:
        datetime.strptime(_date(value), "%Y-%m-%d")
    except (TypeError, ValueError):
        return False
    return True


def test_live_levels_contract():
    reason = _server_error()
    if reason is not None:
        pytest.skip(f"no API listener on {HOST}:{PORT} ({reason})")

    today = datetime.now(IST).date().isoformat()

    try:
        levels = _get("/api/levels/RELIANCE?source=auto")
        bulk = _get("/api/levels/bulk/week52")
    except (urllib.error.URLError, ConnectionError) as exc:
        pytest.skip(f"API at {BASE} did not answer: {exc}")

    # --- single-symbol book -------------------------------------------------
    assert levels["symbol"] == "RELIANCE"
    assert _is_date(levels["as_of"]), levels["as_of"]
    assert _date(levels["as_of"]) <= today, f"as_of {levels['as_of']} is in the future"
    assert isinstance(levels["spot"], (int, float)) and math.isfinite(levels["spot"])
    assert levels["spot"] > 0
    assert isinstance(levels["candle_count"], int) and levels["candle_count"] > 0
    assert isinstance(levels["sources"], list)
    assert set(levels["patterns"]) == {"15m", "1h", "4h", "1D", "1W", "1M"}

    week52_prices: dict[str, float] = {}
    for level in levels["levels"]:
        # The projection publishes one session: every level belongs to it.
        assert level["as_of"] == levels["as_of"]
        assert _date(level["as_of"]) <= today, f"level as_of {level['as_of']} is in the future"
        if level["geometry"] == "zone":
            assert level["bottom"] <= level["top"]
        if level["source"] == "week52":
            week52_prices[level["evidence"]["role"]] = level["price"]
    if {"52w_high", "52w_low"} <= set(week52_prices):
        assert week52_prices["52w_high"] > week52_prices["52w_low"]

    # --- bulk range snapshot ------------------------------------------------
    assert _is_date(bulk["as_of"]), bulk["as_of"]
    assert _date(bulk["as_of"]) <= today, f"bulk as_of {bulk['as_of']} is in the future"
    assert bulk["source_hash"] is None or (
        isinstance(bulk["source_hash"], str) and len(bulk["source_hash"]) == 64
    )
    rows = bulk["rows"]
    assert rows, "bulk 52W read returned no rows"

    highs = [row["high"] for row in rows.values()]
    lows = [row["low"] for row in rows.values()]
    for symbol, row in rows.items():
        assert row["high"] >= row["close"] >= row["low"], symbol
        assert row["high"] > row["low"] > 0, symbol
        for key in ("days_ago", "low_days_ago", "high_touches", "low_touches"):
            assert row[key] is None or row[key] >= 0, (symbol, key)
        for key in ("high_last_touch", "low_last_touch"):
            if row[key] is not None:
                assert _is_date(row[key]), (symbol, key, row[key])
                # A touch can never postdate the range session (or today).
                assert _date(row[key]) <= _date(bulk["as_of"]), (symbol, key)
                assert _date(row[key]) <= today, (symbol, key)

    print(
        "live 52W contract:"
        f" symbol=RELIANCE as_of={levels['as_of']} spot={levels['spot']}"
        f" levels={len(levels['levels'])} week52_levels={len(week52_prices)}"
        f" | bulk as_of={bulk['as_of']}"
        f" source_hash={(bulk['source_hash'] or '')[:12]}"
        f" rows={len(rows)}"
        f" high=[{min(highs):.2f},{max(highs):.2f}]"
        f" low=[{min(lows):.2f},{max(lows):.2f}]"
        f" invariant_violations=0"
    )
