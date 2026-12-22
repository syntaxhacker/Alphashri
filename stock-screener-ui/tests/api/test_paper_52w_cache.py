"""The 52W cache file name must never escape its directory."""

from __future__ import annotations

import pytest

from api.paper import endpoints

pytestmark = pytest.mark.unit


class Test52wCachePath:
    @pytest.mark.parametrize(
        "symbol",
        ["../../etc/passwd", "..\\..\\evil", "AA/B", "A\x00B", "..", "", "   ", "..."],
    )
    def test_traversal_names_have_no_cache_file(self, symbol):
        assert endpoints._52w_cache_file(symbol) is None

    def test_read_and_write_refuse_traversal(self, tmp_path, monkeypatch):
        monkeypatch.setattr(endpoints, "CACHE_52W_DIR", tmp_path / "cache")
        secret = tmp_path / "SECRET.json"
        original = '{"cached_at": "2020-01-01T00:00:00+05:30", "date": "2020-01-01"}'
        secret.write_text(original)

        assert endpoints._read_52w_cache("../SECRET") is None
        endpoints._write_52w_cache("../SECRET", 1.0, 2.0)

        assert secret.read_text() == original  # never read or overwritten

    def test_safe_symbol_round_trips(self, tmp_path, monkeypatch):
        monkeypatch.setattr(endpoints, "CACHE_52W_DIR", tmp_path)
        endpoints._write_52w_cache("m&m", 100.0, 50.0)
        data = endpoints._read_52w_cache("M&M")
        assert data is not None
        assert data["symbol"] == "M&M"
        assert data["high_52w"] == 100.0
        assert data["low_52w"] == 50.0
