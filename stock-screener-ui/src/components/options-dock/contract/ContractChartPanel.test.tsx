// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";

// The panel charts through the one lightweight-charts engine; stub it so
// happy-dom never paints a canvas, and expose what it received for assertions.
vi.mock("@/components/chart/TradingViewChart", () => ({
  TradingViewChart: (props: Record<string, unknown>) => (
    <div
      data-testid="mock-tv-chart"
      data-chart-type={String(props.chartType ?? "")}
      data-candles={JSON.stringify(props.candles ?? [])}
      data-left-offset-bars={String(props.leftOffsetBars ?? "")}
      data-right-offset-bars={String(props.rightOffsetBars ?? "")}
    />
  ),
}));
vi.mock("@/api/optionsContractChart", () => ({
  fetchContractCandles: vi.fn(),
}));

import { fetchContractCandles } from "@/api/optionsContractChart";
import type { ContractCandles, ContractInterval } from "@/api/optionsContractChart";
import {
  ContractChartPanel,
  toTradingViewCandles,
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

  test("renders the three interval labels and the refresh control, with no OI toggle", async () => {
    renderPanel();
    await screen.findByTestId("contract-chart");

    expect(screen.getByTestId("contract-chart-interval-1m")).toHaveTextContent("1m");
    expect(screen.getByTestId("contract-chart-interval-5m")).toHaveTextContent("5m");
    expect(screen.getByTestId("contract-chart-interval-15m")).toHaveTextContent("15m");
    // The TradingViewChart replacement has no OI series, so its toggle is gone
    // for good — even though this frame genuinely carries OI > 0.
    expect(screen.queryByTestId("contract-chart-oi")).toBeNull();
    expect(screen.getByTestId("contract-chart-refresh")).toHaveAttribute("aria-label", "Refresh contract chart");
  });

  test("still has no OI toggle for chain candles whose OI is null (decoded 0)", async () => {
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
    expect(screen.queryByTestId("mock-tv-chart")).toBeNull();
  });

  test("renders chain candles through TradingViewChart as candles with exact OHLC, never a line", async () => {
    // Chain prints carry volume 0 / OI null (decoded to 0): the chart engine
    // hides all-zero volume itself, and there is no OI toggle to go dead.
    const chainCandles = frame().candles.map((candle) => ({ ...candle, volume: 0, oi: 0 }));
    mockedFetch.mockResolvedValue({ ...frame(), candles: chainCandles, source: "chain10s" });
    renderPanel();

    const chart = await screen.findByTestId("mock-tv-chart");
    expect(chart).toHaveAttribute("data-chart-type", "candles");
    expect(JSON.parse(chart.getAttribute("data-candles") ?? "[]")).toEqual([
      { time: "2026-11-17T09:15:00+05:30", open: 3.2, high: 3.5, low: 3.1, close: 3.4, volume: 0 },
      { time: "2026-11-17T09:16:00+05:30", open: 3.4, high: 3.7, low: 3.3, close: 3.6, volume: 0 },
      { time: "2026-11-17T09:18:00+05:30", open: 3.6, high: 3.8, low: 3.5, close: 3.7, volume: 0 },
    ]);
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

describe("toTradingViewCandles", () => {
  test("maps timestamp and exact OHLC/volume onto the TradingViewChart candle shape", () => {
    expect(toTradingViewCandles(frame().candles)).toEqual([
      { time: "2026-11-17T09:15:00+05:30", open: 3.2, high: 3.5, low: 3.1, close: 3.4, volume: 1200 },
      { time: "2026-11-17T09:16:00+05:30", open: 3.4, high: 3.7, low: 3.3, close: 3.6, volume: 900 },
      { time: "2026-11-17T09:18:00+05:30", open: 3.6, high: 3.8, low: 3.5, close: 3.7, volume: 1500 },
    ]);
  });

  test("volume defaults to 0 when a candle carries none, and stays 0 on chain prints", () => {
    const chain = frame().candles.map((candle) => ({ ...candle, volume: 0 }));
    expect(toTradingViewCandles(chain).map((candle) => candle.volume)).toEqual([0, 0, 0]);

    const missing = [{ ...frame().candles[0], volume: undefined as unknown as number }];
    expect(toTradingViewCandles(missing)[0].volume).toBe(0);
  });

  test("maps an empty candle list to an empty chart series", () => {
    expect(toTradingViewCandles([])).toEqual([]);
  });
});
