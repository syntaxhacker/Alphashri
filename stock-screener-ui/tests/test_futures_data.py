"""Unit tests for market_data.futures_data (no network, no real cache dir)."""
import json
from datetime import date, datetime

import pandas as pd
import pytest

from market_data import futures_data as fd

pytestmark = pytest.mark.unit

IST = fd.IST


@pytest.fixture(autouse=True)
def _isolated_cache(tmp_path, monkeypatch):
    """Every test gets its own cache root and never touches experiments/."""
    monkeypatch.setattr(fd, "CACHE_ROOT", tmp_path / "futures_cache")


def _frame(rows):
    """Build a simple-title OHLCV frame from (timestamp, o, h, l, c, v) rows."""
    index = pd.to_datetime([row[0] for row in rows], utc=True)
    return pd.DataFrame(
        {
            "Open": [row[1] for row in rows],
            "High": [row[2] for row in rows],
            "Low": [row[3] for row in rows],
            "Close": [row[4] for row in rows],
            "Volume": [row[5] for row in rows],
        },
        index=index,
    )


def _multiindex_frame():
    index = pd.to_datetime(
        ["2026-12-18 10:00", "2026-12-18 09:00", "2026-12-18 11:00"], utc=True
    )
    return pd.DataFrame(
        {
            ("Open", "MNQ=F"): [101.0, 100.0, 102.0],
            ("High", "MNQ=F"): [103.0, 102.0, 104.0],
            ("Low", "MNQ=F"): [100.0, 99.0, 101.0],
            ("Close", "MNQ=F"): [102.0, float("nan"), 103.0],
            ("Volume", "MNQ=F"): [20, 10, 30],
        },
        index=index,
    )


class _Downloader:
    """Recording fake for ``yf.download`` with a queue of results."""

    def __init__(self, results):
        self.results = list(results)
        self.calls = []

    def __call__(self, symbol, **kwargs):
        self.calls.append((symbol, kwargs))
        result = self.results[min(len(self.calls) - 1, len(self.results) - 1)]
        if isinstance(result, Exception):
            raise result
        return result


def test_normalises_multiindex_lowercase_utc_and_sorted(monkeypatch):
    fake = _Downloader([_multiindex_frame()])
    monkeypatch.setattr(fd.yf, "download", fake)

    out = fd.fetch_futures_frame("mnq=f", "5m")

    assert list(out.columns) == ["open", "high", "low", "close", "volume"]
    assert str(out.index.tz) == "UTC"
    assert out.index.is_monotonic_increasing
    # The NaN-close row was dropped; the rest survive.
    assert list(out["close"]) == [102.0, 103.0]
    _, kwargs = fake.calls[0]
    assert kwargs["interval"] == "5m"
    assert kwargs["period"] == "5d"
    assert kwargs["progress"] is False
    assert kwargs["auto_adjust"] is False
    assert kwargs["prepost"] is False
    assert kwargs["threads"] is False


@pytest.mark.parametrize("tf_id", ["1m", "4h", "1h", "day", ""])
def test_unsupported_timeframe_raises(monkeypatch, tf_id):
    fake = _Downloader([_multiindex_frame()])
    monkeypatch.setattr(fd.yf, "download", fake)

    with pytest.raises(ValueError):
        fd.fetch_futures_frame("MNQ=F", tf_id)

    assert fake.calls == []


def test_empty_provider_result_returns_none_and_writes_no_cache(monkeypatch, tmp_path):
    monkeypatch.setattr(fd.yf, "download", lambda *a, **k: pd.DataFrame())

    assert fd.fetch_futures_frame("MNQ=F", "5m") is None
    assert not (tmp_path / "futures_cache").exists()


def test_provider_failure_returns_none_and_logs_symbol(monkeypatch, caplog):
    def boom(*args, **kwargs):
        raise RuntimeError("rate limited")

    monkeypatch.setattr(fd.yf, "download", boom)

    with caplog.at_level("WARNING", logger=fd.__name__):
        assert fd.fetch_futures_frame("MNQ=F", "15m") is None

    assert "MNQ=F" in caplog.text
    assert "rate limited" in caplog.text


def test_from_to_filter_is_inclusive_ist_calendar_dates(monkeypatch):
    frame = _frame(
        [
            ("2026-12-15 06:00", 1, 2, 1, 2, 1),
            ("2026-12-16 06:00", 1, 2, 1, 2, 1),
            ("2026-12-17 06:00", 1, 2, 1, 2, 1),
            ("2026-12-18 06:00", 1, 2, 1, 2, 1),
        ]
    )
    monkeypatch.setattr(fd.yf, "download", lambda *a, **k: frame)

    out = fd.fetch_futures_frame(
        "MNQ=F", "1D", from_date="2026-12-16", to_date="2026-12-17"
    )

    assert out.index.tz_convert(IST).date.tolist() == [
        date(2026, 12, 16),
        date(2026, 12, 17),
    ]
    single = fd.fetch_futures_frame(
        "MNQ=F", "1D", from_date="2026-12-17", to_date="2026-12-17"
    )
    assert single.index.tz_convert(IST).date.tolist() == [date(2026, 12, 17)]


def test_cache_hit_avoids_second_download(monkeypatch):
    fake = _Downloader([_frame([("2020-01-02 10:00", 1, 2, 1, 2, 1)])])
    monkeypatch.setattr(fd.yf, "download", fake)

    first = fd.fetch_futures_frame("MNQ=F", "5m")
    second = fd.fetch_futures_frame("MNQ=F", "5m")

    assert len(fake.calls) == 1
    pd.testing.assert_frame_equal(first, second)


def test_force_refresh_bypasses_cache(monkeypatch):
    fake = _Downloader([_frame([("2020-01-02 10:00", 1, 2, 1, 2, 1)])])
    monkeypatch.setattr(fd.yf, "download", fake)

    fd.fetch_futures_frame("MNQ=F", "5m")
    fd.fetch_futures_frame("MNQ=F", "5m", force_refresh=True)

    assert len(fake.calls) == 2


def test_today_last_bar_uses_300s_ttl_then_refetches(monkeypatch):
    clock = {"now": datetime(2026, 12, 19, 10, 0, tzinfo=IST).timestamp()}
    monkeypatch.setattr(fd.time, "time", lambda: clock["now"])
    fake = _Downloader([_frame([("2026-12-19 09:00", 1, 2, 1, 2, 1)])])
    monkeypatch.setattr(fd.yf, "download", fake)

    fd.fetch_futures_frame("MNQ=F", "5m")
    clock["now"] += 100  # inside the 300 s TTL
    fd.fetch_futures_frame("MNQ=F", "5m")
    assert len(fake.calls) == 1

    clock["now"] += 250  # 350 s after the write -> expired
    fd.fetch_futures_frame("MNQ=F", "5m")
    assert len(fake.calls) == 2


def test_completed_session_cache_is_pinned_reusable(monkeypatch):
    clock = {"now": datetime(2026, 12, 19, 10, 0, tzinfo=IST).timestamp()}
    monkeypatch.setattr(fd.time, "time", lambda: clock["now"])
    fake = _Downloader([_frame([("2026-12-17 20:00", 1, 2, 1, 2, 1)])])
    monkeypatch.setattr(fd.yf, "download", fake)

    fd.fetch_futures_frame("MNQ=F", "5m")
    clock["now"] += 30 * 24 * 3600  # a month later
    out = fd.fetch_futures_frame("MNQ=F", "5m")

    assert out is not None
    assert len(fake.calls) == 1


def test_cache_metadata_records_source_rows_and_last_bar(monkeypatch, tmp_path):
    monkeypatch.setattr(
        fd.yf,
        "download",
        lambda *a, **k: _frame([("2020-01-02 10:00", 1, 2, 1, 2, 7)]),
    )

    fd.fetch_futures_frame("MNQ=F", "5m")

    meta_path = tmp_path / "futures_cache" / "5m" / "MNQ_F.meta.json"
    meta = json.loads(meta_path.read_text())
    assert meta["source"] == "yahoo"
    assert meta["delayed"] is True
    assert meta["as_of"] == "2020-01-02T10:00:00+00:00"
    assert meta["rows"] == 1
    assert meta["last_bar"] == "2020-01-02T10:00:00+00:00"
    assert isinstance(meta["fetched_at"], (int, float))
    assert (tmp_path / "futures_cache" / "5m" / "MNQ_F.pkl").exists()


def test_provenance_labels_are_yahoo_delayed():
    frame = _frame([("2026-12-18 10:00", 1, 2, 1, 2, 1)])

    assert fd.SOURCE == "yahoo"
    assert fd.DELAYED is True
    assert fd.source_meta() == {"source": "yahoo", "as_of": None, "delayed": True}
    assert fd.frame_meta(frame) == {
        "source": "yahoo",
        "as_of": "2026-12-18T10:00:00+00:00",
        "delayed": True,
    }
    assert fd.frame_meta(None)["as_of"] is None


def test_source_meta_normalises_as_of_to_utc():
    from datetime import datetime
    from zoneinfo import ZoneInfo

    stamp = datetime(2026, 12, 18, 15, 30, tzinfo=ZoneInfo("America/New_York"))

    assert fd.source_meta(stamp)["as_of"] == "2026-12-18T20:30:00+00:00"


def test_clear_futures_cache_filters_by_symbol_and_timeframe(monkeypatch):
    monkeypatch.setattr(
        fd.yf,
        "download",
        lambda *a, **k: _frame([("2020-01-02 10:00", 1, 2, 1, 2, 1)]),
    )
    fd.fetch_futures_frame("MNQ=F", "5m")
    fd.fetch_futures_frame("NQ=F", "15m")

    assert fd.clear_futures_cache(symbol="MNQ=F") == 2  # pkl + meta
    assert fd.clear_futures_cache(tf_id="15m") == 2
    assert fd.clear_futures_cache() == 0
    assert fd.clear_futures_cache(tf_id="1m") == 0


@pytest.mark.parametrize(
    "symbol,expected",
    [
        ("MNQ=F", True),
        ("mnq=f", True),
        ("NQ=F", True),
        ("ES=F", True),
        (" MNQ=F ", True),
        ("MNQ", False),
        ("RELIANCE.NS", False),
        ("", False),
        (None, False),
    ],
)
def test_is_futures_symbol(symbol, expected):
    assert fd.is_futures_symbol(symbol) is expected
