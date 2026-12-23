#!/usr/bin/env python3
"""Deterministic CPU benchmark for the candle backtest engine (no network, no DB).

Run from ``stock-screener-ui`` with the project venv::

    PYTHONPATH=. python scripts/perf/bench_candle_backtest.py bench
    PYTHONPATH=. python scripts/perf/bench_candle_backtest.py capture --out golden.json
    PYTHONPATH=. python scripts/perf/bench_candle_backtest.py compare --golden golden.json

Workload: ``--symbols`` seeded symbols (default 120), each a two-year
(504 business-day) 5-minute session frame (75 bars/day, 09:15-15:25 IST), run
through three registered candle adapters - ORB, SR Breakout and EMA Cross - with
their default/typical parameters. Frames are generated from a fixed seed, so the
exact same bars (and therefore trades) reproduce on every host; nothing reads
the real database, the network or the wall clock.

Why 5-minute bars instead of daily: on real daily bars (stamped IST midnight)
the intraday adapters never enter their 09:15-15:30 session window, so they
trade nothing and a golden diff would prove nothing. Session bars are the
realistic workload for the intraday engine (and still 2 years of history).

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
from backtest.candle_engine import CandleData  # noqa: E402

# --- workload descriptor (also written into every report) -------------------
SYMBOLS = 120
DAYS = 504  # two years of business days
BARS_PER_DAY = 75  # 5-minute bars, 09:15..15:25 IST
SEED = 20261223
START_PRICE = 100.0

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


def workload_descriptor(symbols: int = SYMBOLS) -> dict:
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


_INDEX = None


def make_symbol_frame(sym: int) -> pd.DataFrame:
    """Seeded random-walk OHLCV frame for one symbol (deterministic per index)."""
    global _INDEX
    if _INDEX is None:
        _INDEX = _session_index()
    rng = np.random.default_rng(SEED + sym)
    n = DAYS * BARS_PER_DAY
    returns = rng.normal(0.00005, 0.0015, n)
    close = START_PRICE * np.exp(np.cumsum(returns))
    open_ = np.empty(n, dtype=np.float64)
    open_[0] = START_PRICE
    open_[1:] = close[:-1]
    spread = np.abs(rng.normal(0.0008, 0.0003, n))
    high = np.maximum(open_, close) * (1 + spread)
    low = np.minimum(open_, close) * (1 - spread)
    volume = rng.integers(1_000, 100_000, n).astype(np.float64)
    return pd.DataFrame(
        {"open": open_, "high": high, "low": low, "close": close, "volume": volume},
        index=_INDEX,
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


def run_workload(symbols: int = SYMBOLS) -> dict:
    """Run every strategy over ``symbols`` frames; returns id -> per-symbol trades."""
    out = {sid: [] for sid, _cls, _params in STRATEGIES}
    adapters = [(sid, cls(), params) for sid, cls, params in STRATEGIES]
    for sym in range(symbols):
        frame = make_symbol_frame(sym)
        for sid, adapter, params in adapters:
            trades = adapter.run_on_candles(CandleData.from_frame(frame), params, f"SYM{sym}")
            out[sid].append(_jsonable(trades))
    return out


def _canonical(payload) -> str:
    return json.dumps(payload, sort_keys=True, separators=(",", ":"), allow_nan=True)


def signature(trades_by_symbol: list) -> dict:
    """Count + sha256 over every trade, per strategy."""
    flat = [t for symbol_trades in trades_by_symbol for t in symbol_trades]
    digest = hashlib.sha256(_canonical(flat).encode("utf-8")).hexdigest()
    net = 0.0
    for trade in flat:
        net += float(trade.get("net_pnl") or 0.0)
    return {"trades": len(flat), "sha256": digest, "net_pnl": round(net, 2)}


def measure(symbols: int, warmups: int, reps: int) -> dict:
    for _ in range(warmups):
        run_workload(symbols)
    samples = []
    trades = None
    for _ in range(reps):
        start = time.process_time()
        trades = run_workload(symbols)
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


def _report(benchmark: str, symbols: int, timing: dict) -> dict:
    return {
        "benchmark": benchmark,
        "python": platform.python_version(),
        "platform": platform.platform(),
        "workload": workload_descriptor(symbols),
        "timing": timing,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("mode", nargs="?", default="bench", choices=("bench", "capture", "compare"))
    parser.add_argument("--symbols", type=int, default=SYMBOLS)
    parser.add_argument("--warmups", type=int, default=1)
    parser.add_argument("--reps", type=int, default=3)
    parser.add_argument("--out", type=Path, default=None, help="capture output path")
    parser.add_argument("--golden", type=Path, default=None, help="compare golden path")
    parser.add_argument("--json", action="store_true", help="bench: print the report as JSON")
    args = parser.parse_args(argv)

    if args.mode == "capture":
        if args.out is None:
            parser.error("capture requires --out")
        trades = run_workload(args.symbols)
        payload = {
            "workload": workload_descriptor(args.symbols),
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
        if golden.get("workload") != workload_descriptor(args.symbols):
            print(f"workload mismatch: golden {golden.get('workload')} vs current {workload_descriptor(args.symbols)}")
            return 2
        trades = run_workload(args.symbols)
        problems = compare(golden, trades)
        if problems:
            print(f"PARITY FAIL: {len(problems)} mismatch(es)")
            for line in problems[:20]:
                print("  " + line)
            return 1
        print("PARITY OK: trade output bit-identical to the golden")
        return 0

    timing = measure(args.symbols, args.warmups, args.reps)
    report = _report("candle-backtest", args.symbols, timing)
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(f"candle backtest workload: {args.symbols} symbols x {DAYS} days x {BARS_PER_DAY} bars")
        print(f"  median {timing['median_seconds']}s  min {timing['min_seconds']}s  max {timing['max_seconds']}s  ({timing['reps']} reps)")
        for sid, sig in timing["strategies"].items():
            print(f"  {sid:14s} trades={sig['trades']:6d}  net_pnl={sig['net_pnl']:12.2f}  sha256={sig['sha256'][:16]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
