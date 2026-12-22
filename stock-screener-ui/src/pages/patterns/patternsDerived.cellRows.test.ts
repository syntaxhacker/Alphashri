/**
 * buildMatrixRows must keep a payload row whose per-TF cell map has an entry,
 * even when the slim hit list (capped / filtered by the caller) has no exact
 * hit for that timeframe.
 */
import { describe, expect, test } from "vitest";
import type {
  PatternMatrixCell,
  PatternMatrixHitDTO,
  PatternMatrixRow,
} from "@/types/chartPatterns";
import { buildMatrixRows } from "./patternsDerived";

function makeHit(overrides: Partial<PatternMatrixHitDTO> = {}): PatternMatrixHitDTO {
  return {
    id: 1,
    symbol: "AAA",
    name: "AAA Corp",
    timeframe: "15m",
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
    ...overrides,
  };
}

function makeCell(overrides: Partial<PatternMatrixCell> = {}): PatternMatrixCell {
  return {
    direction: "bullish",
    status: "confirmed",
    count: 1,
    confidence: 77,
    patterns: ["Falling Wedge"],
    best_id: 42,
    ...overrides,
  };
}

function makeRow(overrides: Partial<PatternMatrixRow> = {}): PatternMatrixRow {
  return {
    symbol: "AAA",
    name: "AAA Corp",
    ltp: 100,
    day_change_pct: 1,
    timeframes: {},
    hits: [],
    best: null,
    hit_count: 0,
    ...overrides,
  };
}

describe("buildMatrixRows cell-map retention", () => {
  test("keeps a payload row whose TF cell exists even with no exact hit", () => {
    const hit15m = makeHit({ id: 42, timeframe: "15m" });
    const row = makeRow({
      hits: [hit15m],
      best: hit15m,
      timeframes: { "1D": makeCell({ best_id: 42 }) },
    });

    const out = buildMatrixRows([row], [], 1, ["1D"]);

    expect(out).toHaveLength(1);
    expect(out[0].hits.map((hit) => hit.id)).toContain(42);
  });

  test("keeps a cell-only row (no hits) so the component can render the map", () => {
    const row = makeRow({ timeframes: { "1D": makeCell({ best_id: null }) } });

    const out = buildMatrixRows([row], [], 1, ["1D"]);

    expect(out).toHaveLength(1);
    expect(out[0].hits).toEqual([]);
  });

  test("still drops a row with no hit and no allowed cell", () => {
    const row = makeRow({ timeframes: { "5m": makeCell() } });
    expect(buildMatrixRows([row], [], 1, ["1D"])).toHaveLength(0);
  });

  test("without allowedTimeframes the hit-presence rule is unchanged", () => {
    const row = makeRow({ timeframes: { "1D": makeCell() } });
    expect(buildMatrixRows([row], [], 1)).toHaveLength(0);
  });
});
