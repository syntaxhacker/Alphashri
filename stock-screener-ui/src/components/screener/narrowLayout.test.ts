// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { getColumnsForScreener } from "./columns";
import { narrowMetricColumns, screenerColumnWidths, SCREENER_NARROW_QUERY } from "./narrowLayout";

describe("narrow screener layout", () => {
  it("uses a sub-900px breakpoint", () => {
    expect(SCREENER_NARROW_QUERY).toBe("(max-width: 899px)");
  });

  it("keeps symbol, change and price, dropping sector at narrow width", () => {
    const cols = narrowMetricColumns(getColumnsForScreener("trending"));
    expect(cols.map((col) => col.key)).toEqual(["symbol", "day_change", "upstox_price"]);
  });

  it("prefers volume over price when a profile has both", () => {
    const cols = narrowMetricColumns(getColumnsForScreener("buyer_interest_enhanced"));
    expect(cols[0].key).toBe("symbol");
    expect(cols.map((col) => col.key)).toContain("volume_m");
    expect(cols.map((col) => col.key)).not.toContain("sector");
  });

  it("fits every declared narrow column inside a 390px viewport minus page padding", () => {
    const profiles = [
      "trending",
      "52w_high",
      "near_52w_breakout",
      "touched_52w_high",
      "buyer_interest_enhanced",
      "market_open_gap",
      "rsi_reversal",
      "nifty_movers",
      "high_momentum",
      "undervalued",
      "intraday_5m",
      "intraday_10m",
      "intraday_15m",
    ];
    const priceKeys = ["upstox_price", "ltp", "last_price", "tv_price", "price", "close"];
    for (const id of profiles) {
      const cols = narrowMetricColumns(getColumnsForScreener(id));
      const widths = screenerColumnWidths(cols, 358, true);
      const total = [...widths.values()].reduce((sum, width) => sum + width, 0);
      expect(total, id).toBeLessThanOrEqual(358);
      expect(widths.get("symbol"), id).toBeGreaterThanOrEqual(80);
      expect(cols.some((col) => col.key === "sector"), id).toBe(false);
      const prices = cols.filter((col) => priceKeys.includes(col.key));
      for (const price of prices) {
        // Inner width after the narrow table's 8px×2 cell padding must hold
        // `₹2940.00` (~55px) with headroom for a larger five-figure value.
        expect(widths.get(price.key)! - 16, `${id}/${price.key}`).toBeGreaterThanOrEqual(56);
      }
    }
  });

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
