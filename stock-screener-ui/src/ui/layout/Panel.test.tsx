// @vitest-environment happy-dom
import { cleanup, render, screen } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { Panel } from "./Panel";

afterEach(cleanup);

describe("Panel", () => {
  it("renders title, actions and children in a single bordered surface", () => {
    render(() => (
      <Panel testId="panel" title="Positions" actions={<button data-testid="act">Add</button>}>
        <span data-testid="body">rows</span>
      </Panel>
    ));

    const panel = screen.getByTestId("panel");
    expect(panel.tagName).toBe("SECTION");

    const title = screen.getByText("Positions");
    expect(title.parentElement).toHaveAttribute("data-panel-header", "");

    const body = screen.getByTestId("body");
    expect(body).toBeInTheDocument();
  });

  it("honours the data-testid alias", () => {
    render(() => (
      <Panel data-testid="panel">
        <span>rows</span>
      </Panel>
    ));

    expect(screen.getByTestId("panel")).toBeInTheDocument();
  });

  it("omits the header entirely when neither title nor actions are given", () => {
    render(() => (
      <Panel testId="panel">
        <span>rows</span>
      </Panel>
    ));

    const panel = screen.getByTestId("panel");
    expect(panel.querySelector("[data-panel-header]")).toBeNull();
    expect(screen.getByText("rows")).toBeInTheDocument();
  });

  it("renders a title-only header without an actions row", () => {
    render(() => (
      <Panel testId="panel" title="Positions">
        <span>rows</span>
      </Panel>
    ));

    const panel = screen.getByTestId("panel");
    expect(panel.querySelector("[data-panel-header]")).not.toBeNull();
    expect(screen.queryByText("Add")).toBeNull();
    expect(screen.getByText("Positions")).toBeInTheDocument();
  });
});
