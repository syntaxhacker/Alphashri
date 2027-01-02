// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { TickMarkType } from "lightweight-charts";
import { toEpochSeconds } from "@/utils/chart/time";

const mocks = vi.hoisted(() => ({
  createChart: vi.fn(),
  addSeries: vi.fn(),
  applyOptions: vi.fn(),
  remove: vi.fn(),
  fitContent: vi.fn(),
  timeScaleApplyOptions: vi.fn(),
  getVisibleLogicalRange: vi.fn(),
  setVisibleLogicalRange: vi.fn(),
  candleSetData: vi.fn(),
  lineSetData: vi.fn(),
  priceToCoordinate: vi.fn(() => 100),
  resizeCallback: null as ResizeObserverCallback | null,
  observe: vi.fn(),
  disconnect: vi.fn(),
}));

vi.mock("lightweight-charts", () => ({
  createChart: mocks.createChart,
  addSeries: mocks.addSeries,
  CandlestickSeries: "candlestick",
  LineSeries: "line",
  LineStyle: { Solid: 0 },
  TickMarkType: { Year: 0, Month: 1, DayOfMonth: 2, Time: 3, TimeWithSeconds: 4 },
}));

import { AdminPatternChart, type AdminPatternChartProps } from "./AdminPatternChart";

const candles = Array.from({ length: 4 }, (_, index) => {
  const open = 100 + index * 10;
  return {
    t: new Date(Date.UTC(2026, 0, 1, 4, index)).toISOString(),
    open,
    high: open + 5,
    low: open - 5,
    close: open + 2,
  };
});

function renderChart(extra: Partial<AdminPatternChartProps> = {}) {
  return render(() => (
    <AdminPatternChart
      candles={candles}
      symbol="NIFTY"
      tf="1m"
      {...extra}
    />
  ));
}

function realCandles(count: number, start: string, stepMinutes: number) {
  const startMs = toEpochSeconds(start) * 1000;
  return Array.from({ length: count }, (_, index) => {
    const open = 25000 + index;
    return {
      t: new Date(startMs + index * stepMinutes * 60_000).toISOString(),
      open,
      high: open + 5,
      low: open - 5,
      close: open + 2,
    };
  });
}

const TIMEFRAME_CASES = [
  { tf: "1m", count: 60, minutes: 1 },
  { tf: "3m", count: 60, minutes: 3 },
  { tf: "5m", count: 60, minutes: 5 },
  { tf: "10m", count: 60, minutes: 10 },
  { tf: "15m", count: 60, minutes: 15 },
  { tf: "30m", count: 60, minutes: 30 },
  { tf: "1h", count: 60, minutes: 60 },
  { tf: "2h", count: 60, minutes: 120 },
  { tf: "3h", count: 60, minutes: 180 },
  { tf: "4h", count: 41, minutes: 240 },
  { tf: "1D", count: 20, minutes: 1440 },
  { tf: "1W", count: 4, minutes: 10080 },
  { tf: "1M", count: 0, minutes: 43200 },
] as const;

const MARKER_LEVELS = [
  { label: "TGT 1R", value: 140 },
  { label: "ENTRY", value: 120 },
  { label: "NECKLINE", value: 110 },
  { label: "STOP", value: 100 },
];

function mockPlotViewport() {
  const implementation = mocks.createChart.getMockImplementation()!;
  mocks.createChart.mockImplementationOnce((container: HTMLDivElement) => {
    Object.defineProperty(container, "clientWidth", { configurable: true, value: 1148 });
    Object.defineProperty(container, "clientHeight", {
      configurable: true,
      get: () => {
        const row = container.parentElement as HTMLElement;
        const minimum = Number.parseFloat(row.style.minHeight);
        return Number.isFinite(minimum) ? minimum - 28 : 34;
      },
    });
    return implementation(container);
  });
}

function markerTops(root: HTMLElement): number[] {
  return Array.from(root.querySelectorAll<HTMLElement>(".absolute.right-4"))
    .map((element) => Number.parseFloat(element.style.top))
    .sort((a, b) => a - b);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resizeCallback = null;
  mocks.priceToCoordinate.mockImplementation(() => 100);
  mocks.getVisibleLogicalRange.mockReturnValue({ from: 0, to: 3 });
  const timeScale = {
    fitContent: mocks.fitContent,
    applyOptions: mocks.timeScaleApplyOptions,
    getVisibleRange: vi.fn(() => null),
    getVisibleLogicalRange: mocks.getVisibleLogicalRange,
    setVisibleLogicalRange: mocks.setVisibleLogicalRange,
  };
  mocks.createChart.mockImplementation(() => ({
    addSeries: mocks.addSeries,
    applyOptions: mocks.applyOptions,
    remove: mocks.remove,
    timeScale: () => timeScale,
  }));
  mocks.addSeries.mockImplementation((kind: unknown) =>
    kind === "candlestick"
      ? { setData: mocks.candleSetData, priceToCoordinate: mocks.priceToCoordinate }
      : { setData: mocks.lineSetData },
  );
  class ResizeObserverMock {
    constructor(callback: ResizeObserverCallback) {
      mocks.resizeCallback = callback;
    }
    observe = mocks.observe;
    disconnect = mocks.disconnect;
  }
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AdminPatternChart", () => {
  it("clips candles and shape points only at an explicit causal cutoff", async () => {
    renderChart({
      decisionTs: candles[0]!.t,
      until: candles[1]!.t,
      shape: {
        l: 0, b1: 1, p: 2, b2: 3, r: 3,
        l_y: 100, b1_y: 110, p_y: 120, b2_y: 130, r_y: 130,
      },
    });

    await waitFor(() => expect(mocks.candleSetData).toHaveBeenCalled());
    const candleData = mocks.candleSetData.mock.calls.at(-1)![0] as Array<{ time: number }>;
    expect(candleData.map((point) => point.time)).toEqual([
      toEpochSeconds(candles[0]!.t),
      toEpochSeconds(candles[1]!.t),
    ]);
    const lineData = mocks.lineSetData.mock.calls.at(-1)![0] as Array<{ time: number }>;
    expect(lineData.map((point) => point.time)).toEqual([
      toEpochSeconds(candles[0]!.t),
      toEpochSeconds(candles[1]!.t),
    ]);
  });

  it.each([
    {
      name: "catalog",
      count: 60,
      start: "2027-01-01T10:40:00+05:30",
      firstHit: "2026-12-03T11:05:00+05:30",
      shape: { l: 0, b1: 0, p: 1, b2: 3, r: 7, l_y: 25261.6, b1_y: 25261.6, p_y: 25294.45, b2_y: 25254.8, r_y: 25297.2 },
      level: { label: "ENTRY", value: 25297.2 },
    },
    {
      name: "Telegram",
      count: 43,
      start: "2027-01-01T12:05:00+05:30",
      firstHit: "2026-12-31T13:54:00+05:30",
      shape: { l: 17, b1: 17, p: 22, b2: 38, r: 40, l_y: 25332.75, b1_y: 25332.75, p_y: 25223.4, b2_y: 25316.35, r_y: 25292.8 },
      level: { label: "ENTRY", value: 25292.8 },
    },
  ])("keeps the returned $name series when the first hit predates its candles", async (fixture) => {
    const series = realCandles(fixture.count, fixture.start, 5);
    renderChart({
      candles: series,
      tf: "5m",
      decisionTs: fixture.firstHit,
      shape: fixture.shape,
      levels: [fixture.level],
    });

    await waitFor(() => expect(mocks.candleSetData).toHaveBeenCalled());
    const candleData = mocks.candleSetData.mock.calls.at(-1)![0] as Array<{ time: number }>;
    expect(candleData).toHaveLength(fixture.count);
    expect(candleData[0]!.time).toBe(toEpochSeconds(series[0]!.t));
    expect(candleData.at(-1)!.time).toBe(toEpochSeconds(series.at(-1)!.t));
    expect(mocks.lineSetData).toHaveBeenCalled();
    expect(screen.getByTestId("admin-params-chart")).toHaveTextContent(`${fixture.level.value.toFixed(2)}`);
  });

  it("accepts only explicit full-size target labels and rejects generic or partial targets", async () => {
    renderChart({
      levels: [
        { label: "ENTRY", value: 110 },
        { label: "STOP", value: 105 },
        { label: "TGT 1R", value: 120 },
        { label: "TGT 1R (1:2)", value: 130 },
        { label: "TGT", value: 140 },
        { label: "TARGET", value: 150 },
        { label: "TARGET 1R", value: 160 },
        { label: "tgt 0.5 r", value: 115 },
        { label: "TGT 1.50R", value: 125 },
      ],
    });

    expect(await screen.findByText(/ENTRY 110\.00/)).toBeInTheDocument();
    expect(screen.getByText(/STOP 105\.00/)).toBeInTheDocument();
    expect(screen.getByText(/TGT 1R 120\.00/)).toBeInTheDocument();
    expect(screen.getByText(/TGT 1R \(1:2\) 130\.00/)).toBeInTheDocument();
    expect(screen.queryByText(/TGT 140\.00/)).not.toBeInTheDocument();
    expect(screen.queryByText(/TARGET 150\.00/)).not.toBeInTheDocument();
    expect(screen.queryByText(/TARGET 1R 160\.00/)).not.toBeInTheDocument();
    expect(screen.queryByText(/0\.5 r/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/1\.50R/)).not.toBeInTheDocument();
  });

  it("fills its flex parent instead of imposing a fixed chart height", () => {
    renderChart();

    const root = screen.getByTestId("admin-params-chart");
    expect(root).toHaveClass("h-full", "min-h-0", "flex-1");
    expect(root.style.height).toBe("");
  });

  it("delegates resizing to the chart autoSize contract without invented dimensions", () => {
    renderChart();

    const options = mocks.createChart.mock.calls[0]![1] as Record<string, unknown>;
    expect(options.autoSize).toBe(true);
    expect(options.width).toBe(0);
    expect(options.height).toBe(0);
  });

  it("shows an inline error when the chart cannot initialize", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.createChart.mockImplementationOnce(() => {
      throw new Error("canvas unavailable");
    });
    renderChart();

    expect(await screen.findByTestId("admin-params-chart-error")).toHaveTextContent(
      "Chart could not be initialized",
    );
  });

  it("uses compact tick types and a data-bounded multi-day range", () => {
    const multiDay = Array.from({ length: 8 }, (_, index) => ({
      ...candles[index % candles.length]!,
      t: new Date(Date.UTC(2026, 11, 3, 2, 30) + index * 4 * 60 * 60_000).toISOString(),
    }));
    renderChart({ candles: multiDay, tf: "4h" });

    const options = mocks.createChart.mock.calls[0]![1] as any;
    const epoch = toEpochSeconds(multiDay[0]!.t);
    const dayLabel = options.timeScale.tickMarkFormatter(epoch, TickMarkType.DayOfMonth, "en-IN");
    const monthLabel = options.timeScale.tickMarkFormatter(epoch, TickMarkType.Month, "en-IN");
    const timeLabel = options.timeScale.tickMarkFormatter(epoch, TickMarkType.Time, "en-IN");
    expect(dayLabel).toBe("03 Dec");
    expect(monthLabel).toBe("Dec 2026");
    expect(timeLabel).toBe("08:00");
    expect(dayLabel.length).toBeLessThanOrEqual(8);
    expect(monthLabel.length).toBeLessThanOrEqual(8);
    expect(timeLabel.length).toBeLessThanOrEqual(8);
    expect(mocks.setVisibleLogicalRange).toHaveBeenCalledWith({ from: 0, to: 7 });
    expect(mocks.fitContent).not.toHaveBeenCalled();
    expect(options.localization.timeFormatter(epoch)).toMatch(/ IST$/);
  });

  it("names the chart region, hides redundant canvases, and keeps full-range keyboard panning bounded", () => {
    const implementation = mocks.createChart.getMockImplementation()!;
    mocks.createChart.mockImplementationOnce((container: HTMLDivElement) => {
      container.appendChild(document.createElement("canvas"));
      return implementation(container);
    });
    renderChart({ decisionTs: candles[0]!.t });

    const root = screen.getByTestId("admin-params-chart");
    expect(root).toHaveAttribute("role", "region");
    expect(root).toHaveAttribute("aria-label", expect.stringContaining("NIFTY"));
    expect(root).toHaveAttribute("tabindex", "0");
    const descriptionId = root.getAttribute("aria-describedby");
    expect(descriptionId).toBeTruthy();
    expect(document.getElementById(descriptionId!)?.textContent).toContain("OHLC");
    const canvas = root.querySelector("canvas")!;
    expect(canvas).toHaveAttribute("aria-hidden", "true");
    expect(canvas).toHaveAttribute("role", "presentation");
    expect(canvas).toHaveAttribute("tabindex", "-1");

    mocks.setVisibleLogicalRange.mockClear();
    const right = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    root.dispatchEvent(right);
    expect(mocks.setVisibleLogicalRange).not.toHaveBeenCalled();
    expect(right.defaultPrevented).toBe(true);
    const left = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
    root.dispatchEvent(left);
    expect(mocks.setVisibleLogicalRange).not.toHaveBeenCalled();
    expect(left.defaultPrevented).toBe(true);
  });

  it("pans a zoomed range in both directions without crossing either data bound", () => {
    renderChart();
    const root = screen.getByTestId("admin-params-chart");
    mocks.setVisibleLogicalRange.mockClear();

    mocks.getVisibleLogicalRange.mockReturnValue({ from: 1, to: 2 });
    fireEvent.keyDown(root, { key: "ArrowRight" });
    expect(mocks.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 2, to: 3 });
    fireEvent.keyDown(root, { key: "ArrowLeft" });
    expect(mocks.setVisibleLogicalRange).toHaveBeenLastCalledWith({ from: 0, to: 1 });

    mocks.setVisibleLogicalRange.mockClear();
    mocks.getVisibleLogicalRange.mockReturnValue({ from: 2, to: 3 });
    fireEvent.keyDown(root, { key: "ArrowRight" });
    expect(mocks.setVisibleLogicalRange).not.toHaveBeenCalled();
    mocks.getVisibleLogicalRange.mockReturnValue({ from: 0, to: 1 });
    fireEvent.keyDown(root, { key: "ArrowLeft" });
    expect(mocks.setVisibleLogicalRange).not.toHaveBeenCalled();
  });

  it("provides a textual OHLC direction, shape, and levels alternative", () => {
    const directional = candles.map((candle, index) => ({
      ...candle,
      close: index === 1 ? candle.open - 2 : candle.close,
    }));
    renderChart({
      candles: directional,
      shape: {
        l: 0, b1: 1, p: 2, b2: 3, r: 3,
        l_y: 100, b1_y: 110, p_y: 120, b2_y: 130, r_y: 130,
      },
      levels: [
        { label: "ENTRY", value: 110 },
        { label: "TGT 1R (1:2)", value: 130 },
      ],
    });

    const alternative = screen.getByTestId("admin-params-chart-text-alternative");
    expect(alternative).toHaveTextContent("Direction");
    expect(alternative).toHaveTextContent("up");
    expect(alternative).toHaveTextContent("down");
    expect(alternative).toHaveTextContent("B1");
    expect(alternative).toHaveTextContent("ENTRY = 110.00");
    expect(alternative).toHaveTextContent("TGT 1R (1:2) = 130.00");
  });

  it("shows the effective cutoff, full IST candle range, and displayed sample count", () => {
    renderChart({ decisionTs: candles[1]!.t, until: candles[2]!.t });

    const root = screen.getByTestId("admin-params-chart");
    expect(root).toHaveTextContent("Cutoff: 01 Jan 2026, 09:32:00 IST");
    expect(root).toHaveTextContent("01 Jan 2026, 09:30:00 IST");
    expect(root).toHaveTextContent("01 Jan 2026, 09:32:00 IST");
    expect(root).toHaveTextContent("3 samples");
  });

  it("separates all four marker labels by at least 20px at the readable minimum", () => {
    mockPlotViewport();
    renderChart({ tf: "5m", levels: MARKER_LEVELS });

    const tops = markerTops(screen.getByTestId("admin-params-chart"));
    expect(tops).toHaveLength(4);
    for (let index = 1; index < tops.length; index += 1) {
      expect(tops[index]! - tops[index - 1]!).toBeGreaterThanOrEqual(20);
    }
  });

  it.each(TIMEFRAME_CASES)("reserves a readable plot and marker capacity for $tf", (fixture) => {
    mockPlotViewport();
    const series = realCandles(fixture.count, "2027-01-01T10:40:00+05:30", fixture.minutes);
    renderChart({ candles: series, tf: fixture.tf, levels: fixture.count > 0 ? MARKER_LEVELS : [] });

    if (fixture.count === 0) {
      expect(screen.getByText("No candles available for this pattern.")).toBeInTheDocument();
      expect(mocks.createChart).not.toHaveBeenCalled();
      return;
    }
    const root = screen.getByTestId("admin-params-chart");
    const plotRow = screen.getByTestId("admin-params-chart-plot-row");
    const host = root.querySelector<HTMLElement>(".h-full.min-w-0.flex-1")!;
    const rootMinimum = Number.parseFloat(root.style.minHeight);
    const plotMinimum = Number.parseFloat(plotRow.style.minHeight);
    expect(rootMinimum).toBeGreaterThanOrEqual(280);
    expect(plotMinimum).toBeGreaterThanOrEqual(208);
    expect(plotMinimum - 28).toBeGreaterThanOrEqual(180);
    expect(plotMinimum - 28).toBeGreaterThanOrEqual(MARKER_LEVELS.length * 20);
    expect(host.clientHeight).toBeGreaterThanOrEqual(180);
  });

  it("keeps plot height and root containment when the text alternative opens and closes", () => {
    mockPlotViewport();
    renderChart({
      candles: realCandles(60, "2027-01-01T10:40:00+05:30", 5),
      tf: "5m",
      levels: MARKER_LEVELS,
    });
    const root = screen.getByTestId("admin-params-chart");
    const alternative = screen.getByTestId("admin-params-chart-text-alternative") as HTMLDetailsElement;
    const plotRow = screen.getByTestId("admin-params-chart-plot-row");
    const host = root.querySelector<HTMLElement>(".h-full.min-w-0.flex-1")!;
    expect(alternative.parentElement).not.toBe(root);
    const initialHostHeight = host.clientHeight;
    const initialPlotMinimum = plotRow.style.minHeight;
    expect(initialHostHeight).toBeGreaterThanOrEqual(180);
    const rootHeight = () => Number.parseFloat(root.style.minHeight) || 138;
    Object.defineProperty(root, "clientHeight", { configurable: true, get: rootHeight });
    Object.defineProperty(root, "scrollHeight", {
      configurable: true,
      get: () => root.contains(alternative) && alternative.open ? 235 : rootHeight(),
    });
    const resize = () => (mocks.resizeCallback as any)?.([], {});

    alternative.open = true;
    fireEvent(alternative, new Event("toggle"));
    resize();
    expect(host.clientHeight).toBe(initialHostHeight);
    expect(plotRow.style.minHeight).toBe(initialPlotMinimum);
    expect(root.clientHeight).toBe(root.scrollHeight);

    alternative.open = false;
    fireEvent(alternative, new Event("toggle"));
    resize();
    expect(host.clientHeight).toBe(initialHostHeight);
    expect(plotRow.style.minHeight).toBe(initialPlotMinimum);
    expect(root.clientHeight).toBe(root.scrollHeight);
  });

  it.each(TIMEFRAME_CASES)("uses bounded ranges, separated candles, and useful width for $tf", (fixture) => {
    mockPlotViewport();
    const series = realCandles(fixture.count, "2027-01-01T10:40:00+05:30", fixture.minutes);
    renderChart({ candles: series, tf: fixture.tf });

    if (fixture.count === 0) {
      expect(screen.getByText("No candles available for this pattern.")).toBeInTheDocument();
      expect(mocks.createChart).not.toHaveBeenCalled();
      expect(mocks.setVisibleLogicalRange).not.toHaveBeenCalled();
      return;
    }
    const range = mocks.setVisibleLogicalRange.mock.calls.at(-1)![0];
    expect(range).toEqual({ from: 0, to: fixture.count - 1 });
    expect(mocks.fitContent).not.toHaveBeenCalled();
    const options = mocks.timeScaleApplyOptions.mock.calls.at(-1)![0];
    expect(options.rightOffset).toBe(0);
    expect(options.fixLeftEdge).toBe(true);
    expect(options.fixRightEdge).toBe(true);
    expect(options.maxBarSpacing).toBeGreaterThanOrEqual(1148 / fixture.count);
    const spacing = options.barSpacing as number;
    expect(spacing).toBeCloseTo(1148 / fixture.count, 5);
    expect(spacing).toBeGreaterThanOrEqual(2);
    const coordinate = (index: number) =>
      1148 - ((fixture.count - 1 - index + 0.5) * spacing) - 1;
    const first = coordinate(0);
    const last = coordinate(fixture.count - 1);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(last).toBeLessThanOrEqual(1148);
    expect(last - first).toBeGreaterThanOrEqual(1148 * 0.7);
  });

  it("withholds post-cutoff shape decisions and levels from plot and text alternative", async () => {
    renderChart({
      decisionTs: candles[3]!.t,
      until: candles[1]!.t,
      shape: {
        l: 0, b1: 1, p: 2, b2: 3, r: 3,
        l_y: 100, b1_y: 110, p_y: 120, b2_y: 130, r_y: 130,
      },
      levels: [
        { label: "ENTRY", value: 130 },
        { label: "STOP", value: 120 },
      ],
    });

    await waitFor(() => expect(mocks.candleSetData).toHaveBeenCalled());
    const root = screen.getByTestId("admin-params-chart");
    const alternative = screen.getByTestId("admin-params-chart-text-alternative");
    expect(alternative).not.toHaveTextContent("ENTRY = 130.00");
    expect(alternative).not.toHaveTextContent("STOP = 120.00");
    expect(root).not.toHaveTextContent("Shape decision:");
    expect(root).not.toHaveTextContent("ENTRY 130.00");
    expect(root).not.toHaveTextContent("STOP 120.00");
    expect(root).not.toHaveTextContent("09:33:00 IST");

    const candleData = mocks.candleSetData.mock.calls.at(-1)![0] as Array<{ time: number }>;
    expect(candleData.map((point) => point.time)).toEqual([
      toEpochSeconds(candles[0]!.t),
      toEpochSeconds(candles[1]!.t),
    ]);
  });
});
