// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createEffect, createSignal } from "solid-js";
import * as palette from "@/ui/palette";
import { sp } from "@/ui/layout/spacing";

const captured = vi.hoisted(() => ({
  option: undefined as any,
  optionKey: undefined as string | undefined,
  style: undefined as Record<string, unknown> | undefined,
  headerGap: undefined as unknown,
}));

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  const ui = mockSolidUi();
  return {
    ...ui,
    typeSize,
    Box: (props: any) => {
      if (String(props.className ?? "").includes("iv-skew-header")) captured.headerGap = props.gap;
      return ui.Box(props);
    },
  };
});

vi.mock("../../charts/EChartsHost", () => ({
  EChartsHost: (props: any) => {
    // Track the props like the real host does, so a parent update is visible.
    createEffect(() => {
      captured.option = props.option();
      captured.optionKey = props.optionKey;
      captured.style = props.style;
    });
    return <div data-testid={props["data-testid"]} />;
  },
}));

import { IVSkewChart } from "./IVSkewChart";

function stubWidth(width: number) {
  vi.stubGlobal("matchMedia", ((query: string) => {
    const max = /max-width:\s*(\d+)px/.exec(query);
    return {
      matches: max ? width <= Number(max[1]) : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList;
  }) as typeof window.matchMedia);
}

const rows = [
  { strike: 23900, ce: { option_greeks: { iv: 18, delta: 0.6 } }, pe: { option_greeks: { iv: 20, delta: -0.4 } } },
  { strike: 24000, ce: { option_greeks: { iv: 17, delta: 0.5 } }, pe: { option_greeks: { iv: 19, delta: -0.5 } } },
];

function renderChart(width: number) {
  stubWidth(width);
  captured.option = undefined;
  captured.style = undefined;
  captured.headerGap = undefined;
  const result = render(() => <IVSkewChart strikeMatrix={rows} spotPrice={23950} />);
  expect(screen.getByTestId("options-iv-skew-chart-canvas")).toBeInTheDocument();
  expect(captured.option).toBeDefined();
  return result;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("IVSkewChart option", () => {
  it("colors the legend swatches with the same colour as each series line", () => {
    renderChart(1600);
    const series = captured.option.series;
    expect(series.map((s: any) => s.name)).toEqual(["Call OTM IV", "Put OTM IV"]);
    for (const s of series) {
      expect(s.itemStyle?.color).toBe(s.lineStyle.color);
    }
    expect(series[0].lineStyle.color).toBe(palette.CHART_SERIES[0]);
    expect(series[1].lineStyle.color).toBe(palette.CHART_SERIES[1]);
    expect(captured.option.grid.bottom).toBeGreaterThanOrEqual(40);
  });

  it("keeps strike ticks clear of the legend at 390 without hiding them", () => {
    renderChart(390);
    expect(captured.option.grid.bottom).toBeGreaterThanOrEqual(40);
    expect(captured.option.xAxis.axisLabel.show).not.toBe(false);
    expect(captured.option.legend.bottom).toBe(0);
  });

  it("uses a taller flexible plot instead of a fixed 148px chart", () => {
    renderChart(1600);
    expect(captured.style?.height).toBeUndefined();
    expect(Number.parseFloat(String(captured.style?.["min-height"]))).toBeGreaterThanOrEqual(200);
    expect(captured.style?.flex).toBeDefined();
  });

  it("never emits a single-point symbol:none series that paints no ink", () => {
    renderChart(1600);
    // This local ladder deliberately leaves exactly one OTM point per side:
    // that shape used to vanish completely with symbol:"none".
    expect(
      captured.option.series.map((s: any) => s.data.filter((v: any) => v != null).length),
    ).toEqual([1, 1]);
    for (const s of captured.option.series) {
      const nonNull = (s.data as Array<number | null>).filter((v) => v != null).length;
      expect(
        s.symbol !== "none" || nonNull >= 2,
        `${s.name}: symbol:none with <2 points renders an invisible series`,
      ).toBe(true);
      expect(s.symbol, `${s.name} needs a visible marker fallback`).toBe("circle");
      expect(s.symbolSize).toBeGreaterThan(0);
    }
  });

  it("separates the header title and subtitle with a named gap, never the 1px token", () => {
    renderChart(1600);
    const gap = sp(captured.headerGap);
    expect(
      gap,
      `header gap ${JSON.stringify(captured.headerGap)} must use a named spacing token`,
    ).toBeDefined();
    expect(
      Number.parseFloat(gap!),
      `header gap ${JSON.stringify(captured.headerGap)} -> ${gap} fuses title and subtitle`,
    ).toBeGreaterThanOrEqual(8);
  });

  it("keys the paint by displayed content, not by the chain array identity", () => {
    stubWidth(1600);
    const [matrix, setMatrix] = createSignal(rows);
    render(() => <IVSkewChart strikeMatrix={matrix()} spotPrice={23950} />);
    const firstKey = captured.optionKey;
    expect(firstKey).toBeDefined();

    // A poll re-delivers fresh row objects with the same quotes: no repaint.
    setMatrix(rows.map((row) => ({ strike: row.strike, ce: { ...row.ce }, pe: { ...row.pe } })));
    expect(captured.optionKey).toBe(firstKey);

    // A real IV move must move the key.
    setMatrix([
      rows[0],
      { strike: rows[1].strike, ce: { option_greeks: { iv: 25, delta: 0.5 } }, pe: rows[1].pe },
    ]);
    expect(captured.optionKey).not.toBe(firstKey);
  });

  it("labels each wing directly so the series do not rely on legend colour alone", () => {
    renderChart(1600);
    for (const series of captured.option.series) {
      const label = series.markPoint?.label;
      expect(label?.show, `${series.name} needs a visible wing caption`).toBe(true);
      const text = typeof label?.formatter === "string" ? label.formatter.trim() : "";
      expect(text, `${series.name} needs a non-empty direct label`).not.toBe("");
      // The caption is anchored on a real quote: endLabel instead produced
      // translate(<x> NaN) on the null gaps and a console error in the frame.
      const data = series.data as Array<number | null>;
      const nonNull = data.filter((v) => v != null) as number[];
      expect(nonNull.length, `${series.name} needs a captioned quote`).toBeGreaterThan(0);
      const [index, iv] = series.markPoint.data[0].coord;
      expect(iv).toBe(nonNull[nonNull.length - 1]);
      // category axes parse numeric coords as ordinal indices
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(captured.option.xAxis.data.length);
    }
    expect(captured.option.series.map((s: any) => s.markPoint.label.formatter)).toEqual(["CE", "PE"]);
  });
});
