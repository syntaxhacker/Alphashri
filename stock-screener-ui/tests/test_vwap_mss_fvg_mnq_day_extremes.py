"""TDD tests for W16 — day-extreme targets on MNQ=F NY RTH (research only).

Written before the study module exists (RED first). No test touches yfinance:
every chunk download is injected through ``oos_yf.fetch_all_chunks``.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import sys

import numpy as np
import pandas as pd
import pytest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from scripts.research.vwap_mss_fvg import oos_yf, strategy as S  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import mnq_ny_session as MN  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import mnq_day_extremes as MX  # noqa: E402

pytestmark = pytest.mark.unit


RECORD_KEYS = {
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
}
NUMBER_KEYS = (
    "sessions", "n", "wr", "mean_R", "ci_low", "placebo_p",
    "same_bar_target_share", "gap_stop_share", "rr_median",
    "skipped_no_magnet", "cost_sweep", "delta_vs_control_R",
)
VARIANTS = ("prev_high_low", "running_high_low", "next_open_1to1")

D1 = dt.date(2026, 11, 26)
D2 = dt.date(2026, 11, 27)


def _day(date: dt.date, base: float = 101.0, n: int = 90) -> S.Day:
    t = (570 + np.arange(n)).astype(int)
    o = np.full(n, base)
    return S.Day(
        date=date,
        t=t,
        o=o,
        h=o + 0.5,
        l=o - 0.5,
        c=o + 0.1,
        vol=np.ones(n),
        vwap=np.full(n, base - 1.0),
        atr=np.ones(n),
        spread=np.full(n, 0.1),
    )


def _zone(idx: int = 10) -> dict:
    return {
        "idx": idx, "dir": "bull", "top": 100.8, "bottom": 100.0,
        "start_idx": idx - 2, "active": True,
    }


def _events(day: S.Day) -> dict:
    return {day.date: [{"idx": 5, "htf_idx": 1, "dir": 1, "level": 100.0}]}


def _zones(day: S.Day) -> dict:
    return {day.date: [_zone()]}


def _metrics(n: int = 31) -> dict:
    return {
        "sessions": 15, "n": n, "wr": 55.0, "mean_R": 0.2,
        "ci_low": 0.05 if n >= MX.MIN_N else -0.2,
        "placebo_p": 0.01, "same_bar_target_share": 0.0,
        "gap_stop_share": 0.0, "rr_median": 1.2,
        "skipped_no_magnet": 3,
        "cost_sweep": {key: 0.2 for key in MX.COST_KEYS},
        "delta_vs_control_R": 0.05,
        "fill_honest": True,
    }


def _trades(n: int) -> list[dict]:
    return [
        {
            "date": D2, "entry_t": 600 + i, "side": 1, "R": 0.2,
            "gross": 1.2, "spread": MX.FROZEN_SPREAD, "risk": 5.0,
            "exit": "target", "bars": 2, "entry": 101.0, "stop": 100.0,
            "target": 102.0, "rr_achieved": 0.2,
            "same_bar_target": False,
        }
        for i in range(n)
    ]


# --------------------------------------------------------------------------
# contract / constants
# --------------------------------------------------------------------------

@pytest.mark.slow
def test_constants_variants_and_gate_text_are_verbatim():
    assert MX.VARIANTS == VARIANTS
    assert MX.SYMBOL == MN.SYMBOL_MNQ == "MNQ=F"
    assert MX.SWING == 5 and MX.HTF_MIN == 5 and MX.TIMING == "B"
    assert MX.STRICT_FVG is True and MX.VWAP_ON is True
    assert MX.FROZEN_SPREAD == MN.FROZEN_SPREAD == 1.1223217391305957
    assert MX.MIN_N == 30 and MX.ALPHA == 0.05
    assert MX.N_BOOT == 5000 and MX.N_PERM == 10000
    assert MX.SPREAD_MULTIPLIERS == (0.5, 1.0, 2.0)
    assert MX.COST_KEYS == ("0.5", "1.0", "2.0")
    assert MX.NUMBER_KEYS == NUMBER_KEYS
    assert set(MX.RECORD_KEYS) == RECORD_KEYS
    with open(os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "STATE.md")) as fh:
        state = fh.read()
    assert MX.GATE_TEXT in state


def test_different_hypothesis_disclosure_is_explicit():
    text = MX.DIFFERENT_HYPOTHESIS_TEXT.lower()
    assert "1:1" in text and "different strategy" in text
    assert "not" in text and "promotion" in text


# --------------------------------------------------------------------------
# target rules — causal and strictly beyond spread
# --------------------------------------------------------------------------

def test_target_price_rules_and_no_lookahead():
    day = _day(D2)
    assert MX.target_price("prev_high_low", 1, 101.0, 100.0, day, 11, 110.0) == 110.0
    assert MX.target_price("prev_high_low", -1, 101.0, 102.0, day, 11, 95.0) == 95.0
    assert MX.target_price("prev_high_low", 1, 101.0, 100.0, day, 11, None) is None

    # A high printed on/after the fill bar must not enter the running target.
    future = _day(D2)
    future.h[11:] = 999.0
    future.l[11:] = -999.0
    assert MX.target_price("running_high_low", 1, 101.0, 100.0, future, 11, None) == pytest.approx(101.5)
    assert MX.target_price("running_high_low", -1, 101.0, 102.0, future, 11, None) == pytest.approx(100.5)
    assert MX.target_price("running_high_low", 1, 101.0, 100.0, future, 0, None) is None
    assert MX.target_price("next_open_1to1", 1, 101.0, 100.0, day, 11, None) == S.trade_levels(1, 101.0, 100.0)


def test_magnet_ok_requires_strictly_beyond_spread():
    assert MX.magnet_ok(1, 100.0, 101.2, 1.0) is True
    assert MX.magnet_ok(1, 100.0, 101.0, 1.0) is False
    assert MX.magnet_ok(-1, 100.0, 98.8, 1.0) is True
    assert MX.magnet_ok(-1, 100.0, 99.0, 1.0) is False
    assert MX.magnet_ok(1, 100.0, float("nan"), 1.0) is False
    assert MX.magnet_ok(-1, 100.0, None, 1.0) is False


def test_previous_extremes_are_causal():
    first, second = _day(D1, base=100.0), _day(D2, base=200.0)
    out = MX.previous_extremes([first, second])
    assert out[D1] == (None, None)
    assert out[D2] == (pytest.approx(100.5), pytest.approx(99.5))


# --------------------------------------------------------------------------
# collection — skip counting and decision-time re-evaluation
# --------------------------------------------------------------------------

def test_collect_variant_prev_uses_previous_session_high():
    prior, day = _day(D1, base=101.0), _day(D2, base=101.0)
    prev = MX.previous_extremes([prior, day])
    trades, skipped = MX.collect_variant(
        [day], _events(day), _zones(day), "prev_high_low", prev, spread_pts=0.1
    )
    assert skipped == 0 and len(trades) == 1
    assert trades[0]["entry"] == pytest.approx(101.0)
    assert trades[0]["stop"] == pytest.approx(100.0)
    assert trades[0]["target"] == pytest.approx(101.5)
    assert trades[0]["rr_achieved"] == pytest.approx(0.5)


def test_collect_variant_skips_previous_extreme_behind_entry():
    prior, day = _day(D1, base=99.0), _day(D2, base=101.0)
    prev = MX.previous_extremes([prior, day])
    trades, skipped = MX.collect_variant(
        [day], _events(day), _zones(day), "prev_high_low", prev, spread_pts=0.1
    )
    assert trades == [] and skipped == 1


def test_collect_variant_running_uses_bars_strictly_before_fill():
    day = _day(D2, base=101.0)
    day.h[11:] = 999.0
    day.l[11:] = -999.0
    trades, skipped = MX.collect_variant(
        [day], _events(day), _zones(day), "running_high_low", {}, spread_pts=0.1
    )
    assert skipped == 0 and len(trades) == 1
    assert trades[0]["target"] == pytest.approx(101.5)

    behind = _day(D2, base=101.0)
    behind.h[:11] = 100.0
    behind.l[:11] = 100.0
    trades, skipped = MX.collect_variant(
        [behind], _events(behind), _zones(behind), "running_high_low", {}, spread_pts=0.1
    )
    assert trades == [] and skipped == 1


def test_collect_variant_control_reuses_mnq_ny_session_baseline(monkeypatch):
    sentinel = [{"R": 0.5, "risk": 1.0, "side": 1, "exit": "target",
                 "exit_px": 101.0, "gross": 1.0}]
    called: dict = {}

    def fake(days, mss, zones):
        called["ok"] = True
        return sentinel

    monkeypatch.setattr(MN, "collect_baseline", fake)
    trades, skipped = MX.collect_variant(
        [_day(D2)], {}, {}, "next_open_1to1", {}, spread_pts=0.1
    )
    assert trades is sentinel and skipped == 0 and called["ok"]


# --------------------------------------------------------------------------
# statistics
# --------------------------------------------------------------------------

def test_matched_placebo_is_seeded_and_bounded():
    day = _day(D2, base=101.0)
    prev = {D2: (101.5, 100.5)}
    strong = [{"date": D2, "risk": 1.0, "R": 0.9, "side": 1}]
    weak = [{**strong[0], "R": -0.9}]
    p1 = MX.matched_placebo_p(strong, [day], "prev_high_low", n_perm=50, seed=7, prev_by_date=prev)
    p2 = MX.matched_placebo_p(strong, [day], "prev_high_low", n_perm=50, seed=7, prev_by_date=prev)
    p_weak = MX.matched_placebo_p(weak, [day], "prev_high_low", n_perm=50, seed=7, prev_by_date=prev)
    assert p1 == p2 and 0.0 < p1 <= 1.0
    assert p1 < p_weak


def test_trade_metrics_rr_median_and_cost_sweep(monkeypatch):
    monkeypatch.setattr(MX, "matched_placebo_p", lambda *a, **k: 0.02)
    trades = [
        {"R": 0.5, "gross": 1.5, "spread": 1.0, "risk": 1.0,
         "exit": "target", "bars": 2, "rr_achieved": 0.5, "same_bar_target": False},
        {"R": -1.0, "gross": 0.0, "spread": 1.0, "risk": 1.0,
         "exit": "stop", "bars": 1, "rr_achieved": 1.5, "same_bar_target": False},
    ]
    m = MX.trade_metrics(trades, [_day(D2)], "prev_high_low", prev_by_date={})
    assert m["n"] == 2 and m["rr_median"] == pytest.approx(1.0)
    assert m["cost_sweep"]["1.0"] == pytest.approx(-0.25)
    assert m["placebo_p"] == 0.02
    assert m["same_bar_target_share"] == 0.0


def test_gate_is_state_md_and_fails_closed():
    base = _metrics()
    assert MX.gate_result(base, True) == "PASS"
    assert MX.gate_result(base, False) == "FAIL"
    assert MX.gate_result({**base, "n": 29}, True) == "INSUFFICIENT"
    assert MX.gate_result({**base, "ci_low": -0.01}, True) == "FAIL"
    assert MX.gate_result({**base, "placebo_p": 0.06}, True) == "FAIL"
    assert MX.gate_result({**base, "fill_honest": False}, True) == "FAIL"
    assert MX.gate_result({**base, "cost_sweep": {k: -1.0 for k in MX.COST_KEYS}}, True) == "FAIL"


def test_independence_from_w15_artifact(monkeypatch, tmp_path):
    path = tmp_path / "W15_mnq_ny_session.json"
    path.write_text(json.dumps([
        {"variant": "mnq_mss5_next_open", "numbers": {"n": 14}},
        {"variant": "independence_check", "numbers": {"independent": False}},
    ]))
    assert MX.independence_from_w15(path=str(path)) is False
    path.write_text(json.dumps([{"variant": "mnq_mss5_next_open"}]))
    assert MX.independence_from_w15(path=str(path)) is None


# --------------------------------------------------------------------------
# records / ledger / orchestration
# --------------------------------------------------------------------------

def test_build_record_has_exact_schema_and_discloses_assumptions():
    metrics = {**_metrics(), "gate_result": "INSUFFICIENT", "note": "prev day high"}
    record = MX.build_record("prev_high_low", metrics)
    assert set(record) == RECORD_KEYS
    assert list(record["numbers"]) == list(NUMBER_KEYS)
    assert record["id"] == "W16" and record["topic"] == "mnq_day_extremes"
    assert record["variant"] == "prev_high_low" and record["artifact"] == MX.ARTIFACT
    assert record["numbers"]["rr_median"] == 1.2
    assert MX.GATE_TEXT in record["note"]
    text = record["note"].lower()
    for snippet in ("1:1", "different strategy", "assumed", "yahoo", "mnq", "rth",
                    "15:30", "htf", "gap", "5,000", "10,000", "0.5", "1.0", "2.0"):
        assert snippet in text


def test_build_ledger_row_reports_all_variants_and_worst_gate():
    records = [
        MX.build_record(v, {**_metrics(), "gate_result": g, "note": "n=" + str(n)})
        for v, g, n in zip(VARIANTS, ("FAIL", "INSUFFICIENT", "INSUFFICIENT"), (14, 12, 14))
    ]
    row = MX.build_ledger_row(records, {"spread_pts": MX.FROZEN_SPREAD})
    assert row.startswith("| W16 |") and row.count("|") == 8
    assert all(v in row for v in VARIANTS)
    assert "FAIL" in row and "different strategy" in row.lower()
    assert "rr" in row.lower() and "skipped" in row.lower()


def test_append_ledger_row_is_locked_and_idempotent(tmp_path):
    ledger = tmp_path / "LEDGER.md"
    ledger.write_text("# header\n\n| W15 | old | row |\n")
    row = "| W16 | topic | variants | INSUFFICIENT | n | artifact | next |\n"
    assert MX.append_ledger_row(str(ledger), row) is True
    first = ledger.read_text()
    assert first.endswith(row)
    assert MX.append_ledger_row(str(ledger), row) is False
    assert ledger.read_text() == first


def test_run_all_reuses_loader_once_and_emits_exact_schema(monkeypatch, tmp_path):
    def forbidden(*_args, **_kwargs):
        raise AssertionError("network fetch attempted")

    monkeypatch.setattr(oos_yf.yf, "download", forbidden)
    fetched: list[str] = []

    frame = pd.DataFrame(
        {col: np.ones(2) * 100.0 for col in oos_yf.BAR_COLUMNS},
        index=pd.DatetimeIndex(["2026-11-26 15:00+00:00", "2026-11-27 15:00+00:00"], tz="UTC"),
    )

    def spy(symbol, spread_pts=0.0, downloader=None):
        fetched.append(symbol)
        return frame, [{"status": "ok"}]

    monkeypatch.setattr(MN, "fetch_symbol", spy)
    days = [_day(D1), _day(D2)]
    monkeypatch.setattr(S, "build_days", lambda _f: days)
    monkeypatch.setattr(MN, "events_and_zones", lambda _f: ({}, {}))
    monkeypatch.setattr(MN, "collect_baseline", lambda *_a, **_k: _trades(14))
    monkeypatch.setattr(
        MX, "collect_variant",
        lambda _days, _mss, _zones, _kind, _prev, spread_pts: (_trades(12), 4),
    )
    monkeypatch.setattr(MN, "trade_metrics", lambda *_a, **_k: {**_metrics(14), "fill_honest": True})
    monkeypatch.setattr(
        MX, "trade_metrics",
        lambda *_a, **_k: {**_metrics(12), "rr_median": 1.7, "fill_honest": True},
    )
    monkeypatch.setattr(MX, "independence_from_w15", lambda *_a, **_k: False)

    records, meta = MX.run_all(spread_pts=MX.FROZEN_SPREAD)
    assert fetched == ["MNQ=F"] and meta["fetches"] == 1
    assert [row["variant"] for row in records] == list(VARIANTS)
    assert meta["independence"] is False
    assert meta["rr_median"]["running_high_low"] == 1.7
    for row in records:
        assert set(row) == RECORD_KEYS
        assert list(row["numbers"]) == list(NUMBER_KEYS)
        assert row["gate_result"] in {"PASS", "FAIL", "INSUFFICIENT"}

    out = tmp_path / "W16_mnq_day_extremes.json"
    MX.write_results(str(out), records)
    assert json.loads(out.read_text()) == records
