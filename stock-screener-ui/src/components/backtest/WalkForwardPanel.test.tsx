// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createSignal } from "solid-js";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { MAX_WFO_DAYS, WalkForwardPanel, WFO_EXCLUDED_IDS } from "./WalkForwardPanel";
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
      days: MAX_WFO_DAYS,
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
  props: {
    strategies?: Strategy[];
    initialSymbols?: string[];
    selectedStrategy?: string;
    selectedVariation?: string | null;
    params?: Record<string, number | string | boolean>;
    days?: number;
    includeCosts?: boolean;
  } = {},
) {
  return render(() => (
    <UIProvider>
      <WalkForwardPanel
        strategies={props.strategies ?? [ORB, EMA, SR]}
        initialSymbols={props.initialSymbols ?? ["NETWEB", "SBILIFE"]}
        selectedStrategy={props.selectedStrategy}
        selectedVariation={props.selectedVariation}
        params={props.params}
        days={props.days}
        includeCosts={props.includeCosts}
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
  await fireEvent.click(combo);
  await screen.findByRole("listbox");
  return [...document.querySelectorAll<HTMLElement>('li[role="option"]')].map(
    (li) => li.textContent?.trim() ?? "",
  );
}

async function chooseStrategy(label: string) {
  await openStrategyOptions();
  const option = [...document.querySelectorAll<HTMLElement>('li[role="option"]')].find(
    (li) => li.textContent?.trim() === label,
  );
  if (!option) throw new Error(`strategy option not found: ${label}`);
  await fireEvent.mouseDown(option);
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

  it("names every control and exposes the advanced toggle", () => {
    mountPanel();

    expect(within(screen.getByTestId("wfo-strategy-select")).getByRole("combobox")).toHaveAttribute(
      "aria-label",
      "Strategy",
    );
    expect(screen.getByTestId("wfo-window-mode-select").querySelector("select")).toHaveAttribute(
      "aria-label",
      "Window mode",
    );
    for (const [testId, name, label] of [
      ["wfo-train-input", "Train days", "Train"],
      ["wfo-test-input", "Test days", "Test"],
      ["wfo-step-input", "Step days", "Step"],
    ] as const) {
      const input = spinbutton(testId);
      expect(input).toHaveAttribute("aria-label", name);
      // The compact row still carries a visible, associated label.
      expect(document.querySelector(`label[for="${input.id}"]`)).toHaveTextContent(label);
    }
    const textarea = symbolsInput();
    expect(textarea.id).not.toBe("");
    expect(document.querySelector(`label[for="${textarea.id}"]`)).toHaveTextContent(
      "Symbols (comma list)",
    );

    expect(screen.getByTestId("wfo-advanced")).toBeInTheDocument();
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
        days: MAX_WFO_DAYS,
        include_costs: true,
        train_days: 20,
        test_days: 7,
        step_days: 3,
        params: expect.objectContaining({ or_minutes: 45 }),
      }),
    );
    expect(request).not.toHaveProperty("train_bars");
    expect(DEFAULT_DAYS).toBe(2190);
    expect(MAX_WFO_DAYS).toBe(365);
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
    expect(totals).toHaveTextContent("3 OOS");
    expect(totals).toHaveTextContent("1.5K");
    expect(totals).toHaveTextContent("1/2 symbols");
    expect(totals).toHaveTextContent("cached");

    const skipped = screen.getByTestId("wfo-skipped");
    expect(skipped).toHaveTextContent("Skipped symbols");
    expect(skipped).toHaveTextContent("BADXYZ: no bars fetched");

    expect(screen.getByTestId("wfo-windows-table")).toBeInTheDocument();
    expect(screen.getByText("OOS").getAttribute("title")).toBe("OOS trades");
    expect(screen.getByText("Win").getAttribute("title")).toBe("Window");
    const firstRow = screen.getByTestId("wfo-window-row-NETWEB-0");
    expect(firstRow).toHaveTextContent("NETWEB");
    // Short shared date-time label on screen, full ISO timestamp in the title.
    const testStartCell = firstRow.querySelectorAll("td")[2];
    expect(testStartCell.textContent?.trim()).toBe("19 Jan, 09:15");
    expect(testStartCell.querySelector("[title]")?.getAttribute("title")).toBe(
      "2026-01-19T09:15:00",
    );
    expect(screen.getByTestId("wfo-window-row-NETWEB-1")).toBeInTheDocument();
    // Cell wrappers match meta alignment (D14 pattern): text/dates left, numerics right.
    const cellWrappers = [...firstRow.querySelectorAll("td")].map(
      (td) => td.querySelector("div")?.className ?? "",
    );
    expect(cellWrappers[0]).toContain("justify-start"); // Symbol
    expect(cellWrappers[2]).toContain("justify-start"); // Test start
    for (const idx of [1, 3, 4]) expect(cellWrappers[idx]).toContain("justify-end");
  });

  it("renders the windows table in a thin frame with no nested Paper viewport", async () => {
    mockedRun.mockResolvedValue(successResponse());
    mountPanel();
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    const table = await screen.findByTestId("wfo-windows-table");
    const frame = screen.getByTestId("wfo-windows-table-frame");
    expect(frame.contains(table)).toBe(true);
    expect(table.closest(".paper-tanstack-container")).toBeNull();
    expect(screen.getByTestId("wfo-totals")).toBeInTheDocument();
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

  it("maps a network failure to readable copy and retries the run", async () => {
    mockedRun
      .mockRejectedValueOnce(new Error("Failed to fetch"))
      .mockResolvedValueOnce(successResponse());
    mountPanel();
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    const alert = await screen.findByTestId("wfo-error");
    expect(alert).toHaveTextContent("Could not reach the backtest API");
    expect(alert).toHaveTextContent("Check your connection and try again.");
    expect(alert).not.toHaveTextContent("Failed to fetch");

    await fireEvent.click(screen.getByTestId("wfo-error-retry"));
    await waitFor(() => screen.getByTestId("wfo-results"));
    expect(mockedRun).toHaveBeenCalledTimes(2);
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
    expect(totals).toHaveTextContent("Net —");
    expect(totals.textContent).not.toContain("NaN");
    expect(totals.textContent).not.toContain("0.0K");
  });

  it("renders an em-dash for sanitised-null train_score/test_net_pnl windows, not zero", async () => {
    mockedRun.mockResolvedValue(
      successResponse({
        per_symbol: {
          NETWEB: {
            windows: [
              windowRow(0, { train_score: null, test_net_pnl: null, test_start_time: "" }),
            ],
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
    expect(row).toHaveAttribute("title", expect.stringContaining("In-sample: —"));
    expect(cells[2].textContent?.trim()).toBe(""); // Missing text cell stays blank
    expect(cells[4].textContent?.trim()).toBe("—"); // Test net PnL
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
      expect(screen.getByTestId("wfo-windows-empty")).toHaveTextContent("No windows."),
    );
    const totals = screen.getByTestId("wfo-totals");
    expect(totals).toHaveTextContent("Net ₹0");
    expect(totals.textContent).not.toContain("+₹0.0K");
    expect(screen.queryByTestId("wfo-skipped")).not.toBeInTheDocument();
  });

  it("caps the table at 8 rows behind a 20px N more footer", async () => {
    const windows = Array.from({ length: 10 }, (_, index) => windowRow(index));
    mockedRun.mockResolvedValue(
      successResponse({
        per_symbol: {
          NETWEB: {
            windows,
            oos_trades: [],
            oos_trade_count: 0,
            total_oos_net_pnl: 0,
            oos_gross_pnl: 0,
            window_count: windows.length,
            bars: 1000,
            sessions: 40,
          },
        },
      }),
    );
    mountPanel();
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    await screen.findByTestId("wfo-windows-table");
    expect(screen.getAllByTestId(/^wfo-window-row-/)).toHaveLength(8);
    const more = screen.getByTestId("wfo-windows-more");
    expect(more).toHaveTextContent("2 more");
    expect(more.className).toContain("h-5");

    await fireEvent.click(more);
    expect(screen.getAllByTestId(/^wfo-window-row-/)).toHaveLength(10);
    expect(screen.getByTestId("wfo-windows-more")).toHaveTextContent("Show less");
  });
});

describe("WalkForwardPanel Config seeding", () => {
  it("seeds strategy, variation, params, days and costs from Config and sends them", async () => {
    mockedRun.mockResolvedValue(successResponse());
    mountPanel({
      selectedStrategy: "ema_cross",
      selectedVariation: "ema-fast",
      params: { ema_fast_period: 9, ema_slow_period: 21 },
      days: 180,
      includeCosts: false,
    });

    expect(
      within(screen.getByTestId("wfo-strategy-select")).getByRole("combobox"),
    ).toHaveValue("EMA Cross");
    const source = screen.getByTestId("wfo-from-config-btn").getAttribute("title") ?? "";
    expect(source).toContain("180-day lookback");
    expect(source).toContain("costs off");
    expect(source).toContain("variation ema-fast");

    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    await waitFor(() => screen.getByTestId("wfo-results"));
    expect(mockedRun).toHaveBeenCalledWith(
      expect.objectContaining({
        strategy_id: "ema_cross",
        variation_id: "ema-fast",
        params: { ema_fast_period: 9, ema_slow_period: 21 },
        days: 180,
        include_costs: false,
      }),
    );
  });

  it("strips non-strategy store keys like days from Config params", async () => {
    mockedRun.mockResolvedValue(successResponse());
    mountPanel({
      selectedStrategy: "orb",
      params: {
        or_minutes: 45,
        days: 90,
        include_costs: true,
        start: "2026-01-01",
        timeframe: "5",
      },
      days: 180,
    });

    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    await waitFor(() => screen.getByTestId("wfo-results"));
    const request = mockedRun.mock.calls[0][0];
    expect(request.days).toBe(180);
    expect(request.params).toHaveProperty("or_minutes", 45);
    expect(request.params).not.toHaveProperty("days");
    expect(request.params).not.toHaveProperty("include_costs");
    expect(request.params).not.toHaveProperty("start");
    // timeframe is declared by the orb schema, so sanitizing keeps it.
    expect(request.params).toHaveProperty("timeframe", "5");
  });

  it("re-seeds every control from Config after local edits", async () => {
    mockedRun.mockResolvedValue(successResponse());
    mountPanel({
      selectedStrategy: "ema_cross",
      selectedVariation: "ema-fast",
      params: { ema_fast_period: 9 },
      days: 180,
      includeCosts: false,
      initialSymbols: ["NETWEB"],
    });

    await chooseStrategy("ORB Breakout");
    await fireEvent.input(symbolsInput(), { target: { value: "INFY" } });
    expect(
      within(screen.getByTestId("wfo-strategy-select")).getByRole("combobox"),
    ).toHaveValue("ORB Breakout");
    expect(symbolsInput()).toHaveValue("INFY");

    await fireEvent.click(screen.getByTestId("wfo-from-config-btn"));
    expect(
      within(screen.getByTestId("wfo-strategy-select")).getByRole("combobox"),
    ).toHaveValue("EMA Cross");
    expect(symbolsInput()).toHaveValue("NETWEB");
    expect(screen.getByTestId("wfo-from-config-btn").getAttribute("title")).toContain(
      "variation ema-fast",
    );

    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    await waitFor(() => screen.getByTestId("wfo-results"));
    expect(mockedRun).toHaveBeenCalledWith(
      expect.objectContaining({
        strategy_id: "ema_cross",
        variation_id: "ema-fast",
        params: { ema_fast_period: 9 },
        days: 180,
        include_costs: false,
        symbols: ["NETWEB"],
      }),
    );
  });

  it("follows Config symbols until the user edits them", async () => {
    const [symbols, setSymbols] = createSignal(["NETWEB"]);
    render(() => (
      <UIProvider>
        <WalkForwardPanel strategies={[ORB, EMA, SR]} initialSymbols={symbols()} />
      </UIProvider>
    ));

    expect(symbolsInput()).toHaveValue("NETWEB");
    setSymbols(["INFY", "SBILIFE"]);
    await waitFor(() => expect(symbolsInput()).toHaveValue("INFY, SBILIFE"));

    await fireEvent.input(symbolsInput(), { target: { value: "TATAPOWER" } });
    setSymbols(["HDFCBANK"]);
    await waitFor(() => expect(symbolsInput()).toHaveValue("TATAPOWER"));
  });

  it("follows live Config changes while open and flags the displayed run stale", async () => {
    const [days, setDays] = createSignal(DEFAULT_DAYS);
    mockedRun.mockResolvedValue(successResponse());
    render(() => (
      <UIProvider>
        <WalkForwardPanel
          strategies={[ORB, EMA, SR]}
          initialSymbols={["NETWEB"]}
          selectedStrategy="orb"
          params={{ or_minutes: 45 }}
          days={days()}
          includeCosts
        />
      </UIProvider>
    ));

    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    await screen.findByTestId("wfo-results");
    expect(screen.queryByTestId("wfo-stale-badge")).not.toBeInTheDocument();

    setDays(120);
    await waitFor(() =>
      expect(screen.getByTestId("wfo-from-config-btn").getAttribute("title")).toContain(
        "120-day lookback",
      ),
    );
    expect(screen.getByTestId("wfo-results")).toBeInTheDocument();
    expect(screen.getByTestId("wfo-stale-badge")).toBeInTheDocument();
  });

  it("flags the displayed run stale when the Config symbols change", async () => {
    const [symbols, setSymbols] = createSignal(["NETWEB"]);
    mockedRun.mockResolvedValue(successResponse());
    render(() => (
      <UIProvider>
        <WalkForwardPanel
          strategies={[ORB, EMA, SR]}
          initialSymbols={symbols()}
          selectedStrategy="orb"
          params={{ or_minutes: 45 }}
          days={DEFAULT_DAYS}
          includeCosts
        />
      </UIProvider>
    ));

    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    await screen.findByTestId("wfo-results");
    expect(screen.queryByTestId("wfo-stale-badge")).not.toBeInTheDocument();

    setSymbols(["INFY"]);
    await waitFor(() => expect(symbolsInput()).toHaveValue("INFY"));
    // The echoed run still traded NETWEB: it cannot look current for INFY.
    expect(screen.getByTestId("wfo-results")).toBeInTheDocument();
    expect(screen.getByTestId("wfo-stale-badge")).toBeInTheDocument();
  });
});

describe("WalkForwardPanel days cap", () => {
  it("never sends the 6-year Config default (2190d) to the 365d-capped WFO endpoint", async () => {
    mockedRun.mockResolvedValue(successResponse());
    mountPanel({ days: DEFAULT_DAYS });

    expect(screen.getByTestId("wfo-days-cap-label")).toHaveTextContent(
      "Walk-forward window capped at 365d",
    );

    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    await waitFor(() => expect(mockedRun).toHaveBeenCalledTimes(1));
    const request = mockedRun.mock.calls[0][0];
    expect(request.days).toBeGreaterThanOrEqual(1);
    expect(request.days).toBeLessThanOrEqual(365);
    expect(request.days).toBe(MAX_WFO_DAYS);
  });

  it("clamps standalone default and live Config days above 365", async () => {
    const [days, setDays] = createSignal(DEFAULT_DAYS);
    mockedRun.mockResolvedValue(successResponse());
    render(() => (
      <UIProvider>
        <WalkForwardPanel
          strategies={[ORB, EMA, SR]}
          initialSymbols={["NETWEB"]}
          days={days()}
        />
      </UIProvider>
    ));

    expect(screen.getByTestId("wfo-days-cap-label")).toBeInTheDocument();
    setDays(180);
    await waitFor(() =>
      expect(screen.queryByTestId("wfo-days-cap-label")).not.toBeInTheDocument(),
    );
    setDays(DEFAULT_DAYS);
    await waitFor(() =>
      expect(screen.getByTestId("wfo-days-cap-label")).toBeInTheDocument(),
    );

    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    await waitFor(() => expect(mockedRun).toHaveBeenCalledTimes(1));
    expect(mockedRun.mock.calls[0][0].days).toBe(MAX_WFO_DAYS);
  });
});

describe("WalkForwardPanel run attribution", () => {
  it("labels the train score in-sample and shows chosen params per window", async () => {
    mockedRun.mockResolvedValue(
      successResponse({
        per_symbol: {
          NETWEB: {
            windows: [
              windowRow(0, { chosen_params: { or_minutes: 45, sl_pct: 1.5 } }),
            ],
            oos_trades: [],
            oos_trade_count: 0,
            total_oos_net_pnl: 1500,
            oos_gross_pnl: 1800,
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
    const rowTitle = row.getAttribute("title") ?? "";
    expect(rowTitle).toContain("In-sample: 2,500");
    expect(rowTitle).toContain("or_minutes=45 · sl_pct=1.5");
  });

  it("renders the response config echo without a stale badge for a matching run", async () => {
    mockedRun.mockResolvedValue(successResponse());
    mountPanel({ initialSymbols: ["NETWEB"] });
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    const config = await screen.findByTestId("wfo-run-config-line");
    expect(config).toHaveTextContent("365-day lookback");
    expect(config).toHaveTextContent("costs on");
    expect(screen.queryByTestId("wfo-stale-badge")).not.toBeInTheDocument();
  });

  it("marks the response config stale when it differs from the form", async () => {
    const base = successResponse();
    mockedRun.mockResolvedValue(
      successResponse({ config: { ...base.config, days: 30 } }),
    );
    mountPanel();
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));

    const config = await screen.findByTestId("wfo-run-config-line");
    expect(config).toHaveTextContent("30-day lookback");
    expect(screen.getByTestId("wfo-stale-badge")).toBeInTheDocument();
  });

  it("clears the displayed result when a control changes", async () => {
    mockedRun.mockResolvedValue(successResponse());
    mountPanel();
    await fireEvent.click(screen.getByTestId("wfo-run-btn"));
    await screen.findByTestId("wfo-results");

    await setNumber("wfo-train-input", "12");
    await waitFor(() =>
      expect(screen.queryByTestId("wfo-results")).not.toBeInTheDocument(),
    );
  });
});
