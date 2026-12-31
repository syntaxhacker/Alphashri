"""Market-hours-gated background loop for the abnormal radar."""

from __future__ import annotations

import logging
import os
import time
from typing import Any, Optional

from trading import utils as trading_utils

from .service import run_abnormal_tick

logger = logging.getLogger(__name__)

DEFAULT_POLL_INTERVAL_SEC = 30.0
_ENV_INTERVAL = "ABNORMAL_RADAR_POLL_INTERVAL_SEC"
_ENV_CI_MODE = "CI_MODE"

__all__ = ["abnormal_radar_task", "DEFAULT_POLL_INTERVAL_SEC", "poll_interval_sec"]


def _truthy(value: Optional[str]) -> bool:
    return str(value or "").strip().lower() in ("1", "true", "yes", "on")


def poll_interval_sec() -> float:
    raw = os.environ.get(_ENV_INTERVAL)
    if raw is None or not raw.strip():
        return DEFAULT_POLL_INTERVAL_SEC
    try:
        value = float(raw)
    except ValueError:
        logger.warning(
            "invalid %s=%r; using %.1fs",
            _ENV_INTERVAL, raw, DEFAULT_POLL_INTERVAL_SEC,
        )
        return DEFAULT_POLL_INTERVAL_SEC
    return value if value > 0 else DEFAULT_POLL_INTERVAL_SEC


def abnormal_radar_task(stop_event: Optional[Any] = None) -> None:
    """Poll ``run_abnormal_tick`` during market hours until ``stop_event`` fires."""
    if _truthy(os.environ.get(_ENV_CI_MODE)):
        logger.info("abnormal radar loop disabled in CI_MODE")
        return
    interval = poll_interval_sec()
    while stop_event is None or not stop_event.is_set():
        try:
            if trading_utils.is_market_open():
                summary = run_abnormal_tick()
                if summary.get("errors"):
                    logger.warning("abnormal radar tick reported errors: %s", summary["errors"])
                else:
                    logger.info(
                        "abnormal radar tick: scanned=%s flagged=%s persisted=%s",
                        summary.get("scanned"), summary.get("flagged"), summary.get("persisted"),
                    )
            else:
                logger.debug("abnormal radar loop idle (market closed)")
        except Exception:
            logger.exception("abnormal radar loop iteration failed")
        if stop_event is not None and hasattr(stop_event, "wait"):
            stop_event.wait(interval)
        else:
            time.sleep(interval)
