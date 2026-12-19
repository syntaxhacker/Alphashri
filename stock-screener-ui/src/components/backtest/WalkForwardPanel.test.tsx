// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { WalkForwardPanel, WFO_EXCLUDED_IDS } from "./WalkForwardPanel";
import { buildWalkForwardColumns, WFO_WINDOWS_TABLE_MIN_WIDTH } from "./WalkForwardPanel.columns";
import { runWalkForward } from "../../api/walkforward";
import { DEFAULT_DAYS } from "../../state/backtest";
import type { Strategy } from "../../types/backtest";
import type { WalkForwardResponse } from "../../types/walkforward";

// Panel-local transport mock: the draft keeps runWalkForward out of the global
// backtest store, so mocking the api module is the whole network boundary.
vi.mock("../../api/walkforward", () => ({
  runWalkForward: vi.fn(),
}));

const mockedRun = vi.mocked(runWalkForward);

// The 12 week42 ids, restated independently of the panel's exported set so a
// drift on either side fails the set-equality assertion below.
const WEEK42_IDS = [
  "accum_breakout",
  "accum_adx_gated",
  "gap_and_go",
  "high52w_vol",
  "failed_breakdown",
  "ema_stack",
  "ema_stack_nogate",
  "adx_breakout",
  "adx_breakout_nogate",
  "rsi_thrust",
  "base_20d",
  "base_52w",
];

function strategy(id: string, name: string): Strategy {
  return { id, name, description: `${name} description`, params: [] };
}

const ORB = strategy("orb", "ORB Breakout");
const EMA = strategy("ema_cross", "EMA Cross");
const SR = strategy("sr_breakout", "SR Breakout");

function windowRow(windowIdx: number, overrides: Record<string, unknown> = {}) {
  return {
    window_idx: windowIdx,
    train_start: 0,
    train_end: 0,
    test_start: 0,
    test_end: 0,
    train_start_time: "2026-01-05T09:15:00",
    test_start_time: "2026-01-19T09:15:00",
    chosen_params: {},
    train_score: 2500,
    test_trade_count: 2,
    test_net_pnl: 1500,
    test_dropped_count: 0,
    ...overrides,
  };
}

function successResponse(overrides: Partial<WalkForwardResponse> = {}): WalkForwardResponse {
  return {
    strategy: "orb",
    requested_strategy: "orb",
    variation_id: null,
    config: {
      strategy: "orb",
      requested_strategy: "orb",
      symbols: ["NETWEB"],
      days: DEFAULT_DAYS,
      start: null,
      end: null,
      params: {},
      param_grid: [{}],
      window_mode: "days",
      warmup_bars: 0,
      warmup_days: null,
      include_costs: true,
      timeframe: 5,
      score: "net_pnl",
    },
    per_symbol: {
      NETWEB: {
        windows: [windowRow(0), windowRow(1, { test_trade_count: 1, test_net_pnl: -500 })],
        oos_trades: [],
        oos_trade_count: 3,
        total_oos_net_pnl: 1500,
        oos_gross_pnl: 1800,
        window_count: 2,
        bars: 1000,
        sessions: 40,
      },
    },
    oos_trades: [],
    totals: {
      oos_net_pnl: 1500,
      oos_gross_pnl: 1800,
      oos_trades: 3,
      windows: 2,
      symbols_tested: 2,
      symbols_succeeded: 1,
      symbols_skipped: 1,
    },
    skipped_symbols: [{ symbol: "BADXYZ", error: "no bars fetched" }],
    cache_key: "test-cache-key",
    run_time: "2026-01-01T00:00:00Z",
    from_cache: true,
    ...overrides,
  };
}

function mountPanel(
  props: { strategies?: Strategy[]; initialSymbols?: string[] } = {},
) {
  return render(() => (
    <UIProvider>
      <WalkForwardPanel
        strategies={props.strategies ?? [ORB, EMA, SR]}
        initialSymbols={props.initialSymbols ?? ["NETWEB", "SBILIFE"]}
      />
    </UIProvider>
  ));
}

const spinbutton = (testId: string) =>
  within(screen.getByTestId(testId)).getByRole("spinbutton");

const symbolsInput = () => screen.getByTestId("wfo-symbols-input") as HTMLTextAreaElement;

async function setNumber(testId: string, value: string) {
  await fireEvent.input(spinbutton(testId), { target: { value } });
}

async function openStrategyOptions() {
  const combo = within(screen.getByTestId("wfo-strategy-select")).getByRole("combobox");
  await fireEvent.focus(combo);
  await screen.findByRole("listbox");
  return [...document.querySelectorAll<HTMLElement>('li[role="option"]')].map(
    (li) => li.textContent?.trim() ?? "",
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("WalkForwardPanel controls", () => {
  it("renders strategy, symbols, day-window defaults and an enabled run button", () => {
    mountPanel();

    expect(screen.getByTestId("walkforward-panel")).toBeInTheDocument();
    expect(within(screen.getByTestId("wfo-strategy-select")).getByRole("combobox")).toHaveValue(
      "ORB Breakout",
    );
    expect(symbolsInput()).toHaveValue("NETWEB, SBILIFE");
    const mode = screen
      .getByTestId("wfo-window-mode-select")
      .querySelector("select") as HTMLSelectElement;
    expect(mode.value).toBe("days");
    expect(spinbutton("wfo-train-input")).toHaveValue(10);
    expect(spinbutton("wfo-test-input")).toHaveValue(5);
    expect(spinbutton("wfo-step-input")).toHaveValue(5);
    expect(screen.getByTestId("wfo-run-btn")).toHaveTextContent("Run walk-forward");
    expect(screen.getByTestId("wfo-run-btn")).not.toBeDisabled();
    expect(screen.queryByTestId("wfo-results")).not.toBeInTheDocument();
    expect(screen.queryByTestId("wfo-error")).not.toBeInTheDocument();
  });

  it("falls back to NETWEB, SBILIFE when no initial symbols are given", () => {
    mountPanel({ initialSymbols: [] });
    expect(symbolsInput()).toHaveValue("NETWEB, SBILIFE");
  });

  it("disables run when the symbol list parses to empty", async () => {
    mountPanel();
    await fireEvent.input(symbolsInput(), { target: { value: " , " } });
    await waitFor(() => expect(screen.getByTestId("wfo-run-btn")).toBeDisabled());
    expect(mockedRun).not.toHaveBeenCalled();
  });

  it("names every control and keeps the container-query layout hooks", () => {
    mountPanel();

    expect(within(screen.getByTestId("wfo-strategy-select")).getByRole("combobox")).toHaveAttribute(
      "aria-label",
      "Strategy",
    );
    expect(screen.getByTestId("wfo-window-mode-select").querySelector("select")).toHaveAttribute(
      "aria-label",
      "Window mode",
    );
    for (const [testId, name] of [
      ["wfo-train-input", "Train days"],
      ["wfo-test-input", "Test days"],
      ["wfo-step-input", "Step days"],
    ] as const) {
      expect(spinbutton(testId)).toHaveAttribute("aria-label", name);
    }
    const textarea = symbolsInput();
    expect(textarea.id).not.toBe("");
    expect(document.querySelector(`label[for="${textarea.id}"]`)).toHaveTextContent(
      "Symbols (comma list)",
    );

    // The rail is resizable (320/440/760): grids reflow from the panel's own
    // width, not the viewport's, and the primary action fills a narrow rail.
    const panel = screen.getByTestId("walkforward-panel");
    expect(panel.className).toContain("@container");
    // 8px rail-content padding, matching Results/Edge/Trades/History.
    expect(panel).toHaveClass("p-2");
    expect(panel.querySelector(".grid")?.className).toContain("@2xl:grid-cols-4");
    const run = screen.getByTestId("wfo-run-btn");
    expect(run.className).toContain("w-full");
    expect(run.className).toContain("@sm:w-auto");
  });
});

describe("WalkForwardPanel strategy exclusion", () => {
  it("exports exactly the 12 week42 ids as excluded", () => {
    expect(WFO_EXCLUDED_IDS.size).toBe(12);
    expect([...WFO_EXCLUDED_IDS].sort()).toEqual([...WEEK42_IDS].sort());
  });

  it("hides every week42 strategy from the select but keeps non-week42 options", async () => {
    const week42 = WEEK42_IDS.map((id) => strategy(id, `${id} W42`));
    mountPanel({ strategies: [ORB, ...week42, EMA] });

    const labels = await openStrategyOptions();
    expect(labels).toEqual(["ORB Breakout", "EMA Cross"]);
    expect(document.body.textContent).not.toContain("accum_breakout W42");
  });

  it("falls back to the first non-excluded strategy when orb is absent", async () => {
    mockedRun.mockResolvedValue(successResponse());
    mountPanel({
      strategies: [strategy("accum_breakout", "Accum Breakout W42"), EMA, SR],
      initialSymbols: ["INFY"],
    });

    expect(within(screen.getByTestId("wfo-strategy-select")).getByRole("combobox")).toHaveValue(
      "EMA Cross",
    );
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    await waitFor(() => screen.getByTestId("wfo-results"));
    expect(mockedRun).toHaveBeenCalledWith(expect.objectContaining({ strategy_id: "ema_cross" }));
  });
});

describe("WalkForwardPanel submit", () => {
  it("submits entered day values with parsed/deduped symbols and orb defaults as params", async () => {
    mockedRun.mockResolvedValue(successResponse());
    mountPanel();

    await fireEvent.input(symbolsInput(), {
      target: { value: "tatasteel, infy, TATASTEEL\nSBILIFE" },
    });
    await setNumber("wfo-train-input", "20");
    await setNumber("wfo-test-input", "7");
    await setNumber("wfo-step-input", "3");
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    await waitFor(() => screen.getByTestId("wfo-results"));
    expect(mockedRun).toHaveBeenCalledTimes(1);
    const request = mockedRun.mock.calls[0][0];
    expect(request).toEqual(
      expect.objectContaining({
        strategy_id: "orb",
        symbols: ["TATASTEEL", "INFY", "SBILIFE"],
        days: DEFAULT_DAYS,
        include_costs: true,
        train_days: 20,
        test_days: 7,
        step_days: 3,
        params: expect.objectContaining({ or_minutes: 45 }),
      }),
    );
    expect(request).not.toHaveProperty("train_bars");
    expect(DEFAULT_DAYS).toBe(90);
  });

  it("switches to bar windows (100/50/50 defaults) and submits only the bar triplet", async () => {
    mockedRun.mockResolvedValue(successResponse());
    mountPanel();

    const mode = screen
      .getByTestId("wfo-window-mode-select")
      .querySelector("select") as HTMLSelectElement;
    await fireEvent.input(mode, { target: { value: "bars" } });
    await waitFor(() => expect(spinbutton("wfo-train-input")).toHaveValue(100));
    expect(spinbutton("wfo-test-input")).toHaveValue(50);
    expect(spinbutton("wfo-step-input")).toHaveValue(50);
    expect(spinbutton("wfo-train-input")).toHaveAttribute("aria-label", "Train bars");

    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    await waitFor(() => screen.getByTestId("wfo-results"));
    const request = mockedRun.mock.calls[0][0];
    expect(request).toEqual(
      expect.objectContaining({ train_bars: 100, test_bars: 50, step_bars: 50 }),
    );
    expect(request).not.toHaveProperty("train_days");
  });

  it("blocks submit and shows an inline error when a window value is below 1", async () => {
    mountPanel();
    await setNumber("wfo-train-input", "0");
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    await waitFor(() =>
      expect(screen.getByTestId("wfo-error")).toHaveTextContent(
        "Train, test and step must all be at least 1.",
      ),
    );
    expect(mockedRun).not.toHaveBeenCalled();
  });

  it("clears the integer error when a window value is corrected without resubmitting", async () => {
    mountPanel();
    await setNumber("wfo-train-input", "2.5");
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("wfo-error")).toHaveTextContent("whole numbers"),
    );
    await setNumber("wfo-train-input", "2");
    await waitFor(() => expect(screen.queryByTestId("wfo-error")).not.toBeInTheDocument());
    expect(mockedRun).not.toHaveBeenCalled();
  });

  it("blocks submit and shows an inline error when a window value is fractional", async () => {
    mountPanel();
    await setNumber("wfo-train-input", "2.5");
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    await waitFor(() =>
      expect(screen.getByTestId("wfo-error")).toHaveTextContent(
        "Train, test and step must be whole numbers (no decimals).",
      ),
    );
    expect(mockedRun).not.toHaveBeenCalled();
  });
});

describe("WalkForwardPanel results", () => {
  it("renders totals, the skipped-symbols warning and the windows table", async () => {
    mockedRun.mockResolvedValue(successResponse());
    mountPanel();
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    const totals = await screen.findByTestId("wfo-totals");
    expect(totals).toHaveTextContent("2 windows");
    expect(totals).toHaveTextContent("3 OOS trades");
    expect(totals).toHaveTextContent("1.5K");
    expect(totals).toHaveTextContent("1/2 symbols");
    expect(totals).toHaveTextContent("cached");

    const skipped = screen.getByTestId("wfo-skipped");
    expect(skipped).toHaveTextContent("Skipped symbols");
    expect(skipped).toHaveTextContent("BADXYZ: no bars fetched");

    expect(screen.getByTestId("wfo-windows-table")).toBeInTheDocument();
    expect(screen.getByText("OOS trades")).toBeInTheDocument();
    const firstRow = screen.getByTestId("wfo-window-row-NETWEB-0");
    expect(firstRow).toHaveTextContent("NETWEB");
    expect(firstRow).toHaveTextContent("2026-01-05 09:15");
    expect(screen.getByTestId("wfo-window-row-NETWEB-1")).toBeInTheDocument();
    // Cell wrappers match meta alignment (D14 pattern): text/dates left, numerics right.
    const cellWrappers = [...firstRow.querySelectorAll("td")].map(
      (td) => td.querySelector("div")?.className ?? "",
    );
    expect(cellWrappers[0]).toContain("justify-start"); // Symbol
    expect(cellWrappers[2]).toContain("justify-start"); // Train start
    expect(cellWrappers[3]).toContain("justify-start"); // Test start
    for (const idx of [1, 4, 5, 6]) expect(cellWrappers[idx]).toContain("justify-end");
  });

  it("declares a content-sized column budget with sticky header and min table width (R19)", async () => {
    // Every column carries an explicit size; the table min-width is their sum.
    const cols = buildWalkForwardColumns();
    expect(cols.every((c) => typeof c.size === "number" && c.size > 0)).toBe(true);
    expect(cols.reduce((sum, c) => sum + (c.size ?? 0), 0)).toBe(WFO_WINDOWS_TABLE_MIN_WIDTH);

    mockedRun.mockResolvedValue(successResponse());
    mountPanel();
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    const table = await screen.findByTestId("wfo-windows-table");
    expect((table as HTMLElement).style.minWidth).toBe(`${WFO_WINDOWS_TABLE_MIN_WIDTH}px`);
    // Sticky header pins the th (renderers.test.tsx precedent).
    expect(table.querySelector("th")?.style.position).toBe("sticky");
    // Bare table in a thin frame: the content-fit rail panel owns the vertical
    // scrollport, so no 200px-min-height Paper viewport is nested inside it.
    const frame = screen.getByTestId("wfo-windows-table-frame");
    expect(frame.contains(table)).toBe(true);
    expect(table.closest(".paper-tanstack-container")).toBeNull();
    // Wide rails lay the totals out as one four-card row, narrow rails as 2×2.
    const totalsGrid = screen.getByTestId("wfo-totals").querySelector(".grid");
    expect(totalsGrid?.className).toContain("@2xl:grid-cols-4");
  });

  it("shows loading while the request is in flight, then the result", async () => {
    let resolveRun: (value: WalkForwardResponse) => void = () => {};
    mockedRun.mockImplementation(
      () => new Promise<WalkForwardResponse>((resolve) => { resolveRun = resolve; }),
    );
    mountPanel();
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    await waitFor(() => expect(screen.getByTestId("wfo-loading")).toBeInTheDocument());
    expect(screen.getByTestId("wfo-run-btn")).toBeDisabled();
    expect(screen.getByTestId("wfo-run-btn")).toHaveTextContent("Running…");

    resolveRun(successResponse());
    await waitFor(() => screen.getByTestId("wfo-results"));
    expect(screen.queryByTestId("wfo-loading")).not.toBeInTheDocument();
    expect(screen.getByTestId("wfo-run-btn")).not.toBeDisabled();
  });

  it("shows the error alert and re-enables run when the request rejects", async () => {
    mockedRun.mockRejectedValue(new Error("walk-forward exploded"));
    mountPanel();
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    await waitFor(() =>
      expect(screen.getByTestId("wfo-error")).toHaveTextContent("walk-forward exploded"),
    );
    expect(screen.queryByTestId("wfo-results")).not.toBeInTheDocument();
    expect(screen.getByTestId("wfo-run-btn")).not.toBeDisabled();
  });

  it("renders an em-dash placeholder when totals.oos_net_pnl is null (sanitised non-finite)", async () => {
    mockedRun.mockResolvedValue(
      successResponse({
        totals: {
          oos_net_pnl: null,
          oos_gross_pnl: null,
          oos_trades: 3,
          windows: 2,
          symbols_tested: 2,
          symbols_succeeded: 1,
          symbols_skipped: 1,
        },
      }),
    );
    mountPanel();
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    const totals = await screen.findByTestId("wfo-totals");
    expect(totals).toHaveTextContent("— net");
    expect(totals.textContent).not.toContain("NaN");
    expect(totals.textContent).not.toContain("0.0K");
  });

  it("renders an em-dash for sanitised-null train_score/test_net_pnl windows, not zero", async () => {
    mockedRun.mockResolvedValue(
      successResponse({
        per_symbol: {
          NETWEB: {
            windows: [windowRow(0, { train_score: null, test_net_pnl: null })],
            oos_trades: [],
            oos_trade_count: 0,
            total_oos_net_pnl: null,
            oos_gross_pnl: null,
            window_count: 1,
            bars: 1000,
            sessions: 40,
          },
        },
      }),
    );
    mountPanel();
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    const row = await screen.findByTestId("wfo-window-row-NETWEB-0");
    const cells = [...row.querySelectorAll("td")];
    expect(cells[4].textContent?.trim()).toBe("—"); // Train score
    expect(cells[6].textContent?.trim()).toBe("—"); // Test net PnL
    expect(row.textContent).not.toContain("0.0K");
  });

  it("shows the empty-windows fallback for a response with no windows", async () => {
    mockedRun.mockResolvedValue(
      successResponse({
        per_symbol: {},
        skipped_symbols: [],
        totals: {
          oos_net_pnl: 0,
          oos_gross_pnl: 0,
          oos_trades: 0,
          windows: 0,
          symbols_tested: 1,
          symbols_succeeded: 0,
          symbols_skipped: 1,
        },
      }),
    );
    mountPanel();
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    await waitFor(() =>
      expect(screen.getByTestId("wfo-windows-empty")).toHaveTextContent("No windows returned."),
    );
    expect(screen.queryByTestId("wfo-skipped")).not.toBeInTheDocument();
  });
});
