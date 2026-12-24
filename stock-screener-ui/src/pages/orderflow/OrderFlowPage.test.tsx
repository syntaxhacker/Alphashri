// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { OrderFlowPage } from "./OrderFlowPage";
import { hitTest, type FootprintHit } from "./footprintModel";
import {
  sampleOrderFlowPayload,
  sampleOrderFlowStatus,
} from "@/test-utils/orderflowFixtures";

vi.mock("./OrderFlowCandleChart", () => ({
  OrderFlowCandleChart: () => <div data-testid="orderflow-candle-chart-stub" />,
}));

vi.mock("@/api/orderflow", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/orderflow")>();
  return {
    ...actual,
    getOrderFlowStatus: vi.fn(),
    getOrderFlowSession: vi.fn(),
    startOrderFlow: vi.fn(),
    stopOrderFlow: vi.fn(),
  };
});

vi.mock("./footprintModel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./footprintModel")>();
  return {
    ...actual,
    hitTest: vi.fn((layout, model, x, y) =>
      actual.hitTest(layout as never, model as never, x, y),
    ),
  };
});

const {
  mockFetchBrokerHealth,
  mockAddNotification,
} = vi.hoisted(() => ({
  mockFetchBrokerHealth: vi.fn(),
  mockAddNotification: vi.fn(),
}));

vi.mock("./brokerHealth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./brokerHealth")>();
  return {
    ...actual,
    fetchBrokerHealth: (broker: string) => mockFetchBrokerHealth(broker),
  };
});

vi.mock("@/state/store/notificationsSlice", () => ({
  addNotification: (...args: any[]) => mockAddNotification(...args),
}));

import {
  getOrderFlowSession,
  getOrderFlowStatus,
  startOrderFlow,
  stopOrderFlow,
  type OrderFlowStatus,
} from "@/api/orderflow";

const mockedStatus = vi.mocked(getOrderFlowStatus);
const mockedSession = vi.mocked(getOrderFlowSession);
const mockedStart = vi.mocked(startOrderFlow);
const mockedStop = vi.mocked(stopOrderFlow);

beforeEach(() => {
  vi.clearAllMocks();
  mockedStatus.mockResolvedValue(sampleOrderFlowStatus() as never);
  mockedSession.mockResolvedValue({
    live: false,
    session: null,
    symbol: "NIFTY-FUT",
    reason: "no_session",
    market_open: true,
    capabilities: { depth_levels: 5, has_order_counts: true, prints: true, side_inferred: true },
  });
  mockedStart.mockResolvedValue({ started: true });
  mockedStop.mockResolvedValue({ stopped: true });
  mockFetchBrokerHealth.mockResolvedValue({
    connected: true,
    broker: "fyers",
    expires_at: null,
    expires_in_hours: null,
    source: null,
  });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("OrderFlowPage", () => {
  test("shows the idle state and starts a Fyers recorder", async () => {
    render(() => <OrderFlowPage />);
    expect(await screen.findByTestId("orderflow-empty")).toBeInTheDocument();
    expect(screen.getByText("Recorder idle")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("orderflow-start"));
    await waitFor(() => expect(mockedStart).toHaveBeenCalledWith({
      underlying: "NIFTY",
      feed: "fyers",
    }));
  });

  test("renders the footprint and session stats when data exists", async () => {
    mockedStatus.mockResolvedValue(sampleOrderFlowStatus({ running: true }) as never);
    mockedSession.mockResolvedValue(sampleOrderFlowPayload() as never);

    render(() => <OrderFlowPage />);

    expect(await screen.findByTestId("orderflow-footprint-canvas")).toBeInTheDocument();
    expect(screen.getByTestId("orderflow-stat-last")).toHaveTextContent("25,750.50");
    expect(screen.getByTestId("orderflow-stat-delta")).toHaveTextContent("+120");
    expect(screen.getByTestId("orderflow-stat-feed")).toHaveTextContent("5-level book");
    expect(screen.getByText(/Side is inferred from the touch/)).toBeInTheDocument();
    expect(screen.getByText("BIG ORDERS")).toBeInTheDocument();
    expect(screen.getByText("RESTING WALLS")).toBeInTheDocument();
    expect(screen.getByTestId("orderflow-stats-table")).toBeInTheDocument();
    expect(screen.getByText("POC")).toBeInTheDocument();
  });

  test("exposes the unknown-side share from the loaded session", async () => {
    mockedStatus.mockResolvedValue(sampleOrderFlowStatus({ running: true }) as never);
    mockedSession.mockResolvedValue(sampleOrderFlowPayload() as never);

    render(() => <OrderFlowPage />);
    await screen.findByTestId("orderflow-footprint-canvas");
    expect(screen.getByTestId("orderflow-unknown-side")).toHaveTextContent(
      "4.0% unknown side",
    );
  });

  test("hides the unknown-side disclosure when there is no session", async () => {
    render(() => <OrderFlowPage />);
    expect(await screen.findByTestId("orderflow-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("orderflow-unknown-side")).not.toBeInTheDocument();
  });

  test("shows no day-change reading instead of a fabricated flat day", async () => {
    render(() => <OrderFlowPage />);
    await screen.findByTestId("orderflow-empty");
    const change = screen.getByTestId("orderflow-stat-change");
    expect(change).toHaveTextContent("—");
    expect(change).not.toHaveTextContent("+0.00%");
  });

  test("prints a real day change when the session carries one", async () => {
    mockedStatus.mockResolvedValue(sampleOrderFlowStatus({ running: true }) as never);
    mockedSession.mockResolvedValue(sampleOrderFlowPayload() as never);
    render(() => <OrderFlowPage />);
    await screen.findByTestId("orderflow-footprint-canvas");
    expect(screen.getByTestId("orderflow-stat-change")).toHaveTextContent("+0.20%");
  });

  test("shows Checking… on the start button while broker status is pending", async () => {
    let resolveStatus!: (value: OrderFlowStatus) => void;
    const statusPromise = new Promise<OrderFlowStatus>((resolve) => {
      resolveStatus = resolve;
    });
    mockedStatus.mockReturnValue(statusPromise as never);
    mockedSession.mockResolvedValue(
      {
        live: false,
        session: null,
        symbol: "NIFTY-FUT",
        reason: "no_session",
        market_open: true,
        capabilities: {
          depth_levels: 5,
          has_order_counts: true,
          prints: true,
          side_inferred: true,
        },
      } as never,
    );
    render(() => <OrderFlowPage />);

    const start = screen.getByTestId("orderflow-start");
    expect(start).toHaveTextContent("Checking…");
    expect(start).toBeDisabled();

    resolveStatus(sampleOrderFlowStatus({ market_open: true }));
    await waitFor(() =>
      expect(screen.getByTestId("orderflow-start")).toHaveTextContent("Start recorder"),
    );
    expect(screen.getByTestId("orderflow-start")).toBeEnabled();
  });

  test("stops a running recorder", async () => {
    mockedStatus.mockResolvedValue(sampleOrderFlowStatus({ running: true }) as never);
    mockedSession.mockResolvedValue(sampleOrderFlowPayload() as never);
    render(() => <OrderFlowPage />);
    await screen.findByTestId("orderflow-stop");
    fireEvent.click(screen.getByTestId("orderflow-stop"));
    await waitFor(() => expect(mockedStop).toHaveBeenCalled());
  });

  test("switches to the native pan/zoom candle view without losing the footprint", async () => {
    mockedSession.mockResolvedValue(sampleOrderFlowPayload() as never);
    render(() => <OrderFlowPage />);
    await screen.findByTestId("orderflow-footprint-canvas");
    fireEvent.click(screen.getByText("Candles"));
    expect(await screen.findByTestId("orderflow-candle-chart-stub")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Footprint"));
    expect(await screen.findByTestId("orderflow-footprint-canvas")).toBeInTheDocument();
  });

  test("surfaces a request error instead of an empty success", async () => {
    mockedStatus.mockRejectedValue(new Error("broker session expired"));
    mockedSession.mockRejectedValue(new Error("broker session expired"));
    render(() => <OrderFlowPage />);
    expect(await screen.findByTestId("orderflow-error")).toHaveTextContent("broker session expired");
    // The failed fetch still offers a retry instead of a dead end.
    expect(screen.getByTestId("orderflow-refresh")).toBeInTheDocument();
  });

  test("describes a non-Error rejection instead of rendering [object Object]", async () => {
    mockedStatus.mockRejectedValue({ detail: "broker session expired" });
    mockedSession.mockRejectedValue({ detail: "broker session expired" });
    render(() => <OrderFlowPage />);

    const alert = await screen.findByTestId("orderflow-error");
    expect(alert).toHaveTextContent("broker session expired");
    expect(alert).not.toHaveTextContent("[object Object]");
  });

  test("retries an initial-load failure from the error band", async () => {
    mockedStatus
      .mockRejectedValueOnce(new Error("upstream down"))
      .mockResolvedValue(sampleOrderFlowStatus() as never);
    mockedSession.mockRejectedValueOnce(new Error("upstream down")).mockResolvedValue({
      live: false,
      session: null,
      symbol: "NIFTY-FUT",
      reason: "no_session",
      market_open: true,
      capabilities: { depth_levels: 5, has_order_counts: true, prints: true, side_inferred: true },
    } as never);
    render(() => <OrderFlowPage />);

    await screen.findByTestId("orderflow-error");
    fireEvent.click(screen.getByTestId("orderflow-retry"));
    await waitFor(() => expect(mockedSession).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId("orderflow-error")).not.toBeInTheDocument());
  });

  test("legend distinguishes buy prints from sell prints", async () => {
    mockedSession.mockResolvedValue(sampleOrderFlowPayload() as never);
    render(() => <OrderFlowPage />);
    await screen.findByTestId("orderflow-footprint-canvas");

    expect(screen.getByText("Buy print")).toBeInTheDocument();
    expect(screen.getByText("Sell print")).toBeInTheDocument();
    // The old single swatch only showed the buy ink.
    expect(screen.queryByText("Print")).not.toBeInTheDocument();
  });

  test("shows candle legend only in candles view", async () => {
    mockedSession.mockResolvedValue(sampleOrderFlowPayload() as never);
    render(() => <OrderFlowPage />);
    await screen.findByTestId("orderflow-footprint-canvas");
    expect(screen.queryByText("Candle up")).not.toBeInTheDocument();
    expect(screen.queryByText("Candle down")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Candles"));
    expect(await screen.findByTestId("orderflow-candle-chart-stub")).toBeInTheDocument();
    expect(screen.getByText("Candle up")).toBeInTheDocument();
    expect(screen.getByText("Candle down")).toBeInTheDocument();
  });

  test("labels a closed market honestly", async () => {
    mockedStatus.mockResolvedValue(sampleOrderFlowStatus({ market_open: false }) as never);
    mockedSession.mockResolvedValue({
      live: false,
      session: null,
      symbol: "NIFTY-FUT",
      reason: "no_session",
      market_open: false,
      capabilities: { depth_levels: 5, has_order_counts: true, prints: true, side_inferred: true },
    });
    render(() => <OrderFlowPage />);
    const empty = await screen.findByTestId("orderflow-empty");
    expect(empty).toHaveTextContent("Market closed");
    expect(empty).toHaveTextContent(/Start the recorder during market hours/);
  });

  test("canvas is an labelled img with a help text and a polite cell readout", async () => {
    mockedStatus.mockResolvedValue(sampleOrderFlowStatus({ running: true }) as never);
    mockedSession.mockResolvedValue(sampleOrderFlowPayload() as never);

    render(() => <OrderFlowPage />);
    const canvas = await screen.findByTestId("orderflow-footprint-canvas");

    expect(canvas).toHaveAttribute("role", "img");
    expect(canvas).toHaveAttribute("aria-roledescription", "interactive footprint chart");
    expect(canvas).toHaveAttribute("aria-describedby", "orderflow-canvas-help");

    const help = screen.getByTestId("orderflow-canvas-help");
    expect(help).toHaveClass("sr-only");
    expect(help).toHaveTextContent(
      "Side inferred from best bid/ask · grey = unknown side · imbalance rails 2.5× diagonal / 4% floor / 3-stack · amber POC dot per bar · 70% value area. Tap a cell to read it. Keyboard: Tab to focus, arrows pan, +/- zoom, 0 reset, Shift+arrows inspect a cell.",
    );

    const readout = screen.getByTestId("orderflow-cell-readout");
    expect(readout).toHaveTextContent("");

    fireEvent.focus(canvas);
    // Parks on the last (only aggregated) column at the POC row.
    expect(readout).toHaveTextContent(
      /09:15 · 25,750\.00 · buy 100 · sell 60 · unknown 20 · book 09:15:00/,
    );

    // Shift+Arrow moves the cell cursor one row and the polite channel updates.
    fireEvent.keyDown(canvas, { key: "ArrowDown", shiftKey: true });
    expect(readout).toHaveTextContent(
      /09:15 · 25,749\.95 · buy — · sell — · unknown — · book 09:15:00/,
    );

    // Shift+arrows inspect without panning; plain arrows and Escape are untouched.
    fireEvent.keyDown(canvas, { key: "Escape" });
    expect(readout).toHaveTextContent("");
  });

  test("tapping a cell without dragging selects it and updates the readout", async () => {
    mockedStatus.mockResolvedValue(sampleOrderFlowStatus({ running: true }) as never);
    mockedSession.mockResolvedValue(sampleOrderFlowPayload() as never);

    render(() => <OrderFlowPage />);
    const canvas = await screen.findByTestId("orderflow-footprint-canvas");
    const readout = screen.getByTestId("orderflow-cell-readout");
    expect(readout).toHaveTextContent("");

    // A press/release at the same point never moves the drag, so endPan
    // converts the tap to a selectAt hit. hitTest is layout-dependent (the
    // zero-size jsdom canvas stretches the time axis), so stub the single
    // hit-test call and assert the tap wired through to the readout.
    vi.mocked(hitTest).mockImplementationOnce(() =>
      ({ column: { label: "09:16" } as never, price: 25750.5, cell: null, t: 1 } as FootprintHit),
    );
    fireEvent.pointerDown(canvas, { pointerId: 9, clientX: 12, clientY: 22 });
    fireEvent.pointerUp(canvas, { pointerId: 9, clientX: 12, clientY: 22 });

    expect(readout).toHaveTextContent("09:16");
  });

  test("a pan that moves does not select a cell on release", async () => {
    mockedStatus.mockResolvedValue(sampleOrderFlowStatus({ running: true }) as never);
    mockedSession.mockResolvedValue(sampleOrderFlowPayload() as never);

    render(() => <OrderFlowPage />);
    const canvas = await screen.findByTestId("orderflow-footprint-canvas");
    const readout = screen.getByTestId("orderflow-cell-readout");
    expect(readout).toHaveTextContent("");

    fireEvent.pointerDown(canvas, { pointerId: 9, clientX: 10, clientY: 20 });
    fireEvent.pointerMove(canvas, { pointerId: 9, clientX: 20, clientY: 20 });
    fireEvent.pointerUp(canvas, { pointerId: 9, clientX: 20, clientY: 20 });

    expect(readout).toHaveTextContent("");
  });

  test("disconnected Fyers health shows the primary alert and inline hint, without a toast", async () => {
    mockFetchBrokerHealth.mockResolvedValue({
      connected: false,
      broker: "fyers",
      expires_at: "2026-12-04T06:00:00+05:30",
      expires_in_hours: 0,
      source: "upstream",
    });
    render(() => <OrderFlowPage />);

    await waitFor(() =>
      expect(screen.getByTestId("orderflow-broker-alert")).toHaveTextContent(
        "Fyers token expired or missing. Reconnect Fyers in Settings → Brokers, then start the recorder.",
      ),
    );
    expect(screen.getByTestId("orderflow-stat-feed")).toHaveTextContent(
      "token expired/missing · reconnect",
    );
    // Two surfaces only: the primary alert and the inline feed hint.
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  test("repeated broker-health polls keep one alert and never toast", async () => {
    vi.useFakeTimers();
    mockFetchBrokerHealth.mockResolvedValue({
      connected: false,
      broker: "fyers",
      expires_at: "2026-12-04T06:00:00+05:30",
      expires_in_hours: 0,
      source: "upstream",
    });
    render(() => <OrderFlowPage />);
    await vi.advanceTimersByTimeAsync(0);
    expect(mockFetchBrokerHealth).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId("orderflow-broker-alert")).toHaveLength(1);
    expect(mockAddNotification).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockFetchBrokerHealth).toHaveBeenCalledTimes(3);
    expect(screen.getAllByTestId("orderflow-broker-alert")).toHaveLength(1);
    expect(mockAddNotification).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  test("start failure with a token message produces the friendly toast once", async () => {
    mockedStart.mockRejectedValue(new Error("token expired"));
    render(() => <OrderFlowPage />);
    await waitFor(() => expect(screen.getByTestId("orderflow-start")).toBeEnabled());

    fireEvent.click(screen.getByTestId("orderflow-start"));
    await waitFor(() => expect(mockAddNotification).toHaveBeenCalledTimes(1));
    expect(mockAddNotification).toHaveBeenCalledWith({
      type: "error",
      message:
        "Fyers token expired or missing. Reconnect Fyers in Settings → Brokers, then start the recorder.",
      duration: 15000,
    });

    // The same failing start is deduped; a second click does not re-toast.
    fireEvent.click(screen.getByTestId("orderflow-start"));
    await Promise.resolve();
    expect(mockAddNotification).toHaveBeenCalledTimes(1);
  });

  test("healthy broker health does not toast and shows the token-valid hint", async () => {
    render(() => <OrderFlowPage />);
    await waitFor(() => expect(screen.getByTestId("orderflow-stat-feed")).toHaveTextContent("token valid · 5-level book"));
    expect(mockAddNotification).toHaveBeenCalledTimes(0);
  });
});
