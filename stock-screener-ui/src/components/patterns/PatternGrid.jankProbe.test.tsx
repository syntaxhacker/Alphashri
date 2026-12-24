// @vitest-environment happy-dom
/**
 * Jank probe for the live results card grid (PatternGrid), 40 cards.
 *
 * Workload: 40 mounted cards, then the three updates a live results feed
 * (SSE tail, commit 77ef2362a) can send through the grid - fed directly to
 * PatternGrid, the surface under probe; the store's merge already preserves
 * identity for unchanged re-sends, but any changed batch still reaches the
 * grid as a fresh array:
 *   (a) equal content - every DTO (and its nested candle array) is a fresh
 *       object with the same values, like a JSON parse of the same payload;
 *   (b) one changed card - confidence moves on index 7;
 *   (c) one new card prepended - a fresh live hit at the front.
 *
 * Counts per update:
 *   - animeStarts: Anime.js `animate()` calls. The only Anime in this surface
 *     is the selected card's candle/MA entrance, so a poll must start none;
 *   - entranceReplays: `animate()` calls whose targets sit inside a card that
 *     existed before the update (an entrance replay, not a new card's);
 *   - layoutReads: `getBoundingClientRect()` calls. The grid's measure pass
 *     reads card heights after every poll to keep the row window honest;
 *   - domWrites / cardsTouched / cardsCreated: MutationObserver records in the
 *     grid, plus card elements that did not exist before.
 *
 * A selected card is mounted on purpose so the entrance baseline is nonzero:
 * "no replay" is then a real count, not an empty surface.
 *
 * BEFORE the measure fix (40 cards, measured on acdf30a45):
 *   equalPoll: animeStarts=0 entranceReplays=0 layoutReads=40 domWrites=0 cardsCreated=0
 *   oneChanged: animeStarts=0 entranceReplays=0 layoutReads=40 domWrites=47 cardsCreated=0
 *   prepend:    animeStarts=0 entranceReplays=0 layoutReads=41 domWrites=1 cardsCreated=1
 *   (scroll probe: scrollTop 540 -> 540 already; no entrance replay, no flash)
 *
 * AFTER (only new/changed cards are re-measured):
 *   equalPoll: layoutReads=0
 *   oneChanged: layoutReads=1
 *   prepend:    layoutReads=1
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render, screen } from "@solidjs/testing-library";
import type { ChartCandle, PatternHitDTO } from "@/types/chartPatterns";

const anime = vi.hoisted(() => ({
  animate: vi.fn((_targets: unknown, _params?: Record<string, unknown>) => ({
    cancel: vi.fn(),
  })),
  stagger: vi.fn((value: number) => value),
}));
vi.mock("animejs", () => ({ animate: anime.animate, stagger: anime.stagger }));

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

const CARD_COUNT = 40;
const CARD_HEIGHT = 180;
const CARD_SELECTOR = '[data-testid^="patterns-card-intent-"]';

function candle(day: number): ChartCandle {
  return {
    t: `2026-09-${String(day).padStart(2, "0")}`,
    o: 100 + day,
    h: 102 + day,
    l: 99 + day,
    c: 101 + day,
    v: 1000,
  };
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

/** A poll payload: same values, fresh objects all the way down (JSON parse). */
function revalidated(hit: PatternHitDTO, confidenceDelta = 0): PatternHitDTO {
  return {
    ...hit,
    confidence: (hit.confidence ?? 0) + confidenceDelta,
    candles: hit.candles?.map((c) => ({ ...c })),
  };
}

interface Counts {
  animeStarts: number;
  entranceReplays: number;
  layoutReads: number;
  domWrites: number;
  cardsTouched: number;
  cardsCreated: number;
}

let rectReads = 0;
let rectSpy: ReturnType<typeof vi.spyOn> | undefined;

function snapshotCards(root: Element): Set<Element> {
  return new Set(root.querySelectorAll(CARD_SELECTOR));
}

async function frames(count = 2): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
      else setTimeout(resolve, 0);
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("PatternGrid jank probe (40 cards)", () => {
  beforeEach(() => {
    anime.animate.mockClear();
    anime.stagger.mockClear();
    for (const spy of [
      echarts.setOption,
      echarts.resize,
      echarts.dispose,
      echarts.clear,
      echarts.init,
      echarts.load,
    ]) {
      spy.mockClear();
    }
    echarts.load.mockImplementation(async () => ({ init: echarts.init }));
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    rectReads = 0;
    rectSpy = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        rectReads += 1;
        const card = this.closest?.("[data-window-card]");
        const height = card ? CARD_HEIGHT : 0;
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 0,
          bottom: height,
          width: 0,
          height,
          toJSON: () => ({}),
        } as DOMRect;
      });
  });

  afterEach(() => {
    rectSpy?.mockRestore();
    rectSpy = undefined;
    cleanup();
    vi.unstubAllGlobals();
  });

  test("probe: equal poll, one changed card, one prepended card", async () => {
    const [hits, setHits] = createSignal(
      Array.from({ length: CARD_COUNT }, (_, i) => makeHit(i + 1)),
    );
    const [active] = createSignal<PatternHitDTO | null>(hits()[3]!);
    const { container } = render(() => (
      <PatternGrid hits={hits()} onSelect={() => {}} activeHit={active()} />
    ));
    await frames();
    expect(screen.getAllByTestId("patterns-card")).toHaveLength(CARD_COUNT);
    const entranceAtMount = anime.animate.mock.calls.length;
    expect(entranceAtMount, "selected card runs its entrance at mount").toBeGreaterThan(0);

    const grid = screen.getByTestId("patterns-grid");
    const measure = async (update: () => void): Promise<Counts> => {
      const cardsBefore = snapshotCards(container);
      // The callback runs as a microtask and empties the queue, so it must
      // accumulate: takeRecords() alone would miss everything after an await.
      const delivered: MutationRecord[] = [];
      const observer = new MutationObserver((records) => delivered.push(...records));
      observer.observe(grid, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      const animeBefore = anime.animate.mock.calls.length;
      const readsBefore = rectReads;
      update();
      await frames();
      const records = [...delivered, ...observer.takeRecords()];
      observer.disconnect();
      const touched = new Set<Element>();
      for (const record of records) {
        const target = record.target;
        const element =
          target.nodeType === 1 ? (target as Element) : (target.parentElement as Element | null);
        const card = element?.closest?.(CARD_SELECTOR);
        if (card) touched.add(card);
      }
      const cardsCreated = [...container.querySelectorAll(CARD_SELECTOR)].filter(
        (element) => !cardsBefore.has(element),
      ).length;
      const entranceReplays = anime.animate.mock.calls
        .slice(animeBefore)
        .filter(([targets]) => {
          const list = Array.isArray(targets) ? targets : [targets];
          return list.some((target) => {
            if (!(target instanceof Element)) return false;
            const card = target.closest?.(CARD_SELECTOR);
            return card != null && cardsBefore.has(card);
          });
        }).length;
      return {
        animeStarts: anime.animate.mock.calls.length - animeBefore,
        entranceReplays,
        layoutReads: rectReads - readsBefore,
        domWrites: records.length,
        cardsTouched: touched.size,
        cardsCreated,
      };
    };

    const equalPoll = await measure(() =>
      setHits((prev) => prev.map((hit) => revalidated(hit))),
    );
    const oneChanged = await measure(() =>
      setHits((prev) => prev.map((hit, i) => revalidated(hit, i === 7 ? 5 : 0))),
    );
    const prepend = await measure(() =>
      setHits((prev) => [makeHit(999), ...prev.map((hit) => revalidated(hit))]),
    );

    // eslint-disable-next-line no-console
    process.stdout.write(
      `\n[grid-jank-probe] cards=${CARD_COUNT}` +
        `\n  equalPoll:  ${JSON.stringify(equalPoll)}` +
        `\n  oneChanged: ${JSON.stringify(oneChanged)}` +
        `\n  prepend:    ${JSON.stringify(prepend)}\n`,
    );

    // A poll never starts an entrance and never replays one for a card that
    // was already on screen - the selected card's entrance is mount-only.
    for (const counts of [equalPoll, oneChanged, prepend]) {
      expect(counts.animeStarts).toBe(0);
      expect(counts.entranceReplays).toBe(0);
    }
    // Equal poll: nothing is written, nothing is re-measured.
    expect(equalPoll.domWrites).toBe(0);
    expect(equalPoll.cardsCreated).toBe(0);
    expect(equalPoll.layoutReads).toBe(0);
    // One changed card: only that card is written and re-measured.
    expect(oneChanged.cardsTouched).toBe(1);
    expect(oneChanged.cardsCreated).toBe(0);
    expect(oneChanged.layoutReads).toBe(1);
    // Prepend: one new card mounts; no existing card is re-measured.
    expect(prepend.cardsCreated).toBe(1);
    expect(prepend.layoutReads).toBe(1);
  }, 30000);

  test("probe: a prepend while scrolled keeps scrollTop", async () => {
    const [hits, setHits] = createSignal(
      Array.from({ length: CARD_COUNT }, (_, i) => makeHit(i + 1)),
    );
    const { container } = render(() => (
      <div data-scroll="vertical" data-testid="grid-scroll" tabIndex={0}>
        <PatternGrid hits={hits()} onSelect={() => {}} />
      </div>
    ));
    const region = screen.getByTestId("grid-scroll");
    const grid = screen.getByTestId("patterns-grid");
    Object.defineProperty(grid, "clientWidth", { configurable: true, get: () => 1400 });
    let top = 540;
    Object.defineProperty(region, "clientHeight", { configurable: true, get: () => 600 });
    Object.defineProperty(region, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = value;
      },
    });
    await frames();
    const mountedBefore = container.querySelectorAll("[data-window-card]").length;
    const scrollBefore = region.scrollTop;

    setHits((prev) => [makeHit(999), ...prev.map((hit) => revalidated(hit))]);
    await frames();

    // eslint-disable-next-line no-console
    process.stdout.write(
      `\n[grid-scroll-probe] mounted=${mountedBefore}` +
        ` scrollTop=${scrollBefore} -> ${region.scrollTop}\n`,
    );
    // Guard: nothing in the poll path may move the user's scroll offset.
    expect(scrollBefore).toBe(540);
    expect(region.scrollTop).toBe(scrollBefore);
  }, 30000);
});
