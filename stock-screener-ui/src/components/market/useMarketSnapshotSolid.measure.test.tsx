// @vitest-environment happy-dom
/**
 * Measurement / decision record, NOT a regression test for a fix.
 *
 * It records why useMarketSnapshotSolid keeps publishing one signal write per
 * pushed frame: counts subscriber runs (never wall time) for
 *   1. a synchronous burst of chained frames applied one by one,
 *   2. the same burst inside Solid's batch() (the ceiling a same-task batch
 *      could ever buy),
 *   3. the production delivery shape: frames are consumed by readSseStream,
 *      an async generator, so every frame lands in its own microtask window.
 *
 * By design it also passes on the unbatched code: the only production caller
 * is (3), where a microtask batch would flush between every frame. If a future
 * caller ever applies several frames in one task, `batch()` at the call site
 * already yields the (2) numbers with an identical final state.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { batch, createEffect } from "solid-js";
import type { MarketSnapshot } from "../../types/marketScreener";
import { readSseStream } from "../../api/sse";
import { useMarketSnapshotSolid, type UseMarketSnapshotResult } from "./useMarketSnapshotSolid";

const api = vi.hoisted(() => ({
  fetchMarketSnapshot: vi.fn(),
  readCachedMarketSnapshot: vi.fn(),
  writeCachedMarketSnapshot: vi.fn(),
}));

vi.mock("../../api/marketScreener", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/marketScreener")>();
  return {
    ...actual,
    fetchMarketSnapshot: api.fetchMarketSnapshot,
    readCachedMarketSnapshot: api.readCachedMarketSnapshot,
    writeCachedMarketSnapshot: api.writeCachedMarketSnapshot,
  };
});

const clock = vi.hoisted(() => ({
  isMarketOpenNow: vi.fn(() => true),
  isUsMarketOpen: vi.fn(() => true),
}));
vi.mock("../../state/holidays", () => ({ isMarketOpenNow: clock.isMarketOpenNow }));
vi.mock("../../utils/marketClock", () => ({ isUsMarketOpen: clock.isUsMarketOpen }));

const V1 = "2026-11-17T10:00:00Z";
const V2 = "2026-11-17T10:00:05Z";
const V3 = "2026-11-17T10:00:10Z";
const V4 = "2026-11-17T10:00:15Z";
const V5 = "2026-11-17T10:00:20Z";
const V6 = "2026-11-17T10:00:25Z";
const V7 = "2026-11-17T10:00:30Z";
const V8 = "2026-11-17T10:00:35Z";
const V9 = "2026-11-17T10:00:40Z";

function framedSnapshot(): MarketSnapshot {
  return {
    asOf: V1,
    universe: "all_equity",
    total: 2,
    updateMode: "streaming",
    rows: [
      { symbol: "AAA", close: 100 },
      { symbol: "BBB", close: 200 },
    ],
  } as unknown as MarketSnapshot;
}

const delta = (
  version: string,
  base: string,
  sequence: number,
  upserts: Array<Record<string, unknown>>,
) => ({
  version,
  sequence,
  base_version: base,
  as_of: version,
  total: 2,
  upserts,
  deletes: [] as string[],
  aggregates: {},
  facets: {},
});

/** The four chained frames of one burst: V1 -> V5. */
const burst = () => [
  delta(V2, V1, 2, [{ symbol: "AAA", close: 101 }]),
  delta(V3, V2, 3, [{ symbol: "BBB", close: 201 }]),
  delta(V4, V3, 4, [{ symbol: "AAA", close: 102 }]),
  delta(V5, V4, 5, [{ symbol: "BBB", close: 202 }]),
];

const laterBurst = () => [
  delta(V6, V5, 6, [{ symbol: "AAA", close: 103 }]),
  delta(V7, V6, 7, [{ symbol: "BBB", close: 203 }]),
  delta(V8, V7, 8, [{ symbol: "AAA", close: 104 }]),
  delta(V9, V8, 9, [{ symbol: "BBB", close: 204 }]),
];

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

interface Counters {
  snapshot: number;
  rows: number;
  version: number;
}

function mountWithCounters() {
  let result!: UseMarketSnapshotResult;
  const counters: Counters = { snapshot: 0, rows: 0, version: 0 };
  render(() => {
    result = useMarketSnapshotSolid(() => "all_equity");
    createEffect(() => {
      result.snapshot();
      counters.snapshot += 1;
    });
    createEffect(() => {
      result.rows();
      counters.rows += 1;
    });
    createEffect(() => {
      result.snapshotVersion();
      counters.version += 1;
    });
    return <div data-testid="hook-host" />;
  });
  return { result, counters };
}

const reset = (counters: Counters) => {
  counters.snapshot = 0;
  counters.rows = 0;
  counters.version = 0;
};

const rowClose = (result: UseMarketSnapshotResult, symbol: string) =>
  (result.rows() as unknown as Array<{ symbol: string; close: number }>).find(
    (r) => r.symbol === symbol,
  )?.close;

beforeEach(() => {
  vi.clearAllMocks();
  api.readCachedMarketSnapshot.mockReturnValue(null);
  api.fetchMarketSnapshot.mockResolvedValue(framedSnapshot());
  clock.isMarketOpenNow.mockReturnValue(true);
  clock.isUsMarketOpen.mockReturnValue(true);
});

afterEach(cleanup);

describe("useMarketSnapshotSolid frame coalescing measurement", () => {
  test("a synchronous burst of 4 chained frames runs each downstream subscriber 4 times", async () => {
    const { result, counters } = mountWithCounters();
    await flush();
    reset(counters);

    const applied = burst().map((frame) => result.applyExternalFrame(frame));

    // Chaining holds: each frame's base_version is the version the previous
    // apply published synchronously.
    expect(applied).toEqual([true, true, true, true]);
    // One downstream pass per frame: 4 snapshot writes, 4 rows rebuilds,
    // 4 version notifications.
    expect(counters).toEqual({ snapshot: 4, rows: 4, version: 4 });
    // Latest wins: the final frame's values are the visible ones.
    expect(rowClose(result, "AAA")).toBe(102);
    expect(rowClose(result, "BBB")).toBe(202);
    expect(result.snapshotVersion()).toBe(V5);
  });

  test("the same burst inside batch() is the ceiling: one subscriber run, identical final state", async () => {
    const { result, counters } = mountWithCounters();
    await flush();
    reset(counters);

    let applied: boolean[] = [];
    batch(() => {
      applied = burst().map((frame) => result.applyExternalFrame(frame));
    });

    // Within a batch the signal values update immediately (so the next frame
    // still chains), only propagation is deferred.
    expect(applied).toEqual([true, true, true, true]);
    expect(counters).toEqual({ snapshot: 1, rows: 1, version: 1 });
    // Byte-for-byte the same visible outcome as the unbatched burst above.
    expect(rowClose(result, "AAA")).toBe(102);
    expect(rowClose(result, "BBB")).toBe(202);
    expect(result.snapshotVersion()).toBe(V5);
  });

  test("production delivery: readSseStream hands each frame its own microtask window", async () => {
    const { result, counters } = mountWithCounters();
    await flush();
    reset(counters);

    const order: string[] = [];
    // All frames in ONE network chunk: chunking is not what separates them.
    const payload = burst()
      .map((frame) => `event: snapshot_delta\ndata: ${JSON.stringify(frame)}\n\n`)
      .join("");
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(payload));
        controller.close();
      },
    });

    await readSseStream({ ok: true, status: 200, body: stream } as unknown as Response, (frame) => {
      const record = JSON.parse(frame.data) as { version: string };
      result.applyExternalFrame(record as never);
      order.push(`frame:${record.version}`);
      // Stand-in for a microtask-scheduled publish: if a batch deferred the
      // signals, its flush would sit exactly here in the queue.
      queueMicrotask(() => order.push(`publish:${record.version}`));
    });

    // Every publish flushes before the next frame arrives: a microtask batch
    // can never coalesce two production frames.
    expect(order).toEqual([
      `frame:${V2}`,
      `publish:${V2}`,
      `frame:${V3}`,
      `publish:${V3}`,
      `frame:${V4}`,
      `publish:${V4}`,
      `frame:${V5}`,
      `publish:${V5}`,
    ]);
    // And the subscriber count is still one per frame, batch or not.
    expect(counters).toEqual({ snapshot: 4, rows: 4, version: 4 });
    expect(result.snapshotVersion()).toBe(V5);
  });

  test("a stale base_version is rejected between synchronous frames (synchronous chain guard)", async () => {
    const { result } = mountWithCounters();
    await flush();

    expect(result.applyExternalFrame(burst()[0]!)).toBe(true);
    // Based on V1, but V2 has already been applied: rejected, no merge.
    expect(result.applyExternalFrame(delta(V3, V1, 3, [{ symbol: "AAA", close: 999 }]))).toBe(false);
    expect(rowClose(result, "AAA")).toBe(101);
  });

  test("latest wins when a burst follows a later one (batch keeps the final values)", async () => {
    const { result } = mountWithCounters();
    await flush();

    for (const frame of burst()) expect(result.applyExternalFrame(frame)).toBe(true);
    batch(() => {
      for (const frame of laterBurst()) expect(result.applyExternalFrame(frame)).toBe(true);
    });

    expect(result.snapshotVersion()).toBe(V9);
    expect(rowClose(result, "AAA")).toBe(104);
    expect(rowClose(result, "BBB")).toBe(204);
  });
});
