"""Live tradeable-equity universe tests using a small fixture instruments JSON."""

from __future__ import annotations

import json

import pytest

from chart_patterns import universes

pytestmark = pytest.mark.unit

FIXTURE = [
    # Plain EQ -> all_equity and all_equity_tradeable.
    {"segment": "NSE_EQ", "instrument_type": "EQ", "trading_symbol": "TCS"},
    {"segment": "NSE_EQ", "instrument_type": "EQ", "trading_symbol": "reliance"},
    {"segment": "NSE_EQ", "instrument_type": "EQ", "trading_symbol": "INFY"},
    # One row per fallback (equity-like) series -> tradeable only.
    {"segment": "NSE_EQ", "instrument_type": "BE", "trading_symbol": "BEGRP"},
    {"segment": "NSE_EQ", "instrument_type": "BZ", "trading_symbol": "BZGRP"},
    {"segment": "NSE_EQ", "instrument_type": "SM", "trading_symbol": "SMGRP"},
    {"segment": "NSE_EQ", "instrument_type": "ST", "trading_symbol": "STGRP"},
    {"segment": "NSE_EQ", "instrument_type": "SZ", "trading_symbol": "SZGRP"},
    {"segment": "NSE_EQ", "instrument_type": "IV", "trading_symbol": "IVGRP"},
    {"segment": "NSE_EQ", "instrument_type": "RR", "trading_symbol": "RRGRP"},
    {"segment": "NSE_EQ", "instrument_type": "E1", "trading_symbol": "E1GRP"},
    # Overlap + duplicates: TCS is also SM, SMGRP repeats -> distinct, and
    # TCS must not appear in fallback_equity (it is already plain EQ).
    {"segment": "NSE_EQ", "instrument_type": "SM", "trading_symbol": "TCS"},
    {"segment": "NSE_EQ", "instrument_type": "SM", "trading_symbol": "SMGRP"},
    {"segment": "NSE_EQ", "instrument_type": "EQ", "trading_symbol": "RELIANCE"},
    # Debt series -> excluded everywhere.
    {"segment": "NSE_EQ", "instrument_type": "SG", "trading_symbol": "SDL7.5"},
    {"segment": "NSE_EQ", "instrument_type": "N0", "trading_symbol": "NCD9"},
    {"segment": "NSE_EQ", "instrument_type": "GS", "trading_symbol": "GSEC1"},
    # Fallback series on a non-NSE_EQ segment -> excluded.
    {"segment": "BSE_EQ", "instrument_type": "SM", "trading_symbol": "BSESME"},
    # F&O equity underlying -> nse_fo only, never the cash universes.
    {
        "segment": "NSE_FO",
        "underlying_type": "EQUITY",
        "underlying_symbol": "FONLY",
        "trading_symbol": "FONLY FUT",
    },
    # Malformed rows -> skipped, must not crash.
    "junk",
    42,
    None,
    ["NSE_EQ", "EQ", "LISTROW"],
    {"segment": "NSE_EQ", "instrument_type": "EQ"},
    {"segment": "NSE_EQ", "instrument_type": "SM", "trading_symbol": ""},
    {"segment": "NSE_EQ", "instrument_type": "BE", "trading_symbol": None},
    {"instrument_type": "EQ", "trading_symbol": "NOSEG"},
    {"segment": "NSE_EQ", "trading_symbol": "NOTYPE"},
    {"segment": "NSE_EQ", "instrument_type": ["EQ"], "trading_symbol": "BADTYPE"},
]

EXPECTED_ALL_EQUITY = ["INFY", "RELIANCE", "TCS"]
EXPECTED_FALLBACK = [
    "BEGRP", "BZGRP", "E1GRP", "IVGRP", "RRGRP", "SMGRP", "STGRP", "SZGRP",
]
EXPECTED_TRADEABLE = [
    "BEGRP", "BZGRP", "E1GRP", "INFY", "IVGRP", "RELIANCE", "RRGRP",
    "SMGRP", "STGRP", "SZGRP", "TCS",
]


@pytest.fixture
def fixture_instruments(tmp_path):
    path = tmp_path / "nse_instruments.json"
    path.write_text(json.dumps(FIXTURE), encoding="utf-8")
    universes.set_instruments_path(path)
    yield path
    universes.set_instruments_path(None)
    universes.clear_cache()


def test_fallback_series_constant():
    assert universes.FALLBACK_SERIES == ("BE", "BZ", "SM", "ST", "SZ", "IV", "RR", "E1")


def test_all_equity_only_eq(fixture_instruments):
    assert universes.get_universe("all_equity") == EXPECTED_ALL_EQUITY


def test_all_equity_tradeable_is_eq_plus_fallback_distinct_sorted(fixture_instruments):
    tradeable = universes.get_universe("all_equity_tradeable")
    assert tradeable == EXPECTED_TRADEABLE
    assert tradeable == sorted(set(EXPECTED_ALL_EQUITY) | set(EXPECTED_FALLBACK))
    assert len(tradeable) == len(set(tradeable))


def test_all_equity_tradeable_case_insensitive(fixture_instruments):
    assert universes.get_universe("ALL_EQUITY_TRADEABLE") == EXPECTED_TRADEABLE


def test_fallback_equity_is_tradeable_minus_all_equity(fixture_instruments):
    assert universes.fallback_equity() == EXPECTED_FALLBACK
    assert universes.fallback_equity() == sorted(
        set(universes.get_universe("all_equity_tradeable"))
        - set(universes.get_universe("all_equity"))
    )


def test_debt_and_other_segments_excluded(fixture_instruments):
    excluded = ["SDL7.5", "NCD9", "GSEC1", "BSESME", "NOSEG", "NOTYPE", "BADTYPE", "LISTROW"]
    for universe_id in ("all_equity", "all_equity_tradeable"):
        symbols = universes.get_universe(universe_id)
        for symbol in excluded:
            assert symbol not in symbols
    for symbol in excluded:
        assert symbol not in universes.fallback_equity()


def test_fo_underlying_not_in_cash_universes(fixture_instruments):
    assert "FONLY" not in universes.get_universe("all_equity")
    assert "FONLY" not in universes.get_universe("all_equity_tradeable")
    assert "FONLY" not in universes.fallback_equity()
    assert universes.get_universe("nse_fo") == ["FONLY"]


def test_list_universes_includes_tradeable_after_all_equity(fixture_instruments):
    listing = universes.list_universes()
    ids = [u["id"] for u in listing]
    assert "all_equity_tradeable" in ids
    assert ids.index("all_equity_tradeable") == ids.index("all_equity") + 1
    by_id = {u["id"]: u for u in listing}
    assert by_id["all_equity_tradeable"] == {
        "id": "all_equity_tradeable",
        "label": "All NSE Tradeable Equity",
        "count": len(EXPECTED_TRADEABLE),
    }
    assert by_id["all_equity"]["count"] == len(EXPECTED_ALL_EQUITY)


def test_unknown_universe_still_raises(fixture_instruments):
    with pytest.raises(ValueError):
        universes.get_universe("does_not_exist")


def test_fallback_equity_is_cache_aware(fixture_instruments):
    assert universes.fallback_equity() == EXPECTED_FALLBACK
    extra = FIXTURE + [
        {"segment": "NSE_EQ", "instrument_type": "SM", "trading_symbol": "NEWBURSE"}
    ]
    fixture_instruments.write_text(json.dumps(extra), encoding="utf-8")
    # Cached until explicitly cleared.
    assert universes.fallback_equity() == EXPECTED_FALLBACK
    universes.clear_cache()
    assert universes.fallback_equity() == sorted(EXPECTED_FALLBACK + ["NEWBURSE"])


def test_missing_file_tradeable_universes_are_empty(tmp_path):
    universes.set_instruments_path(tmp_path / "missing.json")
    try:
        assert universes.get_universe("all_equity") == []
        assert universes.get_universe("all_equity_tradeable") == []
        assert universes.fallback_equity() == []
    finally:
        universes.set_instruments_path(None)
        universes.clear_cache()
