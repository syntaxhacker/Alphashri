#!/usr/bin/env python3
"""Deterministic benchmark for the replay data sources (offline, no DB).

Run from ``stock-screener-ui`` with the task venv::

    PYTHONPATH=. <venv>/bin/python scripts/perf/bench_replay_datasources.py \\
        --out perf/replay-datasources-baseline.json

``fetch_candles`` is injected with a synthetic DataFrame, so no upstream call
and no ``db/alphashri.db`` access happens. Three cases:

* ``nse_1m_cold`` - process cache cleared before each rep: the 375-row frame
                    conversion in ``load_nse_1m``
* ``nse_1m_warm`` - the ``(SYMBOL, date)`` memo hit
* ``daily_bars``  - ``load_daily_bars`` (no memo): 660-row frame conversion

Timing is ``time.process_time`` (CPU only) after warmups; the JSON carries a
deterministic bar-count / rounded-close signature.
"""

from __future__ import annotations

import argparse
import json
import platform
import statistics
import sys
import time
from pathlib import Path

import pandas as pd

HERE = Path(__file__).resolve()
UI_ROOT = HERE.parent.parent.parent
if str(UI_ROOT) not in sys.path:
    sys.path.insert(0, str(UI_ROOT))

from trading.replay import datasources  # noqa: E402

SYMBOL = "RELIANCE"
DATE = "2026-10-12"
MINUTE_ROWS = 375
DAILY_ROWS = 660


def _frame(rows: int, freq: str) -> pd.DataFrame:
    index = pd.date_range("2026-06-01 09:15", periods=rows, freq=freq, tz="Asia/Kolkata")
    base = [10_000.0 + (i % 37) * 2.5 for i in range(rows)]
    return pd.DataFrame(
        {
            "open": base,
            "high": [v + 4.0 for v in base],
            "low": [v - 4.0 for v in base],
            "close": [v + 1.0 for v in base],
            "volume": [1_000 + i for i in range(rows)],
        },
        index=index,
    )


MINUTE_FRAME = _frame(MINUTE_ROWS, "min")
DAILY_FRAME = _frame(DAILY_ROWS, "D")


def fetch(symbol: str, tf: int = 1, **_: object):
    return MINUTE_FRAME if tf == 1 else DAILY_FRAME


def clear_daily_cache() -> None:
    """Daily bars gained a process memo (perf/data-caching lane); clear it so
    the ``daily_bars`` case keeps measuring the frame conversion, not a hit."""
    clear = getattr(datasources, "clear_replay_daily_cache", None)
    if callable(clear):
        clear()
    else:
        cache = getattr(datasources, "_DAILY_BARS_CACHE", None)
        if cache is not None:
            cache.clear()


def timed(fn, warmups: int, reps: int, *, before_each=None) -> dict:
    for _ in range(warmups):
        if before_each is not None:
            before_each()
        fn()
    samples: list[float] = []
    bars: list[dict] = []
    for _ in range(reps):
        if before_each is not None:
            before_each()
        start = time.process_time()
        bars = fn()
        samples.append((time.process_time() - start) * 1000.0)
    return {
        "min_ms": round(min(samples), 4),
        "median_ms": round(statistics.median(samples), 4),
        "max_ms": round(max(samples), 4),
        "reps": reps,
        "warmups": warmups,
        "samples_ms": [round(s, 4) for s in samples],
        "signature": {
            "bars": len(bars),
            "close_sum": round(sum(b["close"] for b in bars), 2),
        },
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--warmups", type=int, default=2)
    parser.add_argument("--reps", type=int, default=9)
    parser.add_argument("--out", type=Path, default=None,
                        help="JSON output path (default: stdout)")
    args = parser.parse_args(argv)

    clear = datasources._NSE_1M_CACHE.clear
    report = {
        "benchmark": "replay-datasources",
        "python": platform.python_version(),
        "platform": platform.platform(),
        "fixture": {
            "symbol": SYMBOL,
            "date": DATE,
            "minute_rows": MINUTE_ROWS,
            "daily_rows": DAILY_ROWS,
        },
        "clock": "time.process_time (CPU seconds)",
        "cases": {
            "nse_1m_cold": timed(
                lambda: datasources.load_nse_1m(SYMBOL, DATE, fetch=fetch),
                args.warmups, args.reps, before_each=clear,
            ),
            "nse_1m_warm": timed(
                lambda: datasources.load_nse_1m(SYMBOL, DATE, fetch=fetch),
                args.warmups, args.reps,
            ),
            "daily_bars": timed(
                lambda: datasources.load_daily_bars(SYMBOL, DATE, fetch=fetch),
                args.warmups, args.reps, before_each=clear_daily_cache,
            ),
        },
    }
    clear()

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
