"""Contract tests for the saved pattern-strategy config scope.

Persistence goes through the generic `/api/user-configs/backtest.pattern_strategies`
envelope; writes are strict (unknown keys / duplicate patterns / invalid bounds
rejected) and reads round-trip the named list.
"""

import copy
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from db.models import UserSavedConfig  # noqa: E402
from tests.api.conftest import auth_client, client, db, test_engine  # noqa: E402,F401

pytestmark = pytest.mark.unit

SCOPE = "backtest.pattern_strategies"
URL = f"/api/user-configs/{SCOPE}"

#: Fields added to ``PatternTradePlanV1`` after rows were already saved; the
#: read path fills them so old payloads stay readable.
TRADE_PLAN_DEFAULTS = {"timeframe": "1D", "exit_mode": "hold", "rr_target": 2.0}

SAMPLE = {
    "v": 1,
    "strategies": [
        {
            "id": "combo-1",
            "name": "Bear Flag Day Short",
            "description": "Daily bear flag combo",
            "match_mode": "any",
            "patterns": [
                {"pattern_id": "bear_flag", "status": "any", "min_confidence": 0},
                {"pattern_id": "head_shoulders", "status": "confirmed", "min_confidence": 55},
            ],
            "trade_plan": {
                "side": "auto",
                "holding_bars": 1,
                "stop_loss_pct": 0,
                "take_profit_pct": 0,
                "trade_size": 100,
                **TRADE_PLAN_DEFAULTS,
            },
        }
    ],
}


def test_saved_rule_schema_defaults_to_confirmed_breakout():
    from api.user_configs import PatternRuleV1

    assert PatternRuleV1(pattern_id="bear_flag").status == "confirmed"
    # Explicit pre-breakout forms remain supported when a user chooses them.
    assert PatternRuleV1(pattern_id="bear_flag", status="forming").status == "forming"
    assert PatternRuleV1(pattern_id="bear_flag", status="any").status == "any"


def test_scope_defaults_and_roundtrip(auth_client):
    fresh = auth_client.get(URL)
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["saved"] is False
    assert fresh.json()["config"] == {"v": 1, "strategies": []}

    put = auth_client.put(URL, json={"config": SAMPLE, "version": 1})
    assert put.status_code == 200, put.text
    assert put.json()["saved"] is True
    got = auth_client.get(URL)
    assert got.status_code == 200, got.text
    assert got.json()["config"] == SAMPLE


def test_legacy_trade_plan_reads_with_defaults(auth_client, db):
    legacy = copy.deepcopy(SAMPLE)
    legacy_plan = legacy["strategies"][0]["trade_plan"]
    for key in TRADE_PLAN_DEFAULTS:
        legacy_plan.pop(key)

    db.add(UserSavedConfig(user_id=1, scope=SCOPE, name="", config=legacy, version=1))
    db.commit()

    got = auth_client.get(URL)
    assert got.status_code == 200, got.text
    body = got.json()
    assert body["saved"] is True, body
    assert "warning" not in body
    assert body["config"]["strategies"][0]["trade_plan"] == {
        **legacy_plan,
        **TRADE_PLAN_DEFAULTS,
    }
    assert body["config"] == SAMPLE


def test_rejects_unknown_top_level_keys(auth_client):
    bad = {**SAMPLE, "extra": 1}
    resp = auth_client.put(URL, json={"config": bad})
    assert resp.status_code == 422
    assert resp.json()["detail"] == "unknown_key"
    assert resp.json()["keys"] == ["extra"]


def test_rejects_duplicate_patterns_and_ids(auth_client):
    dup_pattern = {
        "v": 1,
        "strategies": [
            {
                **SAMPLE["strategies"][0],
                "patterns": [
                    {"pattern_id": "bear_flag", "status": "any", "min_confidence": 0},
                    {"pattern_id": "bear_flag", "status": "confirmed", "min_confidence": 50},
                ],
            }
        ],
    }
    resp = auth_client.put(URL, json={"config": dup_pattern})
    assert resp.status_code == 422
    assert resp.json()["detail"] == "invalid_config"

    dup_id = {"v": 1, "strategies": [SAMPLE["strategies"][0], SAMPLE["strategies"][0]]}
    resp2 = auth_client.put(URL, json={"config": dup_id})
    assert resp2.status_code == 422
    assert resp2.json()["detail"] == "invalid_config"


def test_rejects_invalid_trade_plan_and_empty_patterns(auth_client):
    base = SAMPLE["strategies"][0]
    for over in (
        {"patterns": []},
        {"patterns": [{"pattern_id": "bear_flag"}] * 1, "name": "  "},
        {"trade_plan": {**base["trade_plan"], "holding_bars": 0}},
        {"trade_plan": {**base["trade_plan"], "stop_loss_pct": -1}},
        {"trade_plan": {**base["trade_plan"], "side": "sideways"}},
        {"match_mode": "sequence"},
    ):
        payload = {"v": 1, "strategies": [{**base, **over}]}
        resp = auth_client.put(URL, json={"config": payload})
        assert resp.status_code == 422, (over, resp.text)


def test_requires_auth(client):
    assert client.get(URL).status_code == 401
