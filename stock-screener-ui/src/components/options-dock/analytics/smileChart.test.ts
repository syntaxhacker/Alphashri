import { describe, expect, test } from "vitest";
import * as palette from "@/ui/palette";
import { buildSmileOption, formatVp, wingAnnotation } from "./smileChart";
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

  test("line series carry no CALLS/PUTS end labels — the caption legend names them", () => {
    const option = buildSmileOption({
      ce: [point(24000, 14, 0.5), point(24500, 16, 0.25)],
      pe: [point(23500, 15, -0.25), point(24000, 14, -0.5)],
      spot: 24000,
      legStrikes: [],
      pain: 24000,
      callWing: null,
      putWing: null,
      ink: palette.TEXT,
    }) as {
      series: Array<{ name?: string; endLabel?: unknown }>;
    };

    // The puts line ends at ATM/spot, where the merged level label sits:
    // an end label there garbles the SPOT/MAX PAIN stack. Both series drop it.
    const lines = option.series.filter(
      (series) => series.name === "Calls" || series.name === "Puts",
    );
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line.endLabel).toBeUndefined();
      expect("endLabel" in line).toBe(false);
    }
  });

  type LevelItem = {
    name?: string;
    value?: [number, number];
    label?: { color?: string; position?: string; offset?: [number, number] };
  };
  const levelsOf = (option: {
    series: Array<{
      name?: string;
      label?: { backgroundColor?: string; padding?: [number, number] };
      data?: LevelItem[];
    }>;
  }) => {
    const levels = option.series.find((series) => series.name === "Levels")!;
    return { series: levels, byName: new Map((levels.data ?? []).map((item) => [item.name, item])) };
  };
  // Quoted span 23500–24500 (1000) so strike gaps read as plain percentages.
  const spanPoints = {
    ce: [point(24050, 14, 0.5), point(24500, 16, 0.25)],
    pe: [point(23500, 15, -0.25), point(23950, 14, -0.5)],
  };

  test("tight SPOT·ATM + MAX PAIN cluster fans labels off one row — glyphs and guides unmoved", () => {
    const option = buildSmileOption({
      ...spanPoints,
      spot: 24000,
      legStrikes: [],
      pain: 24040,
      callWing: null,
      putWing: null,
      ink: palette.TEXT,
      atmStrike: 24000,
    }) as Parameters<typeof levelsOf>[0] & {
      series: Array<{ name?: string; markLine?: { data?: Array<{ xAxis: number }> } }>;
    };
    const { series, byName } = levelsOf(option);

    // Merged SPOT·ATM sits 40 strikes (4% of span) left of max pain: centred
    // "bottom" labels for both would stack into one band at the same row.
    expect(series.data).toHaveLength(2);
    expect(byName.get("SPOT · ATM")!.label).toMatchObject({ position: "left", offset: [0, -4] });
    expect(byName.get("MAX PAIN")!.label).toMatchObject({ position: "right", offset: [0, 10] });
    expect(byName.get("SPOT · ATM")!.label!.position).not.toBe(
      byName.get("MAX PAIN")!.label!.position,
    );
    // Halos inherit from the series label; glyphs/lines keep their strikes.
    expect(series.label).toMatchObject({ backgroundColor: palette.SURFACE, padding: [0, 1] });
    expect(byName.get("SPOT · ATM")!.value).toEqual([24000, 14]);
    expect(byName.get("MAX PAIN")!.value).toEqual([24040, 14]);
    const marks = option.series.find((entry) => entry.name === "marks")!;
    expect(marks.markLine!.data!.map((mark) => mark.xAxis)).toEqual([24000, 24040]);
  });

  test("three tight level markers (float spot, ATM strike, max pain) each get a distinct label placement", () => {
    const option = buildSmileOption({
      ...spanPoints,
      spot: 24012,
      legStrikes: [],
      pain: 24030,
      callWing: null,
      putWing: null,
      ink: palette.TEXT,
      atmStrike: 24000,
    }) as Parameters<typeof levelsOf>[0];
    const { byName } = levelsOf(option);

    // x-order ATM 24000 < SPOT 24012 < MAX PAIN 24030 — every gap ≤6% of span.
    expect(byName.get("ATM")!.label).toMatchObject({ position: "left", offset: [0, -4] });
    expect(byName.get("SPOT")!.label).toMatchObject({ position: "bottom", offset: [0, 8] });
    expect(byName.get("MAX PAIN")!.label).toMatchObject({ position: "right", offset: [0, 10] });
    const placements = ["ATM", "SPOT", "MAX PAIN"].map((name) =>
      JSON.stringify(byName.get(name)!.label),
    );
    expect(new Set(placements).size).toBe(3);
    // ATM text stays readable as its own named marker (never merged away).
    expect(byName.get("ATM")!.value).toEqual([24000, 14]);
  });

  test("well-separated levels keep the centred bottom label (no per-point placement)", () => {
    const option = buildSmileOption({
      ...spanPoints,
      spot: 24000,
      legStrikes: [],
      pain: 24400,
      callWing: null,
      putWing: null,
      ink: palette.TEXT,
      atmStrike: 24000,
    }) as Parameters<typeof levelsOf>[0];
    const { byName } = levelsOf(option);

    for (const item of byName.values()) {
      expect(item.label!.position).toBeUndefined();
      expect(item.label!.offset).toBeUndefined();
    }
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

describe("formatVp signed-zero normalization", () => {
  test("a value that rounds to zero at 1dp renders unsigned 0.0 vp from either side", () => {
    expect(formatVp(-0.04)).toBe("0.0 vp");
    expect(formatVp(0.04)).toBe("0.0 vp");
    expect(formatVp(0)).toBe("0.0 vp");
    expect(formatVp(-0)).toBe("0.0 vp");
  });

  test("a value that rounds away from zero keeps its sign (and plus for positives)", () => {
    expect(formatVp(-0.06)).toBe("-0.1 vp");
    expect(formatVp(-0.84)).toBe("-0.8 vp");
    expect(formatVp(1.25)).toBe("+1.3 vp");
  });

  test("missing values keep the dash", () => {
    expect(formatVp(null)).toBe("—");
    expect(formatVp(undefined)).toBe("—");
    expect(formatVp(Number.NaN)).toBe("—");
  });

  // The verdict/numeral come from the backend rr25 argument (mirroring the
  // leg gaps here: 12.96−13.0 and 12.94−13.0); the legs only name the wings.
  test("wingAnnotation keeps PUTS RICH on a −0.04 gap but drops the minus from 0.0 vp", () => {
    const put = { strike: 95, iv: 13, delta: -0.25 };
    expect(wingAnnotation({ strike: 105, iv: 12.96, delta: 0.25 }, put, -0.04)).toBe(
      "25Δ wings: put 13.0 · call 13.0 → PUTS RICH 0.0 vp",
    );
    expect(wingAnnotation({ strike: 105, iv: 12.94, delta: 0.25 }, put, -0.06)).toContain(
      "PUTS RICH -0.1 vp",
    );
  });

  test("tooltip % from spot renders unsigned 0.0% at (rounded) spot", () => {
    const option = buildSmileOption({
      ce: [point(10000, 12, 0.5)],
      pe: [point(10000, 12, -0.5)],
      spot: 10000,
      legStrikes: [],
      pain: null,
      callWing: null,
      putWing: null,
      ink: palette.TEXT,
    }) as { tooltip?: { formatter?: (raw: unknown) => string } };
    const formatter = option.tooltip!.formatter!;
    const atSpot = formatter([{ seriesName: "Calls", value: [10000, 12] }]);
    const justBelow = formatter([{ seriesName: "Puts", value: [9999.6, 12] }]);
    expect(atSpot).toContain("0.0% from spot");
    expect(atSpot).not.toContain("+0.0%");
    expect(justBelow).toContain("0.0% from spot");
    expect(justBelow).not.toContain("-0.0%");
  });
});
