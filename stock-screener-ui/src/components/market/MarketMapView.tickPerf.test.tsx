// @vitest-environment happy-dom
/**
 * Probe for the 500-tile market treemap: how many layout builds, ECharts
 * merges and tile allocations a poll tick, a tick batch and a resize cost.
 * Counts are the evidence; wall time on this box is contended.
 *
 * Baselines on the pre-fix tree (same probe, same 500 rows):
 *   price-only tick ................ build 1->2, setOption 1->2, 500/500 tiles re-created (measured)
 *   batch of 3 ticks (2 price-only) . build +3, setOption +3 (the old path rebuilt on every tick)
 *   resize that moves labels ....... setOption +1, 500/500 tiles re-created (measured)
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { UIProvider } from "@/ui";
import type { MarketRow } from "@/types/marketScreener";
import { MarketMapView, MARKET_CANVAS_SIZE_DEBOUNCE_MS } from "./MarketMapView";

const counts = vi.hoisted(() => ({
  buildOption: 0,
  setOption: 0,
  resize: 0,
  roEntries: [] as Array<{ callback: (entries: any[]) => void; target: Element }>,
  option: null as any,
}));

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
      dispatchAction: () => {},
      getModel: () => ({
        getSeriesByIndex: () => ({
          getViewRoot: () => null,
          getData: () => ({ tree: { root: null } }),
        }),
      }),
    }),
  }),
}));

const row = (symbol: string, price: number, change: number): MarketRow =>
  ({
    symbol,
    name: symbol,
    sector: "Energy",
    exchange: "NSE",
    close: price,
    change,
    relativeVolume: 1,
    marketCapCr: 100_000,
    capTier: "large",
    rsi: 55,
    adx: 20,
    fno: false,
    etf: false,
  }) as unknown as MarketRow;

const rowsOf = (n: number) =>
  Array.from({ length: n }, (_, i) => row(`S${String(i).padStart(4, "0")}`, 100 + i, (i % 7) + 1));

const tiles = (): any[] => counts.option?.series?.[0]?.data ?? [];
const tileSet = () => new Set<unknown>(tiles());
const churnSince = (previous: Set<unknown>) => tiles().filter((tile) => !previous.has(tile)).length;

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

// One frame is one flush of the queued animation callbacks: deterministic
// evidence for the per-frame chart.resize() without depending on timer cadence.
let frames: FrameRequestCallback[] = [];
const flushFrame = () => {
  const queued = frames;
  frames = [];
  for (const callback of queued) callback(0);
};
const stubFrames = (): (() => void) => {
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  frames = [];
  return () => {
    vi.stubGlobal("requestAnimationFrame", origRaf);
    vi.stubGlobal("cancelAnimationFrame", origCancel);
  };
};

let restoreIdle: (() => void) | undefined;

beforeEach(() => {
  counts.buildOption = 0;
  counts.setOption = 0;
  counts.resize = 0;
  counts.option = null;
  const win = window as unknown as Record<string, unknown>;
  const origIdle = win.requestIdleCallback;
  const origCancel = win.cancelIdleCallback;
  // Run the logo flip synchronously: it is an unrelated rebuild source.
  win.requestIdleCallback = (cb: () => void) => {
    cb();
    return 1;
  };
  win.cancelIdleCallback = () => {};
  restoreIdle = () => {
    if (origIdle === undefined) delete win.requestIdleCallback;
    else win.requestIdleCallback = origIdle;
    if (origCancel === undefined) delete win.cancelIdleCallback;
    else win.cancelIdleCallback = origCancel;
  };
});

afterEach(() => {
  cleanup();
  restoreIdle?.();
  restoreIdle = undefined;
  vi.unstubAllGlobals();
});

async function render500() {
  const [rows, setRows] = createSignal(rowsOf(500));
  render(() => (
    <UIProvider>
      <MarketMapView rows={rows()} />
    </UIProvider>
  ));
  await vi.waitFor(() => expect(counts.option).toBeTruthy());
  expect(tiles()).toHaveLength(500);
  return { rows, setRows };
}

describe("500-tile treemap probe", () => {
  test("a price-only tick keeps the layout, the chart and every tile", async () => {
    const restoreSize = stubCanvasSize(1200, 700);
    try {
      const { rows, setRows } = await render500();
      const baselineTiles = tileSet();
      const buildBefore = counts.buildOption;
      const mergesBefore = counts.setOption;

      setRows(rows().map((r, i) => (i === 0 ? { ...r, close: 999 } : { ...r })));
      await Promise.resolve();

      expect(counts.buildOption).toBe(buildBefore);
      expect(counts.setOption).toBe(mergesBefore);
      expect(churnSince(baselineTiles)).toBe(0);

      // The cached option still quotes the new price at hover time.
      const tile = tiles().find((t) => t.name === "S0000")!;
      const tooltip = counts.option.tooltip.formatter({ data: tile }) as string;
      expect(tooltip).toContain("999");
    } finally {
      restoreSize();
    }
  }, 30000);

  test("a tick batch rebuilds only the ticks that changed non-price content", async () => {
    const restoreSize = stubCanvasSize(1200, 700);
    try {
      const { rows, setRows } = await render500();
      const buildBefore = counts.buildOption;
      const mergesBefore = counts.setOption;

      // Two live-quote ticks (price only) then one real move.
      setRows(rows().map((r, i) => (i === 0 ? { ...r, close: 101 } : { ...r })));
      setRows(rows().map((r, i) => (i === 0 ? { ...r, close: 102 } : { ...r })));
      setRows(rows().map((r, i) => (i === 0 ? { ...r, change: 42 } : { ...r })));
      await Promise.resolve();

      // Before the fix every tick rebuilt: +3 builds and +3 merges.
      expect(counts.buildOption).toBe(buildBefore + 1);
      expect(counts.setOption).toBe(mergesBefore + 1);
    } finally {
      restoreSize();
    }
  }, 30000);

  test("resize follows the box per frame but rebuilds the option once", async () => {
    const restoreSize = stubCanvasSize(1200, 700);
    const restoreFrames = stubFrames();
    const restoreRO = stubResizeObserver();
    try {
      await render500();
      const entry = counts.roEntries.find(
        (e) => e.target.getAttribute("data-testid") === "market-map-canvas",
      )!;

      // A drag: one observer report per frame, each followed immediately.
      for (const width of [1190, 1180, 1170]) {
        entry.callback([{ contentRect: { width, height: 700 } }]);
        flushFrame();
      }
      expect(counts.resize).toBe(3);

      // No label crossed a threshold: the settle does not repaint the option.
      const mergesBefore = counts.setOption;
      await new Promise((r) => setTimeout(r, MARKET_CANVAS_SIZE_DEBOUNCE_MS + 20));
      expect(counts.setOption).toBe(mergesBefore);

      // A resize that does move labels repaints once, with every tile
      // re-created: the label decision changed on all 500.
      const tilesBefore = tileSet();
      entry.callback([{ contentRect: { width: 1, height: 1 } }]);
      flushFrame();
      await new Promise((r) => setTimeout(r, MARKET_CANVAS_SIZE_DEBOUNCE_MS + 20));
      expect(counts.setOption).toBe(mergesBefore + 1);
      expect(tiles()).toHaveLength(500);
      expect(churnSince(tilesBefore)).toBe(500);
    } finally {
      restoreRO();
      restoreFrames();
      restoreSize();
    }
  }, 30000);
});
