// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  CHART_CROSSHAIR,
  CHART_LIGHT_BG,
  CHART_LIGHT_OVERLAY,
  MONO,
  TOOLTIP_BG,
  TOOLTIP_BORDER,
  TOOLTIP_LIGHT_BG,
  TOOLTIP_TEXT,
} from "@/ui/palette";
import { typeSize } from "@/ui/typography";
import { chartTooltip } from "./tooltip";

type Dict = Record<string, any>;

const asDict = (value: unknown): Dict => value as Dict;

const LIGHT_TOKENS = [
  TOOLTIP_LIGHT_BG,
  CHART_LIGHT_BG,
  CHART_LIGHT_OVERLAY,
  "#fff",
  "#ffffff",
  "rgba(255, 255, 255",
  "white",
];

describe("chartTooltip", () => {
  it.each(["item", "axis"] as const)("uses the dark surface and ink for %s triggers", (trigger) => {
    const tip = chartTooltip(trigger);
    expect(tip.trigger).toBe(trigger);
    expect(tip.confine).toBe(true);
    expect(tip.backgroundColor).toBe(TOOLTIP_BG);
    expect(tip.borderColor).toBe(TOOLTIP_BORDER);
    expect(tip.borderWidth).toBe(1);

    const text = asDict(tip.textStyle);
    expect(text.color).toBe(TOOLTIP_TEXT);
    expect(text.fontFamily).toBe(MONO);
    expect(text.fontSize).toBe(typeSize("micro"));
    expect(text.fontSize).toBeGreaterThanOrEqual(12);
  });

  it("adds the shared crosshair only for axis triggers", () => {
    expect(asDict(asDict(chartTooltip("axis").axisPointer).lineStyle).color).toBe(CHART_CROSSHAIR);
    expect(chartTooltip("item").axisPointer).toBeUndefined();
  });

  it.each(["item", "axis"] as const)("reapplies the dark keys over hostile extra for %s", (trigger) => {
    const tip = chartTooltip(trigger, undefined, {
      backgroundColor: "#fff",
      borderColor: TOOLTIP_LIGHT_BG,
      textStyle: { color: "#fff" },
      confine: false,
      borderWidth: 0,
    });
    expect(tip.backgroundColor).toBe(TOOLTIP_BG);
    expect(tip.borderColor).toBe(TOOLTIP_BORDER);
    expect(tip.borderWidth).toBe(1);
    expect(asDict(tip.textStyle).color).toBe(TOOLTIP_TEXT);
    expect(tip.confine).toBe(true);
  });

  it("keeps valueFormatter, position, extraCssText, custom axisPointer and formatter", () => {
    const formatter = (params: { name: string }) => params.name;
    const valueFormatter = (value: number) => `${value.toFixed(1)}%`;
    const position = ["10%", "20%"];
    const extraCssText = "box-shadow: none";
    const tip = chartTooltip("axis", formatter, {
      valueFormatter,
      position,
      extraCssText,
      axisPointer: { type: "shadow", label: { formatter: "custom" } },
    });

    expect(tip.formatter).toBe(formatter);
    expect(tip.valueFormatter).toBe(valueFormatter);
    expect(tip.position).toBe(position);
    expect(tip.extraCssText).toBe(extraCssText);
    expect(asDict(tip.axisPointer)).toMatchObject({ type: "shadow", label: { formatter: "custom" } });
    expect(asDict(tip.axisPointer).lineStyle).toBeUndefined();
  });

  it("never returns a white or legacy light token", () => {
    for (const trigger of ["item", "axis"] as const) {
      const tips = [
        chartTooltip(trigger),
        chartTooltip(trigger, undefined, {
          backgroundColor: "#fff",
          borderColor: TOOLTIP_LIGHT_BG,
          textStyle: { color: "#fff" },
        }),
      ];
      for (const tip of tips) {
        const serialized = JSON.stringify(tip).toLowerCase();
        for (const token of LIGHT_TOKENS) {
          expect(serialized, `${trigger} leaked ${token}`).not.toContain(token.toLowerCase());
        }
      }
    }
  });
});
