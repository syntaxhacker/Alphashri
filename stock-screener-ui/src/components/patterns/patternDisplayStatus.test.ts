import { describe, expect, test } from "vitest";
import type { PatternHitDTO } from "@/types/chartPatterns";
import {
  DEFAULT_PATTERN_FILTERS,
  passesResultFilters,
  sortStreamedHits,
} from "@/state/chartPatterns";
import { displayStatusForHit, patternDisplayStatus } from "./patternDisplayStatus";

describe("patternDisplayStatus (formatting only — backend owns the value)", () => {
  const setup = (displayStatus: string | null, rawStatus = "forming") =>
    patternDisplayStatus({ displayStatus, rawStatus });

  test("armed → FORMED · WAITING (info) with the base tooltip", () => {
    const s = setup("armed");
    expect(s.label).toBe("FORMED · WAITING");
    expect(s.tone).toBe("info");
    expect(s.tooltip).toBe("Inside the base, below the trigger");
  });

  test("raw forming stays FORMING, distinct from a formed-but-waiting base", () => {
    expect(patternDisplayStatus({ displayStatus: null, rawStatus: "forming" }).label).toBe("FORMING");
    expect(setup("armed").label).not.toBe("FORMING");
  });

  test("breakout → BREAKOUT (success)", () => {
    const s = setup("breakout");
    expect(s.label).toBe("BREAKOUT");
    expect(s.tone).toBe("success");
    expect(s.tooltip).toBe("Closed above the trigger");
  });

  test("extended → EXTENDED (warning)", () => {
    const s = setup("extended");
    expect(s.label).toBe("EXTENDED");
    expect(s.tone).toBe("warning");
    expect(s.tooltip).toBe(
      "More than 5% above the breakout trigger — the move is already in progress",
    );
  });

  test("invalid → INVALID (error)", () => {
    const s = setup("invalid");
    expect(s.label).toBe("INVALID");
    expect(s.tone).toBe("error");
    expect(s.tooltip).toBe("Below the base — the setup is broken");
  });

  test("uppercase backend values map to the same plain-English pill", () => {
    expect(setup("ARMED").label).toBe("FORMED · WAITING");
    expect(setup(" Armed ").label).toBe("FORMED · WAITING");
  });

  test("unknown backend values render verbatim, uppercased for the pill", () => {
    const s = setup("sideways", "confirmed");
    expect(s.label).toBe("SIDEWAYS");
    expect(s.tone).toBe("neutral");
    expect(s.tooltip).toBe("Unknown status");
  });

  test("raw-status vocabulary in display_status keeps the raw tone", () => {
    expect(setup("failed", "failed")).toMatchObject({ label: "FAILED", tone: "error" });
    expect(setup("marginal", "marginal")).toMatchObject({ label: "MARGINAL", tone: "warning" });
  });

  describe("missing display_status → raw status fallback", () => {
    test.each([
      ["confirmed", "CONFIRMED", "success", "Price closed beyond the pattern boundary"],
      ["forming", "FORMING", "info", "Price still inside / approaching the boundary"],
      [
        "failed",
        "FAILED",
        "error",
        "Crossed the boundary then closed back — pattern invalidated",
      ],
      ["marginal", "MARGINAL", "warning", "Low-confidence detection"],
    ] as const)("raw %s → %s (%s)", (rawStatus, label, tone, tooltip) => {
      const s = patternDisplayStatus({ displayStatus: null, rawStatus });
      expect(s.label).toBe(label);
      expect(s.tone).toBe(tone);
      expect(s.tooltip).toBe(tooltip);
    });

    test("undefined and blank display_status fall back to raw", () => {
      expect(patternDisplayStatus({ rawStatus: "confirmed" }).label).toBe("CONFIRMED");
      expect(patternDisplayStatus({ displayStatus: "  ", rawStatus: "forming" }).label).toBe(
        "FORMING",
      );
    });

    test("unknown raw status upper-cases with neutral tone", () => {
      const s = patternDisplayStatus({ displayStatus: null, rawStatus: "weird" });
      expect(s.label).toBe("WEIRD");
      expect(s.tone).toBe("neutral");
    });
  });
});

describe("displayStatusForHit", () => {
  const hit = (over: Record<string, unknown> = {}) =>
    ({
      pattern_id: "consolidation",
      status: "failed",
      base_days: 80,
      last_close: 90,
      trendlines: [
        [{ t: "2026-01-01", price: 130 }],
        [{ t: "2026-01-01", price: 100 }],
      ],
      display_status: "armed",
      ...over,
    }) as PatternHitDTO;

  test("renders the backend display_status verbatim, never a price-derived label", () => {
    // last_close 90 is below the 100 box bottom: derivation would say INVALID.
    expect(displayStatusForHit(hit()).label).toBe("FORMED · WAITING");
    expect(displayStatusForHit(hit({ display_status: "breakout", last_close: 90 })).label).toBe(
      "BREAKOUT",
    );
    expect(displayStatusForHit(hit({ display_status: "invalid", last_close: 140 })).label).toBe(
      "INVALID",
    );
  });

  test("falls back to the raw status when the backend field is absent", () => {
    expect(displayStatusForHit(hit({ display_status: undefined })).label).toBe("FAILED");
    expect(displayStatusForHit(hit({ display_status: null })).label).toBe("FAILED");
  });
});

describe("backend-field consumption in state/chartPatterns", () => {
  const hit = (overrides: Partial<PatternHitDTO> = {}): PatternHitDTO =>
    ({
      id: 1,
      symbol: "AAA",
      name: null,
      timeframe: "1D",
      pattern_id: "consolidation",
      pattern_name: "Consolidation",
      family: "continuation",
      direction: "neutral",
      status: "forming",
      quality: "strong",
      confidence: 80,
      start_date: "2026-01-01",
      end_date: "2026-02-01",
      start_price: 100,
      end_price: 110,
      bars_ago: 1,
      volume_confirmed: true,
      trendlines: [],
      notes: "",
      ...overrides,
    }) as PatternHitDTO;

  test("raw failed with suppressed display_status shows FAILED and fails the armed filter", () => {
    const failed = hit({ status: "failed", display_status: null });
    expect(displayStatusForHit(failed).label).toBe("FAILED");
    expect(
      passesResultFilters(failed, { ...DEFAULT_PATTERN_FILTERS, display_statuses: ["armed"] }),
    ).toBe(false);
  });

  test("display_statuses filter matches the backend display_status field", () => {
    const armed = hit({ display_status: "armed" });
    const breakout = hit({ display_status: "breakout" });
    const missing = hit({ display_status: null });
    const filters = { ...DEFAULT_PATTERN_FILTERS, display_statuses: ["armed"] };
    expect(passesResultFilters(armed, filters)).toBe(true);
    expect(passesResultFilters(breakout, filters)).toBe(false);
    expect(passesResultFilters(missing, filters)).toBe(false);
    expect(
      passesResultFilters(armed, { ...DEFAULT_PATTERN_FILTERS, display_statuses: ["ARMED"] }),
    ).toBe(true);
  });

  test("sort=distance orders by the pct_to_trigger field, nulls last", () => {
    const hits = [
      hit({ id: 1, symbol: "FAR", confidence: 90, pct_to_trigger: 18.2 }),
      hit({ id: 2, symbol: "CLOSE", confidence: 40, pct_to_trigger: -1.8 }),
      hit({ id: 3, symbol: "NULL1", confidence: 80, pct_to_trigger: null }),
      hit({ id: 4, symbol: "NULL2", confidence: 90 }),
      hit({ id: 5, symbol: "TIE", confidence: 70, pct_to_trigger: 1.8 }),
    ];
    const ordered = sortStreamedHits(hits, "distance");
    // |−1.8| = |1.8| tie → TIE wins on confidence; then FAR; nulls last by confidence.
    expect(ordered.map((h) => h.symbol)).toEqual(["TIE", "CLOSE", "FAR", "NULL2", "NULL1"]);
  });
});
