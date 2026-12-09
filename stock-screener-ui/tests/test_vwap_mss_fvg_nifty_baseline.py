"""TDD tests for the W12 NIFTY50 second-context baseline (research only).

Written before ``scripts/research/vwap_mss_fvg/variants/nifty_baseline.py``
exists (RED first). No test opens a network socket: the parquet contract is
exercised through synthetic frames and a tmp_path parquet, and every
orchestration dependency can be injected.
"""
from __future__ import annotations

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
from scripts.research.vwap_mss_fvg.variants import india_context as IC  # noqa: E402
from scripts.research.vwap_mss_fvg.variants import nifty_baseline as NB  # noqa: E402

pytestmark = pytest.mark.unit


RECORD_KEYS = {"id", "topic", "variant", "gate_result", "numbers", "artifact", "note"}
NUMBER_KEYS = {
    "sessions", "cut_date", "train_n", "train_mean_R", "holdout_n",
    "holdout_mean_R", "holdout_wr", "holdout_ci_low", "placebo_p",
    "same_bar_target_share", "gap_stop_share", "spread_assumed", "cost_sweep",
}


def _dates(n: int, start: str = "2026-01-01") -> list[str]:
    return [
        str(pd.Timestamp(start) + pd.Timedelta(days=i)).split(" ")[0]
        for i in range(n)
    ]


def _bars(dates: list[str], n: int = 375, base: float = 25000.0,
          seed: int = 7) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    idx, rows = [], []
    for d in dates:
        px = base
        for i in range(n):
            hm = (9 * 60 + 15) + i
            idx.append(pd.Timestamp(f"{d}T{hm // 60:02d}:{hm % 60:02d}:00+05:30"))
            px += float(rng.normal(0.0, 2.0))
            o = px - float(rng.normal(0.0, 0.5))
            c = px + float(rng.normal(0.0, 0.5))
            h = max(o, c) + abs(float(rng.normal(0.0, 1.0)))
            l = min(o, c) - abs(float(rng.normal(0.0, 1.0)))
            rows.append((o, h, l, c, 1000.0 + i, 1, 0.5))
    out = pd.DataFrame(rows, columns=list(oos_yf.BAR_COLUMNS))
    out.index = pd.DatetimeIndex(idx, name="t")
    return out.sort_index()


def _day(n: int = 375) -> S.Day:
    t = np.arange(555, 555 + n)
    o = np.full(n, 25000.0)
    h = o + 5.0
    l = o - 5.0
    c = o + 1.0
    return S.Day(
        date=pd.Timestamp("2026-01-01").date(),
        t=t, o=o, h=h, l=l, c=c,
        vol=np.ones(n), vwap=np.full(n, 24990.0),
        atr=np.full(n, 10.0), spread=np.full(n, NB.SPREAD_PROXY),
    )


def _zone(idx: int, side: int) -> dict:
    return {
        "idx": idx, "dir": "bull" if side > 0 else "bear",
        "top": 25004.0, "bottom": 24996.0,
    }


def _metrics(n: int = 31, mean: float = 0.2, sessions: int = 100) -> dict:
    good = n >= NB.MIN_N
    return {
        "sessions": sessions, "total_sessions": 300, "train_sessions": 210,
        "valid_first": "2017-07-17", "valid_last": "2026-09-25",
        "cut_date": "2022-01-03", "train_n": 64,
        "train_mean_R": 0.1, "holdout_n": n, "holdout_sessions": 30,
        "mean_R": mean, "holdout_wr": 55.0,
        "ci_low": 0.05 if good else -0.2, "ci_high": 0.35,
        "placebo_p": 0.01, "same_bar_target_share": 0.0,
        "gap_stop_share": 0.0, "spread_assumed": NB.SPREAD_PROXY,
        "skipped_risk": 0, "fill_honest": True,
        "sweep": [{"spread_pts": p, "n": n, "mean_R": mean if good else -0.2}
                  for p in NB.SPREAD_POINTS],
        "first_session": "2017-07-17", "last_session": "2026-09-25",
    }


@pytest.mark.slow
def test_constants_and_gate_text_are_verbatim():
    assert NB.ID == "W12" and NB.TOPIC == "nifty_baseline"
    assert NB.VARIANT == "mss5_next_open"
    assert NB.SWING == 5 and NB.HTF_MIN == 5 and NB.STRICT_FVG is True
    assert NB.VWAP_ON is True and NB.RR == 1.0
    assert NB.TIMING == "B"
    assert NB.SPREAD_PROXY == 0.5
    assert NB.SPREAD_POINTS == (0.25, 0.5, 1.0)
    assert NB.SESSION_OPEN == 9 * 60 + 15
    assert NB.SESSION_CLOSE == 15 * 60 + 30
    assert NB.LAST_ENTRY == 15 * 60 + 15
    assert NB.N_BOOT == 5000 and NB.N_PERM == 10000
    assert NB.SEED == S.SEED and NB.TRAIN_FRAC == 0.70 and NB.MIN_N == 30
    assert NB.VALID_SESSION_MIN_BARS == 60 and NB.VALID_SESSION_VOLUME_FRAC == 0.50
    assert str(NB.TZ) == "Asia/Kolkata"
    assert "NSE_NIFTY50-INDEX__1.parquet" in NB.NIFTY_PARQUET
    with open(os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "STATE.md")) as fh:
        assert NB.GATE_TEXT in fh.read()


@pytest.mark.slow
def test_load_nifty_maps_contract_and_filters_session_clock(tmp_path):
    d = "2026-09-25"
    raw = pd.DataFrame({
        "ts": [f"{d}T09:14:00+05:30", f"{d}T09:15:00+05:30",
               f"{d}T10:00:00+05:30", f"{d}T15:29:00+05:30",
               f"{d}T15:30:00+05:30"],
        "open": [1.0, 25000.0, 25010.0, 25020.0, 25020.0],
        "high": [1.0, 25005.0, 25015.0, 25025.0, 25020.0],
        "low": [1.0, 24995.0, 25005.0, 25015.0, 25020.0],
        "close": [1.0, 25001.0, 25012.0, 25022.0, 25020.0],
        "volume": [0, 10, 20, 30, 40], "oi": [None] * 5,
    })
    path = tmp_path / "nifty.parquet"
    raw.to_parquet(path, index=False)
    frame = NB.load_nifty(str(path))
    assert list(frame.columns) == list(oos_yf.BAR_COLUMNS)
    assert str(frame.index.tz) == "Asia/Kolkata"
    assert len(frame) == 3
    assert frame.index[0].hour == 9 and frame.index[0].minute == 15
    assert frame.index[-1].hour == 15 and frame.index[-1].minute == 29
    assert (frame["spread_pts"] == NB.SPREAD_PROXY).all()
    assert (frame["ticks"] == 1).all()
    assert frame["vol"].tolist() == [10.0, 20.0, 30.0]


def test_session_vwap_starts_at_session_open_not_0930():
    frame = _bars(["2026-01-01"], n=70)
    vwap = NB.session_vwap(frame)
    typical = (frame["h"] + frame["l"] + frame["c"]) / 3.0
    vol = frame["vol"].to_numpy(float)
    assert np.isfinite(vwap).all()
    assert vwap.iloc[0] == pytest.approx(typical.iloc[0])
    assert vwap.iloc[20] == pytest.approx(
        float(np.cumsum(typical.to_numpy() * vol)[20] / np.cumsum(vol)[20])
    )


def test_build_days_uses_ist_clock_and_causal_atr():
    frame = _bars(["2026-01-01", "2026-01-02"], n=70)
    days = NB.build_days(frame)
    assert len(days) == 2
    assert int(days[0].t.min()) == NB.SESSION_OPEN
    assert int(days[0].t.max()) == NB.SESSION_OPEN + 69
    assert np.isfinite(days[0].vwap).all() and np.isfinite(days[0].atr).all()
    assert np.allclose(days[0].spread, NB.SPREAD_PROXY)
    assert str(days[0].date) == "2026-01-01"


def test_events_and_zones_uses_frozen_primitives(monkeypatch):
    frame = _bars(["2026-01-01"], n=70)
    seen = {}

    def fake_htf(df):
        seen["htf_rows"] = len(df)
        return {(5, 5): "mss5"}

    def fake_fvg(df):
        seen["fvg_rows"] = len(df)
        return {True: "strict"}

    monkeypatch.setattr(NB.study, "_htf_mss", fake_htf)
    monkeypatch.setattr(NB.study, "_fvg_zones", fake_fvg)
    mss, zones = NB.events_and_zones(frame)
    assert mss == "mss5" and zones == "strict"
    assert seen == {"htf_rows": len(frame), "fvg_rows": len(frame)}


def test_no_entry_after_15_15_and_fill_honesty():
    day = _day()
    late = NB.run_baseline([day], {day.date: [{"idx": 361, "htf_idx": 0, "dir": 1}]},
                           {day.date: [_zone(362, 1)]})
    assert late == []
    early = NB.run_baseline([day], {day.date: [{"idx": 100, "htf_idx": 0, "dir": 1}]},
                            {day.date: [_zone(101, 1)]})
    assert len(early) == 1
    assert early[0]["entry_idx"] == 102 and early[0]["entry_t"] == 102 + 555
    assert early[0]["exit"] != "target"
    assert IC.fill_honesty_checks() == {
        "no_entry_bar_profit_exit": True,
        "gap_stop_fills_at_open": True,
        "same_bar_target_disclosed": True,
    }
    assert NB.fill_honesty_checks() == IC.fill_honesty_checks()


def test_split_dates_is_chronological_7030():
    dates = _dates(10)
    train, holdout, cut = NB.split_dates(dates)
    assert train + holdout == dates
    assert len(train) == 7 and len(holdout) == 3
    assert cut == holdout[0] and max(train) < min(holdout)


def test_valid_session_filter_and_split_use_only_usable_sessions():
    dates = _dates(12)
    frame = _bars(dates, n=70)
    by_date = pd.Index([str(x) for x in frame.index.date])
    frame.loc[by_date.isin(dates[:4]), "vol"] = 0.0
    valid = NB.valid_session_dates(frame)
    assert valid == dates[4:]
    train, holdout, cut = NB.split_dates(valid)
    assert train + holdout == valid
    assert (len(train), len(holdout), cut) == (5, 3, dates[9])


def test_valid_session_volume_fraction_boundary_is_inclusive_at_half():
    dates = _dates(4)
    frame = _bars(dates, n=70)
    by_date = pd.Index([str(x) for x in frame.index.date])
    for i, nonzero in enumerate((0, 34, 35, 70)):
        mask = by_date == dates[i]
        frame.loc[mask, "vol"] = 0.0
        positions = np.flatnonzero(mask)
        frame.iloc[positions[:nonzero], frame.columns.get_loc("vol")] = 100.0
    assert NB.valid_session_dates(frame) == dates[2:]


def test_matched_placebo_is_seeded_and_one_sided():
    day = _day()
    trade = {
        "date": day.date, "risk": 8.0, "R": 0.2,
        "entry": 25000.0, "side": 1,
    }
    p1 = NB.matched_placebo_p([trade], [day], n_perm=20)
    p2 = NB.matched_placebo_p([trade], [day], n_perm=20)
    assert p1 == p2 and 0.0 < p1 <= 1.0
    assert np.isnan(NB.matched_placebo_p([], [day]))


def test_gate_is_fail_closed():
    assert NB.gate_result(_metrics()) == "PASS"
    assert NB.gate_result(_metrics(n=29)) == "INSUFFICIENT"
    assert NB.gate_result(_metrics(sessions=3)) == "INSUFFICIENT"
    for field, value in (("ci_low", -0.01), ("placebo_p", 0.06),
                         ("fill_honest", False)):
        bad = _metrics()
        bad[field] = value
        assert NB.gate_result(bad) == "FAIL"
    bad = _metrics()
    bad["sweep"] = [{**row, "mean_R": -1.0} for row in bad["sweep"]]
    assert NB.gate_result(bad) == "FAIL"
    bad = _metrics()
    bad["train_n"] = 0
    assert NB.gate_result(bad) == "FAIL"
    assert "GATE (a) FAIL" in NB.build_record(bad)["note"]


def test_build_record_has_exact_schema_and_loud_disclosure():
    record = NB.build_record(_metrics())
    assert set(record) == RECORD_KEYS
    assert set(record["numbers"]) == NUMBER_KEYS
    assert record["id"] == "W12" and record["topic"] == "nifty_baseline"
    assert record["variant"] == "mss5_next_open"
    assert record["gate_result"] == "PASS"
    assert record["numbers"]["spread_assumed"] == 0.5
    assert record["numbers"]["cut_date"] == "2022-01-03"
    assert set(record["numbers"]["cost_sweep"]) == {"0.25", "0.5", "1.0"}
    assert record["artifact"] == NB.ARTIFACT
    note = record["note"].lower()
    for snippet in (
        "assumed", "not observed", "no bid/ask", "volume", "proxy",
        "asia/kolkata", "15:15", "09:15", "70/30", "one variant", "no tuning",
        "skipped", "same-bar", "gap", "bootstrap", "placebo", "nifty",
        "valid session rule", "data-integrity correction", "recomputed",
        "train sessions", "holdout sessions", NB.GATE_TEXT.lower(),
    ):
        assert snippet in note, snippet


def test_run_all_is_offline_and_emits_one_record(monkeypatch):
    frame = _bars(_dates(10), n=70)

    def forbidden(*_args, **_kwargs):
        raise AssertionError("network fetch attempted")

    monkeypatch.setattr(oos_yf.yf, "download", forbidden)
    monkeypatch.setattr(NB, "load_nifty", lambda *_a, **_kw: frame)
    monkeypatch.setattr(NB, "events_and_zones", lambda _f: ({}, {}))
    monkeypatch.setattr(NB, "matched_placebo_p", lambda *_a, **_kw: 0.5)

    record, meta = NB.run_all(path="unused.parquet")
    assert set(record) == RECORD_KEYS
    assert record["gate_result"] == "INSUFFICIENT"
    assert record["numbers"]["holdout_n"] == 0
    assert meta["network_calls"] == 0
    assert meta["train_sessions"] == 7 and meta["holdout_sessions"] == 3
    assert meta["cut_date"] == frame.index[0].date().isoformat() or meta["cut_date"]


def test_write_results_and_main_write_the_item_json(monkeypatch, tmp_path):
    record = NB.build_record(_metrics())
    path = tmp_path / "W12_nifty_baseline.json"
    NB.write_results(str(path), record)
    assert json.loads(path.read_text()) == record

    monkeypatch.setattr(NB, "run_all", lambda **_kw: (record, {}))
    monkeypatch.setattr(NB, "ITEM", "W12_nifty_baseline.json")
    assert NB.main(outdir=str(tmp_path)) == 0
    saved = json.loads((tmp_path / "W12_nifty_baseline.json").read_text())
    assert saved["id"] == "W12"
