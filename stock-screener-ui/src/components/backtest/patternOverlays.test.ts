import { describe, expect, test } from "vitest";
import { PATTERN_SERIES_COLORS } from "@/config/patterns";
import type {
  PatternBoundaryPoint,
  PatternOverlayGeometry,
  PatternOverlayTrade,
} from "../../types/backtest";
import type { TradingViewChartProps } from "../chart/TradingViewChart";
import {
  buildPatternChartLines,
  candleTimestampSeconds,
  formatPatternLineTooltip,
  istDateKey,
  latestPatternOverlay,
  mapTrendlineToCandleValues,
  overlayTimestampSeconds,
  patternOverlayDateRange,
  patternOverlayForTrade,
} from "./patternOverlays";

function dailyCandles(dates: string[]): Array<{ time: string }> {
  return dates.map((date) => ({ time: `${date}T00:00:00` }));
}

function geometry(over: Partial<PatternOverlayGeometry> = {}): PatternOverlayGeometry {
  return { pattern_id: "pattern", ...over };
}

function overlay(trade_id: number, patterns: PatternOverlayGeometry[]): PatternOverlayTrade {
  return { trade_id, patterns };
}

describe("overlayTimestampSeconds", () => {
  test("rejects nullish, blank, and invalid values", () => {
    expect(overlayTimestampSeconds(null)).toBeNull();
    expect(overlayTimestampSeconds(undefined)).toBeNull();
    expect(overlayTimestampSeconds("")).toBeNull();
    expect(overlayTimestampSeconds("   ")).toBeNull();
    expect(overlayTimestampSeconds("not-a-timestamp")).toBeNull();
    expect(overlayTimestampSeconds("2026-13-40")).toBeNull();
    expect(overlayTimestampSeconds("2026-13-40T00:00:00+05:30")).toBeNull();
  });

  test("treats a bare calendar date as IST midnight", () => {
    expect(overlayTimestampSeconds("2026-01-05")).toBe(
      Date.parse("2026-01-05T00:00:00+05:30") / 1000,
    );
    expect(overlayTimestampSeconds("2026-01-05")).toBe(
      Date.parse("2026-01-04T18:30:00Z") / 1000,
    );
  });

  test("pins naive timestamps (T or space separator) to +05:30", () => {
    const expected = Date.parse("2026-01-05T09:15:00+05:30") / 1000;
    expect(overlayTimestampSeconds("2026-01-05T09:15:00")).toBe(expected);
    expect(overlayTimestampSeconds("2026-01-05 09:15:00")).toBe(expected);
  });

  test("honours explicit UTC and numeric offsets without double-shifting", () => {
    const zulu = Date.parse("2026-01-05T09:15:00Z") / 1000;
    expect(overlayTimestampSeconds("2026-01-05T09:15:00+00:00")).toBe(zulu);
    expect(overlayTimestampSeconds("2026-01-05T09:15:00Z")).toBe(zulu);
    expect(overlayTimestampSeconds("2026-01-05T14:45:00+05:30")).toBe(zulu);
    expect(overlayTimestampSeconds("2026-01-05T09:15:00+0530")).toBe(
      Date.parse("2026-01-05T09:15:00+05:30") / 1000,
    );
    expect(overlayTimestampSeconds("2026-01-05T04:15:00-04:00")).toBe(
      Date.parse("2026-01-05T04:15:00-04:00") / 1000,
    );
  });

  test("trims surrounding whitespace", () => {
    expect(overlayTimestampSeconds("  2026-01-05T09:15:00  ")).toBe(
      Date.parse("2026-01-05T09:15:00+05:30") / 1000,
    );
    expect(overlayTimestampSeconds("\t2026-01-05\n")).toBe(
      Date.parse("2026-01-05T00:00:00+05:30") / 1000,
    );
  });
});

describe("istDateKey", () => {
  test("returns null for nullish and non-finite seconds", () => {
    expect(istDateKey(null)).toBeNull();
    expect(istDateKey(Number.NaN)).toBeNull();
    expect(istDateKey(Number.POSITIVE_INFINITY)).toBeNull();
    expect(istDateKey(Number.NEGATIVE_INFINITY)).toBeNull();
  });

  test("rolls the date at IST midnight rather than UTC midnight", () => {
    const beforeIstMidnight = Date.parse("2026-01-04T18:29:59Z") / 1000;
    const atIstMidnight = Date.parse("2026-01-04T18:30:00Z") / 1000;
    expect(istDateKey(beforeIstMidnight)).toBe("2026-01-04");
    expect(istDateKey(atIstMidnight)).toBe("2026-01-05");
    expect(istDateKey(0)).toBe("1970-01-01");
  });
});

describe("candleTimestampSeconds", () => {
  test("parses naive IST and offset ISO candle stamps to the same instant", () => {
    expect(candleTimestampSeconds("2026-01-05T09:15:00")).toBe(
      Date.parse("2026-01-05T09:15:00+05:30") / 1000,
    );
    expect(candleTimestampSeconds("2026-01-05T09:15:00+05:30")).toBe(
      candleTimestampSeconds("2026-01-05T09:15:00"),
    );
    expect(candleTimestampSeconds("2026-01-05T03:45:00Z")).toBe(
      candleTimestampSeconds("2026-01-05T09:15:00"),
    );
    expect(candleTimestampSeconds("2026-01-05")).toBe(
      overlayTimestampSeconds("2026-01-05"),
    );
  });

  test("returns null for blank or malformed stamps", () => {
    expect(candleTimestampSeconds("")).toBeNull();
    expect(candleTimestampSeconds("   ")).toBeNull();
    expect(candleTimestampSeconds("not-a-time")).toBeNull();
  });
});

describe("mapTrendlineToCandleValues", () => {
  const candleTimes = ["2026-01-05T00:00:00", "2026-01-06T00:00:00", "2026-01-07T00:00:00"];
  const epochs = candleTimes.map((time) => candleTimestampSeconds(time)!);
  const epochToIndex = new Map(epochs.map((epoch, index) => [epoch, index]));
  const dateToIndex = new Map([["2026-01-05", 0], ["2026-01-06", 1], ["2026-01-07", 2]]);

  test("returns null when the line or candle list is too short", () => {
    expect(mapTrendlineToCandleValues([], candleTimes, epochs, epochToIndex, dateToIndex, 60)).toBeNull();
    expect(
      mapTrendlineToCandleValues(
        [{ t: "2026-01-05", price: 100 }],
        candleTimes,
        epochs,
        epochToIndex,
        dateToIndex,
        60,
      ),
    ).toBeNull();
    expect(
      mapTrendlineToCandleValues(
        [
          { t: "2026-01-05", price: 100 },
          { t: "2026-01-07", price: 120 },
        ],
        [],
        epochs,
        epochToIndex,
        dateToIndex,
        60,
      ),
    ).toBeNull();
  });

  test("falls back to the nearest bar only within tolerance when epoch and date miss", () => {
    const line: PatternBoundaryPoint[] = [
      { t: "2026-01-06T00:00:30+05:30", price: 111 },
      { t: "2026-01-07T00:00:30+05:30", price: 121 },
    ];
    expect(
      mapTrendlineToCandleValues(line, candleTimes, epochs, epochToIndex, new Map(), 60),
    ).toEqual([null, 111, 121]);

    const tooFar = "2026-01-06T00:05:00+05:30";
    expect(
      mapTrendlineToCandleValues(
        [
          { t: "2026-01-05T00:00:00+05:30", price: 100 },
          { t: tooFar, price: 121 },
        ],
        candleTimes,
        epochs,
        epochToIndex,
        new Map([["2026-01-05", 0]]),
        60,
      ),
    ).toBeNull();
  });

  test("keeps the last price when multiple trendline points land on one bar", () => {
    const line: PatternBoundaryPoint[] = [
      { t: "2026-01-06", price: 100 },
      { t: "2026-01-06", price: 120 },
      { t: "2026-01-07", price: 130 },
    ];
    expect(
      mapTrendlineToCandleValues(line, candleTimes, epochs, epochToIndex, dateToIndex, 60),
    ).toEqual([null, 120, 130]);
  });
});

describe("buildPatternChartLines", () => {
  test("returns no lines for null/empty inputs, unusable candles, or empty geometry", () => {
    const candles = dailyCandles(["2026-01-05", "2026-01-06"]);
    const validLine: PatternBoundaryPoint[] = [
      { t: "2026-01-05", price: 100 },
      { t: "2026-01-06", price: 110 },
    ];

    expect(buildPatternChartLines(null, candles)).toEqual([]);
    expect(buildPatternChartLines(undefined, candles)).toEqual([]);
    expect(buildPatternChartLines([], candles)).toEqual([]);
    expect(
      buildPatternChartLines([geometry({ trendlines: [validLine] })], []),
    ).toEqual([]);
    expect(
      buildPatternChartLines([geometry({ trendlines: [validLine] })], [{ time: "not-a-time" }]),
    ).toEqual([]);
    expect(buildPatternChartLines([geometry({})], candles)).toEqual([]);
    expect(buildPatternChartLines([geometry({ trendlines: [] })], candles)).toEqual([]);
    expect(
      buildPatternChartLines(
        [geometry({ pattern_id: "one-point", trendlines: [[{ t: "2026-01-05", price: 100 }]] })],
        candles,
      ),
    ).toEqual([]);
  });

  test("aligns ISO +00:00, naive IST, date-only, and +05:30 timestamps to daily candles", () => {
    const candles = dailyCandles([
      "2026-01-05",
      "2026-01-06",
      "2026-01-07",
      "2026-01-08",
    ]);
    const lines = buildPatternChartLines(
      [
        geometry({
          pattern_id: "fmt",
          trendlines: [
            [
              // 20:00Z is 01:30 IST the next calendar day.
              { t: "2026-01-04T20:00:00+00:00", price: 100 },
              { t: "2026-01-06T00:00:00", price: 110 },
              { t: "2026-01-07", price: 120 },
              { t: "2026-01-08T00:00:00+05:30", price: 130 },
            ],
          ],
        }),
      ],
      candles,
    );

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      label: "pattern:fmt:0",
      color: PATTERN_SERIES_COLORS[0],
      width: 2,
      dashed: false,
      data: [100, 110, 120, 130],
    });
  });

  test("interpolates linearly between endpoints and leaves bars outside the line null", () => {
    const candles = dailyCandles([
      "2026-01-05",
      "2026-01-06",
      "2026-01-07",
      "2026-01-08",
      "2026-01-09",
    ]);
    const lines = buildPatternChartLines(
      [
        geometry({
          pattern_id: "interp",
          trendlines: [
            [
              { t: "2026-01-05", price: 100 },
              { t: "2026-01-09", price: 120 },
            ],
            [
              { t: "2026-01-06", price: 200 },
              { t: "2026-01-08", price: 230 },
            ],
          ],
        }),
      ],
      candles,
    );

    expect(lines.map((line) => line.label)).toEqual([
      "pattern:interp:0",
      "pattern:interp:1",
    ]);
    expect(lines[0]!.data).toEqual([100, 105, 110, 115, 120]);
    expect(lines[1]!.data).toEqual([null, 200, 215, 230, null]);
    expect(
      lines.every(
        (line) =>
          line.color === PATTERN_SERIES_COLORS[0] && line.width === 2 && line.dashed === false,
      ),
    ).toBe(true);
  });

  test("maps daily detector points onto intraday candles by IST session date", () => {
    const candles = [
      { time: "2026-01-05T09:15:00" },
      { time: "2026-01-05T09:20:00" },
      { time: "2026-01-05T09:25:00" },
      { time: "2026-01-06T09:15:00" },
      { time: "2026-01-06T09:20:00" },
    ];
    const lines = buildPatternChartLines(
      [
        geometry({
          pattern_id: "intraday",
          trendlines: [
            [
              { t: "2026-01-05", price: 100 },
              // 20:00Z is 01:30 IST on Jan 6 — the second session.
              { t: "2026-01-05T20:00:00+00:00", price: 130 },
            ],
            [
              { t: "2026-01-05T09:15:00", price: 50 },
              { t: "2026-01-05T09:25:00", price: 70 },
            ],
          ],
        }),
      ],
      candles,
    );

    expect(lines).toHaveLength(2);
    expect(lines[0]!.data).toEqual([100, 110, 120, 130, null]);
    expect(lines[1]!.data).toEqual([50, 60, 70, null, null]);
  });

  test("maps resampled weekly points to the nearest bar within tolerance", () => {
    const candles = dailyCandles(["2026-01-05", "2026-01-12", "2026-01-19"]);
    const lines = buildPatternChartLines(
      [
        geometry({
          pattern_id: "weekly",
          trendlines: [
            [
              { t: "2026-01-06T00:00:00", price: 10 },
              { t: "2026-01-20T00:00:00", price: 30 },
            ],
          ],
        }),
      ],
      candles,
    );

    expect(lines).toHaveLength(1);
    expect(lines[0]!.data).toEqual([10, 20, 30]);
  });

  test("draws the primary pattern solid and combo patterns dashed in distinct palette colors", () => {
    const candles = dailyCandles(["2026-01-05", "2026-01-06", "2026-01-07"]);
    const line = (start: number, end: number): PatternBoundaryPoint[] => [
      { t: "2026-01-05", price: start },
      { t: "2026-01-07", price: end },
    ];
    const lines = buildPatternChartLines(
      [
        geometry({ pattern_id: "first", trendlines: [line(10, 30)] }),
        geometry({ pattern_id: "second", trendlines: [line(40, 60)] }),
        geometry({ pattern_id: "", trendlines: [line(70, 90)] }),
      ],
      candles,
    );

    expect(lines.map((entry) => entry.label)).toEqual([
      "pattern:first:0",
      "pattern:second:0",
      "pattern:2:0",
    ]);
    expect(lines.map((entry) => entry.color)).toEqual([
      PATTERN_SERIES_COLORS[0],
      PATTERN_SERIES_COLORS[1],
      PATTERN_SERIES_COLORS[2],
    ]);
    expect(new Set(lines.map((entry) => entry.color)).size).toBe(3);
    expect(lines[0]).toMatchObject({ width: 2, dashed: false });
    expect(lines[1]).toMatchObject({ width: 1.5, dashed: true });
    expect(lines[2]).toMatchObject({ width: 1.5, dashed: true });
    expect(lines[1]!.color).not.toBe(lines[0]!.color);
  });

  test("skips non-matching, out-of-range, and malformed trendlines without dropping line indexes", () => {
    const candles = dailyCandles([
      "2026-01-05",
      "2026-01-06",
      "2026-01-07",
      "2026-01-08",
      "2026-01-09",
    ]);
    const lines = buildPatternChartLines(
      [
        geometry({
          pattern_id: "skip",
          trendlines: [
            [
              { t: "2026-01-05", price: 100 },
              { t: "2026-01-09", price: 140 },
            ],
            [
              { t: "2025-11-01", price: 1 },
              { t: "2025-11-10", price: 2 },
            ],
            [
              { t: "2026-01-06", price: 10 },
              { t: "2025-11-01", price: 20 },
            ],
            [
              { t: "garbage", price: 30 },
              { t: "2026-01-07", price: Number.NaN },
            ],
            [
              { t: "2026-01-07", price: 50 },
              { t: "2026-01-08", price: 60 },
            ],
          ],
        }),
      ],
      candles,
    );

    expect(lines.map((line) => line.label)).toEqual(["pattern:skip:0", "pattern:skip:4"]);
    expect(lines[0]!.data).toEqual([100, 110, 120, 130, 140]);
    expect(lines[1]!.data).toEqual([null, null, 50, 60, null]);
  });

  test("skips a combo pattern with no trendlines without consuming a palette color", () => {
    const candles = dailyCandles(["2026-01-05", "2026-01-06"]);
    const line: PatternBoundaryPoint[] = [
      { t: "2026-01-05", price: 100 },
      { t: "2026-01-06", price: 110 },
    ];
    const lines = buildPatternChartLines(
      [
        geometry({ pattern_id: "primary", trendlines: [line] }),
        geometry({ pattern_id: "empty", trendlines: [] }),
        geometry({ pattern_id: "combo", trendlines: [line] }),
      ],
      candles,
    );

    expect(lines.map((entry) => entry.label)).toEqual([
      "pattern:primary:0",
      "pattern:combo:0",
    ]);
    expect(lines[1]).toMatchObject({
      color: PATTERN_SERIES_COLORS[1],
      width: 1.5,
      dashed: true,
    });
  });

  test("produces series compatible with TradingViewChart emaData", () => {
    const candles = dailyCandles(["2026-01-05", "2026-01-06"]);
    const lines = buildPatternChartLines(
      [
        geometry({
          pattern_id: "ema",
          trendlines: [
            [
              { t: "2026-01-05", price: 100 },
              { t: "2026-01-06", price: 110 },
            ],
          ],
        }),
      ],
      candles,
    );
    const emaData: NonNullable<TradingViewChartProps["emaData"]> = lines;

    expect(emaData).toHaveLength(1);
    const [series] = emaData;
    expect(Object.keys(series!).sort()).toEqual([
      "color", "dashed", "data", "label", "tooltip", "width",
    ]);
    expect(series).toMatchObject({
      label: "pattern:ema:0",
      color: PATTERN_SERIES_COLORS[0],
      width: 2,
      dashed: false,
    });
    expect(series!.data).toHaveLength(candles.length);
    expect(series!.data).toEqual([100, 110]);
    for (const value of series!.data) {
      expect(value === null || Number.isFinite(value)).toBe(true);
    }
  });

  test("attaches descriptive hover details (name, id, direction, status, confidence, dates, line) to every line", () => {
    const candles = dailyCandles(["2026-01-05", "2026-01-06", "2026-01-07"]);
    const line: PatternBoundaryPoint[] = [
      { t: "2026-01-05", price: 100 },
      { t: "2026-01-07", price: 120 },
    ];
    const lines = buildPatternChartLines(
      [
        geometry({
          pattern_id: "bull_flag",
          pattern_name: "Bull Flag",
          direction: "bullish",
          status: "confirmed",
          quality: "high",
          confidence: 82.5,
          start_date: "2026-01-05",
          end_date: "2026-01-07T15:30:00",
          trendlines: [line, line],
        }),
      ],
      candles,
    );

    expect(lines).toHaveLength(2);
    for (const [i, entry] of lines.entries()) {
      expect(entry.label).toBe(`pattern:bull_flag:${i}`);
      expect(entry.tooltip).toContain("Bull Flag");
      expect(entry.tooltip).toContain("bull_flag");
      expect(entry.tooltip).toContain("bullish");
      expect(entry.tooltip).toContain("confirmed");
      expect(entry.tooltip).toContain("high");
      expect(entry.tooltip).toContain("82.5%");
      expect(entry.tooltip).toContain("2026-01-05 → 2026-01-07");
      expect(entry.tooltip).toContain(`line ${i + 1}/2`);
    }
    expect(lines[0]!.tooltip).not.toBe(lines[1]!.tooltip);
  });

  test("falls back to pattern id/index when metadata is absent, keeping the label contract", () => {
    const candles = dailyCandles(["2026-01-05", "2026-01-06"]);
    const line: PatternBoundaryPoint[] = [
      { t: "2026-01-05", price: 100 },
      { t: "2026-01-06", price: 110 },
    ];
    const lines = buildPatternChartLines(
      [geometry({ pattern_id: "", trendlines: [line] }), geometry({ pattern_id: "hs", trendlines: [line] })],
      candles,
    );

    expect(lines.map((l) => l.label)).toEqual(["pattern:0:0", "pattern:hs:0"]);
    expect(lines[0]!.tooltip).toBe("Pattern 1");
    expect(lines[1]!.tooltip).toBe("hs");
    expect(formatPatternLineTooltip(geometry({ pattern_id: "hs", pattern_name: "Head & Shoulders" }), 0, 0, 1))
      .toBe("Head & Shoulders (hs)");
  });
});

describe("patternOverlayForTrade", () => {
  test("matches an exact trade id and never falls back to another overlay", () => {
    const line: PatternBoundaryPoint[] = [
      { t: "2026-01-05", price: 100 },
      { t: "2026-01-06", price: 110 },
    ];
    const overlays = [
      overlay(1, [geometry({ pattern_id: "one", trendlines: [line] })]),
      overlay(2, [geometry({ pattern_id: "two", trendlines: [line] })]),
      overlay(0, []),
    ];

    expect(patternOverlayForTrade(null, 1)).toBeNull();
    expect(patternOverlayForTrade(undefined, 1)).toBeNull();
    expect(patternOverlayForTrade([], 1)).toBeNull();
    expect(patternOverlayForTrade(overlays, null)).toBeNull();
    expect(patternOverlayForTrade(overlays, undefined)).toBeNull();
    expect(patternOverlayForTrade(overlays, 2)).toBe(overlays[1]);
    expect(patternOverlayForTrade(overlays, 0)).toBe(overlays[2]);
    expect(patternOverlayForTrade(overlays, 3)).toBeNull();
  });
});

describe("latestPatternOverlay", () => {
  test("returns the last overlay that carries at least one trendline", () => {
    const line: PatternBoundaryPoint[] = [
      { t: "2026-01-05", price: 100 },
      { t: "2026-01-06", price: 110 },
    ];
    const withLine = overlay(1, [geometry({ pattern_id: "line", trendlines: [line] })]);
    const noPatterns = overlay(2, []);
    const noGeometry = overlay(3, [geometry({ pattern_id: "none" })]);
    const emptyTrendlines = overlay(4, [
      geometry({ pattern_id: "empty", trendlines: [] }),
    ]);
    const secondWithLine = overlay(5, [
      geometry({ pattern_id: "later", trendlines: [line] }),
    ]);

    expect(latestPatternOverlay(null)).toBeNull();
    expect(latestPatternOverlay(undefined)).toBeNull();
    expect(latestPatternOverlay([])).toBeNull();
    expect(latestPatternOverlay([noPatterns, noGeometry, emptyTrendlines])).toBeNull();
    expect(latestPatternOverlay([withLine, noPatterns])).toBe(withLine);
    expect(
      latestPatternOverlay([withLine, noPatterns, secondWithLine, emptyTrendlines]),
    ).toBe(secondWithLine);
  });
});

describe("patternOverlayDateRange", () => {
  test("derives the min/max IST session date from start/end dates, trendlines, and pivots", () => {
    const trade: PatternOverlayTrade = {
      trade_id: 1,
      patterns: [
        geometry({
          pattern_id: "head",
          start_date: "2026-01-07",
          end_date: "2026-01-08T15:30:00+05:30",
          trendlines: [
            [
              // 20:00Z on Jan 2 is 01:30 IST on Jan 3.
              { t: "2026-01-02T20:00:00+00:00", price: 10 },
              { t: "2026-01-10T00:00:00", price: 20 },
              { t: "not-a-timestamp", price: 30 },
            ],
          ],
          pivots: [
            { t: "2026-01-04T20:00:00Z", price: 1 },
            // 20:00Z on Jan 11 is 01:30 IST on Jan 12.
            { t: "2026-01-11T20:00:00Z", price: 2 },
          ],
        }),
        geometry({
          pattern_id: "second",
          start_date: "2026-01-06",
          end_date: "2026-01-09",
          trendlines: [
            [
              { t: "garbage", price: 1 },
              { t: "2026-01-07", price: 2 },
            ],
          ],
          pivots: [{ t: "2026-01-05T09:15:00+05:30", price: 1 }],
        }),
      ],
    };

    expect(patternOverlayDateRange(trade)).toEqual({
      start: "2026-01-03",
      end: "2026-01-12",
    });
  });

  test("uses pattern start/end dates when no trendline or pivot points exist", () => {
    const reversed = overlay(1, [
      geometry({ start_date: "2026-02-10", end_date: "2026-02-01" }),
    ]);
    expect(patternOverlayDateRange(reversed)).toEqual({
      start: "2026-02-01",
      end: "2026-02-10",
    });

    const onlyStart = overlay(2, [
      geometry({ start_date: "2026-02-05", end_date: null }),
    ]);
    expect(patternOverlayDateRange(onlyStart)).toEqual({
      start: "2026-02-05",
      end: "2026-02-05",
    });
  });

  test("returns null for missing geometry or only malformed dates", () => {
    expect(patternOverlayDateRange(null)).toBeNull();
    expect(patternOverlayDateRange(undefined)).toBeNull();
    expect(patternOverlayDateRange(overlay(1, []))).toBeNull();
    expect(patternOverlayDateRange(overlay(1, [geometry()]))).toBeNull();

    const malformed = overlay(2, [
      geometry({
        pattern_id: "bad",
        start_date: "not-a-date",
        end_date: "2026/01/05",
        trendlines: [
          [
            { t: "nonsense", price: 1 },
            { t: "", price: 2 },
          ],
        ],
        pivots: [
          { t: "2026-13-40T00:00:00+05:30", price: 3 },
          { t: "2026-01-05T25:99:00+05:30", price: 4 },
        ],
      }),
    ]);
    expect(patternOverlayDateRange(malformed)).toBeNull();
  });
});
