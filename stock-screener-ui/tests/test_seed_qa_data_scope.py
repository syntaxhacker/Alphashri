"""DB-11: QA seed cleanup is scoped, refreshes the password, one transaction."""

from __future__ import annotations

import bcrypt
import pytest
import sqlalchemy as sa
from sqlalchemy.orm import sessionmaker

from db.models import BacktestResult, BotConfig, StrategyConfig, User

pytestmark = pytest.mark.unit


@pytest.fixture
def env(tmp_path, monkeypatch):
    from db.database import Base
    from scripts import seed_qa_data

    engine = sa.create_engine(f"sqlite:///{tmp_path / 'qa.db'}")
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine)
    monkeypatch.setattr(seed_qa_data, "SessionLocal", factory)
    yield seed_qa_data, factory
    engine.dispose()


def _backtest(user_id: int) -> BacktestResult:
    return BacktestResult(
        user_id=user_id,
        strategy_id="1",
        strategy_name="ORB",
        parameters="{}",
        symbols="[]",
        results_json="{}",
        totals_json="{}",
    )


def test_clean_only_removes_qa_rows(env):
    seed, factory = env
    db = factory()
    try:
        qa = User(email=seed.QA_USER_EMAIL, hashed_password="x", display_name="QA", is_active=True)
        other = User(email="other@test.com", hashed_password="x", display_name="Other", is_active=True)
        db.add_all([qa, other])
        db.flush()
        db.add_all([
            BotConfig(name="Multi-Strategy QA Bot", user_id=qa.id),
            BotConfig(name="Other Bot", user_id=other.id),
            StrategyConfig(name="ORB Template", strategy_type="ORB", is_template=True),
            StrategyConfig(name="My Custom Strategy", strategy_type="ORB", is_template=False),
            _backtest(qa.id),
            _backtest(other.id),
        ])
        db.commit()
    finally:
        db.close()

    seed.clean_qa_data()

    db = factory()
    try:
        assert db.query(User).filter(User.email == seed.QA_USER_EMAIL).count() == 0
        assert db.query(User).filter(User.email == "other@test.com").count() == 1
        assert db.query(BotConfig).filter(BotConfig.name == "Other Bot").count() == 1
        assert db.query(StrategyConfig).filter(
            StrategyConfig.name == "My Custom Strategy"
        ).count() == 1
        assert db.query(BacktestResult).count() == 1
    finally:
        db.close()


def test_create_qa_user_refreshes_a_changed_password(env, monkeypatch):
    seed, factory = env
    monkeypatch.setattr(seed, "QA_USER_PASSWORD", "new-pass")
    db = factory()
    try:
        db.add(User(
            email=seed.QA_USER_EMAIL,
            hashed_password=bcrypt.hashpw(b"old-pass", bcrypt.gensalt(rounds=4)).decode(),
            display_name="QA",
            is_active=True,
        ))
        db.commit()

        user = seed.create_qa_user(db)
        db.commit()
        assert bcrypt.checkpw(b"new-pass", user.hashed_password.encode())
    finally:
        db.close()


def test_seed_failure_rolls_back_everything(env, monkeypatch):
    seed, factory = env

    def boom(_db):
        raise RuntimeError("boom")

    monkeypatch.setattr(seed, "create_strategies", boom)
    with pytest.raises(RuntimeError):
        seed.seed_qa_data()

    db = factory()
    try:
        assert db.query(User).filter(User.email == seed.QA_USER_EMAIL).count() == 0
    finally:
        db.close()
