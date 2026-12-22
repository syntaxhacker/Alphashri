// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { setupBrowserMocks } from "../../test-utils/setupBrowser";
import type { OrderFlowPayload } from "@/api/orderflow";

const mocks = vi.hoisted(() => {
  const rangeHandlers = new Set<() => void>();
  const sizeHandlers = new Set<() => void>();
  const series = {
    setData: vi.fn(),
    applyOptions: vi.fn(),
    removePriceLine: vi.fn(),
    createPriceLine: vi.fn(() => ({})),
    priceToCoordinate: vi.fn(() => null),
    priceScale: () => ({ applyOptions: vi.fn() }),
  };
  const chartApi = {
    addSeries: vi.fn(() => series),
    removeSeries: vi.fn(),
    applyOptions: vi.fn(),
    remove: vi.fn(),
    priceScale: () => ({ width: () => 50 }),
    timeScale: () => ({
      subscribeVisibleLogicalRangeChange: vi.fn((handler: () => void) => {
        rangeHandlers.add(handler);
      }),
      subscribeSizeChange: vi.fn((handler: () => void) => {
        sizeHandlers.add(handler);
      }),
      fitContent: vi.fn(),
      timeToCoordinate: vi.fn(() => null),
    }),
  };
  return {
    rangeHandlers,
    sizeHandlers,
    chartApi,
    CandlestickSeries: { kind: "candlestick" },
    HistogramSeries: { kind: "histogram" },
    createChart: vi.fn(() => chartApi),
    createSeriesMarkers: vi.fn(() => ({ setMarkers: vi.fn() })),
  };
});

vi.mock("lightweight-charts", () => ({
  ColorType: { Solid: "solid" },
  CandlestickSeries: mocks.CandlestickSeries,
  HistogramSeries: mocks.HistogramSeries,
  LineStyle: { Dashed: 2, Solid: 0, Dotted: 1 },
  TickMarkType: { Year: 0, Month: 1, DayOfMonth: 2, Time: 3, TimeWithSeconds: 4 },
  createChart: mocks.createChart,
  createSeriesMarkers: mocks.createSeriesMarkers,
}));

import { OrderFlowCandleChart } from "./OrderFlowCandleChart";

const PAYLOAD: OrderFlowPayload = {
  symbol: "NIFTY",
  contract: "TEST",
  feed: "test",
  live: true,
  market_open: true,
  capabilities: {} as OrderFlowPayload["capabilities"],
  bars: [
    {
      t: "2026-12-05T09:15:00+05:30",
      open: 100,
      high: 101,
      low: 99,
      close: 100.5,
      volume: 10,
      buy: 6,
      sell: 4,
      unknown: 0,
      delta: 2,
      cvd: 2,
      coalesced: 0,
      levels: [],
    },
  ],
  profile: [],
  book: null,
};

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

beforeEach(() => {
  setupBrowserMocks();
  mocks.rangeHandlers.clear();
  mocks.sizeHandlers.clear();
  vi.clearAllMocks();
});

afterEach(cleanup);

describe("OrderFlowCandleChart — frame-coalesced absorption overlay", () => {
  it("coalesces a range/size/ResizeObserver burst into one overlay rebuild per frame", async () => {
    const roCallbacks: Array<() => void> = [];
    class CapturingResizeObserver {
      constructor(callback: () => void) {
        roCallbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = CapturingResizeObserver as never;
    try {
      render(() => <OrderFlowCandleChart payload={PAYLOAD} />);
      // Let the payload effect's own rAF + 80ms timeout refresh settle first.
      await nextFrame();
      await new Promise((resolve) => setTimeout(resolve, 100));

      const overlay = screen.getByTestId("orderflow-absorption-layer");
      const rebuild = vi.spyOn(overlay, "replaceChildren");
      const range = [...mocks.rangeHandlers];
      const size = [...mocks.sizeHandlers];
      expect(roCallbacks.length).toBeGreaterThan(0);
      expect(range.length).toBeGreaterThan(0);
      expect(size.length).toBeGreaterThan(0);

      for (let i = 0; i < 2; i += 1) roCallbacks.forEach((cb) => cb());
      range.forEach((cb) => cb());
      size.forEach((cb) => cb());
      expect(rebuild).not.toHaveBeenCalled();

      await nextFrame();
      expect(rebuild).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });
});
