// Newest-first feed ordering is maintained incrementally across stream
// flushes; it must stay byte-identical to one full stable sort.
import { describe, expect, test } from "vitest";
import { sortHitsNewest } from "@/components/patterns/selectLastN";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { mergeNewestFirst } from "./patternsDerived";

let nextId = 1;

function hit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  const id = nextId++;
  return {
    id,
    symbol: `SYM${id % 7}`,
    name: null,
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 50 + (id % 5),
    start_date: "2026-04-26",
    end_date: `2026-09-${String((id % 9) + 1).padStart(2, "0")}`,
    start_price: 100,
    end_price: 110,
    breakout_level: 110,
    target: 120,
    stop: 95,
    rr: 2,
    bars_ago: id % 3,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

/** Deterministic LCG so the randomized cases are reproducible. */
function rng(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

describe("mergeNewestFirst", () => {
  test("appended hits merge to exactly one stable newest-first sort", () => {
    const random = rng(42);
    let source: PatternHitDTO[] = Array.from({ length: 40 }, () => hit());
    let sorted = sortHitsNewest(source);
    for (let flush = 0; flush < 30; flush += 1) {
      const batch = Array.from({ length: 1 + Math.floor(random() * 8) }, () => hit());
      const next = [...source, ...batch];
      const merged = mergeNewestFirst(source, sorted, next);
      expect(merged).not.toBeNull();
      expect(merged).toEqual(sortHitsNewest(next));
      source = next;
      sorted = merged!;
    }
  });

  test("ties keep the source order, matching the stable sort", () => {
    const tied = (id: number): PatternHitDTO =>
      hit({ id, end_date: "2026-09-26", bars_ago: 1, confidence: 70 });
    const first = [tied(1), tied(2), tied(3)];
    const second = [tied(4), tied(5)];
    const next = [second[0], first[0], first[1], second[1], first[2]];
    const merged = mergeNewestFirst(first, sortHitsNewest(first), next);
    expect(merged).toEqual(sortHitsNewest(next));
    expect(merged!.map((h) => h.id)).toEqual([4, 1, 2, 5, 3]);
  });

  test("returns null when the feed was not a pure extension", () => {
    const a = hit();
    const b = hit();
    const c = hit();
    const sorted = sortHitsNewest([a, b]);
    // Same length (nothing new).
    expect(mergeNewestFirst([a, b], sorted, [a, b])).toBeNull();
    // An old hit vanished (filter / replaced query).
    expect(mergeNewestFirst([a, b], sorted, [a, c])).toBeNull();
    // Shorter feed (cleared results).
    expect(mergeNewestFirst([a, b], sorted, [a])).toBeNull();
  });

  test("a duplicate reference falls back instead of dropping the copy", () => {
    const a = hit();
    const b = hit();
    const merged = mergeNewestFirst([a], sortHitsNewest([a]), [a, a, b]);
    // Not a stable-sort match by construction (index tie-break cannot tell the
    // two copies apart), so the helper must refuse and let the caller sort.
    expect(merged).toBeNull();
  });
});
