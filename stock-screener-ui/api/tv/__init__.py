"""Single entry point for TradingView scanner access.

Heavy submodule imports are deferred (PEP 562 ``__getattr__``) so that
``import api.tv`` does not eagerly pull in ``client`` (and pandas) or other
submodules until a caller references a name from them. Submodules remain
importable directly.
"""

_TV_SUBMODULES = {
    "auth": {
        "clear_tv_cookie_cache",
        "get_tv_cookies",
        "refresh_tv_cookies",
        "tv_auth_status",
    },
    "client": {
        "HEADERS",
        "MARKETS",
        "REQUEST_TIMEOUT",
        "SCANNER_URL",
        "TvCookiesUnavailable",
        "add_symbol",
        "coerce_numeric",
        "get_scanner_data",
        "resolve_market",
        "scan_frame",
        "scan_raw",
    },
    "columns": {
        "CORE_FIELDS",
        "EXCHANGE_PREFERENCE",
        "FRAME_LIMIT",
        "GLOBAL_COUNTRIES",
        "INTRADAY_CHANGE_FIELDS",
        "MARKET_CURRENCY",
        "MCAP_FLOOR",
        "NON_GLOBAL_COUNTRIES",
        "NUMERIC_COLUMNS",
        "PERFORMANCE_FIELDS",
        "PRICE_COLUMNS",
        "SCREENER_COLUMNS",
        "TEXT_COLUMNS",
        "USA_EXCHANGES",
        "VALUE_COLUMNS",
    },
    "status": {
        "note_update_mode",
        "tv_feed_status",
    },
    "symbols": {
        "normalize_tv_symbol",
        "strip_tv_prefix",
        "to_tv_ticker",
        "tv_name_to_symbol",
    },
}


def __getattr__(name: str):
    for submodule, attrs in _TV_SUBMODULES.items():
        if name in attrs:
            from importlib import import_module

            mod = import_module(f".{submodule}", __name__)
            attr = getattr(mod, name)
            globals()[name] = attr
            return attr
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


__all__ = sorted(
    {name for attrs in _TV_SUBMODULES.values() for name in attrs}
)


def __dir__():
    names = set()
    for attrs in _TV_SUBMODULES.values():
        names.update(attrs)
    return sorted(names)
