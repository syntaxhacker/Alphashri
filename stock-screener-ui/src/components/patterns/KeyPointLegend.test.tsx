// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import type { PatternHitDTO, PatternKeyPoint } from "@/types/chartPatterns";
import { KeyPointLegend } from "./KeyPointLegend";

function kp(label: string, price: number, kind: "high" | "low" = "high"): PatternKeyPoint {
  return { t: "2026-01-01", price, label, tone: "neutral", kind };
}

function hit(pattern_id: string, key_points?: PatternKeyPoint[]): PatternHitDTO {
  return {
    id: 1,
    symbol: "TEST",
    name: null,
    timeframe: "1D",
    pattern_id,
    pattern_name: pattern_id,
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80,
    start_date: "2026-01-01",
    end_date: "2026-02-01",
    start_price: 100,
    end_price: 110,
    bars_ago: 1,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    // Pivots are present but must be ignored: the legend reads key_points only.
    pivots: [{ t: "2026-01-02", price: 999, kind: "high" }],
    key_points,
  };
}

describe("KeyPointLegend", () => {
  afterEach(() => cleanup());

  test("explains head & shoulders labels from hit.key_points", () => {
    render(() => (
      <KeyPointLegend
        hit={hit("head_shoulders", [
          kp("LS", 100),
          kp("N1", 90, "low"),
          kp("H", 110),
          kp("N2", 92, "low"),
          kp("RS", 101),
        ])}
      />
    ));
    const legend = screen.getByTestId("patterns-key-point-legend");
    expect(legend).toHaveTextContent("LS Left shoulder");
    expect(legend).toHaveTextContent("H Head");
    expect(legend).toHaveTextContent("RS Right shoulder");
    expect(legend).toHaveTextContent("N1 Neckline");
    expect(legend).toHaveTextContent("N2 Neckline");
  });

  test("explains W pattern labels (B1/B2 bottoms, N1 neckline)", () => {
    render(() => (
      <KeyPointLegend
        hit={hit("w_pattern", [kp("B1", 90, "low"), kp("N1", 100), kp("B2", 91, "low")])}
      />
    ));
    const legend = screen.getByTestId("patterns-key-point-legend");
    expect(legend).toHaveTextContent("B1 Bottom");
    expect(legend).toHaveTextContent("N1 Neckline");
    expect(legend).toHaveTextContent("B2 Bottom");
  });

  test("explains Inverse W labels (T1/T2 tops, N1 neckline)", () => {
    render(() => (
      <KeyPointLegend
        hit={hit("inverse_w", [kp("T1", 110), kp("N1", 100, "low"), kp("T2", 109)])}
      />
    ));
    const legend = screen.getByTestId("patterns-key-point-legend");
    expect(legend).toHaveTextContent("T1 Top");
    expect(legend).toHaveTextContent("N1 Neckline");
    expect(legend).toHaveTextContent("T2 Top");
  });

  test("explains cup & handle labels (H = Handle)", () => {
    render(() => (
      <KeyPointLegend
        hit={hit("cup_handle", [kp("C", 90, "low"), kp("R1", 110), kp("R2", 108), kp("H", 96, "low")])}
      />
    ));
    const legend = screen.getByTestId("patterns-key-point-legend");
    expect(legend).toHaveTextContent("C Cup low");
    expect(legend).toHaveTextContent("R1 Rim");
    expect(legend).toHaveTextContent("H Handle");
  });

  // V462: key points used to flow in a flex-wrap, so L1/H1 columns landed
  // wherever the text widths put them. They are now a true two-column grid
  // with a fixed-width key column per cell.
  test("lays key points out in a two-column grid with fixed-width keys", () => {
    render(() => (
      <KeyPointLegend
        hit={hit("rising_wedge", [kp("L1", 90, "low"), kp("H1", 110), kp("L2", 92, "low"), kp("H2", 112)])}
      />
    ));
    const grid = screen.getByTestId("patterns-key-point-grid");
    expect(grid.className).toContain("grid-cols-[minmax(0,1fr)_minmax(0,1fr)]");
    const items = screen.getAllByTestId("patterns-key-point-item");
    expect(items).toHaveLength(4);
    expect(items[0]).toHaveTextContent("L1 Swing low");
    expect(items[1]).toHaveTextContent("H1 Swing high");
    const key = screen.getByTestId("patterns-key-point-key-0");
    expect(key).toHaveTextContent("L1");
    expect(key.className).toContain("w-8");
    expect(key.className).toContain("shrink-0");
  });

  test("renders nothing when key_points is absent, even with pivots present", () => {
    render(() => <KeyPointLegend hit={hit("head_shoulders", undefined)} />);
    expect(screen.queryByTestId("patterns-key-point-legend")).not.toBeInTheDocument();
  });

  test("renders nothing for an empty key_points list", () => {
    render(() => <KeyPointLegend hit={hit("head_shoulders", [])} />);
    expect(screen.queryByTestId("patterns-key-point-legend")).not.toBeInTheDocument();
  });
});
