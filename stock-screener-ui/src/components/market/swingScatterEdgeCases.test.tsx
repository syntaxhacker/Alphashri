// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { VIZ_DOWN, VIZ_MUTED, VIZ_PANEL, VIZ_UP } from "@/ui/palette";
import { contrastRatio } from "@/utils/contrast";
import type { MarketRow } from "@/types/marketScreener";
import {
  buildSwingOption,
  buildSwingPoints,
  clampSwingExtension,
  swingAboveSma50,
  swingExtension,
  swingLabelPlacement,
  swingSizePeak,
  SWING_EXTENSION_LIMIT,
  SWING_JITTER_X_MAX,
  SWING_JITTER_Y_MAX,
  projectSwingLabels,
  SWING_LABEL_CHIP_HEIGHT_PX,
  SWING_LABEL_DISTANCE,
  SWING_LABEL_CORNER_CAP,
  SWING_LABEL_LIMIT,
  SWING_LABEL_MIN_GAP_PX,
  SWING_LABEL_OVERLAP_EXPAND_PX,
  swingLabelRefGeometry,
  swingLabelWidthPx,
  SWING_LOGO_SIZE_LARGE,
  SWING_MARK_LABEL_COLOR,
  SwingScatterView,
} from "./SwingScatterView";

const captured = vi.hoisted(() => ({
  option: null as any,
  clickHandler: null as ((params: any) => void) | null,
  finishedHandler: null as (() => void) | null,
}));
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: () => ({
      setOption: (option: any) => {
        captured.option = option;
      },
      dispatchAction: () => {},
      on: (event: string, handler: (...args: any[]) => void) => {
        if (event === "click") captured.clickHandler = handler as (params: any) => void;
        if (event === "finished") captured.finishedHandler = handler as () => void;
      },
      off: (event: string, handler: (...args: any[]) => void) => {
        if (event === "finished" && captured.finishedHandler === handler) {
          captured.finishedHandler = null;
        }
      },
      convertToPixel: (_finder: any, value: [number, number]): [number, number] => [
        ((value[0] + 15) / 30) * 800,
        ((100 - value[1]) / 100) * 600,
      ],
      resize: () => {},
      dispose: () => {},
    }),
  }),
}));

// Real logos module underneath; throwMode simulates a broken logos helper.
const logoControl = vi.hoisted(() => ({ throwMode: "none" as "none" | "url" | "hasLogo" }));
vi.mock("@/config/logos", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/logos")>();
  return {
    ...actual,
    hasLogo: ((logoid: unknown): logoid is string => {
      if (logoControl.throwMode === "hasLogo") throw new Error("hasLogo boom");
      return actual.hasLogo(logoid);
    }) as typeof actual.hasLogo,
    logoUrl: (logoid: string): string => {
      if (logoControl.throwMode === "url") throw new Error("logoUrl boom");
      return actual.logoUrl(logoid);
    },
  };
});

const row = (symbol: string, overrides: Partial<MarketRow> = {}): MarketRow => ({
  symbol,
  name: `${symbol} Ltd`,
  sector: "Energy",
  exchange: "NSE",
  close: 100,
  change: 1,
  relativeVolume: 1.4,
  marketCapCr: 1000,
  capTier: "mid",
  rsi: 55,
  adx: 25,
  sma20: 100,
  sma50: 95,
  sma200: null,
  perfW: 2,
  perf1m: 10,
  high52w: null,
  low52w: null,
  pos52w: 70,
  peRatio: null,
  pbRatio: null,
  dividendYield: null,
  roe: null,
  psRatio: null,
  fcfYield: null,
  revenue: null,
  netIncome: null,
  debtToEquity: null,
  currentRatio: null,
  grossMargin: null,
  operatingMargin: null,
  revYoy: null,
  epsYoy: null,
  volume: null,
  avgVolume: null,
  gap: null,
  atr: null,
  high: null,
  low: null,
  valueTraded: null,
  to52wHighPct: null,
  from52wLowPct: null,
  rangeVsAtr: null,
  fno: false,
  etf: false,
  ...overrides,
});

async function renderSwing(rows: MarketRow[], onSymbolClick = vi.fn()) {
  render(() => (
    <UIProvider>
      <SwingScatterView rows={rows} onSymbolClick={onSymbolClick} />
    </UIProvider>
  ));
  await vi.waitFor(() => expect(captured.option).toBeTruthy());
  return onSymbolClick;
}

/** Every non-finite number reachable in the option dump (functions skipped). */
function nonFinitePaths(value: unknown, path = "option"): string[] {
  if (typeof value === "number") return Number.isFinite(value) ? [] : [`${path}=${value}`];
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => nonFinitePaths(item, `${path}[${i}]`));
  }
  if (value !== null && typeof value === "object") {
    return Object.entries(value).flatMap(([key, item]) => nonFinitePaths(item, `${path}.${key}`));
  }
  return [];
}

beforeEach(() => {
  captured.option = null;
  captured.clickHandler = null;
  captured.finishedHandler = null;
  logoControl.throwMode = "none";
});
afterEach(() => {
  cleanup();
  logoControl.throwMode = "none";
});

describe("SwingScatterView edge cases — single and zero eligible rows", () => {
  test("single eligible row ranks at pct 50; labelled only when extreme, at the inward wall edge", () => {
    const extreme = buildSwingPoints([row("SOLO", { close: 115, sma20: 100, perf1m: 7 })]);
    expect(extreme.total).toBe(1);
    expect(extreme.excludedCount).toBe(0);
    expect(extreme.points).toHaveLength(1);
    const solo = extreme.points[0]!;
    expect(solo.percentile).toBe(50);
    expect(solo.value).toEqual([15, 50]);
    expect(solo.extension).toBeCloseTo(15);
    expect(solo.labelled).toBe(true);
    expect(solo.corner).toBeNull();
    expect(solo.labelText).toBe("SOLO");
    // Wall placement folded into the centred offset: left of the point.
    expect(solo.labelDx).toBeLessThan(-SWING_LABEL_DISTANCE);
    expect(solo.symbol).toBe("circle");

    const interior = buildSwingPoints([row("CALM", { close: 100, sma20: 100, perf1m: 7 })]);
    expect(interior.points[0]!.percentile).toBe(50);
    expect(interior.points[0]!.value).toEqual([0, 50]);
    expect(interior.points[0]!.labelled).toBe(false);
    expect(interior.points[0]!.labelText).toBeNull();
  });

  test("a single eligible row renders one canvas datum at the centre rail", async () => {
    await renderSwing([row("SOLO", { close: 100, sma20: 100, perf1m: 9 })]);
    const data = captured.option.series[0].data as any[];
    expect(data).toHaveLength(1);
    expect(data[0].value).toEqual([0, 50]);
    expect(data[0].sym).toBe("SOLO");
    expect(screen.getByTestId("swing-scatter-count")).toHaveTextContent("1 / 1");
    expect(screen.queryByTestId("swing-scatter-empty")).not.toBeInTheDocument();
  });

  test("one mega-cap caps the bubble peak; ordinary rows keep the exact max", () => {
    const rows = Array.from({ length: 10 }, (_, index) =>
      row(`S${index}`, { marketCapCr: index + 1 }),
    );
    expect(swingSizePeak(rows)).toEqual({ peak: 10, capped: false });
    expect(swingSizePeak([...rows, row("BIG", { marketCapCr: 1_000_000 })])).toEqual({
      peak: 10,
      capped: true,
    });
  });

  test("zero rows and all-ineligible rows both build an empty, fully counted result", () => {
    expect(buildSwingPoints([])).toEqual({ points: [], excludedCount: 0, total: 0 });
    const allBad = buildSwingPoints([
      row("X", { sma20: null }),
      row("Y", { perf1m: null }),
      row("Z", { close: null }),
    ]);
    expect(allBad.points).toEqual([]);
    expect(allBad.total).toBe(3);
    expect(allBad.excludedCount).toBe(3);
  });

  test("zero rows render the empty state at 0 / 0 with no canvas", () => {
    render(() => (
      <UIProvider>
        <SwingScatterView rows={[]} />
      </UIProvider>
    ));
    expect(screen.getByTestId("swing-scatter-empty")).toHaveTextContent(
      "No SMA20 / 1M return data in the current filter.",
    );
    expect(screen.getByTestId("swing-scatter-count")).toHaveTextContent("0 / 0");
    expect(screen.getByTestId("swing-scatter-excluded")).toHaveTextContent("excluded 0");
    expect(screen.queryByTestId("swing-scatter-canvas")).not.toBeInTheDocument();
  });
});

describe("SwingScatterView edge cases — percentile ties", () => {
  test("all rows at one percentile, interior: pct 50 everywhere, nobody labelled, no NaN", () => {
    const rows = ["A", "B", "C"].map((s) => row(s, { close: 100, sma20: 100, perf1m: 7 }));
    const { points } = buildSwingPoints(rows);
    expect(points.map((p) => p.percentile)).toEqual([50, 50, 50]);
    expect(points.map((p) => p.value)).toEqual([
      [0, 50],
      [0, 50],
      [0, 50],
    ]);
    expect(points.every((p) => !p.labelled && p.labelText === null)).toBe(true);
    expect(nonFinitePaths(buildSwingOption(rows).series[0].data)).toEqual([]);
  });

  test("all rows at one percentile on the +15 wall: jitter separates display coords, labels spread, true pct stays 50", () => {
    const rows = [
      row("W1", { close: 120, sma20: 100, perf1m: 5 }),
      row("W2", { close: 130, sma20: 100, perf1m: 5 }),
      row("W3", { close: 140, sma20: 100, perf1m: 5 }),
      row("W4", { close: 150, sma20: 100, perf1m: 5 }),
    ];
    const first = buildSwingPoints(rows).points;
    const second = buildSwingPoints(rows).points;
    // Deterministic rebuild: identical display positions and label offsets.
    expect(second.map((p) => p.value)).toEqual(first.map((p) => p.value));
    expect(second.map((p) => p.labelDy)).toEqual(first.map((p) => p.labelDy));

    expect(first.map((p) => p.percentile)).toEqual([50, 50, 50, 50]);
    expect(first.map((p) => p.extension)).toEqual([20, 30, 40, 50]);
    const expected: Array<[number, number]> = [
      [15, 49],
      [14.6, 49 + 2 / 3],
      [14.2, 50 + 1 / 3],
      [15, 51],
    ];
    first.forEach((point, i) => {
      expect(point.value[0]).toBeCloseTo(expected[i]![0]);
      expect(point.value[1]).toBeCloseTo(expected[i]![1]);
      expect(point.labelled).toBe(true);
      expect(point.labelText).toBe(point.sym);
      expect(point.labelDx).toBeLessThan(-SWING_LABEL_DISTANCE);
    });
    // Order-preserving slots on the jittered display ys (49…51): W1 is the
    // bottom-most displayed point, so it takes the lowest (largest-dy) slot.
    const expectedDy = [24.8, 8.267, -8.267, -24.8];
    first.forEach((point, i) => expect(point.labelDy).toBeCloseTo(expectedDy[i]!, 2));
    expect(nonFinitePaths(buildSwingOption(rows))).toEqual([]);
  });

  test("ties landing exactly on the pct 10 / 90 label thresholds are labelled (inclusive); unique 0 / 100 rails flip inward", () => {
    const threshold = buildSwingPoints([
      row("B1", { close: 100, sma20: 100, perf1m: -10 }),
      row("B2", { close: 100, sma20: 100, perf1m: -10 }),
      row("MID", { close: 100, sma20: 100, perf1m: 0 }),
      row("M3", { close: 100, sma20: 100, perf1m: 10 }),
      row("T1", { close: 100, sma20: 100, perf1m: 20 }),
      row("T2", { close: 100, sma20: 100, perf1m: 20 }),
    ]);
    const bySym = Object.fromEntries(threshold.points.map((p) => [p.sym, p]));
    expect(bySym.B1!.percentile).toBeCloseTo(10);
    expect(bySym.B2!.percentile).toBeCloseTo(10);
    expect(bySym.MID!.percentile).toBeCloseTo(40);
    expect(bySym.M3!.percentile).toBeCloseTo(60);
    expect(bySym.T1!.percentile).toBeCloseTo(90);
    expect(bySym.T2!.percentile).toBeCloseTo(90);
    for (const sym of ["B1", "B2", "T1", "T2"]) expect(bySym[sym]!.labelled).toBe(true);
    expect(bySym.MID!.labelled).toBe(false);
    expect(bySym.M3!.labelled).toBe(false);
    // Interior x at pct 10/90 (below the 95 rail band) keeps the default top growth.
    // Default top growth: centred chips sit ABOVE their points (slot shifts
    // within each tied pair move B1/T1 further, never below the point).
    expect(bySym.B1!.labelDy).toBeLessThan(0);
    expect(bySym.T1!.labelDy).toBeLessThan(0);
    expect(bySym.B1!.labelText).toBe("B1");

    const rails = buildSwingPoints([
      row("RLO", { close: 100, sma20: 100, perf1m: -30 }),
      row("RMID", { close: 100, sma20: 100, perf1m: 0 }),
      row("RHI", { close: 100, sma20: 100, perf1m: 30 }),
    ]);
    const railBySym = Object.fromEntries(rails.points.map((p) => [p.sym, p]));
    expect(railBySym.RLO!.percentile).toBe(0);
    expect(railBySym.RHI!.percentile).toBe(100);
    const railDy = SWING_LABEL_CHIP_HEIGHT_PX / 2 + SWING_LABEL_DISTANCE;
    expect(railBySym.RLO!.labelDy).toBeCloseTo(-railDy, 3);
    expect(railBySym.RHI!.labelDy).toBeCloseTo(railDy, 3);
    expect(railBySym.RMID!.labelled).toBe(false);

    // Exact rail/edge boundaries for the placement rule itself.
    expect(swingLabelPlacement(0, 95)).toMatchObject({ position: "bottom" });
    expect(swingLabelPlacement(0, 94.999)).toMatchObject({ position: "top" });
    expect(swingLabelPlacement(11.999, 50)).toMatchObject({ position: "top" });
    expect(swingLabelPlacement(12, 50)).toMatchObject({ position: "left", align: "right" });
  });
});

describe("SwingScatterView edge cases — every point clamped at +15", () => {
  test("100 wall points: axis bounds hold, corner cap and label limit hold, jitter deterministic", () => {
    const rows = Array.from({ length: 100 }, (_, i) =>
      row(`P${String(i).padStart(3, "0")}`, { close: 150, sma20: 100, perf1m: i }),
    );
    const first = buildSwingPoints(rows);
    const second = buildSwingPoints(rows);
    expect(second.points.map((p) => p.value)).toEqual(first.points.map((p) => p.value));
    expect(second.points.map((p) => p.labelDy)).toEqual(first.points.map((p) => p.labelDy));

    expect(first.points).toHaveLength(100);
    for (const point of first.points) {
      expect(point.extension).toBe(50);
      expect(point.value[0]).toBeGreaterThanOrEqual(SWING_EXTENSION_LIMIT - SWING_JITTER_X_MAX);
      expect(point.value[0]).toBeLessThanOrEqual(SWING_EXTENSION_LIMIT);
      expect(point.value[1]).toBeGreaterThanOrEqual(0);
      expect(point.value[1]).toBeLessThanOrEqual(100);
      expect(Math.abs(point.value[1] - point.percentile)).toBeLessThanOrEqual(
        SWING_JITTER_Y_MAX + 1e-9,
      );
    }
    expect(Math.min(...first.points.map((p) => p.percentile))).toBe(0);
    expect(Math.max(...first.points.map((p) => p.percentile))).toBe(100);

    const labelled = first.points.filter((p) => p.labelled);
    expect(labelled).toHaveLength(SWING_LABEL_LIMIT);
    const cornerCounts = new Map<string, number>();
    for (const point of labelled) {
      if (point.corner) cornerCounts.set(point.corner, (cornerCounts.get(point.corner) ?? 0) + 1);
    }
    for (const count of cornerCounts.values()) {
      expect(count).toBeLessThanOrEqual(SWING_LABEL_CORNER_CAP);
    }
    // The bottom-right rail pile (pct ≤ 5) is exactly the rows the cap cuts.
    expect(cornerCounts.get("bottom-right")).toBe(SWING_LABEL_CORNER_CAP);

    const option = buildSwingOption(rows) as any;
    expect(option.xAxis).toMatchObject({ min: -SWING_EXTENSION_LIMIT, max: SWING_EXTENSION_LIMIT });
    expect(option.yAxis).toMatchObject({ min: 0, max: 100 });
    expect(nonFinitePaths(option.series[0].data)).toEqual([]);
  });
});

describe("SwingScatterView edge cases — logoid handling", () => {
  test("all rows missing logoid: labelled extremes stay circles, no image symbols anywhere", () => {
    const rows = [
      row("NOLOGOA", { close: 120, sma20: 100, perf1m: 30 }),
      row("NOLOGB", { close: 80, sma20: 100, perf1m: -30, logoid: null }),
      row("NOLOGOC", { close: 130, sma20: 100, perf1m: 0, logoid: undefined }),
      row("MID", { close: 100, sma20: 100, perf1m: 10, logoid: null }),
    ];
    const { points } = buildSwingPoints(rows);
    expect(points).toHaveLength(4);
    for (const point of points) {
      expect(point.logoid).toBeNull();
      expect(point.symbol).toBe("circle");
      // Series-1 circles are cap-sized; a missing/unusable logoid must not zero the size.
      expect(Number.isFinite(point.symbolSize)).toBe(true);
      expect(point.symbolSize).toBeGreaterThan(0);
    }
    expect(points.filter((p) => p.labelled).map((p) => p.sym)).toEqual([
      "NOLOGOA",
      "NOLOGB",
      "NOLOGOC",
    ]);
    const option = buildSwingOption(rows) as any;
    expect(option.series[1].data).toEqual([]);
    expect(JSON.stringify(option.series)).not.toContain("image://");
  });

  test("invalid logoid slugs (empty, spaces, unicode, separators, non-strings) fall back to circles; a trimmed valid slug still draws", () => {
    const invalid: Array<[string, unknown]> = [
      ["IV00", ""],
      ["IV01", "   "],
      ["IV02", "bad slug"],
      ["IV03", "café-logo"],
      ["IV04", "公司-logo"],
      ["IV05", "a/b"],
      ["IV06", "a.b"],
      ["IV07", "a_b"],
      ["IV08", "a+b"],
      ["IV09", 123],
      ["IV10", { slug: "nope" }],
      ["IV11", true],
    ];
    const rows = invalid.map(([sym, logoid], i) => {
      const r = row(sym, { close: i % 2 === 0 ? 120 : 80, sma20: 100, perf1m: 30 - i * 5 });
      (r as { logoid: unknown }).logoid = logoid;
      return r;
    });
    // Positive control: surrounding whitespace is trimmed before use.
    rows.push(row("GOOD", { close: 120, sma20: 100, perf1m: 99, logoid: "  good-logo " }));

    const { points } = buildSwingPoints(rows);
    for (const [sym] of invalid) {
      const point = points.find((p) => p.sym === sym)!;
      expect(point.logoid).toBeNull();
      expect(point.symbol).toBe("circle");
      expect(Number.isFinite(point.symbolSize)).toBe(true);
      expect(point.symbolSize).toBeGreaterThan(0);
    }
    // The overlay assertion below is the draw check: no IV slug may appear there.

    const good = points.find((p) => p.sym === "GOOD")!;
    expect(good.labelled).toBe(true);
    expect(good.logoid).toBe("good-logo");
    // Series 1 always draws the cap-sized circle; the valid slug rides the overlay.
    expect(good.symbol).toBe("circle");
    const option = buildSwingOption(rows) as any;
    expect(option.series[1].data.map((d: any) => d.sym)).toEqual(["GOOD"]);
    const overlay = option.series[1].data[0];
    expect(overlay.symbol.startsWith("image://")).toBe(true);
    expect(overlay.symbol).toContain("/api/logos/good-logo.svg?v=2");
    expect(overlay.symbolSize).toBe(SWING_LOGO_SIZE_LARGE);
  });

  test("logoUrl throwing does not crash the option builder: no overlay entry for that slug, circle + label intact", () => {
    const rows = [
      row("LOGO", { close: 120, sma20: 100, perf1m: 30, logoid: "logo-co" }),
      row("FILL", { close: 100, sma20: 100, perf1m: -30 }),
    ];
    logoControl.throwMode = "url";
    const option = buildSwingOption(rows) as any;
    const logo = option.series[0].data.find((d: any) => d.sym === "LOGO");
    expect(logo.labelled).toBe(true);
    expect(logo.symbol).toBe("circle");
    expect(Number.isFinite(logo.symbolSize)).toBe(true);
    expect(logo.symbolSize).toBeGreaterThan(0);
    expect(logo.labelText).toBe("LOGO");
    expect(logo.labelColor).toBe(SWING_MARK_LABEL_COLOR);
    expect(logo.value).toEqual([15, 100]);
    // The broken slug is skipped in the overlay instead of taking the chart down.
    expect(option.series[1].data).toEqual([]);
    expect(option.series[0].data.find((d: any) => d.sym === "FILL").symbol).toBe("circle");
  });

  test("hasLogo throwing does not crash the builder: every logoid degrades to null", () => {
    const rows = [
      row("LOGO", { close: 120, sma20: 100, perf1m: 30, logoid: "logo-co" }),
      row("FILL", { close: 100, sma20: 100, perf1m: -30, logoid: "fill-co" }),
    ];
    logoControl.throwMode = "hasLogo";
    const { points } = buildSwingPoints(rows);
    expect(points).toHaveLength(2);
    for (const point of points) {
      expect(point.logoid).toBeNull();
      expect(point.symbol).toBe("circle");
      // Series-1 circles are cap-sized; a missing/unusable logoid must not zero the size.
      expect(Number.isFinite(point.symbolSize)).toBe(true);
      expect(point.symbolSize).toBeGreaterThan(0);
    }
    expect(points.find((p) => p.sym === "LOGO")!.labelled).toBe(true);
  });

  test("logoUrl throwing does not crash the rendered chart: canvas datum is a circle", async () => {
    logoControl.throwMode = "url";
    await renderSwing([
      row("LOGO", { close: 120, sma20: 100, perf1m: 30, logoid: "logo-co" }),
      row("FILL", { close: 100, sma20: 100, perf1m: -30 }),
    ]);
    const data = captured.option.series[0].data as any[];
    const logo = data.find((d) => d.sym === "LOGO");
    expect(logo.symbol).toBe("circle");
    expect(Number.isFinite(logo.symbolSize)).toBe(true);
    expect(logo.labelled).toBe(true);
    expect(captured.option.series[1].data).toEqual([]);
    expect(screen.getByTestId("swing-scatter-count")).toHaveTextContent("2 / 2");
  });
});

describe("SwingScatterView edge cases — non-finite inputs", () => {
  test("NaN/Infinity close, SMA20 and 1M return are excluded and counted; NaN/Inf optional fields read null/n/a", () => {
    const bad: Array<[string, Partial<MarketRow>]> = [
      ["NANCLOSE", { close: Number.NaN }],
      ["INFCLOSE", { close: Number.POSITIVE_INFINITY }],
      ["NEGINFCLOSE", { close: Number.NEGATIVE_INFINITY }],
      ["NANSMA", { sma20: Number.NaN }],
      ["INFSMA", { sma20: Number.POSITIVE_INFINITY }],
      ["ZEROSMA", { sma20: 0 }],
      ["NANPERF", { perf1m: Number.NaN }],
      ["INFPERF", { perf1m: Number.POSITIVE_INFINITY }],
      ["NEGINFPERF", { perf1m: Number.NEGATIVE_INFINITY }],
    ];
    const rows: MarketRow[] = [
      row("OK", { close: 100, sma20: 100, perf1m: 0 }),
      row("OPTBAD", {
        close: 110,
        sma20: 100,
        perf1m: 10,
        rsi: Number.NaN,
        relativeVolume: Number.POSITIVE_INFINITY,
        pos52w: Number.NaN,
        sma50: Number.NaN,
      }),
      ...bad.map(([sym, overrides]) => row(sym, overrides)),
    ];
    const { points, excludedCount, total } = buildSwingPoints(rows);
    expect(total).toBe(11);
    expect(points.map((p) => p.sym)).toEqual(["OK", "OPTBAD"]);
    expect(excludedCount).toBe(9);

    const optBad = points.find((p) => p.sym === "OPTBAD")!;
    expect(optBad.rsi).toBeNull();
    expect(optBad.relativeVolume).toBeNull();
    expect(optBad.pos52w).toBeNull();
    expect(optBad.aboveSma50).toBeNull();
    expect(optBad.itemStyle.color).toBe(VIZ_MUTED);
    expect(optBad.percentile).toBe(100);

    const option = buildSwingOption(rows) as any;
    expect(nonFinitePaths(option.series[0].data)).toEqual([]);
    expect(JSON.stringify(option.series[0].data)).not.toMatch(/NaN|Infinity/);
    const html = option.tooltip.formatter({
      data: option.series[0].data.find((d: any) => d.sym === "OPTBAD"),
    });
    expect(html).toContain("RSI n/a");
    expect(html).toContain("Rel vol n/a");
    expect(html).toContain("pos52 n/a");
    expect(html).not.toContain("NaN");
  });

  test("an extension that overflows to Infinity is excluded, never plotted at 0 or serialised", () => {
    expect(swingExtension(1, Number.MIN_VALUE)).toBeNull();
    expect(clampSwingExtension(Number.POSITIVE_INFINITY)).toBe(SWING_EXTENSION_LIMIT);
    expect(clampSwingExtension(Number.NEGATIVE_INFINITY)).toBe(-SWING_EXTENSION_LIMIT);
    expect(clampSwingExtension(Number.NaN)).toBe(0);

    const rows = [
      row("HUGE", { close: 1, sma20: Number.MIN_VALUE, perf1m: 50 }),
      row("OK", { close: 100, sma20: 100, perf1m: 0 }),
    ];
    const { points, excludedCount, total } = buildSwingPoints(rows);
    expect(total).toBe(2);
    expect(points.map((p) => p.sym)).toEqual(["OK"]);
    expect(excludedCount).toBe(1);
    expect(nonFinitePaths(buildSwingOption(rows).series[0].data)).toEqual([]);
    expect(JSON.stringify(buildSwingOption(rows).series[0].data)).not.toContain("Infinity");
  });
});

describe("SwingScatterView edge cases — extension boundaries", () => {
  test("exactly ±15% is the wall: raw value kept, plotted at the wall, just inside stays inside, just outside clamps", () => {
    expect(swingExtension(115, 100)).toBeCloseTo(15);
    expect(swingExtension(85, 100)).toBeCloseTo(-15);
    expect(clampSwingExtension(15)).toBe(15);
    expect(clampSwingExtension(-15)).toBe(-15);
    expect(clampSwingExtension(15.000001)).toBe(15);
    expect(clampSwingExtension(-15.000001)).toBe(-15);
    expect(clampSwingExtension(14.999)).toBe(14.999);

    const atWall = buildSwingPoints([row("ATWALL", { close: 115, sma20: 100, perf1m: 3 })]);
    expect(atWall.points[0]!.extension).toBeCloseTo(15);
    expect(atWall.points[0]!.value).toEqual([15, 50]);

    const inside = buildSwingPoints([row("INSIDE", { close: 114.99, sma20: 100, perf1m: 3 })]);
    expect(inside.points[0]!.extension).toBeCloseTo(14.99);
    expect(inside.points[0]!.value[0]).toBeCloseTo(14.99);
    expect(inside.points[0]!.value[0]).toBeLessThan(15);

    const outside = buildSwingPoints([row("OUTSIDE", { close: 115.01, sma20: 100, perf1m: 3 })]);
    expect(outside.points[0]!.extension).toBeCloseTo(15.01);
    expect(outside.points[0]!.value[0]).toBe(15);
  });

  test("exact +15 points chain as wall points for jitter; the ±10 label threshold is inclusive", () => {
    const rows = ["E1", "E2", "E3"].map((s) =>
      row(s, { close: 115, sma20: 100, perf1m: 5 }),
    );
    const { points } = buildSwingPoints(rows);
    expect(points.map((p) => p.percentile)).toEqual([50, 50, 50]);
    const expected: Array<[number, number]> = [
      [15, 49],
      [14.6, 50],
      [14.2, 51],
    ];
    points.forEach((point, i) => {
      expect(point.value[0]).toBeCloseTo(expected[i]![0]);
      expect(point.value[1]).toBeCloseTo(expected[i]![1]);
    });

    const atThreshold = buildSwingPoints([row("AT10", { close: 110, sma20: 100, perf1m: 5 })]);
    expect(atThreshold.points[0]!.extension).toBeCloseTo(10);
    expect(atThreshold.points[0]!.labelled).toBe(true);
    const belowThreshold = buildSwingPoints([row("BELOW10", { close: 109.99, sma20: 100, perf1m: 5 })]);
    expect(belowThreshold.points[0]!.labelled).toBe(false);
  });
});

describe("SwingScatterView edge cases — SMA50 unknown on labelled extremes", () => {
  const labelledMutedRows = () => [
    row("NULL50", { close: 120, sma20: 100, sma50: null, aboveSma50: null, perf1m: 30 }),
    row("UNDEF50", { close: 120, sma20: 100, sma50: undefined, aboveSma50: undefined, perf1m: 20 }),
    row("ZERO50", { close: 120, sma20: 100, sma50: 0, perf1m: 10 }),
    row("NAN50", { close: 120, sma20: 100, sma50: Number.NaN, perf1m: 0 }),
    row("FLAGDOWN", { close: 120, sma20: 100, sma50: 90, aboveSma50: false, perf1m: -10 }),
    row("ABOVE", { close: 120, sma20: 100, sma50: 90, perf1m: -20 }),
  ];

  test("labelled extremes with unknown SMA50 carry the muted n/a fill and readable label ink; the backend flag still wins", () => {
    const rows = labelledMutedRows();
    const { points } = buildSwingPoints(rows);
    const bySym = Object.fromEntries(points.map((p) => [p.sym, p]));
    for (const sym of ["NULL50", "UNDEF50", "ZERO50", "NAN50"]) {
      const point = bySym[sym]!;
      expect(point.labelled).toBe(true);
      expect(swingAboveSma50(rows.find((r) => r.symbol === sym)!)).toBeNull();
      expect(point.aboveSma50).toBeNull();
      expect(point.itemStyle.color).toBe(VIZ_MUTED);
      // Label chips sit on the panel fill for every hue, ink checked against it.
      expect(point.labelColor).toBe(SWING_MARK_LABEL_COLOR);
      expect(contrastRatio(point.labelColor, VIZ_PANEL)).toBeGreaterThanOrEqual(4.5);
    }
    expect(bySym.FLAGDOWN!.aboveSma50).toBe(false);
    expect(bySym.FLAGDOWN!.itemStyle.color).toBe(VIZ_DOWN);
    expect(bySym.ABOVE!.aboveSma50).toBe(true);
    expect(bySym.ABOVE!.itemStyle.color).toBe(VIZ_UP);
  });

  test("rendered labelled muted extremes disclose the SMA50 n/a swatch", async () => {
    await renderSwing(labelledMutedRows());
    expect(screen.getByTestId("swing-scatter-swatch-unknown")).toBeInTheDocument();
    expect(screen.getByTestId("swing-scatter-legend")).toHaveTextContent("SMA50 n/a");
    const data = captured.option.series[0].data as any[];
    const datum = data.find((d) => d.sym === "NULL50");
    expect(datum.labelled).toBe(true);
    expect(datum.itemStyle.color).toBe(VIZ_MUTED);
    expect(datum.labelColor).toBe(SWING_MARK_LABEL_COLOR);
    expect(datum.labelText).toBe("NULL50");
  });
});

describe("SwingScatterView edge cases — duplicate symbols", () => {
  const duplicateRows = () => [
    row("ABC", {
      name: "Alpha Beta Corp IN",
      exchange: "NSE",
      close: 120,
      sma20: 100,
      perf1m: 30,
    }),
    row("ABC", {
      name: "Alpha Beta Corp US",
      exchange: "NYSE",
      close: 80,
      sma20: 100,
      perf1m: -30,
    }),
    row("MID", { close: 100, sma20: 100, perf1m: 0 }),
  ];

  test("same symbol on two exchanges: both plotted, tooltip/company identity distinct, labels stay bare", () => {
    const rows = duplicateRows();
    const { points, excludedCount } = buildSwingPoints(rows);
    expect(excludedCount).toBe(0);
    const abcs = points.filter((p) => p.sym === "ABC");
    expect(abcs).toHaveLength(2);
    expect(abcs.map((p) => p.company)).toEqual(["Alpha Beta Corp IN", "Alpha Beta Corp US"]);
    expect(abcs.map((p) => p.percentile)).toEqual([100, 0]);
    expect(abcs.map((p) => p.extension)).toEqual([20, -20]);
    for (const point of abcs) {
      expect(point.labelled).toBe(true);
      expect(point.labelText).toBe("ABC");
    }

    const option = buildSwingOption(rows) as any;
    const htmlFor = (company: string) =>
      option.tooltip.formatter({
        data: option.series[0].data.find((d: any) => d.company === company),
      });
    const htmlIn = htmlFor("Alpha Beta Corp IN");
    expect(htmlIn).toContain("Alpha Beta Corp IN");
    expect(htmlIn).toContain("Ext +20.00%");
    expect(htmlIn).toContain("(pct 100.0)");
    expect(htmlIn).not.toContain("Alpha Beta Corp US");
    const htmlUs = htmlFor("Alpha Beta Corp US");
    expect(htmlUs).toContain("Alpha Beta Corp US");
    expect(htmlUs).toContain("Ext -20.00%");
    expect(htmlUs).toContain("(pct 0.0)");
    expect(htmlUs).not.toContain("Alpha Beta Corp IN");
  });

  test("clicking either duplicate forwards the bare symbol; the tooltip is the distinguisher", async () => {
    const onSymbolClick = await renderSwing(duplicateRows());
    const data = captured.option.series[0].data as any[];
    const abcs = data.filter((d) => d.sym === "ABC");
    expect(abcs).toHaveLength(2);
    for (const datum of abcs) captured.clickHandler?.({ data: datum });
    expect(onSymbolClick.mock.calls).toEqual([["ABC"], ["ABC"]]);
  });

  test("identical duplicate rows are both retained (builder never dedupes by symbol)", () => {
    const original = row("DUPE", { close: 120, sma20: 100, perf1m: 5 });
    const { points, excludedCount, total } = buildSwingPoints([original, { ...original }]);
    expect(total).toBe(2);
    expect(excludedCount).toBe(0);
    expect(points).toHaveLength(2);
    expect(points.map((p) => p.sym)).toEqual(["DUPE", "DUPE"]);
    // Coincident wall points still jitter apart instead of stacking on one pixel.
    expect(new Set(points.map((p) => p.value[1].toFixed(6))).size).toBe(2);
    expect(nonFinitePaths(points)).toEqual([]);
  });
});

describe("SwingScatterView edge cases — round-4 label slots", () => {
  const ref = swingLabelRefGeometry(false);
  const centreYOf = (p: { value: [number, number]; labelDy: number }) =>
    (100 - p.value[1]) * (ref.plotHeightPx / 100) + p.labelDy;
  const minGapOf = (pts: ReadonlyArray<{ value: [number, number]; labelDy: number }>) => {
    const ys = pts.map(centreYOf);
    let min = Number.POSITIVE_INFINITY;
    for (let i = 0; i < ys.length; i += 1) {
      for (let j = i + 1; j < ys.length; j += 1) min = Math.min(min, Math.abs(ys[i]! - ys[j]!));
    }
    return min;
  };

  test("distinct-percentile top-right corner (98/99/100, all x=+15): slots ≥ min gap, inside the plot, order preserved, true pct kept", () => {
    const rows = [
      ...Array.from({ length: 100 }, (_, i) =>
        row(`F${String(i).padStart(3, "0")}`, { close: 100, sma20: 100, perf1m: i - 50 }),
      ),
      row("ORCHASPX", { close: 150, sma20: 100, perf1m: 50 }),
      row("PHANTOMFX", { close: 160, sma20: 100, perf1m: 51 }),
      row("SGLRES", { close: 170, sma20: 100, perf1m: 52 }),
    ];
    const { points } = buildSwingPoints(rows);
    const pile = points.filter((p) => ["ORCHASPX", "PHANTOMFX", "SGLRES"].includes(p.sym));
    expect(pile).toHaveLength(3);
    for (const point of pile) {
      expect(point.labelled).toBe(true);
      expect(point.corner).toBe("top-right");
      const centre = centreYOf(point);
      expect(centre).toBeGreaterThanOrEqual(SWING_LABEL_CHIP_HEIGHT_PX / 2 - 0.01);
      expect(centre).toBeLessThanOrEqual(ref.plotHeightPx - SWING_LABEL_CHIP_HEIGHT_PX / 2 + 0.01);
    }
    expect(pile.map((p) => p.percentile)).toEqual([
      expect.closeTo(98.039, 2),
      expect.closeTo(99.02, 2),
      100,
    ]);
    expect(minGapOf(pile)).toBeGreaterThanOrEqual(SWING_LABEL_MIN_GAP_PX - 0.01);
    const byPoint = [...pile].sort((a, b) => a.value[1] - b.value[1]).map((p) => p.sym);
    const byLabel = [...pile].sort((a, b) => centreYOf(b) - centreYOf(a)).map((p) => p.sym);
    expect(byLabel).toEqual(byPoint);
    // Every label in the whole plot is finite and inside the reference plot.
    for (const point of points.filter((p) => p.labelled)) {
      expect(Number.isFinite(point.labelDy)).toBe(true);
      expect(Number.isFinite(point.labelDx)).toBe(true);
      const centre = centreYOf(point);
      expect(centre).toBeGreaterThanOrEqual(SWING_LABEL_CHIP_HEIGHT_PX / 2 - 0.01);
      expect(centre).toBeLessThanOrEqual(ref.plotHeightPx - SWING_LABEL_CHIP_HEIGHT_PX / 2 + 0.01);
    }
    expect(nonFinitePaths(buildSwingOption(rows))).toEqual([]);
  });

  test("bottom-rail pile rebuild is deterministic in both offsets (labelDy and labelDx)", () => {
    const rows = [
      row("FWSTC", { close: 85, sma20: 100, perf1m: -30 }),
      row("KAPSTON", { close: 86, sma20: 100, perf1m: -30 }),
      row("PSRAJ", { close: 87, sma20: 100, perf1m: -30 }),
      ...[-10, 0, 10, 20, 30].map((perf, i) =>
        row(`FILL${i}`, { close: 100, sma20: 100, perf1m: perf }),
      ),
    ];
    const first = buildSwingPoints(rows).points;
    const second = buildSwingPoints(rows).points;
    expect(second.map((p) => p.labelDy)).toEqual(first.map((p) => p.labelDy));
    expect(second.map((p) => p.labelDx)).toEqual(first.map((p) => p.labelDx));
    const pile = first.filter((p) => ["FWSTC", "KAPSTON", "PSRAJ"].includes(p.sym));
    expect(minGapOf(pile)).toBeGreaterThanOrEqual(SWING_LABEL_MIN_GAP_PX - 0.01);
    // Wall labels grow inward: centred offset is exactly the placement base
    // (half chip + distance right of the point), no extra clamp shift at wide.
    for (const point of pile) {
      expect(point.labelDx).toBeCloseTo(
        swingLabelWidthPx(point.labelText!) / 2 + SWING_LABEL_DISTANCE,
        3,
      );
    }
    expect(swingLabelWidthPx("PSRAJ")).toBe(5 * 8 + 10);
  });

  test("narrow slot spacing uses the narrow reference geometry (wider percentile separation)", () => {
    const rows = [
      row("FWSTC", { close: 85, sma20: 100, perf1m: -30 }),
      row("KAPSTON", { close: 86, sma20: 100, perf1m: -30 }),
      row("PSRAJ", { close: 87, sma20: 100, perf1m: -30 }),
      ...[-10, 0, 10, 20, 30].map((perf, i) =>
        row(`FILL${i}`, { close: 100, sma20: 100, perf1m: perf }),
      ),
    ];
    const narrowRef = swingLabelRefGeometry(true);
    const { points } = buildSwingPoints(rows, true);
    const pile = points.filter((p) => ["FWSTC", "KAPSTON", "PSRAJ"].includes(p.sym));
    const ys = pile.map(
      (p) => (100 - p.value[1]) * (narrowRef.plotHeightPx / 100) + p.labelDy,
    );
    let min = Number.POSITIVE_INFINITY;
    for (let i = 0; i < ys.length; i += 1) {
      for (let j = i + 1; j < ys.length; j += 1) min = Math.min(min, Math.abs(ys[i]! - ys[j]!));
    }
    expect(min).toBeGreaterThanOrEqual(SWING_LABEL_MIN_GAP_PX - 0.01);
    const option = buildSwingOption(rows, true) as any;
    expect(option.series[0].labelLayout).toBeUndefined();
    expect(option.series[0].label).toEqual({ show: false });
    expect(option.series[1].label).toEqual({ show: false });
    // DOM projection at the narrow reference geometry: chip centres are the
    // display pixels + builder centre offsets, separation preserved. The
    // host is the full canvas (plot + axis margins), larger than the plot
    // the slots were clamped into, so no host clamp engages here.
    const chips = projectSwingLabels(
      option.series[0].data,
      { width: narrowRef.plotWidthPx + 100, height: narrowRef.plotHeightPx + 80 },
      ([x, y]) => [
        ((x + SWING_EXTENSION_LIMIT) / (2 * SWING_EXTENSION_LIMIT)) * narrowRef.plotWidthPx,
        ((100 - y) / 100) * narrowRef.plotHeightPx,
      ],
    ).filter((c) => pile.some((p) => p.sym === c.symbol));
    expect(chips).toHaveLength(3);
    for (const point of pile) {
      const chip = chips.find((c) => c.symbol === point.sym)!;
      const centreX =
        ((point.displayX + SWING_EXTENSION_LIMIT) / (2 * SWING_EXTENSION_LIMIT)) *
        narrowRef.plotWidthPx;
      // Round-5 resolver may widen a 20px slot vertically to the expanded
      // separation; x and slot order are preserved (asserted below), so
      // chip.y is no longer the raw builder centre + offset exactly.
      expect(chip.x).toBeCloseTo(centreX + point.labelDx, 3);
      expect(Number.isFinite(chip.y)).toBe(true);
      expect(chip.x - chip.width / 2).toBeGreaterThanOrEqual(2 - 0.01);
      expect(chip.x + chip.width / 2).toBeLessThanOrEqual(
        narrowRef.plotWidthPx + 100 - 2 + 0.01,
      );
    }
    const expectedYOf = (p: any) =>
      (100 - p.displayY) * (narrowRef.plotHeightPx / 100) + p.labelDy;
    expect([...chips].sort((a, b) => a.y - b.y).map((c) => c.symbol)).toEqual(
      [...pile].sort((a, b) => expectedYOf(a) - expectedYOf(b)).map((p) => p.sym),
    );
    for (let i = 0; i < chips.length; i += 1) {
      for (let j = i + 1; j < chips.length; j += 1) {
        const a = chips[i]!;
        const b = chips[j]!;
        const overlapW =
          (a.width + b.width) / 2 + 2 * SWING_LABEL_OVERLAP_EXPAND_PX - Math.abs(a.x - b.x);
        const overlapH =
          (a.height + b.height) / 2 + 2 * SWING_LABEL_OVERLAP_EXPAND_PX - Math.abs(a.y - b.y);
        expect(Math.max(0, overlapW) * Math.max(0, overlapH)).toBe(0);
      }
    }
    const chipYs = chips.map((c) => c.y).sort((a, b) => a - b);
    expect(Math.min(chipYs[1]! - chipYs[0]!, chipYs[2]! - chipYs[1]!)).toBeGreaterThanOrEqual(
      SWING_LABEL_MIN_GAP_PX - 0.01,
    );
    // Wall tiles must not be grid-clipped: clip off + padded grid insets.
    expect(option.series[0].clip).toBe(false);
    expect(option.series[1].clip).toBe(false);
    expect(option.grid.left).toBeGreaterThan(16);
    expect(option.grid.right).toBeGreaterThan(12);
  });
});
