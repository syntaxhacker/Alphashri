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
await import("./intradaySetupBoard");
const { INTRADAY_SETUP_PANEL } = await import("./intradaySetupBoard");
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

function mockPassingLead() {
  mockPerTf({
    "5m": () =>
      Promise.resolve(
        payloadFor("5m", [
          matrixRow(
            "LEAD",
            "5m",
            {
              pattern_id: "consolidation",
              base_days: 30,
              range_pos: 62,
              volume_confirmed: true,
            },
            { name: "Lead Industries" },
          ),
        ]),
      ),
    "15m": () =>
      Promise.resolve(
        payloadFor(
          "15m",
          [matrixRow("LEAD", "15m", { confidence: 75, volume_confirmed: false })],
          { truncated: true },
        ),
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

const snapshotLead: MarketRow = {
  symbol: "LEAD",
  name: "Lead Snapshot Name",
  sector: "Energy",
  exchange: "NSE",
  close: 100,
  // Matrix day_change_pct (+2.3%) must win over this +9% snapshot change.
  change: 9,
} as MarketRow;

const CTX: Accessor<DockPanelContext> = () => ({ market: "india" });

function MountSpec(props: {
  ctx?: Accessor<DockPanelContext>;
  initialSettings?: Record<string, unknown>;
}) {
  const spec = INTRADAY_SETUP_PANEL;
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

describe("screener.intradayboard — registration shape", () => {
  it("resolves with the shipped id/page/title/requires (registry wiring is Lane E)", () => {
    expect(INTRADAY_SETUP_PANEL.id).toBe("screener.intradayboard");
    expect(INTRADAY_SETUP_PANEL.page).toBe("screener");
    expect(INTRADAY_SETUP_PANEL.title).toBe("INTRADAY SETUP BOARD");
    expect(INTRADAY_SETUP_PANEL.requires).toEqual([]);
    expect(INTRADAY_SETUP_PANEL.singleton).toBe(true);
  });
});

describe("screener.intradayboard — ready state", () => {
  it("renders the ranked row with passing chips, figures, and pass count", async () => {
    mockPassingLead();
    ctl.setRows([snapshotLead]);
    renderPanel();
    const lead = await screen.findByTestId("intraday-setup-row-LEAD");
    // Populated state: no inline scan trigger.
    expect(screen.queryByTestId("intraday-setup-scan-now")).not.toBeInTheDocument();

    expect(within(lead).getByTestId("intraday-setup-chip-LEAD-fresh")).toHaveTextContent("Fresh 2b");
    expect(within(lead).getByTestId("intraday-setup-chip-LEAD-score")).toHaveTextContent("Score 82");
    expect(within(lead).getByTestId("intraday-setup-chip-LEAD-bullish")).toHaveTextContent("Bullish ▲");
    expect(within(lead).getByTestId("intraday-setup-chip-LEAD-dayBand")).toHaveTextContent("Day +2.3%");
    expect(within(lead).getByTestId("intraday-setup-chip-LEAD-volume")).toHaveTextContent("Vol confirmed");
    expect(within(lead).getByTestId("intraday-setup-chip-LEAD-multiTf")).toHaveTextContent("5m+15m");
    expect(within(lead).getByTestId("intraday-setup-passed-LEAD")).toHaveTextContent("6/6");
    expect(screen.getByTestId("intraday-setup-count")).toHaveTextContent("1 setup");
    const refreshBtn = screen.getByTestId("intraday-setup-refresh");
    expect(refreshBtn.querySelector("svg")).not.toBeNull();
    expect(refreshBtn.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(refreshBtn).not.toHaveTextContent("⟳");
    expect(refreshBtn.textContent?.trim()).toBe("");

    // Line 1: best pattern + TF and the score.
    expect(within(lead).getByTestId("intraday-setup-pattern-LEAD")).toHaveTextContent("Double Bottom 5m");
    expect(within(lead).getByTestId("intraday-setup-score-LEAD")).toHaveTextContent("Score 82");

    // Footer stats: base-gated Pos, matrix LTP, matrix-first Day.
    expect(within(lead).getByTestId("intraday-setup-pos-LEAD")).toHaveTextContent("Pos 62%");
    expect(within(lead).getByTestId("intraday-setup-ltp-LEAD")).toHaveTextContent("LTP ₹100.00");
    expect(within(lead).getByTestId("intraday-setup-day-LEAD")).toHaveTextContent("Day +2.3%");

    // Subtitle carries the truncated flag from the 15m payload.
    expect(screen.getByTestId("intraday-setup-subtitle")).toHaveTextContent("top-1000 truncated");
    expect(screen.getByTestId("intraday-setup-subtitle")).toHaveTextContent("1 symbols with hits");
  });

  it("filter chips carry per-TF counts and filter the list without changing criteria", async () => {
    mockPerTf({
      "5m": () =>
        Promise.resolve(
          payloadFor("5m", [
            matrixRow("BOTH", "5m"),
            matrixRow("ONLY5", "5m", { volume_confirmed: false }),
          ]),
        ),
      "15m": () =>
        Promise.resolve(
          payloadFor("15m", [
            matrixRow("BOTH", "15m"),
            matrixRow("ONLY15", "15m", { volume_confirmed: false }),
          ]),
        ),
    });
    ctl.setRows([]);
    renderPanel();
    await screen.findByTestId("intraday-setup-row-BOTH");

    // ONLY5/ONLY15 each pass fresh+score+bullish+dayBand = 4/6 (volume/multiTf fail) → on board.
    expect(screen.getByTestId("intraday-setup-filter-all")).toHaveTextContent("All (3)");
    expect(screen.getByTestId("intraday-setup-filter-5m")).toHaveTextContent("5m (2)");
    expect(screen.getByTestId("intraday-setup-filter-15m")).toHaveTextContent("15m (2)");
    expect(screen.getByTestId("intraday-setup-filter-both")).toHaveTextContent("Both (1)");

    fireEvent.click(screen.getByTestId("intraday-setup-filter-both"));
    await waitFor(() => {
      expect(screen.queryByTestId("intraday-setup-row-ONLY5")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("intraday-setup-row-BOTH")).toBeInTheDocument();
    expect(screen.getByTestId("intraday-setup-filter-both")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("intraday-setup-count")).toHaveTextContent("1 setup");
    expect(ctl.settingsPatches).toEqual([{ filter: "both" }]);
  });

  it("a persisted filter seeds the initial view from the settings bag", async () => {
    mockPassingLead();
    ctl.setRows([snapshotLead]);
    renderPanel({ initialSettings: { filter: "15m" } });
    await screen.findByTestId("intraday-setup-row-LEAD");
    expect(screen.getByTestId("intraday-setup-filter-15m")).toHaveAttribute("aria-pressed", "true");
  });

  it("row click opens the symbol chart through the dock with the snapshot exchange", async () => {
    mockPassingLead();
    ctl.setRows([snapshotLead]);
    renderPanel();
    const lead = await screen.findByTestId("intraday-setup-row-LEAD");
    fireEvent.click(lead);
    expect(ctl.dockOpen).toHaveBeenCalledTimes(1);
    expect(ctl.dockOpen.mock.calls[0]).toEqual(["LEAD", "chart", "NSE"]);
  });

  it("clicking a criterion chip inside the row opens that row's chart (chip is a span)", async () => {
    mockPassingLead();
    ctl.setRows([snapshotLead]);
    renderPanel();
    const chip = await screen.findByTestId("intraday-setup-chip-LEAD-score");
    fireEvent.click(chip);
    expect(ctl.dockOpen).toHaveBeenCalledTimes(1);
    expect(ctl.dockOpen.mock.calls[0]).toEqual(["LEAD", "chart", "NSE"]);
  });
});

describe("screener.intradayboard — partial failure (one TF down)", () => {
  it("renders from the surviving TF with section error copy and subtitle note", async () => {
    mockPerTf({
      "5m": () => Promise.reject(new Error("5m down")),
      "15m": () =>
        Promise.resolve(
          payloadFor("15m", [
            matrixRow("LEAD", "15m", { volume_confirmed: true, bars_ago: 1, confidence: 80 }),
          ]),
        ),
    });
    ctl.setRows([]);
    renderPanel();
    // Best hit is the 15m one: fresh+score+bullish+dayBand+volume = 5/6 (multiTf fails).
    const lead = await screen.findByTestId("intraday-setup-row-LEAD");
    expect(within(lead).getByTestId("intraday-setup-passed-LEAD")).toHaveTextContent("5/6");
    expect(screen.getByTestId("intraday-setup-section-error-5m")).toHaveTextContent(
      "5m unavailable — showing 15m only · 5m down",
    );
    const subtitle = screen.getByTestId("intraday-setup-subtitle");
    expect(subtitle).toHaveTextContent("showing 15m");
    // Truncation-safe: no truncate class on the subtitle or anything inside it.
    expect(subtitle).not.toHaveClass("truncate");
    expect(subtitle.querySelectorAll(".truncate")).toHaveLength(0);
    expect(screen.queryAllByTestId("intraday-setup-section-error-5m")).toHaveLength(1);
    expect(screen.queryByTestId("intraday-setup-error")).not.toBeInTheDocument();
  });

  it("15m down shows the full 'showing 5m' note once, with data-through as its own span", async () => {
    mockPerTf({
      "5m": () =>
        Promise.resolve(
          payloadFor("5m", [
            matrixRow("LEAD", "5m", { volume_confirmed: true, bars_ago: 1, confidence: 80 }),
          ]),
        ),
      "15m": () => Promise.reject(new Error("15m matrix down")),
    });
    ctl.setRows([]);
    renderPanel();
    const lead = await screen.findByTestId("intraday-setup-row-LEAD");
    expect(within(lead).getByTestId("intraday-setup-passed-LEAD")).toHaveTextContent("5/6");

    const subtitle = screen.getByTestId("intraday-setup-subtitle");
    expect(subtitle).toHaveTextContent("showing 5m");
    expect(subtitle).not.toHaveClass("truncate");
    expect(subtitle.querySelectorAll(".truncate")).toHaveLength(0);
    expect(screen.getByTestId("intraday-setup-section-error-15m")).toHaveTextContent(
      "15m unavailable — showing 5m only · 15m matrix down",
    );
    // The partial note appears exactly once in the panel (no duplicate line).
    expect(screen.queryAllByTestId("intraday-setup-section-error-15m")).toHaveLength(1);
    const noteLeaves = screen.queryAllByText(
      (_content, el) =>
        !!el &&
        el.childElementCount === 0 &&
        (el.textContent ?? "").includes("15m unavailable"),
    );
    expect(noteLeaves).toHaveLength(1);
    // dataThrough is a separate muted span, not buried in the truncated line.
    expect(screen.getByTestId("intraday-setup-data-through")).toHaveTextContent(
      "data through 2026-12-12T10:00:00+05:30",
    );
    expect(screen.queryByTestId("intraday-setup-error")).not.toBeInTheDocument();
  });
});

describe("screener.intradayboard — loading / empty / error states", () => {
  it("loading renders while the matrix is pending with an empty pool", async () => {
    mockPerTf({
      "5m": () => new Promise<PatternMatrixResponse>(() => {}),
      "15m": () => new Promise<PatternMatrixResponse>(() => {}),
    });
    renderPanel();
    expect(await screen.findByTestId("intraday-setup-loading")).toHaveTextContent(
      "Loading intraday setups…",
    );
  });

  it("empty pool shows the scan-needed copy and a refresh that refetches", async () => {
    mockPerTf();
    renderPanel();
    expect(await screen.findByTestId("intraday-setup-empty")).toHaveTextContent(
      "No 5m/15m pattern hits stored for NIFTY 500 yet.",
    );
    expect(screen.getByTestId("intraday-setup-empty")).not.toHaveTextContent("Patterns page");
    // Inline scan is the primary empty-state action; refresh stays secondary.
    const scanNow = screen.getByTestId("intraday-setup-scan-now");
    expect(scanNow).toHaveTextContent("Scan 5m & 15m now");
    expect(scanNow).not.toBeDisabled();
    expect(scanNow).not.toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("intraday-setup-empty-refresh")).toHaveTextContent(
      "Refresh matrix",
    );
    const before = fetchPatternMatrix.mock.calls.length;
    // Clear the just-loaded unstamped entry so the refresh refetches instead
    // of being answered inside the matrix cache's 5s grace window.
    __resetIntradayMatrixCacheForTests();
    fireEvent.click(screen.getByTestId("intraday-setup-empty-refresh"));
    await waitFor(() => {
      expect(fetchPatternMatrix.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it("Refresh matrix disables with Refreshing…/aria-busy while the refetch is in flight, then re-enables", async () => {
    mockPerTf();
    renderPanel();
    const emptyRefresh = await screen.findByTestId("intraday-setup-empty-refresh");
    const headerRefresh = screen.getByTestId("intraday-setup-refresh");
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

  it("board-empty Refresh matrix disables with Refreshing…/aria-busy in flight, then re-enables", async () => {
    const weakRow = (tf: IntradayTf) =>
      matrixRow("WEAK", tf, {
        confidence: 40,
        bars_ago: 30,
        direction: "bearish",
        volume_confirmed: false,
      });
    mockPerTf({
      "5m": () => Promise.resolve(payloadFor("5m", [weakRow("5m")])),
      "15m": () => Promise.resolve(payloadFor("15m", [])),
    });
    renderPanel();
    const boardRefresh = await screen.findByTestId("intraday-setup-board-empty-refresh");
    const headerRefresh = screen.getByTestId("intraday-setup-refresh");

    // Clear the shared cache so the refetch reaches the gated fetch instead of
    // replaying the initial unstamped entry inside its 5s grace window.
    __resetIntradayMatrixCacheForTests();
    const gate = deferredMatrixGate();
    fireEvent.click(boardRefresh);
    await waitFor(() => {
      expect(boardRefresh).toBeDisabled();
    });
    expect(boardRefresh).toHaveTextContent("Refreshing…");
    expect(boardRefresh).toHaveAttribute("aria-busy", "true");
    expect(headerRefresh).toBeDisabled();
    expect(headerRefresh).toHaveAttribute("aria-busy", "true");

    await waitFor(() => {
      expect(gate.pending.map((entry) => entry.tf).sort()).toEqual(["15m", "5m"]);
    });
    gate.resolveAll((tf) => (tf === "5m" ? [weakRow("5m")] : []));
    await waitFor(() => {
      expect(boardRefresh).not.toBeDisabled();
    });
    expect(boardRefresh).toHaveTextContent("Refresh matrix");
    expect(boardRefresh).not.toHaveAttribute("aria-busy", "true");
    expect(headerRefresh).not.toBeDisabled();
  });

  it("Scan now disables with Scanning…/aria-busy in flight, then shows the scan error for retry", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockPerTf();
    const gate = deferredScanGate();
    renderPanel();
    const scanNow = await screen.findByTestId("intraday-setup-scan-now");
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
    const scanError = await screen.findByTestId("intraday-setup-scan-error");
    expect(scanError).toHaveTextContent(INTRADAY_SCAN_ERROR_COPY);
    expect(scanError.textContent).not.toContain("scan boom");
    expect(document.body.textContent).not.toContain("scan boom");
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("[intraday]"), "scan boom");
    errorSpy.mockRestore();
    expect(scanError).toHaveAttribute("role", "alert");
    // Re-query: the post-scan refresh flips through the loading fallback,
    // which recreates the empty-state button node.
    await waitFor(() => {
      expect(screen.getByTestId("intraday-setup-scan-now")).not.toBeDisabled();
    });
    const scanNowRetry = screen.getByTestId("intraday-setup-scan-now");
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
    expect(await screen.findByTestId("intraday-setup-error")).toHaveTextContent("5m down");
    const before = fetchPatternMatrix.mock.calls.length;
    fireEvent.click(screen.getByTestId("intraday-setup-error-retry"));
    await waitFor(() => {
      expect(fetchPatternMatrix.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it("pool with hits but no ≥4/6 setups shows the board-empty copy", async () => {
    mockPerTf({
      "5m": () =>
        Promise.resolve(
          payloadFor("5m", [
            matrixRow("WEAK", "5m", {
              confidence: 40,
              bars_ago: 30,
              direction: "bearish",
              volume_confirmed: false,
            }),
          ]),
        ),
      "15m": () => Promise.resolve(payloadFor("15m", [])),
    });
    renderPanel();
    expect(await screen.findByTestId("intraday-setup-board-empty")).toHaveTextContent(
      "No setups pass ≥4 of 6 criteria",
    );
  });

  it("USA market shows the unavailable state and never fetches the matrix", async () => {
    mockPassingLead();
    const usaCtx: Accessor<DockPanelContext> = () => ({ market: "usa" });
    renderPanel({ ctx: usaCtx });
    expect(await screen.findByTestId("intraday-setup-unavailable")).toHaveTextContent(
      "available for India (NIFTY 500) only",
    );
    expect(screen.queryByTestId("intraday-setup-scan-now")).not.toBeInTheDocument();
    expect(fetchPatternMatrix).not.toHaveBeenCalled();
    expect(ctl.triggerScan).not.toHaveBeenCalled();
    const refresh = screen.getByTestId("intraday-setup-refresh");
    expect(refresh).toBeDisabled();
    expect(refresh).toHaveAttribute("aria-disabled", "true");
    for (const id of ["all", "5m", "15m", "both"] as const) {
      const chip = screen.getByTestId(`intraday-setup-filter-${id}`);
      expect(chip, `chip ${id}`).toBeDisabled();
      expect(chip, `chip ${id}`).toHaveAttribute("aria-disabled", "true");
    }
    fireEvent.click(screen.getByTestId("intraday-setup-filter-15m"));
    expect(fetchPatternMatrix).not.toHaveBeenCalled();
  });

  it("filter-empty (pool has setups) offers Refresh matrix and the clear-chip hint", async () => {
    mockPerTf({
      "5m": () => Promise.resolve(payloadFor("5m", [matrixRow("LEAD", "5m")])),
      "15m": () => Promise.resolve(payloadFor("15m", [])),
    });
    renderPanel();
    await screen.findByTestId("intraday-setup-row-LEAD");
    fireEvent.click(screen.getByTestId("intraday-setup-filter-15m"));
    const empty = await screen.findByTestId("intraday-setup-filter-empty");
    expect(empty).toHaveTextContent("No 15m setups right now.");
    expect(empty).toHaveTextContent("Clear the filter chip above to see all setups");
    const refresh = screen.getByTestId("intraday-setup-filter-empty-refresh");
    expect(refresh).toHaveTextContent("Refresh matrix");
    const before = fetchPatternMatrix.mock.calls.length;
    fireEvent.click(refresh);
    await waitFor(() => {
      expect(fetchPatternMatrix.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it("malformed row fields fail closed: Pos hidden for non-base, LTP/Day dashes, no NaN text", async () => {
    mockPerTf({
      "5m": () =>
        Promise.resolve(
          payloadFor("5m", [
            matrixRow(
              "ODD",
              "5m",
              { range_pos: 88 },
              { ltp: null, day_change_pct: null },
            ),
          ]),
        ),
      "15m": () =>
        Promise.resolve(
          payloadFor("15m", [
            matrixRow("ODD", "15m", { range_pos: 88 }, { ltp: null, day_change_pct: null }),
          ]),
        ),
    });
    // No snapshot join: day band fails, but fresh+score+bullish+volume+multiTf = 5/6.
    ctl.setRows([]);
    renderPanel();
    const row = await screen.findByTestId("intraday-setup-row-ODD");
    expect(within(row).getByTestId("intraday-setup-pos-ODD")).toHaveTextContent("Pos —");
    expect(within(row).getByTestId("intraday-setup-ltp-ODD")).toHaveTextContent("LTP —");
    expect(within(row).getByTestId("intraday-setup-day-ODD")).toHaveTextContent("Day —");
    expect(within(row).getByTestId("intraday-setup-passed-ODD")).toHaveTextContent("5/6");
    expect(row.textContent).not.toContain("NaN");
    expect(row.textContent).not.toContain("undefined");
  });
});
