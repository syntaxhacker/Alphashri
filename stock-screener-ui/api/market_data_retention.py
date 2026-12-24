"""Bounded retention for recorded market data under ``experiments/data``.

The recorders write append-only JSONL per session/contract (order flow
prints + book snapshots, option chain10s/greeks/tape/snapshots, NIFTY
tape/snapshots/wall events/arming/futures, SENSEX futures, breadth
history). Nothing ever deleted them, so the tree grows by one session per
trading day per stream, forever.

This mirrors the candle-cache policy in ``chart_patterns/candles.py``
(``prune_cache``): an age cap and a size cap, both env-tunable, enforced
oldest-mtime-first on a throttled scan after a write, best effort (never
raises), and a grace window so a file a concurrent reader/writer holds is
never unlinked out from under it.

Only files under :data:`RETENTION_ROOTS` - an explicit allowlist of
recording streams - can ever be deleted. Source data, the SQLite DB,
trade journals, the report archive, pattern images and every cache
outside this list are never touched. The size cap additionally keeps the
newest file of each leaf directory (the latest session of each symbol),
so a tight byte budget cannot erase a stream's most recent recording;
the age cap is the explicit retention window and may still evict it.

Env knobs (``0`` disables the corresponding cap):

- ``MARKET_DATA_RETENTION_MAX_AGE_DAYS`` (default 90)
- ``MARKET_DATA_RETENTION_MAX_BYTES`` (default 10 GiB)
- ``MARKET_DATA_RETENTION_INTERVAL_SECONDS`` (default 3600)
"""

from __future__ import annotations

import logging
import os
import threading
import time
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

#: Recorded market-data root. Tests monkeypatch this to ``tmp_path``
#: (same seam as ``options_recorder.DATA_ROOT``).
DATA_ROOT = Path(__file__).resolve().parent.parent / "experiments" / "data"

#: Recording streams whose files this policy may ever delete. Everything
#: else under ``experiments/data`` (caches, journals, reports archive) is
#: out of scope by construction.
RETENTION_ROOTS: tuple[str, ...] = (
    "orderflow",
    "options_chain10s",
    "options_chain10s_greeks",
    "options_tape",
    "options_snapshots",
    "nifty_tape",
    "nifty_snapshots",
    "nifty_wall_events",
    "nifty_breadth",
    "nifty_arming",
    "nifty_futures",
    "sensex_futures",
)


def _env_number(name: str, default: float) -> float:
    """Env override for a policy knob; garbage falls back to default."""
    try:
        return float(os.environ.get(name, default))
    except (TypeError, ValueError):
        return float(default)


#: Age cap in days (mtime): recordings untouched for longer are evicted.
MAX_AGE_DAYS = _env_number("MARKET_DATA_RETENTION_MAX_AGE_DAYS", 90.0)
#: Size cap for the whole allowlisted tree.
MAX_BYTES = int(_env_number("MARKET_DATA_RETENTION_MAX_BYTES", 10 * 1024**3))
#: Minimum seconds between two prune scans (writes happen per tick).
PRUNE_INTERVAL_SECONDS = _env_number("MARKET_DATA_RETENTION_INTERVAL_SECONDS", 3600.0)
#: Files modified more recently than this are never evicted: a recorder or
#: reader may hold them right now. One hour covers an active session.
_GRACE_SECONDS = 3600.0

_LOCK = threading.Lock()
_last_prune_monotonic = 0.0


def _monotonic() -> float:
    """``time.monotonic()`` behind a seam so tests can pin the clock."""
    return time.monotonic()


def _recording_parts(path: Path) -> Optional[tuple[str, ...]]:
    """Parts of ``path`` relative to :data:`DATA_ROOT`, or None if outside."""
    try:
        rel = Path(path).resolve().relative_to(DATA_ROOT.resolve())
    except (ValueError, OSError):
        return None
    return rel.parts


def _entries() -> list[dict]:
    """Regular files under the allowlisted roots (symlinks never followed)."""
    out: list[dict] = []
    for name in RETENTION_ROOTS:
        root = DATA_ROOT / name
        if not root.is_dir() or root.is_symlink():
            continue
        for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
            dirnames[:] = [
                d for d in dirnames if not (Path(dirpath) / d).is_symlink()
            ]
            for filename in filenames:
                path = Path(dirpath) / filename
                try:
                    if path.is_symlink():
                        continue
                    st = path.stat()
                except OSError:
                    continue
                out.append(
                    {
                        "path": path,
                        "size": int(st.st_size),
                        "mtime": float(st.st_mtime),
                    }
                )
    return out


def retention_stats(now: Optional[float] = None) -> dict:
    """Footprint of the allowlisted tree: files, bytes and age extremes."""
    now_ts = time.time() if now is None else float(now)
    entries = _entries()
    mtimes = [entry["mtime"] for entry in entries]
    return {
        "files": len(entries),
        "bytes": sum(entry["size"] for entry in entries),
        "oldest_age_seconds": round(now_ts - min(mtimes), 1) if mtimes else None,
        "newest_age_seconds": round(now_ts - max(mtimes), 1) if mtimes else None,
    }


def prune_recordings(
    keep: Optional[Path] = None,
    *,
    force: bool = False,
    now: Optional[float] = None,
) -> dict:
    """Enforce the age/size caps on the recorded tree; returns prune stats.

    Throttled by :data:`PRUNE_INTERVAL_SECONDS` unless ``force`` (the test
    seam, with ``now`` pinning the clock). Files are evicted oldest mtime
    first until both :data:`MAX_AGE_DAYS` and :data:`MAX_BYTES` hold.
    ``keep`` - the file just written - and anything modified inside the
    grace window are never deleted; the size cap additionally never deletes
    the newest file of a leaf directory, so it cannot empty a stream. The
    age cap is the explicit retention window and may evict that last file
    once it is past the window. Best effort: never raises.

    Returns ``{"removed_files", "freed_bytes", "remaining_files",
    "remaining_bytes", "skipped"}`` (``skipped`` is True when throttled and
    ``"disabled"`` when both caps are off).
    """
    global _last_prune_monotonic
    stats = {
        "removed_files": 0,
        "freed_bytes": 0,
        "remaining_files": 0,
        "remaining_bytes": 0,
        "skipped": False,
    }
    try:
        max_age = max(0.0, float(MAX_AGE_DAYS)) * 86400.0
        max_bytes = max(0, int(MAX_BYTES))
        if max_age <= 0 and max_bytes <= 0:
            current = retention_stats(now)
            stats["remaining_files"] = current["files"]
            stats["remaining_bytes"] = current["bytes"]
            stats["skipped"] = "disabled"
            return stats
        now_ts = time.time() if now is None else float(now)
        with _LOCK:
            mono = _monotonic()
            interval = max(0.0, float(PRUNE_INTERVAL_SECONDS))
            if not force and mono - _last_prune_monotonic < interval:
                stats["skipped"] = True
                return stats
            _last_prune_monotonic = mono

            entries = _entries()
            protected: set[Path] = set()
            if keep is not None:
                protected.add(Path(keep))

            removed_paths: set[Path] = set()

            def _remove(entry: dict) -> None:
                path = entry["path"]
                try:
                    size = path.stat().st_size
                except OSError:
                    size = 0
                try:
                    path.unlink()
                except OSError:
                    return
                removed_paths.add(path)
                stats["removed_files"] += 1
                stats["freed_bytes"] += size

            grace_cutoff = now_ts - _GRACE_SECONDS
            age_cutoff = now_ts - max_age if max_age > 0 else None
            survivors: list[dict] = []
            for entry in entries:
                if entry["path"] in protected or entry["mtime"] > grace_cutoff:
                    survivors.append(entry)
                    continue
                if age_cutoff is not None and entry["mtime"] < age_cutoff:
                    _remove(entry)
                else:
                    survivors.append(entry)

            # The latest session of every symbol/stream survives the *size*
            # cap (it may still age out above): a tight byte budget must not
            # erase the only recent recording of a stream.
            newest_by_dir: dict[str, dict] = {}
            for entry in survivors:
                key = str(entry["path"].parent)
                best = newest_by_dir.get(key)
                if best is None or entry["mtime"] > best["mtime"]:
                    newest_by_dir[key] = entry
            newest_paths = {entry["path"] for entry in newest_by_dir.values()}

            total = sum(entry["size"] for entry in survivors)
            if max_bytes > 0 and total > max_bytes:
                for entry in sorted(
                    survivors, key=lambda item: (item["mtime"], str(item["path"]))
                ):
                    if total <= max_bytes:
                        break
                    if (
                        entry["path"] in protected
                        or entry["path"] in newest_paths
                        or entry["mtime"] > grace_cutoff
                    ):
                        continue
                    _remove(entry)
                    total -= entry["size"]

            remaining = [
                entry for entry in survivors if entry["path"] not in removed_paths
            ]
            stats["remaining_files"] = len(remaining)
            stats["remaining_bytes"] = sum(entry["size"] for entry in remaining)
    except Exception:  # noqa: BLE001 - retention must never break a recorder
        logger.warning("market data retention prune failed", exc_info=True)
    return stats


def maybe_prune(path: Optional[Path]) -> Optional[dict]:
    """Prune after a recorder write at ``path``; no-op outside the tree.

    A write outside the allowlisted recording tree (tests redirect the
    recorders to ``tmp_path``) never triggers a scan, so unit tests cannot
    touch real recordings. Fully fail-soft: returns None instead of raising.
    """
    if path is None:
        return None
    parts = _recording_parts(Path(path))
    if not parts or parts[0] not in RETENTION_ROOTS:
        return None
    try:
        return prune_recordings(keep=Path(path))
    except Exception:  # noqa: BLE001 - a recorder must never die for this
        return None


__all__ = [
    "DATA_ROOT",
    "RETENTION_ROOTS",
    "MAX_AGE_DAYS",
    "MAX_BYTES",
    "PRUNE_INTERVAL_SECONDS",
    "maybe_prune",
    "prune_recordings",
    "retention_stats",
]
