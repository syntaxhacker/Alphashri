// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { WorkspacePanel } from "./WorkspacePanel";
import { WorkspaceKicker } from "./WorkspaceKicker";

afterEach(cleanup);

describe("WorkspacePanel", () => {
  it("renders one bordered section with kicker, caption, actions and children", () => {
    renderWithProviders(() => (
      <WorkspacePanel
        title="Chain"
        kicker="CE / PE"
        actions={<button data-testid="panel-action">Add</button>}
        data-testid="chain-panel"
        scroll
      >
        <div data-testid="panel-content">Rows</div>
      </WorkspacePanel>
    ));

    const root = screen.getByTestId("chain-panel");
    expect(root.className).toContain("border");
    expect(screen.getByTestId("chain-panel-header").className).not.toContain("border");
    expect(screen.getByTestId("chain-panel-header")).toHaveTextContent("Chain");
    expect(screen.getByTestId("chain-panel-header")).toHaveTextContent("CE / PE");
    expect(screen.getByTestId("panel-action")).toBeInTheDocument();
    expect(screen.getByTestId("panel-content")).toHaveTextContent("Rows");
    expect(screen.getByTestId("chain-panel-body").className).toContain("overflow-y-auto");
  });

  it("keeps non-scrolling bodies free of scroll classes", () => {
    renderWithProviders(() => (
      <WorkspacePanel title="Risk" data-testid="risk-panel">
        <div data-testid="risk-content">Net delta</div>
      </WorkspacePanel>
    ));

    expect(screen.getByTestId("risk-panel-body").className).toContain("overflow-hidden");
    expect(screen.getByTestId("risk-panel-body").className).not.toContain("overflow-y-auto");
  });
});

describe("WorkspaceKicker", () => {
  it("renders a terse uppercase label", () => {
    renderWithProviders(() => <WorkspaceKicker data-testid="kicker">Build</WorkspaceKicker>);

    const kicker = screen.getByTestId("kicker");
    expect(kicker).toHaveTextContent("Build");
    expect(kicker.style.textTransform).toBe("uppercase");
  });
});
