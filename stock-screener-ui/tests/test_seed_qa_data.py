"""Template catalog checks for scripts/seed_qa_data.py.

The seed script is parsed with ast instead of imported: importing it pulls in
the DB session factory and bcrypt, and this test must never touch
db/alphashri.db.
"""

import ast
import json
import os
from pathlib import Path

import pytest
import sqlalchemy as sa
from sqlalchemy.orm import sessionmaker

SEED_SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "seed_qa_data.py"

pytestmark = pytest.mark.unit


def _module_list(name: str):
    tree = ast.parse(SEED_SCRIPT.read_text(encoding="utf-8"), filename=str(SEED_SCRIPT))
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == name
            for target in node.targets
        ):
            return ast.literal_eval(node.value)
    raise AssertionError(f"{name} not found in {SEED_SCRIPT}")


def _by_name(entries):
    return {entry["name"]: entry for entry in entries}


def test_ema_cross_templates_keep_921_and_add_820():
    templates = _by_name(_module_list("TEMPLATES"))

    # The original 9/21 template stays.
    assert templates["EMA Cross Template"]["ema_fast_period"] == 9
    assert templates["EMA Cross Template"]["ema_slow_period"] == 21

    for name, fast, slow in (
        ("EMA 9/21 Cross Template", 9, 21),
        ("EMA 8/20 Cross Template", 8, 20),
    ):
        template = templates[name]
        assert template["strategy_type"] == "EMA_CROSS"
        assert (template["ema_fast_period"], template["ema_slow_period"]) == (fast, slow)
        assert template["enable_shorts"] is True


def test_ema_cross_variations_match_their_templates():
    template_names = {template["name"] for template in _module_list("TEMPLATES")}
    strategies = _by_name(_module_list("STRATEGIES"))

    # The original 9/21 variation stays.
    assert strategies["EMA Cross Default"]["ema_fast_period"] == 9
    assert strategies["EMA Cross Default"]["ema_slow_period"] == 21

    for name, template_name, fast, slow in (
        ("EMA 9/21 Cross", "EMA 9/21 Cross Template", 9, 21),
        ("EMA 8/20 Cross", "EMA 8/20 Cross Template", 8, 20),
    ):
        strategy = strategies[name]
        assert strategy["strategy_type"] == "EMA_CROSS"
        assert strategy["template_name"] == template_name
        assert template_name in template_names
        assert (strategy["ema_fast_period"], strategy["ema_slow_period"]) == (fast, slow)
        assert strategy["enable_shorts"] is True


def test_every_strategy_variation_points_at_a_seeded_template():
    template_names = {template["name"] for template in _module_list("TEMPLATES")}
    for strategy in _module_list("STRATEGIES"):
        assert strategy["template_name"] in template_names, strategy["name"]


def _module_tree():
    return ast.parse(SEED_SCRIPT.read_text(encoding="utf-8"), filename=str(SEED_SCRIPT))


def _module_assignment(name: str):
    for node in _module_tree().body:
        if isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == name
            for target in node.targets
        ):
            return node.value
    raise AssertionError(f"{name} not found in {SEED_SCRIPT}")


def _load_function(name: str):
    """Compile one top-level function with the script's literal globals."""
    tree = _module_tree()
    function = next(
        node for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == name
    )
    dev_environments = ast.literal_eval(_module_assignment("_DEV_ENVIRONMENTS"))

    module = ast.Module(body=[function], type_ignores=[])
    ast.fix_missing_locations(module)
    namespace = {"os": os, "_DEV_ENVIRONMENTS": dev_environments}
    exec(compile(module, str(SEED_SCRIPT), "exec"), namespace)
    return namespace[name]


def test_qa_password_comes_from_the_environment_with_the_dev_default():
    value = _module_assignment("QA_USER_PASSWORD")

    assert isinstance(value, ast.Call), "QA_USER_PASSWORD must not be a literal"
    assert ast.unparse(value.func) == "os.getenv"
    assert ast.literal_eval(value.args[0]) == "QA_USER_PASSWORD"
    assert ast.literal_eval(value.args[1]) == "qa123"


def test_admin_seeding_requires_an_explicit_dev_or_test_flag(monkeypatch):
    enabled = _load_function("qa_admin_seeding_enabled")

    for var in ("QA_SEED_ADMIN", "CI_MODE", "ENVIRONMENT"):
        monkeypatch.delenv(var, raising=False)

    monkeypatch.setenv("ENVIRONMENT", "production")
    assert enabled() is False

    monkeypatch.setenv("ENVIRONMENT", "production")
    monkeypatch.setenv("QA_SEED_ADMIN", "1")
    assert enabled() is True

    monkeypatch.delenv("QA_SEED_ADMIN")
    monkeypatch.setenv("CI_MODE", "1")
    assert enabled() is True

    monkeypatch.delenv("CI_MODE")
    monkeypatch.setenv("ENVIRONMENT", "local")
    assert enabled() is True


def test_qa_user_creation_does_not_hardcode_admin():
    create_qa_user = next(
        node for node in _module_tree().body
        if isinstance(node, ast.FunctionDef) and node.name == "create_qa_user"
    )
    user_calls = [
        node for node in ast.walk(create_qa_user)
        if isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "User"
    ]
    assert user_calls
    for call in user_calls:
        for keyword in call.keywords:
            if keyword.arg == "is_admin":
                assert not (
                    isinstance(keyword.value, ast.Constant)
                    and keyword.value.value is True
                ), "is_admin must be gated, not hardcoded True"


C04_VARIATION_NAME = "EMA 9/21 C04 (1:2)"
C04_LOCKED_PARAMS = {
    "risk_reward": "1:2",
    "min_day_return_pct": 1.0,
    "exit_on_reverse_cross": False,
    "trail_arm_pct": 0.2,
    "trail_giveback_pct": 0.1,
    "timeframe": 5,
    "trade_size": 100,
    "cooldown_bars": 3,
    "capital": 100000,
    "locked": True,
}


def test_locked_c04_variation_catalog_entry():
    strategy = _by_name(_module_list("STRATEGIES"))[C04_VARIATION_NAME]
    assert strategy["strategy_type"] == "EMA_CROSS"
    assert strategy["template_name"] == "EMA 9/21 Cross Template"
    assert "62.45%" in strategy["description"]
    assert "1.269" in strategy["description"]
    assert (strategy["ema_fast_period"], strategy["ema_slow_period"]) == (9, 21)
    assert (strategy["sl_pct"], strategy["tp_pct"]) == (1.0, 2.0)
    assert strategy["enable_shorts"] is False
    assert json.loads(strategy["params_json"]) == C04_LOCKED_PARAMS


C04_PLUS_VARIATION_NAME = "EMA 9/21 C04+ (1:2)"
C04_PLUS_LOCKED_PARAMS = {
    "ema_fast_period": 9,
    "ema_slow_period": 21,
    "stop_loss_pct": 1.0,
    "take_profit_pct": 2.0,
    "risk_reward": "1:2",
    "min_day_return_pct": 0.25,
    "trail_arm_pct": 0.0,
    "trail_giveback_pct": 0.1,
    "cooldown_bars": 3,
    "enable_shorts": False,
    "exit_on_reverse_cross": False,
    "no_entry_after_min": 840,
    "timeframe": 5,
    "trade_size": 100,
    "capital": 100000,
    "locked": True,
}


def test_locked_c04_and_c04_plus_variations_have_exact_params_json():
    strategies = _by_name(_module_list("STRATEGIES"))

    c04 = strategies[C04_VARIATION_NAME]
    assert json.loads(c04["params_json"]) == C04_LOCKED_PARAMS

    c04_plus = strategies[C04_PLUS_VARIATION_NAME]
    assert c04_plus["strategy_type"] == "EMA_CROSS"
    assert c04_plus["template_name"] == "EMA 9/21 Cross Template"
    assert "780" in c04_plus["description"]
    assert "50.77%" in c04_plus["description"]
    assert "1.579" in c04_plus["description"]
    assert "buy-and-hold" in c04_plus["description"]
    assert "equal-cap" in c04_plus["description"]
    assert (c04_plus["ema_fast_period"], c04_plus["ema_slow_period"]) == (9, 21)
    assert (c04_plus["sl_pct"], c04_plus["tp_pct"]) == (1.0, 2.0)
    assert c04_plus["enable_shorts"] is False
    assert json.loads(c04_plus["params_json"]) == C04_PLUS_LOCKED_PARAMS


def test_locked_c04_variations_seed_idempotently(tmp_path, monkeypatch):
    from db.database import Base
    from db.models import StrategyConfig
    from scripts import seed_qa_data

    engine = sa.create_engine(f"sqlite:///{tmp_path / 'c04_pair.db'}")
    Base.metadata.create_all(engine)
    monkeypatch.setattr(seed_qa_data, "SessionLocal", sessionmaker(bind=engine))
    db = seed_qa_data.SessionLocal()
    try:
        expected = {
            C04_VARIATION_NAME: C04_LOCKED_PARAMS,
            C04_PLUS_VARIATION_NAME: C04_PLUS_LOCKED_PARAMS,
        }
        for _ in range(2):
            seed_qa_data.create_strategies(db)
            db.commit()
            for name, params in expected.items():
                row = db.query(StrategyConfig).filter_by(name=name).one()
                assert row.is_template is False
                assert row.strategy_type == "EMA_CROSS"
                assert (row.ema_fast_period, row.ema_slow_period) == (9, 21)
                assert (row.sl_pct, row.tp_pct) == (1.0, 2.0)
                assert row.enable_shorts is False
                assert json.loads(row.params_json) == params
                assert row.to_dict()["params_json"] == params
    finally:
        db.close()
        engine.dispose()


def test_locked_c04_variation_seeded_with_exact_params_and_to_dict(tmp_path, monkeypatch):
    from db.database import Base
    from db.models import StrategyConfig
    from scripts import seed_qa_data

    engine = sa.create_engine(f"sqlite:///{tmp_path / 'c04.db'}")
    Base.metadata.create_all(engine)
    monkeypatch.setattr(seed_qa_data, "SessionLocal", sessionmaker(bind=engine))
    db = seed_qa_data.SessionLocal()
    try:
        seed_qa_data.create_strategies(db)
        db.commit()

        row = db.query(StrategyConfig).filter_by(name=C04_VARIATION_NAME).one()
        assert row.is_template is False
        assert row.strategy_type == "EMA_CROSS"
        assert (row.ema_fast_period, row.ema_slow_period) == (9, 21)
        assert (row.sl_pct, row.tp_pct) == (1.0, 2.0)
        assert row.enable_shorts is False
        assert json.loads(row.params_json) == C04_LOCKED_PARAMS
        assert row.to_dict()["params_json"] == C04_LOCKED_PARAMS

        row.params_json = None
        db.commit()
        seed_qa_data.create_strategies(db)
        db.commit()
        db.refresh(row)
        assert json.loads(row.params_json) == C04_LOCKED_PARAMS
        assert row.to_dict()["params_json"] == C04_LOCKED_PARAMS
    finally:
        db.close()
        engine.dispose()


LONG_HOLD_VARIATION_NAME = "EMA 9/21 LongHold 1D (1:2)"
LONG_HOLD_LOCKED_PARAMS = {
    "ema_fast_period": 9,
    "ema_slow_period": 21,
    "stop_loss_pct": 3.0,
    "take_profit_pct": 6.0,
    "risk_reward": "1:2",
    "trail_arm_pct": 2.0,
    "trail_giveback_pct": 1.0,
    "exit_on_reverse_cross": True,
    "cooldown_bars": 6,
    "max_hold_bars": 20,
    "enable_shorts": False,
    "timeframe": 1440,
    "trade_size": 100,
    "capital": 100000,
    "locked": True,
}

LOCKED_VARIATIONS = {
    C04_VARIATION_NAME: C04_LOCKED_PARAMS,
    C04_PLUS_VARIATION_NAME: C04_PLUS_LOCKED_PARAMS,
    LONG_HOLD_VARIATION_NAME: LONG_HOLD_LOCKED_PARAMS,
}


def test_all_three_locked_variations_have_exact_params_json():
    strategies = _by_name(_module_list("STRATEGIES"))

    long_hold = strategies[LONG_HOLD_VARIATION_NAME]
    assert long_hold["strategy_type"] == "EMA_CROSS_DAILY"
    assert long_hold["template_name"] == "EMA 9/21 Cross Template"
    assert "63 trades" in long_hold["description"]
    assert "76.19%" in long_hold["description"]
    assert "14.12" in long_hold["description"]
    assert "539,172" in long_hold["description"]
    assert "76% lower costs" in long_hold["description"]
    assert (long_hold["ema_fast_period"], long_hold["ema_slow_period"]) == (9, 21)
    assert (long_hold["sl_pct"], long_hold["tp_pct"]) == (3.0, 6.0)
    assert long_hold["enable_shorts"] is False

    for name, params in LOCKED_VARIATIONS.items():
        assert json.loads(strategies[name]["params_json"]) == params


def test_all_three_locked_variations_seed_idempotently(tmp_path, monkeypatch):
    from db.database import Base
    from db.models import StrategyConfig
    from scripts import seed_qa_data

    engine = sa.create_engine(f"sqlite:///{tmp_path / 'locked_variations.db'}")
    Base.metadata.create_all(engine)
    monkeypatch.setattr(seed_qa_data, "SessionLocal", sessionmaker(bind=engine))
    db = seed_qa_data.SessionLocal()
    try:
        for _ in range(2):
            seed_qa_data.create_strategies(db)
            db.commit()
            for name, params in LOCKED_VARIATIONS.items():
                row = db.query(StrategyConfig).filter_by(name=name).one()
                assert row.is_template is False
                assert (row.ema_fast_period, row.ema_slow_period) == (9, 21)
                assert row.enable_shorts is False
                assert json.loads(row.params_json) == params
                assert row.to_dict()["params_json"] == params
                if name == LONG_HOLD_VARIATION_NAME:
                    assert row.strategy_type == "EMA_CROSS_DAILY"
                    assert (row.sl_pct, row.tp_pct) == (3.0, 6.0)
                else:
                    assert row.strategy_type == "EMA_CROSS"
                    assert (row.sl_pct, row.tp_pct) == (1.0, 2.0)
    finally:
        db.close()
        engine.dispose()
