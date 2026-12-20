// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import {
  fmtChosenParams,
  fmtParamValue,
  fmtWindowTime,
} from "./WalkForwardPanel.columns";

const localeNumber = (value: number) =>
  value.toLocaleString(undefined, { maximumFractionDigits: 2 });

describe("WalkForwardPanel column formatters", () => {
  it("slices window timestamps and falls back to an em dash", () => {
    expect(fmtWindowTime(undefined)).toBe("—");
    expect(fmtWindowTime("")).toBe("—");
    expect(fmtWindowTime("2026-01-05T09:15:00")).toBe("2026-01-05 09:15");
    expect(fmtWindowTime("2026-01-05T09:15:00+05:30")).toBe("2026-01-05 09:15");
  });

  it("formats param values by type", () => {
    expect(fmtParamValue(null)).toBe("—");
    expect(fmtParamValue(undefined)).toBe("—");
    expect(fmtParamValue(45)).toBe("45");
    expect(fmtParamValue(1.5)).toBe(localeNumber(1.5));
    expect(fmtParamValue(true)).toBe("on");
    expect(fmtParamValue(false)).toBe("off");
    expect(fmtParamValue("orb")).toBe("orb");
  });

  it("joins chosen params with a middle dot, or an em dash when empty", () => {
    expect(fmtChosenParams(undefined)).toBe("—");
    expect(fmtChosenParams({})).toBe("—");
    expect(fmtChosenParams({ or_minutes: 45, sl_pct: 1.5 })).toBe(
      `or_minutes=45 · sl_pct=${localeNumber(1.5)}`,
    );
  });
});
