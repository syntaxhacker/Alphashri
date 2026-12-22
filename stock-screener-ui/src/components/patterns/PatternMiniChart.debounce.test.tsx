// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import type { ChartCandle, PatternHitDTO } from "@/types/chartPatterns";
import { PatternMiniChart } from "./PatternMiniChart";

const { setChartOption, resizeChart, disposeChart, initChart, loadEchartsMiniSpy } = vi.hoisted(() => {
  const setChartOption = vi.fn();
  const resizeChart = vi.fn();
  const disposeChart = vi.fn();
  const initChart = vi.fn(() => ({
    setOption: setChartOption,
    resize: resizeChart,
    dispose: disposeChart,
  }));
  const loadEchartsMiniSpy = vi.fn(async () => ({ init: initChart }));
  return { setChartOption, resizeChart, disposeChart, initChart, loadEchartsMiniSpy };
});

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: loadEchartsMiniSpy,
  loadEchartsMini: loadEchartsMiniSpy,
}));

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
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

interface ResizeEntry {
  target: Element;
  width: number;
  height: number;
}

// The shared mini-chart observer is created once per module, so this static
// list intentionally survives between tests (same as the main test file).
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
  constructor(private readonly callback: ResizeObserverCallback) {
    MockResizeObserver.instances.push(this);
  }

  /** One observer callback carrying several entries, as the browser delivers a frame. */
  emitMany(entries: ResizeEntry[]) {
    this.callback(
      entries.map(
        ({ target, width, height }) =>
          ({
            target,
            contentRect: { width, height } as DOMRectReadOnly,
          }) as ResizeObserverEntry,
      ),
      this as unknown as ResizeObserver,
    );
  }

  emit(target: Element, width: number, height: number) {
    this.emitMany([{ target, width, height }]);
  }
}

function candle(t: string, o: number, c: number): ChartCandle {
  return { t, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1000 };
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

describe("PatternMiniChart frame coalescing", () => {
  beforeEach(() => {
    for (const spy of [setChartOption, resizeChart, disposeChart, initChart, loadEchartsMiniSpy]) {
      spy.mockClear();
    }
    loadEchartsMiniSpy.mockImplementation(async () => ({ init: initChart }));
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("a burst of hit updates applies exactly one option: the last one", async () => {
    const [hit, setHit] = createSignal(makeHit({ pattern_name: "First" }));
    render(() => <PatternMiniChart hit={hit()} />);
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));

    setHit(makeHit({ pattern_name: "Second" }));
    setHit(makeHit({ pattern_name: "Third" }));
    setHit(makeHit({ pattern_name: "Last" }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    // The async ECharts load resolves once per keystroke-sized burst, but the
    // token drops every stale continuation: only the newest option paints.
    expect(setChartOption).toHaveBeenCalledTimes(2);
    const option = setChartOption.mock.calls.at(-1)![0] as {
      aria: { label: { description: string } };
    };
    expect(option.aria.label.description).toContain("Last");
  });

  test("one RO frame with repeated sizes resizes per distinct size and never re-applies the option", async () => {
    render(() => <PatternMiniChart hit={makeHit({ candles: [candle("2026-09-01", 100, 102)] })} />);
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));
    const chartEl = screen.getByTestId("patterns-mini-chart-IRCON-falling_wedge");
    const observer = MockResizeObserver.instances[0]!;

    // Four entries, two distinct sizes: the equality guard collapses the
    // repeats to one resize each, and no entry rebuilds the ECharts option.
    observer.emitMany([
      { target: chartEl, width: 120, height: 48 },
      { target: chartEl, width: 120, height: 48 },
      { target: chartEl, width: 121, height: 48 },
      { target: chartEl, width: 121, height: 48 },
    ]);
    expect(resizeChart).toHaveBeenCalledTimes(2);
    expect(setChartOption).toHaveBeenCalledTimes(1);

    // The same size delivered again in a later frame is a no-op.
    observer.emit(chartEl, 121, 48);
    expect(resizeChart).toHaveBeenCalledTimes(2);

    observer.emit(chartEl, 122, 48);
    expect(resizeChart).toHaveBeenCalledTimes(3);
    expect(setChartOption).toHaveBeenCalledTimes(1);
  });

  test("a resize delivered after unmount is ignored and the card is unobserved", async () => {
    const { unmount } = render(() => (
      <PatternMiniChart hit={makeHit({ candles: [candle("2026-09-01", 100, 102)] })} />
    ));
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));
    const chartEl = screen.getByTestId("patterns-mini-chart-IRCON-falling_wedge");
    const observer = MockResizeObserver.instances[0]!;
    expect(observer.targets.has(chartEl)).toBe(true);

    unmount();
    expect(observer.targets.has(chartEl)).toBe(false);
    observer.emit(chartEl, 200, 80);
    expect(resizeChart).not.toHaveBeenCalled();
  });
});
