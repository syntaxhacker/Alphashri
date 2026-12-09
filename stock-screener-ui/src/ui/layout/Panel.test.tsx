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
    expect(panel).toHaveClass(
      "flex", "min-w-0", "flex-col", "border", "border-fin-border", "bg-fin-surface", "rounded-fin",
    );

    const title = screen.getByText("Positions");
    expect(title).toHaveClass(
      "min-w-0", "truncate", "text-ui-micro", "font-bold", "uppercase", "tracking-[0.06em]", "text-fin-text-muted",
    );

    const header = title.parentElement as HTMLElement;
    expect(header).toHaveAttribute("data-panel-header", "");
    expect(header).toHaveClass(
      "flex", "items-center", "justify-between", "gap-2", "min-h-[34px]", "border-b", "border-fin-border", "px-2",
    );

    // Actions sit right in an enforced-alignment ToolbarRow (sm gap, flex-end).
    const actionsRow = screen.getByTestId("act").parentElement as HTMLElement;
    expect(actionsRow).toHaveClass("ml-auto", "shrink-0");
    expect(actionsRow).toHaveStyle("gap: 8px");
    expect(actionsRow).toHaveStyle("justify-content: flex-end");

    const body = screen.getByTestId("body");
    expect(body).toBeInTheDocument();
    expect(body.parentElement).toHaveClass("flex-1", "min-h-0", "p-2");
  });

  it("passes className through and honours the data-testid alias", () => {
    render(() => (
      <Panel data-testid="panel" className="flex-1 min-h-0">
        <span>rows</span>
      </Panel>
    ));

    const panel = screen.getByTestId("panel");
    expect(panel).toHaveClass("flex-1", "min-h-0");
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

  it("keeps actions right-aligned when the title is absent", () => {
    render(() => (
      <Panel testId="panel" actions={<button data-testid="act">Add</button>}>
        <span>rows</span>
      </Panel>
    ));

    const actionsRow = screen.getByTestId("act").parentElement as HTMLElement;
    expect(actionsRow).toHaveClass("ml-auto");
    expect(actionsRow).toHaveStyle("justify-content: flex-end");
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

  it("pads the body by default and goes edge-to-edge with pad={false}", () => {
    render(() => (
      <Panel testId="panel" pad={false}>
        <span data-testid="body">rows</span>
      </Panel>
    ));

    const bodyWrap = screen.getByTestId("body").parentElement as HTMLElement;
    expect(bodyWrap).toHaveClass("flex-1", "min-h-0");
    expect(bodyWrap).not.toHaveClass("p-2");
  });
});
