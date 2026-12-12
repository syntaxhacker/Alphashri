// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import type { TFSpec } from "@/types/chartPatterns";
import { TimeframeSelect } from "./TimeframeSelect";

// No @/ui mock: this suite exercises the REAL Checkbox (its dropped onClick
// made the row stopPropagation guards no-ops, double-firing toggles).

const TFS: TFSpec[] = [
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
];

describe("TimeframeSelect with the real Checkbox", () => {
  afterEach(() => cleanup());

  test("clicking the All checkbox input emits exactly one [all] change", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));

    const allCheckbox = screen.getByRole("checkbox", { name: "All timeframes" });
    fireEvent.click(allCheckbox);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["all"]);
  });

  test("clicking the All checkbox emits [all] and closes the real Menu", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    const trigger = screen.getByTestId("patterns-timeframe-select");
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("patterns-timeframe-dropdown")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "All timeframes" }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["all"]);
    expect(screen.queryByTestId("patterns-timeframe-dropdown")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  test("clicking a concrete checkbox keeps the real Menu open", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    const trigger = screen.getByTestId("patterns-timeframe-select");
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole("checkbox", { name: "5m" }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["1D", "5m"]);
    expect(screen.getByTestId("patterns-timeframe-dropdown")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  test("Space-activating the All checkbox emits exactly one [all] change", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));

    const allCheckbox = screen.getByRole("checkbox", { name: "All timeframes" });
    allCheckbox.focus();
    // keyboard(), not type(): type() pre-clicks the element to focus it,
    // which would count as a second activation on a checkbox.
    await userEvent.keyboard("[Space]");

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["all"]);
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

    const onlyCheckbox = screen.getByRole("checkbox", { name: "5m" });
    fireEvent.click(onlyCheckbox);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["5m"]);
    expect(onChange).not.toHaveBeenCalledWith([]);
    // The native input must not desync from the drawn box when the toggle is
    // a minimum-one no-op: the browser flips `checked` before `change` fires.
    expect(onlyCheckbox).toBeChecked();
  });

  test("concrete checkboxes are named by their timeframe label and fire once per click", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));

    fireEvent.click(screen.getByRole("checkbox", { name: "5m" }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["1D", "5m"]);
  });
});
