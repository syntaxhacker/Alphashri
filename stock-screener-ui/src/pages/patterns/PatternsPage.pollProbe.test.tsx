// @vitest-environment happy-dom
/**
 * Page-level poll-cost probe for PatternsPage.
 *
 * Workload: a 40-hit feed (one symbol per hit) over a 40-row matrix payload,
 * driven at the page boundary the way a poll lands after the store's
 * content-equal merge: unchanged hits keep their object identity, a changed
 * hit is a fresh DTO, and every poll hands the page a fresh results array.
 *
 * Counts are DOM-observed (MutationObserver records + nodes absent from the
 * previous snapshot) plus component-body invocations for the page frame.
 * `For` keys on item identity, so a re-created node means the page handed the
 * surface a re-created wrapper.
 *
 * Pinned:
 *   list surface
 *     equal poll:   BEFORE 26 writes, 10 near-trigger chips re-created
 *                   AFTER   0 writes,  0 re-created
 *     one changed:  BEFORE 28 writes,  1 list row + 10 chips re-created
 *                   AFTER   2 writes,  1 list row (the changed hit)
 *     tab switch:   no scan-side component re-renders (panels stay mounted)
 *   matrix surface
 *     equal poll:   BEFORE 106 writes, 40 matrix rows + 10 chips re-created
 *                   AFTER   0 writes,  0 re-created
 *     one changed:  BEFORE 106 writes, 40 matrix rows + 10 chips re-created
 *                   AFTER   2 writes,  1 matrix row (the changed hit)
 *   page frame (every scenario): usePatternsPage / PageShell / PageHeader /
 *   ScanToolbar / ResultsToolbar / ResultsSurface / ResultsView are invoked
 *   once, at mount, and never again.
 *
 * The fixes behind the AFTER column: buildMatrixRows reconciles its row
 * wrappers against the previous output (same painted fields + hit references
 * keep the old object, so PatternSymbolMatrix's row cache survives), the
 * near-trigger rail reuses entry objects for unchanged (hit, distance) pairs,
 * and displaySummary keeps its object when the summary content is equal.
 */
import {
  fetchPatternMatrix,
  makeHit,
  makeProps,
  r,
  resetHarness,
  testHooks,
} from "./PatternsPage.mainHarness";

const counts = vi.hoisted(() => ({
  usePatternsPage: 0,
  pageShell: 0,
  pageHeader: 0,
  scanToolbar: 0,
  resultsToolbar: 0,
  resultsSurface: 0,
  resultsView: 0,
  watchPanel: 0,
}));

function counting<T extends object>(
  key: keyof typeof counts,
  actual: (props: T) => unknown,
): (props: T) => unknown {
  return (props: T) => {
    counts[key] += 1;
    return actual(props);
  };
}

vi.mock("./page/usePatternsPage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./page/usePatternsPage")>();
  return {
    ...actual,
    usePatternsPage: (props: Parameters<typeof actual.usePatternsPage>[0]) => {
      counts.usePatternsPage += 1;
      return actual.usePatternsPage(props);
    },
  };
});

vi.mock("./page/PageShell", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./page/PageShell")>();
  return { ...actual, PageShell: counting("pageShell", actual.PageShell) };
});

vi.mock("./page/PageHeader", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./page/PageHeader")>();
  return { ...actual, PageHeader: counting("pageHeader", actual.PageHeader) };
});

vi.mock("./page/ScanToolbar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./page/ScanToolbar")>();
  return { ...actual, ScanToolbar: counting("scanToolbar", actual.ScanToolbar) };
});

vi.mock("./page/ResultsToolbar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./page/ResultsToolbar")>();
  return { ...actual, ResultsToolbar: counting("resultsToolbar", actual.ResultsToolbar) };
});

vi.mock("./page/ResultsSurface", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./page/ResultsSurface")>();
  return { ...actual, ResultsSurface: counting("resultsSurface", actual.ResultsSurface) };
});

vi.mock("./page/ResultsView", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./page/ResultsView")>();
  return { ...actual, ResultsView: counting("resultsView", actual.ResultsView) };
});

// The Watch tab owns its own stream/table tests; here it is only the far side
// of the tab boundary, so a stub keeps the probe off the watch APIs.
vi.mock("./page/WatchPanel", () => ({
  WatchPanel: () => {
    counts.watchPanel += 1;
    return <div data-testid="watch-panel-stub" />;
  },
}));

import { PatternsPage } from "./PatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, createSignal, screen, waitFor } = testHooks;

const SELECTORS = {
  listRows: '[data-testid^="patterns-list-row-"]',
  nearChips: '[data-testid^="near-trigger-chip-"]',
  matrixRows: '[data-testid^="matrix-row-"]',
};

interface Step {
  /** MutationObserver records (attribute, childList and characterData writes). */
  records: number;
  /** Nodes matching each selector that did not exist before the update. */
  created: Record<string, number>;
  /** Component-body invocations since the previous snapshot. */
  renders: Record<string, number>;
}

function snapshotRenders(): Record<string, number> {
  return { ...counts };
}

function resetRenders(): void {
  for (const key of Object.keys(counts) as Array<keyof typeof counts>) counts[key] = 0;
}

function renderDelta(before: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(counts)) {
    const delta = value - (before[key] ?? 0);
    if (delta !== 0) out[key] = delta;
  }
  return out;
}

function observe(container: Element, update: () => void): Step {
  const beforeNodes = new Map<string, Set<Element>>();
  for (const [name, selector] of Object.entries(SELECTORS)) {
    beforeNodes.set(name, new Set(container.querySelectorAll(selector)));
  }
  const beforeRenders = snapshotRenders();
  const observer = new MutationObserver(() => {});
  observer.observe(container, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  update();
  const records = observer.takeRecords().length;
  observer.disconnect();
  const created: Record<string, number> = {};
  for (const [name, selector] of Object.entries(SELECTORS)) {
    const previous = beforeNodes.get(name)!;
    const fresh = [...container.querySelectorAll(selector)].filter((el) => !previous.has(el)).length;
    if (fresh > 0) created[name] = fresh;
  }
  return { records, created, renders: renderDelta(beforeRenders) };
}

/** 40 hits, one symbol each, so every hit is painted by lastN-per-symbol. */
function makeFeed(): ReturnType<typeof makeHit>[] {
  return Array.from({ length: 40 }, (_, i) =>
    makeHit({
      id: i + 1,
      symbol: `SYM${i}`,
      confidence: 60 + (i % 30),
      pct_to_trigger: i % 4 === 0 ? 1.2 : 20,
      status: "confirmed",
    }),
  );
}

/**
 * The page boundary after the store's content-equal merge: unchanged hits keep
 * their object, only the changed index is a fresh DTO; the array is always new.
 */
function poll(previous: ReturnType<typeof makeHit>[], changedIndex?: number) {
  return previous.map((hit, i) =>
    i === changedIndex ? makeHit({ ...hit, confidence: (hit.confidence ?? 0) + 5 }) : hit,
  );
}

function matrixPayload(feed: ReturnType<typeof makeHit>[]) {
  return {
    universe: "nifty500",
    timeframes: ["1D"],
    rows: feed.map((hit, i) => ({
      symbol: hit.symbol,
      name: `${hit.symbol} Ltd`,
      ltp: 100 + i,
      day_change_pct: 1,
      timeframes: {
        "1D": {
          direction: "bullish",
          status: "confirmed",
          count: 1,
          confidence: 80,
          patterns: ["Bull Flag"],
          best_id: hit.id,
        },
      },
      hits: [hit],
      best: hit,
      hit_count: 1,
    })),
    data_through: "2026-09-30",
  };
}

describe("PatternsPage poll probe (40-hit feed)", () => {
  beforeEach(() => {
    resetHarness();
    resetRenders();
  });
  afterEach(() => cleanup());

  test("list surface: equal poll, one changed hit, tab switch", async () => {
    const [results, setResults] = createSignal(makeFeed());
    const [tab, setTab] = createSignal<"scan" | "watch">("scan");
    const { container } = r(() => (
      <PatternsPage {...makeProps()} results={results()} tab={tab()} setTab={setTab} />
    ));
    // Mount builds the page once; the exact mount-time invocation batch is
    // Solid's initial paint and is not what this probe pins.
    const mount = snapshotRenders();
    expect(mount.usePatternsPage).toBe(1);
    expect(mount.pageShell).toBe(1);
    for (const key of [
      "pageHeader",
      "scanToolbar",
      "resultsToolbar",
      "resultsSurface",
      "resultsView",
    ] as const) {
      expect(mount[key]).toBeGreaterThan(0);
    }

    const equal = observe(container, () => setResults((prev) => poll(prev)));
    expect(equal).toEqual({ records: 0, created: {}, renders: {} });

    const changed = observe(container, () => setResults((prev) => poll(prev, 3)));
    expect(changed).toEqual({ records: 2, created: { listRows: 1 }, renders: {} });

    // First visit mounts the watch panel once; the round trip back must not
    // rebuild any scan-side component (both panels stay mounted). The watch
    // chunk is lazy, so the mount lands after a microtask.
    const listRowsBefore = new Set(container.querySelectorAll(SELECTORS.listRows));
    const beforeWatch = snapshotRenders();
    setTab("watch");
    await waitFor(() =>
      expect(screen.getByTestId("watch-panel-stub")).toBeInTheDocument(),
    );
    const toWatch = renderDelta(beforeWatch);
    expect(toWatch).not.toHaveProperty("scanToolbar");
    expect(toWatch).not.toHaveProperty("resultsToolbar");
    expect(toWatch).not.toHaveProperty("resultsSurface");
    expect(toWatch).not.toHaveProperty("resultsView");
    expect(
      [...container.querySelectorAll(SELECTORS.listRows)].every((el) => listRowsBefore.has(el)),
    ).toBe(true);

    const beforeScan = snapshotRenders();
    setTab("scan");
    expect(renderDelta(beforeScan)).toEqual({});
  });

  test("matrix surface: equal poll, one changed hit", async () => {
    const feed = makeFeed();
    fetchPatternMatrix.mockResolvedValue(matrixPayload(feed));
    const [results, setResults] = createSignal(feed);
    const { container } = r(() => (
      <PatternsPage {...makeProps({ defaultView: "matrix" })} results={results()} />
    ));
    await Promise.resolve();
    await waitFor(
      () => expect(screen.getByTestId("patterns-symbol-matrix")).toBeInTheDocument(),
      { timeout: 5000 },
    );

    const equal = observe(container, () => setResults((prev) => poll(prev)));
    expect(equal).toEqual({ records: 0, created: {}, renders: {} });

    const changed = observe(container, () => setResults((prev) => poll(prev, 7)));
    expect(changed).toEqual({ records: 2, created: { matrixRows: 1 }, renders: {} });
  });
});
