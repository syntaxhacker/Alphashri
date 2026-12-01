// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { RotationRow } from "../../types/rotation";
import { RotationRrg } from "./RotationRrg";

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

function renderRrg(rows: RotationRow[], selectedId: string | null = null) {
  return render(() => (
    <UIProvider>
      <RotationRrg rows={rows} selectedId={selectedId} onSelect={() => {}} />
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

describe("RotationRrg", () => {
  test("renders without crashing", () => {
    const { container } = renderRrg([
      row({ id: "tech", name: "Technology", rs_pct: 70, mom_pct: 70, quadrant: "leading" }),
      row({ id: "health", name: "Healthcare", rs_pct: 30, mom_pct: 30, quadrant: "lagging" }),
    ]);
    expect(container).toBeInTheDocument();
    const chart = screen.getByTestId("rotation-rrg-chart");
    expect(chart).toBeInTheDocument();
  });

  test("renders empty state when no rows", () => {
    renderRrg([]);
    expect(screen.getByTestId("rotation-rrg-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("rotation-rrg-chart")).not.toBeInTheDocument();
  });

  test("renders REAL_SHAPED_ROWS without crashing", () => {
    renderRrg(REAL_SHAPED_ROWS);
    const chart = screen.getByTestId("rotation-rrg-chart");
    expect(chart).toBeInTheDocument();
  });

  test("handles rows with null quadrant", () => {
    renderRrg([
      row({ id: "tech", name: "Technology", rs_pct: 70, mom_pct: 70, quadrant: undefined as any }),
    ]);
    const chart = screen.getByTestId("rotation-rrg-chart");
    expect(chart).toBeInTheDocument();
  });

  test("renders all REAL_SHAPED_ROWS stories", () => {
    renderRrg(REAL_SHAPED_ROWS);
    expect(screen.getByTestId("rotation-rrg-chart")).toBeInTheDocument();
  });
});
