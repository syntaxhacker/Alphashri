#!/usr/bin/env python3
"""Import a published daily LevelBook asset into stock_level_book.

The EOD workflow publishes ``levels-YYYY-MM-DD.jsonl.gz`` plus a
``levels-YYYY-MM-DD.json`` manifest to the monthly ``data-YYYY-MM`` release.
This command verifies the manifest hash, validates every book and upserts the
latest snapshot per symbol. It is deliberately separate from the agri/52W
sync ledger so the existing asset pipeline stays untouched.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import hmac
import json
import math
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import date, datetime
from pathlib import Path
from typing import Any, Optional
from zoneinfo import ZoneInfo

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

DEFAULT_REPO = "syntaxhacker/Alphashri"
DEFAULT_API_URL = "https://api.github.com"
CACHE_DIR = PROJECT_ROOT / "reports" / "refresh_assets" / "levels"
IST = ZoneInfo("Asia/Kolkata")
ASSET_RE = re.compile(r"^levels-(\d{4}-\d{2}-\d{2})\.jsonl\.gz$")
MANIFEST_RE = re.compile(r"^levels-(\d{4}-\d{2}-\d{2})\.json$")
#: Per-category symbol details shown in a rejection summary.
DETAIL_CAP = 10


class LevelsImportError(RuntimeError):
    """Expected import failure (reported without a traceback)."""


def _request(url: str, token: Optional[str]) -> Any:
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "alphashri-levels-import",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:300]
        raise LevelsImportError(f"GitHub API request failed ({exc.code}): {detail}") from exc
    except urllib.error.URLError as exc:
        raise LevelsImportError(f"GitHub API request failed: {exc.reason}") from exc


def _download(url: str, path: Path, token: Optional[str]) -> None:
    headers = {"User-Agent": "alphashri-levels-import"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            tmp.write_bytes(response.read())
        os.replace(tmp, path)
    except urllib.error.HTTPError as exc:
        raise LevelsImportError(f"asset download failed ({exc.code}): {url}") from exc
    except urllib.error.URLError as exc:
        raise LevelsImportError(f"asset download failed: {exc.reason}") from exc
    finally:
        if tmp.exists():
            tmp.unlink()


def latest_levels_asset_candidates(
    repo: str = DEFAULT_REPO,
    token: Optional[str] = None,
    api_url: str = DEFAULT_API_URL,
) -> list[dict[str, Any]]:
    """Return every complete payload/manifest pair, newest first."""
    releases = _request(f"{api_url}/repos/{repo}/releases?per_page=100", token)
    if not isinstance(releases, list):
        raise LevelsImportError("Unexpected GitHub releases response")
    found: dict[str, dict[str, Any]] = {}
    for release in releases:
        if release.get("draft"):
            continue
        tag = str(release.get("tag_name") or "")
        if not re.fullmatch(r"data-\d{4}-\d{2}", tag):
            continue
        for item in release.get("assets", []):
            name = str(item.get("name") or "")
            payload = ASSET_RE.match(name)
            manifest = MANIFEST_RE.match(name)
            if payload:
                found.setdefault(payload.group(1), {})["payload"] = item
            elif manifest:
                found.setdefault(manifest.group(1), {})["manifest"] = item
    complete = {
        date: pair
        for date, pair in found.items()
        if pair.get("payload") and pair.get("manifest")
    }
    return [
        {
            "as_of": date,
            "payload": complete[date]["payload"],
            "manifest": complete[date]["manifest"],
            "release": complete[date]["payload"].get("release", ""),
        }
        for date in sorted(complete, reverse=True)
    ]


def latest_levels_assets(
    repo: str = DEFAULT_REPO,
    token: Optional[str] = None,
    api_url: str = DEFAULT_API_URL,
) -> Optional[dict[str, Any]]:
    """Return the newest payload/manifest pair, or None when none is published."""
    candidates = latest_levels_asset_candidates(
        repo=repo, token=token, api_url=api_url
    )
    return candidates[0] if candidates else None


def _load_manifest(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise LevelsImportError(f"Cannot read manifest {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise LevelsImportError(f"Manifest {path} is not an object")
    return data


def _load_books(path: Path) -> list[dict[str, Any]]:
    try:
        raw = gzip.decompress(path.read_bytes()).decode("utf-8")
    except (OSError, EOFError, UnicodeDecodeError) as exc:
        raise LevelsImportError(f"Cannot read {path}: {exc}") from exc
    rows: list[dict[str, Any]] = []
    for line_number, line in enumerate(raw.splitlines(), start=1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError as exc:
            raise LevelsImportError(f"{path}:{line_number} is not JSON: {exc}") from exc
        if not isinstance(row, dict):
            raise LevelsImportError(f"{path}:{line_number} is not an object")
        rows.append(row)
    return rows


def _sample_details(details: list[str], cap: int = DETAIL_CAP) -> str:
    text = ", ".join(details[:cap])
    if len(details) > cap:
        text += f", … (+{len(details) - cap} more)"
    return text


def _row_session(row: dict[str, Any]) -> Optional[str]:
    """The stamped frame session: row envelope first, then the payload."""
    raw = row.get("session")
    if raw is None:
        payload = row.get("payload")
        if isinstance(payload, dict):
            raw = payload.get("session")
    return _date_only(raw)


def _week52_sanity(fields: dict[str, Any]) -> list[str]:
    """Invariant violations in an extracted 52W summary (empty when sane)."""
    problems: list[str] = []
    high = fields.get("high_52w")
    low = fields.get("low_52w")
    close = fields.get("close_52w")
    for name, value in (("high_52w", high), ("low_52w", low), ("close_52w", close)):
        if value is not None and value <= 0:
            problems.append(f"{name} {value} is not positive")
    if high is not None and low is not None and high <= low:
        problems.append(f"high_52w {high} <= low_52w {low}")
    if high is not None and close is not None and high < close:
        problems.append(f"high_52w {high} < close_52w {close}")
    if low is not None and close is not None and low > close:
        problems.append(f"low_52w {low} > close_52w {close}")
    return problems


def _validate_books(
    rows: list[dict[str, Any]],
    as_of: str,
    *,
    allow_legacy_session: bool = False,
    today: Optional[date] = None,
) -> dict[str, int]:
    """Reject an asset whose rows are empty, mislabelled or internally absurd.

    Structural faults (missing symbol/payload, duplicates, bad levels) raise
    immediately. Session and price faults are collected and reported as one
    loud summary so an operator sees the size of the problem, not just the
    first symbol. The reject is deliberate rather than a per-row quarantine:
    a ``complete`` manifest prunes symbols absent from the payload, so
    applying the good half would delete the quarantined half.

    Rows without a ``session`` stamp predate the stamp. They are rejected by
    default because their as-of cannot be verified; ``allow_legacy_session``
    accepts them after the same intrinsic sanity checks (documented fallback).
    """
    if not rows:
        raise LevelsImportError("LevelBook asset is empty")
    today = today or datetime.now(IST).date()
    try:
        as_of_date = datetime.strptime(as_of, "%Y-%m-%d").date()
    except ValueError as exc:
        raise LevelsImportError(f"Asset as_of {as_of!r} is not a YYYY-MM-DD date") from exc
    if as_of_date > today:
        raise LevelsImportError(f"Asset as_of {as_of} is in the future ({today})")

    seen: set[str] = set()
    mismatched: list[str] = []
    implausible: list[str] = []
    legacy: list[str] = []
    for row in rows:
        symbol = str(row.get("symbol") or "").strip().upper()
        payload = row.get("payload")
        if not symbol or not isinstance(payload, dict):
            raise LevelsImportError("LevelBook row is missing symbol/payload")
        if symbol in seen:
            raise LevelsImportError(f"duplicate LevelBook for {symbol}")
        seen.add(symbol)
        if payload.get("symbol") != symbol:
            raise LevelsImportError(f"{symbol}: payload symbol mismatch")
        payload_as_of = str(payload.get("as_of") or "")[:10]
        if payload_as_of != as_of:
            mismatched.append(f"{symbol} payload_as_of={payload_as_of or 'missing'}")
        levels = payload.get("levels")
        if not isinstance(levels, list) or not levels:
            raise LevelsImportError(f"{symbol}: no levels")
        if not isinstance(payload.get("sources"), list):
            raise LevelsImportError(f"{symbol}: sources is not a list")

        session = _row_session(row)
        if session is None:
            legacy.append(symbol)
        elif session != as_of:
            mismatched.append(f"{symbol} session={session}")
        problems = _week52_sanity(_week52_fields(payload, as_of=as_of))
        if problems:
            implausible.append(f"{symbol}: {'; '.join(problems)}")

    sections: list[str] = []
    failed = 0
    if mismatched:
        failed += len(mismatched)
        sections.append(
            f"session/as_of mismatch: {len(mismatched)} ({_sample_details(mismatched)})"
        )
    if implausible:
        failed += len(implausible)
        sections.append(
            f"implausible 52W values: {len(implausible)} ({_sample_details(implausible)})"
        )
    if legacy and not allow_legacy_session:
        failed += len(legacy)
        sections.append(
            f"legacy rows without a session stamp: {len(legacy)} "
            f"({_sample_details(legacy)}) — re-run the compute to stamp the "
            "session, or pass --allow-legacy-session to accept them"
        )
    if sections:
        raise LevelsImportError(
            f"LevelBook asset {as_of} rejected: {failed}/{len(rows)} rows failed "
            "validation\n  " + "\n  ".join(sections)
        )
    return {
        "rows": len(rows),
        "session_verified": len(rows) - len(legacy),
        "legacy_rows": len(legacy),
    }


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def apply_levels_file(
    payload_path: Path,
    manifest_path: Optional[Path] = None,
    *,
    dry_run: bool = False,
    allow_legacy_session: bool = False,
) -> dict[str, Any]:
    """Verify, validate and apply one local asset pair.

    A complete snapshot also prunes symbols that disappeared since the last
    publish; partial/legacy manifests stay upsert-only. Assets whose rows are
    not stamped with the manifest's session are rejected, not applied.
    """
    payload_path = Path(payload_path)
    as_of = None
    source_hash: Optional[str] = None
    manifest: Optional[dict[str, Any]] = None
    expected_symbols: Optional[int] = None
    if manifest_path is not None:
        manifest = _load_manifest(Path(manifest_path))
        as_of = str(manifest.get("as_of") or manifest.get("date") or "")[:10]
        expected_sha = str(manifest.get("sha256") or "")
        if not re.fullmatch(r"[0-9a-fA-F]{64}", expected_sha):
            raise LevelsImportError("Manifest sha256 is not 64 hex characters")
        source_hash = _sha256(payload_path)
        if not hmac.compare_digest(expected_sha.lower(), source_hash):
            raise LevelsImportError("LevelBook payload checksum does not match manifest")
        expected_symbols = manifest.get("symbols")
        if not isinstance(expected_symbols, int) or expected_symbols < 0:
            raise LevelsImportError("Manifest symbols must be a non-negative integer")
    if not as_of:
        match = ASSET_RE.match(payload_path.name)
        if not match:
            raise LevelsImportError("Cannot derive the asset date")
        as_of = match.group(1)

    rows = _load_books(payload_path)
    stats = _validate_books(
        rows, as_of, allow_legacy_session=allow_legacy_session
    )
    if manifest_path is not None and expected_symbols != len(rows):
        raise LevelsImportError(
            f"Manifest symbols {expected_symbols} != payload {len(rows)}"
        )
    # Only a complete snapshot is authoritative for the whole table: a partial
    # or smoke publish (or a legacy manifest without a status) must leave other
    # symbols untouched, so it stays upsert-only.
    prune = (
        manifest is not None
        and str(manifest.get("status") or "").strip().lower() == "complete"
        and expected_symbols == len(rows)
    )
    if dry_run:
        return {
            "status": "dry_run",
            "as_of": as_of,
            "symbols": len(rows),
            "pruned": 0,
            "session_verified": stats["session_verified"],
            "legacy_rows": stats["legacy_rows"],
        }

    if source_hash is None:
        source_hash = _sha256(payload_path)
    applied, pruned = _upsert_rows(rows, as_of, source_hash, prune=prune)
    return {
        "status": "applied",
        "as_of": as_of,
        "symbols": len(rows),
        "applied": applied,
        "pruned": pruned,
        "source_hash": source_hash,
        "session_verified": stats["session_verified"],
        "legacy_rows": stats["legacy_rows"],
    }


def _finite_float(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _non_negative_int(value: Any) -> Optional[int]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if not math.isfinite(number) or number < 0:
        return None
    return int(number)


def _date_only(value: Any) -> Optional[str]:
    if not isinstance(value, str):
        return None
    candidate = value.strip()[:10]
    try:
        datetime.strptime(candidate, "%Y-%m-%d")
    except ValueError:
        return None
    return candidate


def _calendar_days(start_as_of: Any, end_as_of: Any) -> Optional[int]:
    """Whole calendar days between two stamps; the one 52W ``days_ago`` unit.

    Mirrors ``trading.week52.math.calendar_days_between`` without importing the
    trading package (this importer stays stdlib-only for read/dry-run use).
    """
    start = _date_only(start_as_of)
    end = _date_only(end_as_of)
    if start is None or end is None:
        return None
    delta = datetime.strptime(end, "%Y-%m-%d") - datetime.strptime(start, "%Y-%m-%d")
    return max(0, delta.days)


def _level_evidence(level: Optional[dict[str, Any]]) -> dict[str, Any]:
    if level is None:
        return {}
    evidence = level.get("evidence")
    return evidence if isinstance(evidence, dict) else {}


def _level_days_ago(
    level: Optional[dict[str, Any]], *, as_of: Optional[str] = None
) -> Optional[int]:
    """Calendar days since the level's last touch; never trading bars.

    The published ``days_ago`` is already calendar days. When it is absent
    (older assets, the low side), derive the same unit from the delivered
    touch date against the asset as-of instead of falling back to
    ``bars_since_touch``, which would silently mix units.
    """
    evidence = _level_evidence(level)
    value = _non_negative_int(evidence.get("days_ago"))
    if value is not None:
        return value
    return _calendar_days(
        evidence.get("last_touch_as_of"), as_of
    )


def _level_touches(level: Optional[dict[str, Any]]) -> Optional[int]:
    if level is None:
        return None
    evidence = _level_evidence(level)
    value = _non_negative_int(evidence.get("touch_count"))
    if value is None:
        value = _non_negative_int(level.get("touches"))
    return value


def _level_last_touch(level: Optional[dict[str, Any]]) -> Optional[str]:
    return _date_only(_level_evidence(level).get("last_touch_as_of"))


def _week52_fields(payload: dict[str, Any], *, as_of: Optional[str] = None) -> dict[str, Any]:
    """Extract the 52W summary; None where the payload has no usable value.

    ``days_ago_52w`` / ``low_days_ago_52w`` are calendar days (one unit), never
    trading bars; see ``_level_days_ago``.
    """
    high_level = None
    low_level = None
    for level in payload.get("levels") or []:
        if not isinstance(level, dict):
            continue
        if level.get("source") != "week52" or level.get("geometry") != "horizontal":
            continue
        evidence = level.get("evidence")
        role = evidence.get("role") if isinstance(evidence, dict) else None
        if role == "52w_high" and high_level is None:
            high_level = level
        elif role == "52w_low" and low_level is None:
            low_level = level

    high_days = _level_days_ago(high_level, as_of=as_of)
    return {
        "high_52w": _finite_float(high_level.get("price")) if high_level else None,
        "low_52w": _finite_float(low_level.get("price")) if low_level else None,
        "close_52w": _finite_float(payload.get("spot")),
        # ``days_ago_52w`` stays the high-side alias for older readers.
        "days_ago_52w": high_days,
        "low_days_ago_52w": _level_days_ago(low_level, as_of=as_of),
        "high_touches_52w": _level_touches(high_level),
        "low_touches_52w": _level_touches(low_level),
        "high_last_touch_52w": _level_last_touch(high_level),
        "low_last_touch_52w": _level_last_touch(low_level),
    }


def _upsert_rows(
    rows: list[dict[str, Any]],
    as_of: str,
    source_hash: str,
    *,
    prune: bool = False,
) -> tuple[int, int]:
    from db.database import SessionLocal
    from db.models.level_book import StockLevelBook

    now = datetime.now(IST).replace(tzinfo=None)
    session = SessionLocal()
    try:
        incoming_symbols = {str(row["symbol"]).strip().upper() for row in rows}
        pruned = 0
        if prune:
            pruned = (
                session.query(StockLevelBook)
                .filter(~StockLevelBook.symbol.in_(incoming_symbols))
                .delete(synchronize_session=False)
            )
        existing = {
            (row.symbol, row.timeframe): row
            for row in session.query(StockLevelBook).all()
        }
        updates: list[dict[str, Any]] = []
        inserts: list[dict[str, Any]] = []
        for row in rows:
            payload = row["payload"]
            symbol = str(row["symbol"]).strip().upper()
            timeframe = str(payload.get("timeframe") or "1D")
            mapping = {
                "symbol": symbol,
                "timeframe": timeframe,
                "as_of": as_of,
                "schema_version": int(payload.get("schema_version") or 1),
                "spot": payload.get("spot"),
                "candle_count": payload.get("candle_count"),
                "sources_json": json.dumps(payload.get("sources") or [], separators=(",", ":")),
                "levels_json": json.dumps(payload.get("levels") or [], separators=(",", ":")),
                "source_hash": source_hash,
                "computed_at": now,
                "updated_at": now,
                **_week52_fields(payload, as_of=as_of),
            }
            if (symbol, timeframe) in existing:
                updates.append(mapping)
            else:
                inserts.append(mapping)
        if updates:
            session.bulk_update_mappings(StockLevelBook, updates)
        if inserts:
            session.bulk_insert_mappings(StockLevelBook, inserts)
        session.commit()
        return len(updates) + len(inserts), pruned
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


def sync_latest_levels(
    *,
    token: Optional[str] = None,
    repo: str = DEFAULT_REPO,
    api_url: str = DEFAULT_API_URL,
    dry_run: bool = False,
    allow_legacy_session: bool = False,
) -> dict[str, Any]:
    """Fetch and apply the newest published LevelBook asset that validates.

    A rejected newest asset (stale session, bad rows, bad checksum) must not
    shadow an older valid one forever, so candidates are tried newest-first
    with each rejection logged loudly. Only an all-rejected set is an error.
    """
    candidates = latest_levels_asset_candidates(
        repo=repo, token=token, api_url=api_url
    )
    if not candidates:
        return {"status": "none"}
    current = None
    try:
        from db.database import SessionLocal
        from db.models.level_book import StockLevelBook

        session = SessionLocal()
        try:
            current = session.query(StockLevelBook).order_by(StockLevelBook.as_of.desc()).first()
        finally:
            session.close()
    except Exception:
        pass

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    rejected: list[tuple[str, str]] = []
    for pair in candidates:
        as_of = pair["as_of"]
        manifest_path = CACHE_DIR / str(pair["manifest"]["name"])
        payload_path = CACHE_DIR / str(pair["payload"]["name"])
        try:
            _download(str(pair["manifest"]["browser_download_url"]), manifest_path, token)
            manifest = _load_manifest(manifest_path)
            expected_sha = str(manifest.get("sha256") or "")
            if current is not None:
                if current.as_of > as_of:
                    return {"status": "current", "as_of": current.as_of}
                if (
                    current.as_of == as_of
                    and expected_sha
                    and current.source_hash == expected_sha
                ):
                    return {"status": "current", "as_of": current.as_of}
            _download(str(pair["payload"]["browser_download_url"]), payload_path, token)
            result = apply_levels_file(
                payload_path,
                manifest_path,
                dry_run=dry_run,
                allow_legacy_session=allow_legacy_session,
            )
            if rejected:
                result = {
                    **result,
                    "rejected": [
                        {"as_of": rejected_as_of, "reason": reason}
                        for rejected_as_of, reason in rejected
                    ],
                }
            return result
        except LevelsImportError as exc:
            reason = str(exc)
            rejected.append((as_of, reason))
            print(
                f"[Levels Import] asset {as_of} rejected: {reason}\n"
                "[Levels Import] falling back to the next older published asset",
                file=sys.stderr,
            )
        finally:
            if not dry_run:
                for path in (payload_path, manifest_path):
                    try:
                        path.unlink()
                    except OSError:
                        pass
    detail = "\n  ".join(
        f"{as_of}: {reason}" for as_of, reason in rejected[:DETAIL_CAP]
    )
    if len(rejected) > DETAIL_CAP:
        detail += f"\n  … (+{len(rejected) - DETAIL_CAP} more)"
    raise LevelsImportError(
        f"Every published LevelBook asset was rejected ({len(rejected)}); "
        f"nothing was applied:\n  {detail}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Import the latest LevelBook release asset")
    parser.add_argument("--latest", action="store_true", help="Use the newest release asset")
    parser.add_argument("--path", type=Path, help="Local levels-YYYY-MM-DD.jsonl.gz")
    parser.add_argument("--manifest", type=Path, help="Local levels-YYYY-MM-DD.json manifest")
    parser.add_argument("--repo", default=DEFAULT_REPO)
    parser.add_argument("--api-url", default=DEFAULT_API_URL)
    parser.add_argument("--token", default=os.getenv("GITHUB_TOKEN") or os.getenv("GH_TOKEN"))
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--allow-legacy-session",
        action="store_true",
        help=(
            "Accept rows that predate the session stamp after the intrinsic "
            "sanity checks (their as-of cannot be verified)"
        ),
    )
    args = parser.parse_args()

    try:
        if args.path:
            result = apply_levels_file(
                args.path,
                args.manifest,
                dry_run=args.dry_run,
                allow_legacy_session=args.allow_legacy_session,
            )
        elif args.latest:
            result = sync_latest_levels(
                token=args.token,
                repo=args.repo,
                api_url=args.api_url,
                dry_run=args.dry_run,
                allow_legacy_session=args.allow_legacy_session,
            )
        else:
            parser.error("use --path or --latest")
            return
    except LevelsImportError as exc:
        detail = str(exc)
        if args.token:
            detail = detail.replace(args.token, "[REDACTED]")
        print(f"Levels import failed: {detail}", file=sys.stderr)
        raise SystemExit(1)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
