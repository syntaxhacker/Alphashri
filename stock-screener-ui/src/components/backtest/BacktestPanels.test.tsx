// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { BacktestLeftPanel } from "./BacktestPanels";
import "@testing-library/jest-dom/vitest";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

describe("BacktestLeftPanel tabs (rail-ux)", () => {
  it("renders a full-width balanced Results/History tab bar", async () => {
    const setActiveTab = vi.fn();
    render(
      () => (
        <BacktestLeftPanel
          activeTab="results"
          setActiveTab={setActiveTab}
          isRunning={false}
          progress={{ current: 0, total: 0, message: "" }}
          results={null}
          totals={null}
          selectedChartSymbol={null}
          sortedResults={[]}
          resultsSortColumn=""
          resultsSortDirection="asc"
          onRowClick={() => {}}
          onSort={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );
    const list = screen.getByTestId("backtest-left-tabs");
    expect(list.className).toContain("w-full");
    for (const id of ["backtest-tab-results", "backtest-tab-history"]) {
      expect(screen.getByTestId(id).className).toContain("flex-1");
    }
    expect(screen.getByTestId("results-empty")).toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("backtest-tab-history"));
    expect(setActiveTab).toHaveBeenCalledWith("history");
  });
});
