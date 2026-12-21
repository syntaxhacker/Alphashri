"""Contract tests for the catalyst index strip's provenance fields.

``_index_quotes`` attaches a reserved ``meta`` block
(``{source, as_of, delayed, rows}``) to the USA strip. These tests pin the
contract seam that serializes it: every field is optional (old payloads keep
working), an absent delay is unknown rather than live, and per-row provenance
lands on the matching ``NamedIndexQuote``.
"""

from __future__ import annotations

import pytest

from api.catalyst_radar.contract import (
    CatalystToday,
    IndexQuote,
    MarketIndices,
    NamedIndexQuote,
)

pytestmark = pytest.mark.unit

AS_OF = "2026-12-20T14:45:00+05:30"


def _strip() -> dict:
    """The shape ``_index_quotes`` returns for America, plus its meta block."""
    return {
        "spx": IndexQuote(last=7100.0, change_pct=0.4),
        "ndx": IndexQuote(last=25800.0, change_pct=-0.1),
        "vix": 25.5,
        "meta": {
            "source": "mixed",
            "as_of": AS_OF,
            "delayed": True,
            "rows": {
                "spx": {
                    "source": "upstox_global",
                    "as_of": AS_OF,
                    "delayed": True,
                },
                "ndx": {"source": "yahoo", "as_of": AS_OF, "delayed": True},
                "vix": {"source": "yahoo", "as_of": AS_OF, "delayed": True},
            },
        },
    }


def _indices() -> list[NamedIndexQuote]:
    return [
        NamedIndexQuote(id="spx", label="S&P 500", last=7100.0, change_pct=0.4),
        NamedIndexQuote(id="ndx", label="NASDAQ 100", last=25800.0, change_pct=-0.1),
    ]


def test_index_quote_provenance_is_optional_and_round_trips():
    bare = IndexQuote(last=1.0)
    assert bare.source is None
    assert bare.as_of is None
    assert bare.delayed is None

    labelled = IndexQuote(
        last=1.0, source="yahoo", as_of=AS_OF, delayed=True
    )
    assert labelled.model_dump() == {
        "last": 1.0,
        "change_pct": None,
        "source": "yahoo",
        "as_of": AS_OF,
        "delayed": True,
    }


def test_market_indices_keeps_the_strip_and_per_row_provenance():
    market = MarketIndices.model_validate({**_strip(), "indices": _indices()})

    assert market.source == "mixed"
    assert market.as_of == AS_OF
    assert market.delayed is True
    assert market.nifty is None
    assert market.vix == 25.5
    assert [entry.source for entry in market.indices] == [
        "upstox_global",
        "yahoo",
    ]
    assert all(entry.delayed is True for entry in market.indices)


def test_market_indices_without_meta_is_unchanged_and_never_live():
    market = MarketIndices(
        nifty=IndexQuote(last=25304.2, change_pct=0.3),
        indices=[NamedIndexQuote(id="nifty", label="NIFTY", last=25304.2)],
    )

    assert market.source is None
    assert market.as_of is None
    assert market.delayed is None
    assert market.model_dump(exclude_none=True) == {
        "nifty": {"last": 25304.2, "change_pct": 0.3},
        "indices": [{"id": "nifty", "label": "NIFTY", "last": 25304.2}],
    }


def test_unknown_delay_stays_unknown_instead_of_false():
    market = MarketIndices.model_validate(
        {"meta": {"source": "upstox_global", "as_of": AS_OF}, "indices": _indices()}
    )

    assert market.source == "upstox_global"
    assert market.delayed is None
    # No row delay either: the chip rule treats the omission as delayed.
    assert all(entry.delayed is None for entry in market.indices)


def test_explicit_row_values_win_over_the_strip_meta():
    market = MarketIndices.model_validate(
        {
            "meta": {
                "source": "mixed",
                "delayed": True,
                "rows": {"spx": {"source": "yahoo", "delayed": True}},
            },
            "indices": [
                NamedIndexQuote(id="spx", label="S&P 500", source="upstox_global"),
            ],
        }
    )

    assert market.indices[0].source == "upstox_global"
    assert market.indices[0].delayed is True


def test_catalyst_today_serializes_the_market_provenance():
    market = MarketIndices.model_validate({**_strip(), "indices": _indices()})
    payload = CatalystToday(as_of=AS_OF, market_id="america", market=market)
    dumped = payload.model_dump()

    assert dumped["market"]["source"] == "mixed"
    assert dumped["market"]["as_of"] == AS_OF
    assert dumped["market"]["delayed"] is True
    assert dumped["market"]["indices"][0]["source"] == "upstox_global"
