"""The ORB screener's NSE symbol set is parsed once per instruments-file version.

``nse_instruments.json`` is ~48 MB, so re-parsing it on every ``screen()`` call
cost seconds and hundreds of MB of transient allocations.  ``_nse_eq_symbols``
caches the parsed NSE_EQ/EQ set keyed on ``(path, mtime_ns, size)`` and must
still see a rewritten file.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR), str(_ROOT / "scanners")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

pytest.importorskip("yfinance")

import scanners.orb_stock_screener as orb  # noqa: E402

pytestmark = pytest.mark.unit


def _row(symbol: str, segment: str = "NSE_EQ", instrument_type: str = "EQ") -> dict:
    return {
        "trading_symbol": symbol,
        "segment": segment,
        "instrument_type": instrument_type,
    }


@pytest.fixture(autouse=True)
def _clear_cache():
    orb._instruments_symbols_cache.clear()
    yield
    orb._instruments_symbols_cache.clear()


def _counting_json_load(monkeypatch):
    calls: list[Path] = []
    real_load = json.load

    def counting_load(handle):
        calls.append(Path(handle.name))
        return real_load(handle)

    monkeypatch.setattr(orb.json, "load", counting_load)
    return calls


def test_repeated_reads_parse_the_file_once(tmp_path, monkeypatch):
    path = tmp_path / "nse_instruments.json"
    path.write_text(
        json.dumps(
            [
                _row("AAA"),
                _row("BBB"),
                _row("SME", instrument_type="SM"),
                _row("BOND", segment="NSE_FO"),
            ]
        ),
        encoding="utf-8",
    )
    loads = _counting_json_load(monkeypatch)

    first = orb._nse_eq_symbols(path)
    second = orb._nse_eq_symbols(path)
    third = orb._nse_eq_symbols(path)

    assert first == second == third == {"AAA", "BBB"}
    assert len(loads) == 1


def test_rewritten_file_is_reparsed(tmp_path, monkeypatch):
    path = tmp_path / "nse_instruments.json"
    path.write_text(json.dumps([_row("OLD")]), encoding="utf-8")
    loads = _counting_json_load(monkeypatch)

    assert orb._nse_eq_symbols(path) == {"OLD"}

    path.write_text(json.dumps([_row("NEW")]), encoding="utf-8")
    # Guarantee a distinct mtime even on coarse filesystems.
    st = path.stat()
    os.utime(path, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000))

    assert orb._nse_eq_symbols(path) == {"NEW"}
    assert len(loads) == 2


def test_returned_symbol_set_is_a_copy(tmp_path, monkeypatch):
    path = tmp_path / "nse_instruments.json"
    path.write_text(json.dumps([_row("AAA"), _row("BBB")]), encoding="utf-8")
    loads = _counting_json_load(monkeypatch)

    first = orb._nse_eq_symbols(path)
    first.add("MUTATED")
    first.discard("AAA")

    second = orb._nse_eq_symbols(path)
    assert second == {"AAA", "BBB"}
    assert len(loads) == 1


def test_missing_file_returns_empty_set_without_parsing(tmp_path, monkeypatch):
    loads = _counting_json_load(monkeypatch)
    assert orb._nse_eq_symbols(tmp_path / "absent.json") == set()
    assert loads == []


def test_cache_keeps_only_the_latest_file(tmp_path, monkeypatch):
    """Bounded memory: switching files re-parses, but results stay correct."""
    first = tmp_path / "a.json"
    second = tmp_path / "b.json"
    first.write_text(json.dumps([_row("AAA")]), encoding="utf-8")
    second.write_text(json.dumps([_row("BBB")]), encoding="utf-8")
    loads = _counting_json_load(monkeypatch)

    assert orb._nse_eq_symbols(first) == {"AAA"}
    assert orb._nse_eq_symbols(second) == {"BBB"}
    # Only the most recent file is kept, so going back re-parses once.
    assert orb._nse_eq_symbols(first) == {"AAA"}
    assert len(loads) == 3
