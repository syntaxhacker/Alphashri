"""Unit tests for the E2E shard planner (scripts/ci/plan_e2e_shard.py).

The planner decides which Playwright specs each CI shard runs, so a silent
regression there skips or duplicates specs. These tests exercise the pure
functions over fake manifests/trees; no Playwright, git or network.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

pytestmark = pytest.mark.unit

_SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "ci" / "plan_e2e_shard.py"
_spec = importlib.util.spec_from_file_location("plan_e2e_shard", _SCRIPT)
planner = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(planner)


def test_plan_is_deterministic_and_covers_every_spec_once():
    specs = ["c.spec.ts", "a.spec.ts", "d.spec.ts", "b.spec.ts"]
    durations = {"a.spec.ts": 10.0, "b.spec.ts": 9.0, "c.spec.ts": 1.0, "d.spec.ts": 1.0}
    first = planner.plan(specs, durations, 2)
    assert first == planner.plan(specs, durations, 2)
    assigned = [path for shard in first for path in shard]
    assert sorted(assigned) == sorted(specs)
    assert len(assigned) == len(set(assigned))


def test_plan_balances_by_duration_longest_first():
    specs = ["a.spec.ts", "b.spec.ts", "c.spec.ts", "d.spec.ts"]
    durations = {"a.spec.ts": 10.0, "b.spec.ts": 9.0, "c.spec.ts": 1.0, "d.spec.ts": 1.0}
    shards = planner.plan(specs, durations, 2)
    totals = [sum(durations[path] for path in shard) for shard in shards]
    # LPT order a(10) b(9) c(1) d(1): a->0, b->1, c->1, d->0 => totals 11 and 10.
    assert sorted(totals) == [10.0, 11.0]
    assert shards[0][0] == "a.spec.ts"  # longest first goes to the first shard


def test_plan_uses_default_for_unmeasured_specs(monkeypatch):
    monkeypatch.setattr(planner, "DEFAULT_SECONDS", 5.0)
    shards = planner.plan(["known.spec.ts", "unknown.spec.ts"], {"known.spec.ts": 1.0}, 2)
    assert shards == [["unknown.spec.ts"], ["known.spec.ts"]]


def test_plan_single_shard_gets_everything():
    specs = ["a.spec.ts", "b.spec.ts"]
    assert planner.plan(specs, {}, 1) == [["a.spec.ts", "b.spec.ts"]]


def test_discover_specs_excludes_local_only_evidence(tmp_path, monkeypatch):
    spec_root = tmp_path / "tests" / "e2e"
    (spec_root / "nested").mkdir(parents=True)
    for name in (
        "b.spec.ts",
        "a.spec.ts",
        "storybook-visual-remediation-evidence.spec.ts",
        "patterns-capture.spec.ts",
        "helper.ts",
    ):
        (spec_root / name).write_text("// fixture")
    (spec_root / "nested" / "c.spec.ts").write_text("// fixture")
    monkeypatch.setattr(planner, "SPEC_ROOT", spec_root)
    monkeypatch.setattr(planner, "REPO_ROOT", tmp_path)
    assert planner.discover_specs() == [
        "tests/e2e/a.spec.ts",
        "tests/e2e/b.spec.ts",
        "tests/e2e/nested/c.spec.ts",
    ]


def test_discover_specs_fails_loudly_without_the_tree(tmp_path, monkeypatch):
    monkeypatch.setattr(planner, "SPEC_ROOT", tmp_path / "missing")
    with pytest.raises(SystemExit):
        planner.discover_specs()


def test_load_durations_reads_the_manifest(tmp_path, monkeypatch):
    manifest = tmp_path / "durations.json"
    manifest.write_text('{"files": {"a.spec.ts": {"seconds": 2.5}}}')
    monkeypatch.setattr(planner, "DURATIONS_PATH", manifest)
    assert planner.load_durations() == {"a.spec.ts": 2.5}


def test_check_mode_warns_about_stale_manifest_but_passes(tmp_path, monkeypatch, capsys):
    spec_root = tmp_path / "tests" / "e2e"
    spec_root.mkdir(parents=True)
    for name in ("a.spec.ts", "b.spec.ts"):
        (spec_root / name).write_text("// fixture")
    manifest = tmp_path / "durations.json"
    manifest.write_text('{"files": {"tests/e2e/a.spec.ts": {"seconds": 1.0}}}')
    monkeypatch.setattr(planner, "SPEC_ROOT", spec_root)
    monkeypatch.setattr(planner, "REPO_ROOT", tmp_path)
    monkeypatch.setattr(planner, "DURATIONS_PATH", manifest)
    monkeypatch.setattr("sys.argv", ["plan_e2e_shard.py", "--check", "--count", "2"])
    assert planner.main() == 0
    out = capsys.readouterr().out
    assert "::warning::1 of 2 spec file(s) missing" in out
    assert "OK: 2 spec files across 2 shards" in out
