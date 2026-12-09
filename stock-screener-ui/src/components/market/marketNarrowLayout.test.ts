// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { buildMarketColumns } from "./marketColumns";
import { applyMarketNarrowLayout, narrowMarketColumns } from "./marketNarrowLayout";

const ids = (columns: { id: string }[]) => columns.map((col) => col.id);

// Mobile-trimmed (Step 6): only the wide-path arm survives — it pins that the
// narrow-layout helpers leave wide rendering completely untouched.
describe("Market layout (wide path)", () => {
  it("keeps the wide column order, labels and sizes untouched", () => {
    const columns = buildMarketColumns();
    expect(ids(narrowMarketColumns(columns, false))).toEqual(ids(columns));
    const applied = applyMarketNarrowLayout(columns, false);
    expect(applied.every((col, i) => col.header === columns[i].header && col.size === columns[i].size)).toBe(true);
    expect(applied.find((col) => col.id === "day_change")?.header).toBe("DAY %");
  });
});
