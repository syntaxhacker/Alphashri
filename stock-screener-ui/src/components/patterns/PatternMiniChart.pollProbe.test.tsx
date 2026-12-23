// @vitest-environment happy-dom
// Probe: one results poll over a 50-card pattern grid. A poll re-sends every
// row as a fresh DTO (JSON parse creates new nested candle/trendline arrays)
// while the chart-visible content is unchanged, and one row's non-chart field
// (confidence) moves.
//
// Counted per phase: ECharts instances (init), option rebuilds
// (buildPatternChartOption), setOption applies split by mode (full notMerge
// replace vs merge), Anime.js entrance runs, chart.resizes and forced layout
// reads (clientWidth/clientHeight on the chart elements). Counts, not wall
// time: many lanes share the CPU.
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, screen } from "@solidjs/testing-library";
import type { ChartCandle, PatternHitDTO } from "@/types/chartPatterns";

const counts = vi.hoisted(() => ({ optionBuild: 0, animate: 0 }));

vi.mock("./patternChartOption", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./patternChartOption")>();
  return {
    ...actual,
    buildPatternChartOption: (input: Parameters<typeof actual.buildPatternChartOption>[0]) => {
      counts.optionBuild += 1;
      return actual.buildPatternChartOption(input);
    },
  };
});

vi.mock("animejs", () => ({
  animate: vi.fn(() => {
    counts.animate += 1;
    return { cancel: vi.fn() };
  }),
  stagger: (value: number) => value,
}));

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

import { render } from "@solidjs/testing-library";
import { PatternGrid } from "./PatternGrid";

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

interface ResizeEntry {
  target: Element;
  width: number;
  height: number;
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
  constructor(private readonly callback: ResizeObserverCallback) {
    MockResizeObserver.instances.push(this);
  }

  emitMany(entries: ResizeEntry[]) {
    this.callback(
      entries.map(
        ({ target, width, height }) =>
          ({
            target,
            contentRect: { width, height } as DOMRectReadOnly,
          }) as ResizeObserverEntry,
      ),
      this as unknown as ResizeObserver,
    );
  }
}

// ----- Forced layout read counter -----------------------------------------
// clientWidth/clientHeight force the browser to flush pending layout. Count
// reads on the mini-chart containers only.
let layoutReads = 0;
let restoreLayout: () => void = () => {};

function findDescriptor(proto: object | null, key: string): PropertyDescriptor | undefined {
  let current = proto;
  while (current) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor) return descriptor;
    current = Object.getPrototypeOf(current);
  }
  return undefined;
}

function patchLayoutReads() {
  layoutReads = 0;
  const restores: Array<() => void> = [];
  for (const key of ["clientWidth", "clientHeight"] as const) {
    const descriptor = findDescriptor(HTMLElement.prototype, key);
    if (!descriptor?.get) continue;
    const get = descriptor.get;
    Object.defineProperty(HTMLElement.prototype, key, {
      ...descriptor,
      get(this: HTMLElement) {
        if (this.dataset?.testid?.startsWith("patterns-mini-chart-")) layoutReads += 1;
        return get.call(this);
      },
    });
    restores.push(() => Object.defineProperty(HTMLElement.prototype, key, descriptor));
  }
  restoreLayout = () => {
    for (const restore of restores) restore();
  };
}

function candle(t: string, o: number, c: number): ChartCandle {
  return { t, o, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, c, v: 1000 };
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
    candles: Array.from({ length: 30 }, (_, i) =>
      candle(`2026-09-${String(i + 1).padStart(2, "0")}`, 100 + i, 101 + i),
    ),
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
    trendlines: hit.trendlines?.map((line) => line.map((point) => ({ ...point }))),
  };
}

interface Snapshot {
  instances: number;
  optionBuilds: number;
  applies: number;
  fullReplaces: number;
  merges: number;
  animations: number;
  resizes: number;
  layoutReads: number;
}

function snap(): Snapshot {
  const calls = echarts.setOption.mock.calls;
  return {
    instances: echarts.init.mock.calls.length,
    optionBuilds: counts.optionBuild,
    applies: calls.length,
    fullReplaces: calls.filter((call) => call[1] === true).length,
    merges: calls.filter((call) => typeof call[1] === "object" && call[1] !== null).length,
    animations: counts.animate,
    resizes: echarts.resize.mock.calls.length,
    layoutReads,
  };
}

function delta(before: Snapshot, after: Snapshot): Snapshot {
  const out = {} as Snapshot;
  for (const key of Object.keys(before) as Array<keyof Snapshot>) out[key] = after[key] - before[key];
  return out;
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const CARD_COUNT = 50;

describe("PatternMiniChart poll probe (50-card grid)", () => {
  beforeEach(() => {
    counts.optionBuild = 0;
    counts.animate = 0;
    for (const spy of [echarts.setOption, echarts.resize, echarts.dispose, echarts.clear, echarts.init, echarts.load]) {
      spy.mockClear();
    }
    echarts.load.mockImplementation(async () => ({ init: echarts.init }));
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    patchLayoutReads();
  });
  afterEach(() => {
    restoreLayout();
    cleanup();
    vi.unstubAllGlobals();
  });

  test("probe: one revalidating poll and one real candle update", async () => {
    const [hits, setHits] = createSignal(
      Array.from({ length: CARD_COUNT }, (_, i) => makeHit(i + 1)),
    );
    const [active, setActive] = createSignal<PatternHitDTO | null>(null);

    render(() => (
      <PatternGrid
        hits={hits()}
        onSelect={() => {}}
        onExpand={() => {}}
        onShowMembers={() => {}}
        onSymbolOpen={() => {}}
        onChartPrefetch={() => {}}
        activeHit={active()}
      />
    ));
    await flush();
    setActive(hits()[0]!);
    await flush();
    expect(screen.getAllByTestId("patterns-card")).toHaveLength(CARD_COUNT);
    // Mount: one instance and one paint per card, no re-init afterwards.
    expect(echarts.init).toHaveBeenCalledTimes(CARD_COUNT);
    expect(echarts.setOption).toHaveBeenCalledTimes(CARD_COUNT);

    // (a) one poll: every row is a fresh object with fresh nested arrays; one
    // row's confidence moves. Chart-visible content is unchanged.
    let before = snap();
    setHits((prev) => prev.map((hit, i) => revalidated(hit, i === 7 ? 1 : 0)));
    await flush();
    const poll = delta(before, snap());

    // (b) one real update: a single candle close changes.
    before = snap();
    setHits((prev) =>
      prev.map((hit, i) => {
        if (i !== 3 || !hit.candles) return hit;
        const candles = hit.candles.slice();
        candles[candles.length - 1] = { ...candles[candles.length - 1]!, c: 999 };
        return { ...hit, candles };
      }),
    );
    await flush();
    const candleUpdate = delta(before, snap());

    // (c) resize frames: the first carries a real box change, the second
    // re-delivers the same box.
    const observer = MockResizeObserver.instances[0]!;
    const entries = [...observer.targets].map((target) => ({ target, width: 320, height: 144 }));
    before = snap();
    observer.emitMany(entries);
    await flush();
    const resize = delta(before, snap());
    before = snap();
    observer.emitMany(entries);
    await flush();
    const resizeRepeat = delta(before, snap());

    // eslint-disable-next-line no-console
    process.stdout.write(
      `\n[PROBE] cards=${CARD_COUNT}` +
        `\n  poll:        ${JSON.stringify(poll)}` +
        `\n  candleUpdate:${JSON.stringify(candleUpdate)}` +
        `\n  resize(${entries.length}): ${JSON.stringify(resize)}` +
        `\n  resizeRepeat:${JSON.stringify(resizeRepeat)}\n`,
    );

    // Poll: no instance churn, no option rebuild, no full notMerge replace,
    // no entrance replay, no resize and no forced layout read.
    expect(poll.instances).toBe(0);
    expect(poll.optionBuilds).toBe(0);
    expect(poll.applies).toBe(0);
    expect(poll.fullReplaces).toBe(0);
    expect(poll.animations).toBe(0);
    expect(poll.resizes).toBe(0);
    expect(poll.layoutReads).toBe(0);

    // One real candle change repaints exactly that card, on the same instance.
    expect(candleUpdate.instances).toBe(0);
    expect(candleUpdate.optionBuilds).toBe(1);
    expect(candleUpdate.applies).toBe(1);
    expect(candleUpdate.fullReplaces + candleUpdate.merges).toBe(1);
    expect(candleUpdate.animations).toBe(0);

    // A repeated resize box is deduped per card: no second resize.
    expect(resize.instances).toBe(0);
    expect(resize.optionBuilds).toBe(0);
    expect(resize.applies).toBe(0);
    expect(resizeRepeat.instances).toBe(0);
    expect(resizeRepeat.optionBuilds).toBe(0);
    expect(resizeRepeat.applies).toBe(0);
    expect(resizeRepeat.resizes).toBe(0);
  }, 30000);
});
