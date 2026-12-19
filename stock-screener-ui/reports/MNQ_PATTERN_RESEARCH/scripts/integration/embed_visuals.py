#!/usr/bin/env python3
"""Embed the MNQ_PATTERN_RESEARCH figure sets into the unified HTML report.

Reads the five figure manifests next to the report and rewrites the visual
sections in place, keeping every existing analysis section untouched.  The
generated blocks are delimited by VISUALS_* comments, so re-running the script
replaces them instead of duplicating figures.

Usage (from stock-screener-ui/):
    python reports/MNQ_PATTERN_RESEARCH/scripts/integration/embed_visuals.py
"""

from __future__ import annotations

import html
import json
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

REPORT_DIR = Path(__file__).resolve().parents[2]
HTML_PATH = REPORT_DIR / "MNQ_PATTERN_RESEARCH_report.html"
FIGURES = REPORT_DIR / "figures"

DATE_STAMP = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def esc(value: object) -> str:
    return html.escape("" if value is None else str(value), quote=True)


def load_json(path: Path):
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)


def slug(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")


def fmt_pct(value: float | int | None) -> str:
    if value is None:
        return "n/a"
    return f"{value:+.2f}%"


def figure(
    src: str,
    title: str,
    caption: str,
    alt: str,
    *,
    anchor: str,
    lazy: bool = True,
    card_class: str = "",
    badges: str = "",
    outcome: str = "",
    extra_note: str = "",
) -> str:
    loading = ' loading="lazy"' if lazy else ""
    badge_html = f'<div class="fig-badges">{badges}</div>' if badges else ""
    outcome_html = f'<div class="fig-outcome">{outcome}</div>' if outcome else ""
    note_html = f'<div class="fig-note">{extra_note}</div>' if extra_note else ""
    classes = f"fig {card_class}".strip()
    return (
        f'<figure class="{classes}" id="{anchor}">\n'
        f'<a href="{esc(src)}" target="_blank" rel="noopener">'
        f'<img src="{esc(src)}" alt="{esc(alt)}"{loading}></a>\n'
        f"<figcaption><div class=\"fig-title\">{esc(title)}</div>"
        f"{badge_html}"
        f'<div class="fig-caption">{esc(caption)}</div>'
        f"{outcome_html}{note_html}</figcaption>\n"
        f"</figure>"
    )


def section_heading(level: int, title: str, anchor: str, count: int | None = None, sub: str = "") -> str:
    count_html = f' <span class="count">{count}</span>' if count is not None else ""
    sub_html = f'<div class="section-sub">{sub}</div>' if sub else ""
    return f'<h{level} id="{anchor}">{esc(title)}{count_html}</h{level}>{sub_html}'


def replace_block(html_text: str, name: str, block: str, insert_before: str | None = None) -> str:
    """Replace a marked block, or insert it at a known anchor on first run."""
    pattern = re.compile(
        rf"<!-- VISUALS {name} START -->.*?<!-- VISUALS {name} END -->", re.S
    )
    marked = f"<!-- VISUALS {name} START -->\n{block}\n<!-- VISUALS {name} END -->"
    if pattern.search(html_text):
        return pattern.sub(lambda _m: marked, html_text, count=1)
    if insert_before is None:
        raise SystemExit(f"marker {name} missing and no insert anchor given")
    if insert_before not in html_text:
        raise SystemExit(f"insert anchor not found for {name}: {insert_before!r}")
    return html_text.replace(insert_before, marked + "\n\n" + insert_before, 1)


# ---------------------------------------------------------------------------
# data
# ---------------------------------------------------------------------------

overview = load_json(FIGURES / "overview" / "manifest.json")
analysis = load_json(FIGURES / "analysis" / "manifest.json")
candle_manifest = load_json(FIGURES / "gallery" / "manifest_candle_cont.json")
rev_manifest = load_json(FIGURES / "gallery" / "manifest_rev_cup_harm.json")
schematics = load_json(FIGURES / "schematics" / "manifest.json")

candle_entries = candle_manifest.get("entries", [])
rev_entries = rev_manifest.get("figures", [])

overview_by_file = {item["file"]: item for item in overview}
analysis_by_file = {item["file"]: item for item in analysis}

DASHBOARD_FILES = [
    "figures/overview/regime_path.png",
    "figures/overview/evidence_forest.png",
    "figures/analysis/wiw_edges.png",
    "figures/overview/detector_coverage.png",
]

# ---------------------------------------------------------------------------
# visual dashboard
# ---------------------------------------------------------------------------

dash_items = []
for path in DASHBOARD_FILES:
    item = overview_by_file.get(path) or analysis_by_file.get(path)
    if item is None:
        raise SystemExit(f"dashboard figure missing from manifests: {path}")
    dash_items.append(item)

dashboard_html = [
    '<h2 id="visual-dashboard">Visual dashboard</h2>',
    '<p class="section-sub">The four charts that carry the core story: the sample path, candidate '
    "effects with confidence intervals, W / Inverse W validation, and detector coverage. Every "
    "image in this report is clickable and opens full-size in a new tab; the complete figure sets "
    'follow in <a href="#all-charts">All charts</a>, the <a href="#gallery">Pattern gallery</a> and '
    'the <a href="#atlas">Pattern atlas</a>.</p>',
]
for item in dash_items:
    dash_items_anchor = "fig-" + slug(Path(item["file"]).stem)
    dashboard_html.append(
        figure(
            item["file"],
            item["title"],
            item["caption"],
            item.get("alt", item["title"]),
            anchor=dash_items_anchor,
            lazy=False,
        )
    )
DASHBOARD_HTML = "\n".join(dashboard_html)

# ---------------------------------------------------------------------------
# all charts - overview / QA (dashboard figures excluded)
# ---------------------------------------------------------------------------

overview_rest = [item for item in overview if item["file"] not in DASHBOARD_FILES]
overview_sections: dict[str, list[dict]] = {}
for item in overview_rest:
    overview_sections.setdefault(item.get("section", "Overview"), []).append(item)

charts_html = [
    '<h2 id="all-charts">All charts — overview / QA</h2>',
    f'<p class="section-sub">The remaining {len(overview_rest)} overview and detector-QA figures '
    f"(the 4 dashboard charts above are not repeated; all {len(overview)} overview figures are "
    "embedded once across the two sections). Grouped by the manifest's own sections.</p>",
]
for section, items in overview_sections.items():
    charts_html.append(section_heading(3, section, "ov-" + slug(section)))
    for item in items:
        charts_html.append(
            figure(
                item["file"],
                item["title"],
                item["caption"],
                item.get("alt", item["title"]),
                anchor="fig-" + slug(Path(item["file"]).stem),
            )
        )
CHARTS_HTML = "\n".join(charts_html)

# ---------------------------------------------------------------------------
# visual evidence by lane (analysis figures, dashboard figure excluded)
# ---------------------------------------------------------------------------

analysis_rest = [item for item in analysis if item["file"] not in DASHBOARD_FILES]
analysis_sections: dict[str, list[dict]] = {}
for item in analysis_rest:
    analysis_sections.setdefault(item.get("section", "Analysis"), []).append(item)

wiw_item = analysis_by_file["figures/analysis/wiw_edges.png"]
evidence_html = [
    '<h2 id="visual-evidence">Visual evidence by lane</h2>',
    f'<p class="section-sub">The {len(analysis_rest)} remaining analysis figures, grouped by the '
    f"manifest's lane sections. The W / Inverse W validation chart is in the "
    f'<a href="#visual-dashboard">Visual dashboard</a> ({len(analysis)} analysis figures embedded '
    "in total).</p>",
]
for section, items in analysis_sections.items():
    evidence_html.append(section_heading(3, section, "an-" + slug(section)))
    for item in items:
        evidence_html.append(
            figure(
                item["file"],
                item["title"],
                item["caption"],
                item.get("alt", item["title"]),
                anchor="fig-" + slug(Path(item["file"]).stem),
            )
        )
evidence_html.append(
    '<h3 id="an-w-iw-validation">W / Inverse W validation</h3>'
    '<p class="src">Chart: <a href="#fig-wiw-edges">W / Inverse W validation across slices</a> '
    "in the Visual dashboard above.</p>"
)
EVIDENCE_HTML = "\n".join(evidence_html)

# ---------------------------------------------------------------------------
# pattern gallery - real MNQ detector examples
# ---------------------------------------------------------------------------

FAMILY_LABELS = {
    "wiw": ("W / Inverse W", "W and Inverse W structures curated from the MNQ W report gallery, same cached bars."),
    "reversal": ("Reversal", "Head &amp; shoulders, double/triple tops and bottoms, wedges, diamonds, V shapes, 1-2-3, rounding bottom."),
    "curve-cup": ("Cup & Curve", "Cup &amp; handle, inverse cup &amp; handle and curve detectors."),
    "gaps": ("Gaps", "Breakaway gap."),
    "harmonics": ("Harmonics", "ABCD, Gartley, Bat and Butterfly."),
    "candlestick": ("Candlestick", "Single- and multi-bar candle detectors."),
    "continuation": ("Continuation", "Channels, triangles, rectangles and consolidation."),
}
FAMILY_ORDER = ["wiw", "reversal", "curve-cup", "gaps", "harmonics", "candlestick", "continuation"]


def gallery_group(item: dict) -> str:
    pattern = (item.get("pattern") or "").lower()
    family = (item.get("family") or "").lower()
    basename = Path(item["src"]).name.lower()
    if pattern in {"w_pattern", "inverse_w"} or basename.startswith("wiw_"):
        return "wiw"
    if family == "candlestick":
        return "candlestick"
    if family == "harmonic":
        return "harmonics"
    if family == "curve_cup":
        return "curve-cup"
    if family == "reversal":
        return "reversal"
    if family == "continuation":
        return "gaps" if pattern == "breakaway_gap" or basename.startswith("gap_") else "continuation"
    return "other"


def outcome_line(item: dict) -> str:
    outcome = item.get("outcome")
    if not outcome:
        return ""
    kind = item["kind"]
    if kind == "candle":
        parts = []
        for key in ("5", "10", "20"):
            cell = outcome.get(key)
            if cell:
                parts.append(
                    f"+{key}b {fmt_pct(cell.get('signed_pct'))} vs base {fmt_pct(cell.get('baseline_pct'))}"
                )
        return "Outcome: " + " · ".join(parts) if parts else ""
    if kind == "rev":
        signed = outcome.get("signed_pct", {})
        base = outcome.get("baseline_signed_pct", {})
        parts = [
            f"+{key[1:]} {fmt_pct(signed.get(key))} (base {fmt_pct(base.get(key))})"
            for key in ("h5", "h10", "h20")
            if key in signed
        ]
        if outcome.get("entry") is not None:
            parts.append(f"entry {outcome['entry']:,.2f}")
        return "Outcome: " + " · ".join(parts) if parts else ""
    if kind == "wiw":
        source = outcome.get("source", "MNQ_W_PATTERN")
        return f"Outcome: after +5 {fmt_pct(outcome.get('after5_pct'))} · source {source}"
    return ""


gallery_items = []
for entry in candle_entries:
    gallery_items.append({**entry, "src": entry["file"], "kind": "candle"})
for entry in rev_entries:
    gallery_items.append({**entry, "src": "figures/gallery/" + entry["file"], "kind": "rev"})
for entry in gallery_items:
    if entry.get("pattern") in {"w_pattern", "inverse_w"}:
        entry["kind"] = "wiw"

gallery_groups: dict[str, list[dict]] = {}
for entry in gallery_items:
    gallery_groups.setdefault(gallery_group(entry), []).append(entry)

gallery_counts = Counter({key: len(value) for key, value in gallery_groups.items()})
gallery_total = len(gallery_items)

gallery_html = [
    '<h2 id="gallery">Pattern gallery — real MNQ detector examples</h2>',
    '<div class="warn"><b>Real detector examples on MNQ bars.</b> Each chart below is a production '
    "detector hit on cached MNQ=F bars with detector geometry drawn as-is. They show what the "
    "detectors emit and are <b>illustrative, not evidence of edge</b>; the measured evidence is in "
    "the sections above. Full December W / Inverse W gallery: "
    '<a href="../MNQ_W_PATTERN/MNQ_W_PATTERN_report.html">MNQ W report</a>.</div>',
    f'<p class="section-sub">{gallery_total} real-MNQ examples across {len(gallery_groups)} families '
    "(one exemplar per pattern/timeframe where available; some detectors have no hit on MNQ).</p>",
]
jump = "".join(
    f'<a href="#gallery-{key}">{esc(FAMILY_LABELS.get(key, (key.title(), ""))[0])} ({gallery_counts.get(key, 0)})</a>'
    for key in FAMILY_ORDER
    if key in gallery_groups
)
gallery_html.append(f'<div class="pills sub">{jump}<a href="#atlas">Pattern atlas</a></div>')

for key in FAMILY_ORDER:
    entries = gallery_groups.get(key)
    if not entries:
        continue
    label, blurb = FAMILY_LABELS.get(key, (key.title(), ""))
    gallery_html.append(section_heading(3, label, f"gallery-{key}", len(entries), blurb))
    for entry in entries:
        status = (entry.get("status") or "").lower()
        direction = (entry.get("direction") or "").lower()
        status_class = {"confirmed": "g", "forming": "a", "failed": "r"}.get(status, "")
        direction_class = {"bullish": "g", "bearish": "r"}.get(direction, "")
        badges = [
            f'<span class="tag b">{esc(entry.get("pattern"))}</span>',
            f'<span class="tag">{esc(entry.get("timeframe") or "n/a")}</span>',
        ]
        if direction:
            badges.append(f'<span class="tag {direction_class}">{esc(direction)}</span>')
        if status:
            badges.append(f'<span class="tag {status_class}">{esc(status)}</span>')
        gallery_html.append(
            figure(
                entry["src"],
                entry.get("title") or entry.get("pattern", "detector example"),
                entry.get("caption") or "",
                entry.get("alt") or entry.get("title") or entry.get("pattern", ""),
                anchor="fig-gallery-" + slug(Path(entry["src"]).stem),
                card_class="gallery-fig",
                badges="".join(badges),
                outcome=outcome_line(entry),
            )
        )
GALLERY_HTML = "\n".join(gallery_html)

# ---------------------------------------------------------------------------
# pattern atlas - all 49 patterns
# ---------------------------------------------------------------------------

overview_sheet = next((item for item in schematics if "overview" in Path(item["file"]).name), None)
family_sheets = [item for item in schematics if item is not overview_sheet]
FAMILY_SHEET_ORDER = [
    "family_candlestick",
    "family_reversal",
    "family_continuation",
    "family_curve_cup",
    "family_harmonics",
]
family_sheets.sort(
    key=lambda item: FAMILY_SHEET_ORDER.index(Path(item["file"]).stem)
    if Path(item["file"]).stem in FAMILY_SHEET_ORDER
    else len(FAMILY_SHEET_ORDER)
)
atlas_items = ([overview_sheet] if overview_sheet else []) + family_sheets

atlas_html = [
    '<h2 id="atlas">Pattern atlas — all 49 patterns</h2>',
    '<div class="note"><b>Stylized schematics, not market data.</b> These contact sheets are '
    "hand-drawn illustrations of pattern geometry covering every entry in PATTERN_CATALOG (49 "
    "patterns). They are a reference index, not detector output and not evidence; real detector "
    'examples are in the <a href="#gallery">Pattern gallery</a>.</div>',
    f'<p class="section-sub">{len(atlas_items)} sheets cover all 49 patterns: the catalog overview '
    "index first, then one contact sheet per family.</p>",
]
ATLAS_LABELS = {
    "pattern_catalog_overview": "Catalog overview",
    "candlestick": "Candlestick",
    "reversal": "Reversal",
    "continuation": "Continuation",
    "curve_cup": "Curve & Cup",
    "harmonics": "Harmonics",
}


def atlas_label(item: dict) -> str:
    stem = Path(item["file"]).stem.replace("family_", "")
    return ATLAS_LABELS.get(stem, stem.replace("_", " ").title())


atlas_jump = "".join(
    f'<a href="#atlas-{slug(Path(item["file"]).stem.replace("family_", ""))}">{esc(atlas_label(item))}</a>'
    for item in atlas_items
)
atlas_html.append(f'<div class="pills sub">{atlas_jump}</div>')
for item in atlas_items:
    is_overview = item is overview_sheet
    anchor = "atlas-" + slug(Path(item["file"]).stem.replace("family_", ""))
    atlas_html.append(
        figure(
            item["file"],
            item["title"],
            item["caption"],
            item.get("alt", item["title"]),
            anchor=anchor,
            card_class="atlas-fig",
            badges='<span class="tag a">stylized schematic</span><span class="tag">not market data</span>',
            extra_note="Reference geometry only; no MNQ bars or detector output are shown.",
        )
    )
ATLAS_HTML = "\n".join(atlas_html)

# ---------------------------------------------------------------------------
# navigation + CSS
# ---------------------------------------------------------------------------

NAV_HTML = (
    '<div class="pills">'
    '<a href="#visual-dashboard">Visual dashboard</a>'
    '<a href="#all-charts">All charts</a>'
    '<a href="#gallery">Pattern gallery</a>'
    '<a href="#atlas">Pattern atlas</a>'
    '<a href="#verdict">Verdict</a><a href="#numbers">Key numbers</a>'
    '<a href="#tiers">Evidence tiers</a><a href="#lanes">Lanes</a>'
    '<a href="#groups">Pattern groups</a><a href="#wiw">W / IW</a>'
    '<a href="#qa">Detector QA</a><a href="#method">Methodology</a>'
    '<a href="#caveats">Caveats</a><a href="#artifacts">Artifacts</a>'
    '<a href="#next">Next tests</a>'
    "</div>"
)

CSS = """
/* == VISUALS CSS START == */
figure.fig{margin:18px 0;padding:14px 16px 12px;background:var(--panel);border:1px solid var(--border);border-radius:10px;max-width:1400px}
figure.fig a{display:block;line-height:0}
figure.fig img{display:block;width:100%;height:auto;border-radius:6px;background:#0B0F14;border:1px solid #21262D}
figure.fig figcaption{margin-top:10px;font-size:12.5px;color:var(--dim);line-height:1.5}
figure.fig .fig-title{font-size:13.5px;font-weight:600;color:var(--text);line-height:1.4}
figure.fig .fig-caption{margin-top:4px}
figure.fig .fig-badges{margin:5px 0 2px}
figure.fig .fig-outcome{margin-top:7px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;color:var(--muted);background:var(--bg);border:1px solid var(--border);border-radius:4px;padding:3px 7px;display:inline-block;line-height:1.45;word-break:break-word}
figure.fig .fig-note{margin-top:6px;font-size:11.5px;color:var(--muted);font-style:italic}
figure.gallery-fig{max-width:1250px}
figure.atlas-fig{max-width:1400px}
.section-sub{color:var(--dim);font-size:13.5px;margin:0 0 10px;max-width:1100px}
h3 .count, h2 .count{display:inline-block;font-size:11px;font-weight:600;color:var(--blue2);border:1px solid #58A6FF55;border-radius:10px;padding:0 7px;margin-left:6px;vertical-align:middle;background:#58A6FF14;letter-spacing:0}
.pills.sub{margin:4px 0 16px}
.pills.sub a{font-size:11.5px;padding:1px 8px}
h2[id],h3[id],figure[id]{scroll-margin-top:14px}
@media (max-width:900px){figure.fig{padding:10px}figure.fig .fig-title{font-size:12.5px}}
/* == VISUALS CSS END == */
"""

# ---------------------------------------------------------------------------
# apply
# ---------------------------------------------------------------------------

doc = HTML_PATH.read_text(encoding="utf-8")

css_pattern = re.compile(r"/\* == VISUALS CSS START == \*/.*?/\* == VISUALS CSS END == \*/", re.S)
if css_pattern.search(doc):
    doc = css_pattern.sub(lambda _m: CSS.strip(), doc, count=1)
else:
    doc = doc.replace("</style>", CSS + "\n</style>", 1)
doc = replace_block(doc, "NAV", NAV_HTML) if "VISUALS NAV" in doc else re.sub(
    r'<div class="pills">.*?</div>', lambda _m: "<!-- VISUALS NAV START -->\n" + NAV_HTML + "\n<!-- VISUALS NAV END -->", doc, count=1, flags=re.S
)
doc = replace_block(doc, "DASHBOARD", DASHBOARD_HTML, insert_before='<h2 id="numbers">Key numbers</h2>')
doc = replace_block(doc, "CHARTS", CHARTS_HTML, insert_before='<h2 id="wiw">W / Inverse W — final verdict</h2>')
doc = replace_block(doc, "EVIDENCE", EVIDENCE_HTML, insert_before='<h2 id="wiw">W / Inverse W — final verdict</h2>')
doc = replace_block(doc, "GALLERY", GALLERY_HTML, insert_before='<h2 id="method">Methodology, baselines and costs</h2>')
doc = replace_block(doc, "ATLAS", ATLAS_HTML, insert_before='<h2 id="method">Methodology, baselines and costs</h2>')

total = len(overview) + len(analysis) + gallery_total + len(atlas_items)
meta_block = (
    f"<!-- VISUALS META START --> · <b>Embedded visuals:</b> {total} figures "
    f"({len(overview)} overview · {len(analysis)} analysis · {gallery_total} real-MNQ gallery · "
    f"{len(atlas_items)} schematics)<!-- VISUALS META END -->"
)
meta_pattern = re.compile(r"<!-- VISUALS META START -->.*?<!-- VISUALS META END -->", re.S)
if meta_pattern.search(doc):
    doc = meta_pattern.sub(lambda _m: meta_block, doc, count=1)
else:
    old_stamp = "<b>Last updated:</b> 2026-12-19 05:30 UTC"
    if old_stamp not in doc:
        raise SystemExit("last-updated stamp not found")
    doc = doc.replace(old_stamp, f"<b>Last updated:</b> {DATE_STAMP}{meta_block}", 1)

HTML_PATH.write_text(doc, encoding="utf-8")

print(f"wrote {HTML_PATH}")
print(f"  overview     {len(overview)}")
print(f"  analysis     {len(analysis)}")
print(f"  gallery      {gallery_total}  {dict(sorted(gallery_counts.items()))}")
print(f"  schematics   {len(atlas_items)}")
print(f"  total        {total}")
