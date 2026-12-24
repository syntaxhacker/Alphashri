// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ fetchWithAuth: vi.fn() }));
vi.mock("../state/auth", () => ({ fetchWithAuth: auth.fetchWithAuth }));

import {
  JOB_STREAM_IDLE_TIMEOUT_MS,
  RESULTS_FETCH_TIMEOUT_MS,
  WATCH_STREAM_IDLE_TIMEOUT_MS,
  clearPatternsApiCache,
  fetchActiveJobs,
  fetchJob,
  fetchPatternCatalog,
  fetchPatternMatrix,
  fetchSymbolChart,
  fetchTimeframes,
  fetchUniverses,
  fetchWatch,
  fetchWatchSetups,
  streamJobStatus,
  streamWatch,
} from "./chartPatterns";

const QUERY = { setup: "breakout", universe: "nifty500", timeframe: "1D" };

function openStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const encoder = new TextEncoder();
  return {
    body,
    push: (text: string) => controller.enqueue(encoder.encode(text)),
    close: () => controller.close(),
  };
}

function respond(body: ReadableStream<Uint8Array>) {
  auth.fetchWithAuth.mockResolvedValue({ ok: true, status: 200, body } as never);
}

describe("streamWatch idle watchdog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports a terminal error when the stream stays silent past the idle window", async () => {
    respond(openStream().body);
    const onError = vi.fn();
    const onDone = vi.fn();
    const pending = streamWatch(QUERY, { onError, onDone });

    await vi.advanceTimersByTimeAsync(WATCH_STREAM_IDLE_TIMEOUT_MS - 1);
    expect(onError).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(onDone).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0]?.[0]?.message)).toMatch(/idle/i);
  });

  it("resets the idle window on a heartbeat frame", async () => {
    const stream = openStream();
    respond(stream.body);
    const onError = vi.fn();
    const pending = streamWatch(QUERY, { onError });

    stream.push('event: meta\ndata: {"setup":"breakout","min_rel_volume":0.7}\n\n');
    await vi.advanceTimersByTimeAsync(WATCH_STREAM_IDLE_TIMEOUT_MS - 500);
    stream.push("event: heartbeat\ndata: {}\n\n");
    await vi.advanceTimersByTimeAsync(WATCH_STREAM_IDLE_TIMEOUT_MS - 500);
    expect(onError).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(600);
    await pending;
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("disarms the watchdog once the stream completes", async () => {
    const stream = openStream();
    respond(stream.body);
    const onError = vi.fn();
    const onDone = vi.fn();
    const pending = streamWatch(QUERY, { onError, onDone });

    stream.push("event: done\ndata: {}\n\n");
    stream.close();
    await vi.advanceTimersByTimeAsync(0);
    await pending;
    expect(onDone).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(WATCH_STREAM_IDLE_TIMEOUT_MS * 2);
    expect(onError).not.toHaveBeenCalled();
  });

  it("a caller abort clears the watchdog, removes its listener and stays quiet", async () => {
    const stream = openStream();
    respond(stream.body);
    const controller = new AbortController();
    const removeListener = vi.spyOn(controller.signal, "removeEventListener");
    const onError = vi.fn();
    const pending = streamWatch(QUERY, { signal: controller.signal, onError });

    await vi.advanceTimersByTimeAsync(WATCH_STREAM_IDLE_TIMEOUT_MS / 2);
    expect(vi.getTimerCount()).toBe(1);

    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    // Terminates cleanly: the abort is silent, never an idle error.
    await pending;
    expect(vi.getTimerCount()).toBe(0);
    expect(onError).not.toHaveBeenCalled();

    // Even past the original idle window nothing fires.
    await vi.advanceTimersByTimeAsync(WATCH_STREAM_IDLE_TIMEOUT_MS * 2);
    expect(onError).not.toHaveBeenCalled();
    expect(removeListener).toHaveBeenCalledWith("abort", expect.any(Function));
  });
});

describe("streamJobStatus idle watchdog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports a terminal idle error when the job stream stalls", async () => {
    respond(openStream().body);
    const onError = vi.fn();
    const onStatus = vi.fn();
    const pending = streamJobStatus("cpj_1", { onError, onStatus });

    await vi.advanceTimersByTimeAsync(JOB_STREAM_IDLE_TIMEOUT_MS - 1);
    expect(onError).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(onStatus).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0]?.[0]?.message)).toMatch(/idle/i);
  });

  it("resets the idle window on any frame", async () => {
    const stream = openStream();
    respond(stream.body);
    const onError = vi.fn();
    const pending = streamJobStatus("cpj_1", { onError });

    stream.push('event: connected\ndata: {"job_id":"cpj_1","status":"running"}\n\n');
    await vi.advanceTimersByTimeAsync(JOB_STREAM_IDLE_TIMEOUT_MS - 500);
    stream.push('event: status\ndata: {"job_id":"cpj_1","status":"running","done":1,"total":2}\n\n');
    await vi.advanceTimersByTimeAsync(JOB_STREAM_IDLE_TIMEOUT_MS - 500);
    expect(onError).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(600);
    await pending;
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("disarms the watchdog on normal completion", async () => {
    const stream = openStream();
    respond(stream.body);
    const onError = vi.fn();
    const onStatus = vi.fn();
    const pending = streamJobStatus("cpj_1", { onError, onStatus });

    stream.push('event: status\ndata: {"job_id":"cpj_1","status":"completed","done":2,"total":2}\n\n');
    stream.close();
    await vi.advanceTimersByTimeAsync(0);
    await pending;
    expect(onStatus).toHaveBeenCalledTimes(1);
    expect(onStatus.mock.calls[0]?.[0]).toMatchObject({ status: "completed" });

    await vi.advanceTimersByTimeAsync(JOB_STREAM_IDLE_TIMEOUT_MS * 2);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe("fetchPatternMatrix idle bound", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("rejects instead of hanging when the transport never settles", async () => {
    // A transport that ignores the abort signal: only the race can settle it.
    auth.fetchWithAuth.mockReturnValue(new Promise(() => {}) as never);
    const pending = fetchPatternMatrix("nifty500", { timeframes: ["1D"] });
    const settled = vi.fn();
    pending.then(settled, settled);

    await vi.advanceTimersByTimeAsync(RESULTS_FETCH_TIMEOUT_MS - 1);
    expect(settled).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).rejects.toThrow("Pattern matrix timed out");
  });
});

describe("patterns surface idle bounds", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    clearPatternsApiCache();
  });
  afterEach(() => {
    clearPatternsApiCache();
    vi.useRealTimers();
  });

  const hanging = () => {
    // A transport that ignores abort: only the timeout race can settle it.
    auth.fetchWithAuth.mockReturnValue(new Promise(() => {}) as never);
  };

  const timeoutCases: Array<[string, () => Promise<unknown>, string]> = [
    ["timeframes", () => fetchTimeframes(), "Timeframes timed out"],
    ["universes", () => fetchUniverses(), "Universes timed out"],
    ["pattern catalog", () => fetchPatternCatalog(), "Pattern catalog timed out"],
    ["watch setups", () => fetchWatchSetups(), "Watch setups timed out"],
    ["active jobs", () => fetchActiveJobs(), "Active scan jobs timed out"],
    ["scan job", () => fetchJob("cpj_1"), "Scan job timed out"],
  ];
  it.each(timeoutCases)(
    "%s rejects with a timeout instead of pinning loading",
    async (_label, call, message) => {
      hanging();
      const settled = call().then(
        () => null,
        (err: unknown) => err,
      );
      await vi.advanceTimersByTimeAsync(RESULTS_FETCH_TIMEOUT_MS);
      expect(await settled).toMatchObject({ kind: "timeout", message });
    },
  );

  it("fetchWatch times out a hanging fallback", async () => {
    hanging();
    const settled = fetchWatch({
      setup: "breakout",
      universe: "nifty500",
      timeframe: "1D",
    }).then(
      () => null,
      (err: unknown) => err,
    );
    await vi.advanceTimersByTimeAsync(RESULTS_FETCH_TIMEOUT_MS);
    expect(await settled).toMatchObject({ kind: "timeout", message: "Breakout watch timed out" });
  });

  it("fetchSymbolChart times out a hanging dock chart fetch", async () => {
    hanging();
    const settled = fetchSymbolChart("RELIANCE", "1D").then(
      () => null,
      (err: unknown) => err,
    );
    await vi.advanceTimersByTimeAsync(RESULTS_FETCH_TIMEOUT_MS);
    expect(await settled).toMatchObject({
      kind: "timeout",
      message: "Loading RELIANCE chart timed out",
    });
  });
});
