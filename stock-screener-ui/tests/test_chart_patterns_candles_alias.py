"""Alias ids (60m/1h) must share one candle cache namespace and one fetch."""
import pandas as pd
import pytest

from chart_patterns import candles as candles_mod

pytestmark = pytest.mark.unit

SYMBOL = "ALIASCO"


def _make_df(n: int = 12) -> pd.DataFrame:
    idx = pd.date_range("2026-09-01 03:45", periods=n, freq="h", tz="UTC")
    base = [100.0 + i for i in range(n)]
    return pd.DataFrame(
        {
            "open": base,
            "high": [b + 1.0 for b in base],
            "low": [b - 1.0 for b in base],
            "close": base,
            "volume": [1000.0] * n,
        },
        index=idx,
    )


@pytest.fixture
def cache_dir(monkeypatch, tmp_path):
    monkeypatch.setattr(candles_mod, "CACHE_DIR", tmp_path)
    candles_mod.clear_empty_cache()
    with candles_mod._INFLIGHT_LOCK:
        candles_mod._INFLIGHT.clear()
    yield tmp_path
    candles_mod.clear_empty_cache()
    with candles_mod._INFLIGHT_LOCK:
        candles_mod._INFLIGHT.clear()


def test_cache_path_canonicalizes_alias():
    assert candles_mod._cache_path("60m", SYMBOL) == candles_mod._cache_path("1h", SYMBOL)


@pytest.mark.parametrize("first,second", [("60m", "1h"), ("1h", "60m")])
def test_alias_pair_shares_cache_entry_and_fetch(
    cache_dir, monkeypatch, first, second
):
    # Historical-shaped reads keep the assertion independent of market hours.
    monkeypatch.setattr(candles_mod, "_is_today", lambda *a, **k: False)
    calls = []

    def _feed(symbol, timeframe, **kwargs):
        calls.append((symbol, timeframe))
        return _make_df()

    monkeypatch.setattr(candles_mod, "_feed_frame", _feed)

    first_df = candles_mod.fetch_for_timeframe(SYMBOL, first)
    second_df = candles_mod.fetch_for_timeframe(SYMBOL, second)

    assert first_df is not None and second_df is not None
    assert calls == [(SYMBOL, "1h")], "aliases must share one upstream fetch"
    assert second_df.equals(first_df), "second alias must be served from cache"

    stored = sorted(
        p.relative_to(cache_dir).as_posix()
        for p in cache_dir.rglob("*")
        if p.is_file()
    )
    assert stored, "the fetch must have written a cache entry"
    assert all(name.startswith("1h/") for name in stored)
    assert not any("60m" in name for name in stored)


def test_unsupported_id_still_raises(cache_dir):
    with pytest.raises(ValueError):
        candles_mod.fetch_for_timeframe(SYMBOL, "nope")
