"""One process-wide parse of the NSE instrument master (``utils/instrument_master``).

Before the shared loader, ORB, ``SymbolValidator`` and ``UpstoxSymbolMap`` each
parsed ``nse_instruments.json`` themselves (2-3+ decodes per process).  These
tests count ``json.load`` calls across all consumers, prove a changed file is
re-parsed, prove a missing file is not cached as permanently empty, and prove
concurrent first calls parse exactly once.
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from pathlib import Path

import pytest

_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR), str(_ROOT / "scanners")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

pytest.importorskip("yfinance")

import scanners.orb_stock_screener as orb  # noqa: E402
import upstox_trader.brokers.upstox.mapping as mapping_module  # noqa: E402
from upstox_trader.brokers.upstox.mapping import UpstoxSymbolMap  # noqa: E402
from upstox_trader.screeners.symbol_validator import SymbolValidator  # noqa: E402
from utils import instrument_master  # noqa: E402

pytestmark = pytest.mark.unit


def _row(symbol, segment='NSE_EQ', instrument_type='EQ', **extra):
    row = {'trading_symbol': symbol, 'segment': segment, 'instrument_type': instrument_type}
    row.update(extra)
    return row


ROWS = [
    _row('AAA', instrument_key='NSE_EQ|AAA'),
    _row('BBB', instrument_key='NSE_EQ|BBB'),
    _row('SME', instrument_type='SM', instrument_key='NSE_EQ|SME'),
    _row('FUT', segment='NSE_FO', instrument_type='FUT', instrument_key='NSE_FO|FUT'),
    _row('NIFTY', segment='NSE_INDEX', instrument_type='INDEX',
         name='Nifty 50', instrument_key='NSE_INDEX|NIFTY'),
]


@pytest.fixture(autouse=True)
def _clear_cache():
    instrument_master.clear_cache()
    yield
    instrument_master.clear_cache()


@pytest.fixture
def master_file(tmp_path):
    path = tmp_path / 'nse_instruments.json'
    path.write_text(json.dumps(ROWS), encoding='utf-8')
    return path


def _counting_json_load(monkeypatch, delay=0.0):
    calls = []
    real_load = json.load

    def counting_load(handle, **kwargs):
        calls.append(Path(handle.name))
        if delay:
            time.sleep(delay)
        return real_load(handle, **kwargs)

    monkeypatch.setattr(instrument_master.json, 'load', counting_load)
    return calls


def _symbol_validator(path):
    validator = SymbolValidator.__new__(SymbolValidator)
    validator.instrument_file = path
    validator.valid_symbols = set()
    validator.symbol_mapping = {}
    validator.blacklist = set()
    validator.validation_enabled = True
    validator.load_instruments()
    return validator


def _symbol_map(path, monkeypatch):
    monkeypatch.setattr(mapping_module, 'INSTRUMENT_CACHE_FILE', path)
    mapping = UpstoxSymbolMap.__new__(UpstoxSymbolMap)
    mapping._instruments = None
    mapping._load_instruments()
    return mapping


def test_one_parse_for_orb_symbol_validator_and_symbol_map(master_file, monkeypatch):
    loads = _counting_json_load(monkeypatch)

    orb_symbols = orb._nse_eq_symbols(master_file)
    validator = _symbol_validator(master_file)
    mapping = _symbol_map(master_file, monkeypatch)

    assert len(loads) == 1, loads
    assert orb_symbols == {'AAA', 'BBB'}
    assert validator.valid_symbols == {'AAA', 'BBB', 'SME'}
    assert mapping.resolve_token('AAA') == 'NSE_EQ|AAA'


def test_mtime_bump_reparses(master_file, monkeypatch):
    loads = _counting_json_load(monkeypatch)
    assert orb._nse_eq_symbols(master_file) == {'AAA', 'BBB'}

    master_file.write_text(json.dumps([_row('NEW')]), encoding='utf-8')
    stat = master_file.stat()
    os.utime(master_file, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000))

    assert orb._nse_eq_symbols(master_file) == {'NEW'}
    assert len(loads) == 2


def test_missing_file_returns_empty_and_is_not_cached(tmp_path, monkeypatch):
    path = tmp_path / 'absent.json'
    loads = _counting_json_load(monkeypatch)

    assert orb._nse_eq_symbols(path) == set()
    assert instrument_master.load_instruments(path) == []
    assert loads == []

    path.write_text(json.dumps([_row('LATE')]), encoding='utf-8')
    assert orb._nse_eq_symbols(path) == {'LATE'}
    assert len(loads) == 1


def test_concurrent_first_calls_parse_once(master_file, monkeypatch):
    loads = _counting_json_load(monkeypatch, delay=0.2)
    results = []
    errors = []
    barrier = threading.Barrier(8)

    def worker():
        try:
            barrier.wait(timeout=10)
            results.append(instrument_master.load_instruments(master_file))
        except BaseException as exc:  # noqa: BLE001 - asserted below
            errors.append(exc)

    threads = [threading.Thread(target=worker) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert not errors
    assert len(loads) == 1
    assert len(results) == 8
    assert all(result is results[0] for result in results)


def test_cached_reader_is_not_blocked_by_a_slow_parse(tmp_path, monkeypatch):
    """The decode runs outside the lock: a cached master stays readable while
    another thread is parsing a different (slow) one."""
    cached = tmp_path / 'cached.json'
    cached.write_text(json.dumps([_row('CACHED')]), encoding='utf-8')
    slow = tmp_path / 'slow.json'
    slow.write_text(json.dumps([_row('SLOW')]), encoding='utf-8')
    assert instrument_master.load_instruments(cached)

    parse_started = threading.Event()
    release = threading.Event()
    real_load = json.load

    def controlled_load(handle, **kwargs):
        if Path(handle.name).resolve() == slow.resolve():
            parse_started.set()
            release.wait(5)
        return real_load(handle, **kwargs)

    monkeypatch.setattr(instrument_master.json, 'load', controlled_load)
    parsed = []
    worker = threading.Thread(
        target=lambda: parsed.append(instrument_master.load_instruments(slow))
    )
    worker.start()
    try:
        assert parse_started.wait(5), 'slow parse never started'
        started = time.monotonic()
        rows = instrument_master.load_instruments(cached)
        elapsed = time.monotonic() - started
    finally:
        release.set()
        worker.join(10)

    assert rows and rows[0]['trading_symbol'] == 'CACHED'
    assert elapsed < 1.0, f'cached reader waited {elapsed:.2f}s behind the parse'
    assert parsed and parsed[0][0]['trading_symbol'] == 'SLOW'


def test_view_is_built_once_per_file_version(master_file):
    builds = []

    def builder(rows):
        builds.append(len(rows))
        return {'count': len(rows)}

    first = instrument_master.get_view(master_file, 'test.view', builder)
    second = instrument_master.get_view(master_file, 'test.view', builder)

    assert builds == [len(ROWS)]
    assert first is second == {'count': len(ROWS)}


def test_repeated_values_are_shared_and_rows_unchanged(tmp_path):
    path = tmp_path / 'nse_instruments.json'
    rows = [
        _row('AAA', name='Same Name', instrument_key='NSE_EQ|AAA'),
        _row('BBB', name='Same Name', instrument_key='NSE_EQ|BBB'),
        _row('CCC', name='Unique Name', instrument_key='NSE_EQ|CCC'),
    ]
    path.write_text(json.dumps(rows), encoding='utf-8')

    loaded = instrument_master.load_instruments(path)

    # Content parity: same rows, same key/value pairs as a plain decode.
    assert loaded == rows
    # Repeated values are one object; unique values are untouched.
    assert loaded[0]['segment'] is loaded[1]['segment'] is loaded[2]['segment']
    assert loaded[0]['name'] is loaded[1]['name']
    assert loaded[2]['name'] == 'Unique Name'


def test_symbol_to_instrument_key_last_row_wins(master_file):
    path = master_file
    path.write_text(
        json.dumps([
            _row('DUP', instrument_key='FIRST'),
            _row('DUP', instrument_key='SECOND'),
            {'trading_symbol': 'NO_KEY'},
        ]),
        encoding='utf-8',
    )

    by_symbol = instrument_master.symbol_to_instrument_key(path)

    assert by_symbol['DUP'] == 'SECOND'
    assert 'NO_KEY' not in by_symbol
