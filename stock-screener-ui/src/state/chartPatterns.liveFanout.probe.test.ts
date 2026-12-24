/**
 * Fan-out probe for incoming live pattern hits.
 *
 * Drives 50 live hits over 5s through the real `/results/stream` subscription
 * path in `chartPatterns.ts` and counts, for every store notification, the
 * derived recomputations the Patterns page performs on the results feed:
 *
 *  - sorted feed  — `usePatternsPage.ts` `sequencedResults`
 *                   (`sequenceHits` + `mergeNewestFirst`, full sort on fallback)
 *  - matrix merge — `usePatternsPage.ts` `matrixRows` (`buildMatrixRows`)
 *  - grid map     — `PatternGrid.tsx` `rows` (identity-keyed row map with
 *                   object reuse via `sameHit`)
 *
 * The same 50 hits are replayed twice through the same code: once in a generic
 * universe (the pre-fix path: 50ms window, plain merge) and once in the live
 * pseudo-universe (the fix: wider live window + identity-aware merge). Both
 * runs are driven with fake timers, so the counts are structural and
 * deterministic; no wall time is asserted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/chartPatterns", async () => (await import("./chartPatternsTestFixtures")).chartPatternsApiMock());

import type { PatternHitDTO, PatternSummary } from "../types/chartPatterns";
import { streamResults } from "../api/chartPatterns";
import {
  getChartPatternsState,
  loadResults,
  resetChartPatternsState,
  setUniverse,
  sortStreamedHits,
  subscribe,
  subscribeToFields,
} from "./chartPatterns";
import {
  buildMatrixRows,
  mergeNewestFirst,
  sequenceHits,
  type MatrixHitInput,
  type SequenceFilterArgs,
} from "../pages/patterns/patternsDerived";
import { sortHitsNewest } from "../components/patterns/selectLastN";
import type { PatternMatrixRow } from "../components/patterns/symbolMatrix";

const mockedStreamResults = vi.mocked(streamResults);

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

const BASE_HITS = 120;
/** Hits streamed in the measured live window. */
const LIVE_HITS = 50;
/** 20 re-emits of painted rows, 10 enriched updates, 20 brand-new hits. */
const IDENTICAL_REEMITS = 20;
const ENRICHED_UPDATES = 10;
const NEW_HITS = LIVE_HITS - IDENTICAL_REEMITS - ENRICHED_UPDATES;
/** One live hit every 100ms => 50 hits over 5s. */
const LIVE_GAP_MS = 100;

function makeHit(id: number, overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id,
    symbol: `S${id}`,
    name: `S${id} Ltd.`,
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: (id * 37) % 101,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 100,
    end_price: 112.6,
    bars_ago: id % 7,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

/** Fresh object with the exact same fields (what a re-sent payload looks like). */
function resend(hit: PatternHitDTO): PatternHitDTO {
  return { ...hit, trendlines: [...hit.trendlines] };
}

/** Fresh object with one enriched field (forming -> confirmed, confidence up). */
function enrich(hit: PatternHitDTO): PatternHitDTO {
  return { ...hit, status: "confirmed", confidence: (hit.confidence ?? 0) + 5 };
}

interface Fanout {
  resultsNotifications: number;
  globalNotifications: number;
  sortedFeedRuns: number;
  sortedFeedFullSorts: number;
  sortedFeedVisits: number;
  matrixMergeRuns: number;
  matrixRowVisits: number;
  gridMapRuns: number;
  gridRowVisits: number;
  gridRowsReused: number;
  gridRowsChanged: number;
}

function emptyFanout(): Fanout {
  return {
    resultsNotifications: 0,
    globalNotifications: 0,
    sortedFeedRuns: 0,
    sortedFeedFullSorts: 0,
    sortedFeedVisits: 0,
    matrixMergeRuns: 0,
    matrixRowVisits: 0,
    gridMapRuns: 0,
    gridRowVisits: 0,
    gridRowsReused: 0,
    gridRowsChanged: 0,
  };
}

/** Same identity PatternGrid keys its rows by. */
function gridIdentity(hit: PatternHitDTO): string {
  return `${hit.symbol}|${hit.timeframe}|${hit.pattern_id}|${hit.start_date ?? ""}|${hit.end_date ?? ""}`;
}

/** Copy of PatternGrid's shallow content check. */
function sameHit(a: PatternHitDTO, b: PatternHitDTO): boolean {
  if (a === b) return true;
  const keys = new Set<string>([...Object.keys(a), ...Object.keys(b)]);
  const av = a as unknown as Record<string, unknown>;
  const bv = b as unknown as Record<string, unknown>;
  for (const key of keys) {
    if (av[key] !== bv[key]) return false;
  }
  return true;
}

const SEQUENCE_OFF: SequenceFilterArgs = {
  enabled: false,
  patternIds: [],
  maxGapDays: 20,
  maxBarsAgo: null,
  stepStatuses: [],
};

const MATRIX_PAYLOAD: PatternMatrixRow[] = Array.from({ length: 12 }, (_, index) => {
  const hit = makeHit(index + 1);
  return {
    symbol: hit.symbol,
    name: hit.name,
    ltp: 100 + index,
    day_change_pct: 1.5,
    timeframes: {
      "1D": {
        direction: "bullish",
        status: "confirmed",
        count: 1,
        confidence: hit.confidence,
        patterns: ["Falling Wedge"],
        best_id: hit.id,
      },
    },
    hits: [hit],
    best: hit,
    hit_count: 1,
  };
});

/**
 * Subscribe the three page-level derivations to `results`; returns the live
 * counters plus a snapshot/stop handle. Replicates the consumer chain:
 * newest-first feed (incremental), matrix row merge, grid row map.
 */
function watchFanout(): { fanout: Fanout; snapshot: () => Fanout; stop: () => void } {
  const fanout = emptyFanout();
  let newestFirst: { source: readonly PatternHitDTO[]; sorted: PatternHitDTO[] } | null = null;
  let previousByKey = new Map<string, PatternHitDTO>();

  const offResults = subscribeToFields(["results"], () => {
    fanout.resultsNotifications += 1;
    const feed = getChartPatternsState().results;

    // 1. sorted feed (sequencedResults)
    fanout.sortedFeedRuns += 1;
    fanout.sortedFeedVisits += feed.length;
    const filtered = sequenceHits(feed, SEQUENCE_OFF);
    let sorted: PatternHitDTO[];
    const merged = newestFirst
      ? mergeNewestFirst(newestFirst.source, newestFirst.sorted, filtered)
      : null;
    if (merged) {
      sorted = merged;
    } else {
      fanout.sortedFeedFullSorts += 1;
      sorted = sortHitsNewest(filtered);
    }
    newestFirst = { source: filtered, sorted };

    // 2. matrix merge (matrixRows)
    fanout.matrixMergeRuns += 1;
    fanout.matrixRowVisits += MATRIX_PAYLOAD.length;
    buildMatrixRows(MATRIX_PAYLOAD, sorted as MatrixHitInput[], 1, ["1D"]);

    // 3. grid map (PatternGrid rows)
    fanout.gridMapRuns += 1;
    const seen = new Map<string, number>();
    const byKey = new Map<string, PatternHitDTO>();
    for (const hit of feed) {
      fanout.gridRowVisits += 1;
      const base = gridIdentity(hit);
      const occurrence = seen.get(base) ?? 0;
      seen.set(base, occurrence + 1);
      const key = occurrence === 0 ? base : `${base}#${occurrence}`;
      const previous = previousByKey.get(key);
      const stable = previous && sameHit(previous, hit) ? previous : hit;
      if (previous && stable === previous) fanout.gridRowsReused += 1;
      else fanout.gridRowsChanged += 1;
      byKey.set(key, stable);
    }
    previousByKey = byKey;
  });
  const offGlobal = subscribe(() => {
    fanout.globalNotifications += 1;
  });
  return {
    fanout,
    snapshot: () => ({ ...fanout }),
    stop: () => {
      offResults();
      offGlobal();
    },
  };
}

/** The 50-hit live window: 20 identical re-emits, 10 enriched, 20 new. */
function liveWindow(base: PatternHitDTO[]): PatternHitDTO[] {
  const hits: PatternHitDTO[] = [];
  for (let i = 0; i < IDENTICAL_REEMITS; i += 1) hits.push(resend(base[i]));
  for (let i = 0; i < ENRICHED_UPDATES; i += 1) hits.push(enrich(base[IDENTICAL_REEMITS + i]));
  for (let i = 0; i < NEW_HITS; i += 1) {
    hits.push(makeHit(1000 + i, { symbol: `NEW${i}`, confidence: 50 + (i % 40), status: "forming" }));
  }
  return hits;
}

interface LiveWindowRun {
  fanout: Fanout;
  results: PatternHitDTO[];
  streamed: PatternHitDTO[];
}

/**
 * Replay the 50-hit live window into `universe` and return the fan-out.
 * The base feed is painted first; the counters start only once it settled,
 * so the measurement covers exactly the 50 live hits.
 */
async function runLiveWindow(universe: string): Promise<LiveWindowRun> {
  const base = Array.from({ length: BASE_HITS }, (_, index) => makeHit(index + 1));
  const live = liveWindow(base);
  expect(live).toHaveLength(LIVE_HITS);

  setUniverse(universe);
  mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
    handlers.onMeta?.({ total: BASE_HITS + LIVE_HITS, summary: SUMMARY, data_through: "2026-09-30" });
    for (const hit of base) handlers.onItem?.(hit as never);
    // Let the base batch flush before the measured window starts.
    await new Promise<void>((resolve) => {
      const off = subscribe(() => {
        if (getChartPatternsState().results.length < BASE_HITS) return;
        off();
        resolve();
      });
    });
    for (const hit of live) {
      handlers.onItem?.(hit as never);
      await new Promise((resolve) => setTimeout(resolve, LIVE_GAP_MS));
    }
    handlers.onDone?.();
  });

  const pending = loadResults();
  // Let the painted base feed settle before measuring: its first flush is a
  // notification too, and the window under test is exactly the 50 live hits.
  // The flush window differs per universe (50ms generic, 250ms live), so step
  // the clock instead of hardcoding it.
  while (getChartPatternsState().results.length < BASE_HITS) {
    await vi.advanceTimersByTimeAsync(25);
  }
  const watcher = watchFanout();
  await vi.advanceTimersByTimeAsync(LIVE_HITS * LIVE_GAP_MS + 1000);
  const fanout = watcher.snapshot();
  watcher.stop();
  await pending;
  return {
    fanout,
    results: getChartPatternsState().results,
    streamed: [...base, ...live],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  resetChartPatternsState();
});

afterEach(() => {
  vi.useRealTimers();
  resetChartPatternsState();
});

describe("live hit fan-out probe", () => {
  it("50 live hits over 5s: the live path notifies and re-derives less than the generic path", async () => {
    const generic = await runLiveWindow("nifty500");
    resetChartPatternsState();
    const live = await runLiveWindow("live");

    // eslint-disable-next-line no-console
    console.log(
      `[PERF] 50 live hits / 5s\n  generic: ${JSON.stringify(generic.fanout)}\n  live:    ${JSON.stringify(live.fanout)}`,
    );

    // The generic run is the pre-fix subscription behaviour: one patch per
    // hit, three derived recomputations per patch.
    expect(generic.fanout.resultsNotifications).toBe(LIVE_HITS);
    expect(generic.fanout.sortedFeedRuns).toBe(LIVE_HITS);
    expect(generic.fanout.matrixMergeRuns).toBe(LIVE_HITS);
    expect(generic.fanout.gridMapRuns).toBe(LIVE_HITS);

    // Live path: one patch per coalescing window, not per hit.
    expect(live.fanout.resultsNotifications).toBeLessThan(generic.fanout.resultsNotifications);
    // Every notification runs each derivation exactly once.
    expect(live.fanout.sortedFeedRuns).toBe(live.fanout.resultsNotifications);
    expect(live.fanout.matrixMergeRuns).toBe(live.fanout.resultsNotifications);
    expect(live.fanout.gridMapRuns).toBe(live.fanout.resultsNotifications);
    // Total row visits scale with notifications x feed length.
    expect(live.fanout.sortedFeedVisits).toBeLessThan(generic.fanout.sortedFeedVisits);
    expect(live.fanout.gridRowVisits).toBeLessThan(generic.fanout.gridRowVisits);
    // Fewer rows to re-map because repeated rows keep their objects.
    expect(live.fanout.gridRowsChanged).toBeLessThan(generic.fanout.gridRowsChanged);
  });

  it("keeps the feed ordered and duplicate-free after the live window", async () => {
    const generic = await runLiveWindow("nifty500");
    resetChartPatternsState();
    const live = await runLiveWindow("live");

    // The store feed is ordered by the active server sort (confidence by
    // default), not by the page's newest-first display order: compare against
    // one stable sort under the same comparator.
    const sort = getChartPatternsState().filters.sort;
    // Generic path: every streamed item lands, in comparator order (stability
    // included), duplicates and all.
    expect(generic.results.map((hit) => hit.id)).toEqual(
      sortStreamedHits(generic.streamed, sort).map((hit) => hit.id),
    );
    // Live path: one row per identity, same order as one stable sort of the
    // deduped union (a changed re-emit takes its new payload's place).
    const byIdentity = new Map<string, PatternHitDTO>();
    for (const hit of live.streamed) {
      const key = gridIdentity(hit);
      const previous = byIdentity.get(key);
      if (!previous || !sameHit(previous, hit)) byIdentity.set(key, hit);
    }
    expect(live.results).toEqual(sortStreamedHits([...byIdentity.values()], sort));
    expect(new Set(live.results.map(gridIdentity)).size).toBe(live.results.length);
  });

  it("a batch of unchanged re-emits alone notifies nobody", async () => {
    setUniverse("live");
    const base = Array.from({ length: 5 }, (_, index) => makeHit(index + 1));
    const fanoutNotifications = { count: 0 };
    const observed = { painted: -1, afterReemits: -1 };
    mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
      handlers.onMeta?.({ total: 5, summary: SUMMARY, data_through: "2026-09-30" });
      for (const hit of base) handlers.onItem?.(hit as never);
      await new Promise<void>((resolve) => {
        const off = subscribe(() => {
          if (getChartPatternsState().results.length < base.length) return;
          off();
          resolve();
        });
      });
      observed.painted = fanoutNotifications.count;
      for (const hit of base) handlers.onItem?.(resend(hit) as never);
      // One flush window plus slack, on the fake clock the test drives below:
      // the re-emit batch must leave the feed untouched (no notification).
      await new Promise((resolve) => setTimeout(resolve, 400));
      observed.afterReemits = fanoutNotifications.count;
      handlers.onDone?.();
    });
    const off = subscribeToFields(["results"], () => {
      fanoutNotifications.count += 1;
    });
    try {
      const pending = loadResults();
      await vi.advanceTimersByTimeAsync(1000);
      await pending;
    } finally {
      off();
    }
    expect(observed.painted).toBeGreaterThan(0);
    expect(observed.afterReemits).toBe(observed.painted);
    expect(getChartPatternsState().results).toHaveLength(base.length);
  });

  it("a re-emit repeated inside one flush window keeps one row with the latest payload", async () => {
    setUniverse("live");
    const base = Array.from({ length: 3 }, (_, index) => makeHit(index + 1));
    const first = enrich(base[0]);
    const second = enrich(first);
    mockedStreamResults.mockImplementation(async (_query, handlers = {}) => {
      handlers.onMeta?.({ total: 3, summary: SUMMARY, data_through: "2026-09-30" });
      for (const hit of base) handlers.onItem?.(hit as never);
      await new Promise<void>((resolve) => {
        const off = subscribe(() => {
          if (getChartPatternsState().results.length < base.length) return;
          off();
          resolve();
        });
      });
      // Both updates land in the same live flush window (flushed by onDone).
      handlers.onItem?.(first as never);
      handlers.onItem?.(second as never);
      handlers.onDone?.();
    });
    const pending = loadResults();
    await vi.advanceTimersByTimeAsync(1000);
    await pending;
    const results = getChartPatternsState().results;
    expect(results.filter((hit) => hit.id === base[0].id)).toHaveLength(1);
    expect(results.find((hit) => hit.id === base[0].id)?.confidence).toBe(second.confidence);
  });
});
