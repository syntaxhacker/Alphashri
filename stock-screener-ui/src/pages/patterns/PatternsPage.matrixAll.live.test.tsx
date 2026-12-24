// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import {
  fetchPatternMatrix,
  fetchResults,
  makeHit,
  makeProps,
  r,
  resetHarness,
  testHooks,
} from "./PatternsPage.mainHarness";
import { PatternsPage } from "./PatternsPage";

const { afterEach, beforeEach, cleanup, describe, expect, screen, test, waitFor, within } = testHooks;

const TFS = [
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
  { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
] as never;

function matrixPayload(tf: string) {
  const hit = makeHit({ id: tf.length * 10, timeframe: tf });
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

describe("PatternsPage matrix All live overlay", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test(
    "a live pseudo-universe hit badges its matrix cell over the batch chip",
    async () => {
      fetchPatternMatrix.mockImplementation((_universe: string, opts: { timeframes?: string[] }) =>
        Promise.resolve(matrixPayload(opts?.timeframes?.[0] ?? "1D")),
      );
      const liveHit = makeHit({
        id: 501,
        symbol: "IRCON",
        timeframe: "5m",
        pattern_name: "Bull Flag",
      });
      fetchResults.mockImplementation((query: { universe?: string } = {}) =>
        Promise.resolve(
          query.universe === "live"
            ? { items: [liveHit], total: 1, data_through: null }
            : { items: [], total: 0, data_through: null },
        ),
      );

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

      const badge = await screen.findByTestId("patterns-tflive-IRCON-5m");
      expect(badge).toHaveTextContent("LIVE");
      // The batch chip stays the base value under the overlay.
      await waitFor(() =>
        expect(
          within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"),
        ).toBeInTheDocument(),
      );
      // The overlay queried the live pseudo-universe, not the batch universe.
      expect(
        fetchResults.mock.calls.some(
          (call: Array<{ universe?: string } | undefined>) => call[0]?.universe === "live",
        ),
      ).toBe(true);
    },
    60_000,
  );

  test(
    "does not poll the live pseudo-universe when the All-timeframes matrix is not visible",
    async () => {
      fetchPatternMatrix.mockImplementation((_universe: string, opts: { timeframes?: string[] }) =>
        Promise.resolve(matrixPayload(opts?.timeframes?.[0] ?? "1D")),
      );
      fetchResults.mockResolvedValue({ items: [], total: 0, data_through: null });

      r(() => (
        <PatternsPage
          {...makeProps({
            defaultView: "matrix",
            timeframes: TFS,
            timeframe: "1D",
            selectedTimeframes: ["1D"],
            results: [makeHit()],
            matrixAllTimeframes: false,
          } as never)}
        />
      ));

      await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalled());
      expect(
        fetchResults.mock.calls.some(
          (call: Array<{ universe?: string } | undefined>) => call[0]?.universe === "live",
        ),
      ).toBe(false);
    },
    60_000,
  );
});
