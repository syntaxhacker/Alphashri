// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";

// Same mount scaffolding as BacktestPage.test.tsx, trimmed to what the
// walk-forward spot-check needs: barrel children stubbed out, network-adjacent
// modules mocked. The draft imports WalkForwardPanel directly (not via the
// barrel), so the real panel mounts when its CollapsiblePanel opens.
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

describe("BacktestPage walk-forward panel wiring", () => {
  it("shows the Walk-forward collapsible section closed by default", () => {
    mountPage();
    const toggle = screen.getByTestId("panel-toggle-walkforward");
    expect(toggle).toHaveTextContent("Walk-forward");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("walkforward-panel")).not.toBeInTheDocument();
  });

  it("opens the real panel seeded with page strategies (week42 excluded) and selected symbols", async () => {
    mountPage();
    await fireEvent.click(screen.getByTestId("panel-toggle-walkforward"));

    await waitFor(() => screen.getByTestId("walkforward-panel"));
    expect(screen.getByTestId("panel-toggle-walkforward")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    // initialSymbols wiring from the page store.
    expect(screen.getByTestId("wfo-symbols-input")).toHaveValue("NETWEB");
    // The panel is content-fit in the rail: never a fixed body height that
    // would leave blank space below a short form.
    const body = screen.getByTestId("panel-body-walkforward");
    expect(body.style.height).toBe("");
    // strategies wiring: orb selected, the week42 id the page fetched is filtered out.
    const combo = within(screen.getByTestId("wfo-strategy-select")).getByRole("combobox");
    expect(combo).toHaveValue("ORB Breakout");
    await fireEvent.focus(combo);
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
    await fireEvent.click(screen.getByTestId("panel-toggle-walkforward"));

    await waitFor(() => screen.getByTestId("walkforward-panel"));
    const source = screen.getByTestId("wfo-from-config-btn").getAttribute("title") ?? "";
    expect(source).toContain("180-day lookback");
    expect(source).toContain("costs off");
    expect(source).toContain("ORB Breakout");
  });
});
