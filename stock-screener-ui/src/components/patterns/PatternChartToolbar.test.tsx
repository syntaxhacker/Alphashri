// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { TFSpec } from "@/types/chartPatterns";
import { PatternChartToolbar } from "./PatternChartToolbar";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

const TFS: TFSpec[] = [
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
];

describe("PatternChartToolbar", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test("default render: title in the toolbar row, no optional controls", () => {
    render(() => <PatternChartToolbar title="RELIANCE · Bull Flag" />);
    const toolbar = screen.getByTestId("patterns-chart-toolbar");
    expect(toolbar).toBeInTheDocument();
    expect(screen.getByText("RELIANCE · Bull Flag")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-fullscreen-timeframe")).toBeNull();
    expect(screen.queryByTestId("patterns-fullscreen-asof-controls")).toBeNull();
    expect(screen.queryByTestId("patterns-fullscreen-loading")).toBeNull();
  });

  test("applies titleTestId to the title text", () => {
    render(() => <PatternChartToolbar title="RELIANCE" titleTestId="chart-title" />);
    expect(screen.getByTestId("chart-title")).toHaveTextContent("RELIANCE");
  });

  test("renders the leading node before the title", () => {
    render(() => <PatternChartToolbar title="RELIANCE" leading={<button data-testid="toolbar-back">Back</button>} />);
    const back = screen.getByTestId("toolbar-back");
    const title = screen.getByText("RELIANCE");
    expect(back).toBeInTheDocument();
    expect(title).toBeInTheDocument();
    // Leading node must come before the title in the toolbar row.
    const row = back.parentElement;
    expect(row).not.toBeNull();
    const children = Array.from(row!.children);
    expect(children.indexOf(back)).toBeLessThan(children.indexOf(title));
  });

  test("omits the timeframe selector when timeframe is null", () => {
    render(() => <PatternChartToolbar title="RELIANCE" timeframe={null} timeframes={TFS} onTimeframeChange={vi.fn()} />);
    expect(screen.queryByTestId("patterns-fullscreen-timeframe")).toBeNull();
  });

  test("omits the timeframe selector when onTimeframeChange is not provided", () => {
    render(() => <PatternChartToolbar title="RELIANCE" timeframe="1D" timeframes={TFS} />);
    expect(screen.queryByTestId("patterns-fullscreen-timeframe")).toBeNull();
  });

  test("renders the timeframe selector and forwards the selected value", async () => {
    const onTimeframeChange = vi.fn();
    render(() =>       <PatternChartToolbar
        title="RELIANCE"
        timeframe="1D"
        timeframes={TFS}
        onTimeframeChange={onTimeframeChange}
      />);
    const box = screen.getByTestId("patterns-fullscreen-timeframe");
    const select = within(box).getByRole("combobox");
    expect(select).toHaveValue("1D");
    fireEvent.change(select, { target: { value: "5m" } });
    expect(onTimeframeChange).toHaveBeenCalledTimes(1);
    expect(onTimeframeChange).toHaveBeenCalledWith("5m");
  });

  test("renders the as-of replay controls only when onAsOfChange is provided", () => {
    render(() => <PatternChartToolbar title="RELIANCE" onAsOfChange={vi.fn()} asOf="2026-09-26T10:00" fromDate="2026-09-01T09:15" />);
    expect(screen.getByTestId("patterns-fullscreen-asof-controls")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-fullscreen-asof-from")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-fullscreen-asof-to")).toBeInTheDocument();
  });

  test("as-of inputs carry aria-labels equal to their visible label text", () => {
    render(() => <PatternChartToolbar title="RELIANCE" onAsOfChange={vi.fn()} asOf="2026-09-26T10:00" fromDate="2026-09-01T09:15" />);
    const fromInput = screen.getByTestId("patterns-fullscreen-asof-from");
    const toInput = screen.getByTestId("patterns-fullscreen-asof-to");
    expect(fromInput).toHaveAttribute("aria-label", screen.getByText("From").textContent);
    expect(toInput).toHaveAttribute("aria-label", screen.getByText("As of").textContent);
  });

  test("omits the as-of controls when onAsOfChange is absent", () => {
    render(() => <PatternChartToolbar title="RELIANCE" asOf="2026-09-26T10:00" />);
    expect(screen.queryByTestId("patterns-fullscreen-asof-controls")).toBeNull();
  });

  test("debounces a complete From edit and commits with the current As of", () => {
    vi.useFakeTimers();
    const onAsOfChange = vi.fn();
    render(() =>       <PatternChartToolbar
        title="RELIANCE"
        asOf="2026-09-26T10:00"
        fromDate="2026-09-01T09:15"
        onAsOfChange={onAsOfChange}
      />);
    const fromInput = screen.getByTestId("patterns-fullscreen-asof-from");
    fireEvent.input(fromInput as HTMLInputElement, { target: { value: "2026-09-26T09:15" } });
    expect(onAsOfChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(onAsOfChange).toHaveBeenCalledTimes(1);
    expect(onAsOfChange).toHaveBeenCalledWith("2026-09-26T10:00", "2026-09-26T09:15");
  });

  test("changing As of commits on blur with (newAsOf, currentFrom)", () => {
    const onAsOfChange = vi.fn();
    render(() =>       <PatternChartToolbar
        title="RELIANCE"
        asOf="2026-09-26T10:00"
        fromDate="2026-09-01T09:15"
        onAsOfChange={onAsOfChange}
      />);
    const toInput = screen.getByTestId("patterns-fullscreen-asof-to");
    fireEvent.input(toInput as HTMLInputElement, { target: { value: "2026-09-27T10:00" } });
    expect(onAsOfChange).not.toHaveBeenCalled();
    fireEvent.blur(toInput as HTMLInputElement);
    expect(onAsOfChange).toHaveBeenCalledTimes(1);
    expect(onAsOfChange).toHaveBeenCalledWith("2026-09-27T10:00", "2026-09-01T09:15");
  });

  test("Enter commits the draft immediately", () => {
    const onAsOfChange = vi.fn();
    render(() =>       <PatternChartToolbar
        title="RELIANCE"
        asOf="2026-09-26T10:00"
        fromDate="2026-09-01T09:15"
        onAsOfChange={onAsOfChange}
      />);
    const fromInput = screen.getByTestId("patterns-fullscreen-asof-from");
    fireEvent.input(fromInput as HTMLInputElement, { target: { value: "2026-09-10T09:15" } });
    fireEvent.keyDown(fromInput as HTMLInputElement, { key: "Enter" });
    expect(onAsOfChange).toHaveBeenCalledTimes(1);
    expect(onAsOfChange).toHaveBeenCalledWith("2026-09-26T10:00", "2026-09-10T09:15");
  });

  test("invalid ordering shows an inline hint and fires nothing", () => {
    vi.useFakeTimers();
    const onAsOfChange = vi.fn();
    render(() =>       <PatternChartToolbar
        title="RELIANCE"
        asOf="2026-09-26T10:00"
        fromDate="2026-09-01T09:15"
        onAsOfChange={onAsOfChange}
      />);
    const fromInput = screen.getByTestId("patterns-fullscreen-asof-from");
    fireEvent.input(fromInput as HTMLInputElement, { target: { value: "2026-09-27T09:15" } });
    expect(screen.getByTestId("patterns-fullscreen-asof-hint")).toHaveTextContent(
      "From must be on or before the As of date",
    );
    vi.advanceTimersByTime(300);
    fireEvent.blur(fromInput as HTMLInputElement);
    expect(onAsOfChange).not.toHaveBeenCalled();
  });

  test("clearing From does not commit null mid-edit; blur commits the cleared value", () => {
    const onAsOfChange = vi.fn();
    render(() =>       <PatternChartToolbar
        title="RELIANCE"
        asOf="2026-09-26T10:00"
        fromDate="2026-09-01T09:15"
        onAsOfChange={onAsOfChange}
      />);
    const fromInput = screen.getByTestId("patterns-fullscreen-asof-from");
    fireEvent.input(fromInput as HTMLInputElement, { target: { value: "" } });
    expect(onAsOfChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId("patterns-fullscreen-asof-hint")).toBeNull();
    fireEvent.blur(fromInput as HTMLInputElement);
    expect(onAsOfChange).toHaveBeenCalledTimes(1);
    expect(onAsOfChange).toHaveBeenCalledWith("2026-09-26T10:00", null);
  });

  test("syncs the drafts when the parent applies a new as-of frame", () => {
    const [asOf, setAsOf] = createSignal<string | null>("2026-09-26T10:00");
    render(() =>       <PatternChartToolbar
        title="RELIANCE"
        asOf={asOf()}
        onAsOfChange={vi.fn()}
      />);
    const toInput = screen.getByTestId("patterns-fullscreen-asof-to") as HTMLInputElement;
    expect(toInput.value).toBe("2026-09-26T10:00");
    setAsOf("2026-09-20T10:00");
    expect(toInput.value).toBe("2026-09-20T10:00");
  });

  test("shows the loader when loading and hides it when idle", () => {
    const [loading, setLoading] = createSignal(true);
    render(() => <PatternChartToolbar title="RELIANCE" loading={loading()} />);
    expect(screen.getByTestId("patterns-fullscreen-loading")).toBeInTheDocument();
    setLoading(false);
    expect(screen.queryByTestId("patterns-fullscreen-loading")).toBeNull();
  });
});
