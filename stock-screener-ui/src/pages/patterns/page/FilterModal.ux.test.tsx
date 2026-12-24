// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import { PATTERN_CATALOG, PATTERN_FAMILIES } from "@/config/patternCatalog";
import { buildAppliedFilterChips } from "@/components/patterns/AppliedFilters";
import type { PatternDef, PatternFilters } from "@/types/chartPatterns";
import { FilterModal, type FilterModalModel } from "./FilterModal";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

const PATTERNS: PatternDef[] = PATTERN_CATALOG.map((pattern) => ({
  pattern_id: pattern.id,
  name: pattern.name,
  family: pattern.family,
  direction: "bullish",
  description: "",
}));

const ALL_PATTERN_TILES = PATTERN_FAMILIES.reduce((sum, family) => sum + family.patterns.length, 0);

function filters(overrides: Partial<PatternFilters> = {}): PatternFilters {
  return { ...DEFAULT_PATTERN_FILTERS, ...overrides };
}

interface ModelOptions {
  draft?: Partial<PatternFilters>;
  applied?: Partial<PatternFilters>;
  results?: FilterModalModel["filteredLatest"] extends () => infer R ? R : never;
  summary?: ReturnType<FilterModalModel["displaySummary"]>;
  dirty?: boolean;
}

/**
 * Reactive mocked page model: setDraftFilter / resetDraft mutate the draft so
 * chip removal, counts and dirty state behave like the real page model.
 */
function makeModel(options: ModelOptions = {}) {
  const initialApplied = filters(options.applied);
  const [draft, setDraft] = createSignal<PatternFilters>(filters({ ...options.applied, ...options.draft }));
  const [applied, setApplied] = createSignal<PatternFilters>(initialApplied);
  const [results] = createSignal(options.results ?? []);
  const setDraftFilter = vi.fn((key: string, value: unknown) => {
    setDraft((prev) => ({ ...prev, [key]: value }) as PatternFilters);
  });
  const resetDraft = vi.fn(() => setDraft(DEFAULT_PATTERN_FILTERS));
  const cancelDraft = vi.fn(() => setDraft(applied()));
  const applyDraft = vi.fn(() => setApplied(draft()));
  const draftDirty = () =>
    options.dirty ?? JSON.stringify(draft()) !== JSON.stringify(applied());
  const model: FilterModalModel = {
    filtersOpen: () => true,
    setFiltersOpen: vi.fn(),
    draftDirty,
    patterns: () => PATTERNS,
    filteredLatest: results,
    displaySummary: () => options.summary ?? null,
    draftFilters: draft,
    setDraftFilter,
    resetDraft,
    applyDraftPreset: vi.fn(),
    patternImages: () => ({}),
    scanReplay: vi.fn(),
    draftChipCount: () => buildAppliedFilterChips(draft(), PATTERNS).length,
    activeFilterCount: () => buildAppliedFilterChips(applied(), PATTERNS).length,
    cancelDraft,
    applyDraft,
  };
  return { model, setDraftFilter, resetDraft, cancelDraft, applyDraft };
}

async function open(model: FilterModalModel) {
  render(() => <FilterModal model={model} />);
  await screen.findByTestId("patterns-filter-rail");
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("FilterModal UX probe states", () => {
  test("defaults: empty draft state, clear search, sticky footer and zero counts", async () => {
    const { model } = makeModel();
    await open(model);

    expect(screen.getByTestId("patterns-filters-hint")).toHaveTextContent("0 applied · 0 results shown");
    expect(screen.getByTestId("patterns-draft-filters-empty")).toHaveTextContent("No filters staged");
    expect(screen.getByTestId("patterns-filters-done")).toHaveTextContent("Done");
    expect(screen.getByTestId("patterns-filters-done")).toBeEnabled();

    const footer = screen.getByTestId("patterns-filter-footer");
    expect(footer).toHaveClass("sticky", "bottom-0");
    expect(within(footer).getByTestId("patterns-reset")).toBeInTheDocument();
    expect(within(footer).getByTestId("patterns-filters-done")).toBeInTheDocument();

    const search = screen.getByTestId("patterns-filter-search") as HTMLInputElement;
    expect(search).toHaveValue("");
    expect(screen.queryByTestId("patterns-filter-search-clear")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-filter-empty")).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/^patterns-filter-pattern-/)).toHaveLength(ALL_PATTERN_TILES);
  });

  test("many active filters render removable draft chips with one-click removal", async () => {
    const { model, setDraftFilter } = makeModel({
      draft: {
        family: ["reversal", "continuation"],
        pattern_id: ["falling_wedge"],
        direction: ["bullish"],
        status: ["confirmed"],
        quality: "strong",
        min_confidence: 70,
        max_52w_gap: 3,
        q: "bank nifty",
        sort: "newest",
        history: 3,
      },
    });
    await open(model);

    const chips = screen.getByTestId("patterns-draft-filters");
    expect(chips).toBeInTheDocument();
    expect(screen.getByTestId("patterns-draft-filter-family:reversal")).toHaveTextContent("Reversal");
    // Overflow stays one click away with many active filters.
    expect(screen.getByTestId("patterns-draft-overflow")).toHaveTextContent("+5");
    fireEvent.click(screen.getByTestId("patterns-draft-overflow"));
    expect(screen.getByTestId("patterns-draft-filter-history")).toHaveTextContent("3 per symbol");
    expect(screen.getByTestId("patterns-draft-filter-q:bank nifty")).toHaveTextContent('"bank nifty"');

    fireEvent.click(
      within(screen.getByTestId("patterns-draft-filter-family:reversal")).getByTestId(
        "patterns-draft-filter-family:reversal-remove",
      ),
    );
    expect(setDraftFilter).toHaveBeenLastCalledWith("family", ["continuation"]);
    expect(screen.queryByTestId("patterns-draft-filter-family:reversal")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("patterns-draft-filter-q:bank nifty-remove"));
    expect(setDraftFilter).toHaveBeenLastCalledWith("q", "");

    fireEvent.click(screen.getByTestId("patterns-draft-filter-quality:strong-remove"));
    expect(setDraftFilter).toHaveBeenLastCalledWith("quality", null);

    // Section nav surfaces how many active constraints live in each task group.
    expect(screen.getByTestId("patterns-filter-section-count-patterns")).toHaveTextContent("2");
    expect(screen.getByTestId("patterns-filter-section-count-signals")).toHaveTextContent("2");
    expect(screen.getByTestId("patterns-filter-section-count-price-volume")).toHaveTextContent("2");
    expect(screen.getByTestId("patterns-filter-section-count-dates-sort-replay")).toHaveTextContent("2");
  });

  test("draft chip clear-all calls resetDraft and restores the empty state", async () => {
    const { model, resetDraft } = makeModel({ draft: { family: ["reversal"], quality: "strong" } });
    await open(model);

    fireEvent.click(screen.getByTestId("patterns-draft-clear-all"));
    expect(resetDraft).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("patterns-draft-filters-empty")).toHaveTextContent("No filters staged");
  });

  test("a pattern search query filters tiles, reports the count and clears in one click", async () => {
    const { model } = makeModel();
    await open(model);

    const search = screen.getByTestId("patterns-filter-search") as HTMLInputElement;
    fireEvent.input(search, { target: { value: "wedge" } });
    expect(screen.getAllByTestId(/^patterns-filter-pattern-/)).toHaveLength(2);
    expect(screen.getByTestId("patterns-filter-pattern-falling_wedge")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-pattern-rising_wedge")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filter-search-count")).toHaveTextContent(
      `2 of ${ALL_PATTERN_TILES} patterns`,
    );

    fireEvent.input(search, { target: { value: "zzzz" } });
    expect(screen.queryAllByTestId(/^patterns-filter-pattern-/)).toHaveLength(0);
    const empty = screen.getByTestId("patterns-filter-empty");
    expect(empty).toHaveTextContent('No patterns match "zzzz"');

    fireEvent.click(screen.getByTestId("patterns-filter-search-clear-empty"));
    expect(search).toHaveValue("");
    expect(screen.getAllByTestId(/^patterns-filter-pattern-/)).toHaveLength(ALL_PATTERN_TILES);
  });

  test("hide-zero empty state offers a one-click Show all", async () => {
    // Known-zero counters (a summary exists): Hide 0 may hide every tile.
    const zeroSummary = {
      scanned: 0, patterns: 0, in_view: 0, confirmed: 0, forming: 0,
      bullish: 0, bearish: 0, data_through: null, pattern_counts: {}, family_counts: {},
    } as NonNullable<ReturnType<FilterModalModel["displaySummary"]>>;
    const { model } = makeModel({ results: [], summary: zeroSummary });
    await open(model);

    fireEvent.click(screen.getByTestId("patterns-filter-hide-zero"));
    expect(screen.queryAllByTestId(/^patterns-filter-pattern-/)).toHaveLength(0);
    expect(screen.getByTestId("patterns-filter-empty")).toHaveTextContent("No patterns have results yet");

    fireEvent.click(screen.getByTestId("patterns-filter-hide-zero-clear"));
    expect(screen.getAllByTestId(/^patterns-filter-pattern-/)).toHaveLength(ALL_PATTERN_TILES);
  });

  test("a restrictive combination keeps chips, zero-result count and a live Apply count", async () => {
    const { model } = makeModel({
      applied: { family: ["reversal"], min_confidence: 90, status: ["failed"] },
      draft: { family: ["reversal"], min_confidence: 90, status: ["failed"] },
      results: [],
    });
    await open(model);

    expect(screen.getByTestId("patterns-filters-hint")).toHaveTextContent(
      "3 applied · 0 results shown",
    );
    // An untouched restrictive draft is clean: Done closes without refetch.
    expect(screen.getByTestId("patterns-filters-done")).toHaveTextContent("Done");
    expect(screen.getByTestId("patterns-draft-filter-family:reversal")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-draft-filter-status:failed")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-draft-filter-min_confidence")).toHaveTextContent("≥ 90");

    // Adding a filter changes the button count immediately (live), while the
    // debounced hint keeps its own projection test suite unchanged.
    fireEvent.click(screen.getByTestId("patterns-filter-history-3"));
    expect(screen.getByTestId("patterns-filters-done")).toHaveTextContent("Apply filters (4)");
  });

  test("removing the only chip returns the footer to Done and shows the empty state", async () => {
    const { model } = makeModel({ draft: { quality: "strong" } });
    await open(model);

    expect(screen.getByTestId("patterns-filters-done")).toHaveTextContent("Apply filters (1)");
    fireEvent.click(screen.getByTestId("patterns-draft-filter-quality:strong-remove"));
    expect(screen.getByTestId("patterns-draft-filters-empty")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-filters-done")).toHaveTextContent("Done");
  });
});
