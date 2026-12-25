// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { batch, createSignal } from "solid-js";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { BacktestConfig, paramsRestScrollTop } from "./BacktestConfig";
import type { Strategy, StrategyVariation } from "../../types/backtest";
import { DEFAULT_DAYS, MAX_BACKTEST_DAYS } from "../../state/backtest";
import { getStrategyDefaults } from "../../config/backtestDefaults";
import { __resetPatternStrategiesStoreForTests } from "../../state/patternStrategies";
import "@testing-library/jest-dom/vitest";

vi.mock("../../api/userConfigs", () => ({
  getUserConfig: vi.fn(async () => ({
    scope: "backtest.pattern_strategies",
    version: 1,
    saved: false,
    updated_at: null,
    config: { v: 1, strategies: [] },
  })),
  putUserConfig: vi.fn(async (_scope: string, config: unknown) => ({
    scope: "backtest.pattern_strategies",
    version: 1,
    saved: true,
    updated_at: "2026-12-18T00:00:00+00:00",
    config,
  })),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// happy-dom has no layout, so the scrollport metrics are stubbed per element.
// The component reads them through HTMLElement.prototype getters.
type ScrollDims = { scrollHeight: number; clientHeight: number; scrollTop: number };
let scrollDims = new WeakMap<Element, ScrollDims>();
const originalDims = new Map<string, PropertyDescriptor | undefined>();

function stubScrollMetrics() {
  scrollDims = new WeakMap();
  for (const key of ["scrollHeight", "clientHeight", "scrollTop"] as const) {
    originalDims.set(key, Object.getOwnPropertyDescriptor(HTMLElement.prototype, key));
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      get() {
        return scrollDims.get(this)?.[key] ?? 0;
      },
      set(value: number) {
        const dims = scrollDims.get(this);
        if (dims) dims[key] = value;
      },
    });
  }
}

function restoreScrollMetrics() {
  for (const key of ["scrollHeight", "clientHeight", "scrollTop"] as const) {
    const original = originalDims.get(key);
    if (original) Object.defineProperty(HTMLElement.prototype, key, original);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key];
  }
  originalDims.clear();
}

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

function mockStrategy(overrides: Partial<Strategy> = {}): Strategy {
  return {
    id: "strategy-1",
    name: "ORB",
    params: [
      { key: "sl_pct", label: "SL %", type: "number", default: 1, min: 0.1, max: 10, step: 0.1 },
      { key: "tp_pct", label: "TP %", type: "number", default: 2, min: 0.1, max: 20, step: 0.1 },
    ],
    ...overrides,
  };
}

function mockVariation(overrides: Partial<StrategyVariation> = {}): StrategyVariation {
  return {
    id: "var-1",
    name: "ORB Base",
    strategy_type: "ORB",
    is_template: true,
    description: "Original ORB strategy",
    ...overrides,
  };
}

function defaultProps(overrides: Partial<BacktestConfigProps> = {}): BacktestConfigProps {
  return {
    strategies: [mockStrategy()],
    variations: [mockVariation()],
    selectedStrategy: "",
    selectedVariation: null,
    params: {},
    selectedSymbols: [],
    days: DEFAULT_DAYS,
    includeCosts: false,
    isRunning: false,
    saveToHistory: false,
    onStrategyChange: vi.fn(),
    onVariationChange: vi.fn(),
    onParamChange: vi.fn(),
    onDaysChange: vi.fn(),
    onIncludeCostsChange: vi.fn(),
    onSaveToHistoryChange: vi.fn(),
    onSymbolsChange: vi.fn(),
    onReset: vi.fn(),
    onRun: vi.fn(),
    onRunAndSave: vi.fn(),
    ...overrides,
  };
}

// Measured geometry of the orb params at 1600×1000: first row 30.4px below the
// scrollport top, 48.4px rows on a 56.4px pitch. The last row ends at 248px.
const ORB_ROWS = [30.4, 86.8, 143.2, 199.6].map((top) => ({ top, height: 48.4 }));

describe("paramsRestScrollTop", () => {
  it("finishes a mostly-visible row without clipping the first row", () => {
    // 228px viewport, resting 8px in (the heading's own snap position):
    // the last row is 12px short of the viewport bottom. 22.4 clears the
    // heading and still leaves the first row fully visible.
    expect(
      paramsRestScrollTop({
        viewportHeight: 228,
        scrollTop: 8,
        rows: ORB_ROWS,
        headingBottom: 22.4,
      }),
    ).toBeCloseTo(22.4);
  });

  it("keeps the first row's top edge in view (target capped at rows[0].top)", () => {
    // 120px viewport cuts the second row; shifting 15.2px keeps row 1 whole.
    expect(
      paramsRestScrollTop({
        viewportHeight: 120,
        scrollTop: 0,
        rows: ORB_ROWS,
        headingBottom: 0,
      }),
    ).toBeCloseTo(15.2);
  });

  it("leaves a sliver row alone when finishing it would clip the first row", () => {
    // 210px viewport: the last row is 38.4px short, more than the 30.4px
    // first-row allowance, so the sliver stays as the "more below" hint.
    expect(
      paramsRestScrollTop({
        viewportHeight: 210,
        scrollTop: 8,
        rows: ORB_ROWS,
        headingBottom: 22.4,
      }),
    ).toBeNull();
    // 192px viewport cuts only 0.4px of the last row.
    expect(
      paramsRestScrollTop({
        viewportHeight: 192,
        scrollTop: 8,
        rows: ORB_ROWS,
        headingBottom: 22.4,
      }),
    ).toBeNull();
  });

  it("does nothing when the bottom edge is already in a gap or at the end", () => {
    expect(
      paramsRestScrollTop({
        viewportHeight: 300,
        scrollTop: 0,
        rows: ORB_ROWS,
        headingBottom: 22.4,
      }),
    ).toBeNull();
  });

  it("clears the heading even when the cut is tiny", () => {
    expect(
      paramsRestScrollTop({
        viewportHeight: 236,
        scrollTop: 8,
        rows: ORB_ROWS,
        headingBottom: 22.4,
      }),
    ).toBeCloseTo(22.4);
  });

  it("ignores unmeasurable rows and empty lists", () => {
    expect(
      paramsRestScrollTop({
        viewportHeight: 228,
        scrollTop: 0,
        rows: [{ top: 0, height: 0 }],
        headingBottom: 0,
      }),
    ).toBeNull();
    expect(
      paramsRestScrollTop({ viewportHeight: 228, scrollTop: 0, rows: [], headingBottom: 0 }),
    ).toBeNull();
  });
});

describe("BacktestConfig", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetPatternStrategiesStoreForTests();
  });

  it("marks the params heading and every param row for viewport alignment", () => {
    render(() => <BacktestConfig
        {...defaultProps({ selectedStrategy: "orb", selectedVariation: "var-1" })}
      />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("param-sl_pct").closest("[data-param-row]")).toHaveAttribute(
      "data-param-row",
      "sl_pct",
    );
    expect(screen.getByTestId("param-enable_shorts").closest("[data-param-row]")).toHaveAttribute(
      "data-param-row",
      "enable_shorts",
    );
  });

  it("renders the saved pattern-combo panel and opens the strategy builder for pattern_trade", async () => {
    const strategy = mockStrategy({
      id: "pattern_trade",
      name: "Pattern Backtest",
      description: "Daily chart-pattern breakouts",
    });
    const params = {
      pattern_id: "bear_flag",
      pattern_rules: JSON.stringify([
        { pattern_id: "bear_flag", status: "any", min_confidence: 0 },
        { pattern_id: "head_shoulders", status: "any", min_confidence: 0 },
      ]),
      match_mode: "any",
      signal_status: "any",
      side: "auto",
      holding_bars: 1,
      stop_loss_pct: 0,
      take_profit_pct: 0,
      trade_size: 100,
      pattern_strategy_id: "combo-1",
      pattern_strategy_name: "Bear Flag Day Short",
    };
    render(() => <BacktestConfig
        {...defaultProps({
          selectedStrategy: "pattern_trade",
          selectedVariation: null,
          strategies: [strategy],
          variations: [],
          params,
        })}
      />,
      { wrapper: Wrapper },
    );
    // The pattern editor is a lazy non-default surface: await its chunk.
    expect(await screen.findByTestId("pattern-strategy-panel")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("pattern-strategy-current-card")).toHaveTextContent(
        "Bear Flag Day Short",
      ),
    );
    expect(screen.getByTestId("config-pattern-chip-bear_flag")).toHaveTextContent("Bear Flag");
    expect(screen.getByTestId("config-pattern-chip-head_shoulders")).toHaveTextContent(
      "Head & Shoulders",
    );
    // Generic backend schema widgets (single-pattern select, raw JSON) are replaced.
    expect(screen.queryByTestId("param-pattern_id")).not.toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("open-pattern-strategy-builder"));
    expect(await screen.findByTestId("pattern-strategy-builder")).toBeInTheDocument();
    expect(screen.getByTestId("pattern-strategy-name-input")).toHaveValue("Bear Flag Day Short");
  });

  it("renders SymbolChips with selected symbols (single MultiSelect representation at ≤5 — D08)", () => {
    render(() => <BacktestConfig {...defaultProps({ selectedSymbols: ["TCS", "INFY"] })} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("symbol-multiselect")).toBeInTheDocument();
    expect(screen.queryByTestId("chip-TCS")).not.toBeInTheDocument();
    expect(screen.queryByTestId("chip-INFY")).not.toBeInTheDocument();
  });

  it("renders param inputs from generated schema for orb, not runtime strategy params", async () => {
    const strategy = mockStrategy({
      id: "orb",
      name: "ORB",
      params: [
        { key: "runtime_only_param", label: "Runtime Only", type: "number", default: 1 },
        { key: "tp_pct", label: "TP %", type: "number", default: 2 },
      ],
    });
    render(() => <BacktestConfig
        {...defaultProps({
          selectedStrategy: "orb",
          selectedVariation: "var-1",
          strategies: [strategy],
          variations: [mockVariation({ strategy_type: "orb" })],
        })}
      />,
      { wrapper: Wrapper },
    );
    // Generated orb schema keys + defaults (or_minutes 45, sl_pct 1.0, …).
    expect(within(screen.getByTestId("param-or_minutes")).getByRole("spinbutton")).toHaveValue(45);
    expect(screen.getByTestId("param-sl_pct")).toBeInTheDocument();
    expect(screen.getByTestId("param-take_profit_pct")).toBeInTheDocument();
    expect(screen.getByTestId("param-enable_shorts")).not.toBeChecked();
    expect(screen.getByTestId("param-breakout_buffer_pct")).toBeInTheDocument();
    // Sizing/holding params are one disclosure away, not one row each.
    await fireEvent.click(screen.getByTestId("advanced-params-btn"));
    expect(await screen.findByTestId("param-trade_size")).toBeInTheDocument();
    expect(screen.getByTestId("param-cooldown_bars")).toBeInTheDocument();
    // Runtime fetchStrategies payload no longer drives the widgets.
    expect(screen.queryByTestId("param-runtime_only_param")).not.toBeInTheDocument();
    expect(screen.queryByTestId("param-tp_pct")).not.toBeInTheDocument();
    // Timeframe is a schema select whose minute values read as durations.
    const timeframe = within(screen.getByTestId("param-timeframe")).getByRole("combobox");
    expect(timeframe).toHaveTextContent("5");
    fireEvent.focus(timeframe);
    await waitFor(() => {
      expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
        "1m",
        "5m",
        "15m",
      ]);
    });
  });

  // Density: booleans collapse into one 20px chip row instead of a row each.
  it("renders boolean params as one chip row", () => {
    render(() => <BacktestConfig
        {...defaultProps({
          selectedStrategy: "orb",
          selectedVariation: "var-1",
          strategies: [mockStrategy({ id: "orb", name: "ORB" })],
          variations: [mockVariation({ strategy_type: "orb" })],
        })}
      />,
      { wrapper: Wrapper },
    );
    const row = screen.getByTestId("boolean-params-row");
    expect(row).toHaveClass("flex", "flex-wrap", "items-center");
    expect(within(row).getByTestId("param-enable_shorts")).not.toBeChecked();
  });

  it("gives a multi-boolean group one roving tab stop", async () => {
    render(() => <BacktestConfig
        {...defaultProps({
          selectedStrategy: "52w_chaser",
          selectedVariation: null,
          strategies: [mockStrategy({ id: "52w_chaser", name: "52W Chaser" })],
          variations: [],
        })}
      />,
      { wrapper: Wrapper },
    );
    const row = screen.getByTestId("boolean-params-row");
    const chips = Array.from(row.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]'));
    expect(chips.length).toBeGreaterThan(1);
    await waitFor(() => {
      expect(chips[0]).toHaveAttribute("tabindex", "0");
      expect(chips[1]).toHaveAttribute("tabindex", "-1");
    });
    chips[0].focus();
    await fireEvent.keyDown(chips[0], { key: "ArrowRight" });
    expect(chips[1]).toHaveAttribute("tabindex", "0");
    expect(chips[0]).toHaveAttribute("tabindex", "-1");
    expect(document.activeElement).toBe(chips[1]);
  });

  it("renders a single Advanced trigger instead of nested buttons", () => {
    render(() => <BacktestConfig
        {...defaultProps({
          selectedStrategy: "orb",
          selectedVariation: "var-1",
          strategies: [mockStrategy({ id: "orb", name: "ORB" })],
          variations: [mockVariation({ strategy_type: "orb" })],
        })}
      />,
      { wrapper: Wrapper },
    );
    const trigger = screen.getByTestId("advanced-params-btn");
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.closest("button")).toBe(trigger);
  });

  it("gives the days field room for four digits plus its unit", () => {
    render(() => <BacktestConfig {...defaultProps()} />, { wrapper: Wrapper });
    expect(screen.getByTestId("days-input")).toHaveStyle({ width: "80px" });
  });

  it("renders orb schema inputs when strategies fetch failed (strategies empty)", () => {
    render(() => <BacktestConfig
        {...defaultProps({
          strategies: [],
          variations: [],
          selectedStrategy: "orb",
          selectedVariation: null,
        })}
      />,
      { wrapper: Wrapper },
    );
    // Strategy select has no options to show, and rendering does not crash.
    // (Scoped: the timeframe param select legitimately carries its own options.)
    expect(within(screen.getByTestId("variation-select")).queryAllByRole("option")).toHaveLength(0);
    // Schema inputs render independent of the (failed) strategies fetch.
    expect(within(screen.getByTestId("param-or_minutes")).getByRole("spinbutton")).toHaveValue(45);
    expect(screen.getByTestId("param-sl_pct")).toBeInTheDocument();
    expect(screen.getByTestId("param-timeframe")).toBeInTheDocument();
    expect(screen.queryByText("Select a strategy to configure parameters")).not.toBeInTheDocument();
    expect(screen.queryByText("No parameters for this strategy")).not.toBeInTheDocument();
  });

  it("renders no param inputs for a strategy with an empty generated schema (week42)", () => {
    const strategy = mockStrategy({
      id: "accum_breakout",
      params: [{ key: "runtime_only_param", label: "Runtime Only", type: "number", default: 1 }],
    });
    render(() => <BacktestConfig
        {...defaultProps({
          selectedStrategy: "accum_breakout",
          selectedVariation: "var-1",
          strategies: [strategy],
          variations: [mockVariation({ strategy_type: "accum_breakout" })],
        })}
      />,
      { wrapper: Wrapper },
    );
    // A strategy IS selected — the empty-schema wording, not the select prompt.
    expect(screen.getByText("No parameters for this strategy")).toBeInTheDocument();
    expect(screen.queryByText("Select a strategy to configure parameters")).not.toBeInTheDocument();
    expect(screen.queryByTestId("param-runtime_only_param")).not.toBeInTheDocument();
  });

  it("shows select-a-strategy text when no strategy is selected", () => {
    render(() => <BacktestConfig {...defaultProps({ selectedStrategy: "", selectedVariation: null })} />, { wrapper: Wrapper });
    expect(screen.getByText("Select a strategy to configure parameters")).toBeInTheDocument();
    expect(screen.queryByText("No parameters for this strategy")).not.toBeInTheDocument();
  });

  it("displays days input with correct value", () => {
    render(() => <BacktestConfig {...defaultProps({ days: 60 })} />, { wrapper: Wrapper });
    expect(within(screen.getByTestId("days-input")).getByRole("spinbutton")).toHaveValue(60);
  });

  it("empty days input falls back to DEFAULT_DAYS; bounds allow 30..2190", async () => {
    expect(DEFAULT_DAYS).toBe(2190);
    expect(MAX_BACKTEST_DAYS).toBe(2190);
    const onDaysChange = vi.fn();
    render(() => <BacktestConfig {...defaultProps({ days: DEFAULT_DAYS, onDaysChange })} />, {
      wrapper: Wrapper,
    });
    const input = within(screen.getByTestId("days-input")).getByRole("spinbutton");
    expect(input).toHaveAttribute("min", "30");
    expect(input).toHaveAttribute("max", "2190");
    await fireEvent.input(input, { target: { value: "730" } });
    expect(onDaysChange).toHaveBeenCalledWith(730);
    await fireEvent.input(input, { target: { value: "" } });
    expect(onDaysChange).toHaveBeenCalledWith(DEFAULT_DAYS);
  });

  it("warns inline when Stop Loss is not below Take Profit", () => {
    render(
      () => (
        <BacktestConfig
          {...defaultProps({
            selectedStrategy: "orb",
            selectedVariation: "var-1",
            params: { sl_pct: 2, take_profit_pct: 1, risk_reward: "custom" },
          })}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("sl-tp-error")).toHaveTextContent("SL must be < TP");
  });

  it("hides the SL/TP warning when Stop Loss is below Take Profit", () => {
    render(
      () => (
        <BacktestConfig
          {...defaultProps({
            selectedStrategy: "orb",
            selectedVariation: "var-1",
            params: { sl_pct: 1, take_profit_pct: 2, risk_reward: "custom" },
          })}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.queryByTestId("sl-tp-error")).not.toBeInTheDocument();
  });

  it("hides the include_costs param for ema_cross (top-level checkbox is sole control)", () => {
    const strategy = mockStrategy({
      id: "ema_cross",
      name: "EMA Cross",
      params: [
        { key: "runtime_only_param", label: "Runtime Only", type: "number", default: 1 },
        { key: "include_costs", label: "Include Costs", type: "boolean", default: true },
      ],
    });
    render(() => <BacktestConfig
        {...defaultProps({
          selectedStrategy: "ema_cross",
          selectedVariation: "var-1",
          strategies: [strategy],
          variations: [mockVariation({ strategy_type: "ema_cross" })],
          params: { ema_fast_period: 9, include_costs: true, stop_loss_pct: 0.5 },
          includeCosts: true,
        })}
      />,
      { wrapper: Wrapper },
    );
    // Schema has ema_cross include_costs, but the F12 filter hides it.
    expect(screen.queryByTestId("param-include_costs")).not.toBeInTheDocument();
    // Generated ema_cross schema drives the remaining widgets.
    expect(screen.getByTestId("param-ema_fast_period")).toBeInTheDocument();
    expect(within(screen.getByTestId("param-ema_slow_period")).getByRole("spinbutton")).toHaveValue(21);
    expect(screen.getByTestId("param-stop_loss_pct")).toBeInTheDocument();
    expect(screen.queryByTestId("param-runtime_only_param")).not.toBeInTheDocument();
    expect(screen.getByTestId("include-costs-checkbox")).toBeInTheDocument();
    expect(screen.getByTestId("include-costs-checkbox")).toBeChecked();
  });

  it("renders include costs checkbox and reflects prop", () => {
    render(() => <BacktestConfig {...defaultProps({ includeCosts: true })} />, { wrapper: Wrapper });
    expect(screen.getByTestId("include-costs-checkbox")).toBeChecked();
  });

  it("run button disabled when isRunning true", () => {
    render(() => <BacktestConfig {...defaultProps({ isRunning: true })} />, { wrapper: Wrapper });
    expect(screen.getByTestId("run-backtest-btn")).toBeDisabled();
  });

  it("run button shows spinner and 'Running…' text while isRunning (D09 residual)", () => {
    render(() => <BacktestConfig {...defaultProps({ isRunning: true, selectedSymbols: ["TCS"] })} />, {
      wrapper: Wrapper,
    });
    const run = screen.getByTestId("run-backtest-btn");
    expect(run).toBeDisabled();
    expect(run).toHaveTextContent("Running…");
    expect(run.querySelector(".animate-spin")).not.toBeNull();
    expect(run).toHaveAttribute("data-loading", "true");
  });

  it("run button disabled when no symbols selected", () => {
    render(() => <BacktestConfig {...defaultProps({ selectedSymbols: [] })} />, { wrapper: Wrapper });
    expect(screen.getByTestId("run-backtest-btn")).toBeDisabled();
  });

  it("run button enabled when not running and symbols selected", () => {
    render(() => <BacktestConfig {...defaultProps({ isRunning: false, selectedSymbols: ["TCS"] })} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("run-backtest-btn")).not.toBeDisabled();
  });

  it("clicking run button calls onRun", async () => {
    const onRun = vi.fn();
    render(() => <BacktestConfig {...defaultProps({ onRun, selectedSymbols: ["TCS"] })} />, {
      wrapper: Wrapper,
    });
    await fireEvent.click(screen.getByTestId("run-backtest-btn"));
    expect(onRun).toHaveBeenCalled();
  });

  it("run menu button opens menu with correct items", async () => {
    render(() => <BacktestConfig {...defaultProps({ selectedSymbols: ["TCS"] })} />, {
      wrapper: Wrapper,
    });
    const menuBtn = screen.getByTestId("run-menu-btn");
    await fireEvent.click(menuBtn);
    await waitFor(() => {
      expect(screen.getByTestId("menu-run-save")).toBeInTheDocument();
    });
    expect(screen.getByTestId("save-history-chip")).toBeInTheDocument();
    expect(screen.getByTestId("reset-btn")).toBeInTheDocument();
  });

  // R38 closure: trigger is ui Menu's (fixed) MenuTarget — disclosure ARIA must
  // land on the rendered <button data-testid=run-menu-btn> itself, pre-open and
  // flipped on open, with aria-controls resolving to the dropdown element.
  it("run menu trigger carries disclosure aria and flips expanded on open (R38)", async () => {
    render(() => <BacktestConfig {...defaultProps({ selectedSymbols: ["TCS"] })} />, {
      wrapper: Wrapper,
    });
    const menuBtn = screen.getByTestId("run-menu-btn");
    expect(menuBtn.tagName).toBe("BUTTON");
    expect(menuBtn).toHaveAttribute("aria-haspopup", "menu");
    expect(menuBtn).toHaveAttribute("aria-expanded", "false");
    const controlsId = menuBtn.getAttribute("aria-controls");
    expect(controlsId).toBeTruthy();

    await fireEvent.click(menuBtn);
    await waitFor(() => {
      expect(screen.getByTestId("menu-run-save")).toBeInTheDocument();
      expect(menuBtn).toHaveAttribute("aria-expanded", "true");
    });
    expect(document.getElementById(controlsId!)).not.toBeNull();
  });

  it("selecting 'Run & Save to History' calls onSaveToHistoryChange and onRunAndSave", async () => {
    const onRunAndSave = vi.fn();
    const onSaveToHistoryChange = vi.fn();
    render(() => <BacktestConfig
        {...defaultProps({ onRunAndSave, onSaveToHistoryChange, selectedSymbols: ["TCS"] })}
      />,
      { wrapper: Wrapper },
    );
    await fireEvent.click(screen.getByTestId("run-menu-btn"));
    const menuItem = await screen.findByTestId("menu-run-save");
    menuItem.click();
    expect(onSaveToHistoryChange).toHaveBeenCalledWith(true);
    expect(onRunAndSave).toHaveBeenCalled();
  });

  it("clicking the clear-configuration icon calls onReset", async () => {
    const onReset = vi.fn();
    render(() => <BacktestConfig {...defaultProps({ onReset, selectedSymbols: ["TCS"] })} />, {
      wrapper: Wrapper,
    });
    await fireEvent.click(screen.getByTestId("reset-btn"));
    expect(onReset).toHaveBeenCalled();
  });

  it("no longer owns Ctrl+Enter; the shortcut lives in the toolbar", () => {
    const onRun = vi.fn();
    render(() => <BacktestConfig {...defaultProps({ onRun, selectedSymbols: ["TCS"], isRunning: false })} />,
      { wrapper: Wrapper },
    );
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true }));
    expect(onRun).not.toHaveBeenCalled();
  });

  it("advertises the Run shortcut on the Run button and menu item", async () => {
    render(() => <BacktestConfig {...defaultProps({ selectedSymbols: ["TCS"] })} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("run-backtest-btn")).toHaveAttribute(
      "aria-keyshortcuts",
      "Control+Enter Meta+Enter",
    );
    await fireEvent.click(screen.getByTestId("run-menu-btn"));
    expect(await screen.findByTestId("menu-run-save")).toHaveAttribute(
      "aria-keyshortcuts",
      "Control+Enter Meta+Enter",
    );
  });

  it("wraps the pinned footer row and gives Run full width at narrow viewports", () => {
    render(() => <BacktestConfig {...defaultProps({ selectedSymbols: ["TCS"] })} />, {
      wrapper: Wrapper,
    });
    const run = screen.getByTestId("run-backtest-btn");
    const footer = screen.getByTestId("config-pinned-footer");
    expect(footer).toHaveClass("py-1", "px-2");
    // 28px run split (primary + menu) and a 24px reset icon.
    expect(run).toHaveStyle({ height: "28px" });
    expect(screen.getByTestId("run-menu-btn")).toHaveStyle({ height: "28px" });
    expect(screen.getByTestId("reset-btn")).toBeInTheDocument();
    expect(screen.getByTestId("include-costs-checkbox")).toHaveAttribute("role", "checkbox");
  });

  // Pinned layout: Strategy+Symbols and Days+Include+Run are shrink-0 bands
  // outside the params scroller, so neither end can scroll or clip away
  // when post-run panels squeeze the Config panel (the old single grid
  // buried Days/Run below the fold behind the panel's Scroll cue).
  it("groups the form into Universe / Window / Parameters / Risk sections", () => {
    render(() => <BacktestConfig
        {...defaultProps({
          selectedStrategy: "orb",
          selectedVariation: "var-1",
          strategies: [mockStrategy({ id: "orb", name: "ORB" })],
          variations: [mockVariation({ strategy_type: "orb" })],
          selectedSymbols: ["TCS"],
        })}
      />,
      { wrapper: Wrapper },
    );
    const root = screen.getByTestId("strategy-config");
    expect(root).toHaveClass("flex", "h-full", "min-h-0", "flex-col");

    const scroll = screen.getByTestId("config-params-scroll");
    expect(scroll).toHaveClass("@container", "flex-1", "min-h-0", "overflow-auto", "px-2");
    expect(scroll.contains(screen.getByTestId("days-input"))).toBe(true);
    // The old standalone heading + gradient cue are gone; Parameters is now a
    // section label alongside Universe / Window / Risk.
    expect(
      within(screen.getByTestId("config-section-parameters")).getByText("Parameters"),
    ).toBeInTheDocument();
    expect(screen.queryByTestId("config-params-fade")).not.toBeInTheDocument();

    expect(screen.getByTestId("config-section-universe")).toContainElement(
      screen.getByTestId("variation-select"),
    );
    expect(screen.getByTestId("config-section-universe")).toContainElement(
      screen.getByTestId("symbol-multiselect"),
    );
    expect(screen.getByTestId("config-section-window")).toContainElement(
      screen.getByTestId("days-input"),
    );
    expect(screen.getByTestId("config-section-parameters")).toContainElement(
      screen.getByTestId("param-or_minutes"),
    );
    expect(screen.getByTestId("config-section-risk")).toContainElement(
      screen.getByTestId("include-costs-checkbox"),
    );

    // Responsive 2-column grid once the rail reaches 400px, one below.
    const grid = screen.getByTestId("param-or_minutes").closest(".grid");
    expect(grid).toHaveClass("grid-cols-1", "@min-[400px]:grid-cols-2", "gap-1");

    // The select input clips at narrow rail widths, so the value ellipsizes
    // and the field exposes the full label on hover.
    expect(screen.getByTestId("variation-select")).toHaveClass("[&_input]:text-ellipsis");
    expect(screen.getByTestId("variation-select").closest("[title]")).toHaveAttribute("title", "ORB Base (orb)");

    const footer = screen.getByTestId("config-pinned-footer");
    expect(footer).toHaveClass("shrink-0", "border-t", "bg-fin-surface", "px-2", "py-1");
    expect(footer.contains(screen.getByTestId("run-backtest-btn"))).toBe(true);
    expect(footer.contains(screen.getByTestId("run-menu-btn"))).toBe(true);
    expect(footer.contains(screen.getByTestId("reset-btn"))).toBe(true);
  });

  it("resolves short ids and legacy UUIDs to the UUID-backed option while keeping option values", async () => {
    const variation = mockVariation({ id: "var-1", internal_id: 7, strategy_type: "orb" });
    for (const selectedVariation of ["7", "var-1"]) {
      const onVariationChange = vi.fn();
      const { unmount } = render(() => <BacktestConfig
        {...defaultProps({
          selectedStrategy: "orb",
          selectedVariation,
          strategies: [mockStrategy({ id: "orb", name: "ORB" })],
          variations: [variation],
          onVariationChange,
        })}
      />, { wrapper: Wrapper });

      const combo = within(screen.getByTestId("variation-select")).getByRole("combobox");
      expect(combo).toHaveValue("ORB Base (orb)");
      fireEvent.click(combo);
      const option = await screen.findByRole("option", { name: "ORB Base (orb)" });
      expect(option).toHaveAttribute("aria-selected", "true");
      fireEvent.mouseDown(option);
      expect(onVariationChange).toHaveBeenCalledWith("var-1");
      unmount();
    }
  });

  it("labels an unavailable persisted short id from the variation registry", () => {
    render(() => <BacktestConfig
      {...defaultProps({
        selectedStrategy: "",
        selectedVariation: "7",
        variations: [mockVariation({ id: "var-1", internal_id: 7, strategy_type: "unsupported" })],
      })}
    />, { wrapper: Wrapper });
    expect(screen.getByTestId("variation-select").closest("[title]"))
      .toHaveAttribute("title", "ORB Base (unavailable)");
  });

  it("keeps the Config tab budget at 12 stops before Run", async () => {
    render(() => <BacktestConfig
        {...defaultProps({
          selectedStrategy: "orb",
          selectedVariation: "var-1",
          strategies: [mockStrategy({ id: "orb", name: "ORB" })],
          variations: [mockVariation({ strategy_type: "orb" })],
          selectedSymbols: ["TCS", "INFY"],
        })}
      />,
      { wrapper: Wrapper },
    );
    const root = screen.getByTestId("strategy-config");
    const tabbables = () =>
      Array.from(
        root.querySelectorAll<HTMLElement>(
          'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter(
        (el) =>
          !el.hasAttribute("disabled") &&
          el.getAttribute("aria-hidden") !== "true" &&
          !el.closest("[inert]") &&
          el.tabIndex >= 0,
      );
    await waitFor(() => {
      const stops = tabbables();
      const runIndex = stops.findIndex((el) => el.getAttribute("data-testid") === "run-backtest-btn");
      expect(runIndex).toBeGreaterThan(0);
      expect(runIndex).toBeLessThanOrEqual(12);
    });
  });

  it("hides only the run actions when hideRunActions is set", () => {
    render(() => <BacktestConfig
        {...defaultProps({ hideRunActions: true, selectedSymbols: ["TCS"] })}
      />,
      { wrapper: Wrapper },
    );
    expect(screen.queryByTestId("config-pinned-footer")).not.toBeInTheDocument();
    expect(screen.queryByTestId("run-backtest-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("run-menu-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("reset-btn")).not.toBeInTheDocument();
    // Days and Costs stay editable in their sections.
    expect(within(screen.getByTestId("days-input")).getByRole("spinbutton")).toBeEnabled();
    expect(screen.getByTestId("include-costs-checkbox")).toBeEnabled();
  });

  // The params middle is the only scrollport: the fade and the conditional
  // region role must follow both scrolling and content changes. happy-dom has
  // no layout, so metrics are stubbed.
  describe("params scroll lifecycle", () => {
    beforeEach(() => {
      stubScrollMetrics();
    });
    afterEach(() => {
      restoreScrollMetrics();
    });

    it("marks the scrollport as a keyboard region only while it overflows", async () => {
      render(() => <BacktestConfig {...defaultProps({ selectedStrategy: "orb" })} />, {
        wrapper: Wrapper,
      });
      const scroll = screen.getByTestId("config-params-scroll");
      scrollDims.set(scroll, { scrollHeight: 600, clientHeight: 200, scrollTop: 0 });
      window.dispatchEvent(new Event("resize"));

      await waitFor(() => expect(scroll).toHaveAttribute("role", "region"));
      expect(scroll).toHaveAttribute("tabindex", "0");
      expect(scroll).toHaveAttribute("aria-label", "Backtest parameters — scroll for more");
    });

    it("re-measures when a strategy switch changes the params content", async () => {
      const [selected, setSelected] = createSignal("orb");
      render(
        () => (
          <BacktestConfig
            {...defaultProps({
              selectedStrategy: selected(),
              strategies: [mockStrategy({ id: "orb" }), mockStrategy({ id: "accum_breakout" })],
            })}
          />
        ),
        { wrapper: Wrapper },
      );
      const scroll = screen.getByTestId("config-params-scroll");
      scrollDims.set(scroll, { scrollHeight: 600, clientHeight: 200, scrollTop: 0 });
      window.dispatchEvent(new Event("resize"));
      await waitFor(() => expect(scroll).toHaveAttribute("role", "region"));

      // The scrollport keeps its box; only the content shrinks. The mutation
      // observer is what notices, so the region state cannot go stale.
      scrollDims.set(scroll, { scrollHeight: 200, clientHeight: 200, scrollTop: 0 });
      setSelected("accum_breakout");

      await waitFor(() => {
        expect(scroll).not.toHaveAttribute("role");
        expect(scroll).not.toHaveAttribute("tabindex");
      });
      expect(screen.getByText("No parameters for this strategy")).toBeInTheDocument();
    });
  });

  describe("risk:reward and capital", () => {
    const orb = () => mockStrategy({ id: "orb", name: "ORB" });
    const orbVariation = () => mockVariation({ strategy_type: "orb" });

    it("defaults to 1:2 with derived TP, capital 100000 and share quantity visible", async () => {
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "orb",
            selectedVariation: "var-1",
            strategies: [orb()],
            variations: [orbVariation()],
            params: { sl_pct: 1.0, take_profit_pct: 1.2, trade_size: 100 },
          })}
        />,
        { wrapper: Wrapper },
      );
      expect(screen.getByTestId("risk-reward-preset-1-2")).toHaveAttribute("aria-checked", "true");
      expect(screen.getByTestId("derived-tp-hint")).toHaveTextContent("TP 2%");
      const tpRow = screen.getByTestId("param-take_profit_pct").closest("[data-param-row]");
      expect(tpRow).toHaveAttribute("hidden");
      expect(tpRow).toHaveAttribute("aria-hidden", "true");
      expect(screen.getByTestId("param-take_profit_pct").closest("[inert]")).not.toBeNull();
      expect(within(screen.getByTestId("capital-input")).getByRole("spinbutton")).toHaveValue(100000);
      expect(screen.getByTestId("trade-size-display")).toHaveTextContent("Qty 100 shares");
      // The editable share count remains one disclosure away in Advanced.
      await fireEvent.click(screen.getByTestId("advanced-params-btn"));
      expect(await screen.findByTestId("param-trade_size")).toBeInTheDocument();
    });

    it("keeps the 1:1 preset and shows the equal SL/TP hint without an error", () => {
      const [params, setParams] = createSignal<Record<string, any>>({
        sl_pct: 1.0,
        take_profit_pct: 1.0,
        risk_reward: "1:1",
        capital: 100000,
      });
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "orb",
            selectedVariation: "var-1",
            strategies: [orb()],
            variations: [orbVariation()],
            params: params(),
            onParamChange: (key, value) => setParams((prev) => ({ ...prev, [key]: value })),
          })}
        />,
        { wrapper: Wrapper },
      );
      expect(params().risk_reward).toBe("1:1");
      expect(screen.getByTestId("risk-reward-preset-1-1")).toHaveAttribute("aria-checked", "true");
      expect(screen.getByTestId("derived-tp-hint")).toHaveTextContent(
        "1:1 — equal SL/TP (breakeven target)",
      );
      expect(screen.queryByTestId("sl-tp-error")).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId("risk-reward-preset-custom"));
      expect(params().risk_reward).toBe("custom");
      expect(params().take_profit_pct).toBe(2);
      expect(screen.queryByTestId("derived-tp-hint")).not.toBeInTheDocument();
      expect(screen.queryByTestId("sl-tp-error")).not.toBeInTheDocument();
    });

    it("normalizes TP above SL when switching from 1:1 to Custom (ema_cross repro)", () => {
      const [params, setParams] = createSignal<Record<string, any>>({
        ema_fast_period: 8,
        ema_slow_period: 20,
        stop_loss_pct: 1,
        take_profit_pct: 1,
        risk_reward: "1:1",
        trade_size: 100,
        enable_shorts: true,
        cooldown_bars: 3,
        timeframe: 5,
      });
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "ema_cross",
            selectedVariation: "7",
            strategies: [mockStrategy({ id: "ema_cross" })],
            variations: [mockVariation({
              id: "var-7",
              internal_id: 7,
              name: "EMA 8/20 Cross Template",
              strategy_type: "ema_cross",
            })],
            params: params(),
            onParamChange: (key, value) => setParams((prev) => ({ ...prev, [key]: value })),
          })}
        />,
        { wrapper: Wrapper },
      );
      expect(screen.getByTestId("risk-reward-preset-1-1")).toHaveAttribute("aria-checked", "true");

      fireEvent.click(screen.getByTestId("risk-reward-preset-custom"));

      expect(params().risk_reward).toBe("custom");
      expect(params().stop_loss_pct).toBe(1);
      expect(params().take_profit_pct).toBe(2);
      expect(params().take_profit_pct).toBeGreaterThan(params().stop_loss_pct);
      expect(screen.queryByTestId("sl-tp-error")).not.toBeInTheDocument();
    });

    it("normalizes TP when an equal SL/TP template loads while in Custom", () => {
      const [selectedVariation, setSelectedVariation] = createSignal<string | null>("other");
      const [params, setParams] = createSignal<Record<string, any>>({
        ema_fast_period: 9,
        stop_loss_pct: 1.5,
        take_profit_pct: 3,
        risk_reward: "custom",
      });
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "ema_cross",
            selectedVariation: selectedVariation(),
            strategies: [mockStrategy({ id: "ema_cross" })],
            variations: [mockVariation({
              id: "var-7",
              internal_id: 7,
              name: "EMA 8/20 Cross Template",
              strategy_type: "ema_cross",
            })],
            params: params(),
            onParamChange: (key, value) => setParams((prev) => ({ ...prev, [key]: value })),
          })}
        />,
        { wrapper: Wrapper },
      );
      expect(screen.queryByTestId("sl-tp-error")).not.toBeInTheDocument();

      batch(() => {
        setSelectedVariation("7");
        setParams({
          ema_fast_period: 8,
          ema_slow_period: 20,
          stop_loss_pct: 1,
          take_profit_pct: 1,
          risk_reward: "custom",
        });
      });

      expect(params().stop_loss_pct).toBe(1);
      expect(params().take_profit_pct).toBe(2);
      expect(screen.queryByTestId("sl-tp-error")).not.toBeInTheDocument();
    });

    it("switches presets, derives TP from SL and reveals explicit SL/TP only for Custom", async () => {
      const [params, setParams] = createSignal<Record<string, any>>({
        sl_pct: 1.0,
        take_profit_pct: 2,
        capital: 100000,
      });
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "orb",
            selectedVariation: "var-1",
            strategies: [orb()],
            variations: [orbVariation()],
            params: params(),
            onParamChange: (key, value) => setParams((prev) => ({ ...prev, [key]: value })),
          })}
        />,
        { wrapper: Wrapper },
      );
      const tpRow = () => screen.getByTestId("param-take_profit_pct").closest("[data-param-row]")!;

      fireEvent.click(screen.getByTestId("risk-reward-preset-1-1"));
      expect(params().risk_reward).toBe("1:1");
      expect(params().take_profit_pct).toBe(1);
      expect(screen.getByTestId("derived-tp-hint")).toHaveTextContent(
        "1:1 — equal SL/TP (breakeven target)",
      );
      expect(tpRow()).toHaveAttribute("hidden");

      fireEvent.click(screen.getByTestId("risk-reward-preset-custom"));
      expect(params().risk_reward).toBe("custom");
      expect(params().take_profit_pct).toBe(2);
      expect(tpRow()).not.toHaveAttribute("hidden");
      expect(screen.queryByTestId("derived-tp-hint")).not.toBeInTheDocument();
      expect(screen.queryByTestId("sl-tp-error")).not.toBeInTheDocument();

      await fireEvent.input(within(screen.getByTestId("param-sl_pct")).getByRole("spinbutton"), {
        target: { value: "3" },
      });
      await fireEvent.input(within(screen.getByTestId("param-take_profit_pct")).getByRole("spinbutton"), {
        target: { value: "2" },
      });
      expect(screen.getByTestId("sl-tp-error")).toHaveTextContent("SL must be < TP");

      fireEvent.click(screen.getByTestId("risk-reward-preset-1-2"));
      expect(params().risk_reward).toBe("1:2");
      expect(params().take_profit_pct).toBe(6);
      expect(screen.getByTestId("derived-tp-hint")).toHaveTextContent("TP 6%");
      expect(tpRow()).toHaveAttribute("hidden");
      expect(screen.queryByTestId("sl-tp-error")).not.toBeInTheDocument();
    });

    it("commits only positive capital and explains invalid input inline", async () => {
      const onParamChange = vi.fn();
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "orb",
            selectedVariation: "var-1",
            strategies: [orb()],
            variations: [orbVariation()],
            params: { sl_pct: 1 },
            onParamChange,
          })}
        />,
        { wrapper: Wrapper },
      );
      const input = within(screen.getByTestId("capital-input")).getByRole("spinbutton");
      expect(input).toHaveValue(100000);
      await fireEvent.input(input, { target: { value: "250000" } });
      expect(onParamChange).toHaveBeenCalledWith("capital", 250000);
      expect(screen.queryByText("Capital must be greater than 0.")).not.toBeInTheDocument();

      for (const invalid of ["0", "-50", ""]) {
        await fireEvent.input(input, { target: { value: invalid } });
        expect(screen.getByText("Capital must be greater than 0.")).toBeInTheDocument();
        expect(input).toHaveAttribute("aria-invalid", "true");
      }
      expect(onParamChange).not.toHaveBeenCalledWith("capital", 0);
      expect(onParamChange).not.toHaveBeenCalledWith("capital", -50);

      await fireEvent.input(input, { target: { value: "500" } });
      expect(onParamChange).toHaveBeenCalledWith("capital", 500);
      expect(screen.queryByText("Capital must be greater than 0.")).not.toBeInTheDocument();
    });

    it("reflects the capital param and locks risk controls while running", () => {
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "orb",
            selectedVariation: "var-1",
            strategies: [orb()],
            variations: [orbVariation()],
            params: { capital: 250000 },
            isRunning: true,
          })}
        />,
        { wrapper: Wrapper },
      );
      expect(within(screen.getByTestId("capital-input")).getByRole("spinbutton")).toHaveValue(250000);
      expect(within(screen.getByTestId("capital-input")).getByRole("spinbutton")).toBeDisabled();
      expect(screen.getByTestId("risk-reward-control")).toHaveAttribute("aria-disabled", "true");
    });

    it("renders smc risk_reward as a numeric ParamInput and never emits a 1:2 string", async () => {
      const smc = mockStrategy({ id: "smc", name: "SMC — Smart Money (Biggest RR)" });
      const smcVariation = mockVariation({ strategy_type: "smc" });
      const [params, setParams] = createSignal<Record<string, any>>(getStrategyDefaults("smc"));
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "smc",
            selectedVariation: "var-1",
            strategies: [smc],
            variations: [smcVariation],
            params: params(),
            onParamChange: (key, value) => setParams((prev) => ({ ...prev, [key]: value })),
          })}
        />,
        { wrapper: Wrapper },
      );

      expect(screen.queryByTestId("risk-reward-control")).not.toBeInTheDocument();
      expect(screen.queryByTestId("derived-tp-hint")).not.toBeInTheDocument();
      const input = within(screen.getByTestId("param-risk_reward")).getByRole("spinbutton");
      expect(input).toHaveValue(1.5);
      expect(input).toHaveAttribute("aria-label", "Risk Reward");
      await fireEvent.input(input, { target: { value: "2.2" } });
      expect(params().risk_reward).toBe(2.2);
      expect(JSON.stringify(params())).not.toContain("1:2");
    });

    it("keeps RiskRewardControl for string-mode RR (ema_cross_daily)", () => {
      const daily = mockStrategy({ id: "ema_cross_daily", name: "EMA Cross Daily" });
      const dailyVariation = mockVariation({ strategy_type: "ema_cross_daily" });
      const [params, setParams] = createSignal<Record<string, any>>(getStrategyDefaults("ema_cross_daily"));
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "ema_cross_daily",
            selectedVariation: "var-1",
            strategies: [daily],
            variations: [dailyVariation],
            params: params(),
            onParamChange: (key, value) => setParams((prev) => ({ ...prev, [key]: value })),
          })}
        />,
        { wrapper: Wrapper },
      );

      expect(screen.getByTestId("risk-reward-control")).toBeInTheDocument();
      expect(screen.queryByTestId("param-risk_reward")).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId("risk-reward-preset-1-1"));
      expect(params().risk_reward).toBe("1:1");
    });
  });

  describe("locked seeded variation", () => {
    const lockedParams = {
      risk_reward: "1:2",
      min_day_return_pct: 1.0,
      exit_on_reverse_cross: false,
      trail_arm_pct: 0.2,
      trail_giveback_pct: 0.1,
      timeframe: 5,
      trade_size: 100,
      cooldown_bars: 3,
      capital: 100000,
    };
    const lockedVariation = () => mockVariation({
      id: "var-locked",
      internal_id: 42,
      name: "Locked EMA 9/21 (1:2)",
      strategy_type: "ema_cross",
      is_template: true,
      params_json: { ...lockedParams, locked: true },
    });
    const unlockedVariation = () => mockVariation({
      id: "var-unlocked",
      internal_id: 43,
      name: "EMA 8/20 Cross",
      strategy_type: "ema_cross",
      is_template: false,
    });

    it("hides all param inputs and shows the read-only fixed config with a lock note", () => {
      const onRun = vi.fn();
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "ema_cross",
            selectedVariation: "42",
            strategies: [mockStrategy({ id: "ema_cross", name: "EMA Cross" })],
            variations: [lockedVariation()],
            params: { ...lockedParams },
            selectedSymbols: ["TCS"],
            onRun,
          })}
        />,
        { wrapper: Wrapper },
      );
      expect(screen.getByTestId("locked-strategy-summary")).toHaveTextContent(
        "EMA 9/21 · RR 1:2 · long-only · day-return ≥1% · trailing 0.2/0.1",
      );
      expect(screen.getByTestId("locked-strategy-note")).toHaveTextContent(
        "Locked strategy — select and run",
      );
      expect(screen.queryByTestId("param-ema_fast_period")).not.toBeInTheDocument();
      expect(screen.queryByTestId("param-stop_loss_pct")).not.toBeInTheDocument();
      expect(screen.queryByTestId("risk-reward-control")).not.toBeInTheDocument();
      expect(screen.queryByTestId("capital-input")).not.toBeInTheDocument();
      expect(screen.queryByTestId("advanced-params-btn")).not.toBeInTheDocument();
      // Selector, symbols, days, costs and Run stay live.
      expect(screen.getByTestId("variation-select")).toBeInTheDocument();
      expect(screen.getByTestId("symbol-multiselect")).toBeInTheDocument();
      expect(within(screen.getByTestId("days-input")).getByRole("spinbutton")).toBeEnabled();
      expect(screen.getByTestId("include-costs-checkbox")).toBeEnabled();
      expect(screen.getByTestId("run-backtest-btn")).toBeEnabled();
      fireEvent.click(screen.getByTestId("run-backtest-btn"));
      expect(onRun).toHaveBeenCalledTimes(1);
    });

    it("restores all editable param controls when switching to an unlocked variation", () => {
      const [selectedVariation, setSelectedVariation] = createSignal<string | null>("42");
      const [params, setParams] = createSignal<Record<string, any>>({ ...lockedParams });
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "ema_cross",
            selectedVariation: selectedVariation(),
            strategies: [mockStrategy({ id: "ema_cross", name: "EMA Cross" })],
            variations: [lockedVariation(), unlockedVariation()],
            params: params(),
            onParamChange: (key, value) => setParams((prev) => ({ ...prev, [key]: value })),
          })}
        />,
        { wrapper: Wrapper },
      );
      expect(screen.getByTestId("locked-strategy-summary")).toBeInTheDocument();

      batch(() => {
        setParams({ ema_fast_period: 8, ema_slow_period: 20, stop_loss_pct: 1, take_profit_pct: 2 });
        setSelectedVariation("43");
      });

      expect(screen.queryByTestId("locked-strategy-summary")).not.toBeInTheDocument();
      expect(screen.queryByTestId("locked-strategy-note")).not.toBeInTheDocument();
      expect(screen.getByTestId("param-ema_fast_period")).toBeInTheDocument();
      expect(screen.getByTestId("risk-reward-control")).toBeInTheDocument();
      expect(screen.getByTestId("capital-input")).toBeInTheDocument();
      expect(screen.getByTestId("advanced-params-btn")).toBeInTheDocument();
      fireEvent.click(screen.getByTestId("risk-reward-preset-1-1"));
      expect(params().risk_reward).toBe("1:1");
    });
  });

  describe("locked portfolio alpha variations", () => {
    const ddVariation = () => mockVariation({
      id: "var-dd",
      internal_id: 44,
      name: "DD Dip Band Overlay (NIFTY50)",
      strategy_type: "DD_DIP_BAND",
      is_template: false,
      params_json: {
        locked: true,
        timeframe: 1440,
        days: 2190,
        lookback_peak: 120,
        dd_low_pct: 2.0,
        dd_high_pct: 6.0,
        rebalance: "month_start",
      },
    });
    const momVariation = () => mockVariation({
      id: "var-mom",
      internal_id: 45,
      name: "12M Momentum Rotation K10",
      strategy_type: "MOMENTUM12_ROTATION",
      is_template: false,
      params_json: {
        locked: true,
        timeframe: 1440,
        days: 2190,
        lookback: 252,
        skip_recent: 5,
        rebalance_every: 5,
        top_k: 10,
      },
    });

    it("shows the read-only locked summary with no single-stock params for dd_dip_band", () => {
      const onRun = vi.fn();
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "dd_dip_band",
            selectedVariation: "44",
            strategies: [],
            variations: [ddVariation()],
            params: { lookback_peak: 120, dd_low_pct: 2, dd_high_pct: 6, rebalance: "month_start", timeframe: 1440 },
            selectedSymbols: ["RELIANCE"],
            days: DEFAULT_DAYS,
            onRun,
          })}
        />,
        { wrapper: Wrapper },
      );
      expect(screen.getByTestId("locked-strategy-summary")).toHaveTextContent("120");
      expect(screen.getByTestId("locked-strategy-summary")).toHaveTextContent("2%-6%");
      expect(screen.getByTestId("locked-strategy-note")).toHaveTextContent(
        "Locked strategy — select and run",
      );
      expect(screen.queryByTestId("param-sl_pct")).not.toBeInTheDocument();
      expect(screen.queryByTestId("capital-input")).not.toBeInTheDocument();
      expect(screen.queryByTestId("risk-reward-control")).not.toBeInTheDocument();
      expect(screen.getByTestId("include-costs-checkbox")).toBeEnabled();
      expect(screen.getByTestId("run-backtest-btn")).toBeEnabled();
      fireEvent.click(screen.getByTestId("run-backtest-btn"));
      expect(onRun).toHaveBeenCalledTimes(1);
    });

    it("shows the read-only locked summary for momentum12_rotation even without params_json", () => {
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "momentum12_rotation",
            selectedVariation: "45",
            strategies: [],
            variations: [momVariation()],
            params: {},
            selectedSymbols: ["RELIANCE"],
            days: DEFAULT_DAYS,
          })}
        />,
        { wrapper: Wrapper },
      );
      expect(screen.getByTestId("locked-strategy-summary")).toHaveTextContent("12M momentum");
      expect(screen.getByTestId("locked-strategy-summary")).toHaveTextContent("top 10");
      expect(screen.queryByTestId("capital-input")).not.toBeInTheDocument();
    });

    it("keeps portfolio alpha variations selectable when absent from the single-stock strategies list", async () => {
      render(() => <BacktestConfig
          {...defaultProps({
            selectedStrategy: "orb",
            selectedVariation: null,
            strategies: [mockStrategy({ id: "orb", name: "ORB" })],
            variations: [ddVariation(), momVariation()],
            params: {},
            selectedSymbols: ["RELIANCE"],
          })}
        />,
        { wrapper: Wrapper },
      );
      const combo = within(screen.getByTestId("variation-select")).getByRole("combobox");
      fireEvent.click(combo);
      expect(await screen.findByRole("option", { name: "DD Dip Band Overlay (NIFTY50)" })).toBeInTheDocument();
      expect(screen.getByRole("option", { name: "12M Momentum Rotation K10" })).toBeInTheDocument();
    });
  });
});
