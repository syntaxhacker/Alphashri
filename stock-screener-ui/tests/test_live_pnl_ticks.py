"""Unit tests for the decoupled live tick LTP P&L writer (no network)."""
from __future__ import annotations

import importlib.util
import json
import logging
import os
import shutil
import sys
import tempfile
import threading
import time
from datetime import datetime
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from backtest.costs import calculate_option_costs, calculate_trading_costs

MODULE_PATH = (
    Path(__file__).resolve().parents[1]
    / "reports" / "today-w-patterns" / "live_pnl_ticks.py"
)
SPEC = importlib.util.spec_from_file_location("_live_pnl_ticks_under_test", MODULE_PATH)
mod = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = mod
SPEC.loader.exec_module(mod)

sys.path.insert(0, str(MODULE_PATH.parent))
from _artifact_paths import wm_artifact_root  # noqa: E402

pytestmark = [pytest.mark.unit]
ARTIFACT_ROOT = wm_artifact_root()
NOW = datetime(2027, 1, 1, 14, 30, tzinfo=mod.IST).timestamp()
NOW_MS = int(NOW * 1000)


@pytest.fixture
def workdir(monkeypatch):
    ARTIFACT_ROOT.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="wm-tick-pnl-", dir=ARTIFACT_ROOT))
    yield work
    shutil.rmtree(work, ignore_errors=True)


def _signal(
    *,
    status="LIVE",
    symbol="NIFTY",
    tf="15m",
    kind="M",
    t_breakout="2027-01-01T13:45:00+05:30",
    instrument_key="NSE_FO|44013",
    ask=100.0,
    lot=65,
    costs_rs=12.5,
    margin_used_rs=6500.0,
    exit_t=None,
):
    return {
        "status": status,
        "exit_t": exit_t,
        "symbol": symbol,
        "tf": tf,
        "kind": kind,
        "t_breakout": t_breakout,
        "option": {"type": "PE", "strike": 25300.0, "lot": lot},
        "premium": {
            "entry": {
                "ask": ask,
                "fill": ask,
                "bid": ask - 0.25,
                "instrument_key": instrument_key,
                "ts_ist": "01 Jan 2027, 2:28 PM IST",
            },
            "costs_rs": costs_rs,
            "margin_used_rs": margin_used_rs,
            "gross_rs": None,
            "real_net_rs": 1533.1,
        },
    }


@pytest.fixture
def signals_file(workdir):
    path = workdir / "signals.json"
    payload = {
        "status": "ok",
        "seen": [],
        "signals": [
            _signal(),
            _signal(
                symbol="SENSEX", tf="1m", kind="W",
                t_breakout="2027-01-01T14:25:00+05:30",
                instrument_key="BSE_FO|832349", ask=558.45, lot=20,
            ),
            _signal(status="CLOSED", symbol="NIFTY", tf="5m", kind="W",
                    t_breakout="2027-01-01T10:00:00+05:30"),
            _signal(symbol="NIFTY", tf="30m", kind="M",
                    t_breakout="2027-01-01T13:30:00+05:30",
                    instrument_key=None),
        ],
    }
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def test_load_live_positions_extracts_entry_leg_and_skips_non_live(signals_file):
    positions = mod.load_live_positions(signals_file)
    assert len(positions) == 2
    first = positions[0]
    assert first["key"] == "NIFTY|15m|M|2027-01-01T13:45:00+05:30"
    assert first["symbol"] == "NIFTY"
    assert first["tf"] == "15m"
    assert first["kind"] == "M"
    assert first["t_breakout"] == "2027-01-01T13:45:00+05:30"
    assert first["entry_ask"] == 100.0
    assert first["lot"] == 65
    assert first["instrument_key"] == "NSE_FO|44013"
    assert first["costs_rs"] == 12.5
    assert first["margin_used_rs"] == 6500.0
    assert positions[1]["instrument_key"] == "BSE_FO|832349"


def test_load_live_positions_excludes_closed_and_elapsed_exits(workdir):
    path = workdir / "exits.json"
    path.write_text(json.dumps({"signals": [
        _signal(symbol="ACTIVE", instrument_key="ACTIVE", exit_t="2027-01-01T14:31:00+05:30"),
        _signal(symbol="EQUAL", instrument_key="EQUAL", exit_t="2027-01-01T14:30:00+05:30"),
        _signal(symbol="PAST", instrument_key="PAST", exit_t="2027-01-01T14:29:59+05:30"),
        _signal(symbol="CLOSED", instrument_key="CLOSED", status="CLOSED",
                exit_t="2027-01-01T14:31:00+05:30"),
    ]}), encoding="utf-8")
    counts = mod._new_warning_counts()

    positions = mod.load_live_positions(
        path, now_fn=lambda: NOW, warning_counts=counts,
    )

    assert [p["symbol"] for p in positions] == ["ACTIVE"]
    assert positions[0]["exit_t"] == "2027-01-01T14:31:00+05:30"
    assert counts["closed_position"] == 3


def test_write_ticks_excludes_closed_positions(workdir, one_signal_file):
    active = mod.load_live_positions(one_signal_file, now_fn=lambda: NOW)[0]
    closed = dict(active)
    closed.update(status="CLOSED", symbol="CLOSED", instrument_key="CLOSED",
                  key="CLOSED|15m|M|2027-01-01T13:45:00+05:30")
    out = workdir / "closed.json"

    payload = mod.write_ticks(
        out, [active, closed],
        {
            active["instrument_key"]: {"instrument_key": active["instrument_key"],
                                       "ltp": 110.0, "ts": NOW_MS},
            "CLOSED": {"instrument_key": "CLOSED", "ltp": 110.0, "ts": NOW_MS},
        },
        now_fn=lambda: NOW,
    )

    assert set(payload["positions"]) == {active["key"]}
    assert set(json.loads(out.read_text(encoding="utf-8"))["positions"]) == {active["key"]}


@pytest.fixture
def one_signal_file(workdir):
    path = workdir / "one.json"
    path.write_text(json.dumps({"signals": [_signal()]}), encoding="utf-8")
    return path


def test_compute_tick_pnl_uses_cost_fn_and_market_to_markup(one_signal_file):
    position = mod.load_live_positions(one_signal_file)[0]
    cost_fn = MagicMock(wraps=calculate_trading_costs)
    row = mod.compute_tick_pnl(position, {"instrument_key": "NSE_FO|44013", "ltp": 110.0,
                                          "ts": NOW_MS}, cost_fn, now_fn=lambda: NOW)
    expected_costs = calculate_trading_costs(100.0, 110.0, 65)["total_costs"]
    assert row == {
        "symbol": "NIFTY",
        "t_breakout": "2027-01-01T13:45:00+05:30",
        "ltp": 110.0,
        "entry_ask": 100.0,
        "lot": 65,
        "gross_rs": 650.0,
        "costs_rs": expected_costs,
        "tick_ltp_pnl_rs": round(650.0 - expected_costs, 2),
        "roi_pct": round((650.0 - expected_costs) / 6500.0 * 100, 2),
        "ts_ist": mod._ist_human(NOW_MS),
        "tick_ts": NOW,
        "source": "upstox_ws_ltpc",
    }
    cost_fn.assert_called_once_with(100.0, 110.0, 65)
    assert " IST" in row["ts_ist"]
    assert "tick ltp p&l" in mod.LABEL.lower()
    assert "not bid fill" in mod.LABEL.lower()
    assert "bid" not in row


@pytest.mark.parametrize("tick", [
    {"instrument_key": "BSE_FO|832349", "ltp": 110.0},
    {"instrument_key": "NSE_FO|44013", "ltp": 0.0},
    {"instrument_key": "NSE_FO|44013", "ltp": -5.0},
    {"instrument_key": "NSE_FO|44013", "ltp": float("nan")},
    {"instrument_key": "NSE_FO|44013", "ltp": float("inf")},
    {"instrument_key": "NSE_FO|44013"},
    None,
])
def test_compute_tick_pnl_rejects_mismatched_or_non_positive_ticks(tick, one_signal_file):
    position = mod.load_live_positions(one_signal_file)[0]
    assert mod.compute_tick_pnl(position, tick, calculate_trading_costs) is None


def test_compute_tick_pnl_guards_scalar_tick_with_explicit_instrument_key(one_signal_file):
    position = mod.load_live_positions(one_signal_file)[0]
    assert mod.compute_tick_pnl(position, 105.0, calculate_trading_costs,
                                instrument_key="NSE_FO|44013") is not None
    assert mod.compute_tick_pnl(position, 105.0, calculate_trading_costs,
                                instrument_key="NSE_FO|44042") is None


@pytest.mark.parametrize("offset", [-31, 31])
def test_compute_tick_pnl_rejects_timestamp_skew(one_signal_file, offset):
    position = mod.load_live_positions(one_signal_file, now_fn=lambda: NOW)[0]
    tick = {"instrument_key": position["instrument_key"], "ltp": 110.0,
            "ts": (NOW + offset) * 1000}
    counts = mod._new_warning_counts()
    assert mod.compute_tick_pnl(position, tick, calculate_trading_costs,
                                now_fn=lambda: NOW, warning_counts=counts) is None
    assert counts["stale_tick"] == 1


def test_write_ticks_rejects_stale_and_out_of_order_ticks(workdir, one_signal_file):
    position = mod.load_live_positions(one_signal_file, now_fn=lambda: NOW)[0]
    ik = position["instrument_key"]

    def write(ltp, offset, name="ordered.json"):
        return mod.write_ticks(
            workdir / name, [position],
            {ik: {"instrument_key": ik, "ltp": ltp, "ts": (NOW + offset) * 1000}},
            now_fn=lambda: NOW,
        )

    assert write(110.0, 0)["positions"][position["key"]]["ltp"] == 110.0
    older = write(105.0, -10)
    assert older["positions"][position["key"]]["ltp"] == 110.0
    assert older["warnings"]["out_of_order_tick"] == 1
    stale = write(120.0, -31)
    assert stale["positions"][position["key"]]["ltp"] == 110.0
    assert stale["warnings"]["stale_tick"] == 1
    fresh_out = write(120.0, -31, name="stale.json")
    assert fresh_out["positions"] == {}
    assert json.loads((workdir / "stale.json").read_text(encoding="utf-8"))["positions"] == {}


def test_compute_tick_pnl_handles_loss_and_missing_margin(one_signal_file):
    position = mod.load_live_positions(one_signal_file)[0]
    position["margin_used_rs"] = None
    row = mod.compute_tick_pnl(position, 90.0, calculate_trading_costs)
    costs = calculate_trading_costs(100.0, 90.0, 65)["total_costs"]
    assert row["gross_rs"] == -650.0
    assert row["costs_rs"] == costs
    assert row["tick_ltp_pnl_rs"] == round(-650.0 - costs, 2)
    assert row["roi_pct"] == round(row["tick_ltp_pnl_rs"] / 6500.0 * 100, 2)
    assert row["roi_pct"] < 0


def test_write_ticks_atomic_shape_and_size_bound(workdir, signals_file):
    out = workdir / "live_data" / "live_pnl_ticks.json"
    positions = mod.load_live_positions(signals_file)
    tick_map = {
        "NSE_FO|44013": {"instrument_key": "NSE_FO|44013", "ltp": 110.0},
        "BSE_FO|832349": 550.0,
    }
    payload = mod.write_ticks(out, positions, tick_map, now_fn=lambda: "2027-01-01T14:30:00+05:30")
    disk = json.loads(out.read_text(encoding="utf-8"))
    assert disk == payload
    assert set(disk) == {"generated_at_ist", "source", "label", "positions", "warnings"}
    assert disk["source"] == "upstox_ws_ltpc"
    assert disk["label"] == "LIVE TICK LTP P&L (mark-to-market, not bid fill)"
    assert " IST" in disk["generated_at_ist"]
    assert set(disk["positions"]) == {
        "NIFTY|15m|M|2027-01-01T13:45:00+05:30",
        "SENSEX|1m|W|2027-01-01T14:25:00+05:30",
    }
    row = disk["positions"]["NIFTY|15m|M|2027-01-01T13:45:00+05:30"]
    assert set(row) == {
        "symbol", "t_breakout", "ltp", "entry_ask", "lot", "gross_rs",
        "costs_rs", "tick_ltp_pnl_rs", "roi_pct", "ts_ist", "tick_ts", "source",
    }
    assert out.stat().st_size < 100 * 1024
    assert not list(out.parent.glob("*.tmp"))


def test_write_ticks_preserves_previous_file_when_replace_fails(workdir, signals_file, monkeypatch):
    out = workdir / "live_pnl_ticks.json"
    out.write_text('{"previous": true}', encoding="utf-8")
    monkeypatch.setattr(mod.os, "replace", MagicMock(side_effect=OSError("no replace")))
    positions = mod.load_live_positions(signals_file)
    with pytest.raises(OSError):
        mod.write_ticks(out, positions, {"NSE_FO|44013": 110.0})
    assert out.read_text(encoding="utf-8") == '{"previous": true}'
    assert not list(workdir.glob("*.tmp"))


def test_write_ticks_enforces_byte_budget(workdir, signals_file):
    out = workdir / "live_pnl_ticks.json"
    positions = mod.load_live_positions(signals_file)
    payload = mod.write_ticks(
        out, positions,
        {"NSE_FO|44013": 110.0, "BSE_FO|832349": 550.0},
        max_bytes=420,
    )
    assert len(json.dumps(payload).encode("utf-8")) < 420
    assert len(payload["positions"]) <= 2


def test_write_ticks_prunes_oldest_and_stays_strictly_below_100_kb(workdir):
    positions = []
    tick_map = {}
    for i in range(500):
        symbol = f"SYM{i:04d}"
        key = f"{symbol}|15m|M|2027-01-01T13:45:00+05:30"
        ik = f"TEST|{i}"
        positions.append({
            "status": "LIVE", "key": key, "symbol": symbol, "tf": "15m", "kind": "M",
            "t_breakout": "2027-01-01T13:45:00+05:30", "instrument_key": ik,
            "entry_ask": 100.0, "lot": 65, "margin_used_rs": 6500.0, "exit_t": None,
        })
        tick_map[ik] = {
            "instrument_key": ik, "ltp": 110.0,
            "ts": (NOW - 30 + i * 0.01) * 1000,
        }
    out = workdir / "bounded.json"

    payload = mod.write_ticks(
        out, positions, tick_map, now_fn=lambda: NOW,
        cost_fn=lambda _entry, _ltp, _lot: {"total_costs": 1.0},
    )

    assert 0 < len(payload["positions"]) < len(positions)
    assert out.stat().st_size < 100 * 1024
    assert payload["warnings"]["pruned_position"] == len(positions) - len(payload["positions"])
    assert positions[0]["key"] not in payload["positions"]
    assert positions[-1]["key"] in payload["positions"]


def test_main_once_dry_run_computes_without_writing(workdir, signals_file, monkeypatch):
    out = workdir / "live_data" / "live_pnl_ticks.json"
    captured = {}
    real_write = mod.write_ticks

    def spy_write(*args, **kwargs):
        payload = real_write(*args, **kwargs)
        captured["payload"] = payload
        captured["dry_run"] = kwargs.get("dry_run")
        return payload

    monkeypatch.setattr(mod, "write_ticks", spy_write)
    monkeypatch.setattr(mod, "load_once_ticks", lambda positions, **kwargs: {
        "NSE_FO|44013": {"instrument_key": "NSE_FO|44013", "ltp": 105.0, "ts": NOW_MS},
    })

    assert mod.main(["--once", "--dry-run", "--signals", str(signals_file),
                     "--out", str(out)], now_fn=lambda: NOW) == 0
    assert captured["dry_run"] is True
    assert len(captured["payload"]["positions"]) == 1
    assert not out.exists()
    assert not out.parent.exists()


def test_main_once_with_mocked_tick_map(workdir, signals_file, monkeypatch):
    out = workdir / "live_data" / "live_pnl_ticks.json"
    fake_ticks = {
        "NSE_FO|44013": {"instrument_key": "NSE_FO|44013", "ltp": 105.0,
                         "ts": "2027-01-01T14:30:00+05:30"},
        "BSE_FO|832349": 560.0,
    }
    monkeypatch.setattr(mod, "load_once_ticks",
                        lambda positions, **kwargs: fake_ticks)
    assert mod.main(["--once", "--signals", str(signals_file), "--out", str(out)],
                    now_fn=lambda: NOW) == 0
    disk = json.loads(out.read_text(encoding="utf-8"))
    assert disk["source"] == "upstox_ws_ltpc"
    assert len(disk["positions"]) == 2
    assert disk["positions"]["NIFTY|15m|M|2027-01-01T13:45:00+05:30"]["ltp"] == 105.0
    assert disk["positions"]["SENSEX|1m|W|2027-01-01T14:25:00+05:30"]["ltp"] == 560.0


def test_main_once_with_offline_ticks_file(workdir, signals_file):
    out = workdir / "live_data" / "live_pnl_ticks.json"
    ticks = workdir / "ticks.json"
    ticks.write_text(json.dumps({"NSE_FO|44013": 102.0}), encoding="utf-8")
    assert mod.main(["--once", "--signals", str(signals_file),
                     "--out", str(out), "--once-ticks", str(ticks)]) == 0
    disk = json.loads(out.read_text(encoding="utf-8"))
    assert list(disk["positions"]) == ["NIFTY|15m|M|2027-01-01T13:45:00+05:30"]
    assert disk["positions"]["NIFTY|15m|M|2027-01-01T13:45:00+05:30"]["ltp"] == 102.0


def test_load_once_ticks_rest_is_get_only(monkeypatch):
    resp = MagicMock()
    resp.json.return_value = {"data": {"NSE_FO|44013": {"ltpc": {"ltp": 101.5}}}}
    resp.raise_for_status.return_value = None
    get = MagicMock(return_value=resp)
    monkeypatch.setattr("requests.get", get)
    ticks = mod.load_once_ticks([{"instrument_key": "NSE_FO|44013"}],
                                token_provider=lambda: "test-token")
    assert ticks["NSE_FO|44013"]["ltp"] == 101.5
    get.assert_called_once()
    assert get.call_args.args[0] == mod.REST_LTP_URL
    assert get.call_args.kwargs["headers"] == {"Authorization": "Bearer test-token"}


def test_parse_ws_frame_keeps_instrument_key_and_ltpc_ltp():
    frame = {
        "currentTs": 1767240000000,
        "feeds": {
            "NSE_FO|44013": {"ltpc": {"ltp": 108.25, "ltt": 1767240000000}},
            "BSE_FO|832349": {"ltpc": {"ltp": 552.0}},
            "BAD": {"ltpc": {"ltp": 0}},
        },
    }
    ticks = mod._parse_ws_frame(frame)
    assert [t["instrument_key"] for t in ticks] == ["NSE_FO|44013", "BSE_FO|832349"]
    assert ticks[0]["ltp"] == 108.25
    assert ticks[1]["ts"] == 1767240000000


def test_tick_pnl_loop_throttles_writes_and_stops_cleanly(workdir, signals_file, monkeypatch):
    out = workdir / "live_data" / "live_pnl_ticks.json"
    stop = threading.Event()
    writes = []
    real_write = mod.write_ticks

    def spy_write(*args, **kwargs):
        payload = real_write(*args, **kwargs)
        writes.append(time.monotonic())
        return payload

    monkeypatch.setattr(mod, "write_ticks", spy_write)
    streamer_calls = {}

    class FakeStreamer:
        def __init__(self, token, keys, on_frame, on_close):
            streamer_calls["keys"] = keys
            self.on_frame = on_frame
            self.on_close = on_close

        def connect(self):
            self.on_frame({
                "feeds": {
                    ik: {"ltpc": {"ltp": 101.0 + i}}
                    for i, ik in enumerate(streamer_calls["keys"])
                }
            })

        def disconnect(self):
            self.on_close()

    loop = mod.TickPnlLoop(
        signals_path=signals_file,
        out_path=out,
        stop_event=stop,
        write_interval=0.25,
        token_provider=lambda: "test-token",
        streamer_factory=FakeStreamer,
    )
    monkeypatch.setattr(loop, "_run", lambda: None)  # drive ticks without a WS thread
    assert loop.refresh_positions()
    assert loop.subscribed_keys() == ["NSE_FO|44013", "BSE_FO|832349"]
    loop._on_message({"feeds": {
        "NSE_FO|44013": {"ltpc": {"ltp": 101.0}},
        "BSE_FO|832349": {"ltpc": {"ltp": 560.0}},
        "UNSUBSCRIBED|X": {"ltpc": {"ltp": 5.0}},
    }})
    tick = loop._queue.get(timeout=1)
    with loop._lock:
        loop._tick_map[tick["instrument_key"]] = tick
    assert loop._maybe_write() is not None
    assert loop._maybe_write() is None  # throttled inside 0.25 s
    assert out.exists()
    disk = json.loads(out.read_text(encoding="utf-8"))
    assert len(disk["positions"]) == 1
    assert disk["positions"]["NIFTY|15m|M|2027-01-01T13:45:00+05:30"]["ltp"] == 101.0
    assert len(writes) == 1
    stop.set()


def test_tick_pnl_loop_throttle_uses_monotonic_clock_and_cannot_be_forced(workdir, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(mod, "write_ticks", lambda *args, **kwargs: {"positions": {}})
    loop = mod.TickPnlLoop(
        signals_path=workdir / "signals.json",
        out_path=workdir / "ticks.json",
        write_interval=0.01,
        monotonic_fn=lambda: clock[0],
        now_fn=lambda: NOW,
    )

    assert loop.write_interval == mod.MIN_WRITE_INTERVAL
    assert loop._maybe_write() is not None
    assert loop._maybe_write(force=True) is None
    clock[0] += 0.24
    assert loop._maybe_write() is None
    clock[0] += 0.01
    assert loop._maybe_write() is not None


def test_warning_counts_are_structured_and_never_log_tick_secrets(
    workdir, one_signal_file, caplog,
):
    position = mod.load_live_positions(one_signal_file, now_fn=lambda: NOW)[0]
    secret = "tick-secret-token"
    with caplog.at_level(logging.WARNING, logger=mod.__name__):
        payload = mod.write_ticks(
            workdir / "warnings.json", [position],
            {position["instrument_key"]: {
                "instrument_key": secret, "ltp": 110.0, "ts": NOW_MS,
            }},
            now_fn=lambda: NOW,
        )

    assert payload["warnings"]["instrument_key_mismatch"] == 1
    assert '"instrument_key_mismatch": 1' in caplog.text
    assert secret not in caplog.text


def test_reconnect_backoff_is_bounded():
    delays = [mod._reconnect_delay(n) for n in range(1, 12)]
    assert all(0 <= d <= 30.0 for d in delays)
    assert delays[-1] >= 0


@pytest.mark.parametrize("instrument_key,exchange", [
    ("NSE_FO|44013", "NSE"),
    ("BSE_FO|832349", "BSE"),
])
def test_compute_tick_pnl_default_uses_exchange_option_costs(
    one_signal_file, instrument_key, exchange,
):
    position = mod.load_live_positions(one_signal_file, now_fn=lambda: NOW)[0]
    position["instrument_key"] = instrument_key

    row = mod.compute_tick_pnl(
        position,
        {"instrument_key": instrument_key, "ltp": 110.0, "ts": NOW_MS},
        now_fn=lambda: NOW,
    )

    expected = calculate_option_costs(100.0, 110.0, 65, exchange=exchange)["total_costs"]
    assert row is not None
    assert row["costs_rs"] == expected
    assert row["tick_ltp_pnl_rs"] == round(650.0 - expected, 2)


def test_write_ticks_drops_previous_row_once_its_tick_is_stale(workdir, one_signal_file):
    position = mod.load_live_positions(one_signal_file, now_fn=lambda: NOW)[0]
    ik = position["instrument_key"]
    out = workdir / "stale-previous.json"
    first = mod.write_ticks(
        out, [position],
        {ik: {"instrument_key": ik, "ltp": 110.0, "ts": NOW_MS}},
        now_fn=lambda: NOW,
    )
    assert set(first["positions"]) == {position["key"]}

    payload = mod.write_ticks(
        out, [position], {},
        now_fn=lambda: NOW + mod.MAX_TICK_SKEW_SECONDS + 1,
    )

    assert payload["positions"] == {}
    assert payload["warnings"]["stale_tick"] == 1
    assert json.loads(out.read_text(encoding="utf-8"))["positions"] == {}


def test_load_live_positions_skips_malformed_key_fields(workdir):
    valid = _signal()
    broken = _signal(symbol="BROKEN", instrument_key="BSE_FO|1")
    del broken["tf"]
    path = workdir / "malformed.json"
    path.write_text(json.dumps({"signals": [valid, broken]}), encoding="utf-8")
    counts = mod._new_warning_counts()

    positions = mod.load_live_positions(
        path, now_fn=lambda: NOW, warning_counts=counts,
    )

    assert [position["symbol"] for position in positions] == ["NIFTY"]
    assert counts["invalid_position"] == 1


def test_refresh_positions_disconnects_when_subscription_keys_change(one_signal_file):
    loop = mod.TickPnlLoop(signals_path=one_signal_file, now_fn=lambda: NOW)
    loop.refresh_positions()
    loop._streamer = MagicMock()
    loop._streamer_keys = loop.subscribed_keys()
    second = _signal(
        symbol="SENSEX", tf="1m", kind="W",
        t_breakout="2027-01-01T14:25:00+05:30",
        instrument_key="BSE_FO|832349",
    )
    one_signal_file.write_text(
        json.dumps({"signals": [_signal(), second]}), encoding="utf-8",
    )

    positions = loop.refresh_positions()

    assert len(positions) == 2
    assert loop._disconnected.is_set()
