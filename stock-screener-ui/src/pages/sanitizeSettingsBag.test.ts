import { describe, expect, it } from "vitest";
import { sanitizeSettingsBag } from "./sanitizeSettingsBag";

const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

// {"k":"..."} is 8 bytes of JSON overhead around the value string.
const bagOf = (value: string) => ({ k: value });

describe("sanitizeSettingsBag byte budget", () => {
  it("accepts a bag exactly at the 2048-byte budget", () => {
    const bag = bagOf("x".repeat(2040));
    expect(bytesOf(bag)).toBe(2048);
    expect(sanitizeSettingsBag(bag)).toEqual(bag);
  });

  it("rejects one byte over the budget", () => {
    expect(sanitizeSettingsBag(bagOf("x".repeat(2041)))).toBeUndefined();
  });

  it("counts UTF-8 bytes, not UTF-16 code units, for multibyte content", () => {
    const bag = bagOf("é".repeat(1021));
    // 1029 UTF-16 units look under budget; the encoded form is 2050 bytes.
    expect(JSON.stringify(bag).length).toBeLessThanOrEqual(2048);
    expect(bytesOf(bag)).toBe(2050);
    expect(sanitizeSettingsBag(bag)).toBeUndefined();
  });

  it("accepts multibyte content exactly at the byte boundary", () => {
    const bag = bagOf("é".repeat(1020));
    expect(bytesOf(bag)).toBe(2048);
    expect(sanitizeSettingsBag(bag)).toEqual(bag);
  });
});
