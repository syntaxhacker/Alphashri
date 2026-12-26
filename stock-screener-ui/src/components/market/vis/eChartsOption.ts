import { alpha, VIZ_GRID, VIZ_MUTED, VIZ_PANEL, VIZ_TEXT } from "@/ui/palette";
import { typeSize } from "@/ui/typography";

/** Shared Market Vis axis ink. Each call returns fresh objects for ECharts. */
export function visAxisLabel() {
  return { color: VIZ_MUTED, fontSize: typeSize("micro") };
}

export function visAxisLine() {
  return { lineStyle: { color: VIZ_GRID } };
}

export function visSplitLine() {
  return { show: true, lineStyle: { color: VIZ_GRID, type: "dashed" as const } };
}

/** Common grid chrome; measurements remain local to each visualization. */
export function visGrid(left: number, right: number, bottom: number) {
  return { left, right, top: 24, bottom, containLabel: true };
}

/** Static item-tooltip chrome; the caller owns its formatter and data contract. */
export function visTooltipChrome() {
  return {
    trigger: "item" as const,
    backgroundColor: VIZ_PANEL,
    borderColor: VIZ_GRID,
    textStyle: { color: VIZ_TEXT, fontSize: typeSize("micro") },
  };
}

/** Shared restore-only toolbox used by the scatter visualizations. */
export function visRestoreToolbox() {
  return {
    right: 8,
    top: 2,
    itemSize: 14,
    itemGap: 6,
    feature: {
      restore: {
        title: "Reset view",
        iconStyle: { borderColor: VIZ_MUTED },
      },
    },
  };
}

/**
 * Inside X/Y zoom plus the X slider shared by the scatter plots. A seed is
 * added only when supplied: unseeded charts must not acquire undefined keys.
 */
export function visScatterDataZoom(
  sliderHeight: number,
  xWindow?: readonly [number, number],
) {
  const seed = xWindow ? { startValue: xWindow[0], endValue: xWindow[1] } : {};
  return [
    {
      type: "inside" as const,
      xAxisIndex: 0,
      ...seed,
      zoomOnMouseWheel: true,
      moveOnMouseMove: true,
      moveOnMouseWheel: false,
      preventDefaultMouseMove: true,
    },
    {
      type: "inside" as const,
      yAxisIndex: 0,
      zoomOnMouseWheel: true,
      moveOnMouseMove: true,
      moveOnMouseWheel: false,
      preventDefaultMouseMove: true,
    },
    {
      type: "slider" as const,
      xAxisIndex: 0,
      ...seed,
      height: sliderHeight,
      bottom: 6,
      showDetail: false,
      brushSelect: false,
      borderColor: VIZ_GRID,
      fillerColor: alpha(VIZ_MUTED, 0.15),
      handleStyle: { color: VIZ_MUTED, borderColor: VIZ_GRID },
      textStyle: { color: VIZ_MUTED, fontSize: typeSize("micro") },
    },
  ];
}
