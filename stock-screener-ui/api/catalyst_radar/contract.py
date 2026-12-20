"""Response contract for the Home Monitor Catalyst Radar.

The sector list is derived from the live market snapshot: raw TradingView
sector names become selector options, and the selected sector's rows come from
the same frame. There is deliberately no hand-maintained sector or constituent
list here -- adding a sector is a data change, not a code change.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Final, Literal, Mapping, Optional

from pydantic import BaseModel, Field, model_validator

# --------------------------------------------------------------------------- #
# Taxonomies (mirrored by src/api/catalysts.ts)
# --------------------------------------------------------------------------- #

CatalystScore = Literal["high", "medium", "low"]
CatalystState = Literal["scheduled", "breaking", "confirmed", "fading"]
CatalystKind = Literal["news", "event", "positioning"]

MOVE_CONFIRM_PCT: Final[float] = 1.0
VOLUME_CONFIRM_REL: Final[float] = 1.5
BREADTH_CONFIRM_RATIO: Final[float] = 0.6
BREAKING_MAX_AGE_HOURS: Final[float] = 6.0

#: No selection means the whole market. The UI prepends this option to the
#: data-derived sector list.
DEFAULT_SECTOR: Final[str] = "all"
MARKET_SECTOR: Final[str] = "all"
MARKET_LABEL: Final[str] = "MARKET"


@dataclass(frozen=True, slots=True)
class Constituent:
    """One snapshot row promoted to a news-matchable constituent."""

    symbol: str
    name: str
    aliases: tuple[str, ...]
    sector: Optional[str] = None


# --------------------------------------------------------------------------- #
# Response models
# --------------------------------------------------------------------------- #


#: Provenance keys carried by the index strip's reserved ``meta`` block.
_STRIP_META_FIELDS: Final[tuple[str, ...]] = ("source", "as_of", "delayed")
_STRIP_META_KEY: Final[str] = "meta"


def _unset(value: Any) -> bool:
    return value is None


def _provenance() -> Any:
    """An optional provenance field: unset keys are omitted from the payload."""
    return Field(default=None, exclude_if=_unset)


class IndexQuote(BaseModel):
    """One index level plus the provenance of the feed behind it."""

    last: Optional[float] = None
    change_pct: Optional[float] = None
    # Optional for backward compatibility; an unset delayed is unknown, never
    # a live claim.
    source: Optional[str] = _provenance()
    as_of: Optional[str] = _provenance()
    delayed: Optional[bool] = _provenance()


class NamedIndexQuote(IndexQuote):
    id: str
    label: str


def _row_meta(row: Any) -> dict[str, Any]:
    """The provenance keys a strip row actually states."""
    if not isinstance(row, Mapping):
        return {}
    return {
        key: row[key] for key in _STRIP_META_FIELDS if row.get(key) is not None
    }


def _stamp_row(entry: Any, rows: Mapping[str, Any]) -> Any:
    """Copy strip-row provenance onto a named index, keeping explicit values."""
    row_id = (
        entry.get("id") if isinstance(entry, Mapping) else getattr(entry, "id", None)
    )
    meta = _row_meta(rows.get(row_id)) if isinstance(row_id, str) else {}
    if not meta:
        return entry
    if isinstance(entry, NamedIndexQuote):
        updates = {
            key: value
            for key, value in meta.items()
            if getattr(entry, key) is None
        }
        return entry.model_copy(update=updates) if updates else entry
    if isinstance(entry, Mapping):
        merged = dict(entry)
        for key, value in meta.items():
            if merged.get(key) is None:
                merged[key] = value
        return merged
    return entry


class MarketIndices(BaseModel):
    nifty: Optional[IndexQuote] = None
    sensex: Optional[IndexQuote] = None
    vix: Optional[float] = None
    indices: list[NamedIndexQuote] = Field(default_factory=list)
    source: Optional[str] = _provenance()
    as_of: Optional[str] = _provenance()
    delayed: Optional[bool] = _provenance()

    @model_validator(mode="before")
    @classmethod
    def _lift_strip_meta(cls, data: Any) -> Any:
        """Fold the strip's reserved ``meta`` block into this market block.

        ``_index_quotes`` returns quotes plus ``meta``
        (``{source, as_of, delayed, rows}``). Reading it here keeps that
        provenance in the HTTP payload instead of dropping it as an unknown
        key; without ``meta`` the fields stay unset, so the payload is
        unchanged for every existing caller.
        """
        if not isinstance(data, Mapping):
            return data
        meta = data.get(_STRIP_META_KEY)
        if not isinstance(meta, Mapping):
            return data
        lifted = dict(data)
        for key in _STRIP_META_FIELDS:
            value = meta.get(key)
            if lifted.get(key) is None and value is not None:
                lifted[key] = value
        rows = meta.get("rows")
        indices = lifted.get("indices")
        if isinstance(rows, Mapping) and isinstance(indices, list):
            lifted["indices"] = [_stamp_row(entry, rows) for entry in indices]
        return lifted


class SectorBreadth(BaseModel):
    advancing: int = Field(default=0, ge=0)
    declining: int = Field(default=0, ge=0)
    total: int = Field(default=0, ge=0)


class SectorRead(BaseModel):
    id: str = MARKET_SECTOR
    label: str = MARKET_LABEL
    change_pct: Optional[float] = None
    relative_strength_pct: Optional[float] = None
    breadth: SectorBreadth = Field(default_factory=SectorBreadth)


class SectorOption(BaseModel):
    """One data-derived value in the Monitor sector selector."""

    id: str
    label: str
    count: int = 0


class CatalystRow(BaseModel):
    """One catalyst. ``headline`` is a real article title or ``None``."""

    symbol: str
    name: Optional[str] = None
    sector: Optional[str] = None
    kind: CatalystKind
    headline: Optional[str] = None
    source: Optional[str] = None
    source_url: Optional[str] = None
    first_seen: str
    event_at: Optional[str] = None
    state: CatalystState
    score: CatalystScore
    confidence: float = Field(ge=0.0, le=1.0)
    move_pct: Optional[float] = None
    rel_volume: Optional[float] = None
    reasons: list[str] = Field(default_factory=list)
    invalidates: list[str] = Field(default_factory=list)


class CatalystCounts(BaseModel):
    high: int = 0
    medium: int = 0
    low: int = 0
    total: int = 0


class CatalystToday(BaseModel):
    """``GET /api/catalysts/today`` payload."""

    as_of: str
    market_id: str = "india"
    market: MarketIndices = Field(default_factory=MarketIndices)
    sector: SectorRead = Field(default_factory=SectorRead)
    available_sectors: list[SectorOption] = Field(default_factory=list)
    rows: list[CatalystRow] = Field(default_factory=list)
    counts: CatalystCounts = Field(default_factory=CatalystCounts)
    warnings: list[str] = Field(default_factory=list)


__all__ = [
    "BREAKING_MAX_AGE_HOURS",
    "BREADTH_CONFIRM_RATIO",
    "CatalystCounts",
    "CatalystKind",
    "CatalystRow",
    "CatalystScore",
    "CatalystState",
    "CatalystToday",
    "Constituent",
    "DEFAULT_SECTOR",
    "IndexQuote",
    "MARKET_LABEL",
    "MARKET_SECTOR",
    "MOVE_CONFIRM_PCT",
    "MarketIndices",
    "NamedIndexQuote",
    "SectorBreadth",
    "SectorOption",
    "SectorRead",
    "VOLUME_CONFIRM_REL",
]
