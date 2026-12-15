// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, fireEvent, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import type { TFSpec } from "@/types/chartPatterns";
import { ALL_TIMEFRAMES_VALUE, FALLBACK_TIMEFRAMES, TimeframeSelect } from "./TimeframeSelect";

const TFS: TFSpec[] = [
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
];

describe("TimeframeSelect", () => {
  afterEach(() => cleanup());

  test("renders the selected timeframe summary", () => {
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={vi.fn()} />);
    expect(screen.getByTestId("patterns-timeframe-select")).toHaveTextContent("Timeframe · 1D");
  });

  test("summarises a multi selection by count", () => {
    render(() => <TimeframeSelect timeframes={TFS} value={["1D", "5m", "15m"]} onChange={vi.fn()} />);
    expect(screen.getByTestId("patterns-timeframe-select")).toHaveTextContent("Timeframe · 3 timeframes");
  });

  test("joins a two-timeframe summary with comma-space", () => {
    render(() => <TimeframeSelect timeframes={TFS} value={["5m", "1D"]} onChange={vi.fn()} />);
    expect(screen.getByTestId("patterns-timeframe-select")).toHaveTextContent("Timeframe · 1D, 5m");
  });

  // The live ladder sorts 15m before 1D, so registry order reads "15m, 1D"
  // even though List/Grid scan the 1D primary — the summary must lead with
  // the primary so the button never implies the last-ticked TF is in front.
  test("summarises a two-timeframe selection primary-first, not in registry order", () => {
    render(() => (
      <TimeframeSelect
        timeframes={FALLBACK_TIMEFRAMES}
        value={["15m", "1D"]}
        primaryTimeframe="1D"
        onChange={vi.fn()}
      />
    ));
    expect(screen.getByTestId("patterns-timeframe-select")).toHaveTextContent("Timeframe · 1D, 15m");

    cleanup();
    render(() => (
      <TimeframeSelect timeframes={TFS} value={["5m", "15m"]} primaryTimeframe="15m" onChange={vi.fn()} />
    ));
    expect(screen.getByTestId("patterns-timeframe-select")).toHaveTextContent("Timeframe · 15m, 5m");
  });

  test("primary summary and menu tag follow the primary when it changes", async () => {
    const [primary, setPrimary] = createSignal("1D");
    render(() => (
      <TimeframeSelect
        timeframes={TFS}
        value={["1D", "15m"]}
        primaryTimeframe={primary()}
        onChange={vi.fn()}
        allowAll
      />
    ));
    const trigger = screen.getByTestId("patterns-timeframe-select");
    expect(trigger).toHaveTextContent("Timeframe · 1D, 15m");
    fireEvent.click(trigger);

    const row1d = screen.getByTestId("patterns-timeframe-option-1D");
    // The tag is visual only: the row's accessible name stays the bare label.
    expect(row1d).toHaveAttribute("aria-label", "1D");
    expect(within(row1d).getByTestId("patterns-timeframe-primary-tag")).toHaveTextContent(
      "· primary for List/Grid",
    );
    expect(
      within(screen.getByTestId("patterns-timeframe-option-15m")).queryByTestId(
        "patterns-timeframe-primary-tag",
      ),
    ).toBeNull();

    setPrimary("15m");
    expect(trigger).toHaveTextContent("Timeframe · 15m, 1D");
    expect(
      within(screen.getByTestId("patterns-timeframe-option-15m")).getByTestId(
        "patterns-timeframe-primary-tag",
      ),
    ).toHaveTextContent("· primary for List/Grid");
    expect(within(row1d).queryByTestId("patterns-timeframe-primary-tag")).toBeNull();
  });

  test("a single-timeframe selection shows no primary tag (no ambiguity to resolve)", async () => {
    render(() => (
      <TimeframeSelect timeframes={TFS} value={["1D"]} primaryTimeframe="1D" onChange={vi.fn()} allowAll />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    expect(screen.queryByTestId("patterns-timeframe-primary-tag")).toBeNull();
  });

  test("toggles a timeframe on in catalog order", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    fireEvent.click(screen.getByTestId("patterns-timeframe-option-15m"));
    expect(onChange).toHaveBeenCalledWith(["1D", "15m"]);
  });

  test("toggles a selected timeframe off", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D", "5m"]} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    fireEvent.click(screen.getByTestId("patterns-timeframe-option-5m"));
    expect(onChange).toHaveBeenCalledWith(["1D"]);
  });

  test("never emits an empty selection: unchecking the only TF falls back to the default", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    fireEvent.click(screen.getByTestId("patterns-timeframe-option-1D"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["1D"]);
    expect(onChange).not.toHaveBeenCalledWith([]);
  });

  test("unchecking the only TF falls back to the preferred fallback timeframe (selection unchanged)", async () => {
    const onChange = vi.fn();
    render(() => (
      <TimeframeSelect timeframes={TFS} value={["5m"]} onChange={onChange} fallbackTimeframe="5m" />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    fireEvent.click(screen.getByTestId("patterns-timeframe-option-5m"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["5m"]);
    expect(onChange).not.toHaveBeenCalledWith([]);
  });

  test("unchecking the last known TF never emits empty when the selection also holds an unknown id", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["bogus", "5m"]} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    fireEvent.click(screen.getByTestId("patterns-timeframe-option-5m"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(["1D"]);
    expect(onChange).not.toHaveBeenCalledWith([]);
  });

  test("offers All timeframes only when allowAll is set (matrix-only scoping)", async () => {
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    expect(screen.queryByTestId("patterns-timeframe-option-all")).toBeNull();

    cleanup();
    render(() => (
      <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={vi.fn()} allowAll />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    expect(screen.getByTestId("patterns-timeframe-option-all")).toHaveTextContent("All timeframes");
  });

  test("menu subtext explains additive concrete picks and the All sentinel (allowAll only)", async () => {
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    expect(screen.queryByTestId("patterns-timeframe-multi-hint")).toBeNull();

    cleanup();
    render(() => (
      <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={vi.fn()} allowAll />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    const hint = screen.getByTestId("patterns-timeframe-multi-hint");
    expect(hint).toHaveTextContent("One or more · All shows every timeframe in place");
    expect(screen.getByTestId("patterns-timeframe-option-all")).toContainElement(hint);
  });

  test("clicking All timeframes emits the all sentinel alone", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    fireEvent.click(screen.getByTestId("patterns-timeframe-option-all"));
    expect(onChange).toHaveBeenCalledWith([ALL_TIMEFRAMES_VALUE]);
    expect(ALL_TIMEFRAMES_VALUE).toBe("all");
  });

  test("clicking All—and emitting the sentinel—closes the menu", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    expect(screen.getByTestId("patterns-timeframe-dropdown")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("patterns-timeframe-option-all"));

    expect(onChange).toHaveBeenCalledWith([ALL_TIMEFRAMES_VALUE]);
    expect(screen.queryByTestId("patterns-timeframe-dropdown")).toBeNull();
  });

  test("toggling All off back to a concrete timeframe keeps the menu open", async () => {
    const onChange = vi.fn();
    render(() => (
      <TimeframeSelect timeframes={TFS} value={[ALL_TIMEFRAMES_VALUE]} onChange={onChange} allowAll />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));

    fireEvent.click(screen.getByTestId("patterns-timeframe-option-all"));

    expect(onChange).toHaveBeenCalledWith(["1D"]);
    expect(screen.getByTestId("patterns-timeframe-dropdown")).toBeInTheDocument();
  });

  test("clicking a concrete timeframe keeps the menu open for additive picks", async () => {
    const onChange = vi.fn();
    render(() => <TimeframeSelect timeframes={TFS} value={["1D"]} onChange={onChange} allowAll />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));

    fireEvent.click(screen.getByTestId("patterns-timeframe-option-5m"));

    expect(onChange).toHaveBeenCalledWith(["1D", "5m"]);
    expect(screen.getByTestId("patterns-timeframe-dropdown")).toBeInTheDocument();
  });

  test("summarises the all sentinel as All timeframes, not a bare count", () => {
    render(() => (
      <TimeframeSelect timeframes={TFS} value={[ALL_TIMEFRAMES_VALUE]} onChange={vi.fn()} allowAll />
    ));
    expect(screen.getByTestId("patterns-timeframe-select")).toHaveTextContent(
      "Timeframe · All timeframes",
    );
  });

  test("clicking a concrete timeframe while all is active exits all to that timeframe", async () => {
    const onChange = vi.fn();
    render(() => (
      <TimeframeSelect timeframes={TFS} value={[ALL_TIMEFRAMES_VALUE]} onChange={onChange} allowAll />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    fireEvent.click(screen.getByTestId("patterns-timeframe-option-5m"));
    expect(onChange).toHaveBeenCalledWith(["5m"]);
  });

  test("clicking All when every concrete timeframe is selected emits the all sentinel alone", async () => {
    const onChange = vi.fn();
    render(() => (
      <TimeframeSelect timeframes={TFS} value={["1D", "5m", "15m"]} onChange={onChange} allowAll />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    fireEvent.click(screen.getByTestId("patterns-timeframe-option-all"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith([ALL_TIMEFRAMES_VALUE]);
  });

  test("toggling All off falls back to the preferred fallback timeframe, not the default", async () => {
    const onChange = vi.fn();
    render(() => (
      <TimeframeSelect
        timeframes={TFS}
        value={[ALL_TIMEFRAMES_VALUE]}
        onChange={onChange}
        allowAll
        fallbackTimeframe="5m"
      />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    fireEvent.click(screen.getByTestId("patterns-timeframe-option-all"));
    expect(onChange).toHaveBeenCalledWith(["5m"]);
  });

  test("clicking All while all is active falls back to a single concrete timeframe", async () => {
    const onChange = vi.fn();
    render(() => (
      <TimeframeSelect timeframes={TFS} value={[ALL_TIMEFRAMES_VALUE]} onChange={onChange} allowAll />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    fireEvent.click(screen.getByTestId("patterns-timeframe-option-all"));
    expect(onChange).toHaveBeenCalledWith(["1D"]);
  });

  test("dropdown list is tall enough for the full ladder without scrolling", async () => {
    render(() => (
      <TimeframeSelect timeframes={[]} value={["1D"]} onChange={vi.fn()} allowAll />
    ));
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    const list = screen.getByTestId("patterns-timeframe-dropdown-list");
    expect(list.className).toContain("max-h-[min(400px,calc(100dvh-120px))]");
    expect(list.className).toContain("overflow-y-auto");
    // All + every fallback timeframe (incl. the last row, 1M) is in the list.
    expect(screen.getAllByTestId(/patterns-timeframe-option-/)).toHaveLength(
      FALLBACK_TIMEFRAMES.length + 1,
    );
    expect(screen.getByTestId("patterns-timeframe-option-1M")).toHaveTextContent("1M");
  });

  test("falls back to the frozen ladder when the catalog is empty", async () => {
    render(() => <TimeframeSelect timeframes={[]} value={["1D"]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByTestId("patterns-timeframe-select"));
    expect(screen.getAllByTestId(/patterns-timeframe-option-/)).toHaveLength(
      FALLBACK_TIMEFRAMES.length,
    );
  });
});
