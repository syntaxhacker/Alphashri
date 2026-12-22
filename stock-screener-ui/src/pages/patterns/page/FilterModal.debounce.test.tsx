// @vitest-environment happy-dom
/**
 * FilterModal scroll-cue sync: scroll is a high-frequency event stream and
 * each sync forces a synchronous layout read (scrollHeight/clientHeight/
 * scrollTop), so bursts must coalesce into one read per animation frame, use
 * the latest scroll position, and cancel a pending frame on unmount.
 */
import "@testing-library/jest-dom/vitest";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import { FILTER_MODAL_EDGE_FADE_CLASS, FilterModal, type FilterModalModel } from "./FilterModal";

// The real @/ui primitives are used here: the shared test double's Box does not
// forward the `ref` the modal measures its scrollport with.

function makeModel(): FilterModalModel {
  const [filtersOpen] = createSignal(true);
  return {
    filtersOpen,
    setFiltersOpen: vi.fn(),
    draftDirty: () => false,
    patterns: () => [],
    filteredLatest: () => [],
    displaySummary: () => null,
    draftFilters: () => ({ ...DEFAULT_PATTERN_FILTERS }),
    setDraftFilter: vi.fn(),
    resetDraft: vi.fn(),
    applyDraftPreset: vi.fn(),
    patternImages: () => ({}),
    scanReplay: vi.fn(),
    draftChipCount: () => 0,
    activeFilterCount: () => 0,
    cancelDraft: vi.fn(),
    applyDraft: vi.fn(),
  } as unknown as FilterModalModel;
}

function setScrollMetrics(
  el: HTMLElement,
  metrics: { scrollHeight: number; clientHeight: number; scrollTop?: number },
) {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: metrics.scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: metrics.clientHeight });
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    writable: true,
    value: metrics.scrollTop ?? 0,
  });
}

interface QueuedFrame {
  id: number;
  cb: FrameRequestCallback;
}

/** Replace rAF with a manual queue AFTER mount, so only the handlers under test feed it. */
function installManualRaf() {
  let frames: QueuedFrame[] = [];
  let nextId = 1;
  const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    const id = nextId++;
    frames.push({ id, cb });
    return id;
  });
  const cafSpy = vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation((id) => {
    frames = frames.filter((frame) => frame.id !== id);
  });
  const flush = () => {
    const pending = frames;
    frames = [];
    for (const frame of pending) frame.cb(0);
  };
  const restore = () => {
    rafSpy.mockRestore();
    cafSpy.mockRestore();
  };
  return { queued: () => frames.length, flush, restore, cafSpy };
}

/** Let the mount-time cue frame run before swapping in the manual queue. */
function nextRealFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

async function renderModal() {
  const view = render(() => <FilterModal model={makeModel()} />);
  await nextRealFrame();
  const scroll = screen.getByTestId("patterns-filter-modal-scroll") as HTMLDivElement;
  return { ...view, scroll };
}

afterEach(cleanup);

describe("FilterModal scroll cue rAF coalescing", () => {
  test("a burst of scroll events measures once, in the next frame, and defers the cue", async () => {
    const { scroll } = await renderModal();
    const raf = installManualRaf();
    try {
      setScrollMetrics(scroll, { scrollHeight: 1000, clientHeight: 200, scrollTop: 0 });
      fireEvent.scroll(scroll);
      fireEvent.scroll(scroll);
      fireEvent.scroll(scroll);

      expect(raf.queued()).toBe(1);
      // Deferred: no layout read (and no cue) until the frame runs.
      expect(screen.getByTestId("patterns-filter-modal-scroll-cue")).toHaveClass("hidden");

      raf.flush();
      const cue = screen.getByTestId("patterns-filter-modal-scroll-cue");
      expect(cue).not.toHaveClass("hidden");
      expect(cue).toHaveAttribute("aria-hidden", "false");
      // At the top there is nothing above the fold to fade.
      expect(screen.getByTestId("patterns-filter-modal-top-fade")).toHaveClass("hidden");
    } finally {
      raf.restore();
    }
  });

  test("the coalesced read tracks the latest scroll position", async () => {
    const { scroll } = await renderModal();
    const raf = installManualRaf();
    try {
      setScrollMetrics(scroll, { scrollHeight: 1000, clientHeight: 200, scrollTop: 0 });
      fireEvent.scroll(scroll);
      raf.flush();
      expect(screen.getByTestId("patterns-filter-modal-scroll-cue")).not.toHaveClass("hidden");

      // Scrolled to the end before the queued frame runs: the frame must see
      // the latest position, not the one captured by the first event.
      setScrollMetrics(scroll, { scrollHeight: 1000, clientHeight: 200, scrollTop: 900 });
      fireEvent.scroll(scroll);
      fireEvent.scroll(scroll);
      expect(raf.queued()).toBe(1);
      raf.flush();

      expect(screen.getByTestId("patterns-filter-modal-scroll-cue")).toHaveClass("hidden");
      expect(screen.getByTestId("patterns-filter-modal-top-fade")).toHaveClass(
        FILTER_MODAL_EDGE_FADE_CLASS,
      );
    } finally {
      raf.restore();
    }
  });

  test("unmount cancels a pending cue frame", async () => {
    const { scroll, unmount } = await renderModal();
    const raf = installManualRaf();
    try {
      setScrollMetrics(scroll, { scrollHeight: 1000, clientHeight: 200, scrollTop: 0 });
      fireEvent.scroll(scroll);
      expect(raf.queued()).toBe(1);

      unmount();
      expect(raf.cafSpy).toHaveBeenCalled();
      expect(raf.queued()).toBe(0);
    } finally {
      raf.restore();
    }
  });
});
