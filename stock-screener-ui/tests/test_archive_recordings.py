"""Tests for scripts/archive_recordings.py — recording archive + release upload."""
from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
import tarfile
import tempfile
from datetime import datetime
from pathlib import Path

import pytest

from scripts import archive_recordings as ar

pytestmark = pytest.mark.unit

ARCHIVE_17 = "recordings-2026-12-17.tar.gz"
MANIFEST_17 = "recordings-2026-12-17.manifest.json"
TAG_17 = "recordings-2026-12"

EXPECTED_17 = [
    "nifty_chain10s/2026-12-17.jsonl",
    "nifty_reports/2026-12-17.json",
    "options_snapshots/RELIANCE/2026-12-17.ndjson",
    "options_tape/SENSEX/2026-12-17.gaps.jsonl",
]
EXPECTED_16 = [
    "nifty_chain10s/2026-12-16.jsonl",
    "watch_2026-12-16.json",
]


def _write(root: Path, rel: str, text: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def _make_data_root(tmp_path: Path) -> Path:
    root = tmp_path / "data"
    _write(root, "nifty_reports/2026-12-17.json", '{"a": 1}\n')
    _write(
        root,
        "nifty_chain10s/2026-12-17.jsonl",
        '{"t": 1}\n\n{"t": 2}\n{"t": 3}\n',
    )
    _write(root, "options_tape/SENSEX/2026-12-17.gaps.jsonl", '{"gap": true}\n')
    _write(
        root,
        "options_snapshots/RELIANCE/2026-12-17.ndjson",
        '{"x": 1}\n{"x": 2}\n',
    )
    _write(root, "nifty_chain10s/2026-12-16.jsonl", '{"old": true}\n')
    _write(root, "watch_2026-12-16.json", '{"old": true}\n')
    _write(root, "pattern_cache/2026-12-17.v5.pkl", "not json")
    _write(root, "notes/2026-12-17.txt", "not json")
    _write(root, "misc/readme.md", "hi")
    return root


def _snapshot(root: Path) -> dict[str, tuple[bytes, int, set[str]]]:
    files = {p for p in root.rglob("*") if p.is_file()}
    return {
        str(p.relative_to(root)): (p.read_bytes(), p.stat().st_mtime_ns, set())
        for p in sorted(files)
    } | {"__all__": (b"", 0, {str(p) for p in files})}


class FakeGh:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls: list[list[str]] = []
        self.upload_targets: list[list[tuple[str, bool]]] = []

    def __call__(self, cmd, **kwargs):
        assert isinstance(cmd, list), f"cmd must be list, got {type(cmd)}"
        assert cmd[0] == "gh"
        assert kwargs.get("capture_output") is True
        assert kwargs.get("text") is True
        assert kwargs.get("check") is False
        assert not kwargs.get("shell")
        self.calls.append(cmd)

        if "upload" in cmd:
            repo_idx = cmd.index("--repo")
            self.upload_targets.append(
                [(p, Path(p).exists()) for p in cmd[4:repo_idx]]
            )

        if not self.responses:
            raise AssertionError(f"unexpected gh call: {cmd}")
        response = self.responses.pop(0)
        if callable(response):
            response = response(cmd)
        if isinstance(response, subprocess.CompletedProcess):
            return response
        returncode, stdout, stderr = response
        return subprocess.CompletedProcess(
            cmd, returncode, stdout=stdout, stderr=stderr
        )

    @property
    def commands(self) -> list[tuple[str, ...]]:
        return [tuple(c) for c in self.calls]


def _install_fake_gh(monkeypatch, responses) -> FakeGh:
    fake = FakeGh(responses)
    monkeypatch.setattr(subprocess, "run", fake)
    monkeypatch.setattr(
        shutil,
        "which",
        lambda name: "/usr/bin/gh" if name == "gh" else None,
    )
    return fake


def _forbid_subprocess(monkeypatch) -> None:
    def _boom(*args, **kwargs):
        raise AssertionError("gh/subprocess should not be called")

    monkeypatch.setattr(subprocess, "run", _boom)


def test_build_archive_and_manifest(tmp_path, monkeypatch, capsys):
    root = _make_data_root(tmp_path)
    before = _snapshot(root)
    out = tmp_path / "out"

    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--out-dir",
            str(out),
            "--dry-run",
        ]
    )

    assert rc == 0
    archive = out / ARCHIVE_17
    manifest_path = out / MANIFEST_17
    assert archive.is_file() and manifest_path.is_file()
    assert sorted(p.name for p in out.iterdir()) == sorted([ARCHIVE_17, MANIFEST_17])

    with tarfile.open(archive, "r:gz") as tf:
        assert tf.getnames() == EXPECTED_17
        assert {m.name: tf.extractfile(m).read() for m in tf.getmembers()} == {
            rel: (root / rel).read_bytes() for rel in EXPECTED_17
        }
        for rel in EXPECTED_17:
            assert not rel.startswith("/")
            assert ".." not in Path(rel).parts

    manifest_text = manifest_path.read_text(encoding="utf-8")
    manifest = json.loads(manifest_text)
    assert manifest_text == json.dumps(manifest, indent=2, sort_keys=True) + "\n"
    assert manifest["schema"] == 1
    assert manifest["date"] == "2026-12-17"
    assert manifest["archive"] == ARCHIVE_17
    assert manifest["archive_bytes"] == archive.stat().st_size
    assert manifest["archive_sha256"] == hashlib.sha256(archive.read_bytes()).hexdigest()
    assert manifest["generated_at"].endswith("+05:30")
    datetime.fromisoformat(manifest["generated_at"])
    assert manifest["source_root"] == "stock-screener-ui/experiments/data"

    assert [e["path"] for e in manifest["files"]] == EXPECTED_17
    expected_lines = {
        "nifty_chain10s/2026-12-17.jsonl": 3,
        "nifty_reports/2026-12-17.json": None,
        "options_snapshots/RELIANCE/2026-12-17.ndjson": 2,
        "options_tape/SENSEX/2026-12-17.gaps.jsonl": 1,
    }
    total_bytes = 0
    total_lines = 0
    for entry in manifest["files"]:
        data = (root / entry["path"]).read_bytes()
        assert entry["bytes"] == len(data)
        assert entry["sha256"] == hashlib.sha256(data).hexdigest()
        assert entry["lines"] == expected_lines[entry["path"]]
        total_bytes += len(data)
        total_lines += expected_lines[entry["path"]] or 0

    assert manifest["totals"] == {
        "files": len(EXPECTED_17),
        "bytes": total_bytes,
        "lines": total_lines,
    }
    assert set(manifest["files"][0]) == {"path", "bytes", "lines", "sha256"}

    for leaked in (str(root), str(tmp_path), str(out)):
        assert leaked not in manifest_text
    for entry in manifest["files"]:
        assert not Path(entry["path"]).is_absolute()
        assert ".." not in Path(entry["path"]).parts

    # Sources are read-only inputs: no bytes, mtimes, or new files changed.
    assert _snapshot(root) == before

    out_text = capsys.readouterr().out
    assert "2026-12-17:" in out_text
    assert f"{len(EXPECTED_17)} files" in out_text
    assert f"raw {total_bytes} bytes" in out_text
    assert f"archive {manifest['archive_bytes']} bytes" in out_text
    assert "ratio " in out_text
    assert manifest["archive_sha256"][:12] in out_text
    assert TAG_17 in out_text
    assert "dry-run" in out_text


def test_dry_run_makes_no_gh_calls(tmp_path, monkeypatch, capsys):
    root = _make_data_root(tmp_path)
    out = tmp_path / "out"

    def _boom(*args, **kwargs):
        raise AssertionError("dry-run must not call subprocess or shutil.which")

    monkeypatch.setattr(subprocess, "run", _boom)
    monkeypatch.setattr(shutil, "which", _boom)

    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--out-dir",
            str(out),
            "--dry-run",
        ]
    )

    assert rc == 0
    assert (out / ARCHIVE_17).is_file()
    assert (out / MANIFEST_17).is_file()
    assert "dry-run" in capsys.readouterr().out


def test_upload_missing_release_creates_and_uploads(tmp_path, monkeypatch, capsys):
    root = _make_data_root(tmp_path)
    fake = _install_fake_gh(
        monkeypatch,
        [
            (1, "", "release not found"),
            (0, "", ""),
            (0, "", ""),
        ],
    )

    rc = ar.main(["--date", "2026-12-17", "--data-root", str(root)])

    assert rc == 0
    assert len(fake.calls) == 3
    assert fake.commands[0] == (
        "gh",
        "release",
        "view",
        TAG_17,
        "--repo",
        "syntaxhacker/Alphashri",
        "--json",
        "assets",
        "--jq",
        ".assets[].name",
    )
    assert fake.commands[1] == (
        "gh",
        "release",
        "create",
        TAG_17,
        "--repo",
        "syntaxhacker/Alphashri",
        "--title",
        "Market recordings 2026-12",
        "--notes",
        "Automated daily archives of recorded options/NIFTY/SENSEX JSON data for 2026-12.",
    )
    upload = fake.calls[2]
    assert upload[:4] == ["gh", "release", "upload", TAG_17]
    repo_idx = upload.index("--repo")
    uploaded_paths = upload[4:repo_idx]
    assert [Path(p).name for p in uploaded_paths] == [ARCHIVE_17, MANIFEST_17]
    assert "--clobber" not in upload
    assert upload[repo_idx:] == ["--repo", "syntaxhacker/Alphashri"]
    # Both assets existed on disk while gh ran; temp dir is cleaned afterwards.
    assert fake.upload_targets == [[(uploaded_paths[0], True), (uploaded_paths[1], True)]]
    assert not Path(uploaded_paths[0]).exists()
    assert not Path(uploaded_paths[1]).exists()
    assert not Path(uploaded_paths[0]).parent.exists()

    out_text = capsys.readouterr().out
    assert "2026-12-17:" in out_text
    assert "uploaded" in out_text
    assert "dry-run" not in out_text
    assert TAG_17 in out_text


def test_missing_release_custom_tag_prefix_and_repo(tmp_path, monkeypatch):
    root = _make_data_root(tmp_path)
    out = tmp_path / "out"
    fake = _install_fake_gh(
        monkeypatch,
        [
            (1, "", "not found"),
            (0, "", ""),
            (0, "", ""),
        ],
    )

    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--out-dir",
            str(out),
            "--tag-prefix",
            "recs-",
            "--repo",
            "someone/elsewhere",
        ]
    )

    assert rc == 0
    assert fake.commands[0][3] == "recs-2026-12"
    assert fake.commands[1][3] == "recs-2026-12"
    assert list(fake.commands[1][4:10]) == [
        "--repo",
        "someone/elsewhere",
        "--title",
        "Market recordings 2026-12",
        "--notes",
        "Automated daily archives of recorded options/NIFTY/SENSEX JSON data for 2026-12.",
    ]
    assert fake.commands[2][3] == "recs-2026-12"
    assert "--repo" in fake.commands[2]
    assert fake.commands[2][fake.commands[2].index("--repo") + 1] == "someone/elsewhere"


def test_existing_asset_skips_unless_force(tmp_path, monkeypatch, capsys):
    root = _make_data_root(tmp_path)
    existing = f"{ARCHIVE_17}\n{MANIFEST_17}\n"
    out_skip = tmp_path / "out-skip"
    fake_skip = _install_fake_gh(monkeypatch, [(0, existing, "")])

    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--out-dir",
            str(out_skip),
        ]
    )

    assert rc == 0
    assert len(fake_skip.calls) == 1
    assert fake_skip.calls[0][1:3] == ["release", "view"]
    skip_out = capsys.readouterr().out
    assert "asset already published; skipping" in skip_out
    assert "skipped" in skip_out
    assert "uploaded" not in skip_out

    out_force = tmp_path / "out-force"
    fake_force = _install_fake_gh(
        monkeypatch, [(0, existing, ""), (0, "", "")]
    )
    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--out-dir",
            str(out_force),
            "--force",
        ]
    )

    assert rc == 0
    assert len(fake_force.calls) == 2
    assert fake_force.calls[0][1:3] == ["release", "view"]
    upload = fake_force.calls[1]
    assert upload[:4] == ["gh", "release", "upload", TAG_17]
    repo_idx = upload.index("--repo")
    assert [Path(p).name for p in upload[4:repo_idx]] == [ARCHIVE_17, MANIFEST_17]
    assert upload[repo_idx:] == [
        "--repo",
        "syntaxhacker/Alphashri",
        "--clobber",
    ]
    force_out = capsys.readouterr().out
    assert "asset already published; skipping" not in force_out
    assert "uploaded" in force_out


def test_existing_release_new_date_uploads_without_clobber(tmp_path, monkeypatch):
    root = _make_data_root(tmp_path)
    out = tmp_path / "out"
    fake = _install_fake_gh(
        monkeypatch,
        [
            (0, "recordings-2026-12-16.tar.gz\nrecordings-2026-12-16.manifest.json\n", ""),
            (0, "", ""),
        ],
    )

    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--out-dir",
            str(out),
        ]
    )

    assert rc == 0
    assert fake.commands[1][:4] == ("gh", "release", "upload", TAG_17)
    upload = fake.calls[1]
    assert "--clobber" not in upload
    repo_idx = upload.index("--repo")
    assert [Path(p).name for p in upload[4:repo_idx]] == [ARCHIVE_17, MANIFEST_17]
    assert fake.upload_targets == [
        [(str(out / ARCHIVE_17), True), (str(out / MANIFEST_17), True)]
    ]


def test_only_manifest_missing_uploads_only_manifest(tmp_path, monkeypatch, capsys):
    root = _make_data_root(tmp_path)
    out = tmp_path / "out"
    fake = _install_fake_gh(
        monkeypatch,
        [
            (0, f"{ARCHIVE_17}\n", ""),
            (0, "", ""),
        ],
    )

    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--out-dir",
            str(out),
        ]
    )

    assert rc == 0
    assert len(fake.calls) == 2
    upload = fake.calls[1]
    repo_idx = upload.index("--repo")
    assert upload[4:repo_idx] == [str(out / MANIFEST_17)]
    assert "--clobber" not in upload
    out_text = capsys.readouterr().out
    assert "asset already published; skipping" in out_text
    assert "uploaded-manifest" in out_text


def test_only_archive_missing_uploads_only_archive(tmp_path, monkeypatch):
    root = _make_data_root(tmp_path)
    out = tmp_path / "out"
    fake = _install_fake_gh(
        monkeypatch,
        [
            (0, f"{MANIFEST_17}\n", ""),
            (0, "", ""),
        ],
    )

    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--out-dir",
            str(out),
        ]
    )

    assert rc == 0
    assert len(fake.calls) == 2
    upload = fake.calls[1]
    repo_idx = upload.index("--repo")
    assert upload[4:repo_idx] == [str(out / ARCHIVE_17)]
    assert "--clobber" not in upload


def test_create_race_already_exists_continues(tmp_path, monkeypatch):
    root = _make_data_root(tmp_path)
    out = tmp_path / "out"
    fake = _install_fake_gh(
        monkeypatch,
        [
            (1, "", "release not found"),
            (1, "", "release already exists"),
            (0, "recordings-2026-12-16.tar.gz\n", ""),
            (0, "", ""),
        ],
    )

    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--out-dir",
            str(out),
        ]
    )

    assert rc == 0
    assert [c[1:3] for c in fake.commands] == [
        ("release", "view"),
        ("release", "create"),
        ("release", "view"),
        ("release", "upload"),
    ]


def test_missing_gh_cli_fails(tmp_path, monkeypatch, capsys):
    root = _make_data_root(tmp_path)
    out = tmp_path / "out"
    monkeypatch.setattr(shutil, "which", lambda name: None)
    _forbid_subprocess(monkeypatch)

    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--out-dir",
            str(out),
        ]
    )

    assert rc == 1
    captured = capsys.readouterr()
    assert "gh CLI not found" in captured.err
    assert "error:" in captured.err
    assert "Traceback" not in captured.err
    assert not out.exists()


def test_no_files_skips_gracefully(tmp_path, monkeypatch, capsys):
    root = tmp_path / "data"
    root.mkdir()
    monkeypatch.setattr(shutil, "which", lambda name: None)
    _forbid_subprocess(monkeypatch)

    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--dry-run",
        ]
    )

    assert rc == 0
    out = capsys.readouterr().out
    assert "no recordings found for 2026-12-17 under" in out
    assert "skipping" in out

    missing_root = tmp_path / "missing"
    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(missing_root),
            "--dry-run",
        ]
    )
    assert rc == 0
    assert "skipping" in capsys.readouterr().out

    # A weekend/empty day only has no files for that date, even if other dates exist.
    full_root = _make_data_root(tmp_path)
    rc = ar.main(
        [
            "--date",
            "2026-12-20",
            "--data-root",
            str(full_root),
            "--dry-run",
        ]
    )
    assert rc == 0
    assert "no recordings found for 2026-12-20 under" in capsys.readouterr().out


def test_all_dates_discovers_and_archives_both(tmp_path, monkeypatch, capsys):
    root = _make_data_root(tmp_path)
    out = tmp_path / "out"
    monkeypatch.setattr(shutil, "which", lambda name: None)
    _forbid_subprocess(monkeypatch)

    assert ar.discover_dates(root) == ["2026-12-16", "2026-12-17"]

    rc = ar.main(
        [
            "--all-dates",
            "--data-root",
            str(root),
            "--out-dir",
            str(out),
            "--dry-run",
        ]
    )

    assert rc == 0
    for date, expected in (("2026-12-16", EXPECTED_16), ("2026-12-17", EXPECTED_17)):
        archive = out / f"recordings-{date}.tar.gz"
        manifest_path = out / f"recordings-{date}.manifest.json"
        assert archive.is_file() and manifest_path.is_file()
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        assert manifest["date"] == date
        assert manifest["archive"] == archive.name
        assert [e["path"] for e in manifest["files"]] == expected
        with tarfile.open(archive, "r:gz") as tf:
            assert tf.getnames() == expected
            assert {m.name: tf.extractfile(m).read() for m in tf.getmembers()} == {
                rel: (root / rel).read_bytes() for rel in expected
            }

    out_text = capsys.readouterr().out
    assert "2026-12-16:" in out_text and "2026-12-17:" in out_text
    assert out_text.count("dry-run") == 2

    empty = tmp_path / "empty"
    empty.mkdir()
    rc = ar.main(["--all-dates", "--data-root", str(empty), "--dry-run"])
    assert rc == 0
    empty_out = capsys.readouterr().out
    assert f"no recordings found under {empty.resolve()}; skipping" in empty_out


def test_all_dates_discovery_ignores_ineligible_suffixes(tmp_path):
    root = tmp_path / "data"
    _write(root, "a/2026-12-17.jsonl", "{}\n")
    _write(root, "cache/2026-12-17.pkl", "x")
    _write(root, "cache/2026-99-99.json", "not a date")
    _write(root, "other/no-date.json", "{}")
    _write(root, "a/2026-11-03.ndjson", "{}\n")
    assert ar.discover_dates(root) == ["2026-11-03", "2026-12-17"]


def test_default_temp_dir_cleaned_and_sources_untouched(tmp_path, monkeypatch, capsys):
    root = _make_data_root(tmp_path)
    before = _snapshot(root)
    real_td = tempfile.TemporaryDirectory
    created = []

    def recording_td(*args, **kwargs):
        td = real_td(*args, **kwargs)
        created.append(td)
        return td

    monkeypatch.setattr(tempfile, "TemporaryDirectory", recording_td)
    monkeypatch.setattr(shutil, "which", lambda name: None)
    _forbid_subprocess(monkeypatch)

    rc = ar.main(["--date", "2026-12-17", "--data-root", str(root), "--dry-run"])

    assert rc == 0
    assert len(created) == 1
    assert not Path(created[0].name).exists()
    assert _snapshot(root) == before
    assert "dry-run" in capsys.readouterr().out


def test_cli_date_today_and_default(tmp_path, monkeypatch, capsys):
    root = tmp_path / "data"
    root.mkdir()
    monkeypatch.setattr(shutil, "which", lambda name: None)
    _forbid_subprocess(monkeypatch)

    for extra in (["--date", "today"], []):
        rc = ar.main([*extra, "--data-root", str(root), "--dry-run"])
        assert rc == 0
        out = capsys.readouterr().out
        assert "no recordings found for " in out
        assert " under " in out and "skipping" in out


def test_cli_main_returns_1_on_invalid_date(tmp_path, monkeypatch, capsys):
    root = _make_data_root(tmp_path)
    out = tmp_path / "out"
    monkeypatch.setattr(shutil, "which", lambda name: None)
    _forbid_subprocess(monkeypatch)

    for bad in ("2026-13-40", "17-12-2026", "tomorrow"):
        rc = ar.main(
            [
                "--date",
                bad,
                "--data-root",
                str(root),
                "--out-dir",
                str(out),
                "--dry-run",
            ]
        )
        assert rc == 1
        captured = capsys.readouterr()
        assert "invalid --date" in captured.err
        assert "Traceback" not in captured.err
        assert not out.exists()


def test_cli_main_returns_1_on_upload_error(tmp_path, monkeypatch, capsys):
    root = _make_data_root(tmp_path)
    out = tmp_path / "out"
    _install_fake_gh(
        monkeypatch,
        [
            (0, "", ""),
            (1, "", "HTTP 403: Resource not accessible by integration"),
        ],
    )

    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--out-dir",
            str(out),
        ]
    )

    assert rc == 1
    captured = capsys.readouterr()
    assert "gh release upload failed: HTTP 403" in captured.err
    assert "Traceback" not in captured.err


def test_create_failure_reports_error_nonzero(tmp_path, monkeypatch, capsys):
    root = _make_data_root(tmp_path)
    out = tmp_path / "out"
    _install_fake_gh(
        monkeypatch,
        [
            (1, "", "not found"),
            (1, "", "HTTP 500: server error"),
            (1, "", "not found"),
        ],
    )

    rc = ar.main(
        [
            "--date",
            "2026-12-17",
            "--data-root",
            str(root),
            "--out-dir",
            str(out),
        ]
    )

    assert rc == 1
    captured = capsys.readouterr()
    assert "gh release create failed: HTTP 500" in captured.err
    assert "Traceback" not in captured.err


def test_discover_files_filters_and_sorts(tmp_path):
    root = _make_data_root(tmp_path)
    files = ar.discover_files(root, "2026-12-17")
    assert [p.relative_to(root.resolve()).as_posix() for p in files] == EXPECTED_17
    assert all(p.is_absolute() and p.is_file() for p in files)
    assert ar.discover_files(root, "2026-12-20") == []
    assert ar.discover_files(tmp_path / "nope", "2026-12-17") == []


def test_discover_files_excludes_symlink_escaping_root(tmp_path):
    root = tmp_path / "data"
    root.mkdir()
    _write(root, "inside/2026-12-17.jsonl", "{}\n")
    outside = _write(tmp_path, "outside/2026-12-17.jsonl", "{}\n")
    link = root / "escape_2026-12-17.jsonl"
    link.symlink_to(outside)

    files = ar.discover_files(root, "2026-12-17")
    assert [p.relative_to(root.resolve()).as_posix() for p in files] == [
        "inside/2026-12-17.jsonl"
    ]
