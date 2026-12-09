import { describe, expect, test } from "vitest";
import {
  changeChartColor,
  changeTextTone,
  directionGlyph,
  displayToneColor,
  qualityBadgeTone,
  qualityInfo,
  qualityLabel,
  statusBadgeTone,
  statusChartColor,
  statusLabel,
  textToneChartColor,
  titleCase,
} from "./patternTone";
import {
  INFO,
  NEUTRAL,
  NEGATIVE,
  PATTERN_CONFIRMED,
  PATTERN_FAILED,
  POSITIVE,
  TEXT_MUTED,
  WARNING,
} from "@/ui/palette";

describe("qualityInfo", () => {
  test("returns the catalogue entry for a known tier (case-insensitive)", () => {
    expect(qualityInfo("strong")).toEqual({ label: "Strong", description: "Clean geometry with several touches" });
    expect(qualityInfo("TEXTBOOK")).toEqual(qualityInfo("textbook"));
    expect(qualityInfo("fair")?.label).toBe("Fair");
    expect(qualityInfo("marginal")?.label).toBe("Marginal");
  });

  test("returns undefined for missing or unknown quality", () => {
    expect(qualityInfo(undefined)).toBeUndefined();
    expect(qualityInfo(null)).toBeUndefined();
    expect(qualityInfo("")).toBeUndefined();
    expect(qualityInfo("sideways")).toBeUndefined();
  });
});

describe("titleCase", () => {
  test("sentence-cases an uppercase display label (first char kept, rest lowered)", () => {
    expect(titleCase("ARMED")).toBe("Armed");
    expect(titleCase("BREAKOUT")).toBe("Breakout");
    expect(titleCase("EXTENDED")).toBe("Extended");
    expect(titleCase("INVALID")).toBe("Invalid");
    expect(titleCase("CONFIRMED")).toBe("Confirmed");
  });

  test("leaves already-lowercase and multi-word labels otherwise unchanged", () => {
    expect(titleCase("two words")).toBe("two words");
    expect(titleCase("never-triggered")).toBe("never-triggered");
    expect(titleCase("Armed")).toBe("Armed");
  });

  test("handles empty and single-character labels", () => {
    expect(titleCase("")).toBe("");
    expect(titleCase("A")).toBe("A");
    expect(titleCase("a")).toBe("a");
  });
});

describe("status helpers", () => {
  test("maps every known status to a badge tone and chart colour", () => {
    expect(statusBadgeTone("confirmed")).toBe("success");
    expect(statusBadgeTone("forming")).toBe("info");
    expect(statusBadgeTone("failed")).toBe("error");
    expect(statusBadgeTone("marginal")).toBe("warning");
    expect(statusBadgeTone("CONFIRMED")).toBe("success");
    expect(statusChartColor("confirmed")).toBe(PATTERN_CONFIRMED);
    expect(statusChartColor("failed")).toBe(PATTERN_FAILED);
  });

  test("falls back for unknown/empty statuses", () => {
    expect(statusBadgeTone(null)).toBe("default");
    expect(statusBadgeTone("sideways")).toBe("default");
    expect(statusChartColor(undefined)).toBe(TEXT_MUTED);
    expect(statusLabel("")).toBe("Unknown");
    expect(statusLabel("sideways")).toBe("Sideways");
  });
});

describe("quality helpers", () => {
  test("uses catalogue labels and tier tones", () => {
    expect(qualityLabel("textbook")).toBe("Textbook");
    expect(qualityBadgeTone("textbook")).toBe("success");
    expect(qualityBadgeTone("strong")).toBe("primary");
    expect(qualityBadgeTone("fair")).toBe("info");
    expect(qualityBadgeTone("marginal")).toBe("warning");
  });

  test("missing or unknown tiers render — everywhere, not a fabricated label", () => {
    expect(qualityLabel(null)).toBe("—");
    expect(qualityLabel(undefined)).toBe("—");
    expect(qualityLabel("")).toBe("—");
    expect(qualityLabel("custom")).toBe("—");
    expect(qualityLabel("weird", "—")).toBe("—");
    expect(qualityBadgeTone(undefined)).toBe("default");
  });
});

describe("change helpers", () => {
  test("positive prints positive-style colours, negative prints negative", () => {
    expect(changeChartColor(1)).toBe(PATTERN_CONFIRMED);
    expect(changeChartColor(-1)).toBe(PATTERN_FAILED);
    expect(changeTextTone(1)).toBe("success");
    expect(changeTextTone(-1)).toBe("error");
  });

  test("non-finite values are muted", () => {
    expect(changeChartColor(null)).toBe(TEXT_MUTED);
    expect(changeChartColor(Number.NaN)).toBe(TEXT_MUTED);
    expect(changeTextTone(undefined)).toBe("dimmed");
  });
});

describe("directionGlyph", () => {
  test("maps each direction to its glyph, tone and label", () => {
    expect(directionGlyph("bullish")).toEqual({ glyph: "▲", tone: "success", label: "Bullish" });
    expect(directionGlyph("bearish")).toEqual({ glyph: "▼", tone: "error", label: "Bearish" });
    expect(directionGlyph("neutral")).toEqual({ glyph: "◆", tone: "dimmed", label: "Neutral" });
  });

  test("is case-insensitive for known directions", () => {
    expect(directionGlyph("BULLISH")).toEqual({ glyph: "▲", tone: "success", label: "Bullish" });
    expect(directionGlyph("Bearish").tone).toBe("error");
    expect(directionGlyph("NEUTRAL")).toEqual({ glyph: "◆", tone: "dimmed", label: "Neutral" });
  });

  test("labels empty/unrecognised directions Unknown, not Neutral", () => {
    expect(directionGlyph(null)).toEqual({ glyph: "◆", tone: "dimmed", label: "Unknown" });
    expect(directionGlyph(undefined).label).toBe("Unknown");
    expect(directionGlyph("")).toEqual({ glyph: "◆", tone: "dimmed", label: "Unknown" });
    expect(directionGlyph("sideways")).toEqual({ glyph: "◆", tone: "dimmed", label: "Unknown" });
  });
});

describe("textToneChartColor", () => {
  test("maps each text tone to its raw colour", () => {
    expect(textToneChartColor("success")).toBe(POSITIVE);
    expect(textToneChartColor("error")).toBe(NEGATIVE);
    expect(textToneChartColor("dimmed")).toBe(TEXT_MUTED);
  });

  test("is case-insensitive and mutes unknown/missing tones", () => {
    expect(textToneChartColor("SUCCESS")).toBe(POSITIVE);
    expect(textToneChartColor("Error")).toBe(NEGATIVE);
    expect(textToneChartColor(null)).toBe(TEXT_MUTED);
    expect(textToneChartColor(undefined)).toBe(TEXT_MUTED);
    expect(textToneChartColor("")).toBe(TEXT_MUTED);
    expect(textToneChartColor("primary")).toBe(TEXT_MUTED);
  });
});

describe("displayToneColor", () => {
  test("maps every display tone to its palette colour", () => {
    expect(displayToneColor("success")).toBe(POSITIVE);
    expect(displayToneColor("warning")).toBe(WARNING);
    expect(displayToneColor("error")).toBe(NEGATIVE);
    expect(displayToneColor("info")).toBe(INFO);
    expect(displayToneColor("neutral")).toBe(NEUTRAL);
  });

  test("falls back to the neutral colour for an unknown tone", () => {
    expect(displayToneColor("sideways" as never)).toBe(NEUTRAL);
  });
});
