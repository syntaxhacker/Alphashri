// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { Router } from "@solidjs/router";
import type { JSX } from "solid-js";

const apiGet = vi.hoisted(() => vi.fn());

vi.mock("../../api/utils", () => ({ apiGet }));

import { StrategyPerformance } from "./StrategyPerformance";

function renderWithProviders(ui: () => JSX.Element) {
  return render(() => (
    <Router root={() => <UIProvider>{ui()}</UIProvider>} />
  ));
}

const payload = {
  strategies: [],
  total_trades: 0,
  total_net_pnl: 0,
  days: 30,
};

describe("StrategyPerformance", () => {
  beforeEach(() => {
    apiGet.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("surfaces a fetch failure with Retry instead of an endless loader", async () => {
    apiGet.mockRejectedValueOnce(new Error("performance endpoint down"));
    renderWithProviders(() => <StrategyPerformance />);

    expect(await screen.findByTestId("strategy-performance-error")).toBeInTheDocument();
    expect(screen.getByText("performance endpoint down")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByTestId("strategy-performance-loading")).not.toBeInTheDocument();
  });

  it("Retry refetches and renders the panel on success", async () => {
    apiGet
      .mockRejectedValueOnce(new Error("performance endpoint down"))
      .mockResolvedValueOnce(payload);
    renderWithProviders(() => <StrategyPerformance />);

    await fireEvent.click(await screen.findByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.getByTestId("strategy-performance")).toBeInTheDocument();
    });
    expect(apiGet).toHaveBeenCalledTimes(2);
  });
});
