// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import {
  fetchPatternMatrix,
  makeHit,
  makeProps,
  r,
  resetHarness,
  SUMMARY,
  testHooks,
} from "./PatternsPage.mainHarness";
import { PatternsPage } from "./PatternsPage";
import { fetchMatrixForTimeframe, getSharedPatternMatrixCache } from "./patternMatrix";
import type { PatternMatrixResponse } from "@/types/chartPatterns";

const { afterEach, beforeEach, describe, expect, test, cleanup, createSignal, screen, waitFor } =
  testHooks;

const TFS = [
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
] as never;

function emptyPayload(tf: string): PatternMatrixResponse {
  return { universe: "nifty500", timeframes: [tf], rows: [], data_through: null };
}

function payloadWith(tf: string, hit: ReturnType<typeof makeHit>): PatternMatrixResponse {
  return {
    universe: "nifty500",
    timeframes: [tf],
    rows: [
      {
        symbol: hit.symbol,
        name: hit.name,
        ltp: 100,
        day_change_pct: 1,
        timeframes: {
          [tf]: {
            direction: hit.direction,
            status: hit.status,
            count: 1,
            confidence: hit.confidence,
            patterns: [hit.pattern_name],
            best_id: hit.id,
          },
        },
        hits: [hit],
        best: hit,
        hit_count: 1,
      },
    ],
    data_through: "2026-09-30",
  } as PatternMatrixResponse;
}

function tfsCalled(tf: string): string[][] {
  return fetchPatternMatrix.mock.calls
    .map((c: unknown[]) => (c[1] as { timeframes?: string[] })?.timeframes ?? [])
    .filter((ids) => ids[0] === tf);
}

/**
 * Investigation: a scan completed outside this page instance (another tab, or
 * a previous mount inside the shared cache's 60s TTL) rewrites the stored hits
 * and bumps `summary.last_scan_at`. The All view must refetch its sections for
 * the new stamp. A pre-scan matrix entry cached before the summary landed is
 * null-stamped, and the stamp-aware join treats a null stamp as "joins any".
 */
describe("PatternsPage Matrix-All post-scan refresh", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("a changed scan stamp refetches a null-stamped pre-scan section", async () => {
    const ircon1d = makeHit({ id: 81, symbol: "IRCON", timeframe: "1D", pattern_name: "Falling Wedge" });
    const bbb5m = makeHit({ id: 82, symbol: "BBB", timeframe: "5m", pattern_name: "Double Bottom" });
    let postScan = false;
    fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      if (!postScan) return Promise.resolve(emptyPayload(tf));
      return Promise.resolve(tf === "1D" ? payloadWith("1D", ircon1d) : payloadWith("5m", bbb5m));
    });

    // Pre-scan 1D payload cached before the summary arrived: null stamp.
    await fetchMatrixForTimeframe(getSharedPatternMatrixCache(), "nifty500", "1D", null);

    const [stamp, setStamp] = createSignal("2026-12-22T09:00:00");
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
        summary={{ ...SUMMARY, last_scan_at: stamp() } as never}
      />
    ));

    // Pre-scan: both sections are empty, so the All surface is the empty copy.
    expect(await screen.findByTestId("patterns-matrix-all-empty")).toBeInTheDocument();

    // The scan completes elsewhere: only the summary stamp changes.
    postScan = true;
    setStamp("2026-12-22T09:05:00");

    // Sanity: the stamp change really does rerun the All effect for the
    // stamped 5m entry, and its scanned payload renders.
    await waitFor(() => expect(tfsCalled("5m")).toHaveLength(2));
    expect(await screen.findByTestId("patterns-tfcol-row-BBB")).toBeInTheDocument();

    // The 1D entry was cached with a null stamp, so it joined the new stamp
    // instead of refetching; the scanned 1D payload never reaches the matrix.
    const ircon = screen.queryByTestId("patterns-tfcol-row-IRCON");
    if (!ircon) {
      throw new Error(
        `Post-scan 1D row missing: /matrix was requested ${tfsCalled("1D").length} time(s) for 1D ` +
          `(null-stamped pre-scan cache entry joined instead of refetched), while 5m was ` +
          `requested ${tfsCalled("5m").length} time(s) under the new stamp.`,
      );
    }
    expect(ircon).toBeInTheDocument();
  });
});
