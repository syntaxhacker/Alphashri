import { describe, it, expect } from "vitest";
import { get52wLowColumns } from "./52wLow";
import { cellOf, cellText, fmtOf } from "./columnTestFixtures";

function findFmt(key: string) {
  return fmtOf(get52wLowColumns, key) as (v: any, row?: any) => any;
}

describe("52wLow columns", () => {
  it("returns 12 columns by default", () => {
    expect(get52wLowColumns().length).toBe(12);
    expect(get52wLowColumns("approaching").length).toBe(12);
    expect(get52wLowColumns("touched").length).toBe(12);
  });

  it("core columns exist", () => {
    const keys = get52wLowColumns().map((c) => c.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        "symbol",
        "score",
        "from_52w_low_pct",
        "low_52w",
        "high_52w",
        "upstox_price",
        "days_ago",
        "volume_m",
        "volume",
        "rsi",
        "adx",
        "day_change",
      ]),
    );
  });

  describe("from_52w_low_pct formatting (52W low gap %)", () => {
    it.each([
      [0, "0.00%"],
      [0.3, "+0.30%"],
      [2, "+2.00%"],
      [13.36, "+13.36%"],
      [-1.5, "-1.50%"],
    ])("gap %s -> %s with one neutral signed format", (val, expVal) => {
      const cell = cellOf(() => findFmt("from_52w_low_pct")(val));
      expect(cell.text).toBe(expVal);
      // No colour ramp: mirror the 52W-high gap cell's neutral signed format.
      expect(cell.tone).toBe("");
    });

    it("renders mono, tabular and right aligned", () => {
      const cell = cellOf(() => findFmt("from_52w_low_pct")(2));
      expect(cell.className).toContain("font-mono");
      expect(cell.className).toContain("tabular-nums");
      expect(cell.className).toContain("text-right");
    });

    it("NaN/Infinity render a dash without throwing", () => {
      expect(cellText(() => findFmt("from_52w_low_pct")(NaN))).toBe("—");
      expect(cellText(() => findFmt("from_52w_low_pct")(Infinity))).toBe("—");
      expect(cellText(() => findFmt("from_52w_low_pct")(-Infinity))).toBe("—");
    });
  });

  it("all columns sortable", () => {
    get52wLowColumns().forEach((c) => expect(c.sortable).toBe(true));
  });
});
