#!/usr/bin/env python3
"""Deterministic CPU benchmark for the candle backtest engine (no network, no DB).

Run from ``stock-screener-ui`` with the project venv::

    PYTHONPATH=. python scripts/perf/bench_candle_backtest.py bench
    PYTHONPATH=. python scripts/perf/bench_candle_backtest.py capture --out golden.json
    PYTHONPATH=. python scripts/perf/bench_candle_backtest.py compare --golden golden.json

Two workloads, selected with ``--workload``:

* ``intraday`` (default): ``--symbols`` seeded symbols (default 120), each a
  two-year (504 business-day) 5-minute session frame (75 bars/day, 09:15-15:25
  IST), run through three registered candle adapters - ORB, SR Breakout and EMA
  Cross - with their default/typical parameters.
* ``daily``: seeded symbols (default 120) of three years (756 business days) of
  daily bars stamped IST midnight, run through the daily swing adapters - 52W
  Chaser and 52W Target. ORB/SR/EMA are intraday-only by design: on daily bars
  they return [] explicitly (``is_daily_bar_frame`` guard), so they are not
  part of this workload.

Frames are generated from a fixed seed, so the exact same bars (and therefore
trades) reproduce on every host; nothing reads the real database, the network
or the wall clock.

Each mode runs ``--warmups`` times first, then ``--reps`` measured runs timed
with ``time.process_time`` (CPU only, immune to other processes on the host);
the report carries min/median/max seconds plus a deterministic trade signature
(count + sha256 over canonical trade JSON) per strategy so a logic change is
visible next to the timing. ``capture`` writes the full trade lists (exact
floats) to a golden file; ``compare`` re-runs the workload and diffs it
field-for-field, failing on the first mismatching strategy/symbol/trade.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import platform
import statistics
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve()
UI_ROOT = HERE.parent.parent.parent
if str(UI_ROOT) not in sys.path:
    sys.path.insert(0, str(UI_ROOT))

from backtest.adapters.ema_cross import EmaCrossCandleAdapter  # noqa: E402
from backtest.adapters.orb import OrbCandleAdapter  # noqa: E402
from backtest.adapters.sr_breakout import SrBreakoutCandleAdapter  # noqa: E402
from backtest.adapters.week52_chaser import Week52ChaserCandleAdapter  # noqa: E402
from backtest.adapters.week52_target import Week52TargetCandleAdapter  # noqa: E402
from backtest.candle_engine import CandleData  # noqa: E402

# --- workload descriptors (also written into every report) ------------------
SYMBOLS = 120
DAYS = 504  # two years of business days
BARS_PER_DAY = 75  # 5-minute bars, 09:15..15:25 IST
SEED = 20261223
START_PRICE = 100.0

# Daily workload: one bar per business day, the shape the 52W swing family
# and the chart-pattern strategies consume. ORB/SR/EMA are intraday-only by
# design and return [] here (see their adapters' is_daily_bar_frame guard),
# so they are not part of this workload.
DAILY_SYMBOLS = 120
DAILY_DAYS = 756  # three years: 252-bar 52W warm-up + turnover
DAILY_SEED = 20261224
DAILY_START_PRICE = 100.0

STRATEGIES = (
    (
        "orb",
        OrbCandleAdapter,
        {
            "or_minutes": 15,
            "sl_pct": 1.0,
            "take_profit_pct": 1.2,
            "trade_size": 100,
            "enable_shorts": False,
            "cooldown_bars": 3,
            "breakout_buffer_pct": 0.3,
        },
    ),
    (
        "sr_breakout",
        SrBreakoutCandleAdapter,
        {
            "pivot_type": "classic",
            "breakout_buffer_pct": 0.1,
            "sl_pct": 0.5,
            "tp_pct": 1.5,
            "trade_size": 100,
            "enable_shorts": False,
            "cooldown_bars": 3,
        },
    ),
    (
        "ema_cross",
        EmaCrossCandleAdapter,
        {
            "ema_fast_period": 9,
            "ema_slow_period": 21,
            "stop_loss_pct": 0.5,
            "take_profit_pct": 1.5,
            "trade_size": 100,
            "enable_shorts": False,
            "cooldown_bars": 3,
        },
    ),
)

DAILY_STRATEGIES = (
    ("week52_chaser", Week52ChaserCandleAdapter, {"trade_size": 100}),
    ("week52_target", Week52TargetCandleAdapter, {"trade_size": 100}),
)


def workload_descriptor(symbols: int = SYMBOLS, workload: str = "intraday") -> dict:
    if workload == "daily":
        return {
            "workload": "daily",
            "symbols": symbols,
            "days": DAILY_DAYS,
            "bars_per_day": 1,
            "bar_frequency": "1D",
            "session": "daily (IST midnight)",
            "seed": DAILY_SEED,
            "strategies": [s[0] for s in DAILY_STRATEGIES],
        }
    return {
        "symbols": symbols,
        "days": DAYS,
        "bars_per_day": BARS_PER_DAY,
        "bar_frequency": "5min",
        "session": "09:15-15:25 IST",
        "seed": SEED,
        "strategies": [s[0] for s in STRATEGIES],
    }


def _session_index() -> pd.DatetimeIndex:
    days = pd.bdate_range("2023-01-02", periods=DAYS)
    times = pd.timedelta_range("9h15min", periods=BARS_PER_DAY, freq="5min")
    return pd.DatetimeIndex(
        np.repeat(days.values, BARS_PER_DAY) + np.tile(times.values, DAYS)
    ).tz_localize("Asia/Kolkata")


def _daily_index() -> pd.DatetimeIndex:
    # IST-midnight stamps are the real daily-bar instant (Upstox stamps daily
    # bars at 18:30 UTC, i.e. IST midnight of the session).
    return pd.bdate_range("2023-01-02", periods=DAILY_DAYS).tz_localize("Asia/Kolkata")


_INDEX = None
_DAILY_INDEX = None


def _random_walk_frame(
    index: pd.DatetimeIndex,
    rng: np.random.Generator,
    *,
    start_price: float,
    drift: float,
    vol: float,
    spread_mean: float,
    spread_sd: float,
    vol_low: int,
    vol_high: int,
) -> pd.DataFrame:
    """Seeded random-walk OHLCV frame; the draw order is the golden contract."""
    n = len(index)
    returns = rng.normal(drift, vol, n)
    close = start_price * np.exp(np.cumsum(returns))
    open_ = np.empty(n, dtype=np.float64)
    open_[0] = start_price
    open_[1:] = close[:-1]
    spread = np.abs(rng.normal(spread_mean, spread_sd, n))
    high = np.maximum(open_, close) * (1 + spread)
    low = np.minimum(open_, close) * (1 - spread)
    volume = rng.integers(vol_low, vol_high, n).astype(np.float64)
    return pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": volume},
        index=index,
    )


def make_symbol_frame(sym: int) -> pd.DataFrame:
    """Seeded 5-minute OHLCV frame for one symbol (deterministic per index)."""
    global _INDEX
    if _INDEX is None:
        _INDEX = _session_index()
    rng = np.random.default_rng(SEED + sym)
    return _random_walk_frame(
        _INDEX,
        rng,
        start_price=START_PRICE,
        drift=0.00005,
        vol=0.0015,
        spread_mean=0.0008,
        spread_sd=0.0003,
        vol_low=1_000,
        vol_high=100_000,
    )


def make_daily_symbol_frame(sym: int) -> pd.DataFrame:
    """Seeded daily OHLCV frame for one symbol (deterministic per index)."""
    global _DAILY_INDEX
    if _DAILY_INDEX is None:
        _DAILY_INDEX = _daily_index()
    rng = np.random.default_rng(DAILY_SEED + sym)
    return _random_walk_frame(
        _DAILY_INDEX,
        rng,
        start_price=DAILY_START_PRICE,
        drift=0.0006,
        vol=0.012,
        spread_mean=0.01,
        spread_sd=0.004,
        vol_low=100_000,
        vol_high=1_000_000,
    )


def _jsonable(value):
    """Canonical JSON value: numpy scalars -> python, tuples -> lists."""
    if isinstance(value, dict):
        return {str(k): _jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(v) for v in value]
    if isinstance(value, np.generic):
        return value.item()
    return value


def _workload_spec(workload: str):
    if workload == "intraday":
        return STRATEGIES, make_symbol_frame
    if workload == "daily":
        return DAILY_STRATEGIES, make_daily_symbol_frame
    raise ValueError(f"unknown workload {workload!r}")


def run_workload(symbols: int = SYMBOLS, workload: str = "intraday") -> dict:
    """Run every strategy of ``workload`` over ``symbols`` frames.

    Returns id -> per-symbol trades.
    """
    strategies, make_frame = _workload_spec(workload)
    out = {sid: [] for sid, _cls, _params in strategies}
    adapters = [(sid, cls(), params) for sid, cls, params in strategies]
    for sym in range(symbols):
        frame = make_frame(sym)
        for sid, adapter, params in adapters:
            trades = adapter.run_on_candles(CandleData.from_frame(frame), params, f"SYM{sym}")
            out[sid].append(_jsonable(trades))
    return out


def _canonical(payload) -> str:
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), allow_nan=True)


# Trade records keep most numbers unrounded (entry/exit price, gross/net PnL),
# so a raw float hash flips on the last bit when CI's pandas/numpy build does
# arithmetic in a different order than the local venv. Normalising to 9
# significant digits absorbs that noise (~1e-9 relative) while any real
# behaviour change - a 1% PnL move is ~1e7x larger - still changes the digest.
_DIGEST_SIG_DIGITS = 9


def _digest_normalize(value):
    """Canonical JSON value with floats rounded to ``_DIGEST_SIG_DIGITS``."""
    if isinstance(value, dict):
        return {str(k): _digest_normalize(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_digest_normalize(v) for v in value]
    if isinstance(value, float) and math.isfinite(value):
        quantized = float(f"{value:.{_DIGEST_SIG_DIGITS}g}")
        return 0.0 if quantized == 0.0 else quantized  # no -0.0
    return value


def signature(trades_by_symbol: list) -> dict:
    """Count + sha256 over every trade, per strategy.

    The digest is computed on the trade JSON with floats normalised to
    ``_DIGEST_SIG_DIGITS`` significant digits so it is reproducible across
    pandas/numpy builds; ``net_pnl`` stays the exact (rounded) sum and is the
    value cross-checked with a tolerance by the perf guard test.
    """
    flat = [t for symbol_trades in trades_by_symbol for t in symbol_trades]
    digest = hashlib.sha256(_canonical(_digest_normalize(flat)).encode("utf-8")).hexdigest()
    net = 0.0
    for trade in flat:
        net += float(trade.get("net_pnl") or 0.0)
    return {"trades": len(flat), "sha256": digest, "net_pnl": round(net, 2)}


def measure(symbols: int, warmups: int, reps: int, workload: str = "intraday") -> dict:
    for _ in range(warmups):
        run_workload(symbols, workload)
    samples = []
    trades = None
    for _ in range(reps):
        start = time.process_time()
        trades = run_workload(symbols, workload)
        samples.append(round(time.process_time() - start, 3))
    return {
        "min_seconds": min(samples),
        "median_seconds": statistics.median(samples),
        "max_seconds": max(samples),
        "samples_seconds": samples,
        "reps": reps,
        "warmups": warmups,
        "strategies": {sid: signature(t) for sid, t in trades.items()},
    }


def compare(golden: dict, trades: dict) -> list:
    """Field-for-field diff; returns human-readable mismatch lines."""
    problems = []
    expected = golden.get("trades", {})
    for sid in sorted(expected):
        want_symbols = expected[sid]
        got_symbols = trades.get(sid, [])
        if len(want_symbols) != len(got_symbols):
            problems.append(f"{sid}: symbol count {len(got_symbols)} != golden {len(want_symbols)}")
            continue
        for sym, (want, got) in enumerate(zip(want_symbols, got_symbols)):
            if want == got:
                continue
            if len(want) != len(got):
                problems.append(f"{sid} SYM{sym}: {len(got)} trades != golden {len(want)}")
                break
            for n, (w, g) in enumerate(zip(want, got)):
                if w != g:
                    keys = sorted(set(w) | set(g))
                    diff = {k: (w.get(k), g.get(k)) for k in keys if w.get(k) != g.get(k)}
                    problems.append(f"{sid} SYM{sym} trade[{n}]: {diff}")
                    break
            break
    return problems


def _report(benchmark: str, symbols: int, timing: dict, workload: str = "intraday") -> dict:
    return {
        "benchmark": benchmark,
        "python": platform.python_version(),
        "platform": platform.platform(),
        "workload": workload_descriptor(symbols, workload),
        "timing": timing,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("mode", nargs="?", default="bench", choices=("bench", "capture", "compare"))
    parser.add_argument("--workload", choices=("intraday", "daily"), default="intraday")
    parser.add_argument("--symbols", type=int, default=None)
    parser.add_argument("--warmups", type=int, default=1)
    parser.add_argument("--reps", type=int, default=3)
    parser.add_argument("--out", type=Path, default=None, help="capture output path")
    parser.add_argument("--golden", type=Path, default=None, help="compare golden path")
    parser.add_argument("--json", action="store_true", help="bench: print the report as JSON")
    args = parser.parse_args(argv)
    symbols = args.symbols
    if symbols is None:
        symbols = DAILY_SYMBOLS if args.workload == "daily" else SYMBOLS

    if args.mode == "capture":
        if args.out is None:
            parser.error("capture requires --out")
        trades = run_workload(symbols, args.workload)
        payload = {
            "workload": workload_descriptor(symbols, args.workload),
            "strategies": {sid: signature(t) for sid, t in trades.items()},
            "trades": trades,
        }
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(_canonical(payload) + "\n", encoding="utf-8")
        print(json.dumps({sid: payload["strategies"][sid] for sid in payload["strategies"]}, indent=2))
        return 0

    if args.mode == "compare":
        if args.golden is None:
            parser.error("compare requires --golden")
        golden = json.loads(args.golden.read_text(encoding="utf-8"))
        descriptor = workload_descriptor(symbols, args.workload)
        if golden.get("workload") != descriptor:
            print(f"workload mismatch: golden {golden.get('workload')} vs current {descriptor}")
            return 2
        trades = run_workload(symbols, args.workload)
        problems = compare(golden, trades)
        if problems:
            print(f"PARITY FAIL: {len(problems)} mismatch(es)")
            for line in problems[:20]:
                print("  " + line)
            return 1
        print("PARITY OK: trade output bit-identical to the golden")
        return 0

    timing = measure(symbols, args.warmups, args.reps, args.workload)
    report = _report("candle-backtest", symbols, timing, args.workload)
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        descriptor = report["workload"]
        print(
            f"candle backtest workload ({args.workload}): {symbols} symbols x "
            f"{descriptor['days']} days x {descriptor['bars_per_day']} bars"
        )
        print(f"  median {timing['median_seconds']}s  min {timing['min_seconds']}s  max {timing['max_seconds']}s  ({timing['reps']} reps)")
        for sid, sig in timing["strategies"].items():
            print(f"  {sid:14s} trades={sig['trades']:6d}  net_pnl={sig['net_pnl']:12.2f}  sha256={sig['sha256'][:16]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
