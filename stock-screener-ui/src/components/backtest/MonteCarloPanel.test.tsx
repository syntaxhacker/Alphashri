// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import { MonteCarloPanel } from "./MonteCarloPanel";
import {
  MONTE_CARLO_ENDPOINT,
  createMonteCarloSeed,
  runMonteCarlo,
  toMonteCarloWireRequest,
} from "../../api/monteCarlo";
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
    horizon: 20,
    initial_equity: 100000,
    ruin_threshold: 0.5,
    percentiles: {
      final_pnl: { p5: -1200, p25: 800, p50: 4200, p75: 6100, p95: 9800 },
      max_drawdown_pct: { p5: 3.1, p25: 8.2, p50: 12.4, p75: 19.8, p95: 31.2 },
      max_drawdown_abs: { p5: 3100, p25: 8200, p50: 12400, p75: 19800, p95: 31200 },
    },
    prob_profit: 0.68,
    risk_of_ruin: 0.04,
    expectancy_mean: 1500,
    expectancy_p5: -300,
    expectancy_p95: 2700,
    longest_loss_streak_median: 4,
    longest_loss_streak_p95: 9,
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
  method: "shuffle",
  seed: null,
  initial_equity: 100000,
  ruin_threshold_fraction: 0.5,
  horizon: 20,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("MonteCarloPanel", () => {
  it("renders the dense summary: four stats, one framing line and the percentile axis", () => {
    render(() => <MonteCarloPanel summary={makeSummary()} />, { wrapper: Wrapper });

    expect(screen.getByTestId("mc-panel")).toBeInTheDocument();
    // The inner CompactPanel title is gone; only the outer section header names it.
    expect(screen.queryByText("Monte Carlo")).not.toBeInTheDocument();

    const region = screen.getByTestId("mc-summary");
    expect(region).toHaveAttribute("role", "region");
    expect(region).toHaveAttribute("aria-label", "Monte Carlo simulation");
    expect(region).toHaveAttribute("tabindex", "0");

    expect(screen.getByTestId("mc-stats")).toHaveClass(
      "grid-cols-2",
      "@[560px]:grid-cols-4",
    );

    expect(screen.getByTestId("mc-prob-profit")).toHaveTextContent("68.0%");
    expect(screen.getByTestId("mc-risk-ruin")).toHaveTextContent("4.0%");
    expect(screen.getByTestId("mc-expectancy")).toHaveTextContent("+₹1.5K");
    expect(screen.getByTestId("mc-max-dd")).toHaveTextContent("12.4%");
    expect(screen.getByTestId("mc-max-dd")).toHaveTextContent("Max DD (p50)");
    expect(screen.queryByTestId("mc-losing-streak")).not.toBeInTheDocument();

    expect(screen.getByTestId("mc-framing")).toHaveTextContent(
      "1,000 bootstrap paths · seed 42 · p5-p95 = middle 90%",
    );
    expect(screen.getByTestId("mc-assumptions")).toHaveTextContent(
      "Assumes ₹1.0L initial capital · 50.0% ruin floor · 1,000 simulations",
    );

    expect(screen.getByTestId("mc-axis")).toHaveTextContent(
      "p5 -₹1.2K · p50 +₹4.2K · p95 +₹9.8K",
    );
    expect(screen.getByTestId("mc-axis")).toHaveClass("h-8", "@[560px]:h-4");
    expect(screen.getByTestId("mc-axis-summary")).toHaveAttribute("tabindex", "0");
    expect(screen.getByTestId("mc-worst-final")).toHaveTextContent("min -₹5.2K");
    expect(screen.getByTestId("mc-best-final")).toHaveTextContent("max +₹11.8K");

    expect(screen.getByTestId("mc-histogram").style.minHeight).toBe("72px");
    expect(screen.getByTestId("mc-histogram").style.flexGrow).toBe("1");
    expect(screen.queryByTestId("mc-histogram-note")).not.toBeInTheDocument();
  });

  it("uses a 2x2 stat grid with short labels and a two-row axis below 400px", () => {
    render(() => <MonteCarloPanel summary={makeSummary()} />, { wrapper: Wrapper });

    const stats = screen.getByTestId("mc-stats");
    expect(stats).toHaveClass("grid-cols-2", "@[560px]:grid-cols-4");

    const shortLabel = screen.getByTestId("mc-prob-profit-label-short");
    expect(shortLabel).toHaveTextContent("Win %");
    expect(shortLabel).toHaveClass("@[400px]:hidden");

    const fullLabel = screen.getByTestId("mc-prob-profit-label-full");
    expect(fullLabel).toHaveTextContent("Prob profit");
    expect(fullLabel).toHaveClass("hidden", "@[400px]:inline");

    expect(screen.getByTestId("mc-max-dd-label-short")).toHaveTextContent("DD p50");

    const axis = screen.getByTestId("mc-axis");
    expect(axis).toHaveClass("h-8", "flex-wrap", "@[560px]:h-4", "@[560px]:flex-nowrap");
  });

  it("reflows the stat cards below 560px and wraps labels instead of truncating them", () => {
    render(() => <MonteCarloPanel summary={makeSummary()} />, { wrapper: Wrapper });

    // At ~440px a 4-up row leaves ~93px per label: "MAX DD (P50)" is 87.6px,
    // i.e. at the edge of the ellipsis. The 2x2 grid keeps >200px per cell.
    const stats = screen.getByTestId("mc-stats");
    expect(stats).toHaveClass("grid-cols-2", "@[560px]:grid-cols-4");
    expect(stats).not.toHaveClass("@[400px]:grid-cols-4");

    // Even in an unexpected narrow cell the label wraps, never clips.
    const label = screen.getByTestId("mc-prob-profit-label-full").parentElement!;
    expect(label.style.whiteSpace).not.toBe("nowrap");
    expect(label.style.textOverflow).not.toBe("ellipsis");
    expect(label.style.overflowWrap).toBe("anywhere");
  });

  it("anchors each histogram bar in a stretched wrapper so its % height resolves", () => {
    render(() => <MonteCarloPanel summary={makeSummary()} />, { wrapper: Wrapper });

    const bars = screen.getAllByTestId("mc-histogram-bar");
    expect(bars.length).toBeGreaterThan(0);
    for (const bar of bars) {
      // % heights only resolve against a definite containing block; the
      // wrapper stretches to the chart's full height and the bar sits at its
      // bottom. As a direct flex child of an items-end row the % was auto,
      // so every bar collapsed to the 2px min-height.
      expect(bar.style.position).toBe("absolute");
      expect(bar.style.bottom).toMatch(/^0(px)?$/);
      const wrapper = bar.parentElement!;
      expect(wrapper).toHaveAttribute("data-testid", "mc-histogram-bin");
      expect(wrapper).toHaveClass("self-stretch");
      expect(wrapper.style.position).toBe("relative");
    }
  });

  it("fills a definite-height parent so the histogram can flex to the stage", () => {
    render(() => <MonteCarloPanel summary={makeSummary()} />, { wrapper: Wrapper });

    expect(screen.getByTestId("mc-panel").style.height).toBe("100%");
    expect(screen.getByTestId("mc-summary")).toHaveClass("h-full", "min-h-0", "flex-col");
  });

  it("states the pooled sample and the per-trade expectancy unit", () => {
    render(
      () => <MonteCarloPanel summary={makeSummary()} tradeCount={38} symbolCount={2} />,
      { wrapper: Wrapper },
    );

    expect(screen.getByTestId("mc-scope")).toHaveTextContent(
      "pooled 38 trades across 2 symbols",
    );
    expect(screen.getByTestId("mc-scope")).toHaveTextContent("expectancy is per trade");
    expect(screen.getByTestId("mc-expectancy-unit")).toHaveTextContent("/trade");
  });

  it("falls back to the summary horizon for the pooled trade count", () => {
    // makeSummary().horizon is 20; the backtest section sends the pooled
    // trade count as the horizon, so N stays honest without a new caller prop.
    render(() => <MonteCarloPanel summary={makeSummary()} />, { wrapper: Wrapper });

    expect(screen.getByTestId("mc-scope")).toHaveTextContent("pooled 20 trades");
  });

  it("labels the axis ends and the drawdown percentile", () => {
    render(() => <MonteCarloPanel summary={makeSummary()} />, { wrapper: Wrapper });

    expect(screen.getByTestId("mc-worst-final")).toHaveTextContent("min -₹5.2K");
    expect(screen.getByTestId("mc-best-final")).toHaveTextContent("max +₹11.8K");
    expect(screen.getByTestId("mc-max-dd")).toHaveTextContent("Max DD (p50)");
    expect(screen.getByTestId("mc-axis-summary")).toHaveAttribute(
      "aria-label",
      "Final P&L percentiles: p5 -₹1.2K, p50 +₹4.2K, p95 +₹9.8K",
    );
  });

  it("offers a copy action for the seed and simulation count", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    try {
      render(() => <MonteCarloPanel summary={makeSummary()} />, { wrapper: Wrapper });

      fireEvent.click(screen.getByTestId("mc-copy"));
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith("seed 42 · 1,000 sims"),
      );
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });

  it("has at least one tab stop when the panel is clipped", () => {
    render(
      () => (
        <div style={{ height: "40px", overflow: "hidden" }}>
          <MonteCarloPanel summary={makeSummary()} />
        </div>
      ),
      { wrapper: Wrapper },
    );

    const panel = screen.getByTestId("mc-panel");
    const tabStops = panel.querySelectorAll('[tabindex="0"]');
    expect(tabStops.length).toBeGreaterThan(0);
    expect(screen.getByTestId("mc-summary")).toHaveAttribute("tabindex", "0");
  });

  it("positions the median line and p5/p95 ticks from final P&L percentiles", () => {
    render(() => <MonteCarloPanel summary={makeSummary()} />, { wrapper: Wrapper });

    // Domain is -₹5.0K..₹15.0K (20K wide): -1.2K -> 19%, 4.2K -> 46%, 9.8K -> 74%.
    expect(screen.getByTestId("mc-histogram-p5")).toHaveStyle({ left: "19%" });
    expect(screen.getByTestId("mc-histogram-median")).toHaveStyle({ left: "46%" });
    expect(screen.getByTestId("mc-histogram-p95")).toHaveStyle({ left: "74%" });
  });

  it("renders a permutation summary", () => {
    render(() => <MonteCarloPanel summary={makeSummary({ method: "permutation", seed: 9 })} />, {
      wrapper: Wrapper,
    });

    expect(screen.getByTestId("mc-framing")).toHaveTextContent(
      "1,000 permutation paths · seed 9 · p5-p95 = middle 90%",
    );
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
    // The hint inherits the filled alert's picked ink; the muted class was
    // 1.22:1 on the error fill.
    expect(screen.getByTestId("mc-error-hint")).not.toHaveClass("text-fin-text-muted");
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
      expect(bar.style.minWidth).toBe("4px");
    });

    // Bin 3 holds the max count (300) → full height; bin 0 (12) is scaled down.
    expect(bars[3].style.height).toBe("100%");
    expect(bars[0].style.height).not.toBe("100%");
  });

  it("merges bins when the chart is too narrow to keep 4px bars", async () => {
    render(() => <MonteCarloPanel summary={makeSummary()} />, { wrapper: Wrapper });

    const chart = screen.getByTestId("mc-histogram");
    Object.defineProperty(chart, "clientWidth", { configurable: true, value: 28 });
    window.dispatchEvent(new Event("resize"));

    // 28px available: floor((28 - 8) / 5) = 4 bars, each >= 4px.
    await waitFor(() =>
      expect(screen.getAllByTestId("mc-histogram-bar")).toHaveLength(4),
    );
  });

  it("hatches loss bins so gain/loss separate without hue", () => {
    render(() => <MonteCarloPanel summary={makeSummary()} />, { wrapper: Wrapper });

    const bars = screen.getAllByTestId("mc-histogram-bar");
    // bins: -5000..-2500, -2500..0 are losses; 0.. is a gain.
    expect(bars[0].getAttribute("style")).toContain("repeating-linear-gradient");
    expect(bars[1].getAttribute("style")).toContain("repeating-linear-gradient");
    expect(bars[2].getAttribute("style") ?? "").not.toContain("repeating-linear-gradient");
    // The fill still carries the semantic hue.
    expect(bars[0].style.backgroundColor).toBe(palette.NEGATIVE);
    expect(bars[2].style.backgroundColor).toBe(palette.POSITIVE);
  });

  it("resolves bin bounds for a centers-only histogram", () => {
    render(
      () => (
        <MonteCarloPanel
          summary={makeSummary({
            histogram: { bins: [0, 10, 20], counts: [1, 2, 3] },
          })}
        />
      ),
      { wrapper: Wrapper },
    );

    const bars = screen.getAllByTestId("mc-histogram-bar");
    // Last bin is centered on 20 with width 10, so its upper bound is 30.
    expect(bars[2]).toHaveAttribute(
      "aria-label",
      expect.stringContaining("+₹20 to +₹30: 3 simulations"),
    );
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

  it("POSTs the backend-shaped payload to the Monte Carlo endpoint with the bearer token", async () => {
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

    const body = JSON.parse(options.body as string);
    expect(body.method).toBe("permutation");
    expect(Number.isInteger(body.seed)).toBe(true);
    expect(body.seed).toBeGreaterThanOrEqual(0);
    expect(body.seed).toBeLessThanOrEqual(0xffffffff);
    expect(body.ruin_threshold).toBe(PAYLOAD.ruin_threshold_fraction);
    expect(body).not.toHaveProperty("ruin_threshold_fraction");
    expect(body.trade_pnl).toEqual(PAYLOAD.trade_pnl);
    expect(body.n_sims).toBe(PAYLOAD.n_sims);
    expect(body.initial_equity).toBe(PAYLOAD.initial_equity);
    expect(body.horizon).toBe(PAYLOAD.horizon);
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

describe("Monte Carlo request mapping", () => {
  it("maps shuffle to permutation and a null seed to a generated integer", () => {
    const wire = toMonteCarloWireRequest(PAYLOAD);

    expect(wire.method).toBe("permutation");
    expect(Number.isInteger(wire.seed)).toBe(true);
    expect(wire.seed).toBeGreaterThanOrEqual(0);
    expect(wire.seed).toBeLessThanOrEqual(0xffffffff);
    expect(wire.ruin_threshold).toBe(0.5);
  });

  it("keeps bootstrap and an explicit seed", () => {
    const wire = toMonteCarloWireRequest({ ...PAYLOAD, method: "bootstrap", seed: 7 });

    expect(wire.method).toBe("bootstrap");
    expect(wire.seed).toBe(7);
  });

  it("generates a non-negative 32-bit seed", () => {
    for (let i = 0; i < 20; i += 1) {
      const seed = createMonteCarloSeed();
      expect(Number.isInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(0);
      expect(seed).toBeLessThanOrEqual(0xffffffff);
    }
  });
});
