// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalystToday } from "@/api/catalysts";
import { homeMarketDescriptor } from "@/config/homeMarket";
import { HomeMonitorView } from "./HomeMonitorView";

const store = vi.hoisted(() => ({
  data: null as unknown,
  loading: false,
  error: null as string | null,
  refresh: vi.fn(),
}));

const registry = vi.hoisted(() => ({
  specs: new Map<string, unknown>(),
  catalystMounts: 0,
}));

vi.mock("@/state/catalystStore", () => ({
  useCatalystToday: () => ({
    data: () => store.data,
    loading: () => store.loading,
    error: () => store.error,
    sector: () => "auto",
    sectors: () => [],
    setSector: () => {},
    refresh: store.refresh,
  }),
}));

vi.mock("@/components/window/panelRegistry", () => ({
  getPanelSpec: (id: string) => registry.specs.get(id),
}));

function snapshot(overrides: Partial<CatalystToday> = {}): CatalystToday {
  return {
    as_of: "2026-11-19T11:13:00+05:30",
    market_id: "india",
    market: {
      nifty: { last: 25304.2, change_pct: 0.3 },
      sensex: { last: 82300, change_pct: 0.4 },
      vix: 16.31,
      indices: [],
    },
    sector: {
      id: "auto",
      label: "NIFTY AUTO",
      change_pct: 3.75,
      relative_strength_pct: 3.45,
      breadth: { advancing: 12, declining: 3, total: 15 },
    },
    available_sectors: [
      { id: "auto", label: "NIFTY AUTO", count: 15 },
      { id: "it", label: "NIFTY IT", count: 10 },
    ],
    rows: [],
    counts: { high: 2, medium: 1, low: 0, total: 3 },
    warnings: [],
    ...overrides,
  };
}

function spec(id: string, title: string, counter: "catalystMounts") {
  return {
    id,
    page: "report",
    title,
    size: 1,
    minWidth: 320,
    singleton: true,
    requires: [],
    mount: () => {
      registry[counter] += 1;
      return <div data-testid={`${id}-panel`}>{title}</div>;
    },
  };
}

/** `useMediaQuery` resolves each query against this width at mount time. */
function stubWidth(width: number) {
  vi.stubGlobal("matchMedia", ((query: string) => {
    const match = /min-width:\s*(\d+)px/.exec(query);
    const matches = match ? width >= Number(match[1]) : false;
    return {
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList;
  }) as typeof window.matchMedia);
}

const columns = () => screen.getByTestId("home-monitor-view").getAttribute("data-columns");

beforeEach(() => {
  store.data = snapshot();
  store.loading = false;
  store.error = null;
  store.refresh.mockClear();
  registry.catalystMounts = 0;
  registry.specs.clear();
  registry.specs.set("catalyst.radar", spec("catalyst.radar", "CATALYST RADAR", "catalystMounts"));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("HomeMonitorView", () => {
  it("(3 columns) a 1600px monitor renders the radar once with the auto pulse and plan beside it", () => {
    stubWidth(1600);
    render(() => <HomeMonitorView market={homeMarketDescriptor("india")} />);

    const view = screen.getByTestId("home-monitor-view");
    expect(columns()).toBe("3");
    expect(view.style.gridTemplateColumns).toContain("42fr");
    expect(view.style.gridTemplateColumns).toContain("34fr");
    expect(view.style.gridTemplateColumns).toContain("24fr");

    expect(screen.getAllByTestId("catalyst.radar-panel")).toHaveLength(1);
    expect(registry.catalystMounts).toBe(1);
    expect(screen.getByTestId("monitor-auto-pulse")).toHaveTextContent("NIFTY AUTO");
    expect(screen.getByTestId("monitor-auto-pulse")).toHaveTextContent("INDIA VIX");
    expect(screen.getByTestId("monitor-auto-vix")).toHaveTextContent("16.31");
    expect(screen.getByTestId("home-session-plan")).toBeInTheDocument();
    expect(screen.getByTestId("monitor-auto-leaders")).toBeInTheDocument();
    expect(screen.getByTestId("monitor-catalyst-news")).toBeInTheDocument();
  });

  it("(2 columns) a 900px monitor collapses to two columns without losing a region", () => {
    stubWidth(900);
    render(() => <HomeMonitorView market={homeMarketDescriptor("india")} />);

    expect(columns()).toBe("2");
    expect(screen.getByTestId("catalyst.radar-panel")).toBeInTheDocument();
    expect(screen.getByTestId("monitor-auto-pulse")).toBeInTheDocument();
    expect(screen.getByTestId("home-session-plan")).toBeInTheDocument();
    expect(screen.getByTestId("monitor-catalyst-news")).toBeInTheDocument();
  });

  it("(plan) six checks carry values and explicit pass/fail; a missing volume is pending, not a pass", () => {
    stubWidth(1600);
    render(() => <HomeMonitorView market={homeMarketDescriptor("india")} />);

    for (const id of ["scheduled", "demand", "positioning", "relative-strength", "breadth", "volume"]) {
      expect(screen.getByTestId(`session-check-${id}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId("session-check-demand")).toHaveAttribute("data-status", "pass");
    expect(screen.getByTestId("session-check-demand")).toHaveTextContent("+3.75%");
    expect(screen.getByTestId("session-check-breadth")).toHaveAttribute("data-status", "pass");
    expect(screen.getByTestId("session-check-breadth")).toHaveTextContent("12 / 3 of 15");
    // No row carries rel_volume in this fixture: the plan must say N/A, not green.
    expect(screen.getByTestId("session-check-volume")).toHaveAttribute("data-status", "pending");
    expect(screen.getByTestId("session-check-volume")).toHaveTextContent("—");
  });

  it("(loading) the first load is explicit in the auto pulse and session plan", () => {
    stubWidth(1600);
    store.data = null;
    store.loading = true;
    render(() => <HomeMonitorView market={homeMarketDescriptor("india")} />);

    expect(screen.getByTestId("monitor-auto-loading")).toHaveTextContent("LOADING…");
    expect(screen.getByTestId("session-plan-loading")).toHaveTextContent("LOADING…");
    expect(screen.queryByText(/Loading sector pulse/i)).not.toBeInTheDocument();
  });

  it("(error) a dead catalyst source shows an explicit retry, not a blank grid", () => {
    stubWidth(1600);
    store.data = null;
    store.error = "Catalyst feed unavailable";
    render(() => <HomeMonitorView market={homeMarketDescriptor("india")} />);

    const autoError = screen.getByTestId("monitor-auto-error");
    expect(autoError).toHaveTextContent("Catalyst feed unavailable");
    expect(screen.getByTestId("session-plan-error")).toHaveTextContent("Catalyst feed unavailable");

    fireEvent.click(within(autoError).getByRole("button", { name: "Retry" }));
    expect(store.refresh).toHaveBeenCalledTimes(1);
  });

  it("(empty sector) a snapshot without a sector marks the sector checks pending instead of inventing values", () => {
    stubWidth(1600);
    store.data = snapshot({ sector: null });
    render(() => <HomeMonitorView market={homeMarketDescriptor("india")} />);

    expect(screen.getByTestId("monitor-auto-empty")).toHaveTextContent("NO SECTOR DATA");
    for (const id of ["demand", "relative-strength", "breadth"]) {
      expect(screen.getByTestId(`session-check-${id}`)).toHaveAttribute("data-status", "pending");
      expect(screen.getByTestId(`session-check-${id}-value`)).toHaveTextContent("—");
    }
  });

  it("(unregistered panel) a missing radar spec is an explicit gap", () => {
    stubWidth(1600);
    registry.specs.delete("catalyst.radar");
    render(() => <HomeMonitorView market={homeMarketDescriptor("india")} />);

    expect(screen.getByTestId("monitor-region-catalyst-missing")).toHaveTextContent(
      "CATALYST RADAR panel is not registered",
    );
    expect(screen.queryByTestId("catalyst.radar-panel")).not.toBeInTheDocument();
  });

  it("(empty copy) empty regions are one terse line, not explanatory prose", () => {
    stubWidth(1600);
    render(() => <HomeMonitorView market={homeMarketDescriptor("india")} />);

    expect(screen.getByTestId("monitor-leaders-empty")).toHaveTextContent("NO LEADERS");
    expect(screen.getByTestId("monitor-news-empty")).toHaveTextContent("NO HEADLINES");
    expect(screen.queryByText(/No confirmed leaders yet/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/No catalyst headlines yet/i)).not.toBeInTheDocument();
  });

  it("(empty copy) a snapshot that never arrived is one line", () => {
    stubWidth(1600);
    store.data = null;
    render(() => <HomeMonitorView market={homeMarketDescriptor("india")} />);

    expect(screen.getByTestId("session-plan-empty")).toHaveTextContent("NO SNAPSHOT");
    expect(screen.queryByText(/Waiting for the first catalyst snapshot/i)).not.toBeInTheDocument();
  });

  it("(format) sub-centi moves never print -0.00%", () => {
    stubWidth(1600);
    store.data = snapshot({
      sector: { ...snapshot().sector!, change_pct: -0.001, relative_strength_pct: -0.002 },
      rows: [
        {
          symbol: "TINY",
          name: "Tiny",
          move_pct: -0.004,
          rel_volume: 1.6,
          kind: "positioning",
          state: "confirmed",
          headline: "Tiny move",
          source: "wire",
          source_url: null,
          first_seen: "2026-11-19T11:00:00+05:30",
        },
      ] as never,
    });
    render(() => <HomeMonitorView market={homeMarketDescriptor("india")} />);

    expect(screen.getByTestId("monitor-auto-change")).not.toHaveTextContent("-0.00%");
    expect(screen.getByTestId("monitor-auto-change")).toHaveTextContent("0.00%");
    expect(screen.getByTestId("session-check-demand-value")).not.toHaveTextContent("-0.00%");
    expect(screen.getByTestId("monitor-leader-TINY")).not.toHaveTextContent("-0.00%");
  });

  it("(usa) the sector pulse shows the descriptor VIX label, not INDIA VIX", () => {
    stubWidth(1600);
    store.data = snapshot({
      market_id: "america",
      market: {
        nifty: null,
        sensex: null,
        vix: 15.2,
        indices: [{ id: "spx", label: "S&P 500", last: 6000, change_pct: 0.5 }],
      },
    });
    render(() => <HomeMonitorView market={homeMarketDescriptor("usa")} />);

    const pulse = screen.getByTestId("monitor-auto-pulse");
    expect(pulse).toHaveTextContent("VIX");
    expect(pulse).not.toHaveTextContent("INDIA VIX");
    expect(screen.getByTestId("monitor-auto-vix")).toHaveTextContent("15.20");
  });

  it("(usa context) the radar panel receives the descriptor symbol and api market", () => {
    stubWidth(1600);
    let seen: { symbol?: string; market?: string; timeframe?: string } | undefined;
    registry.specs.set("catalyst.radar", {
      ...spec("catalyst.radar", "CATALYST RADAR", "catalystMounts"),
      mount: (ctx: () => { symbol?: string; market?: string; timeframe?: string }) => {
        seen = ctx();
        registry.catalystMounts += 1;
        return <div data-testid="catalyst.radar-panel">CATALYST RADAR</div>;
      },
    });
    render(() => <HomeMonitorView market={homeMarketDescriptor("usa")} />);

    expect(registry.catalystMounts).toBe(1);
    expect(seen?.market).toBe("america");
    expect(seen?.timeframe).toBe("1m");
    expect(seen?.symbol).toBe(homeMarketDescriptor("usa").defaultSymbol);
  });
});
