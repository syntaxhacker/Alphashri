// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import {
  BG,
  CHART_CURRENT,
  CHART_INK_DARK,
  CHART_INK_LIGHT,
  CHART_LINE,
  CHART_MUTED,
  CHART_NEUTRAL,
  CHART_NEGATIVE,
  CHART_POSITIVE,
  CHART_RANK_STOPS,
  CHART_SHARE_STOPS,
  CHART_TOP3,
  MONO,
  PRIMARY,
  SURFACE,
  SURFACE_ALT,
  TEXT,
  TEXT_MUTED,
  TOOLTIP_BG,
  TOOLTIP_BORDER,
  TOOLTIP_TEXT,
} from "@/ui/palette";
import { typeSize } from "@/ui/typography";
import { interpolateHex } from "@/utils/color";
import { compositeOver, contrastRatio, pickTextColor } from "@/utils/contrast";
import type { SectorHistorySeries } from "../../../../types/sectorHistory";
import {
  RANK_STOPS,
  SHARE_STOPS,
  rankColor,
  returnColor,
  sampleStops,
  shareColor,
} from "./chartPalette";
import { returnHeat } from "../../rotation/returnVisuals";
import {
  RankTransitionSankey,
  TRANSITION_ARIA_DESCRIPTION,
  TRANSITION_CHART_HEIGHT,
  buildTransitionSankey,
  formatTransitionTooltip,
  type BandTransitionCount,
  type RankBandDefinition,
} from "./RankTransitionSankey";
import {
  MOVERS_HEADER_HEIGHT,
  MOVERS_MIN_WIDTH,
  MOVERS_ROW_HEIGHT,
  MOVERS_VIEW_WIDTH,
  MonthlyMovers,
  buildMonthlyMovers,
} from "./MonthlyMovers";

const chartCapture = vi.hoisted(() => ({
  options: [] as Array<Record<string, any>>,
  styles: [] as Array<Record<string, any>>,
}));

vi.mock("../../../common/EChart", () => ({
  EChart: (props: {
    option: Record<string, any>;
    style?: Record<string, any>;
    "data-testid"?: string;
  }) => {
    chartCapture.options.push(props.option);
    chartCapture.styles.push(props.style ?? {});
    const el = document.createElement("div");
    el.setAttribute("data-testid", props["data-testid"] ?? "");
    return el;
  },
}));

const SANKEY_BANDS: RankBandDefinition[] = [
  { id: "top", label: "Top 3", min_rank: 1, max_rank: 3 },
  { id: "mid", label: "Mid 4–6", min_rank: 4, max_rank: 6 },
  { id: "bottom", label: "Bottom 7–10", min_rank: 7, max_rank: 10 },
];

// Backend-contract flows; counts sum to SANKEY_TRANSITION_N.
const SANKEY_TRANSITIONS: BandTransitionCount[] = [
  { source_band: "top", target_band: "top", count: 20 },
  { source_band: "top", target_band: "mid", count: 7 },
  { source_band: "mid", target_band: "top", count: 5 },
  { source_band: "mid", target_band: "mid", count: 9 },
  { source_band: "bottom", target_band: "bottom", count: 4 },
];
const SANKEY_TRANSITION_N = 45;

const MOVER_MONTHS = ["2025-11", "2025-12"];
const MOVER_SERIES: SectorHistorySeries[] = [
  {
    name: "SPY",
    is_benchmark: true,
    monthly_returns: [0.2, 0.3],
    ranks: [null, null],
  },
  {
    name: "ALPHA",
    is_benchmark: false,
    monthly_returns: [1, 2],
    ranks: [5, 1],
  },
  {
    name: "BETA",
    is_benchmark: false,
    monthly_returns: [1, 2],
    ranks: [1, 3],
  },
  {
    name: "GAMMA",
    is_benchmark: false,
    monthly_returns: [1, 2],
    ranks: [2, 2],
  },
  {
    name: "DELTA",
    is_benchmark: false,
    monthly_returns: [1, 2],
    ranks: [4, 7],
  },
  {
    name: "EPSILON",
    is_benchmark: false,
    monthly_returns: [1, 2],
    ranks: [null, 6],
  },
];

function textContrastOn(fill: string, alpha = 1): number {
  const background = compositeOver(fill, SURFACE, alpha);
  return contrastRatio(pickTextColor(background), background);
}

afterEach(() => {
  cleanup();
});

describe("chart palette tokens", () => {
  test("sources chart anchors from the palette and re-exports its ramps", () => {
    expect(CHART_MUTED).toBe(TEXT_MUTED);
    expect(CHART_NEUTRAL).toBe(SURFACE_ALT);
    expect(CHART_INK_LIGHT).toBe(TEXT);
    expect(CHART_INK_DARK).toBe(BG);
    expect(RANK_STOPS).toBe(CHART_RANK_STOPS);
    expect(SHARE_STOPS).toBe(CHART_SHARE_STOPS);
    expect(CHART_RANK_STOPS[0]).toBe(CHART_TOP3);
    expect(CHART_SHARE_STOPS[4]).toBe(CHART_CURRENT);
  });

  test("keeps the data hues distinct from UI amber", () => {
    for (const color of [CHART_LINE, CHART_TOP3, CHART_CURRENT, CHART_NEGATIVE, CHART_POSITIVE]) {
      expect(color).toMatch(/^#[0-9A-F]{6}$/);
      expect(color).not.toBe(PRIMARY);
    }
    expect(CHART_RANK_STOPS).toHaveLength(7);
    expect(new Set(CHART_RANK_STOPS).size).toBe(CHART_RANK_STOPS.length);
    expect(CHART_SHARE_STOPS).toHaveLength(5);
    expect(new Set(CHART_SHARE_STOPS).size).toBe(CHART_SHARE_STOPS.length);
  });

  test("keeps CHART_MUTED readable on the chart surface", () => {
    expect(contrastRatio(CHART_MUTED, SURFACE)).toBeGreaterThanOrEqual(4.5);
  });

  test("interpolates hex endpoints, midpoints and clamps the input", () => {
    expect(interpolateHex("#000000", "#FFFFFF", 0)).toBe("#000000");
    expect(interpolateHex("#000000", "#FFFFFF", 1)).toBe("#FFFFFF");
    expect(interpolateHex("#000000", "#FFFFFF", 0.5)).toBe("#808080");
    expect(interpolateHex("#000", "#fff", 0.5)).toBe("#808080");
    expect(interpolateHex("#000000", "#FFFFFF", -2)).toBe("#000000");
    expect(interpolateHex("#000000", "#FFFFFF", 4)).toBe("#FFFFFF");
  });

  test("samples stops continuously and clamps out-of-range positions", () => {
    expect(sampleStops(RANK_STOPS, 0)).toBe(RANK_STOPS[0]);
    expect(sampleStops(RANK_STOPS, 1)).toBe(RANK_STOPS[RANK_STOPS.length - 1]);
    expect(sampleStops(RANK_STOPS, 0.5)).toBe(RANK_STOPS[3]);
    expect(sampleStops(SHARE_STOPS, 0.25)).toBe(SHARE_STOPS[1]);
    expect(sampleStops(SHARE_STOPS, -1)).toBe(SHARE_STOPS[0]);
    expect(sampleStops(SHARE_STOPS, 9)).toBe(SHARE_STOPS[SHARE_STOPS.length - 1]);
    expect(sampleStops(["#123456"], 0.7)).toBe("#123456");
    expect(sampleStops([], 0.7)).toBe(CHART_MUTED);
  });

  test("maps ranks, signed returns and shares into their ramps", () => {
    expect(rankColor(1, 7)).toBe(RANK_STOPS[0]);
    expect(rankColor(4, 7)).toBe(RANK_STOPS[3]);
    expect(rankColor(7, 7)).toBe(RANK_STOPS[6]);
    expect(rankColor(99, 7)).toBe(RANK_STOPS[6]);
    expect(rankColor(1, 1)).toBe(RANK_STOPS[0]);
    expect(rankColor(Number.NaN, 7)).toBe(CHART_MUTED);

    expect(returnColor(0, 10)).toBe(CHART_NEUTRAL);
    expect(returnColor(10, 10)).toBe(CHART_POSITIVE);
    expect(returnColor(-10, 10)).toBe(CHART_NEGATIVE);
    expect(returnColor(5, 0)).toBe(CHART_POSITIVE);
    expect(returnColor(1, 10)).not.toBe(CHART_NEUTRAL);
    expect(returnColor(1, 10)).not.toBe(returnColor(10, 10));
    expect(returnColor(-1, 10)).not.toBe(returnColor(1, 10));
  });

  // Exact colours captured from the pre-consolidation implementations
  // (audit #5): returnColor/returnHeat share returnRamp math now, and every
  // value below must stay byte-identical.
  test("signed-return colours are byte-identical across the shared ramp", () => {
    expect(returnColor(-20, 10)).toBe("#4C9AFF");
    expect(returnColor(-5, 10)).toBe("#365F96");
    expect(returnColor(-1, 10)).toBe("#243042");
    expect(returnColor(1, 10)).toBe("#34302A");
    expect(returnColor(5, 10)).toBe("#8A611C");
    expect(returnColor(20, 10)).toBe("#F59E0B");
    expect(returnColor(5, -5)).toBe("#F59E0B");
    expect(returnColor(5, Number.NaN)).toBe("#F59E0B");
    expect(returnColor(Number.NaN, 10)).toBe("#1F242D");

    expect(returnHeat(null)).toEqual({ fill: "transparent", ink: "#9B9B9B" });
    expect(returnHeat(Number.NaN)).toEqual({ fill: "transparent", ink: "#9B9B9B" });
    expect(returnHeat(-20)).toEqual({ fill: "rgba(229, 96, 106, 0.24)", ink: "#E8E8E8" });
    expect(returnHeat(-6)).toEqual({ fill: "rgba(229, 96, 106, 0.12)", ink: "#E8E8E8" });
    expect(returnHeat(-1)).toEqual({
      fill: "rgba(229, 96, 106, 0.019999999999999997)",
      ink: "#E8E8E8",
    });
    expect(returnHeat(0)).toEqual({ fill: "rgba(47, 163, 107, 0)", ink: "#E8E8E8" });
    expect(returnHeat(1)).toEqual({
      fill: "rgba(47, 163, 107, 0.019999999999999997)",
      ink: "#E8E8E8",
    });
    expect(returnHeat(6)).toEqual({ fill: "rgba(47, 163, 107, 0.12)", ink: "#E8E8E8" });
    expect(returnHeat(20)).toEqual({ fill: "rgba(47, 163, 107, 0.24)", ink: "#E8E8E8" });

    expect(shareColor(0, 10)).toBe(SHARE_STOPS[0]);
    expect(shareColor(5, 10)).toBe(sampleStops(SHARE_STOPS, 0.5));
    expect(shareColor(10, 10)).toBe(SHARE_STOPS[4]);
    expect(shareColor(20, 10)).toBe(SHARE_STOPS[4]);
    expect(shareColor(-5, 10)).toBe(SHARE_STOPS[0]);
  });

  test("keeps text at AA contrast on rank, return and share fills", () => {
    for (let rank = 1; rank <= 7; rank++) {
      const fill = rankColor(rank, 7);
      expect(textContrastOn(fill, 0.9), `rank ${rank}/7 (${fill})`).toBeGreaterThanOrEqual(4.5);
    }

    for (let rank = 1; rank <= 10; rank++) {
      const fill = rankColor(rank, 10);
      expect(textContrastOn(fill, 0.9), `rank ${rank}/10 (${fill})`).toBeGreaterThanOrEqual(4.5);
    }

    for (let value = -10; value <= 10; value += 0.5) {
      const fill = returnColor(value, 10);
      expect(textContrastOn(fill), `return ${value} (${fill})`).toBeGreaterThanOrEqual(4.5);
    }

    for (const value of [0, 2.5, 5, 7.5, 10]) {
      const fill = shareColor(value, 10);
      expect(textContrastOn(fill, 0.9), `share ${value} (${fill})`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("RankTransitionSankey", () => {
  beforeEach(() => {
    chartCapture.options.length = 0;
    chartCapture.styles.length = 0;
  });

  test("maps backend bands and band transitions into sankey links, sum == transition_n", () => {
    const option = buildTransitionSankey({
      bands: SANKEY_BANDS,
      bandTransitions: SANKEY_TRANSITIONS,
      transitionN: SANKEY_TRANSITION_N,
    });
    const series = option.series as Array<Record<string, any>>;

    expect(series).toHaveLength(1);
    expect(series[0].type).toBe("sankey");
    expect(series[0].links).toBe(option.links);
    expect(option.nodes).toHaveLength(6);
    expect(option.links).toHaveLength(SANKEY_TRANSITIONS.length);
    expect(option.links[0]).toMatchObject({
      value: 20,
      sourceBand: "top",
      targetBand: "top",
    });
    expect(option.links[0].source).toContain("Top 3");
    expect(option.links[0].target).toContain("Top 3");
    expect(option.links[1]).toMatchObject({
      value: 7,
      sourceBand: "top",
      targetBand: "mid",
    });
    expect(option.links.reduce((sum, link) => sum + link.value, 0)).toBe(SANKEY_TRANSITION_N);
    expect(option.transitions).toBe(SANKEY_TRANSITION_N);
    expect(option.bandLinkCount).toBe(option.links.length);
    expect(option.hasData).toBe(true);

    expect(option.bands.map((band) => band.label)).toEqual(["Top 3", "Mid 4–6", "Bottom 7–10"]);
    expect(option.bands.map((band) => [band.minRank, band.maxRank])).toEqual([
      [1, 3],
      [4, 6],
      [7, 10],
    ]);
    expect(option.nodes.find((node) => node.band === "top")?.itemStyle.color).toBe(CHART_TOP3);
    expect(option.nodes.find((node) => node.band === "mid")?.itemStyle.color).toBe(
      CHART_RANK_STOPS[2],
    );
    expect(option.nodes.find((node) => node.band === "bottom")?.itemStyle.color).toBe(
      CHART_RANK_STOPS[3],
    );
  });

  test("transitions falls back to the sum of backend counts when transitionN is absent", () => {
    const option = buildTransitionSankey({
      bands: SANKEY_BANDS,
      bandTransitions: SANKEY_TRANSITIONS,
    });
    expect(option.transitions).toBe(SANKEY_TRANSITION_N);
  });

  test("uses transitionN as-is instead of recounting backend links", () => {
    const option = buildTransitionSankey({
      bands: SANKEY_BANDS,
      bandTransitions: SANKEY_TRANSITIONS,
      transitionN: 999,
    });
    expect(option.links.reduce((sum, link) => sum + link.value, 0)).toBe(SANKEY_TRANSITION_N);
    expect(option.transitions).toBe(999);
  });

  test("ignores rank series entirely: series without backend bands yields no flows", () => {
    const series: SectorHistorySeries[] = [
      {
        name: "A",
        is_benchmark: false,
        monthly_returns: [],
        ranks: [1, 2, 3, 1],
      },
    ];
    const option = buildTransitionSankey({
      months: ["2025-01", "2025-02", "2025-03", "2025-04"],
      series,
      topN: 10,
    });
    expect(option.hasData).toBe(false);
    expect(option.transitions).toBe(0);
    expect(option.bands).toEqual([]);
    expect(option.links).toEqual([]);
  });

  test("drops zero, negative and unknown-band backend transitions, preserving backend order", () => {
    const option = buildTransitionSankey({
      bands: SANKEY_BANDS,
      bandTransitions: [
        { source_band: "top", target_band: "mid", count: 0 },
        { source_band: "mid", target_band: "top", count: 3 },
        { source_band: "missing", target_band: "top", count: 5 },
        { source_band: "top", target_band: "bottom", count: -2 },
        { source_band: "bottom", target_band: "bottom", count: 2 },
      ],
    });
    expect(option.links).toHaveLength(2);
    expect(option.links[0]).toMatchObject({
      sourceBand: "mid",
      targetBand: "top",
      value: 3,
    });
    expect(option.links[1]).toMatchObject({
      sourceBand: "bottom",
      targetBand: "bottom",
      value: 2,
    });
    expect(option.transitions).toBe(5);
  });

  test("paints the shared dark tooltip and base option scaffolding", () => {
    const option = buildTransitionSankey({
      bands: SANKEY_BANDS,
      bandTransitions: SANKEY_TRANSITIONS,
      transitionN: SANKEY_TRANSITION_N,
    });
    expect(option.animation).toBe(false);
    expect(option.backgroundColor).toBe("transparent");
    expect(option.aria).toMatchObject({
      enabled: true,
      label: { description: TRANSITION_ARIA_DESCRIPTION },
    });

    const tooltip = option.tooltip as Record<string, any>;
    expect(tooltip).toMatchObject({
      trigger: "item",
      confine: true,
      backgroundColor: TOOLTIP_BG,
      borderColor: TOOLTIP_BORDER,
      borderWidth: 1,
    });
    expect(tooltip.textStyle).toMatchObject({
      color: TOOLTIP_TEXT,
      fontFamily: MONO,
      fontSize: typeSize("micro"),
    });
    expect(
      tooltip.formatter({
        data: { source: "Top 3 · now", target: "Mid 4–6 · next", value: 7 },
      }),
    ).toBe("Top 3 → Mid 4–6 · 7 moves");
  });

  test("formats edge tooltips as From → To · N moves", () => {
    expect(
      formatTransitionTooltip({
        data: {
          source: "Top 3 · now",
          target: "Mid 4–6 · next",
          value: 7,
        },
      }),
    ).toBe("Top 3 → Mid 4–6 · 7 moves");
    expect(
      formatTransitionTooltip([
        {
          data: {
            source: "Bottom 7–10 · now",
            target: "Bottom 7–10 · next",
            value: 4,
          },
        },
      ]),
    ).toBe("Bottom 7–10 → Bottom 7–10 · 4 moves");
    expect(formatTransitionTooltip({})).toBe("");
  });

  test("labels aggregate flows with the selected lookback", () => {
    render(() => (
      <RankTransitionSankey
        bands={SANKEY_BANDS}
        bandTransitions={SANKEY_TRANSITIONS}
        transitionN={SANKEY_TRANSITION_N}
        years={5}
      />
    ));
    expect(screen.getByText("Rank transitions · 5Y band flows")).toBeInTheDocument();
    expect(screen.getByText("counts of monthly band moves")).toBeInTheDocument();
    const columns = screen.getByTestId("history-rank-transition-columns");
    expect(columns.textContent).toContain("From band");
    expect(columns.textContent).toContain("To band · 5Y aggregate");
    expect(screen.getByTestId("history-rank-transition-sankey")).toBeInTheDocument();
    expect(chartCapture.options.at(-1)?.series?.[0]?.type).toBe("sankey");
    expect(chartCapture.styles.at(-1)).toMatchObject({
      height: `${TRANSITION_CHART_HEIGHT}px`,
    });
  });

  test("showHeader={false} hides the internal title but keeps the note, key and chart", () => {
    render(() => (
      <RankTransitionSankey
        bands={SANKEY_BANDS}
        bandTransitions={SANKEY_TRANSITIONS}
        transitionN={SANKEY_TRANSITION_N}
        showHeader={false}
      />
    ));
    expect(screen.queryByTestId("history-rank-transition-title")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Rank transitions · band flows across the lookback"),
    ).not.toBeInTheDocument();
    expect(screen.getByText("counts of monthly band moves")).toBeInTheDocument();
    const columns = screen.getByTestId("history-rank-transition-columns");
    expect(columns.textContent).toContain("From band");
    expect(columns.textContent).toContain("To band · aggregate");
    expect(screen.getByTestId("history-rank-transition-key")).toBeInTheDocument();
    expect(screen.getByTestId("history-rank-transition-sankey")).toBeInTheDocument();
    expect(chartCapture.options).toHaveLength(1);
  });

  test("names all three backend bands directly in the key", () => {
    render(() => (
      <RankTransitionSankey bands={SANKEY_BANDS} bandTransitions={SANKEY_TRANSITIONS} />
    ));
    const key = screen.getByTestId("history-rank-transition-key");
    expect(key).toHaveTextContent("Top 3");
    expect(key).toHaveTextContent("Mid 4–6");
    expect(key).toHaveTextContent("Bottom 7–10");
  });

  test("renders an empty state without an EChart when backend bands are absent", () => {
    // A rank series alone must not be recomputed into flows.
    render(() => (
      <RankTransitionSankey
        months={["2025-01", "2025-02"]}
        series={[
          {
            name: "A",
            is_benchmark: false,
            monthly_returns: [1, 1],
            ranks: [1, 2],
          },
        ]}
      />
    ));
    expect(screen.getByTestId("history-rank-transition-empty")).toBeInTheDocument();
    expect(chartCapture.options).toHaveLength(0);
  });
});

describe("MonthlyMovers", () => {
  test("orders by move size and carries current rank, delta and top-3 flags", () => {
    const model = buildMonthlyMovers({
      months: MOVER_MONTHS,
      series: MOVER_SERIES,
    });
    expect(model.hasData).toBe(true);
    expect(model.previousMonth).toBe("2025-11");
    expect(model.currentMonth).toBe("2025-12");
    expect(model.rows.map((row) => row.name)).toEqual([
      "ALPHA",
      "DELTA",
      "BETA",
      "GAMMA",
      "EPSILON",
    ]);
    expect(model.rows.map((row) => row.currentRank)).toEqual([1, 7, 3, 2, 6]);
    expect(model.rows.map((row) => row.delta)).toEqual([4, -3, -2, 0, null]);
    expect(model.rows.map((row) => row.top3)).toEqual([true, false, true, true, false]);
    expect(model.rankMax).toBe(7);
  });

  test("renders a native SVG dumbbell with inverted rank axis and current rank column", () => {
    render(() => <MonthlyMovers months={MOVER_MONTHS} series={MOVER_SERIES} />);
    expect(
      screen.getByText("Rank change over the latest month · arrows point to current rank"),
    ).toBeInTheDocument();

    const svg = screen.getByTestId("history-monthly-movers-chart");
    expect(svg).toHaveAttribute(
      "viewBox",
      `0 0 ${MOVERS_VIEW_WIDTH} ${MOVERS_HEADER_HEIGHT + 5 * MOVERS_ROW_HEIGHT}`,
    );
    expect(screen.getByTestId("history-monthly-movers-rank-caption")).toHaveTextContent(
      "rank · better →",
    );
    const scroll = screen.getByTestId("history-monthly-movers-scroll");
    expect(scroll).toHaveClass("overflow-x-auto");
    expect(scroll).toHaveAttribute("role", "region");
    expect(scroll).toHaveAttribute("tabindex", "0");
    expect(scroll.getAttribute("aria-label")).toMatch(/Monthly movers/);
    expect(svg.style.minWidth).toBe(`${MOVERS_MIN_WIDTH}px`);
    expect(svg.style.maxWidth).toBe(`${MOVERS_VIEW_WIDTH}px`);
    expect(screen.getByTestId("history-monthly-movers-months")).toHaveTextContent(
      "2025-11 → 2025-12",
    );
    expect(screen.getByTestId("history-monthly-movers-note")).toHaveTextContent("cyan = current");
    expect(screen.getByTestId("history-monthly-movers-scroll-hint")).toHaveTextContent("Scroll →");

    const rows = Array.from(svg.querySelectorAll("[data-sector]"));
    expect(rows).toHaveLength(5);
    expect(rows.map((row) => row.getAttribute("data-sector"))).toEqual([
      "ALPHA",
      "DELTA",
      "BETA",
      "GAMMA",
      "EPSILON",
    ]);
    expect(rows[0]).toHaveAttribute("data-current-rank", "1");
    expect(rows[0]).toHaveAttribute("data-delta", "4");
    expect(rows[0]).toHaveAttribute("data-top3", "true");
    expect(rows[1]).toHaveAttribute("data-top3", "false");
    expect(rows[4]).not.toHaveAttribute("data-prev-rank");
    expect(rows[4]).toHaveAttribute("data-current-rank", "6");

    expect(screen.getByTestId("history-mover-rank-0")).toHaveTextContent("#1");
    expect(screen.getByTestId("history-mover-rank-1")).toHaveTextContent("#7");
    expect(screen.getByTestId("history-mover-rank-2")).toHaveTextContent("#3");
    expect(screen.getByTestId("history-mover-rank-3")).toHaveTextContent("#2");
    expect(screen.getByTestId("history-mover-rank-4")).toHaveTextContent("#6");

    expect(screen.getByTestId("history-mover-left-rank-0")).toHaveTextContent("#1");
    expect(screen.getByTestId("history-mover-left-rank-1")).toHaveTextContent("#7");
    expect(screen.getByTestId("history-mover-left-rank-2")).toHaveTextContent("#3");
    expect(screen.getByTestId("history-mover-left-rank-3")).toHaveTextContent("#2");
    expect(screen.getByTestId("history-mover-left-rank-4")).toHaveTextContent("#6");

    expect(svg.querySelector('[data-current-dot="0"]')).toHaveAttribute("fill", CHART_CURRENT);
    expect(svg.querySelector('[data-current-dot="1"]')).toHaveAttribute("fill", CHART_CURRENT);
    expect(svg.querySelector("marker path")).toHaveAttribute("fill", CHART_CURRENT);
    expect(svg.querySelector('[data-previous-dot="0"]')).toHaveAttribute("fill", CHART_MUTED);
    expect(svg.querySelector('[data-connector="0"]')).not.toBeNull();
    expect(svg.querySelector('[data-connector="3"]')).toBeNull();
    expect(svg.querySelector('[data-connector="4"]')).toBeNull();
    expect(svg.querySelector('[data-previous-dot="4"]')).toBeNull();
  });

  test("shortens the rank caption on compact viewports", () => {
    const original = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query === "(max-width: 640px)",
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    });
    try {
      render(() => <MonthlyMovers months={MOVER_MONTHS} series={MOVER_SERIES} />);
      expect(screen.getByTestId("history-monthly-movers-rank-caption")).toHaveTextContent("rank →");
      expect(screen.getByTestId("history-monthly-movers-rank-caption")).not.toHaveTextContent(
        "rank · better →",
      );
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: original,
      });
    }
  });

  test("showHeader={false} hides the internal title but keeps the visible month pair, note and chart", () => {
    render(() => <MonthlyMovers months={MOVER_MONTHS} series={MOVER_SERIES} showHeader={false} />);
    expect(screen.queryByTestId("history-monthly-movers-title")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Rank change over the latest month · arrows point to current rank"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("history-monthly-movers-months")).toHaveTextContent(
      "2025-11 → 2025-12",
    );
    expect(screen.getByTestId("history-monthly-movers-note")).toHaveTextContent(
      "sorted by size of move · muted = previous · amber = top 3 · cyan = current",
    );
    expect(screen.getByTestId("history-monthly-movers-chart")).toBeInTheDocument();
  });

  test("shows only the current dot when there is no previous ranked month", () => {
    const series: SectorHistorySeries[] = [
      {
        name: "ALPHA",
        is_benchmark: false,
        monthly_returns: [],
        ranks: [2],
      },
    ];
    render(() => <MonthlyMovers months={["2025-12"]} series={series} />);
    expect(screen.getByTestId("history-monthly-movers-months")).toHaveTextContent(
      "No prior ranked month · 2025-12",
    );
    const row = screen.getByTestId("history-mover-row-0");
    expect(row).not.toHaveAttribute("data-prev-rank");
    expect(row).toHaveAttribute("data-current-rank", "2");
    expect(screen.getByTestId("history-mover-left-rank-0")).toHaveTextContent("#2");
    expect(screen.getByTestId("history-monthly-movers-chart")).toBeInTheDocument();
  });

  test("renders an empty state with no ranked months", () => {
    render(() => <MonthlyMovers months={[]} series={[]} />);
    expect(screen.getByTestId("history-monthly-movers")).toBeInTheDocument();
    expect(screen.getByTestId("history-monthly-movers-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("history-monthly-movers-chart")).toBeNull();
  });
});
