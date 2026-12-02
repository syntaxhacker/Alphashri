// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as palette from "@/ui/palette";
import { contrastRatio } from "@/utils/contrast";

/** /options is the app design system, not a standalone blue ramp. */
const ALIASES: ReadonlyArray<[string, string]> = [
  ["OPTIONS_BG", "BG"],
  ["OPTIONS_SURFACE", "SURFACE"],
  ["OPTIONS_RAISED", "SURFACE_ALT"],
  ["OPTIONS_BORDER", "BORDER"],
  ["OPTIONS_TEXT", "TEXT"],
  ["OPTIONS_MUTED", "TEXT_MUTED"],
  ["OPTIONS_ACCENT", "PRIMARY"],
  ["OPTIONS_SELECT", "PRIMARY"],
  ["OPTIONS_CALL", "INFO"],
  ["OPTIONS_PUT", "WARNING"],
  ["OPTIONS_PROFIT", "POSITIVE"],
  ["OPTIONS_LOSS", "NEGATIVE"],
  ["OPTIONS_WARN", "WARNING"],
];

const SURFACES = [palette.BG, palette.SURFACE, palette.SURFACE_ALT] as const;
const INKS = [
  ["TEXT", palette.OPTIONS_TEXT],
  ["MUTED", palette.OPTIONS_MUTED],
  ["ACCENT", palette.OPTIONS_ACCENT],
  ["CALL", palette.OPTIONS_CALL],
  ["PUT", palette.OPTIONS_PUT],
  ["PROFIT", palette.OPTIONS_PROFIT],
  ["LOSS", palette.OPTIONS_LOSS],
  ["WARN", palette.OPTIONS_WARN],
  ["SELECT", palette.OPTIONS_SELECT],
] as const;

describe("options palette tokens", () => {
  it.each(ALIASES)("%s is an alias of the %s design-system token", (name, alias) => {
    expect(palette[name as keyof typeof palette], name).toBe(palette[alias as keyof typeof palette]);
  });

  it("declares every OPTIONS_* export as a token alias, never a raw hex", () => {
    const source = readFileSync(new URL("../ui/palette.ts", import.meta.url), "utf8");
    const lines = source.split("\n").filter((line) => line.startsWith("export const OPTIONS_"));
    expect(lines).toHaveLength(ALIASES.length);
    for (const line of lines) {
      expect(line, line).not.toMatch(/#[0-9a-fA-F]{6}/);
      expect(line, line).toMatch(/= [A-Z_]+;/);
    }
  });

  it("introduces no colour outside the app design-system anchors", () => {
    const ds = new Set<string>([
      palette.BG, palette.SURFACE, palette.SURFACE_ALT, palette.BORDER,
      palette.TEXT, palette.TEXT_MUTED, palette.PRIMARY, palette.INFO,
      palette.WARNING, palette.POSITIVE, palette.NEGATIVE,
    ]);
    for (const [name] of ALIASES) {
      const value = palette[name as keyof typeof palette];
      expect(ds.has(value as string), `${name} = ${value} is not a DS anchor`).toBe(true);
    }
  });

  it("keeps every adjacent surface step and the hairline perceptible", () => {
    const steps = [
      ["BG -> SURFACE", palette.OPTIONS_BG, palette.OPTIONS_SURFACE],
      ["SURFACE -> RAISED", palette.OPTIONS_SURFACE, palette.OPTIONS_RAISED],
      ["RAISED -> BORDER", palette.OPTIONS_RAISED, palette.OPTIONS_BORDER],
    ] as const;
    for (const [label, a, b] of steps) {
      const ratio = contrastRatio(a, b);
      expect(ratio, `${label} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(1.15);
    }
  });

  it.each(SURFACES)("keeps every options ink at AA text contrast on %s", (surface) => {
    for (const [name, ink] of INKS) {
      const ratio = contrastRatio(ink, surface);
      expect(ratio, `${name} ${ink} on ${surface} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps call/put/profit/loss distinct and the chrome aliases deliberate", () => {
    const dataInks = [palette.OPTIONS_CALL, palette.OPTIONS_PUT, palette.OPTIONS_PROFIT, palette.OPTIONS_LOSS];
    expect(new Set(dataInks).size).toBe(dataInks.length);
    // Selection reuses the amber accent; the warning ink reuses the put/warning
    // anchor. Neither is a new hue — text carries the meaning.
    expect(palette.OPTIONS_SELECT).toBe(palette.OPTIONS_ACCENT);
    expect(palette.OPTIONS_WARN).toBe(palette.OPTIONS_PUT);
  });
});
