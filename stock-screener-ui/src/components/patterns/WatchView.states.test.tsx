// @vitest-environment happy-dom
/**
 * Watch tab state audit: loading skeleton, honest empty (incl. no setups and
 * paused seed loop), populated hierarchy (sorted setups, visible count, TF
 * label), and retryable errors.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import type { WatchPayload, WatchRow, WatchSetup } from "@/types/chartPatterns";
import { createSignal } from "solid-js";
import { WatchView, WATCH_SLOW_HINT_MS } from "./WatchView";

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

const UPDATED_AT = "2026-09-30T15:30:00+05:30";

const MANY_SETUPS: Array<WatchSetup & { kind?: string }> = [
  {
    id: "near_52w",
    label: "Near 52W high + accumulation",
    description: "Near-high accumulation candidates",
    default_min_rel_volume: 0.7,
    kind: "computed",
  },
  {
    id: "breakout",
    label: "Long-base breakout",
    description: "Long tight base; trigger = box high, invalidate = box low",
    default_min_rel_volume: 0.7,
    kind: "pattern",
  },
  {
    id: "momentum",
    label: "Momentum continuation",
    description: "Continuation setups above the trigger",
    default_min_rel_volume: 0.9,
    kind: "computed",
  },
];

function makeRow(symbol: string, overrides: Partial<WatchRow> = {}): WatchRow {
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
    pct_to_trigger: 1.69,
    state: "armed",
    ...overrides,
  };
}

function payload(items: WatchRow[], setup = "breakout"): WatchPayload {
  return { setup, min_rel_volume: 0.7, updated_at: UPDATED_AT, items };
}

const TIMEFRAMES = [
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
  { id: "1W", label: "1W", minutes: 10080, native: false, source_tf: "1D", max_lookback_days: 730, min_bars: 60 },
  { id: "1h", label: "1h", minutes: 60, native: true, source_tf: null, max_lookback_days: 60, min_bars: 60 },
];

function streamFromPayload(items: WatchRow[]) {
  mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
    handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7, updated_at: UPDATED_AT });
    for (const row of items) handlers.onItem?.(row);
    handlers.onDone?.();
  });
}

describe("WatchView states", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchWatchSetups.mockResolvedValue(MANY_SETUPS);
    mockFetchMarketStatus.mockResolvedValue({
      open: true,
      holiday: false,
      now_ist: "2026-09-30T10:00:00+05:30",
      reason: "open",
    });
    streamFromPayload([makeRow("RELIANCE")]);
    mockFetchWatch.mockResolvedValue(payload([makeRow("RELIANCE")]));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test("loading renders a skeleton table, not a bare lone spinner", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      await gate;
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7, updated_at: UPDATED_AT });
      handlers.onItem?.(makeRow("RELIANCE"));
      handlers.onDone?.();
    });

    render(() => <WatchView universe="nifty500" timeframe="1D" timeframes={TIMEFRAMES} />);
    await waitFor(() => expect(screen.getByTestId("watch-loading")).toBeInTheDocument());

    const panel = screen.getByTestId("watch-loading");
    expect(panel).toHaveAttribute("role", "status");
    expect(panel).toHaveAttribute("aria-live", "polite");
    expect(panel).toHaveAttribute("aria-busy", "true");
    expect(panel).toHaveTextContent("Loading watch list…");
    expect(screen.getByTestId("watch-loading-skeleton")).toBeInTheDocument();
    expect(screen.getAllByTestId(/watch-skeleton-row-/).length).toBeGreaterThanOrEqual(3);
    expect(within(panel).queryByRole("progressbar")).not.toBeInTheDocument();

    release();
    await waitFor(() => expect(screen.queryByTestId("watch-loading")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
  });

  test("loading keeps the slow-computing hint after WATCH_SLOW_HINT_MS without a spinner", async () => {
    vi.useFakeTimers();
    try {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
        await gate;
        handlers.onDone?.();
      });
      render(() => <WatchView universe="all_equity" timeframe="1D" />);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(WATCH_SLOW_HINT_MS);
      expect(screen.getByTestId("watch-loading-hint")).toHaveTextContent("All NSE Equity");
      expect(screen.getByTestId("watch-loading-skeleton")).toBeInTheDocument();
      release();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("empty state explains what Watch is, uses the setup-specific copy, and shows the paused seed-loop reason", async () => {
    streamFromPayload([]);
    mockFetchWatch.mockResolvedValue(payload([]));
    mockFetchMarketStatus.mockResolvedValue({
      open: false,
      holiday: false,
      now_ist: "2026-12-24T01:10:00+05:30",
      reason: "closed",
    });

    render(() => (
      <WatchView
        universe="nifty500"
        timeframe="1D"
        timeframes={TIMEFRAMES}
        liveStatus={() => ({
          enabled: true,
          seed_pause_reason: "api_budget_exhausted",
          updated_at: "2026-12-24T01:09:00+05:30",
          seeded_symbols: 0,
          total_symbols: 3651,
        })}
      />
    ));

    const empty = await screen.findByTestId("watch-empty");
    expect(empty).toHaveTextContent("No Long-base breakout candidates right now.");
    expect(screen.getByTestId("watch-empty-what")).toHaveTextContent(/Watch screens/i);
    expect(screen.getByTestId("watch-empty-reason")).toHaveTextContent("API budget exhausted");
    expect(screen.getByTestId("watch-empty-reason")).toHaveTextContent("01:09");
    expect(empty).toHaveTextContent("NIFTY 500");
    expect(empty).toHaveTextContent("1D");
    expect(screen.getByTestId("watch-empty-refresh")).toBeInTheDocument();
  });

  test("empty state without a live pause reason still says what Watch is", async () => {
    streamFromPayload([]);
    mockFetchWatch.mockResolvedValue(payload([]));

    render(() => <WatchView universe="nifty500" timeframe="1W" timeframes={TIMEFRAMES} />);
    const empty = await screen.findByTestId("watch-empty");
    expect(screen.getByTestId("watch-empty-what")).toHaveTextContent(/Watch screens/i);
    expect(screen.queryByTestId("watch-empty-reason")).not.toBeInTheDocument();
    expect(empty).toHaveTextContent("1W");
  });

  test("empty setups state is honest instead of pretending breakout has no candidates", async () => {
    mockFetchWatchSetups.mockResolvedValue([]);
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7 });
      handlers.onDone?.();
    });
    mockFetchWatch.mockResolvedValue(payload([]));

    render(() => <WatchView universe="nifty500" timeframe="1D" timeframes={TIMEFRAMES} />);
    const empty = await screen.findByTestId("watch-empty");
    expect(empty).toHaveTextContent("No watch setups are configured on this server.");
    expect(screen.getByTestId("watch-empty-what")).toBeInTheDocument();
    expect(screen.queryByText(/No Long-base breakout candidates/)).not.toBeInTheDocument();
    expect(screen.getByTestId("watch-empty-reload-setups")).toBeInTheDocument();
  });

  test("populated state sorts setups, shows setup/row counts, and labels the active timeframe", async () => {
    const rows = [
      makeRow("RELIANCE", { pct_to_trigger: 1.2 }),
      makeRow("TCS", { pct_to_trigger: 2.4 }),
      makeRow("INFY", { pct_to_trigger: 3.1 }),
    ];
    streamFromPayload(rows);
    mockFetchWatch.mockResolvedValue(payload(rows));

    const [timeframe, setTimeframe] = createSignal("1D");
    const [setup, setSetup] = createSignal("breakout");
    render(() => (
      <WatchView
        universe="nifty500"
        timeframe={timeframe()}
        timeframes={TIMEFRAMES}
        onTimeframeChange={(v) => {
          setSetup("breakout");
          setTimeframe(v);
        }}
      />
    ));

    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    const setupSelect = within(screen.getByTestId("watch-setup-select")).getByRole("combobox");
    const optionValues = Array.from(setupSelect.querySelectorAll("option"))
      .map((o) => (o as HTMLOptionElement).value)
      .filter((value) => value !== "");
    expect(optionValues[0]).toBe("breakout");
    expect(optionValues).toEqual(["breakout", "momentum", "near_52w"]);

    expect(screen.getByTestId("watch-setup-count")).toHaveTextContent("3 setups");
    expect(screen.getByTestId("watch-timeframe-label")).toHaveTextContent("1D");
    expect(screen.getByTestId("watch-count")).toHaveTextContent("3 / 3");
    expect(screen.getAllByTestId(/^watch-row-/)).toHaveLength(3);

    fireEvent.change(
      within(screen.getByTestId("watch-timeframe-select")).getByRole("combobox"),
      { target: { value: "1W" } },
    );
    await waitFor(() => expect(screen.getByTestId("watch-timeframe-label")).toHaveTextContent("1W"));
    expect(setup()).toBe("breakout");
  });

  test("watch error renders a retryable alert that recovers", async () => {
    let failed = false;
    mockStreamWatch.mockImplementation(async (_query: unknown, handlers: any) => {
      if (!failed) {
        failed = true;
        handlers.onError?.(new Error("stream broke"));
        return;
      }
      handlers.onMeta?.({ setup: "breakout", min_rel_volume: 0.7, updated_at: UPDATED_AT });
      handlers.onItem?.(makeRow("RELIANCE"));
      handlers.onDone?.();
    });
    mockFetchWatch.mockRejectedValueOnce(new Error("watch exploded")).mockResolvedValue(
      payload([makeRow("RELIANCE")]),
    );

    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    const alert = await screen.findByTestId("watch-error");
    expect(alert).toHaveTextContent("watch exploded");
    expect(screen.queryByTestId("watch-empty")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("watch-error-retry"));
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
    expect(screen.queryByTestId("watch-error")).not.toBeInTheDocument();
  });

  test("setups error offers its own retry and recovers the setup list", async () => {
    mockFetchWatchSetups
      .mockRejectedValueOnce(new Error("setups unavailable"))
      .mockResolvedValue(MANY_SETUPS);

    render(() => <WatchView universe="nifty500" timeframe="1D" timeframes={TIMEFRAMES} />);
    const alert = await screen.findByTestId("watch-error");
    expect(alert).toHaveTextContent("setups unavailable");
    expect(screen.queryByTestId("watch-error-retry")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("watch-setups-retry"));
    await waitFor(() =>
      expect(screen.queryByTestId("watch-setups-error")).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(screen.getByTestId("watch-setup-count")).toHaveTextContent("3 setups"));
  });
});
