// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { UIProvider } from "@/ui";

// The workspace is a pure grid-layout contract here: every heavy panel is
// stubbed so the test only sees the grid's direct element children. The report
// signal drives the empty/populated states without any network or timers.
const [report, setReport] = createSignal<any>(null);
const [desk, setDesk] = createSignal(false);
const [mode, setMode] = createSignal("live");
const [tapeError, setTapeError] = createSignal<string | null>(null);
const refreshSpy = vi.fn();

const mockStore = {
  data: {
    report,
    breadth: () => ({ available: true, count: 1, up: 1, rows: [{ label: "NIFTY", last: 25_000, close: 24_900, change_pct: 0.4 }] }),
    oiScale: () => ({ maxCeOiChange: 1, maxPeOiChange: 1 }),
    atmStrike: () => null,
    oiWalls: () => null,
    visibleStrikes: () => [],
    effectiveBursts: () => [],
    tape: () => [],
    oiPoints: () => [],
    flipAt: () => null,
    tapeRows: () => [],
    metrics: () => null,
    intradayStart: () => null,
    error: tapeError,
    refresh: refreshSpy,
  },
  walls: { data: () => null },
  selection: { mode, symbol: () => "NIFTY" },
  replay: { frameT: () => null },
  ui: {
    isDesk: desk,
    sideTab: () => "chain",
    chartSize: () => "fill",
    heatMetric: () => "oi",
    heatMode: () => "d5",
    setHeatMode: () => {},
    handleChartTf: () => {},
    handleChartSize: () => {},
    openChartFull: () => {},
    setSideTab: () => {},
    setHeatMetric: () => {},
    setHeatExpand: () => {},
    openOiExpand: () => {},
    setGexOpen: () => {},
    setIvOpen: () => {},
    deskDockTab: () => "flow",
    setDeskDockTab: () => {},
  },
};

vi.mock("./ReportContext", () => ({ useNiftyReport: () => mockStore }));
vi.mock("./NiftyChartPanel", () => ({
  NiftyChartPanel: (props: any) => (
    <div data-testid="chart-stub" data-fill={props.fillContainer ? "true" : "false"} />
  ),
}));
vi.mock("./DeskDock", () => ({ DeskDock: () => null }));
vi.mock("./NiftyDeltaPositioning", () => ({
  NiftyDeltaPositioning: () => <div data-testid="delta-stub" />,
}));
vi.mock("./NiftyGexProfile", () => ({ NiftyGexProfile: () => <div data-testid="gex-stub" /> }));
vi.mock("./NiftyIvSkew", () => ({ NiftyIvSkew: () => <div data-testid="iv-stub" /> }));
vi.mock("./NiftyDoiHeatmap", () => ({
  NiftyDoiHeatmap: (props: any) =>
    props.emptyKind === "failed" ? (
      <div data-testid="doi-heatmap-empty">
        <span data-testid="doi-heatmap-empty-title">Heatmap feed failed</span>
        <button data-testid="doi-heatmap-retry" onClick={() => props.onRetry?.()}>
          Retry
        </button>
      </div>
    ) : (
      <div data-testid="doi-heatmap" />
    ),
}));
vi.mock("./reportCells", () => ({
  NiftyOiChain: (props: any) => <div data-testid="oi-chain-stub" ref={props.wrapRef} />,
  getNiftyOiColumns: () => [],
}));

const { ReportWorkspace, DESK_CHART_FLOOR_PX } = await import("./ReportWorkspace");

function mount() {
  return render(() => (
    <UIProvider>
      <ReportWorkspace />
    </UIProvider>
  ));
}

afterEach(() => {
  cleanup();
  setReport(null);
  setDesk(false);
  setMode("live");
});

describe("ReportWorkspace grid", () => {
  test("side column stays in the right track while the report is absent", () => {
    setReport(null);
    mount();

    const grid = screen.getByTestId("nifty-main-row");
    const side = screen.getByTestId("nifty-side-col");
    expect(screen.getByTestId("nifty-chart-placeholder")).toBeInTheDocument();
    // The placeholder is the first grid child; the side column is the second.
    expect(Array.from(grid.children)).toHaveLength(2);
    expect(Array.from(grid.children)[1]).toBe(side);
    expect(grid.className).toContain("624px");
  });

  test("side column stays second with two column tracks after the report loads", async () => {
    setReport({ spot: 25_000, strikes: [], positioning: {}, gex: null });
    mount();

    const grid = screen.getByTestId("nifty-main-row");
    const side = screen.getByTestId("nifty-side-col");
    expect(Array.from(grid.children)[1]).toBe(side);
    expect(grid.className).toContain("minmax(0,1fr)");
    expect(grid.className).toContain("624px");
    expect(await screen.findByTestId("chart-stub")).toBeInTheDocument();
    expect(screen.queryByTestId("nifty-chart-placeholder")).not.toBeInTheDocument();
  });

  test("the chart row carries the phone order marker and the compact chain track", async () => {
    setReport({ spot: 25_000, strikes: [], positioning: {}, gex: null });
    mount();

    const grid = screen.getByTestId("nifty-main-row");
    expect(grid).toHaveAttribute("data-report-order", "chart");
    // The shell owns the single phone order slot for the chart; a local order
    // here would tie with the shell rule and re-open the old preview ambiguity.
    expect(grid.className).not.toContain("max-[600px]:order-");
    expect(grid.className).toContain("max-[600px]:grid-rows-[minmax(0,1fr)_minmax(0,199px)]!");
    // Grid children and their testids are unchanged by the reorder.
    expect(Array.from(grid.children)[1]).toBe(screen.getByTestId("nifty-side-col"));
    // Monitor (non-desk, non-mobile) now shows the ΔOI heatmap, not the chain.
    expect(await screen.findByTestId("doi-heatmap")).toBeInTheDocument();
    expect(screen.queryByTestId("oi-chain-stub")).not.toBeInTheDocument();
  });

  test("the 1600 desk side column has no unoccupied flex remainder", async () => {
    // No matchMedia is registered here, so useMediaQuery reports non-mobile:
    // the 1600 desk case. The rail is now heatmap-only in the 420px column.
    setDesk(true);
    setReport({ spot: 25_000, strikes: [], positioning: {}, gex: null });
    mount();

    const side = screen.getByTestId("nifty-side-col");
    expect(side).toHaveAttribute("data-side-secondary", "heatmap");
    expect(screen.queryByTestId("oi-chain-stub")).not.toBeInTheDocument();
    expect(screen.getByTestId("desk-insight-rail")).toBeInTheDocument();

    expect(side.querySelector('[data-side-slot="chain"]')).toBeNull();
    expect(side.querySelector('[data-side-slot="top-moving"]')).toBeNull();
    const heatSlot = side.querySelector('[data-side-slot="heatmap"]') as HTMLElement;
    expect(heatSlot).toBe(screen.getByTestId("nifty-chart-side-heatmap"));

    // The heatmap owns the full column height.
    expect(heatSlot.className).toContain("flex-1");
    expect(heatSlot.className).toContain("min-h-0");
    expect(heatSlot.className).not.toContain("min-h-[142px]");
    expect(
      Array.from(side.querySelectorAll("[data-side-slot]")).map((el) =>
        el.getAttribute("data-side-slot"),
      ),
    ).toEqual(["heatmap"]);

    expect(await screen.findByTestId("doi-heatmap")).toBeInTheDocument();
    expect(screen.queryByTestId("nifty-heatmap-metric-toggle")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("nifty-heatmap-wrap")).toHaveLength(1);
    expect(screen.queryByTestId("nifty-side-tabs")).not.toBeInTheDocument();
  });

  test("the desk main row flex-fills with no floor or viewport cap", async () => {
    setDesk(true);
    setReport({ spot: 25_000, strikes: [], positioning: {}, gex: null });
    mount();

    const grid = screen.getByTestId("nifty-main-row");
    expect(grid).toHaveAttribute("data-chart-primary", "true");
    expect(grid).toHaveAttribute("data-chart-row-share", "1");
    expect(grid).toHaveAttribute("data-chart-chain", "flex-1 min-h-0");
    expect(grid).toHaveAttribute("data-chart-floor", String(DESK_CHART_FLOOR_PX));
    expect(grid.className).toContain("flex-1");
    expect(grid.className).toContain("min-h-0");
    expect(grid.className).not.toContain("min-h-[300px]");
    expect(grid.className).not.toContain("max-h-[58vh]");
    expect(grid.style.height).toBe("");
    expect(grid.style.maxHeight).toBe("");
    expect(await screen.findByTestId("chart-stub")).toHaveAttribute("data-fill", "true");
  });

  test("tape failure with empty rows shows the failed heatmap surface and retry refetches", async () => {
    setDesk(true);
    setReport({ spot: 25_000, strikes: [], positioning: {}, gex: null });
    setTapeError("Failed to load Nifty report");
    mount();

    expect(await screen.findByTestId("doi-heatmap-empty")).toBeInTheDocument();
    expect(screen.getByTestId("doi-heatmap-empty-title")).toHaveTextContent(
      "Heatmap feed failed",
    );
    fireEvent.click(screen.getByTestId("doi-heatmap-retry"));
    expect(refreshSpy).toHaveBeenCalledTimes(1);
  });

  test("the fill contract holds in live, EOD and replay modes", () => {
    setDesk(true);
    setReport({ spot: 25_000, strikes: [], positioning: {}, gex: null });
    for (const sessionMode of ["live", "eod", "replay"]) {
      setMode(sessionMode);
      mount();
      const grid = screen.getByTestId("nifty-main-row");
      expect(grid).toHaveAttribute("data-chart-primary", "true");
      expect(grid.className).toContain("flex-1");
      expect(grid.className).not.toContain("min-h-[300px]");
      expect(grid.className).not.toContain("max-h-[58vh]");
      cleanup();
    }
  });
});
