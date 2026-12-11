// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { UIProvider } from "@/ui";
import {
  MarketSectorTreemap,
  SECTOR_TREEMAP_LOGO_MAX_TILES,
  SECTOR_TREEMAP_LOGO_TOP_PADDING_PX,
  sectorTileLogoSizePx,
} from "./MarketSectorTreemap";
import { VIS_RENDERERS, type VisRenderProps } from "./MarketMapView";
import {
  marketFixedLerpRgb,
  marketFixedTileColor,
  type MarketSizeMetric,
  type MarketSnapshotAggregates,
} from "./marketTreemap";
import { VIZ_SCALE_PNL } from "@/ui/palette";
import { relativeLuminance } from "@/utils/contrast";
import type { MarketRow } from "@/types/marketScreener";

const captured = vi.hoisted(() => ({
  option: null as any,
  clickHandler: null as ((params: any) => void) | null,
  chart: null as any,
  setOptionCalls: [] as Array<{ option: any; opts: any }>,
  dispatchActions: [] as any[],
}));
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: () => {
      const trees: any[] = [];
      const viewRoots: any[] = [];
      const buildNode = (datum: any, parentNode: any): any => {
        const node: any = { name: datum?.name, value: datum?.value, parentNode, children: undefined };
        if (Array.isArray(datum?.children)) {
          node.children = datum.children.map((child: any) => buildNode(child, node));
        }
        return node;
      };
      // Fake ECharts tree mirroring the last option's nesting, so view-root
      // paths and treemapRootToNode targets are identity-checkable in tests.
      const buildTree = (data: any[]) => {
        const root: any = { name: "", parentNode: null, children: [] as any[] };
        root.children = (data ?? []).map((datum: any) => buildNode(datum, root));
        return { root };
      };
      const chart: any = {
        setOption: (option: any, opts?: any) => {
          captured.option = option;
          captured.setOptionCalls.push({ option, opts });
          trees.length = 0;
          viewRoots.length = 0;
          (option?.series ?? []).forEach((series: any, index: number) => {
            const tree = buildTree(series?.data ?? []);
            trees[index] = tree;
            viewRoots[index] = tree.root;
          });
        },
        on: (event: string, handler: (params: any) => void) => {
          if (event === "click") captured.clickHandler = handler;
        },
        resize: () => {},
        dispose: () => {},
        dispatchAction: (action: any) => {
          captured.dispatchActions.push(action);
          if (action?.type === "treemapRootToNode" && typeof action?.seriesIndex === "number") {
            viewRoots[action.seriesIndex] = action.targetNode;
          }
        },
        getModel: () => ({
          getSeriesByIndex: (seriesIndex: number) => ({
            getViewRoot: () => viewRoots[seriesIndex] ?? trees[seriesIndex]?.root ?? null,
            getData: () => ({ tree: trees[seriesIndex] ?? { root: { name: "", parentNode: null, children: [] } } }),
          }),
        }),
        __setViewRoot: (seriesIndex: number, node: any) => {
          viewRoots[seriesIndex] = node;
        },
      };
      captured.chart = chart;
      return chart;
    },
  }),
}));

const row = (symbol: string, sector: string | null, change: number): MarketRow => ({
  symbol,
  name: symbol,
  sector,
  exchange: "NSE",
  close: 100,
  change,
  relativeVolume: 1,
  marketCapCr: 1000,
  capTier: "small",
  rsi: 50,
  adx: 20,
  sma20: null,
  sma50: null,
  sma200: null,
  perfW: null,
  perf1m: null,
  high52w: null,
  low52w: null,
  pos52w: null,
  peRatio: null,
  pbRatio: null,
  dividendYield: null,
  roe: null,
  psRatio: null,
  fcfYield: null,
  revenue: null,
  netIncome: null,
  debtToEquity: null,
  currentRatio: null,
  grossMargin: null,
  operatingMargin: null,
  revYoy: null,
  epsYoy: null,
  volume: null,
  avgVolume: null,
  gap: null,
  atr: null,
  high: null,
  low: null,
  valueTraded: null,
  to52wHighPct: null,
  from52wLowPct: null,
  rangeVsAtr: null,
  fno: false,
  etf: false,
});

// Backend clamped window for the outlier fixtures (rows reach ±12026).
const OUTLIER_AGGREGATES: MarketSnapshotAggregates = {
  color_domains: { perf_1m: { min: -30, max: 30 }, change_pct: { min: -30, max: 30 } },
};

async function renderTreemap(
  rows: MarketRow[],
  onSymbolClick = vi.fn(),
  sizeBy?: MarketSizeMetric,
  aggregates?: MarketSnapshotAggregates | null,
  extra?: Partial<VisRenderProps>,
) {
  render(() => (
    <UIProvider>
      <MarketSectorTreemap rows={rows} onSymbolClick={onSymbolClick} sizeBy={sizeBy} aggregates={aggregates} {...extra} />
    </UIProvider>
  ));
  // With no drawable tiles the canvas is not mounted, so no ECharts option is
  // ever produced — waiting for one there would hang the empty-state tests.
  if (rows.length > 0) await vi.waitFor(() => expect(captured.option).toBeTruthy());
  return onSymbolClick;
}

// Fake-tree helpers for the drill-restore tests: walk the mock chart's
// current tree for a series and find its "Other (n)" node by identity.
const treeRootFor = (seriesIndex: number) =>
  captured.chart.getModel().getSeriesByIndex(seriesIndex).getData().tree.root;
const findOtherNode = (node: any): any => {
  if (!node) return null;
  if (typeof node.name === "string" && node.name.startsWith("Other (")) return node;
  for (const child of node.children ?? []) {
    const found = findOtherNode(child);
    if (found) return found;
  }
  return null;
};
// One Other per sector: `findOtherNode` above is the only rollup finder.

beforeEach(() => {
  captured.option = null;
  captured.clickHandler = null;
  captured.chart = null;
  captured.setOptionCalls.length = 0;
  captured.dispatchActions.length = 0;
});
afterEach(cleanup);

describe("MarketSectorTreemap", () => {
  test("the chart receives nested sector parents with stock children", async () => {
    await renderTreemap([
      row("A", "Energy", 4),
      row("B", "Energy", 2),
      row("C", "IT", 5),
    ]);
    const data = captured.option.series[0].data;
    expect(data.map((p: any) => p.name)).toEqual(["Energy", "IT"]);
    expect(data.every((p: any) => p.sectorParent === true)).toBe(true);
    expect(data.find((p: any) => p.name === "Energy").children.map((c: any) => c.name)).toEqual([
      "A", "B",
    ]);
  });

  test("stock children keep the fixed 1D ramp; sector parents keep a neutral fill", async () => {
    const rows = [row("UP", "Energy", 4), row("DOWN", "Energy", -2.5)];
    await renderTreemap(rows);
    const parent = captured.option.series[0].data[0];
    expect(parent.sectorParent).toBe(true);
    const down = parent.children.find((c: any) => c.name === "DOWN");
    const up = parent.children.find((c: any) => c.name === "UP");
    // Default colour is 1D % on the fixed ±3 domain: +4 saturates to the end.
    expect(down.itemStyle.color).toBe(marketFixedTileColor("change_pct", -2.5));
    expect(up.itemStyle.color).toBe(marketFixedTileColor("change_pct", 4));
    expect(up.itemStyle.color).toBe(marketFixedLerpRgb(100));
    expect(down.itemStyle.color).not.toBe(up.itemStyle.color);
  });

  test("clicking a stock tile calls onSymbolClick with the symbol", async () => {
    const onSymbolClick = await renderTreemap([row("RELIANCE", "Energy", 3)]);
    captured.clickHandler?.({ data: { name: "RELIANCE", value: 3, sector: "Energy" } });
    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith("RELIANCE");
  });

  test("clicking a sector parent or an Other rollup does not open the dock", async () => {
    const onSymbolClick = await renderTreemap([row("A", "Energy", 3)]);
    captured.clickHandler?.({ data: { name: "Energy", sectorParent: true } });
    captured.clickHandler?.({ data: { name: "Other (7)", isOther: true } });
    expect(onSymbolClick).not.toHaveBeenCalled();
  });

  test("drilldown flags reach the chart and tail stocks under Other are recoloured leaves", async () => {
    // Default sizing is market cap, so caps (not changes) spread 1..23.
    const rows = Array.from({ length: 23 }, (_, i) => ({
      ...row(`S${i}`, "Energy", i + 1),
      marketCapCr: (i + 1) * 1000,
    }));
    const onSymbolClick = await renderTreemap(rows);
    const series = captured.option.series[0];
    expect(series.nodeClick).toBe("link");
    expect(series.leafDepth).toBe(2);
    expect(series.breadcrumb.show).toBe(true);
    const other = captured.option.series[0].data[0].children.find((c: any) => c.isOther);
    expect(other.children?.map((c: any) => c.name)).toEqual(["S2", "S1", "S0"]);
    // Canvas repaints nested tail stocks with the fixed 1D ramp.
    const tail = other.children.find((c: any) => c.name === "S0");
    expect(tail.itemStyle.color).toBe(marketFixedTileColor("change_pct", 1));
    // A drilled tail stock is a leaf: its click opens the symbol. The Other
    // node itself must not (native drilldown consumes it instead).
    captured.clickHandler?.({ data: other });
    expect(onSymbolClick).not.toHaveBeenCalled();
    captured.clickHandler?.({ data: tail });
    expect(onSymbolClick).toHaveBeenCalledWith("S0");
  });

  test("poll updates restore the drilled Other root, even when the tail count changes", async () => {
    const initial = Array.from({ length: 23 }, (_, i) => ({
      ...row(`S${i}`, "Energy", i + 1),
      marketCapCr: (i + 1) * 1000,
    }));
    const [rows, setRows] = createSignal<MarketRow[]>(initial);
    render(() => (
      <UIProvider>
        <MarketSectorTreemap rows={rows()} />
      </UIProvider>
    ));
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    await vi.waitFor(() => expect(findOtherNode(treeRootFor(0))?.name).toBe("Other (3)"));

    // Simulate the native drill into the single Other rollup.
    captured.chart.__setViewRoot(0, findOtherNode(treeRootFor(0)));
    captured.dispatchActions.length = 0;
    captured.setOptionCalls.length = 0;

    // Poll with one stock removed: the tail shrinks from 3 to 2.
    setRows(initial.slice(1));
    await vi.waitFor(() =>
      expect(
        captured.dispatchActions.some(
          (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 0,
        ),
      ).toBe(true),
    );
    expect(captured.setOptionCalls.some((c: any) => c.opts?.notMerge === true)).toBe(true);

    const mainRestore = captured.dispatchActions.find(
      (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 0,
    );
    expect(mainRestore.targetNode.name).toBe("Other (2)");
    expect(mainRestore.targetNode).toBe(findOtherNode(treeRootFor(0)));
    // Logos are off by default: no overlay series exists to mirror onto.
    expect(captured.option.series).toHaveLength(1);
    expect(
      captured.dispatchActions.some((a: any) => a.seriesIndex === 1),
    ).toBe(false);
  });

  test("poll updates restore the drilled single Other when the tail shrinks by two", async () => {
    // Caps: 20 shown tiles dwarf a 9-stock tail, so the rollup is Other (9);
    // removing two tail rows repolls to Other (7) under the same sector.
    const shown = Array.from({ length: 20 }, (_, i) => ({
      ...row(`L${i}`, "Energy", 100),
      marketCapCr: 100_000,
    }));
    const tail = Array.from({ length: 9 }, (_, i) => ({
      ...row(`T${i}`, "Energy", 25),
      marketCapCr: 1000,
    }));
    const [rows, setRows] = createSignal<MarketRow[]>([...shown, ...tail]);
    render(() => (
      <UIProvider>
        <MarketSectorTreemap rows={rows()} />
      </UIProvider>
    ));
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    await vi.waitFor(() => expect(findOtherNode(treeRootFor(0))?.name).toBe("Other (9)"));

    captured.chart.__setViewRoot(0, findOtherNode(treeRootFor(0)));
    captured.dispatchActions.length = 0;
    captured.setOptionCalls.length = 0;

    setRows([...shown, ...tail.slice(2)]);
    await vi.waitFor(() =>
      expect(
        captured.dispatchActions.some(
          (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 0,
        ),
      ).toBe(true),
    );
    expect(captured.setOptionCalls.some((c: any) => c.opts?.notMerge === true)).toBe(true);

    const mainRestore = captured.dispatchActions.find(
      (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 0,
    );
    expect(mainRestore.targetNode.name).toBe("Other (7)");
    expect(mainRestore.targetNode).toBe(findOtherNode(treeRootFor(0)));
    // Landed in the Other drill level under the sector, not the sector root.
    expect(mainRestore.targetNode.parentNode?.name).toBe("Energy");
  });

  test("poll updates at the root dispatch no treemapRootToNode restore", async () => {
    const initial = Array.from({ length: 23 }, (_, i) => row(`S${i}`, "Energy", i + 1));
    const [rows, setRows] = createSignal<MarketRow[]>(initial);
    render(() => (
      <UIProvider>
        <MarketSectorTreemap rows={rows()} />
      </UIProvider>
    ));
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    captured.dispatchActions.length = 0;
    captured.setOptionCalls.length = 0;
    setRows(initial.slice(1));
    await vi.waitFor(() =>
      expect(captured.setOptionCalls.some((c: any) => c.opts?.notMerge === true)).toBe(true),
    );
    expect(
      captured.dispatchActions.some(
        (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 0,
      ),
    ).toBe(false);
  });

  test("expanding opens the fullscreen overlay and Escape closes it", async () => {
    await renderTreemap([row("A", "Energy", 3)]);
    expect(screen.queryByTestId("market-sector-fullscreen-modal")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("market-sector-map-expand"));
    expect(await screen.findByTestId("market-sector-fullscreen-modal")).toBeInTheDocument();
    expect(screen.getByTestId("market-sector-map-full-canvas")).toBeInTheDocument();
    expect(screen.queryByTestId("market-sector-map-canvas")).not.toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await vi.waitFor(() =>
      expect(screen.queryByTestId("market-sector-fullscreen-modal")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-sector-map-canvas")).toBeInTheDocument();
  });

  test("the close control also returns from the fullscreen overlay", async () => {
    await renderTreemap([row("A", "Energy", 3)]);
    fireEvent.click(screen.getByTestId("market-sector-map-expand"));
    await screen.findByTestId("market-sector-fullscreen-modal");
    fireEvent.click(screen.getByTestId("market-sector-fullscreen-modal-close"));
    await vi.waitFor(() =>
      expect(screen.queryByTestId("market-sector-fullscreen-modal")).not.toBeInTheDocument(),
    );
  });

  test("a sliver tile hides its label but keeps colour, tooltip datum and click", async () => {
    // Default sizing is market cap: the sliver is tiny by cap, not by change.
    const onSymbolClick = await renderTreemap([
      { ...row("HUGE", "Energy", 1000), marketCapCr: 1_805_376 },
      { ...row("TINY", "Energy", 0.2), marketCapCr: 12 },
    ]);
    const children = captured.option.series[0].data[0].children;
    const tiny = children.find((c: any) => c.name === "TINY");
    const huge = children.find((c: any) => c.name === "HUGE");
    // The canvas recolours by spreading the label, so show:false must survive.
    expect(tiny.label.show).toBe(false);
    expect(huge.label.show).toBe(true);
    expect(tiny.itemStyle.color).toBeTruthy();
    expect(tiny.name).toBe("TINY"); // full identity still reaches the tooltip
    captured.clickHandler?.({ data: tiny });
    expect(onSymbolClick).toHaveBeenCalledWith("TINY");
  });

  test("Size/Color controls are component-local: equal resizes, colour repaints, no save call", async () => {
    const onSizeByChange = vi.fn();
    render(() => (
      <UIProvider>
        <MarketSectorTreemap
          rows={[
            { ...row("A", "Energy", 3), marketCapCr: 100_000, perf1m: 8 },
            { ...row("B", "Energy", -1), marketCapCr: 1000, perf1m: -8 },
          ]}
          onSizeByChange={onSizeByChange}
        />
      </UIProvider>
    ));
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    const tilesOf = () =>
      captured.option.series[0].data.flatMap((p: any) => p.children ?? []);
    // Default: market-cap sizing (unequal areas), 1D colour.
    expect(new Set(tilesOf().map((c: any) => c.value)).size).toBe(2);
    const sizeSelect = screen
      .getByTestId("market-sector-map-size-mode")
      .querySelector("select") as HTMLSelectElement;
    fireEvent.input(sizeSelect, { target: { value: "equal" } });
    await vi.waitFor(() => expect(tilesOf().every((c: any) => c.value === 1)).toBe(true));
    const colorSelect = screen
      .getByTestId("market-sector-map-color-mode")
      .querySelector("select") as HTMLSelectElement;
    fireEvent.input(colorSelect, { target: { value: "perf_1m" } });
    await vi.waitFor(() =>
      expect(tilesOf().find((c: any) => c.name === "A").itemStyle.color).toBe(
        marketFixedTileColor("perf_1m", 8),
      ),
    );
    expect(tilesOf().find((c: any) => c.name === "B").itemStyle.color).toBe(
      marketFixedTileColor("perf_1m", -8),
    );
    // Unified selections never write the legacy persisted metric.
    expect(onSizeByChange).not.toHaveBeenCalled();
  });

  test("(f) colour follows the colour metric, saturated on its fixed domain", async () => {
    const rows = [
      { ...row("GAIN", "Energy", -4.8), perf1m: 29.3 },
      { ...row("LOSS", "IT", 2.1), perf1m: -12.9 },
    ];
    await renderTreemap(rows, vi.fn(), undefined, undefined, { colorBy: "perf_1m" });
    const sectorTiles = captured.option.series[0].data.flatMap((p: any) => p.children ?? []);
    const sectorGain = sectorTiles.find((c: any) => c.name === "GAIN");
    const sectorLoss = sectorTiles.find((c: any) => c.name === "LOSS");
    // ±10 fixed domain: both outliers saturate at opposite end stops.
    expect(sectorGain.itemStyle.color).toBe(marketFixedTileColor("perf_1m", 29.3));
    expect(sectorGain.itemStyle.color).toBe(marketFixedLerpRgb(100));
    expect(sectorLoss.itemStyle.color).toBe(marketFixedLerpRgb(0));
    expect(sectorGain.itemStyle.color).not.toBe(sectorLoss.itemStyle.color);
    expect(sectorGain.itemStyle.color).not.toBe(marketFixedTileColor("change_pct", -4.8));
    // Legend names the metric and prints fixed ticks, never the raw extremes.
    expect(screen.getByTestId("market-sector-map-color-label")).toHaveTextContent("1M %");
    expect(screen.getByTestId("market-sector-map-color-range")).toHaveTextContent("-10.0%");
    expect(screen.getByTestId("market-sector-map-color-range")).toHaveTextContent("+10.0%");
    expect(screen.getByTestId("market-sector-map-color-range")).not.toHaveTextContent("29.3");
  });
});

describe("fixed colour domain in the nested map", () => {
  const outlierRows = () => [
    { ...row("VIVIDEL", "Energy", -43), perf1m: -43 },
    { ...row("DOWN5", "Energy", -5), perf1m: -5 },
    { ...row("FLAT", "Energy", 0), perf1m: 0 },
    { ...row("UP5", "IT", 5), perf1m: 5 },
    { ...row("MELSTAR", "IT", 12026), perf1m: 12026 },
  ];
  test("(d) outliers saturate on the fixed 1M domain; backend aggregates are ignored", async () => {
    await renderTreemap(outlierRows(), vi.fn(), undefined, OUTLIER_AGGREGATES, { colorBy: "perf_1m" });
    const sector = captured.option.series[0].data.flatMap((p: any) => p.children ?? []);
    const sectorColors = Object.fromEntries(sector.map((c: any) => [c.name, c.itemStyle.color]));
    expect(sectorColors.MELSTAR).toBe(marketFixedLerpRgb(100));
    expect(sectorColors.VIVIDEL).toBe(marketFixedLerpRgb(0));
    expect(relativeLuminance(sectorColors.UP5)).toBeGreaterThan(relativeLuminance(sectorColors.FLAT));
  });

  test("(e) the legend prints fixed ticks and says values saturate beyond them", async () => {
    await renderTreemap(outlierRows(), vi.fn(), undefined, OUTLIER_AGGREGATES, { colorBy: "perf_1m" });
    const legend = screen.getByTestId("market-sector-map-legend");
    expect(legend).not.toHaveTextContent("12026");
    const range = screen.getByTestId("market-sector-map-color-range");
    expect(range).toHaveTextContent("-10.0%");
    expect(range).toHaveTextContent("+10.0%");
    expect(range).not.toHaveTextContent("≤");
    expect(screen.getByTestId("market-sector-map-color-clamp-note")).toHaveTextContent(/saturat/i);
  });
});

describe("MarketSectorTreemap — fixed colour domain (aggregates ignored)", () => {
  test("tiles and legend use the fixed domain, not aggregates.color_domains", async () => {
    const rows = [
      { ...row("MID", "Energy", 0), perf1m: 4 },
      { ...row("LOW", "Energy", 0), perf1m: -4 },
    ];
    const aggregates: MarketSnapshotAggregates = { color_domains: { perf_1m: { min: -2, max: 10 } } };
    await renderTreemap(rows, vi.fn(), undefined, aggregates, { colorBy: "perf_1m" });
    const tiles = captured.option.series[0].data.flatMap((p: any) => p.children ?? []);
    const mid = tiles.find((c: any) => c.name === "MID");
    const low = tiles.find((c: any) => c.name === "LOW");
    // Fixed ±10: +4 sits at 70% of the ramp. The aggregate ±2..10 window
    // (midpoint at +4) must NOT be consumed.
    expect(mid.itemStyle.color).toBe(marketFixedTileColor("perf_1m", 4));
    expect(mid.itemStyle.color).toBe(marketFixedLerpRgb(70));
    expect(low.itemStyle.color).toBe(marketFixedTileColor("perf_1m", -4));
    const range = screen.getByTestId("market-sector-map-color-range");
    expect(range).toHaveTextContent("-10.0%");
    expect(range).toHaveTextContent("+10.0%");
    expect(range).not.toHaveTextContent("-2.0%");
  });

  test("a missing colour metric keeps its tile at the neutral midpoint", async () => {
    const rows = [
      { ...row("ZERO", "Energy", 0), perf1m: 0 },
      { ...row("TOP", "Energy", 0), perf1m: 10 },
      { ...row("MISSING", "Energy", 0), perf1m: null },
    ];
    await renderTreemap(rows, vi.fn(), undefined, undefined, { colorBy: "perf_1m" });
    const tiles = captured.option.series[0].data.flatMap((p: any) => p.children ?? []);
    // Unified sizing keeps every row: MISSING tiles at neutral, datum null.
    expect(tiles.map((c: any) => c.name)).toContain("MISSING");
    const zero = tiles.find((c: any) => c.name === "ZERO");
    const missing = tiles.find((c: any) => c.name === "MISSING");
    expect(zero.itemStyle.color).toBe(marketFixedLerpRgb(50));
    expect(missing.itemStyle.color).toBe(marketFixedLerpRgb(50));
    expect(missing.colorNumeric).toBeNull();
    expect(missing.metricValue).toBe("—");
    expect(marketFixedTileColor("perf_1m", Number.NaN)).toBe(marketFixedLerpRgb(50));
  });
});

/** One unified component: sector-grouped and flat entry points paint identically. */
describe("MarketSectorTreemap — identical fixed fills in both groupings", () => {
  test("(c) the same value + metric paints the same fill grouped and flat", async () => {
    const rows = [
      { ...row("GAIN", "Energy", -4.8), perf1m: 29.3, perfW: 3 },
      { ...row("LOSS", "IT", 2.1), perf1m: -12.9, perfW: -3 },
    ];
    await renderTreemap(rows, vi.fn(), undefined, undefined, { colorBy: "perf_1m" });
    const grouped = Object.fromEntries(
      captured.option.series[0].data.flatMap((p: any) => p.children ?? []).map((c: any) => [c.name, c.itemStyle.color]),
    );
    expect(grouped.GAIN).toBe(marketFixedTileColor("perf_1m", 29.3));
    expect(grouped.LOSS).toBe(marketFixedTileColor("perf_1m", -12.9));

    captured.option = null;
    render(() => (
      <UIProvider>{VIS_RENDERERS.heatmap({ rows, colorBy: "perf_1m" })}</UIProvider>
    ));
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    const flat = Object.fromEntries(
      captured.option.series[0].data.flatMap((p: any) => p.children ?? []).map((c: any) => [c.name, c.itemStyle.color]),
    );
    expect(flat).toEqual(grouped);
  });

  test("(e) the legend bar paints the VIZ_SCALE_PNL ramp red → neutral → green", async () => {
    await renderTreemap([row("A", "Energy", 3), row("B", "IT", 5)]);
    expect(screen.getByTestId("market-sector-map-color-direction")).toHaveTextContent("red = down");
    const bar = screen.getByTestId("market-sector-map-color-bar") as HTMLElement;
    const style = bar.getAttribute("style")!;
    expect(style).toContain(VIZ_SCALE_PNL[0]!);
    expect(style).toContain(VIZ_SCALE_PNL[4]!);
    expect(style).toContain(VIZ_SCALE_PNL[8]!);
    expect(style.indexOf(VIZ_SCALE_PNL[0]!)).toBeLessThan(style.indexOf(VIZ_SCALE_PNL[8]!));
  });
});

/** Audit: both surfaces must read the same honest scale, including when empty. */
describe("MarketSectorTreemap — legend honesty audit", () => {
  const outlierRows = () => [
    { ...row("VIVIDEL", "Energy", -43), perf1m: -43 },
    { ...row("DOWN5", "Energy", -5), perf1m: -5 },
    { ...row("FLAT", "Energy", 0), perf1m: 0 },
    { ...row("UP5", "IT", 5), perf1m: 5 },
    { ...row("MELSTAR", "IT", 12026), perf1m: 12026 },
  ];

  test("(a)+(b) the legend names the colour metric and prints the fixed ticks", async () => {
    await renderTreemap(outlierRows(), vi.fn(), undefined, OUTLIER_AGGREGATES, { colorBy: "perf_1m" });
    const legend = screen.getByTestId("market-sector-map-legend");
    const range = screen.getByTestId("market-sector-map-color-range");
    expect(screen.getByTestId("market-sector-map-color-label")).toHaveTextContent("1M %");
    for (const tick of ["-10.0%", "-5.0%", "0.0%", "+5.0%", "+10.0%"]) {
      expect(range).toHaveTextContent(tick);
    }
    expect(legend).not.toHaveTextContent("12026");
    expect(legend).not.toHaveTextContent("≤");
    expect(screen.getByTestId("market-sector-map-color-direction")).toHaveTextContent(/red = down/i);
  });

  test("(c) the legend states direction as down → up on a fixed scale", async () => {
    await renderTreemap([row("A", "Energy", -5), row("B", "IT", 5)]);
    const direction = screen.getByTestId("market-sector-map-color-direction");
    expect(direction).toHaveTextContent("red = down · green = up");
    expect(direction.getAttribute("title") ?? "").toContain("fixed scale");
  });

  test("turnover size legend counts rows with missing traded value", async () => {
    const rows = [
      { ...row("HAVE1", "Energy", 1), valueTraded: 5000 },
      { ...row("HAVE2", "Energy", 1), valueTraded: null, volume: 10, close: 100 },
      { ...row("MISS", "Energy", 1), valueTraded: null, volume: null },
    ];
    await renderTreemap(rows);
    const sizeSelect = screen
      .getByTestId("market-sector-map-size-mode")
      .querySelector("select") as HTMLSelectElement;
    fireEvent.input(sizeSelect, { target: { value: "turnover" } });
    await vi.waitFor(() =>
      expect(screen.getByTestId("market-sector-map-size-note")).toHaveTextContent(
        "Size: Turnover · 1 missing",
      ),
    );
    expect(screen.getByTestId("market-sector-map-legend").getAttribute("title")).toContain(
      "Size: Turnover · 1 missing",
    );
  });

  test("default size legend is plain 'Size: Market cap' under the decoupled controls", async () => {
    await renderTreemap([row("A", "Energy", 3), row("B", "IT", 5)]);
    expect(screen.getByTestId("market-sector-map-size-note")).toHaveTextContent("Size: Market cap");
    expect(screen.getByTestId("market-sector-map-size-note").textContent).not.toContain("√");
    expect(screen.getByTestId("market-sector-map-legend").getAttribute("title")).toContain(
      "Size: Market cap",
    );
  });

  test("(d) the legend wraps inside the panel instead of overflowing it", async () => {
    await renderTreemap(outlierRows(), vi.fn(), undefined, OUTLIER_AGGREGATES, { colorBy: "perf_1m" });
    const legend = screen.getByTestId("market-sector-map-legend");
    expect(legend).toHaveClass("flex-wrap");
    expect(legend).toHaveClass("h-auto");
    expect(legend).toHaveClass("min-h-8");
    expect(legend).toHaveClass("py-1");
    expect(legend.className).not.toContain("whitespace-nowrap");
    expect(legend.className).not.toMatch(/(^|\s)h-8(\s|$)/);

    // Direction and ticks stay visible at every width (no narrow-only band).
    expect(screen.getByTestId("market-sector-map-color-direction")).toHaveTextContent("red = down");
    expect(screen.getByTestId("market-sector-map-color-range")).toHaveTextContent("-10.0%");
    expect(screen.getByTestId("market-sector-map-color-ticks")).toBeInTheDocument();
    expect(screen.queryByTestId("market-sector-map-narrow-notes")).not.toBeInTheDocument();

    const title = legend.getAttribute("title") ?? "";
    expect(title).toContain("Size: Market cap");
    expect(title).toContain("1M % fixed scale");
    expect(title).toContain("saturates beyond bounds");
  });

  test("(b) the treemap hides the legend when there are no rows", async () => {
    await renderTreemap([]);
    expect(screen.queryByTestId("market-sector-map-legend")).not.toBeInTheDocument();
  });

  test("(e) the five 1D ticks are visible text at the default colour", async () => {
    await renderTreemap([row("A", "Energy", -5), row("B", "IT", 5)]);
    const ticks = screen.getByTestId("market-sector-map-color-ticks");
    for (const tick of ["-3.0%", "-1.5%", "0.0%", "+1.5%", "+3.0%"]) {
      expect(ticks).toHaveTextContent(tick);
    }
    expect(screen.getByTestId("market-sector-map-color-clamp-note")).toHaveTextContent(
      "saturates beyond bounds",
    );
  });

  test("(empty) zero rows show a readable message and no canvas", async () => {
    await renderTreemap([]);
    const empty = screen.getByTestId("market-sector-map-empty");
    expect(empty).toBeInTheDocument();
    expect(empty).toHaveTextContent("No sector data in the current filter.");
    // Canvas fill mode: grows to fill the tall panel and centres, like the
    // heatmap empty overlay — not the compact flex-none strip list modes use.
    expect(empty).toHaveClass("flex-1", "min-h-0", "items-center", "justify-center");
    expect(empty).not.toHaveClass("flex-none");
    expect(screen.queryByTestId("market-sector-map-canvas")).not.toBeInTheDocument();
  });

  test("(empty) one row shows the canvas and no empty message", async () => {
    await renderTreemap([row("A", "Energy", 3)]);
    expect(screen.queryByTestId("market-sector-map-empty")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-sector-map-canvas")).toBeInTheDocument();
  });

  test("(empty) the message wraps at 390 with no clipping or fixed width", async () => {
    await renderTreemap([]);
    const empty = screen.getByTestId("market-sector-map-empty");
    expect(empty.className).not.toContain("overflow-hidden");
    expect(empty.className).toContain("min-w-0");
    expect(empty.className).not.toMatch(/(?:^|\s)(?:w|max-w)-\d/);
    expect(empty.className).not.toContain("w-[");
    const message = empty.querySelector("span") as HTMLElement;
    expect(message.className).not.toContain("whitespace-nowrap");
  });
});

describe("MarketSectorTreemap — stock tile logos", () => {
  let origIdle: unknown;
  let origCancel: unknown;

  beforeEach(() => {
    const win = window as unknown as Record<string, unknown>;
    origIdle = win.requestIdleCallback;
    origCancel = win.cancelIdleCallback;
    win.requestIdleCallback = (cb: () => void) => {
      cb();
      return 1;
    };
    win.cancelIdleCallback = () => {};
  });

  afterEach(() => {
    const win = window as unknown as Record<string, unknown>;
    if (origIdle === undefined) delete win.requestIdleCallback;
    else win.requestIdleCallback = origIdle;
    if (origCancel === undefined) delete win.cancelIdleCallback;
    else win.cancelIdleCallback = origCancel;
  });

  const overlayChildren = () =>
    (captured.option.series[1].data as any[]).flatMap((p: any) => p.children ?? []);
  const logoChild = (name: string) => overlayChildren().find((c: any) => c.name === name);
  const turnOnLogos = async () => {
    fireEvent.click(screen.getByTestId("market-sector-map-logos"));
    await vi.waitFor(() => expect(captured.option.series).toHaveLength(2), { timeout: 3000 });
  };

  test("tiles below the side-ratio gate hide their logo; the badge must fit above the centred label", () => {
    expect(SECTOR_TREEMAP_LOGO_MAX_TILES).toBe(24);
    // √(9/100)=0.30 and √(12/100)≈0.346 are below the 0.35 side-ratio gate.
    expect(sectorTileLogoSizePx({ area: 9, largestLogoArea: 100 })).toBeNull();
    expect(sectorTileLogoSizePx({ area: 12, largestLogoArea: 100 })).toBeNull();
    expect(sectorTileLogoSizePx({ area: 0, largestLogoArea: 100 })).toBeNull();
    // 1000x1000 box: area 3721 of 1e6 total => estimated side 61px. With the
    // centred text shown, (61-28)/2-6-4 <16px fits, so the logo hides.
    const fit = { area: 3721, largestLogoArea: 3721, totalArea: 1_000_000, widthPx: 1000, heightPx: 1000 };
    expect(sectorTileLogoSizePx(fit)).toBeNull();
    expect(sectorTileLogoSizePx({ ...fit, mainLabelShown: false })).toBe(20);
  });

  test("logos are off by default: no overlay series in the option", async () => {
    await renderTreemap([
      { ...row("BIG", "Energy", 100), logoid: "big-co", marketCapCr: 10_000 },
    ]);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    expect(captured.option.series).toHaveLength(1);
    expect(
      (screen.getByTestId("market-sector-map-logos") as HTMLInputElement).checked,
    ).toBe(false);
  });

  test("largest labelled stock tiles carry insideTop rich-text logos; sector parents never do", async () => {
    // Default sizing is market cap: BIG is 4× MID by cap (the old 100:25).
    await renderTreemap([
      { ...row("BIG", "Energy", 100), logoid: "big-co", marketCapCr: 10_000 },
      { ...row("MID", "Energy", 25), logoid: "mid-co", marketCapCr: 2500 },
    ]);
    await vi.waitFor(() => expect(captured.option.series).toHaveLength(1));
    await turnOnLogos();
    await vi.waitFor(() => expect(logoChild("BIG")?.label?.show).toBe(true), { timeout: 3000 });

    const overlay = captured.option.series[1];
    expect(overlay.silent).toBe(true);
    expect(overlay.animation).toBe(false);
    expect(overlay.color).toEqual(["transparent"]);
    expect(overlay.tooltip).toEqual({ show: false });
    // Same nested values as the main series, so badges land on their tiles.
    expect(overlay.data.map((d: any) => [d.name, d.value])).toEqual(
      captured.option.series[0].data.map((d: any) => [d.name, d.value]),
    );

    const big = logoChild("BIG");
    expect(big.label.position).toBe("insideTop");
    expect(big.label.padding).toBe(SECTOR_TREEMAP_LOGO_TOP_PADDING_PX);
    expect(big.label.formatter).toBe("{logo|}");
    expect(big.label.rich.logo.width).toBe(36);
    expect(big.label.rich.logo.height).toBe(36);
    expect(big.label.rich.logo.backgroundColor.image).toContain("/api/logos/big-co.svg");
    expect(big.value).toBe(captured.option.series[0].data[0].children.find((c: any) => c.name === "BIG").value);

    // √(25/100) of the largest logo tile's badge.
    expect(logoChild("MID").label.rich.logo.width).toBe(18);
    expect(logoChild("MID").label.rich.logo.backgroundColor.image).toContain("/api/logos/mid-co.svg");

    // Sector parents are containers: no badge, no rich text at all.
    for (const parent of overlay.data) {
      expect(parent.sectorParent).toBe(true);
      expect(parent.label.show).toBe(false);
      expect(parent.label.rich).toBeUndefined();
    }
    // Main-series labels are untouched by the overlay.
    expect(captured.option.series[0].data[0].children.find((c: any) => c.name === "BIG").label.show).toBe(true);
  });

  test("a symbol without a logoid resolves through the symbol endpoint with the exchange prefix stripped", async () => {
    await renderTreemap([row("NASDAQ:AAPL", "IT", 10)]);
    await turnOnLogos();
    await vi.waitFor(() => expect(logoChild("NASDAQ:AAPL")?.label?.show).toBe(true), { timeout: 3000 });
    const tile = logoChild("NASDAQ:AAPL");
    expect(tile.label.rich.logo.backgroundColor.image).toContain("/api/logos/symbol/AAPL.svg");
    expect(tile.label.rich.logo.backgroundColor.image).not.toContain("NASDAQ");
    // Tile identity (name/value) is the layout/click datum — untouched.
    expect(tile.name).toBe("NASDAQ:AAPL");
  });

  test("a sliver tile whose label is gated off also gets no logo", async () => {
    await renderTreemap([
      { ...row("HUGE", "Energy", 1000), marketCapCr: 1_805_376 },
      { ...row("TINY", "Energy", 0.2), marketCapCr: 12 },
    ]);
    await turnOnLogos();
    await vi.waitFor(() => expect(logoChild("HUGE")?.label?.show).toBe(true), { timeout: 3000 });
    expect(logoChild("TINY").label.show).toBe(false);
    expect(logoChild("TINY").label.rich).toBeUndefined();
  });

  test("the Other (n) rollup never gets a logo", async () => {
    const rows = Array.from({ length: 22 }, (_, i) => ({
      ...row(`O${i}`, "Energy", 22 - i),
      marketCapCr: (22 - i) * 1000,
    }));
    await renderTreemap(rows);
    await turnOnLogos();
    await vi.waitFor(() => expect(logoChild("O0")?.label?.show).toBe(true), { timeout: 3000 });
    const other = overlayChildren().find((c: any) => c.isOther);
    expect(other.name).toBe("Other (2)");
    expect(other.label.show).toBe(false);
    expect(other.label.rich).toBeUndefined();
    expect(other.label.rich?.logo?.backgroundColor?.image).toBeUndefined();
  });

  test("tail stocks under Other carry logo badges and the overlay mirrors leafDepth 2", async () => {
    // Comparable caps: tail tiles pass the builder label gate against
    // Other's own total, and plain symbols resolve via the endpoint. Caps
    // 30..9 (×1000 Cr) leave a 2-stock tail — the single "Other (2)".
    const rows = Array.from({ length: 22 }, (_, i) => ({
      ...row(`T${i}`, "Energy", 30 - i),
      marketCapCr: (30 - i) * 1000,
    }));
    await renderTreemap(rows);
    await turnOnLogos();
    const otherOverlay = () =>
      (captured.option.series[1].data as any[])
        .flatMap((p: any) => p.children ?? [])
        .find((c: any) => c.isOther);
    await vi.waitFor(() =>
      expect((otherOverlay()?.children ?? []).some((c: any) => c.label?.show === true)).toBe(true),
    );
    expect(captured.option.series[1].leafDepth).toBe(2);
    const other = otherOverlay();
    expect(other.name).toBe("Other (2)");
    // The rollup itself never gets a badge; its drilled tail stocks do.
    expect(other.label.show).toBe(false);
    const tailLogo = other.children.find((c: any) => c.label?.show === true);
    expect(tailLogo).toBeTruthy();
    expect(tailLogo.label.formatter).toBe("{logo|}");
    expect(tailLogo.label.position).toBe("insideTop");
    expect(tailLogo.label.padding).toBe(SECTOR_TREEMAP_LOGO_TOP_PADDING_PX);
    expect(tailLogo.label.rich.logo.width).toBeGreaterThan(0);
    expect(tailLogo.label.rich.logo.height).toBe(tailLogo.label.rich.logo.width);
    expect(tailLogo.label.rich.logo.backgroundColor.image).toBeTruthy();
    expect(tailLogo.label.rich.logo.backgroundColor.image).toContain("/api/logos/symbol/");
  });

  test("badges are capped at the 24 largest eligible tiles by area", async () => {
    // Caps 100..71 across three sectors: every tile passes the builder's
    // label gate and the 0.35 side-ratio gate, so only the 24 cap can hide
    // the six smallest.
    const rows = Array.from({ length: 30 }, (_, i) => ({
      ...row(`S${String(i).padStart(2, "0")}`, `Sec${Math.floor(i / 10)}`, 100 - i),
      marketCapCr: (100 - i) * 1000,
    }));
    await renderTreemap(rows);
    await turnOnLogos();
    await vi.waitFor(() => expect(logoChild("S00")?.label?.show).toBe(true), { timeout: 3000 });
    const shown = overlayChildren().filter((c: any) => c.label?.show === true);
    expect(shown).toHaveLength(SECTOR_TREEMAP_LOGO_MAX_TILES);
    expect(shown.map((c: any) => c.name)).toEqual(
      Array.from({ length: 24 }, (_, i) => `S${String(i).padStart(2, "0")}`),
    );
    for (const name of ["S24", "S29"]) {
      expect(logoChild(name).label.show).toBe(false);
      expect(logoChild(name).label.rich).toBeUndefined();
    }
  });

  test("with logos on, poll updates restore the drilled Other root on both series", async () => {
    const initial = Array.from({ length: 23 }, (_, i) => ({
      ...row(`S${i}`, "Energy", i + 1),
      marketCapCr: (i + 1) * 1000,
    }));
    const [rows, setRows] = createSignal<MarketRow[]>(initial);
    render(() => (
      <UIProvider>
        <MarketSectorTreemap rows={rows()} />
      </UIProvider>
    ));
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    await turnOnLogos();
    await vi.waitFor(() => expect(findOtherNode(treeRootFor(0))?.name).toBe("Other (3)"));
    await vi.waitFor(() => expect(findOtherNode(treeRootFor(1))?.name).toBe("Other (3)"));

    captured.chart.__setViewRoot(0, findOtherNode(treeRootFor(0)));
    captured.chart.__setViewRoot(1, findOtherNode(treeRootFor(1)));
    captured.dispatchActions.length = 0;
    captured.setOptionCalls.length = 0;

    setRows(initial.slice(1));
    await vi.waitFor(() =>
      expect(
        captured.dispatchActions.some(
          (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 0,
        ),
      ).toBe(true),
    );
    // The idle logo flip can rebuild the option (and its mock trees) once
    // more after the poll, so the restoring dispatch that counts is the LAST.
    await vi.waitFor(() => {
      const restores = captured.dispatchActions.filter(
        (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 1,
      );
      expect(restores.length).toBeGreaterThan(0);
      expect(restores[restores.length - 1].targetNode).toBe(findOtherNode(treeRootFor(1)));
    });
    const restores = captured.dispatchActions.filter(
      (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 1,
    );
    const overlayRestore = restores[restores.length - 1];
    expect(overlayRestore.targetNode.name).toBe("Other (2)");
  });
});

describe("unified treemap registration and grouping", () => {
  const groupedRows = () => [
    { ...row("A", "Energy", 3), marketCapCr: 3000 },
    { ...row("B", "IT", 5), marketCapCr: 5000 },
  ];

  test("heatmap entry opens flat; sector entry opens nested (same surface)", async () => {
    render(() => <UIProvider>{VIS_RENDERERS.heatmap({ rows: groupedRows() })}</UIProvider>);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    const flatParents = captured.option.series[0].data;
    expect(flatParents).toHaveLength(1);
    expect(flatParents[0].name).toBe("");
    expect(flatParents[0].children.map((c: any) => c.name).sort()).toEqual(["A", "B"]);
    cleanup();

    captured.option = null;
    render(() => <UIProvider>{VIS_RENDERERS.sector({ rows: groupedRows() })}</UIProvider>);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    const sectorParents = captured.option.series[0].data;
    expect(sectorParents.map((p: any) => p.name).sort()).toEqual(["Energy", "IT"]);
    expect(sectorParents.every((p: any) => p.sectorParent === true)).toBe(true);
  });

  test("Group by control switches flat ↔ sector without remounting signals", async () => {
    await renderTreemap(groupedRows());
    const groupSelect = screen
      .getByTestId("market-sector-map-group-mode")
      .querySelector("select") as HTMLSelectElement;
    fireEvent.input(groupSelect, { target: { value: "none" } });
    await vi.waitFor(() =>
      expect(captured.option.series[0].data[0].name).toBe(""),
    );
    expect(captured.option.series[0].data[0].children).toHaveLength(2);
    captured.option = null;
    fireEvent.input(groupSelect, { target: { value: "sector" } });
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    expect(
      captured.option.series[0].data.map((p: any) => p.name).sort(),
    ).toEqual(["Energy", "IT"]);
  });

  test("defaults: Market cap size, 1D % colour, logos off", async () => {
    await renderTreemap(groupedRows());
    const sizeSelect = screen.getByTestId("market-sector-map-size-mode").querySelector("select") as HTMLSelectElement;
    const colorSelect = screen.getByTestId("market-sector-map-color-mode").querySelector("select") as HTMLSelectElement;
    expect(sizeSelect.value).toBe("market_cap");
    expect(colorSelect.value).toBe("change_pct");
    expect(captured.option.series).toHaveLength(1);
    expect(screen.getByTestId("market-sector-map-size-note")).toHaveTextContent("Size: Market cap");
    expect(screen.getByTestId("market-sector-map-color-label")).toHaveTextContent("1D %");
  });
});
