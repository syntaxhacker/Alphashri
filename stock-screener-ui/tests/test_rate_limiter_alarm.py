"""Fail-open alarm tests for UpstoxRateLimiter.acquire().

``acquire()`` deliberately fails OPEN (returns True) when Redis is
unavailable or the Lua script cannot be registered/executed, so a dead
limiter cannot wedge every bot.  That must not be silent: with limits
disabled, the upstream 2000/30min cap still applies, so each fail-open
path logs a throttled ``logger.warning`` (at most once per 60s per
process, reset by any successful script execution) naming the consumer
and a reason category — never exception text or credential-like strings.

No real Redis: fake clients mirror the broken-ping / script-error paths
(like ``test_rate_budget.py``).  The default-client fallback inside
``_get_redis`` is patched to ``None`` so repeated broken-ping acquires
stay hermetic in any environment.
"""
import logging
import sys
import time as _time_module
from pathlib import Path

# upstox_trader lives in the workspace root (parent of stock-screener-ui).
_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import pytest

from upstox_trader import rate_limiter as rlmod
from upstox_trader.rate_limiter import UpstoxRateLimiter

pytestmark = pytest.mark.unit

_LOGGER_NAME = rlmod.__name__


@pytest.fixture(autouse=True)
def reset_alarm(monkeypatch):
    """Deterministic throttle state + hermetic default-redis fallback."""
    rlmod._reset_fail_open_throttle()
    try:
        from cache import redis_client as _cache_redis
    except Exception:
        _cache_redis = None
    if _cache_redis is not None:
        monkeypatch.setattr(_cache_redis, "get_redis_client", lambda: None)
    yield
    rlmod._reset_fail_open_throttle()


def _alarm_records(caplog):
    return [r for r in caplog.records if "fail-open" in r.getMessage()]


class BrokenPingRedis:
    def ping(self):
        raise ConnectionError("redis down")


class ExplodingRegisterRedis:
    def ping(self):
        return True

    def register_script(self, lua):
        raise RuntimeError("register exploded")


class ToggleScriptRedis:
    """Ping always OK; the script raises iff ``script_broken`` is set."""

    def __init__(self):
        self.script_broken = True
        self.script_error = RuntimeError("script exploded")

    def ping(self):
        return True

    def register_script(self, lua):
        def _run(keys=None, args=None, client=None):
            if self.script_broken:
                raise self.script_error
            return (1, 0)
        return _run


def test_broken_ping_fails_open_and_warns_once_per_window(caplog):
    limiter = UpstoxRateLimiter(redis_client=BrokenPingRedis(), consumer="api")
    with caplog.at_level(logging.WARNING, logger=_LOGGER_NAME):
        assert limiter.acquire(timeout=5) is True
        assert limiter.acquire(timeout=5) is True
        assert limiter.acquire(timeout=5) is True
    records = _alarm_records(caplog)
    assert len(records) == 1  # throttled across repeated failures
    msg = records[0].getMessage()
    assert "api" in msg
    assert "redis_unavailable" in msg
    low = msg.lower()
    for forbidden in ("token", "authorization", "bearer", "http"):
        assert forbidden not in low


def test_script_execution_error_warns_script_error(caplog):
    redis = ToggleScriptRedis()
    limiter = UpstoxRateLimiter(redis_client=redis, consumer="bot")
    with caplog.at_level(logging.WARNING, logger=_LOGGER_NAME):
        assert limiter.acquire(timeout=5) is True
        assert limiter.acquire(timeout=5) is True
    records = _alarm_records(caplog)
    assert len(records) == 1
    msg = records[0].getMessage()
    assert "bot" in msg
    assert "script_error" in msg


def test_register_script_error_warns_script_error(caplog):
    limiter = UpstoxRateLimiter(redis_client=ExplodingRegisterRedis(),
                                  consumer="orderflow")
    with caplog.at_level(logging.WARNING, logger=_LOGGER_NAME):
        assert limiter.acquire(timeout=5) is True
    records = _alarm_records(caplog)
    assert len(records) == 1
    msg = records[0].getMessage()
    assert "orderflow" in msg
    assert "script_error" in msg


def test_successful_acquire_resets_throttle_next_failure_warns_again(caplog):
    redis = ToggleScriptRedis()  # starts broken
    limiter = UpstoxRateLimiter(redis_client=redis, consumer="api")
    with caplog.at_level(logging.WARNING, logger=_LOGGER_NAME):
        assert limiter.acquire(timeout=5) is True
        assert len(_alarm_records(caplog)) == 1

        redis.script_broken = False  # recovery: successful script execution
        assert limiter.acquire(timeout=5) is True
        assert len(_alarm_records(caplog)) == 1  # success itself stays quiet

        redis.script_broken = True  # next outage warns again within 60s
        assert limiter.acquire(timeout=5) is True
        assert len(_alarm_records(caplog)) == 2


def test_throttle_expires_after_window_without_success(caplog):
    redis = ToggleScriptRedis()
    limiter = UpstoxRateLimiter(redis_client=redis, consumer="api")
    with caplog.at_level(logging.WARNING, logger=_LOGGER_NAME):
        assert limiter.acquire(timeout=5) is True
        assert limiter.acquire(timeout=5) is True
        assert len(_alarm_records(caplog)) == 1
        # Age the module-level throttle timestamp past the 60s window.
        rlmod._fail_open_last_warned_at = (
            _time_module.time() - rlmod._FAIL_OPEN_WARN_INTERVAL_SECONDS - 1)
        assert limiter.acquire(timeout=5) is True
        assert len(_alarm_records(caplog)) == 2


def test_warning_never_leaks_exception_text(caplog):
    redis = ToggleScriptRedis()
    redis.script_error = RuntimeError(
        "Bearer SUPERSECRETTOKEN https://user:pass@internal.example/x")
    limiter = UpstoxRateLimiter(redis_client=redis, consumer="api")
    with caplog.at_level(logging.WARNING, logger=_LOGGER_NAME):
        assert limiter.acquire(timeout=5) is True
    text = caplog.text
    assert "fail-open" in text
    assert "SUPERSECRETTOKEN" not in text
    assert "internal.example" not in text
    assert "pass@" not in text
