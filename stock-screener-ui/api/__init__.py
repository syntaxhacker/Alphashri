"""
API Module - REST API endpoints for trading operations.

Router re-exports resolve lazily via PEP 562 so importing a lightweight
submodule such as api.upstox_token does not load api.paper_trading, which
imports chart_patterns.candles and deadlocks fresh chart_patterns.scan workers
in a circular import at package init time.
"""

import importlib

__all__ = ['paper_trading_router', 'options_router', 'holidays_router']

_LAZY_ROUTER_ATTRS = {
    'paper_trading_router': ('.paper_trading', 'router'),
    'options_router': ('.options', 'router'),
    'holidays_router': ('.holidays', 'router'),
}


def __getattr__(name):
    try:
        module_name, attr_name = _LAZY_ROUTER_ATTRS[name]
    except KeyError:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}") from None
    value = getattr(importlib.import_module(module_name, __name__), attr_name)
    globals()[name] = value
    return value


def __dir__():
    return sorted(set(globals()) | set(__all__))
