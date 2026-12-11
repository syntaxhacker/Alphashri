// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { HistoryLab } from "./HistoryLab";
import type { SectorHistorySeries } from "../../../types/sectorHistory";
import type { BandTransitionCount, RankBandDefinition } from "./visuals/RankTransitionSankey";

const chartHosts = vi.hoisted(
  () =>
    [] as Array<{
      id: string;
      style: Record<string, unknown>;
      option?: Record<string, any>;
    }>,
);

vi.mock("../../common/EChart", () => ({
  EChart: (props: {
    style?: Record<string, unknown>;
    option?: Record<string, any>;
    "data-testid"?: string;
  }) => {
    chartHosts.push({
      id: props["data-testid"] ?? "",
      style: props.style ?? {},
      option: props.option,
    });
    const node = document.createElement("div");
    node.setAttribute("data-testid", props["data-testid"] ?? "");
    return node;
  },
}));

const MONTHS = Array.from({ length: 24 }, (_, index) => {
  const year = 2024 + Math.floor(index / 12);
  return `${year}-${String((index % 12) + 1).padStart(2, "0")}`;
});

function series(name: string, benchmark = false): SectorHistorySeries {
  return {
    name,
    is_benchmark: benchmark,
    monthly_returns: MONTHS.map((_, index) => (index % 4) - 1),
    ranks: benchmark ? MONTHS.map(() => null) : MONTHS.map((_, index) => (index % 3) + 1),
    // F4 contract: drawdown/RS visuals read the backend compounded index.
    compounded_index: MONTHS.map((_, index) => 100 + index),
  };
}

const BANDS: RankBandDefinition[] = [
  { id: "top", label: "Top 3", min_rank: 1, max_rank: 3 },
  { id: "mid", label: "Mid 4–6", min_rank: 4, max_rank: 6 },
  { id: "bottom", label: "Bottom 7–10", min_rank: 7, max_rank: 10 },
];

// Link counts sum to 42; the single non-benchmark series over 24 months would
// derive 23 transitions. Backend transitionN (777) matches neither, proving the
// label/Sankey passthrough never recomputes a count from ranks or links.
const BAND_TRANSITIONS: BandTransitionCount[] = [
  { source_band: "top", target_band: "top", count: 30 },
  { source_band: "top", target_band: "mid", count: 12 },
];
const BACKEND_TRANSITION_N = 777;

function renderLab(transitionN?: number) {
  return render(() => (
    <HistoryLab
      market="india"
      years={5}
      months={MONTHS}
      series={[series("NIFTY 50", true), series("NIFTY IT")]}
      universe={["NIFTY IT"]}
      seasonality={MONTHS.flatMap((_, month) => [
        { name: "NIFTY IT", month: month + 1, avg_return: 1, hit_rate: 50, n: 5 },
      ])}
      transitionN={transitionN}
      bands={BANDS}
      bandTransitions={BAND_TRANSITIONS}
    />
  ));
}

function sankeyPanelStatus(): string {
  const status = screen
    .getAllByTestId("status")
    .map((node) => node.textContent ?? "")
    .find((text) => text.includes("where sectors move by rank band"));
  return status ?? "";
}

afterEach(() => {
  cleanup();
  chartHosts.length = 0;
});

describe("HistoryLab chart-host height contract", () => {
  test("every ECharts host carries a positive fixed height and never flexes to 0", () => {
    renderLab(BACKEND_TRANSITION_N);

    expect(screen.getByTestId("sector-history-lab-sankey-panel")).toBeInTheDocument();
    // Every ECharts surface that is mounted by the lab must carry its own
    // positive height. The SVG movers panel is intentionally not in this list.
    for (const id of [
      "history-rank-transition-sankey",
      "history-underwater-chart",
      "history-seasonality-radial-chart",
      "history-relative-strength-chart",
      "history-rs-trail-chart",
    ]) {
      const host = chartHosts.find((entry) => entry.id === id);
      expect(host, `${id} host was not rendered`).toBeDefined();
      const height = Number.parseFloat(String(host!.style.height));
      expect(Number.isFinite(height)).toBe(true);
      expect(height).toBeGreaterThan(0);
      expect(host!.style.flex).toBe("none");
    }
  });
});

describe("HistoryLab transition count passthrough", () => {
  test("n= label uses backend transitionN, not any count derivable from series or links", () => {
    renderLab(BACKEND_TRANSITION_N);

    const description = sankeyPanelStatus();
    expect(description).toContain(`n=${BACKEND_TRANSITION_N} monthly transitions`);
    expect(description).not.toContain("n=23 monthly transitions");
    expect(description).not.toContain("n=42 monthly transitions");

    const sankeyHost = chartHosts.find((entry) => entry.id === "history-rank-transition-sankey");
    expect(sankeyHost?.option?.transitions).toBe(BACKEND_TRANSITION_N);
    const links = sankeyHost?.option?.links as Array<{ value: number }> | undefined;
    expect(links?.reduce((sum, link) => sum + link.value, 0)).toBe(42);
    expect(sankeyHost?.option?.bands?.map((band: { id: string }) => band.id)).toEqual([
      "top",
      "mid",
      "bottom",
    ]);
  });

  test("omits n= from the transition label when transitionN is absent", () => {
    renderLab(undefined);

    const description = sankeyPanelStatus();
    expect(description).toContain("where sectors move by rank band · aggregate band flows · 5Y");
    expect(description).not.toContain("n=");
    // Sankey still renders from backend bands (no EChart host assertion needed here).
    const sankeyHost = chartHosts.find((entry) => entry.id === "history-rank-transition-sankey");
    expect(sankeyHost).toBeDefined();
    expect(sankeyHost?.option?.transitions).toBe(42);
  });
});
