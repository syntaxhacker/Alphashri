"""Tests for the dev live-feed simulation (scripts/dev/simulate_live_feed.py).

Covers the bar-loading / tick-merging / tier-gating / dispatch-and-sink logic
with the REAL ``RingStore`` + ``LiveEngine`` and an injected detector -- no
sleeps, no DB, no API server.
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timedelta, timezone

import pytest

from scripts.dev import simulate_live_feed as sim

# PR CI selects `unit and not slow`; every test here is a pure in-memory unit.
pytestmark = pytest.mark.unit


def _bar(ts: datetime, close: float = 100.0) -> dict:
    return {
        "ts": ts,
        "open": close,
        "high": close + 1,
        "low": close - 1,
        "close": close,
        "volume": 10.0,
    }


def _bars(count: int, start: datetime | None = None) -> list[dict]:
    start = start or datetime(2026, 12, 23, 3, 45, tzinfo=timezone.utc)  # 09:15 IST
    return [_bar(start + timedelta(minutes=i), 100.0 + i) for i in range(count)]


def _write_payload(tmp_path, symbol: str, bars: list[dict]):
    path = tmp_path / f"bars-{symbol}.json"
    path.write_text(
        json.dumps(
            {
                "symbol": symbol,
                "candles": [
                    {
                        "t": bar["ts"].isoformat(),
                        "o": bar["open"],
                        "h": bar["high"],
                        "l": bar["low"],
                        "c": bar["close"],
                        "v": bar["volume"],
                    }
                    for bar in bars
                ],
            }
        )
    )
    return path


def test_load_bars_series_uses_payload_symbol_and_sorts(tmp_path):
    bars = _bars(3)
    path = _write_payload(tmp_path, "jiofin", list(reversed(bars)))
    series = sim.load_bars_series([str(path)])
    assert list(series) == ["JIOFIN"]
    assert [bar["ts"] for bar in series["JIOFIN"]] == [bar["ts"] for bar in bars]


def test_load_bars_series_explicit_symbol_wins(tmp_path):
    path = _write_payload(tmp_path, "PAYLOAD", _bars(2))
    series = sim.load_bars_series([f"OVERRIDE={path}"])
    assert list(series) == ["OVERRIDE"]


def test_merge_ticks_groups_one_minute_across_symbols():
    t0 = datetime(2026, 12, 23, 4, 0, tzinfo=timezone.utc)
    t1 = t0 + timedelta(minutes=1)
    series = {
        "BBB": [_bar(t0), _bar(t1)],
        "AAA": [_bar(t0)],
    }
    ticks = sim.merge_ticks(series)
    assert [[symbol for symbol, _bar_ in tick] for tick in ticks] == [
        ["AAA", "BBB"],
        ["BBB"],
    ]


def test_tail_ticks_keeps_the_last_n():
    ticks = [[("A", {})], [("A", {})], [("A", {})]]
    assert sim.tail_ticks(ticks, 2) == ticks[-2:]
    assert sim.tail_ticks(ticks, None) == ticks


def test_build_tiers_uses_assign_tiers_and_tier_timeframes():
    from chart_patterns.live import TIER_TIMEFRAMES

    tiers = sim.build_tiers(["aaa", "BBB"], "T2")
    assert tiers == {"AAA": "T2", "BBB": "T2"}
    assert "5m" in TIER_TIMEFRAMES["T2"]  # detection allowed on replayed 5m bars
    assert sim.build_tiers(["AAA"], "T4") == {"AAA": "T4"}
    with pytest.raises(ValueError):
        sim.build_tiers(["AAA"], "T9")


def _engine_with_detector(tier="T0", sink=None, calls=None):
    def detect(frame, tf, symbol):
        if calls is not None:
            calls.append((symbol, tf, len(frame)))
        return [
            {
                "symbol": symbol,
                "timeframe": tf,
                "pattern_id": "test_pattern",
                "pattern_name": "Test Pattern",
                "direction": "bullish",
                "start_date": "2026-12-23 09:15",
            }
        ]

    return sim.build_engine(
        ["AAA"], tier=tier, detect_fn=detect, hit_sink=sink
    )


def test_feed_bars_appends_then_dispatches_once_per_closed_tf():
    buffer: list = []
    persisted: list[tuple[str, list[dict]]] = []
    calls: list[tuple[str, str, int]] = []
    engine, store, _tiers = _engine_with_detector(
        sink=sim.make_hit_sink(buffer), calls=calls
    )
    ticks = sim.merge_ticks({"AAA": _bars(305)})
    sleeps: list[float] = []
    reports = sim.feed_bars(
        engine,
        buffer,
        ticks,
        interval=1.5,
        warmup_bars=2,
        persist=lambda tf, hits, log: persisted.append((tf, hits)) or len(hits),
        sleep_fn=sleeps.append,
    )
    # 5m bars close every 5th minute and detection needs min_bars (60) in the
    # 5m ring: only the closes at ring lengths 60 and 61 detect.
    assert calls == [("AAA", "5m", 60), ("AAA", "5m", 61)]
    assert len(persisted) == 2
    assert persisted[0][0] == "5m"
    assert ("AAA", "5m") in reports[299].closed
    assert reports[299].detected == 1
    assert reports[299].saved == 1
    assert buffer == []  # flushed through the sink every dispatch
    # Paced only after the warmup ticks.
    assert sleeps == [1.5] * (len(ticks) - 2)
    assert store.has("AAA", "5m")


def test_feed_bars_warmup_feeds_back_to_back():
    buffer: list = []
    engine, _store, _tiers = _engine_with_detector(sink=sim.make_hit_sink(buffer))
    sleeps: list[float] = []
    sim.feed_bars(
        engine,
        buffer,
        sim.merge_ticks({"AAA": _bars(10)}),
        interval=0.5,
        warmup_bars=10,
        persist=lambda tf, hits, log: 0,
        sleep_fn=sleeps.append,
    )
    assert sleeps == []


def test_feed_bars_zero_interval_never_sleeps():
    buffer: list = []
    engine, _store, _tiers = _engine_with_detector(sink=sim.make_hit_sink(buffer))
    sleeps: list[float] = []
    sim.feed_bars(
        engine,
        buffer,
        sim.merge_ticks({"AAA": _bars(10)}),
        interval=0,
        persist=lambda tf, hits, log: 0,
        sleep_fn=sleeps.append,
    )
    assert sleeps == []


def test_tier_without_5m_permission_never_detects():
    calls: list[tuple[str, str, int]] = []
    buffer: list = []
    engine, _store, _tiers = _engine_with_detector(
        tier="T4", sink=sim.make_hit_sink(buffer), calls=calls
    )
    reports = sim.feed_bars(
        engine,
        buffer,
        sim.merge_ticks({"AAA": _bars(305)}),
        interval=0,
        persist=lambda tf, hits, log: 0,
        sleep_fn=lambda _s: None,
    )
    assert calls == []
    # T4 may close 1h/1D bins, but never 5m -- and nothing reaches the detector.
    assert all(
        tf != "5m" for report in reports for _symbol, tf in report.closed
    )


def test_untiered_symbol_still_appends_but_never_detects():
    calls: list[tuple[str, str, int]] = []
    buffer: list = []
    engine, store, _tiers = _engine_with_detector(
        sink=sim.make_hit_sink(buffer), calls=calls
    )
    engine.tiers = {}  # symbol unknown to the engine
    reports = sim.feed_bars(
        engine,
        buffer,
        sim.merge_ticks({"AAA": _bars(10)}),
        interval=0,
        persist=lambda tf, hits, log: 0,
        sleep_fn=lambda _s: None,
    )
    assert calls == []
    assert all(not report.closed for report in reports)
    assert store.has("AAA", "1m")  # the append path still ran


def test_flush_hits_groups_by_timeframe_and_clears_buffer():
    buffer = [
        {"timeframe": "5m", "pattern_id": "a"},
        {"timeframe": "5m", "pattern_id": "b"},
        {"tf": "15m", "pattern_id": "c"},
        {"timeframe": "1D", "pattern_id": "d"},
        "garbage",
    ]
    persisted: list[tuple[str, list[dict]]] = []

    def persist(tf, hits, log_dir):
        persisted.append((tf, [hit["pattern_id"] for hit in hits]))
        return len(hits)

    saved = sim.flush_hits(buffer, persist=persist)
    assert saved == 4
    assert buffer == []
    assert persisted == [
        ("5m", ["a", "b"]),
        ("15m", ["c"]),
        ("1D", ["d"]),
    ]


def test_flush_hits_empty_buffer_is_a_noop():
    assert sim.flush_hits([], persist=lambda tf, hits, log: 1) == 0


def test_resolve_db_url_refuses_the_shared_dev_db(tmp_path):
    with pytest.raises(SystemExit):
        sim.resolve_db_url(str(sim.SHARED_DEV_DB))
    url = sim.resolve_db_url(str(tmp_path / "sim.db"))
    assert url == f"sqlite:///{tmp_path / 'sim.db'}"
    assert (tmp_path / "sim.db").parent.exists()


def test_resolve_db_url_requires_a_target(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    with pytest.raises(SystemExit):
        sim.resolve_db_url(None)


def test_configure_app_env_points_everything_private(tmp_path, monkeypatch):
    for key in (
        "DATABASE_URL",
        "ENVIRONMENT",
        "CI_MODE",
        "SKIP_ALEMBIC",
        "PATTERN_LIVE_ENABLED",
        "PATTERN_LIVE_LOG_DIR",
        "PORT",
    ):
        monkeypatch.delenv(key, raising=False)
    db_url = f"sqlite:///{tmp_path / 'sim.db'}"
    sim.configure_app_env(db_url, log_dir=tmp_path / "live", port=8899)
    assert os.environ["DATABASE_URL"] == db_url
    assert os.environ["ENVIRONMENT"] == "local"
    assert os.environ["CI_MODE"] == "1"
    # The app's own poller stays off: this simulation is the feed.
    assert os.environ["PATTERN_LIVE_ENABLED"] == "0"
    assert os.environ["PATTERN_LIVE_LOG_DIR"] == str(tmp_path / "live")
    assert os.environ["PORT"] == "8899"


def test_configure_app_env_live_starts_the_loop(tmp_path, monkeypatch):
    monkeypatch.delenv("PATTERN_LIVE_ENABLED", raising=False)
    monkeypatch.delenv("PATTERN_LIVE_DETECT_WORKERS", raising=False)
    db_url = f"sqlite:///{tmp_path / 'sim.db'}"
    sim.configure_app_env(db_url, log_dir=tmp_path / "live", live=True)
    assert os.environ["PATTERN_LIVE_ENABLED"] == "1"
    # Sequential detection: a forkserver pool adds nothing to a dev replay.
    assert os.environ["PATTERN_LIVE_DETECT_WORKERS"] == "0"
    sim.configure_app_env(db_url, log_dir=tmp_path / "live")
    assert os.environ["PATTERN_LIVE_ENABLED"] == "0"


# ---------------------------------------------------------------------------
# ReplaySource (serve --live): bar sequencing, clock, loop boundary, stubs
# ---------------------------------------------------------------------------

#: A Wednesday 09:15 IST session start.
_REPLAY_START = datetime(2026, 12, 23, 9, 15, tzinfo=sim.IST)


def _source(count: int = 12, warmup: int = 5, interval: float = 0.5):
    return sim.ReplaySource(
        {"AAA": _bars(count)},
        warmup=warmup,
        interval=interval,
        start=_REPLAY_START,
    )


def test_replay_source_stamps_bars_on_the_clock():
    source = _source(count=9, warmup=5)
    first = source.now()
    assert first == _REPLAY_START + timedelta(minutes=5)
    out = source.fetch_i1(["AAA"])
    assert out["AAA"]["live"] is None
    assert out["AAA"]["prev"]["ts"] == first.isoformat()
    assert out["AAA"]["prev"]["close"] == 105.0  # bars[warmup]
    assert source.now() == first + timedelta(minutes=1)


def test_replay_source_sequences_bars_and_cycles_the_tail():
    source = _source(count=9, warmup=5)  # tail = bars[5:9]
    closes = [source.fetch_i1(["AAA"])["AAA"]["prev"]["close"] for _ in range(6)]
    assert closes == [105.0, 106.0, 107.0, 108.0, 105.0, 106.0]
    assert source.passes == 0  # cycling the tail is not a session change


def test_replay_source_unknown_symbol_gets_no_bar():
    source = _source()
    out = source.fetch_i1(["AAA", "NOPE"])
    assert out["NOPE"] == {"live": None, "prev": None}
    assert out["AAA"]["prev"] is not None


def test_replay_source_rounds_warmup_up_to_five_minutes():
    source = sim.ReplaySource({"AAA": _bars(20)}, warmup=7, start=_REPLAY_START)
    assert source.warmup == 10
    assert source.now() == _REPLAY_START + timedelta(minutes=10)
    with pytest.raises(ValueError):
        sim.ReplaySource({"AAA": _bars(10)}, warmup=10, start=_REPLAY_START)


def test_replay_source_loops_at_session_end_on_a_forward_clock():
    source = _source(count=20, warmup=5)
    friday = datetime(2026, 12, 25, 15, 29, tzinfo=sim.IST)
    source._day = friday.date()
    source.clock = friday
    last_ts = source.fetch_i1(["AAA"])["AAA"]["prev"]["ts"]
    assert last_ts == friday.isoformat()
    # The next poll starts the next pass at Monday's open, cursor at warmup.
    out = source.fetch_i1(["AAA"])
    monday_open = datetime(2026, 12, 28, 9, 15, tzinfo=sim.IST)
    assert out["AAA"]["prev"]["ts"] == monday_open.isoformat()
    assert datetime.fromisoformat(last_ts) < monday_open  # never rewound
    assert out["AAA"]["prev"]["close"] == 105.0
    assert source.passes == 1


def test_replay_source_budget_and_gate_stubs():
    source = _source(interval=0.25)
    assert source.poll_allowed() is True
    assert source.budget_ok() is True
    assert source.budget_ok(70) is True
    assert min(source.budget_numbers()) >= 10**6
    assert source.sleep_sec(60) == 0.25
    assert source.assign_tiers("ignored", [], []) == {"AAA": "T0"}


def test_replay_source_tier_timeframes_follow_the_warmup():
    source = sim.ReplaySource({"AAA": _bars(400)}, warmup=300, start=_REPLAY_START)
    assert source.tier_timeframes()["T0"] == ("1m", "5m")
    short = sim.ReplaySource({"AAA": _bars(100)}, warmup=60, start=_REPLAY_START)
    assert short.tier_timeframes()["T0"] == ("1m",)


def test_bars_frame_warmup_is_capped_and_aligned_to_the_clock():
    import pandas as pd

    bars = _bars(10)
    assert len(sim._bars_frame(bars)) == 10
    align = datetime(2026, 12, 23, 9, 25, tzinfo=sim.IST)
    frame = sim._bars_frame(bars, warmup=6, align_end=align)
    assert len(frame) == 6
    assert list(frame.index) == list(
        pd.date_range(
            end=pd.Timestamp(align).tz_convert("UTC") - pd.Timedelta(minutes=1),
            periods=6,
            freq="1min",
        )
    )
