#!/usr/bin/env python3
"""Build the embedded snapshot payload for the standalone market-flow POC.

Fetches the authenticated India snapshot, aggregates sector money flow and
injects a compact JSON frame into index.html between PAYLOAD markers.
"""

from __future__ import annotations

import argparse
import json
import urllib.error
import urllib.request
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

API = "http://localhost:8765"
LOGIN = f"{API}/api/auth/login"
SNAPSHOT = f"{API}/api/market/snapshot?market=india"
CREDENTIALS = {"email": "qa@test.com", "password": "qa123"}
TOP_STOCKS = 220

SHORT = {
    "Finance": "Finance",
    "Producer Manufacturing": "Producer Mfg",
    "Technology Services": "Tech Services",
    "Non-Energy Minerals": "Non-Energy Min",
    "Electronic Technology": "Electronic Tech",
    "Consumer Durables": "Cons Durables",
    "Health Technology": "Health Tech",
    "Utilities": "Utilities",
    "Miscellaneous": "Misc",
    "Energy Minerals": "Energy",
    "Process Industries": "Process Ind",
    "Consumer Non-Durables": "Cons Non-Dur",
    "Transportation": "Transport",
    "Industrial Services": "Ind Services",
    "Communications": "Comms",
    "Retail Trade": "Retail",
    "Consumer Services": "Cons Services",
    "Distribution Services": "Distribution",
    "Health Services": "Health Services",
    "Commercial Services": "Comm Services",
    "Unclassified": "Unclassified",
}


def _request(url: str, payload: dict | None = None, token: str | None = None) -> dict:
    data = json.dumps(payload).encode() if payload is not None else None
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, data=data, headers=headers)
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def fetch_snapshot() -> dict:
    token = _request(LOGIN, CREDENTIALS).get("access_token")
    if not token:
        raise RuntimeError("login returned no access_token")
    return _request(SNAPSHOT, token=token)


def cr(value: float) -> float:
    """rupees -> crore rupees, rounded for a compact embed."""
    return round((value or 0.0) / 1e7, 2)


def rnd(value: float) -> float:
    return round(value or 0.0, 3)


def sign_change(value: float) -> int:
    return 1 if value > 0 else -1 if value < 0 else 0


def build(snapshot: dict) -> dict:
    rows = snapshot.get("rows") or []
    buckets: dict[str, dict] = defaultdict(
        lambda: {"turnover": 0.0, "net": 0.0, "f5": 0.0, "adv": 0, "dec": 0, "count": 0, "change_w": 0.0, "change5_w": 0.0}
    )
    for row in rows:
        name = row.get("sector") or "Unclassified"
        value = row.get("value_traded") or 0.0
        change = row.get("change") or 0.0
        change5 = row.get("change_5m") or 0.0
        bucket = buckets[name]
        bucket["turnover"] += value
        bucket["net"] += value * sign_change(change)
        bucket["f5"] += value * sign_change(change5)
        bucket["change_w"] += value * change
        bucket["change5_w"] += value * change5
        bucket["adv"] += change > 0
        bucket["dec"] += change < 0
        bucket["count"] += 1

    ordered = sorted(buckets.items(), key=lambda item: -item[1]["turnover"])
    index_of = {name: i for i, (name, _) in enumerate(ordered)}
    sectors = [
        {
            "n": name,
            "s": SHORT.get(name, name[:13]),
            "t": cr(data["turnover"]),
            "f": cr(data["net"]),
            "m": cr(data["f5"]),
            "a": data["adv"],
            "d": data["dec"],
            "c": data["count"],
            "ch": rnd(data["change_w"] / data["turnover"]) if data["turnover"] else 0.0,
            "h": rnd(data["change5_w"] / data["turnover"]) if data["turnover"] else 0.0,
        }
        for name, data in ordered
    ]

    top = sorted(rows, key=lambda row: -(row.get("value_traded") or 0.0))[:TOP_STOCKS]
    stocks = [
        {
            "s": row.get("symbol"),
            "i": index_of[row.get("sector") or "Unclassified"],
            "c": rnd(row.get("change") or 0.0),
            "m": rnd(row.get("change_5m") or 0.0),
            "v": cr(row.get("value_traded") or 0.0),
            "r": rnd(row.get("relative_volume") or 0.0),
        }
        for row in top
    ]

    totals = {
        "turnover": cr(sum(item["t"] * 1e7 for item in sectors)),
        "net": cr(sum(item["f"] * 1e7 for item in sectors)),
        "f5": cr(sum(item["m"] * 1e7 for item in sectors)),
        "adv": sum(item["a"] for item in sectors),
        "dec": sum(item["d"] for item in sectors),
        "count": sum(item["c"] for item in sectors),
    }
    return {
        "as_of": snapshot.get("as_of"),
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "universe": snapshot.get("universe", "india"),
        "source": "GET /api/market/snapshot?market=india",
        "totals": totals,
        "sectors": sectors,
        "stocks": stocks,
    }


MARKER_START = '<script id="mf-payload" type="application/json">'
MARKER_END = "</script>"


def inject(html_path: Path, payload: dict) -> None:
    html = html_path.read_text()
    start = html.index(MARKER_START) + len(MARKER_START)
    end = html.index(MARKER_END, start)
    embedded = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
    html_path.write_text(html[:start] + embedded + html[end:])


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, help="saved snapshot JSON (default: fetch from API)")
    parser.add_argument("--snapshot-out", type=Path, help="optional raw snapshot dump")
    parser.add_argument("--payload-out", type=Path, help="optional payload JSON dump")
    parser.add_argument("--inject", type=Path, help="index.html to inject the payload into")
    args = parser.parse_args()

    snapshot = json.loads(args.input.read_text()) if args.input else fetch_snapshot()
    if args.snapshot_out:
        args.snapshot_out.write_text(json.dumps(snapshot, separators=(",", ":")))
    payload = build(snapshot)
    if args.payload_out:
        args.payload_out.write_text(json.dumps(payload, separators=(",", ":")))
    if args.inject:
        inject(args.inject, payload)

    print(f"as_of       {payload['as_of']}")
    print(f"sectors     {len(payload['sectors'])}")
    print(f"tiles       {len(payload['stocks'])}")
    print(f"rows read   {payload['totals']['count']}")
    print(f"turnover    {payload['totals']['turnover']:,.0f} cr")
    print(f"net flow    {payload['totals']['net']:,.0f} cr")
    print(f"embedded    {len(json.dumps(payload, separators=(',', ':'))):,} bytes")


if __name__ == "__main__":
    main()
