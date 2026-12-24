// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as palette from "@/ui/palette";
import { compositeOver, contrastRatio } from "@/utils/contrast";

/**
 * Patterns page contrast + theme audit.
 *
 * Every text/chip/badge/state-border pair the patterns components paint is
 * checked against BOTH themes. Colour values are read from the single source
 * in tailwind.css (`@theme` / component tokens for dark, the light override
 * blocks for light); the dark anchors are asserted equal to palette.ts so a
 * retheme cannot silently drift. Badge washes are opaque surface mixes, so
 * their contrast holds over any parent surface / active-row tint.
 */

const CSS = readFileSync(fileURLToPath(new URL("../../tailwind.css", import.meta.url)), "utf8");
const LIGHT_SELECTOR = /:root\[data-color-scheme="light"\]\s*\{/;

function selectorRanges(css: string, selector: RegExp): Array<[number, number]> {
  const re = new RegExp(selector.source, selector.flags.includes("g") ? selector.flags : `${selector.flags}g`);
  const ranges: Array<[number, number]> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(css))) {
    let index = match.index + match[0].length;
    let depth = 1;
    while (index < css.length && depth > 0) {
      const ch = css[index++];
      if (ch === "{") depth += 1;
      else if (ch === "}") depth -= 1;
    }
    ranges.push([match.index, index]);
  }
  return ranges;
}

function stripSelectorBlocks(css: string, selector: RegExp): string {
  let out = "";
  let cursor = 0;
  for (const [start, end] of selectorRanges(css, selector)) {
    out += css.slice(cursor, start);
    cursor = end;
  }
  return out + css.slice(cursor);
}

function declarations(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of source.matchAll(/(--(?:color-fin|ui-badge)-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    out[match[1]] = match[2].trim().toLowerCase();
  }
  return out;
}

const DARK_TOKENS = declarations(stripSelectorBlocks(CSS, LIGHT_SELECTOR));
const LIGHT_SOURCE = selectorRanges(CSS, LIGHT_SELECTOR)
  .map(([start, end]) => CSS.slice(start, end))
  .join("\n");
const LIGHT_TOKENS = { ...DARK_TOKENS, ...declarations(LIGHT_SOURCE) };
const TOKENS = { dark: DARK_TOKENS, light: LIGHT_TOKENS } as const;
type Theme = keyof typeof TOKENS;

function token(theme: Theme, name: string): string {
  const key = name.startsWith("--") ? name : `--color-fin-${name}`;
  const value = TOKENS[theme][key];
  expect(value, `missing theme token ${key} (${theme})`).toBeTruthy();
  return value;
}

function badgeInk(theme: Theme, tone: string): string {
  const key = `--ui-badge-${tone}-text`;
  const value = TOKENS[theme][key];
  expect(value, `missing badge token ${key} (${theme})`).toBeTruthy();
  return value;
}

function toHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0"))
    .join("")}`;
}

/** Composite an rgba() token (border-control / state-focus) over an opaque surface. */
function alphaOver(color: string, surface: string): string {
  const match = /^rgba?\(([^)]+)\)$/.exec(color);
  if (!match) return color;
  const [r, g, b, a = 1] = match[1]!.split(",").map((part) => Number(part.trim()));
  return compositeOver(toHex(r!, g!, b!), surface, a);
}

type ContrastCase = { label: string; fg: string; bg: string; min: number };

const BADGE_TONES = ["primary", "positive", "negative", "warning", "info", "muted"] as const;
const OUTLINE_TONES = ["primary", "positive", "negative", "warning", "info"] as const;
const SURFACES = ["bg", "surface", "surface-alt"] as const;

function buildCases(theme: Theme): ContrastCase[] {
  const fin = (name: string) => token(theme, name);
  const surfaces: Record<(typeof SURFACES)[number], string> = {
    bg: fin("bg"),
    surface: fin("surface"),
    "surface-alt": fin("surface-alt"),
  };
  const cases: ContrastCase[] = [];
  const add = (label: string, fg: string, bg: string, min = 4.5) => {
    cases.push({ label, fg, bg, min });
  };
  const toneAnchor = (tone: (typeof BADGE_TONES)[number]) =>
    tone === "muted" ? fin("text-muted") : fin(tone);
  const badgeWash = (tone: (typeof BADGE_TONES)[number]) =>
    compositeOver(toneAnchor(tone), surfaces.surface, 0.12);
  const primaryWash = (alpha: number, surface: string) =>
    compositeOver(fin("primary"), surface, alpha);
  const activeRow = (surface: string) => alphaOver(token(theme, "state-selected-subtle"), surface);

  // Text tokens on every surface they paint over.
  for (const ink of ["text", "text-muted", "primary", "positive", "negative", "warning", "info"]) {
    for (const surfaceName of SURFACES) {
      add(`${ink} text on ${surfaceName}`, fin(ink), surfaces[surfaceName]);
    }
  }

  // Filled primary controls invert to the page token.
  add("filled primary control text (bg) on primary", fin("bg"), fin("primary"));

  // Selected primary-on-wash controls (tabs, chips, live badge, upload button)
  // use the existing ui-badge-primary-text ink.
  const selectedInk = badgeInk(theme, "primary");
  for (const surfaceName of SURFACES) {
    add(
      `selected tile text on primary@12/${surfaceName}`,
      fin("text"),
      primaryWash(0.12, surfaces[surfaceName]),
    );
    for (const alpha of [0.1, 0.12, 0.15]) {
      add(
        `selected primary ink on primary@${alpha}/${surfaceName}`,
        selectedInk,
        primaryWash(alpha, surfaces[surfaceName]),
      );
    }
    add(
      `selected chip border primary on primary@12/${surfaceName}`,
      fin("primary"),
      primaryWash(0.12, surfaces[surfaceName]),
      3,
    );
  }

  // Active-row tints: PatternSymbolMatrix / PatternListView paint over surface,
  // PatternTfColumnsMatrix paints over the page; the pinned cell composites over bg.
  for (const surfaceName of ["surface", "bg"] as const) {
    const row = activeRow(surfaces[surfaceName]);
    add(`text on active row/${surfaceName}`, fin("text"), row);
    add(`muted text on active row/${surfaceName}`, fin("text-muted"), row);
    add(`positive text on active row/${surfaceName}`, fin("positive"), row);
    add(`negative text on active row/${surfaceName}`, fin("negative"), row);
    add(`selected row edge primary on active row/${surfaceName}`, fin("primary"), row, 3);
  }

  // Badge light variant ink on its opaque 12% surface wash.
  for (const tone of BADGE_TONES) {
    add(`badge ${tone} ink on its 12% wash`, badgeInk(theme, tone), badgeWash(tone));
  }

  // QualityBadge outline: tone main token is both label ink and 1px border.
  for (const tone of OUTLINE_TONES) {
    for (const surfaceName of SURFACES) {
      add(
        `outline badge ${tone} text+border on ${surfaceName}`,
        fin(tone),
        surfaces[surfaceName],
      );
    }
  }

  // Pattern chip borders (PatternSymbolMatrix + PatternTfColumnsMatrix):
  // badge main tokens replace the old 45%-alpha dark hues.
  for (const tone of BADGE_TONES) {
    const main = tone === "muted" ? fin("text-muted") : fin(tone);
    for (const surfaceName of SURFACES) {
      add(`chip border ${tone} on ${surfaceName}`, main, surfaces[surfaceName], 3);
    }
    add(`chip border ${tone} on its wash`, main, badgeWash(tone), 3);
  }

  // Freshness dots + PatternTfColumnsMatrix legend glyphs.
  for (const ink of ["positive", "warning", "text-muted"]) {
    for (const surfaceName of SURFACES) {
      add(`freshness dot ${ink} on ${surfaceName}`, fin(ink), surfaces[surfaceName], 3);
      add(`freshness legend glyph ${ink} on ${surfaceName}`, fin(ink), surfaces[surfaceName]);
    }
  }

  // Chart legend (PatternChartLegend + PatternMiniChart MA legend) on themed ink.
  for (const ink of ["text", "text-muted"]) {
    for (const surfaceName of SURFACES) {
      add(`chart legend ${ink} on ${surfaceName}`, fin(ink), surfaces[surfaceName]);
    }
  }
  for (const surfaceName of SURFACES) {
    const ring = alphaOver(token(theme, "border-control"), surfaces[surfaceName]);
    add(`chart legend swatch ring border-control on ${surfaceName}`, ring, surfaces[surfaceName], 3);
  }

  // Focus / state borders.
  for (const surfaceName of SURFACES) {
    const focusRing = alphaOver(token(theme, "state-focus"), surfaces[surfaceName]);
    add(`focus ring state-focus on ${surfaceName}`, focusRing, surfaces[surfaceName], 3);
    add(`focus outline primary on ${surfaceName}`, fin("primary"), surfaces[surfaceName], 3);
  }

  // LiveHitsFeed row accent (border-left + 8% row tint) and its content.
  for (const tone of ["positive", "negative", "text-muted"] as const) {
    const accent = fin(tone);
    const tint = compositeOver(accent, surfaces["surface-alt"], 0.08);
    add(`live feed accent ${tone} on surface-alt`, accent, surfaces["surface-alt"], 3);
    add(`live feed accent ${tone} on its 8% row tint`, accent, tint, 3);
    add(`live feed text on ${tone}@8% row tint`, fin("text"), tint);
    add(`live feed muted text on ${tone}@8% row tint`, fin("text-muted"), tint);
    const glyphTone = tone === "text-muted" ? "muted" : tone;
    add(`live feed direction glyph ${glyphTone} on ${tone}@8% row tint`, badgeInk(theme, glyphTone), tint);
  }

  return cases;
}

describe("patterns page contrast — dark and light", () => {
  it("mirrors the dark palette.ts anchors in tailwind.css", () => {
    const anchors: Array<[string, string]> = [
      ["--color-fin-bg", palette.BG_COLOR],
      ["--color-fin-surface", palette.SURFACE_COLOR],
      ["--color-fin-surface-alt", palette.SURFACE_ALT_COLOR],
      ["--color-fin-border", palette.BORDER_COLOR],
      ["--color-fin-text", palette.TEXT_COLOR],
      ["--color-fin-text-muted", palette.TEXT_MUTED_COLOR],
      ["--color-fin-primary", palette.PRIMARY],
      ["--color-fin-positive", palette.POSITIVE_COLOR],
      ["--color-fin-negative", palette.NEGATIVE_COLOR],
      ["--color-fin-warning", palette.WARNING],
      ["--color-fin-info", palette.INFO],
    ];
    const mismatched = anchors
      .filter(([name, expected]) => DARK_TOKENS[name] !== expected.toLowerCase())
      .map(([name, expected]) => `${name}: css=${DARK_TOKENS[name]} palette=${expected}`);
    expect(mismatched, mismatched.join("\n")).toEqual([]);
  });

  it("keeps badge washes opaque surface mixes, not transparent overlays", () => {
    for (const tone of BADGE_TONES) {
      const anchor = tone === "muted" ? "text-muted" : tone;
      expect(CSS).toContain(
        `--ui-badge-${tone}-wash: color-mix(in srgb, var(--color-fin-${anchor}) 12%, var(--color-fin-surface));`,
      );
    }
  });

  for (const theme of ["dark", "light"] as const) {
    it(`${theme} theme: lists every pair ratio and passes WCAG floors`, () => {
      const cases = buildCases(theme);
      const failures: string[] = [];
      const lines: string[] = [];
      for (const item of cases) {
        const ratio = contrastRatio(item.fg, item.bg);
        const ok = ratio >= item.min;
        lines.push(
          `${ok ? "PASS" : "FAIL"}  ${theme.padEnd(5)} ${item.label.padEnd(62)} ${ratio.toFixed(2).padStart(5)}:1 (min ${item.min})`,
        );
        if (!ok) failures.push(`${item.label} — ${item.fg} on ${item.bg} = ${ratio.toFixed(2)}:1 < ${item.min}:1`);
      }
      console.info(
        `\nPATTERNS CONTRAST — ${theme.toUpperCase()} (${cases.length} pairs)\n${lines.join("\n")}\n`,
      );
      expect(failures, failures.join("\n")).toEqual([]);
      expect(cases.length, "pair list must stay non-trivial").toBeGreaterThan(80);
    });
  }
});
