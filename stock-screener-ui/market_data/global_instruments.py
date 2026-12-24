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

Vendor labels are not always honest. Upstox labels ``GLOBAL_INDEX|IXIX`` as
"US Tech 100", but its levels track the Nasdaq Composite, not the Nasdaq-100:
on 2026-12-18 IXIX closed 24,811.59 against ^IXIC 24,888.18 and ^NDX
27,826.76, the 2026 IXIX/^IXIC level ratio averaged 1.0008 (stdev 0.0022) versus
0.9000 (stdev 0.0133) for IXIX/^NDX, and daily-return correlation was 0.979
versus 0.957. :func:`global_instrument` therefore exposes IXIX as
"NASDAQ COMPOSITE" (the vendor label is preserved as ``vendor_name`` and still
accepted as a lookup alias), while "NASDAQ 100"/"NDX" do not resolve to it.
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

#: Vendor display name (normalised) -> the identity the feed actually tracks.
#: IXIX is labelled "US Tech 100" but behaves like the Nasdaq Composite; see
#: the module docstring for the level/return evidence. This is a label fix,
#: not a key: the instrument_key is still read from the vendor file.
_IDENTITY_NAMES = {
    "us tech 100": "NASDAQ COMPOSITE",
}

#: Extra accurate aliases, keyed by the corrected name (normalised).
_IDENTITY_ALIASES = {
    "nasdaq composite": ("NASDAQ", "^IXIC"),
}

_lock = threading.Lock()
_records: Optional[list[dict]] = None
_index: Optional[dict[str, dict]] = None
#: Set while one caller is downloading/parsing; the others wait on it instead
#: of queueing behind the same network call under ``_lock``.
_inflight: Optional[threading.Event] = None


def _normalise(value: object) -> str:
    """Case/whitespace-insensitive lookup token."""
    return " ".join(str(value or "").split()).casefold()


def _resolved_record(record: dict) -> dict:
    """Return ``record`` with a corrected identity name when the vendor label
    is known to be misleading (``vendor_name`` keeps the original label)."""
    vendor_name = record.get("name")
    resolved_name = _IDENTITY_NAMES.get(_normalise(vendor_name))
    if resolved_name is None:
        return record
    resolved = dict(record)
    resolved["vendor_name"] = vendor_name
    resolved["name"] = resolved_name
    return resolved


def _build_index(records: list[dict]) -> dict[str, dict]:
    """Map normalised names/aliases and ``trading_symbol`` to their record.

    Both the vendor label and the corrected identity resolve to the same
    record. Trading symbols are added last so an exact ticker wins over
    another record's display name when both normalise to the same token.
    """
    index: dict[str, dict] = {}
    entries = [(record, _resolved_record(record)) for record in records]
    for record, resolved in entries:
        resolved_name = _normalise(resolved.get("name"))
        tokens = [
            _normalise(record.get("name")),
            resolved_name,
            *(
                _normalise(alias)
                for alias in _IDENTITY_ALIASES.get(resolved_name, ())
            ),
        ]
        for token in tokens:
            if token:
                index.setdefault(token, resolved)
    for record, resolved in entries:
        token = _normalise(record.get("trading_symbol"))
        if token:
            index[token] = resolved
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
    """Return the vendor records, downloading them at most once.

    Records are returned exactly as published (vendor names included); use
    :func:`global_instrument` for the identity-corrected view. A failed
    download falls back to the local cached copy. If neither is available the
    result is ``[]`` and nothing is latched, so a later call can retry instead
    of being stuck empty for the process lifetime.

    The download, parse and disk-cache write all run outside ``_lock``: one
    caller owns a load and publishes the finished records atomically, while
    concurrent callers wait on that load instead of serialising under the lock.
    """
    global _records, _index, _inflight

    if _records is not None:
        return list(_records)

    while True:
        with _lock:
            if _records is not None:
                return list(_records)
            inflight = _inflight
            if inflight is None:
                inflight = threading.Event()
                _inflight = inflight
                break
        inflight.wait()
        # The owner published records or gave up; a failure latches nothing so
        # the next call may retry.

    try:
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

        with _lock:
            _records = records
            _index = _build_index(records)
        return list(records)
    finally:
        with _lock:
            if _inflight is inflight:
                _inflight = None
        inflight.set()


def global_instrument(name: str) -> Optional[dict]:
    """Return the record whose ``trading_symbol`` or ``name`` matches ``name``.

    Matching ignores case and repeated whitespace. ``name`` is the corrected
    identity when the vendor label is misleading (``vendor_name`` keeps the
    original), and all other fields are as stored in the file (``latency``,
    ``segment``, session fields included). Returns ``None`` for an unknown
    name.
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
