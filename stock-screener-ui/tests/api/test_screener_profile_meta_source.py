"""PROFILE_META is the single source of truth for screener config filters.

Locks three things, mirroring the valuePresets generation guard:
1. The generated TS mirror is byte-for-byte reproducible from PROFILE_META.
2. Every generated filter key is accepted by the /api/screener route
   (a META/UI key the route drops would silently become a no-op filter).
3. Range filters have both <key>_min and <key>_max route params.
"""

from __future__ import annotations

import ast
import json
import subprocess
import sys
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

REPO_ROOT = Path(__file__).resolve().parents[2]
MODELS_SOURCE = REPO_ROOT / "api" / "screener_api" / "screener_models.py"
ROUTE_SOURCE = REPO_ROOT / "api_server_fastapi.py"
GENERATOR = REPO_ROOT / "scripts" / "gen_screener_profile_meta.py"
GENERATED_TS = REPO_ROOT / "src" / "api" / "screenerProfileMeta.generated.ts"

EXPECTED_META_FIELDS = {
    "section_labels",
    "section_descriptions",
    "filters",
    "default_sort",
    "score_formula",
}


def _module_assignment(path: Path, name: str) -> ast.AST:
    """Return the single top-level assignment value for ``name`` in ``path``."""
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    found = []
    for node in tree.body:
        if isinstance(node, ast.Assign):
            targets = node.targets
        elif isinstance(node, ast.AnnAssign):
            targets = [node.target]
        else:
            continue
        if any(isinstance(t, ast.Name) and t.id == name for t in targets):
            found.append(node.value)
    assert len(found) == 1, f"{path}: expected exactly one {name} assignment, got {len(found)}"
    return found[0]


def _literal(node: ast.AST, where: str):
    try:
        return ast.literal_eval(node)
    except (ValueError, TypeError, SyntaxError) as exc:
        raise AssertionError(f"non-literal value at {where}: {exc}") from exc


def _load_profile_meta() -> dict:
    node = _module_assignment(MODELS_SOURCE, "PROFILE_META")
    assert isinstance(node, ast.Dict), "PROFILE_META must be a dict literal"
    profiles = {}
    for key_node, value_node in zip(node.keys, node.values):
        profile_id = _literal(key_node, "PROFILE_META key")
        assert isinstance(value_node, ast.Dict), f"{profile_id}: profile must be a dict literal"
        fields = {}
        for fk, fv in zip(value_node.keys, value_node.values):
            fields[_literal(fk, f"{profile_id} field key")] = _literal(
                fv, f"{profile_id} field")
        assert set(fields) == EXPECTED_META_FIELDS, (
            f"{profile_id}: field set drifted: {sorted(fields)}")
        profiles[profile_id] = fields
    assert profiles, "no profiles parsed from PROFILE_META"
    return profiles


def _route_accepted_keys() -> tuple[set[str], set[str]]:
    """(query param names, profile_filters keys) declared by get_screener_data."""
    tree = ast.parse(ROUTE_SOURCE.read_text(encoding="utf-8"), filename=str(ROUTE_SOURCE))
    func = next(
        n for n in ast.walk(tree)
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == "get_screener_data"
    )
    params = {a.arg for a in func.args.args}
    assigned: set[str] = set()
    for node in ast.walk(func):
        if not isinstance(node, ast.Assign):
            continue
        for target in node.targets:
            if (
                isinstance(target, ast.Subscript)
                and isinstance(target.value, ast.Name)
                and target.value.id == "profile_filters"
                and isinstance(target.slice, ast.Constant)
                and isinstance(target.slice.value, str)
            ):
                assigned.add(target.slice.value)
    assert params and assigned, "route param/filter extraction returned empty sets"
    return params, assigned


def test_generated_ts_is_current(tmp_path: Path):
    """Regenerate into a temp file and byte-compare with the checked-in artifact."""
    target = tmp_path / "screenerProfileMeta.generated.ts"
    result = subprocess.run(
        [sys.executable, str(GENERATOR), "--out", str(target)],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr
    assert GENERATED_TS.exists(), f"generated artifact missing: {GENERATED_TS}"
    assert target.read_bytes() == GENERATED_TS.read_bytes(), (
        "screenerProfileMeta.generated.ts is stale — regenerate: "
        ".venv/bin/python scripts/gen_screener_profile_meta.py")


def test_every_generated_filter_key_is_route_accepted():
    profiles = _load_profile_meta()
    params, assigned = _route_accepted_keys()
    accepted = params | assigned
    for profile_id, meta in profiles.items():
        for flt in meta["filters"]:
            key = flt["key"]
            if flt["type"] == "range":
                for suffix in ("_min", "_max"):
                    assert f"{key}{suffix}" in params, (
                        f"{profile_id}.{key}: route param {key}{suffix} missing")
            else:
                assert key in accepted, (
                    f"{profile_id}.{key}: key not accepted by /api/screener route")


def test_generated_meta_preserves_range_and_select_shapes():
    profiles = _load_profile_meta()
    ranges = [
        (pid, f) for pid, m in profiles.items() for f in m["filters"] if f["type"] == "range"
    ]
    assert ranges, "expected at least one range filter in PROFILE_META"
    for pid, flt in ranges:
        assert len(flt["rangeDefault"]) == 2, f"{pid}.{flt['key']}: rangeDefault must be a pair"
    # Source JSON-serializability is the generator's contract (TS emit via json.dumps).
    json.dumps(profiles, ensure_ascii=False)
