import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../api/chartPatterns", async () => (await import("./chartPatternsTestFixtures")).chartPatternsApiMock());

import type { PatternHitDTO, PatternSummary } from "../types/chartPatterns";
import { streamResults, fetchResults } from "../api/chartPatterns";
import {
  getChartPatternsState,
  resetChartPatternsState,
  loadResults,
  loadMoreResults,
} from "./chartPatterns";

const mockedStreamResults = vi.mocked(streamResults);
const mockedFetchResults = vi.mocked(fetchResults);

const SUMMARY: PatternSummary = {
  scanned: 500,
  patterns: 12,
  in_view: 8,
  confirmed: 5,
  forming: 0,
  bullish: 4,
  bearish: 1,
  data_through: "2026-09-30",
};

function hit(id: number): PatternHitDTO {
  return {
    id,
    symbol: `S${id}`,
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    // Descending confidence keeps the default sort deterministic.
    confidence: 10_000 - id,
    bars_ago: 0,
  } as unknown as PatternHitDTO;
}

/** Inclusive id range, e.g. page(1, 200) = ids 1..200. */
function page(from: number, to: number): PatternHitDTO[] {
  return Array.from({ length: to - from + 1 }, (_, index) => hit(from + index));
}

function resultsPage(items: PatternHitDTO[], total: number) {
  return { items, total, summary: SUMMARY, data_through: "2026-09-30" };
}

async function settle(): Promise<void> {
  // Let the stream fallback chain finish (mocked fetches resolve immediately).
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

async function waitForState(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("timed out waiting for store state");
}

beforeEach(() => {
  vi.clearAllMocks();
  resetChartPatternsState();
  // Empty stream = deterministic GET fallback unless a test overrides it.
  mockedStreamResults.mockImplementation(async () => {});
});

afterEach(() => {
  resetChartPatternsState();
});

describe("results paging", () => {
  it("loads past the first cap and advances the window offset", async () => {
    mockedFetchResults
      .mockResolvedValueOnce(resultsPage(page(1, 200), 450))
      .mockResolvedValueOnce(resultsPage(page(201, 400), 450))
      .mockResolvedValueOnce(resultsPage(page(401, 450), 450));

    await loadResults({ offset: 0 });
    let state = getChartPatternsState();
    expect(state.results).toHaveLength(200);
    expect(state.resultsOffset).toBe(200);
    expect(state.resultsHasMore).toBe(true);

    await loadMoreResults();
    state = getChartPatternsState();
    // The second request starts where the first cap ended.
    expect(mockedFetchResults.mock.calls[1][0]).toMatchObject({ offset: 200, limit: 200 });
    expect(state.results).toHaveLength(400);
    expect(state.resultsOffset).toBe(400);
    expect(state.resultsHasMore).toBe(true);

    await loadMoreResults();
    state = getChartPatternsState();
    expect(mockedFetchResults.mock.calls[2][0]).toMatchObject({ offset: 400, limit: 200 });
    expect(state.results).toHaveLength(450);
    expect(state.resultsOffset).toBe(450);
    expect(state.resultsHasMore).toBe(false);

    // Nothing left: no fourth request.
    await loadMoreResults();
    expect(mockedFetchResults).toHaveBeenCalledTimes(3);
  });

  it("a fresh load replaces the window and resets the offset", async () => {
    mockedFetchResults
      .mockResolvedValueOnce(resultsPage(page(1, 200), 450))
      .mockResolvedValueOnce(resultsPage(page(201, 400), 450))
      .mockResolvedValueOnce(resultsPage(page(1, 200), 450));

    await loadResults({ offset: 0 });
    await loadMoreResults();
    expect(getChartPatternsState().resultsOffset).toBe(400);
    expect(getChartPatternsState().results).toHaveLength(400);

    await loadResults({ offset: 0 });
    const state = getChartPatternsState();
    expect(state.results).toHaveLength(200);
    expect(state.resultsOffset).toBe(200);
  });

  it("streaming appends keep the loaded window (offset is not reset by a flush)", async () => {
    mockedFetchResults.mockResolvedValueOnce(resultsPage(page(1, 200), 450));
    await loadResults({ offset: 0 });
    expect(getChartPatternsState().resultsOffset).toBe(200);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
      handlers.onMeta?.({ total: 450, summary: SUMMARY, data_through: "2026-09-30" });
      handlers.onItem?.(hit(201) as never);
      handlers.onItem?.(hit(202) as never);
      await gate;
      handlers.onItem?.(hit(203) as never);
      handlers.onDone?.();
    });

    const pending = loadMoreResults();
    // Longer than the 50ms coalescing window: the first batch has flushed.
    await waitForState(() => getChartPatternsState().results.length === 202);

    let state = getChartPatternsState();
    expect(mockedStreamResults).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 200 }),
      expect.anything(),
    );
    expect(state.streaming).toBe(true);
    // The first page is still mounted and the window offset did not reset.
    expect(state.results.some((entry) => entry.id === 1)).toBe(true);
    expect(state.resultsOffset).toBe(200);

    release();
    await pending;
    await settle();

    state = getChartPatternsState();
    expect(state.streaming).toBe(false);
    expect(state.results).toHaveLength(203);
    expect(state.resultsOffset).toBe(203);
    expect(state.resultsHasMore).toBe(true);
  });
});
