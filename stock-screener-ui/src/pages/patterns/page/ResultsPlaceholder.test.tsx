// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { ResultsPlaceholder, type ResultsPlaceholderModel } from "./ResultsPlaceholder";

// No `@/ui` mock here: the shared stub drops `disabled` (its FORWARDED list
// omits it), so a disabled Button assertion would be unobservable. The real
// `@/ui` primitives are local and render fine without a provider.

function makeModel(overrides: Partial<ResultsPlaceholderModel> = {}): ResultsPlaceholderModel {
  return {
    scanActive: () => false,
    job: () => null,
    scanning: () => false,
    universe: () => "nifty500",
    timeframe: () => "15m",
    emptyCustom: () => false,
    activeChips: () => [],
    setFilter: vi.fn(),
    resetFilters: vi.fn(),
    scan: vi.fn(),
    refresh: vi.fn(),
    ...overrides,
  };
}

describe("ResultsPlaceholder empty state scan CTA", () => {
  afterEach(() => cleanup());

  test("scan CTA is enabled in a scannable scope and runs the scan", () => {
    const model = makeModel();
    render(() => <ResultsPlaceholder model={model} loading={false} />);
    const cta = screen.getByTestId("patterns-empty-scan");
    expect(cta).toHaveTextContent("Scan 15m now");
    expect(cta).toBeEnabled();
    // Enabled CTA keeps the orange-filled primary treatment.
    expect(cta.className).toContain("ui-button-primary-bg");
    expect(cta.className).not.toContain("ui-button-neutral-surface-alt");
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent(
      "No results yet for nifty500 · 15m — run a scan.",
    );
    fireEvent.click(cta);
    expect(model.scan).toHaveBeenCalledTimes(1);
  });

  test("scan CTA is disabled while scanning (existing semantics)", () => {
    render(() => (
      <ResultsPlaceholder model={makeModel({ scanning: () => true })} loading={false} />
    ));
    expect(screen.getByTestId("patterns-empty-scan")).toBeDisabled();
  });

  // The surface model substitutes the display label for the universe id, so
  // every form `displayUniverse` can take for the live id must gate the CTA.
  test.each([
    ["raw id", "live"],
    ["registry label", "Live Intraday"],
    ["fallback upper-case", "LIVE"],
  ])("scan CTA is disabled in the live scope (%s) and the hint says it auto-updates", (_label, universe) => {
    render(() => (
      <ResultsPlaceholder model={makeModel({ universe: () => universe })} loading={false} />
    ));
    expect(screen.getByTestId("patterns-empty-scan")).toBeDisabled();
    // Live-disabled reads inactive: neutral surface, no orange fill.
    expect(screen.getByTestId("patterns-empty-scan").className).toContain(
      "ui-button-neutral-surface-alt",
    );
    expect(screen.getByTestId("patterns-empty-scan").className).not.toContain(
      "ui-button-primary-bg",
    );
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent(
      "Live Intraday updates automatically during market hours.",
    );
    expect(screen.getByTestId("patterns-empty")).not.toHaveTextContent("run a scan");
    // Refresh only reloads stored hits — it stays available in the live scope.
    expect(screen.getByRole("button", { name: "Refresh" })).toBeEnabled();
  });
});
