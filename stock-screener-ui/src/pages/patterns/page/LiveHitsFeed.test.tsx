// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render, screen } from "@solidjs/testing-library";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { LIVE_FEED_LIMIT, LiveHitsFeed, agedHitOpacity } from "./LiveHitsFeed";

// Anime binds performance.now at module load, so the clock must be faked
// before the imports above are evaluated (hoisted runs first).
vi.hoisted(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
    ],
  });
});

// Real Anime.js behaviour with a spy around timeline creation: the tests can
// count batches and inspect the timeline without faking the animation engine.
const { timelines } = vi.hoisted(() => ({
  timelines: [] as Array<{ cancel: () => unknown }>,
}));

vi.mock("animejs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("animejs")>();
  return {
    ...actual,
    createTimeline: (params?: Parameters<typeof actual.createTimeline>[0]) => {
      const timeline = actual.createTimeline(params);
      timelines.push(timeline);
      return timeline;
    },
  };
});

let nextId = 1;
function hit(symbol: string, overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: nextId++,
    symbol,
    name: null,
    timeframe: "5m",
    pattern_id: "bull_flag",
    pattern_name: "Bull Flag",
    family: "continuation",
    direction: "bullish",
    status: "confirmed",
    quality: null,
    confidence: 80,
    start_date: "2026-12-20",
    end_date: "2026-12-23",
    start_price: 100,
    end_price: 101,
    bars_ago: 3,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  } as PatternHitDTO;
}

function rowOpacity(index: number): number {
  const row = screen.getAllByTestId("patterns-live-fallback-row")[index]!;
  return Number(row.style.opacity);
}

describe("LiveHitsFeed", () => {
  afterEach(() => {
    cleanup();
    timelines.length = 0;
    vi.clearAllTimers();
  });

  test("a new hit runs one batch timeline and ends visible", async () => {
    const [hits, setHits] = createSignal([hit("AAA")]);
    render(() => <LiveHitsFeed hits={hits()} />);
    expect(timelines).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(rowOpacity(0)).toBe(1);

    setHits([hit("BBB"), hit("AAA")]);
    // One timeline for the whole batch, not one per new row.
    expect(timelines).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2000);

    expect(screen.getAllByTestId("patterns-live-fallback-row")).toHaveLength(2);
    expect(rowOpacity(0)).toBe(1); // new hit is visible at the end
    expect(rowOpacity(1)).toBeCloseTo(agedHitOpacity(1)); // older hit faded
  });

  test("re-rendering without a new hit never adds a timeline", async () => {
    const [hits, setHits] = createSignal([hit("AAA")]);
    render(() => <LiveHitsFeed hits={hits()} />);
    await vi.advanceTimersByTimeAsync(2000);

    setHits([hit("AAA")]);
    setHits([hit("AAA")]);

    expect(timelines).toHaveLength(1);
  });

  test("reduced motion lands the rows instantly", () => {
    render(() => <LiveHitsFeed hits={[hit("AAA"), hit("BBB")]} reducedMotion />);

    expect(rowOpacity(0)).toBe(1);
    expect(screen.getAllByTestId("patterns-live-fallback-row")[0]!.style.transform).toBe("");
  });

  test("the feed is capped", () => {
    const hits = Array.from({ length: LIVE_FEED_LIMIT + 4 }, (_, index) =>
      hit(`S${index}`),
    );
    render(() => <LiveHitsFeed hits={hits} />);

    expect(screen.getAllByTestId("patterns-live-fallback-row")).toHaveLength(LIVE_FEED_LIMIT);
  });

  test("cleanup cancels the running timeline", () => {
    const view = render(() => <LiveHitsFeed hits={[hit("AAA")]} />);
    const cancel = vi.spyOn(timelines[0]!, "cancel");

    view.unmount();

    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
