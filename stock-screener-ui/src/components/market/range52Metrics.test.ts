import { describe, expect, test } from "vitest";
import { VIZ_UP } from "@/ui/palette";
import type { MarketRow } from "@/types/marketScreener";
import type { Week52BulkResponse } from "@/api/levels";
import {
  buildRange52QuadrantOption,
  distanceAbsPct,
  distancePct,
  distanceText,
  dotOffsetPct,
  filterDistanceRows,
  filterTouchRows,
  freshnessLabel,
  hasTouchData,
  mergeRange52Rows,
  positionPct,
  range52PointSize,
  RANGE52_FILTERS,
  RANGE52_TOUCH_FILTERS,
  selectRange52Points,
  sortRangeRows,
  toHighPct,
  touchCoverage,
  toLowPct,
  touchLine,
  type Range52Row,
} from "./range52Metrics";

const base = (symbol: string, overrides: Partial<MarketRow> = {}): MarketRow => ({
  symbol,
  name: `${symbol} Full Name`,
  sector: "Technology",
  exchange: "NSE",
  close: 100,
  change: 1,
  relativeVolume: 1,
  marketCapCr: 1000,
  capTier: "mid",
  rsi: 50,
  adx: 20,
  sma20: null,
  sma50: null,
  sma200: null,
  perfW: null,
  perf1m: null,
  high52w: 120,
  low52w: 80,
  pos52w: 50,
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
  volume: 1000,
  avgVolume: 1000,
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

const ranged = (symbol: string, overrides: Partial<MarketRow> = {}, touch: Partial<Range52Row> = {}) => ({
  ...mergeRange52Rows([base(symbol, overrides)])[0]!,
  highDaysAgo: null,
  lowDaysAgo: null,
  highTouches: null,
  lowTouches: null,
  highLastTouch: null,
  lowLastTouch: null,
  ...touch,
});

const bulk = (rows: Week52BulkResponse["rows"], asOf = "2026-12-02"): Week52BulkResponse => ({
  as_of: asOf,
  source_hash: "hash",
  rows,
});

describe("range52 distance, position and formatting", () => {
  test("high/low distance and rail position follow close against the merged range", () => {
    const row = base("AAA", { close: 150, high52w: 200, low52w: 100, pos52w: 50 });
    expect(toHighPct(row)).toBe(-25);
    expect(toLowPct(row)).toBe(50);
    expect(distancePct(row, "high")).toBe(-25);
    expect(distanceAbsPct(row, "high")).toBe(25);
    expect(distancePct(row, "low")).toBe(50);
    expect(dotOffsetPct(row)).toBe(50);
    expect(positionPct(row)).toBe(50);
    expect(distanceText(row, "high")).toBe("25.0% to high");
    expect(distanceText(row, "low")).toBe("50.0% to low");
  });

  test("a close above the high keeps a signed distance and a clamped rail position", () => {
    const row = base("CCC", { close: 124, high52w: 120, low52w: 80, pos52w: 100 });
    expect(distancePct(row, "high")).toBeCloseTo(3.333, 3);
    expect(dotOffsetPct(row)).toBeCloseTo(110, 6);
    expect(positionPct(row)).toBe(100);
  });

  test("missing range data reads n/a and never a zero-width distance", () => {
    const row = base("NUL", { close: null, high52w: null, low52w: null, pos52w: null });
    expect(distancePct(row, "high")).toBeNull();
    expect(distancePct(row, "low")).toBeNull();
    expect(distanceText(row, "high")).toBe("n/a");
    expect(positionPct(row)).toBeNull();
  });
});

describe("range52 bulk merge", () => {
  test("bulk values win by symbol and touch metadata is normalised", () => {
    const rows = mergeRange52Rows(
      [base("AAA", { close: 100, high52w: 120, low52w: 80 })],
      bulk({
        AAA: {
          high: 210,
          low: 90,
          close: 189,
          days_ago: 5.9,
          low_days_ago: 171,
          high_touches: 3,
          low_touches: 1,
          high_last_touch: "2026-11-25T09:15:00",
          low_last_touch: "2026-03-23",
        },
      }),
    );
    expect(rows[0]).toMatchObject({
      high52w: 210,
      low52w: 90,
      close: 189,
      highDaysAgo: 5,
      lowDaysAgo: 171,
      highTouches: 3,
      lowTouches: 1,
      highLastTouch: "2026-11-25",
      lowLastTouch: "2026-03-23",
    });
    expect(distancePct(rows[0]!, "high")).toBe(-10);
    expect(touchLine(rows[0]!)).toBe("H 5d · 2026-11-25 / L 171d · 2026-03-23");
  });

  test("a symbol missing from bulk falls back to MarketRow and n/a touch", () => {
    const rows = mergeRange52Rows(
      [base("NSE:BBB", { close: 98, high52w: 100, low52w: 50 })],
      bulk({}),
    );
    expect(rows[0]).toMatchObject({
      high52w: 100,
      low52w: 50,
      close: 98,
      highDaysAgo: null,
      highLastTouch: null,
    });
    expect(distancePct(rows[0]!, "high")).toBe(-2);
    expect(touchLine(rows[0]!)).toBe("H n/a · n/a / L n/a · n/a");
  });

  test("a prefixed MarketRow symbol still joins the bare bulk key", () => {
    const rows = mergeRange52Rows(
      [base("NSE:RELIANCE")],
      bulk({ RELIANCE: { high: 200, low: 100, close: 150, days_ago: 12 } }),
    );
    expect(rows[0]?.close).toBe(150);
    expect(rows[0]?.highDaysAgo).toBe(12);
  });
});

describe("range52 filters", () => {
  const rows = [
    base("AAA", { close: 150, high52w: 200, low52w: 100 }),
    base("BBB", { close: 98, high52w: 100, low52w: 50 }),
    base("CCC", { close: 124, high52w: 120, low52w: 80 }),
    base("NUL", { close: null, high52w: null, low52w: null }),
  ];

  test("distance presets are inclusive and unknown rows never pass", () => {
    expect(RANGE52_FILTERS.map((item) => item.label)).toEqual([
      "All",
      "≤0.5%",
      "≤1%",
      "≤2%",
      "≤5%",
      "≤10%",
    ]);
    expect(filterDistanceRows(rows, "all", "high").map((row) => row.symbol)).toEqual([
      "AAA",
      "BBB",
      "CCC",
      "NUL",
    ]);
    expect(filterDistanceRows(rows, "2", "high").map((row) => row.symbol)).toEqual(["BBB"]);
    expect(filterDistanceRows(rows, "5", "high").map((row) => row.symbol)).toEqual(["BBB", "CCC"]);
    expect(filterDistanceRows(rows, "10", "high").map((row) => row.symbol)).toEqual(["BBB", "CCC"]);
  });

  test("the selected low side re-measures every row", () => {
    const lowRows = [
      base("LOWA", { close: 100, high52w: 200, low52w: 99 }),
      base("LOWB", { close: 100, high52w: 101, low52w: 50 }),
    ];
    expect(filterDistanceRows(lowRows, "2", "low").map((row) => row.symbol)).toEqual(["LOWA"]);
    expect(filterDistanceRows(lowRows, "2", "high").map((row) => row.symbol)).toEqual(["LOWB"]);
  });

  test("untouched 10d/30d uses the selected side and both-ends needs both known", () => {
    expect(RANGE52_TOUCH_FILTERS.map((item) => item.label)).toEqual([
      "Known",
      "Any",
      "Untouched 10d",
      "Untouched 30d",
      "Both ends >10d",
    ]);
    const touched = [
      ranged("AAA", {}, { highDaysAgo: 5, lowDaysAgo: 171 }),
      ranged("BBB", {}, { highDaysAgo: 20, lowDaysAgo: 12 }),
      ranged("CCC", {}, { highDaysAgo: 400, lowDaysAgo: 50 }),
      ranged("NUL"),
    ];
    expect(filterTouchRows(touched, "any", "high")).toHaveLength(4);
    expect(filterTouchRows(touched, "known", "high").map((row) => row.symbol)).toEqual([
      "AAA",
      "BBB",
      "CCC",
    ]);
    expect(filterTouchRows(touched, "known", "low").map((row) => row.symbol)).toEqual([
      "AAA",
      "BBB",
      "CCC",
    ]);
    expect(hasTouchData(touched[0]!, "high")).toBe(true);
    expect(hasTouchData(touched[3]!, "high")).toBe(false);
    expect(touchCoverage(touched, "high")).toEqual({ known: 3, missing: 1, total: 4 });
    expect(filterTouchRows(touched, "10", "high").map((row) => row.symbol)).toEqual([
      "BBB",
      "CCC",
    ]);
    expect(filterTouchRows(touched, "10", "low").map((row) => row.symbol)).toEqual([
      "AAA",
      "BBB",
      "CCC",
    ]);
    expect(filterTouchRows(touched, "30", "high").map((row) => row.symbol)).toEqual(["CCC"]);
    expect(filterTouchRows(touched, "both10", "high").map((row) => row.symbol)).toEqual([
      "BBB",
      "CCC",
    ]);
  });
});

describe("range52 sorting", () => {
  const rows = [
    base("AAA", { close: 150, high52w: 200, low52w: 100 }),
    base("BBB", { close: 98, high52w: 100, low52w: 50 }),
    base("CCC", { close: 124, high52w: 120, low52w: 80 }),
    base("NUL", { close: null, high52w: null, low52w: null }),
  ];

  test("high sorts nearest to the high first, low re-orders nearest to the low", () => {
    expect(sortRangeRows(rows, "high").map((row) => row.symbol)).toEqual([
      "BBB",
      "CCC",
      "AAA",
      "NUL",
    ]);
    expect(sortRangeRows(rows, "low").map((row) => row.symbol)).toEqual([
      "AAA",
      "CCC",
      "BBB",
      "NUL",
    ]);
  });

  test("known selected-side touch outranks distance; unknown rows always trail", () => {
    const touched = [
      ranged("AAA", { close: 200, high52w: 200, low52w: 100 }, { highDaysAgo: null }),
      ranged("BBB", { close: 150, high52w: 200, low52w: 100 }, { highDaysAgo: 5 }),
      ranged("CCC", { close: 190, high52w: 200, low52w: 100 }, { highDaysAgo: 12 }),
      ranged("DDD", { close: 100, high52w: 200, low52w: 100 }, { highDaysAgo: null }),
    ];
    expect(sortRangeRows(touched, "high").map((row) => row.symbol)).toEqual([
      "CCC",
      "BBB",
      "AAA",
      "DDD",
    ]);
  });
});

describe("range52 freshness and quadrant option", () => {
  test("as_of becomes a short Levels chip and invalid stamps read n/a", () => {
    expect(freshnessLabel("2026-12-02")).toBe("Levels · 02 Dec");
    expect(freshnessLabel("2026-12-02T10:00:00")).toBe("Levels · 02 Dec");
    expect(freshnessLabel(null)).toBe("Levels · n/a");
    expect(freshnessLabel("not-a-date")).toBe("Levels · n/a");
  });

  test("size follows sqrt market cap and missing caps keep the floor", () => {
    expect(range52PointSize(null, 1000)).toBe(7);
    expect(range52PointSize(1000, 1000)).toBe(26);
    expect(range52PointSize(250, 1000)).toBeCloseTo(16.5, 1);
  });

  test("option plots only finite distance+touch rows and marks 5% / 10 bars", () => {
    const rows = [
      ranged(
        "AAA",
        { close: 150, high52w: 200, low52w: 100, marketCapCr: 4000 },
        { highDaysAgo: 5, lowDaysAgo: 20 },
      ),
      ranged(
        "BBB",
        { close: 98, high52w: 100, low52w: 50, marketCapCr: 1000 },
        { highDaysAgo: 40, lowDaysAgo: 2 },
      ),
      ranged(
        "CCC",
        { close: 110, high52w: 120, low52w: 80, marketCapCr: 500 },
        { highDaysAgo: 400, lowDaysAgo: 5 },
      ),
      ranged("NUL", { close: null, high52w: null, low52w: null }),
    ];
    const selection = selectRange52Points(rows, "high");
    expect(selection.points.map((point) => point.sym)).toEqual(["BBB"]);
    expect(selection.plotted).toBe(1);
    expect(selection.missing).toBe(1);
    expect(selection.beyondDistance).toBe(1);
    expect(selection.beyondDays).toBe(1);

    const option = buildRange52QuadrantOption(rows, "high");
    expect(option.series[0]?.data?.[0]).toMatchObject({
      sym: "BBB",
      symbol: "circle",
      value: [2, 40],
      distance: -2,
      days: 40,
    });
    expect(option.series[0]?.data?.[0]?.itemStyle.color).toBe(VIZ_UP);
    expect(option.series[0]?.markLine?.data).toHaveLength(2);
    expect(option.series[0]?.markLine?.data?.[0]).toMatchObject({ xAxis: 5 });
    expect(option.series[0]?.markLine?.data?.[1]).toMatchObject({ yAxis: 10 });
    expect(option.xAxis).toMatchObject({ min: 0, max: 20 });
    expect(option.yAxis).toMatchObject({ min: 0, max: 365 });

    const lowOption = buildRange52QuadrantOption(rows, "low");
    expect(lowOption.series[0]?.data).toHaveLength(0);
    expect(lowOption.xAxis.name).toBe("To low %");
  });
});
