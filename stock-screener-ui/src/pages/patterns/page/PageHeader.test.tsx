// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { Tabs, UIProvider } from "@/ui";
import { PageHeader } from "./PageHeader";

vi.mock("@/components/patterns/ScanStats", () => ({
  ScanStats: () => <div data-testid="patterns-stats" />,
}));

describe("Patterns PageHeader", () => {
  afterEach(() => cleanup());

  test("shows the one-line page-purpose subheader inside the header row", () => {
    render(() => (
      <UIProvider>
        <Tabs value="scan">
          <PageHeader displaySummary={() => null} job={null} onSelectStat={() => undefined} />
        </Tabs>
      </UIProvider>
    ));
    const purpose = screen.getByTestId("patterns-page-purpose");
    expect(purpose).toHaveTextContent(
      "Pattern hits across the universe · click a pattern to open its chart",
    );
    expect(purpose).toHaveAttribute(
      "title",
      "Pattern hits across the universe · click a pattern to open its chart",
    );
    expect(screen.getByTestId("patterns-page-header")).toContainElement(purpose);
    expect(screen.getByTestId("patterns-tab-scan")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-tab-watch")).toBeInTheDocument();
  });
});
