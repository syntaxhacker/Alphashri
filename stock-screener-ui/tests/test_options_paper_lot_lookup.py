"""Lot lookup must tolerate spaced instrument-master names (LAURUS LABS LIMITED)."""
from __future__ import annotations

import sqlite3
from unittest.mock import MagicMock

import pytest

pytestmark = pytest.mark.unit

from options_paper import spec


def test_master_lot_lookup_is_space_insensitive(monkeypatch):
    con = MagicMock()
    con.execute.return_value.fetchone.return_value = (850,)
    monkeypatch.setattr(sqlite3, "connect", lambda *args, **kwargs: con)

    assert spec._lookup_master_lot("LAURUSLABS") == 850
    sql = con.execute.call_args[0][0]
    assert "replace(upper(name)" in sql
    assert "%LAURUSLABS%" in con.execute.call_args[0][1]


def test_master_hint_takes_precedence_when_present(monkeypatch):
    con = MagicMock()
    con.execute.return_value.fetchone.return_value = None
    monkeypatch.setattr(sqlite3, "connect", lambda *args, **kwargs: con)
    assert spec._lookup_master_lot("BHARTIARTL") is None
    assert "%BHARTIAIRTEL%" in con.execute.call_args[0][1]


# ---------------------------------------------------------------------------
# R13: per-expiry lot resolution (resolve_lot_size) + get_lot back-compat
# ---------------------------------------------------------------------------

def _no_live_no_master(monkeypatch):
    """Offline resolver: empty listing, empty master."""
    monkeypatch.setattr(spec, "_live_listing", lambda symbol: [])
    monkeypatch.setattr(spec, "_lookup_master_lot", lambda *a, **k: None)


def test_get_lot_pins_unchanged(monkeypatch):
    _no_live_no_master(monkeypatch)
    assert spec.get_lot("NIFTY") == 65
    assert spec.get_lot("NIFTY", policy="report") == 75
    assert spec.get_lot("RELIANCE") == 500
    assert spec.get_lot("INFY") == 400
    assert spec.resolve_lot_size("NIFTY") == 65
    assert spec.resolve_lot_size("NIFTY", policy="report") == 75


def test_resolve_known_underlying_with_expiry_returns_constant(monkeypatch):
    # No dated variation is recorded today, so the static constant applies
    # at any chosen expiry (index and stock alike).
    _no_live_no_master(monkeypatch)
    assert spec.resolve_lot_size("NIFTY", "2099-01-28") == 65
    assert spec.resolve_lot_size("BANKNIFTY", "2099-01-28") == 15
    assert spec.resolve_lot_size("RELIANCE", "2099-01-28") == 500
    assert spec.resolve_lot_size("RELIANCE", expiry="2099-01-28T15:30:00") == 500
    assert spec.resolve_lot_size("nifty", "2099-01-28") == 65


def test_resolve_prefers_chosen_expiry_over_default_and_static(monkeypatch):
    # The defect: a re-lotted future series must price at ITS lot, not at
    # the current default expiry's lot (or the static constant).
    listing = [
        {"date": "2099-01-28", "lot_size": 65},
        {"date": "2099-02-25", "lot_size": 50},
    ]
    monkeypatch.setattr(spec, "_live_listing", lambda symbol: listing)
    monkeypatch.setattr(spec, "_lookup_master_lot", lambda *a, **k: None)
    assert spec.resolve_lot_size("NIFTY", "2099-02-25") == 50
    assert spec.resolve_lot_size("NIFTY", "2099-01-28") == 65
    # Legacy no-expiry path is untouched: static table still wins there.
    assert spec.get_lot("NIFTY") == 65
    assert spec.resolve_lot_size("NIFTY") == 65


def test_resolve_chosen_expiry_for_nonstatic_symbol(monkeypatch):
    listing = [
        {"date": "2099-01-28", "lot_size": 100},
        {"date": "2099-02-25", "lot_size": 150},
    ]
    monkeypatch.setattr(spec, "_live_listing", lambda symbol: listing)
    monkeypatch.setattr(spec, "_lookup_master_lot", lambda *a, **k: None)
    assert spec.resolve_lot_size("TESTLOT", "2099-02-25") == 150
    assert spec.resolve_lot_size("TESTLOT", "2099-01-28") == 100
    # No expiry: the listing's default (nearest upcoming) lot, as before.
    assert spec.resolve_lot_size("TESTLOT") == 100


def test_resolve_dated_index_table_wins_over_listing(monkeypatch):
    from api import options_underlying as ou

    _no_live_no_master(monkeypatch)
    monkeypatch.setitem(ou.INDEX_LOT_SIZE_BY_EXPIRY["NIFTY"], "2099-01-28", 50)
    assert spec.resolve_lot_size("NIFTY", "2099-01-28") == 50
    assert spec.resolve_lot_size("NIFTY", "2099-02-25") == 65


def test_resolve_master_exact_expiry_rows(monkeypatch):
    monkeypatch.setattr(spec, "_live_listing", lambda symbol: [])

    def fake_master(symbol, expiry=None):
        return 100 if expiry == "2026-07-28" else None

    monkeypatch.setattr(spec, "_lookup_master_lot", fake_master)
    assert spec.resolve_lot_size("TESTLOT", "2026-07-28") == 100


def test_resolve_unknown_underlying_raises(monkeypatch):
    _no_live_no_master(monkeypatch)
    for call in (
        lambda: spec.resolve_lot_size("ZZZNOTAREALSYMBOL"),
        lambda: spec.resolve_lot_size("ZZZNOTAREALSYMBOL", "2099-01-28"),
        lambda: spec.get_lot("ZZZNOTAREALSYMBOL"),
    ):
        try:
            call()
        except KeyError:
            continue
        raise AssertionError("unknown underlying must raise KeyError")


def test_resolve_malformed_expiry_raises_valueerror():
    try:
        spec.resolve_lot_size("NIFTY", "not-a-date")
    except ValueError:
        return
    raise AssertionError("malformed expiry must raise ValueError")


def test_pick_master_lot_expiry_filter():
    rows = [(100, "TESTLOT 28 JUL 26"), (150, "TESTLOT 27 JAN 27")]
    assert spec._pick_master_lot(rows) == 150          # legacy: newest wins
    assert spec._pick_master_lot(rows, expiry="2026-07-28") == 100
    assert spec._pick_master_lot(rows, expiry="27 JAN 27") == 150
    assert spec._pick_master_lot(rows, expiry="2099-01-01") is None


def test_instrument_stamps_expiry_lot(monkeypatch):
    listing = [
        {"date": "2099-01-28", "lot_size": 65},
        {"date": "2099-02-25", "lot_size": 50},
    ]
    monkeypatch.setattr(spec, "_live_listing", lambda symbol: listing)
    inst = spec.instrument("NIFTY", expiry="2099-02-25")
    assert inst.lot == 50
    assert inst.lotSize == 50
    assert inst.expiry == "2099-02-25"
    assert spec.instrument("NIFTY").lot == 65


def test_stamp_leg_lot_size(monkeypatch):
    listing = [{"date": "2099-02-25", "lot_size": 50}]
    monkeypatch.setattr(spec, "_live_listing", lambda symbol: listing)
    monkeypatch.setattr(spec, "_lookup_master_lot", lambda *a, **k: None)

    leg = {"underlying": "NIFTY", "expiry": "2099-02-25", "lots": 2, "qty": 0}
    stamped = spec.stamp_leg_lot_size(leg)
    assert stamped["lotSize"] == 50
    assert "lotSize" not in leg                        # input never mutated

    # An already-stamped leg keeps its creation-time lot verbatim.
    kept = spec.stamp_leg_lot_size({"underlying": "NIFTY", "lotSize": 999})
    assert kept["lotSize"] == 999

    # Unresolvable underlying: copy returned unchanged, nothing invented.
    monkeypatch.setattr(spec, "_live_listing", lambda symbol: [])
    bare = spec.stamp_leg_lot_size({"underlying": "ZZZNOTAREALSYMBOL"})
    assert "lotSize" not in bare
