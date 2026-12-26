import { afterEach, describe, expect, test, vi } from "vitest";
import { REDUCED_MOTION_QUERY, prefersReducedMotion } from "./motion";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("REDUCED_MOTION_QUERY is the reduced-motion media query", () => {
  expect(REDUCED_MOTION_QUERY).toBe("(prefers-reduced-motion: reduce)");
});

describe("prefersReducedMotion", () => {
  test("returns false for present but non-callable matchMedia values", () => {
    for (const matchMedia of [null, {}, "unavailable"]) {
      vi.stubGlobal("window", { matchMedia });
      expect(prefersReducedMotion()).toBe(false);
    }
  });

  test("returns false when the matchMedia getter throws", () => {
    vi.stubGlobal("window", {
      get matchMedia() {
        throw new Error("unavailable");
      },
    });
    expect(prefersReducedMotion()).toBe(false);
  });

  test("reads the shared media query", () => {
    const matchMedia = vi.fn(() => ({ matches: true }));
    vi.stubGlobal("window", { matchMedia });
    expect(prefersReducedMotion()).toBe(true);
    expect(matchMedia).toHaveBeenCalledWith(REDUCED_MOTION_QUERY);
  });

  test("returns false when motion is allowed", () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
    expect(prefersReducedMotion()).toBe(false);
  });

  test("is safe without window or matchMedia", () => {
    vi.stubGlobal("window", undefined);
    expect(prefersReducedMotion()).toBe(false);
    vi.stubGlobal("window", {});
    expect(prefersReducedMotion()).toBe(false);
  });

  test("is safe when matchMedia throws", () => {
    vi.stubGlobal("window", {
      matchMedia: () => {
        throw new Error("unavailable");
      },
    });
    expect(prefersReducedMotion()).toBe(false);
  });
});
