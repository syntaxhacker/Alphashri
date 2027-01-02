"""Exactness checks for the pattern parameter catalog.

The admin screen reads ``pattern_params_catalog.json`` and must never display
stale or dummy values.  These unit tests compare every catalog entry that
points at a source file against the live module constant in that file, check
that all key pattern families are covered, and verify that the cross-module
``MIN_DEPTH_ATR`` conflict is documented.

The tests are offline and intentionally lightweight.
"""

from __future__ import annotations

import importlib
import importlib.util
import json
import math
import re
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

UI_ROOT = Path(__file__).resolve().parents[1]
CATALOG_PATH = UI_ROOT / "pattern_params_catalog.json"
AUDIT_PATH = UI_ROOT / "docs" / "admin-pattern-parameters-audit.md"
ADMIN_PARAMS_PATH = UI_ROOT / "api" / "admin_pattern_params.py"

SOURCE_PREFIXES = ("chart_patterns/", "reports/today-w-patterns/")

# Families that must be present in the catalog for the admin screen to cover
# every pattern family shipped in the UI.
REQUIRED_FAMILIES = (
    "structure",
    "reversal",
    "continuation",
    "consolidation",
    "curve_cup",
    "candlestick",
    "gaps",
    "harmonic",
    "local_wm",
    "live_ws_wm",
    "telegram_chart",
    "quick_check",
)

REQUIRED_PARAMS = {
    # W/M structure
    "structure": ("MIN_GAP_BARS", "MIN_DEPTH_ATR", "TIGHT_DEPTH_ATR", "EDGE_MARGIN_ATR"),
    # PRE watch lane
    "live_ws_wm": (
        "PRE_LOOKBACK_BARS",
        "PRE_SIM_TOL",
        "PRE_DEPTH_ATR",
        "PRE_APPROACH_ATR",
        "PRE_FLIP_BUFFER_ATR",
        "PRE_COOLDOWN_SEC",
        "POST_SIGNAL_PRE_QUIET_SEC",
    ),
    # Structure / pattern families
    "reversal": ("LOOKBACK", "MIN_DEPTH_ATR", "WEDGE_WINDOWS"),
    "continuation": ("LOOKBACK", "WINDOWS", "PENNANT_FLAGS"),
    "consolidation": ("WINDOWS", "MAX_WINDOW_BARS", "RANGE_MAX"),
    "curve_cup": ("LOOKBACK",),
    "candlestick": ("MIN_BARS", "LOOKBACK", "SHADOW_MULT"),
    "gaps": ("LOOKBACK", "ISLAND_MAX_BARS", "EXHAUST_MIN_MOVE"),
    "harmonic": ("LOOKBACK", "MIN_BARS", "C_MIN", "C_MAX"),
    # Local W/M quality tiers
    "local_wm": ("QUALITY_TIERS", "_PAIR_SPAN_CAP", "_SIM_MAX_PCT", "_MIN_SIDE_FRAC"),
    # Telegram chart geometry
    "telegram_chart": (
        "FORWARD_CONTEXT",
        "COMPACT_LOOKBACK",
        "COMPACT_MAX_SPAN",
        "SWING_RADIUS",
        "MIN_PIVOT_GAP",
    ),
    # Quick-check quality settings
    "quick_check": ("QUALITY_SETTINGS", "GEOMETRY_MIN_DEPTH_ATR"),
}

_ENTRY_RE = re.compile(
    r'^\s*"(?P<name>[^"]+)":\s*\{\s*"value":\s*(?P<value>.+?),\s*'
    r'"type":\s*"(?P<type>[^"]*)"(?P<rest>.*)$'
)
_SOURCE_RE = re.compile(r'"source_file":\s*"([^"]+)"')
_FAMILY_RE = re.compile(r'^\s*"([^"]+)":\s*\{\s*$')


def _lenient_catalog(raw: str) -> tuple[dict, str | None]:
    """Return ``(catalog, json_error)``.

    A strict parse is always attempted first.  If the catalog has a JSON syntax
    error, a line-oriented fallback still extracts source-backed entries so the
    exactness test can report *all* stale values alongside the syntax failure
    instead of aborting collection.
    """
    try:
        return json.loads(raw), None
    except json.JSONDecodeError as exc:
        error = f"line {exc.lineno} col {exc.colno}: {exc.msg}"

    fallback: dict[str, dict] = {}
    family: str | None = None
    for line in raw.splitlines():
        family_match = _FAMILY_RE.match(line)
        if family_match:
            family = family_match.group(1)
            fallback.setdefault(family, {})
            continue
        entry_match = _ENTRY_RE.match(line)
        if not entry_match or family is None:
            continue
        try:
            value = json.loads(entry_match.group("value"))
        except json.JSONDecodeError:
            continue
        entry = {
            "value": value,
            "type": entry_match.group("type"),
        }
        source_match = _SOURCE_RE.search(entry_match.group("rest"))
        if source_match:
            entry["source_file"] = source_match.group(1)
        fallback[family][entry_match.group("name")] = entry
    return fallback, error


def _load_catalog() -> tuple[dict, str | None, str]:
    raw = CATALOG_PATH.read_text(encoding="utf-8")
    catalog, error = _lenient_catalog(raw)
    return catalog, error, raw


_MODULE_CACHE: dict[str, object] = {}


def _import_source_module(source_file: str):
    """Import a catalog ``source_file`` exactly as the live codebase sees it."""
    if source_file in _MODULE_CACHE:
        return _MODULE_CACHE[source_file]

    path = UI_ROOT / source_file
    if not path.exists():
        raise FileNotFoundError(f"catalog source file does not exist: {source_file}")

    ui_root_str = str(UI_ROOT)
    if ui_root_str not in sys.path:
        sys.path.insert(0, ui_root_str)

    if source_file.startswith("chart_patterns/"):
        module_name = source_file[: -len(".py")].replace("/", ".")
        module = importlib.import_module(module_name)
    else:
        module_name = "_pattern_catalog_check_" + re.sub(r"\W+", "_", source_file)
        spec = importlib.util.spec_from_file_location(module_name, path)
        if spec is None or spec.loader is None:
            raise ImportError(f"cannot create import spec for {source_file}")
        module = importlib.util.module_from_spec(spec)
        sys.modules[module_name] = module
        spec.loader.exec_module(module)

    _MODULE_CACHE[source_file] = module
    return module


def _values_equal(expected, actual) -> bool:
    """Compare catalog JSON values with live Python constants."""
    if isinstance(expected, bool) or isinstance(actual, bool):
        return expected is actual

    if isinstance(expected, (int, float)) and isinstance(actual, (int, float)):
        if isinstance(expected, float) or isinstance(actual, float):
            return math.isclose(
                float(actual), float(expected), rel_tol=1e-9, abs_tol=1e-12
            )
        return expected == actual

    if isinstance(expected, (list, tuple)) and isinstance(actual, (list, tuple)):
        return len(expected) == len(actual) and all(
            _values_equal(e, a) for e, a in zip(expected, actual)
        )

    if isinstance(expected, dict) and isinstance(actual, dict):
        return expected.keys() == actual.keys() and all(
            _values_equal(expected[key], actual[key]) for key in expected
        )

    return expected == actual


def test_catalog_file_is_valid_json():
    raw = CATALOG_PATH.read_text(encoding="utf-8")
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        pytest.fail(
            f"pattern_params_catalog.json is not valid JSON at "
            f"line {exc.lineno}, column {exc.colno}: {exc.msg}"
        )
    assert isinstance(parsed, dict) and parsed, "catalog must be a non-empty object"


def test_catalog_entries_match_live_module_constants():
    catalog, _error, _raw = _load_catalog()

    checked = 0
    mismatches: list[str] = []

    for family, entries in catalog.items():
        if not isinstance(entries, dict):
            continue
        for param_name, entry in entries.items():
            if not isinstance(entry, dict) or "value" not in entry:
                continue
            source_file = entry.get("source_file")
            if not source_file or not source_file.startswith(SOURCE_PREFIXES):
                continue

            checked += 1
            try:
                module = _import_source_module(source_file)
            except Exception as exc:  # noqa: BLE001 - report every broken source
                mismatches.append(
                    f"[{family}.{param_name}] {source_file}: import failed: "
                    f"{type(exc).__name__}: {exc}"
                )
                continue

            if not hasattr(module, param_name):
                mismatches.append(
                    f"[{family}.{param_name}] {source_file}: live module has no "
                    f"constant {param_name!r} (catalog={entry['value']!r})"
                )
                continue

            live_value = getattr(module, param_name)
            if not _values_equal(entry["value"], live_value):
                mismatches.append(
                    f"[{family}.{param_name}] {source_file}: catalog="
                    f"{entry['value']!r} != live={live_value!r}"
                )

    assert checked > 0, "no source-backed catalog entries were checked"
    if mismatches:
        pytest.fail(
            f"{len(mismatches)} stale/mismatched catalog entries "
            f"(of {checked} checked):\n" + "\n".join(mismatches)
        )


def test_catalog_covers_key_families():
    catalog, _error, raw = _load_catalog()

    missing: list[str] = []
    for family in REQUIRED_FAMILIES:
        entries = catalog.get(family)
        if not isinstance(entries, dict) or not entries:
            # Fallback parser cannot parse multi-line nested literals such as
            # QUALITY_TIERS; fall back to a raw-text presence check for coverage.
            if not re.search(rf'"{re.escape(family)}"\s*:\s*\{{', raw):
                missing.append(f"missing family: {family}")
            continue

        for param in REQUIRED_PARAMS.get(family, ()):
            if param not in entries:
                missing.append(f"missing parameter: {family}.{param}")

    # local_wm quality tiers must include the full A+..D ladder.
    for grade in ("A+", "A", "B", "C", "D"):
        if not re.search(rf'"{re.escape(grade)}"\s*:\s*\{{', raw):
            missing.append(f"missing local_wm.QUALITY_TIERS grade: {grade}")
    for tier in ("PLATINUM", "GOLD", "STANDARD", "WEAK", "REJECT"):
        if f'"{tier}"' not in raw:
            missing.append(f"missing local_wm quality tier: {tier}")

    # PRE lane, telegram geometry and quick_check quality keys must be present.
    for key in REQUIRED_PARAMS["live_ws_wm"] + REQUIRED_PARAMS["telegram_chart"] + REQUIRED_PARAMS["quick_check"]:
        if f'"{key}"' not in raw:
            missing.append(f"missing key in catalog text: {key}")

    if missing:
        pytest.fail("catalog coverage gaps:\n" + "\n".join(sorted(set(missing))))


def test_min_depth_atr_conflict_is_documented():
    catalog, _error, raw = _load_catalog()

    # The catalog should contain the per-module MIN_DEPTH_ATR constants so the
    # admin screen shows each module's actual value rather than a single value.
    found: dict[str, object] = {}
    for family, entries in catalog.items():
        if not isinstance(entries, dict):
            continue
        entry = entries.get("MIN_DEPTH_ATR")
        if isinstance(entry, dict) and "value" in entry:
            found[f"{family}:{entry.get('source_file', '?')}"] = entry["value"]

    if len(found) >= 2:
        distinct = {round(float(v), 9) for v in found.values() if isinstance(v, (int, float))}
        assert len(distinct) >= 2, (
            f"expected differing MIN_DEPTH_ATR values across modules, got {found}"
        )

    audit_text = AUDIT_PATH.read_text(encoding="utf-8") if AUDIT_PATH.exists() else ""
    # Retain the existing alternate documentation surfaces as defense-in-depth,
    # while requiring the tracked audit itself below for CI-safe coverage.
    tracked_notes = ADMIN_PARAMS_PATH.read_text(encoding="utf-8")
    notes_text = " ".join(
        str(entry.get("note", ""))
        for entries in catalog.values()
        if isinstance(entries, dict)
        for entry in entries.values()
        if isinstance(entry, dict)
    )

    def _documents_conflict(text: str) -> bool:
        return (
            "MIN_DEPTH_ATR" in text
            and re.search(r"conflict|inconsistent", text, re.IGNORECASE) is not None
            and all(
                module in text
                for module in ("structure.py", "reversal.py", "live_ws_wm.py", "quick_check.py")
            )
            and all(value in text for value in ("0.3", "0.5", "1.0"))
        )

    documented = _documents_conflict(audit_text) or _documents_conflict(tracked_notes)
    catalog_documented = (
        "MIN_DEPTH_ATR" in raw
        and "MIN_DEPTH_ATR" in notes_text
        and re.search(r"conflict|inconsistent", notes_text + raw, re.IGNORECASE) is not None
    )

    assert documented or catalog_documented, (
        "MIN_DEPTH_ATR cross-module conflict is not documented in "
        f"{AUDIT_PATH.relative_to(UI_ROOT)}, {ADMIN_PARAMS_PATH.relative_to(UI_ROOT)} "
        "or catalog notes"
    )
    # The tracked audit must pass on its own; an alternate docstring or catalog
    # note must not hide a missing/stale audit in a clean CI checkout.
    assert _documents_conflict(audit_text), (
        "MIN_DEPTH_ATR cross-module conflict is not fully documented in "
        f"{AUDIT_PATH.relative_to(UI_ROOT)}"
    )


def test_chart_context_geometry_is_documented_and_current():
    source_path = UI_ROOT / "reports" / "today-w-patterns" / "telegram_chart.py"
    doc_paths = (UI_ROOT / "docs" / "admin-pattern-parameters.md", AUDIT_PATH)
    formulas = (
        "vis_lo = max(0, min(shape['l'], shape['b1']) - 43)",
        "vis_hi = min(len(frame) - 1, max(dec_idx, shape['r']) + FORWARD_CONTEXT + 40)",
        "vis_lo = max(0, dec_idx - COMPACT_LOOKBACK - 40)",
        "vis_hi = min(len(frame) - 1, dec_idx + FORWARD_CONTEXT + 40)",
    )

    def normalized(text: str) -> str:
        return re.sub(r"\s+", "", text)

    source_text = source_path.read_text(encoding="utf-8")
    for formula in formulas:
        assert normalized(formula) in normalized(source_text), (
            f"current telegram_chart.py lost chart-context formula: {formula}"
        )

    for path in doc_paths:
        text = path.read_text(encoding="utf-8")
        for formula in formulas:
            assert normalized(formula) in normalized(text), (
                f"{path.relative_to(UI_ROOT)} missing chart-context formula: {formula}"
            )
        assert "40 extra bars per side" in text
        assert "FORWARD_CONTEXT = 6" in text
        assert "not the total rendered forward context" in text
