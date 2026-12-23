"""Provisional WebSocket engine tests: aggregation, throttling, retraction.

Hermetic by construction: fake ticks, a counting fake ``detect_fn`` and a
fake store with ``frame()``. The SDK is never imported for real — the
missing-SDK factory test plants ``sys.modules["upstox_client"] = None``.
"""

from __future__ import annotations

import dataclasses
import sys
import threading
import time
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import pandas as pd
import pytest

import chart_patterns.live_ws as live_ws
from chart_patterns.live_ws import (
    ProvisionalAggregator,
    ProvisionalEngine,
    live_ws_factory,
    normalize_tick,
    normalize_ticks,
)

pytestmark = pytest.mark.unit

DAY = "2026-12-15"
IST_ZONE = ZoneInfo("Asia/Kolkata")


@pytest.fixture(autouse=True)
def _reset_singleton():
    live_ws.reset_live_ws_factory_singleton()
    yield
    live_ws.reset_live_ws_factory_singleton()


def _epoch(day: str, hms: str) -> float:
    return pd.Timestamp(f"{day} {hms}", tz=IST_ZONE).timestamp()


def _ts(day: str, hm: str) -> pd.Timestamp:
    return pd.Timestamp(f"{day} {hm}", tz=IST_ZONE).tz_convert("UTC")


def _tick(symbol="AAA", day=DAY, hms="09:15:05", ltp=100.0, ltq=10.0, **extra):
    tick = {"symbol": symbol, "ltp": ltp, "ltt": _epoch(day, hms), "ltq": ltq}
    tick.update(extra)
    return tick


def _seed_frame(periods=60, base=100.0) -> pd.DataFrame:
    idx = pd.date_range("2026-12-14 03:45", periods=periods, freq="5min", tz="UTC")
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


class _FakeStore:
    def __init__(self, frame):
        self.current = frame
        self.calls: list[tuple[str, str]] = []

    def frame(self, symbol, tf):
        self.calls.append((symbol, tf))
        return self.current.copy() if self.current is not None else None


@dataclasses.dataclass
class _FakeHit:
    pattern_id: str = "fake_pattern"
    start_date: str = "2026-12-15 09:15"
    confidence: float = 55.0


class _CountingDetect:
    """Fake detect_fn(frame, tf, symbol); ``hits`` is a list or a callable."""

    def __init__(self, hits=None):
        self.calls: list[tuple[str, str, int]] = []
        self.frames: list[pd.DataFrame] = []
        self.hits = hits if hits is not None else [_FakeHit()]

    def __call__(self, frame, tf, symbol):
        self.calls.append((tf, symbol, len(frame)))
        self.frames.append(frame.copy())
        produced = self.hits(tf, symbol) if callable(self.hits) else self.hits
        out = []
        for hit in produced or []:
            out.append(dict(hit) if isinstance(hit, dict) else hit)
        return out


def _engine(store=None, detect=None, sink=None, sink_retract=None, tiers=None):
    return ProvisionalEngine(
        store if store is not None else _FakeStore(_seed_frame()),
        tiers if tiers is not None else {"AAA": "T0"},
        detect_fn=detect if detect is not None else _CountingDetect(),
        sink=sink,
        sink_retract=sink_retract,
    )


# ---------------------------------------------------------------------------
# Tick normalisation + aggregation
# ---------------------------------------------------------------------------


def test_aggregator_ohlcv_across_minute_boundary():
    closed: list[dict] = []
    agg = ProvisionalAggregator(on_closed_1m=closed.append)

    assert agg.update(_tick(hms="09:15:05", ltp=100.0, ltq=10.0)) is None
    assert agg.update(_tick(hms="09:15:30", ltp=105.0, ltq=5.0)) is None
    assert agg.update(_tick(hms="09:15:50", ltp=102.0, ltq=7.0)) is None

    forming1 = agg.forming_1m("AAA")
    assert forming1["ts"] == _ts(DAY, "09:15")
    assert (forming1["open"], forming1["high"], forming1["low"], forming1["close"]) == (
        100.0,
        105.0,
        100.0,
        102.0,
    )
    assert forming1["volume"] == 22.0
    assert forming1["ticks"] == 3
    # Same minute: the forming 5m bar mirrors the forming 1m bar.
    assert agg.forming_5m("AAA")["close"] == 102.0

    rolled = agg.update(_tick(hms="09:16:10", ltp=108.0, ltq=3.0))
    assert rolled is not None
    assert rolled["ts"] == _ts(DAY, "09:15")
    assert (rolled["open"], rolled["high"], rolled["low"], rolled["close"]) == (
        100.0,
        105.0,
        100.0,
        102.0,
    )
    assert rolled["volume"] == 22.0
    assert [b["ts"] for b in closed] == [_ts(DAY, "09:15")]
    assert closed[0]["close"] == 102.0

    forming1 = agg.forming_1m("AAA")
    assert forming1["ts"] == _ts(DAY, "09:16")
    assert forming1["open"] == 108.0 and forming1["close"] == 108.0
    assert agg.closed_1m_bars("AAA")[0]["close"] == 102.0

    # Forming 5m folds closed 1m (09:15) + forming 1m (09:16) into one bin.
    bar5 = agg.forming_5m("AAA")
    assert bar5["ts"] == _ts(DAY, "09:15")
    assert (bar5["open"], bar5["high"], bar5["low"], bar5["close"]) == (
        100.0,
        108.0,
        100.0,
        108.0,
    )
    assert bar5["volume"] == 25.0


def test_aggregator_volume_sums_ltq_not_volume_field():
    agg = ProvisionalAggregator()
    agg.update(_tick(hms="09:15:05", ltp=100.0, ltq=10.0, volume=999.0))
    agg.update({"symbol": "AAA", "ltp": 101.0, "ltt": _epoch(DAY, "09:15:20"), "volume": 4.0})
    # ltq wins when both present; volume-only ticks still contribute.
    assert agg.forming_1m("AAA")["volume"] == 14.0


def test_normalize_iso_ltpc_and_feads_shapes():
    # ISO ltt with IST offset.
    tick = normalize_tick(
        {"symbol": "aaa", "ltp": "101.5", "ltt": "2026-12-15T09:15:05+05:30", "ltq": 3}
    )
    assert tick is not None
    assert tick["symbol"] == "AAA" and tick["ltp"] == 101.5 and tick["ltq"] == 3.0
    assert tick["dt"] == datetime(2026, 12, 15, 3, 45, 5, tzinfo=ZoneInfo("UTC"))

    # live_stream price-event shape (ts instead of ltt).
    tick = normalize_tick(
        {"type": "price", "symbol": "BBB", "ltp": 55.0, "ltq": 2, "ts": _epoch(DAY, "09:15:05")}
    )
    assert tick is not None and tick["symbol"] == "BBB"

    # Raw ltpc feed + whole streamer message (symbol from instrument key).
    msg = {
        "currentTs": _epoch(DAY, "09:15:05"),
        "feeds": {
            "NSE_EQ|INE000A01010|RELIANCE": {"ltpc": {"ltp": 2500.0, "ltq": 12}},
            "NSE_EQ|INE001A01010|TCS": {"ltpc": {"ltp": 4000.0, "ltq": 1, "ltt": _epoch(DAY, "09:15:06")}},
        },
    }
    ticks = normalize_ticks(msg)
    assert [t["symbol"] for t in ticks] == ["RELIANCE", "TCS"]
    assert ticks[0]["dt"].timestamp() == _epoch(DAY, "09:15:05")  # currentTs fallback

    agg = ProvisionalAggregator()
    agg.update(msg)
    assert agg.forming_1m("RELIANCE")["close"] == 2500.0
    assert agg.forming_1m("TCS")["volume"] == 1.0


def test_stale_tick_in_earlier_minute_ignored():
    agg = ProvisionalAggregator()
    agg.update(_tick(hms="09:16:05", ltp=100.0))
    assert agg.update(_tick(hms="09:15:05", ltp=50.0)) is None
    assert agg.forming_1m("AAA")["close"] == 100.0
    assert agg.closed_1m_bars("AAA") == []


# ---------------------------------------------------------------------------
# Provisional engine: throttling, flag, sink, retraction
# ---------------------------------------------------------------------------


def test_provisional_throttling_one_detect_per_minute():
    detect = _CountingDetect()
    sink_calls = []
    engine = _engine(
        detect=detect, sink=lambda hits, sym, tf: sink_calls.append((list(hits), sym, tf))
    )

    engine.on_tick(_tick(hms="09:15:05", ltp=100.0, ltq=10.0))
    engine.on_tick(_tick(hms="09:15:20", ltp=110.0, ltq=10.0))
    engine.on_tick(_tick(hms="09:15:45", ltp=105.0, ltq=10.0))
    assert detect.calls == [("5m", "AAA", 61)]  # 60 seeded + forming bar
    assert len(sink_calls) == 1

    # The pass ran on the first tick, so its frame carries that tick's
    # forming bar (later same-minute ticks are throttled out of detection).
    last = detect.frames[-1].iloc[-1]
    assert detect.frames[-1].index[-1] == _ts(DAY, "09:15")
    assert (last["open"], last["high"], last["low"], last["close"], last["volume"]) == (
        100.0,
        100.0,
        100.0,
        100.0,
        10.0,
    )

    engine.on_tick(_tick(hms="09:16:05", ltp=120.0, ltq=5.0))
    assert len(detect.calls) == 2
    # The 09:16 pass folds the closed 09:15 1m bar (all three ticks: high
    # 110, close 105, volume 30) plus the forming 1m tick into the 5m bar.
    last = detect.frames[-1].iloc[-1]
    assert (last["open"], last["high"], last["low"], last["close"], last["volume"]) == (
        100.0,
        120.0,
        100.0,
        120.0,
        35.0,
    )
    engine.on_tick(_tick(hms="09:16:50", ltp=90.0, ltq=5.0))
    assert len(detect.calls) == 2  # still throttled inside 09:16
    assert len(sink_calls) == 2
    assert detect.frames[-1].iloc[-1]["close"] == 120.0  # not the :50 tick


def test_provisional_flag_and_enrichment_on_hits():
    detect = _CountingDetect(
        hits=[_FakeHit(), {"pattern_id": "dict_hit", "confidence": 42.0}]
    )
    sink_calls = []
    engine = _engine(
        detect=detect, sink=lambda hits, sym, tf: sink_calls.append((list(hits), sym, tf))
    )

    hits = engine.on_tick(_tick())
    assert [h["pattern_id"] for h in hits] == ["fake_pattern", "dict_hit"]
    assert all(h["provisional"] is True for h in hits)
    assert all(h["symbol"] == "AAA" and h["timeframe"] == "5m" for h in hits)
    assert sink_calls == [(hits, "AAA", "5m")]


def test_sink_exception_swallowed():
    attempts = []

    def bad_sink(hits, sym, tf):
        attempts.append(sym)
        raise RuntimeError("sink down")

    detect = _CountingDetect()
    engine = _engine(detect=detect, sink=bad_sink)
    hits = engine.on_tick(_tick(hms="09:15:05"))
    assert len(hits) == 1
    hits = engine.on_tick(_tick(hms="09:16:05", ltp=101.0))
    assert len(hits) == 1
    assert attempts == ["AAA", "AAA"]
    assert len(detect.calls) == 2


def test_retraction_when_pattern_vanishes_inside_forming_bin():
    state = {"present": True}
    detect = _CountingDetect(
        hits=lambda tf, sym: [_FakeHit()] if state["present"] else []
    )
    sink_calls, retract_calls = [], []
    engine = _engine(
        detect=detect,
        sink=lambda hits, sym, tf: sink_calls.append((list(hits), sym, tf)),
        sink_retract=lambda hits, sym, tf: retract_calls.append((list(hits), sym, tf)),
    )

    engine.on_tick(_tick(hms="09:15:05", ltp=100.0))
    assert len(sink_calls) == 1 and sink_calls[0][0][0]["pattern_id"] == "fake_pattern"
    assert engine.provisional_identities("AAA") == [
        ("AAA", "fake_pattern", "2026-12-15 09:15")
    ]

    state["present"] = False
    engine.on_tick(_tick(hms="09:16:05", ltp=101.0))  # same 09:15 5m bin
    assert len(retract_calls) == 1
    retracted, sym, tf = retract_calls[0]
    assert (sym, tf) == ("AAA", "5m")
    assert len(retracted) == 1
    assert retracted[0]["pattern_id"] == "fake_pattern"
    assert retracted[0]["provisional"] is True
    assert engine.provisional_identities("AAA") == []
    assert sink_calls[-1][0] == []  # empty pass still sinked (documented)

    engine.on_tick(_tick(hms="09:17:05", ltp=102.0))
    assert len(retract_calls) == 1  # no repeat retraction

    state["present"] = True
    engine.on_tick(_tick(hms="09:18:05", ltp=103.0))
    assert len(retract_calls) == 1
    assert sink_calls[-1][0][0]["pattern_id"] == "fake_pattern"  # re-emitted


def test_no_retraction_once_forming_bin_rolls_over():
    state = {"present": True}
    detect = _CountingDetect(
        hits=lambda tf, sym: [_FakeHit()] if state["present"] else []
    )
    retract_calls = []
    engine = _engine(
        detect=detect,
        sink_retract=lambda hits, sym, tf: retract_calls.append((list(hits), sym, tf)),
    )

    engine.on_tick(_tick(hms="09:19:05", ltp=100.0))  # bin 09:15
    state["present"] = False
    engine.on_tick(_tick(hms="09:20:05", ltp=100.0))  # new bin 09:20
    assert retract_calls == []  # aged out silently; closed-bar engine owns it now
    assert engine.provisional_identities("AAA") == []


def test_tier_gating_and_unknown_symbol_detect_nothing():
    detect = _CountingDetect()
    engine = _engine(detect=detect, tiers={"AAA": "T4", "BBB": "T0"})

    assert engine.on_tick(_tick(symbol="AAA")) == []  # T4 has no 5m
    assert engine.aggregator.forming_1m("AAA") is not None  # ticks still folded
    assert engine.on_tick(_tick(symbol="ZZZ")) == []  # unknown symbol
    assert detect.calls == []

    assert len(engine.on_tick(_tick(symbol="BBB"))) == 1
    assert detect.calls == [("5m", "BBB", 61)]


def test_invalid_ticks_ignored_and_never_raise():
    detect = _CountingDetect()
    engine = _engine(detect=detect)
    for bad in (
        None,
        {},
        {"symbol": "AAA"},
        {"symbol": "AAA", "ltp": "abc", "ltt": 1},
        {"symbol": "AAA", "ltp": -5.0, "ltt": _epoch(DAY, "09:15:05")},
        {"symbol": "AAA", "ltp": 100.0, "ltt": "not-a-date"},
        "garbage",
    ):
        assert engine.on_tick(bad) == []
    assert detect.calls == []
    assert engine.aggregator.symbols() == []
    assert engine.maybe_provisional("AAA") == []  # no ticks yet


def test_store_frame_failure_is_swallowed():
    class _BoomStore:
        def frame(self, symbol, tf):
            raise RuntimeError("store down")

    detect = _CountingDetect()
    engine = ProvisionalEngine(
        _BoomStore(), {"AAA": "T0"}, detect_fn=detect, sink=lambda *a: None
    )
    assert engine.on_tick(_tick()) == []
    assert detect.calls == []


# ---------------------------------------------------------------------------
# Tick heartbeat
# ---------------------------------------------------------------------------


def test_streamer_handle_tick_heartbeat(monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(live_ws.time, "monotonic", lambda: clock[0])
    handle = live_ws._StreamerHandle(None, None, [], {}, 10)

    assert handle.last_tick_at() is None
    assert handle.seconds_since_last_tick() is None  # never started
    handle._started_mono = 100.0  # as start() records
    handle._closed.clear()
    clock[0] = 130.0
    # No frame yet: measured from the connection start, not "healthy forever".
    assert handle.seconds_since_last_tick() == 30.0

    handle._on_message({"symbol": "AAA", "ltp": 100.0})  # a real tick
    assert handle.last_tick_monotonic() == 130.0
    assert handle.last_tick_at() is not None
    clock[0] = 145.0
    assert handle.seconds_since_last_tick() == 15.0
    assert handle.seconds_since_last_tick(now=160.0) == 30.0


def test_heartbeat_ignores_junk_frames(monkeypatch):
    """Only frames carrying a tick (or a recognized feed envelope) are liveness."""
    clock = [100.0]
    monkeypatch.setattr(live_ws.time, "monotonic", lambda: clock[0])
    handle = live_ws._StreamerHandle(None, None, [], {}, 10)
    handle._closed.clear()
    handle._started_mono = 100.0
    clock[0] = 130.0

    for junk in (
        {"junk": "frame"},
        {"symbol": "AAA"},  # no ltp
        {"feeds": "not-a-mapping"},
        "garbage",
    ):
        handle._on_message(junk, now=130.0)
    assert handle.last_tick_at() is None
    assert handle.seconds_since_last_tick(now=130.0) == 30.0  # still silent

    handle._on_message({"feeds": {}}, now=130.0)  # recognized envelope
    assert handle.last_tick_at() is not None
    clock[0] = 500.0
    # A real tick after a long junk-only stretch resets the window.
    handle._on_message({"symbol": "AAA", "ltp": 100.0}, now=500.0)
    assert handle.seconds_since_last_tick(now=560.0) == 60.0


# ---------------------------------------------------------------------------
# Factory
# ---------------------------------------------------------------------------


def test_factory_disabled_returns_none(monkeypatch):
    monkeypatch.delenv("PATTERN_LIVE_WS_PROVISIONAL", raising=False)
    store = _FakeStore(_seed_frame())
    assert live_ws_factory({"AAA": "T0"}, store, lambda *a: None, False) is None
    assert live_ws_factory({"AAA": "T0"}, store, lambda *a: None, enabled=None) is None
    assert live_ws.get_live_ws_engine() is None


def test_factory_enabled_missing_sdk_returns_none_no_raise(monkeypatch):
    # Simulate an uninstalled SDK: `import upstox_client` inside
    # _start_streamer must fail soft to None (the SDK is installed in the
    # dev venv, so a bare factory call would otherwise proceed).
    monkeypatch.setitem(sys.modules, "upstox_client", None)
    store = _FakeStore(_seed_frame())
    result = live_ws_factory({"AAA": "T0"}, store, lambda *a: None, True)
    assert result is None
    assert live_ws.get_live_ws_engine() is None  # failure is not cached


def test_factory_enabled_singleton_with_fake_streamer(monkeypatch):
    starts = []

    class _FakeHandle:
        def __init__(self):
            self.stopped = False

        def start(self):
            starts.append("start")
            return True

        def stop(self):
            self.stopped = True

        def is_running(self):
            return not self.stopped

    handle = _FakeHandle()

    def fake_start_streamer(engine, **kwargs):
        starts.append("starter")
        return handle

    monkeypatch.setattr(live_ws, "_start_streamer", fake_start_streamer)
    store = _FakeStore(_seed_frame())
    sink = lambda hits, sym, tf: None  # noqa: E731

    first = live_ws_factory({"AAA": "T0"}, store, sink, True)
    second = live_ws_factory({"AAA": "T0"}, store, sink, True)
    assert first is not None and second is first  # one process-wide engine
    assert starts == ["starter"]  # streamer constructed exactly once
    assert first.is_running() is True

    first.stop()
    assert handle.stopped is True
    assert live_ws.get_live_ws_engine() is None  # stop drops the singleton


# ---------------------------------------------------------------------------
# Streamer reconnect / replay dedupe / backpressure
# ---------------------------------------------------------------------------


def _wait_until(predicate, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return predicate()


class _RecordingEngine:
    def __init__(self):
        self.ticks = []
        self._lock = threading.Lock()

    def on_tick(self, tick):
        with self._lock:
            self.ticks.append(tick)


class _FakeStreamer:
    """SDK-shaped fake: each ``connect`` runs the next scripted scenario."""

    def __init__(self, scripts=()):
        self.scripts = list(scripts)
        self.listeners: dict[str, list] = {}
        self.connects = 0
        self.disconnects = 0
        self.subscribed: list = []
        self.auto_reconnect_calls: list = []

    def on(self, event, callback):
        self.listeners.setdefault(event, []).append(callback)

    def emit(self, event, *args):
        for callback in list(self.listeners.get(event, [])):
            callback(*args)

    def connect(self):
        index = self.connects
        self.connects += 1
        if index < len(self.scripts):
            self.scripts[index](self)

    def disconnect(self):
        self.disconnects += 1

    def subscribe(self, keys, mode):
        self.subscribed.append((list(keys), mode))

    def auto_reconnect(self, enable, interval=1, retry_count=5):
        self.auto_reconnect_calls.append(enable)


def test_reconnect_after_mid_stream_drop_dedupes_replayed_frames(monkeypatch):
    """Socket drops mid-stream: the handle redials, and the replayed frame
    is not folded into the engine twice."""
    monkeypatch.setattr(live_ws, "_reconnect_delay", lambda attempt: 0.01)
    first = _tick(hms="09:15:05", ltp=100.0)
    second = _tick(hms="09:15:06", ltp=101.0)

    def drop_after_one(streamer):
        streamer.emit("open")
        streamer.emit("message", first)
        streamer.emit("close", 1006, "drop")

    def replay_then_new(streamer):
        streamer.emit("open")
        streamer.emit("message", first)  # replayed frame from before the drop
        streamer.emit("message", second)

    streamer = _FakeStreamer([drop_after_one, replay_then_new])
    engine = _RecordingEngine()
    handle = live_ws._StreamerHandle(engine, streamer, ["k"], {"k": "AAA"}, 100)
    handle.start()
    try:
        assert _wait_until(lambda: len(engine.ticks) >= 2)
    finally:
        handle.stop()

    assert streamer.connects >= 2
    assert [t["ltp"] for t in engine.ticks] == [100.0, 101.0]
    stats = handle.stats()
    assert stats["dropped_duplicate"] == 1
    assert stats["reconnect_attempts"] >= 1
    assert streamer.auto_reconnect_calls == [False]  # one supervisor only


def test_reconnect_delay_is_bounded_jittered_and_grows():
    cap = live_ws._RECONNECT_MAX_SEC
    early = [live_ws._reconnect_delay(1) for _ in range(40)]
    late = [live_ws._reconnect_delay(20) for _ in range(40)]
    assert all(0.0 <= d <= cap for d in early + late)
    assert max(early) < min(late)  # exponential growth between attempts
    assert all(cap * (1 - live_ws._RECONNECT_JITTER) <= d <= cap for d in late)
    assert len(set(late)) > 1  # jitter, not a fixed interval


def test_junk_frames_are_dropped_not_queued():
    handle = live_ws._StreamerHandle(None, None, [], {}, 10)
    handle._closed.clear()
    for junk in (
        {"junk": 1},
        "garbage",
        {"symbol": "AAA"},  # no ltp
        {"feeds": "not-a-mapping"},
        {"symbol": "AAA", "ltp": "abc", "ltt": 1},
    ):
        handle._on_message(junk, now=1.0)
    assert handle._queue.empty()
    assert handle.stats()["queued"] == 0
    assert handle.last_tick_at() is None


def test_slow_consumer_queue_is_bounded_and_counts_drops():
    handle = live_ws._StreamerHandle(None, None, [], {}, 2)
    handle._closed.clear()
    base = _epoch(DAY, "09:15:05")
    for i in range(10):
        handle._on_message(
            {"symbol": "AAA", "ltp": 100.0 + i, "ltt": base + i}, now=1.0
        )
    stats = handle.stats()
    assert stats["queue_size"] == 2
    assert stats["queue_maxsize"] == 2
    assert stats["dropped_full"] == 8


def test_zero_queue_maxsize_is_still_bounded():
    handle = live_ws._StreamerHandle(None, None, [], {}, 0)
    assert handle._queue.maxsize >= 1


def test_replay_dedupe_cache_is_bounded():
    handle = live_ws._StreamerHandle(None, None, [], {}, 10)
    base = _epoch(DAY, "09:15:05")
    for i in range(live_ws._DEDUPE_MAX + 25):
        tick = {
            "symbol": "AAA",
            "dt": datetime.fromtimestamp(base + i, tz=timezone.utc),
            "ltp": 100.0,
            "ltq": 1.0,
            "volume": None,
        }
        assert handle._is_replayed(tick) is False
    assert len(handle._seen_ticks) == live_ws._DEDUPE_MAX


def test_stop_interrupts_reconnect_backoff(monkeypatch):
    monkeypatch.setattr(live_ws, "_reconnect_delay", lambda attempt: 60.0)

    def drop(streamer):
        streamer.emit("close", 1006, "drop")

    streamer = _FakeStreamer([drop])
    handle = live_ws._StreamerHandle(None, streamer, [], {}, 10)
    handle.start()
    assert _wait_until(
        lambda: streamer.connects >= 1
        and handle.stats()["reconnect_attempts"] >= 1
    )
    started = time.monotonic()
    handle.stop()
    assert time.monotonic() - started < 2.0
