import { describe, expect, test } from "vitest";
import { escapeHtml } from "./html";

describe("escapeHtml", () => {
  test("escapes every HTML-sensitive character", () => {
    expect(escapeHtml("<&>\"'")).toBe("&lt;&amp;&gt;&quot;&#39;");
  });

  test("stringifies values and maps nullish values to an empty string", () => {
    expect(escapeHtml(42)).toBe("42");
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
  });

  test("leaves ordinary text unchanged", () => {
    expect(escapeHtml("NVIDIA Corporation")).toBe("NVIDIA Corporation");
  });
});
