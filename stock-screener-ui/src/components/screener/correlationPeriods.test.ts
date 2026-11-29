// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test } from "vitest";
import {
  DAILY_PERIODS,
  INTRADAY_PERIODS,
  resolvePeriodOption,
  type PeriodOption,
  type PeriodUnit,
} from "./correlationPeriods";

const LABEL_UNIT: Record<string, PeriodUnit> = { d: "days", m: "minutes", Y: "days" };

function unitFromLabel(label: string): PeriodUnit {
  const suffix = label.match(/^\d+([dmY])$/)?.[1];
  if (!suffix) throw new Error(`Unparseable period label: ${label}`);
  return LABEL_UNIT[suffix];
}

describe("correlation period options", () => {
  test("every label's unit matches its explicit unit field", () => {
    const all: PeriodOption[] = [...DAILY_PERIODS, ...INTRADAY_PERIODS];
    for (const option of all) {
      expect(unitFromLabel(option.label), `${option.label} must match unit`).toBe(option.unit);
    }
  });

  test("intraday windows stay in days and their tooltips name the 1-minute bars", () => {
    for (const option of INTRADAY_PERIODS) {
      expect(option.unit).toBe("days");
      expect(option.title).toContain("1-minute bars");
    }
  });

  test("resolves the same option for a deep-link value and a UI selection", () => {
    expect(resolvePeriodOption("intraday", "5")).toEqual({
      value: "5",
      label: "5d",
      unit: "days",
      title: "5 days of 1-minute bars",
    });
    expect(resolvePeriodOption("daily", "90")).toEqual(
      DAILY_PERIODS.find((option) => option.value === "90"),
    );
  });

  test("unknown or absent periods fall back to the timeframe default", () => {
    expect(resolvePeriodOption("intraday", "999")).toBe(INTRADAY_PERIODS[0]);
    expect(resolvePeriodOption("intraday", null)).toBe(INTRADAY_PERIODS[0]);
    expect(resolvePeriodOption("intraday", undefined)).toBe(INTRADAY_PERIODS[0]);
    expect(resolvePeriodOption("daily", "999")).toBe(
      DAILY_PERIODS.find((option) => option.value === "90"),
    );
    expect(resolvePeriodOption("daily", null)).toBe(
      DAILY_PERIODS.find((option) => option.value === "90"),
    );
  });
});
