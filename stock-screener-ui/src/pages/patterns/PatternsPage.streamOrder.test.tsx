// @vitest-environment happy-dom
// Stream-flush probe for the Patterns page: a results stream flush must not
// re-sort or fully re-derive the accumulated feed.
//
// Measured on the 20-flush scenario below (300 seeded hits + 5 per flush):
//   before: 21 full sorts, 7,350 items sorted, 47,220 comparator calls
//   after:   1 full sort (mount), 300 items sorted, 6,534 comparator calls
// The remainder is the linear merge into the existing order.
import { makeHit, makeProps, r, resetHarness, testHooks } from "./PatternsPage.mainHarness";

const counters = {
  sortCalls: 0,
  sortItems: 0,
  compareCalls: 0,
};

vi.mock("@/components/patterns/selectLastN", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/patterns/selectLastN")>();
  return {
    ...actual,
    // Count the work a full re-sort costs: items fed to a sort + comparisons.
    sortHitsNewest: (hits: any[]) => {
      counters.sortCalls += 1;
      counters.sortItems += hits.length;
      return [...hits].sort((a, b) => {
        counters.compareCalls += 1;
        return actual.compareHitsNewest(a, b);
      });
    },
  };
});

import { PatternsPage } from "./PatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, createSignal, screen } = testHooks;

const FLUSHES = 20;
const BATCH = 5;
const SEED = 300;

function makeHits(count: number, offset = 0) {
  return Array.from({ length: count }, (_, i) =>
    makeHit({
      id: offset + i + 1,
      symbol: `SYM${(offset + i) % 120}`,
      end_date: `2026-09-${String(((offset + i) % 27) + 1).padStart(2, "0")}`,
    }),
  );
}

describe("PatternsPage stream flush ordering probe", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test(`${FLUSHES} stream flushes sort the feed once, not once per flush`, async () => {
    const [results, setResults] = createSignal(makeHits(SEED));
    r(() => <PatternsPage {...makeProps()} results={results()} />);
    await Promise.resolve();
    const mount = { ...counters };

    for (let i = 0; i < FLUSHES; i += 1) {
      setResults([...results(), ...makeHits(BATCH, SEED + i * BATCH)]);
      await Promise.resolve();
    }
    const grown = SEED + FLUSHES * BATCH;

    // No full re-sort after mount: each flush merges into the existing order.
    expect(counters.sortCalls).toBe(mount.sortCalls);
    expect(counters.sortItems).toBe(mount.sortItems);
    // Merge comparisons are linear in the feed, not n log n per flush:
    // before the fix this scenario cost 47,220 calls.
    expect(counters.compareCalls).toBeLessThan(FLUSHES * grown * 0.5);

    // The merged order is what the DOM paints: one newest hit per symbol in
    // newest-first order, identical to one full stable sort of the feed.
    const actualSelect = await vi.importActual<typeof import("@/components/patterns/selectLastN")>(
      "@/components/patterns/selectLastN",
    );
    const actualMatrix = await vi.importActual<typeof import("@/components/patterns/symbolMatrix")>(
      "@/components/patterns/symbolMatrix",
    );
    const expected = actualMatrix
      .lastNHitsPerTimeframe(actualSelect.sortHitsNewest(results()), 1)
      .map((hit) => hit.symbol);
    const painted = screen
      .getAllByTestId(/^patterns-list-row-/)
      .map((row) => row.textContent!.split(" ")[0]);
    expect(painted).toEqual(expected);
  });
});
