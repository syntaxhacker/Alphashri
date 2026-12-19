#!/usr/bin/env python3
"""Structural validation for the MNQ_PATTERN_RESEARCH unified report.

Checks:
  * the HTML parses and every non-void element is closed;
  * ids are unique and every #anchor resolves;
  * every local href and every <img src> exists on disk;
  * the embedded image set equals the five manifests exactly (no missing,
    no duplicates, no extras);
  * only the four dashboard images are eager-loaded;
  * optionally, that every pre-existing text line (minus nav/meta) survives.

Usage (from stock-screener-ui/):
    python reports/MNQ_PATTERN_RESEARCH/scripts/integration/validate_report.py
"""

from __future__ import annotations

import json
import sys
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

REPORT_DIR = Path(__file__).resolve().parents[2]
HTML_PATH = REPORT_DIR / "MNQ_PATTERN_RESEARCH_report.html"
FIGURES = REPORT_DIR / "figures"

VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
OPTIONAL_END = {"p", "li", "dt", "dd", "tr", "td", "th", "thead", "tbody", "tfoot", "option", "colgroup", "caption"}
# Which open optional-end elements a new start tag implicitly closes.
IMPLIED_CLOSE = {
    "p": {"p"},
    "li": {"li"},
    "dt": {"dt", "dd"},
    "dd": {"dt", "dd"},
    "tr": {"tr", "td", "th"},
    "td": {"td", "th"},
    "th": {"td", "th"},
    "thead": {"thead", "tbody", "tfoot", "tr", "td", "th"},
    "tbody": {"thead", "tbody", "tfoot", "tr", "td", "th"},
    "tfoot": {"thead", "tbody", "tfoot", "tr", "td", "th"},
    "option": {"option"},
    "colgroup": {"colgroup"},
    "caption": {"caption"},
}

DASHBOARD_SRCS = {
    "figures/overview/regime_path.png",
    "figures/overview/evidence_forest.png",
    "figures/analysis/wiw_edges.png",
    "figures/overview/detector_coverage.png",
}


class Checker(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.stack: list[tuple[str, tuple[int, int]]] = []
        self.errors: list[str] = []
        self.ids: list[str] = []
        self.images: list[dict[str, str]] = []
        self.links: list[str] = []

    def _record(self, tag: str, attrs: list[tuple[str, str | None]]) -> dict[str, str]:
        data = {key: value or "" for key, value in attrs}
        if "id" in data:
            self.ids.append(data["id"])
        if tag == "img":
            self.images.append(data)
        if tag == "a":
            self.links.append(data.get("href", ""))
        return data

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._record(tag, attrs)
        if tag in VOID:
            return
        closes = IMPLIED_CLOSE.get(tag, set())
        while self.stack and self.stack[-1][0] in closes:
            self.stack.pop()
        self.stack.append((tag, self.getpos()))

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._record(tag, attrs)

    def handle_endtag(self, tag: str) -> None:
        if tag in VOID:
            return
        if not self.stack:
            self.errors.append(f"stray </{tag}> at {self.getpos()}")
            return
        if self.stack[-1][0] == tag:
            self.stack.pop()
            return
        for index in range(len(self.stack) - 1, -1, -1):
            if self.stack[index][0] == tag:
                above = [name for name, _pos in self.stack[index + 1 :]]
                if all(name in OPTIONAL_END for name in above):
                    del self.stack[index:]
                    return
                self.errors.append(f"mismatched </{tag}> at {self.getpos()}, open: {self.stack[index:]}")
                del self.stack[index:]
                return
        self.errors.append(f"unmatched </{tag}> at {self.getpos()}")


def load_json(path: Path):
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)


def expected_images() -> list[str]:
    overview = load_json(FIGURES / "overview" / "manifest.json")
    analysis = load_json(FIGURES / "analysis" / "manifest.json")
    candle = load_json(FIGURES / "gallery" / "manifest_candle_cont.json")
    rev = load_json(FIGURES / "gallery" / "manifest_rev_cup_harm.json")
    schematics = load_json(FIGURES / "schematics" / "manifest.json")
    return (
        [item["file"] for item in overview]
        + [item["file"] for item in analysis]
        + [entry["file"] for entry in candle.get("entries", [])]
        + ["figures/gallery/" + entry["file"] for entry in rev.get("figures", [])]
        + [item["file"] for item in schematics]
    )


def bucket(src: str) -> str:
    parts = Path(src).parts
    if "overview" in parts:
        return "overview"
    if "analysis" in parts:
        return "analysis"
    if "gallery" in parts:
        return "gallery"
    if "schematics" in parts:
        return "schematics"
    return "other"


def preservation_check(html_text: str, baseline: Path) -> str:
    if not baseline.exists():
        return f"text preservation: skipped (baseline {baseline} not found)"
    old_lines = baseline.read_text(encoding="utf-8").splitlines()
    new_lines = html_text.splitlines()
    keep: list[str] = []
    skipping_nav = False
    for line in old_lines:
        stripped = line.strip()
        if skipping_nav:
            if stripped == "</div>":
                skipping_nav = False
            continue
        if 'class="pills"' in line:
            skipping_nav = True
            continue
        if "<b>Last updated:</b>" in line:
            continue
        if not stripped:
            continue
        keep.append(line)

    cursor = 0
    missing: list[str] = []
    for line in keep:
        while cursor < len(new_lines) and new_lines[cursor] != line:
            cursor += 1
        if cursor == len(new_lines):
            missing.append(line)
        else:
            cursor += 1
    if missing:
        for line in missing[:5]:
            print(f"  MISSING: {line[:160]}")
        return f"text preservation: FAIL ({len(missing)} of {len(keep)} baseline lines missing)"
    return f"text preservation: PASS ({len(keep)} baseline lines present in order)"


def main() -> int:
    html_text = HTML_PATH.read_text(encoding="utf-8")
    checker = Checker()
    checker.feed(html_text)
    checker.close()
    failures: list[str] = []

    # 1. parse / closure
    unclosed = [(name, pos) for name, pos in checker.stack if name not in OPTIONAL_END]
    if checker.errors or unclosed:
        for error in checker.errors[:10]:
            print(f"  PARSE ERROR: {error}")
        for name, pos in unclosed[:10]:
            print(f"  UNCLOSED: <{name}> at {pos}")
        failures.append("html parse")
    print(f"html parse: {'FAIL' if checker.errors or unclosed else 'PASS'}")

    # 2. unique ids
    duplicates = [item for item, count in Counter(checker.ids).items() if count > 1]
    if duplicates:
        print(f"  DUPLICATE IDS: {duplicates[:10]}")
        failures.append("duplicate ids")
    print(f"unique ids: {'FAIL' if duplicates else 'PASS'} ({len(checker.ids)} ids)")

    # 3. anchors resolve
    id_set = set(checker.ids)
    broken_anchors = sorted({href for href in checker.links if href.startswith("#") and len(href) > 1 and href[1:] not in id_set})
    if broken_anchors:
        print(f"  BROKEN ANCHORS: {broken_anchors}")
        failures.append("broken anchors")
    print(f"anchors: {'FAIL' if broken_anchors else 'PASS'}")

    # 4. local links exist
    missing_links = []
    for href in checker.links:
        if not href or href.startswith(("#", "http://", "https://", "mailto:", "tel:", "javascript:")):
            continue
        target = href.split("#", 1)[0].split("?", 1)[0]
        if target and not (REPORT_DIR / target).exists():
            missing_links.append(href)
    if missing_links:
        print(f"  MISSING LINK TARGETS: {sorted(set(missing_links))}")
        failures.append("broken local links")
    print(f"local links: {'FAIL' if missing_links else 'PASS'}")

    # 5. images exist + exact manifest set + no duplicates
    srcs = [image.get("src", "") for image in checker.images]
    missing_images = [src for src in srcs if not (REPORT_DIR / src).exists()]
    expected = expected_images()
    expected_counts = Counter(expected)
    actual_counts = Counter(srcs)
    missing_from_report = sorted((expected_counts - actual_counts).elements())
    extra_in_report = sorted((actual_counts - expected_counts).elements())
    duplicate_srcs = sorted(src for src, count in actual_counts.items() if count > 1)
    if missing_images:
        print(f"  MISSING IMAGE FILES: {missing_images[:10]}")
    if missing_from_report:
        print(f"  NOT EMBEDDED: {missing_from_report[:10]}")
    if extra_in_report:
        print(f"  UNEXPECTED IMAGES: {extra_in_report[:10]}")
    if duplicate_srcs:
        print(f"  DUPLICATE IMAGES: {duplicate_srcs[:10]}")
    if missing_images or missing_from_report or extra_in_report or duplicate_srcs:
        failures.append("image set")
    print(
        "images: "
        f"{'FAIL' if missing_images or missing_from_report or extra_in_report or duplicate_srcs else 'PASS'} "
        f"({len(srcs)} embedded; expected {len(expected)})"
    )
    by_section = Counter(bucket(src) for src in srcs)
    expected_by_section = Counter(bucket(src) for src in expected)
    for name in ("overview", "analysis", "gallery", "schematics"):
        print(f"  {name:<10} {by_section.get(name, 0)} (manifest {expected_by_section.get(name, 0)})")

    # 6. lazy loading: everything except the dashboard four
    eager = [image.get("src", "") for image in checker.images if "loading" not in image]
    unexpected_eager = [src for src in eager if src not in DASHBOARD_SRCS]
    missing_eager = [src for src in DASHBOARD_SRCS if src not in eager]
    if unexpected_eager or missing_eager:
        print(f"  EAGER (unexpected): {unexpected_eager}")
        print(f"  NOT EAGER dashboard: {missing_eager}")
        failures.append("loading policy")
    print(f"loading policy: {'FAIL' if unexpected_eager or missing_eager else 'PASS'} ({len(eager)} eager, {len(srcs) - len(eager)} lazy)")

    # 7. text preservation against the pre-visuals backup (optional)
    baseline = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(
        "/workspaces/test-rag/.agent-artifacts/mnq-pattern-research/visual-integration/MNQ_PATTERN_RESEARCH_report.pre-visuals.html"
    )
    result = preservation_check(html_text, baseline)
    print(result)
    if "FAIL" in result:
        failures.append("text preservation")

    print()
    print("RESULT:", "PASS" if not failures else "FAIL: " + ", ".join(failures))
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
