"""Template catalog checks for scripts/seed_qa_data.py.

The seed script is parsed with ast instead of imported: importing it pulls in
the DB session factory and bcrypt, and this test must never touch
db/alphashri.db.
"""

import ast
from pathlib import Path

import pytest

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
