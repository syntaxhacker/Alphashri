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
  opts: {
    spot?: number;
    iv?: number | null;
    asOf?: string;
    dteDays?: number;
    rangePct?: number;
    expiries?: readonly string[];
  } = {},
) {
  const state = createDefaultOptionsWorkspaceState();
  state.strategy.legs = legs;
  const store = createOptionsWorkspace({ initialState: state, urlEncoded: null, persist: false });
  if (opts.dteDays != null) store.setWhatIf({ dteDays: opts.dteDays });
  if (opts.rangePct != null) store.setWhatIf({ rangePct: opts.rangePct });
  const result = renderWithProviders(() => (
    <PayoffPanel
      store={store}
      spot={opts.spot ?? 105}
      iv={"iv" in opts ? opts.iv : 0.15}
      expectedMove={expectedMove}
      asOf={opts.asOf ?? "2026-11-27"}
      expiries={opts.expiries}
    />
  ));
  return { store, ...result };
}

const seriesByName = (option: Record<string, any>, name: string) =>
  (option.series as Array<Record<string, any>>).find((s) => s.name === name);

const rupeesText = (value: number): string =>
  `₹${value < 0 ? "−" : ""}${String(Math.round(Math.abs(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;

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
    expect(screen.getByTestId("payoff-surface-wrap").className).toContain("p-1");
    expect(screen.getByTestId("payoff-surface-wrap").className).not.toContain("lg:p-2");
    expect(screen.getByTestId("payoff-tabs").className).toContain("flex-wrap");
    // Header is one row: tabs, what-if controls and readouts in one Flex.
    const tabsRow = screen.getByTestId("payoff-tabs");
    expect(tabsRow.contains(screen.getByTestId("whatif-dte-input"))).toBe(true);
    expect(tabsRow.contains(screen.getByTestId("whatif-range-input"))).toBe(true);
    expect(tabsRow.contains(screen.getByTestId("payoff-iv-readout"))).toBe(true);
    expect(tabsRow.contains(screen.getByTestId("payoff-assumptions"))).toBe(true);
    const title = screen.getByTestId("payoff-title");
    expect(title.className).toContain("text-ui-label");
    expect(title.textContent).toContain("Payoff");
    expect(screen.getByTestId("payoff-toggle-payoff")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("payoff-toggle-heatmap")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("payoff-toggle-table")).toBeInTheDocument();
    expect(container.textContent).toContain("Target");
    expect(container.textContent).toContain("Range ±");
    expect(container.textContent).toContain("30d");
    expect(screen.getByTestId("payoff-iv-readout").textContent).toBe("IV 15% flat · r=6.5% · chain ATM");
    expect(screen.getByTestId("payoff-assumptions").textContent).toContain("expiry payoff");
    expect(screen.getByTestId("payoff-assumptions").textContent).toContain("flat vol");
  });

  it("sizes to content below lg so the surface cannot overflow the mobile slot", () => {
    renderPanel();
    const rootClasses = screen.getByTestId("payoff-panel").className.split(/\s+/);
    // The old flex-1/min-h-0 root (basis 0%) suppressed the panel's intrinsic
    // height, so the auto grid row stopped at the slot floor and the surface
    // overflowed into the legs row at 390.
    expect(rootClasses).toContain("min-h-max");
    expect(rootClasses).toContain("flex-none");
    expect(rootClasses).not.toContain("flex-1");
    expect(rootClasses).not.toContain("min-h-0");
    // Desktop keeps the definite-height fill contract exactly.
    expect(rootClasses).toContain("lg:min-h-0");
    expect(rootClasses).toContain("lg:flex-1");

    const wrapClasses = screen.getByTestId("payoff-surface-wrap").className.split(/\s+/);
    // 240px mobile floor: the heatmap legend+caption stack (~56px) still
    // leaves a >=180px canvas; the payoff legend leaves ~204px.
    expect(wrapClasses).toContain("min-h-[240px]");
    expect(wrapClasses).toContain("lg:min-h-[220px]");
    expect(wrapClasses).not.toContain("min-h-[220px]");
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

  it("writes what-if Target days and range to the store only; IV is not editable", () => {
    const { store } = renderPanel();
    // The old editable IV control is gone: the persisted field is untouched.
    expect(screen.queryByTestId("whatif-iv")).toBeNull();
    expect(screen.queryByTestId("whatif-iv-input")).toBeNull();
    fireEvent.input(screen.getByTestId("whatif-dte-input"), { target: { value: "7" } });
    fireEvent.input(screen.getByTestId("whatif-range-input"), { target: { value: "18" } });

    expect(store.state().whatIf).toMatchObject({ dteDays: 7, ivPct: 15, rangePct: 18 });
    expect(store.state().strategy.legs).toHaveLength(2);
    expect(screen.getByTestId("payoff-view-values").textContent).toContain("Target 7d");
    expect(screen.getByTestId("payoff-target-caption").textContent).toContain("Target 7d");
    expect(screen.getByTestId("payoff-view-values").textContent).not.toContain("IV 22%");
  });

  it("gives every what-if input an accessible name (axe label rule)", () => {
    renderPanel();
    const cases = [
      ["whatif-dte-input", "Target days to expiry"],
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
    expect(series.map((s) => s.name)).toEqual(["Profit", "Loss", "Today", "Target", "Breakeven", "Guides"]);
    expect(seriesByName(option!, "Profit")!.areaStyle.color).toBe(palette.alpha(palette.OPTIONS_PROFIT, 0.12));
    expect(seriesByName(option!, "Loss")!.areaStyle.color).toBe(palette.alpha(palette.OPTIONS_LOSS, 0.12));
    expect(seriesByName(option!, "Profit")!.lineStyle).toEqual({ width: 2, color: palette.OPTIONS_PROFIT });
    expect(seriesByName(option!, "Loss")!.lineStyle).toEqual({ width: 2, color: palette.OPTIONS_LOSS });
    const today = seriesByName(option!, "Today")!;
    expect(today.lineStyle).toEqual({ width: 2, color: palette.OPTIONS_TEXT, type: "solid" });
    const target = seriesByName(option!, "Target")!;
    expect(target.lineStyle).toEqual({ width: 2.5, color: palette.OPTIONS_ACCENT, type: "dashed" });
    expect(target.itemStyle.color).toBe(palette.OPTIONS_ACCENT);
    // D5: the dashed Target ink must clear the 3:1 graphic bar on the panel
    // surface and beat the old muted ink; Today (solid OPTIONS_TEXT) stays dominant.
    expect(contrastRatio(palette.OPTIONS_ACCENT, palette.OPTIONS_SURFACE)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(palette.OPTIONS_ACCENT, palette.OPTIONS_SURFACE)).toBeGreaterThan(
      contrastRatio(palette.OPTIONS_MUTED, palette.OPTIONS_SURFACE),
    );
    expect(contrastRatio(palette.OPTIONS_TEXT, palette.OPTIONS_SURFACE)).toBeGreaterThan(
      contrastRatio(palette.OPTIONS_ACCENT, palette.OPTIONS_SURFACE),
    );
    expect(today.data).toHaveLength(seriesByName(option!, "Profit")!.data.length);
    expect(target.data).toHaveLength(today.data.length);
    expect(option!.yAxis.splitLine.lineStyle).toEqual({
      type: "dotted",
      color: palette.alpha(palette.OPTIONS_BORDER, 0.5),
    });
    expect(seriesByName(option!, "Breakeven")!.data).toEqual([expect.objectContaining({ name: "BE ₹107" })]);
    const markData = seriesByName(option!, "Guides")!.markLine.data as Array<Record<string, any>>;
    expect(markData.some((d) => String(d.label?.formatter ?? "").startsWith("SPOT"))).toBe(true);
    expect(markData.some((d) => String(d.label?.formatter ?? "").includes("BUY ₹110 P"))).toBe(true);
    expect(markData.filter((d) => !!d.label).every((d) => d.label.show === false)).toBe(true);
    expect(option!.graphic).toBeUndefined();
  });

  it("pads the payoff y domain so an unbounded long call never touches the plot top", () => {
    renderPanel([leg("c1", "buy", "C", 110, 6)]);
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const plotted = ["Profit", "Loss", "Today", "Target"]
      .flatMap((name) => seriesByName(option, name)?.data ?? [])
      .filter(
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
    const plotted = ["Profit", "Loss", "Today", "Target"]
      .flatMap((name) => seriesByName(option, name)?.data ?? [])
      .filter(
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

  it("heatmap cell labels show on a sparse grid (1 expiry, few strikes)", () => {
    renderPanel();
    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const heatmap = (option.series as Array<Record<string, any>>)[0];
    expect((option.xAxis.data as string[])).toHaveLength(1);
    expect(heatmap.label.show).toBe(true);
    expect(heatmap.labelLayout.hideOverlap).toBe(true);
    // Label ink is a static string: ECharts series-label colour is
    // string-only — a callback colour becomes a non-string canvas fill that
    // ZRender's painter drops, repainting glyphs in stale cell fill (proven
    // by a native PNG scan). The 0.55-capped ramp keeps every composited
    // fill in the light-ink zone, so TEXT clears 4.5:1 even on the extreme
    // cell — never the crossover band (near max intensity, old ramp) where
    // neither ink reached 4.5:1.
    expect(heatmap.label.color).toBe(palette.OPTIONS_TEXT);
    const cells = heatmap.data as Array<{ pnl: number | null; itemStyle: { color: string } }>;
    const maxAbs = Math.max(...cells.map((c) => Math.abs(c.pnl ?? 0)));
    expect(maxAbs).toBeGreaterThan(0);
    const extreme = cells.find((c) => Math.abs(c.pnl ?? 0) === maxAbs)!;
    expect(heatmap.label.formatter({ data: { pnl: null } })).toBe("—");
    // Alpha at max intensity, read back from the extreme cell's builder fill.
    const alphaMatch = /rgba\([^)]*,\s*([\d.]+)\s*\)/.exec(extreme.itemStyle.color);
    expect(alphaMatch).not.toBeNull();
    const maxAlpha = Number(alphaMatch![1]);
    for (const tone of [palette.OPTIONS_LOSS, palette.OPTIONS_PROFIT]) {
      expect(
        contrastRatio(palette.TEXT, compositeOver(tone, palette.OPTIONS_SURFACE, maxAlpha)),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("heatmap ink clears 4.5:1 on the composited fill at every intensity, both ramps", () => {
    renderPanel();
    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const heatmap = (option.series as Array<Record<string, any>>)[0];
    type Cell = { pnl: number | null; itemStyle: { color: string } };
    const cells = (heatmap.data as Cell[]).filter(
      (c): c is Cell & { pnl: number } => typeof c.pnl === "number" && Number.isFinite(c.pnl),
    );
    expect(cells.length).toBeGreaterThan(0);
    // Alpha is read back from the builder's own fill strings (palette.alpha
    // emits rgba(...)); the ramp is affine in |pnl|, so two cells pin it and
    // any intensity's exact builder fill can be composited over the surface
    // the heatmap sits on (the panel root's OPTIONS_SURFACE).
    const alphaOf = (fill: string): number => {
      const match = /rgba\([^)]*,\s*([\d.]+)\s*\)/.exec(fill);
      expect(match).not.toBeNull();
      return Number(match![1]);
    };
    const byAbs = [...cells].sort((a, b) => Math.abs(a.pnl) - Math.abs(b.pnl));
    const lo = byAbs[0]!;
    const hi = byAbs.at(-1)!;
    const loAbs = Math.abs(lo.pnl);
    const hiAbs = Math.abs(hi.pnl);
    expect(hiAbs).toBeGreaterThan(loAbs);
    const loAlpha = alphaOf(lo.itemStyle.color);
    const hiAlpha = alphaOf(hi.itemStyle.color);
    const alphaAt = (absPnl: number): number =>
      loAlpha + ((hiAlpha - loAlpha) * (absPnl - loAbs)) / (hiAbs - loAbs);
    // Static TEXT ink (series-label colour is string-only) — one ink, all cells.
    expect(typeof heatmap.label.color).toBe("string");
    const inkAt = (): string => heatmap.label.color;
    const ratioAt = (pnl: number, alpha: number): number => {
      const tone = pnl >= 0 ? palette.OPTIONS_PROFIT : palette.OPTIONS_LOSS;
      return contrastRatio(inkAt(), compositeOver(tone, palette.OPTIONS_SURFACE, alpha));
    };
    // Every realised cell: exact builder fill + exact builder ink.
    for (const cell of cells) {
      expect(ratioAt(cell.pnl, alphaOf(cell.itemStyle.color))).toBeGreaterThanOrEqual(4.5);
    }
    // Both ramps across the intensity range, incl. the near-max band where
    // the old ramp's two-ink crossover dipped below 4.5 (worst ≈4.14).
    for (const fraction of [0, 0.25, 0.5, 0.7, 0.8, 0.85, 0.9, 0.95, 1]) {
      for (const sign of [1, -1]) {
        const pnl = sign * fraction * hiAbs;
        expect(ratioAt(pnl, alphaAt(Math.abs(pnl)))).toBeGreaterThanOrEqual(4.5);
      }
    }
    // The visualMap gradient endpoints encode the same extreme fills; the
    // light ink high-intensity cells carry must clear them too.
    const vmColors = option.visualMap.inRange.color as string[];
    const endpointTones = [palette.OPTIONS_LOSS, palette.OPTIONS_PROFIT];
    [vmColors[0], vmColors[2]].forEach((color, i) => {
      const fill = compositeOver(endpointTones[i]!, palette.OPTIONS_SURFACE, alphaOf(color!));
      expect(contrastRatio(palette.TEXT, fill)).toBeGreaterThanOrEqual(4.5);
    });
  });

  it("heatmap cell labels hide when expiries exceed the readable column count", () => {
    // Seven dated columns through the explicit expiries prop: at surface width
    // each cell is too narrow for a compact P&L caption, so colour + tooltip
    // carry the values instead of overprinted labels.
    renderPanel(undefined, undefined, {
      expiries: [
        "2026-12-24",
        "2026-12-31",
        "2027-01-07",
        "2027-01-14",
        "2027-01-21",
        "2027-01-28",
        "2027-02-04",
      ],
    });
    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const heatmap = (option.series as Array<Record<string, any>>)[0];
    expect((option.xAxis.data as string[])).toHaveLength(7);
    expect(heatmap.label.show).toBe(false);
    expect(heatmap.labelLayout.hideOverlap).toBe(true);
    expect(option.xAxis.axisLabel.hideOverlap).toBe(true);
  });

  it("heatmap cell labels hide when strike rows exceed the readable row count", () => {
    // Single leg at spot 105, ±19% at tick 1 → 41 strike rows in the matrix:
    // rows are shorter than a caption line, so labels must not print.
    renderPanel([leg("p1", "buy", "P", 100, 6)], undefined, { rangePct: 19 });
    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const heatmap = (option.series as Array<Record<string, any>>)[0];
    expect((option.yAxis.data as string[]).length).toBeGreaterThan(40);
    expect(heatmap.label.show).toBe(false);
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
    // m12: the scroll region is content-height when the table is short (so the
    // pinned captions follow the last row instead of floating at the bottom);
    // min-h-0 + overflow-auto keep long tables scrolling inside the panel.
    const scroll = screen.getByTestId("payoff-table-scroll");
    expect(scroll.className).not.toContain("flex-1");
    expect(scroll.className).toContain("overflow-auto");
    expect(scroll.className).toContain("min-h-0");
    // n4: bottom padding + INLINE fade mask on the scroll region (pb-2 per
    // OptionChainGrid; mask as inline style — guaranteed applied, unlike the
    // arbitrary mask utility which did not reach pixels) so the final row is
    // never sliced flush against the pinned captions below.
    expect(scroll.className.split(/\s+/)).toContain("pb-3");
    const scrollStyle = scroll.getAttribute("style") ?? "";
    expect(scrollStyle).toContain("mask-image:");
    expect(scrollStyle).toContain("linear-gradient(to bottom, black calc(100% - 40px), transparent)");
    expect(scrollStyle).toContain("-webkit-mask-image:");
    expect(screen.getByTestId("payoff-scroll-hint")).toBeInTheDocument();
  });

  it("no legs shows a centred guidance block, no fake chart, in any chart mode", () => {
    const { store } = renderPanel([]);
    const empty = screen.getByTestId("payoff-empty");
    expect(screen.getByTestId("payoff-empty-title")).toHaveTextContent("Add a leg to build the payoff");
    expect(screen.getByTestId("payoff-empty-title").className).toContain("text-ui-body");
    expect(screen.getByTestId("payoff-empty-hint")).toHaveTextContent(
      "Pick a template on the left or add a leg",
    );
    expect(empty.className).toContain("items-center");
    expect(empty.className).toContain("justify-center");
    expect(querySurface("payoff")).toBeNull();
    expect(captured.charts).toHaveLength(0);
    // m2: the empty copy is chart-agnostic — a persisted heatmap selection
    // neither changes the guidance nor blocks presetting the mode.
    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    expect(store.state().chart).toBe("heatmap");
    expect(screen.getByTestId("payoff-toggle-heatmap")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("payoff-empty-title")).toHaveTextContent("Add a leg to build the payoff");
    expect(querySurface("heatmap")).toBeNull();
    // RiskStrip renders nothing without legs; the bordered footer wrapper must
    // not remain as an empty band (and its disclosure caption hides with it).
    expect(screen.queryByTestId("payoff-risk-footer")).toBeNull();
    expect(screen.queryByTestId("payoff-hero")).toBeNull();
    expect(screen.queryByTestId("payoff-risk-strip")).toBeNull();
    expect(screen.queryByTestId("risk-disclosure")).toBeNull();
  });

  it("empty state draws a spot-range strip from the spot and range props below the message", () => {
    renderPanel([], undefined, { spot: 200, rangePct: 15 });
    expect(screen.getByTestId("payoff-empty-title")).toHaveTextContent("Add a leg to build the payoff");
    expect(screen.getByTestId("payoff-empty-hint")).toHaveTextContent(
      "Pick a template on the left or add a leg",
    );
    const strip = screen.getByTestId("payoff-empty-spot-strip");
    expect(screen.getByTestId("payoff-empty").contains(strip)).toBe(true);
    // Axis endpoints are spot × (1 ∓ range%): 200 × 0.85 = 170, 200 × 1.15 = 230.
    expect(screen.getByTestId("payoff-empty-spot-low")).toHaveTextContent("₹170");
    expect(screen.getByTestId("payoff-empty-spot-high")).toHaveTextContent("₹230");
    expect(screen.getByTestId("payoff-empty-spot-centre")).toHaveTextContent("SPOT ₹200");
    expect(screen.getByTestId("payoff-empty-spot-centre")).toHaveTextContent("₹200");
    expect(screen.getByTestId("payoff-empty-spot-range")).toHaveTextContent("±15%");
    // The strip tracks the live range control, not a frozen snapshot.
    fireEvent.input(screen.getByTestId("whatif-range-input"), { target: { value: "10" } });
    expect(screen.getByTestId("payoff-empty-spot-low")).toHaveTextContent("₹180");
    expect(screen.getByTestId("payoff-empty-spot-high")).toHaveTextContent("₹220");
    expect(screen.getByTestId("payoff-empty-spot-range")).toHaveTextContent("±10%");
  });

  it("empty state without a spot renders no strip (no fabricated axis)", () => {
    renderPanel([], undefined, { spot: 0 });
    expect(screen.getByTestId("payoff-empty-title")).toBeInTheDocument();
    expect(screen.queryByTestId("payoff-empty-spot-strip")).toBeNull();
  });

  it("non-empty payoff renders no empty spot strip", () => {
    renderPanel();
    expect(screen.getByTestId("payoff-surface-payoff")).toBeInTheDocument();
    expect(screen.queryByTestId("payoff-empty-spot-strip")).toBeNull();
    expect(screen.queryByTestId("payoff-empty")).toBeNull();
  });

  it("empty state renders an Add a leg CTA that adds the LegEditor-default leg via the store", () => {
    const { store } = renderPanel([], undefined, { expiries: [EXP_A] });
    const cta = screen.getByTestId("payoff-empty-add-leg");
    expect(cta).toHaveTextContent("Add a leg");
    expect(cta).not.toBeDisabled();
    // Spot strip and copy stay (W4-A keeps the existing empty-state content).
    expect(screen.getByTestId("payoff-empty-spot-strip")).toBeInTheDocument();

    const addSpy = vi.spyOn(store, "addLeg");
    fireEvent.click(cta);
    // Same payload LegEditor.addLeg builds: ATM strike rounded to the NIFTY
    // step (spot 105 → 100), buy call, one lot-unit.
    expect(addSpy).toHaveBeenCalledTimes(1);
    expect(addSpy).toHaveBeenCalledWith({
      symbol: "NIFTY",
      expiry: EXP_A,
      strike: 100,
      right: "C",
      side: "buy",
      qty: 1,
      multiplier: 1,
    });
    expect(store.state().strategy.legs).toHaveLength(1);
    // The added leg replaces the empty state with the payoff surface.
    expect(screen.queryByTestId("payoff-empty-add-leg")).toBeNull();
    expect(screen.getByTestId("payoff-surface-payoff")).toBeInTheDocument();
  });

  it("non-empty states render no payoff-empty-add-leg CTA", () => {
    renderPanel();
    expect(screen.queryByTestId("payoff-empty-add-leg")).toBeNull();
    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    expect(screen.queryByTestId("payoff-empty-add-leg")).toBeNull();
    fireEvent.click(screen.getByTestId("payoff-toggle-table"));
    expect(screen.queryByTestId("payoff-empty-add-leg")).toBeNull();
  });

  it("empty CTA is disabled without a spot or expiry instead of adding a fabricated leg", () => {
    const noSpot = renderPanel([], undefined, { spot: 0, expiries: [EXP_A] });
    const noSpotSpy = vi.spyOn(noSpot.store, "addLeg");
    const spotCta = screen.getByTestId("payoff-empty-add-leg");
    expect(spotCta).toBeDisabled();
    expect(spotCta).toHaveAttribute("title", "Load a chain or spot first");
    fireEvent.click(spotCta);
    expect(noSpotSpy).not.toHaveBeenCalled();
    expect(noSpot.store.state().strategy.legs).toHaveLength(0);
    cleanup();

    const noExpiry = renderPanel([], undefined, { spot: 200 });
    const noExpirySpy = vi.spyOn(noExpiry.store, "addLeg");
    const expiryCta = screen.getByTestId("payoff-empty-add-leg");
    expect(expiryCta).toBeDisabled();
    expect(expiryCta).toHaveAttribute("title", "Select an expiry first");
    fireEvent.click(expiryCta);
    expect(noExpirySpy).not.toHaveBeenCalled();
    expect(noExpiry.store.state().strategy.legs).toHaveLength(0);
  });

  it("discloses a missing entry price instead of implying a free leg", () => {
    renderPanel([{ ...leg("p1", "buy", "P", 110, 6), entryPrice: undefined }]);
    expect(screen.getByTestId("payoff-assumptions").textContent).toContain("entry price missing");
  });

  it("keeps guide lines but drops the in-chart caption and labels on wide canvases", () => {
    renderPanel();
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const guides = seriesByName(option, "Guides")!.markLine.data as Array<Record<string, any>>;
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
    expect(series.map((s) => s.name)).toEqual(["Profit", "Loss", "Today", "Target", "Breakeven", "Guides"]);
    expect(seriesByName(option, "Profit")!.data.length).toBeGreaterThan(0);
    expect(seriesByName(option, "Loss")!.data.length).toBeGreaterThan(0);
    expect(seriesByName(option, "Breakeven")!.data).toEqual([expect.objectContaining({ name: "BE ₹107" })]);
    const guides = seriesByName(option, "Guides")!.markLine.data as Array<Record<string, any>>;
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

  it("omits the ±1σ segment from the payoff header when IV and chain range are absent (D6)", () => {
    renderPanel(undefined, undefined, { iv: null });
    const header = screen.getByTestId("payoff-view-values");
    expect(header).toHaveTextContent("Target 30d · ±10% · spot ₹105");
    expect(header.textContent).not.toContain("±1σ");
    expect(header.textContent).not.toContain("—");
  });

  it("omits the spot segment from the payoff header when spot is absent (m3)", () => {
    for (const spot of [0, Number.NaN]) {
      renderPanel(undefined, undefined, { spot });
      const header = screen.getByTestId("payoff-view-values");
      expect(header).toHaveTextContent("Target 30d · ±10%");
      expect(header.textContent).not.toContain("spot");
      expect(header.textContent).not.toContain("₹0");
      expect(header.textContent).not.toContain("NaN");
      cleanup();
    }
    // A backend σ still composes directly after the range segment.
    renderPanel(undefined, 500, { spot: 0 });
    const header = screen.getByTestId("payoff-view-values");
    expect(header).toHaveTextContent("Target 30d · ±10% · ±1σ ₹500");
    expect(header.textContent).not.toContain("spot");
  });

  it("long straddle: Today sits above Expiry at ATM and Target decays between them", () => {
    renderPanel(
      [leg("sc", "buy", "C", 100, 5), leg("sp", "buy", "P", 100, 5)],
      undefined,
      { spot: 100, iv: 0.2, dteDays: 7 },
    );
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const xs = option.xAxis.data as string[];
    const idx = xs.indexOf("100");
    expect(idx).toBeGreaterThan(-1);
    const expiry =
      seriesByName(option, "Profit")!.data[idx] ?? seriesByName(option, "Loss")!.data[idx];
    const today = seriesByName(option, "Today")!.data[idx];
    const target = seriesByName(option, "Target")!.data[idx];
    // The rounded category axis keeps the 99.5 sample (-950) for "100"
    // (splitPayoffSeries collapses duplicate rounded spots), so assert the
    // ordering invariant rather than the exact unrounded ATM expiry (-1000).
    expect(expiry).toBeLessThan(-900);
    expect(today).toBeGreaterThan(expiry);
    expect(target).toBeGreaterThan(expiry);
    expect(target).toBeLessThan(today);
  });

  it("tooltip formatter lists Today, Target and Expiry at the hovered spot", () => {
    renderPanel(
      [leg("sc", "buy", "C", 100, 5), leg("sp", "buy", "P", 100, 5)],
      undefined,
      { spot: 100, iv: 0.2, dteDays: 7 },
    );
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    const xs = option.xAxis.data as string[];
    const idx = xs.indexOf("100");
    const expiry =
      seriesByName(option, "Profit")!.data[idx] ?? seriesByName(option, "Loss")!.data[idx];
    const today = seriesByName(option, "Today")!.data[idx];
    const target = seriesByName(option, "Target")!.data[idx];
    const html = option.tooltip.formatter([
      { seriesName: "Today", value: today, axisValue: "100", dataIndex: idx },
      { seriesName: "Target", value: target, axisValue: "100", dataIndex: idx },
      { seriesName: "Loss", value: expiry, axisValue: "100", dataIndex: idx },
    ]) as string;
    expect(html).toContain("Spot ₹100");
    expect(html).toContain(`Today ${rupeesText(today)}`);
    expect(html).toContain(`Target ${rupeesText(target)}`);
    expect(html).toContain(`Expiry ${rupeesText(expiry)}`);
  });

  it("collapses to the expiry curve with a caption when IV is unavailable", () => {
    renderPanel(undefined, undefined, { iv: null });
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    expect((option.series as Array<Record<string, any>>).map((s) => s.name)).toEqual([
      "Profit",
      "Loss",
      "Breakeven",
      "Guides",
    ]);
    expect(screen.getByTestId("payoff-model-caption").textContent).toBe("Today/Target curves need IV");
    // n2: without IV, POP is NaN and the hero renders exactly 2 cells — the
    // grid follows the rendered count (grid-cols-2), leaving no empty track.
    const hero = screen.getByTestId("payoff-hero");
    expect(hero.children).toHaveLength(2);
    expect(hero.className.split(/\s+/)).toContain("grid-cols-2");
    expect(hero.className.split(/\s+/)).not.toContain("grid-cols-3");
    expect(screen.queryByTestId("payoff-legend-today")).toBeNull();
    expect(screen.queryByTestId("payoff-legend-target")).toBeNull();
    expect(screen.getByTestId("payoff-legend-expiry")).toBeInTheDocument();
    // n9: with no chain IV the IV token segment is omitted entirely (no
    // "IV —" dash placeholder); the still-true remainder stays.
    expect(screen.getByTestId("payoff-iv-readout").textContent).toBe("r=6.5% · chain ATM");
    expect(screen.getByTestId("payoff-iv-readout").textContent).not.toContain("IV");
    const xs = option.xAxis.data as string[];
    const html = option.tooltip.formatter([{ axisValue: xs[5], dataIndex: 5 }]) as string;
    expect(html).toContain("Expiry ₹");
    expect(html).not.toContain("Today ₹");
    expect(html).not.toContain("Target ₹");
    // Loading frame: iv undefined (chain not yet landed) hits the same branch.
    cleanup();
    renderPanel(undefined, undefined, { iv: undefined });
    expect(screen.getByTestId("payoff-iv-readout").textContent).toBe("r=6.5% · chain ATM");
  });

  it("collapses to the expiry curve on expiry day (actual DTE 0)", () => {
    renderPanel(undefined, undefined, { asOf: EXP_A });
    const option = captured.charts.at(-1)?.option as Record<string, any>;
    expect((option.series as Array<Record<string, any>>).map((s) => s.name)).toEqual([
      "Profit",
      "Loss",
      "Breakeven",
      "Guides",
    ]);
    expect(screen.getByTestId("payoff-model-caption").textContent).toBe("Today/Target curves need IV");
  });

  it("shows the clamped target days when the requested days pass actual DTE", () => {
    // Expiry 2026-12-24 minus as-of 2026-12-22 is 2 actual days; requested is 30.
    renderPanel(undefined, undefined, { asOf: "2026-12-22" });
    expect(screen.getByTestId("payoff-target-caption").textContent).toBe(
      "Target 2d (clamped from 30d)",
    );
  });

  it("shows HTML legend chips in payoff mode and hides them in heatmap mode", () => {
    renderPanel();
    expect(screen.getByTestId("payoff-legend-today")).toHaveTextContent("Today");
    const targetLegend = screen.getByTestId("payoff-legend-target");
    expect(targetLegend).toHaveTextContent("Target");
    // Legend ink matches the dashed Target series ink (D5), not the old muted grey.
    expect(contrastRatio(targetLegend.style.color, palette.OPTIONS_ACCENT)).toBe(1);
    expect(targetLegend.querySelector('[aria-hidden="true"]')?.className).toContain("border-dashed");
    expect(screen.getByTestId("payoff-legend-expiry")).toHaveTextContent("Expiry profit/loss");
    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    expect(screen.queryByTestId("payoff-legend")).toBeNull();
  });

  it("renders the RiskStrip grid inside the payoff card footer", () => {
    renderPanel();
    const root = screen.getByTestId("payoff-panel");
    const footer = screen.getByTestId("payoff-risk-footer");
    expect(root.contains(footer)).toBe(true);
    expect(root.contains(screen.getByTestId("payoff-risk-strip"))).toBe(true);
    // n3 track: display:grid (2 cols <640px, 4 at/above); orphan span is inline.
    expect(screen.getByTestId("risk-cells").className.split(/\s+/)).toContain("grid");
    expect(screen.getByTestId("risk-cells").className).toContain("grid-cols-2");
    expect(screen.getByTestId("risk-cells").className).toContain("min-[640px]:grid-cols-4");
    // Deduped grid: hero-carried stats are absent from RiskStrip cells here.
    for (const id of ["risk-pop", "risk-max-profit", "risk-max-loss"]) {
      expect(screen.queryByTestId(id)).toBeNull();
      expect(screen.queryByTestId(`${id}-value`)).toBeNull();
    }
    expect(screen.getByTestId("risk-breakevens-value").textContent).toBe("₹107");
    // Hero footer: max profit/loss and POP at the larger heading step.
    const heroProfit = screen.getByTestId("payoff-hero-max-profit-value");
    expect(heroProfit).toHaveTextContent("+₹700");
    expect(heroProfit.className).toContain("text-ui-title");
    expect(heroProfit.className).toContain("min-[640px]:text-ui-heading");
    expect(screen.getByTestId("payoff-hero-max-loss-value").className).toContain("text-ui-title");
    // n2 pixel legibility: a 3-cell hero strip is a 3-column grid, so the
    // cells fill the row — never three quarter-width cells plus an empty
    // quarter track. Sizing comes from the grid (no flex-1, no inline
    // display:flex from a Flex container overriding the grid utility).
    const hero = screen.getByTestId("payoff-hero");
    expect(hero.children).toHaveLength(3);
    expect(hero.className.split(/\s+/)).toContain("grid");
    expect(hero.className.split(/\s+/)).toContain("grid-cols-3");
    expect(hero.className.split(/\s+/)).not.toContain("grid-cols-4");
    expect(hero.getAttribute("style") ?? "").not.toContain("display: flex");
    for (const cell of hero.children) {
      expect(cell.className.split(/\s+/)).not.toContain("flex-1");
    }
    const heroPop = screen.getByTestId("payoff-hero-pop-value");
    expect(heroPop.textContent).toMatch(/^\d+\.\d%$/);
    expect(heroPop.className).toContain("text-ui-title");
    // The footer (hero strip + deduped grid) mounts once below every surface,
    // so hero + grid stay present (unchanged) in heatmap and table modes too.
    fireEvent.click(screen.getByTestId("payoff-toggle-heatmap"));
    expect(screen.getByTestId("payoff-risk-footer")).toBeInTheDocument();
    expect(screen.getByTestId("payoff-hero-max-profit-value")).toHaveTextContent("+₹700");
    expect(screen.queryByTestId("risk-max-profit")).toBeNull();
    fireEvent.click(screen.getByTestId("payoff-toggle-table"));
    expect(screen.getByTestId("payoff-risk-footer")).toBeInTheDocument();
    expect(screen.getByTestId("payoff-hero-max-profit-value")).toHaveTextContent("+₹700");
    expect(screen.getByTestId("payoff-hero-pop-value").textContent).toMatch(/^\d+\.\d%$/);
    expect(screen.queryByTestId("risk-pop")).toBeNull();
    expect(screen.getByTestId("risk-disclosure")).toHaveTextContent("flat vol · r=0");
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
