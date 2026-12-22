// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { WatchPayload, WatchRow, WatchSetup } from "@/types/chartPatterns";
import {
  WATCH_GATE_DEBOUNCE_MS,
  WATCH_SEARCH_DEBOUNCE_MS,
  WatchView,
} from "./WatchView";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

const mockFetchWatchSetups = vi.fn();
const mockFetchWatch = vi.fn();
const mockFetchMarketStatus = vi.fn();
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

function row(symbol: string, pct: number, state: WatchRow["state"]): WatchRow {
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

function makePayload(): WatchPayload {
  return {
    setup: "breakout",
    min_rel_volume: 0.7,
    updated_at: "2026-09-30T15:30:00+05:30",
    items: [row("RELIANCE", 1.69, "armed"), row("TCS", -1.25, "triggered"), row("INFY", 9.09, "invalidated")],
  };
}

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}

describe("WatchView debounce", () => {
  beforeEach(() => {
    vi.useFakeTimers();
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
    vi.restoreAllMocks();
  });

  test("search input updates immediately but the table rebuild waits for the settle", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await flush();
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();

    const search = screen.getByTestId("watch-search") as HTMLInputElement;
    fireEvent.input(search, { target: { value: "rel" } });
    expect(search.value).toBe("rel");
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(WATCH_SEARCH_DEBOUNCE_MS - 1);
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(1);
    expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument();
    expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument();
  });

  test("rapid search keystrokes restart the timer instead of rebuilding per key", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await flush();
    const search = screen.getByTestId("watch-search");

    fireEvent.input(search, { target: { value: "r" } });
    await vi.advanceTimersByTimeAsync(100);
    fireEvent.input(search, { target: { value: "re" } });
    await vi.advanceTimersByTimeAsync(100);
    fireEvent.input(search, { target: { value: "rel" } });

    // 200ms after the first key, but only 0ms after the last one.
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(WATCH_SEARCH_DEBOUNCE_MS);
    expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument();
  });

  test("a vol-adj gate edit refetches only after the settle", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await flush();
    expect(mockFetchWatch).toHaveBeenCalledTimes(1);

    fireEvent.input(within(screen.getByTestId("watch-relvol-input")).getByRole("spinbutton"), {
      target: { value: "1.2" },
    });

    await vi.advanceTimersByTimeAsync(WATCH_GATE_DEBOUNCE_MS - 1);
    expect(mockFetchWatch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(mockFetchWatch).toHaveBeenCalledTimes(2);
    expect(mockFetchWatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ minRelVolume: 1.2 }),
      expect.any(AbortSignal),
    );
  });

  test("rapid gate edits coalesce into one fetch with the final value", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await flush();
    expect(mockFetchWatch).toHaveBeenCalledTimes(1);
    const gate = () =>
      within(screen.getByTestId("watch-relvol-input")).getByRole("spinbutton");

    fireEvent.input(gate(), { target: { value: "1.2" } });
    await vi.advanceTimersByTimeAsync(100);
    fireEvent.input(gate(), { target: { value: "1.5" } });

    await vi.advanceTimersByTimeAsync(WATCH_GATE_DEBOUNCE_MS - 1);
    expect(mockFetchWatch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(mockFetchWatch).toHaveBeenCalledTimes(2);
    expect(mockFetchWatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ minRelVolume: 1.5 }),
      expect.any(AbortSignal),
    );
  });

  test("Enter commits the search immediately; the next edit returns to the settle", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await flush();
    const search = screen.getByTestId("watch-search");

    fireEvent.input(search, { target: { value: "rel" } });
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();

    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument();
    expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument();

    // A later edit is a new value: the Enter commit no longer matches, so the
    // table goes back to the last settled query until the debounce catches up.
    fireEvent.input(search, { target: { value: "tcs" } });
    expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(WATCH_SEARCH_DEBOUNCE_MS);
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();
    expect(screen.queryByTestId("watch-row-RELIANCE")).not.toBeInTheDocument();
  });

  test("typing after Enter never regresses the filter to an older settled value", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await flush();
    const search = screen.getByTestId("watch-search");

    fireEvent.input(search, { target: { value: "rel" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument();

    // Extending the committed text restarts the settle timer, so the debounced
    // value is still "" here: a naive fallback would resurrect TCS.
    fireEvent.input(search, { target: { value: "reli" } });
    expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument();
    expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(WATCH_SEARCH_DEBOUNCE_MS);
    expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument();
    expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument();
  });

  test("blur does not cancel the pending search update", async () => {
    render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await flush();
    const search = screen.getByTestId("watch-search");

    fireEvent.input(search, { target: { value: "rel" } });
    fireEvent.blur(search);
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(WATCH_SEARCH_DEBOUNCE_MS);
    expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument();
  });

  test("unmount clears the pending debounce timers (nothing runs after teardown)", async () => {
    const { unmount } = render(() => <WatchView universe="nifty500" timeframe="1D" />);
    await flush();
    expect(mockFetchWatch).toHaveBeenCalledTimes(1);

    fireEvent.input(screen.getByTestId("watch-search"), { target: { value: "rel" } });
    fireEvent.input(within(screen.getByTestId("watch-relvol-input")).getByRole("spinbutton"), {
      target: { value: "1.2" },
    });

    unmount();
    // Every interval and pending debounce timer was disposed with the owner.
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(WATCH_SEARCH_DEBOUNCE_MS + WATCH_GATE_DEBOUNCE_MS);
    expect(mockFetchWatch).toHaveBeenCalledTimes(1);
  });

  test("a universe switch mid-settle applies only the latest search text", async () => {
    const [universe, setUniverse] = createSignal("nifty500");
    render(() => <WatchView universe={universe()} timeframe="1D" />);
    await flush();
    const search = screen.getByTestId("watch-search");

    fireEvent.input(search, { target: { value: "tcs" } });
    await vi.advanceTimersByTimeAsync(100);
    fireEvent.input(search, { target: { value: "rel" } });
    setUniverse("all_equity");
    await flush();

    // The superseded "tcs" value must never reach the rebuilt table.
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(WATCH_SEARCH_DEBOUNCE_MS - 1);
    expect(screen.getByTestId("watch-row-TCS")).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(1);
    expect(screen.queryByTestId("watch-row-TCS")).not.toBeInTheDocument();
    expect(screen.getByTestId("watch-row-RELIANCE")).toBeInTheDocument();
  });

  test("a universe switch with a pending gate edit ends on the latest gate", async () => {
    const [universe, setUniverse] = createSignal("nifty500");
    render(() => <WatchView universe={universe()} timeframe="1D" />);
    await flush();

    fireEvent.input(within(screen.getByTestId("watch-relvol-input")).getByRole("spinbutton"), {
      target: { value: "1.2" },
    });
    setUniverse("all_equity");
    await flush();

    await vi.advanceTimersByTimeAsync(WATCH_GATE_DEBOUNCE_MS);
    await flush();
    // The pending edit is never lost: the final query for the new scope has it
    // (the intermediate load with the previous gate is superseded by token).
    expect(mockFetchWatch).toHaveBeenLastCalledWith(
      expect.objectContaining({ universe: "all_equity", minRelVolume: 1.2 }),
      expect.any(AbortSignal),
    );
  });
});
