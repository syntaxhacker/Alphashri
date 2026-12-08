// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { ScreenerErrorPanel } from "./ScreenerErrorPanel";
import { UIProvider } from "@/ui";

afterEach(() => cleanup());

describe("ScreenerErrorPanel", () => {
  it("announces the failure and centres in its panel", () => {
    render(() => (
      <UIProvider>
        <ScreenerErrorPanel error="HTTP 500" onRefresh={vi.fn()} />
      </UIProvider>
    ));
    const panel = screen.getByTestId("screener-error-container");
    expect(panel).toHaveAttribute("role", "alert");
    expect(panel).toHaveClass("flex-1");
    expect(panel).toHaveClass("justify-center");
    expect(screen.getByText("HTTP 500")).toBeInTheDocument();
  });

  it("groups title, message and Retry in one left-aligned cluster", () => {
    render(() => (
      <UIProvider>
        <ScreenerErrorPanel error="HTTP 500" onRefresh={vi.fn()} />
      </UIProvider>
    ));
    const retry = screen.getByTestId("screener-retry-btn");
    // Retry sits in the title row itself — never justify-between at the far end.
    expect(retry.parentElement).toHaveTextContent("Screener failed to load");
    expect(retry.parentElement?.className).not.toContain("justify-between");
    expect(retry.parentElement?.className).toContain("items-center");
    const panel = screen.getByTestId("screener-error-container");
    expect(panel.className).toContain("items-start");
    expect(panel.className).not.toContain("items-stretch");
  });

  it("uses a low-alpha tint Retry, not text on a solid saturated fill", () => {
    const onRefresh = vi.fn();
    render(() => (
      <UIProvider>
        <ScreenerErrorPanel error="HTTP 500" onRefresh={onRefresh} />
      </UIProvider>
    ));
    const retry = screen.getByTestId("screener-retry-btn");
    // ui Button: `filled` is font-semibold on a solid accent; `light` is
    // font-medium on the accent tint.
    expect(retry.className).toContain("font-medium");
    expect(retry.className).not.toContain("font-semibold");
    fireEvent.click(retry);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
