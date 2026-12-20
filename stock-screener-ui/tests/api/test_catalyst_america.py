"""Offline contract tests for the America market of ``/api/catalysts/today``.

Mirrors ``test_catalyst_radar.py``: every external boundary is patched (market
snapshot, cached index quotes, news collection), so no TradingView, Upstox or
network call can happen. These tests pin the ``america`` contract (aliases,
SPX/NDX/VIX payload, ``us`` snapshot universe, SPX-relative strength) and the
India regression.
"""

from __future__ import annotations

import pytest

import importlib

from api.catalyst_radar import service
from api.catalyst_radar.contract import CatalystToday, IndexQuote, MarketIndices
from api.catalyst_radar.router import CATALYSTS_TODAY_PATH

# The package __init__ re-exports the APIRouter object as ``router``, shadowing
# the submodule attribute; import_module returns the module itself.
catalyst_router = importlib.import_module("api.catalyst_radar.router")

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _clear_caches():
    service._reset_cache()
    yield
    service._reset_cache()


def _america_rows() -> list[dict]:
    return [
        {
            "symbol": "AAPL",
            "name": "Apple Inc.",
            "sector": "Technology",
            "close": 230.0,
            "change": 2.5,
            "relative_volume": 1.8,
            "pos_52w": 70.0,
            "market_cap_cr": 3_000_000,
        },
        {
            "symbol": "MSFT",
            "name": "Microsoft Corporation",
            "sector": "Technology",
            "close": 420.0,
            "change": 1.5,
            "relative_volume": 1.6,
            "pos_52w": 65.0,
            "market_cap_cr": 2_800_000,
        },
    ]


def _india_rows() -> list[dict]:
    return [
        {
            "symbol": "MARUTI",
            "name": "Maruti Suzuki",
            "sector": "Consumer Durables",
            "close": 15000.0,
            "change": 1.2,
            "relative_volume": 2.0,
            "pos_52w": 50.0,
            "market_cap_cr": 1_000_000,
        },
        {
            "symbol": "TCS",
            "name": "Tata Consultancy Services Limited",
            "sector": "Technology Services",
            "close": 3288.0,
            "change": 1.2,
            "relative_volume": 1.7,
            "pos_52w": 55.0,
            "market_cap_cr": 1_200_000,
        },
    ]


def _patch_sources(monkeypatch, *, rows, index_values, captured_universes):
    def snapshot(*args, **kwargs):
        universe = None
        if args:
            universe = args[0]
        else:
            universe = kwargs.get("universe") or kwargs.get("market")
        captured_universes.append(universe)
        return {"rows": rows}

    def cached_index_quotes(*_args, **_kwargs):
        return dict(index_values), True

    async def collect_news(*_args, **_kwargs):
        return {}, False

    monkeypatch.setattr(service, "build_snapshot", snapshot)
    monkeypatch.setattr(service, "_cached_index_quotes", cached_index_quotes)
    monkeypatch.setattr(service, "_collect_news", collect_news)
    # Defensive: if assembly ever reads _index_quotes directly, stay offline.
    monkeypatch.setattr(
        service,
        "_fetch_news_query",
        lambda _query: [],
        raising=False,
    )


def _america_index_values():
    return {
        "spx": IndexQuote(last=6000.0, change_pct=0.5),
        "ndx": IndexQuote(last=21000.0, change_pct=-0.2),
        "vix": 15.2,
    }


def _india_index_values():
    return {
        "nifty": IndexQuote(last=25304.2, change_pct=0.3),
        "sensex": IndexQuote(last=82300.0, change_pct=0.4),
        "vix": 16.31,
    }


def _field(obj, name):
    if obj is None:
        return None
    if isinstance(obj, dict):
        return obj.get(name)
    return getattr(obj, name, None)


def _market_id_of(payload):
    direct = _field(payload, "market_id")
    if direct:
        return direct
    market = _field(payload, "market")
    return _field(market, "market_id") or _field(market, "id")


def _indices_of(payload):
    market = _field(payload, "market")
    return _field(market, "indices")


def _index_ids(payload):
    indices = _indices_of(payload)
    if indices is None:
        return None
    if isinstance(indices, dict):
        return list(indices.keys())
    return [_field(entry, "id") for entry in indices]


def _index_labels(payload):
    indices = _indices_of(payload)
    if indices is None:
        return None
    if isinstance(indices, dict):
        return [_field(entry, "label") for entry in indices.values()]
    return [_field(entry, "label") for entry in indices]


def _vix_of(payload):
    market = _field(payload, "market")
    return _field(market, "vix")


@pytest.mark.asyncio
async def test_america_payload_identity_indices_vix_and_spx_relative_strength(
    monkeypatch,
):
    captured: list = []
    _patch_sources(
        monkeypatch,
        rows=_america_rows(),
        index_values=_america_index_values(),
        captured_universes=captured,
    )

    payload = await service.build_catalysts("america")

    assert _market_id_of(payload) == "america"
    assert _index_ids(payload) == ["spx", "ndx"]
    assert _index_labels(payload) == ["S&P 500", "NASDAQ 100"]
    assert _vix_of(payload) == pytest.approx(15.2)
    # Sector rows average (2.5 + 1.5) / 2 = 2.0; SPX change is 0.5.
    assert payload.sector.change_pct == pytest.approx(2.0)
    assert payload.sector.relative_strength_pct == pytest.approx(1.5)


@pytest.mark.asyncio
async def test_america_snapshot_is_built_with_us_universe(monkeypatch):
    captured: list = []
    _patch_sources(
        monkeypatch,
        rows=_america_rows(),
        index_values=_america_index_values(),
        captured_universes=captured,
    )

    await service.build_catalysts("america")

    assert captured == ["us"]


@pytest.mark.asyncio
async def test_india_regression_payload_identity_indices_vix_and_rs(monkeypatch):
    captured: list = []
    _patch_sources(
        monkeypatch,
        rows=_india_rows(),
        index_values=_india_index_values(),
        captured_universes=captured,
    )

    payload = await service.build_catalysts("india")

    assert _market_id_of(payload) == "india"
    assert _index_ids(payload) == ["nifty", "sensex"]
    assert _vix_of(payload) == pytest.approx(16.31)
    # Sector rows average 1.2; NIFTY change is 0.3.
    assert payload.sector.change_pct == pytest.approx(1.2)
    assert payload.sector.relative_strength_pct == pytest.approx(0.9)
    assert len(captured) == 1


def test_http_payload_carries_index_provenance(auth_client, monkeypatch):
    captured: list = []
    _patch_sources(
        monkeypatch,
        rows=_america_rows(),
        index_values=_america_index_values(),
        captured_universes=captured,
    )
    row_meta = {
        "source": service.INDEX_SOURCE_UPSTOX,
        "as_of": "2026-12-20T14:45:00+05:30",
        "delayed": True,
    }

    def cached_with_meta(*_args, **_kwargs):
        return (
            {
                **_america_index_values(),
                service.INDEX_META_KEY: {
                    "source": service.INDEX_SOURCE_MIXED,
                    "as_of": "2026-12-20T14:45:00+05:30",
                    "delayed": True,
                    "rows": {
                        "spx": dict(row_meta),
                        "ndx": dict(row_meta),
                        "vix": {
                            "source": service.INDEX_SOURCE_YAHOO,
                            "as_of": "2026-12-20T02:30:00+05:30",
                            "delayed": True,
                        },
                    },
                },
            },
            True,
        )

    monkeypatch.setattr(service, "_cached_index_quotes", cached_with_meta)

    response = auth_client.get(CATALYSTS_TODAY_PATH, params={"market": "america"})

    assert response.status_code == 200, response.text
    market = response.json()["market"]
    assert market["source"] == "mixed"
    assert market["as_of"] == "2026-12-20T14:45:00+05:30"
    assert market["delayed"] is True
    by_id = {entry["id"]: entry for entry in market["indices"]}
    assert by_id["spx"]["source"] == "upstox_global"
    assert by_id["spx"]["as_of"] == "2026-12-20T14:45:00+05:30"
    assert by_id["spx"]["delayed"] is True
    assert by_id["ndx"]["source"] == "upstox_global"
    # VIX is a bare float in the contract; its provenance is on the strip.
    assert market["vix"] == pytest.approx(15.2)


def _minimal_today(market_id: str) -> CatalystToday:
    is_us = market_id == "america"
    if is_us:
        indices = [
            {"id": "spx", "label": "S&P 500", "last": 6000.0, "change_pct": 0.5},
            {"id": "ndx", "label": "NASDAQ 100", "last": 21000.0, "change_pct": -0.2},
        ]
        quotes = {
            "spx": IndexQuote(last=6000.0, change_pct=0.5),
            "ndx": IndexQuote(last=21000.0, change_pct=-0.2),
        }
    else:
        indices = [
            {"id": "nifty", "label": "NIFTY", "last": 25304.2, "change_pct": 0.3},
            {"id": "sensex", "label": "SENSEX", "last": 82300.0, "change_pct": 0.4},
        ]
        quotes = {
            "nifty": IndexQuote(last=25304.2, change_pct=0.3),
            "sensex": IndexQuote(last=82300.0, change_pct=0.4),
        }
    vix = 15.2 if is_us else 16.31

    market_fields = getattr(MarketIndices, "model_fields", {})
    market_kwargs: dict = {}
    if "indices" in market_fields:
        market_kwargs["indices"] = indices
    if "vix" in market_fields:
        market_kwargs["vix"] = vix
    for key, quote in quotes.items():
        if key in market_fields:
            market_kwargs[key] = quote
    try:
        market_value = MarketIndices(**market_kwargs)
    except Exception:
        market_value = MarketIndices(
            **({"vix": vix} if "vix" in market_fields else {})
        )

    today_fields = getattr(CatalystToday, "model_fields", {})
    today_kwargs: dict = {"as_of": "2026-12-10T10:00:00+05:30"}
    if "market_id" in today_fields:
        today_kwargs["market_id"] = market_id
    if "market" in today_fields:
        today_kwargs["market"] = market_value
    return CatalystToday(**today_kwargs)


def _patch_router_build(monkeypatch, captured_markets):
    async def fake_build(market="india", sector="all", *_args, **_kwargs):
        captured_markets.append(market)
        normalized = "america" if market in ("america", "usa", "us") else market
        return _minimal_today(normalized)

    monkeypatch.setattr(catalyst_router, "build_catalysts", fake_build)


def test_router_accepts_america_and_normalizes_usa_us_aliases(
    auth_client, monkeypatch
):
    captured: list = []
    _patch_router_build(monkeypatch, captured)

    for raw in ("america", "usa", "us", "AMERICA", "Usa"):
        captured.clear()
        response = auth_client.get(
            CATALYSTS_TODAY_PATH, params={"market": raw}
        )
        assert response.status_code == 200, response.text
        assert captured == ["america"]
        assert _market_id_of(response.json()) == "america"


def test_router_bogus_market_is_400_and_never_builds(auth_client, monkeypatch):
    captured: list = []
    _patch_router_build(monkeypatch, captured)

    response = auth_client.get(
        CATALYSTS_TODAY_PATH, params={"market": "mars"}
    )

    assert response.status_code == 400
    assert "mars" in response.text
    assert captured == []
