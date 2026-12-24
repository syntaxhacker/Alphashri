// @vitest-environment happy-dom
// Regression: selecting a card must never remove or hide the pattern view.
// The animated candle/MA layer is an overlay on top of the ECharts pattern
// chart; before the fix the option was suppressed and the instance cleared
// while `animate` was true, so the pattern boundaries vanished on selection.
//
// Real Anime.js (no mock): its engine is ticked manually so the entrance runs
// to completion deterministically instead of depending on happy-dom's rAF.
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import { engine } from "animejs";
import type { ChartCandle, PatternHitDTO } from "@/types/chartPatterns";
import { PatternMiniChart } from "./PatternMiniChart";

const { setChartOption, resizeChart, disposeChart, clearChart, initChart, loadEchartsSpy } = vi.hoisted(() => {
  const setChartOption = vi.fn();
  const resizeChart = vi.fn();
  const disposeChart = vi.fn();
  const clearChart = vi.fn();
  const initChart = vi.fn(() => ({
    setOption: setChartOption,
    resize: resizeChart,
    dispose: disposeChart,
    clear: clearChart,
  }));
  const loadEchartsSpy = vi.fn(async () => ({ init: initChart }));
  return { setChartOption, resizeChart, disposeChart, clearChart, initChart, loadEchartsSpy };
});

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: loadEchartsSpy,
  loadEchartsMini: loadEchartsSpy,
}));

class MockIntersectionObserver implements IntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
  readonly root = null;
  readonly rootMargin = "";
  readonly thresholds: ReadonlyArray<number> = [];
  readonly targets: Element[] = [];
  readonly callback: IntersectionObserverCallback;
  readonly observe = vi.fn((target: Element) => {
    this.targets.push(target);
    this.emit(true);
  });
  readonly unobserve = vi.fn();
  readonly disconnect = vi.fn();
  readonly takeRecords = vi.fn((): IntersectionObserverEntry[] => []);
  constructor(callback: IntersectionObserverCallback, _options?: IntersectionObserverInit) {
    this.callback = callback;
    MockIntersectionObserver.instances.push(this);
  }
  emit(isIntersecting: boolean) {
    const rect = {} as DOMRect;
    const entries = this.targets.map(
      (target) =>
        ({
          isIntersecting,
          target,
          intersectionRatio: isIntersecting ? 1 : 0,
          boundingClientRect: rect,
          intersectionRect: rect,
          rootBounds: null,
          time: 0,
        }) as unknown as IntersectionObserverEntry,
    );
    if (entries.length) this.callback(entries, this);
  }
}

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  readonly targets = new Set<Element>();
  readonly observe = vi.fn((target: Element) => {
    this.targets.add(target);
  });
  readonly unobserve = vi.fn((target: Element) => {
    this.targets.delete(target);
  });
  readonly disconnect = vi.fn(() => {
    this.targets.clear();
  });
  constructor(_callback: ResizeObserverCallback) {
    MockResizeObserver.instances.push(this);
  }
}

/**
 * Run every Anime.js tween to completion: the engine ticks on rAF, so tests
 * feed it the same monotonic clock it would get from the browser.
 */
function finishAnimations(ms = 3000) {
  const start = performance.now();
  for (let t = 0; t <= ms; t += 16) engine.update(start + t);
}

function candle(t: string, o: number, c: number): ChartCandle {
  return { t, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1000 };
}

function trendingCandles(count: number): ChartCandle[] {
  return Array.from({ length: count }, (_, i) => candle(`2026-01-${i + 1}`, i + 0.5, i + 1));
}

function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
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
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

interface SeriesLike {
  type: string;
}

function expectPatternOption(option: Record<string, unknown>) {
  const series = option.series as SeriesLike[];
  expect(Array.isArray(series)).toBe(true);
  expect(series.some((entry) => entry.type === "candlestick")).toBe(true);
}

function expectAnimatedLayerVisible() {
  const svg = screen.getByTestId("patterns-mini-chart-ma-IRCON-falling_wedge");
  const bodies = [...svg.querySelectorAll<SVGRectElement>("[data-candle-body]")];
  const wicks = [...svg.querySelectorAll<SVGLineElement>("[data-candle-wick]")];
  expect(bodies.length).toBeGreaterThan(0);
  expect(wicks.length).toBe(bodies.length);
  for (const body of bodies) expect(body.style.opacity).toBe("1");
  for (const wick of wicks) expect(wick.style.opacity).toBe("1");
  for (const path of svg.querySelectorAll<SVGPathElement>("[data-ma-line]")) {
    // Draw-in override dropped on completion: the line falls back to its
    // solid/dashed/dotted style attribute instead of staying at offset=length.
    expect(path.style.strokeDashoffset).toBe("");
  }
}

describe("PatternMiniChart animated layer is additive", () => {
  beforeEach(() => {
    for (const spy of [setChartOption, resizeChart, disposeChart, clearChart, initChart, loadEchartsSpy]) {
      spy.mockClear();
    }
    loadEchartsSpy.mockImplementation(async () => ({ init: initChart }));
    MockIntersectionObserver.instances = [];
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("a card selected on mount still paints the pattern and ends the entrance visible", async () => {
    render(() => <PatternMiniChart hit={makeHit({ candles: trendingCandles(205) })} animate />);

    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));
    finishAnimations();

    // The animated layer never replaces the base pattern.
    expect(clearChart).not.toHaveBeenCalled();
    expect(disposeChart).not.toHaveBeenCalled();
    expectPatternOption(setChartOption.mock.calls[0][0] as Record<string, unknown>);
    expectAnimatedLayerVisible();
  });

  test("toggling selection never clears or hides the painted pattern", async () => {
    let setAnimate!: (value: boolean) => void;
    render(() => {
      const [animate, set] = createSignal(false);
      setAnimate = set;
      return (
        <PatternMiniChart
          hit={makeHit({ candles: trendingCandles(205) })}
          animate={animate()}
        />
      );
    });
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));
    expect(initChart).toHaveBeenCalledTimes(1);

    // Select: the entrance overlays the pattern, it does not wipe the chart.
    setAnimate(true);
    finishAnimations();
    expect(clearChart).not.toHaveBeenCalled();
    expect(disposeChart).not.toHaveBeenCalled();
    expect(initChart).toHaveBeenCalledTimes(1);
    // Every option ever painted is a full pattern option.
    for (const call of setChartOption.mock.calls) {
      expectPatternOption(call[0] as Record<string, unknown>);
    }
    expectAnimatedLayerVisible();

    // Deselect: the pattern is still the same painted option, same instance.
    setAnimate(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(clearChart).not.toHaveBeenCalled();
    expect(disposeChart).not.toHaveBeenCalled();
    expect(initChart).toHaveBeenCalledTimes(1);
    expectPatternOption(setChartOption.mock.calls.at(-1)![0] as Record<string, unknown>);
  });
});
