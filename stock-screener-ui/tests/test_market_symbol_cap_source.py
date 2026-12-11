"""FE/BE market-symbol cap parity guard (V56 D2).

The frontend cap ``MARKET_SYMBOL_CAP`` (``src/config/apiLimits.ts``, aliased
as ``MARKET_SYMBOLS_MAX`` in ``src/api/marketScreener.ts``) and the backend
cap ``MAX_SYMBOLS`` (``api/market_screen/snapshot.py``) are duplicate integer
literals for the same wire limit on ``GET /api/market/snapshot``. Bumping one
side alone drifts silently: a lower FE cap truncates what the panel can send,
while a lower BE cap 400s direct callers the panel would happily send.

Equality is the invariant, so this deliberately does not pin the value to 20:
a joint bump of both literals is a legitimate change, a one-sided bump is not.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

REPO_ROOT = Path(__file__).resolve().parents[1]
FE_SOURCE = REPO_ROOT / "src" / "config" / "apiLimits.ts"
BE_SOURCE = REPO_ROOT / "api" / "market_screen" / "snapshot.py"


def _parse_fe_symbol_cap(source: str) -> int:
    # Optional `export`, const/let/var, optional `: number`-style annotation,
    # and flexible spacing. The tail is anchored: after the digits only
    # whitespace, an optional `;`, and an optional `//` comment may follow
    # before end-of-line, so an expression (`20 + 5`) fails the exactly-one
    # assert instead of silently parsing as its first literal.
    matches = re.findall(
        r"^\s*(?:export\s+)?(?:const|let|var)\s+MARKET_SYMBOL_CAP"
        r"\s*(?::\s*[^=;\n]+)?=\s*(\d[\d_]*)\s*(?:;\s*)?(?://[^\n]*)?$",
        source,
        re.MULTILINE,
    )
    assert len(matches) == 1, (
        "expected exactly one MARKET_SYMBOL_CAP integer literal in "
        f"src/config/apiLimits.ts, got {len(matches)}: {matches!r}")
    return int(matches[0].replace("_", ""))


def _parse_be_max_symbols(source: str) -> int:
    # Optional `: int`-style annotation and flexible spacing. The tail is
    # anchored: after the digits only whitespace and an optional `#` comment
    # may follow before end-of-line, so an expression (`20 + 5`) or a
    # same-line second statement after `;` fails the exactly-one assert
    # instead of silently parsing as its first literal.
    matches = re.findall(
        r"^\s*MAX_SYMBOLS\s*(?::\s*[^=\n]+)?=\s*(\d[\d_]*)\s*(?:#[^\n]*)?$",
        source,
        re.MULTILINE,
    )
    assert len(matches) == 1, (
        "expected exactly one MAX_SYMBOLS integer literal in "
        f"api/market_screen/snapshot.py, got {len(matches)}: {matches!r}")
    return int(matches[0].replace("_", ""))


def test_market_symbol_cap_matches_backend_max_symbols():
    assert FE_SOURCE.exists(), f"FE cap source missing: {FE_SOURCE}"
    assert BE_SOURCE.exists(), f"BE cap source missing: {BE_SOURCE}"
    fe_cap = _parse_fe_symbol_cap(FE_SOURCE.read_text(encoding="utf-8"))
    be_cap = _parse_be_max_symbols(BE_SOURCE.read_text(encoding="utf-8"))
    assert fe_cap == be_cap, (
        f"market symbol cap drifted: FE MARKET_SYMBOL_CAP={fe_cap} "
        f"({FE_SOURCE.relative_to(REPO_ROOT)}) != BE MAX_SYMBOLS={be_cap} "
        f"({BE_SOURCE.relative_to(REPO_ROOT)}); bump both literals together "
        "— FE truncates at its cap while BE rejects callers above its cap.")


@pytest.mark.parametrize("source", [
    "export const MARKET_SYMBOL_CAP = 20;",
    "export const MARKET_SYMBOL_CAP=20; // trailing comment",
    "const MARKET_SYMBOL_CAP: number = 20;",
    "let MARKET_SYMBOL_CAP = 2_0",
    "var MARKET_SYMBOL_CAP = 20;",
    "const MARKET_SYMBOL_CAP = 20 // trailing comment without semicolon",
])
def test_fe_symbol_cap_parser_tolerated_forms(source):
    assert _parse_fe_symbol_cap(source) == 20


@pytest.mark.parametrize("source", [
    "MAX_SYMBOLS = 20",
    "MAX_SYMBOLS=20",
    "MAX_SYMBOLS: int = 20  # trailing comment",
    "MAX_SYMBOLS = 2_0  # numeric separator",
    "MAX_SYMBOLS = 20# trailing comment",
])
def test_be_max_symbols_parser_tolerated_forms(source):
    assert _parse_be_max_symbols(source) == 20


@pytest.mark.parametrize("source", [
    "export const MARKET_SYMBOL_CAP = 20 + 5;",
    "export const MARKET_SYMBOL_CAP = 20 + 5; // comment",
    "const MARKET_SYMBOL_CAP: number = 20 + 5",
    "export const MARKET_SYMBOL_CAP = 20; export const MARKET_SYMBOL_CAP = 25;",
])
def test_fe_symbol_cap_parser_rejects_non_literal_tails(source):
    with pytest.raises(AssertionError, match="exactly one MARKET_SYMBOL_CAP"):
        _parse_fe_symbol_cap(source)


@pytest.mark.parametrize("source", [
    "MAX_SYMBOLS = 20 + 5",
    "MAX_SYMBOLS: int = 20 + 5  # comment",
    "MAX_SYMBOLS = 20; MAX_SYMBOLS = 25",
])
def test_be_max_symbols_parser_rejects_non_literal_tails(source):
    with pytest.raises(AssertionError, match="exactly one MAX_SYMBOLS"):
        _parse_be_max_symbols(source)
