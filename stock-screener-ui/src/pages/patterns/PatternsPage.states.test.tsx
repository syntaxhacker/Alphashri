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

  test("results error-state Retry refetches (refresh) rather than starting a scan", async () => {
    const props = makeProps({ results: [], total: 0, error: "Failed to load pattern results" });
    r(() => <PatternsPage {...props} />);
    expect(screen.getByTestId("patterns-error-state")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("patterns-error-retry"));
    expect(props.refresh).toHaveBeenCalledTimes(1);
    expect(props.scan).not.toHaveBeenCalled();
  });
});
