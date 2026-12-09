// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createDefaultOptionsWorkspaceState, type OptionLeg } from "@/types/optionsWorkspace";
import { createOptionsWorkspace } from "@/state/optionsWorkspace";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import * as palette from "@/ui/palette";
import { typeSize } from "@/ui/typography";
import { compositeOver, contrastRatio } from "@/utils/contrast";
import { payoffYDomain } from "@/components/options-dock/PayoffChartCore";

type ChartProps = {
  option: Record<string, any>;
  "data-testid"?: string;
};

const captured = vi.hoisted(() => ({ charts: [] as ChartProps[] }));

vi.mock("../../../common/EChart", () => ({
  EChart: (props: ChartProps) => {
    captured.charts.push(props);
    const el = document.createElement("div");
    el.setAttribute("data-testid", props["data-testid"] ?? "");
    return el;
  },
}));

import { PayoffPanel } from "./PayoffPanel";

const EXP_A = "2026-12-24";
const EXP_B = "2027-01-28";

const leg = (
  id: string,
  side: "buy" | "sell",
  right: "C" | "P",
  strike: number,
  entryPrice: number,
  expiry = EXP_A,
): OptionLeg => ({
  id,
  symbol: "NIFTY",
  expiry,
  strike,
  right,
  side,
  qty: 1,
  multiplier: 100,
  entryPrice,
});

function renderPanel(
  legs: OptionLeg[] = [leg("p1", "buy", "P", 110, 6), leg("p2", "sell", "P", 100, 3)],
  expectedMove?: number | null,
) {
  const state = createDefaultOptionsWorkspaceState();
  state.strategy.legs = legs;
  const store = createOptionsWorkspace({ initialState: state, urlEncoded: null, persist: false });
  const result = renderWithProviders(() => (
    <PayoffPanel store={store} spot={105} iv={0.15} expectedMove={expectedMove} asOf="2026-11-27" />
  ));
  return { store, ...result };
}

beforeEach(() => {
  captured.charts.length = 0;
});

function stubNarrow(narrow: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: narrow && query.includes("max-width: 480px"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PayoffPanel — one surface, store-owned controls", () => {
  it("shows the three toggles, what-if units and assumptions in one bordered surface", () => {
    const { container } = renderPanel();
    const root = screen.getByTestId("payoff-panel");
    expect(root.className).toContain("border");
    expect(root.className).toContain("flex-col");
    expect(root.className).toContain("min-w-0");
    expect(screen.getByTestId("payoff-surface-wrap").className).toContain("lg:p-2");
    expect(screen.getByTestId("payoff-tabs").className).toContain("flex-wrap");
    expect(screen.getByTestId("payoff-toggle-payoff")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("payoff-toggle-heatmap")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("payoff-toggle-table")).toBeInTheDocument();
    expect(container.textContent).toContain("DTE (d)");
    expect(container.textContent).toContain("IV (%)");
    expect(container.textContent).toContain("Range (%)");
    expect(container.textContent).toContain("30d");
    expect(screen.getByTestId("payoff-assumptions").textContent).toContain("expiry payoff");
    expect(screen.getByTestId("payoff-assumptions").textContent).toContain("flat vol");
    expect(screen.getByTestId("payoff-assumptions").textContent).toContain("r=0");
  });

  it("switches chart mode through the store and renders exactly one surface", () => {
    const { store } = renderPanel();
    expect(screen.getByTestId("payoff-surface-payoff")).toBeInTheDocument();
    expect(querySurface("heatmap")).toBeNull();

    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    expect(store.state().chart).toBe("heatmap");
    expect(screen.getByTestId("payoff-toggle-heatmap")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("payoff-surface-heatmap")).toBeInTheDocument();
    expect(querySurface("payoff")).toBeNull();

    fireEvent.click(screen.getByTestId("payoff-toggle-table"));
    expect(store.state().chart).toBe("table");
    expect(screen.getByTestId("payoff-surface-table")).toBeInTheDocument();
    expect(querySurface("heatmap")).toBeNull();

    fireEvent.click(screen.getByTestId("payoff-toggle-payoff"));
    expect(store.state().chart).toBe("payoff");
    expect(screen.getByTestId("payoff-surface-payoff")).toBeInTheDocument();
  });

  it("writes what-if DTE, IV and range to the store only", () => {
    const { store } = renderPanel();
    fireEvent.input(screen.getByTestId("whatif-dte-input"), { target: { value: "7" } });
    fireEvent.input(screen.getByTestId("whatif-iv-input"), { target: { value: "22" } });
    fireEvent.input(screen.getByTestId("whatif-range-input"), { target: { value: "18" } });

    expect(store.state().whatIf).toMatchObject({ dteDays: 7, ivPct: 22, rangePct: 18 });
    expect(store.state().strategy.legs).toHaveLength(2);
    expect(screen.getByTestId("payoff-view-values").textContent).toContain("DTE 7d");
    expect(screen.getByTestId("payoff-view-values").textContent).toContain("IV 22%");
  });

  it("gives every what-if input an accessible name (axe label rule)", () => {
    renderPanel();
    const cases = [
      ["whatif-dte-input", "Days to expiry (DTE)"],
      ["whatif-iv-input", "Implied volatility (IV %)"],
      ["whatif-range-input", "Payoff range (%)"],
    ] as const;
    for (const [id, label] of cases) {
      expect(screen.getByTestId(id)).toHaveAttribute("aria-label", label);
    }
  });

  it("paints the active toggle ink at >= 4.5:1 on its accent tint", () => {
    renderPanel();
    const toggle = screen.getByTestId("payoff-toggle-payoff");
    const tint = compositeOver(palette.OPTIONS_ACCENT, palette.OPTIONS_SURFACE, 0.16);
    // The off-white text ink is the most legible ink on the amber accent tint;
    // the toggle paints it rather than the accent colour as text.
    const textOnTint = contrastRatio(palette.OPTIONS_TEXT, tint);
    expect(textOnTint).toBeGreaterThanOrEqual(4.5);
    expect(textOnTint).toBeGreaterThan(contrastRatio(palette.OPTIONS_ACCENT, tint));
    expect(toggle.style.color).toBeTruthy();
    expect(contrastRatio(toggle.style.color, tint)).toBeGreaterThanOrEqual(4.5);
  });

  it("paints the payoff with profit/loss areas, spot, breakeven dots and leg strikes", () => {
    renderPanel();
    const option = captured.charts.at(-1)?.option;
    expect(option).toBeDefined();
    const series = option!.series as Array<Record<string, any>>;
    expect(series.map((s) => s.name)).toEqual(["Profit", "Loss", "Breakeven", "Guides"]);
    expect(series[0].areaStyle.color).toBe(palette.alpha(palette.OPTIONS_PROFIT, 0.2));
    expect(series[1].areaStyle.color).toBe(palette.alpha(palette.OPTIONS_LOSS, 0.2));
    expect(series[2].data).toEqual([expect.objectContaining({ name: "BE ₹107" })]);
    const markData = series[3].markLine.data as Array<Record<string, any>>;
    expect(markData.some((d) => String(d.label?.formatter ?? "").startsWith("SPOT"))).toBe(true);
    expect(markData.some((d) => String(d.label?.formatter ?? "").includes("BUY ₹110 P"))).toBe(true);
    expect(markData.filter((d) => !!d.label).every((d) => d.label.show === false)).toBe(true);
    expect(option!.graphic).toBeUndefined();
  });

  it("pads the payoff y domain so an unbounded long call never touches the plot top", () => {
    renderPanel([leg("c1", "buy", "C", 110, 6)]);
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const series = option.series as Array<Record<string, any>>;
    const plotted = [...series[0].data, ...series[1].data].filter(
      (value: unknown): value is number => typeof value === "number" && Number.isFinite(value),
    );
    expect(plotted.length).toBeGreaterThan(0);
    // Same shared domain contract as the dock payoff canvas.
    expect(option.yAxis.min).toBe(payoffYDomain(plotted).min);
    expect(option.yAxis.max).toBe(payoffYDomain(plotted).max);
    expect(option.yAxis.max).toBeGreaterThan(Math.max(...plotted));
    expect(option.yAxis.min).toBeLessThan(Math.min(...plotted));
  });

  it("pads the payoff y domain for a bounded spread too", () => {
    renderPanel();
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const series = option.series as Array<Record<string, any>>;
    const plotted = [...series[0].data, ...series[1].data].filter(
      (value: unknown): value is number => typeof value === "number" && Number.isFinite(value),
    );
    expect(option.yAxis.min).toBe(payoffYDomain(plotted).min);
    expect(option.yAxis.max).toBe(payoffYDomain(plotted).max);
    expect(option.yAxis.max).toBeGreaterThan(Math.max(...plotted));
    expect(option.yAxis.min).toBeLessThan(Math.min(...plotted));
  });

  it("payoff and heatmap tooltips use the dark palette surface with light text", () => {
    renderPanel();
    const payoffOption = (captured.charts.at(-1)?.option ?? {}) as Record<string, any>;
    const payoffTip = payoffOption.tooltip;
    expect(payoffTip.backgroundColor).toBe(palette.TOOLTIP_BG);
    expect(payoffTip.borderColor).toBe(palette.TOOLTIP_BORDER);
    expect(payoffTip.textStyle).toEqual({
      color: palette.OPTION_PAYOFF_TOOLTIP_TEXT,
      fontSize: typeSize("micro"),
    });
    expect(JSON.stringify(captured.charts.at(-1)?.option)).not.toContain('"background-color"');

    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    const heatmapOption = (captured.charts.at(-1)?.option ?? {}) as Record<string, any>;
    const heatmapTip = heatmapOption.tooltip;
    expect(heatmapTip.backgroundColor).toBe(palette.TOOLTIP_BG);
    expect(heatmapTip.borderColor).toBe(palette.TOOLTIP_BORDER);
    expect(heatmapTip.textStyle).toEqual({
      color: palette.OPTION_PAYOFF_TOOLTIP_TEXT,
      fontSize: typeSize("micro"),
    });
    expect(JSON.stringify(captured.charts.at(-1)?.option)).not.toContain('"background-color"');
  });

  it("heatmap columns are dates, cells carry numeric values and every meaning is labelled", () => {
    renderPanel([
      leg("a", "buy", "P", 110, 6, EXP_B),
      leg("b", "sell", "P", 100, 3, EXP_A),
    ]);
    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    const option = captured.charts.at(-1)?.option;
    const xAxis = option!.xAxis as { data: string[] };
    expect(xAxis.data).toHaveLength(2);
    expect(xAxis.data[0]).toContain("24 Dec");
    expect(xAxis.data[1]).toContain("28 Jan");
    const heatmap = (option!.series as Array<Record<string, any>>)[0];
    expect(heatmap.type).toBe("heatmap");
    expect(heatmap.data.length).toBeGreaterThan(0);
    expect(typeof heatmap.data[0].value[2]).toBe("number");
    expect(screen.getByTestId("payoff-surface-heatmap").textContent).toContain("PROFIT +");
    expect(screen.getByTestId("payoff-surface-heatmap").textContent).toContain("LOSS −");
    expect(option!.graphic).toBeUndefined();
  });

  it("ships a visualMap so ECharts' HeatmapView does not throw and the cells are priced", () => {
    renderPanel([
      leg("a", "buy", "P", 110, 6, EXP_B),
      leg("b", "sell", "P", 100, 3, EXP_A),
    ]);
    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const heatmap = (option.series as Array<Record<string, any>>)[0];

    // HeatmapView throws "Heatmap must use with visualMap" without this
    // component, which blanked the matrix. Bounds come from real priced cells.
    const vm = option.visualMap as Record<string, any>;
    expect(vm).toBeDefined();
    expect(vm.type).toBe("continuous");
    expect(vm.dimension).toBe(2);
    expect(vm.seriesIndex).toBe(0);
    expect(vm.show).toBe(false);
    expect(Array.isArray(vm.inRange.color)).toBe(true);
    expect(vm.inRange.color).toHaveLength(3);

    const priced = (heatmap.data as Array<{ pnl: number | null; value: number[] }>)
      .map((cell) => cell.pnl)
      .filter((pnl): pnl is number => typeof pnl === "number" && Number.isFinite(pnl));
    expect(priced.length).toBeGreaterThan(0);
    expect(Number.isFinite(vm.min)).toBe(true);
    expect(Number.isFinite(vm.max)).toBe(true);
    // LOSS → FLAT 0 → PROFIT: the scale brackets zero, not a fabricated ±1.
    expect(vm.min).toBeLessThanOrEqual(0);
    expect(vm.max).toBeGreaterThan(0);
    // Overlapping cell captions are hidden rather than stacked at 390.
    expect(heatmap.labelLayout.hideOverlap).toBe(true);
  });

  it("table renders numeric strike × expiry cells with — for unpriced values", () => {
    renderPanel([
      leg("a", "buy", "P", 110, 6, EXP_B),
      leg("b", "sell", "P", 100, 3, EXP_A),
    ]);
    fireEvent.click(screen.getByTestId("payoff-toggle-table"));
    const cell = screen.getByTestId("payoff-table-cell-100-2026-12-24");
    expect(cell.textContent).toMatch(/^[+−]?[\d.]+[kLCr]?$|—/);
    expect(screen.getByTestId("payoff-surface-table").querySelectorAll("thead th")).toHaveLength(3);
    expect(screen.getByTestId("payoff-toggle-heatmap")).toHaveAttribute("aria-pressed", "false");
  });

  it("no legs shows one empty line, no fake chart", () => {
    renderPanel([]);
    expect(screen.getByTestId("payoff-empty")).toHaveTextContent("Add a leg to see the payoff");
    expect(querySurface("payoff")).toBeNull();
    expect(captured.charts).toHaveLength(0);
  });

  it("discloses a missing entry price instead of implying a free leg", () => {
    renderPanel([{ ...leg("p1", "buy", "P", 110, 6), entryPrice: undefined }]);
    expect(screen.getByTestId("payoff-assumptions").textContent).toContain("entry price missing");
  });

  it("keeps guide lines but drops the in-chart caption and labels on wide canvases", () => {
    renderPanel();
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const guides = (option.series as Array<Record<string, any>>)[3].markLine.data as Array<Record<string, any>>;
    expect(guides.length).toBeGreaterThan(2);
    expect(guides.filter((g) => g.xAxis != null).length).toBeGreaterThanOrEqual(3);
    expect(guides.filter((g) => !!g.label).every((g) => g.label.show === false)).toBe(true);
    // DTE / IV / range live in the toolbar and assumptions line, not the canvas.
    expect(option.graphic).toBeUndefined();
    expect(JSON.stringify(option)).not.toContain("flat vol 15.0%");
    expect(option.grid.top).toBeGreaterThanOrEqual(20);
  });

  it("keeps the lines but suppresses overlapping guide text below 480px", () => {
    stubNarrow(true);
    renderPanel();
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const series = option.series as Array<Record<string, any>>;
    expect(series.map((s) => s.name)).toEqual(["Profit", "Loss", "Breakeven", "Guides"]);
    expect(series[0].data.length).toBeGreaterThan(0);
    expect(series[1].data.length).toBeGreaterThan(0);
    expect(series[2].data).toEqual([expect.objectContaining({ name: "BE ₹107" })]);
    const guides = series[3].markLine.data as Array<Record<string, any>>;
    const labelled = guides.filter((g) => !!g.label);
    expect(labelled.some((g) => String(g.label.formatter).startsWith("SPOT"))).toBe(true);
    expect(labelled.some((g) => String(g.label.formatter).includes("BUY ₹110 P"))).toBe(true);
    expect(labelled.length).toBeGreaterThanOrEqual(3);
    expect(labelled.every((g) => g.label.show === false)).toBe(true);
    expect(option.xAxis).toBeDefined();
    expect(option.yAxis).toBeDefined();
    expect(option.graphic).toBeUndefined();
    expect(screen.getByTestId("payoff-view-values").textContent).toContain("spot ₹105");
  });

  it("shows the backend ±1σ range when present, ahead of the local model sigma", () => {
    renderPanel(undefined, 500);
    // Local model sigma here is ₹5 (105 × 0.15 × √(30/365)); the backend range wins.
    expect(screen.getByTestId("payoff-view-values")).toHaveTextContent("±1σ ₹500");
  });

  it("falls back to the local model sigma when the chain carries no range", () => {
    renderPanel();
    expect(screen.getByTestId("payoff-view-values")).toHaveTextContent("±1σ ₹5");
  });

  it("also suppresses heatmap guide labels at the narrow breakpoint", () => {
    stubNarrow(true);
    renderPanel();
    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const guides = (option.series as Array<Record<string, any>>)[1].markLine.data as Array<Record<string, any>>;
    expect(guides.length).toBeGreaterThan(0);
    expect(guides.every((g) => g.label?.show === false)).toBe(true);
    expect(option.graphic).toBeUndefined();
  });
});

function querySurface(kind: "payoff" | "heatmap" | "table"): HTMLElement | null {
  return document.querySelector(`[data-testid="payoff-surface-${kind}"]`);
}
