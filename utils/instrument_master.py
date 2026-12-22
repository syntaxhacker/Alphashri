"""One process-wide parse of the NSE instrument master.

``upstox_trader/config_and_utils/nse_instruments.json`` is ~48 MB.  Several
modules used to parse it independently (each with its own cache or none), so a
single process paid for the same JSON decode many times.  This module owns the
only decode: a thread-safe cache keyed on ``(resolved path, mtime_ns, size)``
hands the same read-only row list to every consumer, and consumers build their
own projections through :func:`get_view` (built once per file version).

Contract
--------
- Returned rows and views are shared: callers must treat them as read-only
  (copy before mutating).
- A missing/unreadable/non-list file is never cached: callers get ``[]`` and
  the next call re-checks the filesystem.
- A changed file (mtime or size) invalidates the old entry; only the newest
  version per path is kept so memory does not grow with every refresh.
"""

from __future__ import annotations

import json
import threading
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_INSTRUMENT_PATH = (
    _REPO_ROOT / "upstox_trader" / "config_and_utils" / "nse_instruments.json"
)

_LOCK = threading.Lock()
_ENTRIES: dict[tuple[str, int, int], "_Entry"] = {}


class _Entry:
    """Parsed rows for one file version plus lazily built consumer views."""

    __slots__ = ("rows", "views")

    def __init__(self, rows: list):
        self.rows = rows
        self.views: dict[str, object] = {}


def _resolved(path) -> Path:
    return Path(path if path is not None else DEFAULT_INSTRUMENT_PATH).resolve()


def _entry(path, strict: bool = False) -> "_Entry | None":
    """Return the cached entry for ``path``, parsing it once if needed.

    ``strict`` re-raises read/parse errors (for callers that had their own
    error branch) instead of reporting the file as unavailable.
    """
    resolved = _resolved(path)
    try:
        stat = resolved.stat()
    except OSError:
        return None

    key = (str(resolved), stat.st_mtime_ns, stat.st_size)
    with _LOCK:
        entry = _ENTRIES.get(key)
        if entry is not None:
            return entry

        try:
            with open(resolved, encoding="utf-8") as fh:
                rows = json.load(fh)
        except (OSError, ValueError):
            if strict:
                raise
            return None
        if not isinstance(rows, list):
            if strict:
                raise ValueError(f"instrument master is not a JSON list: {resolved}")
            return None

        entry = _Entry(rows)
        # Keep only the newest version of this path: the file is huge and old
        # versions must not pin memory for the process lifetime.
        for old_key in [k for k in _ENTRIES if k[0] == key[0]]:
            _ENTRIES.pop(old_key, None)
        _ENTRIES[key] = entry
        return entry


def load_instruments(path=None, strict: bool = False) -> list:
    """Return the shared parsed row list (read-only) or ``[]`` if unavailable."""
    entry = _entry(path, strict=strict)
    return entry.rows if entry is not None else []


def get_view(path, name: str, builder):
    """Return a cached derived view for the master at ``path``.

    ``builder(rows)`` runs at most once per file version; the returned object is
    shared and must be treated as read-only.  Returns ``None`` when the master
    file is unavailable (so callers can keep their existing "no file" branch).
    """
    entry = _entry(path)
    if entry is None:
        return None
    with _LOCK:
        if name not in entry.views:
            entry.views[name] = builder(entry.rows)
        return entry.views[name]


def _build_symbol_index(rows: list) -> dict:
    by_symbol: dict = {}
    for inst in rows:
        if not isinstance(inst, dict):
            continue
        try:
            by_symbol.setdefault(inst.get("trading_symbol"), []).append(inst)
        except TypeError:
            # An unhashable symbol can never equal a string lookup key.
            pass
    return by_symbol


def _build_symbol_to_instrument_key(rows: list) -> dict:
    by_symbol: dict[str, str] = {}
    for item in rows:
        if not isinstance(item, dict):
            continue
        sym = item.get("trading_symbol")
        if not sym:
            continue
        if "instrument_key" in item:
            by_symbol[sym] = item["instrument_key"]
    return by_symbol


def symbol_index(path=None) -> dict:
    """``trading_symbol -> [instrument rows]`` (shared, read-only)."""
    return get_view(path, "symbol_index", _build_symbol_index) or {}


def symbol_to_instrument_key(path=None) -> dict:
    """``trading_symbol -> instrument_key`` (last row wins, shared, read-only)."""
    return get_view(path, "symbol_to_instrument_key", _build_symbol_to_instrument_key) or {}


def clear_cache() -> None:
    """Drop every cached master (tests and explicit refresh paths)."""
    with _LOCK:
        _ENTRIES.clear()
