// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import {
  buildCorrelationOption,
  CORRELATION_END_LABEL_CHAR_PX,
  CORRELATION_END_LABEL_GUTTER_PADDING_PX,
  CORRELATION_END_LABEL_MIN_GAP_PX,
  CORRELATION_END_LABEL_MIN_GUTTER_PX,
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

  // Pins the Map-index alignment to the previous per-timestamp `find` output:
  // gaps become null, values stay put, and a duplicate timestamp keeps the
  // first point `find` would have returned.
  test("aligns gapped and duplicate-timestamp series exactly as the find-based build did", () => {
    const gapped: Record<string, CorrelationDataPoint[]> = {
      A: [
        { timestamp: "2026-04-01", value: 1 },
        { timestamp: "2026-04-02", value: 2 },
        { timestamp: "2026-04-02", value: 99 },
        { timestamp: "2026-04-03", value: 3 },
      ],
      B: [
        { timestamp: "2026-04-02", value: 20 },
        { timestamp: "2026-04-03", value: 30 },
      ],
      C: [],
    };
    const option = buildCorrelationOption(gapped, ["A", "B", "C"]);
    expect(option.xAxis.data).toEqual(["2026-04-01", "2026-04-02", "2026-04-03"]);
    expect(option.series[0].data).toEqual([1, 2, 3]);
    expect(option.series[1].data).toEqual([null, 20, 30]);
    expect(option.series[2].data).toEqual([null, null, null]);
    expect(option.legend.data).toEqual(["A", "B", "C"]);
  });

  test("tooltip renders N/A (never NaN) for a null-aligned point", () => {
    const option = buildCorrelationOption(normalized, SYMBOLS);
    const formatter = (option.tooltip as any).formatter as (params: any[]) => string;
    const html = formatter([
      { axisValue: "2026-04-01", color: "#fff", seriesName: "TCS", value: null },
      { axisValue: "2026-04-01", color: "#fff", seriesName: "INFY", value: 0.9 },
    ]);
    expect(html).toContain("N/A");
    expect(html).toContain("0.90%");
    expect(html).not.toContain("NaN");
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

  // Regression (MANUAL-1 reject): right-edge labels clipped ("RELIAN…") and
  // the fixed index offsets pushed the two highest endpoints into each other.
  test("keeps long end labels inside the canvas and separates close endpoints", () => {
    const close: Record<string, CorrelationDataPoint[]> = {
      TCS: points([-8, 0, 21]),
      INFY: points([-8, 0, 18.5]),
      RELIANCE: points([-8, 0, 4]),
    };
    const option = buildCorrelationOption(close, SYMBOLS);
    const longest = Math.max(...SYMBOLS.map((s) => s.length));
    const expectedGutter = Math.max(
      CORRELATION_END_LABEL_MIN_GUTTER_PX,
      longest * CORRELATION_END_LABEL_CHAR_PX + CORRELATION_END_LABEL_GUTTER_PADDING_PX,
    );
    // Absolute pins: the derived expectedGutter above stays green if a
    // constant is lowered, so pin RELIANCE gutter at 88 = 8 chars × 9 + 16
    // (and the Production L47-51 constants at 9/16/56/16) — update deliberately.
    expect(longest).toBe(8);
    expect(option.grid.right).toBe(88);
    expect([
      CORRELATION_END_LABEL_CHAR_PX,
      CORRELATION_END_LABEL_GUTTER_PADDING_PX,
      CORRELATION_END_LABEL_MIN_GUTTER_PX,
      CORRELATION_END_LABEL_MIN_GAP_PX,
    ]).toEqual([9, 16, 56, 16]);
    expect(
      option.grid.right,
      `right gutter must fit a ${longest}-char label starting at the plot edge`,
    ).toBeGreaterThanOrEqual(expectedGutter);
    for (const series of option.series) {
      expect(series.markPoint.label.position).toBe("right");
      expect(series.markPoint.label.offset[0]).toBe(0);
    }
    // Worst-case (narrow) pixels per unit; the wide chart separates more.
    const range = 21 - -8;
    const plotPx =
      CORRELATION_MIN_HEIGHT.narrow - option.grid.top - option.grid.bottom;
    const pxPerUnit = plotPx / range;
    const [tcs, infy] = option.series as Array<{
      markPoint: { label: { offset: [number, number] } };
    }>;
    const sepPx =
      (21 - 18.5) * pxPerUnit +
      (infy.markPoint.label.offset[1] - tcs.markPoint.label.offset[1]);
    expect(tcs.markPoint.label.offset[1]).toBeLessThanOrEqual(
      infy.markPoint.label.offset[1],
    );
    expect(sepPx, "TCS/INFY end labels must not overprint").toBeGreaterThanOrEqual(
      CORRELATION_END_LABEL_MIN_GAP_PX,
    );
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
