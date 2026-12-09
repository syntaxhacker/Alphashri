import { describe, it, expect } from "vitest";
import { evidenceTrendingResponse } from "./screenerEvidence";

describe("screener evidence trending rows", () => {
  it("labels every relabelled ticker with its real sector", () => {
    const res = evidenceTrendingResponse();
    const bySymbol = new Map(
      [...res.approaching, ...res.touched].map((r) => [r.symbol, r.sector]),
    );
    // RELIANCE is Energy and INFY is Technology — the shared MOCK fixture's
    // Finance/Healthcare labels must not survive the evidence relabel.
    expect(bySymbol.get("RELIANCE")).toBe("Energy");
    expect(bySymbol.get("TCS")).toBe("Technology");
    expect(bySymbol.get("INFY")).toBe("Technology");
    expect([...bySymbol.values()]).not.toContain("Finance");
    expect([...bySymbol.values()]).not.toContain("Healthcare");
  });
});
