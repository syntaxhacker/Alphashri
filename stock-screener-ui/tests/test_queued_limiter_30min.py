"""30-min-cap denial must be backpressure, not an upstream 429 failure.

Regression context: ``UpstoxRateLimiter.acquire()`` now also denies on the
global/per-consumer 30-min windows (1600/30min global). In
``QueuedRateLimiter._run`` that denial loop exhausted ``max_wait_time`` and
raised a plain ``requests.Timeout``, which the generic
``except requests.RequestException`` handler recorded via
``record_failure()`` — even though Upstox was never contacted. Five such
local denials spuriously opened the shared 429 circuit
(``CIRCUIT_FAIL_THRESHOLD=5``, 60s cooldown).

Local denial must therefore raise a distinct ``requests.Timeout`` subclass
(callers already catch ``requests.Timeout``/``RequestException`` and treat
it as a skip) and must NOT call ``record_failure()``/``cancel_last()``.
Genuine upstream 429s and upstream timeouts still record failure, and the
Redis-down fail-open path (``acquire()`` returns True) is unchanged.

HTTP is stubbed at ``requests.Session.request`` and the Redis-backed
limiter is replaced with in-memory stubs, mirroring
``test_queued_rate_limiter.py`` — no live Upstox, no Redis.
"""
import sys
import threading
from pathlib import Path

# upstox_trader lives in the workspace root (parent of stock-screener-ui).
_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import pytest
import requests

from upstox_trader.queued_rate_limiter import (
    LocalRateLimitTimeout,
    QueuedRateLimiter,
)
from upstox_trader.rate_limiter import CIRCUIT_FAIL_THRESHOLD, UpstoxRateLimiter

pytestmark = pytest.mark.unit


class FakeResponse:
    def __init__(self, status_code=200):
        self.status_code = status_code


class StubRL:
    """Stand-in for UpstoxRateLimiter with failure/cancel counters."""

    def __init__(self):
        self.cancelled = 0
        self.failures = 0
        self.successes = 0
        self.acquire_calls = 0
        self._lock = threading.Lock()

    def acquire(self, timeout=3.0):
        with self._lock:
            self.acquire_calls += 1
        return True

    def cancel_last(self):
        with self._lock:
            self.cancelled += 1

    def record_failure(self):
        with self._lock:
            self.failures += 1

    def record_success(self):
        with self._lock:
            self.successes += 1

    def circuit_seconds_to_wait(self):
        return 0


class DenyingRL(StubRL):
    """Local limiter always denies — the exhausted-budget (e.g. 30-min) case.

    Upstox is never contacted on this path, so no slot was consumed and
    there is no upstream evidence of a 429.
    """

    def acquire(self, timeout=3.0):
        with self._lock:
            self.acquire_calls += 1
        return False


@pytest.fixture
def stub_rls(monkeypatch):
    """Route every worker's thread-local RL to a shared StubRL."""
    stub = StubRL()
    monkeypatch.setattr(QueuedRateLimiter, "_thread_rl", lambda self: stub)
    return stub


def _stub_session_request(monkeypatch, status=200, exc=None):
    """Stub Session.request; returns a state dict counting upstream calls."""
    state = {"calls": 0}
    lock = threading.Lock()

    def fake_request(session_self, method, url, **kwargs):
        with lock:
            state["calls"] += 1
        if exc is not None:
            raise exc
        return FakeResponse(status)

    monkeypatch.setattr(requests.Session, "request", fake_request)
    return state


def test_local_timeout_is_requests_timeout_subclass():
    # Callers in upstox_api._request path catch requests.Timeout /
    # requests.RequestException, so the distinct type must stay compatible.
    assert issubclass(LocalRateLimitTimeout, requests.Timeout)
    assert issubclass(LocalRateLimitTimeout, requests.RequestException)


def test_30min_denial_does_not_record_failure_or_call_upstream(monkeypatch):
    stub = DenyingRL()
    monkeypatch.setattr(QueuedRateLimiter, "_thread_rl", lambda self: stub)
    state = _stub_session_request(monkeypatch, status=200)
    rl = QueuedRateLimiter(max_workers=1, max_wait_time=0.3)
    try:
        # Repeated denials: before the fix each one hit record_failure()
        # and CIRCUIT_FAIL_THRESHOLD (5) of them opened the 429 circuit.
        for _ in range(CIRCUIT_FAIL_THRESHOLD):
            with pytest.raises(requests.Timeout) as exc_info:
                rl.execute("GET", "http://mock/x")
            assert isinstance(exc_info.value, LocalRateLimitTimeout)
    finally:
        rl.shutdown()
    assert stub.failures == 0
    assert stub.cancelled == 0
    assert stub.successes == 0
    assert state["calls"] == 0  # Upstox never contacted


def test_upstream_429_still_records_failure_and_cancels(monkeypatch, stub_rls):
    _stub_session_request(monkeypatch, status=429)
    rl = QueuedRateLimiter(max_workers=1)
    try:
        assert rl.execute("GET", "http://mock/x").status_code == 429
    finally:
        rl.shutdown()
    assert stub_rls.cancelled == 1
    assert stub_rls.failures == 1
    assert stub_rls.successes == 0


def test_upstream_timeout_still_records_failure(monkeypatch, stub_rls):
    # A Timeout raised by the HTTP layer itself (Upstox WAS contacted and
    # hung) is a genuine failure — only the local-queue type is exempt.
    _stub_session_request(monkeypatch, exc=requests.Timeout("upstream hung"))
    rl = QueuedRateLimiter(max_workers=1)
    try:
        with pytest.raises(requests.Timeout) as exc_info:
            rl.execute("GET", "http://mock/x")
        assert not isinstance(exc_info.value, LocalRateLimitTimeout)
    finally:
        rl.shutdown()
    assert stub_rls.failures == 1
    assert stub_rls.cancelled == 0
    assert stub_rls.successes == 0


def test_fail_open_grant_path_unchanged(monkeypatch, stub_rls):
    # StubRL.acquire() returns True, mirroring the real limiter's Redis-down
    # fail-open contract: the request proceeds and success is recorded.
    state = _stub_session_request(monkeypatch, status=200)
    rl = QueuedRateLimiter(max_workers=1)
    try:
        assert rl.execute("GET", "http://mock/x").status_code == 200
    finally:
        rl.shutdown()
    assert state["calls"] == 1
    assert stub_rls.successes == 1
    assert stub_rls.failures == 0
    assert stub_rls.cancelled == 0


class _BrokenPingRedis:
    def ping(self):
        raise ConnectionError("redis down")


def test_real_limiter_still_fails_open_when_redis_down():
    limiter = UpstoxRateLimiter(redis_client=_BrokenPingRedis(), consumer="api")
    assert limiter.acquire(timeout=0.1) is True
    assert limiter.circuit_seconds_to_wait() == 0
