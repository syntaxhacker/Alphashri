// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { PatternStrategyBuilder } from "./PatternStrategyBuilder";
import {
  CURRENT_PATTERN_COMBO_ID,
  MAX_PATTERN_RULES,
  PATTERN_META,
  paramsToPatternStrategy,
  patternStrategyToParams,
} from "../../config/patternStrategy";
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

  test("current combo is not mistaken for a saved combo that shares the fallback id", async () => {
    const saved = savedCombo({ id: CURRENT_PATTERN_COMBO_ID, name: "Bear Flag OR H&S" });
    mockPersistence([saved]);
    const seed = paramsToPatternStrategy({ pattern_id: "w_pattern", side: "auto" });
    expect(seed.id).toBe(CURRENT_PATTERN_COMBO_ID);

    render(
      () => (
        <PatternStrategyBuilder
          opened
          seedStrategy={seed}
          onApply={vi.fn()}
          onClose={vi.fn()}
          onRun={vi.fn()}
        />
      ),
      { wrapper: Wrapper },
    );

    const item = await screen.findByTestId(`pattern-strategy-item-${CURRENT_PATTERN_COMBO_ID}`);
    expect(item).toHaveTextContent("Bear Flag OR H&S");
    expect(item).toHaveAttribute("data-selected", "false");
    expect(screen.queryByTestId("pattern-builder-delete")).not.toBeInTheDocument();
    expect(screen.getByText("New strategy — save it to reuse later")).toBeInTheDocument();
  });

  test("a saved combo with the fallback id still counts as saved when its content matches", async () => {
    const saved = savedCombo({ id: CURRENT_PATTERN_COMBO_ID, name: "Bear Flag OR H&S" });
    mockPersistence([saved]);
    const seed = paramsToPatternStrategy(patternStrategyToParams(saved));

    render(
      () => (
        <PatternStrategyBuilder
          opened
          seedStrategy={seed}
          onApply={vi.fn()}
          onClose={vi.fn()}
          onRun={vi.fn()}
        />
      ),
      { wrapper: Wrapper },
    );

    await screen.findByTestId(`pattern-strategy-item-${CURRENT_PATTERN_COMBO_ID}`);
    await waitFor(() =>
      expect(screen.getByTestId("pattern-builder-delete")).toBeInTheDocument(),
    );
    expect(screen.getByText("Editing a saved strategy")).toBeInTheDocument();
  });

  test("saving the current combo does not overwrite a saved combo sharing the fallback id", async () => {
    const saved = savedCombo({ id: CURRENT_PATTERN_COMBO_ID, name: "Bear Flag OR H&S" });
    mockPersistence([saved]);
    const seed = paramsToPatternStrategy({ pattern_id: "w_pattern", side: "long" });

    render(
      () => (
        <PatternStrategyBuilder
          opened
          seedStrategy={seed}
          onApply={vi.fn()}
          onClose={vi.fn()}
          onRun={vi.fn()}
        />
      ),
      { wrapper: Wrapper },
    );
    await screen.findByTestId(`pattern-strategy-item-${CURRENT_PATTERN_COMBO_ID}`);
    await fireEvent.input(screen.getByTestId("pattern-strategy-name-input"), {
      target: { value: "Fresh W Combo" },
    });
    await fireEvent.click(screen.getByTestId("pattern-builder-save"));
    await waitFor(() => expect(mPut).toHaveBeenCalledTimes(1));

    const payload = mPut.mock.calls[0]![1] as { strategies: SavedPatternStrategy[] };
    expect(payload.strategies).toHaveLength(2);
    expect(payload.strategies[0]!.id).toBe(CURRENT_PATTERN_COMBO_ID);
    expect(payload.strategies[1]).toMatchObject({ name: "Fresh W Combo" });
    expect(payload.strategies[1]!.id).not.toBe(CURRENT_PATTERN_COMBO_ID);
  });

  test("library load failure shows readable copy, hides the empty state and offers no retry for validation errors", async () => {
    mGet.mockRejectedValue(new Error("invalid_config"));
    render(
      () => <PatternStrategyBuilder opened onApply={vi.fn()} onClose={vi.fn()} onRun={vi.fn()} />,
      { wrapper: Wrapper },
    );

    const alert = await screen.findByTestId("pattern-strategy-load-error");
    expect(alert).toHaveTextContent("Saved strategies can't be loaded");
    expect(alert).toHaveTextContent(/invalid configuration/i);
    expect(alert).not.toHaveTextContent("invalid_config");
    expect(screen.queryByTestId("pattern-strategy-empty-library")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  test("network load failure offers Retry, which reloads the library", async () => {
    mGet.mockRejectedValue(new Error("Network error"));
    render(
      () => <PatternStrategyBuilder opened onApply={vi.fn()} onClose={vi.fn()} onRun={vi.fn()} />,
      { wrapper: Wrapper },
    );

    const alert = await screen.findByTestId("pattern-strategy-load-error");
    expect(alert).toHaveTextContent("Couldn't load saved strategies");
    expect(alert).not.toHaveTextContent("Network error");
    await fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(mGet).toHaveBeenCalledTimes(2));
  });

  test("shows every validation error instead of only the first", async () => {
    render(
      () => <PatternStrategyBuilder opened onApply={vi.fn()} onClose={vi.fn()} onRun={vi.fn()} />,
      { wrapper: Wrapper },
    );
    await waitFor(() =>
      expect(screen.getByTestId("pattern-builder-validation")).toBeInTheDocument(),
    );
    const alert = screen.getByTestId("pattern-builder-validation");
    expect(alert).toHaveTextContent("Give this strategy a name.");
    expect(alert).toHaveTextContent("Add at least one pattern.");
  });

  test("the pattern picker disables at the 20-rule cap instead of ignoring more", async () => {
    const allIds = Object.keys(PATTERN_META);
    const seed = savedCombo({
      patterns: allIds.slice(0, MAX_PATTERN_RULES - 1).map((pattern_id) => ({
        pattern_id,
        status: "any" as const,
        min_confidence: 0,
      })),
    });
    render(
      () => (
        <PatternStrategyBuilder
          opened
          seedStrategy={seed}
          onApply={vi.fn()}
          onClose={vi.fn()}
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

    const addSelect = () =>
      screen.getByTestId("pattern-builder-add-pattern").querySelector("select") as HTMLSelectElement;
    expect(addSelect()).not.toBeDisabled();
    const lastId = allIds[MAX_PATTERN_RULES - 1]!;
    await fireEvent.input(addSelect(), { target: { value: lastId } });
    expect(screen.getByTestId(`pattern-rule-${lastId}`)).toBeInTheDocument();
    expect(addSelect()).toBeDisabled();
    expect(screen.getByTestId("pattern-builder-rule-limit")).toHaveTextContent(
      `${MAX_PATTERN_RULES}-rule limit reached`,
    );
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
    const alert = screen.getByTestId("pattern-builder-validation");
    expect(alert).toHaveTextContent("These patterns don't share one direction");
    // The warning sits above the rules so it is visible without scrolling the editor.
    const rules = screen.getByTestId("pattern-builder-rules");
    expect(alert.compareDocumentPosition(rules) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("pattern-builder-save-apply")).toBeDisabled();

    const sideSelect = screen
      .getByTestId("pattern-side-select")
      .querySelector("select") as HTMLSelectElement;
    await fireEvent.input(sideSelect, { target: { value: "long" } });
    expect(screen.getByTestId("pattern-builder-save-apply")).not.toBeDisabled();
  });

  test("W/M presets build W, M and mixed combos with ANY match mode", async () => {
    render(
      () => <PatternStrategyBuilder opened onApply={vi.fn()} onClose={vi.fn()} onRun={vi.fn()} />,
      { wrapper: Wrapper },
    );
    await waitFor(() => expect(screen.getByTestId("pattern-wm-presets")).toBeInTheDocument());
    await fireEvent.input(screen.getByTestId("pattern-strategy-name-input"), {
      target: { value: "W/M Combo" },
    });

    await fireEvent.click(screen.getByTestId("pattern-preset-w"));
    expect(screen.getByTestId("pattern-rule-w_pattern")).toBeInTheDocument();
    expect(screen.getByTestId("pattern-rule-w_pattern")).toHaveTextContent("Bullish");
    expect(screen.getByTestId("pattern-strategy-summary")).toHaveTextContent("Long");

    await fireEvent.click(screen.getByTestId("pattern-preset-m"));
    expect(screen.getByTestId("pattern-rule-inverse_w")).toBeInTheDocument();
    expect(screen.queryByTestId("pattern-rule-w_pattern")).not.toBeInTheDocument();
    expect(screen.getByTestId("pattern-strategy-summary")).toHaveTextContent("Short");

    await fireEvent.click(screen.getByTestId("pattern-preset-wm"));
    expect(screen.getByTestId("pattern-rule-w_pattern")).toBeInTheDocument();
    expect(screen.getByTestId("pattern-rule-inverse_w")).toBeInTheDocument();
    expect(screen.getByTestId("pattern-rule-joiner-0")).toHaveTextContent("OR");
    // Auto side cannot resolve a mixed W + inverse-W combo, so the warning asks for a side.
    expect(screen.getByTestId("pattern-builder-validation")).toHaveTextContent(
      "These patterns don't share one direction",
    );
  });

  test("timeframe, exit mode and bracket RR controls update and persist the trade plan", async () => {
    const onApply = vi.fn();
    render(
      () => (
        <PatternStrategyBuilder
          opened
          seedStrategy={savedCombo()}
          onApply={onApply}
          onClose={vi.fn()}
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

    // The legacy seed has no timeframe/exit fields: defaults are filled in.
    const timeframeSelect = screen
      .getByTestId("pattern-timeframe-select")
      .querySelector("select") as HTMLSelectElement;
    expect(timeframeSelect.value).toBe("1D");
    await fireEvent.input(timeframeSelect, { target: { value: "15m" } });
    expect(screen.getByTestId("pattern-strategy-summary")).toHaveTextContent(
      "Timeframe · 15m",
    );

    expect(screen.queryByTestId("pattern-rr-input")).not.toBeInTheDocument();
    await fireEvent.click(screen.getByRole("button", { name: "Bracket" }));
    const rrInput = screen.getByTestId("pattern-rr-input-input") as HTMLInputElement;
    expect(rrInput.value).toBe("2");
    await fireEvent.input(rrInput, { target: { value: "9" } });
    expect((screen.getByTestId("pattern-rr-input-input") as HTMLInputElement).value).toBe(
      "5",
    );

    await fireEvent.click(screen.getByTestId("pattern-builder-save-apply"));
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    expect(onApply.mock.calls[0]![0].trade_plan).toMatchObject({
      timeframe: "15m",
      exit_mode: "bracket",
      rr_target: 5,
    });

    await fireEvent.click(screen.getByRole("button", { name: "Hold to close" }));
    expect(screen.queryByTestId("pattern-rr-input")).not.toBeInTheDocument();
  });
});
