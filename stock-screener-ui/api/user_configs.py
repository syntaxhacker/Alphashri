"""Per-user saved UI state: ``/api/user-configs/{scope}``.

One row per ``(user, scope, name)`` in ``user_saved_configs``; this module only
ever reads and writes the reserved default slot ``name = ''``.

Three properties drive the design:

* **A read can never 5xx.** A stored payload the current code cannot read
  degrades to the registry defaults plus a ``warning``; the row is kept so a
  newer build (or the user's other device) can still use it.
* **Writes are strict, reads are tolerant.** Unknown keys are a 422 on PUT
  (a client typo must not be smuggled into the blob) but are dropped silently on
  GET (an older payload must still render).
* **Unknown scope is rejected before any DB access *and before the body is
  validated***, so a typo can never create a row and can never surface as a
  client-side 422 (which the frontend treats as a permanent bug, not as
  "this build has no such scope").
* **A revision is a microsecond UTC timestamp written by Python, not by the
  database clock.** ``CURRENT_TIMESTAMP`` is second-resolution on SQLite, so two
  saves in the same second used to produce the same ``updated_at`` — the ETag a
  stale tab sent back then matched and its write silently won.

``market.filters`` v1 is a flat object — ``universe``, the market filter fields,
``sort``, ``view`` and ``colorBy`` at the same level — because the frontend adapter composes
one payload from two signals (``universe`` + ``filters``) and the wire shape
stays a plain object either side of that join.

Table column preferences use a second, *dynamic* scope family: any scope matching
``table.<id>`` is served from one shared ``TablePrefsV1`` schema. The tables are
registered by the frontend at runtime, so enumerating them in ``SCOPE_REGISTRY``
would only create a drift bug; the regex is the boundary instead.
"""

from __future__ import annotations

import json
import re
from copy import deepcopy
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any, Callable, Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, ValidationError, field_validator, model_validator
from sqlalchemy import String, cast, delete, or_, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from api.auth import get_current_user
from api.market_screen.config import ALL_CAP_TIERS, ALLOWED_UNIVERSES
from api.notifier.watch_rules import (
    INDEX_ALERTS_MAX_BYTES,
    WATCHLIST_MAX_BYTES,
    AlertRuleV1,
    IndexAlertsPayloadV1,
    IndexAlertsReadV1,
    WatchlistItemV1,
    WatchlistPayloadV1,
    WatchlistReadV1,
    default_notifier_index_alerts_payload,
    default_notifier_watchlist_payload,
)
from db.database import get_db

router = APIRouter(prefix="/api/user-configs", tags=["user-configs"])

DEFAULT_SLOT = ""
MAX_CONFIG_BYTES = 16 * 1024

# Built from the market-screen registry so a new universe/tier is picked up in
# one place. Runtime validation only — the public request/response models carry
# ``dict[str, Any]``, so these Literals are not exposed as OpenAPI enums.
MarketUniverse = Literal[tuple(ALLOWED_UNIVERSES)]  # type: ignore[valid-type]
CapTier = Literal[tuple(ALL_CAP_TIERS)]  # type: ignore[valid-type]
MarketSortKey = Literal[
    "day_desc",
    "day_asc",
    "relvol_desc",
    "mcap_desc",
    "rsi_desc",
    "perf_1m_desc",
    "perf_w_desc",
    "pos_52w_desc",
    "symbol_asc",
    # Mover sorts. They exist in the frontend ``MARKET_SORT_OPTIONS`` registry
    # and in every mover preset, but not here — so applying any mover preset
    # (Gap Up/Down, Volume, Turnover, 52W distance, Range) 422'd `invalid_config`
    # on the sort key and the filter never persisted.
    "volume_desc",
    "value_traded_desc",
    "range_vs_atr_desc",
    "gap_desc",
    "gap_asc",
    "to_52w_high_desc",
    "from_52w_low_asc",
]
#: Accepts every id in the frontend ``MARKET_VIEW_OPTIONS`` (``MarketViewMode`` in
#: MarketMapView.tsx) plus the legacy ``map`` id. The frontend renamed ``map`` to
#: ``vis`` and now writes only canonical ids, but saved rows and ``?view=map``
#: links still carry the old spelling (normalised to ``vis`` on read), so ``map``
#: stays accepted on write.
#: ``tests/api/test_user_configs.py`` parses the TS registry to prove every
#: frontend id is covered. Runtime-only Literal (not an OpenAPI enum), but the
#: saved-config write path rejects anything outside it with ``invalid_config``.
MarketView = Literal["table", "map", "movers", "value", "vis"]
#: Mirrors ``MARKET_SIZE_METRIC_VALUES`` (marketTreemap.ts), the persisted
#: "Size by" wire set. The first five keep their order for backward compatibility.
#: ``tests/api/test_user_configs.py`` parses the TS declaration to prove parity.
MarketColorBy = Literal[
    "change_pct",
    "relative_volume",
    "rsi",
    "pos_52w",
    "market_cap",
    "adx",
    "perf_w",
    "perf_1m",
    "pe_ratio",
    "pb_ratio",
    "roe",
    "dividend_yield",
]

CAP_TIERS: frozenset[str] = frozenset(ALL_CAP_TIERS)


class MarketFiltersV1(BaseModel):
    """The Market tab's saved state, flat on the wire.

    One level, not ``{universe, filters}``: the frontend adapter serializes
    ``{universe, ...filters, view}`` and reads both shapes back, so the flat
    form is what this schema stores and returns. ``search`` is deliberately
    absent — it is a momentary lookup, not a screen definition.
    """

    model_config = ConfigDict(extra="ignore")

    universe: MarketUniverse = "all_equity"
    sectors: list[str] = Field(default_factory=list, max_length=200)
    # Spotlight filters the frontend serializer writes alongside `sectors`.
    # Without them every save carrying a Spotlight selection 422'd as
    # `unknown_key` and the whole market payload failed to persist, so the
    # bounds mirror `sectors` exactly: a capped list of short names, a
    # bounded id, and a bounded free-text query. `symbolQuery` is not the
    # transient `search` lookup above — it is a persisted surfaced-rows query.
    themes: list[str] = Field(default_factory=list, max_length=200)
    indexId: Optional[str] = Field(default=None, max_length=64)
    symbolQuery: str = Field(default="", max_length=200)
    capTiers: list[CapTier] = Field(default_factory=list, max_length=len(ALL_CAP_TIERS))
    priceMin: Optional[float] = Field(default=None, ge=0, le=10_000_000)
    priceMax: Optional[float] = Field(default=None, ge=0, le=10_000_000)
    dayChangeMin: Optional[float] = Field(default=None, ge=-100, le=100)
    dayChangeMax: Optional[float] = Field(default=None, ge=-100, le=100)
    mcapMinCr: Optional[float] = Field(default=None, ge=0, le=100_000_000)
    mcapMaxCr: Optional[float] = Field(default=None, ge=0, le=100_000_000)
    rsiMin: Optional[float] = Field(default=None, ge=0, le=100)
    rsiMax: Optional[float] = Field(default=None, ge=0, le=100)
    relVolMin: Optional[float] = Field(default=None, ge=0, le=1000)
    relVolMax: Optional[float] = Field(default=None, ge=0, le=1000)
    # Mover bounds, mirrored from api/screener_api/dashboard.py. They were
    # missing here, so every save carrying one was rejected as `unknown_key` and
    # the mover presets silently failed to persist.
    gapMin: Optional[float] = Field(default=None, ge=-100, le=100)
    gapMax: Optional[float] = Field(default=None, ge=-100, le=100)
    rangeVsAtrMin: Optional[float] = Field(default=None, ge=0, le=1000)
    to52wHighMin: Optional[float] = Field(default=None, ge=-100, le=100)
    to52wHighMax: Optional[float] = Field(default=None, ge=-100, le=100)
    from52wLowMin: Optional[float] = Field(default=None, ge=-100, le=100)
    from52wLowMax: Optional[float] = Field(default=None, ge=-100, le=100)
    volumeMin: Optional[float] = Field(default=None, ge=0, le=1e15)
    valueTradedMin: Optional[float] = Field(default=None, ge=0, le=1e15)
    # Sector-relative gates, 0..1 — "fraction of the row's own sector it beats".
    pePctMax: Optional[float] = Field(default=None, ge=0, le=1)
    roePctMin: Optional[float] = Field(default=None, ge=0, le=1)
    dePctMax: Optional[float] = Field(default=None, ge=0, le=1)
    # Absolute value gates. Ranges mirror NUMERIC_LIMITS in useMarketConfig.ts.
    peMax: Optional[float] = Field(default=None, ge=-1000, le=10_000)
    psMax: Optional[float] = Field(default=None, ge=-1000, le=10_000)
    pbMax: Optional[float] = Field(default=None, ge=-1000, le=10_000)
    roeMin: Optional[float] = Field(default=None, ge=-1000, le=1000)
    divYieldMin: Optional[float] = Field(default=None, ge=-100, le=100)
    fcfYieldMin: Optional[float] = Field(default=None, ge=-100, le=100)
    debtToEquityMax: Optional[float] = Field(default=None, ge=-100, le=10_000)
    revYoyMin: Optional[float] = Field(default=None, ge=-1000, le=10_000)
    epsYoyMin: Optional[float] = Field(default=None, ge=-10_000, le=10_000)
    aboveSma20: bool = False
    aboveSma50: bool = False
    aboveSma200: bool = False
    fnoOnly: bool = False
    etfOnly: bool = False
    sort: MarketSortKey = "mcap_desc"
    view: MarketView = "table"
    colorBy: MarketColorBy = "change_pct"
    # The Vis panel persists its sizing metric separately from colour. The
    # frontend writes both fields; `colorBy` stays for older builds.
    sizeBy: MarketColorBy = "change_pct"
    # Rail collapse is a frontend layout preference only (no filtering
    # semantics). Absent/None means "no explicit choice": the panel derives
    # the rail state from the viewport. StrictBool mirrors the frontend
    # parser, which restores literal true/false only — `false` is a
    # pinned-open choice and must stay distinguishable from absent.
    railCollapsed: Optional[StrictBool] = None

    @field_validator("sectors", "capTiers", "themes")
    @classmethod
    def _dedupe(cls, values: list[str]) -> list[str]:
        return list(dict.fromkeys(values))

    @field_validator("sectors")
    @classmethod
    def _sector_lengths(cls, values: list[str]) -> list[str]:
        for value in values:
            if not 1 <= len(value) <= 64:
                raise ValueError("each sector must be 1..64 characters")
        return values

    @field_validator("themes", mode="before")
    @classmethod
    def _trim_themes(cls, values: Any) -> Any:
        if isinstance(values, list):
            return [value.strip() if isinstance(value, str) else value for value in values]
        return values

    @field_validator("themes")
    @classmethod
    def _theme_lengths(cls, values: list[str]) -> list[str]:
        for value in values:
            if not 1 <= len(value) <= 64:
                raise ValueError("each theme must be 1..64 characters")
        return values

    @field_validator("indexId", mode="before")
    @classmethod
    def _trim_index_id(cls, value: Any) -> Any:
        # A blank selection is no selection: the frontend writes `null` for
        # "no index", and a whitespace-only id must land on the same value.
        if isinstance(value, str):
            trimmed = value.strip()
            return trimmed or None
        return value

    @field_validator("symbolQuery", mode="before")
    @classmethod
    def _trim_symbol_query(cls, value: Any) -> Any:
        if isinstance(value, str):
            return value.strip()
        return value

    @model_validator(mode="after")
    def _bounds_ordered(self) -> "MarketFiltersV1":
        for low, high in (
            ("priceMin", "priceMax"),
            ("dayChangeMin", "dayChangeMax"),
            ("mcapMinCr", "mcapMaxCr"),
            ("rsiMin", "rsiMax"),
            ("relVolMin", "relVolMax"),
        ):
            lo, hi = getattr(self, low), getattr(self, high)
            if lo is not None and hi is not None and lo > hi:
                raise ValueError(f"{low} must be <= {high}")
        return self


FIELD_NAMES: frozenset[str] = frozenset(MarketFiltersV1.model_fields)
#: The plan sketch nested the filter fields; the shipped v1 is flat. Accept the
#: nested shape on read/write so a payload from either build still restores.
NESTED_FILTERS_KEY = "filters"


def flatten_market_config(raw: dict[str, Any]) -> dict[str, Any]:
    """Merge a nested ``filters`` object onto its parent, flat field winning.

    A top-level ``universe`` stays authoritative, matching the frontend adapter
    (``useMarketConfig.parseMarketConfig``).
    """
    nested = raw.get(NESTED_FILTERS_KEY)
    if not isinstance(nested, dict):
        return {k: v for k, v in raw.items() if k != NESTED_FILTERS_KEY}
    merged = {**nested, **{k: v for k, v in raw.items() if k != NESTED_FILTERS_KEY}}
    if isinstance(raw.get("universe"), str):
        merged["universe"] = raw["universe"]
    return merged


def default_market_filters_payload() -> dict[str, Any]:
    return MarketFiltersV1().model_dump()


def _unknown_market_keys(config: dict[str, Any]) -> list[str]:
    """Keys this scope must never store, at the top level or inside ``filters``."""
    unknown = set(config) - FIELD_NAMES - {NESTED_FILTERS_KEY}
    nested = config.get(NESTED_FILTERS_KEY)
    if isinstance(nested, dict):
        unknown |= set(nested) - FIELD_NAMES
    return sorted(unknown)


class TableSortV1(BaseModel):
    """One TanStack sort entry, with the column id bounded to a sane key."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64)
    desc: bool = False

class TablePrefsV1(BaseModel):
    """Column preferences shared by every ``table.<id>`` scope.

    ``extra="forbid"`` is the second line of defence after ``_unknown_table_keys``:
    a typo in a writer must never be smuggled into the blob.
    """

    model_config = ConfigDict(extra="forbid")

    sorting: list[TableSortV1] = Field(default_factory=list, max_length=10)
    order: list[str] = Field(default_factory=list, max_length=200)
    hidden: list[str] = Field(default_factory=list, max_length=200)

    @field_validator("order", "hidden")
    @classmethod
    def _column_id_lengths(cls, values: list[str]) -> list[str]:
        for value in values:
            if not 1 <= len(value) <= 64:
                raise ValueError("each column id must be 1..64 characters")
        return values


TABLE_FIELD_NAMES: frozenset[str] = frozenset(TablePrefsV1.model_fields)
#: A table id is lowercase/digits with dot, underscore or dash separators; the
#: leading char after ``table.`` cannot be a separator. ``table.`` is 6 chars and
#: the leading id char is 1, so a tail of at most 57 caps the whole scope at 64 —
#: the width of ``user_saved_configs.scope`` (VARCHAR(64)). SQLite ignores the
#: length, but Postgres rejects a longer value, so the bound is enforced here.
TABLE_SCOPE_RE = re.compile(r"^table\.[a-z0-9][a-z0-9._-]{0,57}$")


class HomeWindowLayoutV1(BaseModel):
    """One named desk tab: its windows, each with geometry and panel settings.

    Deliberately permissive — this is the desk's own layout document, and a
    panel owns the shape of its `settings` bag (the frontend validates against
    the panel's schema and strips unknown keys before writing). The bounds here
    are about the *blob*: a window cannot claim enormous geometry and a layout
    cannot hold thousands of windows.
    """

    model_config = ConfigDict(extra="ignore")

    name: str = Field(default="Main", max_length=64)
    windows: list[dict[str, Any]] = Field(default_factory=list, max_length=64)


class HomeWindowV1(BaseModel):
    """The ``window.home`` scope: named desk tabs plus which one is active.

    Before this existed the desk posted here and received ``404 unknown_scope``,
    which the client treats as "config API absent — stay quiet". So the desk
    appeared to save and silently persisted nothing, geometry included.
    """

    model_config = ConfigDict(extra="ignore")

    #: Layout-document version marker the client stamps on every write. It is
    #: not used for routing (the envelope carries `version`) but rejecting it
    #: would 422 every desk save, which is how this was caught.
    v: int = Field(default=1, ge=1, le=99)
    active: str = Field(default="Main", max_length=64)
    layouts: list[HomeWindowLayoutV1] = Field(default_factory=list, max_length=32)


WINDOW_FIELD_NAMES: frozenset[str] = frozenset(HomeWindowV1.model_fields)


def default_home_window_payload() -> dict[str, Any]:
    return HomeWindowV1().model_dump()


def _unknown_window_keys(config: dict[str, Any]) -> list[str]:
    """Keys this scope must never store. Panels own their own `settings` bag."""
    return sorted(set(config) - WINDOW_FIELD_NAMES)


class ReportWindowV1(BaseModel):
    """The ``window.report`` scope: the report desk's one layout document.

    Unlike the home desk's named tabs + active tab, the report desk persists a
    single ``WindowLayout``: geometry plus each panel's settings bag. The wire
    shape mirrors ``serializeReportLayout`` — a version marker, an optional
    layout name and a bounded list of windows. As on the home desk, a window's
    ``settings`` bag belongs to its panel, so windows stay dicts; the bounds here
    cap the blob rather than police panel-owned fields.

    Before this existed the desk posted here and received ``404 unknown_scope``,
    which the client treats as "API absent — use defaults quietly": the layout
    looked like it saved and persisted nothing.
    """

    model_config = ConfigDict(extra="ignore")

    #: Version marker the client stamps on every write (``REPORT_WINDOW_VERSION``).
    v: int = Field(default=1, ge=1, le=99)
    name: str = Field(default="Main", max_length=64)
    windows: list[dict[str, Any]] = Field(default_factory=list, max_length=64)


REPORT_WINDOW_FIELD_NAMES: frozenset[str] = frozenset(ReportWindowV1.model_fields)


def default_report_window_payload() -> dict[str, Any]:
    return ReportWindowV1().model_dump()


def _unknown_report_window_keys(config: dict[str, Any]) -> list[str]:
    """Keys this scope must never store. Panels own their own `settings` bag."""
    return sorted(set(config) - REPORT_WINDOW_FIELD_NAMES)


#: Mirror of the frontend's starter sections (`src/state/sections/presets.ts`
#: `DEFAULT_SECTIONS`, descriptions/columns from `registry.ts`). The frontend
#: substitutes its own defaults when a GET returns `saved: false`, so this is
#: the wire shape of that same no-saved-config default, not a second source.
DEFAULT_USER_SECTIONS: list[dict[str, Any]] = [
    {
        "id": "vwap-reclaim",
        "name": "VWAP Reclaim",
        "description": "Price reclaiming or holding above VWAP.",
        "concept": "vwap_above",
        "side": "long",
        "conditions": [{"metric": "close", "op": "gt", "value": None}],
        "render": {
            "type": "table",
            "columns": ["symbol", "close", "VWAP", "change|1", "relative_volume_10d_calc"],
        },
        "refreshSec": 30,
        "enabled": True,
        "pinned": False,
    },
    {
        "id": "vwap-reject",
        "name": "VWAP Reject",
        "description": "Price rejected at or trading below VWAP.",
        "concept": "vwap_below",
        "side": "short",
        "conditions": [{"metric": "close", "op": "lt", "value": None}],
        "render": {
            "type": "table",
            "columns": ["symbol", "close", "VWAP", "change|1", "relative_volume_10d_calc"],
        },
        "refreshSec": 30,
        "enabled": True,
        "pinned": False,
    },
    {
        "id": "momentum-5m-rvol",
        "name": "Momentum 5m + RVOL≥1.5",
        "description": "One-minute price momentum threshold.",
        "concept": "momentum_5m",
        "side": "long",
        "conditions": [
            {"metric": "change|5", "op": "gt", "value": 0},
            {"metric": "relative_volume_10d_calc", "op": "gte", "value": 1.5},
        ],
        "render": {
            "type": "table",
            "columns": ["symbol", "close", "change|5", "relative_volume_10d_calc"],
        },
        "refreshSec": 30,
        "enabled": True,
        "pinned": False,
    },
    {
        "id": "volume-surge-5m",
        "name": "Volume Surge 5m",
        "description": "Five-minute volume expansion against average volume.",
        "concept": "volume_surge_5m",
        "side": "both",
        "conditions": [{"metric": "volume_change|5", "op": "gt", "value": 100}],
        "render": {
            "type": "table",
            "columns": ["symbol", "close", "volume_change|5", "average_volume_10d_calc"],
        },
        "refreshSec": 30,
        "enabled": True,
        "pinned": False,
    },
    {
        "id": "rvol-spike-2x",
        "name": "RVOL Spike ×2",
        "description": "Relative volume spike versus the 10-day baseline.",
        "concept": "rvol_spike",
        "side": "both",
        "conditions": [{"metric": "relative_volume_10d_calc", "op": "gt", "value": 2}],
        "render": {
            "type": "table",
            "columns": ["symbol", "close", "relative_volume_10d_calc", "change|5"],
        },
        "refreshSec": 30,
        "enabled": True,
        "pinned": False,
    },
    {
        "id": "52w-touch",
        "name": "52W Touch",
        "description": "Price testing its 52-week high or low band.",
        "concept": "52w_touch",
        "side": "long",
        "conditions": [{"metric": "close", "op": "gte", "value": None}],
        "render": {
            "type": "table",
            "columns": ["symbol", "close", "price_52_week_high", "price_52_week_low", "change|5"],
        },
        "refreshSec": 300,
        "enabled": True,
        "pinned": False,
    },
    {
        "id": "ema-cross",
        "name": "EMA Cross",
        "description": "EMA20 crossing EMA50 in either direction.",
        "concept": "ema_cross",
        "side": "long",
        "conditions": [{"metric": "EMA20", "op": "crosses_above", "value": None}],
        "render": {
            "type": "table",
            "columns": ["symbol", "close", "EMA20", "EMA50", "change|5"],
        },
        "refreshSec": 60,
        "enabled": True,
        "pinned": False,
    },
]


class UserSectionsV1(BaseModel):
    """The ``user.sections`` scope: the user's native signal sections.

    Wire shape mirrors ``serializeSectionsConfig`` — a version marker ``v``
    plus the section definitions. Deliberately permissive, like the desk
    layouts: a section definition (conditions, render, ...) belongs to the
    frontend, which sanitises/dedupes and caps the list at 100 before
    writing, so items stay dicts and only the blob bound is enforced here.

    Before this existed the home load mounted the sections store, received
    ``404 unknown_scope``, and treated it as "config API absent — disabled":
    every section edit silently never persisted.
    """

    model_config = ConfigDict(extra="ignore")

    #: Version marker the client stamps on every write (``USER_SECTIONS_VERSION``).
    v: int = Field(default=1, ge=1, le=99)
    sections: list[dict[str, Any]] = Field(
        default_factory=lambda: deepcopy(DEFAULT_USER_SECTIONS), max_length=100
    )


USER_SECTIONS_FIELD_NAMES: frozenset[str] = frozenset(UserSectionsV1.model_fields)


def default_user_sections_payload() -> dict[str, Any]:
    return UserSectionsV1().model_dump()


def _unknown_user_sections_keys(config: dict[str, Any]) -> list[str]:
    """Keys this scope must never store. Sections own their own definition bag."""
    return sorted(set(config) - USER_SECTIONS_FIELD_NAMES)


def default_table_prefs_payload() -> dict[str, Any]:
    return TablePrefsV1().model_dump()


class TableSortReadV1(TableSortV1):
    """Read-side sort entry: a newer build's extra keys must not lose the prefs."""

    model_config = ConfigDict(extra="ignore")


class TablePrefsReadV1(TablePrefsV1):
    """Read-side view of ``TablePrefsV1``.

    ``extra="forbid"`` belongs on the write path only. A row written by a newer
    build carries fields this build does not know yet; rejecting the whole
    payload would silently reset the user's sorting/order/hidden to defaults.
    """

    model_config = ConfigDict(extra="ignore")

    sorting: list[TableSortReadV1] = Field(default_factory=list, max_length=10)  # type: ignore[assignment]


def _unknown_table_keys(config: dict[str, Any]) -> list[str]:
    return sorted(set(config) - TABLE_FIELD_NAMES)


NotifierSeverity = Literal["info", "warning", "high", "critical"]


class NotifierTypePrefV1(BaseModel):
    """One event type's delivery prefs (PLAN §2.5).

    These are the generic surface's *write-schema* defaults, not catalog
    defaults (see the full-replace contract at the ``notifier.prefs``
    ``ScopeSpec`` below): ``enabled=True`` here, but e.g. ``sr_level_touch``
    is ``default_enabled=False`` in the catalog.
    """

    model_config = ConfigDict(extra="forbid")

    enabled: bool = True
    min_severity: NotifierSeverity = "info"
    toast: bool = False
    telegram: bool = False


class NotifierPrefsV1(BaseModel):
    """The ``notifier.prefs`` scope: per-type delivery prefs + globals.

    Same blob the notifier router stores directly (``api/notifier/router.py``
    ``PREFS_SCOPE``): ``types`` keyed by catalog event-type id,
    ``cooldown_scale`` and the (masked on read) ``telegram_chat_ref``.
    Writes are strict — an unknown event type is a 422, not a silent drop.
    """

    model_config = ConfigDict(extra="forbid")

    types: dict[str, NotifierTypePrefV1] = Field(default_factory=dict, max_length=64)
    cooldown_scale: float = Field(default=1.0, ge=0.05, le=20)
    telegram_chat_ref: Optional[str] = Field(default=None, max_length=128)

    @model_validator(mode="after")
    def _known_event_types(self) -> "NotifierPrefsV1":
        # Lazy: catalog pulls in the notifier package; keep this module's
        # import graph (and any partial-init cycle) out of the hot path.
        from api.notifier.catalog import CATALOG_BY_ID

        unknown = sorted(set(self.types) - set(CATALOG_BY_ID))
        if unknown:
            raise ValueError(f"unknown event type(s): {unknown}")
        return self


NOTIFIER_FIELD_NAMES: frozenset[str] = frozenset(NotifierPrefsV1.model_fields)


class NotifierTypePrefReadV1(NotifierTypePrefV1):
    """Read-side type pref: a newer build's extra keys must not lose the rest."""

    model_config = ConfigDict(extra="ignore")


class NotifierPrefsReadV1(NotifierPrefsV1):
    """Read-side view of ``NotifierPrefsV1`` (tolerant, like other scopes)."""

    model_config = ConfigDict(extra="ignore")

    types: dict[str, NotifierTypePrefReadV1] = Field(default_factory=dict, max_length=64)  # type: ignore[assignment]

    @model_validator(mode="after")
    def _known_event_types(self) -> "NotifierPrefsReadV1":
        # Reads stay tolerant: unknown type ids are kept here and dropped
        # by the notifier router's effective-prefs overlay, not fatal.
        return self


def default_notifier_prefs_payload() -> dict[str, Any]:
    """Catalog defaults for ``notifier.prefs`` (mirrors the router's)."""
    from api.notifier.catalog import EVENT_TYPES

    rank = {"info": 0, "warning": 1, "high": 2, "critical": 3}
    types = {
        entry.id: {
            "enabled": entry.default_enabled,
            "min_severity": "info",
            "toast": entry.default_enabled and rank.get(entry.default_severity, 0) >= rank["high"],
            "telegram": False,
        }
        for entry in EVENT_TYPES
    }
    return {"types": types, "cooldown_scale": 1.0, "telegram_chat_ref": None}


def _unknown_notifier_keys(config: dict[str, Any]) -> list[str]:
    """Top-level keys only; nested strictness is the schema's job."""
    return sorted(set(config) - NOTIFIER_FIELD_NAMES)


# ``notifier.watchlist`` write/read schemas live in the registry module
# (api/notifier/watch_rules.py, BACKEND §1.3/§3.3) so the dedicated
# router and the tick loader share one bounds table; these aliases are
# the BACKEND §3.3 names, resolved to the same class objects.
NotifierWatchlistV1 = WatchlistPayloadV1
NotifierWatchItemV1 = WatchlistItemV1
NotifierAlertRuleV1 = AlertRuleV1
NotifierWatchlistReadV1 = WatchlistReadV1

WATCHLIST_FIELD_NAMES: frozenset[str] = frozenset(NotifierWatchlistV1.model_fields)


def _unknown_notifier_watchlist_keys(config: dict[str, Any]) -> list[str]:
    """Top-level keys only; nested strictness is the schema's job."""
    return sorted(set(config) - WATCHLIST_FIELD_NAMES)


NotifierIndexAlertsV1 = IndexAlertsPayloadV1
NotifierIndexAlertsReadV1 = IndexAlertsReadV1

INDEX_ALERTS_FIELD_NAMES: frozenset[str] = frozenset(NotifierIndexAlertsV1.model_fields)


def _unknown_notifier_index_alerts_keys(config: dict[str, Any]) -> list[str]:
    """Top-level keys only; nested strictness is the schema's job."""
    return sorted(set(config) - INDEX_ALERTS_FIELD_NAMES)


PatternMatchMode = Literal["any", "all"]
PatternRuleStatus = Literal["confirmed", "forming", "any"]
PatternSide = Literal["auto", "long", "short"]
#: Candle timeframe the pattern rules are evaluated on (mirrors
#: ``PatternTimeframe`` in src/types/patternStrategy.ts).
PatternTimeframe = Literal["1D", "60m", "30m", "15m", "5m"]
#: ``hold`` exits at session close; ``bracket`` also arms the reward:risk target.
PatternExitMode = Literal["hold", "bracket"]


class PatternRuleV1(BaseModel):
    """One pattern condition inside a saved pattern-combo strategy."""

    model_config = ConfigDict(extra="forbid")

    pattern_id: str = Field(min_length=1, max_length=64, pattern=r"^[a-z0-9_]+$")
    status: PatternRuleStatus = "confirmed"
    min_confidence: float = Field(default=0.0, ge=0, le=100)

    @field_validator("pattern_id", mode="before")
    @classmethod
    def _trim_pattern_id(cls, value: Any) -> Any:
        return value.strip() if isinstance(value, str) else value


class PatternTradePlanV1(BaseModel):
    """Execution/exit settings shared by every pattern in a combo."""

    model_config = ConfigDict(extra="forbid")

    side: PatternSide = "auto"
    holding_bars: int = Field(default=1, ge=1, le=60)
    stop_loss_pct: float = Field(default=0.0, ge=0, le=50)
    take_profit_pct: float = Field(default=0.0, ge=0, le=100)
    trade_size: int = Field(default=100, ge=1, le=5000)
    # Defaults keep rows saved before these existed readable and give the
    # backtest the same plan the frontend normalisers resolve.
    timeframe: PatternTimeframe = "1D"
    exit_mode: PatternExitMode = "hold"
    rr_target: float = Field(default=2.0, ge=0.5, le=5.0)


class PatternStrategyV1(BaseModel):
    """One named user-owned pattern-combo strategy."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9._:-]+$")
    name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=300)
    match_mode: PatternMatchMode = "any"
    patterns: list[PatternRuleV1] = Field(min_length=1, max_length=20)
    trade_plan: PatternTradePlanV1 = Field(default_factory=PatternTradePlanV1)

    @field_validator("name", "description", mode="before")
    @classmethod
    def _trim_text(cls, value: Any) -> Any:
        return value.strip() if isinstance(value, str) else value

    @model_validator(mode="after")
    def _unique_patterns(self) -> "PatternStrategyV1":
        ids = [rule.pattern_id for rule in self.patterns]
        if len(ids) != len(set(ids)):
            raise ValueError("a pattern may only appear once in a combo")
        return self


class PatternStrategiesV1(BaseModel):
    """The ``backtest.pattern_strategies`` scope payload (all saved combos)."""

    model_config = ConfigDict(extra="forbid")

    v: int = Field(default=1, ge=1, le=1)
    strategies: list[PatternStrategyV1] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def _unique_ids(self) -> "PatternStrategiesV1":
        ids = [strategy.id for strategy in self.strategies]
        if len(ids) != len(set(ids)):
            raise ValueError("duplicate pattern strategy id")
        names = [strategy.name.lower() for strategy in self.strategies]
        if len(names) != len(set(names)):
            raise ValueError("duplicate pattern strategy name")
        return self


def default_pattern_strategies_payload() -> dict[str, Any]:
    return PatternStrategiesV1().model_dump()


def _unknown_pattern_strategies_keys(config: dict[str, Any]) -> list[str]:
    """Top-level keys only; nested strictness is the schema's job."""
    return sorted(set(config) - {"v", "strategies"})


@dataclass(frozen=True)
class ScopeSpec:
    scope: str
    version: int
    schema: type[BaseModel]
    default: Callable[[], dict[str, Any]]
    max_bytes: int
    unknown_keys: Callable[[dict[str, Any]], list[str]]
    #: Read-only schema; ``None`` means reads and writes share ``schema``.
    read_schema: Optional[type[BaseModel]] = None


SCOPE_REGISTRY: dict[str, ScopeSpec] = {
    "market.filters": ScopeSpec(
        scope="market.filters",
        version=1,
        schema=MarketFiltersV1,
        default=default_market_filters_payload,
        max_bytes=MAX_CONFIG_BYTES,
        unknown_keys=_unknown_market_keys,
    ),
    # The HOME desk. Geometry plus each window's panel settings; without an
    # entry here every save 404s as `unknown_scope`, which the client treats as
    # "API absent" and swallows — the desk looked like it persisted and did not.
    "window.home": ScopeSpec(
        scope="window.home",
        version=1,
        schema=HomeWindowV1,
        default=default_home_window_payload,
        max_bytes=MAX_CONFIG_BYTES,
        unknown_keys=_unknown_window_keys,
    ),
    # The USA desk. Identical wire shape to `window.home` (India keeps the
    # legacy scope so saved layouts load byte-identical); without an entry
    # here every USA save 404s as `unknown_scope`, which the client treats as
    # "API absent" and swallows — the USA desk looked like it persisted and did not.
    "window.home.usa": ScopeSpec(
        scope="window.home.usa",
        version=1,
        schema=HomeWindowV1,
        default=default_home_window_payload,
        max_bytes=MAX_CONFIG_BYTES,
        unknown_keys=_unknown_window_keys,
    ),
    # The REPORT desk. One layout document (geometry + panel settings); without
    # an entry here every save 404s as `unknown_scope`, which the client treats as
    # "API absent" and swallows — the report desk looked like it persisted and did not.
    "window.report": ScopeSpec(
        scope="window.report",
        version=1,
        schema=ReportWindowV1,
        default=default_report_window_payload,
        max_bytes=MAX_CONFIG_BYTES,
        unknown_keys=_unknown_report_window_keys,
    ),
    # User signal sections (`{v, sections}` wire shape). Without an entry
    # here every save 404s as `unknown_scope`, which the client treats as
    # "API absent — disabled" — section edits looked saved and never persisted.
    "user.sections": ScopeSpec(
        scope="user.sections",
        version=1,
        schema=UserSectionsV1,
        default=default_user_sections_payload,
        max_bytes=MAX_CONFIG_BYTES,
        unknown_keys=_unknown_user_sections_keys,
    ),
    # Global notifier prefs (PLAN §2.5). Without an entry here the scope
    # 404s as `unknown_scope`; the notifier router writes this same scope
    # directly, so both surfaces must agree on version 1 and shape.
    #
    # Write-surface contract (pinned cross-surface in
    # tests/api/test_user_configs.py::TestNotifierPrefsScope): this generic
    # surface is FULL-REPLACE, like every other scope (market.filters,
    # window.home) — PUT validates the whole document and replaces the
    # entire row, so an omitted type is dropped and omitted fields take
    # NotifierTypePrefV1 schema defaults (enabled=True, min_severity="info",
    # toast=False, telegram=False; top level cooldown_scale=1.0,
    # telegram_chat_ref=None), NOT catalog defaults (e.g. sr_level_touch:
    # schema enabled=True vs catalog default_enabled=False). The router
    # PUT /api/notifications/prefs instead MERGES partial updates
    # (exclude_unset over its _effective_prefs overlay), preserving
    # untouched types/fields. Read masking hides the divergence: the
    # tolerant read schema plus the router's catalog-default overlay can
    # resurrect an omitted type, making a generic replace look like a
    # default. Clients must use /api/notifications/prefs for partial
    # updates; the generic surface is whole-document replace only.
    "notifier.prefs": ScopeSpec(
        scope="notifier.prefs",
        version=1,
        schema=NotifierPrefsV1,
        default=default_notifier_prefs_payload,
        max_bytes=MAX_CONFIG_BYTES,
        unknown_keys=_unknown_notifier_keys,
        read_schema=NotifierPrefsReadV1,
    ),
    # Global watchlist + per-symbol alert rules (BACKEND §3.3). Without an
    # entry here the scope 404s as `unknown_scope`; the notifier router's
    # dedicated watchlist PUT writes this same row, so both surfaces must
    # agree on version 1 and shape.
    #
    # Write-surface contract (pinned cross-surface in
    # tests/api/test_user_configs.py::TestNotifierWatchlistScope): this
    # generic surface is FULL-REPLACE with optional `If-Match`, like every
    # other scope — PUT validates the whole document against
    # NotifierWatchlistV1 (strict, extra="forbid", caps 100 items /
    # 200 alerts / 10 per symbol) and replaces the entire row. The
    # dedicated PUT /api/notifications/watchlist is likewise full-replace
    # but carries its guard in the body (`base_revision`, BACKEND §3.1):
    # both surfaces read/write the same row and the same µs revision, so
    # a revision from either surface guards the other. The byte cap here
    # is 64 KB (ScopeSpec.max_bytes), not the 16 KB generic default —
    # the caps arithmetic in BACKEND §1.4 needs it. Reads are tolerant:
    # NotifierWatchlistReadV1 keeps items loosely typed so one bad stored
    # alert cannot wipe the list here; per-item strictness lives in
    # watch_rules.normalise_watchlist_payload (dedicated GET + loader).
    # Schema admits market "usa" (storage layer) while the v1 engine
    # ticks india only — a usa item is inert until a US limb lands.
    "notifier.watchlist": ScopeSpec(
        scope="notifier.watchlist",
        version=1,
        schema=NotifierWatchlistV1,
        default=default_notifier_watchlist_payload,
        max_bytes=WATCHLIST_MAX_BYTES,
        unknown_keys=_unknown_notifier_watchlist_keys,
        read_schema=NotifierWatchlistReadV1,
    ),
    # Per-user index level alerts (V854). Full-replace like watchlist; the
    # dedicated PUT /api/notifications/index-alerts writes this same row
    # and carries its revision guard in the body (base_revision).
    "notifier.index_alerts": ScopeSpec(
        scope="notifier.index_alerts",
        version=1,
        schema=NotifierIndexAlertsV1,
        default=default_notifier_index_alerts_payload,
        max_bytes=INDEX_ALERTS_MAX_BYTES,
        unknown_keys=_unknown_notifier_index_alerts_keys,
        read_schema=NotifierIndexAlertsReadV1,
    ),
    # Saved Pattern Backtest combos (named pattern-combo strategies). Stored as
    # one per-user document so the generic saved-config contract (revision,
    # tolerant reads, strict writes) owns persistence without a new table or
    # migration. The Backtest page reads/writes this through /api/user-configs.
    "backtest.pattern_strategies": ScopeSpec(
        scope="backtest.pattern_strategies",
        version=1,
        schema=PatternStrategiesV1,
        default=default_pattern_strategies_payload,
        max_bytes=64 * 1024,
        unknown_keys=_unknown_pattern_strategies_keys,
    ),
}


class ConfigEnvelope(BaseModel):
    scope: str
    version: int
    saved: bool
    updated_at: Optional[str] = None
    config: dict[str, Any]
    # Absent (not null) on a clean read so the envelope has one shape per case.
    warning: Annotated[Optional[str], Field(exclude_if=lambda v: v is None)] = None


class PutConfigRequest(BaseModel):
    config: dict[str, Any]
    version: Optional[int] = None


class DeleteResponse(BaseModel):
    scope: str
    deleted: bool


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #


def _spec_or_none(scope: str) -> Optional[ScopeSpec]:
    spec = SCOPE_REGISTRY.get(scope)
    if spec is not None:
        return spec
    if TABLE_SCOPE_RE.fullmatch(scope):
        return ScopeSpec(
            scope=scope,
            version=1,
            schema=TablePrefsV1,
            default=default_table_prefs_payload,
            max_bytes=MAX_CONFIG_BYTES,
            unknown_keys=_unknown_table_keys,
            read_schema=TablePrefsReadV1,
        )
    return None


def _resolve_scope(scope: str) -> ScopeSpec:
    """The scope gate as a dependency, so it runs before the body is validated.

    An unknown scope must read as "this build has no such scope" (404) even when
    the request body is absent or malformed. A body-declared handler parameter is
    validated *before* the handler body, which turned the typo into a 422 — a code
    the frontend treats as a permanent client bug rather than a disabled feature.
    """
    spec = _spec_or_none(scope)
    if spec is None:
        raise HTTPException(status_code=404, detail="unknown_scope")
    return spec


def _iso(value: Optional[datetime]) -> Optional[str]:
    # isoformat() keeps the microseconds, which is what makes two saves in the
    # same second two distinct revisions.
    return value.isoformat() if value else None


def _as_utc(value: Optional[datetime]) -> Optional[datetime]:
    """SQLite hands back naive values; the column's contract is UTC."""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _next_revision(previous: Optional[datetime]) -> datetime:
    """A revision that advances on every write, independent of clock resolution.

    ``onupdate=func.now()`` is ``CURRENT_TIMESTAMP`` on SQLite, which has
    one-second resolution: two saves inside the same second produced the same
    ``updated_at``, so a stale tab's ``If-Match`` matched and its write won.
    Comparing against the stored value also covers a build that sets the column
    itself, or a clock that steps backwards.
    """
    prior = _as_utc(previous)
    now = _utcnow()
    if prior is not None and now <= prior:
        return prior + timedelta(microseconds=1)
    return now


def _compact_bytes(payload: dict[str, Any]) -> int:
    return len(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))


def _normalize_for_read(spec: ScopeSpec, raw: Any) -> Optional[dict[str, Any]]:
    """Best-effort coerce a stored payload; ``None`` means "unreadable"."""
    if not isinstance(raw, dict):
        return None
    cleaned = flatten_market_config(raw)

    # Item-wise sanitising, not whole-payload rejection: one stale cap tier or
    # a non-string sector must not cost the user every other filter.
    tiers = cleaned.get("capTiers")
    if isinstance(tiers, list):
        cleaned["capTiers"] = [t for t in tiers if isinstance(t, str) and t in CAP_TIERS]
    sectors = cleaned.get("sectors")
    if isinstance(sectors, list):
        cleaned["sectors"] = [s for s in sectors if isinstance(s, str)]
    themes = cleaned.get("themes")
    if isinstance(themes, list):
        cleaned["themes"] = [t for t in themes if isinstance(t, str)]
    # Same item-wise rule for the scalar Spotlight fields: wrong-type junk
    # drops to the field default instead of costing the whole payload.
    # Length bounds stay with the validators, exactly as for sectors.
    if (
        "indexId" in cleaned
        and cleaned["indexId"] is not None
        and not isinstance(cleaned["indexId"], str)
    ):
        cleaned["indexId"] = None
    if "symbolQuery" in cleaned and not isinstance(cleaned["symbolQuery"], str):
        cleaned["symbolQuery"] = ""

    try:
        return (spec.read_schema or spec.schema).model_validate(cleaned).model_dump()
    except ValidationError:
        return None


def _envelope(
    spec: ScopeSpec,
    config: dict[str, Any],
    *,
    saved: bool,
    updated_at: Optional[datetime] = None,
    warning: Optional[str] = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "scope": spec.scope,
        "version": spec.version,
        "saved": saved,
        "updated_at": _iso(_as_utc(updated_at)),
        "config": config,
    }
    if warning:
        payload["warning"] = warning
    return payload


def _get_row(db: Session, user_id: int, scope: str):
    from db.models import UserSavedConfig

    return (
        db.query(UserSavedConfig)
        .filter(
            UserSavedConfig.user_id == user_id,
            UserSavedConfig.scope == scope,
            UserSavedConfig.name == DEFAULT_SLOT,
        )
        .first()
    )


def _current_envelope(db: Session, spec: ScopeSpec, user_id: int) -> dict[str, Any]:
    """The GET envelope for a user/scope, without touching the row."""
    row = _get_row(db, user_id, spec.scope)
    if row is None:
        return _envelope(spec, spec.default(), saved=False)
    if row.version != spec.version:
        return _envelope(
            spec,
            spec.default(),
            saved=False,
            updated_at=row.updated_at,
            warning="invalid_saved_config",
        )
    normalized = _normalize_for_read(spec, row.config)
    if normalized is None:
        return _envelope(
            spec,
            spec.default(),
            saved=False,
            updated_at=row.updated_at,
            warning="invalid_saved_config",
        )
    return _envelope(spec, normalized, saved=True, updated_at=row.updated_at)


def _parse_dt(text: str) -> Optional[datetime]:
    candidate = text.strip()
    if candidate.endswith("Z"):
        candidate = candidate[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(candidate)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed


def _etag_matches(if_match: str, row) -> bool:
    """Compare a client revision against the row, tolerating ETag quoting.

    The stored revision is the whole identity of a version: two writes must never
    compare equal, so the comparison is on the exact microsecond value and never
    on a truncated (second-resolution) form.
    """
    candidate = if_match.strip()
    if candidate.startswith("W/"):
        candidate = candidate[2:].strip()
    if len(candidate) >= 2 and candidate.startswith('"') and candidate.endswith('"'):
        candidate = candidate[1:-1]

    if row is None or row.updated_at is None:
        return False
    stored = _as_utc(row.updated_at)
    if stored is None:
        return False
    if candidate == _iso(row.updated_at):
        return True
    sent = _parse_dt(candidate)
    return sent is not None and sent == stored


def _revision_clause(expected: datetime):
    """WHERE fragment matching one exact stored revision.

    Rows written by the pre-fix DB clock are second-resolution text
    ("YYYY-MM-DD HH:MM:SS"); the ORM binds the same instant as
    "...:00.000000". Accept either spelling of that exact second, but never a
    row that carries a fractional part inside it.
    """
    from db.models import UserSavedConfig

    expected_utc = _as_utc(expected) or expected
    same_revision = UserSavedConfig.updated_at == expected_utc
    if expected_utc.microsecond == 0:
        same_revision = or_(
            same_revision,
            cast(UserSavedConfig.updated_at, String)
            == expected_utc.strftime("%Y-%m-%d %H:%M:%S"),
        )
    return same_revision


def _cas_write(
    db: Session,
    *,
    user_id: int,
    scope: str,
    name: str,
    expected: datetime,
    config: dict[str, Any],
    version: int,
) -> Optional[datetime]:
    """One conditional UPDATE: compare the revision and swap the payload.

    Returns the new revision, or ``None`` when the row no longer carries
    ``expected`` (another tab saved in between). The caller owns the response
    and the commit; this helper never commits.

    This is the compare-and-swap the old read-check-write was not: the check
    and the write are the same statement, so two sessions that both read
    revision X cannot both commit.
    """
    from db.models import UserSavedConfig

    expected_utc = _as_utc(expected) or expected
    revision = _next_revision(expected_utc)
    result = db.execute(
        update(UserSavedConfig)
        .where(
            UserSavedConfig.user_id == user_id,
            UserSavedConfig.scope == scope,
            UserSavedConfig.name == name,
            _revision_clause(expected_utc),
        )
        .values(config=config, version=version, updated_at=revision)
        .execution_options(synchronize_session=False)
    )
    return revision if result.rowcount == 1 else None


def _cas_delete(
    db: Session,
    *,
    user_id: int,
    scope: str,
    name: str,
    expected: datetime,
) -> bool:
    """Conditional DELETE: remove the row only while it carries ``expected``.

    Returns False when another tab wrote (or removed) the row in between, so a
    stale tab's delete can never discard a newer save. The caller owns the
    response and the commit.
    """
    from db.models import UserSavedConfig

    result = db.execute(
        delete(UserSavedConfig)
        .where(
            UserSavedConfig.user_id == user_id,
            UserSavedConfig.scope == scope,
            UserSavedConfig.name == name,
            _revision_clause(expected),
        )
        .execution_options(synchronize_session=False)
    )
    return result.rowcount == 1


# --------------------------------------------------------------------------- #
# Routes
# --------------------------------------------------------------------------- #


@router.get("/{scope}", response_model=ConfigEnvelope, summary="Read saved config for a scope")
def get_user_config(
    scope: str,
    user=Depends(get_current_user),
    spec: ScopeSpec = Depends(_resolve_scope),
    db: Session = Depends(get_db),
) -> Any:
    """Read the saved payload for a scope, falling back to defaults."""
    return _current_envelope(db, spec, user.id)


@router.put("/{scope}", response_model=ConfigEnvelope, summary="Save config for a scope")
def put_user_config(
    scope: str,
    body: PutConfigRequest,
    if_match: Optional[str] = Header(default=None, alias="If-Match"),
    user=Depends(get_current_user),
    spec: ScopeSpec = Depends(_resolve_scope),
    db: Session = Depends(get_db),
) -> Any:
    """Upsert the saved payload for a scope (default slot only)."""
    # The scope gate is a dependency, not an in-handler check: a dependency
    # resolves before a body-shape error is raised, so an unknown scope answers
    # 404 "unknown_scope" (a disabled feature) instead of 422 (a client bug).
    # Unparseable JSON still 422s — FastAPI rejects it before any dependency runs.
    size = _compact_bytes(body.config)
    if size > spec.max_bytes:
        return JSONResponse(
            status_code=422,
            content={"detail": "config_too_large", "max_bytes": spec.max_bytes},
        )

    unknown = spec.unknown_keys(body.config)
    if unknown:
        return JSONResponse(status_code=422, content={"detail": "unknown_key", "keys": unknown})

    if body.version is not None and body.version != spec.version:
        return JSONResponse(
            status_code=422,
            content={
                "detail": "version_mismatch",
                "expected": spec.version,
                "got": body.version,
            },
        )

    try:
        normalized = spec.schema.model_validate(flatten_market_config(body.config)).model_dump()
    except ValidationError as exc:
        return JSONResponse(
            status_code=422,
            content={
                "detail": "invalid_config",
                "errors": [
                    {"loc": list(err.get("loc", ())), "msg": err.get("msg"), "type": err.get("type")}
                    for err in exc.errors()
                ],
            },
        )

    from db.models import UserSavedConfig

    row = _get_row(db, user.id, spec.scope)

    guard = if_match if if_match is not None and if_match.strip() not in ("", "*") else None
    if guard is not None and not _etag_matches(guard, row):
        return JSONResponse(
            status_code=409,
            content={
                "detail": "conflict",
                "current": _current_envelope(db, spec, user.id),
            },
        )

    if row is None:
        # Guarded writes never insert: a revision was sent, so the row was
        # expected to exist (the guard above already answered 409 otherwise).
        row = UserSavedConfig(
            user_id=user.id,
            scope=spec.scope,
            name=DEFAULT_SLOT,
            config=normalized,
            version=spec.version,
            updated_at=_next_revision(None),
        )
        # An explicit SAVEPOINT, not a bare flush: two tabs can both read "no
        # row" and both insert, and the loser must unwind only its own INSERT
        # (a session-wide rollback would discard unrelated work in flight).
        savepoint = db.begin_nested()
        db.add(row)
        try:
            db.flush()
        except IntegrityError:
            savepoint.rollback()
            row = _get_row(db, user.id, spec.scope)
            if row is None:
                raise
            row.config = normalized
            row.version = spec.version
            # The row we lost the race to may already carry a later revision;
            # recompute instead of reusing the value derived from "no row".
            row.updated_at = _next_revision(row.updated_at)
        db.commit()
        db.refresh(row)
        return _envelope(spec, normalized, saved=True, updated_at=row.updated_at)

    if guard is not None:
        # CAS, not check-then-act: the WHERE carries the revision this request
        # read, so a commit from another tab between our read and our write
        # makes rowcount 0 (409) instead of silently overwriting it.
        revision = _cas_write(
            db,
            user_id=user.id,
            scope=spec.scope,
            name=DEFAULT_SLOT,
            expected=row.updated_at,
            config=normalized,
            version=spec.version,
        )
        if revision is None:
            db.rollback()
            return JSONResponse(
                status_code=409,
                content={
                    "detail": "conflict",
                    "current": _current_envelope(db, spec, user.id),
                },
            )
        db.commit()
        return _envelope(spec, normalized, saved=True, updated_at=revision)

    row.config = normalized
    row.version = spec.version
    row.updated_at = _next_revision(row.updated_at)
    db.commit()
    db.refresh(row)
    return _envelope(spec, normalized, saved=True, updated_at=row.updated_at)


@router.delete("/{scope}", response_model=DeleteResponse, summary="Delete saved config for a scope")
def delete_user_config(
    scope: str,
    if_match: Optional[str] = Header(default=None, alias="If-Match"),
    user=Depends(get_current_user),
    spec: ScopeSpec = Depends(_resolve_scope),
    db: Session = Depends(get_db),
) -> Any:
    """Remove the saved payload for a scope. Idempotent: the goal is "no row".

    ``If-Match`` is advisory, exactly like PUT: when a revision is sent the
    delete is a compare-and-swap, so a stale tab cannot delete a newer save.
    """
    row = _get_row(db, user.id, spec.scope)
    if row is None:
        return {"scope": spec.scope, "deleted": False}

    guard = if_match if if_match is not None and if_match.strip() not in ("", "*") else None
    if guard is None:
        db.delete(row)
        db.commit()
        return {"scope": spec.scope, "deleted": True}

    if not _etag_matches(guard, row):
        return JSONResponse(
            status_code=409,
            content={
                "detail": "conflict",
                "current": _current_envelope(db, spec, user.id),
            },
        )

    # CAS, not check-then-act: the DELETE carries the revision we compared, so
    # a write from another tab between our read and our delete makes rowcount
    # 0 (409) instead of silently removing the newer save.
    if not _cas_delete(
        db,
        user_id=user.id,
        scope=spec.scope,
        name=DEFAULT_SLOT,
        expected=row.updated_at,
    ):
        db.rollback()
        return JSONResponse(
            status_code=409,
            content={
                "detail": "conflict",
                "current": _current_envelope(db, spec, user.id),
            },
        )

    db.commit()
    return {"scope": spec.scope, "deleted": True}
