// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before the hook loads.
import { fetchSymbolChart, makeHit, makeProps, r, resetHarness, testHooks } from "../PatternsPage.mainHarness";
import { __resetFullscreenChartCacheForTests } from "../patternsFullscreen";
import { PREFETCH_HOVER_DEBOUNCE_MS, usePatternsPage, type PatternsPageModel } from "./usePatternsPage";

const { afterEach, beforeEach, createSignal, describe, expect, test, cleanup, vi } = testHooks;

let model!: PatternsPageModel;

function HookHarness(props: ReturnType<typeof makeProps>) {
  model = usePatternsPage(props);
  return <div data-active="true" />;
}

/** Fake only the clocks the hook schedules on; promises/microtasks stay real. */
function usePageFakeTimers(withAnimationFrame = false): void {
  vi.useFakeTimers({
    toFake: withAnimationFrame
      ? [
          "setTimeout",
          "clearTimeout",
          "setInterval",
          "clearInterval",
          "requestAnimationFrame",
          "cancelAnimationFrame",
        ]
      : ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
}

describe("usePatternsPage debounces", () => {
  beforeEach(() => {
    resetHarness();
    __resetFullscreenChartCacheForTests();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test("hover prefetch waits for a quiet window and warms only the last row", () => {
    usePageFakeTimers();
    r(() => <HookHarness {...makeProps()} />);

    model.prefetchSymbolChart("AAA");
    model.prefetchSymbolChart("BBB");
    model.prefetchSymbolChart("CCC");

    vi.advanceTimersByTime(PREFETCH_HOVER_DEBOUNCE_MS - 1);
    expect(fetchSymbolChart).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    // One symbol, two phases (candles + patterns); the rows swept past never fetched.
    expect(fetchSymbolChart).toHaveBeenCalledTimes(2);
    for (const call of fetchSymbolChart.mock.calls) expect(call[0]).toBe("CCC");
  });

  test("unmount clears a pending hover prefetch", () => {
    usePageFakeTimers();
    const { unmount } = r(() => <HookHarness {...makeProps()} />);

    model.prefetchSymbolChart("AAA");
    unmount();
    vi.advanceTimersByTime(PREFETCH_HOVER_DEBOUNCE_MS * 4);

    expect(fetchSymbolChart).not.toHaveBeenCalled();
  });

  test("dock auto-scroll coalesces active-row changes into one scroll per frame", async () => {
    usePageFakeTimers(true);
    const hitA = makeHit({ id: 1, symbol: "AAA", end_date: "2026-09-01" });
    const hitB = makeHit({ id: 2, symbol: "BBB", end_date: "2026-09-02" });
    const hitC = makeHit({ id: 3, symbol: "CCC", end_date: "2026-09-03" });
    const hitD = makeHit({ id: 4, symbol: "DDD", end_date: "2026-09-04" });
    const [results, setResults] = createSignal([hitA, hitB]);
    const props = makeProps();
    Object.defineProperty(props, "results", { get: () => results() });

    const { unmount } = r(() => <HookHarness {...props} />);
    const row = document.querySelector('[data-active="true"]') as HTMLElement;
    const scrollSpy = vi.fn();
    row.scrollIntoView = scrollSpy;

    model.openChartHit(hitA);
    await vi.advanceTimersByTimeAsync(0);
    vi.advanceTimersByTime(16);
    scrollSpy.mockClear();

    // Each results change moves the open hit's dock position; three in one
    // frame must still scroll once, on the frame.
    setResults([hitC, hitB, hitA]);
    setResults([hitC, hitB, hitA, hitD]);
    expect(scrollSpy).not.toHaveBeenCalled();

    vi.advanceTimersByTime(16);
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });

    vi.advanceTimersByTime(100);
    expect(scrollSpy).toHaveBeenCalledTimes(1);

    // A frame scheduled right before unmount is cancelled by cleanup.
    const hitE = makeHit({ id: 5, symbol: "EEE", end_date: "2026-09-05" });
    setResults([hitE, hitD, hitC, hitB, hitA]);
    unmount();
    vi.advanceTimersByTime(16);
    expect(scrollSpy).toHaveBeenCalledTimes(1);
  });
});
