"""Admin status endpoints must not run their DB stats on the event loop.

`get_news_queue_status` is polled every few seconds by the admin panel, and its
`_news_queue_stats()` helper opens a connection and runs several SQL queries.
"""

import asyncio
import threading
from types import SimpleNamespace

import pytest

import api.admin_routes as admin_routes


async def _heartbeat(release: threading.Event) -> int:
    ticks = 0
    while not release.is_set():
        ticks += 1
        release.set()
        await asyncio.sleep(0)
    return ticks


@pytest.mark.unit
async def test_news_queue_status_offloads_db_stats(monkeypatch):
    loop_thread = threading.get_ident()
    release = threading.Event()
    seen: dict = {}

    def fake_stats():
        seen["thread"] = threading.get_ident()
        # Only a free event loop can run the heartbeat and release us.
        seen["loop_was_free"] = release.wait(0.5)
        return {
            "queue": {"pending": 0, "processing": 0, "done": 0, "failed": 0, "total": 0},
            "needs_analysis": {"broken_summary": 0, "null_analysis": 0},
            "recent_failures": [],
        }

    monkeypatch.setattr(admin_routes, "_news_queue_stats", fake_stats)
    monkeypatch.setattr(admin_routes, "_require_admin", lambda user: None)

    beats = asyncio.create_task(_heartbeat(release))
    payload = await admin_routes.get_news_queue_status(
        current_user=SimpleNamespace(id=1, is_admin=True)
    )
    ticks = await beats

    assert seen["thread"] != loop_thread, "news-queue stats ran on the event loop"
    assert seen["loop_was_free"] is True, "event loop was blocked by the stats query"
    assert ticks >= 1
    assert payload["queue"]["pending"] == 0
