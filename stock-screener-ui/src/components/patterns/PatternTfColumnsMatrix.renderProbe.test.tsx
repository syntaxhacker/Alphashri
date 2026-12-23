// @vitest-environment happy-dom
/**
 * Render-count probe for the All-timeframes matrix (PatternTfColumnsMatrix).
 *
 * Workload: 500 union rows x 11 timeframe columns (the mounted window is
 * TF_COLUMNS_ROW_CAP rows, so 80 x 11 cells / chips render).
 *
 * Counts are DOM-identity based: an element counted as "recreated" when it was
 * not in the previous snapshot (Solid's keyed `For` reuses nodes for unchanged
 * items and re-creates them for changed ones). That makes the probe independent
 * of any production instrumentation and valid against both the old and new
 * implementations.
 *
 * Recorded before the fix (eager union rebuild on every update):
 *   - full structural refresh (sections re-derived, hits unchanged): 880 chips
 *     and 880 cells recreated
 *   - single-TF update (only 5m gets new hits): 880 chips recreated
 * After the fix:
 *   - full structural refresh: 0 chips / 0 cells recreated
 *   - single-TF update: 80 chips recreated (only the 5m column)
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render } from "@solidjs/testing-library";
import type { PatternMatrixHitDTO, PatternMatrixRow } from "@/types/chartPatterns";
import { PatternTfColumnsMatrix, type PatternTfColumnsSection } from "./PatternTfColumnsMatrix";

const TFS = ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W", "1M", "6M", "1Y"];
const ROW_COUNT = 500;

function makeHit(tf: string, index: number, generation: number): PatternMatrixHitDTO {
  return {
    id: generation * 10_000 + TFS.indexOf(tf) * 1_000 + index,
    symbol: `S${index}`,
    name: `S${index} Corp`,
    timeframe: tf,
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80,
    start_date: "2026-01-01",
    end_date: "2026-02-01",
    start_price: 100,
    end_price: 110,
    bars_ago: 3,
    volume_confirmed: true,
    range_pos: null,
    to_52w_high: null,
    trigger_upper: null,
    trigger_lower: null,
    pct_to_trigger: null,
    display_status: null,
  };
}

interface Generation {
  /** Reuse hit objects across generations (matrixAllSections re-derives row wrappers, not hits). */
  reuseHits: boolean;
}

/**
 * One full matrix payload. Each generation rebuilds every row wrapper (as the
 * page memo does), with hit objects either reused or new.
 */
function makeSections(
  generation: number,
  { reuseHits }: Generation,
  hitsCache: Map<string, PatternMatrixHitDTO[]>,
): PatternTfColumnsSection[] {
  return TFS.map((tf) => ({
    timeframe: tf,
    label: tf,
    loading: false,
    error: null,
    rows: Array.from({ length: ROW_COUNT }, (_, index) => {
      const key = `${tf}:${index}`;
      let hits = hitsCache.get(key);
      if (!reuseHits || !hits) {
        hits = [makeHit(tf, index, generation)];
        hitsCache.set(key, hits);
      }
      const row: PatternMatrixRow = {
        symbol: `S${index}`,
        name: `S${index} Corp`,
        ltp: 100,
        day_change_pct: 1,
        timeframes: {},
        hits,
        best: hits[0],
        hit_count: hits.length,
      };
      return row;
    }),
  }));
}

function snapshot(selector: string): Set<Element> {
  return new Set(document.querySelectorAll(selector));
}

function recreated(before: Set<Element>, selector: string): number {
  return [...document.querySelectorAll(selector)].filter((el) => !before.has(el)).length;
}

afterEach(() => cleanup());

describe("PatternTfColumnsMatrix render probe (500 rows x 11 TFs)", () => {
  test("a full structural refresh with unchanged hits does not recreate cells or chips", () => {
    const hitsCache = new Map<string, PatternMatrixHitDTO[]>();
    const [sections, setSections] = createSignal(makeSections(0, { reuseHits: true }, hitsCache));
    render(() => <PatternTfColumnsMatrix sections={sections()} onSelect={vi.fn()} />);

    const chipsBefore = snapshot("[data-tf-chip]");
    const cellsBefore = snapshot('[data-testid^="patterns-tfcell-"]');
    expect(chipsBefore.size).toBe(80 * TFS.length);

    // Every section is re-derived with new row wrappers, but the hits are the
    // same objects (the page memo rebuilds rows on any unrelated dependency).
    setSections(makeSections(1, { reuseHits: true }, hitsCache));

    expect(recreated(chipsBefore, "[data-tf-chip]")).toBe(0);
    expect(recreated(cellsBefore, '[data-testid^="patterns-tfcell-"]')).toBe(0);
  });

  test("a single-TF update recreates only that column's chips", () => {
    const hitsCache = new Map<string, PatternMatrixHitDTO[]>();
    const [sections, setSections] = createSignal(makeSections(0, { reuseHits: true }, hitsCache));
    const [activeSymbol, setActiveSymbol] = createSignal<string | null>(null);
    render(() => (
      <PatternTfColumnsMatrix
        sections={sections()}
        onSelect={vi.fn()}
        activeSymbol={activeSymbol()}
      />
    ));

    const chipsBefore = snapshot("[data-tf-chip]");
    expect(chipsBefore.size).toBe(80 * TFS.length);

    // Only the 5m column gets fresh hits; every other section object is untouched.
    const next = sections().map((section) =>
      section.timeframe === "5m"
        ? {
            ...section,
            rows: section.rows.map((row, index) => {
              const hits = [makeHit("5m", index, 99)];
              hitsCache.set(`5m:${index}`, hits);
              return { ...row, hits, best: hits[0] };
            }),
          }
        : section,
    );
    setSections(next);

    const recreatedChips = [...document.querySelectorAll("[data-tf-chip]")].filter(
      (el) => !chipsBefore.has(el),
    );
    expect(recreatedChips).toHaveLength(80);
    for (const chip of recreatedChips) {
      expect(chip.closest('[data-testid$="-5m"]')).not.toBeNull();
    }

    // Selection only re-runs the per-row active bindings: no chip churn.
    const chipsAfterTfUpdate = snapshot("[data-tf-chip]");
    setActiveSymbol("S7");
    expect(recreated(chipsAfterTfUpdate, "[data-tf-chip]")).toBe(0);
  });
});
