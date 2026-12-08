// @vitest-environment node
/**
 * Every icon-only control needs an accessible name (R-39).
 *
 * A `<button>`/`ActionIcon`/`Button`/`<a>` whose only content is an icon, an
 * SVG or a bare glyph (`×`, `↑`, `↻`) announces nothing useful, and a `title`
 * is not a reliable accessible name — so the name must come from visible or
 * visually-hidden text, `aria-label`, or `aria-labelledby`. This is a static
 * source scan (the repo guard style) rather than a rendered-page scan: a
 * rendered representative page would miss per-row controls in collapsed
 * panels, modals and tables that are not mounted by default.
 *
 * Scope: `src/components/**` + `src/pages/**`. Excluded, by lane ownership in
 * the R-39 brief: `src/pages/report/**`, `src/components/options-dock/**`,
 * and `Range52*`/`ThemeBoard*` files. Test/stories/harness/fixture files are
 * also skipped. A control whose children contain a dynamic expression
 * (`{props.label}`, `{bundle()?.error}`) is exempt: the name is computed, not
 * static, and this scan cannot prove it empty.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const TARGET = /<(button|ActionIcon|a|Button|Anchor)(?=[\s/>])/g;

const SKIP_FILE = /\.test\.|\.stories\.|\.mainHarness\.|fixtures|harness/i;
const SKIP_LANE = /^(pages\/report\/|components\/options-dock\/)/;
const SKIP_BASENAME = /^(Range52|ThemeBoard)/;

interface Offender {
  file: string;
  line: number;
  detail: string;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (entry.endsWith(".tsx")) out.push(path);
  }
  return out;
}

/** Index of the `>` closing the opening tag at `start` (braces/quotes aware). */
function openTagEnd(src: string, start: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === ">" && depth === 0) return i;
  }
  return -1;
}

function hasAccessibleName(openTag: string): boolean {
  if (/\baria-labelledby\s*=/.test(openTag)) return true;
  // Spread-object form: {...({ "aria-label": "Open full chart" } ...)}
  if (/["']aria-label["']\s*:/.test(openTag)) return true;
  const match = openTag.match(/\baria-label\s*=\s*("[^"]*"|'[^']*'|\{[^}]*\})/);
  if (match) {
    const value = match[1].trim();
    if (value.startsWith("{")) {
      const inner = value.slice(1, -1).trim();
      return inner.length > 0 && inner !== '""' && inner !== "''" && inner !== "``";
    }
    return value.slice(1, -1).trim().length > 0;
  }
  // An opaque prop spread may carry the label; the scan cannot prove it absent.
  if (/\{\s*\.\.\./.test(openTag)) return true;
  return false;
}

/** Children between the opening tag and its matching close (depth-counted). */
function childrenOf(src: string, tag: string, openEnd: number): string | null {
  let depth = 1;
  let pos = openEnd + 1;
  while (pos < src.length) {
    const nextOpen = src.indexOf(`<${tag}`, pos);
    const nextClose = src.indexOf(`</${tag}>`, pos);
    if (nextClose < 0) return null;
    if (nextOpen >= 0 && nextOpen < nextClose) {
      depth++;
      pos = nextOpen + tag.length;
    } else if (--depth === 0) {
      return src.slice(openEnd + 1, nextClose);
    } else {
      pos = nextClose + tag.length;
    }
  }
  return null;
}

/**
 * True when the children carry no usable text: no dynamic expression and no
 * run of 2+ alphanumerics once markup (icons, SVGs, elements) is stripped.
 * Covers icon-only, empty/self-closing and bare-glyph (`×`, `↑`) controls.
 */
function isTextless(children: string): boolean {
  const withoutSvg = children.replace(/<svg\b[\s\S]*?<\/svg>/gi, " ").replace(/<[^>]+>/g, " ");
  if (withoutSvg.includes("{")) return false;
  return !/[A-Za-z0-9]{2,}/.test(withoutSvg);
}

export function findUnlabelledIconControls(file: string, src: string): Offender[] {
  const offenders: Offender[] = [];
  const lineOf = (index: number) => src.slice(0, index).split("\n").length;
  TARGET.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TARGET.exec(src))) {
    const tag = match[1];
    const end = openTagEnd(src, match.index);
    if (end < 0) continue;
    const openTag = src.slice(match.index, end + 1);
    if (hasAccessibleName(openTag)) continue;
    const selfClosing = openTag.trimEnd().endsWith("/>");
    const children = selfClosing ? "" : childrenOf(src, tag, end);
    if (children === null || !isTextless(children)) continue;
    const title = /\btitle\s*=/.test(openTag) ? " (title-only)" : "";
    offenders.push({
      file,
      line: lineOf(match.index),
      detail: `<${tag}> icon-only control without an accessible name${title}`,
    });
    TARGET.lastIndex = end + 1;
  }
  return offenders;
}

describe("icon-only controls have accessible names (R-39)", () => {
  it("detects unlabelled icon, title-only and bare-glyph controls", () => {
    const src = [
      `<ActionIcon data-testid="a"><IconTrash size={14} /></ActionIcon>`,
      `<ActionIcon title="Delete"><IconTrash size={14} /></ActionIcon>`,
      `<Button>×</Button>`,
      `<button type="button" />`,
      `<ActionIcon aria-label="Delete"><IconTrash size={14} /></ActionIcon>`,
      `<button type="button">Save</button>`,
      `<button type="button">{props.label}</button>`,
      `<a aria-label="Open chart"><IconChartLine /></a>`,
      `<Button aria-label="Close form">✕</Button>`,
    ].join("\n");
    expect(findUnlabelledIconControls("fixture.tsx", src).map((o) => o.line)).toEqual([1, 2, 3, 4]);
  });

  it("has no unlabelled icon-only controls in components/pages", () => {
    const offenders: Offender[] = [];
    for (const dir of [join(SRC, "components"), join(SRC, "pages")]) {
      for (const path of walk(dir)) {
        const rel = relative(SRC, path).split("\\").join("/");
        const base = rel.split("/").pop() ?? rel;
        if (SKIP_FILE.test(base) || SKIP_LANE.test(rel) || SKIP_BASENAME.test(base)) continue;
        offenders.push(...findUnlabelledIconControls(rel, readFileSync(path, "utf8")));
      }
    }
    const report = offenders.map((o) => `${o.file}:${o.line} — ${o.detail}`).join("\n");
    expect(offenders, `\n${report}`).toEqual([]);
  });
});
