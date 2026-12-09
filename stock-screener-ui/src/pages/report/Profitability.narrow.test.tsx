// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { For } from "solid-js";
import { UIProvider } from "@/ui";
import { ProfitabilityPage } from "./Profitability";
import { ProfitabilityWithDock } from "../../App";
import { SymbolDockContext, type SymbolDockApi } from "@/components/common/symbolDockContext";
import { fetchProfitability } from "../../api/profitability";

vi.mock("../../api/profitability", () => ({ fetchProfitability: vi.fn() }));

vi.mock("@/components/common/TanStackTable", () => ({
  TanStackTable: (props: any) => (
    <div data-testid={props.dataTestId}>
      <For each={props.data}>
        {(row: any, i: () => number) => (
          <div
            data-testid={props.getRowTestId ? props.getRowTestId(row, i()) : undefined}
            onClick={() => props.onRowClick?.(row)}
          >
            {props.columns.map((col: any) =>
              col.cell ? (
                <span>
                  {col.cell({
                    row: { original: row, index: i(), isExpanded: () => false, toggle: () => {} },
                  })}
                </span>
              ) : null,
            )}
          </div>
        )}
      </For>
    </div>
  ),
}));

const payload = {
  weeks: 4,
  universe: "nifty500",
  as_of: "2026-10-07T15:30:00+05:30",
  cached: false,
  strategies: [
    { id: "orb", label: "Opening Range Breakout", trades: 5, win_rate: 0.6, net_pnl: 1200.5, expectancy: 240.1, profit_factor: 2.1, max_dd: 300, avg_hold_days: 2 },
    { id: "sr_breakout", label: "S/R Breakout", trades: 3, win_rate: 0.3333, net_pnl: -400.25, expectancy: -133.42, profit_factor: 0.4, max_dd: 800, avg_hold_days: 5 },
  ],
  top_signals: [
    { symbol: "RELIANCE", strategy: "orb", entry_date: "2026-09-20", entry: 2850, exit: 2890, net: 900 },
    { symbol: "INFY", strategy: "sr_breakout", entry_date: "2026-09-21", entry: 1500, exit: 1480, net: -1350 },
  ],
};

function stubNarrow(narrow: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: narrow && query.includes("max-width: 899px"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

function mount() {
  return render(() => (
    <UIProvider>
      <ProfitabilityPage />
    </UIProvider>
  ));
}

function dockWith(open: (symbol: string) => void): SymbolDockApi {
  return {
    open,
    preview: vi.fn(),
    endPreview: vi.fn(),
    close: vi.fn(),
    pinned: false,
    setOutlet: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchProfitability).mockResolvedValue(payload as never);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("profitability KPI rail", () => {
  test("shows net P&L, PF and max drawdown at desktop width", async () => {
    stubNarrow(false);
    mount();
    await screen.findByTestId("profitability-strategies");
    const rail = screen.getByTestId("profitability-kpi-rail");
    expect(rail).toContainElement(screen.getByTestId("profit-kpi-net"));
    expect(rail).toContainElement(screen.getByTestId("profit-kpi-pf"));
    expect(rail).toContainElement(screen.getByTestId("profit-kpi-maxdd"));
    expect(screen.getByTestId("profit-kpi-net")).toHaveTextContent("+₹800");
    expect(screen.getByTestId("profit-kpi-maxdd")).toHaveTextContent("-₹800");
  });
});

describe("/report/profit route wiring", () => {
  function mountRoute(open: (symbol: string) => void) {
    return render(() => (
      <UIProvider>
        <SymbolDockContext.Provider value={dockWith(open)}>
          <ProfitabilityWithDock />
        </SymbolDockContext.Provider>
      </UIProvider>
    ));
  }

  test("desktop signal row click opens the dock", async () => {
    stubNarrow(false);
    const open = vi.fn();
    mountRoute(open);
    const row = await screen.findByTestId("profitability-signal-row-INFY-1");
    fireEvent.click(row);
    expect(open).toHaveBeenCalledWith("INFY");
  });
});
