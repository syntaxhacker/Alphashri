"""Reports index registry: strict validation, and honest handling of an absent archive."""

from __future__ import annotations

import sys
from pathlib import Path

from scripts.market import reports_index as ri
import pytest

pytestmark = pytest.mark.unit


def _card(slug: str, *paths: str) -> dict:
    return ri.card(
        slug, "index", f"Card {slug}", "Purpose", "Session", "Window",
        [ri.link(path, path) for path in paths],
    )


def _run_main(monkeypatch, argv: list[str], reports: Path, output: Path,
              cards: list[dict]) -> int:
    monkeypatch.setattr(ri, "REPORTS", reports)
    monkeypatch.setattr(ri, "OUTPUT", output)
    monkeypatch.setattr(ri, "CARDS", cards)
    monkeypatch.setattr(sys, "argv", ["reports_index.py", *argv])
    return ri.main()


def test_registry_accepts_existing_html_targets(tmp_path):
    (tmp_path / "a").mkdir()
    (tmp_path / "a" / "report.html").write_text("<html></html>")
    assert ri.registry_errors([_card("a", "a/report.html")], reports=tmp_path) == []


def test_registry_rejects_missing_target_with_its_path(tmp_path):
    errors = ri.registry_errors(
        [_card("nifty-2026-11-17", "nifty_2026-11-17/07-research.html")],
        reports=tmp_path,
    )
    assert errors == ["registered target missing: nifty_2026-11-17/07-research.html"]


def test_registry_reports_every_missing_target_not_just_the_first(tmp_path):
    errors = ri.registry_errors([_card("c", "a/one.html", "a/two.html")], reports=tmp_path)
    assert errors == [
        "registered target missing: a/one.html",
        "registered target missing: a/two.html",
    ]


def test_registry_rejects_non_html_target(tmp_path):
    (tmp_path / "a").mkdir()
    (tmp_path / "a" / "data.csv").write_text("x")
    assert ri.registry_errors([_card("a", "a/data.csv")], reports=tmp_path) == [
        "registered target is not HTML: a/data.csv"
    ]


def test_registry_rejects_card_without_links(tmp_path):
    empty = ri.card("empty", "index", "T", "P", "S", "W", [])
    assert ri.registry_errors([empty], reports=tmp_path) == ["card empty has no links"]


def test_archive_is_absent_only_when_nothing_exists(tmp_path):
    reports = tmp_path / "reports"
    reports.mkdir()
    output = reports / "index.html"
    cards = [_card("a", "a/one.html")]

    assert ri.archive_is_absent(cards, reports=reports, output=output) is True

    (reports / "a").mkdir()
    (reports / "a" / "one.html").write_text("<html></html>")
    assert ri.archive_is_absent(cards, reports=reports, output=output) is False


def test_archive_is_not_absent_when_index_exists(tmp_path):
    reports = tmp_path / "reports"
    reports.mkdir()
    output = reports / "index.html"
    output.write_text("<html></html>")

    assert ri.archive_is_absent([_card("a", "a/one.html")], reports=reports,
                                output=output) is False


def test_check_is_green_and_says_why_when_archive_is_absent(tmp_path, monkeypatch, capsys):
    reports = tmp_path / "reports"
    reports.mkdir()
    output = reports / "index.html"

    rc = _run_main(monkeypatch, ["--check"], reports, output, [_card("a", "a/one.html")])

    assert rc == 0
    assert "nothing to check" in capsys.readouterr().out


def test_generation_refuses_to_drop_every_card_when_archive_is_absent(
    tmp_path, monkeypatch, capsys
):
    reports = tmp_path / "reports"
    reports.mkdir()
    output = reports / "index.html"

    rc = _run_main(monkeypatch, [], reports, output, [_card("a", "a/one.html")])

    assert rc == 1
    assert not output.exists()
    assert "refusing to write" in capsys.readouterr().err


def test_check_still_fails_when_archive_exists_but_one_target_is_missing(
    tmp_path, monkeypatch, capsys
):
    reports = tmp_path / "reports"
    (reports / "a").mkdir(parents=True)
    (reports / "a" / "one.html").write_text("<html></html>")
    output = reports / "index.html"

    rc = _run_main(
        monkeypatch, ["--check"], reports, output,
        [_card("a", "a/one.html", "a/two.html")],
    )

    assert rc == 1
    assert "registered target missing: a/two.html" in capsys.readouterr().err


def test_check_fails_when_index_was_never_generated_but_archive_exists(
    tmp_path, monkeypatch, capsys
):
    reports = tmp_path / "reports"
    (reports / "a").mkdir(parents=True)
    (reports / "a" / "one.html").write_text("<html></html>")
    output = reports / "index.html"

    rc = _run_main(monkeypatch, ["--check"], reports, output, [_card("a", "a/one.html")])

    assert rc == 1
    assert "does not exist" in capsys.readouterr().err


def test_generated_index_passes_check(tmp_path, monkeypatch):
    reports = tmp_path / "reports"
    (reports / "a").mkdir(parents=True)
    (reports / "a" / "one.html").write_text("<title>One</title>")
    output = reports / "index.html"
    cards = [_card("a", "a/one.html")]

    assert _run_main(monkeypatch, [], reports, output, cards) == 0
    assert output.is_file()
    assert _run_main(monkeypatch, ["--check"], reports, output, cards) == 0
