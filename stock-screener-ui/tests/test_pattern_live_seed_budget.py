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


def test_budget_slice_spends_headroom_above_live_reserve(monkeypatch):
    import api_server_fastapi as srv

    _clear_test_bypass(monkeypatch)
    _patch_limiter(monkeypatch, minute=120, thirty=900)
    # 70% reserve of 120/900 => 84/630; headroom is min(36, 270) = 36.
    assert srv._pattern_live_seed_budget_slice() == (36, None)


def test_budget_slice_throttles_between_global_and_live_reserve(monkeypatch):
    import api_server_fastapi as srv

    _clear_test_bypass(monkeypatch)
    # Below the 70% live reserve (84/630) but above the 50% global one (60/450).
    _patch_limiter(monkeypatch, minute=70, thirty=700)
    assert srv._pattern_live_seed_budget_slice() == (1, "live_seed_reserve")


def test_budget_slice_trickles_below_global_reserve(monkeypatch):
    import api_server_fastapi as srv

    _clear_test_bypass(monkeypatch)
    _patch_limiter(monkeypatch, minute=50, thirty=500)
    assert srv._pattern_live_seed_budget_slice() == (1, "api_budget_reserve")


def test_budget_slice_pauses_when_exhausted(monkeypatch):
    import api_server_fastapi as srv

    _clear_test_bypass(monkeypatch)
    _patch_limiter(monkeypatch, minute=0, thirty=0)
    assert srv._pattern_live_seed_budget_slice() == (0, "api_budget_exhausted")


def test_budget_slice_fails_open_under_ci_or_pytest(monkeypatch):
    import api_server_fastapi as srv

    assert srv._pattern_live_seed_budget_slice() == (None, None)
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.setenv("CI", "1")
    assert srv._pattern_live_seed_budget_slice() == (None, None)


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
        self.present.add((sym, tf))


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


@pytest.fixture
def pin_slice(monkeypatch):
    """Pin the per-pass budget slice; returns a setter."""
    import api_server_fastapi as srv

    state = {"slice": (None, None)}

    def set_slice(allowance, reason=None):
        state["slice"] = (allowance, reason)
        monkeypatch.setattr(srv, "_pattern_live_seed_budget_slice", lambda: state["slice"])

    set_slice(None, None)
    return set_slice


async def test_budget_limited_pass_seeds_t0_first(monkeypatch, fast_sleep, pin_slice):
    import api_server_fastapi as srv

    pin_slice(1, "live_seed_reserve")
    live_mod = _FakeLiveMod()
    store = _FakeStore()
    seeded_done: set = set()
    status: dict = {}
    tiers = {"BBB": "T2", "AAA": "T0", "CCC": "T1"}

    seeded, skipped = await srv._pattern_live_seed_pass(
        live_mod, store, lambda *_a, **_k: None, _TIER_TFS, tiers,
        seeded_done=seeded_done, status=status,
    )

    assert [c[0] for c in live_mod.seed_calls] == ["AAA"]
    assert (seeded, skipped) == (1, 0)
    assert seeded_done == {"AAA"}
    # Two symbols still miss a ring, and the pass reports why it stopped.
    assert status == {
        "budget_reason": "live_seed_reserve",
        "queue_depth": 2,
        "fetches": 1,
    }


async def test_seed_pass_makes_partial_progress_across_passes(monkeypatch, fast_sleep, pin_slice):
    import api_server_fastapi as srv

    pin_slice(1, "api_budget_reserve")
    live_mod = _FakeLiveMod()
    store = _FakeStore()
    seeded_done: set = set()
    tiers = {"AAA": "T0"}
    tier_tfs = {"T0": ["15m", "1D"]}

    status: dict = {}
    await srv._pattern_live_seed_pass(
        live_mod, store, lambda *_a, **_k: None, tier_tfs, tiers,
        seeded_done=seeded_done, status=status,
    )
    assert live_mod.seed_calls == [("AAA", ["15m"], None)]
    assert status["fetches"] == 1
    assert status["queue_depth"] == 1  # one TF still missing

    await srv._pattern_live_seed_pass(
        live_mod, store, lambda *_a, **_k: None, tier_tfs, tiers,
        seeded_done=seeded_done, status=status,
    )
    assert live_mod.seed_calls[-1] == ("AAA", ["1D"], None)
    assert status["queue_depth"] == 0
    assert status["budget_reason"] is None  # nothing left to seed


async def test_seed_pass_pauses_when_budget_exhausted(monkeypatch, fast_sleep, pin_slice, capsys):
    import api_server_fastapi as srv

    pin_slice(0, "api_budget_exhausted")
    live_mod = _FakeLiveMod()
    seeded_done: set = set()
    status: dict = {}

    seeded, skipped = await srv._pattern_live_seed_pass(
        live_mod, _FakeStore(), lambda *_a, **_k: None, _TIER_TFS,
        {"AAA": "T0", "BBB": "T1"}, seeded_done=seeded_done, status=status,
    )

    assert (seeded, skipped) == (0, 0)
    assert live_mod.seed_calls == []
    assert seeded_done == set()
    assert status["budget_reason"] == "api_budget_exhausted"
    assert status["queue_depth"] == 2
    assert "seed paused: api budget exhausted" in capsys.readouterr().out
    fast_sleep.assert_not_awaited()


async def test_seed_budget_log_is_deduped_across_passes(monkeypatch, fast_sleep, pin_slice, capsys):
    """The periodic rescan must not re-print the same throttle/pause every pass."""
    import api_server_fastapi as srv

    pin_slice(1, "live_seed_reserve")
    live_mod = _FakeLiveMod()
    store = _FakeStore()
    tiers = {"AAA": "T0", "BBB": "T1"}

    for _ in range(3):
        await srv._pattern_live_seed_pass(
            live_mod, store, lambda *_a, **_k: None, _TIER_TFS, tiers,
            seeded_done=set(),
        )

    out = capsys.readouterr().out
    assert out.count("seed throttled: live_seed_reserve") == 1


async def test_seed_failure_log_is_deduped_across_passes(monkeypatch, fast_sleep, pin_slice, capsys):
    """The per-symbol retry line prints once per (symbol, pending set)."""
    import api_server_fastapi as srv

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


async def test_seed_pass_seeds_when_slice_unlimited(monkeypatch, fast_sleep, pin_slice):
    import api_server_fastapi as srv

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


async def test_seed_pass_marks_seeded_symbol_without_spending_budget(monkeypatch, fast_sleep, pin_slice):
    import api_server_fastapi as srv

    pin_slice(0, "api_budget_exhausted")
    live_mod = _FakeLiveMod()
    store = _FakeStore(present={("AAA", "15m")})  # fully seeded already
    seeded_done: set = set()
    tiers = {"AAA": "T0", "BBB": "T1"}

    seeded, skipped = await srv._pattern_live_seed_pass(
        live_mod, store, lambda *_a, **_k: None, _TIER_TFS, tiers,
        seeded_done=seeded_done,
    )

    # AAA resolved without a budget check; BBB has no slice left.
    assert (seeded, skipped) == (0, 1)
    assert live_mod.seed_calls == []
    assert seeded_done == {"AAA"}


def test_seed_queue_orders_t0_to_t4_then_symbol():
    from api_server_fastapi import _pattern_live_seed_queue

    tiers = {"ZZZ": "T2", "BBB": "T4", "AAA": "T0", "CCC": "T1", "DDD": "T9", "EEE": "T0"}
    assert [sym for sym, _tier in _pattern_live_seed_queue(tiers)] == [
        "AAA", "EEE", "CCC", "ZZZ", "BBB", "DDD",
    ]
    # Failed symbols sort after every tier so they cannot hold the queue head.
    assert [sym for sym, _tier in _pattern_live_seed_queue(tiers, deprioritize={"AAA"})] == [
        "EEE", "CCC", "ZZZ", "BBB", "DDD", "AAA",
    ]
    # Active patterns use the same shared order as polling; a failed active
    # symbol still rotates behind every non-deferred symbol.
    assert [sym for sym, _tier in _pattern_live_seed_queue(
        tiers, deprioritize={"DDD"}, priority=("DDD", "BBB")
    )] == ["AAA", "EEE", "BBB", "CCC", "ZZZ", "DDD"]
    assert _pattern_live_seed_queue({}) == []


async def test_failed_symbol_rotates_behind_queue(monkeypatch, fast_sleep, pin_slice):
    import api_server_fastapi as srv

    pin_slice(1, "api_budget_reserve")
    live_mod = _FakeLiveMod(result=False)
    store = _FakeStore()
    retry: set = set()
    tiers = {"AAA": "T0", "BBB": "T0"}

    await srv._pattern_live_seed_pass(
        live_mod, store, lambda *_a, **_k: None, _TIER_TFS, tiers,
        seeded_done=set(), retry=retry,
    )
    assert retry == {"AAA"}

    live_mod.result = True  # AAA now succeeds too, but BBB is at the head
    for _ in range(2):
        await srv._pattern_live_seed_pass(
            live_mod, store, lambda *_a, **_k: None, _TIER_TFS, tiers,
            seeded_done=set(), retry=retry,
        )

    assert [c[0] for c in live_mod.seed_calls] == ["AAA", "BBB", "AAA"]
    assert retry == set()


async def test_seed_pass_cancelled_error_still_propagates(monkeypatch, fast_sleep, pin_slice):
    import api_server_fastapi as srv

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
