import { describe, expect, test } from "vitest";
import { sameContent, sameHitContent } from "./hitEquality";

describe("hitEquality", () => {
  test("nested arrays compare by content, not reference", () => {
    const a = { symbol: "AAA", candles: [{ t: "1", c: 10 }, { t: "2", c: 11 }] };
    const b = { symbol: "AAA", candles: [{ t: "1", c: 10 }, { t: "2", c: 11 }] };
    expect(sameHitContent(a, b)).toBe(true);
    expect(sameHitContent(a, { ...b, candles: [{ t: "1", c: 10 }, { t: "2", c: 12 }] })).toBe(false);
  });

  test("key sets and nullish values are handled", () => {
    expect(sameContent({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(sameContent({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameContent([1, 2], [1, 2, 3])).toBe(false);
    expect(sameHitContent(null, {})).toBe(false);
    expect(sameHitContent(null, null)).toBe(true);
  });
});
