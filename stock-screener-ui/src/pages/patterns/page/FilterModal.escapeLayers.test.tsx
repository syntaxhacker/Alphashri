// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import { createSignal } from "solid-js";
import { UIProvider } from "@/ui";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import { FilterModal, type FilterModalModel } from "./FilterModal";

vi.mock("@/components/patterns/PatternFilterRail", () => ({
  PatternFilterRail: () => <div data-testid="patterns-filter-rail" />,
}));

function makeModel(overrides: Partial<FilterModalModel> = {}) {
  const [filtersOpen, setFiltersOpen] = createSignal(false);
  const cancelDraft = vi.fn(() => setFiltersOpen(false));
  const model = {
    filtersOpen,
    setFiltersOpen,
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
    cancelDraft,
    applyDraft: vi.fn(),
    ...overrides,
  } as unknown as FilterModalModel;
  return { model, cancelDraft, setFiltersOpen };
}

function renderHost(model: FilterModalModel) {
  render(() => (
    <UIProvider>
      <button type="button" data-testid="filters-opener" onClick={() => model.setFiltersOpen(true)}>
        Filters
      </button>
      <FilterModal model={model} />
    </UIProvider>
  ));
}

describe("FilterModal keyboard path", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("Enter opens the modal, focus lands on the dialog, Escape closes it and returns focus to the opener", async () => {
    const user = userEvent.setup();
    const { model, cancelDraft } = makeModel();
    renderHost(model);
    const opener = screen.getByTestId("filters-opener");
    opener.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByTestId("patterns-filter-modal");
    await waitFor(() => expect(dialog).toHaveFocus());

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("patterns-filter-modal")).not.toBeInTheDocument(),
    );
    expect(cancelDraft).toHaveBeenCalledTimes(1);
    expect(opener).toHaveFocus();
  });

  test("a rejected discard confirm keeps the modal open and keeps focus inside until a later Escape closes it", async () => {
    const user = userEvent.setup();
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const { model, cancelDraft } = makeModel({ draftDirty: () => true });
    renderHost(model);
    const opener = screen.getByTestId("filters-opener");
    opener.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByTestId("patterns-filter-modal");
    await waitFor(() => expect(dialog).toHaveFocus());

    await user.keyboard("{Escape}");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(cancelDraft).not.toHaveBeenCalled();
    expect(screen.getByTestId("patterns-filter-modal")).toBeInTheDocument();
    expect(dialog.contains(document.activeElement)).toBe(true);

    confirm.mockReturnValue(true);
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByTestId("patterns-filter-modal")).not.toBeInTheDocument(),
    );
    expect(cancelDraft).toHaveBeenCalledTimes(1);
    expect(opener).toHaveFocus();
  });
});
