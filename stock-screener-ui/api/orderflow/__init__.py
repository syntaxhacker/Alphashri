"""Index-futures order flow: footprint, depth ladder and session replay.

The old ``/orderflow`` stack (recorder + journal + page) was removed on
2026-11-22. This package is a deliberately smaller rebuild: it records
normalized ticks from ``api.broker_hub`` and aggregates them into a footprint
without claiming data the broker does not publish. See
``docs/ORDERFLOW_FOOTPRINT.md`` for the data contract and its limits.
"""

from api.orderflow.aggregate import SessionAggregator, classify_side, price_bucket
from api.orderflow.recorder import OrderFlowRecorder, get_recorder

__all__ = [
    "SessionAggregator",
    "classify_side",
    "price_bucket",
    "OrderFlowRecorder",
    "get_recorder",
]
