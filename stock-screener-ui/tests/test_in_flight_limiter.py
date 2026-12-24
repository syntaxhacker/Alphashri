"""Unit tests for the per-key in-flight admission limiter."""
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest

from api.rate_limit import InFlightLimiter

pytestmark = pytest.mark.unit


def test_caps_per_key_and_release_reopens():
    limiter = InFlightLimiter(2)
    assert limiter.try_acquire("u1") is True
    assert limiter.try_acquire("u1") is True
    assert limiter.try_acquire("u1") is False
    assert limiter.try_acquire("u2") is True  # other keys unaffected
    assert limiter.in_flight("u1") == 2
    limiter.release("u1")
    assert limiter.try_acquire("u1") is True


def test_release_below_zero_drops_the_key():
    limiter = InFlightLimiter(1)
    assert limiter.try_acquire("u1") is True
    limiter.release("u1")
    limiter.release("u1")  # stray release never goes negative
    assert limiter.in_flight("u1") == 0
    assert limiter._counts == {}


def test_rejects_non_positive_limit():
    with pytest.raises(ValueError):
        InFlightLimiter(0)


def test_concurrent_acquires_never_exceed_the_cap():
    limiter = InFlightLimiter(3)
    barrier = threading.Barrier(16)

    def grab(_):
        barrier.wait(5)
        return limiter.try_acquire("u1")

    with ThreadPoolExecutor(max_workers=16) as pool:
        outcomes = list(pool.map(grab, range(16)))
    assert outcomes.count(True) == 3
    assert limiter.in_flight("u1") == 3
