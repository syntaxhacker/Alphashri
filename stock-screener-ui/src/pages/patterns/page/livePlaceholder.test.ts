import { describe, expect, test } from "vitest";
import type { LiveLoopStatus } from "@/state/chartPatterns";
import {
  liveFallbackActive,
  liveLoopPhase,
  livePlaceholderCopy,
  liveSeedReasonLabel,
} from "./livePlaceholder";

describe("liveLoopPhase", () => {
  test("no status, or a healthy loop, is waiting", () => {
    expect(liveLoopPhase(null)).toBe("waiting");
    expect(liveLoopPhase(undefined)).toBe("waiting");
    expect(
      liveLoopPhase({ enabled: true, last_poll_at: "2026-12-15T10:00:00Z" }),
    ).toBe("waiting");
    expect(liveLoopPhase({ enabled: true, seed_pause_reason: "" })).toBe("waiting");
    expect(liveLoopPhase({ enabled: true, seed_pause_reason: null })).toBe("waiting");
  });

  test("disabled wins over a pause reason", () => {
    expect(
      liveLoopPhase({ enabled: false, seed_pause_reason: "api_budget_reserve" }),
    ).toBe("disabled");
  });

  test("a seed pause reason is paused", () => {
    expect(
      liveLoopPhase({ enabled: true, seed_pause_reason: "api_budget_reserve" }),
    ).toBe("paused");
  });
});

describe("liveFallbackActive", () => {
  test("only paused/disabled live offers the stored-hits fallback", () => {
    expect(liveFallbackActive(null)).toBe(false);
    expect(liveFallbackActive({ enabled: true })).toBe(false);
    expect(liveFallbackActive({ enabled: false })).toBe(true);
    expect(liveFallbackActive({ seed_pause_reason: "api_budget_exhausted" })).toBe(true);
  });
});

describe("liveSeedReasonLabel", () => {
  test("known reasons get human copy, unknown ones are humanized", () => {
    expect(liveSeedReasonLabel("api_budget_reserve")).toBe("API budget reserve reached");
    expect(liveSeedReasonLabel("live_seed_reserve")).toBe(
      "Seeding throttled to protect the API budget",
    );
    expect(liveSeedReasonLabel("api_budget_exhausted")).toBe("API budget exhausted");
    expect(liveSeedReasonLabel("mystery_reason")).toBe("mystery reason");
    expect(liveSeedReasonLabel(null)).toBeNull();
    expect(liveSeedReasonLabel("  ")).toBeNull();
  });
});

describe("livePlaceholderCopy", () => {
  test("waiting keeps the existing live copy", () => {
    const copy = livePlaceholderCopy(null);
    expect(copy).toEqual({
      headline: "Waiting for live hits",
      detail: "Live Intraday updates automatically during market hours.",
      reason: null,
    });
  });

  test("paused names the reason and the seeded counts", () => {
    const status: LiveLoopStatus = {
      enabled: true,
      seed_pause_reason: "api_budget_reserve",
      seeded_symbols: 120,
      total_symbols: 501,
    };
    const copy = livePlaceholderCopy(status);
    expect(copy.headline).toBe("Live seeding is waiting for API budget");
    expect(copy.detail).toBe("API budget reserve reached · 120 / 501 symbols seeded");
    expect(copy.reason).toBe("api_budget_reserve");
  });

  test("a throttled pass says throttled, not paused", () => {
    const copy = livePlaceholderCopy({ seed_pause_reason: "live_seed_reserve" });
    expect(copy.headline).toBe("Live seeding is throttled");
    expect(copy.detail).toBe("Seeding throttled to protect the API budget");
  });

  test("an exhausted budget reads as paused", () => {
    const copy = livePlaceholderCopy({ seed_pause_reason: "api_budget_exhausted" });
    expect(copy.headline).toBe("Live seeding paused");
    expect(copy.detail).toBe("API budget exhausted");
  });

  test("an unknown reason is still surfaced, not hidden", () => {
    const copy = livePlaceholderCopy({ seed_pause_reason: "some_new_limit" });
    expect(copy.headline).toBe("Live seeding paused");
    expect(copy.detail).toBe("some new limit");
    expect(copy.reason).toBe("some_new_limit");
  });

  test("disabled explains the kill switch", () => {
    const copy = livePlaceholderCopy({ enabled: false });
    expect(copy.headline).toBe("Live Intraday is off");
    expect(copy.detail).toContain("PATTERN_LIVE_ENABLED");
    expect(copy.reason).toBe("disabled");
  });
});
