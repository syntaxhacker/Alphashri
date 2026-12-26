import { describe, expect, test } from "vitest";
import { alpha, VIZ_GRID, VIZ_MUTED, VIZ_PANEL, VIZ_TEXT } from "@/ui/palette";
import { typeSize } from "@/ui/typography";
import {
  visAxisLabel,
  visAxisLine,
  visGrid,
  visRestoreToolbox,
  visScatterDataZoom,
  visSplitLine,
  visTooltipChrome,
} from "./eChartsOption";
import { withoutInitialXWindow } from "./scatterMath";

describe("Market Vis ECharts option chrome", () => {
  test("keeps the shared axis defaults and returns fresh nested objects", () => {
    const label = visAxisLabel();
    const splitLine = visSplitLine();
    expect(label).toEqual({ color: VIZ_MUTED, fontSize: typeSize("micro") });
    expect(visAxisLine()).toEqual({ lineStyle: { color: VIZ_GRID } });
    expect(splitLine).toEqual({
      show: true,
      lineStyle: { color: VIZ_GRID, type: "dashed" },
    });
    expect(visAxisLabel()).not.toBe(label);
    expect(visSplitLine()).not.toBe(splitLine);
    expect(visSplitLine().lineStyle).not.toBe(splitLine.lineStyle);
  });

  test("keeps chart-specific grid measurements inside the common chrome", () => {
    expect(visGrid(19, 31, 47)).toEqual({
      left: 19,
      right: 31,
      top: 24,
      bottom: 47,
      containLabel: true,
    });
  });

  test("keeps tooltip and restore-toolbox chrome fresh for every option build", () => {
    const tooltip = visTooltipChrome();
    const toolbox = visRestoreToolbox();
    expect(tooltip).toEqual({
      trigger: "item",
      backgroundColor: VIZ_PANEL,
      borderColor: VIZ_GRID,
      textStyle: { color: VIZ_TEXT, fontSize: typeSize("micro") },
    });
    expect(toolbox).toEqual({
      right: 8,
      top: 2,
      itemSize: 14,
      itemGap: 6,
      feature: {
        restore: { title: "Reset view", iconStyle: { borderColor: VIZ_MUTED } },
      },
    });
    expect(visTooltipChrome()).not.toBe(tooltip);
    expect(visTooltipChrome().textStyle).not.toBe(tooltip.textStyle);
    expect(visRestoreToolbox()).not.toBe(toolbox);
    expect(visRestoreToolbox().feature).not.toBe(toolbox.feature);
  });
});

describe("visScatterDataZoom", () => {
  test("does not add seed keys to unseeded charts", () => {
    const zoom = visScatterDataZoom(18);
    expect(zoom).toHaveLength(3);
    expect(zoom[0]).toEqual({
      type: "inside",
      xAxisIndex: 0,
      zoomOnMouseWheel: true,
      moveOnMouseMove: true,
      moveOnMouseWheel: false,
      preventDefaultMouseMove: true,
    });
    expect(zoom[1]).toEqual({
      type: "inside",
      yAxisIndex: 0,
      zoomOnMouseWheel: true,
      moveOnMouseMove: true,
      moveOnMouseWheel: false,
      preventDefaultMouseMove: true,
    });
    expect(zoom[2]).toMatchObject({
      type: "slider",
      xAxisIndex: 0,
      height: 18,
      bottom: 6,
      showDetail: false,
      brushSelect: false,
      borderColor: VIZ_GRID,
      fillerColor: alpha(VIZ_MUTED, 0.15),
      handleStyle: { color: VIZ_MUTED, borderColor: VIZ_GRID },
      textStyle: { color: VIZ_MUTED, fontSize: typeSize("micro") },
    });
    for (const entry of zoom) {
      expect(entry).not.toHaveProperty("startValue");
      expect(entry).not.toHaveProperty("endValue");
    }
  });

  test("seeds only the two X controls without mutating the input window", () => {
    const window: readonly [number, number] = [-5, 10];
    const zoom = visScatterDataZoom(20, window);
    expect(zoom[0]).toMatchObject({ startValue: -5, endValue: 10 });
    expect(zoom[1]).not.toHaveProperty("startValue");
    expect(zoom[1]).not.toHaveProperty("endValue");
    expect(zoom[2]).toMatchObject({ startValue: -5, endValue: 10, height: 20 });
    expect(window).toEqual([-5, 10]);
  });

  test("composes with withoutInitialXWindow across seeded X and unseeded Y controls", () => {
    const option = { dataZoom: visScatterDataZoom(20, [-5, 10]) };
    const stripped = withoutInitialXWindow(option);

    expect(stripped.dataZoom[0]).not.toHaveProperty("startValue");
    expect(stripped.dataZoom[0]).not.toHaveProperty("endValue");
    expect(stripped.dataZoom[1]).toBe(option.dataZoom[1]);
    expect(stripped.dataZoom[1]).toMatchObject({ yAxisIndex: 0 });
    expect(stripped.dataZoom[2]).not.toHaveProperty("startValue");
    expect(stripped.dataZoom[2]).not.toHaveProperty("endValue");
    expect(option.dataZoom[0]).toMatchObject({ startValue: -5, endValue: 10 });
    expect(option.dataZoom[2]).toMatchObject({ startValue: -5, endValue: 10 });
  });

  test("returns fresh zoom arrays and entries on every call", () => {
    const first = visScatterDataZoom(18, [-2, 2]);
    const second = visScatterDataZoom(18, [-2, 2]);
    expect(second).not.toBe(first);
    expect(second[0]).not.toBe(first[0]);
    expect(second[1]).not.toBe(first[1]);
    expect(second[2]).not.toBe(first[2]);
  });
});
