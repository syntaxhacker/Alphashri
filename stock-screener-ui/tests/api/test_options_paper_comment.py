"""``comment`` round-trips on options-paper positions (in-memory SQLite)."""
from __future__ import annotations

import importlib.util
from datetime import datetime
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations

from api.options_paper import service  # noqa: E402
from api.options_paper.schemas import OptionPaperOrderRequest  # noqa: E402
from db.models.option_snapshot import OptionChainSnapshot  # noqa: E402
from db.models.options_paper import OptionPaperPosition  # noqa: E402
from options_paper import spec  # noqa: E402

UNDERLYING = "IRFC"
EXPIRY = "2026-11-23"
SESSION = "2026-11-17"
ENTRY_TS = f"{SESSION}T09:47:00+05:30"
STRIKES = (82.5, 85.0)
COMMENT = "https://www.reddit.com/r/options/comments/abc123/irfc/ short note"
NOTES = "dock order"


@pytest.fixture(autouse=True)
def _ci_mode(monkeypatch):
    """Set CI_MODE per test so it cannot leak to unrelated modules via xdist."""
    monkeypatch.setenv("CI_MODE", "1")


@pytest.fixture(autouse=True)
def _lot_size(monkeypatch):
    monkeypatch.setattr(service, "get_lot", lambda symbol: 1000)
    monkeypatch.setattr(spec, "_live_listing", lambda symbol: [], raising=False)


@pytest.fixture(autouse=True)
def _frozen_clock(monkeypatch):
    monkeypatch.setattr(
        service, "_now", lambda: datetime.fromisoformat("2026-11-22T10:00:00+05:30")
    )


@pytest.fixture(autouse=True)
def _clear_replay_sessions_cache():
    service._clear_sessions_cache()
    yield
    service._clear_sessions_cache()


@pytest.fixture
def chain(db):
    for offset in range(4):
        ts = datetime.fromisoformat(f"{SESSION}T09:{47 + offset}:00")
        for strike in STRIKES:
            ce = 2.5 if strike == 82.5 else 0.9
            pe = 0.7 if strike == 82.5 else 1.4
            for side, ltp in (("CE", ce), ("PE", pe)):
                db.add(OptionChainSnapshot(
                    ts=ts, underlying=UNDERLYING, expiry=EXPIRY, strike=strike,
                    side=side, ltp=ltp, iv=18.0, oi=1200, volume=80,
                    spot=83.0, session_date=SESSION, quotes_live=False,
                    iv_source="upstox",
                ))
    db.commit()


def _replay_order(**overrides):
    body = {
        "underlying": UNDERLYING,
        "expiry": EXPIRY,
        "source": "replay",
        "entryTs": ENTRY_TS,
        "legs": [
            {"action": "BUY", "opt": "CE", "strike": 82.5, "lots": 1},
            {"action": "SELL", "opt": "CE", "strike": 85.0, "lots": 1},
        ],
        "slippageTicks": 0,
        "name": "IRFC bull call",
        "notes": NOTES,
        "comment": COMMENT,
    }
    body.update(overrides)
    return body


def _place(client, body):
    response = client.post("/api/options-paper/orders", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def test_comment_round_trips_post_get_list_and_db(auth_client, chain, db):
    result = _place(auth_client, _replay_order())
    position = result["position"]

    assert position["comment"] == COMMENT
    assert position["notes"] == NOTES

    row = db.query(OptionPaperPosition).one()
    assert row.comment == COMMENT
    assert row.notes == NOTES
    assert row.to_dict()["comment"] == COMMENT

    listed = auth_client.get("/api/options-paper/positions?status=open")
    assert listed.status_code == 200, listed.text
    rows = listed.json()["positions"]
    assert len(rows) == 1
    assert rows[0]["id"] == position["id"]
    assert rows[0]["comment"] == COMMENT
    assert rows[0]["notes"] == NOTES

    fetched = auth_client.get(f"/api/options-paper/positions/{position['id']}")
    assert fetched.status_code == 200, fetched.text
    assert fetched.json()["comment"] == COMMENT


def test_comment_defaults_to_empty_when_omitted(auth_client, chain, db):
    body = _replay_order()
    del body["comment"]
    result = _place(auth_client, body)

    assert result["position"]["comment"] == ""
    assert result["position"]["notes"] == NOTES
    assert db.query(OptionPaperPosition).one().comment in (None, "")


def test_comment_is_capped_at_1000_chars(auth_client, chain):
    result = _place(auth_client, _replay_order(comment="x" * 1200))

    assert result["position"]["comment"] == "x" * 1000
    assert result["position"]["notes"] == NOTES


def test_migration_adds_comment_with_empty_default_and_downgrades():
    path = (
        Path(__file__).resolve().parents[2]
        / "db/migrations/versions"
        / "2026_12_08_1200-cmt1a2b3c4d5e_add_option_paper_comment.py"
    )
    spec = importlib.util.spec_from_file_location("cmt_migration", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    assert migration.revision == "cmt1a2b3c4d5e"
    assert migration.down_revision == "fyr1a2b3c4d5e"

    engine = sa.create_engine("sqlite://")
    with engine.begin() as conn:
        conn.execute(sa.text("CREATE TABLE option_paper_positions (id INTEGER PRIMARY KEY)"))
        conn.execute(sa.text("INSERT INTO option_paper_positions (id) VALUES (1)"))
    with engine.begin() as conn:
        with Operations.context(MigrationContext.configure(conn)):
            migration.upgrade()
        cols = [r[1] for r in conn.execute(sa.text("PRAGMA table_info(option_paper_positions)"))]
        existing = conn.execute(
            sa.text("SELECT comment FROM option_paper_positions WHERE id = 1")
        ).scalar()
    assert "comment" in cols
    assert existing == ""

    with engine.begin() as conn:
        with Operations.context(MigrationContext.configure(conn)):
            migration.downgrade()
        cols = [r[1] for r in conn.execute(sa.text("PRAGMA table_info(option_paper_positions)"))]
    assert "comment" not in cols


def test_order_request_schema_accepts_comment():
    parsed = OptionPaperOrderRequest(**_replay_order())

    assert parsed.comment == COMMENT
    assert parsed.notes == NOTES
    omitted = _replay_order()
    del omitted["comment"]
    assert OptionPaperOrderRequest(**omitted).comment == ""
