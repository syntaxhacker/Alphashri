// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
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
  ROTATION_RRG_DENSE_ROWS,
  ROTATION_RRG_ROWS,
} from "../../stories/components/sector/fixtures";
import {
  RotationRrg,
  buildRotationRrgOption,
  jitteredDisplayPoints,
  normalizeRotationTrail,
  rrgDomainOf,
  rrgLabelBox,
  type BuildRotationRrgOptions,
} from "./RotationRrg";

/**
 * The ECharts canvas cannot be inspected in happy-dom. The stub captures the
 * option and event map so the test asserts the same contract ECharts consumes:
 * data domain, all-heads labels, tapered trail, quadrant tints, crosshair.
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
  hiddenIds?: ReadonlySet<string>,
) {
  return render(() => (
    <UIProvider>
      <RotationRrg rows={rows} selectedId={selectedId} onSelect={onSelect} hiddenIds={hiddenIds} />
    </UIProvider>
  ));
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

type Datum = {
  id: string;
  name: string;
  value: [number, number];
  selected?: boolean;
  rs_pct?: number;
  mom_pct?: number;
  period?: string;
  age?: number;
  symbolSize?: number;
  trailDelta?: { dRs: number; dMom: number; from: string; to: string } | null;
  members: number;
  label: {
    show: boolean;
    position: string;
    offset?: [number, number];
    distance?: number;
    formatter: string;
    color: string;
    fontWeight: number;
    fontSize: number;
    backgroundColor: string;
  };
  itemStyle: {
    color: string;
    borderColor: string;
    borderWidth: number;
    shadowBlur?: number;
    shadowColor?: string;
  };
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
    splitLine: { show: boolean };
    axisLabel: { color: string; formatter?: (value: number) => string };
  };
  yAxis: {
    name: string;
    nameLocation: string;
    nameRotate: number;
    min: number;
    max: number;
    splitLine: { show: boolean };
    axisLabel: { color: string; formatter?: (value: number) => string };
  };
  animation?: boolean;
  dataZoom?: unknown;
  graphic?: unknown;
  series: Array<{
    id?: string;
    name?: string;
    type?: string;
    z?: number;
    silent?: boolean;
    symbol?: string;
    smooth?: boolean;
    connectNulls?: boolean;
    tooltip?: { show: boolean };
    lineStyle?: { color?: string; width?: number; opacity?: number };
    data: Datum[];
    clip: boolean;
    symbolSize: (
      value: unknown,
      params?: { data?: { id?: string; members?: number; symbolSize?: number; age?: number } },
    ) => number;
    labelLayout: { hideOverlap: boolean; moveOverlap?: string };
    emphasis: { label: { show: boolean } };
    markLine: {
      data: Array<Record<string, number>>;
      lineStyle: { color: string; type: string; width: number };
    };
    markArea: {
      label: { show: boolean };
      data: Array<
        Array<{
          name?: string;
          coord: number[];
          itemStyle?: { color: string; borderColor?: string; borderWidth?: number };
        }>
      >;
    };
  }>;
};

const optionOf = (
  rows: RotationRow[],
  selectedId: string | null = null,
  compact = false,
  options?: BuildRotationRrgOptions,
) => buildRotationRrgOption(rows, selectedId, compact, options) as unknown as RrgOption;

/** Heads are the last series (z5) after trail lines/dots (z2–z3). */
const headOf = (option: RrgOption) => option.series[option.series.length - 1];
const shownLabelIds = (option: RrgOption) =>
  headOf(option).data.filter((datum) => datum.label.show).map((datum) => datum.id);
const boxesOverlap = (
  a: { x0: number; y0: number; x1: number; y1: number },
  b: { x0: number; y0: number; x1: number; y1: number },
) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

afterEach(() => cleanup());

describe("RotationRrg quadrant fields, crosshair and captions", () => {
  test("quadrant tints are distinct tokens at alpha 0.13 with borders; no graphic captions", () => {
    const option = optionOf([
      row({ id: "lead", name: "Lead", rs_pct: 70, mom_pct: 70, quadrant: "leading" }),
      row({ id: "lag", name: "Lag", rs_pct: 30, mom_pct: 30, quadrant: "lagging" }),
    ]);
    expect(option.graphic).toBeUndefined();
    const series = headOf(option);
    expect(series.markArea.label.show).toBe(false);
    expect(series.markArea.data[0][0].itemStyle?.color).toBe(alpha(ROTATION_IMPROVING, 0.13));
    expect(series.markArea.data[1][0].itemStyle?.color).toBe(alpha(ROTATION_LEADING, 0.13));
    expect(series.markArea.data[2][0].itemStyle?.color).toBe(alpha(ROTATION_LAGGING, 0.13));
    expect(series.markArea.data[3][0].itemStyle?.color).toBe(alpha(ROTATION_WEAKENING, 0.13));
    expect(series.markArea.data[0][0].itemStyle?.borderColor).toBe(alpha(ROTATION_IMPROVING, 0.35));
    for (const pair of series.markArea.data) {
      expect(pair).toHaveLength(2);
      expect(Object.keys(pair[1])).toEqual(["coord"]);
    }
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

  test("the 50/50 crosshair is visually primary: thick dashed light line, faint gridlines behind", () => {
    const option = optionOf([row({ id: "a", rs_pct: 60, mom_pct: 60 })]);
    const series = headOf(option);
    expect(series.markLine.data).toEqual([{ xAxis: 50 }, { yAxis: 50 }]);
    expect(series.markLine.lineStyle).toEqual({
      color: alpha(TEXT, 0.55),
      type: "dashed",
      width: 1.5,
    });
    expect(option.xAxis.splitLine.show).toBe(true);
    expect(option.yAxis.splitLine.show).toBe(true);
  });

  test("DOM corner caption pills carry a quadrant colour chip and off-white text", () => {
    renderRrg([row({ id: "a", name: "Alpha", rs_pct: 60, mom_pct: 60 })]);
    for (const quadrant of ["improving", "leading", "lagging", "weakening"] as const) {
      const corner = screen.getByTestId(`rotation-rrg-corner-${quadrant}`);
      expect(corner).toHaveTextContent(quadrant.toUpperCase());
      expect(corner).toHaveClass("pointer-events-none");
      expect(corner).toHaveClass("text-fin-text");
      expect(corner.getAttribute("style") ?? "").toContain("background-color");
      // Colour chip dot inside the pill.
      expect(corner.querySelector("span")).not.toBeNull();
    }
    const leading = screen.getByTestId("rotation-rrg-corner-leading");
    expect(leading.getAttribute("style") ?? "").toContain("right: 24px");
  });

  test("reserves separate x and y axis gutters instead of sharing a tick corner", () => {
    const option = optionOf([
      row({ id: "lead", rs_pct: 74.5, mom_pct: 51, quadrant: "leading" }),
      row({ id: "lag", rs_pct: 50, mom_pct: 18, quadrant: "lagging" }),
    ]);
    expect(option.grid.left).toBeGreaterThanOrEqual(40);
    expect(option.grid.right).toBeGreaterThanOrEqual(12);
    expect(option.grid.top).toBeGreaterThanOrEqual(20);
    expect(option.grid.bottom).toBeGreaterThanOrEqual(36);
    expect(option.xAxis.nameLocation).toBe("middle");
    expect(option.yAxis.nameLocation).toBe("middle");
    expect(option.yAxis.nameRotate).toBe(90);
    expect(option.xAxis.axisLabel.color).toBe(TEXT_MUTED);
    expect(option.yAxis.axisLabel.color).toBe(TEXT_MUTED);
  });
});

describe("RotationRrg data domain", () => {
  test("rrgDomainOf pads the data range, always contains 50, clamped 0–100, min span 24", () => {
    // Old symmetric contract: []→15–85, [70]→15–85, [100]→0–100. New padded
    // data contract replaces the mirror-with-floor formula.
    expect(rrgDomainOf([])).toEqual({ lo: 25, hi: 75 });
    expect(rrgDomainOf([70])).toEqual({ lo: 47, hi: 73 });
    expect(rrgDomainOf([100])).toEqual({ lo: 45, hi: 100 });
    expect(rrgDomainOf([0])).toEqual({ lo: 0, hi: 55 });
    expect(rrgDomainOf([90, 40])).toEqual({ lo: 35, hi: 95 });
    expect(rrgDomainOf([50])).toEqual({ lo: 38, hi: 62 });
    for (const values of [[62, 44], [88, 12, 51], [33], [50, 50]]) {
      const domain = rrgDomainOf(values);
      expect(domain.lo).toBeLessThanOrEqual(50);
      expect(domain.hi).toBeGreaterThanOrEqual(50);
      expect(domain.hi - domain.lo).toBeGreaterThanOrEqual(24);
      expect(domain.lo).toBeGreaterThanOrEqual(0);
      expect(domain.hi).toBeLessThanOrEqual(100);
    }
  });

  test("domains hug the data instead of wasting the frame on a fixed symmetric span", () => {
    const option = optionOf([
      row({ id: "a", rs_pct: 55, mom_pct: 55, quadrant: "leading" }),
      row({ id: "b", rs_pct: 45, mom_pct: 45, quadrant: "lagging" }),
    ]);
    // Tight cluster: span is the 24-point minimum around the data, not 15–85.
    expect(option.xAxis.max - option.xAxis.min).toBeLessThan(40);
    expect(option.xAxis.min).toBeLessThanOrEqual(45);
    expect(option.xAxis.max).toBeGreaterThanOrEqual(55);
  });

  test("axis tick labels round float domain ticks to integers while tick values stay float", () => {
    const option = optionOf([
      row({ id: "lo", rs_pct: 12.5, mom_pct: 14, quadrant: "lagging" }),
      row({ id: "hi", rs_pct: 84, mom_pct: 82, quadrant: "leading" }),
    ]);
    for (const axis of [option.xAxis, option.yAxis]) {
      expect(axis.axisLabel.formatter).toBeDefined();
      expect(axis.axisLabel.formatter!(90.97)).toBe("91");
      expect(axis.axisLabel.formatter!(1.36)).toBe("1");
      expect(axis.axisLabel.formatter!(axis.min)).toBe(String(Math.round(axis.min)));
      expect(axis.axisLabel.formatter!(axis.max)).toBe(String(Math.round(axis.max)));
      expect(axis.axisLabel.color).toBe(TEXT_MUTED);
    }
  });

  test("edge heads render unclipped with uniform size regardless of members", () => {
    const option = optionOf([
      row({ id: "edge", name: "Edge", rs_pct: 100, mom_pct: 100, members: 100 }),
      row({ id: "low", name: "Low", rs_pct: 0, mom_pct: 0, members: 1 }),
    ]);
    expect(headOf(option).clip).toBe(false);
    const sizeOf = (id: string) => headOf(option).symbolSize(null, { data: { id } });
    // No selection -> first row selected (larger); the other is the uniform size.
    expect(sizeOf("edge")).toBeGreaterThan(sizeOf("low"));
    expect(sizeOf("low")).toBe(sizeOf("unknown-id"));
  });
});

describe("RotationRrg labels on every head", () => {
  test("most heads are labelled on a spread plot; selected emphasised; all labels are 12px", () => {
    const option = optionOf(REAL_SHAPED_ROWS, "technology");
    const shown = shownLabelIds(option);
    expect(shown).toContain("technology");
    expect(shown.length).toBeGreaterThanOrEqual(15);
    for (const datum of headOf(option).data) {
      expect(datum.label.formatter.length).toBeGreaterThan(0);
      expect(datum.label.fontSize).toBe(12);
      expect(datum.label.color).toBe(TEXT);
    }
    const selected = headOf(option).data.find((d) => d.id === "technology")!;
    expect(selected.label).toMatchObject({ show: true, fontWeight: 700, backgroundColor: SURFACE_ALT });
    const other = headOf(option).data.find((d) => d.id === "utilities")!;
    expect(other.label.backgroundColor).toBe(alpha(SURFACE, 0.78));
    expect(headOf(option).emphasis.label.show).toBe(true);
    expect(headOf(option).labelLayout.hideOverlap).toBe(true);
  });

  test("loaded fixture (ROTATION_RRG_ROWS, Finance selected): ≥18/20 labelled, every pill anchored to its own head, boxes disjoint", () => {
    const option = optionOf(ROTATION_RRG_ROWS, "sector:finance");
    const shown = shownLabelIds(option);
    expect(shown.length).toBeGreaterThanOrEqual(18);
    expect(shown).toContain("sector:finance");

    const xDomain = { lo: option.xAxis.min, hi: option.xAxis.max };
    const yDomain = { lo: option.yAxis.min, hi: option.yAxis.max };
    const norm = (v: number, d: { lo: number; hi: number }) => (v - d.lo) / (d.hi - d.lo);
    const rectDist = (
      box: { x0: number; y0: number; x1: number; y1: number },
      px: number,
      py: number,
    ) => {
      const dx = Math.max(box.x0 - px, 0, px - box.x1);
      const dy = Math.max(box.y0 - py, 0, py - box.y1);
      return Math.hypot(dx, dy);
    };
    const heads = headOf(option).data.map((d) => ({
      id: d.id,
      x: norm(d.value[0], xDomain),
      y: norm(d.value[1], yDomain),
    }));
    const shownBoxes = headOf(option).data
      .filter((d) => d.label.show)
      .map((d) => ({
        id: d.id,
        box: rrgLabelBox(
          { rs: d.value[0], mom: d.value[1] },
          { position: d.label.position as "top", offset: d.label.offset ?? [0, 0], text: d.label.formatter },
          xDomain,
          yDomain,
          false,
        ),
      }));
    for (const { id, box } of shownBoxes) {
      const owner = heads.find((h) => h.id === id)!;
      const ownerGap = rectDist(box, owner.x, owner.y);
      expect(ownerGap, `${id} pill hugs its head`).toBeLessThanOrEqual(0.05);
      for (const other of heads) {
        if (other.id === id) continue;
        expect(
          rectDist(box, other.x, other.y),
          `${id} pill nearest head is its owner (vs ${other.id})`,
        ).toBeGreaterThan(ownerGap);
      }
    }
    for (let i = 0; i < shownBoxes.length; i += 1) {
      for (let j = i + 1; j < shownBoxes.length; j += 1) {
        expect(
          boxesOverlap(shownBoxes[i].box, shownBoxes[j].box),
          `${shownBoxes[i].id} vs ${shownBoxes[j].id}`,
        ).toBe(false);
      }
    }
    // Round-12: no arrowhead anywhere in the emitted option (serialized dump
    // search): no Trail direction series, no custom path symbol, no rotation.
    const serialized = JSON.stringify(option);
    expect(serialized).not.toContain("Trail direction");
    expect(serialized).not.toContain("path://");
    expect(serialized).not.toContain("symbolRotate");
    expect(option.series.map((series) => series.name)).not.toContain("Trail direction");
  });

  test("dense centre: jitter separates coincident heads and shown labels never overlap", () => {
    const option = optionOf(ROTATION_RRG_DENSE_ROWS, "sector:electronic-technology");
    const shown = shownLabelIds(option);
    expect(shown).toContain("sector:electronic-technology");
    expect(shown.length).toBeGreaterThanOrEqual(8);

    const xDomain = { lo: option.xAxis.min, hi: option.xAxis.max };
    const yDomain = { lo: option.yAxis.min, hi: option.yAxis.max };
    const boxes = headOf(option).data
      .filter((d) => d.label.show)
      .map((d) => ({
        id: d.id,
        box: rrgLabelBox(
          { rs: d.value[0], mom: d.value[1] },
          { position: d.label.position as "top", offset: d.label.offset ?? [0, 0], text: d.label.formatter },
          xDomain,
          yDomain,
          false,
        ),
      }));
    // Round-7: pill BOXES fully inside the plot rect (no edge clipping, no
    // strike-through into the tick-label gutter).
    for (const { id, box } of boxes) {
      expect(box.x0, `${id} left`).toBeGreaterThanOrEqual(0.005);
      expect(box.x1, `${id} right`).toBeLessThanOrEqual(0.995);
      expect(box.y0, `${id} bottom`).toBeGreaterThanOrEqual(0.005);
      expect(box.y1, `${id} top`).toBeLessThanOrEqual(0.995);
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(boxesOverlap(boxes[i].box, boxes[j].box), `${boxes[i].id} vs ${boxes[j].id}`).toBe(false);
      }
    }
  });

  test("coincident heads are display-jittered apart while true values stay in the datum", () => {
    const rows = [
      row({ id: "a", name: "Alpha Sector", rs_pct: 50, mom_pct: 50 }),
      row({ id: "b", name: "Beta Sector", rs_pct: 50, mom_pct: 50 }),
      row({ id: "c", name: "Gamma Sector", rs_pct: 50, mom_pct: 50 }),
    ];
    const option = optionOf(rows, "a");
    const values = headOf(option).data.map((d) => d.value);
    expect(new Set(values.map((v) => v.join(","))).size).toBe(3);
    for (const datum of headOf(option).data) {
      expect(datum.rs_pct).toBe(50);
      expect(datum.mom_pct).toBe(50);
    }
    expect(shownLabelIds(option)).toContain("a");

    const display = jitteredDisplayPoints(rows, { lo: 38, hi: 62 }, { lo: 38, hi: 62 });
    expect(display.get("a")).toEqual({ rs: 50, mom: 50 });
    expect(display.get("b")).not.toEqual({ rs: 50, mom: 50 });
  });

  test("there is no label-mode toggle, legend, footer counts or compact summary anymore", () => {
    renderRrg(REAL_SHAPED_ROWS, "technology");
    expect(screen.queryByTestId("rotation-rrg-label-mode")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rotation-rrg-legend")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rotation-rrg-legend-toggle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rotation-rrg-footer")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rotation-rrg-compact-summary")).not.toBeInTheDocument();
    expect(screen.getByTestId("rotation-rrg-chart")).toBeInTheDocument();
    expect(screen.getByTestId("rotation-rrg")).toHaveAttribute("role", "figure");
    expect(screen.getByTestId("rotation-rrg").getAttribute("aria-label") ?? "").toContain(
      "Every group is labelled by name",
    );
    expect(captured.className).toContain("max-w-full");
    expect(captured.className).toContain("min-w-0");
    expect(captured.className).toContain("overflow-hidden");
  });

  test("(NEW-8) the plot box carries a >=180px minimum below lg", () => {
    renderRrg([row({ id: "a", name: "Alpha", rs_pct: 60, mom_pct: 60 })]);
    const plot = screen.getByTestId("rotation-rrg-plot");
    expect(plot).toHaveClass("min-h-[180px]");
    expect(plot).toHaveClass("lg:min-h-0");
  });
});

describe("RotationRrg head styling", () => {
  test("crisp rings: surface border unselected, cream ring + halo when selected", () => {
    const option = optionOf(
      [
        row({ id: "tech", name: "Technology" }),
        row({ id: "energy", name: "Energy" }),
      ],
      "tech",
    );
    const data = Object.fromEntries(headOf(option).data.map((datum) => [datum.id, datum]));
    expect(data.tech.itemStyle).toMatchObject({
      borderColor: "#F0F6FC",
      borderWidth: 2,
      shadowBlur: 10,
    });
    expect(data.energy.itemStyle).toMatchObject({ borderColor: SURFACE, borderWidth: 1.5 });
    expect(data.energy.itemStyle.shadowBlur).toBeUndefined();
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

  test("tooltip shows name, quadrant, RS/Mom pct, 1D/1W/1M, breadth and status (no RS 1M row)", () => {
    const option = optionOf([
      row({
        id: "tech",
        name: "Technology",
        category: "Technology",
        members: 42,
        status: "booming",
      }),
    ]);
    const html = option.tooltip.formatter({ data: headOf(option).data[0] });
    expect(html).toContain("Technology");
    expect(html).toContain("LEADING");
    expect(html).toContain("RS pct");
    expect(html).toContain("Momentum pct");
    expect(html).toContain("1D");
    expect(html).toContain("+1.00%");
    expect(html).toContain("Breadth");
    expect(html).toContain("50%");
    expect(html).toContain("BOOMING");
    expect(html).not.toContain("RS 1M");
  });

  test("clicks select by row id, never by display name", () => {
    const onSelect = vi.fn();
    renderRrg([row({ id: "sector:technology", name: "Technology" })], "sector:technology", onSelect);
    const option = captured.option as unknown as RrgOption;
    captured.onEvents?.click({ data: headOf(option).data[0] });
    expect(onSelect).toHaveBeenCalledWith("sector:technology");
    expect(onSelect).not.toHaveBeenCalledWith("Technology");
  });
});

describe("RotationRrg edge cases and hidden groups", () => {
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
    expect(headOf(option).data[0].itemStyle.color).toBe(TEXT_MUTED);
  });

  test("renders an empty state and no chart when there are no rows", () => {
    renderRrg([]);
    expect(screen.getByTestId("rotation-rrg-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("rotation-rrg-chart")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rotation-rrg-legend")).not.toBeInTheDocument();
  });

  test("hiddenIds remove heads from the chart; a hidden selection falls back to the first visible row", () => {
    const rows = [
      row({ id: "a", name: "Alpha", rs_pct: 60, mom_pct: 60 }),
      row({ id: "b", name: "Beta", rs_pct: 40, mom_pct: 40 }),
    ];
    const option = optionOf(rows, "a", false, { hiddenIds: new Set(["a"]) });
    expect(headOf(option).data.map((datum) => datum.id)).toEqual(["b"]);
    expect(headOf(option).data[0].selected).toBe(true);
    expect(shownLabelIds(option)).toContain("b");

    renderRrg(rows, "a", () => {}, new Set(["a"]));
    const capturedOption = captured.option as unknown as RrgOption;
    expect(headOf(capturedOption).data.map((datum) => datum.id)).toEqual(["b"]);
  });

  test("(NEW-11) the plot shows an explicit loading skeleton until the ECharts canvas paints", async () => {
    renderRrg([
      row({ id: "a", name: "Alpha Sector", rs_pct: 60, mom_pct: 60 }),
      row({ id: "b", name: "Beta Sector", rs_pct: 40, mom_pct: 40 }),
    ]);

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
});

describe("RotationRrg trail normalization", () => {
  const tp = (period: string, rs: number, momentum: number) => ({ period, rs, momentum });

  test("sorts ascending, dedupes keeping last, drops invalid points and pins the head", () => {
    const messy = row({
      id: "sector:x",
      rs_pct: 66,
      mom_pct: 57,
      quadrant: "leading",
      trail: [
        tp("2026-11-13", 70, 60),
        tp("2026-09-04", 40, 40),
        tp("2026-11-20", 10, 10),
        tp("2026-10-02", Number.NaN, 50),
        tp("2026-10-09", 120, 50),
        tp("2026-10-16", 50, -1),
        tp("2026-11-13", 71, 61),
        tp("2026-09-11", Number.POSITIVE_INFINITY, 50),
      ],
    });
    const out = normalizeRotationTrail(messy);
    expect(out.map((point) => point.period)).toEqual([
      "2026-09-04",
      "2026-11-13",
      "2026-11-20",
    ]);
    expect(out[1]).toEqual({ period: "2026-11-13", rs: 71, momentum: 61 });
    expect(out[2]).toEqual({ period: "2026-11-20", rs: 66, momentum: 57 });
  });

  test("slices to the last 12 points after sorting", () => {
    const periods = [
      "2026-08-14", "2026-08-21", "2026-08-28", "2026-09-04", "2026-09-11",
      "2026-09-18", "2026-09-25", "2026-10-02", "2026-10-09", "2026-10-16",
      "2026-10-23", "2026-10-30", "2026-11-06", "2026-11-13", "2026-11-20",
    ];
    const reversed = periods
      .map((period, i) => tp(period, 10 + i * 4, 12 + i * 4))
      .reverse();
    const out = normalizeRotationTrail(
      row({ id: "sector:x", rs_pct: 80, mom_pct: 70, quadrant: "leading", trail: reversed }),
    );
    expect(out).toHaveLength(12);
    expect(out[0].period).toBe(periods[3]);
    expect(out[11]).toEqual({ period: periods[14], rs: 80, momentum: 70 });
  });

  test("absent, empty or single-valid trails normalize to heads-only (<2 points)", () => {
    expect(normalizeRotationTrail(row({ id: "a" }))).toEqual([]);
    expect(normalizeRotationTrail(row({ id: "a", trail: [] }))).toEqual([]);
    const single = normalizeRotationTrail(
      row({
        id: "a",
        rs_pct: 55,
        mom_pct: 55,
        quadrant: "leading",
        trail: [tp("2026-11-20", 1, 1), tp("2026-11-13", Number.NaN, 40)],
      }),
    );
    expect(single).toHaveLength(1);
    expect(single[0]).toEqual({ period: "2026-11-20", rs: 55, momentum: 55 });
  });
});

describe("RotationRrg designed selected trail", () => {
  const tp = (period: string, rs: number, momentum: number) => ({ period, rs, momentum });
  const W5 = ["2026-10-23", "2026-10-30", "2026-11-06", "2026-11-13", "2026-11-20"];
  const alphaOf = (color: string | undefined): number => {
    const match = /rgba\([^)]*,\s*([0-9.]+)\)$/.exec(color ?? "");
    return match ? Number(match[1]) : Number.NaN;
  };
  const trailRow = (id = "sector:a", name = "Alpha") =>
    row({
      id,
      name,
      rs_pct: 62,
      mom_pct: 44,
      quadrant: "weakening",
      trail: [
        tp(W5[0], 38, 56),
        tp(W5[1], 42, 60),
        tp(W5[2], 52, 66),
        tp(W5[3], 63, 47),
        tp(W5[4], 0, 0),
      ],
    });
  const plainRow = () =>
    row({ id: "sector:b", name: "Beta", rs_pct: 30, mom_pct: 30, quadrant: "lagging" });

  test("smooth tapered curve + shrinking dots under the heads, and no arrowhead anywhere", () => {
    const other = trailRow("sector:c", "Gamma");
    const option = optionOf([trailRow(), other, plainRow()], "sector:a");
    expect(option.animation).toBe(false);
    expect(option.dataZoom).toBeUndefined();

    const head = headOf(option);
    expect(head.z).toBe(5);

    const lines = option.series.filter((series) => series.type === "line");
    expect(lines.map((series) => series.id)).toEqual([
      "sector:a:trail:age4-6",
      "sector:a:trail:age2-3",
      "sector:a:trail:age1",
    ]);
    for (const line of lines) {
      expect(line.z).toBeLessThan(head.z);
      expect(line.smooth).toBe(true);
      expect(line.symbol).toBe("none");
      expect(line.tooltip).toEqual({ show: false });
      expect(line.data[0].id).toBe("sector:a");
    }
    // Taper rises monotonically towards the head in opacity and width.
    expect(lines.map((s) => alphaOf(s.lineStyle?.color))).toEqual([0.42, 0.65, 0.95]);
    expect(lines.map((s) => s.lineStyle?.width)).toEqual([1.6, 2.2, 3]);

    const dots = option.series.find((series) => series.z === 3)!;
    expect(dots).toBeDefined();
    expect(dots.z).toBeLessThan(head.z);
    expect(dots.data.map((d) => d.period)).toEqual(W5.slice(0, 4));
    expect(dots.data.map((d) => d.age)).toEqual([4, 3, 2, 1]);
    // Direction primitives: along trail order (oldest -> newest towards the
    // head) dot sizes strictly grow and opacities strictly strengthen.
    const sizes = dots.data.map((d) => d.symbolSize!);
    for (let i = 1; i < sizes.length; i += 1) {
      expect(sizes[i], `dot size step ${i}`).toBeGreaterThan(sizes[i - 1]);
    }
    const dotAlphas = dots.data.map((d) => alphaOf(d.itemStyle.color));
    for (let i = 1; i < dotAlphas.length; i += 1) {
      expect(dotAlphas[i], `dot alpha step ${i}`).toBeGreaterThan(dotAlphas[i - 1]);
    }
    // Segment opacity/width strictly decrease with age (lines are oldest-first).
    const lineAlphas = lines.map((s) => alphaOf(s.lineStyle?.color));
    const lineWidths = lines.map((s) => s.lineStyle?.width!);
    for (let i = 1; i < lines.length; i += 1) {
      expect(lineAlphas[i]).toBeGreaterThan(lineAlphas[i - 1]);
      expect(lineWidths[i]).toBeGreaterThan(lineWidths[i - 1]);
    }

    // NO arrowhead: no arrow series/datum anywhere in the serialized option.
    const serialized = JSON.stringify(option);
    expect(serialized).not.toContain("Trail direction");
    expect(serialized).not.toContain("path://");
    expect(serialized).not.toContain("symbolRotate");
    expect(option.series.map((series) => series.z)).not.toContain(6);

    expect(option.series).toHaveLength(lines.length + 2);
  });

  test("selecting a trailless row draws no trail, dots or arrowhead", () => {
    const option = optionOf([trailRow(), plainRow()], "sector:b");
    expect(option.series.filter((series) => series.type === "line")).toEqual([]);
    expect(option.series.map((series) => series.z)).not.toContain(3);
    expect(option.series.map((series) => series.z)).not.toContain(6);
    expect(headOf(option).data).toHaveLength(2);
  });

  test("a long selected trail emits all four taper buckets", () => {
    const periods12 = [
      "2026-09-04", "2026-09-11", "2026-09-18", "2026-09-25", "2026-10-02", "2026-10-09",
      "2026-10-16", "2026-10-23", "2026-10-30", "2026-11-06", "2026-11-13", "2026-11-20",
    ];
    const longTrail = row({
      id: "sector:a",
      name: "Alpha",
      rs_pct: 62,
      mom_pct: 44,
      quadrant: "weakening",
      trail: periods12.map((period, i) => tp(period, 30 + i * 3, 60 - i * 2)),
    });
    const option = optionOf([longTrail], "sector:a");
    const lines = option.series.filter((series) => series.type === "line");
    expect(lines.map((series) => series.id)).toEqual([
      "sector:a:trail:age7plus",
      "sector:a:trail:age4-6",
      "sector:a:trail:age2-3",
      "sector:a:trail:age1",
    ]);
    expect(lines.map((s) => alphaOf(s.lineStyle?.color))).toEqual([0.24, 0.42, 0.65, 0.95]);
  });

  test("rows with <2 valid selected points get heads only", () => {
    const single = row({
      id: "sector:single",
      name: "Single",
      rs_pct: 55,
      mom_pct: 55,
      quadrant: "leading",
      trail: [tp("2026-11-20", 20, 20)],
    });
    const option = optionOf([single, plainRow()], "sector:single");
    expect(option.series).toHaveLength(1);
    expect(headOf(option).data).toHaveLength(2);
  });

  test("only the selected trail extends the data domain; other tails are ignored", () => {
    const headed = [
      row({ id: "a", rs_pct: 55, mom_pct: 55, quadrant: "leading" }),
      row({ id: "b", rs_pct: 45, mom_pct: 45, quadrant: "lagging" }),
    ];
    const trailedB = [
      headed[0],
      row({
        id: "b",
        rs_pct: 45,
        mom_pct: 45,
        quadrant: "lagging",
        trail: [tp("2026-11-13", 5, 45), tp("2026-11-20", 45, 45)],
      }),
    ];
    // B unselected: its outlier tail must not stretch the domain either.
    expect(optionOf(trailedB, "a").xAxis.min).toBeGreaterThan(5);
    const trailedA = [
      row({
        id: "a",
        rs_pct: 55,
        mom_pct: 55,
        quadrant: "leading",
        trail: [tp("2026-11-13", 5, 55), tp("2026-11-20", 55, 55)],
      }),
      headed[1],
    ];
    // Selected outlier at rs=5: domain lo = floor(5 - pad) with pad 5 -> 0.
    expect(optionOf(trailedA, "a").xAxis.min).toBe(0);
    expect(optionOf(trailedA, "a").xAxis.min).toBeLessThan(optionOf(headed, "a").xAxis.min);
  });

  test("heads-only rows mount the chart with no trail series", () => {
    renderRrg([row({ id: "sector:a", name: "Alpha", trail: [] })], "sector:a");
    expect(screen.getByTestId("rotation-rrg-chart")).toBeInTheDocument();
    const option = captured.option as unknown as RrgOption;
    expect(option.series.filter((series) => series.type === "line")).toEqual([]);
    expect(headOf(option).data).toHaveLength(1);
  });

  test("selected trail line clicks select by row id", () => {
    const onSelect = vi.fn();
    renderRrg([trailRow(), plainRow()], "sector:a", onSelect);
    const option = captured.option as unknown as RrgOption;
    const line = option.series.find((series) => series.type === "line")!;
    captured.onEvents?.click({ data: line.data[0] });
    expect(onSelect).toHaveBeenCalledWith("sector:a");
  });
});

describe("RotationRrg trail tooltips", () => {
  const tp = (period: string, rs: number, momentum: number) => ({ period, rs, momentum });

  test("selected head tooltip shows quadrant, 1dp percentiles and the trail delta before returns", () => {
    const finance = row({
      id: "sector:finance",
      name: "Finance",
      category: "Finance",
      members: 42,
      rs_pct: 62,
      mom_pct: 44,
      quadrant: "weakening",
      trail: [
        tp("2026-09-04", 38, 56),
        tp("2026-10-16", 52, 66),
        tp("2026-11-20", 0, 0),
      ],
    });
    const option = optionOf([finance], "sector:finance");
    const html = option.tooltip.formatter({ data: headOf(option).data[0] });
    expect(html).toContain("WEAKENING");
    expect(html).toContain("RS pct");
    expect(html).toContain("62.0");
    expect(html).toContain("Momentum pct");
    expect(html).toContain("44.0");
    expect(html).toContain("RS +24.0 · Mom -12.0 over 2026-09-04→2026-11-20");
    expect(html.indexOf("WEAKENING")).toBeLessThan(html.indexOf("RS +24.0"));
    expect(html.indexOf("RS +24.0")).toBeLessThan(html.indexOf(">1D<"));
  });

  test("a non-selected trailed row's tooltip carries no trail delta", () => {
    const trailed = row({
      id: "sector:a",
      name: "Alpha",
      rs_pct: 62,
      mom_pct: 44,
      quadrant: "weakening",
      trail: [tp("2026-10-23", 38, 56), tp("2026-11-20", 0, 0)],
    });
    const selected = row({ id: "sector:b", name: "Beta", rs_pct: 30, mom_pct: 30, quadrant: "lagging" });
    const option = optionOf([trailed, selected], "sector:b");
    const html = option.tooltip.formatter({
      data: headOf(option).data.find((d) => d.id === "sector:a"),
    });
    expect(html).not.toContain("over 2026");
  });

  test("trail dot tooltip shows period, values and head-relative age", () => {
    const trailed = row({
      id: "sector:a",
      name: "Alpha",
      rs_pct: 62,
      mom_pct: 44,
      quadrant: "weakening",
      trail: [
        tp("2026-10-23", 38, 56),
        tp("2026-10-30", 42, 60),
        tp("2026-11-06", 52, 66),
        tp("2026-11-20", 0, 0),
      ],
    });
    const option = optionOf([trailed], "sector:a");
    const dots = option.series.find((series) => series.z === 3)!;
    const age2 = dots.data.find((datum) => datum.age === 2)!;
    const html = option.tooltip.formatter({ data: age2 });
    expect(html).toContain("Sector trail · 2026-10-30");
    expect(html).toContain("RS 42.0 · Momentum 60.0");
    expect(html).toContain("head-2");
  });

  test("head tooltips escape markup in names and delta periods", () => {
    const evil = row({
      id: "sector:evil",
      name: "<script>alert(1)</script>",
      category: "<b>Cat</b>",
      rs_pct: 50,
      mom_pct: 50,
      quadrant: "lagging",
      trail: [
        tp("2026-01-01<script>alert(1)</script>", 40, 40),
        tp("2026-11-20", 50, 50),
      ],
    });
    const option = optionOf([evil], "sector:evil");
    const headHtml = option.tooltip.formatter({ data: headOf(option).data[0] });
    expect(headHtml).not.toContain("<script>");
    expect(headHtml).toContain("&lt;script&gt;");
    expect(headHtml).not.toContain("<b>Cat</b>");
  });
});

describe("RotationRrg story fixtures", () => {
  const ruleQuadrant = (rs: number, mom: number) =>
    rs > 50 && mom > 50 ? "leading" : rs > 50 ? "weakening" : mom > 50 ? "improving" : "lagging";

  test("every RRG fixture row is quadrant-correct with a head-pinned ascending trail", () => {
    expect(ROTATION_RRG_ROWS).toHaveLength(20);
    for (const fixtureRow of ROTATION_RRG_ROWS) {
      expect(fixtureRow.id).toMatch(/^sector:/);
      expect(fixtureRow.members).toBeGreaterThanOrEqual(8);
      expect(fixtureRow.members).toBeLessThanOrEqual(60);
      expect(fixtureRow.quadrant).toBe(ruleQuadrant(fixtureRow.rs_pct, fixtureRow.mom_pct));
      expect(fixtureRow.trail).toHaveLength(12);
      const trail = fixtureRow.trail!;
      for (let i = 1; i < trail.length; i += 1) {
        expect(trail[i].period > trail[i - 1].period).toBe(true);
      }
      expect(trail[trail.length - 1].rs).toBe(fixtureRow.rs_pct);
      expect(trail[trail.length - 1].momentum).toBe(fixtureRow.mom_pct);
      expect(trail[11].period).toBe("2026-11-20");
      expect(trail[0].period).toBe("2026-09-04");
    }
  });

  test("dense fixtures hold 16 centre heads (rs 43-58, mom 42-59) plus 4 anchors, all correct", () => {
    expect(ROTATION_RRG_DENSE_ROWS).toHaveLength(20);
    const centre = ROTATION_RRG_DENSE_ROWS.filter(
      (r) => r.rs_pct >= 43 && r.rs_pct <= 58 && r.mom_pct >= 42 && r.mom_pct <= 59,
    );
    expect(centre).toHaveLength(16);
    expect(ROTATION_RRG_DENSE_ROWS.length - centre.length).toBe(4);
    for (const fixtureRow of ROTATION_RRG_DENSE_ROWS) {
      expect(fixtureRow.quadrant).toBe(ruleQuadrant(fixtureRow.rs_pct, fixtureRow.mom_pct));
      expect(fixtureRow.trail!.length).toBeGreaterThanOrEqual(5);
      expect(fixtureRow.trail!.length).toBeLessThanOrEqual(6);
      const trail = fixtureRow.trail!;
      expect(trail[trail.length - 1].rs).toBe(fixtureRow.rs_pct);
      expect(trail[trail.length - 1].momentum).toBe(fixtureRow.mom_pct);
      expect(trail[trail.length - 1].period).toBe("2026-11-20");
    }
  });

  test("hand-authored rotation paths traverse the required quadrant sequences", () => {
    const sequenceOf = (id: string) =>
      ROTATION_RRG_ROWS.find((r) => r.id === id)!.trail!.map((point) =>
        ruleQuadrant(point.rs, point.momentum),
      );
    const finance = sequenceOf("sector:finance");
    expect(finance[0]).toBe("improving");
    const leadAt = finance.indexOf("leading");
    expect(leadAt).toBeGreaterThan(0);
    expect(finance.lastIndexOf("weakening")).toBeGreaterThan(leadAt);
    expect(finance[finance.length - 1]).toBe("weakening");

    const energy = sequenceOf("sector:energy-minerals");
    expect(energy.indexOf("leading")).toBeLessThan(energy.indexOf("weakening"));
    expect(energy.indexOf("weakening")).toBeLessThan(energy.indexOf("lagging"));

    const health = sequenceOf("sector:health-services");
    expect(health[0]).toBe("lagging");
    expect(health[health.length - 1]).toBe("improving");

    const communications = sequenceOf("sector:communications");
    expect(communications.indexOf("leading")).toBeLessThan(communications.indexOf("improving"));
    expect(communications.indexOf("improving")).toBeLessThan(communications.indexOf("lagging"));
    expect(communications.indexOf("lagging")).toBeLessThan(communications.indexOf("weakening"));

    const utilities = ROTATION_RRG_ROWS.find((r) => r.id === "sector:utilities")!;
    expect(utilities.rs_pct).toBe(50);
    expect(utilities.mom_pct).toBe(51);
    for (const point of utilities.trail!) {
      expect(point.rs).toBeGreaterThanOrEqual(48);
      expect(point.rs).toBeLessThanOrEqual(52);
      expect(point.momentum).toBeGreaterThanOrEqual(48);
      expect(point.momentum).toBeLessThanOrEqual(52);
    }
  });
});
