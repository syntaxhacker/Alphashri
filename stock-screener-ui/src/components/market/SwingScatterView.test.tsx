// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { UIProvider, typeSize } from "@/ui";
import { VIZ_BG, VIZ_DOWN, VIZ_MUTED, VIZ_PANEL, VIZ_TEXT, VIZ_UP } from "@/ui/palette";
import { contrastRatio, pickTextColor } from "@/utils/contrast";
import type { MarketRow } from "@/types/marketScreener";
import { logoUrl } from "@/config/logos";
import {
  buildSwingOption,
  buildSwingPoints,
  clampSwingExtension,
  formatSwingRelVol,
  percentileRanks,
  swingAboveSma50,
  swingExtension,
  swingCornerKey,
  swingLabelPlacement,
  swingPointColor,
  swingTextOnFill,
  SWING_CAPTION_COLOR,
  SWING_EXTENSION_LIMIT,
  SWING_FIXED_SIZE,
  SWING_LOGO_SIZE,
  SWING_JITTER_PCT_WINDOW,
  SWING_JITTER_X_MAX,
  SWING_JITTER_Y_MAX,
  SWING_LABEL_CORNER_CAP,
  SWING_LABEL_DISTANCE,
  SWING_LABEL_LIMIT,
  SWING_LABEL_SPREAD_STEP_PX,
  SWING_MARK_LABEL_COLOR,
  SWING_QUADRANT_CAPTIONS,
  SWING_QUADRANT_PLACEMENTS,
  SwingScatterView,
} from "./SwingScatterView";

const captured = vi.hoisted(() => ({
  option: null as any,
  clickHandler: null as ((params: any) => void) | null,
  actions: [] as any[],
  calls: [] as Array<{ option: any; opts: any }>,
}));
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: () => ({
      setOption: (option: any, opts?: any) => {
        captured.option = option;
        captured.calls.push({ option, opts });
      },
      dispatchAction: (action: any) => {
        captured.actions.push(action);
      },
      on: (event: string, handler: (params: any) => void) => {
        if (event === "click") captured.clickHandler = handler;
      },
      resize: () => {},
      dispose: () => {},
    }),
  }),
}));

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

/** AAA strong+extended above SMA50, BBB weak+below, CCC at SMA20 with no SMA50. */
const fixture = () => [
  row("AAA", { close: 110, sma50: 100, perf1m: 20 }),
  row("BBB", { close: 90, sma50: 100, perf1m: -10 }),
  row("CCC", { close: 100, sma50: null, aboveSma50: null, perf1m: 0 }),
  row("DDD", { sma20: null, perf1m: 999 }),
  row("EEE", { perf1m: null }),
];

async function renderSwing(rows: MarketRow[], onSymbolClick = vi.fn()) {
  render(() => (
    <UIProvider>
      <SwingScatterView rows={rows} onSymbolClick={onSymbolClick} />
    </UIProvider>
  ));
  await vi.waitFor(() => expect(captured.option).toBeTruthy());
  return onSymbolClick;
}

const data = () => captured.option.series[0].data as any[];

beforeEach(() => {
  captured.option = null;
  captured.clickHandler = null;
  captured.actions = [];
  captured.calls = [];
});
afterEach(cleanup);

describe("SwingScatterView — extension maths", () => {
  test("extension is (close − sma20) / sma20 × 100, signed", () => {
    expect(swingExtension(110, 100)).toBeCloseTo(10);
    expect(swingExtension(90, 100)).toBeCloseTo(-10);
    expect(swingExtension(100, 100)).toBe(0);
    expect(swingExtension(105, 100)).toBeCloseTo(5);
  });

  test("extension is null without a usable close or a positive SMA20", () => {
    expect(swingExtension(null, 100)).toBeNull();
    expect(swingExtension(100, null)).toBeNull();
    expect(swingExtension(100, 0)).toBeNull();
    expect(swingExtension(100, -5)).toBeNull();
    expect(swingExtension(Number.NaN, 100)).toBeNull();
    expect(swingExtension(100, Number.POSITIVE_INFINITY)).toBeNull();
  });

  test("plot x clamps extensions to ±15%", () => {
    expect(SWING_EXTENSION_LIMIT).toBe(15);
    expect(clampSwingExtension(20)).toBe(15);
    expect(clampSwingExtension(-42)).toBe(-15);
    expect(clampSwingExtension(7.5)).toBe(7.5);
    expect(clampSwingExtension(Number.NaN)).toBe(0);
  });
});

describe("SwingScatterView — percentile ranks", () => {
  test("distinct values rank 0, 50, 100 in input order", () => {
    expect(percentileRanks([20, -10, 0])).toEqual([100, 0, 50]);
    const quarters = percentileRanks([-30, -20, -10, 0]);
    expect(quarters[0]).toBe(0);
    expect(quarters[1]).toBeCloseTo(100 / 3);
    expect(quarters[2]).toBeCloseTo(200 / 3);
    expect(quarters[3]).toBe(100);
  });

  test("ties share the average of the ranks they span", () => {
    // The two 20s span positions 1–2 of 0..3, so both rank at position 1.5 → 50.
    expect(percentileRanks([10, 20, 20, 30])).toEqual([0, 50, 50, 100]);
    expect(percentileRanks([5, 5, 5])).toEqual([50, 50, 50]);
  });

  test("a single value ranks 50 and empty input ranks nothing", () => {
    expect(percentileRanks([7])).toEqual([50]);
    expect(percentileRanks([])).toEqual([]);
  });

  test("non-finite entries rank NaN and do not shift the finite ranks", () => {
    const ranks = percentileRanks([Number.NaN, 10, 30]);
    expect(Number.isNaN(ranks[0])).toBe(true);
    expect(ranks.slice(1)).toEqual([0, 100]);
  });
});

describe("SwingScatterView — point building and exclusion", () => {
  test("rows missing close/SMA20/1M return (or symbol) are excluded and counted", () => {
    const { points, excludedCount, total } = buildSwingPoints(fixture());
    expect(total).toBe(5);
    expect(points.map((p) => p.sym)).toEqual(["AAA", "BBB", "CCC"]);
    expect(excludedCount).toBe(2);

    const more = buildSwingPoints([
      row("OK", {}),
      row("NOCLOSE", { close: null }),
      row("ZEROSMA", { sma20: 0 }),
      row("EMPTY", { symbol: "  " }),
    ]);
    expect(more.points.map((p) => p.sym)).toEqual(["OK"]);
    expect(more.excludedCount).toBe(3);
  });

  test("percentiles rank within eligible rows only — an excluded 999% return cannot shift them", () => {
    const { points } = buildSwingPoints(fixture());
    const bySym = Object.fromEntries(points.map((p) => [p.sym, p]));
    expect(bySym.BBB!.value).toEqual([-10, 0]);
    expect(bySym.CCC!.value).toEqual([0, 50]);
    expect(bySym.AAA!.value).toEqual([10, 100]);
    expect(bySym.AAA!.extension).toBeCloseTo(10);
    expect(bySym.AAA!.ret1m).toBe(20);
  });

  test("a wild extension keeps its raw value in the datum but plots clamped", () => {
    const { points } = buildSwingPoints([row("WILD", { close: 130, sma20: 100 })]);
    expect(points[0]!.extension).toBeCloseTo(30);
    expect(points[0]!.value[0]).toBe(15);
    expect(points[0]!.value[1]).toBe(50);
  });
});

describe("SwingScatterView — SMA50 colour split", () => {
  test("above SMA50 (flag or close ≥ sma50) is VIZ_UP, below is VIZ_DOWN, unknown is muted", () => {
    expect(swingAboveSma50(row("A", { close: 110, sma50: 100 }))).toBe(true);
    expect(swingAboveSma50(row("B", { close: 100, sma50: 100 }))).toBe(true);
    expect(swingAboveSma50(row("C", { close: 90, sma50: 100 }))).toBe(false);
    expect(swingAboveSma50(row("D", { close: 90, sma50: null }))).toBeNull();
    // The backend flag wins over the local comparison when both are present.
    expect(swingAboveSma50(row("E", { close: 110, sma50: 100, aboveSma50: false }))).toBe(false);
    expect(swingPointColor(true)).toBe(VIZ_UP);
    expect(swingPointColor(false)).toBe(VIZ_DOWN);
    expect(swingPointColor(null)).toBe(VIZ_MUTED);
  });

  test("rendered points carry the split colours", () => {
    const { points } = buildSwingPoints(fixture());
    const bySym = Object.fromEntries(points.map((p) => [p.sym, p]));
    expect(bySym.AAA!.itemStyle.color).toBe(VIZ_UP);
    expect(bySym.BBB!.itemStyle.color).toBe(VIZ_DOWN);
    expect(bySym.CCC!.itemStyle.color).toBe(VIZ_MUTED);
    expect(bySym.CCC!.aboveSma50).toBeNull();
  });

  test("text on a point fill comes from pickTextColor for that fill", () => {
    for (const fill of [VIZ_UP, VIZ_DOWN, VIZ_MUTED]) {
      expect(swingTextOnFill(fill)).toBe(pickTextColor(fill, VIZ_TEXT, VIZ_BG));
    }
    expect(contrastRatio(swingTextOnFill(VIZ_UP), VIZ_UP)).toBeGreaterThanOrEqual(4.5);
    expect(SWING_CAPTION_COLOR).toBe(pickTextColor(VIZ_PANEL, VIZ_TEXT, VIZ_BG));
    expect(contrastRatio(SWING_CAPTION_COLOR, VIZ_PANEL)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(SWING_MARK_LABEL_COLOR, VIZ_PANEL)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("SwingScatterView — extreme labels", () => {
  test("only extremes are labelled; the middle point stays unlabelled", () => {
    const { points } = buildSwingPoints(fixture());
    const bySym = Object.fromEntries(points.map((p) => [p.sym, p]));
    expect(bySym.AAA!.labelled).toBe(true);
    expect(bySym.BBB!.labelled).toBe(true);
    expect(bySym.CCC!.labelled).toBe(false);
    expect(bySym.CCC!.label).toBeUndefined();
    expect(bySym.AAA!.label?.formatter).toBe("AAA");
    expect(bySym.AAA!.label?.backgroundColor).toBe(VIZ_UP);
    expect(bySym.AAA!.label?.color).toBe(swingTextOnFill(VIZ_UP));
    // AAA sits on the top rail (pct 100, x +10 interior): label drops below it.
    expect(bySym.AAA!.label?.position).toBe("bottom");
    expect(bySym.AAA!.label?.align).toBe("center");
    // BBB sits on the bottom rail (pct 0): label rises above it.
    expect(bySym.BBB!.label?.position).toBe("top");
    expect(bySym.BBB!.label?.align).toBe("center");
    expect(bySym.AAA!.label?.distance).toBe(SWING_LABEL_DISTANCE);
  });

  test("labels are capped at 12, most extreme first, with hideOverlap on", () => {
    expect(SWING_LABEL_LIMIT).toBe(12);
    // 20 rows, all extended +14%: every row is an extreme by extension, so the
    // cap keeps the two percentile tails (score 1.0) then symbol order.
    const rows = Array.from({ length: 20 }, (_, i) =>
      row(`S${String(i).padStart(2, "0")}`, {
        close: 114,
        sma20: 100,
        perf1m: i - 10,
      }),
    );
    const { points } = buildSwingPoints(rows);
    const labelled = points.filter((p) => p.labelled).map((p) => p.sym);
    expect(labelled).toHaveLength(12);
    expect(labelled).toEqual([
      "S00", "S01", "S02", "S03", "S04", "S05",
      "S06", "S07", "S08", "S09", "S10", "S19",
    ]);
    const option = buildSwingOption(rows) as any;
    // labelLayout is a callback applying per-point spread dy (0 here: x=+14
    // never chains on the ±15 wall) with shiftY/hideOverlap backstops.
    expect(typeof option.series[0].labelLayout).toBe("function");
    expect(option.series[0].labelLayout({ dataIndex: 0 })).toEqual({
      dy: 0,
      hideOverlap: true,
      moveOverlap: "shiftY",
    });
    expect(option.series[0].label).toEqual({ show: false });
    // Every labelled point in this all-extended fixture grows inward.
    for (const point of points.filter((p) => p.labelled)) {
      expect(point.label?.position).toBe("left");
      expect(point.label?.align).toBe("right");
    }
  });
});

describe("SwingScatterView — label placement at clamped edges (verifier fix)", () => {
  const placementOf = (rows: MarketRow[], symbol: string) =>
    buildSwingPoints(rows).points.find((p) => p.sym === symbol)?.label;

  test("swingLabelPlacement: right wall grows left, left wall grows right, corners go horizontal", () => {
    expect(swingLabelPlacement(15, 100)).toEqual({
      position: "left",
      align: "right",
      distance: SWING_LABEL_DISTANCE,
    });
    expect(swingLabelPlacement(12, 50)).toMatchObject({ position: "left", align: "right" });
    expect(swingLabelPlacement(-15, 0)).toEqual({
      position: "right",
      align: "left",
      distance: SWING_LABEL_DISTANCE,
    });
    expect(swingLabelPlacement(-12, 50)).toMatchObject({ position: "right", align: "left" });
    // Corner: horizontal inward wins over the vertical rail rule.
    expect(swingLabelPlacement(15, 0).position).toBe("left");
    expect(swingLabelPlacement(-15, 100).position).toBe("right");
    // Interior x on a rail grows vertically inward; mid-plot keeps top/center.
    expect(swingLabelPlacement(0, 98)).toMatchObject({ position: "bottom", align: "center" });
    expect(swingLabelPlacement(0, 2)).toMatchObject({ position: "top", align: "center" });
    expect(swingLabelPlacement(3, 50)).toMatchObject({ position: "top", align: "center" });
    expect(SWING_LABEL_DISTANCE).toBeGreaterThanOrEqual(4);
  });

  test("builder: clamped extremes at ±15% carry inward labels with distance, interior extremes keep top/bottom", () => {
    const rows = [
      row("RIGHTWALL", { close: 140, sma20: 100, perf1m: 30 }),
      row("LEFTWALL", { close: 60, sma20: 100, perf1m: -30 }),
      row("TOPMID", { close: 100, sma20: 100, perf1m: 20 }),
      row("BOTMID", { close: 108, sma20: 100, perf1m: -20 }),
    ];
    // 4 rows: pcts are 100/0 and 66.7/33.3 by perf order; extremes are the
    // two walls (|ext| ≥10) and TOPMID via pct≥90? no — 66.7 <90, so labelled
    // set is walls + BOTMID? BOTMID ext +8 <10 and pct 33 — unlabelled. Assert walls.
    const { points } = buildSwingPoints(rows);
    const right = points.find((p) => p.sym === "RIGHTWALL")!;
    const left = points.find((p) => p.sym === "LEFTWALL")!;
    expect(right.value[0]).toBe(15);
    expect(right.label).toMatchObject({ position: "left", align: "right", distance: 6 });
    expect(left.value[0]).toBe(-15);
    expect(left.label).toMatchObject({ position: "right", align: "left", distance: 6 });
    expect(placementOf(rows, "TOPMID")).toBeUndefined();
  });

  test("a same-wall cluster (4 labels at x=+15, y 90–100) all grow inward and the option callback carries backstops", () => {
    const rows = [
      row("C1", { close: 150, sma20: 100, perf1m: 40 }),
      row("C2", { close: 160, sma20: 100, perf1m: 35 }),
      row("C3", { close: 170, sma20: 100, perf1m: 30 }),
      row("C4", { close: 180, sma20: 100, perf1m: 25 }),
      row("LOW1", { close: 100, sma20: 100, perf1m: -40 }),
      row("LOW2", { close: 99, sma20: 100, perf1m: -30 }),
    ];
    const { points } = buildSwingPoints(rows);
    const cluster = points.filter((p) => ["C1", "C2", "C3", "C4"].includes(p.sym));
    expect(cluster).toHaveLength(4);
    for (const point of cluster) {
      expect(point.value[0]).toBe(15);
      expect(point.labelled).toBe(true);
      expect(point.label).toMatchObject({ position: "left", align: "right" });
    }
    const option = buildSwingOption(rows) as any;
    expect(typeof option.series[0].labelLayout).toBe("function");
    // Percentiles here are 20 apart, so no wall chain forms and dy stays 0;
    // the backstops ride along on every callback return regardless.
    const c1Index = option.series[0].data.findIndex((p: any) => p.sym === "C1");
    expect(option.series[0].labelLayout({ dataIndex: c1Index })).toEqual({
      dy: 0,
      hideOverlap: true,
      moveOverlap: "shiftY",
    });
    // The dumped option data carries the same inward contract ECharts renders.
    for (const datum of option.series[0].data.filter((p: any) =>
      ["C1", "C2", "C3", "C4"].includes(p.sym),
    )) {
      expect(datum.label.position).toBe("left");
      expect(datum.label.align).toBe("right");
      expect(datum.label.distance).toBeGreaterThanOrEqual(4);
    }
  });

  test("caption placements sit at mid-edge quarter bands, never in a corner", () => {
    const all = Object.values(SWING_QUADRANT_PLACEMENTS).join(" ");
    // No corner anchoring anywhere: no top-3/bottom-3-style edge pins.
    expect(all).not.toMatch(/(^|\s)(top|bottom|left|right)-3(\s|$)/);
    expect(SWING_QUADRANT_PLACEMENTS.topRight).toContain("top-[25%]");
    expect(SWING_QUADRANT_PLACEMENTS.topRight).toContain("right-16");
    expect(SWING_QUADRANT_PLACEMENTS.bottomRight).toContain("bottom-[25%]");
    expect(SWING_QUADRANT_PLACEMENTS.bottomRight).toContain("right-16");
    expect(SWING_QUADRANT_PLACEMENTS.topLeft).toContain("top-[25%]");
    expect(SWING_QUADRANT_PLACEMENTS.topLeft).toContain("left-16");
    expect(SWING_QUADRANT_PLACEMENTS.bottomLeft).toContain("bottom-[25%]");
    expect(SWING_QUADRANT_PLACEMENTS.bottomLeft).toContain("left-16");
  });

  test("rendered caption chips carry the mid-edge placements, not corner classes", async () => {
    await renderSwing(fixture());
    const expectations: Array<[string, string]> = [
      ["swing-scatter-quadrant-top-right", SWING_QUADRANT_PLACEMENTS.topRight],
      ["swing-scatter-quadrant-bottom-right", SWING_QUADRANT_PLACEMENTS.bottomRight],
      ["swing-scatter-quadrant-top-left", SWING_QUADRANT_PLACEMENTS.topLeft],
      ["swing-scatter-quadrant-bottom-left", SWING_QUADRANT_PLACEMENTS.bottomLeft],
    ];
    for (const [testId, placement] of expectations) {
      const chip = screen.getByTestId(testId);
      for (const token of placement.split(" ")) {
        expect(chip.className).toContain(token);
      }
      expect(chip.className).not.toMatch(/(^|\s)(top|bottom|left|right)-3(\s|$)/);
    }
  });
});

describe("SwingScatterView — corner cap, jitter and label spread (round-3 verifier fix)", () => {
  /** 8 extremes piled into the top-right corner pixel + 152 ordinary extremes. */
  const cornerPileFixture = () => {
    const corners = Array.from({ length: 8 }, (_, i) =>
      row(`K0${i}`, { close: 150, sma20: 100, perf1m: 100 + i }),
    );
    const fillers = Array.from({ length: 152 }, (_, i) =>
      row(`F${String(i).padStart(3, "0")}`, {
        close: 114,
        sma20: 100,
        perf1m: -100 + i,
      }),
    );
    return [...corners, ...fillers];
  };

  /** 4 tied wall points at one true pixel (x=+15, pct 70) + 2 low fillers. */
  const coincidentFixture = () => [
    row("A", { close: 140, sma20: 100, perf1m: 30 }),
    row("B", { close: 140, sma20: 100, perf1m: 30 }),
    row("C", { close: 140, sma20: 100, perf1m: 30 }),
    row("D", { close: 140, sma20: 100, perf1m: 30 }),
    row("LOWA", { close: 100, sma20: 100, perf1m: -20 }),
    row("LOWB", { close: 100, sma20: 100, perf1m: -10 }),
  ];

  test("swingCornerKey maps wall×rail zones and rejects non-corners", () => {
    expect(SWING_LABEL_CORNER_CAP).toBe(3);
    expect(swingCornerKey(15, 100)).toBe("top-right");
    expect(swingCornerKey(12, 95)).toBe("top-right");
    expect(swingCornerKey(15, 0)).toBe("bottom-right");
    expect(swingCornerKey(-15, 98)).toBe("top-left");
    expect(swingCornerKey(-12, 5)).toBe("bottom-left");
    expect(swingCornerKey(15, 70)).toBeNull();
    expect(swingCornerKey(0, 100)).toBeNull();
    expect(swingCornerKey(-11, 0)).toBeNull();
  });

  test("8 extremes in one corner → at most 3 labelled there, slots filled elsewhere, total still 12", () => {
    const { points } = buildSwingPoints(cornerPileFixture());
    const labelled = points.filter((p) => p.labelled);
    const topRight = labelled.filter((p) => p.corner === "top-right");
    expect(topRight).toHaveLength(SWING_LABEL_CORNER_CAP);
    // All 8 corner rows share the same score/|ext|, so symbol order decides.
    expect(topRight.map((p) => p.sym)).toEqual(["K00", "K01", "K02"]);
    for (const skipped of ["K03", "K04", "K05", "K06", "K07"]) {
      expect(points.find((p) => p.sym === skipped)!.labelled).toBe(false);
      expect(points.find((p) => p.sym === skipped)!.corner).toBe("top-right");
    }
    // Freed slots fill from the next-most-extreme points outside the corner.
    expect(labelled).toHaveLength(SWING_LABEL_LIMIT);
    expect(labelled.filter((p) => p.corner !== "top-right")).toHaveLength(9);
  });

  test("display jitter keeps every plotted coordinate inside the axis bounds, even in the corner pile", () => {
    const { points } = buildSwingPoints(cornerPileFixture());
    for (const point of points) {
      expect(point.value[0]).toBeGreaterThanOrEqual(-SWING_EXTENSION_LIMIT);
      expect(point.value[0]).toBeLessThanOrEqual(SWING_EXTENSION_LIMIT);
      expect(point.value[1]).toBeGreaterThanOrEqual(0);
      expect(point.value[1]).toBeLessThanOrEqual(100);
    }
    // The 8 corner rows chain on the +15 wall (pct gaps ≈0.63 ≤ window):
    // lowest is nudged down 1pct, highest clamps at the rail.
    const k00 = points.find((p) => p.sym === "K00")!;
    const k07 = points.find((p) => p.sym === "K07")!;
    expect(k00.percentile).toBeCloseTo((152 / 159) * 100);
    expect(k00.value[1]).toBeCloseTo(k00.percentile - SWING_JITTER_Y_MAX);
    expect(k07.value[1]).toBe(100);
    // x tiers cycle 0 / 0.4 / 0.8 inward by rank: K00 stays at the wall, K02 is fully in.
    expect(k00.value[0]).toBe(15);
    const k02 = points.find((p) => p.sym === "K02")!;
    expect(k02.value[0]).toBeCloseTo(15 - SWING_JITTER_X_MAX);
    expect(k00.value[0]).toBeGreaterThanOrEqual(15 - SWING_JITTER_X_MAX);
  });

  test("coincident wall points: jitter separates display coords, true fields and tooltip values are preserved", () => {
    const rows = coincidentFixture();
    const first = buildSwingPoints(rows).points;
    const second = buildSwingPoints(rows).points;
    // Deterministic: identical rebuild, identical display positions.
    expect(second.map((p) => p.value)).toEqual(first.map((p) => p.value));

    const pile = first.filter((p) => ["A", "B", "C", "D"].includes(p.sym));
    for (const point of pile) {
      expect(point.extension).toBeCloseTo(40);
      expect(point.percentile).toBeCloseTo(70);
      expect(point.value[0]).toBeGreaterThanOrEqual(15 - SWING_JITTER_X_MAX);
      expect(point.value[0]).toBeLessThanOrEqual(15);
      expect(Math.abs(point.value[1] - point.percentile)).toBeLessThanOrEqual(SWING_JITTER_Y_MAX + 1e-9);
    }
    // Display positions are pairwise distinct in y (rank-stepped ±1pct).
    expect(new Set(pile.map((p) => p.value[1].toFixed(6))).size).toBe(4);
    const expectedY = [69, 69 + 2 / 3, 70 + 1 / 3, 71];
    pile.forEach((point, i) => expect(point.value[1]).toBeCloseTo(expectedY[i]!));

    const option = buildSwingOption(rows) as any;
    const datumC = option.series[0].data.find((p: any) => p.sym === "C");
    const html = option.tooltip.formatter({ data: datumC });
    expect(html).toContain("Ext +40.00%");
    expect(html).toContain("(pct 70.0)");
    expect(html).not.toContain("70.3");
  });

  test("label spread: coincident labelled chips get distinct centred dy steps via the callback", () => {
    const rows = coincidentFixture();
    const { points } = buildSwingPoints(rows);
    const pile = points.filter((p) => ["A", "B", "C", "D"].includes(p.sym));
    expect(pile.map((p) => p.labelDy)).toEqual([
      -1.5 * SWING_LABEL_SPREAD_STEP_PX,
      -0.5 * SWING_LABEL_SPREAD_STEP_PX,
      0.5 * SWING_LABEL_SPREAD_STEP_PX,
      1.5 * SWING_LABEL_SPREAD_STEP_PX,
    ]);
    expect(new Set(pile.map((p) => p.labelDy)).size).toBe(4);
    expect(SWING_LABEL_SPREAD_STEP_PX).toBeGreaterThanOrEqual(18);
    // Unlabelled / alone points keep dy 0.
    expect(points.find((p) => p.sym === "LOWA")!.labelDy).toBe(0);

    const option = buildSwingOption(rows) as any;
    expect(typeof option.series[0].labelLayout).toBe("function");
    const callback = option.series[0].labelLayout as (p: { dataIndex?: number }) => any;
    // dataIndex follows points order (A=0, B=1, C=2, D=3, LOWA=4).
    expect(callback({ dataIndex: 0 })).toEqual({
      dy: -30,
      hideOverlap: true,
      moveOverlap: "shiftY",
    });
    expect(callback({ dataIndex: 1 }).dy).toBe(-10);
    expect(callback({ dataIndex: 2 }).dy).toBe(10);
    expect(callback({ dataIndex: 3 }).dy).toBe(30);
    expect(callback({ dataIndex: 4 }).dy).toBe(0);
    expect(callback({})).toEqual({ dy: 0, hideOverlap: true, moveOverlap: "shiftY" });
  });

  test("jitter constants stay inside the brief bounds", () => {
    expect(SWING_JITTER_PCT_WINDOW).toBe(2);
    expect(SWING_JITTER_X_MAX).toBeLessThanOrEqual(0.8);
    expect(SWING_JITTER_Y_MAX).toBeLessThanOrEqual(1);
  });
});

describe("SwingScatterView — company logos on labelled extremes", () => {
  // AAA labelled+logo, BBB labelled+invalid slug, CCC unlabelled+logo, DDD labelled+no logoid.
  const logoFixture = () => [
    row("AAA", { close: 110, sma20: 100, sma50: 100, perf1m: 20, logoid: "aaa-logo" }),
    row("BBB", { close: 90, sma20: 100, sma50: 100, perf1m: -10, logoid: "bad slug!" }),
    row("CCC", {
      close: 100,
      sma20: 100,
      sma50: null,
      aboveSma50: null,
      perf1m: 0,
      logoid: "ccc-logo",
    }),
    row("DDD", { close: 115, sma20: 100, perf1m: 15, logoid: null }),
  ];

  test("labelled point with a logoid draws the logo image at logo size, label and true values retained", () => {
    const { points } = buildSwingPoints(logoFixture());
    const bySym = Object.fromEntries(points.map((p) => [p.sym, p]));
    const aaa = bySym.AAA!;
    expect(aaa.labelled).toBe(true);
    expect(aaa.symbol.startsWith("image://")).toBe(true);
    expect(aaa.symbol).toBe(`image://${logoUrl("aaa-logo")}`);
    expect(aaa.symbol).toContain("/api/logos/aaa-logo.svg");
    expect(aaa.symbolSize).toBe(SWING_LOGO_SIZE);
    expect(SWING_LOGO_SIZE).toBe(18);
    expect(aaa.logoid).toBe("aaa-logo");
    // Round-3 label chip rides beside the logo; colour split and coords unchanged.
    expect(aaa.label).toMatchObject({ show: true, formatter: "AAA", position: "bottom" });
    expect(aaa.itemStyle.color).toBe(VIZ_UP);
    expect(aaa.value).toEqual([10, 100]);
    expect(aaa.extension).toBeCloseTo(10);
    expect(aaa.percentile).toBe(100);
  });

  test("labelled without a usable logoid (null or invalid slug) keeps the circle — no broken image", () => {
    const { points } = buildSwingPoints(logoFixture());
    const bySym = Object.fromEntries(points.map((p) => [p.sym, p]));
    expect(bySym.BBB!.labelled).toBe(true);
    expect(bySym.BBB!.symbol).toBe("circle");
    expect(bySym.BBB!.symbolSize).toBeUndefined();
    expect(bySym.BBB!.logoid).toBeNull();
    expect(bySym.BBB!.label?.formatter).toBe("BBB");
    expect(bySym.DDD!.labelled).toBe(true);
    expect(bySym.DDD!.symbol).toBe("circle");
    expect(bySym.DDD!.symbolSize).toBeUndefined();
    expect(bySym.DDD!.logoid).toBeNull();
  });

  test("unlabelled point with a logoid stays a plain circle at series size", () => {
    const { points } = buildSwingPoints(logoFixture());
    const ccc = points.find((p) => p.sym === "CCC")!;
    expect(ccc.labelled).toBe(false);
    expect(ccc.symbol).toBe("circle");
    expect(ccc.symbolSize).toBeUndefined();
    expect(ccc.label).toBeUndefined();
    // The slug is carried on the datum but only labelled points render it.
    expect(ccc.logoid).toBe("ccc-logo");
  });

  test("option dump: series circle size untouched, logo datum overrides, tooltip unchanged", () => {
    const option = buildSwingOption(logoFixture()) as any;
    expect(option.series[0].symbolSize).toBe(SWING_FIXED_SIZE);
    const datumA = option.series[0].data.find((p: any) => p.sym === "AAA");
    expect(datumA.symbol).toBe(`image://${logoUrl("aaa-logo")}`);
    expect(datumA.symbolSize).toBe(SWING_LOGO_SIZE);
    const html = option.tooltip.formatter({ data: datumA });
    expect(html).toContain("Ext +10.00%");
    expect(html).toContain("1M +20.00%");
    expect(html).toContain("(pct 100.0)");
    expect(html).not.toContain("<img");
    // Circle datums in the same dump keep the fallback symbol.
    for (const sym of ["BBB", "CCC", "DDD"]) {
      const datum = option.series[0].data.find((p: any) => p.sym === sym);
      expect(datum.symbol).toBe("circle");
    }
  });

  test("clicking a logo datum still forwards the raw symbol", async () => {
    const onSymbolClick = await renderSwing(logoFixture());
    const logoDatum = data().find((p) => p.sym === "AAA");
    expect(logoDatum.symbol.startsWith("image://")).toBe(true);
    captured.clickHandler?.({ data: logoDatum });
    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith("AAA");
  });
});

describe("SwingScatterView — option shape", () => {
  test("axes span clamped extension and 0–100 percentile with named scales", () => {
    const option = buildSwingOption(fixture()) as any;
    expect(option.animation).toBe(false);
    expect(option.xAxis).toMatchObject({ type: "value", min: -15, max: 15 });
    expect(option.xAxis.name).toContain("SMA20");
    expect(option.yAxis).toMatchObject({ type: "value", min: 0, max: 100 });
    expect(option.yAxis.name).toContain("percentile");
    expect(option.xAxis.axisLabel.fontSize).toBe(typeSize("micro"));
    expect(option.yAxis.axisLabel.fontSize).toBe(typeSize("micro"));
    expect(option.grid.containLabel).toBe(true);
    expect(option.series[0].id).toBe("swing-scatter-points");
  });

  test("guides sit at x=0 (labelled at SMA20) and y=50, with inside zoom and a restore tool", () => {
    const option = buildSwingOption(fixture()) as any;
    const lines = option.series[0].markLine.data;
    expect(lines[0].xAxis).toBe(0);
    expect(lines[0].label.formatter).toBe("at SMA20");
    expect(lines[1].yAxis).toBe(50);
    expect(lines[1].label.show).toBe(false);
    const zooms = option.dataZoom as any[];
    expect(zooms.filter((z) => z.type === "inside")).toHaveLength(2);
    expect(zooms.filter((z) => z.type === "slider")).toHaveLength(1);
    expect(option.toolbox.feature.restore.title).toBe("Reset view");
  });

  test("tooltip shows symbol, extension, 1M, RSI, rel vol and pos52; missing reads n/a", () => {
    const built = buildSwingOption([
      row("AAA", { close: 110, sma20: 100, perf1m: 12.34, rsi: 62, relativeVolume: 2.5, pos52w: 84 }),
      row("BBB", { close: 100, sma20: 100, perf1m: -3, rsi: null, relativeVolume: null, pos52w: null }),
    ]) as any;
    const pointA = built.series[0].data.find((p: any) => p.sym === "AAA");
    const htmlA = built.tooltip.formatter({ data: pointA });
    expect(htmlA).toContain("<b>AAA</b>");
    expect(htmlA).toContain("Ext +10.00%");
    expect(htmlA).toContain("1M +12.34%");
    expect(htmlA).toContain("RSI 62.0");
    expect(htmlA).toContain("Rel vol 2.5×");
    expect(htmlA).toContain("pos52 84.0");

    const pointB = built.series[0].data.find((p: any) => p.sym === "BBB");
    const htmlB = built.tooltip.formatter({ data: pointB });
    expect(htmlB).toContain("1M -3.00%");
    expect(htmlB).toContain("RSI n/a");
    expect(htmlB).toContain("Rel vol n/a");
    expect(htmlB).toContain("pos52 n/a");
    expect(htmlB).not.toContain("NaN");
  });

  test("a prefixed raw symbol displays bare in tooltip and labels but stays raw for clicks", async () => {
    const prefixed = row("NSE:RELIANCE", {
      name: "Reliance Industries",
      close: 115,
      sma20: 100,
      perf1m: 30,
    });
    const onSymbolClick = await renderSwing([prefixed, row("CCC", { perf1m: 0 })]);
    const point = data().find((p: any) => p.sym === "NSE:RELIANCE");
    expect(point.sym).toBe("NSE:RELIANCE");
    expect(point.label.formatter).toBe("RELIANCE");
    const html = (buildSwingOption([prefixed]) as any).tooltip.formatter({ data: point });
    expect(html).toContain("<b>RELIANCE</b>");
    expect(html).not.toContain("NSE:RELIANCE");
    captured.clickHandler?.({ data: point });
    expect(onSymbolClick).toHaveBeenCalledWith("NSE:RELIANCE");
  });

  test("rel vol formatting: one decimal with ×, n/a when absent or negative", () => {
    expect(formatSwingRelVol(2.5)).toBe("2.5×");
    expect(formatSwingRelVol(0)).toBe("0.0×");
    expect(formatSwingRelVol(null)).toBe("n/a");
    expect(formatSwingRelVol(-1)).toBe("n/a");
  });
});

describe("SwingScatterView — snapshot field audit traps", () => {
  test("strength percentile reads perf1m (1M return), never change1m (1-minute move)", () => {
    // change1m screams the opposite of perf1m on both rows; ranks must follow perf1m.
    const { points } = buildSwingPoints([
      row("STRONG1M", { perf1m: 25, change1m: -9, change: -2 }),
      row("WEAK1M", { perf1m: -8, change1m: 9, change: 3 }),
    ]);
    const bySym = Object.fromEntries(points.map((p) => [p.sym, p]));
    expect(bySym.STRONG1M!.percentile).toBe(100);
    expect(bySym.STRONG1M!.ret1m).toBe(25);
    expect(bySym.WEAK1M!.percentile).toBe(0);
    expect(bySym.WEAK1M!.ret1m).toBe(-8);
  });

  test("null aboveSma50 is neither colour bucket: neutral fill, disclosed in the legend", async () => {
    expect(swingAboveSma50(row("N", { sma50: null, aboveSma50: null }))).toBeNull();
    expect(swingPointColor(swingAboveSma50(row("N", { sma50: null, aboveSma50: null })))).toBe(
      VIZ_MUTED,
    );
    await renderSwing(fixture());
    expect(screen.getByTestId("swing-scatter-swatch-unknown")).toBeInTheDocument();
    expect(screen.getByTestId("swing-scatter-legend")).toHaveTextContent("SMA50 n/a");
  });

  test("with every flag known, the unknown swatch is absent", async () => {
    await renderSwing([
      row("AAA", { aboveSma50: true }),
      row("BBB", { aboveSma50: false, close: 90, sma50: 100 }),
    ]);
    expect(screen.queryByTestId("swing-scatter-swatch-unknown")).not.toBeInTheDocument();
    expect(screen.getByTestId("swing-scatter-legend")).not.toHaveTextContent("SMA50 n/a");
  });

  test("pos52 tooltip reads pos52w, not to52wHighPct or pct.off52wHigh", () => {
    const source = row("AAA", {
      pos52w: 84,
      to52wHighPct: -2,
      pct: { off52wHigh: 0.91 },
    });
    const { points } = buildSwingPoints([source]);
    expect(points[0]!.pos52w).toBe(84);
    const html = (buildSwingOption([source]) as any).tooltip.formatter({ data: points[0] });
    expect(html).toContain("pos52 84.0");
    expect(html).not.toContain("0.91");
  });

  test("undefined snapshot fields are treated exactly like null (rsi/relvol/pos52, aboveSma*)", () => {
    const sparse = row("SPARSE", {
      rsi: undefined,
      relativeVolume: undefined,
      pos52w: undefined,
      sma50: undefined,
      aboveSma50: undefined,
    });
    const { points } = buildSwingPoints([sparse]);
    expect(points).toHaveLength(1);
    expect(points[0]!.rsi).toBeNull();
    expect(points[0]!.relativeVolume).toBeNull();
    expect(points[0]!.pos52w).toBeNull();
    expect(points[0]!.aboveSma50).toBeNull();
    expect(points[0]!.itemStyle.color).toBe(VIZ_MUTED);
    const html = (buildSwingOption([sparse]) as any).tooltip.formatter({ data: points[0] });
    expect(html).toContain("RSI n/a");
    expect(html).toContain("Rel vol n/a");
    expect(html).toContain("pos52 n/a");
  });
});

describe("SwingScatterView — render", () => {
  test("renders frame, canvas, count, quadrant captions, legend and excluded note", async () => {
    await renderSwing(fixture());
    expect(screen.getByTestId("swing-scatter-view")).toBeInTheDocument();
    expect(screen.getByTestId("swing-scatter-canvas")).toBeInTheDocument();
    expect(screen.getByTestId("swing-scatter-count")).toHaveTextContent("3 / 5");
    expect(screen.getByTestId("swing-scatter-count")).toHaveAttribute(
      "title",
      "3 of 5 eligible rows plotted (missing close/SMA20/1M return excluded)",
    );
    expect(data()).toHaveLength(3);
    expect(data().map((p) => p.value)).toEqual([
      [10, 100],
      [-10, 0],
      [0, 50],
    ]);

    expect(screen.getByTestId("swing-scatter-quadrant-top-right")).toHaveTextContent(
      SWING_QUADRANT_CAPTIONS.topRight,
    );
    expect(screen.getByTestId("swing-scatter-quadrant-top-right")).toHaveTextContent("chase risk");
    expect(screen.getByTestId("swing-scatter-quadrant-bottom-right")).toHaveTextContent(
      SWING_QUADRANT_CAPTIONS.bottomRight,
    );
    expect(screen.getByTestId("swing-scatter-quadrant-bottom-right")).toHaveTextContent(
      "pullback zone",
    );
    expect(screen.getByTestId("swing-scatter-quadrant-top-left")).toHaveTextContent("Weak");
    expect(screen.getByTestId("swing-scatter-quadrant-bottom-left")).toHaveTextContent("Weak");

    const legend = screen.getByTestId("swing-scatter-legend");
    expect(legend).toHaveTextContent("above SMA50");
    expect(legend).toHaveTextContent("below SMA50");
    expect(legend).toHaveTextContent("SMA50 n/a");
    expect(screen.getByTestId("swing-scatter-excluded")).toHaveTextContent("excluded 2");
  });

  test("the canvas fills the flex frame like its siblings", async () => {
    await renderSwing(fixture());
    const canvas = screen.getByTestId("swing-scatter-canvas");
    expect(canvas).toHaveStyle({ height: "100%", width: "100%" });
    expect(canvas.parentElement).toHaveClass("flex-1", "min-h-0");
    expect(screen.getByTestId("swing-scatter-view")).toHaveClass(
      "flex-1",
      "min-w-0",
      "min-h-0",
      "flex",
      "flex-col",
    );
  });

  test("clicking a point forwards its symbol and Reset view dispatches restore", async () => {
    const onSymbolClick = await renderSwing(fixture());
    captured.clickHandler?.({ data: data()[0] });
    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith("AAA");
    fireEvent.click(screen.getByTestId("swing-scatter-zoom-reset"));
    expect(captured.actions).toEqual([{ type: "restore" }]);
  });

  test("no eligible rows renders the filling empty state with the excluded count, no canvas", () => {
    render(() => (
      <UIProvider>
        <SwingScatterView rows={[row("X", { sma20: null }), row("Y", { perf1m: null })]} />
      </UIProvider>
    ));
    const empty = screen.getByTestId("swing-scatter-empty");
    expect(empty).toHaveTextContent("No SMA20 / 1M return data in the current filter.");
    expect(empty).toHaveClass("flex-1", "min-h-0", "items-center", "justify-center");
    expect(screen.queryByTestId("swing-scatter-canvas")).not.toBeInTheDocument();
    expect(screen.queryByTestId("swing-scatter-quadrants")).not.toBeInTheDocument();
    expect(screen.getByTestId("swing-scatter-count")).toHaveTextContent("0 / 2");
    expect(screen.getByTestId("swing-scatter-excluded")).toHaveTextContent("excluded 2");
  });

  test("a poll with identical values reuses the cached option; changed data merges", async () => {
    const { createSignal } = await import("solid-js");
    const [rows, setRows] = createSignal<MarketRow[]>(fixture());
    render(() => (
      <UIProvider>
        <SwingScatterView rows={rows()} />
      </UIProvider>
    ));
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 0));
    const firstOption = captured.option;
    const callsAfterMount = captured.calls.length;

    setRows(rows().map((r) => ({ ...r })));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(captured.option).toBe(firstOption);
    expect(captured.calls.length).toBe(callsAfterMount);

    setRows(rows().map((r) => (r.symbol === "AAA" ? { ...r, close: 120 } : { ...r })));
    await vi.waitFor(() => expect(captured.option).not.toBe(firstOption));
    const lastCall = captured.calls[captured.calls.length - 1]!;
    expect(lastCall.opts?.notMerge).not.toBe(true);
    expect(captured.option.series[0].id).toBe("swing-scatter-points");
    expect(
      captured.option.series[0].data.find((p: any) => p.sym === "AAA").value,
    ).toEqual([15, 100]);
  });
});
