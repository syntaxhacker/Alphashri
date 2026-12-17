"""Worker lifecycle tests: scan/parallel pools arm parent-death signal.

Covers the shared initializer in ``chart_patterns/parallel.py`` and its
wiring into both ``parallel.run_symbols`` and ``scan.run_job`` process pools.
No real prctl call is made against the test process.
"""

from __future__ import annotations

import ctypes
import signal
from concurrent.futures import ThreadPoolExecutor as _RealThreadPool
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest
from sqlalchemy.orm import sessionmaker

from chart_patterns import jobs, parallel as par, scan, store
from chart_patterns.detectors.common import PatternHit

pytestmark = pytest.mark.unit


def _shout(symbol: str) -> str:
    return f"{str(symbol).upper()}!"


def _make_df(n: int = 80) -> pd.DataFrame:
    idx = pd.date_range("2026-01-01", periods=n, freq="D", tz="UTC")
    base = np.linspace(100.0, 120.0, n)
    return pd.DataFrame(
        {
            "open": base,
            "high": base + 1.0,
            "low": base - 1.0,
            "close": base,
            "volume": np.full(n, 1000.0),
        },
        index=idx,
    )


def _hit(symbol: str) -> PatternHit:
    return PatternHit(
        pattern_id="double_bottom",
        pattern_name="Double Bottom",
        family="reversal",
        direction="bullish",
        status="confirmed",
        quality="strong",
        confidence=70.0,
        start_date="2026-01-01",
        end_date="2026-02-01",
        start_price=100.0,
        end_price=110.0,
        breakout_level=110.0,
        target=120.0,
        stop=95.0,
        rr=2.0,
        bars_ago=1,
        volume_confirmed=True,
        trendlines=[[{"t": "2026-01-01", "price": 100.0}, {"t": "2026-02-01", "price": 110.0}]],
        notes="synthetic",
        symbol=symbol,
        timeframe="1D",
    )


@pytest.fixture
def cp_store(test_db_engine):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_db_engine)
    store.set_session_factory(factory)
    jobs.reset()
    try:
        yield factory
    finally:
        jobs.reset()
        store.reset_session_factory()


class _FakeLibc:
    def __init__(self, calls: list):
        self._calls = calls

    def prctl(self, *args):
        self._calls.append(args)
        return 0


def test_pdeathsig_helper_fails_soft(monkeypatch):
    """Any ctypes/libc error is swallowed; no exit, no raise."""
    exits: list = []
    monkeypatch.setattr(ctypes, "CDLL", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("no libc")))
    monkeypatch.setattr(par.os, "_exit", lambda code: exits.append(code))

    par.worker_init_pdeathsig()

    assert exits == []


def test_pdeathsig_helper_arms_prctl_when_parent_alive(monkeypatch):
    calls: list = []
    exits: list = []
    monkeypatch.setattr(ctypes, "CDLL", lambda *a, **k: _FakeLibc(calls))
    monkeypatch.setattr(par.os, "getppid", lambda: 12345)
    monkeypatch.setattr(par.os, "_exit", lambda code: exits.append(code))

    par.worker_init_pdeathsig()

    assert calls == [(1, int(signal.SIGTERM), 0, 0, 0)]
    assert exits == []


def test_pdeathsig_helper_exits_when_parent_already_dead(monkeypatch):
    calls: list = []
    exits: list = []
    monkeypatch.setattr(ctypes, "CDLL", lambda *a, **k: _FakeLibc(calls))
    monkeypatch.setattr(par.os, "getppid", lambda: 1)
    monkeypatch.setattr(par.os, "_exit", lambda code: exits.append(code))

    par.worker_init_pdeathsig()

    assert calls == [(1, int(signal.SIGTERM), 0, 0, 0)]
    assert exits == [1]


def test_parallel_process_pool_receives_pdeathsig_initializer(monkeypatch):
    """run_symbols passes the shared initializer and preserves input order."""
    captured: dict = {}

    class CapturingPool:
        def __init__(self, max_workers=None, mp_context=None, initializer=None, **kwargs):
            captured["max_workers"] = max_workers
            captured["mp_context"] = mp_context
            captured["initializer"] = initializer

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def map(self, fn, tasks, chunksize=1):
            return [fn(task) for task in tasks]

    monkeypatch.setattr(par, "ProcessPoolExecutor", CapturingPool)
    monkeypatch.setattr(par, "spawn_context", lambda: "SPAWN_CTX")
    syms = [f"S{i:02d}" for i in range(8)]
    values, mode = par.run_symbols_with_mode(_shout, syms, workers=2, use_processes=True)

    assert mode == "processes"
    assert values == [f"{s}!" for s in syms]
    assert captured["max_workers"] == 2
    assert captured["mp_context"] == "SPAWN_CTX"
    assert captured["initializer"] is par.worker_init_pdeathsig


class _CapturingProcessPool:
    """Thread-backed ProcessPoolExecutor stand-in capturing constructor kwargs."""

    instances: list = []

    def __init__(self, max_workers=None, mp_context=None, initializer=None, **kwargs):
        self.max_workers = max_workers
        self.mp_context = mp_context
        self.initializer = initializer
        self._pool = _RealThreadPool(max_workers=max_workers or 1)
        # reset per job; only the last job's instances matter in each test
        type(self).instances.append(self)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self._pool.shutdown(wait=True, cancel_futures=True)
        return False

    def submit(self, fn, *args, **kwargs):
        return self._pool.submit(fn, *args, **kwargs)

    def shutdown(self, wait=True, cancel_futures=False):
        self._pool.shutdown(wait=wait, cancel_futures=cancel_futures)


def test_scan_process_pool_receives_pdeathsig_initializer(cp_store, monkeypatch):
    """scan._open_pool passes the shared initializer and keeps spawn context."""
    _CapturingProcessPool.instances.clear()
    monkeypatch.setenv("PATTERN_SCAN_USE_PROCESSES", "1")
    monkeypatch.setattr(scan, "ProcessPoolExecutor", _CapturingProcessPool)
    monkeypatch.setattr(
        scan.candles,
        "fetch_for_timeframe",
        lambda symbol, timeframe, as_of_date=None, api_client=None, lookback_bars=None,
        include_partial_today=None, partial_bar=None: _make_df(80),
    )
    monkeypatch.setattr(
        scan, "engine_mod",
        SimpleNamespace(detect_patterns=lambda df, tf, s: [_hit(s)]),
    )
    monkeypatch.setattr(
        scan, "universes_mod",
        SimpleNamespace(get_universe=lambda uid: ["CCC", "AAA", "BBB"]),
    )

    job_id = "cpj_pdeathsig_scan"
    store.save_job(
        {
            "job_id": job_id,
            "universe": "nifty50",
            "timeframe": "1D",
            "status": "queued",
            "params": {"force": True, "use_processes": True},
        }
    )
    scan.run_job(job_id)

    row = store.get_job(job_id)
    assert row["status"] == "completed"
    assert row["done"] == 3 and row["total"] == 3
    assert len(_CapturingProcessPool.instances) == 1
    inst = _CapturingProcessPool.instances[0]
    assert inst.initializer is par.worker_init_pdeathsig
    assert inst.mp_context is not None
    assert type(inst.mp_context).__name__ == "SpawnContext"
    items, total, _ = store.query_results({"job_id": job_id})
    assert total == 3
    assert {i["symbol"] for i in items} == {"AAA", "BBB", "CCC"}
