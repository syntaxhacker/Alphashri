"""Pure abnormal-market-event detector tests against the real CUPID capture."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

pytestmark = pytest.mark.unit

from api.abnormal_radar.detectors import (
    detect_all,
    detect_bearish_oi_flow,
    detect_call_write_wall,
    detect_circuit_lock,
    detect_circuit_step_sequence,
    detect_fno_debut,
    detect_put_one_sided,
    detect_queue_imbalance,
    detect_vwap_dislocation,
    score_anomalies,
)

FIXTURE_PATH = Path(__file__).parent / "fixtures" / "cupid_2026_12_30.json"
EXPECTED_RULES = (
    "circuit_lock",
    "queue_imbalance",
    "vwap_dislocation",
    "circuit_step_sequence",
    "fno_debut",
    "put_one_sided",
    "call_write_wall",
    "bearish_oi_flow",
)
DEBUT_CAVEAT = (
    "debut_baseline: prev_oi=0 means all OI is fresh, "
    "not pre-existing short buildup"
)


def _fixture() -> dict[str, Any]:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


def _avg_minute_volume(candles: list[list[Any]]) -> float:
    return sum(float(candle[5]) for candle in candles) / len(candles)


def _cupid_result() -> tuple[dict[str, Any], dict[str, Any]]:
    data = _fixture()
    result = detect_all(
        data["quote"],
        avg_minute_volume=_avg_minute_volume(data["candles_1m"]),
        candles_1m=data["candles_1m"],
        prev_close=data["quote"]["prev_close"],
        futures_quote=data["futures"],
        chain_rows=data["chain_rows"],
        positioning=data["positioning"],
        benchmark_change_pct=data["benchmark_change_pct"],
    )
    return data, result


def test_detect_all_triggers_all_eight_cupid_rules() -> None:
    _, result = _cupid_result()
    assert set(EXPECTED_RULES).issubset(result["by_rule"])
    assert result["severity"] == "critical"
    assert result["score"] == 100
    assert set(EXPECTED_RULES).issubset(result["tags"])


def test_circuit_step_sequence_finds_at_least_five_distinct_steps() -> None:
    data, result = _cupid_result()
    steps_candidate = result["by_rule"]["circuit_step_sequence"]
    steps = steps_candidate["evidence"]["steps"]
    assert len(steps) >= 5
    assert [step["price"] for step in steps] == sorted(
        [step["price"] for step in steps], reverse=True
    )
    assert steps[-1]["price"] == data["quote"]["lower_circuit_limit"]
    assert all(step["drop_from_prev_close_pct"] >= 5.0 for step in steps)


def test_debut_baseline_caveat_present_on_fresh_oi_rules() -> None:
    _, result = _cupid_result()
    assert DEBUT_CAVEAT in result["by_rule"]["fno_debut"]["caveats"]
    assert DEBUT_CAVEAT in result["by_rule"]["bearish_oi_flow"]["caveats"]
    assert DEBUT_CAVEAT in result["caveats"]


def test_honest_wording_no_shorts_or_trade_signals() -> None:
    _, result = _cupid_result()
    serialized = json.dumps(result, ensure_ascii=False).lower()
    assert "shorts" not in serialized
    for candidate in result["candidates"]:
        for field in ("title", "body"):
            assert not re.search(r"\b(BUY|SELL)\b", candidate[field])
    assert "circuit" not in result["by_rule"]["put_one_sided"]["body"].lower()
    assert any(
        caveat.startswith("zero_ask_unconfirmed")
        for caveat in result["by_rule"]["put_one_sided"]["caveats"]
    )


def test_every_candidate_passes_through_source_as_of_delayed() -> None:
    data, result = _cupid_result()
    for candidate in result["candidates"]:
        evidence = candidate["evidence"]
        for key in ("source", "as_of", "delayed", "latency_seconds"):
            assert key in evidence
        assert evidence["source"] == data["quote"]["source"]
        assert evidence["delayed"] is data["quote"]["delayed"]


def test_idiosyncratic_shock_caveat_for_positive_benchmark() -> None:
    _, result = _cupid_result()
    assert result["market_context"]["idiosyncratic_shock"] is True
    assert any(caveat.startswith("market_context:") for caveat in result["caveats"])
    for candidate in result["candidates"]:
        assert any(
            caveat.startswith("market_context:") for caveat in candidate["caveats"]
        )


def test_individual_rule_evidence_matches_capture() -> None:
    data = _fixture()
    quote = data["quote"]
    avg_vol = _avg_minute_volume(data["candles_1m"])

    lock = detect_circuit_lock(quote)
    assert lock is not None
    assert lock["direction"] == "bearish"
    assert lock["evidence"]["limit_price"] == 273.0

    queue = detect_queue_imbalance(quote, avg_minute_volume=avg_vol)
    assert queue is not None
    assert queue["evidence"]["buy_share"] == 0.0
    assert queue["evidence"]["dominant_queue_shares"] == 12582329.0
    assert "shorts" not in queue["body"].lower()

    dislocation = detect_vwap_dislocation(quote)
    assert dislocation is not None
    assert round(dislocation["evidence"]["dislocation_pct"], 2) == -18.97

    debut = detect_fno_debut(data["futures"], data["chain_rows"])
    assert debut is not None
    assert debut["evidence"]["oi"] == 4647600.0
    assert debut["evidence"]["previous_oi"] == 0.0

    puts = detect_put_one_sided(data["chain_rows"])
    assert puts is not None
    assert puts["evidence"]["qualifying_count"] == 3
    assert {320.0, 340.0, 350.0}.issubset(puts["evidence"]["strikes"])

    wall = detect_call_write_wall(data["chain_rows"])
    assert wall is not None
    assert wall["evidence"]["strike"] == 400.0
    assert wall["evidence"]["ce_oi"] == 2372400.0

    flow = detect_bearish_oi_flow(quote, data["positioning"])
    assert flow is not None
    assert flow["evidence"]["initiated_cr"] == -147.36


def test_healthy_two_sided_book_triggers_nothing() -> None:
    healthy = {
        "instrument_key": "NSE_EQ|INE002A01018",
        "symbol": "RELIANCE",
        "ltp": 1400.0,
        "prev_close": 1395.0,
        "open": 1396.0,
        "high": 1405.0,
        "low": 1392.0,
        "close": 1400.0,
        "volume": 4000000,
        "vwap": 1398.5,
        "change_pct": 0.36,
        "lower_circuit_limit": 1255.5,
        "upper_circuit_limit": 1534.5,
        "circuit_status": "none",
        "total_buy_quantity": 120000,
        "total_sell_quantity": 115000,
        "best_bid_qty": 1200,
        "best_ask_qty": 1150,
        "oi": 0.0,
        "previous_oi": 0.0,
        "as_of": "2026-12-30T13:51:42.707+05:30",
        "source": "upstox_v3_quotes",
        "latency_seconds": 1.2,
        "delayed": False,
    }
    assert detect_circuit_lock(healthy) is None
    assert detect_queue_imbalance(healthy, avg_minute_volume=100000) is None
    assert detect_vwap_dislocation(healthy) is None
    result = detect_all(healthy, benchmark_change_pct=0.64)
    assert result["candidates"] == []
    assert result["caveats"] == []
    assert result["score"] == 0
    assert result["severity"] == "info"


def test_illiquid_zero_ask_with_tiny_bid_does_not_trigger_put_one_sided() -> None:
    chain_rows = [
        {
            "strike": 320.0,
            "pe": {
                "ltp": 88.7,
                "close_price": 5.35,
                "bid_qty": 600,
                "ask_qty": 0,
                "bid_price": 88.0,
            },
            "ce": {"oi": 1200},
        },
        {
            "strike": 340.0,
            "pe": {
                "ltp": 95.4,
                "close_price": 10.05,
                "bid_qty": 1200,
                "ask_qty": 0,
                "bid_price": 95.0,
            },
            "ce": {"oi": 1200},
        },
    ]
    assert detect_put_one_sided(chain_rows) is None
    assert detect_call_write_wall(chain_rows) is None


def test_market_wide_crash_has_no_idiosyncratic_caveat() -> None:
    data = _fixture()
    result = detect_all(
        data["quote"],
        candles_1m=data["candles_1m"],
        futures_quote=data["futures"],
        chain_rows=data["chain_rows"],
        positioning=data["positioning"],
        benchmark_change_pct=-3.2,
    )
    assert result["market_context"] is None
    assert not any(caveat.startswith("market_context:") for caveat in result["caveats"])
    for candidate in result["candidates"]:
        assert not any(
            caveat.startswith("market_context:") for caveat in candidate["caveats"]
        )


def test_score_anomalies_severity_tiers_and_tags() -> None:
    assert score_anomalies([]) == {"score": 0, "severity": "info", "tags": []}
    info = score_anomalies([{"rule_id": "sr_touch", "severity": "info"}])
    assert info["severity"] == "info"
    warning = score_anomalies([{"rule_id": "a", "severity": "warning"}])
    assert warning["severity"] == "warning"
    high = score_anomalies(
        [{"rule_id": "a", "severity": "high"}, {"rule_id": "b", "severity": "warning"}]
    )
    assert high["severity"] == "high"
    critical = score_anomalies(
        [{"rule_id": "circuit_lock", "severity": "critical"}]
        + [{"rule_id": f"r{i}", "severity": "high"} for i in range(2)]
    )
    assert critical["severity"] == "critical"
    assert critical["tags"] == ["circuit_lock", "r0", "r1"]


def test_standalone_circuit_step_sequence_rejects_non_flat_candles() -> None:
    candles = [
        ["2026-12-30T09:15:00+05:30", 379.8, 381.85, 368.75, 371.65, 1109508, 0],
        ["2026-12-30T09:16:00+05:30", 371.0, 375.0, 360.0, 362.0, 500000, 0],
    ]
    assert detect_circuit_step_sequence(candles, 379.3) is None
