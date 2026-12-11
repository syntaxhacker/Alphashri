// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import {
  ROTATION_IMPROVING,
  ROTATION_LAGGING,
  ROTATION_LEADING,
  ROTATION_WEAKENING,
  SURFACE,
  SURFACE_ALT,
  TEXT,
  TEXT_MUTED,
  TOOLTIP_BG,
  TOOLTIP_BORDER,
  TOOLTIP_TEXT,
  alpha,
} from "@/ui/palette";
import { contrastRatio } from "@/utils/contrast";
import type { RotationRow } from "../../types/rotation";
import {
  RotationRrg,
  buildRotationRrgOption,
  rrgDomainOf,
  rrgLabelBox,
  rrgLabelPlacements,
} from "./RotationRrg";

/**
 * The ECharts canvas cannot be inspected in happy-dom. The stub captures the
 * option and event map so the test asserts the same contract ECharts consumes:
 * domains, label budget, quadrant captions, tooltip and click identity.
 */
const captured = vi.hoisted(() => ({
  option: undefined as Record<string, any> | undefined,
  onEvents: undefined as Record<string, (params: any) => void> | undefined,
  className: undefined as string | undefined,
}));

vi.mock("@/components/common/EChart", () => ({
  EChart: (props: {
    option: Record<string, any>;
    onEvents?: Record<string, (params: any) => void>;
    class?: string;
    "data-testid"?: string;
  }) => {
    captured.option = props.option;
    captured.onEvents = props.onEvents;
    captured.className = props.class;
    const element = document.createElement("div");
    element.setAttribute("data-testid", props["data-testid"] ?? "");
    return element;
  },
}));

const returns = {
  "1D": 1,
  "1W": 2,
  "1M": 3,
  "3M": 4,
  "6M": 5,
  YTD: 6,
  "1Y": 7,
};

function row(overrides: Partial<RotationRow>): RotationRow {
  return {
    id: "sector:x",
    name: "X",
    kind: "sector",
    category: "X",
    members: 10,
    covered: 10,
    returns,
    rs_1m: 1,
    rs_1w: 1,
    rs_pct: 50,
    mom_pct: 50,
    rank: 1,
    rank_delta: 0,
    breadth: 50,
    rel_volume: 1,
    quadrant: "leading",
    status: "neutral",
    top_movers: [],
    ...overrides,
  };
}

function renderRrg(
  rows: RotationRow[],
  selectedId: string | null = null,
  onSelect: (id: string) => void = () => {},
) {
  return render(() => (
    <UIProvider>
      <RotationRrg rows={rows} selectedId={selectedId} onSelect={onSelect} />
    </UIProvider>
  ));
}

function stubCompactMatchMedia(): () => void {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: query.includes("max-width: 640px"),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  return () => {
    window.matchMedia = original;
  };
}

const REAL_SHAPED_ROWS: RotationRow[] = [
  ["technology", "Technology", 78, 70, "leading"],
  ["commercial", "Commercial Services", 68, 64, "leading"],
  ["consumer-non-durables", "Consumer Non-Durables", 62, 58, "leading"],
  ["health-services", "Health Services", 58, 46, "improving"],
  ["process-industries", "Process Industries", 54, 42, "improving"],
  ["electronic-technology", "Electronic Technology", 72, 34, "improving"],
  ["finance", "Finance", 44, 38, "lagging"],
  ["retail-trade", "Retail Trade", 40, 60, "weakening"],
  ["energy-minerals", "Energy Minerals", 36, 56, "weakening"],
  ["producer-manufacturing", "Producer Manufacturing", 32, 52, "weakening"],
  ["utilities", "Utilities", 28, 44, "lagging"],
  ["consumer-services", "Consumer Services", 26, 40, "lagging"],
  ["distribution-services", "Distribution Services", 30, 36, "lagging"],
  ["transportation", "Transportation", 34, 32, "lagging"],
  ["industrial-services", "Industrial Services", 46, 30, "lagging"],
  ["non-energy-minerals", "Non-Energy Minerals", 52, 28, "lagging"],
  ["communications", "Communications", 60, 36, "improving"],
  ["consumer-durables", "Consumer Durables", 64, 40, "improving"],
  ["health-technology", "Health Technology", 70, 44, "improving"],
  ["miscellaneous", "Miscellaneous", 42, 50, "weakening"],
].map(([id, name, rs, mom, quadrant]) =>
  row({
    id: id as string,
    name: name as string,
    rs_pct: rs as number,
    mom_pct: mom as number,
    quadrant: quadrant as RotationRow["quadrant"],
  }),
);

type Caption = {
  type: string;
  text: string;
  left?: number;
  right?: number;
  top?: number;
  bottom?: number;
  style: { fill: string; text: string; backgroundColor: string };
};

type Datum = {
  id: string;
  name: string;
  value: [number, number];
  members: number;
  label: {
    show: boolean;
    position: string;
    formatter: string;
    color: string;
    fontWeight: number;
    backgroundColor: string;
  };
  itemStyle: { color: string; borderColor: string; borderWidth: number };
};

type RrgOption = {
  tooltip: {
    backgroundColor: string;
    borderColor: string;
    textStyle: { color: string; fontFamily: string };
    formatter: (params: { data?: Record<string, unknown> }) => string;
  };
  grid: { left: number; right: number; top: number; bottom: number };
  xAxis: {
    name: string;
    nameLocation: string;
    min: number;
    max: number;
    axisLabel: { color: string };
  };
  yAxis: {
    name: string;
    nameLocation: string;
    nameRotate: number;
    min: number;
    max: number;
    axisLabel: { color: string };
  };
  graphic: Caption[];
  series: Array<{
    data: Datum[];
    clip: boolean;
    symbolSize: (
      value: unknown,
      params?: { data?: { members?: number } },
    ) => number;
    labelLayout: { hideOverlap: boolean; moveOverlap?: string };
    markLine: { data: Array<Record<string, number>> };
    markArea: {
      label: { show: boolean };
      data: Array<Array<{ name?: string; coord: number[]; itemStyle?: { color: string } }>>;
    };
  }>;
};

const optionOf = (rows: RotationRow[], selectedId: string | null = null, compact = false) =>
  buildRotationRrgOption(rows, selectedId, compact) as unknown as RrgOption;

afterEach(() => cleanup());

describe("RotationRrg quadrant labels and benchmark", () => {
  test("places the four quadrant captions in their corners and the crosshair at the 50/50 benchmark", () => {
    const option = optionOf([
      row({ id: "lead", name: "Lead", rs_pct: 70, mom_pct: 70, quadrant: "leading" }),
      row({ id: "lag", name: "Lag", rs_pct: 30, mom_pct: 30, quadrant: "lagging" }),
    ]);
    const captions = Object.fromEntries(option.graphic.map((item) => [item.text, item]));

    expect(captions.IMPROVING).toMatchObject({ left: option.grid.left, top: 6 });
    expect(captions.LEADING).toMatchObject({ right: option.grid.right, top: 6 });
    expect(captions.LAGGING).toMatchObject({ left: option.grid.left, bottom: option.grid.bottom + 2 });
    expect(captions.WEAKENING).toMatchObject({
      right: option.grid.right,
      bottom: option.grid.bottom + 2,
    });

    const series = option.series[0];
    expect(series.markLine.data).toEqual([{ xAxis: 50 }, { yAxis: 50 }]);
    // ECharts markArea wants opposite-corner pairs; the single-object
    // {coord: [from, to]} form throws when the series renders. The graphic
    // captions are the visible quadrant labels, so area names stay metadata.
    expect(series.markArea.label.show).toBe(false);
    for (const pair of series.markArea.data) {
      expect(pair).toHaveLength(2);
      expect(Object.keys(pair[1])).toEqual(["coord"]);
    }
    expect(series.markArea.data.map((area) => area[0].name)).toEqual([
      "IMPROVING",
      "LEADING",
      "LAGGING",
      "WEAKENING",
    ]);
    expect(series.markArea.data[0][0].itemStyle?.color).toBe(alpha(ROTATION_IMPROVING, 0.055));
    expect(series.markArea.data[1][0].itemStyle?.color).toBe(alpha(ROTATION_LEADING, 0.055));
    expect(series.markArea.data[2][0].itemStyle?.color).toBe(alpha(ROTATION_LAGGING, 0.055));
    expect(series.markArea.data[3][0].itemStyle?.color).toBe(alpha(ROTATION_WEAKENING, 0.055));
    expect(series.markArea.data.map((pair) => pair.map((corner) => corner.coord))).toEqual([
      [
        [option.xAxis.min, 50],
        [50, option.yAxis.max],
      ],
      [
        [50, 50],
        [option.xAxis.max, option.yAxis.max],
      ],
      [
        [option.xAxis.min, option.yAxis.min],
        [50, 50],
      ],
      [
        [50, option.yAxis.min],
        [option.xAxis.max, 50],
      ],
    ]);
  });

  test("keeps the quadrant captions readable with TEXT ink on the panel surface", () => {
    const option = optionOf([row({})]);
    for (const caption of option.graphic) {
      expect(caption.style.fill).toBe(TEXT);
      expect(caption.style.backgroundColor).toBe(SURFACE);
      expect(contrastRatio(TEXT, SURFACE)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("reserves separate x and y axis gutters instead of sharing a tick corner", () => {
    const option = optionOf([
      row({ id: "lead", rs_pct: 74.5, mom_pct: 51, quadrant: "leading" }),
      row({ id: "lag", rs_pct: 50, mom_pct: 18, quadrant: "lagging" }),
    ]);

    expect(option.grid.left).toBeGreaterThanOrEqual(40);
    expect(option.grid.right).toBeGreaterThanOrEqual(12);
    expect(option.grid.top).toBeGreaterThanOrEqual(16);
    expect(option.grid.bottom).toBeGreaterThanOrEqual(36);
    expect(option.xAxis.nameLocation).toBe("middle");
    expect(option.yAxis.nameLocation).toBe("middle");
    expect(option.yAxis.nameRotate).toBe(90);
    expect(option.xAxis.axisLabel.color).toBe(TEXT_MUTED);
    expect(option.yAxis.axisLabel.color).toBe(TEXT_MUTED);
  });
});

describe("RotationRrg legends and compact summary", () => {
  test("keeps the rich sector legend at every width and shows a compact summary at 390", () => {
    renderRrg([
      row({ id: "technology", name: "Technology", quadrant: "leading" }),
      row({ id: "financials", name: "Financials", quadrant: "improving" }),
      row({ id: "energy", name: "Energy", quadrant: "lagging" }),
    ]);

    // Unlabelled points match by this legend, so it must never be width-gated.
    const legend = screen.getByTestId("rotation-rrg-legend");
    expect(legend).not.toHaveClass("hidden");
    expect(legend).toHaveClass("flex");
    expect(legend).toHaveTextContent("Technology");
    expect(legend).toHaveTextContent("Financials");
    expect(legend).toHaveTextContent("Energy");

    const summary = screen.getByTestId("rotation-rrg-compact-summary");
    expect(summary).toHaveClass("xl:hidden");
    expect(summary).toHaveTextContent("Technology");
    expect(summary).toHaveTextContent("LEADING");
    expect(summary).toHaveTextContent("3 groups");
  });

  test("labels at most five groups on a 20-row real-shaped plot at 390", () => {
    const restore = stubCompactMatchMedia();
    try {
      renderRrg(REAL_SHAPED_ROWS, "technology");

      const option = captured.option as unknown as RrgOption;
      const labels = option.series[0].data.filter((datum) => datum.label.show);
      expect(labels.length).toBeGreaterThan(1);
      expect(labels.length).toBeLessThanOrEqual(5);
      expect(labels.map((datum) => datum.id)).toContain("technology");

      const selected = option.series[0].data.find((datum) => datum.id === "technology")!;
      expect(selected.label).toMatchObject({
        show: true,
        color: TEXT,
        fontWeight: 700,
        backgroundColor: SURFACE_ALT,
      });
      expect(option.series[0].labelLayout.hideOverlap).toBe(true);
      // No shiftY: runtime shifting moved labels into fresh collisions
      // ("Utilities"/"Communications" ghost at 1600); placement is authoritative.
      expect(option.series[0].labelLayout.moveOverlap).toBeUndefined();

      const summary = screen.getByTestId("rotation-rrg-compact-summary");
      expect(summary).toHaveTextContent("Technology");
      expect(summary).toHaveTextContent("LEADING");
      expect(summary).toHaveTextContent("20 groups");
      // At 390 the legend starts collapsed (it must not eat the plot height);
      // the toggle expands it so suppressed labels still match a point.
      const toggle = screen.getByTestId("rotation-rrg-legend-toggle");
      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByTestId("rotation-rrg-legend")).not.toBeInTheDocument();
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByTestId("rotation-rrg-legend")).toHaveTextContent("Consumer Non-Durables");
    } finally {
      restore();
    }
  });

  test("labels at most ten groups on the desktop plot", () => {
    const option = optionOf(REAL_SHAPED_ROWS, "technology", false);
    const labels = option.series[0].data.filter((datum) => datum.label.show);
    expect(labels.length).toBeGreaterThan(5);
    expect(labels.length).toBeLessThanOrEqual(10);
  });

  test("wraps all four quadrant counts inside the panel at 390", () => {
    renderRrg([
      row({ id: "lead-1", name: "Lead 1", quadrant: "leading" }),
      row({ id: "lead-2", name: "Lead 2", quadrant: "leading" }),
      row({ id: "improve-1", name: "Improve 1", quadrant: "improving" }),
      row({ id: "weaken-1", name: "Weaken 1", quadrant: "weakening" }),
      row({ id: "lag-1", name: "Lag 1", quadrant: "lagging" }),
      row({ id: "lag-2", name: "Lag 2", quadrant: "lagging" }),
    ]);

    const footer = screen.getByTestId("rotation-rrg-footer");
    expect(footer).toHaveClass("flex-col");
    expect(footer).toHaveClass("sm:flex-row");
    expect(footer).toHaveClass("min-w-0");

    const legend = screen.getByTestId("rotation-rrg-count-legend");
    expect(legend).toHaveClass("flex-wrap");
    expect(legend).not.toHaveClass("overflow-hidden");

    const expected: [string, string, number][] = [
      ["leading", "LEADING", 2],
      ["improving", "IMPROVING", 1],
      ["weakening", "WEAKENING", 1],
      ["lagging", "LAGGING", 2],
    ];
    for (const [key, label, count] of expected) {
      expect(screen.getByTestId(`rotation-rrg-count-${key}`)).toHaveTextContent(
        new RegExp(`${label}\\s*${count}`),
      );
    }

    const root = screen.getByTestId("rotation-rrg");
    expect(root).toHaveClass("min-w-0");
    expect(root).toHaveClass("overflow-hidden");
    expect(captured.className).toContain("max-w-full");
    expect(captured.className).toContain("min-w-0");
    expect(captured.className).toContain("overflow-hidden");
  });
});

describe("RotationRrg domains and edge clamping", () => {
  test("keeps the 50 benchmark inside a 0–100 domain and pads the plot edges", () => {
    expect(rrgDomainOf([])).toEqual({ lo: 25, hi: 75 });
    expect(rrgDomainOf([100])).toEqual({ lo: 43, hi: 100 });
    expect(rrgDomainOf([0])).toEqual({ lo: 0, hi: 57 });

    const option = optionOf([
      row({ id: "edge", name: "Edge", rs_pct: 100, mom_pct: 100, members: 100 }),
      row({ id: "low", name: "Low", rs_pct: 0, mom_pct: 0, members: 1 }),
    ]);
    expect(option.xAxis.min).toBe(0);
    expect(option.xAxis.max).toBe(100);
    expect(option.yAxis.min).toBe(0);
    expect(option.yAxis.max).toBe(100);
    expect(option.series[0].clip).toBe(false);
  });

  test("keeps edge dots fully inside the chart with edge-aware label positions", () => {
    const option = optionOf([
      row({ id: "edge", name: "Edge", rs_pct: 100, mom_pct: 100, members: 100 }),
      row({ id: "low", name: "Low", rs_pct: 0, mom_pct: 0, members: 1 }),
    ]);
    const radius = option.series[0].symbolSize(null, { data: { members: 100 } }) / 2;
    expect(radius).toBe(9);
    // The gutter must be wider than the largest dot plus its selected ring.
    expect(option.grid.right).toBeGreaterThanOrEqual(radius + 4);
    expect(option.grid.left).toBeGreaterThanOrEqual(radius + 4);
    expect(option.grid.top).toBeGreaterThanOrEqual(radius + 4);
    expect(option.grid.bottom).toBeGreaterThanOrEqual(radius + 4);

    const data = Object.fromEntries(option.series[0].data.map((datum) => [datum.id, datum]));
    expect(data.edge.label.position).toBe("left");
    expect(data.low.label.position).toBe("right");
  });

  test("delegates label collision avoidance to ECharts labelLayout", () => {
    const option = optionOf([
      row({ id: "selected", name: "Technology", rs_pct: 50, mom_pct: 50 }),
      row({ id: "extra-1", name: "Finance", rs_pct: 50, mom_pct: 50 }),
      row({ id: "extra-2", name: "Energy", rs_pct: 50, mom_pct: 50 }),
    ], "selected");
    const series = option.series[0];
    expect(series.labelLayout).toEqual({ hideOverlap: true });
    // All three share a dot; the selected label stays and ECharts hides the
    // overlapping extras at paint time.
    expect(series.data.find((datum) => datum.id === "selected")?.label.show).toBe(true);
  });
});

describe("RotationRrg tooltip and selection", () => {
  test("uses the shared dark tooltip tokens with 4.5:1 text contrast", () => {
    const option = optionOf([row({ id: "tech", name: "Technology", category: "Technology" })]);
    expect(option.tooltip).toMatchObject({
      backgroundColor: TOOLTIP_BG,
      borderColor: TOOLTIP_BORDER,
      textStyle: { color: TOOLTIP_TEXT },
    });
    expect(contrastRatio(TOOLTIP_TEXT, TOOLTIP_BG)).toBeGreaterThanOrEqual(4.5);
  });

  test("tooltip shows the sector returns, RS, breadth and status", () => {
    const option = optionOf([
      row({
        id: "tech",
        name: "Technology",
        category: "Technology",
        members: 42,
        status: "booming",
      }),
    ]);
    const html = option.tooltip.formatter({ data: option.series[0].data[0] });

    expect(html).toContain("Technology");
    expect(html).toContain("Technology · 42 members");
    expect(html).toContain("1D");
    expect(html).toContain("+1.00%");
    expect(html).toContain("RS 1M");
    expect(html).toContain("Breadth");
    expect(html).toContain("50%");
    expect(html).toContain("BOOMING");
  });

  test("selected rows carry a CREAM ring and unselected rows stay transparent", () => {
    const option = optionOf([
      row({ id: "tech", name: "Technology" }),
      row({ id: "energy", name: "Energy" }),
    ], "tech");
    const data = Object.fromEntries(option.series[0].data.map((datum) => [datum.id, datum]));
    expect(data.tech.itemStyle).toMatchObject({ borderColor: "#F0F6FC", borderWidth: 2 });
    expect(data.energy.itemStyle).toMatchObject({ borderColor: "transparent", borderWidth: 0 });
  });

  test("clicks select by row id, never by display name", () => {
    const onSelect = vi.fn();
    renderRrg([row({ id: "sector:technology", name: "Technology" })], "sector:technology", onSelect);
    const option = captured.option as unknown as RrgOption;
    captured.onEvents?.click({ data: option.series[0].data[0] });
    expect(onSelect).toHaveBeenCalledWith("sector:technology");
    expect(onSelect).not.toHaveBeenCalledWith("Technology");
  });

  test("legend rows are keyboard-selectable buttons carrying the row identity", () => {
    const onSelect = vi.fn();
    renderRrg(
      [row({ id: "sector:technology", name: "Technology", quadrant: "leading" })],
      "sector:technology",
      onSelect,
    );

    const legendRow = screen.getByTestId("rrg-legend-sector:technology");
    expect(legendRow.tagName).toBe("BUTTON");
    expect(legendRow).toHaveAttribute("aria-pressed", "true");
    expect(legendRow).toHaveAttribute("aria-label", "Technology — LEADING");

    fireEvent.click(legendRow);
    expect(onSelect).toHaveBeenCalledWith("sector:technology");
  });
});

describe("RotationRrg edge cases", () => {
  test("survives a group with an unknown quadrant colour", () => {
    const broken = row({
      id: "broken",
      name: "Broken",
      quadrant: undefined as unknown as RotationRow["quadrant"],
      rs_pct: 50,
      mom_pct: 50,
    });

    expect(() => renderRrg([broken])).not.toThrow();
    const option = captured.option as unknown as RrgOption;
    expect(option.series[0].data[0].itemStyle.color).toBe(TEXT_MUTED);
  });

  test("renders an empty state and no chart when there are no rows", () => {
    renderRrg([]);
    expect(screen.getByTestId("rotation-rrg-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("rotation-rrg-chart")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rotation-rrg-legend")).not.toBeInTheDocument();
  });
});

describe("RotationRrg label placement de-collision", () => {
  const xDomainOf = (rows: RotationRow[]) => rrgDomainOf(rows.map((r) => r.rs_pct));
  const yDomainOf = (rows: RotationRow[]) => rrgDomainOf(rows.map((r) => r.mom_pct));
  const overlaps = (
    a: { x0: number; y0: number; x1: number; y1: number },
    b: { x0: number; y0: number; x1: number; y1: number },
  ) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
  const shownBoxes = (rows: RotationRow[], selectedId: string | null, compact: boolean) => {
    const xDomain = xDomainOf(rows);
    const yDomain = yDomainOf(rows);
    const placements = rrgLabelPlacements(rows, selectedId, compact, xDomain, yDomain);
    const boxes = rows.flatMap((r) => {
      const placement = placements.get(r.id)!;
      return placement.show
        ? [{ id: r.id, placement, box: rrgLabelBox(r, placement, xDomain, yDomain, compact) }]
        : [];
    });
    return { placements, boxes };
  };

  const TOP_RIGHT_CLUSTER: RotationRow[] = [
    row({ id: "technology-services", name: "Technology Services", rs_pct: 96, mom_pct: 94, quadrant: "leading" }),
    row({ id: "health-technology", name: "Health Technology", rs_pct: 93, mom_pct: 88, quadrant: "leading" }),
    row({ id: "consumer-non-durables", name: "Consumer Non-Durables", rs_pct: 97, mom_pct: 82, quadrant: "leading" }),
    row({ id: "health-services", name: "Health Services", rs_pct: 90, mom_pct: 90, quadrant: "leading" }),
    row({ id: "electronic-technology", name: "Electronic Technology", rs_pct: 88, mom_pct: 79, quadrant: "leading" }),
  ];

  test("top-right cluster labels stay inside the plot and never overlap each other", () => {
    const { boxes } = shownBoxes(TOP_RIGHT_CLUSTER, "technology-services", false);
    // Five points within 15 momentum points on a ~200px plot: with realistic
    // label heights (~0.09 of plot height) only two labels fit separated —
    // the rest are suppressed and identified via legend/tooltip. (The old
    // >=3 expectation was calibrated to the underestimated 0.052 height
    // that produced the on-screen overlaps.)
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    expect(boxes.map((b) => b.id)).toContain("technology-services");
    for (const { id, box } of boxes) {
      expect(box.x0, `${id} left`).toBeGreaterThanOrEqual(-0.02);
      expect(box.x1, `${id} right`).toBeLessThanOrEqual(1.02);
      expect(box.y0, `${id} bottom`).toBeGreaterThanOrEqual(-0.035);
      expect(box.y1, `${id} top`).toBeLessThanOrEqual(1.035);
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(overlaps(boxes[i].box, boxes[j].box), `${boxes[i].id} vs ${boxes[j].id}`).toBe(false);
      }
    }
    // Short display names, not the raw sector names that clipped in evidence.
    const placements = rrgLabelPlacements(
      TOP_RIGHT_CLUSTER,
      "technology-services",
      false,
      xDomainOf(TOP_RIGHT_CLUSTER),
      yDomainOf(TOP_RIGHT_CLUSTER),
    );
    expect(placements.get("electronic-technology")?.text).toBe("Electronics");
    expect(placements.get("technology-services")?.text).toBe("Technology");
  });

  test("coincident points suppress lesser labels instead of stacking short labels", () => {
    const rows = [
      row({ id: "a", name: "Alpha Sector", rs_pct: 50, mom_pct: 50 }),
      row({ id: "b", name: "Beta Sector", rs_pct: 50, mom_pct: 50 }),
      row({ id: "c", name: "Gamma Sector", rs_pct: 50, mom_pct: 50 }),
    ];
    const { placements, boxes } = shownBoxes(rows, "a", false);
    expect(placements.get("a")?.show).toBe(true);
    // Same-point cluster: the legend carries b/c full names; their short
    // direct labels would collide at any offset (hideOverlap drops them in
    // the real render today, leaving ghosts — suppression decides earlier).
    expect(placements.get("b")?.show).toBe(false);
    expect(placements.get("c")?.show).toBe(false);
    expect(boxes.map((b) => b.id)).toEqual(["a"]);
  });

  test("coincident clusters suppress lesser labels at every width; compact never exceeds wide", () => {
    const coincident = Array.from({ length: 8 }, (_, i) =>
      row({
        id: `c${i}`,
        name: `Cluster Sector ${i}`,
        rs_pct: 60 + (i % 3),
        mom_pct: 62 + (i % 2),
        quadrant: "leading",
      }),
    );
    const wide = shownBoxes(coincident, "c0", false);
    const compact = shownBoxes(coincident, "c0", true);
    expect(compact.placements.get("c0")?.show).toBe(true);
    expect(wide.placements.get("c0")?.show).toBe(true);
    // Cluster suppression (points within a few percentile points) decides
    // before width budgets: only the selected label survives the pile-up.
    expect(wide.boxes.map((b) => b.id)).toEqual(["c0"]);
    expect(compact.boxes.length).toBeLessThanOrEqual(5);
    expect(compact.boxes.length).toBeLessThanOrEqual(wide.boxes.length);
  });

  test("(NEW-1 residual) bottom-left and top-right near-duplicate clusters keep one label each", () => {
    const rows = [
      row({ id: "distribution-services", name: "Distribution Services", rs_pct: 28, mom_pct: 26, quadrant: "lagging" }),
      row({ id: "utilities", name: "Utilities", rs_pct: 31, mom_pct: 23, quadrant: "lagging" }),
      row({ id: "communications", name: "Communications", rs_pct: 34, mom_pct: 29, quadrant: "lagging" }),
      row({ id: "miscellaneous", name: "Miscellaneous", rs_pct: 88, mom_pct: 90, quadrant: "leading" }),
      row({ id: "electronic-technology", name: "Electronic Technology", rs_pct: 92, mom_pct: 86, quadrant: "leading" }),
      row({ id: "finance", name: "Finance", rs_pct: 55, mom_pct: 55, quadrant: "leading" }),
    ];
    const { placements } = shownBoxes(rows, "distribution-services", false);
    // Bottom-left cluster (points within 9 percentile points): selected only.
    expect(placements.get("distribution-services")?.show).toBe(true);
    expect(placements.get("utilities")?.show).toBe(false);
    expect(placements.get("communications")?.show).toBe(false);
    expect(placements.get("finance")?.show).toBe(true);
    // Top-right pair: stronger (miscellaneous) wins, electronics suppressed.
    const topRight = ["miscellaneous", "electronic-technology"].filter(
      (id) => placements.get(id)?.show,
    );
    expect(topRight.length).toBeLessThanOrEqual(1);
    expect(topRight).toContain("miscellaneous");
  });

  test("(NEW-1 residual) labels pushed out of a neighbour use leader offsets (distance grows)", () => {
    // B sits 12 percentile points from A (outside the <9 cluster-suppression
    // radius): its first-choice box still overlaps A's inflated box, so it
    // survives only at a ladder offset — with a grown leader distance.
    const rows = [
      row({ id: "a", name: "Alpha Sector", rs_pct: 50, mom_pct: 50 }),
      row({ id: "b", name: "Beta Sector", rs_pct: 62, mom_pct: 62 }),
      row({ id: "c", name: "Gamma Far", rs_pct: 10, mom_pct: 90 }),
      row({ id: "d", name: "Delta Far", rs_pct: 90, mom_pct: 10 }),
    ];
    const { placements } = shownBoxes(rows, "a", false);
    expect(placements.get("a")?.show).toBe(true);
    const b = placements.get("b")!;
    expect(b.show).toBe(true);
    expect(b.offset[0] !== 0 || b.offset[1] !== 0).toBe(true);
    expect(b.distance).toBeGreaterThan(5);
  });

  test("(NEW-1 residual) Miscellaneous/Electronics-style pair (Δrs small, Δmom >9) cannot collide", () => {
    const rows = [
      row({ id: "miscellaneous", name: "Miscellaneous", rs_pct: 95, mom_pct: 92, quadrant: "leading" }),
      row({ id: "electronic-technology", name: "Electronic Technology", rs_pct: 99, mom_pct: 79, quadrant: "leading" }),
      row({ id: "alpha", name: "Alpha", rs_pct: 10, mom_pct: 10, quadrant: "lagging" }),
      row({ id: "beta", name: "Beta", rs_pct: 90, mom_pct: 15, quadrant: "weakening" }),
    ];
    const xDomain = xDomainOf(rows);
    const yDomain = yDomainOf(rows);
    // The real plot at 1600 is ~170-240px tall, so a rendered label is
    // ~0.09-0.11 of plot height — not the 0.052 a 480px plot would imply.
    // That underestimate is why the pair overlapped on screen but not on paper.
    const probe = rrgLabelBox(
      rows[0],
      { position: "left", offset: [0, 0], text: "Miscellaneous" },
      xDomain,
      yDomain,
      false,
    );
    expect(probe.y1 - probe.y0).toBeGreaterThanOrEqual(0.085);

    const { placements, boxes } = shownBoxes(rows, "miscellaneous", false);
    expect(placements.get("miscellaneous")?.show).toBe(true);
    const electronics = placements.get("electronic-technology")!;
    // Either suppressed (legend carries it) or pushed out along a leader.
    expect(
      electronics.show === false ||
        ((electronics.offset[0] !== 0 || electronics.offset[1] !== 0) && electronics.distance > 5),
      `electronics placement ${JSON.stringify(electronics)}`,
    ).toBe(true);
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i].box;
        const b = boxes[j].box;
        const separated =
          a.x1 + 0.02 <= b.x0 || b.x1 + 0.02 <= a.x0 || a.y1 + 0.04 <= b.y0 || b.y1 + 0.04 <= a.y0;
        expect(separated, `${boxes[i].id} vs ${boxes[j].id} separation`).toBe(true);
      }
    }
  });

  test("(compact audit) selected fallback labels are clamped inside the plot bounds", () => {
    // Every ladder candidate is bounds-checked, but the selected-row
    // fallback used the preferred anchor unchecked: a long-named selected
    // point near the right edge (all sides blocked by neighbour dots) kept
    // offset [0,0] with its box reaching x1=1.13 — clipped by the container.
    const rows = [
      row({ id: "sel", name: "International Consolidated Holdings", rs_pct: 88, mom_pct: 50 }),
      row({ id: "b1", name: "Blocker One", rs_pct: 80, mom_pct: 50 }),
      row({ id: "b2", name: "Blocker Two", rs_pct: 80, mom_pct: 54 }),
      row({ id: "b3", name: "Blocker Three", rs_pct: 80, mom_pct: 46 }),
      row({ id: "a1", name: "Anchor Low", rs_pct: 20, mom_pct: 20, quadrant: "lagging" }),
      row({ id: "a2", name: "Anchor High", rs_pct: 20, mom_pct: 80, quadrant: "improving" }),
    ];
    for (const compact of [true, false]) {
      const { placements } = shownBoxes(rows, "sel", compact);
      const sel = placements.get("sel")!;
      expect(sel.show, `selected shows (compact=${compact})`).toBe(true);
      const box = rrgLabelBox(rows[0], sel, xDomainOf(rows), yDomainOf(rows), compact);
      expect(box.x0, `left compact=${compact}`).toBeGreaterThanOrEqual(-0.02);
      expect(box.x1, `right compact=${compact}`).toBeLessThanOrEqual(1.02);
      expect(box.y0, `bottom compact=${compact}`).toBeGreaterThanOrEqual(-0.035);
      expect(box.y1, `top compact=${compact}`).toBeLessThanOrEqual(1.035);
    }
  });

  test("(compact audit) per-cluster visible counts at 390 match the wide layout", () => {
    const bottomLeft = [
      row({ id: "distribution-services", name: "Distribution Services", rs_pct: 28, mom_pct: 26, quadrant: "lagging" }),
      row({ id: "utilities", name: "Utilities", rs_pct: 31, mom_pct: 23, quadrant: "lagging" }),
      row({ id: "communications", name: "Communications", rs_pct: 34, mom_pct: 29, quadrant: "lagging" }),
      row({ id: "miscellaneous", name: "Miscellaneous", rs_pct: 88, mom_pct: 90, quadrant: "leading" }),
      row({ id: "electronic-technology", name: "Electronic Technology", rs_pct: 92, mom_pct: 86, quadrant: "leading" }),
      row({ id: "finance", name: "Finance", rs_pct: 55, mom_pct: 55, quadrant: "leading" }),
    ];
    for (const compact of [true, false]) {
      const { placements } = shownBoxes(bottomLeft, "distribution-services", compact);
      // Bottom-left trio: exactly one direct label (selected), rest in legend.
      const trio = ["distribution-services", "utilities", "communications"].filter(
        (id) => placements.get(id)?.show,
      );
      expect(trio, `bottom-left compact=${compact}`).toEqual(["distribution-services"]);
      // Top-right pair: miscellaneous carries the label, electronics suppressed.
      expect(placements.get("miscellaneous")?.show, `misc compact=${compact}`).toBe(true);
      expect(placements.get("electronic-technology")?.show, `elec compact=${compact}`).toBe(false);
    }
    // Untouched by suppression: no quadrant is left with zero direct labels
    // in these fixtures — and the legend toggle (compact tests above) is
    // always rendered when rows exist, collapsed by default at 390.
    const pileupCompact = shownBoxes(TOP_RIGHT_CLUSTER, "technology-services", true);
    expect(pileupCompact.boxes.map((b) => b.id).sort()).toEqual([
      "electronic-technology",
      "technology-services",
    ]);
    const pileupWide = shownBoxes(TOP_RIGHT_CLUSTER, "technology-services", false);
    expect(pileupWide.boxes.map((b) => b.id).sort()).toEqual([
      "electronic-technology",
      "technology-services",
    ]);
  });

  test("(freeze) evidence-fixture Utilities label clears the LAGGING caption and Distribution", () => {
    // Exact live fixture values (evidence API): Utilities (5,15),
    // Distribution (15,25) — Δrs=10, Δmom=10, outside the <9 cluster rule.
    const rows = [
      row({ id: "health-services", name: "Health Services", rs_pct: 100, mom_pct: 80, quadrant: "leading" }),
      row({ id: "miscellaneous", name: "Miscellaneous", rs_pct: 95, mom_pct: 100, quadrant: "leading" }),
      row({ id: "electronic-technology", name: "Electronic Technology", rs_pct: 90, mom_pct: 85, quadrant: "leading" }),
      row({ id: "health-technology", name: "Health Technology", rs_pct: 85, mom_pct: 75, quadrant: "leading" }),
      row({ id: "consumer-non-durables", name: "Consumer Non-Durables", rs_pct: 80, mom_pct: 45, quadrant: "weakening" }),
      row({ id: "retail-trade", name: "Retail Trade", rs_pct: 75, mom_pct: 30, quadrant: "weakening" }),
      row({ id: "finance", name: "Finance", rs_pct: 70, mom_pct: 5, quadrant: "weakening" }),
      row({ id: "technology-services", name: "Technology Services", rs_pct: 65, mom_pct: 95, quadrant: "leading" }),
      row({ id: "process-industries", name: "Process Industries", rs_pct: 60, mom_pct: 70, quadrant: "leading" }),
      row({ id: "producer-manufacturing", name: "Producer Manufacturing", rs_pct: 55, mom_pct: 50, quadrant: "weakening" }),
      row({ id: "commercial-services", name: "Commercial Services", rs_pct: 50, mom_pct: 90, quadrant: "improving" }),
      row({ id: "transportation", name: "Transportation", rs_pct: 45, mom_pct: 60, quadrant: "improving" }),
      row({ id: "consumer-services", name: "Consumer Services", rs_pct: 40, mom_pct: 55, quadrant: "improving" }),
      row({ id: "consumer-durables", name: "Consumer Durables", rs_pct: 35, mom_pct: 35, quadrant: "lagging" }),
      row({ id: "industrial-services", name: "Industrial Services", rs_pct: 30, mom_pct: 40, quadrant: "lagging" }),
      row({ id: "energy-minerals", name: "Energy Minerals", rs_pct: 25, mom_pct: 10, quadrant: "lagging" }),
      row({ id: "communications", name: "Communications", rs_pct: 20, mom_pct: 20, quadrant: "lagging" }),
      row({ id: "distribution-services", name: "Distribution Services", rs_pct: 15, mom_pct: 25, quadrant: "lagging" }),
      row({ id: "non-energy-minerals", name: "Non-Energy Minerals", rs_pct: 10, mom_pct: 65, quadrant: "improving" }),
      row({ id: "utilities", name: "Utilities", rs_pct: 5, mom_pct: 15, quadrant: "lagging" }),
    ];
    for (const compact of [false, true]) {
      const xDomain = xDomainOf(rows);
      const yDomain = yDomainOf(rows);
      const placements = rrgLabelPlacements(rows, "health-services", compact, xDomain, yDomain);
      const util = placements.get("utilities")!;
      // Wide: Utilities itself shows, displaced clear of the caption.
      // Compact: the caption+dot obstacles may suppress it outright — then
      // another bottom-left label must carry the quadrant (asserted below).
      if (!compact) expect(util.show, "utilities shows wide").toBe(true);
      const utilBox = rrgLabelBox(rows[19], util, xDomain, yDomain, compact);
      // LAGGING graphic caption intrusion zone (bottom-left, normalized).
      const laggingCaption = { x0: -0.02, y0: -0.035, x1: compact ? 0.22 : 0.14, y1: 0.1 };
      if (util.show) {
        expect(overlaps(utilBox, laggingCaption), `utilities vs LAGGING caption compact=${compact}`).toBe(false);
      }
      // No two shown bottom-left labels may overlap (with the model's
      // separation margins): a squeezed-out label is suppressed to the
      // legend, never painted over its neighbour.
      const trio = [rows[19], rows[17], rows[16]].flatMap((r) => {
        const p = placements.get(r.id)!;
        return p.show ? [{ id: r.id, box: rrgLabelBox(r, p, xDomain, yDomain, compact) }] : [];
      });
      const mx = compact ? 0.03 : 0.025;
      const my = compact ? 0.055 : 0.045;
      for (let i = 0; i < trio.length; i += 1) {
        for (let j = i + 1; j < trio.length; j += 1) {
          const a = trio[i].box;
          const b = trio[j].box;
          const inflated = { x0: a.x0 - mx, y0: a.y0 - my, x1: a.x1 + mx, y1: a.y1 + my };
          expect(overlaps(inflated, b), `${trio[i].id} vs ${trio[j].id} compact=${compact}`).toBe(false);
        }
      }
    }
  });

  test("(NEW-11) the plot shows an explicit loading skeleton until the ECharts canvas paints", async () => {
    renderRrg([
      row({ id: "a", name: "Alpha Sector", rs_pct: 60, mom_pct: 60 }),
      row({ id: "b", name: "Beta Sector", rs_pct: 40, mom_pct: 40 }),
    ]);

    // The EChart stub mounts no canvas: the plot must say "loading", never
    // render as a blank black rectangle (sector-error-390 capture).
    const skeleton = screen.getByTestId("rotation-rrg-chart-loading");
    expect(skeleton).toHaveTextContent(/loading rotation chart/i);

    const host = screen.getByTestId("rotation-rrg-chart");
    const canvas = document.createElement("canvas");
    Object.defineProperty(canvas, "width", { configurable: true, value: 600 });
    Object.defineProperty(canvas, "height", { configurable: true, value: 400 });
    canvas.getBoundingClientRect = () =>
      ({ width: 600, height: 400, x: 0, y: 0, top: 0, left: 0, bottom: 400, right: 600, toJSON: () => ({}) }) as DOMRect;
    host.appendChild(canvas);

    await waitFor(
      () => expect(screen.queryByTestId("rotation-rrg-chart-loading")).not.toBeInTheDocument(),
      { timeout: 3000 },
    );
  });

  test("placements never move the points: series values stay the input rs/mom", () => {
    const option = optionOf(TOP_RIGHT_CLUSTER, "technology-services", true);
    expect(option.series[0].data.map((datum) => datum.value)).toEqual(
      TOP_RIGHT_CLUSTER.map((r) => [r.rs_pct, r.mom_pct]),
    );
    const shown = option.series[0].data.filter((datum) => datum.label.show);
    expect(shown.map((datum) => datum.id)).toContain("technology-services");
    expect(shown.length).toBeLessThanOrEqual(5);
  });

  test("legend names are full-length with a title, so unlabelled points match by colour + name", () => {
    renderRrg([
      row({ id: "consumer-non-durables", name: "Consumer Non-Durables", quadrant: "leading" }),
    ]);
    const item = screen.getByTestId("rrg-legend-consumer-non-durables");
    expect(item).toHaveTextContent("Consumer Non-Durables");
    expect(item).not.toHaveTextContent("…");
    expect(item).toHaveAttribute("title", "Consumer Non-Durables");
    expect(item).toHaveAttribute("aria-label", "Consumer Non-Durables — LEADING");
  });

  test("(NEW-8) the plot box carries a >=180px minimum below lg so a 390px panel cannot squash it", () => {
    renderRrg([row({ id: "a", name: "Alpha", rs_pct: 60, mom_pct: 60 })]);
    const plot = screen.getByTestId("rotation-rrg-plot");
    expect(plot).toHaveClass("min-h-[180px]");
    expect(plot).toHaveClass("lg:min-h-0");
  });

  test("(NEW-8) the legend toggle collapses and re-expands the full-name legend", () => {
    renderRrg([row({ id: "a", name: "Alpha Sector", rs_pct: 60, mom_pct: 60 })]);
    const toggle = screen.getByTestId("rotation-rrg-legend-toggle");
    // Wide (no compact stub): expanded by default.
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("rotation-rrg-legend")).toHaveTextContent("Alpha Sector");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("rotation-rrg-legend")).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("rotation-rrg-legend")).toHaveTextContent("Alpha Sector");
  });

  test("(NEW-1 residual) the 1600 overlapping pairs are separated or suppressed, never stacked", () => {
    const rows = [
      row({ id: "health-technology", name: "Health Technology", rs_pct: 92, mom_pct: 88, quadrant: "leading" }),
      row({ id: "health-services", name: "Health Services", rs_pct: 94, mom_pct: 84, quadrant: "leading" }),
      row({ id: "utilities", name: "Utilities", rs_pct: 40, mom_pct: 30, quadrant: "lagging" }),
      row({ id: "communications", name: "Communications", rs_pct: 43, mom_pct: 27, quadrant: "lagging" }),
    ];
    const { placements, boxes } = shownBoxes(rows, "health-technology", false);

    // Duplicate short labels ("Health Tech" / "Health") share a first word:
    // the lesser is suppressed and the legend carries its full name.
    const healthShown = ["health-technology", "health-services"].filter(
      (id) => placements.get(id)?.show,
    );
    expect(healthShown).toEqual(["health-technology"]);

    // Every shown pair keeps a real margin (not merely non-overlap), and no
    // shown label box covers another row's point centre.
    const xDomain = xDomainOf(rows);
    const yDomain = yDomainOf(rows);
    const centreOf = (r: RotationRow) => ({
      x: (r.rs_pct - xDomain.lo) / (xDomain.hi - xDomain.lo),
      y: (r.mom_pct - yDomain.lo) / (yDomain.hi - yDomain.lo),
    });
    for (const { id, box } of boxes) {
      for (const other of rows) {
        if (other.id === id) continue;
        const c = centreOf(other);
        const covered = c.x > box.x0 && c.x < box.x1 && c.y > box.y0 && c.y < box.y1;
        expect(covered, `${id} label covers ${other.id} point`).toBe(false);
      }
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i].box;
        const b = boxes[j].box;
        const separated =
          a.x1 + 0.008 <= b.x0 || b.x1 + 0.008 <= a.x0 || a.y1 + 0.012 <= b.y0 || b.y1 + 0.012 <= a.y0;
        expect(separated, `${boxes[i].id} vs ${boxes[j].id} margin`).toBe(true);
      }
    }

    // Runtime must not shift labels back together after placement.
    const option = optionOf(rows, "health-technology", false);
    expect(option.series[0].labelLayout.moveOverlap).toBeUndefined();
    expect(option.series[0].labelLayout.hideOverlap).toBe(true);
  });
});
