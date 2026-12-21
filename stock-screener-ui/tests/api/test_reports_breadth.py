"""Breadth endpoint: shape, % change, up-count, and graceful failure."""

from __future__ import annotations

import pytest

from api.reports_api import breadth

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _reset_cache():
    breadth._cache["payload"] = None
    breadth._cache["at"] = 0.0
    yield
    breadth._cache["payload"] = None
    breadth._cache["at"] = 0.0


def _quote(last: float, close: float) -> dict:
    return {"last_price": last, "ohlc": {"close": close}}


def test_breadth_computes_change_and_up_count(monkeypatch):
    data = {
        "NSE_INDEX|Nifty 50": _quote(22_600, 22_687),
        "NSE_INDEX|Nifty Bank": _quote(54_200, 54_300),
        "NSE_INDEX|NIFTY MIDCAP 150": _quote(19_800, 20_600),
        "NSE_INDEX|Nifty Smallcap 500": _quote(18_600, 19_300),
        "NSE_INDEX|Nifty 500": _quote(21_400, 21_600),
    }
    monkeypatch.setattr(
        "scripts.upstox_common.get",
        lambda *a, **k: {"data": data},
    )
    out = breadth.get_breadth()
    assert out["available"] is True
    assert out["count"] == 5
    assert out["up"] == 0
    small = next(r for r in out["rows"] if r["label"] == "SMALL")
    assert small["change_pct"] == pytest.approx(-3.63, abs=0.01)


def test_breadth_is_unavailable_without_quotes(monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("no Upstox token")

    monkeypatch.setattr("scripts.upstox_common.get", boom)
    out = breadth.get_breadth()
    assert out["available"] is False
    assert out["count"] == 0
    assert len(out["rows"]) == 5  # shape stays stable for the UI


def test_breadth_caches_for_a_minute(monkeypatch):
    calls = {"n": 0}

    def fake(*a, **k):
        calls["n"] += 1
        return {"data": {"NSE_INDEX|Nifty 50": _quote(22_600, 22_687)}}

    monkeypatch.setattr("scripts.upstox_common.get", fake)
    breadth.get_breadth()
    breadth.get_breadth()
    assert calls["n"] == 1




@pytest.fixture
def _isolated_files(tmp_path, monkeypatch):
    """Redirect the persisted breadth files and reset the per-minute state."""
    monkeypatch.setattr(breadth, "BREADTH_DIR", tmp_path)
    monkeypatch.setattr(breadth, "LAST_PATH", tmp_path / "last.json")
    monkeypatch.setattr(breadth, "HISTORY_DIR", tmp_path / "history")
    monkeypatch.setattr(breadth, "_last_history_minute", None)
    return tmp_path


def _fixed_now(value: str):
    from datetime import datetime

    return lambda: datetime.fromisoformat(value)


def _rotation(adv=1151, dec=402, pct=74.1, stale=False, as_of="2026-11-18T10:00:00+05:30"):
    return {
        "advances_pct": pct,
        "advances": adv,
        "declines": dec,
        "total": adv + dec,
        "as_of": as_of,
        "stale": stale,
    }


def test_history_appends_full_block_and_updates_last_json(
    monkeypatch, _isolated_files
):
    import json

    monkeypatch.setattr(
        "scripts.upstox_common.get",
        lambda *a, **k: {"data": {"NSE_INDEX|Nifty 50": _quote(22_600, 22_687)}},
    )
    monkeypatch.setattr(breadth, "_rotation_state", lambda: _rotation())
    monkeypatch.setattr(breadth, "_now_ist", _fixed_now("2026-11-18T10:05:30+05:30"))

    breadth.get_breadth()

    path = _isolated_files / "history" / "2026-11-18.jsonl"
    rows = [json.loads(line) for line in path.read_text().splitlines() if line]
    assert len(rows) == 1
    row = rows[0]
    assert row["t"] == "2026-11-18T10:05:30+05:30"
    assert row["advances"] == 1151 and row["declines"] == 402
    assert row["advances_pct"] == 74.1
    assert row["count"] == 1 and row["available"] is True
    assert row["rows"][0]["label"] == "NIFTY"

    last = json.loads((_isolated_files / "last.json").read_text())
    assert last["block"]["advances_pct"] == 74.1
    assert last["at"] > 0


def test_history_dedupes_within_the_same_minute(monkeypatch, _isolated_files):
    monkeypatch.setattr(
        "scripts.upstox_common.get",
        lambda *a, **k: {"data": {"NSE_INDEX|Nifty 50": _quote(22_600, 22_687)}},
    )
    monkeypatch.setattr(breadth, "_rotation_state", lambda: _rotation())
    monkeypatch.setattr(breadth, "_now_ist", _fixed_now("2026-11-18T10:05:30+05:30"))

    breadth.refresh(force=True)
    breadth.refresh(force=True)
    breadth.refresh(force=True)

    path = _isolated_files / "history" / "2026-11-18.jsonl"
    assert len(path.read_text().splitlines()) == 1


def test_history_does_not_duplicate_the_minute_written_before_a_restart(
    monkeypatch, _isolated_files
):
    """A cold process must read the file's last minute, not write it twice."""
    import json

    history = _isolated_files / "history"
    history.mkdir(parents=True)
    path = history / "2026-11-18.jsonl"
    path.write_text(json.dumps({"t": "2026-11-18T10:05:12+05:30", "advances": 1}) + "\n")

    monkeypatch.setattr(breadth, "_now_ist", _fixed_now("2026-11-18T10:05:59+05:30"))
    block = breadth._compose_block({"available": True, "rows": [], "up": 0, "count": 0}, None)
    assert breadth._append_history(block) is False
    assert len(path.read_text().splitlines()) == 1

    monkeypatch.setattr(breadth, "_now_ist", _fixed_now("2026-11-18T10:06:01+05:30"))
    assert breadth._append_history(block) is True
    assert len(path.read_text().splitlines()) == 2


def test_history_keeps_every_day(monkeypatch, _isolated_files):
    """Retention is deliberately none: past sessions are never pruned."""
    monkeypatch.setattr(breadth, "_now_ist", _fixed_now("2026-11-17T15:20:00+05:30"))
    block = breadth._compose_block({"available": True, "rows": [], "up": 0, "count": 0}, None)
    assert breadth._append_history(block) is True
    monkeypatch.setattr(breadth, "_last_history_minute", None)
    monkeypatch.setattr(breadth, "_now_ist", _fixed_now("2026-11-18T09:20:00+05:30"))
    assert breadth._append_history(block) is True

    history = _isolated_files / "history"
    assert sorted(p.name for p in history.glob("*.jsonl")) == [
        "2026-11-17.jsonl",
        "2026-11-18.jsonl",
    ]
    assert len(breadth.read_history("2026-11-17")) == 1
    assert len(breadth.read_history("2026-11-18")) == 1


def _frame(changes):
    import pandas as pd

    return pd.DataFrame(
        {"name": [f"S{i}" for i in range(len(changes))], "change": changes}
    )


def test_cold_rotation_cache_warms_frame_and_returns_fresh_state(
    monkeypatch,
):
    """Regression: the recorder recorded strip-only rows all session whenever
    nobody had opened the rotation page, because ``cached_breadth`` never
    fetches and nothing else built the overview. A cold cache must warm the
    shared frame once and return a fresh A/D state."""
    from api import rotation

    calls = []

    def fake_get_frame(market):
        calls.append(market)
        return _frame([1.0, 2.0, -1.0, -2.0, 0.0])

    monkeypatch.setattr(rotation, "cached_breadth", lambda market: None)
    monkeypatch.setattr(rotation, "_get_frame", fake_get_frame)
    monkeypatch.setattr(breadth, "_now_ist", _fixed_now("2026-12-09T10:00:00+05:30"))

    state = breadth._rotation_state()

    assert calls == ["india"]
    assert (state["advances"], state["declines"], state["total"]) == (2, 2, 4)
    assert state["advances_pct"] == 50.0
    assert state["stale"] is False
    assert state["as_of"] == "2026-12-09T10:00:00+05:30"


def test_stale_rotation_cache_is_refreshed_not_replayed(monkeypatch):
    """An expired overview entry must not be replayed as today's reading all
    afternoon (the frozen ``as_of`` rows in the history files)."""
    from api import rotation

    stale = {
        "advances_pct": 19.0,
        "advances": 100,
        "declines": 400,
        "total": 500,
        "as_of": "2026-12-08T15:00:00+05:30",
        "stale": True,
    }
    monkeypatch.setattr(rotation, "cached_breadth", lambda market: stale)
    monkeypatch.setattr(rotation, "_get_frame", lambda market: _frame([1.0, 1.0, 1.0, -1.0]))
    monkeypatch.setattr(breadth, "_now_ist", _fixed_now("2026-12-09T10:00:00+05:30"))

    state = breadth._rotation_state()

    assert state["advances_pct"] == 75.0
    assert (state["advances"], state["declines"], state["total"]) == (3, 1, 4)
    assert state["stale"] is False
    assert state["as_of"] == "2026-12-09T10:00:00+05:30"


def test_fresh_rotation_cache_does_not_fetch_frame(monkeypatch):
    """A fresh cached reading stays fetch-free: warming only fills cold/stale."""
    from api import rotation

    fresh = _rotation()
    monkeypatch.setattr(rotation, "cached_breadth", lambda market: fresh)
    monkeypatch.setattr(
        rotation, "_get_frame", lambda market: pytest.fail("must not fetch")
    )

    assert breadth._rotation_state() == fresh


def test_rotation_warm_failure_falls_back_to_stale_state(
    monkeypatch, caplog
):
    """TV down during the warm must surface as a warning and keep the stale
    reading flagged stale -- never raise into ``refresh`` or mark it fresh."""
    import logging

    from api import rotation

    stale = {
        "advances_pct": 19.0,
        "advances": 100,
        "declines": 400,
        "total": 500,
        "as_of": "2026-12-08T15:00:00+05:30",
        "stale": True,
    }

    def boom(market):
        raise RuntimeError("TV scan down")

    monkeypatch.setattr(rotation, "cached_breadth", lambda market: stale)
    monkeypatch.setattr(rotation, "_get_frame", boom)

    with caplog.at_level(logging.WARNING, logger="api.reports_api.breadth"):
        state = breadth._rotation_state()

    assert state == stale
    assert "warm failed" in caplog.text


def test_strip_only_block_is_not_labelled_fresh():
    """No A/D reading exists, so the block must not borrow the strip's
    ``fetched_at`` as ``as_of`` with ``stale: False`` (absence dressed as fresh)."""
    block = breadth._compose_block(
        {
            "available": True,
            "rows": [],
            "up": 3,
            "count": 5,
            "fetched_at": "2026-12-09T10:00:00+0530",
        },
        None,
    )

    assert block["advances_pct"] is None
    assert block["stale"] is True
    assert block["as_of"] is None


def test_refresh_records_fresh_advances_when_rotation_cache_cold(
    monkeypatch, _isolated_files
):
    """End to end: a cold rotation cache now yields a fresh history row and a
    ``last.json`` instead of a strip-only line with ``advances_pct: null``."""
    import json

    from api import rotation

    monkeypatch.setattr(
        "scripts.upstox_common.get",
        lambda *a, **k: {"data": {"NSE_INDEX|Nifty 50": _quote(22_600, 22_687)}},
    )
    monkeypatch.setattr(rotation, "cached_breadth", lambda market: None)
    monkeypatch.setattr(rotation, "_get_frame", lambda market: _frame([1.0, -1.0]))
    monkeypatch.setattr(breadth, "_now_ist", _fixed_now("2026-12-09T10:05:30+05:30"))

    breadth.refresh(force=True)

    path = _isolated_files / "history" / "2026-12-09.jsonl"
    rows = [json.loads(line) for line in path.read_text().splitlines() if line]
    assert len(rows) == 1
    assert rows[0]["advances_pct"] == 50.0
    assert rows[0]["stale"] is False
    last = json.loads((_isolated_files / "last.json").read_text())
    assert last["block"]["advances_pct"] == 50.0


def test_stale_rotation_does_not_overwrite_last_json(monkeypatch, _isolated_files):
    """A strip-only refresh must not erase the last real A/D reading."""
    monkeypatch.setattr(
        "scripts.upstox_common.get",
        lambda *a, **k: {"data": {"NSE_INDEX|Nifty 50": _quote(22_600, 22_687)}},
    )
    monkeypatch.setattr(breadth, "_rotation_state", lambda: None)
    monkeypatch.setattr(breadth, "_now_ist", _fixed_now("2026-11-18T10:05:30+05:30"))

    breadth.refresh(force=True)
    assert not (_isolated_files / "last.json").exists()

    path = _isolated_files / "history" / "2026-11-18.jsonl"
    assert len(path.read_text().splitlines()) == 1


# --- TTL expiry, readers, full block merge, _fetch normalisation ---


def _strip(**overrides):
    payload = {
        "available": True,
        "rows": [
            {"label": "NIFTY", "last": 25000.0, "close": 24900.0, "change_pct": 0.4},
            {"label": "BANK", "last": 56000.0, "close": 56200.0, "change_pct": -0.36},
            {"label": "MID", "last": 12000.0, "close": 11950.0, "change_pct": 0.42},
            {"label": "SMALL", "last": 8000.0, "close": 8050.0, "change_pct": -0.62},
            {"label": "BROAD", "last": 15000.0, "close": 14980.0, "change_pct": 0.13},
        ],
        "up": 3,
        "count": 5,
        "fetched_at": "2026-12-18T10:15:00+0530",
    }
    payload.update(overrides)
    return payload


def test_get_breadth_returns_exact_strip_payload(monkeypatch):
    monkeypatch.setattr(breadth, "_fetch", _strip)
    monkeypatch.setattr(breadth, "_rotation_state", lambda: None)

    out = breadth.get_breadth()

    assert out == _strip()
    assert set(out) == {"available", "rows", "up", "count", "fetched_at"}
    assert [row["label"] for row in out["rows"]] == [
        "NIFTY", "BANK", "MID", "SMALL", "BROAD",
    ]


def test_refresh_cache_expires_after_ttl_and_force_bypasses(monkeypatch):
    calls = []

    def fake_fetch():
        calls.append(1)
        return _strip()

    monkeypatch.setattr(breadth, "_fetch", fake_fetch)
    monkeypatch.setattr(breadth, "_rotation_state", lambda: None)
    clock = {"now": 1000.0}
    monkeypatch.setattr(breadth.time, "time", lambda: clock["now"])

    first = breadth.get_breadth()
    clock["now"] += breadth._TTL_SECONDS  # exactly TTL -> still cached (<=)
    assert breadth.refresh() is first
    assert len(calls) == 1

    clock["now"] += 0.01  # expired
    breadth.refresh()
    assert len(calls) == 2

    breadth.refresh(force=True)
    assert len(calls) == 3


def test_read_history_skips_blank_malformed_and_untimestamped_rows(_isolated_files):
    import json

    path = _isolated_files / "history" / "2026-12-18.jsonl"
    path.parent.mkdir(parents=True)
    path.write_text(
        "\n".join(
            [
                json.dumps({"t": "2026-12-18T10:15:00", "up": 1}),
                "",
                "{not json",
                json.dumps([1, 2]),
                json.dumps({"up": 9}),
                json.dumps({"t": "2026-12-18T10:16:00", "up": 2}),
            ]
        )
        + "\n"
    )

    assert breadth.read_history("2026-12-18") == [
        {"t": "2026-12-18T10:15:00", "up": 1},
        {"t": "2026-12-18T10:16:00", "up": 2},
    ]
    assert breadth.read_history("2026-12-19") == []


def test_compose_block_merges_full_rotation_state():
    strip = _strip()
    state = _rotation()
    block = breadth._compose_block(strip, state)

    assert block == {
        "advances_pct": 74.1,
        "advances": 1151,
        "declines": 402,
        "total": 1553,
        "up": 3,
        "count": 5,
        "rows": strip["rows"],
        "available": True,
        "fetched_at": strip["fetched_at"],
        "as_of": state["as_of"],
        "stale": False,
    }


def test_compose_block_stale_flag_follows_the_ad_reading():
    stale = breadth._compose_block(_strip(), _rotation(stale=True))
    assert stale["advances_pct"] == 74.1
    assert stale["stale"] is True

    no_pct = breadth._compose_block(
        _strip(), {**_rotation(), "advances_pct": None, "stale": False}
    )
    assert no_pct["as_of"] is None
    assert no_pct["stale"] is True


def test_compose_block_tolerates_missing_strip_fields():
    block = breadth._compose_block({}, _rotation())

    assert block["rows"] == []
    assert block["available"] is False
    assert block["up"] is None
    assert block["fetched_at"] is None
    assert block["advances_pct"] == 74.1


def test_write_last_does_not_overwrite_a_fresh_reading_with_stale(_isolated_files):
    import json

    fresh = breadth._compose_block(_strip(), _rotation())
    breadth._write_last(fresh, 123.0)
    assert json.loads((_isolated_files / "last.json").read_text()) == {
        "at": 123.0,
        "block": fresh,
    }

    stale = breadth._compose_block(_strip(), _rotation(stale=True))
    breadth._write_last(stale, 456.0)
    assert json.loads((_isolated_files / "last.json").read_text())["at"] == 123.0


def test_fetch_normalises_quotes_and_counts_priced_rows(monkeypatch):
    data = {
        # Upstox echoes ':' separators even when asked with '|'.
        "NSE_INDEX:Nifty 50": {
            "last_price": 110, "net_change": 10, "ohlc": {"close": 110},
        },
        "NSE_INDEX|Nifty Bank": {
            "last_price": 90, "net_change": -10, "ohlc": {"close": 90},
        },
        "NSE_INDEX|NIFTY MIDCAP 150": {
            "last_price": "100", "ohlc": {"close": 80},
        },
        "NSE_INDEX|Nifty Smallcap 500": {
            "last_price": None, "ohlc": {"close": None},
        },
        "NSE_INDEX|Nifty 500": {"last_price": "bad", "net_change": "bad"},
    }
    monkeypatch.setattr("scripts.upstox_common.get", lambda *a, **k: {"data": data})

    out = breadth._fetch()

    assert out["available"] is True
    assert out["count"] == 3
    assert out["up"] == 2  # NIFTY +10%, MID +25%; BANK is down
    by_label = {row["label"]: row for row in out["rows"]}
    assert by_label["NIFTY"] == {
        "label": "NIFTY", "last": 110.0, "close": 100.0, "change_pct": 10.0,
    }
    assert by_label["BANK"] == {
        "label": "BANK", "last": 90.0, "close": 100.0, "change_pct": -10.0,
    }
    assert by_label["MID"] == {
        "label": "MID", "last": 100.0, "close": 80.0, "change_pct": 25.0,
    }
    assert by_label["SMALL"] == {
        "label": "SMALL", "last": None, "close": None, "change_pct": None,
    }
    assert by_label["BROAD"] == {
        "label": "BROAD", "last": None, "close": None, "change_pct": None,
    }
    assert out["fetched_at"]


def test_fetch_zero_change_is_priced_but_not_up(monkeypatch):
    monkeypatch.setattr(
        "scripts.upstox_common.get",
        lambda *a, **k: {
            "data": {"NSE_INDEX|Nifty 50": {"last_price": 100, "net_change": 0}}
        },
    )

    out = breadth._fetch()

    assert out["available"] is True
    assert out["count"] == 1
    assert out["up"] == 0
    assert out["rows"][0]["change_pct"] == 0.0
    assert out["rows"][0]["close"] == 100.0


def test_fetch_failure_degrades_to_unavailable(monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("no token")

    monkeypatch.setattr("scripts.upstox_common.get", boom)

    out = breadth._fetch()

    assert out["available"] is False
    assert out["count"] == 0
    assert out["up"] == 0
    assert len(out["rows"]) == len(breadth.KEYS)
    assert all(row["last"] is None for row in out["rows"])
    assert all(row["change_pct"] is None for row in out["rows"])


def test_rotation_state_returns_none_when_cache_lookup_raises(monkeypatch):
    from api import rotation

    def boom(market):
        raise RuntimeError("broken")

    monkeypatch.setattr(rotation, "cached_breadth", boom)

    assert breadth._rotation_state() is None


def test_rotation_state_keeps_cached_state_when_frame_has_no_names(monkeypatch):
    from api import rotation

    cached = {"advances_pct": 50.0, "stale": True}
    monkeypatch.setattr(rotation, "cached_breadth", lambda market: cached)
    monkeypatch.setattr(rotation, "_get_frame", lambda market: object())
    monkeypatch.setattr(rotation, "_breadth_counts", lambda frame: (0, 0))

    assert breadth._rotation_state() == cached

