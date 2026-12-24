// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import * as palette from "@/ui/palette";
import {
  FILTER_RAIL_GAP_PX,
  FILTER_RAIL_MIN_TRACK_PX,
  FILTER_RAIL_THREE_COL_MIN_PX,
  FILTER_SECTIONS,
  filterRailColumnCount,
  filterRailTrackWidths,
} from "@/components/patterns/PatternFilterRail";
import {
  FILTER_COUNT_DEBOUNCE_MS,
  FILTER_MODAL_CONTENT_INSET_PX,
  FILTER_MODAL_EDGE_FADE_CLASS,
  FILTER_MODAL_MAX_WIDTH,
  FILTER_MODAL_MAX_WIDTH_PX,
  FILTER_MODAL_OVERLAY_COLOR,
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

/** First grid inside a task group (its responsive control grid). */
function groupGrid(groupTestId: string): HTMLElement {
  const grid = screen.getByTestId(groupTestId).querySelector<HTMLElement>(".grid");
  if (!grid) throw new Error(`no control grid inside ${groupTestId}`);
  return grid;
}

describe("FilterModal responsive filter layout", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("1600: the four task groups keep the three-column track contract", async () => {
    // The old single scroll stacked ~20 sections; the sheet now groups them
    // into four tasks, each on the same min-track grid the modal was sized for.
    const contentPx = FILTER_MODAL_MAX_WIDTH_PX - FILTER_MODAL_CONTENT_INSET_PX;
    expect(FILTER_MODAL_MAX_WIDTH).toContain(`${FILTER_MODAL_MAX_WIDTH_PX}px`);
    expect(contentPx).toBeGreaterThanOrEqual(FILTER_RAIL_THREE_COL_MIN_PX);
    expect(filterRailColumnCount(contentPx)).toBe(3);

    const tracks = filterRailTrackWidths(contentPx);
    expect(tracks).toHaveLength(3);
    tracks.forEach((width, index) => {
      expect(width).toBeGreaterThanOrEqual(FILTER_RAIL_MIN_TRACK_PX[index]);
    });
    expect(tracks.reduce((sum, width) => sum + width, 0) + 2 * FILTER_RAIL_GAP_PX).toBeLessThanOrEqual(
      contentPx,
    );

    render(() => <FilterModal model={makeModel()} />);
    // The rail mounts one task after open (deferred paint); wait for it.
    await screen.findByTestId("patterns-filter-rail");
    const modal = screen.getByTestId("patterns-filter-modal");
    const grid = within(modal).getByTestId("patterns-filter-rail-grid");
    expect(grid.parentElement?.className).toContain("@container");

    // Sticky nav maps the four tasks; every group is mounted below it.
    const nav = within(modal).getByTestId("patterns-filter-section-nav");
    expect(nav).toHaveClass("sticky");
    for (const section of FILTER_SECTIONS) {
      expect(within(nav).getByTestId(`patterns-filter-section-${section.id}`)).toHaveTextContent(
        section.label,
      );
      expect(within(modal).getByTestId(`patterns-filter-group-${section.id}`)).toBeInTheDocument();
      expect(groupGrid(`patterns-filter-group-${section.id}`).className).toContain(
        "@4xl:grid-cols-",
      );
    }

    const priceVolume = within(modal).getByTestId("patterns-filter-group-price-volume");
    expect(within(priceVolume).getByText("Price / Volume")).toBeInTheDocument();
    expect(within(priceVolume).getByText("52W gap ≤ %")).toBeInTheDocument();
    expect(within(priceVolume).getByText("Base length (days)")).toBeInTheDocument();
    expect(within(priceVolume).getByTestId("patterns-filter-advanced")).toBeInTheDocument();
    expect(within(priceVolume).getByTestId("patterns-filter-max-52w-gap")).toBeInTheDocument();
    expect(within(priceVolume).getByTestId("patterns-filter-min-base")).toBeInTheDocument();
  });

  test("tablet width wraps each group to two columns", async () => {
    const contentPx = 768 - FILTER_MODAL_CONTENT_INSET_PX;
    expect(filterRailColumnCount(contentPx)).toBe(2);

    render(() => <FilterModal model={makeModel()} />);
    await screen.findByTestId("patterns-filter-rail");
    for (const section of FILTER_SECTIONS) {
      expect(groupGrid(`patterns-filter-group-${section.id}`).className).toContain(
        "@2xl:grid-cols-2",
      );
    }
    const priceVolume = screen.getByTestId("patterns-filter-group-price-volume");
    expect(priceVolume).toContainElement(screen.getByTestId("patterns-filter-advanced"));
  });

  test("390: one column keeps every control in the single labelled scroll port", async () => {
    expect(filterRailColumnCount(390 - FILTER_MODAL_CONTENT_INSET_PX)).toBe(1);

    render(() => <FilterModal model={makeModel()} />);
    await screen.findByTestId("patterns-filter-rail");
    const modal = screen.getByTestId("patterns-filter-modal");
    expect(groupGrid("patterns-filter-group-patterns").className).toContain("grid-cols-1");

    const scroll = within(modal).getByTestId("patterns-filter-modal-scroll");
    expect(scroll).toHaveAttribute("role", "region");
    expect(scroll).toHaveAttribute("aria-label", "Filter controls, scroll for more");
    expect(scroll).toHaveAttribute("tabindex", "0");
    expect(scroll.className).toContain("overflow-y-auto");
    expect(scroll.className).toContain("overflow-x-hidden");
    // One modal-level scroll owner; the pattern-chip list has its own small
    // 340px viewport, which is deliberately not a second dialog scrollport.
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
    expect(cue).toHaveClass("hidden");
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

  test("390: no partial glyph paints at the scrollport edge", () => {
    // The old overlay was transparent, so clipped page-rail labels and the
    // header button leaked beside the panel; a palette wash masks them.
    expect(FILTER_MODAL_OVERLAY_COLOR).toBe(palette.alpha(palette.BG, 0.78));
    expect(FILTER_MODAL_OVERLAY_COLOR).toMatch(/^rgba\(/);
    expect(FILTER_MODAL_EDGE_FADE_CLASS).toContain("from-fin-surface");
    expect(FILTER_MODAL_EDGE_FADE_CLASS).toContain("pointer-events-none");

    render(() => <FilterModal model={makeModel()} />);
    const modal = screen.getByTestId("patterns-filter-modal");
    const scroll = within(modal).getByTestId("patterns-filter-modal-scroll");
    expect(scroll).toHaveClass("px-2", "pt-2");
    expect(scroll.className).not.toContain("overflow-x-auto");
    expect(modal.querySelectorAll('[data-scroll="vertical"]')).toHaveLength(1);

    const fade = within(modal).getByTestId("patterns-filter-modal-top-fade");
    expect(fade).toHaveAttribute("aria-hidden", "true");
    expect(fade).toHaveClass("hidden");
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
