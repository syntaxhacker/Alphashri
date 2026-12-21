"""Canonical ``*_bars`` names for the persisted 52W bar-count fields.

``min_days_since_52w_high`` / ``recent_touch_days`` held trading-bar counts
under a "days" name. The canonical names are ``min_bars_since_52w_high`` /
``recent_touch_bars``; the legacy names stay accepted on input (dict config,
API payloads, ORM attribute) and are normalised to the canonical name on
output. Numeric values are unchanged — calibration was already in bars.
"""
import pytest

from api.strat_api.strat_models import StrategyCreate, StrategyUpdate
from db.models.bot import StrategyConfig as DbStrategyConfig
from trading.blind_52w_signals import Blind52WSignalGenerator
from trading.config_loader import StrategyConfigData
from trading.replay.engines.signal_swing import SWING_ENGINES
from trading.week52.defaults import ChaserDefaults, TargetDefaults
from trading.week52_chaser_signals import Week52ChaserSignalGenerator
from trading.week52_target_signals import Week52TargetSignalGenerator

pytestmark = pytest.mark.unit


@pytest.fixture(autouse=True)
def _ci_mode(monkeypatch):
    """Set CI_MODE per test so it cannot leak to unrelated modules via xdist."""
    monkeypatch.setenv("CI_MODE", "1")


# --- signal-generator config dicts: canonical, legacy, precedence ---

def test_blind_accepts_canonical_and_legacy_min_bars():
    assert Blind52WSignalGenerator({"min_bars_since_52w_high": 7}).min_bars_since_52w_high == 7
    assert Blind52WSignalGenerator({"min_days_since_52w_high": 9}).min_bars_since_52w_high == 9
    both = Blind52WSignalGenerator(
        {"min_bars_since_52w_high": 11, "min_days_since_52w_high": 9}
    )
    assert both.min_bars_since_52w_high == 11
    assert Blind52WSignalGenerator({}).min_bars_since_52w_high == 20


def test_chaser_accepts_canonical_and_legacy_recent_touch_bars():
    assert Week52ChaserSignalGenerator({"recent_touch_bars": 4}).recent_touch_bars == 4
    assert Week52ChaserSignalGenerator({"recent_touch_days": 6}).recent_touch_bars == 6
    both = Week52ChaserSignalGenerator({"recent_touch_bars": 8, "recent_touch_days": 6})
    assert both.recent_touch_bars == 8
    assert Week52ChaserSignalGenerator({}).recent_touch_bars == 3


def test_target_accepts_canonical_and_legacy_recent_touch_bars():
    assert Week52TargetSignalGenerator({"recent_touch_bars": 4}).recent_touch_bars == 4
    assert Week52TargetSignalGenerator({"recent_touch_days": 6}).recent_touch_bars == 6
    both = Week52TargetSignalGenerator({"recent_touch_bars": 8, "recent_touch_days": 6})
    assert both.recent_touch_bars == 8
    assert Week52TargetSignalGenerator({}).recent_touch_bars == 5


# --- canonical defaults dataclasses (values unchanged) ---

def test_defaults_use_bars_names_with_legacy_alias():
    assert ChaserDefaults().recent_touch_bars == 3
    assert ChaserDefaults().recent_touch_days == 3
    assert TargetDefaults().recent_touch_bars == 5
    assert TargetDefaults().recent_touch_days == 5


# --- replay ParamSpecs + legacy query-param normalisation ---

def _engine(strategy_id):
    return next(e for e in SWING_ENGINES if e.id == strategy_id)


def test_replay_param_specs_use_canonical_bars_names():
    target_names = {p.name: p for p in _engine("52w-target").params}
    assert "recent_touch_bars" in target_names
    assert "recent_touch_days" not in target_names
    assert "bars" in target_names["recent_touch_bars"].label.lower()

    blind_names = {p.name: p for p in _engine("blind-52w").params}
    assert "min_bars_since_52w_high" in blind_names
    assert "min_days_since_52w_high" not in blind_names
    assert "bars" in blind_names["min_bars_since_52w_high"].label.lower()


def test_replay_http_param_parsing_accepts_legacy_names():
    from types import SimpleNamespace

    from api.poc_nq import _parse_replay_params

    target = _engine("52w-target")
    legacy_only = _parse_replay_params(
        target, SimpleNamespace(query_params={"recent_touch_days": "4"})
    )
    assert legacy_only["recent_touch_bars"] == 4

    both = _parse_replay_params(
        target,
        SimpleNamespace(
            query_params={"recent_touch_days": "4", "recent_touch_bars": "6"}
        ),
    )
    assert both["recent_touch_bars"] == 6

    blind = _engine("blind-52w")
    blind_params = _parse_replay_params(
        blind, SimpleNamespace(query_params={"min_days_since_52w_high": "12"})
    )
    assert blind_params["min_bars_since_52w_high"] == 12


def test_replay_engine_accepts_legacy_param_names():
    assert _engine("52w-target")._make_gen({"recent_touch_days": 4}).recent_touch_bars == 4
    assert _engine("52w-target")._make_gen({"recent_touch_bars": 6}).recent_touch_bars == 6
    blind_legacy = _engine("blind-52w")._make_gen({"min_days_since_52w_high": 12})
    assert blind_legacy.min_bars_since_52w_high == 12
    blind_canonical = _engine("blind-52w")._make_gen({"min_bars_since_52w_high": 13})
    assert blind_canonical.min_bars_since_52w_high == 13


# --- DB model: canonical attribute on the kept physical column ---

def test_db_model_canonical_attribute_and_legacy_alias():
    from sqlalchemy import inspect as sa_inspect

    cols = [c for c in sa_inspect(DbStrategyConfig).columns if "52w_high" in c.name]
    # Physical column name is kept (no migration); only the ORM/API name changes.
    assert [c.name for c in cols] == ["min_days_since_52w_high"]
    assert DbStrategyConfig.min_bars_since_52w_high.key == "min_bars_since_52w_high"

    via_legacy_kwarg = DbStrategyConfig(
        name="Blind2", strategy_type="BLIND_52W", min_days_since_52w_high=15
    )
    assert via_legacy_kwarg.min_bars_since_52w_high == 15

    model = DbStrategyConfig(name="Blind", strategy_type="BLIND_52W")
    model.min_bars_since_52w_high = 17
    assert model.min_days_since_52w_high == 17
    model.min_days_since_52w_high = 23
    assert model.min_bars_since_52w_high == 23

    payload = model.to_dict()
    assert payload["min_bars_since_52w_high"] == 23
    assert "min_days_since_52w_high" not in payload


# --- config_loader dataclass ---

def test_config_loader_canonical_field_and_legacy_alias():
    data = StrategyConfigData()
    assert data.min_bars_since_52w_high == 20
    assert data.min_days_since_52w_high == 20

    data.min_days_since_52w_high = 31
    assert data.min_bars_since_52w_high == 31

    payload = data.to_dict()
    assert payload["min_bars_since_52w_high"] == 31
    assert "min_days_since_52w_high" not in payload


def test_config_loader_from_db_model_reads_canonical_attribute():
    model = DbStrategyConfig(name="Blind", strategy_type="BLIND_52W")
    model.min_bars_since_52w_high = 14
    data = StrategyConfigData.from_db_model(model)
    assert data.min_bars_since_52w_high == 14


# --- API request models: legacy alias in, canonical out ---

def test_strategy_create_accepts_legacy_and_canonical():
    legacy = StrategyCreate(name="x", strategy_type="BLIND_52W", min_days_since_52w_high=9)
    assert legacy.min_bars_since_52w_high == 9
    assert legacy.model_dump(exclude_unset=True)["min_bars_since_52w_high"] == 9
    assert "min_days_since_52w_high" not in legacy.model_dump(exclude_unset=True)

    canonical = StrategyCreate(name="x", strategy_type="BLIND_52W", min_bars_since_52w_high=7)
    assert canonical.min_bars_since_52w_high == 7

    both = StrategyCreate(
        name="x", strategy_type="BLIND_52W",
        min_bars_since_52w_high=11, min_days_since_52w_high=9,
    )
    assert both.min_bars_since_52w_high == 11


def test_strategy_update_accepts_legacy_and_canonical():
    legacy = StrategyUpdate(min_days_since_52w_high=9)
    assert legacy.min_bars_since_52w_high == 9
    dumped = legacy.model_dump(exclude_unset=True)
    assert dumped == {"min_bars_since_52w_high": 9}

    canonical = StrategyUpdate(min_bars_since_52w_high=7)
    assert canonical.model_dump(exclude_unset=True) == {"min_bars_since_52w_high": 7}
