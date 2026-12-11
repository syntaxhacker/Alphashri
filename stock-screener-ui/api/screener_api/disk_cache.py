from __future__ import annotations

import json
import logging
import math
import os
import re
import time
from datetime import datetime
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

_ROOT = Path(__file__).resolve().parents[2]
_DEFAULT_DIR = _ROOT / "experiments" / "data" / "market_screen"
_SCHEMA = 1
_DEFAULT_MAX_AGE_SEC = 3600.0
_DISABLED_VALUES = {"0", "off", "false", "no"}
_persisted: set[tuple[str, str]] = set()


def _resolved_disk_dir() -> Path | None:
    raw = os.environ.get("MARKET_SCREENER_DISK_CACHE")
    if raw is None or not str(raw).strip():
        return _DEFAULT_DIR.resolve()
    if str(raw).strip().lower() in _DISABLED_VALUES:
        return None
    path = Path(str(raw).strip()).expanduser()
    if not path.is_absolute():
        path = _ROOT / path
    return path.resolve()


def _disk_max_age_sec() -> float:
    raw = os.environ.get("MARKET_SCREENER_DISK_MAX_AGE_SEC")
    if raw is None or not str(raw).strip():
        return _DEFAULT_MAX_AGE_SEC
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return _DEFAULT_MAX_AGE_SEC
    if not math.isfinite(value):
        return _DEFAULT_MAX_AGE_SEC
    return max(0.0, value)


def _sanitize_key(cache_key: Any) -> str:
    text = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(cache_key or "").strip())
    text = re.sub(r"\.{2,}", ".", text).lstrip(".")
    return (text or "default")[:120]


def _disk_path(cache_key: Any) -> Path | None:
    directory = _resolved_disk_dir()
    if directory is None:
        return None
    path = directory / f"screener_cache_{_sanitize_key(cache_key)}.json"
    return path if path.parent == directory else None


def _json_safe(value: Any) -> Any:
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(v) for v in value]
    try:
        return str(value)
    except Exception:
        return None


def _is_real_payload(payload: Any) -> bool:
    return (
        isinstance(payload, dict)
        and isinstance(payload.get("approaching"), list)
        and isinstance(payload.get("touched"), list)
        and bool(payload.get("last_updated"))
    )


def persist_screener_disk(cache_key: Any, payload: Any) -> bool:
    if not _is_real_payload(payload):
        return False
    try:
        path = _disk_path(cache_key)
    except Exception as exc:
        log.warning("screener disk cache write failed: %s", type(exc).__name__)
        return False
    if path is None:
        return False
    fingerprint = (str(path), str(payload.get("last_updated")))
    if fingerprint in _persisted:
        return True
    tmp = path.with_name(path.name + ".tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        envelope = {
            "cache_schema": _SCHEMA,
            "cache_key": str(cache_key),
            "saved_at": time.time(),
            "meta": {
                "screener": _json_safe(payload.get("screener")),
                "provider": _json_safe(payload.get("provider")),
                "mode": _json_safe(payload.get("mode")),
                "last_updated": _json_safe(payload.get("last_updated")),
            },
            "payload": _json_safe(payload),
        }
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(envelope, fh, allow_nan=False)
        os.replace(tmp, path)
    except Exception as exc:
        log.warning("screener disk cache write failed: %s", type(exc).__name__)
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass
        return False
    if len(_persisted) > 256:
        _persisted.clear()
    _persisted.add(fingerprint)
    return True


def _saved_ts(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)) and math.isfinite(float(value)):
        return float(value)
    if isinstance(value, str):
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
        except ValueError:
            return None
    return None


def load_screener_disk(cache_key: Any) -> dict[str, Any] | None:
    path = _disk_path(cache_key)
    if path is None:
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except Exception as exc:
        log.warning("screener disk cache load failed: %s", type(exc).__name__)
        return None
    if not isinstance(data, dict):
        return None
    schema = data.get("cache_schema")
    if isinstance(schema, bool) or schema != _SCHEMA:
        return None
    if data.get("cache_key") not in (None, str(cache_key)):
        return None
    saved_ts = _saved_ts(data.get("saved_at"))
    if saved_ts is None:
        return None
    age = time.time() - saved_ts
    if age < -60 or age > _disk_max_age_sec():
        return None
    payload = data.get("payload")
    if not isinstance(payload, dict):
        return None
    if not isinstance(payload.get("approaching"), list) or not isinstance(
        payload.get("touched"), list
    ):
        return None
    return payload
