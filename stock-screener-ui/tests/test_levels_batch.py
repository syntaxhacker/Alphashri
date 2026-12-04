"""The daily batch builds both 52W ranges and a LevelBook from one frame."""

from __future__ import annotations

import gzip
import json

import numpy as np
import pandas as pd

from scripts import compute_52w_ranges_upstox as batch


def _frame(n: int = 140) -> pd.DataFrame:
    x = np.arange(n, dtype=float)
    close = 200.0 + 0.05 * x + 1.5 * np.sin(x / 4.0)
    return pd.DataFrame(
        {
            "open": close - 0.3,
            "high": close + 1.0,
            "low": close - 1.0,
            "close": close,
            "volume": 1000.0 + x * 10.0,
        },
        index=pd.date_range("2026-06-01", periods=n, freq="D", tz="UTC"),
    )


def test_levels_jsonl_gzip_is_deterministic(tmp_path):
    rows = {
        "BBB": {"symbol": "BBB", "as_of": "2026-12-02", "payload": {"levels": []}},
        "AAA": {"symbol": "AAA", "as_of": "2026-12-02", "payload": {"levels": []}},
    }
    a = batch.write_levels_jsonl(tmp_path / "a.jsonl.gz", rows)
    b = batch.write_levels_jsonl(tmp_path / "b.jsonl.gz", rows)
    assert a.read_bytes() == b.read_bytes()


def test_levelbook_projection_trims_prices_to_paise():
    frame = _frame()
    entry = batch.range_from_frame(frame)
    recorded = batch.levels_from_frame("RELIANCE", frame, entry)
    assert recorded is not None
    for level in recorded["payload"]["levels"]:
        for key in ("price", "bottom", "top", "start_price", "end_price"):
            value = level.get(key)
            if value is None:
                continue
            assert abs(value * 100 - round(value * 100)) < 1e-9, (key, value)
    spot = recorded["payload"]["spot"]
    assert abs(spot * 100 - round(spot * 100)) < 1e-9


def test_levelbook_asset_as_of_is_the_run_date():
    frame = _frame()
    entry = batch.range_from_frame(frame)
    recorded = batch.levels_from_frame("RELIANCE", frame, entry, "2026-12-02")
    assert recorded is not None
    assert recorded["as_of"] == "2026-12-02"
    assert recorded["payload"]["as_of"] == "2026-12-02"


def test_one_frame_feeds_range_and_levelbook(tmp_path):
    frame = _frame()
    entry = batch.range_from_frame(frame)
    assert entry is not None
    assert entry["high"] >= entry["close"] >= entry["low"]

    recorded = batch.levels_from_frame("RELIANCE", frame, entry)
    assert recorded is not None
    payload = recorded["payload"]
    assert payload["symbol"] == "RELIANCE"
    assert payload["as_of"] == "2026-10-18"
    assert payload["levels"]
    assert {"pivot", "week52", "session", "vwap", "trendline"}.issubset(
        set(payload["sources"])
    )

    path = tmp_path / "levels.jsonl.gz"
    batch.write_levels_jsonl(path, {"RELIANCE": recorded})
    with gzip.open(path, "rt", encoding="utf-8") as handle:
        row = json.loads(handle.readline())
    assert row["symbol"] == "RELIANCE"
    assert row["payload"]["levels"] == payload["levels"]


def test_levelbook_projection_rounds_evidence_prices():
    from market_levels.models import Level
    from market_levels.projection import serialize_level

    level = Level(
        id="x",
        symbol="RELIANCE",
        timeframe="1D",
        as_of="2026-12-02",
        kind="support",
        source="price_action",
        price=123.4567,
        evidence={"last_touch_price": 120.98765, "bars_since_touch": 4},
    )
    projected = serialize_level(level)
    assert projected["price"] == 123.46
    assert projected["evidence"] == {
        "last_touch_price": 120.99,
        "bars_since_touch": 4,
    }


def test_resample_without_a_volume_column_does_not_raise():
    from market_data.market_data import _resample

    frame = _frame(6).drop(columns=["volume"])
    out = _resample(frame, 5)
    assert not out.empty
    assert list(out.columns) == ["open", "high", "low", "close"]
