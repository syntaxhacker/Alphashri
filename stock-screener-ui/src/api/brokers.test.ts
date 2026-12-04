import { describe, it, expect } from "vitest";
import * as brokers from "./brokers";
import { getBrokerStatus, connectFyers, disconnectFyers } from "./brokers";

// NOTE: BrokerStatus is a TypeScript interface (erased at runtime), so the
// type-shape tests that constructed a literal and re-asserted its own props
// were removed as tautological. The three functions below are thin API
// wrappers; their request/response behaviour is covered by state-layer tests
// that call them through mocked apiFetch/apiGet. A single smoke test is kept
// here solely so this file remains a valid vitest suite (guards the export
// surface against accidental removal). Upstox is status-only since the OAuth
// removal; Fyers connect/disconnect keep their existing contract.
describe("brokers module exports", () => {
  it("exposes getBrokerStatus, connectFyers and disconnectFyers as functions", () => {
    expect(typeof getBrokerStatus).toBe("function");
    expect(typeof connectFyers).toBe("function");
    expect(typeof disconnectFyers).toBe("function");
    expect(Object.keys(brokers)).not.toContain("connectUpstox");
    expect(Object.keys(brokers)).not.toContain("disconnectUpstox");
  });
});
