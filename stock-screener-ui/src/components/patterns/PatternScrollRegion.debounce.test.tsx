// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  return mockSolidUi();
});

import { PatternScrollRegion, useRovingRowNavigation } from "./PatternScrollRegion";

let rafQueue = new Map<number, FrameRequestCallback>();
let rafId = 0;
const cancelRaf = vi.fn((id: number) => {
  rafQueue.delete(id);
});

function stubRaf() {
  rafQueue = new Map();
  rafId = 0;
  cancelRaf.mockClear();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    const id = ++rafId;
    rafQueue.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", cancelRaf);
}

function flushRaf() {
  const pending = [...rafQueue.values()];
  rafQueue.clear();
  for (const cb of pending) cb(0);
}

/** Count layout reads while pinning the region's reported widths. */
function countWidthReads(el: HTMLElement, scrollWidth: number, clientWidth: number) {
  const reads = { scrollWidth: 0, clientWidth: 0 };
  Object.defineProperty(el, "scrollWidth", {
    configurable: true,
    get: () => {
      reads.scrollWidth += 1;
      return scrollWidth;
    },
  });
  Object.defineProperty(el, "clientWidth", {
    configurable: true,
    get: () => {
      reads.clientWidth += 1;
      return clientWidth;
    },
  });
  return reads;
}

function renderRegion() {
  return render(() => (
    <PatternScrollRegion
      testId="test-scroll-region"
      cueTestId="test-scroll-cue"
      ariaLabel="Test results, scroll sideways"
    >
      <div class="paper-tanstack-scroll" />
    </PatternScrollRegion>
  ));
}

describe("PatternScrollRegion frame coalescing", () => {
  beforeEach(stubRaf);
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("coalesces a scroll burst into one overflow measurement per frame", async () => {
    renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    const reads = countWidthReads(region, 400, 400);

    for (let i = 0; i < 5; i += 1) fireEvent.scroll(region);
    expect(reads.scrollWidth).toBe(0);
    expect(reads.clientWidth).toBe(0);

    flushRaf();
    expect(reads.scrollWidth).toBe(1);
    expect(reads.clientWidth).toBe(1);
    await waitFor(() => expect(region).not.toHaveAttribute("role"));
  });

  test("coalesces window resize bursts into one measurement per frame", () => {
    renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    const reads = countWidthReads(region, 900, 400);

    for (let i = 0; i < 4; i += 1) fireEvent(window, new Event("resize"));
    expect(reads.scrollWidth).toBe(0);

    flushRaf();
    expect(reads.scrollWidth).toBe(1);
  });

  test("cancels the pending measurement on unmount", () => {
    const { unmount } = renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    const reads = countWidthReads(region, 400, 400);

    fireEvent.scroll(region);
    unmount();
    expect(cancelRaf).toHaveBeenCalled();
    flushRaf();
    expect(reads.scrollWidth).toBe(0);
  });

  test("falls back to a synchronous measurement without requestAnimationFrame", () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    const reads = countWidthReads(region, 400, 400);

    fireEvent.scroll(region);
    expect(reads.scrollWidth).toBe(1);
  });
});

function RovingHarness() {
  let container: HTMLDivElement | undefined;
  const roving = useRovingRowNavigation({
    container: () => container,
    rowCount: () => 500,
  });
  return (
    <div ref={(el) => (container = el)} data-testid="roving-container">
      <div class="paper-tanstack-scroll" data-testid="roving-scroller">
        <table>
          <tbody>
            <tr data-row="stock" data-row-index="0">
              <td data-testid="roving-row-cell">row</td>
            </tr>
          </tbody>
        </table>
      </div>
      <span data-testid="roving-index">{roving.index()}</span>
    </div>
  );
}

describe("useRovingRowNavigation scroll coalescing", () => {
  beforeEach(stubRaf);
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("coalesces scroll-driven row measurements into one per frame", () => {
    render(() => <RovingHarness />);
    const scroller = screen.getByTestId("roving-scroller");
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 180 });
    const row = screen.getByTestId("roving-row-cell").closest("tr")!;
    const rect = vi
      .spyOn(row, "getBoundingClientRect")
      .mockReturnValue({ height: 18 } as DOMRect);
    scroller.scrollTop = 200 * 18;

    for (let i = 0; i < 5; i += 1) fireEvent.scroll(scroller);
    expect(rect).not.toHaveBeenCalled();

    flushRaf();
    expect(rect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("roving-index")).toHaveTextContent("200");
  });

  test("cancels the pending row measurement when the table unmounts", () => {
    const { unmount } = render(() => <RovingHarness />);
    const scroller = screen.getByTestId("roving-scroller");
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 180 });
    const row = screen.getByTestId("roving-row-cell").closest("tr")!;
    const rect = vi
      .spyOn(row, "getBoundingClientRect")
      .mockReturnValue({ height: 18 } as DOMRect);

    fireEvent.scroll(scroller);
    unmount();
    expect(cancelRaf).toHaveBeenCalled();
    flushRaf();
    // The frame was cancelled, so no measurement ran after unmount.
    expect(rect).not.toHaveBeenCalled();
  });
});
