// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { getColumnsForScreener } from "./columns";
import { screenerColumnWidths } from "./narrowLayout";

// Mobile-trimmed (Step 6): only the wide arms survive.
describe("screener layout (wide arms)", () => {
  it("wide symbol column fits the symbol text plus its TV/copy/replay affordances", () => {
    // At 192 the cell content (a 10-char ticker + FRESH badge) ellipsised the
    // symbol text down to ~53px. 232 is the measured fit at 1280x800.
    for (const available of [900, 1166]) {
      const widths = screenerColumnWidths(getColumnsForScreener("trending"), available, false);
      expect(widths.get("symbol"), `available=${available}`).toBeGreaterThanOrEqual(232);
    }
    // The checkbox column reserves its 22px control plus the dense cell padding.
    const widths = screenerColumnWidths(getColumnsForScreener("trending"), 1166, false);
    expect(widths.get("selection")).toBeGreaterThanOrEqual(32);
  });

  it("sizes the wide table to the panel and reserves room for sector values", () => {
    const cols = getColumnsForScreener("trending");
    const widths = screenerColumnWidths(cols, 1166, false);
    const total = [...widths.values()].reduce((sum, width) => sum + width, 0);
    expect(total).toBeLessThanOrEqual(1166);
    expect(widths.get("sector")).toBeGreaterThanOrEqual(108);
  });
});
