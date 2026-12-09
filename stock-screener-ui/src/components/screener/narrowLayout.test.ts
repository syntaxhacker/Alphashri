// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { getColumnsForScreener } from "./columns";
import { screenerColumnWidths } from "./narrowLayout";

// Mobile-trimmed (Step 6): only the wide arms survive.
describe("screener layout (wide arms)", () => {
  it("wide symbol column fits the symbol text plus its TV/copy/replay affordances", () => {
    // At the old 88px floor the cell content (64px) left ~2px for the symbol
    // button once the sibling icons took their share, and the button
    // overflowed onto them — its centre hit the copy button instead. The
    // copy/replay actions now keep the 24px xs hit area, so the floor grows.
    for (const available of [900, 1166]) {
      const widths = screenerColumnWidths(getColumnsForScreener("trending"), available, false);
      expect(widths.get("symbol"), `available=${available}`).toBeGreaterThanOrEqual(192);
    }
  });

  it("sizes the wide table to the panel and reserves room for sector values", () => {
    const cols = getColumnsForScreener("trending");
    const widths = screenerColumnWidths(cols, 1166, false);
    const total = [...widths.values()].reduce((sum, width) => sum + width, 0);
    expect(total).toBeLessThanOrEqual(1166);
    expect(widths.get("sector")).toBeGreaterThanOrEqual(108);
  });
});
