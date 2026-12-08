// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import {
  fetchSymbolChart,
  makeHit,
  makeProps,
  r,
  resetHarness,
  testHooks,
} from "./PatternsPage.mainHarness";
import { PatternsPage } from "./PatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen, waitFor, vi } = testHooks;

type ChartStubPayload = {
  symbol: string;
  timeframe: string;
  candles: unknown[];
  overlays: unknown[];
  hits: ReturnType<typeof makeHit>[];
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const dockMatchMedia = (query: string) => ({
  matches: query.includes("1200px"),
  media: query,
  onchange: null,
  addListener: vi.fn(),
  removeListener: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
});

describe("PatternsPage symbol hover", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("hovering a symbol previews its chart in the dock before pinning", async () => {
    vi.stubGlobal("matchMedia", dockMatchMedia);
    try {
      const first = makeHit({
        id: 11,
        symbol: "IRCON",
        pattern_id: "falling_wedge",
        pattern_name: "Falling Wedge",
        start_date: "2026-04-26",
      });
      const second = makeHit({
        id: 22,
        symbol: "RELIANCE",
        pattern_id: "rising_wedge",
        pattern_name: "Rising Wedge",
        start_date: "2026-07-01",
      });
      const phase2Hit = makeHit({
        id: 33,
        symbol: "IRCON",
        pattern_id: "rising_wedge",
        pattern_name: "Live Detected Wedge",
        start_date: "2026-07-01",
      });
      const phase2 = deferred<ChartStubPayload>();
      fetchSymbolChart.mockImplementation((...args: unknown[]) => {
        const opts = args[2] as { detectPatterns?: boolean } | undefined;
        return opts?.detectPatterns
          ? phase2.promise
          : Promise.resolve({
              symbol: "IRCON",
              timeframe: "1D",
              candles: [],
              overlays: [],
              hits: [],
            });
      });
      r(() => <PatternsPage {...makeProps({ results: [first, second], total: 2 })} />);

      fireEvent.mouseEnter(screen.getByTestId(/^patterns-list-tv-IRCON-wrap/));
      expect(
        await screen.findByTestId("patterns-chart-dock", {}, { timeout: 3000 }),
      ).toBeInTheDocument();
      // The dock paints on the phase-1 (candles-only) call; wait for the live
      // phase-2 request rather than asserting whichever call recorded first.
      await waitFor(
        () =>
          expect(fetchSymbolChart).toHaveBeenCalledWith(
            "IRCON",
            "1D",
            expect.objectContaining({ detectPatterns: true }),
          ),
        { timeout: 3000 },
      );
      phase2.resolve({
        symbol: "IRCON",
        timeframe: "1D",
        candles: [],
        overlays: [],
        hits: [phase2Hit],
      });
      await waitFor(() =>
        expect(screen.getByTestId("patterns-fullscreen-active-hit")).toHaveTextContent(
          "Live Detected Wedge",
        ),
      );
      expect(screen.getByTestId("patterns-chart-dock")).toBeInTheDocument();
      expect(screen.queryByTestId("patterns-fullscreen-loading")).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("unmount cancels a pending hover preview timer", async () => {
    vi.stubGlobal("matchMedia", dockMatchMedia);
    try {
      const first = makeHit({ id: 11, symbol: "IRCON", pattern_id: "falling_wedge" });
      const { unmount } = r(() => <PatternsPage {...makeProps({ results: [first], total: 1 })} />);
      await new Promise((resolve) => setTimeout(resolve, 0));
      fireEvent.mouseEnter(screen.getByTestId(/^patterns-list-tv-IRCON-wrap/));
      // The 300ms preview debounce is pending; disposing the page must clear
      // it so no chart fetch fires after unmount.
      expect(fetchSymbolChart).not.toHaveBeenCalled();
      unmount();
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(fetchSymbolChart).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("hover does not override a pinned chart", async () => {
    vi.stubGlobal("matchMedia", dockMatchMedia);
    try {
      const first = makeHit({
        id: 11,
        symbol: "IRCON",
        pattern_id: "falling_wedge",
        pattern_name: "Falling Wedge",
        start_date: "2026-04-26",
      });
      const second = makeHit({
        id: 22,
        symbol: "RELIANCE",
        pattern_id: "rising_wedge",
        pattern_name: "Rising Wedge",
        start_date: "2026-07-01",
      });
      r(() => <PatternsPage {...makeProps({ results: [first, second], total: 2 })} />);

      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      await waitFor(() => expect(fetchSymbolChart.mock.calls.length).toBeGreaterThanOrEqual(2));
      const before = fetchSymbolChart.mock.calls.length;
      fireEvent.mouseEnter(screen.getByTestId(/^patterns-list-tv-RELIANCE-wrap/));
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(fetchSymbolChart.mock.calls.length).toBe(before);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
