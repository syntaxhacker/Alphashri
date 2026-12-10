import { describe, expect, test } from "vitest";

import type { OptionReplayResult } from "@/types/optionsPaper";
import { TYPE_SCALE } from "@/ui/typography";
import { pathChartOption, payoffChartOption, spotFallbackCandles, toSpotChartCandles } from "./replayCharts";

const result: OptionReplayResult = {
  positionId: 1,
  underlying: "IRFC",
  expiry: "2026-11-23",
  source: "replay",
  legs: [],
  netDebit: 2400,
  frames: [
    {
      t: "2026-11-17T09:48:00+05:30",
      spot: 82.5,
      marks: {},
      priced: true,
      grossPnl: 125,
      netPnl: -125,
      netDebit: 2400,
      equity: -125,
      // 77.5 ≠ gross−net (250): proves the tooltip reads the backend field.
      chargesBooked: 77.5,
      maxDrawdown: 317,
    },
  ],
  summary: { realized: 0, unrealized: -125, total: -125, maxDrawdown: 125, costs: 125, entryCosts: 88.25 },
  coverage: { frames: 1, first: null, last: null, gaps: 0 },
  payoff: { spots: [80, 85, 90], expiry: [-2400, 100, 2600] },
  breakevens: [84.9],
  maxProfit: 2600,
  maxLoss: 2400,
  skipped: null,
};

function series(option: Record<string, unknown>): Array<Record<string, unknown>> {
  return option.series as Array<Record<string, unknown>>;
}

function numericFontSizes(value: unknown, out: number[] = []): number[] {
  if (Array.isArray(value)) {
    for (const item of value) numericFontSizes(item, out);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "fontSize" && typeof item === "number") out.push(item);
      else numericFontSizes(item, out);
    }
  }
  return out;
}

describe("options replay charts", () => {
  test("path option keeps the replay-time guide on the net P&L series only", () => {
    const option = pathChartOption(result, "2026-11-17T09:48:00+05:30");
    const rows = series(option);
    expect(rows).toHaveLength(3);
    expect(rows[1].data).toEqual([["2026-11-17T09:48:00+05:30", -125]]);
    const guide = (rows[2].markLine as { data: Array<{ label?: { formatter?: string } }> }).data;
    expect(guide).toHaveLength(1);
    // The pill text is the HH:MM timestamp, never the word PLAYHEAD.
    expect(guide[0].label?.formatter).toBe("09:48");
    expect(pathChartOption(null, null)).toBeDefined();
  });

  test("compact path reserves a right gutter so the timestamp pill stays inside", () => {
    const compact = pathChartOption(result, "2026-11-17T09:48:00+05:30", true) as {
      grid: { right: string };
    };
    expect(compact.grid.right).toBe("36px");
    const wide = pathChartOption(result, "2026-11-17T09:48:00+05:30") as {
      grid: { right: string };
    };
    expect(wide.grid.right).toBe("16px");
  });

  test("path y-axis zero tick label is blank so the line-start dot cannot overprint it", () => {
    const option = pathChartOption(result, "2026-11-17T09:48:00+05:30") as unknown as {
      yAxis: {
        axisLabel: { margin: number; hideOverlap: boolean; formatter: (value: number) => string };
        splitLine: { lineStyle: { color: string } };
      };
      series: Array<{ name: string; markPoint?: { label?: { show?: boolean } } }>;
    };
    expect(option.yAxis.axisLabel.margin).toBe(14);
    expect(option.yAxis.axisLabel.hideOverlap).toBe(true);
    // Empty zero label: no glyphs for the origin dot to strike; the zero
    // line itself still renders via splitLine (same mechanism as payoff).
    // Rounded-zero guard also blanks float-epsilon ticks that format as ₹0.
    expect(option.yAxis.axisLabel.formatter(0)).toBe("");
    expect(option.yAxis.axisLabel.formatter(1e-9)).toBe("");
    expect(option.yAxis.axisLabel.formatter(1500)).toBe("₹1.5k");
    expect(option.yAxis.axisLabel.formatter(-1500)).toBe("-₹1.5k");
    expect(option.yAxis.splitLine.lineStyle.color).toBeTruthy();

    // Non-zero playhead keeps its value label on the dot.
    const netSeries = option.series.find((row) => row.name === "net P&L")!;
    expect(netSeries.markPoint?.label?.show).toBe(true);

    // Zero playhead: dot stays, ₹0 label pill is suppressed entirely.
    const zeroResult: OptionReplayResult = {
      ...result,
      frames: [{ ...result.frames[0], netPnl: 0, grossPnl: 0 }],
    };
    const zeroOption = pathChartOption(zeroResult, "2026-11-17T09:48:00+05:30") as unknown as {
      series: Array<{ name: string; markPoint?: { label?: { show?: boolean } } }>;
    };
    const zeroSeries = zeroOption.series.find((row) => row.name === "net P&L")!;
    expect(zeroSeries.markPoint).toBeDefined();
    expect(zeroSeries.markPoint?.label?.show).toBe(false);
  });

  test("payoff option splits profit/loss and marks spot plus breakevens", () => {
    const option = payoffChartOption(result, 82.5);
    const rows = series(option);
    expect(rows[0].data).toEqual([[80, 0], [85, 100], [90, 2600]]);
    expect(rows[1].data).toEqual([[80, -2400], [85, 0], [90, 0]]);
    const marks = (rows[2].markLine as { data: Array<{ label?: { formatter?: string } }> }).data;
    expect(marks.map((mark) => mark.label?.formatter).filter(Boolean)).toEqual([
      "SPOT",
      "Break-even 84.9",
    ]);
    expect(payoffChartOption(null, 0)).toBeDefined();
  });

  test("payoff spot values are plain en-IN points — no ₹ and no k abbreviation", () => {
    const option = payoffChartOption(result, 25744) as unknown as {
      tooltip: { formatter: (raw: unknown) => string };
      xAxis: { axisLabel: { formatter: (value: number) => string } };
    };
    const tip = option.tooltip.formatter({ value: [25744, -900] });
    expect(tip).toContain("Underlying 25,744");
    expect(tip).not.toContain("₹25");
    expect(tip).not.toContain("25.7k");
    expect(option.xAxis.axisLabel.formatter(25744)).toBe("25,744");
    expect(option.xAxis.axisLabel.formatter(82.5)).toBe("82.5");
  });

  test("pre-fill frames get a dashed hollow series and state tooltips", () => {
    const withFill: OptionReplayResult = {
      ...result,
      fillTime: "2026-11-17T09:49:00+05:30",
      frames: [
        {
          t: "2026-11-17T09:48:00+05:30",
          spot: 82.5,
          marks: {},
          active: { "82.5-CE": false },
          priced: true,
          grossPnl: 0,
          netPnl: 0,
          netDebit: 2400,
          equity: 0,
        },
        {
          t: "2026-11-17T09:49:00+05:30",
          spot: 83,
          marks: {},
          active: { "82.5-CE": true },
          priced: true,
          grossPnl: 0,
          netPnl: -90,
          netDebit: 2400,
          equity: -90,
          // 44.25 ≠ gross−net (90).
          chargesBooked: 44.25,
        },
        {
          t: "2026-11-17T09:50:00+05:30",
          spot: 83,
          marks: {},
          active: { "82.5-CE": true },
          priced: false,
          grossPnl: 10,
          netPnl: -80,
          netDebit: 2400,
          equity: -80,
          // No chargesBooked (legacy): tooltip must omit the charges segment.
        },
      ],
    };
    const option = pathChartOption(withFill, withFill.frames[1].t) as unknown as {
      tooltip: { formatter: (raw: unknown) => string };
      series: Array<Record<string, unknown>>;
    };
    const preFill = option.series.find((row) => row.name === "pre-fill")!;
    expect(preFill).toBeDefined();
    expect((preFill.lineStyle as { type?: string }).type).toBe("dashed");
    expect(preFill.data).toEqual([["2026-11-17T09:48:00+05:30", 0], null, null]);

    const tip = (t: string, value: number) =>
      option.tooltip.formatter([{ seriesName: "net P&L", axisValue: t, value: [t, value] }]);
    expect(tip("2026-11-17T09:48:00+05:30", 0)).toContain("Profit/loss at recorded prices");
    expect(tip("2026-11-17T09:48:00+05:30", 0)).toContain("· before entry");
    expect(tip("2026-11-17T09:48:00+05:30", 0)).not.toContain("Premium move");
    expect(tip("2026-11-17T09:49:00+05:30", -90)).toContain("· priced");
    expect(tip("2026-11-17T09:49:00+05:30", -90)).toContain(
      "Premium move ₹0 − entry charges booked at 09:49 ₹44.25",
    );
    expect(tip("2026-11-17T09:49:00+05:30", -90)).not.toContain("₹90");
    expect(tip("2026-11-17T09:49:00+05:30", -90)).toContain(
      "After entry charges only — exit charges not included.",
    );
    expect(tip("2026-11-17T09:50:00+05:30", -80)).toContain("· last price carried forward");
    expect(tip("2026-11-17T09:50:00+05:30", -80)).not.toContain("entry charges booked");
  });

  test("playhead marker clamps to the displayed frames at or before it", () => {
    const two: OptionReplayResult = {
      ...result,
      frames: [
        { ...result.frames[0], t: "2026-11-17T09:48:00+05:30", netPnl: -125, grossPnl: 0 },
        { ...result.frames[0], t: "2026-11-17T09:49:00+05:30", netPnl: -25, grossPnl: 100 },
      ],
    };
    const beyond = pathChartOption(two, "2026-11-17T10:30:00+05:30") as unknown as {
      series: Array<{ markPoint?: { data: Array<{ coord: unknown[] }> } }>;
    };
    expect(beyond.series[2].markPoint?.data[0].coord).toEqual(["2026-11-17T09:49:00+05:30", -25]);

    const before = pathChartOption(two, "2026-11-17T09:00:00+05:30") as unknown as {
      series: Array<{ markPoint?: unknown; markLine?: unknown }>;
    };
    expect(before.series[2].markPoint).toBeUndefined();
    expect(before.series[2].markLine).toBeUndefined();
  });

  test("path option fades frames after the playhead into a pale future series", () => {
    const three: OptionReplayResult = {
      ...result,
      frames: [
        { ...result.frames[0], t: "2026-11-17T09:48:00+05:30", netPnl: -125 },
        { ...result.frames[0], t: "2026-11-17T09:49:00+05:30", netPnl: -25 },
        { ...result.frames[0], t: "2026-11-17T09:50:00+05:30", netPnl: 75 },
      ],
    };
    const option = pathChartOption(three, "2026-11-17T09:49:00+05:30") as unknown as {
      series: Array<Record<string, unknown>>;
    };
    const byName = (name: string) => option.series.find((row) => row.name === name)!;
    const nonNull = (row: Record<string, unknown>) =>
      (row.data as unknown[]).filter((point) => point !== null);

    // Solid path stops at the playhead; pale future shares the boundary point.
    expect(nonNull(byName("net P&L"))).toEqual([
      ["2026-11-17T09:48:00+05:30", -125],
      ["2026-11-17T09:49:00+05:30", -25],
    ]);
    expect(nonNull(byName("future"))).toEqual([
      ["2026-11-17T09:49:00+05:30", -25],
      ["2026-11-17T09:50:00+05:30", 75],
    ]);
    expect((byName("future").lineStyle as { opacity?: number }).opacity).toBe(0.35);
    expect(nonNull(byName("profit-future"))).toHaveLength(2);
    expect(nonNull(byName("loss-future"))).toHaveLength(2);
    expect(nonNull(byName("loss"))).toHaveLength(2);

    // Playhead at the last frame: no future series at all.
    const atEnd = pathChartOption(three, "2026-11-17T09:50:00+05:30") as unknown as {
      series: Array<Record<string, unknown>>;
    };
    expect(atEnd.series.map((row) => row.name)).not.toContain("future");
    expect(atEnd.series).toHaveLength(3);
  });

  test("every numeric chart font size comes from the type scale", () => {
    const scale = Object.values(TYPE_SCALE).map((role) => role.size);
    for (const option of [
      pathChartOption(result, "2026-11-17T09:48:00+05:30"),
      payoffChartOption(result, 82.5),
    ]) {
      const sizes = numericFontSizes(option);
      expect(sizes.length).toBeGreaterThan(0);
      for (const size of sizes) expect(scale).toContain(size);
    }
  });
});

describe("toSpotChartCandles", () => {
  const candle = (time: string, close: number) => ({
    time,
    date: time.slice(0, 10),
    time_str: time.slice(11, 16),
    open: close - 1,
    high: close + 1,
    low: close - 2,
    close,
    volume: 100,
  });

  test("passes naive preview times through and clips at the playhead minute", () => {
    const rows = [
      candle("2026-11-17T09:15", 82.5),
      candle("2026-11-17T09:20", 83),
      candle("2026-11-17T09:25", 83.4),
    ];
    expect(toSpotChartCandles(rows, "2026-11-17T09:20:00+05:30", "2026-11-17")).toEqual({
      date: "2026-11-17",
      candles: [
        { time: "2026-11-17T09:15", open: 81.5, high: 83.5, low: 80.5, close: 82.5, volume: 100 },
        { time: "2026-11-17T09:20", open: 82, high: 84, low: 81, close: 83, volume: 100 },
      ],
    });
  });

  test("accepts a whole preview payload and filters to the session day", () => {
    const rows = [candle("2026-11-16T15:25", 80), candle("2026-11-17T09:15", 82.5)];
    const payload = { candles: rows } as Parameters<typeof toSpotChartCandles>[0];
    const sessionDay = toSpotChartCandles(payload, null, "2026-11-17");
    expect(sessionDay.date).toBe("2026-11-17");
    expect(sessionDay.candles.map((row) => row.time)).toEqual(["2026-11-17T09:15"]);
    const unfiltered = toSpotChartCandles(payload, null);
    expect(unfiltered.date).toBeNull();
    expect(unfiltered.candles.map((row) => row.time)).toEqual([
      "2026-11-16T15:25",
      "2026-11-17T09:15",
    ]);
  });

  test("drops invalid rows, sorts ascending, and tolerates missing input", () => {
    const rows = [
      candle("2026-11-17T09:20", 83),
      { ...candle("2026-11-17T09:15", Number.NaN) },
      candle("2026-11-17T09:10", 82),
    ];
    const result = toSpotChartCandles(rows, null, "2026-11-17");
    expect(result.date).toBe("2026-11-17");
    expect(result.candles.map((row) => row.time)).toEqual([
      "2026-11-17T09:10",
      "2026-11-17T09:20",
    ]);
    expect(toSpotChartCandles(null, "2026-11-17T09:20:00+05:30")).toEqual({ candles: [], date: null });
    expect(toSpotChartCandles(undefined, null)).toEqual({ candles: [], date: null });
    // Before the first candle: no candles, but the chosen date still reports.
    expect(toSpotChartCandles(rows, "2026-11-17T09:00:00+05:30", "2026-11-17")).toEqual({
      candles: [],
      date: "2026-11-17",
    });
  });

  test("a non-trading session date falls back to the prior trading day, clipped by clock", () => {
    const rows = [
      candle("2026-12-03T12:10", 81),
      candle("2026-12-04T09:15", 82),
      candle("2026-12-04T12:10", 83),
      candle("2026-12-04T12:15", 83.2),
      candle("2026-12-04T12:20", 83.4),
    ];
    const result = toSpotChartCandles(rows, "2026-12-06T12:15:00+05:30", "2026-12-06");
    expect(result.date).toBe("2026-12-04");
    expect(result.candles.map((row) => row.time)).toEqual([
      "2026-12-04T09:15",
      "2026-12-04T12:10",
      "2026-12-04T12:15",
    ]);
  });

  test("all candles after the session date choose no date and return nothing", () => {
    const rows = [candle("2026-12-07T09:15", 84), candle("2026-12-08T09:15", 85)];
    expect(toSpotChartCandles(rows, "2026-12-06T12:15:00+05:30", "2026-12-06")).toEqual({
      candles: [],
      date: null,
    });
  });
});

describe("spotFallbackCandles", () => {
  test("clips at the playhead minute and maps spots flat with zero volume", () => {
    const frames = [
      { t: "2026-11-17T09:15:00+05:30", spot: 82.5 },
      { t: "2026-11-17T09:20:00+05:30", spot: 83 },
      { t: "2026-11-17T09:25:00+05:30", spot: 83.4 },
    ];
    expect(spotFallbackCandles(frames, "2026-11-17T09:20:00+05:30")).toEqual([
      { time: "2026-11-17T09:15:00+05:30", open: 82.5, high: 82.5, low: 82.5, close: 82.5, volume: 0 },
      { time: "2026-11-17T09:20:00+05:30", open: 83, high: 83, low: 83, close: 83, volume: 0 },
    ]);
  });

  test("drops non-finite spots, sorts ascending, and keeps identical spots", () => {
    const frames = [
      { t: "2026-11-17T09:20:00+05:30", spot: 83 },
      { t: "2026-11-17T09:15:00+05:30", spot: Number.NaN },
      { t: "2026-11-17T09:10:00+05:30", spot: 83 },
    ];
    expect(spotFallbackCandles(frames, null).map((row) => row.time)).toEqual([
      "2026-11-17T09:10:00+05:30",
      "2026-11-17T09:20:00+05:30",
    ]);
    expect(
      spotFallbackCandles(
        [
          { t: "2026-11-17T09:15:00+05:30", spot: 82.5 },
          { t: "2026-11-17T09:20:00+05:30", spot: 82.5 },
        ],
        null,
      ),
    ).toHaveLength(2);
    expect(spotFallbackCandles(null, "2026-11-17T09:20:00+05:30")).toEqual([]);
    expect(spotFallbackCandles(undefined, null)).toEqual([]);
    expect(spotFallbackCandles(frames, "2026-11-17T09:00:00+05:30")).toEqual([]);
  });
});
