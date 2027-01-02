"""Unit tests for the Upstox WebSocket low-latency W/M alert engine (mocked I/O)."""
from __future__ import annotations

import copy
import importlib.util
import json
import logging
import queue
import shutil
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import numpy as np
import pandas as pd
import pytest

MODULE_PATH = Path(__file__).resolve().parents[1] / "reports" / "today-w-patterns" / "live_ws_wm.py"
SPEC = importlib.util.spec_from_file_location("_live_ws_wm_under_test", MODULE_PATH)
wm = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = wm
SPEC.loader.exec_module(wm)

sys.path.insert(0, str(MODULE_PATH.parent))
from _artifact_paths import wm_artifact_root

ARTIFACT_ROOT = wm_artifact_root()
pytestmark = [pytest.mark.unit]

# 19 real causal 1m bars (O/H/L/C) that produce a qualifying W with the canonical
# enumerate_structural_patterns detector when appended to a 40-bar warmup window.
_W_BARS = [
    (25083.80, 25085.85, 25065.80, 25068.50),
    (25068.25, 25069.00, 25060.85, 25062.70),
    (25061.75, 25063.95, 25058.20, 25061.60),
    (25061.00, 25067.95, 25060.15, 25065.95),
    (25065.40, 25066.20, 25056.30, 25064.30),
    (25063.65, 25067.30, 25059.90, 25066.30),
    (25066.10, 25070.60, 25065.70, 25068.20),
    (25066.80, 25068.90, 25061.35, 25062.05),
    (25061.70, 25070.75, 25060.95, 25069.00),
    (25068.25, 25073.40, 25066.35, 25070.70),
    (25070.00, 25073.45, 25061.70, 25068.10),
    (25067.30, 25069.15, 25058.00, 25061.15),
    (25061.85, 25066.70, 25058.15, 25064.10),
    (25063.75, 25069.50, 25059.65, 25069.15),
    (25068.40, 25071.10, 25060.00, 25066.15),
    (25064.95, 25069.55, 25061.45, 25069.55),
    (25068.50, 25070.70, 25066.75, 25069.75),
    (25067.90, 25072.70, 25063.65, 25064.65),
    (25064.90, 25067.65, 25061.70, 25066.65),
]


def completed_frame(*, drop_last: bool = False) -> pd.DataFrame:
    today = datetime.now(wm.IST).date().isoformat()
    bars = _W_BARS[:-1] if drop_last else _W_BARS
    n = 40 + len(bars)
    idx = pd.date_range(f"{today} 09:35", periods=n, freq="1min", tz=wm.IST)
    return pd.DataFrame(
        {
            "open": [25070.0] * 40 + [b[0] for b in bars],
            "high": [25075.0] * 40 + [b[1] for b in bars],
            "low": [25065.0] * 40 + [b[2] for b in bars],
            "close": [25070.0] * 40 + [b[3] for b in bars],
            "volume": [1000.0] * n,
        },
        index=idx,
    )


def stock_frame(spot: float = 846.2, *, n: int = 60) -> pd.DataFrame:
    today = datetime.now(wm.IST).date().isoformat()
    idx = pd.date_range(f"{today} 09:35", periods=n, freq="1min", tz=wm.IST)
    drift = [0.0] * (n - 16) + [0.4, -1.2, -2.0, -1.4, -0.6, 1.0, 1.4, 0.8,
                                -0.8, -1.8, -0.4, 1.2, 2.0, 1.6, 0.8, 0.5]
    close = [spot + d for d in drift]
    return pd.DataFrame(
        {
            "open": [c - 0.2 for c in close],
            "high": [c + 0.5 for c in close],
            "low": [c - 0.5 for c in close],
            "close": close,
            "volume": [1000.0] * n,
        },
        index=idx,
    )


def fake_rec(frame: pd.DataFrame, *, kind="W", grade="GOLD", offset=0,
             neckline=25073.45, base=25058.0, depth=15.45) -> SimpleNamespace:
    i = len(frame) - 1 - offset
    return SimpleNamespace(
        kind=kind, grade=grade, i1=max(0, i - 15), ip=max(0, i - 8), i2=i - 1,
        breakout=i, t1=frame.index[max(0, i - 15)].isoformat(),
        t2=frame.index[max(0, i - 8)].isoformat(), t_breakout=frame.index[i].isoformat(),
        base=base, neckline=neckline, depth=depth, depth_atr=1.6,
        breakout_body_atr=0.8, breakout_margin_atr=0.35,
        breakout_impulse_ratio=1.4, breakout_range_atr=1.2,
        edge_confluence=False, apex_confluence=False, reasons=(),
    )


def quote_map(sym: str = "NIFTY", *, ask=197.05, bid=196.60) -> dict[tuple[str, float], dict]:
    if sym == "HDFCBANK":
        return {
            ("CE", 840.0): {
                "ltp": 25.95, "bid": 25.90, "ask": 26.05, "delta": 0.6008, "iv": 22.46,
                "oi": 3834000.0, "volume": 12000.0, "expiry": "2027-01-25",
                "instrument_key": "NSE_FO|96542", "trading_symbol": "HDFCBANK 840 CE",
                "ts_ist": "31 Dec 2026, 1:05 PM IST", "source": "upstox /v2/option/chain",
            },
            ("PE", 850.0): {
                "ltp": 19.12, "bid": 19.05, "ask": 19.20, "delta": -0.4783, "iv": 22.22,
                "oi": 2873250.0, "volume": 9800.0, "expiry": "2027-01-25",
                "instrument_key": "NSE_FO|108816", "trading_symbol": "HDFCBANK 850 PE",
                "ts_ist": "31 Dec 2026, 1:05 PM IST", "source": "upstox /v2/option/chain",
            },
        }
    if sym == "SENSEX":
        return {
            ("CE", 81800.0): {
                "ltp": 117.0, "bid": 116.9, "ask": 117.2, "delta": 0.58, "iv": 10.4,
                "oi": 88000.0, "volume": 410.0, "expiry": "2026-12-31",
                "instrument_key": "BSE_FO|1135304", "trading_symbol": "SENSEX31DEC81800CE",
                "ts_ist": "31 Dec 2026, 1:05 PM IST", "source": "upstox /v2/option/chain",
            },
            ("PE", 81900.0): {
                "ltp": 171.0, "bid": 171.15, "ask": 171.6, "delta": -0.44, "iv": 10.9,
                "oi": 74000.0, "volume": 380.0, "expiry": "2026-12-31",
                "instrument_key": "BSE_FO|821946", "trading_symbol": "SENSEX31DEC81900PE",
                "ts_ist": "31 Dec 2026, 1:05 PM IST", "source": "upstox /v2/option/chain",
            },
        }
    return {
        ("CE", 25100.0): {
            "ltp": 196.9, "bid": bid, "ask": ask, "delta": 0.62, "iv": 11.8,
            "oi": 210000.0, "volume": 1234.0, "expiry": "2027-01-05",
            "instrument_key": "NSE_FO|43995", "trading_symbol": "NIFTY27JAN25100CE",
            "ts_ist": "31 Dec 2026, 1:05 PM IST", "source": "upstox /v2/option/chain",
        },
        ("PE", 25150.0): {
            "ltp": 107.8, "bid": 107.7, "ask": 107.95, "delta": -0.41, "iv": 12.1,
            "oi": 185000.0, "volume": 990.0, "expiry": "2027-01-05",
            "instrument_key": "NSE_FO|44001", "trading_symbol": "NIFTY27JAN25150PE",
            "ts_ist": "31 Dec 2026, 1:05 PM IST", "source": "upstox /v2/option/chain",
        },
    }


class FakeStreamer:
    def __init__(self):
        self.handlers: dict[str, list] = {}
        self.keys = []
        self.connected = False
        self.disconnects = 0
        self.auto_reconnect_calls = []

    def on(self, event, handler):
        self.handlers.setdefault(event, []).append(handler)

    def emit(self, event, *args):
        for handler in self.handlers.get(event, []):
            handler(*args)

    def subscribe(self, keys, mode):
        self.keys = list(keys)
        assert mode == "ltpc"

    def auto_reconnect(self, flag):
        self.auto_reconnect_calls.append(flag)

    def connect(self):
        self.connected = True
        self.emit("open")

    def disconnect(self):
        self.connected = False
        self.disconnects += 1
        self.emit("close")


class FakeSupervisor(wm.WsSupervisor):
    def __init__(self, keys, key_to_sym, token_provider, on_frame, *, connected=True):
        super().__init__(keys, key_to_sym, token_provider, on_frame)
        self.fake_connected = connected
        self.started = False
        self.set_keys_calls = []
        self.force_reconnect_calls = 0

    def start(self):
        self.started = True

    def stop(self):
        self.started = False

    @property
    def connected(self):
        return self.fake_connected

    def set_keys(self, keys, key_to_sym):
        self.set_keys_calls.append(list(keys))
        super().set_keys(keys, key_to_sym)

    def force_reconnect(self):
        self.force_reconnect_calls += 1
        self.fake_connected = False


@pytest.fixture
def workdir(monkeypatch):
    ARTIFACT_ROOT.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="ws-wm-", dir=ARTIFACT_ROOT))
    monkeypatch.setattr(wm, "SEEN_PATH", work / "live_ws_wm_seen.json")
    monkeypatch.setattr(wm, "ALERT_LEDGER_PATH", work / "live_ws_wm_alerts.jsonl")
    monkeypatch.setattr(wm, "CHART_OUT_DIR", work / "ws_charts")
    yield work
    shutil.rmtree(work, ignore_errors=True)


@pytest.fixture
def fake_upstox_get(monkeypatch):
    def _get(path, params):
        if path == "/option/contract":
            return {"status": "success", "data": [
                {"expiry": "2027-01-25", "lot_size": 750},
                {"expiry": "2027-03-30", "lot_size": 750},
            ]}
        if path == "/option/chain":
            hdf = quote_map("HDFCBANK")
            by_strike: dict[float, dict] = {}
            for (typ, strike), q in hdf.items():
                leg = by_strike.setdefault(strike, {})
                leg["strike_price"] = strike
                leg["call_options" if typ == "CE" else "put_options"] = {
                    "instrument_key": q["instrument_key"],
                    "market_data": {"ltp": q["ltp"], "bid_price": q["bid"],
                                    "ask_price": q["ask"], "oi": q["oi"]},
                    "option_greeks": {"delta": q["delta"], "iv": q["iv"]},
                }
            return {"status": "success", "data": list(by_strike.values())}
        return {}

    monkeypatch.setattr(wm.base, "_upstox_get", _get)
    return _get


def set_exchange_time(engine, value) -> None:
    stamp = pd.Timestamp(value)
    stamp = stamp.tz_localize(wm.IST) if stamp.tz is None else stamp.tz_convert(wm.IST)
    engine.exchange_clock = stamp.to_pydatetime()


@pytest.fixture
def engine(workdir, fake_upstox_get, monkeypatch):
    monkeypatch.setattr(wm, "fetch_1m", lambda sym: (completed_frame(), "upstox (live)"))
    monkeypatch.setattr(wm, "fetch_chain_quotes", lambda sym: quote_map(sym))
    monkeypatch.setattr(wm, "get_upstox_token", lambda: "READ_ONLY_TEST_TOKEN")
    monkeypatch.setattr(wm, "send_alert", MagicMock(return_value=True))
    monkeypatch.setattr(wm.telegram_chart, "send_for_row", MagicMock(return_value=True))
    eng = wm.WmWsEngine(
        seen_path=wm.SEEN_PATH, chart_out_dir=wm.CHART_OUT_DIR,
        exchange_clock=stock_frame().index[-1],
    )
    eng._frames["NIFTY"] = completed_frame(drop_last=True)
    eng._frames["SENSEX"] = completed_frame(drop_last=True)
    return eng


def _tick(sym="NIFTY", ltp=25125.0, *, minutes_ahead=1, base: pd.DataFrame | None = None):
    ref = base if base is not None else completed_frame(drop_last=True)
    ts = ref.index[-1] + pd.Timedelta(minutes=minutes_ahead)
    return {"symbol": sym, "ltp": ltp, "ltt": ts.timestamp(), "ltq": 10, "volume": 10}


def test_high_weight_symbols_and_resolved_keys():
    assert wm.SYMBOLS == (
        "NIFTY", "SENSEX", "HDFCBANK", "ICICIBANK", "RELIANCE", "BHARTIARTL",
        "LT", "AXISBANK", "SBIN", "INFY", "KOTAKBANK",
    )
    assert not any(s.endswith("_BSE") for s in wm.SYMBOLS)
    assert wm.INDEX_KEYS == {"NIFTY": "NSE_INDEX|Nifty 50", "SENSEX": "BSE_INDEX|SENSEX"}
    assert "BSE_INDEX|SENSEX" in wm.SYMBOL_TO_KEY.values()
    assert not any(k.startswith("BSE_EQ|") for k in wm.SYMBOL_TO_KEY.values())
    assert wm.STOCK_KEYS["HDFCBANK"] == "NSE_EQ|INE040A01034"
    assert wm.STOCK_KEYS["ICICIBANK"] == "NSE_EQ|INE090A01021"
    assert wm.STOCK_KEYS["RELIANCE"] == "NSE_EQ|INE002A01018"
    assert wm.STOCK_KEYS["INFY"] == "NSE_EQ|INE009A01021"
    assert all(wm.STOCK_KEYS[s].startswith("NSE_EQ|") for s in wm.HIGH_WEIGHT_SYMBOLS)
    assert len(wm.STOCK_KEYS) == 9


def test_tolerance_formula():
    assert wm.neckline_tolerance(25000.0, None) == pytest.approx(12.5)
    assert wm.neckline_tolerance(25000.0, 3.0) == pytest.approx(12.5)
    assert wm.neckline_tolerance(25000.0, 200.0) == pytest.approx(20.0)


def test_forming_neckline_cross_emits_one_v3_alert_and_forming_chart(engine):
    """Real canonical detector + forming tick: 1 v3 caption + 1 compact chart."""
    send_chart = wm.telegram_chart.send_for_row
    send_text = wm.send_alert
    assert engine.process_tick(_tick(ltp=25125.0)) == 1
    assert send_chart.call_count == 1
    send_text.assert_not_called()
    row, frame, caption = send_chart.call_args.args
    assert row["symbol"] == "NIFTY" and row["kind"] == "W" and row["tf"] == "1m"
    # FORMING badge: last completed close is below the neckline.
    assert row["quality"]["conf_close"] < row["quality"]["neck"]
    assert row["quality"]["neck"] == pytest.approx(25073.45)
    outcome = row["outcomes"]["100%@1.0R (1:2)"]
    depth = row["structural"]["depth"]
    r_unit = 0.5 * depth
    assert outcome == {
        "entry": pytest.approx(25125.0),
        "stop": pytest.approx(25125.0 - r_unit),
        "target": pytest.approx(25125.0 + 2.0 * r_unit),
    }
    assert "partial_target" not in outcome
    assert f"STOP {25125.0 - r_unit:.2f}" in caption
    assert f"TGT {25125.0 + 2.0 * r_unit:.2f}" in caption
    assert caption.startswith("*W · NIFTY 1m · A*")
    assert "_Advisory · no orders_" in caption
    assert "REAL ₹197.05 / ₹196.60" in caption
    assert len(caption) <= 400
    assert engine.active_structure("NIFTY").neckline == pytest.approx(25073.45)
    saved = json.loads(wm.SEEN_PATH.read_text())["seen"]
    assert len(saved) == 1 and saved[0].startswith("NIFTY|1m|W|")


def test_hdfcbank_forming_alert_uses_real_chain_option(engine, monkeypatch):
    frame = stock_frame()
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [
        fake_rec(fr, neckline=848.0, base=845.0, depth=3.0, grade="GOLD")
    ])
    engine._frames["HDFCBANK"] = frame.iloc[:-1]
    ts = frame.index[-1].tz_convert("UTC")
    tick = {"symbol": "HDFCBANK", "ltp": 849.5, "ltt": ts.timestamp(), "ltq": 10}
    assert engine.process_tick(tick) == 1
    assert wm.telegram_chart.send_for_row.call_count == 1
    row, _, caption = wm.telegram_chart.send_for_row.call_args.args
    assert row["symbol"] == "HDFCBANK" and row["quality"]["conf_close"] < row["quality"]["neck"]
    assert caption.startswith("*W · HDFCBANK 1m · A*")
    assert "*CE 840* × 750.0" in caption
    assert "REAL ₹26.05 / ₹25.90" in caption
    assert json.loads(wm.SEEN_PATH.read_text())["seen"][0].startswith("HDFCBANK|1m|W|")


def test_dedupe_on_repeat_tick_and_across_restart(engine):
    tick = _tick(ltp=25125.0)
    assert engine.process_tick(tick) == 1
    assert wm.telegram_chart.send_for_row.call_count == 1
    assert engine.process_tick(tick) == 0
    assert engine.process_tick(_tick(ltp=25130.0)) == 0
    assert wm.telegram_chart.send_for_row.call_count == 1
    wm.send_alert.assert_not_called()

    second = wm.WmWsEngine(seen_path=wm.SEEN_PATH, chart_out_dir=wm.CHART_OUT_DIR)
    set_exchange_time(second, engine.exchange_clock)
    second._seen = wm.qc.load_seen(wm.SEEN_PATH)
    second._frames["NIFTY"] = completed_frame(drop_last=True)
    assert second.process_tick(tick) == 0
    assert wm.telegram_chart.send_for_row.call_count == 1


def test_tolerance_blocks_marginal_cross(engine):
    assert engine.process_tick(_tick(ltp=25080.0)) == 0
    assert wm.telegram_chart.send_for_row.call_count == 0


def test_weak_failed_and_standard_grades_never_alert(engine, monkeypatch):
    base_frame = completed_frame()
    monkeypatch.setattr(
        engine, "_detect",
        lambda frame, timeframe="1m": [
            fake_rec(frame, grade="WEAK"),
            fake_rec(frame, grade="FAILED", kind="M"),
            fake_rec(frame, grade="STANDARD", offset=0),
        ],
    )
    f_ts = (base_frame.index[-1] + pd.Timedelta(minutes=1)).tz_convert("UTC")
    assert engine._handle_forming("NIFTY", {
        "ts": f_ts,
        "open": 25079.0, "high": 25080.0, "low": 25078.0, "close": 25079.0, "volume": 0,
    }, 25079.0) == 0
    assert engine._handle_completed("SENSEX", {
        "ts": base_frame.index[-1], "open": 25079.0, "high": 25080.0,
        "low": 25078.0, "close": 25079.0, "volume": 0,
    }) == 0
    wm.telegram_chart.send_for_row.assert_not_called()
    wm.send_alert.assert_not_called()
    assert not wm.SEEN_PATH.exists()


def test_completed_bar_confirmed_path_uses_real_chain_ask_bid(engine, monkeypatch):
    frame = completed_frame()
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [fake_rec(fr, grade="GOLD")])
    chain_calls = {"n": 0}

    def real_chain(sym):
        chain_calls["n"] += 1
        return quote_map(sym)

    monkeypatch.setattr(engine, "_fetch_quotes", real_chain)
    bar = {"ts": frame.index[-1], "open": 25065.0, "high": 25126.0,
           "low": 25064.0, "close": 25125.0, "volume": 1000.0}
    assert engine._handle_completed("NIFTY", bar) == 1
    assert chain_calls["n"] >= 1
    assert wm.telegram_chart.send_for_row.call_count == 1
    wm.send_alert.assert_not_called()
    row, used_frame, caption = wm.telegram_chart.send_for_row.call_args.args
    # CONFIRMED badge: completed breakout close is through the neckline.
    assert row["quality"]["conf_close"] > row["quality"]["neck"]
    assert "REAL ₹197.05 / ₹196.60" in caption
    assert caption.startswith("*W · NIFTY 1m · A*")
    assert engine._candidate("NIFTY", fake_rec(frame), frame, 25125.0,
                             "CONFIRMED", len(frame) - 1, 25125.0) is False
    assert wm.telegram_chart.send_for_row.call_count == 1


def test_premium_carries_real_ask_bid_delta_iv_oi(engine, monkeypatch):
    frame = completed_frame()
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [fake_rec(fr)])
    engine._handle_completed("NIFTY", {"ts": frame.index[-1], "open": 25065.0,
                                       "high": 25126.0, "low": 25064.0,
                                       "close": 25125.0, "volume": 1000.0})
    q = engine._chain["NIFTY"][("CE", 25100.0)]
    assert q["ask"] == 197.05 and q["bid"] == 196.60
    assert q["delta"] == 0.62 and q["iv"] == 11.8 and q["oi"] == 210000.0
    assert q["instrument_key"].startswith("NSE_FO|")


def test_ws_disconnect_falls_back_to_rest(engine, monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger=wm.logger.name)
    frame = completed_frame()
    monkeypatch.setattr(wm, "REST_POLL_SEC", 0.0)
    rest_calls: dict[str, int] = {}

    def fake_fetch(sym):
        rest_calls[sym] = rest_calls.get(sym, 0) + 1
        # startup seed + first fallback poll see 58 bars; later polls add bar 59.
        use = completed_frame(drop_last=True) if rest_calls[sym] <= 2 else frame
        return use.copy(), "upstox (live)"

    eng = wm.WmWsEngine(
        fetch_bars=fake_fetch,
        seen_path=wm.SEEN_PATH, chart_out_dir=wm.CHART_OUT_DIR,
        supervisor_factory=lambda keys, key_to_sym, token_provider, on_frame: FakeSupervisor(
            keys, key_to_sym, token_provider, on_frame, connected=False
        ),
    )
    eng._detect = lambda fr, timeframe="1m": [fake_rec(fr, grade="GOLD")]
    eng.poll_interval = 0.005
    summary = eng.run(duration_sec=0.25)
    assert sum(rest_calls.values()) >= len(wm.SYMBOLS) * 3
    assert summary["status"] == "ok"
    assert wm.telegram_chart.send_for_row.call_count >= 1
    assert any("WS disconnected -> REST fallback" in r.getMessage() for r in caplog.records)


def test_backoff_and_streamer_reconnect_are_bounded():
    delays = [wm._reconnect_delay(i) for i in range(1, 10)]
    assert all(0.0 <= d <= 30.0 for d in delays)
    assert delays[0] < delays[2] <= 30.0

    fake = FakeStreamer()
    monkeypatch = pytest.MonkeyPatch()
    try:
        real_make = wm._make_streamer
        monkeypatch.setattr("upstox_client.MarketDataStreamerV3", lambda *a, **k: fake)
        monkeypatch.setattr(wm, "_make_streamer", lambda token, keys, **kw: real_make(token, keys, **kw))
        sup = wm.WsSupervisor(["NSE_INDEX|Nifty 50"], {"NSE_INDEX|Nifty 50": "NIFTY"},
                              lambda: "TOKEN", None)
        sup.start()
        for _ in range(40):
            if sup.connected:
                break
            time.sleep(0.01)
        assert sup.connected and fake.keys == ["NSE_INDEX|Nifty 50"]
        assert fake.auto_reconnect_calls and all(v is False for v in fake.auto_reconnect_calls)
        sup.force_reconnect()
        assert not sup.connected and fake.disconnects >= 1
    finally:
        sup.stop()
        monkeypatch.undo()


def test_empty_credentials_are_safe_noop(monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger=wm.logger.name)
    monkeypatch.setattr(wm, "get_upstox_token", lambda: "")
    send_chart = MagicMock(return_value=True)
    monkeypatch.setattr(wm.telegram_chart, "send_for_row", send_chart)
    rest = MagicMock()
    eng = wm.WmWsEngine(fetch_bars=rest, seen_path=wm.SEEN_PATH, chart_out_dir=wm.CHART_OUT_DIR)
    assert eng.run(once=True)["status"] == "no credentials (safe no-op)"
    rest.assert_not_called()
    send_chart.assert_not_called()


def test_no_secrets_in_logs(monkeypatch, caplog):
    caplog.set_level(logging.DEBUG, logger=wm.logger.name)
    secret = "eyJSECRET_TOKEN_12345"
    fail = RuntimeError(f"HTTP 401 with Bearer {secret} and cookie={secret}")
    fake = FakeStreamer()
    sup = wm.WsSupervisor(["NSE_INDEX|Nifty 50"], {"NSE_INDEX|Nifty 50": "NIFTY"},
                          lambda: secret, None)

    def fake_make(token, keys, **kwargs):
        assert token == secret  # passed only into SDK config, never printed
        kwargs["on_error"](fail)
        sup._closed.set()
        return fake

    monkeypatch.setattr(wm, "_make_streamer", fake_make)
    sup._run()
    caplog_text = "\n".join(r.getMessage() for r in caplog.records)
    assert secret not in caplog_text
    assert "RuntimeError" in caplog_text


def test_subscription_keys_and_feed_label(fake_upstox_get, monkeypatch, caplog):
    caplog.set_level(logging.INFO, logger=wm.logger.name)
    fake = FakeStreamer()
    real_make = wm._make_streamer
    monkeypatch.setattr(wm, "_make_streamer", lambda token, keys, **kw: real_make(token, keys, **kw))
    monkeypatch.setattr("upstox_client.MarketDataStreamerV3", lambda *a, **k: fake)
    eng = wm.WmWsEngine(
        fetch_bars=lambda sym: (completed_frame(), "upstox (live)"),
        fetch_quotes=lambda sym: quote_map(sym),
        seen_path=wm.SEEN_PATH, chart_out_dir=wm.CHART_OUT_DIR,
    )
    spot = {"NIFTY": 25125.0, "SENSEX": 81804.37, "HDFCBANK": 846.2}
    keys, key_to_sym = eng.resolve_keys(spot, force=True)
    assert keys[:len(wm.SYMBOLS)] == [wm.SYMBOL_TO_KEY[s] for s in wm.SYMBOLS]
    assert "NSE_FO|43995" in keys and "NSE_FO|44001" in keys
    assert "BSE_FO|1135304" in keys and "BSE_FO|821946" in keys
    assert not any(k.startswith("BSE_EQ|") for k in keys)
    assert len(keys) == 15  # 11 W/M symbols + 4 ITM index options
    streamer = wm._make_streamer("TOKEN", keys)
    streamer.emit("open")
    assert fake.keys == keys
    assert any("subscribed 15 instrument keys" in r.getMessage() for r in caplog.records)
    assert any("upstox WS ltpc (~151ms)" in r.getMessage() for r in caplog.records)


def test_chart_failure_falls_back_to_one_text_alert(engine, monkeypatch):
    monkeypatch.setattr(wm.telegram_chart, "send_for_row", MagicMock(return_value=False))
    assert engine.process_tick(_tick(ltp=25125.0)) == 1
    assert wm.send_alert.call_count == 1
    caption = wm.send_alert.call_args.args[0]
    assert caption.startswith("*W · NIFTY 1m · A*")
    assert "wm_ws_forming_" in wm.send_alert.call_args.kwargs["cooldown_key"]
    assert engine.process_tick(_tick(ltp=25125.0)) == 0
    assert wm.send_alert.call_count == 1


def test_stale_heartbeat_forces_reconnect_and_rest_fallback(engine, monkeypatch, caplog):
    caplog.set_level(logging.WARNING, logger=wm.logger.name)
    monkeypatch.setattr(wm, "HEARTBEAT_SEC", 1.0)
    monkeypatch.setattr(wm, "REST_POLL_SEC", 0.0)
    sup = FakeSupervisor([], {}, lambda: "TOKEN", None, connected=True)
    sup._last_message_mono = time.monotonic() - 30.0
    eng = wm.WmWsEngine(
        seen_path=wm.SEEN_PATH, chart_out_dir=wm.CHART_OUT_DIR,
        supervisor_factory=lambda keys, key_to_sym, token_provider, on_frame: sup,
    )
    eng.poll_interval = 0.005
    summary = eng.run(duration_sec=0.03)
    assert summary["status"] == "ok"
    assert sup.force_reconnect_calls >= 1
    assert any("stale heartbeat" in r.getMessage() for r in caplog.records)
    assert any("WS disconnected -> REST fallback" in r.getMessage() for r in caplog.records)


def test_benchmark_reports_measured_metrics(monkeypatch):
    fake = FakeStreamer()
    counter = {"v": 100.0}

    def fake_clock():
        counter["v"] += 0.1
        return counter["v"]

    def fake_make(token, keys, **kwargs):
        fake.on("message", kwargs["on_frame"])

        def on_open():
            fake.subscribe(keys, "ltpc")
            if kwargs.get("on_open"):
                kwargs["on_open"]()
            for _ in range(3):
                fake.emit("message", {"type": "live_feed"})

        fake.on("open", on_open)
        return fake

    monkeypatch.setattr(wm, "_make_streamer", fake_make)
    monkeypatch.setattr(wm.time, "sleep", lambda secs: None)
    monkeypatch.setattr(wm.time, "perf_counter", fake_clock)
    keys = [wm.INDEX_KEYS["NIFTY"], wm.INDEX_KEYS["SENSEX"]]
    result = wm.run_benchmark("TOKEN", keys, 0.05)
    assert result["connect_ms"] >= 0
    assert result["feed"] == "upstox WS ltpc (~151ms)"
    assert result["first_tick_ms"] is not None
    assert result["ticks_per_sec"] > 0
    assert result["avg_interval_ms"] is not None


def test_alert_ledger_schema_ist_timestamps_and_latency(engine, monkeypatch):
    """FORMING + CONFIRMED + failed-send lines carry exact fields and IST zone."""
    monkeypatch.setattr(engine, "_fetch_quotes", lambda sym: quote_map("NIFTY"))
    assert engine.process_tick(_tick(ltp=25125.0)) == 1  # FORMING NIFTY
    frame = completed_frame()
    bar = {"ts": frame.index[-1], "open": 25065.0, "high": 25126.0,
           "low": 25064.0, "close": 25125.0, "volume": 1000.0}
    # Use a different symbol so the NIFTY dedupe key does not suppress it.
    engine._frames["SENSEX"] = completed_frame(drop_last=True)
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [fake_rec(fr, grade="GOLD")])
    assert engine._handle_completed("SENSEX", bar) == 1  # CONFIRMED SENSEX
    monkeypatch.setattr(wm.telegram_chart, "send_for_row", MagicMock(return_value=False))
    engine._frames["HDFCBANK"] = stock_frame().iloc[:-1]
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [
        fake_rec(fr, neckline=848.0, base=845.0, depth=3.0, grade="GOLD")
    ])
    hdf_ts = stock_frame().index[-1].tz_convert("UTC")
    assert engine.process_tick({"symbol": "HDFCBANK", "ltp": 849.5,
                                "ltt": hdf_ts.timestamp(), "ltq": 10}) == 1

    lines = [json.loads(ln) for ln in wm.ALERT_LEDGER_PATH.read_text().splitlines()]
    assert len(lines) == 3
    required = {
        "tick_ts_ist", "decision_ts_ist", "alert_ts_ist", "telegram_sent_ts_ist",
        "telegram_failed", "latency_ms", "path", "symbol", "tf", "kind",
        "grade", "quality", "breakout_ts_ist", "feed", "ask", "bid",
    }
    for rec in lines:
        assert required <= set(rec)
        for field in ("tick_ts_ist", "decision_ts_ist", "alert_ts_ist", "breakout_ts_ist"):
            assert rec[field].endswith(" IST"), (field, rec[field])
        if not rec["telegram_failed"]:
            assert rec["telegram_sent_ts_ist"].endswith(" IST")
        assert rec["latency_ms"] >= 0
        assert rec["tf"] == "1m"
        assert rec["feed"] == "upstox WS ltpc (~151ms)"
    assert [r["path"] for r in lines] == ["FORMING", "CONFIRMED", "FORMING"]
    assert [r["symbol"] for r in lines] == ["NIFTY", "SENSEX", "HDFCBANK"]
    assert lines[0]["ask"] == 197.05 and lines[0]["bid"] == 196.60
    assert lines[2]["telegram_failed"] is True and lines[2]["telegram_sent_ts_ist"] is None
    assert "READ_ONLY_TEST_TOKEN" not in wm.ALERT_LEDGER_PATH.read_text()


def pre_watch_frame(*, neck: float = 25147.85, ltp: float = 25146.55) -> pd.DataFrame:
    """Causal 40-bar NIFTY 1m frame ending 13:39 IST with the observed W setup."""
    idx = pd.date_range("2026-12-31 13:00", periods=40, freq="1min", tz=wm.IST)
    rng = np.random.default_rng(42)
    close = 25140.0 + np.cumsum(rng.normal(0, 1.0, 40))
    open_ = close - rng.normal(0, 0.5, 40)
    df = pd.DataFrame(
        {
            "open": open_,
            "high": np.maximum(open_, close) + 2.0,
            "low": np.minimum(open_, close) - 2.0,
            "close": close,
            "volume": 1000.0,
        },
        index=idx,
    )

    def setbar(t, o, h, l, c):
        df.loc[pd.Timestamp(t, tz=wm.IST)] = [o, h, l, c, 1000.0]

    setbar("2026-12-31 13:22", 25139.0, 25150.50, 25138.0, 25139.0)  # prior high > neck (downtrend into B1)
    setbar("2026-12-31 13:31", 25141.0, 25143.0, 25137.0, 25138.0)
    setbar("2026-12-31 13:32", 25138.0, 25140.0, 25135.0, 25136.0)
    setbar("2026-12-31 13:33", 25136.0, 25138.0, 25132.90, 25134.0)  # B1
    setbar("2026-12-31 13:34", 25134.0, 25141.0, 25133.50, 25140.0)
    setbar("2026-12-31 13:35", 25140.0, 25143.0, 25138.0, 25142.0)
    setbar("2026-12-31 13:36", 25142.0, neck, 25138.0, 25146.00)      # P / neckline
    setbar("2026-12-31 13:37", 25146.0, 25147.0, 25139.0, 25140.00)
    setbar("2026-12-31 13:38", 25140.0, 25141.0, 25134.00, 25136.00)  # B2
    setbar("2026-12-31 13:39", 25136.0, 25146.50, 25140.0, ltp)
    return df


def _nifty_tick(ts: pd.Timestamp, ltp: float) -> dict:
    return {"symbol": "NIFTY", "ltp": ltp, "ltt": ts.timestamp(), "ltq": 10}


def test_pre_formation_watch_fires_once_and_logs_ledger(engine, monkeypatch):
    monkeypatch.setattr(wm, "vg_time_ok", lambda ts: True)
    frame = pre_watch_frame()
    engine._frames["NIFTY"] = frame
    set_exchange_time(engine, "2026-12-31 13:39:30")
    ts = frame.index[-1].tz_convert("UTC")
    ts_next = (frame.index[-1] + pd.Timedelta(seconds=20)).tz_convert("UTC")
    assert engine.process_tick(_nifty_tick(ts, 25146.55)) == 1
    assert wm.telegram_chart.send_for_row.call_count == 1
    row, used_frame, caption = wm.telegram_chart.send_for_row.call_args.args
    assert row["badge_override"] == "PRE-FORMING"
    assert row["outcomes"] == {}
    assert row["quality"]["neck"] == pytest.approx(25147.85)
    assert "PRE-FORMING · WATCH (not confirmed)" in caption
    assert "NIFTY 1m · W" in caption
    assert "25147.85" in caption and "IST" in caption
    assert "ENTRY" not in caption and "STOP" not in caption
    lines = [json.loads(ln) for ln in wm.ALERT_LEDGER_PATH.read_text().splitlines()]
    assert len(lines) == 1
    entry = lines[0]
    assert entry["path"] == "PRE-FORMING" and entry["note"] == "WATCH_ONLY"
    assert entry["watch_only"] is True and entry["latency_ms"] >= 0
    assert all(entry[k].endswith(" IST") for k in
               ("tick_ts_ist", "decision_ts_ist", "alert_ts_ist"))
    assert entry["breakout_ts_ist"] is None
    # Repeat tick in same minute must not re-send.
    assert engine.process_tick(_nifty_tick(ts_next, 25146.80)) == 0
    assert wm.telegram_chart.send_for_row.call_count == 1
    assert len(wm.ALERT_LEDGER_PATH.read_text().splitlines()) == 1


def test_pre_formation_suppressed_when_neckline_already_crossed(engine):
    frame = pre_watch_frame()
    engine._frames["NIFTY"] = frame
    set_exchange_time(engine, "2026-12-31 13:39:30")
    ts = frame.index[-1].tz_convert("UTC")
    # LTP above all causal necklines: FORMING path owns the cross, PRE stays silent.
    assert wm.detect_pre_formation(frame, 25147.85 + 0.01) is None
    # FORMING path owns the cross; PRE must stay silent.
    assert engine.process_tick(_nifty_tick(ts, 25197.00)) == 1
    entry = json.loads(wm.ALERT_LEDGER_PATH.read_text().strip())
    assert entry["path"] == "FORMING"


def test_nifty_1333_1339_observed_case_no_false_confirmation(engine, monkeypatch):
    """Exact observed 31 Dec 2026 NIFTY W: 1 PRE alert, failed breakout = 0 CONFIRMED."""
    monkeypatch.setattr(wm, "vg_time_ok", lambda ts: True)
    frame = pre_watch_frame()
    engine._frames["NIFTY"] = frame
    set_exchange_time(engine, "2026-12-31 13:44:30")
    ts_1339 = frame.index[-1].tz_convert("UTC")
    assert engine.process_tick(_nifty_tick(ts_1339, 25146.55)) == 1
    assert wm.telegram_chart.send_for_row.call_count == 1
    row, _, caption = wm.telegram_chart.send_for_row.call_args.args
    assert row["badge_override"] == "PRE-FORMING" and row["outcomes"] == {}
    assert "PRE-FORMING · WATCH (not confirmed)" in caption
    assert "NECKLINE *25147.85*" in caption

    # Repeat tick: no duplicate PRE.
    assert engine.process_tick(_nifty_tick(
        (frame.index[-1] + pd.Timedelta(seconds=15)).tz_convert("UTC"), 25146.20)) == 0
    assert wm.telegram_chart.send_for_row.call_count == 1

    # Structural detector sees no qualifying completed W on the failed breakout.
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [])
    for minute, price in ((40, 25162.50), (44, 25146.00)):
        tick_ts = pd.Timestamp(f"2026-12-31 13:{minute:02d}", tz="UTC+05:30").tz_convert("UTC")
        assert engine.process_tick(_nifty_tick(tick_ts, price)) == 0
    assert wm.telegram_chart.send_for_row.call_count == 1
    lines = [json.loads(ln) for ln in wm.ALERT_LEDGER_PATH.read_text().splitlines()]
    assert len(lines) == 1 and lines[0]["path"] == "PRE-FORMING"
    assert "READ_ONLY_TEST_TOKEN" not in wm.ALERT_LEDGER_PATH.read_text()


def test_ist_log_converter_and_ledger_have_no_secrets(monkeypatch, caplog, workdir):
    secret = "eyJSECRET_TOKEN_99999"
    monkeypatch.setattr(wm, "get_upstox_token", lambda: secret)
    wm.configure_ist_logging()
    assert logging.Formatter.converter is not None
    import time as _time
    ts = _time.mktime(datetime.now(wm.IST).timetuple())
    assert wm._ist_log_time(ts).tm_hour == datetime.fromtimestamp(ts, wm.IST).hour
    fmt = logging.Formatter("%(asctime)s IST %(message)s", datefmt="%d %b %Y, %I:%M:%S %p")
    text = fmt.format(logging.LogRecord("t", logging.INFO, __file__, 1, "msg", (), None))
    assert text.endswith(" IST msg") and str(datetime.now(wm.IST).year) in text

    caplog.set_level(logging.INFO, logger=wm.logger.name)
    eng = wm.WmWsEngine(seen_path=wm.SEEN_PATH, chart_out_dir=wm.CHART_OUT_DIR)
    wm.logger.warning("upstox WS error (%s)",
                      wm._safe_err(RuntimeError(f"Bearer {secret} cookie={secret}")))
    eng._append_ledger({
        "tick_ts_ist": wm._ist_human(datetime.now(wm.IST)),
        "path": "PRE-FORMING", "symbol": "NIFTY", "feed": "upstox WS ltpc",
        "latency_ms": 0.0, "note": "WATCH_ONLY",
    })
    captured = "\n".join(r.getMessage() for r in caplog.records)
    assert secret not in captured
    assert "RuntimeError" in captured
    assert secret not in wm.ALERT_LEDGER_PATH.read_text()


def test_standard_suppressed_on_forming_and_confirmed(engine, monkeypatch):
    """STANDARD must produce no alert, chart, dedupe entry or ledger line."""
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [
        fake_rec(fr, grade="STANDARD")
    ])
    assert engine.process_tick(_tick(ltp=25125.0)) == 0  # FORMING path
    frame = completed_frame()
    engine._frames["SENSEX"] = completed_frame(drop_last=True)
    assert engine._handle_completed("SENSEX", {
        "ts": frame.index[-1], "open": 25065.0, "high": 25126.0,
        "low": 25064.0, "close": 25125.0, "volume": 1000.0,
    }) == 0  # CONFIRMED path
    wm.telegram_chart.send_for_row.assert_not_called()
    wm.send_alert.assert_not_called()
    assert not wm.SEEN_PATH.exists()
    assert not wm.ALERT_LEDGER_PATH.exists()
    assert wm.QUALIFYING_GRADES == ("APEX", "EDGE", "PLATINUM", "GOLD")


@pytest.mark.parametrize("grade,edge,apex", [
    ("PLATINUM", False, False),
    ("GOLD", False, False),
    ("EDGE", True, False),
    ("APEX", True, True),
])
def test_qualifying_grades_fire(engine, monkeypatch, grade, edge, apex):
    frame = completed_frame()
    rec = fake_rec(frame, grade=grade)
    rec.edge_confluence = edge
    rec.apex_confluence = apex
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [rec])
    engine._frames["SENSEX"] = completed_frame(drop_last=True)
    assert engine._handle_completed("SENSEX", {
        "ts": frame.index[-1], "open": 25065.0, "high": 25126.0,
        "low": 25064.0, "close": 25125.0, "volume": 1000.0,
    }) == 1
    assert wm.telegram_chart.send_for_row.call_count == 1
    row, _, caption = wm.telegram_chart.send_for_row.call_args.args
    expected = "APEX" if apex else ("EDGE" if edge else grade)
    display = {"PLATINUM": "A+", "GOLD": "A"}.get(expected, expected)
    assert caption.startswith(f"*W · SENSEX 1m · {display}*")
    lines = [json.loads(ln) for ln in wm.ALERT_LEDGER_PATH.read_text().splitlines()]
    assert len(lines) == 1 and lines[0]["path"] == "CONFIRMED"
    assert lines[0]["grade"] == expected


@pytest.mark.parametrize("grade", ["PLATINUM", "GOLD"])
def test_geometry_depth_atr_floor_suppresses_shallow_qualifying_grade(engine, monkeypatch, grade):
    """PLATINUM/GOLD with depth_atr=0.8 (<1.0) must not alert on either path."""
    rec = fake_rec(completed_frame(), grade=grade)
    rec.depth_atr = 0.8
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [rec])
    assert engine.process_tick(_tick(ltp=25125.0)) == 0  # FORMING
    frame = completed_frame()
    engine._frames["SENSEX"] = completed_frame(drop_last=True)
    assert engine._handle_completed("SENSEX", {
        "ts": frame.index[-1], "open": 25065.0, "high": 25126.0,
        "low": 25064.0, "close": 25125.0, "volume": 1000.0,
    }) == 0  # CONFIRMED
    wm.telegram_chart.send_for_row.assert_not_called()
    wm.send_alert.assert_not_called()
    assert not wm.SEEN_PATH.exists()
    assert not wm.ALERT_LEDGER_PATH.exists()


@pytest.mark.parametrize("grade,depth_atr", [
    ("PLATINUM", 1.0), ("PLATINUM", 1.61), ("GOLD", 1.78),
])
def test_geometry_depth_atr_floor_at_or_above_one_fires(engine, monkeypatch, grade, depth_atr):
    rec = fake_rec(completed_frame(), grade=grade)
    rec.depth_atr = depth_atr
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [rec])
    engine._frames["SENSEX"] = completed_frame(drop_last=True)
    frame = completed_frame()
    assert engine._handle_completed("SENSEX", {
        "ts": frame.index[-1], "open": 25065.0, "high": 25126.0,
        "low": 25064.0, "close": 25125.0, "volume": 1000.0,
    }) == 1
    assert wm.telegram_chart.send_for_row.call_count == 1
    lines = [json.loads(ln) for ln in wm.ALERT_LEDGER_PATH.read_text().splitlines()]
    assert len(lines) == 1 and lines[0]["grade"] == grade


def test_pre_formation_w_does_not_flip_to_m_on_neckline_tick_noise():
    """ICICIBANK 31 Dec 2026 13:38-13:55 W must stay W across a 0.5-pt neck tick."""
    idx = pd.date_range("2026-12-31 13:30", periods=30, freq="1min", tz=wm.IST)
    rows = []
    for i, ts in enumerate(idx):
        # Background noise with real ~1.2-pt ATR, unique B1/B2 lows and P high.
        o, h, l, c = 1622.7, 1623.2, 1622.1, 1622.6
        if i < 4:       # warmup volatility sets ATR(14) ~1.5 like the live feed
            h, l = 1623.9, 1621.1
        if i == 14:     # prior swing high 1625.5 > neck 1623.5 (downtrend into B1)
            h, l = 1625.5, 1622.0
        elif i == 16:   # B1 low
            l, c = 1621.3, 1621.8
        elif i == 20:   # middle peak / neckline
            h, c = 1623.5, 1623.0
        elif i == 22:   # inner dip
            l, c = 1621.9, 1622.0
        elif i == 24:   # B2 low
            l, c = 1621.5, 1622.0
        elif i >= 25:   # rebound stays below neckline
            h, c = 1623.3, 1623.1
        rows.append((o, h, l, c, 1000.0))
    frame = pd.DataFrame(rows, columns=["open", "high", "low", "close", "volume"], index=idx)
    pre = wm.detect_pre_formation(frame, 1623.1)
    assert pre is not None and pre.kind == "W", f"got {pre}"
    assert abs(pre.b1 - 1621.3) < 1e-6 and abs(pre.b2 - 1621.5) < 1e-6
    # Once LTP crosses above the W neckline, PRE must stop (FORMING path takes over)
    # and must NOT flip to an already-broken-down M on the same pivot family.
    assert wm.detect_pre_formation(frame, 1623.6) is None


def test_pre_cooldown_prevents_duplicate_and_post_signal_flood(engine):
    """One PRE watch per symbol per 15 min, brief quiet after a real signal."""
    from datetime import timedelta
    now = datetime.now(wm.IST)
    engine._last_pre_ts["KOTAKBANK"] = now - timedelta(seconds=60)
    assert engine._check_pre_formation("KOTAKBANK", 516.0, now) == 0
    engine._last_pre_ts.clear()
    engine._last_signal_ts["KOTAKBANK"] = now - timedelta(seconds=60)
    assert engine._check_pre_formation("KOTAKBANK", 516.0, now) == 0
    assert wm.POST_SIGNAL_PRE_QUIET_SEC == 180.0
    engine._last_signal_ts.clear()
    assert wm.PRE_COOLDOWN_SEC == 900.0
    assert wm.PRE_SIM_TOL == 0.18
    assert wm.PRE_APPROACH_ATR == 1.0
    assert wm.PRE_FLIP_BUFFER_ATR == 0.15


def test_pre_formation_rejects_uptrend_pullback_and_post_b2_peak():
    """Observed LT/NIFTY uptrend pullbacks are NOT W/M formations."""
    idx = pd.date_range("2026-12-31 13:40", periods=30, freq="1min", tz=wm.IST)
    # Monotonic uptrend 4171->4179.5 with a shallow two-bar dip; no prior high
    # above the "neckline" 4179.90, so it cannot be a genuine W reversal.
    close = [4171.0 + i * 0.30 for i in range(30)]
    close[20:23] = [4178.2, 4177.3, 4177.5]
    frame = pd.DataFrame(
        {
            "open": close,
            "high": [c + 0.2 for c in close],
            "low": [c - 0.2 for c in close],
            "close": close,
            "volume": [1000.0] * len(idx),
        },
        index=idx,
    )
    assert wm.detect_pre_formation(frame, 4178.5) is None

    # The observed ICICIBANK 14:13 case had P (1620.90) AFTER B2: rejected now.
    idx2 = pd.date_range("2026-12-31 14:00", periods=18, freq="1min", tz=wm.IST)
    c2 = [1620.0] * 18
    frame2 = pd.DataFrame(
        {"open": c2, "high": [1620.2] * 18, "low": [1619.5] * 18,
         "close": c2, "volume": [1000.0] * 18}, index=idx2,
    )
    frame2.iloc[3, frame2.columns.get_loc("high")] = 1624.0  # L > neck
    frame2.iloc[6, frame2.columns.get_loc("low")] = 1619.70   # B1
    frame2.iloc[10, frame2.columns.get_loc("low")] = 1619.50   # B2
    frame2.iloc[15, frame2.columns.get_loc("high")] = 1620.90  # P after B2
    frame2.iloc[17, frame2.columns.get_loc("close")] = 1620.60
    assert wm.detect_pre_formation(frame2, 1620.60) is None


def test_multi_tf_resample_and_5m_pre_alert(engine, workdir, monkeypatch):
    """1m bars roll up into causal IST-aligned 5m frames and emit tf-tagged alerts."""
    idx = pd.date_range("2026-12-31 13:00", periods=25, freq="1min", tz=wm.IST)
    one = pd.DataFrame(
        {"open": [100.0] * 25, "high": [100.5] * 25,
         "low": [99.5] * 25, "close": [100.0] * 25, "volume": [10.0] * 25},
        index=idx,
    )
    five = wm._resample_1m(one, "5m")
    assert len(five) == 5 and five.index[0].strftime("%H:%M") == "13:00"
    assert wm._bucket_start(pd.Timestamp("2026-12-31 13:07:42+05:30"), "5m").strftime("%H:%M") == "13:05"
    # completed-only 5m buckets: 13:00 (5 bars) yes, 13:05 (1-bar stub) no
    six = pd.DataFrame(
        {"open": [100.0] * 6, "high": [100.5] * 6,
         "low": [99.5] * 6, "close": [100.0] * 6, "volume": [10.0] * 6},
        index=pd.date_range("2026-12-31 13:00", periods=6, freq="1min", tz=wm.IST),
    )
    done = wm._completed_htf(six, "5m")
    assert list(done.index) == [pd.Timestamp("2026-12-31 13:00", tz=wm.IST)]
    # A 1m stub of an open 5m bucket must never emit CONFIRMED.
    eng = wm.WmWsEngine(tfs=("1m", "5m"), seen_path=workdir / "seen2.json",
                        ledger_path=workdir / "ledger2.jsonl", chart_out_dir=workdir / "charts2")
    eng._frames["NIFTY"] = six.iloc[:2]
    eng._frames_by_tf["5m"]["NIFTY"] = wm._completed_htf(six.iloc[:1], "5m")
    assert eng._sync_higher_tfs("NIFTY", 100.0, datetime.now(wm.IST)) == 0
    assert eng._frames_by_tf["5m"]["NIFTY"].empty

    eng = wm.WmWsEngine(tfs=("1m", "5m"), seen_path=workdir / "seen.json",
                        ledger_path=workdir / "ledger.jsonl", chart_out_dir=workdir / "charts")
    assert set(eng._frames_by_tf) == {"1m", "5m"}
    # Build a clean 5m W: L=25150.5 > P=25147.85 > B1/B2 ~25133.
    idx5 = pd.date_range("2026-12-31 12:00", periods=22, freq="5min", tz=wm.IST)
    c5 = [25140.0] * 22
    f5 = pd.DataFrame(
        {"open": c5, "high": [25142.0] * 22, "low": [25138.0] * 22,
         "close": c5, "volume": [1000.0] * 22}, index=idx5,
    )
    f5.iloc[15, f5.columns.get_loc("high")] = 25150.50  # L (10m before B1)
    f5.iloc[17, f5.columns.get_loc("low")] = 25132.90    # B1
    f5.iloc[18, f5.columns.get_loc("high")] = 25147.85   # P neckline
    f5.iloc[20, f5.columns.get_loc("low")] = 25134.00    # B2 (15 min span)
    eng._frames_by_tf["5m"]["NIFTY"] = f5
    send = MagicMock(return_value=True)
    monkeypatch.setattr(wm.telegram_chart, "send_for_row", send)
    monkeypatch.setattr(wm, "vg_time_ok", lambda ts: True)
    assert eng._check_pre_formation("NIFTY", 25146.55, datetime.now(wm.IST), tf="5m") == 1
    row, used, caption = send.call_args.args
    assert row["tf"] == "5m" and "NIFTY 5m · W" in caption
    entry = json.loads((workdir / "ledger.jsonl").read_text().strip())
    assert entry["tf"] == "5m" and entry["path"] == "PRE-FORMING"


def test_shape_from_rec_pins_caption_neckline_to_drawn_p():
    """Confirmed W/M chart polyline P must equal the detector's neckline exactly."""
    frame = completed_frame()
    rec = fake_rec(frame)
    dec = int(frame.index.get_loc(pd.Timestamp(rec.t_breakout).tz_convert(wm.IST)))
    shape = wm._shape_from_rec(frame, rec, dec, float(frame["close"].iloc[dec]))
    assert shape["p_y"] == pytest.approx(float(rec.neckline))
    assert shape["r_y"] == pytest.approx(float(frame["close"].iloc[dec]))
    assert shape["b1"] == rec.i1 and shape["b2"] == rec.i2 and shape["p"] == rec.ip
    outer = "low" if rec.kind == "W" else "high"
    assert shape["b1_y"] == pytest.approx(float(frame[outer].iloc[rec.i1]))
    assert shape["b2_y"] == pytest.approx(float(frame[outer].iloc[rec.i2]))
    # L leg stays compact: <=15 real minutes before B1 and <=3x W/M depth.
    assert (frame.index[rec.i1] - frame.index[shape["l"]]).total_seconds() <= 900
    assert abs(shape["l_y"] - shape["b1_y"]) <= 3.0 * float(rec.depth) + 1e-9


def test_pre_message_id_threading(engine, workdir, monkeypatch):
    """PRE message_ids are stored and confirmed alerts reply to the latest PRE."""
    monkeypatch.setattr(wm, "PRE_MSG_PATH", workdir / "pre_msgs.json")
    engine._pre_msgs = {}
    engine._store_pre_msg("PRE|NIFTY|1m|W|2026-12-31T13:33:00+05:30", 4242, 25147.85)
    assert wm.PRE_MSG_PATH.is_file()
    mid, when = engine._pre_ref_for("NIFTY", "1m", "W", datetime.now(wm.IST))
    assert mid == 4242 and when

    assert engine._pre_ref_for("NIFTY", "15m", "W", datetime.now(wm.IST)) == (None, None)

    send = MagicMock(return_value=True)
    monkeypatch.setattr(wm.telegram_chart, "send_for_row", send)
    frame = completed_frame()
    rec = fake_rec(frame)
    assert engine._candidate("NIFTY", rec, frame, 25146.55, "FORMING",
                             len(frame) - 1, 25140.0)
    assert send.call_args.kwargs["reply_to_message_id"] == 4242
    assert "↳ Ref PRE" in send.call_args.args[2]


def test_future_tick_cannot_emit_or_poison_forming_state(engine, monkeypatch):
    fixed = pd.Timestamp("2026-12-31 13:39:30", tz=wm.IST).to_pydatetime()

    class ClockDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed if tz is not None else fixed.replace(tzinfo=None)

    monkeypatch.setattr(wm, "datetime", ClockDateTime)
    set_exchange_time(engine, fixed)
    frame = pre_watch_frame()
    engine._frames["NIFTY"] = frame
    future = pd.Timestamp("2026-12-31 16:00:00", tz=wm.IST)
    assert engine.process_tick(_nifty_tick(future.tz_convert("UTC"), 25146.55)) == 0
    wm.telegram_chart.send_for_row.assert_not_called()

    valid_ts = frame.index[-1] + pd.Timedelta(seconds=20)
    assert engine.process_tick(_nifty_tick(valid_ts.tz_convert("UTC"), 25146.55)) == 1
    forming = engine._aggregator.forming_1m("NIFTY")
    assert forming["ts"] == wm._ist_minute(valid_ts)
    assert wm.telegram_chart.send_for_row.call_count == 1


def test_confirmed_gate_uses_bar_close_not_bar_open(engine, monkeypatch):
    target = pd.Timestamp("2026-12-31 15:29", tz=wm.IST)
    frame = completed_frame()
    frame.index = pd.date_range(end=target, periods=len(frame), freq="1min", tz=wm.IST)
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [fake_rec(fr)])
    monkeypatch.setattr(wm.telegram_chart, "_compact_shape", lambda *a, **k: object())
    assert engine._emit_confirmed("NIFTY", frame, target, 25125.0) == 0
    wm.telegram_chart.send_for_row.assert_not_called()
    assert not wm.SEEN_PATH.exists()


def test_pre_rejects_neckline_break_between_p_and_b2(monkeypatch):
    idx = pd.date_range("2026-12-31 13:00", periods=20, freq="1min", tz=wm.IST)
    frame = pd.DataFrame(
        {"open": [95.0] * 20, "high": [95.0] * 20, "low": [95.0] * 20,
         "close": [95.0] * 20, "volume": [1000.0] * 20}, index=idx,
    )
    frame.iloc[8, frame.columns.get_loc("close")] = 101.0
    monkeypatch.setattr(wm, "_last_atr", lambda fr: 5.0)
    monkeypatch.setattr(
        wm, "_swing_pivots",
        lambda fr, left=2, right=0: (
            [(5, 90.0), (10, 90.2)], [(2, 110.0), (7, 100.0)]
        ),
    )
    assert wm.detect_pre_formation(frame, 99.0) is None


def test_candidate_bracket_has_no_runner_and_preserves_time_exit(engine, monkeypatch):
    captured = {}

    def capture_signal(sig):
        captured["sig"] = sig
        return "caption"

    monkeypatch.setattr(wm, "format_signal_alert", capture_signal)
    monkeypatch.setattr(wm.telegram_chart, "_compact_shape", lambda *a, **k: object())
    frame = completed_frame()
    rec = fake_rec(frame, kind="M")
    assert engine._candidate(
        "NIFTY", rec, frame, 25125.0, "CONFIRMED", len(frame) - 1, 25125.0
    ) is True
    sig = captured["sig"]
    assert not ({"partial", "partial_target", "runner"} & set(sig))
    depth = float(rec.depth)
    assert sig["stop"] == pytest.approx(25125.0 + 0.5 * depth)
    assert sig["target"] == pytest.approx(25125.0 - depth)
    row = wm.telegram_chart.send_for_row.call_args.args[0]
    assert list(row["outcomes"]) == ["100%@1.0R (1:2)"]

    entry_ts = pd.Timestamp(sig["entry_t"])
    exit_frame = pd.DataFrame(
        {"open": [25125.0] * 62, "high": [25125.0] * 62,
         "low": [25125.0] * 62, "close": [25125.0] * 62,
         "volume": [1000.0] * 62},
        index=pd.date_range(entry_ts, periods=62, freq="1min"),
    )
    wm.base.classify_signal(sig, exit_frame)
    assert sig["status"] == "CLOSED" and sig["exit_reason"] == "TIME EXIT 60m"


def test_pre_ledger_schema_preserves_unmatched_watch_neckline(engine, monkeypatch, workdir):
    monkeypatch.setattr(wm, "vg_time_ok", lambda ts: True)
    monkeypatch.setattr(wm, "PRE_MSG_PATH", workdir / "pre_msgs.json")
    frame = pre_watch_frame()
    engine._frames["NIFTY"] = frame
    set_exchange_time(engine, "2026-12-31 13:39:30")
    ts = frame.index[-1].tz_convert("UTC")
    assert engine.process_tick(_nifty_tick(ts, 25146.55)) == 1
    entry = json.loads(wm.ALERT_LEDGER_PATH.read_text().strip())
    assert entry["grade"] == "WATCH"
    assert entry["quality"]["tier"] == "WATCH"
    assert entry["quality"]["neck"] == pytest.approx(25147.85)
    assert entry["neckline"] == pytest.approx(25147.85)

    adapter = wm.base._load_telegram_adapter()
    rows = adapter.load_telegram_alerts(
        symbols=("NIFTY",), root=workdir, ledger_path=wm.ALERT_LEDGER_PATH
    )
    assert len(rows) == 1 and rows[0]["neckline"] == pytest.approx(25147.85)
    hit = adapter.to_preview_hits(rows)[0]
    assert hit["grade"] == "WATCH" and hit["neckline"] == pytest.approx(25147.85)


def test_confirmed_ledger_uses_actual_tf_and_quality_object(engine, monkeypatch):
    frame = completed_frame()
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [fake_rec(fr)])
    monkeypatch.setattr(wm.telegram_chart, "_compact_shape", lambda *a, **k: object())
    target = frame.index[-1]
    assert engine._emit_confirmed("NIFTY", frame, target, 25125.0, tf="5m") == 1
    entry = json.loads(wm.ALERT_LEDGER_PATH.read_text().strip())
    assert entry["tf"] == "5m"
    assert entry["grade"] == "GOLD"
    assert entry["quality"]["tier"] == "GOLD"
    assert entry["neckline"] == pytest.approx(25073.45)


def test_option_failure_does_not_consume_signal_dedupe(engine, monkeypatch):
    frame = stock_frame()
    rec = fake_rec(frame, neckline=848.0, base=845.0, depth=3.0)
    maps = iter([{}, quote_map("HDFCBANK")])
    monkeypatch.setattr(engine, "_quotes_for", lambda sym, force=False: next(maps))
    monkeypatch.setattr(wm.telegram_chart, "_compact_shape", lambda *a, **k: object())
    args = ("HDFCBANK", rec, frame, 849.5, "FORMING", len(frame) - 1,
            float(frame["close"].iloc[-2]))
    assert engine._candidate(*args) is False
    assert engine._candidate(*args) is True
    assert wm.telegram_chart.send_for_row.call_count == 1
    assert len(json.loads(wm.SEEN_PATH.read_text())["seen"]) == 1


def test_failed_dispatch_retries_then_dedupes_success(engine, monkeypatch):
    frame = completed_frame()
    rec = fake_rec(frame)
    chart = MagicMock(side_effect=[False, False, True])
    text = MagicMock(return_value=False)
    monkeypatch.setattr(wm.telegram_chart, "send_for_row", chart)
    monkeypatch.setattr(wm, "send_alert", text)
    monkeypatch.setattr(wm.telegram_chart, "_compact_shape", lambda *a, **k: object())
    args = ("NIFTY", rec, frame, 25125.0, "CONFIRMED", len(frame) - 1, 25125.0)
    results = [engine._candidate(*args) for _ in range(4)]
    assert results == [False, False, True, False]
    assert chart.call_count == 3 and text.call_count == 2
    lines = [json.loads(line) for line in wm.ALERT_LEDGER_PATH.read_text().splitlines()]
    assert len(lines) == 3 and lines[-1]["telegram_failed"] is False
    assert len(json.loads(wm.SEEN_PATH.read_text())["seen"]) == 1


def test_concurrent_process_tick_dispatches_once(engine, monkeypatch):
    barrier = threading.Barrier(2)
    real_shape = wm._shape_from_rec

    def synchronized_shape(*args, **kwargs):
        barrier.wait(timeout=5)
        return real_shape(*args, **kwargs)

    monkeypatch.setattr(wm, "_shape_from_rec", synchronized_shape)
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(engine.process_tick, _tick(ltp=25125.0)) for _ in range(2)]
        results = [future.result(timeout=10) for future in futures]
    assert sum(results) == 1
    assert wm.telegram_chart.send_for_row.call_count == 1
    assert len(wm.ALERT_LEDGER_PATH.read_text().splitlines()) == 1


def test_concurrent_pre_cooldown_dispatches_once(engine, monkeypatch):
    monkeypatch.setattr(wm, "vg_time_ok", lambda ts: True)
    barrier = threading.Barrier(2)
    calls = 0
    calls_lock = threading.Lock()

    class SynchronizedSeen(set):
        def __contains__(self, key):
            nonlocal calls
            result = super().__contains__(key)
            with calls_lock:
                wait = str(key).startswith("PRE|") and calls < 2
                if wait:
                    calls += 1
            if wait:
                barrier.wait(timeout=5)
            return result

    engine._seen = SynchronizedSeen()
    frame = pre_watch_frame()
    engine._frames["NIFTY"] = frame
    now = datetime.now(wm.IST)
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [
            pool.submit(
                engine._check_pre_formation, "NIFTY", 25146.55, now,
                tf="1m", frame=frame,
            )
            for _ in range(2)
        ]
        results = [future.result(timeout=10) for future in futures]
    assert sum(results) == 1
    assert wm.telegram_chart.send_for_row.call_count == 1
    assert len(wm.ALERT_LEDGER_PATH.read_text().splitlines()) == 1


def test_ws_callback_survives_normalization_error(monkeypatch):
    sup = wm.WsSupervisor(["old"], {"old": "NIFTY"}, lambda: "TOKEN", None)
    ticks = queue.Queue()
    sup.bind_queue(ticks)
    with monkeypatch.context() as patch:
        patch.setattr(wm, "normalize_ticks", MagicMock(side_effect=RuntimeError("bad tick")))
        sup._on_message({"type": "market_info"})
    sup._on_message({"symbol": "NIFTY", "ltp": 100.0, "ltt": datetime.now(wm.IST).timestamp()})
    assert ticks.get_nowait()["symbol"] == "NIFTY"


def test_ws_callback_uses_one_key_mapping_snapshot_during_refresh(monkeypatch):
    sup = wm.WsSupervisor(["old"], {"old": "NIFTY"}, lambda: "TOKEN", None)
    ticks = queue.Queue()
    sup.bind_queue(ticks)
    real_normalize = wm.normalize_ticks
    calls = 0

    def refresh_during_normalize(data, mapping):
        nonlocal calls
        calls += 1
        if calls == 1:
            sup.set_keys(["new"], {"new": "SENSEX"})
        return real_normalize(data, mapping)

    monkeypatch.setattr(wm, "normalize_ticks", refresh_during_normalize)
    sup._on_message({
        "instrument_key": "old", "ltp": 100.0,
        "ltt": datetime.now(wm.IST).timestamp(),
    })
    assert calls == 1
    assert ticks.get_nowait()["symbol"] == "NIFTY"


def test_pre_inflight_guard_is_per_symbol_not_per_formation(engine, monkeypatch):
    monkeypatch.setattr(wm, "vg_time_ok", lambda ts: True)
    frame = pre_watch_frame()
    engine._frames["NIFTY"] = frame
    engine._inflight.add("PRE_ACTIVE|NIFTY")
    assert engine._check_pre_formation(
        "NIFTY", 25146.55, datetime.now(wm.IST), tf="1m", frame=frame
    ) == 0
    wm.telegram_chart.send_for_row.assert_not_called()


def test_subscribe_failure_marks_disconnect_without_escaping(monkeypatch):
    fake = FakeStreamer()
    fake.subscribe = MagicMock(side_effect=RuntimeError("subscribe failed"))
    closed = MagicMock()
    opened = MagicMock()
    sup = wm.WsSupervisor(["old"], {"old": "NIFTY"}, lambda: "TOKEN", None)

    def on_close():
        closed()
        sup._mark_disconnected()

    monkeypatch.setattr("upstox_client.MarketDataStreamerV3", lambda *a, **k: fake)
    streamer = wm._make_streamer("TOKEN", ["old"], on_open=opened, on_close=on_close)
    streamer.on("open", sup._mark_connected)
    streamer.emit("open")
    closed.assert_called_once_with()
    opened.assert_not_called()
    assert sup._disconnected.is_set() and not sup.connected


def _state_snapshot(engine):
    return {
        "forming": copy.deepcopy(engine._aggregator.forming_1m("NIFTY")),
        "closed": copy.deepcopy(engine._aggregator.closed_1m_bars("NIFTY")),
        "frames": {
            tf: {sym: frame.copy(deep=True) for sym, frame in frames.items()}
            for tf, frames in engine._frames_by_tf.items()
        },
        "ticks": engine.ticks,
        "alerts": engine.alerts,
        "last_ltp": dict(engine._last_ltp),
        "seen": set(engine._seen),
        "active": dict(engine._active),
    }


def _assert_state_snapshot(engine, snapshot) -> None:
    assert engine._aggregator.forming_1m("NIFTY") == snapshot["forming"]
    assert engine._aggregator.closed_1m_bars("NIFTY") == snapshot["closed"]
    assert engine._frames_by_tf.keys() == snapshot["frames"].keys()
    for tf, frames in snapshot["frames"].items():
        assert engine._frames_by_tf[tf].keys() == frames.keys()
        for sym, frame in frames.items():
            assert engine._frames_by_tf[tf][sym].equals(frame), (tf, sym)
    assert engine.ticks == snapshot["ticks"]
    assert engine.alerts == snapshot["alerts"]
    assert engine._last_ltp == snapshot["last_ltp"]
    assert engine._seen == snapshot["seen"]
    assert engine._active == snapshot["active"]


def test_future_within_window_tick_has_no_alert_or_state_mutation(engine, monkeypatch):
    set_exchange_time(engine, "2027-01-01 10:00:00")
    assert wm.EXCHANGE_TICK_SKEW_SEC == 2.0
    assert engine._tick_admissible(pd.Timestamp("2027-01-01 10:00:02", tz=wm.IST))
    assert not engine._tick_admissible(pd.Timestamp("2027-01-01 10:00:02.000001", tz=wm.IST))
    frame = completed_frame()
    frame.index = pd.date_range(
        end=pd.Timestamp("2027-01-01 09:58", tz=wm.IST),
        periods=len(frame), freq="1min", tz=wm.IST,
    )
    engine._frames["NIFTY"] = frame
    engine._tfs = ("1m", "5m")
    engine._frames_by_tf["5m"] = {"NIFTY": wm._completed_htf(frame, "5m")}
    seed_ts = pd.Timestamp("2027-01-01 09:59:30", tz=wm.IST).tz_convert("UTC")
    engine._aggregator.update(_nifty_tick(seed_ts, 25100.0))
    detect = MagicMock(side_effect=lambda fr, timeframe="1m": [fake_rec(fr)])
    monkeypatch.setattr(engine, "_detect", detect)
    monkeypatch.setattr(wm.telegram_chart, "_compact_shape", lambda *a, **k: object())
    wm.telegram_chart.send_for_row.reset_mock()
    before = _state_snapshot(engine)

    # This would roll the 09:59 bar into completed 1m and 5m paths if admitted.
    future_ts = pd.Timestamp("2027-01-01 14:00:00", tz=wm.IST).tz_convert("UTC")
    result = engine.process_tick(_nifty_tick(future_ts, 25125.0))

    assert (result, detect.call_count, wm.telegram_chart.send_for_row.call_count) == (0, 0, 0)
    _assert_state_snapshot(engine, before)
    assert not wm.SEEN_PATH.exists() and not wm.ALERT_LEDGER_PATH.exists()


def test_wrong_session_date_tick_has_no_alert_or_state_mutation(engine, monkeypatch):
    set_exchange_time(engine, "2027-01-01 10:00:00")
    frame = pre_watch_frame()
    frame.index = pd.date_range(
        end=pd.Timestamp("2027-01-01 09:59", tz=wm.IST),
        periods=len(frame), freq="1min", tz=wm.IST,
    )
    engine._frames["NIFTY"] = frame
    engine._tfs = ("1m", "5m")
    engine._frames_by_tf["5m"] = {"NIFTY": wm._completed_htf(frame, "5m")}
    htf_forming = MagicMock(wraps=engine._htf_forming)
    monkeypatch.setattr(engine, "_htf_forming", htf_forming)
    wm.telegram_chart.send_for_row.reset_mock()
    before = _state_snapshot(engine)

    previous_day_ts = pd.Timestamp("2026-12-31 10:00:00", tz=wm.IST).tz_convert("UTC")
    result = engine.process_tick(_nifty_tick(previous_day_ts, 25146.55))

    assert (result, htf_forming.call_count, wm.telegram_chart.send_for_row.call_count) == (0, 0, 0)
    _assert_state_snapshot(engine, before)
    assert not wm.SEEN_PATH.exists() and not wm.ALERT_LEDGER_PATH.exists()


def test_1530_close_boundary_is_intentionally_exclusive(engine, monkeypatch):
    """vg_time_ok is end-exclusive: no confirmed entry at 15:30; 15:28 is the last eligible 1m bar."""
    set_exchange_time(engine, "2026-12-31 15:30:00")
    assert engine._tick_admissible(pd.Timestamp("2026-12-31 15:29:59", tz=wm.IST))
    assert not engine._tick_admissible(pd.Timestamp("2026-12-31 15:30:00", tz=wm.IST))
    target = pd.Timestamp("2026-12-31 15:29", tz=wm.IST)
    frame = completed_frame()
    frame.index = pd.date_range(end=target, periods=len(frame), freq="1min", tz=wm.IST)
    monkeypatch.setattr(wm.telegram_chart, "_compact_shape", lambda *a, **k: object())
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [fake_rec(fr)])

    assert not wm._completed_bar_time_ok(target, "1m")
    assert wm._completed_bar_time_ok(target - pd.Timedelta(minutes=1), "1m")
    assert engine._emit_confirmed("NIFTY", frame, target, 25125.0) == 0

    previous = target - pd.Timedelta(minutes=1)
    monkeypatch.setattr(engine, "_detect", lambda fr, timeframe="1m": [fake_rec(fr, kind="M")])
    assert engine._emit_confirmed(
        "NIFTY", frame.iloc[:-1], previous, 25125.0, tick_dt=engine.exchange_clock
    ) == 1
    assert wm.telegram_chart.send_for_row.call_count == 1
    assert "|M|" in json.loads(wm.SEEN_PATH.read_text())["seen"][0]


