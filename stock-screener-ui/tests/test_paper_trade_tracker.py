"""Unit tests for scripts/paper_trade_tracker.py (no network).

Mini-cache fixtures are synthetic daily frames whose signal-day (idx 280)
features are known by construction: an early high spike sets H252, wide
or narrow bar ranges set Wilder ATR, and the signal bar's open sets the
gap-up flag. Dates are consecutive calendar days stored at the lb500
convention (IST session D stamped (D-1) 18:30 UTC).
"""
import pickle
import sys
from datetime import date, timedelta
from pathlib import Path

import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import paper_trade_tracker as tracker  # noqa: E402

pytestmark = pytest.mark.unit

START = date(2025, 1, 1)
T_IDX = 280


def date_at(idx: int) -> str:
    return (START + timedelta(days=idx)).isoformat()


def _session_ts(day: date) -> pd.Timestamp:
    base = pd.Timestamp(day) - pd.Timedelta(days=1)
    return (base.normalize() + pd.Timedelta(hours=18, minutes=30)).tz_localize("UTC")


def make_frame(
    *,
    half_range: float = 6.0,
    spike_idx: int = 30,
    spike_high: float = 150.0,
    touch_idx: int | None = None,
    touch_high: float = 130.0,
    signal_open: float = 125.0,
    signal_high: float = 147.0,
    signal_low: float = 120.0,
    close_t: float = 145.0,
    tail: int = 0,
    entry_open: float = 146.0,
    exit_close: float = 160.0,
    hold_touch: bool = False,
    with_deliv: bool = True,
) -> pd.DataFrame:
    n = T_IDX + 1 + tail
    opens = [100.0] * n
    highs = [100.0 + half_range] * n
    lows = [100.0 - half_range] * n
    closes = [100.0] * n
    highs[spike_idx] = spike_high
    if touch_idx is not None:
        highs[touch_idx] = touch_high
    opens[T_IDX], highs[T_IDX], lows[T_IDX], closes[T_IDX] = (
        signal_open, signal_high, signal_low, close_t,
    )
    for j in range(1, tail + 1):
        i = T_IDX + j
        opens[i] = entry_open
        highs[i] = entry_open + 1.0
        lows[i] = entry_open - 3.0
        closes[i] = entry_open + 4.0
    if tail:
        closes[T_IDX + tail] = exit_close
    if hold_touch and tail >= 2:
        highs[T_IDX + 2] = spike_high + 1.0
    index = pd.DatetimeIndex([_session_ts(START + timedelta(days=i)) for i in range(n)])
    data = {
        "open": opens, "high": highs, "low": lows, "close": closes,
        "volume": [10_000.0] * n, "oi": [0.0] * n,
    }
    if with_deliv:
        data["deliv_per"] = [55.0] * n
    return pd.DataFrame(data, index=index)


def hot_frame(**kwargs) -> pd.DataFrame:
    """Passes S2 base + ATR>4 + gap-up (both strategies, wide ranges)."""
    return make_frame(**kwargs)


def low_atr_frame() -> pd.DataFrame:
    """S2 base passes, ATR%<4 and no gap-up: no strategy fires."""
    return make_frame(
        half_range=1.0, signal_open=100.0, signal_high=146.0, signal_low=144.0,
        with_deliv=False,
    )


def gap_only_frame() -> pd.DataFrame:
    """S2 base + gap-up passes, ATR%<4 fails Card1."""
    return make_frame(
        half_range=1.0, signal_open=103.0, signal_high=146.0, signal_low=102.0,
        with_deliv=False,
    )


def dsl_fail_frame() -> pd.DataFrame:
    """Touched at T-3 (DSL=3) despite hot ATR and valid distance."""
    return make_frame(
        spike_high=120.0, touch_idx=T_IDX - 3, touch_high=130.0, close_t=124.0,
    )


def dist_fail_frame() -> pd.DataFrame:
    """33% below H252 (dist gate fails) despite gap-up and hot ATR."""
    return make_frame(
        signal_open=103.0, signal_high=104.0, signal_low=99.0, close_t=100.0,
    )


def write_cache(cache_dir: Path, frames: dict[str, pd.DataFrame]) -> Path:
    cache_dir.mkdir(parents=True, exist_ok=True)
    for symbol, frame in frames.items():
        with open(cache_dir / f"{symbol}.lb500.v3.pkl", "wb") as fh:
            pickle.dump(frame, fh)
    return cache_dir


@pytest.fixture()
def mini_cache(tmp_path: Path) -> Path:
    frames = {
        "HOT": hot_frame(),
        "LOWATR": low_atr_frame(),
        "GAPONLY": gap_only_frame(),
        "DSLKILL": dsl_fail_frame(),
        "DISTFAIL": dist_fail_frame(),
        "NIFTY": hot_frame(),  # index file must be excluded by the loader
    }
    return write_cache(tmp_path / "cache", frames)


def test_loader_excludes_index_and_dated_snapshots(mini_cache, tmp_path):
    dated = mini_cache / "HOT.2025-01-01.lb500.v3.pkl"
    with open(dated, "wb") as fh:
        pickle.dump(hot_frame(), fh)
    series = tracker.load_cache(mini_cache)
    assert "NIFTY" not in series
    assert "HOT.2025-01-01" not in series
    assert series["HOT"].dates[T_IDX] == date_at(T_IDX)
    assert series["HOT"].deliv_per[T_IDX] == 55.0
    assert series["GAPONLY"].deliv_per == []  # optional column absent -> empty


def test_compute_features_card1_conditions(mini_cache):
    series = tracker.load_cache(mini_cache)
    hot = tracker.compute_features(series["HOT"], T_IDX)
    assert hot["h252"] == pytest.approx(150.0)
    assert hot["dist_pct"] == pytest.approx((150.0 - 145.0) / 150.0 * 100.0)
    assert hot["dsl_is_inf"] is True  # no touched session at idx>=252
    assert hot["atr_pct"] > 4.0
    assert hot["gap_up_last3"] is True
    assert hot["gap_max_last3_pct"] == pytest.approx(25.0)
    assert tracker.strategy_matches(tracker.STRATEGY_CARD1, hot, T_IDX)
    assert tracker.strategy_matches(tracker.STRATEGY_GAP_CHASE, hot, T_IDX)

    low = tracker.compute_features(series["LOWATR"], T_IDX)
    assert low["dist_pct"] == pytest.approx(hot["dist_pct"])
    assert low["atr_pct"] < 4.0
    assert low["gap_up_last3"] is False
    assert not tracker.strategy_matches(tracker.STRATEGY_CARD1, low, T_IDX)
    assert not tracker.strategy_matches(tracker.STRATEGY_GAP_CHASE, low, T_IDX)

    gaponly = tracker.compute_features(series["GAPONLY"], T_IDX)
    assert gaponly["atr_pct"] < 4.0
    assert gaponly["gap_up_last3"] is True
    assert not tracker.strategy_matches(tracker.STRATEGY_CARD1, gaponly, T_IDX)
    assert tracker.strategy_matches(tracker.STRATEGY_GAP_CHASE, gaponly, T_IDX)


def test_compute_features_dsl_and_dist_gates(mini_cache):
    series = tracker.load_cache(mini_cache)
    dsl = tracker.compute_features(series["DSLKILL"], T_IDX)
    assert dsl["h252"] == pytest.approx(130.0)
    assert dsl["dsl"] == 3  # touched 3 sessions before T
    assert dsl["atr_pct"] > 4.0
    assert not tracker.strategy_matches(tracker.STRATEGY_CARD1, dsl, T_IDX)
    assert not tracker.strategy_matches(tracker.STRATEGY_GAP_CHASE, dsl, T_IDX)

    dist = tracker.compute_features(series["DISTFAIL"], T_IDX)
    assert dist["dist_pct"] == pytest.approx(100.0 / 3.0)
    assert not tracker.strategy_matches(tracker.STRATEGY_CARD1, dist, T_IDX)
    assert not tracker.strategy_matches(tracker.STRATEGY_GAP_CHASE, dist, T_IDX)


def test_detect_signals_pending_then_dedupes(mini_cache):
    series = tracker.load_cache(mini_cache)
    rows = tracker.detect_signals(series, date_at(T_IDX))
    keys = {(r["symbol"], r["strategy"]) for r in rows}
    assert keys == {
        ("HOT", tracker.STRATEGY_CARD1),
        ("HOT", tracker.STRATEGY_GAP_CHASE),
        ("GAPONLY", tracker.STRATEGY_GAP_CHASE),
    }
    for row in rows:
        assert row["status"] == tracker.STATUS_PENDING
        assert row["entry_date"] == ""
        assert row["next_open_ref"] == ""
        assert float(row["feat_atr_pct"]) > 0
    assert tracker.detect_signals(series, date_at(T_IDX), existing_rows=rows) == []


def test_open_status_and_censored_mark(tmp_path):
    cache = write_cache(tmp_path / "cache", {"HOT": hot_frame(tail=5, exit_close=150.0)})
    series = tracker.load_cache(cache)
    rows = tracker.detect_signals(series, date_at(T_IDX))
    assert len(rows) == 2
    for row in rows:
        assert row["status"] == tracker.STATUS_OPEN
        assert row["entry_date"] == date_at(T_IDX + 1)
        assert float(row["entry_open"]) == pytest.approx(146.0)  # next-bar open
        assert float(row["next_open_ref"]) == pytest.approx(146.0)
        assert row["sessions_held"] == "5"
        assert row["censored"] == "1"
        outcome = tracker.build_outcome_row(row)
        assert outcome["exit_reason"] == tracker.EXIT_CENSORED_MARK
        assert outcome["exit_date"] == date_at(T_IDX + 5)
        assert float(outcome["exit_price"]) == pytest.approx(150.0)
        gross, net = tracker.returns_pct(146.0, 150.0)
        assert float(outcome["gross_pct"]) == pytest.approx(gross)
        assert float(outcome["net_pct"]) == pytest.approx(net)


def test_eod_run_entry_fill_maturity_and_idempotency(tmp_path):
    cache_dir = write_cache(
        tmp_path / "cache", {"HOT": hot_frame(), "GAPONLY": gap_only_frame()}
    )
    signals = tmp_path / "features" / "paper_signals.csv"
    outcomes = tmp_path / "features" / "paper_outcomes.csv"

    stats = tracker.run_update(cache_dir, signals, outcomes)
    assert stats["signal_date"] == date_at(T_IDX)
    assert stats["new_signals"] == 3
    assert stats["new_by_strategy"] == {"card1": 1, "gap_chase": 2}
    phase1 = tracker.read_csv_rows(signals)
    assert len(phase1) == 3
    assert {r["status"] for r in phase1} == {tracker.STATUS_PENDING}

    # Cache advances 20 sessions for HOT; its next open fills the entry and
    # the 20th held session matures the trade at that close.
    write_cache(cache_dir, {"HOT": hot_frame(tail=20, hold_touch=True)})
    stats2 = tracker.run_update(cache_dir, signals, outcomes)
    assert stats2["signal_date"] == date_at(T_IDX + 20)
    assert stats2["new_signals"] == 0  # dedupe/overlap: nothing new at T+20
    assert stats2["total_signals"] == 3

    rows = {(r["symbol"], r["strategy"]): r for r in tracker.read_csv_rows(signals)}
    hot = rows[("HOT", "card1")]
    assert hot["status"] == tracker.STATUS_MATURED
    assert hot["entry_date"] == date_at(T_IDX + 1)
    assert float(hot["entry_open"]) == pytest.approx(146.0)
    assert hot["exit_date"] == date_at(T_IDX + 20)
    assert float(hot["exit_price"]) == pytest.approx(160.0)
    assert hot["sessions_held"] == "20"
    assert hot["touch_flag"] == "1"
    assert hot["touch_date"] == date_at(T_IDX + 2)
    assert hot["censored"] == "0"

    outcome_rows = {
        (r["symbol"], r["strategy"]): r for r in tracker.read_csv_rows(outcomes)
    }
    gross, net = tracker.returns_pct(146.0, 160.0)
    hot_out = outcome_rows[("HOT", "card1")]
    assert hot_out["exit_reason"] == tracker.EXIT_HOLD20
    assert float(hot_out["gross_pct"]) == pytest.approx(gross)
    assert float(hot_out["net_pct"]) == pytest.approx(net)
    assert outcome_rows[("GAPONLY", "gap_chase")]["status"] == tracker.STATUS_PENDING
    assert outcome_rows[("GAPONLY", "gap_chase")]["exit_price"] == ""

    signals_bytes = signals.read_bytes()
    outcomes_bytes = outcomes.read_bytes()
    stats3 = tracker.run_update(cache_dir, signals, outcomes)
    assert stats3["new_signals"] == 0
    assert signals.read_bytes() == signals_bytes  # byte-identical rerun
    assert outcomes.read_bytes() == outcomes_bytes


def test_summary_pf_math():
    def row(strategy, net_pct, status="MATURED_20D", censored="0"):
        return {"strategy": strategy, "net_pct": str(net_pct),
                "status": status, "censored": censored}

    rows = [
        row("card1", 10), row("card1", -5), row("card1", 5), row("card1", -2),
        row("card1", 999, status="OPEN", censored="1"),  # censored: excluded
        row("card1", "", status="PENDING_ENTRY", censored="1"),
        row("gap_chase", -4), row("gap_chase", -6),
    ]
    summary = tracker.summarize_outcomes(rows)
    card1 = summary["card1"]
    assert card1["n_closed"] == 4
    assert card1["n_open"] == 1
    assert card1["n_pending"] == 1
    assert card1["pf"] == pytest.approx(15.0 / 7.0)
    assert card1["expectancy_pct"] == pytest.approx(2.0)
    assert card1["win_pct"] == pytest.approx(50.0)
    gap = summary["gap_chase"]
    assert gap["n_closed"] == 2
    assert gap["pf"] == pytest.approx(0.0)
    assert gap["expectancy_pct"] == pytest.approx(-5.0)
    assert gap["win_pct"] == pytest.approx(0.0)
    assert "card1: n_closed=4 PF=2.143" in tracker.format_summary(summary)


def test_kill_criterion_status():
    kill = tracker.kill_criterion_status(
        {"n_closed": 200, "pf": 0.9, "expectancy_pct": 0.5}
    )
    assert kill.startswith("KILL")
    interim = tracker.kill_criterion_status(
        {"n_closed": 200, "pf": 1.2, "expectancy_pct": 0.5}
    )
    assert interim.startswith("INTERIM PASS")
    confirm = tracker.kill_criterion_status(
        {"n_closed": 400, "pf": 1.15, "expectancy_pct": 0.5}
    )
    assert confirm.startswith("CONFIRM-ELIGIBLE")
    not_confirmed = tracker.kill_criterion_status(
        {"n_closed": 400, "pf": 1.1, "expectancy_pct": 0.5}
    )
    assert not_confirmed.startswith("NOT CONFIRMED")
    accumulating = tracker.kill_criterion_status(
        {"n_closed": 3, "pf": 2.0, "expectancy_pct": 1.0}
    )
    assert accumulating.startswith("ACCUMULATING")


def test_cli_dry_run_summary_and_bad_cache(tmp_path, capsys, mini_cache):
    signals = tmp_path / "out" / "paper_signals.csv"
    outcomes = tmp_path / "out" / "paper_outcomes.csv"
    base = ["--cache-dir", str(mini_cache), "--signals-path", str(signals),
            "--outcomes-path", str(outcomes)]

    assert tracker.main([*base, "--dry-run"]) == 0
    out = capsys.readouterr().out
    assert "would_add=3" in out
    assert "would-signal" in out
    assert not signals.exists()
    assert not outcomes.exists()

    assert tracker.main(base) == 0
    assert signals.exists() and outcomes.exists()
    assert len(tracker.read_csv_rows(signals)) == 3

    assert tracker.main(["--summary", "--outcomes-path", str(outcomes)]) == 0
    out = capsys.readouterr().out
    assert "card1: n_closed=0" in out
    assert "ACCUMULATING" in out

    empty = tmp_path / "empty-cache"
    empty.mkdir()
    assert tracker.main(["--cache-dir", str(empty)]) == 2
