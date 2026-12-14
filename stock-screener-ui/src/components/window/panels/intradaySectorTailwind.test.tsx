// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import type { Accessor } from "solid-js";
import { RouterContext } from "@solidjs/router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/ui";
import type {
  PatternHitDTO,
  PatternMatrixResponse,
  PatternMatrixRow,
} from "@/types/chartPatterns";
import type { MarketRow } from "@/types/marketScreener";
import type { PatternMatrixSectionState } from "@/pages/patterns/patternMatrix";
import type { DockPanelContext } from "../../dock/types";
import { buildIntradayMatrixData, type IntradayTf } from "./intradayMatrix";

const fetchPatternMatrix = vi.hoisted(() => vi.fn());
vi.mock("@/api/chartPatterns", () => ({
  fetchPatternMatrix: (...args: unknown[]) => fetchPatternMatrix(...args),
}));

const ctl = vi.hoisted(() => ({
  setRows: null as unknown as (rows: MarketRow[]) => void,
  setHubError: null as unknown as (error: Error | null) => void,
  refresh: vi.fn(),
  dockOpen: vi.fn(),
  triggerScan: vi.fn(),
  pollJob: vi.fn(),
}));

vi.mock("@/state/chartPatterns", () => ({
  triggerScan: ctl.triggerScan,
  getChartPatternsState: () => ({ error: null, job: null }),
  pollJob: ctl.pollJob,
}));

vi.mock("./marketSnapshotHub", async () => {
  const { createSignal } = await import("solid-js");
  const [rows, setRows] = createSignal<MarketRow[]>([]);
  const [hubError, setHubError] = createSignal<Error | null>(null);
  ctl.setRows = setRows;
  ctl.setHubError = setHubError;
  const hook = {
    snapshot: () => null,
    rows,
    total: () => rows().length,
    updateMode: () => null,
    asOf: () => null,
    isLoading: () => false,
    error: hubError,
    refresh: ctl.refresh,
    lastUpdated: () => null,
    stale: () => false,
    ageSec: () => null,
    warming: () => false,
    snapshotVersion: () => null,
    applyExternalFrame: vi.fn(() => true),
  };
  const entry = { hook, refs: 1, dispose: () => {} };
  return {
    acquireMarketSnapshot: () => entry,
    releaseMarketSnapshot: () => {},
    __resetMarketSnapshotHub: () => {},
  };
});

vi.mock("../../common/symbolDockContext", () => ({
  useSymbolDock: () => ({
    open: ctl.dockOpen,
    preview: vi.fn(),
    endPreview: vi.fn(),
    close: vi.fn(),
    pinned: false,
    setOutlet: vi.fn(),
  }),
}));

// Force the panel module (and its hoisted mocks) to initialise first.
await import("./intradaySectorTailwind");
const { INTRADAY_TAILWIND_PANEL, intradaySectorRows } =
  await import("./intradaySectorTailwind");
const { __resetIntradayMatrixCacheForTests, INTRADAY_SCAN_ERROR_COPY } =
  await import("./useIntradayMatrix");

function makeHit(over: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "AAA",
    name: "AAA Ltd",
    timeframe: "5m",
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "forming",
    quality: "strong",
    confidence: 82,
    start_date: "2026-12-12T09:30:00+05:30",
    end_date: "2026-12-12T10:00:00+05:30",
    start_price: 98,
    end_price: 102,
    bars_ago: 2,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...over,
  } as PatternHitDTO;
}

// `Confidence` is irrelevant to the tailwind calc; only symbol, the TF cell
// and `day_change_pct` feed the merged pool.
function matrixRow(
  symbol: string,
  tf: IntradayTf,
  rowOver: Partial<PatternMatrixRow> = {},
): PatternMatrixRow {
  const hit = makeHit({ id: tf === "5m" ? 11 : 12, symbol, timeframe: tf });
  return {
    symbol,
    name: `${symbol} Ltd`,
    ltp: 100,
    day_change_pct: 1,
    timeframes: {
      [tf]: {
        direction: hit.direction,
        status: hit.status,
        count: 1,
        confidence: hit.confidence,
        patterns: [hit.pattern_id],
        best_id: hit.id,
      },
    },
    hits: [hit],
    best: hit,
    hit_count: 1,
    ...rowOver,
  } as PatternMatrixRow;
}

function sectionFor(
  tf: IntradayTf,
  rows: PatternMatrixRow[],
  extra: Partial<PatternMatrixResponse> = {},
): PatternMatrixSectionState {
  return {
    timeframe: tf,
    loading: false,
    error: null,
    data: {
      universe: "nifty500",
      timeframes: [tf],
      rows,
      data_through: "2026-12-12T10:00:00+05:30",
      ...extra,
    } as PatternMatrixResponse,
  };
}

function snapshotRow(symbol: string, over: Partial<MarketRow> = {}): MarketRow {
  return {
    symbol,
    name: `${symbol} Snapshot Ltd`,
    sector: "Energy",
    exchange: "NSE",
    close: 100,
    change: 99,
    ...over,
  } as MarketRow;
}

function poolData(
  rows5m: PatternMatrixRow[],
  rows15m: PatternMatrixRow[],
  snapshotRows: MarketRow[],
) {
  return buildIntradayMatrixData({
    universe: "nifty500",
    sections: [sectionFor("5m", rows5m), sectionFor("15m", rows15m)],
    snapshotRows,
  });
}

const cellOf = (rows: ReturnType<typeof intradaySectorRows>, sector: string) =>
  rows.find((row) => row.sector === sector)?.cells[0];

describe("intradaySectorRows — pure hit-based medians (spec §4)", () => {
  it("median of an odd finite count is the middle value; row n counts all sector hits", () => {
    const data = poolData(
      [
        matrixRow("AAA", "5m", { day_change_pct: -1 }),
        matrixRow("AAB", "5m", { day_change_pct: 2 }),
        matrixRow("AAC", "5m", { day_change_pct: 9 }),
      ],
      [],
      [snapshotRow("AAA"), snapshotRow("AAB"), snapshotRow("AAC")],
    );
    const rows = intradaySectorRows(data);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sector: "Energy", n: 3 });
    expect(cellOf(rows, "Energy")).toEqual({ period: "1D", median: 2, n: 3 });
  });

  it("median of an even finite count averages the two middles", () => {
    const data = poolData(
      [
        matrixRow("AAA", "5m", { day_change_pct: 0 }),
        matrixRow("AAB", "5m", { day_change_pct: 2 }),
        matrixRow("AAC", "5m", { day_change_pct: 4 }),
        matrixRow("AAD", "5m", { day_change_pct: 10 }),
      ],
      [],
      ["AAA", "AAB", "AAC", "AAD"].map((s) => snapshotRow(s)),
    );
    expect(cellOf(intradaySectorRows(data), "Energy")).toEqual({
      period: "1D",
      median: 3,
      n: 4,
    });
  });

  it("matrix day_change_pct wins over snapshot change; snapshot change is the fallback", () => {
    const data = poolData(
      [
        // Matrix +8 must beat snapshot +99; second symbol falls back to snapshot +2.
        matrixRow("AAA", "5m", { day_change_pct: 8 }),
        matrixRow("AAB", "5m", { day_change_pct: null }),
      ],
      [],
      [snapshotRow("AAA", { change: 99 }), snapshotRow("AAB", { change: 2 })],
    );
    // Values [8, 2] -> median 5 (not [99, 2] -> 50.5, not [8, 99] -> 53.5).
    expect(cellOf(intradaySectorRows(data), "Energy")?.median).toBe(5);
  });

  it("null/non-finite day changes fail closed: excluded from the median, still counted in row n", () => {
    const data = poolData(
      [
        matrixRow("AAA", "5m", { day_change_pct: 4 }),
        matrixRow("AAB", "5m", { day_change_pct: null }),
        matrixRow("AAC", "5m", { day_change_pct: Number.NaN }),
      ],
      [],
      [
        snapshotRow("AAA", { change: null }),
        snapshotRow("AAB", { change: null }),
        snapshotRow("AAC", { change: Number.NaN }),
      ],
    );
    const rows = intradaySectorRows(data);
    expect(rows[0]).toMatchObject({ sector: "Energy", n: 3 });
    expect(cellOf(rows, "Energy")).toEqual({ period: "1D", median: 4, n: 1 });
  });

  it("a sector whose hits are all non-finite keeps an honest null cell (n=0) and sorts last", () => {
    const data = poolData(
      [
        matrixRow("AAA", "5m", { day_change_pct: 5 }),
        matrixRow("BBB", "5m", { day_change_pct: null }),
      ],
      [],
      [
        snapshotRow("AAA", { sector: "Energy" }),
        snapshotRow("BBB", { sector: "Banks", change: null }),
      ],
    );
    const rows = intradaySectorRows(data);
    expect(rows.map((r) => r.sector)).toEqual(["Energy", "Banks"]);
    expect(cellOf(rows, "Banks")).toEqual({ period: "1D", median: null, n: 0 });
    expect(rows.find((r) => r.sector === "Banks")?.n).toBe(1);
  });

  it("sectors backed by fewer than three finite names are retained (matrix fades them), not dropped", () => {
    const data = poolData(
      [
        matrixRow("AAA", "5m", { day_change_pct: 7 }),
        matrixRow("BBB", "5m", { day_change_pct: 1 }),
        matrixRow("BBC", "5m", { day_change_pct: 3 }),
      ],
      [],
      [
        snapshotRow("AAA", { sector: "Energy" }),
        snapshotRow("BBB", { sector: "Banks" }),
        snapshotRow("BBC", { sector: "Banks" }),
      ],
    );
    const rows = intradaySectorRows(data);
    expect(cellOf(rows, "Energy")).toEqual({ period: "1D", median: 7, n: 1 });
    expect(cellOf(rows, "Banks")).toEqual({ period: "1D", median: 2, n: 2 });
  });

  it("blank/null sectors and snapshot misses drop the symbol entirely (no sector in the matrix payload)", () => {
    const data = poolData(
      [
        matrixRow("AAA", "5m", { day_change_pct: 5 }),
        matrixRow("BBB", "5m", { day_change_pct: 5 }),
        matrixRow("CCC", "5m", { day_change_pct: 5 }),
        matrixRow("DDD", "5m", { day_change_pct: 5 }),
      ],
      [],
      [
        snapshotRow("AAA", { sector: "  Energy  " }),
        snapshotRow("BBB", { sector: "   " }),
        snapshotRow("CCC", { sector: null }),
        // DDD has no snapshot row at all.
      ],
    );
    const rows = intradaySectorRows(data);
    expect(rows.map((r) => r.sector)).toEqual(["Energy"]);
    expect(rows[0]?.n).toBe(1);
  });

  it("the same symbol in both TFs contributes one value (pool is deduped by symbol)", () => {
    const data = poolData(
      [matrixRow("AAA", "5m", { day_change_pct: 4 })],
      [matrixRow("AAA", "15m", { day_change_pct: 40 })],
      [snapshotRow("AAA")],
    );
    const rows = intradaySectorRows(data);
    expect(rows[0]?.n).toBe(1);
    // 5m row is the pool's day_change_pct source (Lane A 5m-first).
    expect(cellOf(rows, "Energy")?.median).toBe(4);
  });

  it("sorts median desc with sector-name tie-break", () => {
    const data = poolData(
      [
        matrixRow("AAA", "5m", { day_change_pct: 2 }),
        matrixRow("BBB", "5m", { day_change_pct: 9 }),
        matrixRow("CCC", "5m", { day_change_pct: 2 }),
        matrixRow("DDD", "5m", { day_change_pct: -3 }),
      ],
      [],
      [
        snapshotRow("AAA", { sector: "Zeta" }),
        snapshotRow("BBB", { sector: "Mid" }),
        snapshotRow("CCC", { sector: "Alpha" }),
        snapshotRow("DDD", { sector: "Low" }),
      ],
    );
    expect(intradaySectorRows(data).map((r) => r.sector)).toEqual([
      "Mid",
      "Alpha",
      "Zeta",
      "Low",
    ]);
  });

  it("accepts a bare merged-symbol pool plus an explicit snapshotRows join", () => {
    const data = poolData([matrixRow("AAA", "5m", { day_change_pct: 6 })], [], []);
    expect(intradaySectorRows(data.symbols)).toEqual([]);
    const rows = intradaySectorRows(data.symbols, [snapshotRow("AAA")]);
    expect(cellOf(rows, "Energy")).toEqual({ period: "1D", median: 6, n: 1 });
    const byMap = intradaySectorRows(
      data.symbols,
      new Map([["AAA", snapshotRow("AAA")]]),
    );
    expect(cellOf(byMap, "Energy")?.median).toBe(6);
  });

  it("empty pool yields no rows", () => {
    expect(intradaySectorRows(poolData([], [], []))).toEqual([]);
    expect(intradaySectorRows([])).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

function payloadFor(
  tf: IntradayTf,
  rows: PatternMatrixRow[],
  extra: Record<string, unknown> = {},
): PatternMatrixResponse {
  return {
    universe: "nifty500",
    timeframes: [tf],
    rows,
    data_through: "2026-12-12T10:00:00+05:30",
    ...extra,
  } as PatternMatrixResponse;
}

function mockPerTf(overrides: Record<string, () => Promise<PatternMatrixResponse>> = {}) {
  fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) => {
    const tf = (opts?.timeframes?.[0] ?? "") as IntradayTf;
    const override = overrides[tf];
    return override ? override() : Promise.resolve(payloadFor(tf, []));
  });
}

// Energy hits at +1/+3/+10 (median +3, n=3); Banks hits at +2/+6 (median +4,
// n=2 -> faded cell). Snapshot changes are +99 throughout: the matrix-first
// resolution must win in the rendered medians.
function mockReadySectors() {
  mockPerTf({
    "5m": () =>
      Promise.resolve(
        payloadFor("5m", [
          matrixRow("AAA", "5m", { day_change_pct: 1 }),
          matrixRow("AAB", "5m", { day_change_pct: 3 }),
          matrixRow("AAC", "5m", { day_change_pct: 10 }),
          matrixRow("BBA", "5m", { day_change_pct: 2 }),
          matrixRow("BBB", "5m", { day_change_pct: 6 }),
        ]),
      ),
    "15m": () => Promise.resolve(payloadFor("15m", [])),
  });
  ctl.setRows([
    snapshotRow("AAA", { sector: "Energy" }),
    snapshotRow("AAB", { sector: "Energy" }),
    snapshotRow("AAC", { sector: "Energy" }),
    snapshotRow("BBA", { sector: "Banks" }),
    snapshotRow("BBB", { sector: "Banks" }),
  ]);
}

/** Matrix refetches that stay pending until the test settles them. */
function deferredMatrixGate() {
  const pending: Array<{
    tf: IntradayTf;
    resolve: (value: PatternMatrixResponse) => void;
  }> = [];
  fetchPatternMatrix.mockImplementation((_u: string, opts: { timeframes?: string[] }) => {
    const tf = (opts?.timeframes?.[0] ?? "5m") as IntradayTf;
    return new Promise<PatternMatrixResponse>((resolve) => {
      pending.push({ tf, resolve });
    });
  });
  return {
    pending,
    resolveAll(rowsFor: (tf: IntradayTf) => PatternMatrixRow[] = () => []) {
      for (const entry of pending.splice(0)) entry.resolve(payloadFor(entry.tf, rowsFor(entry.tf)));
    },
  };
}

/** Scan triggers that stay pending until the test settles them. */
function deferredScanGate() {
  const pending: Array<{
    resolve: (value: void | PromiseLike<void>) => void;
    reject: (reason?: unknown) => void;
  }> = [];
  ctl.triggerScan.mockImplementation(
    () =>
      new Promise<void>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  );
  return {
    pending,
    rejectAll(reason: unknown) {
      for (const entry of pending.splice(0)) entry.reject(reason);
    },
  };
}

const CTX: Accessor<DockPanelContext> = () => ({ market: "india" });

function renderPanel(ctx: Accessor<DockPanelContext> = CTX) {
  return render(() => (
    <UIProvider>
      {INTRADAY_TAILWIND_PANEL.mount(ctx, { data: () => undefined, commands: {} })}
    </UIProvider>
  ));
}

// RouterContext.Provider + navigatorFactory mock — the SectorTable drill
// test pattern; satisfies the wrapper's Router guard without a real <Router>.
function renderPanelWithNavigate(navigate: (to: string) => void) {
  return render(() => (
    <RouterContext.Provider value={{ navigatorFactory: () => navigate } as never}>
      <UIProvider>
        {INTRADAY_TAILWIND_PANEL.mount(CTX, { data: () => undefined, commands: {} })}
      </UIProvider>
    </RouterContext.Provider>
  ));
}

const rowOrder = () =>
  screen
    .getAllByTestId(/^intraday-sector-tailwind-row-/)
    .map((el) => el.getAttribute("data-testid"));

beforeEach(() => {
  fetchPatternMatrix.mockReset();
  ctl.triggerScan.mockReset();
  ctl.triggerScan.mockResolvedValue(undefined);
  ctl.pollJob.mockReset();
  ctl.pollJob.mockResolvedValue(undefined);
  __resetIntradayMatrixCacheForTests();
  ctl.setRows([]);
  ctl.setHubError(null);
  ctl.refresh.mockClear();
  ctl.dockOpen.mockClear();
});

afterEach(() => cleanup());

describe("sector.intradaytailwind — registration shape", () => {
  it("resolves with the shipped id/page/title/size/requires (registry wiring is Lane E)", () => {
    expect(INTRADAY_TAILWIND_PANEL.id).toBe("sector.intradaytailwind");
    expect(INTRADAY_TAILWIND_PANEL.page).toBe("sector");
    expect(INTRADAY_TAILWIND_PANEL.title).toBe("INTRADAY SECTOR TAILWIND");
    expect(INTRADAY_TAILWIND_PANEL.size).toBe(1);
    expect(INTRADAY_TAILWIND_PANEL.minWidth).toBe(360);
    expect(INTRADAY_TAILWIND_PANEL.singleton).toBe(false);
    expect(INTRADAY_TAILWIND_PANEL.requires).toEqual([]);
  });
});

describe("sector.intradaytailwind — ready state", () => {
  it("renders hit-median sectors desc, counter, footer, and no quadrant chips", async () => {
    mockReadySectors();
    renderPanel();

    expect(await screen.findByTestId("intraday-sector-tailwind-value-banks-1D")).toHaveTextContent(
      "+4.00%",
    );
    // Populated state: no inline scan trigger.
    expect(screen.queryByTestId("intraday-sector-tailwind-scan-now")).not.toBeInTheDocument();
    expect(screen.getByTestId("intraday-sector-tailwind-value-energy-1D")).toHaveTextContent(
      "+3.00%",
    );
    expect(rowOrder()).toEqual([
      "intraday-sector-tailwind-row-banks",
      "intraday-sector-tailwind-row-energy",
    ]);

    // Single spec column: label "Hit med", period id 1D in the head testid.
    expect(screen.getByTestId("intraday-sector-tailwind-head-1D")).toHaveTextContent("Hit med");

    // Counter + footer copy (spec §4); no rotation quadrant surface at all.
    expect(screen.getByTestId("intraday-sector-tailwind-count")).toHaveTextContent(
      "2 sectors · 5 hit stocks",
    );
    expect(screen.getByTestId("intraday-sector-tailwind-note-text")).toHaveTextContent(
      "median day change among symbols with 5m/15m hits · n = hit names · colour scaled per column",
    );
    expect(screen.queryAllByTestId(/^intraday-sector-tailwind-chip-/)).toHaveLength(0);
    expect(screen.getByTestId("intraday-sector-tailwind-panel")).not.toHaveTextContent("LEADING");

    // <3 finite names fade (inherited matrix behaviour), >=3 do not.
    expect(screen.getByTestId("intraday-sector-tailwind-cell-banks-1D")).toHaveAttribute(
      "data-faded",
      "true",
    );
    expect(screen.getByTestId("intraday-sector-tailwind-cell-energy-1D")).not.toHaveAttribute(
      "data-faded",
    );
    expect(screen.getByTestId("intraday-sector-tailwind-cell-energy-1D")).toHaveAttribute(
      "data-n",
      "3",
    );
  });

  it("renders the panel title zero times in the body — the window chrome (spec title) is the single title", async () => {
    mockReadySectors();
    renderPanel();
    await screen.findByTestId("intraday-sector-tailwind-row-energy");

    // Bare panel renders have no window chrome, so the body must carry no
    // title leaf at all; the chrome renders INTRADAY_TAILWIND_PANEL.title once.
    const titleLeaves = screen.queryAllByText(
      (_content, el) =>
        !!el &&
        el.childElementCount === 0 &&
        (el.textContent ?? "").trim().toLowerCase() === "intraday sector tailwind",
    );
    expect(titleLeaves).toHaveLength(0);
    expect(INTRADAY_TAILWIND_PANEL.title).toBe("INTRADAY SECTOR TAILWIND");
    // Counter/footer survive the title removal (spec §4).
    expect(screen.getByTestId("intraday-sector-tailwind-count")).toBeInTheDocument();
    expect(screen.getByTestId("intraday-sector-tailwind-note-text")).toBeInTheDocument();
  });

  it("header sort toggles desc -> asc -> desc with aria-sort flip (spec §13 T2)", async () => {
    mockReadySectors();
    renderPanel();
    await screen.findByTestId("intraday-sector-tailwind-row-energy");

    const head = screen.getByTestId("intraday-sector-tailwind-head-1D");
    expect(head).toHaveAttribute("data-sort-direction", "desc");
    expect(head.parentElement).toHaveAttribute("aria-sort", "descending");

    fireEvent.click(head);
    await waitFor(() => expect(rowOrder()).toEqual([
      "intraday-sector-tailwind-row-energy",
      "intraday-sector-tailwind-row-banks",
    ]));
    expect(head).toHaveAttribute("data-sort-direction", "asc");
    expect(head.parentElement).toHaveAttribute("aria-sort", "ascending");

    fireEvent.click(head);
    await waitFor(() => expect(rowOrder()).toEqual([
      "intraday-sector-tailwind-row-banks",
      "intraday-sector-tailwind-row-energy",
    ]));
    expect(head).toHaveAttribute("data-sort-direction", "desc");
  });

  it("row click (and Enter) navigates to the market screener seeded with the sector; dock never opens", async () => {
    mockReadySectors();
    const navigate = vi.fn();
    renderPanelWithNavigate(navigate);
    const row = await screen.findByTestId("intraday-sector-tailwind-row-energy");
    const cell = screen.getByTestId("intraday-sector-tailwind-cell-energy-1D");

    expect(row.tagName).toBe("BUTTON");
    // Interactive rows drop the inert role=img cell semantics.
    expect(cell).not.toHaveAttribute("role");

    fireEvent.click(row);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("/screener/market?sector=Energy");

    fireEvent.keyDown(row, { key: "Enter" });
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenLastCalledWith("/screener/market?sector=Energy");
    expect(ctl.dockOpen).not.toHaveBeenCalled();
  });

  it("rows stay inert divs with role=img cells outside a Router (stories/bare renders)", async () => {
    mockReadySectors();
    renderPanel();
    const row = await screen.findByTestId("intraday-sector-tailwind-row-energy");
    const cell = screen.getByTestId("intraday-sector-tailwind-cell-energy-1D");

    expect(row.tagName).toBe("DIV");
    expect(cell).toHaveAttribute("role", "img");
    expect(cell.getAttribute("title")).toContain("Energy");
    expect(cell.getAttribute("title")).toContain("n 3");

    fireEvent.click(row);
    fireEvent.click(cell);
    expect(ctl.dockOpen).not.toHaveBeenCalled();
    expect(screen.getByTestId("intraday-sector-tailwind")).toBeInTheDocument();
  });

  it("refresh refetches both TFs through the shared cache and force-refreshes the snapshot hub", async () => {
    mockReadySectors();
    renderPanel();
    await screen.findByTestId("intraday-sector-tailwind-row-energy");

    const refreshBtn = screen.getByTestId("intraday-sector-tailwind-refresh");
    expect(refreshBtn.querySelector("svg")).not.toBeNull();
    expect(refreshBtn.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(refreshBtn).not.toHaveTextContent("⟳");
    expect(refreshBtn.textContent?.trim()).toBe("");

    const before = fetchPatternMatrix.mock.calls.length;
    // Clear the just-loaded unstamped entry so the refresh refetches instead
    // of being answered inside the matrix cache's 5s grace window.
    __resetIntradayMatrixCacheForTests();
    fireEvent.click(refreshBtn);
    await waitFor(() => {
      expect(fetchPatternMatrix.mock.calls.length).toBeGreaterThan(before);
    });
    expect(ctl.refresh).toHaveBeenCalledWith(true);
  });
});

describe("sector.intradaytailwind — partial / error / loading / empty states", () => {
  it("one TF down renders from the surviving TF with a section banner (not the panel error)", async () => {
    mockPerTf({
      "5m": () => Promise.reject(new Error("5m down")),
      "15m": () =>
        Promise.resolve(
          payloadFor("15m", [matrixRow("AAA", "15m", { day_change_pct: 3 })]),
        ),
    });
    ctl.setRows([snapshotRow("AAA", { sector: "Energy" })]);
    renderPanel();

    expect(await screen.findByTestId("intraday-sector-tailwind-value-energy-1D")).toHaveTextContent(
      "+3.00%",
    );
    expect(screen.getByTestId("intraday-sector-tailwind-section-error-5m")).toHaveTextContent(
      "5m unavailable — 5m down",
    );
    expect(screen.queryByTestId("intraday-sector-tailwind-error")).not.toBeInTheDocument();
  });

  it("both TFs failing shows the panel error and Retry refetches", async () => {
    mockPerTf({
      "5m": () => Promise.reject(new Error("5m down")),
      "15m": () => Promise.reject(new Error("15m down")),
    });
    renderPanel();

    expect(await screen.findByTestId("intraday-sector-tailwind-error")).toHaveTextContent(
      "Intraday sector tailwind unavailable",
    );
    expect(screen.getByTestId("intraday-sector-tailwind-error")).toHaveTextContent("5m down");
    expect(screen.getByTestId("intraday-sector-tailwind-error")).toHaveTextContent("15m down");
    const before = fetchPatternMatrix.mock.calls.length;
    fireEvent.click(screen.getByTestId("intraday-sector-tailwind-error-retry"));
    await waitFor(() => {
      expect(fetchPatternMatrix.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it("loading renders while the matrix is pending with no rows yet", async () => {
    mockPerTf({
      "5m": () => new Promise<PatternMatrixResponse>(() => {}),
      "15m": () => new Promise<PatternMatrixResponse>(() => {}),
    });
    renderPanel();
    expect(await screen.findByTestId("intraday-sector-tailwind-loading")).toHaveTextContent(
      "Loading intraday sector tailwind…",
    );
    expect(screen.queryByTestId("intraday-sector-tailwind")).not.toBeInTheDocument();
  });

  it("zero hits shows the shared scan-needed copy and a refresh that refetches", async () => {
    mockPerTf();
    renderPanel();
    expect(await screen.findByTestId("intraday-sector-tailwind-empty")).toHaveTextContent(
      "No 5m/15m pattern hits stored for NIFTY 500 yet.",
    );
    expect(screen.getByTestId("intraday-sector-tailwind-empty")).not.toHaveTextContent(
      "Patterns page",
    );
    // Inline scan is the primary empty-state action; refresh stays secondary.
    const scanNow = screen.getByTestId("intraday-sector-tailwind-scan-now");
    expect(scanNow).toHaveTextContent("Scan 5m & 15m now");
    expect(scanNow).not.toBeDisabled();
    expect(scanNow).not.toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("intraday-sector-tailwind-empty-refresh")).toHaveTextContent(
      "Refresh matrix",
    );
    const before = fetchPatternMatrix.mock.calls.length;
    // Clear the just-loaded unstamped entry so the refresh refetches instead
    // of being answered inside the matrix cache's 5s grace window.
    __resetIntradayMatrixCacheForTests();
    fireEvent.click(screen.getByTestId("intraday-sector-tailwind-empty-refresh"));
    await waitFor(() => {
      expect(fetchPatternMatrix.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it("Refresh matrix disables with Refreshing…/aria-busy while the refetch is in flight, then re-enables", async () => {
    mockPerTf();
    renderPanel();
    const emptyRefresh = await screen.findByTestId("intraday-sector-tailwind-empty-refresh");
    const headerRefresh = screen.getByTestId("intraday-sector-tailwind-refresh");
    expect(emptyRefresh).not.toBeDisabled();
    expect(headerRefresh).not.toBeDisabled();

    // Clear the shared cache so the refetch reaches the gated fetch instead of
    // replaying the initial unstamped entry inside its 5s grace window.
    __resetIntradayMatrixCacheForTests();
    const gate = deferredMatrixGate();
    fireEvent.click(emptyRefresh);
    await waitFor(() => {
      expect(emptyRefresh).toBeDisabled();
    });
    expect(emptyRefresh).toHaveTextContent("Refreshing…");
    expect(emptyRefresh).toHaveAttribute("aria-busy", "true");
    expect(headerRefresh).toBeDisabled();
    expect(headerRefresh).toHaveAttribute("aria-busy", "true");
    await waitFor(() => {
      expect(gate.pending.map((entry) => entry.tf).sort()).toEqual(["15m", "5m"]);
    });

    gate.resolveAll();
    await waitFor(() => {
      expect(emptyRefresh).not.toBeDisabled();
    });
    expect(emptyRefresh).toHaveTextContent("Refresh matrix");
    expect(emptyRefresh).not.toHaveAttribute("aria-busy", "true");
    expect(headerRefresh).not.toBeDisabled();
    expect(headerRefresh).not.toHaveAttribute("aria-busy", "true");

    // The header icon button shows the same busy state when it drives the refetch.
    __resetIntradayMatrixCacheForTests();
    const headerGate = deferredMatrixGate();
    fireEvent.click(headerRefresh);
    await waitFor(() => {
      expect(headerRefresh).toBeDisabled();
    });
    expect(headerRefresh).toHaveAttribute("aria-busy", "true");
    expect(emptyRefresh).toBeDisabled();
    expect(emptyRefresh).toHaveTextContent("Refreshing…");
    await waitFor(() => {
      expect(headerGate.pending.map((entry) => entry.tf).sort()).toEqual(["15m", "5m"]);
    });
    headerGate.resolveAll();
    await waitFor(() => {
      expect(headerRefresh).not.toBeDisabled();
    });
    expect(headerRefresh).not.toHaveAttribute("aria-busy", "true");
    expect(emptyRefresh).not.toBeDisabled();
  });

  it("snapshot-required Refresh disables with Refreshing…/aria-busy in flight, then re-enables", async () => {
    mockPerTf({
      "5m": () =>
        Promise.resolve(payloadFor("5m", [matrixRow("AAA", "5m", { day_change_pct: 3 })])),
      "15m": () => Promise.resolve(payloadFor("15m", [])),
    });
    ctl.setRows([]);
    renderPanel();
    const refresh = await screen.findByTestId("intraday-sector-tailwind-snapshot-required-refresh");
    const headerRefresh = screen.getByTestId("intraday-sector-tailwind-refresh");

    // Clear the shared cache so the refetch reaches the gated fetch instead of
    // replaying the initial unstamped entry inside its 5s grace window.
    __resetIntradayMatrixCacheForTests();
    const gate = deferredMatrixGate();
    fireEvent.click(refresh);
    await waitFor(() => {
      expect(refresh).toBeDisabled();
    });
    expect(refresh).toHaveTextContent("Refreshing…");
    expect(refresh).toHaveAttribute("aria-busy", "true");
    expect(headerRefresh).toBeDisabled();
    expect(headerRefresh).toHaveAttribute("aria-busy", "true");

    await waitFor(() => {
      expect(gate.pending.map((entry) => entry.tf).sort()).toEqual(["15m", "5m"]);
    });
    gate.resolveAll((tf) =>
      tf === "5m" ? [matrixRow("AAA", "5m", { day_change_pct: 3 })] : [],
    );
    await waitFor(() => {
      expect(refresh).not.toBeDisabled();
    });
    expect(refresh).toHaveTextContent("Refresh");
    expect(refresh).not.toHaveAttribute("aria-busy", "true");
    expect(headerRefresh).not.toBeDisabled();
  });

  it("Scan now disables with Scanning…/aria-busy in flight, then shows the scan error for retry", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockPerTf();
    const gate = deferredScanGate();
    renderPanel();
    const scanNow = await screen.findByTestId("intraday-sector-tailwind-scan-now");
    // Clear the unstamped entry so the post-scan refresh refetches (5s grace).
    __resetIntradayMatrixCacheForTests();

    fireEvent.click(scanNow);
    await waitFor(() => {
      expect(scanNow).toBeDisabled();
    });
    expect(scanNow).toHaveTextContent("Scanning…");
    expect(scanNow).toHaveAttribute("aria-busy", "true");
    // Sequential: only the 5m trigger is in flight until it settles.
    expect(ctl.triggerScan).toHaveBeenCalledTimes(1);
    expect(ctl.triggerScan.mock.calls).toEqual([
      [false, { universe: "nifty500", timeframe: "5m" }],
    ]);

    gate.rejectAll(new Error("scan boom"));
    await waitFor(() => {
      expect(ctl.triggerScan).toHaveBeenCalledTimes(2);
    });
    expect(ctl.triggerScan.mock.calls).toEqual([
      [false, { universe: "nifty500", timeframe: "5m" }],
      [false, { universe: "nifty500", timeframe: "15m" }],
    ]);

    gate.rejectAll(new Error("scan boom"));
    const scanError = await screen.findByTestId("intraday-sector-tailwind-scan-error");
    expect(scanError).toHaveTextContent(INTRADAY_SCAN_ERROR_COPY);
    expect(scanError.textContent).not.toContain("scan boom");
    expect(document.body.textContent).not.toContain("scan boom");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("[intraday]"), "scan boom");
    errorSpy.mockRestore();
    expect(scanError).toHaveAttribute("role", "alert");
    // Re-query: the post-scan refresh flips through the loading fallback,
    // which recreates the empty-state button node.
    await waitFor(() => {
      expect(screen.getByTestId("intraday-sector-tailwind-scan-now")).not.toBeDisabled();
    });
    const scanNowRetry = screen.getByTestId("intraday-sector-tailwind-scan-now");
    expect(scanNowRetry).toHaveTextContent("Scan 5m & 15m now");
    expect(scanNowRetry).not.toHaveAttribute("aria-busy", "true");
    // A rejected trigger still refreshes the stored matrix (partial hits may exist).
    await waitFor(() => {
      expect(fetchPatternMatrix.mock.calls.length).toBeGreaterThan(2);
    });
  });

  it("hits without a snapshot join show the snapshot-required state, then render once the join lands", async () => {
    mockPerTf({
      "5m": () =>
        Promise.resolve(payloadFor("5m", [matrixRow("AAA", "5m", { day_change_pct: 3 })])),
      "15m": () => Promise.resolve(payloadFor("15m", [])),
    });
    ctl.setRows([]);
    renderPanel();

    expect(await screen.findByTestId("intraday-sector-tailwind-snapshot-required")).toHaveTextContent(
      "Sector tailwind unavailable — market snapshot required",
    );
    expect(screen.queryByTestId("intraday-sector-tailwind-empty")).not.toBeInTheDocument();

    ctl.setRows([snapshotRow("AAA", { sector: "Energy" })]);
    expect(await screen.findByTestId("intraday-sector-tailwind-value-energy-1D")).toHaveTextContent(
      "+3.00%",
    );
  });

  it("a snapshot hub error message rides under the snapshot-required copy", async () => {
    mockPerTf({
      "5m": () =>
        Promise.resolve(payloadFor("5m", [matrixRow("AAA", "5m", { day_change_pct: 3 })])),
      "15m": () => Promise.resolve(payloadFor("15m", [])),
    });
    ctl.setRows([]);
    ctl.setHubError(new Error("snapshot exploded"));
    renderPanel();

    const state = await screen.findByTestId("intraday-sector-tailwind-snapshot-required");
    expect(state).toHaveTextContent("market snapshot required");
    expect(state).toHaveTextContent("snapshot exploded");
  });

  it("USA market shows the unavailable state and never fetches the matrix", async () => {
    mockReadySectors();
    const usaCtx: Accessor<DockPanelContext> = () => ({ market: "usa" });
    renderPanel(usaCtx);
    expect(await screen.findByTestId("intraday-sector-tailwind-unavailable")).toHaveTextContent(
      "available for India (NIFTY 500) only",
    );
    expect(screen.queryByTestId("intraday-sector-tailwind-scan-now")).not.toBeInTheDocument();
    expect(fetchPatternMatrix).not.toHaveBeenCalled();
    expect(ctl.triggerScan).not.toHaveBeenCalled();
    const refresh = screen.getByTestId("intraday-sector-tailwind-refresh");
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveAttribute("aria-disabled", "true");
  });
});
