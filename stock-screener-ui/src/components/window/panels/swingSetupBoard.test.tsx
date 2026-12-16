// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createMemo, createSignal, type Accessor } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/ui";
import type { DockPanelContext } from "../../dock/types";
import type { MarketRow } from "../../../types/marketScreener";
import { getPanelSpec, WINDOW_PANEL_TYPES } from "../panelRegistry";
import {
  SWING_MAX_ROWS,
  buildSwingBoard,
  capSwingSetups,
  countSwingSetups,
  evaluateSwingCriteria,
  extensionVsSma20Pct,
  filterSwingSetups,
  isNearHighBreakout,
  isPullbackToSma20,
  isRsLeader,
  off52wHighPct,
  parseSwingSetupSettings,
  perf1mPercentile,
  serializeSwingSetupSettings,
  type SwingCriterionId,
} from "./swingSetupBoard";

// The registry loads this panel through a deferred import; force the module (and
// its hoisted mocks) to initialise before `beforeEach` reads the control handles.
await import("./swingSetupBoard");

const ctl = vi.hoisted(() => ({
  setRows: null as unknown as (rows: MarketRow[]) => void,
  setLoading: null as unknown as (value: boolean) => void,
  setError: null as unknown as (error: Error | null) => void,
  stale: false,
  refresh: vi.fn(),
  dockOpen: vi.fn(),
  settingsPatches: [] as Record<string, unknown>[],
}));

vi.mock("./marketSnapshotHub", async () => {
  const { createSignal } = await import("solid-js");
  const [rows, setRows] = createSignal<MarketRow[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<Error | null>(null);
  ctl.setRows = setRows;
  ctl.setLoading = setLoading;
  ctl.setError = setError;
  const hook = {
    snapshot: () => null,
    rows,
    total: () => rows().length,
    updateMode: () => null,
    asOf: () => null,
    isLoading: loading,
    error,
    refresh: ctl.refresh,
    lastUpdated: () => null,
    stale: () => ctl.stale,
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

/** A row passing all six criteria; tests override one knob at a time. */
const baseRow = (symbol: string, over: Partial<MarketRow> = {}): MarketRow => ({
  symbol,
  name: `${symbol} Industries`,
  sector: "Energy",
  exchange: "NSE",
  close: 120,
  change: 2,
  relativeVolume: 2,
  marketCapCr: 100_000,
  capTier: "large",
  rsi: 60,
  adx: 25,
  sma20: 110,
  sma50: 100,
  sma200: 90,
  perfW: 3,
  perf1m: 9,
  high52w: 122,
  low52w: 60,
  pos52w: 90,
  peRatio: null,
  pbRatio: null,
  dividendYield: null,
  roe: null,
  psRatio: null,
  fcfYield: null,
  revenue: null,
  netIncome: null,
  debtToEquity: null,
  currentRatio: null,
  grossMargin: null,
  operatingMargin: null,
  revYoy: null,
  epsYoy: null,
  volume: null,
  avgVolume: null,
  gap: null,
  atr: null,
  high: null,
  low: null,
  valueTraded: null,
  to52wHighPct: -2,
  from52wLowPct: null,
  rangeVsAtr: null,
  fno: false,
  etf: false,
  aboveSma20: true,
  aboveSma50: true,
  aboveSma200: true,
  smaCount: 3,
  ...over,
});

const LEAD = baseRow("LEAD");
// Pullback shape: dipped 1% below SMA20 (trend fails) but above SMA50, count 2.
const PULL = baseRow("PULL", {
  close: 99,
  sma20: 100,
  sma50: 95,
  sma200: 92,
  perf1m: 8,
  relativeVolume: 1.8,
  pos52w: 70,
  to52wHighPct: -12,
  aboveSma20: false,
  smaCount: 2,
});
const WEAK = baseRow("WEAK", {
  close: 80,
  sma20: 100,
  sma50: 110,
  sma200: 120,
  perf1m: -20,
  relativeVolume: 0.5,
  rsi: 30,
  adx: 10,
  pos52w: 20,
  to52wHighPct: -60,
  aboveSma20: false,
  aboveSma50: false,
  aboveSma200: false,
  smaCount: 0,
});
const fillers = Array.from({ length: 7 }, (_, i) =>
  baseRow(`F0${i + 1}`, {
    close: 90,
    sma20: 100,
    sma50: 110,
    sma200: 120,
    perf1m: -(i + 1),
    relativeVolume: 0.5,
    rsi: 30,
    adx: 10,
    pos52w: 20,
    to52wHighPct: -50,
    aboveSma20: false,
    aboveSma50: false,
    aboveSma200: false,
    smaCount: 0,
  }),
);
const UNIVERSE = [LEAD, PULL, WEAK, ...fillers];

const CTX: Accessor<DockPanelContext> = () => ({ market: "india" });

function MountSpec(props: { ctx?: Accessor<DockPanelContext>; initialSettings?: Record<string, unknown> }) {
  const spec = getPanelSpec("screener.setupboard");
  if (!spec) return <div data-testid="missing-spec" />;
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

function renderPanel(initialSettings?: Record<string, unknown>) {
  return render(() => (
    <UIProvider>
      <MountSpec initialSettings={initialSettings} />
    </UIProvider>
  ));
}

beforeEach(() => {
  ctl.setRows([]);
  ctl.setLoading(false);
  ctl.setError(null);
  ctl.stale = false;
  ctl.refresh.mockClear();
  ctl.dockOpen.mockClear();
  ctl.settingsPatches = [];
});

afterEach(() => cleanup());

const crit = (row: MarketRow, pct: number | null, id: SwingCriterionId) =>
  evaluateSwingCriteria(row, pct).find((c) => c.id === id)!;

/* ------------------------------------------------------------------ */
/* Pure functions                                                      */
/* ------------------------------------------------------------------ */

describe("perf1mPercentile", () => {
  it("ranks by position among the sorted 1M returns", () => {
    const sorted = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    expect(perf1mPercentile(sorted, 0)).toBe(0);
    expect(perf1mPercentile(sorted, 9)).toBe(100);
    expect(perf1mPercentile(sorted, 5)).toBeCloseTo((100 * 5) / 9, 10);
  });

  it("counts strictly-below for ties", () => {
    expect(perf1mPercentile([1, 2, 2, 3], 2)).toBeCloseTo(100 / 3, 10);
  });

  it("null value or empty universe has no percentile; a lone value is 100", () => {
    expect(perf1mPercentile([1, 2], null)).toBeNull();
    expect(perf1mPercentile([], 5)).toBeNull();
    expect(perf1mPercentile([7], 7)).toBe(100);
    expect(perf1mPercentile([1, 2], Number.NaN)).toBeNull();
  });
});

describe("evaluateSwingCriteria — boundaries and null handling", () => {
  it("trend stack: flags + SMA20>SMA50, missing averages fail", () => {
    expect(crit(baseRow("A"), 90, "trend").passed).toBe(true);
    // smaCount is ignored: shipped 0 with true flags still passes.
    expect(crit(baseRow("A", { smaCount: 0 }), 90, "trend").passed).toBe(true);
    // Shipped 3 cannot rescue false flags.
    expect(crit(baseRow("A", { aboveSma20: false, smaCount: 3 }), 90, "trend").passed).toBe(false);
    // Null flags fall back to the shipped values.
    expect(
      crit(baseRow("A", { aboveSma20: null, aboveSma50: null }), 90, "trend").passed,
    ).toBe(true);
    // Missing SMA20 fails even when flags say true.
    expect(crit(baseRow("A", { sma20: null }), 90, "trend").passed).toBe(false);
    // Averages not stacking fails.
    expect(
      crit(baseRow("A", { sma20: 95, sma50: 100, aboveSma20: true, aboveSma50: true }), 90, "trend").passed,
    ).toBe(false);
  });

  it("RS 1M percentile: 70 passes, below and null fail", () => {
    expect(crit(baseRow("A"), 70, "rs1m").passed).toBe(true);
    expect(crit(baseRow("A"), 69.9, "rs1m").passed).toBe(false);
    expect(crit(baseRow("A"), null, "rs1m").passed).toBe(false);
  });

  it("relative volume: 1.5 passes, below and null fail", () => {
    expect(crit(baseRow("A", { relativeVolume: 1.5 }), 90, "relVol").passed).toBe(true);
    expect(crit(baseRow("A", { relativeVolume: 1.49 }), 90, "relVol").passed).toBe(false);
    expect(crit(baseRow("A", { relativeVolume: null }), 90, "relVol").passed).toBe(false);
  });

  it("RSI: 45–70 inclusive passes, outside and null fail", () => {
    expect(crit(baseRow("A", { rsi: 45 }), 90, "rsi").passed).toBe(true);
    expect(crit(baseRow("A", { rsi: 70 }), 90, "rsi").passed).toBe(true);
    expect(crit(baseRow("A", { rsi: 44.9 }), 90, "rsi").passed).toBe(false);
    expect(crit(baseRow("A", { rsi: 70.1 }), 90, "rsi").passed).toBe(false);
    expect(crit(baseRow("A", { rsi: null }), 90, "rsi").passed).toBe(false);
  });

  it("ADX: 20 passes, below and null fail", () => {
    expect(crit(baseRow("A", { adx: 20 }), 90, "adx").passed).toBe(true);
    expect(crit(baseRow("A", { adx: 19.9 }), 90, "adx").passed).toBe(false);
    expect(crit(baseRow("A", { adx: null }), 90, "adx").passed).toBe(false);
  });

  it("52W position: 55–98 inclusive passes, outside and null fail", () => {
    expect(crit(baseRow("A", { pos52w: 55 }), 90, "pos52").passed).toBe(true);
    expect(crit(baseRow("A", { pos52w: 98 }), 90, "pos52").passed).toBe(true);
    expect(crit(baseRow("A", { pos52w: 54.9 }), 90, "pos52").passed).toBe(false);
    expect(crit(baseRow("A", { pos52w: 98.1 }), 90, "pos52").passed).toBe(false);
    expect(crit(baseRow("A", { pos52w: null }), 90, "pos52").passed).toBe(false);
  });

  it("chip details carry the row's own figures", () => {
    const results = evaluateSwingCriteria(baseRow("A"), 88.9);
    expect(results.find((c) => c.id === "rs1m")?.detail).toBe("RS 1M 89");
    expect(results.find((c) => c.id === "relVol")?.detail).toBe("RelVol 2.0×");
    expect(results.find((c) => c.id === "pos52")?.detail).toBe("Pos52 90%");
  });
});

describe("derived figures", () => {
  it("extension vs SMA20 needs both operands and a positive SMA20", () => {
    expect(extensionVsSma20Pct(baseRow("A", { close: 99, sma20: 100 }))).toBeCloseTo(-1, 10);
    expect(extensionVsSma20Pct(baseRow("A", { sma20: null }))).toBeNull();
    expect(extensionVsSma20Pct(baseRow("A", { close: null }))).toBeNull();
    expect(extensionVsSma20Pct(baseRow("A", { sma20: 0 }))).toBeNull();
  });

  it("off-52W-high is the shipped raw signed percent, never the pct rank", () => {
    expect(off52wHighPct(baseRow("A", { to52wHighPct: -3.5 }))).toBe(-3.5);
    expect(off52wHighPct(baseRow("A", { to52wHighPct: null }))).toBeNull();
    expect(off52wHighPct(baseRow("A", { to52wHighPct: Number.NaN }))).toBeNull();
  });
});

describe("setup-type membership", () => {
  it("near-high breakout uses raw to52wHighPct ≥ −5%, ignoring pct.off52wHigh rank", () => {
    expect(isNearHighBreakout(baseRow("A", { to52wHighPct: -5 }))).toBe(true);
    expect(isNearHighBreakout(baseRow("A", { to52wHighPct: -5.1 }))).toBe(false);
    expect(isNearHighBreakout(baseRow("A", { to52wHighPct: null }))).toBe(false);
    // Rank says top of sector, raw gap says −50%: not a breakout.
    expect(
      isNearHighBreakout(baseRow("A", { to52wHighPct: -50, pct: { off52wHigh: 0.99 } })),
    ).toBe(false);
    // Rank says bottom, raw gap −2%: breakout.
    expect(
      isNearHighBreakout(baseRow("A", { to52wHighPct: -2, pct: { off52wHigh: 0.01 } })),
    ).toBe(true);
  });

  it("pullback: extension band, above-SMA50 flag, flag count ≥ 2", () => {
    expect(isPullbackToSma20(PULL)).toBe(true);
    // Extension exactly +3 passes; +3.1 fails.
    expect(isPullbackToSma20(baseRow("A", { close: 103, sma20: 100 }))).toBe(true);
    expect(isPullbackToSma20(baseRow("A", { close: 103.1, sma20: 100 }))).toBe(false);
    // Extension exactly −2 passes.
    expect(
      isPullbackToSma20(baseRow("A", { close: 98, sma20: 100, aboveSma20: false })),
    ).toBe(true);
    // Below SMA50 flag fails even inside the band.
    expect(isPullbackToSma20(baseRow("A", { close: 99, sma20: 100, aboveSma50: false }))).toBe(false);
    // Only one true flag fails even when a stale smaCount claims 3.
    expect(
      isPullbackToSma20(
        baseRow("A", { close: 99, sma20: 100, aboveSma200: false, aboveSma20: false, smaCount: 3 }),
      ),
    ).toBe(false);
    // Missing SMA20 has no extension: excluded.
    expect(isPullbackToSma20(baseRow("A", { sma20: null }))).toBe(false);
  });

  it("RS leader: percentile ≥ 90", () => {
    expect(isRsLeader(90)).toBe(true);
    expect(isRsLeader(89.9)).toBe(false);
    expect(isRsLeader(null)).toBe(false);
  });
});

describe("buildSwingBoard", () => {
  it("keeps rows passing ≥4 of 6, ranked by 1M percentile desc", () => {
    const board = buildSwingBoard(UNIVERSE);
    expect(board.map((c) => c.row.symbol)).toEqual(["LEAD", "PULL"]);
    expect(board[0]?.passedCount).toBe(6);
    expect(board[1]?.passedCount).toBe(5);
    expect(board[1]?.criteria.find((c) => c.id === "trend")?.passed).toBe(false);
    expect(board[0]?.setups).toEqual(["nearHigh", "rsLeader"]);
    expect(board[1]?.setups).toEqual(["pullback"]);
  });

  it("exactly 4 passes joins, 3 does not", () => {
    const four = baseRow("FOUR", { rsi: 30, adx: 5 }); // rs/trend/relVol/pos52 pass
    const three = baseRow("THREE", { rsi: 30, adx: 5, relativeVolume: 0.4 });
    const board = buildSwingBoard([four, three, ...fillers]);
    expect(board.map((c) => c.row.symbol)).toContain("FOUR");
    expect(board.map((c) => c.row.symbol)).not.toContain("THREE");
  });

  it("RS percentile reads perf1m (1-month), never change1m (1-minute)", () => {
    // perf1m −5 is the bottom of this universe despite a huge 1-minute move.
    const trap = baseRow("TRAP", { change1m: 99, perf1m: -5 });
    const board = buildSwingBoard([trap, LEAD, PULL]);
    const found = board.find((c) => c.row.symbol === "TRAP");
    expect(found?.perf1mPct).toBe(0);
    expect(found?.criteria.find((c) => c.id === "rs1m")?.passed).toBe(false);
  });

  it("a row with no 1M return has no percentile and ranks last", () => {
    const noPerf = baseRow("NOPF", { perf1m: null });
    const board = buildSwingBoard([noPerf, ...UNIVERSE]);
    expect(board[board.length - 1]?.row.symbol).toBe("NOPF");
    expect(board[board.length - 1]?.perf1mPct).toBeNull();
  });

  it("ties on percentile break by symbol for a stable order", () => {
    const b = baseRow("BBB", { perf1m: 5 });
    const a = baseRow("AAA", { perf1m: 5 });
    const board = buildSwingBoard([b, a]);
    expect(board.map((c) => c.row.symbol)).toEqual(["AAA", "BBB"]);
  });
});

describe("filter / count / cap", () => {
  it("counts each setup type over the board", () => {
    const board = buildSwingBoard(UNIVERSE);
    expect(countSwingSetups(board)).toEqual({ all: 2, nearHigh: 1, pullback: 1, rsLeader: 1 });
    expect(filterSwingSetups(board, "pullback").map((c) => c.row.symbol)).toEqual(["PULL"]);
    expect(filterSwingSetups(board, "all")).toHaveLength(2);
  });

  it("caps at 60 by default and respects an explicit limit", () => {
    const many = Array.from({ length: 70 }, (_, i) => baseRow(`S${i}`, { perf1m: i }));
    const board = buildSwingBoard(many);
    expect(board).toHaveLength(70);
    expect(capSwingSetups(board)).toHaveLength(SWING_MAX_ROWS);
    expect(capSwingSetups(board)[0]?.row.symbol).toBe("S69");
    expect(capSwingSetups(board, 3)).toHaveLength(3);
    expect(capSwingSetups(board, -1)).toHaveLength(0);
  });
});

describe("settings parser", () => {
  it("accepts only known filter ids", () => {
    expect(parseSwingSetupSettings({ filter: "pullback" })).toEqual({ filter: "pullback" });
    expect(parseSwingSetupSettings({ filter: "bogus" })).toEqual({});
    expect(parseSwingSetupSettings({ filter: 3 })).toEqual({});
    expect(parseSwingSetupSettings(null)).toEqual({});
    expect(parseSwingSetupSettings("pullback")).toEqual({});
  });

  it("serializes to a one-key patch that parses back", () => {
    const patch = serializeSwingSetupSettings({ filter: "rsLeader" });
    expect(patch).toEqual({ filter: "rsLeader" });
    expect(parseSwingSetupSettings(patch)).toEqual({ filter: "rsLeader" });
  });
});

/* ------------------------------------------------------------------ */
/* Render (spec-mounted through the registry, hub mocked at boundary)  */
/* ------------------------------------------------------------------ */

describe("screener.setupboard — registration", () => {
  it("resolves with the shipped id/page/title/requires", () => {
    const spec = getPanelSpec("screener.setupboard");
    expect(spec?.id).toBe("screener.setupboard");
    expect(spec?.page).toBe("screener");
    expect(spec?.title).toBe("SWING SETUP BOARD");
    expect(spec?.requires).toEqual([]);
    expect(WINDOW_PANEL_TYPES.has("screener.setupboard")).toBe(true);
  });
});

describe("screener.setupboard — render", () => {
  it("shows ranked rows with passing criterion chips, figures, and pass counts", async () => {
    ctl.setRows(UNIVERSE);
    renderPanel();
    const lead = await screen.findByTestId("swing-setup-row-LEAD");
    const pull = screen.getByTestId("swing-setup-row-PULL");
    expect(screen.queryByTestId("swing-setup-row-WEAK")).not.toBeInTheDocument();

    // Ranked by 1M percentile desc: LEAD precedes PULL in the list.
    expect(lead.compareDocumentPosition(pull) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(within(lead).getByTestId("swing-setup-chip-LEAD-trend")).toHaveTextContent("Trend stack");
    expect(within(lead).getByTestId("swing-setup-chip-LEAD-rs1m")).toHaveTextContent("RS 1M 100");
    expect(within(lead).getByTestId("swing-setup-chip-LEAD-relVol")).toHaveTextContent("RelVol 2.0×");
    expect(within(lead).getByTestId("swing-setup-chip-LEAD-rsi")).toHaveTextContent("RSI 60");
    expect(within(lead).getByTestId("swing-setup-chip-LEAD-adx")).toHaveTextContent("ADX 25");
    expect(within(lead).getByTestId("swing-setup-chip-LEAD-pos52")).toHaveTextContent("Pos52 90%");
    expect(within(lead).getByTestId("swing-setup-passed-LEAD")).toHaveTextContent("6/6");
    expect(within(lead).getByTestId("swing-setup-perf1m-LEAD")).toHaveTextContent("1M +9.0%");
    expect(within(lead).getByTestId("swing-setup-off52-LEAD")).toHaveTextContent("Off52H -2.0%");
    expect(within(lead).getByTestId("swing-setup-ext-LEAD")).toHaveTextContent("ExtSMA20 +9.1%");

    // Failed criteria render no chip; the count still says 5/6.
    expect(within(pull).queryByTestId("swing-setup-chip-PULL-trend")).not.toBeInTheDocument();
    expect(within(pull).getByTestId("swing-setup-chip-PULL-rs1m")).toBeInTheDocument();
    expect(within(pull).getByTestId("swing-setup-passed-PULL")).toHaveTextContent("5/6");
    expect(within(pull).getByTestId("swing-setup-ext-PULL")).toHaveTextContent("ExtSMA20 -1.0%");

    expect(screen.getByTestId("swing-setup-subtitle")).toHaveTextContent(
      "Ranked by 1M percentile desc",
    );
    expect(screen.getByTestId("swing-setup-count")).toHaveTextContent("2 setups");
    const refreshBtn = screen.getByTestId("swing-setup-refresh");
    expect(refreshBtn.querySelector("svg")).not.toBeNull();
    expect(refreshBtn.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(refreshBtn).not.toHaveTextContent("⟳");
    expect(refreshBtn.textContent?.trim()).toBe("");
    // Scroll-end padding keeps the last row fully visible at rest.
    expect(screen.getByTestId("swing-setup-list")).toHaveClass("pb-2");
  });

  it("filter chips carry per-type counts and filter the list", async () => {
    ctl.setRows(UNIVERSE);
    renderPanel();
    await screen.findByTestId("swing-setup-row-LEAD");

    expect(screen.getByTestId("swing-setup-filter-all")).toHaveTextContent("All (2)");
    expect(screen.getByTestId("swing-setup-filter-nearHigh")).toHaveTextContent(
      "Near-high breakout (1)",
    );
    expect(screen.getByTestId("swing-setup-filter-pullback")).toHaveTextContent(
      "Pullback to SMA20 (1)",
    );
    expect(screen.getByTestId("swing-setup-filter-rsLeader")).toHaveTextContent("RS leaders (1)");

    fireEvent.click(screen.getByTestId("swing-setup-filter-pullback"));
    await waitFor(() => {
      expect(screen.queryByTestId("swing-setup-row-LEAD")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("swing-setup-row-PULL")).toBeInTheDocument();
    expect(screen.getByTestId("swing-setup-filter-pullback")).toHaveAttribute("aria-pressed", "true");
    // Top counter follows the ACTIVE filter, not the board total (2).
    expect(screen.getByTestId("swing-setup-count")).toHaveTextContent("1 setup");

    // The user change is reported to the settings bag as a one-key patch.
    expect(ctl.settingsPatches).toEqual([{ filter: "pullback" }]);
  });

  it("a persisted filter seeds the initial view from the settings bag", async () => {
    ctl.setRows(UNIVERSE);
    renderPanel({ filter: "rsLeader" });
    await screen.findByTestId("swing-setup-row-LEAD");
    expect(screen.queryByTestId("swing-setup-row-PULL")).not.toBeInTheDocument();
    expect(screen.getByTestId("swing-setup-filter-rsLeader")).toHaveAttribute("aria-pressed", "true");
    // Under the RS-leader filter the counter shows the filtered count (1), not the board total (2).
    expect(screen.getByTestId("swing-setup-count")).toHaveTextContent("1 setup");
  });

  it("row click opens the symbol chart through the dock with its exchange", async () => {
    ctl.setRows(UNIVERSE);
    renderPanel();
    const lead = await screen.findByTestId("swing-setup-row-LEAD");
    fireEvent.click(lead);
    expect(ctl.dockOpen).toHaveBeenCalledTimes(1);
    expect(ctl.dockOpen.mock.calls[0]).toEqual(["LEAD", "chart", "NSE"]);
  });

  it("empty universe shows the honest empty copy", async () => {
    ctl.setRows([WEAK, ...fillers]);
    renderPanel();
    expect(await screen.findByTestId("swing-setup-empty")).toHaveTextContent(
      "No setups pass current criteria in this universe",
    );
  });

  it("loading state renders while the snapshot loads", async () => {
    ctl.setLoading(true);
    renderPanel();
    expect(await screen.findByTestId("swing-setup-loading")).toHaveTextContent(
      "Loading swing setups…",
    );
  });

  it("error state shows the message and retry forces a refresh", async () => {
    ctl.setError(new Error("snapshot down"));
    renderPanel();
    expect(await screen.findByTestId("swing-setup-error")).toHaveTextContent("snapshot down");
    fireEvent.click(screen.getByTestId("swing-setup-error-retry"));
    expect(ctl.refresh).toHaveBeenCalledWith(true);
  });

  it("caps the rendered list at 60 with a showing-more line", async () => {
    const many = Array.from({ length: 70 }, (_, i) => baseRow(`S${i}`, { perf1m: i }));
    ctl.setRows(many);
    renderPanel();
    await screen.findByTestId("swing-setup-row-S69");
    expect(screen.getAllByTestId(/^swing-setup-row-/)).toHaveLength(SWING_MAX_ROWS);
    expect(screen.getByTestId("swing-setup-showing-more")).toHaveTextContent("Showing 60 of 70");
    expect(screen.queryByTestId("swing-setup-row-S0")).not.toBeInTheDocument();
  });
});
