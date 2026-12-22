// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { MarketBreadthStrip } from "./MarketBreadthStrip";

const BREADTH = {
  loadedRows: 4,
  advances: 1,
  declines: 1,
  unchanged: 1,
  newHighs: 1,
  newLows: 1,
  upVolumeCount: 1,
  downVolumeCount: 1,
  avgChange: 0,
  medianChange: 0,
};

/** One measurement reads exactly these three layout properties. */
const LAYOUT_READS_PER_MEASURE = 3;

interface ReadCounter {
  reads: number;
}

/** Replace the scroller's metrics with counting getters (one layout read each). */
function countLayoutReads(el: HTMLElement): ReadCounter {
  const counter: ReadCounter = { reads: 0 };
  Object.defineProperty(el, "scrollWidth", {
    configurable: true,
    get() {
      counter.reads += 1;
      return 720;
    },
  });
  Object.defineProperty(el, "clientWidth", {
    configurable: true,
    get() {
      counter.reads += 1;
      return 360;
    },
  });
  Object.defineProperty(el, "scrollLeft", {
    configurable: true,
    get() {
      counter.reads += 1;
      return 0;
    },
  });
  return counter;
}

const scroller = () =>
  screen.getByTestId("market-breadth").querySelector<HTMLElement>(".overflow-x-auto")!;

const renderStrip = () =>
  renderWithProviders(() => (
    <MarketBreadthStrip breadth={BREADTH} asOf={null} isLoading={false} />
  ));

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MarketBreadthStrip — rAF-coalesced measurement", () => {
  test("a resize burst measures layout once in the next frame", async () => {
    renderStrip();
    const counter = countLayoutReads(scroller());
    for (let i = 0; i < 6; i += 1) window.dispatchEvent(new Event("resize"));
    expect(counter.reads).toBe(0);
    await nextFrame();
    expect(counter.reads).toBe(LAYOUT_READS_PER_MEASURE);
    // The burst produced exactly one measurement, not one per event.
    await nextFrame();
    expect(counter.reads).toBe(LAYOUT_READS_PER_MEASURE);
  });

  test("a scroll burst measures layout once in the next frame", async () => {
    renderStrip();
    const el = scroller();
    const counter = countLayoutReads(el);
    fireEvent.scroll(el);
    fireEvent.scroll(el);
    fireEvent.scroll(el);
    expect(counter.reads).toBe(0);
    await nextFrame();
    expect(counter.reads).toBe(LAYOUT_READS_PER_MEASURE);
    await nextFrame();
    expect(counter.reads).toBe(LAYOUT_READS_PER_MEASURE);
  });

  test("unmount removes the listeners and cancels the queued frame", async () => {
    const { unmount } = renderStrip();
    const el = scroller();
    const counter = countLayoutReads(el);
    window.dispatchEvent(new Event("resize"));
    fireEvent.scroll(el);
    unmount();
    await nextFrame();
    expect(counter.reads).toBe(0);
    window.dispatchEvent(new Event("resize"));
    fireEvent.scroll(el);
    await nextFrame();
    expect(counter.reads).toBe(0);
  });
});
