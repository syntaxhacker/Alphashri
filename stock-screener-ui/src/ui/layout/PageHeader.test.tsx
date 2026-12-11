// @vitest-environment happy-dom
import { cleanup, render, screen } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { PageHeader } from "./PageHeader";

afterEach(cleanup);

describe("PageHeader", () => {
  it("renders title, subtitle and right-aligned actions", () => {
    render(() => (
      <PageHeader
        testId="page-header"
        title="Index Report"
        subtitle={<span>Session tape</span>}
        actions={<button data-testid="act">Refresh</button>}
      />
    ));

    const header = screen.getByTestId("page-header");
    expect(header.tagName).toBe("HEADER");
    expect(header).toHaveClass("flex", "items-center", "justify-between", "gap-2", "min-w-0");

    const title = screen.getByRole("heading", { level: 1, name: "Index Report" });
    expect(title).toHaveClass("text-ui-heading", "font-semibold", "text-fin-text", "truncate", "min-w-0");

    const subtitle = screen.getByText("Session tape");
    expect(subtitle.parentElement).toHaveClass("text-ui-body", "text-fin-text-muted", "min-w-0");

    // Actions sit right in an enforced-alignment ToolbarRow (sm gap, flex-end).
    const actionsRow = screen.getByTestId("act").parentElement as HTMLElement;
    expect(actionsRow).toHaveClass("ml-auto", "shrink-0");
    expect(actionsRow).toHaveStyle("gap: 8px");
    expect(actionsRow).toHaveStyle("justify-content: flex-end");
  });

  it("passes className through and honours the data-testid alias", () => {
    render(() => <PageHeader data-testid="page-header" className="mb-2" title="Replay" />);

    const header = screen.getByTestId("page-header");
    expect(header).toHaveClass("mb-2");
    expect(screen.getByRole("heading", { level: 1, name: "Replay" })).toBeInTheDocument();
  });

  it("omits the subtitle and actions slots cleanly when absent", () => {
    render(() => <PageHeader testId="page-header" title="Replay" />);

    const header = screen.getByTestId("page-header");
    // Only the title column renders: no muted subtitle block, no ToolbarRow.
    expect(header.querySelector(".text-fin-text-muted")).toBeNull();
    expect(header.querySelector("button")).toBeNull();
    expect(header.children).toHaveLength(1);
  });

  it("adds the bottom hairline only when bordered", () => {
    render(() => <PageHeader testId="plain" title="Plain" />);
    expect(screen.getByTestId("plain")).not.toHaveClass("border-b", "border-fin-border");

    cleanup();
    render(() => <PageHeader testId="lined" title="Lined" bordered />);
    expect(screen.getByTestId("lined")).toHaveClass("border-b", "border-fin-border", "pb-2");
  });
});
