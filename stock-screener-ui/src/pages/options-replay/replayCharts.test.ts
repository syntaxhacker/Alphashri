import { describe, expect, test } from "vitest";

import type { OptionReplayResult } from "@/types/optionsPaper";
import { TYPE_SCALE } from "@/ui/typography";
import { pathChartOption, payoffChartOption } from "./replayCharts";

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
    },
  ],
  summary: { realized: 0, unrealized: -125, total: -125, maxDrawdown: 125, costs: 125 },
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
  test("path option keeps the playhead on the net P&L series only", () => {
    const option = pathChartOption(result, "2026-11-17T09:48:00+05:30");
    const rows = series(option);
    expect(rows).toHaveLength(3);
    expect(rows[1].data).toEqual([["2026-11-17T09:48:00+05:30", -125]]);
    expect((rows[2].markLine as { data: unknown[] }).data).toHaveLength(1);
    expect(pathChartOption(null, null)).toBeDefined();
  });

  test("compact path reserves a right gutter so the PLAYHEAD pill stays inside", () => {
    const compact = pathChartOption(result, "2026-11-17T09:48:00+05:30", true) as {
      grid: { right: string };
    };
    expect(compact.grid.right).toBe("36px");
    const wide = pathChartOption(result, "2026-11-17T09:48:00+05:30") as {
      grid: { right: string };
    };
    expect(wide.grid.right).toBe("16px");
  });

  test("payoff option splits profit/loss and marks spot plus breakevens", () => {
    const option = payoffChartOption(result, 82.5);
    const rows = series(option);
    expect(rows[0].data).toEqual([[80, 0], [85, 100], [90, 2600]]);
    expect(rows[1].data).toEqual([[80, -2400], [85, 0], [90, 0]]);
    const marks = (rows[2].markLine as { data: Array<{ label?: { formatter?: string } }> }).data;
    expect(marks.map((mark) => mark.label?.formatter).filter(Boolean)).toEqual([
      "SPOT",
      "₹84.9",
    ]);
    expect(payoffChartOption(null, 0)).toBeDefined();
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
    expect(tip("2026-11-17T09:48:00+05:30", 0)).toContain("· pre-fill");
    expect(tip("2026-11-17T09:48:00+05:30", 0)).not.toContain("premium move");
    expect(tip("2026-11-17T09:49:00+05:30", -90)).toContain("· priced");
    expect(tip("2026-11-17T09:49:00+05:30", -90)).toContain(
      "· premium move ₹0 − entry charges ₹90 (booked 09:49)",
    );
    expect(tip("2026-11-17T09:50:00+05:30", -80)).toContain("· carried");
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
