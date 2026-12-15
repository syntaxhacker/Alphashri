"""CPU benchmark for the chart-pattern detector gate (P1).

Times :func:`chart_patterns.engine.detect_patterns` on synthetic frames only
(no network, no token, no DB) and compares the per-detect cost against the
P1 budgets:

* **P1, no 1m detection**: ~149k detects/day over 4 workers at 50%
  utilisation leaves ~300 ms per detect.
* **P1 with provisional 1m detection**: ~292k detects/day leaves
  ~170 ms per detect.

Each timeframe is benchmarked on the same seeded random-walk OHLCV values
(300 bars by default) under a tz-aware UTC index at that timeframe's
spacing, plus a crafted double-bottom frame (two V bottoms) so a
pattern-rich path is timed as well as the random-walk path. Intraday
indexes are anchored at 09:15 IST and converted to UTC, matching the
``chart_patterns`` candle convention (tz-aware UTC ``DatetimeIndex``);
the 1D index is business days from IST midnight, i.e. stamped 18:30 UTC
on the previous calendar day.

Usage:
    .venv/bin/python scripts/benchmark_detectors.py
    .venv/bin/python scripts/benchmark_detectors.py --reps 10 --bars 300
"""

from __future__ import annotations

import argparse
import os
import platform
import statistics
import sys
import time

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from chart_patterns.engine import detect_patterns  # noqa: E402

TIMEFRAMES = ["5m", "15m", "1h", "1D"]
TF_FREQ = {"5m": "5min", "15m": "15min", "1h": "60min"}
SYMBOL = "BENCH"

# P1 gate budgets (ms per detect) and the daily detect volumes behind them.
P1_BUDGET_MS = 300.0          # no 1m detection, ~149k events/day
P1_EVENTS_PER_DAY = 149_000
P1_WITH_1M_BUDGET_MS = 170.0  # with provisional 1m, ~292k events/day
P1_WITH_1M_EVENTS_PER_DAY = 292_000
WORKERS = 4
TARGET_UTILISATION = 0.50

IST = "Asia/Kolkata"
INTRADAY_ANCHOR_IST = "2024-01-02 09:15:00"  # a Tuesday session open
DAILY_ANCHOR_IST = "2024-01-02 00:00:00"     # IST midnight -> 18:30 UTC prev day


def _index_for(tf: str, bars: int) -> pd.DatetimeIndex:
    """Tz-aware UTC index of ``bars`` bars at ``tf`` spacing."""
    if tf == "1D":
        start = pd.Timestamp(DAILY_ANCHOR_IST, tz=IST)
        return pd.date_range(start=start, periods=bars, freq="B").tz_convert("UTC")
    start = pd.Timestamp(INTRADAY_ANCHOR_IST, tz=IST).tz_convert("UTC")
    return pd.date_range(start=start, periods=bars, freq=TF_FREQ[tf])


def _frame(values: dict[str, np.ndarray], index: pd.DatetimeIndex) -> pd.DataFrame:
    return pd.DataFrame(
        {k: np.asarray(v, dtype=float) for k, v in values.items()}, index=index
    )


def _random_walk_values(bars: int, seed: int) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
    steps = rng.normal(0.0, 0.012, size=bars)
    close = 100.0 * np.exp(np.cumsum(steps))
    open_ = np.concatenate(([100.0], close[:-1]))
    high = np.maximum(open_, close) * (1.0 + rng.uniform(0.0, 0.008, size=bars))
    low = np.minimum(open_, close) * (1.0 - rng.uniform(0.0, 0.008, size=bars))
    volume = rng.integers(1_000, 100_000, size=bars).astype(float)
    return {"open": open_, "high": high, "low": low, "close": close, "volume": volume}


def _double_bottom_values(bars: int, seed: int) -> dict[str, np.ndarray]:
    """Crafted close path: two V bottoms (double bottom) then a recovery."""
    rng = np.random.default_rng(seed)
    anchors = [(0.00, 100.0), (0.18, 90.0), (0.35, 98.0), (0.52, 90.5),
               (0.70, 102.0), (1.00, 105.0)]
    xs = np.array([a[0] for a in anchors]) * (bars - 1)
    ys = np.array([a[1] for a in anchors])
    close = np.interp(np.arange(bars), xs, ys)
    close = close + rng.normal(0.0, 0.15, size=bars)
    close = np.maximum(close, 1.0)
    open_ = np.concatenate(([close[0]], close[:-1]))
    high = np.maximum(open_, close) * (1.0 + rng.uniform(0.0, 0.004, size=bars))
    low = np.minimum(open_, close) * (1.0 - rng.uniform(0.0, 0.004, size=bars))
    volume = rng.integers(10_000, 100_000, size=bars).astype(float)
    return {"open": open_, "high": high, "low": low, "close": close, "volume": volume}


def _benchmark(frame: pd.DataFrame, tf: str, reps: int) -> dict:
    """Warm up once (untimed), then time ``reps`` detects on the same frame."""
    warm_hits = len(detect_patterns(frame, tf, SYMBOL) or [])
    samples_ms: list[float] = []
    hits = warm_hits
    for _ in range(reps):
        t0 = time.perf_counter()
        out = detect_patterns(frame, tf, SYMBOL)
        samples_ms.append((time.perf_counter() - t0) * 1000.0)
        hits = len(out or [])
    return {
        "median_ms": statistics.median(samples_ms),
        "mean_ms": statistics.mean(samples_ms),
        "min_ms": min(samples_ms),
        "hits": hits,
        "samples_ms": samples_ms,
    }


def _verdict(median_ms: float, budget_ms: float) -> str:
    return "PASS" if median_ms <= budget_ms else "FAIL"


def _headroom(median_ms: float, budget_ms: float) -> str:
    if median_ms <= 0:
        return "n/a"
    return f"{budget_ms / median_ms:.1f}x ({median_ms / budget_ms:.1%} of budget)"


def _report_section(title: str, results: dict[str, dict]) -> float:
    """Print one result table; return the worst (max) median across TFs."""
    print(f"\n--- {title} ---")
    print(f"{'tf':<6}{'median':>10}{'mean':>10}{'min':>10}{'hits':>7}  "
          f"vs {P1_WITH_1M_BUDGET_MS:.0f}ms (with 1m)   vs {P1_BUDGET_MS:.0f}ms (P1)")
    worst = 0.0
    for tf in TIMEFRAMES:
        r = results[tf]
        worst = max(worst, r["median_ms"])
        print(f"{tf:<6}{r['median_ms']:>8.2f}ms{r['mean_ms']:>8.2f}ms{r['min_ms']:>8.2f}ms"
              f"{r['hits']:>7d}  "
              f"{_verdict(r['median_ms'], P1_WITH_1M_BUDGET_MS)} "
              f"[{_headroom(r['median_ms'], P1_WITH_1M_BUDGET_MS)}]   "
              f"{_verdict(r['median_ms'], P1_BUDGET_MS)} "
              f"[{_headroom(r['median_ms'], P1_BUDGET_MS)}]")
    return worst


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="Benchmark chart-pattern detection vs the P1 CPU gate (synthetic, offline)"
    )
    parser.add_argument("--reps", type=int, default=5,
                        help="timed repetitions per timeframe/frame (default 5)")
    parser.add_argument("--bars", type=int, default=300,
                        help="bars per synthetic frame (default 300)")
    parser.add_argument("--seed", type=int, default=42,
                        help="synthetic RNG seed (default 42)")
    args = parser.parse_args(argv)
    if args.reps < 1:
        parser.error("--reps must be >= 1")
    if args.bars < 60:
        parser.error("--bars must be >= 60 (the minimum detector window for these timeframes)")

    print("=== Detector CPU benchmark (P1 gate, synthetic frames, no network/DB) ===")
    print(f"machine: cpu_count={os.cpu_count()} arch={platform.machine()} "
          f"python={platform.python_version()} pandas={pd.__version__} numpy={np.__version__}")
    print(f"platform: {platform.platform()}")
    print(f"config: bars={args.bars} reps={args.reps} seed={args.seed} warmup=1 per frame/tf")
    print(f"gate budgets: P1 no-1m {P1_BUDGET_MS:.0f}ms/detect "
          f"(~{P1_EVENTS_PER_DAY:,}/day, {WORKERS} workers, {TARGET_UTILISATION:.0%} util); "
          f"P1 with 1m {P1_WITH_1M_BUDGET_MS:.0f}ms/detect "
          f"(~{P1_WITH_1M_EVENTS_PER_DAY:,}/day)")

    random_values = _random_walk_values(args.bars, args.seed)
    random_results = {
        tf: _benchmark(_frame(random_values, _index_for(tf, args.bars)), tf, args.reps)
        for tf in TIMEFRAMES
    }
    worst_random = _report_section("random walk (primary)", random_results)

    crafted_values = _double_bottom_values(args.bars, args.seed + 999)
    crafted_results = {
        tf: _benchmark(_frame(crafted_values, _index_for(tf, args.bars)), tf, args.reps)
        for tf in TIMEFRAMES
    }
    worst_crafted = _report_section("crafted double bottom (two V bottoms)", crafted_results)

    worst = max(worst_random, worst_crafted)
    print("\n=== Verdict (worst timeframe median, random + crafted) ===")
    for label, budget, events in (
        ("P1 no-1m", P1_BUDGET_MS, P1_EVENTS_PER_DAY),
        ("P1 with-1m", P1_WITH_1M_BUDGET_MS, P1_WITH_1M_EVENTS_PER_DAY),
    ):
        print(f"{label}: worst median {worst:.2f}ms vs {budget:.0f}ms budget "
              f"(~{events:,}/day) -> {_verdict(worst, budget)} "
              f"headroom {_headroom(worst, budget)}; "
              f"random-walk worst {worst_random:.2f}ms")
    print("note: verdicts use the median; repeated reps reuse the same frame object, "
          "so this excludes per-symbol fetch/normalise-from-scratch costs outside detect_patterns.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
