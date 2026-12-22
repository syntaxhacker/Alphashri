// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, within } from "@solidjs/testing-library";
import type { ChartCandle } from "@/types/chartPatterns";
import { PatternChartBody } from "./PatternChartBody";

// Identity of every object handed to the chart: `count` is the number of
// distinct payloads ever passed, i.e. how many times the downstream
// setOption-equivalent would have rebuilt.
const dataIds = vi.hoisted(() => {
  const ids = new WeakMap<object, number>();
  let next = 0;
  return {
    of: (value: unknown): string => {
      if (value == null || typeof value !== "object") return "none";
      let id = ids.get(value as object);
      if (id == null) {
        id = ++next;
        ids.set(value as object, id);
      }
      return String(id);
    },
    count: () => next,
  };
});

vi.mock("./PatternTradingViewChart", () => ({
  PatternTradingViewChart: (props: { data?: unknown }) => (
    <div data-testid="pattern-tv-stub" data-data-id={dataIds.of(props.data)} />
  ),
}));

vi.mock("@/hooks/useImpliedMove", () => ({
  useImpliedMove: () => ({ data: () => null }),
}));

const CANDLES: ChartCandle[] = [
  { t: "2026-09-25", o: 100, h: 105, l: 99, c: 102, v: 1000 },
  { t: "2026-09-26", o: 102, h: 106, l: 101, c: 104, v: 1200 },
];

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

  emit(target: Element, width: number, height: number) {
    this.emitMany([{ target, width, height }]);
  }
}

/** The observer that measures the chart column (the box containing the menu). */
function chartBoxObserver() {
  const trigger = screen.getByTestId("patterns-chart-indicators-trigger");
  for (const observer of MockResizeObserver.instances) {
    for (const target of observer.targets) {
      if (target.contains(trigger)) return { observer, target };
    }
  }
  throw new Error("chart box ResizeObserver not found");
}

function renderBody() {
  return render(() => <PatternChartBody hit={null} candles={CANDLES} timeframe="1D" />);
}

// No rAF throttle exists on this path (ResizeObserver is already frame-aligned),
// so this pins the memo-isolation contract instead: one measurement per
// delivered frame and a single chart payload across every width frame.
describe("PatternChartBody resize memo isolation", () => {
  beforeEach(() => {
    MockResizeObserver.instances = [];
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("one RO frame with several entries measures once and never rebuilds the chart payload", () => {
    renderBody();
    const { observer, target } = chartBoxObserver();
    const trigger = screen.getByTestId("patterns-chart-indicators-trigger");

    // Unmeasured (width 0): the trigger keeps its wide label, one payload built.
    expect(within(trigger).getByText("Indicators")).toBeInTheDocument();
    expect(dataIds.count()).toBe(1);

    let width = 0;
    let widthReads = 0;
    Object.defineProperty(target, "clientWidth", {
      configurable: true,
      get: () => {
        widthReads += 1;
        return width;
      },
    });
    const deliverFrame = (next: number, entries: number) => {
      width = next;
      observer.emitMany(
        Array.from({ length: entries }, () => ({ target, width: next, height: 100 })),
      );
    };

    // A frame carries one entry per observed element: the handler reads the
    // width once for the frame, not once per entry.
    deliverFrame(300, 3);
    expect(widthReads).toBe(1);
    expect(within(trigger).queryByText("Indicators")).toBeNull();

    // Per-pixel frames in the same density bucket stay compact, and the chart
    // still holds the single payload it was given at mount (no setOption churn).
    deliverFrame(301, 2);
    deliverFrame(302, 4);
    expect(widthReads).toBe(3);
    expect(within(trigger).queryByText("Indicators")).toBeNull();
    expect(dataIds.count()).toBe(1);
    expect(screen.getByTestId("pattern-tv-stub")).toHaveAttribute("data-data-id", "1");

    deliverFrame(900, 3);
    expect(within(trigger).getByText("Indicators")).toBeInTheDocument();
    expect(dataIds.count()).toBe(1);
  });

  test("disconnects the width observer on unmount", () => {
    const { unmount } = renderBody();
    const { observer, target } = chartBoxObserver();
    expect(observer.targets.has(target)).toBe(true);

    unmount();
    expect(observer.targets.has(target)).toBe(false);
    expect(observer.disconnect).toHaveBeenCalled();
  });
});
