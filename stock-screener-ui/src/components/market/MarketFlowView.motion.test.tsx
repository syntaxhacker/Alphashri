// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { renderWithProviders } from "@/test-utils/renderWithProviders";

// ECharts cannot paint in happy-dom; record every option the host receives.
// The memo keeps the capture reactive, exactly like the real host's effect.
const captured = vi.hoisted(() => ({
  options: [] as any[],
  hostInstances: 0,
}));

vi.mock("@/components/charts/EChartsHost", async () => {
  const { createMemo } = await import("solid-js");
  return {
    EChartsHost: (props: any) => {
      captured.hostInstances += 1;
      createMemo(() => {
        captured.options.push(props.option());
        return captured.options.length;
      });
      return (
        <div
          data-testid={props["data-testid"]}
          role="img"
          aria-label={props.label}
          tabIndex={0}
        />
      );
    },
  };
});

import { MarketFlowView } from "./MarketFlowView";
import type { MarketSnapshotAggregates } from "./marketTreemap";
import { FLOW_TWEEN_MS } from "./moneyFlowMotion";

const aggregates = (entries: ReadonlyArray<readonly [string, number]>): MarketSnapshotAggregates => ({
  sector_flow: entries.map(([sector, signed]) => ({
    sector,
    turnover: Math.abs(signed) * 2,
    signed_turnover: signed,
    positive_turnover: signed > 0 ? signed : 0,
    negative_turnover: signed < 0 ? -signed : 0,
    median_change: 0,
    advances: signed > 0 ? 1 : 0,
    declines: signed < 0 ? 1 : 0,
    missing: 0,
    members: 1,
  })),
});

const latest = () => captured.options[captured.options.length - 1];

const barValues = (option: any) =>
  option.series[0].data.map((datum: any) => [datum.name, datum.value]);

const renderLive = (initial: MarketSnapshotAggregates, reducedMotion: boolean) => {
  const [data, setData] = createSignal(initial);
  renderWithProviders(() => (
    <MarketFlowView rows={[]} currency="INR" aggregates={data()} reducedMotion={reducedMotion} />
  ));
  return setData;
};

beforeEach(() => {
  captured.options.length = 0;
  captured.hostInstances = 0;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("MarketFlowView live updates", () => {
  test("reduced motion sets the exact new values directly, with no tween", () => {
    const update = renderLive(aggregates([["Alpha", 100], ["Beta", 50]]), true);
    expect(captured.options).toHaveLength(1);

    update(aggregates([["Alpha", 175], ["Beta", 25]]));
    expect(captured.options).toHaveLength(2);
    const option = latest();
    expect(option.animation).toBe(false);
    expect(option.animationDurationUpdate).toBe(0);
    expect(barValues(option)).toEqual([["Alpha", 175], ["Beta", 25]]);
  });

  test("one tween per burst lands on the exact latest value", () => {
    vi.useFakeTimers();
    const update = renderLive(aggregates([["Alpha", 100], ["Beta", 50]]), false);
    expect(captured.options).toHaveLength(1);

    update(aggregates([["Alpha", 200], ["Beta", 40]]));
    update(aggregates([["Alpha", 300], ["Beta", 30]]));
    // Both targets arrive inside one window: nothing new is painted yet.
    expect(captured.options).toHaveLength(1);

    vi.advanceTimersByTime(FLOW_TWEEN_MS);
    expect(captured.options).toHaveLength(2);
    const option = latest();
    expect(option.animationDurationUpdate).toBe(FLOW_TWEEN_MS);
    // The intermediate 200/40 frame was superseded, never applied.
    expect(barValues(option)).toEqual([["Alpha", 300], ["Beta", 30]]);
  });

  test("mode switches reorder with bar identity kept, not a hard cut", () => {
    renderLive(aggregates([["Alpha", 100], ["Beta", -200], ["Gamma", 50]]), false);
    const before = latest();
    expect(before.series[0].id).toBe("money-flow-bars");
    expect(before.yAxis.data).toEqual(["Alpha", "Gamma", "Beta"]);

    fireEvent.click(within(screen.getByTestId("money-flow-mode")).getByText("Outflow"));
    const after = latest();
    expect(after).not.toBe(before);
    expect(after.series[0].id).toBe(before.series[0].id);
    expect(after.yAxis.animationDurationUpdate).toBeGreaterThan(0);
    expect(after.yAxis.data).toEqual(["Beta", "Alpha", "Gamma"]);
    // Same sectors, same datum ids: ECharts can tween each bar to its new slot.
    expect(after.series[0].data.map((datum: any) => datum.id).sort()).toEqual(
      before.series[0].data.map((datum: any) => datum.id).sort(),
    );
  });

  test("ticks reuse the chart host instead of re-creating it", () => {
    const update = renderLive(aggregates([["Alpha", 100], ["Beta", 50]]), true);
    const host = screen.getByTestId("market-flow-bars");
    const firstOption = latest();

    update(aggregates([["Alpha", 120], ["Beta", 60]]));
    expect(screen.getByTestId("market-flow-bars")).toBe(host);
    expect(captured.hostInstances).toBe(1);
    expect(latest().series[0].id).toBe(firstOption.series[0].id);
  });
});
