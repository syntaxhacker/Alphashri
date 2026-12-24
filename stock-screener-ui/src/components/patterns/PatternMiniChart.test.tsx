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
import { NEGATIVE, POSITIVE } from "@/ui/palette";
import type { ChartCandle, PatternHitDTO, Trendline } from "@/types/chartPatterns";
import { BOUNDARY_COLORS, buildPatternChartOption } from "./patternChartOption";
import { computeMovingAverages, PatternMiniChart } from "./PatternMiniChart";

const { animateMock, staggerMock } = vi.hoisted(() => {
  const animateMock = vi.fn((_targets: unknown, _params?: Record<string, unknown>) => ({
    cancel: vi.fn(),
  }));
  const staggerMock = vi.fn((value: number) => value);
  return { animateMock, staggerMock };
});

vi.mock("animejs", () => ({ animate: animateMock, stagger: staggerMock }));

const { setChartOption, resizeChart, disposeChart, clearChart, initChart, loadEchartsSpy } = vi.hoisted(() => {
  const setChartOption = vi.fn();
  const resizeChart = vi.fn();
  const disposeChart = vi.fn();
  const clearChart = vi.fn();
  const initChart = vi.fn(() => ({ setOption: setChartOption, resize: resizeChart, dispose: disposeChart, clear: clearChart }));
  const loadEchartsSpy = vi.fn(async () => ({ init: initChart }));
  return { setChartOption, resizeChart, disposeChart, clearChart, initChart, loadEchartsSpy };
});

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: loadEchartsSpy,
  loadEchartsMini: loadEchartsSpy,
}));

vi.mock("./patternChartOption", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, buildPatternChartOption: vi.fn(() => ({ mocked: "mini-chart" })) };
});

const buildMock = vi.mocked(buildPatternChartOption);

// Controllable polyfill: existing tests auto-intersect on observe, the
// deferral tests disable that and emit manually.
class MockIntersectionObserver implements IntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
  static autoIntersect = true;

  readonly root = null;
  readonly rootMargin = "";
  readonly thresholds: ReadonlyArray<number> = [];
  readonly targets: Element[] = [];
  readonly callback: IntersectionObserverCallback;

  readonly observe = vi.fn((target: Element) => {
    this.targets.push(target);
    if (MockIntersectionObserver.autoIntersect) this.emit(true);
  });
  readonly unobserve = vi.fn((target: Element) => {
    const i = this.targets.indexOf(target);
    if (i >= 0) this.targets.splice(i, 1);
  });
  readonly disconnect = vi.fn(() => {
    this.targets.length = 0;
  });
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

// Controllable ResizeObserver: the shared mini-chart observer is created once
// per module, so the instances list intentionally survives between tests.
class MockResizeObserver {
  static instances: MockResizeObserver[] = [];

  readonly callback: ResizeObserverCallback;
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

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }

  emit(target: Element, width: number, height: number) {
    const rect = {
      width,
      height,
      top: 0,
      left: 0,
      bottom: height,
      right: width,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRectReadOnly;
    const entry = {
      target,
      contentRect: rect,
      borderBoxSize: [],
      contentBoxSize: [],
      devicePixelContentBoxSize: [],
      intersectionRatio: 1,
      intersectionRect: rect,
      rootBounds: null,
      time: 0,
      isIntersecting: true,
    } as unknown as ResizeObserverEntry;
    this.callback([entry], this as unknown as ResizeObserver);
  }
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
});

function candle(t: string, o: number, c: number): ChartCandle {
  return { t, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1000 };
}

/** `count` candles whose closes are 1, 2, 3 … so rolling means are hand-checkable. */
function trendingCandles(count: number): ChartCandle[] {
  return Array.from({ length: count }, (_, i) =>
    candle(`2026-01-${i + 1}`, i + 0.5, i + 1),
  );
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


interface FallbackSeries {
  type: string;
  data: number[];
  lineStyle: { color: string };
}

interface FallbackOption {
  series: FallbackSeries[];
}

describe("PatternMiniChart", () => {
  beforeEach(() => {
    for (const spy of [setChartOption, resizeChart, disposeChart, clearChart, initChart, loadEchartsSpy, buildMock, animateMock, staggerMock]) {
      spy.mockClear();
    }
    buildMock.mockImplementation(() => ({ mocked: "mini-chart" } as never));
    loadEchartsSpy.mockImplementation(async () => ({ init: initChart }));
    animateMock.mockImplementation(() => ({ cancel: vi.fn() }));
    staggerMock.mockImplementation((value: number) => value);
    MockIntersectionObserver.instances = [];
    MockIntersectionObserver.autoIntersect = true;
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("renders the chart container", () => {
    render(() => <PatternMiniChart hit={makeHit()} />);
    expect(screen.getByTestId("patterns-mini-chart-IRCON-falling_wedge")).toBeInTheDocument();
  });

  test("a failed lazy ECharts load keeps the reserved space and never rejects", async () => {
    loadEchartsSpy.mockRejectedValueOnce(new Error("chunk failed"));
    render(() => <PatternMiniChart hit={makeHit()} />);
    // Let the rejected load settle: an unguarded await would surface as an
    // unhandled rejection and fail this file.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByTestId("patterns-mini-chart-IRCON-falling_wedge")).toBeInTheDocument();
    expect(setChartOption).not.toHaveBeenCalled();
  });

  test("names the chart canvas and exposes a text alternative", () => {
    render(() => <PatternMiniChart hit={makeHit()} />);

    const canvas = screen.getByTestId("patterns-mini-chart-IRCON-falling_wedge");
    expect(canvas).toHaveAttribute("role", "img");
    const label = canvas.getAttribute("aria-label") ?? "";
    expect(label).toContain("IRCON");
    expect(label).toContain("1D");
    expect(label).toContain("Falling Wedge");
    expect(label).toContain("26 Apr");
    expect(label).toContain("26 Sep");

    const summary = screen.getByTestId("patterns-mini-chart-summary-IRCON-falling_wedge");
    expect(summary).toHaveClass("sr-only");
    expect(summary).toHaveTextContent("Falling Wedge on IRCON, 1D");
    expect(summary).toHaveTextContent("bullish, confirmed");
    expect(summary).toHaveTextContent("price ₹100.00 to ₹112.60");
    expect(summary).toHaveTextContent("breakout ₹112.60");
    expect(summary).toHaveTextContent("target ₹129.60");
    expect(summary).toHaveTextContent("stop ₹102.50");
    expect(summary).toHaveTextContent("confidence 78.4%");
  });

  test("enables ECharts aria with the chart description", async () => {
    render(() => <PatternMiniChart hit={makeHit({ candles: [candle("2026-09-01", 100, 102)] })} />);
    await waitFor(() => expect(setChartOption).toHaveBeenCalled());

    const option = setChartOption.mock.calls[0][0] as {
      aria: { enabled: boolean; label: { description: string } };
    };
    expect(option.aria.enabled).toBe(true);
    expect(option.aria.label.description).toContain("IRCON 1D Falling Wedge chart");
  });

  test("passes candles and boundary trendlines to buildPatternChartOption", async () => {
    const candles = [candle("2026-09-01", 100, 102), candle("2026-09-02", 102, 105)];
    const lineA: Trendline = [
      { t: "2026-09-01", price: 106 },
      { t: "2026-09-02", price: 104 },
    ];
    const lineB: Trendline = [
      { t: "2026-09-01", price: 98 },
      { t: "2026-09-02", price: 99 },
    ];
    const hit = makeHit({ candles, trendlines: [lineA, lineB] });

    render(() => <PatternMiniChart hit={hit} />);

    await waitFor(() => expect(setChartOption).toHaveBeenCalled());
    expect(buildMock).toHaveBeenCalledTimes(1);
    expect(buildMock).toHaveBeenCalledWith({
      candles,
      trendlines: [lineA, lineB],
      hit,
      compact: true,
    });
    expect(setChartOption).toHaveBeenCalledWith(
      expect.objectContaining({
        mocked: "mini-chart",
        aria: expect.objectContaining({ enabled: true }),
      }),
      true,
    );
  });

  test("filters out empty trendlines before building the option", async () => {
    const lineA: Trendline = [
      { t: "2026-09-01", price: 106 },
      { t: "2026-09-02", price: 104 },
    ];
    const hit = makeHit({ candles: [candle("2026-09-01", 100, 102)], trendlines: [[], lineA] });
    render(() => <PatternMiniChart hit={hit} />);
    await waitFor(() => expect(buildMock).toHaveBeenCalled());
    expect(buildMock).toHaveBeenCalledWith(expect.objectContaining({ trendlines: [lineA] }));
  });

  test("falls back to the boundary sketch when there are no candles", async () => {
    const lineA: Trendline = [
      { t: "2026-09-01", price: 106 },
      { t: "2026-09-02", price: 104 },
    ];
    const lineB: Trendline = [
      { t: "2026-09-01", price: 98 },
      { t: "2026-09-02", price: 99 },
    ];
    render(() => <PatternMiniChart hit={makeHit({ candles: [], trendlines: [lineA, lineB] })} />);
    await waitFor(() => expect(setChartOption).toHaveBeenCalled());
    expect(buildMock).not.toHaveBeenCalled();
    const option = setChartOption.mock.calls[0][0] as FallbackOption;
    expect(option.series).toHaveLength(2);
    expect(option.series[0].type).toBe("line");
    expect(option.series[0].data).toEqual([106, 104]);
    expect(option.series[0].lineStyle.color).toBe(BOUNDARY_COLORS[0]);
    expect(option.series[1].data).toEqual([98, 99]);
    expect(option.series[1].lineStyle.color).toBe(BOUNDARY_COLORS[1]);
  });

  test("falls back to a start→end line colored by direction when nothing else exists", async () => {
    render(() => <PatternMiniChart hit={makeHit({ direction: "bullish", start_price: 100, end_price: 110 })} />);
    await waitFor(() => expect(setChartOption).toHaveBeenCalled());
    expect(buildMock).not.toHaveBeenCalled();
    const bullOption = setChartOption.mock.calls[0][0] as FallbackOption;
    expect(bullOption.series).toHaveLength(1);
    expect(bullOption.series[0].data).toEqual([100, 110]);
    expect(bullOption.series[0].lineStyle.color).toBe(POSITIVE);
    cleanup();

    setChartOption.mockClear();
    render(() => <PatternMiniChart hit={makeHit({ direction: "bearish", start_price: 110, end_price: 100 })} />);
    await waitFor(() => expect(setChartOption).toHaveBeenCalled());
    const bearOption = setChartOption.mock.calls[0][0] as FallbackOption;
    expect(bearOption.series).toHaveLength(1);
    expect(bearOption.series[0].data).toEqual([110, 100]);
    expect(bearOption.series[0].lineStyle.color).toBe(NEGATIVE);
  });

  test("visible card applies the option once", async () => {
    const hit = makeHit({ candles: [candle("2026-09-01", 100, 102)] });
    render(() => <PatternMiniChart hit={hit} />);
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(initChart).toHaveBeenCalledTimes(1);
    expect(setChartOption).toHaveBeenCalledTimes(1);
  });

  test("initially hidden card does not init until it intersects", async () => {
    MockIntersectionObserver.autoIntersect = false;
    const hit = makeHit({ candles: [candle("2026-09-01", 100, 102)] });
    render(() => <PatternMiniChart hit={hit} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByTestId("patterns-mini-chart-IRCON-falling_wedge")).toBeInTheDocument();
    expect(buildMock).not.toHaveBeenCalled();
    expect(loadEchartsSpy).not.toHaveBeenCalled();
    expect(initChart).not.toHaveBeenCalled();
    expect(setChartOption).not.toHaveBeenCalled();

    MockIntersectionObserver.instances[0]!.emit(true);
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));
    expect(buildMock).toHaveBeenCalledTimes(1);
    expect(initChart).toHaveBeenCalledTimes(1);
  });

  test("option updated while hidden is applied on reveal", async () => {
    MockIntersectionObserver.autoIntersect = false;
    let updateHit!: (hit: PatternHitDTO) => void;
    buildMock.mockImplementation(
      (input) => ({ version: input.candles[0]?.t ?? "none" } as never),
    );
    render(() => {
      const [hit, setHit] = createSignal(makeHit({ candles: [candle("2026-09-01", 100, 102)] }));
      updateHit = setHit;
      return <PatternMiniChart hit={hit()} />;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(buildMock).not.toHaveBeenCalled();
    expect(setChartOption).not.toHaveBeenCalled();

    updateHit(makeHit({ candles: [candle("2026-09-02", 200, 205)] }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(buildMock).not.toHaveBeenCalled();
    expect(setChartOption).not.toHaveBeenCalled();

    MockIntersectionObserver.instances[0]!.emit(true);
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));
    expect(buildMock).toHaveBeenCalledTimes(1);
    expect(setChartOption).toHaveBeenCalledWith(
      expect.objectContaining({
        version: "2026-09-02",
        aria: expect.objectContaining({ enabled: true }),
      }),
      true,
    );
  });

  test("renders immediately when IntersectionObserver is unavailable", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const hit = makeHit({ candles: [candle("2026-09-01", 100, 102)] });
    render(() => <PatternMiniChart hit={hit} />);
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));
    expect(initChart).toHaveBeenCalledTimes(1);
    expect(MockIntersectionObserver.instances).toHaveLength(0);
  });

  test("cleanup disconnects the observer and disposes the chart", async () => {
    const hit = makeHit({ candles: [candle("2026-09-01", 100, 102)] });
    const view = render(() => <PatternMiniChart hit={hit} />);
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));
    const io = MockIntersectionObserver.instances[0]!;
    view.unmount();
    expect(io.disconnect).toHaveBeenCalledTimes(1);
    expect(disposeChart).toHaveBeenCalledTimes(1);
  });

  test("defers ECharts init so only intersecting cards initialize", async () => {
    MockIntersectionObserver.autoIntersect = false;
    render(() => (
      <>
        <PatternMiniChart hit={makeHit({ symbol: "VISIBLE", candles: [candle("2026-09-01", 100, 102)] })} />
        <PatternMiniChart hit={makeHit({ symbol: "OFFSCREEN", candles: [candle("2026-09-01", 100, 102)] })} />
      </>
    ));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(MockIntersectionObserver.instances).toHaveLength(2);
    expect(loadEchartsSpy).not.toHaveBeenCalled();
    expect(initChart).not.toHaveBeenCalled();

    MockIntersectionObserver.instances[0]!.emit(true);
    await waitFor(() => expect(initChart).toHaveBeenCalledTimes(1));
    expect(loadEchartsSpy).toHaveBeenCalledTimes(1);
    expect(initChart).toHaveBeenCalledTimes(1);
  });

  test("memoizes the option across unrelated resize events and keeps one instance", async () => {
    const hit = makeHit({ candles: [candle("2026-09-01", 100, 102)] });
    render(() => <PatternMiniChart hit={hit} />);
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));
    expect(buildMock).toHaveBeenCalledTimes(1);
    expect(initChart).toHaveBeenCalledTimes(1);

    const chartEl = screen.getByTestId("patterns-mini-chart-IRCON-falling_wedge");
    const observer = MockResizeObserver.instances[0]!;

    // An entry for an element with no registered card handler is a no-op.
    observer.emit(document.createElement("div"), 999, 999);
    expect(resizeChart).not.toHaveBeenCalled();
    expect(buildMock).toHaveBeenCalledTimes(1);
    expect(setChartOption).toHaveBeenCalledTimes(1);
    expect(initChart).toHaveBeenCalledTimes(1);

    // A real size change resizes the existing instance, it does not rebuild.
    observer.emit(chartEl, 120, 48);
    expect(resizeChart).toHaveBeenCalledTimes(1);
    expect(buildMock).toHaveBeenCalledTimes(1);
    expect(setChartOption).toHaveBeenCalledTimes(1);
    expect(initChart).toHaveBeenCalledTimes(1);

    // Repeating the same dimensions is deduped by the card's size guard.
    observer.emit(chartEl, 120, 48);
    expect(resizeChart).toHaveBeenCalledTimes(1);
    expect(buildMock).toHaveBeenCalledTimes(1);
    expect(setChartOption).toHaveBeenCalledTimes(1);
    expect(initChart).toHaveBeenCalledTimes(1);
  });

  test("rebuilds the option on hit change without creating another instance", async () => {
    let updateHit!: (hit: PatternHitDTO) => void;
    buildMock.mockImplementation(
      (input) => ({ version: input.candles[0]?.t ?? "none" } as never),
    );
    render(() => {
      const [hit, setHit] = createSignal(makeHit({ candles: [candle("2026-09-01", 100, 102)] }));
      updateHit = setHit;
      return <PatternMiniChart hit={hit()} />;
    });
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));
    expect(buildMock).toHaveBeenCalledTimes(1);
    expect(initChart).toHaveBeenCalledTimes(1);

    updateHit(makeHit({ candles: [candle("2026-09-02", 200, 205)] }));
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(2));
    expect(buildMock).toHaveBeenCalledTimes(2);
    expect(setChartOption).toHaveBeenLastCalledWith(
      expect.objectContaining({
        version: "2026-09-02",
        aria: expect.objectContaining({ enabled: true }),
      }),
      true,
    );
    expect(initChart).toHaveBeenCalledTimes(1);
  });

  test("selection toggles never clear the painted pattern or re-init the chart", async () => {
    let setAnimate!: (value: boolean) => void;
    render(() => {
      const [animate, set] = createSignal(false);
      setAnimate = set;
      return <PatternMiniChart hit={makeHit({ candles: [candle("2026-09-01", 100, 102)] })} animate={animate()} />;
    });
    await waitFor(() => expect(setChartOption).toHaveBeenCalledTimes(1));
    expect(initChart).toHaveBeenCalledTimes(1);

    // Selecting overlays the animated layer: the pattern option stays painted
    // and the instance is untouched, so the card never loses its pattern view.
    setAnimate(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(clearChart).not.toHaveBeenCalled();
    expect(disposeChart).not.toHaveBeenCalled();
    expect(setChartOption).toHaveBeenCalledTimes(1);

    // Deselecting needs no repaint either: the same option is still on screen.
    setAnimate(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(clearChart).not.toHaveBeenCalled();
    expect(initChart).toHaveBeenCalledTimes(1);
    expect(setChartOption).toHaveBeenCalledTimes(1);
    expect(disposeChart).not.toHaveBeenCalled();
  });

  test("ignores an ECharts module that resolves after unmount", async () => {
    let resolveLoad!: (lib: unknown) => void;
    loadEchartsSpy.mockImplementation(
      () => new Promise((resolve) => { resolveLoad = resolve; }),
    );
    const hit = makeHit({ candles: [candle("2026-09-01", 100, 102)] });
    const view = render(() => <PatternMiniChart hit={hit} />);
    await waitFor(() => expect(loadEchartsSpy).toHaveBeenCalled());
    view.unmount();

    expect(MockIntersectionObserver.instances[0]!.disconnect).toHaveBeenCalledTimes(1);

    resolveLoad({ init: initChart });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(initChart).not.toHaveBeenCalled();
    expect(setChartOption).not.toHaveBeenCalled();
  });
});

describe("PatternMiniChart moving averages", () => {
  beforeEach(() => {
    animateMock.mockClear();
    staggerMock.mockClear();
    animateMock.mockImplementation(() => ({ cancel: vi.fn() }));
    staggerMock.mockImplementation((value: number) => value);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("computes MA20/50/200 over closes with warm-up bars omitted", () => {
    const candles = trendingCandles(205);
    const [ma20, ma50, ma200] = computeMovingAverages(candles);

    expect(ma20.period).toBe(20);
    expect(ma20.points[0]).toEqual({ index: 19, value: 10.5 });
    expect(ma20.points).toHaveLength(205 - 19);
    expect(ma20.points.every((point) => point.index >= 19)).toBe(true);

    expect(ma50.points[0]).toEqual({ index: 49, value: 25.5 });
    expect(ma50.points).toHaveLength(205 - 49);

    expect(ma200.points[0]).toEqual({ index: 199, value: 100.5 });
    expect(ma200.points[ma200.points.length - 1]).toEqual({ index: 204, value: 105.5 });

    // Fewer closes than the period: no warm-up placeholders, just no points.
    expect(computeMovingAverages(candles.slice(0, 19))[0].points).toEqual([]);
    expect(computeMovingAverages(candles.slice(0, 60))[2].points).toEqual([]);
  });

  test("renders no animated mini chart when the hit has no candles", async () => {
    render(() => <PatternMiniChart hit={makeHit({ candles: [] })} animate />);
    expect(
      screen.queryByTestId("patterns-mini-chart-ma-IRCON-falling_wedge"),
    ).not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(animateMock).not.toHaveBeenCalled();
    expect(staggerMock).not.toHaveBeenCalled();
  });

  test("prefers-reduced-motion renders the final MA chart without animating", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    render(() => <PatternMiniChart hit={makeHit({ candles: trendingCandles(205) })} animate />);

    expect(screen.getByTestId("patterns-mini-chart-ma-IRCON-falling_wedge")).toBeInTheDocument();
    for (const period of [20, 50, 200]) {
      expect(screen.getByTestId(`patterns-ma-${period}-IRCON-falling_wedge`)).toBeInTheDocument();
    }
    expect(animateMock).not.toHaveBeenCalled();
    const path = screen.getByTestId("patterns-ma-20-IRCON-falling_wedge");
    expect(path.getAttribute("style") ?? "").not.toContain("stroke-dashoffset");
  });

  test("MA legend is HTML text at the 12px scale, not stretched SVG text", async () => {
    render(() => <PatternMiniChart hit={makeHit({ candles: trendingCandles(205) })} animate />);

    await waitFor(() =>
      expect(screen.getByTestId("patterns-ma-legend-IRCON-falling_wedge")).toBeInTheDocument(),
    );
    const legend = screen.getByTestId("patterns-ma-legend-IRCON-falling_wedge");
    // The chart svg fills the slot with preserveAspectRatio="none"
    // (300x88 viewBox over a 144px slot), so SVG text rendered ~1.64x too
    // tall (~20px) - the legend must live outside it.
    expect(legend.closest("svg")).toBeNull();
    expect(legend.className).toContain("text-ui-micro");
    expect(legend).toHaveTextContent("MA20");
    expect(legend).toHaveTextContent("MA50");
    expect(legend).toHaveTextContent("MA200");
  });

  test("does not animate when the card is not selected", async () => {
    render(() => <PatternMiniChart hit={makeHit({ candles: trendingCandles(205) })} />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(animateMock).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId("patterns-mini-chart-ma-IRCON-falling_wedge"),
    ).not.toBeInTheDocument();
  });

  test("animates candle bodies with a stagger and draws MA paths once when selected", async () => {
    render(() => <PatternMiniChart hit={makeHit({ candles: trendingCandles(205) })} animate />);

    await waitFor(() => expect(animateMock).toHaveBeenCalled());
    const params = animateMock.mock.calls.map((call) => call[1]);

    expect(staggerMock).toHaveBeenCalled();
    // One tween per layer, all one-shot.
    expect(params.every((entry) => entry?.loop === false)).toBe(true);
    expect(params.some((entry) => entry?.strokeDashoffset === 0)).toBe(true);
    expect(params.some((entry) => entry?.scaleY != null)).toBe(true);
    // MA draw-in starts from the path length, not from zero.
    const maPath = screen.getByTestId("patterns-ma-20-IRCON-falling_wedge");
    expect(maPath.getAttribute("style") ?? "").toContain("stroke-dashoffset");
  });

  test("cancels Anime.js animations on unmount", async () => {
    const cancel = vi.fn();
    animateMock.mockImplementation(() => ({ cancel }));
    const view = render(() => (
      <PatternMiniChart hit={makeHit({ candles: trendingCandles(205) })} animate />
    ));
    await waitFor(() => expect(animateMock).toHaveBeenCalled());
    view.unmount();
    expect(cancel).toHaveBeenCalled();
    expect(cancel.mock.calls.length).toBeGreaterThanOrEqual(animateMock.mock.calls.length);
  });
});
