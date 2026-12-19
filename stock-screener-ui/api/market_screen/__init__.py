"""Market screen — GET /api/market/snapshot backed by a single TV scan.

Routes live in :mod:`api.market_screen.router` (mounted at ``/api/market``);
snapshot assembly lives in :mod:`api.market_screen.snapshot`.

Attributes are resolved lazily: importing the package (which happens for
every ``api.market_screen.*`` submodule import) must not pull the TV scan
stack. ``from api.market_screen import snapshot`` keeps working through the
normal submodule import fallback.
"""

__all__ = ["router", "build_snapshot"]


def __getattr__(name: str):
    if name == "router":
        from .router import router

        return router
    if name == "build_snapshot":
        from .snapshot import build_snapshot

        return build_snapshot
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
