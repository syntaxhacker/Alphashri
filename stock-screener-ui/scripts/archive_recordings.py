#!/usr/bin/env python3
"""Archive local market recordings and upload them to a GitHub Release.

Recordings are written only on the local machine, so this script is intended
to run from a local systemd timer. Each date's eligible JSON/JSONL/NDJSON
files under experiments/data are packed into a compressed tar.gz plus a
manifest and published as assets on a monthly release.

Usage:
    python scripts/archive_recordings.py
    python scripts/archive_recordings.py --date 2026-12-17 --dry-run
    python scripts/archive_recordings.py --all-dates
    python scripts/archive_recordings.py --date today --out-dir /path/to/keep
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

DEFAULT_DATA_ROOT = Path(__file__).resolve().parents[1] / "experiments" / "data"
DEFAULT_REPO = "syntaxhacker/Alphashri"
DEFAULT_TAG_PREFIX = "recordings-"
SOURCE_ROOT_LABEL = "stock-screener-ui/experiments/data"

ELIGIBLE_SUFFIXES = {".json", ".jsonl", ".ndjson"}
LINE_COUNT_SUFFIXES = {".jsonl", ".ndjson"}
DATE_TOKEN_RE = re.compile(r"(?<!\d)(\d{4}-\d{2}-\d{2})(?!\d)")
IST = timezone(timedelta(hours=5, minutes=30), "IST")


class ArchiveError(RuntimeError):
    """Concise failure surfaced by main() as a nonzero exit."""


@dataclass
class ArchiveResult:
    date: str
    files: int
    raw_bytes: int
    archive_bytes: int
    archive_sha256: str
    archive_path: Path
    manifest_path: Path
    tag: str
    status: str

    @property
    def ratio(self) -> float:
        return self.archive_bytes / self.raw_bytes if self.raw_bytes else 0.0


def _resolve_root(data_root: Path | str) -> Path:
    return Path(data_root).expanduser().resolve()


def _parse_date_token(token: str) -> str | None:
    try:
        parsed = datetime.strptime(token, "%Y-%m-%d")
    except ValueError:
        return None
    return token if parsed.strftime("%Y-%m-%d") == token else None


def _filename_matches_date(name: str, date: str) -> bool:
    return re.search(rf"(?<!\d){re.escape(date)}(?!\d)", name) is not None


def discover_files(data_root: Path | str, date: str) -> list[Path]:
    root = _resolve_root(data_root)
    if not root.is_dir():
        return []
    found: list[Path] = []
    for candidate in root.rglob("*"):
        if candidate.suffix not in ELIGIBLE_SUFFIXES:
            continue
        if not _filename_matches_date(candidate.name, date):
            continue
        try:
            resolved = candidate.resolve()
        except OSError:
            continue
        # A symlink can point outside the recordings tree; never archive it.
        if not resolved.is_relative_to(root) or not resolved.is_file():
            continue
        found.append(resolved)
    found.sort(key=lambda p: p.relative_to(root).as_posix())
    return found


def discover_dates(data_root: Path | str) -> list[str]:
    root = _resolve_root(data_root)
    if not root.is_dir():
        return []
    dates: set[str] = set()
    for candidate in root.rglob("*"):
        if candidate.suffix not in ELIGIBLE_SUFFIXES:
            continue
        try:
            if not candidate.is_file():
                continue
            resolved = candidate.resolve()
        except OSError:
            continue
        if not resolved.is_relative_to(root):
            continue
        for match in DATE_TOKEN_RE.findall(candidate.name):
            parsed = _parse_date_token(match)
            if parsed:
                dates.add(parsed)
    return sorted(dates)


def _file_digest(path: Path, count_lines: bool) -> tuple[int, int | None, str]:
    digest = hashlib.sha256()
    size = 0
    lines: int | None = 0 if count_lines else None
    if count_lines:
        with path.open("rb") as fh:
            for raw in fh:
                digest.update(raw)
                size += len(raw)
                if lines is not None and raw.strip():
                    lines += 1
    else:
        with path.open("rb") as fh:
            while True:
                chunk = fh.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
                size += len(chunk)
    return size, lines, digest.hexdigest()


def _archive_digest(path: Path) -> tuple[int, str]:
    digest = hashlib.sha256()
    size = 0
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
            size += len(chunk)
    return size, digest.hexdigest()


def build_archive(
    data_root: Path | str,
    date: str,
    files: list[Path],
    dest_dir: Path | str,
) -> tuple[Path, Path, dict]:
    root = _resolve_root(data_root)
    dest = Path(dest_dir)
    dest.mkdir(parents=True, exist_ok=True)

    archive_name = f"recordings-{date}.tar.gz"
    manifest_name = f"recordings-{date}.manifest.json"
    archive_path = dest / archive_name
    manifest_path = dest / manifest_name

    entries: list[dict] = []
    total_bytes = 0
    total_lines = 0
    with tarfile.open(archive_path, "w:gz", compresslevel=6) as tar:
        for source in files:
            resolved = source.resolve()
            if not resolved.is_relative_to(root):
                raise ArchiveError(f"refusing to archive path outside data root: {source}")
            rel = resolved.relative_to(root)
            size, lines, sha = _file_digest(
                resolved, resolved.suffix in LINE_COUNT_SUFFIXES
            )
            entries.append(
                {
                    "path": rel.as_posix(),
                    "bytes": size,
                    "lines": lines,
                    "sha256": sha,
                }
            )
            total_bytes += size
            if lines:
                total_lines += lines
            tar.add(resolved, arcname=rel.as_posix())

    archive_bytes, archive_sha = _archive_digest(archive_path)
    manifest = {
        "schema": 1,
        "date": date,
        "archive": archive_name,
        "archive_bytes": archive_bytes,
        "archive_sha256": archive_sha,
        "generated_at": datetime.now(IST).isoformat(timespec="seconds"),
        "source_root": SOURCE_ROOT_LABEL,
        "files": entries,
        "totals": {
            "files": len(entries),
            "bytes": total_bytes,
            "lines": total_lines,
        },
    }
    manifest_path.write_text(
        json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    return archive_path, manifest_path, manifest


def _run_gh(args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["gh", *args], capture_output=True, text=True, check=False
    )


def _gh_failure(action: str, result: subprocess.CompletedProcess[str]) -> ArchiveError:
    output = (result.stderr or result.stdout or "").strip()
    first_line = output.splitlines()[0] if output else f"exit {result.returncode}"
    return ArchiveError(f"gh {action} failed: {first_line}")


def _asset_names(stdout: str | None) -> set[str]:
    return {line.strip() for line in (stdout or "").splitlines() if line.strip()}


def ensure_release(tag: str, repo: str, title: str, notes: str) -> set[str]:
    view = _run_gh(
        [
            "release",
            "view",
            tag,
            "--repo",
            repo,
            "--json",
            "assets",
            "--jq",
            ".assets[].name",
        ]
    )
    if view.returncode == 0:
        return _asset_names(view.stdout)

    create = _run_gh(
        [
            "release",
            "create",
            tag,
            "--repo",
            repo,
            "--title",
            title,
            "--notes",
            notes,
        ]
    )
    if create.returncode == 0:
        return set()

    # Re-check: another run may have created the release between view and create.
    recheck = _run_gh(
        [
            "release",
            "view",
            tag,
            "--repo",
            repo,
            "--json",
            "assets",
            "--jq",
            ".assets[].name",
        ]
    )
    if recheck.returncode == 0:
        return _asset_names(recheck.stdout)
    raise _gh_failure("release create", create)


def upload_assets(
    tag: str,
    repo: str,
    archive_path: Path,
    manifest_path: Path,
    existing_assets: set[str],
    force: bool,
) -> str:
    def _upload(paths: list[Path], clobber: bool) -> None:
        args = ["release", "upload", tag, *[str(p) for p in paths], "--repo", repo]
        if clobber:
            args.append("--clobber")
        result = _run_gh(args)
        if result.returncode != 0:
            raise _gh_failure("release upload", result)

    archive_name = archive_path.name
    manifest_name = manifest_path.name

    if force:
        _upload([archive_path, manifest_path], clobber=True)
        return "uploaded"

    if archive_name in existing_assets:
        print("asset already published; skipping")
        if manifest_name not in existing_assets:
            _upload([manifest_path], clobber=False)
            return "uploaded-manifest"
        return "skipped"

    if manifest_name in existing_assets:
        _upload([archive_path], clobber=False)
        return "uploaded"

    _upload([archive_path, manifest_path], clobber=False)
    return "uploaded"


def _archive_and_publish(
    date: str,
    data_root: Path,
    files: list[Path],
    dest_dir: Path,
    *,
    repo: str,
    tag_prefix: str,
    dry_run: bool,
    force: bool,
) -> ArchiveResult:
    month = date[:7]
    tag = f"{tag_prefix}{month}"
    title = f"Market recordings {month}"
    notes = (
        "Automated daily archives of recorded options/NIFTY/SENSEX JSON data "
        f"for {month}."
    )

    archive_path, manifest_path, manifest = build_archive(
        data_root, date, files, dest_dir
    )

    if dry_run:
        status = "dry-run"
    else:
        existing = ensure_release(tag, repo, title, notes)
        status = upload_assets(
            tag, repo, archive_path, manifest_path, existing, force
        )

    result = ArchiveResult(
        date=date,
        files=len(manifest["files"]),
        raw_bytes=manifest["totals"]["bytes"],
        archive_bytes=manifest["archive_bytes"],
        archive_sha256=manifest["archive_sha256"],
        archive_path=archive_path,
        manifest_path=manifest_path,
        tag=tag,
        status=status,
    )
    print(
        f"{date}: {result.files} files, raw {result.raw_bytes} bytes, "
        f"archive {result.archive_bytes} bytes, ratio {result.ratio:.3f}, "
        f"archive sha256 {result.archive_sha256[:12]}, release {tag} "
        f"[{archive_path.name}, {manifest_path.name}], {status}"
    )
    return result


def process_date(
    date: str,
    *,
    data_root: Path | str,
    out_dir: Path | str | None,
    repo: str,
    tag_prefix: str,
    dry_run: bool,
    force: bool,
) -> ArchiveResult | None:
    root = _resolve_root(data_root)
    files = discover_files(root, date)
    if not files:
        print(f"no recordings found for {date} under {root}; skipping")
        return None

    if not dry_run and shutil.which("gh") is None:
        raise ArchiveError(
            "gh CLI not found on PATH; install GitHub CLI or use --dry-run"
        )

    if out_dir is not None:
        dest = Path(out_dir).expanduser().resolve()
        return _archive_and_publish(
            date,
            root,
            files,
            dest,
            repo=repo,
            tag_prefix=tag_prefix,
            dry_run=dry_run,
            force=force,
        )

    with tempfile.TemporaryDirectory(prefix="alphashri-recordings-") as tmp:
        return _archive_and_publish(
            date,
            root,
            files,
            Path(tmp),
            repo=repo,
            tag_prefix=tag_prefix,
            dry_run=dry_run,
            force=force,
        )


def _resolve_cli_dates(args: argparse.Namespace) -> tuple[list[str], Path]:
    root = _resolve_root(args.data_root)
    if args.all_dates:
        return discover_dates(root), root
    raw_date = args.date
    if raw_date in (None, "today"):
        date = datetime.now(IST).date().isoformat()
    else:
        matched = DATE_TOKEN_RE.fullmatch(raw_date)
        parsed = _parse_date_token(raw_date) if matched else None
        if parsed is None:
            raise ArchiveError(
                f"invalid --date {raw_date!r}; expected YYYY-MM-DD or 'today'"
            )
        date = parsed
    return [date], root


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Archive local market recordings and publish them as GitHub Release assets."
    )
    parser.add_argument(
        "--date",
        default=None,
        help="Date to archive as YYYY-MM-DD (default: today in IST; also accepts 'today').",
    )
    parser.add_argument(
        "--all-dates",
        action="store_true",
        help="Archive every date found in eligible filenames under the data root.",
    )
    parser.add_argument(
        "--data-root",
        default=str(DEFAULT_DATA_ROOT),
        help=f"Recordings data root (default: {DEFAULT_DATA_ROOT}).",
    )
    parser.add_argument(
        "--out-dir",
        default=None,
        help="Keep the archive and manifest in this directory instead of a temp dir.",
    )
    parser.add_argument(
        "--tag-prefix",
        default=DEFAULT_TAG_PREFIX,
        help=f"Release tag prefix; tag is <prefix>YYYY-MM (default: {DEFAULT_TAG_PREFIX}).",
    )
    parser.add_argument(
        "--repo",
        default=DEFAULT_REPO,
        help=f"GitHub repository OWNER/REPO (default: {DEFAULT_REPO}).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Build archive and manifest, print summary, and make no gh calls.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-upload assets with --clobber even if they already exist.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.all_dates and args.date is not None:
        parser.error("--all-dates cannot be combined with --date")

    try:
        dates, root = _resolve_cli_dates(args)
        if not dates:
            print(f"no recordings found under {root}; skipping")
            return 0
        for date in dates:
            process_date(
                date,
                data_root=root,
                out_dir=args.out_dir,
                repo=args.repo,
                tag_prefix=args.tag_prefix,
                dry_run=args.dry_run,
                force=args.force,
            )
    except (ArchiveError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
