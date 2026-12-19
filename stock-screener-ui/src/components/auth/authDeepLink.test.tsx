// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearReturnTo,
  rememberReturnTo,
  restoreReturnTo,
  sanitizeReturnTo,
  takeReturnTo,
} from "./AuthProvider";

const RETURN_TO_KEY = "alphashri_auth_return_to";

describe("sanitizeReturnTo", () => {
  it("accepts same-origin app paths with query and hash", () => {
    expect(sanitizeReturnTo("/backtest?strategy=orb&symbol=INFY#trades")).toBe(
      "/backtest?strategy=orb&symbol=INFY#trades",
    );
    expect(sanitizeReturnTo("/screener")).toBe("/screener");
  });

  it.each([
    null,
    undefined,
    "",
    "backtest",
    "http://evil.com",
    "https://evil.com/steal",
    "//evil.com",
    "/\\evil.com",
    "/http://evil.com",
    "javascript:alert(1)",
  ])("rejects %s", (value) => {
    expect(sanitizeReturnTo(value)).toBeNull();
  });
});

describe("return-to storage", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    sessionStorage.clear();
    clearReturnTo();
  });

  it("round-trips through sessionStorage and is single use", () => {
    rememberReturnTo("/options/replay?positionId=42");
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBe("/options/replay?positionId=42");

    expect(takeReturnTo()).toBe("/options/replay?positionId=42");
    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
    expect(takeReturnTo()).toBeNull();
  });

  it("restores the remembered path into the address bar", () => {
    rememberReturnTo("/backtest?strategy=orb#trades");

    expect(restoreReturnTo()).toBe("/backtest?strategy=orb#trades");
    expect(
      window.location.pathname + window.location.search + window.location.hash,
    ).toBe("/backtest?strategy=orb#trades");
  });

  it("does not remember the app root", () => {
    rememberReturnTo("/");

    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
    expect(takeReturnTo()).toBeNull();
  });

  it("drops a stale remembered path when the gate opens at the app root", () => {
    sessionStorage.setItem(RETURN_TO_KEY, "/backtest");

    rememberReturnTo("/");

    expect(sessionStorage.getItem(RETURN_TO_KEY)).toBeNull();
    expect(takeReturnTo()).toBeNull();
  });

  it("falls back to memory when sessionStorage rejects writes", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage disabled");
    });
    try {
      rememberReturnTo("/news");
    } finally {
      setItem.mockRestore();
    }

    expect(takeReturnTo()).toBe("/news");
  });
});
