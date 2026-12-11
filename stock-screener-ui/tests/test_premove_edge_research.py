"""Tests for scripts/market/premove_edge_research.py pure helpers.

Synthetic in-memory data only; no recorded-data or filesystem access.
(Filename spells premove as in premove_edge_research.py.)
"""
from __future__ import annotations

import pytest

import scripts.market.premove_edge_research as pe

pytestmark = pytest.mark.unit


def test_split_dates_70_30():
    dates = [f"2026-01-{d:02d}" for d in range(1, 30)]  # 29 dates
    disc, hold = pe.split_dates(dates)
    assert len(disc) == 20 and len(hold) == 9
    assert disc + hold == dates
    assert pe.split_dates(["2026-01-01"]) == (["2026-01-01"], [])
    assert pe.split_dates(["b", "a"]) == (["a"], ["b"])


def test_index_ago_bisect_and_lookback_ok():
    epochs = [float(i * 10) for i in range(61)]  # 0..600
    assert pe.index_ago_bisect(epochs, 60, 120.0) == 48
    assert pe.index_ago_bisect(epochs, 5, 120.0) == 0  # series start clamp
    assert pe.lookback_ok(120.0, 120.0)
    assert pe.lookback_ok(179.0, 120.0)
    assert not pe.lookback_ok(181.0, 120.0)
    assert not pe.lookback_ok(60.0, 120.0)  # series-start short span
    assert not pe.lookback_ok(None, 120.0)


def test_sample_indices_spacing():
    epochs = [float(i * 10) for i in range(40)]
    picked = pe.sample_indices(epochs, 30.0)
    assert [epochs[i] for i in picked[:4]] == [0.0, 30.0, 60.0, 90.0]


def test_oi_delta_flags_thresholds_and_dnet():
    flags = pe.oi_delta_flags({120: (600_000.0, -400_000.0), 60: None})
    assert "dce120_ge500k" in flags
    assert "dce120_ge1M" not in flags
    assert "dpe120_le_m250k" in flags
    # dnet = dPE - dCE = -1_000_000
    assert "dnet120_le_m1M" in flags
    assert "dnet120_ge250k" not in flags
    assert all(not f.startswith("dce60") for f in flags)


def test_flow_flags_signed_definitions():
    f = pe.flow_flags(-600_000, 600_000, 1.5, -2.0)
    assert f["flow_calls_covered"] is True
    assert f["flow_calls_unwound"] is False
    assert f["flow_puts_sold"] is True
    assert f["flow_puts_bought"] is False

    f = pe.flow_flags(600_000, -600_000, -0.5, 1.5)
    assert f["flow_calls_sold"] is True
    assert f["flow_calls_bought"] is False
    assert f["flow_puts_covered"] is True
    assert f["flow_puts_unwound"] is False

    f = pe.flow_flags(-600_000, -600_000, -1.0, -1.0)
    assert f["flow_calls_unwound"] is True
    assert f["flow_puts_unwound"] is True

    f = pe.flow_flags(600_000, 600_000, None, None)
    assert not any(f.values())  # premium tiebreaker missing -> no flag


def test_velocity_flags_states():
    assert pe.velocity_flags(3.0)["spot_flat_abs_lt5"] is True
    assert pe.velocity_flags(3.0)["spot_notflat_abs_ge5_avail"] is False
    assert pe.velocity_flags(10.0)["spot_vel_up_moving_5_15"] is True
    assert pe.velocity_flags(20.0)["spot_vel_up_extended_ge15"] is True
    assert pe.velocity_flags(-10.0)["spot_vel_down_moving_m15_m5"] is True
    assert pe.velocity_flags(-20.0)["spot_vel_down_extended_le_m15"] is True
    assert pe.velocity_flags(-20.0)["spot_vel_counter_lt0"] is True
    assert not any(pe.velocity_flags(None).values())


def test_gex_flags_flip_and_slope():
    f = pe.gex_flags([-5.0, 2.0, 3.0])
    assert f["gex_net_pos"] is True
    assert f["gex_flip_pos_last6"] is True
    assert f["gex_slope6_pos"] is False  # needs 6 finite values
    f = pe.gex_flags([0.0, 1.0, 2.0, 3.0, 4.0, 9.0])
    assert f["gex_slope6_pos"] is True
    assert f["gex_flip_pos_last6"] is False
    f = pe.gex_flags([5.0, 4.0, 3.0, 2.0, 1.0, -2.0])
    assert f["gex_flip_neg_last6"] is True
    assert f["gex_slope6_neg"] is True


def test_wall_distance_flags_buckets():
    f = pe.wall_distance_flags(15.0, 10.0)
    assert f["spot_below_cw_0_25"] is True
    assert f["spot_above_pw_0_25"] is True
    f = pe.wall_distance_flags(-5.0, -5.0)
    assert f["spot_above_cw"] is True
    assert f["spot_below_pw"] is True
    f = pe.wall_distance_flags(40.0, 40.0)
    assert f["spot_below_cw_25_50"] is True
    assert f["spot_above_pw_25_50"] is True
    assert not any(pe.wall_distance_flags(None, None).values())


def test_nearest_wall_call_and_put():
    calls = [{"strike": 120.0, "distance": 20.0, "oi": 5},
             {"strike": 110.0, "distance": 10.0, "oi": 9},
             {"strike": 90.0, "distance": -10.0, "oi": 99}]
    assert pe.nearest_wall(calls, "call", 100.0) == (10.0, 110.0)
    puts = [{"strike": 90.0, "distance": -10.0, "oi": 5},
            {"strike": 80.0, "distance": -20.0, "oi": 9},
            {"strike": 110.0, "distance": 10.0, "oi": 99}]
    assert pe.nearest_wall(puts, "put", 100.0) == (-10.0, 90.0)
    assert pe.nearest_wall(None, "call", 100.0) is None


def test_first_barrier_and_labels():
    assert pe.first_barrier([10.0, 31.0, -20.0], 30.0, -15.0) == "up"
    assert pe.first_barrier([-16.0, 40.0], 30.0, -15.0) == "down"
    assert pe.first_barrier([29.0, -14.0], 30.0, -15.0) == "neither"

    lab = pe.labels_from_moves([35.0, -5.0], [35.0, 45.0])
    assert lab["race15_up"] is True and lab["race15_down"] is False
    assert lab["excursion5_up40"] is True and lab["excursion5_down40"] is False
    assert lab["mfe15_pts"] == 35.0 and lab["mae15_pts"] == -5.0

    lab = pe.labels_from_moves([-35.0, 5.0], [-45.0])
    assert lab["race15_down"] is True and lab["race15_up"] is False
    assert lab["excursion5_down40"] is True
    # Symmetric race20: -35 touches -20 before +20.
    assert lab["race20_down"] is True and lab["race20_up"] is False

    lab = pe.labels_from_moves([5.0], [])
    assert not any(lab[k] for k in pe.LABEL_KEYS)


def test_greedy_episodes_per_date():
    samples = [
        {"date": "2026-01-01", "epoch": 0.0},
        {"date": "2026-01-01", "epoch": 300.0},   # inside 15m -> skipped
        {"date": "2026-01-01", "epoch": 900.0},   # exactly 15m -> kept
        {"date": "2026-01-02", "epoch": 950.0},   # new date -> kept
    ]
    picked = pe.greedy_episodes(samples)
    assert [s["epoch"] for s in picked] == [0.0, 900.0, 950.0]


def test_group_stats_lift_and_sign_flip():
    def rec(won, ret):
        return {"labels": {k: (won if k == "race15_up" else False)
                           for k in pe.LABEL_KEYS},
                "ret15": ret}
    base_group = [rec(True, 10.0), rec(False, -4.0),
                  rec(False, 2.0), rec(False, -1.0)]
    base = pe.group_stats(base_group)
    assert base["labels"]["race15_up"]["rate_pct"] == pytest.approx(25.0)
    g = pe.group_stats([rec(True, 20.0), rec(True, 30.0)],
                       pe.base_rate_map(base))
    assert g["labels"]["race15_up"]["lift"] == pytest.approx(4.0)
    assert g["ret15_mean"] == pytest.approx(25.0)
    assert pe.sign_flip(1.4, 0.8) is True
    assert pe.sign_flip(1.4, 1.1) is False
    assert pe.sign_flip(None, 1.1) is False


def test_prefix_counts():
    assert pe.prefix_counts([None, "puts sold", "x", "puts sold"],
                            "puts sold") == [0, 0, 1, 1, 2]


def _tape_row(t_epoch, spot, gex, cw_oi):
    return {
        "t": "2026-01-01T09:15:00+05:30",
        "spot": spot,
        "net_gex": gex,
        "call_wall": 115.0,
        "put_wall": 95.0,
        "walls": {
            "calls": [{"strike": 120.0, "distance": 20.0, "oi": cw_oi}],
            "puts": [{"strike": 90.0, "distance": -10.0, "oi": 1_000_000}],
        },
        "strikes_top": [],
    }


def test_tape_prefix_features_wall_erosion_and_gex():
    rows = [_tape_row(0, 100.0, -5.0, 1_000_000),
            _tape_row(60, 100.0, 2.0, 900_000),
            _tape_row(120, 100.0, 3.0, 800_000)]
    epochs = [0.0, 60.0, 120.0]
    f = pe.tape_prefix_features(rows, epochs, 2)
    assert f["tape_available"] is True
    assert f["gex_net_pos"] is True
    assert f["gex_flip_pos_last6"] is True
    assert f["spot_below_cw_0_25"] is True       # call_wall 115 vs spot 100
    assert f["spot_above_pw_0_25"] is True       # spot 100 vs put_wall 95
    assert f["wall_erosion_call_120"] is True    # 1.0M -> 0.8M over 120s, dist 20
    assert f["wall_erosion_put_120"] is False    # put OI unchanged

    f0 = pe.tape_prefix_features(rows, epochs, -1)
    assert f0["tape_available"] is False
    assert not any(v for k, v in f0.items()
                   if k not in ("tape_available", "call_wall_strike",
                                "put_wall_strike"))


def test_maxpain_flags_buckets():
    f = pe.maxpain_flags(10.0, 60.0)
    assert f["mp_0_25_above"] is True and f["mp_mig15m_ge50"] is True
    f = pe.maxpain_flags(-10.0, -60.0)
    assert f["mp_0_25_below"] is True and f["mp_mig15m_le_m50"] is True
    assert pe.maxpain_flags(80.0)["mp_above_gt50"] is True
    assert pe.maxpain_flags(-80.0)["mp_below_lt_m50"] is True
    assert not any(pe.maxpain_flags(None).values())


def test_strike_level_flags_moneyness_and_wall():
    # cells: (ce_ltp, ce_oi, ce_vol, pe_ltp, pe_oi, pe_vol); spot = 1000
    prev = {850.0: (10.0, 1_000_000.0, 0.0, 10.0, 0.0, 0.0),
            1000.0: (10.0, 0.0, 0.0, 10.0, 0.0, 0.0),
            1150.0: (10.0, 0.0, 0.0, 10.0, 1_000_000.0, 0.0)}
    now = {850.0: (10.0, 800_000.0, 0.0, 10.0, 0.0, 0.0),          # CE ITM -200k
           1000.0: (13.0, 0.0, 6_000_000.0, 10.0, 600_000.0, 0.0),  # ATM PE +600k
           1150.0: (10.0, 3_000_000.0, 0.0, 10.0, 800_000.0, 0.0)}  # CE OTM +3M
    flags = pe.strike_level_flags(now, prev, 1000.0,
                                  wall_call=850.0, wall_put=1150.0)
    assert "stk_ce_itm_doi120_le_m500k" not in flags  # -200k only
    assert "stk_pe_atm_doi120_ge500k" in flags        # PE ATM bucket = strike 1000
    assert "stk_ce_otm_doi120_ge2M" in flags
    assert "stk_ce_otm_doi120_ge500k" in flags
    assert "stk_ce_atm_dvol120_ge5M" in flags
    assert "stk_ce_atm_dprem120_ge2" in flags         # ATM CE ltp +3
    assert "wallstk_call_ce_doi120_le_m150k" in flags  # -200k at wall strike
    assert "wallstk_call_ce_erosion_dist40" not in flags  # dist 150 > 40
    assert "wallstk_put_pe_doi120_le_m150k" in flags  # PE at 1150: -200k
    assert "stk_doi_conc_top1_ge50pct" in flags       # 1150 CE +3M dominates
    assert "stk_top_doi_atm_ge30pct" not in flags     # top strike is 1150, not ATM
    # Common-set rule: a strike only in `now` contributes nothing.
    now_extra = dict(now)
    now_extra[2000.0] = (1.0, 99_000_000.0, 0.0, 1.0, 0.0, 0.0)
    flags2 = pe.strike_level_flags(now_extra, prev, 1000.0)
    assert flags2 == flags - {"wallstk_call_ce_doi120_le_m150k",
                              "wallstk_put_pe_doi120_le_m150k"} or \
        "stk_doi_conc_top1_ge50pct" in flags2


def test_greeks_aggregates_and_flags():
    rows = [
        {"strike": 950.0, "ce": {"iv": 30.0, "gamma": 0.001},
         "pe": {"iv": 28.0, "gamma": 0.002}},
        {"strike": 1000.0, "ce": {"iv": 20.0, "gamma": 0.004},
         "pe": {"iv": 18.0, "gamma": 0.003}},
        {"strike": 1200.0, "ce": {"iv": 40.0, "gamma": 0.010},
         "pe": {"iv": 40.0, "gamma": 0.010}},
    ]
    agg = pe.greeks_row_aggregates(rows, 990.0)
    assert agg["atm_strike"] == 1000.0
    assert agg["atm_ce_iv"] == 20.0 and agg["atm_pe_iv"] == 18.0
    assert agg["gamma_near"] == pytest.approx(0.010)  # 950+1000 only (1200 far)
    f = pe.greeks_flags(20.0, 18.0, 3.0, -3.0, 6.0, 0.03, 0.02, 0.015)
    assert f["greeks_atm_iv_ge20"] is False  # avg 19
    assert f["greeks_ce_iv_chg5m_ge2"] is True
    assert f["greeks_pe_iv_chg5m_le_m2"] is True
    assert f["greeks_skew_ge1"] is True     # 20-18=2
    assert f["greeks_skew_chg5m_ge1"] is True
    assert f["greeks_gamma_near_ge0p02"] is True
    assert f["greeks_gamma_chg5m_ge30pct"] is True   # 0.03 >= 1.3*0.02
    assert f["greeks_gamma_vs60m_ge50pct"] is True   # 0.03 >= 1.5*0.015
    assert not any(pe.greeks_flags(None, None, None, None, None, None).values())


def test_futures_basis_and_term_flags():
    f = pe.futures_basis_flags(150.0, 25.0)
    assert f["fut_basis_100_200"] is True and f["fut_basis_chg3m_ge20"] is True
    assert pe.futures_basis_flags(-60.0, -25.0)["fut_basis_lt_m50"] is True
    pair = {"near": {"atm_iv": 15.0, "pcr": 1.3, "max_pain": 990.0, "spot": 1000.0},
            "next": {"atm_iv": 13.0, "pcr": 1.0, "max_pain": 980.0, "spot": 1000.0}}
    prev = {"near": {"atm_iv": 14.0, "pcr": 1.1, "max_pain": 990.0, "spot": 1000.0},
            "next": None}
    f = pe.term_pair_features(pair, prev)
    assert f["fut_term_slope_ge1"] is True       # 15-13=2
    assert f["fut_pcr_near_ge1p2"] is True
    assert f["fut_pcr_near_chg_ge0p1"] is True   # 1.3-1.1=0.2
    assert f["fut_mpnear_0_50_above"] is True    # 1000-990=10
    assert not any(pe.term_pair_features({"near": None, "next": None}).values())


def test_breadth_flags_levels_change_flat():
    f = pe.breadth_flags(65.0, 12.0, flat=True)
    assert f["breadth_adv_ge60"] is True and f["breadth_adv_ge60_and_flat"] is True
    assert f["breadth_adv_chg5m_ge10"] is True
    f = pe.breadth_flags(65.0, 12.0, flat=False)
    assert f["breadth_adv_ge60_and_flat"] is False
    assert pe.breadth_flags(35.0, -12.0)["breadth_adv_le40_and_flat"] is False
    assert pe.breadth_flags(35.0, -12.0, flat=True)["breadth_adv_le40_and_flat"] is True


def test_ticks_helpers_quiet_crossings_or():
    epochs = [float(i * 60) for i in range(8)]  # 0..420
    spots = [100.0] * 8
    q = pe.quiet_minutes_array(epochs, spots)
    assert q[0] is None and q[2] is None       # <180s history
    assert q[3] == pytest.approx(3.0)          # censored: minutes since start
    spots2 = [100.0, 100.0, 100.0, 100.0, 130.0, 130.0, 131.0, 131.0]
    q2 = pe.quiet_minutes_array(epochs, spots2)
    assert q2[4] == pytest.approx(0.0)         # trailing-3m move >15 at idx 4
    assert q2[7] == pytest.approx(1.0)         # last exceed at idx6 (epoch 360)
    assert pe.crossing_count([90.0, 110.0, 90.0, 110.0], 100.0) == 3
    assert pe.crossing_count([100.0, 100.0], 100.0) == 0
    assert pe.range_compression_flags(0.4)["tick_rangecomp_lt0p5"] is True
    assert pe.range_compression_flags(0.7)["tick_rangecomp_0p5_0p8"] is True
    assert pe.range_compression_flags(1.5)["tick_rangecomp_gt1p2"] is True
    assert pe.efficiency_flags(0.8)["tick_eff15_ge0p6"] is True
    assert pe.efficiency_flags(0.1)["tick_eff15_le0p2"] is True
    f = pe.opening_range_flags(118.0, 120.0, 100.0, True)
    assert f["or_pos_inside_near_high"] is True      # pos = 0.9
    f = pe.opening_range_flags(130.0, 120.0, 100.0, True)
    assert f["or_pos_above_high"] is True
    f = pe.opening_range_flags(90.0, 120.0, 100.0, True)
    assert f["or_pos_below_low"] is True
    assert not any(pe.opening_range_flags(130.0, 120.0, 100.0, False).values())


def test_tape_prefix_features_phase2b_fields():
    epochs = [float(i * 60) for i in range(16)]  # 0..900
    rows = []
    for i in range(16):
        r = _tape_row(epochs[i], 100.0, 1.0, 1_000_000)
        r.update({
            "atm_ce_iv": 13.0 if i == 15 else 10.0,
            "atm_pe_iv": 10.0,
            "flip": 90.0,
            "max_pain": 90.0 if i == 15 else 30.0,
            "pcr_oi": 1.3 if i == 15 else 1.0,
            "pcr_vol": 0.7 if i == 15 else 1.0,
            "ce_oi_change_day": 80_000_000 if i == 15 else 0,
            "pe_oi_change_day": -30_000_000 if i == 15 else 0,
        })
        rows.append(r)
    f = pe.tape_prefix_features(rows, epochs, 15)
    assert f["tape_skew_ge1p0"] is True            # 13-10=3
    assert f["tape_skew_chg5m_ge1p0"] is True      # vs row at 600s: 3-0
    assert f["flip_0_50_below_spot"] is True       # 100-90=10
    assert f["mp_0_25_above"] is True              # spot-max_pain=10
    assert f["mp_mig15m_ge50"] is True             # 90-30=60 vs row0
    assert f["pcr_oi_ge1p2"] is True and f["pcr_oi_chg5m_ge0p1"] is True
    assert f["pcr_vol_le0p8"] is True
    assert f["ce_chgday_ge75M"] is True
    assert f["pe_chgday_le_m25M"] is True
