// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { Tabs, UIProvider } from "@/ui";
import { PageHeader } from "./PageHeader";

vi.mock("@/components/patterns/ScanStats", () => ({
  ScanStats: (props: { universe?: string | (() => string | null | undefined) | null }) => (
    <div
      data-testid="patterns-stats"
      data-universe={typeof props.universe === "function" ? props.universe() : props.universe}
    />
  ),
}));

describe("Patterns PageHeader", () => {
  afterEach(() => cleanup());

  test("keeps the tab row and drops the redundant purpose sentence", () => {
    render(() => (
      <UIProvider>
        <Tabs value="scan">
          <PageHeader displaySummary={() => null} job={null} onSelectStat={() => undefined} />
        </Tabs>
      </UIProvider>
    ));
    expect(screen.queryByTestId("patterns-page-purpose")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-tab-scan")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tab-watch")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-page-header")).toContainElement(
      screen.getByTestId("patterns-stats"),
    );
  });

  test("forwards the universe to ScanStats for the live Seeded stat", () => {
    render(() => (
      <UIProvider>
        <Tabs value="scan">
          <PageHeader
            displaySummary={() => null}
            job={null}
            onSelectStat={() => undefined}
            universe={() => "live"}
          />
        </Tabs>
      </UIProvider>
    ));
    expect(screen.getByTestId("patterns-stats")).toHaveAttribute("data-universe", "live");
  });

  test("the stat strip can shrink and scroll instead of clipping past the page edge", () => {
    render(() => (
      <UIProvider>
        <Tabs value="scan">
          <PageHeader displaySummary={() => null} job={null} onSelectStat={() => undefined} />
        </Tabs>
      </UIProvider>
    ));
    // Below ~1024px the 673px strip no longer fits beside the tabs: without a
    // shrinkable cell it overflows the panel and the page's overflow-hidden
    // cuts the last counters off with no way to reach them.
    const cell = screen.getByTestId("patterns-stats").parentElement!;
    expect(cell.className).toContain("min-w-0");
    expect(cell.className).not.toContain("shrink-0");
  });
});
