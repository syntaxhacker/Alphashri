"""Pool-leak regressions: sessions must close on exception paths, and the
auth dependency must release its connection before slow/streaming handlers."""

import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

pytestmark = pytest.mark.unit


class _RaisingSession:
    """Query chain raises like a pool timeout mid-read; records close()."""

    def __init__(self):
        self.closed = False

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()
        return False

    def close(self):
        self.closed = True

    def query(self, *args):
        chain = MagicMock()
        chain.filter.return_value.all.side_effect = RuntimeError("pool timeout")
        return chain


def test_chart_last_trading_day_closes_session_on_query_error():
    from api.chart import _get_last_trading_day

    fake = _RaisingSession()
    with patch("db.database.SessionLocal", return_value=fake):
        result = _get_last_trading_day()
    assert fake.closed
    assert isinstance(result, str)


def test_symbols_load_instruments_closes_session_on_query_error():
    import api.symbols as symbols

    fake = _RaisingSession()
    saved = (symbols._instruments_cache, symbols._instruments_loaded)
    symbols._instruments_loaded = False
    try:
        with patch.object(symbols, "SessionLocal", return_value=fake):
            symbols._load_instruments()
    finally:
        symbols._instruments_cache, symbols._instruments_loaded = saved
    assert fake.closed


def test_get_current_user_closes_db_before_return():
    from api.auth import get_current_user

    row = SimpleNamespace(
        id=5, uuid="u-5", email="qa@test.com", hashed_password="x",
        display_name="QA", created_at=None, updated_at=None,
        is_active=True, is_admin=False, initial_capital=0.0,
    )
    db = MagicMock()
    db.get_bind.side_effect = RuntimeError("no bind")  # cache bucket None -> DB lookup
    db.query.return_value.filter.return_value.first.return_value = row
    creds = SimpleNamespace(credentials="token")
    with patch("api.auth.decode_token", return_value={"type": "access", "sub": "5", "jti": "t1"}):
        user = get_current_user(creds, db)
    assert user.id == 5
    db.close.assert_called_once()


def test_pool_int_env_parsing(monkeypatch):
    from db.database import _pool_int

    monkeypatch.delenv("DB_POOL_SIZE", raising=False)
    assert _pool_int("DB_POOL_SIZE", 10) == 10
    monkeypatch.setenv("DB_POOL_SIZE", "25")
    assert _pool_int("DB_POOL_SIZE", 10) == 25
    monkeypatch.setenv("DB_POOL_SIZE", "bogus")
    assert _pool_int("DB_POOL_SIZE", 10) == 10
    monkeypatch.setenv("DB_POOL_SIZE", "0")
    assert _pool_int("DB_POOL_SIZE", 10) == 10
