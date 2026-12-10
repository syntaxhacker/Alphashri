// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import type { AnalyticsExpiry, OptionsAnalytics } from "@/api/optionsAnalytics";
import { SURFACE_MAX_STRIKES } from "@/config/optionsAnalytics";
import { surfaceGrid } from "@/utils/optionsAnalyticsMath";
import { contrastRatio } from "@/utils/contrast";

const chartStub = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() };
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({ init: vi.fn(() => chartStub) })),
}));

import { SurfacePanel } from "./SurfacePanel";
import {
  buildSurfaceOption,
  categoryAxisInterval,
  frontHasQuotes,
  missingCellTooltip,
  selectedRowIndex,
  surfaceChartCells,
} from "./surfaceChart";

function expiry(date: string, dte: number, rows: [number, number][]): AnalyticsExpiry {
  return {
    date,
    dte,
    atmIv: null,
    rr25: null,
    bf25: null,
    slope: null,
    fitR2: null,
    points: rows.map(([strike, iv]) => ({ strike, iv, delta: 0.3, oi: 100, moneyness: null })),
  };
}

function analytics(expiries: AnalyticsExpiry[]): OptionsAnalytics {
  return {
    symbol: "NIFTY",
    spot: 100,
    asOf: null,
    quotesLive: true,
    expiries,
    term: [],
    surface: { strikes: [], expiries: [], iv: [], missing: [] },
    levels: {
      callWall: null,
      putWall: null,
      maxPain: null,
      gex: { support: null, resistance: null, fuelUp: null, fuelDown: null },
    },
    probability: {
      model: null,
      flatPop: null,
      skewPop: null,
      expectedPnl: null,
      sigma: null,
      density: [],
      quantiles: { p05: null, p25: null, p50: null, p75: null, p95: null },
      cone: [],
    },
    warnings: [],
  };
}

const data = () =>
  analytics([
    expiry("2026-11-19", 3, [
      [100, 12],
      [105, 12.5],
      [110, 13],
      [115, 13.5],
    ]),
    expiry("2026-11-26", 10, [
      [100, 11],
      [105, 11.6],
      // 121 is more than one tick from 115, so that intersection stays empty.
      [121, 12],
    ]),
  ]);

/** Front expiry has strikes but no usable IV; the back expiry is fully quoted. */
const noFrontData = (): OptionsAnalytics => ({
  ...analytics([]),
  expiries: [
    {
      ...expiry("2026-11-19", 3, []),
      points: [
        { strike: 100, iv: null, delta: null, oi: null, moneyness: null },
        { strike: 105, iv: null, delta: null, oi: null, moneyness: null },
      ],
    },
    expiry("2026-11-26", 10, [
      [100, 11],
      [105, 11.6],
    ]),
  ],
});

type Series = {
  name?: string;
  data?: unknown[];
  label?: { backgroundColor?: string; color?: string };
  itemStyle?: { color?: string; decal?: unknown };
  markLine?: { data?: any[]; z?: number };
  markArea?: { data?: any[]; label?: { formatter?: string } };
};
type AxisLabel = {
  fontSize?: number;
  interval?: number | "auto";
  hideOverlap?: boolean;
  rotate?: number;
};
type Option = {
  grid?: { containLabel?: boolean; left?: number; right?: number; top?: number; bottom?: number };
  series?: Series[];
  visualMap?: {
    itemWidth?: number;
    itemHeight?: number;
    orient?: string;
    top?: number;
    bottom?: number;
    inRange?: { color?: string[] };
    text?: string[];
    textStyle?: { fontSize?: number };
    series?: number[];
  };
  xAxis?: { name?: string; axisLabel?: AxisLabel };
  yAxis?: { name?: string; axisLabel?: AxisLabel };
};
const option = (): Option => (chartStub.setOption.mock.calls.at(-1)?.[0] ?? {}) as Option;

afterEach(() => {
  cleanup();
  chartStub.setOption.mockClear();
  chartStub.dispose.mockClear();
});

describe("surfaceChart lattice helpers", () => {
  test("splits the full lattice into quoted and missing cells", () => {
    const grid = surfaceGrid(data(), SURFACE_MAX_STRIKES);
    const cells = surfaceChartCells(grid);

    // Front 4 + back 3 quoted; the back 115 intersection is the one hole.
    expect(cells.quotes).toHaveLength(7);
    expect(cells.missing).toHaveLength(grid.total - grid.coverage);
    expect(cells.missing).toHaveLength(1);
    expect(cells.missing[0]).toMatchObject({ expiry: "2026-11-26", strike: 115, x: 3, y: 1 });
  });

  test("returns the selected expiry index, or null when absent", () => {
    const grid = surfaceGrid(data(), SURFACE_MAX_STRIKES);
    expect(selectedRowIndex(grid, "2026-11-19")).toBe(0);
    expect(selectedRowIndex(grid, "2026-11-26")).toBe(1);
    expect(selectedRowIndex(grid, "2026-11-01")).toBeNull();
    expect(selectedRowIndex(grid, null)).toBeNull();
  });

  test("detects whether the front expiry has any quotes", () => {
    expect(frontHasQuotes(surfaceGrid(data(), SURFACE_MAX_STRIKES))).toBe(true);
    expect(frontHasQuotes(surfaceGrid(noFrontData(), SURFACE_MAX_STRIKES))).toBe(false);
  });

  test("formats a missing-cell tooltip without claiming a zero IV", () => {
    expect(missingCellTooltip("2026-12-29", 3000)).toBe("No valid IV quote · 29 DEC 3,000");
  });
});

describe("surfaceChart option builder — legibility", () => {
  const build = (source = data()) => {
    const grid = surfaceGrid(source, SURFACE_MAX_STRIKES);
    return buildSurfaceOption({ grid, atmStrike: 100, selectedRow: 0, ink: "#c8ccd4" });
  };

  test("categoryAxisInterval keeps 21 strikes to seven labels", () => {
    expect(categoryAxisInterval(21)).toBe(2);
    expect(categoryAxisInterval(6)).toBe(0);
    expect(categoryAxisInterval(1)).toBe(0);
    expect(categoryAxisInterval(70)).toBe(9);
  });

  test("uses 10px ticks, containLabel and an explicit strike interval", () => {
    const option = build() as Option;
    expect(option.grid!.containLabel).toBe(true);
    expect(option.xAxis!.axisLabel!.fontSize).toBeGreaterThanOrEqual(10);
    expect(option.yAxis!.axisLabel!.fontSize).toBeGreaterThanOrEqual(10);
    expect(option.yAxis!.axisLabel!.interval).toBe("auto");
    expect(option.yAxis!.axisLabel!.hideOverlap).toBe(true);
    // Four strikes fit without thinning; 21 would step by two.
    expect(option.xAxis!.axisLabel!.interval).toBe(categoryAxisInterval(4));
    expect(option.xAxis!.axisLabel!.rotate).toBe(0);
  });

  test("keeps the ATM mark label inside the plot", () => {
    const option = build() as Option;
    const marks = option.series!.find((series) => series.name === "marks")!;
    const atm = marks.markLine!.data!.find((mark) => mark.label?.formatter === "ATM")!;
    expect(atm.label.position).toBe("insideEndTop");
    expect(atm.label.fontSize).toBeGreaterThanOrEqual(10);
  });

  test("draws the ATM line as a two-tone halo readable over light and dark cells", () => {
    const option = build() as Option;
    const marks = option.series!.find((series) => series.name === "marks")!;
    const markData = marks.markLine!.data!;
    // Wide dark underlay + light dash over it: PRIMARY alone vanished over the
    // light orange end (1.11–2.04:1), so neither tone may be PRIMARY.
    expect(markData).toHaveLength(2);
    const [underlay, dash] = markData;
    expect(underlay.xAxis).toBe("100");
    expect(underlay.lineStyle.color).toBe(palette.SURFACE);
    expect(underlay.lineStyle.type).toBe("solid");
    expect(underlay.lineStyle.width).toBeGreaterThan(dash.lineStyle.width);
    expect(underlay.label?.show).toBe(false);
    expect(dash.xAxis).toBe("100");
    expect(dash.lineStyle.color).toBe(palette.TEXT);
    expect(dash.lineStyle.color).not.toBe(palette.PRIMARY);
    expect(dash.lineStyle.type).toBe("dashed");
    expect(dash.label.formatter).toBe("ATM");
    // Z-order slot (ECharts 6): heatmap series z=2 with cell z2=0 and chip
    // labels lifted to z2=2; markLine defaults to z=5 (above chips, striking
    // through glyphs). Pinning markLine z=2 + item z2=1 puts the halo above
    // cells but below chips, so solid chip backings occlude the dash.
    expect(marks.markLine!.z).toBe(2);
    expect(underlay.z2).toBe(1);
    expect(dash.z2).toBe(1);

    // No ATM strike → no halo entries at all.
    const grid = surfaceGrid(data(), SURFACE_MAX_STRIKES);
    const none = buildSurfaceOption({
      grid,
      atmStrike: null,
      selectedRow: null,
      ink: "#c8ccd4",
    }) as Option;
    const noneMarks = none.series!.find((series) => series.name === "marks")!;
    expect(noneMarks.markLine!.data).toHaveLength(0);
  });

  test("paints IV chips on a solid SURFACE backing so the ATM dash hides behind glyphs", () => {
    const option = build() as Option;
    const heatmap = option.series!.find((series) => series.name === "IV")!;
    // Solid (alpha 1) SURFACE, not BG@0.72: with the halo pinned below chip
    // labels in z-order (see halo test), this backing is what occludes it.
    expect(heatmap.label!.backgroundColor).toBe(palette.SURFACE);
    expect(heatmap.label!.backgroundColor).not.toBe(palette.alpha(palette.BG, 0.72));
    // Ink on the solid backing clears AA with margin (was 10.26:1 worst over
    // the lightest cell; solid backing removes the cell from the equation).
    expect(heatmap.label!.color).toBe(palette.TEXT);
    expect(contrastRatio(palette.TEXT, palette.SURFACE)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("SurfacePanel", () => {
  test("root flex-fills its wrapper like Term/Smile so the footer pins inside", async () => {
    render(() => (
      <UIProvider>
        <SurfacePanel data={data()} selectedExpiry="2026-11-19" />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    // Without h-full the root height resolves from content and the footer
    // lands after an auto-height box — sliced at the wrapper's bottom
    // clip (M1). Term/Smile roots carry the same h-full chain.
    const root = screen.getByTestId("analytics-surface");
    expect(root.className).toContain("h-full");
    expect(root.className).toContain("min-h-0");
    expect(root.className).toContain("flex-1");
    const footer = screen.getByTestId("surface-footer");
    expect(footer.parentElement).toBe(root);
    expect(footer.className).toContain("shrink-0");
    // No fixed 24px box: cell content is ~28px (label+value lines), so a
    // fixed height clips glyphs against the wrapper's overflow-hidden.
    expect(footer.className).toContain("sm:min-h-[24px]");
    expect(footer.className).not.toContain("sm:h-[24px]");
    // ≥6px clearance below glyphs inside the panel (flush-to-edge read as
    // sliced at the panel bottom in verifier frames).
    expect(footer.className).toContain("pb-1.5");
    for (let node: HTMLElement | null = screen.getByTestId("surface-chart"); node && node !== root; ) {
      expect(node.style.height).not.toMatch(/^\d+px$/);
      node = node.parentElement as HTMLElement | null;
    }
  });

  test("draws quoted cells on the IV ramp and hatched cells off-ramp", async () => {
    render(() => (
      <UIProvider>
        <SurfacePanel data={data()} selectedExpiry="2026-11-19" />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const heatmap = option().series!.find((series) => series.name === "IV")!;
    // Present cells only: a missing intersection is never painted as a 0.
    expect(heatmap.data).toHaveLength(7);
    expect(heatmap.data!.every((cell) => (cell as number[])[2] > 0)).toBe(true);

    const missing = option().series!.find((series) => series.name === "Missing")!;
    expect(missing.data).toHaveLength(1);
    expect(missing.itemStyle!.color).toBe(palette.SURFACE_ALT);
    expect(missing.itemStyle!.decal).toBeDefined();
    // Hatch ink must clear 3:1 on SURFACE_ALT (TEXT_MUTED 5.60:1, matching
    // payoffHeatmapOption); BORDER measured only 1.19:1 and vanished.
    expect((missing.itemStyle!.decal as { color?: string }).color).toBe(palette.TEXT_MUTED);

    const visualMap = option().visualMap!;
    expect(visualMap.series).toEqual([0]);
    // A horizontal colour bar must be wider than it is tall — the old 8×56
    // geometry was a vertical strip anchored in the x-axis band.
    expect(visualMap.itemWidth).toBeGreaterThan(visualMap.itemHeight!);
    expect(visualMap.itemHeight).toBe(6);
    expect(visualMap.inRange!.color).toContain(palette.RAMP_NEUTRAL);
  });

  test("keeps the IV colour key in the DOM caption instead of over the cells", async () => {
    render(() => (
      <UIProvider>
        <SurfacePanel data={data()} selectedExpiry="2026-11-19" />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    // The ECharts bar used to print Low/High IV over the rightmost priced
    // cells; it is hidden and the caption carries the key at both viewports.
    expect(option().visualMap!.show).toBe(false);
    expect(option().visualMap!.text).toEqual(["High IV", "Low IV"]);
    expect(option().visualMap!.orient).toBe("horizontal");
    expect(option().visualMap!.top).toBe(0);
    expect(option().visualMap!.bottom).toBeUndefined();
    expect(option().visualMap!.textStyle!.fontSize).toBeGreaterThanOrEqual(10);
    expect(screen.getByTestId("surface-caption")).toHaveTextContent("low IV → high IV");

    // No canvas axis names: they would overlap the 10px tick labels.
    expect(option().xAxis!.name).toBeUndefined();
    expect(option().yAxis!.name).toBeUndefined();
  });

  test("marks the ATM column and highlights the selected expiry row with a SEL band", async () => {
    render(() => (
      <UIProvider>
        <SurfacePanel data={data()} selectedExpiry="2026-11-19" />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const marks = option().series!.find((series) => series.name === "marks")!;
    expect(marks.markLine!.data!.some((mark) => mark.xAxis === "100")).toBe(true);
    expect(marks.markArea!.data![0][0].yAxis).toBe("19 NOV");
    expect(marks.markArea!.label!.formatter).toBe("SEL");
  });

  test("omits the selection band when no expiry is selected", async () => {
    render(() => (
      <UIProvider>
        <SurfacePanel data={data()} selectedExpiry={null} />
      </UIProvider>
    ));
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const marks = option().series!.find((series) => series.name === "marks")!;
    expect(marks.markArea).toBeUndefined();
    expect(marks.markLine!.data!.some((mark) => mark.xAxis === "100")).toBe(true);
  });

  test("prints GRID/COVERAGE/FRONT ATM/25Δ RR with the new labels", async () => {
    render(() => (
      <UIProvider>
        <SurfacePanel data={data()} selectedExpiry={null} />
      </UIProvider>
    ));
    await waitFor(() => expect(screen.getByTestId("surface-metric-grid-value")).toHaveTextContent("4×2"));

    expect(screen.getByText("GRID")).toBeInTheDocument();
    expect(screen.getByText("COVERAGE")).toBeInTheDocument();
    expect(screen.getByText("FRONT ATM")).toBeInTheDocument();
    expect(screen.getByText("25Δ RR")).toBeInTheDocument();
    expect(screen.getByTestId("surface-metric-coverage-value")).toHaveTextContent("88%");
    expect(screen.getByTestId("surface-metric-ridge-value")).toHaveTextContent("12.0");
    expect(screen.getByTestId("surface-metric-skew-value")).toHaveTextContent("—");
  });

  test("shows NO FRONT QUOTES instead of a bare dash when the front has no quotes", async () => {
    render(() => (
      <UIProvider>
        <SurfacePanel data={noFrontData()} selectedExpiry={null} />
      </UIProvider>
    ));
    await waitFor(() =>
      expect(screen.getAllByText("NO FRONT QUOTES")).toHaveLength(2),
    );
    expect(screen.getByTestId("surface-metric-coverage-value")).toHaveTextContent("50%");
  });

  test("captions hatched gaps as missing rather than zero", async () => {
    render(() => (
      <UIProvider>
        <SurfacePanel data={data()} selectedExpiry={null} />
      </UIProvider>
    ));
    await waitFor(() => expect(screen.getByTestId("surface-caption")).toHaveTextContent(
      "Strikes × expiries · blank/hatched = no valid IV quote (not zero)",
    ));
    expect((screen.getByTestId("surface-caption") as HTMLElement).style.fontSize).toBe("12px");
  });

  test("shows No surface grid for an empty payload", async () => {
    render(() => (
      <UIProvider>
        <SurfacePanel data={analytics([])} selectedExpiry={null} />
      </UIProvider>
    ));
    await waitFor(() => expect(screen.getByTestId("surface-chart-empty")).toHaveTextContent("No surface grid"));
    expect(screen.getByTestId("surface-metric-grid-value")).toHaveTextContent("0×0");
    expect(screen.getByTestId("surface-metric-coverage-value")).toHaveTextContent("0%");
  });
});
