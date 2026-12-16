import { describe, expect, test } from "vitest";
import {
  SPOTLIGHT_GROUP_LABELS,
  SPOTLIGHT_GROUP_ORDER,
  type SpotlightKind,
} from "./spotlightTypes";

describe("spotlightTypes constants", () => {
  test("group order puts recents first, then pages/actions, then market kinds", () => {
    expect(SPOTLIGHT_GROUP_ORDER).toEqual([
      "recent",
      "page",
      "action",
      "stock",
      "etf",
      "sector",
      "theme",
      "index",
    ]);
  });

  test("every kind has a label and the order covers every kind exactly once", () => {
    const kinds: SpotlightKind[] = [
      "stock",
      "etf",
      "sector",
      "theme",
      "index",
      "page",
      "action",
      "recent",
    ];
    expect(new Set(SPOTLIGHT_GROUP_ORDER)).toEqual(new Set(kinds));
    for (const kind of kinds) {
      expect(SPOTLIGHT_GROUP_LABELS[kind]).toBeTruthy();
    }
    expect(SPOTLIGHT_GROUP_LABELS).toEqual({
      recent: "Recent",
      page: "Pages",
      action: "Actions",
      stock: "Stocks",
      etf: "ETFs",
      sector: "Sectors",
      theme: "Themes",
      index: "Indices",
    });
  });
});
