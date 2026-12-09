"""Tests for scripts/market/arming_outcomes.py path/velocity helpers.

Synthetic in-memory series only; no recorded-data or filesystem access.
"""
from __future__ import annotations

import pytest

import scripts.market.arming_outcomes as ao

pytestmark = pytest.mark.unit


def series(n=201, step=10.0, base=100.0):
    epochs = [i * step for i in range(n)]
    return epochs, [base] * n


def test_velocity_bucket_bands():
    assert ao.velocity_bucket(None) is None
    assert ao.velocity_bucket(-20.0) == "lt5_flat_fuel"
    assert ao.velocity_bucket(4.99) == "lt5_flat_fuel"
    assert ao.velocity_bucket(5.0) == "5_to_lt10"
    assert ao.velocity_bucket(9.99) == "5_to_lt10"
    assert ao.velocity_bucket(10.0) == "ge10_ignited"


def test_directional_velocity_3m_sign_and_stale():
    epochs, spots = series()
    spots[42] = 90.0   # t-180s for epoch 600
    spots[60] = 115.0  # t=600
    assert ao.directional_velocity_3m(epochs, spots, 600.0, 1.0, 60.0) == 25.0
    assert ao.directional_velocity_3m(epochs, spots, 600.0, -1.0, 60.0) == -25.0
    # Series starts after t-180s -> unavailable, not zero.
    assert ao.directional_velocity_3m(epochs, spots, 100.0, 1.0, 60.0) is None


def test_first_touch_class_order_and_barrier():
    assert ao.first_touch_class([3.0, 12.0, -15.0]) == "favourable"
    assert ao.first_touch_class([3.0, -10.0, 12.0]) == "reversed"
    assert ao.first_touch_class([9.9, -9.9]) == "neither"
    assert ao.first_touch_class([]) == "neither"


def test_path_15m_mfe_mae_and_first_touch():
    epochs, spots = series()
    spots[61] = 89.0    # -11 adverse first
    spots[62] = 118.0   # +18 favourable later
    path, reason = ao.path_15m(epochs, spots, 600.0, 1.0, 100.0, 60.0)
    assert reason is None
    assert path["mfe_pts"] == 18.0
    assert path["mae_min_pts"] == -11.0
    assert path["mae_adverse_pts"] == 11.0
    assert path["first_touch"] == "reversed"


def test_path_15m_exclusions():
    epochs, spots = series()
    # Window not fully observed.
    path, reason = ao.path_15m(epochs, spots, 1500.0, 1.0, 100.0, 60.0)
    assert path is None and reason == "beyond_series_end"
    # Interior recorder gap > max lag.
    gapped = [(e, s) for e, s in zip(epochs, spots) if not 610.0 < e < 710.0]
    path, reason = ao.path_15m([e for e, _ in gapped], [s for _, s in gapped],
                               600.0, 1.0, 100.0, 60.0)
    assert path is None and reason == "stale_gap_in_window"


def test_path_block_denominators():
    def ev(touch, mfe=20.0, mae=-5.0):
        return {"path15": {"mfe_pts": mfe, "mae_min_pts": mae,
                           "mae_adverse_pts": -mae, "first_touch": touch}}

    block = ao.path_block([ev("favourable"), ev("reversed"), ev("neither"),
                           {"path15": None}])
    assert block["n_path"] == 3
    assert block["reversed_first_pct_of_decided"] == pytest.approx(50.0)
    assert block["reversed_first_pct_of_path"] == pytest.approx(33.33, abs=0.01)


def test_subset_row_counts_and_sd():
    def ev(outcome, touch):
        return {"side": "up", "reasons": ["calls covered"],
                "outcomes": {15: outcome},
                "path15": {"mfe_pts": 15.0, "mae_min_pts": -12.0,
                           "mae_adverse_pts": 12.0, "first_touch": touch}}

    events = [ev(10.0, "favourable"), ev(20.0, "reversed"), ev(-5.0, "reversed")]
    row = ao.subset_row(events, "b", "gate", "def",
                        lambda e: e["side"] == "up"
                        and "calls covered" in e["reasons"])
    assert row["retained_total"] == 3
    assert row["n_15m"] == 3
    assert row["mean_15m"] == pytest.approx(25.0 / 3, abs=1e-3)
    assert row["hit_pct_15m"] == pytest.approx(66.67, abs=0.01)
    assert row["path_15m"]["reversed_first_n"] == 2
    assert row["sd_15m"] is not None
