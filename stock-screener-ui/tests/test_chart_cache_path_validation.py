"""Path-traversal / injection tests for api/paper/chart_cache.py.

Every user-controlled segment of the cache key (date, from_date, symbol,
timeframe) must be validated before the cache touches the filesystem, and the
resolved path must stay under CACHE_DIR. The audit payload
``from_date=../../../../../../../tmp/opencode/audit_trav/x`` used to read and
write pickles outside the cache dir.
"""

import json
import pickle
from pathlib import Path

import pandas as pd
import pytest


@pytest.fixture
def patched_cache(tmp_path, monkeypatch):
    import api.paper.chart_cache as mod
    cache_dir = tmp_path / "cache"
    monkeypatch.setattr(mod, "CACHE_DIR", cache_dir)
    return mod, cache_dir


def _sample_df(rows=3):
    return pd.DataFrame({
        "open": [100.0 + i for i in range(rows)],
        "high": [102.0 + i for i in range(rows)],
        "low": [99.0 + i for i in range(rows)],
        "close": [101.0 + i for i in range(rows)],
        "volume": [1000 + i * 100 for i in range(rows)],
    }, index=pd.date_range("2026-04-28 09:15", periods=rows, freq="1min"))


def _outside_entries(root: Path, cache_dir: Path):
    """Everything under root that is not inside the cache dir."""
    if not root.exists():
        return set()
    cache_rel = cache_dir.relative_to(root).parts
    out = set()
    for path in root.rglob("*"):
        parts = path.relative_to(root).parts
        if parts[:len(cache_rel)] != cache_rel:
            out.add(path)
    return out


def _assert_rejected(mod, tmp_path, cache_dir, *, symbol="RELIANCE",
                     date="2026-04-15", timeframe=None, from_date=None):
    with pytest.raises(ValueError):
        mod._cache_path(symbol, date, timeframe, from_date)

    assert mod.get_cached_candles(symbol, date, timeframe, from_date) == (None, False)

    before = _outside_entries(tmp_path, cache_dir)
    mod.save_cached_candles(symbol, date, _sample_df(), timeframe, from_date)
    assert _outside_entries(tmp_path, cache_dir) == before


@pytest.mark.unit
class TestDateSegments:
    @pytest.mark.parametrize("payload", [
        "../../../../../../../tmp/opencode/audit_trav/x",
        "../escape",
        "..",
        "/tmp/absolute",
        "2026-01-01/../x",
        "2026-01-01\\..\\x",
        "2026-02-30",        # regex-valid but not a calendar date
        "2026-13-01",
        "2026-1-1",
        "20260101",
        "2026-01-01\x00",
        "\u0662\u0660\u0662\u0666-\u0660\u0661-\u0660\u0661",  # unicode digits
        "",
    ])
    def test_malicious_date_rejected(self, patched_cache, tmp_path, payload):
        mod, cache_dir = patched_cache
        _assert_rejected(mod, tmp_path, cache_dir, date=payload)

    @pytest.mark.parametrize("payload", [
        "../../../../../../../tmp/opencode/audit_trav/x",
        "../escape",
        "/tmp/absolute",
        "2026-02-30",
        "2026-04-15\x00",
        "\u0662\u0660\u0662\u0666-\u0660\u0664-\u0661\u0665",
    ])
    def test_malicious_from_date_rejected(self, patched_cache, tmp_path, payload):
        mod, cache_dir = patched_cache
        _assert_rejected(mod, tmp_path, cache_dir, from_date=payload)

    def test_leap_day_accepted_and_non_leap_rejected(self, patched_cache):
        mod, _ = patched_cache
        assert mod.validate_date_param("2024-02-29") == "2024-02-29"
        with pytest.raises(ValueError):
            mod.validate_date_param("2026-02-29")


@pytest.mark.unit
class TestSymbolAndTimeframeSegments:
    @pytest.mark.parametrize("payload", [
        "../../evil",
        "..",
        ".",
        "A..B",
        "/tmp/evil",
        "a/b",
        "a\\b",
        "C:evil",
        "REL IANCE",
        "REL\x00IANCE",
        "R\u00c9LIANCE",       # unicode
        "",
    ])
    def test_malicious_symbol_rejected(self, patched_cache, tmp_path, payload):
        mod, cache_dir = patched_cache
        _assert_rejected(mod, tmp_path, cache_dir, symbol=payload)

    @pytest.mark.parametrize("payload", [
        "../../evil",
        "5min/../../x",
        "5 min",
        "5min\x00",
        "5m\u00efn",
    ])
    def test_malicious_timeframe_rejected(self, patched_cache, tmp_path, payload):
        mod, cache_dir = patched_cache
        _assert_rejected(mod, tmp_path, cache_dir, timeframe=payload)


@pytest.mark.unit
class TestNoReadOutsideCache:
    def test_traversal_never_unpickles_planted_file(self, patched_cache, tmp_path):
        """A planted pickle outside the cache must never be loaded."""
        mod, cache_dir = patched_cache
        sentinel = tmp_path / "pwned"
        outside = tmp_path / "outside"
        outside.mkdir()
        with open(outside / "RELIANCE.pkl", "wb") as f:
            pickle.dump(_Exploit(sentinel), f)

        result, cached = mod.get_cached_candles("RELIANCE", "../outside")

        assert (result, cached) == (None, False)
        assert not sentinel.exists(), "pickle outside the cache dir was unpickled"

    def test_symlinked_date_dir_never_read_outside(self, patched_cache, tmp_path):
        mod, cache_dir = patched_cache
        outside = tmp_path / "outside"
        outside.mkdir()
        df = _sample_df()
        with open(outside / "RELIANCE.pkl", "wb") as f:
            pickle.dump(df, f)
        cache_dir.mkdir(parents=True)
        (cache_dir / "2026-04-15").symlink_to(outside, target_is_directory=True)

        assert mod.get_cached_candles("RELIANCE", "2026-04-15") == (None, False)

    def test_symlinked_date_dir_never_written_outside(self, patched_cache, tmp_path):
        mod, cache_dir = patched_cache
        outside = tmp_path / "outside"
        outside.mkdir()
        cache_dir.mkdir(parents=True)
        (cache_dir / "2026-04-15").symlink_to(outside, target_is_directory=True)

        mod.save_cached_candles("RELIANCE", "2026-04-15", _sample_df())

        assert list(outside.iterdir()) == []

    def test_symlinked_meta_never_read_or_written_outside(self, patched_cache, tmp_path):
        mod, cache_dir = patched_cache
        date_dir = cache_dir / "2026-04-15"
        date_dir.mkdir(parents=True)
        pkl = date_dir / "RELIANCE.pkl"
        with open(pkl, "wb") as f:
            pickle.dump(_sample_df(), f)
        outside = tmp_path / "outside.meta"
        outside.write_text(json.dumps({"ts": 0}))
        (date_dir / "RELIANCE.meta").symlink_to(outside)

        assert mod._read_meta(pkl) == {}

        before = outside.read_text()
        mod._write_meta(pkl)
        assert outside.read_text() == before


@pytest.mark.unit
class TestLegitimateKeysRoundTrip:
    def test_plain_roundtrip(self, patched_cache):
        mod, cache_dir = patched_cache
        df = _sample_df()
        mod.save_cached_candles("RELIANCE", "2026-04-15", df)
        result, cached = mod.get_cached_candles("RELIANCE", "2026-04-15")
        assert cached is True
        pd.testing.assert_frame_equal(result, df)
        assert (cache_dir / "2026-04-15" / "RELIANCE.pkl").is_file()

    def test_from_date_and_timeframe_roundtrip(self, patched_cache):
        mod, cache_dir = patched_cache
        df = _sample_df(rows=5)
        mod.save_cached_candles(
            "reliance", "2026-04-15", df, timeframe="5min", from_date="2026-04-01",
        )
        result, cached = mod.get_cached_candles(
            "RELIANCE", "2026-04-15", timeframe="5min", from_date="2026-04-01",
        )
        assert cached is True
        pd.testing.assert_frame_equal(result, df)
        assert (cache_dir / "2026-04-15" / "2026-04-01_RELIANCE_5min.pkl").is_file()

    @pytest.mark.parametrize("symbol", ["BAJAJ-AUTO", "M_M", "A.B", "NIFTY50"])
    def test_allowed_symbol_punctuation_roundtrips(self, patched_cache, symbol):
        mod, _ = patched_cache
        df = _sample_df()
        mod.save_cached_candles(symbol, "2026-04-15", df)
        result, cached = mod.get_cached_candles(symbol, "2026-04-15")
        assert cached is True
        pd.testing.assert_frame_equal(result, df)


def _touch_sentinel(path):
    Path(path).write_text("unpickled")
    return "unpickled"


class _Exploit:
    """Pickle payload that proves it was unpickled by touching a sentinel."""

    def __init__(self, sentinel):
        self.sentinel = str(sentinel)

    def __reduce__(self):
        return (_touch_sentinel, (self.sentinel,))
