import { describe, expect, it } from "vitest";
import { resolveVariation, shortVariationId, variationMatches } from "./backtestVariationId";

const variations = [
  { id: "11111111-2222-4333-8444-555555555555", internal_id: 7 },
  { id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", internal_id: null },
];

describe("backtestVariationId", () => {
  it("uses internal_id when present and falls back to the UUID", () => {
    expect(shortVariationId(variations[0])).toBe("7");
    expect(shortVariationId(variations[1])).toBe("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee");
  });

  it("matches both short ids and legacy UUIDs, never null/undefined", () => {
    expect(variationMatches(variations[0], "7")).toBe(true);
    expect(variationMatches(variations[0], variations[0].id)).toBe(true);
    expect(variationMatches(variations[0], "8")).toBe(false);
    expect(variationMatches(variations[0], null)).toBe(false);
    expect(variationMatches(variations[0], undefined)).toBe(false);
  });

  it("resolves the first matching variation by either id form", () => {
    expect(resolveVariation(variations, "7")).toBe(variations[0]);
    expect(resolveVariation(variations, variations[0].id)).toBe(variations[0]);
    expect(resolveVariation(variations, variations[1].id)).toBe(variations[1]);
    expect(resolveVariation(variations, "missing")).toBeUndefined();
    expect(resolveVariation(variations, null)).toBeUndefined();
  });
});
