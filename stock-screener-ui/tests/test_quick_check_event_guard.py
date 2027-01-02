"""Unit tests for the causal pre-event risk guard in quick_check.py (no network)."""
from __future__ import annotations

import json
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd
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


def test_m6e1_in_us_universe_and_quote_only_no_candle_feed(monkeypatch):
    assert qc.UNIVERSE_SYMBOLS["us"] == ["MNQ=F", "MGC=F", "CL=F", "MES=F", "M6E1"]
    assert qc.FUTURES_SPECS["M6E1"] == (12500.0, 2.40)
    assert "M6E1" in qc.FUTURES_FEE_ESTIMATED
    spec = qc.classify_symbol("M6E1")
    assert (spec.mult, spec.fee, spec.unit) == (12500.0, 2.40, "USD/contract")
    assert spec.provider == "TradingView quote only"

    def no_network(*a, **kw):
        raise AssertionError("no network in unit test")

    monkeypatch.setattr(qc, "_yf_frame", no_network)
    monkeypatch.setattr(qc, "upstox_client", lambda: None)
    with pytest.raises(qc.NoCandleFeed):
        qc.fetch_frame(spec, "1m")

    qo = qc.quote_only_record(spec)
    assert qo["status"] == "QUOTE ONLY — NO CANDLE FEED"
    assert qo["tv_symbol"] == "CME_MINI:M6E1!"
    assert qo["quote"] == 1.0622 and qo["quote_date"] == "30 Dec 2026"
    assert "streaming" in qo["delay_label"].lower()
    assert qo["patterns_generated"] == 0 and qo["fee_estimated"] is True
    assert "gross" in qo["gross_note"] and "shown separately" in qo["gross_note"]
    out = _minimal_out()
    out["quote_only"] = [qo]
    text = qc.render(out, False)
    assert "QUOTE ONLY — NO CANDLE FEED" in text
    assert "1.0622" in text and "12,500" in text and "0.625" in text
    assert "ESTIMATE, not verified" in text and "gross shown separately" in text
    assert "no candles or W/M patterns fabricated" in text


def _synthetic_frame(n: int = 300) -> pd.DataFrame:
    idx = pd.date_range("2026-12-30T15:01:00Z", periods=n, freq="1min", tz="UTC")
    base = 28000.0 + 20.0 * np.sin(np.arange(n) / 7.0)
    return pd.DataFrame({
        "open": base, "high": base + 2.0, "low": base - 2.0,
        "close": base + 0.5, "volume": np.full(n, 100.0),
    }, index=idx)


@pytest.mark.parametrize("side", [1, -1])
def test_full_size_1to2_time_exit_and_level_schema(side):
    assert qc.OUTCOME_MODES == ("100%@1.0R (1:2)",)
    frame = _synthetic_frame(66)
    entry, depth = 28000.0, 20.0
    frame["open"] = entry
    frame["high"] = entry + 5.0
    frame["low"] = entry - 5.0
    frame["close"] = entry + side * 4.0
    spec = qc.classify_symbol("MNQ=F")

    res = qc.simulate_outcome(frame, 0, side, depth, spec, qc.OUTCOME_MODES[0])

    assert res["status"] == "TIME EXIT 60m"
    assert res["entry"] == entry
    assert res["stop"] == pytest.approx(entry - side * 0.5 * depth)
    assert res["target"] == pytest.approx(entry + side * depth)
    assert res["exit"] == pytest.approx(entry + side * 4.0)
    assert res["points"] == pytest.approx(4.0)
    assert not {"partial_target", "runner_exit", "leg1_pts", "leg2_pts",
                "leg1_done", "leg1_time"} & res.keys()


@pytest.mark.parametrize("side", [1, -1])
def test_full_size_1to2_stop_first_and_single_target(side):
    frame = _synthetic_frame(20)
    entry, depth = 28000.0, 20.0
    frame["open"] = entry
    frame["high"] = entry + 5.0
    frame["low"] = entry - 5.0
    frame["close"] = entry
    spec = qc.classify_symbol("MNQ=F")
    entry_ts = frame.index[1]

    both = frame.copy()
    both.loc[entry_ts, "high"] = entry + 25.0
    both.loc[entry_ts, "low"] = entry - 25.0
    stopped = qc.simulate_outcome(both, 0, side, depth, spec, qc.OUTCOME_MODES[0])
    assert stopped["status"] == "STOP"
    assert stopped["exit"] == pytest.approx(entry - side * 0.5 * depth)
    assert stopped["points"] == pytest.approx(-0.5 * depth)

    winning = frame.copy()
    winning.loc[entry_ts, "high"] = entry + (21.0 if side == 1 else 5.0)
    winning.loc[entry_ts, "low"] = entry - (5.0 if side == 1 else 21.0)
    won = qc.simulate_outcome(winning, 0, side, depth, spec, qc.OUTCOME_MODES[0])
    assert won["status"] == "TARGET 1R"
    assert won["exit"] == pytest.approx(entry + side * depth)
    assert won["points"] == pytest.approx(depth)


def test_last_hours_filters_formed_rows_to_time_window(monkeypatch):
    frame = _synthetic_frame()
    spec = qc.classify_symbol("MNQ=F")

    def fake_quality(f, tf):
        return [
            {"conf_idx": 10, "b1": 6, "p": 8, "b2": 9, "direction": 1, "depth": 1.0,
             "quality_score": 95, "quality_grade": "A+", "quality_tier": "PLATINUM",
             "quality_label": "A+", "chart_gate_pass": True, "neck": 28000.0,
             "conf_close": 28001.0, "sim_pct": 0.1, "min_side_frac": 0.8, "outer_pct": 0.1,
             "span_bars": 10, "avg_wick": 0.1, "max_wick": 0.2, "wick_dominated": False},
            {"conf_idx": 270, "b1": 266, "p": 268, "b2": 269, "direction": 1, "depth": 1.0,
             "quality_score": 92, "quality_grade": "A+", "quality_tier": "PLATINUM",
             "quality_label": "A+", "chart_gate_pass": True, "neck": 28000.0,
             "conf_close": 28001.0, "sim_pct": 0.1, "min_side_frac": 0.8, "outer_pct": 0.1,
             "span_bars": 10, "avg_wick": 0.1, "max_wick": 0.2, "wick_dominated": False},
        ]

    monkeypatch.setattr(qc, "fetch_frame", lambda s, tf: (frame, spec))
    monkeypatch.setattr(qc, "scan_quality", fake_quality)
    monkeypatch.setattr(qc.ST, "enumerate_structural_patterns", lambda *a, **kw: [])
    monkeypatch.setattr(qc, "causal_prefix_check", lambda *a, **kw: {"status": "PASS"})
    monkeypatch.setattr(qc, "simulate_outcome", lambda *a, **kw: {"status": "NO NEXT BAR"})
    args = SimpleNamespace(
        symbols=["MNQ=F"], universe="us", tfs="1m", lookback=12, last_hours=2.0,
        as_of=None, sr=False, focus=None, event_guard_minutes=0,
    )
    out = qc.run(args)
    assert out["last_hours"] == 2.0
    assert [r["decision_idx"] for r in out["rows"]] == [270]
    assert out["rows"][0]["quality"]["tier"] == "PLATINUM"


def _qualifying_row() -> dict:
    return {
        "symbol": "MNQ=F", "tf": "1m", "universe": "us", "zone": "ET",
        "unit": "USD/contract", "decision_idx": 270,
        "decision_ts": "2026-12-30T19:31:00+00:00",
        "time": "30 Dec 2026, 2:31 PM ET", "kind": "W", "side": 1,
        "quality": {"tier": "PLATINUM", "score": 92, "grade": "A+", "badge": "PLATINUM · 92/100 (A+)",
                    "chart_gate_pass": True},
        "structural": None, "depth": 10.75, "depth_atr": 1.61, "sr_context": "n/a",
        "outcomes": {m: {
            "entry": 28087.75, "stop": 28082.38, "target": 28098.50,
            "points": 10.75, "gross": 21.50, "net": 19.50,
            "exit": 28098.50,
            "exit_time_short": "30 Dec 2026, 4:00 PM ET",
            "exit_time": "30 Dec 2026, 4:00 PM ET", "status": "TARGET 1R",
        } for m in qc.OUTCOME_MODES},
        "gates": [], "rejection": None,
    }


def test_last_hours_and_telegram_charts_wiring_dedupe_and_v3_caption(monkeypatch):
    state = qc.wm_artifact_root() / "quick_check_chart_seen_test.json"
    state.unlink(missing_ok=True)
    monkeypatch.setattr(qc, "CHART_TELEGRAM_STATE", state)
    monkeypatch.setattr(qc, "telegram_ready", lambda: True)
    row = _qualifying_row()
    frames = {"MNQ=F|1m": _synthetic_frame(5)}
    out = _minimal_out()
    out["rows"] = [row]
    out["_frames"] = frames
    out["event_guard"] = qc.event_guard_status("30 Dec 2026, 1:20 PM ET", 0)
    seen_args = []

    def fake_run(args):
        seen_args.append(args)
        return out

    calls = []

    def fake_send_for_row(r, frame, caption, out_dir=None):
        calls.append((r, frame, caption))
        return True

    monkeypatch.setattr(qc, "run", fake_run)
    monkeypatch.setattr(qc, "telegram_chart", SimpleNamespace(send_for_row=fake_send_for_row))
    monkeypatch.setattr(sys, "argv", [
        "quick_check.py", "--universe", "all", "--last-hours", "2",
        "--telegram-charts", "--event-guard-minutes", "0", "--no-sr",
    ])
    assert qc.main() == 0
    assert seen_args[0].last_hours == 2.0
    assert seen_args[0].telegram_charts is True
    assert seen_args[0].universe == "all"
    assert len(calls) == 1
    assert calls[0][0] is row and calls[0][1] is frames["MNQ=F|1m"]
    caption = calls[0][2]
    adapted = qc.adapt_signal_for_alert(row, out)
    assert adapted["spot"] == 28087.75
    assert adapted["stop"] == 28082.38 and adapted["target"] == 28098.50
    assert not {"partial", "runner"} & adapted.keys()
    assert "*W · MNQ=F 1m · A+*" in caption and "`A+ 92`" in caption
    assert "────────────────────" in caption and "_Advisory · no orders_" in caption
    assert "REAL ₹" not in caption and "REAL PREMIUM UNAVAILABLE" not in caption
    for clutter in ("Δ", "IV", "OI", "S/R"):
        assert clutter not in caption
    assert "TGT 28098.50" in caption and "blended" not in caption
    assert "gross +$21.50" in caption and "net +$19.50" in caption
    saved = json.loads(state.read_text(encoding="utf-8"))
    assert len(saved["seen"]) == 1 and saved["seen"][0].startswith("chart|MNQ=F|1m|W|")

    again = qc.telegram_send_charts(out)
    assert again["sent"] == 0 and again["skipped"] == 1
    assert len(calls) == 1
    state.unlink(missing_ok=True)


def test_telegram_charts_empty_credentials_is_safe_noop(monkeypatch):
    monkeypatch.setattr(config, "TELEGRAM_CONFIG", {
        "enabled": False, "bot_token": "", "chat_id": "",
    }, raising=False)
    monkeypatch.setattr(qc, "telegram_chart", SimpleNamespace(
        send_for_row=lambda *a, **kw: (_ for _ in ()).throw(AssertionError("must not send"))
    ))
    out = _minimal_out()
    out["rows"] = [_qualifying_row()]
    res = qc.telegram_send_charts(out)
    assert res["sent"] == 0 and "disabled" in res["status"]


def test_telegram_charts_guard_suppresses_alerts_keeps_one_shot_rows(monkeypatch, capsys):
    out = _minimal_out()
    out["rows"] = [_qualifying_row()]
    out["_frames"] = {"MNQ=F|1m": _synthetic_frame(5)}
    out["event_guard"] = qc.event_guard_status("30 Dec 2026, 1:20 PM ET", 60)
    monkeypatch.setattr(qc, "run", lambda args: out)
    calls = []
    monkeypatch.setattr(qc, "telegram_chart", SimpleNamespace(
        send_for_row=lambda *a, **kw: calls.append(a) or True
    ))
    monkeypatch.setattr(sys, "argv", [
        "quick_check.py", "--universe", "all", "--last-hours", "2",
        "--as-of", "30 Dec 2026, 1:20 PM ET", "--telegram-charts", "--no-sr",
    ])
    assert qc.main() == 0
    assert len(calls) == 0
    assert out["event_guard"]["entry_alerts_suppressed"] is True
    assert out["telegram_charts"]["sent"] == 0
    assert "suppressed by EVENT GUARD" in out["telegram_charts"]["status"]
    printed = capsys.readouterr().out
    assert "EVENT GUARD: FLATTEN / NO NEW POSITIONS" in printed
    assert "UNIFIED RANKED TABLE" in printed and "MNQ=F" in printed


def test_standard_discarded_from_alert_qualification(monkeypatch):
    assert qc.QUALIFYING_QUALITY_TIERS == {"PLATINUM", "GOLD"}
    assert qc.QUALIFYING_STRUCTURAL_GRADES == {"PLATINUM", "GOLD", "EDGE", "APEX"}
    base = _qualifying_row()
    for tier, expected in [("PLATINUM", True), ("GOLD", True),
                           ("STANDARD", False), ("WEAK", False), ("REJECT", False)]:
        row = {**base, "quality": {**base["quality"], "tier": tier}, "structural": None}
        assert qc.row_qualifies(row) is expected
    for grade, expected in [("PLATINUM", True), ("GOLD", True), ("EDGE", True), ("APEX", True),
                            ("STANDARD", False), ("WEAK", False), ("FAILED", False)]:
        row = {**base, "quality": None,
               "structural": {"grade": grade, "edge_confluence": grade == "EDGE",
                              "apex_confluence": grade == "APEX"}}
        assert qc.row_qualifies(row) is expected

    state = qc.wm_artifact_root() / "quick_check_chart_seen_grade_audit_test.json"
    state.unlink(missing_ok=True)
    monkeypatch.setattr(qc, "CHART_TELEGRAM_STATE", state)
    monkeypatch.setattr(qc, "telegram_ready", lambda: True)
    pairs = [("PLATINUM", None), ("GOLD", None), ("STANDARD", None),
             (None, "EDGE"), (None, "APEX"), (None, "STANDARD")]
    rows = [{**base, "decision_idx": 270 + i,
             "decision_ts": f"2026-12-30T19:{31 + i:02d}:00+00:00",
             "quality": {"tier": qt, "score": 92, "grade": "A+"} if qt else None,
             "structural": {"grade": sg} if sg else None}
            for i, (qt, sg) in enumerate(pairs)]
    out = _minimal_out()
    out["rows"] = rows
    out["_frames"] = {f"{r['symbol']}|{r['tf']}": _synthetic_frame(5) for r in rows}
    sent = []
    monkeypatch.setattr(qc, "telegram_chart", SimpleNamespace(
        send_for_row=lambda r, f, c, out_dir=None: sent.append(r) or True
    ))
    res = qc.telegram_send_charts(out)
    assert res["sent"] == 4 and res["skipped"] == 0
    assert sent == [rows[0], rows[1], rows[3], rows[4]]
    state.unlink(missing_ok=True)


def test_geometry_depth_atr_floor_excludes_below_1x_atr(monkeypatch):
    assert qc.GEOMETRY_MIN_DEPTH_ATR == 1.0
    base = _qualifying_row()
    for depth_atr, expected in [(0.8, False), (0.99, False), (1.0, True), (1.07, True), (1.68, True)]:
        row = {**base, "depth_atr": depth_atr,
               "structural": {"grade": "PLATINUM", "depth_atr": depth_atr}}
        assert qc.row_qualifies(row) is expected
    # No verified causal ATR => fail closed (no alert).
    assert qc.row_qualifies({**base, "depth_atr": None, "structural": None}) is False

    state = qc.wm_artifact_root() / "quick_check_chart_seen_floor_test.json"
    state.unlink(missing_ok=True)
    monkeypatch.setattr(qc, "CHART_TELEGRAM_STATE", state)
    monkeypatch.setattr(qc, "telegram_ready", lambda: True)
    rows = [{**base, "decision_idx": 270 + i,
             "decision_ts": f"2026-12-30T19:{31 + i:02d}:00+00:00",
             "depth_atr": d, "structural": {"grade": "PLATINUM", "depth_atr": d}}
            for i, d in enumerate((0.8, 1.0, 1.61, 1.78))]
    out = _minimal_out()
    out["rows"] = rows
    out["_frames"] = {f"{r['symbol']}|{r['tf']}": _synthetic_frame(5) for r in rows}
    sent = []
    monkeypatch.setattr(qc, "telegram_chart", SimpleNamespace(
        send_for_row=lambda r, f, c, out_dir=None: sent.append(r) or True
    ))
    res = qc.telegram_send_charts(out)
    assert res["sent"] == 3 and res["skipped"] == 0
    assert sent == [rows[1], rows[2], rows[3]]
    state.unlink(missing_ok=True)


@pytest.mark.parametrize("flag,result_key", [
    ("--telegram", "telegram"),
    ("--telegram-charts", "telegram_charts"),
])
def test_until_suppresses_alert_side_effects_when_guard_is_inactive(
    monkeypatch, flag, result_key,
):
    out = _minimal_out()
    monkeypatch.setattr(qc, "run", lambda args: out)
    monkeypatch.setattr(qc, "parse_until", lambda text: pd.Timestamp("2020-01-01T00:00:00Z"))
    calls = []
    monkeypatch.setattr(
        qc, "telegram_send_qualifying",
        lambda result: calls.append("telegram") or {"status": "ok", "sent": 1, "skipped": 0},
    )
    monkeypatch.setattr(
        qc, "telegram_send_charts",
        lambda result: calls.append("charts") or {"status": "ok", "sent": 1, "skipped": 0},
    )
    monkeypatch.setattr(sys, "argv", [
        "quick_check.py", "--event-guard-minutes", "0", flag,
        "--loop", "300", "--until", "00:00 IST", "--no-sr",
    ])

    assert qc.main() == 0
    assert calls == []
    assert "UNTIL" in out[result_key]["status"]


def test_telegram_dedupe_key_includes_decision_timestamp(monkeypatch):
    seen = set()
    monkeypatch.setattr(qc, "telegram_ready", lambda: True)
    monkeypatch.setattr(qc, "load_seen", lambda *a, **kw: set(seen))

    def save_seen(values, *a, **kw):
        seen.clear()
        seen.update(values)

    monkeypatch.setattr(qc, "save_seen", save_seen)
    import live_nifty_sensex as monitor
    import trading.telegram_notifier as notifier
    monkeypatch.setattr(monitor, "format_signal_alert", lambda signal: "alert")
    cooldown_keys = []
    monkeypatch.setattr(
        notifier, "send_alert",
        lambda message, **kw: cooldown_keys.append(kw["cooldown_key"]) or True,
    )
    timestamps = ("2026-12-30T19:31:00+00:00", "2026-12-31T19:31:00+00:00")
    rows = []
    for timestamp in timestamps:
        row = _qualifying_row()
        row["decision_ts"] = timestamp
        rows.append(row)
    out = _minimal_out()
    out["rows"] = rows

    result = qc.telegram_send_qualifying(out)

    assert result["sent"] == 2 and result["skipped"] == 0
    assert len(cooldown_keys) == len(set(cooldown_keys)) == 2
    assert all(timestamp in key for timestamp, key in zip(timestamps, cooldown_keys))
