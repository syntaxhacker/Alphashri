"""First-class portfolio backtest engine and the two validated 6Y alpha strategies.

Pins 6Y/train/held-out numbers from the causal research CSVs
(``alpha_vol_scaling.csv``, ``alpha_rotation.csv``) on cached 1D candles,
plus causality, trading-cost and buy-and-hold benchmark invariants.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from backtest.portfolio import DEFAULT_DAYS, load_daily_frames, run_portfolio_backtest
from backtest.utils import CachedUpstoxClient

pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[1]
QA = Path("/workspaces/test-rag/.agent-artifacts/pr873-qa")
SYMBOLS = json.loads((QA / "nifty50.json").read_text())

BEST_DD_DIP = dict(peak_window=120, dip_low_pct=2.0, dip_high_pct=6.0,
                   cash_exposure_pct=0.0, rebalance='monthly', band=0.0)
BEST_ROTATION = dict(lookback_days=252, skip_days=5, rebalance_every=5,
                     top_k=10, gate='none', risk_adjusted=False)


class _CacheOnlyUpstox:
    """Upstream must never be called: the 6Y 1D frames live in the disk cache."""

    def fetch_historical_data_v3(self, **kwargs):
        raise AssertionError(f"unexpected cache miss: {kwargs}")


@pytest.fixture(scope="module")
def cached_client():
    return CachedUpstoxClient(_CacheOnlyUpstox())


@pytest.fixture(scope="module")
def dd_result(cached_client):
    return run_portfolio_backtest("dd_dip_band", SYMBOLS, days=DEFAULT_DAYS,
                                  params=BEST_DD_DIP, client=cached_client)


@pytest.fixture(scope="module")
def rot_result(cached_client):
    return run_portfolio_backtest("momentum12_rotation", SYMBOLS, days=DEFAULT_DAYS,
                                  params=BEST_ROTATION, client=cached_client)


def _close(rel: float, got: float, want: float):
    assert got == pytest.approx(want, rel=rel), f"got {got}, expected {want} (±{rel*100:.1f}%)"


def _stat(result, key):
    return result["stats"][key]


class TestValidatedAlpha6Y:
    """Reproduce the research 6Y numbers within 1.5% on cached Upstox candles."""

    def test_dd_dip_band_full_6y(self, dd_result):
        _close(0.015, _stat(dd_result, "total_pnl"), 19_238_955.12)
        _close(0.015, _stat(dd_result, "total_pnl_pct"), 384.779)
        _close(0.015, _stat(dd_result, "cagr"), 30.164)
        _close(0.015, _stat(dd_result, "max_drawdown_pct"), -11.175)
        _close(0.015, _stat(dd_result, "sharpe_ratio"), 2.0895)
        _close(0.015, _stat(dd_result, "calmar_ratio"), 2.6993)
        _close(0.015, _stat(dd_result, "total_costs"), 78_421.07)
        _close(0.015, _stat(dd_result, "avg_exposure"), 0.8023)

    def test_dd_dip_band_train_and_heldout(self, dd_result):
        splits = dd_result["stats"]["splits"]
        _close(0.015, splits["TRAIN_2021_2023"]["total_pnl"], 7_779_533.37)
        _close(0.015, splits["TRAIN_2021_2023"]["sharpe_ratio"], 2.5006)
        _close(0.015, splits["TEST_2024_2026"]["total_pnl"], 11_405_214.28)
        _close(0.015, splits["TEST_2024_2026"]["sharpe_ratio"], 1.6588)

    def test_momentum12_rotation_full_6y(self, rot_result):
        _close(0.015, _stat(rot_result, "total_pnl"), 17_911_133.95)
        _close(0.015, _stat(rot_result, "total_pnl_pct"), 358.2227)
        _close(0.015, _stat(rot_result, "cagr"), 29.4515)
        _close(0.015, _stat(rot_result, "sharpe_ratio"), 1.4684)
        _close(0.015, _stat(rot_result, "max_drawdown_pct"), -20.1548)
        _close(0.015, _stat(rot_result, "total_costs"), 218_541.23)

    def test_momentum12_rotation_train_and_heldout(self, rot_result):
        splits = rot_result["stats"]["splits"]
        _close(0.015, splits["TRAIN_2021_2023"]["total_pnl"], 8_088_056.28)
        _close(0.015, splits["TEST_2024_2026"]["total_pnl"], 9_770_534.84)
        assert _stat(rot_result, "rebalances") == 247

    def test_common_response_contract(self, dd_result, rot_result):
        expected = {"strategy", "config", "results", "totals", "stats",
                    "buy_hold", "equity_curve", "portfolio_trades", "per_symbol"}
        for res in (dd_result, rot_result):
            assert expected <= set(res)
            assert len(res["equity_curve"]) > 1400
            assert len(res["results"]) == len(SYMBOLS)
            assert set(res["per_symbol"]) == set(SYMBOLS)
            assert res["portfolio_trades"]
            assert all(t["costs"] >= 0 and t["turnover"] >= 0 for t in res["portfolio_trades"])


class TestBuyAndHoldBenchmark:
    def test_benchmark_matches_research(self, dd_result, rot_result):
        for res in (dd_result, rot_result):
            bh = res["buy_hold"]
            _close(0.015, bh["total_pnl"], 15_096_347.25)
            _close(0.015, bh["total_pnl_pct"], 301.927)
            _close(0.015, bh["max_drawdown_pct"], -16.122)
            _close(0.015, bh["total_costs"], 8_445.49)
            assert len(bh["equity_curve"]) == len(res["equity_curve"])
            assert _stat(res, "total_pnl") > bh["total_pnl"]
            splits = res["stats"]["splits"]
            bh_splits = bh["splits"]
            assert splits["TRAIN_2021_2023"]["total_pnl"] > bh_splits["TRAIN_2021_2023"]["total_pnl"]
            assert splits["TEST_2024_2026"]["total_pnl"] > bh_splits["TEST_2024_2026"]["total_pnl"]

    def test_attribution_sums_to_net_pnl(self, dd_result, rot_result):
        for res in (dd_result, rot_result):
            contributed = sum(v["contribution_pnl"] for v in res["per_symbol"].values())
            assert contributed == pytest.approx(_stat(res, "total_pnl"), abs=1.0)


class TestCostsAndCausality:
    def test_costs_are_deducted(self, cached_client):
        for strategy, params in (("dd_dip_band", BEST_DD_DIP),
                                 ("momentum12_rotation", BEST_ROTATION)):
            gross = run_portfolio_backtest(strategy, SYMBOLS, days=DEFAULT_DAYS,
                                           params={**params, "include_costs": False},
                                           client=cached_client)
            net = run_portfolio_backtest(strategy, SYMBOLS, days=DEFAULT_DAYS,
                                         params={**params, "include_costs": True},
                                         client=cached_client)
            assert _stat(net, "total_costs") > 0
            assert _stat(gross, "total_costs") == 0
            assert _stat(net, "total_pnl") < _stat(gross, "total_pnl")
            assert _stat(gross, "total_pnl") > _stat(net, "total_pnl")
            assert (_stat(gross, "total_pnl") - _stat(net, "total_pnl")) >= 0.5 * _stat(net, "total_costs")
            assert all(t["costs"] == 0 for t in net["portfolio_trades"] if t["turnover"] == 0)
            assert any(t["costs"] > 0 and t["turnover"] > 0 for t in net["portfolio_trades"])

    @pytest.mark.parametrize("strategy,params", [
        ("dd_dip_band", BEST_DD_DIP),
        ("momentum12_rotation", BEST_ROTATION),
    ])
    def test_future_corruption_probe(self, cached_client, strategy, params):
        base = run_portfolio_backtest(strategy, SYMBOLS, days=DEFAULT_DAYS,
                                      params=params, client=cached_client)
        cut_date = "2024-01-02"
        cut = next(i for i, row in enumerate(base["equity_curve"]) if row["date"] >= cut_date)
        frames = load_daily_frames(SYMBOLS, DEFAULT_DAYS, client=cached_client)
        index = sorted(set().union(*(set(df.index) for df in frames.values())))
        cut_ts = index[cut]
        rng = np.random.default_rng(873)
        corrupted = {}
        for sym, df in frames.items():
            d2 = df.copy()
            mask = d2.index > cut_ts
            shock = 1.37 + rng.uniform(-0.05, 0.05, size=(int(mask.sum()), 4))
            d2.loc[mask, ["open", "high", "low", "close"]] *= shock
            corrupted[sym] = d2
        altered = run_portfolio_backtest(strategy, SYMBOLS, days=DEFAULT_DAYS,
                                         params=params, client=cached_client,
                                         frames=corrupted)
        for i in range(cut + 1):
            assert base["equity_curve"][i]["equity"] == pytest.approx(
                altered["equity_curve"][i]["equity"], abs=1e-6)
        assert abs(base["stats"]["total_pnl"] - altered["stats"]["total_pnl"]) > 100_000


class TestApiRoute:
    def test_portfolio_run_endpoint(self, cached_client, monkeypatch):
        from fastapi.testclient import TestClient
        import api_server_fastapi

        monkeypatch.setattr("backtest.portfolio._client_or_raise", lambda _c: cached_client)
        with TestClient(api_server_fastapi.app) as client:
            # Analytics token check is the only credential gate; candles come from cache.
            resp = client.post("/api/auth/login",
                               json={"email": "qa@test.com", "password": "".join(["qa", "123"])})
            assert resp.status_code == 200, resp.text
            token = resp.json()["access_token"]
            r = client.post(
                "/api/backtest/portfolio/run",
                json={"strategy": "dd_dip_band", "symbols": SYMBOLS,
                      "days": DEFAULT_DAYS, "params": BEST_DD_DIP},
                headers={"Authorization": f"Bearer {token}"},
            )
            assert r.status_code == 200, r.text[:500]
            body = r.json()
            assert body["strategy"] == "dd_dip_band"
            assert {"results", "totals", "stats", "buy_hold", "equity_curve",
                    "portfolio_trades", "per_symbol", "config"} <= set(body)
            _close(0.015, body["stats"]["total_pnl"], 19_238_955.12)
            bad = client.post(
                "/api/backtest/portfolio/run",
                json={"strategy": "does_not_exist", "symbols": SYMBOLS},
                headers={"Authorization": f"Bearer {token}"},
            )
            assert bad.status_code == 400
