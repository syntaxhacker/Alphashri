// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { setupBrowserMocks } from "../../../test-utils/setupBrowser";

const mocks = vi.hoisted(() => {
  const rangeHandlers = new Set<() => void>();
  const fitContent = vi.fn();
  const scrollToPosition = vi.fn();
  const series = {
    setData: vi.fn(),
    update: vi.fn(),
    createPriceLine: vi.fn(() => ({})),
    removePriceLine: vi.fn(),
    detachPrimitive: vi.fn(),
    priceToCoordinate: vi.fn(() => null),
  };
  const chartApi = {
    addSeries: vi.fn(() => series),
    removeSeries: vi.fn(),
    applyOptions: vi.fn(),
    remove: vi.fn(),
    timeScale: () => ({
      subscribeVisibleLogicalRangeChange: vi.fn((h: () => void) => {
        rangeHandlers.add(h);
      }),
      unsubscribeVisibleLogicalRangeChange: vi.fn((h: () => void) => {
        rangeHandlers.delete(h);
      }),
      fitContent,
      scrollToPosition,
      getVisibleLogicalRange: vi.fn(() => null),
      timeToCoordinate: vi.fn(() => null),
    }),
  };
  const setMarkers = vi.fn();
  return {
    rangeHandlers,
    fitContent,
    series,
    chartApi,
    setMarkers,
    CandlestickSeries: { kind: "candlestick" },
    LineSeries: { kind: "line" },
    createChart: vi.fn(() => chartApi),
    createSeriesMarkers: vi.fn(() => ({ setMarkers })),
  };
});

vi.mock("lightweight-charts", () => ({
  ColorType: { Solid: "solid" },
  CandlestickSeries: mocks.CandlestickSeries,
  LineSeries: mocks.LineSeries,
  createChart: mocks.createChart,
  createSeriesMarkers: mocks.createSeriesMarkers,
}));

import ReplayChartHost, { type ReplayChartHandle, type ReplayCandle } from "./ReplayChartHost";

const BARS: ReplayCandle[] = [
  { time: 1700000000, open: 100, high: 101, low: 99, close: 100.5 },
  { time: 1700000060, open: 100.5, high: 102, low: 100, close: 101.5 },
];
const NOW = 1700000120;

function renderHost(overrides: { bars?: () => ReplayCandle[]; clock?: number } = {}) {
  let handle: ReplayChartHandle | null = null;
  const view = render(() => (
    <ReplayChartHost
      bars={overrides.bars ? overrides.bars() : BARS}
      subs={[]}
      vwap={[]}
      levels={{ or_high: 0, or_low: 0, or_end: 0 }}
      trades={[]}
      clock={overrides.clock ?? NOW}
      playing={false}
      ref={(h) => { handle = h; }}
    />
  ));
  return { ...view, handle: () => handle };
}

beforeEach(() => {
  setupBrowserMocks();
  mocks.rangeHandlers.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("ReplayChartHost disposal", () => {
  it("delivers the imperative handle through the callback ref exactly once", () => {
    const seen: ReplayChartHandle[] = [];
    render(() => (
      <ReplayChartHost
        bars={BARS}
        subs={[]}
        vwap={[]}
        levels={{ or_high: 0, or_low: 0, or_end: 0 }}
        trades={[]}
        clock={NOW}
        playing={false}
        ref={(h) => seen.push(h)}
      />
    ));
    expect(seen).toHaveLength(1);
    expect(typeof seen[0].paint).toBe("function");
  });

  it("removes the chart exactly once on a normal unmount", () => {
    const { unmount } = renderHost();
    unmount();
    expect(mocks.chartApi.remove).toHaveBeenCalledTimes(1);
  });

  it("does not throw when remove() reports the chart already disposed, and the handle goes inert", () => {
    const { unmount, handle } = renderHost();
    expect(handle()).not.toBeNull();
    mocks.chartApi.remove.mockImplementationOnce(() => {
      throw new Error("Object is disposed");
    });
    expect(() => unmount()).not.toThrow();
    expect(mocks.chartApi.remove).toHaveBeenCalledTimes(1);

    handle()!.fitContent();
    expect(mocks.fitContent).not.toHaveBeenCalled();
    const painted = mocks.series.setData.mock.calls.length;
    handle()!.paint(NOW);
    expect(mocks.series.setData.mock.calls.length).toBe(painted);
  });

  it("ignores queued ResizeObserver and range-change callbacks after a throwing cleanup", () => {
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
      const { unmount } = renderHost();
      const rangeHandlers = [...mocks.rangeHandlers];
      expect(roCallbacks.length).toBeGreaterThan(0);
      expect(rangeHandlers.length).toBeGreaterThan(0);
      mocks.chartApi.remove.mockImplementationOnce(() => {
        throw new Error("Object is disposed");
      });
      expect(() => unmount()).not.toThrow();
      const applied = mocks.chartApi.applyOptions.mock.calls.length;
      const painted = mocks.series.setData.mock.calls.length;
      for (const cb of roCallbacks) cb();
      for (const handler of rangeHandlers) handler();
      expect(mocks.chartApi.applyOptions.mock.calls.length).toBe(applied);
      expect(mocks.series.setData.mock.calls.length).toBe(painted);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it("reuses the chart when bars change and paints on the same instance", () => {
    const [bars, setBars] = createSignal<ReplayCandle[]>(BARS);
    const { unmount, handle } = renderHost({ bars });
    expect(mocks.createChart).toHaveBeenCalledTimes(1);
    const beforeReset = mocks.series.setData.mock.calls.length;
    setBars([...BARS, { time: 1700000120, open: 101.5, high: 103, low: 101, close: 102.5 }]);
    // Reusing the instance is deliberate (perf): a bars-identity change resets the
    // series in place instead of tearing down and recreating the chart.
    expect(mocks.createChart).toHaveBeenCalledTimes(1);
    expect(mocks.chartApi.remove).not.toHaveBeenCalled();
    expect(mocks.series.setData.mock.calls.length).toBeGreaterThan(beforeReset);
    const painted = mocks.series.setData.mock.calls.length;
    handle()!.paint(NOW + 60);
    expect(mocks.series.setData.mock.calls.length).toBeGreaterThan(painted);
    unmount();
    expect(mocks.chartApi.remove).toHaveBeenCalledTimes(1);
  });
});
