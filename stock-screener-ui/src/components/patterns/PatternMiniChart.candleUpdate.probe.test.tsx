// @vitest-environment happy-dom
// Probe: PatternMiniChart with changed candle arrays.
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render, waitFor } from "@solidjs/testing-library";
import type { ChartCandle, PatternHitDTO } from "@/types/chartPatterns";

vi.mock("animejs", () => ({
  animate: vi.fn(() => ({ cancel: vi.fn() })),
  stagger: (value: number) => value,
}));

const echarts = vi.hoisted(() => {
  const setOption = vi.fn();
  const resize = vi.fn();
  const dispose = vi.fn();
  const clear = vi.fn();
  const init = vi.fn(() => ({ setOption, resize, dispose, clear }));
  const load = vi.fn(async () => ({ init }));
  return { setOption, resize, dispose, clear, init, load };
});

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: echarts.load,
  loadEchartsMini: echarts.load,
}));

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
  readonly root = null;
  readonly rootMargin = "";
  readonly thresholds: ReadonlyArray<number> = [];
  readonly unobserve = vi.fn();
  readonly disconnect = vi.fn();
  readonly takeRecords = vi.fn(() => []);
  readonly observe = vi.fn((target: Element) => {
    this.callback(
      [{ isIntersecting: true, target } as unknown as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  });
  constructor(private readonly callback: IntersectionObserverCallback) {
    MockIntersectionObserver.instances.push(this);
  }
}

class MockResizeObserver {
  readonly observe = vi.fn();
  readonly unobserve = vi.fn();
  readonly disconnect = vi.fn();
  constructor(_callback: ResizeObserverCallback) {}
}

import { PatternMiniChart } from "./PatternMiniChart";

function candle(t: string, o: number, c: number): ChartCandle {
  return { t, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1000 };
}

function makeHit(candles?: ChartCandle[]): PatternHitDTO {
  return {
    id: 1,
    symbol: "IRCON",
    name: "IRCON International Ltd.",
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 78.4,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 100,
    end_price: 112.6,
    breakout_level: 112.6,
    target: 129.6,
    stop: 102.5,
    rr: 1.7,
    bars_ago: 2,
    volume_confirmed: true,
    candles,
    trendlines: [],
    notes: "",
  };
}

function lastCandleData(): unknown {
  const calls = echarts.setOption.mock.calls;
  const option = calls[calls.length - 1]![0] as {
    series: Array<{ type: string; data: unknown[] }>;
  };
  return option.series.find((s) => s.type === "candlestick")?.data;
}

describe("PatternMiniChart candle updates probe", () => {
  beforeEach(() => {
    for (const spy of Object.values(echarts)) spy.mockClear();
    echarts.load.mockImplementation(async () => ({ init: echarts.init }));
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("last bar changed, appended bar, equal poll", async () => {
    const base = [candle("2026-09-01", 100, 101), candle("2026-09-02", 101, 102), candle("2026-09-03", 102, 103)];
    let update!: (hit: PatternHitDTO) => void;
    render(() => {
      const [hit, setHit] = createSignal(makeHit(base));
      update = setHit;
      return <PatternMiniChart hit={hit()} />;
    });
    await waitFor(() => expect(echarts.setOption).toHaveBeenCalledTimes(1));
    const initial = lastCandleData();

    // (a) same length, last bar changed
    const changed = base.slice();
    changed[2] = { ...changed[2]!, c: 999, h: 1000 };
    update(makeHit(changed));
    await waitFor(() => expect(echarts.setOption).toHaveBeenCalledTimes(2));
    const afterChange = lastCandleData();

    // (b) appended bar
    update(makeHit([...changed, candle("2026-09-04", 999, 1001)]));
    await waitFor(() => expect(echarts.setOption).toHaveBeenCalledTimes(3));
    const afterAppend = lastCandleData();

    // (c) equal poll with fresh objects
    update(makeHit([...changed, candle("2026-09-04", 999, 1001)].map((c) => ({ ...c }))));
    await new Promise((resolve) => setTimeout(resolve, 10));

    process.stdout.write(
      `\n[PROBE] applies=${echarts.setOption.mock.calls.length}` +
        `\n  initial:     ${JSON.stringify(initial)}` +
        `\n  afterChange: ${JSON.stringify(afterChange)}` +
        `\n  afterAppend: ${JSON.stringify(afterAppend)}\n`,
    );

    expect(afterChange).not.toEqual(initial);
    expect(afterChange).toHaveLength(3);
    expect((afterChange as unknown[])[2]).toEqual([102, 999, 101, 1000]);
    expect(afterAppend).toHaveLength(4);
    expect((afterAppend as unknown[])[3]).toEqual([999, 1001, 998, 1002]);
    // Equal poll folded back to the previous references: no fourth option
    // build / replace. The chart instance is reused throughout.
    expect(echarts.setOption).toHaveBeenCalledTimes(3);
    expect(echarts.init).toHaveBeenCalledTimes(1);
    expect(echarts.dispose).not.toHaveBeenCalled();
  }, 20000);
});
