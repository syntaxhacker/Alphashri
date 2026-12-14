"""Auth-LOW tail gates (sweep L1-L7, L9-L12): unauthenticated must 401/403.

Each case builds the smallest FastAPI app that mounts the real router, with
no auth override for the unauthenticated assertion and a
``get_current_user`` override for the authenticated one, so the handlers'
side effects (scans, DB reads) are mocked only where needed to reach 200.
"""

import sys
import types
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api.auth import get_current_user

pytestmark = pytest.mark.unit


def _app(router, user=None):
    app = FastAPI()
    app.include_router(router)
    if user is not None:
        app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app)


def _user(**kw):
    base = {"id": 1, "email": "test@example.com", "is_admin": False, "is_active": True}
    base.update(kw)
    return SimpleNamespace(**base)


# --------------------------------------------------------------------- bursts

class TestBurstsSingleGatedRegistration:
    """Duplicate registration: runtime matched the gated one first (bottom-up
    decorators) but OpenAPI generation took the last (unauthenticated) copy,
    so the spec lied. Exactly one gated GET registration must remain."""

    def test_exactly_one_gated_bursts_route(self):
        from api.reports_api.nifty import router

        matches = [
            r for r in router.routes
            if getattr(r, "path", None) == "/api/reports/nifty/bursts"
            and "GET" in (getattr(r, "methods", None) or set())
        ]
        assert len(matches) == 1
        dep_names = [
            getattr(d.dependency, "__name__", None) for d in matches[0].dependencies
        ]
        assert "get_current_user" in dep_names


# ----------------------------------------------------------------------- paper

@pytest.fixture()
def _paper_mocks(monkeypatch):
    import api.paper.endpoints as endpoints

    trader = MagicMock()
    trader.get_portfolio_status.return_value = {"total_value": 12345.0}
    trader.positions = {}
    trader.trades = []
    monkeypatch.setattr(endpoints, "get_paper_trader", lambda user_id=None: trader)

    risk_manager = SimpleNamespace(get_config=lambda: {"max_positions": 5})
    monkeypatch.setattr(endpoints, "get_risk_manager", lambda: risk_manager)

    cfg = MagicMock()
    cfg.to_dict.return_value = {"name": "orb_default", "risk_per_trade_pct": 0.01}
    import trading.config_loader as config_loader

    monkeypatch.setattr(config_loader, "get_strategy_config", lambda name=None: cfg)
    monkeypatch.setattr(config_loader, "get_strategy_by_id", lambda sid: cfg)

    fake_orb = types.ModuleType("orb_stock_screener")
    mock_row = MagicMock()
    mock_row.name = "RELIANCE"
    mock_row.close = 100.0
    mock_row.RSI = 55.0
    mock_row.ADX = 20.0
    mock_row.atr_pct = 1.5
    mock_row.orb_score = 7.0
    mock_df = MagicMock()
    mock_df.head.return_value.itertuples.return_value = [mock_row]
    mock_instance = MagicMock()
    mock_instance.screen.return_value = mock_df
    fake_orb.ORBStockScreener = MagicMock(return_value=mock_instance)
    monkeypatch.setitem(sys.modules, "orb_stock_screener", fake_orb)
    return trader


class TestPaperClusterAuth:
    @pytest.fixture()
    def paper_router(self):
        from api.paper_trading import router

        return router

    @pytest.mark.parametrize(
        "path",
        [
            "/api/paper/health",
            "/api/paper/signals",
            "/api/paper/config",
            "/api/paper/risk/config",
            "/api/paper/bot/status",
        ],
    )
    def test_requires_auth(self, paper_router, path):
        client = _app(paper_router)
        assert client.get(path).status_code == 401

    @pytest.mark.parametrize(
        "path",
        [
            "/api/paper/health",
            "/api/paper/signals",
            "/api/paper/config",
            "/api/paper/risk/config",
            "/api/paper/bot/status",
        ],
    )
    def test_ok_with_user(self, paper_router, _paper_mocks, path):
        client = _app(paper_router, user=_user())
        resp = client.get(path)
        assert resp.status_code == 200, resp.text


# ------------------------------------------------------------------ instruments

class TestInstrumentsDebugAdminGate:
    def test_unauthenticated_401(self):
        from api.symbols import router

        assert _app(router).get("/api/instruments/debug").status_code == 401

    def test_non_admin_403(self):
        from api.symbols import router

        client = _app(router, user=_user(is_admin=False))
        assert client.get("/api/instruments/debug").status_code == 403

    def test_admin_200(self, monkeypatch):
        from sqlalchemy import create_engine
        from sqlalchemy.orm import sessionmaker
        from sqlalchemy.pool import StaticPool

        import db.database as db_database
        from db.database import Base
        from tests.helpers.db import import_all_models

        import_all_models()
        engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(engine)
        monkeypatch.setattr(
            db_database, "SessionLocal", sessionmaker(bind=engine, autoflush=False)
        )

        from api.symbols import router

        client = _app(router, user=_user(is_admin=True))
        resp = client.get("/api/instruments/debug")
        assert resp.status_code == 200, resp.text
        assert "total_instruments" in resp.json()


# --------------------------------------------------------------------- heatmap

class TestHeatmapRefreshAuth:
    def test_unauthenticated_post_401_not_422(self):
        from api.heatmap import router

        assert _app(router).post("/api/heatmap/refresh").status_code == 401

    def test_ok_with_user(self, monkeypatch):
        import api.heatmap as heatmap

        monkeypatch.setattr(heatmap, "_get_cached_data", lambda force=False: [])
        monkeypatch.setattr(heatmap, "invalidate", lambda *a, **k: None)

        client = _app(heatmap.router, user=_user())
        resp = client.post("/api/heatmap/refresh")
        assert resp.status_code == 200, resp.text
        assert resp.json()["status"] == "refreshed"


# -------------------------------------------------------------------- backtest

class TestBacktestProgressAuth:
    def test_requires_auth(self):
        from api.backtest_routes import router

        assert _app(router).get("/api/backtest/progress").status_code == 401

    def test_ok_with_user(self):
        from api.backtest_routes import router

        client = _app(router, user=_user())
        resp = client.get("/api/backtest/progress")
        assert resp.status_code == 200, resp.text
        assert "running" in resp.json()


# --------------------------------------------------------------- legacy screener

class TestLegacyScreenerAuth:
    """Legacy GET /api/screener runs the trending scan on a cold cache key —
    the same trigger class the gated /api/market/snapshot is protected from.
    The probe is stubbed so neither side touches Redis/disk/compute."""

    @pytest.fixture()
    def _probe_stub(self, monkeypatch):
        import api_server_fastapi as server

        monkeypatch.setattr(
            server,
            "_screener_probe",
            lambda key: ({"approaching": [], "touched": [], "screener": "trending"}, True),
        )
        monkeypatch.setattr(
            server,
            "_compute_screener",
            lambda *a, **k: {"approaching": [], "touched": [], "screener": "trending"},
        )

    def test_requires_auth(self, _probe_stub):
        from api_server_fastapi import app

        client = TestClient(app)
        resp = client.get("/api/screener", params={"screener": "trending"})
        assert resp.status_code == 401

    def test_ok_with_user(self, _probe_stub, auth_client):
        # Root-conftest auth_client mounts the full app with a user override.
        resp = auth_client.get("/api/screener", params={"screener": "trending"})
        assert resp.status_code == 200, resp.text
