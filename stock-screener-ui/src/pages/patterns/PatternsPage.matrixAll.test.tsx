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

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen, waitFor, within, createSignal } =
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

  test("selecting All fetches each registry timeframe and renders one TF-columns matrix", async () => {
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

    expect(await screen.findByTestId("patterns-tfcol-5m")).toBeInTheDocument();
    expect(await screen.findByTestId("patterns-tfcol-1D")).toBeInTheDocument();
    // 15m payload is empty: hidden by default behind the Show-empty toggle.
    expect(screen.queryByTestId("patterns-tfcol-15m")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcolumns-toggle-empty")).toHaveTextContent("Show empty TFs (1)");
    // Single matrix: no stacked per-timeframe sections.
    expect(screen.queryAllByTestId(/^patterns-matrix-all-section-/)).toHaveLength(0);
    // Columns settle from their loading state; wait for IRCON's 5m chip.
    await waitFor(() =>
      expect(
        within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"),
      ).toBeInTheDocument(),
    );

    expect(screen.getByTestId("patterns-tfcol-5m")).toHaveTextContent("5m · 1");
    expect(screen.getByTestId("patterns-tfcol-1D")).toHaveTextContent("1D · 1");
    // Visible display order is reverse registry order (higher timeframes
    // first) minus the hidden 15m; the fetch order below stays registry
    // order (data layer unchanged).
    expect(
      screen.getAllByRole("columnheader").slice(1).map((h) => h.getAttribute("data-testid")),
    ).toEqual(["patterns-tfcol-1D", "patterns-tfcol-5m"]);

    // Toggle reveals the empty 15m column at the head of the reversed order.
    fireEvent.click(screen.getByTestId("patterns-tfcolumns-toggle-empty"));
    expect(screen.getByTestId("patterns-tfcol-15m")).toHaveTextContent("15m · 0");
    expect(
      screen.getAllByRole("columnheader").slice(1).map((h) => h.getAttribute("data-testid")),
    ).toEqual(["patterns-tfcol-15m", "patterns-tfcol-1D", "patterns-tfcol-5m"]);

    // One matrix fetch per registry timeframe, each scoped to a single TF.
    await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalledTimes(3));
    expect(calledTfs().map((t) => t[0]).sort()).toEqual(["15m", "1D", "5m"]);
    expect(calledTfs().every((t) => t.length === 1)).toBe(true);

    // IRCON is one union row; its 5m and 1D cells carry chips, 15m is dashed.
    expect(screen.getByTestId("patterns-tfcol-row-IRCON")).toHaveTextContent("IRCON");
    expect(within(screen.getByTestId("patterns-tfcell-IRCON-1D")).getByRole("button")).toBeInTheDocument();
    const cell15m = screen.getByTestId("patterns-tfcell-IRCON-15m");
    expect(cell15m).toHaveTextContent("·");
    expect(within(cell15m).queryByRole("button")).not.toBeInTheDocument();
  });

  test("one timeframe rejecting renders its column error while the other columns render", async () => {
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
    expect(screen.getByTestId("patterns-tfcol-5m")).toHaveAttribute("title", expect.stringContaining("failed"));
    expect(screen.getByTestId("patterns-tfcell-IRCON-5m")).toHaveTextContent("—");

    await screen.findByTestId("patterns-tfcol-1D");
    expect(
      within(screen.getByTestId("patterns-tfcell-IRCON-1D")).getByRole("button"),
    ).toBeInTheDocument();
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

    // ...so the per-timeframe matrix payloads (unfiltered) must not leak in:
    // option-b gate — existing empty copy, never a blank matrix.
    expect(await screen.findByTestId("patterns-matrix-all-empty")).toHaveTextContent(
      "No patterns match the current filters.",
    );
    expect(screen.queryByTestId("patterns-tfcol-5m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcell-IRCON-5m")).not.toBeInTheDocument();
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

    expect(await screen.findByTestId("patterns-tfcol-5m")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"),
      ).toBeInTheDocument(),
    );
  });

  test("All active in List view renders the TF-columns matrix in place instead of list rows", async () => {
    mockPerTf();
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "list",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          results: [makeHit(), makeHit({ id: 7, timeframe: "5m" })],
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    expect(await screen.findByTestId("patterns-tfcol-5m")).toBeInTheDocument();
    expect(await screen.findByTestId("patterns-tfcol-1D")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("patterns-list-row-IRCON-falling_wedge")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-symbol-matrix")).not.toBeInTheDocument();
    await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalledTimes(3));
  });

  test("All active in Grid view renders the TF-columns matrix in place instead of cards", async () => {
    mockPerTf();
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "grid",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          results: [makeHit(), makeHit({ id: 7, timeframe: "5m" })],
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    expect(await screen.findByTestId("patterns-tfcol-5m")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("patterns-card-IRCON-falling_wedge")).not.toBeInTheDocument();
    await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalledTimes(3));
  });

  test("a restrictive search in List view with All active keeps the existing empty copy", async () => {
    mockPerTf();
    const base = makeProps({});
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "list",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          results: [],
          filters: { ...base.filters, q: "ZZZZZ" },
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    expect(await screen.findByTestId("patterns-matrix-all-empty")).toHaveTextContent(
      "No patterns match the current filters.",
    );
    expect(screen.queryByTestId("patterns-tfcol-5m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-list-row-IRCON-falling_wedge")).not.toBeInTheDocument();
  });

  test("exiting All from List view returns to the List rows", async () => {
    mockPerTf();
    const [all, setAll] = createSignal(true);
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "list",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          results: [makeHit()],
          matrixAllTimeframes: all(),
          setMatrixAllTimeframes: setAll,
        } as never)}
      />
    ));

    expect(await screen.findByTestId("patterns-tfcol-1D")).toBeInTheDocument();
    await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalledTimes(3));

    setAll(false);

    expect(await screen.findByTestId("patterns-list-row-IRCON-falling_wedge")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcol-1D")).not.toBeInTheDocument();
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

    expect(await screen.findByTestId("patterns-tfcol-1D")).toBeInTheDocument();
    await waitFor(() => expect(fetchPatternMatrix).toHaveBeenCalledTimes(3));

    setAll(false);

    expect(await screen.findByTestId("patterns-symbol-matrix")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("matrix-timeframes")).toHaveTextContent("1D"),
    );
    expect(screen.queryByTestId("patterns-tfcol-1D")).not.toBeInTheDocument();
    // The 1D payload is already cached from the All fetch: no new request.
    expect(fetchPatternMatrix).toHaveBeenCalledTimes(3);
  });
});
