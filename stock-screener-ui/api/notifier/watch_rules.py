"""Watchlist alert-rule registry: kinds, bounds, schemas, normaliser.

Single source for the ``notifier.watchlist`` scope shape (BACKEND §1,
§3.2-3.3): kind names, per-kind ``params`` validation, kind defaults
(cooldown / pct thresholds), caps, fingerprints, and the tolerant
normaliser both the dedicated router (W2) and the tick loader consume.
Neither restates ranges (the catalog-drift rule) — pct defaults import
the detector constants, never literals.

Canonical stored shape (BACKEND §1.2), ``extra="forbid"`` on write::

    {"items": [{"id": str, "symbol": str, "market": "india"|"usa",
                 "alerts": [{"id": str, "kind": str, "enabled": bool,
                             "cooldown_sec": int|null,
                             "severity_floor": str|null, "telegram": bool,
                             "params": {...kind-shaped...}}]}]}

Write-side aliases (folded into the canonical shape before validation,
so both client spellings land in one stored form):

* flat alert keys ``threshold`` / ``threshold_pct`` / ``hysteresis_pct`` /
  ``direction`` / ``timeframe`` / ``period`` / ``operator`` move into
  ``params`` (a conflicting duplicate in both places is an error);
* ``severity`` is the alias of ``severity_floor``;
* kind ``sma20_daily_cross`` is ``sma_cross`` with ``timeframe="1D"`` /
  ``period=20`` defaults. ``sma_cross`` admits the 1D timeframe (period
  must be 20/50/200 — the daily-snapshot fields) and, since Phase B
  (V850), intraday timeframes with any period 2..200 (SMA computed from
  completed candles).

``market`` admits ``india``/``usa`` at this storage layer and the
dedicated PUT universe-checks both (router); the engine/loader tick
india only in v1 — ``usa`` items are inert until a US limb lands.
Symbol *universe membership* is likewise a dedicated-PUT check — this
module validates the symbol format only.
"""

from __future__ import annotations

import json
import logging
import math
import re
from dataclasses import dataclass
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, ValidationError, ValidationInfo, field_validator, model_serializer, model_validator

from .detectors import (
    CONSTITUENT_MOVE_DEFAULT_THRESHOLD_PCT,
    CONSTITUENT_MOVE_MAX_THRESHOLD_PCT,
    CONSTITUENT_MOVE_SUPPORTED_WINDOWS,
    CONSTITUENT_MOVE_WINDOW_MIN,
    PRICE_MOVE_1M_COOLDOWN_SEC,
    PRICE_MOVE_1M_PCT,
    PRICE_MOVE_5M_PCT,
    PRICE_MOVE_COOLDOWN_SEC,
    PRICE_MOVE_DAY_PCT,
)

logger = logging.getLogger(__name__)

__all__ = [
    "MAX_WATCH_ITEMS",
    "MAX_ALERTS_PER_ITEM",
    "MAX_ALERTS_TOTAL",
    "WATCHLIST_MAX_BYTES",
    "COOLDOWN_SEC_MIN",
    "COOLDOWN_SEC_MAX",
    "MAX_ID_LENGTH",
    "SYMBOL_RE",
    "WATCH_MARKETS",
    "SEVERITIES",
    "WatchSeverity",
    "WatchMarket",
    "PriceCrossParams",
    "PctMoveParams",
    "SmaCrossParams",
    "KindSpec",
    "KIND_REGISTRY",
    "ALL_KINDS",
    "PHASE_A_KINDS",
    "KIND_ALIASES",
    "AlertRuleV1",
    "WatchlistItemV1",
    "WatchlistPayloadV1",
    "WatchlistReadV1",
    "NotifierWatchlistV1",
    "NotifierWatchItemV1",
    "NotifierAlertRuleV1",
    "NotifierWatchlistReadV1",
    "canonical_kind",
    "is_known_kind",
    "validate_alert_params",
    "validate_watchlist_payload",
    "alert_fingerprint",
    "effective_cooldown_sec",
    "effective_threshold_pct",
    "watchlist_payload_bytes",
    "default_notifier_watchlist_payload",
    "normalise_watchlist_payload",
    "MAX_INDEX_ALERTS",
    "INDEX_ALERTS_MAX_BYTES",
    "INDEX_ALERTS_SCOPE",
    "INDEX_ALERT_DEFAULT_COOLDOWN_SEC",
    "INDEX_ALERT_KINDS",
    "INDEX_ALERT_DEFAULT_THRESHOLD_PCT",
    "INDEX_ALERT_MAX_THRESHOLD_PCT",
    "INDEX_ALERT_WINDOW_MIN",
    "INDEX_ALERT_SUPPORTED_WINDOWS",
    "ALLOWED_INDEXES",
    "ALLOWED_INDEX_SET",
    "IndexAlertItemV1",
    "IndexAlertsPayloadV1",
    "IndexAlertsReadV1",
    "NotifierIndexAlertsV1",
    "NotifierIndexAlertItemV1",
    "NotifierIndexAlertsReadV1",
    "index_alert_identity",
    "normalise_index_name",
    "canonical_index_name",
    "validate_index_alerts_payload",
    "effective_index_alert_cooldown_sec",
    "index_alerts_payload_bytes",
    "default_notifier_index_alerts_payload",
    "normalise_index_alerts_payload",
]

# Caps (BACKEND §1.4). The byte ceiling and the count caps are set
# together: worst legal blob is just under 64 KB.
MAX_WATCH_ITEMS = 100
MAX_ALERTS_PER_ITEM = 10
MAX_ALERTS_TOTAL = 200
WATCHLIST_MAX_BYTES = 64 * 1024
COOLDOWN_SEC_MIN = 60
COOLDOWN_SEC_MAX = 86_400
MAX_ID_LENGTH = 36

SYMBOL_RE = re.compile(r"^[A-Z0-9&._-]{1,32}$")

#: Storage-layer markets (brief-locked); engine ticks india only in v1.
#: Named WATCH_MARKETS, not the api.tv transport dict of the same bare
#: name: that one maps public keys to scanner URL segments (usa ->
#: america, plus global/futures), while these are the stored watchlist
#: markets only -- a different concept that must not widen with it.
WATCH_MARKETS = ("india", "usa")
WatchMarket = Literal["india", "usa"]

SEVERITIES = ("info", "warning", "high", "critical")
WatchSeverity = Literal["info", "warning", "high", "critical"]


# --------------------------------------------------------------------------- #
# Per-kind params (BACKEND §1.2). ``null`` pct thresholds follow the catalog
# defaults in detectors.py; explicit values are frozen user overrides.
# --------------------------------------------------------------------------- #


class PriceCrossParams(BaseModel):
    """``price_above`` / ``price_below`` / ``price_crosses``."""

    model_config = ConfigDict(extra="forbid")

    threshold: float = Field(gt=0)
    hysteresis_pct: float = Field(default=0.0, ge=0, le=50)

    @field_validator("threshold", "hysteresis_pct", mode="before")
    @classmethod
    def _numeric_not_bool(cls, value: Any, info: ValidationInfo) -> Any:
        if isinstance(value, bool):
            raise ValueError(f"{info.field_name} must be a finite number")
        return value

    @model_validator(mode="after")
    def _finite(self) -> "PriceCrossParams":
        if not (math.isfinite(self.threshold) and math.isfinite(self.hysteresis_pct)):
            raise ValueError("threshold and hysteresis_pct must be finite")
        return self


class PctMoveParams(BaseModel):
    """``pct_move_1m`` / ``pct_move_5m`` / ``pct_move_day`` (threaded ``detect_price_move`` legs)."""

    model_config = ConfigDict(extra="forbid")

    threshold_pct: Optional[float] = Field(default=None, ge=0.1, le=50)
    direction: Literal["any", "up", "down"] = "any"

    @field_validator("threshold_pct", mode="before")
    @classmethod
    def _numeric_not_bool(cls, value: Any, info: ValidationInfo) -> Any:
        if isinstance(value, bool):
            raise ValueError(f"{info.field_name} must be a finite number")
        return value

    @model_validator(mode="after")
    def _finite(self) -> "PctMoveParams":
        if self.threshold_pct is not None and not math.isfinite(self.threshold_pct):
            raise ValueError("threshold_pct must be finite")
        return self


class SmaCrossParams(BaseModel):
    """``sma_cross`` engines (1D daily-snapshot and intraday completed-candle).

    ``period`` is any integer 2..200, except on ``timeframe="1D"`` where
    it must be one of the daily-snapshot SMA fields (20/50/200): any
    other 1D period would be saved-but-inert because the snapshot
    supplies no such field. Intraday timeframes compute the SMA from
    completed bars (Phase B, V850), so any period 2..200 is meaningful
    there.
    """

    model_config = ConfigDict(extra="forbid")

    period: int = Field(default=20, ge=2, le=200)
    timeframe: Literal["1m", "5m", "15m", "1D"]
    direction: Literal["above", "below"]
    hysteresis_pct: float = Field(default=0.1, ge=0, le=2)

    @field_validator("period", "hysteresis_pct", mode="before")
    @classmethod
    def _numeric_not_bool(cls, value: Any, info: ValidationInfo) -> Any:
        if isinstance(value, bool):
            raise ValueError(f"{info.field_name} must be a finite number")
        return value

    @model_validator(mode="after")
    def _finite(self) -> "SmaCrossParams":
        if not math.isfinite(self.hysteresis_pct):
            raise ValueError("hysteresis_pct must be finite")
        if self.timeframe == "1D" and self.period not in (20, 50, 200):
            raise ValueError(
                "sma_cross period must be 20, 50 or 200 on timeframe '1D' "
                f"(daily-snapshot fields sma20/sma50/sma200); got period={self.period} "
                "on timeframe '1D' — other periods are admitted only on "
                "intraday timeframes (Phase B)"
            )
        return self


# --------------------------------------------------------------------------- #
# Kind registry
# --------------------------------------------------------------------------- #


@dataclass(frozen=True)
class KindSpec:
    kind: str
    params_model: type[BaseModel]
    default_cooldown_sec: int
    event_type: str
    #: Catalog pct default this kind follows while ``threshold_pct`` is null.
    default_threshold_pct: Optional[float] = None


KIND_REGISTRY: dict[str, KindSpec] = {
    "price_above": KindSpec("price_above", PriceCrossParams, 900, "watch_price_cross"),
    "price_below": KindSpec("price_below", PriceCrossParams, 900, "watch_price_cross"),
    "price_crosses": KindSpec("price_crosses", PriceCrossParams, 900, "watch_price_cross"),
    "pct_move_1m": KindSpec(
        "pct_move_1m", PctMoveParams, PRICE_MOVE_1M_COOLDOWN_SEC, "price_move_spike",
        default_threshold_pct=PRICE_MOVE_1M_PCT,
    ),
    "pct_move_5m": KindSpec(
        "pct_move_5m", PctMoveParams, PRICE_MOVE_COOLDOWN_SEC, "price_move_spike",
        default_threshold_pct=PRICE_MOVE_5M_PCT,
    ),
    "pct_move_day": KindSpec(
        "pct_move_day", PctMoveParams, PRICE_MOVE_COOLDOWN_SEC, "price_move_spike",
        default_threshold_pct=PRICE_MOVE_DAY_PCT,
    ),
    "sma_cross": KindSpec("sma_cross", SmaCrossParams, 900, "watch_sma_cross"),
}

ALL_KINDS: tuple[str, ...] = tuple(KIND_REGISTRY)
#: Kinds a Phase A write may store. ``sma_cross`` is admitted on 1D
#: (periods 20/50/200 — the snapshot fields; the ``sma20_daily_cross``
#: alias defaults period=20) and, since Phase B (V850), on intraday
#: timeframes with any period 2..200.
PHASE_A_KINDS: tuple[str, ...] = ALL_KINDS

KIND_ALIASES: dict[str, str] = {"sma20_daily_cross": "sma_cross"}

_FLAT_PARAM_KEYS = ("threshold", "threshold_pct", "hysteresis_pct", "direction", "timeframe", "period")
_OPERATOR_UP = {"above", "up", ">", ">=", "gt", "gte"}
_OPERATOR_DOWN = {"below", "down", "<", "<=", "lt", "lte"}
_OPERATOR_ANY = {"any", "crosses", "either", "*"}


def canonical_kind(kind: Any) -> Optional[str]:
    """Registry kind for a client spelling (alias-aware), else ``None``."""
    if not isinstance(kind, str):
        return None
    candidate = KIND_ALIASES.get(kind.strip(), kind.strip())
    return candidate if candidate in KIND_REGISTRY else None


def is_known_kind(kind: Any) -> bool:
    return canonical_kind(kind) is not None


def _operator_direction(kind: Optional[str], operator: Any, params: dict[str, Any]) -> None:
    """Fold a flat ``operator`` into ``params["direction"]`` / kind checks."""
    text = str(operator).strip().lower()
    if text in _OPERATOR_UP:
        derived: Optional[str] = "up"
    elif text in _OPERATOR_DOWN:
        derived = "down"
    elif text in _OPERATOR_ANY:
        derived = "any"
    else:
        raise ValueError(f"unknown operator {operator!r}")

    if kind == "price_above" and derived != "up":
        raise ValueError("operator for price_above must mean above/up")
    if kind == "price_below" and derived != "down":
        raise ValueError("operator for price_below must mean below/down")
    if kind == "price_crosses" and derived != "any":
        raise ValueError("operator for price_crosses must mean crosses/any")
    if kind in ("pct_move_1m", "pct_move_5m", "pct_move_day"):
        if derived == "any" and text == "crosses":
            raise ValueError("operator 'crosses' is not valid for pct kinds; use any/up/down")
        want = derived
    elif kind == "sma_cross":
        if derived == "any":
            raise ValueError("operator for sma_cross must mean above or below")
        want = "above" if derived == "up" else "below"
    else:  # unknown kind: the kind validator reports it; still reject junk operators above
        return

    existing = params.get("direction")
    if existing is not None and existing != want:
        raise ValueError(f"operator {operator!r} conflicts with direction {existing!r}")
    params["direction"] = want


def _strip_id(value: Any) -> Any:
    return value.strip() if isinstance(value, str) else value


# --------------------------------------------------------------------------- #
# Alert / item / payload schemas (strict write)
# --------------------------------------------------------------------------- #


class AlertRuleV1(BaseModel):
    """One alert rule on a watched symbol (BACKEND §1.2 common fields)."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=MAX_ID_LENGTH)
    kind: str
    enabled: bool = True
    #: Null = kind default (see :func:`effective_cooldown_sec`).
    cooldown_sec: Optional[int] = Field(default=None, ge=COOLDOWN_SEC_MIN, le=COOLDOWN_SEC_MAX)
    severity_floor: Optional[WatchSeverity] = None
    telegram: bool = False
    params: dict[str, Any]

    @field_validator("id", mode="before")
    @classmethod
    def _id_strip(cls, value: Any) -> Any:
        return _strip_id(value)

    @field_validator("kind", mode="before")
    @classmethod
    def _kind_strip(cls, value: Any) -> Any:
        return value.strip() if isinstance(value, str) else value

    @field_validator("kind")
    @classmethod
    def _kind_known(cls, value: str) -> str:
        if value not in KIND_REGISTRY:
            raise ValueError(f"unknown alert kind {value!r}")
        return value

    @model_validator(mode="before")
    @classmethod
    def _fold_aliases(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        data = dict(data)

        raw_kind = data.get("kind")
        alias_base: Optional[str] = None
        kind: Optional[str] = None
        if isinstance(raw_kind, str):
            stripped = raw_kind.strip()
            if stripped in KIND_ALIASES:
                alias_base = stripped
                kind = KIND_ALIASES[stripped]
            else:
                kind = stripped
            data["kind"] = kind

        if "severity" in data:
            severity = data.pop("severity")
            if "severity_floor" in data and data["severity_floor"] != severity:
                raise ValueError("severity conflicts with severity_floor")
            data["severity_floor"] = severity

        flat = {key: data.pop(key) for key in _FLAT_PARAM_KEYS if key in data}
        operator = data.pop("operator", None)

        if "params" not in data and not flat and operator is None:
            return data  # required-field validation reports the missing params

        params = data.get("params")
        if params is None:
            params = {}
        if not isinstance(params, dict):
            return data  # let the dict field type report it
        params = dict(params)
        for key, value in flat.items():
            if key in params and params[key] != value:
                raise ValueError(f"{key} conflicts between alert and params")
            params[key] = value
        if operator is not None:
            _operator_direction(kind, operator, params)
        if alias_base == "sma20_daily_cross":
            params.setdefault("timeframe", "1D")
            params.setdefault("period", 20)
        data["params"] = params
        return data

    @field_validator("params", mode="after")
    @classmethod
    def _params_for_kind(cls, value: dict[str, Any], info: ValidationInfo) -> dict[str, Any]:
        kind = info.data.get("kind")
        spec = KIND_REGISTRY.get(kind) if isinstance(kind, str) else None
        if spec is None:
            return value  # the kind validator already reported the real problem
        try:
            validated = spec.params_model.model_validate(value)
        except ValidationError as exc:
            detail = "; ".join(
                f"{'.'.join(str(part) for part in err.get('loc', ()))}: {err.get('msg')}"
                for err in exc.errors()
            )
            raise ValueError(f"invalid params for kind {kind}: {detail}") from exc
        return validated.model_dump()

    @property
    def severity(self) -> Optional[str]:
        """Alias of ``severity_floor`` (the brief's flat field name)."""
        return self.severity_floor


class WatchlistItemV1(BaseModel):
    """One watched symbol plus its attached alert rules."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=MAX_ID_LENGTH)
    symbol: str
    market: WatchMarket = "india"
    alerts: list[AlertRuleV1] = Field(default_factory=list, max_length=MAX_ALERTS_PER_ITEM)

    @field_validator("id", mode="before")
    @classmethod
    def _id_strip(cls, value: Any) -> Any:
        return _strip_id(value)

    @field_validator("symbol", mode="before")
    @classmethod
    def _symbol_normalise(cls, value: Any) -> Any:
        return value.strip().upper() if isinstance(value, str) else value

    @field_validator("symbol")
    @classmethod
    def _symbol_format(cls, value: str) -> str:
        if not SYMBOL_RE.fullmatch(value):
            raise ValueError(f"invalid symbol {value!r}")
        return value

    @field_validator("market", mode="before")
    @classmethod
    def _market_normalise(cls, value: Any) -> Any:
        return value.strip().lower() if isinstance(value, str) else value


class WatchlistPayloadV1(BaseModel):
    """The ``notifier.watchlist`` scope payload (strict write, BACKEND §3.3)."""

    model_config = ConfigDict(extra="forbid")

    items: list[WatchlistItemV1] = Field(default_factory=list, max_length=MAX_WATCH_ITEMS)

    @model_validator(mode="after")
    def _caps_and_uniqueness(self) -> "WatchlistPayloadV1":
        item_ids: set[str] = set()
        symbols: set[str] = set()
        alert_ids: set[str] = set()
        total_alerts = 0
        for item in self.items:
            if item.id in item_ids:
                raise ValueError(f"duplicate item id {item.id!r}")
            item_ids.add(item.id)
            if item.symbol in symbols:
                raise ValueError(f"duplicate symbol {item.symbol!r}")
            symbols.add(item.symbol)

            fingerprints: set[tuple[Any, ...]] = set()
            for alert in item.alerts:
                total_alerts += 1
                if alert.id in alert_ids:
                    raise ValueError(f"duplicate alert id {alert.id!r}")
                alert_ids.add(alert.id)
                fingerprint = alert_fingerprint(alert)
                if fingerprint in fingerprints:
                    raise ValueError(f"duplicate alert {alert.id!r} in item {item.id!r}")
                fingerprints.add(fingerprint)
        if total_alerts > MAX_ALERTS_TOTAL:
            raise ValueError(f"too many alerts: {total_alerts} > {MAX_ALERTS_TOTAL}")
        return self


class WatchlistReadV1(WatchlistPayloadV1):
    """Tolerant generic-surface read view (BACKEND §3.3).

    ``items`` stays loosely typed so one bad alert in a stored blob can
    never wipe the whole list on this surface (the generic
    ``_normalize_for_read`` rejects the whole payload on any model
    error). Per-item strictness lives in
    :func:`normalise_watchlist_payload`, used by the dedicated GET and
    the tick loader. Legacy V544 ``rules`` are tolerated so neither
    surface 5xxs on the other's blob; an empty ``rules`` is omitted
    from the dump so canonical reads stay ``{"items": [...]}``.
    """

    model_config = ConfigDict(extra="ignore")

    items: list[dict[str, Any]] = Field(default_factory=list, max_length=1000)  # type: ignore[assignment]
    rules: list[dict[str, Any]] = Field(default_factory=list, max_length=1000)

    @model_validator(mode="after")
    def _caps_and_uniqueness(self) -> "WatchlistReadV1":
        return self

    def model_dump(self, **kwargs: Any) -> dict[str, Any]:
        data = super().model_dump(**kwargs)
        if not self.rules:
            data.pop("rules", None)
        return data


# BACKEND §3.3 names, re-exported so either import spelling resolves to
# the same classes (user_configs registers these).
NotifierWatchlistV1 = WatchlistPayloadV1
NotifierWatchItemV1 = WatchlistItemV1
NotifierAlertRuleV1 = AlertRuleV1
NotifierWatchlistReadV1 = WatchlistReadV1


# --------------------------------------------------------------------------- #
# Pure validation helpers (router / loader entry points)
# --------------------------------------------------------------------------- #


def validate_alert_params(kind: str, params: Optional[Any]) -> BaseModel:
    """Validate one kind's params; returns the typed params model.

    Raises ``ValueError`` for an unknown kind and ``ValidationError``
    for out-of-bounds params. Alias kind spellings resolve first and
    enforce the same rules as ``AlertRuleV1`` instantiation: the
    ``sma20_daily_cross`` alias defaults ``timeframe="1D"`` /
    ``period=20`` when absent (``direction`` stays required, as in
    ``SmaCrossParams``). ``sma_cross`` admits 1D (period 20/50/200) and
    intraday timeframes (any period 2..200) since Phase B (V850).
    """
    canonical = canonical_kind(kind)
    if canonical is None:
        raise ValueError(f"unknown alert kind {kind!r}")
    params_dict = dict(params or {})
    # Mirror AlertRuleV1._fold_aliases: alias defaults via setdefault on a
    # copy, so explicit values win and the caller's dict is not mutated.
    if isinstance(kind, str) and kind.strip() == "sma20_daily_cross":
        params_dict.setdefault("timeframe", "1D")
        params_dict.setdefault("period", 20)
    return KIND_REGISTRY[canonical].params_model.model_validate(params_dict)


def validate_watchlist_payload(payload: Any) -> WatchlistPayloadV1:
    """Strict-write validation entry point for the dedicated router."""
    return WatchlistPayloadV1.model_validate(payload)


def alert_fingerprint(alert: AlertRuleV1) -> tuple[Any, ...]:
    """Same-item duplicate detector: kind + canonical params (BACKEND §3.2)."""
    return (alert.kind, tuple(sorted(alert.params.items())))


def effective_cooldown_sec(alert: AlertRuleV1) -> int:
    """The alert's cooldown, or its kind default while ``null``."""
    if alert.cooldown_sec is not None:
        return alert.cooldown_sec
    return KIND_REGISTRY[alert.kind].default_cooldown_sec


def effective_threshold_pct(alert: AlertRuleV1) -> Optional[float]:
    """Pct kinds: explicit override, else the catalog default it follows."""
    spec = KIND_REGISTRY[alert.kind]
    if spec.default_threshold_pct is None:
        return None
    override = alert.params.get("threshold_pct")
    return float(override) if override is not None else spec.default_threshold_pct


def watchlist_payload_bytes(payload: Any) -> int:
    """Compact-JSON size, mirroring ``user_configs._compact_bytes``."""
    return len(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))


def default_notifier_watchlist_payload() -> dict[str, Any]:
    """Empty watchlist (BACKEND §3.3)."""
    return {"items": []}


# --------------------------------------------------------------------------- #
# Tolerant normaliser (dedicated GET + tick loader + legacy shim, §1.5/§2.1)
# --------------------------------------------------------------------------- #


class _AlertRuleTolerantV1(AlertRuleV1):
    """Read-side alert: unknown keys dropped, everything else still strict."""

    model_config = ConfigDict(extra="ignore")


class _WatchlistItemTolerantV1(WatchlistItemV1):
    model_config = ConfigDict(extra="ignore")

    alerts: list[_AlertRuleTolerantV1] = Field(default_factory=list, max_length=MAX_ALERTS_PER_ITEM)  # type: ignore[assignment]


def _legacy_items(rules: list[Any]) -> list[dict[str, Any]]:
    """Group legacy V544 ``rules[]`` by symbol into canonical items (§1.5)."""
    groups: dict[str, list[dict[str, Any]]] = {}
    order: list[str] = []
    dropped = 0
    for rule in rules:
        if not isinstance(rule, dict):
            dropped += 1
            continue
        if rule.get("type") != "price_move_spike" and rule.get("kind") != "price_move_spike":
            dropped += 1
            continue
        symbol = str(rule.get("symbol") or "").strip().upper()
        if not SYMBOL_RE.fullmatch(symbol):
            dropped += 1
            continue
        if symbol not in groups:
            groups[symbol] = []
            order.append(symbol)
        groups[symbol].append(rule)
    if dropped:
        logger.warning("watchlist legacy normaliser dropped %s unsupported rule(s)", dropped)

    def _numeric(rule: dict[str, Any], *keys: str) -> Optional[float]:
        for key in keys:
            value = rule.get(key)
            if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
                return float(value)
        return None

    items: list[dict[str, Any]] = []
    used_item_ids: set[str] = set()
    for symbol in order:
        symbol_rules = groups[symbol]
        first_id = str(symbol_rules[0].get("id") or "legacy").strip() or "legacy"
        item_id = (first_id + "-item")[:MAX_ID_LENGTH]
        suffix_n = 2
        while item_id in used_item_ids:
            suffix = f"-i{suffix_n}"
            item_id = (first_id + "-item")[: MAX_ID_LENGTH - len(suffix)] + suffix
            suffix_n += 1
        used_item_ids.add(item_id)

        alerts: list[dict[str, Any]] = []
        for rule in symbol_rules:
            rule_id = str(rule.get("id") or "").strip()
            if not rule_id:
                continue
            direction = rule.get("direction")
            if direction not in ("any", "up", "down"):
                direction = "any"
            params: dict[str, Any] = {"direction": direction}
            threshold_pct = _numeric(rule, "threshold_pct", "change_5m_pct")
            if threshold_pct is not None:
                params["threshold_pct"] = threshold_pct
            alerts.append({"id": rule_id[:MAX_ID_LENGTH], "kind": "pct_move_5m", "params": dict(params)})
            day_threshold = _numeric(rule, "day_threshold_pct", "day_change_pct")
            if day_threshold is not None:
                alerts.append(
                    {
                        "id": (rule_id + "-day")[:MAX_ID_LENGTH],
                        "kind": "pct_move_day",
                        "params": {**params, "threshold_pct": day_threshold},
                    }
                )
        items.append({"id": item_id, "symbol": symbol, "market": "india", "alerts": alerts})
    return items


def normalise_watchlist_payload(payload: Any) -> dict[str, Any]:
    """Tolerant read: canonical ``{"items": [...]}`` or ``{"items": []}``.

    Per item/alert, anything failing validation is dropped (the rest
    survives); unknown keys are dropped; caps re-apply deterministically
    (first wins — items in order, then alerts in order). A legacy
    ``rules[]`` blob is converted first (§1.5); canonical ``items``
    wins when both are present. Disabled alerts are kept — dropping
    them is the tick loader's job, not the read normaliser's.
    """
    if not isinstance(payload, dict):
        return {"items": []}

    items_raw = payload.get("items")
    if not isinstance(items_raw, list):
        rules_raw = payload.get("rules")
        if isinstance(rules_raw, list):
            items_raw = _legacy_items(rules_raw)
        else:
            return {"items": []}

    out_items: list[dict[str, Any]] = []
    seen_item_ids: set[str] = set()
    seen_symbols: set[str] = set()
    seen_alert_ids: set[str] = set()
    total_alerts = 0

    for raw in items_raw:
        if len(out_items) >= MAX_WATCH_ITEMS:
            break
        if not isinstance(raw, dict):
            continue
        header_raw: dict[str, Any] = {
            "id": raw.get("id"),
            "symbol": raw.get("symbol"),
            "alerts": [],
        }
        if "market" in raw:
            header_raw["market"] = raw["market"]
        try:
            header = _WatchlistItemTolerantV1.model_validate(header_raw)
        except ValidationError:
            continue
        if header.id in seen_item_ids or header.symbol in seen_symbols:
            continue
        seen_item_ids.add(header.id)
        seen_symbols.add(header.symbol)

        alerts_raw = raw.get("alerts")
        alerts_out: list[dict[str, Any]] = []
        fingerprints: set[tuple[Any, ...]] = set()
        if isinstance(alerts_raw, list):
            for alert_raw in alerts_raw:
                if len(alerts_out) >= MAX_ALERTS_PER_ITEM or total_alerts >= MAX_ALERTS_TOTAL:
                    break
                if not isinstance(alert_raw, dict):
                    continue
                try:
                    alert = _AlertRuleTolerantV1.model_validate(alert_raw)
                except ValidationError:
                    continue
                if alert.id in seen_alert_ids:
                    continue
                fingerprint = alert_fingerprint(alert)
                if fingerprint in fingerprints:
                    continue
                fingerprints.add(fingerprint)
                seen_alert_ids.add(alert.id)
                total_alerts += 1
                alerts_out.append(alert.model_dump())

        out_items.append(
            {"id": header.id, "symbol": header.symbol, "market": header.market, "alerts": alerts_out}
        )

    return {"items": out_items}


# --------------------------------------------------------------------------- #
# Index alerts (V854 level; constituent_move added on the same scope)
# --------------------------------------------------------------------------- #
# Allowed indexes are the canonical ids of service._INDEX_TICKER_MAP values
# ({"^NSEI": "NIFTY", "^NSEBANK": "BANKNIFTY"} — the map has no CNX500 entry,
# so no other index can be ticked and none is admitted here).
INDEX_ALERTS_SCOPE = "notifier.index_alerts"
ALLOWED_INDEXES = ("NIFTY", "BANKNIFTY")
ALLOWED_INDEX_SET = frozenset(ALLOWED_INDEXES)
INDEX_ALIASES = {"NSEI": "NIFTY", "NSEBANK": "BANKNIFTY"}
MAX_INDEX_ALERTS = 20
INDEX_ALERTS_MAX_BYTES = 65536
INDEX_ALERT_DEFAULT_COOLDOWN_SEC = 900
INDEX_ALERT_KINDS = ("level", "constituent_move")
#: 0.02% is the requested default but is very noisy live; the constant (and
#: the per-alert field) stay configurable so operators can raise it.
INDEX_ALERT_DEFAULT_THRESHOLD_PCT = CONSTITUENT_MOVE_DEFAULT_THRESHOLD_PCT
INDEX_ALERT_MAX_THRESHOLD_PCT = CONSTITUENT_MOVE_MAX_THRESHOLD_PCT
INDEX_ALERT_WINDOW_MIN = CONSTITUENT_MOVE_WINDOW_MIN
INDEX_ALERT_SUPPORTED_WINDOWS = CONSTITUENT_MOVE_SUPPORTED_WINDOWS

IndexAlertDirection = Literal["any", "above", "below"]
IndexConstituentDirection = Literal["any", "up", "down"]
_INDEX_ALERT_DIRECTION_ALIASES = {
    "level": {"up": "above", "down": "below", "both": "any", "crosses": "any"},
    "constituent_move": {"above": "up", "below": "down", "both": "any", "crosses": "any"},
}
_INDEX_ALERT_DIRECTIONS = {
    "level": ("any", "above", "below"),
    "constituent_move": ("any", "up", "down"),
}
_INDEX_ALERT_KIND_ALIASES = {"constituent": "constituent_move", "move": "constituent_move"}


def normalise_index_name(value: Any) -> Any:
    """Canonical index spelling: upper, ``^`` stripped, ticker alias folded."""
    if not isinstance(value, str):
        return value
    raw = value.strip().upper().lstrip("^")
    return INDEX_ALIASES.get(raw, raw)


canonical_index_name = normalise_index_name


def _normalise_index_kind(value: Any) -> Any:
    if value is None:
        return "level"
    if isinstance(value, str):
        text = value.strip().lower().replace("-", "_")
        return _INDEX_ALERT_KIND_ALIASES.get(text, text)
    return value


def index_alert_identity(item: Any) -> tuple[Any, ...]:
    """Stored uniqueness key: the legacy level triple, or the move tuple.

    Level alerts keep ``(index, level, direction)`` exactly so pre-existing
    stored payloads and duplicate checks are unchanged.
    """
    kind = getattr(item, "kind", None) or "level"
    if kind == "constituent_move":
        return (
            getattr(item, "index", None),
            kind,
            getattr(item, "direction", None),
            getattr(item, "threshold_pct", None),
            getattr(item, "window_min", None),
        )
    return (
        getattr(item, "index", None),
        getattr(item, "level", None),
        getattr(item, "direction", None),
    )


class IndexAlertItemV1(BaseModel):
    """One per-user index alert (V854 level; constituent_move).

    ``kind`` defaults to ``level`` so every pre-existing payload keeps its
    exact meaning. Level alerts require a positive ``level`` and use
    ``direction`` any/above/below; constituent_move alerts use
    ``threshold_pct`` + ``window_min`` and direction any/up/down. The
    serializer omits kind-only fields on level alerts (and ``level`` on move
    alerts), so stored level payloads stay byte-identical.
    """

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=MAX_ID_LENGTH)
    index: str
    kind: str = "level"
    level: Optional[float] = None
    direction: str = "any"
    enabled: bool = True
    #: Null = default 900 s (see :func:`effective_index_alert_cooldown_sec`).
    cooldown_sec: Optional[int] = Field(default=None, ge=COOLDOWN_SEC_MIN, le=COOLDOWN_SEC_MAX)
    #: constituent_move only; null resolves to the named default above.
    threshold_pct: Optional[float] = None
    #: constituent_move only; 5 (minutes) is the only supported window.
    window_min: Optional[int] = None

    @field_validator("id", mode="before")
    @classmethod
    def _id_strip(cls, value: Any) -> Any:
        return _strip_id(value)

    @field_validator("index", mode="before")
    @classmethod
    def _index_normalise(cls, value: Any) -> Any:
        return normalise_index_name(value)

    @field_validator("index")
    @classmethod
    def _index_allowed(cls, value: str) -> str:
        if value not in ALLOWED_INDEX_SET:
            raise ValueError(f"unsupported_index {value!r}")
        return value

    @field_validator("kind", mode="before")
    @classmethod
    def _kind_normalise(cls, value: Any) -> Any:
        return _normalise_index_kind(value)

    @field_validator("level", mode="before")
    @classmethod
    def _level_not_bool(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("invalid_level level must be a positive finite number")
        return value

    @field_validator("threshold_pct", mode="before")
    @classmethod
    def _threshold_not_bool(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("invalid_threshold threshold_pct must be a positive finite number")
        return value

    @field_validator("window_min", mode="before")
    @classmethod
    def _window_not_bool(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("unsupported_window only window_min=5 is supported")
        return value

    @field_validator("direction", mode="before")
    @classmethod
    def _direction_normalise(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value.strip().lower()
        return value

    @model_validator(mode="after")
    def _kind_rules(self) -> "IndexAlertItemV1":
        if self.kind not in INDEX_ALERT_KINDS:
            raise ValueError(f"invalid_kind kind must be one of {INDEX_ALERT_KINDS}")
        self.direction = _INDEX_ALERT_DIRECTION_ALIASES[self.kind].get(
            self.direction, self.direction
        )
        if self.direction not in _INDEX_ALERT_DIRECTIONS[self.kind]:
            raise ValueError(
                f"invalid_direction direction must be one of "
                f"{_INDEX_ALERT_DIRECTIONS[self.kind]} for {self.kind}"
            )
        if self.kind == "level":
            if self.level is None or not math.isfinite(self.level) or self.level <= 0:
                raise ValueError("invalid_level level must be a positive finite number")
            if self.threshold_pct is not None:
                raise ValueError(
                    "invalid_alert_params threshold_pct is only valid for constituent_move"
                )
            if self.window_min is not None:
                raise ValueError(
                    "invalid_alert_params window_min is only valid for constituent_move"
                )
        else:
            if self.threshold_pct is None:
                self.threshold_pct = INDEX_ALERT_DEFAULT_THRESHOLD_PCT
            if (
                not math.isfinite(self.threshold_pct)
                or self.threshold_pct <= 0
                or self.threshold_pct > INDEX_ALERT_MAX_THRESHOLD_PCT
            ):
                raise ValueError(
                    f"invalid_threshold threshold_pct must be > 0 and "
                    f"<= {INDEX_ALERT_MAX_THRESHOLD_PCT:g}"
                )
            if self.window_min is None:
                self.window_min = INDEX_ALERT_WINDOW_MIN
            if self.window_min not in INDEX_ALERT_SUPPORTED_WINDOWS:
                raise ValueError(
                    f"unsupported_window only window_min={INDEX_ALERT_WINDOW_MIN} "
                    "is supported"
                )
            self.level = None
        return self

    @model_serializer(mode="wrap")
    def _dump_kind_fields(self, handler: Any) -> dict[str, Any]:
        data = handler(self)
        if self.kind == "level":
            for key in ("kind", "threshold_pct", "window_min"):
                data.pop(key, None)
        else:
            data.pop("level", None)
        return data


class IndexAlertsPayloadV1(BaseModel):
    """The ``notifier.index_alerts`` scope payload (strict write)."""

    model_config = ConfigDict(extra="forbid")

    items: list[IndexAlertItemV1] = Field(default_factory=list, max_length=MAX_INDEX_ALERTS)

    @model_validator(mode="after")
    def _caps_and_uniqueness(self) -> "IndexAlertsPayloadV1":
        ids: set[str] = set()
        seen: set[tuple[Any, ...]] = set()
        for item in self.items:
            if item.id in ids:
                raise ValueError(f"duplicate_alert duplicate alert id {item.id!r}")
            ids.add(item.id)
            key = index_alert_identity(item)
            if key in seen:
                raise ValueError(f"duplicate_alert duplicate alert {key!r}")
            seen.add(key)
        return self


class IndexAlertsReadV1(IndexAlertsPayloadV1):
    """Tolerant generic-surface read view (mirrors WatchlistReadV1)."""

    model_config = ConfigDict(extra="ignore")

    items: list[dict[str, Any]] = Field(default_factory=list, max_length=1000)  # type: ignore[assignment]

    @model_validator(mode="after")
    def _caps_and_uniqueness(self) -> "IndexAlertsReadV1":
        return self


NotifierIndexAlertsV1 = IndexAlertsPayloadV1
NotifierIndexAlertItemV1 = IndexAlertItemV1
NotifierIndexAlertsReadV1 = IndexAlertsReadV1


def validate_index_alerts_payload(payload: Any) -> IndexAlertsPayloadV1:
    """Strict-write validation entry point for the dedicated router."""
    return IndexAlertsPayloadV1.model_validate(payload)


def effective_index_alert_cooldown_sec(alert: Any) -> int:
    """The alert's cooldown, or the 900 s default while ``null``."""
    raw = alert.get("cooldown_sec") if isinstance(alert, dict) else getattr(alert, "cooldown_sec", None)
    if isinstance(raw, int) and not isinstance(raw, bool) and COOLDOWN_SEC_MIN <= raw <= COOLDOWN_SEC_MAX:
        return raw
    return INDEX_ALERT_DEFAULT_COOLDOWN_SEC


def index_alerts_payload_bytes(payload: Any) -> int:
    """Compact-JSON size, mirroring ``user_configs._compact_bytes``."""
    return len(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))


def default_notifier_index_alerts_payload() -> dict[str, Any]:
    """Empty index-alerts payload."""
    return {"items": []}


class _IndexAlertItemTolerantV1(IndexAlertItemV1):
    """Read-side item: unknown keys dropped, everything else still strict."""

    model_config = ConfigDict(extra="ignore")


def normalise_index_alerts_payload(payload: Any) -> dict[str, Any]:
    """Tolerant read: ``{"items": [...]}``; bad items drop alone, caps re-apply."""
    if not isinstance(payload, dict):
        return {"items": []}
    items_raw = payload.get("items")
    if not isinstance(items_raw, list):
        return {"items": []}
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_keys: set[tuple[Any, ...]] = set()
    for raw in items_raw:
        if len(out) >= MAX_INDEX_ALERTS:
            break
        if not isinstance(raw, dict):
            continue
        try:
            item = _IndexAlertItemTolerantV1.model_validate(raw)
        except ValidationError:
            continue
        if item.id in seen_ids:
            continue
        key = index_alert_identity(item)
        if key in seen_keys:
            continue
        seen_ids.add(item.id)
        seen_keys.add(key)
        out.append(item.model_dump())
    return {"items": out}
