// @vitest-environment happy-dom
/**
 * PERF PROBE (lane 34): render cost of the Screener results area on a
 * poll/refresh tick. A poll re-parses the DTO JSON, so every row arrives as a
 * fresh object (with fresh nested objects) even when no field changed. Counts
 * real DOM commits (MutationObserver records), not wall time.
 *
 * 100 rows x the real "trending" column kit (+ selection), before → after
 * content-aware row reuse in ScreenerContent:
 *   equal refresh:  2100 → 0 records, 1800 → 0 cell rebuilds
 *   one changed row: 2100 → 21 records, 1800 → 18 cell rebuilds
 *   filter change:  1101 → 100 records, 900 → 0 cell rebuilds, 50 rows unmount
 *
 * Pinned invariants:
 * - an equal refresh writes nothing to the DOM (same array + row identities);
 * - one changed row rebuilds only that row's cells and shows the new value;
 * - a filter change still mounts/unmounts rows but retained rows keep their
 *   identity, so nothing painted inside them is rebuilt.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { ScreenerContent } from "./ScreenerContent";
import type { Stock } from "../../types";

vi.mock("../common/useTablePrefs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../common/useTablePrefs")>();
  const { createSignal } = await import("solid-js");
  const [get, set] = createSignal<Array<{ id: string; desc: boolean }>>([]);
  return {
    ...actual,
    useTablePrefs: () => ({
      prefs: () => ({ sorting: get(), order: [], hidden: [] }),
      setSorting: (next: Array<{ id: string; desc: boolean }>) => set(next),
      status: () => "ready",
      error: () => null,
      hydrated: () => true,
      setColumnPrefs: () => {},
      retry: () => {},
    }),
  };
});

vi.mock("../../state", () => ({
  selectedSymbols: [],
  toggleSymbolSelection: vi.fn(),
  clearSelectedSymbols: vi.fn(),
  setSelectedSymbols: vi.fn(),
  subscribeToSelection: vi.fn(() => () => {}),
  profileMetaById: {
    trending: {
      section_labels: { primary: "Approaching", secondary: "Touched" },
      section_descriptions: { primary: "Fresh moves", secondary: "Retests" },
      score_formula: "score",
    },
  },
}));

vi.mock("../../state/watchlistStore", () => ({
  useWatchlistStore: () => ({ bulkAdd: vi.fn(), store: { error: null, items: [] } }),
}));

/** One realistic re-parsed DTO: flat metrics plus a nested object field. */
const makeStock = (i: number, overrides: Partial<Stock> = {}): Stock => ({
  symbol: `SYM${String(i).padStart(3, "0")}`,
  score: 40 + (i % 60),
  tv_price: 100 + i * 1.25,
  upstox_price: 100 + i * 1.25,
  broker_diff: 0.05,
  high_52w: 300 + i,
  low_52w: 50 + i,
  to_52w_high: -20 - (i % 15),
  time_to_52w: { days: i % 30, confidence: i % 2 === 0 ? "HIGH" : "MED" },
  recent_return_5d: (i % 9) - 4,
  perf_w: (i % 7) - 3,
  sector: ["Energy", "Technology", "Finance", "Auto"][i % 4],
  touched_52w: i % 5 === 0,
  approach_type: i % 3 === 0 ? "fresh" : i % 3 === 1 ? "retest" : undefined,
  approach_rank: i % 3,
  day_change: (i % 11) - 5,
  rsi: 40 + (i % 40),
  volume_m: 1 + (i % 20),
  ...overrides,
});

const makeStocks = (n: number): Stock[] => Array.from({ length: n }, (_, i) => makeStock(i + 1));

interface PhaseStats {
  records: number;
  /** Cell content rebuilds: childList records landing on a `td` target. */
  cellRecords: number;
  rowsMounted: number;
  rowsUnmounted: number;
}

function startObserver(root: HTMLElement) {
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => records.push(...batch));
  observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
  return {
    async stop(): Promise<PhaseStats> {
      // MutationObserver callbacks are microtasks; Solid flushed synchronously.
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      observer.disconnect();
      let cellRecords = 0;
      let rowsMounted = 0;
      let rowsUnmounted = 0;
      for (const record of records) {
        const target = record.target as Element;
        if (record.type === "childList" && target.nodeType === 1 && target.tagName === "TD") {
          cellRecords += 1;
        }
        if (record.type !== "childList") continue;
        for (const node of Array.from(record.addedNodes)) {
          if (node instanceof Element && node.matches?.('tr[data-row="stock"]')) rowsMounted += 1;
        }
        for (const node of Array.from(record.removedNodes)) {
          if (node instanceof Element && node.matches?.('tr[data-row="stock"]')) rowsUnmounted += 1;
        }
      }
      return { records: records.length, cellRecords, rowsMounted, rowsUnmounted };
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("ScreenerContent render cost (probe)", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      // The caller assigns the return value to its frame id after the callback
      // already ran, so return 0 (idle) instead of a fake non-zero id.
      return 0;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("100 rows: equal refresh, one changed row, one filter change", async () => {
    const base = makeStocks(100);
    const [stocks, setStocks] = createSignal<Stock[]>(base);
    render(() => (
      <UIProvider>
        <ScreenerContent
          approachingStocks={stocks()}
          touchedStocks={[]}
          isLoading={false}
          error={null}
          onRefresh={() => {}}
          onSymbolClick={() => {}}
          onSymbolHover={() => {}}
          activeScreener="trending"
        />
      </UIProvider>
    ));
    const container = document.querySelector('[data-testid="screener-sections"]')!.parentElement as HTMLElement;
    await flush();
    const mountedRows = () => container.querySelectorAll('tbody tr[data-row="stock"]').length;
    expect(mountedRows()).toBe(100);

    // (a) Equal refresh: fresh DTO objects, identical content (nested field
    // included). Nothing may be written to the DOM.
    let observer = startObserver(container);
    setStocks(base.map((stock) => ({ ...stock, time_to_52w: { ...stock.time_to_52w! } })));
    const equal = await observer.stop();
    expect(equal).toMatchObject({ records: 0, cellRecords: 0, rowsMounted: 0, rowsUnmounted: 0 });

    // (b) One changed row: only that row's cells rebuild, and the new value
    // is on screen (the update is not swallowed by the reuse).
    observer = startObserver(container);
    setStocks(base.map((stock, i) => (i === 7 ? { ...stock, day_change: 42.5 } : { ...stock })));
    const oneRow = await observer.stop();
    expect(oneRow.cellRecords).toBeGreaterThan(0);
    expect(oneRow.cellRecords).toBeLessThanOrEqual(22);
    expect(oneRow.records).toBeLessThanOrEqual(30);
    expect(oneRow.rowsMounted).toBe(0);
    expect(oneRow.rowsUnmounted).toBe(0);
    expect(screen.getByTestId("stock-row-SYM008")).toHaveTextContent("42.5");

    // (c) Filter change: retained rows come back as fresh objects, half drop.
    observer = startObserver(container);
    setStocks(base.filter((_, i) => i % 2 === 0).map((stock) => ({ ...stock })));
    const filtered = await observer.stop();
    expect(filtered.cellRecords).toBe(0);
    expect(filtered.records).toBeLessThanOrEqual(120);
    expect(filtered.rowsUnmounted).toBe(50);
    expect(mountedRows()).toBe(50);
  }, 120000);
});
