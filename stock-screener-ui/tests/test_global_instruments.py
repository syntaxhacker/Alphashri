"""Tests for the Upstox Global Instruments loader/lookup.

The download is a gzipped JSON array; the fixture below is the same shape as
the real ``global.json.gz`` (index + indicator records) but keeps only the
fields the module reads.
"""

from __future__ import annotations

import gzip
import json
import threading

import pytest

from market_data import global_instruments as gi

pytestmark = pytest.mark.unit

_RECORDS = [
    {
        "segment": "GLOBAL_INDEX",
        "exchange": "GLOBAL",
        "instrument_key": "GLOBAL_INDEX|^GSPC",
        "trading_symbol": "^GSPC",
        "name": "S&P",
        "latency": "20 Seconds",
        "start_time": "07.00PM Monday",
        "end_time": "01.50AM Saturday",
        "week_days": "Mon-Fri",
    },
    {
        "segment": "GLOBAL_INDEX",
        "exchange": "GLOBAL",
        "instrument_key": "GLOBAL_INDEX|^DJI",
        "trading_symbol": "^DJI",
        "name": "DOW JONES",
        "latency": "20 Seconds",
        "start_time": "07.00PM Monday",
        "end_time": "01.50AM Saturday",
        "week_days": "Mon-Fri",
    },
    {
        "segment": "GLOBAL_INDEX",
        "exchange": "GLOBAL",
        "instrument_key": "GLOBAL_INDEX|IXIX",
        "trading_symbol": "IXIX",
        "name": "US Tech 100",
        "latency": "20 Seconds",
        "start_time": "07.00PM Monday",
        "end_time": "01.50AM Saturday",
        "week_days": "Mon-Fri",
    },
    {
        "segment": "GLOBAL_INDEX",
        "exchange": "GLOBAL",
        "instrument_key": "GLOBAL_INDEX|DOW FUTURES",
        "trading_symbol": "DOW FUTURES",
        "name": "US 30",
        "latency": "20 Seconds",
        "start_time": "07.00PM Monday",
        "end_time": "01.50AM Saturday",
        "week_days": "Mon-Fri",
    },
    {
        "segment": "GLOBAL_INDEX",
        "exchange": "GLOBAL",
        "instrument_key": "GLOBAL_INDEX|SGX NIFTY",
        "trading_symbol": "GIFT NIFTY",
        "name": "GIFT NIFTY",
        "latency": "120 Seconds",
        "start_time": "06.30AM Monday",
        "end_time": "03.40AM Saturday",
        "week_days": "Mon-Fri",
    },
    {
        "segment": "GLOBAL_INDICATOR",
        "exchange": "GLOBAL",
        "instrument_key": "GLOBAL_INDICATOR|USDINR",
        "trading_symbol": "USDINR",
        "name": "USD INR",
        "latency": "20 Seconds",
        "start_time": "2.30AM Sunday",
        "end_time": "1.30AM Saturday",
        "week_days": "Sun-Fri",
    },
]


def _gzip_payload(records=None) -> bytes:
    return gzip.compress(json.dumps(_RECORDS if records is None else records).encode())


@pytest.fixture(autouse=True)
def _isolated_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(gi, "CACHE_PATH", tmp_path / "global_instruments.json")
    gi._reset_cache()
    yield
    gi._reset_cache()


def _serve_payload(monkeypatch, calls=None):
    def fake_fetch(*_args, **_kwargs):
        if calls is not None:
            calls.append(1)
        return _gzip_payload()

    monkeypatch.setattr(gi, "_fetch_global_instruments_bytes", fake_fetch)


def test_load_parses_gzip_caches_in_memory_and_on_disk(monkeypatch):
    calls = []
    _serve_payload(monkeypatch, calls)

    records = gi.load_global_instruments()

    assert records == _RECORDS
    assert len(calls) == 1
    assert gi.CACHE_PATH.exists()
    assert json.loads(gi.CACHE_PATH.read_text(encoding="utf-8")) == _RECORDS

    # Second load is served from the in-memory cache: no second download.
    assert gi.load_global_instruments() == _RECORDS
    assert len(calls) == 1


def test_index_and_indicator_records_are_looked_up(monkeypatch):
    _serve_payload(monkeypatch)

    sp = gi.global_instrument("S&P")
    assert sp is not None
    assert sp["segment"] == "GLOBAL_INDEX"
    assert sp["instrument_key"] == "GLOBAL_INDEX|^GSPC"
    assert sp["latency"] == "20 Seconds"
    assert gi.global_instrument_key("S&P") == "GLOBAL_INDEX|^GSPC"

    usd = gi.global_instrument("USD INR")
    assert usd is not None
    assert usd["segment"] == "GLOBAL_INDICATOR"
    assert usd["latency"] == "20 Seconds"
    assert gi.global_instrument_key("USD INR") == "GLOBAL_INDICATOR|USDINR"
    # Trading symbol works too, not just the display name.
    assert gi.global_instrument_key("usdinr") == "GLOBAL_INDICATOR|USDINR"


@pytest.mark.parametrize(
    ("query", "expected_key"),
    [
        ("dow jones", "GLOBAL_INDEX|^DJI"),
        ("DOW  JONES", "GLOBAL_INDEX|^DJI"),
        ("us tech 100", "GLOBAL_INDEX|IXIX"),
        ("US 30", "GLOBAL_INDEX|DOW FUTURES"),
        ("gift nifty", "GLOBAL_INDEX|SGX NIFTY"),
    ],
)
def test_lookup_is_case_and_whitespace_insensitive(monkeypatch, query, expected_key):
    _serve_payload(monkeypatch)

    assert gi.global_instrument_key(query) == expected_key


def test_us_tech_100_is_relabelled_as_nasdaq_composite_not_nasdaq_100(monkeypatch):
    _serve_payload(monkeypatch)

    record = gi.global_instrument("US Tech 100")
    assert record is not None
    # Vendor truth is preserved, but the misleading label is corrected.
    assert record["vendor_name"] == "US Tech 100"
    assert record["name"] == "NASDAQ COMPOSITE"
    assert record["trading_symbol"] == "IXIX"
    assert record["segment"] == "GLOBAL_INDEX"
    assert record["instrument_key"] == "GLOBAL_INDEX|IXIX"

    # The raw vendor file is untouched by the relabel.
    raw = next(
        row for row in gi.load_global_instruments()
        if row["trading_symbol"] == "IXIX"
    )
    assert raw["name"] == "US Tech 100"

    # Accurate aliases resolve to IXIX; Nasdaq-100 names must not.
    assert gi.global_instrument_key("NASDAQ COMPOSITE") == "GLOBAL_INDEX|IXIX"
    assert gi.global_instrument_key("nasdaq") == "GLOBAL_INDEX|IXIX"
    assert gi.global_instrument_key("^IXIC") == "GLOBAL_INDEX|IXIX"
    assert gi.global_instrument("NASDAQ 100") is None
    assert gi.global_instrument("NDX") is None
    assert gi.global_instrument_key("NASDAQ 100") is None
    assert gi.global_instrument_key("NDX") is None


def test_unknown_name_returns_none(monkeypatch):
    _serve_payload(monkeypatch)

    assert gi.global_instrument("NOT A REAL INDEX") is None
    assert gi.global_instrument_key("NOT A REAL INDEX") is None
    assert gi.global_instrument("") is None


def test_network_failure_falls_back_to_local_cache(monkeypatch):
    gi.CACHE_PATH.write_text(json.dumps(_RECORDS), encoding="utf-8")

    def boom(*_args, **_kwargs):
        raise OSError("network unavailable")

    monkeypatch.setattr(gi, "_fetch_global_instruments_bytes", boom)

    assert gi.load_global_instruments() == _RECORDS
    assert gi.global_instrument_key("S&P") == "GLOBAL_INDEX|^GSPC"
    assert gi.global_instrument("GIFT NIFTY")["latency"] == "120 Seconds"


def test_network_failure_without_cache_returns_empty_and_does_not_latch(monkeypatch):
    calls = []

    def boom(*_args, **_kwargs):
        calls.append(1)
        raise OSError("network unavailable")

    monkeypatch.setattr(gi, "_fetch_global_instruments_bytes", boom)

    assert gi.load_global_instruments() == []
    # Nothing was latched, so a later call retries instead of staying empty.
    assert gi.load_global_instruments() == []
    assert len(calls) == 2


def test_download_and_parse_run_outside_the_lock(monkeypatch):
    """The 30 s urlopen must never run while holding the loader lock."""
    lock_was_free = []

    def fake_fetch(*_args, **_kwargs):
        acquired = gi._lock.acquire(timeout=0.1)
        lock_was_free.append(acquired)
        if acquired:
            gi._lock.release()
        return _gzip_payload()

    monkeypatch.setattr(gi, "_fetch_global_instruments_bytes", fake_fetch)

    assert gi.load_global_instruments() == _RECORDS
    assert lock_was_free == [True]


def test_concurrent_first_loads_download_once(monkeypatch):
    calls = []
    started = threading.Event()
    release = threading.Event()

    def slow_fetch(*_args, **_kwargs):
        calls.append(1)
        started.set()
        release.wait(5)
        return _gzip_payload()

    monkeypatch.setattr(gi, "_fetch_global_instruments_bytes", slow_fetch)
    barrier = threading.Barrier(8)
    results = []
    errors = []

    def worker():
        try:
            barrier.wait(timeout=10)
            results.append(gi.load_global_instruments())
        except BaseException as exc:  # noqa: BLE001 - asserted below
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(8)]
    for thread in threads:
        thread.start()
    try:
        assert started.wait(5), "download never started"
    finally:
        release.set()
    for thread in threads:
        thread.join(timeout=30)

    assert not errors
    assert len(calls) == 1
    assert len(results) == 8
    assert all(result == _RECORDS for result in results)
