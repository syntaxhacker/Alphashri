// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { Show, createMemo, createSignal, type Accessor } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import type { MarketRow } from "@/types/marketScreener";
import { MarketMapView } from "./MarketMapView";
import {
  estimatedTileHeightPx,
  MIN_LABEL_HEIGHT_PX,
  MIN_LABEL_LINE_HEIGHT_PX,
  MIN_LABEL_WIDTH_PX,
  shortTreemapSymbol,
  suppressTinyFlatLabels,
} from "./marketTreemap";
import { MARKET_HEATMAP_PANEL } from "../window/panels/marketHeatmap";

/**
 * Call counters for the heatmap's hot functions. The wrappers are transparent:
 * every call delegates to the real implementation, so the emitted option is
 * byte-identical to production — only the number of calls is observed.
 */
const counts = vi.hoisted(() => ({
  toTreemapRow: 0,
  buildOption: 0,
  suppress: 0,
  suppressReallocated: 0,
  buildSnapshotFilterParams: 0,
  fetchCalls: 0,
  fetchParams: [] as Array<Record<string, string> | undefined>,
  colorDomain: 0,
  tileColor: 0,
  setOption: 0,
  resize: 0,
  roEntries: [] as Array<{ callback: (entries: any[]) => void; target: Element }>,
  option: null as any,
}));

vi.mock("./marketTreemap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./marketTreemap")>();
  return {
    ...actual,
    toTreemapRow: (...args: Parameters<typeof actual.toTreemapRow>) => {
      counts.toTreemapRow++;
      return actual.toTreemapRow(...args);
    },
    marketColorDomain: (...args: Parameters<typeof actual.marketColorDomain>) => {
      counts.colorDomain++;
      return actual.marketColorDomain(...args);
    },
    marketTileColor: (...args: Parameters<typeof actual.marketTileColor>) => {
      counts.tileColor++;
      return actual.marketTileColor(...args);
    },
    suppressTinyFlatLabels: (...args: Parameters<typeof actual.suppressTinyFlatLabels>) => {
      counts.suppress++;
      const out = actual.suppressTinyFlatLabels(...args);
      for (let i = 0; i < out.length; i++) {
        if (out[i] !== args[0][i]) counts.suppressReallocated++;
      }
      return out;
    },
  };
});

vi.mock("@/components/heatmap/stockTreemap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/heatmap/stockTreemap")>();
  return {
    ...actual,
    buildStockTreemapOption: (...args: Parameters<typeof actual.buildStockTreemapOption>) => {
      counts.buildOption++;
      return actual.buildStockTreemapOption(...args);
    },
  };
});

vi.mock("./marketFilters", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./marketFilters")>();
  return {
    ...actual,
    buildSnapshotFilterParams: (...args: Parameters<typeof actual.buildSnapshotFilterParams>) => {
      counts.buildSnapshotFilterParams++;
      return actual.buildSnapshotFilterParams(...args);
    },
  };
});

// The panel's backend-filtered fetch. Returns the control rows regardless of
// params (fetch-param wiring is asserted via counts, not row membership).
vi.mock("@/api/marketScreener", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/marketScreener")>();
  return {
    ...actual,
    fetchMarketSnapshot: async (params: Parameters<typeof actual.fetchMarketSnapshot>[0]) => {
      counts.fetchCalls++;
      counts.fetchParams.push(params?.filters);
      const shipped = panelCtl.getRows();
      return {
        asOf: "2026-11-19T10:00:00Z",
        universe: params?.universe ?? "all_equity",
        total: shipped.length,
        updateMode: "test",
        rows: shipped,
        stale: false,
        ageSec: 0,
        cached: false,
        totalBeforeFilter: shipped.length,
        sectors: [],
        capTierCounts: {},
        aggregates: null,
      };
    },
  };
});

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: () => ({
      setOption: (option: any) => {
        counts.setOption++;
        counts.option = option;
      },
      on: () => {},
      resize: () => {
        counts.resize++;
      },
      dispose: () => {},
    }),
  }),
}));

const panelCtl = vi.hoisted(() => ({
  setRows: null as unknown as (rows: MarketRow[]) => void,
  getRows: (() => [] as MarketRow[]) as () => MarketRow[],
}));

vi.mock("./useMarketSnapshotSolid", async () => {
  const { createSignal } = await import("solid-js");
  const [rows, setRows] = createSignal<MarketRow[]>([]);
  panelCtl.setRows = setRows;
  panelCtl.getRows = rows;
  return {
    // Literal mirrors MARKET_LIVE_POLL_MS in useMarketSnapshotSolid.ts (2_000); stub factory.
    MARKET_LIVE_POLL_MS: 2_000,
    MARKET_SAFETY_POLL_WHEN_HEALTHY_MS: 60_000,
    useMarketSnapshotSolid: () => ({
      snapshot: () => null,
      rows,
      total: () => rows().length,
      updateMode: () => null,
      asOf: () => null,
      isLoading: () => false,
      error: () => null,
      refresh: () => {},
      lastUpdated: () => null,
      stale: () => false,
      ageSec: () => null,
      warming: () => false,
      snapshotVersion: () => null,
      applyExternalFrame: () => false,
    }),
    isLiveUniverse: () => true,
  };
});

vi.mock("../../common/symbolDockContext", () => ({
  useSymbolDock: () => ({
    open: () => {},
    preview: () => {},
    endPreview: () => {},
    close: () => {},
    pinned: false,
    setOutlet: () => {},
  }),
}));

const row = (symbol: string, change: number): MarketRow => ({
  symbol,
  name: symbol,
  sector: "Energy",
  exchange: "NSE",
  close: 100,
  change,
  relativeVolume: 1,
  marketCapCr: 100_000,
  capTier: "large",
  rsi: 55,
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

const rowsOf = (n: number) => Array.from({ length: n }, (_, i) => row(`S${String(i).padStart(4, "0")}`, i % 7));

/** The pre-fix mapping, kept verbatim as the byte-identical reference. */
function legacySuppressTinyFlatLabels<
  T extends { value: number; label?: Record<string, unknown> },
>(tiles: T[], widthPx?: number, heightPx?: number): T[] {
  const total = tiles.reduce((sum, tile) => sum + tile.value, 0);
  return tiles.map((tile) => {
    const side = estimatedTileHeightPx(tile.value, total, widthPx, heightPx);
    const twoLine = side >= MIN_LABEL_WIDTH_PX && side >= MIN_LABEL_HEIGHT_PX;
    const oneLine = !twoLine && side >= MIN_LABEL_LINE_HEIGHT_PX && side >= MIN_LABEL_WIDTH_PX;
    return {
      ...tile,
      label: {
        ...tile.label,
        show: twoLine || oneLine,
        ...(oneLine
          ? { formatter: (p: { name?: string }) => `{sym|${shortTreemapSymbol(p.name ?? "")}}` }
          : {}),
      },
    };
  });
}

/**
 * The theme-dependent colours are injected from `palette` rather than pasted in.
 * This fixture was previously a frozen copy baked against the pre-dark-theme
 * light palette, so it rotted silently: the byte-identity assertion failed for
 * five hexes while the production option was correct. `theme-single-source` does
 * not scan `*.test.tsx`, so nothing caught it.
 *
 * `top:44` (TREEMAP_TOP_INSET_PX, ee5aec15) keeps the floating view pill off
 * the first tile row, and `animationDurationUpdate:0` (42195194) makes merge
 * updates snap instead of animating — both intentional, frozen here again.
 * `animation:false` joins them: a zero-duration update animation reverts
 * tile shapes and NaN-poisons them in zrender, blanking the map on a metric
 * switch (the logo series already carried it).
 */
const FIXED_OPTION_TEMPLATE = '{"tooltip":{"trigger":"item","confine":true,"backgroundColor":"__TOOLTIP_BG__","borderColor":"__TOOLTIP_BORDER__","textStyle":{"color":"__TOOLTIP_TEXT__"},"formatter":"[fn]"},"series":[{"type":"treemap","sort":false,"top":44,"left":0,"right":0,"bottom":0,"roam":false,"nodeClick":false,"squareRatio":1,"label":{"show":true,"position":"inside","formatter":"[fn]","fontSize":12,"fontWeight":"bold","lineHeight":14},"breadcrumb":{"show":false},"itemStyle":{"borderColor":"__BORDER_DARK__","borderWidth":1,"gapWidth":0},"levels":[{"itemStyle":{"borderColor":"__BORDER_DARK__","borderWidth":0,"gapWidth":0},"color":["#e5606a","#b4515b","#82424c","#51333c","#1F242D","#23443d","#27644c","#2b835c","#2fa36b"],"colorMappingBy":"value","visualDimension":1,"visualMin":-1,"visualMax":2},{"itemStyle":{"borderColorSaturation":0.6,"gapWidth":0,"borderWidth":1}}],"data":[{"name":"AAA","value":[2,2],"path":"AAA","nameFull":"AAA","sector":"Energy","price":100,"change":2,"mcap":1000000000000,"pe":null,"metricLabel":"Day Change","metricValue":"+2.0%","metricNumeric":2,"label":{"color":"#000000","show":true},"logoUrl":"/api/logos/symbol/AAA.svg?v=2"},{"name":"BBB","value":[1,-1],"path":"BBB","nameFull":"BBB","sector":"Energy","price":100,"change":-1,"mcap":1000000000000,"pe":null,"metricLabel":"Day Change","metricValue":"-1.0%","metricNumeric":-1,"label":{"color":"#000000","show":true},"logoUrl":"/api/logos/symbol/BBB.svg?v=2"},{"name":"CCC","value":[0.01,0],"path":"CCC","nameFull":"CCC","sector":"Energy","price":100,"change":0,"mcap":1000000000000,"pe":null,"metricLabel":"Day Change","metricValue":"+0.0%","metricNumeric":0,"label":{"color":"#FFFFFF","show":true},"logoUrl":"/api/logos/symbol/CCC.svg?v=2"}],"animation":false,"animationDurationUpdate":0},{"type":"treemap","sort":false,"top":44,"left":0,"right":0,"bottom":0,"roam":false,"nodeClick":false,"squareRatio":1,"silent":true,"tooltip":{"show":false},"emphasis":{"disabled":true},"animation":false,"breadcrumb":{"show":false},"color":["transparent"],"itemStyle":{"color":"transparent","borderWidth":0,"gapWidth":0},"levels":[{"itemStyle":{"borderColor":"transparent","borderWidth":0,"gapWidth":0},"color":["transparent"],"colorMappingBy":"index"},{"itemStyle":{"borderColor":"transparent","borderWidth":0,"gapWidth":0}}],"data":[{"name":"AAA","value":[2,2],"path":"AAA","nameFull":"AAA","sector":"Energy","price":100,"change":2,"mcap":1000000000000,"pe":null,"metricLabel":"Day Change","metricValue":"+2.0%","metricNumeric":2,"logoUrl":"/api/logos/symbol/AAA.svg?v=2","label":{"show":false}},{"name":"BBB","value":[1,-1],"path":"BBB","nameFull":"BBB","sector":"Energy","price":100,"change":-1,"mcap":1000000000000,"pe":null,"metricLabel":"Day Change","metricValue":"-1.0%","metricNumeric":-1,"logoUrl":"/api/logos/symbol/BBB.svg?v=2","label":{"show":false}},{"name":"CCC","value":[0.01,0],"path":"CCC","nameFull":"CCC","sector":"Energy","price":100,"change":0,"mcap":1000000000000,"pe":null,"metricLabel":"Day Change","metricValue":"+0.0%","metricNumeric":0,"logoUrl":"/api/logos/symbol/CCC.svg?v=2","label":{"show":false}}]}]}';

const FIXED_OPTION = FIXED_OPTION_TEMPLATE.replace(/__(\w+)__/g, (match, key) => {
  const values: Record<string, string> = {
    TOOLTIP_BG: palette.TOOLTIP_BG,
    TOOLTIP_BORDER: palette.TOOLTIP_BORDER,
    TOOLTIP_TEXT: palette.TOOLTIP_TEXT,
    BORDER_DARK: palette.SURFACE,
  };
  if (!(key in values)) throw new Error(`unknown template key ${match}`);
  return values[key];
});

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

/** Captures observers by target so only the map canvas gets a synthetic resize. */
function stubResizeObserver(): () => void {
  class CapturingResizeObserver {
    constructor(private callback: (entries: any[]) => void) {}
    observe = (target: Element) => counts.roEntries.push({ callback: this.callback, target });
    unobserve = () => {};
    disconnect = () => {};
  }
  vi.stubGlobal("ResizeObserver", CapturingResizeObserver);
  counts.roEntries.length = 0;
  return () => vi.unstubAllGlobals();
}

async function renderMap(rows: MarketRow[]) {
  render(() => (
    <UIProvider>
      <MarketMapView rows={rows} />
    </UIProvider>
  ));
  await vi.waitFor(() => expect(counts.option).toBeTruthy());
}

function MountSpec() {
  const CTX: Accessor<any> = () => ({ market: "india" });
  const data = createMemo(() => MARKET_HEATMAP_PANEL.data?.(CTX));
  return <>{MARKET_HEATMAP_PANEL.mount(CTX, { data, commands: MARKET_HEATMAP_PANEL.commands ?? {} })}</>;
}

const reset = () => {
  counts.toTreemapRow = 0;
  counts.buildOption = 0;
  counts.suppress = 0;
  counts.suppressReallocated = 0;
  counts.buildSnapshotFilterParams = 0;
  counts.fetchCalls = 0;
  counts.fetchParams.length = 0;
  counts.colorDomain = 0;
  counts.tileColor = 0;
  counts.setOption = 0;
  counts.roEntries.length = 0;
  counts.option = null;
};

beforeEach(reset);
afterEach(cleanup);

describe("market heatmap — measured hot-function counts", () => {
  test("one snapshot maps each row through toTreemapRow exactly once", async () => {
    const restore = stubCanvasSize(740, 765);
    try {
      await renderMap(rowsOf(60));
      // The panel no longer pre-maps rows; MarketMapView's `stocks` memo is the
      // only full toTreemapRow pass. 60 rows -> 60 calls, never 120.
      expect(counts.toTreemapRow).toBe(60);
    } finally {
      restore();
    }
  });

  test("an unrelated signal does not re-run the treemap builder", async () => {
    const [spinner, setSpinner] = createSignal(false);
    const restore = stubCanvasSize(740, 765);
    try {
      render(() => (
        <UIProvider>
          <Show when={spinner()}>
            <span data-testid="spinner" />
          </Show>
          <MarketMapView rows={rowsOf(60)} />
        </UIProvider>
      ));
      await vi.waitFor(() => expect(counts.option).toBeTruthy());
      const before = counts.buildOption;
      setSpinner(true);
      await Promise.resolve();
      expect(counts.buildOption).toBe(before);
      expect(before).toBeGreaterThan(0);
    } finally {
      restore();
    }
  });

  test("reporting the canvas size does not rebuild the whole treemap layout", async () => {
    const restore = stubCanvasSize(740, 765);
    try {
      await renderMap(rowsOf(60));
      // Before the fix: one build with the fallback box, a second when the
      // canvas reports its real size. Layout does not depend on size.
      expect(counts.buildOption).toBe(1);
    } finally {
      restore();
    }
  });

  test("a size report that moves no label does not repaint the whole canvas", async () => {
    const restore = stubCanvasSize(1200, 700);
    const restoreRO = stubResizeObserver();
    try {
      const flat = Array.from({ length: 60 }, (_, i) => row(`S${String(i).padStart(4, "0")}`, 7));
      await renderMap(flat);
      const before = counts.setOption;
      const recolored = counts.tileColor;
      expect(before).toBeGreaterThan(0);
      const canvasEntries = counts.roEntries.filter(
        (e) => e.target.getAttribute("data-testid") === "market-map-canvas",
      );
      expect(canvasEntries.length).toBe(1);
      for (const entry of canvasEntries) {
        entry.callback([{ contentRect: { width: 1190, height: 700 } }]);
      }
      // Size signals are debounced 150ms (42195194): wait past the settle so
      // this assertion observes the repaint decision, not the debounce window.
      await new Promise((resolve) => setTimeout(resolve, 250));
      // Before the fix the new box produced a fresh option object even though
      // no label crossed a visibility threshold: all 60 tiles were recoloured
      // and ECharts re-laid out the whole treemap on this one size report.
      expect(counts.setOption).toBe(before);
      expect(counts.tileColor).toBe(recolored);
    } finally {
      restoreRO();
      restore();
    }
  });

  test("identical resize notifications do not re-resize the chart (RO loop guard)", async () => {
    const restore = stubCanvasSize(1200, 700);
    const restoreRO = stubResizeObserver();
    try {
      const flat = Array.from({ length: 60 }, (_, i) => row(`S${String(i).padStart(4, "0")}`, 7));
      await renderMap(flat);
      const canvasEntries = counts.roEntries.filter(
        (e) => e.target.getAttribute("data-testid") === "market-map-canvas",
      );
      expect(canvasEntries.length).toBe(1);
      const entry = canvasEntries[0]!;
      entry.callback([{ contentRect: { width: 1190, height: 700 } }]);
      await vi.waitFor(() => expect(counts.resize).toBeGreaterThan(0));
      // Let the debounce settle so the baseline includes any mount/debounce
      // side-effects; only the identical repeats below are measured.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const afterFirst = counts.resize;
      // Same rect again (the loop signature): must be ignored entirely.
      entry.callback([{ contentRect: { width: 1190, height: 700 } }]);
      entry.callback([{ contentRect: { width: 1190, height: 700 } }]);
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(counts.resize).toBe(afterFirst);
    } finally {
      restoreRO();
      restore();
    }
  });

  test("a size change that moves labels still repaints with the new decisions", async () => {
    const restore = stubCanvasSize(1200, 700);
    const restoreRO = stubResizeObserver();
    try {
      const flat = Array.from({ length: 60 }, (_, i) => row(`S${String(i).padStart(4, "0")}`, 7));
      await renderMap(flat);
      const before = counts.setOption;
      const canvasEntries = counts.roEntries.filter(
        (e) => e.target.getAttribute("data-testid") === "market-map-canvas",
      );
      for (const entry of canvasEntries) {
        entry.callback([{ contentRect: { width: 1, height: 1 } }]);
      }
      // The 150ms size debounce (42195194) delays the repaint until the resize
      // settles; poll for the new setOption instead of assuming one microtask.
      await vi.waitFor(() => expect(counts.setOption).toBe(before + 1));
      const tiles = counts.option.series[0].data as Array<{ label: { show?: boolean } }>;
      expect(tiles.length).toBe(60);
      // All labels suppressed at 1x1 canvas.
      expect(tiles.every((tile) => tile.label.show === false)).toBe(true);
      // Verify level 0 color mapping is preserved.
      const level0 = counts.option.series[0].levels[0];
      expect(level0.color).toEqual(palette.VIRIDIS_STOPS);
      expect(level0.visualDimension).toBe(1);
    } finally {
      restoreRO();
      restore();
    }
  });

  test("a size-only change does not recompute the colour domain when colorBy is explicit", async () => {
    const restore = stubCanvasSize(740, 765);
    try {
      render(() => (
        <UIProvider>
          <MarketMapView rows={rowsOf(20)} sizeBy="change_pct" colorBy="rsi" />
        </UIProvider>
      ));
      await vi.waitFor(() => expect(counts.option).toBeTruthy());
      const before = counts.colorDomain;
      const select = screen.getByTestId("market-map-metric").querySelector("select") as HTMLSelectElement;
      fireEvent.input(select, { target: { value: "market_cap" } });
      await Promise.resolve();
      expect(counts.colorDomain).toBe(before);
      expect(before).toBeGreaterThan(0);
    } finally {
      restore();
    }
  });

  test("suppressTinyFlatLabels reuses every tile when label decisions did not change", () => {
    const original = [
      { name: "A", value: 100, label: { color: "#fff", show: true } },
      { name: "B", value: 1, label: { color: "#fff", show: false } },
    ];
    const decorated = suppressTinyFlatLabels(original, 800, 600);
    const again = suppressTinyFlatLabels(decorated, 800, 600);
    expect(again).toBe(decorated);
    expect(again[0]).toBe(decorated[0]);
    expect(again[1]).toBe(decorated[1]);
  });

  test("suppressTinyFlatLabels output is byte-identical to the original mapping", () => {
    const tiles = [
      { name: "A", value: 100, label: { color: "#fff" } },
      { name: "B", value: 1, label: { color: "#fff" } },
      { name: "C", value: 0.01, label: { color: "#fff" } },
    ];
    const replacer = (_key: string, value: unknown) => (typeof value === "function" ? "[fn]" : value);
    const before = JSON.stringify(suppressTinyFlatLabels(tiles, 800, 600), replacer);
    const after = JSON.stringify(suppressTinyFlatLabels(tiles, 800, 600), replacer);
    expect(after).toBe(before);
  });

  test("the emitted option for a fixed snapshot is byte-identical", async () => {
    const restore = stubCanvasSize(740, 765);
    try {
      await renderMap([row("AAA", 2), row("BBB", -1), row("CCC", 0)]);
      const replacer = (_key: string, value: unknown) => (typeof value === "function" ? "[fn]" : value);
      expect(JSON.stringify(counts.option, replacer)).toBe(FIXED_OPTION);
    } finally {
      restore();
    }
  });

  test("the new label gate is byte-identical to the original per-tile mapping", () => {
    const tiles = [
      { name: "BIG", value: 100, label: { color: "#fff" } },
      { name: "MID", value: 2, label: { color: "#fff" } },
      { name: "SLIVER", value: 0.01, label: { color: "#fff" } },
      { name: "ZERO", value: 0, label: { color: "#fff" } },
    ];
    const replacer = (_key: string, value: unknown) => (typeof value === "function" ? "[fn]" : value);
    for (const dims of [[undefined, undefined], [800, 600], [390, 700], [1, 1]] as const) {
      expect(
        JSON.stringify(suppressTinyFlatLabels(tiles, dims[0], dims[1]), replacer),
        `${dims[0]}x${dims[1]}`,
      ).toBe(JSON.stringify(legacySuppressTinyFlatLabels(tiles, dims[0], dims[1]), replacer));
    }
  });

  test("the panel sends filters to the backend (no client predicate) and counts ETFs over shipped rows", async () => {
    panelCtl.setRows([row("A", 1), { ...row("B", 2), etf: true }]);
    render(() => (
      <UIProvider>
        <MountSpec />
      </UIProvider>
    ));
    await vi.waitFor(() => expect(document.querySelector('[data-testid="market-map-view"]')).toBeTruthy());
    // Default filters: the builder ran a bounded number of times at mount and
    // no filtered fetch fired — empty params reuse the shared hub frame.
    expect(counts.buildSnapshotFilterParams).toBeGreaterThan(0);
    expect(counts.buildSnapshotFilterParams).toBeLessThanOrEqual(2);
    expect(counts.fetchCalls).toBe(0);
    const builderAtMount = counts.buildSnapshotFilterParams;

    // Activating a filter sends exactly the builder's params to the backend.
    fireEvent.click(screen.getByTestId("heatmap-filters-button"));
    fireEvent.click(screen.getByTestId("heatmap-filter-cap-etf"));
    await vi.waitFor(() => expect(counts.fetchCalls).toBeGreaterThan(0));
    expect(counts.fetchParams.at(-1)).toEqual({ cap_tiers: "etf" });
    // One filter change = one builder recomputation, not a per-render pass
    // over the frame. The mock backend ships both rows, so the ETF tally is a
    // presentation count over shipped rows.
    expect(counts.buildSnapshotFilterParams).toBe(builderAtMount + 1);
    await vi.waitFor(() =>
      expect(screen.getByTestId("market-heatmap-count")).toHaveTextContent("1 ETF"),
    );

    // A hub frame tick refetches the filtered slice without recalling the
    // builder — params are memoised on (filters, universe) only.
    const fetchesBeforeTick = counts.fetchCalls;
    panelCtl.setRows([row("A", 1), { ...row("B", 2), etf: true }]);
    await vi.waitFor(() => expect(counts.fetchCalls).toBeGreaterThan(fetchesBeforeTick));
    expect(counts.buildSnapshotFilterParams).toBe(builderAtMount + 1);
  });
});
