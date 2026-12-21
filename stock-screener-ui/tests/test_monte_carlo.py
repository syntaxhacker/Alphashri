"""Unit tests for backtest/monte_carlo.py.

Covers validation, determinism, bootstrap/permutation semantics, ruin and
profit probabilities, percentile ordering, histogram integrity and exact
path metrics (drawdown / losing streak) on known small cases.
"""

import json
import math

import numpy as np
import pytest

from backtest.monte_carlo import _path_metrics, simulate_monte_carlo

pytestmark = pytest.mark.unit

PNL = [120.0, -45.0, 80.0, -210.0, 35.0, 60.0, -15.0]


def test_metadata_and_defaults():
    out = simulate_monte_carlo(PNL, n_sims=10, seed=1)
    assert out["method"] == "bootstrap"
    assert out["n_sims"] == 10
    assert out["seed"] == 1
    assert out["horizon"] == len(PNL)
    assert out["initial_equity"] == 100_000.0
    assert out["ruin_threshold"] == 0.5


def test_output_is_json_safe_and_histogram_complete():
    out = simulate_monte_carlo(PNL, n_sims=37, seed=2)
    json.dumps(out, allow_nan=False)

    histogram = out["histogram"]
    assert len(histogram["bins"]) == 21
    assert len(histogram["counts"]) == 20
    assert sum(histogram["counts"]) == 37


def test_same_seed_is_identical():
    first = simulate_monte_carlo(PNL, n_sims=50, seed=7)
    second = simulate_monte_carlo(PNL, n_sims=50, seed=7)
    assert first == second


def test_different_seed_changes_draws():
    first = simulate_monte_carlo(PNL, n_sims=30, seed=1)
    second = simulate_monte_carlo(PNL, n_sims=30, seed=2)
    # The seed field itself differs; compare the simulated distributions.
    assert first["percentiles"] != second["percentiles"]
    assert first["histogram"]["counts"] != second["histogram"]["counts"]


def test_permutation_preserves_total_pnl_per_sim():
    total = sum(PNL)
    out = simulate_monte_carlo(PNL, method="permutation", n_sims=100, seed=3)

    assert out["worst_final_pnl"] == pytest.approx(total)
    assert out["best_final_pnl"] == pytest.approx(total)
    for value in out["percentiles"]["final_pnl"].values():
        assert value == pytest.approx(total)
    assert out["expectancy_mean"] == pytest.approx(total / len(PNL))
    assert out["prob_profit"] == (1.0 if total > 0 else 0.0)


def test_permutation_horizon_none_or_length_only():
    same = simulate_monte_carlo(
        PNL, method="permutation", n_sims=20, seed=4, horizon=len(PNL)
    )
    implicit = simulate_monte_carlo(
        PNL, method="permutation", n_sims=20, seed=4, horizon=None
    )
    assert same == implicit

    with pytest.raises(ValueError):
        simulate_monte_carlo(
            PNL, method="permutation", n_sims=20, horizon=len(PNL) + 1
        )


def test_bootstrap_horizon_can_exceed_input():
    out = simulate_monte_carlo(PNL, n_sims=20, seed=5, horizon=25)
    assert out["horizon"] == 25


def test_all_winning_has_no_ruin_and_certain_profit():
    out = simulate_monte_carlo([10.0, 20.0, 30.0], n_sims=100, seed=0)

    assert out["risk_of_ruin"] == 0.0
    assert out["prob_profit"] == 1.0
    assert out["percentiles"]["max_drawdown_pct"]["p95"] == 0.0
    assert out["percentiles"]["max_drawdown_abs"]["p95"] == 0.0
    assert out["longest_loss_streak_median"] == 0.0
    assert out["longest_loss_streak_p95"] == 0.0


def test_all_losing_hits_ruin():
    # 100k start, 50% ruin line: after two -30k trades equity is 40k.
    out = simulate_monte_carlo([-30_000.0] * 3, n_sims=50, seed=0)

    assert out["risk_of_ruin"] == 1.0
    assert out["prob_profit"] == 0.0
    assert out["longest_loss_streak_median"] == 3.0
    assert out["longest_loss_streak_p95"] == 3.0


def test_single_trade_is_degenerate_but_valid():
    out = simulate_monte_carlo([-25.0], n_sims=5, seed=0)

    assert out["horizon"] == 1
    assert out["worst_final_pnl"] == out["best_final_pnl"] == -25.0
    # With one sample every percentile is that sample.
    assert set(out["percentiles"]["final_pnl"].values()) == {-25.0}
    assert out["longest_loss_streak_median"] == 1.0


def test_all_zero_pnl_is_degenerate_but_valid():
    out = simulate_monte_carlo([0.0, 0.0, 0.0], n_sims=10, seed=0)

    assert out["prob_profit"] == 0.0
    assert out["risk_of_ruin"] == 0.0
    assert out["worst_final_pnl"] == out["best_final_pnl"] == 0.0
    assert out["expectancy_mean"] == 0.0
    assert out["percentiles"]["max_drawdown_abs"]["p95"] == 0.0
    assert out["percentiles"]["max_drawdown_pct"]["p95"] == 0.0
    assert out["longest_loss_streak_p95"] == 0.0
    assert sum(out["histogram"]["counts"]) == 10


def test_n_sims_one_is_degenerate_but_valid():
    out = simulate_monte_carlo(PNL, n_sims=1, seed=0)

    assert out["n_sims"] == 1
    assert sum(out["histogram"]["counts"]) == 1
    for name in ("final_pnl", "max_drawdown_pct", "max_drawdown_abs"):
        assert len(set(out["percentiles"][name].values())) == 1


@pytest.mark.parametrize("method", ["bootstrap", "permutation"])
def test_chunk_boundaries_do_not_change_results(monkeypatch, method):
    import backtest.monte_carlo as mc

    kwargs = dict(n_sims=17, method=method, seed=11)
    monkeypatch.setattr(mc, "_CHUNK_ELEMENTS", 10**9)
    single = simulate_monte_carlo(PNL, **kwargs)

    # horizon 7 and 7 elements -> chunk size 1: every simulation is its own
    # chunk, so any per-chunk RNG or accumulator drift shows up here.
    monkeypatch.setattr(mc, "_CHUNK_ELEMENTS", 7)
    chunked = simulate_monte_carlo(PNL, **kwargs)

    assert chunked == single


@pytest.mark.parametrize("threshold", [0.0, 0.5, 1.0])
def test_ruin_threshold_accepts_unit_interval(threshold):
    out = simulate_monte_carlo(PNL, n_sims=5, ruin_threshold=threshold)
    assert out["ruin_threshold"] == threshold


@pytest.mark.parametrize("bad", [1.5, 2.0])
def test_rejects_ruin_threshold_above_one(bad):
    with pytest.raises(ValueError, match="between 0 and 1"):
        simulate_monte_carlo(PNL, n_sims=10, ruin_threshold=bad)


def test_ruin_threshold_boundary_is_inclusive():
    # Equity 500 == 0.5 * 1000 counts as ruin; 501 does not.
    at_line = simulate_monte_carlo([-500.0], n_sims=5, initial_equity=1000.0)
    above = simulate_monte_carlo([-499.0], n_sims=5, initial_equity=1000.0)
    assert at_line["risk_of_ruin"] == 1.0
    assert above["risk_of_ruin"] == 0.0


def test_percentiles_are_ordered():
    pnl = np.linspace(-250.0, 350.0, 40)
    out = simulate_monte_carlo(pnl, n_sims=200, seed=6)

    for name in ("final_pnl", "max_drawdown_pct", "max_drawdown_abs"):
        values = out["percentiles"][name]
        ordered = [values[f"p{q}"] for q in (5, 25, 50, 75, 95)]
        assert ordered == sorted(ordered)


def test_expectancy_and_extremes_are_consistent():
    out = simulate_monte_carlo(PNL, n_sims=100, seed=8)
    final = out["percentiles"]["final_pnl"]

    assert out["worst_final_pnl"] <= final["p5"] <= final["p50"] <= final["p95"]
    assert final["p95"] <= out["best_final_pnl"]
    assert out["expectancy_p5"] <= out["expectancy_mean"] <= out["expectancy_p95"]


@pytest.mark.parametrize(
    "bad",
    [
        [],
        [1.0, float("nan")],
        [1.0, float("inf")],
        [1.0, float("-inf")],
        [True, 1.0],
        [1.0, False],
        ["10"],
        ["x"],
        [None],
        [1.0 + 2.0j],
    ],
)
def test_rejects_bad_trade_pnl(bad):
    with pytest.raises(ValueError):
        simulate_monte_carlo(bad, n_sims=10)


@pytest.mark.parametrize("bad", [None, 42, "abc"])
def test_rejects_non_sequence_trade_pnl(bad):
    with pytest.raises(ValueError):
        simulate_monte_carlo(bad, n_sims=10)


@pytest.mark.parametrize("bad", [0, -1, 100_001, True, 1.5, "10"])
def test_rejects_bad_n_sims(bad):
    with pytest.raises(ValueError):
        simulate_monte_carlo(PNL, n_sims=bad)


@pytest.mark.parametrize("bad", ["jackknife", "", None, 3])
def test_rejects_bad_method(bad):
    with pytest.raises(ValueError):
        simulate_monte_carlo(PNL, n_sims=10, method=bad)


@pytest.mark.parametrize("bad", [0, -1, True, 1.5, "3"])
def test_rejects_bad_horizon(bad):
    with pytest.raises(ValueError):
        simulate_monte_carlo(PNL, n_sims=10, horizon=bad)


@pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), True])
def test_rejects_bad_initial_equity(bad):
    with pytest.raises(ValueError):
        simulate_monte_carlo(PNL, n_sims=10, initial_equity=bad)


@pytest.mark.parametrize("bad", [-0.1, float("nan"), float("inf"), True])
def test_rejects_bad_ruin_threshold(bad):
    with pytest.raises(ValueError):
        simulate_monte_carlo(PNL, n_sims=10, ruin_threshold=bad)


@pytest.mark.parametrize("bad", [-1, True, 1.5])
def test_rejects_bad_seed(bad):
    with pytest.raises(ValueError):
        simulate_monte_carlo(PNL, n_sims=10, seed=bad)


def test_path_metrics_known_drawdown_and_streak():
    pnl = np.array([[100.0, -200.0, -50.0, 300.0, -100.0, -100.0]])
    metrics = _path_metrics(pnl, initial_equity=1000.0, ruin_threshold=0.5)

    assert metrics["final_pnl"][0] == pytest.approx(-50.0)
    # Equity path: 1100, 900, 850, 1150, 1050, 950; peak before trough 1100.
    assert metrics["max_drawdown_abs"][0] == pytest.approx(250.0)
    assert metrics["max_drawdown_pct"][0] == pytest.approx(250.0 / 1100.0 * 100.0)
    assert metrics["longest_loss_streak"][0] == 2
    assert metrics["expectancy"][0] == pytest.approx(-50.0 / 6.0)
    assert bool(metrics["ruined"][0]) is False


def test_path_metrics_known_ruin_case():
    pnl = np.array([[100.0, -900.0]])
    metrics = _path_metrics(pnl, initial_equity=1000.0, ruin_threshold=0.5)

    # Equity path: 1100, 200 -> below the 500 ruin line.
    assert metrics["max_drawdown_abs"][0] == pytest.approx(900.0)
    assert metrics["max_drawdown_pct"][0] == pytest.approx(900.0 / 1100.0 * 100.0)
    assert metrics["longest_loss_streak"][0] == 1
    assert bool(metrics["ruined"][0]) is True


def test_path_metrics_streak_rules():
    pnl = np.array(
        [
            [-1.0, -1.0, 2.0, -1.0, -1.0, -1.0],
            [-1.0, -1.0, 0.0, -1.0, -1.0, -1.0],
        ]
    )
    metrics = _path_metrics(pnl, initial_equity=1000.0, ruin_threshold=0.5)
    # A win breaks the first run; a zero also breaks a run.
    assert metrics["longest_loss_streak"].tolist() == [3, 3]

    zero_break = _path_metrics(
        np.array([[-1.0, -1.0, 0.0, -1.0]]),
        initial_equity=1000.0,
        ruin_threshold=0.5,
    )
    assert zero_break["longest_loss_streak"][0] == 2


def test_accepts_numpy_array_input():
    out = simulate_monte_carlo(np.array(PNL, dtype=np.float64), n_sims=10, seed=9)
    assert out["n_sims"] == 10
    assert math.isfinite(out["expectancy_mean"])
