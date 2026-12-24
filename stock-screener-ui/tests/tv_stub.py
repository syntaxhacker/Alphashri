"""One consistent ``tradingview_screener`` stand-in for the test suite.

The scanner profiles build ``Column`` filters at import time, so any stub must
be callable and support comparisons. Several test modules used to install
their own stubs (some with a bare ``object``), and whichever module imported
first won for the whole pytest process - so collection order decided whether
the suite passed. This module centralises the stub and upgrades legacy ones.

Usage, before importing anything that pulls in the scanner profiles::

    from tests.tv_stub import install
    install()
"""

from __future__ import annotations

import importlib
import sys
import types


class StubColumn:
    """Permissive Column: construction, comparisons and helpers return self."""

    def __init__(self, *args, **kwargs):
        pass

    def __getattr__(self, name):
        return lambda *args, **kwargs: self

    def _compare(self, other):
        return self

    __eq__ = __ne__ = __lt__ = __le__ = __gt__ = __ge__ = _compare
    __hash__ = object.__hash__


class StubQuery:
    """Permissive Query: chainable attributes; serves an empty frame."""

    def __init__(self, *args, **kwargs):
        pass

    def __getattr__(self, name):
        return lambda *args, **kwargs: self

    def get_scanner_data(self):
        import pandas as pd

        return 0, pd.DataFrame()


def _usable(module) -> bool:
    try:
        column = module.Column("probe")
        column >= 0
        module.col
        return True
    except Exception:
        return False


def install():
    """Return the real module when importable, else install/upgrade one stub."""
    module = sys.modules.get("tradingview_screener")
    if module is not None and _usable(module):
        return module
    if module is None:
        try:
            return importlib.import_module("tradingview_screener")
        except ImportError:
            module = types.ModuleType("tradingview_screener")
            sys.modules["tradingview_screener"] = module
    # Upgrade a legacy minimal stub in place: other modules already hold
    # references to this module object, so replacing it would not help them.
    module.Query = StubQuery
    module.Column = StubColumn
    module.col = StubColumn
    return module
