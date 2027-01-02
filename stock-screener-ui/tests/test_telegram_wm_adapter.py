"""Unit tests for the decoupled read-only Telegram W/M alert ledger adapter."""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

import pytest

MODULE_PATH = (
    Path(__file__).resolve().parents[1]
    / "reports" / "today-w-patterns" / "telegram_wm_adapter.py"
)
SPEC = importlib.util.spec_from_file_location("_telegram_wm_adapter_under_test", MODULE_PATH)
adapter = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = adapter
SPEC.loader.exec_module(adapter)

pytestmark = [pytest.mark.unit]


def _alert(
    *,
    symbol="NIFTY",
    tf="1m",
    kind="W",
    decision="01 Jan 2027, 2:13:00 PM IST",
    alert_ts=None,
    sent_ts=None,
    grade="GOLD",
    quality=None,
    path="NIFTY_1m_W_20270101_141300.png",
    failed=False,
) -> dict:
    from datetime import datetime, timedelta

    try:
        decision_dt = datetime.strptime(decision, "%d %b %Y, %I:%M:%S %p IST")
    except ValueError:
        decision_dt = None
    if alert_ts is None and decision_dt is not None:
        alert_ts = (decision_dt + timedelta(seconds=9)).strftime("%d %b %Y, %I:%M:%S %p IST")
    if alert_ts is None:
        alert_ts = "01 Jan 2027, 2:13:09 PM IST"
    if sent_ts is None:
        sent_ts = alert_ts
    return {
        "symbol": symbol,
        "tf": tf,
        "kind": kind,
        "grade": grade,
        "decision_ts_ist": decision,
        "breakout_ts_ist": decision,
        "tick_ts_ist": alert_ts,
        "alert_ts_ist": alert_ts,
        "telegram_sent_ts_ist": sent_ts,
        "telegram_failed": failed,
        "quality": quality if quality is not None else {
            "neck": 25293.1, "conf_close": 25297.4,
            "tier": "GOLD", "grade": "GOLD", "score": 91,
        },
        "path": path,
        "ask": 137.9,
        "bid": 137.6,
        "feed": "upstox WS ltpc (~151ms)",
        "latency_ms": 676.4,
    }


def _write_ledger(tmp_path: Path, lines: list[dict | str]) -> Path:
    ledger = tmp_path / "live_ws_wm_alerts.jsonl"
    ledger.write_text(
        "\n".join(line if isinstance(line, str) else json.dumps(line) for line in lines) + "\n",
        encoding="utf-8",
    )
    return ledger


def _write_pre(tmp_path: Path, mapping: dict) -> Path:
    path = tmp_path / "telegram_pre_messages.json"
    path.write_text(json.dumps(mapping), encoding="utf-8")
    return path


def _touch_chart(tmp_path: Path, name: str) -> Path:
    chart = tmp_path / "ws_charts" / name
    chart.parent.mkdir(parents=True, exist_ok=True)
    chart.write_bytes(b"PNG")
    return chart


def test_parse_ist_human_iso_and_invalid():
    assert adapter.parse_ist("01 Jan 2027, 2:13:00 PM IST") == "2027-01-01T14:13:00+05:30"
    assert adapter.parse_ist("31 Dec 2026, 1:55:10 AM IST") == "2026-12-31T01:55:10+05:30"
    assert adapter.parse_ist("01 Jan 2027, 12:00:00 PM IST") == "2027-01-01T12:00:00+05:30"
    assert adapter.parse_ist("01 Jan 2027, 12:00:00 AM IST") == "2027-01-01T00:00:00+05:30"
    assert adapter.parse_ist("01 Jan 2027, 14:13:00 IST") == "2027-01-01T14:13:00+05:30"
    assert adapter.parse_ist("2027-01-01T14:13:00+05:30") == "2027-01-01T14:13:00+05:30"
    assert adapter.parse_ist("2027-01-01T08:43:00Z") == "2027-01-01T14:13:00+05:30"
    assert adapter.parse_ist("2027-01-01") == "2027-01-01T00:00:00+05:30"

    for bad in (
        None, "", "   ", "not a timestamp", "99 Foo 2027, 9:99:99 PM IST", 12345,
        "01 Jan 2027, 2:13:00 IST", "01 Jan 2027, 2:13:00", "01 Jan 2027, 0:13:00 PM IST",
    ):
        assert adapter.parse_ist(bad) is None


def test_symbol_filtering_and_iso_normalization(tmp_path):
    _write_ledger(tmp_path, [
        _alert(symbol="RELIANCE", decision="31 Dec 2026, 1:55:10 PM IST"),
        _alert(symbol="NIFTY", decision="01 Jan 2027, 2:13:00 PM IST"),
        _alert(symbol="SENSEX", decision="01 Jan 2027, 2:20:00 PM IST"),
        _alert(symbol="AXISBANK", decision="01 Jan 2027, 2:25:00 PM IST"),
    ])
    rows = adapter.load_telegram_alerts(root=tmp_path)
    assert [r["symbol"] for r in rows] == ["NIFTY", "SENSEX"]
    assert rows[0]["decision_ts_ist"] == "2027-01-01T14:13:00+05:30"
    assert rows[0]["alert_ts_ist"] == "2027-01-01T14:13:09+05:30"
    assert rows[0]["decision_ts"] == "2027-01-01T14:13:00+05:30"
    assert [r["symbol"] for r in adapter.load_telegram_alerts(symbols=("RELIANCE",), root=tmp_path)] == [
        "RELIANCE"
    ]


def test_dedupe_keeps_earliest_send(tmp_path):
    _write_ledger(tmp_path, [
        _alert(sent_ts="01 Jan 2027, 2:14:00 PM IST", grade="LATE"),
        _alert(sent_ts="01 Jan 2027, 2:13:09 PM IST", grade="EARLY"),
        _alert(sent_ts="01 Jan 2027, 2:13:09 PM IST", grade="TIE"),
    ])
    rows = adapter.load_telegram_alerts(root=tmp_path)
    assert len(rows) == 1
    assert rows[0]["grade"] == "EARLY"


def test_telegram_failed_exclusion(tmp_path):
    _write_ledger(tmp_path, [
        _alert(decision="01 Jan 2027, 2:13:00 PM IST", failed=False, grade="OK"),
        _alert(decision="01 Jan 2027, 2:20:00 PM IST", failed=True, grade="FAILED"),
    ])
    rows = adapter.load_telegram_alerts(root=tmp_path)
    assert [r["grade"] for r in rows] == ["OK"]
    all_rows = adapter.load_telegram_alerts(include_failed=True, root=tmp_path)
    assert [r["grade"] for r in all_rows] == ["OK", "FAILED"]


def test_since_until_bounds_iso_and_ist(tmp_path):
    _write_ledger(tmp_path, [
        _alert(decision="01 Jan 2027, 10:00:00 AM IST", grade="EARLY"),
        _alert(decision="01 Jan 2027, 2:13:00 PM IST", grade="MID"),
        _alert(decision="01 Jan 2027, 3:30:00 PM IST", grade="LATE"),
    ])
    rows = adapter.load_telegram_alerts(
        since="01 Jan 2027, 2:00:00 PM IST",
        until="2027-01-01T15:00:00+05:30",
        root=tmp_path,
    )
    assert [r["grade"] for r in rows] == ["MID"]
    date_rows = adapter.load_telegram_alerts(since="2027-01-01", until="2027-01-01", root=tmp_path)
    assert [r["grade"] for r in date_rows] == ["EARLY", "MID", "LATE"]
    human_date_rows = adapter.load_telegram_alerts(
        since="01 Jan 2027", until="01 Jan 2027", root=tmp_path,
    )
    assert [r["grade"] for r in human_date_rows] == ["EARLY", "MID", "LATE"]
    assert adapter.load_telegram_alerts(since="02 Jan 2027", root=tmp_path) == []


def test_until_bounds_decision_alert_and_send_timestamps(tmp_path):
    _write_ledger(tmp_path, [
        _alert(decision="01 Jan 2027, 2:12:00 PM IST", grade="BEFORE"),
        _alert(decision="01 Jan 2027, 2:14:00 PM IST", grade="FUTURE_DECISION"),
        _alert(
            decision="01 Jan 2027, 2:13:10 PM IST",
            alert_ts="01 Jan 2027, 2:13:45 PM IST",
            sent_ts="01 Jan 2027, 2:13:45 PM IST",
            grade="FUTURE_ALERT",
        ),
        _alert(
            decision="01 Jan 2027, 2:13:00 PM IST",
            alert_ts="01 Jan 2027, 2:13:09 PM IST",
            sent_ts="01 Jan 2027, 2:13:45 PM IST",
            grade="FUTURE_SEND",
        ),
    ])

    rows = adapter.load_telegram_alerts(
        until="2027-01-01T14:13:30+05:30",
        root=tmp_path,
    )

    assert [r["grade"] for r in rows] == ["BEFORE"]


def test_invalid_bounds_fail_closed(tmp_path):
    _write_ledger(tmp_path, [_alert()])
    for kwargs in (
        {"since": "not a date"},
        {"until": "garbage IST"},
        {"since": "32 Jan 2027"},
        {"since": 12345},
    ):
        with pytest.raises(ValueError):
            adapter.load_telegram_alerts(root=tmp_path, **kwargs)


def test_pre_ref_and_chart_path_attachment(tmp_path):
    chart = _touch_chart(tmp_path, "NIFTY_1m_W_20270101_141300.png")
    _write_pre(tmp_path, {
        "PRE|NIFTY|1m|W|2027-01-01T14:10:00+05:30": {
            "message_id": 23017, "ts_ist": "01 Jan 2027, 2:11:00 PM IST", "neck": 25293.1,
        },
        "PRE|NIFTY|1m|W|2027-01-01T10:00:00+05:30": {
            "message_id": 999, "ts_ist": "01 Jan 2027, 10:01:00 AM IST", "neck": 25210.0,
        },
    })
    _write_ledger(tmp_path, [
        _alert(
            decision="01 Jan 2027, 2:13:00 PM IST",
            path="NIFTY_1m_W_20270101_141300.png",
        ),
        _alert(
            decision="01 Jan 2027, 5:30:00 PM IST",
            path="CONFIRMED",
        ),
    ])
    rows = adapter.load_telegram_alerts(root=tmp_path)
    assert rows[0]["pre_ref"] == 23017
    assert rows[0]["chart_path"] == str(chart)
    assert rows[1]["pre_ref"] is None
    assert rows[1]["chart_path"] is None


def test_exact_key_future_pre_ref_rejected(tmp_path):
    # Mirrors the real ledger: decision 11:13 exact key, PRE sent 11:22:44 (future).
    _write_pre(tmp_path, {
        "PRE|NIFTY|1m|W|2027-01-01T11:13:00+05:30": {
            "message_id": 23024, "ts_ist": "01 Jan 2027, 11:22:44 AM IST", "neck": 25303.9,
        },
    })
    _write_ledger(tmp_path, [_alert(decision="01 Jan 2027, 11:13:00 AM IST")])
    rows = adapter.load_telegram_alerts(root=tmp_path)
    assert rows[0]["pre_ref"] is None


def test_pre_ref_fallback_selects_earlier_valid_candidate(tmp_path):
    _write_pre(tmp_path, {
        "PRE|NIFTY|1m|W|2027-01-01T14:12:00+05:30": {
            "message_id": 9999, "ts_ist": "01 Jan 2027, 2:22:00 PM IST", "neck": 25290.0,
        },
        "PRE|NIFTY|1m|W|2027-01-01T14:10:00+05:30": {
            "message_id": 23017, "ts_ist": "01 Jan 2027, 2:11:00 PM IST", "neck": 25293.1,
        },
        "PRE|NIFTY|1m|W|2027-01-01T10:00:00+05:30": {
            "message_id": 999, "ts_ist": "01 Jan 2027, 10:01:00 AM IST", "neck": 25210.0,
        },
    })
    _write_ledger(tmp_path, [_alert(decision="01 Jan 2027, 2:13:00 PM IST")])
    rows = adapter.load_telegram_alerts(root=tmp_path)
    assert rows[0]["pre_ref"] == 23017


def test_failed_dedupe_prefers_successful_and_hits_exclude_failed(tmp_path):
    _write_ledger(tmp_path, [
        _alert(sent_ts="01 Jan 2027, 2:13:01 PM IST", failed=True, grade="FAILED_EARLY"),
        _alert(
            alert_ts="01 Jan 2027, 2:13:20 PM IST",
            sent_ts="01 Jan 2027, 2:13:20 PM IST",
            failed=False,
            grade="SUCCESS_LATE",
        ),
    ])
    rows = adapter.load_telegram_alerts(include_failed=True, root=tmp_path)
    assert len(rows) == 1
    assert rows[0]["grade"] == "SUCCESS_LATE"
    assert adapter.to_preview_hits(rows + [_alert(grade="FAILED_DIRECT", failed=True)]) == [
        {
            "symbol": "NIFTY", "tf": "1m", "kind": "W", "grade": "SUCCESS_LATE",
            "time": "2027-01-01T14:13:00+05:30", "price": 25293.1, "neckline": 25293.1,
            "alert_ts_ist": "2027-01-01T14:13:20+05:30", "pre_ref": None,
            "source": "telegram",
        }
    ]


def test_derived_chart_path_for_stage_badge_ledger(tmp_path):
    chart = _touch_chart(tmp_path, "NIFTY_1m_W_20270101_1413.png")
    _write_ledger(tmp_path, [_alert(path="CONFIRMED")])
    rows = adapter.load_telegram_alerts(root=tmp_path)
    assert rows[0]["chart_path"] == str(chart)


def test_missing_pre_messages_file_is_defensive(tmp_path):
    _write_ledger(tmp_path, [_alert()])
    rows = adapter.load_telegram_alerts(root=tmp_path)
    assert len(rows) == 1
    assert rows[0]["pre_ref"] is None


def test_malformed_lines_and_missing_ledger_resilience(tmp_path):
    _write_ledger(tmp_path, [
        "{not json",
        "[]",
        "",
        json.dumps(_alert(decision="garbage", grade="BAD_TS")),
        _alert(decision="01 Jan 2027, 2:13:00 PM IST", grade="GOOD"),
    ])
    rows = adapter.load_telegram_alerts(root=tmp_path)
    assert [r["grade"] for r in rows] == ["GOOD"]
    assert adapter.load_telegram_alerts(root=tmp_path / "absent") == []


def test_to_preview_hits_shape(tmp_path):
    _touch_chart(tmp_path, "NIFTY_1m_W_20270101_141300.png")
    _write_pre(tmp_path, {
        "PRE|NIFTY|1m|W|2027-01-01T14:10:00+05:30": {
            "message_id": 23017, "ts_ist": "01 Jan 2027, 2:11:00 PM IST", "neck": 25293.1,
        },
    })
    _write_ledger(tmp_path, [
        _alert(
            decision="01 Jan 2027, 2:13:00 PM IST",
            quality={"neck": 25293.1, "conf_close": 25297.4, "tier": "GOLD", "grade": "GOLD"},
        ),
        _alert(
            symbol="SENSEX",
            decision="01 Jan 2027, 2:20:00 PM IST",
            grade="SILVER",
            quality={"neck": None, "conf_close": 82276.1, "tier": "SILVER", "grade": "SILVER"},
        ),
    ])
    hits = adapter.to_preview_hits(adapter.load_telegram_alerts(root=tmp_path))
    assert hits == [
        {
            "symbol": "NIFTY", "tf": "1m", "kind": "W", "grade": "GOLD",
            "time": "2027-01-01T14:13:00+05:30", "price": 25293.1, "neckline": 25293.1,
            "alert_ts_ist": "2027-01-01T14:13:09+05:30", "pre_ref": 23017,
            "source": "telegram",
        },
        {
            "symbol": "SENSEX", "tf": "1m", "kind": "W", "grade": "SILVER",
            "time": "2027-01-01T14:20:00+05:30", "price": 82276.1, "neckline": None,
            "alert_ts_ist": "2027-01-01T14:20:09+05:30", "pre_ref": None,
            "source": "telegram",
        },
    ]


def test_no_legacy_monitor_imports():
    src = MODULE_PATH.read_text(encoding="utf-8")
    assert "live_nifty_sensex" not in src
    assert "nifty-sensex-tomorrow.html" not in src


def test_until_rejects_a_future_tick_even_when_alert_is_before_cutoff(tmp_path):
    rec = _alert(
        decision="01 Jan 2027, 2:12:00 PM IST",
        alert_ts="01 Jan 2027, 2:12:05 PM IST",
        sent_ts="01 Jan 2027, 2:12:05 PM IST",
    )
    rec["tick_ts_ist"] = "01 Jan 2027, 2:13:45 PM IST"
    _write_ledger(tmp_path, [rec])

    assert adapter.load_telegram_alerts(
        until="2027-01-01T14:13:00+05:30", root=tmp_path,
    ) == []


def test_until_fails_closed_on_invalid_causal_timestamps(tmp_path):
    rec = _alert(
        decision="01 Jan 2027, 2:12:00 PM IST",
        alert_ts="01 Jan 2027, 2:12:05 PM IST",
        sent_ts="01 Jan 2027, 2:12:05 PM IST",
    )
    rec["telegram_sent_ts_ist"] = "not-a-timestamp"
    _write_ledger(tmp_path, [rec])

    assert adapter.load_telegram_alerts(
        until="2027-01-01T14:13:00+05:30", root=tmp_path,
    ) == []


def test_exact_pre_key_wins_over_a_newer_different_formation(tmp_path):
    _write_pre(tmp_path, {
        "PRE|NIFTY|1m|W|2027-01-01T14:13:00+05:30": {
            "message_id": 100, "ts_ist": "01 Jan 2027, 2:12:30 PM IST",
        },
        "PRE|NIFTY|1m|W|2027-01-01T14:12:00+05:30": {
            "message_id": 999, "ts_ist": "01 Jan 2027, 2:12:45 PM IST",
        },
    })
    _write_ledger(tmp_path, [_alert(decision="01 Jan 2027, 2:13:00 PM IST")])

    rows = adapter.load_telegram_alerts(root=tmp_path)
    assert rows[0]["pre_ref"] == 100
