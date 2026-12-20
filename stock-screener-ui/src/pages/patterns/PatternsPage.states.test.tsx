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

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen, waitFor, within } =
  testHooks;

const TFS = [
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
] as never;

function matrixPayload(tf: string) {
  const hit = makeHit({ id: 42, timeframe: tf });
  return {
    universe: "nifty500",
    timeframes: [tf],
    rows: [
      {
        symbol: "IRCON",
        name: "IRCON International",
        ltp: 110,
        day_change_pct: 1.25,
        timeframes: {
          [tf]: {
            direction: "bullish",
            status: "confirmed",
            count: 1,
            confidence: 80,
            patterns: ["Falling Wedge"],
            best_id: hit.id,
          },
        },
        hits: [hit],
        best: hit,
        hit_count: 1,
      },
    ],
    data_through: "2026-09-30",
  };
}

function calledTfs(): string[][] {
  return fetchPatternMatrix.mock.calls.map(
    (c: unknown[]) => (c[1] as { timeframes?: string[] })?.timeframes ?? [],
  );
}

describe("PatternsPage forced-failure states", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("single-matrix fetch rejection shows a retryable error state (not the empty placeholder) and Retry refetches", async () => {
    let fail = true;
    fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "1D";
      return fail ? Promise.reject(new Error("matrix boom")) : Promise.resolve(matrixPayload(tf));
    });
    r(() => (
      <PatternsPage
        {...makeProps({ defaultView: "matrix", results: [makeHit()], total: 1 } as never)}
      />
    ));

    const banner = await screen.findByTestId("patterns-matrix-error");
    expect(banner).toHaveTextContent("Patterns could not be loaded. Try again.");
    expect(banner).not.toHaveTextContent("matrix boom");
    // A failed matrix load is not a zero-result filter outcome.
    expect(screen.queryByTestId("patterns-empty")).not.toBeInTheDocument();
    expect(screen.queryByText(/No patterns match the current filters/i)).not.toBeInTheDocument();

    const callsBefore = fetchPatternMatrix.mock.calls.length;
    fail = false;
    fireEvent.click(screen.getByTestId("patterns-matrix-error-retry"));

    await waitFor(() =>
      expect(screen.getByTestId("matrix-row-IRCON")).toBeInTheDocument(),
    );
    expect(fetchPatternMatrix.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(screen.queryByTestId("patterns-matrix-error")).not.toBeInTheDocument();
  });

  test("Matrix-All column rejection shows a per-column Retry that refetches only that column and recovers", async () => {
    let fail5m = true;
    fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      if (tf === "5m" && fail5m) return Promise.reject(new Error("5m boom"));
      return Promise.resolve(matrixPayload(tf));
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          results: [makeHit()],
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    const error = await screen.findByTestId("patterns-matrix-all-error-5m");
    expect(error).toHaveTextContent("Patterns could not be loaded. Try again.");
    // Isolation: the healthy column renders its chip and the page is not blank.
    await screen.findByTestId("patterns-tfcol-1D");
    expect(
      within(screen.getByTestId("patterns-tfcell-IRCON-1D")).getByRole("button"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcell-IRCON-5m")).toHaveTextContent("—");

    fail5m = false;
    fireEvent.click(screen.getByTestId("patterns-matrix-all-retry-5m"));

    await waitFor(() => {
      expect(
        within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"),
      ).toBeInTheDocument();
    });
    expect(screen.queryByTestId("patterns-matrix-all-error-5m")).not.toBeInTheDocument();
    // The healthy column is still there after the retry.
    expect(
      within(screen.getByTestId("patterns-tfcell-IRCON-1D")).getByRole("button"),
    ).toBeInTheDocument();
  });

  test("All mode: results-error Retry with no rows re-requests only the failed timeframe (5m) and the column recovers", async () => {
    let fail5m = true;
    fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      if (tf === "5m" && fail5m) return Promise.reject(new Error("5m boom"));
      // 1D loads cleanly but empty, so there are no rows anywhere yet.
      if (tf === "1D") {
        return Promise.resolve({ universe: "nifty500", timeframes: ["1D"], rows: [], data_through: null });
      }
      return Promise.resolve(matrixPayload(tf));
    });
    const props = makeProps({
      defaultView: "matrix",
      timeframes: TFS,
      timeframe: "1D",
      selectedTimeframes: ["1D"],
      results: [],
      total: 0,
      error: "Failed to load pattern results",
      matrixAllTimeframes: true,
    } as never);
    r(() => <PatternsPage {...props} />);

    // The results failure owns the surface (no rows to paint under it)...
    expect(await screen.findByTestId("patterns-error-state")).toBeInTheDocument();
    // ...once both timeframe fetches have been attempted and the 5m rejection
    // has settled into its section (retryFailedSections reads section errors).
    await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalledTimes(2));

    const before = fetchPatternMatrix.mock.calls.length;
    fail5m = false;
    fireEvent.click(screen.getByTestId("patterns-error-retry"));

    // The 5m column recovers; the healthy (empty) 1D column issues no refetch.
    await waitFor(() =>
      expect(
        within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("patterns-matrix-all-error-5m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcell-IRCON-1D")).not.toBeInTheDocument();
    expect(calledTfs().slice(before)).toEqual([["5m"]]);
    expect(props.refresh).toHaveBeenCalledTimes(1);
  });

  test("All mode: results-error Retry with every timeframe failed re-requests all failed TFs and columns recover", async () => {
    let fail = true;
    fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      return fail ? Promise.reject(new Error(`${tf} boom`)) : Promise.resolve(matrixPayload(tf));
    });
    const props = makeProps({
      defaultView: "matrix",
      timeframes: TFS,
      timeframe: "1D",
      selectedTimeframes: ["1D"],
      results: [],
      total: 0,
      error: "Failed to load pattern results",
      matrixAllTimeframes: true,
    } as never);
    r(() => <PatternsPage {...props} />);

    expect(await screen.findByTestId("patterns-error-state")).toBeInTheDocument();
    await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalledTimes(2));

    const before = fetchPatternMatrix.mock.calls.length;
    fail = false;
    fireEvent.click(screen.getByTestId("patterns-error-retry"));

    await waitFor(() => {
      expect(
        within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"),
      ).toBeInTheDocument();
      expect(
        within(screen.getByTestId("patterns-tfcell-IRCON-1D")).getByRole("button"),
      ).toBeInTheDocument();
    });
    expect(screen.queryByTestId("patterns-matrix-all-error-5m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-matrix-all-error-1D")).not.toBeInTheDocument();
    expect(calledTfs().slice(before).map((t) => t[0]).sort()).toEqual(["1D", "5m"]);
  });

  test("All mode with rows: results-error banner and the failed column's error coexist without blanking the matrix", async () => {
    fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      if (tf === "5m") return Promise.reject(new Error("5m boom"));
      return Promise.resolve(matrixPayload(tf));
    });
    const props = makeProps({
      defaultView: "matrix",
      timeframes: TFS,
      timeframe: "1D",
      selectedTimeframes: ["1D"],
      results: [makeHit()],
      total: 1,
      error: "Failed to load pattern results",
      matrixAllTimeframes: true,
    } as never);
    r(() => <PatternsPage {...props} />);

    // Banner precedence with rows painted: once the healthy 1D column has
    // settled (rows exist), the results error is a banner over the matrix —
    // not the owning error-state — and the 5m failure keeps its own
    // per-column error + retry. (Asserted after settle: at mount, before
    // any rows land, the error-state legitimately owns the surface.)
    expect(await screen.findByTestId("patterns-matrix-all-error-5m")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(screen.getByTestId("patterns-tfcell-IRCON-1D")).getByRole("button"),
      ).toBeInTheDocument(),
    );
    expect(screen.getByTestId("patterns-error")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-error-state")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-matrix-all-retry-5m")).toBeInTheDocument();
    // The banner over the live matrix carries Retry (same retryLoad handler
    // as the no-rows error state): refresh + failed-section refetch.
    const callsBefore = fetchPatternMatrix.mock.calls.length;
    fireEvent.click(screen.getByTestId("patterns-error-retry"));
    expect(props.refresh).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(fetchPatternMatrix.mock.calls.length).toBeGreaterThan(callsBefore),
    );
    expect(screen.getByTestId("patterns-tfcell-IRCON-1D")).toBeInTheDocument();
  });

  test("All mode results error with live sections: stats derive from sections instead of feed zeroes", async () => {
    fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      return Promise.resolve(matrixPayload(tf));
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          results: [makeHit()],
          total: 1,
          error: "Failed to load pattern results",
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    await screen.findByTestId("patterns-tfcol-1D");
    await waitFor(() =>
      expect(screen.getByTestId("patterns-tfcol-5m")).toHaveTextContent("5m · 1"),
    );
    expect(screen.getByTestId("patterns-error-retry")).toBeInTheDocument();
    // One visible hit per section (5m payload + 1D feed) but both are IRCON:
    // the active surface's TF-column headers/live region own the row count
    // (union symbols), so the strip is checked for the derived counters
    // instead of a duplicate count.
    expect(screen.getByTestId("patterns-result-count-live")).toHaveTextContent(
      "1 symbol with patterns across all timeframes",
    );
    expect(screen.queryByTestId("patterns-stat-patterns")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-stat-in_view")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-stat-confirmed")).toHaveTextContent("1");
    expect(screen.getByTestId("patterns-stat-bull_bear")).toHaveTextContent("1 / 0");
    // Scan-level facts still come from the server summary.
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("500");
  });

  test("All mode with an absent summary still derives stats from loaded sections", async () => {
    fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      return Promise.resolve(matrixPayload(tf));
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          results: [],
          total: 0,
          summary: null,
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    await screen.findByTestId("patterns-tfcol-1D");
    // Same IRCON-on-both-TFs fixture: the union-symbol count is announced by
    // the surface once, and the strip carries only the derived counters.
    await waitFor(() =>
      expect(screen.getByTestId("patterns-result-count-live")).toHaveTextContent(
        "1 symbol with patterns across all timeframes",
      ),
    );
    expect(screen.getByTestId("patterns-stat-confirmed")).toHaveTextContent("1");
    expect(screen.getByTestId("patterns-stat-bull_bear")).toHaveTextContent("1 / 0");
  });

  test("All mode results error with empty sections keeps the existing zero stats", async () => {
    fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      return Promise.resolve({ universe: "nifty500", timeframes: [tf], rows: [], data_through: null });
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          results: [],
          total: 0,
          error: "Failed to load pattern results",
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    expect(await screen.findByTestId("patterns-error-state")).toBeInTheDocument();
    // Empty sections: the error owns the surface (no results live region), so
    // the strip is checked for the existing zero counters and the duplicate
    // row counters stay gone.
    expect(screen.queryByTestId("patterns-stat-patterns")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-stat-in_view")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-stat-confirmed")).toHaveTextContent("0");
    expect(screen.getByTestId("patterns-stat-bull_bear")).toHaveTextContent("0 / 0");
  });

  test("results error-state Retry refetches (refresh) rather than starting a scan", async () => {
    const props = makeProps({ results: [], total: 0, error: "Failed to load pattern results" });
    r(() => <PatternsPage {...props} />);
    expect(screen.getByTestId("patterns-error-state")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("patterns-error-retry"));
    expect(props.refresh).toHaveBeenCalledTimes(1);
    expect(props.scan).not.toHaveBeenCalled();
  });
});
