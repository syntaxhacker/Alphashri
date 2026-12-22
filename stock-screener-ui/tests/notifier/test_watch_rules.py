"""Unit tests for the watchlist rule registry (BACKEND §1.2/§1.4/§1.5).

Pins the strict-write schema (caps, per-kind bounds, duplicates,
unknown kind/operator/market), the flat-alias folding, and the tolerant
normaliser (per-item drops + legacy ``rules[]`` conversion) that the
dedicated router and tick loader share via ``api/notifier/watch_rules``.
"""

import re
import sys
import uuid
from pathlib import Path

import pytest
from pydantic import ValidationError

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from api.notifier.detectors import PRICE_MOVE_1M_COOLDOWN_SEC, PRICE_MOVE_1M_PCT, PRICE_MOVE_5M_PCT, PRICE_MOVE_COOLDOWN_SEC, PRICE_MOVE_DAY_PCT  # noqa: E402
from api.notifier.watch_rules import (  # noqa: E402
    ALL_KINDS,
    INDEX_ALERT_DEFAULT_THRESHOLD_PCT,
    INDEX_ALERT_MAX_THRESHOLD_PCT,
    INDEX_ALERT_WINDOW_MIN,
    IndexAlertItemV1,
    IndexAlertsPayloadV1,
    KIND_ALIASES,
    KIND_REGISTRY,
    MAX_ALERTS_TOTAL,
    MAX_ID_LENGTH,
    PHASE_A_KINDS,
    AlertRuleV1,
    NotifierWatchlistV1,
    PctMoveParams,
    SmaCrossParams,
    WatchlistPayloadV1,
    WatchlistReadV1,
    canonical_kind,
    effective_cooldown_sec,
    effective_index_alert_cooldown_sec,
    effective_threshold_pct,
    is_known_kind,
    normalise_index_alerts_payload,
    normalise_watchlist_payload,
    validate_alert_params,
    validate_watchlist_payload,
)

pytestmark = pytest.mark.unit


def _aid() -> str:
    return str(uuid.uuid4())


def _alert(kind="price_above", params=None, **extra):
    if params is None:
        params = {
            "price_above": {"threshold": 2500.0},
            "price_below": {"threshold": 2500.0},
            "price_crosses": {"threshold": 2500.0},
            "pct_move_5m": {"threshold_pct": 2.0},
            "pct_move_day": {"threshold_pct": 4.0},
            "pct_move_1m": {"threshold_pct": 0.5},
            "sma_cross": {"timeframe": "1D", "direction": "above"},
        }[kind]
    return {"id": _aid(), "kind": kind, "params": params, **extra}


def _item(symbol="RELIANCE", alerts=None, **extra):
    return {
        "id": str(uuid.uuid4()),
        "symbol": symbol,
        "market": "india",
        "alerts": alerts if alerts is not None else [_alert()],
        **extra,
    }


def _payload(items=None):
    return {"items": items if items is not None else [_item()]}


def _many_items(count, alerts_per_item=0):
    items = []
    for i in range(count):
        alerts = [
            _alert(params={"threshold": 1000.0 + j})
            for j in range(alerts_per_item)
        ]
        items.append(_item(symbol=f"SYM{i}", alerts=alerts))
    return items


# FE↔BE kind parity (V792 §4): parse the TS sources of truth (regex only, no
# TS compiler, no third hardcoded kind list in this file).
_QUOTED_STRING_RE = re.compile(r"""["']([^"']+)["']""")
_WATCHLIST_KINDS_RE = re.compile(
    r"WATCHLIST_KINDS\s*=\s*\[(?P<body>.*?)\]\s*as\s+const", re.DOTALL
)
_DIALOG_KIND_RE = re.compile(r"type AlertRuleKind\s*=\s*(?P<body>[^;]+);", re.DOTALL)


def _read_frontend_source(relative: str) -> str:
    path = ROOT / relative
    if not path.is_file():
        pytest.skip(f"frontend source missing (parity source of truth absent): {path}")
    return path.read_text(encoding="utf-8")


def _frontend_watch_kinds() -> list[str]:
    text = _read_frontend_source("src/api/watchlist.ts")
    match = _WATCHLIST_KINDS_RE.search(text)
    assert match is not None, "WATCHLIST_KINDS declaration not found in src/api/watchlist.ts"
    values = _QUOTED_STRING_RE.findall(match.group("body"))
    assert values, "no watch kinds parsed from src/api/watchlist.ts"
    return values


def _frontend_dialog_kinds() -> list[str]:
    text = _read_frontend_source("src/components/market/AlertRuleDialog.tsx")
    match = _DIALOG_KIND_RE.search(text)
    assert match is not None, "AlertRuleKind union not found in AlertRuleDialog.tsx"
    values = _QUOTED_STRING_RE.findall(match.group("body"))
    assert values, "no dialog kinds parsed from AlertRuleDialog.tsx"
    return values


class TestWatchlistKindRegistry:
    def test_registry_covers_phase_a_kinds(self):
        assert set(ALL_KINDS) == {
            "price_above",
            "price_below",
            "price_crosses",
            "pct_move_5m",
            "pct_move_day",
            "pct_move_1m",
            "sma_cross",
        }
        assert set(PHASE_A_KINDS) == set(ALL_KINDS)

    def test_kind_defaults_follow_the_catalog(self):
        # BACKEND §1.3: price/sma cooldown 900; pct follows the detector constant.
        for kind in ("price_above", "price_below", "price_crosses", "sma_cross"):
            assert KIND_REGISTRY[kind].default_cooldown_sec == 900
        for kind in ("pct_move_5m", "pct_move_day"):
            assert KIND_REGISTRY[kind].default_cooldown_sec == PRICE_MOVE_COOLDOWN_SEC
        assert KIND_REGISTRY["pct_move_5m"].default_threshold_pct == PRICE_MOVE_5M_PCT
        assert KIND_REGISTRY["pct_move_day"].default_threshold_pct == PRICE_MOVE_DAY_PCT
        assert KIND_REGISTRY["pct_move_1m"].default_threshold_pct == PRICE_MOVE_1M_PCT == 0.5
        # 1m moves fast: shorter default cooldown than the 5m/day 900s.
        assert KIND_REGISTRY["pct_move_1m"].default_cooldown_sec == PRICE_MOVE_1M_COOLDOWN_SEC == 300

    def test_is_known_kind_is_alias_aware(self):
        assert is_known_kind("price_above")
        assert is_known_kind("sma20_daily_cross")
        assert not is_known_kind("rsi_cross")
        assert not is_known_kind(None)

    def test_backend_names_are_the_same_classes(self):
        assert NotifierWatchlistV1 is WatchlistPayloadV1


class TestWatchlistKindParityWithFrontend:
    """V792 §4: FE canonical kinds == BE registry; dialog alias resolves."""

    def test_frontend_watch_kinds_match_backend_registry(self):
        frontend = _frontend_watch_kinds()
        assert set(frontend) == set(ALL_KINDS)
        assert len(frontend) == len(set(frontend))
        # The client must never emit the BE write alias bare (§4 rationale).
        assert set(KIND_ALIASES).isdisjoint(frontend)

    def test_every_dialog_kind_resolves_to_a_registry_kind(self):
        dialog_kinds = _frontend_dialog_kinds()
        for kind in dialog_kinds:
            assert canonical_kind(kind) is not None, kind
        resolved = {canonical_kind(k) for k in dialog_kinds}
        assert resolved == set(ALL_KINDS)

    def test_registry_event_types_are_catalogued_with_expected_mapping(self):
        from api.notifier.catalog import CATALOG_BY_ID

        assert {k: KIND_REGISTRY[k].event_type for k in ALL_KINDS} == {
            "price_above": "watch_price_cross",
            "price_below": "watch_price_cross",
            "price_crosses": "watch_price_cross",
            "pct_move_5m": "price_move_spike",
            "pct_move_day": "price_move_spike",
            "pct_move_1m": "price_move_spike",
            "sma_cross": "watch_sma_cross",
        }
        assert {s.event_type for s in KIND_REGISTRY.values()} <= set(CATALOG_BY_ID)

    def test_service_and_detector_kind_sets_match_registry(self):
        from api.notifier import detectors, service

        service_kinds = (
            service._WATCH_PRICE_KINDS | service._WATCH_PCT_KINDS | service._WATCH_SMA_KINDS
        )
        assert set(service_kinds) == set(ALL_KINDS)
        # Detector SMA spellings include tick-only aliases (detectors.py
        # _WATCH_SMA_KINDS) that registry canonical_kind does not resolve;
        # service._WATCH_KIND_ALIASES maps them to sma_cross, so resolve via
        # that map first (deviation from §4 snippet, same invariant).
        detector_kinds = (
            set(detectors._WATCH_PRICE_KINDS.values())
            | set(detectors._WATCH_PCT_KINDS)
            | {
                service._WATCH_KIND_ALIASES.get(k) or canonical_kind(k) or k
                for k in detectors._WATCH_SMA_KINDS
            }
        )
        assert detector_kinds == set(ALL_KINDS)
        # Router fallback admits sma_cross too since the Phase-B flip
        # (V850): the fallback active set matches the registry kinds.
        from api.notifier.router import _WATCH_ACTIVE_KINDS

        assert set(_WATCH_ACTIVE_KINDS) == set(ALL_KINDS)


class TestWatchlistStrictWrite:
    @pytest.mark.parametrize(
        "kind,params",
        [
            ("price_above", {"threshold": 2500.0}),
            ("price_below", {"threshold": 2400.0, "hysteresis_pct": 0.5}),
            ("price_crosses", {"threshold": 2500.0}),
            ("pct_move_5m", {"threshold_pct": 2.0, "direction": "up"}),
            ("pct_move_5m", {"threshold_pct": None}),
            ("pct_move_1m", {"threshold_pct": 0.5, "direction": "any"}),
            ("pct_move_1m", {"threshold_pct": None}),
            ("pct_move_day", {}),
            ("sma_cross", {"timeframe": "1D", "direction": "below"}),
        ],
    )
    def test_every_kind_round_trips(self, kind, params):
        model = validate_watchlist_payload(_payload([_item(alerts=[_alert(kind, params)])]))
        alert = model.items[0].alerts[0]
        assert alert.kind == kind
        assert alert.enabled is True
        assert alert.cooldown_sec is None
        assert alert.severity_floor is None
        assert alert.telegram is False

    def test_defaults_are_filled_on_the_alert(self):
        dumped = validate_watchlist_payload(_payload()).model_dump()
        alert = dumped["items"][0]["alerts"][0]
        assert alert["enabled"] is True
        assert alert["cooldown_sec"] is None
        assert alert["severity_floor"] is None
        assert alert["telegram"] is False
        assert alert["params"] == {"threshold": 2500.0, "hysteresis_pct": 0.0}

    def test_flat_aliases_fold_into_params(self):
        alert = _alert(params=None, threshold=2600.0, severity="high", cooldown_sec=600)
        del alert["params"]
        model = validate_watchlist_payload(_payload([_item(alerts=[alert])]))
        parsed = model.items[0].alerts[0]
        assert parsed.params["threshold"] == 2600.0
        assert parsed.severity_floor == "high"
        assert parsed.severity == "high"
        assert parsed.cooldown_sec == 600

    def test_sma20_daily_cross_alias_defaults_to_1d_20(self):
        alert = {"id": _aid(), "kind": "sma20_daily_cross", "direction": "above"}
        model = validate_watchlist_payload(_payload([_item(alerts=[alert])]))
        parsed = model.items[0].alerts[0]
        assert parsed.kind == "sma_cross"
        assert parsed.params["timeframe"] == "1D"
        assert parsed.params["period"] == 20

    @pytest.mark.parametrize(
        "operator,kind,params,expected_direction",
        [
            ("above", "price_above", {"threshold": 10.0}, None),
            ("up", "pct_move_5m", {}, "up"),
            ("below", "sma_cross", {"timeframe": "1D"}, "below"),
        ],
    )
    def test_operator_folds_when_consistent(self, operator, kind, params, expected_direction):
        alert = {"id": _aid(), "kind": kind, "operator": operator, "params": params}
        model = validate_watchlist_payload(_payload([_item(alerts=[alert])]))
        parsed = model.items[0].alerts[0]
        if expected_direction is not None:
            assert parsed.params["direction"] == expected_direction

    @pytest.mark.parametrize(
        "alert",
        [
            {"id": _aid(), "kind": "price_above", "operator": "sideways", "params": {"threshold": 1.0}},
            {"id": _aid(), "kind": "price_above", "operator": "below", "params": {"threshold": 1.0}},
            {"id": _aid(), "kind": "pct_move_5m", "operator": "crosses", "params": {}},
            {"id": _aid(), "kind": "sma_cross", "operator": "any", "params": {"timeframe": "1D"}},
        ],
        ids=["unknown_operator", "conflicting_operator", "crosses_on_pct", "any_on_sma"],
    )
    def test_bad_operators_are_rejected(self, alert):
        with pytest.raises(ValidationError):
            validate_watchlist_payload(_payload([_item(alerts=[alert])]))

    def test_conflicting_flat_and_params_values_are_rejected(self):
        alert = _alert(threshold=2600.0)  # params already carries threshold 2500
        with pytest.raises(ValidationError):
            validate_watchlist_payload(_payload([_item(alerts=[alert])]))

    def test_severity_alias_conflict_is_rejected(self):
        alert = _alert(severity="high", severity_floor="info")
        with pytest.raises(ValidationError):
            validate_watchlist_payload(_payload([_item(alerts=[alert])]))

    @pytest.mark.parametrize(
        "payload",
        [
            pytest.param({**_payload(), "bogus": 1}, id="unknown_top_key"),
            pytest.param(_payload([_item(bogus=1)]), id="unknown_item_key"),
            pytest.param(_payload([_item(alerts=[_alert(bogus=1)])]), id="unknown_alert_key"),
            pytest.param(
                _payload([_item(alerts=[_alert(params={"threshold": 1.0, "bogus": 2})])]),
                id="unknown_params_key",
            ),
        ],
    )
    def test_unknown_keys_are_forbidden_at_every_level(self, payload):
        with pytest.raises(ValidationError):
            validate_watchlist_payload(payload)

    @pytest.mark.parametrize(
        "kind,params",
        [
            pytest.param("rsi_cross", {}, id="unknown_kind"),
            pytest.param("price_above", {"threshold_pct": 2.0}, id="pct_param_on_price_kind"),
            pytest.param("pct_move_5m", {"threshold": 10.0}, id="price_param_on_pct_kind"),
            pytest.param("price_above", {}, id="missing_threshold"),
            pytest.param("price_above", {"threshold": 0}, id="zero_threshold"),
            pytest.param("price_above", {"threshold": -5.0}, id="negative_threshold"),
            pytest.param("price_above", {"threshold": float("inf")}, id="infinite_threshold"),
            pytest.param("price_above", {"threshold": float("nan")}, id="nan_threshold"),
            pytest.param("price_above", {"threshold": 1.0, "hysteresis_pct": -0.1}, id="negative_hysteresis"),
            pytest.param("pct_move_5m", {"threshold_pct": 0.05}, id="pct_below_range"),
            pytest.param("pct_move_1m", {"threshold_pct": 0.05}, id="pct_1m_below_range"),
            pytest.param("pct_move_day", {"threshold_pct": 50.1}, id="pct_above_range"),
            pytest.param("pct_move_5m", {"direction": "sideways"}, id="bad_pct_direction"),
            pytest.param("sma_cross", {"timeframe": "1D", "direction": "sideways"}, id="bad_sma_direction"),
            pytest.param("sma_cross", {"timeframe": "1D", "direction": "above", "period": 1}, id="period_below_range"),
            pytest.param("sma_cross", {"timeframe": "1D", "direction": "above", "period": 201}, id="period_above_range"),
            pytest.param("sma_cross", {"timeframe": "1D", "direction": "above", "period": 2}, id="period_2_not_a_snapshot_field"),
            pytest.param("sma_cross", {"timeframe": "1D", "direction": "above", "period": 30}, id="period_30_not_a_snapshot_field"),
            pytest.param(
                "sma_cross",
                {"timeframe": "1D", "direction": "above", "hysteresis_pct": 2.1},
                id="sma_hysteresis_above_range",
            ),
        ],
    )
    def test_per_kind_bounds_are_enforced(self, kind, params):
        with pytest.raises(ValidationError):
            validate_watchlist_payload(_payload([_item(alerts=[_alert(kind, params)])]))

    @pytest.mark.parametrize(
        "kind,params,key,expected",
        [
            ("pct_move_5m", {"threshold_pct": 0.1}, "threshold_pct", 0.1),
            ("pct_move_1m", {"threshold_pct": 0.1}, "threshold_pct", 0.1),
            ("pct_move_day", {"threshold_pct": 50}, "threshold_pct", 50.0),
            ("sma_cross", {"timeframe": "1D", "direction": "above", "period": 20}, "period", 20),
            ("sma_cross", {"timeframe": "1D", "direction": "above", "period": 50}, "period", 50),
            ("sma_cross", {"timeframe": "1D", "direction": "above", "period": 200}, "period", 200),
            # Phase-B flip (V850): intraday admits any period 2..200.
            ("sma_cross", {"timeframe": "5m", "direction": "above", "period": 9}, "period", 9),
            ("sma_cross", {"timeframe": "15m", "direction": "below", "period": 21}, "period", 21),
        ],
    )
    def test_bound_edges_are_accepted(self, kind, params, key, expected):
        model = validate_watchlist_payload(_payload([_item(alerts=[_alert(kind, params)])]))
        assert model.items[0].alerts[0].params[key] == expected

    def test_params_must_be_present(self):
        alert = _alert()
        del alert["params"]
        with pytest.raises(ValidationError):
            validate_watchlist_payload(_payload([_item(alerts=[alert])]))

    @pytest.mark.parametrize("cooldown", [None, 60, 86400])
    def test_cooldown_bounds_edges_are_accepted(self, cooldown):
        model = validate_watchlist_payload(
            _payload([_item(alerts=[_alert(cooldown_sec=cooldown)])])
        )
        assert model.items[0].alerts[0].cooldown_sec == cooldown

    @pytest.mark.parametrize("cooldown", [59, 86401])
    def test_cooldown_outside_bounds_is_rejected(self, cooldown):
        with pytest.raises(ValidationError):
            validate_watchlist_payload(_payload([_item(alerts=[_alert(cooldown_sec=cooldown)])]))

    @pytest.mark.parametrize("severity", ["info", "warning", "high", "critical"])
    def test_severity_enum_is_accepted(self, severity):
        model = validate_watchlist_payload(
            _payload([_item(alerts=[_alert(severity_floor=severity)])])
        )
        assert model.items[0].alerts[0].severity_floor == severity

    def test_unknown_severity_is_rejected(self):
        with pytest.raises(ValidationError):
            validate_watchlist_payload(_payload([_item(alerts=[_alert(severity_floor="urgent")])]))

    def test_effective_cooldown_uses_kind_default_while_null(self):
        alert = AlertRuleV1.model_validate(_alert("pct_move_5m"))
        assert effective_cooldown_sec(alert) == PRICE_MOVE_COOLDOWN_SEC
        assert effective_cooldown_sec(AlertRuleV1.model_validate(_alert(cooldown_sec=120))) == 120

    def test_effective_threshold_pct_follows_catalog_while_null(self):
        null_5m = AlertRuleV1.model_validate(_alert("pct_move_5m", {"threshold_pct": None}))
        assert effective_threshold_pct(null_5m) == PRICE_MOVE_5M_PCT
        null_day = AlertRuleV1.model_validate(_alert("pct_move_day", {}))
        assert effective_threshold_pct(null_day) == PRICE_MOVE_DAY_PCT
        null_1m = AlertRuleV1.model_validate(_alert("pct_move_1m", {"threshold_pct": None}))
        assert effective_threshold_pct(null_1m) == PRICE_MOVE_1M_PCT
        assert effective_cooldown_sec(null_1m) == PRICE_MOVE_1M_COOLDOWN_SEC
        explicit = AlertRuleV1.model_validate(_alert("pct_move_5m", {"threshold_pct": 2.5}))
        assert effective_threshold_pct(explicit) == 2.5
        assert effective_threshold_pct(AlertRuleV1.model_validate(_alert())) is None

    def test_validate_alert_params_entry_point(self):
        parsed = validate_alert_params("pct_move_day", {"threshold_pct": 7.5})
        assert isinstance(parsed, PctMoveParams)
        assert parsed.threshold_pct == 7.5
        with pytest.raises(ValueError, match="unknown alert kind"):
            validate_alert_params("nope", {})


class TestWatchlistItemCapsAndDuplicates:
    def test_100_items_accepted_101_rejected(self):
        model = validate_watchlist_payload({"items": _many_items(100)})
        assert len(model.items) == 100
        with pytest.raises(ValidationError):
            validate_watchlist_payload({"items": _many_items(101)})

    def test_200_total_alerts_accepted_201_rejected(self):
        ok = _many_items(MAX_ALERTS_TOTAL // 10, alerts_per_item=10)
        assert sum(len(item["alerts"]) for item in ok) == MAX_ALERTS_TOTAL
        validate_watchlist_payload({"items": ok})

        over = ok + [_item(symbol="EXTRA", alerts=[_alert()])]
        with pytest.raises(ValidationError):
            validate_watchlist_payload({"items": over})

    def test_10_alerts_per_symbol_accepted_11_rejected(self):
        ten = [_alert(params={"threshold": 1000.0 + j}) for j in range(10)]
        validate_watchlist_payload(_payload([_item(alerts=ten)]))
        eleven = ten + [_alert(params={"threshold": 9999.0})]
        with pytest.raises(ValidationError):
            validate_watchlist_payload(_payload([_item(alerts=eleven)]))

    def test_duplicate_symbol_rejected_after_normalisation(self):
        items = [_item(symbol="RELIANCE"), _item(symbol="reliance ")]
        with pytest.raises(ValidationError, match="duplicate symbol"):
            validate_watchlist_payload(_payload(items))

    def test_duplicate_item_and_alert_ids_rejected(self):
        item = _item()
        with pytest.raises(ValidationError, match="duplicate item id"):
            validate_watchlist_payload({"items": [item, {**item, "symbol": "TCS"}]})

        alert = _alert()
        items = [
            _item(symbol="RELIANCE", alerts=[alert]),
            _item(symbol="TCS", alerts=[{**_alert(), "id": alert["id"]}]),
        ]
        with pytest.raises(ValidationError, match="duplicate alert id"):
            validate_watchlist_payload(_payload(items))

    def test_duplicate_fingerprint_in_one_item_rejected_but_ladder_allowed(self):
        dupes = [_alert(), _alert()]  # same kind + threshold, different ids
        with pytest.raises(ValidationError, match="duplicate alert"):
            validate_watchlist_payload(_payload([_item(alerts=dupes)]))

        ladder = [_alert(), _alert(params={"threshold": 2600.0})]
        validate_watchlist_payload(_payload([_item(alerts=ladder)]))

    @pytest.mark.parametrize(
        "symbol,expected",
        [
            ("reliance", "RELIANCE"),
            ("M&M", "M&M"),
            ("X" * 32, "X" * 32),
            ("BRITANNIA.NS", "BRITANNIA.NS"),
        ],
    )
    def test_symbol_normalisation_and_format_accepted(self, symbol, expected):
        model = validate_watchlist_payload(_payload([_item(symbol=symbol)]))
        assert model.items[0].symbol == expected

    @pytest.mark.parametrize("symbol", ["BAD SYMBOL", "BAD/SYM", "", "X" * 33, "SYM!"])
    def test_bad_symbol_format_rejected(self, symbol):
        with pytest.raises(ValidationError):
            validate_watchlist_payload(_payload([_item(symbol=symbol)]))

    @pytest.mark.parametrize("market,expected", [("india", "india"), ("usa", "usa"), ("INDIA", "india")])
    def test_known_markets_accepted(self, market, expected):
        model = validate_watchlist_payload(_payload([_item(market=market)]))
        assert model.items[0].market == expected

    def test_market_defaults_to_india_and_unknown_market_rejected(self):
        item = _item()
        del item["market"]
        model = validate_watchlist_payload(_payload([item]))
        assert model.items[0].market == "india"
        with pytest.raises(ValidationError):
            validate_watchlist_payload(_payload([_item(market="europe")]))

    @pytest.mark.parametrize("bad_id", ["", " ", "x" * (MAX_ID_LENGTH + 1)])
    def test_item_and_alert_ids_are_bounded(self, bad_id):
        with pytest.raises(ValidationError):
            validate_watchlist_payload(_payload([_item(id=bad_id)]))
        with pytest.raises(ValidationError):
            validate_watchlist_payload(_payload([_item(alerts=[_alert(id=bad_id)])]))


class TestWatchlistReadSchema:
    def test_read_drops_unknown_top_keys_and_keeps_item_dicts(self):
        raw = {"items": [{"id": "i1", "symbol": "TCS", "future": 1}], "futureTop": 1}
        dumped = WatchlistReadV1.model_validate(raw).model_dump()
        assert dumped == {"items": [{"id": "i1", "symbol": "TCS", "future": 1}]}

    def test_read_keeps_legacy_rules_only_when_present(self):
        with_rules = WatchlistReadV1.model_validate(
            {"items": [], "rules": [{"id": "r1", "type": "price_move_spike"}]}
        ).model_dump()
        assert with_rules["rules"] == [{"id": "r1", "type": "price_move_spike"}]
        without = WatchlistReadV1.model_validate({"items": []}).model_dump()
        assert without == {"items": []}


class TestWatchlistNormalise:
    def test_non_dict_and_shapeless_payloads_become_empty(self):
        assert normalise_watchlist_payload(None) == {"items": []}
        assert normalise_watchlist_payload([1, 2]) == {"items": []}
        assert normalise_watchlist_payload({"items": "nope"}) == {"items": []}
        assert normalise_watchlist_payload({}) == {"items": []}

    def test_per_item_and_per_alert_drops_keep_the_rest(self):
        good_alert = _alert()
        payload = {
            "futureTop": 1,
            "items": [
                {
                    **_item(
                        alerts=[
                            {**good_alert, "futureAlertKey": 1},
                            _alert("no_such_kind", {}),
                            _alert("price_above", {"threshold": -1.0}),
                            {**_alert(), "id": good_alert["id"]},  # duplicate id -> dropped
                        ]
                    ),
                    "futureItemKey": 1,
                },
                _item(symbol="BAD SYMBOL!"),
                "not-a-dict",
                _item(symbol="TCS", alerts=[_alert("pct_move_day", {"direction": "down"}, enabled=False)]),
            ],
        }
        out = normalise_watchlist_payload(payload)
        assert [item["symbol"] for item in out["items"]] == ["RELIANCE", "TCS"]
        assert len(out["items"][0]["alerts"]) == 1
        assert out["items"][0]["alerts"][0]["id"] == good_alert["id"]
        assert "futureItemKey" not in out["items"][0]
        assert "futureAlertKey" not in out["items"][0]["alerts"][0]
        # Disabled alerts survive a read normalise (the loader drops them).
        assert out["items"][1]["alerts"][0]["enabled"] is False

    def test_duplicate_items_and_fingerprints_drop_later_copies(self):
        item = _item(alerts=[_alert(), _alert()])  # same fingerprint twice
        payload = {"items": [item, {**item, "symbol": "TCS"}, _item(symbol="RELIANCE")]}
        out = normalise_watchlist_payload(payload)
        assert len(out["items"]) == 1
        assert len(out["items"][0]["alerts"]) == 1

    def test_caps_truncate_deterministically_at_read(self):
        out = normalise_watchlist_payload({"items": _many_items(105)})
        assert len(out["items"]) == 100
        assert out["items"][0]["symbol"] == "SYM0"

        many_alerts = {
            "items": [
                _item(
                    alerts=[_alert(params={"threshold": 1000.0 + j}) for j in range(15)]
                )
            ]
        }
        out = normalise_watchlist_payload(many_alerts)
        assert len(out["items"][0]["alerts"]) == 10

    def test_legacy_rules_group_by_symbol_with_day_sibling(self):
        payload = {
            "rules": [
                {
                    "id": "r1",
                    "type": "price_move_spike",
                    "symbol": "tcs",
                    "threshold_pct": 2.0,
                    "day_threshold_pct": 4.0,
                    "direction": "up",
                },
                {"id": "r2", "type": "price_move_spike", "symbol": "TCS"},
                {"id": "r3", "type": "pattern_breakout", "symbol": "TCS"},
                {"id": "r4", "type": "price_move_spike", "symbol": "BAD SYM!"},
                "junk",
            ]
        }
        out = normalise_watchlist_payload(payload)
        assert len(out["items"]) == 1
        item = out["items"][0]
        assert item["symbol"] == "TCS"
        assert item["market"] == "india"
        kinds = [(a["id"], a["kind"]) for a in item["alerts"]]
        assert kinds == [
            ("r1", "pct_move_5m"),
            ("r1-day", "pct_move_day"),
            ("r2", "pct_move_5m"),
        ]
        assert item["alerts"][0]["params"] == {"threshold_pct": 2.0, "direction": "up"}
        assert item["alerts"][1]["params"]["threshold_pct"] == 4.0

    def test_canonical_items_win_over_legacy_rules(self):
        payload = {
            "items": [_item(symbol="INFY")],
            "rules": [{"id": "r1", "type": "price_move_spike", "symbol": "TCS"}],
        }
        out = normalise_watchlist_payload(payload)
        assert [item["symbol"] for item in out["items"]] == ["INFY"]


class TestValidateAlertParamsConsistency:
    """V759/V850: helper enforces the same SMA rules as AlertRuleV1 (incl. Phase B)."""

    def test_sma_cross_intraday_timeframe_accepted_phase_b(self):
        # Phase-B flip (V850): intraday sma_cross admitted (SMA from completed
        # bars, any period 2..200); only the 1D {20,50,200} condition remains.
        parsed = validate_alert_params("sma_cross", {"timeframe": "5m", "direction": "above"})
        assert parsed.timeframe == "5m"
        assert parsed.period == 20
        assert parsed.direction == "above"

    def test_normalise_retains_stored_intraday_sma_cross(self):
        # Tolerant reads keep a stored intraday blob post-flip (5m/9).
        payload = _payload(
            [
                _item(
                    alerts=[
                        _alert(
                            "sma_cross",
                            {"timeframe": "5m", "direction": "above", "period": 9},
                        )
                    ]
                )
            ]
        )
        out = normalise_watchlist_payload(payload)
        alerts = out["items"][0]["alerts"]
        assert len(alerts) == 1 and alerts[0]["kind"] == "sma_cross"
        assert alerts[0]["params"]["timeframe"] == "5m"
        assert alerts[0]["params"]["period"] == 9

    def test_sma20_daily_cross_alias_applies_defaults(self):
        parsed = validate_alert_params("sma20_daily_cross", {"direction": "above"})
        assert parsed.timeframe == "1D"
        assert parsed.period == 20
        assert parsed.direction == "above"

    def test_sma_cross_1d_below_is_accepted(self):
        parsed = validate_alert_params("sma_cross", {"timeframe": "1D", "direction": "below"})
        assert parsed.timeframe == "1D"
        assert parsed.direction == "below"

    def test_sma20_daily_cross_alias_still_requires_direction(self):
        # Direction has no default in SmaCrossParams/AlertRuleV1: only it is
        # missing after the alias timeframe/period defaults are applied.
        with pytest.raises(ValidationError) as excinfo:
            validate_alert_params("sma20_daily_cross", {})
        assert [err["loc"] for err in excinfo.value.errors()] == [("direction",)]

    def test_sma20_daily_cross_alias_intraday_timeframe_accepted_phase_b(self):
        # Explicit intraday timeframe wins over the alias "1D" setdefault;
        # the alias period default (20) still applies (V850 flip).
        parsed = validate_alert_params(
            "sma20_daily_cross", {"timeframe": "5m", "direction": "above"}
        )
        assert parsed.timeframe == "5m"
        assert parsed.period == 20

    def test_sma20_daily_cross_alias_keeps_explicit_period_without_mutating_input(self):
        params = {"direction": "above", "period": 50}
        parsed = validate_alert_params("sma20_daily_cross", params)
        assert parsed.timeframe == "1D"
        assert parsed.period == 50
        assert params == {"direction": "above", "period": 50}

    def test_sma_cross_period_restricted_to_snapshot_fields(self):
        # Only sma20/50/200 exist on the daily snapshot; other 1D periods were
        # admitted-but-inert, so the timeframe-conditional validator rejects
        # them on 1D (value_error now, not the old literal_error enum).
        for period in (20, 50, 200):
            parsed = validate_alert_params(
                "sma_cross", {"timeframe": "1D", "direction": "above", "period": period}
            )
            assert parsed.period == period
        for period in (2, 9, 30, 199):
            with pytest.raises(
                ValidationError,
                match=r"period must be 20, 50 or 200 on timeframe '1D'",
            ):
                validate_alert_params(
                    "sma_cross", {"timeframe": "1D", "direction": "above", "period": period}
                )

    def test_sma_cross_params_model_accepts_intraday_period_9_on_5m(self):
        # Phase-B-ready model layer: intraday computes SMA from bars, so any
        # period 2..200 is admitted by SmaCrossParams itself.
        parsed = SmaCrossParams.model_validate(
            {"timeframe": "5m", "direction": "above", "period": 9}
        )
        assert parsed.period == 9
        assert parsed.timeframe == "5m"

    def test_sma_cross_params_model_rejects_1d_non_snapshot_periods(self):
        for period in (2, 9, 30):
            with pytest.raises(
                ValidationError,
                match=r"period must be 20, 50 or 200 on timeframe '1D'",
            ):
                SmaCrossParams.model_validate(
                    {"timeframe": "1D", "direction": "above", "period": period}
                )

    def test_validate_alert_params_accepts_intraday_period_9_phase_b(self):
        # V850 flip: helper and model now agree — 9/5m is admitted.
        parsed = validate_alert_params(
            "sma_cross", {"timeframe": "5m", "direction": "above", "period": 9}
        )
        assert parsed.period == 9
        assert parsed.timeframe == "5m"

    def test_sma20_daily_cross_alias_period_30_rejected_via_folded_1d(self):
        # _fold_aliases setdefaults timeframe="1D" before params validation,
        # so the explicit period=30 hits the 1D condition and rejects.
        alert = {
            "id": _aid(),
            "kind": "sma20_daily_cross",
            "direction": "above",
            "period": 30,
        }
        with pytest.raises(
            ValidationError,
            match=r"period must be 20, 50 or 200 on timeframe '1D'",
        ):
            validate_watchlist_payload(_payload([_item(alerts=[alert])]))
        with pytest.raises(
            ValidationError,
            match=r"period must be 20, 50 or 200 on timeframe '1D'",
        ):
            validate_alert_params(
                "sma20_daily_cross", {"direction": "above", "period": 30}
            )


class TestIndexAlertKinds:
    """Index alerts: legacy level shape stays byte-identical; move kind adds fields."""

    def _level(self, **extra):
        item = {
            "id": "lvl-1",
            "index": "NIFTY",
            "level": 25790.0,
            "direction": "any",
            "enabled": True,
            "cooldown_sec": None,
        }
        item.update(extra)
        return item

    def _move(self, **extra):
        item = {
            "id": "mv-1",
            "index": "NIFTY",
            "kind": "constituent_move",
            "direction": "any",
            "enabled": True,
            "cooldown_sec": None,
        }
        item.update(extra)
        return item

    def test_level_default_dump_is_legacy_byte_shape(self):
        item = IndexAlertItemV1.model_validate(self._level())
        assert item.kind == "level"
        assert item.model_dump() == {
            "id": "lvl-1",
            "index": "NIFTY",
            "level": 25790.0,
            "direction": "any",
            "enabled": True,
            "cooldown_sec": None,
        }
        payload = IndexAlertsPayloadV1.model_validate({"items": [self._level()]})
        assert payload.model_dump() == {
            "items": [
                {
                    "id": "lvl-1",
                    "index": "NIFTY",
                    "level": 25790.0,
                    "direction": "any",
                    "enabled": True,
                    "cooldown_sec": None,
                }
            ]
        }

    def test_constituent_defaults_and_dump(self):
        item = IndexAlertItemV1.model_validate(self._move())
        assert item.kind == "constituent_move"
        assert item.threshold_pct == INDEX_ALERT_DEFAULT_THRESHOLD_PCT == 0.02
        assert item.window_min == INDEX_ALERT_WINDOW_MIN == 5
        assert item.level is None
        dumped = item.model_dump()
        assert "level" not in dumped
        assert dumped["kind"] == "constituent_move"
        assert dumped["threshold_pct"] == INDEX_ALERT_DEFAULT_THRESHOLD_PCT
        assert dumped["window_min"] == INDEX_ALERT_WINDOW_MIN

    def test_constituent_direction_aliases(self):
        for raw, expected in (
            ("above", "up"),
            ("below", "down"),
            ("up", "up"),
            ("down", "down"),
            ("both", "any"),
            ("crosses", "any"),
        ):
            item = IndexAlertItemV1.model_validate(self._move(direction=raw))
            assert item.direction == expected

    def test_threshold_bounds(self):
        for bad in (0, -1, 50.1, float("inf"), float("nan"), True):
            with pytest.raises(ValidationError, match="invalid_threshold"):
                IndexAlertItemV1.model_validate(self._move(threshold_pct=bad))
        assert (
            IndexAlertItemV1.model_validate(
                self._move(threshold_pct=INDEX_ALERT_MAX_THRESHOLD_PCT)
            ).threshold_pct
            == INDEX_ALERT_MAX_THRESHOLD_PCT
        )

    def test_window_only_5_supported(self):
        for bad in (0, 1, 15, -5, True):
            with pytest.raises(ValidationError, match="unsupported_window"):
                IndexAlertItemV1.model_validate(self._move(window_min=bad))
        assert (
            IndexAlertItemV1.model_validate(self._move(window_min=5)).window_min == 5
        )

    def test_unknown_kind_rejected(self):
        with pytest.raises(ValidationError, match="invalid_kind"):
            IndexAlertItemV1.model_validate({**self._move(), "kind": "bogus"})

    def test_level_still_requires_level_and_rejects_move_fields(self):
        with pytest.raises(ValidationError, match="invalid_level"):
            IndexAlertItemV1.model_validate({"id": "x", "index": "NIFTY"})
        with pytest.raises(ValidationError, match="invalid_alert_params"):
            IndexAlertItemV1.model_validate(self._level(threshold_pct=1.0))
        with pytest.raises(ValidationError, match="invalid_alert_params"):
            IndexAlertItemV1.model_validate(self._level(window_min=5))

    def test_level_zero_is_rejected_not_treated_as_positive(self):
        """level=0 is invalid on its own, not merely because it is missing."""
        for bad in (0, -5.0):
            with pytest.raises(ValidationError, match="invalid_level"):
                IndexAlertItemV1.model_validate(self._level(level=bad))

    def test_effective_cooldown_clamps_out_of_range_and_keeps_valid(self):
        assert effective_index_alert_cooldown_sec({"cooldown_sec": 999999}) == 900
        assert effective_index_alert_cooldown_sec({"cooldown_sec": 60}) == 60
        assert effective_index_alert_cooldown_sec({"cooldown_sec": 86400}) == 86400
        assert effective_index_alert_cooldown_sec({"cooldown_sec": None}) == 900

    def test_normalise_drops_duplicate_id_keeping_first(self):
        payload = normalise_index_alerts_payload(
            {
                "items": [
                    self._level(id="dup", level=25000.0),
                    self._level(id="dup", level=26000.0),
                ]
            }
        )
        assert [item["id"] for item in payload["items"]] == ["dup"]
        assert payload["items"][0]["level"] == 25000.0

    def test_payload_uniqueness_by_kind(self):
        # Same index/direction but a different move threshold is not a dup.
        IndexAlertsPayloadV1.model_validate(
            {"items": [self._move(), self._move(id="mv-2", threshold_pct=1.0)]}
        )
        with pytest.raises(ValidationError, match="duplicate_alert"):
            IndexAlertsPayloadV1.model_validate(
                {"items": [self._move(), self._move(id="mv-2")]}
            )
        # A level rule and a move rule on the same index coexist.
        IndexAlertsPayloadV1.model_validate(
            {"items": [self._level(), self._move()]}
        )

    def test_tolerant_read_drops_bad_move_keeps_level(self):
        payload = normalise_index_alerts_payload(
            {
                "items": [
                    self._level(),
                    {**self._move(id="bad"), "window_min": 15},
                    self._move(id="good", threshold_pct=1.25),
                ]
            }
        )
        assert [item["id"] for item in payload["items"]] == ["lvl-1", "good"]
        assert "kind" not in payload["items"][0]
        assert payload["items"][1]["threshold_pct"] == 1.25
