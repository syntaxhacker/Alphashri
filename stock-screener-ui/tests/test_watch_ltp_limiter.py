"""Watch LTP batch counts against the ``api`` Upstox rate budget.

``chart_patterns.watch._ltp_batch`` acquires one unit from
``UpstoxRateLimiter(consumer="api")`` (short 2s timeout, fail-open) before
each HTTP request; a denied acquire skips the request entirely. Mocking
follows ``test_chart_patterns_watch.py`` (patch ``requests.get`` +
``watch._instrument_keys``) and ``test_options_rate_limit_shared.py``
(patch ``upstox_trader.rate_limiter.UpstoxRateLimiter``, where the lazy
import in ``_ltp_batch`` resolves it).
"""

from __future__ import annotations

import sys
from pathlib import Path

# upstox_trader lives in the workspace root (parent of stock-screener-ui),
# mirroring tests/test_rate_budget.py.
_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import pytest  # noqa: E402

from chart_patterns import watch as watch_mod  # noqa: E402

pytestmark = pytest.mark.unit


class _Resp:
    status_code = 200

    def __init__(self, data):
        self._data = data

    def json(self):
        return {"data": self._data}


@pytest.fixture
def ltp_env(monkeypatch):
    """Watch LTP with recorded HTTP calls and a recorded FakeLimiter."""
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "analytics_token")
    monkeypatch.setattr(
        watch_mod, "_instrument_keys", lambda symbols: {s: f"KEY:{s}" for s in symbols}
    )

    http_calls: list[dict] = []

    def fake_get(url, params=None, headers=None, timeout=None):
        http_calls.append(
            {"url": url, "params": params, "headers": headers, "timeout": timeout}
        )
        keys = (params or {}).get("instrument_key", "").split(",")
        return _Resp({k: {"last_price": 111.0} for k in keys if k})

    import requests

    monkeypatch.setattr(requests, "get", fake_get)

    instances: list = []

    class FakeLimiter:
        def __init__(self, consumer=None):
            self.consumer = consumer
            self.acquire_calls: list[tuple] = []
            instances.append(self)

        def acquire(self, cost=1, timeout=10.0):
            self.acquire_calls.append((cost, timeout))
            return True

    monkeypatch.setattr(
        "upstox_trader.rate_limiter.UpstoxRateLimiter", FakeLimiter
    )
    return {"http": http_calls, "limiters": instances, "FakeLimiter": FakeLimiter}


def _acquire_calls(env) -> list[tuple]:
    return [call for inst in env["limiters"] for call in inst.acquire_calls]


def test_acquire_once_per_http_call_and_happy_parsing(ltp_env):
    assert watch_mod._ltp_prices(["AAA"]) == {"AAA": 111.0}
    # Exactly one acquire, for the "api" consumer, short timeout.
    assert len(ltp_env["limiters"]) == 1
    assert ltp_env["limiters"][0].consumer == "api"
    calls = _acquire_calls(ltp_env)
    assert len(calls) == 1
    cost, timeout = calls[0]
    assert cost == 1
    assert 0 < timeout <= 2.0
    # Request shape unchanged.
    (http,) = ltp_env["http"]
    assert http["url"] == watch_mod.LTP_URL
    assert http["params"] == {"instrument_key": "KEY:AAA"}
    assert http["headers"] == {
        "Authorization": "Bearer analytics_token",
        "Accept": "application/json",
    }
    assert http["timeout"] == 15


def test_acquire_once_per_chunk(ltp_env):
    """401 symbols chunk at 400: two HTTP calls, two acquires."""
    symbols = [f"S{i}" for i in range(401)]
    out = watch_mod._ltp_prices(symbols)
    assert out == {s: 111.0 for s in symbols}
    assert len(ltp_env["http"]) == 2
    assert len(_acquire_calls(ltp_env)) == 2
    assert all(inst.consumer == "api" for inst in ltp_env["limiters"])


def test_acquire_false_skips_http_and_returns_empty(monkeypatch, ltp_env):
    class DenyLimiter:
        def __init__(self, consumer=None):
            pass

        def acquire(self, cost=1, timeout=10.0):
            return False

    monkeypatch.setattr("upstox_trader.rate_limiter.UpstoxRateLimiter", DenyLimiter)

    assert watch_mod._ltp_batch(["KEY:AAA"], "analytics_token") == {}
    assert ltp_env["http"] == []
    # The prices caller tolerates the denial as an empty result, leaving
    # every symbol to the tape fallback in live().
    assert watch_mod._ltp_prices(["AAA"]) == {}
    assert ltp_env["http"] == []


def test_acquire_raising_fails_open(monkeypatch, ltp_env):
    class BoomLimiter:
        def __init__(self, consumer=None):
            pass

        def acquire(self, cost=1, timeout=10.0):
            raise RuntimeError("redis down")

    monkeypatch.setattr("upstox_trader.rate_limiter.UpstoxRateLimiter", BoomLimiter)

    assert watch_mod._ltp_prices(["AAA"]) == {"AAA": 111.0}
    assert len(ltp_env["http"]) == 1


def test_limiter_construction_raising_fails_open(monkeypatch, ltp_env):
    def unavailable(*args, **kwargs):
        raise RuntimeError("trader package unavailable")

    monkeypatch.setattr("upstox_trader.rate_limiter.UpstoxRateLimiter", unavailable)

    assert watch_mod._ltp_prices(["AAA"]) == {"AAA": 111.0}
    assert len(ltp_env["http"]) == 1


def test_limiter_import_failure_fails_open(monkeypatch, ltp_env):
    # ``None`` in sys.modules makes the lazy import raise ImportError.
    monkeypatch.setitem(sys.modules, "upstox_trader.rate_limiter", None)

    assert watch_mod._ltp_prices(["AAA"]) == {"AAA": 111.0}
    assert len(ltp_env["http"]) == 1
