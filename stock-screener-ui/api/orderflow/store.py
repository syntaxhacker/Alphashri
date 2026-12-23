"""Session-file helpers for recorded order flow.

One JSONL file per contract per session. Records are append-only and tiny
(prints plus one book snapshot per second), so a full NIFTY session stays in
the tens of megabytes rather than the 2 GB the old tick journal reached.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Iterable, Optional

from api.market_data_retention import maybe_prune

ROOT = Path("experiments/data/orderflow")

_SAFE = re.compile(r"[^A-Za-z0-9_.-]+")


def safe_symbol(symbol: str) -> str:
    return _SAFE.sub("_", (symbol or "session").strip()) or "session"


def session_dir(date: str, root: Optional[Path] = None) -> Path:
    return (root or ROOT) / date


def session_path(date: str, symbol: str, root: Optional[Path] = None) -> Path:
    return session_dir(date, root) / f"{safe_symbol(symbol)}.jsonl"


def meta_path(date: str, symbol: str, root: Optional[Path] = None) -> Path:
    return session_dir(date, root) / f"{safe_symbol(symbol)}.meta.json"


def append_events(handle, events: Iterable[dict[str, Any]]) -> int:
    written = 0
    for event in events:
        handle.write(json.dumps(event, separators=(",", ":"), default=str))
        handle.write("\n")
        written += 1
    if written:
        handle.flush()
        # Throttled, fail-soft retention scan of the recorded tree.
        name = getattr(handle, "name", None)
        if isinstance(name, str) and name:
            maybe_prune(Path(name))
    return written


def read_records(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    out: list[dict[str, Any]] = []
    with path.open("r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(row, dict):
                out.append(row)
    return out


def read_meta(date: str, symbol: str, root: Optional[Path] = None) -> dict[str, Any]:
    path = meta_path(date, symbol, root)
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def write_meta(date: str, symbol: str, meta: dict[str, Any], root: Optional[Path] = None) -> None:
    path = meta_path(date, symbol, root)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(meta, indent=2, default=str), encoding="utf-8")
