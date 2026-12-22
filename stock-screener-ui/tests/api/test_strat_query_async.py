"""The strategy journal load must never block the event loop.

`_load_all_trades` globs and parses every journal file for the user; running it
inside the async endpoints stalled every concurrent request for the duration of
the disk read + JSON parse.
"""

import asyncio
import threading
from types import SimpleNamespace

import pytest

import api.strat_api.strat_query as strat_query


def _strategy_stub():
    return SimpleNamespace(name="Stub strategy", to_dict=lambda: {"id": 1})


def _blocking_loader(seen: dict, release: threading.Event):
    def _load(user_id: int):
        seen["user_id"] = user_id
        seen["thread"] = threading.get_ident()
        # Only a free event loop can run the heartbeat and release us; a blocked
        # loop lets the timeout expire instead.
        seen["loop_was_free"] = release.wait(0.5)
        return []

    return _load


async def _heartbeat(release: threading.Event) -> int:
    ticks = 0
    while not release.is_set():
        ticks += 1
        release.set()
        await asyncio.sleep(0)
    return ticks


@pytest.mark.unit
async def test_strategy_performance_loads_journals_off_the_event_loop(monkeypatch):
    loop_thread = threading.get_ident()
    release = threading.Event()
    seen: dict = {}

    monkeypatch.setattr(strat_query, "_load_all_trades", _blocking_loader(seen, release))
    monkeypatch.setattr(
        strat_query, "_sync_get_strategy_performance", lambda db, sid: _strategy_stub()
    )

    beats = asyncio.create_task(_heartbeat(release))
    payload = await strat_query.get_strategy_performance(1, db=object(), user=SimpleNamespace(id=7))
    ticks = await beats

    assert seen["user_id"] == 7
    assert seen["thread"] != loop_thread, "journal load ran on the event loop"
    assert seen["loop_was_free"] is True, "event loop was blocked by the journal load"
    assert ticks >= 1
    assert payload["total_trades"] == 0


@pytest.mark.unit
async def test_strategy_trades_loads_journals_off_the_event_loop(monkeypatch):
    loop_thread = threading.get_ident()
    release = threading.Event()
    seen: dict = {}

    monkeypatch.setattr(strat_query, "_load_all_trades", _blocking_loader(seen, release))
    monkeypatch.setattr(
        strat_query, "_sync_get_strategy_trades", lambda db, sid: _strategy_stub()
    )

    beats = asyncio.create_task(_heartbeat(release))
    payload = await strat_query.get_strategy_trades(1, db=object(), user=SimpleNamespace(id=7))
    ticks = await beats

    assert seen["user_id"] == 7
    assert seen["thread"] != loop_thread, "journal load ran on the event loop"
    assert seen["loop_was_free"] is True, "event loop was blocked by the journal load"
    assert ticks >= 1
    assert payload["total"] == 0
