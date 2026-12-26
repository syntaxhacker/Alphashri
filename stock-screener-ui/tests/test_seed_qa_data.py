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


RETIRED_VARIATION_NAMES = {
    "EMA 9/21 C04 (1:2)",
    "EMA 9/21 C04+ (1:2)",
    "EMA 9/21 LongHold 1D (1:2)",
}


def test_retired_locked_variations_are_absent_from_seed_catalog():
    strategies = _by_name(_module_list("STRATEGIES"))

    assert RETIRED_VARIATION_NAMES.isdisjoint(strategies)
    for name in ("EMA Cross Default", "EMA 9/21 Cross", "EMA 8/20 Cross"):
        assert strategies[name]["strategy_type"] == "EMA_CROSS"
        assert "params_json" not in strategies[name]


def test_seed_removes_retired_locked_variations_idempotently(tmp_path, monkeypatch):
    from db.database import Base
    from db.models import StrategyConfig
    from scripts import seed_qa_data

    engine = sa.create_engine(f"sqlite:///{tmp_path / 'ema_seed.db'}")
    Base.metadata.create_all(engine)
    monkeypatch.setattr(seed_qa_data, "SessionLocal", sessionmaker(bind=engine))
    db = seed_qa_data.SessionLocal()
    try:
        seed_qa_data.create_strategies(db)
        db.commit()
        assert {row.name for row in db.query(StrategyConfig.name)}.isdisjoint(
            RETIRED_VARIATION_NAMES
        )

        for name in RETIRED_VARIATION_NAMES:
            db.add(StrategyConfig(name=name, strategy_type="EMA_CROSS", is_template=False))
        db.commit()

        for _ in range(2):
            seed_qa_data.seed_qa_data()
            db.expire_all()
            assert db.query(StrategyConfig).filter(
                StrategyConfig.name.in_(RETIRED_VARIATION_NAMES)
            ).count() == 0
            assert db.query(StrategyConfig).filter_by(name="EMA Cross Default").count() == 1
            assert db.query(StrategyConfig).filter_by(name="EMA 9/21 Cross").count() == 1
            assert db.query(StrategyConfig).filter_by(name="EMA 8/20 Cross").count() == 1
    finally:
        db.close()
        engine.dispose()


def test_locked_portfolio_alpha_variations_carry_honest_6y_metrics_and_causal_params():
    strategies = _by_name(_module_list("STRATEGIES"))

    dd = strategies["DD Dip Band Overlay (NIFTY50)"]
    assert dd["strategy_type"] == "DD_DIP_BAND"
    assert "19,238,955" in dd["description"]
    assert "15,096,347" in dd["description"]
    assert "2.09" in dd["description"]
    assert "11.18%" in dd["description"]
    assert "train" in dd["description"].lower() and "test" in dd["description"].lower()
    dd_params = json.loads(dd["params_json"])
    assert dd_params == {
        "locked": True,
        "timeframe": 1440,
        "days": 2190,
        "lookback_peak": 120,
        "dd_low_pct": 2.0,
        "dd_high_pct": 6.0,
        "rebalance": "month_start",
    }

    mom = strategies["12M Momentum Rotation K10"]
    assert mom["strategy_type"] == "MOMENTUM12_ROTATION"
    assert "17,911,134" in mom["description"]
    assert "15,096,347" in mom["description"]
    assert "1.47" in mom["description"]
    assert "20.15%" in mom["description"]
    assert "train" in mom["description"].lower() and "test" in mom["description"].lower()
    mom_params = json.loads(mom["params_json"])
    assert mom_params == {
        "locked": True,
        "timeframe": 1440,
        "days": 2190,
        "lookback": 252,
        "skip_recent": 5,
        "rebalance_every": 5,
        "top_k": 10,
    }


def test_portfolio_alpha_variations_are_excluded_from_bot_allocations(tmp_path, monkeypatch):
    from db.database import Base
    from scripts import seed_qa_data

    engine = sa.create_engine(f"sqlite:///{tmp_path / 'alpha_seed.db'}")
    Base.metadata.create_all(engine)
    monkeypatch.setattr(seed_qa_data, "SessionLocal", sessionmaker(bind=engine))
    monkeypatch.setattr(seed_qa_data, "print_summary", lambda *args: None)
    allocations = []

    class DummyBot:
        id = 1

    def capture_bot(db, strategies, user_id, bot_name="Multi-Strategy QA Bot"):
        allocations.append(set(strategies))
        return DummyBot()

    monkeypatch.setattr(seed_qa_data, "create_bot", capture_bot)
    seed_qa_data.seed_qa_data()

    assert allocations
    for names in allocations:
        assert "DD Dip Band Overlay (NIFTY50)" not in names
        assert "12M Momentum Rotation K10" not in names
    engine.dispose()


def test_retired_locked_variation_cleanup_list_keeps_only_ema_losers():
    from scripts import seed_qa_data

    assert tuple(seed_qa_data.REMOVED_LOCKED_VARIATION_NAMES) == (
        "EMA 9/21 C04 (1:2)",
        "EMA 9/21 C04+ (1:2)",
        "EMA 9/21 LongHold 1D (1:2)",
    )


def test_locked_52w_swing_variations_reference_swing_defaults():
    from trading.week52.swing_defaults import HighSwingDefaults, LowOptionsSwingDefaults

    strategies = _by_name(_module_list("STRATEGIES"))
    high = HighSwingDefaults()
    low = LowOptionsSwingDefaults()

    assert high.lock_name in strategies and low.lock_name in strategies
    high_row = strategies[high.lock_name]
    low_row = strategies[low.lock_name]

    assert high_row["strategy_type"] == "52W_CHASER"
    assert json.loads(high_row["params_json"]) == high.lock_params()
    high_params = json.loads(high_row["params_json"])
    assert (high_params["days"], high_params["timeframe"]) == (2190, 1440)
    assert high_params["enable_swing_gates"] is True
    for token in ("RESEARCH-ONLY", "NOT DEPLOYABLE", "-0.145%", "8,234",
                  "SL-first", "+0.790%", "-0.112%", "+0.801%", "9,729", "17.8%",
                  "0.20pp", "+2.484%", "NOT implemented", "-0.6668%",
                  "dist_low_pct>=100", "vol_ratio20>=1.5", "gap_pct>=0.5",
                  "volume[t-20:t-1]", "turnover20>=10000000",
                  "100*(open[t]-close[t-1])/close[t-1]", "NIFTY50"):
        assert token in high_row["description"]
    assert "within 0.5%" not in high_row["description"]
    assert "+0.808%" not in high_row["description"]
    assert high_params["overnight_gap_pct_min"] == 0.5
    assert high_params["turnover20_min_inr"] == 10_000_000.0
    assert "gap_pct_max" not in high_params
    assert "EMA_CROSS" != high_row["strategy_type"]

    assert low_row["strategy_type"] == "WEEK52_LOW_OPTIONS"
    assert json.loads(low_row["params_json"]) == low.lock_params()
    low_params = json.loads(low_row["params_json"])
    assert (low_params["days"], low_params["timeframe"]) == (2190, 1440)
    assert low_params["proxy"] is True and low_params["options_only"] is True
    assert low_params["pe_continuation_rejected"] is True
    desc = low_row["description"].lower()
    assert "proxy, not a filled option backtest" in desc
    assert "0 expired keys" in desc
    assert "pe continuation rejected" in desc
    for token in ("6,874", "46.94%", "55%", "2.463", "80 trades", "6,174", "7,063"):
        assert token in low_row["description"]


def test_locked_52w_swing_variations_seeded_in_db_and_absent_from_bot_allocations(tmp_path, monkeypatch):
    from db.database import Base
    from db.models import StrategyConfig
    from scripts import seed_qa_data
    from trading.week52.swing_defaults import HighSwingDefaults, LowOptionsSwingDefaults

    engine = sa.create_engine(f"sqlite:///{tmp_path / 'swing_seed.db'}")
    Base.metadata.create_all(engine)
    monkeypatch.setattr(seed_qa_data, "SessionLocal", sessionmaker(bind=engine))
    monkeypatch.setattr(seed_qa_data, "print_summary", lambda *args: None)
    allocations = []

    class DummyBot:
        id = 1

    def capture_bot(db, strategies, user_id, bot_name="Multi-Strategy QA Bot"):
        allocations.append(set(strategies))
        return DummyBot()

    monkeypatch.setattr(seed_qa_data, "create_bot", capture_bot)
    seed_qa_data.seed_qa_data()

    db = seed_qa_data.SessionLocal()
    try:
        for defaults in (HighSwingDefaults(), LowOptionsSwingDefaults()):
            row = db.query(StrategyConfig).filter_by(name=defaults.lock_name, is_template=False).one()
            assert row.strategy_type == defaults.strategy_type
            assert json.loads(row.params_json) == defaults.lock_params()
            assert all(defaults.lock_name not in names for names in allocations)
            assert db.query(StrategyConfig).filter_by(name=defaults.lock_name).count() == 1
        # Re-seeding is idempotent and never resurrects retired losers.
        seed_qa_data.seed_qa_data()
        assert db.query(StrategyConfig).filter(
            StrategyConfig.name.in_(RETIRED_VARIATION_NAMES)
        ).count() == 0
    finally:
        db.close()
        engine.dispose()
