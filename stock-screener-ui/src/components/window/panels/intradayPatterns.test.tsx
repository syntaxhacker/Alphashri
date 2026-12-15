// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createMemo, createSignal, type Accessor } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/ui";
import type { DockPanelContext } from "../../dock/types";
import type {
  PatternHitDTO,
  PatternMatrixResponse,
  PatternMatrixRow,
} from "@/types/chartPatterns";
import type { MarketRow } from "@/types/marketScreener";
import type { IntradayTf } from "./intradayMatrix";

const fetchPatternMatrix = vi.hoisted(() => vi.fn());
vi.mock("@/api/chartPatterns", () => ({
  fetchPatternMatrix: (...args: unknown[]) => fetchPatternMatrix(...args),
}));

// Force the panel module (and its hoisted mocks) to initialise before
// `beforeEach` reads the control handles.
await import("./intradayPatterns");
const { INTRADAY_PATTERNS_PANEL } = await import("./intradayPatterns");
const { __resetIntradayMatrixCacheForTests, INTRADAY_SCAN_ERROR_COPY } =
  await import("./useIntradayMatrix");

const ctl = vi.hoisted(() => ({
  setRows: null as unknown as (rows: MarketRow[]) => void,
  refresh: vi.fn(),
  dockOpen: vi.fn(),
  triggerScan: vi.fn(),
  pollJob: vi.fn(),
  settingsPatches: [] as Record<string, unknown>[],
}));

vi.mock("@/state/chartPatterns", () => ({
  triggerScan: ctl.triggerScan,
  getChartPatternsState: () => ({ error: null, job: null }),
  pollJob: ctl.pollJob,
}));

vi.mock("./marketSnapshotHub", async () => {
  const { createSignal } = await import("solid-js");
  const [rows, setRows] = createSignal<MarketRow[]>([]);
  ctl.setRows = setRows;
  const hook = {
    snapshot: () => null,
    rows,
    total: () => rows().length,
    updateMode: () => null,
    asOf: () => null,
    isLoading: () => false,
    error: () => null,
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

function makeHit(over: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "LEAD",
    name: "Lead Ltd",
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

function matrixRow(
  symbol: string,
  tf: IntradayTf,
  hitOver: Partial<PatternHitDTO> = {},
  rowOver: Partial<PatternMatrixRow> = {},
): PatternMatrixRow {
  const hit = makeHit({ id: tf === "5m" ? 11 : 12, symbol, timeframe: tf, ...hitOver });
  return {
    symbol,
    name: `${symbol} Ltd`,
    ltp: 100,
    day_change_pct: 2.3,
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

function mockReadyBoth() {
  mockPerTf({
    "5m": () =>
      Promise.resolve(
        payloadFor("5m", [
          matrixRow("BOTH", "5m", { confidence: 90, pattern_name: "Flag" }),
          matrixRow("ONLY5", "5m", { confidence: 70 }),
        ]),
      ),
    "15m": () =>
      Promise.resolve(
        payloadFor("15m", [
          matrixRow("BOTH", "15m", { confidence: 80, pattern_name: "Flag" }),
          matrixRow("ONLY15", "15m", { confidence: 60, direction: "bearish" }),
        ]),
      ),
  });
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

const snapshotBoth: MarketRow = {
  symbol: "BOTH",
  name: "Both Snapshot Co",
  sector: "Energy",
  exchange: "NSE",
  close: 100,
  change: 2,
} as MarketRow;

const CTX: Accessor<DockPanelContext> = () => ({ market: "india" });

function MountSpec(props: {
  ctx?: Accessor<DockPanelContext>;
  initialSettings?: Record<string, unknown>;
}) {
  const spec = INTRADAY_PATTERNS_PANEL;
  const ctx = props.ctx ?? CTX;
  const data = createMemo(() => spec.data?.(ctx));
  const [settings, setSettings] = createSignal<Record<string, unknown>>(props.initialSettings ?? {});
  return (
    <>
      {spec.mount(ctx, {
        data,
        commands: spec.commands ?? {},
        settings,
        onSettingsChange: (patch) => {
          ctl.settingsPatches.push(patch);
          setSettings((prev) => ({ ...prev, ...patch }));
        },
      })}
    </>
  );
}

function renderPanel(opts: {
  ctx?: Accessor<DockPanelContext>;
  initialSettings?: Record<string, unknown>;
} = {}) {
  return render(() => (
    <UIProvider>
      <MountSpec ctx={opts.ctx} initialSettings={opts.initialSettings} />
    </UIProvider>
  ));
}

beforeEach(() => {
  fetchPatternMatrix.mockReset();
  ctl.triggerScan.mockReset();
  ctl.triggerScan.mockResolvedValue(undefined);
  ctl.pollJob.mockReset();
  ctl.pollJob.mockResolvedValue(undefined);
  __resetIntradayMatrixCacheForTests();
  ctl.setRows([]);
  ctl.refresh.mockClear();
  ctl.dockOpen.mockClear();
  ctl.settingsPatches = [];
});

afterEach(() => cleanup());

describe("patterns.intraday — registration shape", () => {
  it("resolves with the shipped id/page/title/requires (registry wiring is Lane E)", () => {
    expect(INTRADAY_PATTERNS_PANEL.id).toBe("patterns.intraday");
    expect(INTRADAY_PATTERNS_PANEL.page).toBe("patterns");
    expect(INTRADAY_PATTERNS_PANEL.title).toBe("INTRADAY PATTERNS");
    expect(INTRADAY_PATTERNS_PANEL.requires).toEqual([]);
    expect(INTRADAY_PATTERNS_PANEL.singleton).toBe(true);
  });
});

describe("patterns.intraday — ready state", () => {
  it("renders one row per latest hit per TF with pattern, TF chip, glyph, score and time", async () => {
    mockReadyBoth();
    ctl.setRows([snapshotBoth]);
    renderPanel();
    const both5 = await screen.findByTestId("intraday-patterns-row-BOTH-5m");
    // Populated state: no inline scan trigger.
    expect(screen.queryByTestId("intraday-patterns-scan-now")).not.toBeInTheDocument();

    expect(within(both5).getByTestId("intraday-patterns-symbol-BOTH-5m")).toHaveTextContent("BOTH");
    expect(within(both5).getByTestId("intraday-patterns-name-BOTH-5m")).toHaveTextContent("BOTH Ltd");
    expect(within(both5).getByTestId("intraday-patterns-pattern-BOTH-5m")).toHaveTextContent("Flag");
    expect(within(both5).getByTestId("intraday-patterns-tf-BOTH-5m")).toHaveTextContent("5m");
    expect(within(both5).getByTestId("intraday-patterns-direction-BOTH-5m")).toHaveTextContent("▲");
    expect(within(both5).getByTestId("intraday-patterns-score-BOTH-5m")).toHaveTextContent("Score 90.0");
    expect(within(both5).getByTestId("intraday-patterns-time-BOTH-5m")).toHaveTextContent("10:00");

    // The same symbol's 15m latest hit is its own row with its own TF chip.
    const both15 = screen.getByTestId("intraday-patterns-row-BOTH-15m");
    expect(within(both15).getByTestId("intraday-patterns-tf-BOTH-15m")).toHaveTextContent("15m");
    expect(within(both15).getByTestId("intraday-patterns-score-BOTH-15m")).toHaveTextContent("Score 80.0");
    expect(screen.getByTestId("intraday-patterns-row-ONLY5-5m")).toBeInTheDocument();
    const only15 = screen.getByTestId("intraday-patterns-row-ONLY15-15m");
    expect(within(only15).getByTestId("intraday-patterns-direction-ONLY15-15m")).toHaveTextContent("▼");

    expect(screen.getByTestId("intraday-patterns-filter-all")).toHaveTextContent("All (4)");
    expect(screen.getByTestId("intraday-patterns-filter-5m")).toHaveTextContent("5m (2)");
    expect(screen.getByTestId("intraday-patterns-filter-15m")).toHaveTextContent("15m (2)");
    expect(screen.getByTestId("intraday-patterns-count")).toHaveTextContent("4 hits");
    const refreshBtn = screen.getByTestId("intraday-patterns-refresh");
    expect(refreshBtn.querySelector("svg")).not.toBeNull();
    expect(refreshBtn.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(refreshBtn).not.toHaveTextContent("⟳");
    expect(refreshBtn.textContent?.trim()).toBe("");
    expect(screen.getByTestId("intraday-patterns-subtitle")).toHaveTextContent(
      "NIFTY 500 · latest hit per symbol per TF",
    );
    expect(screen.getByTestId("intraday-patterns-data-through")).toHaveTextContent(
      "data through 2026-12-12T10:00:00+05:30",
    );
    expect(screen.getByTestId("intraday-patterns-subtitle")).not.toHaveClass("truncate");
  });

  it("TF chips re-slice the loaded hits with no refetch and persist the choice", async () => {
    mockReadyBoth();
    ctl.setRows([snapshotBoth]);
    renderPanel();
    await screen.findByTestId("intraday-patterns-row-BOTH-5m");
    const callsAfterLoad = fetchPatternMatrix.mock.calls.length;
    expect(callsAfterLoad).toBe(2);

    fireEvent.click(screen.getByTestId("intraday-patterns-filter-5m"));
    await waitFor(() => {
      expect(screen.queryByTestId("intraday-patterns-row-ONLY15-15m")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("intraday-patterns-row-BOTH-5m")).toBeInTheDocument();
    expect(screen.getByTestId("intraday-patterns-filter-5m")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("intraday-patterns-count")).toHaveTextContent("2 hits");

    fireEvent.click(screen.getByTestId("intraday-patterns-filter-15m"));
    await waitFor(() => {
      expect(screen.queryByTestId("intraday-patterns-row-ONLY5-5m")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("intraday-patterns-row-ONLY15-15m")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("intraday-patterns-filter-all"));
    await waitFor(() => {
      expect(screen.getByTestId("intraday-patterns-row-ONLY5-5m")).toBeInTheDocument();
    });
    expect(fetchPatternMatrix.mock.calls.length).toBe(callsAfterLoad);
    expect(ctl.settingsPatches).toEqual([
      { filter: "5m" },
      { filter: "15m" },
      { filter: "all" },
    ]);
  });

  it("a persisted filter seeds the initial view from the settings bag", async () => {
    mockReadyBoth();
    renderPanel({ initialSettings: { filter: "15m" } });
    await screen.findByTestId("intraday-patterns-row-BOTH-15m");
    expect(screen.getByTestId("intraday-patterns-filter-15m")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("intraday-patterns-row-ONLY5-5m")).not.toBeInTheDocument();
  });

  it("row click (incl. the pattern span inside it) opens the dock chart with the snapshot exchange", async () => {
    mockReadyBoth();
    ctl.setRows([snapshotBoth]);
    renderPanel();
    const patternSpan = await screen.findByTestId("intraday-patterns-pattern-BOTH-5m");
    fireEvent.click(patternSpan);
    expect(ctl.dockOpen).toHaveBeenCalledTimes(1);
    expect(ctl.dockOpen.mock.calls[0]).toEqual(["BOTH", "chart", "NSE"]);
  });

  it("row click without a snapshot join falls back to the desk chart market", async () => {
    mockReadyBoth();
    ctl.setRows([]);
    renderPanel();
    fireEvent.click(await screen.findByTestId("intraday-patterns-row-ONLY5-5m"));
    expect(ctl.dockOpen.mock.calls[0]).toEqual(["ONLY5", "chart", "india"]);
  });
});

describe("patterns.intraday — per-TF independence", () => {
  it("one TF down renders the other TF's rows with section error copy", async () => {
    mockPerTf({
      "5m": () => Promise.reject(new Error("5m down")),
      "15m": () =>
        Promise.resolve(payloadFor("15m", [matrixRow("ONLY15", "15m", { confidence: 77 })])),
    });
    renderPanel();
    const row = await screen.findByTestId("intraday-patterns-row-ONLY15-15m");
    expect(within(row).getByTestId("intraday-patterns-score-ONLY15-15m")).toHaveTextContent("Score 77.0");
    expect(screen.getByTestId("intraday-patterns-section-error-5m")).toHaveTextContent(
      "5m unavailable — showing 15m only · 5m down",
    );
    const subtitle = screen.getByTestId("intraday-patterns-subtitle");
    expect(subtitle).toHaveTextContent("showing 15m");
    expect(subtitle).not.toHaveClass("truncate");
    expect(subtitle.querySelectorAll(".truncate")).toHaveLength(0);
    expect(screen.queryAllByTestId("intraday-patterns-section-error-5m")).toHaveLength(1);
    expect(screen.queryByTestId("intraday-patterns-error")).not.toBeInTheDocument();
  });

  it("a pending TF shows its section loading hint while the settled TF's rows render", async () => {
    mockPerTf({
      "5m": () =>
        Promise.resolve(payloadFor("5m", [matrixRow("READY5", "5m", { confidence: 66 })])),
      "15m": () => new Promise<PatternMatrixResponse>(() => {}),
    });
    renderPanel();
    expect(await screen.findByTestId("intraday-patterns-row-READY5-5m")).toBeInTheDocument();
    expect(screen.getByTestId("intraday-patterns-section-loading")).toHaveTextContent(
      "Loading 15m…",
    );
    expect(screen.queryByTestId("intraday-patterns-section-loading-15m")).not.toBeInTheDocument();
    expect(screen.queryByTestId("intraday-patterns-loading")).not.toBeInTheDocument();
  });

  it("both TFs pending renders one combined loading line, not a stacked line per TF", async () => {
    mockPerTf({
      "5m": () => new Promise<PatternMatrixResponse>(() => {}),
      "15m": () => new Promise<PatternMatrixResponse>(() => {}),
    });
    renderPanel();
    expect(await screen.findByTestId("intraday-patterns-section-loading")).toHaveTextContent(
      "Loading 5m · 15m…",
    );
    expect(screen.queryAllByTestId(/^intraday-patterns-section-loading/)).toHaveLength(1);
  });
});

describe("patterns.intraday — loading / empty / error states", () => {
  it("full loading renders while both TFs are pending with no hits", async () => {
    mockPerTf({
      "5m": () => new Promise<PatternMatrixResponse>(() => {}),
      "15m": () => new Promise<PatternMatrixResponse>(() => {}),
    });
    renderPanel();
    expect(await screen.findByTestId("intraday-patterns-loading")).toHaveTextContent(
      "Loading intraday patterns…",
    );
  });

  it("empty pool shows the scan-needed copy and a refresh that refetches", async () => {
    mockPerTf();
    renderPanel();
    expect(await screen.findByTestId("intraday-patterns-empty")).toHaveTextContent(
      "No 5m/15m pattern hits stored for NIFTY 500 yet.",
    );
    expect(screen.getByTestId("intraday-patterns-empty")).not.toHaveTextContent("Patterns page");
    // Inline scan is the primary empty-state action; refresh stays secondary.
    const scanNow = screen.getByTestId("intraday-patterns-scan-now");
    expect(scanNow).toHaveTextContent("Scan 5m & 15m now");
    expect(scanNow).not.toBeDisabled();
    expect(scanNow).not.toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("intraday-patterns-empty-refresh")).toHaveTextContent(
      "Refresh matrix",
    );
    const before = fetchPatternMatrix.mock.calls.length;
    // Clear the just-loaded unstamped entry so the refresh refetches instead
    // of being answered inside the matrix cache's 5s grace window.
    __resetIntradayMatrixCacheForTests();
    fireEvent.click(screen.getByTestId("intraday-patterns-empty-refresh"));
    await waitFor(() => {
      expect(fetchPatternMatrix.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it("Refresh matrix disables with Refreshing…/aria-busy while the refetch is in flight, then re-enables", async () => {
    mockPerTf();
    renderPanel();
    const emptyRefresh = await screen.findByTestId("intraday-patterns-empty-refresh");
    const headerRefresh = screen.getByTestId("intraday-patterns-refresh");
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

  it("Scan now disables with Scanning…/aria-busy in flight, then shows the scan error for retry", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockPerTf();
    const gate = deferredScanGate();
    renderPanel();
    const scanNow = await screen.findByTestId("intraday-patterns-scan-now");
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
    const scanError = await screen.findByTestId("intraday-patterns-scan-error");
    expect(scanError).toHaveTextContent(INTRADAY_SCAN_ERROR_COPY);
    expect(scanError.textContent).not.toContain("scan boom");
    expect(document.body.textContent).not.toContain("scan boom");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("[intraday]"), "scan boom");
    errorSpy.mockRestore();
    expect(scanError).toHaveAttribute("role", "alert");
    // Re-query: the post-scan refresh flips through the loading fallback,
    // which recreates the empty-state button node.
    await waitFor(() => {
      expect(screen.getByTestId("intraday-patterns-scan-now")).not.toBeDisabled();
    });
    const scanNowRetry = screen.getByTestId("intraday-patterns-scan-now");
    expect(scanNowRetry).toHaveTextContent("Scan 5m & 15m now");
    expect(scanNowRetry).not.toHaveAttribute("aria-busy", "true");
    // A rejected trigger still refreshes the stored matrix (partial hits may exist).
    await waitFor(() => {
      expect(fetchPatternMatrix.mock.calls.length).toBeGreaterThan(2);
    });
  });

  it("both TFs failing shows the panel error and Retry refetches", async () => {
    mockPerTf({
      "5m": () => Promise.reject(new Error("5m down")),
      "15m": () => Promise.reject(new Error("15m down")),
    });
    renderPanel();
    expect(await screen.findByTestId("intraday-patterns-error")).toHaveTextContent("5m down");
    expect(await screen.findByTestId("intraday-patterns-error")).toHaveTextContent("15m down");
    const before = fetchPatternMatrix.mock.calls.length;
    fireEvent.click(screen.getByTestId("intraday-patterns-error-retry"));
    await waitFor(() => {
      expect(fetchPatternMatrix.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it("a filter with no hits shows the filter-empty copy, not the scan-needed copy", async () => {
    mockPerTf({
      "5m": () => Promise.resolve(payloadFor("5m", [matrixRow("ONLY5", "5m")])),
      "15m": () => Promise.resolve(payloadFor("15m", [])),
    });
    renderPanel();
    await screen.findByTestId("intraday-patterns-row-ONLY5-5m");
    fireEvent.click(screen.getByTestId("intraday-patterns-filter-15m"));
    expect(await screen.findByTestId("intraday-patterns-filter-empty")).toHaveTextContent(
      "No 15m pattern hits right now.",
    );
    expect(screen.queryByTestId("intraday-patterns-empty")).not.toBeInTheDocument();
  });

  it("USA market shows the unavailable state and never fetches the matrix", async () => {
    mockReadyBoth();
    const usaCtx: Accessor<DockPanelContext> = () => ({ market: "usa" });
    renderPanel({ ctx: usaCtx });
    expect(await screen.findByTestId("intraday-patterns-unavailable")).toHaveTextContent(
      "available for India (NIFTY 500) only",
    );
    expect(screen.queryByTestId("intraday-patterns-scan-now")).not.toBeInTheDocument();
    expect(fetchPatternMatrix).not.toHaveBeenCalled();
    expect(ctl.triggerScan).not.toHaveBeenCalled();
    const refresh = screen.getByTestId("intraday-patterns-refresh");
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveAttribute("aria-disabled", "true");
    for (const id of ["all", "5m", "15m"] as const) {
      const chip = screen.getByTestId(`intraday-patterns-filter-${id}`);
      expect(chip, `chip ${id}`).toBeDisabled();
      expect(chip, `chip ${id}`).toHaveAttribute("aria-disabled", "true");
    }
  });

  it("malformed hit fields fail closed: Score dash, bars-ago time, no NaN text", async () => {
    mockPerTf({
      "5m": () =>
        Promise.resolve(
          payloadFor("5m", [
            matrixRow("ODD", "5m", {
              confidence: null,
              end_date: "garbage",
              bars_ago: 3,
              direction: "bearish",
            }),
          ]),
        ),
      "15m": () => Promise.resolve(payloadFor("15m", [])),
    });
    renderPanel();
    const row = await screen.findByTestId("intraday-patterns-row-ODD-5m");
    expect(within(row).getByTestId("intraday-patterns-score-ODD-5m")).toHaveTextContent("Score —");
    expect(within(row).getByTestId("intraday-patterns-time-ODD-5m")).toHaveTextContent("3b ago");
    expect(within(row).getByTestId("intraday-patterns-direction-ODD-5m")).toHaveTextContent("▼");
    expect(row.textContent).not.toContain("NaN");
    expect(row.textContent).not.toContain("undefined");
  });
});

describe("patterns.intraday — cap and truncated flag", () => {
  it("renders at most 60 DOM rows with a +N more footer and surfaces the matrix truncated flag", async () => {
    const rows65 = Array.from({ length: 65 }, (_, i) => {
      const symbol = `S${String(i).padStart(3, "0")}`;
      return matrixRow(symbol, "5m", { id: 100 + i, confidence: 99 - i });
    });
    mockPerTf({
      "5m": () => Promise.resolve(payloadFor("5m", rows65, { truncated: true })),
      "15m": () => Promise.resolve(payloadFor("15m", [])),
    });
    renderPanel();
    await screen.findByTestId("intraday-patterns-row-S000-5m");

    expect(screen.getAllByTestId(/intraday-patterns-row-/)).toHaveLength(60);
    expect(screen.getByTestId("intraday-patterns-row-S059-5m")).toBeInTheDocument();
    expect(screen.queryByTestId("intraday-patterns-row-S060-5m")).not.toBeInTheDocument();
    expect(screen.getByTestId("intraday-patterns-showing-more")).toHaveTextContent(
      "Showing 60 of 65 · +5 more · ranked by score desc",
    );
    expect(screen.getByTestId("intraday-patterns-subtitle")).toHaveTextContent(
      "top-1000 truncated",
    );
    expect(screen.getByTestId("intraday-patterns-count")).toHaveTextContent("65 hits");
  });
});
