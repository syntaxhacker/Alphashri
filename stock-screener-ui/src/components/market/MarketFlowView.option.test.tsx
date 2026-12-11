// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import * as palette from "@/ui/palette";
import type { MarketSnapshotAggregates } from "./marketTreemap";

// ECharts cannot render in happy-dom; capture the option the host receives
// (IVSkewChart.option.test precedent) and assert its shape apart from paint.
const captured = vi.hoisted(() => ({
  option: undefined as any,
  hostProps: undefined as any,
}));

vi.mock("@/components/charts/EChartsHost", () => ({
  EChartsHost: (props: any) => {
    captured.hostProps = props;
    captured.option = props.option();
    return (
      <div
        data-testid={props["data-testid"]}
        role="img"
        aria-label={props.label}
        tabIndex={0}
        style={props.style}
      />
    );
  },
}));

import { formatAmount, MarketFlowView } from "./MarketFlowView";

// Signed-descending order (current CSS semantics): Alpha +1234, Beta −100, Gamma −7777.
const AGGREGATES: MarketSnapshotAggregates = {
  sector_flow: [
    { sector: "Gamma", turnover: 9000, signed_turnover: -7777, median_change: -4.25, advances: 2, declines: 9, missing: 3, members: 11 },
    { sector: "Alpha", turnover: 4000, signed_turnover: 1234, median_change: 0.75, advances: 5, declines: 1, missing: 0 },
    { sector: "Beta", turnover: 1000, signed_turnover: -100, median_change: -0.5, advances: 0, declines: 2, missing: 1, members: 2 },
  ],
};

const renderFlow = () => {
  captured.option = undefined;
  captured.hostProps = undefined;
  renderWithProviders(() => <MarketFlowView rows={[]} currency="INR" aggregates={AGGREGATES} />);
  expect(screen.getByTestId("market-flow-bars")).toBeInTheDocument();
  expect(captured.option).toBeDefined();
  return captured.option;
};

afterEach(cleanup);

describe("MarketFlowView — ECharts option", () => {
  test("horizontal bar series preserves signed values and signed-descending order", () => {
    const option = renderFlow();
    expect(option.series).toHaveLength(1);
    const series = option.series[0];
    expect(series.type).toBe("bar");
    expect(series.data.map((d: any) => d.name)).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(series.data.map((d: any) => d.value)).toEqual([1234, -100, -7777]);
    // Category axis carries the same signed-descending order, first bar on top.
    expect(option.yAxis.type).toBe("category");
    expect(option.yAxis.inverse).toBe(true);
    expect(option.yAxis.data).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(option.xAxis.type).toBe("value");
  });

  test("zero stays centred: symmetric value extent around the max absolute signed turnover", () => {
    const option = renderFlow();
    // Symmetric (zero centred) with headroom past the longest bar for its outside label.
    expect(option.xAxis.min).toBeCloseTo(-option.xAxis.max);
    expect(option.xAxis.max).toBeGreaterThan(7777);
    const markLine = option.series[0].markLine;
    expect(markLine?.data).toEqual([expect.objectContaining({ xAxis: 0 })]);
    expect(markLine?.lineStyle?.color).toBe(palette.VIZ_MUTED);
    expect(option.xAxis.axisLabel?.color).toBe(palette.VIZ_MUTED);
  });

  test("sign-based colours come from the semantic viz palette tokens, with no background track", () => {
    const option = renderFlow();
    const colors = option.series[0].data.map((d: any) => d.itemStyle?.color);
    expect(colors).toEqual([palette.VIZ_UP, palette.VIZ_DOWN, palette.VIZ_DOWN]);
    expect(option.series[0].showBackground).toBeFalsy();
    expect(option.series[0].backgroundStyle).toBeUndefined();
    expect(option.series[0].barWidth).toBe(14);
  });

  test("animation is off so poll updates land still, with no tween durations", () => {
    const option = renderFlow();
    expect(option.animation).toBe(false);
    expect(option.animationDuration).toBeUndefined();
    expect(option.animationDurationUpdate).toBeUndefined();
    expect(option.yAxis.animationDuration).toBeUndefined();
    expect(option.yAxis.animationDurationUpdate).toBeUndefined();
    expect(option.series[0].label?.valueAnimation).toBe(false);
    // Merge updates let ECharts diff bars by series id / datum name across polls.
    expect(captured.hostProps.notMerge).toBe(false);
  });

  test("bar labels sit outside the bar ends and format like the current signed amounts", () => {
    const option = renderFlow();
    const series = option.series[0];
    expect(series.label?.show).toBe(true);
    expect(series.data.map((d: any) => d.label?.position)).toEqual(["right", "left", "left"]);
    const formatter = series.label.formatter;
    expect(typeof formatter).toBe("function");
    expect(formatter({ value: 1234, data: series.data[0] })).toBe(formatAmount(1234, "INR", true));
    expect(formatter({ value: -7777, data: series.data[2] })).toBe(formatAmount(-7777, "INR", true));
  });

  test("tooltip formatter carries the aggregate fields of the old hover title", () => {
    const option = renderFlow();
    const text = option.tooltip.formatter({ data: option.series[0].data[2] });
    expect(text).toContain("Gamma");
    expect(text).toContain("signed turnover");
    expect(text).toContain(`turnover ${formatAmount(9000, "INR")}`);
    expect(text).toContain("median change");
    expect(text).toContain("advances");
    expect(text).toContain("missing turnover");
    expect(text).toContain("3 missing turnover");
  });

  test("canvas aria-label names the top inflow/outflow and the sign counts (heatmap pattern)", () => {
    renderFlow();
    const label = captured.hostProps.label as string;
    expect(label).toContain("Alpha");
    expect(label).toContain(formatAmount(1234, "INR", true));
    expect(label).toContain("Gamma");
    expect(label).toContain(formatAmount(-7777, "INR", true));
    expect(label).toContain("1 inflow");
    expect(label).toContain("2 outflow");
    expect(screen.getByTestId("market-flow-bars")).toHaveAttribute("role", "img");
  });

  test("host keeps the PRIMARY_OVERRIDE testid and flex-fills instead of a fixed height", () => {
    renderFlow();
    expect(captured.hostProps["data-testid"]).toBe("market-flow-bars");
    expect(captured.hostProps.style?.height).toBeUndefined();
    expect(String(captured.hostProps.class ?? "")).toContain("mf-chart");
  });
});
