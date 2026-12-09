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
  const fitContent = vi.fn();
  const timeToCoordinate = vi.fn(() => null);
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
      subscribeVisibleLogicalRangeChange: vi.fn((h: () => void) => {
        rangeHandlers.add(h);
      }),
      subscribeSizeChange: vi.fn((h: () => void) => {
        sizeHandlers.add(h);
      }),
      fitContent,
      timeToCoordinate,
    }),
  };
  const setMarkers = vi.fn();
  return {
    rangeHandlers,
    sizeHandlers,
    series,
    chartApi,
    setMarkers,
    CandlestickSeries: { kind: "candlestick" },
    HistogramSeries: { kind: "histogram" },
    createChart: vi.fn(() => chartApi),
    createSeriesMarkers: vi.fn(() => ({ setMarkers })),
  };
});

vi.mock("lightweight-charts", () => ({
  ColorType: { Solid: "solid" },
  CandlestickSeries: mocks.CandlestickSeries,
  HistogramSeries: mocks.HistogramSeries,
  LineStyle: { Dashed: 2, Solid: 0, Dotted: 3 },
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

beforeEach(() => {
  setupBrowserMocks();
  mocks.rangeHandlers.clear();
  mocks.sizeHandlers.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("OrderFlowCandleChart disposal", () => {
  it("removes the chart exactly once on a normal unmount", () => {
    const { unmount } = render(() => <OrderFlowCandleChart payload={PAYLOAD} />);
    expect(screen.getByTestId("orderflow-candle-chart")).toBeInTheDocument();
    unmount();
    expect(mocks.chartApi.remove).toHaveBeenCalledTimes(1);
  });

  it("does not throw when remove() reports the chart already disposed, and still disconnects the observer", () => {
    const disconnects: Array<() => void> = [];
    class CapturingResizeObserver {
      constructor(_cb: () => void) {}
      observe() {}
      unobserve() {}
      disconnect = vi.fn(() => {
        disconnects.push(() => {});
      });
    }
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = CapturingResizeObserver as never;
    try {
      const { unmount } = render(() => <OrderFlowCandleChart payload={PAYLOAD} />);
      mocks.chartApi.remove.mockImplementationOnce(() => {
        throw new Error("Object is disposed");
      });
      expect(() => unmount()).not.toThrow();
      expect(mocks.chartApi.remove).toHaveBeenCalledTimes(1);
      expect(disconnects.length).toBeGreaterThan(0);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it("ignores queued ResizeObserver and range/size callbacks after a throwing cleanup", () => {
    const roCallbacks: Array<() => void> = [];
    class CapturingResizeObserver {
      constructor(cb: () => void) {
        roCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = CapturingResizeObserver as never;
    try {
      const { unmount } = render(() => <OrderFlowCandleChart payload={PAYLOAD} />);
      const rangeHandlers = [...mocks.rangeHandlers];
      const sizeHandlers = [...mocks.sizeHandlers];
      expect(roCallbacks.length).toBeGreaterThan(0);
      expect(rangeHandlers.length).toBeGreaterThan(0);
      expect(sizeHandlers.length).toBeGreaterThan(0);

      const overlay = screen.getByTestId("orderflow-absorption-layer");
      mocks.chartApi.remove.mockImplementationOnce(() => {
        throw new Error("Object is disposed");
      });
      expect(() => unmount()).not.toThrow();

      // refreshOverlays clears the overlay as its first DOM effect; a queued
      // callback reaching the disposed chart would wipe this marker child.
      const marker = document.createElement("div");
      overlay.appendChild(marker);
      for (const cb of roCallbacks) cb();
      for (const handler of [...rangeHandlers, ...sizeHandlers]) handler();
      expect(overlay.contains(marker)).toBe(true);
      expect(mocks.chartApi.applyOptions).not.toHaveBeenCalled();
    } finally {
      globalThis.ResizeObserver = original;
    }
  });
});
