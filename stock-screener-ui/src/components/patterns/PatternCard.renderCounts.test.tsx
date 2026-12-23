// @vitest-environment happy-dom
// Probe: per-card render/lifecycle work for a 120-card grid across
// (a) selection change, (b) one hit update, (c) resize. Counts, not wall time:
// many lanes run concurrently on shared CPUs.
import "@testing-library/jest-dom/vitest";

// Real @/ui components on purpose: the shared test stub applies className via a
// one-shot spread, which would hide the per-card class writes this probe counts.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, render, screen } from "@solidjs/testing-library";
import type { ChartCandle, PatternHitDTO } from "@/types/chartPatterns";

const counts = vi.hoisted(() => ({ card: 0, mini: 0, optionBuild: 0 }));

vi.mock("./PatternCard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./PatternCard")>();
  return {
    ...actual,
    PatternCard: (props: import("./PatternCard").PatternCardProps) => {
      counts.card += 1;
      return actual.PatternCard(props);
    },
  };
});

vi.mock("./PatternMiniChart", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./PatternMiniChart")>();
  return {
    ...actual,
    PatternMiniChart: (props: import("./PatternMiniChart").PatternMiniChartProps) => {
      counts.mini += 1;
      return actual.PatternMiniChart(props);
    },
  };
});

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

import { PatternGrid } from "./PatternGrid";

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
  constructor(private readonly callback: ResizeObserverCallback) {
    MockResizeObserver.instances.push(this);
  }

  emitMany(entries: Array<{ target: Element; width: number; height: number }>) {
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

// ----- DOM write counter ---------------------------------------------------
// Solid re-runs an effect when a dependency changes and writes the attribute /
// text unconditionally. Same-value writes are invisible to MutationObserver,
// so count them at the setter instead: that is the per-card render work.
interface WriteStats {
  /** attribute writes (setAttribute / className) across the whole subtree */
  attrWrites: number;
  /** unique cards that received at least one attribute write */
  attrCards: number;
  /** text-node writes */
  textWrites: number;
}
let writeStats: { attrWrites: number; cards: Set<Element>; textWrites: number } = {
  attrWrites: 0,
  cards: new Set(),
  textWrites: 0,
};
let restoreWrites: Array<() => void> = [];

function findDescriptor(proto: object | null, key: string): PropertyDescriptor | undefined {
  let current = proto;
  while (current) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor) return descriptor;
    current = Object.getPrototypeOf(current);
  }
  return undefined;
}

function noteWrite(target: Node, kind: "attr" | "text") {
  if (kind === "text") {
    writeStats.textWrites += 1;
    return;
  }
  writeStats.attrWrites += 1;
  const el = target.nodeType === 3 ? target.parentElement : (target as Element);
  const card = el?.closest?.('[data-testid^="patterns-card-intent-"]');
  if (card) writeStats.cards.add(card);
}

function patchWrites() {
  writeStats = { attrWrites: 0, cards: new Set(), textWrites: 0 };
  restoreWrites = [];

  const attr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name: string, value: string) {
    noteWrite(this, "attr");
    return attr.call(this, name, value);
  };
  restoreWrites.push(() => {
    Element.prototype.setAttribute = attr;
  });

  const classDescriptor = findDescriptor(Element.prototype, "className");
  if (classDescriptor?.set) {
    const set = classDescriptor.set;
    Object.defineProperty(Element.prototype, "className", {
      ...classDescriptor,
      set(this: Element, value: string) {
        noteWrite(this, "attr");
        set.call(this, value);
      },
    });
    restoreWrites.push(() => {
      Object.defineProperty(Element.prototype, "className", classDescriptor);
    });
  }

  const textProto = document.createTextNode("").constructor.prototype;
  const textDescriptor = findDescriptor(textProto, "data");
  if (textDescriptor?.set) {
    const set = textDescriptor.set;
    Object.defineProperty(textProto, "data", {
      ...textDescriptor,
      set(this: Text, value: string) {
        noteWrite(this, "text");
        set.call(this, value);
      },
    });
    restoreWrites.push(() => {
      Object.defineProperty(textProto, "data", textDescriptor);
    });
  }
}

function takeWrites(): WriteStats {
  const stats = {
    attrWrites: writeStats.attrWrites,
    attrCards: writeStats.cards.size,
    textWrites: writeStats.textWrites,
  };
  writeStats = { attrWrites: 0, cards: new Set(), textWrites: 0 };
  return stats;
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
    candles: Array.from({ length: 30 }, (_, i) => candle(`2026-09-${String(i + 1).padStart(2, "0")}`, 100 + i, 101 + i)),
    trendlines: [],
    notes: "",
  };
}

const CARD_COUNT = 120;

interface Snapshot {
  card: number;
  mini: number;
  optionBuild: number;
  init: number;
  dispose: number;
  clear: number;
  setOption: number;
  resize: number;
}

function snap(): Snapshot {
  return {
    card: counts.card,
    mini: counts.mini,
    optionBuild: counts.optionBuild,
    init: echarts.init.mock.calls.length,
    dispose: echarts.dispose.mock.calls.length,
    clear: echarts.clear.mock.calls.length,
    setOption: echarts.setOption.mock.calls.length,
    resize: echarts.resize.mock.calls.length,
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

describe("PatternCard grid render counts", () => {
  beforeEach(() => {
    counts.card = 0;
    counts.mini = 0;
    counts.optionBuild = 0;
    for (const spy of [echarts.setOption, echarts.resize, echarts.dispose, echarts.clear, echarts.init, echarts.load]) {
      spy.mockClear();
    }
    echarts.load.mockImplementation(async () => ({ init: echarts.init }));
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    patchWrites();
  });
  afterEach(() => {
    for (const restore of restoreWrites) restore();
    restoreWrites = [];
    cleanup();
    vi.unstubAllGlobals();
  });

  test("probe: selection change, one hit update, resize", async () => {
    const [hits, setHits] = createSignal(
      Array.from({ length: CARD_COUNT }, (_, i) => makeHit(i + 1)),
    );
    const [active, setActive] = createSignal<PatternHitDTO | null>(null);
    const onSelect = vi.fn();

    render(() => (
      <PatternGrid
        hits={hits()}
        onSelect={onSelect}
        onExpand={onSelect}
        onShowMembers={onSelect}
        onSymbolOpen={onSelect}
        onChartPrefetch={onSelect}
        activeHit={active()}
      />
    ));
    await flush();
    expect(screen.getAllByTestId("patterns-card")).toHaveLength(CARD_COUNT);
    expect(MockResizeObserver.instances.length, "shared resize observer instances").toBe(1);
    takeWrites();

    // (a) selection change: none -> card 3, then card 3 -> card 7.
    let before = snap();
    setActive(hits()[3]);
    await flush();
    const selectFirst = delta(before, snap());
    const domSelectFirst = takeWrites();

    before = snap();
    setActive(hits()[7]);
    await flush();
    const selectSecond = delta(before, snap());
    const domSelectSecond = takeWrites();

    // (b) one hit update: replace a single hit object in the list.
    before = snap();
    setHits((prev) => prev.map((hit, i) => (i === 5 ? { ...hit, confidence: 80 } : hit)));
    await flush();
    const oneHit = delta(before, snap());
    const domOneHit = takeWrites();

    // (b2) whole-array refresh: new array with fresh objects for every row and
    // one row's content changed (what an immutable results refresh sends).
    before = snap();
    setHits((prev) => prev.map((hit, i) => (i === 9 ? { ...hit, confidence: 90 } : { ...hit })));
    await flush();
    const wholeArray = delta(before, snap());
    const domWholeArray = takeWrites();
    expect(screen.getAllByTestId("patterns-card")).toHaveLength(CARD_COUNT);

    // (c) resize: one ResizeObserver frame for every chart element.
    const observer = MockResizeObserver.instances[0]!;
    const entries = [...observer.targets].map((target, i) => ({
      target,
      width: 100 + (i % 3),
      height: 144,
    }));
    before = snap();
    observer.emitMany(entries);
    await flush();
    const resize = delta(before, snap());
    const domResize = takeWrites();

    // eslint-disable-next-line no-console
    process.stdout.write(
      `\n[PROBE] cards=${CARD_COUNT}` +
        `\n  select(1st): ${JSON.stringify(selectFirst)} dom=${JSON.stringify(domSelectFirst)}` +
        `\n  select(2nd): ${JSON.stringify(selectSecond)} dom=${JSON.stringify(domSelectSecond)}` +
        `\n  oneHit:      ${JSON.stringify(oneHit)} dom=${JSON.stringify(domOneHit)}` +
        `\n  wholeArray:  ${JSON.stringify(wholeArray)} dom=${JSON.stringify(domWholeArray)}` +
        `\n  resize(${entries.length}): ${JSON.stringify(resize)} dom=${JSON.stringify(domResize)}\n`,
    );

    // (a) Selection is a per-card update, never a grid rebuild: no card or
    // mini-chart remounts, no chart dispose/init, and attribute writes touch at
    // most the two cards whose `selected` flag actually changed (before the
    // memo: 120 cards / ~940 attribute writes on every selection change).
    expect(selectFirst.card).toBe(0);
    expect(selectFirst.mini).toBe(0);
    expect(selectFirst.init).toBe(0);
    expect(selectFirst.dispose).toBe(0);
    expect(domSelectFirst.attrCards).toBeLessThanOrEqual(2);
    expect(selectSecond.card).toBe(0);
    expect(selectSecond.mini).toBe(0);
    expect(selectSecond.init).toBe(0);
    expect(selectSecond.dispose).toBe(0);
    expect(domSelectSecond.attrCards).toBeLessThanOrEqual(2);

    // (b) One hit update keeps that card too: the row resolves to the new hit
    // reactively, but a confidence-only change is not chart-visible, so the
    // mini chart neither rebuilds its option nor repaints.
    expect(oneHit.card).toBe(0);
    expect(oneHit.mini).toBe(0);
    expect(oneHit.init).toBe(0);
    expect(oneHit.dispose).toBe(0);
    expect(oneHit.optionBuild).toBe(0);
    expect(oneHit.setOption).toBe(0);

    // (b2) Rows refresh keeps every card and chart instance: no remounts, no
    // re-inits, and no chart repaint for a row whose chart content is unchanged.
    expect(wholeArray.card).toBe(0);
    expect(wholeArray.mini).toBe(0);
    expect(wholeArray.init).toBe(0);
    expect(wholeArray.dispose).toBe(0);
    expect(wholeArray.optionBuild).toBe(0);
    expect(wholeArray.setOption).toBe(0);

    // (c) Resize resizes the existing chart instances; it must not rebuild
    // options, remount cards or re-init charts.
    expect(resize.card).toBe(0);
    expect(resize.mini).toBe(0);
    expect(resize.optionBuild).toBe(0);
    expect(resize.init).toBe(0);
    expect(resize.dispose).toBe(0);
    expect(resize.resize).toBeGreaterThan(0);
  }, 30000);
});
