// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import type { PatternFilters } from "@/types/chartPatterns";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import {
  FILTER_SECTIONS,
  PatternFilterRail,
  type PatternFilterRailProps,
} from "./PatternFilterRail";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

const FILTERS: PatternFilters = { ...DEFAULT_PATTERN_FILTERS };

function makeProps(overrides: Partial<PatternFilterRailProps> = {}): PatternFilterRailProps {
  return {
    patterns: [
      { pattern_id: "falling_wedge", name: "Falling Wedge", family: "reversal", direction: "bullish", description: "" },
    ],
    results: [
      {
        id: 1,
        symbol: "IRCON",
        name: null,
        timeframe: "1D",
        pattern_id: "falling_wedge",
        pattern_name: "Falling Wedge",
        family: "reversal",
        direction: "bullish",
        status: "confirmed",
        quality: "strong",
        confidence: 70,
        start_date: "2026-01-01",
        end_date: "2026-02-01",
        start_price: 100,
        end_price: 110,
        breakout_level: 110,
        target: 120,
        stop: 95,
        rr: 2,
        bars_ago: 1,
        volume_confirmed: true,
        trendlines: [],
        notes: "",
      },
      {
        id: 2,
        symbol: "TCS",
        name: null,
        timeframe: "1D",
        pattern_id: "ascending_channel",
        pattern_name: "Ascending Channel",
        family: "continuation",
        direction: "bullish",
        status: "forming",
        quality: "fair",
        confidence: 60,
        start_date: "2026-01-01",
        end_date: "2026-02-01",
        start_price: 100,
        end_price: 110,
        breakout_level: 110,
        target: 120,
        stop: 95,
        rr: 2,
        bars_ago: 2,
        volume_confirmed: false,
        trendlines: [],
        notes: "",
      },
    ],
    filters: { ...FILTERS },
    setFilter: vi.fn(),
    resetFilters: vi.fn(),
    applyFilters: vi.fn(),
    ...overrides,
  };
}


/** Open a MultiSelect and click one of its options, scoped to its own listbox
 * (the presets Select also exposes a "Bearish" option, and closing popups can
 * briefly leave two listboxes mounted). The local MultiSelect opens its
 * listbox on focus/click of the combobox input. */
function pickMultiOption(selectTestId: string, name: string | RegExp) {
  const root = screen.getByTestId(selectTestId);
  const combo = within(root).getByRole("combobox");
  fireEvent.click(combo);
  const listbox = within(root).getByRole("listbox");
  const option = within(listbox).getByRole("option", { name });
  fireEvent.click(within(option).getByRole("checkbox"));
}

describe("PatternFilterRail", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  test("renders all control groups", () => {
    render(() => <PatternFilterRail {...makeProps()} />);
    expect(screen.getByTestId("patterns-filter-rail")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-presets")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-preset-select")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-family-select")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-direction-select")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-status-select")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-setup-state-select")).toBeInTheDocument();
    expect(within(screen.getByTestId("patterns-quality-select")).getByRole("combobox")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-formed-within")).toBeInTheDocument();
    expect(within(screen.getByTestId("patterns-filter-formed-within-select")).getByRole("combobox")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-sort")).toBeInTheDocument();
    expect(within(screen.getByTestId("patterns-filter-sort-select")).getByRole("combobox")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-history")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-history-3")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-min-base")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-max-range")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-min-confidence")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-min-breakout")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-volume-confirmed")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-reset")).toBeInTheDocument();
  });

  // Every rail select/combobox/spinbutton needs an accessible name (axe
  // `label` / `select-name`): the section headings are plain text, so each
  // control carries its heading text as its aria-label.
  test("every rail control is reachable by its section-heading accessible name", () => {
    render(() => <PatternFilterRail {...makeProps()} />);
    for (const name of [
      "Presets",
      "Pattern family",
      "Direction",
      "Status",
      "Setup state",
      "Shape quality",
      "Formed within (bars)",
      "Sort",
      "Base length (days)",
    ]) {
      expect(screen.getByRole("combobox", { name }), name).toBeInTheDocument();
    }
    for (const name of [
      "Range ≤ %",
      "52W gap ≤ %",
      "Range pos ≥ %",
      "Score ≥",
      "Breakout ≥",
      "Rel vol ≥",
      "Volume ≥ M",
      "10d avg vol ≥ K",
    ]) {
      expect(screen.getByRole("spinbutton", { name }), name).toBeInTheDocument();
    }
    expect(screen.getByRole("textbox", { name: "Find a pattern" })).toBeInTheDocument();
  });

  test("sequence selects carry their visible text as accessible names", () => {
    const props = makeProps({
      filters: { ...FILTERS, pattern_id: ["consolidation", "rising_wedge"], sequence: true },
    });
    render(() => <PatternFilterRail {...props} />);
    expect(screen.getByRole("combobox", { name: "Max gap" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Last step ≤" })).toBeInTheDocument();
  });

  test("renders all 49 catalog pattern sub-filter chips", () => {
    render(() => <PatternFilterRail {...makeProps()} />);
    expect(screen.getAllByTestId(/^patterns-filter-pattern-/)).toHaveLength(49);
    expect(screen.getByTestId("patterns-filter-pattern-ascending_channel")).toHaveTextContent(
      "Ascending Channel (1)",
    );
    expect(screen.getByTestId("patterns-filter-pattern-bull_flag")).toHaveTextContent("Bull Flag (0)");
  });

  test("pattern chips render full labels without mid-label ellipsis (panel layout)", () => {
    render(() => <PatternFilterRail {...makeProps({ layout: "panel" })} />);
    const cases: Array<[string, string]> = [
      ["ascending_channel", "Ascending Channel"],
      ["descending_triangle", "Descending Triangle"],
      ["curve_bearish", "Curve Pattern (Bearish)"],
    ];
    for (const [id, label] of cases) {
      const chip = screen.getByTestId(`patterns-filter-pattern-${id}`);
      expect(chip).toHaveTextContent(`${label} (`);
      const labelEl = Array.from(chip.querySelectorAll("*")).find(
        (el) => el.children.length === 0 && el.textContent === label,
      );
      expect(labelEl?.textContent).toBe(label);
      expect(labelEl).not.toHaveClass("truncate");
      // Chips size to their content and wrap to the next row instead of
      // being squeezed into fixed-width tracks that ellipsise the label.
      expect(chip.className).toContain("flex-none");
      expect(chip.className).toContain("max-w-full");
      expect(chip.parentElement?.className).toContain("flex-wrap");
      expect(chip.parentElement?.className).not.toContain("118px");
    }
  });

  test("pattern chips carry the full pattern name as title (truncated label hover)", () => {
    render(() => <PatternFilterRail {...makeProps()} />);
    expect(screen.getByTestId("patterns-filter-pattern-ascending_channel")).toHaveAttribute(
      "title",
      "Ascending Channel",
    );
    expect(screen.getByTestId("patterns-filter-pattern-falling_wedge")).toHaveAttribute(
      "title",
      "Falling Wedge",
    );
    for (const chip of screen.getAllByTestId(/^patterns-filter-pattern-/)) {
      expect(chip.getAttribute("title")?.length).toBeGreaterThan(0);
    }
  });

  test("prefers summary counts for pattern chips beyond the current page", () => {
    const props = makeProps({
      summary: {
        scanned: 500,
        patterns: 312,
        in_view: 312,
        confirmed: 200,
        bullish: 150,
        bearish: 80,
        data_through: "2026-09-26",
        pattern_counts: { bull_flag: 12, falling_wedge: 300 },
        family_counts: { reversal: 300, continuation: 12 },
      },
    });
    render(() => <PatternFilterRail {...props} />);
    expect(screen.getByTestId("patterns-filter-pattern-bull_flag")).toHaveTextContent("Bull Flag (12)");
    expect(screen.getByTestId("patterns-filter-pattern-falling_wedge")).toHaveTextContent(
      "Falling Wedge (300)",
    );
  });

  test("groups large pattern, family and selected counts", async () => {
    const props = makeProps({
      summary: {
        scanned: 500,
        patterns: 312,
        in_view: 312,
        confirmed: 200,
        bullish: 150,
        bearish: 80,
        data_through: "2026-09-26",
        pattern_counts: { falling_wedge: 1234567 },
        family_counts: { reversal: 1234567 },
      },
      filters: {
        ...FILTERS,
        pattern_id: Array.from({ length: 1234 }, (_, i) => `pattern_${i}`),
      },
    });
    render(() => <PatternFilterRail {...props} />);
    expect(screen.getByTestId("patterns-filter-pattern-falling_wedge")).toHaveTextContent(
      "Falling Wedge (12,34,567)",
    );
    expect(screen.getByText("1,234 selected")).toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId("patterns-family-select")).getByRole("combobox"));
    expect(await screen.findByRole("option", { name: "Reversal (12,34,567)" })).toBeInTheDocument();
  });

  test("prefers summary family counts and falls back to page counts per family", async () => {
    const props = makeProps({
      summary: {
        scanned: 500,
        patterns: 312,
        in_view: 312,
        confirmed: 200,
        bullish: 150,
        bearish: 80,
        data_through: "2026-09-26",
        pattern_counts: { falling_wedge: 300, ascending_channel: 12 },
        family_counts: { reversal: 300, continuation: 12 },
      },
    });
    render(() => <PatternFilterRail {...props} />);
    fireEvent.click(within(screen.getByTestId("patterns-family-select")).getByRole("combobox"));
    expect(await screen.findByRole("option", { name: "Reversal (300)" })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "Continuation (12)" })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "Curve & Cup (0)" })).toBeInTheDocument();
  });

  test("falls back to page counts when no summary is provided", async () => {
    render(() => <PatternFilterRail {...makeProps({ summary: null })} />);
    fireEvent.click(within(screen.getByTestId("patterns-family-select")).getByRole("combobox"));
    expect(await screen.findByRole("option", { name: "Reversal (1)" })).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-pattern-ascending_channel")).toHaveTextContent(
      "Ascending Channel (1)",
    );
  });

  test("pattern tiles render the reference image when available", () => {
    const props = makeProps({
      images: { ascending_channel: "/api/chart-patterns/image/ascending_channel" },
    });
    render(() => <PatternFilterRail {...props} />);
    const img = screen.getByTestId("pattern-image-ascending_channel");
    expect(img).toHaveAttribute("src", "/api/chart-patterns/image/ascending_channel");
  });

  test("toggles a specific pattern into pattern_id", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    fireEvent.click(screen.getByTestId("patterns-filter-pattern-ascending_channel"));
    expect(props.setFilter).toHaveBeenCalledWith("pattern_id", ["ascending_channel"]);
  });

  test("removes an already-selected specific pattern", async () => {
    const props = makeProps({ filters: { ...FILTERS, pattern_id: ["ascending_channel"] } });
    render(() => <PatternFilterRail {...props} />);
    fireEvent.click(screen.getByTestId("patterns-filter-pattern-ascending_channel"));
    expect(props.setFilter).toHaveBeenCalledWith("pattern_id", []);
  });

  test("toggles family / direction / status filters", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    await pickMultiOption("patterns-family-select", /^Reversal/);
    expect(props.setFilter).toHaveBeenCalledWith("family", ["reversal"]);
    await pickMultiOption("patterns-direction-select", "Bearish");
    expect(props.setFilter).toHaveBeenCalledWith("direction", ["bearish"]);
    await pickMultiOption("patterns-status-select", "Confirmed");
    expect(props.setFilter).toHaveBeenCalledWith("status", ["confirmed"]);
  });

  test("direction placeholder names a single staged direction instead of a count", () => {
    const one = makeProps({ filters: { ...FILTERS, direction: ["bullish"] } });
    render(() => <PatternFilterRail {...one} />);
    expect(within(screen.getByTestId("patterns-direction-select")).getByRole("combobox")).toHaveAttribute(
      "placeholder",
      "Bullish",
    );

    cleanup();
    const both = makeProps({ filters: { ...FILTERS, direction: ["bullish", "bearish"] } });
    render(() => <PatternFilterRail {...both} />);
    expect(within(screen.getByTestId("patterns-direction-select")).getByRole("combobox")).toHaveAttribute(
      "placeholder",
      "2 selected",
    );

    cleanup();
    render(() => <PatternFilterRail {...makeProps()} />);
    expect(within(screen.getByTestId("patterns-direction-select")).getByRole("combobox")).toHaveAttribute(
      "placeholder",
      "Any direction",
    );
  });

  test("toggles a setup-state value and removes an already-selected one", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    await pickMultiOption("patterns-setup-state-select", "Armed");
    expect(props.setFilter).toHaveBeenCalledWith("display_statuses", ["armed"]);

    cleanup();
    const selected = makeProps({
      filters: { ...FILTERS, display_statuses: ["armed"] },
    });
    render(() => <PatternFilterRail {...selected} />);
    await pickMultiOption("patterns-setup-state-select", "Armed");
    expect(selected.setFilter).toHaveBeenCalledWith("display_statuses", []);
  });

  test("removes an already-selected family", async () => {
    const props = makeProps({ filters: { ...FILTERS, family: ["reversal"] } });
    render(() => <PatternFilterRail {...props} />);
    await pickMultiOption("patterns-family-select", /^Reversal/);
    expect(props.setFilter).toHaveBeenCalledWith("family", []);
  });

  test("changes quality and formed-within", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-quality-select")).getByRole("combobox"), { target: { value: "strong" } });
    expect(props.setFilter).toHaveBeenCalledWith("quality", "strong");
    fireEvent.change(within(screen.getByTestId("patterns-filter-formed-within-select")).getByRole("combobox"), { target: { value: "5" } });
    expect(props.setFilter).toHaveBeenCalledWith("formed_within_bars", 5);
  });

  test("formed-within presets include 1 and 60", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-filter-formed-within-select")).getByRole("combobox"), { target: { value: "1" } });
    expect(props.setFilter).toHaveBeenCalledWith("formed_within_bars", 1);
    fireEvent.change(within(screen.getByTestId("patterns-filter-formed-within-select")).getByRole("combobox"), { target: { value: "60" } });
    expect(props.setFilter).toHaveBeenCalledWith("formed_within_bars", 60);
  });

  test("selects the newest-first sort", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-filter-sort-select")).getByRole("combobox"), { target: { value: "newest" } });
    expect(props.setFilter).toHaveBeenCalledWith("sort", "newest");
  });

  test("selects the confidence sort", async () => {
    const props = makeProps({ filters: { ...FILTERS, sort: "newest" } });
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-filter-sort-select")).getByRole("combobox"), { target: { value: "confidence" } });
    expect(props.setFilter).toHaveBeenCalledWith("sort", "confidence");
  });

  test("selects the breakout (High conviction) sort", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    const combobox = within(screen.getByTestId("patterns-filter-sort-select")).getByRole("combobox") as HTMLSelectElement;
    expect([...combobox.options].map((o) => o.textContent?.trim())).toContain("High conviction");
    fireEvent.change(combobox, { target: { value: "breakout" } });
    expect(props.setFilter).toHaveBeenCalledWith("sort", "breakout");
  });

  test("toggles volume confirmed and resets", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    fireEvent.click(screen.getByTestId("patterns-volume-confirmed"));
    expect(props.setFilter).toHaveBeenCalledWith("volume_confirmed", true);
    fireEvent.click(screen.getByTestId("patterns-reset"));
    expect(props.resetFilters).toHaveBeenCalledTimes(1);
  });

  test("sets the base-length preset", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-filter-min-base-select")).getByRole("combobox"), { target: { value: "90" } });
    expect(props.setFilter).toHaveBeenCalledWith("min_base_days", 90);
  });

  test("clears the base-length preset back to Any", async () => {
    const props = makeProps({ filters: { ...FILTERS, min_base_days: 90 } });
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-filter-min-base-select")).getByRole("combobox"), { target: { value: "any" } });
    expect(props.setFilter).toHaveBeenCalledWith("min_base_days", null);
  });

  test("enters a max range percentage", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    const input = within(screen.getByTestId("patterns-filter-max-range")).getByRole("spinbutton");
    fireEvent.input(input, { target: { value: "20" } });
    expect(props.setFilter).toHaveBeenLastCalledWith("max_range_pct", 20);
  });

  test("ignores partial numeric input instead of storing NaN", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    const input = within(screen.getByTestId("patterns-filter-max-range")).getByRole("spinbutton");
    fireEvent.input(input, { target: { value: "-" } });
    expect(props.setFilter).not.toHaveBeenCalledWith("max_range_pct", expect.anything());
  });

  test("renders the sort dropdown", () => {
    render(() => <PatternFilterRail {...makeProps()} />);
    expect(within(screen.getByTestId("patterns-filter-sort-select")).getByRole("combobox")).toBeInTheDocument();
  });

  test("sort dropdown offers Closest to trigger", () => {
    render(() => <PatternFilterRail {...makeProps()} />);
    const select = within(screen.getByTestId("patterns-filter-sort-select")).getByRole("combobox");
    expect(within(select).getByRole("option", { name: "Closest to trigger" })).toBeInTheDocument();
  });

  test("enters a 52W gap percentage", () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    const input = within(screen.getByTestId("patterns-filter-max-52w-gap")).getByRole("spinbutton");
    fireEvent.input(input, { target: { value: "3" } });
    expect(props.setFilter).toHaveBeenLastCalledWith("max_52w_gap", 3);
  });

  test("clearing the 52W gap input stores null", () => {
    const props = makeProps({ filters: { ...FILTERS, max_52w_gap: 3 } });
    render(() => <PatternFilterRail {...props} />);
    const input = within(screen.getByTestId("patterns-filter-max-52w-gap")).getByRole("spinbutton");
    fireEvent.input(input, { target: { value: "" } });
    expect(props.setFilter).toHaveBeenCalledWith("max_52w_gap", null);
  });

  test("ignores partial 52W gap input instead of storing NaN", () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    const input = within(screen.getByTestId("patterns-filter-max-52w-gap")).getByRole("spinbutton");
    fireEvent.input(input, { target: { value: "-" } });
    expect(props.setFilter).not.toHaveBeenCalledWith("max_52w_gap", expect.anything());
  });

  test("panel layout renders the 52W gap control", () => {
    render(() => <PatternFilterRail {...makeProps({ layout: "panel" })} />);
    expect(screen.getByTestId("patterns-filter-max-52w-gap")).toBeInTheDocument();
  });

  test("clicking a preset calls applyFilters with its patch", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-preset-select-input")).getByRole("combobox"), { target: { value: "builtin:fresh_reversals" } });
    expect(props.applyFilters).toHaveBeenCalledWith({
      family: ["reversal"],
      formed_within_bars: 3,
      sort: "newest",
    });
  });

  test("rail layout shows Reset; panel layout hides it", () => {
    render(() => <PatternFilterRail {...makeProps()} />);
    expect(screen.getByTestId("patterns-reset")).toBeInTheDocument();
    cleanup();
    render(() => <PatternFilterRail {...makeProps({ layout: "panel" })} />);
    expect(screen.queryByTestId("patterns-reset")).not.toBeInTheDocument();
  });

  test("panel layout groups the sheet into four tasks under a sticky nav", () => {
    render(() => <PatternFilterRail {...makeProps({ layout: "panel" })} />);
    const nav = screen.getByTestId("patterns-filter-section-nav");
    expect(nav).toHaveClass("sticky");
    for (const section of FILTER_SECTIONS) {
      expect(screen.getByTestId(`patterns-filter-section-${section.id}`)).toHaveTextContent(
        section.label,
      );
      expect(screen.getByTestId(`patterns-filter-group-${section.id}`)).toBeInTheDocument();
    }
    // Grouping never unmounts controls: the Advanced region stays behind its
    // collapsed toggle and every section is still reachable in the scroll.
    expect(screen.getByTestId("patterns-filter-group-price-volume")).toContainElement(
      screen.getByTestId("patterns-filter-advanced"),
    );
  });

  test("panel layout renders every control group", () => {
    render(() => <PatternFilterRail {...makeProps({ layout: "panel" })} />);
    expect(screen.getByTestId("patterns-filter-rail")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-presets")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-family-select")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-direction-select")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-status-select")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-setup-state-select")).toBeInTheDocument();
    expect(within(screen.getByTestId("patterns-quality-select")).getByRole("combobox")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-formed-within")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-sort")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-min-base")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-max-range")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-volume-confirmed")).toBeInTheDocument();
  });

  test("clearing quality back to Any stores null", async () => {
    const props = makeProps({ filters: { ...FILTERS, quality: "strong" } });
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-quality-select")).getByRole("combobox"), { target: { value: "any" } });
    expect(props.setFilter).toHaveBeenCalledWith("quality", null);
  });

  test("formed-within dropdown sets the value", () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-filter-formed-within-select")).getByRole("combobox"), { target: { value: "10" } });
    expect(props.setFilter).toHaveBeenCalledWith("formed_within_bars", 10);
  });

  test("choosing Any in the formed-within dropdown stores null", () => {
    const props = makeProps({ filters: { ...FILTERS, formed_within_bars: 10 } });
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-filter-formed-within-select")).getByRole("combobox"), { target: { value: "any" } });
    expect(props.setFilter).toHaveBeenCalledWith("formed_within_bars", null);
  });

  test("toggling volume confirmed off stores null", async () => {
    const props = makeProps({ filters: { ...FILTERS, volume_confirmed: true } });
    render(() => <PatternFilterRail {...props} />);
    fireEvent.click(screen.getByTestId("patterns-volume-confirmed"));
    expect(props.setFilter).toHaveBeenCalledWith("volume_confirmed", null);
  });

  test("sets the 30-day base-length preset", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-filter-min-base-select")).getByRole("combobox"), { target: { value: "30" } });
    expect(props.setFilter).toHaveBeenCalledWith("min_base_days", 30);
  });

  test("clearing the max range input stores null", () => {
    const props = makeProps({ filters: { ...FILTERS, max_range_pct: 20 } });
    render(() => <PatternFilterRail {...props} />);
    const input = within(screen.getByTestId("patterns-filter-max-range")).getByRole("spinbutton");
    fireEvent.input(input, { target: { value: "" } });
    expect(props.setFilter).toHaveBeenCalledWith("max_range_pct", null);
  });

  test("removes an already-selected direction and status", async () => {
    const props = makeProps({
      filters: { ...FILTERS, direction: ["bullish"], status: ["confirmed"] },
    });
    render(() => <PatternFilterRail {...props} />);
    await pickMultiOption("patterns-direction-select", "Bullish");
    expect(props.setFilter).toHaveBeenCalledWith("direction", []);
    await pickMultiOption("patterns-status-select", "Confirmed");
    expect(props.setFilter).toHaveBeenCalledWith("status", []);
  });

  test("enters a range-pos percentage", () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    const input = within(screen.getByTestId("patterns-filter-min-range-pos")).getByRole("spinbutton");
    fireEvent.input(input, { target: { value: "80" } });
    expect(props.setFilter).toHaveBeenLastCalledWith("min_range_pos", 80);
  });

  test("clearing the range-pos input stores null", () => {
    const props = makeProps({ filters: { ...FILTERS, min_range_pos: 80 } });
    render(() => <PatternFilterRail {...props} />);
    const input = within(screen.getByTestId("patterns-filter-min-range-pos")).getByRole("spinbutton");
    fireEvent.input(input, { target: { value: "" } });
    expect(props.setFilter).toHaveBeenCalledWith("min_range_pos", null);
  });

  test("selects the range_pos (Near breakout) sort", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-filter-sort-select")).getByRole("combobox"), { target: { value: "range_pos" } });
    expect(props.setFilter).toHaveBeenCalledWith("sort", "range_pos");
  });

  test("selects the distance (Closest to trigger) sort", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    fireEvent.change(within(screen.getByTestId("patterns-filter-sort-select")).getByRole("combobox"), { target: { value: "distance" } });
    expect(props.setFilter).toHaveBeenCalledWith("sort", "distance");
  });

  test("shows an unmappable header sort honestly as a table-only option", async () => {
    // The Filters modal seeds a `__header__:` pseudo value when the live
    // table sort (here Age descending) has no rail equivalent.
    const props = makeProps({
      layout: "panel",
      filters: { ...FILTERS, sort: "__header__:bars_ago:desc" as PatternFilters["sort"] },
    });
    render(() => <PatternFilterRail {...props} />);
    const combo = within(screen.getByTestId("patterns-filter-sort-select")).getByRole("combobox") as HTMLSelectElement;
    expect(combo.value).toBe("__header__:bars_ago:desc");
    const optionTexts = Array.from(combo.options).map((o) => o.textContent ?? "");
    expect(optionTexts).toContain("Age ▼ (table only)");
    expect(optionTexts).toContain("Confidence");
    // Picking a real rail sort writes it through as the modal draft sort.
    fireEvent.change(combo, { target: { value: "confidence" } });
    expect(props.setFilter).toHaveBeenCalledWith("sort", "confidence");
  });

  test("shows the match-in-order switch with 2+ patterns selected", () => {
    const props = makeProps({
      patterns: [
        { pattern_id: "consolidation", name: "Consolidation", family: "continuation", direction: "neutral", description: "" },
        { pattern_id: "rising_wedge", name: "Rising Wedge", family: "reversal", direction: "bearish", description: "" },
      ],
      filters: { ...FILTERS, pattern_id: ["consolidation", "rising_wedge"] },
    });
    render(() => <PatternFilterRail {...props} />);
    expect(screen.getByTestId("patterns-filter-sequence")).toBeInTheDocument();
  });

  test("selects 3 patterns per symbol", async () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    fireEvent.click(screen.getByTestId("patterns-filter-history-3"));
    expect(props.setFilter).toHaveBeenCalledWith("history", 3);
  });

  test("renders the Volume scan inputs", () => {
    render(() => <PatternFilterRail {...makeProps()} />);
    expect(screen.getByText("Volume scan")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-min-rel-volume")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-min-volume-m")).toBeInTheDocument();
    expect(screen.getByText("Rel vol ≥")).toBeInTheDocument();
    expect(screen.getByText("Volume ≥ M")).toBeInTheDocument();
  });

  test("enters rel-vol and volume thresholds", () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    const relVol = within(screen.getByTestId("patterns-filter-min-rel-volume")).getByRole("spinbutton");
    fireEvent.input(relVol, { target: { value: "2" } });
    expect(props.setFilter).toHaveBeenLastCalledWith("min_rel_volume", 2);
    const volM = within(screen.getByTestId("patterns-filter-min-volume-m")).getByRole("spinbutton");
    fireEvent.input(volM, { target: { value: "10" } });
    expect(props.setFilter).toHaveBeenLastCalledWith("min_volume_m", 10);
  });

  test("clearing the volume scan inputs stores null", () => {
    const props = makeProps({ filters: { ...FILTERS, min_rel_volume: 1.5, min_volume_m: 5 } });
    render(() => <PatternFilterRail {...props} />);
    const relVol = within(screen.getByTestId("patterns-filter-min-rel-volume")).getByRole("spinbutton");
    fireEvent.input(relVol, { target: { value: "" } });
    expect(props.setFilter).toHaveBeenCalledWith("min_rel_volume", null);
    const volM = within(screen.getByTestId("patterns-filter-min-volume-m")).getByRole("spinbutton");
    fireEvent.input(volM, { target: { value: "" } });
    expect(props.setFilter).toHaveBeenCalledWith("min_volume_m", null);
  });

  test("ignores partial volume scan input instead of storing NaN", () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    const relVol = within(screen.getByTestId("patterns-filter-min-rel-volume")).getByRole("spinbutton");
    fireEvent.input(relVol, { target: { value: "-" } });
    expect(props.setFilter).not.toHaveBeenCalledWith("min_rel_volume", expect.anything());
    const volM = within(screen.getByTestId("patterns-filter-min-volume-m")).getByRole("spinbutton");
    fireEvent.input(volM, { target: { value: "-" } });
    expect(props.setFilter).not.toHaveBeenCalledWith("min_volume_m", expect.anything());
  });

  test("panel layout renders both volume scan inputs", () => {
    render(() => <PatternFilterRail {...makeProps({ layout: "panel" })} />);
    expect(screen.getByTestId("patterns-filter-min-rel-volume")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-min-volume-m")).toBeInTheDocument();
  });

  test("renders the 10d avg volume input with its label", () => {
    render(() => <PatternFilterRail {...makeProps()} />);
    expect(screen.getByTestId("patterns-filter-min-avg-volume-10d")).toBeInTheDocument();
    expect(screen.getByText("10d avg vol ≥ K")).toBeInTheDocument();
  });

  test("enters a 10d avg volume threshold", () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    const input = within(screen.getByTestId("patterns-filter-min-avg-volume-10d")).getByRole("spinbutton");
    fireEvent.input(input, { target: { value: "150" } });
    expect(props.setFilter).toHaveBeenLastCalledWith("min_avg_volume_10d", 150);
  });

  test("clearing the 10d avg volume input stores null", () => {
    const props = makeProps({ filters: { ...FILTERS, min_avg_volume_10d: 150 } });
    render(() => <PatternFilterRail {...props} />);
    const input = within(screen.getByTestId("patterns-filter-min-avg-volume-10d")).getByRole("spinbutton");
    fireEvent.input(input, { target: { value: "" } });
    expect(props.setFilter).toHaveBeenCalledWith("min_avg_volume_10d", null);
  });

  test("ignores partial 10d avg volume input instead of storing NaN", () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    const input = within(screen.getByTestId("patterns-filter-min-avg-volume-10d")).getByRole("spinbutton");
    fireEvent.input(input, { target: { value: "-" } });
    expect(props.setFilter).not.toHaveBeenCalledWith("min_avg_volume_10d", expect.anything());
  });

  test("panel layout renders the 10d avg volume input", () => {
    render(() => <PatternFilterRail {...makeProps({ layout: "panel" })} />);
    expect(screen.getByTestId("patterns-filter-min-avg-volume-10d")).toBeInTheDocument();
  });

  test("renders the Score and Breakout result-level filters", () => {
    render(() => <PatternFilterRail {...makeProps()} />);
    expect(screen.getByText("Score ≥")).toBeInTheDocument();
    expect(screen.getByText("Breakout ≥")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-min-confidence")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-min-breakout")).toBeInTheDocument();
  });

  test("info tips are focusable help buttons described by their explanation", () => {
    render(() => <PatternFilterRail {...makeProps()} />);
    const cases: Array<[string, string, string]> = [
      ["patterns-setup-state-info", "About Setup state", "Consolidation bases only"],
      ["patterns-quality-info", "About Shape quality", "Textbook"],
      ["patterns-history-info", "About Patterns per symbol", "Overlap"],
      ["patterns-range-info", "About Range ≤ %", "Bases only"],
      ["patterns-breakout-info", "About Breakout score", "Bases score higher"],
    ];
    for (const [testId, name, description] of cases) {
      const trigger = screen.getByTestId(testId);
      expect(trigger.tagName, testId).toBe("BUTTON");
      expect(trigger).toHaveAttribute("type", "button");
      expect(trigger).toHaveAccessibleName(name);
      // A button is in the tab order by default: the (i) is keyboard reachable,
      // unlike the old non-focusable Text glyph.
      expect(trigger).not.toHaveAttribute("tabindex", "-1");
      const describedBy = trigger.getAttribute("aria-describedby");
      expect(describedBy, testId).toBeTruthy();
      expect(document.getElementById(describedBy!)).toHaveTextContent(description);
    }
  });

  test("enters score and breakout thresholds", () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    const score = within(screen.getByTestId("patterns-filter-min-confidence")).getByRole("spinbutton");
    fireEvent.input(score, { target: { value: "70" } });
    expect(props.setFilter).toHaveBeenLastCalledWith("min_confidence", 70);
    const breakout = within(screen.getByTestId("patterns-filter-min-breakout")).getByRole("spinbutton");
    fireEvent.input(breakout, { target: { value: "60" } });
    expect(props.setFilter).toHaveBeenLastCalledWith("min_breakout_score", 60);
  });

  test("clearing the score/breakout inputs stores null", () => {
    const props = makeProps({ filters: { ...FILTERS, min_confidence: 70, min_breakout_score: 60 } });
    render(() => <PatternFilterRail {...props} />);
    const score = within(screen.getByTestId("patterns-filter-min-confidence")).getByRole("spinbutton");
    fireEvent.input(score, { target: { value: "" } });
    expect(props.setFilter).toHaveBeenCalledWith("min_confidence", null);
    const breakout = within(screen.getByTestId("patterns-filter-min-breakout")).getByRole("spinbutton");
    fireEvent.input(breakout, { target: { value: "" } });
    expect(props.setFilter).toHaveBeenCalledWith("min_breakout_score", null);
  });

  test("ignores partial score/breakout input instead of storing NaN", () => {
    const props = makeProps();
    render(() => <PatternFilterRail {...props} />);
    const score = within(screen.getByTestId("patterns-filter-min-confidence")).getByRole("spinbutton");
    fireEvent.input(score, { target: { value: "-" } });
    expect(props.setFilter).not.toHaveBeenCalledWith("min_confidence", expect.anything());
    const breakout = within(screen.getByTestId("patterns-filter-min-breakout")).getByRole("spinbutton");
    fireEvent.input(breakout, { target: { value: "-" } });
    expect(props.setFilter).not.toHaveBeenCalledWith("min_breakout_score", expect.anything());
  });

  test("panel layout renders the score and breakout controls", () => {
    render(() => <PatternFilterRail {...makeProps({ layout: "panel" })} />);
    expect(screen.getByTestId("patterns-filter-min-confidence")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-min-breakout")).toBeInTheDocument();
  });

  test("advanced section starts open when advanced filters are already applied", () => {
    const props = makeProps({
      layout: "panel",
      filters: { ...FILTERS, min_confidence: 70 },
    });
    render(() => <PatternFilterRail {...props} />);
    const trigger = screen.getByTestId("patterns-filter-advanced");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveTextContent("Advanced ▾");
  });

  test("advanced section is collapsed by default and toggles aria-expanded", async () => {
    const props = makeProps({ layout: "panel" });
    render(() => <PatternFilterRail {...props} />);
    const trigger = screen.getByTestId("patterns-filter-advanced");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveTextContent("Advanced ▸");
    expect(document.getElementById("patterns-advanced-section")).not.toBeNull();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  test("replay scan toggle is disabled when replayDisabled is set (live scope)", () => {
    render(() => (
      <PatternFilterRail {...makeProps({ onReplayScan: vi.fn(), replayDisabled: true })} />
    ));
    expect(screen.getByTestId("patterns-replay-toggle")).toBeDisabled();
  });

  test("replay scan toggle stays enabled without replayDisabled", () => {
    render(() => <PatternFilterRail {...makeProps({ onReplayScan: vi.fn() })} />);
    expect(screen.getByTestId("patterns-replay-toggle")).toBeEnabled();
  });

  test("the default 10d volume baseline does not force Advanced open", () => {
    const props = makeProps({
      layout: "panel",
      filters: { ...FILTERS, min_avg_volume_10d: 150 },
    });
    render(() => <PatternFilterRail {...props} />);
    expect(screen.getByTestId("patterns-filter-advanced")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});
