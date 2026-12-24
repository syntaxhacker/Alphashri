// @vitest-environment happy-dom
/**
 * Window probe for the All-timeframes matrix (PatternTfColumnsMatrix).
 *
 * Workload: 500 union symbols x 4 timeframe columns, every cell carrying one
 * chip. Geometry is stubbed (viewport 600px, 40px rows) because happy-dom has
 * no layout; mounted-cell counts and spacer heights are DOM facts, the timings
 * are wall-clock and env-inflated (happy-dom), kept only as a relative signal.
 *
 * Recorded before row windowing (append-only window):
 *   - first paint: 80 rows / 320 cells
 *   - after scrolling to the bottom: still S79 mounted (the end is unreachable
 *     without Show more); reaching S499 meant clicking Show more 6x and
 *     mounting 500 rows / 2000 cells
 *   - one full 4-TF refresh at full mount: ~5.4s (happy-dom)
 * After windowing:
 *   - first paint: 80 rows / 320 cells (the budget floor)
 *   - after scrolling to the bottom: S420-S499 mounted, 80 rows / 320 cells
 *   - one full 4-TF refresh at the bottom: ~0.7s (happy-dom)
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { PatternMatrixHitDTO, PatternMatrixRow } from "@/types/chartPatterns";
import { liveCellKey, type LiveHitEntry } from "@/pages/patterns/patternMatrix";
import {
  PatternTfColumnsMatrix,
  TF_COLUMNS_ROW_CAP,
  type PatternTfColumnsSection,
} from "./PatternTfColumnsMatrix";

const TFS = ["1m", "5m", "15m", "1D"];
const SYMBOLS = 500;
const VIEWPORT = 600;
const ROW_HEIGHT = 40;

function makeHit(tf: string, index: number, generation: number): PatternMatrixHitDTO {
  return {
    id: generation * 100_000 + TFS.indexOf(tf) * 1_000 + index,
    symbol: `S${index}`,
    name: `S${index} Corp`,
    timeframe: tf,
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80,
    start_date: "2026-01-01",
    end_date: "2026-02-01",
    start_price: 100,
    end_price: 110,
    bars_ago: 3,
    volume_confirmed: true,
    range_pos: null,
    to_52w_high: null,
    trigger_upper: null,
    trigger_lower: null,
    pct_to_trigger: null,
    display_status: null,
  };
}

function makeRow(index: number, generation: number): PatternMatrixRow {
  const hits = TFS.map((tf) => makeHit(tf, index, generation));
  return {
    symbol: `S${index}`,
    name: `S${index} Corp`,
    ltp: 100,
    day_change_pct: 1,
    timeframes: {},
    hits,
    best: hits[0],
    hit_count: hits.length,
  };
}

function makeSections(generation: number): PatternTfColumnsSection[] {
  return TFS.map((tf) => ({
    timeframe: tf,
    label: tf,
    loading: false,
    error: null,
    rows: Array.from({ length: SYMBOLS }, (_, index) => makeRow(index, generation)),
  }));
}

async function frames(count = 3): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
      else setTimeout(resolve, 0);
    });
  }
}

function mountedSymbols(): string[] {
  return [...document.querySelectorAll('[data-testid^="patterns-tfcol-row-"]')].map((el) =>
    el.getAttribute("data-testid")!.replace("patterns-tfcol-row-", ""),
  );
}

function mountedCells(): number {
  return document.querySelectorAll('[data-testid^="patterns-tfcell-"]').length;
}

function spacerHeight(testId: string): number {
  const row = screen.queryByTestId(testId);
  if (!row) return 0;
  return Number.parseFloat((row.querySelector("td") as HTMLElement).style.height || "0");
}

function stubGeometry(): { scrollTo: (top: number) => void } {
  const scroll = screen.getByTestId("patterns-tfcolumns-scroll");
  let top = 0;
  Object.defineProperty(scroll, "clientHeight", { configurable: true, get: () => VIEWPORT });
  Object.defineProperty(scroll, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value;
    },
  });
  return {
    scrollTo: (value: number) => {
      top = value;
      fireEvent.scroll(scroll);
    },
  };
}

function stubRowRects(): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const height = this.tagName === "TR" ? ROW_HEIGHT : 0;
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
}

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

describe("PatternTfColumnsMatrix window probe (500 symbols x 4 TFs)", () => {
  test("scrolling the matrix keeps a bounded mounted set and reaches the right end rows", async () => {
    stubRowRects();
    const [sections, setSections] = createSignal(makeSections(0));
    const started = performance.now();
    render(() => <PatternTfColumnsMatrix sections={sections()} onSelect={vi.fn()} />);
    const firstPaintMs = performance.now() - started;
    const geometry = stubGeometry();
    fireEvent.scroll(screen.getByTestId("patterns-tfcolumns-scroll"));
    await frames();

    // First paint: the mounted budget floor, nothing more.
    expect(mountedSymbols()).toHaveLength(TF_COLUMNS_ROW_CAP);
    expect(mountedCells()).toBe(TF_COLUMNS_ROW_CAP * TFS.length);
    expect(spacerHeight("patterns-tfwindow-spacer-top")).toBe(0);

    // Jump to the bottom: the same bounded set, shifted to the last rows.
    geometry.scrollTo(SYMBOLS * ROW_HEIGHT);
    await frames();
    const atEnd = mountedSymbols();
    expect(atEnd).toHaveLength(TF_COLUMNS_ROW_CAP);
    expect(atEnd[0]).toBe("S420");
    expect(atEnd[atEnd.length - 1]).toBe("S499");
    expect(mountedCells()).toBe(TF_COLUMNS_ROW_CAP * TFS.length);
    // Measured 40px rows: 420 rows above the window.
    expect(spacerHeight("patterns-tfwindow-spacer-top")).toBe(420 * ROW_HEIGHT);
    expect(spacerHeight("patterns-tfwindow-spacer-bottom")).toBe(0);

    // One full 4-TF refresh at the bottom stays cheap (timing logged, not asserted).
    const refreshAtEnd = performance.now();
    setSections(makeSections(1));
    await frames();
    const refreshAtEndMs = performance.now() - refreshAtEnd;
    // The data refresh kept the window anchored at the same rows.
    expect(mountedSymbols()[0]).toBe("S420");

    // Middle of the list: contiguous rows around the visible range.
    geometry.scrollTo(10_000);
    await frames();
    const middle = mountedSymbols();
    expect(middle[0]).toBe("S242");
    expect(middle[middle.length - 1]).toBe("S321");
    expect(middle).toContain("S250");
    expect(spacerHeight("patterns-tfwindow-spacer-top")).toBe(242 * ROW_HEIGHT);

    // Back to the top: no top spacer, first row mounted again.
    geometry.scrollTo(0);
    await frames();
    expect(mountedSymbols()[0]).toBe("S0");
    expect(spacerHeight("patterns-tfwindow-spacer-top")).toBe(0);

    console.log(
      `[tf-matrix-probe] firstPaintMs=${firstPaintMs.toFixed(1)} refreshAtEndMs=${refreshAtEndMs.toFixed(1)} ` +
        `mountedRows=${atEnd.length} mountedCells=${mountedCells()}`,
    );
  }, 60_000);

  test("a live hit still badges its cell only while that row is mounted", async () => {
    stubRowRects();
    const [now] = createSignal(Date.UTC(2026, 5, 15, 7, 30, 0));
    const liveHits: LiveHitEntry[] = [
      {
        key: liveCellKey("S450", "5m"),
        hit: makeHit("5m", 450, 0),
        at: now() - 60_000,
      },
    ];
    render(() => (
      <PatternTfColumnsMatrix
        sections={makeSections(0)}
        onSelect={vi.fn()}
        liveHits={liveHits}
        liveNow={now()}
      />
    ));
    const geometry = stubGeometry();
    fireEvent.scroll(screen.getByTestId("patterns-tfcolumns-scroll"));
    await frames();
    // S450 is far below the first window.
    expect(screen.queryByTestId("patterns-tflive-S450-5m")).toBeNull();

    geometry.scrollTo(SYMBOLS * ROW_HEIGHT);
    await frames();
    expect(screen.getByTestId("patterns-tflive-S450-5m")).toBeInTheDocument();

    geometry.scrollTo(0);
    await frames();
    expect(screen.queryByTestId("patterns-tflive-S450-5m")).toBeNull();
  }, 60_000);
});
