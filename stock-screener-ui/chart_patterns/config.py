"""Centralised chart-patterns tuning constants (env-overridable).

Matches the existing pattern in :mod:`chart_patterns.jobs`
(``PATTERN_SCAN_MAX_QUEUE = int(os.environ.get(...))``): every value reads an
env var with the previous hard-coded literal as the default, so behaviour is
identical unless the operator overrides it.
"""
from __future__ import annotations

import logging
import os
from pathlib import Path

logger = logging.getLogger(__name__)


def _int(name: str, default: int) -> int:
    try:
        return int(os.environ.get(name, str(default)))
    except (TypeError, ValueError):
        return default


def _float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, str(default)))
    except (TypeError, ValueError):
        return default


def _str(name: str, default: str) -> str:
    value = os.environ.get(name)
    return default if value is None else value


def _bool(name: str, default: bool = True) -> bool:
    raw = os.environ.get(name)
    if raw is None:
        return default
    return raw.strip().lower() not in ("0", "false", "no", "off")


READ_LOOKBACK_BARS = _int("PATTERN_READ_LOOKBACK_BARS", 500)
CARD_MAX_BARS = _int("PATTERN_CARD_MAX_BARS", 160)
CHART_MAX_BARS = _int("PATTERN_CHART_MAX_BARS", 2000)
RESULTS_MAX_LIMIT = _int("PATTERN_RESULTS_MAX_LIMIT", 1000)
CUSTOM_SYMBOLS_MAX = _int("PATTERN_CUSTOM_SYMBOLS_MAX", 200)
LOOKBACK_MIN = _int("PATTERN_LOOKBACK_MIN", 60)
LOOKBACK_MAX = _int("PATTERN_LOOKBACK_MAX", 5000)

# --- Live pattern loop (``api_server_fastapi.pattern_live_task``) ----------
# Import-time constants follow the style above. Most ``pattern_live_*()``
# accessors re-read the environment at call time, so operator flips apply
# without a restart: enabled (checked at task start AND at the top of every
# poll iteration -- flipping it off stops the loop), poll interval, universe
# mode and watchlist are re-read every cycle. Honest exceptions captured
# ONCE at task startup: ``log_dir`` (RingStore + hit sink are built from
# it) and the detect-workers pool size; changing those needs a restart.
#
# Seed bars are NOT configured here: per-timeframe lookbacks are
# authoritative in ``chart_patterns.live.SEED_BARS_BY_TF`` and the seed
# path always passes ``bars=None``. The old uniform ``PATTERN_LIVE_SEED_BARS``
# env/accessor was removed (a single 300 under-seeded 15m/1h); setting it
# now has no effect.

#: Default live log/hit-fallback dir. Mirrors the candles cache root in
#: ``chart_patterns/candles.py`` (``experiments/data/pattern_cache/candles``):
#: this file is ``chart_patterns/config.py``, so the app root is its parent's
#: parent.
PATTERN_LIVE_LOG_DIR_DEFAULT = (
    Path(__file__).resolve().parent.parent
    / "experiments" / "data" / "pattern_cache" / "live"
)

# NOTE: no import-time PATTERN_LIVE_* constants -- the call-time accessors
# below are the only readers (nothing consumed the constants).


def pattern_live_enabled() -> bool:
    """Live loop kill switch, read at call time (default on).

    ``PATTERN_LIVE_ENABLED=0|false|no|off`` disables the task: at startup it
    returns immediately, and mid-run the loop checks it at the top of every
    iteration and stops cleanly (cancelling the seed task).
    """
    return _bool("PATTERN_LIVE_ENABLED", True)


def pattern_live_alerts_enabled() -> bool:
    """Live hit alerts on/off (``PATTERN_LIVE_ALERTS``, default off).

    Read at call time by the alerts sink on each flush (unlike the
    startup-captured ``pattern_live_log_dir``), so flips apply without a
    restart.
    """
    return _bool("PATTERN_LIVE_ALERTS", False)


def pattern_live_alert_min_confidence() -> float:
    """Minimum hit confidence that alerts (default 90).

    ``PATTERN_LIVE_ALERT_MIN_CONFIDENCE``; garbage env falls back to 90.
    Read at call time by the alerts sink on each flush, so flips apply
    without a restart.
    """
    return _float("PATTERN_LIVE_ALERT_MIN_CONFIDENCE", 90.0)


def pattern_live_ws_provisional_enabled() -> bool:
    """Provisional (still-forming) bars over the live WS (default off).

    ``PATTERN_LIVE_WS_PROVISIONAL``. Reads the env at call time, but the
    provisional feed is captured ONCE at startup when it is registered -
    flipping it mid-run needs a restart.
    """
    return _bool("PATTERN_LIVE_WS_PROVISIONAL", False)


def pattern_live_detect_workers() -> int:
    """Process-pool workers for live detection batches (default 4).

    ``0`` (or negative, clamped to 0) means inline sequential detection --
    no pool is created. Garbage env falls back to 4. The accessor reads
    the env at call time, but the pool is built ONCE at task startup from
    it, so changing it mid-run needs a restart.
    """
    return max(0, _int("PATTERN_LIVE_DETECT_WORKERS", 4))


def pattern_live_poll_interval_sec() -> int:
    """Nominal poll cadence in seconds (default 60, floored at 5).

    The task aligns polls to the next minute boundary +2s for values <= 62.
    WARNING: a value > 62 is NOT aligned -- polls happen every N seconds
    and permanently drop the intervening minutes, because the batch
    snapshot source has no backfill for a missed ``prev`` bar. Keep <= 60.
    Re-read every cycle.
    """
    return max(5, _int("PATTERN_LIVE_POLL_INTERVAL_SEC", 60))


def pattern_live_universe_mode() -> str:
    """``"tradeable"`` (default) or ``"core"``; anything else -> ``"tradeable"``."""
    mode = _str("PATTERN_LIVE_UNIVERSE", "tradeable").strip().lower()
    return mode if mode in ("core", "tradeable") else "tradeable"


def pattern_live_watchlist() -> list[str]:
    """Operator watchlist symbols (``PATTERN_LIVE_WATCHLIST``, comma-separated).

    Upper-cased, de-duplicated, order-preserved; empty env -> ``[]``.
    """
    seen: set[str] = set()
    out: list[str] = []
    for part in _str("PATTERN_LIVE_WATCHLIST", "").split(","):
        sym = part.strip().upper()
        if sym and sym not in seen:
            seen.add(sym)
            out.append(sym)
    return out


def _pattern_live_warn_if_committable_log_dir(candidate: Path) -> None:
    """Warn (only) when an env log dir lands in the tracked repo tree.

    The live loop writes ``bars-*.jsonl``/``hits-*.jsonl`` there; outside
    the experiments/data prefixes those files are committable (not
    gitignored). Operator-trusted env: warn and keep the path verbatim --
    never reject or fall back. Advisory only; never raises.
    """
    try:
        resolved = candidate.resolve()
        root = Path(__file__).resolve().parents[2]
        if not resolved.is_relative_to(root):
            return
        allowed = (
            root / "stock-screener-ui" / "experiments" / "data",
            root / "experiments" / "data",
        )
        if any(resolved.is_relative_to(prefix) for prefix in allowed):
            return
        logger.warning(
            "PATTERN_LIVE_LOG_DIR=%s resolves inside the repo but outside "
            "experiments/data/: live bars-*.jsonl/hits-*.jsonl written "
            "there would be committable (not gitignored). Point it at "
            "experiments/data/pattern_cache/live or a path outside the "
            "repo. Using the path unchanged.",
            resolved,
        )
    except Exception:
        return


def pattern_live_log_dir() -> Path:
    """Live loop log dir: ``PATTERN_LIVE_LOG_DIR`` or the pattern_cache default.

    Captured ONCE at task startup (RingStore + hit sink); needs a restart
    to change mid-run. An explicit env value is returned verbatim (after a
    warn-only committable-path check); the default never warns.
    """
    raw = _str("PATTERN_LIVE_LOG_DIR", "").strip()
    if not raw:
        return PATTERN_LIVE_LOG_DIR_DEFAULT
    candidate = Path(raw)
    _pattern_live_warn_if_committable_log_dir(candidate)
    return candidate
