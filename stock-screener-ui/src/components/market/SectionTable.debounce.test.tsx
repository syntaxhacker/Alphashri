// @vitest-environment happy-dom
/**
 * rAF coalescing for SectionTable's scroll-sync layout reads: every scroll tick
 * used to force a synchronous scrollWidth/clientWidth/scrollLeft read, so a
 * burst must collapse into exactly one read of each per animation frame, use
 * the latest scroll position, and cancel a pending frame on unmount.
 *
 * The shared TanStackTable scrollport coalesces its own measure in a frame of
 * its own, so this test interposes a controlled `.paper-tanstack-scroll`
 * element that SectionTable's effect binds to first: the counted reads then
 * belong to SectionTable alone.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { SectionTable, type SectionScanRow } from "./SectionTable";
import type { SectionDefinition } from "../../state/sections/types";

const def: SectionDefinition = {
  id: "momentum-5m",
  name: "Momentum 5m",
  description: "Five-minute momentum",
  concept: "momentum_5m",
  side: "long",
  conditions: [{ metric: "change|5", op: "gt", value: 0 }],
  render: { type: "table", columns: ["symbol", "close", "change|5"] },
  refreshSec: 60,
  enabled: true,
  pinned: false,
};

const ROWS: SectionScanRow[] = [
  {
    symbol: "RELIANCE",
    name: "Reliance Industries",
    fields: { close: 2981.5, "change|5": 0.84 },
    signals: { "momentum-5m": true },
  },
  {
    symbol: "TCS",
    name: "Tata Consultancy",
    fields: { close: 4120.25, "change|5": -0.31 },
    signals: { "momentum-5m": false },
  },
];

/** One SectionTable sync reads exactly these three layout properties. */
const LAYOUT_READS_PER_MEASURE = 3;

interface QueuedFrame {
  id: number;
  cb: FrameRequestCallback;
}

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

/**
 * Mount a table whose rows arrive after a controlled viewport is interposed,
 * so SectionTable's rebind finds that viewport first. Counting getters record
 * one layout read each; `metrics` lets the test move the scroll position.
 */
async function mountCounted() {
  const [rows, setRows] = createSignal<SectionScanRow[]>([]);
  const { unmount } = render(() => <SectionTable section={def} rows={rows()} />);
  const panel = screen.getByTestId("section-panel-momentum-5m");
  const viewport = document.createElement("div");
  viewport.className = "paper-tanstack-scroll";
  panel.prepend(viewport);
  const metrics = { scrollWidth: 1000, clientWidth: 200, scrollLeft: 0 };
  const counter = { reads: 0 };
  for (const key of ["scrollWidth", "clientWidth", "scrollLeft"] as const) {
    Object.defineProperty(viewport, key, {
      configurable: true,
      get() {
        counter.reads += 1;
        return metrics[key];
      },
    });
  }
  // Empty -> rows swaps the status view for the table: the effect rebinds.
  setRows(ROWS);
  await waitFor(() =>
    expect(screen.getByTestId("section-table-edge-fade-momentum-5m")).toBeInTheDocument(),
  );
  // Drop the bind-time measurement; the assertions below count scroll frames.
  counter.reads = 0;
  return { viewport, metrics, counter, unmount };
}

afterEach(cleanup);

describe("SectionTable rAF coalescing", () => {
  test("a scroll burst measures layout exactly once in the next frame", async () => {
    const { viewport, counter } = await mountCounted();
    const raf = installManualRaf();
    try {
      fireEvent.scroll(viewport);
      fireEvent.scroll(viewport);
      fireEvent.scroll(viewport);
      // Deferred: no layout read before the frame runs.
      expect(counter.reads).toBe(0);
      expect(raf.queued()).toBe(1);

      raf.flush();
      expect(counter.reads).toBe(LAYOUT_READS_PER_MEASURE);
      // Exactly one measurement for the burst, not one per event.
      raf.flush();
      expect(counter.reads).toBe(LAYOUT_READS_PER_MEASURE);
    } finally {
      raf.restore();
    }
  });

  test("the single measurement applies the latest scroll position", async () => {
    const { viewport, metrics, counter } = await mountCounted();
    const raf = installManualRaf();
    try {
      fireEvent.scroll(viewport);
      // Moved to the very end before the frame ran: the pending read must see it.
      metrics.scrollLeft = 800;
      fireEvent.scroll(viewport);
      expect(counter.reads).toBe(0);

      raf.flush();
      expect(counter.reads).toBe(LAYOUT_READS_PER_MEASURE);
      expect(screen.queryByTestId("section-table-edge-fade-momentum-5m")).toBeNull();

      // And back to the start: the next frame restores the fade.
      metrics.scrollLeft = 0;
      fireEvent.scroll(viewport);
      raf.flush();
      expect(counter.reads).toBe(LAYOUT_READS_PER_MEASURE * 2);
      expect(screen.getByTestId("section-table-edge-fade-momentum-5m")).toBeInTheDocument();
    } finally {
      raf.restore();
    }
  });

  test("unmount cancels a pending measure frame", async () => {
    const { viewport, counter, unmount } = await mountCounted();
    const raf = installManualRaf();
    try {
      fireEvent.scroll(viewport);
      expect(raf.queued()).toBe(1);
      unmount();
      expect(raf.cafSpy).toHaveBeenCalled();
      expect(raf.queued()).toBe(0);

      raf.flush();
      expect(counter.reads).toBe(0);
    } finally {
      raf.restore();
    }
  });
});
