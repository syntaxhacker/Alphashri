"""TDD tests for W15 — MNQ=F micro-contract NY-session check (research only).

Written before the study module exists (RED first). No test calls yfinance:
every download is injected through ``oos_yf.fetch_all_chunks``.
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
from scripts.research.vwap_mss_fvg.variants import mnq_ny_session as MN  # noqa: E402

pytestmark = pytest.mark.unit


RECORD_KEYS = {
    "id", "topic", "variant", "gate_result", "numbers", "artifact", "note"
}
NUMBER_KEYS = {
    "sessions", "n", "wr", "mean_R", "ci_low", "placebo_p",
    "same_bar_target_share", "cost_sweep", "nq_corr",
    "identical_close_frac", "independent",
}
VARIANTS = ("mnq_mss5_next_open", "mnq_frozen_v2", "independence_check")


def _raw(symbol: str, start: str = "2026-11-20", periods: int = 90) -> pd.DataFrame:
    """A tiny RTH frame with a yfinance MultiIndex (never fetched from network)."""
    open_et = pd.Timestamp(start) + pd.Timedelta(hours=9, minutes=30)
    idx = pd.date_range(open_et, periods=periods, freq="min", tz="America/New_York")
    columns = {
        "Open": np.linspace(100.0, 101.0, periods),
        "High": np.linspace(101.0, 102.0, periods),
        "Low": np.linspace(99.0, 100.0, periods),
        "Close": np.linspace(100.5, 101.5, periods),
        "Volume": np.full(periods, 10.0),
    }
    cols = pd.MultiIndex.from_product(
        [list(columns), [symbol]], names=["Price", "Ticker"]
    )
    return pd.DataFrame(np.column_stack(list(columns.values())), index=idx, columns=cols)


def _parquet() -> pd.DataFrame:
    idx = pd.DatetimeIndex(
        ["2026-07-13 13:30+00:00", "2026-09-15 14:00+00:00"], tz="UTC"
    )
    frame = pd.DataFrame(
        {col: np.full(len(idx), 100.0) for col in oos_yf.BAR_COLUMNS}, index=idx
    )
    frame["spread_pts"] = [1.0, 2.0]
    return frame


def _metrics(n: int = 31) -> dict:
    return {
        "sessions": 8, "n": n, "wr": 55.0, "mean_R": 0.2,
        "ci_low": 0.05 if n >= MN.MIN_N else -0.2, "ci_high": 0.35,
        "placebo_p": 0.01, "same_bar_target_share": 0.0,
        "gap_stop_share": 0.0,
        "cost_sweep": {key: 0.2 for key in MN.COST_KEYS},
        "fill_honest": True,
        "sessions_list": ["2026-11-19", "2026-11-27"],
        "chunk_statuses": ["ok"] * len(MN.chunk_windows()),
        "spread_assumed": MN.FROZEN_SPREAD,
    }


def _trades(n: int = 31) -> list[dict]:
    return [
        {
            "date": "2026-11-20", "entry_t": 600 + i, "side": -1, "R": 0.2,
            "gross": 1.2, "net": 1.2 - MN.FROZEN_SPREAD, "risk": 5.0,
            "spread": MN.FROZEN_SPREAD, "exit": "target", "bars": 1,
            "fvg_idx": 10, "same_bar_target": False, "entry_idx": 11,
        }
        for i in range(n)
    ]


# --------------------------------------------------------------------------
# contract / constants
# --------------------------------------------------------------------------

@pytest.mark.slow
def test_constants_windows_and_gate_text_are_verbatim():
    assert MN.SYMBOL_MNQ == "MNQ=F" and MN.SYMBOL_NQ == "NQ=F"
    assert MN.TARGET_START == oos_yf.TARGET_START
    assert MN.TARGET_END == oos_yf.TARGET_END
    assert MN.END_EXCLUSIVE == oos_yf.END_EXCLUSIVE
    assert MN.CHUNK_DAYS == oos_yf.CHUNK_DAYS
    assert MN.chunk_windows() == oos_yf.chunk_windows()
    assert len(MN.chunk_windows()) >= 2
    assert MN.FROZEN_SPREAD == 1.1223217391305957
    assert MN.MIN_N == 30 and MN.ALPHA == 0.05
    assert MN.N_BOOT == 5000 and MN.N_PERM == 10000
    assert MN.SPREAD_MULTIPLIERS == (0.5, 1.0, 2.0)
    assert MN.COST_KEYS == ("0.5", "1.0", "2.0")
    assert MN.CORR_MIN == 0.99 and MN.IDENTICAL_MIN == 0.5
    with open(os.path.join(ROOT, "reports", "VWAP_MSS_FVG", "LOOP", "STATE.md")) as fh:
        state = fh.read()
    assert MN.GATE_TEXT in state


def test_pre_registered_variants_are_exactly_three():
    assert MN.VARIANTS == VARIANTS
    assert MN.SWING == 5 and MN.HTF_MIN == 5 and MN.STRICT_FVG is True
    assert MN.TIMING == "B" and MN.VWAP_ON is True


# --------------------------------------------------------------------------
# data path — reuses oos_yf, no network
# --------------------------------------------------------------------------

def test_fetch_symbol_reuses_yahoo_loader_and_restores_global(monkeypatch):
    def forbidden(*_args, **_kwargs):
        raise AssertionError("network fetch attempted")

    monkeypatch.setattr(oos_yf.yf, "download", forbidden)
    calls: list[tuple[str, str, str]] = []

    def fake(symbol: str, start: str, end: str) -> pd.DataFrame:
        calls.append((symbol, start, end))
        return _raw(symbol, start)

    before = oos_yf.SYMBOL
    frame, manifest = MN.fetch_symbol(
        "MNQ=F", spread_pts=MN.FROZEN_SPREAD, downloader=fake
    )
    assert len(calls) == len(MN.chunk_windows())
    assert all(call[0] == "MNQ=F" for call in calls)
    assert [row["status"] for row in manifest] == ["ok"] * len(calls)
    assert list(frame.columns) == list(oos_yf.BAR_COLUMNS)
    assert str(frame.index.tz) == "UTC" and frame.index.is_unique
    assert np.allclose(frame["spread_pts"].to_numpy(float), MN.FROZEN_SPREAD)
    assert (frame["ticks"] == 1).all()
    assert oos_yf.SYMBOL == before


def test_fetch_symbol_records_failed_chunks(monkeypatch):
    def forbidden(*_args, **_kwargs):
        raise AssertionError("network fetch attempted")

    monkeypatch.setattr(oos_yf.yf, "download", forbidden)
    windows = MN.chunk_windows()

    def fake(_symbol: str, start: str, _end: str) -> pd.DataFrame:
        if start == windows[0][0]:
            raise RuntimeError("simulated upstream failure")
        if start == windows[1][0]:
            return _raw("MNQ=F", start).iloc[:0]
        return _raw("MNQ=F", start)

    frame, manifest = MN.fetch_symbol("MNQ=F", downloader=fake)
    assert [row["status"] for row in manifest] == [
        "error", "empty", *["ok"] * (len(windows) - 2)
    ]
    assert len(frame) > 0 and frame.index.is_unique


def test_prepare_rth_keeps_0930_to_1559_et_only():
    idx = pd.DatetimeIndex(
        [
            "2026-11-20 14:29:00+00:00",  # 09:29 ET — excluded
            "2026-11-20 14:30:00+00:00",  # 09:30 ET — included
            "2026-11-20 20:30:00+00:00",  # 15:30 ET — kept in frame
            "2026-11-20 21:00:00+00:00",  # 16:00 ET — excluded
        ],
        tz="UTC",
    )
    frame = pd.DataFrame(
        {col: np.ones(len(idx)) * 100.0 for col in oos_yf.BAR_COLUMNS}, index=idx
    )
    et = MN.prepare_rth(frame)
    assert str(et.index.tz) == "America/New_York"
    assert [str(t.time()) for t in et.index] == ["09:30:00", "15:30:00"]
    # entry_allowed enforces the no-entry-after-15:30 rule separately
    assert not S.entry_allowed(15 * 60 + 30, 100.0, 100.0, -1, True)


def test_filter_v2_restores_day_keyed_date_for_matched_placebo(monkeypatch):
    import datetime as _dt

    day_date = _dt.date(2026, 11, 20)
    fake_day = type("D", (), {"date": day_date})()
    trades = [{"date": day_date, "fvg_idx": 0, "R": 0.1, "risk": 5.0}]

    def fake_enrich(rows, days):
        # v2.enrich_trades stringifies the date; the placebo needs the day key.
        return [{**row, "date": str(row["date"])} for row in rows]

    monkeypatch.setattr(MN.v2, "enrich_trades", fake_enrich)
    monkeypatch.setattr(MN.v2, "passes_filter", lambda *_a, **_k: True)
    out = MN.filter_v2(trades, [fake_day], {})
    assert out[0]["date"] == day_date
    assert not isinstance(out[0]["date"], str)


def test_fill_honesty_checks_are_real_contract_checks():
    assert MN.fill_honesty_checks() == {
        "no_entry_bar_profit_exit": True,
        "gap_stop_fills_at_open": True,
        "same_bar_target_disclosed": True,
    }


# --------------------------------------------------------------------------
# independence check
# --------------------------------------------------------------------------

def _close_frame(times, prices) -> pd.DataFrame:
    idx = pd.DatetimeIndex(times, tz="UTC")
    return pd.DataFrame({"c": np.asarray(prices, float)}, index=idx)


def test_independence_flags_identical_feed():
    times = pd.date_range("2026-11-20 15:00", periods=60, freq="min", tz="UTC")
    prices = 25000.0 + np.arange(60) * 0.25
    mnq = _close_frame(times, prices)
    nq = _close_frame(times, prices)  # byte-identical closes
    info = MN.independence(mnq, nq)
    assert info["common_bars"] == 60
    assert info["nq_corr"] == pytest.approx(1.0)
    assert info["identical_close_frac"] == pytest.approx(1.0)
    assert info["independent"] is False
    assert info["independence_basis"] == MN.INDEPENDENCE_BASIS
    assert info["gate_result"] == "PASS"  # check completed; verdict in `independent`


def test_independence_passes_when_series_differ():
    times = pd.date_range("2026-11-20 15:00", periods=60, freq="min", tz="UTC")
    mnq = _close_frame(times, 100.0 + np.arange(60) * 0.1)
    nq = _close_frame(times, 500.0 + np.arange(60) * 3.0 + np.sin(np.arange(60)))
    info = MN.independence(mnq, nq)
    assert info["nq_corr"] < MN.CORR_MIN
    assert info["identical_close_frac"] == 0.0
    assert info["independent"] is True
    assert info["gate_result"] == "PASS"


def test_high_corr_with_low_identical_closes_is_still_not_independent():
    """W15 correction: corr>0.99 alone decides; identical fraction is descriptive."""
    times = pd.date_range("2026-11-20 15:00", periods=120, freq="min", tz="UTC")
    base = 26000.0 + np.arange(120) * 0.25
    mnq = _close_frame(times, base)
    nq = _close_frame(times, base + 0.75)  # same index, different last print
    info = MN.independence(mnq, nq)
    assert info["nq_corr"] == pytest.approx(1.0)
    assert info["identical_close_frac"] == 0.0  # low, but not a veto
    assert info["independent"] is False
    assert "corr>0.99 same underlying index" in info["independence_basis"]


def test_moderate_corr_is_independent():
    rng = np.random.default_rng(7)
    base = rng.normal(0.0, 0.001, 400)
    other = 0.6 * base + np.sqrt(1.0 - 0.6 ** 2) * rng.normal(0.0, 0.001, 400)
    times = pd.date_range("2026-11-20 15:00", periods=400, freq="min", tz="UTC")
    info = MN.independence(
        _close_frame(times, 100.0 * np.cumprod(1.0 + base)),
        _close_frame(times, 100.0 * np.cumprod(1.0 + other)),
    )
    assert 0.5 < info["nq_corr"] < 0.7  # ~0.6
    assert info["independent"] is True


def test_independence_record_pins_basis_and_false_verdict():
    metrics = {
        "sessions": 15, "nq_corr": 0.999779, "identical_close_frac": 0.237213,
        "independent": False, "independence_basis": MN.INDEPENDENCE_BASIS,
        "gate_result": "PASS", "note": "same underlying index",
    }
    record = MN.build_record("independence_check", metrics)
    assert set(record["numbers"]) == NUMBER_KEYS | {"independence_basis"}
    assert record["numbers"]["independent"] is False
    assert record["numbers"]["independence_basis"] == (
        "corr>0.99 same underlying index; identical-close fraction is descriptive only"
    )
    assert record["numbers"]["nq_corr"] == 0.999779
    assert record["numbers"]["identical_close_frac"] == 0.237213


def test_independence_is_insufficient_without_overlap():
    a = _close_frame(pd.date_range("2026-11-20 15:00", periods=5, freq="min", tz="UTC"),
                     np.arange(5) + 100.0)
    b = _close_frame(pd.date_range("2026-11-25 15:00", periods=5, freq="min", tz="UTC"),
                     np.arange(5) + 100.0)
    info = MN.independence(a, b)
    assert info["common_bars"] == 0
    assert info["independent"] is None
    assert info["gate_result"] == "INSUFFICIENT"


# --------------------------------------------------------------------------
# gate / records / ledger
# --------------------------------------------------------------------------

def test_gate_is_from_state_md_and_fails_closed():
    assert MN.gate_result(_metrics(), independent=True) == "PASS"
    assert MN.gate_result(_metrics(n=29), independent=True) == "INSUFFICIENT"
    assert MN.gate_result(_metrics(), independent=False) == "FAIL"
    bad = _metrics()
    bad["ci_low"] = -0.01
    assert MN.gate_result(bad, independent=True) == "FAIL"
    bad = _metrics()
    bad["placebo_p"] = 0.06
    assert MN.gate_result(bad, independent=True) == "FAIL"
    bad = _metrics()
    bad["fill_honest"] = False
    assert MN.gate_result(bad, independent=True) == "FAIL"
    bad = _metrics()
    bad["cost_sweep"] = {key: -1.0 for key in MN.COST_KEYS}
    assert MN.gate_result(bad, independent=True) == "FAIL"


def test_build_record_has_exact_schema_and_discloses_assumptions():
    metrics = _metrics()
    metrics.update({
        "gate_result": "INSUFFICIENT", "nq_corr": None,
        "identical_close_frac": None, "independent": None,
        "note": "frozen spread 1.122322 assumed; NY RTH; MNQ micro; no bid/ask",
    })
    record = MN.build_record("mnq_mss5_next_open", metrics)
    assert set(record) == RECORD_KEYS
    assert set(record["numbers"]) == NUMBER_KEYS
    assert record["id"] == "W15" and record["topic"] == "mnq_ny_session"
    assert record["variant"] == "mnq_mss5_next_open"
    assert record["numbers"]["n"] == 31 and record["numbers"]["cost_sweep"] == {
        key: 0.2 for key in MN.COST_KEYS
    }
    assert record["artifact"] == MN.ARTIFACT
    for snippet in ("Dukascopy", "assumed", "Yahoo", "MNQ", "RTH", "15:30",
                    "HTF", "gap", "same-bar", "0.5", "1.0", "2.0", MN.GATE_TEXT):
        assert snippet.lower() in record["note"].lower()


def test_build_ledger_row_reports_worst_strategy_gate_not_independence_pass():
    base = {**_metrics(), "gate_result": "INSUFFICIENT", "nq_corr": None,
            "identical_close_frac": None, "independent": None, "note": "baseline"}
    f2 = {**base, "n": 5, "mean_R": -0.6, "note": "v2"}
    ind = {"sessions": 15, "nq_corr": 0.999779, "identical_close_frac": 0.24,
           "independent": False, "independence_basis": MN.INDEPENDENCE_BASIS,
           "gate_result": "PASS", "note": "independence"}
    records = [
        MN.build_record("mnq_mss5_next_open", base),
        MN.build_record("mnq_frozen_v2", f2),
        MN.build_record("independence_check", ind),
    ]
    row = MN.build_ledger_row(records, {"spread_pts": MN.FROZEN_SPREAD})
    assert "| INSUFFICIENT |" in row
    assert "| PASS |" not in row  # independence PASS is not a strategy validation
    assert ("MNQ not independent of NQ (corr 0.999779); "
            "gate (d) not satisfied in substance") in row


def test_append_ledger_row_is_locked_and_idempotent(tmp_path):
    ledger = tmp_path / "LEDGER.md"
    ledger.write_text("# header\n\n| L01 | old | row |\n")
    row = "| W15 | mnq_ny_session | three variants | INSUFFICIENT | n | artifact | next |\n"
    MN.append_ledger_row(str(ledger), row)
    first = ledger.read_text()
    assert first.endswith(row)
    MN.append_ledger_row(str(ledger), row)
    assert ledger.read_text() == first  # no duplicate W15 row


def test_replace_w15_row_is_locked_in_place_and_idempotent(tmp_path):
    ledger = tmp_path / "LEDGER.md"
    old_next = "no promotion; MNQ=F is the same Nasdaq-100 index as NQ=F"
    new_next = (
        "no promotion; MNQ not independent of NQ (corr 0.999779); "
        "gate (d) not satisfied in substance"
    )
    row = (
        f"| W15 | topic | variant | INSUFFICIENT | "
        f"nq_corr=0.999779 identical=0.237213 independent=True spread=1.12 | "
        f"artifact | {old_next} |\n"
    )
    ledger.write_text("# header\n\n| L01 | old | row |\n" + row)
    original_lines = len(ledger.read_text().splitlines())

    changed = MN.replace_w15_row(str(ledger), (
        ("independent=True spread=", "independent=False spread="),
        (old_next, new_next),
    ))
    text = ledger.read_text()
    assert changed is True
    assert text.count("| W15 |") == 1
    assert len(text.splitlines()) == original_lines  # no second row appended
    assert "independent=False spread=" in text and new_next in text
    assert MN.replace_w15_row(str(ledger), (
        ("independent=True spread=", "independent=False spread="),
        (old_next, new_next),
    )) is False
    assert ledger.read_text() == text  # idempotent


@pytest.mark.slow
def test_run_all_fetches_once_per_symbol_and_writes_exact_schema(monkeypatch, tmp_path):
    def forbidden(*_args, **_kwargs):
        raise AssertionError("network fetch attempted")

    monkeypatch.setattr(oos_yf.yf, "download", forbidden)
    fetched: list[str] = []

    def fake_download(symbol: str, start: str, _end: str) -> pd.DataFrame:
        return _raw(symbol, start)

    real_fetch = MN.fetch_symbol

    def spy(symbol, spread_pts=0.0, downloader=None):
        fetched.append(symbol)
        return real_fetch(symbol, spread_pts=spread_pts, downloader=downloader)

    monkeypatch.setattr(MN, "fetch_symbol", spy)
    monkeypatch.setattr(MN, "collect_baseline", lambda *_a, **_k: _trades())
    monkeypatch.setattr(MN, "filter_v2", lambda trades, *_a, **_k: trades[:20])
    monkeypatch.setattr(MN, "trade_metrics", lambda trades, *_a, **_k: _metrics(len(trades)))
    monkeypatch.setattr(
        MN, "independence",
        lambda *_a, **_k: {
            "common_bars": 1000, "nq_corr": 0.9995,
            "identical_close_frac": 0.8, "independent": False,
            "independence_basis": MN.INDEPENDENCE_BASIS,
            "gate_result": "PASS", "note": "same index feed",
        },
    )

    records, meta = MN.run_all(
        downloader=fake_download, parquet=_parquet(), spread_pts=MN.FROZEN_SPREAD
    )
    assert fetched == list(MN.SYMBOLS)
    assert [r["variant"] for r in records] == list(VARIANTS)
    assert meta["fetches_per_symbol"] == 1
    assert meta["independence"]["independent"] is False
    for row in records:
        assert set(row) == RECORD_KEYS
        expected = NUMBER_KEYS | (
            {"independence_basis"} if row["variant"] == "independence_check" else set()
        )
        assert set(row["numbers"]) == expected
        assert row["gate_result"] in {"PASS", "FAIL", "INSUFFICIENT"}

    path = tmp_path / "W15_mnq_ny_session.json"
    MN.write_results(str(path), records)
    assert json.loads(path.read_text()) == records
