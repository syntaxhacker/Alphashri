"""Screener API package.

Heavy submodule imports are deferred (PEP 562 ``__getattr__``) so that
``import api.screener_api`` (and ``import api.screener``) does not eagerly
pull in ``screener_52w`` / ``screener_scan`` and their transitive deps until
a caller actually references a name from them. Submodules remain importable
directly (``from api.screener_api.screener_scan import ...``).
"""

_MODELS_ATTRS = {
    "MAX_WORKERS",
    "PROFILES_WITH_52W_BUCKETS",
    "PROFILE_META",
    "_to_float",
    "_sanitize_for_json",
    "exclude_etfs_from_screener",
    "is_likely_etf",
}
_RESULTS_ATTRS = {
    "_profile_meta",
    "_build_rationale",
    "_summary_items_for",
}
_SCAN_ATTRS = {
    "_passes_profile_filters",
    "_enrich_with_touch_history",
    "estimate_days_to_52w",
    "_process_single_stock",
    "fetch_screener_data",
    "fetch_all_52w_ranges_from_tv",
}
_52W_ATTRS = {
    "fetch_52w_high_data",
    "fetch_52w_low_data",
}


def __getattr__(name: str):
    if name in _MODELS_ATTRS:
        from . import screener_models as _m

        attr = getattr(_m, name)
        globals()[name] = attr
        return attr
    if name in _RESULTS_ATTRS:
        from . import screener_results as _m

        attr = getattr(_m, name)
        globals()[name] = attr
        return attr
    if name in _SCAN_ATTRS:
        from . import screener_scan as _m

        attr = getattr(_m, name)
        globals()[name] = attr
        return attr
    if name in _52W_ATTRS:
        from . import screener_52w as _m

        attr = getattr(_m, name)
        globals()[name] = attr
        return attr
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


def __dir__():
    return sorted(_MODELS_ATTRS | _RESULTS_ATTRS | _SCAN_ATTRS | _52W_ATTRS)
