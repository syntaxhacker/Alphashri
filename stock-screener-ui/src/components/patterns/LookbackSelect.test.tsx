// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { within, cleanup, render, screen, fireEvent } from "@solidjs/testing-library";
import { LookbackSelect } from "./LookbackSelect";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});


describe("LookbackSelect", () => {
  afterEach(() => cleanup());

  test("renders the options", () => {
    render(() => <LookbackSelect value={null} onChange={vi.fn()} />);
    const select = within(screen.getByTestId("patterns-lookback-select")).getByRole("combobox");
    expect(select).toBeInTheDocument();
    for (const name of ["Auto", "60", "120", "250", "500", "1000"]) {
      expect(screen.getByRole("option", { name })).toBeInTheDocument();
    }
  });

  test("selecting 250 calls onChange(250)", async () => {
    const onChange = vi.fn();
    render(() => <LookbackSelect value={null} onChange={onChange} />);
    fireEvent.change(within(screen.getByTestId("patterns-lookback-select")).getByRole("combobox"), { target: { value: "250" } });
    expect(onChange).toHaveBeenCalledWith(250);
  });

  test("selecting Auto calls onChange(null)", async () => {
    const onChange = vi.fn();
    render(() => <LookbackSelect value={250} onChange={onChange} />);
    fireEvent.change(within(screen.getByTestId("patterns-lookback-select")).getByRole("combobox"), { target: { value: "auto" } });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  test("reflects the current value as the selected option", () => {
    render(() => <LookbackSelect value={null} onChange={vi.fn()} />);
    expect(within(screen.getByTestId("patterns-lookback-select")).getByRole("combobox")).toHaveValue("auto");
    cleanup();
    render(() => <LookbackSelect value={250} onChange={vi.fn()} />);
    expect(within(screen.getByTestId("patterns-lookback-select")).getByRole("combobox")).toHaveValue("250");
  });

  test.each([
    ["60", 60],
    ["120", 120],
    ["500", 500],
    ["1000", 1000],
  ])("selecting %s calls onChange(%i)", async (option, expected) => {
    const onChange = vi.fn();
    render(() => <LookbackSelect value={null} onChange={onChange} />);
    fireEvent.change(within(screen.getByTestId("patterns-lookback-select")).getByRole("combobox"), { target: { value: option } });
    expect(onChange).toHaveBeenCalledWith(expected);
  });

  test.each([
    ["1M", ["60", "120"], ["250", "500", "1000"]],
    ["1W", ["60", "120", "250", "500"], ["1000"]],
    ["1D", ["60", "120", "250", "500", "1000"], []],
    ["15m", ["60", "120", "250", "500", "1000"], []],
  ])("timeframe %s filters options to its backend cap", (timeframe, present, absent) => {
    render(() => <LookbackSelect value={null} onChange={vi.fn()} timeframe={timeframe} />);
    for (const name of present) {
      expect(screen.getByRole("option", { name })).toBeInTheDocument();
    }
    for (const name of absent) {
      expect(screen.queryByRole("option", { name })).not.toBeInTheDocument();
    }
  });

  test("timeframe change updates the options ladder in place", () => {
    const [timeframe, setTimeframe] = createSignal<string>("1M");
    render(() => <LookbackSelect value={null} onChange={vi.fn()} timeframe={timeframe()} />);
    expect(screen.getByRole("option", { name: "120" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "1000" })).not.toBeInTheDocument();

    setTimeframe("1D");
    expect(screen.getByRole("option", { name: "1000" })).toBeInTheDocument();
  });

  test("a custom TFSpec resolves its cap from minutes (weekly → no 1000)", () => {
    const weekly = { id: "customW", label: "customW", minutes: 10080, native: true, source_tf: null, max_lookback_days: 1825, min_bars: 52 };
    render(() => <LookbackSelect value={null} onChange={vi.fn()} timeframe={weekly} />);
    expect(screen.getByRole("option", { name: "500" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "1000" })).not.toBeInTheDocument();
  });
});
