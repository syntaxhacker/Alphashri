"""In-memory orchestration tests for the abnormal-radar Tier 0/1/2 service."""

from __future__ import annotations

import json
import re
import threading
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

import pytest
from sqlalchemy.orm import sessionmaker

import config
from api.abnormal_radar import providers, scheduler, service
from api.abnormal_radar.quotes import AbnormalQuoteError, AbnormalQuoteFetchError
from api.abnormal_radar.service import AbnormalRadarUpstreamError
from api.notifier.catalog import catalog_by_id

pytestmark = pytest.mark.unit

FIXTURE_PATH = Path(__file__).parent / "fixtures" / "cupid_2026_12_30.json"
NOW = datetime(2026, 12, 30, 13, 51, 42, 707000, tzinfo=config.IST)
CUPID_KEY = "NSE_EQ|INE509F01029"
RELIANCE_KEY = "NSE_EQ|INE002A01018"
EXPECTED_TIER1_TAGS = ["circuit_lock", "queue_imbalance", "vwap_dislocation"]
EXPECTED_ALL_TAGS = [
    "bearish_oi_flow",
    "call_write_wall",
    "circuit_lock",
    "circuit_step_sequence",
    "fno_debut",
    "put_one_sided",
    "queue_imbalance",
    "vwap_dislocation",
]


@pytest.fixture
def cupid_fixture() -> dict[str, Any]:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


@pytest.fixture
def healthy_quote() -> dict[str, Any]:
    return {
        "instrument_key": RELIANCE_KEY,
        "symbol": "RELIANCE",
        "ltp": 1400.0,
        "prev_close": 1395.0,
        "open": 1396.0,
        "high": 1405.0,
        "low": 1392.0,
        "close": 1400.0,
        "volume": 4000000,
        "vwap": 1398.5,
        "net_change": 5.0,
        "change_pct": 0.36,
        "lower_circuit_limit": 1255.5,
        "upper_circuit_limit": 1534.5,
        "circuit_status": "none",
        "total_buy_quantity": 120000.0,
        "total_sell_quantity": 115000.0,
        "best_bid_qty": 1200,
        "best_ask_qty": 1150,
        "buy_levels": [{"price": 1399.9, "quantity": 1200, "orders": 12}] + [
            {"price": 0.0, "quantity": 0, "orders": 0} for _ in range(4)
        ],
        "sell_levels": [{"price": 1400.1, "quantity": 1150, "orders": 11}] + [
            {"price": 0.0, "quantity": 0, "orders": 0} for _ in range(4)
        ],
        "oi": 0.0,
        "previous_oi": 0.0,
        "as_of": NOW.isoformat(),
        "source": "upstox_v3_quotes",
        "latency_seconds": 1.2,
        "delayed": False,
    }


@pytest.fixture
def market_open(monkeypatch):
    monkeypatch.setattr(service.trading_utils, "is_market_open", lambda dt=None: True)


@pytest.fixture
def in_memory_session(monkeypatch, test_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    monkeypatch.setattr("db.database.SessionLocal", factory)
    return factory


def _shortlist(universe: str, now: datetime) -> list[dict]:
    assert universe == "all_equity"
    assert now == NOW
    return [
        {"symbol": "CUPID", "instrument_key": CUPID_KEY, "change_pct": -28.03, "relative_volume": 3.4},
        {"symbol": "RELIANCE", "instrument_key": RELIANCE_KEY, "change_pct": 0.36, "relative_volume": 0.8},
    ]


def _make_deps(
    cupid_fixture: dict[str, Any],
    healthy_quote: dict[str, Any],
    *,
    tier2: bool = False,
) -> dict[str, Callable]:
    quotes = {CUPID_KEY: cupid_fixture["quote"], RELIANCE_KEY: healthy_quote}
    deps: dict[str, Callable] = {
        "shortlist_fn": _shortlist,
        "resolve_fn": lambda symbol: CUPID_KEY if symbol == "CUPID" else RELIANCE_KEY,
        "quotes_fn": lambda keys: {key: quotes[key] for key in keys if key in quotes},
        "candles_fn": (lambda symbol, **kw: cupid_fixture["candles_1m"] if symbol == "CUPID" else None)
        if tier2 else (lambda **kw: None),
        "chain_fn": (lambda symbol, **kw: {
            "chain_rows": cupid_fixture["chain_rows"],
            "chain_expiry": cupid_fixture["chain_expiry"],
            "source": "upstox_v3_options",
            "as_of": NOW.isoformat(),
            "delayed": False,
        } if symbol == "CUPID" else None) if tier2 else (lambda **kw: None),
        "positioning_fn": (lambda symbol, **kw: cupid_fixture["positioning"] if symbol == "CUPID" else None)
        if tier2 else (lambda **kw: None),
        "futures_fn": (lambda symbol, **kw: cupid_fixture["futures"] if symbol == "CUPID" else None)
        if tier2 else (lambda **kw: None),
        "benchmark_fn": lambda **kw: cupid_fixture["benchmark_change_pct"] if tier2 else None,
        "news_fn": (lambda symbol, **kw: [
            {
                "title": "CUPID sharp move draws exchange attention",
                "published_at": NOW.isoformat(),
                "source": "news_api",
            }
        ] if symbol == "CUPID" else []) if tier2 else (lambda **kw: []),
        "linked_fn": (lambda symbol, **kw: [
            {"symbol": "CUPID", "linked_symbol": "PEER", "relation": "sector_peer"}
        ] if symbol == "CUPID" else []) if tier2 else (lambda **kw: []),
        "levels_fn": (lambda symbol, **kw: {
            "support": [273.0], "resistance": [349.05], "source": "levels_api",
            "as_of": NOW.isoformat(), "delayed": False,
        } if symbol == "CUPID" else None) if tier2 else (lambda **kw: None),
        "persist_fn": lambda payload, **kw: {"quotes": len(payload["quotes"]), "events": 0, "errors": []},
        "emit_fn": lambda candidates, **kw: {"emitted": 0, "errors": []},
    }
    return deps


def _assert_no_trade_language(payload: Any) -> None:
    serialized = json.dumps(payload, ensure_ascii=False)
    assert "shorts" not in serialized.lower()
    assert not re.search(r"\b(BUY|SELL)\b", serialized)


def test_scan_abnormal_cupid_fixture_and_healthy_control(cupid_fixture, healthy_quote, market_open):
    result = service.scan_abnormal(now=NOW, deps=_make_deps(cupid_fixture, healthy_quote))
    assert result["status"] == "ok"
    assert result["as_of"] == NOW.isoformat()
    assert result["session_date"] == "2026-12-30"
    assert result["market_state"] == "open"
    assert result["source"] == "upstox_v3_quotes"
    assert result["latency_seconds"] == 1.2
    assert result["delayed"] is False
    assert result["count"] == 2
    assert [item["symbol"] for item in result["items"]] == ["CUPID", "RELIANCE"]

    cupid, reliance = result["items"]
    assert cupid["score"] == 100
    assert cupid["severity"] == "critical"
    assert cupid["state"] == "active"
    assert cupid["tags"] == EXPECTED_TIER1_TAGS
    assert cupid["instrument_key"] == CUPID_KEY
    assert cupid["ltp"] == 273.0
    assert cupid["change_pct"] == -28.03
    assert cupid["circuit_status"] == "lower"
    assert cupid["buy_share_ratio"] == 0.0
    assert cupid["source"] == cupid_fixture["quote"]["source"]
    assert cupid["as_of"] == cupid_fixture["quote"]["as_of"]
    assert cupid["delayed"] is False
    assert cupid["caveats"]
    assert "cash_book_only" in " ".join(cupid["caveats"])
    assert "avg_minute_volume_unavailable" in " ".join(cupid["caveats"])

    assert reliance["score"] == 0
    assert reliance["severity"] == "info"
    assert reliance["state"] == "clear"
    assert reliance["tags"] == []
    assert reliance["caveats"] == []
    assert reliance["evidence"]["candidates"] == []
    _assert_no_trade_language(result)


def test_scan_abnormal_tier2_evidence_adds_all_eight_rules(cupid_fixture, healthy_quote, market_open):
    result = service.scan_abnormal(
        now=NOW, deps=_make_deps(cupid_fixture, healthy_quote, tier2=True)
    )
    cupid, reliance = result["items"]
    assert cupid["score"] == 100
    assert cupid["severity"] == "critical"
    assert cupid["tags"] == EXPECTED_ALL_TAGS
    assert cupid["evidence"]["avg_minute_volume"] > 0
    assert cupid["evidence"]["market_context"]["idiosyncratic_shock"] is True
    assert cupid["evidence"]["chain_expiry"] == cupid_fixture["chain_expiry"]
    assert all(entry["available"] for entry in cupid["evidence"]["tier2"].values())
    assert any("market_context:" in caveat for caveat in cupid["caveats"])
    assert reliance["tags"] == []
    _assert_no_trade_language(result)


def test_scan_abnormal_filters_sorts_and_handles_empty_shortlist(cupid_fixture, healthy_quote, market_open):
    deps = _make_deps(cupid_fixture, healthy_quote)
    critical = service.scan_abnormal(severity="critical", now=NOW, deps=deps)
    assert [item["symbol"] for item in critical["items"]] == ["CUPID"]
    clear = service.scan_abnormal(state="clear", now=NOW, deps=deps)
    assert [item["symbol"] for item in clear["items"]] == ["RELIANCE"]
    assert clear["items"][0]["score"] == 0
    assert service.scan_abnormal(severity="high", now=NOW, deps=deps)["items"] == []

    empty_deps = {**deps, "shortlist_fn": lambda universe, now: []}
    empty = service.scan_abnormal(now=NOW, deps=empty_deps)
    assert empty["count"] == 0
    assert empty["items"] == []

    equal_deps = {
        **deps,
        "shortlist_fn": lambda universe, now: [
            {"symbol": "ZZZZ", "instrument_key": "NSE_EQ|ZZZZ", "change_pct": 0.1, "relative_volume": 0.4},
            {"symbol": "AAAA", "instrument_key": "NSE_EQ|AAAA", "change_pct": 0.1, "relative_volume": 0.4},
        ],
        "quotes_fn": lambda keys: {
            key: {**healthy_quote, "instrument_key": key, "symbol": key.split("|")[-1]}
            for key in keys
        },
    }
    tied = service.scan_abnormal(now=NOW, deps=equal_deps)
    assert [item["symbol"] for item in tied["items"]] == ["AAAA", "ZZZZ"]


def test_scan_abnormal_raises_typed_error_on_upstream_failure(cupid_fixture, healthy_quote, market_open):
    deps = _make_deps(cupid_fixture, healthy_quote)

    def broken_quotes(keys):
        raise AbnormalQuoteFetchError("Upstox V3 quotes returned HTTP 503", status_code=503)

    with pytest.raises(AbnormalRadarUpstreamError) as exc:
        service.scan_abnormal(now=NOW, deps={**deps, "quotes_fn": broken_quotes})
    assert isinstance(exc.value, AbnormalQuoteError)
    assert "503" in str(exc.value)

    def broken_shortlist(universe, now):
        raise RuntimeError("TV scan unavailable")

    with pytest.raises(AbnormalRadarUpstreamError, match="Tier 0 shortlist failed"):
        service.scan_abnormal(now=NOW, deps={**deps, "shortlist_fn": broken_shortlist})

    with pytest.raises(AbnormalRadarUpstreamError, match="no snapshots"):
        service.scan_abnormal(
            now=NOW,
            deps={**deps, "quotes_fn": lambda keys: {
                "NSE_EQ|UNRELATED": {
                    **healthy_quote,
                    "instrument_key": "NSE_EQ|UNRELATED",
                    "symbol": "UNRELATED",
                }
            }},
        )


def test_get_events_reads_persisted_rows_via_short_lived_session(in_memory_session):
    from db.models.abnormal_radar import AbnormalEvent

    with in_memory_session() as db:
        db.add(
            AbnormalEvent(
                dedupe_key="abnormal_circuit_lock:NSE_EQ|INE509F01029:2026-12-30:lower",
                symbol="CUPID",
                instrument_key=CUPID_KEY,
                rule_id="circuit_lock",
                severity="critical",
                direction="bearish",
                title="CUPID lower circuit lock",
                score=100.0,
                session_date="2026-12-30",
                occurred_at=NOW,
            )
        )
        db.add(
            AbnormalEvent(
                dedupe_key="abnormal_circuit_lock:NSE_EQ|INE002A01018:2026-12-30:lower",
                symbol="RELIANCE",
                instrument_key=RELIANCE_KEY,
                rule_id="circuit_lock",
                severity="high",
                title="RELIANCE circuit",
                score=45.0,
                session_date="2026-12-30",
                occurred_at=NOW,
            )
        )
        db.commit()

    result = service.get_events(symbol="cupid", severity="critical", limit=10, offset=0)
    assert result["status"] == "ok"
    assert result["count"] == 1
    assert result["items"][0]["symbol"] == "CUPID"
    assert result["items"][0]["dedupe_key"].startswith("abnormal_circuit_lock")

    paged = service.get_events(limit=1, offset=1)
    assert paged["count"] == 1
    assert len(service.get_events(limit=100)["items"]) == 2


def test_get_playbook_assembles_sections_with_honest_unavailable_reasons(
    cupid_fixture, healthy_quote, market_open
):
    deps = _make_deps(cupid_fixture, healthy_quote)
    playbook = service.get_playbook("CUPID", now=NOW, deps=deps)

    assert playbook["status"] == "ok"
    assert playbook["symbol"] == "CUPID"
    assert playbook["as_of"] == NOW.isoformat()
    assert playbook["session_date"] == "2026-12-30"
    assert playbook["source"] == "upstox_v3_quotes"
    assert playbook["delayed"] is False
    assert playbook["quote"]["instrument_key"] == CUPID_KEY
    assert playbook["quote"]["circuit_status"] == "lower"

    assert len(playbook["timeline"]) == 3
    assert all(entry["kind"] == "signal" for entry in playbook["timeline"])
    assert len(playbook["depth"]["buy"]) == 5
    assert len(playbook["depth"]["sell"]) == 5
    assert playbook["depth"]["buy_share_ratio"] == 0.0
    assert playbook["depth"]["source"] == "upstox_v3_quotes"

    assert playbook["derivatives"]["chain_rows"] is None
    assert "unavailable_reason" in playbook["derivatives"]
    assert playbook["catalyst"] == []
    assert playbook["linked_names"] == []
    assert "unavailable_reason" in playbook["levels"]
    reasons = playbook["unavailable_reasons"]
    for section in ("candles", "chain", "positioning", "news", "linked", "levels", "futures"):
        assert section in reasons
        assert reasons[section]

    assessment = playbook["assessment"]
    assert assessment["score"] == 100
    assert assessment["severity"] == "critical"
    assert assessment["tags"] == EXPECTED_TIER1_TAGS
    assert assessment["caveats"]
    assert assessment["source"] == "upstox_v3_quotes"
    _assert_no_trade_language(playbook)


def test_get_playbook_with_tier2_data_fills_all_sections(cupid_fixture, healthy_quote, market_open):
    deps = _make_deps(cupid_fixture, healthy_quote, tier2=True)
    playbook = service.get_playbook("cupid", now=NOW, deps=deps)

    assert playbook["assessment"]["tags"] == EXPECTED_ALL_TAGS
    assert any(entry["kind"] == "candle" for entry in playbook["timeline"])
    assert len(playbook["derivatives"]["chain_rows"]) == len(cupid_fixture["chain_rows"])
    assert playbook["derivatives"]["futures"]["instrument_key"] == cupid_fixture["futures"]["instrument_key"]
    assert playbook["derivatives"]["positioning"] == cupid_fixture["positioning"]
    assert len(playbook["catalyst"]) == 1
    assert playbook["catalyst"][0]["source"] == "news_api"
    assert playbook["linked_names"][0]["linked_symbol"] == "PEER"
    assert playbook["levels"] == {
        "support": [273.0],
        "resistance": [349.05],
        "source": "levels_api",
        "as_of": NOW.isoformat(),
        "delayed": False,
    }
    assert playbook["unavailable_reasons"] == {}
    _assert_no_trade_language(playbook)


def test_run_abnormal_tick_persists_quotes_events_and_dedupes_repeat(
    cupid_fixture, healthy_quote, market_open, in_memory_session
):
    from api.notifier.service import create_event  # noqa: F401 - ensures schema/model loaded
    from db.models.abnormal_radar import AbnormalEvent, AbnormalQuoteSnapshot
    from db.models.notifier import NotifierEvent

    deps = _make_deps(cupid_fixture, healthy_quote)
    deps["persist_fn"] = service.default_persist_fn
    deps["emit_fn"] = service.default_emit_fn

    first = service.run_abnormal_tick(now=NOW, deps=deps)
    assert first["scanned"] == 2
    assert first["flagged"] == 1
    assert first["persisted"] == 3
    assert first["errors"] == []
    assert first["as_of"] == NOW.isoformat()

    with in_memory_session() as db:
        assert db.query(AbnormalQuoteSnapshot).count() == 2
        events = db.query(AbnormalEvent).all()
        assert len(events) == 3
        assert {event.rule_id for event in events} == set(EXPECTED_TIER1_TAGS)
        assert all(event.dedupe_key for event in events)
        assert all(event.session_date == "2026-12-30" for event in events)
        notifier_rows = db.query(NotifierEvent).all()
        assert len(notifier_rows) == 3
        catalog = catalog_by_id()
        assert {row.event_type for row in notifier_rows} == {
            "abnormal_circuit_lock", "abnormal_queue_imbalance", "abnormal_vwap_dislocation",
        }
        assert all(row.event_type in catalog for row in notifier_rows)

    second = service.run_abnormal_tick(now=NOW, deps=deps)
    assert second["scanned"] == 2
    assert second["flagged"] == 1
    assert second["persisted"] == 0
    assert second["errors"] == []

    with in_memory_session() as db:
        assert db.query(AbnormalQuoteSnapshot).count() == 4
        assert db.query(AbnormalEvent).count() == 3
        assert db.query(NotifierEvent).count() == 3


def test_get_playbook_reports_missing_quote_honestly(cupid_fixture, healthy_quote, market_open):
    deps = _make_deps(cupid_fixture, healthy_quote)
    deps["quotes_fn"] = lambda keys: {}
    playbook = service.get_playbook("CUPID", now=NOW, deps=deps)
    assert playbook["quote"] is None
    assert playbook["timeline"] == []
    assert playbook["catalyst"] == []
    assert playbook["linked_names"] == []
    assert playbook["assessment"]["score"] == 0
    assert playbook["assessment"]["tags"] == []
    assert playbook["unavailable_reasons"]["quote"].startswith("quote_unavailable:")
    assert playbook["unavailable_reasons"]["quote"] in playbook["assessment"]["caveats"]


def test_run_abnormal_tick_gates_market_hours_and_single_flight(
    cupid_fixture, healthy_quote, monkeypatch
):
    deps = _make_deps(cupid_fixture, healthy_quote)
    monkeypatch.setattr(service.trading_utils, "is_market_open", lambda dt=None: False)
    closed = service.run_abnormal_tick(now=NOW, deps=deps)
    assert closed == {"scanned": 0, "flagged": 0, "persisted": 0, "errors": [], "as_of": NOW.isoformat()}

    monkeypatch.setattr(service.trading_utils, "is_market_open", lambda dt=None: True)
    assert service._TICK_LOCK.acquire(blocking=False)
    try:
        busy = service.run_abnormal_tick(now=NOW, deps=deps)
        assert busy["scanned"] == 0
        assert busy["errors"] == ["single_flight_busy"]
    finally:
        service._TICK_LOCK.release()


def test_abnormal_radar_task_skips_when_ci_mode_and_market_closed(monkeypatch):
    calls: list[str] = []
    monkeypatch.setattr(scheduler, "run_abnormal_tick", lambda: calls.append("tick") or {})
    stop = threading.Event()

    monkeypatch.setenv("CI_MODE", "1")
    scheduler.abnormal_radar_task(stop)
    assert calls == []

    monkeypatch.delenv("CI_MODE", raising=False)
    monkeypatch.setattr(scheduler, "poll_interval_sec", lambda: 0.0)
    monkeypatch.setattr(scheduler.trading_utils, "is_market_open", lambda dt=None: False)

    class _OneShotStop:
        def __init__(self):
            self.count = 0

        def is_set(self):
            return self.count >= 1

        def wait(self, interval):
            self.count += 1

    scheduler.abnormal_radar_task(_OneShotStop())
    assert calls == []

    monkeypatch.setattr(scheduler.trading_utils, "is_market_open", lambda dt=None: True)
    scheduler.abnormal_radar_task(_OneShotStop())
    assert calls == ["tick"]


def test_default_shortlist_bypasses_relvol_gate_for_extreme_moves(
    cupid_fixture, healthy_quote, market_open, monkeypatch
):
    import api.market_screen.snapshot as snapshot_module

    rows = [
        {"symbol": "CUPID", "instrument_key": CUPID_KEY, "change": -28.03, "relative_volume": 1.72},
        {"symbol": "MODERATE", "instrument_key": "NSE_EQ|MODERATE", "change": -9.0, "relative_volume": 1.0},
        {"symbol": "QUALIFY", "instrument_key": "NSE_EQ|QUALIFY", "change": -10.5, "relative_volume": 3.2},
        {"symbol": "SMALL", "instrument_key": "NSE_EQ|SMALL", "change": -5.0, "relative_volume": 9.0},
    ]
    monkeypatch.setattr(snapshot_module, "build_snapshot", lambda universe: {"rows": rows})

    shortlist = service._default_shortlist_fn("all_equity", NOW)
    assert [row["symbol"] for row in shortlist] == ["CUPID", "QUALIFY"]
    assert shortlist[0]["relative_volume"] == 1.72

    deps = {key: value for key, value in _make_deps(cupid_fixture, healthy_quote).items()
            if key != "shortlist_fn"}
    result = service.scan_abnormal(now=NOW, deps=deps)
    assert [item["symbol"] for item in result["items"]] == ["CUPID"]
    assert result["items"][0]["score"] == 100
    assert result["items"][0]["severity"] == "critical"
    assert result["items"][0]["tags"] == EXPECTED_TIER1_TAGS


def test_resolve_deps_wires_real_providers_and_fails_soft(
    cupid_fixture, healthy_quote, market_open, monkeypatch
):
    resolved = service.resolve_deps()
    for section in service._SECTIONS:
        assert callable(resolved[f"{section}_fn"])
        assert resolved[f"{section}_fn"] is providers.DEFAULT_PROVIDERS[section]

    providers.clear_provider_caches()
    monkeypatch.setattr(providers.requests, "get", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("offline")))
    monkeypatch.setattr(providers, "fetch_quote_snapshots", lambda keys: (_ for _ in ()).throw(RuntimeError("offline")))
    monkeypatch.setattr(providers, "_equity_key", lambda symbol: None)
    monkeypatch.setattr(providers, "_futures_key", lambda symbol: None)
    for section in ("candles", "chain", "positioning", "futures", "benchmark"):
        assert providers.DEFAULT_PROVIDERS[section]("CUPID") is None

    default_keys = {f"{key}_fn" for key in providers.DEFAULT_PROVIDERS}
    deps = {key: value for key, value in _make_deps(cupid_fixture, healthy_quote).items()
            if key not in default_keys}
    playbook = service.get_playbook("CUPID", now=NOW, deps=deps)
    assert "provider not configured" not in json.dumps(playbook)
    assert playbook["unavailable_reasons"]
    assert all(reason for reason in playbook["unavailable_reasons"].values())


def test_default_providers_read_and_stamp_real_sources(monkeypatch, in_memory_session):
    from db.models.abnormal_radar import LinkedHoldingEdge
    from db.models.level_book import StockLevelBook
    from db.models.news import NewsArticle, NewsSymbolMention

    providers.clear_provider_caches()
    monkeypatch.setattr(providers, "_token", lambda: "test-token")
    monkeypatch.setattr(providers, "_equity_key", lambda symbol: CUPID_KEY)
    monkeypatch.setattr(providers.trading_utils, "is_market_open", lambda dt=None: True)

    class _Response:
        status_code = 200
        content = b""

        def json(self):
            return {
                "status": "success",
                "data": {
                    "candles": [
                        ["2026-12-30T12:50:00+05:30", 273.0, 273.0, 273.0, 273.0, 12480, 0],
                        ["2026-12-30T09:15:00+05:30", 379.8, 381.85, 368.75, 371.65, 1109508, 0],
                    ]
                },
            }

    monkeypatch.setattr(providers.requests, "get", lambda *a, **k: _Response())
    candles = providers.candles_fn("CUPID", CUPID_KEY)
    assert candles["source"] == "upstox_v3_candles"
    assert candles["as_of"]
    assert candles["delayed"] is False
    assert [row[0] for row in candles["candles_1m"]] == [
        "2026-12-30T09:15:00+05:30", "2026-12-30T12:50:00+05:30",
    ]

    chain_payload = {
        "status": "success",
        "underlying_spot_price": 273.0,
        "data": [
            {
                "strike_price": 320.0,
                "call_options": {"market_data": {"ltp": 12.65, "close_price": 66.35, "oi": 2037600, "volume": 5838000}},
                "put_options": {"market_data": {"ltp": 88.7, "close_price": 5.35, "oi": 1317600, "bid_qty": 232800, "ask_qty": 0, "bid_price": 88.7}},
            }
        ],
    }
    monkeypatch.setattr(providers.asyncio, "run", lambda coro: chain_payload)
    chain = providers.chain_fn("CUPID")
    assert chain["source"] == "upstox_v3_option_chain"
    assert chain["expiry"]
    assert chain["chain_rows"][0]["pe"]["ask_qty"] == 0
    assert chain["chain_rows"][0]["ce"]["oi"] == 2037600
    positioning = providers.positioning_fn("CUPID")
    assert positioning["source"] == "upstox_v3_positioning"
    assert "verdict" in positioning and "initiated_cr" in positioning and "lean_pct" in positioning

    monkeypatch.setattr(providers, "_futures_key", lambda symbol: "NSE_FO|59222")
    monkeypatch.setattr(providers, "fetch_quote_snapshots", lambda keys: {
        "NSE_FO|59222": {"instrument_key": "NSE_FO|59222", "symbol": "CUPID",
                         "source": "upstox_v3_quotes", "as_of": NOW.isoformat(), "delayed": False},
        providers.BENCHMARK_KEY: {"instrument_key": providers.BENCHMARK_KEY,
                                  "symbol": "NIFTY 50", "change_pct": 0.64,
                                  "source": "upstox_v3_quotes", "as_of": NOW.isoformat(),
                                  "delayed": False},
    })
    assert providers.futures_fn("CUPID")["instrument_key"] == "NSE_FO|59222"
    benchmark = providers.benchmark_fn()
    assert benchmark["benchmark_change_pct"] == 0.64

    with in_memory_session() as db:
        article = NewsArticle(
            url="https://example.test/cupid", headline="CUPID moves sharply",
            source="rss", published_at=datetime.now(config.IST).replace(tzinfo=None),
        )
        db.add(article)
        db.flush()
        db.add(NewsSymbolMention(article_id=article.id, symbol_code="CUPID", trading_symbol="CUPID"))
        db.add(LinkedHoldingEdge(source_symbol="CUPID", linked_symbol="PEER", relation="sector_peer"))
        db.add(StockLevelBook(
            symbol="CUPID", timeframe="1D", as_of="2026-12-30", spot=273.0,
            high_52w=475.0, low_52w=67.42, levels_json='[{"price": 273.0}]',
        ))
        db.commit()

    news = providers.news_fn("CUPID")
    assert news["source"] == "news_db"
    assert news["items"][0]["headline"] == "CUPID moves sharply"
    linked = providers.linked_fn("CUPID")
    assert linked["source"] == "linked_holding_edges"
    assert linked["items"][0]["relation"] == "sector_peer"
    levels = providers.levels_fn("CUPID")
    assert levels["source"] == "stock_level_book"
    assert levels["spot"] == 273.0
    assert levels["levels"] == [{"price": 273.0}]


def test_master_epoch_millisecond_expiry_converts_to_iso_date(monkeypatch):
    master_rows = [
        {
            "segment": "NSE_EQ",
            "trading_symbol": "CUPID",
            "instrument_key": CUPID_KEY,
        },
        {
            "segment": "NSE_FO",
            "instrument_type": "OPT",
            "trading_symbol": "CUPID 320 CE 25 JAN 27",
            "expiry": 1800901799000,
            "strike_price": 320.0,
            "instrument_key": "NSE_FO|59222",
        },
        {
            "segment": "NSE_FO",
            "instrument_type": "FUT",
            "trading_symbol": "CUPID 25JAN27FUT",
            "expiry": 1800901799000,
            "strike_price": 0.0,
            "instrument_key": "NSE_FO|59111",
        },
        {
            "segment": "NSE_FO",
            "instrument_type": "FUT",
            "trading_symbol": "CUPID 22FEB27FUT",
            "expiry": 1803234600000,
            "strike_price": 0.0,
            "instrument_key": "NSE_FO|59233",
        },
        {
            "segment": "NSE_FO",
            "instrument_type": "FUT",
            "trading_symbol": "CUPID 27JAN25FUT",
            "expiry": 1737916200000,
            "strike_price": 0.0,
            "instrument_key": "NSE_FO|40001",
        },
        {"segment": "NSE_FO", "trading_symbol": "CUPID BAD", "expiry": None},
    ]
    monkeypatch.setattr(providers, "_instrument_master", lambda: master_rows)

    assert providers._future_expiry_iso(master_rows[1]) == "2027-01-25"
    assert providers._future_expiry_iso(master_rows[5]) == ""
    assert providers._nearest_expiry("CUPID") == "2027-01-25"
    assert providers._futures_key("CUPID") == "NSE_FO|59111"
