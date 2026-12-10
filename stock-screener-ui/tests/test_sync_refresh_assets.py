"""Release-sync validation and local-apply tests (no network, no GitHub Actions)."""

from __future__ import annotations

import fcntl
import gzip
import hashlib
import json
import os
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from api.agri import store
from db.models.level_book import StockLevelBook
from scripts import compute_52w_ranges_upstox as batch
from scripts import sync_refresh_assets as sync
from trading.week52.upsert import upsert_52w_ranges

pytestmark = pytest.mark.unit

AS_OF = "2026-11-21"
SECOND_AS_OF = "2026-11-20"


def _create_levelbook(engine) -> None:
    """Create the LevelBook table the readers use directly."""
    StockLevelBook.__table__.create(bind=engine)


def _seed_levelbook(Session, rows) -> None:
    session = Session()
    try:
        for row in rows:
            data = {"timeframe": "1D", "as_of": AS_OF}
            data.update(row)
            session.add(StockLevelBook(**data))
        session.commit()
    finally:
        session.close()


def _agri_row(index: int = 0, **overrides):
    row = {
        "date": AS_OF,
        "state": "Maharashtra",
        "district": "Pune",
        "market": f"Market {index}",
        "commodity": "Onion",
        "commodity_key": "onion",
        "variety": "Other",
        "grade": "FAQ",
        "min_price": 1000.0 + index,
        "max_price": 1400.0 + index,
        "modal_price": 1200.0 + index,
        "arrivals_qtl": None,
        "price_unit": "INR/quintal",
        "source": "agmarknet_daily",
    }
    row.update(overrides)
    return row


def _write_manifest(
    root: Path, kind: str, as_of: str, manifest: dict, *, flat: bool = False
) -> Path:
    rel = Path(f"{kind}-{as_of}.json") if flat else Path("manifests") / f"{kind}-{as_of}.json"
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(manifest), encoding="utf-8")
    return path


def write_agri_fixture(
    root: Path,
    *,
    as_of: str = AS_OF,
    rows: list[dict] | None = None,
    write_payload: bool = True,
    write_manifest: bool = True,
    rows_override: int | None = None,
    arrivals_override: bool | None = None,
    flat: bool = False,
) -> tuple[Path, Path]:
    rows = rows if rows is not None else [_agri_row(0), _agri_row(1)]
    raw = ("\n".join(json.dumps(row) for row in rows) + "\n").encode("utf-8")
    compressed = gzip.compress(raw, mtime=0)
    asset_rel = Path(f"{as_of}.jsonl.gz") if flat else Path("agri") / f"{as_of}.jsonl.gz"
    asset = root / asset_rel
    asset.parent.mkdir(parents=True, exist_ok=True)
    if write_payload:
        asset.write_bytes(compressed)

    manifest = {
        "kind": "agri",
        "as_of": as_of,
        "date": as_of,
        "rows": len(rows) if rows_override is None else rows_override,
        "commodities": len({row["commodity_key"] for row in rows}),
        "source": "data.gov.in/test",
        "arrivals_present": (
            any(row.get("arrivals_qtl") is not None for row in rows)
            if arrivals_override is None
            else arrivals_override
        ),
        "sha256": hashlib.sha256(compressed).hexdigest(),
        "created_at": "2026-11-21T20:30:00+05:30",
    }
    manifest_rel = Path(f"agri-{as_of}.json") if flat else Path("manifests") / f"agri-{as_of}.json"
    manifest_path = (
        _write_manifest(root, "agri", as_of, manifest, flat=flat)
        if write_manifest
        else root / manifest_rel
    )
    return asset, manifest_path


def write_52w_fixture(
    root: Path,
    *,
    as_of: str = AS_OF,
    symbols: dict | None = None,
    write_payload: bool = True,
    flat: bool = False,
) -> tuple[Path, Path]:
    symbols = symbols if symbols is not None else {
        "AAA": {"high": 110.0, "low": 80.0, "close": 100.0, "days_ago": 3},
        "BBB": {"high": 210.0, "low": 180.0, "close": 200.0, "days_ago": None},
    }
    payload = {"as_of": as_of, "count": len(symbols), "symbols": symbols}
    compressed = gzip.compress(json.dumps(payload).encode("utf-8"), mtime=0)
    asset_rel = Path(f"{as_of}.json.gz") if flat else Path("52w") / f"{as_of}.json.gz"
    asset = root / asset_rel
    asset.parent.mkdir(parents=True, exist_ok=True)
    if write_payload:
        asset.write_bytes(compressed)
    manifest = {
        "kind": "52w",
        "as_of": as_of,
        "date": as_of,
        "rows": len(symbols),
        "sha256": hashlib.sha256(compressed).hexdigest(),
        "created_at": "2026-11-21T20:30:00+05:30",
    }
    manifest_path = _write_manifest(root, "52w", as_of, manifest, flat=flat)
    return asset, manifest_path


def _validated(root: Path):
    assets = sync.list_local_assets(root)
    pairs = sync.build_pairs(assets)
    pair = next(item for item in pairs if item.kind == "agri")
    path = sync.materialize(pair.asset, root / "cache")
    return sync.validate_asset(pair, path)


class TestManifestValidation:
    def test_valid_manifest_hash_and_row_count(self, tmp_path):
        write_agri_fixture(tmp_path)
        write_52w_fixture(tmp_path)

        assets = sync.list_local_assets(tmp_path)
        pairs = sync.build_pairs(assets)
        assert {(pair.kind, pair.as_of) for pair in pairs} == {
            ("agri", AS_OF),
            ("52w", AS_OF),
        }

        validated = _validated(tmp_path)
        assert validated.kind == "agri"
        assert validated.as_of == AS_OF
        assert len(validated.payload) == 2
        assert validated.manifest["arrivals_present"] is False

    def test_checksum_mismatch_is_rejected(self, tmp_path):
        asset, _ = write_agri_fixture(tmp_path)
        asset.write_bytes(asset.read_bytes() + b"corrupt")
        with pytest.raises(sync.ChecksumMismatch, match="checksum"):
            _validated(tmp_path)

    def test_row_count_mismatch_is_rejected(self, tmp_path):
        write_agri_fixture(tmp_path, rows_override=99)
        with pytest.raises(sync.ManifestError, match="rows"):
            _validated(tmp_path)

    def test_missing_asset_is_rejected(self, tmp_path):
        write_agri_fixture(tmp_path, write_payload=False)
        with pytest.raises(sync.MissingAsset, match="missing"):
            sync.build_pairs(sync.list_local_assets(tmp_path))

    def test_missing_manifest_is_rejected(self, tmp_path):
        write_agri_fixture(tmp_path, write_manifest=False)
        with pytest.raises(sync.MissingAsset, match="manifest"):
            sync.build_pairs(sync.list_local_assets(tmp_path))

    def test_arrivals_flag_must_match_payload(self, tmp_path):
        write_agri_fixture(tmp_path, arrivals_override=True)
        with pytest.raises(sync.ManifestError, match="arrivals_present"):
            _validated(tmp_path)

    def test_non_finite_52w_value_is_rejected(self, tmp_path):
        write_52w_fixture(
            tmp_path,
            symbols={"AAA": {"high": 110.0, "low": 80.0, "close": float("nan")}},
        )
        pair = next(item for item in sync.build_pairs(sync.list_local_assets(tmp_path)) if item.kind == "52w")
        path = sync.materialize(pair.asset, tmp_path / "cache")
        with pytest.raises(sync.ManifestError, match="non-finite"):
            sync.validate_asset(pair, path)

    def test_empty_52w_asset_is_rejected(self, tmp_path):
        write_52w_fixture(tmp_path, symbols={})
        pair = next(item for item in sync.build_pairs(sync.list_local_assets(tmp_path)) if item.kind == "52w")
        path = sync.materialize(pair.asset, tmp_path / "cache")
        with pytest.raises(sync.ManifestError, match="0 symbols"):
            sync.validate_asset(pair, path)


class TestRemoteAssetFreshness:
    def test_remote_manifest_is_refreshed_before_checksum(self, tmp_path, monkeypatch):
        write_52w_fixture(tmp_path / "assets")
        local = next(
            item
            for item in sync.build_pairs(sync.list_local_assets(tmp_path / "assets"))
            if item.kind == "52w"
        )
        remote = sync.AssetPair(
            kind=local.kind,
            as_of=local.as_of,
            release=local.release,
            asset=sync.ReleaseAsset(
                release=local.release, name=local.asset.name, url="https://example.invalid/asset"
            ),
            manifest=sync.ReleaseAsset(
                release=local.release,
                name=local.manifest.name,
                url="https://example.invalid/manifest",
            ),
        )
        calls: list[tuple[str, bool]] = []

        def fake_materialize(asset, cache_dir, token=None, force=False):
            calls.append((asset.name, force))
            return local.manifest.local_path if asset.name.endswith(".json") else local.asset.local_path

        monkeypatch.setattr(sync, "materialize", fake_materialize)
        validated = sync._download_and_validate(remote, tmp_path / "cache", None)

        assert validated.kind == "52w"
        manifest_forces = [force for name, force in calls if name.endswith(".json")]
        asset_forces = [force for name, force in calls if not name.endswith(".json")]
        assert manifest_forces == [True], calls
        assert asset_forces == [False], calls


class TestDryRun:
    def test_dry_run_verifies_but_writes_nothing(self, tmp_path):
        assets = tmp_path / "assets"
        write_agri_fixture(assets)
        write_52w_fixture(assets)
        agri_db = tmp_path / "agri.db"
        state = tmp_path / "refresh_runs.json"

        summary = sync.run_sync(
            mode="range",
            from_date=AS_OF,
            to_date=AS_OF,
            assets_dir=assets,
            cache_dir=tmp_path / "cache",
            agri_db_path=agri_db,
            state_file=state,
            dry_run=True,
            use_redis=False,
        )

        assert summary.dry_run is True
        assert summary.agri_rows_verified == 2
        assert summary.agri_rows_applied == 0
        assert summary.week52_symbols_verified == 2
        assert not agri_db.exists()
        assert not state.exists()


class TestApplyIsIdempotent:
    def test_agri_upsert_replay_keeps_row_count(self):
        conn = sqlite3.connect(":memory:")
        try:
            store.ensure_schema(conn)
            rows, quarantined = sync.prepare_agri_rows([_agri_row(0), _agri_row(1)])
            assert quarantined == 0
            assert sync.apply_agri_rows(conn, rows) == 2
            assert sync.apply_agri_rows(conn, rows) == 2
            count = conn.execute(f"SELECT COUNT(*) FROM {store.TABLE}").fetchone()[0]
            assert count == 2
            assert sync.agri_max_date(conn) == AS_OF
        finally:
            conn.close()

    def test_52w_change_only_replay_writes_nothing(self, tmp_path):
        engine = create_engine(
            f"sqlite:///{tmp_path / 'app.db'}",
            connect_args={"check_same_thread": False},
        )
        _create_levelbook(engine)
        Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        _seed_levelbook(
            Session,
            [
                {"symbol": "AAA", "high_52w": 1.0, "low_52w": 1.0, "close_52w": 1.0},
                {"symbol": "BBB", "high_52w": 1.0, "low_52w": 1.0, "close_52w": 1.0},
            ],
        )
        data = {
            "symbols": {
                "AAA": {"high": 110.0, "low": 80.0, "close": 100.0, "days_ago": 3},
                "BBB": {"high": 210.0, "low": 180.0, "close": 200.0, "days_ago": None},
            }
        }
        try:
            assert sync.apply_52w_data(Session, data) == (2, 0)
            first = sync.count_52w(Session)
            assert sync.apply_52w_data(Session, data) == (0, 0)
            assert sync.count_52w(Session) == first == 2
            assert sync.apply_52w_data(Session, {"symbols": data["symbols"]}) == (0, 0)
        finally:
            engine.dispose()

    def test_full_sync_replay_does_not_duplicate(self, tmp_path):
        assets = tmp_path / "assets"
        write_agri_fixture(assets)
        write_52w_fixture(assets)

        engine = create_engine(
            f"sqlite:///{tmp_path / 'app.db'}",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        _create_levelbook(engine)
        Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        _seed_levelbook(
            Session,
            [
                {"symbol": "AAA", "high_52w": 1.0, "low_52w": 1.0, "close_52w": 1.0},
                {"symbol": "BBB", "high_52w": 1.0, "low_52w": 1.0, "close_52w": 1.0},
            ],
        )
        kwargs = dict(
            mode="range",
            from_date=AS_OF,
            to_date=AS_OF,
            assets_dir=assets,
            cache_dir=tmp_path / "cache",
            agri_db_path=tmp_path / "agri.db",
            session_factory=Session,
            state_file=tmp_path / "state.json",
            use_redis=False,
        )
        try:
            first = sync.run_sync(**kwargs)
            second = sync.run_sync(**kwargs)
            assert first.agri_rows_applied == 2
            assert first.week52_added == 2
            assert second.week52_added == 0
            assert second.week52_updated == 0
            assert second.week52_total == 2

            conn = sqlite3.connect(tmp_path / "agri.db")
            try:
                count = conn.execute(f"SELECT COUNT(*) FROM {store.TABLE}").fetchone()[0]
            finally:
                conn.close()
            assert count == 2

            runs = json.loads((tmp_path / "state.json").read_text())
            assert len(runs) == 2
            assert runs[-1]["status"] == "ok"
        finally:
            engine.dispose()


class TestShared52wUpsert:
    def test_both_entry_points_share_one_helper(self):
        assert batch.upsert_52w_ranges is sync.upsert_52w_ranges is upsert_52w_ranges

    def test_apply_delegates_symbol_map_to_shared_helper(self, monkeypatch):
        data = {"symbols": {"AAA": {"high": 110.0, "low": 80.0, "close": 100.0}}}
        calls = []

        def spy(factory, symbols, **kwargs):
            calls.append((factory, symbols, kwargs))
            return 1, 0

        monkeypatch.setattr(sync, "upsert_52w_ranges", spy)
        assert sync.apply_52w_data("factory", data) == (1, 0)
        assert calls == [("factory", data["symbols"], {"as_of": None})]

    @staticmethod
    def _make_session_factory():
        engine = create_engine(
            "sqlite://",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        _create_levelbook(engine)
        Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        seeded = Session()
        try:
            seeded.add_all(
                [
                    StockLevelBook(
                        symbol="AAA",
                        timeframe="1D",
                        as_of=AS_OF,
                        high_52w=110.0,
                        low_52w=80.0,
                        close_52w=100.0,
                        days_ago_52w=3,
                        updated_at=datetime(2026, 1, 2, 9, 15),
                    ),
                    StockLevelBook(
                        symbol="BBB",
                        timeframe="1D",
                        as_of=AS_OF,
                        high_52w=210.0,
                        low_52w=180.0,
                        close_52w=199.0,
                        days_ago_52w=None,
                        updated_at=datetime(2026, 1, 2, 9, 15),
                    ),
                ]
            )
            seeded.commit()
        finally:
            seeded.close()
        return Session, engine

    @staticmethod
    def _snapshot(Session):
        session = Session()
        try:
            return {
                row.symbol: (row.high_52w, row.low_52w, row.close_52w, row.days_ago_52w)
                for row in session.query(StockLevelBook)
                .filter(StockLevelBook.timeframe == "1D")
                .all()
            }
        finally:
            session.close()

    def test_batch_and_sync_produce_the_same_change_only_result(self, monkeypatch):
        payload = {
            "AAA": {"high": 110.0, "low": 80.0, "close": 100.0, "days_ago": 3},
            "BBB": {"high": 210.0, "low": 180.0, "close": 200.0, "days_ago": None},
            "CCC": {"high": 10.0, "low": 5.0, "close": 7.0, "days_ago": 1},
        }
        batch_session, batch_engine = self._make_session_factory()
        sync_session, sync_engine = self._make_session_factory()
        monkeypatch.setattr(batch, "SessionLocal", batch_session)
        try:
            first_batch = batch.persist_ranges(payload, redis=False)
            first_sync = sync.apply_52w_data(sync_session, {"symbols": payload})
            assert first_batch == first_sync == (1, 0)
            assert self._snapshot(batch_session) == self._snapshot(sync_session)

            second_batch = batch.persist_ranges(payload, redis=False)
            second_sync = sync.apply_52w_data(sync_session, {"symbols": payload})
            assert second_batch == second_sync == (0, 0)
            assert self._snapshot(batch_session) == self._snapshot(sync_session)
        finally:
            batch_engine.dispose()
            sync_engine.dispose()

    def test_stale_as_of_payload_cannot_roll_back_newer_row(self):
        # Seeded rows carry as_of=AS_OF; a payload dated before that (e.g. a
        # legacy ranges asset applied after a newer LevelBook import) is a no-op.
        Session, engine = self._make_session_factory()
        try:
            before = self._snapshot(Session)
            stale = {
                "symbols": {"AAA": {"high": 1.2, "low": 1.0, "close": 1.1, "days_ago": 0}},
                "as_of": SECOND_AS_OF,
            }
            assert sync.apply_52w_data(Session, stale) == (0, 0)
            assert self._snapshot(Session) == before
        finally:
            engine.dispose()


class TestFlatReleaseNames:
    """Release assets are flat; packaged trees use directory prefixes."""

    @pytest.mark.parametrize(
        "name",
        [
            f"agri/{AS_OF}.jsonl.gz",
            f"{AS_OF}.jsonl.gz",
            f"52w/{AS_OF}.json.gz",
            f"{AS_OF}.json.gz",
            f"manifests/agri-{AS_OF}.json",
            f"agri-{AS_OF}.json",
            f"manifests/52w-{AS_OF}.json",
            f"52w-{AS_OF}.json",
        ],
    )
    def test_matching_accepts_prefixed_and_flat(self, name):
        assert sync.asset_date(name) == AS_OF
        assert sync.is_refresh_asset(name)

    def test_unrelated_files_are_ignored(self):
        assert sync.asset_date("releases.tsv") is None
        assert not sync.is_refresh_asset("releases.tsv")
        assert not sync.is_refresh_asset(f"agri/{AS_OF}.json")

    def test_canonical_names_stay_prefixed(self):
        assert sync.asset_name("agri", AS_OF) == f"agri/{AS_OF}.jsonl.gz"
        assert sync.asset_name("52w", AS_OF) == f"52w/{AS_OF}.json.gz"
        assert sync.manifest_name("agri", AS_OF) == f"manifests/agri-{AS_OF}.json"
        assert sync.manifest_name("52w", AS_OF) == f"manifests/52w-{AS_OF}.json"

    def test_github_listing_keeps_flat_assets(self, monkeypatch):
        payload = [{
            "tag_name": "data-2026-11",
            "draft": False,
            "assets": [
                {"name": f"{AS_OF}.jsonl.gz", "browser_download_url": "u1", "size": 1},
                {"name": f"agri-{AS_OF}.json", "browser_download_url": "u2", "size": 2},
                {"name": f"{AS_OF}.json.gz", "browser_download_url": "u3", "size": 3},
                {"name": f"52w-{AS_OF}.json", "browser_download_url": "u4", "size": 4},
                {"name": "releases.tsv", "browser_download_url": "u5", "size": 5},
            ],
        }]
        monkeypatch.setattr(sync, "_github_request", lambda url, token: payload)

        assets = sync.list_github_assets()

        assert {asset.name for asset in assets} == {
            f"{AS_OF}.jsonl.gz",
            f"agri-{AS_OF}.json",
            f"{AS_OF}.json.gz",
            f"52w-{AS_OF}.json",
        }
        assert {(pair.kind, pair.as_of) for pair in sync.build_pairs(assets)} == {
            ("agri", AS_OF),
            ("52w", AS_OF),
        }

    def test_flat_assets_dir_pairs_and_validates(self, tmp_path):
        write_agri_fixture(tmp_path, flat=True)
        write_52w_fixture(tmp_path, flat=True)

        assets = sync.list_local_assets(tmp_path)
        assert {asset.name for asset in assets} == {
            f"{AS_OF}.jsonl.gz",
            f"agri-{AS_OF}.json",
            f"{AS_OF}.json.gz",
            f"52w-{AS_OF}.json",
        }
        pairs = sync.build_pairs(assets)
        assert {(pair.kind, pair.as_of) for pair in pairs} == {
            ("agri", AS_OF),
            ("52w", AS_OF),
        }
        for pair in pairs:
            validated = sync.validate_asset(pair, sync.materialize(pair.asset, tmp_path / "cache"))
            assert validated.as_of == AS_OF

    def test_flat_assets_dir_runs_in_range_mode(self, tmp_path):
        assets = tmp_path / "assets"
        write_agri_fixture(assets, flat=True)
        write_52w_fixture(assets, flat=True)

        summary = sync.run_sync(
            mode="range",
            from_date=AS_OF,
            to_date=AS_OF,
            assets_dir=assets,
            cache_dir=tmp_path / "cache",
            agri_db_path=tmp_path / "missing.db",
            state_file=tmp_path / "state.json",
            dry_run=True,
            use_redis=False,
        )

        assert summary.agri_dates == [AS_OF]
        assert summary.week52_dates == [AS_OF]
        assert summary.agri_rows_verified == 2
        assert summary.week52_symbols_verified == 2

    def test_mixed_prefixed_and_flat_pairs(self, tmp_path):
        write_agri_fixture(tmp_path)
        write_52w_fixture(tmp_path, flat=True)
        write_agri_fixture(
            tmp_path,
            as_of=SECOND_AS_OF,
            flat=True,
            rows=[_agri_row(0, date=SECOND_AS_OF), _agri_row(1, date=SECOND_AS_OF)],
        )
        write_52w_fixture(tmp_path, as_of=SECOND_AS_OF)

        assets = sync.list_local_assets(tmp_path)
        assert len(assets) == 8
        pairs = sync.build_pairs(assets)
        assert {(pair.kind, pair.as_of) for pair in pairs} == {
            ("agri", AS_OF),
            ("agri", SECOND_AS_OF),
            ("52w", AS_OF),
            ("52w", SECOND_AS_OF),
        }
        for pair in pairs:
            sync.validate_asset(pair, sync.materialize(pair.asset, tmp_path / "cache"))

    def test_flat_missing_asset_is_rejected(self, tmp_path):
        write_agri_fixture(tmp_path, flat=True, write_payload=False)
        with pytest.raises(sync.MissingAsset, match="missing"):
            sync.build_pairs(sync.list_local_assets(tmp_path))

    def test_flat_missing_manifest_is_rejected(self, tmp_path):
        write_agri_fixture(tmp_path, flat=True, write_manifest=False)
        with pytest.raises(sync.MissingAsset, match="manifest"):
            sync.build_pairs(sync.list_local_assets(tmp_path))

    def test_mixed_orphan_asset_is_rejected(self, tmp_path):
        write_agri_fixture(tmp_path, flat=True)
        _, manifest = write_52w_fixture(tmp_path, as_of=SECOND_AS_OF, flat=True)
        manifest.unlink()
        with pytest.raises(sync.MissingAsset, match="manifest"):
            sync.build_pairs(sync.list_local_assets(tmp_path))

    def test_duplicate_names_do_not_create_extra_pairs(self, tmp_path):
        write_agri_fixture(tmp_path, flat=True)
        assets = sync.list_local_assets(tmp_path)
        pairs = sync.build_pairs(list(assets) + list(assets))
        assert [(pair.kind, pair.as_of) for pair in pairs] == [("agri", AS_OF)]


class TestRefreshFingerprints:
    def test_github_listing_captures_updated_at(self, monkeypatch):
        payload = [
            {
                "tag_name": "data-2026-11",
                "draft": False,
                "assets": [
                    {
                        "name": f"{AS_OF}.json.gz",
                        "browser_download_url": "u1",
                        "size": 111,
                        "updated_at": "2026-11-21T19:00:00Z",
                    },
                    {
                        "name": f"52w-{AS_OF}.json",
                        "browser_download_url": "u2",
                        "size": 10,
                    },
                ],
            }
        ]
        monkeypatch.setattr(sync, "_github_request", lambda url, token: payload)

        assets = sync.list_github_assets()
        assert assets[0].updated_at == "2026-11-21T19:00:00Z"
        assert sync.refresh_fingerprint(assets[0]) != sync.refresh_fingerprint(
            sync.ReleaseAsset(
                release=assets[0].release,
                name=assets[0].name,
                url=assets[0].url,
                size=assets[0].size,
                updated_at="2026-11-21T21:00:00Z",
            )
        )

    def test_local_fingerprint_tracks_size_and_mtime(self, tmp_path):
        write_52w_fixture(tmp_path)
        asset = next(a for a in sync.list_local_assets(tmp_path) if a.name.endswith(".json.gz"))
        first = sync.refresh_fingerprint(asset)

        stat = asset.local_path.stat()
        os.utime(asset.local_path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000))
        assert sync.refresh_fingerprint(asset) != first
        resized = sync.ReleaseAsset(
            release=asset.release,
            name=asset.name,
            local_path=asset.local_path,
            size=(asset.size or 0) + 1,
        )
        assert sync.refresh_fingerprint(resized) != sync.refresh_fingerprint(asset)

    def test_run_sync_records_selected_fingerprints(self, tmp_path):
        assets = tmp_path / "assets"
        write_agri_fixture(assets)
        write_52w_fixture(assets)
        state = tmp_path / "state.json"

        summary = sync.run_sync(
            mode="latest",
            assets_dir=assets,
            cache_dir=tmp_path / "cache",
            agri_db_path=tmp_path / "agri.db",
            state_file=state,
            dry_run=True,
            use_redis=False,
        )
        pairs = sync.build_pairs(sync.list_local_assets(assets))
        expected = {
            pair.kind: sync.refresh_fingerprint(pair.asset) for pair in pairs
        }
        assert summary.week52_fingerprint == expected["52w"]
        assert summary.agri_fingerprint == expected["agri"]
        assert "week52_fingerprint" in summary.as_dict()
        assert "agri_fingerprint" in summary.as_dict()


class TestAgriFailureIsolation:
    def test_partial_record_keeps_52w_and_retries_agri(self, tmp_path, monkeypatch):
        assets = tmp_path / "assets"
        write_agri_fixture(assets)
        write_52w_fixture(assets)
        engine = create_engine(
            f"sqlite:///{tmp_path / 'app.db'}",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        _create_levelbook(engine)
        Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        _seed_levelbook(
            Session,
            [
                {"symbol": "AAA", "high_52w": 1.0, "low_52w": 1.0, "close_52w": 1.0},
                {"symbol": "BBB", "high_52w": 1.0, "low_52w": 1.0, "close_52w": 1.0},
            ],
        )
        state = tmp_path / "state.json"
        kwargs = dict(
            mode="latest",
            assets_dir=assets,
            cache_dir=tmp_path / "cache",
            agri_db_path=tmp_path / "agri.db",
            session_factory=Session,
            state_file=state,
            use_redis=False,
        )
        pairs = sync.build_pairs(sync.list_local_assets(assets))
        agri_fingerprint = sync.refresh_fingerprint(
            next(pair.asset for pair in pairs if pair.kind == "agri")
        )
        original = sync.prepare_agri_rows

        def boom(_rows):
            raise RuntimeError("agri exploded")

        try:
            monkeypatch.setattr(sync, "prepare_agri_rows", boom)
            summary = sync.run_sync(**kwargs)

            assert summary.week52_added == 2
            assert summary.agri_rows_applied == 0
            assert summary.agri_error == "agri exploded"
            assert summary.week52_fingerprint is not None
            assert summary.agri_fingerprint is None

            record = json.loads(state.read_text(encoding="utf-8"))[-1]
            assert record["status"] == "partial"
            assert record["week52_fingerprint"] == summary.week52_fingerprint
            assert record["agri_fingerprint"] is None
            assert record["agri_error"] == "agri exploded"

            applied = sync.last_applied_pointers(state)
            assert applied.week52_fingerprint == summary.week52_fingerprint
            assert applied.agri_fingerprint is None
            assert applied.agri_fingerprint != agri_fingerprint

            monkeypatch.setattr(sync, "prepare_agri_rows", original)
            retry = sync.run_sync(**kwargs)
            assert retry.agri_error is None
            assert retry.agri_rows_applied == 2
            assert retry.agri_fingerprint == agri_fingerprint
            assert json.loads(state.read_text(encoding="utf-8"))[-1]["status"] == "ok"
        finally:
            engine.dispose()


class TestSyncLock:
    def test_held_lock_raises_sync_busy(self, tmp_path):
        state = tmp_path / "state.json"
        lock = Path(f"{state}.lock")
        handle = lock.open("a+")
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            with pytest.raises(sync.SyncBusy):
                sync.run_sync(
                    mode="latest",
                    assets_dir=tmp_path / "missing",
                    state_file=state,
                    dry_run=True,
                )
        finally:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
            handle.close()

    def test_lock_false_bypasses_held_lock(self, tmp_path):
        assets = tmp_path / "assets"
        write_agri_fixture(assets)
        write_52w_fixture(assets)
        state = tmp_path / "state.json"
        lock = Path(f"{state}.lock")
        handle = lock.open("a+")
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            summary = sync.run_sync(
                mode="latest",
                assets_dir=assets,
                cache_dir=tmp_path / "cache",
                state_file=state,
                dry_run=True,
                use_redis=False,
                lock=False,
            )
            assert summary.week52_dates == [AS_OF]
        finally:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
            handle.close()

    def test_none_state_file_does_not_create_a_lock(self, tmp_path):
        assets = tmp_path / "assets"
        write_52w_fixture(assets)
        sync.run_sync(
            mode="latest",
            assets_dir=assets,
            cache_dir=tmp_path / "cache",
            state_file=None,
            dry_run=True,
            use_redis=False,
        )
        assert not list(tmp_path.glob("*.lock"))


class TestMainAgriError:
    def test_agri_error_exits_nonzero(self, tmp_path, monkeypatch):
        monkeypatch.setattr(
            sync,
            "run_sync",
            lambda **_: sync.SyncSummary(mode="latest", agri_error="agri exploded"),
        )
        code = sync.main(
            ["--latest", "--assets-dir", str(tmp_path), "--state-file", str(tmp_path / "s.json")]
        )
        assert code == 1

    def test_clean_summary_exits_zero(self, tmp_path, monkeypatch):
        monkeypatch.setattr(sync, "run_sync", lambda **_: sync.SyncSummary(mode="latest"))
        code = sync.main(
            ["--latest", "--assets-dir", str(tmp_path), "--state-file", str(tmp_path / "s.json")]
        )
        assert code == 0


class TestWeek52Quarantine:
    """ACE regression: one invalid 52W row must not abort the whole sync leg.

    The live failure was a stale legacy asset row (ACE high 1268 < close 1295)
    raising ValueError out of the bulk upsert and rolling back the chunk.
    """

    # high < close: what _checked_range rejects for a same-session row.
    ACE_INVALID = {"high": 1268.0, "low": 1000.0, "close": 1295.0, "days_ago": 3}
    VALID = {"high": 110.0, "low": 80.0, "close": 100.0, "days_ago": 3}

    @staticmethod
    def _engine_and_session(tmp_path, rows):
        engine = create_engine(
            f"sqlite:///{tmp_path / 'app.db'}",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        _create_levelbook(engine)
        Session = sessionmaker(autocommit=False, autoflush=False, bind=engine)
        _seed_levelbook(Session, rows)
        return engine, Session

    @staticmethod
    def _snapshot(Session):
        session = Session()
        try:
            return {
                row.symbol: (row.high_52w, row.low_52w, row.close_52w)
                for row in session.query(StockLevelBook)
                .filter(StockLevelBook.timeframe == "1D")
                .all()
            }
        finally:
            session.close()

    def test_same_session_invalid_row_is_quarantined_valid_row_applied(self, tmp_path):
        engine, Session = self._engine_and_session(
            tmp_path,
            [
                # Seeded rows carry as_of=AS_OF, the payload session: the ACE
                # row is same-session invalid data, not a stale payload row.
                {"symbol": "ACE", "high_52w": 1.0, "low_52w": 1.0, "close_52w": 1.0},
                {"symbol": "AAA", "high_52w": 1.0, "low_52w": 1.0, "close_52w": 1.0},
            ],
        )
        try:
            report: dict = {}
            result = sync.apply_52w_data(
                Session,
                {
                    "symbols": {"ACE": self.ACE_INVALID, "AAA": self.VALID},
                    "as_of": AS_OF,
                },
                quarantine_report=report,
            )

            assert result == (1, 0)
            snapshot = self._snapshot(Session)
            assert snapshot["AAA"] == (110.0, 80.0, 100.0)
            assert snapshot["ACE"] == (1.0, 1.0, 1.0)  # invalid row untouched
            assert report["week52_rows_quarantined"] == 1
            assert report["week52_quarantined_symbols"] == ["ACE"]
            assert "ACE" in report["week52_quarantine_errors"][0]
            assert "high_52w 1268.0 < close_52w 1295.0" in report["week52_quarantine_errors"][0]
        finally:
            engine.dispose()

    def test_stale_invalid_row_for_newer_db_row_is_skipped_without_raising(self, tmp_path):
        engine, Session = self._engine_and_session(
            tmp_path,
            [
                {
                    "symbol": "ACE",
                    "as_of": "2026-11-22",  # newer than the payload below
                    "high_52w": 1368.0,
                    "low_52w": 1000.0,
                    "close_52w": 1337.9,
                },
            ],
        )
        try:
            stale = {"symbols": {"ACE": self.ACE_INVALID}, "as_of": SECOND_AS_OF}
            # Both entry points skip the stale row before validation.
            assert sync.apply_52w_data(Session, stale) == (0, 0)
            assert upsert_52w_ranges(Session, stale["symbols"], as_of=SECOND_AS_OF) == (0, 0)
            assert self._snapshot(Session)["ACE"] == (1368.0, 1000.0, 1337.9)
        finally:
            engine.dispose()

    def test_upsert_still_fails_loudly_on_same_session_invalid_row(self, tmp_path):
        engine, Session = self._engine_and_session(
            tmp_path,
            [{"symbol": "ACE", "high_52w": 1.0, "low_52w": 1.0, "close_52w": 1.0}],
        )
        try:
            with pytest.raises(ValueError, match="ACE: high_52w 1268.0 < close_52w 1295.0"):
                upsert_52w_ranges(Session, {"ACE": self.ACE_INVALID}, as_of=AS_OF)
            with pytest.raises(ValueError, match="ACE"):
                upsert_52w_ranges(Session, {"ACE": self.ACE_INVALID})
        finally:
            engine.dispose()

    def test_run_sync_quarantines_and_records_errors_without_aborting(self, tmp_path):
        assets = tmp_path / "assets"
        write_agri_fixture(assets)
        write_52w_fixture(
            assets,
            symbols={"ACE": self.ACE_INVALID, "AAA": self.VALID},
        )
        engine, Session = self._engine_and_session(
            tmp_path,
            [
                {"symbol": "ACE", "high_52w": 1.0, "low_52w": 1.0, "close_52w": 1.0},
                {"symbol": "AAA", "high_52w": 1.0, "low_52w": 1.0, "close_52w": 1.0},
            ],
        )
        state = tmp_path / "state.json"
        try:
            summary = sync.run_sync(
                mode="range",
                from_date=AS_OF,
                to_date=AS_OF,
                assets_dir=assets,
                cache_dir=tmp_path / "cache",
                agri_db_path=tmp_path / "agri.db",
                session_factory=Session,
                state_file=state,
                use_redis=False,
            )

            assert summary.week52_rows_quarantined == 1
            assert summary.week52_quarantined_symbols == ["ACE"]
            assert summary.week52_added == 1
            assert self._snapshot(Session)["AAA"] == (110.0, 80.0, 100.0)

            record = json.loads(state.read_text(encoding="utf-8"))[-1]
            assert record["status"] == "partial"
            assert record["week52_rows_quarantined"] == 1
            assert record["week52_quarantined_symbols"] == ["ACE"]
            assert any("ACE" in error for error in record["errors"])

            status = sync.read_release_sync_status(state)
            assert any("ACE" in error for error in status["errors"])
            # Valid rows applied, so the 52W fingerprint still advances.
            assert summary.week52_fingerprint is not None
            assert record["week52_fingerprint"] == summary.week52_fingerprint
        finally:
            engine.dispose()
