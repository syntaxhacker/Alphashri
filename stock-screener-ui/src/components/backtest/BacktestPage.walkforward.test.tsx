// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";

// Same mount scaffolding as BacktestPage.test.tsx, trimmed to what the
// walk-forward spot-check needs: barrel children stubbed out, network-adjacent
// modules mocked. WalkForwardPanel is lazy in the page and now lives inside the
// Robustness stage, so it mounts when that stage and sub-tab are selected.
vi.mock("../common/useTablePrefs", async () => {
  const { createSignal } = await import("solid-js");
  const [get] = createSignal({ sorting: [], order: [], hidden: [] });
  return {
    useTablePrefs: () => ({
      prefs: () => get(),
      hydrated: () => true,
      status: () => "ready",
      error: () => null,
      setSorting: () => {},
      setColumnPrefs: () => {},
      retry: () => {},
    }),
  };
});

vi.mock("./index", () => ({
  BacktestConfig: () => null,
  BacktestProgress: () => null,
  TradeHistoryTable: () => null,
}));

// The Monte Carlo section reads the auth context; this walk-forward spot-check
// mounts BacktestPage outside an AuthProvider, so stub the sibling panel out.
vi.mock("./BacktestMonteCarloSection", () => ({
  BacktestMonteCarloSection: () => null,
}));

vi.mock("../../api/backtest", () => ({
  runBacktest: vi.fn(),
  fetchStrategies: vi.fn(async () => {}),
  fetchVariations: vi.fn(async () => {}),
  fetchChartData: vi.fn(async () => {}),
  fetchProgress: vi.fn(async () => null),
}));

vi.mock("../../api/walkforward", () => ({
  runWalkForward: vi.fn(),
}));

vi.mock("../../state/holidays", () => ({
  getHolidayState: () => ({ holidays: [] }),
  subscribeToHolidays: () => () => {},
  loadHolidays: vi.fn(),
}));

vi.mock("./BacktestChart", () => ({ zoomToTrade: vi.fn() }));

import { BacktestPage } from "./BacktestPage";
import {
  resetBacktestState,
  setDays,
  setIncludeCosts,
  setSelectedSymbols,
  setStrategies,
} from "../../state/backtest";
import { runWalkForward } from "../../api/walkforward";

function mountPage() {
  return render(() => (
    <UIProvider>
      <BacktestPage />
    </UIProvider>
  ));
}

const openRobustness = async () => {
  fireEvent.click(screen.getByTestId("panel-toggle-robustness"));
  await waitFor(() => screen.getByTestId("robustness-tabs"));
};

beforeEach(() => {
  localStorage.clear();
  resetBacktestState();
  setStrategies([
    { id: "orb", name: "ORB Breakout", description: "", params: [] },
    { id: "accum_breakout", name: "Accum Breakout W42", description: "", params: [] },
  ]);
  setSelectedSymbols(["NETWEB"]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BacktestPage robustness stage wiring", () => {
  it("keeps Walk-forward unmounted until the Robustness stage is selected", async () => {
    mountPage();
    expect(screen.getByTestId("panel-toggle-robustness")).toHaveAttribute(
      "aria-selected",
      "false",
    );
    expect(screen.queryByTestId("walkforward-panel")).not.toBeInTheDocument();

    await openRobustness();
    expect(screen.getByTestId("panel-toggle-walkforward")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await waitFor(() => screen.getByTestId("walkforward-panel"), { timeout: 5000 });
  });

  it("opens the real panel seeded with page strategies (week42 excluded) and selected symbols", async () => {
    mountPage();
    await openRobustness();
    await waitFor(() => screen.getByTestId("walkforward-panel"), { timeout: 5000 });

    // initialSymbols wiring from the page store.
    expect(screen.getByTestId("wfo-symbols-input")).toHaveValue("NETWEB");
    // The stage owns the body height: no fixed inline height that would leave
    // blank space below a short form.
    const body = screen.getByTestId("panel-body-walkforward");
    expect(body.style.height).toBe("");
    // strategies wiring: orb selected, the week42 id the page fetched is filtered out.
    const combo = within(screen.getByTestId("wfo-strategy-select")).getByRole("combobox");
    expect(combo).toHaveValue("ORB Breakout");
    await fireEvent.click(combo);
    await screen.findByRole("listbox");
    const labels = [...document.querySelectorAll<HTMLElement>('li[role="option"]')].map(
      (li) => li.textContent?.trim() ?? "",
    );
    expect(labels).toEqual(["ORB Breakout"]);
    // Opening the panel must not fire a walk-forward run by itself.
    expect(vi.mocked(runWalkForward)).not.toHaveBeenCalled();
  });

  it("seeds the panel's run config from the page Config", async () => {
    setDays(180);
    setIncludeCosts(false);
    mountPage();
    await openRobustness();
    await waitFor(() => screen.getByTestId("walkforward-panel"), { timeout: 5000 });

    const source = screen.getByTestId("wfo-from-config-btn").getAttribute("title") ?? "";
    expect(source).toContain("180-day lookback");
    expect(source).toContain("costs off");
    expect(source).toContain("ORB Breakout");
  });

  it("unmounts Walk-forward when Monte Carlo is selected", async () => {
    mountPage();
    await openRobustness();
    await waitFor(() => screen.getByTestId("walkforward-panel"), { timeout: 5000 });

    fireEvent.click(screen.getByTestId("panel-toggle-montecarlo"));
    await waitFor(() =>
      expect(screen.queryByTestId("walkforward-panel")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("panel-body-montecarlo")).toBeInTheDocument();
  });
});
