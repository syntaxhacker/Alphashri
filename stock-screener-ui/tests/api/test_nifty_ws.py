"""Tests for the Nifty report WebSocket push endpoints.

Uses a minimal FastAPI app with only ``nifty_ws.router`` mounted, so the
full API lifespan (background tasks, DB, Redis) never runs.
"""

import uuid
from unittest.mock import AsyncMock, patch

import asyncio

import pytest
from fastapi import FastAPI, WebSocketDisconnect
from fastapi.testclient import TestClient

from api.auth import create_access_token
from api.reports_api import nifty as nifty_report
from api.reports_api import nifty_stream
from api.reports_api import nifty_ws as nifty_ws_module
from api.reports_api.nifty_ws import router as nifty_ws_router

pytestmark = pytest.mark.unit

_TOKEN, _ = create_access_token(999)


def _auth(path: str) -> str:
    """Append the required access token to a WS path."""
    sep = "&" if "?" in path else "?"
    return f"{path}{sep}token={_TOKEN}"


def _make_client() -> TestClient:
    app = FastAPI()
    app.include_router(nifty_ws_router)
    return TestClient(app)


@pytest.fixture(autouse=True)
def _clear_live_cache():
    """The WS goes through the shared 5s `get_cached_live` — clear it per test
    so a monkeypatched `_compute_live` is actually exercised."""
    nifty_report._live_cache.clear()
    nifty_report._live_ws_cache.clear()
    yield
    nifty_report._live_cache.clear()
    nifty_report._live_ws_cache.clear()


def _tiny_report() -> dict:
    return {"mode": "live", "spot": 22700.0, "fetched_at": "2026-10-16T10:00:00+05:30"}


def test_report_first_frame():
    client = _make_client()
    report = _tiny_report()
    with patch(
        "api.reports_api.nifty._compute_live",
        new=AsyncMock(return_value=report),
    ):
        with client.websocket_connect(_auth("/ws/nifty/report")) as ws:
            frame = ws.receive_json()
    assert frame == {"type": "report", "data": report}


def test_report_first_frame_with_expiry_param():
    client = _make_client()
    report = _tiny_report()
    compute = AsyncMock(return_value=report)
    with patch("api.reports_api.nifty._compute_live", new=compute):
        with client.websocket_connect(_auth("/ws/nifty/report?expiry=2026-10-29")) as ws:
            frame = ws.receive_json()
    assert frame["type"] == "report"
    assert frame["data"] == report
    compute.assert_called_with("2026-10-29")


def test_report_compute_failure_sends_error_and_survives():
    client = _make_client()
    good = _tiny_report()
    compute = AsyncMock(side_effect=[RuntimeError("boom"), good])
    with patch("api.reports_api.nifty._compute_live", new=compute):
        with client.websocket_connect(_auth("/ws/nifty/report")) as ws:
            err = ws.receive_json()
            assert err["type"] == "error"
            assert "boom" in err["message"]
            # Loop stays alive: the next 2s tick pushes the good report.
            # (An aux frame may interleave — skip past it.)
            for _ in range(5):
                nxt = ws.receive_json()
                if nxt.get("type") == "aux":
                    continue
                break
            assert nxt == {"type": "report", "data": good}


def test_bursts_snapshot_and_live_event():
    client = _make_client()
    snap_id = f"test-snap-{uuid.uuid4()}"
    live_id = f"test-live-{uuid.uuid4()}"
    snapshot_event = {"id": snap_id, "severity": "info", "detail": "pre-connect"}
    nifty_stream.publish([snapshot_event])
    try:
        with client.websocket_connect(_auth("/ws/nifty/bursts")) as ws:
            snapshot = ws.receive_json()
            assert snapshot["type"] == "snapshot"
            assert snapshot_event in snapshot["data"]

            live_event = {"id": live_id, "severity": "info", "detail": "post-connect"}
            nifty_stream.publish([live_event])
            burst = ws.receive_json()
            assert burst == {"type": "burst", "data": live_event}
    finally:
        # Keep the bounded deque clean for other tests.
        nifty_stream._seen_ids.discard(snap_id)
        nifty_stream._seen_ids.discard(live_id)


@pytest.mark.parametrize(
    "path",
    [
        "/ws/nifty/report",
        "/ws/nifty/report?token=bad-token",
        "/ws/nifty/bursts",
        "/ws/nifty/bursts?token=bad-token",
    ],
)
def test_missing_or_invalid_token_rejected_at_handshake(path):
    client = _make_client()
    with pytest.raises(Exception) as exc_info:
        with client.websocket_connect(path) as ws:
            ws.receive_json()
    # Pre-accept HTTPException(401) surfaces as a handshake denial.
    assert getattr(exc_info.value, "status_code", None) == 401


def _tiny_tape_raw() -> list[dict]:
    return [
        {"t": "2026-10-16T09:15:00+05:30", "spot": 22700.0,
         "ce_oi": 1000, "pe_oi": 1200, "ce_vol": 500, "pe_vol": 600,
         "pcr_oi": 1.2, "strikes_top": [{"strike": 22700}]},
        {"t": "2026-10-16T09:16:00+05:30", "spot": 22710.0,
         "ce_oi": 1100, "pe_oi": 1250, "ce_vol": 700, "pe_vol": 650,
         "pcr_oi": 1.14, "strikes_top": [{"strike": 22700}]},
    ]


def _tiny_sensex() -> dict:
    return {"symbol": "SENSEX", "expiry": "2026-10-20", "spot": 81400.0,
            "fetched_at": "2026-10-16T10:00:00+05:30"}


def test_aux_frame_has_tape_and_sensex():
    client = _make_client()
    report = _tiny_report()
    sensex = _tiny_sensex()
    nifty_report._sensex_cache.pop("default", None)
    with patch(
        "api.reports_api.nifty._compute_live",
        new=AsyncMock(return_value=report),
    ), patch(
        "api.reports_api.nifty_ws.nifty_report.read_tape",
        return_value=_tiny_tape_raw(),
    ), patch(
        "api.reports_api.nifty._compute_sensex_live",
        new=AsyncMock(return_value=sensex),
    ):
        with client.websocket_connect(_auth("/ws/nifty/report")) as ws:
            first = ws.receive_json()
            # The existing report frame still arrives first.
            assert first == {"type": "report", "data": report}
            aux = ws.receive_json()
    nifty_report._sensex_cache.pop("default", None)
    assert aux["type"] == "aux"
    assert set(aux["tape"].keys()) == {"date", "interval_sec", "baseline_t", "rows"}
    assert aux["tape"]["interval_sec"] == nifty_report.TAPE_INTERVAL_SEC
    assert len(aux["tape"]["rows"]) == 2
    assert aux["tape"]["baseline_t"] == aux["tape"]["rows"][0]["t"]
    assert aux["sensex"] == sensex


def test_aux_tape_is_chain_trimmed_like_the_http_endpoint():
    """The WS aux frame must not reintroduce the full-chain payload.

    ``_build_tape_payload`` hand-builds the same ``{date, interval_sec,
    baseline_t, rows}`` shape as ``GET /nifty/tape``; an untrimmed aux frame
    would put the 2.3 MB chain back on the socket path.
    """
    chain = {str(20000 + i * 50): [10.0, 12.0, 1000 + i, 900 + i, 10, 12]
             for i in range(0, 142)}
    spot = 22_700.0
    raw = [
        {"t": "2026-10-16T09:15:00+05:30", "spot": spot,
         "ce_oi": 1000, "pe_oi": 1200, "ce_vol": 500, "pe_vol": 600,
         "pcr_oi": 1.2, "strikes_top": [{"strike": 22_700}], "chain": chain},
    ]
    with patch(
        "api.reports_api.nifty_ws.nifty_report.read_tape",
        return_value=raw,
    ), patch(
        "api.reports_api.nifty_ws.nifty_report._today_str",
        return_value="2026-10-16",
    ):
        payload = nifty_ws_module._build_tape_payload()
    assert payload is not None
    row = payload["rows"][0]
    assert len(row["chain"]) < len(chain)
    assert row["chain_truncated"] is True
    assert row["chain_window_pts"] == nifty_report.TAPE_CHAIN_WINDOW_PTS
    # The row's own spot ± window is what the heatmap paints.
    visible = {k for k in chain
               if abs(float(k) - spot) <= nifty_report.TAPE_CHAIN_WINDOW_PTS}
    assert visible <= set(row["chain"])


def test_aux_frame_nulls_when_no_tape_and_sensex_fails():
    client = _make_client()
    report = _tiny_report()
    nifty_report._sensex_cache.pop("default", None)
    with patch(
        "api.reports_api.nifty._compute_live",
        new=AsyncMock(return_value=report),
    ), patch(
        "api.reports_api.nifty_ws.nifty_report.read_tape",
        return_value=[],
    ), patch(
        "api.reports_api.nifty._compute_sensex_live",
        new=AsyncMock(side_effect=RuntimeError("sensex down")),
    ):
        with client.websocket_connect(_auth("/ws/nifty/report")) as ws:
            first = ws.receive_json()
            assert first == {"type": "report", "data": report}
            aux = ws.receive_json()
    nifty_report._sensex_cache.pop("default", None)
    assert aux == {"type": "aux", "tape": None, "sensex": None}


@pytest.fixture
def _reset_spot_state():
    """Save/restore the shared SPOT poller state so tick tests are isolated."""
    saved_spot = dict(nifty_ws_module._last_spot)
    saved_day_open = nifty_ws_module._day_open
    saved_task = nifty_ws_module._spot_tick_task
    nifty_ws_module._spot_tick_task = None
    # A leaked poller (the conftest client boots the real app) can leave a
    # live spot behind, so tests would assert against market data.
    nifty_ws_module._reset_spot_state_for_tests()
    yield
    nifty_ws_module._reset_spot_state_for_tests()
    with nifty_ws_module._spot_lock:
        nifty_ws_module._last_spot.update(saved_spot)
    nifty_ws_module._day_open = saved_day_open
    try:
        task = nifty_ws_module._spot_tick_task
        if task is not None and not task.done():
            task.cancel()
    except Exception:
        pass
    nifty_ws_module._spot_tick_task = saved_task


def test_tick_frame_emitted_when_spot_available(_reset_spot_state, monkeypatch):
    # Don't wait a real loop interval for the first tick (same as the
    # no-tick test below); the assertions are unchanged.
    monkeypatch.setattr(nifty_ws_module, "REPORT_INTERVAL_SEC", 0.05)
    monkeypatch.setattr(nifty_ws_module, "TICK_MIN_INTERVAL_SEC", 0.05)
    client = _make_client()
    report = _tiny_report()
    tick_ts = "2026-10-16T10:00:01+05:30"
    with patch.object(
        nifty_ws_module,
        "_last_spot",
        {"spot": 22750.0, "ts": tick_ts, "change_pct": 0.22},
    ), patch(
        "api.reports_api.nifty._compute_live",
        new=AsyncMock(return_value=report),
    ):
        with client.websocket_connect(_auth("/ws/nifty/report")) as ws:
            # The existing report frame must still arrive first.
            first = ws.receive_json()
            assert first == {"type": "report", "data": report}
            # Aux is always second on connect; the tick follows on the
            # first 2s loop iteration (spot is already available).
            second = ws.receive_json()
            assert second["type"] == "aux"
            tick = ws.receive_json()
    assert tick == {
        "type": "tick",
        "spot": 22750.0,
        "ts": tick_ts,
        "change_pct": 0.22,
    }


def test_no_tick_frame_when_spot_unavailable(_reset_spot_state, monkeypatch):
    """With no SPOT reading the loop emits heartbeats but never a tick."""
    monkeypatch.setattr(nifty_ws_module, "REPORT_INTERVAL_SEC", 0.05)
    monkeypatch.setattr(nifty_ws_module, "REPORT_HEARTBEAT_SEC", 0.05)
    client = _make_client()
    report = _tiny_report()
    nifty_ws_module._reset_spot_state_for_tests()
    nifty_report._sensex_cache.pop("default", None)
    with patch(
        "api.reports_api.nifty._compute_live",
        new=AsyncMock(return_value=report),
    ), patch(
        "api.reports_api.nifty_ws.nifty_report.read_tape",
        return_value=[],
    ), patch(
        "api.reports_api.nifty._compute_sensex_live",
        new=AsyncMock(side_effect=RuntimeError("sensex down")),
    ):
        with client.websocket_connect(_auth("/ws/nifty/report")) as ws:
            first = ws.receive_json()
            assert first == {"type": "report", "data": report}
            second = ws.receive_json()
            assert second == {"type": "aux", "tape": None, "sensex": None}
            # No spot -> the next prompt frames are heartbeats, never ticks.
            for _ in range(3):
                frame = ws.receive_json()
                assert frame["type"] == "heartbeat"
    nifty_report._sensex_cache.pop("default", None)
    assert nifty_ws_module.latest_spot()["spot"] is None


def test_tick_sent_only_once_when_spot_unchanged(_reset_spot_state, monkeypatch):
    """A tick fires once per spot change; steady spot yields heartbeats."""
    monkeypatch.setattr(nifty_ws_module, "REPORT_INTERVAL_SEC", 0.05)
    monkeypatch.setattr(nifty_ws_module, "REPORT_HEARTBEAT_SEC", 0.05)
    client = _make_client()
    report = _tiny_report()
    tick_ts = "2026-10-16T10:00:01+05:30"
    nifty_report._sensex_cache.pop("default", None)
    with patch.object(
        nifty_ws_module,
        "_last_spot",
        {"spot": 22750.0, "ts": tick_ts, "change_pct": 0.22},
    ), patch(
        "api.reports_api.nifty._compute_live",
        new=AsyncMock(return_value=report),
    ), patch(
        "api.reports_api.nifty_ws.nifty_report.read_tape",
        return_value=[],
    ), patch(
        "api.reports_api.nifty._compute_sensex_live",
        new=AsyncMock(side_effect=RuntimeError("sensex down")),
    ):
        with client.websocket_connect(_auth("/ws/nifty/report")) as ws:
            assert ws.receive_json() == {"type": "report", "data": report}
            assert ws.receive_json() == {"type": "aux", "tape": None, "sensex": None}
            frames = [ws.receive_json() for _ in range(4)]
    nifty_report._sensex_cache.pop("default", None)
    ticks = [f for f in frames if f.get("type") == "tick"]
    assert len(ticks) == 1
    assert ticks[0] == {
        "type": "tick",
        "spot": 22750.0,
        "ts": tick_ts,
        "change_pct": 0.22,
    }
    assert all(f["type"] == "heartbeat" for f in frames if f.get("type") != "tick")


async def test_spot_tick_task_market_hours_gated(_reset_spot_state, monkeypatch):
    """When the market is closed the poller must not call get_spot_price."""
    monkeypatch.setattr("trading.utils.is_derivatives_open", lambda *a, **k: False)
    calls: list = []

    async def _counter(underlying: str):
        calls.append(underlying)
        return {"status": "ok", "underlying": underlying, "spot": 22700.0}

    monkeypatch.setattr("api.options.get_spot_price", _counter)
    task = asyncio.create_task(nifty_ws_module.nifty_spot_tick_task(interval_sec=0.01))
    try:
        await asyncio.sleep(0.05)
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    assert calls == []


async def test_spot_tick_task_never_raises_on_poll_error(
    _reset_spot_state, monkeypatch
):
    """A failing get_spot_price keeps the previous value and never raises."""
    monkeypatch.setattr("trading.utils.is_derivatives_open", lambda *a, **k: True)

    async def _raiser(underlying: str):
        raise RuntimeError("upstox down")

    monkeypatch.setattr("api.options.get_spot_price", _raiser)
    task = asyncio.create_task(nifty_ws_module.nifty_spot_tick_task(interval_sec=0.01))
    try:
        await asyncio.sleep(0.05)
        assert not task.done(), "poller task must survive poll errors"
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    assert nifty_ws_module.latest_spot()["spot"] is None


async def test_spot_tick_task_stores_spot_and_change_pct(
    _reset_spot_state, monkeypatch
):
    """On success the poller publishes spot + day-open-relative change_pct."""
    monkeypatch.setattr("trading.utils.is_derivatives_open", lambda *a, **k: True)

    async def _ok(underlying: str):
        assert underlying == "NIFTY"
        return {"status": "ok", "underlying": underlying, "spot": 22700.0}

    monkeypatch.setattr("api.options.get_spot_price", _ok)
    task = asyncio.create_task(nifty_ws_module.nifty_spot_tick_task(interval_sec=0.01))
    try:
        await asyncio.sleep(0.05)
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    snap = nifty_ws_module.latest_spot()
    assert snap["spot"] == 22700.0
    assert snap["ts"] is not None
    assert snap["change_pct"] == 0.0  # first reading is its own baseline


async def test_start_nifty_spot_tick_task_is_idempotent(
    _reset_spot_state, monkeypatch
):
    """Double-start returns the running task instead of spawning a second."""
    monkeypatch.setattr("trading.utils.is_derivatives_open", lambda *a, **k: False)
    first = nifty_ws_module.start_nifty_spot_tick_task(interval_sec=0.01)
    second = nifty_ws_module.start_nifty_spot_tick_task(interval_sec=0.01)
    try:
        assert first is second
        assert not first.done()
    finally:
        first.cancel()
        try:
            await first
        except asyncio.CancelledError:
            pass


def test_report_uses_live_path_when_md_live():
    """With nifty_md live the WS serves get_live_report (report frame first)."""
    client = _make_client()
    report = _tiny_report()
    live = AsyncMock(return_value=report)
    with patch("api.reports_api.nifty.get_live_report", new=live):
        with client.websocket_connect(_auth("/ws/nifty/report?expiry=2026-10-29")) as ws:
            frame = ws.receive_json()
    assert frame == {"type": "report", "data": report}
    live.assert_called_with("2026-10-29")




def test_spot_source_defaults_to_v3(monkeypatch):
    monkeypatch.delenv("NIFTY_SPOT_SOURCE", raising=False)
    from api import options as options_module

    assert nifty_ws_module._spot_source() == "v3"
    assert options_module.spot_source() == "v3"
    assert options_module.spot_request("v3")[1] == "/v3/market-quote/ohlc"


def test_spot_source_invalid_value_falls_back_to_v3(monkeypatch):
    monkeypatch.setenv("NIFTY_SPOT_SOURCE", "carrier-pigeon")
    assert nifty_ws_module._spot_source() == "v3"


def test_ws_spot_reads_the_pooled_md_feed_when_live(monkeypatch):
    class _Md:
        def is_live(self):
            return True

        def snapshot(self):
            return {"spot": 22_755.0}

    monkeypatch.setattr(nifty_report, "_nifty_md", lambda: _Md())
    assert nifty_ws_module._ws_spot() == 22_755.0


def test_ws_spot_is_zero_when_the_feed_is_not_live(monkeypatch):
    class _Md:
        def is_live(self):
            return False

        def snapshot(self):
            return {"spot": 22_755.0}

    monkeypatch.setattr(nifty_report, "_nifty_md", lambda: _Md())
    assert nifty_ws_module._ws_spot() == 0.0
    monkeypatch.setattr(nifty_report, "_nifty_md", lambda: None)
    assert nifty_ws_module._ws_spot() == 0.0


async def test_spot_tick_uses_ws_and_skips_rest_when_live(
    _reset_spot_state, monkeypatch
):
    monkeypatch.setattr("trading.utils.is_derivatives_open", lambda *a, **k: True)
    monkeypatch.setenv("NIFTY_SPOT_SOURCE", "ws")
    monkeypatch.setattr(nifty_ws_module, "_ws_spot", lambda: 22_755.0)
    rest_calls: list = []

    async def _rest(underlying: str):
        rest_calls.append(underlying)
        return {"status": "ok", "underlying": underlying, "spot": 1.0}

    monkeypatch.setattr("api.options.get_spot_price", _rest)
    task = asyncio.create_task(nifty_ws_module.nifty_spot_tick_task(interval_sec=0.01))
    try:
        await asyncio.sleep(0.05)
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    assert nifty_ws_module.latest_spot()["spot"] == 22_755.0
    assert rest_calls == []


async def test_spot_tick_falls_back_to_rest_when_ws_is_not_live(
    _reset_spot_state, monkeypatch
):
    monkeypatch.setattr("trading.utils.is_derivatives_open", lambda *a, **k: True)
    monkeypatch.setenv("NIFTY_SPOT_SOURCE", "ws")
    monkeypatch.setattr(nifty_ws_module, "_ws_spot", lambda: 0.0)
    rest_calls: list = []

    async def _rest(underlying: str):
        rest_calls.append(underlying)
        return {"status": "ok", "underlying": underlying, "spot": 22_700.0, "source": "v3"}

    monkeypatch.setattr("api.options.get_spot_price", _rest)
    task = asyncio.create_task(nifty_ws_module.nifty_spot_tick_task(interval_sec=0.01))
    try:
        await asyncio.sleep(0.05)
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    assert rest_calls and set(rest_calls) == {"NIFTY"}
    assert nifty_ws_module.latest_spot()["spot"] == 22_700.0


async def test_spot_tick_1s_tape_shape_is_unchanged(_reset_spot_state, monkeypatch):
    """The tick persister still sees exactly {spot, ts, change_pct}."""
    monkeypatch.setattr("trading.utils.is_derivatives_open", lambda *a, **k: True)
    monkeypatch.delenv("NIFTY_SPOT_SOURCE", raising=False)

    async def _ok(underlying: str):
        return {"status": "ok", "underlying": underlying, "spot": 22_700.0, "source": "v3"}

    monkeypatch.setattr("api.options.get_spot_price", _ok)
    task = asyncio.create_task(nifty_ws_module.nifty_spot_tick_task(interval_sec=0.01))
    try:
        await asyncio.sleep(0.05)
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    assert set(nifty_ws_module.latest_spot()) == {"spot", "ts", "change_pct"}


def test_breadth_keepwarm_switch(monkeypatch):
    monkeypatch.delenv("NIFTY_BREADTH_HISTORY", raising=False)
    monkeypatch.setenv("CI_MODE", "1")
    assert nifty_ws_module._breadth_keepwarm_enabled() is False
    monkeypatch.delenv("CI_MODE")
    assert nifty_ws_module._breadth_keepwarm_enabled() is True
    monkeypatch.setenv("NIFTY_BREADTH_HISTORY", "0")
    assert nifty_ws_module._breadth_keepwarm_enabled() is False


async def test_spot_tick_keeps_breadth_history_warm(
    _reset_spot_state, monkeypatch
):
    """Breadth refreshes from the report loop, not only from a browser poll."""
    monkeypatch.setattr("trading.utils.is_derivatives_open", lambda *a, **k: True)
    monkeypatch.delenv("NIFTY_SPOT_SOURCE", raising=False)
    monkeypatch.setattr(nifty_ws_module, "BREADTH_KEEPWARM_SEC", 0.0)
    monkeypatch.setattr(nifty_ws_module, "_breadth_keepwarm_enabled", lambda: True)
    refreshes: list = []

    async def _ok(underlying: str):
        return {"status": "ok", "underlying": underlying, "spot": 22_700.0}

    monkeypatch.setattr("api.options.get_spot_price", _ok)
    monkeypatch.setattr(
        "api.reports_api.breadth.refresh", lambda *a, **k: refreshes.append(1)
    )
    task = asyncio.create_task(nifty_ws_module.nifty_spot_tick_task(interval_sec=0.01))
    try:
        await asyncio.sleep(0.05)
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    assert refreshes


def _tf_bars(n=60):
    out = []
    for i in range(n):
        hh, mm = divmod(555 + i, 60)
        c = float(100 + i)
        out.append({
            "time": f"2026-10-16T{hh:02d}:{mm:02d}:00+05:30",
            "open": c, "high": c + 2, "low": c - 2, "close": c, "volume": 10,
        })
    return out


def _manual_ema_tail(closes, period):
    k = 2.0 / (period + 1.0)
    e = sum(closes[:period]) / period
    for v in closes[period:]:
        e = v * k + e * (1.0 - k)
    return e


def _tf_report():
    bars = _tf_bars()
    return {
        "mode": "live", "spot": 22700.0,
        "fetched_at": "2026-10-16T10:00:00+05:30",
        "intraday": bars, "candles": list(bars), "emas": [],
        "strength": {"ema9": 42.0, "ema20": 41.0},
    }


@pytest.mark.parametrize("path", ["/ws/nifty/report", "/ws/nifty/report?tf=1m"])
def test_report_tf_default_and_1m_are_identical(path):
    client = _make_client()
    report = _tf_report()
    with patch(
        "api.reports_api.nifty._compute_live",
        new=AsyncMock(return_value=report),
    ):
        with client.websocket_connect(_auth(path)) as ws:
            frame = ws.receive_json()
    assert frame == {"type": "report", "data": report}
    assert "timeframe" not in frame["data"]
    assert len(frame["data"]["intraday"]) == 60


@pytest.mark.parametrize(
    "tf, bins, first_close",
    [("5m", 12, 104.0), ("15m", 4, 114.0)],
)
def test_report_tf_wide_resamples_and_aligns_emas(tf, bins, first_close):
    client = _make_client()
    report = _tf_report()
    with patch(
        "api.reports_api.nifty._compute_live",
        new=AsyncMock(return_value=report),
    ):
        with client.websocket_connect(_auth(f"/ws/nifty/report?tf={tf}")) as ws:
            frame = ws.receive_json()
    data = frame["data"]
    assert frame["type"] == "report"
    assert data["timeframe"] == tf
    assert len(data["intraday"]) == bins
    assert len(data["candles"]) == bins
    assert data["intraday"][0]["time"] == "2026-10-16T09:15:00+05:30"
    assert data["intraday"][0]["close"] == first_close
    assert [e["period"] for e in data["emas"]] == [9, 20]
    for e in data["emas"]:
        assert len(e["data"]) == bins
    bin_closes = [b["close"] for b in data["intraday"]]
    if bins >= 9:
        assert data["emas"][0]["data"][-1] == pytest.approx(
            _manual_ema_tail(bin_closes, 9)
        )
    # Verdict scalars stay canonical-1m and the cached source is unmutated.
    assert data["strength"] == {"ema9": 42.0, "ema20": 41.0}
    assert len(report["intraday"]) == 60 and "timeframe" not in report


def test_report_tf_invalid_rejected_with_error_frame_then_close_1008():
    client = _make_client()
    compute = AsyncMock(return_value=_tf_report())
    with patch("api.reports_api.nifty._compute_live", new=compute):
        with pytest.raises(WebSocketDisconnect) as exc_info:
            with client.websocket_connect(_auth("/ws/nifty/report?tf=3m")) as ws:
                frame = ws.receive_json()
                assert frame["type"] == "error"
                assert "unsupported timeframe" in frame["message"]
                ws.receive_json()
    assert exc_info.value.code == 1008
    compute.assert_not_called()
