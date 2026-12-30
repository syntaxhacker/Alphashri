"""Causal portfolio backtest engine invariants on seeded synthetic daily OHLCV frames.

Builds deterministic 12-symbol x 400-session frames in-module so collection and
execution never depend on local artifacts, disk caches or the network. Pins
response contract, attribution, trading-cost, benchmark and future-corruption
causality properties instead of cached 6Y research numbers.
"""

from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest

import backtest.portfolio as portfolio_module
from backtest.portfolio import DEFAULT_DAYS, run_portfolio_backtest

pytestmark = pytest.mark.unit

N_SYMBOLS = 12
N_SESSIONS = 400
CUT_INDEX = 200
SYMBOLS = [f"SYN{i:02d}" for i in range(1, N_SYMBOLS + 1)]

BEST_DD_DIP = dict(peak_window=120, dip_low_pct=2.0, dip_high_pct=6.0,
                   cash_exposure_pct=0.0, rebalance='monthly', band=0.0)
BEST_ROTATION = dict(lookback_days=252, skip_days=5, rebalance_every=5,
                     top_k=10, gate='none', risk_adjusted=False)

STRATEGIES = [("dd_dip_band", BEST_DD_DIP), ("momentum12_rotation", BEST_ROTATION)]
RESPONSE_KEYS = {"strategy", "config", "results", "totals", "stats",
                 "buy_hold", "equity_curve", "portfolio_trades", "per_symbol"}


def _synthetic_frames() -> dict[str, pd.DataFrame]:
    rng = np.random.default_rng(873)
    end = pd.Timestamp.now(tz="UTC").normalize() - pd.Timedelta(days=7)
    index = pd.bdate_range(end=end, periods=N_SESSIONS, tz="UTC")
    t = np.arange(N_SESSIONS, dtype=float)
    frames: dict[str, pd.DataFrame] = {}
    for j, sym in enumerate(SYMBOLS):
        phase = j * 0.53
        drift = 0.00035 + 0.00018 * ((j % 4) - 1.5)
        wave = 0.0009 * np.sin(2 * np.pi * t / 85.0 + phase)
        momentum = 0.0011 * np.sin(2 * np.pi * t / 41.0 + phase * 1.7)
        shocks = rng.normal(0.0, 0.011, N_SESSIONS)
        close = 100.0 * (1.0 + 0.17 * j) * np.exp(np.cumsum(drift + wave + momentum + shocks))
        prev = np.concatenate(([close[0]], close[:-1]))
        open_ = prev * (1.0 + rng.normal(0.0, 0.002, N_SESSIONS))
        high = np.maximum(open_, close) * (1.0 + np.abs(rng.normal(0.0, 0.003, N_SESSIONS)))
        low = np.minimum(open_, close) * (1.0 - np.abs(rng.normal(0.0, 0.003, N_SESSIONS)))
        volume = rng.uniform(2e5, 1.5e6, N_SESSIONS)
        frames[sym] = pd.DataFrame(
            {"open": open_, "high": high, "low": low, "close": close, "volume": volume},
            index=index,
        )
    return frames


FRAMES = _synthetic_frames()


def _run(strategy: str, params: dict | None = None,
         frames: dict[str, pd.DataFrame] | None = None) -> dict:
    return run_portfolio_backtest(
        strategy, SYMBOLS, days=DEFAULT_DAYS, params=params,
        frames=FRAMES if frames is None else frames,
    )


@pytest.fixture(scope="module")
def dd_result():
    return _run("dd_dip_band", BEST_DD_DIP)


@pytest.fixture(scope="module")
def rot_result():
    return _run("momentum12_rotation", BEST_ROTATION)


def _stat(result, key):
    return result["stats"][key]


class TestPortfolioResponseContract:
    @pytest.mark.parametrize("strategy,params", STRATEGIES)
    def test_response_contract(self, strategy, params):
        res = _run(strategy, params)
        assert RESPONSE_KEYS <= set(res)
        assert res["strategy"] == strategy
        assert len(res["equity_curve"]) == N_SESSIONS
        assert _stat(res, "trading_days") == N_SESSIONS
        assert _stat(res, "symbol_count") == N_SYMBOLS
        assert len(res["results"]) == N_SYMBOLS
        assert set(res["per_symbol"]) == set(SYMBOLS)
        assert res["portfolio_trades"]
        assert all(t["costs"] >= 0 and t["turnover"] >= 0 for t in res["portfolio_trades"])
        assert res["config"]["days"] == DEFAULT_DAYS
        assert res["config"]["include_costs"] is True

    @pytest.mark.parametrize("strategy,params", STRATEGIES)
    def test_attribution_sums_to_net_pnl(self, strategy, params):
        res = _run(strategy, params)
        contributed = sum(v["contribution_pnl"] for v in res["per_symbol"].values())
        assert contributed == pytest.approx(_stat(res, "total_pnl"), abs=1.0)

    @pytest.mark.parametrize("strategy,params", STRATEGIES)
    def test_full_window_split_matches_stats(self, strategy, params):
        res = _run(strategy, params)
        full = res["stats"]["splits"]["FULL_6Y"]
        assert full["total_pnl"] == pytest.approx(_stat(res, "total_pnl"), abs=1.0)
        assert full["final_capital"] == pytest.approx(_stat(res, "final_capital"), abs=1.0)


class TestBuyAndHoldBenchmark:
    @pytest.mark.parametrize("strategy,params", STRATEGIES)
    def test_benchmark_curve_alignment(self, strategy, params):
        res = _run(strategy, params)
        bh = res["buy_hold"]
        assert len(bh["equity_curve"]) == len(res["equity_curve"]) == N_SESSIONS
        for i, row in enumerate(res["equity_curve"]):
            assert row["benchmark_equity"] == bh["equity_curve"][i]["equity"]
        assert bh["equity_curve"][0]["equity"] == pytest.approx(_stat(res, "initial_capital"))
        assert bh["total_costs"] > 0
        assert bh["splits"]["FULL_6Y"]["total_pnl"] == pytest.approx(bh["total_pnl"], abs=1.0)


class TestCostsAndCausality:
    @pytest.mark.parametrize("strategy,params", STRATEGIES)
    def test_costs_are_deducted(self, strategy, params):
        gross = _run(strategy, {**params, "include_costs": False})
        net = _run(strategy, {**params, "include_costs": True})
        assert _stat(net, "total_costs") > 0
        assert _stat(gross, "total_costs") == 0
        assert _stat(net, "total_pnl") < _stat(gross, "total_pnl")
        assert _stat(gross, "total_pnl") - _stat(net, "total_pnl") >= 0.5 * _stat(net, "total_costs")
        trades = net["portfolio_trades"]
        assert sum(t["costs"] for t in trades) == pytest.approx(_stat(net, "total_costs"),
                                                                abs=0.01 * len(trades))
        assert sum(t["turnover"] for t in trades) == pytest.approx(_stat(net, "turnover"),
                                                                   abs=0.01 * len(trades))
        assert all(t["costs"] == 0 for t in trades if t["turnover"] == 0)
        assert any(t["costs"] > 0 and t["turnover"] > 0 for t in trades)
        assert gross["buy_hold"]["total_costs"] == 0
        assert net["buy_hold"]["total_costs"] > 0
        assert net["buy_hold"]["total_pnl"] < gross["buy_hold"]["total_pnl"]

    @pytest.mark.parametrize("strategy,params", STRATEGIES)
    def test_future_corruption_probe(self, strategy, params):
        base = _run(strategy, params)
        cut_ts = FRAMES[SYMBOLS[0]].index[CUT_INDEX]
        corrupted: dict[str, pd.DataFrame] = {}
        for sym, df in FRAMES.items():
            d2 = df.copy()
            mask = d2.index > cut_ts
            assert int(mask.sum()) > 0
            d2.loc[mask, ["open", "high", "low", "close"]] *= 1.37
            corrupted[sym] = d2
        altered = _run(strategy, params, frames=corrupted)
        for i in range(CUT_INDEX + 1):
            assert base["equity_curve"][i]["equity"] == altered["equity_curve"][i]["equity"]
            assert (base["equity_curve"][i]["benchmark_equity"]
                    == altered["equity_curve"][i]["benchmark_equity"])
        # Scale-invariant magnitude: the synthetic fixture has 12 symbols x
        # Rs 100k (Rs 1.2M capital), so the old absolute Rs 100k probe from
        # the 50-symbol / Rs 5M dataset is unreachable for fixed-Q exposure.
        assert abs(_stat(base, "total_pnl") - _stat(altered, "total_pnl")) > (
            0.02 * _stat(base, "initial_capital")
        )


class TestApiRoute:
    def test_portfolio_run_endpoint(self, monkeypatch, dd_result):
        from fastapi.testclient import TestClient
        import api.backtest_routes as backtest_routes
        import api_server_fastapi
        from api.auth import get_current_user

        real_run = portfolio_module.run_portfolio_backtest

        def _run_with_synthetic_frames(strategy, symbols, days=DEFAULT_DAYS,
                                       params=None, client=None, frames=None):
            return real_run(strategy, symbols, days=days, params=params, frames=FRAMES)

        monkeypatch.setattr(portfolio_module, "run_portfolio_backtest", _run_with_synthetic_frames)
        monkeypatch.setattr(backtest_routes, "get_upstox_token", lambda: True)

        app = api_server_fastapi.app
        app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=1)
        client = TestClient(app)
        try:
            r = client.post(
                "/api/backtest/portfolio/run",
                json={"strategy": "dd_dip_band", "symbols": SYMBOLS,
                      "days": DEFAULT_DAYS, "params": BEST_DD_DIP},
            )
            assert r.status_code == 200, r.text[:500]
            body = r.json()
            assert body["strategy"] == "dd_dip_band"
            assert RESPONSE_KEYS <= set(body)
            assert len(body["equity_curve"]) == N_SESSIONS
            assert body["stats"]["total_pnl"] == pytest.approx(
                _stat(dd_result, "total_pnl"), abs=0.01)
            bad = client.post(
                "/api/backtest/portfolio/run",
                json={"strategy": "does_not_exist", "symbols": SYMBOLS},
            )
            assert bad.status_code == 400
        finally:
            client.close()
            app.dependency_overrides.clear()
