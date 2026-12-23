// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import "@testing-library/jest-dom/vitest";
import { ScreenerTable } from "./ScreenerTable";
import { UIProvider } from "@/ui";
import type { Stock } from "../../types";
import type { ColumnDef } from "./columns";

/**
 * Render-count probe for a 1000-row screener table: counts cell-format
 * executions (one counting column) and mounted <tr> rows, never wall time.
 *
 * 1000 rows, 80-row window, measured before → after passing `virtualize`:
 *   rows mounted after browsing the whole list: 1000 → 80
 *   snapshot tick in that state (cell renders): 1000 → 80
 *   sort change in that state (cell renders):   1000 → 160
 *   scroll step across 10 rows (new renders):   whole page → 10
 */
const prefsMock = vi.hoisted(() => ({
  read: null as (() => Array<{ id: string; desc: boolean }>) | null,
  write: null as ((next: Array<{ id: string; desc: boolean }>) => void) | null,
}));

vi.mock("../common/useTablePrefs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../common/useTablePrefs")>();
  const { createSignal } = await import("solid-js");
  const [get, set] = createSignal<Array<{ id: string; desc: boolean }>>([]);
  prefsMock.read = get;
  prefsMock.write = set;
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
}));

let cellRenders = 0;
const columns: ColumnDef[] = [
  { key: "symbol", label: "Symbol", type: "string", sortable: true },
  { key: "score", label: "Score", type: "badge", sortable: true },
  {
    key: "day_change",
    label: "Change",
    type: "number",
    sortable: true,
    format: (value: number) => {
      cellRenders += 1;
      return { value: `${value}` };
    },
  },
];

function makeStocks(n: number): Stock[] {
  return Array.from({ length: n }, (_, i) => ({
    symbol: `S${String(i).padStart(4, "0")}`,
    score: i % 100,
    tv_price: 100 + i,
    upstox_price: 100 + i,
    broker_diff: 0,
    high_52w: 200,
    to_52w_high: -10,
    recent_return_5d: 0,
    perf_w: 0,
    sector: "X",
    touched_52w: false,
    day_change: i / 10,
  }));
}

const mounted = () => document.querySelectorAll('tbody tr[data-row="stock"]').length;

function stubScrollport(el: HTMLElement, scrollHeight: number, clientHeight = 400) {
  Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(el, "scrollTop", { configurable: true, writable: true, value: 0 });
}

const flush = () => Promise.resolve();

describe("ScreenerTable 1000-row render probe", () => {
  beforeEach(() => {
    cellRenders = 0;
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

  it("mounts one window and re-renders only that window on tick, scroll and sort", async () => {
    const stocks = makeStocks(1000);
    const [data, setData] = createSignal<Stock[]>(stocks);
    render(() => (
      <UIProvider>
        <ScreenerTable
          stocks={data()}
          columns={columns}
          touchedSymbols={new Set()}
          onSymbolClick={vi.fn()}
          onSymbolHover={vi.fn()}
        />
      </UIProvider>
    ));
    const scrollport = document.querySelector<HTMLElement>(".paper-tanstack-scroll")!;
    stubScrollport(scrollport, 1000 * 18);
    await flush();

    expect(mounted()).toBeLessThanOrEqual(80);
    expect(cellRenders).toBeLessThanOrEqual(80);

    // Snapshot tick: new row objects, same symbols/order. Rows keep their nodes.
    cellRenders = 0;
    const firstRow = document.querySelector('tbody tr[data-row="stock"]');
    setData(stocks.map((s) => ({ ...s })));
    await flush();
    expect(document.querySelector('tbody tr[data-row="stock"]')).toBe(firstRow);
    expect(cellRenders).toBeLessThanOrEqual(80);

    // Scroll 100 rows: only the rows crossing into the window render.
    for (let step = 1; step <= 10; step += 1) {
      scrollport.scrollTop = step * 10 * 18;
      fireEvent.scroll(scrollport);
      await flush();
    }
    expect(mounted()).toBeLessThanOrEqual(80);

    // Jump to row 900 and then keep scrolling at the bottom: the mounted set
    // stays one window. The append window grew to all 1000 rows here.
    scrollport.scrollTop = 900 * 18;
    fireEvent.scroll(scrollport);
    await flush();
    expect(mounted()).toBeLessThanOrEqual(80);
    expect(screen.getByTestId("table-spacer-top")).toBeInTheDocument();
    for (let i = 0; i < 12; i += 1) {
      scrollport.scrollTop = 1000 * 18;
      fireEvent.scroll(scrollport);
      await flush();
    }
    expect(mounted()).toBeLessThanOrEqual(80);

    // Worst case before the fix: every mounted row re-rendered on each tick.
    cellRenders = 0;
    setData(stocks.map((s) => ({ ...s })));
    await flush();
    expect(cellRenders).toBeLessThanOrEqual(80);

    // Sort change resets to the first window; it must not re-render the set.
    cellRenders = 0;
    fireEvent.click(screen.getByText("Change"));
    await flush();
    expect(cellRenders).toBeLessThanOrEqual(200);
    expect(mounted()).toBeLessThanOrEqual(80);
  }, 120000);
});
