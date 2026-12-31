"""Unit tests for the causal pre-event risk guard in quick_check.py (no network)."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

QC_DIR = Path(__file__).resolve().parents[1] / "reports" / "today-w-patterns"
if str(QC_DIR) not in sys.path:
    sys.path.insert(0, str(QC_DIR))

import config  # noqa: E402
import quick_check as qc  # noqa: E402

pytestmark = [pytest.mark.unit]

FED_MINUTES = "2026-12-30T19:00:00Z"


def _as_of(minutes_before: float, event_utc: str = FED_MINUTES) -> str:
    from datetime import timedelta

    import pandas as pd

    ts = pd.Timestamp(event_utc) - timedelta(minutes=minutes_before)
    return ts.tz_convert(qc.ET).strftime("%d %b %Y, %I:%M %p ET")


def _minimal_out() -> dict:
    return {
        "universe": "us", "lookback": 12, "sources": [], "causal_checks": [],
        "focus_candles": {}, "sr": {}, "real_chain_quotes": {}, "rows": [],
        "decision_window": {},
    }


def test_calendar_has_exactly_two_verifiable_published_times():
    assert isinstance(qc.HIGH_IMPACT_EVENTS, (list, tuple))
    assert [(e["name"], e["utc"], e["et"], e["ist"]) for e in qc.HIGH_IMPACT_EVENTS] == [
        ("Fed December FOMC minutes", "2026-12-30T19:00:00Z",
         "30 Dec 2026, 2:00 PM ET", "31 Dec 2026, 12:30 AM IST"),
        ("US weekly jobless claims", "2026-12-31T13:30:00Z",
         "31 Dec 2026, 8:30 AM ET", "31 Dec 2026, 7:00 PM IST"),
    ]
    for ev in qc.HIGH_IMPACT_EVENTS:
        assert ev["source"]
        assert qc.parse_when(ev["et"], qc.ET) == qc.parse_when(ev["ist"], qc.IST)


@pytest.mark.parametrize("minutes_before,expected", [(61, False), (59, True), (0, True)])
def test_guard_window_boundaries(minutes_before, expected):
    status = qc.event_guard_status(_as_of(minutes_before), qc.DEFAULT_EVENT_GUARD_MINUTES)
    assert status["active"] is expected
    if expected:
        assert status["minutes_to_event"] == float(minutes_before)
        assert status["event"]["name"] == "Fed December FOMC minutes"
    else:
        assert status["event"] is None


def test_event_guard_minutes_zero_disables_guard():
    status = qc.event_guard_status(_as_of(0), 0)
    assert status["active"] is False
    assert status["guard_minutes"] == 0
    assert status["banner"] == ""


def test_post_release_spread_window():
    within = qc.event_guard_status(_as_of(-10), 60)
    outside = qc.event_guard_status(_as_of(-16), 60)
    assert within["active"] is True and within["minutes_to_event"] == -10.0
    assert "after release" in within["banner"]
    assert outside["active"] is False


def test_banner_has_human_readable_et_ist_and_minutes():
    status = qc.event_guard_status("30 Dec 2026, 1:20 PM ET", 60)
    assert status["active"] is True
    assert status["minutes_to_event"] == 40.0
    banner = status["banner"]
    assert "EVENT GUARD: FLATTEN / NO NEW POSITIONS" in banner
    assert "Fed December FOMC minutes" in banner
    assert "30 Dec 2026, 2:00 PM ET / 31 Dec 2026, 12:30 AM IST" in banner
    assert "40 min to release" in banner
    assert "30 Dec 2026, 11:50 PM IST / 1:20 PM ET" in banner

    claims = qc.event_guard_status("31 Dec 2026, 6:50 PM IST", 60)
    assert claims["active"] is True
    assert "US weekly jobless claims" in claims["banner"]
    assert "31 Dec 2026, 8:30 AM ET / 31 Dec 2026, 7:00 PM IST" in claims["banner"]
    assert "10 min to release" in claims["banner"]


def test_render_shows_banner_without_hiding_rows():
    out = _minimal_out()
    out["event_guard"] = qc.event_guard_status("30 Dec 2026, 1:20 PM ET", 60)
    out["rows"] = [{
        "symbol": "MNQ=F", "tf": "5m", "time": "30 Dec 2026, 1:04 PM ET", "kind": "M",
        "quality": None, "structural": None,
        "outcomes": {m: {"status": "NO NEXT BAR"} for m in qc.OUTCOME_MODES},
        "sr_context": "n/a",
        "rejection": "test row", "gates": [],
    }]
    text = qc.render(out, False)
    assert "EVENT GUARD: FLATTEN / NO NEW POSITIONS" in text
    assert "30 Dec 2026, 2:00 PM ET / 31 Dec 2026, 12:30 AM IST" in text
    assert "MNQ=F" in text and "UNIFIED RANKED TABLE" in text


def test_no_secret_leakage_in_guard_output(monkeypatch):
    sentinel = "FAKE_SENTINEL_DO_NOT_PRINT_9f8e7d"
    monkeypatch.setattr(config, "UPSTOX_ANALYTICS_TOKEN", sentinel, raising=False)
    monkeypatch.setattr(config, "TELEGRAM_CONFIG", {
        "enabled": True, "bot_token": sentinel, "chat_id": sentinel,
    }, raising=False)
    status = qc.event_guard_status("30 Dec 2026, 1:20 PM ET", 60)
    out = _minimal_out()
    out["event_guard"] = status
    rendered = qc.render(out, False)
    payload = json.dumps(status, default=str) + rendered
    assert sentinel not in payload
    assert "TELEGRAM_BOT_TOKEN" not in payload


def test_loop_and_telegram_suppress_entry_alerts_only_inside_window(monkeypatch, capsys):
    out = _minimal_out()
    seen_args = []
    def fake_run(args):
        seen_args.append(args)
        out["event_guard"] = qc.event_guard_status(args.as_of, args.event_guard_minutes)
        return out
    monkeypatch.setattr(qc, "run", fake_run)
    send = []
    monkeypatch.setattr(
        qc, "telegram_send_qualifying",
        lambda r: send.append(r) or {"status": "called", "sent": 1, "skipped": 0},
    )

    import pandas as pd

    monkeypatch.setattr(qc, "parse_until", lambda text: pd.Timestamp("2020-01-01T00:00:00Z"))
    monkeypatch.setattr(sys, "argv", [
        "quick_check.py", "--as-of", "30 Dec 2026, 1:20 PM ET",
        "--telegram", "--loop", "300", "--until", "00:00 IST", "--no-sr",
    ])
    assert qc.main() == 0
    assert len(send) == 0
    assert out["event_guard"]["active"] is True
    assert out["event_guard"]["entry_alerts_suppressed"] is True
    assert "suppressed by EVENT GUARD" in out["telegram"]["status"]
    assert "EVENT GUARD: FLATTEN / NO NEW POSITIONS" in capsys.readouterr().out

    out.clear()
    out.update(_minimal_out())
    monkeypatch.setattr(sys, "argv", [
        "quick_check.py", "--as-of", "30 Dec 2026, 1:20 PM ET",
        "--event-guard-minutes", "0", "--telegram", "--no-sr",
    ])
    assert qc.main() == 0
    assert len(send) == 1
    assert out["event_guard"]["active"] is False
