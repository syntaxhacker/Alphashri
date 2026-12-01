/**
 * The one always-dark ECharts tooltip fragment.
 *
 * ECharts 6 paints a white popover when `backgroundColor` is omitted, and the
 * legacy light-mode branches made several charts white on the dark canvas. This
 * helper is the single replacement: every consumer gets the raised dark surface
 * and micro monospace ink regardless of the app's theme state.
 */

import {
  CHART_CROSSHAIR,
  MONO,
  TOOLTIP_BG,
  TOOLTIP_BORDER,
  TOOLTIP_TEXT,
} from "@/ui/palette";
import { typeSize } from "@/ui/typography";

/**
 * `extra` carries per-chart keys (`valueFormatter`, `position`, `extraCssText`,
 * a custom `axisPointer`, …), but the dark keys are applied last so no caller
 * can reintroduce a light popover by spreading over the result.
 */
export function chartTooltip<T = unknown>(
  trigger: "item" | "axis",
  formatter?: (params: T) => string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    trigger,
    ...(trigger === "axis"
      ? { axisPointer: { type: "line", lineStyle: { color: CHART_CROSSHAIR } } }
      : {}),
    ...extra,
    ...(formatter ? { formatter } : {}),
    backgroundColor: TOOLTIP_BG,
    borderColor: TOOLTIP_BORDER,
    borderWidth: 1,
    textStyle: {
      color: TOOLTIP_TEXT,
      fontFamily: MONO,
      fontSize: typeSize("micro"),
    },
    confine: true,
  };
}
