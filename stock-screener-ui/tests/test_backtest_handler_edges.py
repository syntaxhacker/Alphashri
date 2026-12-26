"""Handler-level edge tests for handle_run_backtest (E5/E6/E7/E10 + I1-I4).

Converts the backtest-edge-cases / interval-variants probe lanes to pytest:
in-process handler calls only, fake fetch seam returning cached/synthetic
frames, no network and no token. Real RELIANCE 5m frame is used when the
keep2 cache is present; otherwise a seeded synthetic intraday frame stands
in (assertions compare runs against each other, not absolute trade counts).
"""

import pickle
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

import backtest.utils as bt_utils
import backtest.strategies.new_patterns_week42 as w42
from backtest.api import handle_run_backtest
from backtest.strategies.ema_cross import EMACrossStrategy
from backtest.strategies.orb import ORBStrategy
from backtest.strategies.smc import SMCStrategy

pytestmark = pytest.mark.unit

_REAL_5M = Path("/tmp/opencode/alphashri-keep2/realdata-multi-throughput/RELIANCE_intraday5m.pkl")


def _synthetic_intraday() -> pd.DataFrame:
    rng = np.random.default_rng(7)
    frames = []
    for day in ("2026-12-10", "2026-12-11", "2026-12-14"):
        n = 75
        idx = pd.date_range(f"{day} 09:15", periods=n, freq="5min", tz="Asia/Kolkata")
        close = 1000.0 * np.exp(np.cumsum(rng.normal(0.0002, 0.0015, n)))
        open_ = np.empty(n)
        open_[0] = close[0] * 0.999
        open_[1:] = close[:-1]
        high = np.maximum(open_, close) * 1.001
        low = np.minimum(open_, close) * 0.999
        frames.append(pd.DataFrame(
            {"open": open_, "high": high, "low": low, "close": close,
             "volume": rng.uniform(50_000, 150_000, n)}, index=idx))
    return pd.concat(frames).sort_index().tz_convert("UTC")


def _synthetic_daily() -> pd.DataFrame:
    """Seeded 250-bar daily frame ending Fri 2026-10-09, as fetch_daily returns it."""
    rng = np.random.default_rng(7)
    n = 250
    sessions = pd.bdate_range(end="2026-10-09", periods=n)
    close = 1000.0 * np.exp(np.cumsum(rng.normal(0.0005, 0.01, n)))
    open_ = np.empty(n)
    open_[0] = close[0]
    open_[1:] = close[:-1] * (1 + rng.normal(0.0, 0.002, n - 1))
    high = np.maximum(open_, close) * (1 + rng.uniform(0, 0.004, n))
    low = np.minimum(open_, close) * (1 - rng.uniform(0, 0.004, n))
    idx = pd.DatetimeIndex(
        [pd.Timestamp(d.date(), tz="Asia/Kolkata").tz_convert("UTC") for d in sessions])
    out = pd.DataFrame({"open": open_, "high": high, "low": low, "close": close,
                        "volume": rng.uniform(80_000, 1_200_000, n)}, index=idx)
    out["_sess"] = w42._ist_session_dates(out)
    return out.sort_index()


@pytest.fixture(scope="module")
def intraday_frame() -> pd.DataFrame:
    if _REAL_5M.exists():
        return pickle.loads(_REAL_5M.read_bytes())
    return _synthetic_intraday()


class _FakeClient:
    """Fake Upstox client: BOOM* symbols raise, EMPTY is empty, else the frame."""

    def __init__(self, frame: pd.DataFrame):
        self._frame = frame
        self.hist_calls: list[str] = []

    def fetch_historical_data_v3(self, symbol=None, **kw):
        self.hist_calls.append(symbol)
        if str(symbol).startswith("BOOM"):
            raise RuntimeError("upstream boom (fake)")
        if symbol == "EMPTY":
            return self._frame.iloc[0:0].copy()
        return self._frame.copy()

    def fetch_intraday_data_v3(self, symbol=None, **kw):
        return None


@pytest.fixture()
def fake_client(monkeypatch, intraday_frame):
    monkeypatch.setenv("UPSTOX_ANALYTICS_TOKEN", "test-analytics-token")
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    fake = _FakeClient(intraday_frame)
    monkeypatch.setattr(bt_utils, "get_upstox_client_from_db", lambda *a, **k: (fake, None))
    monkeypatch.setattr(bt_utils, "get_upstox_client_with_token", lambda *a, **k: (fake, None))
    return fake


def _body(strategy="orb", symbols=("RELIANCE",), params=None, days=30):
    return {"strategy": strategy, "symbols": list(symbols),
            "params": dict(params or {}), "days": days}


# --- E6: days validation at handler level -----------------------------------

@pytest.mark.parametrize("days", [0, -1, 2191, 99999])
def test_days_out_of_range_rejected(fake_client, days):
    result = handle_run_backtest(_body(days=days))
    assert result == {"error": "days must be between 1 and 2190"}
    assert fake_client.hist_calls == []


def test_days_above_old_365_cap_accepted(fake_client):
    result = handle_run_backtest(_body(days=730))
    assert "error" not in result
    assert result["config"]["days"] == 730


def test_days_missing_uses_default(fake_client):
    body = _body()
    del body["days"]
    result = handle_run_backtest(body)
    assert "error" not in result
    assert result["config"]["days"] == 2190


def test_days_integral_float_accepted(fake_client):
    result = handle_run_backtest(_body(days=30.0))
    assert "error" not in result
    assert result["config"]["days"] == 30


# --- E5: duplicate symbols deduped, order preserved -------------------------

def test_duplicate_symbols_deduped(fake_client):
    distinct = handle_run_backtest(_body(symbols=["BBB", "AAA"]))
    dup = handle_run_backtest(_body(symbols=["BBB", "AAA", "BBB"]))
    assert dup["config"]["symbols"] == ["BBB", "AAA"]
    assert dup["totals"] == distinct["totals"]
    assert len(dup["results"]) == len(distinct["results"])
    # BBB fetched on distinct run + once on dup run (not twice).
    assert fake_client.hist_calls.count("BBB") == 2
    assert fake_client.hist_calls.count("AAA") == 2


# --- E7/I1: validate_params crash-proofing ----------------------------------

def test_ema_timeframe_string_no_crash(fake_client):
    assert EMACrossStrategy().validate_params({"timeframe": "5minute"}) == [
        "Timeframe must be between 1 and 60 minutes"]
    result = handle_run_backtest(_body(strategy="ema_cross", params={"timeframe": "5minute"}))
    assert result["error"] == "Invalid parameters"
    assert result["details"] == ["Timeframe must be between 1 and 60 minutes"]
    assert fake_client.hist_calls == []


def test_orb_or_minutes_string_no_crash(fake_client):
    assert ORBStrategy().validate_params({"or_minutes": "abc"}) == [
        "OR Period must be at least 15 minutes"]
    result = handle_run_backtest(_body(params={"or_minutes": "abc"}))
    assert result["error"] == "Invalid parameters"
    assert "OR Period must be at least 15 minutes" in result["details"]
    assert fake_client.hist_calls == []


def test_orb_timeframe_garbage_rejected(fake_client):
    result = handle_run_backtest(_body(params={"timeframe": "banana"}))
    assert result["error"] == "Invalid parameters"


# --- E10: all-symbols-failed aggregated error; partial failures preserved ---

def test_all_symbols_failed_aggregated_error(fake_client):
    result = handle_run_backtest(_body(symbols=["BOOM1", "BOOM2"]))
    assert result["error"].startswith("Backtest failed for all symbols:")
    assert "BOOM1" in result["error"] and "BOOM2" in result["error"]
    assert [s["symbol"] for s in result["skipped_stocks"]] == ["BOOM1", "BOOM2"]


def test_partial_failure_keeps_success_shape(fake_client):
    result = handle_run_backtest(_body(symbols=["EMPTY", "RELIANCE"]))
    assert "error" not in result
    assert [s["symbol"] for s in result["skipped_stocks"]] == ["EMPTY"]


# --- I2: SMC timeframe validation (mirrors orb {1,5,15}) --------------------

def test_smc_timeframe_7_rejected(fake_client):
    assert SMCStrategy().validate_params({"timeframe": 7}) == [
        "Timeframe must be one of 1, 5, 15"]
    result = handle_run_backtest(_body(strategy="smc", params={"timeframe": 7}))
    assert result["error"] == "Invalid parameters"
    assert result["details"] == ["Timeframe must be one of 1, 5, 15"]
    assert fake_client.hist_calls == []


def test_smc_timeframe_garbage_rejected_at_validate_level():
    assert SMCStrategy().validate_params({"timeframe": "1day"}) == [
        "Timeframe must be one of 1, 5, 15"]


# --- I3/I4: daily timeframe for intraday skip; week42 backward-compat -------

@pytest.mark.parametrize("strategy,timeframe", [("orb", "1day"), ("smc", 1440)])
def test_daily_timeframe_intraday_skipped(fake_client, strategy, timeframe):
    result = handle_run_backtest(_body(strategy=strategy, params={"timeframe": timeframe}))
    assert result["error"].startswith("Backtest failed for all symbols:")
    assert [s["symbol"] for s in result["skipped_stocks"]] == ["RELIANCE"]
    assert "daily timeframe" in result["skipped_stocks"][0]["error"]
    assert "intraday" in result["skipped_stocks"][0]["error"]
    assert fake_client.hist_calls == []


def test_week42_timeframe_5minute_still_runs(monkeypatch):
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    calls = []

    def _fetch(sym):
        calls.append(sym)
        return _synthetic_daily()

    monkeypatch.setattr(w42, "fetch_daily", _fetch)
    # Valid-enum timeframe is accepted and ignored (daily full-history by design).
    assert w42.AccumBreakoutStrategy().validate_params({"timeframe": "5minute"}) == []
    result = handle_run_backtest(
        _body(strategy="accum_breakout", params={"timeframe": "5minute"}, days=90))
    assert "error" not in result
    assert result["skipped_stocks"] == []
    assert calls == ["RELIANCE"]


def test_week42_garbage_timeframe_rejected(monkeypatch):
    calls = []
    monkeypatch.setattr(w42, "fetch_daily", lambda sym: calls.append(sym))
    assert w42.AccumBreakoutStrategy().validate_params({"timeframe": "banana"}) != []
    result = handle_run_backtest(
        _body(strategy="accum_breakout", params={"timeframe": "banana"}, days=90))
    assert result["error"] == "Invalid parameters"
    assert calls == []


# --- preserved control behaviour --------------------------------------------

def test_unknown_strategy_and_empty_symbols(fake_client):
    assert handle_run_backtest(_body(strategy="nope_strategy")) == {
        "error": "Unknown strategy: nope_strategy"}
    assert handle_run_backtest(_body(symbols=[])) == {"error": "No symbols provided"}


def test_valid_orb_timeframe_control(fake_client):
    result = handle_run_backtest(_body(params={"timeframe": 5}))
    assert "error" not in result
    assert fake_client.hist_calls == ["RELIANCE"]
