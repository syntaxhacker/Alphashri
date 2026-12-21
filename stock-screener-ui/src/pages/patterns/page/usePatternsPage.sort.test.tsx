// @vitest-environment happy-dom
import { makeHit, makeProps, r, resetHarness, testHooks } from "../PatternsPage.mainHarness";
import { PatternsPage } from "../PatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, vi } = testHooks;

describe("usePatternsPage hit ordering", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("sorts a 1000-hit payload once at the data boundary", () => {
    const N = 1000;
    const hits = Array.from({ length: N }, (_, i) =>
      makeHit({
        id: i + 1,
        symbol: `SYM${String(i % 200).padStart(4, "0")}`,
        end_date: `2026-09-${String((i % 28) + 1).padStart(2, "0")}`,
        confidence: i % 100,
      }),
    );
    const sortSpy = vi.spyOn(Array.prototype, "sort");
    try {
      r(() => <PatternsPage {...makeProps({ results: hits, total: N, defaultView: "matrix" })} />);
      // Only the boundary sort touches the full payload; the per-symbol
      // selectLastN/lastNHitsPerTimeframe passes reuse its newest-first order.
      const payloadSorts = sortSpy.mock.contexts.filter(
        (ctx) => Array.isArray(ctx) && ctx.length === N,
      );
      expect(payloadSorts).toHaveLength(1);
    } finally {
      sortSpy.mockRestore();
    }
  });
});
