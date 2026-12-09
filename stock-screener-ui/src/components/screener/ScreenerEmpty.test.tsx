// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { ScreenerEmpty } from "./ScreenerEmpty";
import { UIProvider } from "@/ui";

describe("ScreenerEmpty", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders with custom message", () => {
    render(() => (
      <UIProvider>
        <ScreenerEmpty message="No stocks match your criteria" />
      </UIProvider>
    ));
    expect(screen.getByText("No stocks match your criteria")).toBeInTheDocument();
  });

  it("does not repeat the heading as its own description by default", () => {
    render(() => (
      <UIProvider>
        <ScreenerEmpty />
      </UIProvider>
    ));
    expect(screen.getAllByText("No results found")).toHaveLength(1);
    expect(screen.getByText(/different screener|widen/i)).toBeInTheDocument();
  });

  it("centres in its panel and announces itself as a status", () => {
    render(() => (
      <UIProvider>
        <ScreenerEmpty />
      </UIProvider>
    ));
    const empty = screen.getByTestId("screener-empty");
    expect(empty).toHaveAttribute("role", "status");
    expect(empty).toHaveClass("flex-1");
    expect(empty).toHaveClass("justify-center");
  });
});
