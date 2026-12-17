"""Budget guards for dashboard sparks, screener prewarm and bootstrap scans.

Background Upstox work (dashboard spark fan-out, screener prewarm, bootstrap
pattern scan) yields to interactive charts/manual scans once the shared ``api``
consumer slice drops below its reserved minute/30-min headroom. The generic
``_upstox_api_budget_ok`` helper keeps the existing pattern-live seed guard
behaviour (70% reserve) as a wrapper.
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pandas as pd
import pytest

_UI_DIR = Path(__file__).resolve().parent.parent
_ROOT = _UI_DIR.parent
for _p in (str(_ROOT), str(_UI_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _clean_budget_env(monkeypatch):
    for name in (
        "CI",
        "PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT",
        "UPSTOX_API_BUDGET_RESERVE_PCT",
        "DASHBOARD_SPARK_BUDGET_RESERVE_PCT",
    ):
        monkeypatch.delenv(name, raising=False)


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


# --- generic helper ------------------------------------------------------------

def test_upstox_api_budget_ok_default_reserve_is_50_pct(monkeypatch):
    import api_server_fastapi as srv

    _clear_test_bypass(monkeypatch)
    instances = _patch_limiter(monkeypatch, minute=60, thirty=450)
    assert srv._upstox_api_budget_ok() is True
    assert len(instances) == 1
    assert instances[0].consumer == "api"

    _patch_limiter(monkeypatch, minute=59, thirty=900)
    assert srv._upstox_api_budget_ok() is False

    _patch_limiter(monkeypatch, minute=120, thirty=449)
    assert srv._upstox_api_budget_ok() is False


def test_upstox_api_budget_reserve_env_clamped_and_invalid_falls_back(monkeypatch):
    import api_server_fastapi as srv

    _clear_test_bypass(monkeypatch)
    assert srv._upstox_api_budget_reserve_pct() == 50
    monkeypatch.setenv("UPSTOX_API_BUDGET_RESERVE_PCT", "banana")
    assert srv._upstox_api_budget_reserve_pct() == 50
    monkeypatch.setenv("UPSTOX_API_BUDGET_RESERVE_PCT", "-5")
    assert srv._upstox_api_budget_reserve_pct() == 0
    monkeypatch.setenv("UPSTOX_API_BUDGET_RESERVE_PCT", "150")
    assert srv._upstox_api_budget_reserve_pct() == 95

    # 95% reserve of 120/900 => 114/855.
    _patch_limiter(monkeypatch, minute=114, thirty=855)
    assert srv._upstox_api_budget_ok() is True
    _patch_limiter(monkeypatch, minute=113, thirty=855)
    assert srv._upstox_api_budget_ok() is False

    # Explicit reserve_pct overrides env.
    monkeypatch.setenv("UPSTOX_API_BUDGET_RESERVE_PCT", "95")
    _patch_limiter(monkeypatch, minute=60, thirty=450)
    assert srv._upstox_api_budget_ok(50) is True


def test_upstox_api_budget_ok_bypasses_and_fails_open(monkeypatch):
    import api_server_fastapi as srv
    from upstox_trader import rate_limiter as rlmod

    def boom(*_a, **_k):
        raise AssertionError("limiter must not be probed under CI/pytest")

    monkeypatch.setattr(rlmod, "UpstoxRateLimiter", boom)
    monkeypatch.setattr(rlmod, "resolve_consumer_cap", boom)
    monkeypatch.setattr(rlmod, "resolve_consumer_30min_cap", boom)

    monkeypatch.setenv("PYTEST_CURRENT_TEST", "tests/test_x.py::test_y")
    assert srv._upstox_api_budget_ok() is True
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.setenv("CI", "1")
    assert srv._upstox_api_budget_ok() is True

    monkeypatch.delenv("CI", raising=False)
    monkeypatch.setattr(rlmod, "UpstoxRateLimiter", boom)
    assert srv._upstox_api_budget_ok() is True  # probe exception fails open

    monkeypatch.setitem(sys.modules, "upstox_trader.rate_limiter", None)
    assert srv._upstox_api_budget_ok() is True  # import error fails open


def test_pattern_live_seed_guard_wrapper_keeps_70_pct_reserve(monkeypatch):
    import api_server_fastapi as srv

    _clear_test_bypass(monkeypatch)
    _patch_limiter(monkeypatch, minute=84, thirty=630)  # 70% of 120/900
    assert srv._pattern_live_seed_budget_ok() is True
    _patch_limiter(monkeypatch, minute=83, thirty=630)
    assert srv._pattern_live_seed_budget_ok() is False

    seen: list = []
    monkeypatch.setattr(
        srv,
        "_upstox_api_budget_ok",
        lambda reserve_pct=None: seen.append(reserve_pct) or True,
    )
    assert srv._pattern_live_seed_budget_ok() is True
    assert seen == [70]
    monkeypatch.setenv("PATTERN_LIVE_SEED_BUDGET_RESERVE_PCT", "40")
    assert srv._pattern_live_seed_budget_ok() is True
    assert seen == [70, 40]


# --- dashboard sparks -----------------------------------------------------------

def _patch_candles(monkeypatch, calls):
    import chart_patterns.candles as candles

    def fake_fetch(symbol, timeframe="1m", **kw):
        calls.append((symbol, timeframe))
        if symbol == "BAD":
            raise RuntimeError("no candles")
        return pd.DataFrame({"close": list(range(1, 41))})

    monkeypatch.setattr(candles, "fetch_for_timeframe", fake_fetch)


def test_spark_budget_ok_threshold_bypass_and_fail_open(monkeypatch):
    from api.screener_api import dashboard
    from upstox_trader import rate_limiter as rlmod

    _clear_test_bypass(monkeypatch)
    _patch_limiter(monkeypatch, minute=60, thirty=450)
    assert dashboard._spark_budget_ok() is True
    _patch_limiter(monkeypatch, minute=59, thirty=450)
    assert dashboard._spark_budget_ok() is False
    _patch_limiter(monkeypatch, minute=60, thirty=449)
    assert dashboard._spark_budget_ok() is False

    monkeypatch.setenv("DASHBOARD_SPARK_BUDGET_RESERVE_PCT", "25")
    assert dashboard._spark_budget_reserve_pct() == 25
    monkeypatch.setenv("DASHBOARD_SPARK_BUDGET_RESERVE_PCT", "banana")
    assert dashboard._spark_budget_reserve_pct() == 50

    def boom(*_a, **_k):
        raise AssertionError("limiter must not be probed under CI/pytest")

    monkeypatch.setattr(rlmod, "UpstoxRateLimiter", boom)
    monkeypatch.setenv("PYTEST_CURRENT_TEST", "tests/test_x.py::test_y")
    assert dashboard._spark_budget_ok() is True
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.setenv("CI", "1")
    assert dashboard._spark_budget_ok() is True

    monkeypatch.delenv("CI", raising=False)
    assert dashboard._spark_budget_ok() is True  # probe error fails open
    monkeypatch.setitem(sys.modules, "upstox_trader.rate_limiter", None)
    assert dashboard._spark_budget_ok() is True  # import error fails open


def test_fetch_sparks_skipped_when_budget_guard_false(monkeypatch, capsys):
    from api.screener_api import dashboard

    calls: list = []
    _patch_candles(monkeypatch, calls)
    monkeypatch.setattr(dashboard, "_spark_budget_ok", lambda: False)

    assert dashboard._fetch_sparks(["AAA", "BBB"]) == {}
    assert calls == []
    out = capsys.readouterr().out
    assert "Spark fetch skipped" in out


def test_build_payload_renders_without_sparks_when_budget_guard_false(monkeypatch):
    from api.screener_api import dashboard

    calls: list = []
    _patch_candles(monkeypatch, calls)
    monkeypatch.setattr(dashboard, "_spark_budget_ok", lambda: False)
    records = [
        {
            "symbol": "AAA",
            "name": "AAA",
            "close": 100.0,
            "change": 2.0,
            "volume": 1e6,
            "avgvol": 1e6,
            "relvol": 2.0,
            "logoid": None,
            "gap": 0.0,
            "high52": 105.0,
            "low52": 95.0,
            "atr": 1.0,
            "rsi": 55.0,
            "vwap": 100.0,
            "market_cap": 6e9,
            "high": 101.0,
            "low": 99.0,
            "turnover": 1e8,
        }
    ]

    payload = dashboard._build_payload("nifty500", records, limit=8)

    rows = [
        row
        for section in payload["sections"]
        for panel in section["panels"]
        for row in panel["rows"]
    ]
    assert rows
    assert all(row["spark"] == [] for row in rows)
    assert calls == []


def test_fetch_sparks_fetched_when_budget_guard_true(monkeypatch):
    from api.screener_api import dashboard

    calls: list = []
    _patch_candles(monkeypatch, calls)
    monkeypatch.setattr(dashboard, "_spark_budget_ok", lambda: True)

    sparks = dashboard._fetch_sparks(["AAA", "BAD"])

    assert calls == [("AAA", "1m"), ("BAD", "1m")]
    assert len(sparks["AAA"]) == dashboard.SPARK_BARS
    assert min(sparks["AAA"]) == 0.0 and max(sparks["AAA"]) == 1.0
    assert sparks["BAD"] == []


# --- bootstrap task -------------------------------------------------------------

def _patch_pattern_jobs(monkeypatch, submits):
    from chart_patterns import jobs as cp_jobs

    monkeypatch.setattr(cp_jobs, "rehydrate", lambda *a, **k: 0)
    monkeypatch.setattr(cp_jobs, "list_active", lambda: [])

    def fake_submit(universe, timeframe, requested_by=None, params=None):
        submits.append((universe, timeframe, requested_by, params))
        return {"job_id": "cpj_test"}

    monkeypatch.setattr(cp_jobs, "submit", fake_submit)


async def test_bootstrap_submit_skipped_when_budget_guard_false(
    monkeypatch, capsys
):
    import api_server_fastapi as srv

    monkeypatch.setenv("PATTERN_SCAN_INTERVAL_SEC", "900")
    monkeypatch.setattr(srv, "_is_market_hours", lambda: True)
    monkeypatch.setattr(srv, "_upstox_api_budget_ok", lambda: False)
    submits: list = []
    _patch_pattern_jobs(monkeypatch, submits)

    sleeps: list = []

    async def fake_sleep(secs):
        sleeps.append(secs)
        if len(sleeps) >= 2:
            raise asyncio.CancelledError()

    monkeypatch.setattr(srv.asyncio, "sleep", fake_sleep)

    await srv.chart_patterns_bootstrap_task()

    assert submits == []
    assert sleeps[:2] == [5, 900]
    assert "Bootstrap scan deferred" in capsys.readouterr().out


async def test_bootstrap_submit_runs_when_budget_guard_true(monkeypatch):
    import api_server_fastapi as srv

    monkeypatch.setenv("PATTERN_SCAN_INTERVAL_SEC", "900")
    monkeypatch.setattr(srv, "_is_market_hours", lambda: True)
    monkeypatch.setattr(srv, "_upstox_api_budget_ok", lambda: True)
    submits: list = []
    _patch_pattern_jobs(monkeypatch, submits)

    sleeps: list = []

    async def fake_sleep(secs):
        sleeps.append(secs)
        # First sleep is the startup delay; after the submit the next cycle
        # sleep ends the task.
        if len(sleeps) >= 2:
            raise asyncio.CancelledError()

    monkeypatch.setattr(srv.asyncio, "sleep", fake_sleep)

    await srv.chart_patterns_bootstrap_task()

    assert submits == [
        ("nifty500", "1D", None, {"bootstrap": True})
    ]


# --- screener prewarm -----------------------------------------------------------

async def test_screener_prewarm_skips_compute_when_budget_guard_false(monkeypatch):
    import api_server_fastapi as srv
    import cache.redis_client as redis_client

    computes: list = []
    revalidates: list = []
    guard_calls: list = []

    async def fake_compute(provider, mode, screener, filters):
        computes.append(screener)
        return {"screener": screener}

    async def fake_revalidate(key, fn, **kwargs):
        revalidates.append(key)
        return await fn(), "computed"

    sleeps: list = []

    async def fake_sleep(seconds):
        sleeps.append(seconds)
        # First sleep is the startup delay; the next one is the post-tick
        # sleep after the guard broke out of the screener loop.
        if len(sleeps) >= 2:
            raise KeyboardInterrupt

    monkeypatch.setattr(srv, "_is_market_hours", lambda: True)
    monkeypatch.setattr(
        srv, "_upstox_api_budget_ok", lambda: guard_calls.append(1) or False
    )
    monkeypatch.setattr(srv, "_compute_screener", fake_compute)
    monkeypatch.setattr(redis_client, "make_cache_key", lambda *a: "k")
    monkeypatch.setattr(redis_client, "cache_ttl", lambda key: None)
    monkeypatch.setattr(redis_client, "stale_while_revalidate", fake_revalidate)
    monkeypatch.setattr(srv.asyncio, "sleep", fake_sleep)

    with pytest.raises(KeyboardInterrupt):
        await srv.screener_prewarm_task()

    assert sleeps == [srv.PREWARM_STARTUP_DELAY_SEC, srv.PREWARM_INTERVAL]
    assert computes == []
    assert revalidates == []
    assert guard_calls == [1]
