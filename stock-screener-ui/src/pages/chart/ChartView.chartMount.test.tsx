// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { UIProvider } from "@/ui";
import type { ChartPayload, PatternHitDTO, TFSpec } from "@/types/chartPatterns";
import { fetchSymbolChart, fetchTimeframes } from "@/api/chartPatterns";
import { setupBrowserMocks } from "@/test-utils/setupBrowser";

/*
 * Chart lifecycle: ChartView must keep one lightweight-charts instance alive
 * across timeframe switches. The body is stubbed to the real chart component
 * (only its canvas engine is mocked), so `createChart` counts actual mounts.
 */
const mocks = vi.hoisted(() => {
  const makeSeries = () => ({
    setData: vi.fn(),
    createPriceLine: vi.fn(() => ({ applyOptions: vi.fn() })),
    removePriceLine: vi.fn(),
    applyOptions: vi.fn(),
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
    priceScale: () => ({
      applyOptions: vi.fn(),
      getVisibleRange: () => ({ from: 95, to: 115 }),
      setVisibleRange: vi.fn(),
      setAutoScale: vi.fn(),
    }),
    priceToCoordinate: vi.fn(() => 10),
  });
  const chartApi = {
    addSeries: vi.fn(() => makeSeries()),
    removeSeries: vi.fn(),
    applyOptions: vi.fn(),
    remove: vi.fn(),
    timeScale: () => ({
      fitContent: vi.fn(),
      setVisibleLogicalRange: vi.fn(),
      width: () => 300,
      height: () => 24,
      options: () => ({ rightOffset: 12, barSpacing: 5 }),
      getVisibleLogicalRange: () => null,
      subscribeVisibleLogicalRangeChange: vi.fn(),
      unsubscribeVisibleLogicalRangeChange: vi.fn(),
    }),
    panes: () => [],
  };
  return {
    chartApi,
    createChart: vi.fn(() => chartApi),
    createSeriesMarkers: vi.fn(() => ({ setMarkers: vi.fn() })),
    buildPatternTVData: vi.fn(),
    CandlestickSeries: { kind: "candlestick" },
    HistogramSeries: { kind: "histogram" },
    LineSeries: { kind: "line" },
  };
});

vi.mock("lightweight-charts", () => ({
  ColorType: { Solid: "solid" },
  CandlestickSeries: mocks.CandlestickSeries,
  HistogramSeries: mocks.HistogramSeries,
  LineSeries: mocks.LineSeries,
  LineStyle: { Solid: 0, Dashed: 2, Dotted: 1 },
  TickMarkType: { Year: 0, Month: 1, DayOfMonth: 2, Time: 3, TimeWithSeconds: 4 },
  createChart: mocks.createChart,
  createSeriesMarkers: mocks.createSeriesMarkers,
}));

// Count real data builds while keeping the production builder behaviour.
vi.mock("@/components/patterns/patternTVData", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/components/patterns/patternTVData")>();
  mocks.buildPatternTVData.mockImplementation(actual.buildPatternTVData);
  return { ...actual, buildPatternTVData: mocks.buildPatternTVData };
});

vi.mock("@/api/chartPatterns", () => ({
  fetchSymbolChart: vi.fn(),
  fetchTimeframes: vi.fn(),
  fetchPatternHit: vi.fn(),
}));

vi.mock("@/api/levels", () => ({
  fetchLevelBook: vi.fn(async () => null),
  fetchWeek52Range: vi.fn(async () => null),
}));

vi.mock("@/components/patterns/PatternChartBody", async () => {
  const { PatternTradingViewChart } = await import(
    "@/components/patterns/PatternTradingViewChart"
  );
  return {
    PatternChartBody: (props: any) => (
      <PatternTradingViewChart
        hit={props.hit}
        candles={props.candles}
        overlays={props.overlays}
        indicators={props.indicators}
        srZones={props.srZones}
        timeframe={props.timeframe}
        market={props.market}
        symbol={props.symbol}
      />
    ),
  };
});

vi.mock("@/components/patterns/PatternChartToolbar", () => ({
  PatternChartToolbar: (props: any) => (
    <div data-testid="patterns-chart-toolbar">
      {props.onTimeframeChange && (
        <select
          data-testid="chart-timeframe-select"
          aria-label="Timeframe"
          value={props.timeframe}
          onChange={(e) => props.onTimeframeChange(e.currentTarget.value)}
        >
          {(props.timeframes ?? []).map((tf: any) => (
            <option value={tf.id}>{tf.label || tf.id}</option>
          ))}
        </select>
      )}
    </div>
  ),
}));

import ChartView from "./ChartView";

const TIMEFRAMES: TFSpec[] = [
  { id: "1D", label: "1D" },
  { id: "1W", label: "1W" },
  { id: "1h", label: "1h" },
  { id: "15m", label: "15m" },
] as TFSpec[];

function chartPayload(overrides: Partial<ChartPayload> = {}): ChartPayload {
  return {
    symbol: "TEST",
    timeframe: "1D",
    candles: [
      { t: "2026-09-25T00:00:00+05:30", o: 100, h: 105, l: 99, c: 104, v: 1000 },
      { t: "2026-09-26T00:00:00+05:30", o: 104, h: 113, l: 103, c: 112, v: 1200 },
    ],
    overlays: [],
    hits: [],
    ...overrides,
  };
}

// A stored hit keeps the loader on its single stored-first request; without
// one the page falls back to a live detection call and paints twice.
const HIT = {
  id: 1,
  symbol: "TEST",
  timeframe: "1D",
  pattern_id: "falling_wedge",
  pattern_name: "Falling Wedge",
  family: "reversal",
  direction: "bullish",
  status: "confirmed",
  quality: "strong",
  confidence: 78,
  start_date: "2026-04-26",
  end_date: "2026-09-26",
  trendlines: [],
  pivots: [],
} as PatternHitDTO;

function renderPage(initial = "/chart/TEST") {
  const history = createMemoryHistory();
  history.set({ value: initial });
  return render(() => (
    <UIProvider>
      <MemoryRouter history={history}>
        <Route path="/chart/:symbol?" component={ChartView} />
      </MemoryRouter>
    </UIProvider>
  ));
}

describe("ChartView chart lifecycle", () => {
  beforeEach(() => {
    setupBrowserMocks();
    // clearAllMocks keeps the createChart implementation; resetAllMocks would
    // drop it and every mount would return undefined.
    vi.clearAllMocks();
    vi.mocked(fetchTimeframes).mockResolvedValue(TIMEFRAMES);
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload());
  });

  it("creates the chart once across N timeframe switches", async () => {
    renderPage();
    await waitFor(() => expect(mocks.createChart).toHaveBeenCalledTimes(1));

    for (const tf of ["1W", "1h", "15m", "1D"]) {
      fireEvent.change(screen.getByTestId("chart-timeframe-select"), {
        target: { value: tf },
      });
      await waitFor(() =>
        expect(fetchSymbolChart).toHaveBeenCalledWith("TEST", tf, expect.any(Object)),
      );
      // The frame actually painted before switching again.
      await waitFor(() =>
        expect(screen.getByTestId("chart-view")).toHaveAttribute(
          "data-candle-timeframe",
          tf,
        ),
      );
    }

    expect(mocks.createChart).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("patterns-tv-chart")).toBeInTheDocument();
  });

  it("keeps one chart instance and adds no data build across fullscreen open/close", async () => {
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload({ hits: [HIT] }));
    renderPage();
    await waitFor(() => expect(mocks.createChart).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.buildPatternTVData).toHaveBeenCalledTimes(1));

    const chartNode = screen.getByTestId("patterns-tv-chart");
    const builds = mocks.buildPatternTVData.mock.calls.length;
    expect(builds).toBe(1);

    fireEvent.click(screen.getByTestId("chart-expand"));
    expect(screen.getByTestId("patterns-fullscreen-modal")).toBeInTheDocument();
    expect(mocks.createChart).toHaveBeenCalledTimes(1);
    expect(mocks.buildPatternTVData).toHaveBeenCalledTimes(builds);
    expect(screen.getByTestId("patterns-tv-chart")).toBe(chartNode);

    fireEvent.click(screen.getByTestId("patterns-fullscreen-modal-close"));
    expect(screen.queryByTestId("patterns-fullscreen-modal")).toBeNull();
    expect(mocks.createChart).toHaveBeenCalledTimes(1);
    expect(mocks.buildPatternTVData).toHaveBeenCalledTimes(builds);
    expect(screen.getByTestId("patterns-tv-chart")).toBe(chartNode);
  });
});
