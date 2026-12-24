// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import { FilterModal, type FilterModalModel } from "./FilterModal";

// Real @/ui primitives: the focus trap and Escape handler live in Modal.
function makeModel(overrides: Partial<FilterModalModel> = {}): FilterModalModel {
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
    ...overrides,
  } as unknown as FilterModalModel;
}

function nextFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

async function renderOpen(model: FilterModalModel) {
  const view = render(() => <FilterModal model={model} />);
  await nextFrame();
  await screen.findByTestId("patterns-filter-rail");
  return { ...view, modal: screen.getByTestId("patterns-filter-modal") };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FilterModal keyboard contract", () => {
  test("opens with focus on the dialog, then traps Tab and Shift+Tab", async () => {
    const { modal } = await renderOpen(makeModel());
    expect(modal).toHaveFocus();

    const first = screen.getByTestId("patterns-filter-modal-close");
    const last = screen.getByTestId("patterns-filters-done");
    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(first).toHaveFocus();

    first.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
  });

  test("Tab from outside the dialog pulls focus back to the first control", async () => {
    const { modal } = await renderOpen(makeModel());
    const outside = document.createElement("button");
    outside.type = "button";
    outside.textContent = "outside";
    document.body.appendChild(outside);
    try {
      outside.focus();
      expect(outside).toHaveFocus();
      fireEvent.keyDown(document, { key: "Tab" });
      expect(screen.getByTestId("patterns-filter-modal-close")).toHaveFocus();
      expect(modal.contains(document.activeElement)).toBe(true);

      outside.focus();
      fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
      expect(screen.getByTestId("patterns-filters-done")).toHaveFocus();
    } finally {
      outside.remove();
    }
  });

  test("Escape closes a clean draft through cancelDraft", async () => {
    const cancelDraft = vi.fn();
    await renderOpen(makeModel({ cancelDraft }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(cancelDraft).toHaveBeenCalledTimes(1);
  });

  test("Escape confirms before discarding a dirty draft", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const cancelDraft = vi.fn();
    await renderOpen(makeModel({ draftDirty: () => true, cancelDraft }));

    fireEvent.keyDown(document, { key: "Escape" });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(cancelDraft).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(cancelDraft).toHaveBeenCalledTimes(1);
  });
});
