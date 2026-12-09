import { describe, expect, test } from "vitest";
import * as palette from "@/ui/palette";
import { buildSmileOption } from "./smileChart";
import type { SmilePoint } from "@/utils/optionsAnalyticsMath";

const point = (strike: number, iv: number, delta: number): SmilePoint => ({
  strike,
  iv,
  delta,
  moneyness: null as unknown as number,
});

describe("smile mark annotations", () => {
  test("co-located max-pain, ATM and leg marks never stack garbled captions", () => {
    const option = buildSmileOption({
      ce: [point(24000, 14, 0.5), point(24500, 16, 0.25)],
      pe: [point(23500, 15, -0.25), point(24000, 14, -0.5)],
      spot: 24000,
      legStrikes: [24000],
      pain: 24000,
      callWing: null,
      putWing: null,
      ink: palette.TEXT,
    }) as {
      series: Array<{ name?: string; markLine?: { label?: { show?: boolean }; data?: unknown[] } }>;
    };

    const marks = option.series.find((series) => series.name === "marks")!;
    expect(marks.markLine!.data).toHaveLength(3);
    expect(marks.markLine!.label!.show).toBe(false);
  });

  test("pads the IV domain and reserves a tick band so bottom labels never clip", () => {
    const option = buildSmileOption({
      ce: [point(24000, 18.3, 0.5), point(24500, 19, 0.25)],
      pe: [point(23500, 21.5, -0.25), point(24000, 19.8, -0.5)],
      spot: 24000,
      legStrikes: [],
      pain: null,
      callWing: null,
      putWing: null,
      ink: palette.TEXT,
    }) as {
      grid: { bottom?: number };
      yAxis: { min?: number; max?: number };
      xAxis: { axisLabel: { showMinLabel?: boolean } };
    };

    // Level markers sit at the minimum IV with a "bottom" label: without
    // domain padding that label lands on the strike ticks / bottom edge.
    expect(option.yAxis.min).toBeLessThan(18.3);
    expect(option.yAxis.max).toBeGreaterThan(21.5);
    expect(option.grid.bottom).toBeGreaterThanOrEqual(20);
    // The first strike tick shares the corner with the lowest % tick.
    expect(option.xAxis.axisLabel.showMinLabel).toBe(false);
  });
});
