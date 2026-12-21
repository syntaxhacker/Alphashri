"""Monte Carlo analysis for backtest trade P&L.

Pure, dependency-light analysis: no I/O, no global RNG, no database. The
input is the per-trade net P&L (currency) of an already-completed backtest;
the output is a JSON-safe summary the UI can chart directly.

Semantics
---------
* Equity starts at ``initial_equity`` and compounds through the P&L path:
  ``equity_t = initial_equity + cumsum(pnl)[t]``. Trade P&L is in currency,
  so the equity base (and therefore drawdown / ruin) reacts to every trade.
* ``bootstrap`` draws ``horizon or len(trade_pnl)`` trades per simulation
  **with** replacement from ``trade_pnl``.
* ``permutation`` shuffles the original sequence **without** replacement.
  Because a permutation keeps every trade exactly once, a horizon longer
  than ``len(trade_pnl)`` has no clean meaning: ``horizon`` must be ``None``
  or exactly ``len(trade_pnl)``. Each simulation therefore has the same
  final P&L (the input total) but a different path/drawdown.
* Risk of ruin is evaluated on post-trade equity only: a simulation is
  ruined if equity ever falls ``<= ruin_threshold * initial_equity``.
  ``ruin_threshold`` is a fraction of initial equity in ``[0, 1]``.
* Max drawdown starts from the initial equity peak. Absolute is currency,
  percentage is ``abs / peak * 100`` (the peak is always > 0 because
  ``initial_equity > 0``).
* A losing streak is a run of consecutive trades with strictly negative
  P&L; a zero or winning trade breaks the run.
* All randomness comes from ``numpy.random.default_rng(seed)``, so a fixed
  seed reproduces the output exactly.

Return layout
-------------
Scalar metadata: ``method, n_sims, seed, horizon, initial_equity,
ruin_threshold`` (``horizon`` is the effective trade count).

``percentiles`` holds ``final_pnl``, ``max_drawdown_pct`` and
``max_drawdown_abs``, each a dict with ``p5/p25/p50/p75/p95``.

Distribution scalars: ``prob_profit`` (final P&L > 0), ``risk_of_ruin``,
``expectancy_mean``, ``expectancy_p5``, ``expectancy_p95`` (per-sim mean
trade P&L), ``longest_loss_streak_median``, ``longest_loss_streak_p95``,
``worst_final_pnl``, ``best_final_pnl`` and a 20-bin ``histogram`` of final
P&L (``{"bins": [21 edges], "counts": [20 counts]}``).
"""

from __future__ import annotations

import math

from typing import Any

import numpy as np

__all__ = ["simulate_monte_carlo"]

_METHODS = ("bootstrap", "permutation")
_PERCENTILES = (5, 25, 50, 75, 95)
_MAX_NSIMS = 100_000
_HISTOGRAM_BINS = 20
# Cap the (sims x horizon) working matrix so 100k sims over a long horizon
# stay memory-safe; chunking does not change the RNG stream or results.
_CHUNK_ELEMENTS = 2_000_000


def _coerce_pnl(trade_pnl: Any) -> np.ndarray:
    """Validate and convert per-trade P&L to a 1-D float array."""
    if trade_pnl is None or isinstance(trade_pnl, (str, bytes)):
        raise ValueError("trade_pnl must be a non-empty sequence of finite numbers")
    try:
        raw = list(trade_pnl)
    except TypeError as exc:
        raise ValueError(
            "trade_pnl must be a non-empty sequence of finite numbers"
        ) from exc
    if not raw:
        raise ValueError("trade_pnl must not be empty")

    values = []
    for item in raw:
        if isinstance(item, (bool, np.bool_)):
            raise ValueError("trade_pnl must not contain booleans")
        if isinstance(item, (str, bytes)):
            raise ValueError("trade_pnl must contain numbers, not strings")
        try:
            value = float(item)
        except (TypeError, ValueError) as exc:
            raise ValueError(
                f"trade_pnl contains a non-numeric value: {item!r}"
            ) from exc
        if not math.isfinite(value):
            raise ValueError(f"trade_pnl contains a non-finite value: {item!r}")
        values.append(value)
    return np.asarray(values, dtype=float)


def _as_int(name: str, value: Any) -> int:
    if isinstance(value, (bool, np.bool_)) or not isinstance(value, (int, np.integer)):
        raise ValueError(f"{name} must be an integer")
    return int(value)


def _as_finite_float(name: str, value: Any) -> float:
    if isinstance(value, (bool, np.bool_)) or isinstance(value, (str, bytes)):
        raise ValueError(f"{name} must be a finite number")
    try:
        out = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} must be a finite number") from exc
    if not math.isfinite(out):
        raise ValueError(f"{name} must be finite")
    return out


def _percentiles(values: np.ndarray) -> dict:
    return {
        f"p{q}": float(np.percentile(values, q))
        for q in _PERCENTILES
    }


def _longest_losing_streak(pnl: np.ndarray) -> np.ndarray:
    """Longest run of strictly negative trades per row, fully vectorised."""
    n_sims, horizon = pnl.shape
    losing = pnl < 0
    padded = np.zeros((n_sims, horizon + 2), dtype=np.int8)
    padded[:, 1:-1] = losing
    changes = np.diff(padded, axis=1)
    starts = np.argwhere(changes == 1)
    ends = np.argwhere(changes == -1)
    out = np.zeros(n_sims, dtype=np.int64)
    if starts.size:
        np.maximum.at(out, starts[:, 0], ends[:, 1] - starts[:, 1])
    return out


def _path_metrics(
    pnl: np.ndarray, initial_equity: float, ruin_threshold: float
) -> dict:
    """Per-simulation metrics for a ``(n_sims, horizon)`` P&L matrix."""
    pnl = np.asarray(pnl, dtype=float)
    if pnl.ndim == 1:
        pnl = pnl[None, :]
    n_sims, horizon = pnl.shape

    equity = initial_equity + np.cumsum(pnl, axis=1)
    path = np.concatenate(
        [np.full((n_sims, 1), initial_equity, dtype=float), equity], axis=1
    )
    peaks = np.maximum.accumulate(path, axis=1)
    drawdown_abs = peaks - path
    max_drawdown_abs = np.max(drawdown_abs, axis=1)
    max_drawdown_pct = np.max(drawdown_abs / peaks * 100.0, axis=1)
    ruined = np.any(equity <= ruin_threshold * initial_equity, axis=1)
    final_pnl = equity[:, -1] - initial_equity

    return {
        "final_pnl": final_pnl,
        "max_drawdown_abs": max_drawdown_abs,
        "max_drawdown_pct": max_drawdown_pct,
        "ruined": ruined,
        "expectancy": final_pnl / horizon,
        "longest_loss_streak": _longest_losing_streak(pnl),
    }


def simulate_monte_carlo(
    trade_pnl,
    *,
    n_sims: int = 1000,
    method: str = "bootstrap",
    seed: int = 42,
    initial_equity: float = 100_000.0,
    ruin_threshold: float = 0.5,
    horizon: int | None = None,
) -> dict:
    """Run a Monte Carlo simulation over per-trade net P&L.

    ``trade_pnl`` is a non-empty sequence of finite per-trade P&L values in
    currency (booleans, strings and NaN/inf are rejected). See the module
    docstring for the simulation and return semantics.
    """
    pnl = _coerce_pnl(trade_pnl)
    n_trades = int(pnl.size)

    n_sims = _as_int("n_sims", n_sims)
    if not 1 <= n_sims <= _MAX_NSIMS:
        raise ValueError(f"n_sims must be between 1 and {_MAX_NSIMS}")

    if not isinstance(method, str) or method not in _METHODS:
        raise ValueError(f"method must be one of {_METHODS}")

    seed = _as_int("seed", seed)
    if seed < 0:
        raise ValueError("seed must be non-negative")

    initial_equity = _as_finite_float("initial_equity", initial_equity)
    if initial_equity <= 0:
        raise ValueError("initial_equity must be positive")

    ruin_threshold = _as_finite_float("ruin_threshold", ruin_threshold)
    if not 0 <= ruin_threshold <= 1:
        raise ValueError("ruin_threshold must be a fraction between 0 and 1")

    if horizon is not None:
        horizon = _as_int("horizon", horizon)
        if horizon < 1:
            raise ValueError("horizon must be a positive integer or None")

    if method == "permutation":
        if horizon is not None and horizon != n_trades:
            raise ValueError(
                "permutation horizon must be None or equal to len(trade_pnl)"
            )
        effective_horizon = n_trades
    else:
        effective_horizon = n_trades if horizon is None else horizon

    rng = np.random.default_rng(seed)
    chunk = max(1, min(n_sims, _CHUNK_ELEMENTS // effective_horizon))
    collected: dict[str, list[np.ndarray]] = {
        key: []
        for key in (
            "final_pnl",
            "max_drawdown_abs",
            "max_drawdown_pct",
            "ruined",
            "expectancy",
            "longest_loss_streak",
        )
    }

    done = 0
    while done < n_sims:
        size = min(chunk, n_sims - done)
        if method == "bootstrap":
            indices = rng.integers(0, n_trades, size=(size, effective_horizon))
            sample = pnl[indices]
        else:
            sample = rng.permuted(np.tile(pnl, (size, 1)), axis=1)
        metrics = _path_metrics(sample, initial_equity, ruin_threshold)
        for key in collected:
            collected[key].append(metrics[key])
        done += size

    final_pnl = np.concatenate(collected["final_pnl"])
    drawdown_abs = np.concatenate(collected["max_drawdown_abs"])
    drawdown_pct = np.concatenate(collected["max_drawdown_pct"])
    ruined = np.concatenate(collected["ruined"])
    expectancy = np.concatenate(collected["expectancy"])
    streak = np.concatenate(collected["longest_loss_streak"])

    counts, edges = np.histogram(final_pnl, bins=_HISTOGRAM_BINS)

    return {
        "method": method,
        "n_sims": n_sims,
        "seed": seed,
        "horizon": effective_horizon,
        "initial_equity": float(initial_equity),
        "ruin_threshold": float(ruin_threshold),
        "percentiles": {
            "final_pnl": _percentiles(final_pnl),
            "max_drawdown_pct": _percentiles(drawdown_pct),
            "max_drawdown_abs": _percentiles(drawdown_abs),
        },
        "prob_profit": float(np.mean(final_pnl > 0)),
        "risk_of_ruin": float(np.mean(ruined)),
        "expectancy_mean": float(np.mean(expectancy)),
        "expectancy_p5": float(np.percentile(expectancy, 5)),
        "expectancy_p95": float(np.percentile(expectancy, 95)),
        "longest_loss_streak_median": float(np.percentile(streak, 50)),
        "longest_loss_streak_p95": float(np.percentile(streak, 95)),
        "worst_final_pnl": float(np.min(final_pnl)),
        "best_final_pnl": float(np.max(final_pnl)),
        "histogram": {
            "bins": [float(edge) for edge in edges],
            "counts": [int(count) for count in counts],
        },
    }
