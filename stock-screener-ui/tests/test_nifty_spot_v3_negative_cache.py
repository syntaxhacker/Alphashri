"""Process-wide negative cache for a missing v3 NIFTY SPOT endpoint.

The 1 Hz report spot poller used to hit ``/v3/market-quote/ohlc``, get a 404,
log an identical warning, then fall back to the deprecated v2 endpoint on every
tick. After the first v3 404 the cache skips v3 until its TTL expires so a
poll costs one v2 read and the 404 warning is logged once per TTL window.
"""

from __future__ import annotations

import asyncio
import logging
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from api import options as options_module
from api.reports_api import nifty_ws as nifty_ws_module

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _clean_v3_cache(monkeypatch):
    monkeypatch.delenv(options_module.SPOT_V3_UNAVAILABLE_TTL_ENV, raising=False)
    monkeypatch.delenv(options_module.SPOT_SOURCE_ENV, raising=False)
    monkeypatch.setattr(options_module, "_spot_source_logged", None)
    monkeypatch.setattr(nifty_ws_module, "_spot_source_logged", None)
    options_module.reset_spot_v3_negative_cache()
    yield
    options_module.reset_spot_v3_negative_cache()


def _payload(last: float) -> dict:
    return {
        "status": "success",
        "data": {"NSE_INDEX:Nifty 50": {"last_price": last, "ohlc": {"close": last}}},
    }


def _v3_404() -> HTTPException:
    return HTTPException(status_code=404, detail="Not Found")


def _v3_warning_messages(caplog) -> list[str]:
    return [
        record.getMessage()
        for record in caplog.records
        if record.levelno >= logging.WARNING and "v3 unavailable" in record.getMessage()
    ]


async def test_first_v3_404_sets_cache_and_second_poll_skips_v3(monkeypatch, caplog):
    calls: list[str] = []

    async def _fake(endpoint, params=None, base=None):
        calls.append(base)
        if base == options_module.UPSTOX_BASE_V3:
            raise _v3_404()
        return _payload(22_701.0)

    monkeypatch.setattr(options_module, "fetch_upstox", _fake)
    with caplog.at_level(logging.WARNING, logger=options_module.__name__):
        first = await options_module.get_spot_price("NIFTY")
        assert options_module.spot_v3_unavailable() is True
        second = await options_module.get_spot_price("NIFTY")

    assert first["source"] == "v2" and first["spot"] == 22_701.0
    assert second["source"] == "v2" and second["spot"] == 22_701.0
    assert calls == [
        options_module.UPSTOX_BASE_V3,
        options_module.UPSTOX_BASE,
        options_module.UPSTOX_BASE,
    ]
    warnings = _v3_warning_messages(caplog)
    assert len(warnings) == 1
    assert "HTTP 404" in warnings[0]


async def test_expiry_retries_v3_and_warning_logs_once_per_ttl_window(
    monkeypatch, caplog
):
    clock = [1000.0]
    monkeypatch.setattr(
        options_module, "time", SimpleNamespace(monotonic=lambda: clock[0])
    )
    calls: list[str] = []
    v3_succeeds = [False]

    async def _fake(endpoint, params=None, base=None):
        calls.append(base)
        if base == options_module.UPSTOX_BASE_V3:
            if not v3_succeeds[0]:
                raise _v3_404()
            return _payload(22_710.0)
        return _payload(22_700.0)

    monkeypatch.setattr(options_module, "fetch_upstox", _fake)

    with caplog.at_level(logging.WARNING, logger=options_module.__name__):
        first = await options_module.get_spot_price("NIFTY")
        clock[0] += 299.0
        still_cached = await options_module.get_spot_price("NIFTY")
        clock[0] += 2.0
        v3_succeeds[0] = True
        recovered = await options_module.get_spot_price("NIFTY")

    assert first["source"] == "v2"
    assert still_cached["source"] == "v2"
    assert recovered["source"] == "v3" and recovered["spot"] == 22_710.0
    assert calls == [
        options_module.UPSTOX_BASE_V3,
        options_module.UPSTOX_BASE,
        options_module.UPSTOX_BASE,
        options_module.UPSTOX_BASE_V3,
    ]
    assert options_module.spot_v3_unavailable() is False
    assert len(_v3_warning_messages(caplog)) == 1


async def test_fresh_404_after_expiry_warns_once_again(monkeypatch, caplog):
    clock = [500.0]
    monkeypatch.setattr(
        options_module, "time", SimpleNamespace(monotonic=lambda: clock[0])
    )

    async def _fake(endpoint, params=None, base=None):
        if base == options_module.UPSTOX_BASE_V3:
            raise _v3_404()
        return _payload(22_702.0)

    monkeypatch.setattr(options_module, "fetch_upstox", _fake)

    with caplog.at_level(logging.WARNING, logger=options_module.__name__):
        await options_module.get_spot_price("NIFTY")
        await options_module.get_spot_price("NIFTY")
        assert len(_v3_warning_messages(caplog)) == 1

        clock[0] += 301.0
        await options_module.get_spot_price("NIFTY")
        await options_module.get_spot_price("NIFTY")
        assert len(_v3_warning_messages(caplog)) == 2


async def test_v3_success_does_not_poison_cache(monkeypatch):
    calls: list[str] = []

    async def _fake(endpoint, params=None, base=None):
        calls.append(base)
        return _payload(22_712.5)

    monkeypatch.setattr(options_module, "fetch_upstox", _fake)
    first = await options_module.get_spot_price("NIFTY")
    second = await options_module.get_spot_price("NIFTY")

    assert first["source"] == "v3" and first["spot"] == 22_712.5
    assert second["source"] == "v3"
    assert calls == [options_module.UPSTOX_BASE_V3, options_module.UPSTOX_BASE_V3]
    assert options_module.spot_v3_unavailable() is False


async def test_v3_success_after_expiry_clears_cache(monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(
        options_module, "time", SimpleNamespace(monotonic=lambda: clock[0])
    )
    calls: list[str] = []
    v3_succeeds = [False]

    async def _fake(endpoint, params=None, base=None):
        calls.append(base)
        if base == options_module.UPSTOX_BASE_V3:
            if not v3_succeeds[0]:
                raise _v3_404()
            return _payload(22_713.0)
        return _payload(22_700.0)

    monkeypatch.setattr(options_module, "fetch_upstox", _fake)
    await options_module.get_spot_price("NIFTY")
    assert options_module.spot_v3_unavailable() is True

    clock[0] += 301.0
    v3_succeeds[0] = True
    out = await options_module.get_spot_price("NIFTY")
    assert out["source"] == "v3"
    assert options_module.spot_v3_unavailable() is False
    # Cache is cleared, so the following poll attempts v3 again.
    calls_before_next = calls.count(options_module.UPSTOX_BASE_V3)
    assert calls_before_next == 2
    await options_module.get_spot_price("NIFTY")
    assert calls.count(options_module.UPSTOX_BASE_V3) == calls_before_next + 1


def test_ttl_env_override(monkeypatch):
    assert options_module.spot_v3_unavailable_ttl() == 300.0
    monkeypatch.setenv(options_module.SPOT_V3_UNAVAILABLE_TTL_ENV, "12.5")
    assert options_module.spot_v3_unavailable_ttl() == 12.5
    monkeypatch.setenv(options_module.SPOT_V3_UNAVAILABLE_TTL_ENV, "0")
    assert options_module.spot_v3_unavailable_ttl() == 0.0
    monkeypatch.setenv(options_module.SPOT_V3_UNAVAILABLE_TTL_ENV, "nope")
    assert options_module.spot_v3_unavailable_ttl() == 300.0


async def test_concurrent_calls_share_cache_and_log_once(monkeypatch, caplog):
    calls: list[str] = []

    async def _fake(endpoint, params=None, base=None):
        calls.append(base)
        if base == options_module.UPSTOX_BASE_V3:
            await asyncio.sleep(0)
            raise _v3_404()
        return _payload(22_700.0)

    monkeypatch.setattr(options_module, "fetch_upstox", _fake)
    with caplog.at_level(logging.WARNING, logger=options_module.__name__):
        results = await asyncio.gather(
            *(options_module.get_spot_price("NIFTY") for _ in range(16))
        )
        after = await options_module.get_spot_price("NIFTY")

    assert all(out["source"] == "v2" for out in results)
    assert after["source"] == "v2"
    assert options_module.spot_v3_unavailable() is True
    # Every in-flight call may race the first 404, but only one warning is
    # logged and later polls skip v3 entirely. The v3 attempt count is
    # therefore bounded, not exact: a call that resolves its instrument key
    # after the negative cache is armed skips v3. At least one call must have
    # tried it (the cache starts empty); every call falls back to exactly one
    # v2 read either way.
    v3_calls_after_gather = calls.count(options_module.UPSTOX_BASE_V3)
    assert 1 <= v3_calls_after_gather <= 16
    assert len(_v3_warning_messages(caplog)) == 1
    assert calls.count(options_module.UPSTOX_BASE) == 17


def test_mark_under_threads_logs_once(caplog):
    with caplog.at_level(logging.WARNING, logger=options_module.__name__):
        with ThreadPoolExecutor(max_workers=8) as pool:
            logged = list(
                pool.map(
                    lambda _: options_module.mark_spot_v3_unavailable("HTTP 404"),
                    range(32),
                )
            )
    assert logged.count(True) == 1
    assert len(_v3_warning_messages(caplog)) == 1


async def test_nifty_ws_poller_shares_v3_negative_cache(monkeypatch, caplog):
    monkeypatch.setattr("trading.utils.is_derivatives_open", lambda *a, **k: True)
    monkeypatch.setattr(nifty_ws_module, "_breadth_keepwarm_enabled", lambda: False)
    nifty_ws_module._reset_spot_state_for_tests()

    calls: list[str] = []

    async def _fake(endpoint, params=None, base=None):
        calls.append(base)
        if base == options_module.UPSTOX_BASE_V3:
            raise _v3_404()
        return _payload(22_704.0)

    monkeypatch.setattr(options_module, "fetch_upstox", _fake)
    task = asyncio.create_task(nifty_ws_module.nifty_spot_tick_task(interval_sec=0.01))
    try:
        with caplog.at_level(logging.WARNING, logger=options_module.__name__):
            for _ in range(100):
                if calls.count(options_module.UPSTOX_BASE) >= 3:
                    break
                await asyncio.sleep(0.01)
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        snap = nifty_ws_module.latest_spot()
        nifty_ws_module._reset_spot_state_for_tests()

    assert snap["spot"] == 22_704.0
    assert calls.count(options_module.UPSTOX_BASE_V3) == 1
    assert calls.count(options_module.UPSTOX_BASE) >= 3
    assert len(_v3_warning_messages(caplog)) == 1
