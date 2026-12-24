// @vitest-environment happy-dom
/**
 * `useLiveMatrixHits`: polls the injected live pseudo-universe transport,
 * keeps one entry per symbol × TF, preserves the anchor of a re-delivered
 * detection, survives failed polls and drops entries at the 5-minute boundary.
 */
import "@testing-library/jest-dom/vitest";
import { createEffect, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import type { PatternHitDTO } from "@/types/chartPatterns";
import {
  LIVE_HIT_TTL_MS,
  liveCellKey,
  useLiveMatrixHits,
  type LiveHitCell,
  type LiveMatrixHitsOptions,
} from "./patternMatrix";

const NOW = Date.UTC(2026, 5, 15, 7, 30, 0);

function makeHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "AAA",
    name: "AAA Corp",
    timeframe: "5m",
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80,
    start_date: "2026-01-01",
    end_date: "2026-02-01",
    start_price: 100,
    end_price: 110,
    bars_ago: 0,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

describe("useLiveMatrixHits", () => {
  let now = NOW;

  beforeEach(() => {
    vi.useFakeTimers();
    now = NOW;
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  function mount(
    load: () => Promise<PatternHitDTO[]>,
    extra: Partial<LiveMatrixHitsOptions> = {},
  ): () => Map<string, LiveHitCell> {
    let cells = new Map<string, LiveHitCell>();
    const Probe = () => {
      const live = useLiveMatrixHits({
        enabled: () => true,
        load,
        now: () => now,
        pollMs: 1_000,
        ...extra,
      });
      createEffect(() => {
        cells = live.cells();
      });
      return null;
    };
    render(() => <Probe />);
    return () => cells;
  }

  test("appears once per symbol × TF, newest detection winning the cell", async () => {
    const load = vi.fn(async () => [
      makeHit({ id: 1, symbol: "AAA", timeframe: "5m" }),
      makeHit({ id: 2, symbol: "AAA", timeframe: "5m", pattern_name: "Bull Flag" }),
      makeHit({ id: 3, symbol: "BBB", timeframe: "1D" }),
    ]);
    const cells = mount(load);
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledTimes(1);
    expect([...cells().keys()].sort()).toEqual(
      [liveCellKey("AAA", "5m"), liveCellKey("BBB", "1D")].sort(),
    );
    expect(cells().get(liveCellKey("AAA", "5m"))?.hit.id).toBe(2);
  });

  test("a re-delivered detection keeps its anchor, then ages out at 5 minutes", async () => {
    const hit = makeHit({ id: 7 });
    const load = vi.fn(async () => [hit]);
    const cells = mount(load);
    await vi.advanceTimersByTimeAsync(0);
    const first = cells().get(liveCellKey("AAA", "5m"));
    expect(first).toBeDefined();

    // Two more polls re-deliver the same detection: the anchor must not move.
    now += 60_000;
    await vi.advanceTimersByTimeAsync(1_000);
    now += 60_000;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(cells().get(liveCellKey("AAA", "5m"))?.at).toBe(first!.at);

    // Past the window the badge is gone even though the feed keeps returning it.
    now = first!.at + LIVE_HIT_TTL_MS;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(cells().size).toBe(0);
  });

  test("a failed poll keeps the last overlay until it expires", async () => {
    const load = vi
      .fn<() => Promise<PatternHitDTO[]>>()
      .mockResolvedValueOnce([makeHit({ id: 1 })])
      .mockRejectedValue(new Error("live feed down"));
    const cells = mount(load);
    await vi.advanceTimersByTimeAsync(0);
    expect(cells().size).toBe(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(cells().size).toBe(1);

    now += LIVE_HIT_TTL_MS;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(cells().size).toBe(0);
  });

  test("a new detection replaces the cell and disabled scope clears the overlay", async () => {
    const [enabled, setEnabled] = createSignal(true);
    const load = vi
      .fn<() => Promise<PatternHitDTO[]>>()
      .mockResolvedValueOnce([makeHit({ id: 1, pattern_name: "Double Bottom" })])
      .mockResolvedValue([makeHit({ id: 2, pattern_name: "Bull Flag" })]);
    const cells = mount(load, { enabled });
    await vi.advanceTimersByTimeAsync(0);
    expect(cells().get(liveCellKey("AAA", "5m"))?.hit.pattern_name).toBe("Double Bottom");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(cells().get(liveCellKey("AAA", "5m"))?.hit.pattern_name).toBe("Bull Flag");

    setEnabled(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(cells().size).toBe(0);
  });
});
