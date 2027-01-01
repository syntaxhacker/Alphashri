"""Decoupled GET-only Upstox V3 option candles and report-series conversion."""

from __future__ import annotations

import math
import re
from datetime import datetime, timedelta
from urllib.parse import quote

import config
import requests

_BASE_URL = "https://api.upstox.com/v3/historical-candle"
_SOURCE = "upstox_v3_option_ohlc"
_INSTRUMENT_KEY_PATTERN = re.compile(r"^[A-Z0-9]+_[A-Z0-9]+\|[A-Z0-9._-]+$")


def _validated_instrument_key(instrument_key: str) -> str:
    if not isinstance(instrument_key, str) or not _INSTRUMENT_KEY_PATTERN.fullmatch(instrument_key):
        raise ValueError("invalid Upstox instrument_key")
    return instrument_key


def _positive_int(value: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f"{name} must be a positive integer")
    return value


def _number(value) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) else None


def _epoch_sec(value) -> int | None:
    try:
        if isinstance(value, datetime):
            parsed = value
        elif isinstance(value, str) and value.strip():
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        else:
            return None
        # Naive Upstox timestamps are exchange-local, not UTC.
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=config.IST)
        return int(parsed.timestamp())
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def _normalize_candles(rows: list, instrument_key: str) -> list[dict]:
    by_timestamp: dict[int, dict] = {}
    for row in rows:
        if not isinstance(row, (list, tuple)) or len(row) < 5:
            continue
        timestamp = _epoch_sec(row[0])
        o, h, l, c = (_number(value) for value in row[1:5])
        if timestamp is None or any(value is None for value in (o, h, l, c)):
            continue
        volume = _number(row[5]) if len(row) > 5 else 0.0
        oi = _number(row[6]) if len(row) > 6 else None
        by_timestamp[timestamp] = {
            "t": timestamp,
            "o": o,
            "h": h,
            "l": l,
            "c": c,
            "v": 0.0 if volume is None else volume,
            "oi": oi,
            "instrument_key": instrument_key,
            "source": _SOURCE,
        }
    return [by_timestamp[timestamp] for timestamp in sorted(by_timestamp)]


def fetch_option_v3_candles(
    instrument_key: str,
    *,
    days: int = 1,
    interval: int = 1,
    token: str | None = None,
    timeout: float = 10,
) -> list[dict]:
    key = _validated_instrument_key(instrument_key)
    days = _positive_int(days, "days")
    interval = _positive_int(interval, "interval")
    if (
        isinstance(timeout, bool)
        or not isinstance(timeout, (int, float))
        or not math.isfinite(timeout)
        or timeout <= 0
    ):
        raise ValueError("timeout must be a positive finite number")

    resolved_token = getattr(config, "UPSTOX_ANALYTICS_TOKEN", "") if token is None else token
    if not isinstance(resolved_token, str) or not resolved_token.strip():
        raise RuntimeError("Upstox analytics token is required")
    resolved_token = resolved_token.strip()

    encoded_key = quote(key, safe="")
    if days == 1:
        url = f"{_BASE_URL}/intraday/{encoded_key}/minutes/{interval}"
    else:
        to_date = datetime.now(config.IST).date()
        from_date = to_date - timedelta(days=days - 1)
        url = (
            f"{_BASE_URL}/{encoded_key}/minutes/{interval}/"
            f"{to_date.isoformat()}/{from_date.isoformat()}"
        )

    try:
        response = requests.get(
            url,
            headers={
                "Authorization": f"Bearer {resolved_token}",
                "Accept": "application/json",
            },
            timeout=timeout,
        )
    except Exception:
        raise RuntimeError("Upstox V3 option candle request failed") from None

    status_code = getattr(response, "status_code", None)
    if status_code != 200:
        raise RuntimeError(f"Upstox V3 option candles returned HTTP {status_code}")
    try:
        payload = response.json()
    except (TypeError, ValueError):
        raise RuntimeError("Upstox V3 option candles returned invalid JSON") from None
    if not isinstance(payload, dict) or payload.get("status") not in (None, "success"):
        raise RuntimeError("Upstox V3 option candles returned an unsuccessful payload")
    data = payload.get("data")
    rows = data.get("candles") if isinstance(data, dict) else None
    if not isinstance(rows, list):
        raise RuntimeError("Upstox V3 option candles payload has no candle list")
    return _normalize_candles(rows, key)


def nearest_candle(
    candles: list[dict], ts_epoch: float, *, max_age_sec: float = 120
) -> dict | None:
    try:
        timestamp = float(ts_epoch)
        max_age = float(max_age_sec)
    except (TypeError, ValueError, OverflowError):
        raise ValueError("ts_epoch and max_age_sec must be finite numbers") from None
    if not math.isfinite(timestamp) or not math.isfinite(max_age) or max_age < 0:
        raise ValueError("ts_epoch and max_age_sec must be finite numbers; max_age_sec must be >= 0")

    nearest = None
    nearest_timestamp = None
    for candle in candles:
        try:
            candle_timestamp = float(candle["t"])
        except (KeyError, TypeError, ValueError, OverflowError):
            continue
        if not math.isfinite(candle_timestamp) or candle_timestamp > timestamp:
            continue
        if nearest_timestamp is None or candle_timestamp > nearest_timestamp:
            nearest = candle
            nearest_timestamp = candle_timestamp
    if nearest is None or timestamp - nearest_timestamp > max_age:
        return None
    return nearest


def to_option_quotes_series(candles: list[dict], instrument_key: str) -> list[dict]:
    return [
        {
            "t": candle["t"],
            "o": candle["o"],
            "h": candle["h"],
            "l": candle["l"],
            "c": candle["c"],
            "v": candle["v"],
            "bid": None,
            "ask": None,
            "instrument_key": instrument_key,
            "source": _SOURCE,
        }
        for candle in candles
    ]
