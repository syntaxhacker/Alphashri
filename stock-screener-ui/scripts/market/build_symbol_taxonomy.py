#!/usr/bin/env python3
"""Build data/symbol_taxonomy.json (sector/industry snapshot) from ONE TV frame.

The taxonomy endpoint (``api/symbol_taxonomy.py``) reads this file; it NEVER
calls TradingView per request. This offline script is the only place the
TradingView ``sector``/``industry`` frame is consumed, and it scans it ONCE via
the existing rotation/TradingView frame (``api.rotation._fetch_rotation_frame``).

Run (project venv, from repo root):
    .venv/bin/python scripts/market/build_symbol_taxonomy.py
    .venv/bin/python scripts/market/build_symbol_taxonomy.py --output /path/symbol_taxonomy.json

Output shape:
    {
      "as_of": "<ISO IST>",
      "source": "TradingView scanner (india) — api.rotation shared frame, single scan",
      "symbols": {"HDFCBANK": {"sector": "Finance", "industry": "Banks"}, ...}
    }

Only rows carrying a non-empty ``sector`` OR ``industry`` are written (no
guessing, no blank rows). A failed/empty scan exits non-zero WITHOUT overwriting
a previously good snapshot.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

import config  # noqa: E402
from api.tv.symbols import normalize_tv_symbol  # noqa: E402

DEFAULT_OUTPUT = _REPO_ROOT / "data" / "symbol_taxonomy.json"
DEFAULT_SOURCE = "TradingView scanner (india) — api.rotation shared frame, single scan"


def _clean(value: Any) -> Optional[str]:
    """Return a stripped string or None for NaN/blank/'nan' placeholders."""
    if value is None:
        return None
    if isinstance(value, float) and math.isnan(value):
        return None
    text = str(value).strip()
    if not text or text.lower() in ("nan", "none", "null", "<na>"):
        return None
    return text


def build_snapshot(frame: Any, *, as_of: Optional[str] = None, source: Optional[str] = None) -> dict:
    """Pure builder: fold a TradingView frame into the snapshot payload.

    ``frame`` is any pandas DataFrame (or object exposing ``columns``, ``empty``
    and ``to_dict("records")``). No I/O, no clock, no network — fully testable.
    """
    payload = {
        "as_of": as_of or datetime.now(config.IST).isoformat(),
        "source": source or DEFAULT_SOURCE,
        "symbols": {},
    }
    columns = set(getattr(frame, "columns", ())) if frame is not None else set()
    if not columns or "name" not in columns or getattr(frame, "empty", True):
        return payload

    for row in frame.to_dict("records"):
        sym = normalize_tv_symbol(row.get("name"))
        if not sym:
            continue
        sector = _clean(row.get("sector"))
        industry = _clean(row.get("industry"))
        if sector is None and industry is None:
            continue  # no classification — do not emit a blank/guessed row
        payload["symbols"][sym] = {"sector": sector, "industry": industry}
    return payload


def _fetch_frame_once(market: str):
    """One scan of the existing rotation/TradingView frame (never per request)."""
    from api.rotation import _fetch_rotation_frame

    return _fetch_rotation_frame(market)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--market", default="india", help="Scanner market (Phase 1: india)")
    parser.add_argument(
        "--output", default=str(DEFAULT_OUTPUT), help="Destination JSON (default: data/symbol_taxonomy.json)"
    )
    args = parser.parse_args(argv)

    try:
        frame = _fetch_frame_once(args.market)
    except Exception as exc:
        print(f"symbol-taxonomy build: TradingView frame fetch failed: {exc}", file=sys.stderr)
        return 1

    snapshot = build_snapshot(
        frame,
        source=DEFAULT_SOURCE.replace("(india)", f"({args.market})"),
    )
    count = len(snapshot["symbols"])
    if count == 0:
        print(
            "symbol-taxonomy build: frame carried no sector/industry rows — "
            "existing snapshot left untouched",
            file=sys.stderr,
        )
        return 1

    target = Path(args.output)
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(target.suffix + ".tmp")
    tmp.write_text(json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(target)  # atomic: never expose a half-written snapshot
    print(f"Wrote {count} symbols to {target} (as_of {snapshot['as_of']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
