"""Watch snapshots precompute the ``live`` job universe (Option A).

Live hits persist under job ``universe="live"`` (``pattern_live_task``
sink); pattern setups must arm from them through the store's job-universe
JOIN without resolving constituents via ``universes.get_universe``.
Mocking mirrors ``test_chart_patterns_watch_snapshot.py`` (stubbed
``arm``/``live``, isolated snapshot dict) and
``test_chart_patterns_watch.py`` (stubbed ``store.query_results``).
"""

from __future__ import annotations

import pytest

from chart_patterns import watch as watch_mod

pytestmark = pytest.mark.unit


@pytest.fixture
def snapshot_env(monkeypatch):
    """Isolated snapshot: empty in-memory dict, Redis mirror disabled."""
    monkeypatch.setattr(watch_mod, "_SNAPSHOT", {})
    monkeypatch.setattr(
        watch_mod, "_read_mirrored_snapshot", lambda key: (None, None)
    )
    monkeypatch.setattr(
        watch_mod, "_mirror_snapshot", lambda key, payload, ts: None
    )
    return watch_mod._SNAPSHOT


def _row(symbol: str, setup_id: str = "breakout") -> dict:
    return {
        "symbol": symbol,
        "setup_id": setup_id,
        "trigger_level": 105.0,
        "invalidate_level": 95.0,
    }


def _fake_live(rows, *, min_rel_volume=0.7):
    return [{**r, "ltp": 106.0, "state": "triggered"} for r in rows]


def _live_hit(symbol: str = "AAA") -> dict:
    """One armable consolidation hit, as persisted by the live task."""
    return {
        "symbol": symbol,
        "status": "forming",
        "confidence": 60.0,
        "base_days": 120,
        "range_pct": 10.0,
        "breakout_level": 105.0,
        "trendlines": [
            [{"t": "2026-01-01", "price": 105.0}, {"t": "2026-06-01", "price": 105.0}],
            [{"t": "2026-01-01", "price": 95.0}, {"t": "2026-06-01", "price": 95.0}],
        ],
    }


def test_live_in_snapshot_universes():
    assert "live" in watch_mod._SNAPSHOT_UNIVERSES
    assert {"nifty500", "nifty50"} <= set(watch_mod._SNAPSHOT_UNIVERSES)


def _expected_combos() -> list[tuple]:
    """Snapshot combos ``refresh_snapshot`` builds: all setups × universes
    except computed setups for ``live`` (no constituent list to resolve)."""
    return [
        (setup_id, universe, "1D")
        for setup_id, setup in watch_mod.SETUPS.items()
        for universe in watch_mod._SNAPSHOT_UNIVERSES
        if not (universe == "live" and setup.get("kind", "pattern") == "computed")
    ]


def test_refresh_snapshot_builds_live_combos(monkeypatch, snapshot_env):
    """Pattern setups build a ``live`` combo; computed setups skip it."""
    seen: list = []

    def fake_arm(setup_id, *, universe=None, timeframe="1D", **kwargs):
        seen.append((setup_id, universe, timeframe))
        return [_row("AAA", setup_id)]

    monkeypatch.setattr(watch_mod, "arm", fake_arm)
    monkeypatch.setattr(watch_mod, "live", _fake_live)

    built = watch_mod.refresh_snapshot()
    assert built == len(_expected_combos())
    assert sorted(seen) == sorted(_expected_combos())
    assert ("breakout", "live", "1D") in seen
    assert ("near_52w", "live", "1D") not in seen
    assert ("near_52w", "live", "1D") not in snapshot_env
    payload = snapshot_env[("breakout", "live", "1D")][0]
    assert payload["setup"] == "breakout"
    assert payload["items"][0]["symbol"] == "AAA"
    # Computed setups still build their constituent-universe combos.
    assert snapshot_env[("near_52w", "nifty500", "1D")][0]["items"]
    # The endpoint fast path serves the pattern live combo back; the
    # skipped computed/live combo has no snapshot to serve.
    assert watch_mod.get_snapshot("breakout", universe="live")["items"]
    assert watch_mod.get_snapshot("near_52w", universe="live") is None


def test_live_combo_rows_capped_like_other_combos(monkeypatch, snapshot_env):
    """The per-combo row cap applies to ``live`` combos unchanged."""
    live_sizes: list[int] = []

    def fake_arm(setup_id, *, universe=None, timeframe="1D", **kwargs):
        return [_row(f"S{i}", setup_id) for i in range(watch_mod._SNAPSHOT_MAX_ROWS + 10)]

    def fake_live(rows, *, min_rel_volume=0.7):
        live_sizes.append(len(rows))
        return _fake_live(rows, min_rel_volume=min_rel_volume)

    monkeypatch.setattr(watch_mod, "arm", fake_arm)
    monkeypatch.setattr(watch_mod, "live", fake_live)

    watch_mod.refresh_snapshot()
    assert live_sizes  # every combo reached live()
    assert all(n == watch_mod._SNAPSHOT_MAX_ROWS for n in live_sizes)


def test_breakout_live_arm_reads_hits_via_store_join(monkeypatch):
    """Pattern arm with ``universe="live"`` filters store hits by job
    universe — it must never resolve constituents via ``get_universe``."""
    seen: dict = {}

    def fake_query(filters, limit=0):
        seen.update(filters)
        return ([_live_hit()], 1, {})

    def boom_get_universe(uid):
        raise AssertionError(f"get_universe({uid!r}) must not be called")

    monkeypatch.setattr("chart_patterns.store.query_results", fake_query)
    monkeypatch.setattr("chart_patterns.universes.get_universe", boom_get_universe)

    rows = watch_mod.arm("breakout", universe="live", timeframe="1D")
    assert [r["symbol"] for r in rows] == ["AAA"]
    assert seen["universe"] == "live"
    assert seen["pattern_id"] == "consolidation"
    assert seen["timeframe"] == "1D"


def test_refresh_snapshot_skips_computed_live_combo(monkeypatch, snapshot_env):
    """``arm`` is never called for (computed, ``live``) — no ValueError
    warning, no always-empty payload — while every other combo builds."""
    seen: list = []

    def fake_arm(setup_id, *, universe=None, timeframe="1D", **kwargs):
        seen.append((setup_id, universe, timeframe))
        return [_row("AAA", setup_id)]

    monkeypatch.setattr(watch_mod, "arm", fake_arm)
    monkeypatch.setattr(watch_mod, "live", _fake_live)

    watch_mod.refresh_snapshot()

    assert ("near_52w", "live", "1D") not in seen
    assert ("near_52w", "live", "1D") not in snapshot_env
    assert ("near_52w", "nifty500", "1D") in seen
    assert ("near_52w", "nifty50", "1D") in seen
    assert ("breakout", "live", "1D") in seen
    assert ("breakout", "live", "1D") in snapshot_env


def test_refresh_snapshot_breakout_live_from_store_hits(monkeypatch, snapshot_env):
    """End to end: real pattern ``arm`` over ``live`` hits, stubbed ``live``."""
    def fake_query(filters, limit=0):
        if filters.get("universe") == "live":
            return ([_live_hit("LIVE1")], 1, {})
        return ([], 0, {})

    monkeypatch.setattr("chart_patterns.store.query_results", fake_query)
    # Computed screening is out of scope here; refresh skips its live combo.
    monkeypatch.setattr(watch_mod, "_arm_computed", lambda *a, **k: [])
    monkeypatch.setattr(watch_mod, "live", _fake_live)

    watch_mod.refresh_snapshot()

    payload = snapshot_env[("breakout", "live", "1D")][0]
    assert [i["symbol"] for i in payload["items"]] == ["LIVE1"]
    assert payload["items"][0]["state"] == "triggered"
    assert ("near_52w", "live", "1D") not in snapshot_env
