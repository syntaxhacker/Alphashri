"""LevelBook import: session/as_of honesty and intrinsic 52W invariants."""

from __future__ import annotations

import gzip
import hashlib
import json
from datetime import date
from pathlib import Path

import pytest
from sqlalchemy.orm import sessionmaker

import scripts.import_levels_asset as levels
from scripts.import_levels_asset import LevelsImportError, apply_levels_file

pytestmark = pytest.mark.unit

AS_OF = "2026-12-07"
NEWER = "2026-11-27"
OLDER = "2026-11-20"


def _level(
    role: str, price: float, *, kind: str, side: str, symbol: str, as_of: str
) -> dict:
    return {
        "id": f"lvl-{role}",
        "level_key": f"key-{role}",
        "symbol": symbol,
        "timeframe": "1D",
        "as_of": as_of,
        "kind": kind,
        "source": "week52",
        "geometry": "horizontal",
        "side": side,
        "strength": 0.8,
        "touches": 2,
        "touch": {"count": 2, "last_as_of": "2026-12-04"},
        "price": price,
        "bottom": None,
        "top": None,
        "start_price": None,
        "end_price": None,
        "start_as_of": None,
        "end_as_of": None,
        "evidence": {"role": role},
        "detector_version": "1",
        "schema_version": 1,
    }


def _book(
    symbol: str = "RELIANCE",
    *,
    session: str | None = AS_OF,
    as_of: str = AS_OF,
    high: float = 120.0,
    low: float = 80.0,
    close: float = 100.0,
) -> dict:
    payload = {
        "schema_version": 1,
        "symbol": symbol,
        "timeframe": "1D",
        "as_of": as_of,
        "spot": close,
        "candle_count": 60,
        "sources": ["week52"],
        "levels": [
            _level(
                "52w_high", high, kind="resistance", side="above",
                symbol=symbol, as_of=as_of,
            ),
            _level(
                "52w_low", low, kind="support", side="below",
                symbol=symbol, as_of=as_of,
            ),
        ],
    }
    row = {"symbol": symbol, "as_of": as_of, "payload": payload}
    if session is not None:
        row["session"] = session
    return row


def _write_asset(
    tmp_path: Path,
    rows: list[dict],
    *,
    as_of: str = AS_OF,
    status: str = "complete",
) -> tuple[Path, Path]:
    payload_path = tmp_path / f"levels-{as_of}.jsonl.gz"
    with gzip.open(payload_path, "wb") as handle:
        for row in rows:
            handle.write(json.dumps(row, separators=(",", ":")).encode() + b"\n")
    manifest = {
        "kind": "levels",
        "as_of": as_of,
        "date": as_of,
        "symbols": len(rows),
        "sha256": hashlib.sha256(payload_path.read_bytes()).hexdigest(),
        "schema_version": 1,
        "status": status,
    }
    manifest_path = tmp_path / f"levels-{as_of}.json"
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    return payload_path, manifest_path


def _valid_asset(tmp_path: Path, as_of: str) -> tuple[Path, Path]:
    return _write_asset(
        tmp_path, [_book(session=as_of, as_of=as_of)], as_of=as_of
    )


def _release_item(as_of: str, kind: str) -> dict:
    suffix = ".jsonl.gz" if kind == "payload" else ".json"
    name = f"levels-{as_of}{suffix}"
    return {
        "name": name,
        "browser_download_url": f"https://example.invalid/{name}",
        "release": f"data-{as_of[:7]}",
    }


def _stub_published_assets(
    monkeypatch, pairs: dict[str, tuple[Path, Path]], tmp_path: Path
) -> None:
    """Serve local asset files as if they were published GitHub release assets."""
    releases_by_tag: dict[str, list[dict]] = {}
    sources: dict[str, Path] = {}
    for as_of, (payload_path, manifest_path) in pairs.items():
        assets = releases_by_tag.setdefault(f"data-{as_of[:7]}", [])
        for kind, path in (("payload", payload_path), ("manifest", manifest_path)):
            item = _release_item(as_of, kind)
            assets.append(item)
            sources[item["browser_download_url"]] = path
    releases = [
        {"tag_name": tag, "draft": False, "assets": assets}
        for tag, assets in sorted(releases_by_tag.items(), reverse=True)
    ]
    monkeypatch.setattr(levels, "_request", lambda url, token: releases)
    monkeypatch.setattr(levels, "CACHE_DIR", tmp_path / "cache")

    def fake_download(url: str, path: Path, token) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(sources[url].read_bytes())

    monkeypatch.setattr(levels, "_download", fake_download)


@pytest.fixture
def session_factory(test_engine, monkeypatch):
    factory = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    import db.database as database

    monkeypatch.setattr(database, "SessionLocal", factory)
    return factory


def test_valid_rows_apply(tmp_path: Path, session_factory):
    payload_path, manifest_path = _write_asset(
        tmp_path, [_book(), _book("TCS")]
    )

    result = apply_levels_file(payload_path, manifest_path)

    assert result["status"] == "applied"
    assert result["applied"] == 2
    assert result["session_verified"] == 2
    assert result["legacy_rows"] == 0


def test_stale_session_is_rejected(tmp_path: Path):
    payload_path, manifest_path = _write_asset(
        tmp_path, [_book(session="2026-12-04")]
    )

    with pytest.raises(LevelsImportError, match=r"session/as_of mismatch: 1"):
        apply_levels_file(payload_path, manifest_path)


def test_mislabelled_payload_as_of_is_rejected(tmp_path: Path):
    payload_path, manifest_path = _write_asset(
        tmp_path, [_book(as_of="2026-12-04", session=AS_OF)]
    )

    with pytest.raises(LevelsImportError, match=r"payload_as_of=2026-12-04"):
        apply_levels_file(payload_path, manifest_path)


def test_high_below_close_is_rejected(tmp_path: Path):
    payload_path, manifest_path = _write_asset(
        tmp_path, [_book(high=90.0, close=100.0)]
    )

    with pytest.raises(LevelsImportError, match=r"high_52w 90.0 < close_52w 100.0"):
        apply_levels_file(payload_path, manifest_path)


def test_low_above_close_is_rejected(tmp_path: Path):
    payload_path, manifest_path = _write_asset(
        tmp_path, [_book(low=110.0, close=100.0)]
    )

    with pytest.raises(LevelsImportError, match=r"low_52w 110.0 > close_52w 100.0"):
        apply_levels_file(payload_path, manifest_path)


def test_high_not_above_low_is_rejected(tmp_path: Path):
    payload_path, manifest_path = _write_asset(
        tmp_path, [_book(high=100.0, low=100.0, close=100.0)]
    )

    with pytest.raises(LevelsImportError, match=r"high_52w 100.0 <= low_52w 100.0"):
        apply_levels_file(payload_path, manifest_path)


def test_week52_days_ago_is_calendar_days_never_bars():
    as_of = "2026-12-07"
    high_touch = "2026-11-27"
    low_touch = "2026-11-25"
    high_days = (date(2026, 12, 7) - date(2026, 11, 27)).days
    low_days = (date(2026, 12, 7) - date(2026, 11, 25)).days
    payload = {
        "spot": 100.0,
        "levels": [
            {
                "source": "week52",
                "geometry": "horizontal",
                "price": 120.0,
                "evidence": {
                    "role": "52w_high",
                    "days_ago": high_days,
                    "bars_since_touch": 5,
                    "last_touch_as_of": high_touch,
                },
            },
            {
                "source": "week52",
                "geometry": "horizontal",
                "price": 80.0,
                "evidence": {
                    "role": "52w_low",
                    "bars_since_touch": 7,
                    "last_touch_as_of": low_touch,
                },
            },
        ],
    }

    fields = levels._week52_fields(payload, as_of=as_of)

    assert high_days == 10 and low_days == 12
    assert fields["days_ago_52w"] == high_days
    assert fields["low_days_ago_52w"] == low_days
    assert fields["days_ago_52w"] != 5
    assert fields["low_days_ago_52w"] != 7


def test_week52_days_ago_never_falls_back_to_bars():
    payload = {
        "spot": 100.0,
        "levels": [
            {
                "source": "week52",
                "geometry": "horizontal",
                "price": 120.0,
                "evidence": {"role": "52w_high", "bars_since_touch": 5},
            }
        ],
    }

    fields = levels._week52_fields(payload, as_of="2026-12-07")

    assert fields["days_ago_52w"] is None


def test_negative_price_is_rejected(tmp_path: Path):
    payload_path, manifest_path = _write_asset(
        tmp_path, [_book(high=120.0, low=80.0, close=-1.0)]
    )

    with pytest.raises(LevelsImportError, match=r"close_52w -1.0 is not positive"):
        apply_levels_file(payload_path, manifest_path)


def test_future_as_of_is_rejected(tmp_path: Path):
    future = "2999-01-01"
    payload_path, manifest_path = _write_asset(
        tmp_path, [_book(as_of=future, session=future)], as_of=future
    )

    with pytest.raises(LevelsImportError, match="is in the future"):
        apply_levels_file(payload_path, manifest_path)


def test_legacy_asset_without_session_is_rejected_by_default(tmp_path: Path):
    payload_path, manifest_path = _write_asset(tmp_path, [_book(session=None)])

    with pytest.raises(
        LevelsImportError, match=r"legacy rows without a session stamp: 1"
    ):
        apply_levels_file(payload_path, manifest_path)


def test_legacy_asset_is_accepted_only_with_the_documented_override(
    tmp_path: Path, session_factory
):
    payload_path, manifest_path = _write_asset(tmp_path, [_book(session=None)])

    result = apply_levels_file(
        payload_path, manifest_path, allow_legacy_session=True
    )

    assert result["applied"] == 1
    assert result["legacy_rows"] == 1
    assert result["session_verified"] == 0


def test_legacy_override_still_enforces_intrinsic_sanity(tmp_path: Path):
    payload_path, manifest_path = _write_asset(
        tmp_path, [_book(session=None, high=90.0, close=100.0)]
    )

    with pytest.raises(LevelsImportError, match=r"high_52w 90.0 < close_52w 100.0"):
        apply_levels_file(payload_path, manifest_path, allow_legacy_session=True)


def test_payload_level_session_is_read_as_a_fallback(tmp_path: Path, session_factory):
    row = _book(session=None)
    row["payload"]["session"] = AS_OF
    payload_path, manifest_path = _write_asset(tmp_path, [row])

    result = apply_levels_file(payload_path, manifest_path)

    assert result["applied"] == 1
    assert result["session_verified"] == 1
    assert result["legacy_rows"] == 0


def test_rejection_summary_reports_every_bad_row_count(tmp_path: Path):
    rows = [
        _book("AAA", session="2026-12-04"),
        _book("BBB", session="2026-12-04"),
        _book("CCC", high=90.0, close=100.0),
        _book("DDD", session=None),
        _book("EEE"),
    ]
    payload_path, manifest_path = _write_asset(tmp_path, rows)

    with pytest.raises(LevelsImportError) as excinfo:
        apply_levels_file(payload_path, manifest_path)

    message = str(excinfo.value)
    assert "4/5 rows failed validation" in message
    assert "session/as_of mismatch: 2" in message
    assert "implausible 52W values: 1" in message
    assert "legacy rows without a session stamp: 1" in message


def test_latest_levels_assets_prefers_the_newest_complete_pair(monkeypatch):
    releases = [
        {
            "tag_name": "data-2026-12",
            "draft": False,
            # Payload without its manifest is not a usable pair.
            "assets": [{"name": "levels-2026-12-07.jsonl.gz"}],
        },
        {
            "tag_name": "data-2026-11",
            "draft": False,
            "assets": [
                {"name": "levels-2026-11-27.jsonl.gz"},
                {"name": "levels-2026-11-27.json"},
                {"name": "levels-2026-11-20.jsonl.gz"},
                {"name": "levels-2026-11-20.json"},
            ],
        },
    ]
    monkeypatch.setattr(levels, "_request", lambda url, token: releases)

    assert levels.latest_levels_assets()["as_of"] == NEWER
    assert [c["as_of"] for c in levels.latest_levels_asset_candidates()] == [
        NEWER,
        OLDER,
    ]


def test_sync_applies_the_newest_asset_when_it_is_valid(
    tmp_path: Path, session_factory, monkeypatch
):
    _stub_published_assets(
        monkeypatch,
        {NEWER: _valid_asset(tmp_path, NEWER), OLDER: _valid_asset(tmp_path, OLDER)},
        tmp_path,
    )

    result = levels.sync_latest_levels()

    assert result["status"] == "applied"
    assert result["as_of"] == NEWER
    assert "rejected" not in result


def test_sync_falls_back_to_the_next_newest_valid_asset(
    tmp_path: Path, session_factory, monkeypatch, capsys
):
    _stub_published_assets(
        monkeypatch,
        {
            # The newest asset carries yesterday's session stamp: rejected.
            NEWER: _write_asset(
                tmp_path, [_book(session=OLDER, as_of=NEWER)], as_of=NEWER
            ),
            OLDER: _valid_asset(tmp_path, OLDER),
        },
        tmp_path,
    )

    result = levels.sync_latest_levels()

    assert result["status"] == "applied"
    assert result["as_of"] == OLDER
    assert [entry["as_of"] for entry in result["rejected"]] == [NEWER]
    assert "rejected" in result["rejected"][0]["reason"]
    stderr = capsys.readouterr().err
    assert NEWER in stderr
    assert "falling back" in stderr


def test_sync_reports_every_rejection_when_no_asset_validates(
    tmp_path: Path, session_factory, monkeypatch
):
    _stub_published_assets(
        monkeypatch,
        {
            NEWER: _write_asset(
                tmp_path, [_book(session=OLDER, as_of=NEWER)], as_of=NEWER
            ),
            OLDER: _write_asset(
                tmp_path,
                [_book(session=OLDER, as_of=OLDER, high=90.0, close=100.0)],
                as_of=OLDER,
            ),
        },
        tmp_path,
    )

    with pytest.raises(LevelsImportError) as excinfo:
        levels.sync_latest_levels()

    message = str(excinfo.value)
    assert "Every published LevelBook asset was rejected (2)" in message
    assert NEWER in message
    assert OLDER in message
    assert "session/as_of mismatch" in message
    assert "high_52w 90.0 < close_52w 100.0" in message
