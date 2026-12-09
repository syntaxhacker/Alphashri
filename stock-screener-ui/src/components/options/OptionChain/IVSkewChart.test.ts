import { describe, expect, test } from "vitest";
import {
  CHART_CROSSHAIR,
  MONO,
  TOOLTIP_BG,
  TOOLTIP_BORDER,
  TOOLTIP_LIGHT_BG,
  TOOLTIP_TEXT,
} from "@/ui/palette";
import { typeSize } from "@/ui/typography";
import {
  IV_SKEW_GRID_BOTTOM_NARROW,
  IV_SKEW_GRID_BOTTOM_WIDE,
  buildIvSkewOption,
  buildSmileSeries,
} from "./IVSkewChart";

function row(strike: number, ceIv: number | null, peIv: number | null) {
  return {
    strike,
    ce: { option_greeks: { iv: ceIv, delta: 0.5 }, market_data: { oi: 100 } },
    pe: { option_greeks: { iv: peIv, delta: -0.5 }, market_data: { oi: 100 } },
  };
}

describe("buildSmileSeries", () => {
  test("keeps CE and PE as separate OTM series with no shared values", () => {
    // CE at 24000 is ITM and PE at 25000 is ITM; only the OTM leg survives.
    const series = buildSmileSeries([row(24000, 22, 14), row(25000, 16, 25)], 24500);

    expect(series.strikes).toEqual([24000, 25000]);
    expect(series.ce).toEqual([null, 16]);
    expect(series.pe).toEqual([14, null]);
  });

  test("never zero-fills a missing iv", () => {
    const series = buildSmileSeries(
      [row(25000, null, 25), row(24000, 22, null), row(25500, 17, null), row(23500, null, 12)],
      24500,
    );
    // Strikes with no OTM quote on either side are absent, not plotted as 0.
    expect(series.strikes).toEqual([23500, 25500]);
    expect(series.ce).toEqual([null, 17]);
    expect(series.pe).toEqual([12, null]);
    expect([...series.ce, ...series.pe].every((v) => v == null || v > 0)).toBe(true);
    expect([...series.ce, ...series.pe]).not.toContain(0);
  });

  test("a missing quote stays null instead of borrowing the other side's iv", () => {
    const onlyCall = buildSmileSeries([row(25000, 18, null)], 24500);
    expect(onlyCall.ce).toEqual([18]);
    expect(onlyCall.pe).toEqual([null]);

    const onlyPut = buildSmileSeries([row(24000, null, 13)], 24500);
    expect(onlyPut.ce).toEqual([null]);
    expect(onlyPut.pe).toEqual([13]);
  });

  test("returns no points when spot is unknown", () => {
    const series = buildSmileSeries([row(25000, 18, 13)], null);
    expect(series).toEqual({ strikes: [], ce: [], pe: [] });
  });

  test("drops non-finite and non-positive ivs but keeps valid OTM quotes", () => {
    const series = buildSmileSeries(
      [row(25000, Number.NaN, 12), row(24000, 20, Number.NaN), row(26000, 18, 10)],
      24500,
    );
    expect(series.strikes).toEqual([26000]);
    expect(series.ce).toEqual([18]);
    expect(series.pe).toEqual([null]);
  });
});

describe("IV skew legend band", () => {
  const smile = buildSmileSeries([row(23900, 20, null), row(24000, null, 16)], 24000);

  type Band = {
    legend: { bottom: number };
    grid: { bottom: number };
    xAxis: { axisLabel: { fontSize: number } };
  };

  test("the named insets pin the evidence-captured geometry", () => {
    expect(IV_SKEW_GRID_BOTTOM_NARROW).toBe(48);
    expect(IV_SKEW_GRID_BOTTOM_WIDE).toBe(40);
  });

  for (const [label, narrow, pixels] of [
    ["narrow", true, 48],
    ["wide", false, 40],
  ] as const) {
    test(`${label} keeps a legend band that strike ticks cannot overprint`, () => {
      const option = buildIvSkewOption(smile, true, narrow) as Band;

      expect(option.legend.bottom).toBe(0);
      // 25px put the micro-size strikes on the same rows as the legend text at
      // 390px; the band must clear the tick height plus a real gap at both widths.
      // micro = 12px, so 40/48 leave 28/36px — the geometry the evidence used.
      expect(option.grid.bottom).toBe(pixels);
      expect(option.grid.bottom - option.xAxis.axisLabel.fontSize).toBeGreaterThanOrEqual(28);
    });
  }
});

describe("IV skew strike ticks", () => {
  test("strike labels hide overlaps instead of colliding at narrow widths", () => {
    const smile = buildSmileSeries([row(23900, 20, null), row(24000, null, 16)], 24000);
    for (const narrow of [false, true]) {
      const option = buildIvSkewOption(smile, true, narrow) as { xAxis: { axisLabel: { hideOverlap?: boolean } } };
      expect(option.xAxis.axisLabel.hideOverlap, `narrow=${narrow}`).toBe(true);
    }
  });
});

describe("IV skew tooltip", () => {
  const smile = buildSmileSeries([row(23900, 20, null), row(24000, null, 16)], 24000);

  test("uses the shared always-dark tooltip in both theme branches", () => {
    for (const isDark of [false, true]) {
      const tooltip = (buildIvSkewOption(smile, isDark, false) as { tooltip: Record<string, any> })
        .tooltip;

      expect(tooltip.trigger).toBe("axis");
      expect(tooltip.backgroundColor).toBe(TOOLTIP_BG);
      expect(tooltip.borderColor).toBe(TOOLTIP_BORDER);
      expect(tooltip.borderWidth).toBe(1);
      expect(tooltip.confine).toBe(true);
      expect(tooltip.textStyle).toEqual({
        color: TOOLTIP_TEXT,
        fontFamily: MONO,
        fontSize: typeSize("micro"),
      });
      expect(tooltip.axisPointer.lineStyle.color).toBe(CHART_CROSSHAIR);
      expect(JSON.stringify(tooltip).toLowerCase()).not.toContain(
        TOOLTIP_LIGHT_BG.toLowerCase(),
      );
    }
  });

  test("keeps the two-series hover payload in the shared formatter", () => {
    const tooltip = (buildIvSkewOption(smile, false, false) as { tooltip: Record<string, any> })
      .tooltip;

    expect(
      tooltip.formatter([
        { seriesName: "Call OTM IV", value: 18.24, axisValue: 24000 },
        { seriesName: "Put OTM IV", value: null, axisValue: 24000 },
      ]),
    ).toBe("Strike: 24000<br/>Call OTM IV: 18.2%");
    expect(tooltip.formatter({ seriesName: "Put OTM IV", value: 16, name: 23900 })).toBe(
      "Strike: 23900<br/>Put OTM IV: 16.0%",
    );
  });
});
