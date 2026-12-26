import { describe, expect, test } from "vitest";
import { formatSignedPct } from "./visScale";

describe("formatSignedPct", () => {
  test("keeps the existing default output", () => {
    expect(formatSignedPct(1.234)).toBe("+1.23%");
    expect(formatSignedPct(-1.234)).toBe("-1.23%");
    expect(formatSignedPct(null)).toBe("—");
    expect(formatSignedPct(undefined)).toBe("—");
  });

  test("normalizes negative zero by default and allows the legacy output", () => {
    expect(formatSignedPct(-0.001)).toBe("0.00%");
    expect(formatSignedPct(-0.001, { normalizeZero: false })).toBe("-0.00%");
  });

  test("supports caller-specific dash and sign contracts", () => {
    expect(formatSignedPct(undefined, { dash: "–" })).toBe("–");
    expect(formatSignedPct(1.2, { signed: false })).toBe("1.20%");
    expect(formatSignedPct(-1.2, { signed: false })).toBe("-1.20%");
  });
});
