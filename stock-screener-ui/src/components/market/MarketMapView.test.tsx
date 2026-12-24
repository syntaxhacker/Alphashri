// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { batch, createSignal } from "solid-js";
import { UIProvider } from "@/ui";
import {
  MARKET_VIEW_OPTIONS,
  MarketMapView,
  resetThemeMembershipCache,
  TILE_LOGO_MAX_PX,
  TILE_LOGO_MIN_PX,
  TILE_LOGO_TOP_PADDING_PX,
  tileLogoSizePx,
  normalizeVis,
  VIS_DATA_SCOPE,
  VIS_OPTIONS,
  VIS_RENDERERS,
  type VisMode,
} from "./MarketMapView";
import {
  buildSectorTreemapOption,
  estimatedTileWidthPx,
  marketLerpRgb,
  marketTileColor,
  MARKET_SIZE_METRICS,
  MARKET_HEATMAP_STOPS,
  MIN_LABEL_WIDTH_PX,
  toTreemapRow,
  type MarketSizeMetric,
} from "./marketTreemap";
import { buildStockTreemapOption, getStockMetricRange } from "@/components/heatmap/stockTreemap";
import type { MarketRow } from "../../types/marketScreener";

// ECharts cannot be inspected in happy-dom. Capture the option the primitive
// receives so the tile weights (size/order) and fills (colour) can be asserted apart.
// The mock also mirrors the last option's nesting as a fake tree (and captures
// the click handler) so the grouped mode's drill-root restore/sync logic is
// identity-checkable.
const captured = vi.hoisted(() => ({
  option: null as any,
  calls: [] as Array<{ option: any; opts: any }>,
  clickHandler: null as ((params: any) => void) | null,
  chart: null as any,
  dispatchActions: [] as any[],
}));
const themeMembershipMock = vi.hoisted(() => vi.fn());
const viewport = vi.hoisted(() => ({ reducedMotion: false }));
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: query.includes("prefers-reduced-motion") ? viewport.reducedMotion : false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
}) as unknown as MediaQueryList);
vi.mock("@/api/sector", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/sector")>();
  return { ...actual, fetchThemeMembership: themeMembershipMock };
});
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
      const buildTree = (data: any[]) => {
        const root: any = { name: "", parentNode: null, children: [] as any[] };
        root.children = (data ?? []).map((datum: any) => buildNode(datum, root));
        return { root };
      };
      const chart: any = {
        setOption: (option: any, opts?: any) => {
          captured.option = option;
          captured.calls.push({ option, opts });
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

const row = (symbol: string, marketCapCr: number | null, rsi: number): MarketRow => ({
  symbol,
  name: symbol,
  sector: "Energy",
  exchange: "NSE",
  close: 100,
  change: 1,
  relativeVolume: 1,
  marketCapCr,
  capTier: "small",
  rsi,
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

/** Backend aggregate domain for the outlier rows: narrower than the raw
 * −43..12026 row range, so clamped legends only appear when it is consumed. */
const OUTLIER_AGGREGATES = { color_domains: { change_pct: { min: -30, max: 30 } } };

type Tile = Record<string, any>;
const tiles = () => (captured.option?.series?.[0]?.data ?? []) as Tile[];
const order = () => tiles().map((d) => d.name).join(",");
const metricLabel = () => tiles()[0]?.metricLabel;
// Area is now value[0] since value = [area, colorValue].
const areaOf = (tile: Tile) => (Array.isArray(tile.value) ? tile.value[0] : tile.value);
const areas = () => tiles().map(areaOf);
const select = () => screen.getByTestId("market-map-metric").querySelector("select") as HTMLSelectElement;
const selectedMetric = () => select().value;
const toolbarSelects = () => screen.getByTestId("market-map-toolbar").querySelectorAll("select");
const choose = (metric: string) => fireEvent.input(select(), { target: { value: metric } });

async function renderMap(jsx: () => unknown) {
  render(() => <UIProvider>{jsx() as never}</UIProvider>);
  await vi.waitFor(() => expect(captured.option).toBeTruthy());
}

beforeEach(() => {
  captured.option = null;
  captured.calls = [];
  captured.clickHandler = null;
  captured.chart = null;
  captured.dispatchActions = [];
  viewport.reducedMotion = false;
});

afterEach(() => {
  cleanup();
  resetThemeMembershipCache();
});

describe("MarketMapView — one Size by control, ranked tiles", () => {
  test("tiles are emitted largest-first by the selected metric, not by market cap", async () => {
    const rows = [
      row("SMALL", 12_000, 91),
      row("BIG", 900_000, 30),
      { ...row("MID", 240_000, 74), change: 5 },
    ];
    await renderMap(() => <MarketMapView rows={rows} />);
    // Areas: MID 5, BIG 1, SMALL 1 — cap order (BIG, MID, SMALL) is not the
    // emitted order. The biggest tile is first; equal areas keep their input
    // order (SMALL before BIG), so this can never be mistaken for cap sorting.
    expect(order()).toBe("MID,SMALL,BIG");
    expect(areaOf(tiles()[0]!)).toBe(5);
    expect(areaOf(tiles()[0]!)).toBe(Math.max(...areas()));
  });

  test("an empty universe renders no tiles without throwing", async () => {
    await renderMap(() => <MarketMapView rows={[]} />);
    expect(order()).toBe("");
    expect(screen.queryByTestId("market-map-legend")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-map-empty")).toHaveTextContent("No stocks to map");
  });

  test("the canvas is an image named by both the size and colour metrics", async () => {
    await renderMap(() => (
      <MarketMapView rows={[row("A", 100, 55)]} sizeBy="market_cap" colorBy="rsi" />
    ));
    const canvas = screen.getByTestId("market-map-canvas");
    expect(canvas).toHaveAttribute("role", "img");
    expect(canvas).toHaveAccessibleName(/Market Cap/);
    expect(canvas).toHaveAccessibleName(/RSI/);
  });

  test("the legend wraps and folds the size/clamp notes into a title below sm", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} />);
    const legend = screen.getByTestId("market-map-legend");
    expect(legend.className).toContain("flex-wrap");
    // One line at wide widths (24px floor in the status slot), but the band
    // may grow at narrow widths instead of clipping the wrapped notes.
    expect(legend).toHaveClass("min-h-6");
    expect(legend).not.toHaveClass("h-6", "overflow-hidden");
    expect(legend.className.split(/\s+/)).not.toContain("min-h-8");
    expect(legend.getAttribute("title")).toContain("size: Day Change");
    const sizeNote = screen.getByTestId("market-map-size-note");
    expect(sizeNote.className).toContain("hidden");
    expect(sizeNote.className).toContain("sm:inline");
    expect(screen.getByTestId("market-map-color-range")).toBeInTheDocument();
  });

  test("day change is the default sizing metric", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} />);
    expect(selectedMetric()).toBe("change_pct");
    expect(metricLabel()).toBe("Day Change");
  });

  test("changing the size metric resizes tiles and re-ranks them", async () => {
    const rows = [row("HUGE", 1_805_376, 21), row("SMALL", 12_000, 91)];
    await renderMap(() => <MarketMapView rows={rows} />);
    // Both rows carry change = 1, so the default change_pct sizing is uniform.
    expect(areas()).toEqual([1, 1]);
    expect(order()).toBe("HUGE,SMALL");

    choose("rsi");
    expect(metricLabel()).toBe("RSI");
    // RSI 91 is the bigger tile and now leads, regardless of its market cap.
    expect(order()).toBe("SMALL,HUGE");
    expect(areas()).toEqual([91, 21]);
  });

  test.each([
    ["change_pct", ["B", "A"], [4, 2]],
    ["relative_volume", ["A", "B"], [Math.sqrt(3), Math.sqrt(1.5)]],
    ["pos_52w", ["B", "A"], [70, 40]],
    ["rsi", ["B", "A"], [45, 15]],
    ["market_cap", ["B", "A"], [200 * 1e7, 100 * 1e7]],
  ] as const)("selecting %s sizes each tile by |%s| and emits them largest-first", async (metric, expectedOrder, expectedValues) => {
    const rows = [
      { ...row("A", 100, 15), change: 2, relativeVolume: 3, pos52w: 40, rsi: 15 },
      { ...row("B", 200, 45), change: -4, relativeVolume: 1.5, pos52w: 70, rsi: 45 },
    ];
    await renderMap(() => <MarketMapView rows={rows} />);
    choose(metric);
    expect(metricLabel()).toBe(
      ({ change_pct: "Day Change", rsi: "RSI", relative_volume: "Rel Volume", pos_52w: "52W Position", market_cap: "Market Cap" } as Record<string, string>)[metric],
    );
    expect(order()).toBe(expectedOrder.join(","));
    expect(areas()).toEqual([...expectedValues]);
    expect(areaOf(tiles()[0]!)).toBe(Math.max(...areas()));
  });

  test.each(["change_pct", "relative_volume", "rsi", "pos_52w", "market_cap"] as const)(
    "selecting %s paints every tile with its own %s value, never a day-change fill",
    async (metric) => {
      const rows = [
        { ...row("A", 100, 15), change: 2, relativeVolume: 3, pos52w: 40 },
        { ...row("B", 200, 45), change: -4, relativeVolume: 1.5, pos52w: 70 },
      ];
      await renderMap(() => <MarketMapView rows={rows} />);
      choose(metric);
      const { min, max } = getStockMetricRange(rows.map((r) => toTreemapRow(r)), metric);
      // Verify level 0 has the viridis color mapping with correct visualDimension/visualMin/visualMax.
      const level0 = captured.option.series[0].levels[0];
      expect(level0.color).toEqual(MARKET_HEATMAP_STOPS);
      expect(level0.colorMappingBy).toBe("value");
      expect(level0.visualDimension).toBe(1);
      expect(level0.visualMin).toBeCloseTo(min, 5);
      expect(level0.visualMax).toBeCloseTo(max, 5);
      // Verify level 1 has no colorSaturation (it would warp the mapped ramp).
      const level1 = captured.option.series[0].levels[1];
      expect(level1.colorSaturation).toBeUndefined();
      // Each tile's value should be [area, colorValue] with colorValue in [min, max].
      for (const datum of tiles()) {
        const value = Number(datum.metricNumeric);
        expect(Array.isArray(datum.value)).toBe(true);
        expect(datum.value).toHaveLength(2);
        expect(datum.value[0]).toBeGreaterThan(0); // area
        // colorValue should be the metric value (clamped to min/max for NaN).
        const expectedColorValue = Number.isFinite(value) ? value : (min + max) / 2;
        expect(datum.value[1]).toBeCloseTo(expectedColorValue, 5);
      }
    },
  );

  test("a losing tile has a positive area but keeps the loss colour", async () => {
    const rows = [
      { ...row("DOWN", 100_000, 60), change: -2.5 },
      { ...row("UP", 200_000, 60), change: 1.25 },
    ];
    await renderMap(() => <MarketMapView rows={rows} />);
    const down = tiles().find((d) => d.name === "DOWN")!;
    expect(areaOf(down)).toBe(2.5);
    expect(down.metricNumeric).toBe(-2.5);
    // Color is now via level mapping; verify the level config has correct visualMin/visualMax.
    const level0 = captured.option.series[0].levels[0];
    expect(level0.visualMin).toBeCloseTo(-2.5, 5);
    expect(level0.visualMax).toBeCloseTo(1.25, 5);
    // The biggest tile (the −2.5% mover) leads the ranking.
    expect(order()).toBe("DOWN,UP");
  });

  test("missing metric rows are dropped; a real zero survives with its own colour", async () => {
    const rows = [
      { ...row("GOOD", 200_000, 60), change: 3 },
      { ...row("FLAT", 100_000, 60), change: 0 },
      { ...row("NAN", 150_000, 60), change: Number.NaN },
    ];
    await renderMap(() => <MarketMapView rows={rows} />);
    expect(order()).toBe("GOOD,FLAT");
    expect(areaOf(tiles()[0]!)).toBe(3);
    const flat = tiles().find((d) => d.name === "FLAT")!;
    expect(areaOf(flat)).toBeGreaterThan(0);
    expect(areaOf(flat)).toBeLessThan(1);
    expect(flat.metricNumeric).toBe(0);
    // Verify level 0 has correct visualMin/visualMax for the color domain.
    const level0 = captured.option.series[0].levels[0];
    expect(level0.visualMin).toBeCloseTo(0, 5);
    expect(level0.visualMax).toBeCloseTo(3, 5);
  });

  test.each([
    ["a real zero is kept", [
      { ...row("GOOD", 200_000, 60), change: 3 },
      { ...row("ZERO", 100_000, 60), change: 0 },
    ]],
    ["a missing value is dropped", [
      { ...row("GOOD", 200_000, 60), change: 3 },
      { ...row("MISSING", 100_000, 60), change: Number.NaN },
    ]],
  ] as const)("the stock counter equals the rendered tile count when %s", async (_label, rows) => {
    await renderMap(() => <MarketMapView rows={[...rows]} />);
    expect(screen.getByTestId("market-map-count").textContent?.trim()).toBe(
      `${tiles().length} stocks`,
    );
  });

  test("a zero day change is a visible tile, not a phantom stock in the counter", async () => {
    const rows = [
      { ...row("ITC", 100_000, 60), change: 0 },
      { ...row("GOOD", 200_000, 60), change: 3 },
    ];
    await renderMap(() => <MarketMapView rows={rows} />);
    expect(order().split(",")).toHaveLength(2);
    expect(areaOf(tiles().find((d) => d.name === "ITC")!)).toBeGreaterThan(0);
    expect(screen.getByTestId("market-map-count")).toHaveTextContent("2 stocks");
  });

  test("the map toolbar holds one Size dropdown plus Group by, and market-map-sort is gone", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} />);
    // One select (Size by) plus the Group by checkbox; still exactly one Size by.
    expect(toolbarSelects()).toHaveLength(1);
    expect(screen.queryByTestId("market-map-sort")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("market-map-toolbar")).queryByText("Size by")).not.toBeInTheDocument();
    expect(select()).toHaveAccessibleName("Size the map by");
    const group = screen.getByTestId("market-map-group");
    expect(group).toHaveAttribute("type", "checkbox");
    expect(group).toHaveAccessibleName("Sector");
    expect(screen.getByTestId("market-map-group-theme")).toHaveAccessibleName("Theme");
  });

  test("the native select renders five optgroups in the requested order", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} />);
    const labels = Array.from(select().querySelectorAll("optgroup")).map((g) => g.getAttribute("label"));
    expect(labels).toEqual(["Momentum", "Trend", "Performance", "Size", "Valuation"]);
  });

  test("each optgroup contains the exact persisted values for its category", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} />);
    const grouped = Object.fromEntries(
      Array.from(select().querySelectorAll("optgroup")).map((g) => [
        g.getAttribute("label"),
        Array.from(g.querySelectorAll("option")).map((o) => (o as HTMLOptionElement).value),
      ]),
    );
    expect(grouped).toEqual({
      Momentum: ["change_pct", "relative_volume", "rsi"],
      Trend: ["adx", "pos_52w"],
      Performance: ["perf_w", "perf_1m"],
      Size: ["market_cap"],
      Valuation: ["pe_ratio", "pb_ratio", "roe", "dividend_yield"],
    });
  });

  test("none of the twelve size options is disabled in the native select", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} />);
    const options = Array.from(select().querySelectorAll("option")) as HTMLOptionElement[];
    expect(options).toHaveLength(12);
    expect(options.filter((option) => option.disabled)).toEqual([]);
    expect(options.every((option) => !option.disabled)).toBe(true);
  });

  test.each([
    ["adx", { adx: 20 }, "ADX"],
    ["perf_w", { perfW: 3 }, "1W Return"],
    ["perf_1m", { perf1m: 4 }, "1M Return"],
    ["pe_ratio", { peRatio: 12 }, "P/E"],
    ["pb_ratio", { pbRatio: 1.5 }, "P/B"],
    ["roe", { roe: 15 }, "ROE"],
    ["dividend_yield", { dividendYield: 2 }, "Div Yield"],
  ] as const)("selecting the %s option resizes tiles and reaches the parent", async (metric, field, label) => {
    const [sizeBy, setSizeBy] = createSignal<string>("change_pct");
    await renderMap(() => (
      <MarketMapView
        rows={[{ ...row("A", 100, 55), ...field }]}
        sizeBy={sizeBy() as any}
        onSizeByChange={setSizeBy as any}
      />
    ));
    choose(metric);
    expect(selectedMetric()).toBe(metric);
    expect(sizeBy()).toBe(metric);
    expect(metricLabel()).toBe(label);
    expect(tiles()).toHaveLength(1);
  });

  test("Day Change stays the selected first option under Momentum", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} />);
    const first = select().options[0]!;
    expect(select().value).toBe("change_pct");
    expect(first.value).toBe("change_pct");
    expect(first.textContent).toBe("Day Change");
    expect(first.parentElement?.getAttribute("label")).toBe("Momentum");
    expect(metricLabel()).toBe("Day Change");
  });

  test("sizeBy seeds the control and a user choice reaches the parent", async () => {
    const [sizeBy, setSizeBy] = createSignal<MarketSizeMetric>("change_pct");
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} sizeBy={sizeBy()} onSizeByChange={setSizeBy} />);
    expect(selectedMetric()).toBe("change_pct");

    choose("rsi");
    expect(selectedMetric()).toBe("rsi");
    expect(sizeBy()).toBe("rsi");

    setSizeBy("market_cap");
    expect(selectedMetric()).toBe("market_cap");
    expect(metricLabel()).toBe("Market Cap");
  });

  test("the legend follows the selected metric and shows its min..max", async () => {
    const rows = [
      { ...row("A", 100, 55), pos52w: 40 },
      { ...row("B", 200, 70), pos52w: 70 },
    ];
    await renderMap(() => <MarketMapView rows={rows} />);
    const legend = screen.getByTestId("market-map-legend");
    expect(screen.getByTestId("market-map-color-label")).toHaveTextContent("Day Change");
    expect(screen.getByTestId("market-map-size-note")).toHaveTextContent("Day Change");

    choose("pos_52w");
    expect(screen.getByTestId("market-map-color-label")).toHaveTextContent("52W Position");
    expect(screen.getByTestId("market-map-size-note")).toHaveTextContent("52W Position");
    expect(legend).toHaveTextContent(/size/i);
    expect(legend).toHaveTextContent("40%");
    expect(legend).toHaveTextContent("70%");
    const range = screen.getByTestId("market-map-color-range");
    expect(range).toHaveTextContent("40%");
    expect(range).toHaveTextContent("70%");
    expect(legend).not.toHaveTextContent("Rel Volume");
  });

  test("(a) sizeBy perf_1m paints +29.3% green and −12.9% red, not the day-change fills", async () => {
    const rows = [
      { ...row("GAIN", 100, 55), change: -4.8, perf1m: 29.3 },
      { ...row("LOSS", 200, 60), change: 2.1, perf1m: -12.9 },
    ];
    await renderMap(() => <MarketMapView rows={rows} sizeBy="perf_1m" />);
    const gain = tiles().find((d) => d.name === "GAIN")!;
    const loss = tiles().find((d) => d.name === "LOSS")!;
    expect(gain.metricValue).toBe("+29.3%");
    expect(loss.metricValue).toBe("-12.9%");
    // Verify level 0 has correct visualMin/visualMax for perf_1m.
    const level0 = captured.option.series[0].levels[0];
    expect(level0.visualMin).toBeCloseTo(-12.9, 5);
    expect(level0.visualMax).toBeCloseTo(29.3, 5);
    // Tiles should have value[1] = colorValue (the perf_1m value).
    expect(gain.value[1]).toBeCloseTo(29.3, 5);
    expect(loss.value[1]).toBeCloseTo(-12.9, 5);
    // Areas should follow perf_1m (abs values).
    expect(areaOf(gain)).toBe(29.3);
    expect(areaOf(loss)).toBe(12.9);
  });

  test("colourBy decouples the fill from the size metric", async () => {
    const rows = [
      { ...row("SMALL", 10, 20), change: 5 },
      { ...row("BIG", 200, 90), change: -1 },
    ];
    await renderMap(() => <MarketMapView rows={rows} sizeBy="market_cap" colorBy="rsi" />);
    const big = tiles().find((d) => d.name === "BIG")!;
    expect(areaOf(big)).toBe(200 * 1e7);
    expect(big.metricNumeric).toBe(90);
    // Level 0 visualMin/visualMax should follow RSI (colorBy), not market_cap (sizeBy).
    const level0 = captured.option.series[0].levels[0];
    expect(level0.visualMin).toBeCloseTo(20, 5);
    expect(level0.visualMax).toBeCloseTo(90, 5);
    expect(screen.getByTestId("market-map-color-label")).toHaveTextContent("RSI");
    expect(screen.getByTestId("market-map-size-note")).toHaveTextContent("Market Cap");
  });

  test("(e) the legend names the selected metric and its min..max", async () => {
    const rows = [
      { ...row("A", 100, 55), change: -4.8, perf1m: 29.3 },
      { ...row("B", 200, 60), change: 2.1, perf1m: -12.9 },
    ];
    await renderMap(() => <MarketMapView rows={rows} sizeBy="perf_1m" />);
    const legend = screen.getByTestId("market-map-legend");
    expect(screen.getByTestId("market-map-color-label")).toHaveTextContent("1M Return");
    expect(legend).toHaveTextContent("-12.9%");
    expect(legend).toHaveTextContent("+29.3%");
    const range = screen.getByTestId("market-map-color-range");
    expect(range).toHaveTextContent("-12.9%");
    expect(range).toHaveTextContent("+29.3%");
  });

  test("V455: relvol size legend is quantitative sqrt with median/p99 from current rows", async () => {
    // 101 rows, relvol 0..100: median (rank 50) = 50.0, p99 (rank 99) = 99.0.
    const rows = Array.from({ length: 101 }, (_, i) => ({
      ...row(`R${i}`, 100 + i, 55),
      relativeVolume: i,
    }));
    await renderMap(() => <MarketMapView rows={rows} sizeBy="relative_volume" />);
    expect(screen.getByTestId("market-map-size-note")).toHaveTextContent(
      "size ∝ √RelVol · median 50.0× · p99 99.0×",
    );
    expect(screen.getByTestId("market-map-legend").getAttribute("title")).toContain(
      "size ∝ √RelVol · median 50.0× · p99 99.0×",
    );
    // Null relvol rows are excluded from the percentile population.
    expect(screen.getByTestId("market-map-size-note").textContent).not.toContain("NaN");
  });

  test("V455: relvol canvas aria names sqrt sizing and colour saturation; other metrics keep plain aria", async () => {
    const rows = [
      { ...row("A", 100, 55), relativeVolume: 0.7 },
      { ...row("B", 200, 60), relativeVolume: 100 },
    ];
    await renderMap(() => (
      <MarketMapView
        rows={rows}
        sizeBy="relative_volume"
        aggregates={{ color_domains: { relative_volume: { min: 0, max: 2.8 } } }}
      />
    ));
    const canvas = screen.getByTestId("market-map-canvas");
    expect(canvas).toHaveAccessibleName(/√Rel Volume/);
    expect(canvas).toHaveAccessibleName(/coloured by Rel Volume/);
    expect(canvas).toHaveAccessibleName(/saturates ≥2\.8x/);
    expect(screen.getByTestId("market-map-size-note").textContent).toContain("√RelVol");
  });

  test("V455: non-relvol size legend stays plain 'size: <label>' with no sqrt", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55), row("B", 200, 60)]} />);
    expect(screen.getByTestId("market-map-size-note")).toHaveTextContent("size: Day Change");
    expect(screen.getByTestId("market-map-size-note").textContent).not.toContain("√");
    expect(screen.getByTestId("market-map-canvas")).toHaveAccessibleName(/sized by Day Change/);
    expect(screen.getByTestId("market-map-canvas").getAttribute("aria-label")).not.toContain("√");
  });
});

/** 3,592-row snapshot is ~2,000+ sub-10px tiles in a 740x765 window. */
describe("reduced motion", () => {
  test("disables treemap update animation when prefers-reduced-motion is enabled", async () => {
    viewport.reducedMotion = true;
    const rows = [row("A", 1000, 50), row("B", 2000, 60)];
    await renderMap(() => <MarketMapView rows={rows} showSizeControl />);
    const main = captured.option.series[0];
    expect(main.animation).toBe(false);
    expect(main.animationDurationUpdate).toBe(0);
  });

  test("keeps smooth 500ms treemap update animation when reduced motion is not preferred", async () => {
    viewport.reducedMotion = false;
    const rows = [row("A", 1000, 50), row("B", 2000, 60)];
    await renderMap(() => <MarketMapView rows={rows} showSizeControl />);
    const main = captured.option.series[0];
    expect(main.animation).toBe(true);
    expect(main.animationDurationUpdate).toBe(500);
    expect(main.animationEasing).toBe("quadInOut");
  });
});

describe("flat heatmap label legibility", () => {
  const manyRows = (count: number) =>
    Array.from({ length: count }, (_, i) => row(`S${String(i).padStart(4, "0")}`, 100 + i, 50));

  /** happy-dom has no layout engine; pin the canvas box before the component mounts. */
  function stubCanvasSize(width: number, height: number): () => void {
    const proto = HTMLElement.prototype as unknown as Record<string, PropertyDescriptor | undefined>;
    const originals = new Map(
      ["clientWidth", "clientHeight"].map((key) => [key, Object.getOwnPropertyDescriptor(proto, key)]),
    );
    Object.defineProperty(proto, "clientWidth", { configurable: true, get: () => width });
    Object.defineProperty(proto, "clientHeight", { configurable: true, get: () => height });
    return () => {
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(proto, key, descriptor);
        else delete proto[key];
      }
    };
  }

  /** 3 huge tiles keep a label; the other 3,589 are slivers that must not. */
  const denseRows = (): MarketRow[] => [
    { ...row("MEGA", 100, 50), change: 1000 },
    { ...row("LARGE", 110, 50), change: 800 },
    { ...row("MID", 120, 50), change: 600 },
    ...Array.from({ length: 3589 }, (_, i) => ({
      ...row(`S${String(i).padStart(4, "0")}`, 200 + i, 50),
      change: 0.5 + (i % 20) * 0.1,
    })),
  ];

  test("(a) 3,592 tiles at 740x765: full symbol or no label, never a truncated stub", async () => {
    const restore = stubCanvasSize(740, 765);
    try {
      await renderMap(() => <MarketMapView rows={denseRows()} />);
      await vi.waitFor(() => expect(tiles().some((d) => d.label.show === false)).toBe(true));
      const data = tiles();
      expect(data).toHaveLength(3592); // flat map is never silently capped
      const formatter = (captured.option.series[0] as any).label.formatter as (p: any) => string;
      const suppressed = data.filter((d) => d.label.show === false);
      const labelled = data.filter((d) => d.label.show !== false);
      expect(suppressed.length).toBeGreaterThan(0);
      expect(labelled.length).toBeGreaterThan(0);
      for (const tile of data) {
        if (tile.label.show === false) continue;
        const text = formatter({ name: tile.name, data: tile });
        expect(text).toContain(tile.name); // the full symbol, not "OMP…"
        expect(text).toContain(tile.metricValue); // the full value
        expect(text).not.toMatch(/…|\.\.\./); // no ellipsis stub at any size
      }
    } finally {
      restore();
    }
  });

  test("(c) unlabelled tiles keep distinct fills, full tooltip names and click identity", async () => {
    const restore = stubCanvasSize(740, 765);
    try {
      await renderMap(() => <MarketMapView rows={denseRows()} />);
      const suppressed = tiles().filter((d) => d.label.show === false);
      expect(suppressed.length).toBeGreaterThan(1);
      // Level 0 has viridis color mapping with visualDimension: 1, so different
      // colorValues map to different colors. Verify the level config.
      const level0 = captured.option.series[0].levels[0];
      expect(level0.color).toEqual(MARKET_HEATMAP_STOPS);
      expect(level0.visualDimension).toBe(1);
      // Tiles have distinct colorValues (value[1]).
      const colorValues = suppressed.map((d) => (Array.isArray(d.value) ? d.value[1] : d.value));
      const uniqueColorValues = new Set(colorValues);
      expect(uniqueColorValues.size).toBeGreaterThan(1);
      const sample = suppressed[0]!;
      const tooltip = (captured.option.tooltip as any).formatter({ data: sample }) as string;
      expect(tooltip).toContain(sample.name); // hover still identifies the stock
      expect(sample.name).toMatch(/^S\d{4}$/); // click forwards this exact symbol
    } finally {
      restore();
    }
  });

  test("(b) a tile below the label-width threshold paints no label at all", async () => {
    await renderMap(() => <MarketMapView rows={manyRows(2000)} />);
    const small = tiles()[0]!;
    const total = tiles().reduce((sum: number, d: Tile) => sum + areaOf(d), 0);
    expect(estimatedTileWidthPx(areaOf(small), total)).toBeLessThan(MIN_LABEL_WIDTH_PX);
    // The whole ECharts label block is off — no "S…" stub can be painted.
    expect(small.label.show).toBe(false);
    // Colour, tooltip datum and click identity survive the suppression.
    // Level 0 has viridis color mapping; verify it's configured.
    const level0 = captured.option.series[0].levels[0];
    expect(level0.color).toEqual(MARKET_HEATMAP_STOPS);
    expect(small.name).toMatch(/^S\d{4}$/);
    expect(small.metricValue).toBe("+1.0%");
  });

  test("(c) a tile above the threshold keeps its full symbol", async () => {
    await renderMap(() => <MarketMapView rows={[row("RELIANCE", 100, 55)]} />);
    const big = tiles()[0]!;
    expect(estimatedTileWidthPx(areaOf(big), areaOf(big))).toBeGreaterThanOrEqual(MIN_LABEL_WIDTH_PX);
    expect(big.label.show).toBe(true);
    const formatter = (captured.option.series[0] as any).label.formatter;
    const text = formatter({ name: big.name, data: big });
    expect(text).toContain("RELIANCE");
    expect(text).not.toContain("…");
  });
});

/** Logos: top-centred (not corner), √area-scaled, hidden on small tiles. */
describe("tile logos — centred, area-scaled, gated", () => {
  const logoTiles = () => (captured.option?.series?.[1]?.data ?? []) as Tile[];
  const logoTile = (name: string) => logoTiles().find((d) => d.name === name)!;

  test("size scales with √(area/largest logo tile), clamped to [min, max]", () => {
    expect(tileLogoSizePx({ area: 100, largestLogoArea: 100 })).toBe(TILE_LOGO_MAX_PX);
    // Quarter of the largest area => half the side => half the max logo.
    expect(tileLogoSizePx({ area: 25, largestLogoArea: 100 })).toBe(TILE_LOGO_MAX_PX / 2);
    expect(tileLogoSizePx({ area: 25, largestLogoArea: 100 })).toBeGreaterThan(TILE_LOGO_MIN_PX);
    // √(16/100)=0.4 ⇒ rounds to 14px, clamped up to the minimum.
    expect(tileLogoSizePx({ area: 16, largestLogoArea: 100 })).toBe(TILE_LOGO_MIN_PX);
    // Above the largest (defensive): clamped down to the maximum.
    expect(tileLogoSizePx({ area: 400, largestLogoArea: 100 })).toBe(TILE_LOGO_MAX_PX);
  });

  test("a tile below the side-ratio threshold hides its logo", () => {
    // √(9/100)=0.30 and √(12/100)≈0.346 are below the 0.35 side-ratio gate.
    expect(tileLogoSizePx({ area: 9, largestLogoArea: 100 })).toBeNull();
    expect(tileLogoSizePx({ area: 12, largestLogoArea: 100 })).toBeNull();
    expect(tileLogoSizePx({ area: 0, largestLogoArea: 100 })).toBeNull();
    expect(tileLogoSizePx({ area: Number.NaN, largestLogoArea: 100 })).toBeNull();
  });

  test("the logo shrinks/hides to stay above the centred two-line main label", () => {
    // 1000x1000 box: area 3721 of 1e6 total => estimated side 61px. With the
    // centred text shown, (61-28)/2-6-4 <16px fits, so the logo hides; with
    // the main label suppressed the same tile fits a shrunk 20px logo.
    const fit = { area: 3721, largestLogoArea: 3721, totalArea: 1_000_000, widthPx: 1000, heightPx: 1000 };
    expect(tileLogoSizePx(fit)).toBeNull();
    expect(tileLogoSizePx({ ...fit, mainLabelShown: false })).toBe(20);
  });

  test("rendered logos are insideTop, scaled per tile, and small tiles are hidden", async () => {
    const win = window as unknown as Record<string, unknown>;
    const origIdle = win.requestIdleCallback;
    const origCancel = win.cancelIdleCallback;
    win.requestIdleCallback = (cb: () => void) => {
      cb();
      return 1;
    };
    win.cancelIdleCallback = () => {};
    try {
      const rows = [
        { ...row("BIG", 100, 55), change: 100, logoid: "big-co" },
        { ...row("MID", 100, 55), change: 25, logoid: "mid-co" },
        { ...row("SMALL", 100, 55), change: 4, logoid: "small-co" },
      ];
      await renderMap(() => <MarketMapView rows={rows} />);
      await vi.waitFor(() => expect(logoTile("BIG")?.label?.show).toBe(true), { timeout: 3000 });

      const big = logoTile("BIG");
      expect(big.label.position).toBe("insideTop");
      expect(big.label.position).not.toBe("insideTopLeft");
      expect(big.label.padding).toBe(TILE_LOGO_TOP_PADDING_PX);
      expect(big.label.rich.logo.width).toBe(TILE_LOGO_MAX_PX);
      expect(big.label.rich.logo.height).toBe(TILE_LOGO_MAX_PX);
      expect(big.label.rich.logo.backgroundColor.image).toContain("/api/logos/big-co.svg");

      const mid = logoTile("MID");
      expect(mid.label.position).toBe("insideTop");
      // √(25/100) of the largest logo tile's logo.
      expect(mid.label.rich.logo.width).toBe(TILE_LOGO_MAX_PX / 2);
      expect(mid.label.rich.logo.height).toBe(TILE_LOGO_MAX_PX / 2);

      // √(4/100)=0.2 < gate: no badge at all on the small tile.
      expect(logoTile("SMALL").label.show).toBe(false);
      expect(logoTiles().every((d) => d.label.position !== "insideTopLeft")).toBe(true);

      // Main-series text is untouched (shared builder, centred `inside`) and
      // the logo series keeps its transparent, animation-free contract.
      expect(captured.option.series[0].label.position).toBe("inside");
      expect(captured.option.series[1].animation).toBe(false);
      expect(captured.option.series[1].color).toEqual(["transparent"]);
      // Same 2-element layout values as the main series, so tiles align.
      expect(big.value).toEqual(tiles().find((d) => d.name === "BIG")!.value);
    } finally {
      if (origIdle === undefined) delete win.requestIdleCallback;
      else win.requestIdleCallback = origIdle;
      if (origCancel === undefined) delete win.cancelIdleCallback;
      else win.cancelIdleCallback = origCancel;
    }
  });
});

describe("market view vocabulary", () => {
  test("offers the Deep Value view alongside table/vis", () => {
    expect(MARKET_VIEW_OPTIONS.map((o) => o.value)).toEqual(["table", "vis", "value"]);
    // Labelled "Deep Value", not "Value": the rail also has a "Value filters"
    // band, and two controls called "Value" with different meanings is exactly
    // the ambiguity this label exists to remove.
    expect(MARKET_VIEW_OPTIONS.find((o) => o.value === "value")?.label).toBe("Deep Value");
  });
});

describe("visualization registry", () => {
  test("VIS_OPTIONS registers the unified vis modes in display order with their exact labels", () => {
    expect(VIS_OPTIONS.map((o) => o.value)).toEqual([
      "heatmap",
      "themes",
      "flow",
      "range52",
      "sector52",
      "quadrant",
      "relvol",
      "race",
      "sectorperiod",
      "radar",
      "corrmatrix",
      "connections",
    ]);
    expect(VIS_OPTIONS.map((o) => o.label)).toEqual([
      "Heatmap",
      "Themes",
      "Money flow",
      "52W range",
      "Sector 52W",
      "Quadrant",
      "Relative volume",
      "Bar race",
      "Sector × period",
      "Radar",
      "Correlation",
      "Connections",
    ]);
    const defaultMode: VisMode = VIS_OPTIONS[0]!.value;
    expect(defaultMode).toBe("heatmap");
    // Legacy scatter ids normalize to the unified Quadrant view (preset derived separately).
    expect(normalizeVis("swing")).toBe("quadrant");
    expect(normalizeVis("proximity52")).toBe("quadrant");
    expect(normalizeVis("rsiadx")).toBe("quadrant");
    expect(normalizeVis("trend")).toBe("quadrant");
    expect(VIS_RENDERERS.quadrant).toBeTypeOf("function");
  });

  test("every registered viz has a renderer", () => {
    for (const option of VIS_OPTIONS) {
      expect(VIS_RENDERERS[option.value]).toBeTypeOf("function");
    }
    expect(VIS_RENDERERS.flow, "flow has no renderer").toBeTypeOf("function");
    expect(VIS_RENDERERS.quadrant, "quadrant has no renderer").toBeTypeOf("function");
    expect(VIS_RENDERERS.range52, "range52 has no renderer").toBeTypeOf("function");
  });

  test("every registered viz has an explicit data scope", () => {
    expect(Object.keys(VIS_DATA_SCOPE).sort()).toEqual(VIS_OPTIONS.map((o) => o.value).sort());
    for (const option of VIS_OPTIONS) {
      expect(
        Object.prototype.hasOwnProperty.call(VIS_DATA_SCOPE, option.value),
        `${option.value} has no explicit data scope`,
      ).toBe(true);
      expect(["universe", "overall"]).toContain(VIS_DATA_SCOPE[option.value]);
    }
  });

  test("only Themes reads the all-equity snapshot", () => {
    expect(VIS_DATA_SCOPE.themes).toBe("overall");
    for (const option of VIS_OPTIONS) {
      expect(VIS_DATA_SCOPE[option.value], `${option.value} uses the wrong data scope`).toBe(
        option.value === "themes" ? "overall" : "universe",
      );
    }
    expect(VIS_OPTIONS.filter((o) => VIS_DATA_SCOPE[o.value] === "overall").map((o) => o.value)).toEqual([
      "themes",
    ]);
  });

  test("scope and renderer registries cover exactly the same modes", () => {
    expect(Object.keys(VIS_DATA_SCOPE).sort()).toEqual(Object.keys(VIS_RENDERERS).sort());
  });

  test("the default viz renders the heatmap implementation", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} />);
    expect(screen.getByTestId("market-map-view")).toBeInTheDocument();
    expect(screen.getByTestId("market-map-canvas")).toBeInTheDocument();
  });

  test("registry dispatch threads aggregates to the flow renderer", async () => {
    render(() => (
      <UIProvider>
        {VIS_RENDERERS.flow({
          rows: [row("A", 100, 55)],
          aggregates: {
            sector_flow: [
              {
                sector: "Gamma",
                turnover: 9000,
                signed_turnover: -7777,
                median_change: -4.25,
                advances: 2,
                declines: 9,
                missing: 3,
              },
            ],
          },
        })}
      </UIProvider>
    ));
    expect(await screen.findByTestId("market-flow-bar-0")).toHaveAttribute("data-sector", "Gamma");
  });
});

/** The live snapshot this fixed: one +12026% print, the rest within ±43%.
 * The clamping domain now arrives as a backend aggregate, not a client
 * recompute — these renders pass it explicitly. */
describe("aggregate colour domain in the flat map", () => {
  const outlierRows = () => [
    { ...row("VIVIDEL", 100, 55), change: -43 },
    { ...row("DOWN5", 110, 55), change: -5 },
    { ...row("FLAT", 120, 55), change: 0 },
    { ...row("UP5", 130, 55), change: 5 },
    { ...row("MELSTAR", 140, 55), change: 12026 },
  ];

  test("(a) ±5% tiles read red/neutral/green, not the flattened raw ±12026 domain", async () => {
    await renderMap(() => <MarketMapView rows={outlierRows()} aggregates={OUTLIER_AGGREGATES} />);
    // Verify level 0 has clamped visualMin/visualMax (not raw -43..12026).
    const level0 = captured.option.series[0].levels[0];
    expect(level0.visualMin).toBeGreaterThan(-43);
    expect(level0.visualMax).toBeLessThan(12026);
    // The robust window is symmetric around 0 for signed metrics.
    expect(level0.visualMin).toBeCloseTo(-level0.visualMax, 5);
    // visualMin should be roughly -30, visualMax ~30 (robust window).
    expect(level0.visualMin).toBeLessThan(-5);
    expect(level0.visualMax).toBeGreaterThan(5);
    // The level's visualMin/visualMax define the render clamp.
    // The tile data's value[1] is the raw metric value; ECharts clamps at render time.
  });

  test("(b) the +12026% tile saturates at the green end but keeps its true value and area", async () => {
    await renderMap(() => <MarketMapView rows={outlierRows()} aggregates={OUTLIER_AGGREGATES} />);
    const bad = tiles().find((d) => d.name === "MELSTAR")!;
    // The data's value[1] is the raw metric value (12026).
    // ECharts will clamp it to visualMax at render time via level 0's visualMax.
    expect(bad.value[1]).toBe(12026);
    expect(bad.metricValue).toBe("+12026.0%");
    expect(areaOf(bad)).toBe(12026);
    // Verify the level config has visualMax < 12026 (so it clamps at render).
    const level0 = captured.option.series[0].levels[0];
    expect(level0.visualMax).toBeLessThan(12026);
  });

  test("(f) an aggregate domain deliberately differing from the rows is the one consumed", async () => {
    const rows = [
      { ...row("DOWN5", 110, 55), change: -5 },
      { ...row("UP5", 130, 55), change: 5 },
    ];
    // Rows alone compute −5..5; the aggregate says ±2. Only consumption passes.
    await renderMap(() => (
      <MarketMapView
        rows={rows}
        aggregates={{ color_domains: { change_pct: { min: -2, max: 2 } } }}
      />
    ));
    const level0 = captured.option.series[0].levels[0];
    expect(level0.visualMin).toBe(-2);
    expect(level0.visualMax).toBe(2);
  });

  test("(e) the legend states the clamped domain, never the corrupt raw extreme", async () => {
    await renderMap(() => <MarketMapView rows={outlierRows()} aggregates={OUTLIER_AGGREGATES} />);
    const legend = screen.getByTestId("market-map-legend");
    expect(legend).not.toHaveTextContent("12026");
    const range = screen.getByTestId("market-map-color-range");
    expect(range).toHaveTextContent("≤");
    const clampNote = screen.getByTestId("market-map-color-clamp-note");
    expect(clampNote).toHaveTextContent(/saturat/i);
    expect(clampNote.className).toContain("hidden");
    expect(clampNote.className).toContain("sm:inline");
    expect(legend.getAttribute("title")).toContain("saturates past bounds");
  });
});

/** The diverging scale needs a stated direction: red is low, green is high. */
describe("MarketMapView — red-green legend states direction", () => {
  test("(e) the legend reads low → high and paints red → neutral → green", async () => {
    const rows = [row("A", 100, 55), row("B", 200, 70)];
    await renderMap(() => <MarketMapView rows={rows} />);
    expect(screen.getByTestId("market-map-color-direction")).toHaveTextContent("low → high");
    const bar = screen.getByTestId("market-map-color-range").querySelector("div[style*='linear-gradient']") as HTMLElement;
    const style = bar.getAttribute("style")!;
    // Endpoint order is the semantic: negative red on the left, positive green
    // on the right, with the raised-surface neutral in the middle.
    expect(style).toContain("#D92B3F");
    expect(style).toContain("#1F242D");
    expect(style).toContain("#29C37E");
    expect(style.indexOf("#D92B3F")).toBeLessThan(style.indexOf("#29C37E"));
  });
});

/** Audit: a linear position scale has no zero anchor, so the legend must say what hue encodes. */
describe("MarketMapView — legend honesty audit", () => {
  const flatRows = () => [
    { ...row("LOSS", 100, 55), change: -5 },
    { ...row("GAIN", 200, 60), change: 5 },
  ];
  const outlierRows = () => [
    { ...row("VIVIDEL", 100, 55), change: -43 },
    { ...row("DOWN5", 110, 55), change: -5 },
    { ...row("FLAT", 120, 55), change: 0 },
    { ...row("UP5", 130, 55), change: 5 },
    { ...row("MELSTAR", 140, 55), change: 12026 },
  ];

  test("(a) the legend names the active metric and its clamped low..high bounds", async () => {
    await renderMap(() => <MarketMapView rows={outlierRows()} aggregates={OUTLIER_AGGREGATES} />);
    expect(screen.getByTestId("market-map-color-label")).toHaveTextContent("Day Change");
    const range = screen.getByTestId("market-map-color-range");
    expect(range).toHaveTextContent("≤");
    expect(range).toHaveTextContent("≥");
    expect(range).not.toHaveTextContent("12026");
    expect(screen.getByTestId("market-map-color-clamp-note")).toHaveTextContent(/saturat/i);
    // The scale note is part of an honest legend, not an optional extra.
    expect(screen.getByTestId("market-map-color-direction")).toHaveTextContent(/position in range/i);
  });

  test("(c) the legend states hue = position in range, not gain/loss", async () => {
    await renderMap(() => <MarketMapView rows={flatRows()} />);
    const direction = screen.getByTestId("market-map-color-direction");
    expect(direction).toHaveTextContent("low → high");
    expect(direction).toHaveTextContent(/position in range/i);
    expect(direction).toHaveTextContent(/not gain\/loss/i);
  });
});

/** P2-04: at 390 the legend must show the semantic notes, not only a tooltip. */
describe("MarketMapView — canvas host fills the available pane", () => {
  test("canvas host has no size caps or centering at any width", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55), row("B", 200, 70)]} />);
    const host = screen.getByTestId("market-map-canvas-host");
    const classes = host.className.split(/\s+/);
    // No empty bands: nothing caps the host height/width or centres it, so
    // the flex-1 host spans the main column on tall and 4K panes alike.
    expect(classes.filter((c) => c.includes("max-h") || c.includes("max-w"))).toEqual([]);
    expect(classes).not.toContain("mx-auto");
    expect(classes).toContain("flex-1");
    expect(classes).toContain("w-full");
    expect(host).toHaveStyle({ "min-height": "320px" });
    expect(captured.option.series[0].top).toBe(44);
    expect(captured.option.series[0].squareRatio).toBe(1);
    expect(captured.option.series[0].animationDurationUpdate).toBe(500);
  });
});

/** The flat-only gate must not leak into the two shared treemap callers. */
describe("shared-code guard — NSE heatmap and sector treemap stay byte-identical", () => {
  const guardStyle = {
    borderDark: "#000",
    borderLight: "#fff",
    label: { fontSize: 12, fontWeight: 600 as const, lineHeight: 1 },
    changePositive: "#0f0",
    changeNegative: "#f00",
    sortTilesByValueDesc: false,
  };
  const stocks = [
    toTreemapRow({ ...row("A1", 100, 50), change: 4 }),
    toTreemapRow({ ...row("A2", 100, 50), change: 2 }),
    toTreemapRow({ ...row("B1", 100, 50), sector: "IT", change: 6 }),
  ];
  const replacer = (_key: string, value: unknown) => (typeof value === "function" ? "[fn]" : value);

  // Frozen before the flat-map gate existed. The NSE heatmap calls the shared
  // builder directly; the sector treemap calls it through the wrapper. Neither
  // may inherit the flat map's label.show override or a new fill/order.
  // The sector series now tweens between polls (merge setOption at the root,
  // non-zero update duration); while drilled, the root-restore path snaps.
  const FLAT_BEFORE = `{"tooltip":{"trigger":"item","confine":true,"backgroundColor":"#1F242D","borderColor":"#2C313B","textStyle":{"color":"#E8E8E8"},"formatter":"[fn]"},"series":[{"type":"treemap","sort":false,"top":0,"left":0,"right":0,"bottom":0,"roam":false,"nodeClick":false,"squareRatio":1,"label":{"show":true,"position":"inside","formatter":"[fn]","fontSize":12,"fontWeight":600,"lineHeight":1},"breadcrumb":{"show":false},"itemStyle":{"borderColor":"#000","borderWidth":1,"gapWidth":0},"levels":[{"itemStyle":{"borderColor":"#000","borderWidth":0,"gapWidth":0}},{"itemStyle":{"borderColorSaturation":0.6,"gapWidth":0,"borderWidth":1}}],"data":[{"name":"A1","value":4,"path":"A1","nameFull":"A1","sector":"Energy","price":100,"change":4,"mcap":1000000000,"pe":null,"metricLabel":"Day Change","metricValue":"+4.0%","metricNumeric":4,"label":{"color":"#F0F6FC"},"itemStyle":{"color":"rgb(20,149,89)"},"logoUrl":"/api/logos/symbol/A1.svg?v=2"},{"name":"A2","value":2,"path":"A2","nameFull":"A2","sector":"Energy","price":100,"change":2,"mcap":1000000000,"pe":null,"metricLabel":"Day Change","metricValue":"+2.0%","metricNumeric":2,"label":{"color":"#F0F6FC"},"itemStyle":{"color":"rgb(28,163,102)"},"logoUrl":"/api/logos/symbol/A2.svg?v=2"},{"name":"B1","value":6,"path":"B1","nameFull":"B1","sector":"IT","price":100,"change":6,"mcap":1000000000,"pe":null,"metricLabel":"Day Change","metricValue":"+6.0%","metricNumeric":6,"label":{"color":"#F0F6FC"},"itemStyle":{"color":"rgb(14,138,79)"},"logoUrl":"/api/logos/symbol/B1.svg?v=2"}]}]}`;
  const SECTOR_BEFORE = `{"tooltip":{"trigger":"item","confine":true,"backgroundColor":"#1F242D","borderColor":"#2C313B","textStyle":{"color":"#E8E8E8"},"formatter":"[fn]"},"series":[{"type":"treemap","sort":false,"top":0,"left":0,"right":0,"bottom":0,"roam":false,"nodeClick":"link","squareRatio":1,"label":{"show":true,"position":"inside","formatter":"[fn]","fontSize":12,"fontWeight":600,"lineHeight":1},"breadcrumb":{"show":true,"height":18,"bottom":2,"itemStyle":{"color":"#1F242D","textStyle":{"color":"#E8E8E8"}},"emphasis":{"itemStyle":{"color":"#1F242D"}}},"itemStyle":{"borderColor":"#000","borderWidth":1,"gapWidth":0},"levels":[{"itemStyle":{"borderColor":"#000","borderWidth":0,"gapWidth":0}},{"itemStyle":{"borderColor":"#2C313B","borderWidth":1,"gapWidth":1},"upperLabel":{"show":true,"height":18,"color":"#E8E8E8","fontWeight":"bold","formatter":"{b}"}},{"itemStyle":{"borderColorSaturation":0.6,"gapWidth":0,"borderWidth":1}},{"itemStyle":{"borderColorSaturation":0.6,"gapWidth":0,"borderWidth":1}}],"data":[{"name":"Energy","value":6,"sectorParent":true,"stockCount":2,"children":[{"name":"A1","value":4,"path":"A1","nameFull":"A1","sector":"Energy","price":100,"change":4,"mcap":1000000000,"pe":null,"metricLabel":"Day Change","metricValue":"+4.0%","metricNumeric":4,"label":{"color":"#F0F6FC","show":true},"itemStyle":{"color":"rgb(20,149,89)"},"logoUrl":"/api/logos/symbol/A1.svg?v=2"},{"name":"A2","value":2,"path":"A2","nameFull":"A2","sector":"Energy","price":100,"change":2,"mcap":1000000000,"pe":null,"metricLabel":"Day Change","metricValue":"+2.0%","metricNumeric":2,"label":{"color":"#F0F6FC","show":true},"itemStyle":{"color":"rgb(28,163,102)"},"logoUrl":"/api/logos/symbol/A2.svg?v=2"}],"label":{"show":false,"color":"#E8E8E8"},"itemStyle":{"color":"#1F242D"}},{"name":"IT","value":6,"sectorParent":true,"stockCount":1,"children":[{"name":"B1","value":6,"path":"B1","nameFull":"B1","sector":"IT","price":100,"change":6,"mcap":1000000000,"pe":null,"metricLabel":"Day Change","metricValue":"+6.0%","metricNumeric":6,"label":{"color":"#F0F6FC","show":true},"itemStyle":{"color":"rgb(14,138,79)"},"logoUrl":"/api/logos/symbol/B1.svg?v=2"}],"label":{"show":false,"color":"#E8E8E8"},"itemStyle":{"color":"#1F242D"}}],"animation":true,"animationDurationUpdate":500,"animationEasing":"quadInOut","animationEasingUpdate":"quadInOut","leafDepth":2}]}`;

  test("(d) the NSE flat builder and the sector wrapper emit byte-identical options", () => {
    const flat = buildStockTreemapOption(stocks, "change_pct", MARKET_SIZE_METRICS, true, guardStyle, "metric");
    const nested = buildSectorTreemapOption(stocks, "change_pct", MARKET_SIZE_METRICS, true, guardStyle);
    expect(JSON.stringify(flat, replacer)).toBe(FLAT_BEFORE);
    expect(JSON.stringify(nested.option, replacer)).toBe(SECTOR_BEFORE);
  });
});

describe("MarketMapView — perf: merge updates and poll stability", () => {
  test("metric switches apply via merge setOption (never notMerge)", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55), row("B", 200, 65)]} />);
    const before = captured.calls.length;
    choose("rsi");
    await vi.waitFor(() => expect(metricLabel()).toBe("RSI"));
    expect(captured.calls.length).toBeGreaterThan(before);
    for (const call of captured.calls) {
      expect(call.opts?.notMerge).not.toBe(true);
    }
  });

  // Live-only defect history: with animation on and animationDurationUpdate:0,
  // ECharts' treemap update animation reverts tile shapes to their old shapes
  // and animates with a zero-duration track (Animator keyframe percents are
  // time/maxTime = 0/0 NaN), leaving logo-only frames after a metric switch.
  // A real non-zero update duration keeps maxTime > 0; the assertion below is
  // that a metric switch still leaves every tile with a positive area.
  test("a metric switch keeps every tile shape with a real update duration", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55), row("B", 200, 65)]} />);
    choose("market_cap");
    await vi.waitFor(() => expect(metricLabel()).toBe("Market Cap"));
    expect(captured.option.series[0].animation).toBe(true);
    expect(captured.option.series[0].animationDurationUpdate).toBeGreaterThan(0);
    expect(captured.option.series[1].animation).toBe(false);
    expect(tiles().length).toBeGreaterThan(0);
    for (const tile of tiles()) {
      expect(areaOf(tile), tile.name).toBeGreaterThan(0);
    }
  });

  test("a poll tick with identical values triggers no setOption at all", async () => {
    const initial = [row("A", 100, 55), row("B", 200, 65)];
    const [rows, setRows] = createSignal(initial);
    await renderMap(() => <MarketMapView rows={rows()} />);
    // Let the idle logo flip land and settle every pending rebuild.
    await new Promise((resolve) => setTimeout(resolve, 700));
    const settledCalls = captured.calls.length;
    expect(settledCalls).toBeGreaterThan(0);

    // Same values, fresh identities — the live poll shape.
    setRows(initial.map((r) => ({ ...r })));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(captured.calls.length).toBe(settledCalls);
  }, 10000);

  test("a poll tick with changed values still rebuilds exactly via merge", async () => {
    const [rows, setRows] = createSignal([row("A", 100, 55), row("B", 200, 65)]);
    await renderMap(() => <MarketMapView rows={rows()} />);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const settledCalls = captured.calls.length;

    setRows([row("A", 300, 55), { ...row("B", 200, 65), change: 9 }]);
    await vi.waitFor(() => expect(captured.calls.length).toBeGreaterThan(settledCalls));
    expect(tiles()[0]?.name).toBe("B");
  }, 10000);
});

/** Group by + Logos: the former sector tab folded into the heatmap. */
describe("MarketMapView — Group by sector and Logos toggle", () => {
  const groupCheckbox = () => screen.getByTestId("market-map-group") as HTMLInputElement;
  const chooseGroup = (value: "none" | "sector") => {
    const box = groupCheckbox();
    if ((value === "sector") !== box.checked) fireEvent.click(box);
  };
  const logosSwitch = () => screen.getByTestId("market-map-logos") as HTMLInputElement;
  const groupedData = () => (captured.option?.series?.[0]?.data ?? []) as Tile[];
  const groupedChildren = () => groupedData().flatMap((p: Tile) => p.children ?? []);
  const flatLogoTiles = () => (captured.option?.series?.[1]?.data ?? []) as Tile[];
  const groupedLogoChildren = () =>
    ((captured.option?.series?.[1]?.data ?? []) as Tile[]).flatMap((p: Tile) => p.children ?? []);

  async function renderGrouped(
    jsx: () => unknown,
  ) {
    await renderMap(jsx);
    chooseGroup("sector");
    await vi.waitFor(() =>
      expect(
        groupedData().length > 0 && groupedData()[0]!.sectorParent === true,
      ).toBe(true),
    );
  }

  function stubIdleNow(): () => void {
    const win = window as unknown as Record<string, unknown>;
    const origIdle = win.requestIdleCallback;
    const origCancel = win.cancelIdleCallback;
    win.requestIdleCallback = (cb: () => void) => {
      cb();
      return 1;
    };
    win.cancelIdleCallback = () => {};
    return () => {
      if (origIdle === undefined) delete win.requestIdleCallback;
      else win.requestIdleCallback = origIdle;
      if (origCancel === undefined) delete win.cancelIdleCallback;
      else win.cancelIdleCallback = origCancel;
    };
  }

  test("an identical grouped poll does not rebuild the option", async () => {
    const restoreIdle = stubIdleNow();
    try {
      const initial = [row("A", 100, 55), row("B", 200, 65), row("C", 90, 45)];
      const [rows, setRows] = createSignal<MarketRow[]>(initial);
      await renderGrouped(() => <MarketMapView rows={rows()} />);
      await vi.waitFor(() => expect(groupedData().length).toBeGreaterThan(0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      const settled = captured.calls.length;

      // Same values, fresh identities: the live poll shape.
      setRows(initial.map((item) => ({ ...item })));
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(captured.calls.length).toBe(settled);
    } finally {
      restoreIdle();
    }
  });

  test("default is flat with logos on; no sector mode remains in the registry", async () => {
    expect(VIS_OPTIONS.map((o) => o.value)).not.toContain("sector");
    expect("sector" in VIS_RENDERERS).toBe(false);
    expect(normalizeVis("sector")).toBe("heatmap");
    expect(normalizeVis("heatmap")).toBe("heatmap");

    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} />);
    expect(groupCheckbox().checked).toBe(false);
    expect(logosSwitch().checked).toBe(true);
    expect(tiles().every((d) => !d.sectorParent)).toBe(true);
    expect(screen.queryByTestId("market-map-grouped-canvas")).not.toBeInTheDocument();
  });

  test("the Vis heatmap registry entry opens grouped by sector", async () => {
    await renderMap(() =>
      VIS_RENDERERS.heatmap({ rows: [row("A", 100, 55), row("B", 200, 65)] } as never),
    );
    expect(groupCheckbox().checked).toBe(true);
    expect(screen.getByTestId("market-map-grouped-canvas")).toBeInTheDocument();
  });

  test("theme grouping labels parents by theme and keeps each theme complete", async () => {
    themeMembershipMock.mockResolvedValue(
      new Map([
        ["A", ["Defence"]],
        ["B", ["Defence", "PSU Banks"]],
      ]),
    );
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55), row("B", 200, 65)]} />);
    fireEvent.click(screen.getByTestId("market-map-group-theme"));
    await vi.waitFor(() =>
      expect(groupedData().some((p) => p.sectorParent === true)).toBe(true),
    );
    expect(groupedData().map((p) => p.name).sort()).toEqual(["Defence", "PSU Banks"]);
    // A stock in two themes appears under each, so every theme is complete.
    expect(groupedData().find((p) => p.name === "Defence")!.children).toHaveLength(2);
    expect(groupedData().find((p) => p.name === "PSU Banks")!.children).toHaveLength(1);
    // The counter reports themed stocks (each theme complete), not the tile sum.
    expect(screen.getByTestId("market-map-count")).toHaveTextContent("2 themed stocks · 2 themes");
  });

  test("theme grouping leaves unthemed stocks out of the map and discloses them", async () => {
    themeMembershipMock.mockResolvedValue(new Map([["A", ["Defence"]]]));
    await renderMap(() => (
      <MarketMapView rows={[row("A", 100, 55), row("C", 50, 45)]} />
    ));
    fireEvent.click(screen.getByTestId("market-map-group-theme"));
    await vi.waitFor(() =>
      expect(groupedData().some((p) => p.sectorParent === true)).toBe(true),
    );
    expect(groupedData().map((p) => p.name)).toEqual(["Defence"]);
    // C has no curated theme: excluded from the theme map, but disclosed.
    expect(screen.getByTestId("market-map-count")).toHaveTextContent(
      "1 themed stocks · 1 themes · 1 without theme",
    );
  });

  test("theme mode shows a retryable state when membership fails, then recovers", async () => {
    themeMembershipMock.mockRejectedValueOnce(new Error("boom"));
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} />);
    fireEvent.click(screen.getByTestId("market-map-group-theme"));
    const retry = await screen.findByTestId("market-map-theme-retry");
    expect(screen.getByTestId("market-map-theme-pending")).toHaveTextContent(
      "Themes could not be loaded.",
    );
    expect(screen.queryByTestId("market-map-grouped-canvas")).not.toBeInTheDocument();

    themeMembershipMock.mockResolvedValueOnce(new Map([["A", ["Defence"]]]));
    fireEvent.click(retry);
    await vi.waitFor(() => expect(groupedData()[0]?.name).toBe("Defence"));
    expect(screen.queryByTestId("market-map-theme-pending")).not.toBeInTheDocument();
  });

  test("sector and theme grouping are mutually exclusive", async () => {
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} />);
    const sector = () => screen.getByTestId("market-map-group") as HTMLInputElement;
    const theme = () => screen.getByTestId("market-map-group-theme") as HTMLInputElement;
    expect(sector().checked).toBe(false);
    expect(theme().checked).toBe(false);
    fireEvent.click(sector());
    expect(sector().checked).toBe(true);
    fireEvent.click(theme());
    expect(theme().checked).toBe(true);
    expect(sector().checked).toBe(false);
    fireEvent.click(theme());
    expect(theme().checked).toBe(false);
  });

  test("theme grouping is offered for the US universe and fetches US membership", async () => {
    themeMembershipMock.mockResolvedValue(new Map([["A", ["US AI"]]]));
    await renderMap(() => <MarketMapView rows={[row("A", 100, 55)]} currency="USD" />);
    expect(screen.getByTestId("market-map-group")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("market-map-group-theme"));
    await vi.waitFor(() => expect(groupedData()[0]?.name).toBe("US AI"));
    // The membership request carries the US market, not India's.
    expect(themeMembershipMock).toHaveBeenCalledWith(expect.anything(), "us");
  });

  test("India and US theme memberships stay separate across mode switches", async () => {
    themeMembershipMock.mockClear();
    themeMembershipMock.mockImplementation((_signal: AbortSignal, market: string) =>
      Promise.resolve(
        market === "us"
          ? new Map([["A", ["US AI"]]])
          : new Map([["A", ["Defence"]]]),
      ),
    );
    const [currency, setCurrency] = createSignal<"INR" | "USD">("INR");
    await renderMap(() => (
      <MarketMapView rows={[row("A", 100, 55)]} currency={currency()} />
    ));
    fireEvent.click(screen.getByTestId("market-map-group-theme"));
    await vi.waitFor(() => expect(groupedData()[0]?.name).toBe("Defence"));

    batch(() => setCurrency("USD"));
    await vi.waitFor(() => expect(groupedData()[0]?.name).toBe("US AI"));
    expect(themeMembershipMock).toHaveBeenCalledTimes(2);
  });

  test("Group by Sector switches the builder: parents, children and Other chunks", async () => {
    const rows = Array.from({ length: 23 }, (_, i) => ({
      ...row(`S${i}`, 100, 50),
      change: i + 1,
    }));
    await renderGrouped(() => <MarketMapView rows={rows} />);
    // Root-level updates merge so ECharts tweens tiles; only the drilled
    // restore path writes with notMerge.
    expect(captured.calls.at(-1)?.opts?.notMerge).not.toBe(true);
    const data = groupedData();
    expect(data.map((p) => p.name)).toEqual(["Energy"]);
    expect(data[0]!.sectorParent).toBe(true);
    const children = data[0]!.children as Tile[];
    expect(children).toHaveLength(21); // 20 shown + one Other rollup
    const other = children.find((c) => c.isOther);
    expect(other.name).toBe("Other");
    expect((other as unknown as { nameFull: string }).nameFull).toBe("Other (3)");
    expect(other.children.map((c: Tile) => c.name)).toEqual(["S2", "S1", "S0"]);
    // Drill flags from the grouped builder reach the chart.
    const series = captured.option.series[0];
    expect(series.nodeClick).toBe("link");
    expect(series.leafDepth).toBe(2);
    expect(series.breadcrumb.show).toBe(true);
    expect(screen.getByTestId("market-map-count")).toHaveTextContent("23 stocks · 1 sectors");

    chooseGroup("none");
    await vi.waitFor(() => expect(tiles()[0]?.name).toBe("S22"));
    expect(tiles().every((d) => !d.sectorParent)).toBe(true);
    expect(screen.queryByTestId("market-map-grouped-canvas")).not.toBeInTheDocument();
  });

  test("grouped children keep the day-change ramp; parents keep a neutral fill", async () => {
    const rows = [
      { ...row("UP", 100, 50), change: 4 },
      { ...row("DOWN", 100, 50), change: -2.5 },
    ];
    await renderGrouped(() => <MarketMapView rows={rows} />);
    const { min, max } = getStockMetricRange(rows.map((r) => toTreemapRow(r)), "change_pct");
    const parent = groupedData()[0]!;
    const down = parent.children.find((c: Tile) => c.name === "DOWN");
    const up = parent.children.find((c: Tile) => c.name === "UP");
    expect(down.itemStyle.color).toBe(marketTileColor(-2.5, min, max));
    expect(up.itemStyle.color).toBe(marketTileColor(4, min, max));
    expect(down.itemStyle.color).not.toBe(up.itemStyle.color);
    expect(parent.itemStyle.color).not.toBe(up.itemStyle.color);
  });

  test("grouped clicks: leaves open the symbol, parents and Other do not", async () => {
    const onSymbolClick = vi.fn();
    await renderGrouped(() => (
      <MarketMapView rows={[row("RELIANCE", 100, 50)]} onSymbolClick={onSymbolClick} />
    ));
    captured.clickHandler?.({ data: { name: "Energy", sectorParent: true } });
    captured.clickHandler?.({ data: { name: "Other (7)", isOther: true } });
    expect(onSymbolClick).not.toHaveBeenCalled();
    captured.clickHandler?.({ data: { name: "RELIANCE", value: 1, sector: "Energy" } });
    expect(onSymbolClick).toHaveBeenCalledWith("RELIANCE");
  });

  test("a drilled tail stock under Other is recoloured and clickable", async () => {
    const rows = Array.from({ length: 23 }, (_, i) => ({
      ...row(`S${i}`, 100, 50),
      change: i + 1,
    }));
    const onSymbolClick = vi.fn();
    await renderGrouped(() => <MarketMapView rows={rows} onSymbolClick={onSymbolClick} />);
    const other = groupedData()[0]!.children.find((c: Tile) => c.isOther);
    const { min, max } = getStockMetricRange(rows.map((r) => toTreemapRow(r)), "change_pct");
    const tail = other.children.find((c: Tile) => c.name === "S0");
    expect(tail.itemStyle.color).toBe(marketTileColor(1, min, max));
    captured.clickHandler?.({ data: other });
    expect(onSymbolClick).not.toHaveBeenCalled();
    captured.clickHandler?.({ data: tail });
    expect(onSymbolClick).toHaveBeenCalledWith("S0");
  });

  test("poll updates restore the drilled Other root on both series, even when the tail count changes", async () => {
    const initial = Array.from({ length: 23 }, (_, i) => ({
      ...row(`S${i}`, 100, 50),
      change: i + 1,
    }));
    const [rows, setRows] = createSignal<MarketRow[]>(initial);
    await renderGrouped(() => <MarketMapView rows={rows()} />);

    const treeRootFor = (seriesIndex: number) =>
      captured.chart.getModel().getSeriesByIndex(seriesIndex).getData().tree.root;
    const findOtherNode = (node: any): any => {
      if (!node) return null;
      if (typeof node.name === "string" && (node.name === "Other" || node.name.startsWith("Other "))) return node;
      for (const child of node.children ?? []) {
        const found = findOtherNode(child);
        if (found) return found;
      }
      return null;
    };
    await vi.waitFor(() => expect(findOtherNode(treeRootFor(0))?.name).toBe("Other"));

    captured.chart.__setViewRoot(0, findOtherNode(treeRootFor(0)));
    captured.chart.__setViewRoot(1, findOtherNode(treeRootFor(1)));
    captured.dispatchActions.length = 0;
    captured.calls.length = 0;

    // Poll with one stock removed: the tail shrinks from 3 to 2.
    setRows(initial.slice(1));
    await vi.waitFor(() =>
      expect(
        captured.dispatchActions.some(
          (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 0,
        ),
      ).toBe(true),
    );
    expect(captured.calls.some((c) => c.opts?.notMerge === true)).toBe(true);

    const mainRestore = captured.dispatchActions.find(
      (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 0,
    );
    expect(mainRestore.targetNode.name).toBe("Other");
    expect(mainRestore.targetNode).toBe(findOtherNode(treeRootFor(0)));
    const overlayRestore = captured.dispatchActions.find(
      (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 1,
    );
    expect(overlayRestore.targetNode.name).toBe("Other");
    expect(overlayRestore.targetNode).toBe(findOtherNode(treeRootFor(1)));
  });

  test("a poll restores the drilled Other chunk ordinal after the tail is re-chunked", async () => {
    const mk = (changes: number[]): MarketRow[] =>
      changes.map((change, i) => ({ ...row(`S${i}`, 100, 50), change }));
    const [rows, setRows] = createSignal<MarketRow[]>(mk([...Array(20).fill(5), 4, 4]));
    await renderGrouped(() => <MarketMapView rows={rows()} />);

    const treeRootFor = (seriesIndex: number) =>
      captured.chart.getModel().getSeriesByIndex(seriesIndex).getData().tree.root;
    const otherChunks = (node: any): any[] => {
      const out: any[] = [];
      const walk = (n: any) => {
        for (const child of n?.children ?? []) {
          if (typeof child?.name === "string" && child.name.startsWith("Other")) out.push(child);
          else walk(child);
        }
      };
      walk(node);
      return out;
    };
    const chunk = (ordinal: string) =>
      otherChunks(treeRootFor(0)).find(
        (n) => n.name === ordinal || n.name.startsWith(`${ordinal} `),
      );

    await vi.waitFor(() =>
      expect(otherChunks(treeRootFor(0)).map((n) => n.name)).toEqual([
        "Other 1",
        "Other 2",
      ]),
    );

    captured.chart.__setViewRoot(0, chunk("Other 2"));
    captured.dispatchActions.length = 0;

    // Re-chunk the tail: [4,2,2,2] splits as [4] and [2,2], so the drilled
    // chunk 2 changes its count while chunk 1 still exists. A first-Other
    // match would restore into chunk 1.
    setRows(mk([...Array(20).fill(5), 4, 2, 2, 2]));
    await vi.waitFor(() =>
      expect(
        captured.dispatchActions.some(
          (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 0,
        ),
      ).toBe(true),
    );
    const restore = captured.dispatchActions.find(
      (a: any) => a.type === "treemapRootToNode" && a.seriesIndex === 0,
    );
    expect(restore.targetNode.name).toBe("Other 2");
    expect(restore.targetNode).toBe(chunk("Other 2"));
    expect(restore.targetNode).not.toBe(chunk("Other 1"));
  });

  test("a sector reclassification alone rebuilds the grouped option", async () => {
    const [rows, setRows] = createSignal<MarketRow[]>([
      { ...row("A", 100, 50), sector: "Energy", change: 3 },
      { ...row("B", 100, 50), sector: "Energy", change: 2 },
    ]);
    await renderGrouped(() => <MarketMapView rows={rows()} />);
    expect(groupedData().map((p) => p.name)).toEqual(["Energy"]);

    // Only the sector changes: same symbols, caps, prices and metric values.
    setRows([
      { ...row("A", 100, 50), sector: "IT", change: 3 },
      { ...row("B", 100, 50), sector: "Energy", change: 2 },
    ]);
    await vi.waitFor(() =>
      expect(groupedData().map((p) => p.name)).toEqual(["IT", "Energy"]),
    );
  });

  test("expanding opens the grouped fullscreen overlay and Escape closes it", async () => {
    await renderGrouped(() => <MarketMapView rows={[row("A", 100, 50)]} />);
    expect(screen.queryByTestId("market-map-grouped-fullscreen-modal")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("market-map-grouped-expand"));
    expect(await screen.findByTestId("market-map-grouped-fullscreen-modal")).toBeInTheDocument();
    expect(screen.getByTestId("market-map-grouped-full-canvas")).toBeInTheDocument();
    expect(screen.queryByTestId("market-map-grouped-canvas")).not.toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await vi.waitFor(() =>
      expect(screen.queryByTestId("market-map-grouped-fullscreen-modal")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-map-grouped-canvas")).toBeInTheDocument();
  });

  test("grouped aggregate domain drives tile colours and the legend range", async () => {
    const rows = [
      { ...row("MID", 100, 50), perf1m: 4 },
      { ...row("LOW", 100, 50), perf1m: -4 },
    ];
    await renderGrouped(() => (
      <MarketMapView
        rows={rows}
        sizeBy="perf_1m"
        aggregates={{ color_domains: { perf_1m: { min: -2, max: 10 } } }}
      />
    ));
    const mid = groupedChildren().find((c) => c.name === "MID");
    expect(mid.itemStyle.color).toBe(marketTileColor("perf_1m", 4, -2, 10));
    expect(mid.itemStyle.color).toBe(marketLerpRgb(50));
    const range = screen.getByTestId("market-map-color-range");
    expect(range).toHaveTextContent("≤-2.0%");
    expect(range).toHaveTextContent("+10.0%");
    expect(screen.getByTestId("market-map-color-label")).toHaveTextContent("1M Return");
    expect(screen.getByTestId("market-map-color-direction")).toHaveTextContent(/position in range/i);
  });

  test("grouped empty rows show the sector empty message and no canvas", async () => {
    await renderMap(() => <MarketMapView rows={[]} />);
    chooseGroup("sector");
    await vi.waitFor(() =>
      expect(screen.getByTestId("market-map-grouped-empty")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("market-map-grouped-empty")).toHaveTextContent(
      "No sector data in the current filter.",
    );
    expect(screen.queryByTestId("market-map-grouped-canvas")).not.toBeInTheDocument();
  });

  test("Logos toggle off unpaints flat logos and back on repaints them", async () => {
    const restoreIdle = stubIdleNow();
    try {
      const rows = [
        { ...row("BIG", 100, 50), change: 100, logoid: "big-co" },
        { ...row("MID", 100, 50), change: 25, logoid: "mid-co" },
      ];
      await renderMap(() => <MarketMapView rows={rows} />);
      const logoOf = (name: string) => flatLogoTiles().find((d) => d.name === name);
      await vi.waitFor(() => expect(logoOf("BIG")?.label?.show).toBe(true), { timeout: 3000 });

      fireEvent.click(logosSwitch());
      expect(logosSwitch().checked).toBe(false);
      await vi.waitFor(() =>
        expect(flatLogoTiles().every((d) => d.label?.show === false)).toBe(true),
      );

      fireEvent.click(logosSwitch());
      await vi.waitFor(() => expect(logoOf("BIG")?.label?.show).toBe(true), { timeout: 3000 });
      expect(logoOf("BIG")!.label.rich.logo.backgroundColor.image).toContain("/api/logos/big-co.svg");
    } finally {
      restoreIdle();
    }
  });

  test("Logos toggle off unpaints grouped logos; parents and Other never carry one", async () => {
    const restoreIdle = stubIdleNow();
    try {
      const rows = [
        { ...row("BIG", 100, 50), change: 100, logoid: "big-co" },
        { ...row("MID", 100, 50), change: 25, logoid: "mid-co" },
      ];
      await renderGrouped(() => <MarketMapView rows={rows} />);
      const logoChild = (name: string) => groupedLogoChildren().find((c) => c.name === name);
      await vi.waitFor(() => expect(logoChild("BIG")?.label?.show).toBe(true), { timeout: 3000 });
      expect(logoChild("BIG")!.label.position).toBe("insideTop");
      expect(logoChild("BIG")!.label.rich.logo.backgroundColor.image).toContain("/api/logos/big-co.svg");
      for (const parent of captured.option.series[1].data) {
        expect(parent.label.show).toBe(false);
        expect(parent.label.rich).toBeUndefined();
      }

      fireEvent.click(logosSwitch());
      await vi.waitFor(() =>
        expect(groupedLogoChildren().every((c) => c.label?.show === false)).toBe(true),
      );
    } finally {
      restoreIdle();
    }
  });

  test("grouped Other rollup never gets a logo but its tail stocks do", async () => {
    const restoreIdle = stubIdleNow();
    try {
      const rows = Array.from({ length: 22 }, (_, i) => ({
        ...row(`T${i}`, 100, 50),
        change: 30 - i,
      }));
      await renderGrouped(() => <MarketMapView rows={rows} />);
      const otherOverlay = () =>
        groupedLogoChildren().find((c) => c.isOther);
      await vi.waitFor(() =>
        expect((otherOverlay()?.children ?? []).some((c: any) => c.label?.show === true)).toBe(true),
      );
      const other = otherOverlay()!;
      expect(other.name).toBe("Other");
      expect((other as unknown as { nameFull?: string }).nameFull).toBe("Other (2)");
      expect(other.label.show).toBe(false);
      expect(other.label.rich).toBeUndefined();
      const tailLogo = (other.children as Tile[]).find((c) => c.label?.show === true);
      expect(tailLogo!.label.formatter).toBe("{logo|}");
      expect(captured.option.series[1].leafDepth).toBe(2);
    } finally {
      restoreIdle();
    }
  });

  // Badge-fit gate quantification (verifier blocker): tileLogoSizePx needs
  // side >= 80px when the centred two-line label is shown
  // (floor((side-28)/2-6-4) >= 16). At Day Change sizing over a full
  // universe the largest tile's side is ~65px on the 1200x700 fallback box,
  // so grouped badges are gate-excluded even though labels paint — the same
  // inherited gate the legacy sector tab used (its copy of the constants
  // was value-identical). At Market Cap sizing the largest tile dominates
  // the total and clears the gate easily.
  test("grouped Day Change sizing admits 0 badges (largest side below the 80px fit gate) though its label paints", async () => {
    const restoreIdle = stubIdleNow();
    try {
      const rows: MarketRow[] = [
        { ...row("BIG", 100, 50), change: 10, logoid: "big-co" },
        ...Array.from({ length: 1999 }, (_, i) => row(`S${String(i).padStart(4, "0")}`, 100, 50)),
      ];
      await renderGrouped(() => <MarketMapView rows={rows} />);
      await vi.waitFor(() => expect(captured.option.series[1]).toBeTruthy());
      // The overlay series exists and mirrors the grouped nesting...
      expect(captured.option.series[1].data[0].sectorParent).toBe(true);
      // ...the largest tile keeps its centred label (side ~65px >= 38px
      // label gate) but no badge fits above it (needs >= 80px).
      const big = groupedChildren().find((c) => c.name === "BIG")!;
      expect(big.label.show).toBe(true);
      const badges = groupedLogoChildren().filter((c) => c.label?.show === true);
      expect(badges).toHaveLength(0);
      expect(groupedLogoChildren().find((c) => c.name === "BIG")?.label?.show).toBe(false);
    } finally {
      restoreIdle();
    }
  });

  test("grouped Market Cap sizing admits the dominant tile's badge", async () => {
    const restoreIdle = stubIdleNow();
    try {
      const rows: MarketRow[] = [
        { ...row("BIG", 100_000_000, 50), logoid: "big-co" },
        ...Array.from({ length: 1999 }, (_, i) => row(`S${String(i).padStart(4, "0")}`, 100, 50)),
      ];
      await renderGrouped(() => <MarketMapView rows={rows} sizeBy="market_cap" />);
      const logoChild = (name: string) => groupedLogoChildren().find((c) => c.name === name);
      await vi.waitFor(() => expect(logoChild("BIG")?.label?.show).toBe(true), { timeout: 3000 });
      const badges = groupedLogoChildren().filter((c) => c.label?.show === true);
      expect(badges.map((c) => c.name)).toEqual(["BIG"]);
      expect(logoChild("BIG")!.label.rich.logo.width).toBe(TILE_LOGO_MAX_PX);
      expect(logoChild("BIG")!.label.rich.logo.backgroundColor.image).toContain("/api/logos/big-co.svg");
    } finally {
      restoreIdle();
    }
  });

  test("a drastic row-set change in grouped mode releases the legend slot once, without re-reading lazy props during cleanup", async () => {
    // Props are a lazy proxy: a JSX spread can be backed by a mergeProps memo
    // over a function source (the grouped canvas's `groupedCanvasProps` is).
    // Reading a prop inside a cleanup re-evaluates that source while the owner
    // is being cleaned, which re-enters the owner's own update and double
    // disposes it (the browser crash this guards: "Cannot read properties of
    // null (reading '0')" in solid's cleanNode). Count reads through a getter
    // so the contract is checkable in happy-dom, which does not reproduce the
    // reentrant throw itself.
    let propReads = 0;
    const onLegend = vi.fn();
    const lazyProps = () => ({
      get onLegend() {
        propReads++;
        return onLegend;
      },
    });
    const [rows, setRows] = createSignal<MarketRow[]>([row("A", 100, 55), row("B", 200, 65)]);
    const view = render(() => (
      <UIProvider>
        <MarketMapView rows={rows()} {...lazyProps()} />
      </UIProvider>
    ));
    fireEvent.click(groupCheckbox());
    await vi.waitFor(() =>
      expect(screen.getByTestId("market-map-grouped-canvas")).toBeInTheDocument(),
    );

    const big = Array.from({ length: 400 }, (_, i) => row(`S${i}`, 100 + i, 30 + (i % 50)));
    // Queue the row change and unmount in one batch: the grouped props memo is
    // still stale when the canvas owner is disposed, which is exactly the
    // browser's state when a universe switch lands mid-cleanup.
    const readsBeforeUnmount = propReads;
    batch(() => {
      setRows(big);
      view.unmount();
    });
    expect(propReads).toBe(readsBeforeUnmount);
  });
});
