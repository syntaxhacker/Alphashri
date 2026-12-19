"""Compatibility shim: re-export screener helpers from ``api.screener_api``.

Heavy submodule imports are deferred (PEP 562 ``__getattr__``) so that
``import api.screener`` does not eagerly pull in ``screener_scan`` /
``screener_models`` / ``screener_results`` until a caller references a name.
"""


def __getattr__(name: str):
    from api import screener_api as _pkg

    attr = getattr(_pkg, name)
    globals()[name] = attr
    return attr


def __dir__():
    try:
        from api import screener_api as _pkg
        return sorted(dir(_pkg))
    except Exception:
        return []
