// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";

const chartStub = {
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
};
const echartsInit = vi.fn(() => chartStub);
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({ init: echartsInit })),
}));
vi.mock("@/api/optionsContractChart", () => ({
  fetchContractCandles: vi.fn(),
}));

import { fetchContractCandles } from "@/api/optionsContractChart";
import type { ContractCandles, ContractInterval } from "@/api/optionsContractChart";
import {
  ContractChartPanel,
  buildContractChartOption,
  type ContractChartSelection,
} from "./ContractChartPanel";

const mockedFetch = vi.mocked(fetchContractCandles);

const SELECTION: ContractChartSelection = {
  instrumentKey: "NSE_FO|123",
  symbol: "IRFC",
  expiry: "2026-11-23",
  strike: 90,
  side: "CE",
  ltp: 3.45,
  spot: 89.2,
};

function frame(interval: ContractInterval = "1m"): ContractCandles {
  return {
    instrumentKey: SELECTION.instrumentKey,
    interval,
    candles: [
      { timestamp: "2026-11-17T09:15:00+05:30", open: 3.2, high: 3.5, low: 3.1, close: 3.4, volume: 1200, oi: 4500 },
      { timestamp: "2026-11-17T09:16:00+05:30", open: 3.4, high: 3.7, low: 3.3, close: 3.6, volume: 900, oi: 4700 },
      { timestamp: "2026-11-17T09:18:00+05:30", open: 3.6, high: 3.8, low: 3.5, close: 3.7, volume: 1500, oi: 4900 },
    ],
    source: "chain10s",
    cached: false,
    emptyReason: null,
  };
}

function renderPanel(onBack = vi.fn()) {
  return {
    onBack,
    ...render(() => (
      <UIProvider>
        <ContractChartPanel selection={SELECTION} onBack={onBack} />
      </UIProvider>
    )),
  };
}

beforeEach(() => {
  mockedFetch.mockReset();
  echartsInit.mockClear();
  chartStub.setOption.mockClear();
  chartStub.dispose.mockClear();
  mockedFetch.mockImplementation(async (params) => frame(params.interval));
});

afterEach(() => {
  cleanup();
});

describe("ContractChartPanel chrome", () => {
  test("paints the contract title, LTP and spot after the first frame", async () => {
    renderPanel();

    await screen.findByTestId("contract-chart");

    expect(screen.getByTestId("contract-chart-title")).toHaveTextContent("IRFC 90 CE · 23 Nov");
    expect(screen.getByTestId("contract-chart-ltp")).toHaveTextContent("₹3.45");
    expect(screen.getByTestId("contract-chart-spot")).toHaveTextContent("89.20");
    expect(screen.getByTestId("contract-chart")).toBeInTheDocument();
  });

  test("renders the three interval labels and the OI toggle when OI is genuinely present", async () => {
    renderPanel();
    await screen.findByTestId("contract-chart");

    expect(screen.getByTestId("contract-chart-interval-1m")).toHaveTextContent("1m");
    expect(screen.getByTestId("contract-chart-interval-5m")).toHaveTextContent("5m");
    expect(screen.getByTestId("contract-chart-interval-15m")).toHaveTextContent("15m");
    expect(screen.getByTestId("contract-chart-oi")).toHaveTextContent("OI");
    expect(screen.getByTestId("contract-chart-refresh")).toHaveAttribute("aria-label", "Refresh contract chart");
  });

  test("hides the OI toggle when every candle's OI is null (decoded 0)", async () => {
    const chainCandles = frame().candles.map((candle) => ({ ...candle, volume: 0, oi: 0 }));
    mockedFetch.mockResolvedValue({ ...frame(), candles: chainCandles, source: "chain10s" });
    renderPanel();

    await screen.findByTestId("contract-chart");

    expect(screen.queryByTestId("contract-chart-oi")).toBeNull();
    expect(screen.getByTestId("contract-chart-interval-1m")).toBeInTheDocument();
    expect(screen.getByTestId("contract-chart-refresh")).toBeInTheDocument();
  });

  test("the panel exposes a region label built from the selection", async () => {
    renderPanel();
    await screen.findByTestId("contract-chart");

    expect(screen.getByTestId("contract-chart-panel")).toHaveAttribute(
      "aria-label",
      "IRFC 90 CE · 23 Nov contract chart",
    );
  });

  test("Back calls onBack exactly once", async () => {
    const onBack = vi.fn();
    renderPanel(onBack);
    await screen.findByTestId("contract-chart");

    fireEvent.click(screen.getByTestId("contract-chart-back"));

    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe("ContractChartPanel states", () => {
  test("shows the loading skeleton only before any frame arrives", async () => {
    mockedFetch.mockImplementation(() => new Promise<never>(() => {}));
    renderPanel();

    expect(screen.getByTestId("contract-chart-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("contract-chart")).toBeNull();
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("contract-chart")).toBeNull();
  });

  test("renders the empty contract message when the candle list is empty", async () => {
    mockedFetch.mockResolvedValue({ ...frame(), candles: [], emptyReason: "no_chain_data" });
    renderPanel();

    const empty = await screen.findByTestId("contract-chart-empty");

    expect(empty).toHaveTextContent("No recorded prints for this contract yet");
    expect(screen.getByTestId("contract-chart")).toBeInTheDocument();
  });

  test("renders fallback chain candles as candlesticks on a single grid, never a premium line", async () => {
    // Chain prints carry volume 0 / OI null (decoded to 0): one OHLC panel,
    // no empty volume band and no dead OI toggle.
    const chainCandles = frame().candles.map((candle) => ({ ...candle, volume: 0, oi: 0 }));
    mockedFetch.mockResolvedValue({ ...frame(), candles: chainCandles, source: "chain10s" });
    renderPanel();

    await screen.findByTestId("contract-chart");
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
    const painted = chartStub.setOption.mock.calls.at(-1)?.[0] as {
      grid: Array<Record<string, unknown>>;
      series: Array<Record<string, unknown>>;
    };
    const premium = painted.series.find((item) => item.name === "Premium");
    expect(premium?.type).toBe("candlestick");
    expect(painted.series.map((item) => item.type)).toEqual(["candlestick"]);
    expect(painted.grid).toHaveLength(1);
    expect(screen.queryByTestId("contract-chart-oi")).toBeNull();
    expect(screen.queryByTestId("contract-chart-empty")).toBeNull();
  });

  test("renders the error state and Retry refetches", async () => {
    mockedFetch
      .mockRejectedValueOnce(new Error("Upstream down"))
      .mockImplementationOnce(async (params) => frame(params.interval));
    renderPanel();

    const error = await screen.findByTestId("contract-chart-error");
    expect(error).toHaveTextContent("Upstream down");
    expect(screen.queryByTestId("contract-chart")).toBeNull();

    fireEvent.click(screen.getByTestId("contract-chart-retry"));

    await screen.findByTestId("contract-chart");
    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });

  test("keeps the previous chart dimmed while the next interval loads", async () => {
    mockedFetch.mockImplementationOnce(async () => frame("5m"));
    renderPanel();
    await screen.findByTestId("contract-chart");

    mockedFetch.mockImplementationOnce(() => new Promise<never>(() => {}));
    fireEvent.click(screen.getByTestId("contract-chart-interval-1m"));

    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("contract-chart")).toBeInTheDocument();
    expect(screen.queryByTestId("contract-chart-loading")).toBeNull();
    expect(screen.getByText("Loading 1m")).toBeInTheDocument();
  });
});

describe("ContractChartPanel fetching", () => {
  test("switching the interval issues exactly one request for that interval and aborts the old one", async () => {
    renderPanel();
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));
    await screen.findByTestId("contract-chart");

    // The 5m default aggregates the ~1 print/minute chain tape into real OHLC
    // bodies; 1m and 15m stay selectable and each switch fetches its interval.
    expect(mockedFetch.mock.calls[0][0]).toMatchObject({
      instrumentKey: SELECTION.instrumentKey,
      interval: "5m",
      days: 1,
      underlying: SELECTION.symbol,
      expiry: SELECTION.expiry,
      strike: SELECTION.strike,
      side: SELECTION.side,
    });
    expect(screen.getByTestId("contract-chart-interval-5m")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("contract-chart-interval-1m")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("contract-chart-interval-15m")).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByTestId("contract-chart-interval-1m"));

    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(2));
    expect(mockedFetch.mock.calls[1][0]).toMatchObject({
      instrumentKey: SELECTION.instrumentKey,
      interval: "1m",
      days: 1,
      underlying: SELECTION.symbol,
      expiry: SELECTION.expiry,
      strike: SELECTION.strike,
      side: SELECTION.side,
    });
    expect(screen.getByTestId("contract-chart-interval-1m")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("contract-chart-interval-5m")).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByTestId("contract-chart-interval-15m"));

    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(3));
    expect((mockedFetch.mock.calls[2][0] as { interval: string }).interval).toBe("15m");
    expect(screen.getByTestId("contract-chart-interval-15m")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("contract-chart-interval-1m")).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByTestId("contract-chart-interval-5m"));

    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(4));
    expect((mockedFetch.mock.calls[3][0] as { interval: string }).interval).toBe("5m");
    expect(screen.getByTestId("contract-chart-interval-5m")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("contract-chart-interval-15m")).toHaveAttribute("aria-pressed", "false");

    const firstInit = mockedFetch.mock.calls[0][1] as RequestInit;
    expect((firstInit.signal as AbortSignal).aborted).toBe(true);
  });

  test("the refresh control refetches the current interval", async () => {
    renderPanel();
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("contract-chart-refresh"));

    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(2));
    expect((mockedFetch.mock.calls[1][0] as { interval: string }).interval).toBe("5m");
  });

  test("unmount aborts the in-flight request", async () => {
    mockedFetch.mockImplementation(() => new Promise<never>(() => {}));
    const view = renderPanel();
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));

    view.unmount();

    const init = mockedFetch.mock.calls[0][1] as RequestInit;
    expect((init.signal as AbortSignal).aborted).toBe(true);
  });
});

describe("buildContractChartOption", () => {
  test("uses two containLabel grids, 12px time labels and premium candlesticks + volume", () => {
    const option = buildContractChartOption({ candles: frame().candles, ink: palette.CHART_MUTED, showOi: false });
    const grid = option.grid as Array<Record<string, unknown>>;
    const xAxis = option.xAxis as Array<Record<string, unknown>>;
    const series = option.series as Array<Record<string, unknown>>;

    expect(grid).toHaveLength(2);
    expect(grid.every((item) => item.containLabel === true)).toBe(true);
    expect(xAxis).toHaveLength(2);
    expect((xAxis[0].axisLabel as Record<string, unknown>).fontSize).toBe(12);
    expect((xAxis[0].axisLabel as Record<string, unknown>).color).toBe(palette.CHART_MUTED);
    expect(series.map((item) => item.type)).toEqual(["candlestick", "bar"]);
    // ECharts candlestick rows are [time, open, close, low, high].
    expect(series[0].data).toEqual([
      [Date.parse("2026-11-17T09:15:00+05:30"), 3.2, 3.4, 3.1, 3.5],
      [Date.parse("2026-11-17T09:16:00+05:30"), 3.4, 3.6, 3.3, 3.7],
      [Date.parse("2026-11-17T09:18:00+05:30"), 3.6, 3.7, 3.5, 3.8],
    ]);
    expect(series[0].itemStyle).toMatchObject({
      color: palette.POSITIVE,
      color0: palette.NEGATIVE,
      borderColor: palette.POSITIVE,
      borderColor0: palette.NEGATIVE,
    });
    expect(series[0].barMaxWidth).toBe(12);
    expect(series.map((item) => item.type)).not.toContain("line");
    expect(series[0]).not.toHaveProperty("lineStyle");
    expect(series[0]).not.toHaveProperty("areaStyle");
  });

  test("zero-volume chain candles use a single full-height candlestick grid and no volume series", () => {
    const chain = frame().candles.map((candle) => ({ ...candle, volume: 0, oi: 0 }));
    const option = buildContractChartOption({ candles: chain, ink: palette.CHART_MUTED, showOi: true });
    const grid = option.grid as Array<Record<string, unknown>>;
    const xAxis = option.xAxis as Array<Record<string, unknown>>;
    const yAxis = option.yAxis as Array<Record<string, unknown>>;
    const series = option.series as Array<Record<string, unknown>>;

    expect(grid).toHaveLength(1);
    expect(grid[0]).toMatchObject({ left: 4, top: 8, bottom: 40, containLabel: true });
    expect(xAxis).toHaveLength(1);
    expect(yAxis).toHaveLength(1);
    expect(series.map((item) => item.type)).toEqual(["candlestick"]);
    expect(series.map((item) => item.name)).toEqual(["Premium"]);
    expect(series[0].data).toEqual([
      [Date.parse("2026-11-17T09:15:00+05:30"), 3.2, 3.4, 3.1, 3.5],
      [Date.parse("2026-11-17T09:16:00+05:30"), 3.4, 3.6, 3.3, 3.7],
      [Date.parse("2026-11-17T09:18:00+05:30"), 3.6, 3.7, 3.5, 3.8],
    ]);
  });

  test("keeps the volume series and second grid when a candle carries volume", () => {
    const withVolume = frame().candles.map((candle, index) => ({
      ...candle,
      volume: index === 1 ? candle.volume : 0,
    }));
    const option = buildContractChartOption({ candles: withVolume, ink: palette.CHART_MUTED, showOi: false });
    const series = option.series as Array<Record<string, unknown>>;

    expect(option.grid).toHaveLength(2);
    expect(series.map((item) => item.type)).toEqual(["candlestick", "bar"]);
    expect(series[1]).toMatchObject({ name: "Volume", xAxisIndex: 1, yAxisIndex: 1 });
  });

  test("formats time-axis ticks as clock-only labels so neither edge clips", () => {
    const option = buildContractChartOption({ candles: frame().candles, ink: palette.CHART_MUTED, showOi: false });
    const xAxis = option.xAxis as Array<Record<string, unknown>>;
    const axisLabel = xAxis[1].axisLabel as Record<string, unknown>;
    const pointer = xAxis[1].axisPointer as { label: { formatter: (v: unknown) => string } };
    const first = Date.parse("2026-11-17T09:15:00+05:30");

    const formatter = axisLabel.formatter as (v: unknown) => string;
    expect(formatter(first)).toBe("09:15");
    expect(formatter(first)).not.toContain("Nov");
    expect(pointer.label.formatter(first)).toBe("09:15");
    expect(formatter("not-a-time")).toBe("");
  });

  test("the volume grid sits directly under the premium time axis", () => {
    const option = buildContractChartOption({ candles: frame().candles, ink: palette.CHART_MUTED, showOi: false });
    const [premium, volume] = option.grid as Array<Record<string, unknown>>;
    const premiumBottom = Number.parseFloat(premium.height as string) + 1; // 8px top ≈ 1%
    const volumeTop = Number.parseFloat(volume.top as string);

    // 78% opened a ~160px unlabeled gap after the premium ticks; the bars must
    // read against the same time reference, not a distant second plot.
    expect(volumeTop).toBeGreaterThanOrEqual(premiumBottom);
    expect(volumeTop - premiumBottom).toBeLessThan(4);
    expect(Number.parseFloat(volume.height as string)).toBeGreaterThan(25);
  });

  test("the premium grid owns sparse time ticks and drops the clipped edge labels", () => {
    const option = buildContractChartOption({ candles: frame().candles, ink: palette.CHART_MUTED, showOi: false });
    const xAxis = option.xAxis as Array<Record<string, unknown>>;
    const premium = xAxis[0].axisLabel as Record<string, unknown>;
    const volume = xAxis[1].axisLabel as Record<string, unknown>;

    expect(premium.show).not.toBe(false);
    expect(premium.hideOverlap).toBe(true);
    expect(premium.showMinLabel).toBe(false);
    expect(premium.showMaxLabel).toBe(false);
    expect(typeof premium.formatter).toBe("function");
    // No second row of labels 160px below the premium curve.
    expect(volume.show).toBe(false);
  });

  test("adds the OI line on a secondary right-hand axis only when toggled on", () => {
    const off = buildContractChartOption({ candles: frame().candles, ink: palette.CHART_MUTED, showOi: false });
    expect((off.series as unknown[]).length).toBe(2);
    expect((off.yAxis as unknown[]).length).toBe(2);

    const on = buildContractChartOption({ candles: frame().candles, ink: palette.CHART_MUTED, showOi: true });
    const series = on.series as Array<Record<string, unknown>>;
    const yAxis = on.yAxis as Array<Record<string, unknown>>;

    expect(series).toHaveLength(3);
    expect(series[2]).toMatchObject({ name: "OI", type: "line", yAxisIndex: 2 });
    expect(yAxis).toHaveLength(3);
    expect(yAxis[2]).toMatchObject({ position: "right", gridIndex: 0 });
  });

  test("does not draw a flat OI line when the contract has no published open interest", () => {
    const noOi = frame().candles.map((candle) => ({ ...candle, oi: 0 }));
    const option = buildContractChartOption({ candles: noOi, ink: palette.CHART_MUTED, showOi: true });

    expect((option.series as unknown[]).length).toBe(2);
    expect((option.yAxis as unknown[]).length).toBe(2);
  });

  test("OI overlay reindexes onto the second y-axis when the volume grid is absent", () => {
    const oiNoVolume = frame().candles.map((candle) => ({ ...candle, volume: 0 }));
    const option = buildContractChartOption({ candles: oiNoVolume, ink: palette.CHART_MUTED, showOi: true });
    const series = option.series as Array<Record<string, unknown>>;
    const yAxis = option.yAxis as Array<Record<string, unknown>>;

    expect(option.grid).toHaveLength(1);
    expect(series.map((item) => item.type)).toEqual(["candlestick", "line"]);
    expect(series[1]).toMatchObject({ name: "OI", yAxisIndex: 1 });
    expect(yAxis).toHaveLength(2);
    expect(yAxis[1]).toMatchObject({ position: "right", gridIndex: 0 });
  });
});
