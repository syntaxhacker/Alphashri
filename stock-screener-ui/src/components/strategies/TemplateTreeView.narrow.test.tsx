// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { TemplateTreeView } from "./TemplateTreeView";
import type { StrategyConfig } from "../../types/strategies";

function stubMatchMedia(narrow: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: narrow && query.includes("max-width: 899px"),
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

const template = {
  id: "tpl-1", internal_id: 1, name: "ORB Template", strategy_type: "ORB",
  parent_id: null, sl_pct: 0.4, tp_pct: 1.2, max_positions: 5,
} as unknown as StrategyConfig;

const variation = {
  ...template,
  id: "var-2", internal_id: 2, name: "ORB Variation", strategy_type: "",
  parent_id: 1, sl_pct: 0.6, tp_pct: 2, max_positions: 3,
} as unknown as StrategyConfig;

function renderTree() {
  return render(() => (
    <UIProvider>
      <TemplateTreeView
        templates={[template]}
        strategies={[variation]}
        onEditTemplate={vi.fn()}
        onSyncVariations={vi.fn()}
        onCreateFromTemplate={vi.fn()}
        onEditStrategy={vi.fn()}
        onDeleteStrategy={vi.fn()}
        onUpdate={vi.fn().mockResolvedValue(undefined)}
        isLoading={false}
      />
    </UIProvider>
  ));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TemplateTreeView layout split at 900px", () => {
  it("keeps one ordered, right-aligned header on desktop", () => {
    stubMatchMedia(false);
    renderTree();
    const header = screen.getByTestId("strategy-tree-header");
    expect(Array.from(header.children).map((el) => el.textContent)).toEqual([
      "Name", "Type", "SL%", "TP%", "MaxPos", "Actions",
    ]);
    for (const label of ["SL%", "TP%", "MaxPos", "Actions"]) {
      expect(screen.getByText(label).getAttribute("style")).toContain("justify-content: flex-end");
    }
    expect(screen.queryByTestId("strategy-tree-narrow")).toBeNull();
    expect(screen.getByTestId("strategy-row-1")).toBeInTheDocument();
  });

});
