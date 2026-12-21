"""GET /api/strategy-performance rolls trades up in SQL, not in Python."""

from datetime import datetime, timedelta

import pytest

import config
from db.models.trade import Trade

pytestmark = pytest.mark.unit


def _trade(user_id: int, strategy_name: str, net_pnl: float, *, strategy_id: int = 1, is_test: bool = False):
    now = datetime.now(config.IST)
    return Trade(
        user_id=user_id,
        strategy_id=strategy_id,
        strategy_name=strategy_name,
        symbol="TCS",
        side="BUY",
        quantity=10,
        entry_price=100.0,
        exit_price=101.0,
        entry_time=now - timedelta(hours=1),
        exit_time=now,
        pnl=net_pnl + 1.0,
        pnl_pct=0.0,
        costs=1.0,
        net_pnl=net_pnl,
        exit_reason="TP",
        is_test=is_test,
    )


def test_rolls_up_per_strategy_with_sql_aggregates(
    db, client, test_user, test_password, monkeypatch
):
    from sqlalchemy.orm import sessionmaker

    import api.strategy_performance as strategy_perf

    # The endpoint opens its own SessionLocal; point it at the test engine.
    monkeypatch.setattr(strategy_perf, "SessionLocal", sessionmaker(bind=db.get_bind()))

    db.add_all([
        _trade(test_user.id, "ORB", 10.0),
        _trade(test_user.id, "ORB", -5.0),
        _trade(test_user.id, "ORB", 0.0),  # breakeven: neither win nor loss
        _trade(test_user.id, "EMA", 7.0, strategy_id=2),
        # Excluded by the endpoint's filters.
        _trade(test_user.id, "EMA", 999.0, strategy_id=2, is_test=True),
    ])
    db.commit()

    login = client.post(
        "/api/auth/login",
        json={"email": test_user.email, "password": test_password},
    )
    assert login.status_code == 200, login.text
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    resp = client.get("/api/strategy-performance?days=30", headers=headers)
    assert resp.status_code == 200
    body = resp.json()
    by_name = {row["strategy_name"]: row for row in body["strategies"]}

    assert by_name["ORB"]["trades"] == 3
    assert by_name["ORB"]["wins"] == 1
    assert by_name["ORB"]["losses"] == 1
    assert by_name["ORB"]["net_pnl"] == 5.0
    assert by_name["ORB"]["total_pnl"] == 8.0
    assert by_name["ORB"]["costs"] == 3.0
    assert by_name["EMA"]["trades"] == 1
    assert by_name["EMA"]["net_pnl"] == 7.0
    assert body["total_trades"] == 4
    assert body["total_net_pnl"] == 12.0
    assert body["days"] == 30
    # Sorted by net_pnl descending.
    assert [row["strategy_name"] for row in body["strategies"]] == ["EMA", "ORB"]
