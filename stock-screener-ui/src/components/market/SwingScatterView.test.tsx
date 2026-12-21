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
  swingPointSize,
  SWING_CAPTION_COLOR,
  SWING_CIRCLE_OPACITY,
  SWING_EXTENSION_LIMIT,
  SWING_FIXED_SIZE,
  SWING_LOGO_LARGE_LIMIT,
  SWING_LOGO_LIMIT,
  SWING_LOGO_MID_LIMIT,
  SWING_LOGO_SIZE,
  SWING_LOGO_SIZE_LARGE,
  SWING_LOGO_SIZE_LARGE_NARROW,
  SWING_LOGO_SIZE_MIN,
  SWING_LOGO_SIZE_MIN_NARROW,
  SWING_LOGO_SIZE_SMALL,
  SWING_LOGO_SIZE_SMALL_NARROW,
  SWING_POINT_MAX_SIZE,
  SWING_POINT_MIN_SIZE,
  SWING_JITTER_PCT_WINDOW,
  SWING_JITTER_X_MAX,
  SWING_JITTER_Y_MAX,
  SWING_LABEL_CORNER_CAP,
  SWING_LABEL_DISTANCE,
  SWING_LABEL_LIMIT,
  SWING_LABEL_SPREAD_STEP_PX,
  SWING_LABEL_CHIP_HEIGHT_PX,
  SWING_LABEL_MIN_GAP_PX,
  SWING_GRID_EDGE_PAD_PX,
  SWING_GRID_LEFT_PX,
  SWING_GRID_RIGHT_PX,
  SWING_MARK_LABEL_COLOR,
  SWING_QUADRANT_CAPTIONS,
  SWING_QUADRANT_PLACEMENTS,
  projectSwingLabels,
  resolveSwingLabelOverlaps,
  SWING_LABEL_OVERLAY_CHIP_HEIGHT_PX,
  SWING_LABEL_OVERLAP_EXPAND_PX,
  SWING_LABEL_OVERLAY_MARGIN_PX,
  swingLabelRefGeometry,
  swingLabelWidthPx,
  swingQuadrantCaptionLayout,
  SwingScatterView,
} from "./SwingScatterView";

const captured = vi.hoisted(() => ({
  option: null as any,
  clickHandler: null as ((params: any) => void) | null,
  finishedHandler: null as (() => void) | null,
  resizeCallback: null as ((entries: any[]) => void) | null,
  toPixel: ((value: [number, number]): [number, number] => [
    ((value[0] + 15) / 30) * 800,
    ((100 - value[1]) / 100) * 600,
  ]) as (value: [number, number]) => readonly [number, number],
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
      on: (event: string, handler: (...args: any[]) => void) => {
        if (event === "click") captured.clickHandler = handler as (params: any) => void;
        if (event === "finished") captured.finishedHandler = handler as () => void;
      },
      off: (event: string, handler: (...args: any[]) => void) => {
        if (event === "finished" && captured.finishedHandler === handler) {
          captured.finishedHandler = null;
        }
      },
      convertToPixel: (_finder: any, value: [number, number]) => captured.toPixel(value),
      resize: () => {},
      dispose: () => {},
    }),
  }),
}));

// Count symbol formatting inside the point transform: an identical poll must
// not run it again (the cached point set is reused).
const symbolCalls = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/config/tvSymbols", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/tvSymbols")>();
  return {
    ...actual,
    displaySymbol: (symbol: string) => {
      symbolCalls.count += 1;
      return actual.displaySymbol(symbol);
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

/** happy-dom reports 0 sizes; the DOM overlay only projects with a real host size. */
function stubHostSize(width: number, height: number) {
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => width },
    clientHeight: { configurable: true, get: () => height },
  });
}
function unstubHostSize() {
  delete (HTMLElement.prototype as any).clientWidth;
  delete (HTMLElement.prototype as any).clientHeight;
}

beforeEach(() => {
  captured.option = null;
  captured.clickHandler = null;
  captured.finishedHandler = null;
  captured.resizeCallback = null;
  captured.toPixel = (value: [number, number]): [number, number] => [
    ((value[0] + 15) / 30) * 800,
    ((100 - value[1]) / 100) * 600,
  ];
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

  test("label chips use the RSI×ADX panel scheme: VIZ_PANEL fill (DOM style), contrast-checked ink on the datum", () => {
    const { points } = buildSwingPoints(fixture());
    for (const point of points.filter((p) => p.labelled)) {
      expect(point.labelColor).toBe(SWING_MARK_LABEL_COLOR);
      expect(point.labelText).toBe(point.sym);
    }
    for (const point of points.filter((p) => !p.labelled)) {
      expect(point.labelText).toBeNull();
    }
    expect(contrastRatio(SWING_MARK_LABEL_COLOR, VIZ_PANEL)).toBeGreaterThanOrEqual(4.5);
    expect(SWING_CAPTION_COLOR).toBe(pickTextColor(VIZ_PANEL, VIZ_TEXT, VIZ_BG));
    expect(contrastRatio(SWING_CAPTION_COLOR, VIZ_PANEL)).toBeGreaterThanOrEqual(4.5);
  });

  test("circle size follows √cap like RSI×ADX, with the fixed fallback for missing caps", () => {
    expect(swingPointSize(null, 5000)).toBe(SWING_FIXED_SIZE);
    expect(swingPointSize(Number.NaN, 5000)).toBe(SWING_FIXED_SIZE);
    expect(swingPointSize(0, 5000)).toBe(SWING_FIXED_SIZE);
    expect(swingPointSize(5000, 5000)).toBe(SWING_POINT_MAX_SIZE);
    expect(swingPointSize(1250, 5000)).toBeCloseTo(
      SWING_POINT_MIN_SIZE + (SWING_POINT_MAX_SIZE - SWING_POINT_MIN_SIZE) * 0.5,
    );
    const { points } = buildSwingPoints([
      row("BIG", { marketCapCr: 4000 }),
      row("SMALL", { marketCapCr: 250 }),
      row("NOCAP", { marketCapCr: null }),
    ]);
    const bySym = Object.fromEntries(points.map((p) => [p.sym, p]));
    expect(bySym.BIG!.symbolSize).toBe(SWING_POINT_MAX_SIZE);
    expect(bySym.NOCAP!.symbolSize).toBe(SWING_FIXED_SIZE);
    expect(bySym.SMALL!.symbolSize).toBeGreaterThan(SWING_POINT_MIN_SIZE);
    expect(bySym.SMALL!.symbolSize).toBeLessThan(bySym.BIG!.symbolSize);
    for (const point of points) expect(Number.isFinite(point.symbolSize)).toBe(true);
  });
});

describe("SwingScatterView — extreme labels", () => {
  test("only extremes are labelled; the middle point stays unlabelled", () => {
    const { points } = buildSwingPoints(fixture());
    const bySym = Object.fromEntries(points.map((p) => [p.sym, p]));
    expect(bySym.AAA!.labelled).toBe(true);
    expect(bySym.BBB!.labelled).toBe(true);
    expect(bySym.CCC!.labelled).toBe(false);
    expect(bySym.CCC!.labelText).toBeNull();
    expect(bySym.AAA!.labelText).toBe("AAA");
    // Panel chip, not the point fill — same scheme as the RSI×ADX mark labels.
    expect(bySym.AAA!.labelColor).toBe(SWING_MARK_LABEL_COLOR);
    // Centred DOM offsets: AAA on the top rail (pct 100, x +10 interior) sits
    // BELOW its point by chip-half + distance; BBB on the bottom rail above.
    const railDy = SWING_LABEL_CHIP_HEIGHT_PX / 2 + SWING_LABEL_DISTANCE;
    expect(bySym.AAA!.labelDy).toBeCloseTo(railDy, 3);
    expect(bySym.BBB!.labelDy).toBeCloseTo(-railDy, 3);
    expect(bySym.AAA!.labelDx).toBe(0);
    expect(bySym.AAA!.displayX).toBe(10);
    expect(bySym.AAA!.displayY).toBe(100);
  });

  test("labels are capped at 12, most extreme first; canvas labels stay off (DOM overlay carries them)", () => {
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
    // No canvas labelLayout at all: both series keep labels off and the DOM
    // overlay projects the labelled datums instead.
    expect(option.series[0].labelLayout).toBeUndefined();
    expect(option.series[0].label).toEqual({ show: false });
    expect(option.series[1].label).toEqual({ show: false });
    // Every labelled point in this all-extended fixture (+14% wall side)
    // grows inward: centred chip sits LEFT of its point by half chip + distance.
    for (const point of points.filter((p) => p.labelled)) {
      expect(point.labelText).toBe(point.sym);
      expect(point.labelDx).toBeLessThan(-SWING_LABEL_DISTANCE);
    }
  });
});

describe("SwingScatterView — label placement at clamped edges (verifier fix)", () => {
  const pointOf = (rows: MarketRow[], symbol: string) =>
    buildSwingPoints(rows).points.find((p) => p.sym === symbol);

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
    // Right wall: centred chip sits left of the point (half chip + distance).
    expect(right.labelDx).toBeCloseTo(-(swingLabelWidthPx("RIGHTWALL") / 2 + SWING_LABEL_DISTANCE), 3);
    expect(left.value[0]).toBe(-15);
    expect(left.labelDx).toBeCloseTo(swingLabelWidthPx("LEFTWALL") / 2 + SWING_LABEL_DISTANCE, 3);
    expect(pointOf(rows, "TOPMID")!.labelled).toBe(false);
    expect(pointOf(rows, "TOPMID")!.labelText).toBeNull();
  });

  test("a same-wall cluster (4 labels at x=+15, y 90–100) all grow inward; the option carries no canvas labelLayout", () => {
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
      // Wall-side placement: chip centre left of the point by half chip + 6.
      expect(point.labelDx).toBeLessThan(-SWING_LABEL_DISTANCE);
      expect(point.labelText).toBe(point.sym);
    }
    const option = buildSwingOption(rows) as any;
    expect(option.series[0].labelLayout).toBeUndefined();
    expect(option.series[0].label).toEqual({ show: false });
    // The dumped option data carries the display/offset contract the DOM
    // projection consumes (true percentile kept alongside jittered display).
    for (const datum of option.series[0].data.filter((p: any) =>
      ["C1", "C2", "C3", "C4"].includes(p.sym),
    )) {
      expect(datum.displayX).toBe(datum.value[0]);
      expect(datum.displayY).toBe(datum.value[1]);
      expect(datum.labelDx).toBeLessThanOrEqual(-SWING_LABEL_DISTANCE);
      expect(Number.isFinite(datum.labelDy)).toBe(true);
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

  test("label spread: coincident labelled chips get order-preserving centred slots (wall placement base is 0)", () => {
    const rows = coincidentFixture();
    const { points } = buildSwingPoints(rows);
    const pile = points.filter((p) => ["A", "B", "C", "D"].includes(p.sym));
    // Display ys after jitter are 69 / 69.67 / 70.33 / 71 (A bottom-most), so
    // order-preserving slots centred on their centroid give A the largest
    // downward dy — the old ascending-rank steps crossed the labels.
    const expectedDy = [24.8, 8.267, -8.267, -24.8];
    pile.forEach((point, i) => expect(point.labelDy).toBeCloseTo(expectedDy[i]!, 2));
    expect(new Set(pile.map((p) => p.labelDy)).size).toBe(4);
    expect(SWING_LABEL_SPREAD_STEP_PX).toBeGreaterThanOrEqual(18);
    // LOWA sits alone on the bottom rail (pct 0, interior x): centred chip
    // rises above its point by chip-half + distance (placement base), no slot.
    expect(points.find((p) => p.sym === "LOWA")!.labelDy).toBeCloseTo(
      -(SWING_LABEL_CHIP_HEIGHT_PX / 2 + SWING_LABEL_DISTANCE),
      3,
    );
    const option = buildSwingOption(rows) as any;
    expect(option.series[0].labelLayout).toBeUndefined();
    expect(option.series[0].label).toEqual({ show: false });
  });

  test("jitter constants stay inside the brief bounds", () => {
    expect(SWING_JITTER_PCT_WINDOW).toBe(2);
    expect(SWING_JITTER_X_MAX).toBeLessThanOrEqual(0.8);
    expect(SWING_JITTER_Y_MAX).toBeLessThanOrEqual(1);
  });
});

describe("SwingScatterView — RSI×ADX-style logo overlay", () => {
  // AAA labelled+logo, BBB labelled+invalid slug, CCC unlabelled+logo, DDD labelled+no logoid.
  // All rows default to equal caps, so cap rank falls back to symbol order.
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

  test("overlay series carries logos for top-cap points with a logoid; series 1 stays circles with labels", () => {
    const option = buildSwingOption(logoFixture()) as any;
    const [circles, logos] = option.series as any[];
    expect(circles.id).toBe("swing-scatter-points");
    expect(logos.id).toBe("swing-scatter-logos");
    expect(Number(logos.z ?? 0)).toBeGreaterThan(Number(circles.z ?? 0));
    // Equal caps → symbol rank: AAA(1), CCC(3) have logos; BBB/DDD do not.
    expect(logos.data.map((p: any) => p.sym)).toEqual(["AAA", "CCC"]);
    const logoA = logos.data.find((p: any) => p.sym === "AAA");
    expect(logoA.symbol.startsWith("image://")).toBe(true);
    expect(logoA.symbol).toContain(logoUrl("aaa-logo"));
    expect(logoA.symbol).toContain("/api/logos/aaa-logo.svg");
    expect(logoA.symbolSize).toBe(SWING_LOGO_SIZE_LARGE);
    // #686's per-datum logo size survives as the top overlay tier alias.
    expect(SWING_LOGO_SIZE).toBe(SWING_LOGO_SIZE_LARGE);
    expect(SWING_LOGO_SIZE).toBe(18);
    // Overlay datum is the circle datum (true fields + colour) with image symbol.
    expect(logoA.value).toEqual([10, 100]);
    expect(logoA.extension).toBeCloseTo(10);
    expect(logoA.percentile).toBe(100);
    expect(logoA.itemStyle.color).toBe(VIZ_UP);
    // Overlay datum shares the circle datum fields; both series keep canvas
    // labels off, so the DOM overlay is the only label surface.
    expect(logoA.labelText).toBe("AAA");
    expect(logos.label).toEqual({ show: false });
    // Series 1: AAA is still a circle (colour under the logo) with its label datum.
    const circleA = circles.data.find((p: any) => p.sym === "AAA");
    expect(circleA.symbol).toBe("circle");
    expect(circleA.labelText).toBe("AAA");
    expect(circleA.labelled).toBe(true);
    expect(circles.data.every((p: any) => p.symbol === "circle")).toBe(true);
  });

  test("invalid/missing logoid points get no overlay logo and keep circle + label", () => {
    const option = buildSwingOption(logoFixture()) as any;
    const [circles, logos] = option.series as any[];
    expect(logos.data.map((p: any) => p.sym)).not.toContain("BBB");
    expect(logos.data.map((p: any) => p.sym)).not.toContain("DDD");
    const bySym = Object.fromEntries(circles.data.map((p: any) => [p.sym, p]));
    expect(bySym.BBB.symbol).toBe("circle");
    expect(bySym.BBB.logoid).toBeNull();
    expect(bySym.BBB.labelText).toBe("BBB");
    expect(bySym.DDD.symbol).toBe("circle");
    expect(bySym.DDD.logoid).toBeNull();
    expect(bySym.DDD.labelText).toBe("DDD");
  });

  test("unlabelled point with a logoid still gets an overlay logo (broad, like RSI×ADX)", () => {
    const { points } = buildSwingPoints(logoFixture());
    const ccc = points.find((p) => p.sym === "CCC")!;
    expect(ccc.labelled).toBe(false);
    expect(ccc.symbol).toBe("circle");
    expect(ccc.labelText).toBeNull();
    expect(ccc.logoid).toBe("ccc-logo");
    const option = buildSwingOption(logoFixture()) as any;
    const logoC = option.series[1].data.find((p: any) => p.sym === "CCC");
    expect(logoC.symbol.startsWith("image://")).toBe(true);
    expect(logoC.symbol).toContain(logoUrl("ccc-logo"));
    expect(logoC.symbol).toContain("/api/logos/ccc-logo.svg");
  });

  test("overlay is capped at the 300 largest caps with RSI×ADX size tiers; circles plot everyone", () => {
    expect(SWING_LOGO_LIMIT).toBe(300);
    expect(SWING_LOGO_LARGE_LIMIT).toBe(40);
    expect(SWING_LOGO_MID_LIMIT).toBe(150);
    const rows = Array.from({ length: 305 }, (_, i) =>
      row(`T${String(i + 1).padStart(3, "0")}`, {
        marketCapCr: 5000 - i,
        logoid: `logo-${i + 1}`,
      }),
    );
    const option = buildSwingOption(rows) as any;
    const [circles, logos] = option.series as any[];
    expect(circles.data).toHaveLength(305);
    expect(circles.data.every((p: any) => p.symbol === "circle")).toBe(true);
    expect(logos.data).toHaveLength(300);
    expect(logos.data[0].sym).toBe("T001");
    expect(logos.data[SWING_LOGO_LARGE_LIMIT - 1].symbolSize).toBe(SWING_LOGO_SIZE_LARGE);
    expect(logos.data[SWING_LOGO_LARGE_LIMIT].symbolSize).toBe(SWING_LOGO_SIZE_SMALL);
    expect(logos.data[SWING_LOGO_MID_LIMIT - 1].symbolSize).toBe(SWING_LOGO_SIZE_SMALL);
    expect(logos.data[SWING_LOGO_MID_LIMIT].symbolSize).toBe(SWING_LOGO_SIZE_MIN);
    expect(logos.data[logos.data.length - 1].sym).toBe("T300");
    expect(logos.data.map((p: any) => p.sym)).not.toContain("T301");
    // Narrow keeps every logo, shrinks only the tiers.
    const narrowLogos = (buildSwingOption(rows, true) as any).series[1].data;
    expect(narrowLogos).toHaveLength(300);
    expect(narrowLogos[SWING_LOGO_LARGE_LIMIT - 1].symbolSize).toBe(SWING_LOGO_SIZE_LARGE_NARROW);
    expect(narrowLogos[SWING_LOGO_LARGE_LIMIT].symbolSize).toBe(SWING_LOGO_SIZE_SMALL_NARROW);
    expect(narrowLogos[SWING_LOGO_MID_LIMIT].symbolSize).toBe(SWING_LOGO_SIZE_MIN_NARROW);
  });

  test("circles sit at reduced opacity under the overlay; emphasis scales both series", () => {
    const option = buildSwingOption(logoFixture()) as any;
    const [circles, logos] = option.series as any[];
    expect(circles.itemStyle.opacity).toBe(SWING_CIRCLE_OPACITY);
    expect(SWING_CIRCLE_OPACITY).toBe(0.85);
    expect(Number(circles.emphasis.scale)).toBeGreaterThan(1);
    expect(Number(logos.emphasis.scale)).toBeGreaterThan(1);
    expect(circles.symbolSize).toBeUndefined();
  });

  test("tooltip is identical from circle and overlay datums (true fields)", () => {
    const option = buildSwingOption(logoFixture()) as any;
    const circleA = option.series[0].data.find((p: any) => p.sym === "AAA");
    const logoA = option.series[1].data.find((p: any) => p.sym === "AAA");
    for (const datum of [circleA, logoA]) {
      const html = option.tooltip.formatter({ data: datum });
      expect(html).toContain("Ext +10.00%");
      expect(html).toContain("1M +20.00%");
      expect(html).toContain("(pct 100.0)");
      expect(html).not.toContain("<img");
    }
  });

  test("clicking an overlay logo datum forwards the raw symbol", async () => {
    const onSymbolClick = await renderSwing(logoFixture());
    const logoDatum = captured.option.series[1].data.find((p: any) => p.sym === "AAA");
    expect(logoDatum.symbol.startsWith("image://")).toBe(true);
    captured.clickHandler?.({ data: logoDatum });
    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith("AAA");
    // Stable ids let poll merges diff both series.
    expect(captured.option.series[0].id).toBe("swing-scatter-points");
    expect(captured.option.series[1].id).toBe("swing-scatter-logos");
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
    // Grid edge pad (≥ largest tile half) + clip:false on both scatter
    // series: ECharts clips symbols to the grid rect by default, which cut
    // wall tiles centred on the ±15 edges in half.
    expect(SWING_GRID_EDGE_PAD_PX).toBeGreaterThanOrEqual(SWING_POINT_MAX_SIZE / 2);
    expect(option.grid.left).toBe(SWING_GRID_LEFT_PX);
    expect(option.grid.right).toBe(SWING_GRID_RIGHT_PX);
    expect(option.series[0].clip).toBe(false);
    expect(option.series[1].clip).toBe(false);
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
    expect(point.labelText).toBe("RELIANCE");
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

describe("SwingScatterView — label slot enforcement in piles (round-4 verifier fix)", () => {
  // Reference plot height used to convert display percentiles to label-centre px.
  const REF_H_PX = swingLabelRefGeometry(false).plotHeightPx;
  const labelCentreY = (p: any) => (100 - p.value[1]) * (REF_H_PX / 100) + (p.labelDy ?? 0);
  const minPairwiseGap = (pts: any[]) => {
    const ys = pts.map(labelCentreY);
    let min = Number.POSITIVE_INFINITY;
    for (let i = 0; i < ys.length; i += 1) {
      for (let j = i + 1; j < ys.length; j += 1) min = Math.min(min, Math.abs(ys[i]! - ys[j]!));
    }
    return min;
  };

  test("top-right wall pile at one percentile: label centres pairwise ≥20px apart, order preserved, centroid anchored", () => {
    const rows = [
      row("ORCHASPX", { close: 150, sma20: 100, perf1m: 30 }),
      row("PHANTOMFX", { close: 160, sma20: 100, perf1m: 30 }),
      row("SGLRES", { close: 170, sma20: 100, perf1m: 30 }),
      ...[-30, -20, -10, 0, 10, 20].map((perf, i) =>
        row(`FILL${i}`, { close: 100, sma20: 100, perf1m: perf }),
      ),
    ];
    const { points } = buildSwingPoints(rows);
    const pile = points.filter((p) => ["ORCHASPX", "PHANTOMFX", "SGLRES"].includes(p.sym));
    expect(pile).toHaveLength(3);
    for (const point of pile) expect(point.labelled).toBe(true);
    expect(minPairwiseGap(pile)).toBeGreaterThanOrEqual(SWING_LABEL_MIN_GAP_PX - 0.01);
    // No crossings: sorting by point centre must match sorting by label centre.
    const byPointCentre = [...pile]
      .sort((a, b) => (100 - a.value[1]) - (100 - b.value[1]))
      .map((p) => p.sym);
    const byLabelCentre = [...pile].sort((a, b) => labelCentreY(a) - labelCentreY(b)).map((p) => p.sym);
    expect(byLabelCentre).toEqual(byPointCentre);
    // Centroid anchored: mean label centre ≈ mean point centre (no clamp needed here).
    const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
    expect(mean(pile.map(labelCentreY))).toBeCloseTo(
      mean(pile.map((p) => (100 - p.value[1]) * (REF_H_PX / 100))),
      1,
    );
    // True values untouched by slotting.
    for (const point of pile) {
      expect(point.percentile).toBeCloseTo(87.5);
      expect(point.extension).toBeGreaterThan(15);
    }
  });

  test("bottom-left rail pile (x −15/−14/−13, one percentile, NOT all on the ±15 wall): labels separated, none hidden", () => {
    const rows = [
      row("FWSTC", { close: 85, sma20: 100, perf1m: -30 }),
      row("KAPSTON", { close: 86, sma20: 100, perf1m: -30 }),
      row("PSRAJ", { close: 87, sma20: 100, perf1m: -30 }),
      ...[-10, 0, 10, 20, 30].map((perf, i) =>
        row(`FILL${i}`, { close: 100, sma20: 100, perf1m: perf }),
      ),
    ];
    const { points } = buildSwingPoints(rows);
    const pile = points.filter((p) => ["FWSTC", "KAPSTON", "PSRAJ"].includes(p.sym));
    expect(pile).toHaveLength(3);
    for (const point of pile) expect(point.labelled).toBe(true);
    expect(minPairwiseGap(pile)).toBeGreaterThanOrEqual(SWING_LABEL_MIN_GAP_PX - 0.01);
    const option = buildSwingOption(rows) as any;
    expect(option.series[0].labelLayout).toBeUndefined();
    // Projection at the wide reference geometry: chip centre = display pixel
    // + builder centre offsets, separation preserved, all inside the host.
    const ref = swingLabelRefGeometry(false);
    const chips = projectSwingLabels(
      option.series[0].data,
      { width: ref.plotWidthPx, height: ref.plotHeightPx },
      ([x, y]) => [
      ((x + SWING_EXTENSION_LIMIT) / (2 * SWING_EXTENSION_LIMIT)) * ref.plotWidthPx,
      ((100 - y) / 100) * ref.plotHeightPx,
    ]).filter((c) => pile.some((p) => p.sym === c.symbol));
    expect(chips).toHaveLength(3);
    for (const point of pile) {
      const chip = chips.find((c) => c.symbol === point.sym)!;
      const centreX =
        ((point.displayX + SWING_EXTENSION_LIMIT) / (2 * SWING_EXTENSION_LIMIT)) * ref.plotWidthPx;
      expect(Number.isFinite(chip.x)).toBe(true);
      expect(Number.isFinite(chip.y)).toBe(true);
      expect(chip.x).toBeCloseTo(centreX + point.labelDx, 3);
      // Round-5 resolver may widen a 20px slot vertically to the expanded
      // separation; x and slot order are preserved (asserted below), so
      // chip.y is no longer the raw builder centre + offset exactly.
      expect(chip.x - chip.width / 2).toBeGreaterThanOrEqual(SWING_LABEL_OVERLAY_MARGIN_PX - 0.01);
      expect(chip.y - chip.height / 2).toBeGreaterThanOrEqual(SWING_LABEL_OVERLAY_MARGIN_PX - 0.01);
    }
    const expectedYOf = (p: any) => (100 - p.displayY) * (ref.plotHeightPx / 100) + p.labelDy;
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
    const ys = chips.map((c) => c.y).sort((a, b) => a - b);
    expect(Math.min(ys[1]! - ys[0]!, ys[2]! - ys[1]!)).toBeGreaterThanOrEqual(
      SWING_LABEL_MIN_GAP_PX - 0.01,
    );
  });

  test("narrow canvas (342px stub): quadrant captions are hidden entirely so corner labels stay uncovered", async () => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get: () => 342,
    });
    try {
      await renderSwing(fixture());
      for (const testId of [
        "swing-scatter-quadrant-top-right",
        "swing-scatter-quadrant-top-left",
        "swing-scatter-quadrant-bottom-right",
        "swing-scatter-quadrant-bottom-left",
        "swing-scatter-quadrants",
      ]) {
        expect(screen.queryByTestId(testId)).not.toBeInTheDocument();
      }
      // Axes + legend remain at narrow: axis names and the footer mapping
      // carry the quadrant reading without the DOM gloss chips.
      expect(screen.getByTestId("swing-scatter-canvas")).toBeInTheDocument();
      expect(screen.getByTestId("swing-scatter-legend")).toHaveTextContent("above SMA50");
      const option = captured.option as any;
      expect(option.xAxis.name).toContain("Extension vs SMA20");
      expect(option.yAxis.name).toContain("percentile");
    } finally {
      delete (HTMLElement.prototype as any).clientWidth;
    }
  });

  test("caption layout helper: wide keeps mid-edge placements and texts, narrow hides every caption", () => {
    const wide = swingQuadrantCaptionLayout(false);
    expect(swingQuadrantCaptionLayout(true)).toBeNull();
    for (const key of Object.keys(SWING_QUADRANT_CAPTIONS) as Array<keyof typeof SWING_QUADRANT_CAPTIONS>) {
      expect(wide![key].text).toBe(SWING_QUADRANT_CAPTIONS[key]);
      expect(wide![key].className).toBe(SWING_QUADRANT_PLACEMENTS[key]);
    }
    expect(SWING_LABEL_MIN_GAP_PX).toBeGreaterThanOrEqual(SWING_LABEL_CHIP_HEIGHT_PX + 2);
  });

  test("right-edge clamp: narrow centre-labelled long symbol shifts left inside the plot; wall labels carry the inward base", () => {
    const rows = [
      row("PHANTOMFX", { close: 111, sma20: 100, perf1m: 30 }),
      row("FILL", { close: 100, sma20: 100, perf1m: -30 }),
    ];
    const narrowRef = swingLabelRefGeometry(true);
    const option = buildSwingOption(rows, true) as any;
    const datum = option.series[0].data.find((p: any) => p.sym === "PHANTOMFX");
    // Top-rail interior point: placement base drops the centred chip below it.
    expect(datum.labelDy).toBeCloseTo(SWING_LABEL_CHIP_HEIGHT_PX / 2 + SWING_LABEL_DISTANCE, 3);
    expect(datum.labelDx).toBeLessThan(0);
    const chipW = swingLabelWidthPx("PHANTOMFX");
    const centreX = ((datum.value[0] + 15) / 30) * narrowRef.plotWidthPx;
    expect(centreX + datum.labelDx + chipW / 2).toBeLessThanOrEqual(narrowRef.plotWidthPx - 2 + 0.01);
    // Via the DOM projection at the narrow reference geometry (= host here):
    // chip centre = display pixel + datum offsets, right edge inside the host.
    const chips = projectSwingLabels(
      option.series[0].data,
      { width: narrowRef.plotWidthPx, height: narrowRef.plotHeightPx },
      ([x, y]) => [((x + 15) / 30) * narrowRef.plotWidthPx, ((100 - y) / 100) * narrowRef.plotHeightPx],
    );
    const chip = chips.find((c) => c.symbol === "PHANTOMFX")!;
    expect(chip.x).toBeCloseTo(centreX + datum.labelDx, 3);
    expect(chip.x + chip.width / 2).toBeLessThanOrEqual(narrowRef.plotWidthPx - SWING_LABEL_OVERLAY_MARGIN_PX + 0.01);
    expect(Number.isFinite(chip.y)).toBe(true);
    expect(chip.y).toBeCloseTo(datum.labelDy, 3);

    // Wide right-wall label grows left from the wall: centre offset is the
    // inward base (half chip + distance), already inside, no extra clamp dx.
    const wallRows = [
      row("PHANTOMFX", { close: 170, sma20: 100, perf1m: 30 }),
      row("FILL", { close: 100, sma20: 100, perf1m: -30 }),
    ];
    const wallDatum = buildSwingPoints(wallRows).points.find((p) => p.sym === "PHANTOMFX")!;
    expect(wallDatum.labelDx).toBeCloseTo(-(chipW / 2 + SWING_LABEL_DISTANCE), 3);
    const wideRef = swingLabelRefGeometry(false);
    const wallCentreX = ((wallDatum.value[0] + 15) / 30) * wideRef.plotWidthPx;
    // Chip grows left from the wall: its right edge is the point minus distance.
    expect(wallCentreX + wallDatum.labelDx + chipW / 2).toBeCloseTo(wallCentreX - SWING_LABEL_DISTANCE, 3);
    expect(wallCentreX + wallDatum.labelDx - chipW / 2).toBeGreaterThanOrEqual(0);
  });

  test("projectSwingLabels: wall-pile separation preserved, edges/narrow host clamped, display coords + failures honoured", () => {
    // Coincident wall pile: builder slots ≥20px survive projection 1:1 at
    // the reference geometry the slots were computed in.
    const rows = [
      row("ORCHASPX", { close: 150, sma20: 100, perf1m: 30 }),
      row("PHANTOMFX", { close: 160, sma20: 100, perf1m: 30 }),
      row("SGLRES", { close: 170, sma20: 100, perf1m: 30 }),
      ...[-30, -20, -10, 0, 10, 20].map((perf, i) =>
        row(`FILL${i}`, { close: 100, sma20: 100, perf1m: perf }),
      ),
    ];
    const ref = swingLabelRefGeometry(false);
    const refPixel = ([x, y]: [number, number]): [number, number] => [
      ((x + SWING_EXTENSION_LIMIT) / (2 * SWING_EXTENSION_LIMIT)) * ref.plotWidthPx,
      ((100 - y) / 100) * ref.plotHeightPx,
    ];
    const chips = projectSwingLabels(buildSwingPoints(rows).points, { width: ref.plotWidthPx, height: ref.plotHeightPx }, refPixel);
    const pileChips = chips.filter((c) => ["ORCHASPX", "PHANTOMFX", "SGLRES"].includes(c.symbol));
    expect(pileChips).toHaveLength(3);
    const ys = pileChips.map((c) => c.y).sort((a, b) => a - b);
    expect(Math.min(ys[1]! - ys[0]!, ys[2]! - ys[1]!)).toBeGreaterThanOrEqual(SWING_LABEL_MIN_GAP_PX - 0.01);
    for (const chip of chips) {
      expect(chip.x - chip.width / 2).toBeGreaterThanOrEqual(SWING_LABEL_OVERLAY_MARGIN_PX - 0.01);
      expect(chip.x + chip.width / 2).toBeLessThanOrEqual(ref.plotWidthPx - SWING_LABEL_OVERLAY_MARGIN_PX + 0.01);
      expect(chip.y - chip.height / 2).toBeGreaterThanOrEqual(SWING_LABEL_OVERLAY_MARGIN_PX - 0.01);
      expect(chip.y + chip.height / 2).toBeLessThanOrEqual(ref.plotHeightPx - SWING_LABEL_OVERLAY_MARGIN_PX + 0.01);
      expect(chip.colour).toBe(SWING_MARK_LABEL_COLOR);
      expect(chip.height).toBe(SWING_LABEL_OVERLAY_CHIP_HEIGHT_PX);
    }

    // Narrow host (342px): a right-edge chip clamps inside the host bounds.
    const narrowPixel = ([x, y]: [number, number]): [number, number] => [
      ((x + 15) / 30) * 342,
      ((100 - y) / 100) * 300,
    ];
    const fakeRight = {
      sym: "PHANTOMFX",
      labelled: true,
      value: [0, 50] as [number, number],
      displayX: 15,
      displayY: 100,
      labelDx: 0,
      labelDy: 0,
      labelText: "PHANTOMFX",
      labelColor: SWING_MARK_LABEL_COLOR,
    };
    const edge = projectSwingLabels([fakeRight], { width: 342, height: 300 }, narrowPixel);
    expect(edge).toHaveLength(1);
    expect(edge[0]!.x + edge[0]!.width / 2).toBeLessThanOrEqual(342 - SWING_LABEL_OVERLAY_MARGIN_PX + 0.01);
    expect(edge[0]!.y - edge[0]!.height / 2).toBeGreaterThanOrEqual(SWING_LABEL_OVERLAY_MARGIN_PX - 0.01);
    // Display coords win over the true `value` pair ([0,50] would centre).
    expect(edge[0]!.x).toBeLessThan(342);

    // Unlabelled and non-finite-pixel datums are skipped; a throwing
    // converter skips only its own datum.
    const mixed = projectSwingLabels(
      [
        { ...fakeRight, sym: "SKIPME", labelled: false },
        { ...fakeRight, sym: "BADPX", displayX: 15, displayY: 50 },
        { ...fakeRight, sym: "KEEPME", displayX: 0, displayY: 50 },
      ],
      { width: 342, height: 300 },
      (value) => (value[0] === 15 ? [Number.NaN, 0] : narrowPixel(value)),
    );
    expect(mixed.map((c) => c.symbol)).toEqual(["KEEPME"]);
    expect(
      projectSwingLabels([fakeRight], { width: 342, height: 300 }, () => {
        throw new Error("converter boom");
      }),
    ).toEqual([]);
    expect(projectSwingLabels([fakeRight], { width: 0, height: 300 }, narrowPixel)).toEqual([]);
  });

  test("DOM overlay: chips render from the fake instance, recompute on finished and on resize", async () => {
    stubHostSize(800, 600);
    const OriginalResizeObserver = (globalThis as any).ResizeObserver;
    (globalThis as any).ResizeObserver = class {
      constructor(callback: (entries: any[]) => void) {
        captured.resizeCallback = callback;
      }
      observe() {}
      disconnect() {}
    };
    try {
      await renderSwing(fixture());
      await vi.waitFor(() => expect(screen.getAllByTestId("swing-scatter-label")).toHaveLength(2));
      const labels = screen.getByTestId("swing-scatter-labels");
      expect(labels).toHaveAttribute("aria-hidden", "true");
      expect(labels.className).toContain("pointer-events-none");
      const bySymbol = Object.fromEntries(
        screen.getAllByTestId("swing-scatter-label").map((el) => [el.getAttribute("data-symbol"), el]),
      );
      expect(Object.keys(bySymbol).sort()).toEqual(["AAA", "BBB"]);
      expect(bySymbol.AAA).toHaveTextContent("AAA");
      expect(bySymbol.AAA!.style.transform).toBe("translate(-50%,-50%)");
      // AAA display (10,100): pixel (666.7, 0) + dy 14 → inside, unclamped.
      expect(parseFloat(bySymbol.AAA!.style.left)).toBeCloseTo((25 / 30) * 800, 1);
      expect(parseFloat(bySymbol.AAA!.style.top)).toBeCloseTo(14, 1);
      // BBB display (-10,0): pixel (133.3, 600) + dy -14.
      expect(parseFloat(bySymbol.BBB!.style.left)).toBeCloseTo((5 / 30) * 800, 1);
      expect(parseFloat(bySymbol.BBB!.style.top)).toBeCloseTo(586, 1);
      expect(captured.finishedHandler).toBeTypeOf("function");

      // 'finished' after a (simulated) zoom: the converter now maps into a
      // smaller window; firing finished must re-project every chip.
      captured.toPixel = (value: [number, number]): [number, number] => [
        100 + ((value[0] + 15) / 30) * 400,
        50 + ((100 - value[1]) / 100) * 300,
      ];
      captured.finishedHandler?.();
      // Re-query inside waitFor: <For> replaces chip nodes for new objects.
      const chipBySymbol = (symbol: string) =>
        screen
          .getAllByTestId("swing-scatter-label")
          .find((el) => el.getAttribute("data-symbol") === symbol)!;
      await vi.waitFor(() =>
        expect(parseFloat(chipBySymbol("AAA").style.left)).toBeCloseTo(100 + (25 / 30) * 400, 1),
      );
      expect(parseFloat(chipBySymbol("AAA").style.top)).toBeCloseTo(50 + 14, 1);

      // Resize to a 342px host: chips clamp inside the narrow host.
      expect(captured.resizeCallback).toBeTypeOf("function");
      captured.resizeCallback?.([{ contentRect: { width: 342, height: 300 } }]);
      await vi.waitFor(() => {
        for (const el of screen.getAllByTestId("swing-scatter-label")) {
          const text = el.getAttribute("data-symbol") ?? "";
          const left = parseFloat(el.style.left);
          expect(left + swingLabelWidthPx(text) / 2).toBeLessThanOrEqual(342 - SWING_LABEL_OVERLAY_MARGIN_PX + 0.01);
          expect(left - swingLabelWidthPx(text) / 2).toBeGreaterThanOrEqual(SWING_LABEL_OVERLAY_MARGIN_PX - 0.01);
        }
      });
    } finally {
      (globalThis as any).ResizeObserver = OriginalResizeObserver;
      unstubHostSize();
    }
  });
});

describe("resolveSwingLabelOverlaps — verifier fixtures (round-5 cross-lane overlaps)", () => {
  type FixtureChip = {
    symbol: string;
    text: string;
    x: number;
    y: number;
    colour: string;
    width: number;
    height: number;
  };
  // Centre-based chip from a verifier rect (top-left + size), host-relative.
  const chipFromRect = (
    symbol: string,
    left: number,
    top: number,
    width: number,
    height: number,
  ): FixtureChip => ({
    symbol,
    text: symbol,
    x: left + width / 2,
    y: top + height / 2,
    colour: SWING_MARK_LABEL_COLOR,
    width,
    height,
  });
  const overlapArea = (a: FixtureChip, b: FixtureChip, expand = 0): number => {
    const overlapW = (a.width + b.width) / 2 + 2 * expand - Math.abs(a.x - b.x);
    const overlapH = (a.height + b.height) / 2 + 2 * expand - Math.abs(a.y - b.y);
    return Math.max(0, overlapW) * Math.max(0, overlapH);
  };
  const expectNoExpandedOverlaps = (chips: FixtureChip[]) => {
    for (let i = 0; i < chips.length; i += 1) {
      for (let j = i + 1; j < chips.length; j += 1) {
        expect(overlapArea(chips[i]!, chips[j]!, 2), `${chips[i]!.symbol}/${chips[j]!.symbol}`).toBe(0);
      }
    }
  };
  const expectInsideHost = (chips: FixtureChip[], host: { width: number; height: number }) => {
    for (const chip of chips) {
      expect(chip.x - chip.width / 2).toBeGreaterThanOrEqual(SWING_LABEL_OVERLAY_MARGIN_PX - 0.01);
      expect(chip.x + chip.width / 2).toBeLessThanOrEqual(host.width - SWING_LABEL_OVERLAY_MARGIN_PX + 0.01);
      expect(chip.y - chip.height / 2).toBeGreaterThanOrEqual(SWING_LABEL_OVERLAY_MARGIN_PX - 0.01);
      expect(chip.y + chip.height / 2).toBeLessThanOrEqual(host.height - SWING_LABEL_OVERLAY_MARGIN_PX + 0.01);
    }
  };

  test("wide fixture: PHANTOMFX (corner selectee, before GOLDSTAR refill) anchored, GOLDSTAR moves clear", () => {
    // Host canvas 1376x754 at page (200,156); rects below are host-relative
    // (verifier rects minus the host origin). PHANTOMFX is one of the capped
    // top-right corner trio and GOLDSTAR a later refill selectee in
    // buildSwingPoints' candidates order, so PHANTOMFX is placed first.
    const host = { width: 1376, height: 754 };
    const phantom = chipFromRect("PHANTOMFX", 1444.7 - 200, 220.6 - 156, 84, 22);
    const goldstar = chipFromRect("GOLDSTAR", 1422.8 - 200, 220 - 156, 69, 22);
    // Verifier overlap before resolve: 47.1 x 21.4px.
    expect(overlapArea(phantom, goldstar)).toBeCloseTo(47.1 * 21.4, 0);
    const resolved = resolveSwingLabelOverlaps([phantom, goldstar], host);
    expect(resolved.map((c) => c.symbol)).toEqual(["PHANTOMFX", "GOLDSTAR"]);
    const [resolvedPhantom, resolvedGoldstar] = resolved as FixtureChip[];
    expect(resolvedPhantom!.x).toBeCloseTo(phantom.x, 3);
    expect(resolvedPhantom!.y).toBeCloseTo(phantom.y, 3);
    expect(Math.abs(resolvedGoldstar!.y - goldstar.y)).toBeGreaterThan(10);
    expect(resolvedGoldstar!.x).toBeCloseTo(goldstar.x, 3);
    expectNoExpandedOverlaps(resolved);
    expectInsideHost(resolved, host);
    // Input chips are not mutated.
    expect(phantom.y).toBeCloseTo(75.6, 3);
    expect(goldstar.y).toBeCloseTo(75, 3);
  });

  test("narrow fixture: KAPSTON/ASCOM/PSRAJ/LASA/FWSTC pile resolves to zero expanded overlaps inside 342x307", () => {
    // Host canvas 342x307 at page (24,390); rects are host-relative.
    const host = { width: 342, height: 307 };
    const chips = [
      chipFromRect("KAPSTON", 114.9 - 24, 574.8 - 390, 64, 22),
      chipFromRect("ASCOM", 112.9 - 24, 568.7 - 390, 52, 22),
      chipFromRect("PSRAJ", 117.8 - 24, 594.8 - 390, 48, 22),
      chipFromRect("LASA", 121.2 - 24, 601.3 - 390, 39, 22),
      chipFromRect("FWSTC", 119.7 - 24, 614.8 - 390, 50, 22),
    ];
    // Verifier overlap before resolve: KAPSTON/ASCOM 50 x 15.9px.
    expect(overlapArea(chips[0]!, chips[1]!)).toBeCloseTo(50 * 15.9, 0);
    const resolved = resolveSwingLabelOverlaps(chips, host) as FixtureChip[];
    expect(resolved.map((c) => c.symbol)).toEqual(chips.map((c) => c.symbol));
    // First chip anchored; the rest resolve vertically (x centres preserved).
    expect(resolved[0]!.x).toBeCloseTo(chips[0]!.x, 3);
    expect(resolved[0]!.y).toBeCloseTo(chips[0]!.y, 3);
    for (let i = 0; i < chips.length; i += 1) {
      expect(resolved[i]!.x).toBeCloseTo(chips[i]!.x, 3);
    }
    expectNoExpandedOverlaps(resolved);
    expectInsideHost(resolved, host);
  });

  test("regression: 20px-centre pile with 22px chips keeps >=20px centre separation and non-negative gaps", () => {
    const host = { width: 342, height: 307 };
    const chips = [100, 120, 140].map((y, i) =>
      chipFromRect(`PILE${i}`, 100 - 25, y - 11, 50, 22),
    );
    const resolved = resolveSwingLabelOverlaps(chips, host) as FixtureChip[];
    expect(resolved[0]!.y).toBeCloseTo(100, 3);
    const ys = resolved.map((c) => c.y).sort((a, b) => a - b);
    expect(ys[1]! - ys[0]!).toBeGreaterThanOrEqual(SWING_LABEL_MIN_GAP_PX - 0.01);
    expect(ys[2]! - ys[1]!).toBeGreaterThanOrEqual(SWING_LABEL_MIN_GAP_PX - 0.01);
    for (let i = 0; i < resolved.length; i += 1) {
      for (let j = i + 1; j < resolved.length; j += 1) {
        const verticalGap =
          Math.abs(resolved[i]!.y - resolved[j]!.y) - (resolved[i]!.height + resolved[j]!.height) / 2;
        // Same-x pile: the vertical gap is the rect gap, now non-negative.
        expect(verticalGap).toBeGreaterThanOrEqual(0);
      }
    }
    expectNoExpandedOverlaps(resolved);
    expectInsideHost(resolved, host);
  });

  test("non-overlapping chips are returned unchanged (copies, order preserved) and empty input is empty", () => {
    const host = { width: 342, height: 307 };
    const chips = [chipFromRect("AAA", 40, 40, 50, 22), chipFromRect("BBB", 200, 200, 50, 22)];
    const resolved = resolveSwingLabelOverlaps(chips, host) as FixtureChip[];
    expect(resolved.map((c) => [c.x, c.y])).toEqual(chips.map((c) => [c.x, c.y]));
    expect(resolved[0]).not.toBe(chips[0]);
    expect(resolveSwingLabelOverlaps([], host)).toEqual([]);
  });

  test("projectSwingLabels integration: cross-lane pair from datums is resolved in the live host", () => {
    const host = { width: 1376, height: 754 };
    const datum = (sym: string, displayX: number, displayY: number) => ({
      sym,
      labelled: true,
      value: [0, 50] as [number, number],
      displayX,
      displayY,
      labelDx: 0,
      labelDy: 0,
      labelText: sym,
      labelColor: SWING_MARK_LABEL_COLOR,
    });
    const chips = projectSwingLabels(
      [datum("PHANTOMFX", 1286.7, 75.6), datum("GOLDSTAR", 1257.3, 75)],
      host,
      ([x, y]) => [x, y],
    ) as FixtureChip[];
    expect(chips.map((c) => c.symbol)).toEqual(["PHANTOMFX", "GOLDSTAR"]);
    expect(chips[0]!.x).toBeCloseTo(1286.7, 3);
    expect(chips[0]!.y).toBeCloseTo(75.6, 3);
    expect(Math.abs(chips[1]!.y - 75)).toBeGreaterThan(10);
    expectNoExpandedOverlaps(chips);
    expectInsideHost(chips, host);
  });
});

describe("SwingScatterView — poll transform reuse", () => {
  test("an identical poll does not rebuild the point transform", async () => {
    const { createSignal } = await import("solid-js");
    const source = [
      row("AAA", { name: "" }),
      row("BBB", { name: "", perf1m: -4, sma20: 110 }),
      row("CCC", { name: "", close: 80, sma20: 70, perf1m: 22 }),
    ];
    const [rows, setRows] = createSignal<MarketRow[]>(source);
    render(() => (
      <UIProvider>
        <SwingScatterView rows={rows()} />
      </UIProvider>
    ));
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 0));
    const firstOption = captured.option;
    symbolCalls.count = 0;

    // Fresh array + fresh objects with identical values: the live poll shape.
    setRows(rows().map((item) => ({ ...item })));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(symbolCalls.count).toBe(0);
    expect(captured.option).toBe(firstOption);
  });
});
