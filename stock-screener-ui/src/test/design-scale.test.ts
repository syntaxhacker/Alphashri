// @vitest-environment node
/**
 * Design-scale guard.
 *
 * The kit audit found the app was not following a scale at all: six control
 * heights (22/26/28/30/32/34/36), 34 controls still at the old 2px radius, and
 * page == panel surface so a panel was invisible. A reviewer cannot see that by
 * eye across 500 files, so it is asserted here.
 *
 * Allowlists may only SHRINK. Fix the source, never the guard.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as palette from "@/ui/palette";

const SRC = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const UI = join(SRC, "ui");

/** The only radii allowed on a control or panel. */
const RADIUS_SCALE = new Set([
  "0", "0px", "1px", "2px", "3px", "4px", "6px", "8px", "10px",
  "9999px", "50%", "inherit", "0 0 4px 4px",
]);

/**
 * Habitual offenders that predate the scale. Only shrink.
 * Key is the file path relative to src/.
 */
const RADIUS_DEBT = new Set<string>([]);

/** Control heights in the scale. Anything else is drift. */
const HEIGHT_SCALE = new Set([
  "2px", "4px", "5px", "6px", "8px", "10px", "12px", "13px", "14px", "15px", "16px",
  "18px", "20px", "22px", "24px", "26px", "28px", "30px", "32px", "34px", "36px",
  "38px", "40px", "41px", "44px", "48px", "56px", "64px", "78px", "80px", "100px", "120px",
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.tsx?$/.test(entry)) out.push(path);
  }
  return out;
}

interface Offender {
  file: string;
  line: number;
  detail: string;
}

/** `border-radius: Npx` outside the scale, in an inline style object. */
export function findRadiusOffenders(file: string, source: string): Offender[] {
  const out: Offender[] = [];
  const lines = source.split("\n");
  lines.forEach((text, i) => {
    for (const m of text.matchAll(/"border-radius":\s*"([^"]+)"/g)) {
      if (!RADIUS_SCALE.has(m[1])) out.push({ file, line: i + 1, detail: `radius ${m[1]}` });
    }
  });
  return out;
}

describe("design scale", () => {
  it("detects an out-of-scale radius", () => {
    const found = findRadiusOffenders("f.tsx", [
      '<div style={{ "border-radius": "2px" }} />',
      '<div style={{ "border-radius": "5px" }} />',
      '<div style={{ "border-radius": "6px" }} />',
      '<div style={{ "border-radius": "7px" }} />',
    ].join("\n"));
    expect(found.map((o) => o.detail)).toEqual(["radius 5px", "radius 7px"]);
  });

  it("no inline border-radius outside the scale", () => {
    const offenders: Offender[] = [];
    for (const path of walk(SRC)) {
      if (/\.test\.|\.stories\./.test(path)) continue;
      const rel = relative(SRC, path);
      if (RADIUS_DEBT.has(rel)) continue;
      offenders.push(...findRadiusOffenders(rel, readFileSync(path, "utf8")));
    }
    const report = offenders.map((o) => `${o.file}:${o.line} — ${o.detail}`).join("\n");
    expect(offenders, `\n${report}\n\nAllowed: ${[...RADIUS_SCALE].join(", ")}`).toEqual([]);
  });

  it("every native control gets a keyboard-only STATE_FOCUS ring", () => {
    // One rule in tailwind.css must cover every native control (not a class a
    // raw element would lack), use :focus-visible only so a mouse click never
    // flashes chrome, and paint the shared focus token rather than selection.
    const css = readFileSync(join(SRC, "tailwind.css"), "utf8");
    const rule = /:is\(([^)]+)\):focus-visible\s*\{([^}]*)\}/.exec(css);
    expect(rule, "no native-control :focus-visible rule in tailwind.css").toBeTruthy();
    const covered = rule![1].split(",").map((control) => control.trim());
    for (const control of ["button", "a", '[role="button"]', "summary", "input", "select", "textarea"]) {
      expect(covered, `${control} missing from the focus rule`).toContain(control);
    }
    expect(rule![2]).toMatch(/outline:\s*2px solid var\(--color-fin-state-focus\)/);
    expect(rule![2]).toMatch(/outline-offset:\s*1px/);
    expect(rule![2], "focus ring must use the focus token, never the selected wash").not.toMatch(
      /color-fin-state-selected|#/,
    );
    expect(css, "native controls must not use plain :focus").not.toMatch(/\):focus\s*\{/);

    const style = readFileSync(join(SRC, "style.css"), "utf8");
    const amberFocus = /:focus(?:-visible)?[^{]*\{[^}]*outline:[^;]*var\(--color-fin-primary\)/g;
    const offenders = [...css.matchAll(amberFocus), ...style.matchAll(amberFocus)].map((m) => m[0]);
    expect(offenders, `amber focus outlines: ${offenders.join(" | ")}`).toEqual([]);
  });
});

/** Icon sizes: an icon is drawn at one of the scale steps or it is drift. */
const ICON_SIZES = new Set(["8", "12", "14", "16", "18", "20", "24", "32", "40"]);
/** Decorative hero/empty-state icons legitimately sit outside the control scale. */
const ICON_DECORATIVE = /EmptyState|Empty|Hero|BacktestHistory|NewsHelpers|ArticleDetail|solidUiMock|KitPoc/;

describe("icon scale", () => {
  it("every Icon size is in the scale", () => {
    const offenders: Offender[] = [];
    for (const path of walk(SRC)) {
      if (/\.test\.|\.stories\./.test(path)) continue;
      const rel = relative(SRC, path);
      if (ICON_DECORATIVE.test(rel)) continue;
      readFileSync(path, "utf8")
        .split("\n")
        .forEach((text, i) => {
          for (const m of text.matchAll(/<Icon[A-Za-z]+[^>]*?\bsize=\{(\d+)\}/g)) {
            if (!ICON_SIZES.has(m[1])) offenders.push({ file: rel, line: i + 1, detail: `icon ${m[1]}px` });
          }
        });
    }
    const report = offenders.map((o) => `${o.file}:${o.line} — ${o.detail}`).join("\n");
    expect(offenders, `\n${report}\n\nAllowed: ${[...ICON_SIZES].join(", ")}`).toEqual([]);
  });
});

// One tier in src/ui/typography.ts. A private px declaration is drift even
// when its number happens to be in the ladder; use text-ui-* or typeStyle().
const PRIVATE_SIZE =
  /text-\[(\d+(?:\.\d+)?)(?:px|em)\]|"font-size"\s*:\s*"(\d+(?:\.\d+)?)(?:px|em)"|fontSize\s*:\s*(\d+(?:\.\d+)?)\b|font-size="(\d+(?:\.\d+)?)"/g;

/** rem literals and private alias ladders (the old sizeMap rem rungs). */
const PRIVATE_REM = [
  /text-\[(\d+(?:\.\d+)?)rem\]/g,
  /"font-size"\s*:\s*"(\d+(?:\.\d+)?)rem"/g,
  /font-size\s*=\s*"(\d+(?:\.\d+)?)rem"/g,
  /fontSize\s*:\s*"(\d+(?:\.\d+)?)rem"/g,
  /\b(?:xs|sm|md|lg|xl)\s*:\s*"(\d+(?:\.\d+)?)rem"/g,
];

/** A named size ladder indexed at the point of use (e.g. sizeMap[size]). */
const MAP_INDEX = /\b(?:sizeMap|SIZE_MAP|fontSizeMap|FONT_SIZE_MAP)\s*\[/g;

/** Computed font sizes are allowed only when sourced from the shared ladder. */
const COMPUTED_SIZE = [
  /"font-size"\s*:\s*`([^`]*)`/g,
  /"fontSize"\s*:\s*`([^`]*)`/g,
  /font-size\s*=\s*`([^`]*)`/g,
];
const SCALED = /\bTYPE_SCALE\b|\btypeSize\s*\(|\btypeStyle\s*\(|\bsnapTypeSize\s*\(/;

/**
 * `inDesignSystem` limits the new rem/computed checks to src/ui — the layer
 * that owns the aliases. The legacy px check stays repo-wide.
 */
export function findTypographyOffenders(file: string, source: string, inDesignSystem: boolean): Offender[] {
  const out: Offender[] = [];
  source.split("\n").forEach((text, i) => {
    for (const m of text.matchAll(PRIVATE_SIZE)) {
      const unit = /em["\]]/.test(m[0]) ? "em" : "px";
      out.push({ file, line: i + 1, detail: `${m[1] ?? m[2] ?? m[3] ?? m[4]}${unit}` });
    }
    for (const m of text.matchAll(MAP_INDEX)) {
      out.push({ file, line: i + 1, detail: m[0] });
    }
    if (!inDesignSystem) return;
    for (const pattern of PRIVATE_REM) {
      pattern.lastIndex = 0;
      for (const m of text.matchAll(pattern)) out.push({ file, line: i + 1, detail: `${m[1]}rem` });
    }
    for (const pattern of COMPUTED_SIZE) {
      pattern.lastIndex = 0;
      for (const m of text.matchAll(pattern)) {
        if (SCALED.test(m[1])) continue;
        out.push({ file, line: i + 1, detail: `computed font-size: ${m[1]}` });
      }
    }
  });
  return out;
}

describe("type scale", () => {
  it("detects rem/em rungs, sizeMap indices and raw computed font sizes", () => {
    const found = findTypographyOffenders("f.tsx", [
      'const sizeMap = { xs: "0.75rem", sm: "0.875rem" };',
      'style={{ "font-size": sizeMap[size] }}',
      '<p style={{ "font-size": "1.125rem" }} />',
      '<p className="text-[1.25rem]" />',
      'style={{ "font-size": `${side - 4}px` }}',
      '<code style={{ "font-size": "0.875em" }} />',
      '<code className="text-[1.1em]" />',
    ].join("\n"), true);
    expect(found.map((o) => o.detail)).toEqual([
      "0.75rem",
      "0.875rem",
      "sizeMap[",
      "1.125rem",
      "1.25rem",
      "computed font-size: ${side - 4}px",
      "0.875em",
      "1.1em",
    ]);
  });

  it("accepts token classes and ladder-derived computed sizes", () => {
    const found = findTypographyOffenders("f.tsx", [
      '<p className={TYPE_CLASS.micro} />',
      '<p className="text-ui-heading" />',
      'style={{ "font-size": `${typeSize("title")}px` }}',
      'style={{ "font-size": `${snapTypeSize(size * 0.4)}px` }}',
      'style={typeStyle("micro")}',
    ].join("\n"), true);
    expect(found).toEqual([]);
  });

  it("no component paints a private font size", () => {
    const offenders: Offender[] = [];
    for (const path of walk(SRC)) {
      if (/\.test\.|\.stories\./.test(path)) continue;
      offenders.push(...findTypographyOffenders(relative(SRC, path), readFileSync(path, "utf8"), path.startsWith(UI + sep)));
    }
    const report = offenders.map((o) => `${o.file}:${o.line} — ${o.detail}`).join("\n");
    expect(
      offenders,
      `\n${report}\n\nUse text-ui-* / typeSize() / typeStyle() from @/ui.`,
    ).toEqual([]);
  });
});

describe("control scale", () => {
  it("every control height is in the scale", () => {
    // Chart/canvas heights are content-driven and legitimately arbitrary
    // (a 340px sparkline panel, a 148px IV skew). Only *control* heights —
    // rows, bars, buttons, badges — must come from the scale.
    const CONTENT_HEIGHT = /canvas|chart|Chart|Sparkline|Profile|Map|Heatmap|Gauge|Payoff|Ladder|Strip/;
    const offenders: Offender[] = [];
    for (const path of walk(SRC)) {
      if (/\.test\.|\.stories\./.test(path)) continue;
      const rel = relative(SRC, path);
      const lines = readFileSync(path, "utf8").split("\n");
      lines.forEach((text, i) => {
        for (const m of text.matchAll(/height:\s*"(\d+)px"/g)) {
          const v = `${m[1]}px`;
          if (HEIGHT_SCALE.has(v)) continue;
          const n = Number(m[1]);
          // Content containers are tall; controls are 12–48px.
          const isControlRange = n >= 12 && n <= 48;
          if (!isControlRange) continue;
          if (CONTENT_HEIGHT.test(rel)) continue;
          offenders.push({ file: rel, line: i + 1, detail: `height ${v}` });
        }
      });
    }
    const report = offenders.map((o) => `${o.file}:${o.line} — ${o.detail}`).join("\n");
    expect(offenders, `\n${report}\n\nAllowed controls: ${[...HEIGHT_SCALE].filter((h) => Number(h.replace("px", "")) <= 48).join(", ")}`).toEqual([]);
  });
});

// ============================================================
// Token foundation: elevation · border ramp · interaction states · motion
// ============================================================

const THEME_CSS = readFileSync(join(SRC, "tailwind.css"), "utf8");
const norm = (value: string) => value.replace(/\s+/g, " ").trim().toLowerCase();
const cssValue = (token: string): string | undefined => {
  const match = new RegExp(`${token}\\s*:\\s*([^;]+);`).exec(THEME_CSS);
  return match ? norm(match[1]) : undefined;
};

/** First shadow layer's vertical offset and blur, e.g. "0 8px 32px rgba(…)" → [8, 32]. */
function shadowGeometry(shadow: string): [number, number] {
  const m = /^0 (\d+)px (\d+)px/.exec(shadow.trim());
  if (!m) throw new Error(`unparseable shadow: ${shadow}`);
  return [Number(m[1]), Number(m[2])];
}

describe("token foundation", () => {
  it("has a four-step overlay-only elevation ramp", () => {
    expect(Object.keys(palette.ELEVATION).map(Number).sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
    expect(palette.ELEVATION[0]).toBe("none");
    // The dialog step is the existing shadow: wiring the ramp changes nothing.
    expect(palette.ELEVATION[3]).toBe(palette.DIALOG_SHADOW);
    const geometry = ([1, 2, 3] as const).map((level) => shadowGeometry(palette.ELEVATION[level]));
    for (let i = 1; i < geometry.length; i += 1) {
      expect(geometry[i][0], `offset must rise at step ${i + 1}`).toBeGreaterThan(geometry[i - 1][0]);
      expect(geometry[i][1], `blur must rise at step ${i + 1}`).toBeGreaterThan(geometry[i - 1][1]);
    }
  });

  it("assigns elevation to overlays only, never a card", () => {
    expect(Object.keys(palette.ELEVATION_ROLES).sort()).toEqual(["dialog", "drawer", "popover", "toast"]);
    expect(palette.ELEVATION_POPOVER).toBe(palette.ELEVATION[palette.ELEVATION_ROLES.popover]);
    expect(palette.ELEVATION_TOAST).toBe(palette.ELEVATION[palette.ELEVATION_ROLES.toast]);
    expect(palette.ELEVATION_DIALOG).toBe(palette.ELEVATION[palette.ELEVATION_ROLES.dialog]);
    expect(palette.ELEVATION_DRAWER).toBe(palette.ELEVATION[palette.ELEVATION_ROLES.drawer]);
    for (const level of Object.values(palette.ELEVATION_ROLES)) expect(level).toBeGreaterThan(0);
  });

  it("keeps the three-step border ramp on the canonical border tokens", () => {
    expect(palette.BORDER_RAMP).toEqual({
      subtle: palette.BORDER_SUBTLE,
      base: palette.BORDER,
      strong: palette.BORDER_STRONG,
    });
    expect(palette.BORDER_RAMP.base).toBe(palette.BORDER_DEFAULT);
  });

  it("derives the control boundary token and mirrors it in both schemes", () => {
    // Outside the decorative ramp on purpose: the ramp is section hairlines,
    // the control boundary is a meaningful graphic that must hold >= 3:1
    // (contrast.test.ts). Same muted anchor as BORDER_STRONG, one alpha step
    // up — the darkest 0.05 step that clears the raised surface.
    expect(palette.BORDER_CONTROL).toBe(palette.alpha(palette.TEXT_MUTED, 0.65));
    expect(Object.values(palette.BORDER_RAMP)).not.toContain(palette.BORDER_CONTROL);
    expect(cssValue("--color-fin-border-control")).toBe(norm(palette.BORDER_CONTROL));
    const block = /:root\[data-color-scheme="light"\]\s*\{([\s\S]*?)\}/.exec(THEME_CSS)?.[1];
    expect(block, "no light theme block").toBeTruthy();
    const light = /--color-fin-border-control\s*:\s*([^;]+);/.exec(block!)?.[1];
    expect(light && norm(light), "light control boundary must retint to the light muted anchor").toBe(
      "rgba(91, 100, 114, 0.75)",
    );
  });

  it("points every form control at the control boundary, not the decorative hairline", () => {
    const controls = [
      "ui/inputs/TextInput.tsx",
      "ui/inputs/Select.tsx",
      "ui/inputs/MultiSelect.tsx",
      "ui/inputs/Checkbox.tsx",
      "ui/inputs/Switch.tsx",
      "ui/inputs/Textarea.tsx",
      "ui/inputs/NumberInput.tsx",
      "ui/inputs/PasswordInput.tsx",
      "ui/inputs/SegmentedControl.tsx",
    ];
    for (const rel of controls) {
      const source = readFileSync(join(SRC, rel), "utf8");
      expect(source, `${rel} must paint its boundary with the control token`).toContain(
        "var(--color-fin-border-control)",
      );
      expect(source, `${rel} must not paint its boundary with the decorative hairline`).not.toContain(
        "var(--color-fin-border)",
      );
    }
  });

  it("derives every interaction-state layer from an anchor with alpha()", () => {
    expect(palette.STATE_HOVER).toBe(palette.alpha(palette.TEXT, 0.06));
    expect(palette.STATE_ACTIVE).toBe(palette.alpha(palette.TEXT, 0.07));
    expect(palette.STATE_SELECTED).toBe(palette.alpha(palette.PRIMARY, 0.12));
    expect(palette.STATE_FOCUS).toBe(palette.alpha(palette.PRIMARY, 0.9));
    expect(palette.STATE_DISABLED).toBe(palette.alpha(palette.TEXT_MUTED, 0.12));
    for (const [name, value] of Object.entries(palette.INTERACTION_STATES)) {
      expect(value, `${name} must be an alpha tint, not a solid`).toMatch(/^rgba\(/);
    }
    expect(palette.INTERACTION_STATES).toEqual({
      hover: palette.STATE_HOVER,
      active: palette.STATE_ACTIVE,
      selected: palette.STATE_SELECTED,
      focus: palette.STATE_FOCUS,
      disabled: palette.STATE_DISABLED,
    });
  });

  it("has an ordered duration ladder and well-formed easings", () => {
    const ms = [palette.MOTION_DURATION_FAST, palette.MOTION_DURATION_BASE, palette.MOTION_DURATION_SLOW].map(
      (value) => Number(value.replace("ms", "")),
    );
    expect(ms.every(Number.isFinite)).toBe(true);
    expect(ms[0]).toBeLessThan(ms[1]);
    expect(ms[1]).toBeLessThan(ms[2]);
    for (const easing of [palette.MOTION_EASING_STANDARD, palette.MOTION_EASING_EMPHASIZED]) {
      expect(easing).toMatch(/^cubic-bezier\(\d(?:\.\d+)?, \d(?:\.\d+)?, \d(?:\.\d+)?, 1\)$/);
    }
    expect(palette.MOTION_EASING_STANDARD).not.toBe(palette.MOTION_EASING_EMPHASIZED);
    expect(palette.MOTION).toEqual({
      fast: palette.MOTION_DURATION_FAST,
      base: palette.MOTION_DURATION_BASE,
      slow: palette.MOTION_DURATION_SLOW,
      standard: palette.MOTION_EASING_STANDARD,
      emphasized: palette.MOTION_EASING_EMPHASIZED,
    });
  });

  it("mirrors elevation and motion into tailwind.css", () => {
    const mismatched: string[] = [];
    for (const level of [0, 1, 2, 3] as const) {
      const expected = norm(palette.ELEVATION[level]);
      const actual = cssValue(`--elevation-${level}`);
      if (actual !== expected) mismatched.push(`--elevation-${level}: css=${actual} palette=${expected}`);
    }
    const motion: Array<[string, string]> = [
      ["--motion-duration-fast", palette.MOTION_DURATION_FAST],
      ["--motion-duration-base", palette.MOTION_DURATION_BASE],
      ["--motion-duration-slow", palette.MOTION_DURATION_SLOW],
      ["--motion-easing-standard", palette.MOTION_EASING_STANDARD],
      ["--motion-easing-emphasized", palette.MOTION_EASING_EMPHASIZED],
    ];
    for (const [token, expected] of motion) {
      const actual = cssValue(token);
      if (actual !== norm(expected)) mismatched.push(`${token}: css=${actual} palette=${expected}`);
    }
    expect(mismatched, mismatched.join("\n")).toEqual([]);
  });

  it("mirrors every state layer and text ink into tailwind.css", () => {
    const tokens: Array<[string, string]> = [
      ["--color-fin-state-hover", palette.STATE_HOVER],
      ["--color-fin-state-active", palette.STATE_ACTIVE],
      ["--color-fin-state-selected", palette.STATE_SELECTED],
      ["--color-fin-state-focus", palette.STATE_FOCUS],
      ["--color-fin-state-disabled", palette.STATE_DISABLED],
      ["--color-fin-text-hover", palette.TEXT_HOVER],
      ["--color-fin-text-active", palette.TEXT_ACTIVE],
      ["--color-fin-text-selected", palette.TEXT_SELECTED],
      ["--color-fin-text-focus", palette.TEXT_FOCUS],
      ["--color-fin-text-disabled", palette.TEXT_DISABLED],
    ];
    const mismatched = tokens
      .filter(([token, expected]) => cssValue(token) !== norm(expected))
      .map(([token, expected]) => `${token}: css=${cssValue(token)} palette=${expected}`);
    expect(mismatched, mismatched.join("\n")).toEqual([]);
  });
});
