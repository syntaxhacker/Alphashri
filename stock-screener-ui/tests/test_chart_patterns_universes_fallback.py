"""Fallback-universe parity guard for the chart-patterns API.

``api.chart_patterns._FALLBACK_UNIVERSES`` is what ``_universes_payload``
and ``_valid_universe_ids`` serve when the ``chart_patterns.universes``
registry fails to load, so it must exactly mirror the registry's order
and labels (``universes._LABELS`` via ``list_universes()``) — including
``all_equity_tradeable`` immediately after ``all_equity``. Hermetic: a
tmp instruments file, no network/DB.
"""

from __future__ import annotations

import json

import pytest

import api.chart_patterns as cp_api
from chart_patterns import universes

pytestmark = pytest.mark.unit

FIXTURE = [
    {"segment": "NSE_EQ", "instrument_type": "EQ", "trading_symbol": "TCS"},
    {"segment": "NSE_EQ", "instrument_type": "SM", "trading_symbol": "SMGRP"},
    {"segment": "NSE_EQ", "instrument_type": "SG", "trading_symbol": "SDL7.5"},
    {
        "segment": "NSE_FO",
        "underlying_type": "EQUITY",
        "underlying_symbol": "FONLY",
        "trading_symbol": "FONLY FUT",
    },
]


@pytest.fixture
def fixture_instruments(tmp_path):
    path = tmp_path / "nse_instruments.json"
    path.write_text(json.dumps(FIXTURE), encoding="utf-8")
    universes.set_instruments_path(path)
    yield path
    universes.set_instruments_path(None)
    universes.clear_cache()


def _fallback_ids() -> list[str]:
    return [x["id"] for x in cp_api._FALLBACK_UNIVERSES]


def test_fallback_universes_exactly_match_registry_order_and_labels(
    fixture_instruments,
):
    # Contract order (list_universes emission order).
    assert _fallback_ids() == [
        "all_equity",
        "all_equity_tradeable",
        "nse_fo",
        "indices",
        "nifty50",
        "nifty100",
        "nifty200",
        "nifty500",
        "banknifty",
        "sensex",
        "us_sp500",
        "us_nasdaq",
        "us_dow",
    ]
    # Exact parity: same order, byte-identical labels (list_universes
    # labels come from universes._LABELS), and {id, label} shape only —
    # _universes_payload adds count on the fallback path.
    registry = universes.list_universes()
    assert cp_api._FALLBACK_UNIVERSES == [
        {"id": u["id"], "label": u["label"]} for u in registry
    ]
    assert {x["id"]: x["label"] for x in cp_api._FALLBACK_UNIVERSES} == universes._LABELS


def test_valid_universe_ids_includes_tradeable_when_registry_loads(
    fixture_instruments,
):
    valid = cp_api._valid_universe_ids()
    assert "all_equity_tradeable" in valid
    assert valid == {u["id"] for u in universes.list_universes()}


def test_valid_universe_ids_fallback_includes_tradeable_when_registry_fails(
    fixture_instruments, monkeypatch
):
    def _boom():
        raise RuntimeError("registry unavailable")

    monkeypatch.setattr(universes, "list_universes", _boom)
    valid = cp_api._valid_universe_ids()
    assert "all_equity_tradeable" in valid
    assert valid == set(_fallback_ids())


def test_normalize_tradeable_universe_is_canonical_without_alias():
    # Only legacy "all" -> "all_equity" is aliased; the tradeable id is
    # canonical itself, so lowercasing/stripping alone validates it.
    assert "all_equity_tradeable" not in cp_api._UNIVERSE_ALIASES
    assert cp_api._normalize_universe("all_equity_tradeable") == "all_equity_tradeable"
    assert cp_api._normalize_universe(" ALL_EQUITY_TRADEABLE ") == "all_equity_tradeable"
    assert cp_api._normalize_universe("all") == "all_equity"
