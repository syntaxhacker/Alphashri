"""Guard: every declarative model class is re-exported by ``db.models``.

A model that exists only in its own module is easy to miss: callers import
from ``db.models``, so a forgotten re-export silently hides the table from
metadata consumers.  This walks the package files instead of trusting the
current ``__init__`` imports.
"""
import ast
import importlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import db.models as models  # noqa: E402

MODELS_DIR = ROOT / "db" / "models"


def _base_names(tree: ast.Module) -> set[str]:
    """Local names that refer to the declarative ``Base`` class."""
    names = {"Base"}
    for node in tree.body:
        if isinstance(node, ast.ImportFrom):
            for alias in node.names:
                if alias.name == "Base":
                    names.add(alias.asname or alias.name)
    return names


def _declarative_classes(path: Path) -> list[str]:
    """Return module-level classes that directly subclass ``Base``."""
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    base_names = _base_names(tree)
    found: list[str] = []
    for node in tree.body:
        if not isinstance(node, ast.ClassDef):
            continue
        for base in node.bases:
            is_base = isinstance(base, ast.Name) and base.id in base_names
            is_qualified_base = isinstance(base, ast.Attribute) and base.attr == "Base"
            if is_base or is_qualified_base:
                found.append(node.name)
                break
    return found


def test_all_declarative_models_are_reexported():
    exported = set(getattr(models, "__all__", ()))
    problems: list[str] = []

    for path in sorted(MODELS_DIR.glob("*.py")):
        if path.name == "__init__.py":
            continue
        module = importlib.import_module(f"db.models.{path.stem}")
        for name in _declarative_classes(path):
            if name not in exported:
                problems.append(
                    f"{path.name}:{name} is missing from db/models/__init__.py __all__"
                )
            elif not hasattr(models, name):
                problems.append(
                    f"{path.name}:{name} is listed in __all__ but not imported"
                )
            elif getattr(models, name) is not getattr(module, name):
                problems.append(
                    f"{path.name}:{name} re-exports a different class object"
                )

    assert not problems, "Declarative models not re-exported:\n" + "\n".join(problems)
