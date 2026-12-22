// @vitest-environment happy-dom
/**
 * Size-report debouncing for the two treemap canvases.
 *
 * A window drag fires the ResizeObserver on every frame. Each report can key
 * the treemap option caches (label/logo gates) and, on the grouped canvas,
 * re-run the whole sector builder. These tests pin that a burst settles into
 * exactly one rebuild with the final box, that identical repeats are ignored,
 * and that a pending settle is cleared on unmount.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { MarketRow } from "@/types/marketScreener";
import { MarketMapView, MARKET_CANVAS_SIZE_DEBOUNCE_MS } from "./MarketMapView";

const counts = vi.hoisted(() => ({ sectorBuilds: 0, setOption: 0 }));

vi.mock("./marketTreemap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./marketTreemap")>();
  return {
    ...actual,
    buildSectorTreemapOption: (...args: Parameters<typeof actual.buildSectorTreemapOption>) => {
      counts.sectorBuilds += 1;
      return actual.buildSectorTreemapOption(...args);
    },
  };
});

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: () => ({
      setOption: () => {
        counts.setOption += 1;
      },
      on: () => {},
      resize: () => {},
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

const row = (symbol: string): MarketRow =>
  ({
    symbol,
    name: symbol,
    sector: "Energy",
    exchange: "NSE",
    close: 100,
    change: 1,
    relativeVolume: 1,
    marketCapCr: 100_000,
    capTier: "small",
    rsi: 55,
    adx: 20,
    fno: false,
    etf: false,
  }) as unknown as MarketRow;

interface RoEntry {
  callback: (entries: unknown[]) => void;
  target: Element;
}

let roEntries: RoEntry[] = [];
let idleCallbacks: Array<() => void> = [];
let restoreCanvas: (() => void) | undefined;

class CapturingResizeObserver {
  constructor(private callback: (entries: unknown[]) => void) {}
  observe = (target: Element) => {
    roEntries.push({ callback: this.callback, target });
  };
  unobserve = () => {};
  disconnect = () => {};
}

const win = window as unknown as Record<string, any>;
let origIdle: unknown;
let origCancelIdle: unknown;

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

/** Flush microtasks (ECharts load promise, Solid effects), never timers. */
async function settle() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

const roFor = (testId: string) => {
  const entries = roEntries.filter((entry) => entry.target.getAttribute("data-testid") === testId);
  expect(entries.length).toBeGreaterThan(0);
  return entries[entries.length - 1]!;
};

const fireResize = (entry: RoEntry, width: number, height: number) => {
  entry.callback([{ contentRect: { width, height } }]);
};

async function renderMarket() {
  const view = render(() => (
    <UIProvider>
      <MarketMapView rows={[row("AAA"), row("BBB"), row("CCC")]} />
    </UIProvider>
  ));
  await settle();
  return view;
}

async function renderGrouped() {
  const view = await renderMarket();
  fireEvent.click(screen.getByTestId("market-map-group"));
  await settle();
  return view;
}

beforeEach(() => {
  vi.useFakeTimers();
  counts.sectorBuilds = 0;
  counts.setOption = 0;
  roEntries = [];
  idleCallbacks = [];
  vi.stubGlobal("ResizeObserver", CapturingResizeObserver);
  origIdle = win.requestIdleCallback;
  origCancelIdle = win.cancelIdleCallback;
  // Capture the idle flip instead of running it: it is an unrelated rebuild
  // source and would blur the counts asserted below.
  win.requestIdleCallback = (callback: () => void) => {
    idleCallbacks.push(callback);
    return idleCallbacks.length;
  };
  win.cancelIdleCallback = () => {};
  restoreCanvas = stubCanvasSize(1200, 700);
});

afterEach(() => {
  cleanup();
  restoreCanvas?.();
  restoreCanvas = undefined;
  vi.unstubAllGlobals();
  if (origIdle === undefined) delete win.requestIdleCallback;
  else win.requestIdleCallback = origIdle;
  if (origCancelIdle === undefined) delete win.cancelIdleCallback;
  else win.cancelIdleCallback = origCancelIdle;
  vi.useRealTimers();
});

describe("MarketMapView size-report debounce", () => {
  test("a grouped resize burst rebuilds once, with the settled box", async () => {
    await renderGrouped();
    const entry = roFor("market-map-grouped-canvas");
    const before = counts.sectorBuilds;

    fireResize(entry, 900, 600);
    await vi.advanceTimersByTimeAsync(40);
    fireResize(entry, 901, 601);
    await vi.advanceTimersByTimeAsync(40);
    fireResize(entry, 902, 602);
    // Still inside the settle window: no size-driven rebuild at all.
    await vi.advanceTimersByTimeAsync(MARKET_CANVAS_SIZE_DEBOUNCE_MS - 20);
    expect(counts.sectorBuilds).toBe(before);

    await vi.advanceTimersByTimeAsync(20);
    // One rebuild for the final box: the width and height writes are batched,
    // so the builder key is evaluated once, not once per dimension.
    expect(counts.sectorBuilds).toBe(before + 1);
  });

  test("identical size notifications do not re-arm the settle (RO loop guard)", async () => {
    await renderGrouped();
    const entry = roFor("market-map-grouped-canvas");
    fireResize(entry, 880, 640);
    await vi.advanceTimersByTimeAsync(MARKET_CANVAS_SIZE_DEBOUNCE_MS);
    const settled = counts.sectorBuilds;

    fireResize(entry, 880, 640);
    fireResize(entry, 880, 640);
    await vi.advanceTimersByTimeAsync(MARKET_CANVAS_SIZE_DEBOUNCE_MS * 2);
    expect(counts.sectorBuilds).toBe(settled);
  });

  test("grouped canvas: unmount clears a pending size settle", async () => {
    const view = await renderGrouped();
    const entry = roFor("market-map-grouped-canvas");
    const before = counts.sectorBuilds;

    fireResize(entry, 700, 500);
    await vi.advanceTimersByTimeAsync(50);
    view.unmount();
    await vi.advanceTimersByTimeAsync(MARKET_CANVAS_SIZE_DEBOUNCE_MS * 3);
    expect(counts.sectorBuilds).toBe(before);
  });

  test("flat canvas: a settled size change repaints exactly once", async () => {
    await renderMarket();
    const entry = roFor("market-map-canvas");
    const before = counts.setOption;

    // 1x1 suppresses every label, so the option must change at the settle.
    fireResize(entry, 1, 1);
    await vi.advanceTimersByTimeAsync(MARKET_CANVAS_SIZE_DEBOUNCE_MS);
    // One setOption, not two: width and height land in one batch.
    expect(counts.setOption).toBe(before + 1);
  });

  test("flat canvas: unmount clears a pending size settle", async () => {
    const view = await renderMarket();
    const entry = roFor("market-map-canvas");
    const before = counts.setOption;

    fireResize(entry, 1, 1);
    await vi.advanceTimersByTimeAsync(50);
    view.unmount();
    await vi.advanceTimersByTimeAsync(MARKET_CANVAS_SIZE_DEBOUNCE_MS * 3);
    expect(counts.setOption).toBe(before);
  });
});
