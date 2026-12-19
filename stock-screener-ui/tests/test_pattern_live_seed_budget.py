"""Budget-reserve guard for the chart-pattern live seeding pass.

The seed walk is background work on the shared ``api`` Upstox consumer slice;
``_pattern_live_seed_budget_ok`` pauses it once remaining minute/30-min
budget drops below the reserve kept for scans and interactive chart reads.
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _clean_budget_env(monkeypatch):
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.delenv("PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT", raising=False)
    import api_server_fastapi as srv

    srv._reset_pattern_seed_log_state()
    yield
    srv._reset_pattern_seed_log_state()


def _clear_test_bypass(monkeypatch):
    """pytest sets PYTEST_CURRENT_TEST in pytest_runtest_call, after fixtures."""
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.delenv("CI", raising=False)


def _patch_limiter(monkeypatch, *, minute, thirty, minute_cap=120, thirty_cap=900):
    from upstox_trader import rate_limiter as rlmod

    instances: list = []

    class FakeLimiter:
        def __init__(self, redis_client=None, consumer=None):
            self.redis_client = redis_client
            self.consumer = consumer
            instances.append(self)

        def remaining_minute_budget(self, consumer=None):
            return minute

        def remaining_30min_budget(self, consumer=None):
            return thirty

    monkeypatch.setattr(rlmod, "UpstoxRateLimiter", FakeLimiter)
    monkeypatch.setattr(rlmod, "resolve_consumer_cap", lambda consumer: minute_cap)
    monkeypatch.setattr(
        rlmod, "resolve_consumer_30min_cap", lambda consumer: thirty_cap
    )
    return instances


def test_budget_ok_true_when_both_budgets_at_or_above_reserve(monkeypatch):
    import api_server_fastapi as srv

    _clear_test_bypass(monkeypatch)
    instances = _patch_limiter(monkeypatch, minute=84, thirty=630)  # 70% of 120/900
    assert srv._pattern_live_seed_budget_ok() is True
    assert len(instances) == 1
    assert instances[0].consumer == "api"

    _patch_limiter(monkeypatch, minute=120, thirty=900)
    assert srv._pattern_live_seed_budget_ok() is True


def test_budget_ok_false_when_either_budget_below_reserve(monkeypatch):
    import api_server_fastapi as srv

    _clear_test_bypass(monkeypatch)
    _patch_limiter(monkeypatch, minute=83, thirty=900)
    assert srv._pattern_live_seed_budget_ok() is False

    _patch_limiter(monkeypatch, minute=120, thirty=629)
    assert srv._pattern_live_seed_budget_ok() is False

    _patch_limiter(monkeypatch, minute=0, thirty=0)
    assert srv._pattern_live_seed_budget_ok() is False


def test_reserve_pct_env_clamped_and_invalid_falls_back(monkeypatch):
    import api_server_fastapi as srv

    _clear_test_bypass(monkeypatch)
    assert srv._pattern_live_seed_budget_reserve_pct() == 70
    monkeypatch.setenv("PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT", "banana")
    assert srv._pattern_live_seed_budget_reserve_pct() == 70
    monkeypatch.setenv("PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT", "-5")
    assert srv._pattern_live_seed_budget_reserve_pct() == 0
    monkeypatch.setenv("PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT", "150")
    assert srv._pattern_live_seed_budget_reserve_pct() == 95

    # 95% reserve of 120/900 => 114/855.
    _patch_limiter(monkeypatch, minute=114, thirty=855)
    assert srv._pattern_live_seed_budget_ok() is True
    _patch_limiter(monkeypatch, minute=113, thirty=855)
    assert srv._pattern_live_seed_budget_ok() is False


def test_budget_ok_bypasses_under_ci_or_pytest_env(monkeypatch):
    import api_server_fastapi as srv
    from upstox_trader import rate_limiter as rlmod

    def boom(*_a, **_k):
        raise AssertionError("limiter must not be probed under CI/pytest")

    monkeypatch.setattr(rlmod, "UpstoxRateLimiter", boom)
    monkeypatch.setattr(rlmod, "resolve_consumer_cap", boom)
    monkeypatch.setattr(rlmod, "resolve_consumer_30min_cap", boom)

    monkeypatch.setenv("PYTEST_CURRENT_TEST", "tests/test_x.py::test_y")
    assert srv._pattern_live_seed_budget_ok() is True
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.setenv("CI", "1")
    assert srv._pattern_live_seed_budget_ok() is True


def test_budget_ok_fails_open_on_probe_exception(monkeypatch):
    import api_server_fastapi as srv
    from upstox_trader import rate_limiter as rlmod

    _clear_test_bypass(monkeypatch)

    def boom(*_a, **_k):
        raise RuntimeError("redis exploded")

    monkeypatch.setattr(rlmod, "UpstoxRateLimiter", boom)
    assert srv._pattern_live_seed_budget_ok() is True

    monkeypatch.setattr(
        rlmod, "UpstoxRateLimiter", lambda *a, **k: type(
            "L", (), {
                "remaining_minute_budget": lambda self, consumer=None: 0,
                "remaining_30min_budget": lambda self, consumer=None: 0,
            }
        )()
    )
    monkeypatch.setattr(rlmod, "resolve_consumer_cap", boom)
    assert srv._pattern_live_seed_budget_ok() is True


def test_budget_ok_fails_open_on_import_error(monkeypatch):
    import api_server_fastapi as srv

    _clear_test_bypass(monkeypatch)
    monkeypatch.setitem(sys.modules, "upstox_trader.rate_limiter", None)
    assert srv._pattern_live_seed_budget_ok() is True


class _FakeStore:
    def __init__(self, present=()):
        self.present = set(present)
        self.has_calls: list = []
        self.seeded: list = []

    def has(self, sym, tf):
        self.has_calls.append((sym, tf))
        return (sym, tf) in self.present

    def seed(self, sym, tf, df=None):
        self.seeded.append((sym, tf))


class _FakeLiveMod:
    def __init__(self, result=True):
        self.result = result
        self.seed_calls: list = []

    def seed_from_fetch(self, store, symbol, tfs, fetch_fn, bars=None):
        self.seed_calls.append((symbol, list(tfs), bars))
        if not self.result:
            return False
        for tf in tfs:
            store.seed(symbol, tf)
        return True


_TIER_TFS = {"T0": ["15m"], "T1": ["1D"], "T2": ["1D"]}


@pytest.fixture
def fast_sleep(monkeypatch):
    import api_server_fastapi as srv

    mock_sleep = AsyncMock()
    monkeypatch.setattr(srv.asyncio, "sleep", mock_sleep)
    return mock_sleep


async def test_seed_pass_pauses_when_budget_guard_false(monkeypatch, fast_sleep, capsys):
    import api_server_fastapi as srv

    guard_calls: list = []

    def guard():
        guard_calls.append(1)
        return False

    monkeypatch.setattr(srv, "_pattern_live_seed_budget_ok", guard)
    live_mod = _FakeLiveMod()
    store = _FakeStore()
    seeded_done: set = set()
    tiers = {"AAA": "T0", "BBB": "T1", "CCC": "T2"}

    seeded, skipped = await srv._pattern_live_seed_pass(
        live_mod, store, lambda *_a, **_k: None, _TIER_TFS, tiers,
        seeded_done=seeded_done,
    )

    assert (seeded, skipped) == (0, 0)
    assert live_mod.seed_calls == []
    assert guard_calls == [1]  # broke out on the first pending symbol
    assert seeded_done == set()
    assert "seed paused: api budget reserve reached" in capsys.readouterr().out
    fast_sleep.assert_not_awaited()


async def test_seed_pause_log_is_deduped_across_passes(monkeypatch, fast_sleep, capsys):
    """The periodic rescan must not re-print the same pause every pass."""
    import api_server_fastapi as srv

    monkeypatch.setattr(srv, "_pattern_live_seed_budget_ok", lambda: False)
    live_mod = _FakeLiveMod()
    store = _FakeStore()
    tiers = {"AAA": "T0"}

    for _ in range(3):
        await srv._pattern_live_seed_pass(
            live_mod, store, lambda *_a, **_k: None, _TIER_TFS, tiers,
            seeded_done=set(),
        )

    out = capsys.readouterr().out
    assert out.count("seed paused: api budget reserve reached") == 1
    fast_sleep.assert_not_awaited()


async def test_seed_failure_log_is_deduped_across_passes(monkeypatch, fast_sleep, capsys):
    """The per-symbol retry line prints once per (symbol, pending set)."""
    import api_server_fastapi as srv

    monkeypatch.setattr(srv, "_pattern_live_seed_budget_ok", lambda: True)
    live_mod = _FakeLiveMod(result=False)
    store = _FakeStore()
    tiers = {"AAA": "T0"}

    for _ in range(3):
        await srv._pattern_live_seed_pass(
            live_mod, store, lambda *_a, **_k: None, _TIER_TFS, tiers,
            seeded_done=set(),
        )

    out = capsys.readouterr().out
    assert out.count("seed returned False") == 1


async def test_seed_pass_stops_midway_when_guard_turns_false(monkeypatch, fast_sleep):
    import api_server_fastapi as srv

    results = iter([True, False])

    monkeypatch.setattr(srv, "_pattern_live_seed_budget_ok", lambda: next(results))
    live_mod = _FakeLiveMod()
    store = _FakeStore()
    seeded_done: set = set()
    tiers = {"AAA": "T0", "BBB": "T1", "CCC": "T2"}

    seeded, skipped = await srv._pattern_live_seed_pass(
        live_mod, store, lambda *_a, **_k: None, _TIER_TFS, tiers,
        seeded_done=seeded_done,
    )

    assert [c[0] for c in live_mod.seed_calls] == ["AAA"]
    assert seeded == 1
    assert skipped == 0
    assert seeded_done == {"AAA"}


async def test_seed_pass_seeds_when_budget_guard_true(monkeypatch, fast_sleep):
    import api_server_fastapi as srv

    monkeypatch.setattr(srv, "_pattern_live_seed_budget_ok", lambda: True)
    live_mod = _FakeLiveMod()
    store = _FakeStore()
    seeded_done: set = set()
    tiers = {"AAA": "T0", "BBB": "T1", "CCC": "T2"}

    seeded, skipped = await srv._pattern_live_seed_pass(
        live_mod, store, lambda *_a, **_k: None, _TIER_TFS, tiers,
        seeded_done=seeded_done,
    )

    assert [c[0] for c in live_mod.seed_calls] == ["AAA", "BBB", "CCC"]
    assert [c[2] for c in live_mod.seed_calls] == [None, None, None]
    assert (seeded, skipped) == (3, 0)
    assert seeded_done == {"AAA", "BBB", "CCC"}


async def test_seed_pass_guard_not_called_for_already_seeded_symbol(monkeypatch, fast_sleep):
    import api_server_fastapi as srv

    guard_calls: list = []

    def guard():
        guard_calls.append(1)
        return False

    monkeypatch.setattr(srv, "_pattern_live_seed_budget_ok", guard)
    live_mod = _FakeLiveMod()
    store = _FakeStore(present={("AAA", "15m")})  # fully seeded already
    seeded_done: set = set()
    tiers = {"AAA": "T0", "BBB": "T1"}

    seeded, skipped = await srv._pattern_live_seed_pass(
        live_mod, store, lambda *_a, **_k: None, _TIER_TFS, tiers,
        seeded_done=seeded_done,
    )

    # AAA resolved without a budget check; BBB triggered the guard once.
    assert (seeded, skipped) == (0, 1)
    assert live_mod.seed_calls == []
    assert guard_calls == [1]
    assert seeded_done == {"AAA"}


async def test_seed_pass_cancelled_error_still_propagates(monkeypatch, fast_sleep):
    import api_server_fastapi as srv

    monkeypatch.setattr(srv, "_pattern_live_seed_budget_ok", lambda: True)

    class _CancellingLiveMod(_FakeLiveMod):
        def seed_from_fetch(self, store, symbol, tfs, fetch_fn, bars=None):
            raise asyncio.CancelledError()

    seeded_done: set = set()
    with pytest.raises(asyncio.CancelledError):
        await srv._pattern_live_seed_pass(
            _CancellingLiveMod(), _FakeStore(), lambda *_a, **_k: None,
            _TIER_TFS, {"AAA": "T0"}, seeded_done=seeded_done,
        )
    assert seeded_done == set()
