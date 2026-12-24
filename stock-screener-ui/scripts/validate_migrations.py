#!/usr/bin/env python3
"""
Validates Alembic migration files for chain integrity.

Checks:
1. Each migration has a valid ``revision`` and a ``down_revision`` that is a
   string, a tuple/list of strings (merge revision) or None (root)
2. Every parent revision exists and no revision id is duplicated
3. No cycles and no unreachable revisions
4. Exactly one head (merges are explicitly allowed and reported)
5. Warns about legacy filename-shaped revision ids (history cannot be
   renamed; new revisions must use opaque ids like ``ab12cd34ef56``)

Usage: python scripts/validate_migrations.py
Exit: 0 = valid, 1 = invalid
"""

import ast
import sys
from pathlib import Path


def extract_revision_info(filepath: Path) -> dict:
    with open(filepath, "r", encoding="utf-8") as f:
        content = f.read()

    try:
        tree = ast.parse(content)
    except SyntaxError as e:
        return {"file": filepath.name, "error": f"Syntax error: {e}"}

    info = {"file": filepath.name, "revision": None, "down_revision": []}

    def _value(node):
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return node.value
        if isinstance(node, (ast.Tuple, ast.List)):
            values = []
            for element in node.elts:
                if isinstance(element, ast.Constant) and isinstance(element.value, str):
                    values.append(element.value)
                else:
                    return None
            return values
        return None

    for node in ast.walk(tree):
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            target_id = node.target.id
            value = _value(node.value) if node.value is not None else None
        elif isinstance(node, ast.Assign):
            target_id = next(
                (t.id for t in node.targets if isinstance(t, ast.Name)), None
            )
            value = _value(node.value)
        else:
            continue

        if target_id == "revision" and isinstance(value, str):
            info["revision"] = value
        elif target_id == "down_revision":
            if isinstance(value, str):
                info["down_revision"] = [value]
            elif isinstance(value, list):
                info["down_revision"] = value

    return info


def looks_like_filename(value: str) -> bool:
    if not value:
        return False
    if "/" in value or "\\" in value:
        return True
    if value.endswith(".py"):
        return True
    if value.startswith("2026_") or value.startswith("2025_"):
        return True
    if "_" in value and len(value) > 25:
        return True
    return False


def validate_migrations(migrations_dir: Path) -> bool:
    errors = []
    warnings = []

    if not migrations_dir.exists():
        print(f"ERROR: Migrations directory not found: {migrations_dir}")
        return False

    migration_files = sorted(migrations_dir.glob("*.py"))
    if not migration_files:
        print(f"ERROR: No migration files found in {migrations_dir}")
        return False

    revision_map: dict[str, dict] = {}
    for py_file in migration_files:
        info = extract_revision_info(py_file)

        if "error" in info:
            errors.append(f"{info['file']}: {info['error']}")
            continue
        if not info["revision"]:
            errors.append(f"{info['file']}: missing 'revision' variable")
            continue
        if info["revision"] in revision_map:
            errors.append(
                f"Duplicate revision ID '{info['revision']}' in {info['file']} and "
                f"{revision_map[info['revision']]['file']}"
            )
            continue
        revision_map[info["revision"]] = info

    if errors:
        print("ERROR: Migration validation failed!")
        for e in errors:
            print(f"  - {e}")
        return False

    for revision, info in revision_map.items():
        for parent in info["down_revision"]:
            if parent not in revision_map:
                errors.append(
                    f"{info['file']}: down_revision '{parent}' does not exist. "
                    f"Check the parent migration's 'revision' variable, not its filename."
                )
            elif parent == revision:
                errors.append(f"{info['file']}: revision depends on itself")

    # Exactly one head; every revision must be reachable from it.
    parents = {parent for info in revision_map.values() for parent in info["down_revision"]}
    heads = [revision for revision in revision_map if revision not in parents]
    if len(heads) != 1:
        errors.append(
            "Expected exactly one head, found "
            + (", ".join(sorted(heads)) if heads else "none")
        )
    merges = sorted(
        revision for revision, info in revision_map.items()
        if len(info["down_revision"]) > 1
    )

    if heads:
        seen: set[str] = set()
        stack = list(heads)
        while stack:
            revision = stack.pop()
            if revision in seen:
                continue
            seen.add(revision)
            stack.extend(
                parent
                for parent in revision_map[revision]["down_revision"]
                if parent in revision_map
            )
        unreachable = sorted(set(revision_map) - seen)
        if unreachable:
            errors.append("Unreachable revisions (cycle?): " + ", ".join(unreachable))

    for info in revision_map.values():
        for parent in info["down_revision"]:
            if looks_like_filename(parent):
                warnings.append(
                    f"{info['file']}: down_revision '{parent}' is a legacy "
                    f"filename-shaped revision id. History cannot be renamed; "
                    f"new revisions must use opaque ids (e.g. 'ab12cd34ef56')."
                )

    if warnings:
        print("WARNING: legacy revision ids found (not fatal):")
        for w in warnings:
            print(f"  - {w}")
        print()

    if errors:
        print("ERROR: Migration validation failed!")
        for e in errors:
            print(f"  - {e}")
        return False

    print(
        f"OK: All {len(revision_map)} migrations validated successfully "
        f"({len(merges)} merge revision(s): {', '.join(merges) or 'none'})"
    )
    if warnings:
        print(f"    ({len(warnings)} warning(s) - see above)")
    return True


def main() -> int:
    script_dir = Path(__file__).parent.resolve()
    repo_root = script_dir.parent
    migrations_dir = repo_root / "db" / "migrations" / "versions"

    print(f"Validating migrations in: {migrations_dir}")
    print()

    success = validate_migrations(migrations_dir)
    return 0 if success else 1


if __name__ == "__main__":
    sys.exit(main())
