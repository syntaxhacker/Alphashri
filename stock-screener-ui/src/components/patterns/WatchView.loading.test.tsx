// @vitest-environment happy-dom
/**
 * Watch loading-state audit: one loader at a time during a background refresh,
 * no stream total left behind after a failed stream, and the painted
 * snapshot's timestamp kept when a refresh fails.
 */
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import type { WatchRow } from "@/types/chartPatterns";
import { WatchView } from "./WatchView";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

const mockFetchWatchSetups = vi.fn();
const mockFetchWatch = vi.fn();
const mockFetchMarketStatus = vi.fn();
const mockStreamWatch = vi.fn();
vi.mock("@/api/chartPatterns", () => ({
  fetchWatchSetups: (...args: unknown[]) => mockFetchWatchSetups(...args),
  fetchWatch: (...args: unknown[]) => mockFetchWatch(...args),
  fetchMarketStatus: (...args: unknown[]) => mockFetchMarketStatus(...args),
  streamWatch: (...args: unknown[]) => mockStreamWatch(...args),
}));

function makeRow(symbol: string, pct: number, state: WatchRow["state"]): WatchRow {
  return {
    symbol,
    setup_id: "breakout",
    trigger_level: 3000,
    invalidate_level: 2800,
    base_days: 90,
    range_pct: 8.5,
    confidence: 78,
    status: "forming",
    end_date: "2026-09-30",
    ltp: 2950,
    rel_volume: 2.1,
    vol_adj: 2.35,
    pct_to_trigger: pct,
    state,
  };
}

const UPDATED_AT = "2026-09-30T15:30:00+05:30";

describe("WatchView loading states", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchWatchSetups.mockResolvedValue([
      {
        id: "breakout",
        label: "Breakout",
        description: "Base breakout candidates",
        default_min_rel_volume: 0.7,
      },
    ]);
    mockFetchMarketStatus.mockResolvedValue({
      open: true,
      holiday: false,
      now_ist: "2026-09-30T10:00:00+05:30",
      reason: "open",
    });
    mockFetchWatch.mockResolvedValue({
      setup: "breakout",
      min_rel_volume: 0.7,
      updated_at: UPDATED_AT,
      items: [],
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  test("a background refresh shows one loader: Refreshing…, not loading more…", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let call = 0;
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      call += 1;
      if (call === 1) {
        handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7, updated_at: UPDATED_AT });
        handlers.onItem?.(makeRow("OLD1", 1, "armed"));
        handlers.onDone?.();
        return;
      }
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7 });
      handlers.onItem?.(makeRow("NEW1", 2, "armed"));
      await gate;
      handlers.onDone?.();
    });

    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-OLD1")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-refresh"));
    await waitFor(() => expect(screen.getByTestId("watch-refreshing")).toBeInTheDocument());
    // The old snapshot is still painted and rows are buffered, so the
    // append-flavoured "loading more…" must not double up with it.
    expect(screen.queryByTestId("watch-streaming")).not.toBeInTheDocument();

    release();
    await waitFor(() => expect(screen.getByTestId("watch-row-NEW1")).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByTestId("watch-refreshing")).not.toBeInTheDocument());
    expect(screen.queryByTestId("watch-streaming")).not.toBeInTheDocument();
  });

  test("a failed stream clears its total before the REST snapshot paints", async () => {
    let call = 0;
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      call += 1;
      if (call === 1) {
        handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7 });
        handlers.onItem?.(makeRow("OLD1", 1, "armed"));
        handlers.onDone?.();
        return;
      }
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7, total: 10 });
      handlers.onItem?.(makeRow("PARTIAL", 2, "armed"));
      handlers.onError?.(new Error("stream broke"));
    });
    mockFetchWatch.mockResolvedValue({
      setup: "breakout",
      min_rel_volume: 0.7,
      updated_at: UPDATED_AT,
      items: [makeRow("RELIANCE", 1, "armed"), makeRow("TCS", 2, "armed")],
    });

    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-OLD1")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-refresh"));
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    // The REST snapshot is complete; the dead stream's total must be gone.
    expect(screen.getByTestId("watch-count")).toHaveTextContent("2 / 2");
    expect(screen.getByTestId("watch-count")).not.toHaveTextContent("/ 10");
  });

  test("a failed background refresh keeps the painted snapshot's timestamp", async () => {
    let call = 0;
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      call += 1;
      if (call === 1) {
        handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7, updated_at: UPDATED_AT });
        handlers.onItem?.(makeRow("OLD1", 1, "armed"));
        handlers.onDone?.();
        return;
      }
      handlers.onError?.(new Error("stream broke"));
    });
    mockFetchWatch.mockRejectedValue(new Error("rest broke"));

    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-updated-at")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-refresh"));
    await waitFor(() =>
      expect(screen.getByTestId("watch-error")).toHaveTextContent("rest broke"),
    );

    // The previous snapshot is restored on failure, so its stamp must be too.
    expect(screen.getByTestId("watch-row-OLD1")).toBeInTheDocument();
    expect(screen.getByTestId("watch-updated-at")).toHaveTextContent(UPDATED_AT);
  });

  test("both errors announce through one alert containing both messages", async () => {
    mockFetchWatchSetups.mockRejectedValue(new Error("setups unavailable"));
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      handlers.onError?.(new Error("stream broke"));
    });
    mockFetchWatch.mockRejectedValue(new Error("watch exploded"));

    render(() => <WatchView universe="nifty500" timeframe="1D" />);

    await waitFor(() =>
      expect(screen.getByTestId("watch-setups-error")).toHaveTextContent("setups unavailable"),
    );
    await waitFor(() =>
      expect(screen.getByTestId("watch-error")).toHaveTextContent("watch exploded"),
    );

    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent("setups unavailable");
    expect(alerts[0]).toHaveTextContent("watch exploded");
  });

  test("the watch error offers Retry and recovers the panel", async () => {
    let call = 0;
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      call += 1;
      if (call === 1) {
        handlers.onError?.(new Error("stream broke"));
        return;
      }
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7, updated_at: UPDATED_AT });
      handlers.onItem?.(makeRow("RELIANCE", 1, "armed"));
      handlers.onDone?.();
    });
    mockFetchWatch
      .mockRejectedValueOnce(new Error("rest broke"))
      .mockResolvedValue({
        setup: "breakout",
        min_rel_volume: 0.7,
        updated_at: UPDATED_AT,
        items: [makeRow("RELIANCE", 1, "armed")],
      });

    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-error")).toHaveTextContent("rest broke"));
    // No setup failure: the alert's action belongs to the watch load.
    expect(screen.queryByTestId("watch-setups-error")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("watch-error-retry"));

    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
    expect(screen.queryByTestId("watch-error")).not.toBeInTheDocument();
  });

  test("a setups-only failure has no watch Retry action to click", async () => {
    mockFetchWatchSetups.mockRejectedValue(new Error("setups unavailable"));

    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() =>
      expect(screen.getByTestId("watch-setups-error")).toHaveTextContent("setups unavailable"),
    );
    expect(screen.queryByTestId("watch-error-retry")).not.toBeInTheDocument();
  });

  test("the loading panel is a single polite status", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      await gate;
      handlers.onDone?.();
    });

    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-loading")).toBeInTheDocument());

    const panel = screen.getByTestId("watch-loading");
    expect(panel).toHaveAttribute("role", "status");
    expect(panel).toHaveAttribute("aria-live", "polite");
    // Exactly one polite live region: the panel itself. (The test double's
    // Loader also carries role=status; the real Loader is a progressbar.)
    expect(document.querySelectorAll('[aria-live="polite"]')).toHaveLength(1);

    release();
    await waitFor(() => expect(screen.queryByTestId("watch-loading")).not.toBeInTheDocument());
  });
});
