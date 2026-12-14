#!/usr/bin/env python3
"""Recompute rolling 52W band-conversion labels from the pinned lb500 cache.

Reads only ``experiments/data/pattern_cache/candles/1D/*.lb500.v3.pkl`` from
disk (never live fetches), filters to completed sessions, computes the
trailing-252 outcome-complete panel via ``trading.week52.bands`` and writes
the dated JSON artifact atomically (temp file + rename, so a failed run
never clobbers the last good artifact).

Operational invocation -- run nightly alongside the candle-cache refresh:

    python scripts/compute_band_labels.py [--dry-run] [--cache-dir DIR]
                                          [--artifact PATH]

Defaults: cache ``experiments/data/pattern_cache/candles/1D``, artifact
``reports/refresh_assets/band-labels.json`` (served by
``GET /api/levels/week52/bands``). ``--dry-run`` prints the payload and
exclusion counts without writing. Exit code 0 means the artifact was
written (or printed); a cache with no usable history still writes an
``available: false`` artifact so the endpoint stays honest.
"""

from __future__ import annotations

import argparse
import json
import os
import pickle
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Optional

_PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(_PROJECT_ROOT))

from chart_patterns._ist_date import ist_session_dates  # noqa: E402
from trading.calendar import last_completed_session  # noqa: E402
from trading.timezone import IST  # noqa: E402
from trading.week52.bands import build_panel_payload  # noqa: E402

DEFAULT_CACHE_DIR = (
    _PROJECT_ROOT / "experiments" / "data" / "pattern_cache" / "candles" / "1D"
)
DEFAULT_ARTIFACT = _PROJECT_ROOT / "reports" / "refresh_assets" / "band-labels.json"
INDEX_SYMBOL = "NIFTY"
CACHE_GLOB = "*.lb500.v3.pkl"


def load_cache(
    cache_dir: Path,
    *,
    completed_through: Optional[str] = None,
) -> tuple[dict, list[str], list[float]]:
    """Load the pinned lb500 daily cache read-only.

    Returns (series_by_symbol, index_dates, index_closes) where each series
    is (IST session dates, highs, closes) filtered to sessions on or before
    ``completed_through`` (defaults to the last completed IST session).
    Files that fail to unpickle are skipped, never fatal.
    """
    cutoff = completed_through or last_completed_session().isoformat()
    series: dict[str, tuple[list[str], list[float], list[float]]] = {}
    index_dates: list[str] = []
    index_closes: list[float] = []
    if not cache_dir.is_dir():
        return series, index_dates, index_closes
    for path in sorted(cache_dir.glob(CACHE_GLOB)):
        symbol = path.name[: -len(".lb500.v3.pkl")].upper()
        try:
            with path.open("rb") as handle:
                frame = pickle.load(handle)  # noqa: S301 - pinned local cache
        except Exception as exc:  # corrupt/partial file: skip, keep going
            print(f"warning: skipping unreadable cache file {path.name}: {exc}", file=sys.stderr)
            continue
        try:
            rows = [
                (day, float(high), float(close))
                for day, high, close in zip(
                    ist_session_dates(frame.index),
                    frame["high"].tolist(),
                    frame["close"].tolist(),
                )
                if day and day <= cutoff
            ]
        except Exception as exc:
            print(f"warning: skipping malformed cache frame {path.name}: {exc}", file=sys.stderr)
            continue
        dates = [row[0] for row in rows]
        highs = [row[1] for row in rows]
        closes = [row[2] for row in rows]
        if symbol == INDEX_SYMBOL:
            index_dates, index_closes = dates, closes
        else:
            series[symbol] = (dates, highs, closes)
    return series, index_dates, index_closes


def write_artifact_atomic(path: Path, payload: dict) -> None:
    """Write JSON via a sibling temp file + rename (last good survives)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, indent=2, sort_keys=True) + "\n"
    temporary = path.with_name(path.name + ".tmp")
    with temporary.open("w", encoding="utf-8") as handle:
        handle.write(text)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)


def compute_payload(cache_dir: Path, *, now: Optional[datetime] = None) -> dict:
    """Load the cache and build the panel payload with an IST timestamp."""
    series, index_dates, index_closes = load_cache(cache_dir)
    generated_at = (now or datetime.now(IST)).isoformat()
    return build_panel_payload(
        series,
        index_dates,
        index_closes,
        generated_at=generated_at,
    )


def run(
    cache_dir: Path = DEFAULT_CACHE_DIR,
    artifact: Path = DEFAULT_ARTIFACT,
    *,
    dry_run: bool = False,
    now: Optional[datetime] = None,
) -> dict:
    started = time.monotonic()
    payload = compute_payload(cache_dir, now=now)
    elapsed = time.monotonic() - started
    if dry_run:
        print(json.dumps(payload, indent=2, sort_keys=True))
    else:
        write_artifact_atomic(artifact, payload)
    universe = payload.get("universe", {})
    print(
        f"band-labels: available={payload.get('available')} "
        f"asOfCache={payload.get('asOfCache')} "
        f"asOfOutcomesComplete={payload.get('asOfOutcomesComplete')} "
        f"symbols={universe.get('symbols')} stockDays={universe.get('stockDays')} "
        f"excludedCa={universe.get('excludedCa')} excludedStale={universe.get('excludedStale')} "
        f"excludedInvalid={universe.get('excludedInvalid')} "
        f"elapsed={elapsed:.1f}s dryRun={dry_run}",
        file=sys.stderr,
    )
    return payload


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE_DIR)
    parser.add_argument("--artifact", type=Path, default=DEFAULT_ARTIFACT)
    parser.add_argument("--dry-run", action="store_true", help="print payload, write nothing")
    args = parser.parse_args(argv)
    run(args.cache_dir, args.artifact, dry_run=args.dry_run)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
