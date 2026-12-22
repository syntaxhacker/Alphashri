"""Universe resolution for the chart-pattern scanner.

Universes are built from the Upstox instruments JSON
(``../upstox_trader/config_and_utils/nse_instruments.json``) plus a bundled
static NIFTY constituent list (:mod:`chart_patterns.constituents`).

* ``all_equity``  — ``segment == "NSE_EQ"`` and ``instrument_type == "EQ"``
* ``all_equity_tradeable`` — ``NSE_EQ`` rows whose ``instrument_type`` is
  ``"EQ"`` or one of :data:`FALLBACK_SERIES` (equity-like series traded on
  NSE, e.g. SME / book-building / surveillance series). Debt series such as
  ``SG``/``N0`` are excluded.
* ``nse_fo``      — ``NSE_FO`` equity underlyings (``underlying_type == "EQUITY"``)
* ``nifty50/100/200/500``, ``banknifty``, ``sensex`` — static constituent lists.
* ``nifty_midcap_150/100``, ``nifty_smallcap_250/100`` — live NSE index
  membership (:mod:`chart_patterns.index_members`).
* ``us_sp500``, ``us_nasdaq``, ``us_dow`` — US index membership from the
  checked-in snapshot (:mod:`api.us_index_members`). US scans are pattern-scan
  only (no Watch tab, no US live loop) and there is deliberately no whole-US
  universe: only these index slices are registered.

The parsed instruments file is cached in-process.
"""

from __future__ import annotations

import json
from pathlib import Path

from .constituents import CONSTITUENTS
from .indices import INDIAN_INDICES

# Relative to this file: chart_patterns/ -> stock-screener-ui/ -> Alphashri/
_CANONICAL = (
    Path(__file__).resolve().parents[2]
    / "upstox_trader"
    / "config_and_utils"
    / "nse_instruments.json"
)

_INDEX_IDS = ["nifty50", "nifty100", "nifty200", "nifty500", "banknifty", "sensex"]

#: Universe ids resolved from live NSE index membership
#: (:mod:`chart_patterns.index_members`) instead of a bundled static list.
_INDEX_MEMBERSHIP_UNIVERSES = {
    "nifty_midcap_150": "NIFTYMIDCAP150",
    "nifty_midcap_100": "NIFTYMIDCAP100",
    "nifty_smallcap_250": "NIFTYSMLCAP250",
    "nifty_smallcap_100": "NIFTYSMLCAP100",
}

#: US index slices scanned by the pattern scanner. Backed by the checked-in
#: membership snapshot (:mod:`api.us_index_members`); there is deliberately no
#: whole-US universe. Ids mirror the market screen's US universe vocabulary.
_US_INDEX_MEMBERSHIP_UNIVERSES = {
    "us_sp500": "SP500",
    "us_nasdaq": "NASDAQ100",
    "us_dow": "DOW30",
}
_US_UNIVERSE_IDS = tuple(_US_INDEX_MEMBERSHIP_UNIVERSES)

# Equity-like NSE_EQ series beyond plain "EQ" that are still tradeable equity.
# Debt series (e.g. "SG", "N0", ...) are deliberately NOT listed here.
FALLBACK_SERIES = ("BE", "BZ", "SM", "ST", "SZ", "IV", "RR", "E1")

# Tuple (not set) so malformed rows with unhashable instrument_type values
# cannot raise TypeError on membership checks.
_TRADEABLE_TYPES = ("EQ",) + FALLBACK_SERIES

_LABELS = {
    "all_equity": "All NSE Equity",
    "all_equity_tradeable": "All NSE Tradeable Equity",
    "nse_fo": "NSE F&O",
    "indices": "Indian Indices",
    "nifty50": "NIFTY 50",
    "nifty100": "NIFTY 100",
    "nifty200": "NIFTY 200",
    "nifty500": "NIFTY 500",
    "banknifty": "Bank Nifty",
    "sensex": "Sensex",
    # US index slices: labels mirror api.us_index_members.US_INDICES.
    "us_sp500": "S&P 500",
    "us_nasdaq": "Nasdaq-100",
    "us_dow": "Dow Jones Industrial Average",
}

_INSTRUMENTS_PATH_OVERRIDE: Path | None = None
_CACHE: dict[str, dict[str, list[str]]] = {}


def _candidate_paths() -> list[Path]:
    here = Path(__file__).resolve()
    return [
        _CANONICAL,
        here.parents[2] / "upstox_trader" / "config_and_utils" / "nse_instruments.json",
        here.parents[1].parent / "upstox_trader" / "config_and_utils" / "nse_instruments.json",
        Path.cwd().parent / "upstox_trader" / "config_and_utils" / "nse_instruments.json",
    ]


def instruments_path() -> Path:
    if _INSTRUMENTS_PATH_OVERRIDE is not None:
        return Path(_INSTRUMENTS_PATH_OVERRIDE)
    for candidate in _candidate_paths():
        if candidate.exists():
            return candidate
    return _CANONICAL


def set_instruments_path(path: str | Path | None) -> None:
    global _INSTRUMENTS_PATH_OVERRIDE
    _INSTRUMENTS_PATH_OVERRIDE = Path(path) if path is not None else None
    clear_cache()


def clear_cache() -> None:
    _CACHE.clear()


def _load() -> dict[str, list[str]]:
    path = instruments_path()
    key = str(path)
    cached = _CACHE.get(key)
    if cached is not None:
        return cached

    equity: set[str] = set()
    tradeable: set[str] = set()
    fo: set[str] = set()
    try:
        raw = path.read_text(encoding="utf-8")
        records = json.loads(raw)
    except (OSError, ValueError):
        records = []

    if isinstance(records, list):
        for rec in records:
            if not isinstance(rec, dict):
                continue
            segment = rec.get("segment")
            instrument_type = rec.get("instrument_type")
            if segment == "NSE_EQ" and instrument_type in _TRADEABLE_TYPES:
                sym = rec.get("trading_symbol")
                if sym:
                    symbol = str(sym).upper()
                    tradeable.add(symbol)
                    if instrument_type == "EQ":
                        equity.add(symbol)
            elif segment == "NSE_FO" and rec.get("underlying_type") == "EQUITY":
                sym = rec.get("underlying_symbol")
                if sym:
                    fo.add(str(sym).upper())

    parsed = {
        "all_equity": sorted(equity),
        "all_equity_tradeable": sorted(tradeable),
        "nse_fo": sorted(fo),
    }
    _CACHE[key] = parsed
    return parsed


def get_universe(universe_id: str) -> list[str]:
    """Return constituent symbols for ``universe_id``.

    Raises:
        ValueError: for an unknown universe id, or when a live index
            membership cannot be resolved.
    """
    uid = (universe_id or "").strip().lower()
    if uid == "all_equity":
        return list(_load()["all_equity"])
    if uid == "all_equity_tradeable":
        return list(_load()["all_equity_tradeable"])
    if uid == "nse_fo":
        return list(_load()["nse_fo"])
    if uid == "indices":
        return [row["id"] for row in INDIAN_INDICES]
    us_index_id = _US_INDEX_MEMBERSHIP_UNIVERSES.get(uid)
    if us_index_id is not None:
        # Lazy: api.us_index_members reads the checked-in snapshot only, but
        # keeping it out of module import preserves the package's import graph.
        from api.us_index_members import members_for_us_index

        members = members_for_us_index(us_index_id)
        if members is None:
            raise ValueError(
                f"Universe {universe_id!r} is unavailable: no constituents for {us_index_id}"
            )
        return list(members)
    index_id = _INDEX_MEMBERSHIP_UNIVERSES.get(uid)
    if index_id is not None:
        # Lazy: index_members pulls api.tv, which must not load at module import.
        from .index_members import members_for_index

        members = members_for_index(index_id)
        if members is None:
            raise ValueError(
                f"Universe {universe_id!r} is unavailable: no constituents for {index_id}"
            )
        return list(members)
    if uid in CONSTITUENTS:
        return list(CONSTITUENTS[uid])
    raise ValueError(f"Unknown universe {universe_id!r}")


def fallback_equity() -> list[str]:
    """Return sorted symbols in ``all_equity_tradeable`` but not ``all_equity``.

    These are the fallback-series (``FALLBACK_SERIES``) tradeable equity
    symbols, for use as a live tier beyond plain ``EQ``. Cache-aware via
    :func:`_load`.
    """
    data = _load()
    return sorted(set(data["all_equity_tradeable"]) - set(data["all_equity"]))


def market_for(universe_id: str) -> str:
    """Market a universe belongs to: ``"usa"`` for the US index slices, else ``"india"``.

    Only the three registered US index universes map to ``"usa"``. ``"custom"``
    (explicit symbol scopes) stays ``"india"`` by default: a custom US scan
    passes one of the US universe ids as its market hint and is documented to
    share the ``custom`` storage namespace with India (residual same-ticker
    collision risk, see the scan API).
    """
    uid = (universe_id or "").strip().lower()
    return "usa" if uid in _US_INDEX_MEMBERSHIP_UNIVERSES else "india"


def _us_members(universe_id: str) -> list[str] | None:
    """Members of one US index slice, or ``None`` when unavailable."""
    try:
        from api.us_index_members import members_for_us_index

        return members_for_us_index(_US_INDEX_MEMBERSHIP_UNIVERSES[universe_id])
    except Exception:
        return None


def list_universes() -> list[dict]:
    data = _load()
    out = [
        {"id": "all_equity", "label": _LABELS["all_equity"], "count": len(data["all_equity"])},
        {
            "id": "all_equity_tradeable",
            "label": _LABELS["all_equity_tradeable"],
            "count": len(data["all_equity_tradeable"]),
        },
        {"id": "nse_fo", "label": _LABELS["nse_fo"], "count": len(data["nse_fo"])},
        {"id": "indices", "label": _LABELS["indices"], "count": len(INDIAN_INDICES)},
    ]
    for uid in _INDEX_IDS:
        out.append(
            {"id": uid, "label": _LABELS[uid], "count": len(CONSTITUENTS.get(uid, []))}
        )
    for uid in _US_UNIVERSE_IDS:
        members = _us_members(uid)
        out.append({
            "id": uid,
            "label": _LABELS[uid],
            "count": len(members) if members is not None else 0,
        })
    return out
