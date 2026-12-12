// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { ResultsView, type ResultsViewModel } from "./ResultsView";

vi.mock("@/components/patterns/narrowLayout", () => ({
  usePatternsNarrow: () => () => false,
}));

vi.mock("@/components/patterns/PatternGrid", () => ({ PatternGrid: () => null }));
vi.mock("@/components/patterns/PatternListView", () => ({ PatternListView: () => null }));
vi.mock("@/components/patterns/PatternNarrowResults", () => ({ PatternNarrowResults: () => null }));
vi.mock("@/components/patterns/PatternFullscreenView", () => ({ PatternFullscreenView: () => null }));
vi.mock("@/components/patterns/PatternSymbolMatrix", () => ({
  PatternSymbolMatrix: (props: { rows: unknown[]; timeframes: string[] }) => (
    <div
      data-testid="mock-matrix"
      data-tfs={props.timeframes.join(",")}
      data-rows={String(props.rows.length)}
    />
  ),
}));

// Controllable IO: never auto-intersects unless a test opts in, so the
// deferred state is observable before any emit.
class MockIntersectionObserver implements IntersectionObserver {
  static instances: MockIntersectionObserver[] = [];
  static autoIntersect = false;

  readonly root = null;
  readonly rootMargin = "";
  readonly thresholds: ReadonlyArray<number> = [];
  readonly targets: Element[] = [];
  readonly callback: IntersectionObserverCallback;

  readonly observe = vi.fn((target: Element) => {
    this.targets.push(target);
    if (MockIntersectionObserver.autoIntersect) this.emit(true);
  });
  readonly unobserve = vi.fn((target: Element) => {
    const i = this.targets.indexOf(target);
    if (i >= 0) this.targets.splice(i, 1);
  });
  readonly disconnect = vi.fn(() => {
    this.targets.length = 0;
  });
  readonly takeRecords = vi.fn((): IntersectionObserverEntry[] => []);

  constructor(callback: IntersectionObserverCallback, _options?: IntersectionObserverInit) {
    this.callback = callback;
    MockIntersectionObserver.instances.push(this);
  }

  emit(isIntersecting: boolean) {
    const rect = {} as DOMRect;
    const entries = this.targets.map(
      (target) =>
        ({
          isIntersecting,
          target,
          intersectionRatio: isIntersecting ? 1 : 0,
          boundingClientRect: rect,
          intersectionRect: rect,
          rootBounds: null,
          time: 0,
        }) as unknown as IntersectionObserverEntry,
    );
    if (entries.length) this.callback(entries, this);
  }
}

function row(symbol: string) {
  return { symbol, best: { symbol, timeframe: "5m" } } as never;
}

function section(timeframe: string, rows: unknown[], extra: Record<string, unknown> = {}) {
  return {
    timeframe,
    label: timeframe,
    rows,
    count: rows.length,
    loading: false,
    error: null,
    ...extra,
  } as never;
}

function makeModel(sections: unknown[]): ResultsViewModel {
  return {
    view: () => "matrix",
    filters: () => ({ sort: "confidence" }),
    openFromCard: vi.fn(),
    filteredMatrixRows: () => [],
    matrixVisibleTimeframes: () => ["5m"],
    openChartHit: vi.fn(),
    changeMembers: vi.fn(),
    fullscreen: () => ({ hit: null }),
    setMatrixOrder: vi.fn(),
    setListOrder: vi.fn(),
    filteredLatest: () => [],
    openSymbolPinned: vi.fn(),
    prefetchSymbolChart: vi.fn(),
    showRefresh: () => false,
    isDesktop: () => true,
    activeTab: () => "scan",
    chartMaximized: () => false,
    chartViewProps: {},
    pinFullscreen: vi.fn(),
    stepChart: vi.fn(),
    activeIndex: () => -1,
    dockSequence: () => [],
    closeChart: vi.fn(),
    setChartMaximized: vi.fn(),
    changeFullscreenAsOf: vi.fn(),
    matrixAllActive: () => true,
    matrixAllSections: () => sections,
  } as unknown as ResultsViewModel;
}

describe("ResultsView matrix-All lazy section mount", () => {
  beforeEach(() => {
    MockIntersectionObserver.instances = [];
    MockIntersectionObserver.autoIntersect = false;
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    // Simulate a laid-out browser: happy-dom rects are zero-size, which the
    // lazy mount treats as "no layout to intersect" and mounts immediately.
    const rect = {
      x: 0, y: 0, width: 800, height: 200, top: 0, right: 800, bottom: 200, left: 0,
      toJSON: () => ({}),
    } as DOMRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(rect);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("headers render immediately while offscreen section matrices stay unmounted with reserved height", () => {
    render(() => (
      <ResultsView model={makeModel([section("5m", [row("AAA")]), section("1D", [row("BBB"), row("CCC")])])} />
    ));

    expect(screen.getByTestId("patterns-matrix-all-header-5m")).toHaveTextContent("5m — 1 pattern");
    expect(screen.getByTestId("patterns-matrix-all-header-1D")).toHaveTextContent("1D — 2 patterns");
    expect(screen.queryAllByTestId("mock-matrix")).toHaveLength(0);

    for (const tf of ["5m", "1D"]) {
      const placeholder = screen.getByTestId(`patterns-matrix-all-lazy-${tf}`);
      expect(placeholder.style.minHeight).toBeTruthy();
      expect(Number.parseInt(placeholder.style.minHeight, 10)).toBeGreaterThan(0);
    }
    // One observer per deferred section, watching its placeholder.
    expect(MockIntersectionObserver.instances).toHaveLength(2);
  });

  test("a section mounts its matrix when its placeholder intersects", () => {
    render(() => (
      <ResultsView model={makeModel([section("5m", [row("AAA")]), section("1D", [row("BBB"), row("CCC")])])} />
    ));

    MockIntersectionObserver.instances[1]!.emit(true);

    const mounted = screen.queryAllByTestId("mock-matrix");
    expect(mounted).toHaveLength(1);
    expect(mounted[0]).toHaveAttribute("data-tfs", "1D");
    expect(mounted[0]).toHaveAttribute("data-rows", "2");
    expect(screen.queryByTestId("patterns-matrix-all-lazy-1D")).toBeNull();
    expect(screen.getByTestId("patterns-matrix-all-lazy-5m")).toBeInTheDocument();
  });

  test("empty sections are not gated: their copy renders without any intersection", () => {
    render(() => <ResultsView model={makeModel([section("15m", [])])} />);

    expect(screen.getByTestId("patterns-matrix-all-empty-15m")).toHaveTextContent(
      "No patterns match the current filters.",
    );
    expect(screen.queryByTestId("patterns-matrix-all-lazy-15m")).toBeNull();
    expect(MockIntersectionObserver.instances).toHaveLength(0);
  });

  test("without IntersectionObserver the section matrix mounts immediately", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    render(() => <ResultsView model={makeModel([section("5m", [row("AAA")])])} />);

    expect(screen.getByTestId("mock-matrix")).toHaveAttribute("data-tfs", "5m");
  });
});
