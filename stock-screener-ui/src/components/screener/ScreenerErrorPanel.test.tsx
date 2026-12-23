// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { ApiError } from "@/api/apiError";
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

  it("a structured 503 renders the shared degraded notice and holds Retry", () => {
    const onRefresh = vi.fn();
    const apiError = new ApiError(
      "TradingView data source unavailable — retry shortly",
      503,
      60_000,
      "upstream",
      "tradingview_unavailable",
    );
    render(() => (
      <UIProvider>
        <ScreenerErrorPanel
          error={apiError.message}
          apiError={apiError}
          onRefresh={onRefresh}
        />
      </UIProvider>
    ));
    const notice = screen.getByTestId("screener-degraded");
    expect(notice).toHaveTextContent("TradingView unavailable");
    expect(notice).not.toHaveTextContent("tradingview_unavailable");
    const retry = screen.getByTestId("screener-retry-btn");
    expect(retry).toBeDisabled();
    expect(retry).toHaveTextContent("Retry in 60s");
    fireEvent.click(retry);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("an unknown code keeps the plain message and an immediate Retry", () => {
    const onRefresh = vi.fn();
    render(() => (
      <UIProvider>
        <ScreenerErrorPanel
          error="boom"
          apiError={new ApiError("boom", 500, null, "server", "internal_error")}
          onRefresh={onRefresh}
        />
      </UIProvider>
    ));
    expect(screen.queryByTestId("screener-degraded")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("screener-retry-btn"));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});
