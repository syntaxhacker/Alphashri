import { describe, expect, it } from "vitest";
import {
  finiteNumber,
  finiteText,
  firstPresent,
  lenientNumber,
  plainObject,
} from "./wireParse";

describe("finiteNumber", () => {
  it("parses finite numbers and numeric strings, including padded and exponent forms", () => {
    expect(finiteNumber(42)).toBe(42);
    expect(finiteNumber(-0.5)).toBe(-0.5);
    expect(finiteNumber(" 123.45 ")).toBe(123.45);
    expect(finiteNumber("1e3")).toBe(1000);
  });

  it("keeps NaN, infinities and nullish/garbage values null — never 0", () => {
    expect(finiteNumber(Number.NaN)).toBeNull();
    expect(finiteNumber(Number.POSITIVE_INFINITY)).toBeNull();
    expect(finiteNumber(Number.NEGATIVE_INFINITY)).toBeNull();
    expect(finiteNumber(null)).toBeNull();
    expect(finiteNumber(undefined)).toBeNull();
    expect(finiteNumber("")).toBeNull();
    expect(finiteNumber("   ")).toBeNull();
    expect(finiteNumber("n/a")).toBeNull();
    expect(finiteNumber(true)).toBeNull();
    expect(finiteNumber({})).toBeNull();
  });
});

describe("finiteText", () => {
  it("keeps non-blank strings unchanged so callers can trim/case-fold", () => {
    expect(finiteText("RELIANCE")).toBe("RELIANCE");
    expect(finiteText("  Reliance  ")).toBe("  Reliance  ");
  });

  it("rejects blank strings, numbers and nullish values", () => {
    expect(finiteText("")).toBeNull();
    expect(finiteText("   ")).toBeNull();
    expect(finiteText(5)).toBeNull();
    expect(finiteText(Number.NaN)).toBeNull();
    expect(finiteText(Number.POSITIVE_INFINITY)).toBeNull();
    expect(finiteText(null)).toBeNull();
    expect(finiteText(undefined)).toBeNull();
  });
});

describe("plainObject", () => {
  it("returns object records and rejects arrays, scalars and nullish values", () => {
    expect(plainObject({ a: 1 })).toEqual({ a: 1 });
    expect(plainObject([])).toBeNull();
    expect(plainObject([1])).toBeNull();
    expect(plainObject("x")).toBeNull();
    expect(plainObject(3)).toBeNull();
    expect(plainObject(null)).toBeNull();
    expect(plainObject(undefined)).toBeNull();
  });
});

describe("lenientNumber", () => {
  it("keeps the legacy coercion: explicit empty string is absent, blank strings parse as 0", () => {
    expect(lenientNumber(42)).toBe(42);
    expect(lenientNumber("12.5")).toBe(12.5);
    expect(lenientNumber("")).toBeNull();
    expect(lenientNumber("   ")).toBe(0);
    expect(lenientNumber("n/a")).toBeNull();
    expect(lenientNumber(null)).toBeNull();
    expect(lenientNumber(undefined)).toBeNull();
    expect(lenientNumber(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("firstPresent", () => {
  it("returns the first non-nullish value and keeps 0, false and empty string", () => {
    expect(firstPresent(undefined, null, 0, 5)).toBe(0);
    expect(firstPresent(null, false)).toBe(false);
    expect(firstPresent(undefined, "")).toBe("");
    expect(firstPresent("a", "b")).toBe("a");
    expect(firstPresent(undefined, null)).toBeUndefined();
  });
});
