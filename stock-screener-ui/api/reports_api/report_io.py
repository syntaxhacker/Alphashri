"""Shared JSONL file readers and symbol validation for the Index Report.

Every report reader consumes the same newline-delimited JSON contract: skip
blank lines, malformed JSON and non-object rows, and return ``[]`` instead of
raising when the file is missing or unreadable. Centralised here so the tape,
chain, breadth, futures and wall-event readers cannot drift apart.

A symbol that reaches a report reader ends up inside a filesystem path, so the
charset is enforced rather than trusted: ``..`` / ``/`` / whitespace can never
escape the data root.
"""

from __future__ import annotations

import json
import os
import re
import threading
from pathlib import Path
from typing import Callable

from fastapi import HTTPException

#: Underlying names seen in F&O: RELIANCE, BAJAJ-AUTO, M&M, NIFTYNXT50.
_SYMBOL_RE = re.compile(r"^[A-Z0-9][A-Z0-9&_-]{0,23}$")

#: Parsed day files are reused across polls of the Index Report, but a day file
#: can be several MB and its parsed rows are ~7x the source bytes. Cache only
#: source files up to ``_CACHE_MAX_FILE_BYTES`` and keep the summed source size
#: under ``_CACHE_MAX_TOTAL_BYTES`` so the retained rows stay bounded (the tape
#: readers have their own, larger caches).
_CACHE_MAX_ENTRIES = 8
_CACHE_MAX_FILE_BYTES = 6 * 1024 * 1024
_CACHE_MAX_TOTAL_BYTES = 8 * 1024 * 1024
#: key -> (stamp, source_bytes, parsed rows). Stamp is (mtime_ns, size, ino,
#: ctime_ns): an append changes size/mtime, an atomic replace changes ino, and
#: a rewrite that preserved mtime still moves ctime.
_READ_CACHE: dict[str, tuple[tuple[int, int, int, int], int, tuple[dict, ...]]] = {}
_READ_CACHE_LOCK = threading.Lock()


def clear_jsonl_cache() -> None:
    """Drop every cached parse (tests and explicit cache resets)."""
    with _READ_CACHE_LOCK:
        _READ_CACHE.clear()


def _parse_jsonl(
    path: Path,
    predicate: Callable[[dict], bool] | None = None,
    *,
    strict: bool = False,
) -> list[dict]:
    """The uncached reader: one streaming pass over ``path``.

    ``strict`` re-raises an I/O error instead of returning ``[]``, so the
    cache can tell "read failed" from "file is empty" and skip storing the
    former.
    """
    out: list[dict] = []
    try:
        with open(path) as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except (json.JSONDecodeError, ValueError):
                    continue
                if isinstance(row, dict) and (predicate is None or predicate(row)):
                    out.append(row)
    except OSError:
        if strict:
            raise
    return out


def _cached_rows(path: Path) -> tuple[dict, ...] | None:
    """Cached unfiltered rows for ``path``, or ``None`` when not cacheable.

    Raises ``OSError`` when the file can be statted but not read: an unreadable
    file must never be cached as "empty" (that would serve ``[]`` until the
    stamp changes, even after the file becomes readable again). Callers keep
    the public "[] on I/O error" contract and retry on the next call.
    """
    try:
        st = path.stat()
    except OSError:
        return None
    if st.st_size <= 0 or st.st_size > _CACHE_MAX_FILE_BYTES:
        return None
    key = os.path.abspath(path)
    stamp = (st.st_mtime_ns, st.st_size, st.st_ino, st.st_ctime_ns)
    with _READ_CACHE_LOCK:
        entry = _READ_CACHE.get(key)
        if entry is not None and entry[0] == stamp:
            _READ_CACHE[key] = _READ_CACHE.pop(key)  # LRU: refresh recency
            return entry[2]
    # Parse outside the lock: a cold read of one file never blocks another; two
    # concurrent cold reads of the same file may both parse, last write wins.
    # strict: an OSError propagates and nothing is cached for this stamp.
    rows = tuple(_parse_jsonl(path, strict=True))
    with _READ_CACHE_LOCK:
        _READ_CACHE.pop(key, None)
        _READ_CACHE[key] = (stamp, st.st_size, rows)
        total = sum(entry[1] for entry in _READ_CACHE.values())
        while (
            len(_READ_CACHE) > 1
            and (len(_READ_CACHE) > _CACHE_MAX_ENTRIES or total > _CACHE_MAX_TOTAL_BYTES)
        ):
            oldest = next(iter(_READ_CACHE))
            total -= _READ_CACHE.pop(oldest)[1]
    return rows


def read_jsonl(
    path: Path, predicate: Callable[[dict], bool] | None = None
) -> list[dict]:
    """Every parseable object in ``path`` (oldest first); ``[]`` on I/O error.

    Blank lines, malformed JSON and non-dict rows are skipped. When ``predicate``
    is given, only rows for which it is truthy are kept.

    Repeated reads of an unchanged file reuse the parsed rows (bounded,
    stamp-validated cache); each call still gets fresh top-level dicts, so a
    caller -- or ``predicate`` -- may mutate what it gets back without
    corrupting the cache. Nested values are shared and must be treated as
    read-only.
    """
    try:
        cached = _cached_rows(path)
    except OSError:
        # Unreadable file: same public "[] on I/O error" contract, but nothing
        # was cached, so the next call retries instead of serving [] forever.
        return []
    if cached is None:
        return _parse_jsonl(path, predicate)
    out: list[dict] = []
    for cached_row in cached:
        row = dict(cached_row)
        if predicate is None or predicate(row):
            out.append(row)
    return out


def read_jsonl_tail(
    path: Path,
    max_bytes: int = 1_500_000,
    predicate: Callable[[dict], bool] | None = None,
) -> list[dict]:
    """Last ``max_bytes`` of a growing JSONL file, parsed (oldest first).

    The first line of a tail read is almost always partial, so it is dropped
    unless the read started at byte 0. Malformed / non-dict rows are skipped and
    ``predicate`` (when given) filters the surviving rows. Never raises.
    """
    try:
        with open(path, "rb") as fh:
            fh.seek(0, os.SEEK_END)
            size = fh.tell()
            start = max(0, size - max_bytes)
            fh.seek(start)
            data = fh.read()
    except OSError:
        return []
    lines = data.split(b"\n")
    if start > 0:
        lines = lines[1:]
    out: list[dict] = []
    for raw in lines:
        raw = raw.strip()
        if not raw:
            continue
        try:
            row = json.loads(raw)
        except (json.JSONDecodeError, ValueError):
            continue
        if isinstance(row, dict) and (predicate is None or predicate(row)):
            out.append(row)
    return out


def symbol_or_400(underlying: str, *, noun: str = "symbol") -> str:
    """Upper-cased, path-safe underlying symbol or an HTTP 400.

    ``noun`` selects the error wording: the simulator says 'symbol', the
    options-history routes say 'underlying'.
    """
    symbol = str(underlying or "").strip().upper()
    if not _SYMBOL_RE.match(symbol):
        raise HTTPException(
            status_code=400,
            detail=f"bad {noun}: {underlying!r}, want a symbol like NIFTY/RELIANCE",
        )
    return symbol
