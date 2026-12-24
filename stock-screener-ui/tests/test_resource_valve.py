"""MemoryValve: one latched warning + shed per RSS high-water episode."""

import json

import pytest

from api.resource_valve import (
    CHECK_INTERVAL_SEC_ENV,
    COOLDOWN_SEC_ENV,
    MemoryValve,
    ShedTarget,
    WARN_MB_ENV,
    inventory,
)

pytestmark = pytest.mark.unit


class _Clock:
    def __init__(self, now: float = 1000.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def _target(name="demo", entries=3, nbytes=None, calls=None, error=None):
    calls = [] if calls is None else calls

    def clear():
        calls.append(name)
        if error is not None:
            raise error

    def stats():
        return {"entries": entries, "bytes": nbytes}

    return ShedTarget(name, clear, stats), calls


def test_disabled_when_threshold_is_zero():
    target, calls = _target()
    valve = MemoryValve(0, targets=[target])
    assert valve.enabled is False
    assert valve.observe(9999) is None
    assert calls == []


def test_below_threshold_does_nothing():
    target, calls = _target()
    valve = MemoryValve(1500, targets=[target], clock=_Clock())
    assert valve.observe(1499.9) is None
    assert calls == []


def test_above_threshold_warns_once_and_sheds_once():
    target, calls = _target(entries=4, nbytes=2048)
    valve = MemoryValve(1500, targets=[target], clock=_Clock())

    event = valve.observe(1600)

    assert event["event"] == "memory_high_water"
    assert event["rss_mb"] == 1600
    assert event["threshold_mb"] == 1500
    assert event["caches"] == [{"name": "demo", "entries": 4, "bytes": 2048}]
    assert event["shed"] == {"demo": {"entries": 4, "bytes": 2048}}
    assert event["errors"] == {}
    assert calls == ["demo"]

    # Still above the line: latched, so not every tick warns/sheds again.
    assert valve.observe(1700) is None
    assert calls == ["demo"]


def test_threshold_is_inclusive():
    target, calls = _target()
    valve = MemoryValve(1500, targets=[target], clock=_Clock())
    assert valve.observe(1500) is not None
    assert calls == ["demo"]


def test_recovery_below_threshold_rearms():
    clock = _Clock()
    target, calls = _target()
    valve = MemoryValve(1500, cooldown_sec=0, targets=[target], clock=clock)

    assert valve.observe(1600) is not None
    assert valve.observe(1600) is None
    assert valve.observe(1400) is None  # recovery re-arms
    assert valve.observe(1600) is not None
    assert calls == ["demo", "demo"]


def test_cooldown_throttles_a_fast_recross():
    clock = _Clock()
    target, calls = _target()
    valve = MemoryValve(1500, cooldown_sec=60, targets=[target], clock=clock)

    assert valve.observe(1600) is not None
    valve.observe(1400)  # re-armed ...
    assert valve.observe(1600) is None  # ... but the cooldown still holds
    clock.advance(60)
    assert valve.observe(1600) is not None
    assert calls == ["demo", "demo"]


def test_broken_clear_hook_does_not_stop_the_others():
    bad, _ = _target("bad", error=RuntimeError("nope"))
    good, calls = _target("good")
    valve = MemoryValve(1500, targets=[bad, good], clock=_Clock())

    event = valve.observe(1600)

    assert event["errors"] == {"bad": "RuntimeError: nope"}
    assert event["shed"] == {"good": {"entries": 3, "bytes": None}}
    assert calls == ["good"]


def test_empty_cache_is_not_cleared():
    target, calls = _target(entries=0)
    valve = MemoryValve(1500, targets=[target], clock=_Clock())

    event = valve.observe(1600)

    assert calls == []
    assert event["shed"] == {}
    assert event["caches"] == []


def test_target_without_stats_is_shed():
    calls = []
    target = ShedTarget("blind", lambda: calls.append("blind"))
    valve = MemoryValve(1500, targets=[target], clock=_Clock())

    event = valve.observe(1600)

    assert calls == ["blind"]
    assert event["caches"] == [{"name": "blind", "entries": None, "bytes": None}]
    assert event["shed"] == {"blind": {"entries": None, "bytes": None}}


def test_a_failing_stats_probe_never_blocks_the_shed():
    calls = []

    def stats():
        raise ValueError("gone")

    target = ShedTarget("flaky", lambda: calls.append("flaky"), stats)
    valve = MemoryValve(1500, targets=[target], clock=_Clock())

    event = valve.observe(1600)

    assert calls == ["flaky"]
    assert event["shed"] == {"flaky": {"entries": None, "bytes": None}}


def test_warning_payload_sorts_biggest_first_and_is_json_safe():
    small, _ = _target("small", entries=2)
    big, _ = _target("big", entries=1, nbytes=10_000_000)
    valve = MemoryValve(1500, targets=[small, big], clock=_Clock())

    event = valve.observe(1600)

    assert [item["name"] for item in event["caches"]] == ["big", "small"]
    assert json.loads(json.dumps(event)) == event


def test_inventory_reports_without_clearing():
    target, calls = _target(entries=5, nbytes=123)
    assert inventory([target]) == [{"name": "demo", "entries": 5, "bytes": 123}]
    assert calls == []


def test_from_env_reads_knobs(monkeypatch):
    monkeypatch.setenv(WARN_MB_ENV, "1800")
    monkeypatch.setenv(COOLDOWN_SEC_ENV, "45")
    valve = MemoryValve.from_env(targets=[])
    assert valve.warn_mb == 1800
    assert valve.cooldown_sec == 45
    assert valve.enabled is True


def test_from_env_falls_back_on_bad_values(monkeypatch):
    monkeypatch.setenv(WARN_MB_ENV, "not-a-number")
    monkeypatch.setenv(COOLDOWN_SEC_ENV, "")
    valve = MemoryValve.from_env(targets=[])
    assert valve.warn_mb == 0
    assert valve.cooldown_sec == 300
    assert valve.enabled is False


def test_check_interval_uses_the_shortest_cadence(monkeypatch):
    monkeypatch.delenv(CHECK_INTERVAL_SEC_ENV, raising=False)
    assert MemoryValve(1500, targets=[]).check_interval_sec(300) == 30
    assert MemoryValve(1500, targets=[]).check_interval_sec(5) == 5
    assert MemoryValve(0, targets=[]).check_interval_sec(300) == 300
    assert MemoryValve(0, targets=[]).check_interval_sec(0) == 0
