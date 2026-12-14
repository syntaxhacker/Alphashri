// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { TFSpec } from "@/types/chartPatterns";
import { TimeframeSelect } from "./TimeframeSelect";

// No @/ui mock: this suite exercises the REAL Checkbox and REAL Menu (their
// dropped onClick made the row stopPropagation guards no-ops, double-firing
// toggles; the menu's exact [role="menuitem"] selector made these rows
// unreachable by keyboard).

const TFS: TFSpec[] = [
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
];

/** The decorative native input inside a row (the row carries name/state). */
const rowInput = (optionTestId: string): HTMLInputElement => {
  const input = screen
    .getByTestId(optionTestId)
    .querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(input).not.toBeNull();
  return input!;
};

/** Menu focuses the first row on a microtask after open (placement first). */
const flushFocus = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("TimeframeSelect with the real Checkbox", () => {
  afterEach(() => cleanup());

  test("clicking the All checkbox input emits exactly one [all] change", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));

    fireEvent.click(rowInput("patterns-timeframe-option-all"));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["all"]);
  });

  test("clicking the All checkbox emits [all], closes the real Menu, and focuses the trigger", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    const trigger = screen.getByTestId("patterns-timeframe-select");
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("patterns-timeframe-dropdown")).toBeInTheDocument();

    fireEvent.click(rowInput("patterns-timeframe-option-all"));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["all"]);
    expect(screen.queryByTestId("patterns-timeframe-dropdown")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(trigger);
  });

  test("clicking a concrete checkbox keeps the real Menu open", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    const trigger = screen.getByTestId("patterns-timeframe-select");
    fireEvent.click(trigger);

    fireEvent.click(rowInput("patterns-timeframe-option-5m"));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["1D", "5m"]);
    expect(screen.getByTestId("patterns-timeframe-dropdown")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  test("unchecking the last concrete checkbox keeps it checked and emits the fallback once", async () => {
    const onChange = vi.fn();
    render(() => (
      <TimeframeSelect
        timeframes={TFS}
        value={["5m"]}
        onChange={onChange}
        allowAll
        fallbackTimeframe="5m"
      />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));

    const onlyCheckbox = rowInput("patterns-timeframe-option-5m");
    fireEvent.click(onlyCheckbox);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["5m"]);
    expect(onChange).not.toHaveBeenCalledWith([]);
    // The row's checked state must not desync when the toggle is a
    // minimum-one no-op: the input stays checked.
    expect(onlyCheckbox).toBeChecked();
    expect(screen.getByTestId("patterns-timeframe-option-5m")).toHaveAttribute("aria-checked", "true");
  });

  test("menuitemcheckbox rows are named by their timeframe label and fire once per click", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));

    const row = screen.getByRole("menuitemcheckbox", { name: "5m" });
    expect(row).toBe(screen.getByTestId("patterns-timeframe-option-5m"));
    fireEvent.click(rowInput("patterns-timeframe-option-5m"));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["1D", "5m"]);
  });
});

describe("TimeframeSelect — menu semantics and keyboard", () => {
  afterEach(() => cleanup());

  test("rows are menuitemcheckbox; the All sentinel is checked only under [all]", async () => {
    render(() => (
      <TimeframeSelect timeframes={TFS} value={["1D", "5m"]} onChange={vi.fn()} allowAll />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));

    const all = screen.getByRole("menuitemcheckbox", { name: "All timeframes" });
    expect(all).toBe(screen.getByTestId("patterns-timeframe-option-all"));
    expect(all).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("menuitemcheckbox", { name: "1D" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitemcheckbox", { name: "5m" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("menuitemcheckbox", { name: "15m" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByTestId("patterns-timeframe-dropdown")).toHaveAttribute("role", "menu");
    // Every menu child is a menuitemcheckbox — no bare checkboxes for axe's
    // aria-required-children to flag.
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);

    cleanup();
    render(() => (
      <TimeframeSelect timeframes={TFS} value={["all"]} onChange={vi.fn()} allowAll />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    expect(screen.getByRole("menuitemcheckbox", { name: "All timeframes" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("menuitemcheckbox", { name: "1D" })).toHaveAttribute("aria-checked", "false");
  });

  test("the checkbox inputs inside rows are decorative: out of tab order and hidden from AT", async () => {
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={vi.fn()} allowAll />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));

    for (const testId of [
      "patterns-timeframe-option-all",
      "patterns-timeframe-option-1D",
      "patterns-timeframe-option-5m",
      "patterns-timeframe-option-15m",
    ]) {
      const input = rowInput(testId);
      expect(input).toHaveAttribute("tabindex", "-1");
      expect(input).toHaveAttribute("aria-hidden", "true");
      expect(input).toHaveAttribute("inert");
      expect(input).not.toHaveAttribute("aria-label");
      // The row is the focusable, named control.
      expect(screen.getByTestId(testId)).toHaveAttribute("tabindex", "-1");
    }
  });

  test("ArrowDown on the trigger opens the menu and focuses the first row", async () => {
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={vi.fn()} allowAll />);
    const trigger = screen.getByTestId("patterns-timeframe-select");
    trigger.focus();

    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    await flushFocus();

    expect(screen.getByTestId("patterns-timeframe-dropdown")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(document.activeElement).toBe(screen.getByTestId("patterns-timeframe-option-all"));
    expect(screen.getByTestId("patterns-timeframe-option-all")).toHaveAttribute("tabindex", "0");
  });

  test("ArrowDown, ArrowUp, Home and End move focus between rows", async () => {
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={vi.fn()} allowAll />);
    const trigger = screen.getByTestId("patterns-timeframe-select");
    fireEvent.click(trigger);
    await flushFocus();

    const all = screen.getByTestId("patterns-timeframe-option-all");
    const d1 = screen.getByTestId("patterns-timeframe-option-1D");
    const m5 = screen.getByTestId("patterns-timeframe-option-5m");
    const m15 = screen.getByTestId("patterns-timeframe-option-15m");
    expect(document.activeElement).toBe(all);

    fireEvent.keyDown(all, { key: "ArrowDown" });
    expect(document.activeElement).toBe(d1);
    fireEvent.keyDown(d1, { key: "ArrowDown" });
    expect(document.activeElement).toBe(m5);
    fireEvent.keyDown(m5, { key: "ArrowUp" });
    expect(document.activeElement).toBe(d1);
    fireEvent.keyDown(d1, { key: "End" });
    expect(document.activeElement).toBe(m15);
    expect(m15).toHaveAttribute("tabindex", "0");
    expect(d1).toHaveAttribute("tabindex", "-1");
    fireEvent.keyDown(m15, { key: "Home" });
    expect(document.activeElement).toBe(all);
  });

  test("Space toggles the focused concrete row exactly once and keeps the menu open", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    await flushFocus();

    const row = screen.getByTestId("patterns-timeframe-option-5m");
    row.focus();
    fireEvent.keyDown(row, { key: " " });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["1D", "5m"]);
    expect(screen.getByTestId("patterns-timeframe-dropdown")).toBeInTheDocument();
    expect(document.activeElement).toBe(row);
  });

  test("Enter toggles the focused concrete row exactly once", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D", "5m"]} onChange={onChange} allowAll />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    await flushFocus();

    const row = screen.getByTestId("patterns-timeframe-option-5m");
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["1D"]);
    expect(screen.getByTestId("patterns-timeframe-dropdown")).toBeInTheDocument();
  });

  test("Space on the All row closes the menu and restores focus to the trigger", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    const trigger = screen.getByTestId("patterns-timeframe-select");
    fireEvent.click(trigger);
    await flushFocus();

    const all = screen.getByTestId("patterns-timeframe-option-all");
    expect(document.activeElement).toBe(all);
    fireEvent.keyDown(all, { key: " " });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["all"]);
    expect(screen.queryByTestId("patterns-timeframe-dropdown")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(document.activeElement).not.toBe(document.body);
  });

  test("Escape closes the menu and restores focus to the trigger", async () => {
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={vi.fn()} allowAll />);
    const trigger = screen.getByTestId("patterns-timeframe-select");
    fireEvent.click(trigger);
    await flushFocus();

    const row = screen.getByTestId("patterns-timeframe-option-5m");
    row.focus();
    fireEvent.keyDown(row, { key: "Escape" });

    expect(screen.queryByTestId("patterns-timeframe-dropdown")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(trigger);
    expect(document.activeElement).not.toBe(document.body);
  });
});
