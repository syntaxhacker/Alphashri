"""Wedge guardrail: concurrent snapshot computes are bounded (2 at a time).

Regression for the 2026-12-11 wedge (listener died under concurrent
force/universe snapshot computes): ``_compute_once`` runs under
``_compute_semaphore`` so at most two scan+shape+aggregate computes
materialize frames at once; further distinct-key computes block in their
own compute thread until a slot frees. Same-key joining is singleflight's
job and unaffected. No network: the inner compute is replaced with a
blocking stub.
"""

from __future__ import annotations

import sys
import threading
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit

from api.market_screen import snapshot as snapshot_mod  # noqa: E402


def test_compute_semaphore_bounds_concurrent_computes(monkeypatch):
    entered: list[str] = []
    release = threading.Event()

    def fake_inner(universe, limit):
        entered.append(universe)
        release.wait(timeout=10)
        return [], "streaming", "v1", time.time(), None

    monkeypatch.setattr(snapshot_mod, "_compute_once_inner", fake_inner)

    universes = ["all_equity", "nifty500", "us"]
    threads = [
        threading.Thread(
            target=lambda u=u: snapshot_mod._compute_once(u, 10), daemon=True
        )
        for u in universes
    ]
    try:
        threads[0].start()
        threads[1].start()
        deadline = time.time() + 5
        while len(entered) < 2 and time.time() < deadline:
            time.sleep(0.01)
        assert len(entered) == 2

        # Third distinct-key compute must block on the semaphore, not enter.
        threads[2].start()
        time.sleep(0.3)
        assert len(entered) == 2

        release.set()
        for thread in threads:
            thread.join(timeout=5)
        assert set(entered) == set(universes)
    finally:
        release.set()
        for thread in threads:
            thread.join(timeout=5)
