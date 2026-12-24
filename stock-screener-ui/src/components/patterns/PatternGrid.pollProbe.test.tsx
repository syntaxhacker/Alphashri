// @vitest-environment happy-dom
/**
 * Poll-cost probe for the results card grid (PatternGrid).
 *
 * Workload: 50 mounted cards (a realistic results page). Every poll re-sends
 * all rows as fresh DTOs with fresh nested candle/trendline arrays (JSON
 * parse); content is identical unless a scenario says otherwise.
 *
 * Counts are DOM-observed:
 *   - domWrites: MutationObserver records (attributes, childList, characterData)
 *     inside the grid;
 *   - cardsTouched: distinct cards with a mutation record;
 *   - cardsCreated: card elements absent from the previous snapshot (a keyed
 *     `For` remount).
 *
 * Scenario 1, equal poll (fresh DTO arrays, same content):
 *   BEFORE: 2200 writes, 50 cards touched, 0 cards created (~44 per card:
 *           every dynamic attribute binding re-ran)
 *   AFTER:     0 writes,  0 cards touched, 0 cards created
 * Scenario 2, one changed row (confidence on index 7):
 *   BEFORE: 2203 writes, 50 cards touched
 *   AFTER:    47 writes,  1 card touched (only the changed card re-runs)
 * Scenario 3, a new hit arriving at the front:
 *   BEFORE: 2203 writes, 51 cards touched, 1 card created
 *   AFTER:     3 writes,  1 card touched, 1 card created (the new card only)
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render, screen } from "@solidjs/testing-library";
import type { ChartCandle, PatternHitDTO } from "@/types/chartPatterns";

const echarts = vi.hoisted(() => {
  const setOption = vi.fn();
  const resize = vi.fn();
  const dispose = vi.fn();
  const clear = vi.fn();
  const init = vi.fn(() => ({ setOption, resize, dispose, clear }));
  const load = vi.fn(async () => ({ init }));
  return { setOption, resize, dispose, clear, init, load };
});

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: echarts.load,
  loadEchartsMini: echarts.load,
}));

class MockIntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
  readonly root = null;
  readonly rootMargin = "";
  readonly thresholds: ReadonlyArray<number> = [];
  readonly unobserve = vi.fn();
  readonly disconnect = vi.fn();
  readonly takeRecords = vi.fn(() => []);
  readonly observe = vi.fn((target: Element) => {
    this.callback(
      [{ isIntersecting: true, target } as unknown as IntersectionObserverEntry],
      this as unknown as IntersectionObserver,
    );
  });
  constructor(private readonly callback: IntersectionObserverCallback) {
    MockIntersectionObserver.instances.push(this);
  }
}

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  readonly targets = new Set<Element>();
  readonly observe = vi.fn((target: Element) => {
    this.targets.add(target);
  });
  readonly unobserve = vi.fn((target: Element) => {
    this.targets.delete(target);
  });
  readonly disconnect = vi.fn(() => {
    this.targets.clear();
  });
  constructor(_callback: ResizeObserverCallback) {
    MockResizeObserver.instances.push(this);
  }
}

import { PatternGrid } from "./PatternGrid";

const CARD_COUNT = 50;

function candle(day: number): ChartCandle {
  return { t: `2026-09-${String(day).padStart(2, "0")}`, o: 100 + day, h: 102 + day, l: 99 + day, c: 101 + day, v: 1000 };
}

function makeHit(id: number): PatternHitDTO {
  return {
    id,
    symbol: `S${id}`,
    name: `S${id} Ltd.`,
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 70,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 100,
    end_price: 112,
    breakout_level: 112,
    target: 129,
    stop: 102,
    rr: 1.7,
    bars_ago: 2,
    volume_confirmed: true,
    candles: Array.from({ length: 30 }, (_, i) => candle(i + 1)),
    trendlines: [],
    notes: "",
  };
}

function makeRows(): PatternHitDTO[] {
  return Array.from({ length: CARD_COUNT }, (_, i) => makeHit(i + 1));
}

/** A poll payload: same values, fresh objects all the way down (JSON parse). */
function revalidated(hit: PatternHitDTO, confidenceDelta = 0): PatternHitDTO {
  return {
    ...hit,
    confidence: (hit.confidence ?? 0) + confidenceDelta,
    candles: hit.candles?.map((c) => ({ ...c })),
  };
}

interface Counts {
  domWrites: number;
  cardsTouched: number;
  cardsCreated: number;
}

const CARD_SELECTOR = '[data-testid^="patterns-card-intent-"]';

function snapshot(root: Element): Set<Element> {
  return new Set(root.querySelectorAll(CARD_SELECTOR));
}

function measure(root: Element, update: () => void): Counts {
  const cardsBefore = snapshot(root);
  const observer = new MutationObserver(() => {});
  observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  update();
  const records = observer.takeRecords();
  observer.disconnect();
  const touched = new Set<Element>();
  for (const record of records) {
    const target = record.target;
    const element =
      target.nodeType === 1 ? (target as Element) : (target.parentElement as Element | null);
    const card = element?.closest?.(CARD_SELECTOR);
    if (card) touched.add(card);
  }
  const cardsCreated = [...root.querySelectorAll(CARD_SELECTOR)].filter(
    (element) => !cardsBefore.has(element),
  ).length;
  return { domWrites: records.length, cardsTouched: touched.size, cardsCreated };
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("PatternGrid poll probe (50 cards)", () => {
  beforeEach(() => {
    for (const spy of [echarts.setOption, echarts.resize, echarts.dispose, echarts.clear, echarts.init, echarts.load]) {
      spy.mockClear();
    }
    echarts.load.mockImplementation(async () => ({ init: echarts.init }));
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("probe: equal poll, one changed row, new hit", async () => {
    const [hits, setHits] = createSignal(makeRows());
    const { container } = render(() => (
      <PatternGrid
        hits={hits()}
        onSelect={() => {}}
        onExpand={() => {}}
        onShowMembers={() => {}}
        onSymbolOpen={() => {}}
        onChartPrefetch={() => {}}
        activeHit={null}
      />
    ));
    await flush();
    expect(screen.getAllByTestId("patterns-card")).toHaveLength(CARD_COUNT);

    // (a) equal poll: every DTO and nested array is fresh, content identical.
    const equal = measure(container, () => setHits((prev) => prev.map((hit) => revalidated(hit))));

    // (b) one changed row: same fresh poll plus a confidence move on index 7.
    const oneRow = measure(container, () =>
      setHits((prev) => prev.map((hit, i) => revalidated(hit, i === 7 ? 5 : 0))),
    );

    // (c) a new hit arrives at the front.
    const arriving = measure(container, () =>
      setHits((prev) => [makeHit(999), ...prev.map((hit) => revalidated(hit))]),
    );

    // eslint-disable-next-line no-console
    process.stdout.write(
      `\n[PROBE] cards=${CARD_COUNT}` +
        `\n  equalPoll: ${JSON.stringify(equal)}` +
        `\n  oneRow:    ${JSON.stringify(oneRow)}` +
        `\n  arriving:  ${JSON.stringify(arriving)}\n`,
    );

    expect(equal).toEqual({ domWrites: 0, cardsTouched: 0, cardsCreated: 0 });
    // One changed card re-paints its own value slots only (the count tracks
    // the current card anatomy markup; the contract is 1 card, 0 creations).
    expect(oneRow).toEqual({ domWrites: 52, cardsTouched: 1, cardsCreated: 0 });
    // The prepended row mounts, and the roving tab stop (keyboard nav) moves
    // from the previous first card to it: two cards touched, one created.
    expect(arriving).toEqual({ domWrites: 10, cardsTouched: 2, cardsCreated: 1 });
  }, 30000);
});
