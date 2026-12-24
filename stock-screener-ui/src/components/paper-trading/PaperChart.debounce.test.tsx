// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import type { PaperChartData } from "../../types/paperTrading";

// The paper store replaces the whole snapshot on every live-price tick while
// the chart payload keeps its reference. The harness reproduces that exactly.
const store = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const holder: { state: any } = { state: null };
  return {
    holder,
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    tick: () => listeners.forEach((cb) => cb()),
  };
});

vi.mock("../../state/paperTrading", () => ({
  getPaperTradingState: () => store.holder.state,
  subscribe: (cb: () => void) => store.subscribe(cb),
  subscribeToFields: (_fields: string[], cb: () => void) => store.subscribe(cb),
  setChartTimeframe: vi.fn(),
  setChartTimeframeHistory: vi.fn(),
  setChartTimeframeLive: vi.fn(),
  setShowAllTrades: vi.fn(),
  setShowOrbLines: vi.fn(),
  setShowPivotLines: vi.fn(),
  setShow52wLines: vi.fn(),
  setShowEmaLines: vi.fn(),
}));

vi.mock("../../api/paperTrading", () => ({
  fetchPaperChart: vi.fn().mockResolvedValue(undefined),
}));

const chartMocks = vi.hoisted(() => {
  const setOption = vi.fn();
  const resize = vi.fn();
  const dispose = vi.fn();
  const init = vi.fn(() => ({ setOption, resize, dispose }));
  return { setOption, resize, dispose, init };
});

vi.mock("../../utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({ init: chartMocks.init })),
}));

import { PaperChart } from "./PaperChart";

function chartData(overrides: Partial<PaperChartData> = {}): PaperChartData {
  return {
    symbol: "RELIANCE",
    date: "2026-04-24",
    candles: [
      { time: "2026-04-24T09:15:00", open: 2500, high: 2510, low: 2490, close: 2505, volume: 100000 },
      { time: "2026-04-24T09:30:00", open: 2505, high: 2520, low: 2500, close: 2515, volume: 150000 },
    ],
    trades: [],
    orb_levels: null,
    week52_levels: null,
    pivot_levels: null,
    current_position: null,
    ...overrides,
  } as PaperChartData;
}

function setState(overrides: Record<string, unknown> = {}) {
  store.holder.state = {
    currentView: "live",
    positions: [],
    portfolio: null,
    trades: [],
    selectedSymbol: "RELIANCE",
    selectedStrategyId: null,
    selectedTradeId: null,
    showAllTrades: false,
    showOrbLines: false,
    showPivotLines: false,
    show52wLines: false,
    showEmaLines: false,
    chartData: chartData(),
    chartLoading: false,
    chartTimeframe: "5min",
    chartFromDate: null,
    ...overrides,
  };
}

// rAF queue so a resize burst is observable frame by frame.
let rafQueue = new Map<number, FrameRequestCallback>();
let rafId = 0;
const cancelRaf = vi.fn((id: number) => {
  rafQueue.delete(id);
});

function stubRaf() {
  rafQueue = new Map();
  rafId = 0;
  cancelRaf.mockClear();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = ++rafId;
    rafQueue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", cancelRaf);
}

function flushRaf() {
  const pending = [...rafQueue.values()];
  rafQueue.clear();
  for (const cb of pending) cb(0);
}

describe("PaperChart live-path coalescing", () => {
  beforeEach(() => {
    for (const spy of [chartMocks.setOption, chartMocks.resize, chartMocks.dispose, chartMocks.init]) {
      spy.mockClear();
    }
    setState();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("a live positions tick does not rebuild the ECharts option", async () => {
    render(() => <PaperChart />);
    await vi.waitFor(() => expect(chartMocks.setOption).toHaveBeenCalledTimes(1));

    // Tick: new snapshot object, same chart payload reference.
    store.holder.state = {
      ...store.holder.state,
      positions: [
        { symbol: "RELIANCE", side: "BUY", quantity: 1, entry_price: 100, current_price: 101, pnl: 1, pnl_pct: 1 },
      ],
    };
    store.tick();
    await Promise.resolve();
    expect(chartMocks.setOption).toHaveBeenCalledTimes(1);

    // A real chart change still repaints.
    store.holder.state = { ...store.holder.state, chartData: { ...chartData(), date: "2026-04-25" } };
    store.tick();
    await vi.waitFor(() => expect(chartMocks.setOption).toHaveBeenCalledTimes(2));
  });

  test("coalesces resize bursts into one frame and cancels the pending frame on unmount", async () => {
    stubRaf();
    const { unmount } = render(() => <PaperChart />);
    await vi.waitFor(() => expect(chartMocks.setOption).toHaveBeenCalledTimes(1));
    // The post-setOption resize already ran once.
    const baseline = chartMocks.resize.mock.calls.length;

    for (let i = 0; i < 5; i += 1) window.dispatchEvent(new Event("resize"));
    expect(chartMocks.resize).toHaveBeenCalledTimes(baseline);

    flushRaf();
    expect(chartMocks.resize).toHaveBeenCalledTimes(baseline + 1);

    window.dispatchEvent(new Event("resize"));
    unmount();
    expect(cancelRaf).toHaveBeenCalled();
    flushRaf();
    expect(chartMocks.resize).toHaveBeenCalledTimes(baseline + 1);
  });
});
