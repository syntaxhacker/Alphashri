import { describe, expect, test } from "vitest";
import {
  PATTERN_RAIL_SORT_OPTIONS,
  headerSortLabel,
  headerSortPseudoLabel,
  headerSortPseudoValue,
  isHeaderSortPseudo,
  parseHeaderSortPseudo,
  railSortForSorting,
  resolvedRailSort,
  sortOptionForSorting,
  sortingFor,
} from "./patternListSort";

/**
 * The header↔rail sort bridge. Header clicks are table-local, so the Filters
 * modal seeds its Sort select from the live header sort: exact seeded
 * directions map back to their rail key, everything else becomes an honest
 * table-only pseudo option (never a rail key).
 */
describe("patternListSort header↔rail mapping", () => {
  test("every rail key round-trips through its seeded header sort", () => {
    for (const key of ["confidence", "newest", "range_pos", "breakout", "distance"]) {
      expect(railSortForSorting(sortingFor(key)), key).toBe(key);
    }
    // Undefined rail sort seeds as confidence desc, which maps back to confidence.
    expect(railSortForSorting(sortingFor(undefined))).toBe("confidence");
  });

  test("only the seeded direction of each mappable column maps to a rail key", () => {
    expect(railSortForSorting([{ id: "confidence", desc: false }])).toBeUndefined();
    expect(railSortForSorting([{ id: "bars_ago", desc: true }])).toBeUndefined();
    expect(railSortForSorting([{ id: "range_pos", desc: false }])).toBeUndefined();
    expect(railSortForSorting([{ id: "breakout_score", desc: false }])).toBeUndefined();
  });

  test("columns with no rail equivalent are unmappable", () => {
    for (const id of ["symbol", "pattern", "direction", "status", "quality", "gap52w", "price", "chg", "to_trigger"]) {
      expect(railSortForSorting([{ id, desc: true }]), id).toBeUndefined();
      expect(railSortForSorting([{ id, desc: false }]), id).toBeUndefined();
    }
  });

  test("the primary sorter decides; secondary sorters are dropped (lossy)", () => {
    expect(
      railSortForSorting([
        { id: "bars_ago", desc: false },
        { id: "confidence", desc: true },
      ]),
    ).toBe("newest");
    expect(
      railSortForSorting([
        { id: "symbol", desc: false },
        { id: "confidence", desc: true },
      ]),
    ).toBeUndefined();
  });

  test("sortOptionForSorting returns the rail option for mappable sorts", () => {
    expect(sortOptionForSorting([{ id: "confidence", desc: true }])).toEqual({
      value: "confidence",
      label: "Confidence",
    });
    expect(sortOptionForSorting([{ id: "bars_ago", desc: false }])).toEqual({
      value: "newest",
      label: "Latest formed",
    });
    expect(sortOptionForSorting([])).toEqual({ value: "distance", label: "Closest to trigger" });
    for (const option of PATTERN_RAIL_SORT_OPTIONS) {
      expect(sortOptionForSorting(sortingFor(option.value))).toEqual(option);
    }
  });

  test("sortOptionForSorting names unmappable sorts honestly as table-only", () => {
    expect(sortOptionForSorting([{ id: "bars_ago", desc: true }])).toEqual({
      value: "__header__:bars_ago:desc",
      label: "Age ▼ (table only)",
    });
    expect(sortOptionForSorting([{ id: "confidence", desc: false }])).toEqual({
      value: "__header__:confidence:asc",
      label: "Score ▲ (table only)",
    });
    expect(sortOptionForSorting([{ id: "to_trigger", desc: true }]).label).toBe("To trigger ▼ (table only)");
  });

  test("pseudo values round-trip and parse defensively", () => {
    const entry = { id: "bars_ago", desc: true };
    expect(headerSortPseudoValue(entry)).toBe("__header__:bars_ago:desc");
    expect(parseHeaderSortPseudo("__header__:bars_ago:desc")).toEqual(entry);
    expect(parseHeaderSortPseudo("__header__:confidence:asc")).toEqual({ id: "confidence", desc: false });
    expect(parseHeaderSortPseudo("confidence")).toBeUndefined();
    expect(parseHeaderSortPseudo("__header__:bars_ago")).toBeUndefined();
    expect(parseHeaderSortPseudo("__header__:bars_ago:sideways")).toBeUndefined();
    expect(isHeaderSortPseudo("__header__:bars_ago:desc")).toBe(true);
    expect(isHeaderSortPseudo("newest")).toBe(false);
    expect(headerSortPseudoLabel("__header__:bars_ago:desc")).toBe("Age ▼ (table only)");
    expect(headerSortLabel({ id: "price", desc: false })).toBe("Price ▲");
  });

  test("resolvedRailSort: untouched seed and pseudo never write the rail sort", () => {
    // Untouched seeded sort (mapped or pseudo) keeps the current rail sort.
    expect(resolvedRailSort("newest", "confidence", false)).toBe("confidence");
    expect(resolvedRailSort("__header__:bars_ago:desc", "confidence", false)).toBe("confidence");
    // Explicitly picked rail keys write through.
    expect(resolvedRailSort("newest", "confidence", true)).toBe("newest");
    expect(resolvedRailSort("distance", "confidence", true)).toBe("distance");
    // Explicitly re-picked pseudo still cannot write a rail key.
    expect(resolvedRailSort("__header__:bars_ago:desc", "confidence", true)).toBe("confidence");
  });
});
