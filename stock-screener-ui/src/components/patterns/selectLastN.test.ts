import { describe, expect, it, vi } from "vitest";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { hitsOverlap, selectLastN, sortHitsNewest } from "./selectLastN";

const hit = (
  pattern_id: string,
  start_date: string,
  end_date: string,
  confidence = 50,
): PatternHitDTO =>
  ({ pattern_id, pattern_name: pattern_id, start_date, end_date, confidence }) as PatternHitDTO;

describe("selectLastN", () => {
  it("returns newest first", () => {
    const out = selectLastN(
      [hit("a", "2026-01-01", "2026-01-10"), hit("b", "2026-02-01", "2026-02-10"), hit("c", "2026-03-01", "2026-03-10")],
      2,
    );
    expect(out.map((h) => h.pattern_id)).toEqual(["c", "b"]);
  });

  it("keeps different patterns even when their spans overlap", () => {
    const out = selectLastN(
      [
        hit("triangle", "2026-01-01", "2026-01-20"),
        hit("consolidation", "2026-01-15", "2026-02-20"),
        hit("channel", "2026-02-15", "2026-03-01"),
      ],
      3,
    );
    expect(out.map((h) => h.pattern_id)).toEqual(["channel", "consolidation", "triangle"]);
  });

  it("collapses the same pattern re-detected over the same span", () => {
    const out = selectLastN(
      [
        hit("consolidation", "2026-08-06", "2026-11-02", 68),
        hit("consolidation", "2026-08-11", "2026-11-05", 82),
      ],
      3,
    );
    expect(out).toHaveLength(1);
    expect(out[0].end_date).toBe("2026-11-05");
  });

  it("keeps the same pattern when the instances do not overlap", () => {
    const out = selectLastN(
      [
        hit("consolidation", "2026-01-01", "2026-02-01"),
        hit("consolidation", "2026-04-01", "2026-05-01"),
      ],
      3,
    );
    expect(out).toHaveLength(2);
  });

  it("allows overlaps when disabled", () => {
    const out = selectLastN(
      [hit("a", "2026-01-01", "2026-01-20"), hit("a", "2026-01-15", "2026-02-20")],
      2,
      false,
    );
    expect(out).toHaveLength(2);
  });

  it("caps at n", () => {
    const hits = [1, 2, 3, 4, 5].map((i) => hit(String(i), `2026-0${i}-01`, `2026-0${i}-10`));
    expect(selectLastN(hits, 3)).toHaveLength(3);
  });

  it("tie-breaks on confidence", () => {
    const out = selectLastN(
      [hit("low", "2026-01-01", "2026-01-10", 40), hit("high", "2026-01-01", "2026-01-10", 90)],
      1,
    );
    expect(out[0].pattern_id).toBe("high");
  });

  it("tie-breaks equal end dates by bars_ago ASC before confidence DESC", () => {
    const stale = { ...hit("stale", "2026-01-01", "2026-01-10", 99), bars_ago: 9 };
    const recentLow = { ...hit("recent-low", "2026-01-01", "2026-01-10", 10), bars_ago: 1 };
    const recentHigh = { ...hit("recent-high", "2026-01-01", "2026-01-10", 80), bars_ago: 1 };
    expect(sortHitsNewest([stale, recentLow, recentHigh]).map((h) => h.pattern_id)).toEqual([
      "recent-high",
      "recent-low",
      "stale",
    ]);
    expect(selectLastN([stale, recentLow, recentHigh], 1)[0].pattern_id).toBe("recent-high");
  });

  it("handles empty and zero", () => {
    expect(selectLastN([], 3)).toEqual([]);
    expect(selectLastN([hit("a", "2026-01-01", "2026-01-10")], 0)).toEqual([]);
  });

  it("treats touching endpoints as overlap", () => {
    expect(hitsOverlap(hit("a", "2026-01-01", "2026-01-10"), hit("b", "2026-01-10", "2026-01-20"))).toBe(true);
    expect(hitsOverlap(hit("a", "2026-01-01", "2026-01-10"), hit("c", "2026-01-11", "2026-01-20"))).toBe(false);
  });

  it("sorts a 1000-hit payload once and reuses the order downstream", () => {
    const hits = Array.from({ length: 1000 }, (_, i) =>
      hit(
        `p${i % 17}`,
        "2026-01-01",
        `2026-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
        i % 100,
      ),
    );
    const sortSpy = vi.spyOn(Array.prototype, "sort");
    try {
      const sorted = sortHitsNewest(hits);
      // Already newest-first: the one-slot and multi-slot selectors reuse it
      // instead of sorting the same payload again.
      expect(selectLastN(sorted, 1)[0]).toBe(sorted[0]);
      expect(selectLastN(sorted, 3)).toHaveLength(3);
      const payloadSorts = sortSpy.mock.contexts.filter(
        (ctx) => Array.isArray(ctx) && ctx.length === hits.length,
      );
      expect(payloadSorts).toHaveLength(1);
    } finally {
      sortSpy.mockRestore();
    }
  });

  it("one-slot selection scans an unsorted payload without sorting it", () => {
    const hits = [
      hit("old", "2026-01-01", "2026-01-10", 99),
      hit("new", "2026-03-01", "2026-03-10", 10),
      hit("mid", "2026-02-01", "2026-02-10", 50),
    ];
    const sortSpy = vi.spyOn(Array.prototype, "sort");
    try {
      expect(selectLastN(hits, 1).map((h) => h.pattern_id)).toEqual(["new"]);
      expect(sortSpy).not.toHaveBeenCalled();
    } finally {
      sortSpy.mockRestore();
    }
  });
});
