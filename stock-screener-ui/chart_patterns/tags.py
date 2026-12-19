"""F&O / ETF membership tags for watch rows and pattern-result rows.

Detection rules (verified against the NSE instruments file at
``chart_patterns.universes.instruments_path()``):

* ETF / fund unit  — segment ``NSE_EQ``, ``instrument_type == "EQ"`` and ISIN
  starting with ``INF`` (e.g. SILVERBEES INF204KC1402, LIQUIDCASE INF0R8F01034,
  NIFTYBEES INF204KB14I2). Genuine companies carry ``INE...`` ISINs
  (JETFREIGHT INE982V01025, SHANTIGOLD INE06ZD01017), so names and tickers
  are never used as a heuristic.
* F&O stock        — present in ``universes.get_universe("nse_fo")`` (218
  equity underlyings from the instruments file).

A symbol can carry both tags; unknown symbols carry none. Symbols are
upper-cased, so lookups are case-insensitive. The instruments file is parsed
once per path behind a lock (concurrent first lookups share the parse) and any
load failure degrades to empty sets -- this module never raises.
"""

from __future__ import annotations

import json
import threading
from pathlib import Path

from chart_patterns._symbols import norm_symbol
from chart_patterns.universes import instruments_path

_EMPTY: tuple[frozenset[str], frozenset[str]] = (frozenset(), frozenset())


def _load(path: Path) -> tuple[frozenset[str], frozenset[str]]:
    """Parse the instruments file into ``(fno_symbols, etf_symbols)``.

    Never raises: missing / unreadable / invalid input yields empty sets.
    """
    try:
        raw = path.read_text(encoding="utf-8")
        records = json.loads(raw)
    except Exception:
        return _EMPTY

    fno: set[str] = set()
    etf: set[str] = set()
    if isinstance(records, list):
        for rec in records:
            if not isinstance(rec, dict):
                continue
            segment = rec.get("segment")
            if segment == "NSE_FO" and rec.get("underlying_type") == "EQUITY":
                # F&O records carry the underlying in ``underlying_symbol``
                # (``trading_symbol`` is the contract symbol, e.g. futures).
                sym = str(rec.get("underlying_symbol") or "").upper()
                if sym:
                    fno.add(sym)
            elif segment == "NSE_EQ" and rec.get("instrument_type") == "EQ":
                sym = str(rec.get("trading_symbol") or "").upper()
                if sym and str(rec.get("isin") or "").startswith("INF"):
                    etf.add(sym)
    return frozenset(fno), frozenset(etf)


#: Instruments membership: a lock-guarded bounded cache. The lock is what
#: makes it single-flight -- ``lru_cache`` is thread-safe but does not dedupe
#: concurrent misses, so eight enrichment workers finalizing their first card
#: each parsed the 48 MB instruments file (measured 3.8 s wall and ~8x
#: transient memory vs 0.5 s for one parse). Now only the first caller reads
#: the file; the rest wait and reuse the parsed tuple.
_MEMBERSHIP_MAX = 8
_MEMBERSHIP: dict[str, tuple[frozenset[str], frozenset[str]]] = {}
_MEMBERSHIP_LOCK = threading.Lock()


def _membership(path_str: str) -> tuple[frozenset[str], frozenset[str]]:
    """Loaded ``(fno, etf)`` sets for one instruments path; parsed once per
    distinct path. Never raises."""
    hit = _MEMBERSHIP.get(path_str)
    if hit is not None:
        return hit
    with _MEMBERSHIP_LOCK:
        hit = _MEMBERSHIP.get(path_str)
        if hit is None:
            hit = _load(Path(path_str))
            while len(_MEMBERSHIP) >= _MEMBERSHIP_MAX:
                _MEMBERSHIP.pop(next(iter(_MEMBERSHIP)), None)
            _MEMBERSHIP[path_str] = hit
        return hit


def _membership_cache_clear() -> None:
    """Drop parsed membership (tests / instruments-file reload)."""
    with _MEMBERSHIP_LOCK:
        _MEMBERSHIP.clear()


def fno_symbols() -> frozenset[str]:
    return _membership(str(instruments_path()))[0]


def etf_symbols() -> frozenset[str]:
    return _membership(str(instruments_path()))[1]


def is_fno(symbol: str) -> bool:
    return norm_symbol(symbol) in fno_symbols()


def is_etf(symbol: str) -> bool:
    return norm_symbol(symbol) in etf_symbols()


def tags_for(symbol: str) -> list[str]:
    sym = norm_symbol(symbol)
    tags: list[str] = []
    if sym in fno_symbols():
        tags.append("F&O")
    if sym in etf_symbols():
        tags.append("ETF")
    return tags
