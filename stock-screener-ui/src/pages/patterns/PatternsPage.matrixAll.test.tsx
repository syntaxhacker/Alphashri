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

function matrixPayloadFor(
  tf: string,
  rows: Array<{ symbol: string; name: string; id: number; pattern_name?: string }>,
) {
  return {
    universe: "nifty500",
    timeframes: [tf],
    rows: rows.map(({ symbol, name, id, pattern_name }) => {
      const hit = makeHit({ id, symbol, name, timeframe: tf, ...(pattern_name ? { pattern_name } : {}) });
      return {
        symbol,
        name,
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
      };
    }),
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

function calledTfs(): string[][] {
  return fetchPatternMatrix.mock.calls.map(
    (c: unknown[]) => (c[1] as { timeframes?: string[] })?.timeframes ?? [],
  );
}

describe("PatternsPage matrix All timeframes", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  // Heavy case: mounts the whole page and waits for one matrix fetch per
  // registry timeframe plus the TF-columns/chips to settle, so under a fully
  // loaded suite it can exceed the harness's 20 s cap (~21.5 s observed). This
  // case alone gets 60 s; the assertions stay exact.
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
  }, 60_000);

  test("a symbol with hits only on a secondary timeframe appears in the All union", async () => {
    mockPerTf({
      "15m": () =>
        Promise.resolve(
          matrixPayloadFor("15m", [{ symbol: "GRASIM", name: "Grasim Industries Ltd", id: 91 }]),
        ),
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          // Primary 1D feed holds only IRCON; GRASIM has no 1D hit, so the
          // old feed∩payload narrowing dropped it from every column.
          results: [makeHit()],
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    expect(await screen.findByTestId("patterns-tfcol-15m")).toHaveTextContent("15m · 1");
    const row = screen.getByTestId("patterns-tfcol-row-GRASIM");
    expect(row).toHaveTextContent("GRASIM");
    expect(
      within(screen.getByTestId("patterns-tfcell-GRASIM-15m")).getByRole("button"),
    ).toBeInTheDocument();
    // No 1D hit for GRASIM: the primary cell is the dashed "no pattern" mark.
    const cell1d = screen.getByTestId("patterns-tfcell-GRASIM-1D");
    expect(cell1d).toHaveTextContent("·");
    expect(within(cell1d).queryByRole("button")).not.toBeInTheDocument();
    // Header counts are the payload counts, not the feed-narrowed ones.
    expect(screen.getByTestId("patterns-tfcol-5m")).toHaveTextContent("5m · 1");
    expect(screen.getByTestId("patterns-tfcol-1D")).toHaveTextContent("1D · 1");
  });

  test("search q hides secondary-only symbols that do not match and keeps matching ones", async () => {
    mockPerTf({
      "15m": () =>
        Promise.resolve(
          matrixPayloadFor("15m", [
            { symbol: "GRASIM", name: "Grasim Industries Ltd", id: 91 },
            { symbol: "SBIN", name: "State Bank of India", id: 92 },
          ]),
        ),
    });
    const base = makeProps({});
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          // Feed symbol matches q by name (the server-side q predicate),
          // so the feed is non-empty and the gate does not apply.
          results: [makeHit({ name: "IRCON Industries Ltd" })],
          filters: { ...base.filters, q: "Industries" },
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    // GRASIM matches q ("…Industries", case-insensitive) on its 15m hit
    // alone; SBIN does not match on symbol or name and stays hidden.
    expect(await screen.findByTestId("patterns-tfcol-15m")).toHaveTextContent("15m · 1");
    expect(
      within(screen.getByTestId("patterns-tfcell-GRASIM-15m")).getByRole("button"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcol-row-SBIN")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcol-row-IRCON")).toBeInTheDocument();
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

  test("a payload error for one timeframe renders its error strip and retry while the other columns render", async () => {
    // Backend degraded one TF's store read into a 200 with errors[tf] and
    // no rows: the section must surface as an errored (never toggle-hidden)
    // column, not as an empty one.
    mockPerTf({
      "5m": () =>
        Promise.resolve({
          universe: "nifty500",
          timeframes: ["5m"],
          rows: [],
          data_through: null,
          errors: { "5m": "unavailable" },
        }),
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
    expect(screen.getByTestId("patterns-matrix-all-retry-5m")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcol-5m")).toHaveAttribute("title", expect.stringContaining("failed"));
    expect(screen.getByTestId("patterns-tfcell-IRCON-5m")).toHaveTextContent("—");

    await screen.findByTestId("patterns-tfcol-1D");
    expect(
      within(screen.getByTestId("patterns-tfcell-IRCON-1D")).getByRole("button"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-matrix-error")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-matrix-all-empty")).not.toBeInTheDocument();
  });

  test("a restrictive search with no feed matches keeps every All section empty instead of substituting unfiltered hits", async () => {
    mockPerTf();
    const base = makeProps({});
    const props = makeProps({
      defaultView: "matrix",
      timeframes: TFS,
      timeframe: "1D",
      selectedTimeframes: ["1D"],
      // The filtered feed found nothing for this search text, even though
      // the feed total behind the gate is non-zero.
      results: [],
      total: 42,
      filters: { ...base.filters, q: "ZZZZZ", direction: ["bullish"] },
      matrixAllTimeframes: true,
    } as never);
    r(() => <PatternsPage {...props} />);

    // ...so the per-timeframe matrix payloads (unfiltered) must not leak in:
    // option-b gate — existing empty copy, never a blank matrix. The empty
    // surface names the cause and offers the same Clear-all recovery as
    // List/Grid (Scan stays in the toolbar, not duplicated here).
    const empty = await screen.findByTestId("patterns-matrix-all-empty");
    expect(empty).toHaveTextContent("No patterns match the current filters.");
    expect(empty).toHaveTextContent("Filters are hiding every timeframe.");
    expect(screen.queryByTestId("patterns-tfcol-5m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcell-IRCON-5m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("matrix-row-IRCON")).not.toBeInTheDocument();
    // Feed-based Showing counts are suppressed in All mode: "Showing 0 of
    // 42" would contradict the gate that just emptied every column.
    expect(screen.queryByTestId("patterns-showing-count")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("patterns-matrix-all-empty-clear-all"));
    expect(props.resetFilters).toHaveBeenCalledTimes(1);
  });

  test("a truly empty All matrix with no restrictive filters keeps the bare copy and no Clear-all", async () => {
    mockPerTf({
      "5m": () => Promise.resolve({ universe: "nifty500", timeframes: ["5m"], rows: [], data_through: null }),
      "1D": () => Promise.resolve({ universe: "nifty500", timeframes: ["1D"], rows: [], data_through: null }),
      "15m": () => Promise.resolve({ universe: "nifty500", timeframes: ["15m"], rows: [], data_through: null }),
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
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    const empty = await screen.findByTestId("patterns-matrix-all-empty");
    expect(empty).toHaveTextContent("No patterns match the current filters.");
    expect(empty).not.toHaveTextContent("Filters are hiding every timeframe.");
    expect(screen.queryByTestId("patterns-matrix-all-empty-clear-all")).not.toBeInTheDocument();
  });

  test("empty feed under a restrictive search stays empty even when a secondary payload matches q", async () => {
    mockPerTf({
      "15m": () =>
        Promise.resolve(
          matrixPayloadFor("15m", [{ symbol: "GRASIM", name: "Grasim Industries Ltd", id: 91 }]),
        ),
    });
    const base = makeProps({});
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          // No primary hit matches q, so the feed is empty: the restrictive
          // gate wins over the matching secondary payload (option b).
          results: [],
          filters: { ...base.filters, q: "grasim" },
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    expect(await screen.findByTestId("patterns-matrix-all-empty")).toHaveTextContent(
      "No patterns match the current filters.",
    );
    expect(screen.queryByTestId("patterns-tfcol-row-GRASIM")).not.toBeInTheDocument();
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

  test("sequence filter with an empty sequenced feed keeps every All section empty despite non-empty payloads", async () => {
    mockPerTf();
    const base = makeProps({});
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          // One falling-wedge hit alone cannot form the configured
          // falling_wedge -> rising_wedge sequence, so the sequenced feed
          // is empty even though the raw feed and payloads are not.
          results: [
            makeHit({
              id: 1,
              symbol: "IRCON",
              pattern_id: "falling_wedge",
              start_date: "2026-08-01",
              end_date: "2026-08-10",
            }),
          ],
          filters: {
            ...base.filters,
            sequence: true,
            pattern_id: ["falling_wedge", "rising_wedge"],
          },
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    expect(await screen.findByTestId("patterns-matrix-all-empty")).toHaveTextContent(
      "No patterns match the current filters.",
    );
    expect(screen.queryByTestId("patterns-tfcol-5m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcol-1D")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcol-15m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcell-IRCON-5m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcol-row-IRCON")).not.toBeInTheDocument();
  });

  test("sequence filter matching a subset narrows secondary payloads to sequenced symbols only", async () => {
    mockPerTf({
      "5m": () =>
        Promise.resolve(
          matrixPayloadFor("5m", [
            { symbol: "IRCON", name: "IRCON International", id: 51 },
            { symbol: "GRASIM", name: "Grasim Industries Ltd", id: 52 },
          ]),
        ),
      "15m": () =>
        Promise.resolve(
          matrixPayloadFor("15m", [{ symbol: "GRASIM", name: "Grasim Industries Ltd", id: 91 }]),
        ),
    });
    const base = makeProps({});
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          // IRCON forms falling_wedge -> rising_wedge; GRASIM has only the
          // first step, so sequencing keeps IRCON and drops GRASIM.
          results: [
            makeHit({
              id: 1,
              symbol: "IRCON",
              pattern_id: "falling_wedge",
              start_date: "2026-08-01",
              end_date: "2026-08-10",
            }),
            makeHit({
              id: 2,
              symbol: "IRCON",
              pattern_id: "rising_wedge",
              pattern_name: "Rising Wedge",
              start_date: "2026-08-15",
              end_date: "2026-08-20",
            }),
            makeHit({
              id: 3,
              symbol: "GRASIM",
              name: "Grasim Industries Ltd",
              pattern_id: "falling_wedge",
              start_date: "2026-08-01",
              end_date: "2026-08-10",
            }),
          ],
          filters: {
            ...base.filters,
            sequence: true,
            pattern_id: ["falling_wedge", "rising_wedge"],
          },
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    // Sequenced symbol shows on the secondary 5m column...
    expect(await screen.findByTestId("patterns-tfcol-5m")).toHaveTextContent("5m · 1");
    expect(
      within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tfcol-row-IRCON")).toBeInTheDocument();
    // ...but the unsequenced GRASIM payload hits (5m and 15m) must not leak
    // into any column, and the 15m column stays hidden as empty.
    expect(screen.queryByTestId("patterns-tfcol-row-GRASIM")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcell-GRASIM-5m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcell-GRASIM-15m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-tfcol-15m")).not.toBeInTheDocument();
    expect(
      within(screen.getByTestId("patterns-tfcell-IRCON-1D")).getByRole("button"),
    ).toBeInTheDocument();
  });

  test("List view with All active: clicking the 5m chip docks its hit and ArrowDown steps section bests", async () => {
    vi.stubGlobal("matchMedia", dockMatchMedia);
    try {
      mockPerTf({
        "5m": () =>
          Promise.resolve(
            matrixPayloadFor("5m", [
              { symbol: "IRCON", name: "IRCON International", id: 51, pattern_name: "Five M Wedge" },
            ]),
          ),
        "1D": () =>
          Promise.resolve(
            matrixPayloadFor("1D", [
              { symbol: "IRCON", name: "IRCON International", id: 52, pattern_name: "One D Wedge" },
            ]),
          ),
        "15m": () =>
          Promise.resolve(
            matrixPayloadFor("15m", [
              { symbol: "TCS", name: "Tata Consultancy Services", id: 53, pattern_name: "Fifteen M Wedge" },
            ]),
          ),
      });
      // The feed leads with a RELIANCE 1D hit, so filteredLatest()[0] is that
      // hit — stepping must land on section bests, never on it. The IRCON
      // feed hit shares the 1D payload best's id (same logical hit).
      const feedFirst = makeHit({
        id: 61,
        symbol: "RELIANCE",
        name: "Reliance Industries Ltd",
        pattern_id: "rising_wedge",
        pattern_name: "Feed First Wedge",
      });
      const feedIrcon1d = makeHit({ id: 52, pattern_name: "One D Wedge" });
      r(() => (
        <PatternsPage
          {...makeProps({
            defaultView: "list",
            timeframes: TFS,
            timeframe: "1D",
            selectedTimeframes: ["1D"],
            results: [feedFirst, feedIrcon1d],
            total: 2,
            matrixAllTimeframes: true,
          } as never)}
        />
      ));

      await waitFor(() =>
        expect(
          within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"),
        ).toBeInTheDocument(),
      );

      fireEvent.click(within(screen.getByTestId("patterns-tfcell-IRCON-5m")).getByRole("button"));

      expect(await screen.findByTestId("patterns-chart-dock")).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByTestId("patterns-fullscreen-active-hit")).toHaveTextContent(
          "Five M Wedge",
        ),
      );
      // Position counts the union of section bests (5m + 1D + 15m), not the feed.
      expect(screen.getByTestId("patterns-chart-position")).toHaveTextContent("1 / 3");

      fireEvent.keyDown(document.body, { key: "ArrowDown" });
      await waitFor(() =>
        expect(screen.getByTestId("patterns-chart-position")).toHaveTextContent("2 / 3"),
      );
      // Next section's best — not filteredLatest()[0] ("Feed First Wedge").
      expect(screen.getByTestId("patterns-fullscreen-active-hit")).toHaveTextContent(
        "One D Wedge",
      );

      fireEvent.keyDown(document.body, { key: "ArrowDown" });
      await waitFor(() =>
        expect(screen.getByTestId("patterns-chart-position")).toHaveTextContent("3 / 3"),
      );
      expect(screen.getByTestId("patterns-fullscreen-active-hit")).toHaveTextContent(
        "Fifteen M Wedge",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("All mode success path: header stats derive from the TF-sections union, not the primary-feed summary", async () => {
    const grasimHit = makeHit({
      id: 91, symbol: "GRASIM", name: "Grasim Industries Ltd", timeframe: "15m",
      direction: "bearish", status: "forming",
    });
    mockPerTf({
      "15m": () =>
        Promise.resolve({
          universe: "nifty500",
          timeframes: ["15m"],
          rows: [
            {
              symbol: "GRASIM",
              name: "Grasim Industries Ltd",
              ltp: 110,
              day_change_pct: 1.25,
              timeframes: {
                "15m": {
                  direction: "bearish",
                  status: "forming",
                  count: 1,
                  confidence: 78.4,
                  patterns: ["Falling Wedge"],
                  best_id: 91,
                },
              },
              hits: [grasimHit],
              best: grasimHit,
              hit_count: 1,
            },
          ],
          data_through: "2026-09-30",
        }),
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          // Primary feed (and the default SUMMARY: patterns 12 / in_view 8 /
          // confirmed 5 / bull 7 / bear 3) holds only IRCON on 1D. The All
          // sections add IRCON on 5m and GRASIM (15m-only) on top.
          results: [makeHit({ id: 52, symbol: "IRCON", timeframe: "1D" })],
          total: 1,
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    expect(await screen.findByTestId("patterns-tfcol-15m")).toHaveTextContent("15m · 1");
    await waitFor(() =>
      expect(screen.getByTestId("patterns-tfcol-5m")).toHaveTextContent("5m · 1"),
    );
    expect(screen.getByTestId("patterns-tfcol-1D")).toHaveTextContent("1D · 1");
    // Three symbol×TF incidences (Σ TF headers) over a two-symbol union.
    expect(screen.getAllByTestId(/^patterns-tfcol-row-/)).toHaveLength(2);

    // Header derivation (success path, summary present): the TF-columns
    // union is the one row-count source (IRCON, GRASIM) and is announced by
    // the surface's live region; the strip keeps the derived decision
    // counters. Confirmed = symbols with any raw-confirmed hit (IRCON only —
    // GRASIM is forming); Bull/Bear by each symbol's best hit (IRCON
    // bullish, GRASIM bearish). None of these is the primary-feed SUMMARY
    // value.
    expect(screen.getByTestId("patterns-result-count-live")).toHaveTextContent(
      "2 symbols with patterns across all timeframes",
    );
    expect(screen.queryByTestId("patterns-stat-patterns")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-stat-in_view")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-stat-confirmed")).toHaveTextContent("1");
    expect(screen.getByTestId("patterns-stat-bull_bear")).toHaveTextContent("1 / 1");
    // Scan-level facts are preserved from the base summary.
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("500");
  });
});
