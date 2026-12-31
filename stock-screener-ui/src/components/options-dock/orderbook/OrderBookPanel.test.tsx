// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { Router } from "@solidjs/router";
import { UIProvider } from "@/ui";
import { SymbolDockProvider } from "@/components/common/SymbolDockProvider";
import { SymbolLink } from "@/components/common/SymbolLink";
import { useSymbolDock, type SymbolDockApi } from "@/components/common/symbolDockContext";
import type { ChartDepthResponse, DepthLevel } from "@/api/chartDepth";

const { fetchChartDepth } = vi.hoisted(() => ({ fetchChartDepth: vi.fn() }));

vi.mock("@/api/chartDepth", () => ({
  fetchChartDepth: (...args: unknown[]) => fetchChartDepth(...args),
}));

vi.mock("@/api/chartPatterns", () => ({
  fetchSymbolChart: vi.fn(),
  fetchPatternHit: vi.fn(),
}));

vi.mock("@/state/optionsDock", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/optionsDock")>();
  return { ...actual, open: vi.fn(), close: vi.fn() };
});

const AS_OF = "2026-12-31T12:39:58.486+05:30";

const BIDS: DepthLevel[] = [
  { price: 1215.7, quantity: 676, orders: 3 },
  { price: 1215.6, quantity: 1420, orders: 7 },
  { price: 1215.5, quantity: 2250, orders: 11 },
  { price: 1215.4, quantity: 3100, orders: 14 },
  { price: 1215.3, quantity: 4900, orders: 19 },
];

const ASKS: DepthLevel[] = [
  { price: 1216.0, quantity: 41, orders: 2 },
  { price: 1216.1, quantity: 880, orders: 5 },
  { price: 1216.2, quantity: 1740, orders: 9 },
  { price: 1216.3, quantity: 2600, orders: 12 },
  { price: 1216.4, quantity: 3800, orders: 16 },
];

function depthResponse(overrides: Partial<ChartDepthResponse> = {}): ChartDepthResponse {
  return {
    symbol: "RELIANCE",
    instrument_key: "NSE_EQ|INE002A01018",
    source: "upstox_v3_quotes",
    as_of: AS_OF,
    latency_seconds: null,
    delayed: false,
    delay_label: "live",
    market_state: "open",
    depth_levels: 5,
    bids: BIDS,
    asks: ASKS,
    ltp: 1216.0,
    prev_close: 1205.0,
    total_buy_quantity: 544165,
    total_sell_quantity: 623798,
    circuit_status: "none",
    cached: false,
    cache_age_seconds: 0,
    ...overrides,
  };
}

let dock: SymbolDockApi | null = null;

function DockControls() {
  dock = useSymbolDock();
  return null;
}

function renderComposed() {
  return render(() => (
    <Router
      root={() => (
        <UIProvider>
          <SymbolDockProvider>
            <SymbolLink symbol="RELIANCE" showOrderBook testId="sym-reliance" />
            <SymbolLink symbol="POWERGRID" showOrderBook testId="sym-powergrid" />
            <SymbolLink symbol="AAPL" market="nasdaq" showOrderBook testId="sym-aapl" />
            <SymbolLink symbol="NIFTY" market="nsi" showOrderBook testId="sym-nifty" />
            <DockControls />
          </SymbolDockProvider>
        </UIProvider>
      )}
    />
  ));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("chart order-book panel", () => {
  beforeEach(() => {
    fetchChartDepth.mockReset();
    (window as unknown as Record<string, unknown>).__E2E_MOCK_MARKET_OPEN__ = true;
    dock = null;
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (window as unknown as Record<string, unknown>).__E2E_MOCK_MARKET_OPEN__;
  });

  test("loaded state renders the 5-level ladder, aggregates and provenance footer", async () => {
    fetchChartDepth.mockResolvedValue(depthResponse());
    renderComposed();
    await fireEvent.click(screen.getByTestId("symbol-orderbook-RELIANCE"));

    expect(screen.getByTestId("symbol-dock")).toHaveAttribute("data-mode", "orderbook");
    await waitFor(() => expect(screen.getByTestId("chart-orderbook-ladder")).toBeVisible());
    expect(screen.getByTestId("chart-orderbook-panel")).toBeVisible();
    expect(screen.getByTestId("chart-orderbook-ltp")).toHaveTextContent("₹1,216.00");
    expect(screen.getByTestId("chart-orderbook-change")).toHaveTextContent("+0.91%");
    expect(screen.getByTestId("chart-orderbook-best-bid")).toHaveTextContent("₹1,215.70");
    expect(screen.getByTestId("chart-orderbook-best-ask")).toHaveTextContent("₹1,216.00");
    expect(screen.getByTestId("chart-orderbook-spread")).toHaveTextContent("₹0.30");
    expect(screen.getByTestId("chart-orderbook-bid-share")).toHaveTextContent("46.6%");
    expect(screen.getByTestId("book-ask-level-5")).toBeInTheDocument();
    expect(screen.getByTestId("book-bid-level-5")).toBeInTheDocument();
    expect(screen.getByTestId("book-sell-queue-caveat")).toHaveTextContent(
      "Resting sell queue (not derivative shorts)",
    );
    expect(screen.getByTestId("chart-orderbook-imbalance")).toHaveTextContent("5.44 L");
    expect(screen.getByTestId("chart-orderbook-imbalance")).toHaveTextContent("6.24 L");
    expect(screen.getByTestId("chart-orderbook-source")).toHaveTextContent("upstox_v3_quotes");
    expect(screen.getByTestId("chart-orderbook-asof")).toHaveTextContent("31 Dec, 12:39 IST");
    expect(screen.getByTestId("chart-orderbook-delay-label")).toHaveTextContent("live");
    expect(screen.getByTestId("chart-orderbook-poll")).toHaveTextContent("5s poll");

    await fireEvent.click(screen.getByTestId("chart-orderbook-close"));
    expect(screen.queryByTestId("chart-orderbook-panel")).toBeNull();
  });

  test("loading state collapses into the ladder once data arrives", async () => {
    const pending = deferred<ChartDepthResponse>();
    fetchChartDepth.mockReturnValue(pending.promise);
    renderComposed();
    await fireEvent.click(screen.getByTestId("symbol-orderbook-RELIANCE"));

    expect(screen.getByTestId("chart-orderbook-loading")).toBeVisible();
    expect(screen.queryByTestId("chart-orderbook-ladder")).toBeNull();
    pending.resolve(depthResponse());
    await waitFor(() => expect(screen.getByTestId("chart-orderbook-ladder")).toBeVisible());
    expect(screen.queryByTestId("chart-orderbook-loading")).toBeNull();
  });

  test("error state surfaces the failure and retry re-fetches", async () => {
    fetchChartDepth
      .mockRejectedValueOnce(new Error("Upstream depth unavailable"))
      .mockResolvedValueOnce(depthResponse());
    renderComposed();
    await fireEvent.click(screen.getByTestId("symbol-orderbook-RELIANCE"));

    await waitFor(() => expect(screen.getByTestId("chart-orderbook-error")).toBeVisible());
    expect(screen.getByTestId("chart-orderbook-error")).toHaveTextContent("Upstream depth unavailable");
    await fireEvent.click(screen.getByTestId("chart-orderbook-retry"));
    await waitFor(() => expect(screen.getByTestId("chart-orderbook-ladder")).toBeVisible());
    expect(fetchChartDepth).toHaveBeenCalledTimes(2);
  });

  test("empty book state is distinct from an upstream error", async () => {
    fetchChartDepth.mockResolvedValue(depthResponse({ bids: [], asks: [], total_buy_quantity: 0, total_sell_quantity: 0 }));
    renderComposed();
    await fireEvent.click(screen.getByTestId("symbol-orderbook-RELIANCE"));

    await waitFor(() => expect(screen.getByTestId("chart-orderbook-empty")).toBeVisible());
    expect(screen.queryByTestId("chart-orderbook-error")).toBeNull();
    expect(screen.queryByTestId("chart-orderbook-ladder")).toBeNull();
  });

  test("one-sided books show explicit bid and ask notes", async () => {
    fetchChartDepth.mockResolvedValue(depthResponse({ bids: [], total_buy_quantity: 0 }));
    renderComposed();
    await fireEvent.click(screen.getByTestId("symbol-orderbook-RELIANCE"));
    await waitFor(() => expect(screen.getByTestId("book-no-bids")).toBeVisible());
    expect(screen.queryByTestId("book-no-asks")).toBeNull();
    expect(screen.getByTestId("book-ask-level-5")).toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("chart-orderbook-close"));
    fetchChartDepth.mockResolvedValue(depthResponse({ asks: [], total_sell_quantity: 0 }));
    await fireEvent.click(screen.getByTestId("symbol-orderbook-RELIANCE"));
    await waitFor(() => expect(screen.getByTestId("book-no-asks")).toBeVisible());
    expect(screen.getByTestId("book-bid-level-5")).toBeInTheDocument();
  });

  test("symbol switch aborts the superseded request and ignores its late response", async () => {
    const first = deferred<ChartDepthResponse>();
    const second = deferred<ChartDepthResponse>();
    fetchChartDepth
      .mockImplementationOnce((_symbol: string, signal?: AbortSignal) => {
        signal?.addEventListener("abort", () => first.reject(new DOMException("aborted", "AbortError")));
        return first.promise;
      })
      .mockImplementationOnce(() => second.promise);
    renderComposed();

    dock?.open("RELIANCE", "orderbook");
    const firstSignal = fetchChartDepth.mock.calls[0][1] as AbortSignal;
    dock?.open("POWERGRID", "orderbook");
    expect(firstSignal.aborted).toBe(true);

    second.resolve(depthResponse({ symbol: "POWERGRID", ltp: 318.4 }));
    await waitFor(() => expect(screen.getByTestId("chart-orderbook-ltp")).toHaveTextContent("₹318.40"));
    await waitFor(() => expect(screen.queryByTestId("chart-orderbook-error")).toBeNull());
    expect(fetchChartDepth).toHaveBeenCalledTimes(2);
  });

  test("US listings and index tags never offer or render the order book", async () => {
    fetchChartDepth.mockResolvedValue(depthResponse());
    renderComposed();

    expect(screen.queryByTestId("symbol-orderbook-AAPL")).toBeNull();
    expect(screen.queryByTestId("symbol-orderbook-NIFTY")).toBeNull();
    dock?.open("AAPL", "orderbook", "nasdaq");
    dock?.open("NIFTY", "orderbook", "nsi");
    expect(screen.queryByTestId("chart-orderbook-panel")).toBeNull();
    expect(fetchChartDepth).not.toHaveBeenCalled();
  });

  test("polls at 5 s only while the market is open and the tab is visible", async () => {
    vi.useFakeTimers();
    fetchChartDepth.mockResolvedValue(depthResponse());
    renderComposed();
    await fireEvent.click(screen.getByTestId("symbol-orderbook-RELIANCE"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchChartDepth).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchChartDepth).toHaveBeenCalledTimes(2);

    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetchChartDepth).toHaveBeenCalledTimes(2);
    hidden.mockRestore();
  });
});
