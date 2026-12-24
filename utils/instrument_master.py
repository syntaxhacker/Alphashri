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
#: Versions being parsed right now, keyed like ``_ENTRIES``.  The first caller
#: for a key decodes outside the lock; the rest wait for it instead of each
#: decoding the same ~48 MB file, and readers of an already-cached version
#: never touch this.
_INFLIGHT: dict[tuple[str, int, int], threading.Event] = {}


class _Entry:
    """Parsed rows for one file version plus lazily built consumer views."""

    __slots__ = ("rows", "views")

    def __init__(self, rows: list):
        self.rows = rows
        self.views: dict[str, object] = {}


class _ValuePool:
    """Share repeated string values while the master is decoded.

    ``json.load`` allocates a fresh object for every value occurrence, so the
    ~48 MB master became ~1.16 M string objects (~58 MB) even though only
    ~285 K are distinct and the repeated ones (``"NSE_EQ"`` 91 K times,
    exchange, underlying keys, ...) carry ~42 MB of duplicates.  Values are
    immutable and the rows are shared read-only, so equal values can be the
    same object.  The pool is only needed during the decode: every shared
    value stays referenced by its rows, and the singleton map is dropped at
    :meth:`finish` instead of pinning ~250 K unique strings.
    """

    __slots__ = ("_seen", "_shared", "shared")

    def __init__(self):
        self._seen: dict[str, str] = {}
        self._shared: dict[str, str] = {}
        self.shared = 0

    def __call__(self, row: dict) -> dict:
        shared = self._shared
        seen = self._seen
        for key, value in row.items():
            if type(value) is not str:
                continue
            canon = shared.get(value)
            if canon is not None:
                row[key] = canon
                self.shared += 1
            elif value in seen:
                canon = seen.pop(value)
                shared[value] = canon
                row[key] = canon
                self.shared += 1
            else:
                seen[value] = value
        return row

    def finish(self) -> None:
        # Singletons are owned by their row already; repeated values are
        # owned by every row that shares them.  Neither map needs to outlive
        # the decode.
        self._seen.clear()
        self._shared.clear()


def _resolved(path) -> Path:
    return Path(path if path is not None else DEFAULT_INSTRUMENT_PATH).resolve()


def _entry(path, strict: bool = False) -> "_Entry | None":
    """Return the cached entry for ``path``, parsing it once if needed.

    The JSON decode runs outside ``_LOCK``: one caller per file version parses
    while the others wait on that version's in-flight event, so a slow parse
    never blocks readers of an already-cached version and never runs twice.
    ``strict`` re-raises read/parse errors (for callers that had their own
    error branch) instead of reporting the file as unavailable.
    """
    resolved = _resolved(path)
    try:
        stat = resolved.stat()
    except OSError:
        return None

    key = (str(resolved), stat.st_mtime_ns, stat.st_size)
    while True:
        with _LOCK:
            entry = _ENTRIES.get(key)
            if entry is not None:
                return entry
            inflight = _INFLIGHT.get(key)
            if inflight is None:
                inflight = threading.Event()
                _INFLIGHT[key] = inflight
                break  # this caller owns the parse; the rest wait below
        # Never hold the lock while waiting for (or doing) the decode.
        inflight.wait()
        # The owner either published the entry or failed without caching; a
        # failure leaves the next waiter free to retry.

    try:
        try:
            pool = _ValuePool()
            with open(resolved, encoding="utf-8") as fh:
                rows = json.load(fh, object_hook=pool)
            pool.finish()
        except (OSError, ValueError):
            if strict:
                raise
            return None
        if not isinstance(rows, list):
            if strict:
                raise ValueError(f"instrument master is not a JSON list: {resolved}")
            return None

        entry = _Entry(rows)
        with _LOCK:
            # Keep only the newest version of this path: the file is huge and
            # old versions must not pin memory for the process lifetime.  A
            # stale parse that finishes late must not evict a newer entry.
            for old_key in [
                k
                for k in _ENTRIES
                if k[0] == key[0] and k != key and k[1] <= key[1]
            ]:
                _ENTRIES.pop(old_key, None)
            _ENTRIES[key] = entry
        return entry
    finally:
        with _LOCK:
            if _INFLIGHT.get(key) is inflight:
                del _INFLIGHT[key]
        inflight.set()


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
