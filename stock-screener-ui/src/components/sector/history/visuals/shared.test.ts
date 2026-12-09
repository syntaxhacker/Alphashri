import { describe, expect, test } from "vitest";
import { escapeHtml } from "./shared";

// Pins the exact pre-consolidation behaviour of the seven deleted local
// copies: `&` first (entities it creates are not re-escaped), then `<`, `>`,
// `"`; apostrophes pass through untouched; nullish becomes "".
describe("shared escapeHtml", () => {
  test("escapes &, <, > and double quotes in the original order", () => {
    expect(escapeHtml(`<a href="x?a=1&b=2">Tom & Jerry</a>`)).toBe(
      "&lt;a href=&quot;x?a=1&amp;b=2&quot;&gt;Tom &amp; Jerry&lt;/a&gt;",
    );
    expect(escapeHtml("&lt;already&gt;")).toBe("&amp;lt;already&amp;gt;");
    expect(escapeHtml("it's <fine>")).toBe("it's &lt;fine&gt;");
  });

  test("coerces nullish and non-string values like the former RotationRrg copy", () => {
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
    expect(escapeHtml(42)).toBe("42");
  });
});
