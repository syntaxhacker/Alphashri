"""Abuse resistance for the expensive, queue-less run endpoints.

Backtests and replays are multi-minute CPU + upstream bursts, but neither route
had admission control: a single account could post an arbitrary burst and every
request was accepted (backtest) or queued without bound behind the two replay
workers. These tests pin the per-account in-flight caps, the structured refusal
and the release on success, error and stream teardown.
"""

import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest import mock
from unittest.mock import MagicMock, patch

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api.rate_limit import InFlightLimiter  # noqa: E402

pytestmark = pytest.mark.unit


def _wait_until(predicate, timeout=5.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(0.01)
    return predicate()


@pytest.fixture(autouse=True)
def _reset_inflight():
    from api.backtest_routes import _backtest_in_flight
    from api.replay_api import _replay_in_flight

    _backtest_in_flight.reset()
    _replay_in_flight.reset()
    yield
    _backtest_in_flight.reset()
    _replay_in_flight.reset()


class TestInFlightLimiter:
    def test_caps_per_key_and_release_reopens(self):
        limiter = InFlightLimiter(2)
        assert limiter.try_acquire("u1") is True
        assert limiter.try_acquire("u1") is True
        assert limiter.try_acquire("u1") is False
        assert limiter.try_acquire("u2") is True  # other keys unaffected
        limiter.release("u1")
        assert limiter.try_acquire("u1") is True

    def test_release_at_zero_drops_the_key(self):
        limiter = InFlightLimiter(1)
        assert limiter.try_acquire("u1") is True
        limiter.release("u1")
        limiter.release("u1")  # stray release never goes negative
        assert limiter.in_flight("u1") == 0
        assert limiter._counts == {}

    def test_rejects_non_positive_limit(self):
        with pytest.raises(ValueError):
            InFlightLimiter(0)

    def test_concurrent_acquires_never_exceed_the_cap(self):
        limiter = InFlightLimiter(3)
        barrier = threading.Barrier(16)

        def grab(_):
            barrier.wait(5)
            return limiter.try_acquire("u1")

        with ThreadPoolExecutor(max_workers=16) as pool:
            outcomes = list(pool.map(grab, range(16)))
        assert outcomes.count(True) == 3
        assert limiter.in_flight("u1") == 3


def _run_payload(symbol="SYNTH"):
    return {"strategy": "orb", "symbols": [symbol], "params": {}, "days": 30}


def _quick_result():
    return {
        "strategy": "orb", "results": [],
        "totals": {"trades": 0, "net_pnl": 0, "gross_pnl": 0,
                   "total_costs": 0, "win_rate": 0},
        "chart_data": {}, "candles": {}, "config": {},
    }


class TestBacktestRunAdmission:
    def _patches(self):
        return (
            mock.patch("api.upstox_token.get_upstox_token", return_value="t"),
            mock.patch("api.backtest_routes.get_upstox_token", return_value="t"),
            mock.patch("cache.redis_client.is_cache_available", return_value=False),
            mock.patch("cache.redis_client.cache_get", return_value=None),
        )

    def test_single_run_unchanged_and_slot_released(self, auth_client):
        from api.backtest_routes import _backtest_in_flight

        p1, p2, p3, p4 = self._patches()
        with p1, p2, p3, p4, mock.patch(
            "api.backtest_routes.handle_run_backtest",
            side_effect=lambda body, progress_state=None: _quick_result(),
        ):
            resp = auth_client.post("/api/backtest/run", json=_run_payload())
        assert resp.status_code == 200, resp.text
        assert _backtest_in_flight.in_flight("1") == 0

    def test_burst_is_bounded_and_the_rest_get_a_structured_429(self, auth_client):
        from api.backtest_routes import (
            BACKTEST_MAX_IN_FLIGHT, _backtest_in_flight,
        )

        release = threading.Event()
        both_entered = threading.Event()
        entered = []
        lock = threading.Lock()

        def blocking_handler(body, progress_state=None):
            with lock:
                entered.append(body["symbols"][0])
                if len(entered) == BACKTEST_MAX_IN_FLIGHT:
                    both_entered.set()
            release.wait(10)
            return _quick_result()

        p1, p2, p3, p4 = self._patches()
        with p1, p2, p3, p4, mock.patch(
            "api.backtest_routes.handle_run_backtest", side_effect=blocking_handler,
        ):
            pool = ThreadPoolExecutor(max_workers=8)
            futures = [
                pool.submit(
                    auth_client.post, "/api/backtest/run", json=_run_payload(f"S{i}")
                )
                for i in range(8)
            ]
            assert both_entered.wait(5), "two runs should start"
            # Everything beyond the cap is refused immediately, not queued.
            assert _wait_until(
                lambda: sum(1 for f in futures if f.done())
                == 8 - BACKTEST_MAX_IN_FLIGHT
            )
            for fut in futures:
                if not fut.done():
                    continue
                resp = fut.result()
                assert resp.status_code == 429
                assert resp.json()["detail"]["code"] == "too_many_runs"
                assert resp.json()["detail"]["max_in_flight"] == BACKTEST_MAX_IN_FLIGHT
                assert resp.headers["Retry-After"] == "10"
            release.set()
            codes = [f.result().status_code for f in futures]
            assert codes.count(200) == BACKTEST_MAX_IN_FLIGHT
            assert codes.count(429) == 8 - BACKTEST_MAX_IN_FLIGHT
            pool.shutdown()
        assert _backtest_in_flight.in_flight("1") == 0

    def test_family_shares_one_cap(self, auth_client):
        from api.backtest_routes import (
            BACKTEST_MAX_IN_FLIGHT, _backtest_in_flight,
        )

        for _ in range(BACKTEST_MAX_IN_FLIGHT):
            assert _backtest_in_flight.try_acquire("1")
        resp = auth_client.post(
            "/api/backtest/montecarlo", json={"trade_pnl": [1.0], "n_sims": 1}
        )
        assert resp.status_code == 429
        assert resp.json()["detail"]["code"] == "too_many_runs"

    def test_slot_released_when_the_handler_fails(self, auth_client):
        from api.backtest_routes import _backtest_in_flight

        p1, p2, p3, p4 = self._patches()
        with p1, p2, p3, p4, mock.patch(
            "api.backtest_routes.handle_run_backtest",
            side_effect=RuntimeError("engine blew up"),
        ):
            # The lifecycle guard turns an unexpected worker failure into a
            # structured 500 instead of letting the exception escape.
            resp = auth_client.post("/api/backtest/run", json=_run_payload())
        assert resp.status_code == 500
        assert resp.json()["detail"]["code"] == "backtest_execution_failed"
        assert _backtest_in_flight.in_flight("1") == 0

    def test_rejected_body_does_not_leak_a_slot(self, auth_client):
        from api.backtest_routes import _backtest_in_flight

        # symbols is required: the route dependency still runs before the 422.
        resp = auth_client.post("/api/backtest/run", json={"days": 30})
        assert resp.status_code == 422
        assert _backtest_in_flight.in_flight("1") == 0


class TestReplayRunAdmission:
    def test_single_replay_unchanged_and_slot_released(self, auth_client):
        from api.replay_api import _replay_in_flight

        with patch("trading.runner_core.MultiStrategyRunner") as runner_cls, \
                patch("api.replay_api._get_dynamic_watchlist", return_value=["RELIANCE"]):
            runner_cls._load_bot_config.return_value = MagicMock()
            runner_cls.create_for_replay.return_value = MagicMock()

            resp = auth_client.post("/api/replay/run", json={"date": "2026-04-25"})

        assert resp.status_code == 200
        assert _wait_until(lambda: _replay_in_flight.in_flight("1") == 0)

    def test_burst_is_bounded_to_one_replay_per_user(self, auth_client):
        from api.replay_api import _replay_in_flight

        started = threading.Event()
        release = threading.Event()
        first = {}

        def blocking_run_replay(*args, **kwargs):
            started.set()
            release.wait(10)

        with patch("api.replay_api._resolve_replay_bot_config", return_value=MagicMock()), \
                patch("trading.runner_core.MultiStrategyRunner") as runner_cls:
            runner_cls.create_for_replay.return_value = MagicMock(
                run_replay=blocking_run_replay
            )

            def run_first():
                first["resp"] = auth_client.post(
                    "/api/replay/run", json={"date": "2026-04-25", "symbols": ["A"]}
                )

            thread = threading.Thread(target=run_first, daemon=True)
            thread.start()
            assert started.wait(5), "first replay should start"

            second = auth_client.post(
                "/api/replay/run", json={"date": "2026-04-25", "symbols": ["B"]}
            )
            assert second.status_code == 429
            assert second.json()["detail"]["code"] == "replay_in_progress"

            release.set()
            thread.join(10)
            assert not thread.is_alive()

        assert first["resp"].status_code == 200
        assert _wait_until(lambda: _replay_in_flight.in_flight("1") == 0)

    def test_bot_not_found_still_releases_the_slot(self, auth_client):
        from api.replay_api import _replay_in_flight

        with patch("api.replay_api._resolve_replay_bot_config",
                   side_effect=ValueError("missing")):
            resp = auth_client.post("/api/replay/run", json={"date": "2026-04-25"})

        assert resp.status_code == 404
        assert _replay_in_flight.in_flight("1") == 0
