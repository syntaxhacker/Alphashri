import { describe, expect, test } from "vitest";
import { getMoneyness } from "./options";

describe("getMoneyness", () => {
  test("returns ATM when strike equals spot", () => {
    expect(getMoneyness(100, 100, "CE")).toBe("ATM");
    expect(getMoneyness(100, 100, "PE")).toBe("ATM");
  });

  test("returns ATM when strike is within 0.1% of spot", () => {
    expect(getMoneyness(100.05, 100, "CE")).toBe("ATM");
    expect(getMoneyness(99.95, 100, "CE")).toBe("ATM");
    expect(getMoneyness(100.05, 100, "PE")).toBe("ATM");
    expect(getMoneyness(99.95, 100, "PE")).toBe("ATM");
  });

  test("returns ITM and OTM for CE options", () => {
    expect(getMoneyness(90, 100, "CE")).toBe("ITM");
    expect(getMoneyness(80, 100, "CE")).toBe("ITM");
    expect(getMoneyness(110, 100, "CE")).toBe("OTM");
    expect(getMoneyness(120, 100, "CE")).toBe("OTM");
  });

  test("returns ITM and OTM for PE options", () => {
    expect(getMoneyness(110, 100, "PE")).toBe("ITM");
    expect(getMoneyness(120, 100, "PE")).toBe("ITM");
    expect(getMoneyness(90, 100, "PE")).toBe("OTM");
    expect(getMoneyness(80, 100, "PE")).toBe("OTM");
  });

  test("handles boundary at 0.1% threshold for CE", () => {
    const spot = 10000;
    const justInside = spot * 0.001;
    expect(getMoneyness(spot + justInside, spot, "CE")).toBe("ATM");
    expect(getMoneyness(spot - justInside, spot, "CE")).toBe("ATM");
    expect(getMoneyness(spot + justInside + 0.01, spot, "CE")).toBe("OTM");
    expect(getMoneyness(spot - justInside - 0.01, spot, "CE")).toBe("ITM");
  });

  test("handles boundary at 0.1% threshold for PE", () => {
    const spot = 10000;
    const justInside = spot * 0.001;
    expect(getMoneyness(spot + justInside, spot, "PE")).toBe("ATM");
    expect(getMoneyness(spot - justInside, spot, "PE")).toBe("ATM");
    expect(getMoneyness(spot + justInside + 0.01, spot, "PE")).toBe("ITM");
    expect(getMoneyness(spot - justInside - 0.01, spot, "PE")).toBe("OTM");
  });
});
