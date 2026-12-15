// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import type { WatchPayload, WatchRow } from "@/types/chartPatterns";
import { WatchView, WATCH_SLOW_HINT_MS, universeLabel } from "./WatchView";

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


describe("WatchView streaming", () => {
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
      updated_at: "2026-09-30T15:30:00+05:30",
      items: [],
    } satisfies WatchPayload);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  test("renders the meta + first row before done and clears the streaming mark", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7 });
      handlers.onItem?.(makeRow("RELIANCE", 1.69, "armed"));
      await gate;
      handlers.onItem?.(makeRow("TCS", -1.25, "triggered"));
      handlers.onDone?.();
    });

    render(() => <WatchView universe="nifty500" timeframe="1D" />);

    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
    expect(screen.getByTestId("watch-stream-meta")).toHaveTextContent("Breakout");
    expect(screen.getByTestId("watch-stream-meta")).toHaveTextContent("0.7");
    expect(screen.getByTestId("watch-streaming")).toHaveTextContent("loading more…");
    expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument();
    expect(mockFetchWatch).not.toHaveBeenCalled();

    release();

    await waitFor(() => expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByTestId("watch-streaming")).not.toBeInTheDocument());
    expect(screen.getByTestId("watch-count")).toHaveTextContent("2 / 2");
  });

  test("an errored stream falls back to the non-streaming fetch", async () => {
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      handlers.onError?.(new Error("stream exploded"));
    });
    mockFetchWatch.mockResolvedValue({
      setup: "breakout",
      min_rel_volume: 0.7,
      updated_at: "2026-09-30T15:30:00+05:30",
      items: [makeRow("RELIANCE", 1.69, "armed"), makeRow("TCS", -1.25, "triggered")],
    } satisfies WatchPayload);

    render(() => <WatchView universe="nifty500" timeframe="1D" />);

    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();
    expect(mockFetchWatch).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("watch-error")).not.toBeInTheDocument();
  });

  test("stream meta updated_at drives the snapshot age label", async () => {
    const { formatSnapshotAge } = await import("./WatchView");
    const updatedAt = "2026-09-30T15:30:00+05:30";
    const nowMs = new Date("2026-09-30T15:31:10+05:30").getTime();
    expect(formatSnapshotAge(updatedAt, nowMs)).toBe("snapshot 15:30 · 1m ago");

    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      handlers.onMeta?.({
        setup: "breakout",
        min_rel_volume: 0.7,
        updated_at: updatedAt,
      });
      handlers.onItem?.(makeRow("RELIANCE", 1.69, "armed"));
      handlers.onDone?.();
    });

    render(() => <WatchView universe="nifty500" timeframe="1D" />);

    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByTestId("watch-snapshot-age")).toHaveTextContent("snapshot 15:30"),
    );
    expect(screen.getByTestId("watch-live-indicator")).toBeInTheDocument();
  });

  test("shows items/total when the stream meta carries total, keeping the streaming text", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7, total: 10 });
      handlers.onItem?.(makeRow("RELIANCE", 1.69, "armed"));
      await gate;
      handlers.onItem?.(makeRow("TCS", -1.25, "triggered"));
      handlers.onDone?.();
    });

    render(() => <WatchView universe="nifty500" timeframe="1D" />);

    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
    expect(screen.getByTestId("watch-count")).toHaveTextContent("1 / 10");
    expect(screen.getByTestId("watch-streaming")).toHaveTextContent("loading more… 1 rows");

    release();

    await waitFor(() => expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByTestId("watch-streaming")).not.toBeInTheDocument());
    expect(screen.getByTestId("watch-count")).toHaveTextContent("2 / 10");
  });

  test("falls back to filtered/items when the stream meta carries no total", async () => {
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7 });
      handlers.onItem?.(makeRow("RELIANCE", 1.69, "armed"));
      handlers.onItem?.(makeRow("TCS", -1.25, "triggered"));
      handlers.onDone?.();
    });

    render(() => <WatchView universe="nifty500" timeframe="1D" />);

    await waitFor(() => expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument());
    expect(screen.getByTestId("watch-count")).toHaveTextContent("2 / 2");

    fireEvent.input(screen.getByTestId("watch-search"), { target: { value: "rel" } });

    await waitFor(() => expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument());
    expect(screen.getByTestId("watch-count")).toHaveTextContent("1 / 2");
  });

  test("universeLabel maps known ids and falls back to the raw id", () => {
    expect(universeLabel("all_equity")).toBe("All NSE Equity");
    expect(universeLabel("all_equity_tradeable")).toBe("All NSE Tradeable Equity");
    expect(universeLabel("live")).toBe("Live Intraday");
    expect(universeLabel("nifty500")).toBe("NIFTY 500");
    expect(universeLabel("some_custom_universe")).toBe("some_custom_universe");
    expect(WATCH_SLOW_HINT_MS).toBe(8000);
  });

  test("shows the slow computing hint after WATCH_SLOW_HINT_MS while streaming with no rows, without aborting the stream", async () => {
    vi.useFakeTimers();
    try {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
        handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7 });
        await gate;
        handlers.onItem?.(makeRow("RELIANCE", 1.69, "armed"));
        handlers.onDone?.();
      });

      render(() => <WatchView universe="all_equity" timeframe="1D" />);

      await vi.advanceTimersByTimeAsync(0);
      expect(screen.getByTestId("watch-loading")).toBeInTheDocument();
      expect(screen.queryByTestId("watch-loading-hint")).not.toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(WATCH_SLOW_HINT_MS - 1);
      expect(screen.queryByTestId("watch-loading-hint")).not.toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(1);
      expect(screen.getByTestId("watch-loading-hint")).toHaveTextContent(
        "Computing the All NSE Equity screen — this can take a few seconds for All NSE Equity.",
      );
      // Still loading and still streaming — the hint did not abort anything.
      expect(screen.getByTestId("watch-loading")).toBeInTheDocument();
      expect(mockFetchWatch).not.toHaveBeenCalled();

      release();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(screen.queryByTestId("watch-loading-hint")).not.toBeInTheDocument();
      expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  test("does not show the slow hint when rows arrive before the delay", async () => {
    vi.useFakeTimers();
    try {
      mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
        handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7, total: 2 });
        handlers.onItem?.(makeRow("RELIANCE", 1.69, "armed"));
        handlers.onDone?.();
      });

      render(() => <WatchView universe="nifty500" timeframe="1D" />);

      await vi.advanceTimersByTimeAsync(WATCH_SLOW_HINT_MS + 1000);
      expect(screen.queryByTestId("watch-loading-hint")).not.toBeInTheDocument();
      expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument();
      expect(screen.getByTestId("watch-count")).toHaveTextContent("1 / 2");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("WatchView stream buffering + refresh", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchWatchSetups.mockResolvedValue([
      {
        id: "breakout",
        label: "Breakout",
        description: "Base breakout candidates",
        default_min_rel_volume: 0.7,
      },
      {
        id: "near_52w",
        label: "Near 52W high + accumulation",
        description: "Near-high accumulation candidates",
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
      updated_at: "2026-09-30T15:30:00+05:30",
      items: [],
    } satisfies WatchPayload);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  test("a background refresh keeps the previous rows until the stream is done", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let emitted = false;
    let call = 0;
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      call += 1;
      if (call === 1) {
        handlers.onMeta?.({
          setup: "breakout",
          min_rel_volume: 0.7,
          updated_at: "2026-09-30T15:30:00+05:30",
        });
        handlers.onItem?.(makeRow("OLD1", 1, "armed"));
        handlers.onItem?.(makeRow("OLD2", 2, "armed"));
        handlers.onDone?.();
        return;
      }
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7 });
      handlers.onItem?.(makeRow("NEW1", 3, "armed"));
      emitted = true;
      await gate;
      handlers.onItem?.(makeRow("NEW2", 4, "armed"));
      handlers.onDone?.();
    });

    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-OLD2")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-refresh"));
    await waitFor(() => expect(emitted).toBe(true));

    // The buffered item must not replace the snapshot mid-refresh.
    expect(screen.getByTestId("watch-row-OLD1")).toBeInTheDocument();
    expect(screen.getByTestId("watch-row-OLD2")).toBeInTheDocument();
    expect(screen.queryByTestId("watch-row-NEW1")).not.toBeInTheDocument();

    release();
    await waitFor(() => expect(screen.getByTestId("watch-row-NEW2")).toBeInTheDocument());
    expect(screen.getByTestId("watch-row-NEW1")).toBeInTheDocument();
    expect(screen.queryByTestId("watch-row-OLD1")).not.toBeInTheDocument();
    expect(screen.getByTestId("watch-count")).toHaveTextContent("2 / 2");
  });

  test("an error after one streamed item restores the previous rows, never the prefix", async () => {
    let call = 0;
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      call += 1;
      if (call === 1) {
        handlers.onMeta?.({
          setup: "breakout",
          min_rel_volume: 0.7,
          updated_at: "2026-09-30T15:30:00+05:30",
        });
        handlers.onItem?.(makeRow("OLD1", 1, "armed"));
        handlers.onItem?.(makeRow("OLD2", 2, "armed"));
        handlers.onDone?.();
        return;
      }
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7 });
      handlers.onItem?.(makeRow("NEW1", 3, "armed"));
      handlers.onError?.(new Error("stream broke"));
    });
    mockFetchWatch.mockRejectedValue(new Error("rest broke"));

    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-OLD2")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-refresh"));

    await waitFor(() =>
      expect(screen.getByTestId("watch-error")).toHaveTextContent("rest broke"),
    );
    expect(screen.getByTestId("watch-row-OLD1")).toBeInTheDocument();
    expect(screen.getByTestId("watch-row-OLD2")).toBeInTheDocument();
    expect(screen.queryByTestId("watch-row-NEW1")).not.toBeInTheDocument();
  });

  test("a foreground stream error plus REST failure clears the partial rows and the empty copy", async () => {
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7 });
      handlers.onItem?.(makeRow("NEW1", 3, "armed"));
      handlers.onError?.(new Error("stream broke"));
    });
    mockFetchWatch.mockRejectedValue(new Error("rest broke"));

    render(() => <WatchView universe="nifty500" timeframe="1D" />);

    await waitFor(() =>
      expect(screen.getByTestId("watch-error")).toHaveTextContent("rest broke"),
    );
    expect(screen.queryByTestId("watch-row-NEW1")).not.toBeInTheDocument();
    expect(screen.queryByText("No breakout candidates right now.")).not.toBeInTheDocument();
    expect(screen.queryByTestId("watch-empty")).not.toBeInTheDocument();
  });

  test("stream meta without updated_at clears a previously shown snapshot label", async () => {
    let call = 0;
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      call += 1;
      if (call === 1) {
        handlers.onMeta?.({
          setup: "breakout",
          min_rel_volume: 0.7,
          updated_at: "2026-09-30T15:30:00+05:30",
        });
        handlers.onItem?.(makeRow("OLD1", 1, "armed"));
        handlers.onDone?.();
        return;
      }
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7 });
      handlers.onItem?.(makeRow("NEW1", 3, "armed"));
      handlers.onDone?.();
    });

    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-snapshot-age")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-refresh"));
    await waitFor(() => expect(screen.getByTestId("watch-row-NEW1")).toBeInTheDocument());

    expect(screen.queryByTestId("watch-snapshot-age")).not.toBeInTheDocument();
    expect(screen.queryByTestId("watch-updated-at")).not.toBeInTheDocument();
  });

  test("Refresh is disabled while the stream is still running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7 });
      handlers.onItem?.(makeRow("RELIANCE", 1.69, "armed"));
      await gate;
      handlers.onDone?.();
    });

    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    expect(screen.getByTestId("watch-refresh")).toBeDisabled();

    release();
    await waitFor(() =>
      expect(screen.queryByTestId("watch-streaming")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("watch-refresh")).not.toBeDisabled();
  });

  test("superseding a load aborts the in-flight REST fallback signal", async () => {
    const signals: AbortSignal[] = [];
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      handlers.onError?.(new Error("stream unavailable"));
    });
    mockFetchWatch.mockImplementation((_query: unknown, signal?: AbortSignal) => {
      if (signal) signals.push(signal);
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () =>
          reject(new DOMException("Aborted", "AbortError")),
        );
      });
    });

    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(signals.length).toBeGreaterThan(0));
    const first = signals[0];
    expect(first.aborted).toBe(false);

    fireEvent.change(
      screen.getByTestId("watch-setup-select").querySelector("select") as HTMLSelectElement,
      { target: { value: "near_52w" } },
    );

    await waitFor(() => expect(first.aborted).toBe(true));
  });
});
