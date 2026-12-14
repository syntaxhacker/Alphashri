// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { __resetVisEchartsPreloadForTests, VisEchartsPreload } from "./VisEchartsPreload";

const { loadEchartsSpy } = vi.hoisted(() => ({
  loadEchartsSpy: vi.fn(async () => ({ init: vi.fn() })),
}));
vi.mock("@/utils/loadEcharts", () => ({ loadEcharts: loadEchartsSpy }));

type IdleEntry = { cb: () => void; opts: { timeout: number } | undefined; id: number };

let idleEntries: IdleEntry[] = [];
let cancelIdleSpy: ReturnType<typeof vi.fn>;

const win = window as unknown as Record<string, any>;
let origIdle: unknown;
let origCancel: unknown;
let origSetTimeout: unknown;
let origClearTimeout: unknown;

beforeEach(() => {
  __resetVisEchartsPreloadForTests();
  loadEchartsSpy.mockClear();
  // Drop any implementation a previous case installed for diagnostics.
  loadEchartsSpy.mockImplementation(async () => ({ init: vi.fn() }));
  idleEntries = [];
  cancelIdleSpy = vi.fn();
  origIdle = win.requestIdleCallback;
  origCancel = win.cancelIdleCallback;
  origSetTimeout = win.setTimeout;
  origClearTimeout = win.clearTimeout;
  let nextId = 0;
  win.requestIdleCallback = (cb: () => void, opts?: { timeout: number }) => {
    const id = ++nextId;
    idleEntries.push({ cb, opts, id });
    return id;
  };
  win.cancelIdleCallback = cancelIdleSpy;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  if (origIdle === undefined) delete win.requestIdleCallback;
  else win.requestIdleCallback = origIdle;
  if (origCancel === undefined) delete win.cancelIdleCallback;
  else win.cancelIdleCallback = origCancel;
  win.setTimeout = origSetTimeout;
  win.clearTimeout = origClearTimeout;
});

const renderHost = () => render(() => <VisEchartsPreload />);

describe("VisEchartsPreload", () => {
  test("schedules an idle preload on mount and loads ECharts once when it fires", () => {
    renderHost();
    expect(idleEntries).toHaveLength(1);
    expect(idleEntries[0]!.opts).toEqual({ timeout: 1500 });
    expect(loadEchartsSpy).not.toHaveBeenCalled();

    idleEntries[0]!.cb();
    expect(loadEchartsSpy).toHaveBeenCalledTimes(1);
  });

  test("loads ECharts once across a double mount after the idle tick fired", () => {
    const first = renderHost();
    idleEntries[0]!.cb();
    expect(loadEchartsSpy).toHaveBeenCalledTimes(1);
    first.unmount();

    renderHost();
    // The session-once flag blocks a second schedule, so there is no second
    // idle callback and loadEcharts stays at one call.
    expect(idleEntries).toHaveLength(1);
    expect(loadEchartsSpy).toHaveBeenCalledTimes(1);
  });

  test("unmounting before the idle tick cancels it and a remount reschedules", () => {
    const first = renderHost();
    const firstId = idleEntries[0]!.id;
    first.unmount();

    expect(cancelIdleSpy).toHaveBeenCalledWith(firstId);
    expect(loadEchartsSpy).not.toHaveBeenCalled();

    renderHost();
    expect(idleEntries).toHaveLength(2);
    idleEntries[1]!.cb();
    expect(loadEchartsSpy).toHaveBeenCalledTimes(1);
  });

  // Capture-only timer stub: fake-timer boundaries proved unreliable after
  // earlier cases in this file, so assert the scheduled delay and fire by hand.
  const stubTimerFallback = () => {
    win.requestIdleCallback = undefined;
    const timers: Array<{ cb: () => void; delay: number | undefined; id: number }> = [];
    const clearTimeoutSpy = vi.fn();
    let nextId = 0;
    win.setTimeout = (cb: () => void, delay?: number) => {
      const id = ++nextId;
      timers.push({ cb, delay, id });
      return id;
    };
    win.clearTimeout = clearTimeoutSpy;
    return { timers, clearTimeoutSpy };
  };

  test("without requestIdleCallback it falls back to an 800ms timer", () => {
    const { timers } = stubTimerFallback();
    renderHost();

    expect(idleEntries).toHaveLength(0);
    expect(timers).toHaveLength(1);
    expect(timers[0]!.delay).toBe(800);
    expect(loadEchartsSpy).not.toHaveBeenCalled();

    timers[0]!.cb();
    expect(loadEchartsSpy).toHaveBeenCalledTimes(1);
  });

  test("unmounting before the fallback timer fires clears it", () => {
    const { timers, clearTimeoutSpy } = stubTimerFallback();
    const { unmount } = renderHost();
    unmount();

    expect(clearTimeoutSpy).toHaveBeenCalledWith(timers[0]!.id);
    expect(loadEchartsSpy).not.toHaveBeenCalled();
  });
});
