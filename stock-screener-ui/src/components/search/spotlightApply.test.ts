import { describe, expect, test } from "vitest";
import type { SpotlightItem } from "./spotlightTypes";
import {
  mergeSectors,
  mergeThemes,
  spotlightApplyPatch,
  toggleSector,
  toggleTheme,
} from "./spotlightApply";

function item(overrides: Partial<SpotlightItem>): SpotlightItem {
  return {
    id: "stock:RELIANCE",
    kind: "stock",
    title: "Reliance Industries",
    keywords: "",
    ...overrides,
  };
}

describe("spotlightApplyPatch", () => {
  test("stock maps to a symbol patch carrying exchange", () => {
    expect(
      spotlightApplyPatch(item({ symbol: "RELIANCE", exchange: "NSE" })),
    ).toEqual({ type: "symbol", symbol: "RELIANCE", exchange: "NSE" });
  });

  test("stock without exchange maps to a symbol patch with no exchange key", () => {
    const patch = spotlightApplyPatch(item({ symbol: "RELIANCE" }));
    expect(patch).toEqual({ type: "symbol", symbol: "RELIANCE" });
    expect(patch).not.toHaveProperty("exchange");
  });

  test("etf maps to a symbol patch like stock", () => {
    expect(
      spotlightApplyPatch(
        item({ id: "etf:NIFTYBEES", kind: "etf", title: "NiftyBEES", symbol: "NIFTYBEES", exchange: "NSE" }),
      ),
    ).toEqual({ type: "symbol", symbol: "NIFTYBEES", exchange: "NSE" });
  });

  test("stock/etf without a symbol return null", () => {
    expect(spotlightApplyPatch(item({}))).toBeNull();
    expect(spotlightApplyPatch(item({ symbol: "" }))).toBeNull();
    expect(spotlightApplyPatch(item({ symbol: "  " }))).toBeNull();
    expect(spotlightApplyPatch(item({ kind: "etf", title: "NiftyBEES" }))).toBeNull();
  });

  test("sector prefers the explicit sector field over the title", () => {
    expect(
      spotlightApplyPatch(
        item({ id: "sector:banking", kind: "sector", title: "Banking", sector: "Banking & Finance" }),
      ),
    ).toEqual({ type: "sectors", sectors: ["Banking & Finance"] });
  });

  test("sector without a sector field falls back to the title", () => {
    expect(
      spotlightApplyPatch(item({ id: "sector:pharma", kind: "sector", title: "Pharma" })),
    ).toEqual({ type: "sectors", sectors: ["Pharma"] });
  });

  test("sector with a blank sector field falls back to the title", () => {
    expect(
      spotlightApplyPatch(item({ id: "sector:pharma", kind: "sector", title: "Pharma", sector: " " })),
    ).toEqual({ type: "sectors", sectors: ["Pharma"] });
  });

  test("sector with neither sector nor a usable title returns null", () => {
    expect(spotlightApplyPatch(item({ kind: "sector", title: "" }))).toBeNull();
  });

  test("theme maps to a themes patch from the title", () => {
    expect(
      spotlightApplyPatch(item({ id: "theme:ai", kind: "theme", title: "AI Infrastructure" })),
    ).toEqual({ type: "themes", themes: ["AI Infrastructure"] });
  });

  test("theme with a blank title returns null", () => {
    expect(spotlightApplyPatch(item({ kind: "theme", title: "  " }))).toBeNull();
  });

  test("index prefers an explicit symbol as the indexId", () => {
    expect(
      spotlightApplyPatch(item({ id: "index:nifty50", kind: "index", title: "Nifty 50", symbol: "NIFTY" })),
    ).toEqual({ type: "index", indexId: "NIFTY" });
  });

  test("index derives the indexId by stripping the index: prefix from the id", () => {
    expect(
      spotlightApplyPatch(item({ id: "index:nifty50", kind: "index", title: "Nifty 50" })),
    ).toEqual({ type: "index", indexId: "nifty50" });
  });

  test("index with a bare id (no prefix, no symbol) uses the id as-is", () => {
    expect(spotlightApplyPatch(item({ id: "sensex", kind: "index", title: "Sensex" }))).toEqual({
      type: "index",
      indexId: "sensex",
    });
  });

  test("index with a blank symbol falls through to the id derivation", () => {
    expect(
      spotlightApplyPatch(item({ id: "index:banknifty", kind: "index", title: "Bank Nifty", symbol: " " })),
    ).toEqual({ type: "index", indexId: "banknifty" });
  });

  test("index with only the prefix and no symbol returns null", () => {
    expect(spotlightApplyPatch(item({ id: "index:", kind: "index", title: "Nifty 50" }))).toBeNull();
    expect(spotlightApplyPatch(item({ id: "", kind: "index", title: "Nifty 50" }))).toBeNull();
  });

  test("unknown kind returns null", () => {
    expect(spotlightApplyPatch(item({ kind: "mystery" as never }))).toBeNull();
  });

  test("missing item returns null", () => {
    expect(spotlightApplyPatch(null as unknown as SpotlightItem)).toBeNull();
    expect(spotlightApplyPatch(undefined as unknown as SpotlightItem)).toBeNull();
  });
});

describe("mergeSectors", () => {
  test("appends new sectors preserving order (array form)", () => {
    expect(mergeSectors(["Banking"], ["Pharma", "IT"])).toEqual(["Banking", "Pharma", "IT"]);
  });

  test("accepts a sectors patch object", () => {
    expect(mergeSectors(["Banking"], { type: "sectors", sectors: ["Pharma"] })).toEqual([
      "Banking",
      "Pharma",
    ]);
  });

  test("dedupes against current and within the incoming values, order-preserved", () => {
    expect(mergeSectors(["Banking", "IT"], ["IT", "Pharma", "Pharma", "Banking"])).toEqual([
      "Banking",
      "IT",
      "Pharma",
    ]);
  });

  test("dedupes duplicates already present in current", () => {
    expect(mergeSectors(["Banking", "Banking"], ["IT"])).toEqual(["Banking", "IT"]);
  });

  test("a non-sectors patch is a no-op copy", () => {
    const current = ["Banking"];
    const result = mergeSectors(current, { type: "symbol", symbol: "RELIANCE" });
    expect(result).toEqual(["Banking"]);
    expect(result).not.toBe(current);
  });

  test("into an empty current keeps incoming order; blank entries are skipped", () => {
    expect(mergeSectors([], ["", "  ", "Pharma"])).toEqual(["Pharma"]);
  });

  test("does not mutate current, the patch, or an incoming array", () => {
    const current = ["Banking"];
    const incoming = ["Pharma"];
    const patch = { type: "sectors" as const, sectors: incoming };
    mergeSectors(current, patch);
    mergeSectors(current, incoming);
    expect(current).toEqual(["Banking"]);
    expect(incoming).toEqual(["Pharma"]);
    expect(patch.sectors).toEqual(["Pharma"]);
  });
});

describe("mergeThemes", () => {
  test("appends new themes preserving order (array form)", () => {
    expect(mergeThemes(["AI"], ["EV", "Defence"])).toEqual(["AI", "EV", "Defence"]);
  });

  test("accepts a themes patch object and dedupes", () => {
    expect(mergeThemes(["AI", "EV"], { type: "themes", themes: ["EV", "AI Infra", "AI Infra"] })).toEqual([
      "AI",
      "EV",
      "AI Infra",
    ]);
  });

  test("a non-themes patch is a no-op copy", () => {
    const current = ["AI"];
    const result = mergeThemes(current, { type: "index", indexId: "nifty50" });
    expect(result).toEqual(["AI"]);
    expect(result).not.toBe(current);
  });

  test("does not mutate current", () => {
    const current = ["AI"];
    mergeThemes(current, ["EV"]);
    expect(current).toEqual(["AI"]);
  });
});

describe("toggleSector", () => {
  test("adds a sector that is not present, at the end", () => {
    expect(toggleSector(["Banking"], "Pharma")).toEqual(["Banking", "Pharma"]);
  });

  test("removes a sector that is present, keeping the rest in order", () => {
    expect(toggleSector(["Banking", "Pharma", "IT"], "Pharma")).toEqual(["Banking", "IT"]);
  });

  test("toggling twice returns to the original selection", () => {
    const once = toggleSector(["Banking"], "Pharma");
    expect(toggleSector(once, "Pharma")).toEqual(["Banking"]);
  });

  test("removes all copies if current somehow holds duplicates", () => {
    expect(toggleSector(["Pharma", "Banking", "Pharma"], "Pharma")).toEqual(["Banking"]);
  });

  test("a blank name is a no-op and does not mutate current", () => {
    const current = ["Banking"];
    const result = toggleSector(current, " ");
    expect(result).toEqual(["Banking"]);
    expect(current).toEqual(["Banking"]);
  });
});

describe("toggleTheme", () => {
  test("adds a theme that is not present", () => {
    expect(toggleTheme(["AI"], "EV")).toEqual(["AI", "EV"]);
  });

  test("removes a theme that is present", () => {
    expect(toggleTheme(["AI", "EV"], "AI")).toEqual(["EV"]);
  });
});
