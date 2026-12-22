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

const { afterEach, beforeEach, describe, expect, test, cleanup, screen, waitFor, within } =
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

function mockAllSections() {
  fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) => {
    const tf = opts?.timeframes?.[0] ?? "";
    return Promise.resolve(matrixPayload(tf));
  });
}

const scannedCell = () => screen.getByTestId("patterns-stat-scanned");

/**
 * `Scanned` is a scan-level fact only the server summary knows. Matrix-All can
 * paint section hits before (or without) that summary; the header must say
 * "unknown" (`—`) instead of claiming a real 0-symbol scan.
 */
describe("PatternsPage Scanned stat in Matrix-All", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("an absent summary paints `—`, never 0, while section hits exist", async () => {
    mockAllSections();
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

    // Section hits really are painted: the Scanned assertion below is not
    // passing on an empty surface.
    await screen.findByTestId("patterns-tfcol-1D");
    await waitFor(() =>
      expect(
        within(screen.getByTestId("patterns-tfcell-IRCON-1D")).getByRole("button"),
      ).toBeInTheDocument(),
    );
    await waitFor(() => expect(scannedCell()).toHaveTextContent("—"));
    expect(scannedCell()).not.toHaveTextContent("0");
  });

  test("a present summary keeps the real scanned number", async () => {
    mockAllSections();
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          results: [],
          total: 0,
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    await screen.findByTestId("patterns-tfcol-1D");
    await waitFor(() => expect(scannedCell()).toHaveTextContent("500"));
  });
});
