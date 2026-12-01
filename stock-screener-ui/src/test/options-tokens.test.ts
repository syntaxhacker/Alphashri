// @vitest-environment node
import { describe, expect, it } from "vitest";
import * as palette from "@/ui/palette";
import { contrastRatio } from "@/utils/contrast";

const TOKENS = {
  OPTIONS_BG: "#070B14",
  OPTIONS_SURFACE: "#0F1C30",
  OPTIONS_RAISED: "#162A46",
  OPTIONS_BORDER: "#243A5C",
  OPTIONS_TEXT: "#E8EEF8",
  OPTIONS_MUTED: "#8DA2BD",
  OPTIONS_ACCENT: "#4C8DFF",
  OPTIONS_CALL: "#5AA9FF",
  OPTIONS_PUT: "#FFA94D",
  OPTIONS_PROFIT: "#31D0A0",
  OPTIONS_LOSS: "#FF6B6B",
  OPTIONS_WARN: "#F5C451",
  OPTIONS_SELECT: "#A78BFA",
} as const;

const SURFACES = [palette.OPTIONS_BG, palette.OPTIONS_SURFACE, palette.OPTIONS_RAISED];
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
  it("pins every token to the plan", () => {
    for (const [name, expected] of Object.entries(TOKENS)) {
      expect(palette[name as keyof typeof palette], name).toBe(expected);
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

  it("keeps the semantic inks distinct so colour never collapses two meanings", () => {
    const semantic = INKS.slice(2).map(([, ink]) => ink);
    expect(new Set(semantic).size).toBe(semantic.length);
  });
});
