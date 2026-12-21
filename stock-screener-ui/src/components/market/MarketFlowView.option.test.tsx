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

import {
  buildMarketFlowOption,
  flowModeValue,
  flowScale,
  formatAmount,
  MarketFlowView,
  sectorFlowFromAggregates,
  type MoneyFlowMode,
} from "./MarketFlowView";
import { FLOW_REORDER_MS, FLOW_TWEEN_MS } from "./moneyFlowMotion";

// Signed-descending order (current CSS semantics): Alpha +1234, Beta −100, Gamma −7777.
const AGGREGATES: MarketSnapshotAggregates = {
  sector_flow: [
    { sector: "Gamma", turnover: 9000, signed_turnover: -7777, positive_turnover: 611.5, negative_turnover: 8388.5, median_change: -4.25, advances: 2, declines: 9, missing: 3, members: 11 },
    { sector: "Alpha", turnover: 4000, signed_turnover: 1234, positive_turnover: 2617, negative_turnover: 1383, median_change: 0.75, advances: 5, declines: 1, missing: 0 },
    { sector: "Beta", turnover: 1000, signed_turnover: -100, positive_turnover: 450, negative_turnover: 550, median_change: -0.5, advances: 0, declines: 2, missing: 1, members: 2 },
  ],
};

const groupsSortedFor = (mode: MoneyFlowMode) =>
  [...sectorFlowFromAggregates(AGGREGATES.sector_flow)].sort(
    (a, b) => flowModeValue(b, mode) - flowModeValue(a, mode) || a.sector.localeCompare(b.sector),
  );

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

  test("one extreme sector caps the axis and bar, while its label keeps the exact amount", () => {
    const ordinary = Array.from({ length: 10 }, (_, index) => ({
      sector: `S${index}`,
      turnover: 1000,
      signed_turnover: index + 1,
      positive_turnover: index + 1,
      negative_turnover: 0,
      median_change: 1,
      advances: 1,
      declines: 0,
    }));
    const plainGroups = sectorFlowFromAggregates(ordinary);
    // No domination: the ceiling is the plain max, so the axis is today's.
    expect(flowScale(plainGroups, "net")).toMatchObject({ maxAbs: 10, capped: false });
    expect((buildMarketFlowOption(plainGroups, { mode: "net" }).xAxis as any).max).toBeCloseTo(
      12.5,
    );

    const groups = sectorFlowFromAggregates([
      ...ordinary,
      { sector: "BIG", turnover: 1_000_000, signed_turnover: 100_000 },
    ]);
    const scale = flowScale(groups, "net");
    expect(scale.capped).toBe(true);
    expect(scale.maxAbs).toBe(10);
    const option = buildMarketFlowOption(groups, { mode: "net" });
    expect((option.xAxis as any).max).toBeCloseTo(12.5);
    const data = (option.series as any[])[0].data;
    const big = data.find((datum: any) => datum.name === "BIG");
    // Drawn length is clamped at the ceiling; the label formatter reads the
    // unclamped true value back.
    expect(big.value).toBe(10);
    expect((option.series as any[])[0].label.formatter({ data: big })).toBe(
      formatAmount(100_000, "INR", true),
    );
  });

  test("sign-based colours come from the semantic viz palette tokens, with no background track", () => {
    const option = renderFlow();
    const colors = option.series[0].data.map((d: any) => d.itemStyle?.color);
    expect(colors).toEqual([palette.VIZ_UP, palette.VIZ_DOWN, palette.VIZ_DOWN]);
    expect(option.series[0].showBackground).toBeFalsy();
    expect(option.series[0].backgroundStyle).toBeUndefined();
    expect(option.series[0].barWidth).toBe(14);
  });

  test("update animation tweens inside one poll period with stable bar identity", () => {
    const option = renderFlow();
    expect(option.animation).toBe(true);
    expect(option.animationDurationUpdate).toBe(FLOW_TWEEN_MS);
    expect(option.animationDurationUpdate).toBeLessThanOrEqual(400);
    expect(option.animationEasingUpdate).toBe("cubicOut");
    expect(option.xAxis.animationDurationUpdate).toBe(FLOW_TWEEN_MS);
    expect(option.yAxis.animationDurationUpdate).toBe(FLOW_REORDER_MS);
    expect(option.series[0].animationDurationUpdate).toBe(FLOW_TWEEN_MS);
    // Stable datum ids let ECharts match a sector across re-sorts (rank tween).
    expect(option.series[0].data.map((d: any) => d.id)).toEqual(["Alpha", "Beta", "Gamma"]);
    // Labels stay exact: no number tween, the formatter reads the final datum.
    expect(option.series[0].label?.valueAnimation).toBe(false);
    // Merge updates let ECharts diff bars by series id / datum name across polls.
    expect(captured.hostProps.notMerge).toBe(false);
  });

  test("reduced motion disables every tween and keeps the exact final values", () => {
    const option = buildMarketFlowOption(groupsSortedFor("net"), {
      currency: "INR",
      mode: "net",
      animate: false,
    });
    expect(option.animation).toBe(false);
    expect(option.animationDurationUpdate).toBe(0);
    expect(option.xAxis.animationDurationUpdate).toBe(0);
    expect(option.yAxis.animationDurationUpdate).toBe(0);
    expect(option.series[0].animationDurationUpdate).toBe(0);
    expect(option.series[0].data.map((d: any) => d.value)).toEqual([1234, -100, -7777]);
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

  test("inflow mode: single-sided positive-leg values from zero, VIZ_UP, unsigned labels, empty markLine", () => {
    const option = buildMarketFlowOption(groupsSortedFor("inflow"), { currency: "INR", mode: "inflow" });
    const series = option.series[0] as any;
    expect(series.data.map((d: any) => d.name)).toEqual(["Alpha", "Gamma", "Beta"]);
    expect(series.data.map((d: any) => d.value)).toEqual([2617, 611.5, 450]);
    expect(option.xAxis.min).toBe(0);
    expect(option.xAxis.max).toBeGreaterThan(2617);
    expect(series.markLine?.data).toEqual([]);
    expect(series.data.map((d: any) => d.itemStyle?.color)).toEqual([
      palette.VIZ_UP,
      palette.VIZ_UP,
      palette.VIZ_UP,
    ]);
    expect(series.data.map((d: any) => d.label?.position)).toEqual(["right", "right", "right"]);
    const formatter = series.label.formatter;
    expect(formatter({ value: 2617, data: series.data[0] })).toBe(formatAmount(2617, "INR"));
    expect(formatter({ value: 2617, data: series.data[0] })).not.toContain("+");
    const text = option.tooltip.formatter({ data: series.data[1] });
    expect(text).toContain("Gamma");
    expect(text).toContain("inflow");
    expect(text).toContain("advancers");
    expect(text).toContain("magnitude");
    expect(text).toContain(`turnover ${formatAmount(9000, "INR")}`);
    expect(text).toContain("median change");
    expect(text).toContain("advances");
    expect(text).toContain("3 missing turnover");
  });

  test("outflow mode: decliners' magnitude bars carry no minus sign anywhere in labels", () => {
    const option = buildMarketFlowOption(groupsSortedFor("outflow"), { currency: "INR", mode: "outflow" });
    const series = option.series[0] as any;
    expect(series.data.map((d: any) => d.name)).toEqual(["Gamma", "Alpha", "Beta"]);
    expect(series.data.map((d: any) => d.value)).toEqual([8388.5, 1383, 550]);
    expect(option.xAxis.min).toBe(0);
    expect(series.markLine?.data).toEqual([]);
    expect(series.data.map((d: any) => d.itemStyle?.color)).toEqual([
      palette.VIZ_DOWN,
      palette.VIZ_DOWN,
      palette.VIZ_DOWN,
    ]);
    const formatter = series.label.formatter;
    const label = formatter({ value: 8388.5, data: series.data[0] });
    expect(label).toBe(formatAmount(8388.5, "INR"));
    expect(label).not.toContain("-");
    expect(label).not.toContain("−");
    const axisLabel = (option.xAxis as any).axisLabel.formatter;
    expect(axisLabel(8388.5)).not.toContain("-");
    const text = option.tooltip.formatter({ data: series.data[0] });
    expect(text).toContain("outflow");
    expect(text).toContain("decliners");
    expect(text).toContain("magnitude");
    expect(text).toContain(`turnover ${formatAmount(9000, "INR")}`);
  });

  test("gross mode: advancers + decliners sums in the neutral token, axis min 0", () => {
    const option = buildMarketFlowOption(groupsSortedFor("gross"), { currency: "INR", mode: "gross" });
    const series = option.series[0] as any;
    expect(series.data.map((d: any) => d.name)).toEqual(["Gamma", "Alpha", "Beta"]);
    expect(series.data.map((d: any) => d.value)).toEqual([9000, 4000, 1000]);
    expect(option.xAxis.min).toBe(0);
    expect(series.markLine?.data).toEqual([]);
    expect(series.data.map((d: any) => d.itemStyle?.color)).toEqual([
      palette.VIZ_MUTED,
      palette.VIZ_MUTED,
      palette.VIZ_MUTED,
    ]);
    const text = option.tooltip.formatter({ data: series.data[0] });
    expect(text).toContain("gross");
    expect(text).toContain("magnitude");
    expect(text).toContain("median change");
  });

  test("every mode keeps all sectors, including zero-length bars with ₹0 labels", () => {
    const groups = sectorFlowFromAggregates([
      { sector: "Flat", turnover: 500, signed_turnover: 0, positive_turnover: 0, negative_turnover: 0, median_change: 0, advances: 0, declines: 0, missing: 1 },
      { sector: "Rising", turnover: 800, signed_turnover: 800, positive_turnover: 800, negative_turnover: 0, median_change: 1, advances: 1, declines: 0, missing: 0 },
    ]);
    for (const mode of ["inflow", "outflow", "gross"] as MoneyFlowMode[]) {
      const sorted = [...groups].sort(
        (a, b) => flowModeValue(b, mode) - flowModeValue(a, mode) || a.sector.localeCompare(b.sector),
      );
      const option = buildMarketFlowOption(sorted, { currency: "INR", mode });
      const series = option.series[0] as any;
      expect(series.data.map((d: any) => d.name)).toEqual(
        mode === "outflow" ? ["Flat", "Rising"] : ["Rising", "Flat"],
      );
      expect(series.markLine?.data).toEqual([]);
      const flat = series.data.find((d: any) => d.name === "Flat");
      expect(flat.value).toBe(0);
      expect(series.label.formatter({ value: 0, data: flat })).toBe(formatAmount(0, "INR"));
    }
  });

  test("gross initial mode renders the single-sided gross option through the host", () => {
    captured.option = undefined;
    captured.hostProps = undefined;
    renderWithProviders(() => (
      <MarketFlowView rows={[]} currency="INR" aggregates={AGGREGATES} initialMode="gross" />
    ));
    const option: any = captured.option;
    expect(option).toBeDefined();
    expect(option.xAxis.min).toBe(0);
    expect(option.series[0].data.map((d: any) => d.name)).toEqual(["Gamma", "Alpha", "Beta"]);
    expect(option.series[0].data.map((d: any) => d.value)).toEqual([9000, 4000, 1000]);
    expect(option.series[0].markLine?.data).toEqual([]);
  });

  test("host keeps the PRIMARY_OVERRIDE testid and flex-fills instead of a fixed height", () => {
    renderFlow();
    expect(captured.hostProps["data-testid"]).toBe("market-flow-bars");
    expect(captured.hostProps.style?.height).toBeUndefined();
    expect(String(captured.hostProps.class ?? "")).toContain("mf-chart");
  });
});
