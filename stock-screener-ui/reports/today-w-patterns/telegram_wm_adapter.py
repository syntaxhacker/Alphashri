"""Read-only adapter over the live Telegram W/M alert ledger.

Consumers (e.g. the admin Pattern Parameters engine) can read the exact alerts
sent to Telegram without importing the legacy HTML monitor. This module only
reads the JSONL ledger, the PRE message-id store and the chart directory.
"""
from __future__ import annotations

import importlib.util
import json
import re
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable

try:
    import config as _config
except ModuleNotFoundError:  # loaded by file path from outside the UI directory
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    import config as _config

IST = _config.IST

DEFAULT_SYMBOLS = ("NIFTY", "SENSEX")

_LEDGER_NAME = "live_ws_wm_alerts.jsonl"
_PRE_MESSAGES_NAME = "telegram_pre_messages.json"
_CHARTS_DIR = "ws_charts"
_PRE_REF_MAX_AGE_SEC = 7200

_MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}
_HUMAN_IST = re.compile(
    r"^\s*(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})[,\s]+"
    r"(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?\s*(?:IST)?\s*$",
    re.IGNORECASE,
)
_HUMAN_DATE_ONLY = re.compile(r"^\s*(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})\s*$", re.IGNORECASE)
_ISO_DATE_ONLY = re.compile(r"^\s*(\d{4})-(\d{2})-(\d{2})\s*$")
_TIMESTAMP_FIELDS = (
    "decision_ts_ist",
    "breakout_ts_ist",
    "tick_ts_ist",
    "alert_ts_ist",
    "telegram_sent_ts_ist",
)


def _artifact_paths_module():
    """Load _artifact_paths.py by path (its directory has a hyphen)."""
    name = "_telegram_wm_adapter_artifact_paths"
    if name in sys.modules:
        return sys.modules[name]
    path = Path(__file__).with_name("_artifact_paths.py")
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        return None
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


def wm_root() -> Path:
    """Resolve the shared W/M artifact root without importing legacy monitors."""
    mod = _artifact_paths_module()
    if mod is not None:
        return Path(mod.wm_artifact_root())
    return Path("/workspaces/test-rag/.agent-artifacts/w-m-research")


def parse_ist(s: str) -> str | None:
    """Parse a human IST or ISO timestamp into an ISO string with +05:30.

    Returns None on invalid/missing input; never raises on malformed ledger data.
    """
    if s is None or not isinstance(s, (str, int, float)):
        return None
    text = str(s).strip()
    if not text:
        return None

    m = _HUMAN_IST.match(text)
    if m:
        day, mon, year, hour, minute, second, meridiem = m.groups()
        month = _MONTHS.get(mon.lower())
        if month is None:
            return None
        try:
            h = int(hour)
            mi = int(minute)
            sec = int(second or 0)
            if meridiem:
                if not 1 <= h <= 12:
                    return None
                pm = meridiem.lower() == "pm"
                if h == 12:
                    h = 12 if pm else 0
                elif pm:
                    h += 12
            elif 1 <= h <= 12:
                # 12-hour clock without AM/PM is ambiguous; never guess.
                return None
            dt = datetime(int(year), month, int(day), h, mi, sec, tzinfo=IST)
            return dt.isoformat()
        except (ValueError, TypeError, OverflowError):
            return None

    try:
        date_only = datetime.strptime(text, "%Y-%m-%d")
        return date_only.replace(tzinfo=IST).isoformat()
    except ValueError:
        pass

    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=IST)
        else:
            dt = dt.astimezone(IST)
        return dt.isoformat()
    except (ValueError, TypeError, OverflowError):
        return None


def _to_dt(iso: str | None) -> datetime | None:
    if not iso:
        return None
    try:
        return datetime.fromisoformat(iso)
    except (ValueError, TypeError):
        return None


def _normalize_symbols(symbols: Iterable[str] | str | None) -> set[str]:
    if symbols is None:
        return {s.upper() for s in DEFAULT_SYMBOLS}
    if isinstance(symbols, str):
        return {symbols.strip().upper()}
    return {str(s).strip().upper() for s in symbols if str(s).strip()}


def _load_json_dict(path: Path) -> dict[str, Any]:
    try:
        if not path.is_file():
            return {}
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}


def _parse_bound(value: str | None, name: str, *, end_of_day: bool = False) -> str | None:
    """Parse a since/until bound or raise ValueError on a non-empty invalid one."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError(f"Invalid {name} bound: {value!r}")
    text = value.strip()
    if not text:
        return None

    day = None
    m = _HUMAN_DATE_ONLY.match(text)
    if m:
        month = _MONTHS.get(m.group(2).lower())
        if month is not None:
            try:
                day = datetime(int(m.group(3)), month, int(m.group(1))).date()
            except ValueError:
                day = None
    else:
        m = _ISO_DATE_ONLY.match(text)
        if m:
            try:
                day = datetime(int(m.group(1)), int(m.group(2)), int(m.group(3))).date()
            except ValueError:
                day = None
    if day is not None:
        if end_of_day:
            return datetime.combine(day, datetime.max.time(), tzinfo=IST).isoformat()
        return datetime.combine(day, datetime.min.time(), tzinfo=IST).isoformat()

    parsed = parse_ist(text)
    if parsed is None:
        raise ValueError(f"Invalid {name} bound: {value!r}")
    return parsed


def _resolve_pre_ref(
    pre_msgs: dict[str, Any],
    symbol: str,
    tf: str,
    kind: str,
    decision_dt: datetime | None,
) -> int | None:
    """Prefer the exact decision key; use the legacy preceding-PRE fallback otherwise."""
    if decision_dt is None:
        return None
    prefix = f"PRE|{symbol}|{tf}|{kind}|"
    candidates = []
    exact_present = False
    for key, val in pre_msgs.items():
        if not isinstance(key, str) or not key.startswith(prefix):
            continue
        key_dt = _to_dt(parse_ist(key[len(prefix):]))
        exact = key_dt is not None and key_dt == decision_dt
        exact_present = exact_present or exact
        when_dt = _to_dt(parse_ist(val.get("ts_ist"))) if isinstance(val, dict) else None
        if when_dt is None:
            continue
        try:
            age = (decision_dt - when_dt).total_seconds()
        except (TypeError, ValueError, OverflowError):
            continue
        if 0 <= age <= _PRE_REF_MAX_AGE_SEC:
            candidates.append((when_dt, key, val, exact))
    exact_candidates = [candidate for candidate in candidates if candidate[3]]
    if exact_candidates:
        candidates = exact_candidates
    elif exact_present:
        return None
    if not candidates:
        return None
    _, _, entry, _ = max(candidates, key=lambda item: (item[0], item[1]))
    mid = entry.get("message_id") if isinstance(entry, dict) else entry
    if not isinstance(mid, (int, str)):
        return None
    try:
        return int(mid) if str(mid).strip() else None
    except (ValueError, TypeError):
        return None


def _chart_path(root: Path, rec: dict[str, Any]) -> str | None:
    try:
        raw_path = rec.get("path")
        if isinstance(raw_path, str):
            name = Path(raw_path.replace("\\", "/")).name
            if name and name not in (".", ".."):
                candidate = root / _CHARTS_DIR / name
                if candidate.is_file():
                    return str(candidate)
                if "/" in raw_path:
                    nested = (root / raw_path).resolve()
                    if nested.is_file() and root.resolve() in nested.parents:
                        return str(nested)
        # Live ledger rows carry a stage badge in `path`; chart files are named
        # {SYMBOL}_{tf}_{kind}_{YYYYMMDD_HHMM}.png by decision time.
        decision_dt = _to_dt(rec.get("decision_ts_ist"))
        if decision_dt is not None:
            derived = root / _CHARTS_DIR / (
                f"{rec.get('symbol')}_{rec.get('tf')}_{rec.get('kind')}_"
                f"{decision_dt.strftime('%Y%m%d_%H%M')}.png"
            )
            if derived.is_file():
                return str(derived)
    except (OSError, ValueError, TypeError):
        return None
    return None


def _send_sort_key(rec: dict[str, Any]) -> str:
    for key in ("telegram_sent_ts_ist", "alert_ts_ist", "tick_ts_ist", "decision_ts_ist"):
        val = rec.get(key)
        if isinstance(val, str) and val:
            return val
    return ""


def _dedupe_key(rec: dict[str, Any]) -> tuple[int, str]:
    # A successful dispatch always beats a failed retry regardless of timestamp.
    return (1 if bool(rec.get("telegram_failed")) else 0, _send_sort_key(rec))


def load_telegram_alerts(
    symbols: Iterable[str] | str | None = DEFAULT_SYMBOLS,
    *,
    since: str | None = None,
    until: str | None = None,
    include_failed: bool = False,
    ledger_path: str | Path | None = None,
    root: str | Path | None = None,
) -> list[dict[str, Any]]:
    """Read and normalize Telegram W/M alerts from the durable JSONL ledger.

    Skips malformed lines, filters by symbol/time/failure state, dedupes by
    (symbol, tf, kind, decision_ts) keeping the earliest send, and returns
    records sorted by decision time ascending.
    """
    root_path = Path(root) if root is not None else (
        Path(ledger_path).parent if ledger_path is not None else wm_root()
    )
    ledger = Path(ledger_path) if ledger_path is not None else root_path / _LEDGER_NAME
    pre_msgs = _load_json_dict(root_path / _PRE_MESSAGES_NAME)
    allowed = _normalize_symbols(symbols)
    since_iso = _parse_bound(since, "since")
    until_iso = _parse_bound(until, "until", end_of_day=True)

    deduped: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    try:
        with ledger.open("r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    row = json.loads(line)
                except (ValueError, TypeError):
                    continue
                if not isinstance(row, dict):
                    continue

                symbol = str(row.get("symbol") or "").strip().upper()
                if symbol not in allowed:
                    continue
                if not include_failed and bool(row.get("telegram_failed")):
                    continue

                rec = dict(row)
                invalid_timestamps = set()
                for field in _TIMESTAMP_FIELDS:
                    if field in rec:
                        parsed = parse_ist(rec[field])
                        if parsed is not None:
                            rec[field] = parsed
                        elif rec[field] is not None:
                            rec[field] = None
                            invalid_timestamps.add(field)
                decision_ts = rec.get("decision_ts_ist")
                if not decision_ts:
                    continue
                rec["decision_ts"] = decision_ts
                if since_iso and decision_ts < since_iso:
                    continue
                if until_iso:
                    if decision_ts > until_iso or invalid_timestamps:
                        continue
                    if any(
                        rec.get(field) and rec[field] > until_iso
                        for field in (
                            "breakout_ts_ist", "tick_ts_ist",
                            "alert_ts_ist", "telegram_sent_ts_ist",
                        )
                    ):
                        continue

                key = (
                    symbol,
                    str(rec.get("tf") or ""),
                    str(rec.get("kind") or ""),
                    decision_ts,
                )
                existing = deduped.get(key)
                if existing is not None and _dedupe_key(existing) <= _dedupe_key(rec):
                    continue

                rec["symbol"] = symbol
                rec["pre_ref"] = _resolve_pre_ref(
                    pre_msgs, symbol, str(rec.get("tf") or ""),
                    str(rec.get("kind") or ""), _to_dt(decision_ts),
                )
                rec["chart_path"] = _chart_path(root_path, rec)
                deduped[key] = rec
    except OSError:
        return []

    return sorted(deduped.values(), key=lambda r: (r["decision_ts"], _send_sort_key(r)))


def to_preview_hits(alerts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Map normalized Telegram alerts to the admin preview hit shape."""
    hits: list[dict[str, Any]] = []
    for alert in alerts:
        if bool(alert.get("telegram_failed")):
            continue
        quality = alert.get("quality")
        neck = None
        conf_close = None
        if isinstance(quality, dict):
            neck = quality.get("neck")
            conf_close = quality.get("conf_close")
        if neck is None:
            neck = alert.get("neckline")
        price = neck if neck is not None else conf_close
        hits.append({
            "symbol": alert.get("symbol"),
            "tf": alert.get("tf"),
            "kind": alert.get("kind"),
            "grade": alert.get("grade"),
            "time": alert.get("decision_ts") or parse_ist(alert.get("decision_ts_ist")),
            "price": price,
            "neckline": neck,
            "alert_ts_ist": alert.get("alert_ts_ist"),
            "pre_ref": alert.get("pre_ref"),
            "source": "telegram",
        })
    return hits
