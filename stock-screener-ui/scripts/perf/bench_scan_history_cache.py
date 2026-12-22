#!/usr/bin/env python3
"""Deterministic benchmark for the sector-history disk cache (offline, no DB).

Run from ``stock-screener-ui`` with the task venv::

    PYTHONPATH=. <venv>/bin/python scripts/perf/bench_scan_history_cache.py \\
        --out perf/scan-history-cache-baseline.json

Covers the hot path behind ``GET /api/sector/history`` without fetching or
touching ``db/alphashri.db``:

* ``build_payload``  - analytics: month-end closes, returns, ranks,
                       seasonality, persistence, transition matrix
* ``model_dump``     - pydantic serialisation before a cache write
* ``cache_write``    - ``make_cache_helpers`` write (JSON + ``.meta`` stamp)
* ``cache_read_hit`` - TTL-valid read of the written payload
* ``cache_read_stale`` - TTL-ignoring read (failure fallback path)
* ``model_validate`` - pydantic re-validation of a cache hit
* ``model_copy``     - the ``cached=True`` copy a hit returns

The fixture is a fixed seeded daily-close frame per India sector descriptor
ending on a fixed past date, so month coverage does not depend on today.
Timing is ``time.process_time`` (CPU only) after warmups; JSON reports
min/median and a deterministic payload signature.
"""

from __future__ import annotations

import argparse
import json
import platform
import statistics
import sys
import tempfile
import time
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve()
UI_ROOT = HERE.parent.parent.parent
if str(UI_ROOT) not in sys.path:
    sys.path.insert(0, str(UI_ROOT))

from api.sector_universe import DESCRIPTORS_BY_MARKET  # noqa: E402
from api.sector_history import (  # noqa: E402
    CACHE_TTL_SECONDS,
    SectorHistoryResponse,
    _build_history_payload,
    _cache_key,
)
from api.utils import make_cache_helpers  # noqa: E402

MARKET = "india"
YEARS = 5
SEED = 11
SERIES_END = date(2026, 11, 28)
SERIES_DAYS = 780  # ~3 years of business days


def make_closes() -> dict[str, pd.DataFrame]:
    rng = np.random.default_rng(SEED)
    index = pd.bdate_range(end=SERIES_END, periods=SERIES_DAYS)
    closes: dict[str, pd.DataFrame] = {}
    for i, descriptor in enumerate(DESCRIPTORS_BY_MARKET[MARKET]):
        drift = rng.normal(0.0004, 0.0001)
        noise = rng.normal(0.0, 0.011, SERIES_DAYS)
        path = 10_000.0 * np.exp(np.cumsum(drift + noise))
        closes[descriptor.display] = pd.DataFrame({"close": path}, index=index)
    return closes


def timed(fn, warmups: int, reps: int) -> dict:
    for _ in range(warmups):
        fn()
    samples: list[float] = []
    for _ in range(reps):
        start = time.process_time()
        fn()
        samples.append((time.process_time() - start) * 1000.0)
    return {
        "min_ms": round(min(samples), 3),
        "median_ms": round(statistics.median(samples), 3),
        "max_ms": round(max(samples), 3),
        "reps": reps,
        "warmups": warmups,
        "samples_ms": [round(s, 3) for s in samples],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--warmups", type=int, default=2)
    parser.add_argument("--reps", type=int, default=7)
    parser.add_argument("--out", type=Path, default=None,
                        help="JSON output path (default: stdout)")
    args = parser.parse_args(argv)

    closes = make_closes()
    payload = _build_history_payload(MARKET, YEARS, closes)
    assert payload is not None, "synthetic fixture must produce a payload"
    dumped = payload.model_dump()
    key = _cache_key(MARKET, YEARS)

    with tempfile.TemporaryDirectory(prefix="sector-history-cache-bench-") as tmp:
        helpers = make_cache_helpers(Path(tmp), CACHE_TTL_SECONDS)
        _get, _get_meta, read_cache, write_cache = helpers
        read_stale = helpers.read_stale
        write_cache(key, dumped)  # populate once for the read cases

        cases = {
            "build_payload": timed(
                lambda: _build_history_payload(MARKET, YEARS, closes),
                args.warmups, args.reps,
            ),
            "model_dump": timed(payload.model_dump, args.warmups, args.reps),
            "cache_write": timed(
                lambda: write_cache(key, dumped), args.warmups, args.reps,
            ),
            "cache_read_hit": timed(
                lambda: read_cache(key), args.warmups, args.reps,
            ),
            "cache_read_stale": timed(
                lambda: read_stale(key), args.warmups, args.reps,
            ),
            "model_validate": timed(
                lambda: SectorHistoryResponse.model_validate(dumped),
                args.warmups, args.reps,
            ),
            "model_copy": timed(
                lambda: payload.model_copy(update={"cached": True}),
                args.warmups, args.reps,
            ),
        }
        read_back = read_cache(key)
        assert read_back is not None and read_back["market"] == MARKET

    report = {
        "benchmark": "scan-history-cache",
        "python": platform.python_version(),
        "platform": platform.platform(),
        "fixture": {
            "market": MARKET,
            "years": YEARS,
            "series": len(closes),
            "series_days": SERIES_DAYS,
            "series_end": SERIES_END.isoformat(),
            "seed": SEED,
            "cache_ttl_seconds": CACHE_TTL_SECONDS,
            "payload_bytes": len(json.dumps(dumped)),
        },
        "signature": {
            "months": len(payload.months),
            "universe": len(payload.universe),
            "series": len(payload.series),
            "seasonality": len(payload.seasonality),
            "transition_n": payload.persistence.transition_n,
        },
        "clock": "time.process_time (CPU seconds)",
        "cases": cases,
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
