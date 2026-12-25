// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import { FILTER_SECTIONS } from "@/components/patterns/PatternFilterRail";
import {
  FILTER_COUNT_DEBOUNCE_MS,
  FilterModal,
  type FilterModalModel,
} from "./FilterModal";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

function makeModel(): FilterModalModel {
  const [filtersOpen] = createSignal(true);
  return {
    filtersOpen,
    setFiltersOpen: vi.fn(),
    draftDirty: () => false,
    patterns: () => [],
    filteredLatest: () => [],
    displaySummary: () => null,
    draftFilters: () => ({ ...DEFAULT_PATTERN_FILTERS }),
    setDraftFilter: vi.fn(),
    resetDraft: vi.fn(),
    applyDraftPreset: vi.fn(),
    patternImages: () => ({}),
    scanReplay: vi.fn(),
    draftChipCount: () => 0,
    activeFilterCount: () => 0,
    cancelDraft: vi.fn(),
    applyDraft: vi.fn(),
  } as unknown as FilterModalModel;
}

describe("FilterModal responsive filter layout", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("1600: renders the four task groups and their sticky navigation", async () => {
    render(() => <FilterModal model={makeModel()} />);
    // The rail mounts one task after open (deferred paint); wait for it.
    await screen.findByTestId("patterns-filter-rail");
    const modal = screen.getByTestId("patterns-filter-modal");

    // Nav maps the four tasks; every group is mounted below it.
    const nav = within(modal).getByTestId("patterns-filter-section-nav");
    for (const section of FILTER_SECTIONS) {
      expect(within(nav).getByTestId(`patterns-filter-section-${section.id}`)).toHaveTextContent(
        section.label,
      );
      expect(within(modal).getByTestId(`patterns-filter-group-${section.id}`)).toBeInTheDocument();
    }

    const priceVolume = within(modal).getByTestId("patterns-filter-group-price-volume");
    expect(within(priceVolume).getByText("Price / Volume")).toBeInTheDocument();
    expect(within(priceVolume).getByText("52W gap ≤ %")).toBeInTheDocument();
    expect(within(priceVolume).getByText("Base length (days)")).toBeInTheDocument();
    expect(within(priceVolume).getByTestId("patterns-filter-advanced")).toBeInTheDocument();
    expect(within(priceVolume).getByTestId("patterns-filter-max-52w-gap")).toBeInTheDocument();
    expect(within(priceVolume).getByTestId("patterns-filter-min-base")).toBeInTheDocument();
  });

  test("390: one column keeps every control in the single labelled scroll port", async () => {
    render(() => <FilterModal model={makeModel()} />);
    await screen.findByTestId("patterns-filter-rail");
    const modal = screen.getByTestId("patterns-filter-modal");

    const scroll = within(modal).getByTestId("patterns-filter-modal-scroll");
    expect(scroll).toHaveAttribute("role", "region");
    expect(scroll).toHaveAttribute("aria-label", "Filter controls, scroll for more");
    expect(scroll).toHaveAttribute("tabindex", "0");
    // One modal-level scroll owner.
    expect(modal.querySelectorAll('[data-scroll="vertical"]')).toHaveLength(1);
    expect(within(scroll).getByTestId("patterns-filter-rail-grid")).toBeInTheDocument();
    expect(within(scroll).getByTestId("patterns-filter-section-nav")).toBeInTheDocument();
    for (const section of FILTER_SECTIONS) {
      expect(within(scroll).getByTestId(`patterns-filter-group-${section.id}`)).toBeInTheDocument();
    }
    expect(within(scroll).getByTestId("patterns-filter-max-52w-gap")).toBeInTheDocument();
    expect(within(scroll).getByTestId("patterns-filter-advanced")).toBeInTheDocument();

    // The cue is present in the DOM but inert until the scrollport overflows.
    const cue = within(modal).getByTestId("patterns-filter-modal-scroll-cue");
    expect(cue).toHaveAttribute("aria-hidden", "true");
    expect(cue).toHaveTextContent("Scroll for more ↓");
  });

  test("the sticky nav marks the clicked task", async () => {
    render(() => <FilterModal model={makeModel()} />);
    await screen.findByTestId("patterns-filter-rail");
    const signals = screen.getByTestId("patterns-filter-section-signals");
    fireEvent.click(signals);
    expect(signals).toHaveAttribute("aria-current", "location");
    expect(screen.getByTestId("patterns-filter-section-patterns")).not.toHaveAttribute(
      "aria-current",
    );
  });

  test("390: marks decorative fade and scroll cue inert", () => {
    render(() => <FilterModal model={makeModel()} />);
    const modal = screen.getByTestId("patterns-filter-modal");

    const fade = within(modal).getByTestId("patterns-filter-modal-top-fade");
    expect(fade).toHaveAttribute("aria-hidden", "true");
    expect(within(modal).getByTestId("patterns-filter-modal-scroll-cue")).toHaveAttribute(
      "data-scroll-cue",
      "vertical",
    );
  });

  test("keeps the applied count visible beside the result count", () => {
    const model = {
      ...makeModel(),
      activeFilterCount: () => 3,
      filteredLatest: () =>
        Array.from({ length: 1234 }, () => ({ family: "reversal", pattern_id: "falling_wedge" })) as unknown as ReturnType<
          FilterModalModel["filteredLatest"]
        >,
    };
    render(() => <FilterModal model={model} />);
    expect(screen.getByTestId("patterns-filters-hint")).toHaveTextContent(
      "3 applied · 1,234 results shown",
    );
  });

  test("names the applied count beside the staged draft count while editing", () => {
    const dirty = {
      ...makeModel(),
      draftDirty: () => true,
      draftChipCount: () => 1234,
      activeFilterCount: () => 7,
    };
    render(() => <FilterModal model={dirty} />);
    expect(screen.getByTestId("patterns-filters-hint")).toHaveTextContent(
      "1,234 staged · 7 applied · ⌘/Ctrl+Enter",
    );
  });

  test("first load and failed load never claim '0 results shown' in the footer", () => {
    const loading = {
      ...makeModel(),
      filteredLatest: () => [],
      loading: () => true,
      error: () => null,
    };
    const first = render(() => <FilterModal model={loading} />);
    expect(screen.getByTestId("patterns-filters-hint")).toHaveTextContent("loading results…");
    expect(screen.getByTestId("patterns-filters-hint")).not.toHaveTextContent("0 results");
    first.unmount();

    const failed = {
      ...makeModel(),
      filteredLatest: () => [],
      loading: () => false,
      error: () => "Failed to load pattern results",
    };
    render(() => <FilterModal model={failed} />);
    expect(screen.getByTestId("patterns-filters-hint")).toHaveTextContent("results unavailable");
    expect(screen.getByTestId("patterns-filters-hint")).not.toHaveTextContent("0 results");
  });

  test("loading/failed footer keeps the applied count when filters are active", () => {
    const loading = {
      ...makeModel(),
      filteredLatest: () => [],
      loading: () => true,
      error: () => null,
      activeFilterCount: () => 2,
    };
    render(() => <FilterModal model={loading} />);
    expect(screen.getByTestId("patterns-filters-hint")).toHaveTextContent(
      "2 applied · loading results…",
    );
  });

  test("debounces the staged projection but never the applied count", async () => {
    vi.useFakeTimers();
    const [draftCount, setDraftCount] = createSignal(2);
    const model = {
      ...makeModel(),
      draftDirty: () => true,
      draftChipCount: draftCount,
      activeFilterCount: () => 7,
    };
    render(() => <FilterModal model={model} />);
    expect(screen.getByTestId("patterns-filters-hint")).toHaveTextContent("2 staged · 7 applied");

    setDraftCount(5);
    expect(screen.getByTestId("patterns-filters-hint")).toHaveTextContent("2 staged · 7 applied");

    await vi.advanceTimersByTimeAsync(FILTER_COUNT_DEBOUNCE_MS);
    expect(screen.getByTestId("patterns-filters-hint")).toHaveTextContent("5 staged · 7 applied");
  });

  test("a dirty draft asks before the close path discards it", () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const cancelDraft = vi.fn();
    const model = { ...makeModel(), draftDirty: () => true, cancelDraft };
    render(() => <FilterModal model={model} />);

    fireEvent.click(screen.getByTestId("patterns-filter-modal-close"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(cancelDraft).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByTestId("patterns-filter-modal-close"));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(cancelDraft).toHaveBeenCalledTimes(1);
  });

  test("a clean draft closes through cancelDraft without a confirm", () => {
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    const cancelDraft = vi.fn();
    const model = { ...makeModel(), cancelDraft };
    render(() => <FilterModal model={model} />);

    fireEvent.click(screen.getByTestId("patterns-filter-modal-close"));
    expect(confirm).not.toHaveBeenCalled();
    expect(cancelDraft).toHaveBeenCalledTimes(1);
  });

  test("arrow keys on a focused Select stay with the control and never scroll the region", async () => {
    render(() => <FilterModal model={makeModel()} />);
    await screen.findByTestId("patterns-filter-rail");
    const scroll = screen.getByTestId("patterns-filter-modal-scroll") as HTMLDivElement;
    scroll.scrollTop = 0;

    const select = within(screen.getByTestId("patterns-filter-sort-select")).getByRole(
      "combobox",
    ) as HTMLSelectElement;
    select.focus();
    expect(select).toHaveFocus();

    // Native selects use ArrowDown to open/step their list. Letting the event
    // bubble to the region both stole that key and scrolled the dialog.
    const notCancelled = fireEvent.keyDown(select, { key: "ArrowDown" });
    expect(notCancelled).toBe(true);
    expect(scroll.scrollTop).toBe(0);
  });

  test("the focused region itself still scrolls with the arrow keys", () => {
    render(() => <FilterModal model={makeModel()} />);
    const scroll = screen.getByTestId("patterns-filter-modal-scroll") as HTMLDivElement;
    scroll.scrollTop = 100;
    scroll.focus();
    expect(scroll).toHaveFocus();

    fireEvent.keyDown(scroll, { key: "ArrowDown" });
    expect(scroll.scrollTop).toBe(180);
    fireEvent.keyDown(scroll, { key: "ArrowUp" });
    expect(scroll.scrollTop).toBe(100);
  });
});
