// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import {
  fetchPatternMatrix,
  makeHit,
  makeProps,
  r,
  resetHarness,
  testHooks,
} from "./PatternsPage.mainHarness";
import { PatternsPage } from "./PatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen, createSignal } = testHooks;

describe("PatternsPage views", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("view toggle switches between the dense list and the card grid", async () => {
    r(() => <PatternsPage {...makeProps()} />);
    expect(screen.getByTestId("patterns-list")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Grid" }));
    expect(await screen.findByTestId("patterns-grid")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-list")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-card-IRCON-falling_wedge")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    expect(await screen.findByTestId("patterns-list")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-grid")).not.toBeInTheDocument();
  });

  test("matrix view is the default and renders one row per symbol", async () => {
    fetchPatternMatrix.mockResolvedValue({
      universe: "nifty500",
      timeframes: ["5m", "1D"],
      rows: [
        {
          symbol: "IRCON",
          name: "IRCON International",
          ltp: 110,
          day_change_pct: 1.25,
          timeframes: {
            "1D": {
              direction: "bullish",
              status: "confirmed",
              count: 1,
              confidence: 80,
              patterns: ["Falling Wedge"],
              best_id: 1,
            },
          },
          hits: [makeHit()],
          best: makeHit(),
          hit_count: 1,
        },
      ],
      data_through: "2026-09-30",
    });
    r(() => <PatternsPage {...makeProps({ defaultView: "matrix" })} />);
    expect(await screen.findByTestId("patterns-symbol-matrix")).toBeInTheDocument();
    expect(await screen.findByTestId("matrix-row-IRCON")).toBeInTheDocument();
    expect(screen.getByTestId("matrix-timeframes")).toHaveTextContent("1D");
    expect(screen.queryByTestId("patterns-list")).not.toBeInTheDocument();
    // Non-live scopes keep the matrix affordance enabled.
    expect(screen.getByRole("button", { name: "Matrix" })).toBeEnabled();
  });

  test("matrix is unavailable in the live scope: toggle disabled, grid shown, no matrix fetch", async () => {
    r(() => <PatternsPage {...makeProps({ universe: "live", defaultView: "matrix" })} />);
    expect(await screen.findByTestId("patterns-grid")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-symbol-matrix")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Matrix" })).toBeDisabled();
    // The matrix endpoint rejects the non-registry `live` universe (422):
    // the page must never call it for this scope.
    expect(fetchPatternMatrix).not.toHaveBeenCalled();
  });

  test("selecting the live scope while in matrix falls back to grid and never fetches matrix for live", async () => {
    fetchPatternMatrix.mockResolvedValue({
      universe: "nifty500",
      timeframes: ["1D"],
      rows: [
        {
          symbol: "IRCON",
          name: "IRCON International",
          ltp: 110,
          day_change_pct: 1.25,
          timeframes: {
            "1D": {
              direction: "bullish",
              status: "confirmed",
              count: 1,
              confidence: 80,
              patterns: ["Falling Wedge"],
              best_id: 1,
            },
          },
          hits: [makeHit()],
          best: makeHit(),
          hit_count: 1,
        },
      ],
      data_through: "2026-09-30",
    });
    const [universe, setUniverse] = createSignal("nifty500");
    r(() => <PatternsPage {...makeProps({ defaultView: "matrix" })} universe={universe()} />);
    expect(await screen.findByTestId("patterns-symbol-matrix")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Matrix" })).toBeEnabled();

    setUniverse("live");
    expect(await screen.findByTestId("patterns-grid")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-symbol-matrix")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Matrix" })).toBeDisabled();
    expect(fetchPatternMatrix.mock.calls.map((c) => c[0])).not.toContain("live");
  });

  test("merged matrix keeps a column for a selected timeframe with zero cells", async () => {
    const hit5m = makeHit({ id: 11, timeframe: "5m" });
    const hit1d = makeHit({ id: 12, timeframe: "1D" });
    fetchPatternMatrix.mockResolvedValue({
      universe: "nifty500",
      timeframes: ["5m", "15m", "1D"],
      rows: [
        {
          symbol: "IRCON",
          name: "IRCON International",
          ltp: 110,
          day_change_pct: 1.25,
          timeframes: {
            "5m": {
              direction: "bullish",
              status: "confirmed",
              count: 1,
              confidence: 80,
              patterns: ["Falling Wedge"],
              best_id: 11,
            },
            "1D": {
              direction: "bullish",
              status: "confirmed",
              count: 1,
              confidence: 78,
              patterns: ["Falling Wedge"],
              best_id: 12,
            },
          },
          hits: [hit5m, hit1d],
          best: hit1d,
          hit_count: 2,
        },
      ],
      data_through: "2026-09-30",
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframe: "1D",
          selectedTimeframes: ["5m", "15m", "1D"],
          results: [hit5m, hit1d],
          total: 2,
        })}
      />
    ));
    expect(await screen.findByTestId("matrix-row-IRCON")).toBeInTheDocument();
    // 15m is selected but has no cells in any row: its column must still show.
    expect(screen.getByTestId("matrix-timeframes").textContent).toBe("5m,15m,1D");
  });

  test("single-timeframe matrix keeps its column when the payload has no cells for it", async () => {
    const hit15m = makeHit({ id: 15, timeframe: "15m" });
    fetchPatternMatrix.mockResolvedValue({
      universe: "nifty500",
      timeframes: ["15m"],
      rows: [
        {
          symbol: "IRCON",
          name: "IRCON International",
          ltp: 110,
          day_change_pct: 1.25,
          timeframes: {},
          hits: [hit15m],
          best: hit15m,
          hit_count: 1,
        },
      ],
      data_through: "2026-09-30",
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframe: "15m",
          selectedTimeframes: ["15m"],
          results: [hit15m],
          total: 1,
        })}
      />
    ));
    expect(await screen.findByTestId("matrix-row-IRCON")).toBeInTheDocument();
    expect(screen.getByTestId("matrix-timeframes").textContent).toBe("15m");
  });

  test("merged matrix drops columns for unselected timeframes present in stale data", async () => {
    const hit1d = makeHit({ id: 12, timeframe: "1D" });
    const hit1w = makeHit({ id: 13, timeframe: "1W" });
    fetchPatternMatrix.mockResolvedValue({
      universe: "nifty500",
      timeframes: ["1D", "1W"],
      rows: [
        {
          symbol: "IRCON",
          name: "IRCON International",
          ltp: 110,
          day_change_pct: 1.25,
          timeframes: {
            "1D": {
              direction: "bullish",
              status: "confirmed",
              count: 1,
              confidence: 78,
              patterns: ["Falling Wedge"],
              best_id: 12,
            },
            "1W": {
              direction: "bullish",
              status: "confirmed",
              count: 1,
              confidence: 70,
              patterns: ["Falling Wedge"],
              best_id: 13,
            },
          },
          hits: [hit1d, hit1w],
          best: hit1d,
          hit_count: 2,
        },
      ],
      data_through: "2026-09-30",
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          results: [hit1d],
          total: 1,
        })}
      />
    ));
    expect(await screen.findByTestId("matrix-row-IRCON")).toBeInTheDocument();
    // Pinned current behaviour: data cells alone never add an unselected TF.
    expect(screen.getByTestId("matrix-timeframes").textContent).toBe("1D");
  });

  test("merged matrix ignores a selected timeframe outside the registry", async () => {
    const hit5m = makeHit({ id: 11, timeframe: "5m" });
    const hit1d = makeHit({ id: 12, timeframe: "1D" });
    fetchPatternMatrix.mockResolvedValue({
      universe: "nifty500",
      timeframes: ["5m", "1D"],
      rows: [
        {
          symbol: "IRCON",
          name: "IRCON International",
          ltp: 110,
          day_change_pct: 1.25,
          timeframes: {
            "5m": {
              direction: "bullish",
              status: "confirmed",
              count: 1,
              confidence: 80,
              patterns: ["Falling Wedge"],
              best_id: 11,
            },
            "1D": {
              direction: "bullish",
              status: "confirmed",
              count: 1,
              confidence: 78,
              patterns: ["Falling Wedge"],
              best_id: 12,
            },
          },
          hits: [hit5m, hit1d],
          best: hit1d,
          hit_count: 2,
        },
      ],
      data_through: "2026-09-30",
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframe: "1D",
          selectedTimeframes: ["5m", "bogus", "1D"],
          results: [hit5m, hit1d],
          total: 2,
        })}
      />
    ));
    expect(await screen.findByTestId("matrix-row-IRCON")).toBeInTheDocument();
    expect(screen.getByTestId("matrix-timeframes").textContent).toBe("5m,1D");
  });

  test("merged matrix keeps a column for a selected ladder timeframe absent from the fallback registry", async () => {
    const hit5m = makeHit({ id: 11, timeframe: "5m" });
    fetchPatternMatrix.mockResolvedValue({
      universe: "nifty500",
      timeframes: ["5m"],
      rows: [
        {
          symbol: "IRCON",
          name: "IRCON International",
          ltp: 110,
          day_change_pct: 1.25,
          timeframes: {
            "5m": {
              direction: "bullish",
              status: "confirmed",
              count: 1,
              confidence: 80,
              patterns: ["Falling Wedge"],
              best_id: 11,
            },
          },
          hits: [hit5m],
          best: hit5m,
          hit_count: 1,
        },
      ],
      data_through: "2026-09-30",
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframe: "5m",
          selectedTimeframes: ["3m", "5m"],
          results: [hit5m],
          total: 1,
        })}
      />
    ));
    expect(await screen.findByTestId("matrix-row-IRCON")).toBeInTheDocument();
    // 3m is on the canonical matrix ladder but not in the pre-catalog
    // fallback registry: a zero-cell selection must still keep its column.
    expect(screen.getByTestId("matrix-timeframes").textContent).toBe("3m,5m");
  });

  test("matrix row click opens the fullscreen chart", async () => {
    fetchPatternMatrix.mockResolvedValue({
      universe: "nifty500",
      timeframes: ["1D"],
      rows: [
        {
          symbol: "IRCON",
          name: null,
          ltp: 110,
          day_change_pct: null,
          timeframes: {},
          hits: [makeHit()],
          best: makeHit(),
          hit_count: 1,
        },
      ],
      data_through: null,
    });
    r(() => <PatternsPage {...makeProps({ defaultView: "matrix" })} />);
    fireEvent.click(await screen.findByTestId("matrix-row-IRCON"));
    expect(await screen.findByTestId("patterns-fullscreen-modal")).toBeInTheDocument();
  });
});
