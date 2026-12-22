#!/usr/bin/env python3
"""One command for the backend perf benches: run, tabulate, verify signatures.

Run from ``stock-screener-ui`` with the task venv::

    PYTHONPATH=. <venv>/bin/python scripts/perf/run_backend_benches.py

Each bench writes its JSON under
``/workspaces/test-rag/.agent-artifacts/<task>/perf/`` in Codespaces (task from
``ALPHASHRI_TASK``, default ``perf-data-caching``) or a fresh temp dir
otherwise. The runner prints ``bench | case | min ms`` and exits non-zero when
a bench crashes OR a deterministic signature differs from the recorded
baseline in ``perf/<bench>-baseline.json`` (benches without a recorded
baseline are run and tabulated but cannot fail on signature).

Benches are offline and never touch ``db/alphashri.db``. ``--only`` limits the
run; ``--reps`` shrinks the timing loops for a smoke pass.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

HERE = Path(__file__).resolve()
UI_ROOT = HERE.parent.parent.parent
PERF_DIR = UI_ROOT / "perf"
PYTHON = sys.executable


@dataclass
class BenchSpec:
    name: str
    script: str
    args: list[str]
    #: Recorded baseline under perf/, when one exists.
    baseline: str | None = None
    #: Case rows (name, min ms or None) for the table.
    cases: Callable[[dict], list[tuple[str, float | None]]] = lambda _doc: []
    #: Deterministic signature compared against the baseline.
    signature: Callable[[dict], Any] = lambda _doc: None
    #: JSON is written by the bench via --out (otherwise stdout is captured).
    json_out: bool = True


def _json_cases(doc: dict, section: str = "cases") -> list[tuple[str, float | None]]:
    rows = []
    for group in (section, "tail", "engines"):
        block = doc.get(group)
        if isinstance(block, dict):
            for case, value in block.items():
                ms = value.get("min_ms") if isinstance(value, dict) else None
                rows.append((f"{group}.{case}" if group != section else case, ms))
    return rows


def _jsonl_signature(doc: dict) -> dict:
    """Rows per case/tail window. The append case grows one line per warmup+rep
    (by construction), so it is normalised back to the base row count to keep
    the signature independent of ``--reps``."""
    sig: dict[str, Any] = {}
    for case, value in (doc.get("cases") or {}).items():
        rows = value.get("result_rows")
        if case == "append" and isinstance(rows, int):
            rows -= value.get("warmups", 0) + value.get("reps", 0)
        sig[f"case:{case}"] = rows
    for case, value in (doc.get("tail") or {}).items():
        sig[f"tail:{case}"] = value.get("result_rows")
    return sig


SPECS: list[BenchSpec] = [
    BenchSpec(
        name="jsonl_read_cache",
        script="bench_jsonl_read_cache.py",
        args=["--reps", "3"],
        baseline="jsonl-read-cache-baseline.json",
        cases=_json_cases,
        signature=_jsonl_signature,
    ),
    BenchSpec(
        name="smc_engines",
        script="bench_smc_engines.py",
        args=["--reps", "3"],
        baseline="smc-engines-baseline.json",
        cases=lambda doc: [
            (f"engine.{k}", v.get("min_ms")) for k, v in (doc.get("engines") or {}).items()
        ],
        signature=lambda doc: {
            k: v.get("signature") for k, v in (doc.get("engines") or {}).items()
        },
    ),
    BenchSpec(
        name="scan_history_cache",
        script="bench_scan_history_cache.py",
        args=["--reps", "3"],
        baseline="scan-history-cache-baseline.json",
        cases=_json_cases,
        signature=lambda doc: doc.get("signature"),
    ),
    BenchSpec(
        name="replay_datasources",
        script="bench_replay_datasources.py",
        args=["--reps", "3"],
        baseline="replay-datasources-baseline.json",
        cases=_json_cases,
        signature=lambda doc: {
            k: v.get("signature") for k, v in (doc.get("cases") or {}).items()
        },
    ),
    BenchSpec(
        name="cache_stats",
        script="bench_cache_stats.py",
        args=[],
        json_out=False,
        cases=lambda _doc: [("command-count probe", None)],
        signature=lambda doc: doc,
    ),
    BenchSpec(
        name="value_scan_counts",
        script="bench_value_scan.py",
        args=["counts"],
        json_out=True,
        cases=lambda _doc: [("scoring counts", None)],
        signature=lambda doc: doc,
    ),
]


def artifact_dir() -> Path:
    """Codespaces artifact dir when available, else a fresh temp dir."""
    test_rag = Path("/workspaces/test-rag")
    if os.environ.get("CODESPACES") == "true" or test_rag.is_dir():
        task = os.environ.get("ALPHASHRI_TASK", "perf-data-caching")
        out = test_rag / ".agent-artifacts" / task / "perf"
    else:
        out = Path(tempfile.mkdtemp(prefix="alphashri-perf-"))
    out.mkdir(parents=True, exist_ok=True)
    return out


def recorded_signature(spec: BenchSpec) -> Any:
    if not spec.baseline:
        return None
    path = PERF_DIR / spec.baseline
    if not path.exists():
        return None
    return spec.signature(json.loads(path.read_text()))


def run_spec(spec: BenchSpec, out_dir: Path, reps: int | None) -> dict:
    script = HERE.parent / spec.script
    args = list(spec.args)
    if reps is not None and "--reps" in args:
        args[args.index("--reps") + 1] = str(reps)
    artifact = out_dir / f"{spec.name}.json"
    if spec.json_out:
        args += ["--out", str(artifact)]
    proc = subprocess.run(
        [PYTHON, str(script), *args],
        cwd=UI_ROOT, capture_output=True, text=True, timeout=900,
    )
    if not spec.json_out:
        artifact.write_text(proc.stdout)
    entry: dict[str, Any] = {
        "name": spec.name,
        "returncode": proc.returncode,
        "artifact": str(artifact),
        "cases": [],
        "signature_ok": None,
        "error": None,
    }
    if proc.returncode != 0:
        entry["error"] = (proc.stderr or proc.stdout or "").strip().splitlines()[-1:] or ["crashed"]
        return entry
    try:
        doc = json.loads(artifact.read_text())
    except Exception as exc:  # noqa: BLE001 - a bad artifact is a bench failure
        entry["returncode"] = 1
        entry["error"] = [f"unreadable JSON: {exc}"]
        return entry
    entry["cases"] = spec.cases(doc)
    baseline = recorded_signature(spec)
    if baseline is not None:
        current = spec.signature(doc)
        entry["signature_ok"] = current == baseline
        if not entry["signature_ok"]:
            entry["error"] = ["signature changed vs perf/" + (spec.baseline or "")]
    return entry


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--only", nargs="*", default=None,
                        help="bench names to run (default: all)")
    parser.add_argument("--reps", type=int, default=None,
                        help="override each bench's timing reps")
    args = parser.parse_args(argv)

    selected = [s for s in SPECS if args.only is None or s.name in args.only]
    unknown = sorted(set(args.only or []) - {s.name for s in SPECS})
    if unknown:
        parser.error(f"unknown bench(es): {', '.join(unknown)}")
    out_dir = artifact_dir()
    print(f"artifacts: {out_dir}\n")

    entries = [run_spec(spec, out_dir, args.reps) for spec in selected]

    print(f"{'bench':22s} {'case':34s} {'min ms':>10s}")
    print("-" * 70)
    for entry in entries:
        if not entry["cases"]:
            print(f"{entry['name']:22s} {'(no cases)':34s} {'-':>10s}")
        for case, ms in entry["cases"]:
            shown = f"{ms:.3f}" if isinstance(ms, (int, float)) else "-"
            print(f"{entry['name']:22s} {case:34s} {shown:>10s}")

    failures = [e for e in entries if e["returncode"] != 0 or e["signature_ok"] is False]
    print()
    if failures:
        for entry in failures:
            detail = "; ".join(entry["error"] or [])
            print(f"FAIL {entry['name']}: {detail}")
        return 1
    checked = sum(1 for e in entries if e["signature_ok"] is not None)
    print(f"OK: {len(entries)} benches, {checked} signature check(s) against recorded baselines")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
