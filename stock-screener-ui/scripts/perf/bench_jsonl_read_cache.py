#!/usr/bin/env python3
"""Deterministic JSONL read-cache benchmark (no network, no DB).

Run from ``stock-screener-ui`` with the task venv::

    PYTHONPATH=. <venv>/bin/python scripts/perf/bench_jsonl_read_cache.py \\
        --out perf/jsonl-read-cache-baseline.json

Exercises ``api.reports_api.report_io`` on a synthetic JSONL file created in a
temporary directory (``db/alphashri.db`` is never opened):

* ``cold``            - cache cleared before every rep: full streaming parse
* ``warm``            - unchanged file: stamp-validated hit + per-call dict copy
* ``warm_predicate``  - same hit, with a predicate filter
* ``append``          - one appended line per rep: stamp miss, full re-parse
* ``tail_1x/4x/16x``   - ``read_jsonl_tail`` window cost as the file grows 16x
                        (proves the tail reader stays window-bound, not O(file))

Timing is ``time.process_time`` (CPU only), min/median after warmups. Row
counts are asserted and echoed into the JSON so a logic change is visible
next to the timing.
"""

from __future__ import annotations

import argparse
import json
import platform
import statistics
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve()
UI_ROOT = HERE.parent.parent.parent
if str(UI_ROOT) not in sys.path:
    sys.path.insert(0, str(UI_ROOT))

from api.reports_api import report_io  # noqa: E402

ROWS = 20_000
TAIL_MAX_BYTES = 1_500_000


def _row(i: int) -> dict:
    return {
        "t": "2026-10-12T09:15:00+05:30",
        "symbol": "NIFTY",
        "i": i,
        "spot": round(24_000.0 + (i % 97) * 0.25, 2),
        "ce_oi": 1_000 + i * 3,
        "pe_oi": 5_000 + i * 7,
        "pcr": round((1_000 + i * 3) / (5_000 + i * 7), 4),
        "note": "synthetic-row-for-cache-benchmark",
    }


def write_jsonl(path: Path, rows: int, start: int = 0) -> None:
    with open(path, "w") as fh:
        for i in range(start, start + rows):
            fh.write(json.dumps(_row(i)) + "\n")


def append_row(path: Path, i: int) -> None:
    with open(path, "a") as fh:
        fh.write(json.dumps(_row(i)) + "\n")


def timed(fn, warmups: int, reps: int, *, before_each=None) -> dict:
    for _ in range(warmups):
        if before_each is not None:
            before_each()
        fn()
    samples: list[float] = []
    result = None
    for _ in range(reps):
        if before_each is not None:
            before_each()
        start = time.process_time()
        result = fn()
        samples.append((time.process_time() - start) * 1000.0)
    return {
        "min_ms": round(min(samples), 3),
        "median_ms": round(statistics.median(samples), 3),
        "max_ms": round(max(samples), 3),
        "reps": reps,
        "warmups": warmups,
        "samples_ms": [round(s, 3) for s in samples],
        "result_rows": len(result) if result is not None else None,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--warmups", type=int, default=2)
    parser.add_argument("--reps", type=int, default=7)
    parser.add_argument("--out", type=Path, default=None,
                        help="JSON output path (default: stdout)")
    args = parser.parse_args(argv)

    with tempfile.TemporaryDirectory(prefix="jsonl-cache-bench-") as tmp:
        root = Path(tmp)
        path = root / "tape.jsonl"
        write_jsonl(path, ROWS)

        # Warm the cache once so the warm cases measure the hit path only.
        report_io.clear_jsonl_cache()
        assert len(report_io.read_jsonl(path)) == ROWS

        even = lambda row: row["ce_oi"] % 2 == 0  # noqa: E731
        expected_even = sum(1 for i in range(ROWS) if _row(i)["ce_oi"] % 2 == 0)

        cases = {
            "cold": timed(
                lambda: report_io.read_jsonl(path), args.warmups, args.reps,
                before_each=report_io.clear_jsonl_cache,
            ),
            "warm": timed(lambda: report_io.read_jsonl(path), args.warmups, args.reps),
            "warm_predicate": timed(
                lambda: report_io.read_jsonl(path, even), args.warmups, args.reps,
            ),
            "append": timed(
                lambda: report_io.read_jsonl(path), 1, args.reps,
                before_each=lambda: append_row(path, ROWS),
            ),
        }
        appended = args.reps + 1  # warmups=1 adds one more line
        assert cases["cold"]["result_rows"] == ROWS
        assert cases["warm"]["result_rows"] == ROWS
        assert cases["warm_predicate"]["result_rows"] == expected_even
        assert cases["append"]["result_rows"] == ROWS + appended

        tail = {}
        for factor in (1, 4, 16):
            big = root / f"tape_{factor}x.jsonl"
            write_jsonl(big, ROWS * factor)
            tail[f"tail_{factor}x"] = {
                "file_rows": ROWS * factor,
                "file_bytes": big.stat().st_size,
                **timed(lambda p=big: report_io.read_jsonl_tail(p, TAIL_MAX_BYTES),
                        args.warmups, args.reps),
            }

        report = {
            "benchmark": "jsonl-read-cache",
            "python": platform.python_version(),
            "platform": platform.platform(),
            "fixture": {
                "rows": ROWS,
                "row_bytes": path.stat().st_size // ROWS,
                "file_bytes": path.stat().st_size,
                "tail_max_bytes": TAIL_MAX_BYTES,
            },
            "clock": "time.process_time (CPU seconds)",
            "cases": cases,
            "tail": tail,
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
