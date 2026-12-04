import { describe, expect, test } from "vitest";

function priceKey(price: number): string {
  return price.toFixed(2);
}

function dedupeOILevels(
  levels: Array<{ price: number; title: string }>,
): Array<{ price: number; title: string }> {
  const priceToCandidate = new Map<string, { price: number; title: string }>();
  for (const candidate of levels) {
    const key = priceKey(candidate.price);
    const existing = priceToCandidate.get(key);
    if (existing) {
      existing.title = [existing.title, candidate.title].join("/");
    } else {
      priceToCandidate.set(key, { ...candidate });
    }
  }
  return Array.from(priceToCandidate.values());
}

describe("OI level price dedupe", () => {
  test("1350, 1350.0, 1350.001 collapse to one entry", () => {
    const input = [
      { price: 1350, title: "MAX PAIN" },
      { price: 1350.0, title: "OI SUP" },
      { price: 1350.001, title: "GEX FLIP" },
    ];
    const out = dedupeOILevels(input);
    expect(out).toHaveLength(1);
    expect(out[0].price).toBe(1350);
    expect(out[0].title).toContain("MAX PAIN");
    expect(out[0].title).toContain("OI SUP");
    expect(out[0].title).toContain("GEX FLIP");
  });

  test("1350.004 and 1350.006 round to different keys (banker's rounding)", () => {
    const input = [
      { price: 1350.004, title: "MAX PAIN" },
      { price: 1350.006, title: "OI SUP" },
    ];
    const out = dedupeOILevels(input);
    // toFixed(2) rounds: 1350.004 -> "1350.00", 1350.006 -> "1350.01"
    expect(out).toHaveLength(2);
  });

  test("distinct prices stay separate", () => {
    const input = [
      { price: 1340, title: "OI SUP" },
      { price: 1350, title: "MAX PAIN" },
      { price: 1400, title: "OI RES" },
    ];
    const out = dedupeOILevels(input);
    expect(out).toHaveLength(3);
  });

  test("empty input returns empty", () => {
    expect(dedupeOILevels([])).toHaveLength(0);
  });

  test("single level returns as-is", () => {
    const input = [{ price: 1350, title: "MAX PAIN" }];
    const out = dedupeOILevels(input);
    expect(out).toHaveLength(1);
    expect(out[0].title).toBe("MAX PAIN");
  });
});