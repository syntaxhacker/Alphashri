#!/usr/bin/env python3
"""Deterministic CPU benchmark for the SMC replay engines (no network, no DB).

Run from ``stock-screener-ui`` with the task venv::

    PYTHONPATH=. <venv>/bin/python scripts/perf/bench_smc_engines.py \\
        --out perf/smc-engines-baseline.json

Both engines are pure bar/tick state machines, so the workload is a fixed
seeded one-session fixture (375 one-minute bars + 4 ticks per bar): no disk,
no upstream, no ``db/alphashri.db``. Each engine runs ``--warmups`` times, then
``--reps`` times, timed with ``time.process_time`` (CPU only, immune to other
processes on the host); the JSON reports min/median and the deterministic
trade-count / rounded-PnL signature so a logic change is visible next to the
timing.

Engines covered (previously unbenchmarked):

* ``trading.smc_ifvg.SMCIFVGEngine``  - trend engine (fractals, BOS, FVG, retest)
* ``trading.smc_chop.SMCChopEngine``  - mean-reversion engine (sweep + rejection)
"""

from __future__ import annotations

import argparse
import json
import platform
import random
import statistics
import sys
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve()
UI_ROOT = HERE.parent.parent.parent
if str(UI_ROOT) not in sys.path:
    sys.path.insert(0, str(UI_ROOT))

from trading.smc_chop import SMCChopEngine  # noqa: E402
from trading.smc_ifvg import SMCIFVGEngine  # noqa: E402

IST = timezone(timedelta(hours=5, minutes=30))
SESSION_DATE = date(2026, 10, 12)  # fixed weekday session
SESSION_OPEN_MIN = 9 * 60 + 15
BARS = 375
TICKS_PER_BAR = 4
SEED = 7


def _session_epoch() -> int:
    return int(datetime(SESSION_DATE.year, SESSION_DATE.month, SESSION_DATE.day,
                        tzinfo=IST).timestamp())


def make_session() -> tuple[list[dict], list[dict]]:
    """Fixed seeded walk: 375 bars with 4 ticks each, IST session clock."""
    rng = random.Random(SEED)
    base = _session_epoch()
    bars: list[dict] = []
    ticks: list[dict] = []
    price = 24_000.0
    for i in range(BARS):
        start = base + (SESSION_OPEN_MIN + i) * 60
        open_ = price
        close = open_ + rng.uniform(-12.0, 12.0)
        high = max(open_, close) + rng.uniform(0.0, 6.0)
        low = min(open_, close) - rng.uniform(0.0, 6.0)
        bars.append({
            "time": start,
            "open": round(open_, 2),
            "high": round(high, 2),
            "low": round(low, 2),
            "close": round(close, 2),
            "volume": rng.randint(100, 10_000),
        })
        price = close
        for k in range(TICKS_PER_BAR):
            mid = open_ + (close - open_) * (k / TICKS_PER_BAR)
            ticks.append({
                "timestamp": (start + k * 15) * 1000,
                "bidPrice": round(mid - 0.25, 2),
                "askPrice": round(mid + 0.25, 2),
            })
    return bars, ticks


def _daily_ranges() -> dict[str, float]:
    """Prior sessions only (the chop engine medians dates < session_date)."""
    return {
        (SESSION_DATE - timedelta(days=d)).isoformat(): 240.0 + (d % 7) * 11.0
        for d in range(1, 21)
    }


def run_ifvg(bars: list[dict], ticks: list[dict]) -> list[dict]:
    engine = SMCIFVGEngine(sess_start=720, sess_end=1380)
    return engine.run(bars, ticks, start_idx=0)


def run_chop(bars: list[dict], ticks: list[dict]) -> list[dict]:
    engine = SMCChopEngine(session_date=SESSION_DATE.isoformat(), daily_ranges=_daily_ranges())
    return engine.run(bars, ticks)


def measure(fn, warmups: int, reps: int) -> dict:
    for _ in range(warmups):
        fn()
    samples: list[float] = []
    trades = fn()
    for _ in range(reps):
        start = time.process_time()
        trades = fn()
        samples.append((time.process_time() - start) * 1000.0)
    pnl = round(sum(t.get("pnl", 0.0) for t in trades), 2)
    return {
        "min_ms": round(min(samples), 3),
        "median_ms": round(statistics.median(samples), 3),
        "max_ms": round(max(samples), 3),
        "reps": reps,
        "warmups": warmups,
        "samples_ms": [round(s, 3) for s in samples],
        "signature": {"trades": len(trades), "pnl": pnl},
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--warmups", type=int, default=3)
    parser.add_argument("--reps", type=int, default=7)
    parser.add_argument("--out", type=Path, default=None,
                        help="JSON output path (default: stdout)")
    args = parser.parse_args(argv)

    bars, ticks = make_session()
    report = {
        "benchmark": "smc-engines",
        "python": platform.python_version(),
        "platform": platform.platform(),
        "fixture": {
            "session_date": SESSION_DATE.isoformat(),
            "seed": SEED,
            "bars": len(bars),
            "ticks": len(ticks),
        },
        "clock": "time.process_time (CPU seconds)",
        "engines": {
            "smc_ifvg": measure(lambda: run_ifvg(bars, ticks), args.warmups, args.reps),
            "smc_chop": measure(lambda: run_chop(bars, ticks), args.warmups, args.reps),
        },
    }
    text = json.dumps(report, indent=2) + "\n"
    if args.out is None:
        sys.stdout.write(text)
    else:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text)
        print(f"wrote {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
