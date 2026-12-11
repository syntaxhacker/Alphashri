// @vitest-environment happy-dom
import { cleanup, renderHook } from "@solidjs/testing-library";
import { createEffect, createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installMockWs, MockWebSocket, uninstallMockWs } from "./reportTestFixtures";
import { reportWsUrl, setLiveTick, useNiftyReportStream, useNiftySpotTick } from "./niftyStreamSolid";

async function flush() {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  installMockWs();
  setLiveTick(null);
});

afterEach(() => {
  cleanup();
  uninstallMockWs();
  vi.useRealTimers();
});

describe("niftyStreamSolid reactivity", () => {
  test("reportWsUrl keeps the existing wire contract", () => {
    expect(reportWsUrl("https://example.com", { expiry: "nearest", token: "t" })).toBe(
      "wss://example.com/ws/nifty/report?expiry=nearest&token=t",
    );
  });

  test("reportWsUrl appends tf only when it is not the 1m default", () => {
    const base = reportWsUrl("https://example.com", { expiry: "nearest", token: "t" });
    expect(reportWsUrl("https://example.com", { expiry: "nearest", tf: "1m", token: "t" })).toBe(base);
    expect(reportWsUrl("https://example.com", { expiry: "nearest", tf: "5m", token: "t" })).toBe(
      "wss://example.com/ws/nifty/report?expiry=nearest&tf=5m&token=t",
    );
    expect(reportWsUrl("https://example.com", { tf: "15m" })).toBe(
      "wss://example.com/ws/nifty/report?tf=15m",
    );
  });

  test("a wide-tf stream opens its socket on the tf URL, the default does not", async () => {
    renderHook(() => useNiftyReportStream({ enabled: true, tf: "5m" }));
    await flush();
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(MockWebSocket.instances[0].url).toContain("tf=5m");
  });

  test("one aux frame commits tape + sensex in a single downstream run", async () => {
    const { result } = renderHook(() => useNiftyReportStream({ enabled: true }));
    await flush();
    expect(MockWebSocket.instances).toHaveLength(1);
    const ws = MockWebSocket.instances[0];

    let runs = 0;
    let lastTape: unknown;
    let lastSensex: unknown;
    const dispose = createRoot((disposeRoot) => {
      createEffect(() => {
        lastTape = result.tape();
        lastSensex = result.sensex();
        runs += 1;
      });
      return disposeRoot;
    });
    await flush();
    const baseline = runs;

    ws.receive({
      type: "aux",
      tape: { date: "2026-01-01", rows: [] },
      sensex: { spot: 81_000 },
    });
    await flush();

    // Two independent signals are written per aux frame. Without batching the
    // observer runs twice (once per signal); one batch means one commit.
    expect(runs - baseline).toBe(1);
    expect(lastTape).not.toBeNull();
    expect(lastSensex).not.toBeNull();
    dispose();
  });

  test("a live tick fans out to all subscribers in one commit", async () => {
    const a = renderHook(() => useNiftySpotTick()).result;
    const b = renderHook(() => useNiftySpotTick()).result;
    await flush();

    let runs = 0;
    const seen: Array<{ a: number | null; b: number | null }> = [];
    const dispose = createRoot((disposeRoot) => {
      createEffect(() => {
        const av = a()?.spot ?? null;
        const bv = b()?.spot ?? null;
        runs += 1;
        seen.push({ a: av, b: bv });
      });
      return disposeRoot;
    });
    await flush();
    const baseline = runs;

    setLiveTick({ spot: 25_000, ts: "2026-01-01T09:15:00+05:30", change_pct: 0.5 });
    await flush();

    expect(runs - baseline).toBe(1);
    expect(seen[seen.length - 1]).toEqual({ a: 25_000, b: 25_000 });
    dispose();
  });

  test("an aux payload identical to the last one is skipped entirely", async () => {
    const { result } = renderHook(() => useNiftyReportStream({ enabled: true }));
    await flush();
    const ws = MockWebSocket.instances[0];
    const tape = { date: "2026-01-01", rows: [] };

    ws.receive({ type: "aux", tape });
    await flush();
    const first = result.tape();
    expect(first).not.toBeNull();

    ws.receive({ type: "aux", tape });
    await flush();
    expect(result.tape()).toBe(first);
  });

  test("a disabled stream opens no socket and exposes null data", async () => {
    const { result } = renderHook(() => useNiftyReportStream({ enabled: false }));
    await flush();
    expect(MockWebSocket.instances).toHaveLength(0);
    expect(result.report()).toBeNull();
    expect(result.tape()).toBeNull();
    expect(result.sensex()).toBeNull();
    expect(result.connected()).toBe(false);
    expect(result.error()).toBeNull();
  });

  test("an error frame surfaces once and the following 1008 close neither overwrites it nor reconnects", async () => {
    const { result } = renderHook(() => useNiftyReportStream({ enabled: true, tf: "3m" }));
    await flush();
    const ws = MockWebSocket.instances[0];

    const message = "unsupported timeframe '3m': want 1m, 5m or 15m";
    ws.receive({ type: "error", message });
    await flush();
    expect(result.error()).toBe(message);

    // The backend rejects the bad tf with error frame + close 1008. A retry
    // would be rejected identically, so the client must stop instead of
    // feeding the reconnect loop — and must not replace the frame's message.
    ws.onclose?.({ code: 1008 } as never);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(result.error()).toBe(message);
    expect(result.connected()).toBe(false);
  });

  test("a bare 1008 close is terminal and surfaces the policy error", async () => {
    const { result } = renderHook(() => useNiftyReportStream({ enabled: true }));
    await flush();
    const ws = MockWebSocket.instances[0];

    ws.onclose?.({ code: 1008 } as never);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(result.error()).toContain("1008");
    expect(result.connected()).toBe(false);
  });

  test("a normal close still reconnects and surfaces no error", async () => {
    const { result } = renderHook(() => useNiftyReportStream({ enabled: true }));
    await flush();
    const ws = MockWebSocket.instances[0];

    ws.onclose?.({ code: 1011 } as never);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(result.error()).toBeNull();
  });

  test("a transient error frame is cleared by the next report frame", async () => {
    const { result } = renderHook(() => useNiftyReportStream({ enabled: true }));
    await flush();
    const ws = MockWebSocket.instances[0];

    ws.receive({ type: "error", message: "boom" });
    await flush();
    expect(result.error()).toBe("boom");

    ws.receive({ type: "report", data: { mode: "live" } });
    await flush();
    expect(result.error()).toBeNull();
    expect(result.report()).not.toBeNull();
  });

  test("reconnect-open clears a stale error; onerror before a 1008 close cannot resurrect the retry", async () => {
    const { result } = renderHook(() => useNiftyReportStream({ enabled: true }));
    await flush();
    const ws = MockWebSocket.instances[0];

    // Transient failure on the first socket, then a normal drop + reconnect:
    // the fresh socket's open must clear the stale message, not just the flag.
    ws.receive({ type: "error", message: "boom" });
    await flush();
    expect(result.error()).toBe("boom");
    ws.onclose?.({ code: 1011 } as never);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(MockWebSocket.instances).toHaveLength(2);
    // open() is dropped by the mock if onopen is not wired yet, and a missed
    // open cannot be recovered afterwards — wait for the handler first.
    for (let i = 0; i < 20 && typeof MockWebSocket.instances[1].onopen !== "function"; i += 1) {
      await flush();
    }
    expect(typeof MockWebSocket.instances[1].onopen).toBe("function");
    MockWebSocket.instances[1].open();
    await flush();
    expect(result.error()).toBeNull();
    expect(result.connected()).toBe(true);

    // Error-then-close on the new socket: onerror schedules a reconnect
    // attempt, and the following 1008 must cancel that timer — the frame's
    // message stands (surfaced once) and no further socket is opened.
    const ws2 = MockWebSocket.instances[1];
    const message = "unsupported timeframe '3m': want 1m, 5m or 15m";
    ws2.receive({ type: "error", message });
    await flush();
    ws2.onerror?.({} as never);
    ws2.onclose?.({ code: 1008 } as never);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(MockWebSocket.instances).toHaveLength(2);
    expect(result.error()).toBe(message);
    expect(result.connected()).toBe(false);
  });
});
