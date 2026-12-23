import { describe, expect, it } from "vitest";
import { termTooltip } from "./termChart";

describe("termTooltip", () => {
  it("escapes the expiry label (tooltip content is innerHTML)", () => {
    const html = termTooltip({
      label: `<img src=x onerror="alert(1)">`,
      dte: 7,
      iv: 21.5,
      date: null,
    });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain("IV 21.5%");
  });
});
