// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";

import {
  fetchChainAt,
  fetchOptionPaperPositions,
  fetchReplayFrames,
  fetchReplaySessions,
  placeOptionPaperOrder,
  previewOptionPaperOrder,
} from "@/api/optionsPaper";
import { fetchChartPreview, previewDaysForDate } from "@/api/chartPreview";
import {
  getOptionsPaperState,
  resetOptionsPaper,
  setPendingOrder,
  upsertPosition,
} from "@/state/optionsPaper";
import { setOptionsDockState } from "@/state/optionsDock";
import type {
  OptionPaperOrderRequest,
  OptionPaperPosition,
  OptionReplayResult,
  ReplaySession,
} from "@/types/optionsPaper";
import { OptionsReplayPage } from "./OptionsReplayPage";
import {
  clampEntryTs,
  coverageLine,
  earliestSnapshotTs,
  fmtDay,
  projectedMonthlyExpiries,
  ReplayPanel,
} from "./ReplayPanel";
import { PLAYHEAD_DOT_MARKER_SIZE } from "./legCandles";
import * as palette from "@/ui/palette";
import { typeSize } from "@/ui/typography";
import {
  LOSS_AREA_TINT,
  payoffChartOption,
  pathChartOption,
  PROFIT_AREA_TINT,
} from "./replayCharts";
import { buildPayoff, formatPop } from "@/components/options-dock/PayoffChartCore";
import { toDockLegs } from "@/components/options/PayoffWorkbench";
import { dteYearsBetween } from "@/utils/optionsMath";
import { formatNumberIN } from "@/utils/ui-helpers";

type ChartRow = {
  areaStyle?: { color?: string; opacity?: number };
  markPoint?: { data: Array<{ coord: unknown[] }> };
  markLine?: { data: Array<{ label?: { formatter?: string; backgroundColor?: string } }> };
};
type ChartOption = {
  xAxis: { axisLabel: { fontSize: number } };
  tooltip: {
    backgroundColor: string;
    textStyle: { color: string };
    formatter: (raw: unknown) => string;
  };
  series: ChartRow[];
};

const setChartOption = vi.fn().mockResolvedValue(undefined);
const matrixMocks = vi.hoisted(() => ({
  heatmapProps: {} as Record<string, unknown>,
  notify: vi.fn(),
}));
const tableMocks = vi.hoisted(() => ({
  props: {} as Record<string, unknown>,
}));
const workbenchMocks = vi.hoisted(() => ({
  props: {} as Record<string, unknown>,
}));
const routerMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  searchParams: {} as { underlying?: string; expiry?: string },
  params: {} as { positionId?: string },
}));

vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useNavigate: () => routerMocks.navigate,
    useSearchParams: () => [routerMocks.searchParams],
    useParams: () => routerMocks.params,
  };
});
vi.mock("../report/echartsSolid", () => ({
  createECharts: () => ({ ref: () => {}, setChartOption }),
}));
vi.mock("@/api/optionsPaper", () => ({
  previewOptionPaperOrder: vi.fn(),
  fetchReplayFrames: vi.fn(),
  placeOptionPaperOrder: vi.fn(),
  fetchReplaySessions: vi.fn().mockResolvedValue([]),
  fetchChainAt: vi.fn(),
  fetchOptionPaperPositions: vi.fn().mockResolvedValue([]),
}));
// Real previewDaysForDate passthrough (the panel's days-back window is the
// production computation); only the fetch is stubbed.
vi.mock("@/api/chartPreview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/chartPreview")>();
  return { ...actual, fetchChartPreview: vi.fn() };
});
// The leg panels use the one real chart engine; stub it so happy-dom never
// tries to paint a canvas, and expose what it received for assertions.
vi.mock("@/components/chart/TradingViewChart", () => ({
  TradingViewChart: (props: Record<string, unknown>) => (
    <div
      data-testid="mock-leg-chart"
      data-chart-type={String(props.chartType ?? "")}
      data-candles={Array.isArray(props.candles) ? props.candles.length : 0}
      data-touch-markers={JSON.stringify(props.touchMarkers ?? [])}
      data-mark-lines={JSON.stringify(props.markLines ?? [])}
      data-hide-last-value-tag={String(props.hideLastValueTag ?? false)}
      data-left-offset-bars={String(props.leftOffsetBars ?? "")}
      data-right-offset-bars={String(props.rightOffsetBars ?? "")}
    />
  ),
}));

vi.mock("@/components/options/PayoffHeatmap", async () => {
  const { createEffect } = await import("solid-js");
  return {
    PayoffHeatmap: (props: Record<string, unknown>) => {
      createEffect(() => {
        matrixMocks.heatmapProps = {
          legs: props.legs,
          spot: props.spot,
          expiries: props.expiries,
          iv: props.iv,
          rangePct: props.rangePct,
          asOf: props.asOf,
          selectedExpiry: props.selectedExpiry,
        };
      });
      return (
        <div data-testid="mock-payoff-heatmap">
          <button
            data-testid="mock-select-expiry"
            onClick={() => (props.onSelectExpiry as (expiry: string) => void)("2026-11-23")}
          >
            select expiry
          </button>
          <button
            data-testid="mock-select-cell"
            onClick={() => (props.onSelectCell as (strike: number, expiry: string) => void)(85, "2026-11-23")}
          >
            select cell
          </button>
        </div>
      );
    },
  };
});
vi.mock("@/components/options/PayoffTable", async () => {
  const { createEffect } = await import("solid-js");
  return {
    PayoffTable: (props: Record<string, unknown>) => {
      createEffect(() => {
        tableMocks.props = {
          legs: props.legs,
          spot: props.spot,
          iv: props.iv,
          rangePct: props.rangePct,
          asOf: props.asOf,
        };
      });
      return (
        <div data-testid="mock-payoff-table">
          <div data-testid="mock-table-identity">IRFC · 2026-11-23</div>
          <div data-testid="mock-table-kpi-strip">table KPIs</div>
          <table data-testid="mock-table-grid">
            <thead>
              <tr>
                <th data-testid="mock-table-col-spot">SPOT</th>
                <th data-testid="mock-table-col-0">23 NOV</th>
                <th data-testid="mock-table-col-1">18 DEC</th>
              </tr>
            </thead>
            <tbody>
              <tr data-testid="mock-table-row-82.5"><td>82.50</td><td>—</td><td>—</td></tr>
              <tr data-testid="mock-table-row-85"><td>85.00</td><td>—</td><td>—</td></tr>
            </tbody>
          </table>
          <button
            data-testid="mock-table-select-cell"
            onClick={() => (props.onSelectCell as (strike: number, expiry: string) => void)(85, "2026-11-23")}
          >
            select cell
          </button>
          <button
            data-testid="mock-table-range"
            onClick={() => (props.onRangeChange as (value: number) => void)(3)}
          >
            set range
          </button>
          <button
            data-testid="mock-table-view-pnl"
            onClick={() => (props.onViewChange as (view: string) => void)("pnl$")}
          >
            view pnl
          </button>
          <button
            data-testid="mock-table-view-contract"
            onClick={() => (props.onViewChange as (view: string) => void)("contract value")}
          >
            view contract
          </button>
          <button
            data-testid="mock-table-view-table"
            onClick={() => (props.onViewChange as (view: string) => void)("table")}
          >
            view table
          </button>
        </div>
      );
    },
  };
});
// The workbench renders its own ECharts canvas; stub the loader so no real
// echarts import runs in happy-dom. The component itself stays real so the KPI
// values under test come from the same model as production.
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({
    init: vi.fn(() => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() })),
  })),
}));
// Spy wrapper: capture the wiring props while delegating rendering to the real
// workbench (its legacy testids are what the assertions below read).
vi.mock("@/components/options/PayoffWorkbench", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/options/PayoffWorkbench")>();
  const { createEffect } = await import("solid-js");
  return {
    ...actual,
    PayoffWorkbench: (props: Record<string, any>) => {
      createEffect(() => {
        workbenchMocks.props = {
          legs: props.legs,
          spot: props.spot,
          ivVolPoints: props.ivVolPoints,
          asOf: props.asOf,
          expiry: props.expiry,
          rangePct: props.rangePct,
          chanceLabel: props.chanceLabel,
        };
      });
      return <actual.PayoffWorkbench {...(props as any)} />;
    },
  };
});
vi.mock("@/ui/notifications", () => ({ showNotification: matrixMocks.notify }));

const preview = vi.mocked(previewOptionPaperOrder);
const frames = vi.mocked(fetchReplayFrames);
const place = vi.mocked(placeOptionPaperOrder);
const replaySessions = vi.mocked(fetchReplaySessions);
const chainAt = vi.mocked(fetchChainAt);
const fetchPositions = vi.mocked(fetchOptionPaperPositions);
const fetchSpot = vi.mocked(fetchChartPreview);

const request: OptionPaperOrderRequest = {
  underlying: "IRFC",
  expiry: "2026-11-23",
  source: "replay",
  entryTs: "2026-11-17T09:47:00+05:30",
  legs: [
    { action: "BUY", opt: "CE", strike: 82.5, lots: 1 },
    { action: "SELL", opt: "CE", strike: 85, lots: 1 },
  ],
};

const replay: OptionReplayResult = {
  positionId: null,
  underlying: "IRFC",
  expiry: "2026-11-23",
  source: "replay",
  legs: [
    {
      key: "82.5-CE",
      action: "BUY",
      opt: "CE",
      strike: 82.5,
      lots: 1,
      qty: 5425,
      entryPremium: 4.8,
      entryCosts: 50.25,
      entryCostBreakdown: { brokerage: 20, gst: 30.25 },
      costsVersion: "2026-09",
    },
    {
      key: "85-CE",
      action: "SELL",
      opt: "CE",
      strike: 85,
      lots: 1,
      qty: 5425,
      entryPremium: 0.5,
      entryCosts: 38,
      entryCostBreakdown: { brokerage: 20, exchange: 18 },
      costsVersion: "2026-09",
    },
  ],
  frames: [
    {
      t: "2026-11-17T09:48:00+05:30",
      spot: 82.5,
      marks: { "82.5-CE": 4.8, "85-CE": 0 },
      priced: true,
      grossPnl: 0,
      netPnl: -125,
      netDebit: 2400,
      equity: -125,
      // chargesBooked 77.5 ≠ frame gross−net (125); per-leg nets below are
      // likewise not derivable from frame aggregates or mark moves.
      chargesBooked: 77.5,
      maxDrawdown: 317,
      legs: {
        "82.5-CE": { grossPnl: 10, entryCostsBooked: 33.25, netPnl: -123.5 },
        "85-CE": { grossPnl: -20, entryCostsBooked: 44.25, netPnl: -64.25 },
      },
    },
    {
      t: "2026-11-17T09:49:00+05:30",
      spot: 83,
      marks: { "82.5-CE": 5.1, "85-CE": 0.1 },
      priced: true,
      grossPnl: 100,
      netPnl: -25,
      netDebit: 2400,
      equity: -25,
      chargesBooked: 77.5,
      maxDrawdown: 317,
      legs: {
        "82.5-CE": { grossPnl: 180, entryCostsBooked: 33.25, netPnl: 146.75 },
        "85-CE": { grossPnl: -55, entryCostsBooked: 44.25, netPnl: -99.25 },
      },
    },
  ],
  summary: {
    realized: 0,
    unrealized: -25,
    total: -25,
    maxDrawdown: 125,
    costs: 125,
    entryCosts: 88.25,
    costsVersion: "2026-09",
  },
  coverage: { frames: 2, first: "2026-11-17T09:48:00+05:30", last: "2026-11-17T09:49:00+05:30", gaps: 0 },
  payoff: { spots: [80, 85, 90], expiry: [-2400, 100, 2600] },
  breakevens: [84.9],
  netDebit: 2400,
  maxProfit: 2600,
  maxLoss: 2400,
  skipped: null,
};

// Normalized chain-at snapshot (wire rows already mapped by the API layer):
// spot 25744 makes 25700 the ATM strike for the default buy call.
const chainSnapshot = {
  t: "2026-12-08T09:15:00+05:30",
  spot: 25744,
  expiry: "2026-12-08",
  source: "snapshot",
  gaps: 0,
  legs: [
    { strike: 25600, ceLtp: 182.5, peLtp: 11.2, ceOi: 1200, peOi: 9800 },
    { strike: 25700, ceLtp: 121.4, peLtp: 58.9, ceOi: 2400, peOi: 8600 },
    { strike: 25800, ceLtp: 68.3, peLtp: 139.6, ceOi: 3100, peOi: 7200 },
  ],
};

// Chart-preview fixture for the SPOT tab (naive IST wall-clock times, as the
// endpoint returns them). Playhead 09:49 clips to the 09:15 + 09:45 candles;
// the prior-day row must be session-filtered out.
const spotPreview = {
  symbol: "IRFC",
  timeframe: 5,
  total_candles: 5,
  orb_zones: [],
  pivot_levels: [],
  candles: [
    { time: "2026-11-16T15:25", date: "2026-11-16", time_str: "15:25", open: 81.9, high: 82.1, low: 81.8, close: 82.0, volume: 500 },
    { time: "2026-11-17T09:15", date: "2026-11-17", time_str: "09:15", open: 82.4, high: 82.6, low: 82.3, close: 82.5, volume: 900 },
    { time: "2026-11-17T09:45", date: "2026-11-17", time_str: "09:45", open: 82.7, high: 83.0, low: 82.6, close: 82.9, volume: 700 },
    { time: "2026-11-17T09:50", date: "2026-11-17", time_str: "09:50", open: 82.9, high: 83.2, low: 82.8, close: 83.1, volume: 650 },
    { time: "2026-11-17T09:55", date: "2026-11-17", time_str: "09:55", open: 83.1, high: 83.3, low: 83.0, close: 83.2, volume: 600 },
  ],
};

const position: OptionPaperPosition = {
  id: 9,
  uuid: "pos-9",
  userId: 1,
  source: "replay",
  status: "open",
  underlying: "IRFC",
  expiry: "2026-11-23",
  name: "",
  entryTs: "2026-11-17T09:47:00+05:30",
  entrySpot: 82.4,
  lots: 1,
  netDebit: 2400,
  costsEst: 125,
  maxProfit: 2600,
  maxLoss: 2400,
  breakevens: [84.9],
  realizedPnl: 0,
  closeReason: null,
  closedAt: null,
  notes: "",
  comment: "",
  legs: [],
  unrealizedPnl: -25,
  totalPnl: -25,
  markSpot: 83,
  markTs: "2026-11-17T09:49:00+05:30",
  dte: 1,
  createdAt: "2026-11-17T09:47:00+05:30",
  updatedAt: "2026-11-17T09:49:00+05:30",
};

const ASOF_LAST_FRAME = "2026-11-17T09:49:00+05:30";

function workbenchInr(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : value < 0 ? "-" : ""}₹${formatNumberIN(Math.abs(value))}`;
}

// The single-thumb DS Slider carries the testid on its one thumb and accepts
// keyboard Home/End there; happy-dom has no track geometry, so pointer
// dragging is covered by the primitive's own suite.
function moveSlider(testId: string, key: "Home" | "End") {
  fireEvent.keyDown(screen.getByTestId(testId), { key });
}

/** The snapshot the workbench derives from the same props ReplayPanel passes. */
function workbenchSnapshot(ivVolPoints: number | null = null, spot = 83, rangePct = 8) {
  const legs = toDockLegs(
    [
      { action: "BUY", opt: "CE", strike: 82.5, qty: 5425, entryPremium: 4.8 },
      { action: "SELL", opt: "CE", strike: 85, qty: 5425, entryPremium: 0.5 },
    ],
    "2026-11-23",
  );
  const iv = ivVolPoints != null && Number.isFinite(ivVolPoints) && ivVolPoints > 0
    ? ivVolPoints / 100
    : Number.NaN;
  return buildPayoff(legs, spot, iv, dteYearsBetween(ASOF_LAST_FRAME, "2026-11-23"), {
    widthPct: rangePct,
  })!;
}

describe("ReplayPanel", () => {
  beforeEach(() => {
    resetOptionsPaper();
    vi.clearAllMocks();
    matrixMocks.heatmapProps = {};
    tableMocks.props = {};
    workbenchMocks.props = {};
    setOptionsDockState("chain", null);
    setOptionsDockState("expiries", []);
    routerMocks.navigate.mockClear();
    routerMocks.searchParams = {};
    routerMocks.params = {};
    preview.mockResolvedValue(replay);
    chainAt.mockResolvedValue(chainSnapshot);
    fetchSpot.mockResolvedValue(spotPreview);
    frames.mockResolvedValue(replay);
    place.mockResolvedValue({ dryRun: false, position, replay: null });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // A real 390px viewport matches both the tablet and the compact breakpoint.
  function stubNarrowViewport() {
    vi.stubGlobal("matchMedia", vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("max-width: 639px") || query.includes("max-width: 479px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })));
  }

  test("renders an empty state with no pending structure", () => {
    render(() => <ReplayPanel />);
    expect(screen.getByTestId("replay-empty")).toBeInTheDocument();
    expect(preview).not.toHaveBeenCalled();
  });

  test("desktop shell is viewport-fixed; below 1280px the page scrolls instead of trapping content", () => {
    render(() => <OptionsReplayPage />);
    const shell = screen.getByTestId("options-replay-page");
    expect(shell).toHaveClass("h-full", "min-h-0", "flex", "flex-col");
    expect(shell.className).toContain("overflow-y-auto");
    expect(shell.className).toContain("min-[1280px]:overflow-hidden");

    const panel = screen.getByTestId("options-replay-panel");
    expect(panel).toHaveClass("min-h-0", "flex-col");
    // Definite height only at >=1280px; below that content-height so the
    // page scrolls — except the 1024-1279px embed band, where the host
    // shell is overflow-hidden and the panel scrolls internally instead
    // of clipping unreachable (indefinite full-page host: h-full = auto).
    expect(panel.className).toContain("h-auto");
    expect(panel.className).toContain("min-[1280px]:h-full");
    expect(panel.className).toContain("min-[1024px]:max-[1279px]:h-full");
    expect(panel.className).toContain("min-[1024px]:max-[1279px]:overflow-y-auto");
    expect(panel.className.split(/\s+/)).not.toContain("overflow-y-auto");
    expect(panel.className).not.toContain("overflow-hidden");
  });

  test("empty header names the missing structure instead of an em-dash meta", () => {
    render(() => <ReplayPanel />);
    const panel = screen.getByTestId("options-replay-panel");
    expect(panel).not.toHaveTextContent("—");

    const meta = screen.getByTestId("replay-meta");
    expect(meta).toHaveTextContent("No structure selected");
    expect(meta.style.gap).toBe("8px");
    const symbol = screen.getByTestId("replay-symbol-chip");
    expect(symbol).toHaveTextContent("No structure selected");
    expect(symbol.style.color).toBe("var(--ui-badge-muted-main)");
    expect(screen.queryByTestId("replay-expiry-chip")).toBeNull();
    expect(screen.queryByTestId("replay-commit-badge")).toBeNull();
  });

  test("deep-link query seeds the header chips even with no pending structure", () => {
    routerMocks.searchParams = { underlying: "IRFC", expiry: "2026-11-23" };
    render(() => <OptionsReplayPage />);

    const meta = screen.getByTestId("replay-meta");
    expect(screen.getByTestId("replay-symbol-chip")).toHaveTextContent("IRFC");
    expect(screen.getByTestId("replay-expiry-chip")).toHaveTextContent(`Expiry ${fmtDay("2026-11-23")}`);
    expect(meta).not.toHaveTextContent("No structure selected");
    expect(screen.queryByTestId("replay-commit-badge")).toBeNull();
    expect(screen.queryByTestId("replay-source-badge")).toBeNull();

    // The hint-only deep link opens the filled launcher grid (sessions
    // still loading here), with the Dock CTA in its right column.
    expect(screen.queryByTestId("replay-empty")).toBeNull();
    expect(screen.getByTestId("replay-launcher-grid")).toBeInTheDocument();
    expect(screen.getByTestId("replay-open-dock")).toBeInTheDocument();
    expect(preview).not.toHaveBeenCalled();
    expect(frames).not.toHaveBeenCalled();
  });

  test("an underlying-only deep link becomes a replay launcher with the last session", async () => {
    replaySessions.mockResolvedValueOnce([
      { underlying: "AXISBANK", expiry: "2026-12-11", date: "2026-12-04", source: "snapshot", frames: 42 },
      { underlying: "AXISBANK", expiry: "2026-11-27", date: "2026-11-20", source: "snapshot", frames: 30 },
      { underlying: "NIFTY", expiry: "2026-12-11", date: "2026-12-05", source: "snapshot", frames: 9 },
    ]);
    routerMocks.searchParams = { underlying: "AXISBANK" };
    render(() => <OptionsReplayPage />);

    // Sessions render as clickable two-line rows (date desc); dead text gone.
    const session = await screen.findByTestId("replay-launcher-session-AXISBANK-2026-12-11");
    expect(session.tagName).toBe("BUTTON");
    expect(session.className).toContain("flex-col");
    expect(session.className).toContain("items-start");
    expect(session.className).toContain("text-left");
    expect(session.className).toContain("whitespace-normal");
    // Inline height:auto overrides the sm box's fixed 30px height; py-2 +
    // py-2 + min-h-13 (52px spacing token) give both lines room.
    expect((session as HTMLElement).style.height).toBe("auto");
    expect(session.className).toContain("py-2");
    expect(session.className).toContain("min-h-13");
    expect(session).toHaveTextContent(
      `AXISBANK · recorded ${fmtDay("2026-12-04")} · expiry ${fmtDay("2026-12-11")} · 42 chain snapshots recorded that day`,
    );
    expect(session).toHaveTextContent("Replay as a buy call at the 09:15 ATM strike");
    expect(session.querySelectorAll("span")).toHaveLength(2);
    // Each line wraps inside the pill instead of inheriting nowrap.
    for (const span of Array.from(session.querySelectorAll("span"))) {
      expect(span.className).toContain("block");
      expect(span.className).toContain("w-full");
      expect(span.className).toContain("whitespace-normal");
      expect(span.className).toContain("break-words");
      expect(span.className).toContain("text-left");
    }
    expect(session.querySelectorAll("span")[1]?.className).toContain("text-fin-text-muted");
    expect(screen.getByTestId("replay-launcher-session-AXISBANK-2026-11-27")).toHaveTextContent(
      "30 chain snapshots recorded that day",
    );
    expect(screen.queryByTestId("replay-launcher-session")).toBeNull();
    expect(screen.queryByTestId("replay-launcher-session-NIFTY-2026-12-11")).toBeNull();
    const list = screen.getByTestId("replay-launcher-list");
    // The list fills the panel and scrolls internally (no capped-height
    // column floating in the void); it is a keyboard-focusable region.
    expect(list.className).toContain("flex-1");
    expect(list.className).toContain("overflow-y-auto");
    expect(list.className).toContain("min-h-0");
    expect(list.className).not.toContain("max-h-56");
    expect(list).toHaveAttribute("role", "region");
    expect(list).toHaveAttribute("tabindex", "0");
    expect(list.className).toContain("ring-inset");
    expect(session.className).toContain("shrink-0");
    // Single-view grid with guidance column at desktop widths.
    const launcherGrid = screen.getByTestId("replay-launcher-grid");
    expect(launcherGrid.className).toContain("min-[1280px]:grid");
    expect(launcherGrid.className).toContain("min-[1280px]:grid-cols-[minmax(0,1fr)_360px]");
    expect(screen.getByTestId("replay-launcher-steps")).toHaveTextContent("How replay works");
    // One full-height rail panel (steps + CTA sections inside), matching
    // the session panel's bottom edge instead of floating content cards.
    const rail = screen.getByTestId("replay-launcher-rail");
    expect(rail.className).toContain("h-full");
    expect(rail.className.split(/\s+/)).toEqual(expect.arrayContaining(["flex", "flex-col", "min-h-0", "overflow-hidden"]));
    expect(rail.className).toContain("max-[1279px]:h-auto");
    expect(rail.contains(screen.getByTestId("replay-launcher-steps"))).toBe(true);
    expect(rail.contains(screen.getByTestId("replay-open-dock"))).toBe(true);
    expect(screen.getByTestId("replay-launcher-count")).toHaveTextContent("2 recorded sessions");
    expect(screen.getByTestId("replay-launcher-divider").className).toContain("mt-1");
    // Step hierarchy: 1 · heading over the rows, 2 · divider over the demoted
    // Dock button; the EmptyState shell yields entirely so nothing repeats.
    const heading = screen.getByTestId("replay-launcher-heading");
    expect(heading).toHaveTextContent("1 · Pick a recorded day");
    expect(screen.getByTestId("replay-launcher-divider")).toHaveTextContent("2 · Or build your own structure");
    expect(screen.queryByTestId("replay-empty")).toBeNull();
    const dock = screen.getByTestId("replay-open-dock");
    expect(heading.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(session.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Divider renders after the (clipping) list in flow — never over a row.
    expect(
      list.compareDocumentPosition(screen.getByTestId("replay-launcher-divider")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(dock).toHaveTextContent("Build a structure in the Options Dock");
    expect(dock.className).toContain("bg-transparent");

    fireEvent.click(dock);
    expect(routerMocks.navigate).toHaveBeenCalledWith("/options?underlying=AXISBANK");
  });

  test("launcher rows append the usable-frames suffix only when it differs from frames", async () => {
    replaySessions.mockResolvedValueOnce([
      { underlying: "AXISBANK", expiry: "2026-12-11", date: "2026-12-04", source: "snapshot", frames: 42, usableFrames: 30 },
      { underlying: "AXISBANK", expiry: "2026-11-27", date: "2026-11-20", source: "snapshot", frames: 30, usableFrames: 30 },
    ]);
    render(() => <ReplayPanel enableLauncher hintUnderlying="AXISBANK" />);

    const differing = await screen.findByTestId("replay-launcher-session-AXISBANK-2026-12-11");
    expect(differing).toHaveTextContent("42 chain snapshots recorded that day");
    expect(differing).toHaveTextContent("30 usable for this expiry");
    const equal = screen.getByTestId("replay-launcher-session-AXISBANK-2026-11-27");
    expect(equal).toHaveTextContent("30 chain snapshots recorded that day");
    expect(equal.textContent).not.toContain("usable for this expiry");
  });

  test("clicking a session row asks for confirmation before opening the ATM buy call", async () => {
    replaySessions.mockResolvedValueOnce([
      { underlying: "NIFTY", expiry: "2026-12-08", date: "2026-12-08", source: "snapshot", frames: 6 },
    ]);
    routerMocks.searchParams = { underlying: "NIFTY", expiry: "2026-12-08" };
    render(() => <OptionsReplayPage />);

    const row = await screen.findByTestId("replay-launcher-session-NIFTY-2026-12-08");
    expect(row).toHaveTextContent("6 chain snapshots recorded that day");
    fireEvent.click(row);

    // The confirm step: nothing is set pending and no replay loads yet.
    const confirm = await screen.findByTestId("replay-launcher-confirm");
    expect(confirm).toHaveTextContent(
      `This starts a paper BUY of ATM 25,700 CE ×1 lot from the ${fmtDay("2026-12-08")} recording (entry 09:15). Your current Dock structure won't be used.`,
    );
    expect(getOptionsPaperState().pendingOrder).toBeNull();
    expect(preview).not.toHaveBeenCalled();
    expect(screen.getByTestId("replay-launcher-confirm-start")).toHaveTextContent("Start replay");

    fireEvent.click(screen.getByTestId("replay-launcher-confirm-start"));

    // The panel leaves the empty state on the existing preview path.
    await screen.findByTestId("replay-playback");
    expect(chainAt).toHaveBeenCalledTimes(1);
    expect(chainAt).toHaveBeenCalledWith("NIFTY", "2026-12-08", "09:15");
    const previewArg = preview.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(previewArg).toMatchObject({
      underlying: "NIFTY",
      expiry: "2026-12-08",
      source: "replay",
      entryTs: "2026-12-08T09:15:00+05:30",
      legs: [{ action: "BUY", opt: "CE", strike: 25700, lots: 1 }],
    });
    expect(screen.queryByTestId("replay-empty")).toBeNull();
  });

  test("cancelling the launcher confirm keeps the rows and sets no pending order", async () => {
    replaySessions.mockResolvedValueOnce([
      { underlying: "NIFTY", expiry: "2026-12-08", date: "2026-12-08", source: "snapshot", frames: 6 },
    ]);
    routerMocks.searchParams = { underlying: "NIFTY", expiry: "2026-12-08" };
    render(() => <OptionsReplayPage />);

    fireEvent.click(await screen.findByTestId("replay-launcher-session-NIFTY-2026-12-08"));
    await screen.findByTestId("replay-launcher-confirm");
    fireEvent.click(screen.getByTestId("replay-launcher-confirm-cancel"));

    expect(screen.queryByTestId("replay-launcher-confirm")).toBeNull();
    expect(screen.getByTestId("replay-launcher-session-NIFTY-2026-12-08")).toBeInTheDocument();
    expect(getOptionsPaperState().pendingOrder).toBeNull();
    expect(preview).not.toHaveBeenCalled();
    expect(chainAt).toHaveBeenCalledTimes(1);
  });

  test("launcher confirm is an alertdialog: focuses Start, Escape and Cancel restore focus to the row", async () => {
    replaySessions.mockResolvedValueOnce([
      { underlying: "NIFTY", expiry: "2026-12-08", date: "2026-12-08", source: "snapshot", frames: 6 },
    ]);
    routerMocks.searchParams = { underlying: "NIFTY", expiry: "2026-12-08" };
    render(() => <OptionsReplayPage />);

    const row = await screen.findByTestId("replay-launcher-session-NIFTY-2026-12-08");
    fireEvent.click(row);
    const confirm = await screen.findByTestId("replay-launcher-confirm");
    expect(confirm).toHaveAttribute("role", "alertdialog");
    const start = screen.getByTestId("replay-launcher-confirm-start");
    await waitFor(() => expect(document.activeElement).toBe(start));

    // Escape cancels and returns focus to the invoking session row.
    fireEvent.keyDown(start, { key: "Escape" });
    expect(screen.queryByTestId("replay-launcher-confirm")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(row));

    // The Cancel button takes the same restore path.
    fireEvent.click(row);
    await screen.findByTestId("replay-launcher-confirm");
    fireEvent.click(screen.getByTestId("replay-launcher-confirm-cancel"));
    expect(screen.queryByTestId("replay-launcher-confirm")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  test("a load error dedupes the empty state: banner plus pick-a-recording rows only", async () => {
    frames.mockRejectedValue(new Error("HTTP 502 upstream connect ECONNRESET"));
    replaySessions.mockResolvedValue([
      { underlying: "NIFTY", expiry: "2026-12-08", date: "2026-12-08", source: "snapshot", frames: 6 },
    ]);
    render(() => <ReplayPanel positionId={4} enableLauncher />);

    expect(await screen.findByTestId("replay-error")).toHaveTextContent(
      "Couldn't load the recorded prices for this replay",
    );
    const row = await screen.findByTestId("replay-launcher-session-NIFTY-2026-12-08");
    expect(row).not.toBeDisabled();
    expect(screen.getByTestId("replay-launcher-heading")).toHaveTextContent("Pick a different recording:");
    // Single panel: no empty-state shell at all and no second Dock CTA —
    // the banner's one Retry is the only recovery button besides the rows.
    expect(screen.queryByTestId("replay-empty")).toBeNull();
    expect(screen.queryByTestId("replay-open-dock")).toBeNull();
    expect(screen.getByTestId("replay-retry")).toHaveTextContent("Retry");
    expect(screen.queryByTestId("replay-empty-retry")).toBeNull();
  });

  test("a preview seeded at 09:15 clamps entry to the earliest recorded snapshot", async () => {
    // Live bug: recorder started 10:26, so the 09:15 open has no chain
    // snapshot and the backend 400s — the preview must clamp up to 10:26.
    replaySessions.mockResolvedValueOnce([
      { underlying: "IRFC", expiry: "2026-11-23", date: "2026-11-17", source: "snapshot", frames: 42, firstTs: "2026-11-17T10:26:00+05:30" },
    ]);
    setPendingOrder({ ...request, entryTs: "2026-11-17T09:15:00+05:30" });
    render(() => <ReplayPanel />);

    await screen.findByTestId("replay-total");
    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview.mock.calls[0][0]).toMatchObject({ entryTs: "2026-11-17T10:26:00+05:30" });
  });

  test("a preview entry at/after the first snapshot passes through unclamped", async () => {
    replaySessions.mockResolvedValueOnce([
      { underlying: "IRFC", expiry: "2026-11-23", date: "2026-11-17", source: "snapshot", frames: 42, firstTs: "2026-11-17T10:26:00+05:30" },
    ]);
    setPendingOrder({ ...request, entryTs: "2026-11-17T14:00:00+05:30" });
    render(() => <ReplayPanel />);

    await screen.findByTestId("replay-total");
    expect(preview.mock.calls[0][0]).toMatchObject({ entryTs: "2026-11-17T14:00:00+05:30" });
  });

  test("preview dispatches with the requested entry while sessions is still pending, with no refetch when the clamp is a no-op", async () => {
    let resolveSessions: ((rows: ReplaySession[]) => void) | undefined;
    replaySessions.mockImplementationOnce(
      () => new Promise<ReplaySession[]>((resolve) => { resolveSessions = resolve; }),
    );
    setPendingOrder({ ...request, entryTs: "2026-11-17T09:15:00+05:30" });
    render(() => <ReplayPanel />);

    // The preview must not wait on the sessions lookup.
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    expect(preview.mock.calls[0][0]).toMatchObject({ entryTs: "2026-11-17T09:15:00+05:30" });

    resolveSessions?.([
      { underlying: "IRFC", expiry: "2026-11-23", date: "2026-11-17", source: "snapshot", frames: 42, firstTs: "2026-11-17T09:15:00+05:30" },
    ]);
    await screen.findByTestId("replay-total");
    expect(preview).toHaveBeenCalledTimes(1);
  });

  test("a late sessions clamp refetches the preview once with the clamped entry", async () => {
    let resolveSessions: ((rows: ReplaySession[]) => void) | undefined;
    replaySessions.mockImplementationOnce(
      () => new Promise<ReplaySession[]>((resolve) => { resolveSessions = resolve; }),
    );
    // The unclamped dispatch 400s (no snapshot at 09:15); the clamped refetch succeeds.
    preview.mockRejectedValueOnce(new Error("no chain snapshot (HTTP 400)"));
    setPendingOrder({ ...request, entryTs: "2026-11-17T09:15:00+05:30" });
    render(() => <ReplayPanel />);

    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
    expect(preview.mock.calls[0][0]).toMatchObject({ entryTs: "2026-11-17T09:15:00+05:30" });

    resolveSessions?.([
      { underlying: "IRFC", expiry: "2026-11-23", date: "2026-11-17", source: "snapshot", frames: 42, firstTs: "2026-11-17T10:26:00+05:30" },
    ]);
    await screen.findByTestId("replay-total");
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview.mock.calls[1][0]).toMatchObject({ entryTs: "2026-11-17T10:26:00+05:30" });
    expect(screen.queryByTestId("replay-error")).toBeNull();
  });
  test("a saved-position replay never clamps: the recorded-entry path is untouched", async () => {
    upsertPosition({ ...position, id: 9, entryTs: "2026-11-17T09:47:00+05:30" });
    render(() => <ReplayPanel positionId={9} />);

    await screen.findByTestId("replay-total");
    expect(preview).not.toHaveBeenCalled();
    expect(frames).toHaveBeenCalledWith(9, undefined, expect.any(String));
  });

  test("earliestSnapshotTs/clampEntryTs match on underlying+expiry+day and pass through otherwise", () => {
    const sessions = [
      { underlying: "SENSEX", expiry: "2026-12-11", date: "2026-12-10", source: "snapshot" as const, frames: 9, firstTs: "2026-12-10T10:26:00+05:30" },
      { underlying: "SENSEX", expiry: "2026-12-11", date: "2026-12-10", source: "snapshot" as const, frames: 9, firstTs: "2026-12-10T10:31:00+05:30" },
      { underlying: "SENSEX", expiry: "2026-12-18", date: "2026-12-10", source: "snapshot" as const, frames: 9, firstTs: "2026-12-10T09:20:00+05:30" },
    ];
    expect(earliestSnapshotTs(sessions, "sensex", "2026-12-11", "2026-12-10")).toBe("2026-12-10T10:26:00+05:30");
    expect(earliestSnapshotTs(sessions, "SENSEX", "2026-12-11", "2026-12-09")).toBeNull();
    expect(earliestSnapshotTs(sessions, "NIFTY", "2026-12-11", "2026-12-10")).toBeNull();
    expect(clampEntryTs("2026-12-10T09:15:00+05:30", "2026-12-10T10:26:00+05:30")).toBe("2026-12-10T10:26:00+05:30");
    expect(clampEntryTs("2026-12-10T14:00:00+05:30", "2026-12-10T10:26:00+05:30")).toBe("2026-12-10T14:00:00+05:30");
    expect(clampEntryTs("2026-12-10T09:15:00+05:30", null)).toBe("2026-12-10T09:15:00+05:30");
  });

  test("the launcher prices the default call from the session's first snapshot, not 09:15", async () => {
    replaySessions.mockResolvedValueOnce([
      { underlying: "SENSEX", expiry: "2026-12-11", date: "2026-12-10", source: "snapshot", frames: 9, firstTs: "2026-12-10T10:26:00+05:30" },
    ]);
    routerMocks.searchParams = { underlying: "SENSEX", expiry: "2026-12-11" };
    render(() => <OptionsReplayPage />);

    fireEvent.click(await screen.findByTestId("replay-launcher-session-SENSEX-2026-12-11"));
    await screen.findByTestId("replay-launcher-confirm");
    expect(chainAt).toHaveBeenCalledWith("SENSEX", "2026-12-10", "10:26");

    fireEvent.click(screen.getByTestId("replay-launcher-confirm-start"));
    await screen.findByTestId("replay-total");
    expect(preview.mock.calls.at(-1)?.[0]).toMatchObject({ entryTs: "2026-12-10T10:26:00+05:30" });
  });

  test("without a hint the launcher lists every recorded session, newest first", async () => {
    replaySessions.mockResolvedValueOnce([
      { underlying: "IRFC", expiry: "2026-11-23", date: "2026-11-17", source: "snapshot", frames: 20 },
      { underlying: "NIFTY", expiry: "2026-12-08", date: "2026-12-08", source: "snapshot", frames: 6 },
      { underlying: "RELIANCE", expiry: "2026-12-11", date: "2026-12-01", source: "chain10s", frames: 9 },
    ]);
    render(() => <ReplayPanel enableLauncher />);

    const list = await screen.findByTestId("replay-launcher-list");
    const rows = Array.from(list.querySelectorAll("button"));
    expect(rows.map((row) => row.getAttribute("data-testid"))).toEqual([
      "replay-launcher-session-NIFTY-2026-12-08",
      "replay-launcher-session-RELIANCE-2026-12-11",
      "replay-launcher-session-IRFC-2026-11-23",
    ]);
    expect(screen.queryByTestId("replay-launcher-session")).toBeNull();
    expect(screen.getByTestId("replay-open-dock")).toBeInTheDocument();
  });

  test("a failed chain lookup shows the inline launcher error and keeps the dock CTA", async () => {
    chainAt.mockRejectedValueOnce(new Error("no chain snapshot"));
    replaySessions.mockResolvedValueOnce([
      { underlying: "NIFTY", expiry: "2026-12-08", date: "2026-12-08", source: "snapshot", frames: 6 },
    ]);
    routerMocks.searchParams = { underlying: "NIFTY", expiry: "2026-12-08" };
    render(() => <OptionsReplayPage />);

    fireEvent.click(await screen.findByTestId("replay-launcher-session-NIFTY-2026-12-08"));

    expect(await screen.findByTestId("replay-launcher-error")).toHaveTextContent(
      "Couldn't open this recorded session with a default buy call — open the Options Dock to build a structure instead.",
    );
    expect(screen.getByTestId("replay-open-dock")).toBeInTheDocument();
    expect(screen.getByTestId("replay-launcher-session-NIFTY-2026-12-08")).not.toBeDisabled();
    expect(preview).not.toHaveBeenCalled();
  });

  test("an unbuildable default structure shows the same inline launcher error", async () => {
    chainAt.mockResolvedValueOnce({ ...chainSnapshot, legs: [] });
    replaySessions.mockResolvedValueOnce([
      { underlying: "NIFTY", expiry: "2026-12-08", date: "2026-12-08", source: "snapshot", frames: 6 },
    ]);
    routerMocks.searchParams = { underlying: "NIFTY", expiry: "2026-12-08" };
    render(() => <OptionsReplayPage />);

    fireEvent.click(await screen.findByTestId("replay-launcher-session-NIFTY-2026-12-08"));

    expect(await screen.findByTestId("replay-launcher-error")).toBeInTheDocument();
    expect(screen.getByTestId("replay-open-dock")).toBeInTheDocument();
    expect(preview).not.toHaveBeenCalled();
  });

  test("the launcher says honestly when the symbol has no recorded session", async () => {
    replaySessions.mockResolvedValueOnce([]);
    routerMocks.searchParams = { underlying: "AXISBANK" };
    render(() => <OptionsReplayPage />);

    const session = await screen.findByTestId("replay-launcher-session");
    await waitFor(() =>
      expect(session).toHaveTextContent("No recorded replay session for AXISBANK yet"),
    );
    // Still a usable path: the dock CTA stays.
    expect(screen.getByTestId("replay-open-dock")).toBeInTheDocument();
  });

  test("hint props render as chips on ReplayPanel without an order", () => {
    render(() => <ReplayPanel hintUnderlying="IRFC" hintExpiry="2026-11-23" />);

    const meta = screen.getByTestId("replay-meta");
    expect(meta).toHaveTextContent("IRFC");
    expect(meta).toHaveTextContent(`Expiry ${fmtDay("2026-11-23")}`);
    expect(meta).not.toHaveTextContent("No structure selected");
    expect(screen.getByTestId("replay-empty")).toBeInTheDocument();
  });

  test("empty state CTA opens /options, not the screener route", () => {
    render(() => <ReplayPanel />);
    const empty = screen.getByTestId("replay-empty");
    expect(empty.parentElement!.className).toContain("py-8");
    // Centred inside the bordered slot panel, not bare text in the void.
    expect(empty.parentElement!.parentElement!.className).toContain("border-fin-border-default");
    expect(empty).toHaveAttribute("data-empty-layout", "stack");
    expect(empty).toHaveTextContent("No replay to show");
    expect(empty).toHaveTextContent("Options Dock");

    const cta = screen.getByTestId("replay-open-dock");
    expect(cta).toHaveTextContent("Build a structure in the Options Dock");
    // With no recorded rows the Dock button keeps its filled prominence.
    expect(cta.className).toContain("bg-[var(--ui-button-primary-bg)]");
    expect(empty.querySelectorAll("button")).toHaveLength(1);

    fireEvent.click(cta);
    expect(routerMocks.navigate).toHaveBeenCalledTimes(1);
    expect(routerMocks.navigate).toHaveBeenCalledWith("/options");
  });

  test("previews the pending structure at frame 1 and slices P&L at the replay time", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    expect(await screen.findByTestId("replay-total")).toBeInTheDocument();
    // Load lands on frame 1: READY badge, first-frame total, Play from start.
    expect(screen.getByTestId("replay-total")).toHaveTextContent("-₹125");
    expect(screen.getByTestId("replay-state-badge")).toHaveTextContent("READY");
    expect(screen.getByTestId("replay-play")).toHaveTextContent("Play");
    expect(screen.getByTestId("replay-play")).toHaveAttribute("aria-label", "Play replay");
    expect(screen.getByTestId("replay-transport-status")).toHaveTextContent(
      "Ready — press Play to watch from 09:48",
    );
    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview.mock.calls[0][0]).toMatchObject({ source: "replay", underlying: "IRFC" });

    moveSlider("replay-scrubber", "End");
    expect(screen.getByTestId("replay-total")).toHaveTextContent("-₹25");
    expect(screen.getByTestId("replay-clock")).toHaveTextContent("2026-11-17 09:49");
    expect(screen.getByTestId("replay-state-badge")).toHaveTextContent("ENDED");
    expect(setChartOption).toHaveBeenCalled();
  });

  test("commit posts a non-dry-run order and shows the hold-to-expiry state", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const commit = await screen.findByTestId("replay-commit");
    expect(commit).toHaveTextContent("Save to paper book");
    await waitFor(() => expect(screen.queryByTestId("replay-loading")).toBeNull());
    fireEvent.click(commit);

    expect(await screen.findByTestId("replay-committed-bar-note")).toBeInTheDocument();
    expect(screen.queryByTestId("replay-committed-note")).toBeNull();
    expect(place).toHaveBeenCalledTimes(1);
    expect(place.mock.calls[0][0]).toMatchObject({ source: "replay" });
    expect(place.mock.calls[0][0]).not.toHaveProperty("dryRun");
    // Commit reuses the exact preview entryTs, never the replay-time frame.
    expect(place.mock.calls[0][0].entryTs).toBe(request.entryTs);
    expect(screen.getByTestId("replay-commit-badge")).toHaveTextContent("Saved to paper book");
    // The commit bar unmounts once committed.
    expect(screen.queryByTestId("replay-commit")).toBeNull();
  });

  test("loads an existing committed position by id", async () => {
    render(() => <ReplayPanel positionId={9} />);
    expect(await screen.findByTestId("replay-total")).toBeInTheDocument();
    // Frame-1 load of the id-backed replay.
    expect(screen.getByTestId("replay-clock")).toHaveTextContent("2026-11-17 09:48");
    expect(preview).not.toHaveBeenCalled();
  });

  test("single-position view defaults to Expiry payoff and links back to Positions", async () => {
    upsertPosition({ ...position });
    render(() => <ReplayPanel positionId={9} />);
    await screen.findByTestId("replay-total");

    expect(screen.getByTestId("replay-view-tab-payoff")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("replay-view-tab-path")).toHaveAttribute("aria-selected", "false");

    const back = screen.getByTestId("replay-back-to-positions");
    expect(back).toHaveTextContent("← Positions");
    fireEvent.click(back);
    expect(routerMocks.navigate).toHaveBeenCalledWith("/options?view=positions");
  });

  test("renders a position comment with only its URL linkified", async () => {
    const url = "https://www.reddit.com/r/options/comments/xyz/india_nifty_breakout/";
    upsertPosition({ ...position, comment: `${url} — retest of the breakout` });
    render(() => <ReplayPanel positionId={9} />);

    const comment = await screen.findByTestId("replay-comment");
    expect(comment).toHaveTextContent("retest of the breakout");
    const link = screen.getByRole("link", { name: url });
    expect(link).toHaveAttribute("href", url);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    // The note stays plain text beside the link, not inside it.
    expect(link.textContent).toBe(url);
    expect(comment.textContent).toContain(url);
    expect(comment).toHaveTextContent("retest of the breakout");
  });

  test("renders no comment node when the position comment is empty", async () => {
    upsertPosition({ ...position, comment: "" });
    render(() => <ReplayPanel positionId={9} />);

    expect(await screen.findByTestId("replay-total")).toBeInTheDocument();
    expect(screen.queryByTestId("replay-comment")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  test("a long position comment renders without throwing and wraps", async () => {
    stubNarrowViewport();
    const url = `https://www.reddit.com/r/options/comments/${"a".repeat(240)}/`;
    upsertPosition({
      ...position,
      comment: `${url} ${"very long provenance note ".repeat(12)}`,
    });
    render(() => <ReplayPanel positionId={9} />);

    const comment = await screen.findByTestId("replay-comment");
    expect(comment.className).toContain("[overflow-wrap:anywhere]");
    const link = screen.getByRole("link", { name: url });
    expect(link).toHaveAttribute("href", url);
    expect(link.className).toContain("break-all");
    expect(comment.textContent).toContain("very long provenance note");
  });

  test("renders a position comment that arrives after mount via the async positions load", async () => {
    const url = "https://www.reddit.com/r/options/comments/abc/cold_load_comment/";
    let resolvePositions!: (rows: OptionPaperPosition[]) => void;
    const positionsPromise = new Promise<OptionPaperPosition[]>((resolve) => {
      resolvePositions = resolve;
    });
    let resolveFrames!: (value: OptionReplayResult) => void;
    const framesPromise = new Promise<OptionReplayResult>((resolve) => {
      resolveFrames = resolve;
    });
    fetchPositions.mockImplementationOnce(() => positionsPromise);
    frames.mockImplementationOnce(() => framesPromise);
    render(() => <ReplayPanel positionId={9} />);

    // Cold load: the book is still in flight, so no comment can render yet.
    expect(screen.queryByTestId("replay-comment")).toBeNull();

    resolvePositions([{ ...position, comment: `${url} — arrived after mount` }]);

    // The comment must track the store update itself, not a later replay
    // result signal: frames are still pending when it appears.
    const comment = await screen.findByTestId("replay-comment");
    expect(comment).toHaveTextContent("arrived after mount");
    const link = screen.getByRole("link", { name: url });
    expect(link).toHaveAttribute("href", url);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");

    resolveFrames(replay);
    expect(await screen.findByTestId("replay-total")).toBeInTheDocument();
  });

  test("stat values are never truncated and keep the full value visible", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const debit = await screen.findByTestId("replay-matrix-kpi-debit");
    expect(debit.className).toContain("font-mono");
    expect(debit.className).toContain("tabular-nums");
    expect(debit.className).not.toContain("truncate");
    expect(debit.textContent).toContain("₹");

    const legs = screen.getByTestId("replay-legs");
    const legValues = Array.from(legs.querySelectorAll("[title]")).map((el) => el.getAttribute("title"));
    expect(legValues.some((value) => value?.includes("→"))).toBe(true);
  });

  test("body is a two-column workbench on desktop and one stacked column below 1280px", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const panel = await screen.findByTestId("options-replay-panel");
    expect(panel.className).toContain("h-full");
    expect(panel.className).toContain("min-h-0");
    expect(panel.className).toContain("flex-col");

    const body = await screen.findByTestId("replay-body");
    // Stacked natural-height column below 1280px; the filling grid exists
    // only at desktop widths where the viewport can fill it.
    expect(body.className).toContain("flex-col");
    expect(body.className).toContain("min-[1280px]:grid");
    expect(body.className).toContain("min-[1280px]:grid-cols-[minmax(0,1fr)_400px]");
    expect(body.className).toContain("gap-2");
    expect(body.className).toContain("px-2");
    expect(body.className).toContain("pb-2");
    expect(body.className).toContain("min-[1280px]:flex-1");
    expect(body.className).toContain("min-[1280px]:min-h-0");
    expect(body.className).not.toContain("overflow-y-auto");
    // Stacked cards must not flex-squeeze at mobile widths.
    expect(screen.getByTestId("replay-chart-card").className).toContain("max-[1279px]:flex-none");
    expect(screen.getByTestId("replay-leg-candles").className).toContain("max-[1279px]:flex-none");

    // Leg candles live in the right column, above the fold with the chart.
    const candles = screen.getByTestId("replay-leg-candles");
    expect(body.contains(candles)).toBe(true);
    expect(screen.getByTestId("replay-chart-card").contains(screen.getByTestId("replay-view-tabs"))).toBe(true);

    const path = await screen.findByTestId("replay-path-chart");
    expect(path.className).toContain("flex-1");
    expect(path.className).toContain("max-[1279px]:min-h-60");
    expect(path.className).not.toContain("max-h-");
    expect(path.style.height).toBe("");
    // The canvas container names its values for assistive tech:
    // playhead net P&L, the series range and the recorded span.
    expect(path).toHaveAttribute("role", "img");
    expect(path.getAttribute("aria-label")).toContain("Net P&L -₹125 at 09:48");
    expect(path.getAttribute("aria-label")).toContain("range -₹125 to -₹25");
    expect(path.getAttribute("aria-label")).toContain("2 recorded frames");

    const workbench = screen.getByTestId("replay-payoff-workbench");
    expect(workbench).toBeInTheDocument();
    expect(screen.getByTestId("replay-payoff-chart")).toBeInTheDocument();
  });

  test("playback is a fixed transport strip, legs+P&L sit in the right column and the KPI strip is borderless cells", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const controls = await screen.findByTestId("replay-controls");
    // DS Stack: column distribution comes from the primitive's inline
    // flex styles (sm gap = 8px), not hand-rolled utility classes.
    expect(controls.style.display).toBe("flex");
    expect(controls.style.flexDirection).toBe("column");
    expect(controls.style.gap).toBe("8px");
    expect(controls.className).toContain("shrink-0");
    const controlsRow = screen.getByTestId("replay-controls-row");
    expect(controlsRow.className).toContain("items-center");
    expect(controlsRow.className).toContain("shrink-0");

    const playback = screen.getByTestId("replay-playback");
    // One compact transport row only — no title row, no alert row, no floor
    // that lets the card swallow the chart's height.
    expect(playback.className).toContain("shrink-0");
    expect(playback.className).not.toContain("min-h-[260px]");
    expect(playback).not.toHaveTextContent("PLAYBACK");

    const legs = screen.getByTestId("replay-legs");
    // The legs card stretches to the rail bottom (flex-1 desktop, natural
    // height below 1280px) so no void sits below it in the right column.
    expect(legs.className).toContain("flex-1");
    expect(legs.className).toContain("max-[1279px]:flex-none");
    expect(screen.getByTestId("replay-actions").className).toContain("shrink-0");

    // The P&L stats ride inside the legs card as plain label-over-value
    // cells under one divider — no bordered tiles, no divide-x.
    const stats = screen.getByTestId("replay-pnl-stats");
    expect(stats.className).toContain("grid-cols-2");
    expect(stats.className).toContain("border-fin-border-subtle");
    expect(screen.getByTestId("replay-total")).toBeInTheDocument();
    expect(legs.contains(stats)).toBe(true);

    const meta = screen.getByTestId("replay-meta");
    expect(meta.className).toContain("items-center");
    expect(meta.style.gap).toBe("8px");
    expect(screen.getByTestId("replay-controls-row").style.gap).toBe("8px");
    expect(screen.getByTestId("replay-actions").style.gap).toBe("16px");
  });

  test("commit sits in a sticky bar below 1280px and static at desktop widths", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const bar = await screen.findByTestId("replay-commit-bar");
    expect(bar.className).toContain("sticky");
    expect(bar.className).toContain("bottom-0");
    expect(bar.className).toContain("z-10");
    expect(bar.className).toContain("bg-fin-surface");
    expect(bar.className).toContain("py-2");
    expect(bar.className).toContain("min-[1280px]:static");
    expect(bar.className).toContain("min-[1280px]:p-0");

    // The panel root (last flow content in the <1280 scrollport) carries
    // 76px of bottom clearance below 1280px so the final cards can scroll
    // clear of the sticky bar; desktop has no extra clearance.
    const panelRoot = screen.getByTestId("options-replay-panel");
    expect(panelRoot.className).toContain("pb-[76px]");
    expect(panelRoot.className).toContain("min-[1280px]:pb-0");
    expect(panelRoot.contains(bar)).toBe(true);

    const commit = screen.getByTestId("replay-commit");
    expect(bar.contains(commit)).toBe(true);
    // The button has one home: the bar after LEGS AT PLAYHEAD, not the card.
    expect(screen.getByTestId("replay-legs").contains(commit)).toBe(false);
    expect(commit.className).toContain("w-full");
    expect(commit.className).toContain("min-[1280px]:w-auto");
    // A plain moving preview keeps the filled primary emphasis.
    expect(commit.className).toContain("bg-[var(--ui-button-primary-bg)]");
  });

  test("a blocked commit renders adjacent to the button, not in the top alert", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const commit = await screen.findByTestId("replay-commit");
    await waitFor(() => expect(screen.queryByTestId("replay-loading")).toBeNull());
    setPendingOrder(null);
    fireEvent.click(commit);

    const blocked = await screen.findByTestId("replay-commit-blocked");
    expect(blocked).toHaveTextContent("There is no pending structure to commit.");
    expect(screen.getByTestId("replay-commit-bar").contains(blocked)).toBe(true);
    expect(screen.queryByTestId("replay-error")).toBeNull();
  });

  test("section headers use label type with a compact vertical rhythm", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    await screen.findByTestId("replay-playback");
    for (const title of ["Legs at replay time", "LEG CANDLES"]) {
      const heading = screen.getByTitle(title);
      expect(heading).toBeInTheDocument();
      expect((heading as HTMLElement).style.fontSize).toBe(`${typeSize("label")}px`);
      // Leg panels pass titleTone="neutral" — muted ink, not the amber primary.
      expect((heading as HTMLElement).style.color).toContain("fin-text-muted");
      const bar = heading.parentElement!;
      expect(bar.className).toContain("py-1.5");
      expect(bar.className).toContain("border-fin-border-subtle");
      expect(bar.className).not.toContain("h-6");
    }
    // Playback names itself per-row instead of paying for a title row.
    expect(screen.queryByTitle("PLAYBACK")).toBeNull();
  });

  test("panel root uses the 8px grid gap, never the banned 6px", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    const panel = await screen.findByTestId("options-replay-panel");
    expect(panel.className).toContain("gap-2");
    expect(panel.className).not.toContain("gap-1.5");
  });

  test("legs at replay time are aligned rows: contract left, mark and P&L right", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-legs");

    const legs = screen.getByTestId("replay-legs");
    expect(legs.querySelector("[class*='divide-x']")).toBeNull();
    const rows = Array.from(legs.querySelectorAll("[title]"))
      .filter((el) => (el.getAttribute("title") ?? "").includes("→"))
      .map((el) => el.parentElement);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect((row as HTMLElement | null)?.style.justifyContent).toBe("space-between");
      expect(row?.textContent).toMatch(/BUY|SELL/);
    }
    // The value wraps inside its min-w-0 cell — in the narrow rail the
    // gross/charges/net suffix drops to a second line, never clips.
    const values = Array.from(legs.querySelectorAll("[title]")).filter((el) =>
      (el.getAttribute("title") ?? "").includes("→"),
    ) as HTMLElement[];
    expect(values.length).toBeGreaterThan(0);
    for (const value of values) {
      expect(value.className).toContain("min-w-0");
      expect(value.className).toContain("whitespace-normal");
      expect(value.className).toContain("break-words");
      expect(value.className).not.toContain("truncate");
      expect(value.className).not.toContain("whitespace-nowrap");
      expect(value.textContent).not.toContain("(before charges)");
      expect(value.textContent).toMatch(/^₹[\d.]+ → ₹[\d.]+ premium · /);
    }
    // Frame-1 backend per-leg values (not mark moves): BUY net −123.5 with
    // ₹33.25 booked; SELL net −64.25 with ₹44.25 booked.
    const legText = values.map((value) => value.textContent ?? "").join(" ");
    expect(legText).toContain("gross +₹10");
    expect(legText).toContain("entry charges ₹33.25");
    expect(legText).toContain("net -₹123.5");
    expect(legText).toContain("entry charges ₹44.25");
    expect(legText).toContain("net -₹64.25");
  });

  test("legs tiles flex-fill the card and carry fill, playhead premium and per-leg MTM rows", async () => {
    preview.mockResolvedValue({
      ...replay,
      legs: [
        { ...replay.legs[0]!, fillTime: "2026-11-17T09:48:00+05:30" },
        { ...replay.legs[1]!, fillTime: "2026-11-17T09:49:00+05:30" },
      ],
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-legs");

    moveSlider("replay-scrubber", "End");
    await waitFor(() =>
      expect(screen.getByTestId("replay-leg-now-82.5-CE")).toHaveTextContent("At 09:49: ₹5.10"),
    );

    // The legs list owns the card's leftover height and each framed tile
    // takes an equal share, distributing header / fill+now / MTM with
    // justify-between — no interior void below top-clumped rows. Below
    // 1280px tiles keep natural height so the stacked page scrolls.
    const list = screen.getByTestId("replay-legs-list");
    expect(list.className).toContain("flex-1");
    expect(list.style.flexDirection).toBe("column");
    expect(list.className).toContain("overflow-y-auto");
    expect(list.className).toContain("max-[1279px]:flex-none");
    // Keyboard-scrollable region with the shared inset focus ring.
    expect(list).toHaveAttribute("role", "region");
    expect(list).toHaveAttribute("tabindex", "0");
    expect(list.className).toContain("ring-inset");
    for (const key of ["82.5-CE", "85-CE"]) {
      const tile = screen.getByTestId(`replay-leg-${key}`);
      expect(tile.className).toContain("flex-1");
      expect(tile.style.justifyContent).toBe("space-between");
      // Per-tile floor: flex-1 distributes height with few legs, but the
      // 92px floor stops tiles crushing text once many legs overflow the
      // list into its own scroll instead.
      expect(tile.className).toContain("min-h-23");
      expect(tile.className).toContain("max-[1279px]:flex-none");
      expect(screen.getByTestId("replay-legs").contains(tile)).toBe(true);
    }
    // Real per-leg frame fields only: fill clock + qty, premium at the
    // playhead frame, and the backend-booked MTM segment (gross, entry
    // charges, net). No row invents a value the payload did not carry.
    expect(screen.getByTestId("replay-leg-fill-82.5-CE")).toHaveTextContent("Entry fill 09:48 · Qty 5,425");
    expect(screen.getByTestId("replay-leg-fill-85-CE")).toHaveTextContent("Entry fill 09:49 · Qty 5,425");
    expect(screen.getByTestId("replay-leg-now-85-CE")).toHaveTextContent("At 09:49: ₹0.10");
    expect(screen.getByTestId("replay-leg-mtm-82.5-CE")).toHaveTextContent(
      "₹4.80 → ₹5.10 premium · gross +₹180 · entry charges ₹33.25 · net +₹146.75",
    );
    expect(screen.getByTestId("replay-leg-mtm-85-CE")).toHaveTextContent(
      "₹0.50 → ₹0.10 premium · gross -₹55 · entry charges ₹44.25 · net -₹99.25",
    );
    expect(screen.getByTestId("replay-leg-mtm-82.5-CE").textContent).not.toContain("(before charges)");
    expect(screen.getByTestId("replay-leg-mtm-85-CE").textContent).not.toContain("(before charges)");
    // Charges note, expiry payoff and the save bar survive the fill.
    expect(screen.getByTestId("replay-pnl-reconcile")).toBeInTheDocument();
    expect(screen.getByTestId("replay-payoff-at-spot")).toBeInTheDocument();
    expect(screen.getByTestId("replay-commit")).toHaveTextContent("Save to paper book");
    expect(screen.getByTestId("replay-commit-caption")).toBeInTheDocument();
  });

  test("legs tiles omit the playhead row when the frame carries no mark for the leg", async () => {
    preview.mockResolvedValue({
      ...replay,
      frames: replay.frames.map((frame) => ({ ...frame, marks: {} })),
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-legs");

    const tile = screen.getByTestId("replay-leg-82.5-CE");
    expect(tile.className).toContain("flex-1");
    expect(tile.style.justifyContent).toBe("space-between");
    // No mark at the playhead: the now-row is absent, never backfilled
    // with the entry premium. The fill row still shows the real qty, and
    // carries no invented fill clock when the payload has none.
    expect(screen.queryByTestId("replay-leg-now-82.5-CE")).toBeNull();
    expect(screen.getByTestId("replay-leg-fill-82.5-CE")).toHaveTextContent("Qty 5,425");
    expect(screen.getByTestId("replay-leg-fill-82.5-CE")).not.toHaveTextContent("Entry fill");
    // MTM falls back to the entry premium for the mark leg only; the
    // backend-booked segment still rides along unchanged.
    expect(screen.getByTestId("replay-leg-mtm-82.5-CE")).toHaveTextContent(
      "₹4.80 → ₹4.80 premium · gross +₹10 · entry charges ₹33.25 · net -₹123.5",
    );
  });

  test("390px legs rows stack label over the full exact P&L — no ellipsis on the amount", async () => {
    stubNarrowViewport();
    preview.mockResolvedValue({
      ...replay,
      expiry: "2026-12-08",
      legs: [
        { action: "SELL", opt: "CE", strike: 25700, lots: 1, qty: 65, entryPremium: 150.75 },
        { action: "SELL", opt: "PE", strike: 25700, lots: 1, qty: 65, entryPremium: 210.7 },
      ],
      frames: [
        {
          t: "2026-12-04T15:00:00+05:30",
          spot: 25744,
          marks: { "25700-CE": 179.1, "25700-PE": 103.85 },
          priced: true,
          grossPnl: 5102.5,
          netPnl: 5102.5,
          netDebit: 0,
          equity: 5102.5,
        },
      ],
    });
    // Pending entry day matches the fixture frame so the 15:00 exit bound
    // (derived from the pending order) includes the 15:00 frame.
    setPendingOrder({ ...request, entryTs: "2026-12-04T09:15:00+05:30" });
    render(() => <ReplayPanel />);

    const legs = await screen.findByTestId("replay-legs");
    // Legacy payload (no per-leg frame fields): the MTM row is the entry →
    // mark premium pair only — no recomputed amount, no charges suffix.
    expect(legs.textContent).toContain("₹150.75 → ₹179.10 premium");
    expect(legs.textContent).toContain("₹210.70 → ₹103.85 premium");
    // One leg-row format in both panels: strike, side, action, lots.
    expect(legs.textContent).toContain("25,700 CE · SELL · 1 lot");
    expect(legs.textContent).toContain("25,700 PE · SELL · 1 lot");
    expect(legs.textContent).not.toContain("...");
    expect(legs.textContent).not.toContain("(before charges)");
    // Sign-first fin-app form everywhere: never `₹-…`.
    expect(legs.textContent).not.toContain("₹-");
    // Zero carries no sign: `₹0`; never `₹-0`.
    expect(screen.getByTestId("replay-realized")).toHaveTextContent("₹0");
    expect(screen.getByTestId("replay-realized").textContent).not.toContain("₹-");
    // Label stacks above the value at narrow widths; the value wraps
    // (no truncate/nowrap anywhere) so the suffix can drop a line.
    const value = Array.from(legs.querySelectorAll("[title]")).find((el) =>
      (el.getAttribute("title") ?? "").includes("₹150.75 → ₹179.10 premium"),
    ) as HTMLElement;
    expect(value).toBeTruthy();
    expect(value.className).not.toContain("truncate");
    expect(value.className).not.toContain("whitespace-nowrap");
    expect(value.className).toContain("whitespace-normal");
    expect(value.className).toContain("break-words");
    expect(value.className).toContain("min-w-0");
    expect(value.className).toContain("max-[639px]:text-left");
    expect(value.textContent).not.toContain("(before charges)");
    // The MTM line is the tile's bottom child (Stack space-between layout).
    expect((value.parentElement as HTMLElement | null)?.style.justifyContent).toBe("space-between");
  });

  test("payoff and path panels carry no panel parity motion", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const path = await screen.findByTestId("replay-path-chart");
    expect(path.className).not.toContain("duration-300");
    expect(path.className).not.toContain("opacity-95");
    expect(path.className).not.toContain("motion-reduce:transition-none");

    const payoffPanel = screen.getByTestId("replay-payoff-panel");
    expect(payoffPanel.className).not.toContain("duration-300");
    expect(payoffPanel.className).not.toContain("opacity-95");

    const workbench = screen.getByTestId("replay-payoff-workbench");
    expect(workbench).toBeInTheDocument();
    expect(workbenchMocks.props.chanceLabel).toBe("Chance of profit at 09:48 IST");
  });

  test("defaults to the P&L path with no IV quote, shows one banner and keeps the secondary tabs reachable", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-path-chart");

    const tableTab = screen.getByTestId("replay-view-tab-table");
    const matrixTab = screen.getByTestId("replay-view-tab-matrix");
    const pathTab = screen.getByTestId("replay-view-tab-path");
    const payoffTab = screen.getByTestId("replay-view-tab-payoff");
    expect(tableTab).toHaveTextContent("Table (advanced)");
    expect(tableTab).toHaveTextContent("intrinsic only");
    expect(matrixTab).toHaveTextContent("Payoff heatmap (advanced)");
    expect(matrixTab).toHaveTextContent("intrinsic only");
    expect(pathTab).toHaveTextContent("Profit/loss over time");
    expect(payoffTab).toHaveTextContent("Expiry payoff");
    // The path is the default; no IV never auto-selects a secondary tab.
    expect(pathTab).toHaveAttribute("aria-selected", "true");
    expect(payoffTab).toHaveAttribute("aria-selected", "false");
    expect(tableTab).toHaveAttribute("aria-selected", "false");
    // The payoff panel carries its static-curve banner at the top.
    expect(screen.getByTestId("replay-payoff-static-note")).toHaveTextContent(
      "Payoff if held to expiry — this curve barely moves during the day. Watching time pass? Use the Profit/loss over time tab.",
    );
    expect(screen.getByTestId("replay-path-legend")).toHaveTextContent(
      "Shaded = profit/loss · dashed = before entry fill · pale = rest of the day",
    );
    expect(screen.getByTestId("replay-chart-card")).toBeInTheDocument();
    expect(screen.queryByTestId("replay-charts-grid")).toBeNull();
    expect(screen.getByTestId("replay-body")).toBeInTheDocument();

    // One KPI strip only, owned by the workbench — not a second one in playback.
    expect(screen.getAllByTestId("replay-matrix-kpis")).toHaveLength(1);
    expect(screen.getByTestId("replay-matrix-kpi-debit")).toBeInTheDocument();

    // IV is a compact status in the chart header row, stated exactly once
    // (no duplicated banner fragment), with the full explanation as tooltip.
    const bannerText =
      "No implied volatility (IV) quote was recorded, so payoff uses intrinsic value only (no time value).";
    const readout = screen.getByTestId("replay-iv-readout");
    expect(readout).toHaveTextContent("No IV recorded — intrinsic value only");
    expect(readout).toHaveAttribute("title", bannerText);
    expect(screen.queryByTestId("replay-iv-banner")).toBeNull();
    const chartText = screen.getByTestId("replay-chart-card").textContent ?? "";
    expect(chartText.match(/No IV recorded — intrinsic value only/g)).toHaveLength(1);
    expect(screen.getByTestId("replay-playback").textContent ?? "").not.toContain(
      "No IV recorded — intrinsic value only",
    );
    expect(screen.queryByTestId("replay-table-intrinsic-badge")).toBeNull();

    fireEvent.click(matrixTab);
    expect(matrixTab).toHaveAttribute("aria-selected", "true");
    expect(payoffTab).toHaveAttribute("aria-selected", "false");

    fireEvent.click(tableTab);
    expect(tableTab).toHaveAttribute("aria-selected", "true");

    fireEvent.click(pathTab);
    expect(pathTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("replay-path-panel")).toBeInTheDocument();

    fireEvent.click(payoffTab);
    expect(payoffTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("replay-payoff-panel")).toBeInTheDocument();
  });

  test("KPI strip renders values from the payoff workbench model", async () => {
    setOptionsDockState("chain", {
      expiry: "2026-11-23", spot: 83, pcr: null, atmIv: 14.2, rows: [], asOf: null,
    } as never);
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-payoff-workbench");

    const expected = workbenchSnapshot(14.2)!;
    // Unsigned value: the NET DEBIT/CREDIT label carries the direction.
    expect(screen.getByTestId("replay-matrix-kpi-debit")).toHaveTextContent(
      `₹${formatNumberIN(Math.abs(expected.netPremium))}`,
    );
    expect(screen.getByTestId("replay-matrix-kpi-debit").textContent).not.toContain("-₹");
    expect(screen.getByTestId("replay-matrix-kpi-max-loss")).toHaveTextContent(workbenchInr(expected.maxLoss));
    expect(screen.getByTestId("replay-matrix-kpi-max-profit")).toHaveTextContent(workbenchInr(expected.maxProfit));
    expect(screen.getByTestId("replay-matrix-kpi-pop")).toHaveTextContent(formatPop(expected.pop));
    expect(screen.getByTestId("replay-matrix-kpi-breakevens")).toHaveTextContent(
      expected.breakevens.map((be) => `₹${formatNumberIN(be)}`).join(" / ") || "—",
    );
    expect(workbenchMocks.props.ivVolPoints).toBe(14.2);
  });

  test("null pop omits the chance-of-profit segment (no dash, no tooltip)", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-payoff-workbench");

    expect(screen.queryByTestId("replay-matrix-kpi-pop")).toBeNull();
    expect(screen.queryByTestId("replay-matrix-kpi-pop-tooltip-wrapper")).toBeNull();
    expect(screen.queryByTestId("replay-matrix-kpi-expected")).toBeNull();
    expect(screen.queryByTestId("replay-matrix-kpi-sigma")).toBeNull();
    expect(screen.getByTestId("replay-iv-readout")).toHaveTextContent(
      "No IV recorded — intrinsic value only",
    );
    expect(workbenchMocks.props.ivVolPoints).toBeNull();
  });

  test("renders one labelled candle panel per leg with an honest empty state", async () => {
    preview.mockResolvedValueOnce({
      ...replay,
      legCandles: {
        "82.5-CE": [
          { t: "2026-11-17T09:15:00+05:30", o: 4.8, h: 5, l: 4.6, c: 4.9 },
          { t: "2026-11-17T15:00:00+05:30", o: 4.9, h: 5.1, l: 4.8, c: 5 },
        ],
      },
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const grid = await screen.findByTestId("replay-leg-candles-grid");
    // Stacked in the right column (one column at every width here), each
    // panel flexing to fill its share — never a side-by-side desktop row.
    // Two legs keep the fill behavior: no internal multi-leg scroll region.
    expect(grid.style.flexDirection).toBe("column");
    expect(grid.className).not.toContain("lg:grid-cols-2");
    expect(grid.className).not.toContain("overflow-y-auto");
    expect(screen.queryByTestId("replay-leg-candles-scroll-hint")).toBeNull();
    // The card title is present at every leg count (2-leg state here).
    expect(screen.getByTitle("LEG CANDLES")).toBeInTheDocument();

    const panel = screen.getByTestId("replay-leg-candle-82.5-CE");
    expect(panel).toHaveTextContent("82.5 CE · BUY · 1 lot");
    // Header legend carries the exact prints (dot-matched to the markers).
    // This fixture has no fill print, so the clock segment is omitted; the
    // default bound is the last recorded frame (09:49), whose candle is 09:15.
    expect(panel).toHaveTextContent("Entry fill ₹4.80");
    expect(panel).toHaveTextContent("At 09:15: ₹4.90");
    const chart = within(panel).getByTestId("mock-leg-chart");
    expect(chart).toHaveAttribute("data-chart-type", "candles");
    // Frame 1 (09:48) clips the 15:00 candle away entirely — future candles
    // are absent, not dimmed.
    expect(chart).toHaveAttribute("data-candles", "1");
    // Markers stay inside the canvas: short text on the bars, offsets on
    // both edges, and no last-value tag colliding with the exit marker.
    // Fewer than ten bars use the smaller offsets.
    expect(chart).toHaveAttribute("data-hide-last-value-tag", "true");
    expect(chart).toHaveAttribute("data-left-offset-bars", "2");
    expect(chart).toHaveAttribute("data-right-offset-bars", "2");
    // Entry and exit share the only clipped candle (09:15): one coalesced
    // marker rides its close instead of two colliding labels.
    const markers = JSON.parse(chart.getAttribute("data-touch-markers") ?? "[]") as Array<Record<string, unknown>>;
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({
      time: "2026-11-17T09:15:00+05:30",
      value: 4.9,
      shape: "arrowUp",
      position: "belowBar",
      text: "BUY → close ₹4.90 (no change)",
    });
    // No per-leg SL/TP in today's payload, so no fabricated lines.
    expect(chart.getAttribute("data-mark-lines")).toBe("[]");

    const empty = screen.getByTestId("replay-leg-candle-85-CE");
    expect(empty).toHaveTextContent("85 CE · SELL · 1 lot");
    expect(empty).toHaveTextContent("No priced candles");
    expect(within(empty).queryByTestId("mock-leg-chart")).toBeNull();
    // Empty legs collapse like flat ones: no flex-1/min-h void anywhere.
    expect(empty.className).toContain("shrink-0");
    expect(empty.className).not.toContain("flex-1");
    expect(empty.className).not.toContain("min-h-56");
    const emptyRow = within(empty).getByTestId("replay-leg-candle-empty-85-CE").parentElement!;
    // A sibling chart leg exists, so the empty block keeps the stable
    // min-h-44 height instead of collapsing to min-h-11.
    expect(emptyRow.className).toContain("min-h-44");
    expect(emptyRow.className).not.toContain("flex-1");
    expect(within(empty).queryByTestId("replay-leg-axis-85-CE")).toBeNull();
    // Single-axis contract: the chart engine's ticks are the only time axis,
    // so no leg renders a separate custom axis row at any candle count.
    expect(within(panel).queryByTestId("replay-leg-axis-82.5-CE")).toBeNull();
    // Two-leg panels fill the card (flex-1), never the multi-leg min-height.
    expect(panel.className).toContain("flex-1");
    expect(panel.className).not.toContain("min-h-40");
  });

  test("pre-entry leg names the entry fill and first candle; scrubbing past entry renders the taller chart", async () => {
    preview.mockResolvedValueOnce({
      ...replay,
      legs: [
        { action: "BUY", opt: "CE", strike: 82.5, lots: 1, qty: 5425, entryPremium: 4.8, fillTime: "2026-11-17T14:22:00+05:30" },
        { action: "SELL", opt: "CE", strike: 85, lots: 1, qty: 5425, entryPremium: 0.5 },
      ],
      frames: [
        {
          t: "2026-11-17T09:48:00+05:30",
          spot: 82.5,
          marks: { "82.5-CE": 4.8, "85-CE": 0 },
          priced: true,
          grossPnl: 0,
          netPnl: -125,
          netDebit: 2400,
          equity: -125,
        },
        {
          t: "2026-11-17T14:31:00+05:30",
          spot: 83,
          marks: { "82.5-CE": 5.1, "85-CE": 0.1 },
          priced: true,
          grossPnl: 100,
          netPnl: -25,
          netDebit: 2400,
          equity: -25,
        },
      ],
      legCandles: {
        "82.5-CE": [
          { t: "2026-11-17T14:25:00+05:30", o: 4.8, h: 5, l: 4.6, c: 4.9 },
          { t: "2026-11-17T14:30:00+05:30", o: 4.9, h: 5.2, l: 4.8, c: 5.1 },
        ],
      },
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const panel = await screen.findByTestId("replay-leg-candle-82.5-CE");
    // Playhead (09:48) is before the first candle, but the series has future
    // candles: the empty state names the entry fill and the first candle.
    expect(panel).toHaveTextContent("Entry fill 14:22");
    expect(within(panel).getByTestId("replay-leg-candle-empty-82.5-CE")).toHaveTextContent(
      "No candles yet — entry 14:22 · first candle 14:25",
    );
    expect(panel).not.toHaveTextContent("No candles at or before the replay time");
    expect(within(panel).queryByTestId("mock-leg-chart")).toBeNull();
    // A leg with no candles at all keeps its honest empty text.
    expect(screen.getByTestId("replay-leg-candle-empty-85-CE")).toHaveTextContent("No priced candles");

    moveSlider("replay-scrubber", "End");
    const chart = await within(panel).findByTestId("mock-leg-chart");
    expect(chart).toHaveAttribute("data-candles", "2");
    // The chart container carries the 110px floor instead of whatever height
    // the flex squeeze left it.
    expect(within(panel).getByTestId("replay-leg-candle-chart-82.5-CE").className).toContain("min-h-28");
  });

  test("a flat leg series shows the no-movement state instead of invisible zero-range candles", async () => {
    const flatFrame = (t: string) => ({
      ...replay.frames[0],
      t,
      spot: 25744,
      marks: { "25700-PE": 113.75, "25700-CE": 167 },
    });
    preview.mockResolvedValue({
      ...replay,
      underlying: "NIFTY",
      expiry: "2026-12-08",
      legs: [
        { action: "SELL", opt: "PE", strike: 25700, lots: 1, qty: 50, entryPremium: 113.75 },
        { action: "SELL", opt: "CE", strike: 25700, lots: 1, qty: 50, entryPremium: 167 },
      ],
      // Frames reach the last candle so both flat prints are at or before the
      // playhead and therefore in the clipped series.
      frames: [flatFrame("2026-12-08T13:15:00+05:30"), flatFrame("2026-12-08T17:20:00+05:30")],
      coverage: {
        frames: 2,
        first: "2026-12-08T13:15:00+05:30",
        last: "2026-12-08T17:20:00+05:30",
        gaps: 0,
      },
      legCandles: {
        "25700-PE": [
          { t: "2026-12-08T13:15:00+05:30", o: 113.75, h: 113.75, l: 113.75, c: 113.75 },
          { t: "2026-12-08T17:20:00+05:30", o: 113.75, h: 113.75, l: 113.75, c: 113.75 },
        ],
        "25700-CE": [
          { t: "2026-12-08T13:15:00+05:30", o: 167, h: 168, l: 166, c: 167.5 },
          { t: "2026-12-08T17:20:00+05:30", o: 167.5, h: 169, l: 167, c: 168 },
        ],
      },
    });
    setPendingOrder({ ...request, entryTs: "2026-12-08T09:15:00+05:30" });
    render(() => <ReplayPanel endTs="2026-12-08T17:20:00+05:30" />);

    const grid = await screen.findByTestId("replay-leg-candles-grid");
    const panel = within(grid).getByTestId("replay-leg-candle-25700-PE");
    // Header legend (entry/exit prints) stays; only the chart is replaced.
    expect(panel).toHaveTextContent("25,700 PE · SELL · 1 lot");
    expect(panel).toHaveTextContent("Entry fill ₹113.75");
    // Frame 1 (13:15) clips to one candle; the two-candle copy needs the last frame.
    expect(within(panel).getByTestId("replay-leg-flat-25700-PE")).toHaveTextContent(
      "1 candle at 13:15 — no movement yet",
    );
    moveSlider("replay-scrubber", "End");
    const flat = within(panel).getByTestId("replay-leg-flat-25700-PE");
    expect(flat).toBeInTheDocument();
    await waitFor(() =>
      expect(flat).toHaveTextContent(
        "Flat at ₹113.75 · 2 candles 13:15–17:20",
      ),
    );
    expect(within(panel).queryByTestId("mock-leg-chart")).toBeNull();
    expect(within(panel).queryByTestId("replay-leg-candle-chart-25700-PE")).toBeNull();
    // Stable heights: with a moving sibling chart present, the flat block
    // keeps min-h-44 (no flex-1 fill); the outer block drops flex-1/min-h-56.
    expect(flat.className).toContain("min-h-44");
    expect(flat.className).not.toContain("flex-1");
    expect(panel.className).toContain("shrink-0");
    expect(panel.className).not.toContain("flex-1");
    expect(panel.className).not.toContain("min-h-56");
    // Flat legs carry their span in the row itself — no separate axis row.
    expect(within(panel).queryByTestId("replay-leg-axis-25700-PE")).toBeNull();
    // A moving leg in the same payload still renders its chart.
    const moving = within(grid).getByTestId("replay-leg-candle-25700-CE");
    expect(within(moving).getByTestId("mock-leg-chart")).toBeInTheDocument();
    expect(within(moving).queryByTestId("replay-leg-flat-25700-CE")).toBeNull();
    expect(within(moving).queryByTestId("replay-leg-flat")).toBeNull();
    // Single-axis contract: a non-flat leg with ≥2 candles shows only the
    // engine chart (its own ticks are the time axis) — never a second custom
    // first/last clock row duplicating them. The chart wrapper keeps its
    // fill/min-height classes, and the entry/exit clocks stay in the header.
    const chartWrap = within(moving).getByTestId("replay-leg-candle-chart-25700-CE");
    expect(chartWrap.className).toContain("flex-1");
    expect(chartWrap.className).toContain("max-[1279px]:min-h-44");
    expect(within(moving).queryByTestId("replay-leg-axis-25700-CE")).toBeNull();
    expect(moving).toHaveTextContent("At 17:20: ₹168.00");
    // Scrubbing Home clips the moving leg to one candle: still no axis row.
    moveSlider("replay-scrubber", "Home");
    await waitFor(() =>
      expect(within(moving).getByTestId("mock-leg-chart")).toHaveAttribute("data-candles", "1"),
    );
    expect(within(moving).queryByTestId("replay-leg-axis-25700-CE")).toBeNull();
  });

  test("a 4-leg condor scrolls its leg candles inside the card at a real panel height", async () => {
    const candle = (t: string, c: number) => ({ t, o: c, h: c + 0.2, l: c - 0.2, c });
    preview.mockResolvedValue({
      ...replay,
      expiry: "2026-12-29",
      legs: [
        { action: "BUY", opt: "PE", strike: 1400, lots: 1, qty: 65, entryPremium: 14 },
        { action: "SELL", opt: "PE", strike: 1410, lots: 1, qty: 65, entryPremium: 16.35 },
        { action: "SELL", opt: "CE", strike: 1430, lots: 1, qty: 65, entryPremium: 53.25 },
        { action: "BUY", opt: "CE", strike: 1440, lots: 1, qty: 65, entryPremium: 46.8 },
      ],
      legCandles: {
        "1400-PE": [candle("2026-11-17T09:15:00+05:30", 14), candle("2026-11-17T15:00:00+05:30", 13.65)],
        "1410-PE": [candle("2026-11-17T09:15:00+05:30", 16.35), candle("2026-11-17T15:00:00+05:30", 16)],
        "1430-CE": [candle("2026-11-17T09:15:00+05:30", 53.25), candle("2026-11-17T15:00:00+05:30", 45.95)],
        "1440-CE": [candle("2026-11-17T09:15:00+05:30", 46.8), candle("2026-11-17T15:00:00+05:30", 40)],
      },
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const grid = await screen.findByTestId("replay-leg-candles-grid");
    // Internal vertical scroll region on desktop widths only; the card
    // itself stays in the right column above legs-at-playhead.
    expect(grid.className).toContain("overflow-y-auto");
    expect(grid.className).toContain("max-[1279px]:overflow-visible");
    expect(grid).toHaveAttribute("aria-label", "Leg candles, scroll for all legs");
    // Scrollable region is keyboard-focusable with the shared inset ring.
    expect(grid).toHaveAttribute("role", "region");
    expect(grid).toHaveAttribute("tabindex", "0");
    expect(grid.className).toContain("ring-inset");
    expect(grid.className).toContain("focus-visible:ring-2");
    expect(grid.className).toContain("var(--color-fin-state-focus)");
    expect(screen.getByTestId("replay-leg-candles-scroll-hint")).toHaveTextContent("Scroll for all legs");
    expect(screen.getByTestId("replay-leg-candles")).toContainElement(grid);
    // Title above the hint; hint exists only in this 3+ leg state.
    expect(screen.getByTitle("LEG CANDLES")).toBeInTheDocument();
    const candlesCard = screen.getByTestId("replay-leg-candles");
    expect(
      candlesCard.textContent!.indexOf("LEG CANDLES"),
    ).toBeLessThan(candlesCard.textContent!.indexOf("Scroll for all legs"));

    for (const key of ["1400-PE", "1410-PE", "1430-CE", "1440-CE"]) {
      const panel = screen.getByTestId(`replay-leg-candle-${key}`);
      expect(panel.className).toContain("min-h-40");
      expect(panel.className).toContain("shrink-0");
      expect(panel.className).not.toContain("flex-1");
      // Mobile floor is preserved for the page-scroll layout.
      expect(panel.className).toContain("max-[1279px]:min-h-56");
      expect(within(panel).getByTestId("mock-leg-chart")).toBeInTheDocument();
    }
    // Legs-at-playhead remains its own card below the candles.
    expect(screen.getByTestId("replay-legs")).toBeInTheDocument();
  });

  test("range slider updates rangePct on the workbench, matrix and heatmap", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-range-slider");
    // The heatmap body is an advanced tab now: open it before reading its props.
    fireEvent.click(screen.getByTestId("replay-view-tab-matrix"));
    await screen.findByTestId("mock-select-cell");

    expect(matrixMocks.heatmapProps.rangePct).toBe(0.08);
    expect(workbenchMocks.props.rangePct).toBe(8);
    expect(screen.getByTestId("replay-range-slider-readout")).toHaveTextContent("±8%");

    moveSlider("replay-range-slider", "End");
    expect(matrixMocks.heatmapProps.rangePct).toBe(0.2);
    expect(screen.getByTestId("replay-range-slider-readout")).toHaveTextContent("±20%");
    await waitFor(() => expect(workbenchMocks.props.rangePct).toBe(20));
  });

  test("dense table stays reachable as an advanced tab with identity and dated rows/columns", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-payoff-workbench");

    expect(screen.getByTestId("replay-view-tab-table")).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("replay-view-tab-table")).toHaveTextContent("Table (advanced)");
    // The table body is imported when the advanced tab is first opened.
    fireEvent.click(screen.getByTestId("replay-view-tab-table"));
    await screen.findByTestId("mock-payoff-table");
    expect(screen.getByTestId("mock-table-identity")).toBeInTheDocument();
    expect(screen.getByTestId("mock-table-kpi-strip")).toBeInTheDocument();
    expect(screen.getByTestId("mock-table-grid")).toBeInTheDocument();
    expect(screen.getByTestId("mock-table-col-spot")).toHaveTextContent("SPOT");
    expect(screen.getByTestId("mock-table-col-0")).toHaveTextContent("23 NOV");
    expect(screen.getByTestId("mock-table-col-1")).toHaveTextContent("18 DEC");
    expect(screen.getByTestId("mock-table-row-82.5")).toBeInTheDocument();
    expect(screen.getByTestId("mock-table-row-85")).toBeInTheDocument();

    // Frame-1 load: spot is the first frame's 82.5.
    expect(tableMocks.props.spot).toBe(82.5);
    expect(tableMocks.props.rangePct).toBe(0.08);
    expect(tableMocks.props.asOf).toBe("2026-11-17");
    expect(tableMocks.props.iv).toBeNull();
    expect(Array.isArray(tableMocks.props.legs)).toBe(true);
    expect((tableMocks.props.legs as unknown[]).length).toBe(2);
  });

  test("table onRangeChange drives the shared range slider and both payoff models", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-range-slider");
    fireEvent.click(screen.getByTestId("replay-view-tab-table"));
    await screen.findByTestId("mock-payoff-table");
    // Both advanced bodies must be mounted to observe their range prop.
    fireEvent.click(screen.getByTestId("replay-view-tab-matrix"));
    await screen.findByTestId("mock-select-cell");

    const slider = screen.getByTestId("replay-range-slider");
    expect(tableMocks.props.rangePct).toBe(0.08);
    expect(slider).toHaveAttribute("aria-valuenow", "1");

    fireEvent.click(screen.getByTestId("mock-table-range"));
    expect(screen.getByTestId("replay-range-slider-readout")).toHaveTextContent("±20%");
    expect(slider).toHaveAttribute("aria-valuenow", "3");
    expect(matrixMocks.heatmapProps.rangePct).toBe(0.2);
    expect(tableMocks.props.rangePct).toBe(0.2);
    await waitFor(() => expect(workbenchMocks.props.rangePct).toBe(20));
  });

  test("table cell selection moves the replay time and announces the strike", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    fireEvent.click(await screen.findByTestId("replay-view-tab-table"));
    await screen.findByTestId("mock-table-select-cell");

    // Frame-1 load is already the first snapshot.
    expect(screen.getByTestId("replay-clock")).toHaveTextContent("2026-11-17 09:48");

    fireEvent.click(screen.getByTestId("mock-table-select-cell"));
    expect(screen.getByTestId("replay-cell-note")).toHaveTextContent("₹85 · 2026-11-23");
    expect(screen.getByTestId("replay-cell-note")).toHaveTextContent(
      "replay time moved to snapshot 2 of 2 — the last recorded snapshot on that date",
    );
    expect(screen.getByTestId("replay-clock")).toHaveTextContent("2026-11-17 09:49");
    expect(matrixMocks.notify).toHaveBeenCalledTimes(1);
  });

  test("the clock readout carries the one-shot flow pulse and updates per frame", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-payoff-workbench");

    await waitFor(() =>
      expect(screen.getByTestId("replay-clock")).toHaveTextContent("2026-11-17 09:48"),
    );
    const clock = screen.getByTestId("replay-clock");
    expect(clock.className).toContain("[animation:flash-chg_600ms_ease-out]");
    expect(clock.className).toContain("duration-200");
    expect(clock.className).not.toContain("animate-pulse");

    moveSlider("replay-scrubber", "End");
    await waitFor(() =>
      expect(screen.getByTestId("replay-clock")).toHaveTextContent("2026-11-17 09:49"),
    );
  });

  test("table bottom view tabs switch the workstation chart tabs", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    fireEvent.click(await screen.findByTestId("replay-view-tab-table"));
    await screen.findByTestId("mock-table-view-pnl");

    fireEvent.click(screen.getByTestId("mock-table-view-pnl"));
    expect(screen.getByTestId("replay-view-tab-path")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("replay-path-panel")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("mock-table-view-contract"));
    expect(screen.getByTestId("replay-view-tab-payoff")).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByTestId("mock-table-view-table"));
    expect(screen.getByTestId("replay-view-tab-table")).toHaveAttribute("aria-selected", "true");
  });

  test("table receives recorded IV in decimal form and drops the intrinsic badge", async () => {
    setOptionsDockState("chain", {
      expiry: "2026-11-23",
      spot: 83,
      pcr: null,
      atmIv: 14.2,
      rows: [],
      asOf: null,
    } as never);
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    fireEvent.click(await screen.findByTestId("replay-view-tab-table"));
    await screen.findByTestId("mock-payoff-table");

    expect(tableMocks.props.iv).toBeCloseTo(0.142);
    expect(screen.getByTestId("replay-iv-readout")).toHaveTextContent("14.20% IV");
    expect(screen.queryByTestId("replay-table-intrinsic-badge")).toBeNull();
  });

  test("defaults to the P&L path even when the recorded chain has an IV quote", async () => {
    setOptionsDockState("chain", {
      expiry: "2026-11-23",
      spot: 83,
      pcr: null,
      atmIv: 14.2,
      rows: [],
      asOf: null,
    } as never);
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-payoff-workbench");

    expect(screen.getByTestId("replay-view-tab-path")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("replay-view-tab-payoff")).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("replay-view-tab-table")).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("replay-view-tab-table")).not.toHaveTextContent("intrinsic only");
    expect(screen.getByTestId("replay-view-tab-matrix")).not.toHaveTextContent("intrinsic only");
    expect(screen.queryByTestId("replay-iv-banner")).toBeNull();
    expect(screen.queryByTestId("replay-table-intrinsic-badge")).toBeNull();
    expect(screen.getByTestId("replay-payoff-panel")).toBeInTheDocument();
    expect(workbenchMocks.props.ivVolPoints).toBe(14.2);
  });

  test("uses chain ATM IV in decimal form when the dock has a chain", async () => {
    setOptionsDockState("chain", {
      expiry: "2026-11-23",
      spot: 83,
      pcr: null,
      atmIv: 14.2,
      rows: [],
      asOf: null,
    } as never);
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-iv-readout");
    fireEvent.click(screen.getByTestId("replay-view-tab-matrix"));
    await screen.findByTestId("mock-select-cell");

    expect(screen.getByTestId("replay-iv-readout")).toHaveTextContent("14.20% IV");
    expect(matrixMocks.heatmapProps.iv).toBeCloseTo(0.142);
    expect(workbenchMocks.props.ivVolPoints).toBe(14.2);
  });

  test("selecting a heatmap cell moves the replay time, notes the strike and toasts", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    fireEvent.click(await screen.findByTestId("replay-view-tab-matrix"));
    await screen.findByTestId("mock-select-cell");

    expect(screen.getByTestId("replay-clock")).toHaveTextContent("2026-11-17 09:48");

    fireEvent.click(screen.getByTestId("mock-select-cell"));
    expect(screen.getByTestId("replay-cell-note")).toHaveTextContent("₹85 · 2026-11-23");
    expect(screen.getByTestId("replay-cell-note")).toHaveTextContent(
      "replay time moved to snapshot 2 of 2 — the last recorded snapshot on that date",
    );
    expect(screen.getByTestId("replay-clock")).toHaveTextContent("2026-11-17 09:49");
    expect(matrixMocks.notify).toHaveBeenCalledTimes(1);
  });

  test("onSelectExpiry updates the highlighted expiry passed back to the heatmap", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    fireEvent.click(await screen.findByTestId("replay-view-tab-matrix"));
    await screen.findByTestId("mock-select-expiry");

    fireEvent.click(screen.getByTestId("mock-select-expiry"));
    expect(matrixMocks.heatmapProps.selectedExpiry).toContain("23 Nov");
  });

  test("projects monthly expiries when the dock has no chain data", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    fireEvent.click(await screen.findByTestId("replay-view-tab-matrix"));
    await screen.findByTestId("replay-matrix-kpis");

    expect(screen.getByTestId("replay-projected-note")).toBeInTheDocument();
    const expiries = matrixMocks.heatmapProps.expiries as string[];
    expect(expiries).toHaveLength(3);
    for (const expiry of expiries) {
      expect(expiry).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  test("projected monthly expiries keep the source weekday and ordinal", () => {
    const out = projectedMonthlyExpiries("2026-11-20");
    expect(out).toHaveLength(3);
    for (const entry of out) {
      expect(entry.projected).toBe(true);
      expect(entry.label).toContain("projected");
      expect(new Date(`${entry.date}T00:00:00Z`).getUTCDay()).toBe(5);
    }
  });

  test("section boundaries and inset separators use distinct semantic border tokens", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    const playback = await screen.findByTestId("replay-playback");
    expect(playback.className).toContain("border-fin-border-default");
    // Sticky transport on <1280px (solid surface already on the Paper),
    // static again at desktop widths.
    expect(playback.className).toContain("sticky");
    expect(playback.className).toContain("top-0");
    expect(playback.className).toContain("z-20");
    expect(playback.className).toContain("bg-fin-surface");
    expect(playback.className).toContain("min-[1280px]:static");
    expect(screen.getByTestId("replay-chart-card").className).toContain("border-fin-border-default");

    const legs = screen.getByTestId("replay-legs");
    const headerRule = legs.querySelector(".border-b") as HTMLElement;
    expect(headerRule.className).toContain("border-fin-border-subtle");
    // span -> value text -> KPI cell -> strip: the strip's single top rule
    // is the divider, and the cells themselves carry no border.
    const kpiCell = screen.getByTestId("replay-matrix-kpi-breakevens").parentElement?.parentElement as HTMLElement;
    expect(kpiCell.className).not.toContain("border-fin-border-subtle");
    const kpiStrip = kpiCell.parentElement as HTMLElement;
    expect(kpiStrip.className).toContain("border-fin-border-subtle");
    expect(kpiStrip.className).toContain("border-t");
    expect(screen.getByTestId("replay-pnl-stats").className).toContain("border-fin-border-subtle");
    const chartHeader = screen.getByTestId("replay-chart-header");
    expect(chartHeader.className).toContain("border-b");
    expect(chartHeader.className).toContain("border-fin-border-subtle");
  });

  test("a loaded structure with no frames explains the missing frames", async () => {
    preview.mockResolvedValue({ ...replay, frames: [], coverage: { ...replay.coverage, frames: 0 } });
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    expect(await screen.findByTestId("replay-missing-frames")).toHaveTextContent(
      "No prices came back for this expiry. Go to the Options Dock and try another expiry date.",
    );
    expect(screen.getByTestId("replay-empty")).toHaveTextContent("No recorded prices to replay");
    expect(screen.getByTestId("replay-empty")).toHaveTextContent("No recorded prices for this day.");
  });

  test("fmtDay renders the IST calendar day and passes unparseable strings through", () => {
    expect(fmtDay("2026-12-08")).toBe("Tue, 08 Dec, 2026");
    expect(fmtDay("2026-12-08T13:16:00+05:30")).toBe("Tue, 08 Dec, 2026");
    expect(fmtDay("not-a-date")).toBe("not-a-date");
    expect(fmtDay("")).toBe("");
    expect(fmtDay(null)).toBe("");
  });

  test("the timeline strip is gone: entry/fill facts stay in headers and rows", async () => {
    preview.mockResolvedValue({
      ...replay,
      entryTime: "2026-12-07T09:15:00+05:30",
      fillTime: "2026-12-08T09:16:00+05:30",
      frames: [
        { ...replay.frames[0], t: "2026-12-07T09:15:00+05:30" },
        { ...replay.frames[1], t: "2026-12-08T09:49:00+05:30" },
      ],
    });
    setPendingOrder({ ...request, entryTs: "2026-12-07T09:15:00+05:30" });
    render(() => <ReplayPanel />);

    await screen.findByTestId("replay-total");
    expect(screen.queryByTestId("replay-timeline")).toBeNull();
    expect(document.body.textContent).not.toContain("Entry asked for");
    expect(document.body.textContent).not.toContain("first recorded snapshot");
  });

  test("coverage reads as one terse line with exact times, counts and shortfalls", () => {
    const at = (clock: string) => ({ ...replay.frames[0], t: `2026-11-17T${clock}:00+05:30` });
    // Dense case: 20 one-minute frames keep the minute/gap reading.
    const dense = Array.from({ length: 20 }, (_row, index) =>
      at(`09:${String(15 + index).padStart(2, "0")}`),
    );
    expect(
      coverageLine(
        {
          frames: 20,
          first: "2026-11-17T09:15:00+05:30",
          last: "2026-11-17T09:34:00+05:30",
          gaps: 0,
        },
        dense,
      ),
    ).toBe("09:15–09:34 IST · 20 1m prices");

    // Dense with gaps names only the missing-leg minutes — no 375 denominator.
    expect(
      coverageLine(
        {
          frames: 20,
          first: "2026-11-17T09:15:00+05:30",
          last: "2026-11-17T09:34:00+05:30",
          gaps: 4,
        },
        dense,
      ),
    ).toBe("09:15–09:34 IST · 20 1m prices · 4 missing");

    // Snapshot case: two frames hours apart are recorded snapshots, never
    // minute continuity; the after-entry segment appears only when priced=false.
    expect(
      coverageLine(
        {
          frames: 2,
          first: "2026-11-17T09:20:00+05:30",
          last: "2026-11-17T15:29:00+05:30",
          gaps: 3,
        },
        [at("09:20"), at("15:29")],
      ),
    ).toBe("09:20–15:29 IST · 2 snapshots");

    const unpriced = { ...replay.frames[0], priced: false };
    expect(
      coverageLine(
        {
          frames: 2,
          first: "2026-11-17T09:20:00+05:30",
          last: "2026-11-17T15:29:00+05:30",
          gaps: 1,
        },
        [at("09:20"), { ...unpriced, t: "2026-11-17T15:29:00+05:30" }],
      ),
    ).toBe("09:20–15:29 IST · 2 snapshots · 1 unpriced");

    // Singular snapshot pluralises correctly.
    expect(
      coverageLine(
        {
          frames: 1,
          first: "2026-11-17T09:48:00+05:30",
          last: "2026-11-17T09:48:00+05:30",
          gaps: 0,
        },
        [at("09:48")],
      ),
    ).toBe("09:48 IST · 1 snapshot");

    expect(coverageLine({ frames: 0, first: null, last: null, gaps: 0 })).toBe(
      "No priced minutes recorded.",
    );
  });

  test("the playback header shows the coverage line, not raw ISO pair", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const coverage = await screen.findByTestId("replay-coverage");
    expect(coverage).toHaveTextContent("09:48–09:49 IST · 2 snapshots");
    expect(coverage.textContent).not.toContain("2026-11-17T");
  });

  test("an expired position reports its outcome instead of 'open until expiry'", async () => {
    upsertPosition({
      ...position,
      id: 9,
      status: "expired",
      realizedPnl: -420.75,
      totalPnl: -420.75,
    });
    frames.mockResolvedValueOnce({
      ...replay,
      positionId: 9,
      summary: { ...replay.summary, realized: -420.75, total: -420.75 },
    });
    render(() => <ReplayPanel positionId={9} />);

    expect(screen.queryByTestId("replay-committed-note")).toBeNull();
    const summary = await screen.findByTestId("replay-exit-summary");
    await waitFor(() => expect(summary).toHaveTextContent("expired"));
    expect(summary).toHaveTextContent("-₹420.75");
    expect(document.body.textContent).not.toContain("open in the paper book until expiry");
    expect(screen.getByTestId("replay-commit-badge")).toHaveTextContent("Saved to paper book — expired");
  });

  test("an expired position with no frames shows the settled result, not a retry hint", async () => {
    upsertPosition({
      ...position,
      id: 9,
      status: "expired",
      realizedPnl: 120,
      totalPnl: 120,
    });
    frames.mockResolvedValueOnce({
      ...replay,
      positionId: 9,
      frames: [],
      coverage: { ...replay.coverage, frames: 0 },
      summary: { ...replay.summary, realized: 120, total: 120 },
    });
    render(() => <ReplayPanel positionId={9} />);

    const expired = await screen.findByTestId("replay-expired");
    expect(expired).toHaveTextContent("Expired · total +₹120");
    expect(screen.queryByTestId("replay-missing-frames")).toBeNull();
    expect(screen.getByTestId("replay-empty")).toHaveTextContent("Expired position");
  });

  test("an expired position without an outcome says so honestly", async () => {
    frames.mockResolvedValueOnce({
      ...replay,
      positionId: 9,
      expiry: "2020-01-01",
      frames: [],
      coverage: { ...replay.coverage, frames: 0 },
      summary: { ...replay.summary, realized: 0, total: 0 },
    });
    render(() => <ReplayPanel positionId={9} />);

    expect(await screen.findByTestId("replay-expired")).toHaveTextContent(
      "Expired without a priced close",
    );
  });

  test("a failed load offers RETRY that re-runs the same replay request", async () => {
    preview.mockRejectedValueOnce(new Error("HTTP 502 upstream connect ECONNRESET"));
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const retry = await screen.findByTestId("replay-retry");
    preview.mockResolvedValueOnce(replay);
    fireEvent.click(retry);

    expect(await screen.findByTestId("replay-total")).toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(preview.mock.calls[1][0]).toMatchObject({ source: "replay", underlying: "IRFC" });
    expect(screen.queryByTestId("replay-error")).toBeNull();
  });

  test("a failed id-backed load shows exactly one RETRY", async () => {
    frames.mockRejectedValue(new Error("HTTP 502 upstream connect ECONNRESET"));
    setPendingOrder(request);
    render(() => <ReplayPanel positionId={4} />);

    expect(await screen.findByTestId("replay-retry")).toBeInTheDocument();
    expect(screen.queryByTestId("replay-empty-retry")).toBeNull();
  });

  test("a failed preview leads with human copy and demotes the API error to detail", async () => {
    preview.mockRejectedValueOnce(new Error("HTTP 502 upstream connect ECONNRESET"));
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const alert = await screen.findByTestId("replay-error");
    expect(alert.textContent ?? "").toContain(
      "Couldn't load the recorded prices for this replay. Press Retry — if it keeps failing, rebuild the same option legs in the Options Dock.",
    );
    expect(alert.textContent?.startsWith("HTTP")).toBe(false);
    expect(alert.querySelector("details")?.textContent).toContain("ECONNRESET");
    expect(alert.querySelector("[title]")).toHaveAttribute("title", "HTTP 502 upstream connect ECONNRESET");
  });

  test("a failed commit leads with human copy and keeps the transport error in detail", async () => {
    place.mockRejectedValueOnce(new Error("POST /api/options/paper/order 500"));
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const commit = await screen.findByTestId("replay-commit");
    await waitFor(() => expect(screen.queryByTestId("replay-loading")).toBeNull());
    fireEvent.click(commit);

    const alert = await screen.findByTestId("replay-error");
    expect(alert.textContent ?? "").toContain("Couldn't commit this structure");
    expect(alert.querySelector("details")?.textContent).toContain("POST /api/options/paper/order 500");
  });

  test("scrubber ticks label every frame at five frames on desktop, first/mid/last compact", async () => {
    const fiveFrames = {
      ...replay,
      frames: [0, 1, 2, 3, 4].map((i) => ({
        ...replay.frames[0],
        t: `2026-11-17T09:${String(48 + i).padStart(2, "0")}:00+05:30`,
      })),
      coverage: {
        frames: 5,
        first: "2026-11-17T09:48:00+05:30",
        last: "2026-11-17T09:52:00+05:30",
        gaps: 0,
      },
    };
    preview.mockResolvedValueOnce(fiveFrames);
    setPendingOrder(request);
    const wide = render(() => <ReplayPanel />);
    await screen.findByTestId("replay-total");
    const wideLabels = Array.from(
      screen.getByTestId("replay-scrubber-ticks").querySelectorAll("span"),
    ).map((el) => el.textContent);
    expect(wideLabels).toEqual(["09:48", "09:49", "09:50", "09:51", "09:52"]);
    wide.unmount();

    resetOptionsPaper();
    stubNarrowViewport();
    setPendingOrder(request);
    preview.mockResolvedValueOnce(fiveFrames);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-total");
    const compactLabels = Array.from(
      screen.getByTestId("replay-scrubber-ticks").querySelectorAll("span"),
    ).map((el) => el.textContent);
    expect(compactLabels).toEqual(["09:48", "09:50", "09:52"]);
  });

  test("wide viewports keep descriptive tab labels and a persistent scroll hint", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-table-scroll");

    expect(screen.getByTestId("replay-view-tab-table")).toHaveTextContent("Table (advanced)");
    expect(screen.getByTestId("replay-view-tab-matrix")).toHaveTextContent("Payoff heatmap (advanced)");
    // Desktop tablist carries no fade mask.
    expect(screen.getByTestId("replay-view-tablist").className).not.toContain("mask-image");
    expect(screen.getByTestId("replay-table-scroll-hint")).toHaveTextContent("Scroll sideways");
    expect(screen.queryByTestId("replay-playhead")).toBeNull();
    expect(screen.getByTestId("replay-state-badge")).toHaveTextContent("READY");
    // Desktop frame readout sits beside the clock inside the one transport
    // row (the slider header is hidden on wide viewports): on the slider's
    // own line the full ISO clock read as a track label and the badge
    // clipped at the playback card's right edge.
    const readout = screen.getByTestId("replay-scrubber-readout");
    expect(readout).toHaveTextContent("Frame 1 of 2");
    expect(screen.getByTestId("replay-frame-clock-row").contains(readout)).toBe(true);
    expect(screen.getByTestId("replay-controls-row").contains(readout)).toBe(true);
    const clock = screen.getByTestId("replay-clock");
    // Non-compact scrubber keeps the primitive's 20px default hit height.
    expect((screen.getByTestId("replay-scrubber-track") as HTMLElement).style.height).toBe("20px");
    // Clock sits in its pulse wrapper span inside the same readout Box.
    expect(readout.parentElement).toBe(clock.parentElement?.parentElement);
    expect(
      readout.compareDocumentPosition(clock) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByTestId("replay-scrubber").contains(readout)).toBe(false);
  });

  test("payoff-at-spot and summary placeholders explain the missing curve and range", async () => {
    preview.mockResolvedValue({ ...replay, payoff: { spots: [], expiry: [] }, breakevens: [] });
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const stat = await screen.findByTestId("replay-payoff-at-spot");
    const value = stat.querySelector("[title]") as HTMLElement;
    expect(value).toHaveTextContent("—");
    expect(value.getAttribute("title") ?? "").toContain("No payoff curve");
    const be = screen.getByTestId("replay-matrix-kpi-breakevens");
    expect(be).toBeInTheDocument();
  });

  test("projected expiries are labelled individually in the projection note", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    fireEvent.click(await screen.findByTestId("replay-view-tab-matrix"));
    await screen.findByTestId("replay-projected-note");

    const note = screen.getByTestId("replay-projected-note");
    expect(note.textContent ?? "").toMatch(/Expiry dates after 2026-11-23 \(2026-12-\d\d/);
    expect(note).toHaveTextContent("are estimated as the same weekday each month — no prices are invented for them.");
  });

  test("the projected-expiry note stays off the payoff and path tabs", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-matrix-kpis");

    expect(screen.queryByTestId("replay-projected-note")).toBeNull();
    fireEvent.click(screen.getByTestId("replay-view-tab-path"));
    expect(screen.queryByTestId("replay-projected-note")).toBeNull();
    fireEvent.click(screen.getByTestId("replay-view-tab-table"));
    expect(await screen.findByTestId("replay-projected-note")).toBeInTheDocument();
  });

  test("spot chart fetch is lazy: nothing loads until the SPOT tab opens", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-payoff-workbench");

    expect(fetchSpot).not.toHaveBeenCalled();
    expect(screen.getByTestId("replay-spot-panel")).toBeInTheDocument();
  });

  test("opening SPOT fetches the session-day 5m candles and clips them at the replay time", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-payoff-workbench");

    fireEvent.click(screen.getByTestId("replay-view-tab-spot"));

    const panel = screen.getByTestId("replay-spot-panel");
    const chart = await within(panel).findByTestId("mock-leg-chart");
    await waitFor(() => expect(chart).toHaveAttribute("data-candles", "2"));
    expect(fetchSpot).toHaveBeenCalledWith("IRFC", 5, previewDaysForDate("2026-11-17"));
    expect(chart).toHaveAttribute("data-chart-type", "candles");
    expect(chart).toHaveAttribute("data-hide-last-value-tag", "true");
    const markers = JSON.parse(chart.getAttribute("data-touch-markers") ?? "[]") as Array<Record<string, unknown>>;
    // Frame-1 load (09:48): the marker carries the HH:MM timestamp, spot 82.5.
    expect(markers).toEqual([
      { time: "2026-11-17T09:45", value: 82.5, shape: "circle", text: "09:45", color: palette.PRIMARY },
    ]);
    expect(within(panel).getByTestId("replay-spot-meta")).toHaveTextContent(
      `IRFC · ${fmtDay("2026-11-17")} · 5-minute candles · replay time 09:48`,
    );
    expect(within(panel).queryByTestId("replay-spot-fallback-note")).toBeNull();
  });

  test("scrubbing the replay time earlier reduces the clipped spot set and moves the marker", async () => {
    preview.mockResolvedValueOnce({
      ...replay,
      frames: [
        { ...replay.frames[0], t: "2026-11-17T09:44:00+05:30" },
        { ...replay.frames[1], t: "2026-11-17T09:49:00+05:30" },
      ],
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-payoff-workbench");

    fireEvent.click(screen.getByTestId("replay-view-tab-spot"));
    const panel = screen.getByTestId("replay-spot-panel");
    const chart = await within(panel).findByTestId("mock-leg-chart");
    // Frame-1 load (09:44) clips to the 09:15 candle only.
    await waitFor(() => expect(chart).toHaveAttribute("data-candles", "1"));
    let markers = JSON.parse(chart.getAttribute("data-touch-markers") ?? "[]") as Array<Record<string, unknown>>;
    expect(markers[0]).toMatchObject({ time: "2026-11-17T09:15", text: "09:15" });
    expect(within(panel).getByTestId("replay-spot-meta")).toHaveTextContent("replay time 09:44");

    moveSlider("replay-scrubber", "End");
    await waitFor(() => expect(chart).toHaveAttribute("data-candles", "2"));
    markers = JSON.parse(chart.getAttribute("data-touch-markers") ?? "[]") as Array<Record<string, unknown>>;
    expect(markers[0]).toMatchObject({ time: "2026-11-17T09:45", text: "09:45" });
    expect(within(panel).getByTestId("replay-spot-meta")).toHaveTextContent("replay time 09:49");
  });

  test("a failed spot fetch falls back to recorded frame spots as a line chart", async () => {
    fetchSpot.mockResolvedValueOnce(null);
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-payoff-workbench");

    fireEvent.click(screen.getByTestId("replay-view-tab-spot"));
    moveSlider("replay-scrubber", "End");
    const panel = screen.getByTestId("replay-spot-panel");
    const chart = await within(panel).findByTestId("mock-leg-chart");
    await waitFor(() => expect(chart).toHaveAttribute("data-candles", "2"));
    expect(chart).toHaveAttribute("data-chart-type", "line");
    const markers = JSON.parse(chart.getAttribute("data-touch-markers") ?? "[]") as Array<Record<string, unknown>>;
    expect(markers).toEqual([
      { time: "2026-11-17T09:49:00+05:30", value: 83, shape: "circle", text: "09:49", color: palette.PRIMARY },
    ]);
    expect(within(panel).getByTestId("replay-spot-fallback-note")).toHaveTextContent(
      "Showing recorded underlying snapshots — spot candles unavailable.",
    );
    expect(screen.queryByTestId("replay-spot-error")).toBeNull();
    expect(screen.queryByTestId("replay-spot-retry")).toBeNull();
    expect(screen.getByTestId("replay-spot-meta")).toHaveTextContent("5-minute candles");
  });

  test("a failed spot fetch with no usable frame spots shows the error block and RETRY refetches", async () => {
    fetchSpot.mockResolvedValueOnce(null);
    preview.mockResolvedValueOnce({
      ...replay,
      frames: replay.frames.map((frame) => ({ ...frame, spot: Number.NaN })),
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-payoff-workbench");

    fireEvent.click(screen.getByTestId("replay-view-tab-spot"));
    const error = await screen.findByTestId("replay-spot-error");
    expect(error).toHaveTextContent(
      "Spot chart unavailable for this session — candles could not be loaded.",
    );
    // Meta row persists into the error state (session date fallback).
    expect(screen.getByTestId("replay-spot-meta")).toHaveTextContent("5-minute candles");

    fireEvent.click(screen.getByTestId("replay-spot-retry"));
    const panel = screen.getByTestId("replay-spot-panel");
    const chart = await within(panel).findByTestId("mock-leg-chart");
    await waitFor(() => expect(chart).toHaveAttribute("data-candles", "2"));
    expect(fetchSpot).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("replay-spot-error")).toBeNull();
  });

  test("a spot fetch that never settles times out at 10s into the error state (meta throughout)", async () => {
    fetchSpot.mockReturnValue(new Promise(() => {}));
    // No finite frame spots either, so the fallback line cannot rescue it.
    preview.mockResolvedValueOnce({
      ...replay,
      frames: replay.frames.map((frame) => ({ ...frame, spot: Number.NaN })),
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-payoff-workbench");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(screen.getByTestId("replay-view-tab-spot"));
      await Promise.resolve();
      await Promise.resolve();
      const panel = screen.getByTestId("replay-spot-panel");
      expect(within(panel).getByTestId("replay-spot-loading")).toBeInTheDocument();
      expect(within(panel).getByTestId("replay-spot-loading-label")).toHaveTextContent(
        "Loading spot candles…",
      );
      expect(within(panel).getByTestId("replay-spot-meta")).toHaveTextContent("5-minute candles");

      // Still loading just before the bound; error lands at 10s.
      vi.advanceTimersByTime(9_999);
      expect(within(panel).getByTestId("replay-spot-loading")).toBeInTheDocument();
      expect(screen.queryByTestId("replay-spot-error")).toBeNull();

      vi.advanceTimersByTime(1);
      for (let tick = 0; tick < 6; tick += 1) await Promise.resolve();

      expect(within(panel).getByTestId("replay-spot-error")).toHaveTextContent(
        "Spot chart didn't load in time — press Retry. The rest of this replay is unaffected.",
      );
      expect(within(panel).getByTestId("replay-spot-retry")).toBeInTheDocument();
      expect(within(panel).getByTestId("replay-spot-meta")).toHaveTextContent("5-minute candles");
      expect(fetchSpot).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }

    fetchSpot.mockResolvedValue(spotPreview);
    fireEvent.click(screen.getByTestId("replay-spot-retry"));
    const panel = screen.getByTestId("replay-spot-panel");
    const chart = await within(panel).findByTestId("mock-leg-chart");
    await waitFor(() => expect(chart).toHaveAttribute("data-candles", "2"));
    expect(screen.queryByTestId("replay-spot-error")).toBeNull();
  });

  test("clipped-empty spot state names the playhead clock and exits back to payoff", async () => {
    fetchSpot.mockResolvedValueOnce({
      ...spotPreview,
      candles: [
        { time: "2026-11-17T10:00", date: "2026-11-17", time_str: "10:00", open: 83, high: 83.2, low: 82.9, close: 83.1, volume: 100 },
      ],
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-payoff-workbench");

    fireEvent.click(screen.getByTestId("replay-view-tab-spot"));
    const panel = screen.getByTestId("replay-spot-panel");
    await within(panel).findByTestId("replay-spot-empty");
    moveSlider("replay-scrubber", "End");
    await waitFor(() => expect(screen.getByTestId("replay-clock")).toHaveTextContent("09:49"));
    await waitFor(() =>
      expect(within(panel).getByTestId("replay-spot-empty")).toHaveTextContent(
        "No spot candles recorded at or before 09:49 yet",
      ),
    );
    expect(within(panel).getByTestId("replay-spot-empty").parentElement?.querySelector("svg")).not.toBeNull();

    fireEvent.click(screen.getByTestId("replay-spot-goto-payoff"));
    expect(screen.getByTestId("replay-view-tab-payoff")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("replay-spot-panel")).toBeInTheDocument();
  });

  test("a Sunday session falls back to Friday candles and the meta names Friday", async () => {
    preview.mockResolvedValueOnce({
      ...replay,
      frames: [
        { ...replay.frames[0], t: "2026-12-06T12:15:00+05:30" },
        { ...replay.frames[1], t: "2026-12-06T13:16:00+05:30" },
      ],
    });
    fetchSpot.mockResolvedValueOnce({
      ...spotPreview,
      symbol: "IRFC",
      candles: [
        { time: "2026-12-04T09:15", date: "2026-12-04", time_str: "09:15", open: 82.4, high: 82.6, low: 82.3, close: 82.5, volume: 900 },
        { time: "2026-12-04T12:10", date: "2026-12-04", time_str: "12:10", open: 82.8, high: 83.0, low: 82.7, close: 82.9, volume: 700 },
        { time: "2026-12-04T13:20", date: "2026-12-04", time_str: "13:20", open: 83.0, high: 83.2, low: 82.9, close: 83.1, volume: 650 },
      ],
    });
    setPendingOrder({ ...request, entryTs: "2026-12-06T12:15:00+05:30" });
    render(() => <ReplayPanel endTs="2026-12-06T15:00:00+05:30" />);
    await screen.findByTestId("replay-payoff-workbench");

    fireEvent.click(screen.getByTestId("replay-view-tab-spot"));

    const panel = screen.getByTestId("replay-spot-panel");
    const chart = await within(panel).findByTestId("mock-leg-chart");
    // Frame-1 load (12:15 Sunday): Friday candles up to the 12:15 clock;
    // the 13:20 candle is excluded.
    await waitFor(() => expect(chart).toHaveAttribute("data-candles", "2"));
    const markers = JSON.parse(chart.getAttribute("data-touch-markers") ?? "[]") as Array<Record<string, unknown>>;
    expect(markers[0]).toMatchObject({ time: "2026-12-04T12:10", text: "12:10" });
    expect(within(panel).getByTestId("replay-spot-meta")).toHaveTextContent(
      `IRFC · ${fmtDay("2026-12-04")} · 5-minute candles · replay time 12:15`,
    );
    expect(within(panel).getByTestId("replay-spot-fallback-note")).toHaveTextContent(
      `Showing spot candles for ${fmtDay("2026-12-04")} — the last trading day recorded before ${fmtDay("2026-12-06")}.`,
    );
    expect(fetchSpot).toHaveBeenCalledWith("IRFC", 5, previewDaysForDate("2026-12-06"));
  });

  test("tabs, sliders and the play control expose stable keyboard affordances", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-matrix-kpis");

    const tabs = [
      ["replay-view-tab-table", "Table (advanced)"],
      ["replay-view-tab-matrix", "Payoff heatmap (advanced)"],
      ["replay-view-tab-path", "Profit/loss over time"],
      ["replay-view-tab-spot", "Spot chart"],
      ["replay-view-tab-payoff", "Expiry payoff"],
    ] as const;
    for (const [testId, name] of tabs) {
      const tab = screen.getByTestId(testId);
      expect(tab.textContent?.trim()).toContain(name);
      expect(tab).toHaveAttribute("role", "tab");
    }
    expect(screen.getByTestId("replay-view-tab-table")).toHaveTextContent("intrinsic only");
    expect(screen.getByTestId("replay-view-tab-matrix")).toHaveTextContent("intrinsic only");

    const scrubber = screen.getByTestId("replay-scrubber");
    expect(scrubber).toHaveAttribute("aria-label", "Replay time");
    expect(scrubber.getAttribute("aria-valuetext") ?? "").toContain("Frame 1 of 2");
    const range = screen.getByTestId("replay-range-slider");
    expect(range).toHaveAttribute("aria-label", "SPOT RANGE");
    expect(range.getAttribute("aria-valuetext") ?? "").toContain("±8%");

    const play = screen.getByTestId("replay-play");
    // Loaded at frame 1, so the button reads as the start affordance.
    expect(play).toHaveTextContent("Play");
    expect(play).toHaveAttribute("aria-label", "Play replay");
    expect(play).toHaveAttribute("title", "Play replay (Space)");
    expect(play).toHaveAttribute("aria-keyshortcuts", "Space");
    expect(screen.getByTestId("replay-state-badge")).toHaveTextContent("READY");
    expect(screen.getByTestId("replay-play-status")).toHaveTextContent("Paused at frame 1 of 2");
    fireEvent.click(play);
    expect(play).toHaveAttribute("aria-label", "Pause replay");
    expect(play).toHaveAttribute("title", "Pause replay (Space)");
    expect(play).toHaveTextContent("Pause");
    expect(screen.getByTestId("replay-state-badge")).toHaveTextContent("PLAYING 1×");
    expect(screen.getByTestId("replay-play-status")).toHaveTextContent("Playing");
    expect(screen.getByTestId("replay-transport-status")).toHaveTextContent(
      "Playing recording",
    );
  });

  test("heatmap keyboard mirror and cell note share one announced selection path", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    fireEvent.click(await screen.findByTestId("replay-view-tab-matrix"));
    await screen.findByTestId("mock-select-cell");
    expect(screen.getByTestId("replay-keyboard-hint")).toHaveTextContent(
      "Keyboard: arrow keys move the cursor, Enter jumps the replay time to that expiry's recorded snapshot (or the last snapshot if that date wasn't recorded).",
    );

    fireEvent.click(screen.getByTestId("mock-select-cell"));
    const note = screen.getByTestId("replay-cell-note");
    expect(note.parentElement).toHaveAttribute("role", "status");
    expect(note.parentElement).toHaveAttribute("aria-live", "polite");
    expect(screen.getByTestId("replay-clock")).toHaveTextContent("2026-11-17 09:49");
  });

  test("chart panels fill their tab while either chart tab is visible", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-chart-card");

    const payoffPanel = screen.getByTestId("replay-payoff-panel");
    expect(payoffPanel.className).toContain("flex-1");
    expect(payoffPanel.className).toContain("min-h-0");
    expect(screen.queryByTestId("replay-charts-grid")).toBeNull();

    fireEvent.click(screen.getByTestId("replay-view-tab-path"));
    expect(screen.getByTestId("replay-path-panel").className).toContain("flex-1");
    expect(screen.getByTestId("replay-path-chart")).toBeInTheDocument();
  });

  test("chart options use readable labels, tinted areas and surfaced mark labels", () => {
    const path = pathChartOption(replay, replay.frames[1].t) as unknown as ChartOption;
    expect(path.xAxis.axisLabel.fontSize).toBe(typeSize("micro"));
    expect(path.tooltip.backgroundColor).toBe(palette.TOOLTIP_BG);
    expect(path.tooltip.textStyle.color).toBe(palette.TOOLTIP_TEXT);
    expect(path.tooltip.formatter([
      { seriesName: "net P&L", axisValue: replay.frames[1].t, value: [replay.frames[1].t, -25] },
    ])).toContain("Profit/loss at recorded prices");

    const rows = path.series;
    expect(rows[0].areaStyle?.color).toBe(PROFIT_AREA_TINT);
    expect(rows[0].areaStyle?.opacity).toBeUndefined();
    expect(rows[2].markLine?.data[0].label?.backgroundColor).toBe(palette.SURFACE);
    expect(rows[2].markPoint?.data[0].coord).toEqual([replay.frames[1].t, -25]);

    const payoff = payoffChartOption(replay, 83, -900) as unknown as ChartOption;
    const pRows = payoff.series;
    expect(pRows[1].areaStyle?.color).toBe(LOSS_AREA_TINT);
    expect(pRows[2].markPoint?.data[0].coord).toEqual([83, -900]);
    const spot = pRows[2].markLine?.data.find((mark) => mark.label?.formatter === "SPOT");
    expect(spot?.label?.backgroundColor).toBe(palette.SURFACE);
    expect(payoff.tooltip.formatter({ value: [83, -900] })).toContain("Expiry payoff");
  });

  test("compact path chart widens label gutters and thins category ticks", () => {
    const read = (compact: boolean) => pathChartOption(replay, replay.frames[1].t, compact) as unknown as {
      grid: { bottom: string };
      xAxis: { axisLabel: { interval?: string | number; hideOverlap?: boolean; formatter: (value: string) => string } };
    };
    const wide = read(false);
    const narrow = read(true);

    expect(wide.grid.bottom).toBe("26px");
    expect(narrow.grid.bottom).toBe("40px");
    expect(wide.xAxis.axisLabel.interval).toBeUndefined();
    // "auto" + hideOverlap hid every tick at 390; show all four HH:MM labels.
    expect(narrow.xAxis.axisLabel.interval).toBe(0);
    expect(narrow.xAxis.axisLabel.hideOverlap).toBe(false);
    expect(wide.xAxis.axisLabel.formatter(replay.frames[1].t)).toBe("11-17 09:49");
    expect(narrow.xAxis.axisLabel.formatter(replay.frames[1].t)).toBe("09:49");
  });

  test("single-view layout: root fills its container and the header wraps instead of clipping", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    const panel = await screen.findByTestId("options-replay-panel");
    expect(panel.className).toContain("h-full");
    expect(panel.className).toContain("min-h-0");
    expect(panel.className).toContain("flex-col");

    const meta = screen.getByTestId("replay-meta");
    // One header row: back link, position badges and the Value-at exit inline.
    expect(meta.contains(screen.getByTestId("replay-back-to-positions"))).toBe(true);
    expect(meta.contains(await screen.findByTestId("replay-exit-time"))).toBe(true);
    // Wrapped, never nowrap-clipped: the exit summary must stay fully visible.
    expect(meta.className).toContain("flex-wrap");
    expect(meta.className.split(/\s+/)).not.toContain("flex-nowrap");
    expect(meta.className).toContain("min-h-9");

    const body = screen.getByTestId("replay-body");
    expect(body.className).toContain("grid-cols-[minmax(0,1fr)_400px]");
    expect(body.className).toContain("gap-2");
    expect(body.className).toContain("px-2");
    expect(body.className).toContain("pb-2");
    expect(body.className).toContain("flex-1");
    expect(body.className).toContain("min-h-0");
  });

  test("transport is one row with a prominent net P&L; spot range lives in the chart header", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    const controlsRow = await screen.findByTestId("replay-controls-row");
    for (const testId of ["replay-play", "replay-speed", "replay-scrubber", "replay-scrubber-readout", "replay-clock"]) {
      expect(controlsRow.contains(screen.getByTestId(testId))).toBe(true);
    }
    const net = screen.getByTestId("replay-transport-netpnl");
    expect(controlsRow.contains(net)).toBe(true);
    expect(net).toHaveTextContent("-₹125");
    expect(net.className).toContain("text-ui-heading");
    // The scrubber yields width first (min-w-0 flex slot); the net readout
    // never clips — it stays shrink-0 on one nowrap line.
    const scrubberWrapper = screen.getByTestId("replay-scrubber").closest("[title]") as HTMLElement;
    expect(scrubberWrapper.className).toContain("min-w-0");
    expect(scrubberWrapper.className).toContain("flex-1");
    expect(net.className).toContain("shrink-0");
    expect(net.className).toContain("whitespace-nowrap");
    // Frame/clock text truncates (full text in title) before the row clips.
    const frameRow = screen.getByTestId("replay-frame-clock-row");
    expect(frameRow.className).toContain("min-w-0");
    expect(frameRow.className.split(/\s+/)).not.toContain("shrink-0");
    const readout = screen.getByTestId("replay-scrubber-readout");
    expect(readout.className).toContain("truncate");
    expect(readout).toHaveAttribute("title", "Frame 1 of 2");
    const clock = screen.getByTestId("replay-clock");
    expect(clock.className).toContain("truncate");
    expect(clock).toHaveAttribute("title", "2026-11-17 09:48");
    // Header exit segment shrinks and wraps instead of clipping at the edge.
    const exitRow = screen.getByTestId("replay-exit-row");
    expect(exitRow.className).toContain("min-w-0");
    expect(exitRow.className.split(/\s+/)).not.toContain("shrink-0");
    // The time pill wins over the summary: fixed 112px floor, never shrinks;
    // the summary beside it wraps to a second line rather than truncating.
    const pill = screen.getByTestId("replay-exit-time-pill");
    expect(pill.className).toContain("shrink-0");
    expect(pill.className).toContain("whitespace-nowrap");
    expect(pill.className).not.toContain("min-w-[");
    expect(pill.contains(screen.getByTestId("replay-exit-time"))).toBe(true);
    const summary = screen.getByTestId("replay-exit-summary");
    expect(summary.className).toContain("min-w-0");
    expect(summary.className).toContain("whitespace-normal");
    expect(summary.className).toContain("break-words");
    expect(summary.className.split(/\s+/)).not.toContain("truncate");
    // The narration line is sr-only now — it must not cost a transport row.
    expect(screen.getByTestId("replay-transport-status").className).toContain("sr-only");

    const chartCard = screen.getByTestId("replay-chart-card");
    const range = screen.getByTestId("replay-range-controls");
    expect(chartCard.contains(range)).toBe(true);
    expect(screen.getByTestId("replay-playback").contains(range)).toBe(false);
    expect(screen.getByTestId("replay-chart-header").contains(screen.getByTestId("replay-view-tablist"))).toBe(true);
    expect(screen.getByTestId("replay-chart-header").contains(range)).toBe(true);
    // Tabs scroll inside their own min-w-0 flex slot; the SPOT RANGE
    // segment keeps its full width (shrink-0) beside them.
    const tablist = screen.getByTestId("replay-view-tablist");
    expect(tablist.className).toContain("min-w-0");
    expect(tablist.className).toContain("overflow-x-auto");
    expect(tablist.className.split(/\s+/)).not.toContain("shrink-0");
    expect(range.className).toContain("shrink-0");

    const path = screen.getByTestId("replay-path-chart");
    expect(path.className).toContain("flex-1");
    expect(path.className).toContain("min-h-0");
    expect(path.style.height).toBe("");
  });

  test("leg tiles distribute header, fill/now and MTM; stats stay pinned shrink-0", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-legs");

    const list = screen.getByTestId("replay-legs-list");
    expect(list.className).toContain("flex-1");
    expect(list.className).toContain("min-h-0");
    expect(list.className).toContain("overflow-y-auto");
    for (const key of ["82.5-CE", "85-CE"]) {
      const tile = screen.getByTestId(`replay-leg-${key}`);
      expect(tile.className).toContain("flex-1");
      expect(tile.style.justifyContent).toBe("space-between");
      expect(tile.className).toContain("border-fin-border-subtle");
      // Active MTM is the tile's bottom line — a direct child of the tile.
      expect(screen.getByTestId(`replay-leg-mtm-${key}`).parentElement).toBe(tile);
    }
    expect(screen.getByTestId("replay-pnl-stats").className).toContain("shrink-0");
    const candles = screen.getByTestId("replay-leg-candles");
    expect(candles.className).toContain("shrink-0");
    expect(candles.className).not.toContain("flex-1");
  });
});

describe("ReplayPanel exit-time controls", () => {
  beforeEach(() => {
    resetOptionsPaper();
    vi.clearAllMocks();
    setOptionsDockState("chain", null);
    setOptionsDockState("expiries", []);
    routerMocks.navigate.mockClear();
    routerMocks.searchParams = {};
    routerMocks.params = {};
    preview.mockResolvedValue(replay);
    frames.mockResolvedValue(replay);
  });

  test("a backdated position starts at end-of-day, then defaults to the last recorded frame", async () => {
    frames.mockResolvedValue({ ...replay, expiry: "2030-01-01" });
    upsertPosition({ ...position, id: 9, entryTs: "2026-11-17T09:15:00+05:30" });
    render(() => <ReplayPanel positionId={9} />);

    const input = await screen.findByTestId("replay-exit-time");
    // The pre-result superset bound (today 23:59) goes out first…
    const todayIst = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    await waitFor(() => expect(frames.mock.calls[0][2]).toBe(`${todayIst}T23:59:00+05:30`));
    // …then the display bound settles on the last recorded frame (09:49) with
    // no second load: the loaded bound re-syncs to the response-derived bound.
    await waitFor(() => expect(input).toHaveValue("09:49"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(frames.mock.calls.length).toBe(1);
    // Declutter: helper line and 24h echo are gone; the label is terse.
    expect(screen.queryByTestId("replay-exit-helper")).toBeNull();
    expect(screen.queryByTestId("replay-exit-echo")).toBeNull();
    expect(screen.getByTestId("replay-exit-label")).toHaveTextContent("Value at");
    expect(input).toHaveAttribute("lang", "en-GB");
  });

  test("a past evening booking whose fill lands next session bounds through today, not entry day", async () => {
    // Position #6 shape: bought on a past evening, leg fill bar on the next
    // session — an entry-day 23:59 bound 400s (no fill bar at/before it).
    frames.mockResolvedValue({ ...replay, positionId: 6, expiry: "2030-01-01" });
    upsertPosition({ ...position, id: 6, entryTs: "2026-11-26T22:13:00+05:30" });
    render(() => <ReplayPanel positionId={6} />);

    await screen.findByTestId("replay-total");
    const todayIst = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    expect(frames.mock.calls[0][2]).toBe(`${todayIst}T23:59:00+05:30`);
    expect(screen.queryByTestId("replay-error")).toBeNull();
  });

  // 2026-12-06 14:00 IST under the fake clock: after the 13:16 fill frame,
  // before the blind 15:00 close the backend used to reject.
  const TODAY_NOW_ISO = "2026-12-06T14:00:00+05:30";
  const todayFrames = [
    { ...replay.frames[0], t: "2026-12-06T12:15:00+05:30" },
    { ...replay.frames[1], t: "2026-12-06T13:16:00+05:30" },
    { ...replay.frames[1], t: "2026-12-06T14:00:00+05:30" },
  ];
  const todayReplay = {
    ...replay,
    positionId: 1,
    expiry: "2030-01-01",
    frames: todayFrames,
    coverage: { frames: 3, first: todayFrames[0].t, last: todayFrames[2].t, gaps: 0 },
  };

  test("a same-day deep link loads the book first and bounds by now-clock, not blind 15:00", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T08:30:00.000Z")); // 14:00 IST
    try {
      fetchPositions.mockResolvedValueOnce([
        { ...position, id: 1, entryTs: "2026-12-06T12:15:00+05:30" },
      ]);
      frames.mockResolvedValue(todayReplay);
      render(() => <ReplayPanel positionId={1} />);

      await screen.findByTestId("replay-play");
      expect(fetchPositions).toHaveBeenCalledWith("all");
      expect(frames.mock.calls[0][2]).toBe(TODAY_NOW_ISO);
      expect(frames.mock.calls[0][2]).not.toBe("2026-12-06T15:00:00+05:30");
    } finally {
      vi.useRealTimers();
    }
  });

  test("when the book loader fails the bound still falls back to now-clock", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T08:30:00.000Z")); // 14:00 IST
    try {
      fetchPositions.mockRejectedValueOnce(new Error("book down"));
      frames.mockResolvedValue(todayReplay);
      render(() => <ReplayPanel positionId={1} />);

      await screen.findByTestId("replay-play");
      expect(frames.mock.calls.at(-1)?.[2]).toBe(TODAY_NOW_ISO);
      expect(screen.queryByTestId("replay-error")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("a backdated entry arriving via the book loader settles on the last recorded frame", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T08:30:00.000Z")); // today 14:00 IST
    try {
      fetchPositions.mockResolvedValueOnce([
        { ...position, id: 1, entryTs: "2026-12-05T12:15:00+05:30" },
      ]);
      frames.mockResolvedValue({ ...replay, positionId: 1, expiry: "2030-01-01" });
      render(() => <ReplayPanel positionId={1} />);

      // Pre-result bound follows the book (backdated → through-today
      // 23:59); once frames exist the default is their last clock (09:49).
      await waitFor(() =>
        expect(frames.mock.calls.some((call) => call[2] === "2026-12-06T23:59:00+05:30")).toBe(true),
      );
      await waitFor(() => expect(screen.getByTestId("replay-exit-time")).toHaveValue("09:49"));
      // Display settles on the last frame with no second load (see above).
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(frames.mock.calls.length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a past-day sparse recording opens via the 23:59 superset bound (no post-fill rejection)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T08:30:00.000Z")); // today 14:00 IST; entry yesterday
    try {
      const sparse = {
        ...replay,
        positionId: 1,
        expiry: "2030-01-01",
        frames: [
          { ...replay.frames[0], t: "2026-12-05T12:15:00+05:30" },
          { ...replay.frames[1], t: "2026-12-05T13:16:00+05:30" },
          { ...replay.frames[1], t: "2026-12-05T17:22:00+05:30" },
        ],
        coverage: {
          frames: 3,
          first: "2026-12-05T12:15:00+05:30",
          last: "2026-12-05T17:22:00+05:30",
          gaps: 0,
        },
      };
      // Backend contract: a bound with no frame strictly after the 13:16
      // fill is rejected (the old blind 15:00 risked exactly this shape).
      frames.mockImplementation(async (_id: number, _signal: unknown, endTs?: string | null) => {
        if (!endTs || endTs <= "2026-12-05T13:16:00+05:30") {
          throw new Error("endTs: no replay mark at or before bound (no marks after entry)");
        }
        return sparse;
      });
      upsertPosition({ ...position, id: 1, entryTs: "2026-12-05T12:15:00+05:30" });
      render(() => <ReplayPanel positionId={1} />);

      await screen.findByTestId("replay-play");
      await waitFor(() => expect(screen.getByTestId("replay-exit-time")).toHaveValue("17:22"));
      expect(frames.mock.calls[0][2]).toBe("2026-12-06T23:59:00+05:30");
      expect(screen.queryByTestId("replay-error")).toBeNull();
      // Settle re-syncs the loaded bound to the response-derived bound, so the
      // display bound (last frame clock) issues no second load.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(frames.mock.calls.length).toBe(1);
      expect(screen.queryByTestId("replay-loading")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // Regression: the backend bound is half-open (frames t < endTs), so settling
  // the display bound on the last frame and reloading with it drops that frame
  // and walks backward minute by minute. The loaded bound must re-sync to the
  // response-derived bound on success. The book is upserted before mount, so
  // exactly one fetch is expected (no book-arrival reload is exercised here).
  test("a half-open backend bound does not reload backward minute by minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-08T08:30:00.000Z")); // 14:00 IST, day after entry
    try {
      const allFrames = ["09:15", "15:37", "15:38", "15:39"].map((clock, i) => ({
        ...replay.frames[1],
        t: `2026-12-07T${clock}:00+05:30`,
        spot: 83 + i,
      }));
      frames.mockImplementation(async (_id: number, _signal: unknown, endTs?: string | null) => {
        const held = allFrames.filter((frame) => !endTs || frame.t < endTs);
        const last = held.at(-1) ?? null;
        return {
          ...replay,
          positionId: 12,
          expiry: "2030-01-01",
          frames: held,
          endTs: last ? `${last.t.slice(0, 16)}:57.921107+05:30` : null,
          coverage: { frames: held.length, first: held[0]?.t ?? null, last: last?.t ?? null, gaps: 0 },
        };
      });
      upsertPosition({ ...position, id: 12, expiry: "2030-01-01", entryTs: "2026-12-07T09:15:00+05:30" });
      render(() => <ReplayPanel positionId={12} />);

      await waitFor(() => expect(screen.getByTestId("replay-exit-time")).toHaveValue("15:39"));
      expect(frames.mock.calls[0][2]).toBe("2026-12-08T23:59:00+05:30");
      expect(screen.getByTestId("replay-scrubber-readout")).toHaveTextContent("Frame 1 of 4");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(frames.mock.calls.length).toBe(1);
      expect(screen.queryByTestId("replay-loading")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("initial load shows replay-loading with a message", async () => {
    let resolveFetch: ((value: OptionReplayResult) => void) | undefined;
    frames.mockImplementation(
      () =>
        new Promise<OptionReplayResult>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    upsertPosition({ ...position, id: 9, expiry: "2030-01-01" });
    render(() => <ReplayPanel positionId={9} />);
    try {
      const loader = await screen.findByTestId("replay-loading");
      expect(loader).toHaveTextContent("Loading replay…");
    } finally {
      resolveFetch?.({ ...replay, expiry: "2030-01-01" });
    }
    await waitFor(() => expect(screen.queryByTestId("replay-loading")).toBeNull());
  });

  test("an exit bound within the loaded frames clamps locally with no refetch; beyond them it reloads without a loading void", async () => {
    let resolveReload: ((value: OptionReplayResult) => void) | undefined;
    let call = 0;
    frames.mockImplementation(() => {
      call += 1;
      if (call === 1) return Promise.resolve({ ...replay, expiry: "2030-01-01" });
      return new Promise<OptionReplayResult>((resolve) => {
        resolveReload = resolve;
      });
    });
    upsertPosition({ ...position, id: 9, expiry: "2030-01-01" });
    render(() => <ReplayPanel positionId={9} />);

    const input = await screen.findByTestId("replay-exit-time");
    await waitFor(() => expect(input).toHaveValue("09:49"));
    // 09:48 is inside the loaded frames (09:48–09:49): the local clamp alone
    // moves the display bound — no second request, no loading void.
    fireEvent.input(input, { target: { value: "09:48" } });
    await waitFor(() =>
      expect(screen.getByTestId("replay-coverage")).toHaveTextContent("09:48 IST · 1 snapshot"),
    );
    expect(frames.mock.calls.length).toBe(1);
    expect(screen.queryByTestId("replay-loading")).toBeNull();
    expect(screen.getByTestId("replay-play")).toBeInTheDocument();

    // Past the loaded horizon (last frame 09:49) the bound must reload, and
    // the result already on screen stays up instead of a loading void.
    fireEvent.input(input, { target: { value: "15:00" } });
    await waitFor(() => expect(frames.mock.calls.length).toBeGreaterThan(1));
    expect(frames.mock.calls.at(-1)?.[2]).toBe("2026-11-17T15:00:00+05:30");
    expect(screen.queryByTestId("replay-loading")).toBeNull();
    expect(screen.getByTestId("replay-play")).toBeInTheDocument();
    resolveReload?.({ ...replay, expiry: "2030-01-01" });
    await waitFor(() => expect(input).toHaveValue("15:00"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(frames.mock.calls.length).toBe(2);
  });

  test("a changed structure refetches even when the new bound is within the loaded frames", async () => {
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-total");
    const input = await screen.findByTestId("replay-exit-time");
    await waitFor(() => expect(input).toHaveValue("09:49"));
    const loadedCalls = preview.mock.calls.length;

    // Different legs, same entry day, bound still inside the loaded frames:
    // the local clamp must not serve frames priced for the old structure.
    setPendingOrder({
      ...request,
      legs: [{ action: "BUY", opt: "CE", strike: 90, lots: 1 }],
    });
    fireEvent.input(input, { target: { value: "09:48" } });
    await waitFor(() => expect(preview.mock.calls.length).toBeGreaterThan(loadedCalls));
    expect(preview.mock.calls.at(-1)?.[0]).toMatchObject({
      legs: [{ action: "BUY", opt: "CE", strike: 90, lots: 1 }],
      endTs: "2026-11-17T09:48:00+05:30",
    });

    // A different entry instant is a different structure too.
    const legCalls = preview.mock.calls.length;
    setPendingOrder({ ...request, entryTs: "2026-11-17T09:46:00+05:30" });
    fireEvent.input(input, { target: { value: "09:49" } });
    await waitFor(() => expect(preview.mock.calls.length).toBeGreaterThan(legCalls));
    expect(preview.mock.calls.at(-1)?.[0]).toMatchObject({
      entryTs: "2026-11-17T09:46:00+05:30",
    });
  });

  test("a locally clamped bound does not present the backend close summary priced at a later frame", async () => {
    frames.mockResolvedValue({
      ...replay,
      positionId: 9,
      expiry: "2030-01-01",
      summary: {
        ...replay.summary,
        netIfClosed: 812.25,
        exitCosts: 37.5,
        closedAt: "2026-11-17T09:49:00+05:30",
        markAt: "2026-11-17T09:49:00+05:30",
      },
    });
    upsertPosition({ ...position, id: 9, expiry: "2030-01-01" });
    render(() => <ReplayPanel positionId={9} />);

    const summary = await screen.findByTestId("replay-exit-summary");
    await waitFor(() => expect(summary).toHaveTextContent("net +₹812.25"));
    expect(summary).toHaveTextContent("exit costs ₹37.5");

    // 09:48 trims the 09:49 mark locally; the summary priced at 09:49 must
    // not be relabelled as the 09:48 close.
    fireEvent.input(screen.getByTestId("replay-exit-time"), { target: { value: "09:48" } });
    await waitFor(() =>
      expect(summary).toHaveTextContent(
        "premium move ₹0.00 − entry charges ₹77.50; exit charges not included",
      ),
    );
    expect(summary.textContent).not.toContain("812.25");
    expect(summary.title).not.toContain("Mark 09:49");
    expect(frames.mock.calls.length).toBe(1);
  });

  test("a deep link's endTs query fixes the close time", async () => {
    routerMocks.params = { positionId: "4" };
    routerMocks.searchParams = { endTs: "2026-12-04T15:00:00+05:30" };
    render(() => <OptionsReplayPage />);

    const input = await screen.findByTestId("replay-exit-time");
    await waitFor(() => expect(input).toHaveValue("15:00"));
    expect(frames).toHaveBeenCalledWith(4, undefined, "2026-12-04T15:00:00+05:30");
  });

  test("a 15:00 bound selected for today's position is still sent", async () => {
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
    frames.mockResolvedValue({ ...replay, expiry: "2030-01-01" });
    upsertPosition({ ...position, id: 9, entryTs: `${today}T09:15:00+05:30` });
    render(() => <ReplayPanel positionId={9} />);

    const input = await screen.findByTestId("replay-exit-time");
    fireEvent.input(input, { target: { value: "15:00" } });
    await waitFor(() =>
      expect(frames.mock.calls.at(-1)?.[2]).toBe(`${today}T15:00:00+05:30`),
    );
  });

  test("the coverage line follows the bounded frames", async () => {
    routerMocks.params = { positionId: "4" };
    routerMocks.searchParams = { endTs: "2026-11-17T09:48:30+05:30" };
    render(() => <OptionsReplayPage />);

    const coverage = await screen.findByTestId("replay-coverage");
    await waitFor(() => expect(coverage).toHaveTextContent("09:48 IST · 1 snapshot"));
  });

  test("the close-bound summary shows net if closed and exit costs", async () => {
    frames.mockResolvedValue({
      ...replay,
      positionId: 9,
      // Far future so the open-position summary, not the expired note, renders.
      expiry: "2030-01-01",
      summary: {
        ...replay.summary,
        // No aggregates: the by-leg backend fields carry the exit line
        // (500 + 312.5 = 812.5 net; 20 + 17.5 = 37.5 exit costs).
        exitCostsByLeg: { "82.5-CE": 20, "85-CE": 17.5 },
        netIfClosedByLeg: { "82.5-CE": 500, "85-CE": 312.5 },
        closedAt: "2026-11-17T15:00:00+05:30",
        markAt: "2026-11-17T14:59:00+05:30",
      },
    });
    render(() => <ReplayPanel positionId={9} />);

    const summary = await screen.findByTestId("replay-exit-summary");
    // Default bound is the last recorded frame (09:49); the backend mark
    // time (14:59) lives in the title tooltip, not the visible line.
    expect(summary).toHaveTextContent("If closed at 09:49 · net +₹812.5 · exit costs ₹37.5");
    expect(summary.textContent).not.toContain("mark 14:59");
    expect(summary).toHaveAttribute("title", expect.stringContaining("Mark 14:59"));
  });

  test("a closed position disables the exit control and keeps its realised outcome", async () => {
    upsertPosition({ ...position, id: 9, status: "closed", totalPnl: 500, realizedPnl: 500 });
    render(() => <ReplayPanel positionId={9} />);

    expect(await screen.findByTestId("replay-exit-time")).toBeDisabled();
    expect(screen.getByTestId("replay-exit-summary")).toHaveTextContent("Not applicable");
    expect(screen.getByTestId("replay-exit-summary")).toHaveTextContent("₹500");
  });

  test("the close summary reloads when the position book arrives after mount", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 2026-12-05 10:03 IST: the day after the 2026-12-04 replay session.
    vi.setSystemTime(new Date("2026-12-05T04:33:00.000Z"));
    try {
      const sessionFrames = [
        { ...replay.frames[0], t: "2026-12-04T09:15:00+05:30" },
        { ...replay.frames[1], t: "2026-12-04T15:00:00+05:30" },
      ];
      const bounded = (netIfClosed: number, exitCosts: number, markAt: string): OptionReplayResult => ({
        ...replay,
        positionId: 4,
        expiry: "2026-12-11",
        frames: sessionFrames,
        coverage: { frames: 2, first: sessionFrames[0].t, last: sessionFrames[1].t, gaps: 0 },
        summary: {
          ...replay.summary,
          netIfClosed,
          exitCosts,
          closedAt: "2026-12-04T15:00:00+05:30",
          markAt,
        },
      });
      // The first (pre-book) request stays in flight until the book arrives
      // and then resolves with no frames (nothing to settle from), so the
      // reload effect re-reads the now-known entry day and reloads exactly
      // once on the entry day's bound.
      let resolveFirst: ((value: OptionReplayResult) => void) | undefined;
      let call = 0;
      frames.mockImplementation(() => {
        call += 1;
        if (call === 1) {
          return new Promise<OptionReplayResult>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve(bounded(4907.25, 79.19, "2026-12-04T15:00:00+05:30"));
      });

      render(() => <ReplayPanel positionId={4} />);
      await waitFor(() => expect(frames).toHaveBeenCalled());
      // Mounted before the book: the first bound falls back to today's
      // now-clock (10:03 under the fake clock), never a blind 15:00.
      expect(frames.mock.calls[0][2]).toBe("2026-12-05T10:03:00+05:30");

      upsertPosition({
        ...position,
        id: 4,
        expiry: "2026-12-11",
        entryTs: "2026-12-04T09:15:00+05:30",
      });

      resolveFirst?.({
        ...bounded(5050.31, 79.13, "2026-12-05T10:03:00+05:30"),
        frames: [],
        coverage: { frames: 0, first: null, last: null, gaps: 0 },
      });
      // Entry day now known: the reload goes out on the through-today 23:59
      // superset bound, then settles on the last frame (15:00 display).
      await waitFor(() =>
        expect(frames.mock.calls.at(-1)?.[2]).toBe("2026-12-05T23:59:00+05:30"),
      );
      const summary = await screen.findByTestId("replay-exit-summary");
      await waitFor(() => expect(summary).toHaveTextContent("net +₹4,907.25"));
      expect(summary).toHaveTextContent("exit costs ₹79.19");
      expect(summary).toHaveAttribute("title", expect.stringContaining("Mark 15:00"));
      expect(screen.getByTestId("replay-exit-time")).toHaveValue("15:00");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(frames.mock.calls.length).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a bounded committed view prices an exit without claiming the position is held", async () => {
    frames.mockResolvedValue({ ...replay, expiry: "2030-01-01" });
    render(() => <ReplayPanel positionId={9} />);

    const badge = await screen.findByTestId("replay-commit-badge");
    await waitFor(() =>
      expect(badge).toHaveTextContent("Saved to paper book — viewing exit at 09:49"),
    );
    // Meta-row committed note deleted; the badge + commit-bar line remain.
    expect(screen.queryByTestId("replay-committed-note")).toBeNull();
    expect(document.body.textContent).not.toContain("stays open in the book");
    expect(badge).not.toHaveTextContent("HOLD TO EXPIRY");
    // The commit bar area closes with the completion line instead of a void;
    // the save button itself stays hidden once committed.
    expect(screen.queryByTestId("replay-commit")).toBeNull();
    const barNote = await screen.findByTestId("replay-committed-bar-note");
    expect(barNote).toHaveTextContent("Saved to paper book — this view only values an exit at 09:49.");
    expect(screen.getByTestId("replay-commit-bar").contains(barNote)).toBe(true);
  });

  test("the page has no descriptive subtitle at any width", () => {
    render(() => <OptionsReplayPage />);
    expect(screen.getByTestId("options-replay-title")).toHaveTextContent("Options replay");
    expect(screen.queryByTestId("options-replay-description")).toBeNull();
    expect(screen.queryByTestId("options-replay-subhead")).toBeNull();
    expect(document.body.textContent).not.toContain("until expiry");
  });

  test("an id-backed empty replay keeps a RETRY action beside the dock CTA", async () => {
    frames.mockResolvedValue({
      ...replay,
      positionId: 9,
      frames: [],
      coverage: { ...replay.coverage, frames: 0, first: null, last: null },
    });
    render(() => <ReplayPanel positionId={9} />);

    const retry = await screen.findByTestId("replay-empty-retry");
    expect(screen.getByTestId("replay-open-dock")).toBeInTheDocument();
    const before = frames.mock.calls.length;
    fireEvent.click(retry);
    await waitFor(() => expect(frames.mock.calls.length).toBeGreaterThan(before));
  });
});

describe("ReplayPanel data provenance", () => {
  beforeEach(() => {
    resetOptionsPaper();
    vi.clearAllMocks();
    matrixMocks.heatmapProps = {};
    workbenchMocks.props = {};
    setOptionsDockState("symbol", null);
    setOptionsDockState("chain", null);
    setOptionsDockState("expiries", []);
    preview.mockResolvedValue(replay);
    frames.mockResolvedValue(replay);
    setChartOption.mockImplementation(() => Promise.resolve(undefined));
  });

  afterEach(() => {
    setChartOption.mockImplementation(() => Promise.resolve(undefined));
  });

  const dockChain = (atmIv: number) => ({
    expiry: "2026-11-23", spot: 24000, pcr: null, atmIv, rows: [], asOf: null,
  } as never);

  test("a live dock chain for a different underlying never prices the replay", async () => {
    setOptionsDockState("symbol", "NIFTY");
    setOptionsDockState("chain", dockChain(18.4));
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    expect(await screen.findByTestId("replay-iv-readout")).toHaveTextContent(
      "No IV recorded — intrinsic value only",
    );
    expect(screen.queryByTestId("replay-iv-banner")).toBeNull();
    expect(workbenchMocks.props.ivVolPoints).toBeNull();
  });

  test("a zero ATM IV from the dock does not hide the recorded preview IV", async () => {
    setOptionsDockState("symbol", "IRFC");
    setOptionsDockState("chain", dockChain(0));
    setPendingOrder({ ...request, atmIv: 14.2 } as never);
    render(() => <ReplayPanel />);

    expect(await screen.findByTestId("replay-iv-readout")).toHaveTextContent("14.20% IV");
    expect(screen.queryByTestId("replay-iv-banner")).toBeNull();
    expect(workbenchMocks.props.ivVolPoints).toBe(14.2);
  });

  test("expiries come from the dock only when it holds the replay underlying", async () => {
    setOptionsDockState("symbol", "NIFTY");
    setOptionsDockState("expiries", [
      { date: "2026-12-10" }, { date: "2027-01-14" },
    ] as never);
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    fireEvent.click(await screen.findByTestId("replay-view-tab-matrix"));
    await screen.findByTestId("replay-matrix-kpis");
    const expiries = matrixMocks.heatmapProps.expiries as string[];
    expect(expiries).toHaveLength(3);
    expect(expiries).not.toContain("2026-12-10");
    expect(screen.getByTestId("replay-projected-note")).toBeInTheDocument();
  });

  test("a failed chart chunk load is shown instead of failing silently", async () => {
    setChartOption.mockImplementation(() => Promise.reject(new Error("echarts chunk failed")));
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    const alert = await screen.findByTestId("replay-chart-error");
    expect(alert).toHaveTextContent("The P&L chart couldn't be drawn");
    expect(alert.querySelector("details")?.textContent).toContain("echarts chunk failed");
    expect(alert.querySelector("[title]")).toHaveAttribute("title", "echarts chunk failed");
  });

  test("a cached preview is reused only for the exact structure that produced it", async () => {
    const first = {
      ...replay,
      frames: [replay.frames[0]],
      summary: { ...replay.summary, total: -125 },
    };
    preview.mockResolvedValueOnce(first);
    setPendingOrder(request);
    const firstView = render(() => <ReplayPanel />);
    expect(await screen.findByTestId("replay-total")).toHaveTextContent("-₹125");
    firstView.unmount();

    const secondRequest = { ...request, entryTs: "2026-11-18T09:47:00+05:30" };
    preview.mockResolvedValueOnce({
      ...replay,
      frames: [replay.frames[1]],
      summary: { ...replay.summary, total: -25 },
    });
    setPendingOrder(secondRequest);
    render(() => <ReplayPanel />);

    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("replay-total")).toHaveTextContent("-₹25");
  });
});

describe("ReplayPanel honesty (recorded snapshots, pre-fill gating)", () => {
  const auditMarks = { "25700-PE": 113.75, "25700-CE": 167 };
  const auditFrame = (
    t: string,
    active: Record<string, boolean>,
    netPnl: number,
  ): OptionReplayResult["frames"][number] => ({
    t,
    spot: 25744,
    marks: { ...auditMarks },
    active,
    priced: true,
    grossPnl: 0,
    netPnl,
    netDebit: 53.25,
    equity: netPnl,
    // 77.5 ≠ gross−net (90) once filled; per-leg nets below are likewise
    // not gross−charges for their own leg.
    chargesBooked: netPnl === 0 ? 0 : 77.5,
    maxDrawdown: netPnl === 0 ? 0 : 90,
    legs: {
      "25700-PE": { grossPnl: 25, entryCostsBooked: 61.5, netPnl: -99.25 },
      "25700-CE": { grossPnl: -10, entryCostsBooked: 16, netPnl: 12.75 },
    },
  });
  const auditReplay: OptionReplayResult = {
    ...replay,
    underlying: "NIFTY",
    expiry: "2026-12-08",
    rawSource: "snapshot",
    entryTime: "2026-12-08T09:15:00+05:30",
    fillTime: "2026-12-08T13:16:00+05:30",
    legs: [
      {
        key: "25700-PE",
        action: "SELL",
        opt: "PE",
        strike: 25700,
        lots: 1,
        qty: 50,
        entryPremium: 113.75,
        entryCosts: 61.5,
        costsVersion: "2026-09",
      },
      {
        key: "25700-CE",
        action: "SELL",
        opt: "CE",
        strike: 25700,
        lots: 1,
        qty: 50,
        entryPremium: 167,
        entryCosts: 16,
        costsVersion: "2026-09",
      },
    ],
    frames: [
      auditFrame("2026-12-08T12:15:00+05:30", { "25700-PE": false, "25700-CE": false }, 0),
      auditFrame("2026-12-08T13:16:00+05:30", { "25700-PE": true, "25700-CE": true }, -90),
      auditFrame("2026-12-08T17:22:00+05:30", { "25700-PE": true, "25700-CE": true }, -90),
    ],
    summary: {
      realized: 0,
      unrealized: -90,
      total: -90,
      maxDrawdown: 90,
      costs: 90,
      entryCosts: 88.25,
      costsVersion: "2026-09",
    },
    coverage: {
      frames: 3,
      first: "2026-12-08T12:15:00+05:30",
      last: "2026-12-08T17:22:00+05:30",
      gaps: 0,
      gapList: [],
    },
    legCandles: {
      "25700-PE": [
        { t: "2026-12-08T13:15:00+05:30", o: 113.75, h: 113.75, l: 113.75, c: 113.75 },
        { t: "2026-12-08T17:20:00+05:30", o: 113.75, h: 113.75, l: 113.75, c: 113.75 },
      ],
      "25700-CE": [
        { t: "2026-12-08T13:15:00+05:30", o: 167, h: 167, l: 167, c: 167 },
        { t: "2026-12-08T17:20:00+05:30", o: 167, h: 167, l: 167, c: 167 },
      ],
    },
  };
  const auditRequest: OptionPaperOrderRequest = {
    underlying: "NIFTY",
    expiry: "2026-12-08",
    source: "replay",
    entryTs: "2026-12-08T09:15:00+05:30",
    legs: [
      { action: "SELL", opt: "PE", strike: 25700, lots: 1 },
      { action: "SELL", opt: "CE", strike: 25700, lots: 1 },
    ],
  };

  beforeEach(() => {
    resetOptionsPaper();
    vi.clearAllMocks();
    setOptionsDockState("symbol", null);
    setOptionsDockState("chain", null);
    setOptionsDockState("expiries", []);
    preview.mockResolvedValue(auditReplay);
    frames.mockResolvedValue(auditReplay);
    place.mockResolvedValue({ dryRun: false, position, replay: null });
  });

  test("at the last frame: snapshot coverage, reconcile, exit copy and flat disclosures are honest", async () => {
    setPendingOrder(auditRequest);
    render(() => <ReplayPanel />);
    expect(await screen.findByTestId("replay-coverage")).toBeInTheDocument();
    expect(screen.queryByTestId("replay-timeline")).toBeNull();

    // Frame-1 load is the signal frame; scrub to the last recorded frame.
    moveSlider("replay-scrubber", "End");

    expect(screen.getByTestId("replay-coverage")).toHaveTextContent("12:15–17:22 IST · 3 snapshots");
    expect(screen.getByTestId("replay-snapshot-note")).toHaveTextContent(
      "Recorded prices unchanged across all 3 snapshots.",
    );
    expect(screen.getByTestId("replay-source-badge")).toHaveTextContent("Recorded prices");
    expect(screen.getByTestId("replay-pnl-reconcile")).toHaveTextContent(
      "Gross ₹0.00 · entry charges booked ₹77.50 · net -₹90.00",
    );
    expect(screen.getByTestId("replay-pnl-reconcile")).toHaveAttribute(
      "title",
      "Entry charges booked at the 13:16 fill",
    );
    expect(screen.getByTestId("replay-total")).toHaveTextContent("-₹90");
    expect(screen.getByTestId("replay-total")).toHaveTextContent("Total profit/loss");
    expect(screen.getByTestId("replay-realized")).toHaveTextContent("Realised (still open)");
    expect(screen.getByTestId("replay-exit-summary")).toHaveTextContent(
      "If closed at 17:22 · premium move ₹0.00 − entry charges ₹77.50; exit charges not included · after session",
    );
    // Snapshot recordings warn on the coverage line, and the 17:22 bound is
    // outside the session so the summary warns too. Coverage truncates with
    // its full text in the title; the summary wraps so its disclaimer shows.
    expect(screen.getByTestId("replay-exit-summary").className).toContain("text-fin-warning");
    expect(screen.getByTestId("replay-coverage").className).toContain("text-fin-warning");
    expect(screen.getByTestId("replay-coverage").className).toContain("truncate");
    expect(screen.getByTestId("replay-exit-label")).toHaveTextContent("Value at");
    expect(screen.queryByTestId("replay-exit-echo")).toBeNull();
    expect(screen.queryByTestId("replay-exit-helper")).toBeNull();
    expect(screen.getByTestId("replay-exit-row").textContent).not.toContain("IST");
    // The full summary (incl. the charges disclaimer) wraps, never truncates.
    expect(screen.getByTestId("replay-exit-summary").className).toContain("whitespace-normal");
    expect(screen.getByTestId("replay-exit-summary").className.split(/\s+/)).not.toContain("truncate");
    // The time pill is wide enough for the full PM glyph (112px field).
    expect((screen.getByTestId("replay-exit-time-field") as HTMLElement).style.width).toBe("112px");
    // Footnote sits in the one-row chart footer strip, truncate-safe with
    // the full sentence kept in its title and in the DOM text.
    const footnote = screen.getByTestId("replay-footnote");
    expect(footnote).toHaveTextContent(
      "Expiry payoff is intrinsic. Intraday P&L uses recorded premiums minus entry charges booked (₹77.50 of ₹88.25).",
    );
    expect(footnote.className).toContain("truncate");
    expect(footnote).toHaveAttribute(
      "title",
      "Expiry payoff is intrinsic. Intraday P&L uses recorded premiums minus entry charges booked (₹77.50 of ₹88.25).",
    );
    // All-flat leg candles: the card shrink-wraps instead of stretching a
    // void below the collapsed rows.
    const candlesCard = screen.getByTestId("replay-leg-candles");
    expect(candlesCard.className).toContain("shrink-0");
    expect(candlesCard.className).not.toContain("flex-1");
    // The old legs-panel flat note is gone: the commit caption carries it.
    expect(screen.queryByTestId("replay-flat-commit-note")).toBeNull();
    expect(screen.getByTestId("replay-commit-caption")).toHaveTextContent(
      "Prices never changed in these snapshots — books recorded 13:16 prices.",
    );
    expect(screen.getByTestId("replay-commit-caption")).toHaveAttribute(
      "title",
      expect.stringContaining("not a live fill"),
    );
    await waitFor(() => expect(screen.queryByTestId("replay-loading")).toBeNull());
    expect(screen.getByTestId("replay-commit")).not.toBeDisabled();
    // Saving stays the filled primary even for flat recordings now.
    expect(screen.getByTestId("replay-commit").className).toContain(
      "bg-[var(--ui-button-primary-bg)]",
    );
    expect(screen.getByTestId("replay-commit").className).not.toContain("bg-transparent");
    const pePanel = screen.getByTestId("replay-leg-candle-25700-PE");
    expect(pePanel).toHaveTextContent("Entry fill 13:16 · ₹113.75");
    expect(pePanel).toHaveTextContent("At 17:20: ₹113.75");
    // At the last frame both candles are clipped in, including the
    // after-hours 17:20 print, and the flat copy says so.
    expect(within(pePanel).getByTestId("replay-leg-flat-25700-PE")).toHaveTextContent(
      "Flat at ₹113.75 · 2 candles 13:15–17:20",
    );
    // No chart leg anywhere in this replay: flat blocks keep the min-h-11
    // collapse (and the card shrink-wraps, asserted in the earlier lane).
    expect(within(pePanel).getByTestId("replay-leg-flat-25700-PE").className).toContain("min-h-11");
    expect(within(pePanel).getByTestId("replay-leg-flat-25700-PE").className).not.toContain("min-h-44");
    expect(within(pePanel).queryByTestId("replay-leg-flat")).toBeNull();
    const legs = screen.getByTestId("replay-legs");
    expect(legs.textContent).not.toContain("(before charges)");
    // Backend per-leg strings: PE net −99.25 / charges ₹61.50 are not
    // derivable from its gross (25) or the flat marks.
    expect(legs.textContent).toContain("net -₹99.25");
    expect(legs.textContent).toContain("entry charges ₹61.50");
    expect(legs.textContent).toContain("net +₹12.75");
  });

  test("legacy payload without backend per-leg fields shows gross-only rows, no derived charges", async () => {
    const legacyFrame = (
      t: string,
      spot: number,
      marks: Record<string, number>,
      grossPnl: number,
      netPnl: number,
    ): OptionReplayResult["frames"][number] => ({
      t,
      spot,
      marks,
      priced: true,
      grossPnl,
      netPnl,
      netDebit: 2400,
      equity: netPnl,
    });
    preview.mockResolvedValueOnce({
      ...replay,
      legs: replay.legs.map((leg) => ({
        action: leg.action,
        opt: leg.opt,
        strike: leg.strike,
        lots: leg.lots,
        qty: leg.qty,
        entryPremium: leg.entryPremium,
      })),
      frames: [
        legacyFrame("2026-11-17T09:48:00+05:30", 82.5, { "82.5-CE": 4.8, "85-CE": 0 }, 0, -125),
        legacyFrame("2026-11-17T09:49:00+05:30", 83, { "82.5-CE": 5.1, "85-CE": 0.1 }, 100, -25),
      ],
      summary: { realized: 0, unrealized: -25, total: -25, maxDrawdown: 125, costs: 125 },
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-legs");
    moveSlider("replay-scrubber", "End");

    const legs = screen.getByTestId("replay-legs");
    expect(legs.textContent).not.toContain("(before charges)");
    expect(legs.textContent).toMatch(/₹4\.80 → ₹5\.10 premium/);
    expect(legs.textContent).not.toContain("entry charges");
    expect(legs.textContent).not.toContain("net +₹");
    // Reconcile is gross-only and the footnote claims no booked charges.
    expect(screen.getByTestId("replay-pnl-reconcile")).toHaveTextContent("Gross ₹100.00");
    expect(screen.getByTestId("replay-pnl-reconcile").textContent).not.toContain("charges");
    expect(screen.getByTestId("replay-footnote")).toHaveTextContent(
      "Expiry payoff is intrinsic. Intraday P&L uses recorded premiums.",
    );
    expect(screen.getByTestId("replay-exit-summary")).toHaveTextContent(
      "If closed at 09:49 · premium move ₹100.00; exit charges not included",
    );
    // Regression: the clipped-at-the-right-edge hint must wrap, not truncate.
    expect(screen.getByTestId("replay-exit-summary")).toHaveTextContent("exit charges not included");
    expect(screen.getByTestId("replay-exit-summary").className).toContain("whitespace-normal");
    expect(screen.getByTestId("replay-exit-summary").className.split(/\s+/)).not.toContain("truncate");
    expect(screen.getByTestId("replay-meta").className).toContain("flex-wrap");
  });

  test("the commit caption books the recorded per-leg fills and entry charges", async () => {
    preview.mockResolvedValue({
      ...replay,
      fillTime: "2026-11-17T09:48:00+05:30",
      legs: [
        { action: "BUY", opt: "CE", strike: 82.5, lots: 1, qty: 5425, entryPremium: 4.8, fillTime: "2026-11-17T09:48:00+05:30" },
        { action: "SELL", opt: "CE", strike: 85, lots: 1, qty: 5425, entryPremium: 0.5, fillTime: "2026-11-17T09:49:00+05:30" },
      ],
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);

    expect(await screen.findByTestId("replay-commit-caption")).toHaveTextContent(
      "Books recorded fills at 09:48 — not live prices.",
    );
    expect(screen.getByTestId("replay-commit-caption")).toHaveAttribute(
      "title",
      expect.stringContaining("82.5 CE ₹4.80 at 09:48"),
    );
    expect(screen.getByTestId("replay-commit")).toHaveTextContent("Save to paper book");
    expect(screen.getByTestId("replay-commit-badge")).toHaveTextContent("Preview — not saved");
    expect(screen.getByTestId("replay-payoff-at-spot")).toHaveTextContent(
      "Expiry payoff at current underlying price",
    );
    expect(screen.getByTestId("replay-total").querySelector("[title]")).toHaveAttribute(
      "title",
      "Unrealised plus any realised profit/loss",
    );
  });

  test("at the signal frame legs are not filled yet and totals are gated", async () => {
    setPendingOrder(auditRequest);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-legs");

    // Frame-1 load is the signal frame itself.
    const legs = screen.getByTestId("replay-legs");
    expect(legs.textContent).toContain("Not filled yet — fills at 13:16");
    const total = screen.getByTestId("replay-total");
    expect(total).toHaveTextContent("—");
    expect(total.querySelector("[title]")).toHaveAttribute("title", "No leg has filled at this replay time.");
    expect(screen.getByTestId("replay-unrealized")).toHaveTextContent("—");
    expect(screen.getByTestId("replay-clock")).toHaveTextContent("not yet entered — entry at 13:16");
    expect(screen.getByTestId("replay-pnl-reconcile")).toHaveTextContent("Charges book at fill 13:16");
    expect(screen.getByTestId("replay-state-badge")).toHaveTextContent("READY");
    // Pre-entry tiles still flex-fill with distributed content (header top,
    // not-filled message below), but carry no fill/playhead detail rows —
    // nothing has filled to enrich yet.
    const preTile = screen.getByTestId("replay-leg-25700-PE");
    expect(preTile.className).toContain("flex-1");
    expect(preTile.style.justifyContent).toBe("space-between");
    expect(screen.getByTestId("replay-leg-mtm-25700-PE")).toHaveTextContent(
      "Not filled yet — fills at 13:16",
    );
    expect(screen.queryByTestId("replay-leg-now-25700-PE")).toBeNull();
    expect(screen.queryByTestId("replay-leg-fill-25700-PE")).toBeNull();
  });

  test("a bound before the fill warns, suppresses the range and disables commit", async () => {
    preview.mockResolvedValue(auditReplay);
    setPendingOrder(auditRequest);
    render(() => <ReplayPanel endTs="2026-12-08T12:30:00+05:30" />);
    expect(await screen.findByTestId("replay-bound-before-fill")).toHaveTextContent(
      "Exit time is before the fill (13:16) — no P&L yet.",
    );
    expect(screen.getByTestId("replay-commit")).toBeDisabled();
    expect(screen.getByTestId("replay-commit-caption")).toHaveTextContent(
      "Exit time is before the fill (13:16) — move it later to save.",
    );
    expect(screen.getByTestId("replay-coverage")).toHaveTextContent("12:15 IST · 1 snapshot");
    // No candle sits at or before the 12:30 exit bound: the header must not
    // relabel the 13:15 candle as the exit print.
    const pePanel = screen.getByTestId("replay-leg-candle-25700-PE");
    expect(pePanel).toHaveTextContent("No candle recorded at or before 12:30");
    expect(pePanel.textContent).not.toContain("At 13:15:");
  });

  test("a skipped replay renders the human copy with the raw reason kept in the title", async () => {
    preview.mockResolvedValueOnce({
      ...auditReplay,
      frames: [],
      coverage: { ...auditReplay.coverage, frames: 0, first: null, last: null },
      skipped: "no marks after entry",
    });
    setPendingOrder(auditRequest);
    render(() => <ReplayPanel />);
    const alert = await screen.findByTestId("replay-skipped");
    expect(alert).toHaveTextContent(
      "No usable post-fill mark was recorded for these legs, so nothing is priced and no P&L is shown.",
    );
    expect(alert.textContent).not.toContain("(no marks after entry)");
    expect(alert.querySelector('[title="no marks after entry"]')).not.toBeNull();
  });

  test("each skipped code maps to its own explanation", async () => {
    const cases: Array<[string, string]> = [
      ["no_fill_bar", "No recorded price after the entry signal, so this trade could never fill. Try a later entry time or another day."],
      ["leg_unpriced_at_entry", "A leg had no recorded price at its fill, so nothing is priced. Try another day or expiry."],
      ["no_marks_after_entry", "No prices were recorded after entry, so profit/loss can't be shown."],
      ["provider_unavailable", "Recorded prices aren't available right now — press Retry, or pick another day in the Options Dock."],
      ["no_chain_snapshot", "Recorded prices aren't available right now — press Retry, or pick another day in the Options Dock."],
    ];
    for (const [code, copy] of cases) {
      resetOptionsPaper();
      preview.mockResolvedValueOnce({
        ...auditReplay,
        frames: [],
        coverage: { ...auditReplay.coverage, frames: 0, first: null, last: null },
        skipped: code,
        skippedCode: code,
      });
      setPendingOrder(auditRequest);
      const view = render(() => <ReplayPanel />);
      expect(await screen.findByTestId("replay-skipped")).toHaveTextContent(copy);
      view.unmount();
    }
  });

  test("a skipped preview keeps Save to paper book filled even when prices moved", async () => {
    preview.mockResolvedValueOnce({ ...replay, skipped: "no marks after entry" });
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    const commit = await screen.findByTestId("replay-commit");
    expect(commit).toHaveTextContent("Save to paper book");
    expect(commit.className).toContain("bg-[var(--ui-button-primary-bg)]");
    expect(commit.className).not.toContain("bg-transparent");
  });

  test("commit without a pending entryTs reuses the preview entryTs, not the playhead", async () => {
    preview.mockResolvedValue(replay);
    setPendingOrder({ ...request, entryTs: undefined });
    render(() => <ReplayPanel />);
    const commit = await screen.findByTestId("replay-commit");
    await waitFor(() => expect(screen.queryByTestId("replay-loading")).toBeNull());
    fireEvent.click(commit);
    await waitFor(() => expect(place).toHaveBeenCalledTimes(1));
    const previewEntryTs = preview.mock.calls[0][0].entryTs;
    expect(place.mock.calls[0][0].entryTs).toBe(previewEntryTs);
    expect(place.mock.calls[0][0].entryTs).not.toBe(ASOF_LAST_FRAME);
  });

  test("closed without a priced outcome says so; a priced close derives from the last displayed frame", async () => {
    upsertPosition({
      ...position,
      id: 9,
      status: "closed",
      entryTs: "2026-12-08T09:15:00+05:30",
      totalPnl: Number.NaN,
      realizedPnl: Number.NaN,
    });
    frames.mockResolvedValueOnce({
      ...auditReplay,
      positionId: 9,
      summary: { ...auditReplay.summary, realized: 0, total: 999 },
    });
    render(() => <ReplayPanel positionId={9} />);
    expect(screen.queryByTestId("replay-committed-note")).toBeNull();
    const summary = await screen.findByTestId("replay-exit-summary");
    await waitFor(() => expect(summary).toHaveTextContent("closed · total -₹90"));
    expect(summary.textContent).not.toContain("₹999");
  });

  test("closed with only pre-fill frames has no priced close", async () => {
    upsertPosition({
      ...position,
      id: 9,
      status: "closed",
      entryTs: "2026-12-08T09:15:00+05:30",
      totalPnl: Number.NaN,
      realizedPnl: Number.NaN,
    });
    // Persistent (not once): the last-frame default bound reloads once.
    frames.mockResolvedValue({
      ...auditReplay,
      positionId: 9,
      frames: [auditReplay.frames[0]],
      coverage: { ...auditReplay.coverage, frames: 1, last: "2026-12-08T12:15:00+05:30" },
      summary: { ...auditReplay.summary, realized: 0, total: 999 },
    });
    render(() => <ReplayPanel positionId={9} />);
    expect(screen.queryByTestId("replay-committed-note")).toBeNull();
    const summary = await screen.findByTestId("replay-exit-summary");
    await waitFor(() => expect(summary).toHaveTextContent("Closed without a priced close"));
    expect(summary.textContent).not.toContain("₹999");
  });
});

describe("ReplayPanel transport and playhead clipping", () => {
  const frameAt = (minuteOffset: number): OptionReplayResult["frames"][number] => {
    const total = 9 * 60 + 48 + minuteOffset;
    const hh = String(Math.floor(total / 60)).padStart(2, "0");
    const mm = String(total % 60).padStart(2, "0");
    return {
      ...replay.frames[0],
      t: `2026-11-17T${hh}:${mm}:00+05:30`,
      spot: 82.5 + minuteOffset,
      marks: { "82.5-CE": 4.8 + minuteOffset * 0.1, "85-CE": minuteOffset * 0.1 },
      grossPnl: minuteOffset * 100,
      netPnl: minuteOffset * 100 - 125,
      equity: minuteOffset * 100 - 125,
    };
  };
  const replayWithFrames = (count: number, overrides: Partial<OptionReplayResult> = {}): OptionReplayResult => {
    const list = Array.from({ length: count }, (_row, index) => frameAt(index));
    return {
      ...replay,
      frames: list,
      coverage: {
        frames: count,
        first: list[0]?.t ?? null,
        last: list[list.length - 1]?.t ?? null,
        gaps: 0,
      },
      ...overrides,
    };
  };
  const clockText = () => screen.getByTestId("replay-clock").textContent ?? "";

  const speedCombobox = () => screen.getByRole("combobox", { name: "Replay speed" }) as HTMLSelectElement;

  async function chooseSpeed(label: string) {
    // The DS native select commits on `input`, not `change`.
    fireEvent.input(speedCombobox(), { target: { value: label.replace("×", "") } });
  }

  beforeEach(() => {
    resetOptionsPaper();
    vi.clearAllMocks();
    setOptionsDockState("symbol", null);
    setOptionsDockState("chain", null);
    setOptionsDockState("expiries", []);
    place.mockResolvedValue({ dryRun: false, position, replay: null });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("frame 1 of a 3-frame replay clips future candles, suppresses the exit print, and shows a replay-time dot", async () => {
    preview.mockResolvedValue({
      ...replayWithFrames(3),
      legCandles: {
        "82.5-CE": [
          { t: "2026-11-17T09:48:00+05:30", o: 4.8, h: 5, l: 4.6, c: 4.9 },
          { t: "2026-11-17T09:49:00+05:30", o: 4.9, h: 5.2, l: 4.8, c: 5.1 },
          { t: "2026-11-17T15:00:00+05:30", o: 5.1, h: 5.3, l: 5, c: 5.2 },
        ],
      },
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    const panel = await screen.findByTestId("replay-leg-candle-82.5-CE");

    // Loaded at frame 1 (09:48): only the first candle is clipped in and
    // the exit print (09:49 candle) is still future — a textless dot rides
    // the last clipped close instead.
    let chart = within(panel).getByTestId("mock-leg-chart");
    expect(chart).toHaveAttribute("data-candles", "1");
    let markers = JSON.parse(chart.getAttribute("data-touch-markers") ?? "[]") as Array<Record<string, unknown>>;
    expect(markers.some((marker) => String(marker.text).startsWith("₹"))).toBe(false);
    expect(markers[markers.length - 1]).toMatchObject({
      time: "2026-11-17T09:48:00+05:30",
      value: 4.9,
      shape: "circle",
      text: "",
    });

    // The last frame (09:50) clips in the 09:49 candle but not the 15:00 one.
    moveSlider("replay-scrubber", "End");
    expect(clockText()).toContain("09:50");
    chart = within(panel).getByTestId("mock-leg-chart");
    expect(chart).toHaveAttribute("data-candles", "2");
    markers = JSON.parse(chart.getAttribute("data-touch-markers") ?? "[]") as Array<Record<string, unknown>>;
    // The replay time has reached the exit candle (09:49 ≤ 09:50), so its
    // priced marker shows; the text carries the bound clock label (09:50).
    expect(markers[markers.length - 1]).toMatchObject({
      time: "2026-11-17T09:49:00+05:30",
      value: 5.1,
      text: "₹5.10 at 09:50",
    });

    // Back at the first frame only one candle shows.
    moveSlider("replay-scrubber", "Home");
    chart = within(panel).getByTestId("mock-leg-chart");
    expect(chart).toHaveAttribute("data-candles", "1");
  });

  test("the exit print appears once the replay time reaches the exit candle, and coalesces when entry equals exit", async () => {
    preview.mockResolvedValue({
      ...replayWithFrames(3, {
        frames: [
          { ...frameAt(0), t: "2026-11-17T09:48:00+05:30" },
          { ...frameAt(1), t: "2026-11-17T15:00:00+05:30" },
          { ...frameAt(2), t: "2026-11-17T15:05:00+05:30" },
        ],
      }),
      legCandles: {
        // Entry premium is 4.8; the exit candle closes at 5.0, so markers stay apart…
        "82.5-CE": [
          { t: "2026-11-17T09:48:00+05:30", o: 4.8, h: 5, l: 4.6, c: 4.9 },
          { t: "2026-11-17T15:00:00+05:30", o: 4.9, h: 5.1, l: 4.8, c: 5 },
        ],
        // …while this leg's exit close equals its entry premium and coalesces.
        "85-CE": [
          { t: "2026-11-17T09:48:00+05:30", o: 0.5, h: 0.6, l: 0.4, c: 0.55 },
          { t: "2026-11-17T15:00:00+05:30", o: 0.55, h: 0.6, l: 0.45, c: 0.5 },
        ],
      },
    });
    setPendingOrder(request);
    render(() => <ReplayPanel endTs="2026-11-17T15:05:00+05:30" />);
    const buyPanel = await screen.findByTestId("replay-leg-candle-82.5-CE");
    const sellPanel = screen.getByTestId("replay-leg-candle-85-CE");

    // Frame-1 load (09:48): the exit prints are suppressed behind a dot.
    let buyMarkers = JSON.parse(
      within(buyPanel).getByTestId("mock-leg-chart").getAttribute("data-touch-markers") ?? "[]",
    ) as Array<Record<string, unknown>>;
    expect(buyMarkers.some((marker) => String(marker.text).startsWith("₹"))).toBe(false);
    // The playhead dot is shrunk to the engine's 8px floor size; the entry
    // arrow keeps the full marker size.
    const playheadDot = buyMarkers.find((marker) => marker.shape === "circle");
    expect(playheadDot).toMatchObject({ text: "", size: PLAYHEAD_DOT_MARKER_SIZE });
    expect(buyMarkers[0]).toMatchObject({ text: "BUY", size: 1 });

    // At the last frame (15:05) both exit prints are visible now.
    moveSlider("replay-scrubber", "End");
    buyMarkers = JSON.parse(
      within(buyPanel).getByTestId("mock-leg-chart").getAttribute("data-touch-markers") ?? "[]",
    ) as Array<Record<string, unknown>>;
    expect(buyMarkers).toHaveLength(2);
    expect(buyMarkers[1]).toMatchObject({ text: "₹5.00 at 15:05", time: "2026-11-17T15:00:00+05:30", value: 5 });
    const sellMarkers = JSON.parse(
      within(sellPanel).getByTestId("mock-leg-chart").getAttribute("data-touch-markers") ?? "[]",
    ) as Array<Record<string, unknown>>;
    expect(sellMarkers).toHaveLength(1);
    expect(sellMarkers[0]).toMatchObject({ text: "SELL → close ₹0.50 (no change)" });
  });

  test("ten or more clipped bars use the larger chart offsets", async () => {
    const candles = Array.from({ length: 12 }, (_row, index) => ({
      t: `2026-11-17T09:${String(15 + index).padStart(2, "0")}:00+05:30`,
      o: 4.8 + index * 0.1,
      h: 5 + index * 0.1,
      l: 4.6 + index * 0.1,
      c: 4.9 + index * 0.1,
    }));
    preview.mockResolvedValue({
      ...replayWithFrames(2),
      legCandles: { "82.5-CE": candles },
    });
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    const panel = await screen.findByTestId("replay-leg-candle-82.5-CE");
    // The 09:49 playhead clips to the candles through 09:49 — well over ten.
    const chart = within(panel).getByTestId("mock-leg-chart");
    expect(Number(chart.getAttribute("data-candles"))).toBeGreaterThanOrEqual(10);
    expect(chart).toHaveAttribute("data-left-offset-bars", "6");
    expect(chart).toHaveAttribute("data-right-offset-bars", "6");
  });

  test("speed options are 1×, 5× and 15× with a frame-count default", async () => {
    preview.mockResolvedValue(replayWithFrames(3));
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-total");

    // ≤12 frames defaults to 1×, beside its visible Speed label.
    expect(screen.getByText("Speed")).toBeInTheDocument();
    expect(speedCombobox().value).toBe("1");
    const labels = Array.from(speedCombobox().querySelectorAll("option")).map((option) =>
      option.textContent?.trim(),
    );
    expect(labels).toEqual(["1× slow", "5×", "15× fast"]);
    // 1× default: no auto-speed note (only shown when auto-applied ≠ 1×).
    expect(screen.queryByTestId("replay-speed-auto-note")).toBeNull();
  });

  test("13–60 frames default to 5× and more than 60 to 15×", async () => {
    preview.mockResolvedValueOnce(replayWithFrames(20));
    setPendingOrder(request);
    const twenty = render(() => <ReplayPanel />);
    await screen.findByTestId("replay-total");
    expect(speedCombobox().value).toBe("5");
    expect(screen.getByTestId("replay-speed-auto-note")).toHaveTextContent(
      "Set to 5× automatically for this long recording — change anytime.",
    );
    await chooseSpeed("15×");
    expect(speedCombobox().value).toBe("15");
    expect(screen.queryByTestId("replay-speed-auto-note")).toBeNull();
    twenty.unmount();

    // A cached preview for the same structure would be reused without a
    // second request, so reset the store before the 80-frame mount.
    resetOptionsPaper();
    setPendingOrder(request);
    preview.mockResolvedValueOnce(replayWithFrames(80));
    render(() => <ReplayPanel />);
    await waitFor(() => expect(speedCombobox().value).toBe("15"));
    // At the top speed the parity shimmer classes are dropped.
    expect(screen.getByTestId("replay-clock").className).not.toContain("duration-150");
    expect(screen.getByTestId("replay-clock").className).not.toContain("-translate-y-px");
  });

  test("auto-speed note wraps inside a capped speed box instead of stretching the transport row", async () => {
    preview.mockResolvedValueOnce(replayWithFrames(20));
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-total");
    const note = screen.getByTestId("replay-speed-auto-note");
    expect(note.className).toContain("min-w-0");
    expect(note.className).toContain("break-words");
    expect(note.className).not.toContain("shrink-0");
    const box = screen.getByTestId("replay-speed-control");
    expect(box.className).toContain("max-w-[180px]");
    expect(box.className).toContain("min-w-0");
    // The AUTO badge hugs its text instead of stretching the column width.
    const badge = screen.getByTestId("replay-speed-auto-badge");
    expect(badge.className).toContain("w-fit");
    expect(badge.className).toContain("shrink-0");
  });

  test("range controls sit centred in the chart header row beside the IV readout", async () => {
    preview.mockResolvedValue(replayWithFrames(3));
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-range-controls");
    const range = screen.getByTestId("replay-range-controls");
    expect(range.className).toContain("items-center");
    expect(screen.getByTestId("replay-chart-header").contains(range)).toBe(true);
    expect(screen.getByTestId("replay-iv-readout")).toBeInTheDocument();
  });

  test("P&L stat cells can shrink: min-w-0 cells and truncated values with full-text titles", async () => {
    preview.mockResolvedValue(replayWithFrames(3));
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    const total = await screen.findByTestId("replay-total");
    expect(total.className).toContain("min-w-0");
    const value = total.querySelector("[title]") as HTMLElement;
    expect(value.className).toContain("truncate");
    expect(value.className).toContain("min-w-0");
  });

  test("a manual speed survives a bound-change reload", async () => {
    preview.mockResolvedValue(replayWithFrames(3));
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-total");
    await chooseSpeed("5×");
    expect(speedCombobox().value).toBe("5");

    preview.mockResolvedValueOnce(replayWithFrames(80));
    fireEvent.input(screen.getByTestId("replay-exit-time"), { target: { value: "14:00" } });
    await waitFor(() => expect(preview.mock.calls.length).toBeGreaterThan(1));
    await waitFor(() => expect(screen.getByTestId("replay-scrubber-readout")).toHaveTextContent(/of \d+/));
    expect(speedCombobox().value).toBe("5");
  });

  test("scrubber ticks label first, middle and last frames at twelve frames or fewer", async () => {
    preview.mockResolvedValue(replayWithFrames(3));
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-total");
    const ticks = screen.getByTestId("replay-scrubber-ticks");
    expect(ticks.textContent).toContain("09:48");
    expect(ticks.textContent).toContain("09:49");
    expect(ticks.textContent).toContain("09:50");
    const wrapper = screen.getByTestId("replay-scrubber").closest("[title]") as HTMLElement;
    expect(wrapper).toHaveAttribute("title", "Drag or use ←/→ — scrubbing pauses playback");
  });

  test("fake-timer playback at the default 1× lands on the last frame and stops in the same tick", async () => {
    preview.mockResolvedValue(replayWithFrames(3));
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-total");
    expect(speedCombobox().value).toBe("1");

    vi.useFakeTimers();
    try {
      const play = screen.getByTestId("replay-play");
      // Loaded at frame 1: Play starts from the first snapshot.
      expect(play).toHaveTextContent("Play");
      expect(screen.getByTestId("replay-state-badge")).toHaveTextContent("READY");
      const neutralBorder = (screen.getByTestId("replay-state-badge") as HTMLElement).style.borderColor;
      fireEvent.click(play);
      await Promise.resolve();
      await Promise.resolve();
      expect(screen.getByTestId("replay-clock")).toHaveTextContent("09:48");
      expect(play).toHaveTextContent("Pause");
      expect(screen.getByTestId("replay-state-badge")).toHaveTextContent("PLAYING 1×");
      // PLAYING keeps the positive tone; READY/ENDED stay neutral.
      expect((screen.getByTestId("replay-state-badge") as HTMLElement).style.borderColor).not.toBe(
        neutralBorder,
      );
      expect(screen.getByTestId("replay-play-status")).toHaveTextContent("Playing");

      vi.advanceTimersByTime(600);
      expect(screen.getByTestId("replay-clock")).toHaveTextContent("09:49");
      expect(screen.getByTestId("replay-play-status")).toHaveTextContent("Playing");

      vi.advanceTimersByTime(600);
      // Same tick: the replay time landed on the last frame and playback stopped.
      expect(screen.getByTestId("replay-clock")).toHaveTextContent("09:50");
      expect(play).toHaveTextContent("Replay from start");
      expect(play).toHaveAttribute("aria-label", "Replay from start");
      expect(screen.getByTestId("replay-state-badge")).toHaveTextContent("ENDED");
      expect((screen.getByTestId("replay-state-badge") as HTMLElement).style.borderColor).toBe(
        neutralBorder,
      );
      expect(screen.getByTestId("replay-play-status")).toHaveTextContent("Ended · Frame 3 of 3");
      expect(screen.getByTestId("replay-transport-status")).toHaveTextContent(
        "Ended — press Replay to watch again",
      );

      // No further ticks move the replay time.
      vi.advanceTimersByTime(1800);
      expect(screen.getByTestId("replay-clock")).toHaveTextContent("09:50");

      // Restart, then scrub mid-play: the visible status narrates the pause.
      fireEvent.click(play);
      fireEvent.keyDown(screen.getByTestId("replay-scrubber"), { key: "ArrowRight" });
      expect(screen.getByTestId("replay-transport-status")).toHaveTextContent(
        "Paused at 09:49 — press Play or Space to continue",
      );
      expect(screen.getByTestId("replay-state-badge")).toHaveTextContent("PAUSED");
    } finally {
      vi.useRealTimers();
    }
  });

  test("paused mid-replay reads Resume / Resume replay and the PAUSED badge follows the replay time", async () => {
    preview.mockResolvedValue(replayWithFrames(3));
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-total");

    // Frame-1 load, then one step right: paused mid-replay.
    fireEvent.keyDown(screen.getByTestId("replay-scrubber"), { key: "ArrowRight" });
    const play = screen.getByTestId("replay-play");
    expect(play).toHaveTextContent("Resume");
    expect(play).toHaveAttribute("aria-label", "Resume replay");
    expect(play).toHaveAttribute("title", "Resume replay (Space)");
    expect(screen.getByTestId("replay-state-badge")).toHaveTextContent("PAUSED");
    expect(screen.getByTestId("replay-play-status")).toHaveTextContent("Paused at frame 2 of 3");
  });

  test("Space toggles playback from the panel but is ignored on inputs, selects, buttons, sliders, regions and grids", async () => {
    preview.mockResolvedValue(replayWithFrames(3));
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-total");
    const panel = screen.getByTestId("options-replay-panel");
    const play = screen.getByTestId("replay-play");

    // On the panel root: toggles (and resets from the last frame).
    fireEvent.keyDown(panel, { key: " " });
    expect(play).toHaveTextContent("Pause");
    expect(screen.getByTestId("replay-clock")).toHaveTextContent("09:48");

    // Bubbling from inside the panel still toggles.
    fireEvent.keyDown(screen.getByTestId("replay-playback"), { key: " " });
    expect(play).toHaveTextContent("Play");

    // Ignored on a button, an input and the speed combobox.
    fireEvent.keyDown(play, { key: " " });
    expect(play).toHaveTextContent("Play");
    fireEvent.keyDown(screen.getByTestId("replay-exit-time"), { key: " " });
    expect(play).toHaveTextContent("Play");
    fireEvent.keyDown(speedCombobox(), { key: " " });
    expect(play).toHaveTextContent("Play");

    // Ignored on the scrubber (role=slider) and the legs scroll region:
    // both own Space themselves, so playback must not double-fire.
    fireEvent.keyDown(screen.getByTestId("replay-scrubber"), { key: " " });
    expect(play).toHaveTextContent("Play");
    fireEvent.keyDown(screen.getByTestId("replay-legs-list"), { key: " " });
    expect(play).toHaveTextContent("Play");

    // Ignored inside a role=grid surface (the heatmap's own Space-cursor).
    const gridProbe = document.createElement("div");
    gridProbe.setAttribute("role", "gridcell");
    panel.appendChild(gridProbe);
    fireEvent.keyDown(gridProbe, { key: " " });
    expect(play).toHaveTextContent("Play");
    gridProbe.remove();

    // A keydown on a non-space key never toggles.
    fireEvent.keyDown(panel, { key: "Enter" });
    expect(play).toHaveTextContent("Play");
  });

  test("a single-frame replay disables Play with an explanation", async () => {
    preview.mockResolvedValue(replayWithFrames(1));
    setPendingOrder(request);
    render(() => <ReplayPanel />);
    await screen.findByTestId("replay-total");
    const play = screen.getByTestId("replay-play");
    expect(play).toBeDisabled();
    expect(play).toHaveAttribute("title", "Only one frame recorded");
    fireEvent.click(play);
    expect(screen.getByTestId("replay-state-badge")).toHaveTextContent("ENDED");
  });
});
