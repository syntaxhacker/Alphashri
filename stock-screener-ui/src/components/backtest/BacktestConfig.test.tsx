// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { BacktestConfig } from "./BacktestConfig";
import type { Strategy, StrategyVariation } from "../../types/backtest";
import { DEFAULT_DAYS, MAX_BACKTEST_DAYS } from "../../state/backtest";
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
    days: 90,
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

describe("BacktestConfig", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetPatternStrategiesStoreForTests();
  });

  it("shows description when variation has description", () => {
    const variation = mockVariation({ description: "Test description" });
    render(() => <BacktestConfig
        {...defaultProps({ selectedVariation: variation.id, variations: [variation] })}
      />,
      { wrapper: Wrapper },
    );
    expect(screen.getByText("Test description")).toBeInTheDocument();
  });

  it("falls back to the selected strategy description for strategy-only runs", () => {
    const strategy = mockStrategy({
      id: "pattern_trade",
      name: "Pattern Backtest",
      description: "Daily chart-pattern breakouts",
    });
    render(() => <BacktestConfig
        {...defaultProps({
          selectedStrategy: "pattern_trade",
          selectedVariation: null,
          strategies: [strategy],
          variations: [],
        })}
      />,
      { wrapper: Wrapper },
    );
    expect(screen.getByText("Daily chart-pattern breakouts")).toBeInTheDocument();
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
    expect(screen.getByTestId("pattern-strategy-panel")).toBeInTheDocument();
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
    expect(screen.getByTestId("param-trade_size")).toBeInTheDocument();
    expect(screen.getByTestId("param-cooldown_bars")).toBeInTheDocument();
    expect(screen.getByTestId("param-enable_shorts")).not.toBeChecked();
    expect(screen.getByTestId("param-breakout_buffer_pct")).toBeInTheDocument();
    // Runtime fetchStrategies payload no longer drives the widgets.
    expect(screen.queryByTestId("param-runtime_only_param")).not.toBeInTheDocument();
    expect(screen.queryByTestId("param-tp_pct")).not.toBeInTheDocument();
    // Timeframe is a schema select with options 1/5/15 and default "5".
    const timeframe = within(screen.getByTestId("param-timeframe")).getByRole("combobox");
    expect(timeframe).toHaveTextContent("5");
    fireEvent.focus(timeframe);
    await waitFor(() => {
      expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["1", "5", "15"]);
    });
  });

  // Polish: bare boolean checkbox (24px) centred in the 30px control band so
  // its param row matches sibling number/select rows (measured 42.4 vs 48.4px).
  it("centres boolean param in a 30px control band matching sibling inputs", () => {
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
    const band = screen.getByTestId("param-enable_shorts-control");
    expect(band).toHaveClass("flex", "min-h-[30px]", "items-center");
    expect(within(band).getByTestId("param-enable_shorts")).not.toBeChecked();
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

  it("empty days input falls back to DEFAULT_DAYS; bounds allow 30..3650", async () => {
    expect(DEFAULT_DAYS).toBe(90);
    expect(MAX_BACKTEST_DAYS).toBe(3650);
    const onDaysChange = vi.fn();
    render(() => <BacktestConfig {...defaultProps({ days: DEFAULT_DAYS, onDaysChange })} />, {
      wrapper: Wrapper,
    });
    const input = within(screen.getByTestId("days-input")).getByRole("spinbutton");
    expect(input).toHaveAttribute("min", "30");
    expect(input).toHaveAttribute("max", "3650");
    await fireEvent.input(input, { target: { value: "730" } });
    expect(onDaysChange).toHaveBeenCalledWith(730);
    await fireEvent.input(input, { target: { value: "" } });
    expect(onDaysChange).toHaveBeenCalledWith(DEFAULT_DAYS);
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
      expect(screen.getByTestId("menu-run-backtest")).toBeInTheDocument();
    });
    expect(screen.getByTestId("menu-run-save")).toBeInTheDocument();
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
      expect(screen.getByTestId("menu-run-backtest")).toBeInTheDocument();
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

  it("selecting 'Reset Config' calls onReset", async () => {
    const onReset = vi.fn();
    render(() => <BacktestConfig {...defaultProps({ onReset, selectedSymbols: ["TCS"] })} />, {
      wrapper: Wrapper,
    });
    await fireEvent.click(screen.getByTestId("run-menu-btn"));
    const resetBtn = await screen.findByTestId("reset-btn");
    await fireEvent.click(resetBtn);
    expect(onReset).toHaveBeenCalled();
  });

  it("Ctrl+Enter triggers onRun when conditions met", () => {
    const onRun = vi.fn();
    render(() => <BacktestConfig {...defaultProps({ onRun, selectedSymbols: ["TCS"], isRunning: false })} />,
      { wrapper: Wrapper },
    );
    const event = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true });
    document.dispatchEvent(event);
    expect(onRun).toHaveBeenCalled();
  });

  it("Ctrl+Enter does not run when isRunning true", () => {
    const onRun = vi.fn();
    render(() => <BacktestConfig {...defaultProps({ onRun, selectedSymbols: ["TCS"], isRunning: true })} />,
      { wrapper: Wrapper },
    );
    const event = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true });
    document.dispatchEvent(event);
    expect(onRun).not.toHaveBeenCalled();
  });

  it("Ctrl+Enter does not run when no symbols", () => {
    const onRun = vi.fn();
    render(() => <BacktestConfig {...defaultProps({ onRun, selectedSymbols: [], isRunning: false })} />, {
      wrapper: Wrapper,
    });
    const event = new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true });
    document.dispatchEvent(event);
    expect(onRun).not.toHaveBeenCalled();
  });

  it("wraps the pinned footer row and gives Run full width at narrow viewports", () => {
    render(() => <BacktestConfig {...defaultProps({ selectedSymbols: ["TCS"] })} />, {
      wrapper: Wrapper,
    });
    const run = screen.getByTestId("run-backtest-btn");
    // Run sits in a right-pushed group inside the pinned footer's wrapping row.
    const group = run.parentElement;
    expect(group).toHaveClass("ml-auto", "flex", "items-center", "gap-2");
    const row = screen.getByTestId("config-pinned-footer").firstElementChild;
    expect(row).toHaveClass("min-w-0", "max-w-full", "flex-wrap", "items-center");
    expect(run).toHaveClass("w-full", "sm:w-auto");
  });

  // Pinned layout: Strategy+Symbols and Days+Include+Run are shrink-0 bands
  // outside the params scroller, so neither end can scroll or clip away
  // when post-run panels squeeze the Config panel (the old single grid
  // buried Days/Run below the fold behind the panel's Scroll cue).
  it("pins Strategy+Symbols top and Days+Include+Run bottom around a scrolling params middle", () => {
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

    const top = screen.getByTestId("config-pinned-top");
    // 8px rail-content padding, matching Results/Edge/Trades/History.
    expect(top).toHaveClass("shrink-0", "border-b", "bg-fin-surface", "px-2");
    expect(top.contains(screen.getByTestId("variation-select"))).toBe(true);
    expect(top.contains(screen.getByTestId("symbol-multiselect"))).toBe(true);

    const scroll = screen.getByTestId("config-params-scroll");
    expect(scroll).toHaveClass("flex-1", "min-h-0", "overflow-auto", "px-2");
    expect(scroll.contains(screen.getByTestId("param-or_minutes"))).toBe(true);
    expect(scroll.contains(screen.getByTestId("days-input"))).toBe(false);
    // No half-clipped label row at rest (verifier O1): proximity snap on the
    // scroller + snap targets on heading/rows settle scrolls on row
    // boundaries, and the bottom fade marks the partial row at rest. The
    // fade itself renders only while overflowing (unmeasurable in happy-dom,
    // so its absence here pins the non-overflow state); geometry is covered
    // by the DOM measure in P2_CLIP_FIX_REPORT.
    expect(scroll).toHaveClass("snap-y", "snap-proximity");
    expect(screen.getByText("Parameters").parentElement).toHaveClass("snap-start");
    expect(screen.getByTestId("param-sl_pct").closest(".snap-start")).not.toBeNull();
    expect(screen.queryByTestId("config-params-fade")).not.toBeInTheDocument();

    // 2-column grid rows share a baseline: a wrapped 2-line label must not
    // push its own control below the sibling column's control.
    const grid = screen.getByTestId("param-sl_pct").closest(".grid");
    expect(grid).toHaveClass("grid-cols-2", "items-stretch");
    expect(screen.getByTestId("param-sl_pct").closest(".snap-start")).toHaveClass("h-full", "justify-between");

    // The select input clips at narrow rail widths, so the value ellipsizes
    // and the field exposes the full label on hover.
    expect(screen.getByTestId("variation-select")).toHaveClass("[&_input]:text-ellipsis");
    expect(screen.getByTestId("variation-select").closest("[title]")).toHaveAttribute("title", "ORB Base (orb)");

    const footer = screen.getByTestId("config-pinned-footer");
    expect(footer).toHaveClass("shrink-0", "border-t", "bg-fin-surface", "px-2");
    expect(footer.contains(screen.getByTestId("days-input"))).toBe(true);
    expect(footer.contains(screen.getByTestId("include-costs-checkbox"))).toBe(true);
    expect(footer.contains(screen.getByTestId("run-backtest-btn"))).toBe(true);
    expect(footer.contains(screen.getByTestId("run-menu-btn"))).toBe(true);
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

    it("shows the fade while overflowing and hides it at the bottom", async () => {
      render(() => <BacktestConfig {...defaultProps({ selectedStrategy: "orb" })} />, {
        wrapper: Wrapper,
      });
      const scroll = screen.getByTestId("config-params-scroll");
      scrollDims.set(scroll, { scrollHeight: 600, clientHeight: 200, scrollTop: 0 });
      window.dispatchEvent(new Event("resize"));

      await waitFor(() => expect(screen.getByTestId("config-params-fade")).toBeInTheDocument());
      expect(scroll).toHaveAttribute("role", "region");
      expect(scroll).toHaveAttribute("tabindex", "0");
      expect(scroll).toHaveAttribute("aria-label", "Backtest parameters — scroll for more");

      scrollDims.get(scroll)!.scrollTop = 400;
      fireEvent.scroll(scroll);
      await waitFor(() =>
        expect(screen.queryByTestId("config-params-fade")).not.toBeInTheDocument(),
      );

      scrollDims.get(scroll)!.scrollTop = 100;
      fireEvent.scroll(scroll);
      await waitFor(() => expect(screen.getByTestId("config-params-fade")).toBeInTheDocument());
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
      await waitFor(() => expect(screen.getByTestId("config-params-fade")).toBeInTheDocument());

      // The scrollport keeps its box; only the content shrinks. The mutation
      // observer is what notices, so the fade/region cannot go stale.
      scrollDims.set(scroll, { scrollHeight: 200, clientHeight: 200, scrollTop: 0 });
      setSelected("accum_breakout");

      await waitFor(() => {
        expect(screen.queryByTestId("config-params-fade")).not.toBeInTheDocument();
        expect(scroll).not.toHaveAttribute("role");
        expect(scroll).not.toHaveAttribute("tabindex");
      });
      expect(screen.getByText("No parameters for this strategy")).toBeInTheDocument();
    });
  });
});
