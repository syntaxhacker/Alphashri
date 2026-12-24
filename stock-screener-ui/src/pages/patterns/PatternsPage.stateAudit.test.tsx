// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import { vi } from "vitest";
import {
  fetchPatternMatrix,
  fetchResults,
  makeHit,
  makeProps,
  r,
  resetHarness,
  streamResults,
  SUMMARY,
  testHooks,
} from "./PatternsPage.mainHarness";

const fetchLiveStatusMock = vi.hoisted(() => vi.fn());
vi.mock("@/state/chartPatterns", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/chartPatterns")>();
  return { ...actual, fetchLiveStatus: (...args: unknown[]) => fetchLiveStatusMock(...args) };
});

import { PatternsPage } from "./PatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, screen, waitFor, within } =
  testHooks;

function matrixPayload(rows: unknown[] = []) {
  return {
    universe: "nifty500",
    timeframes: ["1D"],
    rows,
    data_through: "2026-09-30",
  };
}

function restrictiveProps(q: string) {
  const base = makeProps({
    defaultView: "matrix",
    results: [],
    total: 0,
  });
  return {
    ...base,
    filters: { ...base.filters, q },
  };
}

describe("PatternsPage state audit: matrix and live wiring", () => {
  beforeEach(() => {
    resetHarness();
    fetchLiveStatusMock.mockResolvedValue(null);
    fetchPatternMatrix.mockResolvedValue(matrixPayload());
    fetchResults.mockResolvedValue({
      items: [],
      total: 0,
      summary: SUMMARY,
      data_through: null,
    });
    streamResults.mockImplementation(async (_query: unknown, handlers: any) => {
      handlers.onMeta?.({ total: 0, summary: SUMMARY, data_through: null });
      handlers.onDone?.();
    });
  });
  afterEach(() => cleanup());

  test("matrix first load paints the matrix skeleton, not an empty placeholder", async () => {
    fetchPatternMatrix.mockImplementation(() => new Promise(() => {}));
    r(() => <PatternsPage {...makeProps({ defaultView: "matrix", results: [], total: 0 })} />);

    const skeleton = await screen.findByTestId("patterns-skeleton-matrix");
    expect(skeleton).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-empty")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-skeleton-grid")).not.toBeInTheDocument();
  });

  test("matrix with zero rows under a restrictive search names the filter and offers Clear search", async () => {
    r(() => <PatternsPage {...restrictiveProps("zzzz")} />);

    const empty = await screen.findByTestId("patterns-empty");
    expect(await screen.findByTestId("patterns-empty-detail")).toHaveTextContent(
      'No patterns match "zzzz" in the current results.',
    );
    expect(empty).toHaveTextContent("No matches for 1 filter");
    const clear = screen.getByTestId("patterns-empty-clear-search");
    expect(clear).toHaveTextContent("Clear search");
    expect(screen.queryByTestId("patterns-empty-scan")).not.toBeInTheDocument();
  });

  test("live paused status reaches the painted live pane as a reason chip", async () => {
    fetchLiveStatusMock.mockResolvedValue({
      enabled: true,
      seed_pause_reason: "api_budget_reserve",
      seeded_symbols: 120,
      total_symbols: 501,
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          universe: "live",
          defaultView: "list",
          results: [makeHit()],
          summary: { ...SUMMARY, data_through: "2026-12-24" },
        } as never)}
      />
    ));

    const chip = await screen.findByTestId("patterns-live-paused");
    expect(chip).toHaveTextContent("Live seeding is waiting for API budget");
    expect(within(chip).getByTestId("patterns-live-paused-reason")).toHaveTextContent(
      "API budget reserve reached",
    );
    expect(screen.getByTestId("patterns-list-row-IRCON-falling_wedge")).toBeInTheDocument();
  });

  test("old data_through marks the stats strip stale; a fresh date does not", async () => {
    const oldDate = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);
    const old = r(() => (
      <PatternsPage
        {...makeProps({
          summary: { ...SUMMARY, data_through: oldDate },
        } as never)}
      />
    ));
    await waitFor(() => expect(screen.getByTestId("patterns-stat-stale")).toBeInTheDocument());
    expect(screen.getByTestId("patterns-stat-stale")).toHaveTextContent("stale");
    old.unmount();

    fetchLiveStatusMock.mockResolvedValue(null);
    const today = new Date().toISOString().slice(0, 10);
    r(() => (
      <PatternsPage
        {...makeProps({
          summary: { ...SUMMARY, data_through: today },
        } as never)}
      />
    ));
    expect(screen.queryByTestId("patterns-stat-stale")).not.toBeInTheDocument();
  });
});
