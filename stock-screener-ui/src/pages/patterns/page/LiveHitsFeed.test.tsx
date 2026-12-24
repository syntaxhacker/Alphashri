// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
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
  timelines: [] as Array<{ id: string | number; cancel: () => unknown }>,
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

function timelinesWithId(id: string) {
  return timelines.filter((timeline) => timeline.id === id);
}

describe("LiveHitsFeed", () => {
  afterEach(() => {
    cleanup();
    timelines.length = 0;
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

  test("clicking a hit expands its detail and clicking again collapses it", async () => {
    render(() => <LiveHitsFeed hits={[hit("AAA")]} />);
    await vi.advanceTimersByTimeAsync(2000);
    const toggle = screen.getByTestId("live-hit-toggle-AAA");
    const detail = screen.getByTestId("live-hit-detail");

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(detail).toHaveAttribute("aria-hidden", "true");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(detail).toHaveAttribute("aria-hidden", "false");
    await vi.advanceTimersByTimeAsync(1000);
    expect(detail.style.height).toBe("auto");
    expect(detail.style.opacity).toBe("1");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await vi.advanceTimersByTimeAsync(1000);
    expect(detail.style.height).toBe("0px");
    expect(detail.style.opacity).toBe("0");
  });

  test("Enter and Space toggle the detail for keyboard users", async () => {
    render(() => <LiveHitsFeed hits={[hit("AAA")]} />);
    await vi.advanceTimersByTimeAsync(2000);
    const toggle = screen.getByTestId("live-hit-toggle-AAA");

    fireEvent.keyDown(toggle, { key: "Enter" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(toggle, { key: " " });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  test("only one row stays expanded at a time", async () => {
    render(() => <LiveHitsFeed hits={[hit("AAA"), hit("BBB")]} />);
    await vi.advanceTimersByTimeAsync(2000);
    const first = screen.getByTestId("live-hit-toggle-AAA");
    const second = screen.getByTestId("live-hit-toggle-BBB");

    fireEvent.click(first);
    expect(first).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(second);
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(second).toHaveAttribute("aria-expanded", "true");
    expect(
      screen
        .getAllByRole("button")
        .filter((element) => element.getAttribute("aria-expanded") === "true"),
    ).toHaveLength(1);
  });

  test("expanding a row never re-runs the entrance timeline", async () => {
    render(() => <LiveHitsFeed hits={[hit("AAA")]} />);
    await vi.advanceTimersByTimeAsync(2000);
    const entranceTimeline = timelines[0];
    expect(timelines).toHaveLength(1);

    fireEvent.click(screen.getByTestId("live-hit-toggle-AAA"));
    await vi.advanceTimersByTimeAsync(1000);
    fireEvent.click(screen.getByTestId("live-hit-toggle-AAA"));
    await vi.advanceTimersByTimeAsync(1000);

    // 1 entrance + 2 disclosure timelines; no extra entrance batch.
    expect(timelines).toHaveLength(3);
    expect(timelines[0]).toBe(entranceTimeline);
  });

  test("a poll with equal hit fields keeps the expanded row open", async () => {
    const original = hit("AAA");
    const [hits, setHits] = createSignal([original]);
    render(() => <LiveHitsFeed hits={hits()} />);
    await vi.advanceTimersByTimeAsync(2000);
    fireEvent.click(screen.getByTestId("live-hit-toggle-AAA"));
    await vi.advanceTimersByTimeAsync(1000);

    setHits([{ ...original }]);
    await Promise.resolve();

    expect(screen.getByTestId("live-hit-toggle-AAA")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("live-hit-detail").style.height).toBe("auto");
  });

  test("reduced motion expands and collapses instantly", () => {
    render(() => <LiveHitsFeed hits={[hit("AAA")]} reducedMotion />);
    const toggle = screen.getByTestId("live-hit-toggle-AAA");
    const detail = screen.getByTestId("live-hit-detail");

    fireEvent.click(toggle);
    expect(detail.style.height).toBe("auto");
    expect(detail.style.opacity).toBe("1");

    fireEvent.click(toggle);
    expect(detail.style.height).toBe("0px");
    expect(detail.style.opacity).toBe("0");
  });

  test("cleanup cancels an in-flight disclosure timeline", async () => {
    const view = render(() => <LiveHitsFeed hits={[hit("AAA")]} />);
    await vi.advanceTimersByTimeAsync(2000);
    fireEvent.click(screen.getByTestId("live-hit-toggle-AAA"));
    const entranceCancel = vi.spyOn(timelines[0]!, "cancel");
    const disclosureCancel = vi.spyOn(timelines[1]!, "cancel");

    view.unmount();

    expect(entranceCancel).toHaveBeenCalledTimes(1);
    expect(disclosureCancel).toHaveBeenCalledTimes(1);
  });

  test("a capped-out row collapses out before it is removed", async () => {
    const [hits, setHits] = createSignal([hit("AAA"), hit("BBB")]);
    render(() => <LiveHitsFeed hits={hits()} limit={2} />);
    await vi.advanceTimersByTimeAsync(2000);

    setHits([hit("CCC"), hit("AAA"), hit("BBB")]);

    // BBB is over the cap but stays mounted while its exit timeline runs.
    const exiting = document.querySelector<HTMLElement>('[data-exiting="true"]');
    expect(exiting).not.toBeNull();
    expect(exiting).toHaveTextContent("BBB");
    expect(timelinesWithId("feed-exit")).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2000);

    expect(document.querySelector('[data-exiting="true"]')).toBeNull();
    expect(screen.getAllByTestId("patterns-live-fallback-row")).toHaveLength(2);
  });

  test("a changed confidence flashes the value without a new entrance", async () => {
    const original = hit("AAA", { confidence: 80 });
    const [hits, setHits] = createSignal([original]);
    render(() => <LiveHitsFeed hits={hits()} />);
    await vi.advanceTimersByTimeAsync(2000);
    const entrances = timelinesWithId("feed-entrance").length;

    setHits([{ ...original, confidence: 92 }]);
    await Promise.resolve();

    expect(timelinesWithId("feed-entrance")).toHaveLength(entrances);
    expect(timelinesWithId("feed-flash")).toHaveLength(1);
    expect(screen.getByTestId("live-hit-confidence-AAA")).toHaveTextContent("92.0%");

    // An equal poll changes nothing: no second flash.
    setHits([{ ...original, confidence: 92 }]);
    await Promise.resolve();
    expect(timelinesWithId("feed-flash")).toHaveLength(1);
  });

  test("reduced motion removes and settles without timelines", async () => {
    const original = hit("AAA", { confidence: 80 });
    const [hits, setHits] = createSignal([original, hit("BBB")]);
    render(() => <LiveHitsFeed hits={hits()} limit={2} reducedMotion />);

    setHits([hit("CCC"), { ...original, confidence: 95 }]);
    await Promise.resolve();

    expect(timelinesWithId("feed-exit")).toHaveLength(0);
    expect(timelinesWithId("feed-flash")).toHaveLength(0);
    expect(screen.getAllByTestId("patterns-live-fallback-row")).toHaveLength(2);
    expect(screen.getByTestId("live-hit-confidence-AAA")).toHaveTextContent("95.0%");
  });

  test("live hit anatomy: status, % confidence, price fallback, change and age in fixed tabular slots", () => {
    render(() => (
      <LiveHitsFeed
        reducedMotion
        hits={[
          hit("AAA", {
            status: "forming",
            confidence: 78.4,
            last_close: null,
            end_price: 112.5,
            day_change_pct: -1.25,
            bars_ago: 2,
          }),
        ]}
      />
    ));
    const row = screen.getAllByTestId("patterns-live-fallback-row")[0]!;
    expect(within(row).getByTestId("live-hit-status-AAA")).toHaveTextContent("FORMING");
    expect(within(row).getByTestId("live-hit-confidence-AAA")).toHaveTextContent("78.4%");
    expect(within(row).getByTestId("live-hit-price-AAA")).toHaveTextContent("₹112.50");
    expect(within(row).getByTestId("live-hit-change-AAA")).toHaveTextContent("-1.25%");
    expect(within(row).getByTestId("live-hit-change-AAA").className).toContain("text-fin-negative");
    expect(within(row).getByTestId("live-hit-age-AAA")).toHaveTextContent("forming · 2 bars");

    for (const [id, width] of [
      ["live-hit-confidence-AAA", "w-11"],
      ["live-hit-price-AAA", "w-20"],
      ["live-hit-change-AAA", "w-14"],
      ["live-hit-age-AAA", "w-28"],
    ] as const) {
      const slot = within(row).getByTestId(id);
      expect(slot.className).toContain("tabular-nums");
      expect(slot.className).toContain(width);
      expect(slot.className).toContain("text-right");
    }
  });

  test("cleanup cancels in-flight exit and flash timelines", async () => {
    const original = hit("AAA");
    const [hits, setHits] = createSignal([original, hit("BBB")]);
    const view = render(() => <LiveHitsFeed hits={hits()} limit={2} />);
    await vi.advanceTimersByTimeAsync(2000);

    setHits([hit("CCC"), { ...original, confidence: 99 }]);
    const exit = timelinesWithId("feed-exit")[0]!;
    const flash = timelinesWithId("feed-flash")[0]!;
    const exitCancel = vi.spyOn(exit, "cancel");
    const flashCancel = vi.spyOn(flash, "cancel");

    view.unmount();

    expect(exitCancel).toHaveBeenCalledTimes(1);
    expect(flashCancel).toHaveBeenCalledTimes(1);
  });
});
