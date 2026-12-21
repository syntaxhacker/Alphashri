"""Tests for api/options_screener.py.

Everything here is pure or monkeypatched — no Upstox token, no network, no
43 MB instrument file read.
"""

import copy
import time
from datetime import date, datetime, timezone

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from api import options_screener as mod

pytestmark = pytest.mark.unit



def _ms(year: int, month: int, day: int) -> int:
    return int(datetime(year, month, day, tzinfo=timezone.utc).timestamp() * 1000)


def _contract(symbol, strike, expiry="2026-11-23", lot=1000, key="NSE_EQ|TEST"):
    return {
        "symbol": symbol,
        "underlying_key": key,
        "expiry": expiry,
        "lot_size": lot,
        "strike": strike,
        "instrument_type": "CE",
    }


CONTRACTS = [
    _contract("IRFC", 85.0),
    _contract("IRFC", 90.0),
    _contract("IRFC", 95.0),
    _contract("WEAKCO", 105.0, key="NSE_EQ|WEAK"),
    # A later expiry must never leak into the near-expiry universe.
    _contract("IRFC", 90.0, expiry="2026-12-29"),
]

CALL_IRFC_90 = {
    "strike": 90.0, "ltp": 0.67, "bid": 0.66, "ask": 0.68,
    "oi": 6_526_275.0, "volume": 17_132_150.0,
    "delta": 0.204, "gamma": 0.044, "theta": -0.065, "vega": 0.047,
    "iv": 39.1, "pop": 15.8,
}

CHAINS = {
    "IRFC": {
        "spot": 83.5,
        "calls": [
            {"strike": 85.0, "ltp": 1.5, "bid": 1.49, "ask": 1.51,
             "oi": 500_000.0, "volume": 50_000.0, "delta": 0.45,
             "gamma": 0.05, "theta": -0.05, "vega": 0.04, "iv": 40.0,
             "pop": 40.0},
            CALL_IRFC_90,
            {"strike": 95.0, "ltp": 0.2, "bid": 0.199, "ask": 0.201,
             "oi": 500_000.0, "volume": 50_000.0, "delta": 0.1,
             "gamma": 0.02, "theta": -0.02, "vega": 0.02, "iv": 42.0,
             "pop": 10.0},
        ],
    },
    "WEAKCO": {
        "spot": 100.0,
        "calls": [
            {"strike": 105.0, "ltp": 1.0, "bid": 0.98, "ask": 1.02,
             "oi": 200_000.0, "volume": 50_000.0, "delta": 0.3,
             "gamma": 0.02, "theta": -0.03, "vega": 0.03, "iv": 45.0,
             "pop": 10.0},
        ],
    },
}

MOMENTUM = {
    "IRFC": {
        "last": 83.5, "d1": 3.8, "d5": 10.4, "hi20": 84.0,
        "sma20": 77.5, "avg_volume": 8_000_000.0, "vol_ratio": 2.03,
        "above20": 7.8, "setup": "BREAKOUT",
    },
    "WEAKCO": {
        "last": 100.0, "d1": -2.0, "d5": -5.0, "hi20": 110.0,
        "sma20": 106.0, "avg_volume": 1_000_000.0, "vol_ratio": 0.8,
        "above20": -6.0, "setup": "WEAK",
    },
}


def internal_row(**overrides):
    base = {
        "symbol": "X", "spot": 100.0, "d1": 2.0, "d5": 6.0,
        "vol_ratio": 1.5, "above20": 5.0, "setup": "BREAKOUT",
        "call": "105 CE", "strike": 105.0, "otm_pct": 5.0,
        "premium": 1.0, "cost_lot": 1000, "breakeven": 106.0,
        "pop": 15.0, "delta": 0.3, "gamma": 0.02, "theta": -0.02,
        "vega": 0.03, "iv": 35.0, "oi": 100_000, "volume": 20_000,
        "spread_pct": 2.0, "move_2pct_est": 50.0, "_hi20": 105.0,
    }
    base.update(overrides)
    return base


@pytest.fixture()
def client(monkeypatch):
    monkeypatch.setattr(mod, "_today", lambda: date(2026, 11, 10))
    monkeypatch.setattr(mod, "load_contracts", lambda: CONTRACTS)

    async def fake_chain(symbol, instrument_key, expiry, *, force, sem):
        return CHAINS[symbol]

    async def fake_momentum(symbol, instrument_key, *, force, sem):
        return MOMENTUM[symbol]

    monkeypatch.setattr(mod, "_get_chain", fake_chain)
    monkeypatch.setattr(mod, "_get_momentum", fake_momentum)

    mod._SNAPSHOT_CACHE.clear()
    mod._CHAIN_CACHE.clear()
    mod._MOMENTUM_CACHE.clear()

    app = FastAPI()
    app.include_router(mod.router)
    return TestClient(app)



def test_parse_instruments_keeps_only_nse_fo_equity_calls():
    raw = [
        {"segment": "NSE_FO", "asset_type": "EQUITY", "instrument_type": "CE",
         "expiry": _ms(2026, 11, 23), "underlying_symbol": "IRFC",
         "underlying_key": "NSE_EQ|INE053F01010", "lot_size": 1200,
         "strike_price": 90.0},
        # wrong segment
        {"segment": "NSE_EQ", "asset_type": "EQUITY", "instrument_type": "CE",
         "expiry": _ms(2026, 11, 23), "underlying_symbol": "X", "lot_size": 1},
        # put leg
        {"segment": "NSE_FO", "asset_type": "EQUITY", "instrument_type": "PE",
         "expiry": _ms(2026, 11, 23), "underlying_symbol": "Y", "lot_size": 1},
        # index leg
        {"segment": "NSE_FO", "asset_type": "INDEX", "instrument_type": "CE",
         "expiry": _ms(2026, 11, 23), "underlying_symbol": "NIFTY", "lot_size": 65},
    ]
    parsed = mod.parse_instruments(raw)
    assert len(parsed) == 1
    assert parsed[0]["symbol"] == "IRFC"
    assert parsed[0]["expiry"] == "2026-11-23"
    assert parsed[0]["lot_size"] == 1200
    assert parsed[0]["underlying_key"] == "NSE_EQ|INE053F01010"


def test_list_expiries_filters_past_and_sorts():
    contracts = [
        _contract("A", 100.0, expiry="2026-12-29"),
        _contract("A", 100.0, expiry="2026-11-23"),
        _contract("A", 100.0, expiry="2026-01-01"),
    ]
    assert mod.list_expiries(contracts, date(2026, 11, 10)) == [
        "2026-11-23", "2026-12-29",
    ]


def test_universe_for_expiry_dedupes_and_keeps_lot():
    universe = mod.universe_for_expiry(CONTRACTS, "2026-11-23")
    assert set(universe) == {"IRFC", "WEAKCO"}
    assert universe["IRFC"]["lot_size"] == 1000
    assert universe["IRFC"]["underlying_key"] == "NSE_EQ|TEST"
    assert universe["WEAKCO"]["underlying_key"] == "NSE_EQ|WEAK"



def _series(closes, volumes=None):
    volumes = volumes or [1000.0] * len(closes)
    return [
        [f"2026-10-{i + 1:02d}", c, c, c, c, v, 0]
        for i, (c, v) in enumerate(zip(closes, volumes))
    ]


def test_momentum_from_candles_breakout():
    closes = [100.0] * 24 + [110.0]
    volumes = [1000.0] * 24 + [2000.0]
    mom = mod.momentum_from_candles(_series(closes, volumes))

    assert mom["last"] == 110.0
    assert mom["d1"] == pytest.approx(10.0)
    assert mom["d5"] == pytest.approx(10.0)
    assert mom["hi20"] == 110.0
    assert mom["vol_ratio"] == pytest.approx(2.0)
    assert mom["above20"] == pytest.approx((110 / 100.5 - 1) * 100)
    assert mom["setup"] == "BREAKOUT"


def test_momentum_from_candles_weak():
    closes = [float(100 - i) for i in range(25)]  # 100 .. 76
    mom = mod.momentum_from_candles(_series(closes))
    assert mom["d1"] < 0 and mom["d5"] < 0
    assert mom["setup"] == "WEAK"


def test_momentum_from_candles_rejects_short_series():
    assert mod.momentum_from_candles([[0, 1, 1, 1, 100, 10, 0]]) is None


@pytest.mark.parametrize(
    "kwargs,expected",
    [
        (dict(last=99.5, hi20=100, vol_ratio=1.1, d5=5, above20=5), "BREAKOUT"),
        (dict(last=98.5, hi20=100, vol_ratio=1.0, d5=5, above20=5), "NEAR HIGH"),
        (dict(last=90, hi20=100, vol_ratio=1.0, d5=13, above20=5), "EXTENDED"),
        (dict(last=100, hi20=110, vol_ratio=0.8, d5=2, above20=1), "BASE"),
        (dict(last=90, hi20=100, vol_ratio=0.8, d5=-5, above20=-10, d1=-1),
         "WEAK"),
        (dict(last=95, hi20=100, vol_ratio=1.0, d5=2, above20=5, d1=1), "WATCH"),
        # Exact-edge pins: >=0.98*hi20 inclusive, >12/>15 strict,
        # abs(above20)<=3 inclusive with vol_ratio<1.1 strict.
        (dict(last=98.0, hi20=100, vol_ratio=1.1, d5=5, above20=5), "NEAR HIGH"),
        (dict(last=97.9, hi20=100, vol_ratio=1.1, d5=5, above20=5), "WATCH"),
        (dict(last=90, hi20=100, vol_ratio=1.0, d5=2, above20=15.1), "EXTENDED"),
        (dict(last=90, hi20=100, vol_ratio=1.0, d5=2, above20=15.0), "WATCH"),
        (dict(last=90, hi20=100, vol_ratio=1.0, d5=12.0, above20=5), "WATCH"),
        (dict(last=100, hi20=110, vol_ratio=0.8, d5=2, above20=3.0), "BASE"),
        (dict(last=100, hi20=110, vol_ratio=0.8, d5=2, above20=-3.0), "BASE"),
        (dict(last=100, hi20=110, vol_ratio=1.1, d5=2, above20=3.0), "WATCH"),
        (dict(last=90, hi20=100, vol_ratio=0.8, d5=-5, above20=-10, d1=None),
         "WATCH"),
    ],
)
def test_classify_setup(kwargs, expected):
    assert mod.classify_setup(**kwargs) == expected



def test_move_2pct_est_matches_reference_number():
    # The documented IRFC example: delta .204, gamma .044, spot 83.5, prem .67
    assert mod.move_2pct_est(0.204, 0.044, 83.5, 0.67) == pytest.approx(60.0, abs=0.1)


def test_move_2pct_est_clamps_and_guards():
    assert mod.move_2pct_est(100.0, 100.0, 100.0, 0.01) == 500.0
    assert mod.move_2pct_est(0.2, 0.04, 100.0, 0.0) == 0.0


def test_spread_pct_and_missing_quote():
    assert mod.spread_pct(0.66, 0.68) == pytest.approx(2.985, abs=0.01)
    assert mod.spread_pct(0.0, 0.0) is None


def test_parse_chain_flattens_market_and_greeks():
    payload = {
        "underlying_spot_price": 83.5,
        "data": [
            {"strike_price": 90.0, "call_options": {
                "market_data": {"ltp": 0.67, "bid_price": 0.66,
                                "ask_price": 0.68, "oi": 6_500_000,
                                "volume": 17_000_000},
                "option_greeks": {"delta": 0.204, "gamma": 0.044,
                                  "theta": -0.065, "vega": 0.047,
                                  "iv": 39.1, "pop": 15.8},
            }},
        ],
    }
    chain = mod.parse_chain(payload)
    assert chain["spot"] == 83.5
    assert len(chain["calls"]) == 1
    call = chain["calls"][0]
    assert call["strike"] == 90.0
    assert call["ltp"] == 0.67
    assert call["pop"] == 15.8



def test_build_candidates_inclusion_gates():
    rows = mod.build_candidates("IRFC", MOMENTUM["IRFC"], CHAINS["IRFC"], 1000)
    # 85 CE is 1.8% OTM (<2) and 95 CE is 13.8% OTM (>10); only 90 CE survives.
    assert len(rows) == 1
    row = rows[0]
    assert row["call"] == "90 CE"
    assert row["otm_pct"] == pytest.approx(7.78, abs=0.01)
    assert row["cost_lot"] == 670
    assert row["lot_size"] == 1000
    assert row["breakeven"] == pytest.approx(90.67)
    assert row["spread_pct"] == pytest.approx(3.0, abs=0.1)
    assert row["move_2pct_est"] == pytest.approx(60.0, abs=0.2)
    assert "90" in row["call"]


def test_build_candidates_missing_or_zero_lot_size_returns_no_rows():
    # build_candidates: lot = int(lot_size or 0); lot <= 0 -> [].
    assert mod.build_candidates("IRFC", MOMENTUM["IRFC"], CHAINS["IRFC"], 0) == []
    assert mod.build_candidates("IRFC", MOMENTUM["IRFC"], CHAINS["IRFC"], None) == []


def test_build_candidates_rejects_late_otm_and_cheap_premium():
    chain = {"spot": 100.0, "calls": [
        dict(CALL_IRFC_90, strike=120.0),          # 20% OTM
        dict(CALL_IRFC_90, strike=105.0, ltp=0.01),  # premium too small
    ]}
    assert mod.build_candidates("X", MOMENTUM["IRFC"], chain, 1000) == []


def test_apply_preset_cheap_momentum_and_weak_exclusion():
    rows = [
        internal_row(symbol="PASS"),
        internal_row(symbol="EXPENSIVE", cost_lot=3500),
        internal_row(symbol="WEAK", setup="WEAK"),
        internal_row(symbol="SLOW", d5=2.0),
        internal_row(symbol="FLAT", d1=-1.0),
    ]
    kept = mod.apply_preset(rows, "cheap_momentum")
    assert [r["symbol"] for r in kept] == ["PASS"]


def test_apply_preset_sorts_each_preset():
    rows = [
        internal_row(symbol="A", cost_lot=4500, pop=6, d1=0.5, d5=0.5,
                     move_2pct_est=40),
        internal_row(symbol="B", cost_lot=4500, pop=6, d1=0.5, d5=0.5,
                     move_2pct_est=90),
    ]
    assert [r["symbol"] for r in mod.apply_preset(rows, "max_torque")] == ["B", "A"]

    balanced = [
        internal_row(symbol="LOWPOP", cost_lot=9000, pop=13, move_2pct_est=99),
        internal_row(symbol="HIGHPOP", cost_lot=9000, pop=18, move_2pct_est=1),
    ]
    assert [r["symbol"] for r in mod.apply_preset(balanced, "balanced")] == [
        "HIGHPOP", "LOWPOP",
    ]

    breakout = [
        internal_row(symbol="NEAR", spot=99, _hi20=100, vol_ratio=1.2),
        internal_row(symbol="FAR", spot=97, _hi20=100, vol_ratio=1.2),
    ]
    assert [r["symbol"] for r in mod.apply_preset(breakout, "breakout")] == ["NEAR"]


def test_user_overrides_replace_preset_defaults():
    rows = [internal_row(symbol="MID", cost_lot=3500, pop=10)]
    assert mod.apply_preset(rows, "cheap_momentum") == []
    assert [r["symbol"] for r in mod.apply_preset(
        rows, "cheap_momentum", max_cost=4000
    )] == ["MID"]

    rows = [internal_row(symbol="LOWVOL", volume=5_000)]
    assert len(mod.apply_preset(rows, "max_torque")) == 1
    # min_volume adds a filter on top of the preset
    assert mod.apply_preset(rows, "max_torque", min_volume=10_000) == []


def test_public_row_strips_internal_keys():
    public = mod.public_row(internal_row())
    assert "_hi20" not in public
    assert public["symbol"] == "X"


@pytest.mark.parametrize(
    "setup,label,rank",
    [
        ("BREAKOUT", "BREAKOUT — at/above 20-day high with volume ≥1.1× average", 0),
        ("NEAR HIGH", "NEAR HIGH — within 2% of the 20-day high", 1),
        ("WATCH", "WATCH — mixed momentum", 2),
        ("BASE", "BASE — within ±3% of the 20-DMA, volume <1.1×", 3),
        ("EXTENDED", "EXTENDED — 5D >12% or >15% above the 20-DMA", 4),
        ("WEAK", "WEAK — 1D and 5D both negative", 5),
    ],
)
def test_public_row_setup_label_and_rank(setup, label, rank):
    row = internal_row(setup=setup)
    before = copy.deepcopy(row)
    public = mod.public_row(row)
    assert public["setup"] == setup
    assert public["setup_label"] == label
    assert public["setup_rank"] == rank
    assert "_hi20" not in public
    # Enrichment must never mutate the (possibly cached) input row.
    assert row == before


def test_public_row_unknown_setup_falls_back_to_raw_token():
    public = mod.public_row(internal_row(setup="SIDEWAYS"))
    assert public["setup_label"] == "SIDEWAYS"
    assert public["setup_rank"] == 6


def test_public_row_missing_setup_defaults_to_watch():
    row = internal_row()
    del row["setup"]
    before = copy.deepcopy(row)
    public = mod.public_row(row)
    assert public["setup_label"] == "WATCH — mixed momentum"
    assert public["setup_rank"] == 2
    assert row == before


def test_apply_preset_min_cost_max_pop_bounds_are_inclusive():
    rows = [
        internal_row(symbol="AT_MIN_COST", cost_lot=1000, pop=20.0),
        internal_row(symbol="BELOW_MIN_COST", cost_lot=999, pop=20.0),
        internal_row(symbol="AT_MAX_POP", cost_lot=1500, pop=25.0),
        internal_row(symbol="ABOVE_MAX_POP", cost_lot=1500, pop=25.1),
    ]
    kept = mod.apply_preset(rows, "cheap_momentum", min_cost=1000, max_pop=25)
    assert [r["symbol"] for r in kept] == ["AT_MIN_COST", "AT_MAX_POP"]
    # None leaves both ends unbounded (preset gates still apply).
    unbounded = mod.apply_preset(rows, "cheap_momentum")
    assert {r["symbol"] for r in unbounded} == {
        "AT_MIN_COST", "BELOW_MIN_COST", "AT_MAX_POP", "ABOVE_MAX_POP",
    }



def test_endpoint_returns_ranked_rows(client):
    resp = client.get("/api/options/screener")
    assert resp.status_code == 200
    body = resp.json()

    assert body["status"] == "ok"
    assert body["expiry"] == "2026-11-23"
    assert body["preset"] == "cheap_momentum"
    assert body["scanned"] == 2          # IRFC + WEAKCO
    assert body["matched"] == 1          # WEAKCO fails cheap_momentum
    assert body["stale"] is False
    assert body["expiries"] == [
        {"date": "2026-11-23", "days_to_expiry": 13},
        {"date": "2026-12-29", "days_to_expiry": 49},
    ]

    row = body["rows"][0]
    assert row["symbol"] == "IRFC"
    assert row["setup"] == "BREAKOUT"
    assert row["setup_label"] == (
        "BREAKOUT — at/above 20-day high with volume ≥1.1× average"
    )
    assert row["setup_rank"] == 0
    assert row["rank"] == 0
    assert row["lot_size"] == 1000
    assert row["call"] == "90 CE"
    assert row["strike"] == 90.0
    assert row["otm_pct"] == pytest.approx(7.78, abs=0.01)
    assert row["premium"] == 0.67
    assert row["cost_lot"] == 670
    assert row["breakeven"] == pytest.approx(90.67)
    assert row["pop"] == 15.8
    assert row["delta"] == 0.204
    assert row["oi"] == 6_526_275
    assert row["volume"] == 17_132_150
    assert row["spread_pct"] == pytest.approx(3.0, abs=0.1)
    assert row["move_2pct_est"] == pytest.approx(60.0, abs=0.2)
    assert "_hi20" not in row


def test_endpoint_respects_limit_and_preset(client):
    body = client.get("/api/options/screener?preset=high_pop&limit=1").json()
    assert body["preset"] == "high_pop"
    assert len(body["rows"]) <= 1


def test_endpoint_symbol_restricts_scan_to_one_symbol(client):
    body = client.get("/api/options/screener", params={"symbol": "IRFC"}).json()
    assert body["status"] == "ok"
    assert body["scanned"] == 1
    assert body["matched"] >= 1
    assert {r["symbol"] for r in body["rows"]} == {"IRFC"}


def test_endpoint_symbol_is_case_insensitive_and_trimmed(client):
    body = client.get("/api/options/screener", params={"symbol": " irfc "}).json()
    assert body["scanned"] == 1
    assert {r["symbol"] for r in body["rows"]} == {"IRFC"}


def test_endpoint_unknown_symbol_returns_empty_with_warning(client):
    resp = client.get("/api/options/screener", params={"symbol": "NOPE"})
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["scanned"] == 0
    assert body["matched"] == 0
    assert body["rows"] == []
    assert any("not in the F&O universe" in w for w in body["warnings"])


def test_endpoint_symbol_still_applies_preset(client):
    # WEAKCO is preset-blacklisted under cheap_momentum (WEAK setup, d1/d5 < 0):
    # the symbol restriction narrows the scan, the preset still gates the rows.
    body = client.get("/api/options/screener", params={"symbol": "WEAKCO"}).json()
    assert body["scanned"] == 1
    assert body["matched"] == 0
    assert body["rows"] == []


def test_endpoint_symbol_alias_resolves_to_target(client, monkeypatch):
    # LTIM is the pre-rename ticker for LTM (data/symbol_aliases.json); the
    # requested symbol is alias-resolved before the universe check.
    contracts = CONTRACTS + [_contract("LTM", 90.0, key="NSE_EQ|LTM")]
    monkeypatch.setattr(mod, "load_contracts", lambda: contracts)
    monkeypatch.setattr(mod, "alias_map", lambda: {"LTIM": "LTM"}, raising=False)

    async def fake_chain(symbol, instrument_key, expiry, *, force, sem):
        return CHAINS["IRFC"] if symbol == "LTM" else CHAINS[symbol]

    async def fake_momentum(symbol, instrument_key, *, force, sem):
        return MOMENTUM["IRFC"] if symbol == "LTM" else MOMENTUM[symbol]

    monkeypatch.setattr(mod, "_get_chain", fake_chain)
    monkeypatch.setattr(mod, "_get_momentum", fake_momentum)
    mod._SNAPSHOT_CACHE.clear()

    body = client.get("/api/options/screener", params={"symbol": "LTIM"}).json()
    assert body["scanned"] == 1
    assert {r["symbol"] for r in body["rows"]} == {"LTM"}

    body = client.get("/api/options/screener", params={"symbol": "ltim"}).json()
    assert body["scanned"] == 1
    assert {r["symbol"] for r in body["rows"]} == {"LTM"}


def test_endpoint_otm_bounds_apply_without_rebuild(client):
    default = client.get("/api/options/screener").json()
    assert [r["strike"] for r in default["rows"]] == [90.0]

    widened = client.get("/api/options/screener?otm_max=20").json()
    assert sorted(r["strike"] for r in widened["rows"]) == [90.0, 95.0]
    # Same snapshot, different per-request filter.
    assert widened["matched"] == 2


def test_endpoint_rejects_bad_preset(client):
    resp = client.get("/api/options/screener?preset=nope")
    assert resp.status_code == 400
    assert "Unknown preset" in resp.json()["detail"]


def test_endpoint_rejects_bad_expiry(client):
    assert client.get("/api/options/screener?expiry=07-03-2026").status_code == 400
    assert client.get("/api/options/screener?expiry=2026-12-31").status_code == 400


def test_endpoint_rejects_inverted_otm_bounds(client):
    resp = client.get("/api/options/screener?otm_min=10&otm_max=2")
    assert resp.status_code == 400


def test_endpoint_min_cost_max_pop_apply_and_count_matched(client):
    # The default scan's only row is IRFC 90 CE at cost 670 / pop 15.8.
    body = client.get("/api/options/screener", params={"min_cost": 670}).json()
    assert (body["matched"], len(body["rows"])) == (1, 1)

    body = client.get("/api/options/screener", params={"min_cost": 671}).json()
    assert (body["matched"], body["rows"]) == (0, [])

    body = client.get(
        "/api/options/screener",
        params={"min_cost": 670, "max_cost": 670},
    ).json()
    assert body["matched"] == 1

    body = client.get("/api/options/screener", params={"max_pop": 15.8}).json()
    assert (body["matched"], len(body["rows"])) == (1, 1)

    body = client.get("/api/options/screener", params={"max_pop": 15.7}).json()
    assert (body["matched"], body["rows"]) == (0, [])

    body = client.get(
        "/api/options/screener",
        params={"min_pop": 15.8, "max_pop": 15.8},
    ).json()
    assert body["matched"] == 1


def test_endpoint_rejects_inverted_explicit_cost_pop_pairs(client):
    resp = client.get("/api/options/screener?min_cost=2000&max_cost=1000")
    assert resp.status_code == 400
    assert "min_cost" in resp.json()["detail"]

    resp = client.get("/api/options/screener?min_pop=50&max_pop=40")
    assert resp.status_code == 400
    assert "min_pop" in resp.json()["detail"]

    # A lone end is never cross-checked against a preset default.
    lone_cost = client.get("/api/options/screener?min_cost=4000")
    assert lone_cost.status_code == 200
    assert lone_cost.json()["matched"] == 0

    lone_pop = client.get("/api/options/screener?min_pop=50")
    assert lone_pop.status_code == 200
    assert lone_pop.json()["matched"] == 0

    assert client.get("/api/options/screener?max_pop=101").status_code == 422
    assert client.get("/api/options/screener?min_cost=-1").status_code == 422


def test_endpoint_rows_carry_rank_in_preset_order(client):
    cached_rows = [
        internal_row(symbol="SLOW", move_2pct_est=10.0),
        internal_row(symbol="FAST", move_2pct_est=90.0),
        internal_row(symbol="MID", move_2pct_est=50.0),
    ]
    snapshot = {
        "as_of": "2026-11-10T09:15:00+05:30",
        "scanned": 3,
        "rows": cached_rows,
        "errors": [],
        "warnings": [],
    }
    mod._SNAPSHOT_CACHE["2026-11-23"] = (time.monotonic(), snapshot)

    body = client.get("/api/options/screener").json()
    assert body["matched"] == 3
    assert [r["symbol"] for r in body["rows"]] == ["FAST", "MID", "SLOW"]
    assert [r["rank"] for r in body["rows"]] == [0, 1, 2]
    # Rank/label enrichment must not leak into the cached snapshot rows.
    assert all("rank" not in r and "setup_label" not in r for r in cached_rows)


def test_endpoint_serves_stale_snapshot_on_refresh_failure(client, monkeypatch):
    snapshot = {
        "as_of": "2026-11-10T09:15:00+05:30",
        "scanned": 1,
        "rows": [internal_row(symbol="CACHED")],
        "errors": [],
        "warnings": [],
    }
    mod._SNAPSHOT_CACHE["2026-11-23"] = (time.monotonic(), snapshot)

    async def broken(*args, **kwargs):
        raise RuntimeError("upstream down")

    monkeypatch.setattr(mod, "_build_snapshot", broken)

    resp = client.get("/api/options/screener?refresh=true")
    assert resp.status_code == 200
    body = resp.json()
    assert body["stale"] is True
    assert body["rows"][0]["symbol"] == "CACHED"
    assert any("refresh failed" in w for w in body["warnings"])


def test_endpoint_empty_when_instruments_missing(client, monkeypatch):
    def missing():
        raise FileNotFoundError("nse_instruments.json")

    monkeypatch.setattr(mod, "load_contracts", missing)
    body = client.get("/api/options/screener").json()
    assert body["status"] == "ok"
    assert body["rows"] == []
    assert body["errors"][0]["stage"] == "instruments"


@pytest.mark.parametrize(
    "value,expected",
    [
        ({"message": "Readable message", "detail": "ignored"}, "Readable message"),
        ({"detail": "Detail message", "code": "x"}, "Detail message"),
        ({"code": "upstox_credential_missing"}, "upstox_credential_missing"),
        ({"detail": {"nested": 1}, "code": "only_code"}, "only_code"),
        ({"odd": {"a": 1}}, mod._GENERIC_UPSTREAM_ERROR),
        ("plain text", "plain text"),
        ("  spaced  ", "spaced"),
        ("{'code': 'x'}", mod._GENERIC_UPSTREAM_ERROR),
        ("[1, 2]", mod._GENERIC_UPSTREAM_ERROR),
        (RuntimeError("{'code': 'x'}"), mod._GENERIC_UPSTREAM_ERROR),
        (HTTPException(status_code=401, detail={"detail": "from http"}), "from http"),
        (HTTPException(status_code=401, detail="plain http"), "plain http"),
    ],
)
def test_human_error_never_returns_a_repr(value, expected):
    result = mod._human_error(value)
    assert result == expected
    assert not result.startswith(("{", "["))


def test_endpoint_auth_dict_detail_is_human_prose(client, monkeypatch):
    async def bad_chain(symbol, instrument_key, expiry, *, force, sem):
        raise HTTPException(
            status_code=401,
            detail={
                "code": "upstox_credential_missing",
                "detail": "Upstox analytics token is not configured.",
            },
        )

    monkeypatch.setattr(mod, "_get_chain", bad_chain)
    mod._SNAPSHOT_CACHE.clear()
    body = client.get("/api/options/screener").json()

    assert body["status"] == "ok"
    assert body["errors"][0]["stage"] == "auth"
    error = body["errors"][0]["error"]
    assert error == "Upstox analytics token is not configured."
    assert not error.startswith(("{", "["))
    assert "{'code'" not in error
    assert all("UPSTOX_ANALYTICS_TOKEN" not in w for w in body["warnings"])


def test_endpoint_symbol_fetch_error_is_generic_prose(client, monkeypatch):
    async def boom(symbol, instrument_key, *, force, sem):
        if symbol == "WEAKCO":
            raise RuntimeError("{'code': 'upstream_bad', 'detail': 'secret'}")
        return MOMENTUM[symbol]

    monkeypatch.setattr(mod, "_get_momentum", boom)
    mod._SNAPSHOT_CACHE.clear()
    body = client.get("/api/options/screener").json()

    fetch_errors = [e for e in body["errors"] if e["stage"] == "fetch"]
    assert fetch_errors
    for entry in fetch_errors:
        assert entry["error"] == mod._GENERIC_UPSTREAM_ERROR
        assert not entry["error"].startswith(("{", "["))
        assert "RuntimeError" not in entry["error"]
        assert "secret" not in entry["error"]


def test_endpoint_instruments_error_is_human_prose(client, monkeypatch):
    def missing():
        raise FileNotFoundError("{'code': 'missing_instruments'}")

    monkeypatch.setattr(mod, "load_contracts", missing)
    body = client.get("/api/options/screener").json()
    assert body["errors"][0]["error"] == "F&O instrument file unavailable"


# --- PUT side ---------------------------------------------------------------

PUT_CHAIN = {
    "spot": 100.0,
    "calls": [
        {"strike": 105.0, "ltp": 1.0, "bid": 0.98, "ask": 1.02,
         "oi": 200_000.0, "prev_oi": 150_000.0, "volume": 50_000.0,
         "delta": 0.3, "gamma": 0.02, "theta": -0.03, "vega": 0.03,
         "iv": 45.0, "pop": 10.0},
    ],
    "puts": [
        {"strike": 95.0, "ltp": 2.0, "bid": 1.98, "ask": 2.02,
         "oi": 400_000.0, "prev_oi": 300_000.0, "volume": 60_000.0,
         "delta": -0.35, "gamma": 0.03, "theta": -0.04, "vega": 0.03,
         "iv": 24.0, "pop": 28.0},
        {"strike": 90.0, "ltp": 0.8, "bid": 0.79, "ask": 0.81,
         "oi": 100_000.0, "prev_oi": 90_000.0, "volume": 20_000.0,
         "delta": -0.15, "gamma": 0.02, "theta": -0.02, "vega": 0.02,
         "iv": 30.0, "pop": 15.0},
        # ITM put: excluded from candidates but still counted in chain metrics.
        {"strike": 105.0, "ltp": 5.0, "bid": 4.98, "ask": 5.02,
         "oi": 300_000.0, "prev_oi": 290_000.0, "volume": 40_000.0,
         "delta": -0.6, "gamma": 0.01, "theta": -0.05, "vega": 0.02,
         "iv": 20.0, "pop": 40.0},
    ],
}

CHAINS_WITH_PUTS = copy.deepcopy(CHAINS)
CHAINS_WITH_PUTS["IRFC"]["puts"] = [
    {"strike": 80.0, "ltp": 1.2, "bid": 1.19, "ask": 1.21,
     "oi": 900_000.0, "prev_oi": 800_000.0, "volume": 30_000.0,
     "delta": -0.3, "gamma": 0.04, "theta": -0.05, "vega": 0.04,
     "iv": 28.0, "pop": 30.0},
    {"strike": 75.0, "ltp": 0.3, "bid": 0.29, "ask": 0.31,
     "oi": 200_000.0, "prev_oi": 100_000.0, "volume": 15_000.0,
     "delta": -0.1, "gamma": 0.02, "theta": -0.02, "vega": 0.02,
     "iv": 32.0, "pop": 12.0},
]
CHAINS_WITH_PUTS["WEAKCO"]["puts"] = [
    {"strike": 95.0, "ltp": 2.0, "bid": 1.98, "ask": 2.02,
     "oi": 400_000.0, "prev_oi": 300_000.0, "volume": 25_000.0,
     "delta": -0.35, "gamma": 0.03, "theta": -0.04, "vega": 0.03,
     "iv": 24.0, "pop": 28.0},
]


@pytest.fixture()
def put_client(client, monkeypatch):
    async def chain_with_puts(symbol, instrument_key, expiry, *, force, sem):
        return CHAINS_WITH_PUTS[symbol]

    monkeypatch.setattr(mod, "_get_chain", chain_with_puts)
    mod._SNAPSHOT_CACHE.clear()
    return client


@pytest.fixture()
def put_default_client(put_client, monkeypatch):
    # put_momentum needs vol_ratio >= 1; WEAKCO is already d1/d5 negative.
    async def momentum_with_volume(symbol, instrument_key, *, force, sem):
        base = MOMENTUM[symbol]
        return {**base, "vol_ratio": 1.2} if symbol == "WEAKCO" else base

    monkeypatch.setattr(mod, "_get_momentum", momentum_with_volume)
    mod._SNAPSHOT_CACHE.clear()
    return put_client


def test_parse_chain_parses_put_leg_with_prev_oi_and_greeks():
    payload = {
        "underlying_spot_price": 100.0,
        "data": [{
            "strike_price": 95.0,
            "call_options": {
                "market_data": {"ltp": 1.0, "oi": 200_000, "prev_oi": 150_000},
                "option_greeks": {"delta": 0.3},
            },
            "put_options": {
                "market_data": {"ltp": 2.0, "bid_price": 1.98, "ask_price": 2.02,
                                "oi": 400_000, "prev_oi": 300_000, "volume": 60_000},
                "option_greeks": {"delta": -0.35, "gamma": 0.03, "theta": -0.04,
                                  "vega": 0.03, "iv": 24.0, "pop": 28.0},
            },
        }],
    }
    chain = mod.parse_chain(payload)
    assert chain["spot"] == 100.0
    put = chain["puts"][0]
    assert put["strike"] == 95.0
    assert put["ltp"] == 2.0
    assert put["bid"] == 1.98
    assert put["ask"] == 2.02
    assert put["oi"] == 400_000.0
    assert put["prev_oi"] == 300_000.0
    assert put["volume"] == 60_000.0
    assert put["delta"] == -0.35
    assert put["gamma"] == 0.03
    assert put["theta"] == -0.04
    assert put["vega"] == 0.03
    assert put["iv"] == 24.0
    assert put["pop"] == 28.0
    assert set(put) == set(chain["calls"][0])
    assert chain["calls"][0]["prev_oi"] == 150_000.0


def test_build_candidates_put_rows_otm_breakeven_delta_and_metrics():
    rows = mod.build_candidates("X", MOMENTUM["IRFC"], PUT_CHAIN, 1000)
    calls = [r for r in rows if r["side"] == "call"]
    puts = [r for r in rows if r["side"] == "put"]
    assert len(calls) == 1
    assert len(puts) == 2          # 95 PE and 90 PE; 105 PE is ITM

    put = puts[0]
    assert put["strike"] == 95.0
    assert put["contract"].endswith(" PE")
    assert put["call"] == put["contract"]
    assert put["otm_pct"] == pytest.approx(5.0)
    assert put["breakeven"] == pytest.approx(93.0)   # strike - premium
    assert put["delta"] == pytest.approx(-0.35)      # signed on the wire
    assert put["move_2pct_est"] > 0                  # abs(delta), not signed

    for row in rows:
        assert row["pcr"] == pytest.approx(4.0)
        assert row["ce_oi"] == 200_000
        assert row["pe_oi"] == 800_000
        assert row["pe_oi_doi"] == 120_000
        assert row["ce_oi_doi"] == 50_000
        assert row["pe_vol_share"] == pytest.approx(0.7059, abs=0.0001)
        # 105 is the payout-minimising strike: the 105 CE/PE both expire
        # worthless there, and the lower puts are OTM too.
        assert row["max_pain"] == pytest.approx(105.0)
        assert row["put_wall"] == pytest.approx(95.0)
        assert row["call_wall"] == pytest.approx(105.0)


def test_build_candidates_put_otm_bounds_exclude_outside_2_to_10():
    chain = {"spot": 100.0, "puts": [
        {"strike": 98.0, "ltp": 1.0, "bid": 0.99, "ask": 1.01,
         "oi": 60_000.0, "prev_oi": 40_000.0, "volume": 15_000.0,
         "delta": -0.25, "gamma": 0.02, "theta": -0.02, "vega": 0.02,
         "iv": 30.0, "pop": 20.0},
        {"strike": 99.0, "ltp": 0.5, "bid": 0.49, "ask": 0.51,
         "oi": 60_000.0, "prev_oi": 40_000.0, "volume": 15_000.0,
         "delta": -0.12, "gamma": 0.01, "theta": -0.01, "vega": 0.01,
         "iv": 30.0, "pop": 20.0},
        {"strike": 90.0, "ltp": 2.0, "bid": 1.99, "ask": 2.01,
         "oi": 60_000.0, "prev_oi": 40_000.0, "volume": 15_000.0,
         "delta": -0.45, "gamma": 0.03, "theta": -0.03, "vega": 0.03,
         "iv": 30.0, "pop": 20.0},
        {"strike": 85.0, "ltp": 3.0, "bid": 2.99, "ask": 3.01,
         "oi": 60_000.0, "prev_oi": 40_000.0, "volume": 15_000.0,
         "delta": -0.65, "gamma": 0.02, "theta": -0.04, "vega": 0.02,
         "iv": 30.0, "pop": 20.0},
    ]}
    puts = [r for r in mod.build_candidates("X", MOMENTUM["IRFC"], chain, 1000)
            if r["side"] == "put"]
    otms = sorted(round(r["otm_pct"], 2) for r in puts)
    # 2.0% and 10.0% OTM sit on the boundary and are kept; 1.0% and 15.0% are excluded.
    assert otms == [2.0, 10.0]
    assert [r["strike"] for r in puts] == [98.0, 90.0]


def test_apply_preset_put_momentum_filters_and_sorts():
    rows = [
        internal_row(symbol="SLOWER", side="put", d1=-1.0, d5=-3.0,
                     vol_ratio=1.2, move_2pct_est=40.0),
        internal_row(symbol="FASTER", side="put", d1=-1.0, d5=-3.0,
                     vol_ratio=1.2, move_2pct_est=95.0),
        internal_row(symbol="UP", side="put", d1=1.0, d5=-3.0, vol_ratio=1.2),
        internal_row(symbol="SHALLOW", side="put", d1=-1.0, d5=1.0,
                     vol_ratio=1.2),
        internal_row(symbol="QUIET", side="put", d1=-1.0, d5=-3.0,
                     vol_ratio=0.9),
    ]
    assert [r["symbol"] for r in mod.apply_preset(rows, "put_momentum", side="put")] == [
        "FASTER", "SLOWER",
    ]


def test_apply_preset_put_breakdown_filters_and_sorts_d5_asc():
    rows = [
        internal_row(symbol="CRASH", side="put", above20=-8.0, setup="WEAK", d5=-6.0),
        internal_row(symbol="MILD", side="put", above20=-8.0, setup="WEAK", d5=-3.0),
        internal_row(symbol="ABOVE", side="put", above20=2.0, setup="WEAK", d5=-6.0),
        internal_row(symbol="WATCH", side="put", above20=-8.0, setup="WATCH", d5=-6.0),
        internal_row(symbol="SHORT", side="put", above20=-8.0, setup="WEAK", d5=-1.0),
    ]
    assert [r["symbol"] for r in mod.apply_preset(rows, "put_breakdown", side="put")] == [
        "CRASH", "MILD",
    ]


def test_apply_preset_put_value_filters_and_sorts_iv_asc():
    rows = [
        internal_row(symbol="CHEAP", side="put", iv=18.0),
        internal_row(symbol="MID", side="put", iv=30.0),
        internal_row(symbol="PRICEY", side="put", iv=45.0),
    ]
    assert [r["symbol"] for r in mod.apply_preset(rows, "put_value", side="put")] == [
        "CHEAP", "MID",
    ]


def test_apply_preset_put_high_pop_filters_and_sorts_pop_desc():
    rows = [
        internal_row(symbol="LOW", side="put", pop=20.0),
        internal_row(symbol="MID", side="put", pop=30.0),
        internal_row(symbol="HIGH", side="put", pop=40.0),
    ]
    assert [r["symbol"] for r in mod.apply_preset(rows, "put_high_pop", side="put")] == [
        "HIGH", "MID",
    ]


def test_apply_preset_rejects_side_preset_mismatch():
    with pytest.raises(HTTPException) as call_on_put:
        mod.apply_preset([internal_row()], "cheap_momentum", side="put")
    assert call_on_put.value.status_code == 400

    with pytest.raises(HTTPException) as put_on_call:
        mod.apply_preset([internal_row(side="put")], "put_momentum", side="call")
    assert put_on_call.value.status_code == 400


def test_endpoint_default_side_is_call(client):
    body = client.get("/api/options/screener").json()
    assert body["side"] == "call"
    assert body["rows"]
    assert {r["side"] for r in body["rows"]} == {"call"}
    assert all(r["call"].endswith(" CE") for r in body["rows"])


def test_endpoint_side_call_returns_only_calls(put_client):
    body = put_client.get("/api/options/screener?side=call").json()
    assert body["side"] == "call"
    assert body["rows"]
    assert {r["side"] for r in body["rows"]} == {"call"}
    assert all(r["call"].endswith(" CE") for r in body["rows"])


def test_endpoint_side_put_returns_only_puts(put_client):
    body = put_client.get(
        "/api/options/screener?side=put&preset=put_high_pop"
    ).json()
    assert body["side"] == "put"
    assert body["rows"]
    assert {r["side"] for r in body["rows"]} == {"put"}
    assert all(r["contract"].endswith(" PE") for r in body["rows"])
    assert all(r["call"] == r["contract"] for r in body["rows"])
    assert all(r["delta"] < 0 for r in body["rows"])


def test_endpoint_rejects_invalid_side(client):
    resp = client.get("/api/options/screener?side=banana")
    assert resp.status_code == 400
    assert "Side must be" in resp.json()["detail"]


def test_endpoint_rejects_side_preset_mismatch(client, put_client):
    wrong_put = client.get("/api/options/screener?side=put&preset=cheap_momentum")
    assert wrong_put.status_code == 400
    assert "preset" in wrong_put.json()["detail"]

    wrong_call = put_client.get("/api/options/screener?preset=put_momentum")
    assert wrong_call.status_code == 400
    assert "preset" in wrong_call.json()["detail"]


def test_empty_response_includes_side(client, monkeypatch):
    def missing():
        raise FileNotFoundError("nse_instruments.json")

    monkeypatch.setattr(mod, "load_contracts", missing)
    body = client.get("/api/options/screener?side=put").json()
    assert body["side"] == "put"
    assert body["rows"] == []


def test_endpoint_side_put_without_preset_defaults_to_put_momentum(put_default_client):
    body = put_default_client.get("/api/options/screener?side=put").json()
    assert body["side"] == "put"
    assert body["preset"] == "put_momentum"
    assert body["rows"]
    assert {r["side"] for r in body["rows"]} == {"put"}
    assert all(r["contract"].endswith(" PE") for r in body["rows"])


def test_endpoint_side_call_without_preset_defaults_to_cheap_momentum(client):
    body = client.get("/api/options/screener?side=call").json()
    assert body["side"] == "call"
    assert body["preset"] == "cheap_momentum"
    assert body["rows"]
    assert {r["side"] for r in body["rows"]} == {"call"}


def test_endpoint_put_with_explicit_call_preset_is_rejected(put_client):
    resp = put_client.get("/api/options/screener?side=put&preset=cheap_momentum")
    assert resp.status_code == 400
    detail = resp.json()["detail"]
    assert "cheap_momentum" in detail
    assert "put" in detail


def test_screener_preset_description_advertises_call_and_put_presets(client):
    spec = client.app.openapi()
    params = spec["paths"]["/api/options/screener"]["get"]["parameters"]
    description = next(p["description"] for p in params if p["name"] == "preset")
    assert description.split("|") == [
        "cheap_momentum", "max_torque", "balanced", "high_pop", "breakout",
        "put_momentum", "put_breakdown", "put_value", "put_high_pop",
    ]
