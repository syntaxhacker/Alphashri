"""Global notifier detectors + tick service (PLAN §2.1 package).

Router registered in ``api_server_fastapi.py``; this package re-exports
core detector/service entry points (see ``__all__``);
catalog/retention/telegram/legacy are imported directly.
"""

from .detectors import (
    detect_52w_eod_reconcile,
    detect_52w_touch,
    detect_pattern_transitions,
    detect_price_move,
    detect_sector_turn,
    detect_sector_velocity_spike,
    pattern_identity,
)
from .service import (
    DbDetectorStateStore,
    DetectorStateStore,
    InMemoryDetectorStateStore,
    create_event,
    is_universe_open,
    make_detector_state_store,
    notifier_loop,
    run_notifier_tick,
    tick_eod_reconcile,
    tick_pattern_detectors,
    tick_snapshot_detectors,
)

__all__ = [
    "DbDetectorStateStore",
    "DetectorStateStore",
    "InMemoryDetectorStateStore",
    "create_event",
    "detect_52w_eod_reconcile",
    "detect_52w_touch",
    "detect_pattern_transitions",
    "detect_price_move",
    "detect_sector_turn",
    "detect_sector_velocity_spike",
    "is_universe_open",
    "make_detector_state_store",
    "notifier_loop",
    "pattern_identity",
    "run_notifier_tick",
    "tick_eod_reconcile",
    "tick_pattern_detectors",
    "tick_snapshot_detectors",
]
