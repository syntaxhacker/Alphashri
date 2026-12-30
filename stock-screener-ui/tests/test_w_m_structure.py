"""Regression guard for structural W / inverse-W geometry + second-leg FVG.

Bars are the exact ^NSEI 1m prints from 2026-12-29 IST (user-labelled examples),
embedded so the test is deterministic and needs no network.
"""
from __future__ import annotations

from datetime import datetime
import numpy as np
import pandas as pd
import pytest

from chart_patterns.detectors.structure import (
    APEX_IMPULSE_RATIO,
    EDGE_EXT_RATIO,
    EDGE_IMPULSE_RATIO,
    EDGE_MARGIN_ATR,
    EDGE_RANGE_ATR,
    PLATINUM_BODY_ATR,
    enumerate_structural_patterns,
    fvg_zones,
)

pytestmark = pytest.mark.unit


def _frame(rows: list[tuple[str, float, float, float, float]]) -> pd.DataFrame:
    idx = pd.to_datetime([r[0] for r in rows]).tz_localize("Asia/Kolkata")
    return pd.DataFrame(
        {
            "open": [r[1] for r in rows],
            "high": [r[2] for r in rows],
            "low": [r[3] for r in rows],
            "close": [r[4] for r in rows],
        },
        index=idx,
    )


# GOOD W 11:37-11:41 IST (two lows 3 bars apart + bullish FVG on second leg)
GOOD_W_EARLY = _frame([
    ("2026-12-29 11:30", 25288.85, 25291.80, 25284.05, 25284.05),
    ("2026-12-29 11:31", 25287.25, 25287.55, 25269.65, 25273.25),
    ("2026-12-29 11:32", 25272.50, 25276.85, 25270.35, 25274.80),
    ("2026-12-29 11:33", 25275.85, 25277.75, 25273.20, 25276.35),
    ("2026-12-29 11:34", 25278.10, 25278.90, 25269.55, 25272.45),
    ("2026-12-29 11:35", 25273.70, 25275.10, 25269.75, 25272.30),
    ("2026-12-29 11:36", 25274.10, 25274.10, 25266.00, 25267.30),
    ("2026-12-29 11:37", 25267.25, 25268.25, 25255.85, 25258.80),
    ("2026-12-29 11:38", 25258.75, 25263.35, 25258.30, 25260.85),
    ("2026-12-29 11:39", 25260.90, 25262.40, 25257.80, 25259.95),
    ("2026-12-29 11:40", 25261.00, 25261.75, 25256.80, 25258.45),
    ("2026-12-29 11:41", 25260.85, 25268.10, 25258.10, 25267.70),
    ("2026-12-29 11:42", 25267.80, 25272.55, 25265.95, 25270.70),
    ("2026-12-29 11:43", 25270.60, 25275.85, 25269.60, 25274.25),
    ("2026-12-29 11:44", 25274.30, 25277.40, 25270.30, 25275.00),
    ("2026-12-29 11:45", 25277.10, 25277.85, 25268.55, 25275.90),
    ("2026-12-29 11:46", 25276.05, 25279.80, 25269.75, 25277.20),
    ("2026-12-29 11:47", 25278.90, 25279.65, 25271.40, 25274.00),
    ("2026-12-29 11:48", 25273.10, 25277.65, 25270.90, 25275.15),
    ("2026-12-29 11:49", 25274.65, 25279.05, 25273.15, 25275.55),
    ("2026-12-29 11:50", 25275.55, 25282.10, 25272.50, 25279.85),
    ("2026-12-29 11:51", 25281.80, 25285.85, 25274.75, 25283.45),
])

# GOOD W 13:35-13:47 IST (tight double bottom + bullish FVG + displacement)
GOOD_W_LATE = _frame([
    ("2026-12-29 13:30", 25196.95, 25198.40, 25193.15, 25194.75),
    ("2026-12-29 13:31", 25194.65, 25197.55, 25191.20, 25194.70),
    ("2026-12-29 13:32", 25194.70, 25198.50, 25192.10, 25194.80),
    ("2026-12-29 13:33", 25194.60, 25200.00, 25192.95, 25198.45),
    ("2026-12-29 13:34", 25199.95, 25203.45, 25196.65, 25200.35),
    ("2026-12-29 13:35", 25200.65, 25201.85, 25189.25, 25191.35),
    ("2026-12-29 13:36", 25191.20, 25192.90, 25184.95, 25188.20),
    ("2026-12-29 13:37", 25189.05, 25192.65, 25183.90, 25185.85),
    ("2026-12-29 13:38", 25188.20, 25188.20, 25183.15, 25185.50),
    ("2026-12-29 13:39", 25187.85, 25190.50, 25184.30, 25188.40),
    ("2026-12-29 13:40", 25189.70, 25190.55, 25185.40, 25188.85),
    ("2026-12-29 13:41", 25189.55, 25191.30, 25184.80, 25187.85),
    ("2026-12-29 13:42", 25188.85, 25191.10, 25185.60, 25189.40),
    ("2026-12-29 13:43", 25189.45, 25192.95, 25184.45, 25186.75),
    ("2026-12-29 13:44", 25186.70, 25188.80, 25184.55, 25185.90),
    ("2026-12-29 13:45", 25185.60, 25188.50, 25182.10, 25188.05),
    ("2026-12-29 13:46", 25188.35, 25195.10, 25183.20, 25194.05),
    ("2026-12-29 13:47", 25194.05, 25210.95, 25193.70, 25210.70),
    ("2026-12-29 13:48", 25211.85, 25212.05, 25199.45, 25204.00),
    ("2026-12-29 13:49", 25204.00, 25206.60, 25198.45, 25202.75),
    ("2026-12-29 13:50", 25203.50, 25205.35, 25197.90, 25202.30),
    ("2026-12-29 13:51", 25202.95, 25207.70, 25198.40, 25203.65),
    ("2026-12-29 13:52", 25205.70, 25205.70, 25199.65, 25201.90),
    ("2026-12-29 13:53", 25201.85, 25227.95, 25201.85, 25219.35),
    ("2026-12-29 13:54", 25218.80, 25222.95, 25212.10, 25217.40),
    ("2026-12-29 13:55", 25219.60, 25230.45, 25214.00, 25226.55),
])


def test_fvg_zones_direction_and_gap():
    df = _frame([
        ("2026-12-29 10:00", 100, 101, 99, 100.5),
        ("2026-12-29 10:01", 100.5, 102, 100.4, 102),
        ("2026-12-29 10:02", 102, 104, 103, 103.5),   # low 103 > high 101 -> BULL 2.0
        ("2026-12-29 10:03", 103.5, 104, 102, 102.5),
        ("2026-12-29 10:04", 102.5, 103, 101, 101.5),
        ("2026-12-29 10:05", 101.5, 102, 99, 99.5),    # high 102 < low 101? no
    ])
    zones = fvg_zones(df)
    bull = [z for z in zones if z["dir"] == "BULL"]
    assert len(bull) == 1
    assert bull[0]["i"] == 0 and bull[0]["gap"] == pytest.approx(2.0)
    assert bull[0]["body_dir"] == 1


def test_good_w_11_37_to_11_41_has_three_bar_span_and_bullish_fvg():
    # Old min_gap=4 rejected this valid tight W (B1 11:37 25255.85, B2 11:40 25256.80).
    hits = [r for r in enumerate_structural_patterns(GOOD_W_EARLY, timeframe="1m") if r.kind == "W"]
    tight = [r for r in hits if r.i1 == 7 and r.i2 == 10]  # 11:37..11:40
    assert tight, "tight 3-bar W at 11:37-11:41 must be enumerated"
    best = min(tight, key=lambda r: r.similarity_pct)
    assert best.gap_bars == 3
    # The 11:40 bullish FVG only completes on 11:42 (after the 11:41 breakout),
    # so strict no-lookahead grading at 11:41 cannot count it yet.
    assert best.grade in ("GOLD", "STANDARD")
    assert best.breakout_close_through and best.breakout_body_atr > 0


def test_good_w_13_35_to_13_47_grades_tight():
    hits = enumerate_structural_patterns(GOOD_W_LATE, timeframe="1m")
    tight = [r for r in hits if r.kind == "W" and r.grade in ("GOLD", "STANDARD")
             and r.i1 == 8 and r.i2 == 15]
    assert tight, "13:35-13:47 W (tight equal lows + breakout) must grade tight"
    r = tight[0]
    assert r.similarity_pct <= 0.15
    assert r.depth_atr <= 2.0
    assert r.breakout_candle_aligned and r.breakout_body_atr > 0


@pytest.mark.parametrize("frame", [GOOD_W_EARLY, GOOD_W_LATE])
def test_grading_is_strictly_causal_at_breakout_bar(frame):
    """Future bars after the breakout must never change a candidate's grade."""
    full = enumerate_structural_patterns(frame, timeframe="1m")
    assert full
    for rec in full:
        truncated = enumerate_structural_patterns(frame.iloc[: rec.breakout + 1], timeframe="1m")
        same = [r for r in truncated if (r.kind, r.i1, r.i2, r.breakout) ==
                (rec.kind, rec.i1, rec.i2, rec.breakout)]
        assert len(same) == 1, f"candidate {rec.kind} bo={rec.breakout} changed when future bars removed"
        assert same[0] == rec, f"grade/features for bo={rec.breakout} depended on future bars"


def test_platinum_requires_strong_breakout_displacement():
    strong = GOOD_W_LATE.copy()
    strong.iloc[16, strong.columns.get_loc("open")] = 25194.05
    strong.iloc[16, strong.columns.get_loc("close")] = 25225.00
    strong.iloc[16, strong.columns.get_loc("high")] = 25225.50
    hits = [r for r in enumerate_structural_patterns(strong, timeframe="1m")
            if r.kind == "W" and r.i1 == 8 and r.i2 == 15]
    assert hits and hits[0].grade == "PLATINUM"
    assert hits[0].breakout_body_atr >= 1.0
    assert hits[0].near_support_resistance is True

    weak = GOOD_W_LATE.copy()
    weak.iloc[16, weak.columns.get_loc("close")] = 25193.50
    weak_hits = [r for r in enumerate_structural_patterns(weak, timeframe="1m")
                 if r.kind == "W" and r.i1 == 8 and r.i2 == 15]
    assert weak_hits and weak_hits[0].grade != "PLATINUM"


def _set_bo_bar(frame: pd.DataFrame, i: int, *, o: float, c: float, h: float, l: float) -> pd.DataFrame:
    out = frame.copy()
    for col, val in (("open", o), ("close", c), ("high", h), ("low", l)):
        out.iloc[i, out.columns.get_loc(col)] = val
    return out


def _w_bo16(frame: pd.DataFrame):
    hits = [r for r in enumerate_structural_patterns(frame, timeframe="1m")
            if r.kind == "W" and r.breakout == 16 and r.i1 == 8 and r.i2 == 15]
    assert len(hits) == 1
    return hits[0]


def test_edge_tier_requires_margin_impulse_and_range_on_top_of_platinum():
    """Failing-first guard for the promoted EDGE causal confluence tier."""
    # Strong close through the neckline + wide range + second-leg impulse.
    edge = _set_bo_bar(GOOD_W_LATE, 16, o=25194.05, c=25225.00, h=25225.50, l=25193.70)
    r = _w_bo16(edge)
    assert r.grade == "PLATINUM"
    assert r.breakout_body_atr >= PLATINUM_BODY_ATR
    assert r.breakout_margin_atr >= EDGE_MARGIN_ATR
    assert r.breakout_range_atr >= EDGE_RANGE_ATR
    assert r.breakout_impulse_ratio >= EDGE_IMPULSE_RATIO
    assert r.edge_confluence is True
    assert {"strong_close_margin", "wide_breakout_range", "second_leg_impulse"} <= set(r.confluence_flags)

    # Same big body, but close hugs the neckline: PLATINUM without EDGE.
    hug = _set_bo_bar(GOOD_W_LATE, 16, o=25184.00, c=25194.50, h=25195.00, l=25183.00)
    h = _w_bo16(hug)
    assert h.grade == "PLATINUM" and h.edge_confluence is False
    assert h.breakout_margin_atr < EDGE_MARGIN_ATR
    assert "strong_close_margin" not in h.confluence_flags

    # Wide range alone does not rescue a weak margin / weak second-leg impulse.
    wide = _set_bo_bar(GOOD_W_LATE, 16, o=25184.00, c=25194.50, h=25205.00, l=25183.00)
    w = _w_bo16(wide)
    assert w.grade == "PLATINUM" and w.edge_confluence is False
    assert w.breakout_range_atr >= EDGE_RANGE_ATR and w.breakout_impulse_ratio < EDGE_IMPULSE_RATIO


def test_edge_tier_is_always_a_platinum_subset():
    """Strong margin/impulse/range never promotes a non-PLATINUM candidate."""
    strong_no_body = _set_bo_bar(GOOD_W_LATE, 16, o=25195.00, c=25198.50, h=25206.00, l=25183.00)
    r = _w_bo16(strong_no_body)
    assert r.grade == "STANDARD"
    assert r.breakout_body_atr < PLATINUM_BODY_ATR
    assert r.breakout_margin_atr >= EDGE_MARGIN_ATR
    assert r.breakout_range_atr >= EDGE_RANGE_ATR
    assert r.breakout_impulse_ratio >= EDGE_IMPULSE_RATIO
    assert r.edge_confluence is False

    for frame in (GOOD_W_EARLY, GOOD_W_LATE, strong_no_body):
        for rec in enumerate_structural_patterns(frame, timeframe="1m"):
            if rec.edge_confluence:
                assert rec.grade == "PLATINUM"
                assert rec.breakout_body_atr >= PLATINUM_BODY_ATR
                assert rec.breakout_margin_atr >= EDGE_MARGIN_ATR
                assert rec.breakout_range_atr >= EDGE_RANGE_ATR
                assert rec.breakout_impulse_ratio >= EDGE_IMPULSE_RATIO


@pytest.mark.parametrize("frame", [GOOD_W_EARLY, GOOD_W_LATE])
def test_edge_features_and_flags_ignore_future_bar_corruption(frame):
    """Future-corruption no-lookahead probe on every promoted EDGE field."""
    rng = np.random.default_rng(20261229)
    full = enumerate_structural_patterns(frame, timeframe="1m")
    assert full
    for rec in full:
        corrupted = np.array(frame.to_numpy(dtype=float), copy=True)
        j = rec.breakout + 1
        if j < len(corrupted):
            n_future = len(corrupted) - j
            corrupted[j:, 0] *= rng.uniform(0.5, 2.0, size=n_future)
            corrupted[j:, 1] *= rng.uniform(1.5, 3.0, size=n_future)
            corrupted[j:, 2] *= rng.uniform(0.1, 0.5, size=n_future)
            corrupted[j:, 3] *= rng.uniform(0.5, 2.0, size=n_future)
            if corrupted.shape[1] > 4:
                corrupted[j:, 4] *= rng.uniform(2.0, 5.0, size=n_future)
            dirty = pd.DataFrame(corrupted, columns=frame.columns, index=frame.index)
            after = enumerate_structural_patterns(dirty, timeframe="1m")
            same = [r for r in after if (r.kind, r.i1, r.i2, r.breakout) ==
                    (rec.kind, rec.i1, rec.i2, rec.breakout)]
            assert len(same) == 1
            assert same[0] == rec, f"EDGE features for bo={rec.breakout} depended on future bars"


def test_edge_diagnostic_flags_do_not_gate_the_tier():
    """Volume/wick/extension flags are informational, not part of the EDGE gate."""
    edge = _set_bo_bar(GOOD_W_LATE, 16, o=25194.05, c=25225.00, h=25225.50, l=25193.70)
    r = _w_bo16(edge)
    assert r.edge_confluence is True
    assert r.breakout_vol_ratio == pytest.approx(1.0)  # no volume in fixture
    assert "volume_confirm" not in r.confluence_flags
    assert r.breakout_adv_wick_atr >= 0.0
    assert 0.0 <= r.breakout_close_pos <= 1.0
    assert r.breakout_ext_ratio >= EDGE_EXT_RATIO
    assert "deep_neckline_extension" in r.confluence_flags


def test_apex_tier_requires_second_leg_impulse_1_75_on_top_of_edge():
    """Failing-first guard for the promoted APEX causal tier."""
    # EDGE without APEX: strong close, wide range, impulse 1.56 (< 1.75).
    edge_only = _set_bo_bar(GOOD_W_LATE, 16, o=25183.0, c=25199.0, h=25199.0, l=25183.0)
    e = _w_bo16(edge_only)
    assert e.grade == "PLATINUM"
    assert e.edge_confluence is True
    assert e.breakout_impulse_ratio < APEX_IMPULSE_RATIO
    assert e.apex_confluence is False

    # Same pattern with strong second-leg impulse -> EDGE + APEX.
    apex = _set_bo_bar(GOOD_W_LATE, 16, o=25194.05, c=25225.00, h=25225.50, l=25193.70)
    a = _w_bo16(apex)
    assert a.grade == "PLATINUM" and a.edge_confluence is True
    assert a.breakout_impulse_ratio >= APEX_IMPULSE_RATIO
    assert a.apex_confluence is True


def test_apex_is_always_an_edge_platinum_subset():
    """APEX never promotes a non-EDGE candidate, even with high impulse."""
    strong_no_body = _set_bo_bar(GOOD_W_LATE, 16, o=25195.00, c=25198.50, h=25206.00, l=25183.00)
    r = _w_bo16(strong_no_body)
    assert r.edge_confluence is False and r.apex_confluence is False
    for frame in (GOOD_W_EARLY, GOOD_W_LATE, strong_no_body):
        for rec in enumerate_structural_patterns(frame, timeframe="1m"):
            if rec.apex_confluence:
                assert rec.grade == "PLATINUM"
                assert rec.edge_confluence is True
                assert rec.breakout_impulse_ratio >= APEX_IMPULSE_RATIO


@pytest.mark.parametrize(
    "frame, expect_apex",
    [(GOOD_W_EARLY, False), (GOOD_W_LATE, False),
     (_set_bo_bar(GOOD_W_LATE, 16, o=25194.05, c=25225.00, h=25225.50, l=25193.70), True)],
)
def test_apex_features_and_flags_ignore_future_bar_corruption(frame, expect_apex):
    """APEX field is included in the future-corruption no-lookahead probe."""
    full = enumerate_structural_patterns(frame, timeframe="1m")
    assert any(r.apex_confluence for r in full) is expect_apex
    assert full
    rng = np.random.default_rng(20261230)
    for rec in full:
        corrupted = np.array(frame.to_numpy(dtype=float), copy=True)
        j = rec.breakout + 1
        if j < len(corrupted):
            n_future = len(corrupted) - j
            corrupted[j:, 0] *= rng.uniform(0.5, 2.0, size=n_future)
            corrupted[j:, 1] *= rng.uniform(1.5, 3.0, size=n_future)
            corrupted[j:, 2] *= rng.uniform(0.1, 0.5, size=n_future)
            corrupted[j:, 3] *= rng.uniform(0.5, 2.0, size=n_future)
            if corrupted.shape[1] > 4:
                corrupted[j:, 4] *= rng.uniform(2.0, 5.0, size=n_future)
            dirty = pd.DataFrame(corrupted, columns=frame.columns, index=frame.index)
            after = enumerate_structural_patterns(dirty, timeframe="1m")
            same = [r for r in after if (r.kind, r.i1, r.i2, r.breakout) ==
                    (rec.kind, rec.i1, rec.i2, rec.breakout)]
            assert len(same) == 1
            assert same[0] == rec, f"APEX features for bo={rec.breakout} depended on future bars"

