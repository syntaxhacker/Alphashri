import { describe, expect, test } from "vitest";
import * as palette from "@/ui/palette";
import type { NiftyReport } from "@/types/niftyReport";
import { buildMarkLines, pickBackendEmas, type WallsSource } from "./niftyChartMath";

function report(overrides: Partial<NiftyReport> = {}): NiftyReport {
  return {
    spot: 22_740,
    maxPain: 22_700,
    pivots: {
      type: "classic",
      pp: 22_897,
      r1: 23_157,
      r2: 23_316,
      r3: 23_500,
      s1: 22_738,
      s2: 22_478,
      s3: 22_300,
      prev: null,
    },
    walls: {
      calls: [{ strike: 23_000, oi: 9_000 }],
      puts: [{ strike: 22_500, oi: 8_000 }],
    },
    // Span the pivots: the in-scale guard, not a one-bar fixture, decides
    // which pivots are drawn in the format tests below.
    intraday: [
      { time: "2026-10-21T09:15:00+05:30", open: 22_760, high: 22_950, low: 22_650, close: 22_740 },
    ],
    ...overrides,
  } as unknown as NiftyReport;
}

function sensexReport(overrides: Partial<NiftyReport> = {}): NiftyReport {
  return {
    spot: 79_153,
    maxPain: 79_200,
    walls: {
      calls: [
        { strike: 79_500, oi: 7_080_000 },
        { strike: 79_000, oi: 5_830_000 },
      ],
      puts: [
        { strike: 78_800, oi: 6_000_000 },
        { strike: 79_300, oi: 4_000_000 },
      ],
    },
    pivots: null,
    intraday: [
      { time: "2026-10-21T09:15:00+05:30", open: 79_100, high: 79_200, low: 79_050, close: 79_153 },
    ],
    ...overrides,
  } as unknown as NiftyReport;
}

const labels = (rep: NiftyReport, wallsSource?: WallsSource | null) =>
  buildMarkLines(rep, false, undefined, wallsSource).map((line) => line.label.formatter);

describe("buildMarkLines gutter number format", () => {
  test("max pain and put wall print Indian-grouped whole points", () => {
    const out = labels(report());
    expect(out).toContain("MP 22,700");
    expect(out).toContain("PW 22,500");
    expect(out).not.toContain("MP 22700");
    expect(out).not.toContain("PW 22500");
  });

  test("call walls and pivots keep the same grouping (one format per gutter)", () => {
    // MP 22,600 keeps S1 22,738 clear of the 0.2% wall band.
    const out = labels(report({ maxPain: 22_600 }));
    expect(out).toContain("CW 23,000");
    expect(out).toContain("PP 22,897");
    expect(out).toContain("S1 22,738");
    expect(out).not.toContain("CW 23000");
  });

  test("near walls are labelled NEAR CW / NEAR PW; max walls stay CW / PW", () => {
    const out = labels(
      report({
        walls: {
          calls: [{ strike: 24_000, oi: 12_000 }],
          puts: [{ strike: 22_000, oi: 11_000 }],
        },
        wallsNear: {
          calls: [{ strike: 23_900, oi: 9_000 }],
          puts: [{ strike: 22_600, oi: 8_000 }],
        },
      }),
    );
    expect(out).toContain("CW 24,000");
    expect(out).toContain("PW 22,000");
    expect(out).toContain("NEAR CW 23,900");
    expect(out).toContain("NEAR PW 22,600");
  });

  test("a near wall on the max wall's strike is drawn once, as the max wall", () => {
    const out = labels(
      report({
        walls: { calls: [{ strike: 24_000, oi: 12_000 }], puts: [] },
        wallsNear: { calls: [{ strike: 24_000, oi: 9_000 }], puts: [] },
      }),
    );
    expect(out).toContain("CW 24,000");
    expect(out.some((l) => l.startsWith("NEAR CW"))).toBe(false);
  });
});

describe("buildMarkLines wall side classification", () => {
  test("primary CW is highest-OI call ABOVE spot; no secondary below-spot line", () => {
    const out = labels(sensexReport());
    expect(out).toContain("CW 79,500");
    expect(out).toContain("PW 78,800");
    // The second call/put belongs in the walls card, not the chart gutter.
    expect(out).not.toContain("CW↓ 79,000");
    expect(out).not.toContain("PW↑ 79,300");
  });

  test("primary CW above spot has includeInScale true when within sane cap", () => {
    const lines = buildMarkLines(sensexReport());
    const cw79500 = lines.find((l) => l.label.formatter === "CW 79,500");
    expect(cw79500?.includeInScale).toBe(true);
  });

  test("only-below calls → primary labelled CW (BELOW), no secondary", () => {
    const out = labels(
      sensexReport({
        walls: {
          calls: [
            { strike: 79_000, oi: 7_000_000 },
            { strike: 78_500, oi: 5_000_000 },
          ],
          puts: [],
        },
      }),
    );
    expect(out).toContain("CW (BELOW) 79,000");
    expect(out).not.toContain("CW↓ 78,500");
  });

  test("only-above puts → primary labelled PW (ABOVE), no secondary", () => {
    const out = labels(
      sensexReport({
        walls: {
          calls: [],
          puts: [
            { strike: 79_500, oi: 7_000_000 },
            { strike: 79_800, oi: 5_000_000 },
          ],
        },
      }),
    );
    expect(out).toContain("PW (ABOVE) 79,500");
    expect(out).not.toContain("PW↑ 79,800");
  });

  test("mirror puts: primary PW is highest-OI put BELOW spot", () => {
    const out = labels(sensexReport());
    expect(out).toContain("PW 78,800");
    expect(out).not.toContain("PW↑ 79,300");
  });
});

/** The 2026-11-30 10:18 replay: nearest_call 25,900, nearest_put 25,800,
 *  max_pain 25,800; tracked walls 27,000/25,000 and top strikes 26,000/25,800/
 *  25,900 (calls), 25,800/25,000/25,500 (puts) stay in the walls card. */
function replayReport(overrides: Partial<NiftyReport> = {}): NiftyReport {
  return {
    spot: 25_850,
    maxPain: 25_700,
    pivots: {
      type: "classic",
      pp: 25_694,
      r1: 26_037,
      r2: 26_250,
      r3: 26_500,
      s1: 25_500,
      s2: 25_450,
      s3: 25_300,
      prev: null,
    },
    walls: {
      calls: [{ strike: 26_000, oi: 90_000 }],
      puts: [{ strike: 25_000, oi: 80_000 }],
    },
    wallsNear: {
      calls: [{ strike: 26_100, oi: 1_000 }],
      puts: [{ strike: 25_550, oi: 1_000 }],
    },
    intraday: [
      { time: "2026-11-30T10:18:00+05:30", open: 25_800, high: 25_920, low: 25_650, close: 25_850 },
    ],
    ...overrides,
  } as unknown as NiftyReport;
}

function wallStateFixture(overrides: Partial<WallsSource> = {}): WallsSource {
  return {
    spot: 25_850,
    max_pain: 25_800,
    calls: [
      { strike: 26_000, oi: 90_000 },
      { strike: 25_800, oi: 80_000 },
      { strike: 25_900, oi: 70_000 },
    ],
    puts: [
      { strike: 25_800, oi: 90_000 },
      { strike: 25_000, oi: 80_000 },
      { strike: 25_500, oi: 70_000 },
    ],
    nearest_call: { strike: 25_900, oi: 70_000 },
    nearest_put: { strike: 25_800, oi: 90_000 },
    ...overrides,
  } as WallsSource;
}

describe("buildMarkLines with the wall-state payload (single source)", () => {
  test("10:18 replay: CW = max OI, NEAR CW = nearest, MP merged onto PW, PP only", () => {
    const out = labels(replayReport(), wallStateFixture());
    expect(out).toHaveLength(4);
    expect([...out].sort()).toEqual(
      [
        "CW 26,000",
        "NEAR CW 25,900",
        "PW 25,800 · MP 25,800",
        "PP 25,694",
      ].sort(),
    );
  });

  test("tracked walls, secondary strikes and far pivots are omitted", () => {
    const out = labels(replayReport(), wallStateFixture());
    for (const label of [
      "CW 27,000",
      "PW 25,000",
      "NEAR PW 25,550",
      "MP 25,700",
      "R1 26,037",
      "R2 26,250",
      "S1 25,500",
      "S2 25,450",
    ]) {
      expect(out).not.toContain(label);
    }
    // The backend nearest is a NEAR line, never a second CW; MP merged.
    expect(out).toContain("NEAR CW 25,900");
    expect(out.some((l) => l.startsWith("MP "))).toBe(false);
  });

  test("a pivot within 0.2% of spot of a wall/MP line is suppressed", () => {
    // 25,845 is 45 pts from both PW 25,800 and CW 25,900: inside the
    // 0.2% band (≈51 pts), so the wall wins the label.
    const pivots = {
      type: "classic" as const,
      pp: 25_845,
      r1: 25_700,
      r2: 26_250,
      r3: 26_500,
      s1: 25_500,
      s2: 25_450,
      s3: 25_300,
      prev: null,
    };
    const out = labels(replayReport({ pivots }), wallStateFixture());
    expect(out.some((l) => l.startsWith("PP "))).toBe(false);
    // 25,700 is in scale but 100 pts from the merged 25,800 wall/MP: survives.
    expect(out).toContain("R1 25,700");
    expect(out.some((l) => l.startsWith("R2 "))).toBe(false);
    expect(out.some((l) => l.startsWith("S1 "))).toBe(false);
  });

  test("nearest fields absent: derive NEAR levels from the payload's own rows", () => {
    const out = labels(
      replayReport(),
      wallStateFixture({ nearest_call: null, nearest_put: null }),
    );
    expect(out).toContain("CW 26,000");
    expect(out).toContain("NEAR CW 25,900");
    expect(out).toContain("PW 25,800 · MP 25,800");
    expect(out).not.toContain("CW 25,900");
  });

describe("pickBackendEmas (backend passthrough, never recomputed)", () => {
  test("aligned series render verbatim — sentinel values no local EMA would produce", () => {
    // A local SMA-seeded EMA9 over 3 closes is all-null; these sentinels can
    // only come from the backend payload.
    const emas = [
      { period: 9, data: [null, 25_601.5, 25_602.25] },
      { period: 20, data: [null, null, 25_500.75] },
    ];
    const out = pickBackendEmas(emas, 3);
    expect(out.map((s) => s.label)).toEqual(["EMA9", "EMA20"]);
    expect(out[0].color).toBe(palette.WARNING);
    expect(out[1].color).toBe(palette.PRIMARY);
    // Passthrough by reference: no copy, no recompute.
    expect(out[0].data).toBe(emas[0].data);
    expect(out[0].data).toEqual([null, 25_601.5, 25_602.25]);
    expect(out[1].data).toEqual([null, null, 25_500.75]);
  });

  test("length-mismatched series are hidden, aligned ones still render", () => {
    const out = pickBackendEmas(
      [
        { period: 9, data: [null, 1, 2] },
        { period: 20, data: [null, 1] },
      ],
      3,
    );
    expect(out.map((s) => s.label)).toEqual(["EMA9"]);
  });

  test("absent payload or zero-length display yields no overlays", () => {
    expect(pickBackendEmas(undefined, 3)).toEqual([]);
    expect(pickBackendEmas(null, 3)).toEqual([]);
    expect(pickBackendEmas([], 3)).toEqual([]);
    expect(pickBackendEmas([{ period: 9, data: [] }], 0)).toEqual([]);
  });
});

  test("without a wall-state payload the fallback keeps the nearest per side only", () => {
    const out = labels(
      sensexReport({
        wallsNear: {
          calls: [{ strike: 79_400, oi: 1_000 }],
          puts: [{ strike: 79_000, oi: 1_000 }],
        },
      }),
    );
    expect(out).toContain("CW 79,500");
    expect(out).toContain("PW 78,800");
    expect(out).toContain("NEAR CW 79,400");
    expect(out).not.toContain("CW↓ 79,000");
    expect(out).not.toContain("PW↑ 79,300");
  });
});
