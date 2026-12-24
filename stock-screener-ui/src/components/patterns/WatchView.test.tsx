// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { WatchPayload, WatchRow, WatchSetup } from "@/types/chartPatterns";
import { WatchView, WATCH_POLL_MS, WATCH_DEFAULT_WITHIN_PCT, WATCH_DEFAULT_MIN_REL_VOLUME, WATCH_SNAPSHOT_TICK_MS, WATCH_AUTO_REFRESH, WATCH_SLOW_HINT_MS, WATCH_DISMISSED_STORAGE_KEY, formatSnapshotAge, universeLabel, isWatchLiveNow } from "./WatchView";
import { loadHolidays, resetHolidays } from "@/state/holidays";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

const mockFetchWatchSetups = vi.fn();
const mockFetchWatch = vi.fn();
const mockFetchMarketStatus = vi.fn();
const mockFetchHolidays = vi.fn();
vi.mock("@/api/holidays_api", () => ({
  fetchHolidays: (...args: unknown[]) => mockFetchHolidays(...args),
  fetchHolidayCheck: vi.fn(),
  fetchTradingDates: vi.fn(),
}));
vi.mock("@/api/chartPatterns", () => ({
  fetchWatchSetups: (...args: unknown[]) => mockFetchWatchSetups(...args),
  fetchWatch: (...args: unknown[]) => mockFetchWatch(...args),
  fetchMarketStatus: (...args: unknown[]) => mockFetchMarketStatus(...args),
  streamWatch: async (_query: unknown, handlers: { onError?: (e: Error) => void }) => {
    handlers.onError?.(new Error("stream unavailable"));
  },
}));

const SETUPS: WatchSetup[] = [
  {
    id: "breakout",
    label: "Breakout",
    description: "Base breakout candidates",
    default_min_rel_volume: 0.7,
  },
];

function makePayload(): WatchPayload {
  return {
    setup: "breakout",
    min_rel_volume: 0.7,
    updated_at: "2026-09-30T15:30:00+05:30",
    items: [
      {
        symbol: "RELIANCE",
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
      },
      {
        symbol: "TCS",
        setup_id: "breakout",
        trigger_level: 4000,
        invalidate_level: 3800,
        base_days: 120,
        range_pct: 6.2,
        confidence: 85,
        status: "confirmed",
        end_date: "2026-09-30",
        ltp: 4050,
        rel_volume: 3.2,
        vol_adj: 1.42,
        pct_to_trigger: -1.25,
        state: "triggered",
      },
      {
        symbol: "INFY",
        setup_id: "breakout",
        trigger_level: 1800,
        invalidate_level: 1700,
        base_days: 60,
        range_pct: 9.1,
        confidence: 64,
        status: "failed",
        end_date: "2026-09-30",
        ltp: 1650,
        rel_volume: 1.6,
        vol_adj: null,
        pct_to_trigger: 9.09,
        state: "invalidated",
      },
    ],
  };
}


describe("WatchView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchWatchSetups.mockResolvedValue(SETUPS);
    mockFetchWatch.mockResolvedValue(makePayload());
    mockFetchMarketStatus.mockResolvedValue({
      open: true,
      holiday: false,
      now_ist: "2026-09-30T10:00:00+05:30",
      reason: "open",
    });
  });
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem(WATCH_DISMISSED_STORAGE_KEY);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("loads setups and renders rows with state badges", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" minBaseDays={60} />);

    expect(screen.getByTestId("watch-loading")).toBeInTheDocument();

    await waitFor(() => expect(mockFetchWatchSetups).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockFetchWatch).toHaveBeenCalledTimes(1));

    expect(mockFetchWatch).toHaveBeenCalledWith(
      {
        setup: "breakout",
        universe: "nifty500",
        timeframe: "1D",
        minBaseDays: 60,
        minRelVolume: 0.7,
      },
      expect.any(AbortSignal),
    );

    // Defaults focus on actionable rows (within 5%, invalidated hidden):
    // clear them to see the full list.
    fireEvent.input(within(screen.getByTestId("watch-within-pct")).getByRole("spinbutton"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTestId("watch-hide-invalidated"));

    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();
    expect(screen.getByTestId("watch-row-INFY")).toBeInTheDocument();

    expect(screen.getByTestId("watch-status-confirmed")).toHaveTextContent("CONFIRMED");
    expect(screen.getByTestId("watch-state-armed")).toHaveTextContent("armed");
    expect(screen.getByTestId("watch-state-triggered")).toHaveTextContent("triggered");
    expect(screen.getByTestId("watch-state-invalidated")).toHaveTextContent("invalidated");

    expect(screen.getByTestId("watch-setup-description")).toHaveTextContent(
      "Base breakout candidates",
    );
    expect(screen.getByTestId("watch-updated-at")).toHaveTextContent("2026-09-30");
  });

  test("summary row pairs description, emphasized count and snapshot age without a dot", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
    const summary = screen.getByTestId("watch-summary");
    const description = screen.getByTestId("watch-setup-description");
    const timeframeLabel = screen.getByTestId("watch-timeframe-label");
    const setupCount = screen.getByTestId("watch-setup-count");
    const count = screen.getByTestId("watch-count");
    const age = screen.getByTestId("watch-snapshot-age");
    expect(Array.from(summary.children)).toEqual([
      description,
      timeframeLabel,
      setupCount,
      count,
      age,
    ]);
    expect(count.className).toContain("font-mono");
    expect(count.className).toContain("tabular-nums");
    expect(age.className).toContain("ml-auto");
  });

  test("shows the vol-adj gate input default from the setup and a refresh button", async () => {
    expect(WATCH_DEFAULT_MIN_REL_VOLUME).toBe(0.7);
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.queryByTestId("watch-loading")).not.toBeInTheDocument());

    expect(screen.getByTestId("watch-relvol-input")).toBeInTheDocument();
    expect(screen.getByTestId("watch-vol-adj-input")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("watch-relvol-input")).getByRole("spinbutton"),
    ).toHaveValue(0.7);
    expect(screen.getByTestId("watch-refresh")).toBeInTheDocument();
    expect(screen.getByTestId("watch-live-indicator")).toBeInTheDocument();
  });

  test("changing the vol-adj gate refetches with minRelVolume", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(mockFetchWatch).toHaveBeenCalledTimes(1));
    expect(mockFetchWatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ minRelVolume: 0.7 }),
      expect.any(AbortSignal),
    );

    fireEvent.input(within(screen.getByTestId("watch-relvol-input")).getByRole("spinbutton"), {
      target: { value: "1.2" },
    });
    await waitFor(() =>
      expect(mockFetchWatch).toHaveBeenLastCalledWith(
        expect.objectContaining({ minRelVolume: 1.2 }),
        expect.any(AbortSignal),
      ),
    );
  });

  test("renders the Vol (adj) column with formatted values and — for null", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    expect(screen.getByText("Vol (adj)")).toBeInTheDocument();
    expect(screen.getByTestId("watch-vol-adj-RELIANCE")).toHaveTextContent("2.35x");
    expect(screen.getByTestId("watch-vol-adj-TCS")).toHaveTextContent("1.42x");

    // Clear the default focus filters to reveal the invalidated INFY row (null vol_adj).
    fireEvent.input(within(screen.getByTestId("watch-within-pct")).getByRole("spinbutton"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTestId("watch-hide-invalidated"));
    await waitFor(() => expect(screen.getByTestId("watch-vol-adj-INFY")).toBeInTheDocument());
    expect(screen.getByTestId("watch-vol-adj-INFY")).toHaveTextContent("—");
  });

  test("Refresh button re-fetches the watch list", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(mockFetchWatch).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("watch-refresh"));
    await waitFor(() => expect(mockFetchWatch).toHaveBeenCalledTimes(2));
  });

  test("universe and timeframe selects scope the watch query", async () => {
    const [universe, setUniverse] = createSignal("nifty500");
    const [timeframe, setTimeframe] = createSignal("1D");
    render(() => (
      <WatchView
        universe={universe()}
        timeframe={timeframe()}
        universes={[
          { id: "nifty500", label: "NIFTY 500", count: 500 },
          { id: "all_equity", label: "All NSE Equity", count: 2000 },
        ]}
        timeframes={[
          { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
          { id: "1W", label: "1W", minutes: 10080, native: false, source_tf: "1D", max_lookback_days: 730, min_bars: 60 },
        ]}
        onUniverseChange={setUniverse}
        onTimeframeChange={setTimeframe}
      />
    ));
    await waitFor(() => expect(mockFetchWatch).toHaveBeenCalledTimes(1));

    fireEvent.change(within(screen.getByTestId("watch-universe-select")).getByRole("combobox"), {
      target: { value: "all_equity" },
    });
    await waitFor(() =>
      expect(mockFetchWatch).toHaveBeenLastCalledWith(
        expect.objectContaining({ universe: "all_equity", timeframe: "1D" }),
        expect.any(AbortSignal),
      ),
    );

    fireEvent.change(within(screen.getByTestId("watch-timeframe-select")).getByRole("combobox"), {
      target: { value: "1W" },
    });
    await waitFor(() =>
      expect(mockFetchWatch).toHaveBeenLastCalledWith(
        expect.objectContaining({ universe: "all_equity", timeframe: "1W" }),
        expect.any(AbortSignal),
      ),
    );
  });

  test("row click calls onOpenSymbol with the symbol", async () => {
    const onOpenSymbol = vi.fn();
    render(() => <WatchView universe="nifty500" timeframe="1D" onOpenSymbol={onOpenSymbol} />);
    await waitFor(() => expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument());

    const row = screen.getByTestId("watch-row-TCS");
    expect(row).toHaveAttribute("tabindex", "0");
    expect(row).toHaveAttribute("data-clickable", "true");
    fireEvent.click(row);
    expect(onOpenSymbol).toHaveBeenCalledWith("TCS");
  });

  test("remove-from-watch button dismisses the row, persists, and survives a refresh", async () => {
    window.localStorage.removeItem(WATCH_DISMISSED_STORAGE_KEY);
    const onOpenSymbol = vi.fn();
    render(() => <WatchView universe="nifty500" timeframe="1D" onOpenSymbol={onOpenSymbol} />);
    await waitFor(() => expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument());

    const remove = screen.getByTestId("watch-remove-TCS");
    expect(remove).toHaveAttribute("aria-label", "Remove TCS from watch");
    fireEvent.click(remove);

    await waitFor(() => expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument());
    expect(onOpenSymbol).not.toHaveBeenCalled();
    expect(JSON.parse(window.localStorage.getItem(WATCH_DISMISSED_STORAGE_KEY) ?? "[]")).toContain(
      "breakout:TCS",
    );

    fireEvent.click(screen.getByTestId("watch-refresh"));
    await waitFor(() => expect(mockFetchWatch).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument();
    window.localStorage.removeItem(WATCH_DISMISSED_STORAGE_KEY);
  });

  test("rows are not tab stops when no onOpenSymbol handler is supplied", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument());

    const row = screen.getByTestId("watch-row-TCS");
    expect(row).not.toHaveAttribute("tabindex");
    expect(row).not.toHaveAttribute("data-clickable");
  });

  test("copies a watch symbol without opening its chart on a dock-backed row", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const onOpenSymbol = vi.fn();
    render(() => <WatchView universe="nifty500" timeframe="1D" onOpenSymbol={onOpenSymbol} />);
    await waitFor(() => expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument());

    const copy = screen.getByTestId("symbol-copy-TCS");
    expect(copy).toHaveAttribute("aria-label", "Copy TCS");
    await fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("TCS");
    expect(onOpenSymbol).not.toHaveBeenCalled();
  });

  test("copies a watch symbol from the plain (no dock) row", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument());

    const copy = screen.getByTestId("copy-symbol-TCS");
    expect(copy).toHaveAttribute("aria-label", "Copy TCS");
    await fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("TCS");
  });

  test("does not auto-poll the watch list (manual refresh only)", async () => {
    const setSpy = vi.spyOn(globalThis, "setInterval");
    try {
      render(() => <WatchView universe="nifty500" timeframe="1D" />);
      await waitFor(() => expect(mockFetchWatch).toHaveBeenCalled());

      expect(setSpy).not.toHaveBeenCalledWith(expect.any(Function), WATCH_POLL_MS);
    } finally {
      setSpy.mockRestore();
    }
  });

  test("shows the error state when the watch fetch fails", async () => {
    mockFetchWatch.mockRejectedValueOnce(new Error("watch exploded"));
    render(() => <WatchView universe="nifty500" timeframe="1D" />);

    await waitFor(() => expect(screen.getByTestId("watch-error")).toBeInTheDocument());
    expect(screen.getByTestId("watch-error")).toHaveTextContent("watch exploded");
  });

  test("shows the empty state when there are no candidates", async () => {
    mockFetchWatch.mockResolvedValueOnce({ ...makePayload(), items: [] });
    render(() => <WatchView universe="nifty500" timeframe="1D" />);

    await waitFor(() => expect(screen.getByTestId("watch-empty")).toBeInTheDocument());
    expect(screen.getByTestId("watch-empty")).toHaveTextContent("NIFTY 500");
  });

  test("empty state offers Refresh and Change setup actions", async () => {
    mockFetchWatch.mockResolvedValueOnce({ ...makePayload(), items: [] });
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-empty")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-empty-change-setup"));
    expect(document.activeElement).toBe(
      within(screen.getByTestId("watch-setup-select")).getByRole("combobox"),
    );

    fireEvent.click(screen.getByTestId("watch-empty-refresh"));
    await waitFor(() => expect(mockFetchWatch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
  });

  test("default-sorts by % to trigger (most advanced first)", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    // Clear the default focus filters to see the full sorted list.
    fireEvent.input(within(screen.getByTestId("watch-within-pct")).getByRole("spinbutton"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTestId("watch-hide-invalidated"));

    await waitFor(() => expect(screen.getByTestId("watch-row-INFY")).toBeInTheDocument());
    const ids = Array.from(document.querySelectorAll('[data-testid^="watch-row-"]')).map(
      (el) => el.getAttribute("data-testid"),
    );
    expect(ids).toEqual(["watch-row-INFY", "watch-row-RELIANCE", "watch-row-TCS"]);
  });

  test("symbol search filters the rows client-side", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument());

    const search = screen.getByTestId("watch-search");
    expect(search).toHaveAccessibleName("Search watch symbols");
    fireEvent.input(search, { target: { value: "rel" } });

    await waitFor(() => expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument());
    expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("watch-count")).toHaveTextContent("1 / 3");
  });

  test("state filter narrows to a single state", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument());

    fireEvent.change(within(screen.getByTestId("watch-state-filter")).getByRole("combobox"), {
      target: { value: "triggered" },
    });

    await waitFor(() => expect(screen.queryByTestId("watch-row-RELIANCE")).not.toBeInTheDocument());
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();
    expect(screen.getByTestId("watch-count")).toHaveTextContent("1 / 3");
  });

  test("within % of trigger filters by distance to the level", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    // Clear the default focus filters to see INFY first.
    fireEvent.input(within(screen.getByTestId("watch-within-pct")).getByRole("spinbutton"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTestId("watch-hide-invalidated"));
    await waitFor(() => expect(screen.getByTestId("watch-row-INFY")).toBeInTheDocument());

    fireEvent.input(within(screen.getByTestId("watch-within-pct")).getByRole("spinbutton"), {
      target: { value: "2" },
    });

    await waitFor(() => expect(screen.queryByTestId("watch-row-INFY")).not.toBeInTheDocument());
    expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();
  });

  test("defaults Within % of trigger to 5 so the table opens focused", async () => {
    expect(WATCH_DEFAULT_WITHIN_PCT).toBe(5);
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    expect(
      within(screen.getByTestId("watch-within-pct")).getByRole("spinbutton"),
    ).toHaveValue(5);
    expect(screen.queryByTestId("watch-row-INFY")).not.toBeInTheDocument();
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();
    expect(screen.getByTestId("watch-count")).toHaveTextContent("2 / 3");
  });

  test("hide-invalidated is on by default and the toggle reveals those rows", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    const toggle = screen.getByTestId("watch-hide-invalidated");
    expect(toggle).toBeChecked();
    expect(screen.queryByTestId("watch-row-INFY")).not.toBeInTheDocument();

    fireEvent.input(within(screen.getByTestId("watch-within-pct")).getByRole("spinbutton"), {
      target: { value: "" },
    });
    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    await waitFor(() => expect(screen.getByTestId("watch-row-INFY")).toBeInTheDocument());

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    await waitFor(() => expect(screen.queryByTestId("watch-row-INFY")).not.toBeInTheDocument());
  });

  test("labels the two status systems and hides failed patterns under Hide inval.", async () => {
    const base = makePayload().items;
    mockFetchWatch.mockResolvedValue({
      ...makePayload(),
      items: [
        { ...base[0], symbol: "ARMEDFAIL", state: "armed", status: "failed", pct_to_trigger: 1 },
        { ...base[1], symbol: "ARMEDOK", state: "armed", status: "forming", pct_to_trigger: 1 },
      ],
    });
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-ARMEDOK")).toBeInTheDocument());

    expect(screen.getByText("Watch state")).toBeInTheDocument();
    expect(screen.getByText("Pattern status")).toBeInTheDocument();
    // HIDE INVAL is on by default: a failed pattern is hidden even while armed.
    expect(screen.queryByTestId("watch-row-ARMEDFAIL")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("watch-hide-invalidated"));
    await waitFor(() => expect(screen.getByTestId("watch-row-ARMEDFAIL")).toBeInTheDocument());

    expect(screen.getByTestId("watch-status-failed")).toBeInTheDocument();
    expect(
      screen.getByTitle("Pattern status: failed · independent of watch state"),
    ).toBeInTheDocument();
    const armedTitles = screen
      .getAllByTestId("watch-state-armed")
      .map((el) => el.getAttribute("title"));
    expect(armedTitles).toContain("Watch state: armed · pattern failed (see Pattern status)");
    expect(armedTitles).toContain("Watch state: armed");
  });

  test("renders a fresh marker for fresh rows", async () => {
    mockFetchWatch.mockResolvedValueOnce({
      ...makePayload(),
      items: makePayload().items.map((row) =>
        row.symbol === "TCS" ? { ...row, fresh: true } : row,
      ),
    });
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument());

    expect(screen.getByTestId("watch-fresh-TCS")).toHaveTextContent("fresh");
    expect(screen.queryByTestId("watch-fresh-RELIANCE")).not.toBeInTheDocument();
  });

  test("skips the auto-poll when market-status reports closed", async () => {
    mockFetchMarketStatus.mockResolvedValue({
      open: false,
      holiday: true,
      now_ist: "2026-10-04T10:00:00+05:30",
      reason: "holiday",
    });
    const fns: Array<() => unknown> = [];
    const setSpy = vi
      .spyOn(globalThis, "setInterval")
      .mockImplementation(((fn: () => unknown) => {
        fns.push(fn);
        return (fns.length * 1000) as unknown as NodeJS.Timeout;
      }) as never);
    const clearSpy = vi.spyOn(globalThis, "clearInterval").mockImplementation((() => undefined) as never);

    try {
      render(() => <WatchView universe="nifty500" timeframe="1D" />);
      await waitFor(() => expect(mockFetchWatch).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(mockFetchMarketStatus).toHaveBeenCalled());
      await waitFor(() =>
        expect(screen.getByTestId("watch-live-indicator")).toHaveTextContent("paused"),
      );

      // Fire every captured timer (status refresh + watch tick).
      for (const fn of fns) await fn();
      await waitFor(() => expect(mockFetchMarketStatus).toHaveBeenCalledTimes(2));
      // The watch tick must not refetch while the market is closed.
      expect(mockFetchWatch).toHaveBeenCalledTimes(1);
    } finally {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  test("names the seed-loop pause with its reason and time next to the market pause", async () => {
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
        liveStatus={() => ({
          enabled: true,
          seed_pause_reason: "api_budget_exhausted",
          updated_at: "2026-12-24T01:09:00+05:30",
          seeded_symbols: 0,
          total_symbols: 3651,
        })}
      />
    ));

    await waitFor(() =>
      expect(screen.getByTestId("watch-live-indicator")).toHaveTextContent("paused"),
    );
    const badge = await screen.findByTestId("watch-seed-paused");
    expect(badge).toHaveTextContent("seeding paused · 01:09");
    expect(screen.getByTitle("API budget exhausted · status 01:09 IST")).toBeInTheDocument();
  });

  test("keeps the seed badge absent while the live loop has no pause reason", async () => {
    render(() => (
      <WatchView
        universe="nifty500"
        timeframe="1D"
        liveStatus={() => ({ enabled: true, seed_pause_reason: null })}
      />
    ));

    await waitFor(() => expect(screen.getByTestId("watch-view")).toBeInTheDocument());
    expect(screen.queryByTestId("watch-seed-paused")).not.toBeInTheDocument();
  });

  test("does not auto-poll while market-status reports open (auto-refresh disabled)", async () => {    mockFetchMarketStatus.mockResolvedValue({
      open: true,
      holiday: false,
      now_ist: "2026-09-30T10:00:00+05:30",
      reason: "open",
    });
    const fns: Array<() => unknown> = [];
    const setSpy = vi
      .spyOn(globalThis, "setInterval")
      .mockImplementation(((fn: () => unknown) => {
        fns.push(fn);
        return (fns.length * 1000) as unknown as NodeJS.Timeout;
      }) as never);
    const clearSpy = vi.spyOn(globalThis, "clearInterval").mockImplementation((() => undefined) as never);

    try {
      render(() => <WatchView universe="nifty500" timeframe="1D" />);
      await waitFor(() => expect(mockFetchWatch).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(screen.getByTestId("watch-live-indicator")).toHaveTextContent("market open"),
      );

      // Fire every captured timer (the market-status probe) and settle: the
      // watch list must NOT refetch — only the manual REFRESH button does.
      for (const fn of fns) await fn();
      for (let i = 0; i < 50; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(mockFetchWatch).toHaveBeenCalledTimes(1);
    } finally {
      setSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  test("falls back to the client clock when market-status fails", async () => {
    mockFetchMarketStatus.mockRejectedValueOnce(new Error("status exploded"));
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(mockFetchWatch).toHaveBeenCalledTimes(1));
    // No crash, badge still renders (open/closed per the local IST clock).
    expect(screen.getByTestId("watch-live-indicator")).toBeInTheDocument();
  });

  test("universeLabel maps known ids and falls back to the raw id", () => {
    expect(universeLabel("all_equity")).toBe("All NSE Equity");
    expect(universeLabel("all_equity_tradeable")).toBe("All NSE Tradeable Equity");
    expect(universeLabel("live")).toBe("Live Intraday");
    expect(universeLabel("nifty500")).toBe("NIFTY 500");
    expect(universeLabel("some_custom_universe")).toBe("some_custom_universe");
    expect(WATCH_SLOW_HINT_MS).toBe(8000);
  });

  test("non-streaming fallback never shows the slow computing hint", async () => {
    vi.useFakeTimers();
    try {
      render(() => <WatchView universe="nifty500" timeframe="1D" />);
      await vi.advanceTimersByTimeAsync(0);
      expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument();
      // The stream errors in this file's mock, so `streaming` is false and the
      // hint must stay hidden even well past the empty-stream delay.
      await vi.advanceTimersByTimeAsync(WATCH_SLOW_HINT_MS + 1000);
      expect(screen.queryByTestId("watch-loading-hint")).not.toBeInTheDocument();
      expect(screen.queryByTestId("watch-streaming")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("WatchView live gate", () => {
  beforeEach(() => {
    mockFetchHolidays.mockReset();
    resetHolidays();
  });

  afterEach(() => {
    resetHolidays();
  });

  test("is holiday-aware, not a bare IST session clock", async () => {
    mockFetchHolidays.mockResolvedValue([
      { date: "2026-01-26", description: "Republic Day", type: "trading" },
    ]);
    await loadHolidays();

    // 06:00Z = 11:30 IST on a Monday: open on an ordinary Monday, closed on
    // Republic Day. A session-only clock would report `true` for both.
    expect(isWatchLiveNow(new Date("2026-01-19T06:00:00Z"))).toBe(true);
    expect(isWatchLiveNow(new Date("2026-01-26T06:00:00Z"))).toBe(false);
  });
});

describe("WatchView near_52w", () => {
  const NEAR_SETUPS: WatchSetup[] = [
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
  ];

  function nearRow(overrides: Partial<WatchRow> & { symbol: string }): WatchRow {
    return {
      setup_id: "near_52w",
      trigger_level: 1000,
      invalidate_level: 900,
      base_days: 0,
      range_pct: 0,
      confidence: 70,
      status: "",
      end_date: "2026-09-30",
      ltp: 990,
      rel_volume: 2.5,
      vol_adj: 1.1,
      pct_to_trigger: null,
      state: "armed",
      ...overrides,
    };
  }

  function makeNearPayload(): WatchPayload {
    return {
      setup: "near_52w",
      min_rel_volume: 0.7,
      updated_at: "2026-09-30T15:30:00+05:30",
      items: [
        nearRow({
          symbol: "AAA",
          state: "armed",
          ltp: 990,
          close: 985,
          last_high: 995,
          touched: true,
          high_gap: -0.5,
          close_gap: 1.5,
          obv_slope: 123.456,
          updown: 1.234,
          vol_ratio: 2.345,
          rising_lows: true,
          vol_adj: 1.1,
        }),
        nearRow({
          symbol: "BBB",
          state: "triggered",
          ltp: 1002,
          close: 994,
          last_high: 996,
          touched: false,
          high_gap: 0.8,
          close_gap: 0.5,
          obv_slope: -12.345,
          updown: 0.876,
          vol_ratio: 1.5,
          rising_lows: false,
          rel_volume: 3.1,
          vol_adj: 0.45,
        }),
        nearRow({
          symbol: "CCC",
          state: "armed",
          ltp: 972,
          close: 968,
          last_high: 990,
          touched: false,
          high_gap: 1.2,
          close_gap: 3.2,
          obv_slope: 0,
          updown: 1.0,
          vol_ratio: 1.62,
          rising_lows: true,
          rel_volume: 1.8,
          vol_adj: null,
        }),
      ],
    };
  }

  async function renderAndSwitchToNear() {
    mockFetchWatchSetups.mockResolvedValue(NEAR_SETUPS);
    const near = makeNearPayload();
    mockFetchWatch.mockImplementation((query: { setup: string }) =>
      Promise.resolve(query.setup === "near_52w" ? near : makePayload()),
    );
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    fireEvent.change(within(screen.getByTestId("watch-setup-select")).getByRole("combobox"), {
      target: { value: "near_52w" },
    });
    await waitFor(() => expect(screen.getByTestId("watch-row-AAA")).toBeInTheDocument());
    return { near };
  }

  test("renders the accumulation columns with formatted values", async () => {
    await renderAndSwitchToNear();

    for (const header of ["52W high", "Hi gap %", "OBV", "Up/Dn", "VolR", "Lows", "Vol (adj)"]) {
      expect(screen.getByText(header)).toBeInTheDocument();
    }
    expect(screen.getByText(/Close gap %/)).toBeInTheDocument();
    expect(screen.queryByText("Trigger")).not.toBeInTheDocument();
    expect(screen.queryByText("Base (d)")).not.toBeInTheDocument();

    const row = within(screen.getByTestId("watch-row-AAA"));
    expect(row.getByText("₹990.00")).toBeInTheDocument();
    expect(row.getByText("₹1000.00")).toBeInTheDocument();
    expect(row.getByText("-0.50%")).toBeInTheDocument();
    expect(row.getByText("+1.50%")).toBeInTheDocument();
    expect(row.getByText("123.46")).toBeInTheDocument();
    expect(row.getByText("1.23")).toBeInTheDocument();
    expect(row.getByText("2.35x")).toBeInTheDocument();
    expect(row.getByText("2.50x")).toBeInTheDocument();
    expect(screen.getByTestId("watch-vol-adj-AAA")).toHaveTextContent("1.10x");
    expect(screen.getByTestId("watch-vol-adj-BBB")).toHaveTextContent("0.45x");
    expect(screen.getByTestId("watch-vol-adj-CCC")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-lows-AAA")).toHaveTextContent("↑↑");
    expect(screen.getByTestId("watch-lows-BBB")).toHaveTextContent("—");
  });

  test("touched marker shows only for touched:true rows", async () => {
    await renderAndSwitchToNear();

    expect(screen.getByTestId("watch-touched-AAA")).toHaveTextContent("touched");
    expect(screen.queryByTestId("watch-touched-BBB")).not.toBeInTheDocument();
    expect(screen.queryByTestId("watch-touched-CCC")).not.toBeInTheDocument();
  });

  test("default-sorts near_52w by close_gap ascending (nearest first)", async () => {
    await renderAndSwitchToNear();

    const ids = Array.from(document.querySelectorAll('[data-testid^="watch-row-"]')).map(
      (el) => el.getAttribute("data-testid"),
    );
    expect(ids).toEqual(["watch-row-BBB", "watch-row-AAA", "watch-row-CCC"]);
  });

  test("breakout columns are unchanged", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    for (const header of ["Watch state", "Pattern status", "Trigger", "Rel vol", "Vol (adj)", "Base (d)"]) {
      expect(screen.getByText(header)).toBeInTheDocument();
    }
    expect(screen.getByText(/% to trigger/)).toBeInTheDocument();
    expect(screen.queryByText("52W high")).not.toBeInTheDocument();
    expect(screen.queryByText(/Close gap %/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("watch-touched-RELIANCE")).not.toBeInTheDocument();
  });
});

describe("WatchView last-touch badge", () => {
  function badgeRow(symbol: string, extra: Record<string, unknown>): WatchRow {
    return {
      symbol,
      setup_id: "breakout",
      trigger_level: 1000,
      invalidate_level: 900,
      base_days: 60,
      range_pct: 5,
      confidence: 70,
      status: "forming",
      end_date: "2026-09-30",
      ltp: 990,
      rel_volume: 2.0,
      vol_adj: 1.1,
      pct_to_trigger: 1.0,
      state: "armed",
      ...extra,
    } as WatchRow;
  }

  function badgePayload(items: WatchRow[]): WatchPayload {
    return {
      setup: "breakout",
      min_rel_volume: 0.7,
      updated_at: "2026-09-30T15:30:00+05:30",
      items,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchWatchSetups.mockResolvedValue(SETUPS);
    mockFetchMarketStatus.mockResolvedValue({
      open: true,
      holiday: false,
      now_ist: "2026-09-30T10:00:00+05:30",
      reason: "open",
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("PDSL-shaped row renders the last-touch badge with short date and full date in the title", async () => {
    mockFetchWatch.mockResolvedValue(
      badgePayload([
        badgeRow("PDSL", { touched: false, last_touch_date: "2026-11-05" }),
        badgeRow("TOUCHED", { touched: true }),
        badgeRow("PLAIN", { touched: false }),
      ]),
    );
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-PDSL")).toBeInTheDocument());

    const badge = screen.getByTestId("watch-last-touch-PDSL");
    expect(badge).toHaveTextContent("touched 5 Nov");
    expect(screen.getByTitle("52W high touched 05 Nov 2026")).toBeInTheDocument();
    expect(screen.queryByTestId("watch-touched-PDSL")).not.toBeInTheDocument();
  });

  test("touched:true still renders the original badge and not the dated one", async () => {
    mockFetchWatch.mockResolvedValue(
      badgePayload([
        badgeRow("PDSL", { touched: false, last_touch_date: "2026-11-05" }),
        badgeRow("TOUCHED", { touched: true }),
        badgeRow("PLAIN", { touched: false }),
      ]),
    );
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-TOUCHED")).toBeInTheDocument());

    expect(screen.getByTestId("watch-touched-TOUCHED")).toHaveTextContent("touched");
    expect(screen.queryByTestId("watch-last-touch-TOUCHED")).not.toBeInTheDocument();
  });

  test("row with neither touched nor last_touch_date renders no touched badge", async () => {
    mockFetchWatch.mockResolvedValue(
      badgePayload([
        badgeRow("PDSL", { touched: false, last_touch_date: "2026-11-05" }),
        badgeRow("TOUCHED", { touched: true }),
        badgeRow("PLAIN", { touched: false }),
      ]),
    );
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-PLAIN")).toBeInTheDocument());

    expect(screen.queryByTestId("watch-touched-PLAIN")).not.toBeInTheDocument();
    expect(screen.queryByTestId("watch-last-touch-PLAIN")).not.toBeInTheDocument();
  });
});

describe("WatchView snapshot age", () => {
  const UPDATED_AT = "2026-09-30T15:30:00+05:30";
  const at = (iso: string) => new Date(iso).getTime();

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchWatchSetups.mockResolvedValue(SETUPS);
    mockFetchWatch.mockResolvedValue(makePayload());
    mockFetchMarketStatus.mockResolvedValue({
      open: true,
      holiday: false,
      now_ist: "2026-09-30T10:00:00+05:30",
      reason: "open",
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test("formatSnapshotAge renders snapshot HH:MM plus seconds/minutes/hours", () => {
    expect(formatSnapshotAge(UPDATED_AT, at("2026-09-30T15:30:45+05:30"))).toBe(
      "snapshot 15:30 · 45s ago",
    );
    expect(formatSnapshotAge(UPDATED_AT, at("2026-09-30T15:32:00+05:30"))).toBe(
      "snapshot 15:30 · 2m ago",
    );
    expect(formatSnapshotAge(UPDATED_AT, at("2026-09-30T17:30:00+05:30"))).toBe(
      "snapshot 15:30 · 2h ago",
    );
  });

  test("formatSnapshotAge returns null when updated_at is missing or invalid", () => {
    expect(formatSnapshotAge(null, at("2026-09-30T15:32:00+05:30"))).toBeNull();
    expect(formatSnapshotAge(undefined, at("2026-09-30T15:32:00+05:30"))).toBeNull();
    expect(formatSnapshotAge("", at("2026-09-30T15:32:00+05:30"))).toBeNull();
    expect(formatSnapshotAge("not-a-date", at("2026-09-30T15:32:00+05:30"))).toBeNull();
  });

  test("renders the snapshot age next to the market-open indicator", async () => {
    expect(WATCH_AUTO_REFRESH).toBe(false);
    vi.setSystemTime(new Date("2026-09-30T15:32:00+05:30"));
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    const age = screen.getByTestId("watch-snapshot-age");
    expect(age).toHaveTextContent("snapshot 15:30");
    expect(age).toHaveTextContent("2m ago");
    expect(screen.getByTestId("watch-live-indicator")).toHaveTextContent("market open");
  });

  test("omits the snapshot age when updated_at is missing", async () => {
    mockFetchWatch.mockResolvedValueOnce({ ...makePayload(), updated_at: null });
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    expect(screen.queryByTestId("watch-snapshot-age")).not.toBeInTheDocument();
    expect(screen.getByTestId("watch-live-indicator")).toBeInTheDocument();
  });

  test("the age tick recomputes the label without refetching (polling stays off)", async () => {
    vi.setSystemTime(new Date("2026-09-30T15:32:00+05:30"));
    const fns: Array<() => void> = [];
    const setSpy = vi
      .spyOn(globalThis, "setInterval")
      .mockImplementation(((fn: () => void) => {
        fns.push(fn);
        return (fns.length * 1000) as unknown as NodeJS.Timeout;
      }) as never);
    try {
      render(() => <WatchView universe="nifty500" timeframe="1D" />);
      await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
      expect(mockFetchWatch).toHaveBeenCalledTimes(1);

      // The cheap age ticker is installed on its own cadence — never the
      // disabled WATCH_POLL_MS auto-refresh.
      expect(setSpy).toHaveBeenCalledWith(expect.any(Function), WATCH_SNAPSHOT_TICK_MS);
      expect(setSpy).not.toHaveBeenCalledWith(expect.any(Function), WATCH_POLL_MS);
      expect(screen.getByTestId("watch-snapshot-age")).toHaveTextContent("2m ago");

      // Advance the clock and fire the cached tickers: the label ages, the
      // list does not refetch.
      vi.setSystemTime(new Date("2026-09-30T15:35:00+05:30"));
      for (const fn of fns) fn();
      await waitFor(() =>
        expect(screen.getByTestId("watch-snapshot-age")).toHaveTextContent("5m ago"),
      );
      expect(mockFetchWatch).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("watch-live-indicator")).toHaveTextContent("market open");
    } finally {
      setSpy.mockRestore();
    }
  });

  test("paused indicator still renders alongside the snapshot age", async () => {
    mockFetchMarketStatus.mockResolvedValue({
      open: false,
      holiday: true,
      now_ist: "2026-10-04T10:00:00+05:30",
      reason: "holiday",
    });
    vi.setSystemTime(new Date("2026-09-30T15:32:00+05:30"));
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    await waitFor(() =>
      expect(screen.getByTestId("watch-live-indicator")).toHaveTextContent("paused"),
    );
    expect(screen.getByTestId("watch-snapshot-age")).toHaveTextContent("snapshot 15:30");
  });
});

describe("WatchView copy CSV", () => {
  const writeText = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    writeText.mockReset();
    writeText.mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    mockFetchWatchSetups.mockResolvedValue(SETUPS);
    mockFetchWatch.mockResolvedValue(makePayload());
    mockFetchMarketStatus.mockResolvedValue({
      open: false,
      holiday: false,
      now_ist: "2026-09-30T10:00:00+05:30",
      reason: "closed",
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("Copy CSV copies the filtered rows and shows a confirmation", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    // Narrow to RELIANCE via search; TCS must be excluded from the copy.
    fireEvent.input(screen.getByTestId("watch-search"), { target: { value: "rel" } });
    await waitFor(() => expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-copy-csv"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = String(writeText.mock.calls[0][0]);
    const [header, ...lines] = text.split("\n");
    expect(header).toContain("Symbol");
    expect(text).toContain("RELIANCE");
    expect(text).not.toContain("TCS");
    expect(text).not.toContain("INFY");
    expect(lines).toHaveLength(1);

    const toast = await screen.findByTestId("watch-copy-toast");
    expect(toast).toHaveTextContent("Copied 1 row");
  });

  test("Copy CSV includes the Vol (adj) column", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    fireEvent.input(screen.getByTestId("watch-search"), { target: { value: "rel" } });
    await waitFor(() => expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-copy-csv"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = String(writeText.mock.calls[0][0]);
    const [header] = text.split("\n");
    expect(header).toContain("Vol (adj)");
    expect(text).toContain("2.35");
  });

  test("Copy symbols copies the visible symbols as a comma list", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-copy-symbols"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = String(writeText.mock.calls[0][0]);
    expect(text).toBe("NSE:RELIANCE,NSE:TCS");

    const toast = await screen.findByTestId("watch-copy-toast");
    expect(toast).toHaveTextContent("Copied 2 symbols");
  });

  test("shows an error when the copy fails", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("watch-copy-csv"));

    const toast = await screen.findByTestId("watch-copy-toast");
    expect(toast).toHaveTextContent("Copy failed");
  });
});

describe("WatchView tags and Hide ETFs", () => {
  function breakoutRow(symbol: string, extra: Record<string, unknown>): WatchRow {
    return {
      symbol,
      setup_id: "breakout",
      trigger_level: 1000,
      invalidate_level: 900,
      base_days: 60,
      range_pct: 5,
      confidence: 70,
      status: "forming",
      end_date: "2026-09-30",
      ltp: 990,
      rel_volume: 2.0,
      vol_adj: 1.1,
      pct_to_trigger: 1.0,
      state: "armed",
      ...extra,
    } as WatchRow;
  }

  function taggedPayload(items: WatchRow[]): WatchPayload {
    return {
      setup: "breakout",
      min_rel_volume: 0.7,
      updated_at: "2026-09-30T15:30:00+05:30",
      items,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchWatchSetups.mockResolvedValue(SETUPS);
    mockFetchMarketStatus.mockResolvedValue({
      open: true,
      holiday: false,
      now_ist: "2026-09-30T10:00:00+05:30",
      reason: "open",
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("renders F&O and ETF badges next to the symbol: F&O only, ETF only, both, none", async () => {
    mockFetchWatch.mockResolvedValue(
      taggedPayload([
        breakoutRow("RELIANCE", { tags: ["F&O"] }),
        breakoutRow("ETFONE", { tags: ["ETF"] }),
        breakoutRow("BOTH", { tags: ["F&O", "ETF"] }),
        breakoutRow("PLAIN", { tags: [] }),
      ]),
    );
    render(() => <WatchView universe="nifty500" timeframe="1D" onOpenSymbol={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
    expect(screen.getByTestId("watch-tag-fno-RELIANCE")).toHaveTextContent("F&O");
    expect(screen.queryByTestId("watch-tag-etf-RELIANCE")).not.toBeInTheDocument();
    expect(screen.queryByTestId("watch-tag-fno-PLAIN")).not.toBeInTheDocument();
    expect(screen.queryByTestId("watch-tag-etf-PLAIN")).not.toBeInTheDocument();
    expect(screen.getByTestId("symbol-options-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("symbol-options-PLAIN")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("watch-hide-etfs"));
    await waitFor(() => expect(screen.getByTestId("watch-row-ETFONE")).toBeInTheDocument());

    expect(screen.queryByTestId("watch-tag-fno-ETFONE")).not.toBeInTheDocument();
    expect(screen.getByTestId("watch-tag-etf-ETFONE")).toHaveTextContent("ETF");
    expect(screen.getByTestId("watch-tag-fno-BOTH")).toHaveTextContent("F&O");
    expect(screen.getByTestId("watch-tag-etf-BOTH")).toHaveTextContent("ETF");
    expect(screen.queryByTestId("symbol-options-ETFONE")).not.toBeInTheDocument();
    expect(screen.getByTestId("symbol-options-BOTH")).toBeInTheDocument();
  });

  test("hide-ETFs is on by default and the count reflects the filtered rows; toggling reveals ETF rows", async () => {
    mockFetchWatch.mockResolvedValue(
      taggedPayload([
        breakoutRow("ALPHA", { tags: ["F&O"] }),
        breakoutRow("ETFONE", { tags: ["ETF"] }),
      ]),
    );
    render(() => <WatchView universe="nifty500" timeframe="1D" />);

    await waitFor(() => expect(screen.getByTestId("watch-row-ALPHA")).toBeInTheDocument());

    const toggle = screen.getByTestId("watch-hide-etfs");
    expect(toggle).toBeChecked();
    expect(screen.queryByTestId("watch-row-ETFONE")).not.toBeInTheDocument();
    expect(screen.getByTestId("watch-count")).toHaveTextContent("1 / 2");

    fireEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    await waitFor(() => expect(screen.getByTestId("watch-row-ETFONE")).toBeInTheDocument());
    expect(screen.getByTestId("watch-count")).toHaveTextContent("2 / 2");

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    await waitFor(() => expect(screen.queryByTestId("watch-row-ETFONE")).not.toBeInTheDocument());
    expect(screen.getByTestId("watch-count")).toHaveTextContent("1 / 2");
  });

  test("hiding every row shows the table empty state with a 0 count", async () => {
    mockFetchWatch.mockResolvedValue(
      taggedPayload([
        breakoutRow("ETFONE", { tags: ["ETF"] }),
        breakoutRow("ETFTWO", { tags: ["ETF"] }),
      ]),
    );
    render(() => <WatchView universe="nifty500" timeframe="1D" />);

    await waitFor(() => expect(screen.getByTestId("watch-hide-etfs")).toBeChecked());
    await waitFor(() => expect(screen.getByTestId("watch-count")).toHaveTextContent("0 / 2"));
    expect(screen.queryByTestId("watch-row-ETFONE")).not.toBeInTheDocument();
    expect(screen.queryByTestId("watch-row-ETFTWO")).not.toBeInTheDocument();
    expect(screen.getByText("No rows match the filters.")).toBeInTheDocument();
  });
});

describe("WatchView missing-value honesty", () => {
  function row(overrides: Record<string, unknown>): WatchRow {
    return {
      symbol: "NULLROW",
      setup_id: "breakout",
      trigger_level: 1000,
      invalidate_level: 900,
      base_days: 60,
      range_pct: 5,
      confidence: 70,
      status: "forming",
      end_date: "2026-09-30",
      ltp: 990,
      rel_volume: 2,
      vol_adj: 1.1,
      pct_to_trigger: 1,
      state: "armed",
      ...overrides,
    } as WatchRow;
  }

  function payload(items: WatchRow[]): WatchPayload {
    return {
      setup: "breakout",
      min_rel_volume: 0.7,
      updated_at: "2026-09-30T15:30:00+05:30",
      items,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchWatchSetups.mockResolvedValue(SETUPS);
    mockFetchMarketStatus.mockResolvedValue({
      open: true,
      holiday: false,
      now_ist: "2026-09-30T10:00:00+05:30",
      reason: "open",
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("null and non-finite breakout cells render — instead of ₹0.00 / +0.00% / NaN", async () => {
    mockFetchWatch.mockResolvedValue(
      payload([
        row({
          ltp: null,
          trigger_level: NaN,
          pct_to_trigger: null,
          rel_volume: NaN,
          vol_adj: NaN,
          base_days: null,
          status: "",
        }),
      ]),
    );
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    // The default focus gate drops rows whose distance is missing.
    fireEvent.input(within(screen.getByTestId("watch-within-pct")).getByRole("spinbutton"), {
      target: { value: "" },
    });

    await waitFor(() => expect(screen.getByTestId("watch-row-NULLROW")).toBeInTheDocument());

    expect(screen.getByTestId("watch-cell-ltp-NULLROW")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-cell-trigger_level-NULLROW")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-cell-pct_to_trigger-NULLROW")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-cell-pct_to_trigger-NULLROW")).not.toHaveTextContent("+0.00%");
    expect(screen.getByTestId("watch-cell-rel_volume-NULLROW")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-cell-rel_volume-NULLROW")).not.toHaveTextContent("NaNx");
    expect(screen.getByTestId("watch-vol-adj-NULLROW")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-vol-adj-NULLROW")).not.toHaveTextContent("NaNx");
    // Dash glyphs are unified: every missing cell uses "—", never "-".
    expect(screen.getByTestId("watch-cell-base_days-NULLROW")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-status-unknown")).toHaveTextContent("—");

    const text = screen.getByTestId("watch-row-NULLROW").textContent ?? "";
    expect(text).not.toContain("₹0.00");
    expect(text).not.toContain("NaN");
  });

  test("null/non-finite 52W cells render — and the LTP is never formatted as ₹0.00", async () => {
    const nearSetups: WatchSetup[] = [
      ...SETUPS,
      {
        id: "near_52w",
        label: "Near 52W high + accumulation",
        description: "Near-high accumulation candidates",
        default_min_rel_volume: 0.7,
      },
    ];
    mockFetchWatchSetups.mockResolvedValue(nearSetups);
    const breakout = makePayload();
    const near: WatchPayload = {
      setup: "near_52w",
      min_rel_volume: 0.7,
      updated_at: "2026-09-30T15:30:00+05:30",
      items: [
        row({
          symbol: "NEARNAN",
          setup_id: "near_52w",
          ltp: null,
          trigger_level: null,
          high_gap: NaN,
          close_gap: 0,
          obv_slope: NaN,
          updown: NaN,
          vol_ratio: NaN,
          vol_adj: NaN,
        }),
      ],
    };
    mockFetchWatch.mockImplementation((query: { setup: string }) =>
      Promise.resolve(query.setup === "near_52w" ? near : breakout),
    );
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    fireEvent.change(within(screen.getByTestId("watch-setup-select")).getByRole("combobox"), {
      target: { value: "near_52w" },
    });
    await waitFor(() => expect(screen.getByTestId("watch-row-NEARNAN")).toBeInTheDocument());

    expect(screen.getByTestId("watch-cell-ltp-NEARNAN")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-cell-high_52w-NEARNAN")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-cell-high_gap-NEARNAN")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-cell-obv_slope-NEARNAN")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-cell-updown-NEARNAN")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-cell-vol_ratio-NEARNAN")).toHaveTextContent("—");
    expect(screen.getByTestId("watch-vol-adj-NEARNAN")).toHaveTextContent("—");

    const text = screen.getByTestId("watch-row-NEARNAN").textContent ?? "";
    expect(text).not.toContain("₹0.00");
    expect(text).not.toContain("NaN");
  });
});

describe("WatchView setups consent and gate guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchWatchSetups.mockResolvedValue(SETUPS);
    mockFetchWatch.mockResolvedValue(makePayload());
    mockFetchMarketStatus.mockResolvedValue({
      open: true,
      holiday: false,
      now_ist: "2026-09-30T10:00:00+05:30",
      reason: "open",
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("a failed setups fetch is surfaced instead of silently falling back", async () => {
    mockFetchWatchSetups.mockRejectedValueOnce(new Error("setups unavailable"));
    render(() => <WatchView universe="nifty500" timeframe="1D" />);

    await waitFor(() =>
      expect(screen.getByTestId("watch-setups-error")).toHaveTextContent("setups unavailable"),
    );
    // The breakout fallback still paints, but the failure is visible.
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());
  });

  test("a typed vol-adj gate survives a late setups response", async () => {
    let releaseSetups!: (value: WatchSetup[]) => void;
    mockFetchWatchSetups.mockReturnValue(
      new Promise<WatchSetup[]>((resolve) => {
        releaseSetups = resolve;
      }),
    );
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(mockFetchWatch).toHaveBeenCalledTimes(1));

    fireEvent.input(within(screen.getByTestId("watch-relvol-input")).getByRole("spinbutton"), {
      target: { value: "1.2" },
    });
    await waitFor(() =>
      expect(mockFetchWatch).toHaveBeenLastCalledWith(
        expect.objectContaining({ minRelVolume: 1.2 }),
        expect.any(AbortSignal),
      ),
    );

    releaseSetups(SETUPS);

    await waitFor(() =>
      expect(
        within(screen.getByTestId("watch-relvol-input")).getByRole("spinbutton"),
      ).toHaveValue(1.2),
    );
    expect(mockFetchWatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ minRelVolume: 1.2 }),
      expect.any(AbortSignal),
    );
  });

  test("a non-finite vol-adj gate is ignored instead of fetching NaN", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(mockFetchWatch).toHaveBeenCalledTimes(1));
    const callsBefore = mockFetchWatch.mock.calls.length;

    fireEvent.input(within(screen.getByTestId("watch-relvol-input")).getByRole("spinbutton"), {
      target: { value: "1e-" },
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(mockFetchWatch).toHaveBeenCalledTimes(callsBefore);
    for (const [query] of mockFetchWatch.mock.calls) {
      expect(Number.isFinite((query as { minRelVolume?: number }).minRelVolume ?? 0)).toBe(true);
    }

    // The guard did not poison the gate: a valid edit still applies.
    fireEvent.input(within(screen.getByTestId("watch-relvol-input")).getByRole("spinbutton"), {
      target: { value: "1.4" },
    });
    await waitFor(() =>
      expect(mockFetchWatch).toHaveBeenLastCalledWith(
        expect.objectContaining({ minRelVolume: 1.4 }),
        expect.any(AbortSignal),
      ),
    );
  });

  test("a non-finite within-% gate is ignored instead of changing the filter", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    fireEvent.input(within(screen.getByTestId("watch-within-pct")).getByRole("spinbutton"), {
      target: { value: "1e-" },
    });
    await new Promise((resolve) => setTimeout(resolve, 40));

    // The gate remains at its previous value, so the row set is unchanged.
    expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("watch-count")).toHaveTextContent("2 / 3");
  });
});

describe("WatchView near_52w trigger date", () => {
  const NEAR_SETUPS: WatchSetup[] = [
    { id: "breakout", label: "Breakout", description: "Base breakout candidates", default_min_rel_volume: 0.7 },
    { id: "near_52w", label: "Near 52W high + accumulation", description: "Near-high accumulation candidates", default_min_rel_volume: 0.7 },
  ];

  function nearRow(overrides: Record<string, unknown>): WatchRow {
    return {
      setup_id: "near_52w",
      trigger_level: 1000,
      invalidate_level: 900,
      base_days: 0,
      range_pct: 0,
      confidence: 70,
      status: "",
      end_date: "2026-09-30",
      ltp: 990,
      rel_volume: 2.5,
      vol_adj: 1.1,
      pct_to_trigger: null,
      state: "armed",
      close_gap: 1.0,
      high_gap: -0.5,
      ...overrides,
    } as WatchRow;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchWatchSetups.mockResolvedValue(NEAR_SETUPS);
    mockFetchMarketStatus.mockResolvedValue({
      open: true,
      holiday: false,
      now_ist: "2026-09-30T10:00:00+05:30",
      reason: "open",
    });
    const breakout = makePayload();
    const near: WatchPayload = {
      setup: "near_52w",
      min_rel_volume: 0.7,
      updated_at: "2026-09-30T15:30:00+05:30",
      items: [
        nearRow({
          symbol: "APLLTD",
          trigger_level: 963.35,
          ltp: 950,
          trigger_date: "2026-11-04",
          touched: true,
        }),
        nearRow({ symbol: "NODATE", trigger_date: null }),
        nearRow({ symbol: "NOFIELD" }),
      ],
    };
    mockFetchWatch.mockImplementation((query: { setup: string }) =>
      Promise.resolve(query.setup === "near_52w" ? near : breakout),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("surfaces trigger_date next to the numeric 52W high value", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    fireEvent.change(within(screen.getByTestId("watch-setup-select")).getByRole("combobox"), {
      target: { value: "near_52w" },
    });
    await waitFor(() => expect(screen.getByTestId("watch-row-APLLTD")).toBeInTheDocument());

    const row = within(screen.getByTestId("watch-row-APLLTD"));
    expect(row.getByText("₹963.35")).toBeInTheDocument();
    expect(screen.getByTestId("watch-trigger-date-APLLTD")).toHaveTextContent("04 Nov 2026");
    expect(screen.getByTitle("52W high ₹963.35 · 04 Nov 2026")).toHaveTextContent("₹963.35");
  });

  test("renders nothing extra when trigger_date is null or missing", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await waitFor(() => expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument());

    fireEvent.change(within(screen.getByTestId("watch-setup-select")).getByRole("combobox"), {
      target: { value: "near_52w" },
    });
    await waitFor(() => expect(screen.getByTestId("watch-row-NODATE")).toBeInTheDocument());

    expect(within(screen.getByTestId("watch-row-NODATE")).getByText("₹1000.00")).toBeInTheDocument();
    expect(screen.queryByTestId("watch-trigger-date-NODATE")).not.toBeInTheDocument();
    expect(screen.queryByTestId("watch-trigger-date-NOFIELD")).not.toBeInTheDocument();
  });
});
