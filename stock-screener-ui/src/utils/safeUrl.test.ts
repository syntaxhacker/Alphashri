import { describe, expect, it } from "vitest";
import { safeExternalUrl } from "./safeUrl";

describe("safeExternalUrl", () => {
  it("keeps http(s) and relative links", () => {
    expect(safeExternalUrl("https://example.com/story?a=1")).toBe("https://example.com/story?a=1");
    expect(safeExternalUrl("http://example.com")).toBe("http://example.com");
    expect(safeExternalUrl("/report/index")).toBe("/report/index");
    expect(safeExternalUrl("  /chart/TCS  ")).toBe("/chart/TCS");
  });

  it.each([
    `javascript:alert(1)`,
    `JaVaScRiPt:alert(1)`,
    ` javascript:alert(1)`,
    `data:text/html,<script>alert(1)</script>`,
    `vbscript:msgbox(1)`,
    `file:///etc/passwd`,
    ``,
    null,
    undefined,
    42,
  ])("rejects %s", (value) => {
    expect(safeExternalUrl(value)).toBeNull();
  });
});
