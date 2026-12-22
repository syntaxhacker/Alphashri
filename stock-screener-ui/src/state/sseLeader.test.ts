import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetSseLeaderForTests,
  getSseLeaderState,
  startSseLeaderElection,
  subscribeSseLeader,
  type SseLeaderState,
} from "./sseLeader";

const LOCK_NAME = "alphashri-sse-leader";
const LEASE_KEY = "alphashri-sse-leader-lease";
const LEASE_TTL_MS = 6000;

const originalLocksDescriptor = Object.getOwnPropertyDescriptor(navigator, "locks");

function setNavigatorLocks(value: unknown): void {
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    writable: true,
    value,
  });
}

function restoreNavigatorLocks(): void {
  if (originalLocksDescriptor) {
    Object.defineProperty(navigator, "locks", originalLocksDescriptor);
  } else {
    delete (navigator as unknown as Record<string, unknown>).locks;
  }
}

function setDocumentVisibility(visibility: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => visibility === "hidden",
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

function clearDocumentVisibilityStub(): void {
  delete (document as unknown as Record<string, unknown>).visibilityState;
  delete (document as unknown as Record<string, unknown>).hidden;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

type LockCallback = (lock: Lock | null) => unknown;
interface LockRequestOptions {
  mode?: string;
  ifAvailable?: boolean;
}

function createMockLockManager() {
  let held = false;
  const queue: Array<() => void> = [];

  const request = vi.fn(
    (
      name: string,
      options: LockRequestOptions | undefined,
      callback: LockCallback
    ): Promise<unknown> => {
      const acquire = () =>
        new Promise<unknown>((resolve, reject) => {
          held = true;
          const lock = { name, mode: options?.mode ?? "exclusive" } as Lock;
          Promise.resolve()
            .then(() => callback(lock))
            .then(
              (value) => {
                held = false;
                const next = queue.shift();
                if (next) next();
                resolve(value);
              },
              (error) => {
                held = false;
                const next = queue.shift();
                if (next) next();
                reject(error);
              }
            );
        });

      if (held) {
        if (options?.ifAvailable) {
          return Promise.resolve().then(() => callback(null));
        }
        return new Promise<unknown>((resolve, reject) => {
          queue.push(() => {
            acquire().then(resolve, reject);
          });
        });
      }
      return acquire();
    }
  );

  return { request, isHeld: () => held };
}

function readLease(): { id: string; expiresAt: number } {
  const raw = window.localStorage.getItem(LEASE_KEY);
  return raw ? (JSON.parse(raw) as { id: string; expiresAt: number }) : { id: "", expiresAt: 0 };
}

describe("sseLeader", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    restoreNavigatorLocks();
    clearDocumentVisibilityStub();
    window.localStorage.clear();
    __resetSseLeaderForTests();
  });

  afterEach(() => {
    __resetSseLeaderForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    restoreNavigatorLocks();
    clearDocumentVisibilityStub();
    window.localStorage.clear();
  });

  it("starts as non-leader before election begins when DOM is present", () => {
    expect(getSseLeaderState()).toEqual({ isLeader: false, visible: true });
  });

  it("acquires an available Web Lock and becomes leader", async () => {
    const locks = createMockLockManager();
    setNavigatorLocks(locks);

    const stop = startSseLeaderElection();
    await flushMicrotasks();

    expect(getSseLeaderState()).toEqual({ isLeader: true, visible: true });
    expect(locks.request).toHaveBeenCalledWith(
      LOCK_NAME,
      { ifAvailable: true, mode: "exclusive" },
      expect.any(Function)
    );

    stop();
    await flushMicrotasks();
    expect(getSseLeaderState().isLeader).toBe(false);
    expect(locks.isHeld()).toBe(false);
  });

  it("stays non-leader when ifAvailable returns null", async () => {
    const request = vi.fn((_name: string, _options: LockRequestOptions, callback: LockCallback) =>
      Promise.resolve().then(() => callback(null))
    );
    setNavigatorLocks({ request });

    const stop = startSseLeaderElection();
    await flushMicrotasks();

    expect(getSseLeaderState()).toEqual({ isLeader: false, visible: true });
    expect(request).toHaveBeenCalledTimes(1);

    stop();
    await flushMicrotasks();
  });

  it("prevents a second tab from acquiring while the first holds the lock", async () => {
    vi.useFakeTimers();
    const locks = createMockLockManager();
    setNavigatorLocks(locks);

    const tabA = await import("./sseLeader");
    tabA.__resetSseLeaderForTests();
    const stopA = tabA.startSseLeaderElection();
    await flushMicrotasks();
    expect(tabA.getSseLeaderState().isLeader).toBe(true);

    vi.resetModules();
    const tabB = await import("./sseLeader");
    tabB.__resetSseLeaderForTests();
    const stopB = tabB.startSseLeaderElection();
    await flushMicrotasks();

    expect(tabB.getSseLeaderState()).toEqual({ isLeader: false, visible: true });
    expect(locks.isHeld()).toBe(true);

    // When tab A goes away, tab B picks up leadership on its retry tick.
    stopA();
    await flushMicrotasks();
    vi.advanceTimersByTime(2000);
    await flushMicrotasks();
    expect(tabB.getSseLeaderState()).toEqual({ isLeader: true, visible: true });

    stopB();
    await flushMicrotasks();
    expect(locks.isHeld()).toBe(false);
  });

  it("releases leadership while hidden and reacquires when visible", async () => {
    const locks = createMockLockManager();
    setNavigatorLocks(locks);
    const seen: SseLeaderState[] = [];
    const unsubscribe = subscribeSseLeader((next) => seen.push(next));

    const stop = startSseLeaderElection();
    await flushMicrotasks();
    expect(getSseLeaderState()).toEqual({ isLeader: true, visible: true });

    setDocumentVisibility("hidden");
    expect(getSseLeaderState()).toEqual({ isLeader: false, visible: false });
    await flushMicrotasks();
    expect(locks.isHeld()).toBe(false);

    setDocumentVisibility("visible");
    expect(getSseLeaderState().visible).toBe(true);
    await flushMicrotasks();
    expect(getSseLeaderState()).toEqual({ isLeader: true, visible: true });
    expect(seen).toContainEqual({ isLeader: true, visible: true });

    unsubscribe();
    stop();
    await flushMicrotasks();
  });

  it("falls back to a localStorage lease with a heartbeat when Web Locks is unavailable", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    setNavigatorLocks(undefined);

    const stop = startSseLeaderElection();
    expect(getSseLeaderState()).toEqual({ isLeader: true, visible: true });

    const first = readLease();
    expect(first.id).toEqual(expect.any(String));
    expect(first.expiresAt).toBe(Date.now() + LEASE_TTL_MS);

    // TTL/2 throttle: one tick after the write is too early to renew.
    vi.advanceTimersByTime(2000);
    expect(readLease().expiresAt).toBe(first.expiresAt);

    vi.advanceTimersByTime(2000);
    const renewed = readLease();
    expect(renewed.id).toBe(first.id);
    expect(renewed.expiresAt).toBe(Date.now() + LEASE_TTL_MS);
    expect(renewed.expiresAt).toBeGreaterThan(first.expiresAt);
    expect(getSseLeaderState().isLeader).toBe(true);

    stop();
  });

  it("retries a failed lease write on the next evaluation instead of throttling it", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    setNavigatorLocks(undefined);

    const stop = startSseLeaderElection(); // t=0: lease written successfully
    expect(getSseLeaderState().isLeader).toBe(true);

    // Every later write fails (quota/security), as localStorage can in private mode.
    const setItem = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("quota exceeded", "QuotaExceededError");
    });

    try {
      // t=2s: throttled (2 < TTL/2). t=4s: attempted and failed.
      vi.advanceTimersByTime(4000);
      expect(setItem).toHaveBeenCalledTimes(1);

      // t=5.5s: 5.5 >= TTL/2 since the last *successful* write at t=0, so a
      // retry is due. The failed attempt at t=4 must not have reset the
      // throttle clock, or this evaluation is skipped.
      vi.advanceTimersByTime(1500);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(setItem).toHaveBeenCalledTimes(2);
    } finally {
      setItem.mockRestore();
      stop();
    }
  });

  it("halves lease writes without letting the lease expire between them", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    setNavigatorLocks(undefined);

    const stop = startSseLeaderElection();
    const writes: Array<{ at: number; expiresAt: number }> = [];
    const record = () => {
      const lease = readLease();
      const last = writes[writes.length - 1];
      if (!last || lease.expiresAt !== last.expiresAt) {
        writes.push({ at: Date.now(), expiresAt: lease.expiresAt });
      }
    };
    record();
    // 20 s of ticks (the election interval is 2 s).
    for (let elapsed = 0; elapsed < 20000; elapsed += 2000) {
      vi.advanceTimersByTime(2000);
      record();
    }
    // Every 2 s before the TTL/2 throttle; at most one write per 4 s after.
    expect(writes.length).toBeLessThanOrEqual(6);
    // Lower bound so the expiry proof below is not vacuous: renewals happened.
    expect(writes.length).toBeGreaterThanOrEqual(2);
    // The lease written at each step is still valid at the next write: no
    // window where another tab could legitimately take over.
    for (let i = 1; i < writes.length; i++) {
      expect(writes[i - 1].expiresAt).toBeGreaterThan(writes[i].at);
    }
    const maxGap = Math.max(...writes.slice(1).map((write, i) => write.at - writes[i].at));
    expect(maxGap).toBeLessThan(LEASE_TTL_MS);

    stop();
  });

  it("waits for a valid foreign lease to expire, then takes over", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    setNavigatorLocks(undefined);
    const now = Date.now();
    window.localStorage.setItem(
      LEASE_KEY,
      JSON.stringify({ id: "other-tab", expiresAt: now + 5000 })
    );

    const stop = startSseLeaderElection();
    expect(getSseLeaderState()).toEqual({ isLeader: false, visible: true });
    expect(readLease().id).toBe("other-tab");

    vi.advanceTimersByTime(4000);
    expect(getSseLeaderState().isLeader).toBe(false);
    expect(readLease().id).toBe("other-tab");

    vi.advanceTimersByTime(2000);
    expect(getSseLeaderState()).toEqual({ isLeader: true, visible: true });
    expect(readLease().id).not.toBe("other-tab");

    stop();
  });

  it("immediately takes over an expired foreign lease", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    setNavigatorLocks(undefined);
    window.localStorage.setItem(
      LEASE_KEY,
      JSON.stringify({ id: "other-tab", expiresAt: Date.now() - 1 })
    );

    const stop = startSseLeaderElection();
    expect(getSseLeaderState()).toEqual({ isLeader: true, visible: true });
    expect(readLease().id).not.toBe("other-tab");

    stop();
  });

  it("clears the fallback lease while hidden and reacquires when visible", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    setNavigatorLocks(undefined);

    const stop = startSseLeaderElection();
    expect(getSseLeaderState().isLeader).toBe(true);
    expect(window.localStorage.getItem(LEASE_KEY)).not.toBeNull();

    setDocumentVisibility("hidden");
    expect(getSseLeaderState()).toEqual({ isLeader: false, visible: false });
    expect(window.localStorage.getItem(LEASE_KEY)).toBeNull();

    setDocumentVisibility("visible");
    expect(getSseLeaderState()).toEqual({ isLeader: true, visible: true });
    expect(readLease().id).toEqual(expect.any(String));

    stop();
  });

  it("detects foreign lease changes through storage events", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    setNavigatorLocks(undefined);

    const stop = startSseLeaderElection();
    expect(getSseLeaderState().isLeader).toBe(true);

    window.localStorage.setItem(
      LEASE_KEY,
      JSON.stringify({ id: "other-tab", expiresAt: Date.now() + LEASE_TTL_MS })
    );
    window.dispatchEvent(new StorageEvent("storage", { key: LEASE_KEY }));
    expect(getSseLeaderState()).toEqual({ isLeader: false, visible: true });

    window.localStorage.removeItem(LEASE_KEY);
    window.dispatchEvent(new StorageEvent("storage", { key: LEASE_KEY }));
    expect(getSseLeaderState()).toEqual({ isLeader: true, visible: true });

    stop();
  });

  it("clears lease, timers and listeners on stop", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T00:00:00Z"));
    setNavigatorLocks(undefined);

    const stop = startSseLeaderElection();
    expect(getSseLeaderState().isLeader).toBe(true);
    expect(window.localStorage.getItem(LEASE_KEY)).not.toBeNull();

    stop();
    expect(getSseLeaderState()).toEqual({ isLeader: false, visible: true });
    expect(window.localStorage.getItem(LEASE_KEY)).toBeNull();

    vi.advanceTimersByTime(10000);
    expect(window.localStorage.getItem(LEASE_KEY)).toBeNull();
    expect(getSseLeaderState().isLeader).toBe(false);

    setDocumentVisibility("hidden");
    setDocumentVisibility("visible");
    expect(getSseLeaderState()).toEqual({ isLeader: false, visible: true });
  });

  it("is refcounted across multiple starts and idempotent per stop handle", async () => {
    const locks = createMockLockManager();
    setNavigatorLocks(locks);

    const stopFirst = startSseLeaderElection();
    const stopSecond = startSseLeaderElection();
    await flushMicrotasks();
    expect(getSseLeaderState().isLeader).toBe(true);
    expect(locks.request).toHaveBeenCalledTimes(1);

    stopFirst();
    stopFirst();
    await flushMicrotasks();
    expect(getSseLeaderState().isLeader).toBe(true);

    stopSecond();
    await flushMicrotasks();
    expect(getSseLeaderState().isLeader).toBe(false);
    expect(locks.isHeld()).toBe(false);
  });

  it("notifies subscribers on state changes and stops after unsubscribe", async () => {
    const locks = createMockLockManager();
    setNavigatorLocks(locks);
    const listener = vi.fn();
    const unsubscribe = subscribeSseLeader(listener);

    const stop = startSseLeaderElection();
    await flushMicrotasks();
    expect(listener).toHaveBeenCalled();
    expect(listener).toHaveBeenLastCalledWith({ isLeader: true, visible: true });

    const callsBefore = listener.mock.calls.length;
    unsubscribe();
    setDocumentVisibility("hidden");
    expect(listener).toHaveBeenCalledTimes(callsBefore);

    stop();
    await flushMicrotasks();
  });

  it("defaults to leader when DOM APIs are unavailable (SSR)", () => {
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("document", undefined);
    __resetSseLeaderForTests();

    expect(getSseLeaderState()).toEqual({ isLeader: true, visible: true });
    const stop = startSseLeaderElection();
    expect(getSseLeaderState()).toEqual({ isLeader: true, visible: true });
    stop();
    expect(getSseLeaderState()).toEqual({ isLeader: true, visible: true });
  });
});
