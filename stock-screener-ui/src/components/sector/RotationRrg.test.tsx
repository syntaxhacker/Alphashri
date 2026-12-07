// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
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
import { RotationRrg, buildRotationRrgOption, rrgDomainOf } from "./RotationRrg";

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
    labelLayout: { hideOverlap: boolean; moveOverlap: string };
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
  test("keeps the rich sector legend for xl and shows a compact summary at 390", () => {
    renderRrg([
      row({ id: "technology", name: "Technology", quadrant: "leading" }),
      row({ id: "financials", name: "Financials", quadrant: "improving" }),
      row({ id: "energy", name: "Energy", quadrant: "lagging" }),
    ]);

    const legend = screen.getByTestId("rotation-rrg-legend");
    expect(legend).toHaveClass("hidden");
    expect(legend).toHaveClass("xl:flex");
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
      expect(option.series[0].labelLayout.moveOverlap).toBe("shiftY");

      const summary = screen.getByTestId("rotation-rrg-compact-summary");
      expect(summary).toHaveTextContent("Technology");
      expect(summary).toHaveTextContent("LEADING");
      expect(summary).toHaveTextContent("20 groups");
      expect(screen.getByTestId("rotation-rrg-legend")).toHaveClass("hidden");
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
    expect(series.labelLayout).toEqual({ hideOverlap: true, moveOverlap: "shiftY" });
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
