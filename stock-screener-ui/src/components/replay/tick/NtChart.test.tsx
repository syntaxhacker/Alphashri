// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { setupBrowserMocks } from "../../../test-utils/setupBrowser";
import type { Bar } from "./types";

const mocks = vi.hoisted(() => {
  const applyPriceScaleOptions = vi.fn();
  const makeSeries = () => ({
    setData: vi.fn(),
    applyOptions: vi.fn(),
    priceScale: () => ({ applyOptions: applyPriceScaleOptions }),
  });
  const fitContent = vi.fn();
  const chartApi = {
    addSeries: vi.fn(() => makeSeries()),
    removeSeries: vi.fn(),
    applyOptions: vi.fn(),
    remove: vi.fn(),
    timeScale: () => ({ fitContent }),
  };
  return {
    applyPriceScaleOptions,
    fitContent,
    chartApi,
    CandlestickSeries: { kind: "candlestick" },
    HistogramSeries: { kind: "histogram" },
    createChart: vi.fn(() => chartApi),
  };
});

vi.mock("lightweight-charts", () => ({
  ColorType: { Solid: "solid" },
  CandlestickSeries: mocks.CandlestickSeries,
  HistogramSeries: mocks.HistogramSeries,
  createChart: mocks.createChart,
}));

import NtChart, { type NtChartApi } from "./NtChart";

const BARS: Bar[] = [
  { time: 1700000000, open: 100, high: 101, low: 99, close: 100.5, volume: 10 } as Bar,
  { time: 1700000060, open: 100.5, high: 102, low: 100, close: 101.5, volume: 12 } as Bar,
];

beforeEach(() => {
  setupBrowserMocks();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("NtChart disposal", () => {
  it("removes the chart exactly once on a normal unmount", () => {
    const { unmount } = render(() => <NtChart bars={BARS} />);
    unmount();
    expect(mocks.chartApi.remove).toHaveBeenCalledTimes(1);
  });

  it("does not throw when remove() reports the chart already disposed, and drops its refs", () => {
    let api: NtChartApi | null = null;
    const { unmount } = render(() => (
      <NtChart bars={BARS} ref={(a) => { api = a; }} />
    ));
    expect(api?.getChart()).not.toBeNull();
    mocks.chartApi.remove.mockImplementationOnce(() => {
      throw new Error("Object is disposed");
    });
    expect(() => unmount()).not.toThrow();
    expect(mocks.chartApi.remove).toHaveBeenCalledTimes(1);
    expect(api?.getChart()).toBeNull();
    expect(api?.getSeries()).toBeNull();
  });

  it("ignores a queued ResizeObserver callback after a throwing cleanup", () => {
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
      const { unmount } = render(() => <NtChart bars={BARS} />);
      expect(roCallbacks.length).toBeGreaterThan(0);
      mocks.chartApi.remove.mockImplementationOnce(() => {
        throw new Error("Object is disposed");
      });
      expect(() => unmount()).not.toThrow();
      const applied = mocks.chartApi.applyOptions.mock.calls.length;
      for (const cb of roCallbacks) cb();
      expect(mocks.chartApi.applyOptions.mock.calls.length).toBe(applied);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  it("delivers the imperative api through the callback ref exactly once", () => {
    const seen: NtChartApi[] = [];
    render(() => <NtChart bars={BARS} ref={(a) => seen.push(a)} />);
    expect(seen).toHaveLength(1);
    expect(seen[0].getChart()).not.toBeNull();
  });

  it("recreates the chart when height changes and only removes the old one", () => {
    const [height, setHeight] = createSignal(300);
    const { unmount } = render(() => <NtChart bars={BARS} height={height()} />);
    expect(mocks.createChart).toHaveBeenCalledTimes(1);
    setHeight(420);
    expect(mocks.createChart).toHaveBeenCalledTimes(2);
    expect(mocks.chartApi.remove).toHaveBeenCalledTimes(1);
    unmount();
    expect(mocks.chartApi.remove).toHaveBeenCalledTimes(2);
  });
});
