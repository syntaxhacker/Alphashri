"""Tests for scripts/market/vol_timing_research.py pure helpers.

Synthetic in-memory data only; no recorded-data or filesystem access.
"""
from __future__ import annotations

import pytest

import scripts.market.vol_timing_research as vt

pytestmark = pytest.mark.unit


def test_vol_labels_thresholds_and_race():
    lab = vt.vol_labels_from_moves([10.0, 26.0, -10.0])
    assert lab[vt.LABEL_VOL15] is True        # +26 excursion >=25
    assert lab[vt.LABEL_VOL30] is False       # 26 < 40
    assert lab["race25"] == "up" and lab["race40"] == "neither"
    assert lab["exc_up_pts"] == 26.0 and lab["exc_down_pts"] == 10.0

    lab = vt.vol_labels_from_moves([-41.0, 10.0])
    assert lab[vt.LABEL_VOL15] is True and lab[vt.LABEL_VOL30] is True
    assert lab["race25"] == "down" and lab["race40"] == "down"

    assert vt.vol_labels_from_moves([24.0, -24.0])[vt.LABEL_VOL15] is False
    assert vt.vol_labels_from_moves([25.0])[vt.LABEL_VOL15] is True   # >= boundary
    assert vt.vol_labels_from_moves([-40.0])[vt.LABEL_VOL30] is True  # >= boundary
    empty = vt.vol_labels_from_moves([])
    assert empty[vt.LABEL_VOL15] is False and empty["exc_up_pts"] is None
    assert empty["race25"] == "neither"


def test_mp_below_sign_exact_premove():
    # spot - max_pain < -50 (strict), premove maxpain_flags definition
    assert vt.mp_below_from_spot_mp(1000.0, 1060.0) is True    # dist -60
    assert vt.mp_below_from_spot_mp(1000.0, 1050.0) is False   # dist -50, not <
    assert vt.mp_below_from_spot_mp(1060.0, 1000.0) is False   # dist +60
    assert vt.mp_below_from_spot_mp(1000.0, None) is False
    assert vt.mp_below_from_spot_mp(None, 1060.0) is False


def test_vol_flags_thresholds_flat_and_combo():
    f = vt.vol_flags(True, 500_000.0, 0.0, 3.0)
    assert f["mp_below_lt_m50"] is True
    assert f["bigabs_dce120_ge500k"] is True and f["bigabs_dce120_ge1M"] is False
    assert f["bigabs_dpe120_ge500k"] is False
    assert f["bigabs_either_ge500k"] is True and f["bigabs_either_ge1M"] is False
    assert f["combo_mp_below_and_bigabs_either_ge500k"] is True
    assert f["mp_below_lt_m50_and_flat"] is True        # |vel180|=3 < 5
    assert f["combo_mp_below_and_bigabs_either_ge500k_and_flat"] is True

    # absolute values: large negative dCE counts; dnet = dPE-dCE = 1.6M
    f = vt.vol_flags(False, -1_000_000.0, 600_000.0, -10.0)
    assert f["bigabs_dce120_ge1M"] is True
    assert f["bigabs_dpe120_ge500k"] is True and f["bigabs_dpe120_ge1M"] is False
    assert f["bigabs_either_ge1M"] is True
    assert f["bigabs_dnet120_ge1M"] is True
    assert f["combo_mp_below_and_bigabs_either_ge500k"] is False  # mp False
    assert not any(v for k, v in f.items() if k.endswith("_and_flat"))  # not flat

    # dnet boundary exactly 1M; vel exactly 5 is not flat (strict <5)
    f = vt.vol_flags(False, -1_000_000.0, 0.0, 5.0)
    assert f["bigabs_dnet120_ge1M"] is True
    assert f["bigabs_dce120_ge1M_and_flat"] is False
    f = vt.vol_flags(False, -1_000_000.0, 0.0, -4.9)
    assert f["bigabs_dce120_ge1M_and_flat"] is True

    assert not any(vt.vol_flags(False, None, None, None).values())


def test_flag_names_base_plus_flat():
    assert len(vt.BASE_FLAGS) == 9
    assert len(vt.FLAG_NAMES) == 18
    assert set(vt.FLAG_NAMES) == set(vt.vol_flags(True, 1.0, 1.0, 0.0))
    assert all(f"{b}_and_flat" in vt.FLAG_NAMES for b in vt.BASE_FLAGS)


def test_split_dates_chronological_70_30():
    dates = [f"2026-01-{d:02d}" for d in range(1, 30)]  # 29 dates
    disc, hold = vt.split_dates(dates)
    assert len(disc) == 20 and len(hold) == 9
    assert disc + hold == dates
    assert vt.split_dates(["b", "a"]) == (["a"], ["b"])


def _sample(vol15, vol30, race25, race40, epoch=0.0, date="2026-01-01"):
    return {"date": date, "epoch": epoch,
            vt.LABEL_VOL15: vol15, vt.LABEL_VOL30: vol30,
            "race25": race25, "race40": race40}


def test_summarize_lift_and_conditional_race():
    base = [_sample(True, True, "up", "up"), _sample(True, False, "down", "neither"),
            _sample(False, False, "neither", "neither"),
            _sample(False, False, "neither", "neither")]
    rates = vt.base_rates_of(base)
    assert rates[vt.LABEL_VOL15] == pytest.approx(0.5)
    assert rates[vt.LABEL_VOL30] == pytest.approx(0.25)

    flagged = [_sample(True, True, "up", "up"), _sample(True, True, "up", "up")]
    stats = vt.summarize_samples(flagged, rates)
    v15 = stats[vt.LABEL_VOL15]
    assert v15["n"] == 2 and v15["hits"] == 2
    assert v15["rate_pct"] == pytest.approx(100.0)
    assert v15["lift"] == pytest.approx(2.0)
    assert v15["race_up_first_pct_of_vol"] == pytest.approx(100.0)  # directional
    assert stats[vt.LABEL_VOL30]["lift"] == pytest.approx(4.0)
    # mixed race -> 50%
    mixed = vt.summarize_samples(
        [_sample(True, False, "up", "neither"), _sample(True, False, "down", "neither")],
        rates)
    assert mixed[vt.LABEL_VOL15]["race_up_first_pct_of_vol"] == pytest.approx(50.0)


def test_greedy_episodes_900s_apart():
    samples = [_sample(False, False, "neither", "neither", epoch=e)
               for e in (0.0, 300.0, 900.0)]
    picked = vt.greedy_episodes(samples)
    assert [s["epoch"] for s in picked] == [0.0, 900.0]
