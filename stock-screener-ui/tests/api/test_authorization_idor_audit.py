"""Two-user IDOR/RBAC audit over the id-taking API surface.

User A (normal), user B (normal) and one admin are created in the per-test
in-memory SQLite DB. B owns one row of every user-owned resource; A then
addresses B's rows by id. The assertion for every audited route is the same:
the row is never served, and a write never lands.

Leaks this file pinned (each test failed before its fix):
- ``GET /api/bots/{bot_id}/{trades,trade-count,strategy-performance}``
  honoured ``?user_id_query=`` for any caller (identity spoofing).
- ``GET /api/strategies/bots`` and ``GET /api/strategies/bots/{bot_id}``
  listed/read every user's bots.
- ``GET /api/paper/chart/{symbol}?trade_id=`` fetched the trade by id/uuid
  with no owner filter.
"""

import json
import uuid
from datetime import datetime, timedelta
from unittest.mock import MagicMock, patch

import bcrypt
import pandas as pd
import pytest

from api.auth import create_access_token
from config import IST
from db import database as db_module
from db.models import (
    BacktestResult,
    BotConfig,
    NotifierEvent,
    OptionPaperPosition,
    Position,
    ReplaySavedConfig,
    Screener,
    StrategyConfig,
    Trade,
    User,
    bot_strategies,
)
from tests.helpers.shared_session import SharedSession

pytestmark = pytest.mark.unit


def _fast_hash(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt(rounds=4)).decode()


@pytest.fixture(autouse=True)
def _scratch_db(monkeypatch, db):
    """Keep self-opening helpers on the in-memory DB and Redis out of the loop."""
    proxy = lambda *args, **kwargs: SharedSession(db)  # noqa: E731
    monkeypatch.setattr(db_module, "SessionLocal", proxy)

    # Modules that imported SessionLocal by value at import time keep their
    # own reference; patch each one the audited handlers actually use.
    import api.bots_api.bot_operations as bot_operations
    import api.paper.endpoints as paper_endpoints
    import api.paper.history as paper_history

    for module in (bot_operations, paper_endpoints, paper_history):
        if hasattr(module, "SessionLocal"):
            monkeypatch.setattr(module, "SessionLocal", proxy)

    import api_server_fastapi as app_module

    # ``_lazy`` caches attribute lookups in module globals; pin the value so a
    # previously cached real SessionLocal cannot win.
    monkeypatch.setattr(app_module, "SessionLocal", proxy, raising=False)

    import cache.redis_client as redis_client

    store = {}
    monkeypatch.setattr(redis_client, "cache_get", lambda key: store.get(key), raising=False)
    monkeypatch.setattr(
        redis_client,
        "cache_set",
        lambda key, value, ttl=None: store.__setitem__(key, value) or True,
        raising=False,
    )
    monkeypatch.setattr(
        redis_client, "cache_delete", lambda key: store.pop(key, None) or True, raising=False
    )


@pytest.fixture
def actors(db):
    """Three real users + bearer headers minted through the real token path."""
    users = {}
    for uid, name, admin in ((1, "a", False), (2, "b", False), (3, "admin", True)):
        row = User(
            id=uid,
            email=f"{name}@audit.test",
            hashed_password=_fast_hash("pw"),
            display_name=name,
            is_active=True,
            is_admin=admin,
        )
        db.add(row)
        users[name] = row
    db.commit()

    out = {}
    for name, row in users.items():
        token, _ = create_access_token(row.id)
        out[name] = {"user": row, "headers": {"Authorization": f"Bearer {token}"}}
    return out


@pytest.fixture
def owned(db, actors):
    """A's and B's objects, one per user-owned model."""
    now = datetime.now(IST)
    a, b = actors["a"]["user"], actors["b"]["user"]

    def build(user, tag):
        bot = BotConfig(name=f"{tag} bot", user_id=user.id, is_active=True)
        db.add(bot)
        db.flush()
        strategy = StrategyConfig(
            name=f"{tag} strategy {uuid.uuid4().hex[:8]}",
            strategy_type="ORB",
            is_template=False,
            is_active=True,
        )
        db.add(strategy)
        db.flush()
        db.execute(bot_strategies.insert().values(bot_id=bot.id, strategy_id=strategy.id))
        trade = Trade(
            user_id=user.id,
            bot_id=bot.id,
            strategy_id=strategy.id,
            strategy_name=strategy.name,
            symbol="ONGC",
            side="BUY",
            quantity=10,
            entry_price=100.0,
            entry_time=now,
            exit_price=101.0,
            exit_time=now,
            is_test=False,
        )
        position = Position(
            user_id=user.id,
            bot_id=bot.id,
            strategy_id=strategy.id,
            strategy_name=strategy.name,
            symbol="ONGC",
            side="BUY",
            quantity=10,
            entry_price=100.0,
            entry_time=now,
            metadata_json=json.dumps({"notes": "original"}),
        )
        replay = ReplaySavedConfig(user_id=user.id, name=f"{tag} replay {uuid.uuid4().hex}", config={})
        backtest = BacktestResult(
            user_id=user.id,
            strategy_id=str(strategy.id),
            strategy_name=strategy.name,
            parameters="{}",
            symbols='["ONGC"]',
            results_json="[]",
            totals_json="{}",
        )
        event = NotifierEvent(
            event_type="audit_event",
            entity_kind="symbol",
            entity_id="ONGC",
            severity="info",
            title=f"{tag} private event",
            payload_json="{}",
            dedupe_key=f"audit-{tag}-{uuid.uuid4().hex}",
            occurred_at=now,
            user_id=user.id,
        )
        screener = Screener(user_id=user.id, name=f"{tag} screener {uuid.uuid4().hex}")
        option_pos = OptionPaperPosition(
            user_id=user.id,
            source="live",
            status="open",
            underlying="NIFTY",
            expiry="2026-12-24",
            entry_ts=now,
            entry_spot=100.0,
            lots=1,
            net_debit=1000.0,
            breakevens="[]",
        )
        db.add_all([trade, position, replay, backtest, event, screener, option_pos])
        return {
            "bot": bot,
            "strategy": strategy,
            "trade": trade,
            "position": position,
            "replay": replay,
            "backtest": backtest,
            "event": event,
            "screener": screener,
            "option_pos": option_pos,
        }

    a_owned = build(a, "A")
    b_owned = build(b, "B")
    db.commit()
    for obj in list(a_owned.values()) + list(b_owned.values()):
        db.refresh(obj)
    return {"a": a_owned, "b": b_owned}


# --------------------------------------------------------------------------- #
# Bots: every id route is owner-scoped (404 for a foreign bot)
# --------------------------------------------------------------------------- #

BOT_ROUTES = [
    ("GET", "/api/bots/{bot}"),
    ("PUT", "/api/bots/{bot}"),
    ("DELETE", "/api/bots/{bot}"),
    ("GET", "/api/bots/{bot}/logs"),
    ("GET", "/api/bots/{bot}/portfolio"),
    ("GET", "/api/bots/{bot}/positions"),
    ("GET", "/api/bots/{bot}/trades"),
    ("GET", "/api/bots/{bot}/trade-count"),
    ("GET", "/api/bots/{bot}/strategy-performance"),
    ("GET", "/api/bots/{bot}/performance"),
    ("GET", "/api/bots/{bot}/performance/compare"),
    ("GET", "/api/bots/{bot}/scan"),
    ("GET", "/api/bots/{bot}/status"),
    ("POST", "/api/bots/{bot}/start"),
    ("POST", "/api/bots/{bot}/stop"),
    ("POST", "/api/bots/{bot}/close-all"),
]


@pytest.mark.parametrize("method,template", BOT_ROUTES, ids=[f"{m} {p}" for m, p in BOT_ROUTES])
def test_bot_id_routes_hide_foreign_bot(client, actors, owned, method, template):
    path = template.format(bot=owned["b"]["bot"].uuid)
    kwargs = {"json": {"name": "hijacked"}} if method == "PUT" else {}
    response = client.request(method, path, headers=actors["a"]["headers"], **kwargs)
    assert response.status_code == 404, (method, path, response.status_code, response.text)


def test_bot_list_hides_foreign_bot(client, actors, owned):
    response = client.get("/api/bots", headers=actors["a"]["headers"])
    assert response.status_code == 200
    ids = {row["uuid"] for row in response.json()}
    assert owned["a"]["bot"].uuid in ids
    assert owned["b"]["bot"].uuid not in ids


@pytest.mark.parametrize("suffix", ["trades", "trade-count", "strategy-performance"])
def test_bot_user_id_query_cannot_impersonate(client, actors, owned, suffix):
    """?user_id_query= must not let a normal caller read another user's bot."""
    path = f"/api/bots/{owned['b']['bot'].uuid}/{suffix}?user_id_query={actors['b']['user'].id}"
    response = client.get(path, headers=actors["a"]["headers"])
    assert response.status_code == 403, (suffix, response.status_code, response.text)


@pytest.mark.parametrize("suffix", ["trades", "trade-count", "strategy-performance"])
def test_bot_user_id_query_still_works_for_self_and_admin(client, actors, owned, suffix):
    own = client.get(
        f"/api/bots/{owned['a']['bot'].uuid}/{suffix}?user_id_query={actors['a']['user'].id}",
        headers=actors["a"]["headers"],
    )
    assert own.status_code == 200, (suffix, own.status_code, own.text)

    admin = client.get(
        f"/api/bots/{owned['b']['bot'].uuid}/{suffix}?user_id_query={actors['b']['user'].id}",
        headers=actors["admin"]["headers"],
    )
    assert admin.status_code == 200, (suffix, admin.status_code, admin.text)


# --------------------------------------------------------------------------- #
# Strategy/Bot bridge
# --------------------------------------------------------------------------- #

def test_strategy_bot_list_is_owner_scoped(client, actors, owned):
    response = client.get("/api/strategies/bots", headers=actors["a"]["headers"])
    assert response.status_code == 200
    ids = {row["id"] for row in response.json()["bots"]}
    assert owned["a"]["bot"].uuid in ids
    assert owned["b"]["bot"].uuid not in ids


def test_strategy_bot_by_id_is_owner_scoped(client, actors, owned):
    foreign = client.get(
        f"/api/strategies/bots/{owned['b']['bot'].uuid}", headers=actors["a"]["headers"]
    )
    assert foreign.status_code == 404, foreign.text
    owning = client.get(
        f"/api/strategies/bots/{owned['b']['bot'].uuid}", headers=actors["b"]["headers"]
    )
    assert owning.status_code == 200, owning.text


# --------------------------------------------------------------------------- #
# Backtest history
# --------------------------------------------------------------------------- #

def test_backtest_history_get_and_delete_are_owner_scoped(client, actors, owned):
    foreign_uuid = owned["b"]["backtest"].uuid
    headers = actors["a"]["headers"]
    assert client.get(f"/api/backtest/history/{foreign_uuid}", headers=headers).status_code == 404
    assert client.delete(f"/api/backtest/history/{foreign_uuid}", headers=headers).status_code == 404
    owner = client.get(
        f"/api/backtest/history/{foreign_uuid}", headers=actors["b"]["headers"]
    )
    assert owner.status_code == 200, owner.text


# --------------------------------------------------------------------------- #
# Replay bundles
# --------------------------------------------------------------------------- #

def test_replay_config_delete_is_owner_scoped(client, actors, owned):
    foreign_id = owned["b"]["replay"].id
    assert (
        client.delete(f"/api/replay/configs/{foreign_id}", headers=actors["a"]["headers"]).status_code
        == 404
    )
    assert (
        client.delete(f"/api/replay/configs/{foreign_id}", headers=actors["b"]["headers"]).status_code
        == 200
    )


# --------------------------------------------------------------------------- #
# Notifications
# --------------------------------------------------------------------------- #

def test_notifier_event_read_is_owner_scoped(client, actors, owned):
    foreign_id = owned["b"]["event"].id
    response = client.post(
        f"/api/notifications/events/{foreign_id}/read", headers=actors["a"]["headers"]
    )
    assert response.status_code == 404, response.text
    own = client.post(
        f"/api/notifications/events/{owned['a']['event'].id}/read",
        headers=actors["a"]["headers"],
    )
    assert own.status_code == 200, own.text


# --------------------------------------------------------------------------- #
# Options paper positions
# --------------------------------------------------------------------------- #

@pytest.mark.parametrize(
    "method,path",
    [
        ("GET", "/api/options-paper/positions/{id}"),
        ("POST", "/api/options-paper/positions/{id}/close"),
        ("GET", "/api/options-paper/replay/{id}"),
    ],
    ids=["get", "close", "replay"],
)
def test_options_paper_position_routes_hide_foreign_position(client, actors, owned, method, path):
    url = path.format(id=owned["b"]["option_pos"].id)
    response = client.request(method, url, headers=actors["a"]["headers"])
    assert response.status_code == 404, (url, response.status_code, response.text)


# --------------------------------------------------------------------------- #
# Paper trades / positions
# --------------------------------------------------------------------------- #

def test_paper_trade_delete_and_patch_are_owner_scoped(client, actors, owned):
    trade_id = owned["b"]["trade"].uuid
    headers = actors["a"]["headers"]
    assert client.delete(f"/api/paper/trades/{trade_id}", headers=headers).status_code == 404
    assert (
        client.patch(
            f"/api/paper/trades/{trade_id}", headers=headers, json={"notes": "pwned"}
        ).status_code
        == 404
    )
    owner = client.patch(
        f"/api/paper/trades/{trade_id}", headers=actors["b"]["headers"], json={"notes": "mine"}
    )
    assert owner.status_code == 200, owner.text


def test_paper_position_patch_is_owner_scoped(client, actors, owned):
    position_id = owned["b"]["position"].uuid
    response = client.patch(
        f"/api/paper/positions/{position_id}",
        headers=actors["a"]["headers"],
        json={"notes": "pwned"},
    )
    assert response.status_code == 404, response.text


# --------------------------------------------------------------------------- #
# Saved screeners
# --------------------------------------------------------------------------- #

def test_screener_update_and_delete_are_owner_scoped(client, actors, owned):
    screener_id = owned["b"]["screener"].id
    headers = actors["a"]["headers"]
    assert (
        client.put(
            f"/api/screeners/{screener_id}", headers=headers, json={"name": "hijacked"}
        ).status_code
        == 404
    )
    assert client.delete(f"/api/screeners/{screener_id}", headers=headers).status_code == 404


# --------------------------------------------------------------------------- #
# Admin RBAC
# --------------------------------------------------------------------------- #

@pytest.mark.parametrize(
    "method,path",
    [
        ("GET", "/api/admin/levels/status"),
        ("GET", "/api/admin/cache-stats"),
        ("DELETE", "/api/admin/pattern-timeframes/definitely-unknown"),
    ],
    ids=["levels-status", "cache-stats", "delete-timeframe"],
)
def test_admin_routes_reject_normal_user(client, actors, method, path):
    response = client.request(method, path, headers=actors["a"]["headers"])
    assert response.status_code == 403, (path, response.status_code, response.text)


def test_require_admin_dependency_allows_admin(actors):
    from api.admin_routes import _require_admin

    assert _require_admin(actors["admin"]["user"]) is None
    with pytest.raises(Exception) as excinfo:
        _require_admin(actors["a"]["user"])
    assert getattr(excinfo.value, "status_code", None) == 403


# --------------------------------------------------------------------------- #
# Paper chart trade_id include
# --------------------------------------------------------------------------- #

@pytest.fixture
def chart_frame():
    index = pd.date_range("2026-03-30 09:15:00", periods=75, freq="1min", tz="Asia/Kolkata")
    return pd.DataFrame(
        {
            "open": [282.0 + i * 0.1 for i in range(75)],
            "high": [284.0 + i * 0.1 for i in range(75)],
            "low": [281.0 + i * 0.1 for i in range(75)],
            "close": [283.0 + i * 0.1 for i in range(75)],
            "volume": [10000] * 75,
        },
        index=index,
    )


def test_paper_chart_trade_id_include_is_owner_scoped(client, actors, owned, chart_frame):
    mock_api = MagicMock()
    mock_api.fetch_intraday_data_v3.return_value = chart_frame
    mock_api.fetch_historical_data_v3.return_value = chart_frame
    mock_trader = MagicMock()
    mock_trader.positions = {}

    foreign_trade_id = f"TRADE-{owned['b']['trade'].id:06d}"
    with patch(
        "upstox_trader.config_and_utils.upstox_api.UpstoxAPI", return_value=mock_api
    ), patch("api.paper.endpoints.get_paper_trader", return_value=mock_trader), patch(
        "api.paper.endpoints.get_cached_candles", return_value=(None, False)
    ), patch(
        "api.paper.endpoints.save_cached_candles"
    ):
        response = client.get(
            f"/api/paper/chart/ONGC?timeframe=5min&trade_id={foreign_trade_id}",
            headers=actors["a"]["headers"],
        )
    assert response.status_code == 200, response.text
    trade_ids = {str(row.get("trade_id")) for row in response.json()["trades"]}
    assert foreign_trade_id not in trade_ids
