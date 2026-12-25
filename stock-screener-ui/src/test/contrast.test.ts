import { describe, expect, it } from "vitest";
import {
  BG,
  BORDER,
  BORDER_CONTROL,
  BORDER_STRONG,
  BORDER_SUBTLE,
  CHART_AXIS,
  CHART_GRID,
  CHART_LABEL,
  CHART_MUTED,
  CHART_OVERLAY,
  CHART_PRIMARY,
  CHART_TV_BG,
  CHART_SCALE_DIVERGING,
  CHART_SECONDARY,
  CHART_SERIES,
  INFO,
  LEVEL_CALL_WALL,
  LEVEL_MAX_PAIN,
  LEVEL_PUT_WALL,
  LEVEL_RESISTANCE,
  LEVEL_SUPPORT,
  NEGATIVE,
  OI_CALL,
  OI_PUT,
  POSITIVE,
  PRIMARY,
  ROTATION_IMPROVING,
  ROTATION_LAGGING,
  ROTATION_LEADING,
  ROTATION_WEAKENING,
  STATE_ACTIVE,
  STATE_DISABLED,
  STATE_FOCUS,
  STATE_HOVER,
  STATE_SELECTED,
  SURFACE,
  SURFACE_ALT,
  TEXT,
  TEXT_ACTIVE,
  TEXT_DISABLED,
  TEXT_FOCUS,
  TEXT_HOVER,
  TEXT_MUTED,
  TEXT_SELECTED,
  TV_ENTRY_LONG,
  TV_ENTRY_LONG_TINT,
  TV_ENTRY_SELL,
  TV_ENTRY_SHORT,
  TV_ENTRY_SHORT_TINT,
  TV_EXIT_LOSS,
  TV_EXIT_LOSS_TINT,
  TV_EXIT_NEUTRAL,
  TV_EXIT_NEUTRAL_TINT,
  TV_EXIT_PROFIT,
  TV_EXIT_PROFIT_TINT,
  TV_TRADE_MARKER_COLORS,
  VIZ_BG,
  VIZ_DOWN,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_SCALE_PNL,
  VIZ_TEXT,
  VIZ_UP,
  WARNING,
  ORDERFLOW_ASK,
  ORDERFLOW_BID,
  ORDERFLOW_BUY,
  ORDERFLOW_CANDLE_DOWN,
  ORDERFLOW_CANDLE_UP,
  ORDERFLOW_POC,
  ORDERFLOW_PRINT_BUY,
  ORDERFLOW_PRINT_SELL,
  ORDERFLOW_SELL,
  ORDERFLOW_UNUSUAL,
  DOI_ADDED,
  DOI_ADDED_PILL_TEXT,
  DOI_AFTER_FELL,
  DOI_AFTER_FLAT,
  DOI_AFTER_RALLY,
  DOI_CLOSED,
  DOI_CLOSED_PILL_TEXT,
  DOI_MOMENT_PILL,
  DOI_PILL_TEXT,
} from "@/ui/palette";
import {
  compositeOver,
  contrastRatio,
  parseColor,
  pickTextColor,
  relativeLuminance,
} from "@/utils/contrast";
import * as palette from "@/ui/palette";

const AA_TEXT = 4.5;
const AA_GRAPHIC = 3;

/** Every token that can appear behind text, as an ink, or as a rail/graphic. */
const SEMANTIC_TOKENS = [
  ["POSITIVE", POSITIVE],
  ["NEGATIVE", NEGATIVE],
  ["WARNING", WARNING],
  ["INFO", INFO],
  ["PRIMARY", PRIMARY],
  ["OI_CALL", OI_CALL],
  ["OI_PUT", OI_PUT],
  ["LEVEL_CALL_WALL", LEVEL_CALL_WALL],
  ["LEVEL_PUT_WALL", LEVEL_PUT_WALL],
  ["LEVEL_MAX_PAIN", LEVEL_MAX_PAIN],
  ["LEVEL_SUPPORT", LEVEL_SUPPORT],
  ["LEVEL_RESISTANCE", LEVEL_RESISTANCE],
] as const;

/** Tints used behind text — every one must keep the off-white ink legible. */
const TINT_ALPHAS = [0.08, 0.1, 0.12, 0.14] as const;

type ContrastCase = { label: string; fg: string; bg: string; min: number };

const matrix: ContrastCase[] = [];
for (const [name, token] of SEMANTIC_TOKENS) {
  for (const alpha of TINT_ALPHAS) {
    matrix.push({
      label: `TEXT / ${name}@${alpha} tint`,
      fg: TEXT,
      bg: compositeOver(token, SURFACE, alpha),
      min: AA_TEXT,
    });
  }
  matrix.push({ label: `${name} as ink on SURFACE`, fg: token, bg: SURFACE, min: AA_TEXT });
  matrix.push({ label: `${name} as 2px rail on SURFACE`, fg: token, bg: SURFACE, min: AA_GRAPHIC });
  matrix.push({
    label: `pickTextColor on ${name} fill`,
    fg: pickTextColor(token),
    bg: token,
    min: AA_TEXT,
  });
}

const ORDERFLOW_TOKENS = [
  ["ORDERFLOW_BID", ORDERFLOW_BID],
  ["ORDERFLOW_ASK", ORDERFLOW_ASK],
  ["ORDERFLOW_BUY", ORDERFLOW_BUY],
  ["ORDERFLOW_SELL", ORDERFLOW_SELL],
  ["ORDERFLOW_UNUSUAL", ORDERFLOW_UNUSUAL],
  ["ORDERFLOW_POC", ORDERFLOW_POC],
  ["ORDERFLOW_CANDLE_UP", ORDERFLOW_CANDLE_UP],
  ["ORDERFLOW_CANDLE_DOWN", ORDERFLOW_CANDLE_DOWN],
  ["ORDERFLOW_PRINT_BUY", ORDERFLOW_PRINT_BUY],
  ["ORDERFLOW_PRINT_SELL", ORDERFLOW_PRINT_SELL],
] as const;

for (const [name, token] of ORDERFLOW_TOKENS) {
  matrix.push({ label: `${name} as ink on SURFACE`, fg: token, bg: SURFACE, min: AA_TEXT });
  matrix.push({ label: `${name} as 2px rail on SURFACE`, fg: token, bg: SURFACE, min: AA_GRAPHIC });
  matrix.push({
    label: `pickTextColor on ${name} fill`,
    fg: pickTextColor(token),
    bg: token,
    min: AA_TEXT,
  });
}

// Footprint numbers sit on the composite cell fill, not on the panel. The
// renderer picks the better ink per half; every band must still clear 4.5:1.
for (const [name, token] of [
  ["ORDERFLOW_BUY", ORDERFLOW_BUY],
  ["ORDERFLOW_SELL", ORDERFLOW_SELL],
] as const) {
  for (const alpha of [0.34, 0.4, 0.45, 0.47, 0.82, 0.85, 0.92]) {
    const fill = compositeOver(token, VIZ_PANEL, alpha);
    matrix.push({
      label: `footprint ${name}@${alpha} ink on cell`,
      fg: pickTextColor(fill),
      bg: fill,
      min: AA_TEXT,
    });
  }
}

describe("contrast — WCAG maths", () => {
  it("white on black is 21:1 and identical colours are 1:1", () => {
    expect(contrastRatio("#FFFFFF", "#000000")).toBeCloseTo(21, 1);
    expect(contrastRatio(TEXT, TEXT)).toBeCloseTo(1, 5);
  });

  it("text on every surface clears AA", () => {
    expect(contrastRatio(TEXT, BG)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(TEXT, SURFACE)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(TEXT, SURFACE_ALT)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(TEXT_MUTED, SURFACE)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(TEXT_MUTED, SURFACE_ALT)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("semantic colours clear AA as text and graphics", () => {
    expect(contrastRatio(POSITIVE, SURFACE)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(NEGATIVE, SURFACE)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(INFO, SURFACE)).toBeGreaterThanOrEqual(AA_TEXT);
    // Decorative hairlines are intentionally below 3:1; meaningful rails are
    // checked by the OI cases below and by the generated matrix.
  });

  it("never puts the off-white ink directly on a solid OI fill", () => {
    // #E8E8E8 on #2FA36B / #E5606A measures ~2.6:1 — the defect this utility
    // exists to prevent. The readable ink is the dark page token.
    expect(contrastRatio(TEXT, OI_CALL)).toBeLessThan(AA_TEXT);
    expect(contrastRatio(TEXT, OI_PUT)).toBeLessThan(AA_TEXT);
    expect(pickTextColor(OI_CALL)).toBe(BG);
    expect(pickTextColor(OI_PUT)).toBe(BG);
    expect(contrastRatio(pickTextColor(OI_CALL), OI_CALL)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(pickTextColor(OI_PUT), OI_PUT)).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it("keeps text readable over the low-alpha OI tint used in the cell", () => {
    const callTint = compositeOver(OI_CALL, SURFACE, 0.14);
    const putTint = compositeOver(OI_PUT, SURFACE, 0.14);
    expect(contrastRatio(TEXT, callTint)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(TEXT, putTint)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe("contrast — orderflow footprint new composites", () => {
  it("POC dot clears AA as a graphic", () => {
    // POC_INK solid on the plot panel.
    expect(contrastRatio(ORDERFLOW_POC, VIZ_PANEL)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });
  it("value-area bracket clears AA as a graphic", () => {
    expect(contrastRatio(VIZ_MUTED, VIZ_PANEL)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });
  it("single imbalance rail clears AA as a graphic", () => {
    expect(contrastRatio(ORDERFLOW_UNUSUAL, VIZ_PANEL)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });
  it("stacked imbalance rail clears AA as a graphic", () => {
    const fill = compositeOver(ORDERFLOW_UNUSUAL, VIZ_PANEL, 0.95);
    expect(contrastRatio(pickTextColor(fill), fill)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe("contrast — RelVolView 1D change ink clears AA", () => {
  const ONE_D_CHANGE_CASES: ContrastCase[] = [
    { label: "RelVolView 1D VIZ_UP ink on VIZ_BG", fg: VIZ_UP, bg: VIZ_BG, min: AA_TEXT },
    { label: "RelVolView 1D VIZ_DOWN ink on VIZ_BG", fg: VIZ_DOWN, bg: VIZ_BG, min: AA_TEXT },
    { label: "RelVolView 1D VIZ_TEXT ink on VIZ_BG", fg: VIZ_TEXT, bg: VIZ_BG, min: AA_TEXT },
  ];

  it.each(ONE_D_CHANGE_CASES)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(
      min,
    );
  });
});

describe("contrast — every semantic tint behind text", () => {
  it.each(matrix)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(
      min,
    );
  });
});

describe("contrast — report level/OI tint pairs", () => {
  it("keeps the walls new-OI cell ink readable at both ends of its alpha ramp", () => {
    // newOiTint tints with LEVEL_MAX_PAIN between 6% and 12% over the panel.
    for (const [name, alpha] of [["min", 0.06], ["max", 0.12]] as const) {
      const bg = compositeOver(LEVEL_MAX_PAIN, SURFACE, alpha);
      for (const [inkName, ink] of [["POSITIVE", POSITIVE], ["NEGATIVE", NEGATIVE], ["TEXT", TEXT]] as const) {
        const ratio = contrastRatio(ink, bg);
        expect(ratio, `${inkName} on LEVEL_MAX_PAIN@${name}=${alpha} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_TEXT);
      }
    }
  });

  it("keeps an AT level's side ink readable on its own tint", () => {
    const putAt = compositeOver(POSITIVE, SURFACE, 0.12);
    const callAt = compositeOver(NEGATIVE, SURFACE, 0.12);
    expect(contrastRatio(POSITIVE, putAt)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(NEGATIVE, callAt)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe("contrast — Index Report strip controls", () => {
  it("MOVERS EXPAND ink and border clear AA on the movers strip", () => {
    // The button is transparent on bg-fin-surface; the old text/border token
    // was fin-border (BORDER) at 1.39:1 — invisible against the strip.
    expect(contrastRatio(TEXT_MUTED, SURFACE)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(TEXT_MUTED, SURFACE)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it("active dock sub-label ink clears AA on the amber tab fill", () => {
    // The inactive muted ink measures 1.06:1 on PRIMARY; the readable ink is
    // chosen by the same pickTextColor helper the rest of the palette uses.
    expect(pickTextColor(PRIMARY)).toBe(BG);
    expect(contrastRatio(pickTextColor(PRIMARY), PRIMARY)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe("contrast — report route axe-incomplete glyphs and caption", () => {
  // axe color-contrast lands in "incomplete" on the report route for nodes it
  // cannot classify: lone-symbol disclosure glyphs (nonBmp) and the LAST DATA
  // caption over the chart canvas (imgNode). The glyphs are meaningful
  // graphics (WCAG >= 3:1), but every pair below also clears the 4.5:1 text
  // floor, so no token change is needed — these cases pin the measured pass.
  const REPORT_ROUTE_CASES: ContrastCase[] = [
    // Desk-dock tab glyphs/index/summary (unselected): TEXT_MUTED subInk on
    // the SURFACE_ALT tab fill; the plan-reasons subtle glyph inherits the
    // same muted ink on the transparent button over the SURFACE_ALT hero.
    {
      label: "desk-dock unselected glyph + plan-reasons glyph: TEXT_MUTED on SURFACE_ALT",
      fg: TEXT_MUTED,
      bg: SURFACE_ALT,
      min: AA_TEXT,
    },
    // Desk-dock tab glyphs/index/summary (selected): readable ink on PRIMARY.
    {
      label: "desk-dock selected glyph: pickTextColor(PRIMARY) on PRIMARY",
      fg: pickTextColor(PRIMARY),
      bg: PRIMARY,
      min: AA_TEXT,
    },
    // ALL STATS tape toggle: PRIMARY ink (button text + ▸ glyph span) on the
    // transparent subtle button over the SURFACE_ALT hero band.
    { label: "tape toggle ink: PRIMARY on SURFACE_ALT", fg: PRIMARY, bg: SURFACE_ALT, min: AA_TEXT },
    // LAST DATA chart caption: TEXT_MUTED on its own SURFACE@0.86 pill; the
    // lightest surface the canvas overlay can sit on is SURFACE_ALT, so the
    // composite over SURFACE_ALT is the worst-case envelope.
    {
      label: "LAST DATA caption: TEXT_MUTED on SURFACE@0.86 over SURFACE_ALT",
      fg: TEXT_MUTED,
      bg: compositeOver(SURFACE, SURFACE_ALT, 0.86),
      min: AA_TEXT,
    },
  ];

  it.each(REPORT_ROUTE_CASES)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(min);
    // The glyph pairs are graphics, so the 3:1 floor is implied by the text
    // assertion above; keep it explicit so a future ink swap to a
    // graphic-only pass still reads as a deliberate, labelled choice.
    expect(ratio).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });
});

describe("contrast — narrow-viewport scroll cues and focus rings", () => {
  // The "Scroll sideways →" affordance and the sector/options trailing-arrow
  // overflow cues paint text-fin-primary (amber) on bg-fin-surface. Both CSS
  // custom properties are pinned in src/tailwind.css to PRIMARY / SURFACE.
  const CUE_TEXT_CASES = [
    ["Scroll sideways → cue", PRIMARY, SURFACE],
    ["sector overflow cue", PRIMARY, SURFACE],
    ["options overflow cue", PRIMARY, SURFACE],
  ] as const;

  it.each(CUE_TEXT_CASES)("%s keeps amber ink at >= 4.5:1 on the surface", (_cue, fg, bg) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${AA_TEXT}:1`).toBeGreaterThanOrEqual(
      AA_TEXT,
    );
  });

  it("keeps the primary focus ring visible against the page background", () => {
    // ring-fin-primary / outline-fin-primary is a meaningful non-text
    // indicator, so WCAG needs >= 3:1 here rather than the 4.5:1 text floor.
    const ratio = contrastRatio(PRIMARY, BG);
    expect(ratio, `${PRIMARY} on ${BG} = ${ratio.toFixed(2)}:1, need >= ${AA_GRAPHIC}:1`).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
  });
});

describe("contrast — Badge light-variant ink on its 12% wash", () => {
  type BadgeInk = readonly [tone: string, anchor: string, ink: string, wash: string];

  // Washes are `color-mix(in srgb, <anchor> 12%, transparent)` composited over
  // the theme surface; the ink is the `--ui-badge-<tone>-text` token value.
  const DARK: readonly BadgeInk[] = [
    ["primary", PRIMARY, "#F2C884", "#2b251e"],
    ["positive", POSITIVE, "#5EAA82", "#162725"],
    ["negative", NEGATIVE, "#E88A91", "#2c1f25"],
    ["warning", WARNING, "#D4C48A", "#29251e"],
    ["info", INFO, "#86A0C1", "#1a2533"],
    ["muted", TEXT_MUTED, "#C4C4C4", "#23262b"],
  ];
  const LIGHT: readonly BadgeInk[] = [
    ["primary", "#9A5D05", "#8A5204", "#f3ece1"],
    ["positive", "#12724A", "#12724A", "#e3eee9"],
    ["negative", "#B3261E", "#B3261E", "#f6e5e4"],
    ["warning", "#7A560D", "#7A560D", "#efebe2"],
    ["info", "#1F5FA8", "#1F5FA8", "#e4ecf5"],
    ["muted", "#5B6472", "#5B6472", "#ebecee"],
  ];
  const cases = [
    ...DARK.map(([tone, anchor, ink, wash]) => ({ theme: "dark", tone, anchor, ink, wash, surface: SURFACE })),
    ...LIGHT.map(([tone, anchor, ink, wash]) => ({ theme: "light", tone, anchor, ink, wash, surface: "#FFFFFF" })),
  ];

  it.each(cases)("$theme $tone ink clears AA on the derived wash", ({ anchor, ink, wash, surface }) => {
    expect(compositeOver(anchor, surface, 0.12)).toBe(wash);
    const ratio = contrastRatio(ink, wash);
    expect(ratio, `${ink} on ${wash} = ${ratio.toFixed(2)}:1, need >= ${AA_TEXT}:1`).toBeGreaterThanOrEqual(
      AA_TEXT,
    );
  });
});

describe("contrast — hostile input never throws", () => {
  const bad = [undefined, null, 42, {}, Number.NaN] as unknown as string[];

  it("parseColor returns a safe default instead of throwing", () => {
    for (const value of bad) {
      expect(() => parseColor(value), String(value)).not.toThrow();
      expect(parseColor(value), String(value)).toEqual({ r: 0, g: 0, b: 0 });
    }
  });

  it("pickTextColor returns a safe default for bad input instead of throwing", () => {
    for (const value of bad) {
      expect(() => pickTextColor(value), String(value)).not.toThrow();
      expect(pickTextColor(value), String(value)).toBe(TEXT);
    }
  });

  it("still picks correctly for real colours", () => {
    expect(pickTextColor(OI_CALL)).toBe(BG);
    expect(pickTextColor(BG)).toBe(TEXT);
  });
});

/**
 * The market map's mid-tones are the hardest fills: the diverging ramp crosses
 * the luminance band where neither off-white nor near-black ink is comfortable.
 * Every token-derived stop must still clear 4.5:1 with one of the two inks.
 */
const HEATMAP_STOPS: readonly string[] =
  (palette as unknown as { VIRIDIS_STOPS?: readonly string[] }).VIRIDIS_STOPS ?? [];

describe("contrast — red-green market ramp is fully labelable", () => {
  it("picks a label ink clearing 4.5:1 for all 9 stops", () => {
    expect(HEATMAP_STOPS, "palette must export the 9 stops").toHaveLength(9);
    for (const [i, fill] of HEATMAP_STOPS.entries()) {
      const ink = pickTextColor(fill, "#FFFFFF");
      const ratio = contrastRatio(ink, fill);
      expect(ratio, `stop ${i} ${fill}: ${ink} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it("is diverging: red end, raised-surface neutral midpoint, green end", () => {
    const red = parseColor(HEATMAP_STOPS[0]!);
    const neutral = parseColor(HEATMAP_STOPS[4]!);
    const green = parseColor(HEATMAP_STOPS[8]!);
    expect(red.r).toBeGreaterThan(red.g);
    expect(green.g).toBeGreaterThan(green.r);
    expect(Math.abs(neutral.r - neutral.g)).toBeLessThan(10);
    expect(neutral.r).toBeLessThan(red.r);
    expect(neutral.g).toBeLessThan(green.g);
  });

  it("matches the token-derived heatmap spec exactly, so the ramp cannot drift", () => {
    // Four red fades, the raised-surface neutral, four green fades — each
    // derived from the same anchors the rest of the palette uses.
    expect(HEATMAP_STOPS[0]).toBe(compositeOver(NEGATIVE, SURFACE_ALT, 1));
    expect(HEATMAP_STOPS[3]).toBe(compositeOver(NEGATIVE, SURFACE_ALT, 0.25));
    expect(HEATMAP_STOPS[4]).toBe(SURFACE_ALT);
    expect(HEATMAP_STOPS[5]).toBe(compositeOver(POSITIVE, SURFACE_ALT, 0.25));
    expect(HEATMAP_STOPS[8]).toBe(compositeOver(POSITIVE, SURFACE_ALT, 1));
  });
});

describe("contrast — Range52 histogram bins on VIZ_PANEL", () => {
  // Every VIZ_SCALE_PNL stop is a Range52Histogram bin fill on the panel
  // (10 bins → 9 stops, middle two share neutral). Bins are meaningful
  // graphics, so 3:1 against the panel they sit on is the floor.
  const HISTOGRAM_BIN_CASES: ContrastCase[] = VIZ_SCALE_PNL.map((stop, index) => ({
    label: `Range52 histogram bin stop ${index} / VIZ_PANEL (graphic)`,
    fg: stop,
    bg: VIZ_PANEL,
    min: AA_GRAPHIC,
  }));

  it.each(HISTOGRAM_BIN_CASES)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(
      min,
    );
  });
});

describe("contrast — unified chart inks (blue/white family)", () => {
  // The unified family must read on every chart surface: the app page/panel
  // pair and the visualisation pair used by ECharts panels.
  const CHART_BACKGROUNDS = [
    ["BG", BG],
    ["SURFACE", SURFACE],
    ["VIZ_BG", VIZ_BG],
    ["VIZ_PANEL", VIZ_PANEL],
  ] as const;

  // Primary/secondary/muted are also used as text, so they carry the text floor.
  const INK_CASES: ContrastCase[] = [
    ["CHART_PRIMARY", CHART_PRIMARY],
    ["CHART_SECONDARY", CHART_SECONDARY],
    ["CHART_MUTED", CHART_MUTED],
  ].flatMap(([name, ink]) =>
    CHART_BACKGROUNDS.map(([bgName, bg]) => ({
      label: `${name} as ink on ${bgName}`,
      fg: ink,
      bg,
      min: AA_TEXT,
    })),
  );

  it.each(INK_CASES)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(
      min,
    );
  });

  // A series line is a meaningful graphic, not text: 3:1 on every surface.
  const SERIES_CASES: ContrastCase[] = CHART_SERIES.flatMap((ink, index) =>
    CHART_BACKGROUNDS.map(([bgName, bg]) => ({
      label: `CHART_SERIES[${index}] as line on ${bgName}`,
      fg: ink,
      bg,
      min: AA_GRAPHIC,
    })),
  );

  it.each(SERIES_CASES)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(
      min,
    );
  });

  it("orders the series ramp for adjacent-series contrast", () => {
    // Alternating luminance is the point of the order: a neighbouring series
    // must separate even when the chart draws them side by side.
    for (let i = 1; i < CHART_SERIES.length; i += 1) {
      const ratio = contrastRatio(CHART_SERIES[i - 1]!, CHART_SERIES[i]!);
      expect(ratio, `series ${i - 1}→${i} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(1.5);
    }
  });

  it("keeps labels at text contrast and the axis at graphic contrast", () => {
    for (const [bgName, bg] of CHART_BACKGROUNDS) {
      const label = contrastRatio(CHART_LABEL, bg);
      expect(label, `CHART_LABEL on ${bgName} = ${label.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        AA_TEXT,
      );
      const axis = contrastRatio(CHART_AXIS, bg);
      expect(axis, `CHART_AXIS on ${bgName} = ${axis.toFixed(2)}:1`).toBeGreaterThanOrEqual(
        AA_GRAPHIC,
      );
    }
  });

  it("keeps the grid perceptible but subordinate to the axis", () => {
    for (const [bgName, bg] of CHART_BACKGROUNDS) {
      const grid = contrastRatio(CHART_GRID, bg);
      const axis = contrastRatio(CHART_AXIS, bg);
      expect(grid, `CHART_GRID on ${bgName} = ${grid.toFixed(2)}:1`).toBeGreaterThanOrEqual(1.15);
      expect(grid, `grid ${grid.toFixed(2)} < axis ${axis.toFixed(2)} on ${bgName}`).toBeLessThan(
        axis,
      );
    }
  });

  describe("CHART_SCALE_DIVERGING", () => {
    it("has one stop per intensity step", () => {
      expect(CHART_SCALE_DIVERGING).toHaveLength(9);
    });

    it("keeps every stop a 3:1 graphic on VIZ_PANEL", () => {
      for (const [i, stop] of CHART_SCALE_DIVERGING.entries()) {
        const ratio = contrastRatio(stop, VIZ_PANEL);
        expect(ratio, `stop ${i} ${stop} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
          AA_GRAPHIC,
        );
      }
    });

    it("picks a 4.5:1 label ink for every stop", () => {
      for (const [i, stop] of CHART_SCALE_DIVERGING.entries()) {
        const ink = pickTextColor(stop);
        const ratio = contrastRatio(ink, stop);
        expect(ratio, `stop ${i} ${stop}: ${ink} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(
          AA_TEXT,
        );
      }
    });

    it("preserves direction: deep blue negative → neutral → light cyan positive", () => {
      const negative = parseColor(CHART_SCALE_DIVERGING[0]!);
      const positive = parseColor(CHART_SCALE_DIVERGING[8]!);
      // Blue dominates red at both ends: no red/green P&L coding.
      expect(negative.b).toBeGreaterThan(negative.r);
      expect(positive.b).toBeGreaterThan(positive.r);
      // Sign still reads by luminance: the negative end is the dark end.
      const lumNegative = relativeLuminance(CHART_SCALE_DIVERGING[0]!);
      const lumNeutral = relativeLuminance(CHART_SCALE_DIVERGING[4]!);
      const lumPositive = relativeLuminance(CHART_SCALE_DIVERGING[8]!);
      expect(lumNegative).toBeLessThan(lumNeutral);
      expect(lumNeutral).toBeLessThan(lumPositive);
    });
  });
});

describe("contrast — SectorPeriod dimmed fills on VIZ_PANEL", () => {
  // SectorPeriod cells composite each VIZ_SCALE_PNL stop over VIZ_PANEL at an
  // alpha between 0.30 (centre) and 0.65 (extremes); the single VIZ_TEXT ink
  // must clear AA on every emitted fill. The corners below are the envelope:
  // ink luminance falls as alpha rises, so alpha 0.65 per stop is the worst
  // case and 0.30 the palest. (Dimmed fills deliberately sit close to the
  // panel near centre, so the fill-vs-panel graphic pairs are carried by the
  // raw-stop registrations in the histogram block above, not re-asserted here.)
  const SECTOR_PERIOD_ALPHAS = [0.3, 0.65] as const;
  const SECTOR_PERIOD_CASES: ContrastCase[] = VIZ_SCALE_PNL.flatMap((stop, index) =>
    SECTOR_PERIOD_ALPHAS.map((alphaValue) => ({
      label: `SectorPeriod stop ${index} dimmed @${alphaValue} / VIZ_TEXT ink`,
      fg: VIZ_TEXT,
      bg: compositeOver(stop, VIZ_PANEL, alphaValue),
      min: AA_TEXT,
    })),
  );

  it.each(SECTOR_PERIOD_CASES)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(
      min,
    );
  });
});

describe("contrast — Progress labels on filled bars", () => {
  const PROGRESS_FILLS = [PRIMARY, POSITIVE, NEGATIVE, WARNING, INFO, TEXT_MUTED] as const;
  it("uses pickTextColor ink on every segmented fill", () => {
    for (const fill of PROGRESS_FILLS) {
      expect(contrastRatio(TEXT, fill)).toBeLessThan(AA_TEXT);
      expect(pickTextColor(fill)).toBe(BG);
      expect(contrastRatio(pickTextColor(fill), fill)).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });
  it("keeps the centred bar label readable over fill and rail", () => {
    for (const fill of PROGRESS_FILLS) {
      expect(contrastRatio(TEXT, compositeOver(fill, BORDER, 0.24))).toBeGreaterThanOrEqual(AA_TEXT);
    }
    expect(contrastRatio(TEXT, BORDER)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

/** Composite an rgba() token over an opaque surface, honouring the token's own alpha. */
function layerOver(layer: string, surface: string): string {
  const a = Number(/rgba\([^)]*,\s*([\d.]+)\)/.exec(layer)?.[1] ?? 1);
  return compositeOver(layer, surface, a);
}

const RAMP_SURFACES = [
  ["BG", BG],
  ["SURFACE", SURFACE],
  ["SURFACE_ALT", SURFACE_ALT],
] as const;

describe("contrast — surface ramp", () => {
  it("keeps every adjacent step and the hairline perceptible", () => {
    const steps = [
      ["BG -> SURFACE", BG, SURFACE],
      ["SURFACE -> SURFACE_ALT", SURFACE, SURFACE_ALT],
      ["SURFACE_ALT -> BORDER", SURFACE_ALT, BORDER],
    ] as const;
    for (const [label, a, b] of steps) {
      const ratio = contrastRatio(a, b);
      expect(ratio, `${label} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(1.15);
    }
  });
});

describe("contrast — border ramp", () => {
  it("strictly orders subtle < base < strong on every surface", () => {
    for (const [name, surface] of RAMP_SURFACES) {
      const subtle = contrastRatio(layerOver(BORDER_SUBTLE, surface), surface);
      const base = contrastRatio(layerOver(BORDER, surface), surface);
      const strong = contrastRatio(layerOver(BORDER_STRONG, surface), surface);
      expect(subtle, `${name}: subtle=${subtle.toFixed(2)} base=${base.toFixed(2)}`).toBeLessThan(base);
      expect(base, `${name}: base=${base.toFixed(2)} strong=${strong.toFixed(2)}`).toBeLessThan(strong);
    }
  });

  it("keeps the strong edge at >= 3:1 on page and panel", () => {
    // A 60%-muted hairline measures 2.92:1 on the raised surface; it is still
    // the strongest divider there, and an emphasized edge is decorative
    // structure rather than the sole indicator of a control. Page and panel are
    // where it is used as a meaningful outline, so those are the enforced pairs.
    for (const surface of [BG, SURFACE]) {
      const ratio = contrastRatio(layerOver(BORDER_STRONG, surface), surface);
      expect(ratio, `${surface} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_GRAPHIC);
    }
  });

  it("keeps the control boundary at >= 3:1 on every surface (R-25)", () => {
    // A control's outline is a meaningful graphic, not a decorative hairline:
    // BORDER measures 1.19–1.61:1 on these surfaces, so form controls paint
    // BORDER_CONTROL instead. The tightest pair is the raised surface.
    for (const [name, surface] of RAMP_SURFACES) {
      const ratio = contrastRatio(layerOver(BORDER_CONTROL, surface), surface);
      expect(ratio, `control boundary on ${name} = ${ratio.toFixed(2)}:1, need >= ${AA_GRAPHIC}:1`).toBeGreaterThanOrEqual(
        AA_GRAPHIC,
      );
    }
  });

  it("orders the control boundary above the decorative ramp on every surface", () => {
    for (const [name, surface] of RAMP_SURFACES) {
      const control = contrastRatio(layerOver(BORDER_CONTROL, surface), surface);
      const strong = contrastRatio(layerOver(BORDER_STRONG, surface), surface);
      const base = contrastRatio(layerOver(BORDER, surface), surface);
      expect(control, `${name}: base=${base.toFixed(2)} strong=${strong.toFixed(2)} control=${control.toFixed(2)}`).toBeGreaterThan(
        strong,
      );
      expect(base, `${name}: decorative base stays the subtle hairline`).toBeLessThan(AA_GRAPHIC);
    }
  });
});

describe("contrast — interaction-state layers", () => {
  const LAYERS = [
    ["hover", STATE_HOVER],
    ["active", STATE_ACTIVE],
    ["selected", STATE_SELECTED],
    ["disabled", STATE_DISABLED],
  ] as const;
  const INKS = [
    ["TEXT", TEXT],
    ["TEXT_MUTED", TEXT_MUTED],
    ["TEXT_SELECTED", TEXT_SELECTED],
    ["TEXT_DISABLED", TEXT_DISABLED],
  ] as const;

  const cases: ContrastCase[] = RAMP_SURFACES.flatMap(([surfaceName, surface]) =>
    LAYERS.flatMap(([layerName, layer]) =>
      INKS.map(([inkName, ink]) => ({
        label: `${inkName} on ${layerName}@${surfaceName}`,
        fg: ink,
        bg: layerOver(layer, surface),
        min: AA_TEXT,
      })),
    ),
  );

  it.each(cases)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(min);
  });

  it("paints the focus ring at >= 3:1 on every surface", () => {
    for (const [name, surface] of RAMP_SURFACES) {
      const ring = layerOver(STATE_FOCUS, surface);
      const ratio = contrastRatio(ring, surface);
      expect(ratio, `focus ring ${ring} on ${name} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_GRAPHIC);
    }
  });

  it("keeps the text-state inks so the layers are never the only signal", () => {
    expect(TEXT_HOVER).toBe(TEXT);
    expect(TEXT_ACTIVE).toBe(TEXT);
    expect(TEXT_FOCUS).toBe(TEXT);
    expect(TEXT_SELECTED).toBe(PRIMARY);
    expect(TEXT_DISABLED).toBe(TEXT_MUTED);
  });
});

describe("contrast — ΔOI heatmap pills and verdict inks", () => {
  // Pill text sits directly on its saturated fill, so it must clear the text
  // floor; the cell/verdict inks are meaningful graphics, so 3:1 on the page.
  const DOI_CASES: ContrastCase[] = [
    { label: "DOI_ADDED_PILL_TEXT on DOI_ADDED (pill text)", fg: DOI_ADDED_PILL_TEXT, bg: DOI_ADDED, min: AA_TEXT },
    { label: "DOI_CLOSED_PILL_TEXT on DOI_CLOSED (pill text)", fg: DOI_CLOSED_PILL_TEXT, bg: DOI_CLOSED, min: AA_TEXT },
    { label: "DOI_PILL_TEXT on DOI_MOMENT_PILL (moment pill text)", fg: DOI_PILL_TEXT, bg: DOI_MOMENT_PILL, min: AA_TEXT },
    { label: "DOI_PILL_TEXT on DOI_AFTER_FELL (aftermath pill text)", fg: DOI_PILL_TEXT, bg: DOI_AFTER_FELL, min: AA_TEXT },
    { label: "DOI_PILL_TEXT on DOI_AFTER_RALLY (aftermath pill text)", fg: DOI_PILL_TEXT, bg: DOI_AFTER_RALLY, min: AA_TEXT },
    { label: "DOI_PILL_TEXT on DOI_AFTER_FLAT (aftermath pill text)", fg: DOI_PILL_TEXT, bg: DOI_AFTER_FLAT, min: AA_TEXT },
    { label: "LEVEL_CALL_WALL on BG backing (wall label text)", fg: LEVEL_CALL_WALL, bg: BG, min: AA_TEXT },
    { label: "LEVEL_PUT_WALL on BG backing (wall label text)", fg: LEVEL_PUT_WALL, bg: BG, min: AA_TEXT },
    { label: "DOI_ADDED as graphic on BG", fg: DOI_ADDED, bg: BG, min: AA_GRAPHIC },
    { label: "DOI_CLOSED as graphic on BG", fg: DOI_CLOSED, bg: BG, min: AA_GRAPHIC },
    { label: "DOI_AFTER_FELL as graphic on BG", fg: DOI_AFTER_FELL, bg: BG, min: AA_GRAPHIC },
    { label: "DOI_AFTER_RALLY as graphic on BG", fg: DOI_AFTER_RALLY, bg: BG, min: AA_GRAPHIC },
    { label: "DOI_AFTER_FLAT as graphic on BG", fg: DOI_AFTER_FLAT, bg: BG, min: AA_GRAPHIC },
  ];

  it.each(DOI_CASES)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(
      min,
    );
  });
});

/**
 * W3-A (contrast audit W1-F #1): the replay payoff heatmap
 * (`payoffHeatmapOption`) interpolated NEG@0.92 → POS@0.92 stops and picked
 * ink over BG, so the crossover band (~intensity 0.79-0.93) fell to ~4.15:1
 * (~4.14:1 over the SURFACE the transparent chart actually sits on). The fix
 * mirrors the workspace heatmap precedent (PayoffPanel HEATMAP_FILL_ALPHA_MAX
 * 0.55): cap both visualMap ends at 0.55 and composite the ink decision over
 * SURFACE. This sweep reads the builder's own stops + per-cell static ink
 * strings, so the ramp cannot drift back into the crossover band unnoticed.
 */
describe("contrast — replay payoff heatmap ramp clears AA at every intensity (W3-A)", () => {
  it("static per-cell ink clears 4.5:1 on the SURFACE-composited fill, both signs, endpoints capped at 0.55", async () => {
    const { buildPayoffOption } = await import("@/components/options/payoffHeatmapOption");
    const pnls = Array.from({ length: 201 }, (_, i) => i - 100);
    const opt = buildPayoffOption({
      matrix: {
        strikes: [24200],
        expiries: pnls.map((_, i) => `E${i}`),
        cells: [
          pnls.map((pnl) => ({
            pnl,
            intrinsic: pnl,
            timeValue: 1,
            spotPct: 0,
            priced: true,
            basis: "intrinsic+time" as const,
          })),
        ],
        spotRowIndex: 0,
      },
      legs: [],
      spot: 24200,
      domain: { min: -100, max: 100 },
    }) as unknown as {
      visualMap: { inRange: { color: string[] } };
      series: Array<{ data: Array<{ pnl: number; label: { color: unknown } }> }>;
    };
    const stops = opt.visualMap.inRange.color.map((raw) => {
      const match = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(raw);
      expect(match, raw).not.toBeNull();
      return { r: Number(match![1]), g: Number(match![2]), b: Number(match![3]), a: Number(match![4]) };
    });
    expect(stops).toHaveLength(5);
    expect(stops[0]!.a).toBe(0.55);
    expect(stops[4]!.a).toBe(0.55);
    const stopAts = [0, 0.25, 0.5, 0.75, 1];
    const fillAt = (pnl: number): string => {
      const at = (pnl + 100) / 200;
      let seg = stopAts.length - 2;
      for (let i = 0; i < stopAts.length - 1; i += 1) {
        if (at >= stopAts[i] && at <= stopAts[i + 1]) { seg = i; break; }
      }
      const lo = stops[seg]!;
      const hi = stops[seg + 1]!;
      const t = (at - stopAts[seg]!) / (stopAts[seg + 1]! - stopAts[seg]!);
      const mix = (a: number, b: number) => Math.round(a + (b - a) * t);
      const tone = `#${[mix(lo.r, hi.r), mix(lo.g, hi.g), mix(lo.b, hi.b)]
        .map((v) => v.toString(16).padStart(2, "0")).join("")}`;
      return compositeOver(tone, SURFACE, lo.a + (hi.a - lo.a) * t);
    };
    const data = opt.series[0]!.data;
    expect(data).toHaveLength(201);
    for (const datum of data) {
      // Per-datum static string (ECharts label colour is string-only; a
      // callback would be copied verbatim into the ZRender fill).
      expect(typeof datum.label.color).toBe("string");
      const fill = fillAt(datum.pnl);
      const ratio = contrastRatio(datum.label.color as string, fill);
      expect(ratio, `pnl ${datum.pnl} ink ${String(datum.label.color)} on ${fill} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_TEXT);
    }
    for (const [tone, stop] of [[NEGATIVE, stops[0]!], [POSITIVE, stops[4]!]] as const) {
      const ratio = contrastRatio(TEXT, compositeOver(tone, SURFACE, stop.a));
      expect(ratio, `${tone}@${stop.a} on SURFACE = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });
});

describe("contrast — rotation board quadrant chip@tint ink", () => {
  // Board quadrant chips fill at alpha(ROTATION_*, 0.18) over SURFACE and pick
  // their ink with pickTextColor(compositeOver(token, SURFACE, 0.18)).
  const QUADRANT_CHIP_CASES: ContrastCase[] = [
    ["ROTATION_LEADING", ROTATION_LEADING],
    ["ROTATION_IMPROVING", ROTATION_IMPROVING],
    ["ROTATION_WEAKENING", ROTATION_WEAKENING],
    ["ROTATION_LAGGING", ROTATION_LAGGING],
  ].map(([name, token]) => {
    const fill = compositeOver(token as string, SURFACE, 0.18);
    return {
      label: `quadrant chip ${name}@0.18 ink on tint`,
      fg: pickTextColor(fill),
      bg: fill,
      min: AA_TEXT,
    };
  });

  it.each(QUADRANT_CHIP_CASES)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(min);
  });
});

describe("contrast — RRG corner chips (RotationRrg DOM pills)", () => {
  // Pills carry TEXT (text-fin-text) on alpha(SURFACE, 0.72), painted over the
  // ECharts markArea quadrant field alpha(ROTATION_*, 0.13) on the SURFACE
  // panel (chart background is transparent). Axe reports the pills INCOMPLETE
  // because the effective background is a translucent chip over canvas, so the
  // composited pair is pinned here. The 7px quadrant dot is a graphic, not
  // text — the quadrant is also spelled out in the pill label — so it is held
  // to the graphic floor, not the text floor.
  const RRG_CORNER_CASES: ContrastCase[] = [
    ["ROTATION_LEADING", ROTATION_LEADING],
    ["ROTATION_IMPROVING", ROTATION_IMPROVING],
    ["ROTATION_WEAKENING", ROTATION_WEAKENING],
    ["ROTATION_LAGGING", ROTATION_LAGGING],
  ].flatMap(([name, token]) => {
    const field = compositeOver(token as string, SURFACE, 0.13);
    const chipBg = compositeOver(SURFACE, field, 0.72);
    return [
      {
        label: `RRG corner ${name} TEXT on chip over field`,
        fg: TEXT,
        bg: chipBg,
        min: AA_TEXT,
      },
      {
        label: `RRG corner ${name} dot on chip (graphic)`,
        fg: token as string,
        bg: chipBg,
        min: AA_GRAPHIC,
      },
    ];
  });

  it.each(RRG_CORNER_CASES)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(min);
  });
});

describe("contrast — pattern glyph/chip inks on SURFACE and active-row tint", () => {
  // Axe flagged the matrix TfGlyph spans (span[title^="1 pattern:"] >
  // .font-bold.leading-none) INCOMPLETE. The glyph sits directly on the row:
  // SURFACE, or PRIMARY@12% over SURFACE on the active row (TanStackTable
  // paints --color-fin-surface; getRowStyle paints alpha(PRIMARY, 0.12)).
  // PatternChip buttons instead sit on their badge wash over either row.
  // Both now use the dark `--ui-badge-*-text` ink (tailwind.css; the Badge
  // block above pins ink-on-wash/SURFACE): the raw NEGATIVE anchor measures
  // 4.48:1 on the active tint, badge text clears AA on every pair below.
  const ACTIVE_ROW = compositeOver(PRIMARY, SURFACE, 0.12);
  const GLYPH_CHIP_CASES: ContrastCase[] = (
    [
      ["bullish", POSITIVE, "#5EAA82"],
      ["bearish", NEGATIVE, "#E88A91"],
      ["neutral", TEXT_MUTED, "#C4C4C4"],
    ] as const
  ).flatMap(([name, anchor, ink]) => [
    { label: `pattern glyph ${name} badge ink on SURFACE`, fg: ink, bg: SURFACE, min: AA_TEXT },
    { label: `pattern glyph ${name} badge ink on active-row tint`, fg: ink, bg: ACTIVE_ROW, min: AA_TEXT },
    {
      label: `pattern chip ${name} badge ink on wash/SURFACE`,
      fg: ink,
      bg: compositeOver(anchor, SURFACE, 0.12),
      min: AA_TEXT,
    },
    {
      label: `pattern chip ${name} badge ink on wash/active-row tint`,
      fg: ink,
      bg: compositeOver(anchor, ACTIVE_ROW, 0.12),
      min: AA_TEXT,
    },
  ]);

  it("derives the active-row tint as PRIMARY@12% over SURFACE", () => {
    expect(ACTIVE_ROW).toBe("#2b251e");
  });

  it.each(GLYPH_CHIP_CASES)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(min);
  });
});

describe("contrast — backtest rail state cues", () => {
  // Every state below is a low-alpha wash (1.05–1.33:1). The contract is that
  // the wash is never the only cue: a shape/edge/glyph clears 3:1, and every
  // text ink on the wash clears 4.5:1.
  const SELECTED_ROW = compositeOver(PRIMARY, SURFACE, 0.08);
  const LOSS_ROW = layerOver(palette.TINT_LOSS_ROW, SURFACE);

  it("edge bar track: the SURFACE_ALT tint is bounded by a >= 3:1 control edge", () => {
    expect(contrastRatio(SURFACE_ALT, SURFACE)).toBeLessThan(AA_GRAPHIC); // 1.16:1 tint alone
    const edge = layerOver(BORDER_CONTROL, SURFACE_ALT);
    const ratio = contrastRatio(edge, SURFACE_ALT);
    expect(ratio, `track edge ${edge} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it("edge zero axis: neutral BORDER_CONTROL replaces the 1.28:1 BROWN hairline", () => {
    expect(contrastRatio(palette.BROWN, SURFACE_ALT)).toBeLessThan(AA_GRAPHIC);
    const axis = layerOver(BORDER_CONTROL, SURFACE_ALT);
    const ratio = contrastRatio(axis, SURFACE_ALT);
    expect(ratio, `zero axis ${axis} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it("Monte Carlo gain/loss bars separate without hue", () => {
    // The two fills are near-isoluminant, so colour alone cannot carry sign...
    expect(contrastRatio(POSITIVE, NEGATIVE)).toBeLessThan(1.1);
    // ...the loss hatch stripes that ink over the fill at >= 3:1...
    expect(contrastRatio(BG, NEGATIVE)).toBeGreaterThanOrEqual(AA_GRAPHIC);
    // ...and every bin fill still reads as a graphic on the panel.
    for (const fill of [POSITIVE, NEGATIVE, WARNING]) {
      const ratio = contrastRatio(fill, SURFACE);
      expect(ratio, `${fill} on SURFACE = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_GRAPHIC);
    }
  });

  it("open panel header: the SURFACE_ALT step is carried by a >= 3:1 edge", () => {
    expect(contrastRatio(SURFACE_ALT, SURFACE)).toBeLessThan(AA_GRAPHIC); // 1.16:1 step
    expect(contrastRatio(PRIMARY, SURFACE_ALT)).toBeGreaterThanOrEqual(AA_GRAPHIC); // accent bar
    const edge = layerOver(BORDER_CONTROL, SURFACE_ALT);
    expect(contrastRatio(edge, SURFACE_ALT)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it("selected results row: the 8% wash keeps every P&L ink at AA", () => {
    // The shared 12% wash was the failure: NEGATIVE measured 4.48:1.
    expect(contrastRatio(NEGATIVE, compositeOver(PRIMARY, SURFACE, 0.12))).toBeLessThan(AA_TEXT);
    for (const [name, ink] of [["NEGATIVE", NEGATIVE], ["POSITIVE", POSITIVE], ["TEXT", TEXT]] as const) {
      const ratio = contrastRatio(ink, SELECTED_ROW);
      expect(ratio, `${name} on selected row = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_TEXT);
    }
    // Non-colour cue: the 2px amber edge on the same wash.
    expect(contrastRatio(PRIMARY, SELECTED_ROW)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it("results row hover: the 7% tint is backed by a >= 3:1 amber edge", () => {
    const hover = compositeOver(PRIMARY, SURFACE, 0.07);
    expect(contrastRatio(hover, SURFACE)).toBeLessThan(AA_GRAPHIC); // 1.10:1 tint alone
    expect(contrastRatio(PRIMARY, hover)).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it("zoom-highlight trade row: the reduced wash keeps every P&L ink at AA", () => {
    const oldWash = compositeOver(PRIMARY, SURFACE, 0.18);
    expect(contrastRatio(NEGATIVE, oldWash)).toBeLessThan(AA_TEXT); // 4.03:1
    expect(contrastRatio(POSITIVE, oldWash)).toBeLessThan(AA_TEXT); // 4.26:1
    for (const alphaValue of [0.08, 0.1]) {
      const wash = compositeOver(PRIMARY, SURFACE, alphaValue);
      for (const [name, ink] of [["NEGATIVE", NEGATIVE], ["POSITIVE", POSITIVE], ["TEXT", TEXT]] as const) {
        const ratio = contrastRatio(ink, wash);
        expect(ratio, `${name} on zoom wash @${alphaValue} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_TEXT);
      }
      expect(contrastRatio(PRIMARY, wash)).toBeGreaterThanOrEqual(AA_GRAPHIC);
    }
  });

  it("trade loss row: the wash is backed by a >= 3:1 loss edge", () => {
    expect(contrastRatio(LOSS_ROW, SURFACE)).toBeLessThan(AA_GRAPHIC); // 1.15:1 wash alone
    expect(contrastRatio(NEGATIVE, SURFACE)).toBeGreaterThanOrEqual(AA_GRAPHIC); // inset edge
    expect(contrastRatio(NEGATIVE, LOSS_ROW)).toBeGreaterThanOrEqual(AA_TEXT); // loss ink
  });

  it("resizer: the low-contrast fill is backed by the focus outline and grip", () => {
    expect(contrastRatio(SURFACE, BG)).toBeLessThan(AA_GRAPHIC); // 1.16:1 fill alone
    const ring = layerOver(palette.BORDER_FOCUS, BG);
    expect(contrastRatio(ring, BG)).toBeGreaterThanOrEqual(AA_GRAPHIC);
    expect(contrastRatio(PRIMARY, BG)).toBeGreaterThanOrEqual(AA_GRAPHIC); // grip
  });

  it("rail focus ring is BORDER_FOCUS on every surface, never BORDER_INFO", () => {
    for (const [name, surface] of [["BG", BG], ["SURFACE", SURFACE], ["SURFACE_ALT", SURFACE_ALT]] as const) {
      const ring = layerOver(palette.BORDER_FOCUS, surface);
      const ratio = contrastRatio(ring, surface);
      expect(ratio, `BORDER_FOCUS on ${name} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(AA_GRAPHIC);
    }
    const info = layerOver(palette.BORDER_INFO, SURFACE_ALT);
    expect(contrastRatio(info, SURFACE_ALT)).toBeLessThan(AA_GRAPHIC);
  });

  it("filled error alert: the hint inherits an ink that clears AA on NEGATIVE", () => {
    expect(contrastRatio(TEXT_MUTED, NEGATIVE)).toBeLessThan(AA_TEXT); // 1.22:1 old hint
    expect(pickTextColor(NEGATIVE)).toBe(BG);
    expect(contrastRatio(pickTextColor(NEGATIVE), NEGATIVE)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe("contrast — TradingView trade marker semantics", () => {
  // Entry side (LONG/SHORT) and exit outcome (profit/loss/neutral) are five
  // distinct ink roles; each is marker text on the pitch-black NT chart or on
  // the translucent pill/capsule chrome over it, so both pairs need 4.5:1.
  const MARKER_SURFACES = [
    ["CHART_TV_BG", CHART_TV_BG],
    ["CHART_OVERLAY", compositeOver(CHART_OVERLAY, CHART_TV_BG, 0.95)],
  ] as const;
  const MARKER_CASES: ContrastCase[] = Object.entries(TV_TRADE_MARKER_COLORS).flatMap(
    ([name, ink]) =>
      MARKER_SURFACES.map(([bgName, bg]) => ({
        label: `${name} (${ink}) as marker/pill ink on ${bgName}`,
        fg: ink,
        bg,
        min: AA_TEXT,
      })),
  );

  it.each(MARKER_CASES)("$label", ({ fg, bg, min }: ContrastCase) => {
    const ratio = contrastRatio(fg, bg);
    expect(ratio, `${fg} on ${bg} = ${ratio.toFixed(2)}:1, need >= ${min}:1`).toBeGreaterThanOrEqual(
      min,
    );
  });

  it("separates all five roles by hue, not just luminance", () => {
    const inks = Object.values(TV_TRADE_MARKER_COLORS);
    expect(new Set(inks).size).toBe(5);
    const hue = (color: string): number => {
      const { r, g, b } = parseColor(color);
      const rn = r / 255, gn = g / 255, bn = b / 255;
      const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
      if (d === 0) return 0;
      let h = max === rn ? ((gn - bn) / d) % 6 : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
      return (h * 60 + 360) % 360;
    };
    const hues = inks.map(hue).sort((a, b) => a - b);
    for (let i = 1; i < hues.length; i++) {
      expect(hues[i]! - hues[i - 1]!, "adjacent marker hues must separate").toBeGreaterThanOrEqual(35);
    }
    expect(360 - hues[hues.length - 1]! + hues[0]!).toBeGreaterThanOrEqual(35);
  });

  it("aliases legacy TV_* tokens to the new semantic roles and derives their tints", () => {
    expect(TV_ENTRY_LONG).toBe(palette.TV_ENTRY_BUY);
    expect(TV_ENTRY_SHORT).toBe(TV_ENTRY_SELL);
    expect(TV_EXIT_PROFIT).toBe(palette.TV_EXIT_TP);
    expect(TV_EXIT_LOSS).toBe(palette.TV_EXIT_SL);
    expect(TV_EXIT_NEUTRAL).toBe(palette.TV_EXIT_OTHER);
    expect(TV_ENTRY_LONG_TINT).toBe(palette.alpha(TV_ENTRY_LONG, 0.12));
    expect(TV_ENTRY_SHORT_TINT).toBe(palette.alpha(TV_ENTRY_SHORT, 0.12));
    expect(TV_EXIT_PROFIT_TINT).toBe(palette.alpha(TV_EXIT_PROFIT, 0.12));
    expect(TV_EXIT_LOSS_TINT).toBe(palette.alpha(TV_EXIT_LOSS, 0.12));
    expect(TV_EXIT_NEUTRAL_TINT).toBe(palette.alpha(TV_EXIT_NEUTRAL, 0.12));
  });
});
