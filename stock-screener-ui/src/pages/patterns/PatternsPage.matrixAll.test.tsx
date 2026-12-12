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

const { afterEach, beforeEach, describe, expect, test, cleanup, screen, waitFor, within, createSignal } =
  testHooks;

const TFS = [
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
  { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
] as never;

function matrixPayload(tf: string, hitTf: string) {
  const hit = makeHit({ id: tf.length * 10 + hitTf.length, timeframe: hitTf });
  return {
    universe: "nifty500",
    timeframes: [hitTf],
    rows: [
      {
        symbol: "IRCON",
        name: "IRCON International",
        ltp: 110,
        day_change_pct: 1.25,
        timeframes: {
          [hitTf]: {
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

function mockPerTf(overrides: Record<string, () => Promise<unknown>> = {}) {
  fetchPatternMatrix.mockImplementation((_universe: string, opts: { timeframes?: string[] }) => {
    const tf = opts?.timeframes?.[0] ?? "";
    const override = overrides[tf];
    if (override) return override();
    if (tf === "15m") {
      return Promise.resolve({ universe: "nifty500", timeframes: ["15m"], rows: [], data_through: null });
    }
    return Promise.resolve(matrixPayload(tf, tf));
  });
}

function calledTfs(): string[][] {
  return fetchPatternMatrix.mock.calls.map(
    (c: unknown[]) => (c[1] as { timeframes?: string[] })?.timeframes ?? [],
  );
}

describe("PatternsPage matrix All timeframes", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("selecting All fetches each registry timeframe and renders a headed section per timeframe", async () => {
    mockPerTf();
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          results: [makeHit(), makeHit({ id: 7, timeframe: "5m" })],
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    expect(await screen.findByTestId("patterns-matrix-all-section-5m")).toBeInTheDocument();
    expect(await screen.findByTestId("patterns-matrix-all-section-1D")).toBeInTheDocument();
    expect(await screen.findByTestId("patterns-matrix-all-section-15m")).toBeInTheDocument();
    // Sections mount in their loading state first; wait for rows to settle.
    await waitFor(() =>
      expect(
        within(screen.getByTestId("patterns-matrix-all-section-5m")).getByTestId("matrix-row-IRCON"),
      ).toBeInTheDocument(),
    );

    expect(screen.getByTestId("patterns-matrix-all-header-5m")).toHaveTextContent("5m");
    expect(screen.getByTestId("patterns-matrix-all-header-5m")).toHaveTextContent("1 pattern");
    expect(screen.getByTestId("patterns-matrix-all-header-1D")).toHaveTextContent("1D");
    expect(screen.getByTestId("patterns-matrix-all-header-15m")).toHaveTextContent("0 patterns");

    // One matrix fetch per registry timeframe, each scoped to a single TF.
    await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalledTimes(3));
    expect(calledTfs().map((t) => t[0]).sort()).toEqual(["15m", "1D", "5m"]);
    expect(calledTfs().every((t) => t.length === 1)).toBe(true);

    const section5m = screen.getByTestId("patterns-matrix-all-section-5m");
    expect(within(section5m).getByTestId("matrix-timeframes")).toHaveTextContent("5m");
    expect(within(section5m).getByTestId("matrix-row-IRCON")).toBeInTheDocument();

    // Empty timeframe keeps its section with the existing empty copy.
    const section15m = screen.getByTestId("patterns-matrix-all-section-15m");
    expect(within(section15m).getByTestId("patterns-matrix-all-empty-15m")).toHaveTextContent(
      "No patterns match the current filters.",
    );
  });

  test("one timeframe rejecting renders its section error while the other sections render", async () => {
    mockPerTf({ "5m": () => Promise.reject(new Error("5m boom")) });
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
    // Existing Patterns failure copy (raw detail stays in the hook state).
    expect(error).toHaveTextContent("Patterns could not be loaded. Try again.");
    expect(screen.getByTestId("patterns-matrix-all-section-5m")).toBeInTheDocument();

    const section1D = await screen.findByTestId("patterns-matrix-all-section-1D");
    expect(within(section1D).getByTestId("matrix-row-IRCON")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-matrix-error")).not.toBeInTheDocument();
  });

  test("a restrictive search with no feed matches keeps every All section empty instead of substituting unfiltered hits", async () => {
    mockPerTf();
    const base = makeProps({});
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          // The filtered feed found nothing for this search text...
          results: [],
          filters: { ...base.filters, q: "ZZZZZ" },
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    // ...so the per-timeframe matrix payloads (unfiltered) must not leak in.
    expect(await screen.findByTestId("patterns-matrix-all-section-5m")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("patterns-matrix-all-empty-5m")).toHaveTextContent(
        "No patterns match the current filters.",
      ),
    );
    expect(screen.getByTestId("patterns-matrix-all-header-5m")).toHaveTextContent("0 patterns");
    expect(screen.getByTestId("patterns-matrix-all-header-1D")).toHaveTextContent("0 patterns");
    expect(screen.queryByTestId("matrix-row-IRCON")).not.toBeInTheDocument();
  });

  test("with no restrictive filter an empty feed still browses the per-timeframe payloads", async () => {
    mockPerTf();
    const base = makeProps({});
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          // Primary 1D feed is empty, but nothing narrows the set (sort is
          // ordering-only), so other timeframes' hits legitimately show.
          results: [],
          filters: { ...base.filters, sort: "breakout" },
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    expect(await screen.findByTestId("patterns-matrix-all-section-5m")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(screen.getByTestId("patterns-matrix-all-section-5m")).getByTestId("matrix-row-IRCON"),
      ).toBeInTheDocument(),
    );
  });

  test("switching All back to a single timeframe restores the single matrix without refetching that timeframe", async () => {
    mockPerTf();
    const [all, setAll] = createSignal(true);
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          results: [makeHit(), makeHit({ id: 7, timeframe: "5m" })],
          matrixAllTimeframes: all(),
          setMatrixAllTimeframes: setAll,
        } as never)}
      />
    ));

    expect(await screen.findByTestId("patterns-matrix-all-section-1D")).toBeInTheDocument();
    await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalledTimes(3));

    setAll(false);

    expect(await screen.findByTestId("patterns-symbol-matrix")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("matrix-timeframes")).toHaveTextContent("1D"),
    );
    expect(screen.queryByTestId("patterns-matrix-all-section-1D")).not.toBeInTheDocument();
    // The 1D payload is already cached from the All fetch: no new request.
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(3);
  });
});
