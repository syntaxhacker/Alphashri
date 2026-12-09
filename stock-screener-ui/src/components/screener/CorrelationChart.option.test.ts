// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import {
  buildCorrelationOption,
  CORRELATION_LEGEND_BAND_HEIGHT,
  CORRELATION_MIN_HEIGHT,
} from "./CorrelationChart";
import type { CorrelationDataPoint } from "../../api/correlation";
import { TOOLTIP_BG, TOOLTIP_BORDER, TOOLTIP_TEXT } from "@/ui/palette";

const SYMBOLS = ["TCS", "INFY", "RELIANCE"];
const TIMESTAMPS = ["2026-04-01", "2026-04-02", "2026-04-03"];
const points = (values: number[]): CorrelationDataPoint[] =>
  values.map((value, i) => ({ timestamp: TIMESTAMPS[i]!, value }));

const normalized: Record<string, CorrelationDataPoint[]> = {
  TCS: points([0, 1.2, -0.5]),
  INFY: points([0, 0.9, -0.3]),
  RELIANCE: points([0, -0.2, 0.5]),
};

function labelOf(series: any): { show: boolean; text: string } {
  const label = series.endLabel ?? series.markPoint?.label;
  return {
    show: label?.show === true,
    text: typeof label?.formatter === "string" ? label.formatter.trim() : "",
  };
}

describe("buildCorrelationOption", () => {
  test("every series carries a direct label so no line needs the colour legend", () => {
    const option = buildCorrelationOption(normalized, SYMBOLS);
    expect(option.series).toHaveLength(3);
    for (const series of option.series) {
      const label = labelOf(series);
      expect(label.show, `${series.name} needs a visible direct label`).toBe(true);
      expect(label.text, `${series.name} direct label must name the line`).toBe(series.name);
    }
  });

  test("anchors the label on the last non-null point instead of an endLabel with null gaps", () => {
    const gapped = { ...normalized, INFY: points([0]) };
    const option = buildCorrelationOption(gapped, SYMBOLS);
    const infy = option.series[1];
    expect(infy.data).toEqual([0, null, null]);
    // endLabel on a polyline with null gaps is the source of translate(… NaN).
    expect(infy.endLabel?.show ?? false).toBe(false);
    expect(infy.markPoint?.label?.formatter).toBe("INFY");
    expect(infy.markPoint?.label?.show).toBe(true);
    expect(infy.markPoint?.data?.[0]?.coord).toEqual([0, 0]);
  });

  test("the tooltip is always dark and keeps its crosshair axis pointer", () => {
    const tooltip = buildCorrelationOption(normalized, SYMBOLS).tooltip as Record<string, unknown>;
    expect(tooltip).toMatchObject({
      trigger: "axis",
      axisPointer: { type: "cross", snap: true },
      backgroundColor: TOOLTIP_BG,
      borderColor: TOOLTIP_BORDER,
      confine: true,
    });
    expect((tooltip.textStyle as { color: string }).color).toBe(TOOLTIP_TEXT);
  });

  test("the top legend band cannot cover the y-axis name at 390 or 1600", () => {
    const option = buildCorrelationOption(normalized, SYMBOLS);
    const grid = option.grid;
    expect(option.legend.top).toBe(0);
    expect(option.yAxis.name).toBe("% Change");
    expect(option.yAxis.nameLocation).toBe("middle");
    const gap = option.yAxis.nameGap as number;
    expect(gap, "axis name needs a real gap from the axis line").toBeGreaterThanOrEqual(36);
    expect(grid.left, "axis name must fit in the left gutter").toBeGreaterThanOrEqual(gap + 16);
    expect(grid.left - gap - 6, "rotated axis name must stay inside the canvas").toBeGreaterThanOrEqual(0);

    for (const [viewport, height] of [
      [390, CORRELATION_MIN_HEIGHT.narrow],
      [1600, CORRELATION_MIN_HEIGHT.wide],
    ]) {
      const centreY = grid.top + (height - grid.top - grid.bottom) / 2;
      expect(
        centreY - 6,
        `${viewport}: axis name starts at ${centreY - 6}px, legend band ends at ${CORRELATION_LEGEND_BAND_HEIGHT}px`,
      ).toBeGreaterThan(CORRELATION_LEGEND_BAND_HEIGHT);
      expect(centreY + 6, `${viewport}: axis name must stay inside the canvas`).toBeLessThan(height);
    }
  });
});
