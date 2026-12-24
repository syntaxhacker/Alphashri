"""DB-20: validate_migrations understands merge revisions and real chain errors."""

from __future__ import annotations

import pytest

from scripts.validate_migrations import validate_migrations

pytestmark = pytest.mark.unit


def _migration(directory, filename: str, revision: str, down_revision) -> None:
    (directory / filename).write_text(
        f"revision = {revision!r}\ndown_revision = {down_revision!r}\n"
    )


def test_linear_chain_is_valid(tmp_path):
    _migration(tmp_path, "a.py", "a1", None)
    _migration(tmp_path, "b.py", "b1", "a1")
    assert validate_migrations(tmp_path) is True


def test_merge_revision_is_explicitly_supported(tmp_path, capsys):
    _migration(tmp_path, "a.py", "a1", None)
    _migration(tmp_path, "b.py", "b1", "a1")
    _migration(tmp_path, "c.py", "c1", "a1")
    _migration(tmp_path, "m.py", "m1", ("b1", "c1"))

    assert validate_migrations(tmp_path) is True
    assert "1 merge revision(s): m1" in capsys.readouterr().out


def test_two_heads_fail(tmp_path):
    _migration(tmp_path, "a.py", "a1", None)
    _migration(tmp_path, "b.py", "b1", "a1")
    _migration(tmp_path, "c.py", "c1", "a1")
    assert validate_migrations(tmp_path) is False


def test_missing_parent_fails(tmp_path):
    _migration(tmp_path, "a.py", "a1", "nope")
    assert validate_migrations(tmp_path) is False


def test_duplicate_revision_fails(tmp_path):
    _migration(tmp_path, "a.py", "a1", None)
    _migration(tmp_path, "b.py", "a1", None)
    assert validate_migrations(tmp_path) is False


def test_cycle_fails(tmp_path):
    _migration(tmp_path, "a.py", "a1", "b1")
    _migration(tmp_path, "b.py", "b1", "a1")
    assert validate_migrations(tmp_path) is False


def test_filename_shaped_id_warns_but_passes(tmp_path, capsys):
    _migration(tmp_path, "a.py", "2026_04_24_multi_screener_profiles", None)
    _migration(tmp_path, "b.py", "b1", "2026_04_24_multi_screener_profiles")

    assert validate_migrations(tmp_path) is True
    assert "legacy" in capsys.readouterr().out
