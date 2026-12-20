// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import {
  SUMMARY,
  fetchResults,
  makeHit,
  makeProps,
  r,
  resetHarness,
  streamResults,
  testHooks,
} from "./PatternsPage.mainHarness";
import { PatternsPage } from "./PatternsPage";
import {
  getChartPatternsState,
  loadResults,
  resetChartPatternsState,
  subscribe,
} from "@/state/chartPatterns";
import { onCleanup, onMount } from "solid-js";
import type { PatternHitDTO } from "@/types/chartPatterns";

const { afterEach, beforeEach, describe, expect, test, vi, cleanup, fireEvent, screen, waitFor, createSignal } =
  testHooks;

function hitRange(from: number, to: number): PatternHitDTO[] {
  return Array.from({ length: to - from + 1 }, (_, index) =>
    makeHit({ id: from + index, symbol: `P${from + index}`, timeframe: "1D" }),
  );
}

function resultsPage(items: PatternHitDTO[], total: number) {
  return { items, total, summary: SUMMARY, data_through: "2026-09-30" };
}

/** Renders the page from the live store so appended pages reach its props. */
function StorePage() {
  const [snapshot, setSnapshot] = createSignal(getChartPatternsState());
  onMount(() => {
    const unsubscribe = subscribe(() => setSnapshot(getChartPatternsState()));
    onCleanup(unsubscribe);
  });
  return (
    <PatternsPage {...makeProps({ results: snapshot().results, total: snapshot().total })} />
  );
}

describe("PatternsPage results paging", () => {
  beforeEach(async () => {
    resetHarness();
    resetChartPatternsState();
    // Empty stream = deterministic GET fallback.
    vi.mocked(streamResults).mockImplementation(async () => {});
    vi.mocked(fetchResults).mockResolvedValue(resultsPage(hitRange(1, 200), 450));
    await loadResults({ offset: 0 });
  });

  afterEach(() => {
    cleanup();
    resetChartPatternsState();
  });

  test("Load more appends the next page to the visible results", async () => {
    r(() => <StorePage />);
    expect(await screen.findByTestId("patterns-page-count")).toHaveTextContent("Page 1 of 3");
    expect(screen.getByTestId("patterns-showing-count")).toHaveTextContent("Showing 200 of 450");
    expect(screen.getAllByTestId(/^patterns-list-row-/)).toHaveLength(200);

    vi.mocked(fetchResults).mockResolvedValueOnce(resultsPage(hitRange(201, 400), 450));
    fireEvent.click(screen.getByTestId("patterns-load-more"));

    await waitFor(() =>
      expect(screen.getAllByTestId(/^patterns-list-row-/)).toHaveLength(400),
    );
    // Appended, not replaced: the first page stays and the second page lands.
    expect(screen.getByTestId("patterns-list-row-P1-falling_wedge")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-list-row-P201-falling_wedge")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-showing-count")).toHaveTextContent("Showing 400 of 450");
    expect(screen.getByTestId("patterns-page-count")).toHaveTextContent("Page 2 of 3");
  });
});
