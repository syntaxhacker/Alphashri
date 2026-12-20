#!/usr/bin/env python3
"""Fail a PR when a changed test file contributes tests that PR CI would skip.

The develop/main PR Python tier selects ``unit and not slow``. Tests with no
tier marker are never selected, so a changed test file can merge without a
single one of its tests running. This guard collects every changed test file
and requires each collected test to be either:

* selected by the PR tier expression, or
* explicitly categorized into a heavy tier that PR CI intentionally does not
  run (``slow``, ``slow_testcontainers``, ``integration``, ``contract``,
  ``e2e``, ``testcontainers``, ``postgres``) -- the full sweep on main/nightly
  still covers those.

The check is scoped to the PR's changed test files on purpose: ~8k tests carry
no tier marker and the full sweep has known failures, so a whole-corpus
allowlist would only enshrine the debt. The ratchet is the change surface --
touch a test file and tier it.

Usage (from stock-screener-ui/):
    python scripts/ci/check_pytest_tiers.py --base origin/develop
    python scripts/ci/check_pytest_tiers.py --files tests/api/test_options.py

CI-only helper; no third-party dependencies (it shells out to pytest).
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

# Script lives at <project>/scripts/ci/check_pytest_tiers.py.
PROJECT_ROOT = Path(__file__).resolve().parents[2]

PR_MARKER = "unit and not slow"
HEAVY_MARKER = (
    "not (slow or slow_testcontainers or integration or contract "
    "or e2e or testcontainers or postgres)"
)

# Directories pytest never runs in CI (heavy category or norecursedirs), so a
# changed file there is not a silently-skipped PR test. Mirrors
# scripts/test/run_changed.py and pytest.ini.
SKIP_DIRS = (
    "tests/integration/",
    "tests/contract/",
    "tests/e2e/",
    "tests/testcontainers/",
    "tests/needs_review/",
    "tests/backtest/",
    "tests/strategies/",
)


class GuardError(Exception):
    """A usable changed-file list or a clean collection could not be had."""


def is_test_file(path: str) -> bool:
    return path.startswith("tests/") and Path(path).name.startswith("test_") and path.endswith(".py")


def is_skipped(path: str) -> bool:
    return path.startswith(SKIP_DIRS)


def normalize(raw: str, root: Path) -> str | None:
    """Project-relative POSIX path, or None when it escapes the project."""
    candidate = Path(raw.strip().replace("\\", "/"))
    if candidate.is_absolute():
        try:
            return candidate.resolve().relative_to(root).as_posix()
        except ValueError:
            return None
    while str(candidate).startswith("./"):
        candidate = Path(str(candidate)[2:])
    return candidate.as_posix() or None


def _git(args: list[str], root: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", *args], cwd=root, capture_output=True, text=True, check=True
    )


def _git_error(exc: subprocess.CalledProcessError) -> str:
    return (exc.stderr or exc.stdout or "").strip() or f"exit {exc.returncode}"


def _try_fetch(args: list[str], root: Path) -> str | None:
    """Run a fetch; return its error text, or None when it succeeded."""
    try:
        _git(args, root)
    except FileNotFoundError as exc:
        raise GuardError("git is not available") from exc
    except subprocess.CalledProcessError as exc:
        return _git_error(exc)
    return None


def _is_shallow(root: Path) -> bool:
    try:
        out = _git(["rev-parse", "--is-shallow-repository"], root)
    except (FileNotFoundError, subprocess.CalledProcessError):
        return False
    return out.stdout.strip() == "true"


def git_changed_test_files(base: str, root: Path) -> list[str]:
    command = [
        "diff", "--relative", "--name-only", "--diff-filter=d",
        f"{base}...HEAD", "--", "tests",
    ]
    try:
        result = _git(command, root)
    except FileNotFoundError as exc:
        raise GuardError("git is not available") from exc
    except subprocess.CalledProcessError as exc:
        original = (
            f"git diff {base}...HEAD failed (is the base fetched? "
            f"actions/checkout needs fetch-depth: 0): {_git_error(exc)}"
        )
        # An empty base is not fetchable; keep the existing error.
        if not base:
            raise GuardError(original) from exc

        # The base commit is missing from a shallow checkout. Fetch it, then
        # retry the diff.
        fetch = ["fetch", "--no-tags", "--depth=1", "origin", base]
        fetch_failure = _try_fetch(fetch, root)
        if fetch_failure is not None:
            raise GuardError(
                f"{original}; fetching {base} failed: {fetch_failure}"
            ) from exc

        try:
            result = _git(command, root)
        except subprocess.CalledProcessError as retry_exc:
            # A depth-1 fetch adds the base object but leaves HEAD a shallow
            # root, so merge-base still cannot connect the two commits.
            # Deepen to full history (what fetch-depth: 0 would have given
            # us) and retry once more.
            deepen_failure = None
            if _is_shallow(root):
                deepen_failure = _try_fetch(
                    ["fetch", "--no-tags", "--unshallow", "origin"], root
                )
            if deepen_failure is not None:
                raise GuardError(
                    f"{original}; retrying after fetching {base} failed: "
                    f"{_git_error(retry_exc)}; unshallow failed: {deepen_failure}"
                ) from exc
            try:
                result = _git(command, root)
            except subprocess.CalledProcessError as final_exc:
                raise GuardError(
                    f"{original}; retrying after fetching {base} failed: "
                    f"{_git_error(final_exc)}"
                ) from exc
    return [line for line in result.stdout.splitlines() if line.strip()]


def changed_test_files(
    base: str | None, files: list[str] | None, root: Path
) -> list[str]:
    raw = files if files else git_changed_test_files(base or "", root)
    changed: set[str] = set()
    for item in raw:
        path = normalize(item, root)
        if path is None or not is_test_file(path) or is_skipped(path):
            continue
        if not (root / path).is_file():
            # Deleted/renamed-away; --diff-filter=d already hides git ones.
            print(f"note: skipping missing test file {path}", file=sys.stderr)
            continue
        changed.add(path)
    return sorted(changed)


def collect(root: Path, files: list[str], marker: str | None) -> set[str]:
    """Return the node ids pytest collects from ``files`` under ``marker``."""
    command = [
        sys.executable, "-m", "pytest",
        "-o", "addopts=",
        "--collect-only", "-q",
        "-p", "no:cacheprovider",
        "--rootdir", str(root),
    ]
    if marker:
        command += ["-m", marker]
    command += files
    env = dict(os.environ)
    env.setdefault("PYTHONPATH", str(root))
    result = subprocess.run(
        command, cwd=root, capture_output=True, text=True, env=env,
    )
    # Exit 5 is pytest's "no tests collected": a marker expression can
    # legitimately deselect every test in the given files.
    if result.returncode not in (0, 5):
        detail = (result.stdout + result.stderr).strip().splitlines()
        tail = "\n".join(detail[-20:])
        raise GuardError(
            f"pytest collection failed for -m {marker!r} (exit {result.returncode}):\n{tail}"
        )
    node_ids = set()
    for line in result.stdout.splitlines():
        line = line.strip()
        if line.startswith("tests/") and "::" in line:
            node_ids.add(line)
    return node_ids


def check(files: list[str], root: Path, pr_marker: str, heavy_marker: str) -> list[str]:
    """Return tests in no PR tier and no explicit heavy tier."""
    all_ids = collect(root, files, None)
    pr_ids = collect(root, files, pr_marker)
    heavy_kept = collect(root, files, heavy_marker)
    offenders = sorted(all_ids - pr_ids - (all_ids - heavy_kept))
    return offenders


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--base",
        help="git ref/sha to diff against (<base>...HEAD); required unless --files",
    )
    parser.add_argument(
        "--files",
        nargs="+",
        metavar="PATH",
        help="explicit changed paths instead of git (local/debug)",
    )
    parser.add_argument("--pr-marker", default=PR_MARKER)
    parser.add_argument("--heavy-marker", default=HEAVY_MARKER)
    parser.add_argument(
        "--root", default=str(PROJECT_ROOT), help="project root (default: stock-screener-ui)"
    )
    args = parser.parse_args(argv)

    if not args.files and not args.base:
        parser.error("pass --base (CI) or --files (local)")

    root = Path(args.root).resolve()
    try:
        files = changed_test_files(args.base, args.files, root)
        if not files:
            print("OK: no changed test files; nothing to tier-check.")
            return 0
        print(f"Changed test files ({len(files)}):")
        for path in files:
            print(f"  {path}")
        offenders = check(files, root, args.pr_marker, args.heavy_marker)
    except GuardError as exc:
        print(f"::error::{exc}", file=sys.stderr)
        return 2

    if offenders:
        print(
            f"\n::error::{len(offenders)} test(s) in changed test files are in no "
            f"PR tier and no explicit heavy tier:"
        )
        for node_id in offenders:
            print(f"  {node_id}")
        print(
            "\nMark each test `unit` (runs in PR CI) or one of "
            "slow/slow_testcontainers/integration/contract/e2e/testcontainers/"
            "postgres (explicitly excluded from PR CI), or remove it."
        )
        return 1

    print(
        f"\nOK: every collected test in {len(files)} changed test file(s) is "
        f"PR-tiered or explicitly heavy-tiered."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
