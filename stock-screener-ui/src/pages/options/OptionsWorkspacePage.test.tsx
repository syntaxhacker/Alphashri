// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen } from "@solidjs/testing-library";
import { createMemoryHistory, MemoryRouter, Route } from "@solidjs/router";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import appSource from "../../App.tsx?raw";
import { OptionsWorkspacePage } from "./OptionsWorkspacePage";

vi.mock("../../components/options/workspace/OptionsWorkspaceContainer", () => ({
  OptionsWorkspaceContainer: () => <div data-testid="new-options-workspace">New workspace</div>,
  default: () => <div data-testid="new-options-workspace">New workspace</div>,
}));

vi.mock("./OptionsContainer", () => ({
  OptionsContainer: () => <div data-testid="legacy-options-workspace">Legacy workspace</div>,
}));

function renderAt(path: string) {
  const history = createMemoryHistory();
  history.set({ value: path, replace: true });
  renderWithProviders(() => (
    <MemoryRouter history={history}>
      <Route path="/options" component={OptionsWorkspacePage} />
    </MemoryRouter>
  ));
  return history;
}

afterEach(cleanup);

describe("OptionsWorkspacePage route switch", () => {
  it("renders only the new workspace at /options", async () => {
    renderAt("/options?underlying=NIFTY&expiry=2026-11-27");

    expect(await screen.findByTestId("new-options-workspace")).toBeInTheDocument();
    expect(screen.queryByTestId("legacy-options-workspace")).not.toBeInTheDocument();
    expect(screen.queryByTestId("options-legacy-page")).not.toBeInTheDocument();
  });

  it("renders only the old page with ?legacy=1", async () => {
    renderAt("/options?legacy=1&s=encoded");

    expect(await screen.findByTestId("legacy-options-workspace")).toBeInTheDocument();
    expect(screen.queryByTestId("new-options-workspace")).not.toBeInTheDocument();
    expect(screen.queryByTestId("options-workspace-page")).not.toBeInTheDocument();
  });

  it("preserves every query parameter on the legacy branch", () => {
    const history = renderAt("/options?legacy=1&s=abc&underlying=BANKNIFTY&view=replay");

    expect(history.get()).toBe("/options?legacy=1&s=abc&underlying=BANKNIFTY&view=replay");
  });

  it("wires /options to the workspace page without a second route mount", () => {
    expect(appSource).toContain('<Route path="/options" component={OptionsWorkspacePage} />');
    expect(appSource).toContain('import("./pages/options/OptionsWorkspacePage")');
    expect(appSource).not.toContain('<Route path="/options" component={OptionsContainer} />');
  });
});
