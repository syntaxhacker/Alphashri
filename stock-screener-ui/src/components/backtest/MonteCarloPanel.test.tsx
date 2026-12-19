// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { MonteCarloPanel } from "./MonteCarloPanel";
import { MONTE_CARLO_ENDPOINT, runMonteCarlo } from "../../api/monteCarlo";
import { setTokens } from "../../state/auth";
import type { MonteCarloRequest, MonteCarloSummary } from "../../types/monteCarlo";

const Wrapper = (props: { children: JSX.Element }) => (
  <UIProvider>{props.children}</UIProvider>
);

function makeSummary(overrides: Partial<MonteCarloSummary> = {}): MonteCarloSummary {
  return {
    method: "bootstrap",
    n_sims: 1000,
    seed: 42,
    final_pnl: { p5: -1200, p25: 800, p50: 4200, p75: 6100, p95: 9800 },
    max_drawdown_pct: { p5: 3.1, p25: 8.2, p50: 12.4, p75: 19.8, p95: 31.2 },
    prob_profit: 0.68,
    risk_of_ruin: 0.04,
    expectancy: { mean: 1500, p5: -300, p95: 2700 },
    longest_losing_streak: { median: 4, p95: 9 },
    worst_final_pnl: -5200,
    best_final_pnl: 11800,
    histogram: {
      bins: [-5000, -2500, 0, 2500, 5000, 7500, 10000, 12500, 15000],
      counts: [12, 48, 160, 300, 260, 140, 60, 20],
    },
    ...overrides,
  };
}

const PAYLOAD: MonteCarloRequest = {
  trade_pnl: [120, -80, 45],
  n_sims: 500,
  method: "bootstrap",
  seed: 7,
  initial_equity: 100000,
  ruin_threshold: 50000,
  horizon: 20,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("MonteCarloPanel", () => {
  it("renders the summary metrics and the run metadata", () => {
    render(() => <MonteCarloPanel summary={makeSummary()} />, { wrapper: Wrapper });

    expect(screen.getByTestId("mc-panel")).toBeInTheDocument();
    expect(screen.getByText(/Bootstrap · 1,000 sims · seed 42/)).toBeInTheDocument();

    expect(screen.getByTestId("mc-prob-profit")).toHaveTextContent("68.0%");
    expect(screen.getByTestId("mc-risk-ruin")).toHaveTextContent("4.0%");

    expect(screen.getByTestId("mc-expectancy")).toHaveTextContent("+₹1.5K");
    expect(screen.getByText("p5 -₹300 · p95 +₹2.7K")).toBeInTheDocument();

    expect(screen.getByTestId("mc-final-pnl")).toHaveTextContent("+₹4.2K");
    expect(screen.getByText("p5 -₹1.2K · p95 +₹9.8K")).toBeInTheDocument();

    expect(screen.getByTestId("mc-max-dd")).toHaveTextContent("12.4%");
    expect(screen.getByText("p95 31.2%")).toBeInTheDocument();

    expect(screen.getByTestId("mc-losing-streak")).toHaveTextContent("4");
    expect(screen.getByText("p95 9")).toBeInTheDocument();

    expect(screen.getByTestId("mc-worst-final")).toHaveTextContent("-₹5.2K");
    expect(screen.getByTestId("mc-best-final")).toHaveTextContent("+₹11.8K");
  });

  it("renders the loading state without the empty state", () => {
    render(() => <MonteCarloPanel summary={null} loading />, { wrapper: Wrapper });

    expect(screen.getByTestId("mc-loading")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Running Monte Carlo simulation…");
    expect(screen.queryByTestId("mc-empty")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mc-summary")).not.toBeInTheDocument();
  });

  it("renders the error state instead of loading or empty", () => {
    render(
      () => (
        <MonteCarloPanel
          summary={null}
          loading
          error="Simulation failed: trade_pnl must not be empty"
        />
      ),
      { wrapper: Wrapper },
    );

    expect(screen.getByTestId("mc-error")).toHaveTextContent(
      "Simulation failed: trade_pnl must not be empty",
    );
    expect(screen.queryByTestId("mc-loading")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mc-empty")).not.toBeInTheDocument();
  });

  it("renders the empty state when there is no summary", () => {
    render(() => <MonteCarloPanel summary={null} />, { wrapper: Wrapper });

    expect(screen.getByTestId("mc-empty")).toBeInTheDocument();
    expect(screen.getByText("No Monte Carlo results")).toBeInTheDocument();
    expect(screen.queryByTestId("mc-summary")).not.toBeInTheDocument();
  });

  it("renders one labelled bar per histogram bin, scaled to the tallest bin", () => {
    const summary = makeSummary();
    render(() => <MonteCarloPanel summary={summary} />, { wrapper: Wrapper });

    const chart = screen.getByTestId("mc-histogram");
    expect(chart).toHaveAttribute("role", "group");
    expect(chart).toHaveAttribute("aria-label", "Final P&L histogram");

    const bars = screen.getAllByTestId("mc-histogram-bar");
    expect(bars).toHaveLength(summary.histogram.counts.length);
    expect(bars).toHaveLength(8);

    bars.forEach((bar, index) => {
      expect(bar).toHaveAttribute("role", "img");
      expect(bar).toHaveAttribute(
        "aria-label",
        expect.stringContaining(`${summary.histogram.counts[index]} simulations`),
      );
      expect(bar).toHaveAttribute("title");
    });

    // Bin 3 holds the max count (300) → full height; bin 0 (12) is scaled down.
    expect(bars[3].style.height).toBe("100%");
    expect(bars[0].style.height).not.toBe("100%");
  });
});

describe("runMonteCarlo", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("POSTs the payload to the Monte Carlo endpoint with the bearer token", async () => {
    setTokens("mc-token", "mc-refresh");
    const summary = makeSummary();
    vi.mocked(fetch).mockResolvedValue(jsonResponse(summary));
    const controller = new AbortController();

    const result = await runMonteCarlo(PAYLOAD, { signal: controller.signal });

    expect(result).toEqual(summary);
    const [url, options] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
    expect(url).toContain(MONTE_CARLO_ENDPOINT);
    expect(url).toContain("/api/backtest/montecarlo");
    expect(options.method).toBe("POST");
    const headers = options.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers.Authorization).toBe("Bearer mc-token");
    expect(options.signal).toBe(controller.signal);
    expect(JSON.parse(options.body as string)).toEqual(PAYLOAD);
  });

  it("throws the backend detail message on a non-2xx response", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ detail: "trade_pnl must not be empty" }, 422),
    );

    await expect(runMonteCarlo(PAYLOAD)).rejects.toThrow("trade_pnl must not be empty");
  });

  it("falls back to a clear message when the error body is not JSON", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response("bad gateway", { status: 502 }));

    await expect(runMonteCarlo(PAYLOAD)).rejects.toThrow("Monte Carlo request failed");
  });

  it("propagates a transport failure", async () => {
    vi.mocked(fetch).mockRejectedValue(new Error("Network down"));

    await expect(runMonteCarlo(PAYLOAD)).rejects.toThrow("Network down");
  });
});
