"""Shared parsing for the persisted bot watchlist payload."""
import json
from typing import Any, Dict, List, Tuple


def parse_watchlist_json(raw: Any) -> Tuple[List[Any], Dict[str, Any]]:
    """Return ``(watchlist, per_strategy)`` from a stored watchlist value.

    Accepts the canonical ``{"shared": [...], "per_strategy": {...}}`` object,
    a legacy plain list, and empty/invalid JSON.  Invalid payloads degrade to
    the same empty pair as a missing watchlist.
    """
    watchlist: List[Any] = []
    strategy_watchlists: Dict[str, Any] = {}
    if not raw:
        return watchlist, strategy_watchlists
    try:
        parsed = json.loads(raw)
    except Exception:
        return watchlist, strategy_watchlists
    if isinstance(parsed, dict):
        watchlist = parsed.get("shared", [])
        strategy_watchlists = parsed.get("per_strategy", {})
    elif isinstance(parsed, list):
        watchlist = parsed
    return watchlist, strategy_watchlists
