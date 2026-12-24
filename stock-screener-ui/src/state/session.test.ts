// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  broadcastSessionReset,
  clearUserScopedStorage,
  onSessionReset,
} from "./session";

describe("session reset registry", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("notifies every registered listener", () => {
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = onSessionReset(first);
    const offSecond = onSessionReset(second);

    broadcastSessionReset();

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    offFirst();
    offSecond();
  });

  it("stops notifying a listener after it unsubscribes", () => {
    const listener = vi.fn();
    const off = onSessionReset(listener);
    off();

    broadcastSessionReset();

    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps resetting the rest when one listener throws", () => {
    const healthy = vi.fn();
    const offBad = onSessionReset(() => {
      throw new Error("stale store");
    });
    const offHealthy = onSessionReset(healthy);

    expect(() => broadcastSessionReset()).not.toThrow();
    expect(healthy).toHaveBeenCalledTimes(1);
    offBad();
    offHealthy();
  });
});

describe("clearUserScopedStorage", () => {
  afterEach(() => {
    localStorage.clear();
  });

  it("removes per-user keys and prefixes but keeps device preferences", () => {
    localStorage.setItem("premium-paper-trades", "[]");
    localStorage.setItem("options.workspace.v1", "{}");
    localStorage.setItem("options.legs.v1.NIFTY", "[]");
    localStorage.setItem("alphashri_surge_seen:7", "{}");
    localStorage.setItem("alphashri_notifier_hidden:7", "[]");
    localStorage.setItem("alphashri_ui_density", "compact");
    localStorage.setItem("home.market", "usa");

    clearUserScopedStorage();

    expect(localStorage.getItem("premium-paper-trades")).toBeNull();
    expect(localStorage.getItem("options.workspace.v1")).toBeNull();
    expect(localStorage.getItem("options.legs.v1.NIFTY")).toBeNull();
    expect(localStorage.getItem("alphashri_surge_seen:7")).toBeNull();
    expect(localStorage.getItem("alphashri_notifier_hidden:7")).toBeNull();
    expect(localStorage.getItem("alphashri_ui_density")).toBe("compact");
    expect(localStorage.getItem("home.market")).toBe("usa");
  });
});
