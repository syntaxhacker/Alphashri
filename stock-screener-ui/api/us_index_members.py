"""US index constituent membership from checked-in Wikipedia snapshot data."""

from __future__ import annotations

import json
import logging
import threading
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)

US_INDICES: list[dict[str, str]] = [
    {"id": "SP500", "label": "S&P 500"},
    {"id": "NASDAQ100", "label": "Nasdaq-100"},
    {"id": "DOW30", "label": "Dow Jones Industrial Average"},
]

_DATA_PATH = Path(__file__).resolve().parent / "data" / "us_index_members.json"

_cached: dict[str, list[str]] | None = None
_cache_lock = threading.Lock()


def _normalize_symbol(symbol: object) -> str:
    return str(symbol or "").strip().upper().replace("/", ".")


def _clear_cache() -> None:
    global _cached
    with _cache_lock:
        _cached = None


def _load_indices() -> dict[str, list[str]] | None:
    global _cached
    with _cache_lock:
        if _cached is not None:
            return _cached
    try:
        raw: Any = json.loads(_DATA_PATH.read_text(encoding="utf-8"))
    except Exception as exc:
        logger.warning("us index members load failed: %s", type(exc).__name__)
        return None
    if not isinstance(raw, dict):
        return None
    src = raw.get("indices")
    if not isinstance(src, dict):
        return None
    loaded: dict[str, list[str]] = {}
    for key, values in src.items():
        index_id = str(key).strip().upper()
        if not index_id or not isinstance(values, list):
            continue
        normalized = sorted({_normalize_symbol(v) for v in values if _normalize_symbol(v)})
        loaded[index_id] = normalized
    with _cache_lock:
        _cached = loaded
    return loaded


def members_for_us_index(index_id: str) -> list[str] | None:
    """Return sorted normalized members for a US index id, or None if unknown."""
    wanted = str(index_id or "").strip().upper()
    if not wanted:
        return None
    loaded = _load_indices()
    if loaded is None:
        return None
    members = loaded.get(wanted)
    if members is None:
        return None
    return list(members)


def us_index_label(index_id: str) -> str | None:
    """Display label from ``US_INDICES``, or None for an unknown id."""
    wanted = str(index_id or "").strip().upper()
    for entry in US_INDICES:
        if entry["id"] == wanted:
            return entry["label"]
    return None


def member_symbol_key(symbol: object) -> str:
    """Canonical matching key for a US listing symbol.

    Membership data spells class shares ``BRK.B`` (Wikipedia) or ``BRK/B``
    (some vendors) while TradingView's normalised symbol drops the dot
    (``BRKB``), so separators carry no identity: uppercase the symbol and
    drop whitespace, ``/``, ``.``, ``-`` and ``_``.
    """
    text = "".join(str(symbol or "").split()).upper()
    for separator in ("/", ".", "-", "_"):
        text = text.replace(separator, "")
    return text


def member_keys_for_us_index(index_id: str) -> frozenset[str] | None:
    """Membership as canonical matching keys, or None when unavailable.

    None means the index id is unknown or the snapshot data could not be
    loaded; callers must degrade rather than treat it as an empty index.
    """
    members = members_for_us_index(index_id)
    if members is None:
        return None
    return frozenset(member_symbol_key(symbol) for symbol in members)
