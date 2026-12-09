// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { ChartDataBadge } from "./ChartDataBadge";

describe("ChartDataBadge", () => {
  afterEach(() => cleanup());

  test("a routine missing payload stays neutral and offers no retry", () => {
    const retry = vi.fn();
    render(() => <ChartDataBadge symbol="IRCON" onRetry={retry} data-testid="marker" />);
    const marker = screen.getByTestId("marker");
    expect(marker).toHaveTextContent("No candles");
    expect(marker).toHaveAttribute("data-tone", "muted");
    expect(marker.getAttribute("title")).toMatch(/No candle data/);
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });

  test("draws its icons at the micro type floor, not below it", () => {
    render(() => <ChartDataBadge symbol="IRCON" data-testid="marker" />);
    const icon = screen.getByTestId("marker").querySelector("svg");
    expect(icon).toHaveAttribute("width", "12");
    expect(icon).toHaveAttribute("height", "12");
  });

  test("an error gets error tone, the reason, and a retry action", () => {
    const retry = vi.fn();
    render(() => (
      <ChartDataBadge
        symbol="IRCON"
        state="error"
        reason="fetch_timeout"
        onRetry={retry}
        data-testid="marker"
      />
    ));
    const marker = screen.getByTestId("marker");
    expect(marker).toHaveTextContent("Chart error");
    expect(marker).toHaveAttribute("data-tone", "negative");
    expect(marker.getAttribute("title")).toContain("fetch_timeout");
    const retryButton = screen.getByRole("button", { name: "Retry chart for IRCON" });
    expect(retryButton.querySelector("svg")).toHaveAttribute("width", "12");
    fireEvent.click(retryButton);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  test("an error without a retry handler renders no retry", () => {
    render(() => <ChartDataBadge symbol="IRCON" state="error" data-testid="marker" />);
    expect(screen.getByTestId("marker")).toHaveAttribute("data-tone", "negative");
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();
  });
});
