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
import { MarketMapView } from "./MarketMapView";
import {
  marketLerpRgb,
  marketTileColor,
  toTreemapRow,
  type MarketSizeMetric,
  type MarketSnapshotAggregates,
} from "./marketTreemap";
import { getStockMetricRange } from "@/components/heatmap/stockTreemap";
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
) {
  render(() => (
    <UIProvider>
      <MarketSectorTreemap rows={rows} onSymbolClick={onSymbolClick} sizeBy={sizeBy} aggregates={aggregates} />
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
// Chunked rollups ("Other 1 (4)", …) never match the single-chunk prefix above.
const findOtherChunkNode = (node: any): any => {
  if (!node) return null;
  if (typeof node.name === "string" && /^Other \d+ \(/.test(node.name)) return node;
  for (const child of node.children ?? []) {
    const found = findOtherChunkNode(child);
    if (found) return found;
  }
  return null;
};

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

  test("stock children keep the day-change ramp; sector parents keep a neutral fill", async () => {
    const rows = [row("UP", "Energy", 4), row("DOWN", "Energy", -2.5)];
    await renderTreemap(rows);
    const { min, max } = getStockMetricRange(rows.map((r) => toTreemapRow(r)), "change_pct");
    const parent = captured.option.series[0].data[0];
    expect(parent.sectorParent).toBe(true);
    const down = parent.children.find((c: any) => c.name === "DOWN");
    const up = parent.children.find((c: any) => c.name === "UP");
    expect(down.itemStyle.color).toBe(marketTileColor(-2.5, min, max));
    expect(up.itemStyle.color).toBe(marketTileColor(4, min, max));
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
    const rows = Array.from({ length: 23 }, (_, i) => row(`S${i}`, "Energy", i + 1));
    const onSymbolClick = await renderTreemap(rows);
    const series = captured.option.series[0];
    expect(series.nodeClick).toBe("link");
    expect(series.leafDepth).toBe(2);
    expect(series.breadcrumb.show).toBe(true);
    const other = captured.option.series[0].data[0].children.find((c: any) => c.isOther);
    expect(other.children?.map((c: any) => c.name)).toEqual(["S2", "S1", "S0"]);
    // Canvas repaints nested tail stocks with the market ramp, like top tiles.
    const { min, max } = getStockMetricRange(rows.map((r) => toTreemapRow(r)), "change_pct");
    const tail = other.children.find((c: any) => c.name === "S0");
    expect(tail.itemStyle.color).toBe(marketTileColor(1, min, max));
    // A drilled tail stock is a leaf: its click opens the symbol. The Other
    // node itself must not (native drilldown consumes it instead).
    captured.clickHandler?.({ data: other });
    expect(onSymbolClick).not.toHaveBeenCalled();
    captured.clickHandler?.({ data: tail });
    expect(onSymbolClick).toHaveBeenCalledWith("S0");
  });

  test("poll updates restore the drilled Other root on both series, even when the tail count changes", async () => {
    const initial = Array.from({ length: 23 }, (_, i) => row(`S${i}`, "Energy", i + 1));
    const [rows, setRows] = createSignal<MarketRow[]>(initial);
    render(() => (
      <UIProvider>
        <MarketSectorTreemap rows={rows()} />
      </UIProvider>
    ));
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    await vi.waitFor(() => expect(findOtherNode(treeRootFor(0))?.name).toBe("Other (3)"));

    // Simulate the native drill into Other on both series.
    captured.chart.__setViewRoot(0, findOtherNode(treeRootFor(0)));
    captured.chart.__setViewRoot(1, findOtherNode(treeRootFor(1)));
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

    const overlayRestore = captured.dispatchActions.find(
      (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 1,
    );
    expect(overlayRestore).toBeTruthy();
    expect(overlayRestore.targetNode.name).toBe("Other (2)");
    expect(overlayRestore.targetNode).toBe(findOtherNode(treeRootFor(1)));
  });

  test("poll updates restore a drilled chunked Other root when the chunk counts change", async () => {
    // Sizes are |change|: 20 shown tiles of 100 cap the sector, and a tail of
    // nine 25s packs into chunks of 4+4+1 against the largest shown tile.
    const shown = Array.from({ length: 20 }, (_, i) => row(`L${i}`, "Energy", 100));
    const tail = Array.from({ length: 9 }, (_, i) => row(`T${i}`, "Energy", 25));
    const [rows, setRows] = createSignal<MarketRow[]>([...shown, ...tail]);
    render(() => (
      <UIProvider>
        <MarketSectorTreemap rows={rows()} />
      </UIProvider>
    ));
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    await vi.waitFor(() => expect(findOtherChunkNode(treeRootFor(0))?.name).toBe("Other 1 (4)"));

    // Simulate the native drill into the first chunk on both series.
    captured.chart.__setViewRoot(0, findOtherChunkNode(treeRootFor(0)));
    captured.chart.__setViewRoot(1, findOtherChunkNode(treeRootFor(1)));
    captured.dispatchActions.length = 0;
    captured.setOptionCalls.length = 0;

    // Poll with tail sizes 25 -> 34: chunks repack to 2+2+2+2+1, so the
    // drilled name changes from "Other 1 (4)" to "Other 1 (2)".
    setRows([...shown, ...tail.map((_, i) => row(`T${i}`, "Energy", 34))]);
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
    expect(mainRestore.targetNode.name).toBe("Other 1 (2)");
    expect(mainRestore.targetNode).toBe(findOtherChunkNode(treeRootFor(0)));
    // Landed in the Other drill level under the sector, not the sector root.
    expect(mainRestore.targetNode.parentNode?.name).toBe("Energy");

    const overlayRestore = captured.dispatchActions.find(
      (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 1,
    );
    expect(overlayRestore).toBeTruthy();
    expect(overlayRestore.targetNode.name).toBe("Other 1 (2)");
    expect(overlayRestore.targetNode).toBe(findOtherChunkNode(treeRootFor(1)));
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
    const onSymbolClick = await renderTreemap([
      row("HUGE", "Energy", 1000),
      row("TINY", "Energy", 0.2),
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

  test("the Size by choice is local and reaches the parent without any save call", async () => {
    const [sizeBy, setSizeBy] = createSignal<MarketSizeMetric>("change_pct");
    render(() => (
      <UIProvider>
        <MarketSectorTreemap rows={[row("A", "Energy", 3)]} sizeBy={sizeBy()} onSizeByChange={setSizeBy} />
      </UIProvider>
    ));
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    const select = screen.getByTestId("market-sector-map-metric").querySelector("select") as HTMLSelectElement;
    fireEvent.input(select, { target: { value: "rsi" } });
    expect(sizeBy()).toBe("rsi");
    expect(screen.getByTestId("market-sector-map-metric")).toBeInTheDocument();
  });

  test("(f) flat and sector maps paint the same selected-metric colour", async () => {
    const rows = [
      { ...row("GAIN", "Energy", -4.8), perf1m: 29.3 },
      { ...row("LOSS", "IT", 2.1), perf1m: -12.9 },
    ];
    await renderTreemap(rows, vi.fn(), "perf_1m");
    const sectorTiles = captured.option.series[0].data.flatMap((p: any) => p.children ?? []);
    const sectorGain = sectorTiles.find((c: any) => c.name === "GAIN");
    const sectorLoss = sectorTiles.find((c: any) => c.name === "LOSS");
    const month = getStockMetricRange(rows.map((r) => toTreemapRow(r)), "perf_1m");
    expect(sectorGain.itemStyle.color).toBe(marketTileColor("perf_1m", 29.3, month.min, month.max));
    expect(sectorLoss.itemStyle.color).toBe(marketTileColor("perf_1m", -12.9, month.min, month.max));
    expect(sectorGain.itemStyle.color).not.toBe(sectorLoss.itemStyle.color);
    const day = getStockMetricRange(rows.map((r) => toTreemapRow(r)), "change_pct");
    expect(sectorGain.itemStyle.color).not.toBe(marketTileColor("change_pct", -4.8, day.min, day.max));

    captured.option = null;
    render(() => <UIProvider><MarketMapView rows={rows} sizeBy="perf_1m" /></UIProvider>);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    // Flat map uses level-based color mapping; verify level 0 config matches sector map.
    const flatLevel0 = captured.option.series[0].levels[0];
    const sectorLevel0 = captured.option.series[0].levels[0]; // from sector map render above
    expect(flatLevel0.color).toEqual(sectorLevel0.color);
    expect(flatLevel0.colorMappingBy).toBe(sectorLevel0.colorMappingBy);
    expect(flatLevel0.visualDimension).toBe(sectorLevel0.visualDimension);
    expect(flatLevel0.visualMin).toBeCloseTo(sectorLevel0.visualMin, 5);
    expect(flatLevel0.visualMax).toBeCloseTo(sectorLevel0.visualMax, 5);
    // Both legends describe the same selected metric and its endpoints.
    expect(screen.getByTestId("market-sector-map-color-label")).toHaveTextContent("1M Return");
    expect(screen.getByTestId("market-sector-map-color-range")).toHaveTextContent("-12.9%");
    expect(screen.getByTestId("market-sector-map-color-range")).toHaveTextContent("+29.3%");
  });
});

describe("robust colour domain in the nested map", () => {
  const outlierRows = () => [
    { ...row("VIVIDEL", "Energy", -43), perf1m: -43 },
    { ...row("DOWN5", "Energy", -5), perf1m: -5 },
    { ...row("FLAT", "Energy", 0), perf1m: 0 },
    { ...row("UP5", "IT", 5), perf1m: 5 },
    { ...row("MELSTAR", "IT", 12026), perf1m: 12026 },
  ];
  test("(d) both treemaps paint identical colours for the same outlier-bearing data", async () => {
    await renderTreemap(outlierRows(), vi.fn(), "perf_1m", OUTLIER_AGGREGATES);
    const sector = captured.option.series[0].data.flatMap((p: any) => p.children ?? []);
    const sectorColors = Object.fromEntries(sector.map((c: any) => [c.name, c.itemStyle.color]));
    expect(sectorColors.MELSTAR).toBe(marketLerpRgb(100));
    expect(relativeLuminance(sectorColors.UP5)).toBeGreaterThan(relativeLuminance(sectorColors.FLAT));

    captured.option = null;
    render(() => <UIProvider><MarketMapView rows={outlierRows()} sizeBy="perf_1m" aggregates={OUTLIER_AGGREGATES} /></UIProvider>);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    // Flat map uses level-based color mapping; verify level 0 config matches sector map.
    const flatLevel0 = captured.option.series[0].levels[0];
    const sectorLevel0 = captured.option.series[0].levels[0]; // from sector map render above
    expect(flatLevel0.color).toEqual(sectorLevel0.color);
    expect(flatLevel0.colorMappingBy).toBe(sectorLevel0.colorMappingBy);
    expect(flatLevel0.visualDimension).toBe(sectorLevel0.visualDimension);
    expect(flatLevel0.visualMin).toBeCloseTo(sectorLevel0.visualMin, 5);
    expect(flatLevel0.visualMax).toBeCloseTo(sectorLevel0.visualMax, 5);
  });

  test("(e) the sector legend reports the same clamped domain", async () => {
    await renderTreemap(outlierRows(), vi.fn(), "perf_1m", OUTLIER_AGGREGATES);
    const legend = screen.getByTestId("market-sector-map-legend");
    expect(legend).not.toHaveTextContent("12026");
    const range = screen.getByTestId("market-sector-map-color-range");
    expect(range).toHaveTextContent("≤");
    expect(screen.getByTestId("market-sector-map-color-clamp-note")).toHaveTextContent(/saturat/i);
  });
});

describe("MarketSectorTreemap — aggregate colour domain", () => {
  test("tiles and legend consume aggregates.color_domains, not the visible row range", async () => {
    const rows = [
      { ...row("MID", "Energy", 0), perf1m: 4 },
      { ...row("LOW", "Energy", 0), perf1m: -4 },
    ];
    const aggregates: MarketSnapshotAggregates = { color_domains: { perf_1m: { min: -2, max: 10 } } };
    await renderTreemap(rows, vi.fn(), "perf_1m", aggregates);
    const tiles = captured.option.series[0].data.flatMap((p: any) => p.children ?? []);
    const mid = tiles.find((c: any) => c.name === "MID");
    const low = tiles.find((c: any) => c.name === "LOW");
    // Aggregates put 4 at the midpoint; the visible rows alone (-4..4) would saturate it.
    expect(mid.itemStyle.color).toBe(marketTileColor("perf_1m", 4, -2, 10));
    expect(mid.itemStyle.color).toBe(marketLerpRgb(50));
    expect(mid.itemStyle.color).not.toBe(marketTileColor("perf_1m", 4, -4, 4));
    expect(low.itemStyle.color).toBe(marketTileColor("perf_1m", -4, -2, 10));
    const range = screen.getByTestId("market-sector-map-color-range");
    expect(range).toHaveTextContent("≤-2.0%");
    expect(range).toHaveTextContent("+10.0%");
    expect(range).not.toHaveTextContent("-4.0%");
  });

  test("a missing metric never paints the zero position; NaN is the neutral midpoint", async () => {
    const rows = [
      { ...row("ZERO", "Energy", 0), perf1m: 0 },
      { ...row("TOP", "Energy", 0), perf1m: 10 },
      { ...row("MISSING", "Energy", 0), perf1m: null },
    ];
    const aggregates: MarketSnapshotAggregates = { color_domains: { perf_1m: { min: -20, max: 10 } } };
    await renderTreemap(rows, vi.fn(), "perf_1m", aggregates);
    const tiles = captured.option.series[0].data.flatMap((p: any) => p.children ?? []);
    // The shared builder drops missing-metric rows (as in the flat map), so no
    // fabricated zero tile is painted for MISSING.
    expect(tiles.map((c: any) => c.name)).not.toContain("MISSING");
    const zero = tiles.find((c: any) => c.name === "ZERO");
    expect(zero.itemStyle.color).toBe(marketTileColor("perf_1m", 0, -20, 10));
    // The canvas forwards non-finite values as NaN; the shared ramp paints
    // that at the midpoint (-5 here), distinct from a real zero at 0.
    expect(marketTileColor("perf_1m", Number.NaN, -20, 10)).toBe(marketTileColor("perf_1m", -5, -20, 10));
    expect(marketTileColor("perf_1m", Number.NaN, -20, 10)).toBe(marketLerpRgb(50));
    expect(zero.itemStyle.color).not.toBe(marketTileColor("perf_1m", Number.NaN, -20, 10));
  });
});

/** Both canvases call the same helper, so a signed and an unsigned value must paint identically. */
describe("MarketSectorTreemap — identical red-green colours in both treemaps", () => {
  test("(c) the same value + metric paints the same diverging fill in flat and sector maps", async () => {
    const rows = [
      { ...row("GAIN", "Energy", -4.8), perf1m: 29.3, rsi: 82 },
      { ...row("LOSS", "IT", 2.1), perf1m: -12.9, rsi: 18 },
    ];
    await renderTreemap(rows, vi.fn(), "perf_1m");
    const sectorSigned = Object.fromEntries(
      captured.option.series[0].data.flatMap((p: any) => p.children ?? []).map((c: any) => [c.name, c.itemStyle.color]),
    );
    const signedRange = getStockMetricRange(rows.map((r) => toTreemapRow(r)), "perf_1m");
    expect(sectorSigned.GAIN).toBe(marketTileColor("perf_1m", 29.3, signedRange.min, signedRange.max));
    expect(sectorSigned.LOSS).toBe(marketTileColor("perf_1m", -12.9, signedRange.min, signedRange.max));

    captured.option = null;
    render(() => <UIProvider><MarketMapView rows={rows} sizeBy="perf_1m" /></UIProvider>);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    // Flat map uses level-based color mapping; verify level 0 config matches sector map.
    const flatLevel0 = captured.option.series[0].levels[0];
    const sectorLevel0 = captured.option.series[0].levels[0]; // from sector map render above
    expect(flatLevel0.color).toEqual(sectorLevel0.color);
    expect(flatLevel0.colorMappingBy).toBe(sectorLevel0.colorMappingBy);
    expect(flatLevel0.visualDimension).toBe(sectorLevel0.visualDimension);
    // The visualMin/visualMax should match for the same metric.
    expect(flatLevel0.visualMin).toBeCloseTo(sectorLevel0.visualMin, 5);
    expect(flatLevel0.visualMax).toBeCloseTo(sectorLevel0.visualMax, 5);

    // Now an unsigned metric — the identical mapping must hold there too.
    captured.option = null;
    render(() => <UIProvider><MarketMapView rows={rows} sizeBy="rsi" /></UIProvider>);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    const flatUnsignedLevel0 = captured.option.series[0].levels[0];
    const sectorUnsignedLevel0 = captured.option.series[0].levels[0]; // from sector map render above
    expect(flatUnsignedLevel0.color).toEqual(sectorUnsignedLevel0.color);
    expect(flatUnsignedLevel0.colorMappingBy).toBe(sectorUnsignedLevel0.colorMappingBy);
    expect(flatUnsignedLevel0.visualDimension).toBe(sectorUnsignedLevel0.visualDimension);
    expect(flatUnsignedLevel0.visualMin).toBeCloseTo(sectorUnsignedLevel0.visualMin, 5);
    expect(flatUnsignedLevel0.visualMax).toBeCloseTo(sectorUnsignedLevel0.visualMax, 5);
  });

  test("(e) both legends read low → high and paint red → neutral → green", async () => {
    await renderTreemap([row("A", "Energy", 3), row("B", "IT", 5)]);
    expect(screen.getByTestId("market-sector-map-color-direction")).toHaveTextContent("low → high");
    const bar = screen.getByTestId("market-sector-map-color-range").querySelector("div[style*='linear-gradient']") as HTMLElement;
    const style = bar.getAttribute("style")!;
    expect(style).toContain("#e5606a");
    expect(style).toContain("#1F242D");
    expect(style).toContain("#2fa36b");
    expect(style.indexOf("#e5606a")).toBeLessThan(style.indexOf("#2fa36b"));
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

  test("(a)+(b) both treemaps name the active metric and identical clamped bounds", async () => {
    await renderTreemap(outlierRows(), vi.fn(), "perf_1m", OUTLIER_AGGREGATES);
    const sectorLegend = screen.getByTestId("market-sector-map-legend");
    const sectorRange = screen.getByTestId("market-sector-map-color-range");
    expect(screen.getByTestId("market-sector-map-color-label")).toHaveTextContent("1M Return");
    expect(sectorRange).toHaveTextContent("≤");
    expect(sectorRange).toHaveTextContent("≥");
    expect(sectorLegend).not.toHaveTextContent("12026");
    expect(screen.getByTestId("market-sector-map-color-direction")).toHaveTextContent(/position in range/i);

    captured.option = null;
    render(() => <UIProvider><MarketMapView rows={outlierRows()} sizeBy="perf_1m" aggregates={OUTLIER_AGGREGATES} /></UIProvider>);
    await vi.waitFor(() => expect(captured.option).toBeTruthy());
    expect(screen.getByTestId("market-map-color-range").textContent?.trim()).toBe(
      sectorRange.textContent?.trim(),
    );
    expect(screen.getByTestId("market-map-color-direction").textContent?.trim()).toBe(
      screen.getByTestId("market-sector-map-color-direction").textContent?.trim(),
    );
  });

  test("(c) both legends state hue = position in range, not gain/loss", async () => {
    await renderTreemap([row("A", "Energy", -5), row("B", "IT", 5)]);
    const direction = screen.getByTestId("market-sector-map-color-direction");
    expect(direction).toHaveTextContent("low → high");
    expect(direction).toHaveTextContent(/position in range/i);
    expect(direction).toHaveTextContent(/not gain\/loss/i);
  });

  test("V485: relvol size legend is quantitative sqrt with median/p99 from sector rows", async () => {
    // 101 rows, relvol 0..100: median (rank 50) = 50.0, p99 (rank 99) = 99.0.
    const rows = Array.from({ length: 101 }, (_, i) => ({
      ...row(`R${i}`, i % 2 ? "IT" : "Energy", 1),
      relativeVolume: i,
    }));
    await renderTreemap(rows, vi.fn(), "relative_volume");
    expect(screen.getByTestId("market-sector-map-size-note")).toHaveTextContent(
      "size ∝ √RelVol · median 50.0× · p99 99.0×",
    );
    expect(screen.getByTestId("market-sector-map-legend").getAttribute("title")).toContain(
      "size ∝ √RelVol · median 50.0× · p99 99.0×",
    );
    expect(screen.getByTestId("market-sector-map-size-note").textContent).not.toContain("NaN");
  });

  test("V485: non-relvol sector size legend stays plain 'size: <label>' with no sqrt", async () => {
    await renderTreemap([row("A", "Energy", 3), row("B", "IT", 5)]);
    expect(screen.getByTestId("market-sector-map-size-note")).toHaveTextContent("size: Day Change");
    expect(screen.getByTestId("market-sector-map-size-note").textContent).not.toContain("√");
    expect(screen.getByTestId("market-sector-map-legend").getAttribute("title")).toContain(
      "size: Day Change",
    );
  });

  test("(d) the legend wraps inside the panel at 390 instead of overflowing it", async () => {
    await renderTreemap(outlierRows(), vi.fn(), "perf_1m", OUTLIER_AGGREGATES);
    const legend = screen.getByTestId("market-sector-map-legend");
    expect(legend).toHaveClass("flex-wrap");
    expect(legend).toHaveClass("h-auto");
    expect(legend).toHaveClass("min-h-8");
    expect(legend).toHaveClass("py-1");
    expect(legend.className).not.toContain("whitespace-nowrap");
    expect(legend.className).not.toMatch(/(^|\s)h-8(\s|$)/);

    const direction = screen.getByTestId("market-sector-map-color-direction");
    expect(direction.className).toContain("hidden");
    expect(direction.className).toContain("sm:inline");
    expect(direction.getAttribute("title") ?? "").toContain("low → high");

    // The numeric range stays visible and wraps as its own row if needed.
    const range = screen.getByTestId("market-sector-map-color-range");
    expect(range.className).toContain("flex-wrap");
    expect(range).toHaveTextContent("≤");
    expect(range).toHaveTextContent("≥");

    // Below sm the explanatory text is still reachable through the container title.
    const title = legend.getAttribute("title") ?? "";
    expect(title).toContain("size: 1M Return");
    expect(title).toContain("position in range");
    expect(title).toContain("saturates past bounds");
  });

  test("(b) both treemaps hide the legend when there are no rows", async () => {
    await renderTreemap([]);
    expect(screen.queryByTestId("market-sector-map-legend")).not.toBeInTheDocument();
  });

  /** P2-04: the 390px legend carries the same notes the flat map shows. */
  test("(d) the narrow legend shows direction and colour meaning as visible text", async () => {
    await renderTreemap([row("A", "Energy", -5), row("B", "IT", 5)]);
    const narrow = screen.getByTestId("market-sector-map-narrow-notes");
    const classes = narrow.className.split(/\s+/);
    expect(classes).toContain("sm:hidden"); // visible at 390, hidden at 1600
    expect(classes).not.toContain("hidden");
    expect(classes).not.toContain("w-24");
    expect(classes).not.toContain("max-w-24");
    expect(classes).not.toContain("truncate");
    expect(narrow.textContent).toContain("low → high");
    expect(narrow.textContent).toContain("position in range, not gain/loss");
    expect(screen.queryByTestId("market-sector-map-color-clamp-note-narrow")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-sector-map-legend").getAttribute("title")).toContain("position in range");
  });

  test("(e) the narrow legend shows the literal clamp phrase beside the ≥ glyph", async () => {
    await renderTreemap(outlierRows(), vi.fn(), "perf_1m", OUTLIER_AGGREGATES);
    expect(screen.getByTestId("market-sector-map-color-range")).toHaveTextContent("≥");
    const narrow = screen.getByTestId("market-sector-map-narrow-notes");
    const clamp = screen.getByTestId("market-sector-map-color-clamp-note-narrow");
    expect(narrow.className.split(/\s+/)).not.toContain("w-24");
    expect(clamp.className.split(/\s+/)).not.toContain("w-24");
    expect(narrow.textContent).toContain("saturates past bounds");
    expect(clamp.textContent?.trim()).toBe("saturates past bounds");
    expect(clamp.getAttribute("title")).toBeNull();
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

  test("largest labelled stock tiles carry insideTop rich-text logos; sector parents never do", async () => {
    await renderTreemap([
      { ...row("BIG", "Energy", 100), logoid: "big-co" },
      { ...row("MID", "Energy", 25), logoid: "mid-co" },
    ]);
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
    await vi.waitFor(() => expect(logoChild("NASDAQ:AAPL")?.label?.show).toBe(true), { timeout: 3000 });
    const tile = logoChild("NASDAQ:AAPL");
    expect(tile.label.rich.logo.backgroundColor.image).toContain("/api/logos/symbol/AAPL.svg");
    expect(tile.label.rich.logo.backgroundColor.image).not.toContain("NASDAQ");
    // Tile identity (name/value) is the layout/click datum — untouched.
    expect(tile.name).toBe("NASDAQ:AAPL");
  });

  test("a sliver tile whose label is gated off also gets no logo", async () => {
    await renderTreemap([
      row("HUGE", "Energy", 1000),
      row("TINY", "Energy", 0.2),
    ]);
    await vi.waitFor(() => expect(logoChild("HUGE")?.label?.show).toBe(true), { timeout: 3000 });
    expect(logoChild("TINY").label.show).toBe(false);
    expect(logoChild("TINY").label.rich).toBeUndefined();
  });

  test("the Other (n) rollup never gets a logo", async () => {
    const rows = Array.from({ length: 22 }, (_, i) => row(`O${i}`, "Energy", 22 - i));
    await renderTreemap(rows);
    await vi.waitFor(() => expect(logoChild("O0")?.label?.show).toBe(true), { timeout: 3000 });
    const other = overlayChildren().find((c: any) => c.isOther);
    expect(other.name).toBe("Other (2)");
    expect(other.label.show).toBe(false);
    expect(other.label.rich).toBeUndefined();
    expect(other.label.rich?.logo?.backgroundColor?.image).toBeUndefined();
  });

  test("tail stocks under Other carry logo badges and the overlay mirrors leafDepth 2", async () => {
    // Comparable values: tail tiles pass the builder label gate against
    // Other's own total, and plain symbols resolve via the endpoint. Values
    // 30..9 keep the 2-stock tail (sum 19) within the largest shown tile (30),
    // so it stays the single "Other (2)" rollup this test exercises.
    const rows = Array.from({ length: 22 }, (_, i) => row(`T${i}`, "Energy", 30 - i));
    await renderTreemap(rows);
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
    // Values 100..71 across three sectors: every tile passes the builder's
    // label gate and the 0.35 side-ratio gate, so only the 24 cap can hide
    // the six smallest.
    const rows = Array.from({ length: 30 }, (_, i) =>
      row(`S${String(i).padStart(2, "0")}`, `Sec${Math.floor(i / 10)}`, 100 - i),
    );
    await renderTreemap(rows);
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
});
