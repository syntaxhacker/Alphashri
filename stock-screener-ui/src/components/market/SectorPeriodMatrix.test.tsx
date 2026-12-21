// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { compositeOver, contrastRatio } from "@/utils/contrast";
import type { RotationRow } from "@/types/rotation";
import {
  SectorPeriodMatrix,
  sectorPeriodCappedExtents,
  sectorPeriodColor,
  sectorPeriodExtents,
  sectorPeriodRowsFromReturns,
  sortSectorPeriodRows,
  type SectorPeriodRow,
} from "./SectorPeriodMatrix";
import { VIZ_PANEL, VIZ_SCALE_PNL } from "@/ui/palette";

afterEach(cleanup);

const matrixRows: SectorPeriodRow[] = [
  {
    sector: "Alpha",
    n: 3,
    cells: [
      { period: "1D", median: 9, n: 3 },
      { period: "1W", median: -1, n: 3 },
      { period: "1M", median: 2, n: 3 },
    ],
  },
  {
    sector: "Beta",
    n: 1,
    cells: [
      { period: "1D", median: -2, n: 1 },
      { period: "1W", median: 5, n: 1 },
      { period: "1M", median: null, n: 0 },
    ],
  },
];

function rotationRow(overrides: Partial<RotationRow> = {}): RotationRow {
  return {
    id: "sector:test",
    name: "Test Sector",
    kind: "sector",
    members: 12,
    covered: 10,
    returns: { "1D": 1.5, "1W": -2, "1M": 3, "3M": 4, "6M": 5, YTD: 6, "1Y": 7 },
    rs_1m: 0,
    rs_1w: 0,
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

describe("SectorPeriodMatrix — per-period extents", () => {
  test("each column normalises to its own max |median| with the 0.5 floor", () => {
    expect(sectorPeriodExtents(matrixRows, ["1D", "1W", "1M"])).toEqual({
      "1D": 9,
      "1W": 5,
      "1M": 2,
    });
    expect(sectorPeriodExtents([], ["1D"])).toEqual({ "1D": 0.5 });
    // Linear solid stops: a cell at half its column extent sits mid-ramp.
    expect(sectorPeriodColor(4.5, 9)).toBe(sectorPeriodColor(9, 18));
    expect(sectorPeriodColor(9, 9)).toBe(VIZ_SCALE_PNL[8]);
  });

  test("headers print each column's extent subtext; shared mode overrides with one domain", () => {
    render(() => (
      <SectorPeriodMatrix rows={matrixRows} periods={["1D", "1W", "1M"]} testIdPrefix="spm" />
    ));
    expect(screen.getByTestId("spm-head-extent-1D")).toHaveTextContent("±9.00%");
    expect(screen.getByTestId("spm-head-extent-1W")).toHaveTextContent("±5.00%");
    expect(screen.getByTestId("spm-head-extent-1M")).toHaveTextContent("±2.00%");
    cleanup();

    render(() => (
      <SectorPeriodMatrix
        rows={matrixRows}
        periods={["1D", "1W", "1M"]}
        testIdPrefix="spm"
        extentMode="shared"
        sharedExtent={10}
      />
    ));
    for (const period of ["1D", "1W", "1M"]) {
      expect(screen.getByTestId(`spm-head-extent-${period}`)).toHaveTextContent("±10.00%");
    }
  });

  test("capExtent clamps a dominated column to p90; the default (Rotation) extent stays exact", () => {
    const rows: SectorPeriodRow[] = Array.from({ length: 10 }, (_, index) => ({
      sector: `S${index}`,
      n: 5,
      cells: [{ period: "1D", median: index + 1, n: 5 }],
    }));
    expect(sectorPeriodCappedExtents(rows, ["1D"])).toEqual({ "1D": 10 });
    const dominated = [
      ...rows,
      { sector: "Boom", n: 5, cells: [{ period: "1D", median: 1000, n: 5 }] },
    ];
    expect(sectorPeriodExtents(dominated, ["1D"])).toEqual({ "1D": 1000 });
    expect(sectorPeriodCappedExtents(dominated, ["1D"])).toEqual({ "1D": 10 });

    render(() => (
      <SectorPeriodMatrix rows={dominated} periods={["1D"]} testIdPrefix="spm" capExtent />
    ));
    expect(screen.getByTestId("spm-head-extent-1D")).toHaveTextContent("±10.00% (cap)");
    expect(screen.getByTestId("spm-scale-note")).toHaveTextContent("1D raw ±1000.00%");
    cleanup();

    render(() => <SectorPeriodMatrix rows={dominated} periods={["1D"]} testIdPrefix="spm" />);
    // Default (Rotation) path is untouched: raw max, no cap marker or note.
    expect(screen.getByTestId("spm-head-extent-1D")).toHaveTextContent("±1000.00%");
    expect(screen.queryByTestId("spm-scale-note")).not.toBeInTheDocument();
  });
});

describe("SectorPeriodMatrix — header sorting", () => {
  test("defaults to 1D desc; clicking a header sorts that column and toggles direction", () => {
    render(() => (
      <SectorPeriodMatrix rows={matrixRows} periods={["1D", "1W", "1M"]} testIdPrefix="spm" />
    ));
    const rowOrder = () =>
      screen
        .getAllByTestId(/^spm-row-/)
        .map((element) => element.getAttribute("data-testid"));
    expect(rowOrder()).toEqual(["spm-row-alpha", "spm-row-beta"]);
    const sortOf = (id: string) =>
      screen.getByTestId(`spm-head-${id}`).parentElement;
    expect(sortOf("1D")).toHaveAttribute("role", "columnheader");
    expect(sortOf("1D")).toHaveAttribute("aria-sort", "descending");
    expect(screen.getByTestId("spm-head-1D")).toHaveTextContent("▼");

    fireEvent.click(screen.getByTestId("spm-head-1W"));
    expect(rowOrder()).toEqual(["spm-row-beta", "spm-row-alpha"]);
    expect(sortOf("1W")).toHaveAttribute("aria-sort", "descending");

    fireEvent.click(screen.getByTestId("spm-head-1W"));
    expect(rowOrder()).toEqual(["spm-row-alpha", "spm-row-beta"]);
    expect(screen.getByTestId("spm-head-1W")).toHaveTextContent("▲");
    expect(sortOf("1W")).toHaveAttribute("aria-sort", "ascending");
  });

  test("sortSectorPeriodRows keeps nulls last in both directions", () => {
    const desc = sortSectorPeriodRows(matrixRows, "1M", "desc").map((row) => row.sector);
    const asc = sortSectorPeriodRows(matrixRows, "1M", "asc").map((row) => row.sector);
    expect(desc).toEqual(["Alpha", "Beta"]);
    expect(asc).toEqual(["Alpha", "Beta"]);
  });
});

describe("SectorPeriodMatrix — small-n fade", () => {
  test("n<3 cells fade the fill layer only; the ink stays full-contrast", () => {
    render(() => (
      <SectorPeriodMatrix rows={matrixRows} periods={["1D", "1W", "1M"]} testIdPrefix="spm" />
    ));
    const betaCell = screen.getByTestId("spm-cell-beta-1W");
    expect(betaCell).toHaveAttribute("data-faded", "true");
    const fillLayer = betaCell.querySelector("span[aria-hidden]") as HTMLElement;
    expect(fillLayer.style.opacity).toBe("0.45");
    const ink = (screen.getByTestId("spm-value-beta-1W") as HTMLElement).style.color;
    // Effective background is the faded fill composited over the panel.
    const fadedBg = compositeOver(VIZ_SCALE_PNL[8]!, VIZ_PANEL, 0.45);
    expect(contrastRatio(ink, fadedBg)).toBeGreaterThanOrEqual(4.5);

    const alphaCell = screen.getByTestId("spm-cell-alpha-1W");
    expect(alphaCell).not.toHaveAttribute("data-faded");
    expect(
      (alphaCell.querySelector("span[aria-hidden]") as HTMLElement).style.opacity,
    ).toBe("1");
  });
});

describe("sectorPeriodRowsFromReturns — Rotation adapter", () => {
  test("maps returns to cells in period order with members/covered counts, preserving input order", () => {
    const rows = sectorPeriodRowsFromReturns([
      rotationRow(),
      rotationRow({ id: "sector:other", name: "Other", members: 4, covered: 0 }),
    ]);
    expect(rows.map((row) => row.sector)).toEqual(["Test Sector", "Other"]);
    expect(rows[0]).toEqual({
      sector: "Test Sector",
      n: 12,
      id: "sector:test",
      cells: [
        { period: "1D", median: 1.5, n: 10 },
        { period: "1W", median: -2, n: 10 },
        { period: "1M", median: 3, n: 10 },
        { period: "3M", median: 4, n: 10 },
        { period: "6M", median: 5, n: 10 },
        { period: "YTD", median: 6, n: 10 },
        { period: "1Y", median: 7, n: 10 },
      ],
    });
    expect(rows[1]!.n).toBe(4);
    expect(rows[1]!.cells[0]).toEqual({ period: "1D", median: 1.5, n: 0 });
  });

  test("NaN, infinite and missing returns become null cells; blank names and junk are dropped", () => {
    const partial = rotationRow({
      returns: {
        "1D": Number.NaN,
        "1W": Number.POSITIVE_INFINITY,
        "1M": 2,
      } as RotationRow["returns"],
    });
    const missing = rotationRow({ id: "sector:miss", name: "Missing" });
    delete (missing.returns as Partial<Record<string, number>>)["3M"];
    const rows = sectorPeriodRowsFromReturns([
      partial,
      missing,
      rotationRow({ name: "  " }),
      null as unknown as RotationRow,
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.cells[0]).toEqual({ period: "1D", median: null, n: 0 });
    expect(rows[0]!.cells[1]).toEqual({ period: "1W", median: null, n: 0 });
    expect(rows[0]!.cells[2]).toEqual({ period: "1M", median: 2, n: 10 });
    expect(rows[1]!.cells[3]).toEqual({ period: "3M", median: null, n: 0 });
    expect(sectorPeriodRowsFromReturns(null)).toEqual([]);
    expect(sectorPeriodRowsFromReturns(undefined)).toEqual([]);
  });

  test("renders n/a dashed cells for null returns and signed values elsewhere", () => {
    const partial = rotationRow({
      returns: {
        "1D": Number.NaN,
        "1W": -2,
        "1M": 3,
        "3M": 4,
        "6M": 5,
        YTD: 6,
        "1Y": 7,
      },
    });
    render(() => (
      <SectorPeriodMatrix
        rows={sectorPeriodRowsFromReturns([partial])}
        periods={["1D", "1W", "1M", "3M", "6M", "YTD", "1Y"]}
        defaultPeriod="1M"
        testIdPrefix="spm"
      />
    ));
    const missingCell = screen.getByTestId("spm-cell-sector:test-1D");
    expect(missingCell).toHaveAttribute("data-median", "n/a");
    expect(missingCell.style.getPropertyValue("border-style")).toBe("dashed");
    expect(screen.getByTestId("spm-value-sector:test-1D")).toHaveTextContent("n/a");
    expect(screen.getByTestId("spm-value-sector:test-1W")).toHaveTextContent("-2.00%");
    expect(screen.getByTestId("spm-head-1M").parentElement).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    expect(screen.getByTestId("spm-row-sector:test")).toHaveTextContent("n 12");
  });
});
