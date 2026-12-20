"""Upstox Global Instruments (indices/indicators) loader and name lookup.

The exchange file is a gzipped JSON array of ``GLOBAL_INDEX`` and
``GLOBAL_INDICATOR`` records. Each record carries ``instrument_key``,
``trading_symbol``, ``name``, ``exchange`` (``GLOBAL``), ``latency`` and the
session fields (``start_time``/``end_time``/``week_days``). Keys are never
hardcoded here: they are read from the file so a renamed or re-keyed instrument
is picked up on the next download.

The parsed array is cached in memory for the process lifetime and written to a
local JSON copy under ``experiments/data/`` (git-ignored). If the download
fails, the local copy is used instead.
"""
from __future__ import annotations

import gzip
import json
import logging
import os
import tempfile
import threading
from pathlib import Path
from typing import Optional
from urllib.request import Request, urlopen

logger = logging.getLogger(__name__)

GLOBAL_INSTRUMENTS_URL = (
    "https://assets.upstox.com/market-quote/instruments/exchange/global.json.gz"
)

#: Cloudflare rejects urllib's default User-Agent; send a browser-like one.
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

#: Local copy used when the network is unavailable. ``experiments/data`` is
#: git-ignored, so the cache never shows up as a source change.
CACHE_PATH = (
    Path(__file__).resolve().parent.parent
    / "experiments"
    / "data"
    / "global_instruments.json"
)

DOWNLOAD_TIMEOUT_SECONDS = 30.0

_lock = threading.Lock()
_records: Optional[list[dict]] = None
_index: Optional[dict[str, dict]] = None


def _normalise(value: object) -> str:
    """Case/whitespace-insensitive lookup token."""
    return " ".join(str(value or "").split()).casefold()


def _build_index(records: list[dict]) -> dict[str, dict]:
    """Map normalised ``name`` and ``trading_symbol`` to their record.

    Trading symbols are added last so an exact ticker wins over another
    record's display name when both normalise to the same token.
    """
    index: dict[str, dict] = {}
    for record in records:
        token = _normalise(record.get("name"))
        if token:
            index.setdefault(token, record)
    for record in records:
        token = _normalise(record.get("trading_symbol"))
        if token:
            index[token] = record
    return index


def _fetch_global_instruments_bytes(
    url: str = GLOBAL_INSTRUMENTS_URL,
    timeout: float = DOWNLOAD_TIMEOUT_SECONDS,
) -> bytes:
    request = Request(url, headers={"User-Agent": USER_AGENT})
    with urlopen(request, timeout=timeout) as response:  # noqa: S310 - fixed https URL
        return response.read()


def _parse_global_instruments(raw: bytes | str) -> list[dict]:
    if isinstance(raw, str):
        raw = raw.encode("utf-8")
    payload = json.loads(gzip.decompress(raw))
    if not isinstance(payload, list):
        raise ValueError("global instruments payload is not a JSON array")
    return [item for item in payload if isinstance(item, dict)]


def _download_global_instruments() -> list[dict]:
    return _parse_global_instruments(_fetch_global_instruments_bytes())


def _read_cache() -> Optional[list[dict]]:
    try:
        with CACHE_PATH.open(encoding="utf-8") as handle:
            payload = json.load(handle)
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as exc:
        logger.warning("Could not read global instruments cache %s: %s", CACHE_PATH, exc)
        return None
    if not isinstance(payload, list):
        return None
    return [item for item in payload if isinstance(item, dict)]


def _write_cache(records: list[dict]) -> None:
    try:
        CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(
            dir=str(CACHE_PATH.parent), prefix=".global-instruments-", suffix=".tmp"
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(records, handle, ensure_ascii=False)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(tmp_name, CACHE_PATH)
        except BaseException:
            Path(tmp_name).unlink(missing_ok=True)
            raise
    except OSError as exc:
        logger.warning("Could not write global instruments cache %s: %s", CACHE_PATH, exc)


def _reset_cache() -> None:
    """Drop the in-memory cache (tests and callers that change ``CACHE_PATH``)."""
    global _records, _index
    with _lock:
        _records = None
        _index = None


def load_global_instruments() -> list[dict]:
    """Return the global instruments records, downloading them at most once.

    A failed download falls back to the local cached copy. If neither is
    available the result is ``[]`` and nothing is latched, so a later call can
    retry instead of being stuck empty for the process lifetime.
    """
    global _records, _index

    if _records is not None:
        return list(_records)

    with _lock:
        if _records is not None:
            return list(_records)

        try:
            records = _download_global_instruments()
        except Exception as exc:  # network/parse failure: use the local copy
            logger.warning(
                "Failed to download global instruments from %s (%s); "
                "falling back to %s",
                GLOBAL_INSTRUMENTS_URL,
                exc,
                CACHE_PATH,
            )
            cached = _read_cache()
            if cached is None:
                return []
            records = cached
        else:
            if records:
                _write_cache(records)

        _records = records
        _index = _build_index(records)
        return list(records)


def global_instrument(name: str) -> Optional[dict]:
    """Return the record whose ``trading_symbol`` or ``name`` matches ``name``.

    Matching ignores case and repeated whitespace. The record is returned as
    stored in the file (``latency``, ``segment``, session fields included).
    Returns ``None`` for an unknown name.
    """
    token = _normalise(name)
    if not token:
        return None

    load_global_instruments()
    with _lock:
        record = (_index or {}).get(token)
        return dict(record) if record is not None else None


def global_instrument_key(name: str) -> Optional[str]:
    """Return the Upstox ``instrument_key`` for ``name``, or ``None``."""
    record = global_instrument(name)
    return record.get("instrument_key") if record else None


__all__ = [
    "CACHE_PATH",
    "GLOBAL_INSTRUMENTS_URL",
    "global_instrument",
    "global_instrument_key",
    "load_global_instruments",
]
