"""Maintenance entry point for chart-pattern results retention.

The policy itself lives in :mod:`chart_patterns.store` (``prune_results``); the
app applies it from the hits write path, throttled. This CLI is for operators
and cron: it runs one pass immediately, prints the stats (including the
freelist/reclaimable bytes the prune freed) and can reclaim that space.

    python -m chart_patterns.retention             # prune now, report reclaimable bytes
    python -m chart_patterns.retention --vacuum    # prune, then reclaim free pages
    python -m chart_patterns.retention --limits    # show effective policy only

``--vacuum`` is the only place space is reclaimed: never on the request path.
The DB ships with ``auto_vacuum=NONE``, so ``--vacuum`` runs a full ``VACUUM``
(rewrites the file; needs about the file size in free space and the single
writer slot - run it in a quiet window). An operator can migrate the DB once
with ``PRAGMA auto_vacuum=INCREMENTAL; VACUUM;``; after that ``--vacuum`` runs a
cheap ``incremental_vacuum`` instead, which needs no extra space.
"""
from __future__ import annotations

import argparse
import json


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m chart_patterns.retention",
        description="Apply the chart-pattern results retention policy.",
    )
    parser.add_argument(
        "--limits", action="store_true", help="print the effective policy and exit"
    )
    parser.add_argument(
        "--vacuum",
        action="store_true",
        help="after pruning, reclaim free pages (VACUUM; incremental when "
        "auto_vacuum=INCREMENTAL)",
    )
    parser.add_argument(
        "--min-reclaim-mb",
        type=int,
        default=None,
        help="skip --vacuum below this many MiB of freelist "
        "(default: PATTERN_RESULTS_RECLAIM_MIN_BYTES or 8)",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    from chart_patterns import store

    args = build_parser().parse_args(argv)
    if args.limits:
        print(json.dumps({**store.retention_limits(), **store.reclaim_limits()}, indent=2))
        return 0
    stats = store.prune_results(force=True)
    if args.vacuum:
        min_bytes = None if args.min_reclaim_mb is None else args.min_reclaim_mb * 1024 * 1024
        stats["reclaim"] = store.reclaim_space(min_bytes=min_bytes)
    print(json.dumps(stats, indent=2, default=str))
    return 0 if not stats["skipped"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
