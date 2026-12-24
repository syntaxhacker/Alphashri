import { afterEach, describe, expect, test, vi } from "vitest";
import { logoUrl } from "@/config/logos";
import { createLogoHrefResolver, safeLogoid } from "./logoHref";

const logoControl = vi.hoisted(() => ({ throwOnLogoUrl: false }));

vi.mock("@/config/logos", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/logos")>();
  return {
    ...actual,
    logoUrl: (logoid: string): string => {
      if (logoControl.throwOnLogoUrl) throw new Error("logoUrl boom");
      return actual.logoUrl(logoid);
    },
  };
});

afterEach(() => {
  logoControl.throwOnLogoUrl = false;
  vi.unstubAllGlobals();
});

describe("safeLogoid", () => {
  test("trims valid slugs and rejects unusable values", () => {
    expect(safeLogoid("  abc-123  ")).toBe("abc-123");
    expect(safeLogoid("bad slug")).toBeNull();
    expect(safeLogoid(null)).toBeNull();
  });
});

describe("resolveLogoHref", () => {
  test("keeps a relative URL when window is unavailable", () => {
    vi.stubGlobal("window", undefined);
    const resolveLogoHref = createLogoHrefResolver();
    expect(resolveLogoHref("RELATIVE1")).toBe(logoUrl("RELATIVE1"));
  });

  test("resolves an absolute URL against the current origin", () => {
    vi.stubGlobal("window", { location: { origin: "https://one.example" } });
    const resolveLogoHref = createLogoHrefResolver();
    expect(resolveLogoHref("ABSOLUTE1")).toBe("https://one.example/api/logos/ABSOLUTE1.svg?v=2");
  });

  test("keys cached URLs by origin as well as logoid", () => {
    vi.stubGlobal("window", { location: { origin: "https://one.example" } });
    const resolveLogoHref = createLogoHrefResolver();
    expect(resolveLogoHref("ORIGIN1")).toBe("https://one.example/api/logos/ORIGIN1.svg?v=2");
    vi.stubGlobal("window", { location: { origin: "https://two.example" } });
    expect(resolveLogoHref("ORIGIN1")).toBe("https://two.example/api/logos/ORIGIN1.svg?v=2");
  });

  test("keeps warm entries isolated between resolver instances", () => {
    vi.stubGlobal("window", { location: { origin: "https://one.example" } });
    const firstResolver = createLogoHrefResolver();
    const secondResolver = createLogoHrefResolver();
    const expected = "https://one.example/api/logos/SHARED1.svg?v=2";
    expect(firstResolver("SHARED1")).toBe(expected);

    logoControl.throwOnLogoUrl = true;
    expect(() => secondResolver("SHARED1")).toThrow("logoUrl boom");
    expect(firstResolver("SHARED1")).toBe(expected);
  });
});
