// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import {
  fetchSymbolChart,
  makeHit,
  makeProps,
  r,
  resetHarness,
  testHooks,
} from "./PatternsPage.appliedHarness";
import { PatternsPage } from "./PatternsPage";
import type { PatternDockSelection } from "@/hooks/usePatternUrlSync";

const { afterEach, beforeEach, describe, expect, test, cleanup, createSignal, fireEvent, screen, waitFor, vi } =
  testHooks;

const desktopMatchMedia = (query: string) => ({
  matches: query.includes("1200px"),
  media: query,
  onchange: null,
  addListener: vi.fn(),
  removeListener: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
});

const TIMEFRAMES = [
  { id: "1D", label: "1D", minutes: 1440, native: "days/1", source_tf: null, max_lookback_days: 730, min_bars: 60 },
  { id: "1h", label: "1h", minutes: 60, native: "hours/1", source_tf: null, max_lookback_days: 365, min_bars: 60 },
];

describe("PatternsPage URL dock selection bridge", () => {
  beforeEach(() => {
    resetHarness();
    vi.stubGlobal("matchMedia", desktopMatchMedia);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("a URL dock selection opens the docked chart on mount", async () => {
    fetchSymbolChart.mockResolvedValue({
      symbol: "IRCON",
      timeframe: "1D",
      candles: [{ t: "2026-09-26T09:15:00+05:30", o: 100, h: 115, l: 98, c: 112, v: 1000 }],
      overlays: [],
      hits: [makeHit()],
    });
    const [dock, setDock] = createSignal<PatternDockSelection | null>({
      symbol: "IRCON",
      timeframe: "1D",
      asOf: null,
      fromDate: null,
    });
    const onDockChange = vi.fn((next: PatternDockSelection | null) => setDock(next));
    r(() => (
      <PatternsPage
        {...makeProps({ defaultView: "list", timeframes: TIMEFRAMES })}
        dockSelection={dock()}
        setDockSelection={onDockChange}
      />
    ));

    expect(await screen.findByTestId("patterns-chart-dock")).toBeInTheDocument();
    await waitFor(() =>
      expect(fetchSymbolChart).toHaveBeenCalledWith(
        "IRCON",
        "1D",
        expect.objectContaining({ detectPatterns: true }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-active-hit")).toHaveTextContent("Falling Wedge"),
    );
    // Echo matches the adopted URL selection, so nothing was rewritten.
    expect(onDockChange).not.toHaveBeenCalled();
  });

  test("a deep-linked replay frame is carried into the chart fetch", async () => {
    fetchSymbolChart.mockResolvedValue({
      symbol: "IRCON",
      timeframe: "1h",
      candles: [],
      overlays: [],
      hits: [],
    });
    const [dock] = createSignal<PatternDockSelection | null>({
      symbol: "IRCON",
      timeframe: "1h",
      asOf: "2026-09-30T14:30",
      fromDate: "2026-06-01",
    });
    r(() => (
      <PatternsPage
        {...makeProps({ defaultView: "list", timeframes: TIMEFRAMES })}
        dockSelection={dock()}
        setDockSelection={vi.fn()}
      />
    ));
    expect(await screen.findByTestId("patterns-chart-dock")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        fetchSymbolChart.mock.calls.some(([, , options]) => {
          const opts = options as Record<string, unknown> | undefined;
          return (
            opts?.detectPatterns === true &&
            opts?.asOf === "2026-09-30T14:30" &&
            opts?.fromDate === "2026-06-01"
          );
        }),
      ).toBe(true),
    );
  });

  test("opening, changing timeframe and closing the dock report the exact selection outward", async () => {
    const [dock, setDock] = createSignal<PatternDockSelection | null>(null);
    const onDockChange = vi.fn((next: PatternDockSelection | null) => setDock(next));
    r(() => (
      <PatternsPage
        {...makeProps({ defaultView: "list", timeframes: TIMEFRAMES })}
        dockSelection={dock()}
        setDockSelection={onDockChange}
      />
    ));

    fireEvent.click(screen.getByTestId("patterns-list-row-IRCON-falling_wedge"));
    await waitFor(() =>
      expect(onDockChange).toHaveBeenLastCalledWith({
        symbol: "IRCON",
        timeframe: "1D",
        asOf: null,
        fromDate: null,
      }),
    );

    await fireEvent.change(screen.getByTestId("patterns-fullscreen-timeframe"), {
      target: { value: "1h" },
    });
    await waitFor(() =>
      expect(onDockChange).toHaveBeenLastCalledWith({
        symbol: "IRCON",
        timeframe: "1h",
        asOf: null,
        fromDate: null,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(onDockChange).toHaveBeenLastCalledWith(null));
  });

  test("a URL target of null closes an open dock without an echo write", async () => {
    const [dock, setDock] = createSignal<PatternDockSelection | null>(null);
    const onDockChange = vi.fn((next: PatternDockSelection | null) => setDock(next));
    r(() => (
      <PatternsPage
        {...makeProps({ defaultView: "list", timeframes: TIMEFRAMES })}
        dockSelection={dock()}
        setDockSelection={onDockChange}
      />
    ));

    fireEvent.click(screen.getByTestId("patterns-list-row-IRCON-falling_wedge"));
    expect(await screen.findByTestId("patterns-chart-dock")).toBeInTheDocument();
    await waitFor(() => expect(onDockChange).toHaveBeenCalledTimes(1));

    // Simulated popstate to a URL without `chart=`.
    setDock(null);
    await waitFor(() => expect(screen.queryByTestId("patterns-chart-dock")).not.toBeInTheDocument());
    expect(onDockChange).toHaveBeenCalledTimes(1);
  });
});
