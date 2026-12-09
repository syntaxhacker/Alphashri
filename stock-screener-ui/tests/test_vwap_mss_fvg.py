"""RED-first tests for the MSS -> FVG research study (no live-trading code)."""
from __future__ import annotations

import os
import sys

import numpy as np
import pandas as pd
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.ict_pine import compute_ict, imbalance, structure  # noqa: E402
from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402

pytestmark = pytest.mark.unit


def _vwap_frame():
    idx = pd.DatetimeIndex(
        [
            "2026-01-05 09:29", "2026-01-05 09:30", "2026-01-05 09:31",
            "2026-01-06 09:29", "2026-01-06 09:30", "2026-01-06 09:31",
        ],
        tz=S.TZ,
    )
    typ = np.array([50.0, 100.0, 200.0, 60.0, 300.0, 400.0])
    return pd.DataFrame(
        {"o": typ, "h": typ, "l": typ, "c": typ, "vol": np.ones(len(idx))},
        index=idx,
    )


def test_session_vwap_resets_at_boundary_and_never_leaks_future():
    v = S.session_vwap(_vwap_frame())
    assert np.isnan(v.iloc[0]) and np.isnan(v.iloc[3])
    assert v.iloc[1] == pytest.approx(100.0)
    assert v.iloc[2] == pytest.approx(150.0)
    # second session starts from its own volume, not the prior session's
    assert v.iloc[4] == pytest.approx(300.0)
    assert v.iloc[5] == pytest.approx(350.0)

    changed = _vwap_frame()
    changed.iloc[5, changed.columns.get_loc("c")] = 900.0
    v2 = S.session_vwap(changed)
    assert v2.iloc[5] != v.iloc[5]
    assert v2.iloc[4] == v.iloc[4]
    assert v2.iloc[:4].equals(v.iloc[:4])


def test_htf_close_maps_to_first_causal_one_minute_bar():
    htf = pd.date_range("2026-01-05 09:30", periods=4, freq="15min", tz=S.TZ)
    minutes = pd.date_range("2026-01-05 09:31", periods=30, freq="1min", tz=S.TZ)
    assert S.htf_close_time(htf, 1) == pd.Timestamp("2026-01-05 10:00", tz=S.TZ)

    events = [
        {"idx": 1, "dir": 1, "level": 100.0, "swing_idx": 0},
        {"idx": 3, "dir": -1, "level": 90.0, "swing_idx": 1},
    ]
    mapped = S.map_mss_to_1m(htf, events, minutes)
    assert len(mapped) == 1
    assert mapped[0]["idx"] == minutes.get_loc(pd.Timestamp("2026-01-05 10:00", tz=S.TZ))
    assert mapped[0]["dir"] == 1
    assert mapped[0]["htf_idx"] == 1


def test_mss_fvg_direction_alignment():
    assert S.fvg_aligned(1, "bull") is True
    assert S.fvg_aligned(-1, "bear") is True
    assert S.fvg_aligned(1, "bear") is False
    assert S.fvg_aligned(-1, "bull") is False


def test_fvg_fill_is_conservative_on_gap_through_and_next_open():
    o = np.array([100.0, 100.0, 100.0, 100.5, 99.8, 100.2])
    h = np.array([100.0, 100.0, 100.0, 100.6, 100.2, 100.4])
    l = np.array([100.0, 100.0, 100.0, 100.1, 99.7, 100.0])
    bull = {"idx": 2, "dir": "bull", "top": 100.0, "bottom": 99.5}
    assert S.fvg_entry(bull, o, h, l, 3, "edge") is None  # never touched the zone
    assert S.fvg_entry(bull, o, h, l, 4, "edge")["fill"] == pytest.approx(99.8)
    assert S.fvg_entry(bull, o, h, l, 4, "edge")["gap"] is True
    assert S.fvg_entry(bull, o, h, l, 5, "edge")["fill"] == pytest.approx(100.0)
    assert S.fvg_entry(bull, o, h, l, 5, "edge")["gap"] is False
    assert S.fvg_entry(bull, o, h, l, 5, "next_open")["fill"] == pytest.approx(100.2)
    assert S.fvg_entry(bull, o, h, l, 2, "edge") is None  # not a later bar

    bo = np.array([100.0, 100.0, 100.0, 100.3, 101.1])
    bh = np.array([100.0, 100.0, 100.0, 101.2, 101.3])
    bl = np.array([100.0, 100.0, 100.0, 100.0, 101.0])
    bear = {"idx": 2, "dir": "bear", "top": 101.0, "bottom": 100.5}
    assert S.fvg_entry(bear, bo, bh, bl, 3, "edge")["fill"] == pytest.approx(100.5)
    assert S.fvg_entry(bear, bo, bh, bl, 3, "edge")["gap"] is False
    assert S.fvg_entry(bear, bo, bh, bl, 4, "edge")["fill"] == pytest.approx(101.1)
    assert S.fvg_entry(bear, bo, bh, bl, 4, "edge")["gap"] is True


def test_stop_is_checked_before_target_and_gap_open_fills_at_open():
    t = np.array([570, 571])
    o = np.array([100.0, 100.5])
    h = np.array([101.1, 100.6])
    l = np.array([98.9, 100.2])
    c = np.array([100.2, 100.4])
    tr = S.simulate(1, 100.0, 99.0, 101.0, o, h, l, c, t, 0, 0.25)
    assert tr["exit"] == "stop" and tr["exit_px"] == pytest.approx(99.0)

    o2 = np.array([98.5, 100.5])
    l2 = np.array([98.4, 100.2])
    tr2 = S.simulate(1, 100.0, 99.0, 101.0, o2, h, l2, c, t, 0, 0.25)
    assert tr2["exit"] == "stop_gap" and tr2["exit_px"] == pytest.approx(98.5)


def test_no_profit_exit_on_the_entry_bar():
    t = np.array([570])
    o = np.array([100.0])
    h = np.array([110.0])
    l = np.array([99.5])
    c = np.array([105.0])
    tr = S.simulate(1, 100.0, 99.0, 101.0, o, h, l, c, t, 0, 0.25)
    assert tr["exit"] == "time" and tr["exit_px"] == pytest.approx(105.0)


def test_exact_one_to_one_target_distance():
    assert S.trade_levels(1, 100.0, 99.0, 1.0) == pytest.approx(101.0)
    assert S.trade_levels(-1, 100.0, 101.0, 1.0) == pytest.approx(99.0)
    assert abs(S.trade_levels(1, 100.0, 99.0, 1.0) - 100.0) == pytest.approx(
        abs(99.0 - 100.0)
    )


def test_r_formula_subtracts_spread_before_dividing_by_risk():
    assert S.r_multiple(1.0, 0.25, 0.5) == pytest.approx(1.5)
    assert S.r_multiple(-1.0, 0.25, 0.5) == pytest.approx(-2.5)


def test_no_entry_at_or_after_1530_and_vwap_filter_uses_close():
    assert S.entry_allowed(930, 100.0, 99.0, 1, True) is False
    assert S.entry_allowed(929, 100.0, 99.0, 1, True) is True
    assert S.entry_allowed(929, 98.0, 99.0, 1, True) is False
    assert S.entry_allowed(929, 100.0, 99.0, -1, True) is False
    assert S.entry_allowed(929, 98.0, 99.0, -1, True) is True
    assert S.entry_allowed(929, 98.0, 99.0, 1, False) is True
    assert S.entry_allowed(929, 100.0, float("nan"), 1, True) is False


def test_force_close_at_eod_prevents_overnight_hold():
    t = np.array([570, 575, 955, 956])
    o = np.full(4, 100.0)
    h = np.full(4, 100.5)
    l = np.full(4, 99.5)
    c = np.array([100.0, 100.1, 100.4, 120.0])
    tr = S.simulate(1, 100.0, 99.0, 101.0, o, h, l, c, t, 0, 0.25)
    assert tr["bars"] == 2 and tr["exit_t"] == 955
    assert tr["exit"] == "time" and tr["exit_px"] == pytest.approx(100.4)
    assert S.entry_allowed(955, 100.0, 99.0, 1, True) is False


def test_one_trade_per_mss_first_aligned_fvg_and_bar_expiry():
    zones = [
        {"idx": 9, "dir": "bull", "top": 100.0, "bottom": 99.5},
        {"idx": 11, "dir": "bear", "top": 105.0, "bottom": 104.5},
        {"idx": 12, "dir": "bull", "top": 101.0, "bottom": 100.5},
        {"idx": 13, "dir": "bear", "top": 106.0, "bottom": 105.5},
    ]
    z = S.first_aligned_fvg(10, 1, zones)
    assert z is not None and z["idx"] == 12
    assert S.first_aligned_fvg(10, -1, zones)["idx"] == 11

    t = np.full(300, 600)
    assert S.entry_window_ok(10, 250, t) is True
    assert S.entry_window_ok(10, 251, t) is False
    t[251] = 930
    assert S.entry_window_ok(10, 251, t) is False


def test_zone_height_filter_uses_spread_and_atr_floor():
    z = {"idx": 2, "dir": "bull", "top": 100.4, "bottom": 100.0}
    assert S.valid_zone(z, 0.25, 1.0) is True
    assert S.valid_zone(z, 0.25, 2.0) is False  # 0.25 * ATR14 = 0.5 > 0.4
    assert S.valid_zone(z, 0.5, 1.0) is False


def test_grid_has_all_48_cells_with_no_duplicates():
    cells = S.grid_configs()
    assert len(cells) == 48
    keys = [tuple(sorted((k, str(v)) for k, v in c.items())) for c in cells]
    assert len(set(keys)) == 48
    assert {c["swing_length"] for c in cells} == {3, 5, 7}
    assert {c["htf_min"] for c in cells} == {5, 15}
    assert {c["strict_fvg"] for c in cells} == {True, False}
    assert {c["fill_mode"] for c in cells} == {"edge", "next_open"}
    assert {c["vwap_filter"] for c in cells} == {"on", "off"}


@pytest.mark.slow
def test_metrics_bootstrap_and_binomial_are_deterministic():
    trades = [{"R": 1.0}, {"R": -0.5}, {"R": 1.0}, {"R": 1.0}]
    m = S.metrics(trades)
    assert m["n"] == 4
    assert m["expectancy_R"] == pytest.approx(0.625)
    assert m["win_rate"] == pytest.approx(75.0)
    assert m["profit_factor"] == pytest.approx(6.0)
    assert m["max_drawdown_R"] == pytest.approx(0.5)
    assert S.binomial_p(3, 4) == pytest.approx(0.625)
    ci1 = S.bootstrap_ci([1, 1, 1, 0], n_resamples=2000, seed=42)
    ci2 = S.bootstrap_ci([1, 1, 1, 0], n_resamples=2000, seed=42)
    assert ci1 == ci2 and 0.0 <= ci1[0] <= ci1[1] <= 1.0


def test_ict_primitives_are_reused_not_reimplemented():
    n = 60
    opens, highs, lows, closes = [], [], [], []
    for i in range(n):
        if i < 21 or i > 22:
            base = (100.0 if i < 21 else 102.0) + 0.1 * (i % 3)
            opens.append(base)
            highs.append(base + 0.2)
            lows.append(base - 0.2)
            closes.append(base + 0.05)
        else:
            bar = (100.5, 101.0, 100.4, 100.9) if i == 21 else (101.2, 102.0, 101.6, 101.9)
            opens.append(bar[0]); highs.append(bar[1]); lows.append(bar[2]); closes.append(bar[3])
    df = pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes},
        index=pd.date_range("2026-01-05 09:30", periods=n, freq="1min", tz=S.TZ),
    )
    mss_from_compute = compute_ict(df, swing_length=5)["structure"]["mss"]
    mss_from_primitive = structure.market_structure(df, swing_length=5)["mss"]
    assert mss_from_compute == mss_from_primitive
    zones = imbalance.fvg(df, strict=False)
    assert zones
    assert all({"idx", "dir", "top", "bottom"} <= z.keys() for z in zones)
    zone = zones[0]
    arr_o, arr_h, arr_l = (df[k].to_numpy(float) for k in ("open", "high", "low"))
    later = min(zone["idx"] + 1, n - 1)
    fill = S.fvg_entry(zone, arr_o, arr_h, arr_l, later, "edge")
    assert fill is None or 0 < fill["fill"]
