"""Backend <-> frontend pattern-catalog parity.

The backend detector registry (``chart_patterns.detectors.common.PATTERN_CATALOG``)
is canonical for ids, names and families: hit payloads render its names, so the
frontend static catalog (``src/config/patternCatalog.ts``) and the API fallback
list (``api/chart_patterns.py`` ``_FALLBACK_PATTERNS``) must match it verbatim.

There is no generated artifact shared between the layers, so this test parses
the TS source directly — the same source-parse parity pattern as
``tests/api/test_user_configs.py`` — instead of hardcoding a second list here.
Adding a pattern on only one side fails this test until the other side follows.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest

from chart_patterns.detectors.common import PATTERN_CATALOG

# Pure source-parse parity checks (no DB/network) — PR-tier unit tests.
pytestmark = pytest.mark.unit

ROOT = Path(__file__).resolve().parents[1]
FRONTEND_CATALOG_TS = ROOT / "src" / "config" / "patternCatalog.ts"
API_CHART_PATTERNS_PY = ROOT / "api" / "chart_patterns.py"

_ENTRY_RE = re.compile(
    r'\{\s*id:\s*"([^"]+)",\s*name:\s*"([^"]+)",\s*family:\s*"([^"]+)"\s*\}'
)


def _frontend_catalog_entries() -> dict[str, tuple[str, str]]:
    """``pattern_id -> (name, family)`` parsed from the TS catalog source."""
    text = FRONTEND_CATALOG_TS.read_text(encoding="utf-8")
    entries = _ENTRY_RE.findall(text)
    assert entries, f"no catalog entries parsed from {FRONTEND_CATALOG_TS}"
    parsed: dict[str, tuple[str, str]] = {}
    for pattern_id, name, family in entries:
        assert pattern_id not in parsed, f"duplicate catalog entry: {pattern_id}"
        parsed[pattern_id] = (name, family)
    return parsed


def _fallback_patterns() -> dict[str, dict]:
    """``pattern_id -> entry`` from ``_FALLBACK_PATTERNS`` (AST-parsed, no import)."""
    tree = ast.parse(API_CHART_PATTERNS_PY.read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(t, ast.Name) and t.id == "_FALLBACK_PATTERNS" for t in node.targets
        ):
            entries = ast.literal_eval(node.value)
            return {entry["pattern_id"]: entry for entry in entries}
    raise AssertionError("_FALLBACK_PATTERNS not found in api/chart_patterns.py")


def test_frontend_catalog_ids_match_backend_catalog():
    frontend = _frontend_catalog_entries()
    backend = set(PATTERN_CATALOG)
    assert set(frontend) == backend, (
        f"only backend={sorted(backend - set(frontend))}, "
        f"only frontend={sorted(set(frontend) - backend)}"
    )


def test_frontend_names_match_backend_per_id():
    frontend = _frontend_catalog_entries()
    mismatches = [
        f"{pid}: frontend={frontend[pid][0]!r} backend={PATTERN_CATALOG[pid][0]!r}"
        for pid in sorted(set(frontend) & set(PATTERN_CATALOG))
        if frontend[pid][0] != PATTERN_CATALOG[pid][0]
    ]
    assert not mismatches, "frontend catalog names drifted from backend:\n" + "\n".join(mismatches)


def test_frontend_families_match_backend_per_id():
    frontend = _frontend_catalog_entries()
    mismatches = [
        f"{pid}: frontend={frontend[pid][1]!r} backend={PATTERN_CATALOG[pid][1]!r}"
        for pid in sorted(set(frontend) & set(PATTERN_CATALOG))
        if frontend[pid][1] != PATTERN_CATALOG[pid][1]
    ]
    assert not mismatches, "frontend catalog families drifted from backend:\n" + "\n".join(mismatches)


def test_fallback_patterns_cover_backend_catalog():
    """Every catalog id needs a fallback entry (name/family/direction + description).

    ``_patterns_payload`` borrows descriptions from the fallback list, so a
    missing entry silently serves an empty description — and the fallback
    payload itself would omit the pattern entirely.
    """
    fallback = _fallback_patterns()
    missing = sorted(set(PATTERN_CATALOG) - set(fallback))
    assert not missing, f"catalog ids missing from _FALLBACK_PATTERNS: {missing}"
    mismatches = []
    for pid, (name, family, direction) in sorted(PATTERN_CATALOG.items()):
        entry = fallback[pid]
        if (entry["name"], entry["family"], entry["direction"]) != (name, family, direction):
            mismatches.append(
                f"{pid}: fallback={(entry['name'], entry['family'], entry['direction'])!r} "
                f"backend={(name, family, direction)!r}"
            )
        if not str(entry.get("description", "")).strip():
            mismatches.append(f"{pid}: fallback description is empty")
    assert not mismatches, "fallback entries drifted from backend catalog:\n" + "\n".join(mismatches)
