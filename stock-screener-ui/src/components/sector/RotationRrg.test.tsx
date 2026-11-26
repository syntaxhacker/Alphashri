// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { RotationRow } from "../../types/rotation";
import { RotationRrg, labelEdgeStyle } from "./RotationRrg";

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

afterEach(() => cleanup());

describe("RotationRrg quadrant labels", () => {
  test("keeps quadrant labels by the crosshair and clear of the month axis", () => {
    renderRrg([
      row({ id: "leading", name: "Lead", rs_pct: 70, mom_pct: 70, quadrant: "leading" }),
      row({ id: "lagging", name: "Lag", rs_pct: 30, mom_pct: 30, quadrant: "lagging" }),
    ]);

    const leading = screen.getAllByText("LEADING").find((node) => node.style.bottom === "4px")!;
    const lagging = screen.getAllByText("LAGGING").find((node) => node.style.top === "4px")!;
    expect(leading).toBeDefined();
    expect(lagging).toBeDefined();
    expect(leading).toHaveStyle({ bottom: "4px", right: "12px" });
    expect(lagging).toHaveStyle({ top: "4px", left: "12px" });
    expect(leading.style.top).toBe("auto");
    expect(lagging.style.bottom).toBe("auto");
  });

  test("renders a compact legend naming every plotted sector", () => {
    renderRrg([
      row({ id: "technology", name: "Technology", quadrant: "leading" }),
      row({ id: "financials", name: "Financials", quadrant: "improving" }),
      row({ id: "energy", name: "Energy", quadrant: "lagging" }),
    ]);

    const legend = screen.getByTestId("rotation-rrg-legend");
    expect(legend).toHaveClass("sm:hidden");
    expect(legend).toHaveClass("flex-wrap");
    expect(legend).toHaveTextContent("Technology");
    expect(legend).toHaveTextContent("Financials");
    expect(legend).toHaveTextContent("Energy");
  });

  test("fits the chart, axis title and y ticks in separate gutters at 390", () => {
    renderRrg([
      row({ id: "lead", name: "Lead", rs_pct: 60, mom_pct: 70, quadrant: "leading" }),
      row({ id: "lag", name: "Lag", rs_pct: 26, mom_pct: 30, quadrant: "lagging" }),
    ]);

    const root = screen.getByTestId("rotation-rrg");
    expect(root).toHaveClass("w-full");
    expect(root).toHaveClass("max-w-full");
    expect(root).toHaveClass("min-w-0");
    expect(root).toHaveClass("overflow-hidden");

    const plot = screen.getByTestId("rotation-rrg-plot");
    expect(plot).toHaveClass("grid-cols-[16px_28px_minmax(0,1fr)]");
    expect(plot).toHaveClass("min-w-0");
    expect(plot).toHaveClass("overflow-hidden");

    const title = screen.getByTestId("rotation-rrg-axis-title");
    expect(title).toHaveTextContent("Momentum");
    expect(title.style.writingMode).toBe("vertical-rl");
    expect(title.style.transform).toBe("rotate(180deg)");

    const chart = screen.getByTestId("rotation-rrg-chart");
    expect(chart).toHaveClass("w-full");
    expect(chart).toHaveClass("max-w-full");
    expect(chart).toHaveClass("min-w-0");
    expect(chart).toHaveClass("overflow-hidden");

    expect(screen.getByTestId("rotation-rrg-x-tick-lo")).toHaveStyle({
      left: "8px",
      bottom: "6px",
    });
    expect(screen.getByTestId("rotation-rrg-x-tick-hi")).toHaveStyle({
      right: "10px",
      bottom: "6px",
    });

    const yAxis = screen.getByTestId("rotation-rrg-y-axis");
    const yHi = screen.getByTestId("rotation-rrg-y-tick-hi");
    const yLo = screen.getByTestId("rotation-rrg-y-tick-lo");
    expect(yAxis.contains(yHi)).toBe(true);
    expect(yAxis.contains(yLo)).toBe(true);
    expect(chart.contains(yHi)).toBe(false);
    expect(chart.contains(yLo)).toBe(false);
    expect(yHi).toHaveStyle({ right: "4px", top: "6px" });
    expect(yHi.style.bottom).toBe("auto");
    expect(yLo).toHaveStyle({ right: "4px", bottom: "6px" });
    expect(yLo.style.top).toBe("auto");
  });

  test("keeps x-hi 78 and y-lo 13 in disjoint tick boxes at 390 and 1600", () => {
    // x domain [50, 74.5] rounds hi to 78; y domain [18, 51] rounds lo to 13 —
    // the pair that overprinted when both axes shared the bottom-right corner.
    for (const width of [390, 1600]) {
      renderRrg([
        row({ id: `lead-${width}`, name: "Lead", rs_pct: 74.5, mom_pct: 51, quadrant: "leading" }),
        row({ id: `lag-${width}`, name: "Lag", rs_pct: 50, mom_pct: 18, quadrant: "lagging" }),
      ]);

      const xHi = screen.getByTestId("rotation-rrg-x-tick-hi");
      const yLo = screen.getByTestId("rotation-rrg-y-tick-lo");
      expect(xHi).toHaveTextContent("78");
      expect(yLo).toHaveTextContent("13");
      expect(xHi).toHaveStyle({ right: "10px", bottom: "6px" });

      const chart = screen.getByTestId("rotation-rrg-chart");
      const yAxis = screen.getByTestId("rotation-rrg-y-axis");
      // The gutter is the plot's second track and the chart its third; a box in
      // column 2 ends before column 3 starts, so their boxes cannot intersect.
      expect(yAxis.nextElementSibling).toBe(chart);
      expect(chart.contains(xHi)).toBe(true);
      expect(yAxis.contains(yLo)).toBe(true);
      expect(chart.contains(yLo)).toBe(false);
      expect(yAxis.contains(xHi)).toBe(false);

      cleanup();
    }
  });

  test("keeps the 78/75 high ticks and quadrant labels clear at 390", () => {
    const restore = stubCompactMatchMedia();
    try {
      renderRrg([
        row({ id: "lead", name: "Lead", rs_pct: 74.5, mom_pct: 71.8, quadrant: "leading" }),
        row({ id: "lag", name: "Lag", rs_pct: 50, mom_pct: 50, quadrant: "lagging" }),
      ]);

      const xHi = screen.getByTestId("rotation-rrg-x-tick-hi");
      expect(xHi).toHaveTextContent("78");
      expect(xHi).toHaveStyle({ right: "10px", bottom: "6px" });
      expect(xHi.style.left).toBe("auto");

      const yHi = screen.getByTestId("rotation-rrg-y-tick-hi");
      expect(yHi).toHaveTextContent("75");
      expect(yHi).toHaveStyle({ right: "4px", top: "6px" });
      expect(yHi.style.bottom).toBe("auto");

      const leading = screen.getAllByText("LEADING").find((node) => node.style.bottom === "4px")!;
      const weakening = screen.getAllByText("WEAKENING").find((node) => node.style.top === "4px")!;
      expect(leading).toHaveStyle({ right: "30px" });
      expect(weakening).toHaveStyle({ right: "30px" });

      const improving = screen.getAllByText("IMPROVING").find((node) => node.style.bottom === "4px")!;
      const lagging = screen.getAllByText("LAGGING").find((node) => node.style.top === "4px")!;
      expect(improving).toHaveStyle({ left: "30px" });
      expect(lagging).toHaveStyle({ left: "30px" });
    } finally {
      restore();
    }
  });

  test("clamps top/bottom data labels inside the plot and uses opaque surfaces", () => {
    renderRrg(
      [
        row({ id: "top", name: "Technology", rs_pct: 90, mom_pct: 96, quadrant: "leading" }),
        row({ id: "bottom", name: "Materials", rs_pct: 10, mom_pct: 4, quadrant: "lagging" }),
        row({ id: "right", name: "Energy", rs_pct: 99, mom_pct: 50, quadrant: "improving" }),
      ],
      "top",
    );

    const top = screen.getByTestId("rotation-rrg-label-top");
    expect(top).toHaveAttribute("data-side", "below");
    expect(top).toHaveAttribute("data-surface", "raised");
    expect(top.style.bottom).toBe("auto");
    expect(top.getAttribute("style") ?? "").toContain("background-color");
    expect(top.getAttribute("style") ?? "").not.toContain("background.paper");

    const bottom = screen.getByTestId("rotation-rrg-label-bottom");
    expect(bottom).toHaveAttribute("data-side", "above");
    expect(bottom).toHaveAttribute("data-surface", "panel");
    expect(bottom.style.top).toBe("auto");

    // happy-dom drops CSS min(); assert the clamp formula directly.
    const belowEdge = labelEdgeStyle(96, 18, true);
    expect(belowEdge.top).toContain("min(calc(");
    expect(belowEdge.top).toContain("calc(100% - 22px)");
    expect(belowEdge.bottom).toBe("auto");
    const aboveEdge = labelEdgeStyle(4, 18, false);
    expect(aboveEdge.bottom).toContain("min(calc(");
    expect(aboveEdge.bottom).toContain("calc(100% - 22px)");
    expect(aboveEdge.top).toBe("auto");

    const right = screen.getByTestId("rotation-rrg-label-right");
    expect(right).toHaveStyle({ transform: "translateX(-100%)" });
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
    const chart = screen.getByTestId("rotation-rrg-chart");
    expect(chart).toHaveClass("max-w-full");
    expect(chart).toHaveClass("min-w-0");
    expect(chart).toHaveClass("overflow-hidden");
  });

  test("survives a group with an unknown quadrant colour", () => {
    const broken = row({
      id: "broken",
      name: "Broken",
      quadrant: undefined as unknown as RotationRow["quadrant"],
      rs_pct: 50,
      mom_pct: 50,
    });

    expect(() => renderRrg([broken])).not.toThrow();

    const dot = screen.getByRole("button", { name: /Broken/ });
    expect(dot.style.backgroundColor).toMatch(/^rgba\(/);
    expect(dot.style.border).toContain("rgba(");
  });
});
