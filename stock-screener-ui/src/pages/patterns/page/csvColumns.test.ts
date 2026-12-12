import { describe, expect, test } from "vitest";
import { toCsv } from "@/utils/copyCsv";
import { PATTERNS_CSV_COLUMNS } from "./csvColumns";

describe("PATTERNS_CSV_COLUMNS", () => {
  const keys = PATTERNS_CSV_COLUMNS.map((column) => column.key);

  test("omits the API-stripped risk columns instead of exporting permanent blanks", () => {
    for (const key of ["breakout_level", "target", "stop", "rr"]) {
      expect(keys).not.toContain(key);
    }
    expect(keys).toContain("confidence");
  });

  test("includes the visible score/price fields that are on the wire", () => {
    // Export-what-you-see additions: every key below exists on PatternHitDTO.
    for (const key of ["breakout_score", "to_52w_high", "range_pos", "start_price", "end_price", "pct_to_trigger"]) {
      expect(keys).toContain(key);
    }
  });

  test("a production-shaped item yields no blank risk cells", () => {
    // The API returns breakout_score but strips the four price-level risk fields.
    const item = Object.fromEntries(keys.map((key) => [key, "x"]));
    const csv = toCsv(
      [{ ...item, symbol: "RELIANCE", breakout_score: 62.1, confidence: 78.4 }],
      PATTERNS_CSV_COLUMNS,
    );
    const [header, row] = csv.split("\n");
    for (const label of ["Breakout", "Target", "Stop", "R:R"]) {
      expect(header.split(",")).not.toContain(label);
    }
    expect(row.split(",").every((cell) => cell !== "")).toBe(true);
  });
});
