// @vitest-environment happy-dom
/**
 * PERF PROBE (lane 23): the Patterns results list is virtualized, so the cost
 * that matters is not how many rows exist but how much of the mounted window
 * re-renders per update. Counts real DOM commits (MutationObserver records),
 * not wall time: a streamed flush that moves one hit must not rebuild the
 * cells of every mounted row below it.
 *
 * Pinned invariants:
 * - a 1000-hit list mounts a bounded window, not 1000 rows;
 * - one hit update / one insert at the top rebuild no cell content;
 * - a filter change still does real work (rows mount and unmount).
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { PatternListView } from "./PatternListView";

function makeHit(i: number, overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: i,
    symbol: `SYM${i}`,
    name: `Symbol ${i} Ltd.`,
    timeframe: "1D",
    pattern_id: i % 3 === 0 ? "falling_wedge" : i % 3 === 1 ? "ascending_triangle" : "head_shoulders",
    pattern_name: i % 3 === 0 ? "Falling Wedge" : i % 3 === 1 ? "Ascending Triangle" : "Head & Shoulders",
    family: "reversal",
    direction: i % 2 === 0 ? "bullish" : "bearish",
    status: i % 2 === 0 ? "confirmed" : "forming",
    quality: i % 4 === 0 ? "strong" : "ok",
    confidence: 90 - (i % 50) * 0.3,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 100 + i,
    end_price: 112.6 + i,
    breakout_level: 112.6 + i,
    target: 129.6 + i,
    stop: 102.5 + i,
    rr: 1.7,
    bars_ago: i % 20,
    last_close: 115.2 + i,
    day_change_pct: (i % 7) - 3,
    to_52w_high: 13.36,
    range_pos: (i % 100) + 0.5,
    pct_to_trigger: (i % 11) - 4,
    volume_confirmed: i % 2 === 0,
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

const makeHits = (n: number): PatternHitDTO[] =>
  Array.from({ length: n }, (_, i) => makeHit(i + 1));

interface PhaseStats {
  records: number;
  /** Cell content rebuilds: childList records landing on a `td` target. */
  cellRecords: number;
  rowsMounted: number;
  rowsUnmounted: number;
}

function startObserver(root: HTMLElement) {
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => records.push(...batch));
  observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
  return {
    async stop(): Promise<PhaseStats> {
      // MutationObserver callbacks are microtasks; Solid flushed synchronously.
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      observer.disconnect();
      let cellRecords = 0;
      let rowsMounted = 0;
      let rowsUnmounted = 0;
      for (const record of records) {
        const target = record.target as Element;
        if (record.type === "childList" && target.nodeType === 1 && target.tagName === "TD") {
          cellRecords += 1;
        }
        if (record.type !== "childList") continue;
        for (const node of Array.from(record.addedNodes)) {
          if (node instanceof Element && node.matches?.('tr[data-row="stock"]')) rowsMounted += 1;
        }
        for (const node of Array.from(record.removedNodes)) {
          if (node instanceof Element && node.matches?.('tr[data-row="stock"]')) rowsUnmounted += 1;
        }
      }
      return { records: records.length, cellRecords, rowsMounted, rowsUnmounted };
    },
  };
}

describe("PatternListView render cost (probe)", () => {
  afterEach(cleanup);

  test("1000 hits: bounded mount, one stream tick, one filter change", async () => {
    const [hits, setHits] = createSignal(makeHits(1000));
    const view = render(() => <PatternListView hits={hits()} onSelect={() => {}} />);
    const container = view.container as HTMLElement;

    // (a) initial mount: the virtual window, not the whole result set.
    const mounted = container.querySelectorAll('tbody tr[data-row="stock"]').length;
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(200);

    // (b) one streamed flush: one hit updated in place, two inserted at the top
    // (the sorted position a live scan puts fresh hits in).
    let observer = startObserver(container);
    setHits((prev) => {
      const next = [...prev];
      next[3] = { ...prev[3], confidence: 99.9, last_close: 999.9 };
      next.splice(10, 0, makeHit(5001, { confidence: 99.5 }), makeHit(5002, { confidence: 99.4 }));
      return next;
    });
    const tick = await observer.stop();
    // Index shifts must not rebuild cell content (before the slot split this
    // was every cell of every mounted row: ~2000 records).
    expect(tick.cellRecords).toBe(0);
    expect(tick.records).toBeLessThan(500);

    // (c) one filter change: the server answers with the retained rows as
    // fresh objects and drops half of them.
    observer = startObserver(container);
    setHits((prev) =>
      prev.filter((hit) => hit.direction === "bullish").map((hit) => ({ ...hit })),
    );
    const filter = await observer.stop();
    // Retained rows kept their identity, so nothing painted was rebuilt; the
    // dropped rows still unmount (and the survivors that moved still mount).
    expect(filter.cellRecords).toBe(0);
    expect(filter.records).toBeLessThan(500);
    expect(filter.rowsMounted).toBeGreaterThan(0);
    expect(filter.rowsUnmounted).toBeGreaterThan(0);
  });
});
