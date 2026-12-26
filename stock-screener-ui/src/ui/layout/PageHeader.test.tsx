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
    expect(screen.getByRole("heading", { level: 1, name: "Index Report" })).toBeInTheDocument();
    expect(screen.getByText("Session tape")).toBeInTheDocument();
    expect(screen.getByTestId("act")).toHaveTextContent("Refresh");
  });

  it("honours the data-testid alias", () => {
    render(() => <PageHeader data-testid="page-header" title="Replay" />);

    expect(screen.getByTestId("page-header")).toBeInTheDocument();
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

});
