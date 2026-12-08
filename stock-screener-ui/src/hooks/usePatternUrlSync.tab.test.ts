import { describe, it, expect } from "vitest";
import { parsePatternParams } from "./usePatternUrlSync";

describe("tab param", () => {
  it("parses tab=watch and tab=scan, ignores unknown values", () => {
    expect(parsePatternParams(new URLSearchParams("tab=watch")).tab).toBe("watch");
    expect(parsePatternParams(new URLSearchParams("tab=scan")).tab).toBe("scan");
    expect(parsePatternParams(new URLSearchParams("tab=bogus")).tab).toBeNull();
    expect(parsePatternParams(new URLSearchParams("")).tab).toBeNull();
  });
});
