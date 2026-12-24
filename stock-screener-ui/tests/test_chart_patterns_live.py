"""Live pattern engine tests: tiers, ring aggregation, dispatch, polling.

Small synthetic frames only - no network/DB. Detection is faked with a
counting ``detect_fn``; the poller's ``fetch_i1`` and the seeder's fetch are
plain injected callables.
"""

from __future__ import annotations

import dataclasses
import inspect
import json
import logging
import os
import threading
import time
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import pytest
from concurrent.futures import Future
from concurrent.futures.process import BrokenProcessPool

import chart_patterns.config as cp_config
import chart_patterns.live as live_mod
from chart_patterns.live import (
    IST,
    SEED_BARS_BY_TF,
    TIER_TIMEFRAMES,
    LiveEngine,
    RingStore,
    _detect_jobs_batch,
    _sig_from_arrays,
    assign_tiers,
    grade_hit_outcome,
    live_status_snapshot,
    poll_i1_once,
    record_health,
    record_poll_stats,
    record_seed_stats,
    seed_from_fetch,
)

pytestmark = pytest.mark.unit

DAY = "2026-12-15"
NEXT_DAY = "2026-12-16"
IST_ZONE = ZoneInfo("Asia/Kolkata")


@pytest.fixture(autouse=True)
def _historical_frames_market_closed(monkeypatch):
    """Historical fixtures default closed; freshness tests opt in explicitly."""
    import trading.utils as trading_utils

    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: False)


def _ts(day: str, hm: str) -> pd.Timestamp:
    return pd.Timestamp(f"{day} {hm}", tz=IST_ZONE).tz_convert("UTC")


def _bar(day: str, hm: str, close: float, volume: float = 10.0, spread: float = 1.0) -> dict:
    return {
        "open": close - 0.5,
        "high": close + spread,
        "low": close - spread,
        "close": float(close),
        "volume": float(volume),
        "ts": _ts(day, hm),
    }


def _bars_from(day: str, start_hm: str, closes, volume: float = 10.0) -> list[dict]:
    """Consecutive 1m bars starting at ``start_hm`` (IST) with given closes."""
    start = pd.Timestamp(f"{day} {start_hm}", tz=IST_ZONE)
    out = []
    for i, close in enumerate(closes):
        ts = (start + timedelta(minutes=i)).tz_convert("UTC")
        out.append(
            {
                "open": float(close) - 0.5,
                "high": float(close) + 1.0,
                "low": float(close) - 1.0,
                "close": float(close),
                "volume": float(volume),
                "ts": ts,
            }
        )
    return out


def _seed_frame(start: str, periods: int, freq: str, base: float = 100.0) -> pd.DataFrame:
    idx = pd.date_range(start, periods=periods, freq=freq, tz="UTC")
    closes = [base + i for i in range(periods)]
    return pd.DataFrame(
        {
            "open": [c - 0.5 for c in closes],
            "high": [c + 1.0 for c in closes],
            "low": [c - 1.0 for c in closes],
            "close": closes,
            "volume": [10.0] * periods,
        },
        index=idx,
    )


@dataclasses.dataclass
class _FakeHit:
    pattern_id: str = "fake_pattern"
    confidence: float = 55.0


class _CountingDetect:
    def __init__(self, hits=None):
        self.calls: list[tuple[str, str, int]] = []
        self.hits = hits if hits is not None else lambda tf, sym: [_FakeHit()]

    def __call__(self, frame, tf, symbol):
        self.calls.append((tf, symbol, len(frame)))
        produced = self.hits(tf, symbol) if callable(self.hits) else self.hits
        return list(produced or [])


# ---------------------------------------------------------------------------
# assign_tiers / TIER_TIMEFRAMES
# ---------------------------------------------------------------------------


def test_tier_timeframes_contract():
    full = ("5m", "15m", "1h", "1D")
    assert TIER_TIMEFRAMES == {
        "T0": full,
        "T1": full,
        "T2": full,
        "T3": ("15m", "1h", "1D"),
        "T4": ("1h", "1D"),
    }


def test_assign_tiers_priority_dedupe_and_normalisation():
    tiers = assign_tiers(
        custom=["aaa", " BBB ", "aaa"],
        fo=["bbb", "CCC"],
        priority=["ccc", "DDD"],
        core=["ddd"],
        fallback=["EEE", "", "   ", None],
    )
    assert tiers == {
        "AAA": "T0",
        "BBB": "T0",  # custom beats fo
        "CCC": "T1",  # fo beats priority
        "DDD": "T2",  # priority beats core
        "EEE": "T4",
    }
    assert assign_tiers() == {}


# ---------------------------------------------------------------------------
# RingStore seeding / frame / helpers
# ---------------------------------------------------------------------------


def _pin_now(monkeypatch, when: datetime) -> None:
    monkeypatch.setattr(live_mod, "_now_ist", lambda: when)


def test_seed_keeps_last_300_rows_and_frame_is_sorted_utc(monkeypatch):
    # Pin "now" after every fixture timestamp so the forming-tail drop in
    # seed() can never eat a fixture row, whatever the wall clock says.
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    store = RingStore()
    df = _seed_frame("2026-12-14 03:45", periods=350, freq="5min")
    store.seed("aaa", "5m", df)

    frame = store.frame("AAA", "5m")
    assert len(frame) == 300
    assert list(frame.columns) == ["open", "high", "low", "close", "volume"]
    assert str(frame.index.tz) == "UTC"
    assert frame.index.is_monotonic_increasing
    assert frame.index[0] == df.index[50]
    assert frame.iloc[0]["close"] == 150.0
    assert store.has("AAA", "5m")
    assert store.has("AAA")
    assert not store.has("AAA", "15m")
    assert store.symbols() == ["AAA"]
    assert store.symbols("5m") == ["AAA"]
    assert store.symbols("1D") == []


def test_frame_empty_and_seed_none_are_safe():
    store = RingStore()
    empty = store.frame("ZZZ", "5m")
    assert empty.empty
    assert list(empty.columns) == ["open", "high", "low", "close", "volume"]
    store.seed("ZZZ", "5m", None)
    store.seed("ZZZ", "5m", _seed_frame("2026-12-14 03:45", periods=0, freq="5min"))
    assert not store.has("ZZZ", "5m")


def test_seed_unsupported_timeframe_raises():
    store = RingStore()
    with pytest.raises(ValueError):
        store.seed("AAA", "3m", _seed_frame("2026-12-14 03:45", periods=3, freq="3min"))


def test_seed_drops_forming_intraday_tail(monkeypatch):
    store = RingStore()
    # 10:00 and 10:05 IST (= 04:30/04:35 UTC); at 10:07 IST the 10:05 5m bin
    # (10:05-10:10) is still forming, so seed must discard it, not store it
    # as closed.
    df = _seed_frame("2026-12-15 04:30", periods=2, freq="5min")
    _pin_now(monkeypatch, datetime(2026, 12, 15, 10, 7, tzinfo=IST_ZONE))
    store.seed("AAA", "5m", df)

    frame = store.frame("AAA", "5m")
    assert len(frame) == 1
    assert frame.index[0] == _ts(DAY, "10:00")
    assert frame.iloc[0]["close"] == 100.0

    # Once the bin has ended (now past 10:10) the same tail bar is kept.
    _pin_now(monkeypatch, datetime(2026, 12, 15, 10, 12, tzinfo=IST_ZONE))
    store.seed("AAA", "5m", df)
    frame = store.frame("AAA", "5m")
    assert len(frame) == 2
    assert frame.index[-1] == _ts(DAY, "10:05")


def test_seed_keeps_1d_tail_and_historical_intraday_tail(monkeypatch):
    store = RingStore()
    _pin_now(monkeypatch, datetime(2026, 12, 15, 10, 7, tzinfo=IST_ZONE))

    # 1D is untouched by the forming drop: a frame ending yesterday
    # (IST sessions 12-13/12-14, stamped 18:30Z of the prior day) is kept whole.
    df_1d = _seed_frame("2026-12-11 18:30", periods=2, freq="D")
    store.seed("AAA", "1D", df_1d)
    assert len(store.frame("AAA", "1D")) == 2

    # A historical intraday tail (previous IST session) is never forming.
    df_hist = _seed_frame("2026-12-14 03:45", periods=3, freq="5min")
    store.seed("AAA", "5m", df_hist)
    assert len(store.frame("AAA", "5m")) == 3


# ---------------------------------------------------------------------------
# RingStore.append_1m aggregation
# ---------------------------------------------------------------------------


def test_append_1m_5m_and_15m_aggregation():
    store = RingStore()
    bars = _bars_from(DAY, "09:15", [100 + i for i in range(16)])

    closed_by_bar = [store.append_1m("AAA", bar) for bar in bars]

    # Boundary finalize: the bin's own last minute closes it (09:19 closes
    # the 09:15 5m bin, 09:29 closes 5m+15m) - no next-bin bar needed.
    assert closed_by_bar[4] == ["5m"]  # 09:19 is the 09:15 bin's last minute
    assert closed_by_bar[5] == []  # 09:20 opens the next 5m bin
    assert closed_by_bar[9] == ["5m"]  # 09:24 closes the 09:20 bin
    assert closed_by_bar[10] == []  # 09:25 opens the next bin
    assert closed_by_bar[14] == ["5m", "15m"]  # 09:29 closes both bins
    assert closed_by_bar[15] == []  # 09:30 opens fresh bins

    frame5 = store.frame("AAA", "5m")
    assert len(frame5) == 3
    first = frame5.iloc[0]
    assert frame5.index[0] == _ts(DAY, "09:15")
    assert first["open"] == 99.5  # first bar open (100 - 0.5)
    assert first["high"] == 105.0  # max high of closes 100..104
    assert first["low"] == 99.0
    assert first["close"] == 104.0  # last close of the bin (09:19 bar)
    assert first["volume"] == 50.0
    second = frame5.iloc[1]
    assert frame5.index[1] == _ts(DAY, "09:20")
    assert second["open"] == 104.5
    assert second["close"] == 109.0
    assert second["volume"] == 50.0

    frame15 = store.frame("AAA", "15m")
    assert len(frame15) == 1
    bar15 = frame15.iloc[0]
    assert frame15.index[0] == _ts(DAY, "09:15")
    assert bar15["open"] == 99.5
    assert bar15["high"] == 115.0  # closes 100..114
    assert bar15["low"] == 99.0
    assert bar15["close"] == 114.0
    assert bar15["volume"] == 150.0

    frame1m = store.frame("AAA", "1m")
    assert len(frame1m) == 16
    assert frame1m.iloc[-1]["close"] == 115.0


def test_append_1m_dedupes_old_and_duplicate_ts():
    store = RingStore()
    bars = _bars_from(DAY, "09:15", [100, 101, 102])
    for bar in bars:
        store.append_1m("AAA", bar)

    assert store.append_1m("AAA", bars[-1]) == []  # same ts
    assert store.append_1m("AAA", bars[0]) == []  # older ts
    assert len(store.frame("AAA", "1m")) == 3


def test_session_end_finalises_all_forming_bars():
    store = RingStore()
    # Full contiguous session 09:15..15:29 (375 bars): every bin complete.
    bars = _bars_from(DAY, "09:15", [100 + i for i in range(375)])
    closed = [store.append_1m("AAA", bar) for bar in bars]

    final = closed[-1]  # the 15:29 bar
    assert set(final) == {"5m", "15m", "1h", "1D"}

    frame1h = store.frame("AAA", "1h")
    assert len(frame1h) == 7  # 6 full hours + the 15:15 stub
    assert frame1h.index[-1] == _ts(DAY, "15:15")
    last1h = frame1h.iloc[-1]  # 15:15-15:30 stub stands as its own 1h bar
    assert last1h["open"] == 459.5
    assert last1h["high"] == 475.0
    assert last1h["low"] == 459.0
    assert last1h["close"] == 474.0
    assert last1h["volume"] == 150.0

    frame1d = store.frame("AAA", "1D")
    assert len(frame1d) == 1
    # Daily convention: IST midnight of the session (18:30Z prior day).
    assert frame1d.index[0] == pd.Timestamp("2026-12-14 18:30", tz="UTC")
    assert frame1d.iloc[0]["close"] == 474.0
    assert frame1d.iloc[0]["volume"] == 3750.0

    frame5 = store.frame("AAA", "5m")
    assert [str(t.tz_convert(IST_ZONE).strftime("%H:%M")) for t in frame5.index[-3:]] == [
        "15:15",
        "15:20",
        "15:25",
    ]


def test_next_session_first_bar_finalises_previous_session():
    # A complete contiguous session (375 bars) finalises at its 15:29 bar;
    # the next session's first bar then opens fresh forming bins.
    store = RingStore()
    closed: list[str] = []
    for bar in _bars_from(DAY, "09:15", [100 + i for i in range(375)]):
        closed = store.append_1m("AAA", bar)
    assert set(closed) == {"5m", "15m", "1h", "1D"}

    frame1d = store.frame("AAA", "1D")
    assert len(frame1d) == 1
    assert frame1d.iloc[0]["close"] == 474.0
    assert len(store.frame("AAA", "5m")) == 75
    assert len(store.frame("AAA", "15m")) == 25
    assert len(store.frame("AAA", "1h")) == 7  # 6 full hours + 15:15 stub

    assert store.append_1m("AAA", _bar(NEXT_DAY, "09:15", 120.0)) == []
    assert len(store.frame("AAA", "1m")) == 376


def test_incomplete_previous_session_dropped_on_next_session_bar():
    # A partial day (2 bars) never completes its bins: the next session's
    # first bar drops them instead of finalizing sparse aggregates.
    store = RingStore()
    for bar in _bars_from(DAY, "09:15", [100, 101]):
        store.append_1m("AAA", bar)

    closed = store.append_1m("AAA", _bar(NEXT_DAY, "09:15", 120.0))
    assert closed == []
    assert store.frame("AAA", "5m").empty
    assert store.frame("AAA", "1D").empty
    assert store.incomplete_dropped["5m"] == 1
    assert store.incomplete_dropped["1D"] == 1
    # Present bars are still kept in the 1m ring.
    assert len(store.frame("AAA", "1m")) == 3


def test_append_log_writes_jsonl_and_swallows_io_errors(tmp_path):
    store = RingStore(log_dir=tmp_path)
    for bar in _bars_from(DAY, "09:15", [100, 101]):
        store.append_1m("AAA", bar)

    log_file = tmp_path / f"bars-{DAY.replace('-', '')}.jsonl"
    lines = log_file.read_text(encoding="utf-8").strip().splitlines()
    assert len(lines) == 2
    first = json.loads(lines[0])
    assert first["symbol"] == "AAA"
    assert first["close"] == 100.0
    assert first["ts"] == _ts(DAY, "09:15").isoformat()

    # log_dir pointing at a regular file: IO error swallowed, ring still fed.
    blocker = tmp_path / "not-a-dir"
    blocker.write_text("x", encoding="utf-8")
    bad_store = RingStore(log_dir=blocker)
    assert bad_store.append_1m("AAA", _bar(DAY, "09:15", 100.0)) == []
    assert len(bad_store.frame("AAA", "1m")) == 1


def test_append_1m_5m_bin_closes_on_fifth_minute_without_sixth_bar():
    store = RingStore()
    bars = _bars_from(DAY, "09:15", [100, 101, 102, 103, 104])
    closed = [store.append_1m("AAA", bar) for bar in bars]
    assert closed[:4] == [[], [], [], []]
    assert closed[4] == ["5m"]  # 09:19 append itself closes the bin
    frame5 = store.frame("AAA", "5m")
    assert len(frame5) == 1
    assert frame5.index[0] == _ts(DAY, "09:15")
    assert frame5.iloc[0]["close"] == 104.0
    # 1D is NOT boundary-finalized (session-end rule only).
    assert store.frame("AAA", "1D").empty
    assert store.incomplete_dropped["1D"] == 0
    # No double-finalize on the next bin's first bar.
    assert store.append_1m("AAA", _bar(DAY, "09:20", 105.0)) == []
    assert len(store.frame("AAA", "5m")) == 1
    assert store.incomplete_dropped["5m"] == 0


def test_append_1m_15m_and_1h_bins_close_on_boundary_bar():
    store = RingStore()
    closed = [store.append_1m("AAA", bar) for bar in _bars_from(DAY, "09:15", [100 + i for i in range(15)])]
    assert closed[-1] == ["5m", "15m"]  # 09:29 closes 09:25 5m + the 15m bin
    assert len(store.frame("AAA", "15m")) == 1

    store1h = RingStore()
    closed1h = [store1h.append_1m("AAA", bar) for bar in _bars_from(DAY, "09:15", [100 + i for i in range(60)])]
    assert closed1h[-1] == ["5m", "15m", "1h"]  # 10:14 closes 09:15 1h bin
    frame1h = store1h.frame("AAA", "1h")
    assert len(frame1h) == 1
    assert frame1h.index[0] == _ts(DAY, "09:15")
    assert frame1h.iloc[0]["close"] == 159.0


def test_append_1m_incomplete_boundary_bin_dropped_once():
    # Gap inside the bin (09:18 missing): judged at the 09:19 boundary bar.
    store = RingStore()
    for bar in _bars_from(DAY, "09:15", [100, 101, 102]):
        assert store.append_1m("AAA", bar) == []
    assert store.append_1m("AAA", _bar(DAY, "09:19", 104.0)) == []
    assert store.incomplete_dropped["5m"] == 1
    assert store.frame("AAA", "5m").empty
    # The next bar opens a new bin - the dropped bin is not counted again.
    assert store.append_1m("AAA", _bar(DAY, "09:20", 105.0)) == []
    assert store.incomplete_dropped["5m"] == 1

    # Late first bar (bin starts 09:16, expected 09:15): also dropped at boundary.
    late = RingStore()
    for bar in _bars_from(DAY, "09:16", [101, 102, 103, 104]):
        late.append_1m("AAA", bar)
    assert late.incomplete_dropped["5m"] == 1
    assert late.frame("AAA", "5m").empty
    assert len(late.frame("AAA", "1m")) == 4  # present bars still kept


def test_poll_i1_once_detects_same_cycle_as_bin_end_prev():
    detect = _CountingDetect()
    _store, engine = _seeded_engine(assign_tiers(custom=["AAA"]), detect)
    seen: dict = {}
    clock = {"now": _ts(DAY, "09:16")}
    state = {"prev": None}

    def fetch(symbols):
        return {"AAA": {"live": None, "prev": state["prev"]}}

    stats = None
    for i, hm in enumerate(("09:15", "09:16", "09:17", "09:18")):
        state["prev"] = _bar(DAY, hm, 100.0 + i)
        clock["now"] = _ts(DAY, hm) + timedelta(minutes=1)
        stats = poll_i1_once(engine, ["AAA"], fetch, seen, now_fn=lambda: clock["now"])
        assert stats["detections"] == 0
    assert detect.calls == []

    # The 09:19 prev poll itself detects - no 09:20 prev needed.
    state["prev"] = _bar(DAY, "09:19", 104.0)
    clock["now"] = _ts(DAY, "09:20")
    stats = poll_i1_once(engine, ["AAA"], fetch, seen, now_fn=lambda: clock["now"])
    assert stats["appended"] == 1
    assert stats["detections"] == 1
    assert detect.calls == [("5m", "AAA", 60)]


# ---------------------------------------------------------------------------
# LiveEngine dispatch
# ---------------------------------------------------------------------------


def _seeded_engine(tiers, detect, sink=None, seeded_bars=59):
    store = RingStore()
    store.seed("AAA", "5m", _seed_frame("2026-12-14 03:45", seeded_bars, "5min"))
    store.seed("AAA", "15m", _seed_frame("2026-12-14 03:45", seeded_bars, "15min"))
    store.seed("AAA", "1h", _seed_frame("2026-12-14 03:45", seeded_bars, "1h"))
    store.seed("AAA", "1D", _seed_frame("2026-10-17 18:30", seeded_bars, "D"))
    store.seed("BBB", "5m", _seed_frame("2026-12-14 03:45", seeded_bars, "5min"))
    store.seed("BBB", "1h", _seed_frame("2026-12-14 03:45", seeded_bars, "1h"))
    store.seed("CCC", "5m", _seed_frame("2026-12-14 03:45", 10, "5min"))
    engine = LiveEngine(store, tiers, detect_fn=detect, hit_sink=sink)
    return store, engine


def _feed(engine, symbol, bars):
    result = {}
    for bar in bars:
        ohlc = {k: bar[k] for k in ("open", "high", "low", "close", "volume")}
        result = engine.on_closed_1m(symbol, bar["ts"], ohlc)
    return result


def test_live_engine_detects_closed_tfs_and_enriches_hits():
    detect = _CountingDetect()
    sink_calls = []
    tiers = assign_tiers(custom=["AAA"], fallback=["BBB"])
    _, engine = _seeded_engine(
        tiers, detect, sink=lambda hits, sym, tf: sink_calls.append((list(hits), sym, tf))
    )

    # Nothing closes before the bin's last minute (09:19 for the 09:15 bin).
    result = _feed(engine, "AAA", _bars_from(DAY, "09:15", [100 + i for i in range(4)]))
    assert result == {}
    assert detect.calls == []

    # The 09:19 bar itself closes the 5m bin (boundary finalize).
    result = _feed(engine, "AAA", [_bar(DAY, "09:19", 104.0)])
    assert detect.calls == [("5m", "AAA", 60)]
    assert set(result) == {"5m"}
    hits = result["5m"]
    assert len(hits) == 1
    assert hits[0]["symbol"] == "AAA"
    assert hits[0]["timeframe"] == "5m"
    assert hits[0]["pattern_id"] == "fake_pattern"  # dataclass asdict conversion
    assert sink_calls == [(hits, "AAA", "5m")]

    # 09:29 closes the 09:25 5m bin and the first 15m bin; 15m reaches min_bars.
    result = _feed(
        engine, "AAA", _bars_from(DAY, "09:20", [105 + i for i in range(10)])
    )
    assert ("5m", "AAA", 61) in detect.calls
    assert ("15m", "AAA", 60) in detect.calls
    assert set(result) == {"5m", "15m"}


def test_live_engine_tier_gating_and_unknown_symbol():
    detect = _CountingDetect()
    tiers = assign_tiers(custom=["AAA"], fallback=["BBB"])
    store, engine = _seeded_engine(tiers, detect)

    # BBB is T4 (1h/1D only): a 5m close runs no detection.
    result = _feed(
        engine, "BBB", _bars_from(DAY, "09:15", [100 + i for i in range(6)])
    )
    assert result == {}
    assert [c for c in detect.calls if c[1] == "BBB"] == []
    assert len(store.frame("BBB", "5m")) == 60  # bar still closed into the ring

    # Unknown symbol: 1m ring updates, no detection.
    result = _feed(
        engine, "DDD", _bars_from(DAY, "09:15", [100 + i for i in range(6)])
    )
    assert result == {}
    assert len(store.frame("DDD", "1m")) == 6
    assert [c for c in detect.calls if c[1] == "DDD"] == []


def test_live_engine_min_bars_skip():
    detect = _CountingDetect()
    tiers = assign_tiers(custom=["AAA", "CCC"])
    _, engine = _seeded_engine(tiers, detect)

    result = _feed(
        engine, "CCC", _bars_from(DAY, "09:15", [100 + i for i in range(6)])
    )
    assert result == {}
    assert detect.calls == []  # 10 seeded + 1 closed < 60 min_bars


def test_live_engine_unchanged_signature_skip():
    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")

    class _StubStore:
        def append_1m(self, symbol, bar):
            return ["5m"]

        def frame(self, symbol, tf):
            return frame

    detect = _CountingDetect()
    engine = LiveEngine(
        _StubStore(), assign_tiers(custom=["AAA"]), detect_fn=detect
    )
    ohlc = {"open": 1.0, "high": 1.0, "low": 1.0, "close": 1.0, "volume": 1.0}
    first = engine.on_closed_1m("AAA", _ts(DAY, "09:20"), ohlc)
    second = engine.on_closed_1m("AAA", _ts(DAY, "09:25"), ohlc)
    assert set(first) == {"5m"}
    assert second == {}
    assert len(detect.calls) == 1


class _MutableFrameStore:
    """Stub store whose served frame a test can swap between detections."""

    def __init__(self, frame):
        self.current = frame

    def append_1m(self, symbol, bar):
        return ["5m"]

    def frame(self, symbol, tf):
        return self.current


def _sig_engine(frame, detect, **kwargs):
    store = _MutableFrameStore(frame)
    engine = LiveEngine(
        store, assign_tiers(custom=["AAA"]), detect_fn=detect, **kwargs
    )
    return engine, store


_SIG_OHLC = {"open": 1.0, "high": 1.0, "low": 1.0, "close": 1.0, "volume": 1.0}


def _detect_once_then_revise(mutate):
    """Detect a 60-bar frame, prove an identical re-serve is skipped, then
    apply ``mutate`` (same len/last ts/last close) and return the third call."""
    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    detect = _CountingDetect()
    engine, store = _sig_engine(frame, detect)

    first = engine.on_closed_1m("AAA", _ts(DAY, "09:20"), _SIG_OHLC)
    assert set(first) == {"5m"}
    assert len(detect.calls) == 1

    # Identical frame served again: signature unchanged -> skipped.
    assert engine.on_closed_1m("AAA", _ts(DAY, "09:21"), _SIG_OHLC) == {}
    assert len(detect.calls) == 1

    revised = store.current.copy()
    mutate(revised)
    store.current = revised
    third = engine.on_closed_1m("AAA", _ts(DAY, "09:22"), _SIG_OHLC)
    return third, detect


def test_live_engine_redetects_on_interior_revision():
    # Mirrors scan's interior-digest regression: same tail (len, last ts,
    # last close), different interior close/high -> must re-detect.
    def mutate(frame):
        frame.iloc[10, frame.columns.get_loc("close")] = 999.0
        frame.iloc[10, frame.columns.get_loc("high")] = 1001.0

    third, detect = _detect_once_then_revise(mutate)
    assert set(third) == {"5m"}
    assert len(detect.calls) == 2


def test_live_engine_redetects_on_last_bar_high_only_change():
    def mutate(frame):
        col = frame.columns.get_loc("high")
        frame.iloc[-1, col] = float(frame.iloc[-1, col]) + 5.0

    third, detect = _detect_once_then_revise(mutate)
    assert set(third) == {"5m"}
    assert len(detect.calls) == 2


def test_live_engine_signature_fn_override_is_used():
    from chart_patterns.scan import _source_sig

    seen: list[str] = []

    def sig_fn(frame, tf):
        seen.append(tf)
        return _source_sig(frame, tf)

    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    detect = _CountingDetect()
    engine, _store = _sig_engine(frame, detect, signature_fn=sig_fn)

    first = engine.on_closed_1m("AAA", _ts(DAY, "09:20"), _SIG_OHLC)
    second = engine.on_closed_1m("AAA", _ts(DAY, "09:21"), _SIG_OHLC)
    assert set(first) == {"5m"}
    assert second == {}
    assert seen == ["5m", "5m"]
    assert len(detect.calls) == 1


def test_live_engine_signature_fn_none_never_skips():
    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    detect = _CountingDetect()
    engine, _store = _sig_engine(
        frame, detect, signature_fn=lambda frame, tf: None
    )

    first = engine.on_closed_1m("AAA", _ts(DAY, "09:20"), _SIG_OHLC)
    second = engine.on_closed_1m("AAA", _ts(DAY, "09:21"), _SIG_OHLC)
    assert set(first) == {"5m"}
    assert set(second) == {"5m"}
    assert len(detect.calls) == 2


def test_live_engine_signature_fn_failure_falls_back_to_tail():
    def boom(frame, tf):
        raise RuntimeError("sig down")

    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    detect = _CountingDetect()
    engine, _store = _sig_engine(frame, detect, signature_fn=boom)

    first = engine.on_closed_1m("AAA", _ts(DAY, "09:20"), _SIG_OHLC)
    second = engine.on_closed_1m("AAA", _ts(DAY, "09:21"), _SIG_OHLC)
    assert set(first) == {"5m"}
    # Tail fallback still fingerprints the identical frame -> skipped, no raise.
    assert second == {}
    assert len(detect.calls) == 1


def test_live_engine_hit_sink_failure_is_swallowed():
    detect = _CountingDetect()
    tiers = assign_tiers(custom=["AAA"])

    def bad_sink(hits, sym, tf):
        raise RuntimeError("sink down")

    _, engine = _seeded_engine(tiers, detect, sink=bad_sink)
    result = _feed(
        engine, "AAA", _bars_from(DAY, "09:15", [100 + i for i in range(5)])
    )
    assert set(result) == {"5m"}
    assert len(result["5m"]) == 1


def test_live_engine_dict_hits_enriched_and_preserved():
    detect = _CountingDetect(
        hits=lambda tf, sym: [{"pattern_id": "dict_hit", "symbol": "AAA"}]
    )
    tiers = assign_tiers(custom=["AAA"])
    _, engine = _seeded_engine(tiers, detect)
    result = _feed(
        engine, "AAA", _bars_from(DAY, "09:15", [100 + i for i in range(5)])
    )
    hit = result["5m"][0]
    assert hit["pattern_id"] == "dict_hit"
    assert hit["symbol"] == "AAA"  # preserved
    assert hit["timeframe"] == "5m"  # filled in


# ---------------------------------------------------------------------------
# poll_i1_once
# ---------------------------------------------------------------------------


def test_poll_i1_once_advance_duplicate_gap_and_counts():
    detect = _CountingDetect()
    tiers = assign_tiers(custom=["AAA"])
    store, engine = _seeded_engine(tiers, detect)
    seen: dict = {}
    clock = {"now": _ts(DAY, "09:16")}

    state = {"prev": _bar(DAY, "09:15", 100.0)}

    def fetch(symbols):
        return {
            "AAA": {"live": None, "prev": state["prev"]},
            "BBB": {"live": None, "prev": None},
        }

    def poll():
        return poll_i1_once(
            engine, ["AAA", "BBB"], fetch, seen, now_fn=lambda: clock["now"]
        )

    stats = poll()
    assert stats == {
        "polled": 2,
        "appended": 1,
        "gaps": 0,
        "detections": 0,
        "errors": 0,
        "stale": 0,
        "executor_fallback_batches": 0,
        "stopped": False,
    }
    assert seen["AAA"] == _ts(DAY, "09:15")

    # Duplicate prev ts: skipped, duck-typed fetch consumed again.
    stats = poll()
    assert stats["appended"] == 0
    assert stats["detections"] == 0

    # Contiguous minutes 09:16..09:18 append without closing anything...
    for prev_hm, now_hm in (
        ("09:16", "09:17"),
        ("09:17", "09:18"),
        ("09:18", "09:19"),
    ):
        state["prev"] = _bar(DAY, prev_hm, 104.0)
        clock["now"] = _ts(DAY, now_hm)
        stats = poll()
        assert stats["appended"] == 1
        assert stats["detections"] == 0
        assert stats["stale"] == 0

    # ...and the 09:19 prev (bin's last minute) closes the complete 5m bin
    # in the same poll cycle (59 seeded + 1 = 60) - no 09:20 bar needed.
    state["prev"] = _bar(DAY, "09:19", 104.0)
    clock["now"] = _ts(DAY, "09:20")
    stats = poll()
    assert stats["appended"] == 1
    assert stats["gaps"] == 0
    assert stats["detections"] == 1

    # The 09:20 prev merely opens the next bin.
    state["prev"] = _bar(DAY, "09:20", 105.0)
    clock["now"] = _ts(DAY, "09:21")
    stats = poll()
    assert stats["appended"] == 1
    assert stats["gaps"] == 0
    assert stats["detections"] == 0

    # Jump of 3 minutes: one gap, bar still appended (into an incomplete bin).
    state["prev"] = _bar(DAY, "09:23", 108.0)
    clock["now"] = _ts(DAY, "09:24")
    stats = poll()
    assert stats["appended"] == 1
    assert stats["gaps"] == 1
    assert stats["detections"] == 0
    assert seen["AAA"] == _ts(DAY, "09:23")
    assert len(store.frame("AAA", "1m")) == 7


def test_poll_i1_once_fetch_exception_returns_error_stats():
    detect = _CountingDetect()
    _, engine = _seeded_engine(assign_tiers(custom=["AAA"]), detect)

    def boom(symbols):
        raise RuntimeError("feed down")

    stats = poll_i1_once(engine, ["AAA", "BBB"], boom, {})
    assert stats == {
        "polled": 2,
        "appended": 0,
        "gaps": 0,
        "detections": 0,
        "errors": 1,
        "stale": 0,
        "executor_fallback_batches": 0,
        "stopped": False,
    }


def test_poll_i1_once_skips_stale_yesterday_prev_after_restart():
    detect = _CountingDetect()
    _, engine = _seeded_engine(assign_tiers(custom=["AAA"]), detect)
    seen: dict = {}
    clock = {"now": _ts(DAY, "09:16")}
    state = {"prev": _bar("2026-12-14", "15:29", 100.0)}

    def fetch(symbols):
        return {"AAA": {"live": None, "prev": state["prev"]}}

    stats = poll_i1_once(
        engine, ["AAA"], fetch, seen, now_fn=lambda: clock["now"]
    )
    assert stats["stale"] == 1
    assert stats["appended"] == 0
    assert stats["detections"] == 0
    assert seen == {}  # watermark NOT advanced by the stale bar

    # The next fresh prev appends cleanly from the untouched watermark.
    state["prev"] = _bar(DAY, "09:15", 100.0)
    stats = poll_i1_once(
        engine, ["AAA"], fetch, seen, now_fn=lambda: clock["now"]
    )
    assert stats["appended"] == 1
    assert stats["stale"] == 0
    assert seen["AAA"] == _ts(DAY, "09:15")


def test_poll_i1_once_skips_future_prev():
    detect = _CountingDetect()
    _, engine = _seeded_engine(assign_tiers(custom=["AAA"]), detect)
    seen: dict = {}
    clock = {"now": _ts(DAY, "09:16")}
    state = {"prev": _bar(DAY, "09:20", 105.0)}  # > now + 2min (09:18)

    def fetch(symbols):
        return {"AAA": {"live": None, "prev": state["prev"]}}

    stats = poll_i1_once(
        engine, ["AAA"], fetch, seen, now_fn=lambda: clock["now"]
    )
    assert stats["stale"] == 1
    assert stats["appended"] == 0
    assert seen == {}

    state["prev"] = _bar(DAY, "09:15", 100.0)
    stats = poll_i1_once(
        engine, ["AAA"], fetch, seen, now_fn=lambda: clock["now"]
    )
    assert stats["appended"] == 1
    assert seen["AAA"] == _ts(DAY, "09:15")


def test_live_engine_gap_inside_bin_drops_bar_then_next_complete_detects():
    detect = _CountingDetect()
    tiers = assign_tiers(custom=["AAA"])
    store, engine = _seeded_engine(tiers, detect)

    # 3-minute gap inside the first 5m bin (09:18/09:19 missing): the 09:20
    # roll drops the incomplete bin - no detection, ring unchanged.
    result = _feed(
        engine,
        "AAA",
        _bars_from(DAY, "09:15", [100, 101, 102]) + [_bar(DAY, "09:20", 105.0)],
    )
    assert result == {}
    assert detect.calls == []
    assert store.incomplete_dropped["5m"] == 1
    assert len(store.frame("AAA", "5m")) == 59

    # The next bin (09:20-09:24) is complete and detects at its last minute.
    result = _feed(
        engine,
        "AAA",
        _bars_from(DAY, "09:21", [106, 107, 108, 109]),
    )
    assert set(result) == {"5m"}
    assert detect.calls == [("5m", "AAA", 60)]
    assert store.incomplete_dropped["5m"] == 1


# ---------------------------------------------------------------------------
# seed_from_fetch
# ---------------------------------------------------------------------------


def test_seed_from_fetch_seeds_and_never_raises_per_tf(monkeypatch):
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    store = RingStore()
    calls = []
    frame5 = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")

    def fake_fetch(symbol, tf, lookback_bars=None):
        calls.append((symbol, tf, lookback_bars))
        if tf == "5m":
            return frame5
        if tf == "15m":
            raise RuntimeError("no 15m")
        return None

    ok = seed_from_fetch(store, "AAA", ["5m", "15m", "1h"], fake_fetch, bars=123)
    assert ok is True
    assert calls == [
        ("AAA", "5m", 123),
        ("AAA", "15m", 123),
        ("AAA", "1h", 123),
    ]
    assert store.has("AAA", "5m")
    assert not store.has("AAA", "15m")
    assert not store.has("AAA", "1h")

    assert seed_from_fetch(store, "AAA", ["15m"], fake_fetch) is False


_TF_FREQS = {"5m": "5min", "15m": "15min", "1h": "h", "1D": "D"}


def _tf_frame(tf: str, periods: int) -> pd.DataFrame:
    start = "2026-10-17 18:30" if tf == "1D" else "2026-12-14 03:45"
    return _seed_frame(start, periods=periods, freq=_TF_FREQS[tf])


def test_seed_from_fetch_skips_below_min_bars(monkeypatch, caplog):
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    store = RingStore()

    def fake_fetch(symbol, tf, lookback_bars=None):
        return _tf_frame(tf, 59)

    with caplog.at_level(logging.ERROR, logger="chart_patterns.live"):
        ok = seed_from_fetch(store, "AAA", ["5m"], fake_fetch)
    assert ok is False
    assert not store.has("AAA")
    assert any("below min_bars" in r.getMessage() for r in caplog.records)


def test_seed_from_fetch_mixed_lengths_seeds_only_valid_tfs(monkeypatch, caplog):
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    store = RingStore()

    def fake_fetch(symbol, tf, lookback_bars=None):
        return _tf_frame(tf, 59 if tf == "5m" else 60)

    with caplog.at_level(logging.WARNING, logger="chart_patterns.live"):
        ok = seed_from_fetch(store, "AAA", ["5m", "15m"], fake_fetch)
    assert ok is True
    assert not store.has("AAA", "5m")  # 59 < min_bars: not seeded
    assert store.has("AAA", "15m")  # exactly min_bars: seeded (short warning)
    assert any(
        "seeded short frame" in r.getMessage() for r in caplog.records
    )


def test_seed_from_fetch_per_tf_default_bars(monkeypatch):
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    assert SEED_BARS_BY_TF == {"5m": 375, "15m": 360, "1h": 360, "1D": 300}

    store = RingStore()
    calls = []

    def fake_fetch(symbol, tf, lookback_bars=None):
        calls.append((tf, lookback_bars))
        return _tf_frame(tf, 60)

    ok = seed_from_fetch(store, "AAA", ["5m", "15m", "1h", "1D"], fake_fetch)
    assert ok is True
    assert calls == [
        ("5m", 375),
        ("15m", 360),
        ("1h", 360),
        ("1D", 300),
    ]
    assert all(store.has("AAA", tf) for tf in ("5m", "15m", "1h", "1D"))


# --- seed_from_fetch cache-first -------------------------------------------


@pytest.fixture
def seed_cache(monkeypatch, tmp_path):
    """Isolated candle disk cache + pinned clocks for cache-first seed tests."""
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    candles_mod = live_mod._candle_cache_module()
    monkeypatch.setattr(candles_mod, "CACHE_DIR", tmp_path / "candles")
    monkeypatch.setattr(
        candles_mod,
        "_now_ist",
        lambda: datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE),
    )
    import trading.utils as trading_utils

    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: False)
    return tmp_path / "candles"


def _write_seed_cache(symbol, tf, df, variant=None, meta=True):
    """Write one candle cache entry (with/without the .meta sidecar)."""
    candles_mod = live_mod._candle_cache_module()
    path = candles_mod._cache_path(tf, symbol, variant=variant)
    if meta:
        candles_mod._write_cached(path, df, is_today=True)
    else:
        candles_mod.atomic_write_pickle(path, df)
    assert path.exists(), path
    return path


def test_seed_from_fetch_serves_cache_hit_without_upstream(monkeypatch, seed_cache):
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    store = RingStore()
    _write_seed_cache("AAA", "5m", _tf_frame("5m", 60))

    def fetch(*_a, **_k):
        raise AssertionError("upstream fetch must not run on a cache hit")

    assert seed_from_fetch(store, "AAA", ["5m"], fetch) is True
    assert store.has("AAA", "5m")
    assert len(store.frame("AAA", "5m")) == 60


def test_seed_from_fetch_cache_miss_fetches_once_and_stores(monkeypatch, seed_cache):
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    store = RingStore()
    calls = []

    def fetch(symbol, tf, lookback_bars=None):
        calls.append((symbol, tf, lookback_bars))
        return _tf_frame(tf, 60)

    assert seed_from_fetch(store, "AAA", ["5m"], fetch) is True
    assert calls == [("AAA", "5m", 375)]  # exactly one upstream fetch
    assert store.has("AAA", "5m")


def test_seed_from_fetch_half_cached_halves_upstream_fetches(monkeypatch, seed_cache):
    symbols = ["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"]
    tfs = ("5m", "15m")
    calls = []

    def fetch(symbol, tf, lookback_bars=None):
        calls.append((symbol, tf))
        return _tf_frame(tf, 60)

    # Before: nothing cached - every symbol/TF is one upstream fetch.
    store = RingStore()
    for sym in symbols:
        assert seed_from_fetch(store, sym, tfs, fetch) is True
    assert len(calls) == len(symbols) * len(tfs) == 12

    # Half the symbol/TF units are now on disk.
    cached = symbols[:3]
    for sym in cached:
        for tf in tfs:
            _write_seed_cache(sym, tf, _tf_frame(tf, 60))

    # After: cached units never reach upstream; the rest fetch once each.
    calls.clear()
    store = RingStore()
    for sym in symbols:
        assert seed_from_fetch(store, sym, tfs, fetch) is True
    assert [c for c in calls if c[0] in cached] == []
    assert len(calls) == (len(symbols) - len(cached)) * len(tfs) == 6
    assert all(store.has(sym, tf) for sym in symbols for tf in tfs)


def test_seed_from_fetch_ignores_short_cached_frame(monkeypatch, seed_cache):
    """A below-min_bars cache entry is a miss: never seeded (poison rule)."""
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    store = RingStore()
    _write_seed_cache("AAA", "5m", _tf_frame("5m", 59))
    calls = []

    def fetch(symbol, tf, lookback_bars=None):
        calls.append(tf)
        return _tf_frame(tf, 60)

    assert seed_from_fetch(store, "AAA", ["5m"], fetch) is True
    assert calls == ["5m"]  # short cache did not count as a hit
    assert len(store.frame("AAA", "5m")) == 60


def test_seed_from_fetch_prefers_widest_cached_variant(monkeypatch, seed_cache):
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    store = RingStore()
    _write_seed_cache("AAA", "5m", _tf_frame("5m", 10))  # default, too short
    _write_seed_cache("AAA", "5m", _tf_frame("5m", 300), variant="lb250")

    def fetch(*_a, **_k):
        raise AssertionError("the lb250 entry covers the seed; no upstream")

    assert seed_from_fetch(store, "AAA", ["5m"], fetch) is True
    assert len(store.frame("AAA", "5m")) == 300


def test_seed_from_fetch_rejects_stale_entry_and_fetches_current(
    monkeypatch, seed_cache, caplog
):
    """During market hours an expired yesterday frame is not a live seed."""
    _pin_now(monkeypatch, datetime(2026, 12, 16, 15, 0, tzinfo=IST_ZONE))
    import trading.utils as trading_utils

    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: True)
    store = RingStore()
    _write_seed_cache("AAA", "5m", _tf_frame("5m", 60), meta=False)
    calls = []

    def fetch(symbol, tf, lookback_bars=None):
        calls.append((symbol, tf, lookback_bars))
        return _seed_frame("2026-12-16 03:45", periods=60, freq="5min")

    with caplog.at_level(logging.WARNING, logger="chart_patterns.live"):
        assert seed_from_fetch(store, "AAA", ["5m"], fetch) is True
    assert calls == [("AAA", "5m", 375)]
    assert store.has("AAA", "5m")
    assert store.frame("AAA", "5m").index[-1].tz_convert(IST).date().isoformat() == (
        "2026-12-16"
    )
    assert any("non-current" in r.getMessage() for r in caplog.records)


def test_market_hours_daily_cache_seeds_previous_completed_session(
    monkeypatch, seed_cache
):
    """The real disk-cache path accepts the last completed session's 1D bars."""
    now = datetime(2026, 12, 24, 14, 23, tzinfo=IST_ZONE)
    _pin_now(monkeypatch, now)
    candles_mod = live_mod._candle_cache_module()
    monkeypatch.setattr(candles_mod, "_now_ist", lambda: now)
    import trading.utils as trading_utils

    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: True)
    daily = _seed_frame("2026-10-24 18:30", periods=60, freq="D")
    assert daily.index[-1] == pd.Timestamp("2026-12-22 18:30", tz="UTC")
    _write_seed_cache("RELIANCE", "1D", daily, meta=False)
    store = RingStore()

    def fetch(*_args, **_kwargs):
        raise AssertionError("the previous-session daily cache must be usable")

    assert seed_from_fetch(
        store, "RELIANCE", ["1D"], fetch, cache_only=True
    ) is True
    assert store.has("RELIANCE", "1D")
    assert store.frame("RELIANCE", "1D").index[-1] == daily.index[-1]


def test_seed_from_fetch_ignores_dated_cache_entries(monkeypatch, seed_cache):
    """An as-of dated entry is historical, never today's seed frame."""
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    candles_mod = live_mod._candle_cache_module()
    candles_mod.atomic_write_pickle(
        candles_mod._cache_path("5m", "AAA", "2026-12-15"), _tf_frame("5m", 60)
    )
    store = RingStore()
    calls = []

    def fetch(symbol, tf, lookback_bars=None):
        calls.append((symbol, tf, lookback_bars))
        return _tf_frame(tf, 60)

    assert seed_from_fetch(store, "AAA", ["5m"], fetch) is True
    assert calls == [("AAA", "5m", 375)]


def test_prune_keeps_stale_entry_but_market_hours_seed_rejects_it(
    monkeypatch, seed_cache
):
    """Retention keeps the old file, but it cannot seed a current live ring."""
    _pin_now(monkeypatch, datetime(2026, 12, 16, 15, 0, tzinfo=IST_ZONE))
    import trading.utils as trading_utils

    monkeypatch.setattr(trading_utils, "is_market_open", lambda *a, **k: True)
    candles_mod = live_mod._candle_cache_module()
    path = _write_seed_cache("AAA", "5m", _tf_frame("5m", 60), meta=False)
    old_mtime = time.time() - 86400  # stale for seeding, well inside retention
    os.utime(path, (old_mtime, old_mtime))
    monkeypatch.setattr(candles_mod, "CACHE_MAX_AGE_DAYS", 14.0)
    monkeypatch.setattr(candles_mod, "CACHE_MAX_BYTES", 0)
    monkeypatch.setattr(candles_mod, "_last_prune_monotonic", 0.0)
    monkeypatch.setattr(candles_mod, "CACHE_PRUNE_INTERVAL_SECONDS", 0.0)

    candles_mod.prune_cache(force=True)
    assert path.exists()
    calls = []

    def fetch(symbol, tf, lookback_bars=None):
        calls.append((symbol, tf))
        return _seed_frame("2026-12-16 03:45", periods=60, freq="5min")

    store = RingStore()
    assert seed_from_fetch(store, "AAA", ["5m"], fetch) is True
    assert calls == [("AAA", "5m")]
    assert store.has("AAA", "5m")


# ---------------------------------------------------------------------------
# frame_arrays / executor dispatch
# ---------------------------------------------------------------------------


class _FakeExecutor:
    """Synchronous duck-typed executor: map(fn, iterable) + submit(fn, arg).

    ``fail=True`` makes both map and submit-result fail (submit returns a
    future carrying the exception, mirroring a broken pool worker).
    """

    def __init__(self, fail: bool = False):
        self.fail = fail
        self.map_calls = 0
        self.submit_calls = 0
        self.batches: list = []

    def map(self, fn, iterable):
        self.map_calls += 1
        items = list(iterable)
        self.batches.extend(items)
        if self.fail:
            raise RuntimeError("executor down")
        return [fn(item) for item in items]

    def submit(self, fn, arg):
        self.submit_calls += 1
        self.batches.append(arg)
        fut: Future = Future()
        if self.fail:
            fut.set_exception(RuntimeError("executor down"))
            return fut
        try:
            fut.set_result(fn(arg))
        except Exception as exc:  # pragma: no cover - mirror Future contract
            fut.set_exception(exc)
        return fut


class _LazyFuture:
    """Future whose work (and event recording) happens only at result()."""

    def __init__(self, executor, idx, fn, arg):
        self._executor = executor
        self._idx = idx
        self._fn = fn
        self._arg = arg

    def result(self):
        self._executor.events.append(("result", self._idx))
        if self._idx in self._executor.fail_chunks:
            raise RuntimeError("chunk down")
        return self._fn(self._arg)


class _RecordingExecutor:
    """Submit-only executor recording submit/result interleaving (lazy)."""

    def __init__(self, fail_chunks=()):
        self.events: list[tuple[str, int]] = []
        self.fail_chunks = set(fail_chunks)
        self._next = 0

    def submit(self, fn, arg):
        idx = self._next
        self._next += 1
        self.events.append(("submit", idx))
        return _LazyFuture(self, idx, fn, arg)


class _StopAfterFirstExecutor:
    """Eager executor: runs chunk work at submit; sets stop after chunk 0."""

    def __init__(self, event, fail_first: bool = False):
        self.event = event
        self.fail_first = fail_first
        self.submit_calls = 0

    def submit(self, fn, arg):
        self.submit_calls += 1
        fut: Future = Future()
        if self.fail_first and self.submit_calls == 1:
            self.event.set()
            fut.set_exception(RuntimeError("executor down"))
            return fut
        try:
            result = fn(arg)
        except Exception as exc:  # pragma: no cover - mirror Future contract
            fut.set_exception(exc)
            return fut
        if self.submit_calls == 1:
            self.event.set()
        fut.set_result(result)
        return fut


def test_frame_arrays_match_frame_and_sig_from_arrays():
    store = RingStore()
    assert store.frame_arrays("AAA", "5m") is None  # empty -> None (documented)

    df = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    store.seed("AAA", "5m", df)
    arrays = store.frame_arrays("AAA", "5m")
    assert arrays is not None
    values, stamps_ns = arrays
    frame = store.frame("AAA", "5m")
    assert values.dtype == np.float64
    assert values.shape == (60, 5)
    assert stamps_ns.dtype == np.int64
    np.testing.assert_array_equal(
        values, frame[["open", "high", "low", "close", "volume"]].to_numpy()
    )
    np.testing.assert_array_equal(stamps_ns, frame.index.asi8)

    # Self-consistent: identical arrays -> identical sig; interior or
    # last-bar high revision -> different sig.
    sig = _sig_from_arrays(values, stamps_ns, "5m")
    assert sig == _sig_from_arrays(values.copy(), stamps_ns.copy(), "5m")
    interior = values.copy()
    interior[10, 3] = 999.0  # interior close
    assert _sig_from_arrays(interior, stamps_ns, "5m") != sig
    last_high = values.copy()
    last_high[-1, 1] += 5.0
    assert _sig_from_arrays(last_high, stamps_ns, "5m") != sig
    assert _sig_from_arrays(empty := np.empty((0, 5)), np.empty((0,), dtype=np.int64)) is None


def _pattern_frame() -> pd.DataFrame:
    anchors = [(0, 112), (10, 100), (20, 115), (30, 100), (45, 115), (52, 100), (65, 118)]
    n = 70
    close = np.interp(np.arange(n), [a[0] for a in anchors], [a[1] for a in anchors])
    idx = pd.date_range("2024-01-01", periods=n, freq="D", tz="UTC")
    return pd.DataFrame(
        {
            "open": np.concatenate([[close[0]], close[:-1]]),
            "high": close + 0.5,
            "low": close - 0.5,
            "close": close,
            "volume": np.full(n, 1000.0),
        },
        index=idx,
    )


def test_detect_jobs_batch_matches_inline_engine():
    from chart_patterns.engine import detect_patterns

    frame = _pattern_frame()
    values = frame[["open", "high", "low", "close", "volume"]].to_numpy(dtype=np.float64)
    stamps_ns = frame.index.asi8.astype(np.int64)

    out = _detect_jobs_batch([("AAA", "1D", values, stamps_ns)])
    assert len(out) == 1
    symbol, tf, hit_dicts = out[0]
    assert (symbol, tf) == ("AAA", "1D")

    inline = detect_patterns(frame, "1D", "AAA")
    assert [d["pattern_id"] for d in hit_dicts] == [h.pattern_id for h in inline]
    assert hit_dicts  # crafted frame must actually detect something
    assert all(d["symbol"] == "AAA" and d["timeframe"] == "1D" for d in hit_dicts)


def _run_contiguous_polls(executor):
    sink_calls: list[tuple[str, str, int]] = []
    store, engine = _seeded_engine(
        assign_tiers(custom=["AAA"]),
        None,
        sink=lambda hits, sym, tf: sink_calls.append((sym, tf, len(hits))),
    )
    seen: dict = {}
    clock = {"now": _ts(DAY, "09:16")}
    state = {"prev": None}

    def fetch(symbols):
        return {"AAA": {"live": None, "prev": state["prev"]}}

    stats = None
    for i, hm in enumerate(("09:15", "09:16", "09:17", "09:18", "09:19", "09:20")):
        state["prev"] = _bar(DAY, hm, 100.0 + i)
        clock["now"] = _ts(DAY, hm) + timedelta(minutes=1)
        stats = poll_i1_once(
            engine, ["AAA"], fetch, seen,
            now_fn=lambda: clock["now"], executor=executor,
        )
    return stats, sink_calls, store


def test_poll_i1_once_executor_matches_sequential():
    seq_stats, seq_sink, seq_store = _run_contiguous_polls(None)
    fake = _FakeExecutor()
    exe_stats, exe_sink, exe_store = _run_contiguous_polls(fake)

    assert exe_stats == seq_stats
    assert exe_stats["appended"] == 1  # final tick only (per-poll stats)
    assert exe_stats["executor_fallback_batches"] == 0
    assert fake.submit_calls == 1  # one batch, at the 09:19 tick closing 5m
    assert exe_sink == seq_sink
    assert seq_sink and seq_sink[0][:2] == ("AAA", "5m")  # 5m job sinked in both modes
    pd.testing.assert_frame_equal(
        seq_store.frame("AAA", "5m"), exe_store.frame("AAA", "5m")
    )


def test_dispatch_jobs_executor_signature_skip_and_redetect():
    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    sink_calls: list[tuple[str, str]] = []
    engine, store = _sig_engine(
        frame,
        _CountingDetect(),
        hit_sink=lambda hits, sym, tf: sink_calls.append((sym, tf)),
    )
    fake = _FakeExecutor()

    first, _ = engine.dispatch_jobs([("AAA", "5m")], fake)
    assert set(first) == {("AAA", "5m")}
    assert sink_calls == [("AAA", "5m")]

    # Identical arrays served again: arrays-sig unchanged -> skipped.
    second, _ = engine.dispatch_jobs([("AAA", "5m")], fake)
    assert second == {}
    assert sink_calls == [("AAA", "5m")]

    revised = store.current.copy()
    revised.iloc[10, revised.columns.get_loc("close")] = 999.0
    store.current = revised
    third, _ = engine.dispatch_jobs([("AAA", "5m")], fake)
    assert set(third) == {("AAA", "5m")}
    assert sink_calls == [("AAA", "5m"), ("AAA", "5m")]


def test_poll_i1_once_executor_failure_falls_back_inline():
    detect = _CountingDetect()
    sink_calls: list[tuple[str, str, int]] = []
    _store, engine = _seeded_engine(
        assign_tiers(custom=["AAA"]),
        detect,
        sink=lambda hits, sym, tf: sink_calls.append((sym, tf, len(hits))),
    )
    seen: dict = {}
    clock = {"now": _ts(DAY, "09:16")}
    state = {"prev": None}

    def fetch(symbols):
        return {"AAA": {"live": None, "prev": state["prev"]}}

    stats = None
    for i, hm in enumerate(("09:15", "09:16", "09:17", "09:18", "09:19")):
        state["prev"] = _bar(DAY, hm, 100.0 + i)
        clock["now"] = _ts(DAY, hm) + timedelta(minutes=1)
        stats = poll_i1_once(
            engine, ["AAA"], fetch, seen,
            now_fn=lambda: clock["now"], executor=_FakeExecutor(fail=True),
        )

    assert stats["executor_fallback_batches"] == 1
    assert stats["appended"] == 1  # final tick only (per-poll stats)
    assert stats["detections"] == 1  # counting fake hit via inline fallback
    assert ("5m", "AAA", 60) in detect.calls
    assert sink_calls == [("AAA", "5m", 1)]


# ---------------------------------------------------------------------------
# Columnar ring storage (public-API equivalence)
# ---------------------------------------------------------------------------


def test_seed_frame_values_exact_columnar(monkeypatch):
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    store = RingStore()
    df = _seed_frame("2026-12-14 03:45", periods=75, freq="5min")
    store.seed("AAA", "5m", df)

    frame = store.frame("AAA", "5m")
    np.testing.assert_array_equal(
        frame[["open", "high", "low", "close", "volume"]].to_numpy(dtype=np.float64),
        df[["open", "high", "low", "close", "volume"]].to_numpy(dtype=np.float64),
    )
    pd.testing.assert_index_equal(frame.index, df.index.as_unit("ns"))


def test_finalize_overwrites_seeded_bar_at_same_ts(monkeypatch):
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    store = RingStore()
    # Seeded 09:15/09:20 IST bins with bogus closes 100/101.
    df = _seed_frame("2026-12-15 03:45", periods=2, freq="5min")
    store.seed("AAA", "5m", df)
    assert len(store.frame("AAA", "5m")) == 2

    # Live bars form the same 09:15 bin; its last minute (09:19) finalizes
    # it and must REPLACE the seeded row (live-derived authoritative), not
    # duplicate it.
    for bar in _bars_from(DAY, "09:15", [200, 201, 202, 203]):
        assert store.append_1m("AAA", bar) == []
    assert store.append_1m("AAA", _bar(DAY, "09:19", 204.0)) == ["5m"]
    assert store.append_1m("AAA", _bar(DAY, "09:20", 205.0)) == []

    frame = store.frame("AAA", "5m")
    assert len(frame) == 2
    row = frame.iloc[0]
    assert frame.index[0] == _ts(DAY, "09:15")
    assert row["open"] == 199.5
    assert row["high"] == 205.0
    assert row["low"] == 199.0
    assert row["close"] == 204.0
    assert row["volume"] == 50.0


def test_ring_capacity_evicts_oldest(monkeypatch):
    _pin_now(monkeypatch, datetime(2026, 12, 16, 10, 0, tzinfo=IST_ZONE))
    store = RingStore()
    df = _seed_frame("2026-12-14 03:45", periods=300, freq="5min")
    store.seed("AAA", "5m", df)
    assert len(store.frame("AAA", "5m")) == 300

    # A complete NEXT_DAY 09:15 bin finalizes at 09:19 as a new row: oldest evicted.
    for bar in _bars_from(NEXT_DAY, "09:15", [400, 401, 402, 403]):
        store.append_1m("AAA", bar)
    assert store.append_1m("AAA", _bar(NEXT_DAY, "09:19", 404.0)) == ["5m"]
    assert store.append_1m("AAA", _bar(NEXT_DAY, "09:20", 405.0)) == []

    frame = store.frame("AAA", "5m")
    assert len(frame) == 300
    assert frame.index[0] == df.index[1]  # oldest seeded row evicted
    assert frame.iloc[0]["close"] == 101.0
    assert frame.index[-1] == _ts(NEXT_DAY, "09:15")
    assert frame.iloc[-1]["close"] == 404.0
    assert frame.index.is_monotonic_increasing


# ---------------------------------------------------------------------------
# Parallel dispatch (submit-all futures) + cooperative stop
# ---------------------------------------------------------------------------


def _jobs33():
    return [(f"S{i:02d}", "5m") for i in range(33)]  # 2 chunks: 32 + 1


def test_dispatch_submits_all_chunks_before_consuming():
    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    engine, _store = _sig_engine(frame, _CountingDetect())
    executor = _RecordingExecutor()

    jobs = _jobs33()
    results, stats = engine.dispatch_jobs(jobs, executor)

    # Both chunks submitted before any result was consumed.
    assert executor.events[:2] == [("submit", 0), ("submit", 1)]
    assert stats == {"batches": 2, "fallback_batches": 0}
    assert list(results.keys()) == jobs  # order preserved


def test_dispatch_chunk_failure_falls_back_only_that_chunk():
    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    detect = _CountingDetect()
    sink_keys: list[str] = []
    engine, _store = _sig_engine(
        frame,
        detect,
        hit_sink=lambda hits, sym, tf: sink_keys.append(sym),
    )
    executor = _RecordingExecutor(fail_chunks={1})

    jobs = _jobs33()
    results, stats = engine.dispatch_jobs(jobs, executor)

    assert stats["fallback_batches"] == 1
    assert list(results.keys()) == jobs  # chunk0 from pool + chunk1 inline
    assert detect.calls == [("5m", "S32", 60)]  # inline only for failed chunk
    assert len(sink_keys) == 33


class _BrokenExecutor:
    """Executor whose submitted futures raise ``BrokenProcessPool``.

    Mirrors a detect pool that died (workers killed under memory pressure):
    ``submit`` itself succeeds, but every ``future.result()`` raises.
    """

    def __init__(self):
        self.shutdown_calls: list[tuple] = []

    def submit(self, fn, arg):
        fut: Future = Future()
        fut.set_exception(BrokenProcessPool("worker terminated abruptly"))
        return fut

    def shutdown(self, wait=True, cancel_futures=False):
        self.shutdown_calls.append((wait, cancel_futures))


def _pin_monotonic(monkeypatch, start: float = 1000.0) -> dict:
    clock = {"now": start}
    monkeypatch.setattr(live_mod, "_monotonic", lambda: clock["now"])
    return clock


def test_broken_process_pool_falls_back_inline_and_disposes(caplog):
    """A dead pool: this chunk goes inline, the pool is disposed, warned once."""
    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    detect = _CountingDetect()
    engine, _store = _sig_engine(frame, detect)
    broken = _BrokenExecutor()
    engine.executor = broken

    with caplog.at_level(logging.WARNING, logger="chart_patterns.live"):
        results, stats = engine.dispatch_jobs([("AAA", "5m")])

    assert stats == {"batches": 1, "fallback_batches": 1}
    assert set(results) == {("AAA", "5m")}
    assert detect.calls == [("5m", "AAA", 60)]  # inline fallback ran
    assert broken.shutdown_calls == [(False, True)]  # disposed once
    assert engine.executor is None  # no factory: never resurrected
    warned = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(warned) == 1 and "broke" in warned[0].getMessage()

    # Later dispatch: fully inline, no repeated pool warning, no re-dispose.
    caplog.clear()
    results2, stats2 = engine.dispatch_jobs([("BBB", "5m")])
    assert stats2 == {"batches": 0, "fallback_batches": 0}
    assert set(results2) == {("BBB", "5m")}
    assert detect.calls == [("5m", "AAA", 60), ("5m", "BBB", 60)]
    assert broken.shutdown_calls == [(False, True)]
    assert not [r for r in caplog.records if r.levelno == logging.WARNING]


def test_broken_pool_rebuilds_fresh_pool_on_next_dispatch(monkeypatch):
    """After backoff, the next dispatch installs and uses a fresh pool."""
    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    detect = _CountingDetect()
    clock = _pin_monotonic(monkeypatch)
    fresh = _RecordingExecutor()
    engine, _store = _sig_engine(
        frame, detect, executor_factory=lambda: fresh
    )
    broken = _BrokenExecutor()
    engine.executor = broken

    _results, stats = engine.dispatch_jobs([("AAA", "5m")])
    assert stats["fallback_batches"] == 1
    assert engine.executor is None

    # Backoff not elapsed yet: inline again, the factory is not consulted.
    _results, stats = engine.dispatch_jobs([("BBB", "5m")])
    assert stats == {"batches": 0, "fallback_batches": 0}
    assert fresh.events == []
    assert engine.executor is None

    clock["now"] += live_mod._POOL_REBUILD_BASE_DELAY + 0.1
    results, stats = engine.dispatch_jobs([("CCC", "5m")])
    assert engine.executor is fresh  # fresh pool installed
    assert stats == {"batches": 1, "fallback_batches": 0}
    assert set(results) == {("CCC", "5m")}
    assert fresh.events[0] == ("submit", 0)  # detection went through the pool
    assert detect.calls == [("5m", "AAA", 60), ("5m", "BBB", 60)]


def test_broken_pool_rebuild_backs_off_and_is_bounded(monkeypatch):
    """Failed rebuilds back off exponentially and stop after the attempt cap."""
    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    clock = _pin_monotonic(monkeypatch)
    factory_calls: list[int] = []

    def failing_factory():
        factory_calls.append(len(factory_calls) + 1)
        raise RuntimeError("no more workers")

    engine, _store = _sig_engine(
        frame, _CountingDetect(), executor_factory=failing_factory
    )
    engine.executor = _BrokenExecutor()
    engine.dispatch_jobs([("S0", "5m")])  # detects breakage, arms 30s backoff

    # Not due: no attempt.
    engine.dispatch_jobs([("S1", "5m")])
    assert factory_calls == []

    for i in range(live_mod._POOL_REBUILD_MAX_ATTEMPTS):
        expected = min(
            live_mod._POOL_REBUILD_BASE_DELAY * (2 ** i),
            live_mod._POOL_REBUILD_MAX_DELAY,
        )
        clock["now"] += expected + 0.1
        engine.dispatch_jobs([(f"S{i + 2}", "5m")])
        assert len(factory_calls) == i + 1

    # Cap reached: even long after the last backoff, no further attempts.
    clock["now"] += 10_000
    engine.dispatch_jobs([("S99", "5m")])
    assert len(factory_calls) == live_mod._POOL_REBUILD_MAX_ATTEMPTS


def test_healthy_executor_never_consults_factory():
    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    calls: list[int] = []
    engine, _store = _sig_engine(
        frame, _CountingDetect(), executor_factory=lambda: calls.append(1)
    )
    executor = _RecordingExecutor()

    results, stats = engine.dispatch_jobs([("AAA", "5m")], executor)

    assert stats == {"batches": 1, "fallback_batches": 0}
    assert set(results) == {("AAA", "5m")}
    assert calls == []


def test_worker_init_pdeathsig_shape_not_invoked():
    # Only shape-checked: invoking prctl PR_SET_PDEATHSIG in-process would
    # tie the test runner's lifetime to its parent - never call it here.
    fn = live_mod._worker_init_pdeathsig
    assert callable(fn)
    src = inspect.getsource(fn)
    assert "PR_SET_PDEATHSIG" in src
    assert "prctl" in src
    assert "getppid" in src


def test_dispatch_stop_after_first_chunk_skips_rest_no_fallback():
    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    detect = _CountingDetect()
    sink_keys: list[str] = []
    engine, _store = _sig_engine(
        frame,
        detect,
        hit_sink=lambda hits, sym, tf: sink_keys.append(sym),
    )
    event = threading.Event()
    executor = _StopAfterFirstExecutor(event)

    jobs = _jobs33()
    results, stats = engine.dispatch_jobs(jobs, executor, stop_event=event)

    assert executor.submit_calls == 1  # chunk 1 never submitted
    assert list(results.keys()) == jobs[:32]  # completed chunk only
    assert sink_keys == [s for s, _ in jobs[:32]]
    assert detect.calls == []  # no inline fallback ran
    assert stats["fallback_batches"] == 0


def test_dispatch_stop_never_inline_fallbacks():
    frame = _seed_frame("2026-12-14 03:45", periods=60, freq="5min")
    detect = _CountingDetect()
    engine, _store = _sig_engine(frame, detect)
    event = threading.Event()
    executor = _StopAfterFirstExecutor(event, fail_first=True)

    results, stats = engine.dispatch_jobs(_jobs33(), executor, stop_event=event)

    assert executor.submit_calls == 1
    assert results == {}
    assert detect.calls == []
    assert stats["fallback_batches"] == 0


def test_poll_stop_event_set_before_poll_appends_nothing():
    detect = _CountingDetect()
    store, engine = _seeded_engine(assign_tiers(custom=["AAA"]), detect)
    seen: dict = {}
    event = threading.Event()
    event.set()

    def fetch(symbols):
        return {"AAA": {"live": None, "prev": _bar(DAY, "09:15", 100.0)}}

    stats = poll_i1_once(
        engine, ["AAA"], fetch, seen,
        now_fn=lambda: _ts(DAY, "09:16"), stop_event=event,
    )
    assert stats["stopped"] is True
    assert stats["appended"] == 0
    assert stats["detections"] == 0
    assert seen == {}
    assert len(store.frame("AAA", "1m")) == 0
    assert detect.calls == []


def test_poll_stop_event_mid_phase1_partial_cycle():
    detect = _CountingDetect()
    _store, inner = _seeded_engine(assign_tiers(custom=["AAA", "BBB"]), detect)
    event = threading.Event()

    class _StopAfterCollect:
        def __init__(self, inner_engine, evt):
            self._inner = inner_engine
            self._event = evt
            self.executor = None
            self.stop_event = evt

        def collect_closed(self, sym, ts, ohlc):
            out = self._inner.collect_closed(sym, ts, ohlc)
            self._event.set()
            return out

        def dispatch_jobs(self, jobs, executor=None, stop_event=None):
            return self._inner.dispatch_jobs(jobs, executor, stop_event=stop_event)

    engine = _StopAfterCollect(inner, event)
    seen: dict = {}

    def fetch(symbols):
        return {
            "AAA": {"live": None, "prev": _bar(DAY, "09:15", 100.0)},
            "BBB": {"live": None, "prev": _bar(DAY, "09:15", 100.0)},
        }

    stats = poll_i1_once(
        engine, ["AAA", "BBB"], fetch, seen, now_fn=lambda: _ts(DAY, "09:16")
    )
    assert stats["stopped"] is True
    assert stats["appended"] == 1  # AAA appended (watermark advanced)
    assert stats["detections"] == 0
    assert list(seen.keys()) == ["AAA"]  # BBB untouched this cycle


# ---------------------------------------------------------------------------
# LIVE_STATUS registry
# ---------------------------------------------------------------------------

_LIVE_STATUS_KEYS = {
    "enabled", "last_poll_at", "last_poll_duration_s", "seeded_symbols",
    "total_symbols", "appended_last", "detections_last", "detections_per_min",
    "gaps_total", "stale_total", "executor_fallback_total", "pool_workers",
    "seed_pause_reason", "seed_queue_depth", "seed_last_pass_at", "updated_at",
    "last_success_at", "stall_count", "ws_last_tick_at",
}


def _reset_live_status(monkeypatch=None, mono=None):
    with live_mod._LIVE_STATUS_LOCK:
        live_mod.LIVE_STATUS.clear()
        live_mod._DETECTION_EVENTS.clear()
    if mono is not None and monkeypatch is not None:
        monkeypatch.setattr(live_mod, "_monotonic", lambda: mono[0])


def test_live_status_snapshot_defaults_and_copy_isolation(monkeypatch):
    _reset_live_status(monkeypatch, mono=[1000.0])
    snap = live_status_snapshot()
    assert set(snap) == _LIVE_STATUS_KEYS
    assert snap["enabled"] is False
    assert snap["last_poll_at"] is None
    assert snap["updated_at"] is None
    assert snap["gaps_total"] == 0
    assert snap["detections_per_min"] == 0.0
    snap["gaps_total"] = 999  # mutating the copy must not leak into LIVE_STATUS
    assert live_status_snapshot()["gaps_total"] == 0
    assert live_mod.LIVE_STATUS["gaps_total"] == 0


def test_record_poll_stats_fields_totals_and_rate(monkeypatch):
    _reset_live_status(monkeypatch, mono=[1000.0])
    snap = record_poll_stats(
        {
            "appended": 7, "detections": 10, "gaps": 2, "stale": 1,
            "executor_fallback_batches": 3, "duration_s": 2.5,
        },
        seeded_done_count=100, total_symbols=200, pool_workers=4,
    )
    assert set(snap) == _LIVE_STATUS_KEYS
    assert snap["enabled"] is True  # default
    assert snap["seeded_symbols"] == 100
    assert snap["total_symbols"] == 200
    assert snap["appended_last"] == 7
    assert snap["detections_last"] == 10
    assert snap["gaps_total"] == 2
    assert snap["stale_total"] == 1
    assert snap["executor_fallback_total"] == 3
    assert snap["pool_workers"] == 4
    assert snap["last_poll_duration_s"] == 2.5
    # 10 detections inside the trailing 300s window, averaged over 5 minutes.
    assert snap["detections_per_min"] == 2.0
    parsed = pd.Timestamp(snap["last_poll_at"])
    assert parsed.tzinfo is not None and str(parsed.tz) == "UTC"
    assert snap["updated_at"] == snap["last_poll_at"]

    # Totals accumulate; *_last fields are per-poll.
    snap = record_poll_stats(
        {"appended": 1, "detections": 5, "gaps": 1, "stale": 2,
         "executor_fallback_batches": 1},
        seeded_done_count=101, total_symbols=200, pool_workers=4, enabled=False,
    )
    assert snap["enabled"] is False
    assert snap["appended_last"] == 1
    assert snap["detections_last"] == 5
    assert snap["gaps_total"] == 3
    assert snap["stale_total"] == 3
    assert snap["executor_fallback_total"] == 4
    assert snap["detections_per_min"] == 3.0  # (10+5) over the 5-min window
    assert snap["last_poll_duration_s"] == 0.0  # no duration in stats


def test_record_seed_stats_updates_seed_fields_without_poll_counters(monkeypatch):
    _reset_live_status(monkeypatch, mono=[1000.0])
    record_poll_stats({"appended": 3, "detections": 2}, 10, 100, 2)
    snap = record_seed_stats(
        25, 501, pause_reason="api_budget_reserve", queue_depth=476
    )
    assert set(snap) == _LIVE_STATUS_KEYS
    assert snap["seeded_symbols"] == 25
    assert snap["total_symbols"] == 501
    assert snap["seed_pause_reason"] == "api_budget_reserve"
    assert snap["seed_queue_depth"] == 476
    assert snap["seed_last_pass_at"] is not None
    # Poll counters survive a seed recording: the two writers are disjoint.
    assert snap["appended_last"] == 3
    assert snap["detections_last"] == 2

    # Clearing the throttle clears the reason; garbage counters clamp to 0.
    snap = record_seed_stats(-1, "junk", pause_reason=None, queue_depth=-5)
    assert snap["seed_pause_reason"] is None
    assert snap["seeded_symbols"] == 0
    assert snap["total_symbols"] == 0
    assert snap["seed_queue_depth"] == 0


def test_record_health_sets_success_stamp_and_stall_count(monkeypatch):
    _reset_live_status(monkeypatch, mono=[1000.0])
    record_poll_stats({"appended": 3}, 10, 100, 2)
    snap = record_health(
        success=True, stall_count=2, ws_last_tick_at="2026-12-23T05:00:00+00:00"
    )
    assert set(snap) == _LIVE_STATUS_KEYS
    assert snap["last_success_at"] is not None
    assert pd.Timestamp(snap["last_success_at"]).tzinfo is not None
    assert snap["stall_count"] == 2
    assert snap["ws_last_tick_at"] == "2026-12-23T05:00:00+00:00"
    # Poll counters and updated_at stay owned by the poll recorder.
    assert snap["appended_last"] == 3
    assert snap["updated_at"] == snap["last_poll_at"]

    # A failure-only recording never clears the last success/tick; garbage clamps.
    snap = record_health(success=False, stall_count="junk")
    assert snap["last_success_at"] is not None
    assert snap["ws_last_tick_at"] == "2026-12-23T05:00:00+00:00"
    assert snap["stall_count"] == 0


def test_live_status_detections_window_prunes_in_snapshot_and_record(monkeypatch):
    mono = [1000.0]
    _reset_live_status(monkeypatch, mono=mono)
    record_poll_stats({"detections": 10}, 0, 0, 0)
    mono[0] = 1060.0
    record_poll_stats({"detections": 10}, 0, 0, 0)
    assert live_status_snapshot()["detections_per_min"] == 4.0  # 20 / 5

    mono[0] = 1301.0  # first event (t=1000) is now outside the 300s window
    assert live_status_snapshot()["detections_per_min"] == 2.0

    mono[0] = 1400.0  # record also prunes before appending its own event
    snap = record_poll_stats({"detections": 5}, 0, 0, 0)
    assert snap["detections_per_min"] == 1.0  # only the fresh 5 remain

    mono[0] = 1701.0
    assert live_status_snapshot()["detections_per_min"] == 0.0


# ---------------------------------------------------------------------------
# grade_hit_outcome
# ---------------------------------------------------------------------------


def _grade_bar(hm: str, high: float, low: float) -> dict:
    return {
        "ts": _ts(DAY, hm), "open": (high + low) / 2.0,
        "high": float(high), "low": float(low),
        "close": (high + low) / 2.0, "volume": 10.0,
    }


def test_grade_bullish_target_hit_and_excursions():
    hit = {"direction": "bullish", "target": 110.0, "stop": 95.0, "end_price": 100.0}
    out = grade_hit_outcome(hit, [_grade_bar("09:16", 102, 98), _grade_bar("09:17", 111, 101)])
    assert out == {
        "outcome": "target_hit", "outcome_at": _ts(DAY, "09:17"),
        "mfe_pct": 11.0, "mae_pct": -2.0, "bars_after_count": 2,
    }


def test_grade_bullish_stop_hit_before_target():
    hit = {"direction": "bullish", "target": 110.0, "stop": 95.0, "end_price": 100.0}
    out = grade_hit_outcome(
        hit, [_grade_bar("09:16", 103, 94), _grade_bar("09:17", 115, 100)]
    )
    assert out["outcome"] == "stop_hit"
    assert out["outcome_at"] == _ts(DAY, "09:16")


def test_grade_bullish_same_bar_both_levels_is_stop_hit():
    hit = {"direction": "bullish", "target": 110.0, "stop": 95.0, "end_price": 100.0}
    out = grade_hit_outcome(hit, [_grade_bar("09:16", 111, 94)])
    assert out["outcome"] == "stop_hit"  # conservative intrabar tie-break
    assert out["outcome_at"] == _ts(DAY, "09:16")


def test_grade_bearish_target_stop_and_neither():
    hit = {"direction": "bearish", "target": 90.0, "stop": 105.0, "end_price": 100.0}
    out = grade_hit_outcome(hit, [_grade_bar("09:16", 102, 89)])
    assert out["outcome"] == "target_hit"
    assert out["mfe_pct"] == 11.0  # (100-89)/100 favourable
    assert out["mae_pct"] == -2.0  # (100-102)/100 adverse (signed)

    out = grade_hit_outcome(hit, [_grade_bar("09:16", 106, 89)])
    assert out["outcome"] == "stop_hit"  # same-bar both -> stop (mirror)

    out = grade_hit_outcome(hit, [_grade_bar("09:16", 102, 96)])
    assert out["outcome"] == "neither"
    assert out["outcome_at"] is None
    assert out["mfe_pct"] == 4.0
    assert out["mae_pct"] == -2.0


def test_grade_neutral_is_unknown_and_missing_levels_are_missing_levels():
    bars = [_grade_bar("09:16", 115, 90)]
    neutral = {"direction": "neutral", "target": 110.0, "stop": 95.0, "end_price": 100.0}
    assert grade_hit_outcome(neutral, bars)["outcome"] == "unknown"

    missing_target = {"direction": "bullish", "stop": 95.0, "end_price": 100.0}
    out = grade_hit_outcome(missing_target, bars)
    assert out["outcome"] == "missing_levels"
    assert out["outcome_at"] is None
    # Entry is valid, so excursions are still computed.
    assert out["mfe_pct"] == 15.0 and out["mae_pct"] == -10.0

    # Missing / non-positive entry or stop are missing_levels too.
    assert grade_hit_outcome(
        {"direction": "bullish", "target": 110.0, "stop": 95.0}, bars
    )["outcome"] == "missing_levels"
    assert grade_hit_outcome(
        {"direction": "bullish", "target": 110.0, "stop": 0.0, "end_price": 100.0}, bars
    )["outcome"] == "missing_levels"
    out = grade_hit_outcome({"direction": "bullish", "target": 110.0, "stop": 95.0}, bars)
    assert out["mfe_pct"] is None and out["mae_pct"] is None


def test_grade_invalid_levels_checked_before_bars():
    bars = [_grade_bar("09:16", 103, 99)]  # crosses the (invalid) stop below
    # Bullish stop at/above entry: invalid even though the bar crosses it.
    out = grade_hit_outcome(
        {"direction": "bullish", "target": 110.0, "stop": 105.0, "end_price": 100.0}, bars
    )
    assert out["outcome"] == "invalid_levels"
    assert out["outcome_at"] is None
    assert out["mfe_pct"] == 3.0 and out["mae_pct"] == -1.0  # entry valid

    # Bullish target at/below entry is invalid too.
    assert grade_hit_outcome(
        {"direction": "bullish", "target": 100.0, "stop": 95.0, "end_price": 100.0}, bars
    )["outcome"] == "invalid_levels"

    # Bearish mirror: stop at/below entry, or target at/above entry.
    assert grade_hit_outcome(
        {"direction": "bearish", "target": 90.0, "stop": 95.0, "end_price": 100.0},
        [_grade_bar("09:16", 103, 99)],
    )["outcome"] == "invalid_levels"
    assert grade_hit_outcome(
        {"direction": "bearish", "target": 105.0, "stop": 110.0, "end_price": 100.0}, bars
    )["outcome"] == "invalid_levels"


def test_grade_entry_fallback_close_and_object_hit_and_empty_bars():
    # No end_price: fall back to close.
    hit = {"direction": "bullish", "target": 110.0, "stop": 95.0, "close": 100.0}
    out = grade_hit_outcome(hit, [_grade_bar("09:16", 111, 101)])
    assert out["outcome"] == "target_hit"
    assert out["mfe_pct"] == 11.0

    # end_price wins over close when both present.
    hit2 = {"direction": "bullish", "target": 110.0, "stop": 95.0,
            "end_price": 100.0, "close": 999.0}
    assert grade_hit_outcome(hit2, [_grade_bar("09:16", 111, 101)])["mfe_pct"] == 11.0

    # Dataclass/object hits work via attribute access.
    class _ObjHit:
        direction = "bearish"
        target = 90.0
        stop = 105.0
        end_price = 100.0

    out = grade_hit_outcome(_ObjHit(), [_grade_bar("09:16", 102, 89)])
    assert out["outcome"] == "target_hit"

    # Zero bars with gradable levels: neither, no fabricated excursions.
    out = grade_hit_outcome(
        {"direction": "bullish", "target": 110.0, "stop": 95.0, "end_price": 100.0}, []
    )
    assert out == {
        "outcome": "neither", "outcome_at": None,
        "mfe_pct": None, "mae_pct": None, "bars_after_count": 0,
    }


# ---------------------------------------------------------------------------
# config accessors (alerts / ws provisional)
# ---------------------------------------------------------------------------


def test_pattern_live_alert_and_ws_config_defaults(monkeypatch):
    for name in (
        "PATTERN_LIVE_ALERTS", "PATTERN_LIVE_ALERT_MIN_CONFIDENCE",
        "PATTERN_LIVE_WS_PROVISIONAL",
    ):
        monkeypatch.delenv(name, raising=False)
    assert cp_config.pattern_live_alerts_enabled() is False
    assert cp_config.pattern_live_alert_min_confidence() == 90
    assert cp_config.pattern_live_ws_provisional_enabled() is False


def test_pattern_live_alert_and_ws_config_env_parsing(monkeypatch):
    for raw, expected in (
        ("1", True), ("true", True), ("yes", True),
        ("0", False), ("false", False), ("no", False), ("off", False), ("OFF", False),
    ):
        monkeypatch.setenv("PATTERN_LIVE_ALERTS", raw)
        monkeypatch.setenv("PATTERN_LIVE_WS_PROVISIONAL", raw)
        assert cp_config.pattern_live_alerts_enabled() is expected
        assert cp_config.pattern_live_ws_provisional_enabled() is expected

    monkeypatch.setenv("PATTERN_LIVE_ALERT_MIN_CONFIDENCE", "85")
    assert cp_config.pattern_live_alert_min_confidence() == 85
    monkeypatch.setenv("PATTERN_LIVE_ALERT_MIN_CONFIDENCE", "92.5")
    assert cp_config.pattern_live_alert_min_confidence() == 92.5
    monkeypatch.setenv("PATTERN_LIVE_ALERT_MIN_CONFIDENCE", "garbage")
    assert cp_config.pattern_live_alert_min_confidence() == 90
