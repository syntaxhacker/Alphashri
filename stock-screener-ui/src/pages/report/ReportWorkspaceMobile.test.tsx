// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { UIProvider } from "@/ui";

const env = vi.hoisted(() => ({
  mobile: false,
  setHeatMetric: vi.fn(),
  setHeatMode: vi.fn(),
  setHeatExpand: vi.fn(),
  setSideTab: vi.fn(),
}));

const [report] = createSignal<any>({ spot: 25_000, strikes: [] });

const mockStore = {
  data: {
    report,
    breadth: () => ({ available: true, count: 1, up: 1, rows: [{ label: "NIFTY", last: 25_000, close: 24_900, change_pct: 0.4 }] }),
    oiScale: () => ({ maxCeOiChange: 1, maxPeOiChange: 1 }),
    atmStrike: () => null,
    oiWalls: () => null,
    visibleStrikes: () => [],
    effectiveBursts: () => [],
    tape: () => null,
    oiPoints: () => [],
    flipAt: () => null,
    tapeRows: () => [],
    metrics: () => null,
    intradayStart: () => null,
    error: () => null,
    refresh: () => {},
  },
  walls: { data: () => null, openDrawer: () => {}, closeDrawer: () => {} },
  selection: { mode: () => "live", symbol: () => "NIFTY" },
  replay: { frameT: () => null },
  ui: {
    isDesk: () => true,
    setDeskOpen: () => {},
    deskOpen: () => false,
    sideTab: () => "heatmap",
    chartSize: () => "fill",
    heatMetric: () => "oi",
    setHeatMetric: env.setHeatMetric,
    heatMode: () => "d5",
    setHeatMode: env.setHeatMode,
    setHeatExpand: env.setHeatExpand,
    setSideTab: env.setSideTab,
    handleChartTf: () => {},
    handleChartSize: () => {},
    openChartFull: () => {},
    openOiExpand: () => {},
    setGexOpen: () => {},
    setIvOpen: () => {},
    deskDockTab: () => "flow",
    setDeskDockTab: () => {},
    view: () => "chart",
    chartTf: () => "1m",
  },
};

vi.mock("./ReportContext", () => ({ useNiftyReport: () => mockStore }));
vi.mock("./NiftyChartPanel", () => ({ NiftyChartPanel: () => <div data-testid="chart-stub" /> }));
vi.mock("./DeskDock", () => ({ DeskDock: () => null }));
vi.mock("./NiftyDeltaPositioning", () => ({ NiftyDeltaPositioning: () => null }));
vi.mock("./NiftyGexProfile", () => ({ NiftyGexProfile: () => null }));
vi.mock("./NiftyIvSkew", () => ({ NiftyIvSkew: () => null }));
vi.mock("./NiftyDoiHeatmap", () => ({ NiftyDoiHeatmap: () => <div data-testid="doi-heatmap" /> }));
vi.mock("./reportCells", () => ({
  NiftyOiChain: () => null,
  getNiftyOiColumns: () => [],
}));

const { ReportWorkspace } = await import("./ReportWorkspace");

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: query.includes("max-width: 600px") ? env.mobile : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
});

afterEach(() => {
  cleanup();
  env.mobile = false;
  vi.clearAllMocks();
});

function mount() {
  return render(() => (
    <UIProvider>
      <ReportWorkspace />
    </UIProvider>
  ));
}

describe("ReportWorkspace heatmap disclosure (desktop arm)", () => {
  test("desktop keeps the inline heatmap and its original grid row", async () => {
    env.mobile = false;
    mount();
    expect(screen.queryByTestId("nifty-heatmap-mobile-disclosure")).not.toBeInTheDocument();
    expect(screen.getByTestId("nifty-heatmap-wrap")).toBeInTheDocument();
    expect(await screen.findByTestId("doi-heatmap")).toBeInTheDocument();
    // The stub keeps the heatmap markup out of this test; the real component's
    // read line is covered by its own suite. Here we only guard the grid.
    expect(screen.getByTestId("nifty-main-row").className).toContain(
      "max-[600px]:grid-rows-[minmax(0,1fr)_minmax(0,96px)]",
    );
  });
});
