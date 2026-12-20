"""Tests for GET /api/reports/profitability (synthetic frames, mocked universe/candles)."""
import json
import pickle
import threading
import time
from datetime import date
from types import SimpleNamespace

import pandas as pd
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import api.reports_api.profitability as pb

pytestmark = pytest.mark.unit


def _trend(n=120, start=100.0, step=0.6, vol=2000.0, end="2026-09-01"):
    idx = pd.date_range(end=end, periods=n, freq="D", tz="UTC")
    closes = [start + i * step for i in range(n)]
    df = pd.DataFrame(
        {
            "open": [c - 0.4 for c in closes],
            "high": [c + 0.5 for c in closes],
            "low": [c - 0.8 for c in closes],
            "close": closes,
            "volume": vol,
        },
        index=idx,
    )
    # One sharp breakout bar near the end so sr_breakout fires.
    df.iloc[-8] = [
        closes[-8] - 1.0, closes[-8] + 6.0, closes[-8] - 1.5, closes[-8] + 5.0, 9000.0,
    ]
    return df


def _flat(n=120, price=50.0, vol=1000.0, end="2026-09-01"):
    idx = pd.date_range(end=end, periods=n, freq="D", tz="UTC")
    return pd.DataFrame(
        {"open": price, "high": price + 0.1, "low": price - 0.1,
         "close": price, "volume": vol},
        index=idx,
    )


@pytest.fixture
def client(monkeypatch):
    frames = {"AAA": _trend(), "BBB": _flat()}
    import chart_patterns.universes as univ

    monkeypatch.setattr(univ, "get_universe", lambda u: ["AAA", "BBB"])
    import chart_patterns.candles as candles

    monkeypatch.setattr(
        candles, "fetch_for_timeframe",
        lambda symbol, *a, **k: frames.get(str(symbol).upper()),
    )
    monkeypatch.setattr(pb, "EXPERIMENT_FILES", [])
    pb.clear_cache()
    app = FastAPI()
    app.include_router(pb.router)
    with TestClient(app) as c:
        yield c
    pb.clear_cache()


class TestComputeMetrics:
    def test_empty(self):
        assert pb.compute_metrics([])["trades"] == 0

    def test_math(self):
        m = pb.compute_metrics([100.0, -50.0, 200.0])
        assert m["trades"] == 3
        assert m["win_rate"] == pytest.approx(66.67)
        assert m["net_pnl"] == pytest.approx(250.0)
        assert m["expectancy"] == pytest.approx(round(250.0 / 3, 2))
        assert m["profit_factor"] == pytest.approx(300.0 / 50.0)
        # Curve 100 -> 50 -> 250: trough 50 vs peak 100 => dd 50.
        assert m["max_dd"] == pytest.approx(50.0)

        # Breakeven 0.0 counts in trades but is neither a win nor a loss:
        # 1 win / 3 trades => 33.33 (percent), gross profit/loss unchanged.
        m = pb.compute_metrics([100.0, 0.0, -50.0])
        assert m["trades"] == 3
        assert m["win_rate"] == pytest.approx(33.33)
        assert m["net_pnl"] == pytest.approx(50.0)
        assert m["expectancy"] == pytest.approx(round(50.0 / 3, 2))
        assert m["profit_factor"] == pytest.approx(100.0 / 50.0)
        # Curve 100 -> 100 -> 50: trough 50 vs peak 100 => dd 50.
        assert m["max_dd"] == pytest.approx(50.0)

    def test_all_winners_no_div_zero(self):
        m = pb.compute_metrics([10.0, 20.0])
        assert m["profit_factor"] == pytest.approx(30.0)
        assert m["max_dd"] == pytest.approx(0.0)


class TestTradeCostSide:
    """Explicit sides are honoured; side-less records default to LONG."""

    @staticmethod
    def _canonical(entry, exit_, qty, side):
        from backtest.costs import calculate_trading_costs

        return calculate_trading_costs(entry, exit_, qty, side=side)["total_costs"]

    def test_no_side_defaults_to_long_even_when_exit_below_entry(self):
        # Long-only reports: a losing long must not be costed as a SHORT.
        assert pb._trade_cost(105.0, 100.0, 100) == self._canonical(
            105.0, 100.0, 100, "LONG"
        )

    def test_explicit_short_side_is_honoured(self):
        assert pb._trade_cost(105.0, 100.0, 100, side="SHORT") == self._canonical(
            105.0, 100.0, 100, "SHORT"
        )

    def test_explicit_long_side_is_honoured(self):
        assert pb._trade_cost(100.0, 105.0, 100, side="LONG") == self._canonical(
            100.0, 105.0, 100, "LONG"
        )


class TestEndpoint:
    def test_shape_and_sort(self, client):
        r = client.get("/api/reports/profitability?weeks=4&universe=nifty500")
        assert r.status_code == 200
        body = r.json()
        assert body["weeks"] == 4
        assert body["universe"] == "nifty500"
        assert "as_of" in body
        rows = body["strategies"]
        assert {row["id"] for row in rows} == set(pb.STRATEGIES)
        for row in rows:
            for key in ("trades", "win_rate", "net_pnl", "expectancy",
                        "profit_factor", "max_dd", "avg_hold_days"):
                assert key in row
        nets = [row["net_pnl"] for row in rows]
        assert nets == sorted(nets, reverse=True)
        for sig in body["top_signals"]:
            for key in ("symbol", "strategy", "entry_date", "entry", "exit", "net"):
                assert key in sig
        assert len(body["top_signals"]) <= pb.TOP_SIGNALS_LIMIT

    def test_weeks_capped(self, client):
        r = client.get("/api/reports/profitability?weeks=99&universe=nifty500")
        assert r.status_code == 200
        assert r.json()["weeks"] == pb.WEEKS_MAX

    def test_cache_second_hit(self, client):
        first = client.get("/api/reports/profitability?weeks=2&universe=nifty500").json()
        assert first["cached"] is False
        second = client.get("/api/reports/profitability?weeks=2&universe=nifty500").json()
        assert second["cached"] is True
        assert second["strategies"] == first["strategies"]

    def test_top_signals_ordered_by_net(self, client):
        body = client.get("/api/reports/profitability?weeks=4&universe=nifty500").json()
        nets = [sig["net"] for sig in body["top_signals"]]
        assert nets == sorted(nets, reverse=True)

    def test_fail_soft_never_500(self, monkeypatch):
        import chart_patterns.candles as candles
        import chart_patterns.universes as univ

        monkeypatch.setattr(univ, "get_universe", lambda u: ["AAA"])
        monkeypatch.setattr(
            candles, "fetch_for_timeframe",
            lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")),
        )
        monkeypatch.setattr(pb, "EXPERIMENT_FILES", [])
        pb.clear_cache()
        app = FastAPI()
        app.include_router(pb.router)
        with TestClient(app) as c:
            r = c.get("/api/reports/profitability?weeks=4&universe=nifty500")
            assert r.status_code == 200
            body = r.json()
            assert body["strategies"]
            assert body["top_signals"] == []
        pb.clear_cache()


class _CountingDate:
    """Index value whose strftime is counted — proves dates are formatted lazily."""

    def __init__(self, label: str, counter: list[int]):
        self._label = label
        self._counter = counter

    def strftime(self, fmt: str) -> str:
        self._counter[0] += 1
        return self._label

    def __str__(self) -> str:
        return self._label


def test_frame_to_lists_keeps_raw_index_without_formatting():
    counter = [0]
    df = _trend(120)
    df.index = pd.Index([_CountingDate(f"2026-09-{i + 1:02d}", counter) for i in range(120)])
    lists = pb._frame_to_lists(df)
    assert counter[0] == 0
    assert lists["dates"] is df.index
    assert pb._date_label(df.index[0]) == "2026-09-01"
    assert counter[0] == 1


def test_compute_report_formats_dates_only_for_signal_bars(monkeypatch):
    counter = [0]

    def frame(seed: int):
        df = _trend(120, start=100.0 + seed)
        df.index = pd.Index(
            [_CountingDate(f"2026-09-{i + 1:02d}", counter) for i in range(120)]
        )
        return df

    frames = {"AAA": frame(0), "BBB": frame(1)}
    import chart_patterns.candles as candles
    import chart_patterns.universes as univ

    monkeypatch.setattr(univ, "get_universe", lambda u: list(frames))
    monkeypatch.setattr(
        candles, "fetch_for_timeframe",
        lambda sym, *a, **k: frames.get(str(sym).upper()),
    )
    monkeypatch.setattr(pb, "EXPERIMENT_FILES", [])
    pb.clear_cache()
    payload = pb.compute_report(4, "nifty500")

    # 240 bars scanned; eager formatting would call strftime 240 times.
    assert counter[0] < 120
    labels = {f"2026-09-{i + 1:02d}" for i in range(120)}
    assert payload["top_signals"]
    assert all(sig["entry_date"] in labels for sig in payload["top_signals"])


def test_compute_report_uses_lagging_daily_cache_without_fetch(monkeypatch, tmp_path):
    """Profitability tolerates a two-session-lag 1D cache when charts would not.

    The cold path used to reject the frame and fan out 60 live Upstox fetches;
    this synthetic cache hit must feed the report with zero feed calls.
    """
    import chart_patterns.candles as candles
    import chart_patterns.universes as univ
    import market_data.market_data as md

    frame = _trend(120)
    assert {"open", "high", "low", "close", "volume"} <= set(frame.columns)
    monkeypatch.setattr(candles, "CACHE_DIR", tmp_path)
    path = candles._cache_path("1D", "AAA")
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as f:
        pickle.dump(frame, f)
    # Fri 2026-10-02 against last completed Tue 2026-10-06 = two sessions.
    with open(path.with_suffix(".meta"), "w") as f:
        json.dump({"ts": time.time(), "session": "2026-10-02"}, f)

    monkeypatch.setattr("trading.utils.is_market_open", lambda *a, **k: False)
    monkeypatch.setattr("trading.utils.is_trading_holiday", lambda d: False)
    monkeypatch.setattr(
        candles, "_last_completed_session", lambda now=None: date(2026, 10, 6)
    )
    fetch_calls: list = []

    def _no_fetch(*args, **kwargs):
        fetch_calls.append((args, kwargs))
        return None

    monkeypatch.setattr(md, "fetch_candles_for_timeframe", _no_fetch)
    monkeypatch.setattr(univ, "get_universe", lambda u: ["AAA"])
    monkeypatch.setattr(pb, "EXPERIMENT_FILES", [])
    pb.clear_cache()

    payload = pb.compute_report(4, "nifty500")

    assert fetch_calls == []
    assert sum(row["trades"] for row in payload["strategies"]) > 0
    for row in payload["strategies"]:
        assert {
            "id", "label", "trades", "win_rate", "net_pnl", "expectancy",
            "profit_factor", "max_dd", "avg_hold_days",
        } <= set(row)
    for sig in payload["top_signals"]:
        assert {"symbol", "strategy", "entry_date", "entry", "exit", "net"} <= set(sig)


def test_ema_cross_series_matches_pandas_adjust_false():
    closes = [100.0 + i * 0.37 + (i % 7) for i in range(300)]
    e12, e26 = pb._ema_cross_series(closes)
    series = pd.Series(closes, dtype=float)
    assert e12 == pytest.approx(series.ewm(span=12, adjust=False).mean().tolist(), abs=1e-9)
    assert e26 == pytest.approx(series.ewm(span=26, adjust=False).mean().tolist(), abs=1e-9)
    assert pb._ema_cross_series([]) == ([], [])


def _fake_payload(weeks, universe, *, trades=3):
    payload = pb._empty_payload(weeks, universe)
    if trades:
        payload["strategies"][0]["trades"] = trades
        payload["top_signals"] = [{
            "symbol": "AAA", "strategy": "orb", "entry_date": "2026-09-01",
            "entry": 100.0, "exit": 101.0, "net": 50.0,
        }]
    return payload


class TestCacheSingleFlightAndTtl:
    def test_ttl_constants(self):
        assert pb.CACHE_TTL_SECONDS == 600
        assert pb.EMPTY_CACHE_TTL_SECONDS == 60

    def test_is_empty_payload_shape(self):
        assert pb._is_empty_payload(pb._empty_payload(4, "nifty500"))
        assert not pb._is_empty_payload(_fake_payload(4, "nifty500", trades=1))
        # Signals present (e.g. experiment-file entries) -> not the zeroed shape.
        files_only = pb._empty_payload(4, "nifty500")
        files_only["top_signals"] = [{"symbol": "AAA"}]
        assert not pb._is_empty_payload(files_only)
        assert pb._is_empty_payload({})
        assert pb._is_empty_payload(None)

    def test_concurrent_cold_requests_compute_once(self, monkeypatch):
        calls = []
        calls_lock = threading.Lock()

        def spy(weeks, universe):
            with calls_lock:
                calls.append((weeks, universe))
            time.sleep(0.3)  # widen the cold window so rivals pile up
            return _fake_payload(weeks, universe)

        monkeypatch.setattr(pb, "compute_report", spy)
        pb.clear_cache()
        try:
            results, errors = [], []
            start = threading.Barrier(8)

            def worker():
                try:
                    start.wait(timeout=10)
                    results.append(pb.get_profitability(weeks=4, universe="nifty500"))
                except Exception as exc:  # noqa: BLE001 - asserted below
                    errors.append(exc)

            threads = [threading.Thread(target=worker) for _ in range(8)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=20)
        finally:
            pb.clear_cache()

        assert errors == []
        assert len(results) == 8
        # Refcounted locks clean themselves up once no caller holds/waits.
        assert pb._flight_locks == {}
        assert pb._flight_refs == {}
        assert calls == [(4, "nifty500")]
        # Exactly the leader computes (cached=False); the coalesced
        # waiters return its payload as a cache hit.
        assert sum(r["cached"] is False for r in results) == 1
        assert all(r["strategies"] == results[0]["strategies"] for r in results)

    def test_different_keys_compute_in_parallel(self, monkeypatch):
        calls = []
        calls_lock = threading.Lock()
        rendezvous = threading.Barrier(2)

        def spy(weeks, universe):
            with calls_lock:
                calls.append(weeks)
            # Both computes must be in flight at once; a single global
            # lock would stall here until the barrier times out.
            rendezvous.wait(timeout=10)
            return _fake_payload(weeks, universe)

        monkeypatch.setattr(pb, "compute_report", spy)
        pb.clear_cache()
        try:
            results, errors = [], []

            def worker(weeks):
                try:
                    results.append(pb.get_profitability(weeks=weeks, universe="nifty500"))
                except Exception as exc:  # noqa: BLE001 - asserted below
                    errors.append(exc)

            threads = [threading.Thread(target=worker, args=(w,)) for w in (4, 5)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=20)
        finally:
            pb.clear_cache()

        assert errors == []
        assert sorted(calls) == [4, 5]
        assert len(results) == 2
        assert all(r["cached"] is False for r in results)
        assert all(r["strategies"][0]["trades"] == 3 for r in results)

    def test_empty_payload_uses_short_ttl(self, monkeypatch):
        now = [1000.0]
        monkeypatch.setattr(pb, "time", SimpleNamespace(time=lambda: now[0]))
        calls = []

        def spy(weeks, universe):
            calls.append(weeks)
            return _fake_payload(weeks, universe, trades=0)

        monkeypatch.setattr(pb, "compute_report", spy)
        pb.clear_cache()
        try:
            first = pb.get_profitability(weeks=4, universe="nifty500")
            assert first["cached"] is False
            now[0] += pb.EMPTY_CACHE_TTL_SECONDS - 1
            assert pb.get_profitability(weeks=4, universe="nifty500")["cached"] is True
            assert calls == [4]
            now[0] += 2  # past the short TTL
            third = pb.get_profitability(weeks=4, universe="nifty500")
            assert third["cached"] is False
            assert calls == [4, 4]
            assert pb.get_profitability(weeks=4, universe="nifty500")["cached"] is True
        finally:
            pb.clear_cache()

    def test_nonempty_payload_keeps_full_ttl(self, monkeypatch):
        now = [1000.0]
        monkeypatch.setattr(pb, "time", SimpleNamespace(time=lambda: now[0]))
        calls = []

        def spy(weeks, universe):
            calls.append(weeks)
            return _fake_payload(weeks, universe, trades=3)

        monkeypatch.setattr(pb, "compute_report", spy)
        pb.clear_cache()
        try:
            first = pb.get_profitability(weeks=4, universe="nifty500")
            assert first["cached"] is False
            now[0] += pb.EMPTY_CACHE_TTL_SECONDS + 1  # past short TTL, still fresh
            assert pb.get_profitability(weeks=4, universe="nifty500")["cached"] is True
            assert calls == [4]
            now[0] += pb.CACHE_TTL_SECONDS  # past the full TTL
            third = pb.get_profitability(weeks=4, universe="nifty500")
            assert third["cached"] is False
            assert calls == [4, 4]
        finally:
            pb.clear_cache()
