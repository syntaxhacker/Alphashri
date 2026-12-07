"""Historical NIFTY arming: Python parity with the frontend score + event filter.

Golden cases are ported one-for-one from
``src/pages/report/niftyPreMove.test.ts``; the event tests pin the
2-consecutive-read + 10-minute-cooldown contract from ``effectsReplay.ts``.
"""

from __future__ import annotations

import json
import os

import pytest

from api.reports_api import nifty_arming


def _points() -> list[dict]:
    """Port of the frontend fixture: 13:12-13:18, put writing then calls bid."""
    out: list[dict] = []
    ce_oi = 100_000_000
    pe_oi = 100_000_000
    ce_prem = 130.0
    pe_prem = 95.0
    for i in range(37):
        minute = 12 + i // 6
        second = (i % 6) * 10
        t = f"2026-10-26T13:{minute:02d}:{second:02d}+05:30"
        if i < 24:
            pe_oi += 50_000
            pe_prem -= 0.15
        else:
            ce_oi += 50_000
            ce_prem += 1.5
        out.append({
            "t": t,
            "ce": ce_oi,
            "pe": pe_oi,
            "spot": 22_613 + i * 0.5,
            "cePrem": ce_prem,
            "pePrem": pe_prem,
        })
    return out


def _input(**over) -> dict:
    base = {
        "points": _points(),
        "rows": [
            {"t": "13:13", "net_gex": -30},
            {"t": "13:14", "net_gex": -20},
            {"t": "13:15", "net_gex": -10},
            {"t": "13:16", "net_gex": 5},
            {"t": "13:17", "net_gex": 12},
            {"t": "13:18", "net_gex": 20},
        ],
        "pressure": {"lastRatio": 1.6, "last3Ratio": 1.9},
        "regime": {"iv": 22.9, "rv": 18.5},
    }
    base.update(over)
    return base


def _score_call_cover(prem_step: float) -> dict:
    pts = []
    for i, point in enumerate(_points()):
        if i < 24:
            pts.append(point)
        else:
            pts.append({
                **point,
                "ce": point["ce"] - (i - 23) * 100_000,
                "cePrem": (point["cePrem"] or 0) + (i - 23) * prem_step,
            })
    return nifty_arming.score_pre_move(
        points=pts, rows=[], pressure=None, regime={"iv": 15, "rv": 15})


def _keys(result: dict) -> list[str]:
    return [component["key"] for component in result["components"]]


class TestScorePreMoveGolden:
    def test_1319_setup_arms_on_the_positioning_sequence(self):
        result = nifty_arming.score_pre_move(**_input())
        keys = _keys(result)
        for key in ("put-writing", "call-build", "call-premium", "gex", "rvol", "iv-rich"):
            assert key in keys
        # positives 2+2+1+1+1 = 7; iv-rich -2 badge excluded -> 7 -> armed
        assert result["score"] == 7
        assert result["max"] == 11
        assert result["state"] == "armed"
        assert "puts sold" in result["reasons"]
        assert "calls bought" in result["reasons"]

    def test_iv_rich_badge_never_changes_the_score(self):
        rich = nifty_arming.score_pre_move(**_input())
        cheap = nifty_arming.score_pre_move(
            **_input(regime={"iv": 17, "rv": 18.5}))
        assert rich["score"] == cheap["score"]
        assert rich["state"] == cheap["state"]
        assert "iv-rich" in _keys(rich)
        assert "iv-rich" not in _keys(cheap)

    def test_positives_six_arms_five_is_watch_penalty_never_subtracts(self):
        six = nifty_arming.score_pre_move(
            **_input(rows=[], regime={"iv": 22.9, "rv": 18.5}))
        assert "iv-rich" in _keys(six)
        assert six["score"] == 6
        assert six["state"] == "armed"
        five = nifty_arming.score_pre_move(**_input(
            rows=[], pressure={"lastRatio": 0.8, "last3Ratio": 0.8},
            regime={"iv": 22.9, "rv": 18.5}))
        assert "iv-rich" in _keys(five)
        assert five["score"] == 5
        assert five["state"] == "watch"

    def test_a_flat_tape_is_quiet(self):
        flat = [{**p, "ce": 100_000_000, "pe": 100_000_000,
                 "cePrem": 130.0, "pePrem": 95.0} for p in _points()]
        result = nifty_arming.score_pre_move(
            **_input(points=flat, rows=[], pressure={"lastRatio": 0.8, "last3Ratio": 0.7}))
        assert result["state"] == "quiet"
        assert result["score"] == 0

    def test_put_writing_plus_volume_alone_is_watch(self):
        result = nifty_arming.score_pre_move(**_input(
            points=_points()[:25], rows=[],
            pressure={"lastRatio": 1.9, "last3Ratio": 1.9}, regime=None))
        assert result["score"] >= 3
        assert result["state"] == "watch"

    def test_needs_enough_history_to_say_anything(self):
        assert nifty_arming.score_pre_move(points=_points()[:4])["state"] == "quiet"


class TestScoreCallCover:
    def test_arms_when_ce_oi_falls_while_premium_is_bid(self):
        result = _score_call_cover(0.2)
        assert "call-cover" in _keys(result)
        assert "calls covered" in result["reasons"]
        assert result["score"] >= 4

    def test_no_covering_when_the_premium_also_falls(self):
        result = _score_call_cover(-2.0)
        assert "call-cover" not in _keys(result)


# ---------------------------------------------------------------------------
# event filter (2 consecutive armed reads + 10-minute cooldown)
# ---------------------------------------------------------------------------

def _stamp(seconds_from_0915: int) -> str:
    total = (9 * 60 + 15) * 60 + seconds_from_0915
    hour, remainder = divmod(total, 3600)
    minute, second = divmod(remainder, 60)
    return f"2026-11-30T{hour:02d}:{minute:02d}:{second:02d}+05:30"


def _flag_points(flags: list[bool]) -> list[dict]:
    return [
        {"t": _stamp(i * 10), "ce": 1.0, "pe": 1.0, "spot": 23000.0,
         "cePrem": 100.0, "pePrem": 100.0, "arm": flag}
        for i, flag in enumerate(flags)
    ]


@pytest.fixture
def fake_score(monkeypatch):
    """Score driven by an ``arm`` flag on the newest point (event logic only)."""
    def _score(points, rows=None, pressure=None, regime=None):
        armed = bool(points[-1].get("arm"))
        return {
            "score": 5 if armed else 1,
            "max": 11,
            "state": "armed" if armed else "quiet",
            "components": [],
            "reasons": ["test armed"] if armed else [],
        }
    monkeypatch.setattr(nifty_arming, "score_pre_move", _score)
    return _score


class TestArmingEvents:
    def test_single_armed_point_is_not_an_event(self, fake_score):
        assert nifty_arming.arming_events(_flag_points([True]), []) == []

    def test_two_consecutive_armed_points_emit_one_event(self, fake_score):
        events = nifty_arming.arming_events(_flag_points([True, True]), [])
        assert len(events) == 1
        event = events[0]
        assert event["id"] == "arm:2026-11-30:09:15:10"
        assert event["date"] == "2026-11-30"
        assert event["score"] == 5 and event["max"] == 11
        assert event["phase"] == "historical"
        assert event["reasons"] == ["test armed"]

    def test_cooldown_suppresses_a_second_pair(self, fake_score):
        flags = [True, True, False, True, True]
        assert len(nifty_arming.arming_events(_flag_points(flags), [])) == 1

    def test_non_consecutive_armed_points_do_not_emit(self, fake_score):
        assert nifty_arming.arming_events(_flag_points([True, False, True]), []) == []

    def test_out_of_session_points_are_excluded(self, fake_score):
        inside = _flag_points([True, True])
        before = [{"t": "2026-11-30T09:14:50+05:30", "ce": 1.0, "pe": 1.0,
                   "spot": 23000.0, "cePrem": 100.0, "pePrem": 100.0, "arm": True}]
        after = [{"t": "2026-11-30T15:31:00+05:30", "ce": 1.0, "pe": 1.0,
                  "spot": 23000.0, "cePrem": 100.0, "pePrem": 100.0, "arm": True}]
        assert nifty_arming.arming_events(before + after, []) == []
        assert len(nifty_arming.arming_events(inside + after, [])) == 1

    def test_tape_prefix_only_includes_rows_up_to_the_point(self, fake_score, monkeypatch):
        captured: list[int] = []

        def _score(points, rows=None, pressure=None, regime=None):
            captured.append(len(rows or []))
            return {"score": 5, "max": 11, "state": "armed",
                    "components": [], "reasons": ["x"]}

        monkeypatch.setattr(nifty_arming, "score_pre_move", _score)
        points = _flag_points([True, True])
        tape = [
            {"t": "2026-11-30T09:15:05+05:30", "spot": 23000.0},
            {"t": "2026-11-30T09:15:15+05:30", "spot": 23001.0},
            {"t": "2026-11-30T09:15:25+05:30", "spot": 23002.0},
        ]
        events = nifty_arming.arming_events(points, tape)
        assert len(events) == 1
        # 09:15:00 sees no row; 09:15:10 sees the 09:15:05 row only.
        assert captured == [0, 1]


# ---------------------------------------------------------------------------
# persistence + real-score integration
# ---------------------------------------------------------------------------

class TestPersistence:
    def test_writer_is_idempotent_and_leaves_other_dates_alone(self, tmp_path, monkeypatch):
        monkeypatch.setattr(nifty_arming, "ARMING_DIR", tmp_path / "nifty_arming")
        other = nifty_arming.write_events("2026-11-28", [{"id": "keep"}])
        first = [{"id": "a", "t": "2026-11-30T10:00:00+05:30"}]
        second = [{"id": "b", "t": "2026-11-30T10:10:00+05:30"}]
        nifty_arming.write_events("2026-11-30", first)
        nifty_arming.write_events("2026-11-30", second)
        assert nifty_arming.read_events("2026-11-30") == second
        assert nifty_arming.read_events("2026-11-28") == [{"id": "keep"}]
        assert other.exists()

    def test_reader_skips_corrupt_lines(self, tmp_path, monkeypatch):
        monkeypatch.setattr(nifty_arming, "ARMING_DIR", tmp_path)
        path = nifty_arming.events_path("2026-11-30")
        path.write_text(
            json.dumps({"id": "ok", "t": "2026-11-30T10:00:00+05:30"}) + "\n"
            + "{not json}\n"
            + json.dumps({"id": "ok2", "t": "2026-11-30T10:10:00+05:30"}) + "\n"
        )
        assert [e["id"] for e in nifty_arming.read_events("2026-11-30")] == ["ok", "ok2"]

    def test_validate_flags_duplicates_scores_and_order(self):
        events = [
            {"id": "arm:2026-11-30:10:00:00", "t": "2026-11-30T10:00:00+05:30",
             "score": 5},
            {"id": "arm:2026-11-30:10:00:00", "t": "2026-11-30T10:00:00+05:30",
             "score": 14},
            {"id": "arm:2026-11-30:09:50:00", "t": "2026-11-30T09:50:00+05:30",
             "score": 5},
            {"id": "arm:2026-11-30:09:40:00", "t": "2026-11-30T09:40:00+05:30",
             "score": 5},
        ]
        errors = nifty_arming.validate_events(events, "2026-11-30")
        assert any("duplicate id" in e for e in errors)
        assert any("score outside" in e for e in errors)
        assert any("chronological" in e for e in errors)

    def test_real_golden_points_produce_a_valid_event(self, tmp_path, monkeypatch):
        monkeypatch.setattr(nifty_arming, "ARMING_DIR", tmp_path)
        volumes = [1_000_000, 2_000_000, 3_000_000, 4_000_000,
                   10_000_000, 16_000_000]
        gex_values = [-30, -20, -10, 5, 12, 20]
        tape = [
            {"t": f"2026-10-26T13:{minute:02d}:00+05:30", "spot": 22_613.0,
             "ce_vol": volume, "pe_vol": volume, "net_gex": gex}
            for minute, volume, gex in zip((13, 14, 15, 16, 17, 18),
                                           volumes, gex_values)
        ]
        events = nifty_arming.arming_events(
            _points(), tape, {"iv": 22.9, "rv": 18.5})
        assert events, "golden 13:19 setup must arm on two consecutive reads"
        assert nifty_arming.validate_events(events, "2026-10-26") == []
        nifty_arming.write_events("2026-10-26", events)
        assert nifty_arming.read_events("2026-10-26") == events


# ---------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------

def _golden_tape() -> list[dict]:
    volumes = [1_000_000, 2_000_000, 3_000_000, 4_000_000, 10_000_000, 16_000_000]
    gex_values = [-30, -20, -10, 5, 12, 20]
    return [
        {"t": f"2026-10-26T13:{minute:02d}:00+05:30", "spot": 22_613.0,
         "ce_vol": volume, "pe_vol": volume, "net_gex": gex}
        for minute, volume, gex in zip((13, 14, 15, 16, 17, 18),
                                       volumes, gex_values)
    ]


def _write_recorded_day(root, date_str: str = "2026-10-26") -> None:
    """Write the golden point set as real chain10s snapshots + a tape file."""
    chain_dir = root / "nifty_chain10s"
    chain_dir.mkdir(parents=True, exist_ok=True)
    # summarise_snapshots picks one reference strike from the newest spot.
    strike = float(round((22_613 + 36 * 0.5) / 50) * 50)
    with open(chain_dir / f"{date_str}.jsonl", "w") as fh:
        for point in _points():
            snapshot = {
                "t": point["t"],
                "spot": point["spot"],
                # [strike, ceLtp, ceOi, ceVol, peLtp, peOi, peVol]
                "rows": [[strike, point["cePrem"], point["ce"], 0,
                          point["pePrem"], point["pe"], 0]],
            }
            fh.write(json.dumps(snapshot) + "\n")
    tape_dir = root / "nifty_tape"
    tape_dir.mkdir(parents=True, exist_ok=True)
    with open(tape_dir / f"{date_str}.jsonl", "w") as fh:
        for row in _golden_tape():
            fh.write(json.dumps(row) + "\n")


class TestPersistForDate:
    def test_writes_events_derived_from_recorded_data(self, tmp_path):
        _write_recorded_day(tmp_path)
        count = nifty_arming.persist_arming_for_date("2026-10-26", data_root=tmp_path)
        events = nifty_arming.read_events("2026-10-26", data_root=tmp_path)
        assert count == len(events) > 0
        assert nifty_arming.validate_events(events, "2026-10-26") == []
        assert all(event["score"] >= nifty_arming.PREMOVE_ARMED for event in events)
        assert all(event["id"].startswith("arm:2026-10-26:") for event in events)
        assert nifty_arming.events_path("2026-10-26", data_root=tmp_path).exists()

    def test_unchanged_data_is_not_rewritten(self, tmp_path):
        _write_recorded_day(tmp_path)
        path = nifty_arming.events_path("2026-10-26", data_root=tmp_path)
        first = nifty_arming.persist_arming_for_date("2026-10-26", data_root=tmp_path)
        assert first > 0
        before = path.read_bytes()
        # Pin an obviously old mtime: a rewrite would move it.
        old_ns = path.stat().st_mtime_ns - 10_000_000_000
        os.utime(path, ns=(old_ns, old_ns))
        second = nifty_arming.persist_arming_for_date("2026-10-26", data_root=tmp_path)
        assert second == first
        assert path.read_bytes() == before
        assert path.stat().st_mtime_ns == old_ns

    def test_empty_points_never_truncates_existing_events(self, tmp_path):
        root = tmp_path
        existing = [{"id": "arm:2026-10-26:10:00:00", "date": "2026-10-26",
                     "t": "2026-10-26T10:00:00+05:30", "score": 6, "max": 11,
                     "reasons": [], "spot": 22613.0, "phase": "historical"}]
        nifty_arming.write_events("2026-10-26", existing, data_root=root)
        (root / "nifty_chain10s").mkdir(parents=True, exist_ok=True)
        (root / "nifty_chain10s" / "2026-10-26.jsonl").write_text("")
        (root / "nifty_tape").mkdir(parents=True, exist_ok=True)
        (root / "nifty_tape" / "2026-10-26.jsonl").write_text("")
        assert nifty_arming.persist_arming_for_date("2026-10-26", data_root=root) == 0
        assert nifty_arming.read_events("2026-10-26", data_root=root) == existing

    def test_missing_recordings_return_zero_without_a_file(self, tmp_path):
        assert nifty_arming.persist_arming_for_date("2026-10-26", data_root=tmp_path) == 0
        assert not nifty_arming.events_path("2026-10-26", data_root=tmp_path).exists()

    def test_corrupt_existing_file_is_rewritten(self, tmp_path):
        _write_recorded_day(tmp_path)
        path = nifty_arming.events_path("2026-10-26", data_root=tmp_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("{not json}\n")
        count = nifty_arming.persist_arming_for_date("2026-10-26", data_root=tmp_path)
        events = nifty_arming.read_events("2026-10-26", data_root=tmp_path)
        assert count == len(events) > 0
        assert nifty_arming.validate_events(events, "2026-10-26") == []


class TestArmingEndpoint:
    def test_missing_file_returns_empty(self, auth_client, monkeypatch, tmp_path):
        monkeypatch.setattr(nifty_arming, "ARMING_DIR", tmp_path)
        response = auth_client.get("/api/reports/nifty/arming?date=2026-11-30")
        assert response.status_code == 200
        assert response.json() == {"date": "2026-11-30", "count": 0, "events": []}

    def test_returns_written_events(self, auth_client, monkeypatch, tmp_path):
        monkeypatch.setattr(nifty_arming, "ARMING_DIR", tmp_path)
        events = [
            {"id": f"arm:2026-11-30:10:{i:02d}:00", "date": "2026-11-30",
             "t": f"2026-11-30T10:{i:02d}:00+05:30", "score": 5, "max": 11,
             "reasons": ["puts sold"], "spot": 23000.0, "phase": "historical"}
            for i in range(3)
        ]
        nifty_arming.write_events("2026-11-30", events)
        response = auth_client.get(
            "/api/reports/nifty/arming?date=2026-11-30&limit=2")
        assert response.status_code == 200
        body = response.json()
        assert body["date"] == "2026-11-30"
        assert body["count"] == 3
        assert body["events"] == events[-2:]

    def test_requires_auth(self, monkeypatch, tmp_path):
        from fastapi.testclient import TestClient
        from api_server_fastapi import app

        monkeypatch.setattr(nifty_arming, "ARMING_DIR", tmp_path)
        client = TestClient(app)
        try:
            response = client.get("/api/reports/nifty/arming?date=2026-11-30")
        finally:
            client.close()
        assert response.status_code == 401
