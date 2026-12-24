"""Offline simulation: the live seed queue drains across Upstox budget resets.

Production incident 2026-12-23: the Live Intraday seed queue sat paused on
``api_budget_exhausted`` with 3,651 symbols queued until the api consumer's
minute/30-min windows reset. These tests drive ``_pattern_live_seed_pass`` over
a 3,651-symbol T0..T4 universe with a fake api-consumer budget (production
caps 120/min and 900/30 min, the 70% live-seed reserve), a fake ring store and
no sleeps, network or Redis:

* an exhausted budget fetches nothing and reports the pause reason;
* a reset drains exactly the budget slice, highest tier first, and reports
  what still limits it (the live-seed reserve) while the queue is deep;
* re-exhausting mid-drain pauses again, and the next reset resumes at the same
  head without losing or re-fetching the remainder;
* resetting every pass drains all 3,651 symbols exactly once in priority order;
* multi-TF tiers finish a symbol's timeframes across passes (partial seeds),
  and a failing symbol rotates behind the queue instead of starving it;
* after every pass ``seeded + queued == total``: a partially seeded symbol is
  queued, never also counted as seeded.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

pytestmark = pytest.mark.unit

_MINUTE_CAP = 120
_THIRTY_CAP = 900
_UNIVERSE = 3651
_TIER_LABELS = ("T0", "T1", "T2", "T3", "T4")
#: The api slice at full budget holds 36 requests above the 70% live reserve:
#: min(120 - 120*0.7, 900 - 900*0.7).
_FULL_SLICE = 36
#: One TF per tier keeps "one fetch == one fully drained symbol" exact.
_ONE_TF = {tier: ["1D"] for tier in _TIER_LABELS}


class _SimBudget:
    """The api consumer's shared minute/30-min windows (production caps)."""

    def __init__(self, minute: int = 0, thirty: int = 0):
        self.minute = minute
        self.thirty = thirty
        self.spent = 0
        self.overdraws = 0

    def reset(self, minute: int = _MINUTE_CAP, thirty: int = _THIRTY_CAP) -> None:
        self.minute = minute
        self.thirty = thirty

    def spend(self) -> None:
        if self.minute <= 0 or self.thirty <= 0:
            self.overdraws += 1
            raise RuntimeError("seed pass over-drew the api budget")
        self.minute -= 1
        self.thirty -= 1
        self.spent += 1


class _SimStore:
    """Ring store keyed by ``(symbol, tf)``; records duplicate seeds."""

    def __init__(self):
        self.rings: set[tuple[str, str]] = set()
        self.seed_log: list[tuple[str, str]] = []
        self.duplicates: list[tuple[str, str]] = []

    def has(self, symbol, tf) -> bool:
        return (symbol, tf) in self.rings

    def seed(self, symbol, tf, df=None) -> None:
        if (symbol, tf) in self.rings:
            self.duplicates.append((symbol, tf))
        self.rings.add((symbol, tf))
        self.seed_log.append((symbol, tf))


class _SimLiveMod:
    """``seed_from_fetch`` contract: per-TF fetch, seed what came back."""

    def __init__(self):
        self.calls: list[tuple[str, list[str]]] = []

    def seed_from_fetch(self, store, symbol, tfs, fetch_fn, bars=None):
        self.calls.append((symbol, list(tfs)))
        seeded_any = False
        for tf in tfs:
            try:
                frame = fetch_fn(symbol, tf)
            except Exception:
                continue
            if frame is None:
                continue
            store.seed(symbol, tf, frame)
            seeded_any = True
        return seeded_any


class _SimCacheLiveMod(_SimLiveMod):
    """``seed_from_fetch`` with the ``stats``/``cache_only`` contract.

    ``warm`` is the persisted candle cache of a previous process: those TFs
    seed with no upstream call. On a cache miss ``cache_only`` defers instead
    of fetching, mirroring ``chart_patterns.live.seed_from_fetch``.
    """

    def __init__(self, warm=()):
        super().__init__()
        self.warm = set(warm)
        self.deferred = 0

    def seed_from_fetch(
        self, store, symbol, tfs, fetch_fn, bars=None, stats=None,
        cache_only=False,
    ):
        self.calls.append((symbol, list(tfs)))
        seeded_any = False
        for tf in tfs:
            if (symbol, tf) in self.warm:
                if stats is not None:
                    stats["cached"] = stats.get("cached", 0) + 1
                store.seed(symbol, tf, object())
                seeded_any = True
                continue
            if cache_only:
                self.deferred += 1
                if stats is not None:
                    stats["deferred"] = stats.get("deferred", 0) + 1
                continue
            try:
                frame = fetch_fn(symbol, tf)
            except Exception:
                if stats is not None:
                    stats["fetched"] = stats.get("fetched", 0) + 1
                continue
            if frame is None:
                continue
            if stats is not None:
                stats["fetched"] = stats.get("fetched", 0) + 1
            store.seed(symbol, tf, frame)
            seeded_any = True
        return seeded_any


class _SimFetch:
    """Historical fetcher stand-in: one api budget unit per TF fetch."""

    def __init__(self, budget: _SimBudget, failing: frozenset[str] = frozenset()):
        self.budget = budget
        self.failing = set(failing)
        self.calls: list[tuple[str, str]] = []

    def __call__(self, symbol, tf, lookback_bars=None):
        self.budget.spend()
        self.calls.append((symbol, tf))
        if symbol in self.failing:
            raise RuntimeError(f"upstream failure for {symbol}")
        return object()


def _patch_budget(monkeypatch, budget: _SimBudget) -> None:
    from upstox_trader import rate_limiter as rlmod

    class _FakeLimiter:
        def __init__(self, redis_client=None, consumer=None):
            pass

        def remaining_minute_budget(self, consumer=None):
            return budget.minute

        def remaining_30min_budget(self, consumer=None):
            return budget.thirty

    monkeypatch.setattr(rlmod, "UpstoxRateLimiter", _FakeLimiter)
    monkeypatch.setattr(rlmod, "resolve_consumer_cap", lambda consumer: _MINUTE_CAP)
    monkeypatch.setattr(
        rlmod, "resolve_consumer_30min_cap", lambda consumer: _THIRTY_CAP
    )


@pytest.fixture(autouse=True)
def _sim_env(monkeypatch):
    import api_server_fastapi as srv

    monkeypatch.delenv("PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT", raising=False)
    monkeypatch.delenv("UPSTOX_API_BUDGET_RESERVE_PCT", raising=False)
    srv._reset_pattern_seed_log_state()

    async def _no_sleep(_seconds):
        return None

    async def _inline_thread(fn, *args, **kwargs):
        return fn(*args, **kwargs)

    monkeypatch.setattr(srv.asyncio, "sleep", _no_sleep)
    monkeypatch.setattr(srv.asyncio, "to_thread", _inline_thread)
    yield
    srv._reset_pattern_seed_log_state()


def _offline(monkeypatch) -> None:
    """Drop the CI/pytest budget bypass so the real slice math runs."""
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.delenv("CI", raising=False)


def _universe(n: int = _UNIVERSE) -> dict[str, str]:
    return {f"SYM{i:04d}": _TIER_LABELS[i % len(_TIER_LABELS)] for i in range(n)}


def _priority_order(tiers) -> list[str]:
    from api_server_fastapi import _pattern_live_seed_queue

    return [sym for sym, _tier in _pattern_live_seed_queue(tiers)]


async def _run_pass(
    srv, live_mod, store, fetch, tier_tfs, tiers, *, done, retry=None
) -> tuple[int, int, dict]:
    status: dict = {}
    seeded, skipped = await srv._pattern_live_seed_pass(
        live_mod, store, fetch, tier_tfs, tiers,
        seeded_done=done, status=status, retry=retry,
    )
    # The counters are mutually exclusive: a symbol missing a ring is queued,
    # never also counted as seeded.
    assert len(done) + status["queue_depth"] == len(tiers)
    return seeded, skipped, status


async def test_exhausted_budget_pauses_visibly_and_fetches_nothing(monkeypatch):
    import api_server_fastapi as srv

    _offline(monkeypatch)
    budget = _SimBudget(0, 0)
    _patch_budget(monkeypatch, budget)
    fetch = _SimFetch(budget)
    store = _SimStore()
    tiers = _universe()
    done: set[str] = set()

    assert srv._pattern_live_seed_budget_slice() == (0, "api_budget_exhausted")
    seeded, skipped, status = await _run_pass(
        srv, _SimLiveMod(), store, fetch, _ONE_TF, tiers, done=done
    )

    assert (seeded, skipped) == (0, 0)
    assert fetch.calls == []
    assert budget.spent == 0
    assert done == set()
    assert status == {
        "budget_reason": "api_budget_exhausted",
        "queue_depth": _UNIVERSE,
        "fetches": 0,
    }


async def test_reset_drains_exactly_the_slice_once_in_priority_order(monkeypatch):
    import api_server_fastapi as srv

    _offline(monkeypatch)
    budget = _SimBudget(0, 0)
    _patch_budget(monkeypatch, budget)
    fetch = _SimFetch(budget)
    store = _SimStore()
    tiers = _universe()
    order = _priority_order(tiers)
    done: set[str] = set()
    live_mod = _SimLiveMod()

    await _run_pass(srv, live_mod, store, fetch, _ONE_TF, tiers, done=done)

    budget.reset()
    assert srv._pattern_live_seed_budget_slice() == (_FULL_SLICE, None)
    seeded, _skipped, status = await _run_pass(
        srv, live_mod, store, fetch, _ONE_TF, tiers, done=done
    )

    assert seeded == _FULL_SLICE
    assert [sym for sym, _tf in store.seed_log] == order[:_FULL_SLICE]
    assert store.duplicates == []
    assert len(store.rings) == _FULL_SLICE
    # Every seeded symbol is complete; the 36-fetch slice ran out above the
    # live-seed reserve, so that reserve -- not a lack of work -- is the reason.
    assert status == {
        "budget_reason": "live_seed_reserve",
        "queue_depth": _UNIVERSE - _FULL_SLICE,
        "fetches": _FULL_SLICE,
    }
    assert len(done) + status["queue_depth"] == _UNIVERSE
    assert budget.spent == _FULL_SLICE


async def test_headroom_slice_reports_reserve_reason_when_slice_runs_out(monkeypatch):
    """A pass with headroom above the reserve is still budget-stopped: the
    slice function says None, but the reported reason names the reserve."""
    import api_server_fastapi as srv

    _offline(monkeypatch)
    budget = _SimBudget(120, 900)
    _patch_budget(monkeypatch, budget)
    fetch = _SimFetch(budget)
    done: set[str] = set()

    assert srv._pattern_live_seed_budget_slice() == (_FULL_SLICE, None)
    seeded, _skipped, status = await _run_pass(
        srv, _SimLiveMod(), _SimStore(), fetch, _ONE_TF, _universe(), done=done
    )

    assert seeded == _FULL_SLICE
    assert status["queue_depth"] == _UNIVERSE - _FULL_SLICE
    assert status["budget_reason"] == "live_seed_reserve"
    assert len(done) + status["queue_depth"] == _UNIVERSE


async def test_re_exhaustion_mid_drain_pauses_again_and_resumes_the_remainder(monkeypatch):
    import api_server_fastapi as srv

    _offline(monkeypatch)
    budget = _SimBudget(0, 0)
    _patch_budget(monkeypatch, budget)
    fetch = _SimFetch(budget)
    store = _SimStore()
    tiers = _universe()
    order = _priority_order(tiers)
    done: set[str] = set()
    live_mod = _SimLiveMod()

    await _run_pass(srv, live_mod, store, fetch, _ONE_TF, tiers, done=done)
    budget.reset()
    await _run_pass(srv, live_mod, store, fetch, _ONE_TF, tiers, done=done)

    # Another consumer drains the rest of the windows mid-drain.
    budget.reset(0, 0)
    seeded, _skipped, status = await _run_pass(
        srv, live_mod, store, fetch, _ONE_TF, tiers, done=done
    )
    assert seeded == 0
    assert len(store.seed_log) == _FULL_SLICE
    assert len(done) == _FULL_SLICE
    assert status["budget_reason"] == "api_budget_exhausted"
    assert status["queue_depth"] == _UNIVERSE - _FULL_SLICE
    assert status["fetches"] == 0

    # The next reset resumes at the queue head: disjoint, no loss, no repeat.
    budget.reset()
    seeded, _skipped, status = await _run_pass(
        srv, live_mod, store, fetch, _ONE_TF, tiers, done=done
    )
    assert seeded == _FULL_SLICE
    assert [sym for sym, _tf in store.seed_log] == order[: 2 * _FULL_SLICE]
    assert len(set(store.seed_log)) == 2 * _FULL_SLICE
    assert store.duplicates == []
    assert status["budget_reason"] == "live_seed_reserve"
    assert status["queue_depth"] == _UNIVERSE - 2 * _FULL_SLICE
    assert len(done) + status["queue_depth"] == _UNIVERSE


async def test_restart_with_exhausted_budget_recovers_cache_then_resumes(monkeypatch):
    """A restart under an exhausted budget rebuilds warm rings, then drains.

    The warm half comes back from the candle cache with zero fetches and no
    pause; the cold remainder waits. Repeating the exhausted pass changes
    nothing (already ringed, nothing re-charged), and the next budget reset
    resumes upstream exactly at the first unseeded symbol.
    """
    import api_server_fastapi as srv

    _offline(monkeypatch)
    budget = _SimBudget(0, 0)
    _patch_budget(monkeypatch, budget)
    fetch = _SimFetch(budget)
    tiers = _universe(120)
    order = _priority_order(tiers)
    warm = {(sym, "1D") for sym in order[:40]}

    store = _SimStore()  # restart: rings lost, candle cache persisted
    done: set[str] = set()
    live_mod = _SimCacheLiveMod(warm)
    seeded, _skipped, status = await _run_pass(
        srv, live_mod, store, fetch, _ONE_TF, tiers, done=done
    )
    assert seeded == 40
    assert fetch.calls == []
    assert budget.spent == 0
    assert done == set(order[:40])
    assert status == {
        "budget_reason": "api_budget_exhausted",
        "queue_depth": 80,
        "fetches": 0,
    }

    # Repeated exhausted pass: stable, no re-charge and no duplicate seed.
    seeded, _skipped, status = await _run_pass(
        srv, live_mod, store, fetch, _ONE_TF, tiers, done=done
    )
    assert seeded == 0
    assert fetch.calls == []
    assert budget.spent == 0
    assert status["budget_reason"] == "api_budget_exhausted"

    # Budget reset: the queue resumes upstream at the first unseeded symbol.
    budget.reset()
    seeded, _skipped, status = await _run_pass(
        srv, live_mod, store, fetch, _ONE_TF, tiers, done=done
    )
    assert seeded == _FULL_SLICE
    assert [sym for sym, _tf in fetch.calls] == order[40 : 40 + _FULL_SLICE]
    assert store.duplicates == []
    assert status["budget_reason"] == "live_seed_reserve"


async def test_repeated_resets_drain_the_whole_queue_exactly_once(monkeypatch):
    import api_server_fastapi as srv

    _offline(monkeypatch)
    # Fully available budget (reserve 0) keeps the pass count low; the 70%
    # reserve's exact 36-fetch slice is covered by the tests above.
    monkeypatch.setenv("PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT", "0")
    budget = _SimBudget(0, 0)
    _patch_budget(monkeypatch, budget)
    fetch = _SimFetch(budget)
    store = _SimStore()
    tiers = _universe()
    order = _priority_order(tiers)
    done: set[str] = set()
    live_mod = _SimLiveMod()

    passes = 0
    while True:
        budget.reset()  # every pass starts with a fresh minute window
        seeded, _skipped, status = await _run_pass(
            srv, live_mod, store, fetch, _ONE_TF, tiers, done=done
        )
        passes += 1
        assert seeded == status["fetches"]
        assert seeded <= _MINUTE_CAP
        if status["queue_depth"]:
            # The slice, not the work, ends every non-final pass.
            assert status["budget_reason"] is not None
        if status["queue_depth"] == 0:
            assert status["budget_reason"] is None
            break
        assert passes < 200, "queue did not drain"

    assert passes == -(-_UNIVERSE // _MINUTE_CAP)  # 31 passes
    assert [sym for sym, _tf in store.seed_log] == order
    assert store.duplicates == []
    assert done == set(tiers)
    assert budget.spent == _UNIVERSE
    assert budget.overdraws == 0


async def test_multi_tf_partial_seed_finishes_across_passes_without_duplicates(monkeypatch):
    import api_server_fastapi as srv

    _offline(monkeypatch)
    budget = _SimBudget(70, 700)  # below the live reserve, above the global one
    _patch_budget(monkeypatch, budget)
    fetch = _SimFetch(budget)
    store = _SimStore()
    tiers = {"AAA": "T0"}
    tier_tfs = {"T0": ["5m", "15m", "1h", "1D"]}
    done: set[str] = set()
    live_mod = _SimLiveMod()

    assert srv._pattern_live_seed_budget_slice() == (1, "live_seed_reserve")

    for index, tf in enumerate(tier_tfs["T0"]):
        if index == 2:
            # Budget re-exhausts between two timeframes of the same symbol.
            budget.reset(0, 0)
            seeded, _skipped, status = await _run_pass(
                srv, live_mod, store, fetch, tier_tfs, tiers, done=done
            )
            assert seeded == 0
            assert status["budget_reason"] == "api_budget_exhausted"
            assert status["queue_depth"] == 1  # remainder still queued
            budget.reset(70, 700)

        seeded, _skipped, status = await _run_pass(
            srv, live_mod, store, fetch, tier_tfs, tiers, done=done
        )
        assert seeded == 1
        assert store.seed_log[-1] == ("AAA", tf)
        assert status["queue_depth"] == (0 if tf == "1D" else 1)
        assert status["budget_reason"] == (None if tf == "1D" else "live_seed_reserve")
        # A partial seed is queued, not seeded: the poll gate opens only once
        # every timeframe of the symbol has a ring.
        assert ("AAA" in done) == (tf == "1D")

    assert [tf for _sym, tf in store.seed_log] == tier_tfs["T0"]
    assert store.duplicates == []
    assert done == {"AAA"}
    assert budget.overdraws == 0


async def test_budget_churn_fuzz_never_loses_or_double_seeds(monkeypatch):
    import random

    import api_server_fastapi as srv

    _offline(monkeypatch)
    rng = random.Random(20261223)
    budget = _SimBudget(0, 0)
    _patch_budget(monkeypatch, budget)
    symbols = [f"F{i:03d}" for i in range(40)]
    tiers = {sym: rng.choice(_TIER_LABELS) for sym in symbols}
    tier_tfs = {
        "T0": ["5m", "15m", "1h", "1D"],
        "T1": ["5m", "15m", "1h", "1D"],
        "T2": ["15m", "1h", "1D"],
        "T3": ["1h", "1D"],
        "T4": ["1D"],
    }
    fetch = _SimFetch(budget, failing=frozenset(rng.sample(symbols, 3)))
    store = _SimStore()
    done: set[str] = set()
    retry: set[str] = set()
    live_mod = _SimLiveMod()
    budget_modes = [(0, 0), (70, 700), (120, 900), (120, 900)]

    for _ in range(60):
        budget.reset(*rng.choice(budget_modes))
        if rng.random() < 0.2:
            tiers[rng.choice(symbols)] = rng.choice(_TIER_LABELS)
        srv._pattern_live_prune_state({}, done, tiers)
        calls_before = len(fetch.calls)
        _seeded, _skipped, status = await _run_pass(
            srv, live_mod, store, fetch, tier_tfs, tiers, done=done, retry=retry
        )
        assert status["fetches"] == len(fetch.calls) - calls_before
        expected_depth = sum(
            1
            for sym, tier in tiers.items()
            if any(not store.has(sym, tf) for tf in tier_tfs[tier])
        )
        assert status["queue_depth"] == expected_depth
        if expected_depth == 0:
            assert status["budget_reason"] is None
        assert done <= set(tiers)
        assert store.duplicates == []
        assert budget.overdraws == 0

    # A final fail-open pass (budget probe unavailable) must drain every
    # remaining symbol: nothing was lost across the churn above.
    from upstox_trader import rate_limiter as rlmod

    fetch.failing.clear()

    def _boom(*_a, **_k):
        raise RuntimeError("redis unavailable")

    monkeypatch.setattr(rlmod, "UpstoxRateLimiter", _boom)
    _seeded, _skipped, status = await _run_pass(
        srv, live_mod, store, fetch, tier_tfs, tiers, done=done, retry=retry
    )
    assert status["queue_depth"] == 0
    assert status["budget_reason"] is None
    for sym, tier in tiers.items():
        assert all(store.has(sym, tf) for tf in tier_tfs[tier]), sym
    assert store.duplicates == []
    assert budget.overdraws == 0


async def test_failing_symbol_rotates_behind_the_queue_instead_of_starving_it(monkeypatch):
    import api_server_fastapi as srv

    _offline(monkeypatch)
    budget = _SimBudget(70, 700)  # one-fetch trickle
    _patch_budget(monkeypatch, budget)
    fetch = _SimFetch(budget, failing=frozenset({"AAA"}))
    store = _SimStore()
    tiers = {"AAA": "T0", "BBB": "T0"}
    done: set[str] = set()
    retry: set[str] = set()
    live_mod = _SimLiveMod()

    _seeded, _skipped, status = await _run_pass(
        srv, live_mod, store, fetch, _ONE_TF, tiers, done=done, retry=retry
    )
    assert store.seed_log == []
    assert retry == {"AAA"}
    assert status["queue_depth"] == 2

    # AAA is deprioritized, so BBB gets the single fetch next.
    _seeded, _skipped, _status = await _run_pass(
        srv, live_mod, store, fetch, _ONE_TF, tiers, done=done, retry=retry
    )
    assert store.seed_log == [("BBB", "1D")]
    assert done == {"BBB"}
    assert retry == {"AAA"}

    # AAA keeps its place in the queue (depth stays honest) and is retried.
    _seeded, _skipped, status = await _run_pass(
        srv, live_mod, store, fetch, _ONE_TF, tiers, done=done, retry=retry
    )
    assert ("AAA", "1D") not in store.rings
    assert status["queue_depth"] == 1
    assert status["budget_reason"] == "live_seed_reserve"
