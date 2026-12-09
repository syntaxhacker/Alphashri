"""TDD tests for W13 — the train-frozen v2 filter on the W12 NIFTY 1m adapter.

Written before ``scripts/research/vwap_mss_fvg/variants/nifty_frozen_v2.py``,
then updated when W12's ``nifty_baseline.py`` landed so the wave reuses its
frame, clock, spread proxy, split and baseline simulator rather than copying
them. Pure/unit tests only: no network, no tuning, no holdout-derived threshold.
"""
from __future__ import annotations

import json
import math
import os
import sys

import numpy as np
import pandas as pd
import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg import strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import nifty_baseline as WB  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import nifty_frozen_v2 as N  # noqa: E402

pytestmark = pytest.mark.unit


def _trade(R: float, *, side: int = -1, date: object = "d",
           risk: float = 0.7, spread: float = 0.5,
           exit_kind: str = "target", bars: int = 1) -> dict:
    return {
        "R": float(R), "gross": float(R) * risk + spread, "net": float(R) * risk,
        "risk": float(risk), "spread": float(spread), "exit": exit_kind,
        "bars": int(bars), "date": date, "side": side,
    }


_DAY = S.Day(
    date="d", t=np.arange(555, 575), o=np.full(20, 100.0),
    h=np.full(20, 100.2), l=np.full(20, 99.8), c=np.full(20, 100.0),
    vol=np.ones(20), vwap=np.full(20, 100.0), atr=np.full(20, 1.0),
    spread=np.full(20, 0.5),
)


@pytest.mark.slow
def test_frozen_thresholds_are_read_verbatim_from_v2_json():
    assert N.VARIANTS == ("frozen_v2", "unfiltered")
    th = N.load_frozen_thresholds()
    assert th["frozen_before_holdout"] is True
    assert th["fvg_atr_min"] == pytest.approx(0.6009911963204518)
    assert th["cost_risk_max"] == pytest.approx(0.10009547066807306)
    assert "short only" in th["side"]
    assert "close < VWAP" in th["vwap_condition"]
    with open(os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "v2.json")) as fh:
        assert json.load(fh)["thresholds"] == th


def test_w12_constants_are_reused_not_copied():
    assert N.TZ == WB.TZ == "Asia/Kolkata"
    assert (N.SESSION_OPEN, N.LAST_ENTRY, N.EOD) == (
        WB.SESSION_OPEN, WB.LAST_ENTRY, WB.EOD
    ) == (555, 915, 930)
    assert N.TRAIN_FRAC == WB.TRAIN_FRAC == 0.70
    assert N.SPREAD_PROXY == WB.SPREAD_PROXY == 0.5
    assert N.COST_SPREAD_POINTS == WB.SPREAD_POINTS == (0.25, 0.5, 1.0)
    assert N.N_BOOT == WB.N_BOOT == 5000 and N.N_PERM == WB.N_PERM == 10_000
    assert N.MIN_HOLDOUT_N == 30 and N.ALPHA == 0.05
    assert N.CELL == {
        "swing_length": WB.SWING, "htf_min": WB.HTF_MIN,
        "strict_fvg": WB.STRICT_FVG, "fill_mode": "next_open",
        "vwap_filter": "on",
    }
    assert N.GATE_TEXT == WB.GATE_TEXT


def test_ist_no_entry_gate():
    clock = np.arange(555, 555 + 380)
    assert N.entry_window_ok(10, 10, clock) is True
    assert N.entry_window_ok(10, 915 - 555, clock) is False


@pytest.mark.slow
def test_frozen_filter_checks_all_four_conditions():
    th = N.load_frozen_thresholds()
    base = {"side": -1, "fvg_atr": 0.7, "cost_risk": 0.05, "dist_atr": -0.1}
    assert N.frozen_filter_ok(base, th) is True
    assert N.frozen_filter_ok({**base, "side": 1}, th) is False
    assert N.frozen_filter_ok({**base, "fvg_atr": 0.5}, th) is False
    assert N.frozen_filter_ok({**base, "cost_risk": 0.2}, th) is False
    assert N.frozen_filter_ok({**base, "dist_atr": 0.01}, th) is False
    assert N.frozen_filter_ok({**base, "dist_atr": 0.0}, th) is False  # strict < 0
    assert N.frozen_filter_ok(base, {**th, "fvg_atr_min": 0.7}) is True  # >= inclusive
    assert N.frozen_filter_ok({**base, "cost_risk": float("nan")}, th) is False


def test_cost_sweep_uses_w12_absolute_spread_points():
    trades = [_trade(0.6, risk=1.0, spread=0.5), _trade(0.6, risk=1.0, spread=0.5)]
    sweep = N.cost_sweep(trades)  # gross 1.1, risk 1.0
    assert tuple(sweep) == ("0.25", "0.5", "1.0")
    assert sweep["0.25"] == pytest.approx(0.85)
    assert sweep["0.5"] == pytest.approx(0.6)
    assert sweep["1.0"] == pytest.approx(0.1)
    assert N.cost_survives(sweep) is True
    assert N.cost_survives({**sweep, "1.0": -0.1}) is False
    assert math.isnan(N.cost_sweep([])["1.0"])


def test_shares_are_disclosed():
    trades = [
        _trade(1.0, exit_kind="target", bars=0),
        _trade(1.0, exit_kind="target", bars=3),
        _trade(-1.0, exit_kind="stop_gap", bars=2),
    ]
    assert N.same_bar_target_share(trades) == pytest.approx(1 / 3)
    assert N.gap_stop_share(trades) == pytest.approx(1 / 3)
    assert math.isnan(N.same_bar_target_share([]))


def test_gate_is_frozen_and_fail_closed():
    assert N.gate(30, 0.01, 0.01, 0.0, True) == "PASS"
    assert N.gate(29, 0.01, 0.01, 0.0, True) == "INSUFFICIENT"
    assert N.gate(30, -0.01, 0.01, 0.0, True) == "FAIL"
    assert N.gate(30, 0.01, 0.05, 0.0, True) == "FAIL"
    assert N.gate(30, 0.01, 0.01, 0.06, True) == "FAIL"
    assert N.gate(30, 0.01, 0.01, 0.0, False) == "FAIL"
    assert N.gate(30, float("nan"), 0.01, 0.0, True) == "FAIL"
    assert N.GATE_TEXT.startswith('> a variant is "validated" only if (a) ≥30 filtered trades')


@pytest.mark.slow
def test_load_nifty_reuses_w12_frame_contract(tmp_path):
    idx = pd.to_datetime(
        ["2026-01-02 09:15:00", "2026-01-02 09:16:00", "2025-12-31 09:15:00"]
    ).tz_localize(N.TZ)
    raw = pd.DataFrame(
        {
            "open": [100.0, 100.1, 90.0], "high": [100.2, 100.3, 90.2],
            "low": [99.9, 100.0, 89.9], "close": [100.1, 100.2, 90.1],
            "volume": [10, 20, 30], "oi": [None, None, None],
        },
        index=idx,
    )
    raw.index.name = "ts"
    path = tmp_path / "nifty.parquet"
    raw.reset_index().to_parquet(path)
    frame = N.load_nifty(str(path))
    assert list(frame.columns) == list(WB.oos_yf.BAR_COLUMNS)
    assert str(frame.index.tz) == "Asia/Kolkata"
    assert list(frame["vol"]) == [30.0, 10.0, 20.0]  # W12 keeps all years
    assert float(frame["spread_pts"].iloc[0]) == pytest.approx(0.5)
    assert str(frame.index[0].date()) == "2025-12-31"
    assert N.session_dates(frame) == []  # 2-bar frames fail the valid-session rule
    assert N.session_dates(frame) == WB.valid_session_dates(frame)


def test_split_dates_reuses_w12_70_30():
    dates = [f"2026-01-{d:02d}" for d in range(1, 11)]
    train, hold, cut = N.split_dates(dates)
    assert (train, hold, cut) == (dates[:7], dates[7:], dates[7])


@pytest.mark.slow
def test_corrected_cut_and_valid_session_count_are_pinned():
    """The broken 2273-session split must never silently return."""
    assert N.EXPECTED_VALID_SESSIONS == 308
    assert N.EXPECTED_CUT == "2026-05-15"
    assert (N.EXPECTED_TRAIN_SESSIONS, N.EXPECTED_HOLDOUT_SESSIONS) == (215, 93)
    assert WB.VALID_SESSION_MIN_BARS == 60 and WB.VALID_SESSION_VOLUME_FRAC == 0.50
    dates = ["2026-05-14"] * 215 + ["2026-05-15"] * 93
    train, hold, cut = N.split_dates(dates)
    assert (len(train), len(hold)) == (215, 93)
    N.assert_split_contract(dates, train, hold, cut)  # agrees with W12's artifact
    with pytest.raises(ValueError, match="valid-session drift"):
        N.assert_split_contract(dates[:-1], train, hold, cut)
    with pytest.raises(ValueError, match="split drift"):
        N.assert_split_contract(dates, train, hold, "2023-12-27")


@pytest.mark.slow
def test_collect_cell_filters_at_decision_time_and_reuses_baseline():
    t = np.arange(555, 575)
    o = np.full(len(t), 100.0)
    h = np.full(len(t), 100.2)
    l = np.full(len(t), 99.8)
    c = np.full(len(t), 100.1)
    o[3] = 100.0
    l[4] = 99.2
    day = S.Day(
        date="d", t=t, o=o, h=h, l=l, c=c, vol=np.ones(len(t)),
        vwap=np.full(len(t), 101.0), atr=np.full(len(t), 1.0),
        spread=np.full(len(t), 0.5),
    )
    event = {"idx": 1, "htf_idx": 0, "dir": -1, "level": 100.7}
    zone = {"idx": 2, "top": 100.7, "bottom": 100.0, "dir": "bear"}
    th = N.load_frozen_thresholds()
    raw = N.collect_cell([day], {"d": [event]}, {"d": [zone]}, None)
    assert raw == WB.run_baseline([day], {"d": [event]}, {"d": [zone]})
    assert len(raw) == 1 and raw[0]["side"] == -1
    filtered = N.collect_cell([day], {"d": [event]}, {"d": [zone]}, th)
    assert filtered == []  # cost/risk = 0.5/0.7 > frozen max, so no trade is opened
    cheap = S.Day(**{**day.__dict__, "spread": np.full(len(t), 0.05)})
    kept = N.collect_cell([cheap], {"d": [event]}, {"d": [zone]}, th)
    assert len(kept) == 1
    assert kept[0]["fvg_atr"] == pytest.approx(0.7)
    assert kept[0]["cost_risk"] == pytest.approx(0.05 / 0.7)
    assert kept[0]["dist_atr"] == pytest.approx((100.1 - 101.0) / 1.0)


def test_fill_honesty_checks_are_reused():
    assert N.fill_honesty_checks() == WB.fill_honesty_checks()
    assert all(N.fill_honesty_checks().values())


@pytest.mark.slow
def test_result_schema_exact_and_delta_vs_unfiltered():
    train = [_trade(0.2), _trade(-0.1)]
    hold = [_trade(0.3, exit_kind="target", bars=0), _trade(0.1), _trade(-0.2)]
    out = N.result_for(
        "frozen_v2", train, hold, [_DAY], "2026-07-10", ["d"], 0.0,
        sweep={"0.25": 0.8, "0.5": 0.6, "1.0": 0.2},
        n_perm=100, n_boot=100, seed=11,
    )
    assert tuple(out) == N.SCHEMA_KEYS
    assert tuple(out["numbers"]) == N.NUMBER_KEYS
    assert out["id"] == "W13" and out["topic"] == "nifty_frozen_v2"
    assert out["numbers"]["train_n"] == 2 and out["numbers"]["holdout_n"] == 3
    assert out["numbers"]["delta_vs_unfiltered_R"] == pytest.approx(
        out["numbers"]["holdout_mean_R"] - 0.0
    )
    assert out["numbers"]["same_bar_target_share"] == pytest.approx(1 / 5)
    assert tuple(out["numbers"]["cost_sweep"]) == ("0.25", "0.5", "1.0")
    assert N.GATE_TEXT in out["note"]
    assert "SUPERSEDES" in out["note"] and "2026-05-15" in out["note"]
    assert "WR=" in out["note"] and "skipped candidates" in out["note"]
    assert "ASSUMED" in out["note"] and "volume" in out["note"].lower()
    assert out["gate_result"] in ("PASS", "FAIL", "INSUFFICIENT")


@pytest.mark.slow
def test_zero_volume_train_sessions_are_disclosed():
    out = N.result_for(
        "frozen_v2", [], [_trade(0.1)], [_DAY], "2023-12-27", ["d"], 0.0,
        sweep={"0.25": 0.1, "0.5": 0.1, "1.0": 0.1},
        n_perm=50, n_boot=50, seed=7,
    )
    assert out["numbers"]["train_n"] == 0
    assert "ZERO TRAIN TRADES" in out["note"]
    assert "would have been touched" in out["note"]


@pytest.mark.slow
def test_result_insufficient_beats_good_looking_numbers():
    out = N.result_for(
        "frozen_v2", [_trade(1.0)], [_trade(1.0)] * 20, [_DAY], "2026-07-10",
        ["d"], 0.4, sweep={"0.25": 1.0, "0.5": 1.0, "1.0": 1.0},
        n_perm=100, n_boot=100, seed=3,
    )
    assert out["gate_result"] == "INSUFFICIENT"
    assert "20" in out["note"]
