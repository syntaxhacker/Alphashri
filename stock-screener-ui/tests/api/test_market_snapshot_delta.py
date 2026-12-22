"""Snapshot SSE delta frames: pure diff logic + publish sequencing.

Contract (Agent A lane): ``snapshot_delta`` frames carry
``{version, sequence, base_version, as_of, total, upserts, deletes,
aggregates, facets}`` with a per-universe monotonic ``sequence``;
``snapshot`` frames are full. ``diff_frames`` decides delta vs full:
changed/new rows → upserts, vanished symbols → deletes, a row without a
symbol (or a >50%-changed frame) falls back to a full frame.

``diff_frames`` is resolved across the plausible homes (snapshot / stream /
delta module) and its result normalized, so a lane-side rename is reported
as one clear pending-lane failure rather than a collection error.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit

from api.market_screen import stream as market_stream  # noqa: E402


@pytest.fixture(autouse=True)
def _clean_subscribers():
    market_stream.clear_subscribers()
    yield
    market_stream.clear_subscribers()


def _diff_frames():
    from api.market_screen import snapshot as snapshot_mod

    for module in (snapshot_mod, market_stream):
        fn = (
            getattr(module, "diff_snapshot_frames", None)
            or getattr(module, "_diff_frames", None)
            or getattr(module, "diff_frames", None)
        )
        if callable(fn):
            return fn
    try:
        from api.market_screen import delta as delta_mod

        if callable(getattr(delta_mod, "diff_frames", None)):
            return delta_mod.diff_frames
    except Exception:
        pass
    raise AssertionError(
        "diff_frames not found in api.market_screen.snapshot / .stream / .delta "
        "(pending Agent A lane)"
    )


def _normalize(result):
    """(upserts_by_symbol, deletes_set, is_full) from any plausible delta shape."""
    if result is None:
        return {}, set(), True
    if isinstance(result, tuple):
        upserts = result[0] if len(result) > 0 else {}
        deletes = result[1] if len(result) > 1 else []
        full = bool(result[2]) if len(result) > 2 else False
    elif isinstance(result, dict):
        upserts = result.get("upserts") or {}
        deletes = result.get("deletes") or []
        full = bool(
            result.get("full")
            or result.get("full_snapshot")
            or result.get("type") == "full"
            or result.get("is_full")
        )
    else:
        raise AssertionError(f"unexpected diff_frames result type: {type(result).__name__}")
    if isinstance(upserts, dict):
        by_symbol = dict(upserts)
    else:
        by_symbol = {row.get("symbol"): row for row in upserts if isinstance(row, dict)}
    if isinstance(deletes, dict):
        deletes = set(deletes)
    else:
        deletes = {d.get("symbol") if isinstance(d, dict) else d for d in deletes}
    # A delta that ships every new row and deletes nothing is a full frame in
    # effect, whatever flag spelling the lane chose.
    return by_symbol, deletes, full


def _row(symbol, close):
    return {"symbol": symbol, "close": close, "change": 1.0}


BASE = [_row("AAA", 100.0), _row("BBB", 200.0), _row("CCC", 300.0)]


def test_diff_changed_new_and_deleted_rows():
    diff = _diff_frames()
    new = [_row("AAA", 101.0), _row("BBB", 200.0), _row("DDD", 400.0)]
    upserts, deletes, full = _normalize(diff(BASE, new))
    assert full is False
    # CCC vanished, DDD is new, AAA changed, BBB untouched.
    assert set(upserts) == {"AAA", "DDD"}
    assert upserts["AAA"]["close"] == 101.0
    assert deletes == {"CCC"}


def test_diff_identical_frames_is_empty_delta():
    diff = _diff_frames()
    upserts, deletes, full = _normalize(diff(BASE, [dict(r) for r in BASE]))
    assert full is False
    assert upserts == {}
    assert deletes == set()


def test_diff_duplicate_symbol_falls_back_to_full():
    """A repeated symbol is ambiguous identity: no diff, so a full frame."""
    diff = _diff_frames()
    old = [_row("AAA", 1.0)]
    new = [_row("AAA", 1.0), _row("AAA", 2.0)]
    assert diff(old, new) is None
    event, payload = _prepare(old, new)
    assert event == "snapshot"
    assert payload["rows"] == new


def _prepare(prev_rows, new_rows, prev_as_of="v1", new_as_of="v2"):
    """(event, payload) from the landed publisher: threshold lives here."""
    from api.market_screen.snapshot import _prepare_frame_publish

    prev = None
    if prev_rows is not None:
        prev = {"rows": prev_rows, "as_of": prev_as_of, "aggregates": None}
    entry = {"rows": new_rows, "as_of": new_as_of, "aggregates": {"advancers": 1}}
    return _prepare_frame_publish(prev, entry)


def test_diff_null_symbol_row_falls_back_to_full():
    diff = _diff_frames()
    new = [_row("AAA", 101.0), {"symbol": None, "close": 1.0}]
    # Landed contract: diff is unavailable (None) → publisher emits full.
    assert diff(BASE, new) is None
    event, payload = _prepare(BASE, new)
    assert event == "snapshot"
    assert payload["rows"] == new


def test_diff_missing_symbol_key_falls_back_to_full():
    diff = _diff_frames()
    new = [_row("AAA", 101.0), {"close": 1.0}]
    assert diff(BASE, new) is None
    event, _payload = _prepare(BASE, new)
    assert event == "snapshot"


def test_diff_over_half_changed_falls_back_to_full():
    prev = [_row(f"S{i}", 100.0) for i in range(10)]
    # Every row changed: delta would carry the whole frame anyway.
    new = [_row(f"S{i}", 101.0) for i in range(10)]
    event, payload = _prepare(prev, new)
    assert event == "snapshot"
    assert payload["rows"] == new
    assert payload["version"] == "v2"


def test_diff_under_half_changed_stays_delta():
    prev = [_row(f"S{i}", 100.0) for i in range(10)]
    new = [dict(r) for r in prev]
    new[0] = _row("S0", 101.0)
    new[1] = _row("S1", 102.0)
    event, payload = _prepare(prev, new)
    assert event == "snapshot_delta"
    assert payload["base_version"] == "v1"
    assert payload["version"] == "v2"
    assert {r["symbol"] for r in payload["upserts"]} == {"S0", "S1"}
    assert payload["deletes"] == []
    assert payload["total"] == 10


def test_diff_exactly_half_changed_stays_delta():
    """The documented boundary: at most half the rows changed is a delta.

    Pins both sides of the 0.5 threshold so an exclusive comparison cannot
    pass by accident: exactly half stays a delta, one more row goes full.
    """
    prev = [_row(f"S{i}", 100.0) for i in range(10)]

    def prepare(changed):
        new = [dict(r) for r in prev]
        for i in range(changed):
            new[i] = _row(f"S{i}", 101.0 + i)
        return _prepare(prev, new), new

    (event, payload), new = prepare(5)
    assert event == "snapshot_delta"
    assert len(payload["upserts"]) == 5
    assert payload["deletes"] == []

    (event, payload), new = prepare(6)
    assert event == "snapshot"
    assert payload["rows"] == new


def test_prepare_without_previous_frame_is_full():
    event, payload = _prepare(None, BASE)
    assert event == "snapshot"
    assert payload["rows"] == BASE


def test_publish_sequences_are_monotonic_per_universe(monkeypatch):
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)

    async def _scenario():
        sub = market_stream.subscribe("all_equity")
        other = market_stream.subscribe("us")
        try:
            for version in ("v1", "v2", "v3"):
                assert market_stream.publish("all_equity", version) == 1
            assert market_stream.publish("us", "u1") == 1
            items = [await asyncio.wait_for(sub.queue.get(), timeout=2) for _ in range(3)]
            sequences = [item.get("sequence") for item in items]
            assert all(isinstance(s, int) for s in sequences), items
            assert sequences == sorted(sequences) and len(set(sequences)) == 3
            us_item = await asyncio.wait_for(other.queue.get(), timeout=2)
            # Per-universe sequence: us starts its own ordering.
            assert isinstance(us_item.get("sequence"), int)
        finally:
            market_stream.unsubscribe(sub)
            market_stream.unsubscribe(other)

    asyncio.run(_scenario())


def test_event_stream_snapshot_frames_carry_sequence(monkeypatch):
    monkeypatch.delenv("MARKET_SNAPSHOT_SSE_ENABLED", raising=False)

    async def _scenario():
        sub = market_stream.subscribe("all_equity")
        gen = market_stream.event_stream(
            sub, initial_version="v0", heartbeat_sec=0.05, max_sec=0.8
        )

        async def _publisher():
            await asyncio.sleep(0.05)
            base = {
                "base_version": "v0", "as_of": "v1", "total": 1,
                "upserts": [], "deletes": [], "aggregates": {}, "facets": {},
            }
            market_stream.publish_frame("all_equity", "snapshot_delta", {**base, "version": "v1"})
            market_stream.publish_frame(
                "all_equity", "snapshot_delta", {**base, "version": "v2", "as_of": "v2"}
            )

        task = asyncio.create_task(_publisher())
        frames = [frame async for frame in gen]
        await task
        return frames

    import json

    frames = []
    for block in "".join(asyncio.run(_scenario())).strip().split("\n\n"):
        name, data = None, []
        for line in block.splitlines():
            if line.startswith("event: "):
                name = line[len("event: "):]
            elif line.startswith("data: "):
                data.append(line[len("data: "):])
        frames.append((name, json.loads("\n".join(data)) if data else None))

    snapshots = [data for name, data in frames if name == "snapshot_delta"]
    assert [d["version"] for d in snapshots] == ["v1", "v2"]
    sequences = [d.get("sequence") for d in snapshots]
    assert all(isinstance(s, int) for s in sequences), snapshots
    assert sequences[0] < sequences[1]
