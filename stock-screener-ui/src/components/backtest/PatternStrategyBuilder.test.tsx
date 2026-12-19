// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { PatternStrategyBuilder } from "./PatternStrategyBuilder";
import {
  __resetPatternStrategiesStoreForTests,
  getPatternStrategies,
} from "../../state/patternStrategies";
import { getUserConfig, putUserConfig } from "../../api/userConfigs";
import type { SavedPatternStrategy } from "../../types/patternStrategy";
import "@testing-library/jest-dom/vitest";

vi.mock("../../api/userConfigs", () => ({
  getUserConfig: vi.fn(),
  putUserConfig: vi.fn(),
}));

const mGet = vi.mocked(getUserConfig);
const mPut = vi.mocked(putUserConfig);

function Wrapper(props: { children: JSX.Element }) {
  return <UIProvider>{props.children}</UIProvider>;
}

function savedCombo(over: Partial<SavedPatternStrategy> = {}): SavedPatternStrategy {
  return {
    id: "combo-1",
    name: "Bear Flag Day Short",
    description: "Daily bear flag",
    match_mode: "any",
    patterns: [
      { pattern_id: "bear_flag", status: "any", min_confidence: 0 },
      { pattern_id: "head_shoulders", status: "any", min_confidence: 0 },
    ],
    trade_plan: {
      side: "auto",
      holding_bars: 1,
      stop_loss_pct: 0,
      take_profit_pct: 0,
      trade_size: 100,
    },
    ...over,
  };
}

function mockPersistence(initial: SavedPatternStrategy[] = []) {
  mGet.mockResolvedValue({
    scope: "backtest.pattern_strategies",
    version: 1,
    saved: initial.length > 0,
    updated_at: "2026-12-18T00:00:00+00:00",
    config: { v: 1, strategies: initial },
  });
  mPut.mockImplementation(async (_scope, config) => ({
    scope: "backtest.pattern_strategies",
    version: 1,
    saved: true,
    updated_at: "2026-12-18T00:01:00+00:00",
    config,
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetPatternStrategiesStoreForTests();
  mockPersistence();
});

afterEach(cleanup);

describe("PatternStrategyBuilder", () => {
  test("loads a saved combo, shows plain-English summary, saves & applies it", async () => {
    const seed = savedCombo();
    const onApply = vi.fn();
    const onClose = vi.fn();
    render(
      () => (
        <PatternStrategyBuilder
          opened
          seedStrategy={seed}
          onApply={onApply}
          onClose={onClose}
          onRun={vi.fn()}
        />
      ),
      { wrapper: Wrapper },
    );

    await waitFor(() =>
      expect(screen.getByTestId("pattern-strategy-name-input")).toHaveValue(
        "Bear Flag Day Short",
      ),
    );
    expect(screen.getByTestId("pattern-rule-bear_flag")).toBeInTheDocument();
    expect(screen.getByTestId("pattern-rule-head_shoulders")).toBeInTheDocument();
    expect(screen.getByTestId("pattern-builder-plain-summary")).toHaveTextContent(
      "Short when any of Bear Flag OR Head & Shoulders is active",
    );
    expect(screen.getByTestId("pattern-strategy-summary")).toHaveTextContent("ANY (OR)");

    await fireEvent.click(screen.getByTestId("pattern-builder-save-apply"));
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    expect(onApply.mock.calls[0]![0]).toMatchObject({
      id: "combo-1",
      name: "Bear Flag Day Short",
      patterns: seed.patterns,
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mPut).toHaveBeenCalledWith(
      "backtest.pattern_strategies",
      expect.objectContaining({
        v: 1,
        strategies: [expect.objectContaining({ id: "combo-1" })],
      }),
      expect.objectContaining({ version: 1, ifMatch: "2026-12-18T00:00:00+00:00" }),
    );
  });

  test("new combo requires a name and pattern, then supports add/remove and AND mode", async () => {
    render(
      () => (
        <PatternStrategyBuilder
          opened
          onApply={vi.fn()}
          onClose={vi.fn()}
          onRun={vi.fn()}
        />
      ),
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(screen.getByTestId("pattern-builder-empty-rules")).toBeInTheDocument());
    expect(screen.getByTestId("pattern-builder-save-apply")).toBeDisabled();
    expect(screen.getByTestId("pattern-builder-validation")).toHaveTextContent(
      "Give this strategy a name.",
    );

    await fireEvent.input(screen.getByTestId("pattern-strategy-name-input"), {
      target: { value: "My Combo" },
    });
    const addSelect = screen
      .getByTestId("pattern-builder-add-pattern")
      .querySelector("select") as HTMLSelectElement;
    await fireEvent.input(addSelect, { target: { value: "bear_flag" } });
    expect(screen.getByTestId("pattern-rule-bear_flag")).toBeInTheDocument();
    const statusSelect = screen
      .getByTestId("pattern-rule-status-0")
      .querySelector("select") as HTMLSelectElement;
    expect(statusSelect.value).toBe("confirmed");
    expect(statusSelect.textContent).toContain("Confirmed breakout");
    expect(statusSelect.textContent).toContain("Any active (includes forming)");
    expect(screen.getByTestId("pattern-builder-plain-summary")).toHaveTextContent(
      "confirms a breakout",
    );
    expect(screen.getByTestId("pattern-builder-save-apply")).not.toBeDisabled();

    await fireEvent.input(addSelect, { target: { value: "head_shoulders" } });
    expect(screen.getByTestId("pattern-rule-joiner-0")).toHaveTextContent("OR");
    await fireEvent.click(screen.getByRole("button", { name: "ALL (AND)" }));
    expect(screen.getByTestId("pattern-rule-joiner-0")).toHaveTextContent("AND");
    expect(screen.getByTestId("pattern-strategy-summary")).toHaveTextContent("ALL (AND)");

    await fireEvent.click(screen.getByTestId("remove-pattern-bear_flag"));
    expect(screen.queryByTestId("pattern-rule-bear_flag")).not.toBeInTheDocument();
    expect(screen.getByTestId("pattern-rule-head_shoulders")).toBeInTheDocument();
  });

  test("W Pattern is selectable from the picker and adds as a bullish reversal rule", async () => {
    render(
      () => (
        <PatternStrategyBuilder
          opened
          onApply={vi.fn()}
          onClose={vi.fn()}
          onRun={vi.fn()}
        />
      ),
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(screen.getByTestId("pattern-builder-empty-rules")).toBeInTheDocument());

    const addSelect = screen
      .getByTestId("pattern-builder-add-pattern")
      .querySelector("select") as HTMLSelectElement;
    const option = [...addSelect.options].find((o) => o.value === "w_pattern");
    expect(option).toBeDefined();
    expect(option!.textContent).toBe("W Pattern");
    expect(option!.closest("optgroup")).toHaveAttribute("label", "Reversal");

    await fireEvent.input(addSelect, { target: { value: "w_pattern" } });

    const rule = screen.getByTestId("pattern-rule-w_pattern");
    expect(rule).toHaveTextContent("W Pattern");
    expect(rule).toHaveTextContent("Bullish");
    expect(rule).toHaveTextContent("Reversal");
    expect(screen.getByTestId("summary-pattern-w_pattern")).toHaveTextContent("W Pattern");
    // Bullish auto side resolves to Long, and the picked pattern leaves the list.
    expect(screen.getByTestId("pattern-strategy-summary")).toHaveTextContent("Long");
    expect([...addSelect.options].some((o) => o.value === "w_pattern")).toBe(false);
  });

  test("save & run persists, applies and schedules the run callback", async () => {
    const seed = savedCombo();
    const onRun = vi.fn();
    const onApply = vi.fn();
    const onClose = vi.fn();
    render(
      () => (
        <PatternStrategyBuilder
          opened
          seedStrategy={seed}
          onApply={onApply}
          onClose={onClose}
          onRun={onRun}
        />
      ),
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(screen.getByTestId("pattern-strategy-name-input")).toHaveValue("Bear Flag Day Short"));
    await fireEvent.click(screen.getByTestId("pattern-builder-save-run"));
    await waitFor(() => expect(onRun).toHaveBeenCalledTimes(1));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("library lists saved combos, selecting loads them and delete removes the saved combo", async () => {
    mockPersistence([savedCombo()]);
    mGet.mockResolvedValueOnce({
      scope: "backtest.pattern_strategies",
      version: 1,
      saved: true,
      updated_at: "2026-12-18T00:00:00+00:00",
      config: { v: 1, strategies: [savedCombo()] },
    });
    const confirm = vi.fn(() => true);
    const originalConfirm = window.confirm;
    window.confirm = confirm;
    render(
      () => (
        <PatternStrategyBuilder opened onApply={vi.fn()} onClose={vi.fn()} onRun={vi.fn()} />
      ),
      { wrapper: Wrapper },
    );
    const item = await screen.findByTestId("pattern-strategy-item-combo-1");
    await fireEvent.click(item);
    expect(screen.getByTestId("pattern-strategy-name-input")).toHaveValue("Bear Flag Day Short");
    expect(getPatternStrategies()).toHaveLength(1);

    await fireEvent.click(screen.getByTestId("pattern-builder-delete"));
    await waitFor(() => expect(getPatternStrategies()).toHaveLength(0));
    expect(confirm).toHaveBeenCalled();
    expect(await screen.findByTestId("pattern-builder-empty-rules")).toBeInTheDocument();
    window.confirm = originalConfirm;
  });

  test("mixed-direction combo with Auto side shows validation and disables save", async () => {
    const mixed = savedCombo({
      name: "Mixed Combo",
      patterns: [
        { pattern_id: "bull_flag", status: "any", min_confidence: 0 },
        { pattern_id: "bear_flag", status: "any", min_confidence: 0 },
      ],
    });
    render(
      () => (
        <PatternStrategyBuilder
          opened
          seedStrategy={mixed}
          onApply={vi.fn()}
          onClose={vi.fn()}
          onRun={vi.fn()}
        />
      ),
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(screen.getByTestId("pattern-strategy-name-input")).toHaveValue("Mixed Combo"));
    expect(screen.getByTestId("pattern-builder-validation")).toHaveTextContent(
      "These patterns don't share one direction",
    );
    expect(screen.getByTestId("pattern-builder-save-apply")).toBeDisabled();

    const sideSelect = screen
      .getByTestId("pattern-side-select")
      .querySelector("select") as HTMLSelectElement;
    await fireEvent.input(sideSelect, { target: { value: "long" } });
    expect(screen.getByTestId("pattern-builder-save-apply")).not.toBeDisabled();
  });
});
