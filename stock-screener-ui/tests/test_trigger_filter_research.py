"""Tests for scripts/market/trigger_filter_research.py pure helpers.

Synthetic in-memory series only; no recorded-data or filesystem access.
(Follows tests/test_premove_edge_research.py pattern.)
"""
from __future__ import annotations

import pytest

import scripts.market.trigger_filter_research as tf

pytestmark = pytest.mark.unit


def test_split_dates_70_30():
    dates = [f"2026-01-{d:02d}" for d in range(1, 30)]  # 29 dates
    disc, hold = tf.split_dates(dates)
    assert len(disc) == 20 and len(hold) == 9
    assert disc + hold == dates
    assert tf.split_dates(["2026-01-01"]) == (["2026-01-01"], [])
    assert tf.split_dates(["b", "a"]) == (["a"], ["b"])


def test_velocity_array_lookback():
    epochs = [float(i * 60) for i in range(11)]  # 0..600
    spots = [100.0 + i for i in range(11)]  # +1/min -> vel180 = 3
    vels = tf.velocity_array(epochs, spots)
    assert vels[:3] == [None, None, None]  # <180s of history
    assert vels[3] == pytest.approx(3.0)
    assert vels[10] == pytest.approx(3.0)


def test_wall_cross_up_and_down():
    epochs = [0.0, 10.0, 20.0, 30.0, 40.0]
    spots = [99.0, 101.0, 101.0, 99.0, 98.0]
    events = tf.detect_wall_crosses(
        epochs, spots, [100.0] * 5, [100.0] * 5)
    up = [e for e in events if e["side"] == "up"]
    down = [e for e in events if e["side"] == "down"]
    assert [(e["index"], e["wall"]) for e in up] == [(1, 100.0)]  # 99<=100<101
    assert [(e["index"], e["wall"]) for e in down] == [(3, 100.0)]  # 101>=100>99

    # No wall known -> no cross; a >60s step never fires over a gap.
    assert tf.detect_wall_crosses(epochs, spots, [None] * 5, [None] * 5) == []
    gap_epochs = [0.0, 10.0, 200.0]
    gap_spots = [99.0, 99.0, 101.0]
    assert tf.detect_wall_crosses(
        gap_epochs, gap_spots, [100.0] * 3, [100.0] * 3) == []


def test_range_break_first_touch_and_repeat_new_high():
    epochs = [float(i * 60) for i in range(45)]  # 0..2640
    spots = [100.0] * 45
    spots[32] = 110.0
    spots[33] = 111.0  # repeated new high re-fires raw (deduped later)
    events = tf.detect_range_breaks(epochs, spots)
    assert [e["index"] for e in events] == [32, 33]
    assert all(e["side"] == "up" and e["prior_high"] == 100.0
               or e["index"] == 33 for e in events)
    assert events[0]["prior_high"] == 100.0 and events[0]["prior_low"] == 100.0

    down_spots = [100.0] * 45
    down_spots[32] = 90.0
    down = tf.detect_range_breaks(epochs, down_spots)
    assert [(e["index"], e["side"]) for e in down] == [(32, "down")]

    # An early spike (<30m prior span) never fires.
    early = [100.0] * 45
    early[5] = 200.0
    early_events = tf.detect_range_breaks(epochs, early)
    assert all(e["index"] != 5 for e in early_events)


def test_impulse_after_flat_edge_fired():
    epochs = [float(i * 10) for i in range(121)]  # 0..1200
    # Flat to t=600, then +1pt per 10s: vel180 = 18 from t=780 onward.
    spots = [100.0] * 61 + [100.0 + (i - 60) for i in range(61, 121)]
    events = tf.detect_impulse_after_flat(epochs, spots)
    assert [(e["epoch"], e["side"]) for e in events] == [(780.0, "up")]
    assert events[0]["vel180"] == pytest.approx(18.0)
    assert events[0]["vel180_shifted"] == pytest.approx(0.0)

    # Mirror step down after flat.
    spots_down = [100.0] * 61 + [80.0] * 60
    down_events = tf.detect_impulse_after_flat(epochs, spots_down)
    assert [(e["epoch"], e["side"]) for e in down_events] == [(780.0, "down")]

    # Steady rise from the start: vel180 was never flat 10m earlier -> none.
    rising = [100.0 + i for i in range(121)]
    assert tf.detect_impulse_after_flat(epochs, rising) == []


def test_fuel_classification_up_legs():
    # dPE=-600k too so dNet=0 and only the calls-covered leg fires.
    f = tf.classify_fuel("up", -600_000, -600_000, 1.5, 0)
    assert f["state"] == "aligned" and f["aligned_components"] == ["calls_covered"]
    f = tf.classify_fuel("up", 0, -600_000, 0, -1.0)
    assert f["state"] == "aligned" and f["aligned_components"] == ["puts_unwound"]
    f = tf.classify_fuel("up", -800_000, 0, None, None)
    assert f["state"] == "aligned" and f["aligned_components"] == ["dnet_ge_500k"]
    f = tf.classify_fuel("up", 600_000, 0, -0.5, 0)
    assert f["state"] == "anti" and f["anti_components"] == ["calls_sold"]
    # puts bought with dNet neutralised (dCE also +600k) stays anti.
    f = tf.classify_fuel("up", 600_000, 600_000, 0, 0.5)
    assert f["state"] == "anti" and f["anti_components"] == ["puts_bought"]
    f = tf.classify_fuel("up", 0, 0, 0, 0)
    assert f["state"] == "neutral"


def test_fuel_classification_aligned_precedence_and_unavailable():
    # Both leg sets fire (calls covered + dNet aligned; puts bought anti):
    # aligned wins, anti legs are still reported.
    f = tf.classify_fuel("up", -600_000, 600_000, 1.5, 0.5)
    assert f["state"] == "aligned"
    assert "puts_bought" in f["anti_components"]
    assert tf.classify_fuel("up", None, 0, 1.5, 0)["state"] == "unavailable"
    assert tf.classify_fuel("up", 0, None, 0, 0)["state"] == "unavailable"


def test_fuel_classification_down_mirror():
    f = tf.classify_fuel("down", -600_000, 0, -0.5, 0)
    assert f["state"] == "aligned" and f["aligned_components"] == ["calls_unwound"]
    f = tf.classify_fuel("down", 0, 600_000, 0, 0.5)
    assert f["state"] == "aligned" and f["aligned_components"] == ["puts_bought"]
    f = tf.classify_fuel("down", 600_000, 0, None, None)
    assert f["state"] == "aligned" and f["aligned_components"] == ["dnet_le_m500k"]
    f = tf.classify_fuel("down", 0, 600_000, 0, -0.5)
    assert f["state"] == "anti" and f["anti_components"] == ["puts_sold"]
    f = tf.classify_fuel("down", 600_000, 600_000, 0.5, 0)
    assert f["state"] == "anti" and f["anti_components"] == ["calls_bought"]
    assert tf.classify_fuel("down", 0, 0, 0, 0)["state"] == "neutral"
    assert tf.classify_fuel("down", None, None, None, None)["state"] == "unavailable"


def test_race_label_and_directional_outcomes():
    assert tf.race15_result([10.0, 31.0, -20.0]) == "win"   # +30 first
    assert tf.race15_result([-16.0, 40.0]) == "lose"        # -15 first
    assert tf.race15_result([29.0, -14.0]) == "neither"
    assert tf.race15_result([]) == "neither"

    out = tf.directional_outcomes([35.0, -5.0], 1.0)
    assert out["race_win"] is True and out["race_result"] == "win"
    assert out["mfe15_dir"] == 35.0 and out["mae15_dir_signed"] == -5.0

    # DOWN trigger: raw -35 is +35 directional.
    out = tf.directional_outcomes([-35.0, 5.0], -1.0)
    assert out["race_win"] is True
    assert out["mfe15_dir"] == 35.0 and out["mae15_dir_signed"] == -5.0

    out = tf.directional_outcomes([], 1.0)
    assert out["mfe15_dir"] is None and out["race_win"] is False


def test_dedupe_episodes_per_type_side_and_date():
    def rec(date, epoch, trigger="T2", side="up"):
        return {"date": date, "epoch": float(epoch),
                "trigger": trigger, "side": side}

    samples = [
        rec("2026-01-01", 0),
        rec("2026-01-01", 300),                       # inside 15m -> skipped
        rec("2026-01-01", 900),                       # exactly 15m -> kept
        rec("2026-01-01", 900, trigger="T1"),         # other type -> kept
        rec("2026-01-01", 950, side="down"),          # other side -> kept
        rec("2026-01-02", 950),                       # new date -> kept
    ]
    picked = tf.dedupe_episodes(samples)
    assert [(s["date"], s["epoch"], s["trigger"], s["side"]) for s in picked] == [
        ("2026-01-01", 0.0, "T2", "up"),
        ("2026-01-01", 900.0, "T2", "up"),
        ("2026-01-01", 900.0, "T1", "up"),
        ("2026-01-01", 950.0, "T2", "down"),
        ("2026-01-02", 950.0, "T2", "up"),
    ]


def test_group_stats_win_pct_and_returs():
    def rec(won, ret5, ret15, ret30, mfe, mae):
        return {"race_win": won,
                "race_result": "win" if won else "lose",
                "ret5": ret5, "ret15": ret15, "ret30": ret30,
                "mfe15_dir": mfe, "mae15_dir_signed": mae}

    g = tf.group_stats([rec(True, 10.0, 20.0, None, 35.0, -5.0),
                        rec(False, -2.0, -8.0, 4.0, 12.0, -18.0)])
    assert g["n"] == 2 and g["race_wins"] == 1
    assert g["race_win_pct"] == pytest.approx(50.0)
    assert g["race_win_pct_of_decided"] == pytest.approx(50.0)
    assert g["ret15_dir"]["mean"] == pytest.approx(6.0)
    assert g["ret30_dir"]["n"] == 1 and g["ret30_dir"]["mean"] == pytest.approx(4.0)
    assert g["mfe15_dir"]["median"] == pytest.approx(23.5)
    assert g["mae15_adverse_mean"] == pytest.approx(11.5)

    empty = tf.group_stats([])
    assert empty["n"] == 0 and empty["race_win_pct"] is None


def test_wall_strikes_from_tape_row():
    row = {"call_wall": 26000.0, "put_wall": 25000.0,
           "walls": {"calls": [{"strike": 1.0}], "puts": [{"strike": 2.0}]}}
    assert tf.wall_strikes_from_tape_row(row) == (26000.0, 25000.0)
    row2 = {"walls": {"calls": [{"strike": 22500.0, "oi": 5}],
                      "puts": [{"strike": 22400.0, "oi": 6}]}}
    assert tf.wall_strikes_from_tape_row(row2) == (22500.0, 22400.0)
    assert tf.wall_strikes_from_tape_row({}) == (None, None)
    assert tf.wall_strikes_from_tape_row(None) == (None, None)
