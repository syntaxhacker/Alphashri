// @vitest-environment happy-dom
// Probe: per-tick render cost of the chart page's chart + indicator strip.
// Counts, not wall time: series.setData calls, data builds, indicator option
// recomputes and DOM mutations for (a) an unchanged tick, (b) one changed
// price, (c) an indicator toggle. Pinned numbers are the regression gate.
import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { createSignal } from "solid-js";
import { UIProvider } from "@/ui";
import type { ChartIndicators, ChartPayload, PatternHitDTO, TFSpec } from "@/types/chartPatterns";
import { fetchSymbolChart, fetchTimeframes } from "@/api/chartPatterns";
import { setupBrowserMocks } from "@/test-utils/setupBrowser";

const mocks = vi.hoisted(() => {
  const counts = {
    candleSetData: 0,
    volumeSetData: 0,
    lineSetData: 0,
    lineUpdate: 0,
    candleUpdate: 0,
    volumeUpdate: 0,
    buildPatternTVData: 0,
    availability: 0,
    activeSpecs: 0,
  };
  const makeSeries = (kind: string) => ({
    setData: vi.fn(() => {
      if (kind === "candlestick") counts.candleSetData += 1;
      else if (kind === "histogram") counts.volumeSetData += 1;
      else counts.lineSetData += 1;
    }),
    update: vi.fn(() => {
      if (kind === "candlestick") counts.candleUpdate += 1;
      else if (kind === "histogram") counts.volumeUpdate += 1;
      else counts.lineUpdate += 1;
    }),
    createPriceLine: vi.fn(() => ({ applyOptions: vi.fn() })),
    removePriceLine: vi.fn(),
    applyOptions: vi.fn(),
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
    priceScale: () => ({
      applyOptions: vi.fn(),
      getVisibleRange: () => ({ from: 0, to: 10 }),
      setVisibleRange: vi.fn(),
      setAutoScale: vi.fn(),
    }),
    priceToCoordinate: vi.fn(() => 10),
  });
  const chartApi = {
    addSeries: vi.fn((type?: { kind?: string }) => makeSeries(type?.kind ?? "line")),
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
    counts,
    chartApi,
    createChart: vi.fn(() => chartApi),
    createSeriesMarkers: vi.fn(() => ({ setMarkers: vi.fn() })),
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

vi.mock("@/components/patterns/patternTVData", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/patterns/patternTVData")>();
  return {
    ...actual,
    buildPatternTVData: (input: Parameters<typeof actual.buildPatternTVData>[0]) => {
      mocks.counts.buildPatternTVData += 1;
      return actual.buildPatternTVData(input);
    },
  };
});

vi.mock("@/config/chartIndicators", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/chartIndicators")>();
  return {
    ...actual,
    chartIndicatorAvailability: (
      ...args: Parameters<typeof actual.chartIndicatorAvailability>
    ) => {
      mocks.counts.availability += 1;
      return actual.chartIndicatorAvailability(...args);
    },
    activeChartIndicatorSpecs: (...args: Parameters<typeof actual.activeChartIndicatorSpecs>) => {
      mocks.counts.activeSpecs += 1;
      return actual.activeChartIndicatorSpecs(...args);
    },
  };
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

// Controllable live quote ("WS"): one signal the probe pushes ticks through.
const liveBox = vi.hoisted(() => ({
  setQuote: null as null | ((quote: unknown) => void),
}));
vi.mock("@/hooks/useChartLiveCandle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useChartLiveCandle")>();
  const { createSignal } = await import("solid-js");
  const [quote, setQuote] = createSignal<unknown>(null);
  liveBox.setQuote = setQuote as (quote: unknown) => void;
  return {
    ...actual,
    useChartLiveCandle: () => ({ quote, active: () => true, noLiveFeed: () => false }),
  };
});

vi.mock("@/components/patterns/PatternChartToolbar", () => ({
  PatternChartToolbar: () => <div data-testid="patterns-chart-toolbar" />,
}));

// Keep the probe off the network: the implied-move readout is not under test.
vi.mock("@/hooks/useImpliedMove", () => ({
  useImpliedMove: () => ({ data: () => null, loading: () => false }),
}));

import ChartView from "./ChartView";
import { PatternFullscreenView } from "@/components/patterns/PatternFullscreenView";
import { resetChartIndicatorPrefs } from "@/state/chartIndicators";

const TIMEFRAMES: TFSpec[] = [
  { id: "1D", label: "1D" },
  { id: "1h", label: "1h" },
] as TFSpec[];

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

// The last bar is today's IST session so a tick patches it in place instead of
// rolling a new daily bucket.
const TODAY_IST = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(
  new Date(),
);
const CANDLES = [
  { t: "2026-09-25T00:00:00+05:30", o: 100, h: 105, l: 99, c: 104, v: 1000 },
  { t: TODAY_IST, o: 104, h: 113, l: 103, c: 112, v: 1200 },
];

function indicators(): ChartIndicators {
  return {
    aligned: "candles",
    timeframe: "1D",
    session: TODAY_IST,
    partial_last: false,
    series: [
      { id: "sma20", values: [101, 108] },
      { id: "sma50", values: [100, 107] },
      { id: "bbUpper", values: [106, 115] },
      { id: "bbMiddle", values: [103, 110] },
      { id: "bbLower", values: [100, 105] },
    ],
    crosses: [],
  };
}

function chartPayload(overrides: Partial<ChartPayload> = {}): ChartPayload {
  return {
    symbol: "TEST",
    timeframe: "1D",
    candles: CANDLES,
    indicators: indicators(),
    overlays: [],
    hits: [HIT],
    ...overrides,
  } as ChartPayload;
}

function renderPage() {
  const history = createMemoryHistory();
  history.set({ value: "/chart/TEST" });
  return render(() => (
    <UIProvider>
      <MemoryRouter history={history}>
        <Route path="/chart/:symbol?" component={ChartView} />
      </MemoryRouter>
    </UIProvider>
  ));
}

/** DOM mutation records (attribute/text/child writes) since the last reset. */
function watchDom() {
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => records.push(...batch));
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  return {
    take: async () => {
      await Promise.resolve();
      const count = records.length;
      records.length = 0;
      return count;
    },
    stop: () => observer.disconnect(),
  };
}

describe("chart + indicator strip render probe", () => {
  beforeEach(() => {
    setupBrowserMocks();
    vi.clearAllMocks();
    window.localStorage.clear();
    resetChartIndicatorPrefs();
    for (const key of Object.keys(mocks.counts) as Array<keyof typeof mocks.counts>) {
      mocks.counts[key] = 0;
    }
    liveBox.setQuote?.(null);
    vi.mocked(fetchTimeframes).mockResolvedValue(TIMEFRAMES);
    vi.mocked(fetchSymbolChart).mockResolvedValue(chartPayload());
  });

  interface Row {
    buildPatternTVData: number;
    candleSetData: number;
    candleUpdate: number;
    volumeSetData: number;
    volumeUpdate: number;
    lineSetData: number;
    lineUpdate: number;
    availability: number;
    activeSpecs: number;
    domWrites: number;
  }
  const FIELDS = [
    "buildPatternTVData",
    "candleSetData",
    "candleUpdate",
    "volumeSetData",
    "volumeUpdate",
    "lineSetData",
    "lineUpdate",
    "availability",
    "activeSpecs",
  ] as const;
  type Field = (typeof FIELDS)[number];

  /** Snapshot counters per labelled batch, with the DOM writes in between. */
  function capture(dom: ReturnType<typeof watchDom>) {
    const baseline = {} as Record<Field, number>;
    const rows = new Map<string, Row>();
    const reset = () => {
      for (const field of FIELDS) baseline[field] = mocks.counts[field];
    };
    const batch = async (label: string) => {
      const domWrites = await dom.take();
      const row = { domWrites } as Row;
      for (const field of FIELDS) {
        row[field] = mocks.counts[field] - baseline[field];
        baseline[field] = mocks.counts[field];
      }
      rows.set(label, row);
    };
    const log = () =>
      // eslint-disable-next-line no-console
      console.log(
        `[PROBE]\n${[...rows.entries()].map(([label, row]) => JSON.stringify({ label, ...row })).join("\n")}`,
      );
    return { reset, batch, rows, log };
  }

  it("counts per-tick work: unchanged tick, changed price, indicator toggle", async () => {
    const dom = watchDom();
    renderPage();
    await waitFor(() => expect(mocks.createChart).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.counts.candleSetData).toBeGreaterThan(0));
    // Open the indicator dock before the tick batches so each batch counts
    // only the tick/toggle work, not the popover mount.
    fireEvent.click(screen.getByTestId("patterns-chart-indicators-trigger"));
    await screen.findByTestId("patterns-chart-indicators-popover");
    const { rows, batch, reset, log } = capture(dom);
    reset();
    await dom.take();

    // 112 is the last bar's close: a re-sent tick with the same price.
    liveBox.setQuote?.({
      symbol: "TEST",
      ltp: 112,
      changePct: 7.69,
      asOf: null,
      delayLabel: "TV delayed",
    });
    await batch("unchanged tick");
    liveBox.setQuote?.({
      symbol: "TEST",
      ltp: 114,
      changePct: 9.6,
      asOf: null,
      delayLabel: "TV delayed",
    });
    await batch("one changed price");
    fireEvent.click(screen.getByTestId("chart-indicator-sma20"));
    await batch("toggle SMA20");
    fireEvent.click(screen.getByTestId("chart-indicator-sma50"));
    await batch("toggle SMA50");
    dom.stop();
    log();

    // Unchanged tick: nothing downstream may repaint.
    expect(rows.get("unchanged tick")).toMatchObject({
      buildPatternTVData: 0,
      candleSetData: 0,
      candleUpdate: 0,
      availability: 0,
    });
    // One changed price: the chart updates the tail bar in place, never the
    // whole series, and the indicator rows keep their context.
    expect(rows.get("one changed price")).toMatchObject({
      buildPatternTVData: 1,
      candleSetData: 0,
      candleUpdate: 1,
      volumeSetData: 0,
      volumeUpdate: 1,
      availability: 0,
    });
    // Indicator toggle: no chart data work, only the menu/trigger repaint.
    expect(rows.get("toggle SMA20")).toMatchObject({
      buildPatternTVData: 0,
      candleSetData: 0,
      candleUpdate: 0,
    });
    expect(rows.get("toggle SMA50")).toMatchObject({
      buildPatternTVData: 0,
      candleSetData: 0,
      candleUpdate: 0,
    });
  });

  it("counts docked-panel work on a live-price tick and an indicator toggle", async () => {
    const dom = watchDom();
    const [livePrice, setLivePrice] = createSignal<number | null>(null);
    const [liveChange, setLiveChange] = createSignal<number | null>(null);
    render(() => (
      <UIProvider>
        <PatternFullscreenView
          opened
          docked
          symbol="TEST"
          hit={HIT}
          candles={CANDLES}
          indicators={indicators()}
          timeframe="1D"
          timeframes={TIMEFRAMES}
          onClose={() => {}}
          onTimeframeChange={() => {}}
          livePrice={livePrice()}
          liveChange={liveChange()}
          marketOpen
        />
      </UIProvider>
    ));
    await waitFor(() => expect(mocks.createChart).toHaveBeenCalled());
    await waitFor(() => expect(mocks.counts.candleSetData).toBeGreaterThan(0));
    fireEvent.click(screen.getByTestId("patterns-chart-indicators-trigger"));
    await screen.findByTestId("patterns-chart-indicators-popover");
    const { rows, batch, reset, log } = capture(dom);
    reset();
    await dom.take();

    setLivePrice(112);
    setLiveChange(7.69);
    await batch("dock re-sent price");
    setLivePrice(114);
    setLiveChange(9.6);
    await batch("dock one changed price");
    fireEvent.click(screen.getByTestId("chart-indicator-sma20"));
    await batch("dock toggle SMA20");
    dom.stop();
    log();

    // A quote tick reaches only the LTP line: no chart data, no series paint,
    // no indicator-context rebuild.
    expect(rows.get("dock re-sent price")).toMatchObject({
      buildPatternTVData: 0,
      candleSetData: 0,
      availability: 0,
    });
    expect(rows.get("dock one changed price")).toMatchObject({
      buildPatternTVData: 0,
      candleSetData: 0,
      availability: 0,
    });
    expect(rows.get("dock toggle SMA20")).toMatchObject({
      buildPatternTVData: 0,
      candleSetData: 0,
    });
  });
});
