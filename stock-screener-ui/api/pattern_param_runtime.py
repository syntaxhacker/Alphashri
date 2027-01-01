"""Runtime overrides for pattern-detector parameters.

The catalog file (``pattern_params_catalog.json`` at the UI root) lists
module-level constants and the source file that defines each one.  This module
normalizes that catalog for the admin API and provides a small, focused
context manager that patches the real module globals during a preview scan and
restores their original values afterwards.

Only scalar values (``int``, ``float``, ``bool`` and ``str``) are writable.
Collection-valued catalog entries are still returned by :func:`load_catalog`
for display, but are rejected by validation/apply because silently replacing a
tuple or nested dict is not safe.
"""

from __future__ import annotations

import contextlib
import importlib
import importlib.util
import json
import math
import re
import sys
from pathlib import Path
from typing import Any, Iterator

UI_ROOT = Path(__file__).resolve().parent.parent
CATALOG_PATH = UI_ROOT / "pattern_params_catalog.json"

_SCALAR_TYPES = frozenset({"int", "float", "bool", "str"})
_NUMERIC_TYPES = frozenset({"int", "float"})

_FAMILY_LABELS = {
    "structure": "Structure (W/M)",
    "reversal": "Reversal Patterns",
    "continuation": "Continuation Patterns",
    "consolidation": "Consolidation / Bases",
    "curve_cup": "Curves, Cups & Harmonics",
    "candlestick": "Candlestick Patterns",
    "gaps": "Gap Patterns",
    "harmonic": "Harmonic Patterns",
    "common": "Common Detector Settings",
    "local_wm": "Local W/M Scanner",
    "live_ws_wm": "Live WebSocket W/M",
    "telegram_chart": "Telegram Chart",
    "quick_check": "Quick Check",
}

# Keys that are catalog metadata rather than a parameter value.
_ENTRY_META_KEYS = frozenset(
    {"value", "type", "source_file", "line", "note", "label", "min", "max", "step", "kind"}
)


def _humanize(key: str) -> str:
    text = str(key).strip("_").replace("_", " ").strip()
    return text.title() if text else str(key)


def _family_label(family: str) -> str:
    return _FAMILY_LABELS.get(family, _humanize(family))


def _repair_catalog_text(text: str) -> str:
    """Best-effort repair for a hand/LLM-generated catalog with minor typos.

    Valid catalogs never go through this path.  It fixes the two common
    generator slips seen in practice: an unterminated ``note`` string before
    the closing brace, and a closing ``)`` where the entry's ``}`` was meant.
    """
    fixed: list[str] = []
    for line in text.splitlines():
        match = re.match(r'^(\s*"[^"]+"\s*:\s*)(\{.*?)(,?)\s*$', line)
        if match:
            prefix, body, comma = match.groups()
            stripped = body.rstrip()
            if (
                stripped.count("{") > stripped.count("}")
                and stripped.endswith(")")
                and not stripped.endswith("})")
            ):
                body = stripped[:-1] + "}"
                line = prefix + body + comma
            elif body.count('"') % 2 == 1 and stripped.endswith("}"):
                idx = body.rfind("}")
                body = body[:idx] + '"' + body[idx:]
                line = prefix + body + comma
        fixed.append(line)
    repaired = "\n".join(fixed)
    # Trailing commas are not accepted by strict JSON; remove them safely.
    return re.sub(r",(\s*[}\]])", r"\1", repaired)


def _read_catalog(path: Path) -> dict[str, Any]:
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError as exc:
        raise FileNotFoundError(f"Pattern parameter catalog not found: {path}") from exc
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        try:
            data = json.loads(_repair_catalog_text(text))
        except json.JSONDecodeError as exc:
            raise ValueError(f"Invalid pattern parameter catalog: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError("Pattern parameter catalog must be a JSON object")
    return data


def _normalize_type(raw_type: Any, value: Any) -> str:
    if isinstance(raw_type, str):
        normalized = raw_type.strip().lower()
        aliases = {
            "integer": "int",
            "number": "float",
            "double": "float",
            "string": "str",
            "boolean": "bool",
            "list": "tuple",
            "array": "tuple",
            "object": "dict",
        }
        normalized = aliases.get(normalized, normalized)
        if normalized in ("int", "float", "bool", "str", "tuple", "dict"):
            return normalized
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, int):
        return "int"
    if isinstance(value, float):
        return "float"
    if isinstance(value, str):
        return "str"
    if isinstance(value, (list, tuple)):
        return "tuple"
    if isinstance(value, dict):
        return "dict"
    return "str" if value is None else type(value).__name__


def _nice_ceil(value: float) -> float:
    if value <= 0:
        return 1.0
    exponent = math.floor(math.log10(value))
    base = 10.0 ** exponent
    mantissa = value / base
    if mantissa <= 1:
        return base
    if mantissa <= 2:
        return 2.0 * base
    if mantissa <= 5:
        return 5.0 * base
    return 10.0 * base


def _infer_kind(key: str, value: Any, note: str) -> str:
    upper = key.upper()
    note_lower = (note or "").lower()
    if "SCORE" in upper or upper == "QUALITY_TIERS":
        return "score"
    if "ATR" in upper:
        return "atr"
    if "PCT" in upper or "PERCENT" in upper:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            if abs(float(value)) < 0.1:
                return "ratio"
        return "percent"
    if "SEC" in upper or "COOLDOWN" in upper:
        return "seconds"
    if isinstance(value, int) and not isinstance(value, bool):
        return "bar_count"
    if isinstance(value, float):
        ratio_tokens = (
            "RATIO",
            "FRAC",
            "MULT",
            "CONVERGE",
            "TOL",
            "R2",
            "MARGIN",
            "EPS",
        )
        if any(token in upper for token in ratio_tokens) or upper in {
            "C_MIN",
            "C_MAX",
            "_BC_MIN",
            "_BC_MAX",
        }:
            return "ratio"
        if "%" in note_lower or "percent" in note_lower:
            return "ratio" if abs(float(value)) <= 1.0 else "percent"
        return "ratio" if abs(float(value)) <= 1.0 else "number"
    return "number"


def _derive_step(value_for_step: Any, kind: str) -> float:
    magnitude = abs(float(value_for_step))
    if kind == "ratio":
        if magnitude < 0.001:
            return 0.00001
        if magnitude < 0.01:
            return 0.0001
        if magnitude < 0.1:
            return 0.001
        if magnitude < 1:
            return 0.01
        return 0.05 if magnitude < 5 else 0.1
    if kind == "percent":
        if magnitude < 1:
            return 0.01
        if magnitude < 10:
            return 0.1
        return 1.0
    if kind == "atr":
        if magnitude < 0.1:
            return 0.01
        if magnitude < 2:
            return 0.05
        if magnitude < 5:
            return 0.1
        return 0.5
    if kind == "score":
        return 1.0
    if magnitude == 0:
        return 0.01
    if magnitude < 0.01:
        return 0.0001
    if magnitude < 1:
        return 0.01
    if magnitude < 10:
        return 0.1
    return 1.0


def _derive_bounds(
    key: str,
    value: Any,
    param_type: str,
    note: str,
    entry: dict[str, Any],
) -> tuple[Any, Any, Any]:
    if param_type not in _NUMERIC_TYPES or isinstance(value, bool):
        return None, None, None
    if not isinstance(value, (int, float)) or not math.isfinite(float(value)):
        return None, None, None

    current = int(value) if param_type == "int" else float(value)
    kind = entry.get("kind")
    if not isinstance(kind, str) or not kind:
        kind = _infer_kind(key, current, note)
    is_int = param_type == "int"

    if kind == "score":
        lower, upper = 0, 100
        step = 1
    elif kind == "percent":
        lower = 0.0
        upper = max(100.0, _nice_ceil(max(current * 1.25, 1.0)))
        step = _derive_step(current, kind)
    elif kind == "atr":
        lower = 0.0
        upper = 10.0 if abs(current) <= 5.0 else _nice_ceil(abs(current) * 2.0)
        step = _derive_step(current, kind)
    elif kind == "ratio":
        lower = 0.0
        if abs(current) <= 1.0:
            upper = 1.0
        else:
            upper = max(2.0, _nice_ceil(abs(current) * 2.0))
        step = _derive_step(current, kind)
    elif kind == "seconds":
        lower = 0.0
        upper = max(60.0, _nice_ceil(abs(current) * 4.0))
        step = 1.0
    elif kind == "bar_count" or is_int:
        lower = 0
        upper = int(_nice_ceil(max(abs(float(current)) * 4.0, 50.0)))
        step = 1
    else:
        lower = 0.0 if current >= 0 else -_nice_ceil(abs(current) * 2.0)
        upper = _nice_ceil(max(abs(current) * 2.0, 1.0))
        step = _derive_step(current, kind)

    if current < lower:
        lower = current if is_int else float(math.floor(current * 100.0) / 100.0)
        if lower > current:
            lower = current
    if current > upper:
        upper = _nice_ceil(abs(current) * 1.5)
    if step <= 0:
        step = 1 if is_int else 0.01

    if is_int:
        lower = int(math.floor(lower))
        upper = int(math.ceil(upper))
        step = max(1, int(round(step)))
    else:
        lower = float(lower)
        upper = float(upper)
        step = float(step)

    # Explicit catalog metadata always wins when present and valid.
    for raw_key, target in (("min", "lower"), ("max", "upper"), ("step", "step")):
        raw = entry.get(raw_key)
        if raw is None or isinstance(raw, bool):
            continue
        try:
            parsed = float(raw)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(parsed):
            continue
        if is_int and raw_key != "step":
            parsed = int(parsed) if parsed.is_integer() else parsed
        if raw_key == "min":
            lower = parsed
        elif raw_key == "max":
            upper = parsed
        elif parsed > 0:
            step = max(1, int(parsed)) if is_int else parsed

    return lower, upper, step


def _normalize_family(
    family: str,
    raw_family: Any,
) -> dict[str, Any]:
    if not isinstance(raw_family, dict):
        raw_family = {}
    family_source_file = None
    for raw in raw_family.values():
        if isinstance(raw, dict) and isinstance(raw.get("source_file"), str):
            family_source_file = raw["source_file"]
            break

    params: dict[str, Any] = {}
    for key, entry in raw_family.items():
        if not isinstance(entry, dict):
            entry = {"value": entry}

        has_metadata = any(meta in entry for meta in _ENTRY_META_KEYS)
        if "value" in entry:
            current = entry.get("value")
        elif has_metadata:
            current = None
        else:
            # e.g. QUALITY_TIERS is stored directly as the mapping value.
            current = dict(entry)

        source_file = entry.get("source_file") or family_source_file
        if isinstance(source_file, str):
            source_file = source_file.replace("\\", "/")
        param_type = _normalize_type(entry.get("type"), current)
        note = entry.get("note")
        label = entry.get("label") or (note if isinstance(note, str) else None)
        if not label:
            label = _humanize(key)
        lower, upper, step = _derive_bounds(
            key,
            current,
            param_type,
            note if isinstance(note, str) else "",
            entry,
        )
        params[key] = {
            "label": label,
            "current": current,
            "type": param_type,
            "min": lower,
            "max": upper,
            "step": step,
            "source_file": source_file,
        }

    return {
        "label": _family_label(family),
        "params": params,
    }


def load_catalog() -> dict[str, Any]:
    """Read and normalize ``pattern_params_catalog.json`` for the admin API."""
    raw = _read_catalog(CATALOG_PATH)
    return {
        str(family): _normalize_family(str(family), family_def)
        for family, family_def in raw.items()
    }


def _validate_value(
    family: str,
    key: str,
    spec: dict[str, Any],
    value: Any,
) -> tuple[bool, Any, str]:
    expected = str(spec.get("type", "")).strip().lower()
    if expected not in _SCALAR_TYPES:
        return (
            False,
            None,
            f"{family}.{key} has non-scalar type {expected or 'unknown'!r} and cannot be overridden",
        )

    if expected == "bool":
        if not isinstance(value, bool):
            return False, None, f"{family}.{key} expects bool, got {type(value).__name__}"
        return True, value, ""

    if expected == "int":
        if isinstance(value, bool) or not isinstance(value, int):
            return False, None, f"{family}.{key} expects int, got {type(value).__name__}"
        normalized: Any = int(value)
    elif expected == "float":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return False, None, f"{family}.{key} expects float, got {type(value).__name__}"
        normalized = float(value)
        if not math.isfinite(normalized):
            return False, None, f"{family}.{key} must be a finite number"
    else:  # str
        if not isinstance(value, str):
            return False, None, f"{family}.{key} expects str, got {type(value).__name__}"
        normalized = value

    if expected in _NUMERIC_TYPES:
        lower = spec.get("min")
        upper = spec.get("max")
        if isinstance(lower, (int, float)) and not isinstance(lower, bool):
            if normalized < lower:
                return False, None, f"{family}.{key} value {normalized} is below minimum {lower}"
        if isinstance(upper, (int, float)) and not isinstance(upper, bool):
            if normalized > upper:
                return False, None, f"{family}.{key} value {normalized} is above maximum {upper}"

    return True, normalized, ""


def validate_overrides(
    overrides: dict[str, dict[str, Any]],
    catalog: dict[str, Any],
) -> tuple[bool, str]:
    """Validate override keys, scalar types, and numeric bounds.

    Returns ``(ok, message)`` where ``message`` is empty on success.
    """
    if not isinstance(overrides, dict):
        return False, "overrides must be a dict of {family: {param: value}}"
    if not isinstance(catalog, dict):
        return False, "catalog must be a dict"

    for family, family_overrides in overrides.items():
        if not isinstance(family, str) or family not in catalog:
            return False, f"Unknown parameter family: {family!r}"
        if not isinstance(family_overrides, dict):
            return False, f"Overrides for family {family!r} must be a dict"
        family_def = catalog[family]
        params = family_def.get("params") if isinstance(family_def, dict) else None
        if not isinstance(params, dict):
            return False, f"Catalog family {family!r} has no params"
        for key, value in family_overrides.items():
            if not isinstance(key, str) or key not in params:
                return False, f"Unknown parameter: {family}.{key}"
            spec = params[key]
            if not isinstance(spec, dict):
                return False, f"Invalid catalog entry for {family}.{key}"
            ok, _normalized, message = _validate_value(family, key, spec, value)
            if not ok:
                return False, message
    return True, ""


def _resolve_source_path(source_file: str) -> Path:
    if not isinstance(source_file, str) or not source_file.strip():
        raise ValueError(f"Invalid source_file: {source_file!r}")
    candidate = Path(source_file)
    if not candidate.is_absolute():
        candidate = UI_ROOT / candidate
        if not candidate.exists():
            raw = Path(source_file)
            if raw.parts and raw.parts[0] == UI_ROOT.name:
                alt = UI_ROOT.joinpath(*raw.parts[1:])
                if alt.exists():
                    candidate = alt
    resolved = candidate.resolve()
    if not resolved.is_file():
        raise ValueError(f"Source module not found for pattern parameter: {source_file}")
    return resolved


def _add_sys_path(path: Path) -> bool:
    text = str(path)
    if text in sys.path:
        return False
    sys.path.insert(0, text)
    return True


def _remove_sys_path(path: Path, added: bool) -> None:
    if not added:
        return
    text = str(path)
    try:
        sys.path.remove(text)
    except ValueError:
        pass


def _find_loaded_module(path: Path) -> Any | None:
    target = path.resolve()
    for module in list(sys.modules.values()):
        module_file = getattr(module, "__file__", None)
        if not module_file:
            continue
        try:
            if Path(module_file).resolve() == target:
                return module
        except (OSError, ValueError):
            continue
    return None


def _load_source_module(source_file: str) -> Any:
    target = _resolve_source_path(source_file)
    loaded = _find_loaded_module(target)
    if loaded is not None:
        return loaded

    ui_root = UI_ROOT.resolve()
    rel_parts: tuple[str, ...] | None = None
    try:
        rel = target.relative_to(ui_root)
        rel_parts = tuple(rel.with_suffix("").parts)
    except ValueError:
        rel_parts = None

    if rel_parts:
        parents_are_packages = all(
            (ui_root.joinpath(*rel_parts[:depth]) / "__init__.py").is_file()
            for depth in range(1, len(rel_parts))
        )
        if parents_are_packages:
            module_name = ".".join(rel_parts)
            added = _add_sys_path(ui_root)
            try:
                return importlib.import_module(module_name)
            except Exception as exc:
                raise ValueError(f"Unable to import {source_file}: {exc}") from exc
            finally:
                _remove_sys_path(ui_root, added)

    stem = target.stem
    existing = sys.modules.get(stem)
    if existing is not None:
        existing_file = getattr(existing, "__file__", None)
        try:
            same = bool(existing_file) and Path(existing_file).resolve() == target
        except (OSError, ValueError):
            same = False
        if same:
            return existing
        module_name = f"_pattern_params_{stem}_{abs(hash(str(target)))}"
    else:
        module_name = stem

    added = _add_sys_path(target.parent)
    try:
        spec = importlib.util.spec_from_file_location(module_name, str(target))
        if spec is None or spec.loader is None:
            raise ValueError(f"Unable to create module spec for {source_file}")
        module = importlib.util.module_from_spec(spec)
        sys.modules[module_name] = module
        try:
            spec.loader.exec_module(module)
        except Exception as exc:
            sys.modules.pop(module_name, None)
            raise ValueError(f"Unable to load {source_file}: {exc}") from exc
        return module
    finally:
        _remove_sys_path(target.parent, added)


@contextlib.contextmanager
def apply_overrides(
    overrides: dict[str, dict[str, Any]],
) -> Iterator[dict[str, dict[str, Any]]]:
    """Temporarily patch module-level constants for the requested overrides.

    Yields the normalized applied overrides.  Original values are restored on
    normal exit, on an exception raised inside the ``with`` block, and if
    applying the patch set fails partway through.
    """
    catalog = load_catalog()
    ok, message = validate_overrides(overrides, catalog)
    if not ok:
        raise ValueError(message)

    patches: list[tuple[Any, str, Any, Any]] = []
    applied: dict[str, dict[str, Any]] = {}
    try:
        for family, family_overrides in overrides.items():
            params = catalog[family]["params"]
            for key, value in family_overrides.items():
                spec = params[key]
                ok, normalized, message = _validate_value(family, key, spec, value)
                if not ok:
                    raise ValueError(message)
                source_file = spec.get("source_file")
                module = _load_source_module(source_file)
                if not hasattr(module, key):
                    raise ValueError(
                        f"Parameter {family}.{key} not found in module {source_file}"
                    )
                patches.append((module, key, getattr(module, key), normalized))
                applied.setdefault(family, {})[key] = normalized

        for module, key, _original, new_value in patches:
            setattr(module, key, new_value)

        yield applied
    finally:
        for module, key, original, _new_value in reversed(patches):
            setattr(module, key, original)
