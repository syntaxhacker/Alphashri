"""Maintenance entry point for chart-pattern results retention.

The policy itself lives in :mod:`chart_patterns.store` (``prune_results``); the
app applies it from the hits write path, throttled. This CLI is for operators
and cron: it runs one pass immediately and prints the stats.

    python -m chart_patterns.retention             # prune now
    python -m chart_patterns.retention --limits    # show effective policy only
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
    return parser


def main(argv: list[str] | None = None) -> int:
    from chart_patterns import store

    args = build_parser().parse_args(argv)
    if args.limits:
        print(json.dumps(store.retention_limits(), indent=2))
        return 0
    stats = store.prune_results(force=True)
    print(json.dumps(stats, indent=2, default=str))
    return 0 if not stats["skipped"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
