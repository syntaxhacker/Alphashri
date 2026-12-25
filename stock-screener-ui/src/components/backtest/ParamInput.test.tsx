// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import {render, screen, cleanup, within, fireEvent} from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { ParamInput } from "./ParamInput";
import type { StrategyParam } from "../../types/backtest";
import { BACKEND_STRATEGY_PARAM_SCHEMA } from "../../config/backtestDefaults";
import "@testing-library/jest-dom/vitest";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

function mockParam(overrides: Partial<StrategyParam> = {}): StrategyParam {
  return {
    key: "test_param",
    label: "Test Param",
    type: "number",
    default: 10,
    min: 1,
    max: 100,
    step: 1,
    ...overrides,
  };
}

describe("ParamInput", () => {
  const mockOnChange = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("NumberInput", () => {
    it("renders a NumberInput for number type", () => {
      const param = mockParam({ type: "number" });
      render(() => <ParamInput param={param} value={undefined} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(screen.getByTestId("param-test_param")).toBeInTheDocument();
    });

    it("displays default value when value is undefined", () => {
      const param = mockParam({ type: "number", default: 50 });
      render(() => <ParamInput param={param} value={undefined} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      // Input value is string
      expect(within(screen.getByTestId("param-test_param")).getByRole("spinbutton")).toHaveValue(50);
    });

    it("displays provided value", () => {
      const param = mockParam({ type: "number" });
      render(() => <ParamInput param={param} value={25} onChange={mockOnChange} />, { wrapper: Wrapper });
      expect(within(screen.getByTestId("param-test_param")).getByRole("spinbutton")).toHaveValue(25);
    });

    it("allows typing a new value", async () => {
          const param = mockParam({ type: "number" });
      render(() => <ParamInput param={param} value={10} onChange={mockOnChange} />, { wrapper: Wrapper });
      const input = within(screen.getByTestId("param-test_param")).getByRole("spinbutton");
      fireEvent.input(input, { target: { value: "30" } });
      expect(mockOnChange).toHaveBeenCalledWith(30);
    });

    it("does not write 0 when the numeric input is cleared", () => {
      const param = mockParam({ type: "number", default: 10 });
      render(() => <ParamInput param={param} value={10} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      const input = within(screen.getByTestId("param-test_param")).getByRole("spinbutton");
      fireEvent.input(input, { target: { value: "" } });
      expect(mockOnChange).not.toHaveBeenCalled();
    });

    it("still commits a real 0 typed by the user", () => {
      const param = mockParam({ type: "number", default: 10 });
      render(() => <ParamInput param={param} value={10} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      const input = within(screen.getByTestId("param-test_param")).getByRole("spinbutton");
      fireEvent.input(input, { target: { value: "0" } });
      expect(mockOnChange).toHaveBeenCalledWith(0);
    });
  });

  describe("Select input", () => {
    it("renders every option label for select type", () => {
      const param = mockParam({
        type: "select",
        options: ["option1", "option2", "option3"],
      });
      render(() => <ParamInput param={param} value={undefined} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      const options = within(screen.getByTestId("param-test_param")).getAllByRole("option");
      expect(options.map((option) => option.textContent)).toEqual([
        "option1",
        "option2",
        "option3",
      ]);
    });

    it("displays default value when value is undefined", () => {
      const param = mockParam({
        type: "select",
        options: ["opt1", "opt2"],
        default: "opt2",
      });
      render(() => <ParamInput param={param} value={undefined} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(within(screen.getByTestId("param-test_param")).getByRole("combobox")).toHaveTextContent("opt2");
    });

    it("displays provided value", () => {
      const param = mockParam({
        type: "select",
        options: ["opt1", "opt2"],
      });
      render(() => <ParamInput param={param} value="opt1" onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(within(screen.getByTestId("param-test_param")).getByRole("combobox")).toHaveTextContent("opt1");
    });

    it("calls onChange with the selected option value", () => {
      const param = mockParam({
        type: "select",
        options: ["A", "B", "C"],
      });
      render(() => <ParamInput param={param} value="A" onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      const select = within(screen.getByTestId("param-test_param")).getByRole("combobox");
      fireEvent.input(select, { target: { value: "B" } });
      expect(mockOnChange).toHaveBeenCalledWith("B");
    });

    it("maps pattern-trade slugs to friendly labels for the pattern selector", () => {
      const param = mockParam({
        key: "pattern_id",
        label: "Pattern",
        type: "select",
        options: ["bear_flag", "bull_flag"],
        default: "bear_flag",
      });
      render(() => <ParamInput param={param} value={undefined} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(within(screen.getByTestId("param-pattern_id")).getByRole("combobox")).toHaveValue(
        "Bear Flag",
      );
    });
  });

  describe("Checkbox for boolean", () => {
    it("renders a Checkbox for boolean type", () => {
      const param = mockParam({ type: "boolean" });
      render(() => <ParamInput param={param} value={undefined} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(screen.getByTestId("param-test_param")).toBeInTheDocument();
    });

    it("displays default value when value is undefined", () => {
      const param = mockParam({ type: "boolean", default: true });
      render(() => <ParamInput param={param} value={undefined} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(screen.getByTestId("param-test_param")).toBeChecked();
    });

    it("displays provided value true", () => {
      const param = mockParam({ type: "boolean" });
      render(() => <ParamInput param={param} value={true} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(screen.getByTestId("param-test_param")).toBeChecked();
    });

    it("displays provided value false", () => {
      const param = mockParam({ type: "boolean" });
      render(() => <ParamInput param={param} value={false} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(screen.getByTestId("param-test_param")).not.toBeChecked();
    });

    it("does not treat string 'false' / '0' values as checked", () => {
      const param = mockParam({ type: "boolean", default: false });
      render(() => <ParamInput param={param} value={"false"} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(screen.getByTestId("param-test_param")).not.toBeChecked();
      cleanup();
      render(() => <ParamInput param={param} value={"0"} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(screen.getByTestId("param-test_param")).not.toBeChecked();
    });

    it("treats string 'true' / '1' values as checked", () => {
      const param = mockParam({ type: "boolean", default: false });
      render(() => <ParamInput param={param} value={"true"} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(screen.getByTestId("param-test_param")).toBeChecked();
      cleanup();
      render(() => <ParamInput param={param} value={"1"} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(screen.getByTestId("param-test_param")).toBeChecked();
    });

    it("calls onChange with boolean when clicked", () => {
      const param = mockParam({ type: "boolean" });
      render(() => <ParamInput param={param} value={false} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      const checkbox = screen.getByTestId("param-test_param");
      checkbox.click();
      expect(mockOnChange).toHaveBeenCalledWith(true);
    });

    it("toggles correctly through rerender", () => {
      const param = mockParam({ type: "boolean" });
      const [value, setValue] = createSignal(false);
      render(() => <ParamInput param={param} value={value()} onChange={mockOnChange} />,
        { wrapper: Wrapper },
      );
      expect(screen.getByTestId("param-test_param")).not.toBeChecked();
      setValue(true);
      expect(screen.getByTestId("param-test_param")).toBeChecked();
    });
  });

  // Generated schema entries carry null for absent optionals (e.g. a select's
  // min/max/step, a number's options); ParamInput must treat null as undefined.
  describe("generated schema entries", () => {
    const orbParam = (key: string) => BACKEND_STRATEGY_PARAM_SCHEMA.orb.find((p) => p.key === key)!;

    it("renders a select schema entry (null min/max/step) with its default", () => {
      const param = orbParam("timeframe");
      expect(param).toMatchObject({ type: "select", options: ["1", "5", "15"], default: "5", min: null });
      render(() => <ParamInput param={param} value={undefined} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(within(screen.getByTestId("param-timeframe")).getByRole("combobox")).toHaveTextContent("5");
    });

    it("renders a number schema entry (null options) with its default and bounds", () => {
      const param = orbParam("or_minutes");
      expect(param).toMatchObject({ type: "number", options: null, default: 45, min: 15, max: 120 });
      render(() => <ParamInput param={param} value={undefined} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      const input = within(screen.getByTestId("param-or_minutes")).getByRole("spinbutton");
      expect(input).toHaveValue(45);
      expect(input).toHaveAttribute("min", "15");
      expect(input).toHaveAttribute("max", "120");
    });

    it("treats null min/max/step as undefined for a schema number entry with all-null bounds", () => {
      const param = { key: "all_null", label: "All Null", type: "number", default: 7, min: null, max: null, step: null, options: null };
      render(() => <ParamInput param={param} value={undefined} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      const input = within(screen.getByTestId("param-all_null")).getByRole("spinbutton");
      expect(input).toHaveValue(7);
      expect(input).not.toHaveAttribute("min");
      expect(input).not.toHaveAttribute("max");
    });

    it("renders a boolean schema entry (null bounds/options) with its default", () => {
      const param = orbParam("enable_shorts");
      expect(param).toMatchObject({ type: "boolean", options: null, default: false });
      render(() => <ParamInput param={param} value={undefined} onChange={mockOnChange} />, {
        wrapper: Wrapper,
      });
      expect(screen.getByTestId("param-enable_shorts")).not.toBeChecked();
    });
  });
});
