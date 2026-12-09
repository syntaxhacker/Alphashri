"""Historical NIFTY arming: Python parity with the frontend score + event filter.

Golden cases are ported one-for-one from
``src/pages/report/niftyPreMove.test.ts``; the event tests pin the T4 spell
trigger (dip tolerance 3, 10-minute cooldown) from ``effectsReplay.ts`` plus
the 2m-delta hysteresis and the display-only ignition flag.
"""

from __future__ import annotations

import json
import os

import pytest

from api.reports_api import nifty_arming

pytestmark = pytest.mark.unit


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

    def test_gex_rising_without_a_flip_earns_no_point(self):
        # Arming-outcomes backtest: a plain rise underperformed its absence
        # (15m hit 49.4% with vs 55.1% without); only a fresh flip scores.
        rows = [{"t": f"13:1{i}", "net_gex": value}
                for i, value in enumerate((5, 15, 25, 35, 45, 55))]
        result = nifty_arming.score_pre_move(**_input(rows=rows))
        assert "gex" not in _keys(result)
        assert "GEX rising" not in result["reasons"]

    def test_gex_fresh_flip_still_scores(self):
        result = nifty_arming.score_pre_move(**_input())
        gex = next(c for c in result["components"] if c["key"] == "gex")
        assert gex["label"] == "GEX flipped positive"
        assert gex["points"] == 1


def _down_points(mode: str = "sold") -> list[dict]:
    """Port of the frontend downside fixture: put premium bid throughout;
    after sample 24 call OI moves by ``mode`` with the call premium falling
    (``sold``/``unwound``) or rising (``sold-prem-up``)."""
    out: list[dict] = []
    ce_oi = 100_000_000
    pe_oi = 100_000_000
    ce_prem = 130.0
    pe_prem = 95.0
    for i in range(37):
        minute = 12 + i // 6
        second = (i % 6) * 10
        t = f"2026-10-26T13:{minute:02d}:{second:02d}+05:30"
        pe_oi += 50_000
        pe_prem += 0.3
        if i >= 24:
            ce_oi += -50_000 if mode == "unwound" else 50_000
            ce_prem += 1.5 if mode == "sold-prem-up" else -1.0
        out.append({
            "t": t,
            "ce": ce_oi,
            "pe": pe_oi,
            "spot": 22_613 + i * 0.5,
            "cePrem": ce_prem,
            "pePrem": pe_prem,
        })
    return out


def _down_input(**over) -> dict:
    base = {
        "points": _down_points(),
        "rows": [
            {"t": "13:13", "net_gex": 30},
            {"t": "13:14", "net_gex": 20},
            {"t": "13:15", "net_gex": 10},
            {"t": "13:16", "net_gex": -5},
            {"t": "13:17", "net_gex": -12},
            {"t": "13:18", "net_gex": -20},
        ],
        "pressure": {"lastRatio": 1.6, "last3Ratio": 1.9},
        "regime": {"iv": 22.9, "rv": 18.5},
    }
    base.update(over)
    return base


class TestScorePreMoveDownGolden:
    def test_anchor_equivalent_case_arms_at_seven(self):
        result = nifty_arming.score_pre_move_down(**_down_input())
        keys = _keys(result)
        for key in ("put-buying", "calls-sold", "puts-bid", "gex", "rvol"):
            assert key in keys
        # positives 2+2+1+1+1 = 7 (the 2026-12-07 12:18:30 shape) -> armed
        assert result["score"] == 7
        assert result["max"] == 11
        assert result["state"] == "armed"
        assert "puts bought" in result["reasons"]
        assert "calls sold" in result["reasons"]
        assert "puts bid" in result["reasons"]

    def test_positives_six_arms_five_is_watch_no_iv_rich_badge(self):
        six = nifty_arming.score_pre_move_down(**_down_input(rows=[]))
        assert six["score"] == 6
        assert six["state"] == "armed"
        five = nifty_arming.score_pre_move_down(**_down_input(
            rows=[], pressure={"lastRatio": 0.8, "last3Ratio": 0.8}))
        assert five["score"] == 5
        assert five["state"] == "watch"
        for result in (six, five):
            assert "iv-rich" not in _keys(result)
            assert all(c["points"] > 0 for c in result["components"])
            assert result["reasons"] == [c["label"] for c in result["components"]]

    def test_calls_unwound_when_ce_oi_falls_while_premium_falls(self):
        result = nifty_arming.score_pre_move_down(
            points=_down_points("unwound"), rows=[], pressure=None, regime=None)
        assert "calls-unwound" in _keys(result)
        assert "calls unwound" in result["reasons"]
        assert "calls-sold" not in _keys(result)

    def test_calls_sold_not_awarded_when_premium_rises(self):
        result = nifty_arming.score_pre_move_down(
            points=_down_points("sold-prem-up"), rows=[], pressure=None, regime=None)
        assert "calls-sold" not in _keys(result)

    def test_flat_tape_and_short_history_are_quiet(self):
        flat = [{**p, "ce": 100_000_000, "pe": 100_000_000, "spot": 22_613.0,
                 "cePrem": 130.0, "pePrem": 95.0} for p in _down_points()]
        result = nifty_arming.score_pre_move_down(**_down_input(
            points=flat, rows=[], pressure={"lastRatio": 0.8, "last3Ratio": 0.7}))
        assert result["state"] == "quiet"
        assert result["score"] == 0
        assert nifty_arming.score_pre_move_down(points=_down_points()[:4])["state"] == "quiet"

    def test_gex_falling_without_a_flip_earns_no_point(self):
        # Arming-outcomes backtest: a plain fall on down events was a
        # negative predictor (42.3% 15m hit, -1.51 mean); only a flip scores.
        rows = [{"t": f"13:1{i}", "net_gex": value}
                for i, value in enumerate((-5, -15, -25, -35, -45, -55))]
        result = nifty_arming.score_pre_move_down(**_down_input(rows=rows))
        assert "gex" not in _keys(result)
        assert "GEX falling" not in result["reasons"]

    def test_gex_fresh_flip_still_scores_down(self):
        result = nifty_arming.score_pre_move_down(**_down_input())
        gex = next(c for c in result["components"] if c["key"] == "gex")
        assert gex["label"] == "GEX flipped negative"
        assert gex["points"] == 1


def _hyst_points(ce_prem_step: float = 0.25, pe_prem_step: float = -0.25) -> list[dict]:
    """Port of the frontend hysteresis fixture: OI Δ2m enters ≤-500k around
    sample 30, recovers to -300k by sample 36 (held), jumps back at 42 (exit)."""
    oi = ([100_000_000] * 24
          + [99_900_000, 99_750_000, 99_650_000, 99_550_000, 99_480_000,
             99_420_000, 99_400_000]
          + [99_450_000, 99_500_000, 99_550_000, 99_580_000, 99_590_000,
             99_600_000]
          + [99_600_000] * 5 + [100_000_000])
    return [
        {"t": f"2026-10-26T13:{i // 6:02d}:{(i % 6) * 10:02d}+05:30",
         "ce": value, "pe": value, "spot": 22_613.0,
         "cePrem": 130.0 + i * ce_prem_step, "pePrem": 95.0 + i * pe_prem_step}
        for i, value in enumerate(oi)
    ]


class TestHysteresis:
    def test_call_cover_held_at_minus_300k_then_exits(self):
        pts = _hyst_points()
        held = nifty_arming.score_pre_move(
            points=pts[:37], rows=[], pressure=None, regime=None)
        assert "call-cover" in _keys(held)
        exited = nifty_arming.score_pre_move(
            points=pts, rows=[], pressure=None, regime=None)
        assert "call-cover" not in _keys(exited)

    def test_put_unwind_held_at_minus_300k_then_exits(self):
        pts = _hyst_points()
        held = nifty_arming.score_pre_move(
            points=pts[:37], rows=[], pressure=None, regime=None)
        assert "put-unwind" in _keys(held)
        exited = nifty_arming.score_pre_move(
            points=pts, rows=[], pressure=None, regime=None)
        assert "put-unwind" not in _keys(exited)

    def test_down_calls_unwound_held_then_exits(self):
        pts = _hyst_points(-0.25, -0.25)
        held = nifty_arming.score_pre_move_down(
            points=pts[:37], rows=[], pressure=None, regime=None)
        assert "calls-unwound" in _keys(held)
        exited = nifty_arming.score_pre_move_down(
            points=pts, rows=[], pressure=None, regime=None)
        assert "calls-unwound" not in _keys(exited)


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


def _flag_points(flags: list[bool], spots: list[float] | None = None) -> list[dict]:
    return [
        {"t": _stamp(i * 10), "ce": 1.0, "pe": 1.0,
         "spot": spots[i] if spots is not None else 23000.0,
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
        assert event["side"] == "up"
        assert event["reasons"] == ["test armed"]
        assert event["ignition"] is False

    def test_one_event_per_spell_even_after_a_dip(self, fake_score):
        flags = [True, True, False, True, True]
        assert len(nifty_arming.arming_events(_flag_points(flags), [])) == 1

    def test_two_point_dip_merges_spell_and_fires_on_second_armed_point(self, fake_score):
        events = nifty_arming.arming_events(
            _flag_points([True, False, False, True]), [])
        assert len(events) == 1
        assert events[0]["t"] == _stamp(30)

    def test_four_point_dip_splits_the_spell(self, fake_score):
        flags = [True, False, False, False, False, True]
        assert nifty_arming.arming_events(_flag_points(flags), []) == []
        events = nifty_arming.arming_events(_flag_points(flags + [True]), [])
        assert len(events) == 1
        assert events[0]["t"] == _stamp(60)

    def test_spell_completing_inside_cooldown_fires_at_the_expiry_point(self, fake_score):
        # Spell 1 fires at +10s. A fresh spell (4-point dip splits) reaches its
        # 2nd armed point at +70s, inside the 10m cooldown, and stays armed:
        # it must fire at the first point at/after cooldown expiry (+610s,
        # the 2026-12-07 14:45 pattern) instead of being discarded.
        flags = [True, True] + [False] * 4 + [True] * 56
        events = nifty_arming.arming_events(_flag_points(flags), [])
        assert [event["t"] for event in events] == [_stamp(10), _stamp(610)]

    def test_ignition_flagged_at_plus_10pts_over_3m_not_below(self, fake_score):
        fast = nifty_arming.arming_events(
            _flag_points([True, True], spots=[23000.0, 23015.0]), [])
        assert fast[0]["ignition"] is True
        slow = nifty_arming.arming_events(
            _flag_points([True, True], spots=[23000.0, 23005.0]), [])
        assert slow[0]["ignition"] is False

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


@pytest.fixture
def fake_down_score(monkeypatch):
    """Downside score driven by an ``arm`` flag on the newest point."""
    def _score(points, rows=None, pressure=None, regime=None):
        armed = bool(points[-1].get("arm"))
        return {
            "score": 6 if armed else 1,
            "max": 11,
            "state": "armed" if armed else "quiet",
            "components": [],
            "reasons": ["test armed down"] if armed else [],
        }
    monkeypatch.setattr(nifty_arming, "score_pre_move_down", _score)
    return _score


class TestArmingEventsDown:
    def test_single_armed_point_is_not_an_event(self, fake_down_score):
        assert nifty_arming.arming_events_down(_flag_points([True]), []) == []

    def test_two_consecutive_armed_points_emit_one_down_event(self, fake_down_score):
        events = nifty_arming.arming_events_down(_flag_points([True, True]), [])
        assert len(events) == 1
        event = events[0]
        assert event["side"] == "down"
        assert event["id"] == "arm:2026-11-30:09:15:10:down"
        assert event["date"] == "2026-11-30"
        assert event["score"] == 6 and event["max"] == 11
        assert event["reasons"] == ["test armed down"]

    def test_cooldown_suppresses_a_second_pair(self, fake_down_score):
        flags = [True, True, False, True, True]
        assert len(nifty_arming.arming_events_down(_flag_points(flags), [])) == 1

    def test_two_point_dip_merges_down_spell(self, fake_down_score):
        events = nifty_arming.arming_events_down(
            _flag_points([True, False, False, True]), [])
        assert len(events) == 1
        assert events[0]["side"] == "down"
        assert events[0]["t"] == _stamp(30)

    def test_ignition_flagged_at_minus_10pts_over_3m_not_below(self, fake_down_score):
        fast = nifty_arming.arming_events_down(
            _flag_points([True, True], spots=[23015.0, 23000.0]), [])
        assert fast[0]["ignition"] is True
        slow = nifty_arming.arming_events_down(
            _flag_points([True, True], spots=[23005.0, 23000.0]), [])
        assert slow[0]["ignition"] is False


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

    def test_validate_tolerates_ignition_field_and_rejects_non_boolean(self):
        event = {"id": "arm:2026-11-30:10:00:00",
                 "t": "2026-11-30T10:00:00+05:30", "score": 6, "ignition": True}
        assert nifty_arming.validate_events([event], "2026-11-30") == []
        bad = {**event, "ignition": "yes"}
        errors = nifty_arming.validate_events([bad], "2026-11-30")
        assert any("ignition" in e for e in errors)

    def test_validate_accepts_missing_side_as_up_and_rejects_bad_side(self):
        legacy = {"id": "arm:2026-11-30:10:00:00",
                  "t": "2026-11-30T10:00:00+05:30", "score": 6}
        assert nifty_arming.validate_events([legacy], "2026-11-30") == []
        down = {**legacy, "id": "arm:2026-11-30:10:00:00:down", "side": "down"}
        assert nifty_arming.validate_events([legacy, down], "2026-11-30") == []
        bad = {**legacy, "side": "sideways"}
        errors = nifty_arming.validate_events([bad], "2026-11-30")
        assert any("bad side" in e for e in errors)

    def test_reader_passes_legacy_events_through_without_injecting_side(
            self, tmp_path, monkeypatch):
        monkeypatch.setattr(nifty_arming, "ARMING_DIR", tmp_path)
        legacy = [{"id": "arm:2026-11-30:10:00:00",
                   "t": "2026-11-30T10:00:00+05:30", "score": 6}]
        nifty_arming.write_events("2026-11-30", legacy)
        read_back = nifty_arming.read_events("2026-11-30")
        assert read_back == legacy
        assert "side" not in read_back[0]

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
        # No points -> nothing computed (None, not a computed 0); the caller
        # must not cache the chain mtime, and the existing file is untouched.
        assert nifty_arming.persist_arming_for_date("2026-10-26", data_root=root) is None
        assert nifty_arming.read_events("2026-10-26", data_root=root) == existing

    def test_missing_recordings_return_none_without_a_file(self, tmp_path):
        assert nifty_arming.persist_arming_for_date("2026-10-26", data_root=tmp_path) is None
        assert not nifty_arming.events_path("2026-10-26", data_root=tmp_path).exists()

    def test_computed_empty_events_clear_stale_file(self, tmp_path, monkeypatch):
        # Points are present, so the derivation ran; an empty result is a
        # computed 0, not "not computed". Because summarise_snapshots is
        # non-causal (see append test below), a later derivation can
        # legitimately drop every event — keeping the old file would freeze
        # stale events the final derivation no longer emits.
        _write_recorded_day(tmp_path)
        assert nifty_arming.persist_arming_for_date(
            "2026-10-26", data_root=tmp_path) > 0

        def _quiet(points, rows=None, pressure=None, regime=None):
            return {"score": 0, "max": 11, "state": "quiet",
                    "components": [], "reasons": []}

        monkeypatch.setattr(nifty_arming, "score_pre_move", _quiet)
        monkeypatch.setattr(nifty_arming, "score_pre_move_down", _quiet)
        assert nifty_arming.persist_arming_for_date(
            "2026-10-26", data_root=tmp_path) == 0
        assert nifty_arming.read_events("2026-10-26", data_root=tmp_path) == []
        assert nifty_arming.events_path(
            "2026-10-26", data_root=tmp_path).exists()

    def test_corrupt_existing_file_is_rewritten(self, tmp_path):
        _write_recorded_day(tmp_path)
        path = nifty_arming.events_path("2026-10-26", data_root=tmp_path)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("{not json}\n")
        count = nifty_arming.persist_arming_for_date("2026-10-26", data_root=tmp_path)
        events = nifty_arming.read_events("2026-10-26", data_root=tmp_path)
        assert count == len(events) > 0
        assert nifty_arming.validate_events(events, "2026-10-26") == []


    def test_persist_merges_up_and_down_sorted_by_t_then_side(self, tmp_path, monkeypatch):
        _write_recorded_day(tmp_path)

        def _fake(score, reason):
            def _score(points, rows=None, pressure=None, regime=None):
                armed = len(points) >= 22
                return {"score": score if armed else 1, "max": 11,
                        "state": "armed" if armed else "quiet",
                        "components": [], "reasons": [reason] if armed else []}
            return _score

        monkeypatch.setattr(nifty_arming, "score_pre_move", _fake(7, "up fake"))
        monkeypatch.setattr(nifty_arming, "score_pre_move_down", _fake(6, "down fake"))
        count = nifty_arming.persist_arming_for_date("2026-10-26", data_root=tmp_path)
        events = nifty_arming.read_events("2026-10-26", data_root=tmp_path)
        assert count == len(events) == 2
        assert [event["side"] for event in events] == ["down", "up"]
        assert events[0]["t"] == events[1]["t"]
        assert len({event["id"] for event in events}) == 2
        assert events[0]["id"].endswith(":down")
        assert nifty_arming.validate_events(events, "2026-10-26") == []

        # Identical re-persist must not rewrite the combined file.
        path = nifty_arming.events_path("2026-10-26", data_root=tmp_path)
        before = path.read_bytes()
        old_ns = path.stat().st_mtime_ns - 10_000_000_000
        os.utime(path, ns=(old_ns, old_ns))
        assert nifty_arming.persist_arming_for_date(
            "2026-10-26", data_root=tmp_path) == count
        assert path.read_bytes() == before
        assert path.stat().st_mtime_ns == old_ns


class TestAppendSnapshotNonCausal:
    def test_append_snapshot_may_change_earlier_points_documented(self, tmp_path):
        """Pin actual behaviour: summarise_snapshots is not prefix-stable.

        ``chain10s.summarise_snapshots`` derives every point from the whole
        snapshot list — the reference strike comes from the newest snapshot,
        the strike set is the intersection over all snapshots, and the
        per-strike median-of-3 at *i* peeks at *i+1*. Appending one snapshot
        can therefore change earlier points (documented, not causal).

        Median-of-3 in isolation (single strike, constant spot): with CE OI
        [0, 100k] point 1 reads median(0, 100k) = 100k; after appending a
        third snapshot with CE OI 0 it reads median(0, 100k, 0) = 0.
        """
        chain_dir = tmp_path / "nifty_chain10s"
        chain_dir.mkdir(parents=True, exist_ok=True)
        path = chain_dir / "2026-11-30.jsonl"

        def _snap(ts: str, ce_oi: float) -> str:
            return json.dumps({
                "t": ts, "spot": 23_000.0,
                "rows": [[23_000.0, 100.0, ce_oi, 0, 100.0, 0.0, 0]],
            }) + "\n"

        path.write_text(
            _snap("2026-11-30T09:15:00+05:30", 0.0)
            + _snap("2026-11-30T09:15:10+05:30", 100_000.0))
        before = nifty_arming.points_for_date("2026-11-30", data_root=tmp_path)
        assert before[1]["ce"] == 100_000.0

        with open(path, "a") as fh:
            fh.write(_snap("2026-11-30T09:15:20+05:30", 0.0))
        after = nifty_arming.points_for_date("2026-11-30", data_root=tmp_path)

        assert len(after) == 3
        assert after[0] == before[0]
        # The earlier point changed purely because a later snapshot arrived.
        assert after[1]["ce"] == 0.0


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
