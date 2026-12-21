"""Pagination contract for GET /api/backtest/history.

The endpoint historically returned every saved backtest (2,134 rows in a
soak) and ignored limit/offset. These tests pin the backward-compatible fix:
no params keeps the exact old unbounded ``{"history": [...]}`` payload, while
``limit`` (1-500) and ``offset`` (>=0) window the existing newest-first list.
The per-user list cache keeps storing the full history, never a page.
"""

import os
import sys
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

REPO_UI = Path(__file__).resolve().parents[1]
if str(REPO_UI) not in sys.path:
    sys.path.insert(0, str(REPO_UI))
os.chdir(REPO_UI)

import pytest

pytestmark = pytest.mark.unit


def _client(user_id=7):
    """Bare app with only the backtest router; user comes from an auth override."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from api.auth import get_current_user
    from api.backtest_routes import router

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=user_id)
    return TestClient(app, raise_server_exceptions=False)


class _FakeCache:
    """Dict-backed stand-in for cache.redis_client get/set."""

    def __init__(self, initial=None):
        self.store = dict(initial or {})
        self.get_calls = []
        self.set_calls = []

    def get(self, key):
        self.get_calls.append(key)
        return self.store.get(key)

    def set(self, key, value, ttl=None):
        self.set_calls.append((key, value, ttl))
        self.store[key] = value


def _rows(count=6, prefix="u"):
    """Newest-first rows, mirroring list_backtest_history's created_at desc order."""
    base = datetime(2026, 1, 1, 12, 0, 0)
    return [
        {
            "id": f"{prefix}-{i}",
            "strategy_id": "orb",
            "created_at": (base - timedelta(minutes=i)).isoformat(),
        }
        for i in range(count)
    ]


def _get(client, cache, handler, params=None):
    with mock.patch("cache.redis_client.cache_get", side_effect=cache.get), \
            mock.patch("cache.redis_client.cache_set", side_effect=cache.set), \
            mock.patch("api.backtest_routes.list_backtest_history", side_effect=handler):
        return client.get("/api/backtest/history", params=params or {})


def _ids(body):
    return [row["id"] for row in body["history"]]


class TestDefaultIsUnchanged:
    def test_no_params_returns_full_history_and_caches_it(self):
        rows = _rows()
        cache = _FakeCache()
        calls = []

        def handler(user_id):
            calls.append(user_id)
            return rows

        resp = _get(_client(), cache, handler)

        assert resp.status_code == 200, resp.text
        assert resp.json() == {"history": rows}
        assert calls == [7]
        assert cache.set_calls == [("backtest:7:history:list", {"history": rows}, 30)]

    def test_cache_hit_served_without_handler(self):
        rows = _rows()
        cache = _FakeCache({"backtest:7:history:list": {"history": rows}})

        def exploding(user_id):  # pragma: no cover - must not run
            raise AssertionError("handler must not run on a list cache hit")

        resp = _get(_client(), cache, exploding)

        assert resp.status_code == 200, resp.text
        assert resp.json() == {"history": rows}
        assert cache.set_calls == []


class TestPagination:
    def test_limit_returns_newest_rows(self):
        rows = _rows()
        resp = _get(_client(), _FakeCache(), lambda user_id: rows, {"limit": 3})

        assert resp.status_code == 200, resp.text
        assert _ids(resp.json()) == ["u-0", "u-1", "u-2"]

    def test_offset_skips_newest_rows(self):
        rows = _rows()
        resp = _get(_client(), _FakeCache(), lambda user_id: rows, {"offset": 2})

        assert resp.status_code == 200, resp.text
        assert _ids(resp.json()) == ["u-2", "u-3", "u-4", "u-5"]

    def test_limit_and_offset(self):
        rows = _rows()
        resp = _get(
            _client(), _FakeCache(), lambda user_id: rows,
            {"limit": 2, "offset": 2},
        )

        assert resp.status_code == 200, resp.text
        assert _ids(resp.json()) == ["u-2", "u-3"]

    def test_offset_beyond_length_returns_empty_history(self):
        rows = _rows()
        resp = _get(_client(), _FakeCache(), lambda user_id: rows, {"offset": 99})

        assert resp.status_code == 200, resp.text
        assert resp.json() == {"history": []}

    def test_limit_beyond_length_returns_remaining_rows(self):
        rows = _rows()
        resp = _get(_client(), _FakeCache(), lambda user_id: rows, {"limit": 500})

        assert resp.status_code == 200, resp.text
        assert _ids(resp.json()) == [row["id"] for row in rows]

    @pytest.mark.parametrize("limit", [1, 500])
    def test_limit_bounds_are_accepted(self, limit):
        rows = _rows()
        resp = _get(_client(), _FakeCache(), lambda user_id: rows, {"limit": limit})

        assert resp.status_code == 200, resp.text
        assert len(resp.json()["history"]) == min(limit, len(rows))

    def test_ordering_is_preserved(self):
        rows = _rows()
        resp = _get(_client(), _FakeCache(), lambda user_id: rows, {"limit": 4})

        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["history"] == rows[:4]
        created = [row["created_at"] for row in body["history"]]
        assert created == sorted(created, reverse=True)

    @pytest.mark.parametrize(
        "params",
        [
            {"limit": 0},
            {"limit": 501},
            {"limit": -1},
            {"limit": "abc"},
            {"limit": "1.5"},
            {"offset": -1},
            {"offset": "abc"},
        ],
        ids=["limit-zero", "limit-too-big", "limit-negative", "limit-nonnumeric",
             "limit-float", "offset-negative", "offset-nonnumeric"],
    )
    def test_invalid_limit_or_offset_is_422(self, params):
        cache = _FakeCache()
        resp = _get(_client(), cache, lambda user_id: _rows(), params)

        assert resp.status_code == 422, resp.text
        # Query validation runs before the endpoint body touches the cache.
        assert cache.get_calls == []
        assert cache.set_calls == []


class TestCacheAndUserIsolation:
    def test_cache_hit_is_paginated_without_touching_handler(self):
        rows = _rows()
        cache = _FakeCache({"backtest:7:history:list": {"history": rows}})

        def exploding(user_id):  # pragma: no cover - must not run
            raise AssertionError("handler must not run on a list cache hit")

        resp = _get(_client(), cache, exploding, {"limit": 2})

        assert resp.status_code == 200, resp.text
        assert _ids(resp.json()) == ["u-0", "u-1"]
        assert cache.set_calls == []

    def test_cold_paginated_request_caches_full_history_not_the_page(self):
        rows = _rows()
        cache = _FakeCache()
        resp = _get(_client(), cache, lambda user_id: rows, {"limit": 2})

        assert resp.status_code == 200, resp.text
        assert _ids(resp.json()) == ["u-0", "u-1"]
        assert cache.set_calls == [("backtest:7:history:list", {"history": rows}, 30)]

    def test_each_user_reads_and_caches_only_own_history(self):
        per_user = {7: _rows(3, prefix="seven"), 8: _rows(2, prefix="eight")}
        cache = _FakeCache()
        calls = []

        def handler(user_id):
            calls.append(user_id)
            return per_user[user_id]

        resp7 = _get(_client(7), cache, handler, {"limit": 2})
        resp8 = _get(_client(8), cache, handler, {"limit": 2})

        assert _ids(resp7.json()) == ["seven-0", "seven-1"]
        assert _ids(resp8.json()) == ["eight-0", "eight-1"]
        assert calls == [7, 8]
        assert cache.get_calls == [
            "backtest:7:history:list",
            "backtest:8:history:list",
        ]
        assert [key for key, _value, _ttl in cache.set_calls] == [
            "backtest:7:history:list",
            "backtest:8:history:list",
        ]


class TestPaginationAgainstRealHistoryQuery:
    """DB-backed: newest-first ordering and user scoping come from the real query."""

    @pytest.fixture(autouse=True)
    def _history_helpers_use_test_db(self, db, monkeypatch):
        import db.database as db_module

        from tests.helpers.shared_session import SharedSession

        monkeypatch.setattr(
            db_module, "SessionLocal", lambda *args, **kwargs: SharedSession(db)
        )

    def _seed(self, db):
        from db.models import BacktestResult, User

        db.add_all([
            User(id=1, email="page-owner@example.com", hashed_password="x",
                 display_name="Owner", is_active=True),
            User(id=2, email="page-other@example.com", hashed_password="x",
                 display_name="Other", is_active=True),
        ])
        base = datetime(2026, 1, 1, 9, 15, 0)
        for i in range(5):
            db.add(BacktestResult(
                uuid=f"00000000-0000-4000-8000-00000000000{i}",
                user_id=1,
                strategy_id="orb",
                strategy_name="ORB",
                parameters="{}",
                symbols=f'["S{i}"]',
                results_json="[]",
                totals_json="{}",
                created_at=base + timedelta(minutes=i),
            ))
        db.add(BacktestResult(
            uuid="99999999-9999-4999-8999-999999999999",
            user_id=2,
            strategy_id="ema_cross",
            strategy_name="EMA Cross",
            parameters="{}",
            symbols='["OTHER"]',
            results_json="[]",
            totals_json="{}",
            created_at=base + timedelta(hours=1),
        ))
        db.commit()

    def _request(self, user_id, params=None, cache=None):
        cache = cache if cache is not None else _FakeCache()
        with mock.patch("cache.redis_client.cache_get", side_effect=cache.get), \
                mock.patch("cache.redis_client.cache_set", side_effect=cache.set):
            resp = _client(user_id).get("/api/backtest/history", params=params or {})
        return resp, cache

    def test_default_is_all_owner_rows_newest_first(self, db):
        self._seed(db)
        resp, _ = self._request(1)

        assert resp.status_code == 200, resp.text
        assert _ids(resp.json()) == [
            f"00000000-0000-4000-8000-00000000000{i}" for i in (4, 3, 2, 1, 0)
        ]

    def test_limit_and_offset_window_the_ordered_query(self, db):
        self._seed(db)
        resp, _ = self._request(1, {"limit": 2, "offset": 1})

        assert resp.status_code == 200, resp.text
        assert _ids(resp.json()) == [
            "00000000-0000-4000-8000-000000000003",
            "00000000-0000-4000-8000-000000000002",
        ]

    def test_other_user_never_sees_owner_rows(self, db):
        self._seed(db)
        cache = _FakeCache()
        owner, _ = self._request(1, {"limit": 2}, cache)
        other, _ = self._request(2, {"limit": 2}, cache)

        assert _ids(owner.json()) == [
            "00000000-0000-4000-8000-000000000004",
            "00000000-0000-4000-8000-000000000003",
        ]
        assert _ids(other.json()) == ["99999999-9999-4999-8999-999999999999"]
        assert cache.get_calls == [
            "backtest:1:history:list",
            "backtest:2:history:list",
        ]
