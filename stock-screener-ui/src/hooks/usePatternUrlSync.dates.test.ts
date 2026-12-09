import { describe, it, expect } from "vitest";
import { parsePatternParams } from "./usePatternUrlSync";

describe("pattern from/to URL params", () => {
  it("parses from/to into from_date/to_date", () => {
    const parsed = parsePatternParams(
      new URLSearchParams("from=2026-06-01&to=2026-09-30T14%3A30"),
    );
    expect(parsed.filters.from_date).toBe("2026-06-01");
    expect(parsed.filters.to_date).toBe("2026-09-30T14:30");
  });

  it("ignores blank from/to", () => {
    const parsed = parsePatternParams(new URLSearchParams("from=&to="));
    expect(parsed.filters.from_date).toBeUndefined();
    expect(parsed.filters.to_date).toBeUndefined();
  });
});
